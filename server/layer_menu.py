"""Explorer layer definitions and read-only geometry operations."""
import json
import os
import re
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

import gdal_bridge
import layer_definition_formats
import layer_sources
import local_files
import project_store
from data_transfer import _safe_source
from gdal_runtime import GdalCancelled
from vector_convert import _publish


DEFINITION_SUFFIX = ".zglayer"
SAVE_DEFINITION_SUFFIXES = layer_definition_formats.SAVE_DEFINITION_SUFFIXES
OPEN_DEFINITION_SUFFIXES = layer_definition_formats.OPEN_DEFINITION_SUFFIXES
GRAPHICS_LAYER = "graphics"
MAX_CAD_FIDS = 1_000
MAX_BYTES = 16 * 1024 * 1024
GEOMETRY_TYPES = {"Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"}


def is_disk_graphics(path, layer):
    if path.suffix.lower() != ".gpkg" or layer != GRAPHICS_LAYER:
        return False
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as connection:
        row = connection.execute("SELECT identifier FROM gpkg_contents WHERE table_name=?", (layer,)).fetchone()
    return row == ("ZEROGIS Graphics v1",)


def _local_path(raw, suffix):
    if not isinstance(raw, str) or not 1 <= len(raw) <= 4096:
        raise ValueError("文件路径无效")
    path = Path(raw)
    allowed = (suffix,) if isinstance(suffix, str) else tuple(suffix)
    if path.suffix.lower() not in allowed or len(path.name) > 100:
        raise ValueError(f"请选择 {' / '.join(allowed)} 文件")
    project_store._reject_unsafe_component(path.name)
    project_store._require_project_directory(path.parent)
    project_store._reject_reparse_chain(path)
    return path


def _source(raw, principal):
    project_store._validate_source_path(raw, "absolute", None)
    project_store._reject_reparse_chain(Path(raw))
    path = _safe_source(raw)
    connections = layer_sources.root().resolve()
    if path.is_relative_to(connections) and not path.is_relative_to(connections / layer_sources.account_key(principal)):
        raise ValueError("连接视图不属于当前账号")
    return path


def _target(raw, suffix):
    path = _local_path(raw, suffix)
    if not path.is_relative_to(local_files.WORKSPACE.resolve()):
        raise ValueError("请选择工作区内的保存位置")
    if path.exists():
        raise FileExistsError("同名文件已存在，请更换文件名")
    return path


def _validate_layer_spec(layer, path, principal):
    if not isinstance(layer, dict):
        raise ValueError("无法识别此图层定义结构")
    project_store._validate_layer(layer, 0, "relative" if _relative(layer) else "absolute", path, 6)
    if layer["kind"] == "table" or layer.get("group_path"):
        raise ValueError("该文件必须只包含一个空间图层")
    source = Path(layer["source"]["path"])
    source = _source(str(source if source.is_absolute() else path.parent / source), principal)
    if source.suffix.lower() != "." + layer["source"]["format"] or source.name.lower().endswith(".gwsource.json"):
        raise ValueError("图层文件中的数据格式与实际来源不一致")
    return layer, source


def _definition(data, path, principal):
    if (not isinstance(data, dict) or set(data) != {"type", "version", "layer"}
            or data["type"] != "ZEROGIS_LAYER" or type(data["version"]) is not int or data["version"] != 1):
        raise ValueError("无法识别此 ZEROGIS 图层文件")
    return _validate_layer_spec(data["layer"], path, principal)


def _relative(layer):
    return isinstance(layer, dict) and isinstance(layer.get("source"), dict) and isinstance(
        layer["source"].get("path"), str) and not Path(layer["source"]["path"]).is_absolute()


