"""Read-only deep layer properties inspector across all ZEROGIS data sources.

Never performs full-table feature scans, pixel-level raster scans, or
credential decryption. Source datasets and GDB directories remain strictly
unmodified.
"""
from __future__ import annotations

import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import data_catalog
import data_transfer
import gdal_bridge
import layer_sources

MAX_SCAN_ENTRIES = 2000
MAX_FIELDS = 500
MAX_BANDS = 64
MAX_META_KEYS = 40
_SECRET_KEY_RE = re.compile(r"(password|passwd|pwd|secret|token|apikey|api_key|cookie|auth|credential)", re.IGNORECASE)
_SIDE_SHP_EXTS = (".shp", ".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx", ".qix", ".fix", ".shp.xml")


def _safe_text(val, limit=240):
    if val is None:
        return ""
    return str(val)[:limit]


def _sanitize_url(raw):
    text = _safe_text(raw, 1024).strip()
    if not text:
        return ""
    try:
        parts = urlsplit(text)
    except ValueError:
        return text[:200]
    if not parts.scheme and not parts.netloc:
        return text
    netloc = parts.netloc
    if "@" in netloc:
        netloc = netloc.split("@", 1)[1]
    query = ""
    if parts.query:
        cleaned = []
        for k, v in parse_qsl(parts.query, keep_blank_values=True):
            cleaned.append((k, "***" if _SECRET_KEY_RE.search(k) else v))
        query = urlencode(cleaned, doseq=True)
    return urlunsplit((parts.scheme, netloc, parts.path, query, ""))


def _sanitize_obj(obj, depth=0):
    if depth > 4:
        return None
    if isinstance(obj, dict):
        out = {}
        for k, v in list(obj.items())[:MAX_META_KEYS]:
            ks = _safe_text(k, 80)
            if _SECRET_KEY_RE.search(ks):
                continue
            if "url" in ks.lower() or "endpoint" in ks.lower() or "href" in ks.lower():
                if isinstance(v, str):
                    out[ks] = _sanitize_url(v)
                    continue
            out[ks] = _sanitize_obj(v, depth + 1)
        return out
    if isinstance(obj, list):
        return [_sanitize_obj(item, depth + 1) for item in obj[:50]]
    if isinstance(obj, (int, float, bool)) or obj is None:
        return obj
    return _safe_text(obj, 300)


def _crs_details(raw):
    base = data_catalog._crs(raw)
    projjson = raw.get("projjson") if isinstance(raw, dict) else {}
    if not isinstance(projjson, dict):
        projjson = {}
    crs_type = _safe_text(projjson.get("type"), 60)
    datum_obj = projjson.get("datum") if isinstance(projjson.get("datum"), dict) else {}
    ellipsoid_obj = datum_obj.get("ellipsoid") if isinstance(datum_obj.get("ellipsoid"), dict) else {}
    cs_obj = projjson.get("coordinate_system") if isinstance(projjson.get("coordinate_system"), dict) else {}
    axes = cs_obj.get("axis") if isinstance(cs_obj.get("axis"), list) else []
    axis_units = []
    for axis in axes[:3]:
        if isinstance(axis, dict) and axis.get("unit"):
            u = axis["unit"]
            axis_units.append(_safe_text(u.get("name") if isinstance(u, dict) else u, 40))
    unit = axis_units[0] if axis_units else ""
    is_geo = crs_type == "GeographicCRS" or cs_obj.get("subtype") == "ellipsoidal"
    is_proj = crs_type == "ProjectedCRS" or cs_obj.get("subtype") == "Cartesian"
    return {
        **base,
        "type": crs_type,
        "datum": _safe_text(datum_obj.get("name"), 120),
        "ellipsoid": _safe_text(ellipsoid_obj.get("name"), 120),
        "units": unit,
        "isGeographic": bool(is_geo),
        "isProjected": bool(is_proj),
    }


