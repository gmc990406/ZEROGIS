"""Isolated zerogis.project JSON store (B01a).

Stdlib only. Validates the project schema and writes a selected local project via a
same-directory temp file, fsync and os.replace, and never opens layer sources.
This module is not the project HTTP API and does not change UI state.
"""
from __future__ import annotations

import copy
import json
import math
import os
import re
import stat
import uuid
import project_crypto
import project_package
from datetime import datetime
from pathlib import Path

SCHEMA = "zerogis.project"
SCHEMA_VERSION = 7
_SUPPORTED_SCHEMA_VERSIONS = {1, 2, 3, 4, 5, 6, 7}
PROJECT_SUFFIX = ".zgis"
LEGACY_SUFFIX = ".zgproj.json"
MAX_BYTES = 2 * 1024 * 1024
DISPLAY_CRS = "EPSG:4326"
REPARSE_POINT = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
_BINARY = getattr(os, "O_BINARY", 0)
_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}
_FORMATS = {"geojson", "json", "shp", "gdb", "gpkg", "sqlite", "db", "tab", "csv", "tif", "tiff", "vrt", "img", "jp2", "j2k", "asc", "dem", "ecw", "sid", "nc", "grd", "ers", "bil", "bip", "bsq", "rst", "png", "jpg", "jpeg", "bmp"}
_KINDS = {"point", "line", "polygon", "raster", "table"}
_TOP_KEYS = {
    "schema", "schema_version", "project_id", "name", "saved_at", "generation",
    "active_document_id", "path_policy", "crs", "documents",
}
_TOP_V7_OPTIONAL_KEYS = {"layouts", "active_layout_id"}
_LAYOUT_KEYS = {"id", "name", "order", "unit", "pages", "elements"}
_LAYOUT_OPTIONAL_KEYS = {"aids", "series"}
_LAYOUT_PAGE_KEYS = {"id", "name", "paper", "orientation", "width_mm", "height_mm", "margin_mm", "background"}
_LAYOUT_ORIENTATIONS = {"landscape", "portrait"}
_LAYOUT_ELEMENT_KEYS = {"id", "type", "page_id", "name", "geometry", "state", "frame_style", "props"}
_LAYOUT_ELEMENT_OPTIONAL_KEYS = {"anchor"}
_LAYOUT_GEOM_KEYS = {"x_mm", "y_mm", "width_mm", "height_mm", "rotation_deg"}
_DOC_KEYS = {"id", "name", "order", "view", "layers"}
_DOC_V2_KEYS = _DOC_KEYS | {"bookmarks"}
_DOC_V3_KEYS = _DOC_V2_KEYS | {"markers", "graphics"}
_DOC_V4_KEYS = _DOC_V3_KEYS | {"tool_results"}
_VIEW_KEYS = {"center", "zoom"}
_BOOKMARK_KEYS = {"id", "name", "center", "zoom"}
_MARKER_KEYS = {"id", "name", "note", "coordinates", "color", "visible"}
_MARKER_V4_KEYS = _MARKER_KEYS | {"label_mode"}
_MARKER_V5_KEYS = _MARKER_V4_KEYS | {"icon_id"}
_MARKER_ICON_IDS = {"pin","check","alert","flag","flask","device","shield","pulse","user","car","camera","warning"}
_TOOL_RESULT_KEYS = {"id","name","type","points","value","unit","color","visible"}
_TOOL_RESULT_V6_KEYS = _TOOL_RESULT_KEYS | {"line_style","line_width"}
_LINE_STYLES = {"solid","dash","dot"}
_GRAPHIC_LAYER_KEYS = {"id", "name", "order", "kind", "color", "visible", "group_path", "features"}
_FEATURE_KEYS = {"type", "id", "properties", "geometry"}
_GEOMETRY_KEYS = {"type", "coordinates"}
_LAYER_KEYS = {"id", "name", "kind", "visible", "order", "source", "style", "source_crs"}
_SOURCE_KEYS = {"scheme", "path", "layer", "format", "read_only"}
_STYLE_KEYS = {"color", "opacity", "radius", "weight"}
_OPTIONAL_STYLE_KEYS = {"categorized", "advanced", "labeling", "decoration", "raster_mode"}
_CATEGORY_KEYS = {"field", "items", "fallback"}
_CLASS_KEYS = {"value", "color"}
_CRS_KEYS = {"display", "authority", "code", "geographic"}
_SOURCE_CRS_KEYS = {"authority", "code", "wkt_name"}
_POLICY_KEYS = {"file_reference_mode"}


class ProjectStoreError(ValueError):
    """Schema, CRS or path rule rejected the project document."""


def validate_project(document, project_path=None, workspace_root=None):
    """Validate v1/v2 map snapshots and v3 markers, groups and local graphics.

    ``workspace_root`` is accepted for call-site compatibility and is not used;
    project-file validation is enforced by save_project/load_project.
    """
    del workspace_root
    if not isinstance(document, dict):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    if "schema" not in document or document["schema"] != SCHEMA:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    version = document.get("schema_version")
    if type(version) is not int or version not in _SUPPORTED_SCHEMA_VERSIONS:
        raise ProjectStoreError("PROJECT_SCHEMA_UNSUPPORTED")
    doc_keys = set(document)
    if version < 7:
        if doc_keys != _TOP_KEYS:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    else:
        if not _TOP_KEYS.issubset(doc_keys) or not doc_keys.issubset(_TOP_KEYS | _TOP_V7_OPTIONAL_KEYS):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    _require_uuid(document["project_id"])
    _require_text(document["name"], "PROJECT_SCHEMA_INVALID")
    _require_timestamp(document["saved_at"])
    if type(document["generation"]) is not int or document["generation"] < 0:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    policy = _require_object(document["path_policy"], _POLICY_KEYS)
    mode = policy["file_reference_mode"]
    if mode not in {"absolute", "relative", "portable"}:
        raise ProjectStoreError("PROJECT_PATH_POLICY_INVALID")
    crs = _require_object(document["crs"], _CRS_KEYS)
    if (
        crs["display"] != DISPLAY_CRS
        or crs["authority"] != "EPSG"
        or type(crs["code"]) is not int
        or crs["code"] != 4326
        or crs["geographic"] is not True
    ):
        raise ProjectStoreError("PROJECT_CRS_UNSUPPORTED")
    documents = document["documents"]
    if not isinstance(documents, list) or not 1 <= len(documents) <= 16:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    seen_ids = set()
    for index, item in enumerate(documents):
        doc_id = _validate_document(item, index, mode, project_path, version)
        if doc_id in seen_ids:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen_ids.add(doc_id)
    active = document["active_document_id"]
    if not isinstance(active, str) or active not in seen_ids:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if version >= 7 and "layouts" in document:
        layouts = document["layouts"]
        if not isinstance(layouts, list) or len(layouts) > 64:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen_layout_ids = set()
        for index, layout in enumerate(layouts):
            lid = _validate_layout(layout, index)
            if lid in seen_layout_ids:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            seen_layout_ids.add(lid)
        active_layout = document.get("active_layout_id")
        if active_layout not in (None, ""):
            if not isinstance(active_layout, str) or active_layout not in seen_layout_ids:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return document


