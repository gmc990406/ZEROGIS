"""Attribute-table operations: cross-page search, join lookup, relate matching,
bounded print preview, and atomic CSV/XLSX/HTML export.

Reads strictly use GeoWorkspace's isolated GDAL 3.12 runtime and EditCore
snapshots. Original GIS files are never mutated here. Exports are written only
inside ``local_files.WORKSPACE`` using temp-file staging and atomic replace.
"""
from __future__ import annotations

from collections import Counter, OrderedDict, defaultdict
from contextlib import contextmanager
import array
import csv
import ctypes
from datetime import datetime, timezone
import html
import json
import math
import os
from pathlib import Path
import re
import secrets
import statistics
import threading

import numpy as np

import data_catalog
import data_transfer
from gdal_runtime import BACKGROUND, GDAL_WORK, GdalCancelled
import gdal_bridge
import gdal_stream
import layer_sources
import local_files
import spatial_selection

MAX_FIND_MATCHES = 2000
MAX_PREVIEW_ROWS = 2000
MAX_JOIN_KEYS = 20000
MAX_EXPORT_HTML_ROWS = 50000
MAX_EXPORT_XLSX_ROWS = 1048575
_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = re.compile(r'^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)', re.IGNORECASE)
_FID_RE = re.compile(r"^(?:0|[1-9][0-9]{0,18})$")
_TEMP_FID_RE = re.compile(r"^temp:[0-9a-f]{32}$")

_OGR_ATTR_LOCK = threading.Lock()
_OGR_ATTR_BOUND = False

_DOWNLOAD_LOCK = threading.Lock()
_DOWNLOADS: OrderedDict[str, dict] = OrderedDict()

_SORT_LOCK = threading.Lock()
_SORT_CACHE: OrderedDict[tuple, tuple] = OrderedDict()
_MAX_SORT_CACHE = 8
_STATS_LOCK = threading.Lock()
_STATS_CACHE: OrderedDict[tuple, dict] = OrderedDict()
_MAX_STATS_CACHE = 4
_SUMMARY_LOCK = threading.Lock()
_SUMMARY_CACHE: OrderedDict[tuple, dict] = OrderedDict()
_MAX_SUMMARY_CACHE = 6


def _bind_ogr_attr():
    """Bind read-only OGR attribute & geometry inspection symbols onto spatial_selection's GDAL handle."""
    global _OGR_ATTR_BOUND
    lib = spatial_selection._get_gdal()
    if lib is None:
        return None
    if _OGR_ATTR_BOUND:
        return lib
    with _OGR_ATTR_LOCK:
        if _OGR_ATTR_BOUND:
            return lib
        c_void_p = ctypes.c_void_p
        c_char_p = ctypes.c_char_p
        c_int = ctypes.c_int
        c_longlong = ctypes.c_longlong
        c_double = ctypes.c_double
        lib.GDALDatasetGetLayer.argtypes = [c_void_p, c_int]
        lib.GDALDatasetGetLayer.restype = c_void_p
        lib.OGR_L_SetIgnoredFields.argtypes = [c_void_p, ctypes.POINTER(c_char_p)]
        lib.OGR_L_SetIgnoredFields.restype = c_int
        lib.OGR_L_GetSpatialRef.argtypes = [c_void_p]
        lib.OGR_L_GetSpatialRef.restype = c_void_p
        lib.OGR_L_GetLayerDefn.argtypes = [c_void_p]
        lib.OGR_L_GetLayerDefn.restype = c_void_p
        lib.OGR_L_SetAttributeFilter.argtypes = [c_void_p, c_char_p]
        lib.OGR_L_SetAttributeFilter.restype = c_int
        lib.OGR_FD_GetFieldCount.argtypes = [c_void_p]
        lib.OGR_FD_GetFieldCount.restype = c_int
        lib.OGR_FD_GetFieldDefn.argtypes = [c_void_p, c_int]
        lib.OGR_FD_GetFieldDefn.restype = c_void_p
        lib.OGR_Fld_GetNameRef.argtypes = [c_void_p]
        lib.OGR_Fld_GetNameRef.restype = c_char_p
        lib.OGR_Fld_GetType.argtypes = [c_void_p]
        lib.OGR_Fld_GetType.restype = c_int
        lib.OGR_Fld_GetSubType.argtypes = [c_void_p]
        lib.OGR_Fld_GetSubType.restype = c_int
        lib.OGR_F_IsFieldSetAndNotNull.argtypes = [c_void_p, c_int]
        lib.OGR_F_IsFieldSetAndNotNull.restype = c_int
        lib.OGR_F_GetGeometryRef.argtypes = [c_void_p]
        lib.OGR_F_GetGeometryRef.restype = c_void_p
        lib.OGR_F_GetFieldAsInteger.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsInteger.restype = c_int
        lib.OGR_F_GetFieldAsInteger64.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsInteger64.restype = c_longlong
        lib.OGR_F_GetFieldAsDouble.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsDouble.restype = c_double
        lib.OGR_F_GetFieldAsString.argtypes = [c_void_p, c_int]
        lib.OGR_F_GetFieldAsString.restype = c_char_p
        lib.OGR_G_Area.argtypes = [c_void_p]
        lib.OGR_G_Area.restype = c_double
        lib.OGR_G_Length.argtypes = [c_void_p]
        lib.OGR_G_Length.restype = c_double
        lib.OGR_G_GeodesicArea.argtypes = [c_void_p]
        lib.OGR_G_GeodesicArea.restype = c_double
        lib.OGR_G_GeodesicLength.argtypes = [c_void_p]
        lib.OGR_G_GeodesicLength.restype = c_double
        lib.OGR_G_AssignSpatialReference.argtypes = [c_void_p, c_void_p]
        lib.OGR_G_AssignSpatialReference.restype = None
        lib.OGR_G_Boundary.argtypes = [c_void_p]
        lib.OGR_G_Boundary.restype = c_void_p
        lib.OGR_G_GetDimension.argtypes = [c_void_p]
        lib.OGR_G_GetDimension.restype = c_int
        lib.OGR_G_IsEmpty.argtypes = [c_void_p]
        lib.OGR_G_IsEmpty.restype = c_int
        lib.OSRIsGeographic.argtypes = [c_void_p]
        lib.OSRIsGeographic.restype = c_int
        lib.CPLPushErrorHandler.argtypes = [c_void_p]
        lib.CPLPushErrorHandler.restype = c_void_p
        lib.CPLPopErrorHandler.argtypes = []
        lib.CPLPopErrorHandler.restype = None
        lib.CPLQuietErrorHandler.restype = None
        lib.OGR_G_CreateGeometry.argtypes = [c_int]
        lib.OGR_G_CreateGeometry.restype = c_void_p
        lib.OGR_G_Centroid.argtypes = [c_void_p, c_void_p]
        lib.OGR_G_Centroid.restype = c_int
        lib.OGR_G_GetX.argtypes = [c_void_p]
        lib.OGR_G_GetX.restype = c_double
        lib.OGR_G_GetY.argtypes = [c_void_p]
        lib.OGR_G_GetY.restype = c_double
        lib.OGR_G_GetSpatialReference.argtypes = [c_void_p]
        lib.OGR_G_GetSpatialReference.restype = c_void_p
        _OGR_ATTR_BOUND = True
        return lib


@contextmanager
def _quiet_ogr(gdal):
    """Keep FileGDB driver noise off the console; the last error flag still works."""
    gdal.CPLPushErrorHandler(gdal.CPLQuietErrorHandler)
    try:
        yield
    finally:
        gdal.CPLPopErrorHandler()


def text_matches(source: str, needle: str, match_mode: str = "contains", match_case: bool = False) -> bool:
    """Match *source* against *needle* using ztgeo_desktop find/replace semantics."""
    if not match_case:
        source = source.casefold()
        needle = needle.casefold()
    if match_mode == "whole":
        return source == needle
    if match_mode == "starts_with":
        return source.startswith(needle)
    if match_mode == "ends_with":
        return source.endswith(needle)
    return needle in source


def replace_text(
    source: str,
    needle: str,
    replacement: str,
    match_mode: str = "contains",
    match_case: bool = False,
) -> str:
    """Perform cell text replacement cleanly without regex backreference expansion."""
    if match_mode not in ("contains", "whole", "starts_with", "ends_with"):
        raise ValueError("不支持的文本匹配模式")
    if not text_matches(source, needle, match_mode, match_case):
        return source
    if match_mode == "whole":
        return replacement
    if match_mode == "starts_with":
        return replacement + source[len(needle):]
    if match_mode == "ends_with":
        return source[:max(0, len(source) - len(needle))] + replacement
    if match_case:
        return source.replace(needle, replacement)
    pattern = re.compile(re.escape(needle), re.IGNORECASE)
    return pattern.sub(lambda _match: replacement, source)


def normalize_join_key(value) -> str | None:
    """Canonicalize join/relate scalar key values across string/numeric types; NULL never joins."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return str(int(value)) if value.is_integer() else format(value, ".15g")
    text = str(value).strip()
    if not text:
        return None
    return text


def format_cell_text(value) -> str:
    """Render an attribute property value as display/search string consistently with JS UI."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and not math.isfinite(value):
        return ""
    return str(value)


def _check_cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise GdalCancelled()


def _valid_fids_list(raw):
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise ValueError("记录标识列表格式无效")
    out = []
    seen = set()
    for item in raw:
        key = str(item)
        if not (_FID_RE.fullmatch(key) and int(key) < 2**63 or _TEMP_FID_RE.fullmatch(key)):
            raise ValueError("记录标识无效")
        if key not in seen:
            seen.add(key)
            out.append(key)
    return out


def _resolve_target(owner, principal, payload, *, allow_inline=True):
    """Resolve remote source, active edit session, or inline local features safely."""
    from edit_sessions import EDITOR, require

    if not isinstance(payload, dict):
        raise ValueError("数据源描述格式无效")
    if payload.get("sessionId") or payload.get("path"):
        session, source = EDITOR._selection_source(owner, principal, payload)
        layer_name = source.get("layer") or ""
        if source.get("path") and not layer_name:
            info = data_catalog.describe(source["path"])
            layers = info.get("layers") or []
            if len(layers) == 1:
                layer_name = layers[0]["name"]
        return {
            "mode": "session" if session else "ogr",
            "session": session,
            "revision": payload.get("revision") if session else None,
            "path": source.get("path") or (session["path"] if session else ""),
            "layer": layer_name or (session["layer"] if session else ""),
            "features": None,
        }
    if allow_inline:
        features = payload.get("features")
        if isinstance(features, list):
            return {
                "mode": "inline",
                "session": None,
                "revision": None,
                "path": "",
                "layer": str(payload.get("layer") or ""),
                "features": features,
            }
    raise ValueError("请提供有效的数据源、编辑会话或本地要素列表")


def _load_edit_deltas(session, expected_revision, cancel=None, *, geometry_changes=None):
    """Load modified, deleted and added feature overlays from EditCore snapshots."""
    from edit_sessions import EDITOR, require

    modified: dict[str, dict] = {}
    deleted: set[str] = set()
    added: list[tuple[str, dict]] = []
    offset = 0
    latest_rev = expected_revision
    while True:
        _check_cancel(cancel)
        snap = EDITOR._native(session, "snapshot", offset=offset, limit=500, selection_cancel=cancel)
        latest_rev = snap.get("session", {}).get("revision", latest_rev)
        if expected_revision is not None and latest_rev != expected_revision:
            require(False, "REVISION_MISMATCH", "查询期间编辑版本已变化，请重试", 409)
        for ch in snap.get("changes") or ():
            fid = str(ch.get("fid") or "")
            kind = ch.get("kind")
            if kind == "deleted":
                deleted.add(fid)
            elif kind == "added":
                added.append((fid, dict((ch.get("row") or {}).get("properties") or {})))
            elif kind == "modified":
                modified[fid] = dict((ch.get("row") or {}).get("properties") or {})
            if geometry_changes is not None and (kind == "added" or kind == "modified" and ch.get("geometryChanged")):
                geometry_changes.add(fid)
        if not snap.get("hasMore"):
            break
        offset += len(snap.get("changes") or ())
        if not snap.get("changes"):
            break
    return modified, deleted, added, latest_rev


