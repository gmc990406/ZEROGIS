"""Controlled vector conversion to a new GeoPackage or GeoJSON file.

The source dataset stays read-only. Output is a new file inside the project
workspace. Existing files, directories and symlink hops are refused. ogr2ogr
is started with an argument vector, never through a shell.

Field choice and a single equality filter are optional. Source field names
must match OGR metadata. New names are identifiers. Comparison text is emitted
only as a typed literal, never as SQL syntax. Multi-condition expressions,
wildcards, null tests, spatial filters and arbitrary SQL are not supported.
SHP and FileGDB are not written.
"""
from __future__ import annotations

import json
import os
import re
import secrets
from pathlib import Path

import data_transfer
import gdal_bridge
import local_files

_FORMATS = {"gpkg": ".gpkg", "geojson": ".geojson"}
_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED_WIN = re.compile(r'^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)', re.IGNORECASE)
_OUTPUT_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_INT_TEXT = re.compile(r"-?(?:0|[1-9][0-9]{0,18})")
_REAL_TEXT = re.compile(r"-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,8})?")
_INTEGER_TYPES = frozenset({"Integer", "Integer64"})
_REAL_TYPES = frozenset({"Real"})
_STRING_TYPES = frozenset({"String"})
_RESERVED_OUTPUT = frozenset({
    "and", "as", "delete", "drop", "fid", "from", "geom", "geometry", "in",
    "insert", "join", "like", "not", "null", "ogc_fid", "or", "select",
    "table", "union", "update", "where", "wkt", "wkb",
})
_INT64_MIN = -9223372036854775808
_INT64_MAX = 9223372036854775807
MAX_SELECTED_FIELDS = 32
MAX_FILTER_FEATURES = 5000
_MAX_BYTES = data_transfer.MAX_EXPORT_BYTES
LIMITATION = "仅支持单个字段的等值比较。不支持多条件、通配符、空值判断、空字符串、空间筛选、字段表达式和任意 SQL。"


def resolve_format(params):
    name = params.get("name")
    if not isinstance(name, str):
        raise ValueError("成果文件名无效")
    suffix = Path(name).suffix.lower()
    inferred = next((key for key, ext in _FORMATS.items() if suffix == ext), None)
    declared = params.get("format")
    if declared is not None and declared not in _FORMATS:
        raise ValueError("参数 format 不在允许值内")
    if inferred is None:
        raise ValueError("当前受控转换只写出 GeoPackage 或 GeoJSON，不写出 SHP 或 GDB")
    if declared is not None and declared != inferred:
        raise ValueError("成果文件名与目标格式不一致")
    return inferred


def authorize_output(params):
    """Return the exclusive workspace target. Does not create it."""
    import source_inspect

    fmt = resolve_format(params)
    name = params["name"]
    if name != name.strip() or not (1 <= len(name) <= 100):
        raise ValueError("成果文件名无效")
    if _BAD_FILENAME.search(name) or name.startswith(".") or name.endswith((".", " ")):
        raise ValueError("成果文件名包含非法字符")
    if _RESERVED_WIN.match(name):
        raise ValueError("成果文件名为 Windows 保留名称")
    parent = params.get("parent") or str(local_files.WORKSPACE)
    if source_inspect._linked(parent):
        raise ValueError("不允许通过符号链接写入成果")
    target_dir = local_files.resolve(parent)
    if source_inspect._linked(target_dir):
        raise ValueError("不允许通过符号链接写入成果")
    workspace = local_files.WORKSPACE.resolve()
    if not source_inspect._inside(target_dir, workspace):
        raise ValueError("仅允许保存到 ZEROGIS workspace 目录")
    if not target_dir.is_dir() or target_dir.is_symlink():
        raise ValueError("导出目录不存在")
    target = target_dir / name
    if source_inspect._linked(target) or target.is_symlink():
        raise ValueError("不允许通过符号链接写入成果")
    if not source_inspect._inside(target, workspace):
        raise ValueError("仅允许保存到 ZEROGIS workspace 目录")
    if target.exists():
        raise FileExistsError("同名成果文件已存在，禁止自动覆盖")
    source = source_inspect.authorize_read(params["path"])
    same = os.path.normcase(str(source)) == os.path.normcase(str(target))
    if same or source_inspect._inside(target, source):
        raise ValueError("转换目标不能写入数据源内部")
    return fmt, source, target


