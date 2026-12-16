# -*- coding: utf-8 -*-
"""
Raster Spatial Analysis backend for GeoWorkspaceStudio (分析 -> 栅格分析).

Covers all 11 concrete raster analysis operations across 7 Ribbon entries:
  g5-a1       -> calculate_raster        (栅格计算器)
  g5-a2       -> reclassify_raster       (重分类)
  g5-a3       -> extract_raster          (栅格提取)
  g5-a4.item1 -> cell_statistics         (像元统计)
  g5-a4.item2 -> raster_boolean_and      (栅格逻辑与)
  g5-a4.item3 -> raster_boolean_or       (栅格逻辑或)
  g5-a5       -> slope                   (坡度)
  g5-a6       -> aspect                  (坡向)
  g5-a7.item1 -> raster_statistics       (栅格整体统计)
  g5-a7.item2 -> raster_unique_values    (栅格分类值报告)
  g5-a7.item3 -> raster_zonal_statistics (栅格分区统计)
"""
from __future__ import annotations

import ast
import ctypes
import html as html_lib
import math
import os
import re
import shutil
import tempfile
import threading
import time
from ctypes import c_char_p, c_double, c_int, c_void_p
from pathlib import Path
from typing import Any, Callable

import numpy as np

import gdal_bridge
import vector_extraction as ve
import vector_statistics as vs

RASTER_MODES: dict[str, str] = {
    "calculate_raster": "栅格计算器",
    "reclassify_raster": "重分类",
    "extract_raster": "栅格提取",
    "cell_statistics": "像元统计",
    "raster_boolean_and": "栅格逻辑与",
    "raster_boolean_or": "栅格逻辑或",
    "slope": "坡度",
    "aspect": "坡向",
    "raster_statistics": "栅格整体统计",
    "raster_unique_values": "栅格分类值报告",
    "raster_zonal_statistics": "栅格分区统计",
}

RASTER_FORMAT_DRIVERS: dict[str, tuple[str, str, list[str]]] = {
    "tif": ("GTiff", ".tif", ["-co", "COMPRESS=LZW", "-co", "TILED=YES"]),
    "cog": ("COG", ".tif", ["-co", "COMPRESS=LZW"]),
    "img": ("HFA", ".img", ["-co", "COMPRESSED=YES"]),
    "asc": ("AAIGrid", ".asc", []),
    "gpkg": ("GPKG", ".gpkg", []),
    "png": ("PNG", ".png", []),
    "jpg": ("JPEG", ".jpg", []),
    "bmp": ("BMP", ".bmp", []),
}

RESAMPLING_METHODS = {
    "near", "bilinear", "cubic", "cubicspline", "lanczos",
    "average", "mode", "max", "min", "med", "q1", "q3",
}

CELL_STAT_METHODS = {
    "sum", "count", "mean", "median", "stdev", "variance",
    "min", "max", "minority", "majority", "range", "variety",
}

GDAL_DTYPE_MAP: dict[str, tuple[int, Any]] = {
    "Byte": (1, np.uint8),
    "UInt16": (2, np.uint16),
    "Int16": (3, np.int16),
    "UInt32": (4, np.uint32),
    "Int32": (5, np.int32),
    "Float32": (6, np.float32),
    "Float64": (7, np.float64),
}

GDAL_OF_RASTER = 0x02
GF_READ = 0
GF_WRITE = 1
GDT_FLOAT32 = 6
GDT_FLOAT64 = 7
DEFAULT_NODATA = -9999.0


class RasterAnalysisCancelled(ve.ExtractionCancelled):
    """Raised when the user cancels a running raster analysis task."""


