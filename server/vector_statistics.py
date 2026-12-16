"""Vector & Zonal Spatial Statistics engine for GeoWorkspaceStudio (分析 -> 空间统计).

Implements all 9 spatial statistics operations (6 Ribbon entries including 4 sub-tools):
1. spatial_join           (空间连接: 8种空间关系, 1对多/1对1首个/1对1重叠最大, 保留/排除未匹配, 可选副输出未匹配)
2. statistics_by_category (分类统计: 全部/按字段/按表达式分组, 21种统计指标, 组内几何合并)
3. summarize_within       (范围内统计: 按空间关系汇总统计图层属性, 19种通用汇总指标, 保留/排除未匹配)
4. count_points           (面内点计数: 点数量 / 权重合计 / 唯一类别数)
5. sum_line_lengths       (面内线长度汇总: 相交线总长度 + 相交线要素数)
6. overlap_analysis       (重叠面积与比例: 多覆盖面图层分别计算重叠面积与百分比)
7. cross_statistics       (交叉统计: 分区面内各栅格类别像元计数, 输出 HISTO_<val>)
8. zonal_statistics       (分区统计: 分区面内栅格值 12 种统计指标, 输出 _count/_sum/_mean/...)
9. unique_values          (唯一值统计: 多字段唯一值/唯一组合去重, 输出无几何表)

Reuses GDAL C-API, expression compiler, and atomic multi-format _VectorWriter from vector_extraction.py.
"""
from __future__ import annotations

from collections import Counter
import ctypes
from ctypes import c_char_p, c_double, c_int, c_void_p
from datetime import datetime
import math
from pathlib import Path
import threading
import time
from typing import Any, Callable

import numpy as np
from shapely import STRtree, unary_union
from shapely.geometry import GeometryCollection

import vector_extraction as ve
import vector_overlay as vo
import vector_proximity as vp

STATS_MODES = {
    "spatial_join": "空间连接",
    "statistics_by_category": "分类统计",
    "summarize_within": "范围内统计",
    "count_points": "面内点计数",
    "sum_line_lengths": "面内线长度汇总",
    "overlap_analysis": "重叠面积与比例",
    "cross_statistics": "交叉统计",
    "zonal_statistics": "分区统计",
    "unique_values": "唯一值统计",
}

_PREDICATES = {
    "intersects", "contains", "disjoint", "equals",
    "touches", "overlaps", "within", "crosses",
}
_JOIN_METHODS = {"one_to_many", "first", "largest_overlap"}
_GROUP_MODES = {"all", "fields", "expression"}
_COUNT_MODES = {"count", "weight", "class"}

_CAT_NUMERIC_METHODS = {
    "sum", "mean", "median", "stdev", "stdevsample",
    "range", "minority", "majority", "q1", "q3", "iqr",
}
_CAT_TEXT_METHODS = {"min_length", "max_length", "concatenate", "concatenate_unique"}
_CAT_COUNT_METHODS = {"count", "count_distinct", "count_missing"}
_CAT_ALL_METHODS = (
    {"records", "min", "max"} | _CAT_NUMERIC_METHODS | _CAT_TEXT_METHODS | _CAT_COUNT_METHODS
)

_SUMMARIZE_METRICS = (
    "count", "unique", "min", "max", "range", "sum", "mean", "median",
    "stddev", "minority", "majority", "q1", "q3", "iqr",
    "empty", "filled", "min_length", "max_length", "mean_length",
)
_SUMMARIZE_NUMERIC = set(_SUMMARIZE_METRICS[:14])
_SUMMARIZE_TEXT = {"count", "unique", "min", "max", "empty", "filled", "min_length", "max_length", "mean_length"}

_ZONAL_METRICS = (
    ("count", "计数"),
    ("sum", "合计"),
    ("mean", "平均值"),
    ("median", "中位数"),
    ("stdev", "标准差"),
    ("min", "最小值"),
    ("max", "最大值"),
    ("range", "极差"),
    ("minority", "最少数"),
    ("majority", "众数"),
    ("variety", "唯一值数"),
    ("variance", "方差"),
)
_ZONAL_METRIC_KEYS = {k for k, _ in _ZONAL_METRICS}

GDAL_OF_RASTER = 0x02
GDT_BYTE = 1
GDT_FLOAT64 = 7
GF_READ = 0
WKB_NONE = 100


class StatisticsCancelled(ve.ExtractionCancelled):
    """Raised when the user cancels a running spatial statistics task."""