def save_definition(raw_path, layer, principal):
    path = _target(raw_path, SAVE_DEFINITION_SUFFIXES)
    ext = path.suffix.lower()
    document = {"type": "ZEROGIS_LAYER", "version": 1, "layer": layer}
    layer, source = _definition(document, path, principal)
    if source.is_relative_to(path.parent):
        layer["source"]["path"] = source.relative_to(path.parent).as_posix()
    rel_or_abs = (
        ("./" + layer["source"]["path"])
        if source.is_relative_to(path.parent) and ext == ".qlr"
        else layer["source"]["path"]
    )
    if ext == ".zglayer":
        payload = layer_definition_formats.serialize_zglayer(layer)
    elif ext == ".qlr":
        payload = layer_definition_formats.serialize_qlr(layer, rel_or_abs)
    elif ext == ".lyrx":
        payload = layer_definition_formats.serialize_lyrx(layer, layer["source"]["path"])
    elif ext == ".qml":
        payload = layer_definition_formats.serialize_qml(layer)
    elif ext == ".sld":
        payload = layer_definition_formats.serialize_sld(layer)
    else:
        raise ValueError(f"不支持的图层保存格式：{ext}")
    if len(payload) > MAX_BYTES:
        raise ValueError("图层配置超出文件大小限制")
    with tempfile.TemporaryDirectory(prefix=".zg-layer-", dir=path.parent) as directory:
        staging = Path(directory) / path.name
        project_store._create_exclusive(staging, payload)
        _publish(staging, path)
    return {"path": str(path), "format": ext.lstrip("."), "styleOnly": ext in layer_definition_formats.STYLE_ONLY_SUFFIXES}


def open_definition(raw_path, principal):
    path = _local_path(raw_path, OPEN_DEFINITION_SUFFIXES)
    with path.open("rb") as stream:
        payload = stream.read(MAX_BYTES + 1)
    if len(payload) > MAX_BYTES:
        raise ValueError("图层文件超出大小限制")
    ext = path.suffix.lower()
    if ext == ".qlr":
        layer, source = layer_definition_formats.parse_qlr(
            payload, path, lambda candidate, p: _validate_layer_spec(candidate, p, principal)
        )
    elif ext == ".lyrx":
        layer, source = layer_definition_formats.parse_lyrx(
            payload, path, lambda candidate, p: _validate_layer_spec(candidate, p, principal)
        )
    else:
        try:
            data = json.loads(payload)
        except (UnicodeDecodeError, json.JSONDecodeError) as ex:
            raise ValueError("无法识别此 ZEROGIS 图层文件") from ex
        layer, source = _definition(data, path, principal)
    layer["source"]["path"] = str(source)
    return {"layer": layer}


def validate_task(params, principal):
    if not isinstance(params, dict) or not isinstance(params.get("documentId"), str) or not 0 < len(params["documentId"]) <= 128:
        raise ValueError("操作需要当前地图文档")
    action = params.get("action")
    if action not in ("dxf", "graphics", "graphics_create", "graphics_append"):
        raise ValueError("不支持的图层数据操作")
    if action == "graphics_create":
        return action, None, "", None, _target(params.get("output"), ".gpkg"), None
    if action == "graphics_append":
        target = _local_path(params.get("path"), ".gpkg")
        if not target.is_file() or not target.is_relative_to(local_files.WORKSPACE.resolve()):
            raise ValueError("只能向工作区内的本地图形文件添加图元")
        return action, None, "", None, target, _local_geometry([params.get("geometry")])
    fids = params.get("fids")
    target = _target(params.get("output"), ".dxf" if action == "dxf" else ".gpkg")
    if action == "graphics" and "geometries" in params and "path" not in params and fids is None:
        return action, None, "", None, target, _local_geometry(params["geometries"])
    path = _source(params.get("path"), principal)
    if path.suffix.lower() not in gdal_bridge.VECTOR_EXT:
        raise ValueError("请选择原始矢量数据源")
    name = params.get("layer")
    if not isinstance(name, str) or len(name) > 300 or name.startswith("-") or any(ord(char) < 32 for char in name):
        raise ValueError("矢量图层名称无效")
    if fids is not None:
        if (not isinstance(fids, list) or not fids or action == "dxf" and len(fids) > MAX_CAD_FIDS
                or any(not isinstance(fid, str) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", fid)
                       or int(fid) >= 2**63 for fid in fids) or len(set(fids)) != len(fids)):
            raise ValueError("所选要素包含无效的源 FID，CAD 的所选范围最多 1,000 条")
    return action, path, name, fids, target, None


