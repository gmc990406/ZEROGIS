"""Intersect two authorized vector layers into a new GeoPackage.

The operation is GDAL 3.12 ``vector layer-algebra intersection``. Arguments are
a fixed argv vector: no shell, no user SQL, and no where-clause. Field names
and layer names come only from OGR metadata. When attributes are kept, every
output name gets an explicit prefix (``a_`` or ``b_``) so identical source
names cannot collide. A caller may instead pass a metadata whitelist.

Both spatial references must already be complete and strictly the same.
Nothing is reprojected. Geographic and projected datasets are accepted only
when the two definitions match. The sources stay read-only. Existing files
are not overwritten. SHP and GDB are not written.
"""
from __future__ import annotations

import json
import math
import os
import secrets
from pathlib import Path

import gdal_bridge
import source_inspect
import vector_convert

MAX_FEATURES = 5000
MAX_PAIRS = 25000
MAX_OUTPUT_BYTES = 64 * 1024 * 1024
MAX_CHECK_BYTES = 2 * 1024 * 1024
OUTPUT_LAYER = "intersection"
INPUT_PREFIX = "a_"
METHOD_PREFIX = "b_"
ALGORITHM = "gdal vector layer-algebra intersection"
_POINT = frozenset({"Point", "MultiPoint"})
_LINE = frozenset({"LineString", "MultiLineString"})
_POLY = frozenset({"Polygon", "MultiPolygon"})
_FAMILY = {name: "point" for name in _POINT} | {name: "line" for name in _LINE} | {name: "poly" for name in _POLY}
_OUTPUT = {
    "point": ("MULTIPOINT", _POINT),
    "line": ("MULTILINESTRING", _LINE),
    "poly": ("MULTIPOLYGON", _POLY),
}
_FORBIDDEN_ARGV = (
    "-sql", "--sql", "--where", "-where", "--overwrite", "--update", "--append",
    "--upsert", "--overwrite-layer", "-t_srs", "--t_srs", "--dst-crs",
)
_RANK = {"point": 0, "line": 1, "poly": 2}


def _require_engine():
    if not gdal_bridge.available():
        raise ValueError("本机 GDAL 引擎不可用，不能计算相交")
    if not (gdal_bridge.GDAL_BIN / "gdal.exe").is_file():
        raise ValueError("本机 GDAL 没有结构化相交命令")


def _layer_token(layer):
    if not isinstance(layer, str) or not layer or layer.startswith("-") or len(layer) > 300:
        raise ValueError("图层名称无效")
    if any(ord(ch) < 32 or ch in "\"';" for ch in layer):
        raise ValueError("图层名称无效")
    return layer


def _field_token(name):
    if not isinstance(name, str) or not name or name.startswith("-") or len(name) > 200:
        raise ValueError("字段名无法安全传递")
    if any(ord(ch) < 32 or ch in "\"';" for ch in name):
        raise ValueError("字段名无法安全传递")
    return name


def authorize_output(params):
    """Return both read-only sources and the exclusive new GeoPackage."""
    name = params.get("name")
    if not isinstance(name, str) or Path(name).suffix.lower() != ".gpkg":
        raise ValueError("相交只写出新的 GeoPackage，不写出 SHP 或 GDB")
    if params.get("format") not in (None, "gpkg"):
        raise ValueError("相交只写出 GeoPackage")
    forwarded = dict(params)
    forwarded["format"] = "gpkg"
    _fmt, source, target = vector_convert.authorize_output(forwarded)
    method = source_inspect.authorize_read(params.get("methodPath"))
    same = os.path.normcase(str(method)) == os.path.normcase(str(target))
    if same or source_inspect._inside(target, method):
        raise ValueError("相交成果不能写入数据源内部")
    return source, method, target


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
        raise ValueError("图层几何字段数量不是 1，不能安全相交")
    return geometry[0]


def _axis_unit(axis):
    if not isinstance(axis, dict):
        raise ValueError("空间参考不完整，不能做相交")
    unit = axis.get("unit")
    if isinstance(unit, dict):
        name = unit.get("name")
    else:
        name = unit
    if not isinstance(name, str) or not name or len(name) > 80:
        raise ValueError("空间参考不完整，不能做相交")
    if any(ord(ch) < 32 for ch in name):
        raise ValueError("空间参考不完整，不能做相交")
    return name.casefold()


