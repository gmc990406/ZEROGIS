"""Read-only layer statistics for authorized GDB, GPKG and SHP sources.

Counts and fields come from the native OGR worker or the local GDAL CLI.
Synthetic LAYERS are never consulted.
"""
from __future__ import annotations

import html
import os
from pathlib import Path

import data_catalog
import data_transfer
import gdal_bridge
import gis_core_client
import local_files

class SourceCancelled(Exception):
    pass


def _cancelled(cancel):
    if cancel is not None and cancel.is_set():
        raise SourceCancelled()


def _inside(child, root):
    child_s = os.path.normcase(os.path.abspath(child))
    root_s = os.path.normcase(os.path.abspath(root))
    if child_s == root_s:
        return True
    prefix = root_s if root_s.endswith(os.sep) else root_s + os.sep
    return child_s.startswith(prefix)


def _linked(path):
    probe = Path(path)
    if not probe.is_absolute():
        return False
    current = Path(probe.anchor)
    for part in probe.parts[1:]:
        current = current / part
        try:
            if current.is_symlink() or (hasattr(current, "is_junction") and current.is_junction()):
                return True
        except OSError:
            return True
        if not current.exists():
            break
    return False


def authorize_read(value, *, raster=False):
    """Normalize a source and keep it inside the project workspace."""
    if isinstance(value, str) and _linked(value):
        raise ValueError("不允许通过符号链接读取 GIS 数据")
    source = data_transfer._safe_source(value)
    if _linked(source):
        raise ValueError("不允许通过符号链接读取 GIS 数据")
    workspace = local_files.WORKSPACE.resolve()
    if not _inside(source, workspace):
        raise ValueError("仅允许读取项目 workspace 内的 GIS 数据")
    suffix = source.suffix.lower()
    if raster:
        if suffix not in gdal_bridge.RASTER_EXT or not source.is_file():
            raise ValueError("栅格转换仅支持 tif、tiff、vrt、img、jp2 文件")
        return source
    if suffix in gdal_bridge.RASTER_EXT:
        raise ValueError("图层统计仅支持矢量数据源")
    return source


def _count(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, float) and value.is_integer() and 0 <= value <= 2**53:
        return int(value)
    return None


def _ogr_summary(source, cancel):
    _cancelled(cancel)
    with gdal_bridge.cancel_scope(cancel):
        _cancelled(cancel)
        try:
            return gdal_bridge.text_json(
                "ogrinfo.exe", "-ro", "-so", "-al", "-json", "-noextent",
                str(source), timeout=40, limit=6 * 1024 * 1024)
        except gdal_bridge.GdalAborted as ex:
            raise SourceCancelled() from ex


def _native_layers(source, cancel):
    if not gis_core_client.EXE.is_file():
        return None
    _cancelled(cancel)
    try:
        return gis_core_client.call("layers", path=str(source), cancel=cancel)
    except gis_core_client.CoreError as ex:
        if cancel is not None and cancel.is_set():
            raise SourceCancelled() from ex
        raise


def _match(layers, layer_name):
    return next((item for item in layers
                 if isinstance(item, dict) and item.get("name") == layer_name), None)


def _ogr_layer(summary, layer_name):
    layers = summary.get("layers") if isinstance(summary, dict) else None
    if not isinstance(layers, list):
        raise ValueError("GIS 目录返回的图层结构无效")
    found = _match(layers, layer_name)
    if found is None:
        raise ValueError("所选图层不存在")
    return found


def _fields(entry):
    raw = entry.get("fields") if isinstance(entry, dict) else None
    if not isinstance(raw, list):
        return []
    if len(raw) > data_catalog.MAX_FIELDS:
        raise ValueError("属性字段过多，不能完整展示")
    fields = []
    for item in raw:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        fields.append({"name": str(item.get("name"))[:200],
                       "type": str(item.get("type") or "Unknown")[:100]})
    return fields


def _crs(entry):
    geometry = entry.get("geometryFields") if isinstance(entry, dict) else None
    primary = geometry[0] if isinstance(geometry, list) and geometry else {}
    if not isinstance(primary, dict):
        primary = {}
    described = data_catalog._crs(primary.get("coordinateSystem"))
    return {"known": described["known"], "authority": described["authority"],
            "code": described["code"], "name": described["name"]}, str(primary.get("type") or "")[:100]