def _check_cancel(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise RasterAnalysisCancelled("栅格分析任务已取消")


def _configure_gdal(lib):
    vs._configure_raster_gdal(lib)
    if getattr(lib, "_gw_raster_analysis_configured", False):
        return lib
    lib.GDALGetDriverByName.argtypes = [c_char_p]
    lib.GDALGetDriverByName.restype = c_void_p
    lib.GDALSetRasterNoDataValue.argtypes = [c_void_p, c_double]
    lib.GDALSetRasterNoDataValue.restype = c_int
    lib.GDALGetRasterDataType.argtypes = [c_void_p]
    lib.GDALGetRasterDataType.restype = c_int
    lib.OSRIsGeographic.argtypes = [c_void_p]
    lib.OSRIsGeographic.restype = c_int
    lib.OSRGetLinearUnits.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
    lib.OSRGetLinearUnits.restype = c_double
    lib._gw_raster_analysis_configured = True
    return lib


def _read_raster_info(path: Path) -> dict[str, Any]:
    lib = _configure_gdal(ve._get_gdal())
    ds = lib.GDALOpenEx(str(path).encode("utf-8"), GDAL_OF_RASTER | ve.GDAL_OF_READONLY, None, None, None)
    if not ds:
        raise ValueError(f"无法打开栅格文件：{path.name}")
    try:
        width = int(lib.GDALGetRasterXSize(ds))
        height = int(lib.GDALGetRasterYSize(ds))
        bands = int(lib.GDALGetRasterCount(ds))
        gt_arr = (c_double * 6)()
        has_gt = lib.GDALGetGeoTransform(ds, gt_arr) == 0
        gt = tuple(float(gt_arr[i]) for i in range(6)) if has_gt else (0.0, 1.0, 0.0, 0.0, 0.0, -1.0)
        srs = lib.GDALGetSpatialRef(ds)
        wkt = ""
        is_geo = False
        linear_unit = 1.0
        crs_text = ""
        if srs:
            crs_info = ve._srs_info(lib, srs)
            crs_text = crs_info.get("auth") or crs_info.get("name") or ""
            wkt_ptr = c_char_p()
            if lib.OSRExportToWkt(srs, ctypes.byref(wkt_ptr)) == 0 and wkt_ptr.value:
                wkt = wkt_ptr.value.decode("utf-8", errors="replace")
            is_geo = bool(lib.OSRIsGeographic(srs))
            unit_ptr = c_char_p()
            lu = float(lib.OSRGetLinearUnits(srs, ctypes.byref(unit_ptr)))
            if math.isfinite(lu) and lu > 0:
                linear_unit = lu
        xs = [gt[0], gt[0] + gt[1] * width + gt[2] * height, gt[0] + gt[1] * width, gt[0] + gt[2] * height]
        ys = [gt[3], gt[3] + gt[4] * width + gt[5] * height, gt[3] + gt[4] * width, gt[3] + gt[5] * height]
        return {
            "path": str(path),
            "width": width,
            "height": height,
            "bandCount": bands,
            "gt": gt,
            "wkt": wkt,
            "crs": crs_text,
            "isGeographic": is_geo,
            "linearUnitToMeters": linear_unit,
            "bounds": (min(xs), min(ys), max(xs), max(ys)),
            "cellSizeX": abs(gt[1]),
            "cellSizeY": abs(gt[5]),
        }
    finally:
        lib.GDALClose(ds)


def _read_band_array(path: Path, band_index: int = 1) -> tuple[np.ndarray, float | None, dict[str, Any]]:
    lib = _configure_gdal(ve._get_gdal())
    info = _read_raster_info(path)
    ds = lib.GDALOpenEx(str(path).encode("utf-8"), GDAL_OF_RASTER | ve.GDAL_OF_READONLY, None, None, None)
    if not ds:
        raise ValueError(f"无法打开栅格文件：{path.name}")
    try:
        bcount = int(lib.GDALGetRasterCount(ds))
        if band_index < 1 or band_index > bcount:
            raise ValueError(f"栅格「{path.name}」不存在波段 {band_index}（共 {bcount} 个波段）")
        band = lib.GDALGetRasterBand(ds, int(band_index))
        has_nd = c_int(0)
        nd_val = float(lib.GDALGetRasterNoDataValue(band, ctypes.byref(has_nd)))
        nodata = nd_val if (has_nd.value and math.isfinite(nd_val)) else None
        w, h = info["width"], info["height"]
        buf = np.empty((h, w), dtype=np.float64)
        rc = lib.GDALRasterIO(
            band, GF_READ, 0, 0, w, h,
            buf.ctypes.data_as(c_void_p), w, h, GDT_FLOAT64, 0, 0,
        )
        if rc != 0:
            raise ValueError(f"读取栅格像元失败：{path.name}（波段 {band_index}）")
        return buf, nodata, info
    finally:
        lib.GDALClose(ds)


def _valid_mask(arr: np.ndarray, nodata: float | None) -> np.ndarray:
    mask = np.isfinite(arr)
    if nodata is not None:
        mask &= ~np.isclose(arr, nodata, rtol=0.0, atol=1e-9)
    return mask


def _write_geotiff(
    out_path: Path,
    array: np.ndarray,
    gt: tuple[float, ...],
    wkt: str,
    *,
    dtype_name: str = "Float32",
    nodata: float | None = DEFAULT_NODATA,
) -> None:
    lib = _configure_gdal(ve._get_gdal())
    gdal_type, np_dtype = GDAL_DTYPE_MAP.get(dtype_name, (GDT_FLOAT32, np.float32))
    drv = lib.GDALGetDriverByName(b"GTiff")
    if not drv:
        raise ValueError("空间引擎缺少 GeoTIFF 写出驱动")
    h, w = int(array.shape[0]), int(array.shape[1])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ds = lib.GDALCreate(drv, str(out_path).encode("utf-8"), w, h, 1, gdal_type, None)
    if not ds:
        raise ValueError(f"无法创建输出栅格：{out_path.name}")
    try:
        gt_arr = (c_double * 6)(*[float(x) for x in gt])
        lib.GDALSetGeoTransform(ds, gt_arr)
        if wkt:
            lib.GDALSetProjection(ds, wkt.encode("utf-8"))
        band = lib.GDALGetRasterBand(ds, 1)
        if nodata is not None and math.isfinite(nodata):
            lib.GDALSetRasterNoDataValue(band, float(nodata))
        data = np.ascontiguousarray(array, dtype=np_dtype)
        rc = lib.GDALRasterIO(
            band, GF_WRITE, 0, 0, w, h,
            data.ctypes.data_as(c_void_p), w, h, gdal_type, 0, 0,
        )
        if rc != 0:
            raise ValueError(f"写入输出栅格失败：{out_path.name}")
    finally:
        lib.GDALClose(ds)


def _finalize_raster_output(
    raw_tif: Path,
    target_path: Path,
    fmt: str,
    overwrite: bool,
) -> Path:
    drv_name, ext, extra_opts = RASTER_FORMAT_DRIVERS.get(fmt, RASTER_FORMAT_DRIVERS["tif"])
    if target_path.suffix.lower() != ext:
        target_path = target_path.with_suffix(ext)
    if target_path.exists():
        if not overwrite:
            raise FileExistsError(f"输出文件已存在：{target_path}")
        try:
            import gis_core_client
            gis_core_client.release_dataset(target_path)
        except Exception:
            pass
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = target_path.parent / f".{target_path.stem}_{os.getpid()}_{int(time.time() * 1000)}{ext}"
    try:
        args = ["gdal_translate.exe", "-of", drv_name, *extra_opts]
        if drv_name in ("PNG", "JPEG", "BMP"):
            args.extend(["-ot", "Byte", "-scale"])
        args.extend([str(raw_tif), str(tmp_out)])
        gdal_bridge.run(*args, timeout=180)
        if target_path.exists():
            target_path.unlink()
        shutil.move(str(tmp_out), str(target_path))
        aux_src = Path(str(tmp_out) + ".aux.xml")
        if aux_src.exists():
            aux_dst = Path(str(target_path) + ".aux.xml")
            if aux_dst.exists():
                aux_dst.unlink()
            shutil.move(str(aux_src), str(aux_dst))
        return target_path
    finally:
        if tmp_out.exists():
            try:
                tmp_out.unlink()
            except OSError:
                pass


def _crs_from_wkt(wkt: str) -> str:
    m = re.search(r'ID\["EPSG",\s*(\d+)\]', wkt or "")
    if m:
        return f"EPSG:{m.group(1)}"
    m2 = re.search(r'AUTHORITY\["EPSG","(\d+)"\]', wkt or "")
    return f"EPSG:{m2.group(1)}" if m2 else ""


def _align_raster_to_grid(
    src_path: Path,
    tmp_dir: Path,
    *,
    width: int,
    height: int,
    bounds: tuple[float, float, float, float],
    wkt: str,
    band_index: int = 1,
    resampling: str = "near",
    tag: str = "aligned",
) -> tuple[np.ndarray, float | None, dict[str, Any]]:
    info = _read_raster_info(src_path)
    same_grid = (
        info["width"] == width
        and info["height"] == height
        and all(math.isclose(info["bounds"][i], bounds[i], rel_tol=1e-6, abs_tol=1e-6) for i in range(4))
        and (not wkt or not info["wkt"] or info["crs"] == _crs_from_wkt(wkt))
    )
    if same_grid:
        return _read_band_array(src_path, band_index)

    warped = tmp_dir / f"{tag}_{abs(hash(str(src_path))) & 0xFFFFFF}.tif"
    args = [
        "gdalwarp.exe",
        "-overwrite",
        "-r", resampling if resampling in RESAMPLING_METHODS else "near",
        "-te", str(bounds[0]), str(bounds[1]), str(bounds[2]), str(bounds[3]),
        "-ts", str(width), str(height),
    ]
    if wkt:
        wkt_file = tmp_dir / f"{tag}_srs.wkt"
        wkt_file.write_text(wkt, encoding="utf-8")
        args.extend(["-t_srs", str(wkt_file)])
    args.extend([str(src_path), str(warped)])
    gdal_bridge.run(*args, timeout=180)
    return _read_band_array(warped, band_index)


_CALC_FUNCS: dict[str, Callable[..., Any]] = {
    "abs": np.abs,
    "sqrt": np.sqrt,
    "sin": np.sin,
    "cos": np.cos,
    "tan": np.tan,
    "asin": np.arcsin,
    "acos": np.arccos,
    "atan": np.arctan,
    "log": np.log,
    "ln": np.log,
    "log10": np.log10,
    "exp": np.exp,
    "floor": np.floor,
    "ceil": np.ceil,
    "round": np.round,
    "min": np.minimum,
    "max": np.maximum,
    "where": np.where,
    "if": np.where,
}

_BIN_OPS = {
    ast.Add: np.add,
    ast.Sub: np.subtract,
    ast.Mult: np.multiply,
    ast.Div: np.true_divide,
    ast.FloorDiv: np.floor_divide,
    ast.Mod: np.mod,
    ast.Pow: np.power,
    ast.BitAnd: lambda a, b: np.where((a != 0) & (b != 0), 1.0, 0.0),
    ast.BitOr: lambda a, b: np.where((a != 0) | (b != 0), 1.0, 0.0),
}

_CMP_OPS = {
    ast.Lt: np.less,
    ast.LtE: np.less_equal,
    ast.Gt: np.greater,
    ast.GtE: np.greater_equal,
    ast.Eq: np.equal,
    ast.NotEq: np.not_equal,
}


def _rewrite_raster_expr(expr: str, known_refs: dict[str, str]) -> tuple[str, list[str]]:
    used_refs: list[str] = []
    ref_to_var: dict[str, str] = {}

    def _sub_quoted(m: re.Match[str]) -> str:
        ref = m.group(1).strip()
        if ref not in known_refs:
            raise ValueError(f"表达式引用了未选择的波段：{ref}")
        if ref not in ref_to_var:
            var = f"__b{len(ref_to_var)}"
            ref_to_var[ref] = var
            used_refs.append(ref)
        return ref_to_var[ref]

    out = re.sub(r'"([^"]+@[0-9]+)"', _sub_quoted, expr)

    def _sub_bare(m: re.Match[str]) -> str:
        ref = m.group(1)
        if ref in known_refs:
            if ref not in ref_to_var:
                var = f"__b{len(ref_to_var)}"
                ref_to_var[ref] = var
                used_refs.append(ref)
            return ref_to_var[ref]
        return m.group(0)

    out = re.sub(r'\b([A-Za-z0-9_\u4e00-\u9fff]+@[0-9]+)\b', _sub_bare, out)
    out = re.sub(r'\bAND\b', '&', out, flags=re.IGNORECASE)
    out = re.sub(r'\bOR\b', '|', out, flags=re.IGNORECASE)
    out = re.sub(r'\bNOT\b', '~', out, flags=re.IGNORECASE)
    out = out.replace('^', '**')
    out = re.sub(r'(?<![!<>=])=(?!=)', '==', out)
    return out, used_refs


def _eval_ast(node: ast.AST, env: dict[str, Any]) -> Any:
    if isinstance(node, ast.Expression):
        return _eval_ast(node.body, env)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float)):
            return float(node.value)
        raise ValueError(f"表达式包含不支持的常量类型：{node.value!r}")
    if isinstance(node, ast.Name):
        if node.id in env:
            return env[node.id]
        if node.id.lower() == "pi":
            return math.pi
        if node.id.lower() == "e":
            return math.e
        raise ValueError(f"表达式包含未知标识符：{node.id}")
    if isinstance(node, ast.UnaryOp):
        val = _eval_ast(node.operand, env)
        if isinstance(node.op, ast.USub):
            return -val
        if isinstance(node.op, ast.UAdd):
            return +val
        if isinstance(node.op, ast.Invert):
            return np.where(val == 0, 1.0, 0.0)
        raise ValueError("表达式包含不支持的一元运算符")
    if isinstance(node, ast.BinOp):
        fn = _BIN_OPS.get(type(node.op))
        if fn is None:
            raise ValueError("表达式包含不支持的二元运算符")
        with np.errstate(divide="ignore", invalid="ignore"):
            return fn(_eval_ast(node.left, env), _eval_ast(node.right, env))
    if isinstance(node, ast.Compare):
        left = _eval_ast(node.left, env)
        acc = None
        for op, comp in zip(node.ops, node.comparators):
            fn = _CMP_OPS.get(type(op))
            if fn is None:
                raise ValueError("表达式包含不支持的比较运算符")
            right = _eval_ast(comp, env)
            part = fn(left, right)
            acc = part if acc is None else (acc & part)
            left = right
        return np.where(acc, 1.0, 0.0)
    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name):
            raise ValueError("表达式仅支持内置数学函数")
        fn = _CALC_FUNCS.get(node.func.id.lower())
        if fn is None:
            raise ValueError(f"不支持的表达式函数：{node.func.id}")
        args = [_eval_ast(a, env) for a in node.args]
        with np.errstate(divide="ignore", invalid="ignore"):
            return fn(*args)
    raise ValueError("栅格表达式语法不支持，请检查括号与运算符")


