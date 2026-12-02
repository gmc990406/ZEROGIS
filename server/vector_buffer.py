"""Safe buffer into a new GeoPackage through GDAL's structured vector buffer.

The distance is a finite positive number in the source CRS linear unit.
Geographic coordinates are refused. A projected CRS is accepted only when both
Cartesian axes carry the same LENGTHUNIT in the dataset definition. The
distance is never rescaled and is never assumed to be metres.

The source stays read-only. Existing files are not overwritten. SHP and GDB
are not written. Arguments are a fixed argv vector: no user SQL and no shell.
"""
from __future__ import annotations

import json
import math
import os
import re
import secrets
from pathlib import Path

import gdal_bridge
import local_files
import source_inspect
import vector_convert

MAX_FEATURES = 5000
MAX_DISTANCE = 1_000_000
MAX_BUFFER_BYTES = 64 * 1024 * 1024
MAX_CHECK_BYTES = 2 * 1024 * 1024
QUADRANT_SEGMENTS = 8
ENDCAP_STYLE = "round"
JOIN_STYLE = "round"
SIDE = "both"
_DISTANCE = re.compile(r"^(?:0\.[0-9]{1,8}|[1-9][0-9]{0,6}(?:\.[0-9]{1,8})?)$")
_LENGTH_UNIT = re.compile(r'LENGTHUNIT\["([^"\\]{1,80})",\s*([0-9]+(?:\.[0-9]+)?)\]')
_CARTESIAN = "CS[Cartesian,2]"
_FORBIDDEN_ARGV = ("-sql", "--sql", "--overwrite", "--update", "--append", "--upsert")
_POLYGONAL = frozenset({"Polygon", "MultiPolygon"})
_SOURCE_GEOMS = frozenset({
    "Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon",
    "3D Point", "3D MultiPoint", "3D LineString", "3D MultiLineString",
    "3D Polygon", "3D MultiPolygon",
})