def list_layer_names(source, cancel=None):
    native = None
    try:
        native = _native_layers(source, cancel)
    except gis_core_client.CoreError as ex:
        if cancel is not None and cancel.is_set():
            raise SourceCancelled() from ex
        native = None
    if native is not None:
        names = [item.get("name") for item in native.get("layers") or []
                 if isinstance(item, dict) and isinstance(item.get("name"), str) and item.get("name")]
        if names:
            return names
    if not gdal_bridge.available():
        raise ValueError("GIS 引擎不可用，无法读取图层")
    summary = _ogr_summary(source, cancel)
    layers = summary.get("layers") if isinstance(summary, dict) else None
    if not isinstance(layers, list) or not layers:
        raise ValueError("数据源没有可读取的矢量图层")
    return [item.get("name") for item in layers
            if isinstance(item, dict) and isinstance(item.get("name"), str) and item.get("name")]


def preflight(path, layer):
    source = authorize_read(path)
    names = list_layer_names(source)
    if layer not in names:
        raise ValueError("所选图层不存在")
    if not names:
        raise ValueError("数据源没有可读取的矢量图层")
    return str(source)


def preflight_export(params):
    source = preflight(params["path"], params["layer"])
    import vector_convert
    vector_convert.authorize_output(params)
    if "fields" in params or "where" in params:
        facts = inspect(source, params["layer"])
        vector_convert.validate_plan(
            params, facts["featureCount"], vector_convert.read_fields(source, params["layer"]))
    return source


def preflight_raster(params):
    import raster_convert
    return raster_convert.preflight(params)


def preflight_buffer(params):
    import vector_buffer
    vector_buffer.authorize_output(params)
    vector_buffer.distance_token(params["distance"])
    source = preflight(params["path"], params["layer"])
    vector_buffer.read_source(source, params["layer"])
    return source


def preflight_intersection(params):
    import vector_intersection
    preflight(params["path"], params["layer"])
    preflight(params["methodPath"], params["methodLayer"])
    facts = vector_intersection.prepare(params)
    return str(facts["source"])


def inspect(path, layer, cancel=None, progress=None):
    source = authorize_read(path)
    _cancelled(cancel)
    if progress:
        progress(20, "正在只读打开数据源")
    native = None
    native_error = None
    try:
        native = _native_layers(source, cancel)
    except gis_core_client.CoreError as ex:
        native_error = ex
    _cancelled(cancel)
    if progress:
        progress(55, "正在读取真实要素数和字段")
    if not gdal_bridge.available() and native is None:
        raise ValueError(str(native_error) if native_error else "GIS 引擎不可用，无法统计图层")
    summary = _ogr_summary(source, cancel) if gdal_bridge.available() else None
    ogr_layer = _ogr_layer(summary, layer) if summary is not None else None
    native_layer = _match((native or {}).get("layers") or [], layer) if native else None
    if ogr_layer is None and native_layer is None:
        raise ValueError("所选图层不存在")
    ogr_count = _count(ogr_layer.get("featureCount")) if ogr_layer else None
    native_count = _count(native_layer.get("count")) if native_layer else None
    if ogr_count is not None and native_count is not None and ogr_count != native_count:
        raise ValueError("真实要素数量核对不一致")
    count = native_count if native_count is not None else ogr_count
    if count is None:
        raise ValueError("无法读取真实要素数量")
    fields = _fields(ogr_layer) if ogr_layer else []
    crs, geometry = _crs(ogr_layer) if ogr_layer else ({"known": False, "authority": "", "code": None, "name": ""}, "")
    if not geometry and native_layer:
        geometry = str(native_layer.get("kind") or "")[:100]
    if not crs.get("known") and native_layer and isinstance(native_layer.get("crs"), str):
        token = native_layer["crs"]
        if token.startswith("EPSG:"):
            code = token[5:]
            crs = {"known": True, "authority": "EPSG",
                   "code": int(code) if code.isdecimal() else None, "name": token}
    engine = "C++ GDAL/OGR" if native_layer is not None else "GDAL/OGR"
    driver = ""
    if native and native.get("driver"):
        driver = str(native.get("driver"))[:100]
    elif summary and summary.get("driverShortName"):
        driver = str(summary.get("driverShortName"))[:100]
    layer_name = (ogr_layer or native_layer).get("name")
    return {
        "synthetic": False,
        "readOnly": True,
        "engine": engine,
        "driver": driver,
        "path": str(source),
        "layer": layer_name,
        "featureCount": count,
        "geometry": geometry,
        "crs": crs,
        "fields": fields,
        "fieldCount": len(fields),
        "source": "ogr",
    }


