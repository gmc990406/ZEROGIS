"""Create, inspect, manage, and export all supported GIS datasets,
including ArcGIS .gdb (OpenFileGDB), .mdb (Personal Geodatabase / PGeo),
and Feature Dataset (要素数据集) hierarchies.
"""
from __future__ import annotations

import csv
import ctypes
import json
import os
import re
import shutil
import sqlite3
import struct
import tempfile
from pathlib import Path
from typing import Any

import gdal_bridge

try:
    import pyodbc
except Exception:
    pyodbc = None

try:
    import openpyxl
except Exception:
    openpyxl = None


VECTOR_FORMATS: dict[str, dict[str, Any]] = {
    "gdb": {
        "label": "ArcGIS 文件地理数据库 (*.gdb)",
        "ext": ".gdb",
        "driver": "OpenFileGDB",
        "container": True,
        "supportsFeatureDataset": True,
        "category": "arcgis",
    },
    "mdb": {
        "label": "ArcGIS 个人地理数据库 (*.mdb)",
        "ext": ".mdb",
        "driver": "PGeo",
        "container": True,
        "supportsFeatureDataset": True,
        "category": "arcgis",
    },
    "gpkg": {
        "label": "GeoPackage 空间数据库 (*.gpkg)",
        "ext": ".gpkg",
        "driver": "GPKG",
        "container": True,
        "supportsFeatureDataset": False,
        "category": "vector",
    },
    "shp": {
        "label": "ESRI Shapefile (*.shp)",
        "ext": ".shp",
        "driver": "ESRI Shapefile",
        "container": False,
        "category": "vector",
    },
    "geojson": {
        "label": "GeoJSON (*.geojson)",
        "ext": ".geojson",
        "driver": "GeoJSON",
        "container": False,
        "category": "vector",
    },
    "vct": {
        "label": "国家标准矢量交换格式 VCT (*.vct)",
        "ext": ".vct",
        "driver": "VCT",
        "container": False,
        "category": "vector",
    },
    "fgb": {
        "label": "FlatGeobuf (*.fgb)",
        "ext": ".fgb",
        "driver": "FlatGeobuf",
        "container": False,
        "category": "vector",
    },
    "sqlite": {
        "label": "SQLite / SpatiaLite (*.sqlite)",
        "ext": ".sqlite",
        "driver": "SQLite",
        "container": True,
        "supportsFeatureDataset": False,
        "category": "vector",
    },
    "kml": {
        "label": "Google Earth KML (*.kml)",
        "ext": ".kml",
        "driver": "LIBKML",
        "container": False,
        "category": "vector",
    },
    "tab": {
        "label": "MapInfo TAB (*.tab)",
        "ext": ".tab",
        "driver": "MapInfo File",
        "container": False,
        "category": "vector",
    },
    "dxf": {
        "label": "AutoCAD DXF (*.dxf)",
        "ext": ".dxf",
        "driver": "DXF",
        "container": False,
        "category": "vector",
    },
    "gml": {
        "label": "OGC GML (*.gml)",
        "ext": ".gml",
        "driver": "GML",
        "container": False,
        "category": "vector",
    },
    "csv": {
        "label": "CSV 表格 (*.csv)",
        "ext": ".csv",
        "driver": "CSV",
        "container": False,
        "category": "table",
    },
    "xlsx": {
        "label": "Excel 工作簿 (*.xlsx)",
        "ext": ".xlsx",
        "driver": "XLSX",
        "container": False,
        "category": "table",
    },
}

RASTER_FORMATS: dict[str, dict[str, Any]] = {
    "tif": {"label": "GeoTIFF (*.tif)", "ext": ".tif", "driver": "GTiff"},
    "img": {"label": "ERDAS Imagine (*.img)", "ext": ".img", "driver": "HFA"},
    "jp2": {"label": "JPEG2000 (*.jp2)", "ext": ".jp2", "driver": "JP2OpenJPEG"},
    "gpkg": {"label": "GeoPackage 栅格 (*.gpkg)", "ext": ".gpkg", "driver": "GPKG"},
}

CRS_WKT_MAP: dict[str, str] = {
    "EPSG:4326": 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]',
    "EPSG:4490": 'GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",DATUM["D_China_2000",SPHEROID["CGCS2000",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]',
    "EPSG:3857": 'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]',
    "EPSG:4547": 'PROJCS["CGCS2000_3_Degree_GK_CM_114E",GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",DATUM["D_China_2000",SPHEROID["CGCS2000",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Gauss_Kruger"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",114.0],PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]',
    "EPSG:4549": 'PROJCS["CGCS2000_3_Degree_GK_CM_120E",GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",DATUM["D_China_2000",SPHEROID["CGCS2000",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Gauss_Kruger"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",120.0],PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]',
}

_WIN_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
_SAFE_IDENT_RE = re.compile(r"[^A-Za-z0-9_\u4e00-\u9fff]+")
_GDB_EMPTY_FD_FILE = ".gw_feature_datasets.json"


def _validate_abs_path(raw: str) -> Path:
    s = str(raw or "").strip()
    if not s or not _WIN_DRIVE_RE.match(s) or any(ord(c) < 32 for c in s):
        raise ValueError("请指定有效的本机绝对路径（例如 D:\\data\\output.gdb）")
    p = Path(s).resolve()
    if not p.name or p.name in {".", ".."}:
        raise ValueError("目标名称无效")
    return p


def _sanitize_layer_name(raw: str, fallback: str = "layer_1") -> str:
    s = _SAFE_IDENT_RE.sub("_", str(raw or "").strip()).strip("_")
    if not s:
        s = fallback
    if s[0].isdigit():
        s = "L_" + s
    return s[:60]