def _crs_key(crs):
    if not isinstance(crs, dict):
        return ("unknown",)
    code = crs.get("code")
    if isinstance(code, int) and not isinstance(code, bool):
        return ("code", str(crs.get("authority") or ""), code)
    name = str(crs.get("name") or "")
    if name:
        return ("name", name)
    return ("unknown",)


def _purge(path):
    import source_inspect

    path = Path(path)
    workspace = local_files.WORKSPACE.resolve()
    if not source_inspect._inside(path, workspace):
        return
    for item in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm"),
                 Path(str(path) + "-journal")):
        try:
            if item.is_symlink() or item.is_file():
                item.unlink()
        except OSError:
            pass


def _publish(staging, target):
    if target.exists() or target.is_symlink():
        raise FileExistsError("同名成果文件已存在，禁止自动覆盖")
    if not staging.is_file() or staging.is_symlink():
        raise ValueError("GDAL 未生成矢量成果")
    length = staging.stat().st_size
    if length < 32 or length > _MAX_BYTES:
        raise ValueError("转换结果为空或超过 512 MiB 安全上限")
    with staging.open("r+b") as stream:
        os.fsync(stream.fileno())
    try:
        os.rename(staging, target)
    except FileExistsError:
        raise
    except OSError as ex:
        if target.exists():
            raise FileExistsError("同名成果文件已存在，禁止自动覆盖") from ex
        raise ValueError("无法将转换成果放入目标位置") from ex
    return length


def _write_gpkg(staging, source, layer):
    if layer.startswith("-"):
        raise ValueError("图层名称无效")
    gdal_bridge.run(
        "ogr2ogr.exe",
        "-f", "GPKG",
        "-nln", layer,
        str(staging), str(source), layer,
        timeout=180, limit=1024 * 1024)


def _reopen(target, layer, cancel):
    """Read the new file with ogrinfo.

    The resident C++ worker caches every dataset it opens, so a native reopen
    would keep the new file locked. ogrinfo is a separate read-only process.
    """
    import source_inspect

    if cancel is not None and cancel.is_set():
        raise source_inspect.SourceCancelled()
    summary = source_inspect._ogr_summary(target, cancel)
    try:
        entry = source_inspect._ogr_layer(summary, layer)
    except ValueError:
        layers = summary.get("layers") if isinstance(summary, dict) else None
        names = [item.get("name") for item in layers or []
                 if isinstance(item, dict) and item.get("name")]
        if len(names) != 1:
            raise
        entry = source_inspect._ogr_layer(summary, names[0])
    count = source_inspect._count(entry.get("featureCount"))
    if count is None:
        raise ValueError("无法回读转换成果的要素数量")
    fields = source_inspect._fields(entry)
    crs, geometry = source_inspect._crs(entry)
    return {
        "synthetic": False,
        "path": str(target),
        "layer": entry.get("name"),
        "featureCount": count,
        "fields": fields,
        "fieldCount": len(fields),
        "crs": crs,
        "geometry": geometry,
        "driver": str((summary or {}).get("driverShortName") or "")[:100],
        "engine": "GDAL/OGR",
    }


def _verify(fmt, source_facts, output, plan=None):
    if plan is None:
        if output["featureCount"] != source_facts["featureCount"]:
            raise ValueError("转换结果要素数量与源图层不一致")
        missing = [item["name"] for item in source_facts["fields"]
                   if item["name"] not in {field["name"] for field in output["fields"]}]
        if missing:
            raise ValueError("转换结果缺少源字段")
    else:
        if output["featureCount"] != plan.get("expectedCount"):
            raise ValueError("转换结果要素数量与等值筛选不一致")
        got = sorted(field["name"] for field in output["fields"])
        want = sorted(item["name"] for item in plan["mappings"])
        if got != want:
            raise ValueError("转换结果字段与字段选择不一致")
    if fmt == "gpkg":
        if _crs_key(output["crs"]) == ("unknown",) or _crs_key(source_facts["crs"]) != _crs_key(output["crs"]):
            raise ValueError("转换结果坐标系与源图层不一致")
        return True
    code = output["crs"].get("code") if isinstance(output.get("crs"), dict) else None
    if code not in (None, 4326):
        raise ValueError("GeoJSON 成果坐标系不是 EPSG:4326")
    return code == 4326