def export_vector(params, cancel=None, progress=None):
    import vector_convert
    return vector_convert.convert(params, cancel=cancel, progress=progress)


def export_raster(params, cancel=None, progress=None):
    import raster_convert
    return raster_convert.convert(params, cancel=cancel, progress=progress)


def buffer_vector(params, cancel=None, progress=None):
    import vector_buffer
    return vector_buffer.buffer(params, cancel=cancel, progress=progress)


def intersect_vector(params, cancel=None, progress=None):
    import vector_intersection
    return vector_intersection.intersect(params, cancel=cancel, progress=progress)


def preflight_clip(params):
    import vector_clip
    preflight(params["path"], params["layer"])
    preflight(params["methodPath"], params["methodLayer"])
    facts = vector_clip.prepare(params)
    return str(facts["source"])


def clip_vector(params, cancel=None, progress=None):
    import vector_clip
    return vector_clip.clip(params, cancel=cancel, progress=progress)


def _esc(value):
    return html.escape("" if value is None else str(value), quote=True)


def _cell(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)[:500]


def _crs_text(crs):
    if isinstance(crs, str):
        return crs[:80]
    if isinstance(crs, dict) and crs.get("authority") and crs.get("code") is not None:
        return f"{crs['authority']}:{crs['code']}"
    if isinstance(crs, dict) and crs.get("name"):
        return str(crs["name"])[:80]
    return ""


def _table(title, columns, rows):
    return {"title": title, "columns": columns, "rows": rows[:80]}


def _html_document(title, paragraphs, tables):
    # Markup is assembled only from escaped text. Callers cannot supply HTML.
    parts = ["<section><h1>", _esc(title), "</h1>"]
    for text in paragraphs:
        parts.extend(("<p>", _esc(text), "</p>"))
    for table in tables:
        parts.append("<table><thead><tr>")
        for column in table["columns"]:
            parts.extend(("<th>", _esc(column["title"]), "</th>"))
        parts.append("</tr></thead><tbody>")
        for row in table["rows"]:
            parts.append("<tr>")
            for column in table["columns"]:
                parts.extend(("<td>", _esc(row.get(column["key"], "")), "</td>"))
            parts.append("</tr>")
        parts.append("</tbody></table>")
    parts.append("</section>")
    return "".join(parts)


def _envelope(kind, status, summary, paragraphs, tables, layers):
    return {
        "version": 1,
        "kind": kind,
        "status": status,
        "summary": summary,
        "blocks": [{"text": text} for text in paragraphs],
        "tables": tables,
        "html": _html_document(summary, paragraphs, tables),
        "layers": layers[:40],
    }


def _field_rows(result):
    rows = []
    fields = result.get("fields") if isinstance(result.get("fields"), list) else []
    for item in fields[:60]:
        if isinstance(item, dict):
            rows.append({"name": _cell(item.get("name")), "type": _cell(item.get("type"))})
    return rows


def _present_inspect(result, status):
    layer = _cell(result.get("layer"))
    summary = f"真实图层 {layer} · 要素 {_cell(result.get('featureCount'))} · 字段 {_cell(result.get('fieldCount'))}"
    paragraphs = ["只读统计，未写回数据源。"]
    tables = [
        _table("图层统计", [
            {"key": "item", "title": "项目"},
            {"key": "value", "title": "结果"},
        ], [
            {"item": "图层", "value": layer},
            {"item": "要素数", "value": _cell(result.get("featureCount"))},
            {"item": "字段数", "value": _cell(result.get("fieldCount"))},
            {"item": "坐标系", "value": _crs_text(result.get("crs"))},
            {"item": "几何", "value": _cell(result.get("geometry"))},
            {"item": "引擎", "value": _cell(result.get("engine"))},
        ]),
        _table("字段", [
            {"key": "name", "title": "字段"},
            {"key": "type", "title": "类型"},
        ], _field_rows(result)),
    ]
    layers = []
    if result.get("path") and result.get("layer"):
        layers.append({
            "role": "source",
            "path": str(result["path"])[:4096],
            "layer": str(result["layer"])[:300],
            "featureCount": result.get("featureCount"),
            "format": "",
        })
    return _envelope("source_inspect", status, summary, paragraphs, tables, layers)


