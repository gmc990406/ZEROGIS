"""B03 data-source selection and read-only vector export.

Implements the local-file / existing-dataset part of source
data_source_selection_workflow.py in ZEROGIS's existing GDAL architecture.

No PyQGIS, no source-code imports, no original source mutations, no Ribbon/UI
changes. The target workspace is the ONLY destination for generated files.
"""
from __future__ import annotations

import os
import re
import secrets
from pathlib import Path

import gdal_bridge
import local_files

MAX_BATCH = 64
MAX_EXPORT_BYTES = 512 * 1024 * 1024
_VECTOR = frozenset(gdal_bridge.VECTOR_EXT)
_SUPPORTED = frozenset(local_files.READABLE)
_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = re.compile(r'^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)', re.IGNORECASE)
_CONTAINER = frozenset((".gdb", ".gpkg", ".mdb", ".sqlite", ".db"))
_BATCH_CODES = frozenset(("SOURCE_MISSING", "SOURCE_UNSUPPORTED", "SOURCE_LAYER_REQUIRED",
                           "SOURCE_LAYER_MISSING", "SOURCE_DUPLICATE", "SOURCE_NO_GDAL",
                           "SOURCE_UNSAFE_PATH", "SOURCE_CATALOG_ERROR"))


def _safe_source(value):
    if not isinstance(value, str) or not value or len(value) > 4096:
        raise ValueError("数据源路径无效")
    if value.startswith(("\\\\", "//")) or "\x00" in value:
        raise ValueError("不允许网络数据源或非法路径")
    p = Path(value)
    if not p.is_absolute():
        raise ValueError("必须使用本机绝对路径")
    if p.is_symlink():
        raise ValueError("不允许通过符号链接读取 GIS 数据")
    canonical = local_files.resolve(value)
    if not canonical.exists():
        raise ValueError("数据源不存在")
    if canonical.suffix.lower() not in _SUPPORTED:
        raise ValueError("不支持的 GIS 数据格式")
    if canonical.is_dir() and canonical.suffix.lower() != ".gdb":
        raise ValueError("仅允许将 GDB 目录作为 GIS 数据源")
    if canonical.is_file() and canonical.suffix.lower() == ".gdb":
        raise ValueError("GDB 数据源必须是文件夹")
    return canonical


def _layer_catalog(path, cached):
    key = os.path.normcase(str(path))
    if key not in cached:
        if not gdal_bridge.available():
            raise ValueError("GDAL 引擎不可用，无法列出图层")
        catalog = gdal_bridge.layers(path)
        names = [layer["name"] for layer in catalog.get("layers", ())
                 if isinstance(layer, dict) and isinstance(layer.get("name"), str)
                 and layer["name"]]
        if not names:
            raise ValueError("数据源没有可用的图层")
        cached[key] = (catalog.get("driver", ""), names)
    return cached[key]


def _inspect_one(raw, cached):
    if not isinstance(raw, dict):
        raise ValueError("数据源项必须是对象")
    path = _safe_source(raw.get("path"))
    fmt = path.suffix.lower().lstrip(".")
    layer = raw.get("layer")
    if layer is not None and (not isinstance(layer, str) or not layer.strip()
                              or len(layer) > 300 or "\x00" in layer):
        raise ValueError("图层名称无效")
    resolved_layer = layer or ""
    driver = ""
    if fmt in {ext.lstrip(".") for ext in _CONTAINER} or layer is not None:
        if fmt not in {ext.lstrip(".") for ext in _VECTOR}:
            raise ValueError("栅格源不支持指定内部图层")
        driver, names = _layer_catalog(path, cached)
        if layer is not None and layer not in names:
            raise ValueError("所选图层在数据源中不存在")
        if layer is None and len(names) > 1:
            raise ValueError("多图层数据源必须明确选择内部图层")
        if layer is None:
            resolved_layer = names[0]
    return {"path": str(path), "layer": resolved_layer, "format": fmt,
            "kind": "raster" if path.suffix.lower() in gdal_bridge.RASTER_EXT else "vector",
            "driver": driver, "read_only": True,
            "size": path.stat().st_size if path.is_file() else None}