def crs_identity(coordinate_system):
    """Prove a complete horizontal CRS. Missing axes or units are rejected."""
    if not isinstance(coordinate_system, dict):
        raise ValueError("空间参考不存在或不完整，不能做相交")
    wkt = coordinate_system.get("wkt")
    proj = coordinate_system.get("projjson")
    if not isinstance(wkt, str) or len(wkt.strip()) < 16 or not isinstance(proj, dict):
        raise ValueError("空间参考不存在或不完整，不能做相交")
    crs_type = proj.get("type")
    if crs_type not in ("ProjectedCRS", "GeographicCRS"):
        raise ValueError("空间参考不完整，不能做相交")
    system = proj.get("coordinate_system")
    axes = system.get("axis") if isinstance(system, dict) else None
    if not isinstance(axes, list) or len(axes) < 2:
        raise ValueError("空间参考不完整，不能做相交")
    units = (_axis_unit(axes[0]), _axis_unit(axes[1]))
    if units[0] != units[1]:
        raise ValueError("空间参考两个轴的单位不一致，不能做相交")
    folded = wkt.casefold()
    if units[0] not in folded:
        raise ValueError("空间参考单位无法从坐标系定义证明")
    ident = proj.get("id") if isinstance(proj.get("id"), dict) else {}
    authority = str(ident.get("authority") or "")
    code = ident.get("code")
    if isinstance(code, str) and code.isdecimal():
        code = int(code)
    if isinstance(code, bool) or not isinstance(code, int):
        code = None
    if code is None and not str(proj.get("name") or "").strip():
        raise ValueError("空间参考不存在或不完整，不能做相交")
    return (crs_type, authority.casefold(), code, units, " ".join(wkt.split()))


def assert_same_crs(left, right):
    """Reject missing, incomplete, or unequal definitions. Never reproject."""
    if left[0] != right[0] or left[3] != right[3]:
        raise ValueError("两边空间参考不一致，已拒绝相交")
    if left[2] is not None and right[2] is not None:
        if left[1] != right[1] or left[2] != right[2]:
            raise ValueError("两边空间参考不一致，已拒绝相交")
        return
    if left[4] != right[4]:
        raise ValueError("两边空间参考不一致，已拒绝相交")


def _family(geometry):
    text = str(geometry or "")
    if text.startswith("3D ") or text.startswith("Measured ") or "Curve" in text or "Circular" in text:
        raise ValueError("该几何类型不能做相交")
    family = _FAMILY.get(text)
    if family is None:
        raise ValueError("该几何类型不能做相交")
    return family


def resolve_output(left_geometry, right_geometry):
    """Legal intersection dimension is the lower of the two inputs.

    Line×line is rejected because the same pair can yield both points and lines.
    Polygon×polygon is Polygon or MultiPolygon.
    """
    left = _family(left_geometry)
    right = _family(right_geometry)
    if left == "line" and right == "line":
        raise ValueError("线与线相交会同时产生点和线，本批明确拒绝")
    kind = "point" if min(_RANK[left], _RANK[right]) == 0 else "line" if min(_RANK[left], _RANK[right]) == 1 else "poly"
    return kind, _OUTPUT[kind]


def enforce_limits(left_count, right_count):
    if left_count > MAX_FEATURES or right_count > MAX_FEATURES:
        raise ValueError("相交本批只支持每侧不超过 5000 个要素")
    product = left_count * right_count
    if product > MAX_PAIRS:
        raise ValueError("两边要素数量的乘积超过 25000，已拒绝以避免相交组合爆炸")
    return product


def _attribute_fields(entry):
    fields = source_inspect._fields(entry)
    seen = set()
    for item in fields:
        name = _field_token(item["name"])
        if name in seen:
            raise ValueError("源图层存在重复字段名，不能安全相交")
        seen.add(name)
    return fields