def _normalize_crs(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return "EPSG:4490"
    if s.isdigit():
        return f"EPSG:{s}"
    return s


def _normalize_fields(raw_fields: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_fields, list):
        return [{"name": "NAME", "type": "String", "width": 100}]
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw_fields:
        if not isinstance(item, dict):
            continue
        name = _sanitize_layer_name(item.get("name", ""), "")
        if not name or name.upper() in {"OBJECTID", "FID", "SHAPE", "GEOM", "OGC_FID"}:
            continue
        key = name.lower()
        if key in seen:
            continue
        seen.add(key)
        ftype = str(item.get("type") or "String").strip()
        if ftype not in {"String", "Integer", "Integer64", "Real", "Date", "DateTime"}:
            ftype = "String"
        try:
            width = int(item.get("width") or (100 if ftype == "String" else 0))
        except Exception:
            width = 100 if ftype == "String" else 0
        width = max(0, min(width, 255 if ftype == "String" else 32))
        out.append({"name": name, "type": ftype, "width": width})
    return out


# ─── ESRI Shapefile Binary Geometry Encoder for ArcGIS Personal Geodatabase (.mdb) ───

def _ring_area_signed(coords: list[tuple[float, float]]) -> float:
    area = 0.0
    n = len(coords)
    for i in range(n - 1):
        area += (coords[i][0] * coords[i + 1][1]) - (coords[i + 1][0] * coords[i][1])
    return area * 0.5


def _ensure_ring_closed(ring: list[Any]) -> list[tuple[float, float]]:
    pts = [(float(c[0]), float(c[1])) for c in ring if isinstance(c, (list, tuple)) and len(c) >= 2]
    if len(pts) < 3:
        return []
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    return pts


def _bbox_of_points(pts: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


def _encode_pgeo_shape(geom: dict[str, Any] | None) -> tuple[bytes | None, tuple[float, float, float, float] | None]:
    if not isinstance(geom, dict):
        return None, None
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if not gtype or coords is None:
        return None, None

    if gtype == "Point":
        if not isinstance(coords, (list, tuple)) or len(coords) < 2:
            return None, None
        x, y = float(coords[0]), float(coords[1])
        return struct.pack("<idd", 1, x, y), (x, y, x, y)

    if gtype == "MultiPoint":
        pts = [(float(c[0]), float(c[1])) for c in coords if isinstance(c, (list, tuple)) and len(c) >= 2]
        if not pts:
            return None, None
        bb = _bbox_of_points(pts)
        buf = bytearray(struct.pack("<iddddi", 8, bb[0], bb[1], bb[2], bb[3], len(pts)))
        for x, y in pts:
            buf.extend(struct.pack("<dd", x, y))
        return bytes(buf), bb

    if gtype in ("LineString", "MultiLineString"):
        lines_raw = [coords] if gtype == "LineString" else coords
        parts: list[int] = []
        pts: list[tuple[float, float]] = []
        for line in lines_raw or []:
            lpts = [(float(c[0]), float(c[1])) for c in line if isinstance(c, (list, tuple)) and len(c) >= 2]
            if len(lpts) >= 2:
                parts.append(len(pts))
                pts.extend(lpts)
        if not pts:
            return None, None
        bb = _bbox_of_points(pts)
        buf = bytearray(struct.pack("<iddddii", 3, bb[0], bb[1], bb[2], bb[3], len(parts), len(pts)))
        for idx in parts:
            buf.extend(struct.pack("<i", idx))
        for x, y in pts:
            buf.extend(struct.pack("<dd", x, y))
        return bytes(buf), bb

    if gtype in ("Polygon", "MultiPolygon"):
        polys_raw = [coords] if gtype == "Polygon" else coords
        parts = []
        pts = []
        for poly in polys_raw or []:
            for r_idx, ring in enumerate(poly or []):
                rpts = _ensure_ring_closed(ring)
                if len(rpts) < 4:
                    continue
                area = _ring_area_signed(rpts)
                if r_idx == 0 and area > 0:
                    rpts.reverse()
                elif r_idx > 0 and area < 0:
                    rpts.reverse()
                parts.append(len(pts))
                pts.extend(rpts)
        if not pts:
            return None, None
        bb = _bbox_of_points(pts)
        buf = bytearray(struct.pack("<iddddii", 5, bb[0], bb[1], bb[2], bb[3], len(parts), len(pts)))
        for idx in parts:
            buf.extend(struct.pack("<i", idx))
        for x, y in pts:
            buf.extend(struct.pack("<dd", x, y))
        return bytes(buf), bb

    return None, None


def _pgeo_shape_type_code(gtype: str) -> int:
    g = str(gtype or "").lower()
    if "multipoint" in g:
        return 8
    if "point" in g:
        return 1
    if "line" in g:
        return 3
    if "polygon" in g:
        return 5
    return 0


def _pgeo_code_to_name(code: int) -> str:
    return {1: "Point", 3: "LineString", 5: "Polygon", 8: "MultiPoint"}.get(int(code or 0), "None")


def _create_empty_access_mdb(path: Path) -> None:
    if os.name != "nt":
        raise ValueError("创建 ArcGIS Personal Geodatabase (.mdb) 仅支持 Windows 系统")
    if pyodbc is None:
        raise ValueError("当前 Python 运行环境缺少 pyodbc，无法创建或写入 .mdb 数据库")
    path.parent.mkdir(parents=True, exist_ok=True)
    odbccp32 = ctypes.windll.odbccp32
    odbccp32.SQLConfigDataSourceW.argtypes = [ctypes.c_void_p, ctypes.c_ushort, ctypes.c_wchar_p, ctypes.c_void_p]
    odbccp32.SQLConfigDataSourceW.restype = ctypes.c_int
    buf = ctypes.create_unicode_buffer(f'CREATE_DB="{str(path)}" General\0\0')
    ok = odbccp32.SQLConfigDataSourceW(None, 1, "Microsoft Access Driver (*.mdb, *.accdb)", buf)
    if not ok or not path.is_file():
        raise ValueError("未能通过 Microsoft Access ODBC 驱动创建 .mdb 数据库，请确认已安装 Access Database Engine")


def _ensure_pgeo_system_tables(conn: Any) -> None:
    cur = conn.cursor()
    existing = {row.table_name.lower() for row in cur.tables(tableType="TABLE")}
    if "gdb_spatialrefs" not in existing:
        cur.execute(
            "CREATE TABLE GDB_SpatialRefs ("
            "SRID AUTOINCREMENT PRIMARY KEY, SRTEXT MEMO, "
            "FalseX DOUBLE, FalseY DOUBLE, XYUnits DOUBLE, "
            "FalseZ DOUBLE, ZUnits DOUBLE, FalseM DOUBLE, MUnits DOUBLE)"
        )
    if "gdb_featuredataset" not in existing:
        cur.execute(
            "CREATE TABLE GDB_FeatureDataset ("
            "ID AUTOINCREMENT PRIMARY KEY, Name TEXT(160), SRID LONG, CRS TEXT(64))"
        )
    if "gdb_geomcolumns" not in existing:
        cur.execute(
            "CREATE TABLE GDB_GeomColumns ("
            "TableName TEXT(160), FieldName TEXT(32), ShapeType LONG, "
            "ExtentLeft DOUBLE, ExtentBottom DOUBLE, ExtentRight DOUBLE, ExtentTop DOUBLE, "
            "IdxGridSize DOUBLE, IdxGridSize2 DOUBLE, IdxGridSize3 DOUBLE, "
            "SRID LONG, HasZ BIT, HasM BIT)"
        )
    if "gdb_objectclasses" not in existing:
        cur.execute(
            "CREATE TABLE GDB_ObjectClasses ("
            "ID AUTOINCREMENT PRIMARY KEY, Name TEXT(160), AliasName TEXT(160), "
            "ModelName TEXT(160), CLSID TEXT(38), EXTCLSID TEXT(38), "
            "EXTPROPS LONGBINARY, SubtypeField TEXT(32), FeatureDatasetID LONG)"
        )
    conn.commit()


def _access_col_sql(ftype: str, width: int) -> str:
    if ftype in ("Integer", "Integer64"):
        return "LONG"
    if ftype == "Real":
        return "DOUBLE"
    if ftype in ("Date", "DateTime"):
        return "DATETIME"
    w = max(1, min(width or 100, 255))
    return f"TEXT({w})" if w <= 255 else "MEMO"


def _resolve_esri_wkt(crs: str) -> str:
    key = crs.strip().upper()
    if key in CRS_WKT_MAP:
        return CRS_WKT_MAP[key]
    if gdal_bridge.available():
        try:
            out = gdal_bridge.run("gdalsrsinfo.exe", "-o", "wkt_esri", key, timeout=10)
            txt = (out.decode("utf-8", "replace") if isinstance(out, bytes) else str(out)).strip()
            if txt and (txt.startswith("GEOGCS[") or txt.startswith("PROJCS[")):
                return " ".join(txt.split())
        except Exception:
            pass
    return CRS_WKT_MAP["EPSG:4490"]


def _ensure_pgeo_srid(cur: Any, crs: str) -> int:
    wkt = _resolve_esri_wkt(crs)
    cur.execute(
        "INSERT INTO GDB_SpatialRefs (SRTEXT, FalseX, FalseY, XYUnits, FalseZ, ZUnits, FalseM, MUnits) "
        "VALUES (?, -400, -400, 1000000000, -100000, 10000, -100000, 10000)",
        (wkt,),
    )
    cur.execute("SELECT MAX(SRID) FROM GDB_SpatialRefs")
    return int(cur.fetchone()[0])


def _ensure_pgeo_feature_dataset(conn: Any, ds_name: str, crs: str) -> int:
    cur = conn.cursor()
    name = _sanitize_layer_name(ds_name, "FeatureDataset")
    cur.execute("SELECT ID FROM GDB_FeatureDataset WHERE Name = ?", (name,))
    row = cur.fetchone()
    if row:
        return int(row[0])
    srid = _ensure_pgeo_srid(cur, crs)
    cur.execute("INSERT INTO GDB_FeatureDataset (Name, SRID, CRS) VALUES (?, ?, ?)", (name, srid, crs))
    cur.execute("SELECT MAX(ID) FROM GDB_FeatureDataset")
    ds_id = int(cur.fetchone()[0])
    conn.commit()
    return ds_id


def _write_pgeo_layer(
    mdb_path: Path,
    layer_name: str,
    geom_type: str,
    crs: str,
    fields: list[dict[str, Any]],
    features: list[dict[str, Any]],
    overwrite_layer: bool = False,
    feature_dataset: str = "",
) -> dict[str, Any]:
    if not mdb_path.exists():
        _create_empty_access_mdb(mdb_path)
    conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(mdb_path)};")
    try:
        _ensure_pgeo_system_tables(conn)
        cur = conn.cursor()
        existing = {row.table_name.lower() for row in cur.tables(tableType="TABLE")}
        lname = _sanitize_layer_name(layer_name, "FeatureClass")
        if lname.lower() in existing:
            if not overwrite_layer:
                raise FileExistsError(f"MDB 数据库中已存在同名表或要素类：{lname}")
            cur.execute(f"DROP TABLE [{lname}]")
            cur.execute("DELETE FROM GDB_GeomColumns WHERE TableName = ?", (lname,))
            cur.execute("DELETE FROM GDB_ObjectClasses WHERE Name = ?", (lname,))
            conn.commit()

        ds_id = None
        if feature_dataset:
            ds_id = _ensure_pgeo_feature_dataset(conn, feature_dataset, crs)

        shape_code = _pgeo_shape_type_code(geom_type)
        has_geom = shape_code != 0
        cols_ddl = ["[OBJECTID] AUTOINCREMENT PRIMARY KEY"]
        if has_geom:
            cols_ddl.append("[Shape] LONGBINARY")
        safe_fields: list[dict[str, Any]] = []
        used_cols = {"objectid", "shape"}
        for f in fields:
            cn = _sanitize_layer_name(f["name"], "")
            if not cn or cn.lower() in used_cols:
                continue
            used_cols.add(cn.lower())
            cols_ddl.append(f"[{cn}] {_access_col_sql(f['type'], f.get('width', 100))}")
            safe_fields.append({"name": cn, "orig": f.get("orig", f["name"]), "type": f["type"]})
        cur.execute(f"CREATE TABLE [{lname}] ({', '.join(cols_ddl)})")

        ext = [float("inf"), float("inf"), float("-inf"), float("-inf")]
        if features:
            col_names = (["[Shape]"] if has_geom else []) + [f"[{f['name']}]" for f in safe_fields]
            placeholders = ", ".join(["?"] * len(col_names))
            insert_sql = f"INSERT INTO [{lname}] ({', '.join(col_names)}) VALUES ({placeholders})"
            for feat in features:
                props = feat.get("properties") or {}
                row_vals: list[Any] = []
                if has_geom:
                    blob, bb = _encode_pgeo_shape(feat.get("geometry"))
                    row_vals.append(pyodbc.Binary(blob) if blob else None)
                    if bb:
                        ext[0] = min(ext[0], bb[0])
                        ext[1] = min(ext[1], bb[1])
                        ext[2] = max(ext[2], bb[2])
                        ext[3] = max(ext[3], bb[3])
                for f in safe_fields:
                    val = props.get(f["orig"])
                    if val is None or val == "":
                        row_vals.append(None)
                    elif f["type"] in ("Integer", "Integer64"):
                        try:
                            row_vals.append(int(float(val)))
                        except Exception:
                            row_vals.append(None)
                    elif f["type"] == "Real":
                        try:
                            row_vals.append(float(val))
                        except Exception:
                            row_vals.append(None)
                    else:
                        row_vals.append(str(val)[:255])
                cur.execute(insert_sql, row_vals)

        if has_geom:
            srid = _ensure_pgeo_srid(cur, crs)
            if ext[0] == float("inf"):
                ext = [0.0, 0.0, 0.0, 0.0]
            cur.execute(
                "INSERT INTO GDB_GeomColumns "
                "(TableName, FieldName, ShapeType, ExtentLeft, ExtentBottom, ExtentRight, ExtentTop, "
                "IdxGridSize, IdxGridSize2, IdxGridSize3, SRID, HasZ, HasM) "
                "VALUES (?, 'Shape', ?, ?, ?, ?, ?, 0, 0, 0, ?, 0, 0)",
                (lname, shape_code, ext[0], ext[1], ext[2], ext[3], srid),
            )
        cur.execute(
            "INSERT INTO GDB_ObjectClasses (Name, AliasName, FeatureDatasetID) VALUES (?, ?, ?)",
            (lname, lname, ds_id),
        )
        conn.commit()
        return {"layer": lname, "count": len(features), "featureDataset": feature_dataset}
    finally:
        conn.close()


# ─── GDB Empty Feature Dataset Registry (sidecar for empty datasets before first layer is added) ───

def _read_gdb_empty_fds(gdb_path: Path) -> list[dict[str, str]]:
    sidecar = gdb_path / _GDB_EMPTY_FD_FILE
    if not sidecar.is_file():
        return []
    try:
        arr = json.loads(sidecar.read_text(encoding="utf-8"))
        return [x for x in arr if isinstance(x, dict) and x.get("name")] if isinstance(arr, list) else []
    except Exception:
        return []


def _write_gdb_empty_fds(gdb_path: Path, items: list[dict[str, str]]) -> None:
    sidecar = gdb_path / _GDB_EMPTY_FD_FILE
    if not items:
        sidecar.unlink(missing_ok=True)
        return
    sidecar.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


# ─── GB/T 17798 VCT Writer ───

def _write_vct_file(
    vct_path: Path,
    layer_name: str,
    geom_type: str,
    crs: str,
    fields: list[dict[str, Any]],
    features: list[dict[str, Any]],
) -> dict[str, Any]:
    g = str(geom_type or "Polygon").lower()
    vct_kind = "Point" if "point" in g else "Line" if "line" in g else "Polygon"
    fcode = _sanitize_layer_name(layer_name, "LAYER").upper()[:16]
    tname = _sanitize_layer_name(layer_name, "LAYER")

    xs: list[float] = []
    ys: list[float] = []

    def _collect_xy(obj: Any) -> None:
        if isinstance(obj, (list, tuple)):
            if len(obj) >= 2 and isinstance(obj[0], (int, float)) and isinstance(obj[1], (int, float)):
                xs.append(float(obj[0]))
                ys.append(float(obj[1]))
            else:
                for sub in obj:
                    _collect_xy(sub)

    for ft in features:
        _collect_xy((ft.get("geometry") or {}).get("coordinates"))

    minx, miny = (min(xs), min(ys)) if xs else (0.0, 0.0)
    maxx, maxy = (max(xs), max(ys)) if xs else (0.0, 0.0)
    unit = "D" if crs.upper() in ("EPSG:4326", "EPSG:4490") else "M"
    cs_type = "D" if unit == "D" else "M"

    lines: list[str] = [
        "HeadBegin",
        "DataMark:CNSDTF-VCT",
        "Version:3.0",
        f"CoordinateSystemType:{cs_type}",
        "Dim:2",
        "XAxisDirection:E",
        "YAxisDirection:N",
        f"XYUnit:{unit}",
        "Spheroid:CGCS2000,6378137.0,298.257222101",
        "PrimeMeridian:Greenwich",
        "Projection:NONE" if unit == "D" else "Projection:Gauss-Kruger",
        f"MinX:{minx:.6f}",
        f"MinY:{miny:.6f}",
        f"MaxX:{maxx:.6f}",
        f"MaxY:{maxy:.6f}",
        "Separator:,",
        "HeadEnd",
        "FeatureCodeBegin",
        f"{fcode},{layer_name},{vct_kind},{tname}",
        "FeatureCodeEnd",
        "TableStructureBegin",
        f"{tname},{len(fields)}",
    ]
    for f in fields:
        ft = f["type"]
        if ft in ("Integer", "Integer64"):
            lines.append(f"{f['name']},Int,10")
        elif ft == "Real":
            lines.append(f"{f['name']},Float,16,6")
        elif ft in ("Date", "DateTime"):
            lines.append(f"{f['name']},Date")
        else:
            lines.append(f"{f['name']},Char,{max(1, min(int(f.get('width') or 100), 255))}")
    lines.append("TableStructureEnd")

    lines.append("PointBegin")
    if vct_kind == "Point":
        for idx, ft in enumerate(features, 1):
            geom = ft.get("geometry") or {}
            coords = geom.get("coordinates")
            pts = [coords] if geom.get("type") == "Point" else (coords if geom.get("type") == "MultiPoint" else [])
            if pts and isinstance(pts[0], (list, tuple)) and len(pts[0]) >= 2:
                lines.extend([str(idx), fcode, "1", "1", f"{float(pts[0][0]):.8f},{float(pts[0][1]):.8f}", "0"])
    lines.append("PointEnd")

    lines.append("LineBegin")
    if vct_kind == "Line":
        for idx, ft in enumerate(features, 1):
            geom = ft.get("geometry") or {}
            coords = geom.get("coordinates")
            lns = [coords] if geom.get("type") == "LineString" else (coords if geom.get("type") == "MultiLineString" else [])
            if lns and lns[0]:
                pts = lns[0]
                lines.extend([str(idx), fcode, "1", "1", "1", str(len(pts))])
                for p in pts:
                    lines.append(f"{float(p[0]):.8f},{float(p[1]):.8f}")
                lines.append("0")
    lines.append("LineEnd")

    lines.append("PolygonBegin")
    if vct_kind == "Polygon":
        for idx, ft in enumerate(features, 1):
            geom = ft.get("geometry") or {}
            coords = geom.get("coordinates")
            polys = [coords] if geom.get("type") == "Polygon" else (coords if geom.get("type") == "MultiPolygon" else [])
            if polys and polys[0] and polys[0][0]:
                ring = polys[0][0]
                cx = sum(float(p[0]) for p in ring) / len(ring)
                cy = sum(float(p[1]) for p in ring) / len(ring)
                lines.extend([str(idx), fcode, "1", "1", f"{cx:.8f},{cy:.8f}", "1", "11", str(len(ring))])
                for p in ring:
                    lines.append(f"{float(p[0]):.8f},{float(p[1]):.8f}")
                lines.append("0")
    lines.append("PolygonEnd")

    lines.append("AttributeBegin")
    lines.append(tname)
    for idx, ft in enumerate(features, 1):
        props = ft.get("properties") or {}
        vals = [str(idx)]
        for f in fields:
            v = props.get(f.get("orig", f["name"]))
            s = "" if v is None else str(v).replace(",", " ").replace("\r", " ").replace("\n", " ")
            vals.append(s)
        lines.append(",".join(vals))
    lines.append("TableEnd")
    lines.append("AttributeEnd")

    vct_path.parent.mkdir(parents=True, exist_ok=True)
    vct_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"layer": tname, "count": len(features)}