def _crs_token(fmt, output):
    if fmt == "geojson":
        return "EPSG:4326"
    key = _crs_key(output.get("crs"))
    if key[0] == "code":
        return (key[1] or "EPSG") + ":" + str(key[2])
    if key[0] == "name":
        return key[1]
    return ""


def _quote_ident(value, limit):
    if not isinstance(value, str) or not value or len(value) > limit:
        raise ValueError("名称无法安全引用")
    if any(ord(ch) < 32 for ch in value):
        raise ValueError("名称包含非法控制字符")
    return '"' + value.replace('"', '""') + '"'


def _legal_output(name):
    return bool(_OUTPUT_NAME.fullmatch(name)) and name.casefold() not in _RESERVED_OUTPUT


def read_fields(source, layer):
    """Return OGR attribute fields. Names that cannot be quoted are rejected."""
    import source_inspect

    summary = source_inspect._ogr_summary(source, None)
    entry = source_inspect._ogr_layer(summary, layer)
    raw = entry.get("fields") if isinstance(entry, dict) else None
    if not isinstance(raw, list):
        raise ValueError("GIS 目录返回的字段结构无效")
    if len(raw) > 300:
        raise ValueError("属性字段过多，不能完整展示")
    fields = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        name = str(item.get("name"))
        if name in seen:
            raise ValueError("源图层存在重复字段名，不能安全选择")
        if len(name) > 200 or any(ord(ch) < 32 for ch in name):
            raise ValueError("OGR 字段名无法安全引用")
        seen.add(name)
        width = item.get("width")
        if isinstance(width, bool) or not isinstance(width, int) or width <= 0:
            width = None
        fields.append({
            "name": name,
            "type": str(item.get("type") or "Unknown")[:100],
            "width": width,
        })
    return fields


def _parse_int(value):
    if not isinstance(value, str) or not _INT_TEXT.fullmatch(value):
        raise ValueError("整数等值必须是整数，不能包含表达式")
    number = int(value)
    if number < _INT64_MIN or number > _INT64_MAX:
        raise ValueError("整数等值超出范围")
    return number


def _parse_real(value):
    if not isinstance(value, str) or not _REAL_TEXT.fullmatch(value):
        raise ValueError("实数等值必须是十进制数字，不能包含表达式")
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        raise ValueError("实数等值不能为无穷或 NaN")
    return value


def _quote_literal(value, width):
    if not isinstance(value, str) or len(value) > 250:
        raise ValueError("筛选值不合法")
    if value == "":
        raise ValueError("等值筛选不支持空字符串")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError("筛选值包含非法控制字符")
    if isinstance(width, int) and not isinstance(width, bool) and width > 0 and len(value) > width:
        raise ValueError("筛选值超过字段长度")
    return "'" + value.replace("'", "''") + "'"


def _compile_where(raw, by_name):
    if not isinstance(raw, dict):
        raise ValueError("等值筛选必须是对象")
    field = raw.get("field")
    op = raw.get("op")
    value = raw.get("value")
    if op != "=":
        raise ValueError("等值筛选只允许运算符 =")
    if not isinstance(field, str) or field not in by_name:
        raise ValueError("筛选字段不在所选图层的 OGR 元数据中")
    if not isinstance(value, str) or value == "":
        raise ValueError("等值筛选不支持空字符串")
    meta = by_name[field]
    ftype = meta["type"]
    if ftype in _INTEGER_TYPES:
        number = _parse_int(value)
        literal = str(number)
        return {"field": field, "op": "=", "type": ftype, "kind": "int",
                "value": value, "literal": number, "sqlLiteral": literal}
    if ftype in _REAL_TYPES:
        token = _parse_real(value)
        return {"field": field, "op": "=", "type": ftype, "kind": "real",
                "value": value, "literal": float(token), "sqlLiteral": token}
    if ftype in _STRING_TYPES:
        quoted = _quote_literal(value, meta.get("width"))
        return {"field": field, "op": "=", "type": ftype, "kind": "string",
                "value": value, "literal": value, "sqlLiteral": quoted}
    raise ValueError("该字段类型不支持等值筛选")