def inspect_batch(raw):
    """Bounded, read-only, per-source preflight before ANY map-layer mutation.

    Does not open geometries or manufacture a success count from partial imports.
    The caller decides whether to proceed; errors are per source, preserving order.
    """
    if not isinstance(raw, list) or not (1 <= len(raw) <= MAX_BATCH):
        raise ValueError(f"每批必须指定 1～{MAX_BATCH} 个数据源")
    cached = {}
    seen = set()
    items = []
    errors = []
    for i, value in enumerate(raw):
        hint = value if isinstance(value, dict) else {}
        try:
            item = _inspect_one(value, cached)
            identity = (os.path.normcase(item["path"]), item["layer"].casefold())
            if identity in seen:
                raise ValueError("重复选择相同数据源与图层")
            seen.add(identity)
            items.append({"index": i, **item})
        except (OSError, ValueError) as exc:
            message = str(exc)
            code = ("SOURCE_LAYER_MISSING" if "图层在数据源中不存在" in message else
                    "SOURCE_MISSING" if "不存在" in message else
                    "SOURCE_DUPLICATE" if "重复" in message else
                    "SOURCE_LAYER_REQUIRED" if "必须明确" in message else
                    "SOURCE_NO_GDAL" if "GDAL" in message else
                    "SOURCE_UNSAFE_PATH" if "网络" in message or "符号链接" in message or "绝对路径" in message else
                    "SOURCE_UNSUPPORTED" if "不支持" in message or "仅允许" in message else
                    "SOURCE_CATALOG_ERROR")
            errors.append({"index": i, "path": hint.get("path") if isinstance(hint.get("path"), str) else "",
                           "layer": hint.get("layer") if isinstance(hint.get("layer"), str) else "",
                           "code": code, "message": message})
    return {"ok": not errors, "total": len(raw), "ready": len(items),
            "items": items, "errors": errors}


def _destination(parent, name):
    if not isinstance(name, str) or name != name.strip() or not (1 <= len(name) <= 100):
        raise ValueError("成果文件名无效")
    if _BAD_FILENAME.search(name) or name.startswith(".") or name.endswith((".", " ")):
        raise ValueError("成果文件名包含非法字符")
    if _RESERVED.match(name):
        raise ValueError("成果文件名为 Windows 保留名称")
    if not name.lower().endswith(".geojson"):
        raise ValueError("当前仅允许导出 GeoJSON 成果")
    if not isinstance(parent, str) or not parent:
        raise ValueError("必须选择导出文件夹")
    target_dir = local_files.resolve(parent)
    workspace = local_files.WORKSPACE.resolve()
    if target_dir != workspace and workspace not in target_dir.parents:
        raise ValueError("仅允许保存到 ZEROGIS workspace 目录")
    if not target_dir.is_dir():
        raise ValueError("导出目录不存在")
    target = target_dir / name
    if target.exists() or target.is_symlink():
        raise FileExistsError("同名成果文件已存在，禁止自动覆盖")
    return target


def export_vector(parent, name, source_path, layer=None):
    """GDAL streams one selected vector layer to an exclusive workspace target.

    Never passes update/append flags or changes the source. Staging and final
    rename are on the same volume; any failure leaves the target uncreated.
    """
    target = _destination(parent, name)
    source = _safe_source(source_path)
    if source.suffix.lower() not in _VECTOR:
        raise ValueError("本轮仅支持矢量图层导出 GeoJSON")
    if os.path.normcase(str(source)) == os.path.normcase(str(target)):
        raise ValueError("导出目标不能覆盖数据源")
    item = _inspect_one({"path": str(source), "layer": layer}, {})
    if not gdal_bridge.available():
        raise ValueError("GDAL 引擎不可用，无法导出矢量成果")
    if target.exists():
        raise FileExistsError("成果文件名已占用")
    staging = target.with_name("." + target.stem + "." + secrets.token_hex(12) + ".partial.geojson")
    try:
        args = ["-f", "GeoJSON", "-t_srs", "EPSG:4326",
                "-lco", "RFC7946=YES", str(staging), str(source)]
        if item["layer"]:
            args.append(item["layer"])
        gdal_bridge.run("ogr2ogr.exe", *args, timeout=180, limit=1024*1024)
        if not staging.is_file():
            raise ValueError("GDAL 未生成矢量成果")
        length = staging.stat().st_size
        if length < 32 or length > MAX_EXPORT_BYTES:
            raise ValueError("导出结果为空或超过 512 MiB 安全上限")
        # The native Windows rename fails when the destination already exists.
        # On other OSes use link() for the same no-overwrite semantics.
        with staging.open("r+b") as stream:
            os.fsync(stream.fileno())
        if os.name == "nt":
            os.rename(staging, target)
        else:
            os.link(staging, target)
        return {"name": name, "path": str(target), "bytes": length, "format": "geojson",
                "source_path": str(source), "source_layer": item["layer"],
                "crs": "EPSG:4326", "source_read_only": True}
    finally:
        try:
            staging.unlink(missing_ok=True)
        except OSError:
            pass