def _sample_geom_for_type(geom_type: str) -> dict[str, Any] | None:
    g = str(geom_type or "Polygon").lower()
    if g in ("none", "table"):
        return None
    if g == "multipoint":
        return {"type": "MultiPoint", "coordinates": [[0.0, 0.0]]}
    if g == "point":
        return {"type": "Point", "coordinates": [0.0, 0.0]}
    if g == "multilinestring":
        return {"type": "MultiLineString", "coordinates": [[[0.0, 0.0], [1.0, 1.0]]]}
    if g == "linestring":
        return {"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]}
    if g == "multipolygon":
        return {"type": "MultiPolygon", "coordinates": [[[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]]}
    return {"type": "Polygon", "coordinates": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]}


def _sample_prop_val(ftype: str) -> Any:
    if ftype in ("Integer", "Integer64"):
        return 0
    if ftype == "Real":
        return 0.0
    if ftype == "Date":
        return "2026-01-01"
    if ftype == "DateTime":
        return "2026-01-01T00:00:00"
    return "sample"


def _write_csv_file(csv_path: Path, fields: list[dict[str, Any]], features: list[dict[str, Any]]) -> None:
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow([fld["name"] for fld in fields])
        for ft in features:
            props = ft.get("properties") or {}
            w.writerow([props.get(fld.get("orig", fld["name"]), "") for fld in fields])


def _write_xlsx_file(xlsx_path: Path, layer_name: str, fields: list[dict[str, Any]], features: list[dict[str, Any]]) -> None:
    if openpyxl is None:
        raise ValueError("当前运行环境缺少 openpyxl，无法写出 Excel (.xlsx)")
    xlsx_path.parent.mkdir(parents=True, exist_ok=True)
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = _sanitize_layer_name(layer_name, "Sheet1")[:31]
    ws.append([fld["name"] for fld in fields])
    for ft in features:
        props = ft.get("properties") or {}
        ws.append([props.get(fld.get("orig", fld["name"]), "") for fld in fields])
    wb.save(str(xlsx_path))


def _ensure_ext(path: Path, ext: str) -> Path:
    if not ext:
        return path
    if path.suffix.lower() != ext.lower():
        return path.with_name(path.name + ext)
    return path


def _remove_target(path: Path) -> None:
    if path.is_dir():
        shutil.rmtree(str(path), ignore_errors=False)
    elif path.exists():
        path.unlink()
        ext = path.suffix.lower()
        if ext == ".shp":
            for side in (".dbf", ".shx", ".prj", ".cpg", ".qix"):
                sp = path.with_suffix(side)
                if sp.exists():
                    sp.unlink(missing_ok=True)
        elif ext in (".gpkg", ".sqlite", ".db"):
            for suffix in ("-wal", "-shm", "-journal"):
                sp = Path(str(path) + suffix)
                if sp.exists():
                    sp.unlink(missing_ok=True)


def create_feature_dataset(payload: dict[str, Any]) -> dict[str, Any]:
    """Create a Feature Dataset (要素数据集) inside an ArcGIS .gdb or .mdb."""
    db_path = _validate_abs_path(payload.get("databasePath") or "")
    ext = db_path.suffix.lower()
    if ext not in (".gdb", ".mdb"):
        raise ValueError("仅 ArcGIS 文件地理数据库 (.gdb) 和个人地理数据库 (.mdb) 支持创建要素数据集")
    if not db_path.exists():
        raise ValueError("目标数据库不存在")
    ds_name = _sanitize_layer_name(payload.get("name") or "", "")
    if not ds_name:
        raise ValueError("请输入有效的要素数据集名称")
    crs = _normalize_crs(payload.get("crs") or "EPSG:4490")

    if ext == ".mdb":
        if pyodbc is None:
            raise ValueError("当前环境缺少 pyodbc，无法操作 .mdb 数据库")
        conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(db_path)};")
        try:
            _ensure_pgeo_system_tables(conn)
            cur = conn.cursor()
            cur.execute("SELECT ID FROM GDB_FeatureDataset WHERE Name = ?", (ds_name,))
            if cur.fetchone():
                raise FileExistsError(f"数据库中已存在同名要素数据集：{ds_name}")
            _ensure_pgeo_feature_dataset(conn, ds_name, crs)
        finally:
            conn.close()
        return {"ok": True, "path": str(db_path), "name": ds_name, "crs": crs}

    existing_info = inspect_container(str(db_path))
    if any(fd["name"].lower() == ds_name.lower() for fd in existing_info.get("featureDatasets", [])):
        raise FileExistsError(f"数据库中已存在同名要素数据集：{ds_name}")
    fds = _read_gdb_empty_fds(db_path)
    fds.append({"name": ds_name, "crs": crs})
    _write_gdb_empty_fds(db_path, fds)
    return {"ok": True, "path": str(db_path), "name": ds_name, "crs": crs}


