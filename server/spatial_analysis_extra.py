"""Spatial Analysis Extra backend for GeoWorkspaceStudio (分析 -> 密度与分布 / 包络分析 / 分析前处理).

Covers all 13 operations across g6, g7, g8:
  Density & Distribution (g6):
    1. kernel_density            - 核密度／热力分析 (output: raster)
    2. line_density              - 线密度 (output: raster)
    3. nearest_distribution      - 最近邻分布分析 (output: inline report + optional HTML)
    4. mean_center               - 平均中心 (output: vector points)
  Envelope Analysis (g7):
    5. minimum_bounding_geometry - 最小外包几何 (output: vector polygons)
  Preprocessing (g8):
    6. check_validity            - 几何有效性检查 (output: vector + report summary)
    7. fix_geometries            - 修复几何 (output: vector)
    8. geometry_attributes       - 添加几何指标 (output: vector)
    9. reproject_layer           - 图层重投影 (output: vector via ogr2ogr)
   10. join_attributes           - 按字段连接属性 (output: vector)
   11. raster_pixels_to_points   - 栅格像元转点 (output: vector points)
   12. raster_pixels_to_polygons - 栅格像元转面 (output: vector polygons)
   13. drape                     - 从栅格赋高程 (output: 3D vector)
"""
from __future__ import annotations

import ctypes
import math
import re
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

import numpy as np
import shapely
from shapely import wkb as shp_wkb
from shapely.geometry import LineString, MultiLineString, MultiPoint, MultiPolygon, Point, Polygon, box
from shapely.ops import transform as shp_transform, unary_union
from shapely.validation import explain_validity, make_valid

import gdal_bridge
import raster_analysis as ra
import vector_extraction as ve

EXTRA_MODES: dict[str, str] = {
    "kernel_density": "核密度／热力分析",
    "line_density": "线密度",
    "nearest_distribution": "最近邻分布分析",
    "mean_center": "平均中心",
    "minimum_bounding_geometry": "最小外包几何",
    "check_validity": "几何有效性检查",
    "fix_geometries": "修复几何",
    "geometry_attributes": "添加几何指标",
    "reproject_layer": "图层重投影",
    "join_attributes": "按字段连接属性",
    "raster_pixels_to_points": "栅格像元转点",
    "raster_pixels_to_polygons": "栅格像元转面",
    "drape": "从栅格赋高程",
}

KERNEL_TYPES = {"quartic", "triangular", "uniform", "triweight", "epanechnikov"}
ENVELOPE_TYPES = {"envelope", "oriented_bbox", "circle", "convex_hull"}
OFT_INTEGER = 0
OFT_REAL = 2
OFT_STRING = 4
OFT_INTEGER64 = 12
WKB_UNKNOWN = 0
WKB_POINT = 1
WKB_LINESTRING = 2
WKB_POLYGON = 3
WKB_MULTIPOINT = 4
WKB_MULTILINESTRING = 5
WKB_MULTIPOLYGON = 6
WKB_POINTZ = 0x80000001
WKB_LINESTRINGZ = 0x80000002
WKB_POLYGONZ = 0x80000003
WKB_MULTIPOINTZ = 0x80000004
WKB_MULTILINESTRINGZ = 0x80000005
WKB_MULTIPOLYGONZ = 0x80000006
WKB_NONE = 100
DEFAULT_NODATA = -9999.0

WKT_EPSG3857 = (
    'PROJCS["WGS 84 / Pseudo-Mercator",'
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],'
    'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],'
    'PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],'
    'PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],'
    'UNIT["metre",1],AUTHORITY["EPSG","3857"]]'
)


class SpatialExtraCancelled(Exception):
    """Raised when a spatial_analysis_extra task is cancelled."""