def _read_feature_props(gdal, feat, col_specs):
    props = {}
    for idx, name, ftype, subtype in col_specs:
        if not gdal.OGR_F_IsFieldSetAndNotNull(feat, idx):
            props[name] = None
        elif ftype == 0:
            val = int(gdal.OGR_F_GetFieldAsInteger(feat, idx))
            props[name] = bool(val) if subtype == 1 else val
        elif ftype == 12:
            props[name] = int(gdal.OGR_F_GetFieldAsInteger64(feat, idx))
        elif ftype == 2:
            raw = gdal.OGR_F_GetFieldAsString(feat, idx)
            # Match EditCore/GeoJSON float clarity while preserving precision
            dbl = float(gdal.OGR_F_GetFieldAsDouble(feat, idx))
            if raw is not None:
                text = raw.decode("utf-8", errors="replace").strip()
                props[name] = dbl if math.isfinite(dbl) and text == format(dbl, "g") else (dbl if math.isfinite(dbl) else text)
            else:
                props[name] = dbl if math.isfinite(dbl) else None
        else:
            raw = gdal.OGR_F_GetFieldAsString(feat, idx)
            props[name] = raw.decode("utf-8", errors="replace") if raw is not None else ""
    return props


def _iter_ogr_rows(
    path: str,
    layer_name: str,
    *,
    fields: list[str] | None = None,
    selected_fids: list[str] | None = None,
    deltas=None,
    cancel=None,
    strict_eof=False,
):
    """Stream (fid_str, properties) using GDAL C-API with OGR_GEOMETRY ignored."""
    modified, deleted, added, _ = deltas or ({}, set(), [], None)
    gdal = _bind_ogr_attr()
    if gdal is None:
        yield from _iter_ogr_cli_fallback(
            path, layer_name, fields=fields, selected_fids=selected_fids, deltas=deltas, cancel=cancel
        )
        return

    ds = gdal.GDALOpenEx(str(path).encode("utf-8"), 0x04, None, None, None)
    if not ds:
        raise ValueError(f"无法打开数据源：{Path(path).name}")
    try:
        with _quiet_ogr(gdal):
            yield from _iter_ogr_rows_open(
                gdal, ds, layer_name,
                fields=fields, selected_fids=selected_fids, deltas=(modified, deleted, added, None),
                cancel=cancel, strict_eof=strict_eof,
            )
    finally:
        gdal.GDALClose(ds)


def _iter_ogr_rows_open(
    gdal, ds, layer_name, *, fields, selected_fids, deltas, cancel, strict_eof,
):
    modified, deleted, added, _ = deltas
    try:
        lyr = (
            gdal.GDALDatasetGetLayerByName(ds, layer_name.encode("utf-8"))
            if layer_name
            else gdal.GDALDatasetGetLayer(ds, 0)
        )
        if not lyr:
            raise ValueError(f"数据源中未找到图层：{layer_name or '(默认)'}")
        defn = gdal.OGR_L_GetLayerDefn(lyr)
        fcount = gdal.OGR_FD_GetFieldCount(defn)
        wanted = set(fields) if fields is not None else None
        col_specs = []
        ignored_list = [b"OGR_GEOMETRY", b"OGR_STYLE"]
        for i in range(fcount):
            fdef = gdal.OGR_FD_GetFieldDefn(defn, i)
            raw_name = gdal.OGR_Fld_GetNameRef(fdef)
            fname = raw_name.decode("utf-8", errors="replace") if raw_name else f"field_{i}"
            if wanted is not None and fname not in wanted:
                ignored_list.append(fname.encode("utf-8"))
                continue
            col_specs.append((i, fname, gdal.OGR_Fld_GetType(fdef), gdal.OGR_Fld_GetSubType(fdef)))

        c_arr = (ctypes.c_char_p * (len(ignored_list) + 1))(*ignored_list, None)
        gdal.OGR_L_SetIgnoredFields(lyr, c_arr)
        gdal.OGR_L_SetAttributeFilter(lyr, None)
        gdal.OGR_L_ResetReading(lyr)

        def filter_props(props):
            if wanted is None:
                return props
            return {k: props.get(k) for k in fields if k in props or k in wanted}

        if selected_fids is not None:
            added_map = dict(added)
            if len(selected_fids) <= 2000:
                for fid_str in selected_fids:
                    _check_cancel(cancel)
                    if fid_str in deleted:
                        continue
                    if fid_str in added_map:
                        yield fid_str, filter_props(added_map[fid_str])
                        continue
                    if fid_str in modified:
                        yield fid_str, filter_props(modified[fid_str])
                        continue
                    if not _FID_RE.fullmatch(fid_str):
                        continue
                    feat = gdal.OGR_L_GetFeature(lyr, int(fid_str))
                    if feat:
                        try:
                            yield fid_str, _read_feature_props(gdal, feat, col_specs)
                        finally:
                            gdal.OGR_F_Destroy(feat)
                return

            needed = set(selected_fids)
            found = {}
            for fid_str, props in added:
                if fid_str in needed and fid_str not in deleted:
                    found[fid_str] = filter_props(props)
            step = 0
            while len(found) < len(needed):
                if (step & 511) == 0:
                    _check_cancel(cancel)
                step += 1
                gdal.CPLErrorReset()
                feat = gdal.OGR_L_GetNextFeature(lyr)
                if not feat:
                    if strict_eof and gdal.CPLGetLastErrorType() >= 3:
                        raise ValueError("数据驱动未能读完所选记录")
                    break
                try:
                    fid_val = gdal.OGR_F_GetFID(feat)
                    fid_str = str(fid_val)
                    if fid_str in needed and fid_str not in deleted and fid_str not in found:
                        if fid_str in modified:
                            found[fid_str] = filter_props(modified[fid_str])
                        else:
                            found[fid_str] = _read_feature_props(gdal, feat, col_specs)
                finally:
                    gdal.OGR_F_Destroy(feat)
            for fid_str in selected_fids:
                if fid_str in found:
                    yield fid_str, found[fid_str]
            return

        gdal.CPLErrorReset()
        step = 0
        driver_errors = 0
        while True:
            if (step & 511) == 0:
                _check_cancel(cancel)
            step += 1
            feat = gdal.OGR_L_GetNextFeature(lyr)
            if gdal.CPLGetLastErrorType() >= 3:
                driver_errors += 1
                gdal.CPLErrorReset()
                if not feat and (strict_eof or step == 1):
                    raise ValueError("读取源属性记录遇到底层驱动错误")
            if not feat:
                break
            try:
                fid_str = str(gdal.OGR_F_GetFID(feat))
                if fid_str in deleted:
                    continue
                if fid_str in modified:
                    yield fid_str, filter_props(modified[fid_str])
                else:
                    yield fid_str, _read_feature_props(gdal, feat, col_specs)
            finally:
                gdal.OGR_F_Destroy(feat)
        if driver_errors and step <= 1:
            raise ValueError("读取源属性记录遇到底层驱动错误")
        for fid_str, props in added:
            _check_cancel(cancel)
            if fid_str not in deleted:
                yield fid_str, filter_props(props)
    finally:
        pass


def _iter_ogr_cli_fallback(path, layer_name, *, fields=None, selected_fids=None, deltas=None, cancel=None):
    """Fallback ogr2ogr attribute stream when direct GDAL DLL is absent."""
    modified, deleted, added, _ = deltas or ({}, set(), [], None)
    args = ["-f", "GeoJSON", "/vsistdout/", str(path)]
    if layer_name:
        args.append(layer_name)
    args += ["-nlt", "NONE", "-preserve_fid"]
    raw = gdal_bridge.text_json("ogr2ogr.exe", *args, timeout=90, limit=64 * 1024 * 1024, allow_invalid_utf8=True)
    wanted = set(fields) if fields is not None else None
    filter_props = (lambda p: {k: p.get(k) for k in fields if k in wanted} if wanted is not None else dict(p))
    selected_set = set(selected_fids) if selected_fids is not None else None
    found = {}
    for i, f in enumerate(raw.get("features") or ()):
        _check_cancel(cancel)
        fid_val = f.get("id")
        fid_str = str(fid_val if fid_val is not None else i)
        if fid_str in deleted:
            continue
        props = filter_props(modified[fid_str] if fid_str in modified else (f.get("properties") or {}))
        if selected_set is not None:
            if fid_str in selected_set:
                found[fid_str] = props
        else:
            yield fid_str, props
    for fid_str, props in added:
        if fid_str in deleted:
            continue
        filtered = filter_props(props)
        if selected_set is not None:
            if fid_str in selected_set:
                found[fid_str] = filtered
        else:
            yield fid_str, filtered
    if selected_fids is not None:
        for fid_str in selected_fids:
            if fid_str in found:
                yield fid_str, found[fid_str]


def _iter_target_rows(target, *, fields=None, selected_fids=None, deltas=None, cancel=None, strict_eof=False):
    if target["mode"] == "inline":
        selected_set = set(selected_fids) if selected_fids is not None else None
        wanted = set(fields) if fields is not None else None
        rows_by_id = {}
        for i, feat in enumerate(target["features"]):
            _check_cancel(cancel)
            if not isinstance(feat, dict):
                continue
            fid_val = feat.get("id")
            fid_str = str(fid_val if fid_val is not None else i)
            props = dict(feat.get("properties") or {})
            if wanted is not None:
                props = {k: props.get(k) for k in fields}
            if selected_set is not None:
                if fid_str in selected_set:
                    rows_by_id[fid_str] = props
            else:
                yield fid_str, props
        if selected_fids is not None:
            for fid_str in selected_fids:
                if fid_str in rows_by_id:
                    yield fid_str, rows_by_id[fid_str]
        return
    yield from _iter_ogr_rows(
        target["path"],
        target["layer"],
        fields=fields,
        selected_fids=selected_fids,
        deltas=deltas,
        cancel=cancel,
        strict_eof=strict_eof,
    )


def _source_deltas(target, cancel=None):
    if target["session"] is not None:
        return _load_edit_deltas(target["session"], target["revision"], cancel=cancel)
    return {}, set(), [], None


def join_lookup(owner, principal, payload, cancel=None):
    """Resolve joined attributes for a batch of lookup keys from another map layer."""
    if not isinstance(payload, dict):
        raise ValueError("连接查询参数无效")
    join_field = str(payload.get("joinField") or "").strip()
    if not join_field or len(join_field) > 250:
        raise ValueError("连接字段无效")
    raw_fields = payload.get("fields")
    if not isinstance(raw_fields, list) or not (1 <= len(raw_fields) <= 250):
        raise ValueError("请指定 1 至 250 个待连接字段")
    fields = []
    for f in raw_fields:
        name = str(f or "").strip()
        if not name or len(name) > 250:
            raise ValueError("连接字段名无效")
        if name not in fields:
            fields.append(name)
    raw_keys = payload.get("keys")
    if not isinstance(raw_keys, list) or len(raw_keys) > MAX_JOIN_KEYS:
        raise ValueError(f"单次最多查询 {MAX_JOIN_KEYS} 个连接键值")
    wanted_keys = {k for item in raw_keys if (k := normalize_join_key(item)) is not None}
    if not wanted_keys:
        return {"valuesByKey": {}, "matchedKeys": 0}

    join_src = _resolve_target(owner, principal, payload.get("joinSource"))
    read_fields = list(dict.fromkeys([join_field, *fields]))
    values_by_key: dict[str, dict] = {}
    if join_src["mode"] == "inline":
        deltas = ({}, set(), [], None)
        for _fid, props in _iter_target_rows(join_src, fields=read_fields, deltas=deltas, cancel=cancel):
            k = normalize_join_key(props.get(join_field))
            if k is not None and k in wanted_keys and k not in values_by_key:
                values_by_key[k] = {fname: props.get(fname) for fname in fields}
                if len(values_by_key) == len(wanted_keys):
                    break
    else:
        with GDAL_WORK.job("interactive", owner, epoch=payload.get("epoch"), wait=15, cancel=cancel) as sig:
            deltas = _source_deltas(join_src, cancel=sig or cancel)
            for _fid, props in _iter_target_rows(join_src, fields=read_fields, deltas=deltas, cancel=sig or cancel):
                k = normalize_join_key(props.get(join_field))
                if k is not None and k in wanted_keys and k not in values_by_key:
                    values_by_key[k] = {fname: props.get(fname) for fname in fields}
                    if len(values_by_key) == len(wanted_keys):
                        break
    return {"valuesByKey": values_by_key, "matchedKeys": len(values_by_key)}


