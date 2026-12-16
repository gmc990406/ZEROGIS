"""Vector Overlay Analysis engine for GeoWorkspaceStudio (分析 -> 叠加分析).

Implements all 10 overlay operations (8 Ribbon entries including 3 multi-layer sub-tools):
1. intersect          (相交)
2. clip               (裁剪)
3. erase              (擦除 / 差集)
4. dissolve           (融合, 支持单/多图层、多分组字段、合并或拆分分离部分)
5. union              (联合)
6. sym_difference     (对称差)
7. line_intersections (线交点)
8. multiple_erase     (多图层擦除)
9. multiple_intersect (多图层相交)
10. multiple_union    (多图层联合, 支持与所选图层联合或仅处理输入内部重叠)

Reuses GDAL C-API & atomic multi-format _VectorWriter from vector_extraction.py
(all 12 export formats + temporary GeoPackage layer mode).
"""
from __future__ import annotations

from collections import OrderedDict
from datetime import datetime
from pathlib import Path
import threading
import time
from typing import Any, Callable

from shapely import STRtree, make_valid, unary_union
from shapely.geometry import (
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
)

import vector_extraction as ve

OVERLAY_MODES = {
    "intersect": "相交",
    "clip": "裁剪",
    "erase": "擦除",
    "dissolve": "融合",
    "union": "联合",
    "sym_difference": "对称差",
    "line_intersections": "线交点",
    "multiple_erase": "多图层擦除",
    "multiple_intersect": "多图层相交",
    "multiple_union": "多图层联合",
}


class OverlayCancelled(ve.ExtractionCancelled):
    """Raised when the user cancels a running overlay analysis task."""


def _check_cancel(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise OverlayCancelled("叠加分析任务已取消")


def _geom_dim_from_wkb(wkb_type: int) -> int:
    base = int(wkb_type) & 0xFF
    if base in (ve.WKB_POINT, ve.WKB_MULTIPOINT):
        return 0
    if base in (ve.WKB_LINESTRING, ve.WKB_MULTILINESTRING):
        return 1
    if base in (ve.WKB_POLYGON, ve.WKB_MULTIPOLYGON):
        return 2
    return -1


def _wkb_multi_for_dim(dim: int) -> int:
    if dim == 0:
        return ve.WKB_MULTIPOINT
    if dim == 1:
        return ve.WKB_MULTILINESTRING
    if dim == 2:
        return ve.WKB_MULTIPOLYGON
    return ve.WKB_UNKNOWN


def _clean_geom(geom):
    if geom is None or geom.is_empty:
        return None
    if not geom.is_valid:
        try:
            geom = make_valid(geom)
        except Exception:
            try:
                geom = geom.buffer(0)
            except Exception:
                return None
    if geom is None or geom.is_empty:
        return None
    return geom


def _extract_dim_geom(geom, target_dim: int):
    """Filter out lower-dimensional slivers from GeometryCollections after overlay ops."""
    if geom is None or geom.is_empty:
        return None
    if target_dim < 0:
        return geom

    parts: list[Any] = []

    def _collect(g):
        if g is None or g.is_empty:
            return
        gt = g.geom_type
        if gt == "GeometryCollection":
            for sub in g.geoms:
                _collect(sub)
        elif target_dim == 0:
            if gt == "Point":
                parts.append(g)
            elif gt == "MultiPoint":
                parts.extend(g.geoms)
        elif target_dim == 1:
            if gt == "LineString" and g.length > 0:
                parts.append(g)
            elif gt == "MultiLineString":
                parts.extend(sub for sub in g.geoms if sub.length > 0)
        elif target_dim == 2:
            if gt == "Polygon" and g.area > 0:
                parts.append(g)
            elif gt == "MultiPolygon":
                parts.extend(sub for sub in g.geoms if sub.area > 0)

    _collect(geom)
    if not parts:
        return None
    if len(parts) == 1:
        return parts[0]
    if target_dim == 0:
        return MultiPoint(parts)
    if target_dim == 1:
        return MultiLineString(parts)
    return MultiPolygon(parts)


def _extract_points(geom) -> list[Point]:
    """Extract all discrete Point intersections from a Shapely geometry."""
    if geom is None or geom.is_empty:
        return []
    pts: list[Point] = []

    def _walk(g):
        if g is None or g.is_empty:
            return
        gt = g.geom_type
        if gt == "Point":
            pts.append(g)
        elif gt == "MultiPoint":
            pts.extend(g.geoms)
        elif gt == "GeometryCollection":
            for sub in g.geoms:
                _walk(sub)

    _walk(geom)
    return pts


def _explode_parts(geom, target_dim: int) -> list[Any]:
    """Split a multi-geometry or collection into individual single-part geometries."""
    g = _extract_dim_geom(geom, target_dim)
    if g is None or g.is_empty:
        return []
    gt = g.geom_type
    if gt in ("MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"):
        return [sub for sub in g.geoms if not sub.is_empty]
    return [g]


def _merge_schemas(
    schema_a: list[dict[str, Any]],
    schema_b: list[dict[str, Any]],
    keep_a: list[str] | None = None,
    keep_b: list[str] | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[str, str]], list[tuple[str, str]]]:
    """Merge two schemas with optional field filtering and collision-safe renaming."""
    keep_a_set = set(keep_a) if keep_a else None
    keep_b_set = set(keep_b) if keep_b else None

    used_lower: set[str] = set()
    merged: list[dict[str, Any]] = []
    map_a: list[tuple[str, str]] = []
    map_b: list[tuple[str, str]] = []

    def _alloc_name(base: str) -> str:
        cand = base
        suffix = 2
        while cand.lower() in used_lower:
            cand = f"{base}_{suffix}"
            suffix += 1
        used_lower.add(cand.lower())
        return cand

    for col in schema_a:
        if keep_a_set is not None and col["name"] not in keep_a_set:
            continue
        out_name = _alloc_name(col["name"])
        merged.append({**col, "index": len(merged), "name": out_name})
        map_a.append((col["name"], out_name))

    for col in schema_b:
        if keep_b_set is not None and col["name"] not in keep_b_set:
            continue
        out_name = _alloc_name(col["name"])
        merged.append({**col, "index": len(merged), "name": out_name})
        map_b.append((col["name"], out_name))

    return merged, map_a, map_b