def _check_cancel(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise StatisticsCancelled("空间统计任务已取消")


def _configure_raster_gdal(lib):
    if getattr(lib, "_gw_raster_configured", False):
        return lib
    lib.GDALGetRasterCount.argtypes = [c_void_p]
    lib.GDALGetRasterCount.restype = c_int
    lib.GDALGetRasterXSize.argtypes = [c_void_p]
    lib.GDALGetRasterXSize.restype = c_int
    lib.GDALGetRasterYSize.argtypes = [c_void_p]
    lib.GDALGetRasterYSize.restype = c_int
    lib.GDALGetRasterBand.argtypes = [c_void_p, c_int]
    lib.GDALGetRasterBand.restype = c_void_p
    lib.GDALGetGeoTransform.argtypes = [c_void_p, ctypes.POINTER(c_double)]
    lib.GDALGetGeoTransform.restype = c_int
    lib.GDALSetGeoTransform.argtypes = [c_void_p, ctypes.POINTER(c_double)]
    lib.GDALSetGeoTransform.restype = c_int
    lib.GDALGetSpatialRef.argtypes = [c_void_p]
    lib.GDALGetSpatialRef.restype = c_void_p
    lib.GDALSetProjection.argtypes = [c_void_p, c_char_p]
    lib.GDALSetProjection.restype = c_int
    lib.GDALGetRasterNoDataValue.argtypes = [c_void_p, ctypes.POINTER(c_int)]
    lib.GDALGetRasterNoDataValue.restype = c_double
    lib.GDALGetDescription.argtypes = [c_void_p]
    lib.GDALGetDescription.restype = c_char_p
    lib.GDALRasterIO.argtypes = [
        c_void_p, c_int, c_int, c_int, c_int, c_int,
        c_void_p, c_int, c_int, c_int, c_int, c_int,
    ]
    lib.GDALRasterIO.restype = c_int
    lib.GDALCreate.argtypes = [c_void_p, c_char_p, c_int, c_int, c_int, c_int, c_void_p]
    lib.GDALCreate.restype = c_void_p
    lib.OGRGetDriverByName.argtypes = [c_char_p]
    lib.OGRGetDriverByName.restype = c_void_p
    lib.OGR_Dr_CreateDataSource.argtypes = [c_void_p, c_char_p, c_void_p]
    lib.OGR_Dr_CreateDataSource.restype = c_void_p
    lib.GDALRasterizeLayers.argtypes = [
        c_void_p, c_int, ctypes.POINTER(c_int),
        c_int, ctypes.POINTER(c_void_p),
        c_void_p, c_void_p, ctypes.POINTER(c_double),
        c_void_p, c_void_p, c_void_p,
    ]
    lib.GDALRasterizeLayers.restype = c_int
    lib.OGR_Dr_CreateDataSource.argtypes = [c_void_p, c_char_p, c_void_p]
    lib.OGR_Dr_CreateDataSource.restype = c_void_p
    lib.OGR_DS_CreateLayer.argtypes = [c_void_p, c_char_p, c_void_p, c_int, c_void_p]
    lib.OGR_DS_CreateLayer.restype = c_void_p
    lib.OGR_L_CreateFeature.argtypes = [c_void_p, c_void_p]
    lib.OGR_L_CreateFeature.restype = c_int
    lib.OGR_F_Create.argtypes = [c_void_p]
    lib.OGR_F_Create.restype = c_void_p
    lib.OGR_L_GetLayerDefn.argtypes = [c_void_p]
    lib.OGR_L_GetLayerDefn.restype = c_void_p
    lib.OGR_F_SetGeometryDirectly.argtypes = [c_void_p, c_void_p]
    lib.OGR_F_SetGeometryDirectly.restype = c_int
    lib.OSRExportToWkt.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
    lib.OSRExportToWkt.restype = c_int
    lib._gw_raster_configured = True
    return lib


def inspect_raster_meta(path: str) -> dict[str, Any]:
    """Read raster dimensions, CRS, and band list without scanning pixels."""
    p = Path(str(path or "")).expanduser().resolve()
    if not p.exists():
        raise ValueError(f"栅格数据源不存在：{p}")
    lib = _configure_raster_gdal(ve._get_gdal())
    ds = lib.GDALOpenEx(str(p).encode("utf-8"), GDAL_OF_RASTER | ve.GDAL_OF_READONLY, None, None, None)
    if not ds:
        raise ValueError(f"无法打开栅格数据源：{p.name}")
    try:
        band_count = int(lib.GDALGetRasterCount(ds))
        width = int(lib.GDALGetRasterXSize(ds))
        height = int(lib.GDALGetRasterYSize(ds))
        srs = lib.GDALGetSpatialRef(ds)
        crs = ve._srs_info(lib, srs)
        bands: list[dict[str, Any]] = []
        for b in range(1, band_count + 1):
            band_ref = lib.GDALGetRasterBand(ds, b)
            desc = ""
            has_nd = c_int(0)
            nd_val = None
            if band_ref:
                desc = ve._decode_cstr(lib.GDALGetDescription(band_ref))
                v = float(lib.GDALGetRasterNoDataValue(band_ref, ctypes.byref(has_nd)))
                if has_nd.value:
                    nd_val = v
            label = f"波段 {b}" + (f"（{desc}）" if desc and desc not in (f"波段 {b}", f"Band {b}") else "")
            bands.append({
                "band": b,
                "name": desc,
                "label": label,
                "hasNoData": bool(has_nd.value),
                "noDataValue": nd_val if (nd_val is None or math.isfinite(nd_val)) else None,
            })
        return {
            "path": str(p),
            "width": width,
            "height": height,
            "bandCount": band_count,
            "crs": crs,
            "bands": bands,
        }
    finally:
        lib.GDALClose(ds)


def _eval_predicate(ga, gb, pred: str) -> bool:
    if pred == "intersects":
        return bool(ga.intersects(gb))
    if pred == "contains":
        return bool(ga.contains(gb))
    if pred == "within":
        return bool(ga.within(gb))
    if pred == "touches":
        return bool(ga.touches(gb))
    if pred == "overlaps":
        return bool(ga.overlaps(gb))
    if pred == "crosses":
        return bool(ga.crosses(gb))
    if pred == "equals":
        return bool(ga.equals(gb))
    if pred == "disjoint":
        return bool(ga.disjoint(gb))
    return False


def _match_indices(ga, target_recs, tree: STRtree | None, preds: list[str]) -> list[int]:
    if not target_recs:
        return []
    if "disjoint" in preds:
        cand = list(range(len(target_recs)))
    elif tree is not None:
        cand = sorted(set(int(i) for i in tree.query(ga, predicate="intersects")))
    else:
        cand = list(range(len(target_recs)))
    hits: list[int] = []
    for idx in cand:
        gb = target_recs[idx][2]
        if any(_eval_predicate(ga, gb, p) for p in preds):
            hits.append(idx)
    return hits


def _field_kind(ftype: int) -> str:
    if ftype in (ve.OFT_INTEGER, ve.OFT_INTEGER64, ve.OFT_REAL):
        return "numeric"
    return "text"


def _compute_numeric_stats(vals: list[float]) -> dict[str, float | None]:
    if not vals:
        return {}
    arr = np.asarray(vals, dtype=np.float64)
    n = int(arr.size)
    vmin = float(np.min(arr))
    vmax = float(np.max(arr))
    q1 = float(np.percentile(arr, 25))
    med = float(np.median(arr))
    q3 = float(np.percentile(arr, 75))
    cnt = Counter(vals)
    most_common = cnt.most_common()
    majority = float(most_common[0][0])
    minority = float(most_common[-1][0])
    return {
        "count": float(n),
        "unique": float(len(cnt)),
        "min": vmin,
        "max": vmax,
        "range": vmax - vmin,
        "sum": float(np.sum(arr)),
        "mean": float(np.mean(arr)),
        "median": med,
        "stdev": float(np.std(arr, ddof=0)),
        "stdevsample": float(np.std(arr, ddof=1)) if n > 1 else 0.0,
        "stddev": float(np.std(arr, ddof=0)),
        "minority": minority,
        "majority": majority,
        "q1": q1,
        "q3": q3,
        "iqr": q3 - q1,
    }


def _compute_cat_metric(raw_vals: list[Any], method: str, ftype: int, delimiter: str) -> Any:
    if method == "records":
        return len(raw_vals)
    non_null = [v for v in raw_vals if v is not None and str(v) != ""]
    if method == "count":
        return len(non_null)
    if method == "count_missing":
        return len(raw_vals) - len(non_null)
    if method == "count_distinct":
        return len(set(non_null))

    if _field_kind(ftype) == "numeric":
        nums = [float(v) for v in non_null if ve._to_number(v) is not None]
        if not nums:
            return None
        stats = _compute_numeric_stats(nums)
        if method in stats:
            return stats[method]
        return None

    strs = [str(v) for v in non_null]
    if method == "concatenate":
        return delimiter.join(strs)
    if method == "concatenate_unique":
        return delimiter.join(dict.fromkeys(strs))
    if not strs:
        return None
    if method == "min_length":
        return min(len(s) for s in strs)
    if method == "max_length":
        return max(len(s) for s in strs)
    if method == "min":
        return min(strs)
    if method == "max":
        return max(strs)
    return None


def _compute_summarize_metric(raw_vals: list[Any], metric: str, ftype: int) -> Any:
    non_null = [v for v in raw_vals if v is not None and str(v) != ""]
    if metric == "count":
        return len(non_null)
    if metric == "empty":
        return len(raw_vals) - len(non_null)
    if metric == "filled":
        return len(non_null)
    if metric == "unique":
        return len(set(non_null))

    if _field_kind(ftype) == "numeric":
        nums = [float(v) for v in non_null if ve._to_number(v) is not None]
        if not nums:
            return None
        stats = _compute_numeric_stats(nums)
        return stats.get(metric)

    strs = [str(v) for v in non_null]
    if not strs:
        return None
    if metric == "min":
        return min(strs)
    if metric == "max":
        return max(strs)
    if metric == "min_length":
        return min(len(s) for s in strs)
    if metric == "max_length":
        return max(len(s) for s in strs)
    if metric == "mean_length":
        return sum(len(s) for s in strs) / len(strs)
    return None


def _overlap_measure(geom_a, geom_b) -> float:
    inter = vo._clean_geom(geom_a.intersection(geom_b))
    if inter is None or inter.is_empty:
        return 0.0
    if inter.area > 0:
        return float(inter.area)
    if inter.length > 0:
        return float(inter.length)
    return 0.0


def _rasterize_zone_mask(lib, zone_geom, zone_srs, gt, rxsize: int, rysize: int) -> tuple[np.ndarray, int, int, int, int] | None:
    """Rasterize a single zone polygon onto the raster grid window, returning (mask_bool, xoff, yoff, win_w, win_h)."""
    minx, miny, maxx, maxy = zone_geom.bounds
    origin_x, px_w, _, origin_y, _, px_h = gt
    if px_w == 0 or px_h == 0:
        return None
    abs_h = abs(px_h)
    col0 = max(0, int(math.floor((minx - origin_x) / px_w)) - 1)
    col1 = min(rxsize, int(math.ceil((maxx - origin_x) / px_w)) + 1)
    if px_h < 0:
        row0 = max(0, int(math.floor((origin_y - maxy) / abs_h)) - 1)
        row1 = min(rysize, int(math.ceil((origin_y - miny) / abs_h)) + 1)
    else:
        row0 = max(0, int(math.floor((miny - origin_y) / px_h)) - 1)
        row1 = min(rysize, int(math.ceil((maxy - origin_y) / px_h)) + 1)
    win_w = col1 - col0
    win_h = row1 - row0
    if win_w <= 0 or win_h <= 0:
        return None

    mem_drv = lib.GDALGetDriverByName(b"MEM")
    ogr_drv = lib.OGRGetDriverByName(b"Memory")
    if not mem_drv or not ogr_drv:
        raise RuntimeError("内存栅格驱动不可用")

    mem_ds = lib.GDALCreate(mem_drv, b"", win_w, win_h, 1, GDT_BYTE, None)
    vec_ds = lib.OGR_Dr_CreateDataSource(ogr_drv, b"", None)
    if not mem_ds or not vec_ds:
        if mem_ds:
            lib.GDALClose(mem_ds)
        if vec_ds:
            lib.GDALClose(vec_ds)
        raise RuntimeError("创建栅格化临时内存层失败")

    try:
        win_gt = (c_double * 6)(
            origin_x + col0 * px_w, px_w, 0.0,
            origin_y + row0 * px_h, 0.0, px_h,
        )
        lib.GDALSetGeoTransform(mem_ds, win_gt)
        if zone_srs:
            wkt_ptr = c_char_p()
            if lib.OSRExportToWkt(zone_srs, ctypes.byref(wkt_ptr)) == 0 and wkt_ptr.value:
                lib.GDALSetProjection(mem_ds, wkt_ptr.value)

        lyr = lib.OGR_DS_CreateLayer(vec_ds, b"zone", zone_srs, ve.WKB_MULTIPOLYGON, None)
        defn = lib.OGR_L_GetLayerDefn(lyr)
        feat = lib.OGR_F_Create(defn)
        ogr_g = ve._shapely_to_ogr_geom(lib, zone_geom)
        if not ogr_g:
            lib.OGR_F_Destroy(feat)
            return None
        lib.OGR_F_SetGeometryDirectly(feat, ogr_g)
        lib.OGR_L_CreateFeature(lyr, feat)
        lib.OGR_F_Destroy(feat)

        band_arr = (c_int * 1)(1)
        lyr_arr = (c_void_p * 1)(lyr)
        burn_arr = (c_double * 1)(1.0)
        rc = lib.GDALRasterizeLayers(
            mem_ds, 1, band_arr, 1, lyr_arr,
            None, None, burn_arr, None, None, None,
        )
        if rc != 0:
            raise RuntimeError("矢量栅格化执行失败")

        buf = np.zeros((win_h, win_w), dtype=np.uint8)
        band_ref = lib.GDALGetRasterBand(mem_ds, 1)
        lib.GDALRasterIO(
            band_ref, GF_READ, 0, 0, win_w, win_h,
            buf.ctypes.data_as(c_void_p), win_w, win_h, GDT_BYTE, 0, 0,
        )
        return buf > 0, col0, row0, win_w, win_h
    finally:
        lib.GDALClose(mem_ds)
        lib.GDALClose(vec_ds)


def _format_histo_val(val: float) -> str:
    if abs(val - round(val)) < 1e-12 and abs(val) < 1e15:
        return str(int(round(val)))
    return f"{val:.6g}"


def validate_task(params: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise ValueError("空间统计参数格式无效")

    mode = str(params.get("mode") or "").strip().lower()
    if mode not in STATS_MODES:
        raise ValueError(f"不支持的空间统计模式：{mode}")

    in_path_str = str(params.get("inputPath") or "").strip()
    if not in_path_str:
        raise ValueError("请选择输入图层")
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
        "title": STATS_MODES[mode],
        "documentId": str(params.get("documentId") or "").strip(),
        "inputPath": str(in_path),
        "inputLayer": in_layer,
        "selectedFids": ve._parse_selected_fids(params.get("selectedFids")),
        "outputMode": output_mode,
        "overwrite": True if output_mode == "temp" else overwrite,
        "addToMap": bool(params.get("addToMap", True)),
    }

    if mode in ("spatial_join", "summarize_within", "count_points", "sum_line_lengths"):
        tgt_path_str = str(params.get("targetPath") or "").strip()
        if not tgt_path_str:
            raise ValueError("请选择目标/统计图层")
        tgt_path = Path(tgt_path_str).expanduser().resolve()
        if not tgt_path.exists():
            raise ValueError(f"目标数据源不存在：{tgt_path}")
        tgt_layer = str(params.get("targetLayer") or "").strip() or None
        source_paths.append(tgt_path)
        spec["targetPath"] = str(tgt_path)
        spec["targetLayer"] = tgt_layer
        spec["targetSelectedFids"] = ve._parse_selected_fids(params.get("targetSelectedFids"))

    if mode in ("spatial_join", "summarize_within"):
        raw_preds = params.get("predicates")
        if not isinstance(raw_preds, list) or not raw_preds:
            raise ValueError("请至少选择一项空间关系")
        preds = [str(p).strip().lower() for p in raw_preds if str(p).strip().lower() in _PREDICATES]
        if not preds:
            raise ValueError("请选择有效的空间关系")
        spec["predicates"] = preds
        spec["discardNonMatching"] = bool(params.get("discardNonMatching", False))

    if mode == "spatial_join":
        jm = str(params.get("joinMethod") or "one_to_many").strip().lower()
        if jm not in _JOIN_METHODS:
            jm = "one_to_many"
        spec["joinMethod"] = jm
        jf = params.get("joinFields")
        spec["joinFields"] = [str(x) for x in jf] if isinstance(jf, list) and jf else None
        unmatched_str = str(params.get("unmatchedPath") or "").strip()
        if unmatched_str:
            spec["unmatchedPath"] = str(ve._validate_output_path(unmatched_str, source_paths, overwrite, "未匹配要素输出文件"))
        else:
            spec["unmatchedPath"] = ""

    elif mode == "statistics_by_category":
        gmode = str(params.get("groupMode") or "all").strip().lower()
        if gmode not in _GROUP_MODES:
            gmode = "all"
        spec["groupMode"] = gmode
        if gmode == "fields":
            gf = params.get("groupFields")
            if not isinstance(gf, list) or not gf:
                raise ValueError("请至少选择一个分组字段")
            spec["groupFields"] = [str(x) for x in gf]
            spec["groupExpression"] = ""
        elif gmode == "expression":
            gexpr = str(params.get("groupExpression") or "").strip()
            if not gexpr:
                raise ValueError("请输入分组表达式")
            ve.compile_expression(gexpr)
            spec["groupExpression"] = gexpr
            spec["groupFields"] = []
        else:
            spec["groupFields"] = []
            spec["groupExpression"] = ""

        methods = [str(m).strip().lower() for m in (params.get("methods") or []) if str(m).strip().lower() in _CAT_ALL_METHODS]
        if not methods:
            raise ValueError("请至少选择一个统计指标")
        spec["methods"] = methods
        sfields = [str(x) for x in (params.get("statFields") or []) if str(x)]
        if any(m != "records" for m in methods) and not sfields:
            raise ValueError("所选指标需要至少选择一个统计字段")
        spec["statFields"] = sfields
        spec["delimiter"] = str(params.get("delimiter") if params.get("delimiter") is not None else "、")

    elif mode == "summarize_within":
        sf = params.get("statFields")
        spec["statFields"] = [str(x) for x in sf] if isinstance(sf, list) and sf else None
        sm = params.get("summaries")
        if isinstance(sm, list) and sm:
            valid_sm = [str(x).strip().lower() for x in sm if str(x).strip().lower() in _SUMMARIZE_METRICS]
            if not valid_sm:
                raise ValueError("请选择有效的统计指标")
            spec["summaries"] = valid_sm
        else:
            spec["summaries"] = list(_SUMMARIZE_METRICS)

    elif mode == "count_points":
        cmode = str(params.get("countMode") or "count").strip().lower()
        if cmode not in _COUNT_MODES:
            cmode = "count"
        spec["countMode"] = cmode
        spec["weightField"] = str(params.get("weightField") or "").strip()
        spec["classField"] = str(params.get("classField") or "").strip()
        if cmode == "weight" and not spec["weightField"]:
            raise ValueError("请选择权重字段")
        if cmode == "class" and not spec["classField"]:
            raise ValueError("请选择类别字段")
        out_field = str(params.get("outputField") or "NUMPOINTS").strip()
        if not out_field:
            raise ValueError("请输入统计结果字段名")
        spec["outputField"] = out_field

    elif mode == "sum_line_lengths":
        len_f = str(params.get("lenField") or "LENGTH").strip()
        cnt_f = str(params.get("countField") or "COUNT").strip()
        if not len_f or not cnt_f:
            raise ValueError("请输入长度结果字段与数量结果字段")
        if len_f.casefold() == cnt_f.casefold():
            raise ValueError("长度与数量结果字段必须使用不同名称")
        spec["lenField"] = len_f
        spec["countField"] = cnt_f

    elif mode == "overlap_analysis":
        raw_ovs = params.get("overlayLayers")
        if not isinstance(raw_ovs, list) or not raw_ovs:
            raise ValueError("请至少勾选一个覆盖面图层")
        ovs = []
        for idx, item in enumerate(raw_ovs):
            if not isinstance(item, dict) or not str(item.get("path") or "").strip():
                raise ValueError(f"第 {idx + 1} 个覆盖面图层路径无效")
            p = Path(str(item["path"])).expanduser().resolve()
            if not p.exists():
                raise ValueError(f"覆盖面图层不存在：{p}")
            source_paths.append(p)
            ovs.append({"path": str(p), "layer": str(item.get("layer") or "").strip() or None, "name": str(item.get("name") or p.stem)})
        spec["overlayLayers"] = ovs

    elif mode in ("cross_statistics", "zonal_statistics"):
        rpath_str = str(params.get("rasterPath") or "").strip()
        if not rpath_str:
            raise ValueError("请选择栅格图层")
        rpath = Path(rpath_str).expanduser().resolve()
        if not rpath.exists():
            raise ValueError(f"栅格数据源不存在：{rpath}")
        try:
            band = int(params.get("band", 1))
        except (TypeError, ValueError):
            raise ValueError("请选择有效的栅格波段")
        if band < 1:
            raise ValueError("栅格波段须大于等于 1")
        spec["rasterPath"] = str(rpath)
        spec["band"] = band
        if mode == "cross_statistics":
            spec["columnPrefix"] = str(params.get("columnPrefix") or "HISTO_")
        else:
            metrics = [str(m).strip().lower() for m in (params.get("statistics") or ["count", "sum", "mean"])
                       if str(m).strip().lower() in _ZONAL_METRIC_KEYS]
            if not metrics:
                raise ValueError("请至少选择一个统计指标")
            spec["statistics"] = metrics
            spec["columnPrefix"] = str(params.get("columnPrefix") or "_")

    elif mode == "unique_values":
        uf = params.get("fields")
        if not isinstance(uf, list) or not uf:
            raise ValueError("请至少选择一个统计字段")
        spec["fields"] = [str(x) for x in uf]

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
    lib = _configure_raster_gdal(ve._get_gdal())
    in_path = Path(spec["inputPath"])

    # unique_values & statistics_by_category allow geometryless or null-geom records
    allow_empty_geom = mode in ("unique_values", "statistics_by_category")
    ds, lyr = ve._open_vector_layer(lib, str(in_path), spec.get("inputLayer"))
    in_srs = None
    in_schema: list[dict[str, Any]] = []
    in_gtype = 0
    in_recs: list[tuple[int, dict[str, Any], Any]] = []
    try:
        in_schema = ve._read_layer_schema(lib, lyr)
        in_gtype = int(lib.OGR_L_GetGeomType(lyr))
        srs = lib.OGR_L_GetSpatialRef(lyr)
        if srs:
            in_srs = lib.OSRClone(srs)
        sel_fids = spec.get("selectedFids")
        lib.OGR_L_ResetReading(lyr)
        idx = 0
        while True:
            if (idx & 255) == 0:
                _check_cancel(cancel)
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                fid = int(lib.OGR_F_GetFID(feat))
                if sel_fids is not None and fid not in sel_fids:
                    continue
                gref = lib.OGR_F_GetGeometryRef(feat)
                geom = ve._ogr_geom_to_shapely(lib, gref, None) if gref else None
                if not allow_empty_geom and (geom is None or geom.is_empty):
                    continue
                attrs = ve._read_feature_attrs(lib, feat, in_schema)
                in_recs.append((fid, attrs, geom))
            finally:
                lib.OGR_F_Destroy(feat)
            idx += 1
    finally:
        lib.GDALClose(ds)

    reprojected = False
    out_schema: list[dict[str, Any]] = []
    out_recs: list[tuple[dict[str, Any], Any]] = []
    out_wkb = vo._wkb_multi_for_dim(vo._geom_dim_from_wkb(in_gtype))
    unmatched_recs: list[tuple[dict[str, Any], Any]] = []

    try:
        if mode == "spatial_join":
            _prog(12, "正在读取连接图层...")
            j_schema, j_recs, _, j_srs, rep, _ = vp._read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, label="连接图层",
            )
            if j_srs:
                lib.OSRDestroySpatialReference(j_srs)
            reprojected = rep
            out_schema, map_in, map_j = vo._merge_schemas(
                in_schema, j_schema, keep_a=None, keep_b=spec.get("joinFields")
            )
            tree = STRtree([g for _, _, g in j_recs]) if j_recs else None
            preds = spec["predicates"]
            jm = spec["joinMethod"]
            discard = spec["discardNonMatching"]
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在执行空间连接 ({i + 1}/{len(in_recs)})...")
                hits = _match_indices(ga, j_recs, tree, preds)
                if not hits:
                    unmatched_recs.append((dict(attrs_in), ga))
                    if not discard:
                        out_recs.append((vo._combine_attrs(attrs_in, {}, map_in, map_j), ga))
                elif jm == "one_to_many":
                    for ji in hits:
                        out_recs.append((vo._combine_attrs(attrs_in, j_recs[ji][1], map_in, map_j), ga))
                elif jm == "first":
                    out_recs.append((vo._combine_attrs(attrs_in, j_recs[hits[0]][1], map_in, map_j), ga))
                else:
                    best_ji = max(hits, key=lambda idx_j: _overlap_measure(ga, j_recs[idx_j][2]))
                    out_recs.append((vo._combine_attrs(attrs_in, j_recs[best_ji][1], map_in, map_j), ga))

        elif mode == "statistics_by_category":
            schema_map = {f["name"]: f for f in in_schema}
            in_field_names = [f["name"] for f in in_schema]
            gmode = spec["groupMode"]
            gexpr = ve.compile_expression(spec["groupExpression"], in_field_names)[0] if gmode == "expression" else None
            methods = spec["methods"]
            field_methods = [m for m in methods if m != "records"]
            stat_fields = [schema_map[n] for n in spec["statFields"] if n in schema_map]
            pairs = [
                (sf, m) for sf in stat_fields for m in field_methods
                if (m in _CAT_COUNT_METHODS)
                or (m in _CAT_NUMERIC_METHODS and _field_kind(sf["type"]) == "numeric")
                or (m in _CAT_TEXT_METHODS and _field_kind(sf["type"]) == "text")
                or (m in ("min", "max"))
            ]
            if field_methods and not pairs:
                raise ValueError("所选统计字段与指标没有适用组合，请调整字段或指标。")

            out_schema = []
            if gmode == "fields":
                for gf_name in spec["groupFields"]:
                    if gf_name not in schema_map:
                        raise ValueError(f"分组字段不存在：{gf_name}")
                    sf = schema_map[gf_name]
                    vp._append_field(out_schema, sf["name"], sf["type"], sf.get("width", 0), sf.get("precision", 0))
            elif gmode == "expression":
                vp._append_field(out_schema, "分组值", ve.OFT_STRING)

            rec_col = vp._append_field(out_schema, "记录数", ve.OFT_INTEGER64) if "records" in methods else None
            pair_cols: list[tuple[dict[str, Any], str, str]] = []
            for sf, m in pairs:
                if m in _CAT_COUNT_METHODS or m in ("min_length", "max_length"):
                    ftype = ve.OFT_INTEGER64
                elif m in ("concatenate", "concatenate_unique"):
                    ftype = ve.OFT_STRING
                elif m in ("min", "max"):
                    ftype = sf["type"]
                else:
                    ftype = ve.OFT_REAL
                cname = vp._append_field(out_schema, f"{sf['name']}_{m}", ftype)
                pair_cols.append((sf, m, cname))

            groups: dict[tuple[Any, ...], list[tuple[dict[str, Any], Any]]] = {}
            for i, (fid, attrs, geom) in enumerate(in_recs):
                if (i & 255) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(30 * i / max(1, len(in_recs))), "正在分组要素...")
                if gmode == "all":
                    key: tuple[Any, ...] = ("__ALL__",)
                elif gmode == "fields":
                    key = tuple(attrs.get(gf) for gf in spec["groupFields"])
                else:
                    val = ve._eval_node(gexpr, attrs, fid, geom)
                    key = ("" if val is None else str(val),)
                groups.setdefault(key, []).append((attrs, geom))

            delim = spec["delimiter"]
            total_g = max(1, len(groups))
            has_geom = any(g is not None and not g.is_empty for _, _, g in in_recs)
            if not has_geom:
                out_wkb = WKB_NONE

            for gi, (gkey, items) in enumerate(groups.items()):
                _check_cancel(cancel)
                _prog(55 + int(25 * gi / total_g), f"正在汇总第 {gi + 1}/{len(groups)} 组...")
                row: dict[str, Any] = {}
                if gmode == "fields":
                    for idx_gf, gf_name in enumerate(spec["groupFields"]):
                        row[out_schema[idx_gf]["name"]] = gkey[idx_gf]
                elif gmode == "expression":
                    row[out_schema[0]["name"]] = gkey[0]
                if rec_col:
                    row[rec_col] = len(items)
                for sf, m, cname in pair_cols:
                    vals = [a.get(sf["name"]) for a, _ in items]
                    row[cname] = _compute_cat_metric(vals, m, sf["type"], delim)
                geoms = [g for _, g in items if g is not None and not g.is_empty]
                merged_geom = vo._clean_geom(unary_union(geoms)) if geoms else None
                out_recs.append((row, merged_geom))

        elif mode == "summarize_within":
            _prog(12, "正在读取统计图层...")
            s_schema, s_recs, _, s_srs, rep, _ = vp._read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, label="统计图层",
            )
            if s_srs:
                lib.OSRDestroySpatialReference(s_srs)
            reprojected = rep

            sel_fields = spec.get("statFields")
            target_fields = [f for f in s_schema if not sel_fields or f["name"] in sel_fields]
            if not target_fields:
                raise ValueError("统计图层没有可统计的属性字段")
            req_metrics = spec["summaries"]

            out_schema = [dict(f) for f in in_schema]
            stat_cols: list[tuple[dict[str, Any], str, str]] = []
            for tf in target_fields:
                allowed = _SUMMARIZE_NUMERIC if _field_kind(tf["type"]) == "numeric" else _SUMMARIZE_TEXT
                for m in req_metrics:
                    if m not in allowed:
                        continue
                    if m in ("count", "unique", "empty", "filled", "min_length", "max_length"):
                        ftype = ve.OFT_INTEGER64
                    elif m in ("min", "max") and _field_kind(tf["type"]) != "numeric":
                        ftype = tf["type"]
                    else:
                        ftype = ve.OFT_REAL
                    cname = vp._append_field(out_schema, f"{tf['name']}_{m}", ftype)
                    stat_cols.append((tf, m, cname))
            if not stat_cols:
                raise ValueError("所选统计字段与指标没有适用组合")

            tree = STRtree([g for _, _, g in s_recs]) if s_recs else None
            preds = spec["predicates"]
            discard = spec["discardNonMatching"]
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在范围内统计 ({i + 1}/{len(in_recs)})...")
                hits = _match_indices(ga, s_recs, tree, preds)
                if not hits:
                    if not discard:
                        rec = dict(attrs_in)
                        for _, _, cname in stat_cols:
                            rec[cname] = None
                        out_recs.append((rec, ga))
                else:
                    rec = dict(attrs_in)
                    matched_attrs = [s_recs[j][1] for j in hits]
                    for tf, m, cname in stat_cols:
                        vals = [a.get(tf["name"]) for a in matched_attrs]
                        rec[cname] = _compute_summarize_metric(vals, m, tf["type"])
                    out_recs.append((rec, ga))

        elif mode == "count_points":
            if vo._geom_dim_from_wkb(in_gtype) != 2:
                raise ValueError("面内点计数仅支持面图层作为输入。")
            _prog(12, "正在读取点图层...")
            p_schema, p_recs, p_gtype, p_srs, rep, _ = vp._read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, label="点图层",
            )
            if p_srs:
                lib.OSRDestroySpatialReference(p_srs)
            reprojected = rep
            if vo._geom_dim_from_wkb(p_gtype) != 0:
                raise ValueError("目标图层须为点图层。")

            cmode = spec["countMode"]
            wf = spec["weightField"]
            cf = spec["classField"]
            out_schema = [dict(f) for f in in_schema]
            out_ftype = ve.OFT_REAL if cmode == "weight" else ve.OFT_INTEGER64
            out_col = vp._append_field(out_schema, spec["outputField"], out_ftype)
            tree = STRtree([g for _, _, g in p_recs]) if p_recs else None
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在统计面内点 ({i + 1}/{len(in_recs)})...")
                hits = [int(j) for j in tree.query(ga, predicate="contains")] if tree is not None else []
                rec = dict(attrs_in)
                if cmode == "count":
                    rec[out_col] = len(hits)
                elif cmode == "weight":
                    total_w = 0.0
                    for j in hits:
                        num = ve._to_number(p_recs[j][1].get(wf))
                        if num is not None and math.isfinite(num):
                            total_w += float(num)
                    rec[out_col] = total_w
                else:
                    uniq = {
                        str(p_recs[j][1].get(cf))
                        for j in hits
                        if p_recs[j][1].get(cf) is not None and str(p_recs[j][1].get(cf)) != ""
                    }
                    rec[out_col] = len(uniq)
                out_recs.append((rec, ga))

        elif mode == "sum_line_lengths":
            if vo._geom_dim_from_wkb(in_gtype) != 2:
                raise ValueError("面内线长度汇总仅支持面图层作为输入。")
            _prog(12, "正在读取线图层...")
            l_schema, l_recs, l_gtype, l_srs, rep, _ = vp._read_features_with_fids(
                lib, Path(spec["targetPath"]), spec.get("targetLayer"),
                target_srs=in_srs, selected_fids=spec.get("targetSelectedFids"),
                cancel=cancel, label="线图层",
            )
            if l_srs:
                lib.OSRDestroySpatialReference(l_srs)
            reprojected = rep
            if vo._geom_dim_from_wkb(l_gtype) != 1:
                raise ValueError("目标图层须为线图层。")

            out_schema = [dict(f) for f in in_schema]
            len_col = vp._append_field(out_schema, spec["lenField"], ve.OFT_REAL)
            cnt_col = vp._append_field(out_schema, spec["countField"], ve.OFT_INTEGER64)
            tree = STRtree([g for _, _, g in l_recs]) if l_recs else None
            total = max(1, len(in_recs))

            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 63) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在汇总面内线长度 ({i + 1}/{len(in_recs)})...")
                hits = [int(j) for j in tree.query(ga, predicate="intersects")] if tree is not None else []
                total_len = 0.0
                cnt = 0
                for j in hits:
                    inter = vo._clean_geom(ga.intersection(l_recs[j][2]))
                    if inter is not None and inter.length > 0:
                        total_len += float(inter.length)
                        cnt += 1
                rec = dict(attrs_in)
                rec[len_col] = total_len
                rec[cnt_col] = cnt
                out_recs.append((rec, ga))

        elif mode == "overlap_analysis":
            if vo._geom_dim_from_wkb(in_gtype) != 2:
                raise ValueError("重叠面积与比例仅支持面图层作为输入。")
            out_schema = [dict(f) for f in in_schema]
            overlays = spec["overlayLayers"]
            ov_trees: list[tuple[list[Any], STRtree | None, str, str]] = []
            for idx, item in enumerate(overlays):
                _check_cancel(cancel)
                _prog(12 + int(25 * idx / max(1, len(overlays))), f"正在读取覆盖面图层 {idx + 1}/{len(overlays)}...")
                _, ov_recs, ov_gtype, ov_srs, rep, _ = vp._read_features_with_fids(
                    lib, Path(item["path"]), item.get("layer"),
                    target_srs=in_srs, cancel=cancel, label=f"覆盖图层 {item['name']}",
                )
                if ov_srs:
                    lib.OSRDestroySpatialReference(ov_srs)
                reprojected = reprojected or rep
                if vo._geom_dim_from_wkb(ov_gtype) != 2:
                    raise ValueError(f"覆盖图层“{item['name']}”须为面图层。")
                geoms = [g for _, _, g in ov_recs]
                tree = STRtree(geoms) if geoms else None
                base = item["name"].replace(" ", "_")
                area_col = vp._append_field(out_schema, f"{base}_area", ve.OFT_REAL)
                pc_col = vp._append_field(out_schema, f"{base}_pc", ve.OFT_REAL)
                ov_trees.append((geoms, tree, area_col, pc_col))

            total = max(1, len(in_recs))
            for i, (fid, attrs_in, ga) in enumerate(in_recs):
                if (i & 31) == 0:
                    _check_cancel(cancel)
                    _prog(40 + int(42 * i / total), f"正在计算重叠面积 ({i + 1}/{len(in_recs)})...")
                rec = dict(attrs_in)
                in_area = float(ga.area) if ga.area > 0 else 0.0
                for geoms, tree, area_col, pc_col in ov_trees:
                    if tree is None or in_area <= 0:
                        rec[area_col] = 0.0
                        rec[pc_col] = 0.0
                        continue
                    hits = [geoms[int(j)] for j in tree.query(ga, predicate="intersects")]
                    if not hits:
                        rec[area_col] = 0.0
                        rec[pc_col] = 0.0
                    else:
                        u = hits[0] if len(hits) == 1 else unary_union(hits)
                        inter = vo._clean_geom(ga.intersection(u))
                        ov_area = float(inter.area) if inter is not None else 0.0
                        rec[area_col] = ov_area
                        rec[pc_col] = (ov_area / in_area) * 100.0
                out_recs.append((rec, ga))

        elif mode in ("cross_statistics", "zonal_statistics"):
            if vo._geom_dim_from_wkb(in_gtype) != 2:
                raise ValueError(f"{spec['title']}仅支持面图层作为分区图层。")
            _prog(12, "正在打开栅格图层...")
            r_ds = lib.GDALOpenEx(str(spec["rasterPath"]).encode("utf-8"), GDAL_OF_RASTER | ve.GDAL_OF_READONLY, None, None, None)
            if not r_ds:
                raise ValueError("无法打开栅格数据源")
            r_srs = None
            transform = None
            try:
                band_count = int(lib.GDALGetRasterCount(r_ds))
                band_idx = spec["band"]
                if band_idx > band_count:
                    raise ValueError(f"栅格波段 {band_idx} 无效，总波段数为 {band_count}")
                rxsize = int(lib.GDALGetRasterXSize(r_ds))
                rysize = int(lib.GDALGetRasterYSize(r_ds))
                gt = (c_double * 6)()
                if lib.GDALGetGeoTransform(r_ds, gt) != 0:
                    raise ValueError("栅格缺少有效地理变换矩阵（GeoTransform）")
                r_srs_raw = lib.GDALGetSpatialRef(r_ds)
                if r_srs_raw:
                    r_srs = lib.OSRClone(r_srs_raw)
                if in_srs and r_srs:
                    transform = ve._build_transform(lib, in_srs, r_srs)
                    reprojected = transform is not None
                band_ref = lib.GDALGetRasterBand(r_ds, band_idx)
                has_nd = c_int(0)
                nd_val = float(lib.GDALGetRasterNoDataValue(band_ref, ctypes.byref(has_nd)))
                has_finite_nd = bool(has_nd.value) and math.isfinite(nd_val)

                # Collect pixel arrays per zone
                zone_arrays: list[np.ndarray | None] = []
                zone_nd_counts: list[int] = []
                total = max(1, len(in_recs))

                for i, (fid, attrs_in, ga) in enumerate(in_recs):
                    if (i & 15) == 0:
                        _check_cancel(cancel)
                        _prog(20 + int(55 * i / total), f"正在统计分区 ({i + 1}/{len(in_recs)})...")
                    z_geom = ga
                    if transform is not None:
                        og = ve._shapely_to_ogr_geom(lib, ga)
                        if og:
                            z_geom = ve._ogr_geom_to_shapely(lib, og, transform)
                            lib.OGR_G_DestroyGeometry(og)
                    if z_geom is None or z_geom.is_empty:
                        zone_arrays.append(None)
                        zone_nd_counts.append(0)
                        continue
                    mask_res = _rasterize_zone_mask(lib, z_geom, r_srs or in_srs, gt, rxsize, rysize)
                    if mask_res is None:
                        zone_arrays.append(None)
                        zone_nd_counts.append(0)
                        continue
                    mask, xoff, yoff, win_w, win_h = mask_res
                    if not np.any(mask):
                        zone_arrays.append(None)
                        zone_nd_counts.append(0)
                        continue
                    win_buf = np.empty((win_h, win_w), dtype=np.float64)
                    lib.GDALRasterIO(
                        band_ref, GF_READ, xoff, yoff, win_w, win_h,
                        win_buf.ctypes.data_as(c_void_p), win_w, win_h, GDT_FLOAT64, 0, 0,
                    )
                    pix = win_buf[mask]
                    pix = pix[~np.isnan(pix)]
                    nd_cnt = 0
                    if has_finite_nd:
                        nd_mask = pix == nd_val
                        nd_cnt = int(np.sum(nd_mask))
                        pix = pix[~nd_mask]
                    zone_arrays.append(pix if pix.size > 0 else None)
                    zone_nd_counts.append(nd_cnt)

                out_schema = [dict(f) for f in in_schema]
                prefix = spec["columnPrefix"]

                if mode == "cross_statistics":
                    all_vals: set[float] = set()
                    any_nd = any(c > 0 for c in zone_nd_counts)
                    for arr in zone_arrays:
                        if arr is not None and arr.size > 0:
                            all_vals.update(float(v) for v in np.unique(arr))
                    sorted_vals = sorted(all_vals)
                    val_cols = [(v, vp._append_field(out_schema, f"{prefix}{_format_histo_val(v)}", ve.OFT_INTEGER64))
                                for v in sorted_vals]
                    nd_col = vp._append_field(out_schema, f"{prefix}NODATA", ve.OFT_INTEGER64) if any_nd else None

                    for i, (fid, attrs_in, ga) in enumerate(in_recs):
                        rec = dict(attrs_in)
                        arr = zone_arrays[i]
                        if arr is None or arr.size == 0:
                            for _, cname in val_cols:
                                rec[cname] = 0
                        else:
                            uvals, ucnts = np.unique(arr, return_counts=True)
                            cmap = {float(u): int(c) for u, c in zip(uvals, ucnts)}
                            for v, cname in val_cols:
                                rec[cname] = cmap.get(v, 0)
                        if nd_col:
                            rec[nd_col] = zone_nd_counts[i]
                        out_recs.append((rec, ga))

                else:  # zonal_statistics
                    metrics = spec["statistics"]
                    m_cols = [(m, vp._append_field(out_schema, f"{prefix}{m}", ve.OFT_REAL)) for m in metrics]
                    for i, (fid, attrs_in, ga) in enumerate(in_recs):
                        rec = dict(attrs_in)
                        arr = zone_arrays[i]
                        if arr is None or arr.size == 0:
                            for m, cname in m_cols:
                                rec[cname] = 0.0 if m == "count" else None
                        else:
                            uvals, ucnts = np.unique(arr, return_counts=True)
                            vmin = float(np.min(arr))
                            vmax = float(np.max(arr))
                            mvals = {
                                "count": float(arr.size),
                                "sum": float(np.sum(arr)),
                                "mean": float(np.mean(arr)),
                                "median": float(np.median(arr)),
                                "stdev": float(np.std(arr, ddof=0)),
                                "min": vmin,
                                "max": vmax,
                                "range": vmax - vmin,
                                "minority": float(uvals[int(np.argmin(ucnts))]),
                                "majority": float(uvals[int(np.argmax(ucnts))]),
                                "variety": float(uvals.size),
                                "variance": float(np.var(arr, ddof=0)),
                            }
                            for m, cname in m_cols:
                                rec[cname] = mvals[m]
                        out_recs.append((rec, ga))
            finally:
                if transform:
                    lib.OCTDestroyCoordinateTransformation(transform)
                if r_srs:
                    lib.OSRDestroySpatialReference(r_srs)
                lib.GDALClose(r_ds)

        elif mode == "unique_values":
            schema_map = {f["name"]: f for f in in_schema}
            target_fields = spec["fields"]
            out_schema = []
            for fn in target_fields:
                if fn not in schema_map:
                    raise ValueError(f"字段不存在：{fn}")
                sf = schema_map[fn]
                vp._append_field(out_schema, sf["name"], sf["type"], sf.get("width", 0), sf.get("precision", 0))
            out_wkb = WKB_NONE
            seen: set[tuple[Any, ...]] = set()
            total = max(1, len(in_recs))
            for i, (_, attrs, _) in enumerate(in_recs):
                if (i & 255) == 0:
                    _check_cancel(cancel)
                    _prog(20 + int(60 * i / total), f"正在统计唯一值 ({i + 1}/{len(in_recs)})...")
                key = tuple(attrs.get(fn) for fn in target_fields)
                if key not in seen:
                    seen.add(key)
                    rec = {fn: attrs.get(fn) for fn in target_fields}
                    out_recs.append((rec, None))

        _check_cancel(cancel)
        _prog(85, f"正在写入结果文件（共 {len(out_recs)} 条记录）...")

        out_path = Path(spec["outputPath"])
        writer_srs = None if out_wkb == WKB_NONE else in_srs
        writer = ve._VectorWriter(
            lib, out_path, out_path.stem, writer_srs, out_wkb, out_schema, overwrite=spec["overwrite"]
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
        if mode == "spatial_join" and unmatched_path_str:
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
        _prog(100, f"{spec['title']}完成，输出 {writer.count} 条记录")
        res: dict[str, Any] = {
            "mode": mode,
            "title": spec["title"],
            "inputCount": len(in_recs),
            "outputCount": writer.count,
            "outputPath": str(out_path),
            "reprojected": reprojected,
            "elapsedMs": elapsed_ms,
        }
        if mode == "spatial_join" and unmatched_path_str:
            res["unmatchedCount"] = unmatched_written
            res["unmatchedPath"] = unmatched_path_str
        return res
    finally:
        if in_srs:
            lib.OSRDestroySpatialReference(in_srs)