def _storage_summary(source: Path):
    if source.is_dir():
        total = 0
        count = 0
        incomplete = False
        stack = [source]
        while stack:
            cur = stack.pop()
            try:
                with os.scandir(cur) as it:
                    for entry in it:
                        count += 1
                        if count > MAX_SCAN_ENTRIES:
                            incomplete = True
                            break
                        if entry.is_file(follow_symlinks=False):
                            try:
                                total += entry.stat(follow_symlinks=False).st_size
                            except OSError:
                                pass
                        elif entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
            except OSError:
                incomplete = True
            if incomplete:
                break
        return {
            "kind": "directory",
            "bytes": total,
            "fileCount": min(count, MAX_SCAN_ENTRIES),
            "scanIncomplete": incomplete,
            "sidecars": [],
            "encodingHint": "",
        }
    try:
        file_bytes = source.stat().st_size
    except OSError:
        file_bytes = 0
    sidecars = []
    encoding_hint = ""
    if source.suffix.lower() == ".shp":
        stem = source.with_suffix("")
        for ext in _SIDE_SHP_EXTS:
            cand = Path(str(stem) + ext)
            if cand.is_file():
                try:
                    sz = cand.stat().st_size
                except OSError:
                    sz = 0
                sidecars.append({"name": cand.name, "ext": ext, "bytes": sz})
                if ext == ".cpg" and sz <= 64:
                    try:
                        encoding_hint = cand.read_bytes().decode("utf-8", errors="replace").strip()[:40]
                    except OSError:
                        pass
    return {
        "kind": "file",
        "bytes": file_bytes,
        "fileCount": 1 + max(0, len(sidecars) - 1),
        "scanIncomplete": False,
        "sidecars": sidecars,
        "encodingHint": encoding_hint,
    }


def _inspect_gpkg_headers(source: Path, target_layer: str):
    info = {"contents": None, "spatialIndex": False, "vctSource": None, "srsList": []}
    if source.suffix.lower() != ".gpkg" or not source.is_file():
        return info
    uri = f"file:{source.as_posix()}?mode=ro"
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=3.0)) as conn:
            conn.row_factory = sqlite3.Row
            tables = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')").fetchall()
            }
            if "gpkg_contents" in tables:
                rows = conn.execute(
                    "SELECT table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id "
                    "FROM gpkg_contents"
                ).fetchall()
                chosen = None
                if target_layer:
                    chosen = next((dict(r) for r in rows if r["table_name"] == target_layer), None)
                if not chosen and len(rows) == 1:
                    chosen = dict(rows[0])
                if chosen:
                    info["contents"] = {
                        "tableName": _safe_text(chosen.get("table_name"), 120),
                        "dataType": _safe_text(chosen.get("data_type"), 40),
                        "identifier": _safe_text(chosen.get("identifier"), 120),
                        "description": _safe_text(chosen.get("description"), 300),
                        "lastChange": _safe_text(chosen.get("last_change"), 60),
                        "srsId": chosen.get("srs_id"),
                        "bounds": [chosen.get("min_x"), chosen.get("min_y"), chosen.get("max_x"), chosen.get("max_y")],
                    }
            if target_layer:
                prefix = f"rtree_{target_layer}_"
                info["spatialIndex"] = any(name.startswith(prefix) for name in tables)
            if "zerogis_vct_sources" in tables:
                vcols = {
                    r[1]
                    for r in conn.execute('PRAGMA table_info("zerogis_vct_sources")').fetchall()
                }
                vrow = None
                if target_layer and "table_name" in vcols and "layer_name" in vcols:
                    vrow = conn.execute(
                        'SELECT * FROM "zerogis_vct_sources" WHERE table_name = ? OR layer_name = ? LIMIT 1',
                        (target_layer, target_layer),
                    ).fetchone()
                elif target_layer and "layer_name" in vcols:
                    vrow = conn.execute(
                        'SELECT * FROM "zerogis_vct_sources" WHERE layer_name = ? LIMIT 1',
                        (target_layer,),
                    ).fetchone()
                elif target_layer and "table_name" in vcols:
                    vrow = conn.execute(
                        'SELECT * FROM "zerogis_vct_sources" WHERE table_name = ? LIMIT 1',
                        (target_layer,),
                    ).fetchone()
                if not vrow:
                    vrow = conn.execute('SELECT * FROM "zerogis_vct_sources" LIMIT 1').fetchone()
                if vrow:
                    info["vctSource"] = _sanitize_obj(dict(vrow))
    except sqlite3.Error:
        pass
    return info