def _check_cancel(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise SpatialExtraCancelled("任务已取消")


def _resolve_existing(raw: Any, label: str) -> Path:
    s = str(raw or "").strip()
    if not s:
        raise ValueError(f"请选择{label}")
    p = Path(s).expanduser().resolve()
    if not p.exists():
        raise ValueError(f"{label}不存在：{p}")
    return p


def _prepare_vector_output(params: dict[str, Any], mode: str, stem: str) -> tuple[str, Path, str]:
    out_mode = str(params.get("outputMode") or "file").strip().lower()
    if out_mode not in ("file", "temp"):
        out_mode = "file"
    fmt = str(params.get("outputFormat") or "gpkg").strip().lower().lstrip(".")
    ext = f".{fmt}"
    if ext not in ve.OUTPUT_DRIVERS:
        fmt = "gpkg"
        ext = ".gpkg"
    overwrite = bool(params.get("overwrite"))
    if out_mode == "temp":
        ve._TEMP_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", stem or "layer").strip("_") or "layer"
        out_path = ve._TEMP_OUTPUT_DIR / f"{safe}_{mode}_{time.strftime('%H%M%S')}_{uuid.uuid4().hex[:6]}{ext}"
        return "temp", out_path, fmt
    raw_out = str(params.get("outputPath") or "").strip()
    if not raw_out:
        raise ValueError("请指定输出文件路径")
    out_path = Path(raw_out).expanduser().resolve()
    if out_path.suffix.lower() != ext:
        out_path = out_path.with_suffix(ext)
    if out_path.exists() and not overwrite:
        raise FileExistsError(f"输出文件已存在：{out_path}")
    return "file", out_path, fmt


def _make_srs(lib, srs_text: str):
    if not srs_text:
        return None
    srs = lib.OSRNewSpatialReference(None)
    if not srs:
        return None
    try:
        m = re.fullmatch(r"EPSG:(\d+)", srs_text.strip(), re.IGNORECASE)
        if m:
            rc = lib.OSRImportFromEPSG(srs, int(m.group(1)))
        else:
            rc = lib.OSRSetFromUserInput(srs, srs_text.encode("utf-8"))
        if rc != 0:
            lib.OSRDestroySpatialReference(srs)
            return None
        lib.OSRSetAxisMappingStrategy(srs, ve.OAMS_TRADITIONAL_GIS_ORDER)
        return srs
    except Exception:
        lib.OSRDestroySpatialReference(srs)
        return None


def _export_srs_wkt(lib, srs) -> str:
    if not srs:
        return ""
    out_ptr = ctypes.c_char_p()
    try:
        if lib.OSRExportToWkt(srs, ctypes.byref(out_ptr)) == 0 and out_ptr.value:
            text = out_ptr.value.decode("utf-8", errors="ignore")
            lib.VSIFree(ctypes.cast(out_ptr, ctypes.c_void_p))
            return text
    except Exception:
        pass
    return ""


def _ogr_geom_to_shapely(lib, ogr_geom) -> Any | None:
    if not ogr_geom:
        return None
    size = lib.OGR_G_WkbSize(ogr_geom)
    if size <= 0:
        return None
    buf = ctypes.create_string_buffer(size)
    if lib.OGR_G_ExportToIsoWkb(ogr_geom, 1, buf) != 0:
        if lib.OGR_G_ExportToWkb(ogr_geom, 1, buf) != 0:
            return None
    try:
        return shp_wkb.loads(buf.raw)
    except Exception:
        return None


def _shapely_to_ogr_geom(lib, geom) -> Any | None:
    if geom is None or geom.is_empty:
        return None
    data = shp_wkb.dumps(geom, output_dimension=3 if getattr(geom, "has_z", False) else 2)
    out = ctypes.c_void_p()
    rc = lib.OGR_G_CreateFromWkb(data, None, ctypes.byref(out), len(data))
    if rc != 0 or not out.value:
        return None
    return out.value


def _read_vector_shapely(
    path: Path,
    layer_name: str | None = None,
    cancel: threading.Event | None = None,
) -> tuple[list[tuple[dict[str, Any], Any | None]], list[dict[str, Any]], int, str, dict[str, Any]]:
    """Read all features from a vector layer into (attrs, shapely_geom) pairs + schema + wkbType + srsWkt + srsInfo."""
    lib = ve._get_gdal()
    # Ensure WKB functions are bound
    if not getattr(lib, "_gw_extra_wkb_bound", False):
        lib.OGR_G_WkbSize.argtypes = [ctypes.c_void_p]
        lib.OGR_G_WkbSize.restype = ctypes.c_int
        lib.OGR_G_ExportToWkb.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
        lib.OGR_G_ExportToWkb.restype = ctypes.c_int
        try:
            lib.OGR_G_ExportToIsoWkb.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
            lib.OGR_G_ExportToIsoWkb.restype = ctypes.c_int
        except AttributeError:
            pass
        lib.OGR_G_CreateFromWkb.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.c_int]
        lib.OGR_G_CreateFromWkb.restype = ctypes.c_int
        lib.OGR_G_DestroyGeometry.argtypes = [ctypes.c_void_p]
        lib.OGR_G_DestroyGeometry.restype = None
        lib.OSRExportToWkt.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_char_p)]
        lib.OSRExportToWkt.restype = ctypes.c_int
        lib.OSRSetFromUserInput.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
        lib.OSRSetFromUserInput.restype = ctypes.c_int
        lib.OSRIsSame.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        lib.OSRIsSame.restype = ctypes.c_int
        lib.OCTNewCoordinateTransformation.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        lib.OCTNewCoordinateTransformation.restype = ctypes.c_void_p
        lib.OCTTransform.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double),
        ]
        lib.OCTTransform.restype = ctypes.c_int
        lib.OCTDestroyCoordinateTransformation.argtypes = [ctypes.c_void_p]
        lib.OCTDestroyCoordinateTransformation.restype = None
        lib.VSIFree.argtypes = [ctypes.c_void_p]
        lib.VSIFree.restype = None
        lib._gw_extra_wkb_bound = True

    ds = lib.GDALOpenEx(str(path).encode("utf-8"), ve.GDAL_OF_VECTOR | ve.GDAL_OF_READONLY, None, None, None)
    if not ds:
        raise ValueError(f"无法打开矢量数据源：{path.name}")
    try:
        if layer_name:
            lyr = lib.GDALDatasetGetLayerByName(ds, layer_name.encode("utf-8"))
        else:
            lyr = lib.GDALDatasetGetLayer(ds, 0)
        if not lyr:
            raise ValueError(f"未找到图层：{layer_name or path.name}")

        defn = lib.OGR_L_GetLayerDefn(lyr)
        gtype = int(lib.OGR_L_GetGeomType(lyr))
        srs = lib.OGR_L_GetSpatialRef(lyr)
        srs_info = ve._srs_info(lib, srs)
        srs_wkt = _export_srs_wkt(lib, srs) if srs else ""

        fcount = lib.OGR_FD_GetFieldCount(defn)
        schema: list[dict[str, Any]] = []
        for i in range(fcount):
            fd = lib.OGR_FD_GetFieldDefn(defn, i)
            fname = lib.OGR_Fld_GetNameRef(fd).decode("utf-8", errors="replace")
            ftype = int(lib.OGR_Fld_GetType(fd))
            fwidth = int(lib.OGR_Fld_GetWidth(fd))
            fprec = int(lib.OGR_Fld_GetPrecision(fd))
            schema.append({"name": fname, "type": ftype, "width": fwidth, "precision": fprec})

        records: list[tuple[dict[str, Any], Any | None]] = []
        lib.OGR_L_ResetReading(lyr)
        idx = 0
        while True:
            if (idx & 255) == 0:
                _check_cancel(cancel)
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                attrs: dict[str, Any] = {}
                for i, col in enumerate(schema):
                    if not lib.OGR_F_IsFieldSetAndNotNull(feat, i):
                        attrs[col["name"]] = None
                    elif col["type"] == OFT_INTEGER:
                        attrs[col["name"]] = int(lib.OGR_F_GetFieldAsInteger(feat, i))
                    elif col["type"] == OFT_INTEGER64:
                        attrs[col["name"]] = int(lib.OGR_F_GetFieldAsInteger64(feat, i))
                    elif col["type"] == OFT_REAL:
                        attrs[col["name"]] = float(lib.OGR_F_GetFieldAsDouble(feat, i))
                    else:
                        raw_s = lib.OGR_F_GetFieldAsString(feat, i)
                        attrs[col["name"]] = raw_s.decode("utf-8", errors="replace") if raw_s else ""
                ogr_g = lib.OGR_F_GetGeometryRef(feat)
                geom = _ogr_geom_to_shapely(lib, ogr_g) if ogr_g else None
                records.append((attrs, geom))
            finally:
                lib.OGR_F_Destroy(feat)
            idx += 1
        return records, schema, gtype, srs_wkt, srs_info
    finally:
        lib.GDALClose(ds)


def _write_shapely_features(
    out_path: Path,
    layer_name: str,
    srs_wkt: str,
    geom_type: int,
    schema: list[dict[str, Any]],
    records: list[tuple[dict[str, Any], Any | None]],
    overwrite: bool,
    cancel: threading.Event | None = None,
) -> int:
    lib = ve._get_gdal()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    srs = _make_srs(lib, srs_wkt) if srs_wkt else None
    try:
        writer = ve._VectorWriter(lib, out_path, layer_name, srs, geom_type, schema, overwrite=overwrite)
        try:
            for idx, (attrs, geom) in enumerate(records):
                if (idx & 255) == 0:
                    _check_cancel(cancel)
                writer.write(attrs, geom)
            writer.commit()
            return writer.count
        except Exception:
            writer.abort()
            raise
    finally:
        if srs:
            lib.OSRDestroySpatialReference(srs)


def _ll_to_3857(x: float, y: float) -> tuple[float, float]:
    half = 20037508.342789244
    lat = max(-85.0511287798066, min(85.0511287798066, y))
    mx = x / 180.0 * half
    my = math.log(math.tan(math.pi / 4.0 + math.radians(lat) / 2.0)) * half / math.pi
    return mx, my


def _geom_to_metric(geom, is_geographic: bool):
    if geom is None or geom.is_empty or not is_geographic:
        return geom
    return shp_transform(lambda x, y, z=None: (*_ll_to_3857(x, y), z) if z is not None else _ll_to_3857(x, y), geom)