def _present_export(result, status):
    output = result.get("output") if isinstance(result.get("output"), dict) else {}
    summary = f"已转换 {_cell(result.get('name'))} · {_cell(result.get('format'))} · 要素 {_cell(result.get('featureCount'))}"
    paragraphs = ["新成果写在项目 workspace。源数据保持只读，不覆盖，不写 SHP 或 GDB。"]
    if result.get("limitations"):
        paragraphs.append(str(result.get("limitations")))
    rows = [
        {"item": "格式", "value": _cell(result.get("format"))},
        {"item": "图层", "value": _cell(output.get("layer") or result.get("sourceLayer"))},
        {"item": "要素数", "value": _cell(output.get("featureCount", result.get("featureCount")))},
        {"item": "坐标系", "value": _crs_text(output.get("crs") or result.get("crs"))},
        {"item": "核对", "value": "已回读" if result.get("verified") is True else "未完成核对"},
    ]
    filt = result.get("attributeFilter") if isinstance(result.get("attributeFilter"), dict) else None
    if filt:
        rows.append({"item": "等值筛选", "value": _cell(filt.get("field")) + " = " + _cell(filt.get("value"))})
        if result.get("sourceFeatureCount") is not None:
            rows.append({"item": "源要素数", "value": _cell(result.get("sourceFeatureCount"))})
    field_map = result.get("fieldMap") if isinstance(result.get("fieldMap"), list) else None
    if result.get("explicitFields") and field_map:
        text = ", ".join(
            _cell(item.get("source")) + "→" + _cell(item.get("name"))
            for item in field_map if isinstance(item, dict))
        rows.append({"item": "字段映射", "value": text})
    tables = [
        _table("转换核对", [
            {"key": "item", "title": "项目"},
            {"key": "value", "title": "回读结果"},
        ], rows),
        _table("字段", [
            {"key": "name", "title": "字段"},
            {"key": "type", "title": "类型"},
        ], _field_rows(output) or _field_rows(result)),
    ]
    layers = []
    if output.get("path") and output.get("layer"):
        layers.append({
            "role": "output",
            "path": str(output["path"])[:4096],
            "layer": str(output["layer"])[:300],
            "featureCount": output.get("featureCount"),
            "format": str(result.get("format") or "")[:16],
        })
    return _envelope("vector_export", status, summary, paragraphs, tables, layers)


def _present_buffer(result, status):
    output = result.get("output") if isinstance(result.get("output"), dict) else {}
    unit = result.get("linearUnit") if isinstance(result.get("linearUnit"), dict) else {}
    summary = (
        f"缓冲区 {_cell(result.get('distance'))} {_cell(unit.get('name'))}"
        f" · 要素 {_cell(result.get('featureCount'))}"
        f" · {_cell(result.get('geometry'))}"
    )
    paragraphs = ["新的 GeoPackage 写在项目 workspace。源数据只读，不覆盖，不写 SHP 或 GDB。距离使用数据本身证明的投影线性单位。"]
    rows = [
        {"item": "缓冲距离", "value": _cell(result.get("distance"))},
        {"item": "距离单位", "value": _cell(unit.get("name"))},
        {"item": "换算到米的系数", "value": _cell(unit.get("conversionFactorToMetre"))},
        {"item": "源要素数", "value": _cell(result.get("sourceFeatureCount"))},
        {"item": "成果要素数", "value": _cell(result.get("featureCount"))},
        {"item": "源几何", "value": _cell(result.get("sourceGeometry"))},
        {"item": "成果几何", "value": _cell(result.get("geometry"))},
        {"item": "源坐标系", "value": _crs_text(result.get("sourceCrs"))},
        {"item": "成果坐标系", "value": _crs_text(output.get("crs") or result.get("crs"))},
        {"item": "源面积范围", "value": _cell(result.get("sourceAreaMin")) + " – " + _cell(result.get("sourceAreaMax"))},
        {"item": "成果面积范围", "value": _cell(result.get("areaMin")) + " – " + _cell(result.get("areaMax"))},
        {"item": "无效几何", "value": _cell(result.get("invalidCount"))},
        {"item": "算法", "value": _cell(result.get("algorithm"))},
        {"item": "核对", "value": "已回读" if result.get("verified") is True else "未完成核对"},
    ]
    tables = [_table("缓冲区核对", [
        {"key": "item", "title": "项目"},
        {"key": "value", "title": "回读结果"},
    ], rows)]
    layers = []
    if output.get("path") and output.get("layer"):
        layers.append({
            "role": "output",
            "path": str(output["path"])[:4096],
            "layer": str(output["layer"])[:300],
            "featureCount": output.get("featureCount"),
            "format": "gpkg",
        })
    return _envelope("vector_buffer", status, summary, paragraphs, tables, layers)