def _combine_attrs(
    attrs_a: dict[str, Any] | None,
    attrs_b: dict[str, Any] | None,
    map_a: list[tuple[str, str]],
    map_b: list[tuple[str, str]],
) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if attrs_a is not None:
        for src, dst in map_a:
            out[dst] = attrs_a.get(src)
    else:
        for _, dst in map_a:
            out[dst] = None
    if attrs_b is not None:
        for src, dst in map_b:
            out[dst] = attrs_b.get(src)
    else:
        for _, dst in map_b:
            out[dst] = None
    return out


def _read_layer_features(
    lib,
    path: str,
    layer_name: str | None,
    target_srs=None,
    selected_fids: set[int] | None = None,
    cancel: threading.Event | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], Any]], int, Any, bool]:
    """Load features (attrs, cleaned shapely geom) from a layer, optionally reprojected."""
    ds, lyr = ve._open_vector_layer(lib, path, layer_name)
    ct = None
    srs_clone = None
    reprojected = False
    try:
        schema = ve._read_layer_schema(lib, lyr)
        geom_type = int(lib.OGR_L_GetGeomType(lyr))
        srs = lib.OGR_L_GetSpatialRef(lyr)
        if srs:
            srs_clone = lib.OSRClone(srs)
        if target_srs is not None and srs:
            ct = ve._build_transform(lib, srs, target_srs)
            reprojected = ct is not None

        feats: list[tuple[dict[str, Any], Any]] = []
        lib.OGR_L_ResetReading(lyr)
        idx = 0
        while True:
            if (idx & 255) == 0:
                _check_cancel(cancel)
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            idx += 1
            try:
                fid = int(lib.OGR_F_GetFID(feat))
                if selected_fids is not None and fid not in selected_fids:
                    continue
                g = ve._ogr_geom_to_shapely(lib, lib.OGR_F_GetGeometryRef(feat), ct)
                g = _clean_geom(g)
                if g is None:
                    continue
                attrs = ve._read_feature_attrs(lib, feat, schema)
                feats.append((attrs, g))
            finally:
                lib.OGR_F_Destroy(feat)
        return schema, feats, geom_type, srs_clone, reprojected
    except Exception:
        if srs_clone:
            lib.OSRDestroySpatialReference(srs_clone)
        raise
    finally:
        if ct:
            lib.OCTDestroyCoordinateTransformation(ct)
        lib.GDALClose(ds)


