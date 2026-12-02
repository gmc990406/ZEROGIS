"""Spatial selections for in-memory feature sets and native OGR vector layers.

Supports:
1. Ultra-fast .gwi 40-byte envelope index lookup ("interior-exempt + border-exact")
   with NumPy zero-copy arrays and prepared Shapely 2.x geometries, completing
   city-wide overview selections of 50k+ features in milliseconds.
2. Direct GDAL C-API (ctypes) + WKB + Shapely 2.x vectorized STRtree evaluation
   with cancellation and progress callbacks, avoiding slow ogr2ogr GeoJSON text dumps.
"""
from __future__ import annotations
import ctypes
import math
import os
from pathlib import Path
import re
import struct
import threading

import numpy as np

_WEB_MERCATOR_RADIUS = 6378137.0
_WEB_MERCATOR_MAX_LAT = 85.0511287798066
_GWI_DTYPE = np.dtype([("fid", "<i8"), ("minx", "<f8"), ("miny", "<f8"), ("maxx", "<f8"), ("maxy", "<f8")])
_GWI_CACHE: dict[tuple[str, str], tuple[int, int, np.ndarray]] = {}
_GWI_LOCK = threading.Lock()
_GDAL_LIB = None
_GDAL_LOCK = threading.Lock()
_DLL_DIRS = []


class SpatialCancelled(Exception):
    """Raised when a spatial selection task is cancelled by the user."""


def _preload_gdal():
    try:
        _get_gdal()
    except Exception:
        pass


def _get_gdal():
    global _GDAL_LIB
    if _GDAL_LIB is not None:
        return _GDAL_LIB
    with _GDAL_LOCK:
        if _GDAL_LIB is not None:
            return _GDAL_LIB
        root = Path(__file__).resolve().parents[1] / "third_party" / "gdal" / "bin"
        dll_path = root / "gdal.dll"
        if not dll_path.is_file():
            dll_path = root / "gdal" / "gdal312.dll"
        if not dll_path.is_file():
            return None
        os.environ["PATH"] = str(root) + os.pathsep + str(root / "gdal") + os.pathsep + str(root / "proj9") + os.pathsep + os.environ.get("PATH", "")
        if hasattr(os, "add_dll_directory"):
            for d in (root, root / "gdal", root / "proj9"):
                if d.is_dir():
                    try:
                        _DLL_DIRS.append(os.add_dll_directory(str(d)))
                    except OSError:
                        pass
        os.environ.setdefault("PROJ_DATA", str(root / "proj9" / "share"))
        os.environ.setdefault("PROJ_LIB", os.environ["PROJ_DATA"])
        os.environ.setdefault("GDAL_DATA", str(root / "gdal-data"))
        os.environ.setdefault("GDAL_DRIVER_PATH", str(root / "gdal" / "plugins"))
        try:
            lib = ctypes.CDLL(str(dll_path))
        except OSError:
            try:
                lib = ctypes.CDLL(str(dll_path), winmode=0)
            except OSError:
                return None
        c_void_p, c_char_p, c_int, c_double, c_longlong = (
            ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_double, ctypes.c_longlong
        )
        lib.GDALAllRegister()
        lib.OSRSetPROJSearchPaths.argtypes = [ctypes.POINTER(c_char_p)]
        lib.OSRSetPROJSearchPaths.restype = None
        lib.CPLSetConfigOption.argtypes = [c_char_p, c_char_p]
        lib.CPLSetConfigOption.restype = None
        proj_dir_u8 = str(root / "proj9" / "share").encode("utf-8")
        gdal_data_u8 = str(root / "gdal-data").encode("utf-8")
        driver_dir_u8 = str(root / "gdal" / "plugins").encode("utf-8")
        lib.CPLSetConfigOption(b"PROJ_DATA", proj_dir_u8)
        lib.CPLSetConfigOption(b"PROJ_LIB", proj_dir_u8)
        lib.CPLSetConfigOption(b"GDAL_DATA", gdal_data_u8)
        lib.CPLSetConfigOption(b"GDAL_DRIVER_PATH", driver_dir_u8)
        lib.OSRSetPROJSearchPaths((c_char_p * 2)(proj_dir_u8, None))
        lib.GDALOpenEx.argtypes = [c_char_p, ctypes.c_uint, c_void_p, c_void_p, c_void_p]
        lib.GDALOpenEx.restype = c_void_p
        lib.GDALClose.argtypes = [c_void_p]
        lib.GDALDatasetGetLayerByName.argtypes = [c_void_p, c_char_p]
        lib.GDALDatasetGetLayerByName.restype = c_void_p
        lib.OGR_L_GetSpatialRef.argtypes = [c_void_p]
        lib.OGR_L_GetSpatialRef.restype = c_void_p
        lib.OGR_L_GetFeatureCount.argtypes = [c_void_p, c_int]
        lib.OGR_L_GetFeatureCount.restype = c_longlong
        lib.OGR_L_GetFeature.argtypes = [c_void_p, c_longlong]
        lib.OGR_L_GetFeature.restype = c_void_p
        lib.OGR_L_GetNextFeature.argtypes = [c_void_p]
        lib.OGR_L_GetNextFeature.restype = c_void_p
        lib.OGR_L_ResetReading.argtypes = [c_void_p]
        lib.OGR_L_SetSpatialFilterRect.argtypes = [c_void_p, c_double, c_double, c_double, c_double]
        lib.OGR_L_SetSpatialFilter.argtypes = [c_void_p, c_void_p]
        lib.OGR_F_GetFID.argtypes = [c_void_p]
        lib.OGR_F_GetFID.restype = c_longlong
        lib.OGR_F_GetGeometryRef.argtypes = [c_void_p]
        lib.OGR_F_GetGeometryRef.restype = c_void_p
        lib.OGR_F_Destroy.argtypes = [c_void_p]
        lib.OGR_G_WkbSize.argtypes = [c_void_p]
        lib.OGR_G_WkbSize.restype = c_int
        lib.OGR_G_ExportToWkb.argtypes = [c_void_p, c_int, c_void_p]
        lib.OGR_G_ExportToWkb.restype = c_int
        lib.OGR_G_Clone.argtypes = [c_void_p]
        lib.OGR_G_Clone.restype = c_void_p
        lib.OGR_G_DestroyGeometry.argtypes = [c_void_p]
        lib.OGR_G_Transform.argtypes = [c_void_p, c_void_p]
        lib.OGR_G_Transform.restype = c_int
        lib.OGR_G_CreateFromWkb.argtypes = [c_void_p, c_void_p, ctypes.POINTER(c_void_p), c_int]
        lib.OGR_G_CreateFromWkb.restype = c_int
        lib.OSRNewSpatialReference.argtypes = [c_char_p]
        lib.OSRNewSpatialReference.restype = c_void_p
        lib.OSRDestroySpatialReference.argtypes = [c_void_p]
        lib.OSRClone.argtypes = [c_void_p]
        lib.OSRClone.restype = c_void_p
        lib.OSRImportFromEPSG.argtypes = [c_void_p, c_int]
        lib.OSRImportFromEPSG.restype = c_int
        lib.OSRSetAxisMappingStrategy.argtypes = [c_void_p, c_int]
        lib.OSRIsSame.argtypes = [c_void_p, c_void_p]
        lib.OSRIsSame.restype = c_int
        lib.OSRIsProjected.argtypes = [c_void_p]
        lib.OSRIsProjected.restype = c_int
        lib.OSRGetLinearUnits.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
        lib.OSRGetLinearUnits.restype = c_double
        lib.OSRGetName.argtypes = [c_void_p]
        lib.OSRGetName.restype = c_char_p
        lib.OCTNewCoordinateTransformation.argtypes = [c_void_p, c_void_p]
        lib.OCTNewCoordinateTransformation.restype = c_void_p
        lib.OCTDestroyCoordinateTransformation.argtypes = [c_void_p]
        lib.CPLErrorReset.restype = None
        lib.CPLGetLastErrorType.restype = c_int
        _GDAL_LIB = lib
        return _GDAL_LIB