def _validate_layout(item, index):
    if not isinstance(item, dict):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    keys = set(item)
    if not _LAYOUT_KEYS.issubset(keys) or not keys.issubset(_LAYOUT_KEYS | _LAYOUT_OPTIONAL_KEYS):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    layout_id = _require_text(item["id"], "PROJECT_SCHEMA_INVALID")
    _require_text(item["name"], "PROJECT_SCHEMA_INVALID")
    if type(item["order"]) is not int or item["order"] != index:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if item["unit"] != "mm":
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    pages = item["pages"]
    if not isinstance(pages, list) or not 1 <= len(pages) <= 64:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    seen_pages = set()
    for page in pages:
        pg = _require_object(page, _LAYOUT_PAGE_KEYS)
        pid = _require_text(pg["id"], "PROJECT_SCHEMA_INVALID")
        if pid in seen_pages:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen_pages.add(pid)
        _require_text(pg["name"], "PROJECT_SCHEMA_INVALID")
        _require_text(pg["paper"], "PROJECT_SCHEMA_INVALID")
        if pg["orientation"] not in _LAYOUT_ORIENTATIONS:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        w = _require_finite(pg["width_mm"])
        h = _require_finite(pg["height_mm"])
        if w <= 0 or h <= 0 or w > 5000 or h > 5000:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        margin = pg["margin_mm"]
        if not isinstance(margin, list) or len(margin) != 4:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        for mv_raw in margin:
            mv = _require_finite(mv_raw)
            if mv < 0 or mv > 1000:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        _require_text(pg["background"], "PROJECT_SCHEMA_INVALID")
    elements = item["elements"]
    if not isinstance(elements, list) or len(elements) > 500:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    seen_els = set()
    for el in elements:
        if not isinstance(el, dict):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        ekeys = set(el)
        if not _LAYOUT_ELEMENT_KEYS.issubset(ekeys) or not ekeys.issubset(_LAYOUT_ELEMENT_KEYS | _LAYOUT_ELEMENT_OPTIONAL_KEYS):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        e = el
        eid = _require_text(e["id"], "PROJECT_SCHEMA_INVALID")
        if eid in seen_els:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen_els.add(eid)
        _require_text(e["type"], "PROJECT_SCHEMA_INVALID")
        if not isinstance(e["page_id"], str) or e["page_id"] not in seen_pages:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        _require_text(e["name"], "PROJECT_SCHEMA_INVALID")
        geom = _require_object(e["geometry"], _LAYOUT_GEOM_KEYS)
        _require_finite(geom["x_mm"])
        _require_finite(geom["y_mm"])
        gw = _require_finite(geom["width_mm"])
        gh = _require_finite(geom["height_mm"])
        _require_finite(geom["rotation_deg"])
        if gw < 0 or gh < 0:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        if not isinstance(e["state"], dict) or not isinstance(e["frame_style"], dict) or not isinstance(e["props"], dict):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        if "anchor" in e and e["anchor"] is not None and not isinstance(e["anchor"], dict):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "aids" in item and not isinstance(item["aids"], dict):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "series" in item and item["series"] is not None and not isinstance(item["series"], dict):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return layout_id


def save_project(path, document, workspace_root=None, *, secret=None):
    """Atomically write ``document`` to its selected local project path.

    Layer source paths are metadata only and are never opened or replaced.
    """
    target = _require_project_path(path, workspace_root)
    if isinstance(target, Path) and (target.is_symlink() or _is_reparse(target)):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    if target.exists() and not _is_regular_file(target):
        raise OSError("PROJECT_PATH_UNSAFE")
    if not isinstance(document, dict):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    snapshot = copy.deepcopy(document)
    validate_project(snapshot, project_path=target)
    raw = _dump(snapshot)
    is_zgis = target.name.lower().endswith(PROJECT_SUFFIX)
    plaintext = project_package.build(snapshot) if is_zgis else raw
    use_crypto = is_zgis and isinstance(secret, project_crypto.ZgisSecret)
    payload = project_crypto.seal(plaintext, secret) if use_crypto else plaintext
    operation = uuid.uuid4().hex
    temp_path = target.parent / f".{target.name}.tmp-{operation}{target.suffix}"
    backup_path = target.parent / f".{target.name}.bak-{operation}{target.suffix}"
    existed = _is_regular_file(target)
    temp_created = False
    backup_created = False
    replaced = False
    try:
        _create_exclusive(temp_path, payload)
        temp_created = True
        _verify_payload(temp_path, payload, target, snapshot, secret=secret)
        if existed:
            _create_exclusive(backup_path, target.read_bytes())
            backup_created = True
        os.replace(temp_path, target)
        replaced = True
        temp_created = False
        _verify_payload(target, payload, target, snapshot, secret=secret)
        if backup_created:
            _unlink_quiet(backup_path)
            backup_created = False
        return snapshot
    except Exception:
        if replaced:
            _rollback(target, backup_path, backup_created, existed)
            backup_created = False
        raise
    finally:
        if temp_created:
            _unlink_quiet(temp_path)
        if backup_created and not replaced:
            _unlink_quiet(backup_path)


def load_project(path, workspace_root=None, *, password=None, include_secret=False):
    """Read plaintext legacy or authenticated .zgis, without mutating the source."""
    target = _require_project_path(path, workspace_root)
    if not _is_regular_file(target) or target.is_symlink() or _is_reparse(target):
        raise OSError("PROJECT_PATH_UNSAFE")
    is_zgis = target.name.lower().endswith(PROJECT_SUFFIX)
    raw = _read_bounded(target, extra=64 if is_zgis else 0)
    is_encrypted = raw.startswith(project_crypto.MAGIC)
    if is_encrypted:
        payload, secret = project_crypto.unseal(raw, password)
    else:
        payload, secret = raw, None
    document, _package = project_package.unpack(payload) if is_zgis else (_loads(payload), None)
    validate_project(document, project_path=target)
    return (document, secret) if include_secret else document


