"""Vector extraction analysis algorithms (Extraction Analysis / 提取分析).

Implements 5 vector extraction tools independently using GDAL 3.12 C-API (ctypes)
and Shapely 2.x (STRtree + GEOS):
1. extract_by_condition    (条件提取)
2. extract_by_location     (位置提取)
3. extract_by_extent       (范围提取)
4. extract_by_expression   (按表达式提取)
5. extract_within_distance (按距离提取)

Design invariants:
- Sources are always opened read-only and never mutated.
- Existing output files are never overwritten unless ``overwrite=True``.
- Expressions are parsed and evaluated via a safe recursive-descent AST evaluator
  (no ``eval``/``exec``).
- Cross-CRS spatial comparisons transform reference/extent geometries into the
  input layer's CRS using OSR/OCT with traditional GIS axis order (X/Y).
- Supports cancellation and progress callbacks for integration with task_runtime.
"""
from __future__ import annotations

import ctypes
import math
import os
from pathlib import Path
import re
import shutil
import tempfile
import threading
import time
from typing import Any

from shapely import wkb as shapely_wkb
from shapely.geometry import box as shapely_box, GeometryCollection
from shapely.strtree import STRtree

import spatial_selection

# ---------------------------------------------------------------------------
# Constants & Operator / Predicate Definitions
# ---------------------------------------------------------------------------

MODES = ("condition", "location", "extent", "expression", "distance")

MODE_TITLES = {
    "condition": "条件提取",
    "location": "位置提取",
    "extent": "范围提取",
    "expression": "按表达式提取",
    "distance": "按距离提取",
}

CONDITION_OPERATORS = {
    "0": "eq", "eq": "eq", "=": "eq", "==": "eq",
    "1": "ne", "ne": "ne", "!=": "ne", "<>": "ne", "≠": "ne",
    "2": "gt", "gt": "gt", ">": "gt",
    "3": "ge", "ge": "ge", ">=": "ge", "≥": "ge",
    "4": "lt", "lt": "lt", "<": "lt",
    "5": "le", "le": "le", "<=": "le", "≤": "le",
    "6": "starts_with", "starts_with": "starts_with", "startswith": "starts_with",
    "7": "contains", "contains": "contains",
    "8": "is_null", "is_null": "is_null",
    "9": "is_not_null", "is_not_null": "is_not_null",
    "10": "not_contains", "not_contains": "not_contains",
}

LOCATION_PREDICATES = {
    "0": "intersects", "intersects": "intersects",
    "1": "contains", "contains": "contains",
    "2": "disjoint", "disjoint": "disjoint",
    "3": "equals", "equals": "equals",
    "4": "touches", "touches": "touches",
    "5": "overlaps", "overlaps": "overlaps",
    "6": "within", "within": "within",
    "7": "crosses", "crosses": "crosses",
}

OUTPUT_DRIVERS = {
    ".gpkg": "GPKG",
    ".gdb": "OpenFileGDB",
    ".shp": "ESRI Shapefile",
    ".geojson": "GeoJSON",
    ".json": "GeoJSON",
    ".fgb": "FlatGeobuf",
    ".sqlite": "SQLite",
    ".kml": "LIBKML",
    ".gml": "GML",
    ".tab": "MapInfo File",
    ".dxf": "DXF",
    ".csv": "CSV",
    ".xlsx": "XLSX",
}

_MULTI_SIDECAR_EXTS = {
    ".shp": (".shp", ".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx", ".qix"),
    ".tab": (".tab", ".dat", ".id", ".map", ".ind"),
    ".gml": (".gml", ".xsd", ".gfs"),
}

_TEMP_OUTPUT_DIR = Path(__file__).resolve().parents[1] / "output" / "temp_extract"

# OGR Field Types (GDAL C-API)
OFT_INTEGER = 0
OFT_INTEGER_LIST = 1
OFT_REAL = 2
OFT_REAL_LIST = 3
OFT_STRING = 4
OFT_STRING_LIST = 5
OFT_BINARY = 8
OFT_DATE = 9
OFT_TIME = 10
OFT_DATETIME = 11
OFT_INTEGER64 = 12
OFT_INTEGER64_LIST = 13

OFT_TYPE_NAMES = {
    OFT_INTEGER: "Integer",
    OFT_INTEGER_LIST: "IntegerList",
    OFT_REAL: "Real",
    OFT_REAL_LIST: "RealList",
    OFT_STRING: "String",
    OFT_STRING_LIST: "StringList",
    OFT_BINARY: "Binary",
    OFT_DATE: "Date",
    OFT_TIME: "Time",
    OFT_DATETIME: "DateTime",
    OFT_INTEGER64: "Integer64",
    OFT_INTEGER64_LIST: "Integer64List",
}

# OGR Open flags
GDAL_OF_READONLY = 0x00
GDAL_OF_VECTOR = 0x04

# OGR Axis mapping strategy
OAMS_TRADITIONAL_GIS_ORDER = 0

# OGR Geometry Type constants
WKB_UNKNOWN = 0
WKB_POINT = 1
WKB_LINESTRING = 2
WKB_POLYGON = 3
WKB_MULTIPOINT = 4
WKB_MULTILINESTRING = 5
WKB_MULTIPOLYGON = 6
WKB_GEOMETRYCOLLECTION = 7
WKB_NONE = 100

_GDAL_EXT_BOUND = False
_GDAL_EXT_LOCK = threading.Lock()


class ExtractionCancelled(Exception):
    """Raised when an extraction task is cancelled by the user."""


# ---------------------------------------------------------------------------
# GDAL C-API Extended Bindings (Read + Write + Field Metadata)
# ---------------------------------------------------------------------------

def _get_gdal():
    global _GDAL_EXT_BOUND
    lib = spatial_selection._get_gdal()
    if lib is None:
        raise RuntimeError("本机空间引擎不可用，无法执行空间提取分析")
    if _GDAL_EXT_BOUND:
        return lib
    with _GDAL_EXT_LOCK:
        if _GDAL_EXT_BOUND:
            return lib
        c_void_p = ctypes.c_void_p
        c_char_p = ctypes.c_char_p
        c_int = ctypes.c_int
        c_double = ctypes.c_double
        c_longlong = ctypes.c_longlong

        # Dataset & Driver
        lib.GDALDatasetGetLayerCount.argtypes = [c_void_p]
        lib.GDALDatasetGetLayerCount.restype = c_int
        lib.GDALDatasetGetLayer.argtypes = [c_void_p, c_int]
        lib.GDALDatasetGetLayer.restype = c_void_p
        lib.GDALGetDriverByName.argtypes = [c_char_p]
        lib.GDALGetDriverByName.restype = c_void_p
        lib.GDALCreate.argtypes = [c_void_p, c_char_p, c_int, c_int, c_int, c_int, c_void_p]
        lib.GDALCreate.restype = c_void_p
        lib.GDALDatasetCreateLayer.argtypes = [c_void_p, c_char_p, c_void_p, c_int, c_void_p]
        lib.GDALDatasetCreateLayer.restype = c_void_p
        lib.GDALDatasetStartTransaction.argtypes = [c_void_p, c_int]
        lib.GDALDatasetStartTransaction.restype = c_int
        lib.GDALDatasetCommitTransaction.argtypes = [c_void_p]
        lib.GDALDatasetCommitTransaction.restype = c_int

        # Layer metadata & writing
        lib.OGR_L_GetName.argtypes = [c_void_p]
        lib.OGR_L_GetName.restype = c_char_p
        lib.OGR_L_GetGeomType.argtypes = [c_void_p]
        lib.OGR_L_GetGeomType.restype = c_int
        lib.OGR_L_GetLayerDefn.argtypes = [c_void_p]
        lib.OGR_L_GetLayerDefn.restype = c_void_p
        lib.OGR_L_CreateField.argtypes = [c_void_p, c_void_p, c_int]
        lib.OGR_L_CreateField.restype = c_int
        lib.OGR_L_CreateFeature.argtypes = [c_void_p, c_void_p]
        lib.OGR_L_CreateFeature.restype = c_int
        lib.OGR_L_GetExtent.argtypes = [c_void_p, ctypes.POINTER(c_double * 4), c_int]
        lib.OGR_L_GetExtent.restype = c_int
        if hasattr(lib, "OGR_L_SetIgnoredFields"):
            lib.OGR_L_SetIgnoredFields.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
            lib.OGR_L_SetIgnoredFields.restype = c_int

        # FeatureDefn & FieldDefn
        lib.OGR_FD_GetFieldCount.argtypes = [c_void_p]
        lib.OGR_FD_GetFieldCount.restype = c_int
        lib.OGR_FD_GetFieldDefn.argtypes = [c_void_p, c_int]
        lib.OGR_FD_GetFieldDefn.restype = c_void_p
        lib.OGR_Fld_GetNameRef.argtypes = [c_void_p]
        lib.OGR_Fld_GetNameRef.restype = c_char_p
        lib.OGR_Fld_GetType.argtypes = [c_void_p]
        lib.OGR_Fld_GetType.restype = c_int
        lib.OGR_Fld_GetWidth.argtypes = [c_void_p]
        lib.OGR_Fld_GetWidth.restype = c_int
        lib.OGR_Fld_GetPrecision.argtypes = [c_void_p]
        lib.OGR_Fld_GetPrecision.restype = c_int
        lib.OGR_Fld_Create.argtypes = [c_char_p, c_int]
        lib.OGR_Fld_Create.restype = c_void_p
        lib.OGR_Fld_SetWidth.argtypes = [c_void_p, c_int]
        lib.OGR_Fld_SetWidth.restype = None
        lib.OGR_Fld_SetPrecision.argtypes = [c_void_p, c_int]
        lib.OGR_Fld_SetPrecision.restype = None
        lib.OGR_Fld_Destroy.argtypes = [c_void_p]
        lib.OGR_Fld_Destroy.restype = None

        # Feature reading & writing
        lib.OGR_F_Create.argtypes = [c_void_p]
        lib.OGR_F_Create.restype = c_void_p
        lib.OGR_F_IsFieldSetAndNotNull.argtypes = [c_void_p, c_int]
        lib.OGR_F_IsFieldSetAndNotNull.restype = c_int
        lib.OGR_F_GetFieldAsInteger.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsInteger.restype = c_int
        lib.OGR_F_GetFieldAsInteger64.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsInteger64.restype = c_longlong
        lib.OGR_F_GetFieldAsDouble.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsDouble.restype = c_double
        lib.OGR_F_GetFieldAsString.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsString.restype = c_char_p
        lib.OGR_F_SetFieldInteger.argtypes = [c_void_p, c_int, c_int]
        lib.OGR_F_SetFieldInteger64.argtypes = [c_void_p, c_int, c_longlong]
        lib.OGR_F_SetFieldDouble.argtypes = [c_void_p, c_int, c_double]
        lib.OGR_F_SetFieldString.argtypes = [c_void_p, c_int, c_char_p]
        lib.OGR_F_SetFieldNull.argtypes = [c_void_p, c_int]
        lib.OGR_F_SetGeometryDirectly.argtypes = [c_void_p, c_void_p]
        lib.OGR_F_SetGeometryDirectly.restype = c_int

        # SpatialReference helpers
        lib.OSRIsGeographic.argtypes = [c_void_p]
        lib.OSRIsGeographic.restype = c_int
        lib.OSRSetFromUserInput.argtypes = [c_void_p, c_char_p]
        lib.OSRSetFromUserInput.restype = c_int
        lib.OSRExportToWkt.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
        lib.OSRExportToWkt.restype = c_int
        lib.VSIFree.argtypes = [c_void_p]
        lib.VSIFree.restype = None

        _GDAL_EXT_BOUND = True
        return lib