def _inspect_raster(source: Path):
    storage = _storage_summary(source)
    raw = gdal_bridge.text_json("gdalinfo.exe", "-json", str(source), timeout=35, limit=4 * 1024 * 1024)
    size = raw.get("size") or [None, None]
    gt = raw.get("geoTransform") if isinstance(raw.get("geoTransform"), list) else []
    bands = []
    for item in (raw.get("bands") or ())[:MAX_BANDS]:
        if not isinstance(item, dict):
            continue
        meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        flat_meta = meta.get("") if isinstance(meta.get(""), dict) else meta
        cached_stats = {}
        for sk in ("STATISTICS_MINIMUM", "STATISTICS_MAXIMUM", "STATISTICS_MEAN", "STATISTICS_STDDEV"):
            if sk in flat_meta:
                cached_stats[sk] = _safe_text(flat_meta[sk], 60)
        bands.append({
            "band": item.get("band"),
            "description": _safe_text(item.get("description"), 120),
            "dataType": _safe_text(item.get("type"), 40),
            "colorInterpretation": _safe_text(item.get("colorInterpretation"), 40),
            "noDataValue": item.get("noDataValue"),
            "block": item.get("block") if isinstance(item.get("block"), list) else [],
            "overviewsCount": len(item.get("overviews") or ()),
            "cachedStats": cached_stats,
        })
    md = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}
    img_struct = md.get("IMAGE_STRUCTURE") if isinstance(md.get("IMAGE_STRUCTURE"), dict) else {}
    default_md = md.get("") if isinstance(md.get(""), dict) else {}
    corners = raw.get("cornerCoordinates") if isinstance(raw.get("cornerCoordinates"), dict) else {}
    wgs84_bbox = _extract_wgs84_bbox(raw.get("wgs84Extent"))
    files = [_safe_text(f, 300) for f in (raw.get("files") or ())[:20]]
    return {
        "ok": True,
        "datasetType": "raster",
        "path": str(source),
        "format": source.suffix.lower().lstrip("."),
        "driver": _safe_text(raw.get("driverShortName"), 60),
        "driverLongName": _safe_text(raw.get("driverLongName"), 120),
        "readOnly": True,
        "storage": storage,
        "crs": _crs_details(raw.get("coordinateSystem")),
        "raster": {
            "width": size[0] if len(size) > 0 else None,
            "height": size[1] if len(size) > 1 else None,
            "bandCount": len(raw.get("bands") or ()),
            "geoTransform": gt[:6],
            "originX": gt[0] if len(gt) > 0 else None,
            "originY": gt[3] if len(gt) > 3 else None,
            "pixelSizeX": gt[1] if len(gt) > 1 else None,
            "pixelSizeY": gt[5] if len(gt) > 5 else None,
            "rotationX": gt[2] if len(gt) > 2 else None,
            "rotationY": gt[4] if len(gt) > 4 else None,
            "areaOrPoint": _safe_text(default_md.get("AREA_OR_POINT"), 40),
            "compression": _safe_text(img_struct.get("COMPRESSION"), 40),
            "interleave": _safe_text(img_struct.get("INTERLEAVE"), 40),
            "layout": _safe_text(img_struct.get("LAYOUT"), 40),
            "corners": {k: corners.get(k) for k in ("upperLeft", "lowerLeft", "lowerRight", "upperRight", "center") if k in corners},
            "wgs84Bounds": wgs84_bbox,
            "bands": bands,
            "files": files,
            "metadata": _sanitize_obj({k: v for k, v in default_md.items() if k != "AREA_OR_POINT"}),
        },
    }