def is_file_encrypted(path) -> bool:
    try:
        p = Path(path)
        if not p.is_file():
            return False
        with open(p, "rb") as fh:
            return fh.read(len(project_crypto.MAGIC)) == project_crypto.MAGIC
    except OSError:
        return False


def inspect_project(path, workspace_root=None, *, password=None, secret=None):
    """Read-only listing of the actual project package (plain or encrypted .zgis).

    Does not create sessions, open external GIS sources, or mutate the file.
    """
    target = _require_project_path(path, workspace_root)
    if not _is_regular_file(target) or target.is_symlink() or _is_reparse(target):
        raise OSError("PROJECT_PATH_UNSAFE")
    is_zgis = target.name.lower().endswith(PROJECT_SUFFIX)
    raw = _read_bounded(target, extra=64 if is_zgis else 0)
    is_encrypted = raw.startswith(project_crypto.MAGIC)
    if is_zgis:
        if is_encrypted:
            if secret is not None:
                payload = project_crypto.verify(raw, secret)
            else:
                payload, _ = project_crypto.unseal(raw, password)
        else:
            payload = raw
        doc, package = project_package.unpack(payload)
    else:
        doc = _loads(raw)
        package = {"format": "legacy-plaintext-json", "version": 0,
                   "entries": [{"name": "project.json", "bytes": len(raw), "verified": True}],
                   "native_qgis_project": False, "resource_count": None}
    validate_project(doc, project_path=target)
    resources = []
    resolved = resolved_project(doc, target)
    for doc_index, map_doc in enumerate(doc["documents"]):
        for layer_index, layer in enumerate(map_doc["layers"]):
            source = layer["source"]
            raw_path = source["path"]
            actual_path = resolved["documents"][doc_index]["layers"][layer_index]["source"]["path"]
            resources.append({
                "document": map_doc["name"], "layer_id": layer["id"],
                "name": layer["name"], "kind": layer["kind"],
                "format": source["format"], "path": raw_path,
                "available": os.path.lexists(actual_path),
                "bundled": False
            })
    return {
        "path": str(target), "name": doc["name"], "saved_at": doc["saved_at"],
        "project_id": doc["project_id"],
        "encrypted": is_encrypted, "format": package["format"],
        "version": package["version"],
        "native_qgis_project": False,
        "map_documents": [{"name": item["name"], "layer_count": len(item["layers"])}
                          for item in doc["documents"]],
        "layer_count": len(resources),
        "resources": resources,
        "bundled_source_files": 0,
        "entries": package["entries"],
        "verified": True
    }


def _validate_document(item, index, mode, project_path, schema_version):
    expected = (_DOC_KEYS if schema_version == 1 else
                _DOC_V2_KEYS if schema_version == 2 else _DOC_V3_KEYS if schema_version == 3 else _DOC_V4_KEYS)
    if schema_version >= 3 and isinstance(item, dict) and "groups" in item:
        expected = expected | {"groups"}
    document = _require_object(item, expected)
    groups = document.get("groups", [])
    if not isinstance(groups, list) or len(groups) > 2000:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    seen_groups = set()
    for path in groups:
        _validate_group_path(path)
        if not path or tuple(path) in seen_groups:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen_groups.add(tuple(path))
    doc_id = _require_text(document["id"], "PROJECT_SCHEMA_INVALID")
    _require_text(document["name"], "PROJECT_SCHEMA_INVALID")
    if type(document["order"]) is not int or document["order"] != index:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    view = _require_object(document["view"], _VIEW_KEYS)
    center = view["center"]
    if not isinstance(center, list) or len(center) != 2:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    latitude = _require_finite(center[0])
    longitude = _require_finite(center[1])
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    zoom = _require_finite(view["zoom"])
    if not 0 <= zoom <= 24:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if schema_version >= 2:
        bookmarks = document["bookmarks"]
        if not isinstance(bookmarks, list) or len(bookmarks) > 1000:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        bookmark_ids = set()
        for bookmark in bookmarks:
            value = _require_object(bookmark, _BOOKMARK_KEYS)
            bookmark_id = _require_text(value["id"], "PROJECT_SCHEMA_INVALID")
            name = _require_text(value["name"], "PROJECT_SCHEMA_INVALID")
            if len(bookmark_id) > 128 or len(name.strip()) > 65 or bookmark_id in bookmark_ids:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if any(ord(ch) < 32 for ch in name):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            bookmark_ids.add(bookmark_id)
            center = value["center"]
            if not isinstance(center, list) or len(center) != 2:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            latitude = _require_finite(center[0])
            longitude = _require_finite(center[1])
            if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            bookmark_zoom = _require_finite(value["zoom"])
            if not 0 <= bookmark_zoom <= 24:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if schema_version >= 3:
        markers = document["markers"]
        if not isinstance(markers, list) or len(markers) > 5000:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        marker_ids = set()
        for marker in markers:
            value = _require_object(marker, _MARKER_V5_KEYS if schema_version >= 5 else _MARKER_V4_KEYS if schema_version >= 4 else _MARKER_KEYS)
            marker_id = _require_text(value["id"], "PROJECT_SCHEMA_INVALID")
            name = _require_text(value["name"], "PROJECT_SCHEMA_INVALID")
            note = value["note"]
            if not isinstance(note, str):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if (len(marker_id) > 128 or len(name.strip()) > 65 or len(note) > 500 or
                    marker_id in marker_ids or type(value["visible"]) is not bool):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if not isinstance(note, str) or any(ord(ch) < 32 and ch not in "\t\n" for ch in note):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            marker_ids.add(marker_id)
            if schema_version >= 4 and value["label_mode"] not in {"auto","always","hidden"}:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if schema_version >= 5 and value["icon_id"] not in _MARKER_ICON_IDS:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            coords = value["coordinates"]
            if not isinstance(coords, list) or len(coords) != 2:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            latitude, longitude = (_require_finite(coords[0]), _require_finite(coords[1]))
            if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            color = value["color"]
            if not isinstance(color, str) or len(color) != 7 or color[0] != "#" or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:]):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    layers = document["layers"]
    if not isinstance(layers, list):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    seen = set()
    for layer_index, layer in enumerate(layers):
        layer_id = _validate_layer(layer, layer_index, mode, project_path, schema_version)
        if layer_id in seen:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen.add(layer_id)
    if schema_version >= 3:
        graphics = document["graphics"]
        if not isinstance(graphics, list) or len(graphics) > 100:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        for graphic_index, graphic in enumerate(graphics):
            graphic_id = _validate_graphic_layer(graphic, graphic_index)
            if graphic_id in seen:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            seen.add(graphic_id)

    if schema_version >= 4:
        tool_results = document["tool_results"]
        if not isinstance(tool_results,list) or len(tool_results)>100:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        tool_ids = set()
        for item in tool_results:
            value = _require_object(item,_TOOL_RESULT_V6_KEYS if schema_version >= 6 else _TOOL_RESULT_KEYS)
            result_id = _require_text(value["id"],"PROJECT_SCHEMA_INVALID")
            title = _require_text(value["name"],"PROJECT_SCHEMA_INVALID")
            kind = value["type"]
            if (not result_id or len(result_id)>128 or result_id in tool_ids or
                not title.strip() or len(title)>65 or any(ord(ch)<32 for ch in title) or
                kind not in {"distance","area"} or type(value["visible"]) is not bool):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            tool_ids.add(result_id)
            if schema_version >= 6:
                if value["line_style"] not in _LINE_STYLES or type(value["line_width"]) not in (int,float):
                    raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
                line_width = _require_finite(value["line_width"])
                if not 1 <= line_width <= 8:
                    raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if value["unit"]!=("m" if kind=="distance" else "m²"):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            color = value["color"]
            if not isinstance(color,str) or len(color)!=7 or color[0]!="#" or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:]):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            number = _require_finite(value["value"])
            if number<0 or number>1e16:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            points = value["points"]
            if not isinstance(points,list) or (len(points)!=2 if kind=="distance" else not 3<=len(points)<=128):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            for p in points:
                if not isinstance(p,list) or len(p)!=2:
                    raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
                lat = _require_finite(p[0]);lng = _require_finite(p[1])
                if not -90<=lat<=90 or not -180<=lng<=180:
                    raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return doc_id