_preload_gdal()


def _fnv1a64(text: str) -> int:
    h = 14695981039346656037
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return h


def _gwi_cache_dir() -> Path | None:
    # Same product folder the native worker writes. Do not follow ZERO_DATA_ROOT.
    import gis_core_client
    cache = gis_core_client.index_cache_dir()
    return cache if cache.is_dir() else None


def _load_gwi_array(path_str: str, layer_name: str) -> np.ndarray | None:
    """Load sorted structured NumPy array (fid, minx, miny, maxx, maxy) from .gwi."""
    cache_dir = _gwi_cache_dir()
    if not cache_dir:
        return None
    for candidate_path in (path_str, str(Path(path_str).resolve())):
        h = _fnv1a64(candidate_path + "\n" + layer_name)
        gwi_file = cache_dir / f"{h:016x}.gwi"
        if gwi_file.is_file():
            st = gwi_file.stat()
            key = (str(gwi_file), layer_name)
            with _GWI_LOCK:
                cached = _GWI_CACHE.get(key)
                if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
                    return cached[2]
            raw = gwi_file.read_bytes()
            if len(raw) < 24 or raw[:8] != b"GWI0001!":
                return None
            _, _, count = struct.unpack_from("<8sQQ", raw, 0)
            if len(raw) != 24 + count * 40:
                return None
            arr = np.frombuffer(raw, dtype=_GWI_DTYPE, offset=24).copy()
            with _GWI_LOCK:
                if len(_GWI_CACHE) > 8:
                    _GWI_CACHE.pop(next(iter(_GWI_CACHE)))
                _GWI_CACHE[key] = (st.st_mtime_ns, st.st_size, arr)
            return arr
    return None


def _transform_shapely_geom(geom, ct, gdal, *, strict=False):
    """Transform a Shapely geometry via GDAL OGR CoordinateTransformation."""
    from shapely import to_wkb, from_wkb
    if not ct or geom is None or geom.is_empty:
        return geom
    wkb = to_wkb(geom)
    buf = ctypes.create_string_buffer(wkb, len(wkb))
    ogr_g = ctypes.c_void_p()
    if gdal.OGR_G_CreateFromWkb(buf, None, ctypes.byref(ogr_g), len(wkb)) != 0 or not ogr_g:
        if strict:raise ValueError("无法读取草稿几何")
        return geom
    try:
        if gdal.OGR_G_Transform(ogr_g, ct) != 0:
            if strict:raise ValueError("无法转换草稿几何坐标系")
            return geom
        sz = gdal.OGR_G_WkbSize(ogr_g)
        out_buf = ctypes.create_string_buffer(sz)
        if gdal.OGR_G_ExportToWkb(ogr_g, 1, out_buf) != 0:
            if strict:raise ValueError("无法编码草稿几何")
            return geom
        return from_wkb(out_buf.raw[:sz])
    finally:
        gdal.OGR_G_DestroyGeometry(ogr_g)


def _project_geometry(geometry):
    """Project one RFC 7946 geometry from 4326 to Web Mercator without mutation."""
    if not isinstance(geometry, dict):
        raise ValueError("无效几何")

    def coordinate(value):
        if not isinstance(value, (list, tuple)):
            raise ValueError("几何坐标格式错误")
        if len(value) >= 2 and all(
            isinstance(component, (int, float)) and not isinstance(component, bool)
            for component in value[:2]
        ):
            lon, lat = float(value[0]), float(value[1])
            if not math.isfinite(lon) or not math.isfinite(lat) or abs(lon) > 180:
                raise ValueError("几何坐标超出 EPSG:4326 范围")
            if abs(lat) > _WEB_MERCATOR_MAX_LAT:
                raise ValueError("几何超出 Web Mercator 纬度范围")
            x = _WEB_MERCATOR_RADIUS * math.radians(lon)
            y = _WEB_MERCATOR_RADIUS * math.log(
                math.tan(math.pi / 4 + math.radians(lat) / 2)
            )
            return [x, y, *value[2:]]
        return [coordinate(item) for item in value]

    projected = dict(geometry)
    if geometry.get("type") == "GeometryCollection":
        geometries = geometry.get("geometries")
        if not isinstance(geometries, list):
            raise ValueError("几何集合格式错误")
        projected["geometries"] = [_project_geometry(item) for item in geometries]
    elif "coordinates" in geometry:
        projected["coordinates"] = coordinate(geometry["coordinates"])
    else:
        raise ValueError("几何坐标缺失")
    return projected