def _extract_wgs84_bbox(geojson_poly):
    if not isinstance(geojson_poly, dict):
        return None
    coords = geojson_poly.get("coordinates")
    xs, ys = [], []

    def walk(node):
        if isinstance(node, list) and node:
            if isinstance(node[0], (int, float)):
                if len(node) >= 2:
                    xs.append(float(node[0]))
                    ys.append(float(node[1]))
            else:
                for sub in node:
                    walk(sub)

    walk(coords)
    if not xs or not ys:
        return None
    return [min(xs), min(ys), max(xs), max(ys)]


def _inspect_vector(source: Path, layer_name: str):
    storage = _storage_summary(source)
    target = str(layer_name or "").strip()
    payload = None
    if target and not target.startswith("-"):
        try:
            payload = gdal_bridge.text_json(
                "ogrinfo.exe", "-ro", "-so", "-json", "-nocount", "-noextent",
                str(source), target, timeout=35, limit=6 * 1024 * 1024,
            )
        except ValueError:
            payload = None
    if not payload or not payload.get("layers"):
        payload = gdal_bridge.text_json(
            "ogrinfo.exe", "-ro", "-so", "-al", "-json", "-nocount", "-noextent",
            str(source), timeout=45, limit=7 * 1024 * 1024,
        )
    layers = payload.get("layers") or []
    chosen = None
    if target:
        chosen = next((item for item in layers if item.get("name") == target), None)
    if not chosen and layers:
        chosen = layers[0]
    if not chosen:
        raise ValueError("未在数据源中找到可检查的图层")

    geom_fields = chosen.get("geometryFields") or []
    gf0 = geom_fields[0] if geom_fields and isinstance(geom_fields[0], dict) else {}
    geom_type = _safe_text(gf0.get("type") or "", 80)
    is_table = (not geom_fields) or (geom_type.lower() in ("none", "unknown", "no geometry"))
    fields = []
    for idx, field in enumerate((chosen.get("fields") or [])[:MAX_FIELDS]):
        if not isinstance(field, dict):
            continue
        fields.append({
            "index": idx,
            "name": _safe_text(field.get("name"), 128),
            "alias": _safe_text(field.get("alias") or field.get("alternativeName") or "", 128),
            "type": _safe_text(field.get("type"), 60),
            "subType": _safe_text(field.get("subType"), 60),
            "width": field.get("width"),
            "precision": field.get("precision"),
            "nullable": field.get("nullable"),
            "unique": field.get("uniqueConstraint"),
            "defaultValue": _safe_text(field.get("defaultValue"), 120),
        })

    domains_raw = payload.get("domains")
    domain_names = sorted(str(k)[:100] for k in domains_raw.keys())[:50] if isinstance(domains_raw, dict) else []
    rels_raw = payload.get("relationships")
    if isinstance(rels_raw, dict):
        rel_names = sorted(str(k)[:100] for k in rels_raw.keys())[:50]
    elif isinstance(rels_raw, list):
        rel_names = [str(r.get("name") or "")[:100] for r in rels_raw[:50] if isinstance(r, dict)]
    else:
        rel_names = []

    gpkg_info = _inspect_gpkg_headers(source, _safe_text(chosen.get("name"), 120))
    return {
        "ok": True,
        "datasetType": "table" if is_table else "vector",
        "path": str(source),
        "format": source.suffix.lower().lstrip("."),
        "driver": _safe_text(payload.get("driverShortName"), 60),
        "driverLongName": _safe_text(payload.get("driverLongName"), 120),
        "readOnly": True,
        "storage": storage,
        "crs": _crs_details(gf0.get("coordinateSystem")),
        "vector": {
            "layerName": _safe_text(chosen.get("name"), 160),
            "layerCount": len(layers),
            "geometryType": "None (纯属性表)" if is_table else geom_type,
            "geometryColumn": _safe_text(gf0.get("name") or "", 100),
            "geometryNullable": gf0.get("nullable"),
            "fidColumn": _safe_text(chosen.get("fidColumnName") or "", 100),
            "fieldCount": len(chosen.get("fields") or []),
            "fields": fields,
            "domains": domain_names,
            "relationships": rel_names,
            "layerMetadata": _sanitize_obj(chosen.get("metadata")),
            "gpkg": gpkg_info,
        },
    }


