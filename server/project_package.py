"""ZEROGIS authenticated ZIP payload inside the encrypted .zgis envelope.

This is a MapLibre-native project container, NOT QGIS project.qgz.
Native QGZ export requires a real QGIS writer and is not claimed here.
"""
from __future__ import annotations

import hashlib
import io
import json
import zipfile

MANIFEST = "manifest.json"
MAP_STATE = "map-state.json"
RESOURCES = "resources.json"
ENTRIES = frozenset((MANIFEST, MAP_STATE, RESOURCES))
FORMAT = "zerogis.project-container"
VERSION = 2
MAX_PACKAGE = 2 * 1024 * 1024
MAX_UNCOMPRESSED = 5 * 1024 * 1024
MAX_MANIFEST = 256 * 1024
MAX_ENTRY = 2 * 1024 * 1024


class PackageError(ValueError):
    def __init__(self, code="PROJECT_PACKAGE_INVALID"):
        super().__init__(code)


def _json_bytes(value):
    try:
        return (json.dumps(value, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
    except (ValueError, TypeError) as exc:
        raise PackageError() from exc


def _parse_json(raw):
    def reject_duplicates(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise PackageError()
            value[key] = item
        return value
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=reject_duplicates,
                          parse_constant=lambda _v: (_ for _ in ()).throw(PackageError()))
    except (UnicodeError, json.JSONDecodeError, TypeError) as exc:
        raise PackageError() from exc


def resource_index(project):
    rows = []
    for doc in project["documents"]:
        for layer in doc["layers"]:
            rows.append({
                "document_id": doc["id"],
                "layer_id": layer["id"],
                "layer_name": layer["name"],
                "kind": layer["kind"],
                "source": layer["source"],
                "source_crs": layer["source_crs"],
                "transfer_status": "external_reference_only"
            })
    return {"schema": "zerogis.resource-index", "version": 1,
            "bundled_source_files": 0, "resources": rows}


def build(project):
    """Return a bounded, independently checkable 3-entry ZIP payload."""
    if not isinstance(project, dict):
        raise PackageError()
    project_raw = _json_bytes(project)
    resources = resource_index(project)
    sources_raw = _json_bytes(resources)
    parts = {MAP_STATE: project_raw, RESOURCES: sources_raw}
    manifest = {
        "format": FORMAT, "version": VERSION, "engine": "MapLibre GL JS",
        "project_id": project["project_id"], "name": project["name"],
        "saved_at": project["saved_at"],
        "map_document_count": len(project["documents"]),
        "layer_count": sum(len(d["layers"]) for d in project["documents"]),
        "resource_count": len(resources["resources"]),
        "native_qgis_project": False,
        "map_engine_state_entry": MAP_STATE,
        "entries": {
            name: {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
            for name, data in parts.items()
        },
    }
    parts[MANIFEST] = _json_bytes(manifest)
    stream = io.BytesIO()
    try:
        with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED,
                             compresslevel=6, allowZip64=False) as archive:
            for name in (MANIFEST, MAP_STATE, RESOURCES):
                archive.writestr(name, parts[name])
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        raise PackageError() from exc
    payload = stream.getvalue()
    if len(payload) > MAX_PACKAGE:
        raise PackageError()
    # Verify the package internally before it is passed to the AEAD layer.
    decoded, _summary = unpack(payload)
    if decoded != project:
        raise PackageError()
    return payload


def unpack(payload):
    """Return (project dict, verified package description), v1 JSON supported."""
    if not isinstance(payload, bytes) or len(payload) > MAX_PACKAGE:
        raise PackageError()
    if not payload.startswith(b"PK\x03\x04"):
        doc = _parse_json(payload)
        if not isinstance(doc, dict):
            raise PackageError()
        return doc, {
            "format": "legacy-encrypted-json", "version": 1,
            "entries": [{"name": "project.json", "bytes": len(payload), "verified": True}],
            "layer_count": sum(len(d.get("layers", [])) for d in doc.get("documents", []) if isinstance(d, dict)),
            "resource_count": None, "native_qgis_project": False,
        }
    try:
        with zipfile.ZipFile(io.BytesIO(payload), "r") as archive:
            infos = archive.infolist()
            if len(infos) != 3 or {info.filename for info in infos} != ENTRIES:
                raise PackageError()
            if any(info.is_dir() or info.flag_bits & 1 or info.file_size > MAX_ENTRY or
                   info.compress_size == 0 and info.file_size != 0 or
                   info.file_size / max(1, info.compress_size) > 500 or
                   info.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
                   for info in infos):
                raise PackageError()
            if sum(info.file_size for info in infos) > MAX_UNCOMPRESSED:
                raise PackageError()
            if next(info.file_size for info in infos if info.filename == MANIFEST) > MAX_MANIFEST:
                raise PackageError()
            raw = {name: archive.read(name) for name in ENTRIES}
    except (ValueError, RuntimeError, OSError, zipfile.BadZipFile,
            EOFError, NotImplementedError) as exc:
        raise PackageError() from exc
    manifest = _parse_json(raw[MANIFEST])
    resource = _parse_json(raw[RESOURCES])
    doc = _parse_json(raw[MAP_STATE])
    if (not isinstance(doc, dict) or not isinstance(manifest, dict) or
        not isinstance(resource, dict) or manifest.get("format") != FORMAT or
        manifest.get("version") != VERSION or manifest.get("native_qgis_project") is not False or
        not isinstance(manifest.get("entries"), dict) or
        set(manifest["entries"]) != {MAP_STATE, RESOURCES} or
        resource.get("schema") != "zerogis.resource-index" or
        not isinstance(resource.get("resources"), list)):
        raise PackageError()
    for key in (MAP_STATE, RESOURCES):
        expected = manifest["entries"].get(key)
        if (not isinstance(expected, dict) or set(expected) != {"sha256", "bytes"} or
            expected["sha256"] != hashlib.sha256(raw[key]).hexdigest() or
            expected["bytes"] != len(raw[key])):
            raise PackageError()
    try:
        actual = resource_index(doc)
        doc_count = len(doc["documents"])
        layer_count = sum(len(x["layers"]) for x in doc["documents"])
    except (KeyError, TypeError, ValueError) as exc:
        raise PackageError() from exc
    if (resource != actual or manifest.get("project_id") != doc.get("project_id") or
        manifest.get("name") != doc.get("name") or
        manifest.get("saved_at") != doc.get("saved_at") or
        manifest.get("map_document_count") != doc_count or
        manifest.get("layer_count") != layer_count or
        manifest.get("resource_count") != len(resource["resources"])):
        raise PackageError()
    return doc, {
        "format": FORMAT, "version": VERSION,
        "name": doc["name"], "saved_at": doc["saved_at"],
        "map_document_count": manifest["map_document_count"],
        "layer_count": manifest["layer_count"],
        "resource_count": manifest["resource_count"],
        "bundled_source_files": 0,
        "native_qgis_project": False,
        "entries": [
            {"name": name, "bytes": len(raw[name]), "verified": True}
            for name in (MANIFEST, MAP_STATE, RESOURCES)
        ],
    }