def create_dataset(payload: dict[str, Any]) -> dict[str, Any]:
    fmt = str(payload.get("format") or "").strip().lower()
    if fmt not in VECTOR_FORMATS:
        raise ValueError(f"不支持的数据格式：{fmt}")
    spec = VECTOR_FORMATS[fmt]
    target = _ensure_ext(_validate_abs_path(payload.get("outputPath") or ""), spec["ext"])
    is_container = bool(spec["container"])
    default_create_layer = not is_container
    create_layer = bool(payload.get("createLayer", default_create_layer))
    overwrite = bool(payload.get("overwrite", False))
    geom_type = str(payload.get("geometryType") or ("None" if spec["category"] == "table" else "Polygon")).strip()
    crs = _normalize_crs(payload.get("crs") or "EPSG:4490")
    layer_name = _sanitize_layer_name(payload.get("layerName") or target.stem, "Layer1")
    feature_dataset = _sanitize_layer_name(payload.get("featureDataset") or "", "") if payload.get("featureDataset") else ""
    fields = _normalize_fields(payload.get("fields"))

    target_exists = target.exists()
    if target_exists:
        if is_container and create_layer:
            pass
        elif overwrite:
            _remove_target(target)
            target_exists = False
        else:
            raise FileExistsError(f"目标路径已存在：{target.name}")

    target.parent.mkdir(parents=True, exist_ok=True)

    # 1. ArcGIS Personal Geodatabase (.mdb)
    if fmt == "mdb":
        if not target_exists:
            _create_empty_access_mdb(target)
            conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(target)};")
            try:
                _ensure_pgeo_system_tables(conn)
            finally:
                conn.close()
        created_layer = ""
        if create_layer:
            res = _write_pgeo_layer(
                target, layer_name, geom_type, crs, fields, [],
                overwrite_layer=overwrite, feature_dataset=feature_dataset,
            )
            created_layer = res["layer"]
        return {
            "ok": True,
            "format": fmt,
            "path": str(target),
            "layer": created_layer,
            "featureDataset": feature_dataset if create_layer else "",
            "crs": crs,
            "geometryType": geom_type if create_layer else "",
            "canLoad": bool(create_layer),
        }

    # 2. Pure CSV / XLSX / VCT
    if fmt == "csv":
        _write_csv_file(target, fields, [])
        return {"ok": True, "format": fmt, "path": str(target), "layer": target.stem, "crs": "", "geometryType": "None", "canLoad": True}
    if fmt == "xlsx":
        _write_xlsx_file(target, layer_name, fields, [])
        return {"ok": True, "format": fmt, "path": str(target), "layer": layer_name, "crs": "", "geometryType": "None", "canLoad": True}
    if fmt == "vct":
        _write_vct_file(target, layer_name, geom_type, crs, fields, [])
        return {"ok": True, "format": fmt, "path": str(target), "layer": layer_name, "crs": crs, "geometryType": geom_type, "canLoad": True}

    # 3. GDAL-backed formats (OpenFileGDB .gdb, GPKG, SHP, GeoJSON, FGB, SQLite, KML, TAB, DXF, GML)
    if not gdal_bridge.available():
        raise ValueError("GDAL 引擎不可用，无法创建空间数据")

    tmp_dir = Path(tempfile.mkdtemp(prefix="gw_create_"))
    try:
        sample_geom = _sample_geom_for_type(geom_type)
        sample_props = {f["name"]: _sample_prop_val(f["type"]) for f in fields}
        seed_fc = {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "geometry": sample_geom, "properties": sample_props}],
        }
        seed_path = tmp_dir / "seed.geojson"
        seed_path.write_text(json.dumps(seed_fc, ensure_ascii=False), encoding="utf-8")

        effective_layer = layer_name if create_layer else "__gw_init_empty__"
        args = ["-f", spec["driver"]]
        if target_exists and is_container:
            args.append("-update")
            if overwrite:
                args.append("-overwrite")
        if fmt == "shp":
            args.extend(["-lco", "ENCODING=UTF-8"])
        elif fmt == "geojson":
            args.extend(["-lco", "RFC7946=YES"])
        if fmt == "gdb" and create_layer and feature_dataset and geom_type != "None":
            args.extend(["-lco", f"FEATURE_DATASET={feature_dataset}"])

        nlt_map = {
            "Point": "POINT",
            "MultiPoint": "MULTIPOINT",
            "LineString": "LINESTRING",
            "MultiLineString": "MULTILINESTRING",
            "Polygon": "POLYGON",
            "MultiPolygon": "MULTIPOLYGON",
            "None": "NONE",
        }
        nlt = nlt_map.get(geom_type, "POLYGON")
        if fmt != "dxf":
            args.extend(["-nlt", nlt])
        if nlt != "NONE":
            args.extend(["-a_srs", crs])
        if fmt in ("gdb", "gpkg", "sqlite", "kml", "gml"):
            args.extend(["-nln", effective_layer])
        if fmt != "dxf":
            args.extend(["-where", "1=0"])
        args.extend([str(target), str(seed_path)])
        gdal_bridge.run("ogr2ogr.exe", *args, timeout=60, limit=1024 * 1024)

        if is_container and not create_layer:
            try:
                gdal_bridge.run("ogrinfo.exe", str(target), "-sql", f'DROP TABLE "{effective_layer}"', timeout=20)
            except Exception:
                pass
            if fmt == "gpkg":
                try:
                    con = sqlite3.connect(str(target))
                    con.execute("DELETE FROM gpkg_contents WHERE table_name = ?", (effective_layer,))
                    con.execute("DELETE FROM gpkg_geometry_columns WHERE table_name = ?", (effective_layer,))
                    con.execute(f'DROP TABLE IF EXISTS "{effective_layer}"')
                    con.commit()
                    con.close()
                except Exception:
                    pass

        return {
            "ok": True,
            "format": fmt,
            "path": str(target),
            "layer": layer_name if create_layer else "",
            "featureDataset": feature_dataset if create_layer else "",
            "crs": crs,
            "geometryType": geom_type if create_layer else "",
            "canLoad": bool(create_layer and fmt not in ("dxf", "kml", "gml")),
        }
    finally:
        shutil.rmtree(str(tmp_dir), ignore_errors=True)