def _present_intersection(result, status):
    output = result.get("output") if isinstance(result.get("output"), dict) else {}
    count = result.get("featureCount")
    summary = (
        f"相交 · 要素 {_cell(count)}"
        f" · {_cell(result.get('geometry'))}"
        f" · {_crs_text(output.get('crs') or result.get('crs'))}"
    )
    paragraphs = ["新的 GeoPackage 写在项目 workspace。两个源都只读，不覆盖，不重投影，不写 SHP 或 GDB。字段统一使用 a_ 与 b_ 前缀。"]
    if count == 0:
        paragraphs.append("两边没有可保留的重叠几何。成果是合法的 0 要素 GeoPackage。")
    rows = [
        {"item": "输入图层", "value": _cell(result.get("sourceLayer"))},
        {"item": "叠加图层", "value": _cell(result.get("methodLayer"))},
        {"item": "输入要素数", "value": _cell(result.get("sourceFeatureCount"))},
        {"item": "叠加要素数", "value": _cell(result.get("methodFeatureCount"))},
        {"item": "组合上限核对", "value": _cell(result.get("pairProduct"))},
        {"item": "成果要素数", "value": _cell(count)},
        {"item": "成果几何", "value": _cell(result.get("geometry"))},
        {"item": "输入几何", "value": _cell(result.get("sourceGeometry"))},
        {"item": "叠加几何", "value": _cell(result.get("methodGeometry"))},
        {"item": "空间参考", "value": _crs_text(output.get("crs") or result.get("crs"))},
        {"item": "水平单位", "value": _cell(result.get("horizontalUnit"))},
        {"item": "平面面积", "value": _cell(result.get("areaSum"))},
        {"item": "字段前缀", "value": _cell(result.get("inputPrefix")) + " / " + _cell(result.get("methodPrefix"))},
        {"item": "无效几何", "value": _cell(result.get("invalidCount"))},
        {"item": "算法", "value": _cell(result.get("algorithm"))},
        {"item": "核对", "value": "已回读" if result.get("verified") is True else "未完成核对"},
    ]
    tables = [
        _table("相交核对", [
            {"key": "item", "title": "项目"},
            {"key": "value", "title": "回读结果"},
        ], rows),
        _table("字段", [
            {"key": "name", "title": "字段"},
            {"key": "type", "title": "类型"},
        ], _field_rows(output) or _field_rows(result)),
    ]
    layers = []
    if output.get("path") and output.get("layer"):
        layers.append({
            "role": "output",
            "path": str(output["path"])[:4096],
            "layer": str(output["layer"])[:300],
            "featureCount": output.get("featureCount"),
            "format": "gpkg",
        })
    return _envelope("vector_intersection", status, summary, paragraphs, tables, layers)


def _unit_text(result, kind):
    if kind == "area":
        unit = result.get("areaUnit")
        if unit == "square metre":
            return "平方米"
        if unit == "square degree":
            return "平方度"
        return _cell(unit)
    unit = result.get("lengthUnit")
    if unit == "metre":
        return "米"
    if unit == "degree":
        return "度"
    return _cell(unit)