def validate_plan(params, feature_count, fields):
    """Return None for a plain copy, or a checked field and equality plan.

    ``fields`` must come from OGR metadata. This does not open a dataset.
    """
    if "fields" not in params and "where" not in params:
        return None
    if isinstance(feature_count, bool) or not isinstance(feature_count, int) or feature_count < 0:
        raise ValueError("无法确认源要素数量，不能做字段选择或等值筛选")
    if feature_count > MAX_FILTER_FEATURES:
        raise ValueError("字段选择和等值筛选本批只支持不超过 5000 个要素的图层")
    if not isinstance(fields, list):
        raise ValueError("字段元数据无效")
    by_name = {}
    for field in fields:
        if not isinstance(field, dict) or not isinstance(field.get("name"), str):
            raise ValueError("字段元数据无效")
        name = field["name"]
        if name in by_name:
            raise ValueError("源图层存在重复字段名，不能安全选择")
        by_name[name] = field
    explicit = "fields" in params
    chosen = params.get("fields") if explicit else [{"source": field["name"]} for field in fields]
    if not isinstance(chosen, list):
        raise ValueError("输出字段必须是数组")
    if explicit and not chosen:
        raise ValueError("至少选择一个输出字段")
    if explicit and len(chosen) > MAX_SELECTED_FIELDS:
        raise ValueError("输出字段数量超过上限")
    mappings = []
    seen_source = set()
    seen_output = set()
    for item in chosen:
        if not isinstance(item, dict):
            raise ValueError("输出字段项必须是对象")
        source_name = item.get("source")
        if not isinstance(source_name, str) or source_name not in by_name:
            raise ValueError("字段不在所选图层的 OGR 元数据中")
        if source_name in seen_source:
            raise ValueError("输出字段重复选择了同一个源字段")
        seen_source.add(source_name)
        raw_name = item.get("name") if isinstance(item.get("name"), str) else ""
        output_name = raw_name or source_name
        renamed = bool(raw_name) and raw_name != source_name
        if renamed or explicit:
            if not _OUTPUT_NAME.fullmatch(output_name):
                if not raw_name:
                    raise ValueError("源字段名不能直接作为输出名，请填写由字母、数字和下划线组成的新名称")
                raise ValueError("输出字段名不合法")
            if output_name.casefold() in _RESERVED_OUTPUT:
                raise ValueError("输出字段名使用了保留字")
        token = output_name.casefold()
        if token in seen_output:
            raise ValueError("输出字段名重复")
        seen_output.add(token)
        mappings.append({
            "source": source_name,
            "name": output_name,
            "type": by_name[source_name]["type"],
        })
    where = _compile_where(params["where"], by_name) if "where" in params else None
    if where is not None and explicit and where["field"] not in seen_source:
        raise ValueError("等值筛选字段必须包含在输出字段中")
    return {"active": True, "explicit": explicit, "mappings": mappings, "where": where}


def _assert_literal(where):
    kind = where.get("kind")
    token = where.get("sqlLiteral")
    if not isinstance(token, str) or not token:
        raise ValueError("筛选值无法安全引用")
    if kind == "string":
        if len(token) < 2 or not token.startswith("'") or not token.endswith("'"):
            raise ValueError("筛选值无法安全引用")
        return
    if kind == "int" and _INT_TEXT.fullmatch(token):
        return
    if kind == "real" and _REAL_TEXT.fullmatch(token):
        return
    raise ValueError("筛选值无法安全引用")