def _validate_group_path(value):
    if not isinstance(value, list) or len(value) > 16:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    for part in value:
        name = _require_text(part, "PROJECT_SCHEMA_INVALID")
        if len(name) > 65 or any(ord(ch) < 32 for ch in name):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")


def _validate_graphic_layer(item, index):
    optional = {"style", "scale_range"}.intersection(item) if isinstance(item, dict) else set()
    graphic = _require_object(item, _GRAPHIC_LAYER_KEYS | optional)
    if "scale_range" in graphic:
        _validate_scale_range(graphic["scale_range"])
    if "style" in graphic:
        style=_require_object(graphic["style"],{"radius","weight","opacity"})
        if not 0 < _require_finite(style["radius"]) <= 200 or not 0 < _require_finite(style["weight"]) <= 400 or not 0 <= _require_finite(style["opacity"]) <= 1:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    graphic_id = _require_text(graphic["id"], "PROJECT_SCHEMA_INVALID")
    name = _require_text(graphic["name"], "PROJECT_SCHEMA_INVALID")
    if (len(graphic_id) > 128 or len(name.strip()) > 65 or
            graphic["kind"] not in {"point", "line", "polygon"} or
            type(graphic["visible"]) is not bool or type(graphic["order"]) is not int or
            graphic["order"] != index):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    color = graphic["color"]
    if not isinstance(color, str) or len(color) != 7 or color[0] != "#" or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:]):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    _validate_group_path(graphic["group_path"])
    features = graphic["features"]
    if not isinstance(features, list) or len(features) > 20000:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    seen = set()
    vertex_count = 0
    for feature in features:
        value = _require_object(feature, _FEATURE_KEYS)
        if value["type"] != "Feature" or not isinstance(value["id"], (str, int)) or isinstance(value["id"], bool):
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        feature_id = str(value["id"])
        if not feature_id or len(feature_id) > 128 or feature_id in seen:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        seen.add(feature_id)
        properties = value["properties"]
        if not isinstance(properties, dict) or len(properties) > 64:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        for key, prop in properties.items():
            if not isinstance(key, str) or not key or len(key) > 128 or isinstance(prop, (dict, list)):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if prop is not None and type(prop) not in {str, int, float, bool}:
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if isinstance(prop, str) and (len(prop) > 500 or any(ord(ch) < 32 and ch not in "\t\n" for ch in prop)):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
            if isinstance(prop, float) and not math.isfinite(prop):
                raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        geometry = _require_object(value["geometry"], _GEOMETRY_KEYS)
        if geometry["type"] not in {"Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon"}:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        vertex_count += _validate_geojson_coordinates(geometry["coordinates"])
        if vertex_count > 200000:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return graphic_id


def _validate_geojson_coordinates(value):
    if not isinstance(value, list) or not value:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if len(value) >= 2 and all(type(part) in {int, float} for part in value):
        longitude, latitude = _require_finite(value[0]), _require_finite(value[1])
        if len(value) != 2 or not -180 <= longitude <= 180 or not -90 <= latitude <= 90:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        return 1
    return sum(_validate_geojson_coordinates(part) for part in value)


def _validate_field_presentation(presentation):
    presentation = _require_object(presentation, {"order", "fields"})
    order, fields = presentation["order"], presentation["fields"]
    code = "PROJECT_SCHEMA_INVALID"
    if not isinstance(order, list) or not isinstance(fields, list):
        raise ProjectStoreError(code)
    def field_name(value):
        if len(_require_text(value, code)) > 256:
            raise ProjectStoreError(code)
        return value
    names = [field_name(value) for value in order]
    if len(names) != len(set(names)):
        raise ProjectStoreError(code)
    seen = set()
    for entry in fields:
        if not isinstance(entry, dict) or "name" not in entry or set(entry) - {"name", "alias", "hidden", "readonly", "decimals"}:
            raise ProjectStoreError(code)
        name = field_name(entry["name"])
        if name in seen:
            raise ProjectStoreError(code)
        seen.add(name)
        if "alias" in entry and len(_require_text(entry["alias"], code)) > 80:
            raise ProjectStoreError(code)
        if any(key in entry and type(entry[key]) is not bool for key in ("hidden", "readonly")):
            raise ProjectStoreError(code)
        if "decimals" in entry and (type(entry["decimals"]) is not int or not 0 <= entry["decimals"] <= 12):
            raise ProjectStoreError(code)