def _build_join_lookup_for_specs(owner, principal, joins, cancel=None):
    """Prebuild lookup index per join definition when backend full-scan needs joined values."""
    if not joins:
        return []
    if not isinstance(joins, list) or len(joins) > 24:
        raise ValueError("属性表连接数量超出支持范围")
    built = []
    for item in joins:
        if not isinstance(item, dict):
            raise ValueError("连接定义格式无效")
        jid = str(item.get("id") or "").strip()
        target_field = str(item.get("targetField") or "").strip()
        join_field = str(item.get("joinField") or "").strip()
        joined_fields = [str(f) for f in (item.get("joinedFields") or ()) if str(f).strip()]
        if not jid or not target_field or not join_field or not joined_fields:
            raise ValueError("连接定义缺少必要字段")
        src = _resolve_target(owner, principal, item.get("joinSource"))
        read_fields = list(dict.fromkeys([join_field, *joined_fields]))
        idx_map: dict[str, dict] = {}
        deltas = _source_deltas(src, cancel=cancel)
        for _fid, props in _iter_target_rows(src, fields=read_fields, deltas=deltas, cancel=cancel):
            k = normalize_join_key(props.get(join_field))
            if k is not None and k not in idx_map:
                idx_map[k] = {fn: props.get(fn) for fn in joined_fields}
        built.append({
            "id": jid,
            "targetField": target_field,
            "joinedFields": joined_fields,
            "map": idx_map,
        })
    return built


def _row_with_joins(props, built_joins):
    if not built_joins:
        return props
    merged = dict(props)
    for j in built_joins:
        key = normalize_join_key(props.get(j["targetField"]))
        row_vals = j["map"].get(key) if key is not None else None
        prefix = f"__gw_join__:{j['id']}:"
        for jf in j["joinedFields"]:
            merged[prefix + jf] = row_vals.get(jf) if row_vals is not None else None
    return merged


def relate_match(owner, principal, payload, cancel=None):
    """Find all target layer FIDs whose targetField matches keys of selected source rows."""
    if not isinstance(payload, dict):
        raise ValueError("关联匹配参数无效")
    src_field = str(payload.get("sourceField") or "").strip()
    dst_field = str(payload.get("targetField") or "").strip()
    if not src_field or not dst_field:
        raise ValueError("关联字段不能为空")

    src_spec = _resolve_target(owner, principal, payload.get("sourceLayer"))
    dst_spec = _resolve_target(owner, principal, payload.get("targetLayer"))
    src_fids = _valid_fids_list(payload.get("selectedFids"))
    if not src_fids and src_spec["mode"] != "inline":
        return {"fids": [], "matched": 0, "keyCount": 0}

    need_gdal = src_spec["mode"] != "inline" or dst_spec["mode"] != "inline"
    keys: set[str] = set()
    matched_fids: list[str] = []

    def _run(sig):
        src_deltas = _source_deltas(src_spec, cancel=sig)
        for _fid, props in _iter_target_rows(
            src_spec, fields=[src_field], selected_fids=src_fids, deltas=src_deltas, cancel=sig
        ):
            k = normalize_join_key(props.get(src_field))
            if k is not None:
                keys.add(k)
        if not keys:
            return
        dst_deltas = _source_deltas(dst_spec, cancel=sig)
        for fid_str, props in _iter_target_rows(
            dst_spec, fields=[dst_field], deltas=dst_deltas, cancel=sig
        ):
            k = normalize_join_key(props.get(dst_field))
            if k is not None and k in keys:
                matched_fids.append(fid_str)

    if need_gdal:
        with GDAL_WORK.job("interactive", owner, epoch=payload.get("epoch"), wait=20, cancel=cancel) as sig:
            _run(sig or cancel)
    else:
        _run(cancel)

    return {"fids": matched_fids, "matched": len(matched_fids), "keyCount": len(keys)}


def find_matches(owner, principal, payload, cancel=None):
    """Cross-page attribute table search returning ordered match coordinates."""
    if not isinstance(payload, dict):
        raise ValueError("查找参数无效")
    query = str(payload.get("query") or "")
    if not query.strip() or len(query) > 500 or "\x00" in query:
        raise ValueError("请输入 1 至 500 个字符的有效查找内容")
    needle = query.strip()
    target_field = str(payload.get("field") or "__all__")
    match_mode = str(payload.get("matchMode") or "contains")
    if match_mode not in ("contains", "whole", "starts_with", "ends_with"):
        raise ValueError("不支持的匹配模式")
    match_case = bool(payload.get("matchCase"))
    selected_fids = _valid_fids_list(payload.get("selectedFids"))
    visible_fields = [str(f) for f in (payload.get("visibleFields") or ()) if str(f).strip()]
    max_matches = max(1, min(MAX_FIND_MATCHES, int(payload.get("maxMatches") or MAX_FIND_MATCHES)))
    joins_raw = payload.get("joins") or []

    src_spec = _resolve_target(owner, principal, payload.get("source"))
    # Determine which physical fields we actually need to read from OGR
    if target_field != "__all__" and not target_field.startswith("__gw_join__:"):
        read_fields = [target_field]
        for j in joins_raw:
            tf = str((j or {}).get("targetField") or "")
            if tf and tf not in read_fields:
                read_fields.append(tf)
    elif target_field.startswith("__gw_join__:"):
        parts = target_field.split(":", 2)
        jid = parts[1] if len(parts) == 3 else ""
        matching_join = next((j for j in joins_raw if str((j or {}).get("id") or "") == jid), None)
        if not matching_join:
            raise ValueError("指定的连接列不存在")
        read_fields = [str(matching_join["targetField"])]
        joins_raw = [matching_join]
    else:
        read_fields = None

    matches = []
    total_matches = 0
    truncated = False
    scanned_rows = 0
    latest_rev = src_spec.get("revision")

    def _scan(sig):
        nonlocal total_matches, truncated, scanned_rows, latest_rev
        deltas = _source_deltas(src_spec, cancel=sig)
        latest_rev = deltas[3] if deltas[3] is not None else latest_rev
        built_joins = _build_join_lookup_for_specs(owner, principal, joins_raw, cancel=sig)

        scan_fields = None
        for row_idx, (fid_str, props) in enumerate(
            _iter_target_rows(src_spec, fields=read_fields, selected_fids=selected_fids, deltas=deltas, cancel=sig)
        ):
            scanned_rows += 1
            merged = _row_with_joins(props, built_joins)
            if scan_fields is None:
                if target_field != "__all__":
                    scan_fields = [target_field]
                elif visible_fields:
                    scan_fields = [f for f in visible_fields if f in merged] or list(merged.keys())
                else:
                    scan_fields = list(merged.keys())
            for col in scan_fields:
                cell_text = format_cell_text(merged.get(col))
                if not text_matches(cell_text, needle, match_mode, match_case):
                    continue
                total_matches += 1
                if len(matches) < max_matches:
                    matches.append({
                        "fid": fid_str,
                        "rowIndex": row_idx,
                        "field": col,
                        "value": cell_text[:200],
                    })
                else:
                    truncated = True

    need_gdal = src_spec["mode"] != "inline" or any(
        isinstance(j, dict) and isinstance(j.get("joinSource"), dict) and not j["joinSource"].get("features")
        for j in joins_raw
    )
    if need_gdal:
        with GDAL_WORK.job("interactive", owner, epoch=payload.get("epoch"), wait=24, cancel=cancel) as sig:
            _scan(sig or cancel)
    else:
        _scan(cancel)

    return {
        "matches": matches,
        "totalMatches": total_matches,
        "truncated": truncated,
        "scannedRows": scanned_rows,
        "editRevision": latest_rev,
    }


def _coerce_edit_value(field_schema: dict, text: str):
    """Coerce replaced text to the exact JSON value type accepted by EditCoreV3 setProperties."""
    ftype = str(field_schema.get("type") or "String")
    subtype = str(field_schema.get("subtype") or "")
    nullable = field_schema.get("nullable") is not False
    width = field_schema.get("width")
    if ftype == "String":
        if isinstance(width, int) and width > 0 and len(text.encode("utf-8")) > width:
            # Check UTF-8 character/byte width limit conservatively if set
            if len(text) > width:
                raise ValueError(f"替换后的文本超过字段长度限制（{width}）")
        return text
    stripped = text.strip()
    if stripped == "":
        if not nullable:
            raise ValueError(f"字段 {field_schema.get('name', '')} 不允许为空")
        return None
    if subtype == "Boolean" or ftype == "Boolean":
        low = stripped.casefold()
        if low in ("true", "1", "是"):
            return True
        if low in ("false", "0", "否"):
            return False
        raise ValueError("布尔字段替换结果必须是 true 或 false")
    if ftype in ("Integer", "Integer64"):
        try:
            num = int(stripped)
        except ValueError as exc:
            raise ValueError(f"替换结果“{stripped}”不是有效整数") from exc
        if ftype == "Integer" and not (-(2**31) <= num <= 2**31 - 1):
            raise ValueError("整数超出 32 位字段范围")
        if ftype == "Integer64" and not (-(2**63) <= num <= 2**63 - 1):
            raise ValueError("整数超出 64 位字段范围")
        return num
    if ftype == "Real":
        try:
            num = float(stripped)
        except ValueError as exc:
            raise ValueError(f"替换结果“{stripped}”不是有效数值") from exc
        if not math.isfinite(num):
            raise ValueError("替换结果不能为 NaN 或无穷大")
        return num
    return text


def compute_replace_values(
    owner,
    principal,
    session,
    revision,
    field_schema,
    *,
    find_text: str,
    replace_text_value: str,
    match_mode: str,
    match_case: bool,
    selected_fids: list[str] | None = None,
    single_fid: str | None = None,
    cancel=None,
):
    """Scan session + OGR rows and compute validated valuesByFid for one atomic EditCore replace."""
    from edit_sessions import require

    field_name = field_schema["name"]
    require(not field_schema.get("readonly"), "FIELD_READONLY", "目标字段为只读字段，不能替换")
    fids_filter = [single_fid] if single_fid is not None else selected_fids
    deltas = _load_edit_deltas(session, revision, cancel=cancel)
    spec = {
        "mode": "session",
        "session": session,
        "revision": revision,
        "path": session["path"],
        "layer": session["layer"],
        "features": None,
    }
    values_by_fid: dict[str, dict] = {}
    matched_fids: list[str] = []
    with GDAL_WORK.job("interactive", owner, wait=20, cancel=cancel) as sig:
        for fid_str, props in _iter_target_rows(
            spec, fields=[field_name], selected_fids=fids_filter, deltas=deltas, cancel=sig or cancel
        ):
            orig_val = props.get(field_name)
            orig_text = format_cell_text(orig_val)
            if not text_matches(orig_text, find_text, match_mode, match_case):
                continue
            replaced_str = replace_text(orig_text, find_text, replace_text_value, match_mode, match_case)
            converted = _coerce_edit_value(field_schema, replaced_str)
            if converted == orig_val:
                continue
            matched_fids.append(fid_str)
            values_by_fid[fid_str] = {field_name: converted}
            if len(matched_fids) > 20000:
                raise ValueError("单次替换命中超过 20,000 条记录，请缩小条件或仅替换已选记录")
    return matched_fids, values_by_fid


def _normalize_columns(raw_columns):
    if not isinstance(raw_columns, list) or not (1 <= len(raw_columns) <= 400):
        raise ValueError("导出列定义无效或超出限制")
    cols = []
    for item in raw_columns:
        if not isinstance(item, dict):
            raise ValueError("列定义格式无效")
        key = str(item.get("key") or "").strip()
        label = str(item.get("label") or key).strip()[:200]
        if not key or len(key) > 300:
            raise ValueError("列标识无效")
        decimals = item.get("decimals")
        if decimals is not None and (isinstance(decimals, bool) or not isinstance(decimals, int) or not 0 <= decimals <= 12):
            decimals = None
        cols.append({
            "key": key,
            "label": label or key,
            "decimals": decimals,
            "isFid": key == "__fid__",
        })
    return cols


def _format_export_cell(fid_str, row_dict, col, for_excel=False):
    val = fid_str if col["isFid"] else row_dict.get(col["key"])
    if col["isFid"] and for_excel and _FID_RE.fullmatch(fid_str):
        val = int(fid_str)
    if val is None:
        return "" if not for_excel else None
    if col["decimals"] is not None and isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val)):
        if for_excel:
            return round(float(val), col["decimals"])
        return f"{float(val):.{col['decimals']}f}"
    if isinstance(val, bool):
        return val if for_excel else ("true" if val else "false")
    if isinstance(val, (int, float)):
        if not math.isfinite(float(val)):
            return None if for_excel else ""
        return val if for_excel else str(val)
    text = str(val)
    if for_excel and len(text) > 32760:
        return text[:32760]
    return text