def _to_float(val: Any, default: float = 1.0) -> float:
    if val is None or val == "":
        return default
    try:
        v = float(val)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def _parse_pos_float(raw: Any, label: str, default: float | None = None) -> float:
    if raw is None or str(raw).strip() == "":
        if default is not None:
            return default
        raise ValueError(f"请填写有效的{label}")
    try:
        v = float(raw)
    except (TypeError, ValueError):
        raise ValueError(f"{label}必须为数值") from None
    if not math.isfinite(v) or v <= 0:
        raise ValueError(f"{label}必须大于 0")
    return v


def _kernel_weights(d_norm: np.ndarray, kernel: str) -> np.ndarray:
    inside = d_norm < 1.0
    u = np.where(inside, d_norm, 1.0)
    if kernel == "uniform":
        w = np.where(inside, 1.0, 0.0)
    elif kernel == "triangular":
        w = np.where(inside, 1.0 - u, 0.0)
    elif kernel == "epanechnikov":
        w = np.where(inside, 1.0 - u * u, 0.0)
    elif kernel == "triweight":
        t = 1.0 - u * u
        w = np.where(inside, t * t * t, 0.0)
    else:  # quartic (biweight)
        t = 1.0 - u * u
        w = np.where(inside, t * t, 0.0)
    return w


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def validate_task(params: Any) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise ValueError("参数无效")
    mode = str(params.get("mode") or "").strip()
    if mode not in EXTRA_MODES:
        raise ValueError(f"不支持的空间分析类型：{mode or '空'}")

    doc_id = str(params.get("documentId") or "").strip() or "default"
    overwrite = bool(params.get("overwrite"))
    spec: dict[str, Any] = {
        "mode": mode,
        "title": EXTRA_MODES[mode],
        "documentId": doc_id,
        "overwrite": overwrite,
        "autoLoad": bool(params.get("autoLoad", True)),
    }

    if mode in ("kernel_density", "line_density"):
        inp = _resolve_existing(params.get("inputPath"), "输入矢量图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        radius = _parse_pos_float(params.get("radius"), "搜索半径", default=500.0)
        pixel_size = _parse_pos_float(params.get("pixelSize"), "像元大小", default=30.0)
        kernel = str(params.get("kernel") or "quartic").strip().lower()
        if kernel not in KERNEL_TYPES:
            kernel = "quartic"
        out_mode, out_path, fmt = ra._prepare_raster_output_path(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "weightField": str(params.get("weightField") or "").strip(),
            "radius": radius,
            "pixelSize": pixel_size,
            "kernel": kernel,
            "outputValues": str(params.get("outputValues") or "raw").strip().lower(),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "nearest_distribution":
        inp = _resolve_existing(params.get("inputPath"), "输入点图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        html_raw = str(params.get("outputHtmlPath") or "").strip()
        html_path = Path(html_raw).expanduser().resolve() if html_raw else None
        if html_path and html_path.suffix.lower() != ".html":
            html_path = html_path.with_suffix(".html")
        if html_path and html_path.exists() and not overwrite:
            raise FileExistsError(f"HTML 报告已存在：{html_path}")
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "outputHtmlPath": html_path,
            "outputMode": "report",
        })
        return spec

    if mode == "mean_center":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "weightField": str(params.get("weightField") or "").strip(),
            "groupField": str(params.get("groupField") or "").strip(),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "minimum_bounding_geometry":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        gtype = str(params.get("geometryType") or "convex_hull").strip().lower()
        if gtype not in ENVELOPE_TYPES:
            gtype = "convex_hull"
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "geometryType": gtype,
            "groupField": str(params.get("groupField") or "").strip(),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "check_validity":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "outputInvalidOnly": bool(params.get("outputInvalidOnly", False)),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "fix_geometries":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "method": str(params.get("method") or "structure").strip().lower(),
            "dropEmpty": bool(params.get("dropEmpty", True)),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "geometry_attributes":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        calc = str(params.get("calcMethod") or "projected").strip().lower()
        dist_u = str(params.get("distanceUnit") or "m").strip().lower()
        area_u = str(params.get("areaUnit") or "m2").strip().lower()
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "calcMethod": calc if calc in ("layer", "projected", "ellipsoidal") else "projected",
            "distanceUnit": dist_u if dist_u in ("m", "km") else "m",
            "areaUnit": area_u if area_u in ("m2", "km2", "ha", "mu") else "m2",
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "reproject_layer":
        inp = _resolve_existing(params.get("inputPath"), "输入图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        target_crs = str(params.get("targetCrs") or "").strip()
        if not target_crs:
            raise ValueError("请指定目标坐标系（例如 EPSG:4490、EPSG:4326、EPSG:3857）")
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "targetCrs": target_crs,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "join_attributes":
        inp = _resolve_existing(params.get("inputPath"), "目标图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        join_p = _resolve_existing(params.get("joinPath"), "连接图层")
        join_layer = str(params.get("joinLayer") or "").strip()
        target_field = str(params.get("targetField") or "").strip()
        join_field = str(params.get("joinField") or "").strip()
        if not target_field or not join_field:
            raise ValueError("请选择目标连接字段和外部连接字段")
        fields_copy = [str(f).strip() for f in (params.get("fieldsToCopy") or []) if str(f).strip()]
        join_type = str(params.get("joinType") or "one_to_one").strip().lower()
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "joinPath": join_p,
            "joinLayer": join_layer,
            "targetField": target_field,
            "joinField": join_field,
            "fieldsToCopy": fields_copy,
            "joinType": "one_to_many" if join_type == "one_to_many" else "one_to_one",
            "discardNonMatching": bool(params.get("discardNonMatching", False)),
            "prefix": str(params.get("prefix") or ""),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode in ("raster_pixels_to_points", "raster_pixels_to_polygons"):
        inp = _resolve_existing(params.get("inputPath"), "输入栅格")
        info = ra._read_raster_info(inp)
        band = int(params.get("band") or 1)
        if band < 1 or band > info["bandCount"]:
            raise ValueError(f"无效波段：{band}")
        field_name = re.sub(r"[^\w]+", "_", str(params.get("fieldName") or "VALUE").strip()) or "VALUE"
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, inp.stem)
        spec.update({
            "inputPath": inp,
            "band": band,
            "fieldName": field_name,
            "skipNoData": bool(params.get("skipNoData", True)),
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    if mode == "drape":
        inp = _resolve_existing(params.get("inputPath"), "输入矢量图层")
        in_layer = str(params.get("inputLayer") or "").strip()
        rp = _resolve_existing(params.get("rasterPath"), "高程栅格")
        rinfo = ra._read_raster_info(rp)
        band = int(params.get("band") or 1)
        if band < 1 or band > rinfo["bandCount"]:
            raise ValueError(f"无效栅格波段：{band}")
        nodata_z = _to_float(params.get("noDataValue"), 0.0)
        scale = _to_float(params.get("scale"), 1.0)
        z_field = re.sub(r"[^\w]+", "_", str(params.get("zField") or "").strip())
        out_mode, out_path, fmt = _prepare_vector_output(params, mode, in_layer or inp.stem)
        spec.update({
            "inputPath": inp,
            "inputLayer": in_layer,
            "rasterPath": rp,
            "band": band,
            "noDataValue": nodata_z,
            "scale": scale,
            "zField": z_field,
            "outputMode": out_mode,
            "outputPath": out_path,
            "outputFormat": fmt,
        })
        return spec

    raise ValueError(f"未实现的类型：{mode}")


# ---------------------------------------------------------------------------
# Implementations
# ---------------------------------------------------------------------------

def _run_kernel_density(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取输入点要素...")
    records, _schema, _gtype, srs_wkt, srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    is_geo = bool(srs_info.get("isGeographic"))
    pts: list[tuple[float, float, float]] = []
    wf = spec["weightField"]
    for attrs, geom in records:
        if geom is None or geom.is_empty:
            continue
        g = _geom_to_metric(geom, is_geo)
        w = _to_float(attrs.get(wf), 1.0) if wf else 1.0
        if isinstance(g, Point):
            pts.append((g.x, g.y, w))
        elif isinstance(g, MultiPoint):
            for p in g.geoms:
                pts.append((p.x, p.y, w))
        else:
            c = g.centroid
            pts.append((c.x, c.y, w))
    if not pts:
        raise ValueError("输入图层没有有效点要素")

    radius = spec["radius"]
    px = spec["pixelSize"]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    minx, maxx = min(xs) - radius, max(xs) + radius
    miny, maxy = min(ys) - radius, max(ys) + radius
    width = max(1, int(math.ceil((maxx - minx) / px)))
    height = max(1, int(math.ceil((maxy - miny) / px)))
    if width * height > 16_000_000:
        raise ValueError(f"输出栅格尺寸过大（{width}×{height}），请增大像元大小")

    progress(45, f"正在计算核密度栅格（{width}×{height}，共 {len(pts)} 点）...")
    grid = np.zeros((height, width), dtype=np.float64)
    r_cells = int(math.ceil(radius / px))
    kernel = spec["kernel"]

    for idx, (x, y, w) in enumerate(pts):
        if (idx & 255) == 0:
            _check_cancel(cancel)
        cx = int(math.floor((x - minx) / px))
        cy = int(math.floor((maxy - y) / px))
        c0 = max(0, cx - r_cells)
        c1 = min(width, cx + r_cells + 1)
        r0 = max(0, cy - r_cells)
        r1 = min(height, cy + r_cells + 1)
        if c0 >= c1 or r0 >= r1:
            continue
        gx = minx + (np.arange(c0, c1, dtype=np.float64) + 0.5) * px
        gy = maxy - (np.arange(r0, r1, dtype=np.float64) + 0.5) * px
        dx = gx[None, :] - x
        dy = gy[:, None] - y
        d_norm = np.sqrt(dx * dx + dy * dy) / radius
        grid[r0:r1, c0:c1] += w * _kernel_weights(d_norm, kernel)

    if spec["outputValues"] == "scaled":
        area = math.pi * radius * radius
        if area > 0:
            grid = grid / area

    out_arr = np.where(grid > 0, grid, DEFAULT_NODATA).astype(np.float32)
    gt = (minx, px, 0.0, maxy, 0.0, -px)
    out_wkt = WKT_EPSG3857 if is_geo else (srs_wkt or WKT_EPSG3857)

    progress(85, "正在写出核密度栅格...")
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_kde_"))
    try:
        tmp_tif = tmp_dir / "kde.tif"
        ra._write_geotiff(tmp_tif, out_arr, gt, out_wkt, dtype_name="Float32", nodata=DEFAULT_NODATA)
        ra._finalize_raster_output(tmp_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    return {"outputPath": str(spec["outputPath"]), "outputType": "raster", "width": width, "height": height, "inputCount": len(pts)}


def _run_line_density(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取输入线要素...")
    records, _schema, _gtype, srs_wkt, srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    is_geo = bool(srs_info.get("isGeographic"))
    wf = spec["weightField"]
    px = spec["pixelSize"]
    radius = spec["radius"]
    step = max(px * 0.5, 1e-6)

    samples: list[tuple[float, float, float]] = []
    minx = miny = float("inf")
    maxx = maxy = float("-inf")
    line_count = 0

    for attrs, geom in records:
        if geom is None or geom.is_empty:
            continue
        g = _geom_to_metric(geom, is_geo)
        w = _to_float(attrs.get(wf), 1.0) if wf else 1.0
        parts = list(g.geoms) if isinstance(g, MultiLineString) else ([g] if isinstance(g, LineString) else [])
        for ls in parts:
            length = ls.length
            if length <= 0:
                continue
            line_count += 1
            b = ls.bounds
            minx = min(minx, b[0]); miny = min(miny, b[1])
            maxx = max(maxx, b[2]); maxy = max(maxy, b[3])
            n_seg = max(1, int(math.ceil(length / step)))
            seg_len = length / n_seg
            for k in range(n_seg):
                pt = ls.interpolate((k + 0.5) * seg_len)
                samples.append((pt.x, pt.y, seg_len * w))

    if not samples:
        raise ValueError("输入图层没有有效线要素")

    minx -= radius; maxx += radius
    miny -= radius; maxy += radius
    width = max(1, int(math.ceil((maxx - minx) / px)))
    height = max(1, int(math.ceil((maxy - miny) / px)))
    if width * height > 16_000_000:
        raise ValueError(f"输出栅格尺寸过大（{width}×{height}），请增大像元大小")

    progress(45, f"正在计算线密度栅格（{width}×{height}，共 {line_count} 条线）...")
    grid = np.zeros((height, width), dtype=np.float64)
    r_cells = int(math.ceil(radius / px))
    area = math.pi * radius * radius

    for idx, (x, y, sw) in enumerate(samples):
        if (idx & 511) == 0:
            _check_cancel(cancel)
        cx = int(math.floor((x - minx) / px))
        cy = int(math.floor((maxy - y) / px))
        c0 = max(0, cx - r_cells)
        c1 = min(width, cx + r_cells + 1)
        r0 = max(0, cy - r_cells)
        r1 = min(height, cy + r_cells + 1)
        if c0 >= c1 or r0 >= r1:
            continue
        gx = minx + (np.arange(c0, c1, dtype=np.float64) + 0.5) * px
        gy = maxy - (np.arange(r0, r1, dtype=np.float64) + 0.5) * px
        dx = gx[None, :] - x
        dy = gy[:, None] - y
        mask = (dx * dx + dy * dy) <= (radius * radius)
        grid[r0:r1, c0:c1] += np.where(mask, sw / area, 0.0)

    out_arr = np.where(grid > 0, grid, DEFAULT_NODATA).astype(np.float32)
    gt = (minx, px, 0.0, maxy, 0.0, -px)
    out_wkt = WKT_EPSG3857 if is_geo else (srs_wkt or WKT_EPSG3857)

    progress(85, "正在写出线密度栅格...")
    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_ldens_"))
    try:
        tmp_tif = tmp_dir / "ldens.tif"
        ra._write_geotiff(tmp_tif, out_arr, gt, out_wkt, dtype_name="Float32", nodata=DEFAULT_NODATA)
        ra._finalize_raster_output(tmp_tif, spec["outputPath"], spec["outputFormat"], spec["overwrite"])
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    return {"outputPath": str(spec["outputPath"]), "outputType": "raster", "width": width, "height": height, "inputCount": line_count}


def _run_nearest_distribution(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在读取点要素...")
    records, _schema, _gtype, _srs_wkt, srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    is_geo = bool(srs_info.get("isGeographic"))
    coords: list[tuple[float, float]] = []
    for _attrs, geom in records:
        if geom is None or geom.is_empty:
            continue
        g = _geom_to_metric(geom, is_geo)
        if isinstance(g, Point):
            coords.append((g.x, g.y))
        elif isinstance(g, MultiPoint):
            for p in g.geoms:
                coords.append((p.x, p.y))
        else:
            c = g.centroid
            coords.append((c.x, c.y))
    n = len(coords)
    if n < 2:
        raise ValueError("最近邻分布分析至少需要 2 个点要素")

    progress(55, f"正在计算 {n} 个点的最近邻统计指标...")
    arr = np.array(coords, dtype=np.float64)
    min_dists = np.empty(n, dtype=np.float64)
    # Chunked pairwise distance to keep memory bounded
    chunk = 500
    for i0 in range(0, n, chunk):
        _check_cancel(cancel)
        i1 = min(n, i0 + chunk)
        diff = arr[i0:i1, None, :] - arr[None, :, :]
        d2 = np.sum(diff * diff, axis=2)
        for k in range(i1 - i0):
            d2[k, i0 + k] = np.inf
        min_dists[i0:i1] = np.sqrt(np.min(d2, axis=1))

    obs_mean = float(np.mean(min_dists))
    minx, miny = float(np.min(arr[:, 0])), float(np.min(arr[:, 1]))
    maxx, maxy = float(np.max(arr[:, 0])), float(np.max(arr[:, 1]))
    study_area = max((maxx - minx) * (maxy - miny), 1e-6)
    exp_mean = 0.5 / math.sqrt(n / study_area)
    nn_index = obs_mean / exp_mean if exp_mean > 0 else 0.0
    se = 0.26136 / math.sqrt((n * n) / study_area)
    z_score = (obs_mean - exp_mean) / se if se > 0 else 0.0
    pattern = "显著聚集分布" if z_score < -1.96 else ("显著离散分布" if z_score > 1.96 else "近似随机分布")

    report_rows = [
        {"key": "POINT_COUNT", "label": "参与分析点数", "value": str(n)},
        {"key": "OBSERVED_MD", "label": "观测平均最近邻距离 (m)", "value": f"{obs_mean:.4f}"},
        {"key": "EXPECTED_MD", "label": "期望平均最近邻距离 (m)", "value": f"{exp_mean:.4f}"},
        {"key": "NN_INDEX", "label": "最近邻比率 (R)", "value": f"{nn_index:.6f}"},
        {"key": "Z_SCORE", "label": "Z 得分", "value": f"{z_score:.4f}"},
        {"key": "PATTERN", "label": "空间分布模式判断", "value": pattern},
        {"key": "MIN_DIST", "label": "最小最近邻距离 (m)", "value": f"{float(np.min(min_dists)):.4f}"},
        {"key": "MEDIAN_DIST", "label": "中位最近邻距离 (m)", "value": f"{float(np.median(min_dists)):.4f}"},
        {"key": "MAX_DIST", "label": "最大最近邻距离 (m)", "value": f"{float(np.max(min_dists)):.4f}"},
        {"key": "STUDY_AREA", "label": "最小外接研究区面积 (m²)", "value": f"{study_area:.2f}"},
    ]
    html_out = None
    if spec.get("outputHtmlPath"):
        ra._write_html_report(
            spec["outputHtmlPath"],
            f"最近邻分布分析报告 · {spec['inputLayer'] or spec['inputPath'].name}",
            f"样本点数：{n} · 空间模式：{pattern}",
            ["分析指标", "结果值"],
            [[r["label"], r["value"]] for r in report_rows],
        )
        html_out = str(spec["outputHtmlPath"])
    return {
        "outputType": "report",
        "outputHtmlPath": html_out,
        "reportRows": report_rows,
        "outputCount": len(report_rows),
        "inputCount": n,
    }


def _run_mean_center(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在读取要素并按分组计算平均中心...")
    records, _schema, _gtype, srs_wkt, _srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    wf = spec["weightField"]
    gf = spec["groupField"]

    groups: dict[str, list[tuple[float, float, float]]] = {}
    for attrs, geom in records:
        if geom is None or geom.is_empty:
            continue
        c = geom.centroid
        w = _to_float(attrs.get(wf), 1.0) if wf else 1.0
        gkey = str(attrs.get(gf) if attrs.get(gf) is not None else "") if gf else "__ALL__"
        groups.setdefault(gkey, []).append((c.x, c.y, w))

    if not groups:
        raise ValueError("输入图层没有有效要素")

    schema = [
        {"name": "group_val", "type": OFT_STRING, "width": 128, "precision": 0},
        {"name": "count", "type": OFT_INTEGER64, "width": 0, "precision": 0},
        {"name": "weight_sum", "type": OFT_REAL, "width": 0, "precision": 0},
        {"name": "mean_x", "type": OFT_REAL, "width": 0, "precision": 0},
        {"name": "mean_y", "type": OFT_REAL, "width": 0, "precision": 0},
    ]
    out_recs = []
    for gkey, items in groups.items():
        wsum = sum(it[2] for it in items)
        if abs(wsum) < 1e-12:
            mx = sum(it[0] for it in items) / len(items)
            my = sum(it[1] for it in items) / len(items)
        else:
            mx = sum(it[0] * it[2] for it in items) / wsum
            my = sum(it[1] * it[2] for it in items) / wsum
        out_recs.append((
            {
                "group_val": "全部要素" if gkey == "__ALL__" else gkey,
                "count": len(items),
                "weight_sum": float(wsum),
                "mean_x": float(mx),
                "mean_y": float(my),
            },
            Point(mx, my),
        ))

    progress(80, "正在写出平均中心点图层...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, srs_wkt, WKB_POINT, schema, out_recs, spec["overwrite"], cancel
    )
    return {"outputPath": str(spec["outputPath"]), "outputType": "vector", "outputCount": cnt, "inputCount": len(records)}


def _run_minimum_bounding_geometry(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在读取要素并按分组构建包络几何...")
    records, _schema, _gtype, srs_wkt, srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    is_geo = bool(srs_info.get("isGeographic"))
    gf = spec["groupField"]
    etype = spec["geometryType"]

    groups: dict[str, list[Any]] = {}
    for attrs, geom in records:
        if geom is None or geom.is_empty:
            continue
        gkey = str(attrs.get(gf) if attrs.get(gf) is not None else "") if gf else "__ALL__"
        groups.setdefault(gkey, []).append(geom)

    if not groups:
        raise ValueError("输入图层没有有效几何")

    schema = [
        {"name": "group_val", "type": OFT_STRING, "width": 128, "precision": 0},
        {"name": "count", "type": OFT_INTEGER64, "width": 0, "precision": 0},
        {"name": "area", "type": OFT_REAL, "width": 0, "precision": 0},
        {"name": "perimeter", "type": OFT_REAL, "width": 0, "precision": 0},
    ]
    out_recs = []
    for gkey, geoms in groups.items():
        _check_cancel(cancel)
        merged = unary_union(geoms)
        if etype == "envelope":
            env = box(*merged.bounds)
        elif etype == "oriented_bbox":
            env = merged.minimum_rotated_rectangle
        elif etype == "circle":
            env = shapely.minimum_bounding_circle(merged)
        else:
            env = merged.convex_hull
        if env.geom_type not in ("Polygon", "MultiPolygon"):
            env = env.buffer(1e-6)
        m_env = _geom_to_metric(env, is_geo)
        out_recs.append((
            {
                "group_val": "全部要素" if gkey == "__ALL__" else gkey,
                "count": len(geoms),
                "area": float(m_env.area),
                "perimeter": float(m_env.length),
            },
            env,
        ))

    progress(82, "正在写出最小外包几何图层...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, srs_wkt, WKB_POLYGON, schema, out_recs, spec["overwrite"], cancel
    )
    return {"outputPath": str(spec["outputPath"]), "outputType": "vector", "outputCount": cnt, "inputCount": len(records)}


def _run_check_validity(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在逐要素检查几何有效性...")
    records, schema, gtype, srs_wkt, _srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    out_schema = list(schema) + [
        {"name": "_is_valid", "type": OFT_INTEGER, "width": 0, "precision": 0},
        {"name": "_valid_err", "type": OFT_STRING, "width": 254, "precision": 0},
    ]
    valid_n = invalid_n = empty_n = 0
    out_recs = []
    invalid_only = spec["outputInvalidOnly"]

    for idx, (attrs, geom) in enumerate(records):
        if (idx & 255) == 0:
            _check_cancel(cancel)
        if geom is None or geom.is_empty:
            empty_n += 1
            is_ok = 0
            reason = "空几何"
        else:
            reason_raw = explain_validity(geom)
            if reason_raw == "Valid Geometry":
                valid_n += 1
                is_ok = 1
                reason = "有效"
            else:
                invalid_n += 1
                is_ok = 0
                reason = reason_raw[:250]
        if invalid_only and is_ok == 1:
            continue
        rec = dict(attrs)
        rec["_is_valid"] = is_ok
        rec["_valid_err"] = reason
        out_recs.append((rec, geom))

    progress(80, "正在写出有效性检查结果...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, srs_wkt, gtype, out_schema, out_recs, spec["overwrite"], cancel
    )
    report_rows = [
        {"key": "TOTAL", "label": "检查要素总数", "value": str(len(records))},
        {"key": "VALID", "label": "有效几何数", "value": str(valid_n)},
        {"key": "INVALID", "label": "无效几何数", "value": str(invalid_n)},
        {"key": "EMPTY", "label": "空几何数", "value": str(empty_n)},
        {"key": "OUTPUT", "label": "写出要素数", "value": str(cnt)},
    ]
    return {
        "outputPath": str(spec["outputPath"]),
        "outputType": "vector",
        "outputCount": cnt,
        "inputCount": len(records),
        "validCount": valid_n,
        "invalidCount": invalid_n,
        "reportRows": report_rows,
    }


def _run_fix_geometries(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在修复要素几何...")
    records, schema, gtype, srs_wkt, _srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    drop_empty = spec["dropEmpty"]
    fixed_n = dropped_n = 0
    out_recs = []

    for idx, (attrs, geom) in enumerate(records):
        if (idx & 255) == 0:
            _check_cancel(cancel)
        if geom is None or geom.is_empty:
            if drop_empty:
                dropped_n += 1
                continue
            out_recs.append((attrs, None))
            continue
        if not geom.is_valid:
            repaired = make_valid(geom)
            if repaired.geom_type == "GeometryCollection":
                # Keep components matching original dimension
                dim = 2 if isinstance(geom, (Polygon, MultiPolygon)) else (1 if isinstance(geom, (LineString, MultiLineString)) else 0)
                want = (Polygon, MultiPolygon) if dim == 2 else ((LineString, MultiLineString) if dim == 1 else (Point, MultiPoint))
                parts = [p for p in repaired.geoms if isinstance(p, want) and not p.is_empty]
                repaired = unary_union(parts) if parts else repaired.buffer(0)
            fixed_n += 1
            geom = repaired
        if (geom is None or geom.is_empty) and drop_empty:
            dropped_n += 1
            continue
        out_recs.append((attrs, geom))

    progress(80, f"正在写出修复结果（共修复 {fixed_n} 个要素）...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, srs_wkt, gtype, schema, out_recs, spec["overwrite"], cancel
    )
    return {
        "outputPath": str(spec["outputPath"]),
        "outputType": "vector",
        "outputCount": cnt,
        "inputCount": len(records),
        "fixedCount": fixed_n,
        "droppedCount": dropped_n,
    }


def _run_geometry_attributes(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, "正在计算几何指标...")
    records, schema, gtype, srs_wkt, srs_info = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    is_geo = bool(srs_info.get("isGeographic")) and spec["calcMethod"] != "layer"
    dist_div = 1000.0 if spec["distanceUnit"] == "km" else 1.0
    area_div = {"m2": 1.0, "km2": 1e6, "ha": 1e4, "mu": 666.6666666667}[spec["areaUnit"]]

    base_gt = gtype & 0xFF
    existing = {c["name"].lower() for c in schema}
    def _uniq(name: str) -> str:
        n = name
        k = 2
        while n.lower() in existing:
            n = f"{name}_{k}"
            k += 1
        existing.add(n.lower())
        return n

    out_schema = list(schema)
    if base_gt in (WKB_POINT, WKB_MULTIPOINT):
        fx, fy = _uniq("xcoord"), _uniq("ycoord")
        out_schema += [
            {"name": fx, "type": OFT_REAL, "width": 0, "precision": 0},
            {"name": fy, "type": OFT_REAL, "width": 0, "precision": 0},
        ]
        kind = "point"
    elif base_gt in (WKB_LINESTRING, WKB_MULTILINESTRING):
        flen = _uniq(f"length_{spec['distanceUnit']}")
        out_schema.append({"name": flen, "type": OFT_REAL, "width": 0, "precision": 0})
        kind = "line"
    else:
        farea = _uniq(f"area_{spec['areaUnit']}")
        fperi = _uniq(f"perim_{spec['distanceUnit']}")
        out_schema += [
            {"name": farea, "type": OFT_REAL, "width": 0, "precision": 0},
            {"name": fperi, "type": OFT_REAL, "width": 0, "precision": 0},
        ]
        kind = "polygon"

    out_recs = []
    for idx, (attrs, geom) in enumerate(records):
        if (idx & 255) == 0:
            _check_cancel(cancel)
        rec = dict(attrs)
        if geom is None or geom.is_empty:
            out_recs.append((rec, geom))
            continue
        if kind == "point":
            c = geom.centroid
            rec[fx] = float(c.x)
            rec[fy] = float(c.y)
        elif kind == "line":
            mg = _geom_to_metric(geom, is_geo)
            rec[flen] = float(mg.length / dist_div)
        else:
            mg = _geom_to_metric(geom, is_geo)
            rec[farea] = float(mg.area / area_div)
            rec[fperi] = float(mg.length / dist_div)
        out_recs.append((rec, geom))

    progress(80, "正在写出带几何指标的图层...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, srs_wkt, gtype, out_schema, out_recs, spec["overwrite"], cancel
    )
    return {"outputPath": str(spec["outputPath"]), "outputType": "vector", "outputCount": cnt, "inputCount": len(records)}


def _run_reproject_layer(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(20, f"正在重投影图层至 {spec['targetCrs']}...")
    out_path = spec["outputPath"]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ext = out_path.suffix.lower()
    driver = ve.OUTPUT_DRIVERS.get(ext, "GPKG")

    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_reproj_", dir=str(out_path.parent)))
    try:
        tmp_out = tmp_dir / out_path.name
        args = ["-f", driver, "-t_srs", spec["targetCrs"], str(tmp_out), str(spec["inputPath"])]
        if spec["inputLayer"]:
            args.append(spec["inputLayer"])
        if ext == ".shp":
            args = ["-lco", "ENCODING=UTF-8"] + args
        _check_cancel(cancel)
        gdal_bridge.run("ogr2ogr.exe", *args, timeout=180, limit=20000)
        if not tmp_out.exists():
            raise RuntimeError("重投影输出文件生成失败")

        progress(85, "正在保存重投影结果...")
        if out_path.exists():
            if not spec["overwrite"]:
                raise FileExistsError(f"输出文件已存在：{out_path}")
            if out_path.is_dir():
                shutil.rmtree(out_path)
            else:
                out_path.unlink()
        if tmp_out.is_dir():
            shutil.move(str(tmp_out), str(out_path))
        else:
            # Move sidecars for Shapefile / MapInfo TAB
            stem = tmp_out.stem
            for f in tmp_dir.iterdir():
                if f.stem == stem:
                    dest = out_path.parent / (out_path.stem + f.suffix)
                    if dest.exists():
                        dest.unlink()
                    shutil.move(str(f), str(dest))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    return {"outputPath": str(out_path), "outputType": "vector", "targetCrs": spec["targetCrs"]}


def _run_join_attributes(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取目标图层与连接表...")
    t_recs, t_schema, t_gtype, t_wkt, _ = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    j_recs, j_schema, _j_gtype, _j_wkt, _ = _read_vector_shapely(spec["joinPath"], spec["joinLayer"], cancel)

    tf = spec["targetField"]
    jf = spec["joinField"]
    copy_fields = spec["fieldsToCopy"] or [c["name"] for c in j_schema if c["name"] != jf]
    j_schema_map = {c["name"]: c for c in j_schema}
    copy_cols = [j_schema_map[f] for f in copy_fields if f in j_schema_map]

    progress(45, "正在建立连接索引...")
    j_index: dict[str, list[dict[str, Any]]] = {}
    for attrs, _g in j_recs:
        val = attrs.get(jf)
        if val is None:
            continue
        k = str(val).strip()
        j_index.setdefault(k, []).append(attrs)

    existing = {c["name"].lower() for c in t_schema}
    prefix = spec["prefix"]
    out_schema = list(t_schema)
    field_renames: list[tuple[str, str]] = []
    for col in copy_cols:
        base = f"{prefix}{col['name']}"
        cand = base
        idx = 2
        while cand.lower() in existing:
            cand = f"{base}_{idx}"
            idx += 1
        existing.add(cand.lower())
        out_schema.append({"name": cand, "type": col["type"], "width": col["width"], "precision": col["precision"]})
        field_renames.append((col["name"], cand))

    progress(65, "正在按字段连接属性...")
    out_recs = []
    matched = 0
    one_to_many = spec["joinType"] == "one_to_many"
    discard = spec["discardNonMatching"]

    for idx, (attrs, geom) in enumerate(t_recs):
        if (idx & 255) == 0:
            _check_cancel(cancel)
        tval = attrs.get(tf)
        hits = j_index.get(str(tval).strip(), []) if tval is not None else []
        if not hits:
            if discard:
                continue
            rec = dict(attrs)
            for _src, dst in field_renames:
                rec[dst] = None
            out_recs.append((rec, geom))
        else:
            matched += 1
            iter_hits = hits if one_to_many else hits[:1]
            for h in iter_hits:
                rec = dict(attrs)
                for src, dst in field_renames:
                    rec[dst] = h.get(src)
                out_recs.append((rec, geom))

    progress(85, "正在写出连接结果...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, t_wkt, t_gtype, out_schema, out_recs, spec["overwrite"], cancel
    )
    return {
        "outputPath": str(spec["outputPath"]),
        "outputType": "vector",
        "outputCount": cnt,
        "inputCount": len(t_recs),
        "matchedCount": matched,
    }


def _run_raster_pixels_to_vector(spec: dict[str, Any], as_polygons: bool, cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取栅格波段...")
    arr, nd, info = ra._read_band_array(spec["inputPath"], spec["band"])
    h, w = arr.shape
    gt = info["gt"]
    valid = ra._valid_mask(arr, nd) if spec["skipNoData"] else np.ones((h, w), dtype=bool)
    rows, cols = np.nonzero(valid)
    total = int(rows.size)
    if total == 0:
        raise ValueError("栅格中没有可转换的有效像元")
    if total > 500_000:
        raise ValueError(f"有效像元数过多（{total:,}），超过 500,000 上限，请先裁剪栅格")

    progress(45, f"正在构建 {total:,} 个{'面' if as_polygons else '点'}要素...")
    fn = spec["fieldName"]
    schema = [{"name": fn, "type": OFT_REAL, "width": 0, "precision": 0}]
    out_recs = []
    if as_polygons:
        for i in range(total):
            if (i & 2047) == 0:
                _check_cancel(cancel)
            r = int(rows[i]); c = int(cols[i])
            x0 = gt[0] + c * gt[1] + r * gt[2]
            y0 = gt[3] + c * gt[4] + r * gt[5]
            x1 = gt[0] + (c + 1) * gt[1] + r * gt[2]
            y1 = gt[3] + (c + 1) * gt[4] + r * gt[5]
            x2 = gt[0] + (c + 1) * gt[1] + (r + 1) * gt[2]
            y2 = gt[3] + (c + 1) * gt[4] + (r + 1) * gt[5]
            x3 = gt[0] + c * gt[1] + (r + 1) * gt[2]
            y3 = gt[3] + c * gt[4] + (r + 1) * gt[5]
            poly = Polygon([(x0, y0), (x1, y1), (x2, y2), (x3, y3), (x0, y0)])
            out_recs.append(({fn: float(arr[r, c])}, poly))
        out_wkb = WKB_POLYGON
    else:
        for i in range(total):
            if (i & 2047) == 0:
                _check_cancel(cancel)
            r = int(rows[i]); c = int(cols[i])
            cx = gt[0] + (c + 0.5) * gt[1] + (r + 0.5) * gt[2]
            cy = gt[3] + (c + 0.5) * gt[4] + (r + 0.5) * gt[5]
            out_recs.append(({fn: float(arr[r, c])}, Point(cx, cy)))
        out_wkb = WKB_POINT

    progress(80, "正在写出矢量结果...")
    cnt = _write_shapely_features(
        spec["outputPath"], spec["outputPath"].stem, info["wkt"], out_wkb, schema, out_recs, spec["overwrite"], cancel
    )
    return {"outputPath": str(spec["outputPath"]), "outputType": "vector", "outputCount": cnt}


def _run_drape(spec: dict[str, Any], cancel, progress) -> dict[str, Any]:
    progress(15, "正在读取矢量要素与高程栅格...")
    records, schema, gtype, srs_wkt, _ = _read_vector_shapely(spec["inputPath"], spec["inputLayer"], cancel)
    arr, nd, rinfo = ra._read_band_array(spec["rasterPath"], spec["band"])
    h, w = arr.shape
    gt = rinfo["gt"]
    det = gt[1] * gt[5] - gt[2] * gt[4]
    if abs(det) < 1e-18:
        raise ValueError("栅格仿射变换矩阵无效")
    valid_mask = ra._valid_mask(arr, nd)

    # Optional CRS transform from vector SRS -> raster SRS for sampling
    lib = ve._get_gdal()
    ct = None
    v_srs = _make_srs(lib, srs_wkt) if srs_wkt else None
    r_srs = _make_srs(lib, rinfo["wkt"]) if rinfo["wkt"] else None
    try:
        if v_srs and r_srs and not lib.OSRIsSame(v_srs, r_srs):
            ct = lib.OCTNewCoordinateTransformation(v_srs, r_srs)

        nodata_z = spec["noDataValue"]
        scale = spec["scale"]

        def sample_z(x: float, y: float) -> float:
            sx, sy = x, y
            if ct:
                cx = ctypes.c_double(x); cy = ctypes.c_double(y); cz = ctypes.c_double(0.0)
                if lib.OCTTransform(ct, 1, ctypes.byref(cx), ctypes.byref(cy), ctypes.byref(cz)):
                    sx, sy = cx.value, cy.value
            col = int(math.floor(((sx - gt[0]) * gt[5] - (sy - gt[3]) * gt[2]) / det))
            row = int(math.floor((-(sx - gt[0]) * gt[4] + (sy - gt[3]) * gt[1]) / det))
            if 0 <= row < h and 0 <= col < w and valid_mask[row, col]:
                return float(arr[row, col]) * scale
            return nodata_z

        def drape_geom(geom):
            zs: list[float] = []
            def _tx(x, y, z=None):
                zv = sample_z(x, y)
                zs.append(zv)
                return (x, y, zv)
            g3 = shp_transform(_tx, geom)
            mean_z = sum(zs) / len(zs) if zs else nodata_z
            return g3, mean_z

        z_field = spec["zField"]
        out_schema = list(schema)
        if z_field and all(c["name"].lower() != z_field.lower() for c in out_schema):
            out_schema.append({"name": z_field, "type": OFT_REAL, "width": 0, "precision": 0})

        progress(55, f"正在为 {len(records)} 个要素赋予高程 Z 值...")
        out_recs = []
        for idx, (attrs, geom) in enumerate(records):
            if (idx & 255) == 0:
                _check_cancel(cancel)
            rec = dict(attrs)
            if geom is None or geom.is_empty:
                if z_field:
                    rec[z_field] = nodata_z
                out_recs.append((rec, geom))
                continue
            g3, mean_z = drape_geom(geom)
            if z_field:
                rec[z_field] = float(mean_z)
            out_recs.append((rec, g3))

        base_gt = gtype & 0xFF
        z_map = {
            WKB_POINT: WKB_POINTZ, WKB_LINESTRING: WKB_LINESTRINGZ, WKB_POLYGON: WKB_POLYGONZ,
            WKB_MULTIPOINT: WKB_MULTIPOINTZ, WKB_MULTILINESTRING: WKB_MULTILINESTRINGZ, WKB_MULTIPOLYGON: WKB_MULTIPOLYGONZ,
        }
        out_wkb = z_map.get(base_gt, gtype)

        progress(85, "正在写出三维高程矢量图层...")
        cnt = _write_shapely_features(
            spec["outputPath"], spec["outputPath"].stem, srs_wkt, out_wkb, out_schema, out_recs, spec["overwrite"], cancel
        )
        return {"outputPath": str(spec["outputPath"]), "outputType": "vector", "outputCount": cnt, "inputCount": len(records)}
    finally:
        if ct:
            lib.OCTDestroyCoordinateTransformation(ct)
        if v_srs:
            lib.OSRDestroySpatialReference(v_srs)
        if r_srs:
            lib.OSRDestroySpatialReference(r_srs)


def run_task(
    spec: dict[str, Any],
    cancel: threading.Event | None = None,
    progress: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    cb = progress or (lambda pct, msg: None)
    _check_cancel(cancel)
    mode = spec["mode"]

    if mode == "kernel_density":
        res = _run_kernel_density(spec, cancel, cb)
    elif mode == "line_density":
        res = _run_line_density(spec, cancel, cb)
    elif mode == "nearest_distribution":
        res = _run_nearest_distribution(spec, cancel, cb)
    elif mode == "mean_center":
        res = _run_mean_center(spec, cancel, cb)
    elif mode == "minimum_bounding_geometry":
        res = _run_minimum_bounding_geometry(spec, cancel, cb)
    elif mode == "check_validity":
        res = _run_check_validity(spec, cancel, cb)
    elif mode == "fix_geometries":
        res = _run_fix_geometries(spec, cancel, cb)
    elif mode == "geometry_attributes":
        res = _run_geometry_attributes(spec, cancel, cb)
    elif mode == "reproject_layer":
        res = _run_reproject_layer(spec, cancel, cb)
    elif mode == "join_attributes":
        res = _run_join_attributes(spec, cancel, cb)
    elif mode == "raster_pixels_to_points":
        res = _run_raster_pixels_to_vector(spec, False, cancel, cb)
    elif mode == "raster_pixels_to_polygons":
        res = _run_raster_pixels_to_vector(spec, True, cancel, cb)
    elif mode == "drape":
        res = _run_drape(spec, cancel, cb)
    else:
        raise ValueError(f"未实现的分析类型：{mode}")

    res["mode"] = mode
    res["title"] = spec["title"]
    res["elapsedMs"] = int((time.perf_counter() - t0) * 1000)
    cb(100, f"{spec['title']}完成")
    return res