def _inspect_service_descriptor(owner_account: str, descriptor_path: str):
    canonical = Path(descriptor_path).resolve()
    if not canonical.name.lower().endswith(".gwsource.json") or not canonical.is_file():
        raise ValueError("服务来源描述符无效或不存在")
    account_key = layer_sources.account_key(owner_account)
    try:
        rel_key = canonical.relative_to(layer_sources.root()).parts[0]
    except (ValueError, IndexError):
        raise ValueError("服务来源不在当前连接库目录内") from None
    if rel_key != account_key:
        raise ValueError("当前账号无权查看该服务图层来源")
    layer_sources.validate({"path": str(canonical), "accountKey": account_key})
    spec = layer_sources._json_file(canonical)
    profile = layer_sources._profile(account_key, spec["profile"])
    catalog = layer_sources._json_file(profile / "catalog.json")
    item = next((x for x in catalog.get("items", []) if x.get("id") == spec.get("item")), None)
    if not item:
        raise ValueError("服务图层条目已不可用")
    meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    service_type = _safe_text(catalog.get("type"), 40)
    endpoint = _sanitize_url(
        catalog.get("url")
        or catalog.get("endpoint")
        or meta.get("url")
        or meta.get("resourceUrl")
        or ""
    )
    sanitized_catalog = _sanitize_obj({
        k: v for k, v in catalog.items() if k not in ("items",)
    })
    sanitized_item = _sanitize_obj(item)
    return {
        "descriptorPath": str(canonical),
        "descriptorBytes": canonical.stat().st_size if canonical.is_file() else 0,
        "serviceType": service_type,
        "driver": f"{service_type.upper()} 连接",
        "profileId": _safe_text(spec.get("profile"), 64),
        "profileTitle": _safe_text(catalog.get("title") or catalog.get("name") or service_type.upper(), 160),
        "itemId": _safe_text(item.get("id"), 120),
        "itemName": _safe_text(item.get("name"), 160),
        "itemTitle": _safe_text(item.get("title") or item.get("name"), 160),
        "endpoint": endpoint,
        "crs": _safe_text(meta.get("crs") or meta.get("srs") or "", 80),
        "bounds": meta.get("bounds") if isinstance(meta.get("bounds"), list) else None,
        "minZoom": meta.get("minZoom"),
        "maxZoom": meta.get("maxZoom"),
        "imageFormat": _safe_text(meta.get("format") or "", 60),
        "matrixSet": _safe_text(meta.get("matrixSet") or "", 80),
        "kind": _safe_text(meta.get("kind") or ("vector" if service_type in ("database", "wfs", "arcsde") else "raster"), 40),
        "catalogSummary": sanitized_catalog,
        "itemMetadata": sanitized_item.get("metadata") if isinstance(sanitized_item, dict) else {},
    }