def _wgs84_bounds_of_features(features):
    """Compute [min_lon, min_lat, max_lon, max_lat] in EPSG:4326 across GeoJSON features."""
    xs = []
    ys = []

    def walk(coords):
        if not isinstance(coords, (list, tuple)):
            return
        if len(coords) >= 2 and all(
            isinstance(c, (int, float)) and not isinstance(c, bool) for c in coords[:2]
        ):
            lon, lat = float(coords[0]), float(coords[1])
            if math.isfinite(lon) and math.isfinite(lat):
                xs.append(lon)
                ys.append(lat)
            return
        for item in coords:
            walk(item)

    def visit_geom(g):
        if not isinstance(g, dict):
            return
        if g.get("type") == "GeometryCollection":
            for child in g.get("geometries") or []:
                visit_geom(child)
        elif "coordinates" in g:
            walk(g["coordinates"])

    for feat in features or []:
        if isinstance(feat, dict):
            visit_geom(feat.get("geometry"))
    if not xs or not ys:
        return None
    pad = 1e-5
    return [
        max(-180.0, min(xs) - pad),
        max(-90.0, min(ys) - pad),
        min(180.0, max(xs) + pad),
        min(90.0, max(ys) + pad),
    ]


class SpatialConditions:
    RELATIONS = frozenset({"intersects","contains","within","touches","overlaps","disjoint","equals","crosses","dwithin"})

    def __init__(self, relations, combine, metres=None, epsg=None):
        if (not isinstance(relations,list) or not relations or len(relations)>len(self.RELATIONS)
                or any(not isinstance(item,str) or item not in self.RELATIONS for item in relations)
                or combine not in ("any","all")):
            raise ValueError("请选择有效的空间关系和组合方式")
        self.relations=tuple(dict.fromkeys(relations))
        self.combine=combine
        self.metres=None
        self.epsg=None
        if "dwithin" in self.relations:
            if type(metres) not in (int,float) or not 0<metres<float("inf"):
                raise ValueError("距离须为大于 0 的有限米数")
            if epsg is not None and (type(epsg) is not int or not 1<=epsg<=999999):
                raise ValueError("请输入有效的投影 EPSG 编号")
            self.metres=metres
            self.epsg=epsg

    def matches(self, tree, geometries, distance=None):
        from shapely import equals

        hits=set()
        for index,relation in enumerate(self.relations):
            if relation=="equals":
                subjects,refs=tree.query(geometries)
                equal=equals(np.asarray(geometries,dtype=object)[subjects],tree.geometries[refs])
                selected=set(subjects[equal].tolist())
            elif relation=="disjoint":
                selected=set(range(len(geometries)))-set(tree.query(geometries,predicate="intersects")[0].tolist())
            elif relation=="dwithin":
                selected=set(tree.query(geometries,predicate="dwithin",distance=distance)[0].tolist())
            else:
                selected=set(tree.query(geometries,predicate=relation)[0].tolist())
            if index==0:hits=selected
            elif self.combine=="all":hits.intersection_update(selected)
            else:hits.update(selected)
            if self.combine=="all" and not hits or self.combine=="any" and len(hits)==len(geometries):break
        return sorted(hits)


def _spatial_srs(gdal, epsg):
    spatial_reference=gdal.OSRNewSpatialReference(None)
    if not spatial_reference or gdal.OSRImportFromEPSG(spatial_reference,epsg)!=0:
        if spatial_reference:gdal.OSRDestroySpatialReference(spatial_reference)
        raise ValueError("无法读取所选投影 EPSG 坐标系")
    gdal.OSRSetAxisMappingStrategy(spatial_reference,0)
    return spatial_reference


def _spatial_transform(gdal, source, target):
    if gdal.OSRIsSame(source,target):return None
    transform=gdal.OCTNewCoordinateTransformation(source,target)
    if not transform:raise ValueError("无法转换到空间计算坐标系")
    return transform


def _planar_distance(gdal, spatial_reference, metres):
    if not spatial_reference or not gdal.OSRIsProjected(spatial_reference):
        raise ValueError("距离选择需要投影坐标系，请输入适合数据范围的投影 EPSG 编号")
    scale=gdal.OSRGetLinearUnits(spatial_reference,None)
    if not math.isfinite(scale) or scale<=0 or not math.isfinite(metres/scale):
        raise ValueError("投影坐标系的线性单位无效")
    return metres/scale


def _draft_shapes(delta,gdal,output_srs,wgs_transform,cancel):
    from shapely import from_wkb,make_valid
    from shapely.geometry import shape

    source_srs=transform=None
    try:
        if delta.get("sourceWkt"):
            source_srs=gdal.OSRNewSpatialReference(delta["sourceWkt"].encode("utf-8"))
            if not source_srs:raise ValueError("无法读取草稿坐标系")
            gdal.OSRSetAxisMappingStrategy(source_srs,0)
            transform=_spatial_transform(gdal,source_srs,output_srs)
        for feature in delta.get("features",[]):
            if cancel and cancel.is_set():raise SpatialCancelled()
            geometry=from_wkb(feature["wkbHex"]) if source_srs else shape(feature["geometry"])
            if not geometry.is_valid:geometry=make_valid(geometry)
            geometry=_transform_shapely_geom(geometry,transform if source_srs else wgs_transform,gdal,strict=True)
            if not geometry.is_empty:yield feature["id"],geometry
    finally:
        if transform:gdal.OCTDestroyCoordinateTransformation(transform)
        if source_srs:gdal.OSRDestroySpatialReference(source_srs)