def _validate_scale_range(value):
    bounds = _require_object(value, {"far", "near"})
    far, near = bounds["far"], bounds["near"]
    if (far is None and near is None or
            any(bound is not None and not 0 < _require_finite(bound) <= 1_000_000_000 for bound in (far, near)) or
            far is not None and near is not None and near > far):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")


def _validate_layer(item, index, mode, project_path, schema_version):
    allowed = _LAYER_KEYS | ({"group_path"} if schema_version >= 3 else set())
    if schema_version >= 6:
        allowed.update(("field_presentation", "scale_range", "graphics_storage"))
    if (not isinstance(item, dict) or not _LAYER_KEYS.issubset(item) or
            set(item) - allowed):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    layer = item
    layer_id = _require_text(layer["id"], "PROJECT_SCHEMA_INVALID")
    _require_text(layer["name"], "PROJECT_SCHEMA_INVALID")
    if layer["kind"] not in _KINDS or type(layer["visible"]) is not bool:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if type(layer["order"]) is not int or layer["order"] != index:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "group_path" in layer:
        _validate_group_path(layer["group_path"])
    if "field_presentation" in layer:
        _validate_field_presentation(layer["field_presentation"])
    if "scale_range" in layer:
        if layer["kind"] == "table":
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        _validate_scale_range(layer["scale_range"])
    source = _require_object(layer["source"], _SOURCE_KEYS)
    if source["scheme"] != "file" or source["read_only"] is not True:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if not isinstance(source["layer"], str) or any(ord(ch) < 32 or ch in "\\/" for ch in source["layer"]):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if source["format"] not in _FORMATS:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "graphics_storage" in layer and (layer["graphics_storage"] is not True or layer["kind"]!="polygon" or
                                       source["format"]!="gpkg" or source["layer"]!="graphics"):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    _validate_source_path(source["path"], mode, project_path)
    style = layer["style"]
    if not isinstance(style, dict) or not _STYLE_KEYS.issubset(style) or set(style) - (_STYLE_KEYS | _OPTIONAL_STYLE_KEYS):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    color = style["color"]
    if not isinstance(color, str) or len(color) != 7 or color[0] != "#" or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:]):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    opacity = _require_finite(style["opacity"])
    radius = _require_finite(style["radius"])
    weight = _require_finite(style["weight"])
    if not 0 <= opacity <= 1 or radius <= 0 or weight <= 0:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "raster_mode" in style and (
            layer["kind"] != "raster" or style["raster_mode"] not in {"imagery", "dem"}):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if "categorized" in style:
        # B07b native tiles carry only one explicitly requested attribute
        # and at most 12 whitelisted values; raster/table classification is
        # forbidden. Field presence is checked again when the GDB is reopened.
        if layer["kind"] in {"raster", "table"} or source["format"] not in {"geojson", "json", "gdb", "gpkg", "shp"}:
            raise ProjectStoreError("PROJECT_STYLE_SOURCE_UNSUPPORTED")
        group = _require_object(style["categorized"], _CATEGORY_KEYS)
        field = _require_text(group["field"], "PROJECT_STYLE_INVALID")
        if len(field) > 128 or field != field.strip():
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        fallback = group["fallback"]
        if not isinstance(fallback, str) or len(fallback) != 7 or fallback[0] != "#" or any(c not in "0123456789abcdefABCDEF" for c in fallback[1:]):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        items = group["items"]
        if not isinstance(items, list) or not 1 <= len(items) <= 12:
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        seen = set()
        for entry in items:
            item_style = _require_object(entry, _CLASS_KEYS)
            value = item_style["value"]
            color = item_style["color"]
            if not isinstance(value, str) or len(value) > 128 or any(ord(ch) < 32 for ch in value) or value in seen:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            if not isinstance(color, str) or len(color) != 7 or color[0] != "#" or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:]):
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            seen.add(value)
    if "advanced" in style:
        if "categorized" in style:
            raise ProjectStoreError("PROJECT_STYLE_CONFLICT")
        if layer["kind"] not in {"point", "line", "polygon"} or source["format"] not in {"geojson","json","gdb","gpkg","shp"}:
            raise ProjectStoreError("PROJECT_STYLE_SOURCE_UNSUPPORTED")
        advanced=style["advanced"]
        if not isinstance(advanced,dict):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        mode=advanced.get("mode")
        field=advanced.get("field")
        if not isinstance(field,str) or not 0<len(field)<=128 or field!=field.strip() or any(ord(c)<32 or ord(c)==127 for c in field):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        if mode in {"graduatedColor","graduatedSymbol"}:
            required={"mode","field","method","cuts","fallback",("colors" if mode=="graduatedColor" else "sizes")}
            if set(advanced)!=required or advanced["method"] not in {"equal","quantile","jenks","manual"}:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            if mode=="graduatedSymbol" and layer["kind"]=="polygon":
                raise ProjectStoreError("PROJECT_STYLE_SOURCE_UNSUPPORTED")
            cuts=advanced["cuts"]
            if not isinstance(cuts,list) or not 1<=len(cuts)<=6:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            vals=[_require_finite(c) for c in cuts]
            if any(abs(v)>1e15 or (i and v<=vals[i-1]) for i,v in enumerate(vals)):
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            rows=advanced["colors" if mode=="graduatedColor" else "sizes"]
            if not isinstance(rows,list) or len(rows)!=len(cuts)+1:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            if mode=="graduatedSymbol":
                if any(not .25<=_require_finite(v)<=30 for v in rows):
                    raise ProjectStoreError("PROJECT_STYLE_INVALID")
            else:
                if any(not _style_is_color(x) for x in rows):
                    raise ProjectStoreError("PROJECT_STYLE_INVALID")
        elif mode=="proportionalSymbol":
            if layer["kind"]!="point" or set(advanced)!={"mode","field","min","max","minSize","maxSize","fallback"}:
                raise ProjectStoreError("PROJECT_STYLE_SOURCE_UNSUPPORTED")
            low=_require_finite(advanced["min"]);high=_require_finite(advanced["max"])
            small=_require_finite(advanced["minSize"]);large=_require_finite(advanced["maxSize"])
            if not -1e15<=low<high<=1e15 or not 1<=small<large<=30:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
        elif mode=="rules":
            if set(advanced)!={"mode","field","numeric","rules","fallback"} or type(advanced["numeric"]) is not bool:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            rules=advanced["rules"]
            if not isinstance(rules,list) or not 1<=len(rules)<=12:
                raise ProjectStoreError("PROJECT_STYLE_INVALID")
            seen=set()
            for rule in rules:
                row=_require_object(rule,{"op","value","color"})
                op=row["op"];value=row["value"]
                if op not in {"==","!=","<","<=",">",">="} or (not advanced["numeric"] and op!="=="):
                    raise ProjectStoreError("PROJECT_STYLE_INVALID")
                if advanced["numeric"]:
                    value=_require_finite(value)
                    if abs(value)>1e15:raise ProjectStoreError("PROJECT_STYLE_INVALID")
                elif not isinstance(value,str) or len(value)>128 or any(ord(c)<32 for c in value):
                    raise ProjectStoreError("PROJECT_STYLE_INVALID")
                if not _style_is_color(row["color"]) or (op,value) in seen:
                    raise ProjectStoreError("PROJECT_STYLE_INVALID")
                seen.add((op,value))
        else:
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        if not _style_is_color(advanced["fallback"]):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
    if "decoration" in style:
        if layer["kind"] not in {"point","line","polygon"}:
            raise ProjectStoreError("PROJECT_STYLE_SOURCE_UNSUPPORTED")
        decor=_require_object(style["decoration"],
            {"marker","strokeColor","strokeWidth","dash","pattern"})
        if decor["marker"] not in {"circle","square","diamond","cross","triangle"} or (
            decor["dash"] not in {"solid","dash","dot","dashdot"}) or (
            decor["pattern"] not in {"solid","diagonal","crosshatch","dots"}):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        if not _style_is_color(decor["strokeColor"]) or not 0 <= _require_finite(decor["strokeWidth"]) <= 8:
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        if (layer["kind"]!="point" and decor["marker"]!="circle") or (
            layer["kind"]=="point" and (decor["dash"]!="solid" or decor["pattern"]!="solid")) or (
            layer["kind"]=="line" and decor["pattern"]!="solid"):
            raise ProjectStoreError("PROJECT_STYLE_INVALID")
        if ("advanced" in style or "categorized" in style) and (
            (layer["kind"]=="point" and decor["marker"]!="circle") or (
            layer["kind"]=="polygon" and decor["pattern"]!="solid")):
            raise ProjectStoreError("PROJECT_STYLE_CONFLICT")
    if "labeling" in style:
        if layer["kind"] not in {"point","line","polygon"}:
            raise ProjectStoreError("PROJECT_LABEL_SOURCE_UNSUPPORTED")
        raw_label=style["labeling"]
        required={"enabled","field","color","halo","size","haloWidth","minZoom","maxZoom",
                  "placement","font","priority","prefix","suffix","classes"}
        optional={"rotation","offsetX","offsetY","expression","fields"}
        if not isinstance(raw_label,dict) or not required.issubset(raw_label) or set(raw_label)-required-optional:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        label=raw_label
        for key,limit in (("rotation",180),("offsetX",64),("offsetY",64)):
            if key in label and abs(_require_finite(label[key]))>limit:
                raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if "fields" in label:
            fields=label["fields"]
            if (not isinstance(fields,list) or not 2<=len(fields)<=3 or
                not isinstance(label["field"],str) or fields[0]!=label["field"] or
                any(not isinstance(x,str) or not x or x!=x.strip() or
                    len(x.encode("utf-8"))>128 or '"' in x or "\\" in x or
                    any(ord(c)<32 or ord(c)==127 for c in x) for x in fields) or
                len(set(fields))!=len(fields)):
                raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if "expression" in label and not _label_expression_valid(label["expression"],label["field"],label.get("fields")):
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if "fields" in label and "expression" not in label:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if type(label["enabled"]) is not bool or not isinstance(label["field"],str) or len(label["field"])>128:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if label["enabled"] and not label["field"]:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if label["field"] and (label["field"]!=label["field"].strip() or any(ord(c)<32 for c in label["field"])):
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if not _style_is_color(label["color"]) or not _style_is_color(label["halo"]):
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if not 9<=_require_finite(label["size"])<=28 or not 0<=_require_finite(label["haloWidth"])<=5:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if not 0<=_require_finite(label["minZoom"])<=_require_finite(label["maxZoom"])<=22:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if label["placement"] not in {"auto","point","line","polygon"} or label["font"] not in {"sans","serif","mono"}:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        if type(label["priority"]) is not int or not 0<=label["priority"]<=10:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        for part in ("prefix","suffix"):
            if not isinstance(label[part],str) or len(label[part])>32 or any(ord(c)<32 for c in label[part]):
                raise ProjectStoreError("PROJECT_LABEL_INVALID")
        classes=label["classes"]
        if not isinstance(classes,list) or len(classes)>8:
            raise ProjectStoreError("PROJECT_LABEL_INVALID")
        seen=set()
        for row in classes:
            entry=_require_object(row,{"value","color"})
            value=entry["value"]
            if not isinstance(value,str) or len(value)>128 or any(ord(c)<32 for c in value) or value in seen or not _style_is_color(entry["color"]):
                raise ProjectStoreError("PROJECT_LABEL_INVALID")
            seen.add(value)
    # A project is a record of data sources, not a CRS authority.
    # Unknown CRS is valid metadata; never invent WGS84 to pass validation.
    if layer["source_crs"] is not None:
        source_crs = _require_object(layer["source_crs"], _SOURCE_CRS_KEYS)
        authority = source_crs["authority"]
        if not isinstance(authority, str) or not authority.strip() or any(ord(ch) < 32 for ch in authority):
            raise ProjectStoreError("PROJECT_CRS_UNKNOWN")
        if type(source_crs["code"]) is not int or source_crs["code"] <= 0:
            raise ProjectStoreError("PROJECT_CRS_UNKNOWN")
        _require_text(source_crs["wkt_name"], "PROJECT_CRS_UNKNOWN")
    return layer_id