def inspect(owner_account: str, *, path: str = "", layer_name: str = "", source_descriptor: str = ""):
    """Inspect read-only deep layer metadata for vector, table, raster, VCT, or service sources."""
    src_text = str(path or "").strip()
    desc_text = str(source_descriptor or "").strip()

    service_info = None
    if desc_text:
        service_info = _inspect_service_descriptor(owner_account, desc_text)
    elif src_text.lower().endswith(".gwsource.json"):
        service_info = _inspect_service_descriptor(owner_account, src_text)

    if service_info and (not src_text or Path(src_text).resolve() == Path(service_info["descriptorPath"]).resolve()):
        crs_text = service_info.get("crs") or ""
        return {
            "ok": True,
            "datasetType": "service-" + (service_info.get("kind") or "raster"),
            "path": service_info["descriptorPath"],
            "format": "gwsource.json",
            "driver": service_info["driver"],
            "driverLongName": f"ZEROGIS {service_info['serviceType'].upper()} 远程图层描述符",
            "readOnly": True,
            "storage": {
                "kind": "service",
                "bytes": service_info["descriptorBytes"],
                "fileCount": 1,
                "scanIncomplete": False,
                "sidecars": [],
                "encodingHint": "",
            },
            "crs": {
                "known": bool(crs_text),
                "authority": "EPSG" if crs_text.upper().startswith("EPSG:") else "",
                "code": int(crs_text.split(":", 1)[1]) if crs_text.upper().startswith("EPSG:") and crs_text.split(":", 1)[1].isdecimal() else None,
                "name": crs_text,
                "wkt": "",
                "type": "",
                "datum": "",
                "ellipsoid": "",
                "units": "",
                "isGeographic": False,
                "isProjected": False,
            },
            "service": service_info,
        }

    source = data_transfer._safe_source(src_text)
    suffix = source.suffix.lower()
    if suffix in {".vct", ".xml"}:
        import vct_import
        described = vct_import.describe(str(source))
        layers = described.get("layers") or []
        chosen = next((l for l in layers if l.get("name") == layer_name), layers[0] if layers else None)
        result = {
            "ok": True,
            "datasetType": "vector",
            "path": str(source),
            "format": suffix.lstrip("."),
            "driver": _safe_text(described.get("driver"), 80),
            "driverLongName": "GB/T 17798 地球空间数据交换格式 (VCT)",
            "readOnly": True,
            "storage": _storage_summary(source),
            "crs": {
                "known": bool((described.get("crs") or {}).get("name")),
                "authority": (described.get("crs") or {}).get("authority") or "",
                "code": (described.get("crs") or {}).get("code"),
                "name": (described.get("crs") or {}).get("name") or "",
                "wkt": "",
                "type": "",
                "datum": "",
                "ellipsoid": "",
                "units": "",
                "isGeographic": False,
                "isProjected": False,
            },
            "vector": {
                "layerName": _safe_text((chosen or {}).get("name") or layer_name, 160),
                "layerCount": len(layers),
                "geometryType": _safe_text((chosen or {}).get("geometry"), 80),
                "geometryColumn": "GEOM",
                "geometryNullable": True,
                "fidColumn": "",
                "fieldCount": len((chosen or {}).get("fields") or []),
                "fields": [
                    {
                        "index": idx,
                        "name": _safe_text(f.get("name"), 128),
                        "alias": "",
                        "type": _safe_text(f.get("type"), 60),
                        "subType": "",
                        "width": None,
                        "precision": None,
                        "nullable": True,
                        "unique": False,
                        "defaultValue": "",
                    }
                    for idx, f in enumerate(((chosen or {}).get("fields") or [])[:MAX_FIELDS])
                ],
                "domains": [],
                "relationships": [],
                "layerMetadata": {"featureCode": _safe_text((chosen or {}).get("featureCode"), 60)} if chosen else {},
                "gpkg": {"contents": None, "spatialIndex": False, "vctSource": None, "srsList": []},
            },
        }
    elif suffix in gdal_bridge.RASTER_EXT:
        result = _inspect_raster(source)
    else:
        result = _inspect_vector(source, layer_name)

    if service_info:
        result["service"] = service_info
    return result