def preview_rows(owner, principal, payload, cancel=None):
    """Return bounded rows (<= 500) merged with EditCore deltas and active joins for Print preview."""
    if not isinstance(payload, dict):
        raise ValueError("打印预览参数无效")
    limit = max(1, min(MAX_PREVIEW_ROWS, int(payload.get("limit") or 200)))
    columns = _normalize_columns(payload.get("columns"))
    selected_fids = _valid_fids_list(payload.get("selectedFids"))
    joins_raw = payload.get("joins") or []
    src_spec = _resolve_target(owner, principal, payload.get("source"))

    phys_fields = _physical_fields_for_columns(columns, joins_raw)
    rows = []
    truncated = False
    total_count = 0
    encoding_warning = False

    def _collect(sig):
        nonlocal truncated, total_count, encoding_warning
        deltas = _source_deltas(src_spec, cancel=sig)
        built_joins = _build_join_lookup_for_specs(owner, principal, joins_raw, cancel=sig)
        # Estimate total for remote non-selected when hitting limit early
        count_hint = len(selected_fids) if selected_fids is not None else None
        if count_hint is None and src_spec["mode"] == "inline":
            count_hint = len(src_spec["features"])
        elif count_hint is None and src_spec["mode"] in ("ogr", "session"):
            fc = gdal_stream.feature_count(src_spec["path"], src_spec["layer"])
            if fc is not None:
                count_hint = max(0, fc - len(deltas[1]) + len(deltas[2]))

        for fid_str, props in _iter_target_rows(
            src_spec, fields=phys_fields, selected_fids=selected_fids, deltas=deltas, cancel=sig
        ):
            total_count += 1
            if len(rows) < limit:
                merged = _row_with_joins(props, built_joins)
                cells = [_format_export_cell(fid_str, merged, col, for_excel=False) for col in columns]
                if any("\ufffd" in str(c) for c in cells):
                    encoding_warning = True
                rows.append({"fid": fid_str, "cells": cells})
            else:
                truncated = True
                if count_hint is not None:
                    total_count = count_hint
                    break

    need_gdal = src_spec["mode"] != "inline" or bool(joins_raw)
    if need_gdal:
        with GDAL_WORK.job("interactive", owner, epoch=payload.get("epoch"), wait=20, cancel=cancel) as sig:
            _collect(sig or cancel)
    else:
        _collect(cancel)

    return {
        "rows": rows,
        "columns": columns,
        "shown": len(rows),
        "totalCount": total_count,
        "truncated": truncated,
        "encodingWarning": encoding_warning,
    }


def _physical_fields_for_columns(columns, joins_raw):
    wanted = []
    join_targets = {str((j or {}).get("id") or ""): str((j or {}).get("targetField") or "") for j in (joins_raw or ())}
    for col in columns:
        if col["isFid"]:
            continue
        key = col["key"]
        if key.startswith("__gw_join__:"):
            parts = key.split(":", 2)
            tf = join_targets.get(parts[1] if len(parts) == 3 else "")
            if tf and tf not in wanted:
                wanted.append(tf)
        else:
            if key not in wanted:
                wanted.append(key)
    return wanted


def _resolve_export_target(parent, filename, fmt, *, overwrite=False, prepare=True):
    if fmt not in ("csv", "xlsx", "html"):
        raise ValueError("仅支持导出 CSV、Excel (.xlsx) 或 HTML 格式")
    name = str(filename or "").strip()
    if not name or len(name) > 120 or _BAD_FILENAME.search(name) or name.startswith(".") or name.endswith((".", " ")):
        raise ValueError("导出文件名不合法")
    if _RESERVED.match(name):
        raise ValueError("导出文件名为 Windows 保留名称")
    ext = "." + fmt
    if not name.lower().endswith(ext):
        name += ext

    workspace = local_files.WORKSPACE.resolve()
    if parent:
        target_dir = local_files.resolve(parent)
    else:
        target_dir = workspace / "exports"
        if prepare:target_dir.mkdir(parents=True, exist_ok=True)
    if target_dir != workspace and workspace not in target_dir.parents:
        raise ValueError("仅允许导出保存到项目 workspace 目录及子目录内")
    if target_dir.is_symlink() or ((parent or prepare or target_dir.exists()) and not target_dir.is_dir()):
        raise ValueError("导出目标目录无效")
    target = target_dir / name
    if target.is_symlink():
        raise ValueError("导出目标不能是符号链接")
    if target.exists() and not overwrite:
        raise FileExistsError("同名文件已存在，请更换文件名或勾选允许覆盖")
    return target, name

def validate_export_destination(params):
    _resolve_export_target(params.get("parent"),params.get("filename"),
                           str(params.get("format") or "csv").lower(),
                           overwrite=bool(params.get("overwrite")),prepare=False)


def _register_download(owner, path: Path, name: str, fmt: str) -> str:
    mime = {
        "csv": "text/csv; charset=utf-8",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "html": "text/html; charset=utf-8",
    }[fmt]
    token = secrets.token_hex(16)
    with _DOWNLOAD_LOCK:
        _DOWNLOADS[token] = {
            "owner": owner,
            "path": str(path),
            "name": name,
            "mime": mime,
            "created": datetime.now(timezone.utc).isoformat(),
        }
        while len(_DOWNLOADS) > 64:
            _DOWNLOADS.popitem(last=False)
    return token


def get_download_entry(owner, token: str):
    if not re.fullmatch(r"[a-f0-9]{32}", str(token or "")):
        return None
    with _DOWNLOAD_LOCK:
        entry = _DOWNLOADS.get(token)
        if not entry or entry["owner"] != owner:
            return None
        path = Path(entry["path"])
        workspace = local_files.WORKSPACE.resolve()
        if path != workspace and workspace not in path.parents:
            return None
        if not path.is_file() or path.is_symlink():
            return None
        return dict(entry)


def _html_escape(value) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def run_export_task(owner, principal, params, cancel, progress):
    """Execute bounded/atomic table export (CSV, XLSX, HTML) for TaskManager."""
    if not isinstance(params, dict):
        raise ValueError("导出参数无效")
    fmt = str(params.get("format") or "csv").lower()
    target, final_name = _resolve_export_target(
        params.get("parent"),
        params.get("filename"),
        fmt,
        overwrite=bool(params.get("overwrite")),
    )
    columns = _normalize_columns(params.get("columns"))
    selected_fids = _valid_fids_list(params.get("selectedFids"))
    joins_raw = params.get("joins") or []
    src_spec = _resolve_target(owner, principal, params.get("source"))
    phys_fields = _physical_fields_for_columns(columns, joins_raw)

    progress(5, "正在准备数据源与连接关系")
    staging = target.with_name(f".{target.stem}.{secrets.token_hex(8)}.tmp")
    exported = 0
    total_hint = len(selected_fids) if selected_fids is not None else None
    if total_hint is None and src_spec["mode"] == "inline":
        total_hint = len(src_spec["features"])

    def _stream(sig):
        nonlocal exported, total_hint
        deltas = _source_deltas(src_spec, cancel=sig)
        built_joins = _build_join_lookup_for_specs(owner, principal, joins_raw, cancel=sig)
        if total_hint is None and src_spec["mode"] in ("ogr", "session"):
            fc = gdal_stream.feature_count(src_spec["path"], src_spec["layer"])
            if fc is not None:
                total_hint = max(0, fc - len(deltas[1]) + len(deltas[2]))

        row_iter = _iter_target_rows(
            src_spec, fields=phys_fields, selected_fids=selected_fids, deltas=deltas, cancel=sig
        )

        if fmt == "csv":
            with staging.open("w", encoding="utf-8-sig", newline="") as fh:
                writer = csv.writer(fh)
                writer.writerow([col["label"] for col in columns])
                for fid_str, props in row_iter:
                    _check_cancel(cancel)
                    merged = _row_with_joins(props, built_joins)
                    writer.writerow([_format_export_cell(fid_str, merged, col, for_excel=False) for col in columns])
                    exported += 1
                    if exported % 1000 == 0:
                        pct = min(94, 10 + int(exported * 84 / max(1, total_hint or exported + 5000)))
                        progress(pct, f"已写入 {exported:,} 条记录")
                fh.flush()
                os.fsync(fh.fileno())
        elif fmt == "xlsx":
            try:
                import openpyxl
            except ImportError as exc:
                raise ValueError("当前运行环境未安装 openpyxl，无法导出 Excel 文件") from exc
            wb = openpyxl.Workbook(write_only=True)
            try:
                ws = wb.create_sheet(title=str(params.get("sheetTitle") or "属性表")[:31] or "属性表")
                ws.append([col["label"] for col in columns])
                for fid_str, props in row_iter:
                    _check_cancel(cancel)
                    if exported >= MAX_EXPORT_XLSX_ROWS:
                        raise ValueError("Excel 单个工作表最多导出 1,048,575 条数据，请改用 CSV 导出全量表")
                    merged = _row_with_joins(props, built_joins)
                    ws.append([_format_export_cell(fid_str, merged, col, for_excel=True) for col in columns])
                    exported += 1
                    if exported % 1000 == 0:
                        pct = min(94, 10 + int(exported * 84 / max(1, total_hint or exported + 5000)))
                        progress(pct, f"已写入 {exported:,} 条到 Excel")
                wb.save(str(staging))
            finally:
                try:
                    wb.close()
                except Exception:
                    pass
        else:  # html
            paper = str(params.get("paper") or "A4")
            if paper not in ("A3", "A4", "A5", "Letter"):
                paper = "A4"
            orient = "portrait" if params.get("orientation") == "portrait" else "landscape"
            title = str(params.get("title") or "属性表打印输出")[:120]
            ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            with staging.open("w", encoding="utf-8", newline="\n") as fh:
                fh.write(
                    f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
                    f'<title>{_html_escape(title)}</title>'
                    f'<style>@page{{size:{paper} {orient};margin:12mm;}}'
                    f'body{{font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1b2c3f;font-size:12px;margin:0;padding:16px;}}'
                    f'.hdr{{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #2b6292;padding-bottom:6px;margin-bottom:10px;}}'
                    f'h1{{font-size:16px;margin:0;color:#113a5d;}}small{{color:#51657a;}}'
                    f'table{{width:100%;border-collapse:collapse;font-size:11px;}}'
                    f'thead{{display:table-header-group;}}'
                    f'th,td{{border:1px solid #c7d6e5;padding:5px 8px;text-align:left;vertical-align:top;word-break:break-word;}}'
                    f'th{{background:#e4eef7;color:#153652;font-weight:700;}}'
                    f'tr:nth-child(even) td{{background:#f7fafd;}}</style></head><body>'
                    f'<div class="hdr"><h1>{_html_escape(title)}</h1>'
                    f'<small>导出时间：{_html_escape(ts)}</small></div>'
                    f'<table><thead><tr>'
                    + "".join(f'<th>{_html_escape(col["label"])}</th>' for col in columns)
                    + '</tr></thead><tbody>'
                )
                for fid_str, props in row_iter:
                    _check_cancel(cancel)
                    if exported >= MAX_EXPORT_HTML_ROWS:
                        raise ValueError(f"HTML 导出最多包含 {MAX_EXPORT_HTML_ROWS:,} 条记录，请改用 CSV/Excel 导出超大表")
                    merged = _row_with_joins(props, built_joins)
                    cells = [_format_export_cell(fid_str, merged, col, for_excel=False) for col in columns]
                    fh.write("<tr>" + "".join(f"<td>{_html_escape(c)}</td>" for c in cells) + "</tr>\n")
                    exported += 1
                    if exported % 1000 == 0:
                        pct = min(94, 10 + int(exported * 84 / max(1, total_hint or exported + 5000)))
                        progress(pct, f"已写入 {exported:,} 条到 HTML")
                fh.write(
                    f'</tbody></table><p style="color:#51657a;font-size:11px;margin-top:8px;">共 {exported:,} 条记录</p></body></html>'
                )
                fh.flush()
                os.fsync(fh.fileno())

    try:
        need_gdal = src_spec["mode"] != "inline" or bool(joins_raw)
        if need_gdal:
            with GDAL_WORK.job("interactive", owner, wait=25, cancel=cancel) as sig:
                _stream(sig or cancel)
        else:
            _stream(cancel)
        _check_cancel(cancel)
        os.replace(staging, target)
        size = target.stat().st_size
        token = _register_download(owner, target, final_name, fmt)
        progress(100, f"导出完成：{final_name}（{exported:,} 条）")
        return {
            "name": final_name,
            "path": str(target),
            "format": fmt,
            "exported": exported,
            "bytes": size,
            "downloadUrl": f"/api/attributes/export-download/{token}",
        }
    finally:
        staging.unlink(missing_ok=True)