def _extent_text(extent):
    if not isinstance(extent, dict):
        return ""
    return " ".join(_cell(extent.get(key)) for key in ("minX", "minY", "maxX", "maxY"))


def _present_clip(result, status):
    output = result.get("output") if isinstance(result.get("output"), dict) else {}
    count = result.get("featureCount")
    summary = (
        f"裁剪 · 要素 {_cell(count)}"
        f" · {_cell(result.get('geometry'))}"
        f" · {_crs_text(output.get('crs') or result.get('crs'))}"
    )
    paragraphs = ["新的 GeoPackage 写在项目 workspace。两个源都只读，不覆盖，不重投影，不写 SHP 或 GDB。结果只保留输入图层字段，不复制掩膜字段。"]
    if result.get("areaUnit") == "square degree":
        paragraphs.append("两边是经纬度坐标系。回读面积按平方度计，不会换算成米制面积。")
    if count == 0:
        paragraphs.append("输入与掩膜没有可保留的重叠几何。成果是合法的 0 要素 GeoPackage。")
    rows = [
        {"item": "输入图层", "value": _cell(result.get("sourceLayer"))},
        {"item": "掩膜图层", "value": _cell(result.get("methodLayer"))},
        {"item": "输入要素数", "value": _cell(result.get("sourceFeatureCount"))},
        {"item": "掩膜要素数", "value": _cell(result.get("methodFeatureCount"))},
        {"item": "组合上限核对", "value": _cell(result.get("pairProduct"))},
        {"item": "成果要素数", "value": _cell(count)},
        {"item": "成果几何", "value": _cell(result.get("geometry"))},
        {"item": "输入几何", "value": _cell(result.get("sourceGeometry"))},
        {"item": "掩膜几何", "value": _cell(result.get("methodGeometry"))},
        {"item": "空间参考", "value": _crs_text(output.get("crs") or result.get("crs"))},
        {"item": "水平单位", "value": _cell(result.get("horizontalUnit"))},
        {"item": "面积单位", "value": _unit_text(result, "area")},
        {"item": "平面面积", "value": _cell(result.get("areaSum"))},
        {"item": "长度单位", "value": _unit_text(result, "length")},
        {"item": "线长", "value": _cell(result.get("lengthSum"))},
        {"item": "实际范围", "value": _extent_text(result.get("extent"))},
        {"item": "掩膜字段", "value": "未复制" if result.get("maskFieldsCopied") is False else "已拒绝"},
        {"item": "无效几何", "value": _cell(result.get("invalidCount"))},
        {"item": "算法", "value": _cell(result.get("algorithm"))},
        {"item": "核对", "value": "已回读" if result.get("verified") is True else "未完成核对"},
    ]
    tables = [
        _table("裁剪核对", [
            {"key": "item", "title": "项目"},
            {"key": "value", "title": "回读结果"},
        ], rows),
        _table("字段", [
            {"key": "name", "title": "字段"},
            {"key": "type", "title": "类型"},
        ], _field_rows(output) or _field_rows(result)),
    ]
    layers = []
    if output.get("path") and output.get("layer"):
        layers.append({
            "role": "output",
            "path": str(output["path"])[:4096],
            "layer": str(output["layer"])[:300],
            "featureCount": output.get("featureCount"),
            "format": "gpkg",
        })
    return _envelope("vector_clip", status, summary, paragraphs, tables, layers)


def _present_batch(result, status):
    labels = {"completed": "已完成", "failed": "失败", "cancelled": "已取消",
              "running": "运行中", "queued": "排队中"}
    items = result.get("items") if isinstance(result.get("items"), list) else []
    rows = []
    layers = []
    for item in items[:80]:
        if not isinstance(item, dict):
            continue
        index = item.get("index")
        number = index + 1 if isinstance(index, int) and not isinstance(index, bool) else ""
        rows.append({
            "index": _cell(number),
            "layer": _cell(item.get("layer")),
            "status": labels.get(item.get("status"), _cell(item.get("status"))),
            "featureCount": "" if item.get("featureCount") is None else _cell(item.get("featureCount")),
            "detail": _cell(item.get("error") or item.get("crs") or item.get("engine") or ""),
        })
        if item.get("status") == "completed" and item.get("path") and item.get("layer"):
            layers.append({
                "role": "source",
                "path": str(item["path"])[:4096],
                "layer": str(item["layer"])[:300],
                "featureCount": item.get("featureCount"),
                "format": "",
            })
    summary = f"批量 {_cell(result.get('completed'))}/{_cell(result.get('total'))} 完成"
    paragraphs = ["串行只读统计。取消停在当前项，未开始的项记为已取消。不写源数据，不新建图层，不执行外部命令。"]
    tables = [_table("批次", [
        {"key": "index", "title": "序号"},
        {"key": "layer", "title": "图层"},
        {"key": "status", "title": "状态"},
        {"key": "featureCount", "title": "要素数"},
        {"key": "detail", "title": "说明"},
    ], rows)]
    return _envelope("batch_inspect", status, summary, paragraphs, tables, layers)