def _whitelist(fields, chosen, role):
    if chosen is None:
        return list(fields)
    if not isinstance(chosen, list) or not chosen:
        raise ValueError(role + "字段白名单无效")
    by_name = {item["name"]: item for item in fields}
    selected = []
    seen = set()
    for item in chosen:
        if not isinstance(item, dict):
            raise ValueError(role + "字段白名单无效")
        source = _field_token(item.get("source"))
        if source not in by_name:
            raise ValueError(role + "字段不在图层元数据中")
        if source in seen:
            raise ValueError(role + "字段重复")
        seen.add(source)
        selected.append(by_name[source])
    return selected


def field_plan(left_fields, right_fields, input_fields, method_fields):
    """Prefix every kept attribute. Names are metadata fields, never expressions."""
    left = _whitelist(left_fields, input_fields, "输入")
    right = _whitelist(right_fields, method_fields, "叠加")
    plan = []
    used = set()
    for side, prefix, rows in (("input", INPUT_PREFIX, left), ("method", METHOD_PREFIX, right)):
        for item in rows:
            output = prefix + item["name"]
            if len(output) > 200 or output.casefold() in used:
                raise ValueError("加前缀后字段名无法安全写出")
            used.add(output.casefold())
            plan.append({
                "side": side,
                "source": item["name"],
                "name": output,
                "type": item["type"],
            })
    return plan


def read_side(source, layer, cancel=None):
    layer = _layer_token(layer)
    summary = _summary(source, cancel)
    entry = source_inspect._ogr_layer(summary, layer)
    count = source_inspect._count(entry.get("featureCount"))
    if count is None:
        raise ValueError("无法确认源要素数量，不能做相交")
    if count < 1:
        raise ValueError("图层没有要素，不能做相交")
    primary = _primary(entry)
    geometry = str(primary.get("type") or "")
    _family(geometry)
    identity = crs_identity(primary.get("coordinateSystem"))
    crs, geometry_name = source_inspect._crs(entry)
    return {
        "entry": entry,
        "featureCount": count,
        "geometry": geometry_name or geometry,
        "crs": crs,
        "identity": identity,
        "fields": _attribute_fields(entry),
        "horizontalUnit": identity[3][0],
    }