def _label_expression_valid(expr,field,fields=None):
    """Bounded display expressions only. No code, SQL, regex or dynamic fields."""
    if not isinstance(expr,str) or len(expr)>200 or any(ord(c)<32 or ord(c)==127 for c in expr):
        return False
    if fields is not None:
        if not isinstance(fields,list) or not 2<=len(fields)<=3 or not expr:
            return False
        fn=re.fullmatch(r"\s*(concat|coalesce)\s*\(([\s\S]*)\)\s*",expr,re.I)
        if fn is None:return False
        source=fn.group(2)
        token=re.compile(r"""\s*("(?:[^"\\\x00-\x1f\x7f]+)"|'(?:[^']|'')*')\s*(,|$)""")
        pos=0;parts=[];used=set()
        while pos<len(source):
            m=token.match(source,pos)
            if m is None:return False
            atom=m.group(1)
            if atom.startswith('"'):
                name=atom[1:-1]
                if name not in fields:return False
                used.add(name)
            else:
                if len(atom[1:-1].replace("''","'"))>32:return False
            parts.append(atom)
            pos=m.end()
            if m.group(2)=="," and pos>=len(source):return False
            if m.group(2)=="" and pos<len(source):return False
        return (2<=len(parts)<=(6 if fn.group(1).lower()=="concat" else 3)
                and len(used)>=2 and len(used)==len(fields))
    if not expr:
        return True
    if not isinstance(field,str) or not field or '"' in field or "\\" in field:
        return False
    ref=re.escape('"'+field+'"')
    literal=r"'(?:[^']|'')*'"
    patterns=[
        rf"{ref}",
        rf"(?:upper|lower|trim)\s*\(\s*{ref}\s*\)",
        rf"substr\s*\(\s*{ref}\s*,\s*(\d{{1,3}})\s*,\s*(\d{{1,3}})\s*\)",
        rf"coalesce\s*\(\s*{ref}\s*,\s*({literal})\s*\)",
        rf"concat\s*\(\s*({literal})\s*,\s*{ref}\s*,\s*({literal})\s*\)",
        rf"replace\s*\(\s*{ref}\s*,\s*({literal})\s*,\s*({literal})\s*\)",
    ]
    for index,pattern in enumerate(patterns):
        match=re.fullmatch(r"\s*"+pattern+r"\s*",expr,re.IGNORECASE)
        if match is None:
            continue
        if index==2:
            return 1<=int(match.group(1))<=96 and 1<=int(match.group(2))<=96
        if index>=3:
            constants=[x[1:-1].replace("''","'") for x in match.groups()]
            return all(len(c)<=32 for c in constants) and (index!=5 or bool(constants[0]))
        return True
    return False