def _decode_cstr(raw: bytes | None) -> str:
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return raw.decode("gb18030", errors="replace")
        except Exception:
            return raw.decode("latin-1", errors="replace")


def _open_vector_layer(lib, path: str, layer_name: str | None = None):
    """Open a vector dataset read-only and resolve the requested layer."""
    ds = lib.GDALOpenEx(str(path).encode("utf-8"), GDAL_OF_VECTOR | GDAL_OF_READONLY, None, None, None)
    if not ds:
        raise ValueError(f"无法打开矢量数据源：{Path(path).name}")
    lyr = None
    if layer_name:
        lyr = lib.GDALDatasetGetLayerByName(ds, str(layer_name).encode("utf-8"))
    if not lyr:
        count = lib.GDALDatasetGetLayerCount(ds)
        if count <= 0:
            lib.GDALClose(ds)
            raise ValueError(f"数据源中未找到任何矢量图层：{Path(path).name}")
        lyr = lib.GDALDatasetGetLayer(ds, 0)
    if not lyr:
        lib.GDALClose(ds)
        raise ValueError(f"无法读取指定图层：{layer_name or Path(path).name}")
    return ds, lyr


def _read_layer_schema(lib, lyr) -> list[dict[str, Any]]:
    defn = lib.OGR_L_GetLayerDefn(lyr)
    count = lib.OGR_FD_GetFieldCount(defn)
    fields: list[dict[str, Any]] = []
    for i in range(count):
        fdef = lib.OGR_FD_GetFieldDefn(defn, i)
        name = _decode_cstr(lib.OGR_Fld_GetNameRef(fdef))
        ftype = int(lib.OGR_Fld_GetType(fdef))
        width = int(lib.OGR_Fld_GetWidth(fdef))
        precision = int(lib.OGR_Fld_GetPrecision(fdef))
        fields.append({
            "index": i,
            "name": name,
            "type": ftype,
            "typeName": OFT_TYPE_NAMES.get(ftype, "String"),
            "width": width,
            "precision": precision,
        })
    return fields


def _srs_info(lib, srs) -> dict[str, Any]:
    if not srs:
        return {"valid": False, "name": "未知坐标系", "isGeographic": False, "isProjected": False, "unit": "", "wkt": ""}
    name = _decode_cstr(lib.OSRGetName(srs)) or "未命名坐标系"
    is_geo = bool(lib.OSRIsGeographic(srs))
    is_proj = bool(lib.OSRIsProjected(srs))
    unit = "度" if is_geo else ""
    if is_proj:
        unit_ptr = ctypes.c_char_p()
        lib.OSRGetLinearUnits(srs, ctypes.byref(unit_ptr))
        raw_unit = _decode_cstr(unit_ptr.value) if unit_ptr.value else "metre"
        low = raw_unit.casefold()
        if low in ("metre", "meter", "m"):
            unit = "米"
        elif "kilometre" in low or "kilometer" in low:
            unit = "千米"
        elif "foot" in low or "feet" in low:
            unit = "英尺"
        else:
            unit = raw_unit
    wkt_ptr = ctypes.c_char_p()
    wkt = ""
    if lib.OSRExportToWkt(srs, ctypes.byref(wkt_ptr)) == 0 and wkt_ptr.value:
        wkt = _decode_cstr(wkt_ptr.value)
        lib.VSIFree(ctypes.cast(wkt_ptr, ctypes.c_void_p))
    return {
        "valid": True,
        "name": name,
        "isGeographic": is_geo,
        "isProjected": is_proj,
        "unit": unit,
        "wkt": wkt,
    }


def _build_transform(lib, src_srs, dst_srs):
    """Build an OGR coordinate transformation with traditional GIS axis order (X/Y)."""
    if not src_srs or not dst_srs:
        return None
    s_clone = lib.OSRClone(src_srs)
    d_clone = lib.OSRClone(dst_srs)
    try:
        lib.OSRSetAxisMappingStrategy(s_clone, OAMS_TRADITIONAL_GIS_ORDER)
        lib.OSRSetAxisMappingStrategy(d_clone, OAMS_TRADITIONAL_GIS_ORDER)
        if lib.OSRIsSame(s_clone, d_clone):
            return None
        ct = lib.OCTNewCoordinateTransformation(s_clone, d_clone)
        if not ct:
            raise ValueError("无法建立源图层与参考图层之间的坐标转换，请检查两者空间参考定义")
        return ct
    finally:
        if s_clone:
            lib.OSRDestroySpatialReference(s_clone)
        if d_clone:
            lib.OSRDestroySpatialReference(d_clone)


def _ogr_geom_to_shapely(lib, geom_ref, transform=None):
    if not geom_ref:
        return None
    target_geom = geom_ref
    cloned = None
    try:
        if transform:
            cloned = lib.OGR_G_Clone(geom_ref)
            if not cloned:
                return None
            if lib.OGR_G_Transform(cloned, transform) != 0:
                return None
            target_geom = cloned
        size = lib.OGR_G_WkbSize(target_geom)
        if size <= 0:
            return None
        buf = ctypes.create_string_buffer(size)
        rc = lib.OGR_G_ExportToWkb(target_geom, 1, buf)
        if rc != 0:
            return None
        return shapely_wkb.loads(buf.raw)
    except Exception:
        return None
    finally:
        if cloned:
            lib.OGR_G_DestroyGeometry(cloned)


def _shapely_to_ogr_geom(lib, geom):
    if geom is None or geom.is_empty:
        return None
    raw = shapely_wkb.dumps(geom)
    out = ctypes.c_void_p()
    rc = lib.OGR_G_CreateFromWkb(raw, None, ctypes.byref(out), len(raw))
    if rc != 0 or not out.value:
        return None
    return out.value