def _fast_select_with_gdal(data, cancel=None, progress=None, edit_geometry=None, conditions=None):
    """Fast native selection using GDAL C-API + .gwi NumPy index + prepared Shapely 2 STRtree."""
    import data_transfer
    import shapely
    from shapely import from_wkb, make_valid
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    gdal = _get_gdal()
    if gdal is None:
        return None

    target_source = data.get("targetSource")
    reference_source = data.get("referenceSource")
    if not target_source:
        return None

    relation = str(data.get("relation", "intersects"))
    crs = str(data.get("crs", "EPSG:4326")).upper()
    target_delta, ref_delta = edit_geometry or ({}, {})
    target_shadow = set(target_delta.get("shadow", ()))
    ref_shadow = set(ref_delta.get("shadow", ()))

    t_path = str(data_transfer._safe_source(target_source.get("path")))
    t_layer_name = str(target_source.get("layer") or "").strip()
    if not t_path or not t_layer_name:
        raise ValueError("目标图层源路径或名称缺失")

    ds_target = gdal.GDALOpenEx(t_path.encode("utf-8"), 0x04, None, None, None)
    if not ds_target:
        raise ValueError(f"无法打开目标数据源：{t_layer_name}")
    ds_ref = None
    wgs_srs = None
    t_srs = None
    r_srs = None
    calculation_srs = None
    ct_wgs_to_t = None
    ct_r_to_t = None
    ct_target = None
    distance = None
    disjoint = "disjoint" in conditions.relations if conditions else relation=="disjoint"
    try:
        lyr_target = gdal.GDALDatasetGetLayerByName(ds_target, t_layer_name.encode("utf-8"))
        if not lyr_target:
            raise ValueError(f"数据源中未找到图层：{t_layer_name}")

        wgs_srs = gdal.OSRNewSpatialReference(None)
        gdal.OSRImportFromEPSG(wgs_srs, 4326)
        gdal.OSRSetAxisMappingStrategy(wgs_srs, 0)

        t_srs_ref = gdal.OGR_L_GetSpatialRef(lyr_target)
        if edit_geometry and not t_srs_ref:
            raise ValueError("目标图层缺少坐标系")
        if t_srs_ref:
            t_srs = gdal.OSRClone(t_srs_ref)
            gdal.OSRSetAxisMappingStrategy(t_srs, 0)
            if conditions and conditions.metres is not None:
                if conditions.epsg:
                    calculation_srs=_spatial_srs(gdal,conditions.epsg)
                distance=_planar_distance(gdal,calculation_srs or t_srs,conditions.metres)
                if calculation_srs:ct_target=_spatial_transform(gdal,t_srs,calculation_srs)
            output_srs=calculation_srs or t_srs
            if not gdal.OSRIsSame(wgs_srs, output_srs):
                ct_wgs_to_t = gdal.OCTNewCoordinateTransformation(wgs_srs, output_srs)
                if edit_geometry and not ct_wgs_to_t:
                    raise ValueError("无法转换目标图层坐标系")

        # Step 1: Load reference geometries in target layer's CRS
        ref_geoms = []
        if reference_source:
            if progress:
                progress(15, "正在读取参考图层空间几何...")
            r_path = str(data_transfer._safe_source(reference_source.get("path")))
            r_layer_name = str(reference_source.get("layer") or "").strip()
            if not r_path or not r_layer_name:
                raise ValueError("参考图层源路径或名称缺失")
            if os.path.normcase(r_path) == os.path.normcase(t_path):
                ds_ref_handle = ds_target
            else:
                ds_ref = gdal.GDALOpenEx(r_path.encode("utf-8"), 0x04, None, None, None)
                if not ds_ref:
                    raise ValueError(f"无法打开参考数据源：{r_layer_name}")
                ds_ref_handle = ds_ref
            lyr_ref = gdal.GDALDatasetGetLayerByName(ds_ref_handle, r_layer_name.encode("utf-8"))
            if not lyr_ref:
                raise ValueError(f"参考数据源中未找到图层：{r_layer_name}")
            r_srs_ref = gdal.OGR_L_GetSpatialRef(lyr_ref)
            if edit_geometry and not r_srs_ref:
                raise ValueError("参考图层缺少坐标系")
            if r_srs_ref and t_srs:
                r_srs = gdal.OSRClone(r_srs_ref)
                gdal.OSRSetAxisMappingStrategy(r_srs, 0)
                output_srs=calculation_srs or t_srs
                if not gdal.OSRIsSame(r_srs, output_srs):
                    ct_r_to_t = gdal.OCTNewCoordinateTransformation(r_srs, output_srs)
                    if edit_geometry and not ct_r_to_t:
                        raise ValueError("无法转换参考图层坐标系")

            raw_fids = reference_source.get("fids")
            fid_set = None
            if isinstance(raw_fids, list):
                fid_set = {
                    int(x) for x in raw_fids
                    if isinstance(x, (int, str)) and not isinstance(x, bool) and str(x).strip().isdigit()
                }
                if not fid_set and not edit_geometry:
                    return {"indices": [], "fids": [], "rows": [], "matched": 0, "checked": 0,
                            "reference": 0, "relation": relation, "crs": crs}

            buf = ctypes.create_string_buffer(262144)
            if conditions:gdal.CPLErrorReset()
            if fid_set is not None and len(fid_set) <= 5000:
                for fid in sorted(fid_set):
                    if cancel and cancel.is_set():
                        raise SpatialCancelled()
                    if str(fid) in ref_shadow:
                        continue
                    f = gdal.OGR_L_GetFeature(lyr_ref, fid)
                    if not f:
                        if conditions:raise ValueError(f"无法读取参考选集中的 FID {fid}")
                        continue
                    try:
                        g = gdal.OGR_F_GetGeometryRef(f)
                        if g:
                            geom_ptr = gdal.OGR_G_Clone(g) if ct_r_to_t else g
                            try:
                                if ct_r_to_t and gdal.OGR_G_Transform(geom_ptr, ct_r_to_t) != 0:
                                    if edit_geometry:raise ValueError("无法转换参考要素坐标系")
                                    continue
                                sz = gdal.OGR_G_WkbSize(geom_ptr)
                                if sz > len(buf):
                                    buf = ctypes.create_string_buffer(sz)
                                if gdal.OGR_G_ExportToWkb(geom_ptr, 1, buf) == 0:
                                    sg = from_wkb(buf.raw[:sz])
                                    if sg and not sg.is_empty:
                                        if not sg.is_valid:
                                            sg = make_valid(sg)
                                        ref_geoms.append(sg)
                            finally:
                                if ct_r_to_t and geom_ptr:
                                    gdal.OGR_G_DestroyGeometry(geom_ptr)
                    finally:
                        gdal.OGR_F_Destroy(f)
            else:
                gdal.OGR_L_SetSpatialFilter(lyr_ref, None)
                gdal.OGR_L_ResetReading(lyr_ref)
                while True:
                    if cancel and cancel.is_set():
                        raise SpatialCancelled()
                    f = gdal.OGR_L_GetNextFeature(lyr_ref)
                    if not f:
                        break
                    try:
                        fid = gdal.OGR_F_GetFID(f)
                        if (fid_set is not None and fid not in fid_set) or str(fid) in ref_shadow:
                            continue
                        g = gdal.OGR_F_GetGeometryRef(f)
                        if g:
                            geom_ptr = gdal.OGR_G_Clone(g) if ct_r_to_t else g
                            try:
                                if ct_r_to_t and gdal.OGR_G_Transform(geom_ptr, ct_r_to_t) != 0:
                                    if edit_geometry:raise ValueError("无法转换参考要素坐标系")
                                    continue
                                sz = gdal.OGR_G_WkbSize(geom_ptr)
                                if sz > len(buf):
                                    buf = ctypes.create_string_buffer(sz)
                                if gdal.OGR_G_ExportToWkb(geom_ptr, 1, buf) == 0:
                                    sg = from_wkb(buf.raw[:sz])
                                    if sg and not sg.is_empty:
                                        if not sg.is_valid:
                                            sg = make_valid(sg)
                                        ref_geoms.append(sg)
                            finally:
                                if ct_r_to_t and geom_ptr:
                                    gdal.OGR_G_DestroyGeometry(geom_ptr)
                    finally:
                        gdal.OGR_F_Destroy(f)
            if conditions and gdal.CPLGetLastErrorType()>=3:
                raise ValueError("参考图层包含无法读取的源记录，请核对数据或限定参考选集")
            ref_list = []
            ref_geoms.extend(geometry for _,geometry in _draft_shapes(ref_delta,gdal,calculation_srs or t_srs,ct_wgs_to_t,cancel))
        else:
            ref_list = data.get("reference")
        if ref_list or not reference_source:
            if not isinstance(ref_list, list):
                raise ValueError("参考图层必须为要素数组")
            for feat in ref_list:
                if cancel and cancel.is_set():
                    raise SpatialCancelled()
                if not isinstance(feat, dict) or not feat.get("geometry"):
                    continue
                sg = shape(feat["geometry"])
                if not sg.is_valid:
                    sg = make_valid(sg)
                if ct_wgs_to_t:
                    sg = _transform_shapely_geom(sg, ct_wgs_to_t, gdal, strict=bool(edit_geometry))
                if sg and not sg.is_empty:
                    ref_geoms.append(sg)

        if not ref_geoms and not disjoint:
            return {"indices": [], "fids": [], "rows": [], "matched": 0, "checked": 0,
                    "reference": 0, "relation": relation, "crs": crs}

        if ref_geoms:
            b_bounds = [g.bounds for g in ref_geoms]
            rx0 = min(b[0] for b in b_bounds)
            ry0 = min(b[1] for b in b_bounds)
            rx1 = max(b[2] for b in b_bounds)
            ry1 = max(b[3] for b in b_bounds)
            if distance is not None:
                rx0-=distance;ry0-=distance;rx1+=distance;ry1+=distance
        else:
            rx0 = ry0 = rx1 = ry1 = 0.0

        # Prepare reference geometries for ultra-fast GEOS evaluation!
        shapely.prepare(ref_geoms)

        gwi_arr = None if edit_geometry or conditions else _load_gwi_array(t_path, t_layer_name)
        if gwi_arr is not None and relation in ("intersects", "within"):
            if progress:
                progress(30, f"正在通过 .gwi 空间索引快速筛选 ({len(gwi_arr):,} 要素)...")
            end_idx = int(np.searchsorted(gwi_arr["minx"], rx1, side="right"))
            sub = gwi_arr[:end_idx]
            mask = (sub["maxx"] >= rx0) & (sub["maxy"] >= ry0) & (sub["miny"] <= ry1)
            cands = sub[mask]
            if len(cands) == 0:
                return {"indices": [], "fids": [], "rows": [], "matched": 0, "checked": 0,
                        "reference": len(ref_geoms), "relation": relation, "crs": crs}

            cand_boxes = shapely.box(cands["minx"], cands["miny"], cands["maxx"], cands["maxy"])
            if len(ref_geoms) == 1:
                qgeom = ref_geoms[0]
                inside_mask = shapely.contains_properly(qgeom, cand_boxes)
                inter_mask = inside_mask | shapely.intersects(qgeom, cand_boxes)
                direct_fids = cands["fid"][inside_mask].astype(int).tolist()
                border_fids = cands["fid"][inter_mask & ~inside_mask].astype(int).tolist()
            else:
                box_tree = STRtree(cand_boxes)
                contains_pairs = box_tree.query(ref_geoms, predicate="contains_properly")
                inside_idx = np.unique(contains_pairs[1]) if len(contains_pairs) == 2 and len(contains_pairs[1]) else np.array([], dtype=int)
                inter_pairs = box_tree.query(ref_geoms, predicate="intersects")
                inter_idx = np.unique(inter_pairs[1]) if len(inter_pairs) == 2 and len(inter_pairs[1]) else np.array([], dtype=int)
                border_idx = np.setdiff1d(inter_idx, inside_idx, assume_unique=True)
                direct_fids = cands["fid"][inside_idx].astype(int).tolist()
                border_fids = cands["fid"][border_idx].astype(int).tolist()

            if progress:
                progress(60, f"索引内含直中 {len(direct_fids):,} 条，正在精算 {len(border_fids):,} 条边界要素...")

            buf = ctypes.create_string_buffer(262144)
            if len(border_fids) > 1500:
                border_set = set(border_fids)
                gdal.OGR_L_SetSpatialFilter(lyr_target, None)
                gdal.OGR_L_ResetReading(lyr_target)
                border_geoms = []
                border_fid_list = []
                scanned_b = 0
                while True:
                    if cancel and cancel.is_set():
                        raise SpatialCancelled()
                    f = gdal.OGR_L_GetNextFeature(lyr_target)
                    if not f:
                        break
                    try:
                        fid = int(gdal.OGR_F_GetFID(f))
                        if fid not in border_set:
                            continue
                        scanned_b += 1
                        if progress and scanned_b % 2000 == 0:
                            progress(60 + int(30 * scanned_b / max(1, len(border_set))), f"正在批量读取边界几何 ({scanned_b:,}/{len(border_set):,})...")
                        g = gdal.OGR_F_GetGeometryRef(f)
                        if not g:
                            continue
                        sz = gdal.OGR_G_WkbSize(g)
                        if sz > len(buf):
                            buf = ctypes.create_string_buffer(sz)
                        if gdal.OGR_G_ExportToWkb(g, 1, buf) != 0:
                            continue
                        sg = from_wkb(buf.raw[:sz])
                        if not sg or sg.is_empty:
                            continue
                        if not sg.is_valid:
                            sg = make_valid(sg)
                        border_geoms.append(sg)
                        border_fid_list.append(fid)
                    finally:
                        gdal.OGR_F_Destroy(f)
                if border_geoms:
                    if progress:
                        progress(92, f"正在批量精算 {len(border_geoms):,} 条边界拓扑...")
                    b_tree = STRtree(border_geoms)
                    q_pred = "intersects" if relation == "intersects" else "contains"
                    b_pairs = b_tree.query(ref_geoms, predicate=q_pred)
                    if len(b_pairs) == 2 and len(b_pairs[1]):
                        for b_i in np.unique(b_pairs[1]).tolist():
                            direct_fids.append(border_fid_list[b_i])
            elif border_fids:
                ref_tree = STRtree(ref_geoms) if len(ref_geoms) > 1 else None
                qgeom0 = ref_geoms[0] if len(ref_geoms) == 1 else None
                total_border = max(1, len(border_fids))
                for idx, fid in enumerate(border_fids):
                    if cancel and cancel.is_set():
                        raise SpatialCancelled()
                    if progress and idx > 0 and idx % 500 == 0:
                        progress(60 + int(35 * idx / total_border), f"正在精算边界要素 ({idx:,}/{len(border_fids):,})...")
                    f = gdal.OGR_L_GetFeature(lyr_target, fid)
                    if not f:
                        continue
                    try:
                        g = gdal.OGR_F_GetGeometryRef(f)
                        if not g:
                            continue
                        sz = gdal.OGR_G_WkbSize(g)
                        if sz > len(buf):
                            buf = ctypes.create_string_buffer(sz)
                        if gdal.OGR_G_ExportToWkb(g, 1, buf) != 0:
                            continue
                        sg = from_wkb(buf.raw[:sz])
                        if not sg or sg.is_empty:
                            continue
                        if not sg.is_valid:
                            sg = make_valid(sg)
                        if qgeom0 is not None:
                            hit = qgeom0.intersects(sg) if relation == "intersects" else qgeom0.contains(sg)
                        else:
                            hit = len(ref_tree.query(sg, predicate=relation)) > 0
                        if hit:
                            direct_fids.append(int(fid))
                    finally:
                        gdal.OGR_F_Destroy(f)

            direct_fids.sort()
            checked_count = len(direct_fids) + len(border_fids)
            return {
                "indices": list(range(len(direct_fids))),
                "fids": direct_fids,
                "rows": [{"id": fid, "properties": {"原始FID": fid}} for fid in direct_fids[:200]],
                "matched": len(direct_fids),
                "checked": checked_count,
                "reference": len(ref_geoms),
                "relation": relation,
                "crs": crs,
            }

        # General path (other predicates or layers without .gwi)
        if progress:
            progress(35, f"正在构建参考图层空间索引 ({len(ref_geoms):,} 要素)...")
        ref_tree = STRtree(ref_geoms)

        candidate_fids = None
        if gwi_arr is not None and relation != "disjoint":
            end_idx = int(np.searchsorted(gwi_arr["minx"], rx1, side="right"))
            sub = gwi_arr[:end_idx]
            mask = (sub["maxx"] >= rx0) & (sub["maxy"] >= ry0) & (sub["miny"] <= ry1)
            cands = sub[mask]
            if len(cands) == 0:
                return {"indices": [], "fids": [], "rows": [], "matched": 0, "checked": 0,
                        "reference": len(ref_geoms), "relation": relation, "crs": crs}
            cand_boxes = shapely.box(cands["minx"], cands["miny"], cands["maxx"], cands["maxy"])
            box_tree = STRtree(cand_boxes)
            inter_pairs = box_tree.query(ref_geoms, predicate="intersects")
            inter_idx = np.unique(inter_pairs[1]) if len(inter_pairs) == 2 and len(inter_pairs[1]) else np.array([], dtype=int)
            candidate_fids = cands["fid"][inter_idx].astype(int).tolist()

        matched_fids = []
        checked = 0
        buf = ctypes.create_string_buffer(262144)

        if candidate_fids is not None and len(candidate_fids) <= max(5000, len(gwi_arr) // 3):
            total_cand = max(1, len(candidate_fids))
            for idx, fid in enumerate(candidate_fids):
                if cancel and cancel.is_set():
                    raise SpatialCancelled()
                if progress and idx % 1000 == 0:
                    progress(50 + int(45 * idx / total_cand), f"正在精确计算空间关系 ({idx:,}/{len(candidate_fids):,})...")
                f = gdal.OGR_L_GetFeature(lyr_target, fid)
                if not f:
                    continue
                try:
                    g = gdal.OGR_F_GetGeometryRef(f)
                    if not g:
                        continue
                    sz = gdal.OGR_G_WkbSize(g)
                    if sz > len(buf):
                        buf = ctypes.create_string_buffer(sz)
                    if gdal.OGR_G_ExportToWkb(g, 1, buf) != 0:
                        continue
                    sg = from_wkb(buf.raw[:sz])
                    if not sg or sg.is_empty:
                        continue
                    if not sg.is_valid:
                        sg = make_valid(sg)
                    checked += 1
                    hit = len(ref_tree.query(sg, predicate=relation)) > 0
                    if hit:
                        matched_fids.append(int(fid))
                finally:
                    gdal.OGR_F_Destroy(f)
        else:
            selected_ids=target_source.get("fids") if conditions else None
            selected_iter=None
            if selected_ids is not None:
                selected_iter=iter(int(fid) for fid in selected_ids if fid.isdecimal() and fid not in target_shadow)
            if selected_iter is None and not disjoint and not ct_target:
                gdal.OGR_L_SetSpatialFilterRect(lyr_target, rx0, ry0, rx1, ry1)
            else:
                gdal.OGR_L_SetSpatialFilter(lyr_target, None)
            gdal.OGR_L_ResetReading(lyr_target)
            total_est = max(1, gdal.OGR_L_GetFeatureCount(lyr_target, 0))
            cand_set = set(candidate_fids) if candidate_fids is not None else None
            batch_geoms = []
            batch_fids = []

            def flush_batch():
                nonlocal checked
                if not batch_geoms:
                    return
                checked += len(batch_geoms)
                if conditions:
                    matched_fids.extend(batch_fids[index] for index in conditions.matches(ref_tree,batch_geoms,distance))
                elif relation == "disjoint":
                    pairs = ref_tree.query(batch_geoms, predicate="intersects")
                    hit_indices = set(pairs[0].tolist()) if len(pairs) == 2 else set()
                    for i, fid in enumerate(batch_fids):
                        if i not in hit_indices:
                            matched_fids.append(fid)
                else:
                    pairs = ref_tree.query(batch_geoms, predicate=relation)
                    if len(pairs) == 2 and len(pairs[0]):
                        for i in sorted(set(pairs[0].tolist())):
                            matched_fids.append(batch_fids[i])
                batch_geoms.clear()
                batch_fids.clear()

            scanned = 0
            if conditions:gdal.CPLErrorReset()
            while True:
                if cancel and cancel.is_set():
                    raise SpatialCancelled()
                if selected_iter is None:
                    f = gdal.OGR_L_GetNextFeature(lyr_target)
                else:
                    fid=next(selected_iter,None)
                    if fid is None:break
                    f=gdal.OGR_L_GetFeature(lyr_target,fid)
                    if not f:raise ValueError(f"无法读取当前选集中的 FID {fid}")
                if not f:
                    break
                try:
                    if conditions and gdal.CPLGetLastErrorType()>=3:
                        raise ValueError("目标图层包含无法读取的源记录，请核对数据或在当前选集中选择")
                    scanned += 1
                    if progress and scanned % 2500 == 0:
                        pct = min(95, 45 + int(50 * scanned / max(scanned, total_est)))
                        progress(pct, f"正在批量计算空间拓扑 (已扫描 {scanned:,} 要素，命中 {len(matched_fids):,} 条)...")
                    fid = int(gdal.OGR_F_GetFID(f))
                    if (cand_set is not None and fid not in cand_set) or str(fid) in target_shadow:
                        continue
                    g = gdal.OGR_F_GetGeometryRef(f)
                    if not g:
                        continue
                    sz = gdal.OGR_G_WkbSize(g)
                    if sz > len(buf):
                        buf = ctypes.create_string_buffer(sz)
                    if gdal.OGR_G_ExportToWkb(g, 1, buf) != 0:
                        continue
                    sg = from_wkb(buf.raw[:sz])
                    if not sg or sg.is_empty:
                        continue
                    if not sg.is_valid:
                        sg = make_valid(sg)
                    if ct_target:
                        sg=_transform_shapely_geom(sg,ct_target,gdal,strict=True)
                    batch_geoms.append(sg)
                    batch_fids.append(fid)
                    if len(batch_geoms) >= 2000:
                        flush_batch()
                finally:
                    gdal.OGR_F_Destroy(f)
            flush_batch()
            if conditions and gdal.CPLGetLastErrorType()>=3:
                raise ValueError("目标图层的空间记录读取未完成")

        for fid,geometry in _draft_shapes(target_delta,gdal,calculation_srs or t_srs,ct_wgs_to_t,cancel):
            checked += 1
            if conditions:
                hit=bool(conditions.matches(ref_tree,[geometry],distance))
            elif relation == "disjoint":
                hit = len(ref_tree.query(geometry, predicate="intersects")) == 0
            else:
                hit = len(ref_tree.query(geometry, predicate=relation)) > 0
            if hit:
                matched_fids.append(fid)

        return {
            "indices": list(range(len(matched_fids))),
            "fids": matched_fids,
            "rows": [{"id": fid, "properties": {"原始FID": fid}} for fid in matched_fids[:200]],
            "matched": len(matched_fids),
            "checked": checked,
            "reference": len(ref_geoms),
            "relation": relation,
            "crs": crs,
            **({"calculationCrs":(gdal.OSRGetName(calculation_srs or t_srs) or b"").decode("utf-8")}
               if conditions and distance is not None else {}),
        }
    finally:
        if ct_wgs_to_t:
            gdal.OCTDestroyCoordinateTransformation(ct_wgs_to_t)
        if ct_r_to_t:
            gdal.OCTDestroyCoordinateTransformation(ct_r_to_t)
        if ct_target:
            gdal.OCTDestroyCoordinateTransformation(ct_target)
        if calculation_srs:
            gdal.OSRDestroySpatialReference(calculation_srs)
        if wgs_srs:
            gdal.OSRDestroySpatialReference(wgs_srs)
        if t_srs:
            gdal.OSRDestroySpatialReference(t_srs)
        if r_srs:
            gdal.OSRDestroySpatialReference(r_srs)
        if ds_ref:
            gdal.GDALClose(ds_ref)
        if ds_target:
            gdal.GDALClose(ds_target)


def _load_source_features(source_spec, bbox=None):
    """Fallback OGR CLI loader when ctypes GDAL is unavailable."""
    import data_transfer
    import gdal_bridge

    if not isinstance(source_spec, dict):
        raise ValueError("图层源描述格式错误")
    raw_path = source_spec.get("path")
    layer_name = str(source_spec.get("layer") or "").strip()
    if not raw_path or not layer_name:
        raise ValueError("图层源路径或图层名称缺失")
    safe_path = data_transfer._safe_source(raw_path)
    cat = gdal_bridge.layers(str(safe_path))
    layer_meta = next((item for item in cat.get("layers", []) if item["name"] == layer_name), None)
    if layer_meta is None:
        raise ValueError(f"数据源中未找到图层：{layer_name}")
    raw_fids = source_spec.get("fids")
    fid_set = None
    if isinstance(raw_fids, list):
        fid_set = {
            int(x)
            for x in raw_fids
            if isinstance(x, (int, str)) and not isinstance(x, bool) and str(x).strip().isdigit()
        }
        if not fid_set:
            return []
    args = ["-skipfailures", "-f", "GeoJSON", "/vsistdout/", str(safe_path), layer_name]
    if bbox is not None and len(bbox) == 4:
        w, s, e, n = bbox
        args += ["-spat", str(w), str(s), str(e), str(n), "-spat_srs", "EPSG:4326"]
    fid_field = str(layer_meta.get("fidField") or "").strip()
    if fid_set and len(fid_set) <= 200 and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", fid_field):
        in_list = ",".join(str(v) for v in sorted(fid_set))
        args += ["-where", f"{fid_field} IN ({in_list})"]
    args += [
        "-t_srs",
        "EPSG:4326",
        "-preserve_fid",
        "-select",
        "",
        "-lco",
        "RFC7946=YES",
        "-lco",
        "COORDINATE_PRECISION=6",
    ]
    payload = gdal_bridge.text_json(
        "ogr2ogr.exe", *args, timeout=120, limit=256 * 1024 * 1024, allow_invalid_utf8=True
    )
    if payload.get("type") != "FeatureCollection":
        raise ValueError("源图层几何读取格式无效")
    feats = payload.get("features") or []
    if not isinstance(feats, list):
        raise ValueError("源图层要素列表无效")
    if fid_set is not None:
        filtered = []
        for f in feats:
            fid = f.get("id")
            if isinstance(fid, (int, str)) and not isinstance(fid, bool):
                try:
                    if int(fid) in fid_set:
                        filtered.append(f)
                except ValueError:
                    pass
        return filtered
    return feats


def select_spatial(data, cancel=None, progress=None, *, edit_geometry=None, conditions=None):
    try:
        from shapely.geometry import shape
        from shapely.strtree import STRtree
        from shapely import make_valid
    except ImportError as exc:
        raise ValueError("当前 Python 未安装 Shapely，无法执行空间关系判断") from exc
    if not isinstance(data, dict):
        raise ValueError("请求格式错误")
    target = data.get("target")
    reference = data.get("reference")
    target_source = data.get("targetSource")
    reference_source = data.get("referenceSource")
    relation = str(data.get("relation", "intersects"))
    crs = str(data.get("crs", "EPSG:4326")).upper()
    if crs not in {"EPSG:4326", "EPSG:3857"}:
        raise ValueError("不支持的空间查询坐标系")
    if relation not in {"intersects", "contains", "within", "touches", "overlaps", "disjoint"}:
        raise ValueError("不支持的空间关系")

    if target_source:
        fast_res = _fast_select_with_gdal(data, cancel=cancel, progress=progress, edit_geometry=edit_geometry, conditions=conditions)
        if fast_res is not None:
            return fast_res
        if edit_geometry:
            raise ValueError("空间选择所需的 GDAL 运行时不可用")

    using_source = bool(target_source or reference_source)
    if reference_source:
        reference = _load_source_features(reference_source)
        if edit_geometry:
            ref_delta=edit_geometry[1]
            shadow=set(ref_delta.get("shadow", []))
            reference=[feature for feature in reference if str(feature.get("id")) not in shadow]+ref_delta.get("features", [])
    elif not isinstance(reference, list):
        raise ValueError("目标和参考图层必须为要素数组")

    ref_bbox = _wgs84_bounds_of_features(reference) if (target_source and relation != "disjoint") else None
    if target_source:
        if not reference:
            if relation != "disjoint":
                return {"indices": [], "fids": [], "rows": [], "matched": 0, "checked": 0,
                        "reference": 0, "relation": relation, "crs": crs}
            target = _load_source_features(target_source, bbox=None)
        else:
            target = _load_source_features(target_source, bbox=ref_bbox)
    elif not isinstance(target, list):
        raise ValueError("目标和参考图层必须为要素数组")

    if not using_source:
        if len(target) > 1000 or len(reference) > 1000 or len(target) * len(reference) > 100000:
            raise ValueError("交互查询最多1000条/图层且不超过10万次比较，请先过滤图层")

    def geom(feature, repair=False):
        if not isinstance(feature, dict):
            raise ValueError("无效要素")
        g = feature.get("geometry")
        if g is None:
            return None
        try:
            if crs == "EPSG:3857":
                g = _project_geometry(g)
            obj = shape(g)
            if not obj.is_valid:
                if repair:
                    obj = make_valid(obj)
                else:
                    raise ValueError("存在无效几何，请先质检修复")
            return obj
        except (TypeError, KeyError, ValueError) as ex:
            if repair:
                return None
            raise ValueError("无法解析要素几何：" + str(ex)) from ex

    subjects = [geom(f, repair=using_source) for f in target]
    refs = [g for g in (geom(f, repair=using_source) for f in reference) if g is not None and not g.is_empty]
    if conditions:
        return _select_inline_conditions(subjects,refs,conditions,cancel)
    matches = []
    matched_fids = []
    if refs and (using_source or len(subjects) * len(refs) > 256):
        tree = STRtree(refs)
        for i, subject in enumerate(subjects):
            if cancel and cancel.is_set():
                raise SpatialCancelled()
            if subject is None or subject.is_empty:
                continue
            if relation == "disjoint":
                hit = len(tree.query(subject, predicate="intersects")) == 0
            else:
                hit = len(tree.query(subject, predicate=relation)) > 0
            if hit:
                matches.append(i)
                fid = target[i].get("id")
                if isinstance(fid, (int, str)) and not isinstance(fid, bool):
                    try:
                        matched_fids.append(int(fid))
                    except ValueError:
                        pass
    else:
        for i, subject in enumerate(subjects):
            if cancel and cancel.is_set():
                raise SpatialCancelled()
            if subject is None or subject.is_empty:
                continue
            if relation == "disjoint":
                match = all(subject.disjoint(other) for other in refs)
            else:
                match = any(getattr(subject, relation)(other) for other in refs)
            if match:
                matches.append(i)
                fid = target[i].get("id")
                if isinstance(fid, (int, str)) and not isinstance(fid, bool):
                    try:
                        matched_fids.append(int(fid))
                    except ValueError:
                        pass
    return {"indices": matches, "fids": matched_fids,
            "rows": [{"id": fid, "properties": {"原始FID": fid}} for fid in matched_fids[:200]],
            "matched": len(matches), "checked": len(subjects),
            "reference": len(refs), "relation": relation, "crs": crs}


def _select_inline_conditions(subjects,refs,conditions,cancel):
    from shapely.strtree import STRtree

    def check_cancel():
        if cancel and cancel.is_set():raise SpatialCancelled()

    indices=[i for i,g in enumerate(subjects) if g is not None and not g.is_empty]
    geometries=[subjects[i] for i in indices]
    distance=None
    crs_name=None
    if conditions.metres is not None:
        gdal=_get_gdal()
        if not gdal or not conditions.epsg:
            raise ValueError("本地图形距离选择需要输入投影 EPSG 编号")
        wgs=projection=transform=None
        try:
            wgs=_spatial_srs(gdal,4326);projection=_spatial_srs(gdal,conditions.epsg)
            distance=_planar_distance(gdal,projection,conditions.metres)
            transform=_spatial_transform(gdal,wgs,projection)
            def project(shapes):
                result=[]
                for geometry in shapes:
                    check_cancel()
                    result.append(_transform_shapely_geom(geometry,transform,gdal,strict=True))
                return result
            refs=project(refs)
            geometries=project(geometries)
            crs_name=(gdal.OSRGetName(projection) or b"").decode("utf-8")
        finally:
            if transform:gdal.OCTDestroyCoordinateTransformation(transform)
            if projection:gdal.OSRDestroySpatialReference(projection)
            if wgs:gdal.OSRDestroySpatialReference(wgs)
    tree=STRtree(refs);matches=[]
    for start in range(0,len(geometries),512):
        check_cancel()
        matches.extend(indices[start+i] for i in conditions.matches(tree,geometries[start:start+512],distance))
    return {"indices":matches,"checked":len(indices),"reference":len(refs),"calculationCrs":crs_name}