def _style_is_color(value):
    return (isinstance(value,str) and len(value)==7 and value[0]=="#" and
            all(ch in "0123456789abcdefABCDEF" for ch in value[1:]))


def _validate_source_path(path_value, mode, project_path):
    if not isinstance(path_value, str) or path_value.strip() == "":
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    if "\x00" in path_value or any(ord(ch) < 32 for ch in path_value):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    slash = path_value.replace("/", "\\")
    if slash.startswith("\\\\") or path_value.startswith("//"):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    relative = Path(path_value)
    if mode == "portable":
        if relative.is_absolute():
            _validate_source_path(path_value, "absolute", project_path)
            return
        if project_path is None or relative.drive or ":" in path_value or path_value.startswith(("/", "\\")):
            raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")
        resolved = (Path(project_path).parent / Path(path_value.replace("\\", "/"))).resolve(strict=False)
        _reject_reparse_chain(Path(project_path).parent / Path(path_value.replace("\\", "/")))
        _validate_source_path(str(resolved), "absolute", project_path)
        return
    if any(part in {"", ".", ".."} for part in relative.parts):
        raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")
    if mode == "absolute":
        if not relative.is_absolute() or not relative.drive or relative.drive.startswith("\\\\"):
            raise ProjectStoreError("PROJECT_PATH_UNSAFE")
        return
    if project_path is None:
        raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")
    if relative.is_absolute() or relative.drive or "\\" in path_value or path_value.startswith("/"):
        raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")
    parent = Path(project_path).parent.resolve(strict=False)
    current = parent
    for part in relative.parts:
        current = current / part
        if os.path.lexists(current) and (_is_reparse(current) or Path(current).is_symlink()):
            raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")
    resolved_parent = parent.resolve(strict=False)
    resolved = (parent / relative).resolve(strict=False)
    if not _strictly_inside(resolved, resolved_parent):
        raise ProjectStoreError("PROJECT_RELATIVE_PACKAGE_INVALID")


def resolved_project(document, project_path):
    """Runtime snapshot: resolve every reference against this opened project."""
    validate_project(document, project_path=project_path)
    result = copy.deepcopy(document)
    mode = document["path_policy"]["file_reference_mode"]
    if mode in {"relative", "portable"}:
        for item in result["documents"]:
            for layer in item["layers"]:
                raw = layer["source"]["path"]
                if not Path(raw).is_absolute():
                    layer["source"]["path"] = str(
                        (Path(project_path).parent / Path(raw.replace("\\", "/"))).resolve(strict=False))
    result["path_policy"]["file_reference_mode"] = "absolute"
    validate_project(result, project_path=project_path)
    return result


def portable_project(document, project_path):
    """Disk snapshot: same-drive references relative to destination; others absolute."""
    absolute = resolved_project(document, project_path)
    result = copy.deepcopy(absolute)
    parent = Path(project_path).parent.resolve(strict=False)
    for item in result["documents"]:
        for layer in item["layers"]:
            source = layer["source"]
            try:
                source["path"] = Path(os.path.relpath(source["path"], parent)).as_posix()
            except ValueError:
                # Windows cannot express a relative path across drive letters.
                pass
    result["path_policy"]["file_reference_mode"] = "portable"
    validate_project(result, project_path=project_path)
    return result


def _require_project_directory(path):
    """Explicit project destination, independent of the default GIS workspace."""
    if not isinstance(path, (str, Path)):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    raw = str(path)
    if not raw.strip() or "\x00" in raw or raw.replace("/", "\\").startswith("\\\\"):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    directory = Path(raw)
    if not directory.is_absolute() or any(x in {".", ".."} for x in directory.parts):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    for part in directory.parts[1:]:
        _reject_unsafe_component(part)
        if part.lower().endswith((".gdb", ".mdb")):
            raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    _reject_reparse_chain(directory)
    if not directory.is_dir():
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    return directory