def _read_feature_attrs(lib, feat, schema: list[dict[str, Any]]) -> dict[str, Any]:
    attrs: dict[str, Any] = {}
    for col in schema:
        idx = col["index"]
        name = col["name"]
        if not lib.OGR_F_IsFieldSetAndNotNull(feat, idx):
            attrs[name] = None
            continue
        ftype = col["type"]
        if ftype == OFT_INTEGER:
            attrs[name] = int(lib.OGR_F_GetFieldAsInteger(feat, idx))
        elif ftype == OFT_INTEGER64:
            attrs[name] = int(lib.OGR_F_GetFieldAsInteger64(feat, idx))
        elif ftype == OFT_REAL:
            attrs[name] = float(lib.OGR_F_GetFieldAsDouble(feat, idx))
        else:
            attrs[name] = _decode_cstr(lib.OGR_F_GetFieldAsString(feat, idx))
    return attrs


def inspect_layer_meta(path: str, layer_name: str | None = None) -> dict[str, Any]:
    """Return fields, CRS info, feature count, geometry type, and native extent for a layer."""
    if not path or not isinstance(path, str):
        raise ValueError("图层路径不能为空")
    p = Path(path)
    if not p.exists():
        raise ValueError(f"找不到图层数据源：{p.name}")
    lib = _get_gdal()
    ds, lyr = _open_vector_layer(lib, str(p), layer_name)
    try:
        actual_name = _decode_cstr(lib.OGR_L_GetName(lyr))
        schema = _read_layer_schema(lib, lyr)
        srs = lib.OGR_L_GetSpatialRef(lyr)
        crs = _srs_info(lib, srs)
        count = int(lib.OGR_L_GetFeatureCount(lyr, 1))
        ext_arr = (ctypes.c_double * 4)()
        bbox = None
        if lib.OGR_L_GetExtent(lyr, ctypes.byref(ext_arr), 1) == 0:
            bbox = [float(ext_arr[0]), float(ext_arr[2]), float(ext_arr[1]), float(ext_arr[3])]
        return {
            "path": str(p),
            "layer": actual_name,
            "count": max(0, count),
            "geomType": int(lib.OGR_L_GetGeomType(lyr)),
            "crs": crs,
            "bbox": bbox,
            "fields": [{"name": f["name"], "type": f["typeName"]} for f in schema],
        }
    finally:
        lib.GDALClose(ds)


from collections import OrderedDict

_FIELD_VALUES_CACHE: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
_FIELD_VALUES_LOCK = threading.Lock()
_FIELD_VALUES_CACHE_MAX = 16


def _scan_unique_field_values(path: Path, layer_name: str | None, field_name: str,
                              max_scan: int = 500000, max_unique: int = 50000) -> dict[str, Any]:
    """Scan unique non-null values + counts for a single field, skipping geometry for speed."""
    st = path.stat()
    cache_key = (str(path.resolve()), st.st_mtime_ns, 0 if path.is_dir() else st.st_size,
                 layer_name or "", field_name, max_scan, max_unique)
    with _FIELD_VALUES_LOCK:
        cached = _FIELD_VALUES_CACHE.get(cache_key)
        if cached is not None:
            _FIELD_VALUES_CACHE.move_to_end(cache_key)
            return cached

    lib = _get_gdal()
    ds, lyr = _open_vector_layer(lib, str(path), layer_name)
    try:
        schema = _read_layer_schema(lib, lyr)
        col = next((c for c in schema if c["name"] == field_name), None)
        if col is None:
            raise ValueError(f"图层中不存在字段：{field_name}")
        idx = col["index"]
        ftype = col["type"]

        # Skip geometry and all unrelated fields for 10x-50x faster large-dataset scans
        if hasattr(lib, "OGR_L_SetIgnoredFields"):
            ignored = [b"OGR_GEOMETRY", b"OGR_STYLE"]
            for other in schema:
                if other["name"] != field_name:
                    ignored.append(other["name"].encode("utf-8"))
            arr_t = ctypes.c_char_p * (len(ignored) + 1)
            c_arr = arr_t(*ignored, None)
            lib.OGR_L_SetIgnoredFields(lyr, c_arr)

        counts: dict[str, int] = {}
        raw_vals: dict[str, Any] = {}
        scanned = 0
        truncated = False
        lib.OGR_L_ResetReading(lyr)
        while scanned < max_scan:
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            scanned += 1
            try:
                if not lib.OGR_F_IsFieldSetAndNotNull(feat, idx):
                    continue
                if ftype == OFT_INTEGER:
                    val = int(lib.OGR_F_GetFieldAsInteger(feat, idx))
                elif ftype == OFT_INTEGER64:
                    val = int(lib.OGR_F_GetFieldAsInteger64(feat, idx))
                elif ftype == OFT_REAL:
                    val = float(lib.OGR_F_GetFieldAsDouble(feat, idx))
                else:
                    val = _decode_cstr(lib.OGR_F_GetFieldAsString(feat, idx))
                if isinstance(val, str) and val == "":
                    continue
                key = str(val)
                prev = counts.get(key)
                if prev is not None:
                    counts[key] = prev + 1
                else:
                    if len(counts) >= max_unique:
                        truncated = True
                        continue
                    counts[key] = 1
                    raw_vals[key] = val
            finally:
                lib.OGR_F_Destroy(feat)

        if scanned >= max_scan:
            # Check if there is still another feature beyond max_scan
            extra = lib.OGR_L_GetNextFeature(lyr)
            if extra:
                lib.OGR_F_Destroy(extra)
                truncated = True

        is_numeric = ftype in (OFT_INTEGER, OFT_INTEGER64, OFT_REAL)
        if is_numeric:
            ordered_keys = sorted(counts.keys(), key=lambda k: (float(raw_vals[k]), k))
        else:
            ordered_keys = sorted(counts.keys())

        items = [(k, counts[k]) for k in ordered_keys]
        entry = {"items": items, "scanned": scanned, "truncated": truncated}
    finally:
        lib.GDALClose(ds)

    with _FIELD_VALUES_LOCK:
        _FIELD_VALUES_CACHE[cache_key] = entry
        _FIELD_VALUES_CACHE.move_to_end(cache_key)
        while len(_FIELD_VALUES_CACHE) > _FIELD_VALUES_CACHE_MAX:
            _FIELD_VALUES_CACHE.popitem(last=False)
    return entry


def sample_field_values(path: str, layer_name: str | None, field_name: str,
                        limit: int = 100, max_scan: int = 500000,
                        query: str = "", offset: int = 0, max_unique: int = 50000) -> dict[str, Any]:
    """Read unique non-null values + counts with server-side search, pagination, and LRU cache."""
    if not path or not isinstance(path, str):
        raise ValueError("图层路径不能为空")
    if not field_name or not isinstance(field_name, str):
        raise ValueError("字段名不能为空")
    p = Path(path)
    if not p.exists():
        raise ValueError(f"找不到图层数据源：{p.name}")

    limit = max(1, min(500, int(limit)))
    offset = max(0, int(offset))
    q = (query or "").strip().lower()

    entry = _scan_unique_field_values(p, layer_name, field_name, max_scan=max_scan, max_unique=max_unique)
    all_items: list[tuple[str, int]] = entry["items"]
    if q:
        filtered = [it for it in all_items if q in it[0].lower()]
    else:
        filtered = all_items

    page = filtered[offset:offset + limit]
    return {
        "field": field_name,
        "items": [{"value": v, "count": c} for v, c in page],
        "values": [v for v, _ in page],
        "totalUnique": len(all_items),
        "matchedUnique": len(filtered),
        "offset": offset,
        "limit": limit,
        "hasMore": (offset + len(page)) < len(filtered),
        "scanned": entry["scanned"],
        "truncated": entry["truncated"],
    }


# ---------------------------------------------------------------------------
# Safe Recursive-Descent Expression Parser & Evaluator (No eval / exec)
# ---------------------------------------------------------------------------

_TOKEN_RE = re.compile(
    r"""
    \s*(?:
        (?P<NUMBER>(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)
      | (?P<DQUOTE>"(?:""|[^"])*")
      | (?P<SQUOTE>'(?:''|[^'])*')
      | (?P<OP><=|>=|!=|<>|\|\||[=<>+\-*/%(),])
      | (?P<VAR>\$[A-Za-z_][A-Za-z0-9_]*)
      | (?P<IDENT>[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*)
    )
    """,
    re.VERBOSE,
)

_KEYWORDS = {
    "AND", "OR", "NOT", "IS", "NULL", "TRUE", "FALSE", "IN", "LIKE", "ILIKE",
}


class ExpressionError(ValueError):
    """Syntax or semantic error in a user-supplied filter expression."""