def _resolve_existing_file(raw: Any, label: str) -> Path:
    text = str(raw or "").strip()
    if not text:
        raise ValueError(f"请选择{label}")
    p = Path(text).expanduser().resolve()
    if not p.exists():
        raise ValueError(f"{label}不存在：{p}")
    return p


def _prepare_raster_output_path(params: dict[str, Any], mode: str, base_name: str) -> tuple[str, Path, str]:
    out_mode = str(params.get("outputMode") or "file").strip().lower()
    if out_mode not in ("file", "temp"):
        out_mode = "file"
    fmt = str(params.get("outputFormat") or "tif").strip().lower()
    if fmt not in RASTER_FORMAT_DRIVERS:
        fmt = "tif"
    _, ext, _ = RASTER_FORMAT_DRIVERS[fmt]
    if out_mode == "temp":
        temp_dir = Path(tempfile.gettempdir()) / "geoworkspace_raster_temp"
        temp_dir.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r'[\\/:*?"<>|]+', "_", base_name).strip() or mode
        stamp = time.strftime("%H%M%S")
        return "temp", (temp_dir / f"{safe}_{mode}_{stamp}{ext}"), fmt
    raw_out = str(params.get("outputPath") or "").strip()
    if not raw_out:
        raise ValueError("请指定输出文件路径")
    target = Path(raw_out).expanduser().resolve()
    if target.suffix.lower() != ext:
        target = target.with_suffix(ext)
    if target.exists() and not bool(params.get("overwrite")):
        raise FileExistsError(f"输出文件已存在：{target}（可勾选“允许覆盖同名输出文件”）")
    return "file", target, fmt


def _parse_optional_pos(raw: Any, label: str) -> float | None:
    if raw in (None, "", 0, "0"):
        return None
    val = float(raw)
    if not math.isfinite(val) or val <= 0:
        raise ValueError(f"{label}必须大于 0")
    return val


def _parse_extent(raw: Any) -> tuple[float, float, float, float] | None:
    if not raw:
        return None
    if isinstance(raw, (list, tuple)) and len(raw) == 4:
        vals = [float(x) for x in raw]
    elif isinstance(raw, dict):
        vals = [float(raw["minx"]), float(raw["miny"]), float(raw["maxx"]), float(raw["maxy"])]
    elif isinstance(raw, str):
        parts = [p.strip() for p in re.split(r"[,;\s]+", raw.strip()) if p.strip()]
        if len(parts) != 4:
            raise ValueError("输出范围格式须为 minx, miny, maxx, maxy")
        vals = [float(x) for x in parts]
    else:
        return None
    if not all(math.isfinite(v) for v in vals) or vals[0] >= vals[2] or vals[1] >= vals[3]:
        raise ValueError("输出范围无效：最小坐标必须小于最大坐标")
    return (vals[0], vals[1], vals[2], vals[3])