def distance_token(value):
    """Return the exact decimal passed to GDAL. Rejects zero, negatives and NaN."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("缓冲距离必须是有限正数")
    number = float(value)
    if not math.isfinite(number) or number <= 0 or number > MAX_DISTANCE:
        raise ValueError("缓冲距离必须是大于 0 且不超过 1000000 的有限数值")
    text = f"{number:.8f}".rstrip("0").rstrip(".")
    if not _DISTANCE.fullmatch(text):
        raise ValueError("缓冲距离无法安全传递")
    if abs(float(text) - number) > 1e-8:
        raise ValueError("缓冲距离小数位过多")
    return text


def authorize_output(params):
    """Return the exclusive new GeoPackage path. Does not create it."""
    name = params.get("name")
    if not isinstance(name, str) or Path(name).suffix.lower() != ".gpkg":
        raise ValueError("缓冲区只写出新的 GeoPackage，不写出 SHP 或 GDB")
    if params.get("format") not in (None, "gpkg"):
        raise ValueError("缓冲区只写出 GeoPackage")
    forwarded = dict(params)
    forwarded["format"] = "gpkg"
    return vector_convert.authorize_output(forwarded)


def _require_engine():
    if not gdal_bridge.available():
        raise ValueError("本机 GDAL 引擎不可用，不能计算缓冲区")
    if not (gdal_bridge.GDAL_BIN / "gdal.exe").is_file():
        raise ValueError("本机 GDAL 没有结构化缓冲区命令")


def _layer_token(layer):
    if not isinstance(layer, str) or not layer or layer.startswith("-") or len(layer) > 300:
        raise ValueError("图层名称无效")
    if any(ord(ch) < 32 for ch in layer):
        raise ValueError("图层名称无效")
    return layer


def _summary(source, cancel):
    source_inspect._cancelled(cancel)
    with gdal_bridge.cancel_scope(cancel):
        source_inspect._cancelled(cancel)
        try:
            return gdal_bridge.text_json(
                "ogrinfo.exe", "-ro", "-so", "-al", "-json", str(source),
                timeout=40, limit=6 * 1024 * 1024)
        except gdal_bridge.GdalAborted as ex:
            raise source_inspect.SourceCancelled() from ex


def _primary(entry):
    geometry = entry.get("geometryFields") if isinstance(entry, dict) else None
    if not isinstance(geometry, list) or len(geometry) != 1 or not isinstance(geometry[0], dict):
        raise ValueError("图层几何字段数量不是 1，不能安全缓冲")
    return geometry[0]


def _extent(entry):
    raw = _primary(entry).get("extent")
    if not isinstance(raw, list) or len(raw) != 4:
        raise ValueError("无法回读几何范围")
    values = []
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise ValueError("几何范围无效")
        number = float(item)
        if not math.isfinite(number):
            raise ValueError("几何范围无效")
        values.append(number)
    if values[0] > values[2] or values[1] > values[3]:
        raise ValueError("几何范围无效")
    return values


def _public_crs(crs):
    if not isinstance(crs, dict):
        return {"known": False, "authority": "", "code": None, "name": ""}
    code = crs.get("code")
    if isinstance(code, bool) or not isinstance(code, int):
        code = None
    return {
        "known": bool(crs.get("known")),
        "authority": str(crs.get("authority") or "")[:30],
        "code": code,
        "name": str(crs.get("name") or "")[:200],
    }


def prove_linear_unit(coordinate_system):
    """Prove a projected Cartesian LENGTHUNIT from the dataset itself.

    A unit name of metre is reported only when the CRS definition says so.
    EPSG codes are not used as a substitute for that definition.
    """
    if not isinstance(coordinate_system, dict):
        raise ValueError("无法证明坐标系，已拒绝缓冲")
    proj = coordinate_system.get("projjson")
    if not isinstance(proj, dict):
        raise ValueError("无法证明坐标系，已拒绝缓冲")
    crs_type = proj.get("type")
    if crs_type != "ProjectedCRS":
        raise ValueError("地理经纬度坐标系不能直接缓冲")
    cs = proj.get("coordinate_system")
    if not isinstance(cs, dict) or cs.get("subtype") != "Cartesian":
        raise ValueError("投影坐标系缺少可证明的笛卡尔线性坐标轴")
    axes = cs.get("axis")
    if not isinstance(axes, list) or len(axes) < 2:
        raise ValueError("投影坐标系缺少可证明的线性单位")
    names = []
    for axis in axes[:2]:
        if not isinstance(axis, dict):
            raise ValueError("投影坐标系轴定义无效")
        unit = axis.get("unit")
        if isinstance(unit, dict):
            if unit.get("type") != "LinearUnit":
                raise ValueError("投影坐标系轴不是线性单位")
            unit_name = unit.get("name")
        else:
            unit_name = unit
        if not isinstance(unit_name, str) or not unit_name or len(unit_name) > 80:
            raise ValueError("投影坐标系没有可证明的线性单位")
        names.append(unit_name)
    if names[0] != names[1]:
        raise ValueError("投影坐标系两个轴的线性单位不一致")
    wkt = coordinate_system.get("wkt")
    if not isinstance(wkt, str) or _CARTESIAN not in wkt:
        raise ValueError("无法从坐标系定义证明线性单位")
    block = wkt[wkt.rfind(_CARTESIAN):]
    for marker in ("USAGE[", "ID[", "REMARK["):
        pos = block.find(marker)
        if pos > 0:
            block = block[:pos]
    if "ANGLEUNIT[" in block:
        raise ValueError("投影坐标轴含角度单位，不能作为缓冲距离单位")
    found = _LENGTH_UNIT.findall(block)
    if len(found) < 2:
        raise ValueError("投影坐标系没有两个可证明的线性单位")
    parsed = []
    for unit_name, factor_text in found[:2]:
        factor = float(factor_text)
        if not math.isfinite(factor) or factor <= 0:
            raise ValueError("线性单位换算系数无效")
        parsed.append((unit_name, factor))
    if parsed[0][0] != parsed[1][0] or abs(parsed[0][1] - parsed[1][1]) > 1e-9:
        raise ValueError("投影坐标系两个轴的线性单位不一致")
    if parsed[0][0] != names[0]:
        raise ValueError("坐标轴单位名称与线性单位定义不一致")
    return {
        "name": parsed[0][0],
        "conversionFactorToMetre": parsed[0][1],
        "proven": True,
        "assumedMetres": False,
    }


def read_source(source, layer, cancel=None):
    _layer_token(layer)
    summary = _summary(source, cancel)
    entry = source_inspect._ogr_layer(summary, layer)
    count = source_inspect._count(entry.get("featureCount"))
    if count is None:
        raise ValueError("无法确认源要素数量，不能做缓冲区")
    if count < 1:
        raise ValueError("图层没有要素，不能缓冲")
    if count > MAX_FEATURES:
        raise ValueError("缓冲区本批只支持不超过 5000 个要素的图层")
    primary = _primary(entry)
    geometry = str(primary.get("type") or "")
    if geometry not in _SOURCE_GEOMS:
        raise ValueError("该几何类型不能做缓冲区")
    unit = prove_linear_unit(primary.get("coordinateSystem"))
    crs, geometry_name = source_inspect._crs(entry)
    extent = _extent(entry)
    return {
        "summary": summary,
        "entry": entry,
        "featureCount": count,
        "geometry": geometry_name or geometry,
        "crs": crs,
        "extent": extent,
        "linearUnit": unit,
        "fields": source_inspect._fields(entry),
    }


def _source_stamp(path):
    path = Path(path)
    candidates = []
    if path.is_dir():
        candidates.extend(item for item in path.rglob("*") if item.is_file())
    else:
        candidates.append(path)
        for extra in (Path(str(path) + "-wal"), Path(str(path) + "-shm"), Path(str(path) + "-journal")):
            if extra.exists():
                candidates.append(extra)
        if path.suffix.lower() == ".shp":
            candidates.extend(item for item in path.parent.glob(path.stem + ".*") if item.is_file())
    stamp = []
    seen = set()
    for item in candidates:
        key = os.path.normcase(str(item))
        if key in seen or not item.is_file():
            continue
        seen.add(key)
        stat = item.stat()
        stamp.append((key, stat.st_size, stat.st_mtime_ns))
    stamp.sort()
    return tuple(stamp)


def _assert_extent(source_extent, output_extent, distance):
    number = float(distance)
    deltas = (
        source_extent[0] - output_extent[0],
        source_extent[1] - output_extent[1],
        output_extent[2] - source_extent[2],
        output_extent[3] - source_extent[3],
    )
    tolerance = max(0.05, number * 0.02)
    checked = []
    for delta in deltas:
        if not math.isfinite(delta) or abs(delta - number) > tolerance:
            raise ValueError("缓冲范围与距离不一致")
        checked.append(delta)
    return checked


def _areas(path, layer, *, allow_zero=False):
    quoted = vector_convert._quote_ident(layer, 300)
    sql = "SELECT OGR_GEOM_AREA AS buf_area FROM " + quoted
    payload = gdal_bridge.text_json(
        "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/",
        "-dialect", "OGRSQL", "-sql", sql, str(path),
        timeout=90, limit=8 * 1024 * 1024)
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise ValueError("无法回读缓冲面积")
    raw = payload.get("features")
    if not isinstance(raw, list):
        raise ValueError("无法回读缓冲面积")
    if len(raw) > MAX_FEATURES:
        raise ValueError("缓冲区本批只支持不超过 5000 个要素的图层")
    areas = []
    for feature in raw:
        if not isinstance(feature, dict):
            raise ValueError("缓冲结果要素无效")
        props = feature.get("properties") if isinstance(feature.get("properties"), dict) else {}
        value = props.get("buf_area")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("缓冲结果面积无效")
        number = float(value)
        if not math.isfinite(number) or number < 0 or (number == 0 and not allow_zero):
            raise ValueError("缓冲结果面积无效")
        areas.append(number)
    return areas


def _run(args):
    if any(item in _FORBIDDEN_ARGV for item in args):
        raise ValueError("缓冲区参数包含被禁止的写入或 SQL 选项")
    gdal_bridge.run("gdal.exe", *args, timeout=180, limit=1024 * 1024)


def _invalid_count(path):
    size = path.stat().st_size
    if size > MAX_CHECK_BYTES:
        raise ValueError("几何检查结果过大")
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise ValueError("几何检查结果无法读取")
    features = payload.get("features")
    if not isinstance(features, list):
        raise ValueError("几何检查结果无法读取")
    return len(features)


def _guard_size(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("GDAL 未生成缓冲区成果")
    size = path.stat().st_size
    if size < 32 or size > MAX_BUFFER_BYTES:
        raise ValueError("缓冲区成果为空或超过 64 MiB 安全上限")
    return size


def buffer(params, cancel=None, progress=None):
    def pulse(percent, message):
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if progress:
            progress(percent, message)

    created = []
    staging = []
    ok = False
    try:
        pulse(12, "正在校验缓冲参数")
        _require_engine()
        token = distance_token(params["distance"])
        _fmt, source, target = authorize_output(params)
        layer = _layer_token(params["layer"])
        stamp = _source_stamp(source)
        pulse(28, "正在证明坐标系和距离单位")
        facts = read_source(source, layer, cancel)
        source_areas = _areas(source, layer, allow_zero=True)
        if len(source_areas) != facts["featureCount"]:
            raise ValueError("源面积数量与要素数量不一致，已停止缓冲")
        raw = target.with_name("." + target.stem + "." + secrets.token_hex(8) + ".partial.gpkg")
        typed = target.with_name("." + target.stem + "." + secrets.token_hex(8) + ".typed.gpkg")
        report = target.with_name("." + target.stem + "." + secrets.token_hex(8) + ".validity.geojson")
        staging.extend((raw, typed, report))
        try:
            with gdal_bridge.cancel_scope(cancel):
                if cancel is not None and cancel.is_set():
                    raise source_inspect.SourceCancelled()
                pulse(46, "正在调用 GDAL 缓冲区")
                _run([
                    "vector", "buffer",
                    "--input", str(source),
                    "--output", str(raw),
                    "--distance", token,
                    "--input-layer", layer,
                    "--output-layer", layer,
                    "--output-format", "GPKG",
                    "--endcap-style", ENDCAP_STYLE,
                    "--join-style", JOIN_STYLE,
                    "--quadrant-segments", str(QUADRANT_SEGMENTS),
                    "--side", SIDE,
                    "--quiet",
                ])
                _guard_size(raw)
                pulse(68, "正在核对几何类型")
                _run([
                    "vector", "set-geom-type",
                    "--input", str(raw),
                    "--output", str(typed),
                    "--input-layer", layer,
                    "--output-layer", layer,
                    "--output-format", "GPKG",
                    "--geometry-type", "MULTIPOLYGON",
                    "--quiet",
                ])
                vector_convert._purge(raw)
                _guard_size(typed)
                pulse(82, "正在回读面积和有效性")
                _run([
                    "vector", "check-geometry",
                    "--input", str(typed),
                    "--input-layer", layer,
                    "--output", str(report),
                    "--output-format", "GeoJSON",
                    "--quiet",
                ])
                invalid = _invalid_count(report)
                vector_convert._purge(report)
                if invalid:
                    raise ValueError("缓冲结果包含无效几何")
                if _source_stamp(source) != stamp:
                    raise ValueError("缓冲区写动了源数据，已删除成果")
                length = vector_convert._publish(typed, target)
                created.append(target)
        except gdal_bridge.GdalAborted as ex:
            raise source_inspect.SourceCancelled() from ex
        output = vector_convert._reopen(target, layer, cancel)
        output_summary = _summary(target, cancel)
        output_entry = source_inspect._ogr_layer(output_summary, output["layer"])
        output_geometry = str(_primary(output_entry).get("type") or "")
        if output_geometry not in _POLYGONAL:
            raise ValueError("缓冲结果不是面")
        output_unit = prove_linear_unit(_primary(output_entry).get("coordinateSystem"))
        if output_unit["name"] != facts["linearUnit"]["name"]:
            raise ValueError("缓冲结果的距离单位与源图层不一致")
        if vector_convert._crs_key(output["crs"]) != vector_convert._crs_key(facts["crs"]):
            raise ValueError("缓冲结果坐标系与源图层不一致")
        if output["featureCount"] != facts["featureCount"]:
            raise ValueError("缓冲结果要素数量与源图层不一致")
        areas = _areas(target, output["layer"])
        if len(areas) != facts["featureCount"]:
            raise ValueError("缓冲结果面积数量与要素数量不一致")
        if sum(areas) <= sum(source_areas):
            raise ValueError("缓冲结果面积没有按正距离扩大")
        deltas = _assert_extent(facts["extent"], _extent(output_entry), token)
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if _source_stamp(source) != stamp:
            raise ValueError("缓冲区写动了源数据，已删除成果")
        payload = {
            "synthetic": False,
            "readOnlySource": True,
            "verified": True,
            "engine": "GDAL/OGR",
            "algorithm": "gdal vector buffer",
            "assumedMetres": False,
            "distance": token,
            "distanceValue": float(token),
            "linearUnit": facts["linearUnit"],
            "quadrantSegments": QUADRANT_SEGMENTS,
            "endcapStyle": ENDCAP_STYLE,
            "joinStyle": JOIN_STYLE,
            "side": SIDE,
            "name": target.name,
            "path": str(target),
            "bytes": length,
            "format": "gpkg",
            "crs": vector_convert._crs_token("gpkg", output),
            "sourcePath": str(source),
            "sourceLayer": layer,
            "sourceCrs": _public_crs(facts["crs"]),
            "sourceGeometry": facts["geometry"],
            "sourceFeatureCount": facts["featureCount"],
            "sourceAreaMin": min(source_areas),
            "sourceAreaMax": max(source_areas),
            "featureCount": output["featureCount"],
            "geometry": output_geometry,
            "areaMin": min(areas),
            "areaMax": max(areas),
            "extentDelta": deltas,
            "invalidCount": 0,
            "valid": True,
            "fields": output["fields"],
            "fieldCount": output["fieldCount"],
            "output": {
                "path": output["path"],
                "layer": output["layer"],
                "featureCount": output["featureCount"],
                "fields": output["fields"],
                "fieldCount": output["fieldCount"],
                "crs": _public_crs(output["crs"]),
                "geometry": output_geometry,
                "driver": output.get("driver") or "",
                "engine": "GDAL/OGR",
                "synthetic": False,
                "areaMin": min(areas),
                "areaMax": max(areas),
                "linearUnit": output_unit,
            },
        }
        ok = True
        return payload
    finally:
        for path in staging:
            vector_convert._purge(path)
        if not ok:
            for path in created:
                vector_convert._purge(path)