def inspect_container(raw_path: str) -> dict[str, Any]:
    """Inspect .gdb / .mdb / .gpkg / .sqlite returning Feature Datasets -> Layers + Root Layers + Tables."""
    p = _validate_abs_path(raw_path)
    if not p.exists():
        raise ValueError("数据容器不存在")
    ext = p.suffix.lower().lstrip(".")
    if ext not in ("gdb", "mdb", "gpkg", "sqlite", "db"):
        raise ValueError("不支持的容器类型")

    if ext == "mdb" and pyodbc is not None:
        try:
            conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(p)};")
            try:
                cur = conn.cursor()
                all_tables = [row.table_name for row in cur.tables(tableType="TABLE")]
                lower_set = {t.lower() for t in all_tables}
                fd_map: dict[int, dict[str, Any]] = {}
                if "gdb_featuredataset" in lower_set:
                    try:
                        for row in cur.execute("SELECT ID, Name, CRS FROM GDB_FeatureDataset"):
                            fd_map[int(row[0])] = {"name": str(row[1]), "crs": str(row[2] or ""), "layers": []}
                    except Exception:
                        pass
                geom_map: dict[str, str] = {}
                if "gdb_geomcolumns" in lower_set:
                    try:
                        for row in cur.execute("SELECT TableName, ShapeType FROM GDB_GeomColumns"):
                            geom_map[str(row[0]).lower()] = _pgeo_code_to_name(row[1])
                    except Exception:
                        pass
                obj_fd: dict[str, int | None] = {}
                if "gdb_objectclasses" in lower_set:
                    try:
                        for row in cur.execute("SELECT Name, FeatureDatasetID FROM GDB_ObjectClasses"):
                            obj_fd[str(row[0]).lower()] = int(row[1]) if row[1] is not None else None
                    except Exception:
                        pass

                root_layers: list[dict[str, Any]] = []
                tables: list[dict[str, Any]] = []
                for tname in all_tables:
                    tl = tname.lower()
                    if tl.startswith("gdb_") or tl.startswith("msys") or tl.startswith("selections"):
                        continue
                    gtype = geom_map.get(tl, "None")
                    try:
                        cnt = int(cur.execute(f"SELECT COUNT(*) FROM [{tname}]").fetchone()[0])
                    except Exception:
                        cnt = 0
                    entry = {"name": tname, "geometryType": gtype, "featureCount": cnt, "crs": "", "featureDataset": ""}
                    ds_id = obj_fd.get(tl)
                    if ds_id is not None and ds_id in fd_map:
                        entry["featureDataset"] = fd_map[ds_id]["name"]
                        fd_map[ds_id]["layers"].append(entry)
                    elif gtype != "None":
                        root_layers.append(entry)
                    else:
                        tables.append(entry)

                return {
                    "path": str(p),
                    "format": "mdb",
                    "supportsFeatureDataset": True,
                    "featureDatasets": list(fd_map.values()),
                    "layers": root_layers,
                    "tables": tables,
                }
            finally:
                conn.close()
        except Exception:
            pass

    if not gdal_bridge.available():
        raise ValueError("GDAL 引擎不可用，无法读取容器结构")
    raw_out = gdal_bridge.run("ogrinfo.exe", "-json", str(p), timeout=30, limit=8 * 1024 * 1024)
    info = json.loads(raw_out.decode("utf-8", "replace") if isinstance(raw_out, bytes) else raw_out)

    layer_meta: dict[str, dict[str, Any]] = {}
    for lyr in info.get("layers") or []:
        name = str(lyr.get("name") or "")
        if not name or name == "__gw_init_empty__":
            continue
        gf = (lyr.get("geometryFields") or [{}])[0] if lyr.get("geometryFields") else {}
        gtype = str(gf.get("type") or "None")
        cs = gf.get("coordinateSystem") or {}
        proj_id = (cs.get("projjson") or {}).get("id") or {}
        crs_str = f"{proj_id.get('authority')}:{proj_id.get('code')}" if proj_id.get("authority") and proj_id.get("code") else ""
        layer_meta[name] = {
            "name": name,
            "geometryType": gtype,
            "featureCount": int(lyr.get("featureCount") or 0),
            "crs": crs_str,
            "featureDataset": "",
        }

    feature_datasets: list[dict[str, Any]] = []
    assigned: set[str] = set()
    rg = info.get("rootGroup") or {}
    for grp in rg.get("groups") or []:
        gname = str(grp.get("name") or "").strip()
        if not gname:
            continue
        grp_layers: list[dict[str, Any]] = []
        grp_crs = ""
        for lname in grp.get("layerNames") or []:
            if lname in layer_meta:
                item = dict(layer_meta[lname])
                item["featureDataset"] = gname
                if not grp_crs and item["crs"]:
                    grp_crs = item["crs"]
                grp_layers.append(item)
                assigned.add(lname)
        feature_datasets.append({"name": gname, "crs": grp_crs, "layers": grp_layers})

    if ext == "gdb":
        existing_fd_names = {fd["name"].lower() for fd in feature_datasets}
        for efd in _read_gdb_empty_fds(p):
            if efd["name"].lower() not in existing_fd_names:
                feature_datasets.append({"name": efd["name"], "crs": efd.get("crs", ""), "layers": []})

    root_layers = []
    tables = []
    for name, item in layer_meta.items():
        if name in assigned:
            continue
        if str(item["geometryType"]).lower() in ("none", "", "unknown"):
            tables.append(item)
        else:
            root_layers.append(item)

    return {
        "path": str(p),
        "format": ext,
        "supportsFeatureDataset": ext in ("gdb", "mdb"),
        "featureDatasets": feature_datasets,
        "layers": root_layers,
        "tables": tables,
    }