def validate_task(params: Any) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise ValueError("栅格分析参数无效")
    mode = str(params.get("mode") or "").strip().lower()
    if mode not in RASTER_MODES:
        raise ValueError(f"不支持的栅格分析类型：{mode or '空'}")

    doc_id = str(params.get("documentId") or "").strip() or "default"
    overwrite = bool(params.get("overwrite"))
    spec: dict[str, Any] = {
        "mode": mode,
        "title": RASTER_MODES[mode],
        "documentId": doc_id,
        "overwrite": overwrite,
        "autoLoad": bool(params.get("autoLoad", True)),
    }

    if mode == "calculate_raster":
        raw_rasters = params.get("rasters") or []
        if not isinstance(raw_rasters, list) or not raw_rasters:
            raise ValueError("请至少选择一个参与计算的栅格")
        rasters = []
        seen_names = set()
        for item in raw_rasters:
            if not isinstance(item, dict):
                continue
            p = _resolve_existing_file(item.get("path"), "参与栅格")
            name = str(item.get("name") or p.stem).strip()
            if name in seen_names:
                raise ValueError(f"参与计算的栅格名称不能重复：{name}")
            seen_names.add(name)
            info = _read_raster_info(p)
            rasters.append({"path": p, "name": name, "info": info})
        if not rasters:
            raise ValueError("请至少选择一个参与计算的栅格")
        expr = str(params.get("expression") or "").strip()
        if not expr:
            raise ValueError("请填写计算表达式")
        known_refs = {
            f"{r['name']}@{b}": r["name"]
            for r in rasters
            for b in range(1, r["info"]["bandCount"] + 1)
        }
        py_expr, used_refs = _rewrite_raster_expr(expr, known_refs)
        if not used_refs:
            raise ValueError("表达式中请至少引用一个波段（例如 \"图层名@1\"）")
        try:
            ast.parse(py_expr, mode="eval")
        except SyntaxError as ex:
            raise ValueError(f"表达式语法错误：{ex.msg}") from None
        cell_size_val = _parse_optional_pos(params.get("cellSize"), "像元大小")
        extent_val = _parse_extent(params.get("extent"))
        out_mode, out_path, fmt = _prepare_raster_output_path(params, mode, rasters[0]["name"])
        spec.update({
            "rasters": rasters,
            "expression": expr,
            "pyExpr": py_expr,
            "usedRefs": used_refs,
            "cellSize": cell_size_val,
            "outputCrs": str(params.get("outputCrs") or "").strip(),
            "extent": extent_val,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "reclassify_raster":
        inp = _resolve_existing_file(params.get("inputPath"), "输入栅格")
        info = _read_raster_info(inp)
        band = int(params.get("band") or 1)
        if band < 1 or band > info["bandCount"]:
            raise ValueError(f"无效波段：{band}")
        boundary = str(params.get("rangeBoundaries") or "min_lt_max_le").strip()
        if boundary not in ("min_lt_max_le", "min_le_max_lt", "min_le_max_le", "min_lt_max_lt"):
            boundary = "min_lt_max_le"
        raw_rules = params.get("rules") or []
        if not isinstance(raw_rules, list) or not raw_rules:
            raise ValueError("请至少添加一个重分类区间")
        rules = []
        for idx, row in enumerate(raw_rules, start=1):
            if not isinstance(row, dict):
                raise ValueError(f"重分类第 {idx} 行格式无效")
            try:
                lo = float(row.get("min"))
                hi = float(row.get("max"))
                nv = float(row.get("value"))
            except (TypeError, ValueError):
                raise ValueError(f"重分类第 {idx} 行必须输入有效数值（上下界支持 -inf / inf）") from None
            if math.isnan(lo) or math.isnan(hi) or not math.isfinite(nv):
                raise ValueError(f"重分类第 {idx} 行新值必须为有限数值")
            if lo > hi:
                raise ValueError(f"重分类第 {idx} 行最小值不能大于最大值")
            rules.append({"min": lo, "max": hi, "value": nv})
        out_mode, out_path, fmt = _prepare_raster_output_path(params, mode, inp.stem)
        spec.update({
            "inputPath": inp,
            "band": band,
            "rangeBoundaries": boundary,
            "nodataForMissing": bool(params.get("nodataForMissing", False)),
            "rules": rules,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "extract_raster":
        inp = _resolve_existing_file(params.get("inputPath"), "输入栅格")
        ref_raw = str(params.get("referencePath") or "").strip()
        ref = _resolve_existing_file(ref_raw, "参考栅格") if ref_raw else inp
        resampling = str(params.get("resampling") or "near").strip().lower()
        if resampling not in RESAMPLING_METHODS:
            resampling = "near"
        cx = _parse_optional_pos(params.get("cellSizeX"), "像元宽度")
        cy = _parse_optional_pos(params.get("cellSizeY"), "像元高度")
        if (cx is None) != (cy is None):
            raise ValueError("像元宽度和高度须同时填写，或同时留空")
        extent_val = _parse_extent(params.get("extent"))
        out_mode, out_path, fmt = _prepare_raster_output_path(params, mode, inp.stem)
        spec.update({
            "inputPath": inp,
            "referencePath": ref,
            "resampling": resampling,
            "outputCrs": str(params.get("outputCrs") or "").strip(),
            "cellSizeX": cx,
            "cellSizeY": cy,
            "extent": extent_val,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode in ("cell_statistics", "raster_boolean_and", "raster_boolean_or"):
        ref = _resolve_existing_file(params.get("referencePath"), "参考栅格")
        raw_rasters = params.get("rasters") or []
        if not isinstance(raw_rasters, list) or not raw_rasters:
            raise ValueError("请至少选择一个参与运算的栅格")
        rasters = [_resolve_existing_file(x.get("path") if isinstance(x, dict) else x, "参与栅格") for x in raw_rasters]
        stat = str(params.get("statistic") or "sum").strip().lower()
        if mode == "cell_statistics" and stat not in CELL_STAT_METHODS:
            raise ValueError(f"不支持的像元统计方法：{stat}")
        dtype = str(params.get("dataType") or ("Float32" if mode == "cell_statistics" else "Byte")).strip()
        if dtype not in GDAL_DTYPE_MAP:
            dtype = "Float32" if mode == "cell_statistics" else "Byte"
        nodata_raw = params.get("noDataValue")
        nodata_val = DEFAULT_NODATA if nodata_raw in (None, "") else float(nodata_raw)
        if dtype == "Byte" and not (0 <= nodata_val <= 255):
            nodata_val = 255.0
        out_mode, out_path, fmt = _prepare_raster_output_path(params, mode, ref.stem)
        spec.update({
            "referencePath": ref,
            "rasters": rasters,
            "statistic": stat,
            "ignoreNoData": bool(params.get("ignoreNoData", True)),
            "dataType": dtype,
            "noDataValue": nodata_val,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode in ("slope", "aspect"):
        inp = _resolve_existing_file(params.get("inputPath"), "高程栅格")
        elev_unit = str(params.get("elevationUnit") or "meters").strip().lower()
        if elev_unit not in ("meters", "feet"):
            elev_unit = "meters"
        slope_unit = str(params.get("slopeUnit") or "degree").strip().lower()
        if slope_unit not in ("degree", "percent"):
            slope_unit = "degree"
        out_mode, out_path, fmt = _prepare_raster_output_path(params, mode, inp.stem)
        spec.update({
            "inputPath": inp,
            "elevationUnit": elev_unit,
            "slopeUnit": slope_unit,
            "zeroForFlat": bool(params.get("zeroForFlat", False)),
            "trigonometric": bool(params.get("trigonometric", False)),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "raster_statistics":
        inp = _resolve_existing_file(params.get("inputPath"), "输入栅格")
        info = _read_raster_info(inp)
        band = int(params.get("band") or 1)
        if band < 1 or band > info["bandCount"]:
            raise ValueError(f"无效波段：{band}")
        html_raw = str(params.get("outputHtmlPath") or "").strip()
        html_path = Path(html_raw).expanduser().resolve() if html_raw else None
        if html_path and html_path.suffix.lower() != ".html":
            html_path = html_path.with_suffix(".html")
        if html_path and html_path.exists() and not overwrite:
            raise FileExistsError(f"HTML 报告文件已存在：{html_path}")
        spec.update({
            "inputPath": inp,
            "band": band,
            "outputHtmlPath": html_path,
            "outputMode": "report",
        })
        return spec

    if mode in ("raster_unique_values", "raster_zonal_statistics"):
        inp = _resolve_existing_file(params.get("inputPath"), "输入栅格" if mode == "raster_unique_values" else "数值栅格")
        info = _read_raster_info(inp)
        band = int(params.get("band") or 1)
        if band < 1 or band > info["bandCount"]:
            raise ValueError(f"无效波段：{band}")
        zones = None
        zones_band = 1
        if mode == "raster_zonal_statistics":
            zones = _resolve_existing_file(params.get("zonesPath"), "分区栅格")
            zinfo = _read_raster_info(zones)
            zones_band = int(params.get("zonesBand") or 1)
            if zones_band < 1 or zones_band > zinfo["bandCount"]:
                raise ValueError(f"无效分区波段：{zones_band}")
        ref_grid = str(params.get("refGrid") or "value").strip().lower()
        if ref_grid not in ("value", "zones"):
            ref_grid = "value"
        out_mode = str(params.get("outputMode") or "file").strip().lower()
        if out_mode not in ("file", "temp"):
            out_mode = "file"
        raw_fmt = str(params.get("outputFormat") or "").strip().lower().lstrip(".")
        raw_out_hint = str(params.get("outputPath") or "").strip()
        if not raw_fmt and raw_out_hint:
            raw_fmt = Path(raw_out_hint).suffix.lower().lstrip(".")
        out_fmt = raw_fmt or "csv"
        ext = f".{out_fmt}"
        if ext != ".csv" and ext not in ve.OUTPUT_DRIVERS:
            out_fmt = "gpkg"
            ext = ".gpkg"
        if out_mode == "temp":
            ve._TEMP_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            safe_stem = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", inp.stem or "raster").strip("_") or "raster"
            out_path = ve._TEMP_OUTPUT_DIR / f"{safe_stem}_{mode}_{time.strftime('%H%M%S')}_{uuid.uuid4().hex[:6]}{ext}"
        else:
            raw_out = str(params.get("outputPath") or "").strip()
            if not raw_out:
                raise ValueError("请指定输出表文件路径")
            out_path = Path(raw_out).expanduser().resolve()
            if out_path.suffix.lower() != ext:
                out_path = out_path.with_suffix(ext)
            if out_path.exists() and not overwrite:
                raise FileExistsError(f"输出文件已存在：{out_path}")
        html_raw = str(params.get("outputHtmlPath") or "").strip()
        html_path = Path(html_raw).expanduser().resolve() if html_raw else None
        if html_path and html_path.suffix.lower() != ".html":
            html_path = html_path.with_suffix(".html")
        spec.update({
            "inputPath": inp,
            "band": band,
            "zonesPath": zones,
            "zonesBand": zones_band,
            "refGrid": ref_grid,
            "outputMode": out_mode,
            "outputFormat": out_fmt,
            "outputPath": out_path,
            "outputHtmlPath": html_path,
        })
        return spec

    raise ValueError(f"未实现的栅格分析类型：{mode}")


def _run_calculate_raster(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    rasters = spec["rasters"]
    primary = rasters[0]["info"]
    wkt = primary["wkt"]
    bounds = spec["extent"] or (
        min(r["info"]["bounds"][0] for r in rasters),
        min(r["info"]["bounds"][1] for r in rasters),
        max(r["info"]["bounds"][2] for r in rasters),
        max(r["info"]["bounds"][3] for r in rasters),
    )
    cx = spec["cellSize"] or primary["cellSizeX"] or 1.0
    cy = spec["cellSize"] or primary["cellSizeY"] or 1.0
    width = max(1, int(round((bounds[2] - bounds[0]) / cx)))
    height = max(1, int(round((bounds[3] - bounds[1]) / cy)))
    if width * height > 200_000_000:
        raise ValueError(f"输出栅格尺寸过大（{width}×{height}），请调大像元大小或缩小输出范围")

    by_name = {r["name"]: r for r in rasters}
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_rcalc_"))
    try:
        progress(15, "正在对齐参与栅格波段...")
        env: dict[str, Any] = {}
        combined_valid = np.ones((height, width), dtype=bool)
        for idx, ref in enumerate(spec["usedRefs"]):
            _check_cancel(cancel)
            name, band_s = ref.rsplit("@", 1)
            r = by_name[name]
            arr, nd, _ = _align_raster_to_grid(
                r["path"], tmp_dir,
                width=width, height=height, bounds=bounds, wkt=wkt,
                band_index=int(band_s), resampling="bilinear", tag=f"calc_{idx}",
            )
            vm = _valid_mask(arr, nd)
            combined_valid &= vm
            env[f"__b{idx}"] = np.where(vm, arr, np.nan)
            progress(15 + int(45 * (idx + 1) / max(1, len(spec["usedRefs"]))), f"已读取波段 {ref}")

        _check_cancel(cancel)
        progress(65, "正在逐像元计算表达式...")
        tree = ast.parse(spec["pyExpr"], mode="eval")
        res = _eval_ast(tree, env)
        out_arr = np.full((height, width), float(res), dtype=np.float64) if np.isscalar(res) else np.asarray(res, dtype=np.float64)
        valid_out = combined_valid & np.isfinite(out_arr)
        final_arr = np.where(valid_out, out_arr, DEFAULT_NODATA)

        progress(85, "正在写出结果栅格...")
        gt = (bounds[0], (bounds[2] - bounds[0]) / width, 0.0, bounds[3], 0.0, -(bounds[3] - bounds[1]) / height)
        raw_tif = tmp_dir / "result.tif"
        _write_geotiff(raw_tif, final_arr, gt, wkt, dtype_name="Float32", nodata=DEFAULT_NODATA)
        out_path = _finalize_raster_output(raw_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
        return {
            "outputPath": str(out_path),
            "width": width,
            "height": height,
            "validPixels": int(np.count_nonzero(valid_out)),
            "outputType": "raster",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _run_reclassify_raster(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取输入栅格波段...")
    arr, nd, info = _read_band_array(spec["inputPath"], spec["band"])
    _check_cancel(cancel)
    valid = _valid_mask(arr, nd)
    nodata_out = nd if nd is not None else DEFAULT_NODATA
    out = np.full(arr.shape, nodata_out, dtype=np.float64) if spec["nodataForMissing"] else np.where(valid, arr, nodata_out)

    matched_any = np.zeros(arr.shape, dtype=bool)
    boundary = spec["rangeBoundaries"]
    progress(45, "正在按区间重分类像元...")
    for rule in spec["rules"]:
        _check_cancel(cancel)
        lo, hi, nv = rule["min"], rule["max"], rule["value"]
        if boundary == "min_lt_max_le":
            m = valid & (arr > lo) & (arr <= hi)
        elif boundary == "min_le_max_lt":
            m = valid & (arr >= lo) & (arr < hi)
        elif boundary == "min_le_max_le":
            m = valid & (arr >= lo) & (arr <= hi)
        else:
            m = valid & (arr > lo) & (arr < hi)
        apply_m = m & (~matched_any)
        out[apply_m] = nv
        matched_any |= apply_m

    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_reclass_"))
    try:
        progress(80, "正在写出重分类栅格...")
        raw_tif = tmp_dir / "reclass.tif"
        _write_geotiff(raw_tif, out, info["gt"], info["wkt"], dtype_name="Float32", nodata=nodata_out)
        out_path = _finalize_raster_output(raw_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
        return {
            "outputPath": str(out_path),
            "width": info["width"],
            "height": info["height"],
            "matchedPixels": int(np.count_nonzero(matched_any)),
            "outputType": "raster",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _run_extract_raster(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    ref_info = _read_raster_info(spec["referencePath"])
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_rextract_"))
    try:
        progress(25, "正在重采样并提取栅格...")
        _check_cancel(cancel)
        raw_tif = tmp_dir / "extracted.tif"
        args = ["gdalwarp.exe", "-overwrite", "-r", spec["resampling"]]
        if spec["outputCrs"]:
            args.extend(["-t_srs", spec["outputCrs"]])
        elif ref_info["wkt"]:
            wkt_file = tmp_dir / "ref.wkt"
            wkt_file.write_text(ref_info["wkt"], encoding="utf-8")
            args.extend(["-t_srs", str(wkt_file)])
        if spec["cellSizeX"] and spec["cellSizeY"]:
            args.extend(["-tr", str(spec["cellSizeX"]), str(spec["cellSizeY"])])
        elif spec["referencePath"] != spec["inputPath"] and ref_info["cellSizeX"] > 0 and ref_info["cellSizeY"] > 0:
            args.extend(["-tr", str(ref_info["cellSizeX"]), str(ref_info["cellSizeY"])])
        if spec["extent"]:
            b = spec["extent"]
            args.extend(["-te", str(b[0]), str(b[1]), str(b[2]), str(b[3])])
        elif spec["referencePath"] != spec["inputPath"]:
            b = ref_info["bounds"]
            args.extend(["-te", str(b[0]), str(b[1]), str(b[2]), str(b[3])])
        args.extend([str(spec["inputPath"]), str(raw_tif)])
        gdal_bridge.run(*args, timeout=180)
        _check_cancel(cancel)
        progress(80, "正在导出目标格式...")
        out_path = _finalize_raster_output(raw_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
        out_info = _read_raster_info(out_path)
        return {
            "outputPath": str(out_path),
            "width": out_info["width"],
            "height": out_info["height"],
            "bandCount": out_info["bandCount"],
            "outputType": "raster",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _cell_categorical_stat(stack: np.ndarray, valid_stack: np.ndarray, stat: str) -> np.ndarray:
    n, h, w = stack.shape
    out = np.full((h, w), np.nan, dtype=np.float64)
    flat_v = stack.reshape(n, -1)
    flat_m = valid_stack.reshape(n, -1)
    flat_o = out.reshape(-1)
    for i in range(flat_v.shape[1]):
        vals = flat_v[flat_m[:, i], i]
        if vals.size == 0:
            continue
        uniq, cnts = np.unique(vals, return_counts=True)
        if stat == "variety":
            flat_o[i] = float(uniq.size)
        elif stat == "majority":
            mx = cnts.max()
            if np.count_nonzero(cnts == mx) == 1:
                flat_o[i] = float(uniq[int(np.argmax(cnts))])
        elif stat == "minority":
            mn = cnts.min()
            if np.count_nonzero(cnts == mn) == 1:
                flat_o[i] = float(uniq[int(np.argmin(cnts))])
    return out


def _run_cell_op(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    ref_info = _read_raster_info(spec["referencePath"])
    w, h = ref_info["width"], ref_info["height"]
    bounds, wkt = ref_info["bounds"], ref_info["wkt"]
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_cell_"))
    try:
        progress(10, "正在对齐参与栅格到参考网格...")
        arrays = []
        masks = []
        for idx, rp in enumerate(spec["rasters"]):
            _check_cancel(cancel)
            arr, nd, _ = _align_raster_to_grid(
                rp, tmp_dir, width=w, height=h, bounds=bounds, wkt=wkt,
                band_index=1, resampling="near", tag=f"cell_{idx}",
            )
            m = _valid_mask(arr, nd)
            arrays.append(np.where(m, arr, np.nan))
            masks.append(m)
            progress(10 + int(45 * (idx + 1) / len(spec["rasters"])), f"已加载 {idx + 1}/{len(spec['rasters'])} 幅栅格")

        stack = np.stack(arrays, axis=0)
        valid_stack = np.stack(masks, axis=0)
        valid_count = np.sum(valid_stack, axis=0)
        any_valid = valid_count > 0
        all_valid = valid_count == len(arrays)
        nodata_out = spec["noDataValue"]
        mode = spec["mode"]

        _check_cancel(cancel)
        progress(65, f"正在执行{spec['title']}...")

        if mode == "raster_boolean_and":
            nz = valid_stack & (np.nan_to_num(stack, nan=0.0) != 0)
            res = np.where(all_valid, np.where(np.all(nz, axis=0), 1.0, 0.0), nodata_out)
        elif mode == "raster_boolean_or":
            nz = valid_stack & (np.nan_to_num(stack, nan=0.0) != 0)
            res = np.where(any_valid, np.where(np.any(nz, axis=0), 1.0, 0.0), nodata_out)
        else:
            stat = spec["statistic"]
            ignore_nd = spec["ignoreNoData"]
            keep = any_valid if ignore_nd else all_valid
            with np.errstate(all="ignore"):
                if stat == "sum":
                    raw = np.nansum(stack, axis=0)
                elif stat == "count":
                    raw = valid_count.astype(np.float64)
                    keep = any_valid if ignore_nd else np.ones((h, w), dtype=bool)
                elif stat == "mean":
                    raw = np.nanmean(stack, axis=0)
                elif stat == "median":
                    raw = np.nanmedian(stack, axis=0)
                elif stat == "stdev":
                    raw = np.nanstd(stack, axis=0, ddof=0)
                elif stat == "variance":
                    raw = np.nanvar(stack, axis=0, ddof=0)
                elif stat == "min":
                    raw = np.nanmin(stack, axis=0)
                elif stat == "max":
                    raw = np.nanmax(stack, axis=0)
                elif stat == "range":
                    raw = np.nanmax(stack, axis=0) - np.nanmin(stack, axis=0)
                elif stat in ("variety", "majority", "minority"):
                    raw = _cell_categorical_stat(stack, valid_stack, stat)
                else:
                    raise ValueError(f"不支持的统计方法：{stat}")
            res = np.where(keep & np.isfinite(raw), raw, nodata_out)

        progress(85, "正在写出结果栅格...")
        raw_tif = tmp_dir / "cell_out.tif"
        _write_geotiff(raw_tif, res, ref_info["gt"], wkt, dtype_name=spec["dataType"], nodata=nodata_out)
        out_path = _finalize_raster_output(raw_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
        return {
            "outputPath": str(out_path),
            "width": w,
            "height": h,
            "inputCount": len(spec["rasters"]),
            "outputType": "raster",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _run_terrain(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    info = _read_raster_info(spec["inputPath"])
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_dem_"))
    try:
        progress(30, f"正在计算{spec['title']}...")
        _check_cancel(cancel)
        raw_tif = tmp_dir / f"{spec['mode']}.tif"
        if spec["mode"] == "slope":
            args = ["gdaldem.exe", "slope", str(spec["inputPath"]), str(raw_tif), "-compute_edges"]
            if spec["slopeUnit"] == "percent":
                args.append("-p")
            if info["isGeographic"]:
                scale = 111120.0 if spec["elevationUnit"] == "meters" else 364566.93
                args.extend(["-s", str(scale)])
            else:
                elev_to_m = 1.0 if spec["elevationUnit"] == "meters" else 0.3048
                h_to_m = info["linearUnitToMeters"] or 1.0
                scale = h_to_m / elev_to_m
                if not math.isclose(scale, 1.0, rel_tol=1e-6):
                    args.extend(["-s", str(scale)])
        else:
            args = ["gdaldem.exe", "aspect", str(spec["inputPath"]), str(raw_tif), "-compute_edges"]
            if spec["zeroForFlat"]:
                args.append("-zero_for_flat")
            if spec["trigonometric"]:
                args.append("-trigonometric")
        gdal_bridge.run(*args, timeout=180)
        _check_cancel(cancel)
        progress(80, "正在导出结果栅格...")
        out_path = _finalize_raster_output(raw_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
        return {
            "outputPath": str(out_path),
            "width": info["width"],
            "height": info["height"],
            "outputType": "raster",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _write_html_report(html_path: Path, title: str, subtitle: str, headers: list[str], rows: list[list[str]]) -> None:
    html_path.parent.mkdir(parents=True, exist_ok=True)
    ths = "".join(f"<th>{html_lib.escape(h)}</th>" for h in headers)
    trs = "".join(
        "<tr>" + "".join(f"<td>{html_lib.escape(str(c))}</td>" for c in r) + "</tr>"
        for r in rows
    )
    doc = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{html_lib.escape(title)}</title>
<style>
body{{font-family:"Microsoft YaHei",system-ui,sans-serif;margin:24px;color:#1e293b;background:#f8fafc;}}
.card{{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:20px 24px;max-width:920px;margin:0 auto;box-shadow:0 2px 10px rgba(15,23,42,.05);}}
h1{{font-size:18px;margin:0 0 6px;}} p{{font-size:13px;color:#64748b;margin:0 0 16px;}}
table{{width:100%;border-collapse:collapse;font-size:13px;}}
th,td{{text-align:left;padding:8px 12px;border-bottom:1px solid #e2e8f0;}}
th{{background:#f1f5f9;font-weight:600;color:#334155;}}
</style></head><body><div class="card"><h1>{html_lib.escape(title)}</h1><p>{html_lib.escape(subtitle)}</p>
<table><thead><tr>{ths}</tr></thead><tbody>{trs}</tbody></table></div></body></html>"""
    html_path.write_text(doc, encoding="utf-8")


def _fmt_num(val: float | None) -> str:
    if val is None or not math.isfinite(val):
        return "—"
    if abs(val - round(val)) < 1e-9 and abs(val) < 1e15:
        return str(int(round(val)))
    return f"{val:.6g}"


def _run_raster_statistics(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在读取栅格波段...")
    arr, nd, info = _read_band_array(spec["inputPath"], spec["band"])
    _check_cancel(cancel)
    progress(60, "正在计算整体统计指标...")
    valid = _valid_mask(arr, nd)
    vals = arr[valid]
    total = int(arr.size)
    cnt = int(vals.size)
    nd_cnt = total - cnt
    if cnt > 0:
        mn = float(np.min(vals))
        mx = float(np.max(vals))
        rng = mx - mn
        sm = float(np.sum(vals))
        mean = float(np.mean(vals))
        std = float(np.std(vals, ddof=1)) if cnt > 1 else 0.0
        ssq = float(np.sum((vals - mean) ** 2))
    else:
        mn = mx = rng = sm = mean = std = ssq = None

    report_rows = [
        {"key": "COUNT", "label": "有效像元数", "value": str(cnt)},
        {"key": "NODATA_COUNT", "label": "无数据像元数", "value": str(nd_cnt)},
        {"key": "MIN", "label": "最小值", "value": _fmt_num(mn)},
        {"key": "MAX", "label": "最大值", "value": _fmt_num(mx)},
        {"key": "RANGE", "label": "极差", "value": _fmt_num(rng)},
        {"key": "SUM", "label": "总和", "value": _fmt_num(sm)},
        {"key": "MEAN", "label": "平均值", "value": _fmt_num(mean)},
        {"key": "STD_DEV", "label": "样本标准差", "value": _fmt_num(std)},
        {"key": "SUM_OF_SQUARES", "label": "离差平方和", "value": _fmt_num(ssq)},
        {"key": "SIZE", "label": "栅格行列数", "value": f"{info['width']} × {info['height']}"},
    ]
    html_out = None
    if spec.get("outputHtmlPath"):
        _write_html_report(
            spec["outputHtmlPath"],
            f"栅格整体统计 · {spec['inputPath'].name}",
            f"波段 {spec['band']} · 坐标系：{info['crs'] or '未定义'}",
            ["统计指标", "统计值"],
            [[r["label"], r["value"]] for r in report_rows],
        )
        html_out = str(spec["outputHtmlPath"])
    return {
        "outputType": "report",
        "outputHtmlPath": html_out,
        "reportRows": report_rows,
        "validPixels": cnt,
        "outputCount": len(report_rows),
    }


_TABLE_TYPE_MAP = {
    "Real": 2,        # OFTReal
    "Integer": 0,     # OFTInteger
    "Integer64": 12,  # OFTInteger64
    "String": 4,      # OFTString
}


def _write_table_rows(
    out_path: Path,
    fields: list[dict[str, Any]],
    rows: list[tuple[Any, dict[str, Any]]],
    overwrite: bool,
) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.suffix.lower() == ".csv":
        import csv
        if out_path.exists() and not overwrite:
            raise FileExistsError(f"输出文件已存在：{out_path}")
        col_names = [f["name"] for f in fields]
        with out_path.open("w", encoding="utf-8-sig", newline="") as fp:
            writer = csv.DictWriter(fp, fieldnames=col_names, extrasaction="ignore")
            writer.writeheader()
            for _geom, props in rows:
                writer.writerow(props)
        return
    lib = ve._get_gdal()
    schema = [
        {
            "name": f["name"],
            "type": _TABLE_TYPE_MAP.get(str(f.get("type") or "String"), 4),
            "width": int(f.get("width") or 0),
            "precision": int(f.get("precision") or 0),
        }
        for f in fields
    ]
    writer = ve._VectorWriter(lib, out_path, out_path.stem, None, 100, schema, overwrite=overwrite)
    try:
        for _geom, props in rows:
            writer.write(props, None)
        writer.commit()
    except Exception:
        writer.abort()
        raise


def _run_raster_unique_values(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在读取栅格波段...")
    arr, nd, info = _read_band_array(spec["inputPath"], spec["band"])
    _check_cancel(cancel)
    progress(55, "正在统计分类唯一值与面积...")
    valid = _valid_mask(arr, nd)
    vals = arr[valid]
    pixel_area = abs(info["gt"][1] * info["gt"][5])
    total_valid = max(1, int(vals.size))
    uniq, counts = np.unique(vals, return_counts=True) if vals.size > 0 else (np.array([]), np.array([]))

    fields = [
        {"name": "value", "type": "Real"},
        {"name": "count", "type": "Integer64"},
        {"name": "area", "type": "Real"},
        {"name": "percent", "type": "Real"},
    ]
    rows_out: list[tuple[Any, dict[str, Any]]] = []
    preview: list[dict[str, Any]] = []
    for u, c in zip(uniq, counts):
        uv = float(u)
        ci = int(c)
        ar = ci * pixel_area
        pct = round(ci * 100.0 / total_valid, 4)
        props = {"value": uv, "count": ci, "area": ar, "percent": pct}
        rows_out.append((None, props))
        if len(preview) < 100:
            preview.append(props)

    progress(82, "正在写出分类值统计表...")
    _write_table_rows(spec["outputPath"], fields, rows_out, spec["overwrite"])
    html_out = None
    if spec.get("outputHtmlPath"):
        _write_html_report(
            spec["outputHtmlPath"],
            f"栅格分类值报告 · {spec['inputPath'].name}",
            f"波段 {spec['band']} · 共 {len(rows_out)} 个唯一值",
            ["像元值", "像元数", "面积", "占比 (%)"],
            [[_fmt_num(r[1]["value"]), str(r[1]["count"]), _fmt_num(r[1]["area"]), f"{r[1]['percent']:.4f}"] for r in rows_out],
        )
        html_out = str(spec["outputHtmlPath"])
    return {
        "outputPath": str(spec["outputPath"]),
        "outputHtmlPath": html_out,
        "outputCount": len(rows_out),
        "preview": preview,
        "outputType": "table",
    }


def _run_raster_zonal_statistics(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_rzonal_"))
    try:
        progress(15, "正在读取并对齐数值栅格与分区栅格...")
        if spec["refGrid"] == "zones":
            z_arr, z_nd, ref_info = _read_band_array(spec["zonesPath"], spec["zonesBand"])
            v_arr, v_nd, _ = _align_raster_to_grid(
                spec["inputPath"], tmp_dir,
                width=ref_info["width"], height=ref_info["height"],
                bounds=ref_info["bounds"], wkt=ref_info["wkt"],
                band_index=spec["band"], resampling="near", tag="zonal_val",
            )
        else:
            v_arr, v_nd, ref_info = _read_band_array(spec["inputPath"], spec["band"])
            z_arr, z_nd, _ = _align_raster_to_grid(
                spec["zonesPath"], tmp_dir,
                width=ref_info["width"], height=ref_info["height"],
                bounds=ref_info["bounds"], wkt=ref_info["wkt"],
                band_index=spec["zonesBand"], resampling="near", tag="zonal_zone",
            )
        _check_cancel(cancel)
        progress(55, "正在按分区汇总统计指标...")
        valid = _valid_mask(v_arr, v_nd) & _valid_mask(z_arr, z_nd)
        v_valid = v_arr[valid]
        z_valid = z_arr[valid]
        pixel_area = abs(ref_info["gt"][1] * ref_info["gt"][5])
        zones_uniq = np.unique(z_valid) if z_valid.size > 0 else np.array([])

        fields = [
            {"name": "zone", "type": "Real"},
            {"name": "area", "type": "Real"},
            {"name": "sum", "type": "Real"},
            {"name": "count", "type": "Integer64"},
            {"name": "min", "type": "Real"},
            {"name": "max", "type": "Real"},
            {"name": "mean", "type": "Real"},
            {"name": "stdev", "type": "Real"},
        ]
        rows_out: list[tuple[Any, dict[str, Any]]] = []
        for zv in zones_uniq:
            _check_cancel(cancel)
            sub = v_valid[z_valid == zv]
            cnt = int(sub.size)
            if cnt == 0:
                continue
            props = {
                "zone": float(zv),
                "area": float(cnt * pixel_area),
                "sum": float(np.sum(sub)),
                "count": cnt,
                "min": float(np.min(sub)),
                "max": float(np.max(sub)),
                "mean": float(np.mean(sub)),
                "stdev": float(np.std(sub, ddof=0)),
            }
            rows_out.append((None, props))

        progress(85, "正在写出栅格分区统计表...")
        _write_table_rows(spec["outputPath"], fields, rows_out, spec["overwrite"])
        return {
            "outputPath": str(spec["outputPath"]),
            "outputCount": len(rows_out),
            "outputType": "table",
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def run_task(
    spec: dict[str, Any],
    cancel: threading.Event | None = None,
    progress: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    cb = progress or (lambda pct, msg: None)
    _check_cancel(cancel)
    mode = spec["mode"]
    if mode == "calculate_raster":
        res = _run_calculate_raster(spec, cancel, cb)
    elif mode == "reclassify_raster":
        res = _run_reclassify_raster(spec, cancel, cb)
    elif mode == "extract_raster":
        res = _run_extract_raster(spec, cancel, cb)
    elif mode in ("cell_statistics", "raster_boolean_and", "raster_boolean_or"):
        res = _run_cell_op(spec, cancel, cb)
    elif mode in ("slope", "aspect"):
        res = _run_terrain(spec, cancel, cb)
    elif mode == "raster_statistics":
        res = _run_raster_statistics(spec, cancel, cb)
    elif mode == "raster_unique_values":
        res = _run_raster_unique_values(spec, cancel, cb)
    elif mode == "raster_zonal_statistics":
        res = _run_raster_zonal_statistics(spec, cancel, cb)
    else:
        raise ValueError(f"未实现的栅格分析类型：{mode}")

    res["mode"] = mode
    res["title"] = spec["title"]
    res["elapsedMs"] = int((time.perf_counter() - t0) * 1000)
    cb(100, f"{spec['title']}完成")
    return res