def _tokenize_expression(expr: str) -> list[tuple[str, str]]:
    if not isinstance(expr, str) or not expr.strip():
        raise ExpressionError("表达式不能为空")
    if len(expr) > 4000:
        raise ExpressionError("表达式长度不能超过 4000 个字符")
    tokens: list[tuple[str, str]] = []
    pos = 0
    n = len(expr)
    while pos < n:
        if expr[pos].isspace():
            pos += 1
            continue
        m = _TOKEN_RE.match(expr, pos)
        if not m:
            snippet = expr[pos:pos + 16]
            raise ExpressionError(f"表达式存在无法识别的语法：{snippet}")
        pos = m.end()
        kind = m.lastgroup
        val = m.group(kind)
        if kind == "IDENT":
            up = val.upper()
            if up in _KEYWORDS:
                tokens.append((up, up))
            else:
                tokens.append(("IDENT", val))
        elif kind == "DQUOTE":
            tokens.append(("FIELD", val[1:-1].replace('""', '"')))
        elif kind == "SQUOTE":
            tokens.append(("STRING", val[1:-1].replace("''", "'")))
        elif kind == "NUMBER":
            tokens.append(("NUMBER", val))
        elif kind == "VAR":
            tokens.append(("VAR", val.lower()))
        else:
            tokens.append((val, val))
    tokens.append(("EOF", ""))
    return tokens


class _ExprParser:
    def __init__(self, tokens: list[tuple[str, str]]):
        self.tokens = tokens
        self.pos = 0
        self.referenced_fields: list[str] = []

    def peek(self, offset: int = 0) -> tuple[str, str]:
        idx = self.pos + offset
        return self.tokens[idx] if idx < len(self.tokens) else ("EOF", "")

    def advance(self) -> tuple[str, str]:
        tok = self.tokens[self.pos]
        self.pos += 1
        return tok

    def expect(self, kind: str) -> tuple[str, str]:
        tok = self.peek()
        if tok[0] != kind:
            raise ExpressionError(f"期望 '{kind}'，但遇到 '{tok[1] or '表达式结尾'}'")
        return self.advance()

    def parse(self):
        node = self._parse_or()
        if self.peek()[0] != "EOF":
            raise ExpressionError(f"表达式末尾存在多余内容：'{self.peek()[1]}'")
        return node

    def _parse_or(self):
        node = self._parse_and()
        while self.peek()[0] == "OR":
            self.advance()
            node = ("or", node, self._parse_and())
        return node

    def _parse_and(self):
        node = self._parse_not()
        while self.peek()[0] == "AND":
            self.advance()
            node = ("and", node, self._parse_not())
        return node

    def _parse_not(self):
        if self.peek()[0] == "NOT":
            self.advance()
            return ("not", self._parse_not())
        return self._parse_comparison()

    def _parse_comparison(self):
        left = self._parse_additive()
        tok = self.peek()[0]
        if tok == "IS":
            self.advance()
            negated = False
            if self.peek()[0] == "NOT":
                self.advance()
                negated = True
            self.expect("NULL")
            return ("is_not_null" if negated else "is_null", left)
        if tok == "NOT" and self.peek(1)[0] in ("IN", "LIKE", "ILIKE"):
            self.advance()
            op = self.advance()[0]
            if op == "IN":
                items = self._parse_in_list()
                return ("not_in", left, items)
            right = self._parse_additive()
            return ("not_ilike" if op == "ILIKE" else "not_like", left, right)
        if tok == "IN":
            self.advance()
            items = self._parse_in_list()
            return ("in", left, items)
        if tok in ("LIKE", "ILIKE"):
            self.advance()
            right = self._parse_additive()
            return (tok.lower(), left, right)
        if tok in ("=", "!=", "<>", "<", "<=", ">", ">="):
            self.advance()
            right = self._parse_additive()
            op_map = {"=": "eq", "!=": "ne", "<>": "ne", "<": "lt", "<=": "le", ">": "gt", ">=": "ge"}
            return ("cmp", op_map[tok], left, right)
        return left

    def _parse_in_list(self):
        self.expect("(")
        items = []
        if self.peek()[0] != ")":
            items.append(self._parse_additive())
            while self.peek()[0] == ",":
                self.advance()
                items.append(self._parse_additive())
        self.expect(")")
        return items

    def _parse_additive(self):
        node = self._parse_multiplicative()
        while self.peek()[0] in ("+", "-", "||"):
            op = self.advance()[0]
            node = ("binop", op, node, self._parse_multiplicative())
        return node

    def _parse_multiplicative(self):
        node = self._parse_unary()
        while self.peek()[0] in ("*", "/", "%"):
            op = self.advance()[0]
            node = ("binop", op, node, self._parse_unary())
        return node

    def _parse_unary(self):
        if self.peek()[0] in ("+", "-"):
            op = self.advance()[0]
            return ("unary", op, self._parse_unary())
        return self._parse_primary()

    def _parse_primary(self):
        kind, val = self.peek()
        if kind == "(":
            self.advance()
            node = self._parse_or()
            self.expect(")")
            return node
        if kind == "NUMBER":
            self.advance()
            return ("lit", float(val) if ("." in val or "e" in val.lower()) else int(val))
        if kind == "STRING":
            self.advance()
            return ("lit", val)
        if kind == "TRUE":
            self.advance()
            return ("lit", True)
        if kind == "FALSE":
            self.advance()
            return ("lit", False)
        if kind == "NULL":
            self.advance()
            return ("lit", None)
        if kind == "FIELD":
            self.advance()
            self.referenced_fields.append(val)
            return ("field", val)
        if kind == "VAR":
            self.advance()
            return ("var", val)
        if kind == "IDENT":
            self.advance()
            if self.peek()[0] == "(":
                self.advance()
                args = []
                if self.peek()[0] != ")":
                    args.append(self._parse_or())
                    while self.peek()[0] == ",":
                        self.advance()
                        args.append(self._parse_or())
                self.expect(")")
                return ("call", val.lower(), args)
            self.referenced_fields.append(val)
            return ("field", val)
        raise ExpressionError(f"表达式此处缺少有效值或字段，遇到 '{val or '结尾'}'")


def _like_match(text: Any, pattern: Any, case_insensitive: bool) -> bool:
    if text is None or pattern is None:
        return False
    s = str(text)
    p = str(pattern)
    regex = "^" + "".join(
        ".*" if ch == "%" else ("." if ch == "_" else re.escape(ch))
        for ch in p
    ) + "$"
    flags = re.DOTALL | (re.IGNORECASE if case_insensitive else 0)
    return re.match(regex, s, flags) is not None


def _to_number(v: Any) -> float | None:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(float(v)) else None
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return None
        try:
            f = float(s)
            return f if math.isfinite(f) else None
        except ValueError:
            return None
    return None


def _compare_values(op: str, left: Any, right: Any) -> bool:
    if op == "is_null":
        return left is None or (isinstance(left, str) and left == "")
    if op == "is_not_null":
        return not (left is None or (isinstance(left, str) and left == ""))
    if left is None or right is None:
        return False
    if op == "starts_with":
        return str(left).startswith(str(right))
    if op == "contains":
        return str(right) in str(left)
    if op == "not_contains":
        return str(right) not in str(left)
    ln = _to_number(left)
    rn = _to_number(right)
    if ln is not None and rn is not None:
        a, b = ln, rn
    else:
        a, b = str(left), str(right)
    if op == "eq":
        return a == b
    if op == "ne":
        return a != b
    if op == "gt":
        return a > b
    if op == "ge":
        return a >= b
    if op == "lt":
        return a < b
    if op == "le":
        return a <= b
    raise ExpressionError(f"不支持的比较运算符：{op}")


_SAFE_FUNCS = {
    "length", "upper", "lower", "trim", "substr", "left", "right", "replace",
    "concat", "abs", "round", "floor", "ceil", "sqrt", "coalesce",
    "to_int", "to_real", "to_string", "if",
}


def _eval_func(name: str, args: list[Any]) -> Any:
    if name not in _SAFE_FUNCS:
        raise ExpressionError(f"不支持的函数：{name}")
    if name == "length":
        return None if not args or args[0] is None else len(str(args[0]))
    if name == "upper":
        return None if not args or args[0] is None else str(args[0]).upper()
    if name == "lower":
        return None if not args or args[0] is None else str(args[0]).lower()
    if name == "trim":
        return None if not args or args[0] is None else str(args[0]).strip()
    if name == "substr":
        if len(args) < 2 or args[0] is None:
            return None
        s = str(args[0])
        start = max(1, int(_to_number(args[1]) or 1)) - 1
        if len(args) >= 3 and args[2] is not None:
            length = max(0, int(_to_number(args[2]) or 0))
            return s[start:start + length]
        return s[start:]
    if name == "left":
        if len(args) < 2 or args[0] is None:
            return None
        return str(args[0])[:max(0, int(_to_number(args[1]) or 0))]
    if name == "right":
        if len(args) < 2 or args[0] is None:
            return None
        n = max(0, int(_to_number(args[1]) or 0))
        return "" if n == 0 else str(args[0])[-n:]
    if name == "replace":
        if len(args) < 3 or args[0] is None:
            return None
        return str(args[0]).replace(str(args[1] or ""), str(args[2] or ""))
    if name == "concat":
        return "".join("" if a is None else str(a) for a in args)
    if name == "abs":
        n = _to_number(args[0]) if args else None
        return None if n is None else abs(n)
    if name == "round":
        n = _to_number(args[0]) if args else None
        if n is None:
            return None
        digits = int(_to_number(args[1]) or 0) if len(args) >= 2 else 0
        return round(n, digits)
    if name == "floor":
        n = _to_number(args[0]) if args else None
        return None if n is None else math.floor(n)
    if name == "ceil":
        n = _to_number(args[0]) if args else None
        return None if n is None else math.ceil(n)
    if name == "sqrt":
        n = _to_number(args[0]) if args else None
        return None if (n is None or n < 0) else math.sqrt(n)
    if name == "coalesce":
        for a in args:
            if a is not None:
                return a
        return None
    if name == "to_int":
        n = _to_number(args[0]) if args else None
        return None if n is None else int(n)
    if name == "to_real":
        return _to_number(args[0]) if args else None
    if name == "to_string":
        return None if not args or args[0] is None else str(args[0])
    if name == "if":
        if len(args) < 3:
            raise ExpressionError("if() 函数需要 3 个参数：if(条件, 真值, 假值)")
        return args[1] if bool(args[0]) else args[2]
    return None


