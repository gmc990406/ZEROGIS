"""B05 read-only source FID attribute search through the bundled GDAL runtime.

The actual database is never modified. Fields and layer come from verified
OGR schema; the WHERE grammar is built from a fixed operator allowlist.
All matching features in the layer are returned without a 200-feature truncation cap.
"""
from __future__ import annotations
import math

import data_catalog
import data_transfer
import gdal_bridge

OPS=frozenset((
    "contains","not_contains","notcontains",
    "starts","starts_with","ends","ends_with",
    "=","!=",">",">=","<","<=",
    "empty","is_null","notempty","is_not_null",
))
MAX_LIMIT=200

def quoted_ident(value):
    if not isinstance(value,str) or not value or len(value)>200:
        raise ValueError("字段名称无效")
    return '"'+value.replace('"','""')+'"'

def _normalize_op(op):
    raw=str(op or "").strip()
    aliases={
        "notcontains":"not_contains",
        "starts_with":"starts",
        "ends_with":"ends",
        "is_null":"empty",
        "is_not_null":"notempty",
    }
    return aliases.get(raw,raw)

def where_clause(field,op,value,*,numeric=False):
    field=quoted_ident(field)
    if op not in OPS:raise ValueError("不支持的字段比较操作")
    op=_normalize_op(op)
    if op=="empty":return field+" IS NULL"
    if op=="notempty":return field+" IS NOT NULL"
    if not isinstance(value,str) or len(value)>250:
        raise ValueError("查询文本不合法")
    if op in (">",">=","<","<=") or (numeric and op in ("=","!=")):
        try:
            number=float(value)
        except ValueError as error:
            raise ValueError("数值比较条件必须是数字") from error
        if not math.isfinite(number):raise ValueError("数值比较条件不能为无穷或 NaN")
        num_text=str(int(number)) if number.is_integer() and "." not in value.strip() else str(number)
        return field+" "+op+" "+num_text
    if "\x00" in value or any(ord(ch)<32 for ch in value):
        raise ValueError("查询文本包含非法控制字符")
    escape=lambda t:t.replace("'","''")
    if op in ("contains","not_contains","starts","ends"):
        # OGRSQL ILIKE is case insensitive; escape wildcard input so user data
        # cannot silently become a SQL pattern.
        escaped=value.replace("\\","\\\\").replace("%","\\%").replace("_","\\_")
        if op in ("contains","not_contains"):escaped="%"+escaped+"%"
        elif op=="starts":escaped=escaped+"%"
        else:escaped="%"+escaped
        clause=field+" ILIKE '"+escape(escaped)+"'"
        return f"NOT ({clause})" if op=="not_contains" else clause
    return field+" "+op+" '"+escape(value)+"'"

def _run_attribute_sql(source,sql):
    try:
        return gdal_bridge.text_json("ogr2ogr.exe",
            "-f","GeoJSON","/vsistdout/",str(source),
            "-dialect","OGRSQL","-sql",sql,"-nlt","NONE","-preserve_fid",
            timeout=90,limit=64*1024*1024,allow_invalid_utf8=True)
    except ValueError as ex:
        # GPKG/SQLite drivers delegate simple OGRSQL WHERE clauses to SQLite,
        # where LIKE is already case-insensitive and ILIKE is not recognized.
        if "ILIKE" in sql and "ILIKE" in str(ex):
            fallback_sql=sql.replace(" ILIKE '"," LIKE '")
            return gdal_bridge.text_json("ogr2ogr.exe",
                "-f","GeoJSON","/vsistdout/",str(source),
                "-dialect","OGRSQL","-sql",fallback_sql,"-nlt","NONE","-preserve_fid",
                timeout=90,limit=64*1024*1024,allow_invalid_utf8=True)
        raise

def query(path,layer,field,operator,value="",limit=0,*,strict_limit=False):
    if isinstance(limit,bool) or (limit is not None and not isinstance(limit,int)):
        raise ValueError("查询条数参数无效")
    if strict_limit and (limit is None or not 1<=limit<=MAX_LIMIT):
        raise ValueError("每次最多查询200条")
    if not isinstance(layer,str) or not layer:raise ValueError("必须明确指定图层")
    info=data_catalog.describe(path,layer)
    if info["datasetType"]!="vector":raise ValueError("仅支持矢量属性查询")
    selected=info["layers"][0]
    names={entry["name"]:entry for entry in selected["fields"]}
    if field not in names:raise ValueError("字段不在所选图层中")
    dtype=names[field]["type"].lower()
    is_numeric=any(word in dtype for word in ("integer","real","float","double","int","numeric","decimal"))
    norm_op=_normalize_op(operator)
    if norm_op in (">",">=","<","<=") and not is_numeric:
        raise ValueError("所选字段不是数值类型")
    source=data_transfer._safe_source(path)
    where=where_clause(field,operator,value,numeric=is_numeric)
    if str(source).lower().endswith((".gpkg",".sqlite",".db")):
        where_exec=where.replace(" ILIKE '"," LIKE '")
    else:
        where_exec=where
    # Query only the target attribute column + preserved FID so even 100k+ feature
    # layers return all matching FIDs quickly without truncating at 200 rows.
    sql=f'SELECT {quoted_ident(field)} FROM {quoted_ident(selected["name"])} WHERE {where_exec}'
    if strict_limit and limit and limit>0:
        sql+=f" LIMIT {limit+1}"
    payload=_run_attribute_sql(source,sql)
    if payload.get("type")!="FeatureCollection":
        raise ValueError("属性查询返回的格式无效")
    raw=payload.get("features") or []
    if not isinstance(raw,list):raise ValueError("属性结果结构无效")
    active_Slice=raw[:limit] if (strict_limit and limit and limit>0) else raw
    items=[]
    fids=[]
    for feature in active_Slice:
        fid=feature.get("id")
        if isinstance(fid,bool) or not isinstance(fid,(int,str)):
            raise ValueError("属性结果没有稳定的源FID")
        if isinstance(fid,str) and (not fid.isdecimal() or len(fid)>18):
            raise ValueError("属性结果FID不是可用整数")
        fid=int(fid)
        if fid<0 or fid>2**53-1:raise ValueError("源FID超过安全整数范围")
        props=feature.get("properties")
        if not isinstance(props,dict):props={}
        fids.append(fid)
        items.append({"id":fid,"properties":props})
    return {"path":str(source),"layer":selected["name"],"field":field,
            "operator":operator,"rows":items,"fids":fids,"matched":len(items),
            "hasMore":bool(strict_limit and limit and len(raw)>limit),
            "limit":limit if (strict_limit and limit) else 0,"fidStable":True,
            "display_crs":"EPSG:4326","source_read_only":True}