def _present_quality(result, status):
    issues = result.get("issues") if isinstance(result.get("issues"), list) else []
    rows = []
    for item in issues[:20]:
        if isinstance(item, dict):
            rows.append({
                "layer": _cell(item.get("layer")),
                "feature": _cell(item.get("feature")),
                "message": _cell(item.get("message")),
            })
    summary = f"质检 {_cell(result.get('checked'))} · 通过 {_cell(result.get('passed'))} · 问题 {len(issues)}"
    paragraphs = ["演示几何质检，不读取外部数据源，不写回成果。"]
    tables = [_table("问题", [
        {"key": "layer", "title": "图层"},
        {"key": "feature", "title": "要素"},
        {"key": "message", "title": "说明"},
    ], rows)]
    return _envelope("quality", status, summary, paragraphs, tables, [])


def _present_inventory(result, status):
    layers = result.get("layers") if isinstance(result.get("layers"), list) else []
    rows = []
    for item in layers[:40]:
        if isinstance(item, dict):
            rows.append({"name": _cell(item.get("name")), "count": _cell(item.get("count"))})
    summary = f"演示统计 {_cell(result.get('total'))} 个要素"
    paragraphs = [_cell(result.get("note")) or "演示数据统计"]
    tables = [_table("图层", [
        {"key": "name", "title": "图层"},
        {"key": "count", "title": "要素数"},
    ], rows)]
    return _envelope("inventory", status, summary, paragraphs, tables, [])


def _nodata_text(values):
    if not isinstance(values, list):
        return ""
    parts = ["无" if item is None else _cell(item) for item in values[:16]]
    return ", ".join(parts)


def _transform_text(values):
    if not isinstance(values, list) or len(values) != 6:
        return ""
    return ", ".join(_cell(item) for item in values)


def _present_raster(result, status):
    output = result.get("output") if isinstance(result.get("output"), dict) else {}
    summary = (
        f"栅格 {_cell(result.get('width'))}×{_cell(result.get('height'))}"
        f" · 波段 {_cell(result.get('bandCount'))} · {_crs_text(result.get('crs'))}"
    )
    paragraphs = ["新的 GeoTIFF 写在项目 workspace。源栅格只读，不覆盖。省略目标坐标系时保持源坐标系，只有显式 EPSG:4326 才重投影。"]
    tables = [_table("栅格核对", [
        {"key": "item", "title": "项目"},
        {"key": "value", "title": "回读结果"},
    ], [
        {"item": "格式", "value": _cell(result.get("format"))},
        {"item": "宽度", "value": _cell(output.get("width", result.get("width")))},
        {"item": "高度", "value": _cell(output.get("height", result.get("height")))},
        {"item": "波段数", "value": _cell(output.get("bandCount", result.get("bandCount")))},
        {"item": "数据类型", "value": _cell(", ".join(result.get("dataTypes") or []))},
        {"item": "源坐标系", "value": _crs_text(result.get("sourceCrs"))},
        {"item": "坐标系", "value": _crs_text(output.get("crs") or result.get("crs"))},
        {"item": "NoData", "value": _nodata_text(result.get("noData"))},
        {"item": "仿射变换", "value": _transform_text(result.get("geoTransform"))},
        {"item": "核对", "value": "已回读" if result.get("verified") is True else "未完成核对"},
    ])]
    layers = []
    if output.get("path"):
        layers.append({
            "role": "output",
            "path": str(output["path"])[:4096],
            "layer": "",
            "featureCount": None,
            "format": "tif",
        })
    return _envelope("raster_export", status, summary, paragraphs, tables, layers)