def _eval_node(node, attrs: dict[str, Any], fid: int, geom) -> Any:
    kind = node[0]
    if kind == "lit":
        return node[1]
    if kind == "field":
        return attrs.get(node[1])
    if kind == "var":
        v = node[1]
        if v == "$id":
            return fid
        if v == "$area":
            return float(geom.area) if geom is not None and not geom.is_empty else 0.0
        if v == "$length":
            return float(geom.length) if geom is not None and not geom.is_empty else 0.0
        if v == "$x":
            return float(geom.centroid.x) if geom is not None and not geom.is_empty else None
        if v == "$y":
            return float(geom.centroid.y) if geom is not None and not geom.is_empty else None
        raise ExpressionError(f"不支持内置变量：{v}")
    if kind == "unary":
        val = _to_number(_eval_node(node[2], attrs, fid, geom))
        if val is None:
            return None
        return -val if node[1] == "-" else val
    if kind == "binop":
        op = node[1]
        lv = _eval_node(node[2], attrs, fid, geom)
        rv = _eval_node(node[3], attrs, fid, geom)
        if op == "||":
            return ("" if lv is None else str(lv)) + ("" if rv is None else str(rv))
        ln = _to_number(lv)
        rn = _to_number(rv)
        if ln is None or rn is None:
            if op == "+" and isinstance(lv, str) and isinstance(rv, str):
                return lv + rv
            return None
        if op == "+":
            return ln + rn
        if op == "-":
            return ln - rn
        if op == "*":
            return ln * rn
        if op == "/":
            return None if rn == 0 else ln / rn
        if op == "%":
            return None if rn == 0 else ln % rn
        return None
    if kind == "not":
        return not bool(_eval_node(node[1], attrs, fid, geom))
    if kind == "and":
        return bool(_eval_node(node[1], attrs, fid, geom)) and bool(_eval_node(node[2], attrs, fid, geom))
    if kind == "or":
        return bool(_eval_node(node[1], attrs, fid, geom)) or bool(_eval_node(node[2], attrs, fid, geom))
    if kind == "is_null":
        v = _eval_node(node[1], attrs, fid, geom)
        return v is None or (isinstance(v, str) and v == "")
    if kind == "is_not_null":
        v = _eval_node(node[1], attrs, fid, geom)
        return not (v is None or (isinstance(v, str) and v == ""))
    if kind == "cmp":
        lv = _eval_node(node[2], attrs, fid, geom)
        rv = _eval_node(node[3], attrs, fid, geom)
        return _compare_values(node[1], lv, rv)
    if kind in ("like", "ilike", "not_like", "not_ilike"):
        lv = _eval_node(node[1], attrs, fid, geom)
        rv = _eval_node(node[2], attrs, fid, geom)
        matched = _like_match(lv, rv, case_insensitive=("ilike" in kind))
        return (not matched) if kind.startswith("not_") else matched
    if kind in ("in", "not_in"):
        lv = _eval_node(node[1], attrs, fid, geom)
        matched = any(_compare_values("eq", lv, _eval_node(item, attrs, fid, geom)) for item in node[2])
        return (not matched) if kind == "not_in" else matched
    if kind == "call":
        args = [_eval_node(a, attrs, fid, geom) for a in node[2]]
        return _eval_func(node[1], args)
    raise ExpressionError(f"未知表达式节点：{kind}")


def compile_expression(expr: str, available_fields: list[str] | None = None):
    """Parse and validate an expression, returning (ast, referenced_fields)."""
    tokens = _tokenize_expression(expr)
    parser = _ExprParser(tokens)
    ast = parser.parse()
    if available_fields is not None:
        field_set = set(available_fields)
        missing = [f for f in parser.referenced_fields if f not in field_set]
        if missing:
            raise ExpressionError(f"表达式引用了不存在的字段：{', '.join(dict.fromkeys(missing))}")
    def _check_calls(node):
        if not isinstance(node, tuple):
            return
        if node[0] == "call":
            if node[1] not in _SAFE_FUNCS:
                raise ExpressionError(f"不支持的函数：{node[1]}")
            for arg in node[2]:
                _check_calls(arg)
        elif node[0] == "var":
            if node[1] not in ("$id", "$area", "$length", "$x", "$y"):
                raise ExpressionError(f"不支持的内置变量：{node[1]}")
        else:
            for item in node[1:]:
                if isinstance(item, list):
                    for sub in item:
                        _check_calls(sub)
                elif isinstance(item, tuple):
                    _check_calls(item)
    _check_calls(ast)
    return ast, list(dict.fromkeys(parser.referenced_fields))


def validate_expression(expr: str, available_fields: list[str] | None = None) -> dict[str, Any]:
    """Validate expression syntax and field references without executing."""
    try:
        _, fields = compile_expression(expr, available_fields)
        return {"valid": True, "fields": fields, "error": ""}
    except ExpressionError as ex:
        return {"valid": False, "fields": [], "error": str(ex)}


# ---------------------------------------------------------------------------
# Output Writer (Atomic, Preserves CRS & Full Schema)
# ---------------------------------------------------------------------------

def _promote_multi_geom_type(gtype: int) -> int:
    base = gtype & 0xFF
    if base == WKB_POINT:
        return WKB_MULTIPOINT
    if base == WKB_LINESTRING:
        return WKB_MULTILINESTRING
    if base == WKB_POLYGON:
        return WKB_MULTIPOLYGON
    return gtype


def _is_path_inside(child: Path, parent: Path) -> bool:
    try:
        c = os.path.normcase(os.path.abspath(str(child)))
        p = os.path.normcase(os.path.abspath(str(parent)))
        return c == p or c.startswith(p + os.sep)
    except Exception:
        return False


def _validate_output_path(out_path: str, source_paths: list[Path], overwrite: bool, label: str = "输出文件") -> Path:
    if not isinstance(out_path, str) or not out_path.strip():
        raise ValueError(f"请指定{label}路径")
    p = Path(out_path.strip())
    if not p.is_absolute():
        raise ValueError(f"{label}路径必须是绝对路径")
    ext = p.suffix.lower()
    if ext not in OUTPUT_DRIVERS:
        supported = "、".join(sorted(OUTPUT_DRIVERS.keys()))
        raise ValueError(f"{label}格式不支持（{ext or '无扩展名'}），目前支持：{supported}")
    for src in source_paths:
        if _is_path_inside(p, src) or _is_path_inside(src, p):
            raise ValueError(f"{label}不能覆盖或写入源数据内部")
    if p.exists() and not overwrite:
        raise FileExistsError(f"{label}已存在：{p.name}（为防止覆盖已有数据，请更换文件名或勾选允许覆盖）")
    if not p.parent.exists():
        raise ValueError(f"{label}所在目录不存在：{p.parent}")
    return p