def _require_project_path(path, workspace_root=None):
    # Compatibility argument only: workspace is a default location, not a boundary.
    del workspace_root
    if not isinstance(path, (str, Path)):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    raw = str(path)
    if not raw.strip() or "\x00" in raw or raw.replace("/", "\\").startswith("\\\\"):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    target = Path(raw)
    if not target.is_absolute() or any(x in {".", ".."} for x in target.parts):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    if not 1 <= len(target.name) <= 100 or not target.name.lower().endswith((PROJECT_SUFFIX, LEGACY_SUFFIX)):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    _reject_unsafe_component(target.name)
    _require_project_directory(target.parent)
    _reject_reparse_chain(target)
    return target

def _reject_unsafe_component(part):
    if part in {".", ".."} or part.startswith(".") or part.endswith(".") or part.endswith(" "):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    if any(ord(ch) < 32 or ch in '<>:"/\\|?*' for ch in part):
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")
    token = part.split(".", 1)[0].upper()
    if token in _RESERVED or part.upper() in _RESERVED:
        raise ProjectStoreError("PROJECT_PATH_UNSAFE")


def _reject_reparse_chain(path):
    current = Path(path)
    while True:
        if os.path.lexists(current) and (_is_reparse(current) or current.is_symlink()):
            raise ProjectStoreError("PROJECT_PATH_UNSAFE")
        parent = current.parent
        if parent == current:
            break
        current = parent


def _is_reparse(path):
    try:
        info = os.lstat(path)
    except OSError:
        return False
    if stat.S_ISLNK(info.st_mode):
        return True
    return bool(int(getattr(info, "st_file_attributes", 0) or 0) & REPARSE_POINT)


def _is_regular_file(path):
    try:
        info = os.lstat(path)
    except OSError:
        return False
    if _is_reparse(path):
        return False
    return stat.S_ISREG(info.st_mode)


def _strictly_inside(child, parent):
    child_norm = os.path.normcase(os.path.abspath(os.fspath(child)))
    parent_norm = os.path.normcase(os.path.abspath(os.fspath(parent)))
    prefix = parent_norm if parent_norm.endswith(os.sep) else parent_norm + os.sep
    return child_norm.startswith(prefix)


def _dump(document):
    text = json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
    if not text.endswith("\n"):
        text += "\n"
    data = text.encode("utf-8")
    if data.startswith(b"\xef\xbb\xbf") or len(data) > MAX_BYTES:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return data


def _loads(raw):
    if raw.startswith(b"\xef\xbb\xbf") or len(raw) > MAX_BYTES:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as ex:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID") from ex
    try:
        return json.loads(text, object_pairs_hook=_reject_duplicate_keys)
    except json.JSONDecodeError:
        raise


def _reject_duplicate_keys(pairs):
    document = {}
    for key, value in pairs:
        if key in document:
            raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
        document[key] = value
    return document


def _read_bounded(path, extra=0):
    try:
        size = os.lstat(path).st_size
    except OSError as ex:
        raise OSError("PROJECT_PATH_UNSAFE") from ex
    if size > MAX_BYTES + extra:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    with open(path, "rb") as handle:
        return handle.read(MAX_BYTES + extra + 1)


def _verify_payload(path, payload, project_path, snapshot, *, secret=None):
    info = os.lstat(path)
    if _is_reparse(path) or not stat.S_ISREG(info.st_mode) or info.st_size != len(payload):
        raise ProjectStoreError("PROJECT_SAVE_VALIDATION_FAILED")
    disk = Path(path).read_bytes()
    if disk != payload:
        raise ProjectStoreError("PROJECT_SAVE_VALIDATION_FAILED")
    is_zgis = str(project_path).lower().endswith(PROJECT_SUFFIX)
    is_encrypted = disk.startswith(project_crypto.MAGIC)
    plain = project_crypto.verify(disk, secret) if is_encrypted else disk
    parsed, _package = (project_package.unpack(plain) if is_zgis else (_loads(plain), None))
    validate_project(parsed, project_path=project_path)
    if parsed != snapshot:
        raise ProjectStoreError("PROJECT_SAVE_VALIDATION_FAILED")


def _create_exclusive(path, payload):
    flags = os.O_CREAT | os.O_EXCL | os.O_RDWR | _BINARY
    fd = os.open(os.fspath(path), flags, 0o600)
    try:
        view = memoryview(payload)
        while view:
            written = os.write(fd, view)
            if written <= 0:
                raise OSError("PROJECT_TEMP_WRITE_FAILED")
            view = view[written:]
        os.fsync(fd)
    except Exception:
        os.close(fd)
        _unlink_quiet(path)
        raise
    os.close(fd)
    _fsync_directory(Path(path).parent)


def _fsync_directory(directory):
    flags = os.O_RDONLY | _BINARY
    try:
        fd = os.open(os.fspath(directory), flags)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        return
    finally:
        os.close(fd)


def _rollback(target, backup_path, backup_created, existed):
    try:
        if backup_created and backup_path.exists():
            os.replace(backup_path, target)
            return
        if not existed and target.exists():
            target.unlink()
    except OSError as ex:
        raise OSError(
            f"PROJECT_SAVE_ROLLED_BACK failed_manual_required target={target} backup={backup_path}"
        ) from ex


def _unlink_quiet(path):
    try:
        os.unlink(path)
    except OSError:
        return


def _require_object(value, keys):
    if not isinstance(value, dict):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    if set(value) != keys:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return value


def _require_text(value, code):
    if not isinstance(value, str) or value.strip() == "" or any(ord(ch) < 32 for ch in value):
        raise ProjectStoreError(code)
    return value


def _require_uuid(value):
    if not isinstance(value, str):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    try:
        parsed = uuid.UUID(value)
    except ValueError as ex:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID") from ex
    if value != str(parsed):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")


def _require_timestamp(value):
    if not isinstance(value, str):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    try:
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError as ex:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID") from ex


def _require_finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError("PROJECT_SCHEMA_INVALID")
    if isinstance(value, float) and value != value:
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    if isinstance(value, float) and (value == float("inf") or value == float("-inf")):
        raise ProjectStoreError("PROJECT_SCHEMA_INVALID")
    return value


__all__ = ["load_project", "save_project", "validate_project"]
