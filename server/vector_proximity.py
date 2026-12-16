"""Vector Proximity Analysis engine for GeoWorkspaceStudio (分析 -> 邻近分析).

Implements all 7 proximity operations (5 Ribbon entries including 3 buffer variants):
1. buffer              (缓冲区: 固定距离 / 字段表达式, 分别保留 / 融合 / 拆分分离部分, 端点/连接样式)
2. multi_ring_buffer   (多环缓冲区: 固定或表达式环数与环宽, 正向外扩 / 负向内缩含剩余核心)
3. single_sided_buffer (单侧缓冲区: 线图层左/右侧缓冲, 固定或表达式距离)
4. nearest             (近邻分析: K 近邻, 最大距离, 保留/排除未匹配, 可选副输出未匹配, 自定义复制字段)
5. distance_matrix     (距离矩阵: 线性 / 标准 / 汇总矩阵, 唯一标识校验, 同图层排除自身)
6. nearest_hub         (最近目标距离: 包围盒中心测距, 多距离单位换算, 输出中心点 + HubName/HubDist)
7. shortest_line       (要素间最短连线: 目标最近点 / 目标质心, K 近邻, 最大距离, 保留双方属性 + distance)

Reuses GDAL C-API, expression compiler, and atomic multi-format _VectorWriter from vector_extraction.py.
"""
from __future__ import annotations

import math
from pathlib import Path
import threading
import time
from typing import Any, Callable

from shapely import STRtree, unary_union
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import nearest_points

import vector_extraction as ve
import vector_overlay as vo

PROXIMITY_MODES = {
    "buffer": "缓冲区",
    "multi_ring_buffer": "多环缓冲区",
    "single_sided_buffer": "单侧缓冲区",
    "nearest": "近邻分析",
    "distance_matrix": "距离矩阵",
    "nearest_hub": "最近目标距离",
    "shortest_line": "要素间最短连线",
}

_CAP_STYLES = {"round": "round", "flat": "flat", "square": "square"}
_JOIN_STYLES = {"round": "round", "mitre": "mitre", "miter": "mitre", "bevel": "bevel"}
_HUB_UNITS = {"meters", "kilometers", "feet", "miles", "layer"}
_MATRIX_TYPES = {"linear", "standard", "summary"}
_SHORTEST_METHODS = {"nearest_point", "centroid"}
_UNIT_METERS = {
    "meters": 1.0,
    "kilometers": 1000.0,
    "feet": 0.3048,
    "miles": 1609.344,
}


class ProximityCancelled(ve.ExtractionCancelled):
    """Raised when the user cancels a running proximity analysis task."""