_AREA_FACTORS = {
    "square_meters": 1.0,
    "square_kilometers": 1e-6,
    "hectares": 1e-4,
    "acres": 1.0 / 4046.8564224,
    "square_miles": 1.0 / 2589988.110336,
}

_LENGTH_FACTORS = {
    "meters": 1.0,
    "kilometers": 1e-3,
    "feet": 1.0 / 0.3048,
    "miles": 1.0 / 1609.344,
}


def _target_schema_meta(target):
    """Return ordered field types and aliases without scanning records."""
    if target["mode"] == "session" and target["session"] is not None:
        schema = target["session"]["info"]["schema"]
    elif target["mode"] == "ogr":
        layers = data_catalog.describe(target["path"], target["layer"] or None)["layers"]
        if len(layers) != 1:
            raise ValueError("请选择数据源中的单个图层")
        schema = layers[0]["fields"]
    else:
        fields = {key: "" for feat in target["features"] if isinstance(feat, dict)
                  for key in (feat.get("properties") or {})}
        return fields, {}
    return ({f["name"]: f.get("type", "") for f in schema},
            {f["name"]: f["alias"] for f in schema if f.get("alias")})


def _source_signature(target):
    path_str = str(target.get("path") or "")
    if not path_str:
        return (0, 0)
    try:
        p = Path(path_str)
        if p.is_file():
            st = p.stat()
            wal = p.with_name(p.name + "-wal")
            journal = wal.stat() if wal.is_file() else None
            return (st.st_mtime_ns, st.st_size, journal.st_mtime_ns if journal else 0)
        if p.is_dir():
            mtimes = [f.stat().st_mtime_ns for f in p.iterdir()
                      if f.is_file() and f.suffix.lower() != ".lock"]
            return (max(mtimes) if mtimes else 0, len(mtimes))
    except OSError:
        pass
    return (0, 0)


def _sort_value_key(val, case_sensitive: bool, field_type):
    if isinstance(val, bool):
        return (1, int(val), "")
    if isinstance(val, (int, float)):
        return (0, val, "")
    if field_type in ("Integer", "Integer64") and isinstance(val, str) and re.fullmatch(r"[+-]?\d+", val):
        return (0, int(val), "")
    if field_type == "Real" and isinstance(val, str):
        numeric = _try_numeric_float(val)
        if numeric is not None:
            return (0, numeric, "")
    text = format_cell_text(val)
    return (2, 0.0, text if case_sensitive else text.casefold())


def _is_null_sort_val(val) -> bool:
    if val is None:
        return True
    if isinstance(val, float) and not math.isfinite(val):
        return True
    return False


def sorted_page(owner, principal, payload, cancel=None):
    """Multi-column sorted pagination across OGR/OpenFileGDB, EditCore drafts, and inline data."""
    if not isinstance(payload, dict):
        raise ValueError("排序分页请求参数无效")
    target = _resolve_target(owner, principal, payload)
    page = payload.get("page", 0)
    page_size = payload.get("pageSize", 100)
    if isinstance(page, bool) or not isinstance(page, int) or not (0 <= page <= 100000):
        raise ValueError("属性表页码无效")
    if isinstance(page_size, bool) or not isinstance(page_size, int) or page_size not in (50, 100, 200, 500):
        raise ValueError("属性表每页允许 50、100、200 或 500 条")

    raw_specs = payload.get("sortSpecs")
    if not isinstance(raw_specs, list) or not (1 <= len(raw_specs) <= 5):
        raise ValueError("排序条件数量应为 1 至 5 条")

    field_types, field_aliases = _target_schema_meta(target)
    schema_fields = list(field_types)
    valid_fields = set(field_types) | {"__fid__"}
    sort_specs = []
    sort_field_names = []
    for item in raw_specs:
        if not isinstance(item, dict):
            raise ValueError("排序条件格式无效")
        fname = str(item.get("field") or "").strip()
        if not fname or len(fname) > 250 or fname not in valid_fields:
            raise ValueError(f"排序字段“{fname or '(空)'}”不存在")
        if any(spec["field"] == fname for spec in sort_specs):
            raise ValueError(f"排序字段“{fname}”重复")
        asc = item.get("ascending", True)
        cs = item.get("caseSensitive", False)
        if type(asc) is not bool or type(cs) is not bool:
            raise ValueError("排序方向或大小写参数无效")
        sort_specs.append({"field": fname, "ascending": asc, "caseSensitive": cs})
        if fname != "__fid__" and fname not in sort_field_names:
            sort_field_names.append(fname)

    selected_fids = _valid_fids_list(payload.get("selectedFids"))
    deltas = _source_deltas(target, cancel=cancel)
    latest_rev = deltas[3]
    sig_meta = _source_signature(target)
    cache_key = (
        owner,
        target["mode"],
        str(target["path"]),
        target["layer"],
        (target["session"]["id"], latest_rev) if target["session"] else None,
        sig_meta,
        tuple(selected_fids) if selected_fids is not None else None,
        tuple((s["field"], s["ascending"], s["caseSensitive"]) for s in sort_specs),
    )

    ordered_fids = None
    keep_cache = target["mode"] != "inline"
    if keep_cache:
        with _SORT_LOCK:
            cached = _SORT_CACHE.get(cache_key)
            if cached is not None:
                _SORT_CACHE.move_to_end(cache_key)
                ordered_fids = cached

    def _run_sorted(sig):
        nonlocal ordered_fids
        if ordered_fids is None:
            entries = list(_iter_target_rows(target, fields=sort_field_names, selected_fids=selected_fids,
                                             deltas=deltas, cancel=sig, strict_eof=True))
            if selected_fids is not None and len(entries) != len(selected_fids):
                raise ValueError("部分选中记录已失效，请刷新选中集")
            for spec in reversed(sort_specs):
                _check_cancel(sig)
                fname = spec["field"]
                asc = spec["ascending"]
                cs = spec["caseSensitive"]
                if fname == "__fid__":
                    entries.sort(
                        key=lambda pair: (0, int(pair[0])) if _FID_RE.fullmatch(pair[0]) else (1, pair[0]),
                        reverse=not asc,
                    )
                else:
                    non_null = []
                    null_rows = []
                    for pair in entries:
                        val = (pair[1] or {}).get(fname)
                        if _is_null_sort_val(val):
                            null_rows.append(pair)
                        else:
                            non_null.append(pair)
                    non_null.sort(
                        key=lambda pair: _sort_value_key(pair[1].get(fname), cs, field_types[fname]),
                        reverse=not asc,
                    )
                    entries = non_null + null_rows
            ordered_fids = tuple(pair[0] for pair in entries)
            _check_cancel(sig)
            if keep_cache:
                with _SORT_LOCK:
                    _SORT_CACHE[cache_key] = ordered_fids
                    _SORT_CACHE.move_to_end(cache_key)
                    while len(_SORT_CACHE) > _MAX_SORT_CACHE:
                        _SORT_CACHE.popitem(last=False)

        total_count = len(ordered_fids)
        offset = page * page_size
        page_fids = list(ordered_fids[offset : offset + page_size])
        rows = []
        if page_fids:
            for fid_str, props in _iter_target_rows(
                target,
                fields=None,
                selected_fids=page_fids,
                deltas=deltas,
                cancel=sig,
            ):
                # JSON numbers above JavaScript's integer range would lose attribute precision.
                rows.append({"id": fid_str, "properties": {
                    key: str(value) if type(value) is int and abs(value) > 2**53 - 1 else value
                    for key, value in props.items()
                }})
            if [row["id"] for row in rows] != page_fids:
                raise ValueError("排序期间源记录已变化，请刷新属性表")
        if keep_cache and _source_signature(target) != sig_meta:
            raise ValueError("排序期间数据源已变化，请刷新属性表")
        fields = schema_fields or (list(rows[0]["properties"].keys()) if rows else [])
        return {
            "page": page,
            "pageSize": page_size,
            "count": total_count,
            "hasMore": offset + len(rows) < total_count,
            "fields": fields,
            "fieldAliases": field_aliases,
            "rows": rows,
            "cursorSupported": False,
            "nextCursor": None,
            "sortSpecs": sort_specs,
            "editRevision": latest_rev,
            "encodingWarning": any("\ufffd" in str(r["properties"]) for r in rows),
        }

    return _run_sorted(cancel)


def _try_numeric_float(val):
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        num = float(val)
        return num if math.isfinite(num) else None
    text = str(val).strip()
    if not text:
        return None
    try:
        num = float(text)
        return num if math.isfinite(num) else None
    except (ValueError, TypeError):
        return None


_MAX_CACHED_NUMBERS = 2_500_000


def _cache_get(lock, cache, key):
    with lock:
        hit = cache.get(key)
        if hit is not None:
            cache.move_to_end(key)
        return hit


def _cache_put(lock, cache, key, value, limit):
    with lock:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > limit:
            cache.popitem(last=False)


def _column_cache_key(owner, target, field_name, deltas):
    session = target.get("session")
    return (
        owner,
        str(target.get("path") or ""),
        target.get("layer") or "",
        field_name,
        session["id"] if session else None,
        deltas[3],
        _source_signature(target),
    )


def _open_attr_layer(gdal, path, layer_name):
    dataset = gdal.GDALOpenEx(str(path).encode("utf-8"), 0x04, None, None, None)
    if not dataset:
        raise ValueError(f"无法打开数据源：{Path(path).name}")
    layer = (
        gdal.GDALDatasetGetLayerByName(dataset, layer_name.encode("utf-8"))
        if layer_name
        else gdal.GDALDatasetGetLayer(dataset, 0)
    )
    if not layer:
        gdal.GDALClose(dataset)
        raise ValueError(f"数据源中未找到图层：{layer_name or '(默认)'}")
    return dataset, layer


def _prepare_kept_fields(gdal, layer, keep_names):
    """Ignore geometry and every attribute except the columns this scan needs."""
    definition = gdal.OGR_L_GetLayerDefn(layer)
    count = gdal.OGR_FD_GetFieldCount(definition)
    keep = set(keep_names)
    ignored = [b"OGR_GEOMETRY", b"OGR_STYLE"]
    found = {}
    for index in range(count):
        field_defn = gdal.OGR_FD_GetFieldDefn(definition, index)
        raw_name = gdal.OGR_Fld_GetNameRef(field_defn)
        name = raw_name.decode("utf-8", errors="replace") if raw_name else ""
        if name in keep:
            found[name] = (index, gdal.OGR_Fld_GetType(field_defn), gdal.OGR_Fld_GetSubType(field_defn))
        elif raw_name:
            ignored.append(raw_name)
    names = (ctypes.c_char_p * (len(ignored) + 1))(*ignored, None)
    gdal.OGR_L_SetIgnoredFields(layer, names)
    gdal.OGR_L_SetAttributeFilter(layer, None)
    gdal.OGR_L_ResetReading(layer)
    return found


def _field_kind(ftype, subtype):
    if ftype == 0 and subtype == 1:
        return "bool"
    if ftype in (0, 12):
        return "int"
    if ftype == 2:
        return "real"
    return "text"


def _for_each_source_feature(gdal, layer, cancel, consume):
    gdal.CPLErrorReset()
    step = 0
    driver_errors = 0
    while True:
        if (step & 4095) == 0:
            _check_cancel(cancel)
        step += 1
        feature = gdal.OGR_L_GetNextFeature(layer)
        if gdal.CPLGetLastErrorType() >= 3:
            driver_errors += 1
            gdal.CPLErrorReset()
            if not feature:
                raise ValueError("读取源属性记录遇到底层驱动错误")
        if not feature:
            break
        try:
            consume(feature)
        finally:
            gdal.OGR_F_Destroy(feature)
    if driver_errors and step <= 1:
        raise ValueError("读取源属性记录遇到底层驱动错误")