def build_sql(layer, plan):
    """Build one OGR SQL statement from a plan that validate_plan already checked."""
    if plan.get("explicit"):
        parts = []
        for item in plan["mappings"]:
            source_sql = _quote_ident(item["source"], 200)
            output_name = item["name"]
            if output_name == item["source"]:
                parts.append(source_sql)
                continue
            if not _legal_output(output_name):
                raise ValueError("输出字段名不合法")
            parts.append(source_sql + " AS " + output_name)
        if not parts:
            raise ValueError("至少选择一个输出字段")
        columns = ", ".join(parts)
    else:
        columns = "*"
    sql = "SELECT " + columns + " FROM " + _quote_ident(layer, 300)
    where = plan.get("where")
    if where:
        _assert_literal(where)
        sql += " WHERE " + _quote_ident(where["field"], 200) + " = " + where["sqlLiteral"]
    return sql


def _write_planned(staging, source, layer, fmt, plan):
    if layer.startswith("-"):
        raise ValueError("图层名称无效")
    sql = build_sql(layer, plan)
    if fmt == "gpkg":
        args = ["-f", "GPKG", "-nln", layer, "-dialect", "OGRSQL", "-sql", sql,
                str(staging), str(source)]
    elif fmt == "geojson":
        args = ["-f", "GeoJSON", "-t_srs", "EPSG:4326", "-lco", "RFC7946=YES",
                "-nln", layer, "-dialect", "OGRSQL", "-sql", sql,
                str(staging), str(source)]
    else:
        raise ValueError("当前受控转换只写出 GeoPackage 或 GeoJSON，不写出 SHP 或 GDB")
    gdal_bridge.run("ogr2ogr.exe", *args, timeout=180, limit=1024 * 1024)


def _canon(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, float) and value.is_integer() and abs(value) < 2**53:
        return int(value)
    return value


def _load_feature_properties(path, layer):
    if not isinstance(layer, str) or not layer or layer.startswith("-"):
        raise ValueError("图层名称无效")
    payload = gdal_bridge.text_json(
        "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/", str(path), layer,
        timeout=90, limit=8 * 1024 * 1024)
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise ValueError("无法回读要素属性")
    raw = payload.get("features")
    if not isinstance(raw, list):
        raise ValueError("无法回读要素属性")
    if len(raw) > MAX_FILTER_FEATURES:
        raise ValueError("字段选择和等值筛选本批只支持不超过 5000 个要素的图层")
    rows = []
    for feature in raw:
        if not isinstance(feature, dict):
            raise ValueError("要素结构无效")
        props = feature.get("properties")
        if props is None:
            props = {}
        if not isinstance(props, dict):
            raise ValueError("要素属性结构无效")
        rows.append(props)
    return rows


def _matches(props, where):
    if where is None:
        return True
    if where["field"] not in props or props.get(where["field"]) is None:
        return False
    left = props.get(where["field"])
    if where["kind"] == "string":
        return isinstance(left, str) and left == where["literal"]
    if where["kind"] == "int":
        if isinstance(left, bool):
            return False
        return _canon(left) == where["literal"]
    if where["kind"] == "real":
        if isinstance(left, bool) or not isinstance(left, (int, float)):
            return False
        return abs(float(left) - float(where["literal"])) <= 1e-7
    return False


def _project(props, mappings, source):
    key = "source" if source else "name"
    return {item["name"]: _canon(props.get(item[key])) for item in mappings}


def _signature(rows):
    blob = [json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            for row in rows]
    blob.sort()
    return blob


def _expected_rows(source, layer, plan, feature_count):
    rows = _load_feature_properties(source, layer)
    if len(rows) != feature_count:
        raise ValueError("源要素属性数量与图层统计不一致，已停止转换")
    expected = [_project(props, plan["mappings"], True)
                for props in rows if _matches(props, plan.get("where"))]
    return expected


def _verify_attributes(path, layer, mappings, expected):
    actual_props = _load_feature_properties(path, layer)
    actual = [_project(props, mappings, False) for props in actual_props]
    if _signature(actual) != _signature(expected):
        raise ValueError("转换结果属性值与字段选择或等值筛选不一致")


def _public_plan(plan, source_count):
    payload = {
        "explicitFields": plan["explicit"],
        "sourceFeatureCount": source_count,
        "limitations": LIMITATION,
    }
    if plan["explicit"]:
        payload["fieldMap"] = [{"source": item["source"], "name": item["name"],
                                "type": item["type"]} for item in plan["mappings"]]
    where = plan.get("where")
    if where:
        payload["attributeFilter"] = {
            "field": where["field"], "op": "=", "value": where["value"], "type": where["type"],
        }
    return payload