def make_folder(parent_path: str, name: str) -> dict[str, Any]:
    parent = _validate_abs_path(parent_path)
    if not parent.is_dir():
        raise ValueError("父目录不存在")
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name or "").strip()).strip(". ")
    if not clean:
        raise ValueError("文件夹名称无效")
    target = parent / clean
    if target.exists():
        raise FileExistsError(f"文件夹已存在：{clean}")
    target.mkdir(parents=False, exist_ok=False)
    return {"ok": True, "path": str(target), "name": clean}


def _is_file_locked_externally(path: Path) -> bool:
    if os.name != "nt" or not path.is_file():
        return False
    import ctypes
    from ctypes import wintypes
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
        wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    GENERIC_READ_WRITE = 0x80000000 | 0x40000000
    OPEN_EXISTING = 3
    FILE_ATTRIBUTE_NORMAL = 0x80
    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
    handle = kernel32.CreateFileW(str(path), GENERIC_READ_WRITE, 0, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None)
    if handle == INVALID_HANDLE_VALUE:
        err = ctypes.get_last_error()
        return err in (32, 33)  # ERROR_SHARING_VIOLATION / ERROR_LOCK_VIOLATION
    kernel32.CloseHandle(handle)
    return False


def _assert_not_externally_locked(target: Path) -> None:
    if target.is_dir():
        is_gdb = target.suffix.lower() == ".gdb"
        for root, _, files in os.walk(str(target)):
            for fname in files:
                fpath = Path(root) / fname
                if is_gdb and fname.lower().endswith(".lock"):
                    raise ValueError(f"数据库「{target.name}」存在活动锁文件（{fname}），正被其他软件占用，不允许删除")
                if _is_file_locked_externally(fpath):
                    raise ValueError(f"「{target.name}」中的文件「{fname}」正被其他软件占用，不允许删除")
        return

    candidates = [target]
    ext = target.suffix.lower()
    if ext == ".shp":
        for side in (".dbf", ".shx", ".prj", ".cpg", ".qix"):
            sp = target.with_suffix(side)
            if sp.exists():
                candidates.append(sp)
    elif ext in (".gpkg", ".sqlite", ".db"):
        for suffix in ("-wal", "-shm", "-journal"):
            sp = Path(str(target) + suffix)
            if sp.exists():
                candidates.append(sp)
    for fp in candidates:
        if _is_file_locked_externally(fp):
            raise ValueError(f"文件「{fp.name}」正被其他软件占用，不允许删除")