def _numeric_label(value, as_int):
    if as_int and math.isfinite(value) and abs(value) <= 2**53 and float(value).is_integer():
        return str(int(value))
    return str(float(value))


def _numeric_histogram(numbers, bins):
    count = int(numbers.size)
    if count == 0:
        return None
    min_v = float(numbers.min())
    max_v = float(numbers.max())
    if min_v == max_v:
        edges = [min_v, max_v + 1.0]
        counts = [count]
        width = 1.0
    else:
        width = (max_v - min_v) / bins
        indexes = np.floor((numbers - min_v) / width).astype(np.int64, copy=False)
        np.clip(indexes, 0, bins - 1, out=indexes)
        counts = [int(item) for item in np.bincount(indexes, minlength=bins)[:bins]]
        edges = [min_v + i * width for i in range(bins + 1)]
    return {
        "bins": [round(item, 6) for item in edges],
        "counts": counts,
        "binWidth": round(width, 6),
        "minValue": round(min_v, 6),
        "maxValue": round(max_v, 6),
        "totalCount": count,
    }


def _numeric_metrics(numbers):
    count = int(numbers.size)
    if count == 0:
        return None
    min_v = float(numbers.min())
    max_v = float(numbers.max())
    sum_v = float(numbers.sum(dtype=np.float64))
    mean_v = sum_v / count
    median_v = float(np.median(numbers))
    if count > 1:
        var_v = float(np.square(numbers - mean_v).sum(dtype=np.float64) / (count - 1))
    else:
        var_v = 0.0
    if var_v < 0 and var_v > -1e-9:
        var_v = 0.0
    std_v = math.sqrt(var_v) if var_v >= 0 else float("nan")
    if not all(math.isfinite(item) for item in (sum_v, mean_v, median_v, var_v, std_v)):
        raise ValueError("数值范围超出统计精度")
    return {
        "min": round(min_v, 6),
        "max": round(max_v, 6),
        "sum": round(sum_v, 6),
        "mean": round(mean_v, 6),
        "median": round(median_v, 6),
        "stdDev": round(std_v, 6),
        "variance": round(var_v, 6),
        "unique": int(np.unique(numbers).size),
    }


def _top_numeric_pairs(numbers, null_count, as_int, limit=50):
    if numbers.size:
        unique, counts = np.unique(numbers, return_counts=True)
        value_unique = int(unique.size)
        if value_unique > limit:
            chosen = np.argpartition(-counts, limit - 1)[:limit]
            chosen = chosen[np.argsort(-counts[chosen], kind="stable")]
        else:
            chosen = np.argsort(-counts, kind="stable")
        pairs = [(_numeric_label(float(unique[index]), as_int), int(counts[index])) for index in chosen]
    else:
        value_unique = 0
        pairs = []
    if null_count:
        merged = []
        placed = False
        for label, count in pairs:
            if not placed and null_count > count:
                merged.append((None, int(null_count)))
                placed = True
            merged.append((label, count))
        if not placed:
            merged.append((None, int(null_count)))
        pairs = merged[:limit]
    return {
        "pairs": pairs,
        "valueUnique": value_unique,
        "categoryUnique": value_unique + (1 if null_count else 0),
        "nullCount": int(null_count),
    }


def _categories_from_stored(stored, top_n, total_count):
    if not stored:
        return {"labels": [], "counts": [], "totalCount": total_count, "uniqueCount": 0}
    chosen = stored["pairs"][:top_n]
    null_count = stored["nullCount"]
    return {
        "labels": [
            "(空值)" if key is None else "(空值)（文本）" if key == "(空值)" and null_count else key
            for key, _count in chosen
        ],
        "counts": [count for _key, count in chosen],
        "totalCount": total_count,
        "uniqueCount": stored["categoryUnique"],
    }


def _empty_stats(field_name, field_aliases, edit_revision):
    return {
        "field": field_name,
        "fieldAlias": field_aliases.get(field_name, ""),
        "totalCount": 0,
        "count": 0,
        "numericCount": 0,
        "nullCount": 0,
        "uniqueCount": 0,
        "isNumeric": False,
        "min": None,
        "max": None,
        "sum": None,
        "mean": None,
        "median": None,
        "stdDev": None,
        "variance": None,
        "minLength": 0,
        "maxLength": 0,
        "histogram": None,
        "categories": None,
        "editRevision": edit_revision,
    }


def _apply_numeric_metrics(base, metrics):
    if not metrics:
        return
    base["isNumeric"] = True
    base.update({key: metrics[key] for key in ("min", "max", "sum", "mean", "median", "stdDev", "variance")})


def _stats_from_packed(packed, include_dist, bins, top_n):
    out = dict(packed["base"])
    out["histogram"] = None
    out["categories"] = None
    if not include_dist:
        return out
    numbers = packed.get("numbers")
    if out["isNumeric"] and numbers is not None and numbers.size:
        out["histogram"] = _numeric_histogram(numbers, bins)
    out["categories"] = _categories_from_stored(packed.get("categories"), top_n, out["totalCount"])
    return out


def _text_from_feature(gdal, feature, index):
    if not gdal.OGR_F_IsFieldSetAndNotNull(feature, index):
        return None
    raw = gdal.OGR_F_GetFieldAsString(feature, index)
    if raw is None:
        return ""
    return raw.decode("utf-8", errors="replace")


def _scan_column_values(gdal, target, field_name, cancel):
    dataset, layer = _open_attr_layer(gdal, target["path"], target["layer"])
    try:
        with _quiet_ogr(gdal):
            found = _prepare_kept_fields(gdal, layer, [] if field_name == "__fid__" else [field_name])
            if field_name == "__fid__":
                kind = "fid"
                index = None
                as_int = True
            else:
                spec = found.get(field_name)
                if spec is None:
                    raise ValueError(f"字段“{field_name}”不存在")
                index, ftype, subtype = spec
                kind = _field_kind(ftype, subtype)
                as_int = kind == "int"
            numbers = array.array("d")
            counter = Counter()
            total = 0
            null_count = 0
            min_len = None
            max_len = 0

            def consume(feature):
                nonlocal total, null_count, min_len, max_len
                total += 1
                if kind == "fid":
                    numbers.append(float(gdal.OGR_F_GetFID(feature)))
                    return
                if kind == "int":
                    if not gdal.OGR_F_IsFieldSetAndNotNull(feature, index):
                        null_count += 1
                        return
                    numbers.append(float(gdal.OGR_F_GetFieldAsInteger64(feature, index)))
                    return
                if kind == "real":
                    if not gdal.OGR_F_IsFieldSetAndNotNull(feature, index):
                        null_count += 1
                        return
                    value = float(gdal.OGR_F_GetFieldAsDouble(feature, index))
                    if not math.isfinite(value):
                        null_count += 1
                        return
                    numbers.append(value)
                    return
                if kind == "bool":
                    if not gdal.OGR_F_IsFieldSetAndNotNull(feature, index):
                        null_count += 1
                        return
                    text = "true" if gdal.OGR_F_GetFieldAsInteger(feature, index) else "false"
                else:
                    text = _text_from_feature(gdal, feature, index)
                    if text is None:
                        null_count += 1
                        return
                counter[text] += 1
                length = len(text)
                if min_len is None or length < min_len:
                    min_len = length
                if length > max_len:
                    max_len = length
                if kind != "bool":
                    parsed = _try_numeric_float(text)
                    if parsed is not None:
                        numbers.append(parsed)

            _for_each_source_feature(gdal, layer, cancel, consume)
            packed_numbers = np.frombuffer(numbers, dtype=np.float64).copy() if numbers else np.empty(0, dtype=np.float64)
            return {
                "total": total,
                "nullCount": null_count,
                "numbers": packed_numbers,
                "counter": counter,
                "minLength": 0 if min_len is None else min_len,
                "maxLength": max_len,
                "asInt": as_int,
                "textual": kind in ("text", "bool"),
            }
    finally:
        gdal.GDALClose(dataset)


def _pack_from_scan(scan, field_name, field_aliases, edit_revision):
    numbers = scan["numbers"]
    base = _empty_stats(field_name, field_aliases, edit_revision)
    base["totalCount"] = scan["total"]
    base["nullCount"] = scan["nullCount"]
    base["count"] = scan["total"] - scan["nullCount"]
    base["numericCount"] = int(numbers.size)
    if scan["textual"]:
        counter = scan["counter"]
        base["uniqueCount"] = len(counter)
        base["minLength"] = scan["minLength"]
        base["maxLength"] = scan["maxLength"]
        _apply_numeric_metrics(base, _numeric_metrics(numbers))
        if scan["nullCount"]:
            counter[None] = scan["nullCount"]
        categories = {
            "pairs": counter.most_common(50),
            "valueUnique": base["uniqueCount"],
            "categoryUnique": len(counter),
            "nullCount": scan["nullCount"],
        }
    else:
        metrics = _numeric_metrics(numbers)
        base["uniqueCount"] = metrics["unique"] if metrics else 0
        _apply_numeric_metrics(base, metrics)
        categories = _top_numeric_pairs(numbers, scan["nullCount"], scan["asInt"])
    return {"base": base, "numbers": numbers, "categories": categories}


def _fast_column_pack(owner, target, field_name, field_aliases, deltas, cancel):
    _check_cancel(cancel)
    gdal = _bind_ogr_attr()
    if gdal is None:
        return None
    key = _column_cache_key(owner, target, field_name, deltas)
    cached = _cache_get(_STATS_LOCK, _STATS_CACHE, key)
    if cached is not None:
        return cached
    scan = _scan_column_values(gdal, target, field_name, cancel)
    if _source_signature(target) != key[-1]:
        raise ValueError("统计期间数据源已变化，请刷新属性表")
    packed = _pack_from_scan(scan, field_name, field_aliases, deltas[3])
    stored = packed
    numbers = packed["numbers"]
    if numbers is not None and int(numbers.size) > _MAX_CACHED_NUMBERS:
        stored = {"base": packed["base"], "numbers": None, "categories": packed["categories"]}
    _cache_put(_STATS_LOCK, _STATS_CACHE, key, stored, _MAX_STATS_CACHE)
    return packed


def _summary_payload(groups, group_field, value_field, summary_type, limit, total_records, edit_revision):
    sorted_keys = sorted(groups, key=lambda key: (key is None, key or ""))
    truncated = len(sorted_keys) > limit
    rows = []
    for g_label in sorted_keys[:limit]:
        row_count, num_count, s_val, min_v, max_v = groups[g_label]
        if summary_type == "count":
            val = row_count
        elif num_count == 0:
            val = None
        elif summary_type == "sum":
            val = round(s_val, 6)
        elif summary_type == "avg":
            val = round(s_val / num_count, 6)
        elif summary_type == "min":
            val = round(min_v, 6)
        else:
            val = round(max_v, 6)
        label = "(空值)" if g_label is None else "(空值)（文本）" if g_label == "(空值)" and None in groups else g_label
        rows.append({"group": label, "count": row_count, "numericCount": num_count, "value": val})
    return {
        "groupField": group_field,
        "valueField": value_field,
        "summaryType": summary_type,
        "totalRecords": total_records,
        "totalGroups": len(sorted_keys),
        "truncated": truncated,
        "rows": rows,
        "editRevision": edit_revision,
    }


def _summary_cell(gdal, feature, index, kind):
    if index is None or not gdal.OGR_F_IsFieldSetAndNotNull(feature, index):
        return None
    if kind == "int":
        return int(gdal.OGR_F_GetFieldAsInteger64(feature, index))
    if kind == "real":
        value = float(gdal.OGR_F_GetFieldAsDouble(feature, index))
        return value if math.isfinite(value) else None
    if kind == "bool":
        return bool(gdal.OGR_F_GetFieldAsInteger(feature, index))
    raw = gdal.OGR_F_GetFieldAsString(feature, index)
    return raw.decode("utf-8", errors="replace") if raw is not None else ""


def _group_label(value):
    if value is None:
        return None
    if isinstance(value, str):
        return value
    return format_cell_text(value)


