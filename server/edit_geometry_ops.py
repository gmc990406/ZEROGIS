# -*- coding: utf-8 -*-
"""Spatial geometry operations for ZEROGIS Editor (reshape, merge, divide, align, transform).

All operations accept WGS84 (EPSG:4326) GeoJSON geometries, project to Web Mercator (EPSG:3857)
for metric planar computation using Shapely 2.x + NumPy, and return WGS84 GeoJSON results
ready for GWEditor's /api/edit/command (replaceGeometry / create / delete) draft pipeline.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import shapely
from shapely import make_valid, unary_union
from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
    mapping,
    shape,
)
from shapely.ops import linemerge, nearest_points, split as shp_split, transform as shp_transform
from shapely.strtree import STRtree

_EARTH_R = 6378137.0
_MAX_LAT = 85.05112877980659


def _wgs_to_3857_xy(x: float, y: float) -> tuple[float, float]:
    clamped_lat = max(-_MAX_LAT, min(_MAX_LAT, float(y)))
    mx = _EARTH_R * math.radians(float(x))
    my = _EARTH_R * math.log(math.tan(math.pi / 4.0 + math.radians(clamped_lat) / 2.0))
    return mx, my


def _3857_to_wgs_xy(x: float, y: float) -> tuple[float, float]:
    lng = math.degrees(float(x) / _EARTH_R)
    lat = math.degrees(2.0 * math.atan(math.exp(float(y) / _EARTH_R)) - math.pi / 2.0)
    return lng, lat


def _to_3857(geom):
    def _fn(x, y, z=None):
        if isinstance(x, (int, float)):
            return _wgs_to_3857_xy(x, y)
        xs = []
        ys = []
        for xi, yi in zip(x, y):
            mx, my = _wgs_to_3857_xy(xi, yi)
            xs.append(mx)
            ys.append(my)
        return xs, ys

    return shp_transform(_fn, geom)


def _to_4326(geom):
    def _fn(x, y, z=None):
        if isinstance(x, (int, float)):
            return _3857_to_wgs_xy(x, y)
        xs = []
        ys = []
        for xi, yi in zip(x, y):
            lx, ly = _3857_to_wgs_xy(xi, yi)
            xs.append(lx)
            ys.append(ly)
        return xs, ys

    return shp_transform(_fn, geom)


def _from_geojson(gj: dict[str, Any]):
    if not isinstance(gj, dict):
        raise ValueError("无效的 GeoJSON 几何对象")
    geom = shape(gj)
    if not geom.is_valid:
        geom = make_valid(geom)
    return _to_3857(geom)


def _to_geojson(geom) -> dict[str, Any]:
    if not geom.is_valid:
        geom = make_valid(geom)
    return mapping(_to_4326(geom))


def _extract_polygons(geom) -> list[Polygon]:
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom] if geom.area > 1e-8 else []
    if isinstance(geom, (MultiPolygon, GeometryCollection)):
        out: list[Polygon] = []
        for g in geom.geoms:
            out.extend(_extract_polygons(g))
        return out
    return []


def _extract_lines(geom) -> list[LineString]:
    if geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom] if geom.length > 1e-6 else []
    if isinstance(geom, (MultiLineString, GeometryCollection)):
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(_extract_lines(g))
        return out
    return []


def _extract_points(geom) -> list[Point]:
    if geom.is_empty:
        return []
    if isinstance(geom, Point):
        return [geom]
    if isinstance(geom, (MultiPoint, GeometryCollection)):
        out: list[Point] = []
        for g in geom.geoms:
            out.extend(_extract_points(g))
        return out
    return []


# ---------------------------------------------------------------------------
# 1. Reshape (修整要素) — returns all candidates (cut / extend / single-cut)
# ---------------------------------------------------------------------------
def op_reshape(payload: dict[str, Any]) -> dict[str, Any]:
    target_gj = payload.get("target")
    sketch_gj = payload.get("sketch")
    single_intersection = bool(payload.get("singleIntersection"))
    if not target_gj or not sketch_gj:
        raise ValueError("修整要素需要目标几何与修整线几何")
    target = _from_geojson(target_gj)
    sketch = _from_geojson(sketch_gj)
    if isinstance(sketch, MultiLineString):
        sketch = linemerge(sketch)
    if not isinstance(sketch, LineString) or sketch.length < 1e-4:
        raise ValueError("修整线长度过短或不是有效线几何")

    polys = _extract_polygons(target)
    if polys:
        cand_geoms: list[tuple[str, Any, float]] = []
        # 1) Interior split
        try:
            pieces = shp_split(target, sketch)
            parts = _extract_polygons(pieces)
            if len(parts) >= 2:
                parts.sort(key=lambda p: p.area, reverse=True)
                for idx, p in enumerate(parts):
                    g = MultiPolygon([p]) if isinstance(target, MultiPolygon) else p
                    lbl = "保留较大侧" if idx == 0 else f"保留第 {idx + 1} 侧"
                    cand_geoms.append((lbl, g, float(p.area)))
        except Exception:
            pass
        # 2) Exterior extension (sketch loops outside boundary and rejoins)
        try:
            boundary_line = target.boundary
            merged_lines = unary_union([boundary_line, sketch])
            from shapely.ops import polygonize
            new_polys = [p for p in polygonize(merged_lines) if p.area > 1e-4]
            ext_polys = [p for p in new_polys if p.difference(target).area > 0.5 * p.area]
            if ext_polys:
                extended = unary_union([target, *ext_polys])
                ext_parts = _extract_polygons(extended)
                if ext_parts:
                    best_ext = unary_union(ext_parts)
                    if best_ext.area > target.area + 1e-3:
                        g = MultiPolygon([best_ext]) if (isinstance(target, MultiPolygon) and isinstance(best_ext, Polygon)) else best_ext
                        cand_geoms.insert(0, ("外扩合并结果", g, float(best_ext.area)))
        except Exception:
            pass

        if not cand_geoms:
            raise ValueError("修整线未与面要素形成有效切割或外扩（请确保修整线穿过面边界至少两次）")

        # Filter microscopic slivers and cap to top 6 candidates to keep preview instantaneous
        min_area = max(1e-4, float(target.area) * 1e-4)
        cand_geoms = [c for c in cand_geoms if c[2] >= min_area][:6] or cand_geoms[:2]

        def _preview_gj(g):
            try:
                if shapely.get_num_coordinates(g) > 1200:
                    return _to_geojson(g.simplify(0.8, preserve_topology=True))
            except Exception:
                pass
            return _to_geojson(g)

        candidates = [
            {
                "label": lbl,
                "geometry": _to_geojson(g),
                "previewGeometry": _preview_gj(g),
                "metric": round(area, 2),
                "unit": "m²",
            }
            for lbl, g, area in cand_geoms
        ]
        return {
            "geometry": candidates[0]["geometry"],
            "candidates": candidates,
            "partsCount": len(candidates),
        }

    lines = _extract_lines(target)
    if lines:
        cand_geoms_l: list[tuple[str, Any, float]] = []
        inter = target.intersection(sketch)
        pts = _extract_points(inter)
        if len(pts) >= 2 and not single_intersection:
            line = lines[0] if len(lines) == 1 else linemerge(lines)
            if isinstance(line, LineString):
                d_list = sorted((line.project(p), p) for p in pts)
                d_start, p_start = d_list[0]
                d_end, p_end = d_list[-1]
                s_start = sketch.project(p_start)
                s_end = sketch.project(p_end)
                from shapely.ops import substring
                sub_sketch = substring(sketch, min(s_start, s_end), max(s_start, s_end))
                if s_start > s_end:
                    sub_sketch = LineString(list(sub_sketch.coords)[::-1])
                head = substring(line, 0.0, d_start) if d_start > 1e-6 else None
                tail = substring(line, d_end, line.length) if (line.length - d_end) > 1e-6 else None
                coords = []
                if head and not head.is_empty:
                    coords.extend(list(head.coords))
                coords.extend(list(sub_sketch.coords)[1:] if coords else list(sub_sketch.coords))
                if tail and not tail.is_empty:
                    coords.extend(list(tail.coords)[1:])
                if len(coords) >= 2:
                    new_line = LineString(coords)
                    res_g = MultiLineString([new_line]) if isinstance(target, MultiLineString) else new_line
                    cand_geoms_l.append(("替换中间段", res_g, float(new_line.length)))

        pieces = shp_split(target, sketch)
        parts = _extract_lines(pieces)
        if len(parts) >= 2:
            parts.sort(key=lambda l: l.length, reverse=True)
            for idx, l in enumerate(parts):
                res_g = MultiLineString([l]) if isinstance(target, MultiLineString) else l
                lbl = "保留较长段" if idx == 0 else f"保留第 {idx + 1} 段"
                cand_geoms_l.append((lbl, res_g, float(l.length)))

        if not cand_geoms_l:
            raise ValueError("修整线未与线要素相交（请确保修整线至少穿过线要素一次）")

        candidates = [
            {
                "label": lbl,
                "geometry": _to_geojson(g),
                "metric": round(length, 2),
                "unit": "m",
            }
            for lbl, g, length in cand_geoms_l
        ]
        return {
            "geometry": candidates[0]["geometry"],
            "candidates": candidates,
            "partsCount": len(candidates),
        }

    raise ValueError("修整要素仅支持线要素或面要素")


# ---------------------------------------------------------------------------
# 2. Merge (合并)
# ---------------------------------------------------------------------------
def op_merge(payload: dict[str, Any]) -> dict[str, Any]:
    geoms_gj = payload.get("geometries") or []
    if len(geoms_gj) < 2:
        raise ValueError("合并至少需要 2 个要素")
    geoms = [_from_geojson(g) for g in geoms_gj]
    merged = unary_union(geoms)
    if merged.is_empty:
        raise ValueError("合并结果为空")
    is_lines = all(bool(_extract_lines(g)) and not _extract_polygons(g) for g in geoms)
    if is_lines:
        lines = _extract_lines(merged)
        if lines:
            merged = linemerge(lines)
    metric = round(float(merged.length if is_lines else merged.area), 2)
    unit = "m" if is_lines else "m²"
    preview_gj = _to_geojson(merged)
    try:
        if shapely.get_num_coordinates(merged) > 1200:
            preview_gj = _to_geojson(merged.simplify(0.8, preserve_topology=True))
    except Exception:
        pass
    return {
        "geometry": _to_geojson(merged),
        "previewGeometry": preview_gj,
        "metric": metric,
        "unit": unit,
    }


# ---------------------------------------------------------------------------
# 3. Divide / Split (分割)
# ---------------------------------------------------------------------------
def op_divide(payload: dict[str, Any]) -> dict[str, Any]:
    targets = payload.get("targets") or []
    splitter_gj = payload.get("splitter")
    if not targets or not splitter_gj:
        raise ValueError("分割需要目标要素与分割线")
    splitter = _from_geojson(splitter_gj)
    if isinstance(splitter, MultiLineString):
        splitter = linemerge(splitter)

    results = []
    for item in targets:
        fid = item.get("fid")
        geom = _from_geojson(item.get("geometry"))
        if not geom.intersects(splitter):
            continue
        pieces = shp_split(geom, splitter)
        if _extract_polygons(geom):
            parts = _extract_polygons(pieces)
        elif _extract_lines(geom):
            parts = _extract_lines(pieces)
        else:
            parts = []
        if len(parts) >= 2:
            results.append({
                "fid": fid,
                "parts": [_to_geojson(p) for p in parts],
            })
    if not results:
        raise ValueError("分割线未将任何目标要素切分为多个部分")
    return {"results": results, "splitCount": len(results)}


# ---------------------------------------------------------------------------
# 4. Align (对齐要素)
# ---------------------------------------------------------------------------
def op_align(payload: dict[str, Any]) -> dict[str, Any]:
    targets = payload.get("targets") or []
    refs_gj = payload.get("references") or []
    tolerance = float(payload.get("toleranceMeters") or 5.0)
    mode = str(payload.get("behavior") or "prefer_nodes_insert")
    if not targets:
        raise ValueError("缺少待对齐要素")
    if not refs_gj:
        raise ValueError("缺少参考要素")
    if tolerance <= 0:
        raise ValueError("对齐容差必须大于 0")

    ref_geoms = [_to_3857(_from_geojson(g)) for g in refs_gj]
    ref_tree = STRtree(ref_geoms)

    ref_pts: list[Point] = []
    for rg in ref_geoms:
        for c in shapely.get_coordinates(rg):
            ref_pts.append(Point(c[0], c[1]))
    pt_tree = STRtree(ref_pts) if ref_pts else None

    def _snap_coord(x: float, y: float) -> tuple[float, float, bool]:
        p = Point(x, y)
        if mode in {"prefer_nodes_insert", "prefer_nodes_no_insert", "endpoints_only"} and pt_tree is not None:
            idx = pt_tree.nearest(p)
            if idx is not None:
                np_pt = ref_pts[int(idx)]
                if p.distance(np_pt) <= tolerance:
                    return np_pt.x, np_pt.y, True
            if mode == "prefer_nodes_no_insert":
                return x, y, False
        cand_idxs = ref_tree.query(p.buffer(tolerance))
        best_pt = None
        best_d = tolerance
        for ci in cand_idxs:
            rg = ref_geoms[int(ci)]
            target_geom = rg.boundary if isinstance(rg, (Polygon, MultiPolygon)) else rg
            _, q = nearest_points(p, target_geom)
            d = p.distance(q)
            if d <= best_d:
                best_d = d
                best_pt = q
        if best_pt is not None:
            return best_pt.x, best_pt.y, True
        return x, y, False

    def _align_ring(coords: list[tuple[float, float]], closed: bool) -> tuple[list[tuple[float, float]], int]:
        out = []
        moved = 0
        n = len(coords)
        for i, (x, y) in enumerate(coords):
            if mode == "endpoints_only" and not closed and i not in (0, n - 1):
                out.append((x, y))
                continue
            nx, ny, changed = _snap_coord(x, y)
            if changed:
                moved += 1
            out.append((nx, ny))
        if closed and len(out) >= 3 and out[0] != out[-1]:
            out[-1] = out[0]
        return out, moved

    def _align_geom(g) -> tuple[Any, int]:
        if isinstance(g, Point):
            nx, ny, changed = _snap_coord(g.x, g.y)
            return Point(nx, ny), int(changed)
        if isinstance(g, LineString):
            c, m = _align_ring(list(g.coords), False)
            return LineString(c), m
        if isinstance(g, Polygon):
            ext, m1 = _align_ring(list(g.exterior.coords), True)
            holes = []
            m_tot = m1
            for r in g.interiors:
                hc, mh = _align_ring(list(r.coords), True)
                holes.append(hc)
                m_tot += mh
            return Polygon(ext, holes), m_tot
        if isinstance(g, MultiPoint):
            pts, tot = [], 0
            for sg in g.geoms:
                ng, m = _align_geom(sg)
                pts.append(ng)
                tot += m
            return MultiPoint(pts), tot
        if isinstance(g, MultiLineString):
            lns, tot = [], 0
            for sg in g.geoms:
                ng, m = _align_geom(sg)
                lns.append(ng)
                tot += m
            return MultiLineString(lns), tot
        if isinstance(g, MultiPolygon):
            pls, tot = [], 0
            for sg in g.geoms:
                ng, m = _align_geom(sg)
                pls.append(ng)
                tot += m
            return MultiPolygon(pls), tot
        return g, 0

    results = []
    total_moved_vertices = 0
    for item in targets:
        fid = item.get("fid")
        g = _to_3857(_from_geojson(item.get("geometry")))
        ng, mv = _align_geom(g)
        if mv > 0:
            total_moved_vertices += mv
            results.append({"fid": fid, "geometry": _to_geojson(_to_4326(ng)), "movedVertices": mv})

    return {
        "results": results,
        "changedFeatures": len(results),
        "movedVertices": total_moved_vertices,
    }


# ---------------------------------------------------------------------------
# 5. Control-Point Transform (控制点变换: Similarity 2D / Affine)
# ---------------------------------------------------------------------------
def _solve_similarity(src_xy: np.ndarray, dst_xy: np.ndarray):
    n = src_xy.shape[0]
    A = np.zeros((2 * n, 4), dtype=float)
    B = np.zeros((2 * n,), dtype=float)
    for i in range(n):
        x, y = src_xy[i]
        u, v = dst_xy[i]
        A[2 * i] = [x, -y, 1.0, 0.0]
        A[2 * i + 1] = [y, x, 0.0, 1.0]
        B[2 * i] = u
        B[2 * i + 1] = v
    params, *_ = np.linalg.lstsq(A, B, rcond=None)
    a, b, tx, ty = params

    def _apply(x: float, y: float) -> tuple[float, float]:
        return a * x - b * y + tx, b * x + a * y + ty

    return _apply


def _solve_affine(src_xy: np.ndarray, dst_xy: np.ndarray):
    n = src_xy.shape[0]
    A = np.zeros((2 * n, 6), dtype=float)
    B = np.zeros((2 * n,), dtype=float)
    for i in range(n):
        x, y = src_xy[i]
        u, v = dst_xy[i]
        A[2 * i] = [x, y, 1.0, 0.0, 0.0, 0.0]
        A[2 * i + 1] = [0.0, 0.0, 0.0, x, y, 1.0]
        B[2 * i] = u
        B[2 * i + 1] = v
    params, *_ = np.linalg.lstsq(A, B, rcond=None)
    a, b, tx, c, d, ty = params

    def _apply(x: float, y: float) -> tuple[float, float]:
        return a * x + b * y + tx, c * x + d * y + ty

    return _apply


def op_transform(payload: dict[str, Any]) -> dict[str, Any]:
    method = str(payload.get("method") or "similarity")
    links = payload.get("links") or []
    targets = payload.get("targets") or []
    solve_only = bool(payload.get("solveOnly"))

    min_links = 3 if method == "affine" else 2
    if len(links) < min_links:
        raise ValueError(f"{'仿射变换' if method == 'affine' else '相似变换'}至少需要 {min_links} 对控制点链接")

    src_xy = np.array([_wgs_to_3857_xy(lk["src"][0], lk["src"][1]) for lk in links], dtype=float)
    dst_xy = np.array([_wgs_to_3857_xy(lk["dst"][0], lk["dst"][1]) for lk in links], dtype=float)

    apply_fn = _solve_affine(src_xy, dst_xy) if method == "affine" else _solve_similarity(src_xy, dst_xy)

    residuals = []
    sq_sum = 0.0
    for i in range(len(links)):
        px, py = apply_fn(src_xy[i, 0], src_xy[i, 1])
        r = math.hypot(px - dst_xy[i, 0], py - dst_xy[i, 1])
        residuals.append(round(r, 4))
        sq_sum += r * r
    rms = round(math.sqrt(sq_sum / len(links)), 4)

    if solve_only or not targets:
        return {"rms": rms, "residuals": residuals, "results": []}

    def _tf(x, y, z=None):
        if isinstance(x, (int, float)):
            return apply_fn(x, y)
        xs, ys = [], []
        for xi, yi in zip(x, y):
            nx, ny = apply_fn(xi, yi)
            xs.append(nx)
            ys.append(ny)
        return xs, ys

    results = []
    for item in targets:
        fid = item.get("fid")
        g = _from_geojson(item.get("geometry"))
        ng = shp_transform(_tf, g)
        results.append({"fid": fid, "geometry": _to_geojson(ng)})

    return {"rms": rms, "residuals": residuals, "results": results}


def run_geometry_op(op: str, payload: dict[str, Any]) -> dict[str, Any]:
    handlers = {
        "reshape": op_reshape,
        "merge": op_merge,
        "divide": op_divide,
        "align": op_align,
        "transform": op_transform,
    }
    fn = handlers.get(op)
    if fn is None:
        raise ValueError(f"不支持的空间几何操作: {op}")
    return {"ok": True, **fn(payload)}