def _pair_union_records(
    recs_a: list[tuple[dict[str, Any], Any]],
    recs_b: list[tuple[dict[str, Any], Any]],
    schema_a: list[dict[str, Any]],
    schema_b: list[dict[str, Any]],
    target_dim: int,
    cancel: threading.Event | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], Any]]]:
    """Topological union of two feature sets, preserving all regions and merged attributes."""
    merged_schema, map_a, map_b = _merge_schemas(schema_a, schema_b)
    out: list[tuple[dict[str, Any], Any]] = []

    geoms_a = [g for _, g in recs_a]
    geoms_b = [g for _, g in recs_b]
    tree_a = STRtree(geoms_a) if geoms_a else None
    tree_b = STRtree(geoms_b) if geoms_b else None

    for i, (attrs_a, ga) in enumerate(recs_a):
        if (i & 63) == 0:
            _check_cancel(cancel)
        hit_b_geoms = []
        if tree_b is not None:
            for bi in tree_b.query(ga, predicate="intersects"):
                attrs_b, gb = recs_b[int(bi)]
                inter = _extract_dim_geom(_clean_geom(ga.intersection(gb)), target_dim)
                if inter is not None:
                    out.append((_combine_attrs(attrs_a, attrs_b, map_a, map_b), inter))
                    hit_b_geoms.append(gb)
        rem_a = ga
        if hit_b_geoms:
            rem_a = _extract_dim_geom(_clean_geom(ga.difference(unary_union(hit_b_geoms))), target_dim)
        if rem_a is not None:
            out.append((_combine_attrs(attrs_a, None, map_a, map_b), rem_a))

    for j, (attrs_b, gb) in enumerate(recs_b):
        if (j & 63) == 0:
            _check_cancel(cancel)
        hit_a_geoms = []
        if tree_a is not None:
            for ai in tree_a.query(gb, predicate="intersects"):
                hit_a_geoms.append(recs_a[int(ai)][1])
        rem_b = gb
        if hit_a_geoms:
            rem_b = _extract_dim_geom(_clean_geom(gb.difference(unary_union(hit_a_geoms))), target_dim)
        if rem_b is not None:
            out.append((_combine_attrs(None, attrs_b, map_a, map_b), rem_b))

    return merged_schema, out


def _self_union_records(
    recs: list[tuple[dict[str, Any], Any]],
    target_dim: int,
    cancel: threading.Event | None = None,
) -> list[tuple[dict[str, Any], Any]]:
    """Split internal overlaps within a single layer while preserving source attributes."""
    if len(recs) <= 1:
        return list(recs)

    geoms = [g for _, g in recs]
    tree = STRtree(geoms)
    out: list[tuple[dict[str, Any], Any]] = []

    for i, (attrs_i, gi) in enumerate(recs):
        if (i & 63) == 0:
            _check_cancel(cancel)
        others = []
        for j in tree.query(gi, predicate="intersects"):
            jj = int(j)
            if jj == i:
                continue
            others.append((jj, recs[jj][1]))
        if not others:
            out.append((dict(attrs_i), gi))
            continue

        rem = _extract_dim_geom(_clean_geom(gi.difference(unary_union([g for _, g in others]))), target_dim)
        if rem is not None:
            out.append((dict(attrs_i), rem))

        for _, gj in others:
            inter = _extract_dim_geom(_clean_geom(gi.intersection(gj)), target_dim)
            if inter is not None:
                out.append((dict(attrs_i), inter))

    return out


# ---------------------------------------------------------------------------
# Public Validation & Execution API
# ---------------------------------------------------------------------------