def _scan_summary_values(gdal, target, group_field, value_field, cancel):
    dataset, layer = _open_attr_layer(gdal, target["path"], target["layer"])
    try:
        with _quiet_ogr(gdal):
            names = [group_field] if not value_field or value_field == group_field else [group_field, value_field]
            found = _prepare_kept_fields(gdal, layer, names)
            for name in names:
                if name not in found:
                    raise ValueError(f"字段“{name}”不存在")
            group_index, group_type, group_subtype = found[group_field]
            group_kind = _field_kind(group_type, group_subtype)
            if value_field and value_field != group_field:
                value_index, value_type, value_subtype = found[value_field]
                value_kind = _field_kind(value_type, value_subtype)
            elif value_field:
                value_index, value_kind = group_index, group_kind
            else:
                value_index, value_kind = None, None
            groups = {}
            total = 0

            def consume(feature):
                nonlocal total
                total += 1
                raw_group = _summary_cell(gdal, feature, group_index, group_kind)
                label = _group_label(raw_group)
                acc = groups.get(label)
                if acc is None:
                    acc = [0, 0, 0.0, None, None]
                    groups[label] = acc
                acc[0] += 1
                if value_index is None:
                    return
                raw_value = raw_group if value_index == group_index else _summary_cell(gdal, feature, value_index, value_kind)
                if raw_value is None or isinstance(raw_value, bool):
                    return
                if isinstance(raw_value, (int, float)):
                    number = float(raw_value)
                    if not math.isfinite(number):
                        return
                else:
                    number = _try_numeric_float(raw_value)
                    if number is None:
                        return
                acc[1] += 1
                acc[2] += number
                if acc[3] is None or number < acc[3]:
                    acc[3] = number
                if acc[4] is None or number > acc[4]:
                    acc[4] = number

            _for_each_source_feature(gdal, layer, cancel, consume)
            return groups, total
    finally:
        gdal.GDALClose(dataset)


def _fast_summarize(owner, target, group_field, value_field, deltas, cancel):
    _check_cancel(cancel)
    gdal = _bind_ogr_attr()
    if gdal is None:
        return None
    session = target.get("session")
    key = (
        owner,
        str(target.get("path") or ""),
        target.get("layer") or "",
        group_field,
        value_field or "",
        session["id"] if session else None,
        deltas[3],
        _source_signature(target),
    )
    cached = _cache_get(_SUMMARY_LOCK, _SUMMARY_CACHE, key)
    if cached is not None:
        return cached
    scanned = _scan_summary_values(gdal, target, group_field, value_field, cancel)
    if _source_signature(target) != key[-1]:
        raise ValueError("统计期间数据源已变化，请刷新属性表")
    if len(scanned[0]) <= 20000:
        _cache_put(_SUMMARY_LOCK, _SUMMARY_CACHE, key, scanned, _MAX_SUMMARY_CACHE)
    return scanned


def browse_statistics(owner, principal, payload, cancel=None):
    """Compute column statistics, numeric histogram bins, and top-N categorical frequency distribution."""
    if not isinstance(payload, dict):
        raise ValueError("统计请求参数无效")
    target = _resolve_target(owner, principal, payload)
    field_name = str(payload.get("field") or "").strip()
    if not field_name or len(field_name) > 250:
        raise ValueError("请指定有效的统计字段")
    selected_fids = _valid_fids_list(payload.get("selectedFids"))
    include_dist = bool(payload.get("includeDistribution", False))
    bins = payload.get("bins", 10)
    if isinstance(bins, bool) or not isinstance(bins, int) or not (2 <= bins <= 50):
        raise ValueError("直方图分组数应在 2 至 50 之间")
    top_n = payload.get("topN", 20)
    if isinstance(top_n, bool) or not isinstance(top_n, int) or not (5 <= top_n <= 50):
        raise ValueError("分类最大展示数应在 5 至 50 之间")

    schema_fields, field_aliases = _target_schema_meta(target)
    if field_name not in schema_fields and field_name != "__fid__":
        raise ValueError(f"字段“{field_name}”不存在")

    deltas = _source_deltas(target, cancel=cancel)

    def _scan(sig):
        if target["mode"] != "inline" and selected_fids is None and not (deltas[0] or deltas[1] or deltas[2]):
            packed = _fast_column_pack(owner, target, field_name, field_aliases, deltas, sig)
            if packed is not None:
                return _stats_from_packed(packed, include_dist, bins, top_n)
        total_count = 0
        null_count = 0
        numeric_values = []
        cat_counts = Counter()
        min_len = None
        max_len = 0
        read_fields = [] if field_name == "__fid__" else [field_name]
        for fid_str, props in _iter_target_rows(
            target, fields=read_fields, selected_fids=selected_fids, deltas=deltas, cancel=sig, strict_eof=True
        ):
            total_count += 1
            val = (int(fid_str) if _FID_RE.fullmatch(fid_str) else fid_str) if field_name == "__fid__" else (props or {}).get(field_name)
            if val is None or (isinstance(val, float) and not math.isfinite(val)):
                null_count += 1
                continue
            text = format_cell_text(val)
            cat_counts[text] += 1
            if min_len is None or len(text) < min_len:
                min_len = len(text)
            if len(text) > max_len:
                max_len = len(text)
            num = _try_numeric_float(val)
            if num is not None:
                numeric_values.append(num)

        non_null_count = total_count - null_count
        if selected_fids is not None and total_count != len(selected_fids):
            raise ValueError("部分选中记录已失效，请刷新选中集")
        unique_count = len(cat_counts)
        is_numeric = bool(numeric_values)

        out = {
            "field": field_name,
            "fieldAlias": field_aliases.get(field_name, ""),
            "totalCount": total_count,
            "count": non_null_count,
            "numericCount": len(numeric_values),
            "nullCount": null_count,
            "uniqueCount": unique_count,
            "isNumeric": bool(is_numeric),
            "min": None,
            "max": None,
            "sum": None,
            "mean": None,
            "median": None,
            "stdDev": None,
            "variance": None,
            "minLength": min_len if min_len is not None else 0,
            "maxLength": max_len,
            "histogram": None,
            "categories": None,
            "editRevision": deltas[3],
        }
        if is_numeric and numeric_values:
            min_v = min(numeric_values)
            max_v = max(numeric_values)
            sum_v = sum(numeric_values)
            mean_v = statistics.mean(numeric_values)
            median_v = statistics.median(numeric_values)
            var_v = statistics.variance(numeric_values) if len(numeric_values) > 1 else 0.0
            std_v = math.sqrt(var_v)
            if not all(math.isfinite(value) for value in (sum_v, mean_v, median_v, var_v)):
                raise ValueError("数值范围超出统计精度")
            out.update({
                "min": round(min_v, 6),
                "max": round(max_v, 6),
                "sum": round(sum_v, 6),
                "mean": round(mean_v, 6),
                "median": round(median_v, 6),
                "stdDev": round(std_v, 6),
                "variance": round(var_v, 6),
            })
            if include_dist:
                if min_v == max_v:
                    hist_bins = [min_v, max_v + 1.0]
                    hist_counts = [len(numeric_values)]
                    bin_width = 1.0
                else:
                    bin_width = (max_v - min_v) / bins
                    hist_bins = [min_v + i * bin_width for i in range(bins + 1)]
                    hist_counts = [0] * bins
                    for v in numeric_values:
                        idx = int((v - min_v) / bin_width)
                        if idx >= bins:
                            idx = bins - 1
                        elif idx < 0:
                            idx = 0
                        hist_counts[idx] += 1
                out["histogram"] = {
                    "bins": [round(x, 6) for x in hist_bins],
                    "counts": hist_counts,
                    "binWidth": round(bin_width, 6),
                    "minValue": round(min_v, 6),
                    "maxValue": round(max_v, 6),
                    "totalCount": len(numeric_values),
                }
        if include_dist:
            if null_count:
                cat_counts[None] = null_count
            most_common = cat_counts.most_common(top_n)
            out["categories"] = {
                "labels": ["(空值)" if k is None else "(空值)（文本）" if k == "(空值)" and null_count else k
                           for k, _ in most_common],
                "counts": [c for _, c in most_common],
                "totalCount": total_count,
                "uniqueCount": len(cat_counts),
            }
        return out

    return _scan(cancel)


def summarize_by_field(owner, principal, payload, cancel=None):
    """Group-by aggregation (count/sum/avg/min/max) on one group field and optional value field."""
    if not isinstance(payload, dict):
        raise ValueError("汇总请求参数无效")
    target = _resolve_target(owner, principal, payload)
    group_field = str(payload.get("groupField") or "").strip()
    value_field = str(payload.get("valueField") or "").strip()
    summary_type = str(payload.get("summaryType") or "count").strip().lower()
    if not group_field or len(group_field) > 250:
        raise ValueError("请选择有效的分组字段")
    if summary_type not in ("count", "sum", "avg", "min", "max"):
        raise ValueError("汇总方式必须为 count、sum、avg、min 或 max")
    if summary_type != "count" and not value_field:
        raise ValueError("选择总和、平均值或极值汇总时，请指定数值字段")
    limit = payload.get("limit", 2000)
    if isinstance(limit, bool) or not isinstance(limit, int) or not (10 <= limit <= 5000):
        raise ValueError("汇总预览行数限制应在 10 至 5000 之间")

    schema_fields, _ = _target_schema_meta(target)
    if group_field not in schema_fields:
        raise ValueError(f"分组字段“{group_field}”不存在")
    if value_field and value_field not in schema_fields:
        raise ValueError(f"值字段“{value_field}”不存在")

    selected_fids = _valid_fids_list(payload.get("selectedFids"))
    deltas = _source_deltas(target, cancel=cancel)
    needed_fields = [group_field] + ([value_field] if value_field and value_field != group_field else [])

    def _aggregate(sig):
        if target["mode"] != "inline" and selected_fids is None and not (deltas[0] or deltas[1] or deltas[2]):
            scanned = _fast_summarize(owner, target, group_field, value_field, deltas, sig)
            if scanned is not None:
                groups, total_records = scanned
                return _summary_payload(
                    groups, group_field, value_field, summary_type, limit, total_records, deltas[3],
                )
        # Single O(N) streaming accumulator per group
        groups = {}
        total_records = 0
        for _, props in _iter_target_rows(
            target, fields=needed_fields, selected_fids=selected_fids, deltas=deltas, cancel=sig, strict_eof=True
        ):
            total_records += 1
            raw_g = (props or {}).get(group_field)
            g_label = None if raw_g is None else format_cell_text(raw_g)
            acc = groups.get(g_label)
            if acc is None:
                acc = [0, 0, 0.0, None, None]  # row_count, num_count, sum, min, max
                groups[g_label] = acc
            acc[0] += 1
            if value_field:
                num = _try_numeric_float((props or {}).get(value_field))
                if num is not None:
                    acc[1] += 1
                    acc[2] += num
                    if acc[3] is None or num < acc[3]:
                        acc[3] = num
                    if acc[4] is None or num > acc[4]:
                        acc[4] = num

        if selected_fids is not None and total_records != len(selected_fids):
            raise ValueError("部分选中记录已失效，请刷新选中集")
        return _summary_payload(groups, group_field, value_field, summary_type, limit, total_records, deltas[3])

    return _aggregate(cancel)


def _coerce_calculated_number(field_schema, value):
    if not math.isfinite(value):
        raise ValueError("几何计算结果不是有限数值")
    field_type = field_schema["type"]
    if field_type in ("Integer", "Integer64"):
        return _coerce_edit_value(field_schema, str(round(value)))
    digits = field_schema.get("precision")
    if not isinstance(digits, int) or not 1 <= digits <= 12:
        digits = 6
    if field_type == "Real":
        return round(value, digits)
    return _coerce_edit_value(field_schema, f"{value:.6f}".rstrip("0").rstrip(".") or "0")


def _draft_geometry_rows(session, revision, fids, cancel):
    """The compact snapshot has attributes and change flags, but no WKB."""
    from edit_sessions import EDITOR, require

    rows = {}
    for start in range(0, len(fids), 64):
        _check_cancel(cancel)
        batch = fids[start:start + 64]
        response = EDITOR._native(session, "records", fids=batch, selection_cancel=cancel)
        require(response["revision"] == revision, "REVISION_MISMATCH", "计算期间编辑版本已变化，请重试", 409)
        rows.update((str(row["fid"]), row["wkbHex"]) for row in response["rows"])
    return rows