def _check_cancel(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise ProximityCancelled("邻近分析任务已取消")


def _unique_field_name(existing: set[str], base: str) -> str:
    if base.lower() not in existing:
        existing.add(base.lower())
        return base
    i = 1
    while f"{base}_{i}".lower() in existing:
        i += 1
    name = f"{base}_{i}"
    existing.add(name.lower())
    return name


_OFT_TYPE_NAMES = {
    ve.OFT_INTEGER: "Integer",
    ve.OFT_INTEGER64: "Integer64",
    ve.OFT_REAL: "Real",
    ve.OFT_STRING: "String",
}


def _append_field(schema: list[dict[str, Any]], name: str, ftype: int, width: int = 0, precision: int = 0) -> str:
    existing = {f["name"].lower() for f in schema}
    real_name = _unique_field_name(existing, name)
    schema.append({
        "index": len(schema),
        "name": real_name,
        "type": ftype,
        "typeName": _OFT_TYPE_NAMES.get(ftype, "String"),
        "width": width,
        "precision": precision,
    })
    return real_name


def _read_features_with_fids(
    lib,
    path: Path,
    layer_name: str | None,
    target_srs=None,
    selected_fids: set[int] | None = None,
    cancel: threading.Event | None = None,
    require_non_empty: bool = False,
    label: str = "输入图层",
) -> tuple[list[dict[str, Any]], list[tuple[int, dict[str, Any], Any]], int, Any, bool, dict[str, Any]]:
    """Read (fid, attrs, shapely_geom) records, optionally reprojected to target_srs."""
    ds, lyr = ve._open_vector_layer(lib, str(path), layer_name)
    transform = None
    reprojected = False
    srs_clone = None
    try:
        schema = ve._read_layer_schema(lib, lyr)
        gtype = int(lib.OGR_L_GetGeomType(lyr))
        srs = lib.OGR_L_GetSpatialRef(lyr)
        srs_info = ve._srs_info(lib, srs)
        if srs:
            srs_clone = lib.OSRClone(srs)
        if target_srs and srs:
            transform = ve._build_transform(lib, srs, target_srs)
            reprojected = transform is not None

        lib.OGR_L_ResetReading(lyr)
        records: list[tuple[int, dict[str, Any], Any]] = []
        idx = 0
        while True:
            if (idx & 255) == 0:
                _check_cancel(cancel)
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                fid = int(lib.OGR_F_GetFID(feat))
                if selected_fids is not None and fid not in selected_fids:
                    continue
                gref = lib.OGR_F_GetGeometryRef(feat)
                geom = ve._ogr_geom_to_shapely(lib, gref, transform) if gref else None
                if geom is None or geom.is_empty:
                    if require_non_empty:
                        raise ValueError(f"{label}的要素 {fid} 没有有效几何，请先检查数据。")
                    continue
                attrs = ve._read_feature_attrs(lib, feat, schema)
                records.append((fid, attrs, geom))
            finally:
                lib.OGR_F_Destroy(feat)
            idx += 1
        return schema, records, gtype, srs_clone, reprojected, srs_info
    except Exception:
        if srs_clone:
            lib.OSRDestroySpatialReference(srs_clone)
        raise
    finally:
        if transform:
            lib.OCTDestroyCoordinateTransformation(transform)
        lib.GDALClose(ds)


def _eval_numeric_param(
    mode: str,
    fixed_val: float,
    compiled_expr,
    attrs: dict[str, Any],
    fid: int,
    geom,
    label: str,
    integer: bool = False,
    min_val: float | None = None,
) -> float:
    if mode == "expression":
        raw = ve._eval_node(compiled_expr, attrs, fid, geom)
        num = ve._to_number(raw)
        if num is None or not math.isfinite(num):
            raise ValueError(f"要素 {fid} 的{label}表达式须返回有限数值。")
        val = float(num)
    else:
        val = float(fixed_val)
    if not math.isfinite(val):
        raise ValueError(f"{label}须为有限数值。")
    if integer:
        if abs(val - round(val)) > 1e-9:
            raise ValueError(f"要素 {fid} 的{label}须为整数。")
        val = float(int(round(val)))
    if min_val is not None and val < min_val:
        raise ValueError(f"要素 {fid} 的{label}不能小于 {min_val}。")
    return val


def _extract_polygons(geom) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    gt = geom.geom_type
    if gt == "Polygon":
        return [geom] if geom.area > 0 else []
    if gt == "MultiPolygon":
        return [p for p in geom.geoms if not p.is_empty and p.area > 0]
    if gt == "GeometryCollection":
        out: list[Polygon] = []
        for sub in geom.geoms:
            out.extend(_extract_polygons(sub))
        return out
    return []


def _to_poly_geom(geom):
    polys = _extract_polygons(vo._clean_geom(geom))
    if not polys:
        return None
    if len(polys) == 1:
        return polys[0]
    return MultiPolygon(polys)


def _haversine_meters(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance in meters on WGS84 mean earth radius."""
    r = 6371008.7714
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(max(0.0, a))))


def _srs_linear_to_meters(srs_info: dict[str, Any]) -> float:
    unit = str(srs_info.get("unit") or "").lower()
    if "kilometre" in unit or "kilometer" in unit or unit == "km":
        return 1000.0
    if "foot" in unit or "feet" in unit or unit == "ft":
        return 0.3048
    if "mile" in unit:
        return 1609.344
    return 1.0


def _bbox_center(geom) -> Point:
    minx, miny, maxx, maxy = geom.bounds
    return Point((minx + maxx) * 0.5, (miny + maxy) * 0.5)


def _find_k_nearest(
    ga,
    target_recs: list[tuple[int, dict[str, Any], Any]],
    tree: STRtree | None,
    k: int,
    max_dist: float | None,
    exclude_fid: int | None = None,
) -> list[tuple[int, float]]:
    """Return list of (target_index, distance) for up to k nearest targets (including exact ties)."""
    if not target_recs:
        return []
    candidates: list[int]
    if max_dist is not None and tree is not None:
        raw = tree.query(ga, predicate="dwithin", distance=max_dist)
        candidates = [int(i) for i in raw]
    elif k == 1 and max_dist is None and tree is not None and exclude_fid is None:
        try:
            idxs, dists = tree.query_nearest(ga, all_matches=True, return_distance=True)
            out = [(int(i), float(d)) for i, d in zip(idxs, dists)]
            out.sort(key=lambda x: (x[1], x[0]))
            return out
        except Exception:
            candidates = list(range(len(target_recs)))
    else:
        candidates = list(range(len(target_recs)))

    scored: list[tuple[float, int]] = []
    for idx in candidates:
        tfid, _, gb = target_recs[idx]
        if exclude_fid is not None and tfid == exclude_fid:
            continue
        d = float(ga.distance(gb))
        if max_dist is not None and d > max_dist + 1e-12:
            continue
        scored.append((d, idx))
    if not scored:
        return []
    scored.sort(key=lambda x: (x[0], x[1]))
    if k <= 0 or len(scored) <= k:
        return [(idx, d) for d, idx in scored]
    kth_dist = scored[k - 1][0]
    return [(idx, d) for d, idx in scored if d <= kth_dist + 1e-12]


def validate_task(params: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise ValueError("邻近分析参数格式无效")

    mode = str(params.get("mode") or "").strip().lower()
    if mode not in PROXIMITY_MODES:
        raise ValueError(f"不支持的邻近分析模式：{mode}")

    in_path_str = str(params.get("inputPath") or "").strip()
    if not in_path_str:
        raise ValueError("请选择输入矢量图层")
    in_path = Path(in_path_str).expanduser().resolve()
    if not in_path.exists():
        raise ValueError(f"输入数据源不存在：{in_path}")
    in_layer = str(params.get("inputLayer") or "").strip() or None

    overwrite = bool(params.get("overwrite"))
    output_mode = str(params.get("outputMode") or "file").strip().lower()
    if output_mode not in ("file", "temp"):
        output_mode = "file"

    source_paths: list[Path] = [in_path]
    spec: dict[str, Any] = {
        "mode": mode,
        "title": PROXIMITY_MODES[mode],
        "documentId": str(params.get("documentId") or "").strip(),
        "inputPath": str(in_path),
        "inputLayer": in_layer,
        "selectedFids": ve._parse_selected_fids(params.get("selectedFids")),
        "outputMode": output_mode,
        "overwrite": True if output_mode == "temp" else overwrite,
        "addToMap": bool(params.get("addToMap", True)),
    }

    if mode in ("buffer", "multi_ring_buffer", "single_sided_buffer"):
        dist_mode = str(params.get("distanceMode") or "fixed").strip().lower()
        if dist_mode not in ("fixed", "expression"):
            dist_mode = "fixed"
        spec["distanceMode"] = dist_mode
        if dist_mode == "expression":
            expr = str(params.get("distanceExpression") or "").strip()
            if not expr:
                raise ValueError("请输入缓冲距离表达式")
            ve.compile_expression(expr)
            spec["distanceExpression"] = expr
            spec["distance"] = 0.0
        else:
            try:
                dist = float(params.get("distance", 10.0))
            except (TypeError, ValueError):
                raise ValueError("缓冲距离须为有效数值")
            if not math.isfinite(dist):
                raise ValueError("缓冲距离须为有限数值")
            spec["distance"] = dist
            spec["distanceExpression"] = ""

        try:
            segs = int(params.get("segments", 8 if mode == "single_sided_buffer" else 5))
        except (TypeError, ValueError):
            raise ValueError("圆弧分段数须为正整数")
        if segs < 1 or segs > 1000:
            raise ValueError("圆弧分段数须在 1 至 1000 之间")
        spec["segments"] = segs

        if mode == "buffer":
            spec["dissolve"] = bool(params.get("dissolve", False))
            spec["separateDisjoint"] = bool(params.get("separateDisjoint", False)) and spec["dissolve"]
            cap = str(params.get("endCapStyle") or "round").strip().lower()
            join = str(params.get("joinStyle") or "round").strip().lower()
            spec["endCapStyle"] = _CAP_STYLES.get(cap, "round")
            spec["joinStyle"] = _JOIN_STYLES.get(join, "round")
            try:
                ml = float(params.get("miterLimit", 2.0))
            except (TypeError, ValueError):
                raise ValueError("尖角限制须为有效数值")
            if not math.isfinite(ml) or ml < 1.0:
                raise ValueError("尖角限制须大于等于 1")
            spec["miterLimit"] = ml

        elif mode == "multi_ring_buffer":
            rings_mode = str(params.get("ringsMode") or "fixed").strip().lower()
            if rings_mode not in ("fixed", "expression"):
                rings_mode = "fixed"
            spec["ringsMode"] = rings_mode
            if rings_mode == "expression":
                rexpr = str(params.get("ringsExpression") or "").strip()
                if not rexpr:
                    raise ValueError("请输入环数表达式")
                ve.compile_expression(rexpr)
                spec["ringsExpression"] = rexpr
                spec["rings"] = 1
            else:
                try:
                    rings = int(params.get("rings", 3))
                except (TypeError, ValueError):
                    raise ValueError("环数须为非负整数")
                if rings < 0 or rings > 500:
                    raise ValueError("环数须在 0 至 500 之间")
                spec["rings"] = rings
                spec["ringsExpression"] = ""

        elif mode == "single_sided_buffer":
            side = str(params.get("side") or "left").strip().lower()
            if side not in ("left", "right"):
                side = "left"
            spec["side"] = side
            join = str(params.get("joinStyle") or "round").strip().lower()
            spec["joinStyle"] = _JOIN_STYLES.get(join, "round")
            try:
                ml = float(params.get("miterLimit", 2.0))
            except (TypeError, ValueError):
                raise ValueError("尖角限制须为有效数值")
            if not math.isfinite(ml) or ml < 1.0:
                raise ValueError("尖角限制须大于等于 1")
            spec["miterLimit"] = ml

    elif mode in ("nearest", "distance_matrix", "nearest_hub", "shortest_line"):
        tgt_path_str = str(params.get("targetPath") or "").strip()
        if not tgt_path_str:
            raise ValueError("请选择目标图层")
        tgt_path = Path(tgt_path_str).expanduser().resolve()
        if not tgt_path.exists():
            raise ValueError(f"目标数据源不存在：{tgt_path}")
        tgt_layer = str(params.get("targetLayer") or "").strip() or None
        source_paths.append(tgt_path)
        spec["targetPath"] = str(tgt_path)
        spec["targetLayer"] = tgt_layer
        spec["targetSelectedFids"] = ve._parse_selected_fids(params.get("targetSelectedFids"))

        if mode == "nearest":
            try:
                nb = int(params.get("neighbors", 1))
            except (TypeError, ValueError):
                raise ValueError("近邻数量须为正整数")
            if nb < 1:
                raise ValueError("近邻数量须大于等于 1")
            spec["neighbors"] = nb
            raw_md = params.get("maxDistance")
            if raw_md is None or str(raw_md).strip() == "":
                spec["maxDistance"] = None
            else:
                try:
                    md = float(raw_md)
                except (TypeError, ValueError):
                    raise ValueError("最大距离须为非负数值")
                if not math.isfinite(md) or md < 0:
                    raise ValueError("最大距离须为非负有限数值")
                spec["maxDistance"] = md
            spec["discardNonMatching"] = bool(params.get("discardNonMatching", False))
            ftc = params.get("fieldsToCopy")
            spec["fieldsToCopy"] = [str(x) for x in ftc] if isinstance(ftc, list) and ftc else None
            unmatched_str = str(params.get("unmatchedPath") or "").strip()
            if unmatched_str:
                unm_path = ve._validate_output_path(unmatched_str, source_paths, overwrite, "未匹配要素输出文件")
                spec["unmatchedPath"] = str(unm_path)
            else:
                spec["unmatchedPath"] = ""

        elif mode == "distance_matrix":
            in_field = str(params.get("inputField") or "").strip()
            tgt_field = str(params.get("targetField") or "").strip()
            if not in_field:
                raise ValueError("请选择输入标识字段")
            if not tgt_field:
                raise ValueError("请选择目标标识字段")
            mtype = str(params.get("matrixType") or "linear").strip().lower()
            if mtype not in _MATRIX_TYPES:
                raise ValueError(f"不支持的矩阵类型：{mtype}")
            try:
                np_cnt = int(params.get("nearestPoints", 0))
            except (TypeError, ValueError):
                raise ValueError("最近目标数须为非负整数")
            if np_cnt < 0:
                raise ValueError("最近目标数不能为负数")
            spec["inputField"] = in_field
            spec["targetField"] = tgt_field
            spec["matrixType"] = mtype
            spec["nearestPoints"] = 0 if mtype == "standard" else np_cnt

        elif mode == "nearest_hub":
            if in_path == tgt_path and (in_layer or "") == (tgt_layer or ""):
                raise ValueError("最近目标距离的输入和目标不能是同一图层。")
            hub_field = str(params.get("hubField") or "").strip()
            if not hub_field:
                raise ValueError("请选择目标标识字段")
            unit = str(params.get("unit") or "meters").strip().lower()
            if unit not in _HUB_UNITS:
                unit = "meters"
            spec["hubField"] = hub_field
            spec["unit"] = unit

        elif mode == "shortest_line":
            method = str(params.get("method") or "nearest_point").strip().lower()
            if method not in _SHORTEST_METHODS:
                method = "nearest_point"
            try:
                nb = int(params.get("neighbors", 1))
            except (TypeError, ValueError):
                raise ValueError("最近目标数须为正整数")
            if nb < 1:
                raise ValueError("最近目标数须大于等于 1")
            raw_md = params.get("maxDistance")
            if raw_md is None or str(raw_md).strip() == "":
                spec["maxDistance"] = None
            else:
                try:
                    md = float(raw_md)
                except (TypeError, ValueError):
                    raise ValueError("最大搜索距离须为非负数值")
                if not math.isfinite(md) or md < 0:
                    raise ValueError("最大搜索距离须为非负有限数值")
                spec["maxDistance"] = None if md == 0 else md
            spec["method"] = method
            spec["neighbors"] = nb

    if output_mode == "temp":
        out_path = vo._make_temp_gpkg_path(in_layer or in_path.stem, mode)
    else:
        out_path_str = str(params.get("outputPath") or "").strip()
        if not out_path_str:
            raise ValueError("请指定输出文件路径")
        out_path = ve._validate_output_path(out_path_str, source_paths, overwrite, "输出文件")
    spec["outputPath"] = str(out_path)
    if spec.get("unmatchedPath") and Path(spec["unmatchedPath"]) == out_path:
        raise ValueError("未匹配要素输出路径不能与主输出路径相同")

    return spec


def run_task(
    spec: dict[str, Any],
    cancel: threading.Event | None = None,
    progress: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    mode = spec["mode"]

    def _prog(pct: int, msg: str) -> None:
        if progress:
            progress(max(0, min(100, int(pct))), msg)

    _prog(5, f"正在读取输入图层（{spec['title']}）...")
    lib = ve._get_gdal()
    in_path = Path(spec["inputPath"])
    require_geom = mode in ("distance_matrix", "nearest_hub", "shortest_line")
    in_schema, in_recs, in_gtype, in_srs, _, in_srs_info = _read_features_with_fids(
        lib, in_path, spec.get("inputLayer"), target_srs=None,
        selected_fids=spec.get("selectedFids"), cancel=cancel,
        require_non_empty=require_geom, label="输入图层",
    )

    reprojected = False
    out_schema: list[dict[str, Any]] = []
    out_recs: list[tuple[dict[str, Any], Any]] = []
    out_wkb = ve.WKB_MULTIPOLYGON
    unmatched_recs: list[tuple[dict[str, Any], Any]] = []

    try:
        if mode == "buffer":
            out_schema = list(in_schema)
            out_wkb = ve.WKB_MULTIPOLYGON
            in_field_names = [f["name"] for f in in_schema]
            dist_expr = ve.compile_expression(spec["distanceExpression"], in_field_names)[0] if spec["distanceMode"] == "expression" else None
            segs = spec["segments"]
            cap = spec["endCapStyle"]
            join = spec["joinStyle"]
            ml = spec["miterLimit"]
            buffered_list: list[tuple[dict[str, Any], Any]] = []
            total = max(1, len(in_recs))
            for i, (fid, attrs, geom) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(15 + int(60 * i / total), f"正在生成缓冲区 ({i + 1}/{len(in_recs)})...")
                d = _eval_numeric_param(spec["distanceMode"], spec["distance"], dist_expr, attrs, fid, geom, "缓冲距离")
                buf = _to_poly_geom(geom.buffer(d, quad_segs=segs, cap_style=cap, join_style=join, mitre_limit=ml))
                if buf is not None:
                    buffered_list.append((attrs, buf))
            if spec["dissolve"]:
                _prog(78, "正在融合缓冲区...")
                if buffered_list:
                    merged = _to_poly_geom(unary_union([g for _, g in buffered_list]))
                    first_attrs = buffered_list[0][0]
                    if merged is not None:
                        if spec["separateDisjoint"]:
                            for poly in _extract_polygons(merged):
                                out_recs.append((dict(first_attrs), poly))
                        else:
                            out_recs.append((dict(first_attrs), merged))
            else:
                out_recs = buffered_list

        elif mode == "multi_ring_buffer":
            out_schema = [dict(f) for f in in_schema]
            ring_id_field = _append_field(out_schema, "ringId", ve.OFT_INTEGER)
            dist_field = _append_field(out_schema, "distance", ve.OFT_REAL)
            out_wkb = ve.WKB_MULTIPOLYGON
            in_field_names = [f["name"] for f in in_schema]
            dist_expr = ve.compile_expression(spec["distanceExpression"], in_field_names)[0] if spec["distanceMode"] == "expression" else None
            rings_expr = ve.compile_expression(spec["ringsExpression"], in_field_names)[0] if spec["ringsMode"] == "expression" else None
            segs = spec["segments"]
            total = max(1, len(in_recs))
            for i, (fid, attrs, geom) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(15 + int(65 * i / total), f"正在生成多环缓冲区 ({i + 1}/{len(in_recs)})...")
                n_rings = int(_eval_numeric_param(
                    spec["ringsMode"], spec["rings"], rings_expr, attrs, fid, geom, "环数", integer=True, min_val=0
                ))
                ring_w = _eval_numeric_param(
                    spec["distanceMode"], spec["distance"], dist_expr, attrs, fid, geom, "环宽"
                )
                if ring_w >= 0:
                    if n_rings == 0:
                        continue
                    prev = None
                    for k in range(1, n_rings + 1):
                        cur = _to_poly_geom(geom.buffer(k * ring_w, quad_segs=segs))
                        if cur is None:
                            continue
                        ring_geom = cur if prev is None else _to_poly_geom(cur.difference(prev))
                        prev = cur
                        if ring_geom is not None:
                            rec_attrs = dict(attrs)
                            rec_attrs[ring_id_field] = k
                            rec_attrs[dist_field] = round(k * ring_w, 12)
                            out_recs.append((rec_attrs, ring_geom))
                else:
                    prev = _to_poly_geom(geom)
                    if prev is None:
                        continue
                    for k in range(1, n_rings + 1):
                        cur = _to_poly_geom(geom.buffer(k * ring_w, quad_segs=segs))
                        ring_geom = prev if cur is None else _to_poly_geom(prev.difference(cur))
                        if ring_geom is not None:
                            rec_attrs = dict(attrs)
                            rec_attrs[ring_id_field] = k
                            rec_attrs[dist_field] = round(k * ring_w, 12)
                            out_recs.append((rec_attrs, ring_geom))
                        prev = cur
                        if prev is None:
                            break
                    if prev is not None:
                        rec_attrs = dict(attrs)
                        rec_attrs[ring_id_field] = n_rings + 1
                        rec_attrs[dist_field] = round(n_rings * ring_w, 12)
                        out_recs.append((rec_attrs, prev))

        elif mode == "single_sided_buffer":
            if vo._geom_dim_from_wkb(in_gtype) != 1:
                raise ValueError("单侧缓冲区仅支持线图层，请选择线类型的输入图层。")
            out_schema = list(in_schema)
            out_wkb = ve.WKB_MULTIPOLYGON
            in_field_names = [f["name"] for f in in_schema]
            dist_expr = ve.compile_expression(spec["distanceExpression"], in_field_names)[0] if spec["distanceMode"] == "expression" else None
            segs = spec["segments"]
            join = spec["joinStyle"]
            ml = spec["miterLimit"]
            sign = 1.0 if spec["side"] == "left" else -1.0
            total = max(1, len(in_recs))
            for i, (fid, attrs, geom) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(15 + int(65 * i / total), f"正在生成单侧缓冲区 ({i + 1}/{len(in_recs)})...")
                d = _eval_numeric_param(spec["distanceMode"], spec["distance"], dist_expr, attrs, fid, geom, "缓冲距离")
                signed = d * sign
                if abs(signed) <= 1e-15:
                    continue
                buf = _to_poly_geom(geom.buffer(signed, quad_segs=segs, join_style=join, mitre_limit=ml, single_sided=True))
                if buf is not None:
                    out_recs.append((attrs, buf))

        elif mode == "nearest":
            _prog(12, "正在读取近邻图层...")
            nb_schema, nb_recs, _, nb_srs, rep, _ = _read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, require_non_empty=False, label="近邻图层",
            )
            if nb_srs:
                lib.OSRDestroySpatialReference(nb_srs)
            reprojected = rep

            out_schema, map_in, map_nb = vo._merge_schemas(
                in_schema, nb_schema, keep_a=None, keep_b=spec.get("fieldsToCopy")
            )
            f_n = _append_field(out_schema, "n", ve.OFT_INTEGER)
            f_dist = _append_field(out_schema, "distance", ve.OFT_REAL)
            f_fx = _append_field(out_schema, "feature_x", ve.OFT_REAL)
            f_fy = _append_field(out_schema, "feature_y", ve.OFT_REAL)
            f_nx = _append_field(out_schema, "nearest_x", ve.OFT_REAL)
            f_ny = _append_field(out_schema, "nearest_y", ve.OFT_REAL)
            out_wkb = vo._wkb_multi_for_dim(vo._geom_dim_from_wkb(in_gtype))

            tree = STRtree([g for _, _, g in nb_recs]) if nb_recs else None
            k = spec["neighbors"]
            max_d = spec["maxDistance"]
            discard = spec["discardNonMatching"]
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在执行近邻分析 ({i + 1}/{len(in_recs)})...")
                hits = _find_k_nearest(ga, nb_recs, tree, k, max_d)
                if not hits:
                    unmatched_recs.append((dict(attrs_in), ga))
                    if not discard:
                        rec = vo._combine_attrs(attrs_in, {}, map_in, map_nb)
                        rec[f_n] = None
                        rec[f_dist] = None
                        rec[f_fx] = None
                        rec[f_fy] = None
                        rec[f_nx] = None
                        rec[f_ny] = None
                        out_recs.append((rec, ga))
                else:
                    for rank, (nb_idx, d) in enumerate(hits, start=1):
                        _, attrs_nb, gb = nb_recs[nb_idx]
                        p_in, p_nb = nearest_points(ga, gb)
                        rec = vo._combine_attrs(attrs_in, attrs_nb, map_in, map_nb)
                        rec[f_n] = rank
                        rec[f_dist] = d
                        rec[f_fx] = float(p_in.x)
                        rec[f_fy] = float(p_in.y)
                        rec[f_nx] = float(p_nb.x)
                        rec[f_ny] = float(p_nb.y)
                        out_recs.append((rec, ga))

        elif mode == "distance_matrix":
            in_base = int(in_gtype) & 0xFF
            if in_base != ve.WKB_POINT:
                raise ValueError("距离矩阵只接受单部件点图层，请先将多点转换为单点。")
            _prog(12, "正在读取目标点图层...")
            tgt_schema, tgt_recs, tgt_gtype, tgt_srs, rep, _ = _read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, require_non_empty=True, label="目标图层",
            )
            if tgt_srs:
                lib.OSRDestroySpatialReference(tgt_srs)
            reprojected = rep
            tgt_base = int(tgt_gtype) & 0xFF
            if tgt_base != ve.WKB_POINT:
                raise ValueError("距离矩阵只接受单部件点图层，请先将多点转换为单点。")

            if not in_recs:
                raise ValueError("输入图层的当前处理范围没有点，无法计算距离矩阵。")
            if not tgt_recs:
                raise ValueError("目标图层的当前处理范围没有点，无法计算距离矩阵。")

            in_field = spec["inputField"]
            tgt_field = spec["targetField"]
            mtype = spec["matrixType"]
            same_layer = (
                Path(spec["inputPath"]) == Path(spec["targetPath"])
                and (spec.get("inputLayer") or "") == (spec.get("targetLayer") or "")
            )

            in_ids: list[str] = []
            seen_in: set[str] = set()
            for fid, attrs, geom in in_recs:
                if geom.geom_type != "Point":
                    raise ValueError("距离矩阵只接受单部件点图层，请先将多点转换为单点。")
                val = attrs.get(in_field)
                if val is None or not str(val).strip():
                    raise ValueError(f"输入图层的唯一标识字段含空值（要素 {fid}）。")
                sid = str(val)
                if sid in seen_in:
                    raise ValueError(f"输入图层的唯一标识字段存在重复值：{sid}。")
                seen_in.add(sid)
                in_ids.append(sid)

            tgt_ids: list[str] = []
            seen_tgt: set[str] = set()
            for fid, attrs, geom in tgt_recs:
                if geom.geom_type != "Point":
                    raise ValueError("距离矩阵只接受单部件点图层，请先将多点转换为单点。")
                val = attrs.get(tgt_field)
                if val is None or not str(val).strip():
                    raise ValueError(f"目标图层的唯一标识字段含空值（要素 {fid}）。")
                sid = str(val)
                key = sid.casefold() if mtype == "standard" else sid
                if mtype == "standard" and key == "id":
                    raise ValueError("标准矩阵的目标标识不能为 ID，否则会与输入编号列冲突。")
                if key in seen_tgt:
                    raise ValueError(f"目标图层的唯一标识字段存在重复值：{sid}。")
                seen_tgt.add(key)
                tgt_ids.append(sid)

            if mtype == "summary" and same_layer and len(tgt_recs) == 1:
                raise ValueError("同一图层仅一个点时，排除自身后没有目标，无法生成汇总矩阵。")

            out_wkb = ve.WKB_POINT
            k = spec["nearestPoints"]
            total = max(1, len(in_recs))

            if mtype == "linear":
                out_schema = []
                f_in = _append_field(out_schema, "InputID", ve.OFT_STRING)
                f_tg = _append_field(out_schema, "TargetID", ve.OFT_STRING)
                f_d = _append_field(out_schema, "Distance", ve.OFT_REAL)
                for i, (fid, _, ga) in enumerate(in_recs):
                    if (i & 63) == 0:
                        _check_cancel(cancel)
                        _prog(20 + int(60 * i / total), f"正在计算线性距离矩阵 ({i + 1}/{len(in_recs)})...")
                    hits = _find_k_nearest(ga, tgt_recs, None, k, None, exclude_fid=fid if same_layer else None)
                    for tidx, d in hits:
                        out_recs.append(({f_in: in_ids[i], f_tg: tgt_ids[tidx], f_d: d}, ga))

            elif mtype == "standard":
                out_schema = []
                f_id = _append_field(out_schema, "ID", ve.OFT_STRING)
                col_names = [_append_field(out_schema, tid, ve.OFT_REAL) for tid in tgt_ids]
                for i, (fid, _, ga) in enumerate(in_recs):
                    if (i & 63) == 0:
                        _check_cancel(cancel)
                        _prog(20 + int(60 * i / total), f"正在计算标准距离矩阵 ({i + 1}/{len(in_recs)})...")
                    rec: dict[str, Any] = {f_id: in_ids[i]}
                    for j, (tfid, _, gb) in enumerate(tgt_recs):
                        rec[col_names[j]] = 0.0 if (same_layer and tfid == fid) else float(ga.distance(gb))
                    out_recs.append((rec, ga))

            elif mtype == "summary":
                out_schema = []
                f_in = _append_field(out_schema, "InputID", ve.OFT_STRING)
                f_mean = _append_field(out_schema, "MEAN", ve.OFT_REAL)
                f_std = _append_field(out_schema, "STDDEV", ve.OFT_REAL)
                f_min = _append_field(out_schema, "MIN", ve.OFT_REAL)
                f_max = _append_field(out_schema, "MAX", ve.OFT_REAL)
                for i, (fid, _, ga) in enumerate(in_recs):
                    if (i & 63) == 0:
                        _check_cancel(cancel)
                        _prog(20 + int(60 * i / total), f"正在计算汇总距离矩阵 ({i + 1}/{len(in_recs)})...")
                    hits = _find_k_nearest(ga, tgt_recs, None, k, None, exclude_fid=fid if same_layer else None)
                    dists = [d for _, d in hits]
                    if not dists:
                        continue
                    mean_v = sum(dists) / len(dists)
                    var_v = sum((x - mean_v) ** 2 for x in dists) / len(dists)
                    out_recs.append(({
                        f_in: in_ids[i],
                        f_mean: mean_v,
                        f_std: math.sqrt(var_v),
                        f_min: min(dists),
                        f_max: max(dists),
                    }, ga))

        elif mode == "nearest_hub":
            _prog(12, "正在读取目标图层...")
            hub_schema, hub_recs, _, hub_srs, rep, _ = _read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, require_non_empty=True, label="目标图层",
            )
            if hub_srs:
                lib.OSRDestroySpatialReference(hub_srs)
            reprojected = rep
            if not hub_recs:
                raise ValueError("目标图层没有有效要素。")

            hub_field = spec["hubField"]
            unit = spec["unit"]
            is_geo = bool(in_srs_info.get("isGeographic"))
            linear_to_m = _srs_linear_to_meters(in_srs_info)

            hub_centers = [_bbox_center(g) for _, _, g in hub_recs]
            hub_tree = STRtree(hub_centers)

            out_schema = [dict(f) for f in in_schema]
            f_hname = _append_field(out_schema, "HubName", ve.OFT_STRING)
            f_hdist = _append_field(out_schema, "HubDist", ve.OFT_REAL)
            out_wkb = ve.WKB_POINT
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在计算最近目标距离 ({i + 1}/{len(in_recs)})...")
                c_in = _bbox_center(ga)
                nearest_idx = int(hub_tree.nearest(c_in))
                c_hub = hub_centers[nearest_idx]
                _, hub_attrs, _ = hub_recs[nearest_idx]
                h_val = hub_attrs.get(hub_field)
                planar_d = float(c_in.distance(c_hub))
                if unit == "layer":
                    dist_val = planar_d
                else:
                    meters = _haversine_meters(c_in.x, c_in.y, c_hub.x, c_hub.y) if is_geo else planar_d * linear_to_m
                    dist_val = meters / _UNIT_METERS[unit]
                rec = dict(attrs_in)
                rec[f_hname] = "" if h_val is None else str(h_val)
                rec[f_hdist] = dist_val
                out_recs.append((rec, c_in))

        elif mode == "shortest_line":
            _prog(12, "正在读取目标图层...")
            dst_schema, dst_recs, _, dst_srs, rep, _ = _read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, require_non_empty=True, label="目标图层",
            )
            if dst_srs:
                lib.OSRDestroySpatialReference(dst_srs)
            reprojected = rep

            out_schema, map_in, map_dst = vo._merge_schemas(in_schema, dst_schema)
            f_dist = _append_field(out_schema, "distance", ve.OFT_REAL)
            out_wkb = ve.WKB_LINESTRING

            tree = STRtree([g for _, _, g in dst_recs]) if dst_recs else None
            k = spec["neighbors"]
            max_d = spec["maxDistance"]
            method = spec["method"]
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在生成要素间最短连线 ({i + 1}/{len(in_recs)})...")
                hits = _find_k_nearest(ga, dst_recs, tree, k, max_d)
                for dst_idx, _ in hits:
                    _, attrs_dst, gb = dst_recs[dst_idx]
                    if method == "centroid":
                        target_pt = gb.centroid
                        p_src, _ = nearest_points(ga, target_pt)
                        p_dst = target_pt
                    else:
                        p_src, p_dst = nearest_points(ga, gb)
                    line = LineString([(float(p_src.x), float(p_src.y)), (float(p_dst.x), float(p_dst.y))])
                    rec = vo._combine_attrs(attrs_in, attrs_dst, map_in, map_dst)
                    rec[f_dist] = float(p_src.distance(p_dst))
                    out_recs.append((rec, line))

        _check_cancel(cancel)
        _prog(85, f"正在写入结果文件（共 {len(out_recs)} 个要素）...")

        out_path = Path(spec["outputPath"])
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

        unmatched_written = 0
        unmatched_path_str = spec.get("unmatchedPath") or ""
        if mode == "nearest" and unmatched_path_str:
            _prog(93, f"正在写入未匹配要素（共 {len(unmatched_recs)} 个）...")
            unm_path = Path(unmatched_path_str)
            unm_wkb = vo._wkb_multi_for_dim(vo._geom_dim_from_wkb(in_gtype))
            unm_writer = ve._VectorWriter(
                lib, unm_path, unm_path.stem, in_srs, unm_wkb, in_schema, overwrite=spec["overwrite"]
            )
            try:
                for attrs, geom in unmatched_recs:
                    unm_writer.write(attrs, geom)
                unm_writer.commit()
                unmatched_written = unm_writer.count
            except Exception:
                unm_writer.abort()
                raise

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        _prog(100, f"{spec['title']}完成，生成 {writer.count} 个要素")
        res: dict[str, Any] = {
            "mode": mode,
            "title": spec["title"],
            "inputCount": len(in_recs),
            "outputCount": writer.count,
            "outputPath": str(out_path),
            "reprojected": reprojected,
            "elapsedMs": elapsed_ms,
        }
        if mode == "nearest" and unmatched_path_str:
            res["unmatchedCount"] = unmatched_written
            res["unmatchedPath"] = unmatched_path_str
        return res
    finally:
        if in_srs:
            lib.OSRDestroySpatialReference(in_srs)