def validate_task(params: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise ValueError("叠加分析参数格式无效")

    mode = str(params.get("mode") or "").strip().lower()
    if mode not in OVERLAY_MODES:
        raise ValueError(f"不支持的叠加分析模式：{mode}")

    in_path_str = str(params.get("inputPath") or "").strip()
    if not in_path_str:
        raise ValueError("请选择输入图层")
    in_path = Path(in_path_str)
    if not in_path.exists():
        raise ValueError(f"找不到输入图层数据源：{in_path.name}")
    in_layer = params.get("inputLayer") or None

    selected_only = bool(params.get("selectedOnly", False))
    selected_fids = params.get("selectedFids")
    if selected_only:
        if not isinstance(selected_fids, list) or len(selected_fids) == 0:
            raise ValueError("已勾选“仅使用输入图层已选要素”，但当前图层没有已选要素")
        selected_fids = [int(x) for x in selected_fids]
    else:
        selected_fids = None

    source_paths: list[Path] = [in_path]
    spec: dict[str, Any] = {
        "mode": mode,
        "title": OVERLAY_MODES[mode],
        "documentId": str(params.get("documentId") or "map"),
        "inputPath": str(in_path),
        "inputLayer": in_layer,
        "selectedOnly": selected_only,
        "selectedFids": selected_fids,
    }

    if mode in ("intersect", "clip", "erase", "union", "sym_difference", "line_intersections"):
        ov_path_str = str(params.get("overlayPath") or "").strip()
        if not ov_path_str:
            raise ValueError("请选择叠加图层")
        ov_path = Path(ov_path_str)
        if not ov_path.exists():
            raise ValueError(f"找不到叠加图层数据源：{ov_path.name}")
        ov_layer = params.get("overlayLayer") or None
        if mode == "union" and ov_path.resolve() == in_path.resolve() and (ov_layer or "") == (in_layer or ""):
            raise ValueError("请选择两个不同的图层进行联合")

        ov_selected_only = bool(params.get("overlaySelectedOnly", False))
        ov_selected_fids = params.get("overlaySelectedFids")
        if ov_selected_only:
            if not isinstance(ov_selected_fids, list) or len(ov_selected_fids) == 0:
                raise ValueError("已勾选“仅使用叠加图层已选要素”，但叠加图层没有已选要素")
            ov_selected_fids = [int(x) for x in ov_selected_fids]
        else:
            ov_selected_fids = None

        source_paths.append(ov_path)
        spec["overlayPath"] = str(ov_path)
        spec["overlayLayer"] = ov_layer
        spec["overlaySelectedOnly"] = ov_selected_only
        spec["overlaySelectedFids"] = ov_selected_fids

        if mode in ("intersect", "line_intersections"):
            in_fields = params.get("inputFields")
            ov_fields = params.get("overlayFields")
            spec["inputFields"] = [str(f) for f in in_fields] if isinstance(in_fields, list) and in_fields else None
            spec["overlayFields"] = [str(f) for f in ov_fields] if isinstance(ov_fields, list) and ov_fields else None

    elif mode == "dissolve":
        add_raw = params.get("additionalLayers") or []
        add_layers: list[dict[str, Any]] = []
        if isinstance(add_raw, list):
            for item in add_raw:
                if not isinstance(item, dict):
                    continue
                p_str = str(item.get("path") or "").strip()
                if not p_str:
                    continue
                p = Path(p_str)
                if not p.exists():
                    raise ValueError(f"找不到参与融合的图层：{p.name}")
                source_paths.append(p)
                add_layers.append({"path": str(p), "layer": item.get("layer") or None})
        dissolve_fields = params.get("dissolveFields") or []
        spec["additionalLayers"] = add_layers
        spec["dissolveFields"] = [str(f) for f in dissolve_fields] if isinstance(dissolve_fields, list) else []
        spec["separateDisjoint"] = bool(params.get("separateDisjoint", False))

    elif mode in ("multiple_erase", "multiple_intersect", "multiple_union"):
        use_overlays = bool(params.get("useOverlays", True)) if mode == "multiple_union" else True
        ov_raw = params.get("overlays") or []
        overlays: list[dict[str, Any]] = []
        if use_overlays:
            if not isinstance(ov_raw, list) or len(ov_raw) == 0:
                raise ValueError("请至少勾选一个叠加图层")
            for idx, item in enumerate(ov_raw):
                if not isinstance(item, dict):
                    continue
                p_str = str(item.get("path") or "").strip()
                if not p_str:
                    raise ValueError(f"第 {idx + 1} 个叠加图层路径为空")
                p = Path(p_str)
                if not p.exists():
                    raise ValueError(f"第 {idx + 1} 个叠加图层不存在：{p.name}")
                source_paths.append(p)
                overlays.append({"path": str(p), "layer": item.get("layer") or None})
            if not overlays:
                raise ValueError("请至少勾选一个叠加图层")
        spec["useOverlays"] = use_overlays
        spec["overlays"] = overlays

    output_mode = str(params.get("outputMode") or "file").strip().lower()
    if output_mode not in ("file", "temp"):
        output_mode = "file"
    overwrite = bool(params.get("overwrite", False))
    if output_mode == "temp":
        ve._TEMP_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        stem = (in_layer or in_path.stem or "overlay").replace(" ", "_")
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:18]
        out_path = ve._TEMP_OUTPUT_DIR / f"{stem}_{mode}_{stamp}.gpkg"
        overwrite = True
    else:
        out_path = ve._validate_output_path(str(params.get("outputPath") or ""), source_paths, overwrite, "输出文件")

    spec["outputMode"] = output_mode
    spec["outputPath"] = str(out_path)
    spec["overwrite"] = overwrite
    return spec