def prepare(params, cancel=None):
    """Validate both sides. Does not create an output file."""
    _require_engine()
    source, method, target = authorize_output(params)
    layer = _layer_token(params["layer"])
    method_layer = _layer_token(params["methodLayer"])
    left = read_side(source, layer, cancel)
    right = read_side(method, method_layer, cancel)
    assert_same_crs(left["identity"], right["identity"])
    family, (gdal_type, accepted) = resolve_output(left["geometry"], right["geometry"])
    product = enforce_limits(left["featureCount"], right["featureCount"])
    plan = field_plan(
        left["fields"], right["fields"], params.get("inputFields"), params.get("methodFields"))
    return {
        "source": source,
        "method": method,
        "target": target,
        "layer": layer,
        "methodLayer": method_layer,
        "left": left,
        "right": right,
        "family": family,
        "gdalType": gdal_type,
        "accepted": accepted,
        "pairProduct": product,
        "plan": plan,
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


def _run(args):
    if any(item in _FORBIDDEN_ARGV for item in args):
        raise ValueError("相交参数包含被禁止的写入或 SQL 选项")
    gdal_bridge.run("gdal.exe", *args, timeout=180, limit=1024 * 1024)


def _guard_size(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("GDAL 未生成相交成果")
    size = path.stat().st_size
    if size < 32 or size > MAX_OUTPUT_BYTES:
        raise ValueError("相交成果为空或超过 64 MiB 安全上限")
    return size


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


def _check_geometry(dataset, layer, report):
    _run([
        "vector", "check-geometry",
        "--input", str(dataset),
        "--input-layer", layer,
        "--output", str(report),
        "--output-format", "GeoJSON",
        "--quiet",
    ])
    invalid = _invalid_count(report)
    vector_convert._purge(report)
    return invalid


def _xy(point):
    if not isinstance(point, list) or len(point) < 2:
        raise ValueError("相交结果坐标无效")
    values = []
    for item in point[:2]:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise ValueError("相交结果坐标无效")
        number = float(item)
        if not math.isfinite(number):
            raise ValueError("相交结果坐标无效")
        values.append(number)
    return values


def _ring_area(ring):
    if not isinstance(ring, list) or len(ring) < 4:
        raise ValueError("相交结果环无效")
    # Shift to the first vertex. A raw shoelace on projected coordinates
    # near 1e7 cancels the fractional area.
    origin_x, origin_y = _xy(ring[0])
    total = 0.0
    for index in range(len(ring) - 1):
        x1, y1 = _xy(ring[index])
        x2, y2 = _xy(ring[index + 1])
        total += (x1 - origin_x) * (y2 - origin_y) - (x2 - origin_x) * (y1 - origin_y)
    return total / 2.0


def _planar_measure(geometry, family):
    if not isinstance(geometry, dict):
        raise ValueError("相交结果几何无效")
    kind = geometry.get("type")
    coords = geometry.get("coordinates")
    if family == "poly":
        polygons = []
        if kind == "Polygon":
            polygons = [coords]
        elif kind == "MultiPolygon":
            polygons = coords
        else:
            raise ValueError("相交结果不是面")
        if not isinstance(polygons, list) or not polygons:
            raise ValueError("相交结果不是面")
        area = 0.0
        for polygon in polygons:
            if not isinstance(polygon, list) or not polygon:
                raise ValueError("相交结果不是面")
            area += abs(_ring_area(polygon[0]))
            for hole in polygon[1:]:
                area -= abs(_ring_area(hole))
        if not math.isfinite(area) or area <= 0:
            raise ValueError("相交结果面积无效")
        return area
    if family == "line":
        lines = []
        if kind == "LineString":
            lines = [coords]
        elif kind == "MultiLineString":
            lines = coords
        else:
            raise ValueError("相交结果不是线")
        length = 0.0
        for line in lines:
            if not isinstance(line, list) or len(line) < 2:
                raise ValueError("相交结果不是线")
            for index in range(len(line) - 1):
                x1, y1 = _xy(line[index])
                x2, y2 = _xy(line[index + 1])
                length += math.hypot(x2 - x1, y2 - y1)
        if not math.isfinite(length) or length <= 0:
            raise ValueError("相交结果长度无效")
        return length
    if kind == "Point":
        _xy(coords)
        return 0.0
    if kind == "MultiPoint":
        if not isinstance(coords, list) or not coords:
            raise ValueError("相交结果不是点")
        for point in coords:
            _xy(point)
        return 0.0
    raise ValueError("相交结果几何类型无法回读")


def _fixed_measure(path, layer, column, geometry_name=None):
    """Read one geometry measure. The SQL text is a fixed template.

    Area uses the OGRSQL special field. GDAL 3.12 OGRSQL has no length
    special field, so length uses the built-in SQLite ST_Length on the
    geometry column reported by the finished dataset. Callers never supply
    the statement, the table, or the column.
    """
    if column not in ("ix_area", "ix_len"):
        raise ValueError("相交回读列无效")
    quoted = vector_convert._quote_ident(layer, 300)
    if column == "ix_area":
        sql = "SELECT OGR_GEOM_AREA AS ix_area FROM " + quoted
        dialect = "OGRSQL"
    else:
        if not isinstance(geometry_name, str) or not geometry_name:
            raise ValueError("相交结果缺少几何字段")
        geom = vector_convert._quote_ident(geometry_name, 200)
        sql = "SELECT ST_Length(" + geom + ") AS ix_len FROM " + quoted
        dialect = "SQLITE"
    payload = gdal_bridge.text_json(
        "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/",
        "-dialect", dialect, "-sql", sql, str(path),
        timeout=90, limit=8 * 1024 * 1024)
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise ValueError("无法回读相交度量")
    raw = payload.get("features")
    if not isinstance(raw, list):
        raise ValueError("无法回读相交度量")
    if len(raw) > MAX_FEATURES:
        raise ValueError("相交结果超过 5000 个要素")
    values = []
    for feature in raw:
        if not isinstance(feature, dict):
            raise ValueError("相交结果要素无效")
        props = feature.get("properties") if isinstance(feature.get("properties"), dict) else {}
        value = props.get(column)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("相交结果度量无效")
        number = float(value)
        if not math.isfinite(number) or number < 0:
            raise ValueError("相交结果度量无效")
        values.append(number)
    return values


def read_back(path, layer, family, geometry_name=None):
    """Re-read geometries from the finished dataset. No caller-supplied SQL."""
    payload = gdal_bridge.text_json(
        "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/", str(path), layer,
        timeout=90, limit=8 * 1024 * 1024)
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise ValueError("无法回读相交几何")
    raw = payload.get("features")
    if not isinstance(raw, list):
        raise ValueError("无法回读相交几何")
    if len(raw) > MAX_FEATURES:
        raise ValueError("相交结果超过 5000 个要素")
    geometries = []
    planar = []
    for feature in raw:
        if not isinstance(feature, dict):
            raise ValueError("相交结果要素无效")
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict):
            raise ValueError("相交结果存在空几何")
        planar.append(_planar_measure(geometry, family))
        if len(geometries) < 8:
            geometries.append({
                "type": geometry.get("type"),
                "coordinates": geometry.get("coordinates"),
            })
    ogr_values = []
    if family == "poly" and raw:
        ogr_values = _fixed_measure(path, layer, "ix_area")
    elif family == "line" and raw:
        ogr_values = _fixed_measure(path, layer, "ix_len", geometry_name)
    if ogr_values and len(ogr_values) != len(planar):
        raise ValueError("相交度量数量与要素数量不一致")
    for expected, actual in zip(planar, ogr_values):
        tolerance = max(0.001, abs(actual) * 1e-6)
        if abs(expected - actual) > tolerance:
            raise ValueError("相交几何回读与度量不一致")
    return {
        "featureCount": len(raw),
        "geometrySamples": geometries,
        "planar": planar,
        "ogrMeasure": ogr_values,
        "areaSum": sum(ogr_values) if family == "poly" else (0.0 if family == "poly" else None),
        "lengthSum": sum(ogr_values) if family == "line" else None,
    }


def _algebra_args(facts, raw):
    args = [
        "vector", "layer-algebra", "intersection",
        "--input", str(facts["source"]),
        "--method", str(facts["method"]),
        "--output", str(raw),
        "--input-layer", facts["layer"],
        "--method-layer", facts["methodLayer"],
        "--output-layer", OUTPUT_LAYER,
        "--output-format", "GPKG",
        "--geometry-type", facts["gdalType"],
        "--input-prefix", INPUT_PREFIX,
        "--method-prefix", METHOD_PREFIX,
        "--quiet",
    ]
    input_names = [item["source"] for item in facts["plan"] if item["side"] == "input"]
    method_names = [item["source"] for item in facts["plan"] if item["side"] == "method"]
    if facts["left"]["fields"] and len(input_names) == len(facts["left"]["fields"]):
        args.append("--all-input-field")
    elif input_names:
        for name in input_names:
            args.extend(["--input-field", name])
    else:
        args.append("--no-input-field")
    if facts["right"]["fields"] and len(method_names) == len(facts["right"]["fields"]):
        args.append("--all-method-field")
    elif method_names:
        for name in method_names:
            args.extend(["--method-field", name])
    else:
        args.append("--no-method-field")
    return args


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


def intersect(params, cancel=None, progress=None):
    def pulse(percent, message):
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if progress:
            progress(percent, message)

    created = []
    staging = []
    ok = False
    try:
        pulse(10, "正在校验相交参数")
        facts = prepare(params, cancel)
        source = facts["source"]
        method = facts["method"]
        target = facts["target"]
        stamp_source = _source_stamp(source)
        stamp_method = _source_stamp(method)
        token = secrets.token_hex(8)
        raw = target.with_name("." + target.stem + "." + token + ".ix.partial.gpkg")
        left_report = target.with_name("." + target.stem + "." + token + ".input.validity.geojson")
        right_report = target.with_name("." + target.stem + "." + token + ".method.validity.geojson")
        out_report = target.with_name("." + target.stem + "." + token + ".output.validity.geojson")
        staging.extend((raw, left_report, right_report, out_report))
        try:
            with gdal_bridge.cancel_scope(cancel):
                if cancel is not None and cancel.is_set():
                    raise source_inspect.SourceCancelled()
                pulse(28, "正在检查几何有效性")
                if _check_geometry(source, facts["layer"], left_report):
                    raise ValueError("输入图层包含无效几何，已拒绝相交")
                if _check_geometry(method, facts["methodLayer"], right_report):
                    raise ValueError("叠加图层包含无效几何，已拒绝相交")
                if _source_stamp(source) != stamp_source or _source_stamp(method) != stamp_method:
                    raise ValueError("相交检查写动了源数据，已停止")
                pulse(52, "正在计算几何交集")
                _run(_algebra_args(facts, raw))
                _guard_size(raw)
                pulse(74, "正在回读交集几何")
                if _check_geometry(raw, OUTPUT_LAYER, out_report):
                    raise ValueError("相交结果包含无效几何")
                if _source_stamp(source) != stamp_source or _source_stamp(method) != stamp_method:
                    raise ValueError("相交写动了源数据，已删除成果")
                length = vector_convert._publish(raw, target)
                created.append(target)
        except gdal_bridge.GdalAborted as ex:
            raise source_inspect.SourceCancelled() from ex
        output = vector_convert._reopen(target, OUTPUT_LAYER, cancel)
        output_summary = _summary(target, cancel)
        output_entry = source_inspect._ogr_layer(output_summary, output["layer"])
        output_geometry = str(_primary(output_entry).get("type") or "")
        if output_geometry not in facts["accepted"]:
            raise ValueError("相交结果几何类型与输入组合不一致")
        output_identity = crs_identity(_primary(output_entry).get("coordinateSystem"))
        assert_same_crs(facts["left"]["identity"], output_identity)
        if output["featureCount"] > MAX_FEATURES:
            raise ValueError("相交结果超过 5000 个要素")
        wanted = [item["name"] for item in facts["plan"]]
        found = [item["name"] for item in output["fields"]]
        if found != wanted and sorted(found) != sorted(wanted):
            raise ValueError("相交结果字段与前缀方案不一致")
        if len(found) != len(set(found)):
            raise ValueError("相交结果字段名冲突")
        geometry_name = _primary(output_entry).get("name")
        read = read_back(target, output["layer"], facts["family"], geometry_name)
        if read["featureCount"] != output["featureCount"]:
            raise ValueError("相交结果要素数量回读不一致")
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if _source_stamp(source) != stamp_source or _source_stamp(method) != stamp_method:
            raise ValueError("相交写动了源数据，已删除成果")
        area_sum = read["areaSum"] if facts["family"] == "poly" else None
        if facts["family"] == "poly" and output["featureCount"] == 0:
            area_sum = 0.0
        payload = {
            "synthetic": False,
            "readOnlySource": True,
            "verified": True,
            "reprojected": False,
            "userSql": False,
            "shell": False,
            "engine": "GDAL/OGR",
            "algorithm": ALGORITHM,
            "operation": "intersection",
            "assumedMetres": False,
            "horizontalUnit": facts["left"]["horizontalUnit"],
            "inputPrefix": INPUT_PREFIX,
            "methodPrefix": METHOD_PREFIX,
            "pairProduct": facts["pairProduct"],
            "pairLimit": MAX_PAIRS,
            "name": target.name,
            "path": str(target),
            "bytes": length,
            "format": "gpkg",
            "crs": vector_convert._crs_token("gpkg", output),
            "sourcePath": str(source),
            "sourceLayer": facts["layer"],
            "sourceCrs": _public_crs(facts["left"]["crs"]),
            "sourceGeometry": facts["left"]["geometry"],
            "sourceFeatureCount": facts["left"]["featureCount"],
            "methodPath": str(method),
            "methodLayer": facts["methodLayer"],
            "methodCrs": _public_crs(facts["right"]["crs"]),
            "methodGeometry": facts["right"]["geometry"],
            "methodFeatureCount": facts["right"]["featureCount"],
            "featureCount": output["featureCount"],
            "empty": output["featureCount"] == 0,
            "geometry": output_geometry,
            "areaSum": area_sum,
            "lengthSum": read["lengthSum"],
            "invalidCount": 0,
            "valid": True,
            "fields": output["fields"],
            "fieldCount": output["fieldCount"],
            "fieldMap": facts["plan"],
            "geometrySamples": read["geometrySamples"],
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
                "areaSum": area_sum,
                "horizontalUnit": facts["left"]["horizontalUnit"],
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