def _local_geometry(geometries):
    if not isinstance(geometries, list) or not geometries:
        raise ValueError("缺少本地图形几何")
    features = []
    for geometry in geometries:
        if (not isinstance(geometry, dict) or set(geometry) != {"type", "coordinates"}
                or not isinstance(geometry["type"], str) or geometry["type"] not in GEOMETRY_TYPES):
            raise ValueError("本地图形只接受点、线、面几何")
        project_store._validate_geojson_coordinates(geometry["coordinates"])
        features.append({"type": "Feature", "geometry": geometry, "properties": {}})
    return {"type": "FeatureCollection", "features": features}


def _source_layer(path, layer):
    layers = gdal_bridge.layers(path)["layers"]
    if not layer and len(layers) == 1:
        layer = layers[0]["name"]
    chosen = next((entry for entry in layers if entry["name"] == layer), None)
    if not chosen or layer.startswith("-") or chosen.get("geometry", "").strip().lower() in ("", "none"):
        raise ValueError("原始矢量图层不存在或没有几何字段")
    return layer


def _publish_graphics(staging, target):
    if not staging.is_file() or staging.stat().st_size < 100:
        raise ValueError("未生成有效的图形文件")
    with staging.open("r+b") as stream:
        os.fsync(stream.fileno())
    if os.name == "nt":
        os.rename(staging, target)  # Windows rename fails if the destination exists.
    else:
        os.link(staging, target)
    project_store._fsync_directory(target.parent)


def _graphics_task(action, path, layer, fids, target, local, cancel, progress):
    append = action == "graphics_append"
    root = os.environ.get("ZERO_TEMP_DIR") if append else target.parent
    with tempfile.TemporaryDirectory(prefix=".zg-graphics-", dir=root) as directory:
        folder = Path(directory)
        if local is not None:
            path, layer = folder / "draw.geojson", "draw"
            path.write_text(json.dumps(local, allow_nan=False), encoding="utf-8")
        elif path is not None:
            layer = _source_layer(path, layer)
        selection = None
        if fids is not None:
            selection = folder / "selected.txt"
            with selection.open("w", encoding="ascii") as stream:
                for fid in fids:
                    stream.write(fid + "\n")
        if cancel.is_set():
            raise GdalCancelled()
        progress(25, "正在逐条写入几何并构建空间索引")
        staging = target if append else folder / target.name
        if append:
            from gis_core_client import CoreBusy, write_source
            if not is_disk_graphics(target, GRAPHICS_LAYER):
                raise ValueError("只能向 ZEROGIS 图形图层添加图元")
            try:
                with write_source(target, short_publish=True):
                    if cancel.is_set():
                        raise GdalCancelled()
                    result = gdal_bridge.write_graphics_package(target, path, layer, append=True)
            except CoreBusy as exc:
                raise ValueError(str(exc)) from exc
        else:
            result = gdal_bridge.write_graphics_package(staging, path, layer, selection)
        if action != "graphics_create" and not result["exported"]:
            raise ValueError("没有可写入图形图层的有效几何")
        if not append:
            progress(90, "正在提交磁盘图形图层")
            if cancel.is_set():
                raise GdalCancelled()
            _publish_graphics(staging, target)
    return {"path": str(target), "layer": GRAPHICS_LAYER, **result}


def run_task(spec, cancel, progress):
    action, path, layer, fids, target, local = spec
    if action != "dxf":
        return _graphics_task(action, path, layer, fids, target, local, cancel, progress)
    layer = _source_layer(path, layer)
    if cancel.is_set():
        raise GdalCancelled()
    progress(18, "正在读取原始矢量要素")
    with tempfile.TemporaryDirectory(prefix=".zg-cad-", dir=target.parent) as directory:
        staging = Path(directory) / target.name
        gdal_bridge.export_source_dxf(path, layer, staging, fids)
        written = gdal_bridge.text_json("ogrinfo.exe", "-ro", "-so", "-json", str(staging), "entities", timeout=90)
        count = next((item.get("featureCount", 0) for item in written.get("layers", []) if item.get("name") == "entities"), 0)
        if not count:
            raise ValueError("DXF 中没有可写出的几何")
        if cancel.is_set():
            raise GdalCancelled()
        _publish(staging, target)
    return {"path": str(target), "exported": count}