def convert(params, cancel=None, progress=None):
    import source_inspect

    def pulse(percent, message):
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if progress:
            progress(percent, message)

    created = []
    staging = None
    ok = False
    try:
        pulse(12, "正在校验转换参数")
        fmt, source, target = authorize_output(params)
        layer = params["layer"]
        pulse(28, "正在只读核对源图层")
        source_facts = source_inspect.inspect(str(source), layer, cancel=cancel)
        plan = None
        if "fields" in params or "where" in params:
            pulse(36, "正在核对字段与等值筛选")
            plan = validate_plan(params, source_facts["featureCount"], read_fields(source, layer))
        try:
            with gdal_bridge.cancel_scope(cancel):
                if cancel is not None and cancel.is_set():
                    raise source_inspect.SourceCancelled()
                expected = None
                if plan is not None:
                    pulse(44, "正在核对源字段值")
                    expected = _expected_rows(source, layer, plan, source_facts["featureCount"])
                    plan["expectedCount"] = len(expected)
                if plan is not None:
                    if plan.get("where"):
                        pulse(52, "正在按等值筛选写入成果")
                    else:
                        pulse(52, "正在按字段选择写入成果")
                    suffix = ".partial.gpkg" if fmt == "gpkg" else ".partial.geojson"
                    staging = target.with_name(
                        "." + target.stem + "." + secrets.token_hex(8) + suffix)
                    _write_planned(staging, source, layer, fmt, plan)
                    length = _publish(staging, target)
                    staging = None
                    created.append(target)
                    written = {"name": target.name, "path": str(target), "bytes": length}
                elif fmt == "gpkg":
                    pulse(52, "正在写入 GeoPackage")
                    staging = target.with_name(
                        "." + target.stem + "." + secrets.token_hex(8) + ".partial.gpkg")
                    _write_gpkg(staging, source, layer)
                    length = _publish(staging, target)
                    staging = None
                    created.append(target)
                    written = {"name": target.name, "path": str(target), "bytes": length}
                else:
                    pulse(52, "正在写入 GeoJSON")
                    written = data_transfer.export_vector(
                        params.get("parent") or str(local_files.WORKSPACE),
                        params["name"], str(source), layer)
                    created.append(Path(written["path"]))
        except gdal_bridge.GdalAborted as ex:
            raise source_inspect.SourceCancelled() from ex
        pulse(82, "正在回读转换成果")
        output = _reopen(created[-1], layer, cancel)
        verified = _verify(fmt, source_facts, output, plan)
        if plan is not None:
            _verify_attributes(created[-1], output["layer"], plan["mappings"], expected)
        if not verified:
            raise ValueError("转换结果坐标系无法核对")
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        payload = {
            "synthetic": False,
            "readOnlySource": True,
            "verified": verified,
            "engine": "GDAL/OGR",
            "name": written["name"],
            "path": written["path"],
            "bytes": written["bytes"],
            "format": fmt,
            "crs": _crs_token(fmt, output),
            "sourcePath": str(source),
            "sourceLayer": layer,
            "sourceCrs": source_facts["crs"],
            "featureCount": output["featureCount"],
            "fields": output["fields"],
            "fieldCount": output["fieldCount"],
            "driver": output.get("driver") or "",
            "geometry": output.get("geometry") or "",
            "output": {
                "path": output["path"],
                "layer": output["layer"],
                "featureCount": output["featureCount"],
                "fields": output["fields"],
                "fieldCount": output["fieldCount"],
                "crs": output["crs"],
                "geometry": output.get("geometry") or "",
                "driver": output.get("driver") or "",
                "engine": output.get("engine") or "",
                "synthetic": False,
            },
        }
        if plan is not None:
            payload.update(_public_plan(plan, source_facts["featureCount"]))
        ok = True
        return payload
    finally:
        if staging is not None:
            _purge(staging)
        if not ok:
            for path in created:
                _purge(path)