def run_task(
    spec: dict[str, Any],
    cancel: threading.Event | None = None,
    progress: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    mode = spec["mode"]
    lib = ve._get_gdal()

    def _prog(pct: int, msg: str) -> None:
        if progress is not None:
            progress(max(0, min(100, int(pct))), msg)

    _check_cancel(cancel)
    _prog(5, "正在读取输入图层...")

    in_fids = set(spec["selectedFids"]) if spec["selectedFids"] is not None else None
    in_schema, in_recs, in_gtype, in_srs, _ = _read_layer_features(
        lib, spec["inputPath"], spec["inputLayer"], target_srs=None, selected_fids=in_fids, cancel=cancel
    )
    in_dim = _geom_dim_from_wkb(in_gtype)
    if in_dim < 0 and in_recs:
        first_gt = in_recs[0][1].geom_type
        in_dim = 0 if "Point" in first_gt else (1 if "Line" in first_gt else 2)

    out_schema: list[dict[str, Any]] = in_schema
    out_recs: list[tuple[dict[str, Any], Any]] = []
    out_dim = in_dim
    reprojected = False

    try:
        if mode == "intersect":
            _prog(20, "正在读取叠加图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            ov_dim = _geom_dim_from_wkb(ov_gtype)
            out_dim = min(in_dim, ov_dim) if (in_dim >= 0 and ov_dim >= 0) else max(in_dim, ov_dim)
            out_schema, map_a, map_b = _merge_schemas(in_schema, ov_schema, spec.get("inputFields"), spec.get("overlayFields"))

            if in_recs and ov_recs:
                tree = STRtree([g for _, g in ov_recs])
                total = len(in_recs)
                for idx, (attrs_a, ga) in enumerate(in_recs):
                    if (idx & 63) == 0:
                        _check_cancel(cancel)
                        _prog(25 + int(55 * idx / max(1, total)), f"正在计算相交 ({idx}/{total})...")
                    for bi in tree.query(ga, predicate="intersects"):
                        attrs_b, gb = ov_recs[int(bi)]
                        inter = _extract_dim_geom(_clean_geom(ga.intersection(gb)), out_dim)
                        if inter is not None:
                            out_recs.append((_combine_attrs(attrs_a, attrs_b, map_a, map_b), inter))

        elif mode == "clip":
            _prog(20, "正在读取裁剪图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            _, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            ov_dim = _geom_dim_from_wkb(ov_gtype)
            if ov_dim not in (2, -1):
                raise ValueError("裁剪图层须为面图层")
            if in_recs and ov_recs:
                tree = STRtree([g for _, g in ov_recs])
                total = len(in_recs)
                for idx, (attrs_a, ga) in enumerate(in_recs):
                    if (idx & 63) == 0:
                        _check_cancel(cancel)
                        _prog(25 + int(55 * idx / max(1, total)), f"正在裁剪要素 ({idx}/{total})...")
                    hits = [ov_recs[int(bi)][1] for bi in tree.query(ga, predicate="intersects")]
                    if not hits:
                        continue
                    mask = hits[0] if len(hits) == 1 else unary_union(hits)
                    clipped = _extract_dim_geom(_clean_geom(ga.intersection(mask)), out_dim)
                    if clipped is not None:
                        out_recs.append((attrs_a, clipped))

        elif mode == "erase":
            _prog(20, "正在读取擦除图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            _, ov_recs, _, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            if in_recs:
                tree = STRtree([g for _, g in ov_recs]) if ov_recs else None
                total = len(in_recs)
                for idx, (attrs_a, ga) in enumerate(in_recs):
                    if (idx & 63) == 0:
                        _check_cancel(cancel)
                        _prog(25 + int(55 * idx / max(1, total)), f"正在擦除要素 ({idx}/{total})...")
                    hits = [ov_recs[int(bi)][1] for bi in tree.query(ga, predicate="intersects")] if tree is not None else []
                    if not hits:
                        out_recs.append((attrs_a, ga))
                    else:
                        mask = hits[0] if len(hits) == 1 else unary_union(hits)
                        diff = _extract_dim_geom(_clean_geom(ga.difference(mask)), out_dim)
                        if diff is not None:
                            out_recs.append((attrs_a, diff))

        elif mode == "dissolve":
            dissolve_fields: list[str] = spec.get("dissolveFields") or []
            in_field_names = {c["name"] for c in in_schema}
            missing_in = [f for f in dissolve_fields if f not in in_field_names]
            if missing_in:
                raise ValueError(f"输入图层缺少分组字段：{'、'.join(missing_in)}")

            all_recs = list(in_recs)
            add_layers = spec.get("additionalLayers") or []
            for idx, item in enumerate(add_layers):
                _check_cancel(cancel)
                _prog(15 + int(20 * idx / max(1, len(add_layers))), f"正在读取附加图层 ({idx + 1}/{len(add_layers)})...")
                add_schema, add_recs, add_gtype, add_srs, rep = _read_layer_features(
                    lib, item["path"], item.get("layer"), target_srs=in_srs, selected_fids=None, cancel=cancel
                )
                if add_srs:
                    lib.OSRDestroySpatialReference(add_srs)
                reprojected = reprojected or rep
                add_dim = _geom_dim_from_wkb(add_gtype)
                if add_dim >= 0 and in_dim >= 0 and add_dim != in_dim:
                    raise ValueError("参与融合的图层须为同一几何类型（点、线或面）")
                add_field_names = {c["name"] for c in add_schema}
                missing = [f for f in dissolve_fields if f not in add_field_names]
                if missing:
                    raise ValueError(f"附加图层缺少分组字段：{'、'.join(missing)}")
                all_recs.extend(add_recs)

            _prog(45, "正在按分组融合几何...")
            groups: OrderedDict[tuple[Any, ...], tuple[dict[str, Any], list[Any]]] = OrderedDict()
            for attrs, geom in all_recs:
                key = tuple(attrs.get(f) for f in dissolve_fields) if dissolve_fields else ("__ALL__",)
                bucket = groups.get(key)
                if bucket is None:
                    groups[key] = (dict(attrs), [geom])
                else:
                    bucket[1].append(geom)

            separate = bool(spec.get("separateDisjoint", False))
            total_g = len(groups)
            for idx, (_, (rep_attrs, geoms)) in enumerate(groups.items()):
                if (idx & 31) == 0:
                    _check_cancel(cancel)
                    _prog(50 + int(30 * idx / max(1, total_g)), f"正在融合分组 ({idx}/{total_g})...")
                merged_geom = _extract_dim_geom(_clean_geom(unary_union(geoms)), out_dim)
                if merged_geom is None:
                    continue
                if separate:
                    for part in _explode_parts(merged_geom, out_dim):
                        out_recs.append((dict(rep_attrs), part))
                else:
                    out_recs.append((dict(rep_attrs), merged_geom))

        elif mode == "union":
            _prog(20, "正在读取联合图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            ov_dim = _geom_dim_from_wkb(ov_gtype)
            if ov_dim >= 0 and in_dim >= 0 and ov_dim != in_dim:
                raise ValueError("联合的两个图层须为相同几何类型（点、线或面）")
            _prog(35, "正在计算联合分割...")
            out_schema, out_recs = _pair_union_records(in_recs, ov_recs, in_schema, ov_schema, out_dim, cancel=cancel)

        elif mode == "sym_difference":
            _prog(20, "正在读取叠加图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            ov_dim = _geom_dim_from_wkb(ov_gtype)
            if ov_dim >= 0 and in_dim >= 0 and ov_dim != in_dim:
                raise ValueError("输入与叠加图层须为相同几何类型（点、线或面）")
            out_schema, map_a, map_b = _merge_schemas(in_schema, ov_schema)

            tree_a = STRtree([g for _, g in in_recs]) if in_recs else None
            tree_b = STRtree([g for _, g in ov_recs]) if ov_recs else None
            _prog(40, "正在计算对称差...")
            for idx, (attrs_a, ga) in enumerate(in_recs):
                if (idx & 63) == 0:
                    _check_cancel(cancel)
                hits = [ov_recs[int(bi)][1] for bi in tree_b.query(ga, predicate="intersects")] if tree_b is not None else []
                rem = ga if not hits else _extract_dim_geom(_clean_geom(ga.difference(unary_union(hits))), out_dim)
                if rem is not None:
                    out_recs.append((_combine_attrs(attrs_a, None, map_a, map_b), rem))

            for idx, (attrs_b, gb) in enumerate(ov_recs):
                if (idx & 63) == 0:
                    _check_cancel(cancel)
                hits = [in_recs[int(ai)][1] for ai in tree_a.query(gb, predicate="intersects")] if tree_a is not None else []
                rem = gb if not hits else _extract_dim_geom(_clean_geom(gb.difference(unary_union(hits))), out_dim)
                if rem is not None:
                    out_recs.append((_combine_attrs(None, attrs_b, map_a, map_b), rem))

        elif mode == "line_intersections":
            if in_dim != 1:
                raise ValueError("输入图层须为线图层")
            _prog(20, "正在读取相交线图层...")
            ov_fids = set(spec["overlaySelectedFids"]) if spec["overlaySelectedFids"] is not None else None
            ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                lib, spec["overlayPath"], spec["overlayLayer"], target_srs=in_srs, selected_fids=ov_fids, cancel=cancel
            )
            if ov_srs:
                lib.OSRDestroySpatialReference(ov_srs)
            reprojected = reprojected or rep
            ov_dim = _geom_dim_from_wkb(ov_gtype)
            if ov_dim != 1:
                raise ValueError("相交图层须为线图层")

            out_dim = 0
            out_schema, map_a, map_b = _merge_schemas(in_schema, ov_schema, spec.get("inputFields"), spec.get("overlayFields"))
            if in_recs and ov_recs:
                tree = STRtree([g for _, g in ov_recs])
                total = len(in_recs)
                for idx, (attrs_a, ga) in enumerate(in_recs):
                    if (idx & 63) == 0:
                        _check_cancel(cancel)
                        _prog(25 + int(55 * idx / max(1, total)), f"正在提取线交点 ({idx}/{total})...")
                    for bi in tree.query(ga, predicate="intersects"):
                        attrs_b, gb = ov_recs[int(bi)]
                        pts = _extract_points(ga.intersection(gb))
                        if not pts:
                            continue
                        merged_attrs = _combine_attrs(attrs_a, attrs_b, map_a, map_b)
                        seen_xy: set[tuple[float, float]] = set()
                        for pt in pts:
                            xy = (round(pt.x, 9), round(pt.y, 9))
                            if xy in seen_xy:
                                continue
                            seen_xy.add(xy)
                            out_recs.append((dict(merged_attrs), pt))

        elif mode == "multiple_erase":
            cur_recs = list(in_recs)
            overlays = spec["overlays"]
            for idx, item in enumerate(overlays):
                _check_cancel(cancel)
                _prog(15 + int(65 * idx / max(1, len(overlays))), f"正在执行第 {idx + 1}/{len(overlays)} 层擦除...")
                _, ov_recs, _, ov_srs, rep = _read_layer_features(
                    lib, item["path"], item.get("layer"), target_srs=in_srs, selected_fids=None, cancel=cancel
                )
                if ov_srs:
                    lib.OSRDestroySpatialReference(ov_srs)
                reprojected = reprojected or rep
                if not ov_recs or not cur_recs:
                    continue
                tree = STRtree([g for _, g in ov_recs])
                next_recs = []
                for attrs_a, ga in cur_recs:
                    hits = [ov_recs[int(bi)][1] for bi in tree.query(ga, predicate="intersects")]
                    if not hits:
                        next_recs.append((attrs_a, ga))
                    else:
                        mask = hits[0] if len(hits) == 1 else unary_union(hits)
                        diff = _extract_dim_geom(_clean_geom(ga.difference(mask)), out_dim)
                        if diff is not None:
                            next_recs.append((attrs_a, diff))
                cur_recs = next_recs
            out_recs = cur_recs

        elif mode == "multiple_intersect":
            cur_schema = list(in_schema)
            cur_recs = list(in_recs)
            overlays = spec["overlays"]
            for idx, item in enumerate(overlays):
                _check_cancel(cancel)
                _prog(15 + int(65 * idx / max(1, len(overlays))), f"正在执行第 {idx + 1}/{len(overlays)} 层相交...")
                ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                    lib, item["path"], item.get("layer"), target_srs=in_srs, selected_fids=None, cancel=cancel
                )
                if ov_srs:
                    lib.OSRDestroySpatialReference(ov_srs)
                reprojected = reprojected or rep
                ov_dim = _geom_dim_from_wkb(ov_gtype)
                if ov_dim >= 0 and in_dim >= 0 and ov_dim < in_dim:
                    raise ValueError(f"第 {idx + 1} 个叠加图层维度低于输入图层，请将低维度图层作为输入")
                next_schema, map_a, map_b = _merge_schemas(cur_schema, ov_schema)
                next_recs = []
                if cur_recs and ov_recs:
                    tree = STRtree([g for _, g in ov_recs])
                    for attrs_a, ga in cur_recs:
                        for bi in tree.query(ga, predicate="intersects"):
                            attrs_b, gb = ov_recs[int(bi)]
                            inter = _extract_dim_geom(_clean_geom(ga.intersection(gb)), out_dim)
                            if inter is not None:
                                next_recs.append((_combine_attrs(attrs_a, attrs_b, map_a, map_b), inter))
                cur_schema = next_schema
                cur_recs = next_recs
            out_schema = cur_schema
            out_recs = cur_recs

        elif mode == "multiple_union":
            if not spec.get("useOverlays", True):
                _prog(35, "正在分割输入图层内部重叠区域...")
                out_schema = list(in_schema)
                out_recs = _self_union_records(in_recs, out_dim, cancel=cancel)
            else:
                cur_schema = list(in_schema)
                cur_recs = list(in_recs)
                overlays = spec["overlays"]
                for idx, item in enumerate(overlays):
                    _check_cancel(cancel)
                    _prog(15 + int(65 * idx / max(1, len(overlays))), f"正在执行第 {idx + 1}/{len(overlays)} 层联合...")
                    ov_schema, ov_recs, ov_gtype, ov_srs, rep = _read_layer_features(
                        lib, item["path"], item.get("layer"), target_srs=in_srs, selected_fids=None, cancel=cancel
                    )
                    if ov_srs:
                        lib.OSRDestroySpatialReference(ov_srs)
                    reprojected = reprojected or rep
                    ov_dim = _geom_dim_from_wkb(ov_gtype)
                    if ov_dim >= 0 and in_dim >= 0 and ov_dim != in_dim:
                        raise ValueError("联合的输入与所有叠加图层须为同一几何类型（点、线或面）")
                    cur_schema, cur_recs = _pair_union_records(
                        cur_recs, ov_recs, cur_schema, ov_schema, out_dim, cancel=cancel
                    )
                out_schema = cur_schema
                out_recs = cur_recs

        _check_cancel(cancel)
        _prog(85, f"正在写入结果文件（共 {len(out_recs)} 个要素）...")

        out_path = Path(spec["outputPath"])
        out_wkb = ve.WKB_POINT if mode == "line_intersections" else _wkb_multi_for_dim(out_dim)
        writer = ve._VectorWriter(
            lib, out_path, out_path.stem, in_srs, out_wkb, out_schema, overwrite=spec["overwrite"]
        )
        try:
            for idx, (attrs, geom) in enumerate(out_recs):
                if (idx & 255) == 0:
                    _check_cancel(cancel)
                writer.write(attrs, geom)
            writer.commit()
        except Exception:
            writer.abort()
            raise

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        _prog(100, f"{spec['title']}完成，生成 {writer.count} 个要素")
        return {
            "mode": mode,
            "title": spec["title"],
            "inputCount": len(in_recs),
            "outputCount": writer.count,
            "outputPath": str(out_path),
            "reprojected": reprojected,
            "elapsedMs": elapsed_ms,
        }
    finally:
        if in_srs:
            lib.OSRDestroySpatialReference(in_srs)