def delete_catalog_item(payload: dict[str, Any]) -> dict[str, Any]:
    """Delete a local file, folder, database, or a layer/feature dataset inside a database."""
    target = _validate_abs_path(payload.get("path") or "")
    layer = str(payload.get("layer") or "").strip()
    feature_dataset = str(payload.get("featureDataset") or "").strip()
    if not target.exists():
        raise ValueError("目标不存在")

    import gis_core_client
    usage = gis_core_client.is_in_use(target, layer=layer)
    if usage.get("inUse"):
        if layer:
            raise ValueError(f"表/图层「{layer}」正在当前软件中使用，请先从图层树移除或结束编辑后再删除")
        used_names = "、".join((usage.get("layers") or [])[:3])
        suffix = f"（{used_names}）" if used_names else ""
        raise ValueError(f"「{target.name}」中仍有图层正在当前软件中使用{suffix}，请先从图层树移除或结束编辑后再删除")

    # Release only idle read-only handles from catalog browsing (never unregistering other active layers in the DB).
    try:
        keep_other = bool(layer and gis_core_client.is_in_use(target, layer="").get("inUse"))
        gis_core_client.release_dataset(target, keep_registrations=keep_other)
    except Exception as ex:
        if type(ex).__name__ == "CoreBusy":
            raise ValueError(str(ex)) from ex

    _assert_not_externally_locked(target)

    ext = target.suffix.lower()
    if layer and ext in (".gdb", ".mdb", ".gpkg", ".sqlite", ".db"):
        if ext == ".mdb" and pyodbc is not None:
            conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(target)};")
            try:
                cur = conn.cursor()
                cur.execute(f"DROP TABLE [{layer}]")
                cur.execute("DELETE FROM GDB_GeomColumns WHERE TableName = ?", (layer,))
                cur.execute("DELETE FROM GDB_ObjectClasses WHERE Name = ?", (layer,))
                conn.commit()
            finally:
                conn.close()
            return {"ok": True, "path": str(target), "layer": layer}
        gdal_bridge.run("ogrinfo.exe", str(target), "-sql", f'DROP TABLE "{layer}"', timeout=30)
        return {"ok": True, "path": str(target), "layer": layer}

    if feature_dataset and ext in (".gdb", ".mdb"):
        info = inspect_container(str(target))
        fd = next((x for x in info.get("featureDatasets", []) if x["name"].lower() == feature_dataset.lower()), None)
        if fd and fd.get("layers"):
            raise ValueError(f"要素数据集「{feature_dataset}」内仍有 {len(fd['layers'])} 个要素类，请先删除内部要素类")
        if ext == ".mdb" and pyodbc is not None:
            conn = pyodbc.connect(f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={str(target)};")
            try:
                conn.cursor().execute("DELETE FROM GDB_FeatureDataset WHERE Name = ?", (feature_dataset,))
                conn.commit()
            finally:
                conn.close()
        elif ext == ".gdb":
            fds = [x for x in _read_gdb_empty_fds(target) if x["name"].lower() != feature_dataset.lower()]
            _write_gdb_empty_fds(target, fds)
        return {"ok": True, "path": str(target), "featureDataset": feature_dataset}

    if target.parent == target:
        raise ValueError("禁止删除磁盘根目录")
    _remove_target(target)
    return {"ok": True, "path": str(target)}


def _infer_fields_from_features(features: list[dict[str, Any]]) -> list[dict[str, Any]]:
    col_types: dict[str, str] = {}
    order: list[str] = []
    for ft in features[:500]:
        props = ft.get("properties") or {}
        for k, v in props.items():
            if k not in col_types:
                order.append(k)
                col_types[k] = "String"
            if isinstance(v, bool):
                col_types[k] = "String"
            elif isinstance(v, int):
                if col_types[k] != "Real":
                    col_types[k] = "Integer64"
            elif isinstance(v, float):
                col_types[k] = "Real"
    return [
        {
            "name": _sanitize_layer_name(k, f"F_{i}"),
            "orig": k,
            "type": col_types[k],
            "width": 255 if col_types[k] == "String" else 0,
        }
        for i, k in enumerate(order)
    ]


def _infer_geom_type(features: list[dict[str, Any]]) -> str:
    for ft in features:
        g = (ft.get("geometry") or {}).get("type")
        if g:
            return str(g)
    return "None"


def export_dataset(payload: dict[str, Any]) -> dict[str, Any]:
    is_raster = bool(payload.get("isRaster", False))
    fmt = str(payload.get("format") or "").strip().lower()
    overwrite = bool(payload.get("overwrite", False))

    if is_raster:
        if fmt not in RASTER_FORMATS:
            raise ValueError(f"不支持的栅格导出格式：{fmt}")
        rspec = RASTER_FORMATS[fmt]
        src_raw = str(payload.get("sourcePath") or "").strip()
        if not src_raw or not Path(src_raw).exists():
            raise ValueError("栅格源文件不存在")
        target = _ensure_ext(_validate_abs_path(payload.get("outputPath") or ""), rspec["ext"])
        if target.exists():
            if overwrite:
                _remove_target(target)
            else:
                raise FileExistsError(f"目标文件已存在：{target.name}")
        target.parent.mkdir(parents=True, exist_ok=True)
        gdal_bridge.run("gdal_translate.exe", "-of", rspec["driver"], str(Path(src_raw).resolve()), str(target), timeout=240, limit=1024 * 1024)
        return {"ok": True, "format": fmt, "path": str(target), "layer": target.stem, "count": 1}

    if fmt not in VECTOR_FORMATS:
        raise ValueError(f"不支持的导出格式：{fmt}")
    spec = VECTOR_FORMATS[fmt]
    target = _ensure_ext(_validate_abs_path(payload.get("outputPath") or ""), spec["ext"])
    is_container = bool(spec["container"])
    output_layer = _sanitize_layer_name(payload.get("outputLayer") or payload.get("sourceLayer") or target.stem, "ExportedLayer")
    feature_dataset = _sanitize_layer_name(payload.get("featureDataset") or "", "") if payload.get("featureDataset") else ""
    target_crs = str(payload.get("targetCrs") or "").strip()
    source_path_raw = str(payload.get("sourcePath") or "").strip()
    source_layer = str(payload.get("sourceLayer") or "").strip()
    inline_features = payload.get("features")
    fids = payload.get("fids")

    if source_path_raw and os.path.normcase(str(Path(source_path_raw).resolve())) == os.path.normcase(str(target)):
        if not is_container:
            raise ValueError("导出目标不能覆盖源数据文件")

    target_exists = target.exists()
    if target_exists and not is_container:
        if overwrite:
            _remove_target(target)
            target_exists = False
        else:
            raise FileExistsError(f"目标文件已存在：{target.name}")
    target.parent.mkdir(parents=True, exist_ok=True)

    def _load_fc() -> tuple[list[dict[str, Any]], str]:
        if isinstance(inline_features, list):
            return inline_features, target_crs or "EPSG:4326"
        if not source_path_raw or not Path(source_path_raw).exists():
            raise ValueError("源数据路径不存在，无法导出")
        args = ["-f", "GeoJSON", "/vsistdout/"]
        if target_crs:
            args.extend(["-t_srs", target_crs])
        if isinstance(fids, list) and fids:
            fid_str = ",".join(str(int(x)) for x in fids if str(x).lstrip("-").isdigit())
            if fid_str:
                args.extend(["-where", f"FID IN ({fid_str})"])
        args.append(str(Path(source_path_raw).resolve()))
        if source_layer:
            args.append(source_layer)
        raw_out = gdal_bridge.run("ogr2ogr.exe", *args, timeout=180, limit=128 * 1024 * 1024)
        obj = json.loads(raw_out.decode("utf-8", "replace") if isinstance(raw_out, bytes) else raw_out)
        return list(obj.get("features") or []), (target_crs or "EPSG:4326")

    if fmt == "mdb":
        feats, eff_crs = _load_fc()
        fields = _infer_fields_from_features(feats)
        gtype = _infer_geom_type(feats)
        res = _write_pgeo_layer(
            target, output_layer, gtype, eff_crs, fields, feats,
            overwrite_layer=overwrite, feature_dataset=feature_dataset,
        )
        return {"ok": True, "format": fmt, "path": str(target), "layer": res["layer"], "count": res["count"]}

    if fmt in ("vct", "csv", "xlsx"):
        feats, eff_crs = _load_fc()
        fields = _infer_fields_from_features(feats)
        if fmt == "csv":
            _write_csv_file(target, fields, feats)
            return {"ok": True, "format": fmt, "path": str(target), "layer": target.stem, "count": len(feats)}
        if fmt == "xlsx":
            _write_xlsx_file(target, output_layer, fields, feats)
            return {"ok": True, "format": fmt, "path": str(target), "layer": output_layer, "count": len(feats)}
        gtype = _infer_geom_type(feats)
        res = _write_vct_file(target, output_layer, gtype, eff_crs, fields, feats)
        return {"ok": True, "format": fmt, "path": str(target), "layer": res["layer"], "count": res["count"]}

    if not gdal_bridge.available():
        raise ValueError("GDAL 引擎不可用，无法导出空间数据")

    tmp_dir: Path | None = None
    try:
        if isinstance(inline_features, list):
            tmp_dir = Path(tempfile.mkdtemp(prefix="gw_export_"))
            src_file = tmp_dir / "inline.geojson"
            src_file.write_text(
                json.dumps({"type": "FeatureCollection", "features": inline_features}, ensure_ascii=False),
                encoding="utf-8",
            )
            src_arg = str(src_file)
            src_lyr = ""
        else:
            if not source_path_raw or not Path(source_path_raw).exists():
                raise ValueError("源数据路径不存在，无法导出")
            src_arg = str(Path(source_path_raw).resolve())
            src_lyr = source_layer

        args = ["-f", spec["driver"]]
        if target_exists and is_container:
            args.append("-update")
            if overwrite:
                args.append("-overwrite")
        if fmt == "shp":
            args.extend(["-lco", "ENCODING=UTF-8"])
        elif fmt == "geojson":
            args.extend(["-t_srs", target_crs or "EPSG:4326", "-lco", "RFC7946=YES"])
        elif target_crs:
            args.extend(["-t_srs", target_crs])
        if fmt == "gdb" and feature_dataset:
            args.extend(["-lco", f"FEATURE_DATASET={feature_dataset}"])
        if fmt in ("gdb", "gpkg", "sqlite", "kml", "gml"):
            args.extend(["-nln", output_layer])
        if isinstance(fids, list) and fids and not isinstance(inline_features, list):
            fid_str = ",".join(str(int(x)) for x in fids if str(x).lstrip("-").isdigit())
            if fid_str:
                args.extend(["-where", f"FID IN ({fid_str})"])
        args.extend(["-skipfailures", str(target), src_arg])
        if src_lyr:
            args.append(src_lyr)

        gdal_bridge.run("ogr2ogr.exe", *args, timeout=240, limit=4 * 1024 * 1024)
        return {"ok": True, "format": fmt, "path": str(target), "layer": output_layer}
    finally:
        if tmp_dir:
            shutil.rmtree(str(tmp_dir), ignore_errors=True)