def _present_index(result, status):
    rows = []
    for key, title in (("ready", "就绪"), ("indexedFeatures", "索引要素"), ("layer", "图层")):
        if key in result:
            rows.append({"item": title, "value": _cell(result.get(key))})
    summary = "只读空间索引"
    paragraphs = ["索引任务沿用现有任务中心，不写原始数据源。"]
    tables = [_table("索引", [
        {"key": "item", "title": "项目"},
        {"key": "value", "title": "结果"},
    ], rows)]
    return _envelope("gis_index", status, summary, paragraphs, tables, [])


def build_presentation(kind, result, status):
    """Derive table, HTML and layer facts from a finished result.

    This does not open a dataset and does not write a file.
    """
    if not isinstance(result, dict) or not isinstance(kind, str):
        return None
    if kind == "layer_source":
        facts=([{"role":"output","path":result.get("path",""),"layer":result.get("layer",""),
                 "featureCount":result.get("featureCount"),"format":"gpkg"}] if result.get("kind")=="vector" else [])
        return _envelope(kind,status,"远程图层 · "+str(result.get("name") or ""),
                         ["源服务只读；矢量数据已转换为本机持久副本，重新打开来源时重新读取远程内容。"],
                         [],facts)
    if kind == "vct_import":
        layers=result.get("layers") if isinstance(result.get("layers"),list) else []
        tables=[_table("VCT 图层",[
            {"key":"name","title":"图层"},{"key":"featureCode","title":"要素类型"},
            {"key":"count","title":"要素数"},{"key":"fieldCount","title":"业务字段"}],layers)]
        facts=[{"role":"output","path":result.get("path",""),"layer":row.get("layer",""),
                "featureCount":row.get("count"),"format":"gpkg"} for row in layers]
        return _envelope(kind,status,"VCT/XML 导入 · "+str(len(layers))+" 个图层",
                         ["原文件只读，按要素类型拆层，GeoPackage 持久保留。"]+list(result.get("warnings",[])),
                         tables,facts)
    if kind == "source_inspect":
        return _present_inspect(result, status)
    if kind == "vector_export":
        return _present_export(result, status)
    if kind == "vector_buffer":
        return _present_buffer(result, status)
    if kind == "vector_intersection":
        return _present_intersection(result, status)
    if kind == "vector_clip":
        return _present_clip(result, status)
    if kind == "raster_export":
        return _present_raster(result, status)
    if kind == "batch_inspect":
        return _present_batch(result, status)
    if kind == "quality":
        return _present_quality(result, status)
    if kind == "inventory":
        return _present_inventory(result, status)
    if kind == "gis_index":
        return _present_index(result, status)
    if kind == "select_attribute":
        summary = f"按属性选择 · {result.get('layerName') or result.get('layer') or ''} · 命中 {result.get('matched', 0)} 条"
        table = _table("按属性选择结果", [
            {"key": "layer", "title": "目标图层"},
            {"key": "condition", "title": "查询条件"},
            {"key": "matched", "title": "命中要素数"},
        ], [{
            "layer": result.get("layerName") or result.get("layer") or "",
            "condition": f"{result.get('field', '')} {result.get('op', '')} {result.get('value', '')}".strip(),
            "matched": result.get("matched", 0),
        }])
        return _envelope(kind, status, summary, ["已由工作任务中心在后台异步完成属性检索。"], [table], [])
    if kind == "select_location":
        summary = f"按位置选择 · {result.get('targetLayerName') or ''} · 命中 {result.get('matched', 0)} 条"
        table = _table("按位置选择结果", [
            {"key": "target", "title": "目标图层"},
            {"key": "reference", "title": "参考图层"},
            {"key": "relation", "title": "空间关系"},
            {"key": "matched", "title": "命中要素数"},
        ], [{
            "target": result.get("targetLayerName") or "",
            "reference": result.get("refLayerName") or "",
            "relation": result.get("relation") or "",
            "matched": result.get("matched", 0),
        }])
        return _envelope(kind, status, summary, ["已由工作任务中心在后台异步完成空间拓扑计算。"], [table], [])
    return None