def compute_geometry_values(owner, session, revision, payload, cancel=None):
    """Measure original or draft source geometry, then build one EditCore calculation."""
    from shapely import from_wkb
    from shapely.errors import GEOSException
    from edit_sessions import EditError, require

    field_name = payload.get("field")
    info = session["info"]
    field = next((f for f in info["schema"] if f["name"] == field_name), None)
    require(field and not field.get("readonly"), "FIELD_READONLY", "目标字段不可编辑")
    require(info.get("canUpdate") and info.get("spatial"), "CAPABILITY_DENIED", "当前图层不支持修改几何属性")
    require(field.get("type") in ("Integer", "Integer64", "Real", "String") and field.get("subtype") != "Boolean",
            "FIELD_TYPE_UNSUPPORTED", "请选择数值或文本字段")

    calc_type = payload.get("calcType")
    dimensions = {"area": 2, "perimeter": 2, "length": 1, "start_x": 1, "start_y": 1, "end_x": 1, "end_y": 1}
    coordinate_types = ("centroid_x", "centroid_y", "start_x", "start_y", "end_x", "end_y")
    if calc_type not in (*dimensions, *coordinate_types):
        raise ValueError("不支持的几何计算类型")
    area_unit = payload.get("areaUnit", "square_meters")
    length_unit = payload.get("lengthUnit", "meters")
    if area_unit not in _AREA_FACTORS or length_unit not in (*_LENGTH_FACTORS, "degrees"):
        raise ValueError("不支持所选的面积或长度单位")
    crs_mode = payload.get("crsMode", "wgs84_geodesic")
    if crs_mode not in ("wgs84_geodesic", "layer", "projected_epsg"):
        raise ValueError("不支持的计算坐标系模式")
    epsg = payload.get("epsg")
    if crs_mode == "projected_epsg" and (type(epsg) is not int or not 1 <= epsg <= 999999):
        raise ValueError("请输入有效的投影坐标系 EPSG 编号")
    wants_degrees = length_unit == "degrees" and calc_type in ("perimeter", "length")
    if wants_degrees and crs_mode != "wgs84_geodesic":
        raise ValueError("角度长度只支持 WGS84 坐标")

    selected = _valid_fids_list(payload.get("fids"))
    if selected == []:
        raise ValueError("请选择至少一条记录")
    preview_only = payload.get("previewOnly") is True
    if not preview_only:
        count_hint = info.get("count")
        too_many = (selected is not None and len(selected) > 50000) or (
            selected is None and isinstance(count_hint, (int, float)) and not isinstance(count_hint, bool) and count_hint > 50000
        )
        if too_many:
            raise ValueError("单次几何计算最多处理 50,000 条记录，请分批选择后再计算")
    if selected is not None and preview_only:
        selected = selected[:25]
    changed_geometry = set()
    modified, deleted, added, _ = _load_edit_deltas(
        session, revision, cancel=cancel, geometry_changes=changed_geometry
    )
    if selected is not None:
        changed_geometry.intersection_update(selected)
    drafts = _draft_geometry_rows(session, revision, sorted(changed_geometry), cancel)
    added_props = dict(added)

    gdal = _bind_ogr_attr()
    if gdal is None:
        raise EditError("GDAL_UNAVAILABLE", "当前环境缺少 GDAL 原生库，无法计算几何", 503)
    with GDAL_WORK.job("interactive", owner, epoch=payload.get("epoch"), wait=25, cancel=cancel) as signal:
        dataset = gdal.GDALOpenEx(os.fsencode(session["path"]), 0x04, None, None, None)
        if not dataset:
            raise ValueError("无法打开几何计算的数据源")
        source_srs = target_srs = transform = None
        try:
            layer = gdal.GDALDatasetGetLayerByName(dataset, session["layer"].encode("utf-8"))
            if not layer:
                raise ValueError("在数据源中找不到当前图层")
            if selected is None and not preview_only:
                layer_count = int(gdal.OGR_L_GetFeatureCount(layer, 0))
                if layer_count > 50000:
                    raise ValueError("单次几何计算最多处理 50,000 条记录，请分批选择后再计算")
            raw_srs = gdal.OGR_L_GetSpatialRef(layer)
            if not raw_srs:
                raise ValueError("源图层缺少坐标系定义，无法计算几何")
            srs_name = gdal.OSRGetName(raw_srs) or b""
            if srs_name.lower().startswith(b"undefined"):
                raise ValueError("源图层的坐标系未定义，无法计算几何")
            source_srs = gdal.OSRClone(raw_srs)
            if not source_srs:
                raise ValueError("无法读取源坐标系定义")
            gdal.OSRSetAxisMappingStrategy(source_srs, 0)
            if crs_mode == "layer":
                target_srs = source_srs
            else:
                target_srs = spatial_selection._spatial_srs(gdal, epsg if crs_mode == "projected_epsg" else 4326)
            projected = bool(gdal.OSRIsProjected(target_srs))
            if crs_mode == "projected_epsg" and not projected:
                raise ValueError(f"EPSG:{epsg} 不是平面投影坐标系")
            if not projected and not gdal.OSRIsGeographic(target_srs):
                raise ValueError("计算坐标系必须是地理或投影坐标系")
            transform = spatial_selection._spatial_transform(gdal, source_srs, target_srs)
            linear_unit = gdal.OSRGetLinearUnits(target_srs, None) if projected else 1.0
            if not math.isfinite(linear_unit) or linear_unit <= 0:
                raise ValueError("投影坐标系的线性单位无效")

            definition = gdal.OGR_L_GetLayerDefn(layer)
            field_indexes = {
                gdal.OGR_Fld_GetNameRef(gdal.OGR_FD_GetFieldDefn(definition, index)): index
                for index in range(gdal.OGR_FD_GetFieldCount(definition))
            }
            field_key = field_name.encode("utf-8")
            if field_key not in field_indexes:
                raise ValueError("目标字段结构已变化，请刷新图层")
            field_index = field_indexes[field_key]
            fd = gdal.OGR_FD_GetFieldDefn(definition, field_index)
            field_spec = [(field_index, field_name, gdal.OGR_Fld_GetType(fd), gdal.OGR_Fld_GetSubType(fd))]
            ignored = [b"OGR_STYLE", *(name for name in field_indexes if name and name != field_key)]
            ignore_arg = (ctypes.c_char_p * (len(ignored) + 1))(*ignored, None)
            gdal.OGR_L_SetIgnoredFields(layer, ignore_arg)

            def measure(geometry):
                if not geometry or gdal.OGR_G_IsEmpty(geometry):
                    return None
                if calc_type in dimensions and gdal.OGR_G_GetDimension(geometry) != dimensions[calc_type]:
                    return None
                owned = False
                work = geometry
                boundary = None
                point = None
                try:
                    # Same CRS needs no clone and must not rewrite the feature geometry.
                    if transform is not None or not gdal.OGR_G_GetSpatialReference(geometry):
                        work = gdal.OGR_G_Clone(geometry)
                        if not work:
                            raise ValueError("无法读取源几何")
                        owned = True
                        if transform is not None and gdal.OGR_G_Transform(work, transform) != 0:
                            raise ValueError("无法将几何转换到计算坐标系")
                        gdal.OGR_G_AssignSpatialReference(work, target_srs)
                    if calc_type in ("centroid_x", "centroid_y"):
                        point = gdal.OGR_G_CreateGeometry(1)
                        if not point or gdal.OGR_G_Centroid(work, point) != 0 or gdal.OGR_G_IsEmpty(point):
                            raise ValueError("当前几何无法计算质心或端点坐标")
                        coord = gdal.OGR_G_GetX(point) if calc_type.endswith("_x") else gdal.OGR_G_GetY(point)
                        if not math.isfinite(coord):
                            return None
                        return coord
                    if calc_type in ("start_x", "start_y", "end_x", "end_y"):
                        size = gdal.OGR_G_WkbSize(work)
                        buffer = ctypes.create_string_buffer(size)
                        if gdal.OGR_G_ExportToWkb(work, 1, buffer) != 0:
                            raise ValueError("无法读取几何坐标")
                        try:
                            shape = from_wkb(buffer.raw)
                            segments = (shape,) if shape.geom_type == "LineString" else tuple(
                                part for part in getattr(shape, "geoms", ()) if part.geom_type == "LineString" and not part.is_empty
                            )
                            if not segments:
                                return None
                            coordinate = segments[0].coords[0] if calc_type.startswith("start") else segments[-1].coords[-1]
                            return coordinate[0 if calc_type.endswith("_x") else 1]
                        except (GEOSException, ValueError) as exc:
                            raise ValueError("当前几何无法计算质心或端点坐标") from exc
                    if calc_type == "perimeter":
                        boundary = gdal.OGR_G_Boundary(work)
                        if not boundary:
                            raise ValueError("无法提取面边界以计算周长")
                        gdal.OGR_G_AssignSpatialReference(boundary, target_srs)
                    gdal.CPLErrorReset()
                    if calc_type == "area":
                        result = (gdal.OGR_G_Area(work) * linear_unit ** 2 if projected
                                  else gdal.OGR_G_GeodesicArea(work)) * _AREA_FACTORS[area_unit]
                    else:
                        linear = boundary or work
                        if wants_degrees:
                            result = gdal.OGR_G_Length(linear)
                        else:
                            result = (gdal.OGR_G_Length(linear) * linear_unit if projected
                                      else gdal.OGR_G_GeodesicLength(linear)) * _LENGTH_FACTORS[length_unit]
                    if result < 0 or gdal.CPLGetLastErrorType() >= 3:
                        raise ValueError("当前几何无法完成所选量测")
                    return result
                finally:
                    if boundary:
                        gdal.OGR_G_DestroyGeometry(boundary)
                    if point:
                        gdal.OGR_G_DestroyGeometry(point)
                    if owned:
                        gdal.OGR_G_DestroyGeometry(work)

            values = {}
            preview = []
            visited = skipped = 0

            def add_result(fid, feature):
                nonlocal visited, skipped
                visited += 1
                if not preview_only and visited > 50000:
                    raise ValueError("单次几何计算最多处理 50,000 条记录，请分批选择后再计算")
                props = modified.get(fid) or added_props.get(fid)
                if props is None and feature:
                    props = _read_feature_props(gdal, feature, field_spec)
                draft_geometry = ctypes.c_void_p()
                try:
                    if fid in drafts:
                        wkb_hex = drafts[fid]
                        if wkb_hex:
                            raw_wkb = bytes.fromhex(wkb_hex)
                            if gdal.OGR_G_CreateFromWkb(raw_wkb, source_srs, ctypes.byref(draft_geometry), len(raw_wkb)) != 0 or not draft_geometry:
                                raise ValueError("当前编辑草稿的几何无法读取")
                        geometry = draft_geometry
                    else:
                        geometry = gdal.OGR_F_GetGeometryRef(feature) if feature else None
                    value = measure(geometry)
                finally:
                    if draft_geometry:
                        gdal.OGR_G_DestroyGeometry(draft_geometry)
                if value is None:
                    skipped += 1
                    return
                value = _coerce_calculated_number(field, value)
                values[fid] = {field_name: value}
                if len(preview) < 25:
                    preview.append({"fid": fid, "before": (props or {}).get(field_name), "after": value})

            with _quiet_ogr(gdal):
                if selected is not None:
                    for fid in selected:
                        _check_cancel(signal)
                        if fid in deleted or fid in drafts:
                            add_result(fid, None)
                        else:
                            feature = gdal.OGR_L_GetFeature(layer, int(fid)) if _FID_RE.fullmatch(fid) else None
                            try:
                                add_result(fid, feature)
                            finally:
                                if feature:
                                    gdal.OGR_F_Destroy(feature)
                else:
                    gdal.OGR_L_ResetReading(layer)
                    while not preview_only or visited < 25:
                        _check_cancel(signal)
                        gdal.CPLErrorReset()
                        feature = gdal.OGR_L_GetNextFeature(layer)
                        if not feature:
                            if gdal.CPLGetLastErrorType() >= 3:
                                raise ValueError("读取源几何时遇到底层驱动错误")
                            break
                        try:
                            fid = str(gdal.OGR_F_GetFID(feature))
                            if fid not in deleted:
                                add_result(fid, feature)
                        finally:
                            gdal.OGR_F_Destroy(feature)
                    for fid in added_props:
                        _check_cancel(signal)
                        if preview_only and visited >= 25:
                            break
                        add_result(fid, None)

                return {"fids": list(values), "valuesByFid": values, "preview": preview,
                        "count": visited, "skipped": skipped}
        finally:
            if transform:
                gdal.OCTDestroyCoordinateTransformation(transform)
            if target_srs and target_srs != source_srs:
                gdal.OSRDestroySpatialReference(target_srs)
            if source_srs:
                gdal.OSRDestroySpatialReference(source_srs)
            gdal.GDALClose(dataset)