class _VectorWriter:
    """Writes extracted features via GDAL C-API (or UTF-8-BOM CSV) preserving CRS and schema.

    Supports: .gpkg, .gdb (OpenFileGDB), .shp, .geojson/.json, .fgb, .sqlite,
    .kml (auto-WGS84), .gml, .tab, .dxf (geometry-only CAD), .csv (UTF-8-BOM + WKT), .xlsx.
    """

    def __init__(self, lib, target: Path, layer_name: str, srs, geom_type: int,
                 schema: list[dict[str, Any]], overwrite: bool = False):
        import csv as _csv
        self.lib = lib
        self.target = target
        self.ext = target.suffix.lower()
        self.driver_name = OUTPUT_DRIVERS[self.ext]
        self.overwrite = overwrite
        self.schema = schema
        self.geom_type = int(geom_type) & 0xFF
        self.count = 0
        self.ds = None
        self.lyr = None
        self.defn = None
        self._in_tx = False
        self._kml_ct = None
        self._csv_file = None
        self._csv_writer = None
        self._tmp_dir = Path(tempfile.mkdtemp(prefix="zg_extract_", dir=str(target.parent)))
        self._tmp_path = self._tmp_dir / target.name

        if self.ext == ".csv":
            self._csv_file = open(self._tmp_path, "w", encoding="utf-8-sig", newline="")
            self._csv_writer = _csv.writer(self._csv_file)
            self._csv_writer.writerow([col["name"] for col in schema] + ["geom_wkt"])
            return

        driver = lib.GDALGetDriverByName(self.driver_name.encode("utf-8"))
        if not driver and self.ext == ".kml":
            self.driver_name = "KML"
            driver = lib.GDALGetDriverByName(b"KML")
        if not driver:
            self.abort()
            raise RuntimeError(f"当前空间引擎缺少写出驱动：{self.driver_name}")
        self.ds = lib.GDALCreate(driver, str(self._tmp_path).encode("utf-8"), 0, 0, 0, 0, None)
        if not self.ds:
            self.abort()
            raise RuntimeError(f"无法创建输出文件：{target.name}")

        # KML requires WGS84 (EPSG:4326)
        out_srs = None
        if self.ext == ".kml":
            out_srs = lib.OSRNewSpatialReference(None)
            lib.OSRImportFromEPSG(out_srs, 4326)
            lib.OSRSetAxisMappingStrategy(out_srs, OAMS_TRADITIONAL_GIS_ORDER)
            if srs:
                self._kml_ct = _build_transform(lib, srs, out_srs)
        elif srs:
            out_srs = lib.OSRClone(srs)

        try:
            safe_layer = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", layer_name or target.stem).strip("_") or "extracted"
            if self.ext == ".gdb" and safe_layer and safe_layer[0].isdigit():
                safe_layer = "L_" + safe_layer
            create_gtype = WKB_NONE if self.ext == ".xlsx" else int(geom_type)
            self.lyr = lib.GDALDatasetCreateLayer(
                self.ds, safe_layer.encode("utf-8"), out_srs, create_gtype, None
            )
        finally:
            if out_srs:
                lib.OSRDestroySpatialReference(out_srs)
        if not self.lyr:
            self.abort()
            raise RuntimeError(f"无法创建输出图层：{target.name}")

        self._field_map: list[tuple[int, dict[str, Any]]] = []
        if self.ext != ".dxf":
            for col in schema:
                ftype = col["type"]
                if ftype in (OFT_INTEGER_LIST, OFT_REAL_LIST, OFT_STRING_LIST, OFT_BINARY, OFT_INTEGER64_LIST):
                    ftype = OFT_STRING
                fdef = lib.OGR_Fld_Create(col["name"].encode("utf-8"), ftype)
                if col["width"] > 0 and ftype in (OFT_STRING, OFT_INTEGER, OFT_REAL):
                    lib.OGR_Fld_SetWidth(fdef, col["width"])
                if col["precision"] > 0 and ftype == OFT_REAL:
                    lib.OGR_Fld_SetPrecision(fdef, col["precision"])
                rc = lib.OGR_L_CreateField(self.lyr, fdef, 1)
                lib.OGR_Fld_Destroy(fdef)
                if rc == 0:
                    out_idx = lib.OGR_FD_GetFieldCount(lib.OGR_L_GetLayerDefn(self.lyr)) - 1
                    self._field_map.append((out_idx, col))

        self.defn = lib.OGR_L_GetLayerDefn(self.lyr)
        if self.ext in (".gpkg", ".sqlite"):
            self._in_tx = (lib.GDALDatasetStartTransaction(self.ds, 0) == 0)

    def write(self, attrs: dict[str, Any], geom) -> None:
        if self.ext == ".csv":
            row = ["" if attrs.get(col["name"]) is None else attrs.get(col["name"]) for col in self.schema]
            row.append("" if (geom is None or geom.is_empty) else geom.wkt)
            self._csv_writer.writerow(row)
            self.count += 1
            return

        lib = self.lib
        feat = lib.OGR_F_Create(self.defn)
        try:
            for out_idx, col in self._field_map:
                val = attrs.get(col["name"])
                if val is None:
                    lib.OGR_F_SetFieldNull(feat, out_idx)
                    continue
                ftype = col["type"]
                if ftype == OFT_INTEGER:
                    lib.OGR_F_SetFieldInteger(feat, out_idx, int(val))
                elif ftype == OFT_INTEGER64:
                    lib.OGR_F_SetFieldInteger64(feat, out_idx, int(val))
                elif ftype == OFT_REAL:
                    lib.OGR_F_SetFieldDouble(feat, out_idx, float(val))
                else:
                    lib.OGR_F_SetFieldString(feat, out_idx, str(val).encode("utf-8"))
            if self.ext != ".xlsx" and geom is not None and not geom.is_empty:
                g_out = geom
                if self.geom_type == WKB_MULTIPOLYGON and g_out.geom_type == "Polygon":
                    from shapely.geometry import MultiPolygon
                    g_out = MultiPolygon([g_out])
                elif self.geom_type == WKB_MULTILINESTRING and g_out.geom_type == "LineString":
                    from shapely.geometry import MultiLineString
                    g_out = MultiLineString([g_out])
                elif self.geom_type == WKB_MULTIPOINT and g_out.geom_type == "Point":
                    from shapely.geometry import MultiPoint
                    g_out = MultiPoint([g_out])
                ogr_g = _shapely_to_ogr_geom(lib, g_out)
                if ogr_g:
                    if self._kml_ct:
                        lib.OGR_G_Transform(ogr_g, self._kml_ct)
                    lib.OGR_F_SetGeometryDirectly(feat, ogr_g)
            if lib.OGR_L_CreateFeature(self.lyr, feat) == 0:
                self.count += 1
        finally:
            lib.OGR_F_Destroy(feat)

    def commit(self) -> Path:
        if self._csv_file is not None:
            self._csv_file.close()
            self._csv_file = None
        if self._kml_ct:
            self.lib.OCTDestroyCoordinateTransformation(self._kml_ct)
            self._kml_ct = None
        if self.ds:
            if self._in_tx:
                self.lib.GDALDatasetCommitTransaction(self.ds)
                self._in_tx = False
            self.lib.GDALClose(self.ds)
            self.ds = None
        try:
            if self.ext in _MULTI_SIDECAR_EXTS:
                stem = self.target.stem
                if self.overwrite:
                    for side_ext in _MULTI_SIDECAR_EXTS[self.ext]:
                        old = self.target.with_suffix(side_ext)
                        if old.exists():
                            old.unlink()
                for f in self._tmp_dir.iterdir():
                    dest = self.target.parent / (stem + f.suffix)
                    shutil.move(str(f), str(dest))
            elif self.ext == ".gdb":
                if self.target.exists() and self.overwrite:
                    if self.target.is_dir():
                        shutil.rmtree(self.target)
                    else:
                        self.target.unlink()
                shutil.move(str(self._tmp_path), str(self.target))
            else:
                if self.target.exists() and self.overwrite:
                    self.target.unlink()
                shutil.move(str(self._tmp_path), str(self.target))
        finally:
            shutil.rmtree(self._tmp_dir, ignore_errors=True)
        return self.target

    def abort(self) -> None:
        if self._csv_file is not None:
            try:
                self._csv_file.close()
            except Exception:
                pass
            self._csv_file = None
        if self._kml_ct:
            try:
                self.lib.OCTDestroyCoordinateTransformation(self._kml_ct)
            except Exception:
                pass
            self._kml_ct = None
        if self.ds:
            try:
                self.lib.GDALClose(self.ds)
            except Exception:
                pass
            self.ds = None
        shutil.rmtree(self._tmp_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# Task Parameter Validation & Execution
# ---------------------------------------------------------------------------

def _parse_selected_fids(raw) -> set[int] | None:
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise ValueError("已选要素列表格式无效")
    out: set[int] = set()
    for item in raw:
        try:
            out.add(int(item))
        except (TypeError, ValueError):
            continue
    return out


def validate_task(params: dict[str, Any]) -> dict[str, Any]:
    """Validate extraction task parameters upfront before queuing."""
    if not isinstance(params, dict):
        raise ValueError("提取分析参数必须是 JSON 对象")

    mode = str(params.get("mode") or "").strip().lower()
    if mode not in MODES:
        raise ValueError(f"不支持的提取分析模式：{mode}")

    input_path_raw = params.get("inputPath")
    if not isinstance(input_path_raw, str) or not input_path_raw.strip():
        raise ValueError("请选择输入图层")
    input_path = Path(input_path_raw.strip())
    if not input_path.exists():
        raise ValueError(f"输入图层源文件不存在：{input_path.name}")
    input_layer = str(params.get("inputLayer") or "").strip() or None

    selected_only = bool(params.get("selectedOnly"))
    selected_fids = _parse_selected_fids(params.get("selectedFids")) if selected_only else None
    if selected_only and not selected_fids:
        raise ValueError("已勾选“仅提取已选要素”，但输入图层当前没有选中的要素")

    overwrite = bool(params.get("overwrite"))
    sources = [input_path]

    ref_path = None
    ref_layer = None
    ref_selected_only = False
    ref_selected_fids = None

    if mode in ("location", "distance"):
        ref_raw = params.get("referencePath")
        if not isinstance(ref_raw, str) or not ref_raw.strip():
            raise ValueError("请选择参考图层")
        ref_path = Path(ref_raw.strip())
        if not ref_path.exists():
            raise ValueError(f"参考图层源文件不存在：{ref_path.name}")
        ref_layer = str(params.get("referenceLayer") or "").strip() or None
        ref_selected_only = bool(params.get("referenceSelectedOnly"))
        ref_selected_fids = _parse_selected_fids(params.get("referenceSelectedFids")) if ref_selected_only else None
        if ref_selected_only and not ref_selected_fids:
            raise ValueError("已勾选“仅使用参考图层已选要素”，但参考图层当前没有选中的要素")
        sources.append(ref_path)

    output_mode = str(params.get("outputMode") or "file").strip().lower()
    if output_mode == "temp":
        _TEMP_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        safe_stem = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", input_layer or input_path.stem).strip("_") or "extract"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        output_path = _TEMP_OUTPUT_DIR / f"{safe_stem}_{mode}_{stamp}.gpkg"
        overwrite = True
    else:
        output_path = _validate_output_path(params.get("outputPath") or "", sources, overwrite, "输出文件")
    fail_output_path = None
    if mode in ("condition", "expression") and str(params.get("failOutputPath") or "").strip():
        fail_output_path = _validate_output_path(
            params.get("failOutputPath"), sources, overwrite, "不符合条件输出文件"
        )
        if os.path.normcase(str(fail_output_path)) == os.path.normcase(str(output_path)):
            raise ValueError("符合与不符合条件的输出文件路径不能相同")

    spec: dict[str, Any] = {
        "mode": mode,
        "title": MODE_TITLES[mode],
        "inputPath": input_path,
        "inputLayer": input_layer,
        "selectedOnly": selected_only,
        "selectedFids": selected_fids,
        "outputPath": output_path,
        "failOutputPath": fail_output_path,
        "overwrite": overwrite,
        "referencePath": ref_path,
        "referenceLayer": ref_layer,
        "referenceSelectedOnly": ref_selected_only,
        "referenceSelectedFids": ref_selected_fids,
        "documentId": str(params.get("documentId") or "map")[:128],
    }

    if mode == "condition":
        field = str(params.get("field") or "").strip()
        if not field:
            raise ValueError("请选择属性字段")
        op_raw = str(params.get("operator") if params.get("operator") is not None else "0").strip().lower()
        op = CONDITION_OPERATORS.get(op_raw)
        if not op:
            raise ValueError(f"不支持的条件运算符：{op_raw}")
        val = params.get("value")
        if op not in ("is_null", "is_not_null") and (val is None or str(val) == ""):
            raise ValueError("请输入用于比较的条件值")
        spec["field"] = field
        spec["operator"] = op
        spec["value"] = val

    elif mode == "location":
        raw_preds = params.get("predicates")
        if raw_preds is None:
            raw_preds = ["intersects"]
        if not isinstance(raw_preds, list) or not raw_preds:
            raise ValueError("请至少选择一种空间关系谓词")
        preds: list[str] = []
        for item in raw_preds:
            key = LOCATION_PREDICATES.get(str(item).strip().lower())
            if not key:
                raise ValueError(f"不支持的空间关系谓词：{item}")
            if key not in preds:
                preds.append(key)
        spec["predicates"] = preds

    elif mode == "extent":
        ext = params.get("extent")
        if not isinstance(ext, list) or len(ext) != 4:
            raise ValueError("请提供有效的提取范围 [xmin, ymin, xmax, ymax]")
        try:
            xmin, ymin, xmax, ymax = [float(v) for v in ext]
        except (TypeError, ValueError):
            raise ValueError("提取范围坐标必须是有效数值")
        if not all(math.isfinite(v) for v in (xmin, ymin, xmax, ymax)):
            raise ValueError("提取范围坐标包含非法数值（NaN/Infinity）")
        if xmin >= xmax or ymin >= ymax:
            raise ValueError("提取范围无效：xmin 必须小于 xmax，ymin 必须小于 ymax")
        spec["extent"] = [xmin, ymin, xmax, ymax]
        spec["extentCrs"] = str(params.get("extentCrs") or "INPUT").strip() or "INPUT"
        spec["clip"] = bool(params.get("clip"))

    elif mode == "expression":
        expr = str(params.get("expression") or "").strip()
        compile_expression(expr)
        spec["expression"] = expr

    elif mode == "distance":
        dmode = str(params.get("distanceMode") or "fixed").strip().lower()
        if dmode not in ("fixed", "expression"):
            raise ValueError("距离模式必须是 fixed（固定距离）或 expression（按字段/表达式）")
        spec["distanceMode"] = dmode
        if dmode == "fixed":
            dist = _to_number(params.get("distance"))
            if dist is None or dist < 0:
                raise ValueError("固定距离必须是非负有效数值（>= 0）")
            spec["distance"] = dist
        else:
            dexpr = str(params.get("distanceExpression") or "").strip()
            compile_expression(dexpr)
            spec["distanceExpression"] = dexpr

    return spec


def _check_cancel(cancel) -> None:
    if cancel is not None and cancel.is_set():
        raise ExtractionCancelled("用户取消了提取分析任务")


def _clip_geometry_to_family(geom, extent_poly, source_geom_type: int):
    """Intersect geometry with extent polygon and keep matching dimension."""
    clipped = geom.intersection(extent_poly)
    if clipped is None or clipped.is_empty:
        return None
    base = source_geom_type & 0xFF
    if isinstance(clipped, GeometryCollection):
        if base in (WKB_POINT, WKB_MULTIPOINT):
            want = ("Point", "MultiPoint")
        elif base in (WKB_LINESTRING, WKB_MULTILINESTRING):
            want = ("LineString", "MultiLineString")
        elif base in (WKB_POLYGON, WKB_MULTIPOLYGON):
            want = ("Polygon", "MultiPolygon")
        else:
            return clipped
        parts = [g for g in clipped.geoms if g.geom_type in want and not g.is_empty]
        if not parts:
            return None
        from shapely.ops import unary_union
        merged = unary_union(parts)
        return None if merged.is_empty else merged
    if base in (WKB_POLYGON, WKB_MULTIPOLYGON) and clipped.geom_type not in ("Polygon", "MultiPolygon"):
        return None
    if base in (WKB_LINESTRING, WKB_MULTILINESTRING) and clipped.geom_type not in ("LineString", "MultiLineString"):
        return None
    if base in (WKB_POINT, WKB_MULTIPOINT) and clipped.geom_type not in ("Point", "MultiPoint"):
        return None
    return clipped


def _densify_box_polygon(xmin: float, ymin: float, xmax: float, ymax: float, steps: int = 16):
    """Build a densified rectangle polygon so cross-CRS reprojection curves smoothly."""
    from shapely.geometry import Polygon
    ring = []
    for i in range(steps):
        t = i / steps
        ring.append((xmin + (xmax - xmin) * t, ymin))
    for i in range(steps):
        t = i / steps
        ring.append((xmax, ymin + (ymax - ymin) * t))
    for i in range(steps):
        t = i / steps
        ring.append((xmax - (xmax - xmin) * t, ymax))
    for i in range(steps):
        t = i / steps
        ring.append((xmin, ymax - (ymax - ymin) * t))
    ring.append(ring[0])
    return Polygon(ring)


def _load_reference_geometries(lib, ref_path: Path, ref_layer: str | None,
                               ref_selected_fids: set[int] | None,
                               target_srs, cancel) -> tuple[list[Any], bool]:
    """Load reference geometries, transforming to target_srs if CRS differ."""
    rds, rlyr = _open_vector_layer(lib, str(ref_path), ref_layer)
    ct = None
    try:
        ref_srs = lib.OGR_L_GetSpatialRef(rlyr)
        if not ref_srs:
            raise ValueError("参考图层缺少空间参考定义，无法进行跨图层空间计算")
        ct = _build_transform(lib, ref_srs, target_srs)
        reprojected = ct is not None
        geoms = []
        lib.OGR_L_ResetReading(rlyr)
        idx = 0
        while True:
            if idx % 200 == 0:
                _check_cancel(cancel)
            feat = lib.OGR_L_GetNextFeature(rlyr)
            if not feat:
                break
            idx += 1
            try:
                fid = int(lib.OGR_F_GetFID(feat))
                if ref_selected_fids is not None and fid not in ref_selected_fids:
                    continue
                gref = lib.OGR_F_GetGeometryRef(feat)
                g = _ogr_geom_to_shapely(lib, gref, ct)
                if g is not None and not g.is_empty:
                    geoms.append(g)
            finally:
                lib.OGR_F_Destroy(feat)
        return geoms, reprojected
    finally:
        if ct:
            lib.OCTDestroyCoordinateTransformation(ct)
        lib.GDALClose(rds)


def run_task(spec: dict[str, Any], cancel=None, progress=None) -> dict[str, Any]:
    """Execute a validated vector extraction task."""
    t0 = time.perf_counter()
    mode = spec["mode"]
    lib = _get_gdal()

    def _report(pct: int, msg: str):
        if callable(progress):
            try:
                progress(pct, msg)
            except Exception:
                pass

    _check_cancel(cancel)
    _report(5, f"正在打开输入图层：{spec['inputPath'].name}")

    ds, lyr = _open_vector_layer(lib, str(spec["inputPath"]), spec["inputLayer"])
    writer = None
    fail_writer = None
    try:
        layer_name = _decode_cstr(lib.OGR_L_GetName(lyr))
        schema = _read_layer_schema(lib, lyr)
        field_names = [c["name"] for c in schema]
        srs = lib.OGR_L_GetSpatialRef(lyr)
        crs = _srs_info(lib, srs)
        geom_type = int(lib.OGR_L_GetGeomType(lyr))
        total_hint = max(0, int(lib.OGR_L_GetFeatureCount(lyr, 1)))

        expr_ast = None
        dist_ast = None
        ref_tree = None
        ref_geoms: list[Any] = []
        extent_poly = None
        reprojected = False

        if mode == "condition":
            if spec["field"] not in field_names:
                raise ValueError(f"输入图层中不存在字段：{spec['field']}")

        elif mode == "expression":
            expr_ast, _ = compile_expression(spec["expression"], field_names)

        elif mode in ("location", "distance"):
            if not srs:
                raise ValueError("输入图层缺少空间参考定义，无法进行位置/距离提取")
            if mode == "distance" and spec["distanceMode"] == "expression":
                dist_ast, _ = compile_expression(spec["distanceExpression"], field_names)
            _report(12, f"正在读取参考图层并构建空间索引：{spec['referencePath'].name}")
            ref_geoms, reprojected = _load_reference_geometries(
                lib, spec["referencePath"], spec["referenceLayer"],
                spec["referenceSelectedFids"], srs, cancel
            )
            if ref_geoms:
                ref_tree = STRtree(ref_geoms)

        elif mode == "extent":
            xmin, ymin, xmax, ymax = spec["extent"]
            ext_crs_str = spec["extentCrs"]
            if ext_crs_str.upper() == "INPUT" or not srs:
                extent_poly = shapely_box(xmin, ymin, xmax, ymax)
            else:
                ext_srs = lib.OSRNewSpatialReference(None)
                ct = None
                try:
                    if lib.OSRSetFromUserInput(ext_srs, ext_crs_str.encode("utf-8")) != 0:
                        raise ValueError(f"无法识别范围坐标系：{ext_crs_str}")
                    ct = _build_transform(lib, ext_srs, srs)
                    if ct is None:
                        extent_poly = shapely_box(xmin, ymin, xmax, ymax)
                    else:
                        reprojected = True
                        dense = _densify_box_polygon(xmin, ymin, xmax, ymax, steps=16)
                        ogr_box = _shapely_to_ogr_geom(lib, dense)
                        if not ogr_box:
                            raise ValueError("无法构造范围边界几何")
                        try:
                            if lib.OGR_G_Transform(ogr_box, ct) != 0:
                                raise ValueError("范围坐标转换到输入图层坐标系失败")
                            extent_poly = _ogr_geom_to_shapely(lib, ogr_box, None)
                        finally:
                            lib.OGR_G_DestroyGeometry(ogr_box)
                        if extent_poly is None or extent_poly.is_empty:
                            raise ValueError("转换后的提取范围为空")
                finally:
                    if ct:
                        lib.OCTDestroyCoordinateTransformation(ct)
                    lib.OSRDestroySpatialReference(ext_srs)

        out_geom_type = _promote_multi_geom_type(geom_type) if (mode == "extent" and spec.get("clip")) else geom_type
        out_layer_name = spec["outputPath"].stem
        writer = _VectorWriter(lib, spec["outputPath"], out_layer_name, srs, out_geom_type, schema, spec["overwrite"])
        if spec["failOutputPath"]:
            fail_writer = _VectorWriter(
                lib, spec["failOutputPath"], spec["failOutputPath"].stem, srs, geom_type, schema, spec["overwrite"]
            )

        _report(22, f"正在执行{spec['title']}...")

        selected_fids = spec["selectedFids"]
        scanned = 0
        matched_count = 0
        failed_count = 0
        skipped_empty_geom = 0

        lib.OGR_L_ResetReading(lyr)
        while True:
            if scanned % 200 == 0:
                _check_cancel(cancel)
                if total_hint > 0:
                    pct = 22 + int(70 * min(1.0, scanned / total_hint))
                    _report(pct, f"已处理 {scanned}/{total_hint} 个要素（匹配 {matched_count}）")

            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                fid = int(lib.OGR_F_GetFID(feat))
                if selected_fids is not None and fid not in selected_fids:
                    continue
                scanned += 1
                attrs = _read_feature_attrs(lib, feat, schema)
                gref = lib.OGR_F_GetGeometryRef(feat)
                geom = _ogr_geom_to_shapely(lib, gref, None)
                out_geom = geom
                is_match = False

                if mode == "condition":
                    is_match = _compare_values(spec["operator"], attrs.get(spec["field"]), spec["value"])

                elif mode == "expression":
                    is_match = bool(_eval_node(expr_ast, attrs, fid, geom))

                elif mode == "location":
                    if geom is None or geom.is_empty:
                        skipped_empty_geom += 1
                        is_match = False
                    elif ref_tree is None:
                        is_match = "disjoint" in spec["predicates"]
                    else:
                        for pred in spec["predicates"]:
                            if pred == "disjoint":
                                hits = ref_tree.query(geom, predicate="intersects")
                                if len(hits) == 0:
                                    is_match = True
                                    break
                            elif pred == "equals":
                                hits = ref_tree.query(geom, predicate="intersects")
                                if any(geom.equals(ref_geoms[int(h)]) for h in hits):
                                    is_match = True
                                    break
                            else:
                                hits = ref_tree.query(geom, predicate=pred)
                                if len(hits) > 0:
                                    is_match = True
                                    break

                elif mode == "extent":
                    if geom is None or geom.is_empty:
                        skipped_empty_geom += 1
                        is_match = False
                    elif geom.intersects(extent_poly):
                        if spec["clip"]:
                            clipped = _clip_geometry_to_family(geom, extent_poly, geom_type)
                            if clipped is not None and not clipped.is_empty:
                                out_geom = clipped
                                is_match = True
                        else:
                            is_match = True

                elif mode == "distance":
                    if geom is None or geom.is_empty:
                        skipped_empty_geom += 1
                        is_match = False
                    elif ref_tree is None:
                        is_match = False
                    else:
                        if spec["distanceMode"] == "fixed":
                            d = spec["distance"]
                        else:
                            raw_d = _eval_node(dist_ast, attrs, fid, geom)
                            d = _to_number(raw_d)
                            if d is None or d < 0:
                                raise ValueError(f"要素 FID={fid} 的距离表达式计算结果无效（需为非负数值）：{raw_d!r}")
                        hits = ref_tree.query(geom, predicate="dwithin", distance=d)
                        is_match = len(hits) > 0

                if is_match:
                    writer.write(attrs, out_geom)
                    matched_count += 1
                elif fail_writer is not None:
                    fail_writer.write(attrs, geom)
                    failed_count += 1
            finally:
                lib.OGR_F_Destroy(feat)

        _check_cancel(cancel)
        _report(95, "正在写入并提交成果文件...")
        saved_path = writer.commit()
        writer = None
        saved_fail_path = None
        if fail_writer is not None:
            saved_fail_path = fail_writer.commit()
            fail_writer = None

        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        _report(100, f"{spec['title']}完成：提取 {matched_count} 个要素")
        return {
            "mode": mode,
            "title": spec["title"],
            "inputLayer": layer_name,
            "outputPath": str(saved_path),
            "failOutputPath": str(saved_fail_path) if saved_fail_path else None,
            "scannedCount": scanned,
            "matchedCount": matched_count,
            "failedCount": failed_count,
            "skippedEmptyGeom": skipped_empty_geom,
            "reprojected": reprojected,
            "crs": {"name": crs["name"], "isGeographic": crs["isGeographic"], "unit": crs["unit"]},
            "elapsedMs": elapsed_ms,
        }
    except Exception:
        if writer is not None:
            writer.abort()
        if fail_writer is not None:
            fail_writer.abort()
        raise
    finally:
        lib.GDALClose(ds)
