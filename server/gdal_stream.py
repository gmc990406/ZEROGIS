"""Read-only, bounded GDAL viewport access for large geodatabases."""
from pathlib import Path
from functools import lru_cache
import hashlib
import json
import math
import re
import gdal_bridge as ogr

STREAM_MIN_SIZE=32*1024*1024
STREAM_LIMIT=250
MAX_VIEWPORT_BATCH=4096  # capped 1%-of-layer requests; oversize results back off
PREVIEW_LIMIT=12

def is_large(path):
    p=Path(path)
    if p.suffix.lower()==".gdb":
        return sum(f.stat().st_size for f in p.iterdir() if f.is_file())>=STREAM_MIN_SIZE
    return p.is_file() and p.stat().st_size>=STREAM_MIN_SIZE

@lru_cache(maxsize=16)
def catalog(path):
    if not Path(path).exists():raise ValueError("数据源不存在")
    return ogr.layers(path)

@lru_cache(maxsize=32)
def feature_count(path,name):
    """Best-effort source count for percentage-based rendering; never scan source into memory."""
    try:
        result=ogr.text_json("ogrinfo.exe","-ro","-so","-al","-json","-noextent",str(path),timeout=25,limit=2*1024*1024)
        match=next((item for item in result.get("layers",[]) if item.get("name")==name),None)
        count=match.get("featureCount") if match else None
        return count if isinstance(count,int) and count>=0 else None
    except (OSError,ValueError,TimeoutError):
        return None

def _layer(path,name):
    c=catalog(str(path))
    defs=c.get("layers",[])
    if not defs:raise ValueError("数据源没有可加载图层")
    if name is None:
        if len(defs)!=1:raise ValueError("请先选择具体图层")
        item=defs[0]
    else:
        item=next((x for x in defs if x["name"]==name),None)
        if item is None:raise ValueError("该数据源没有指定图层")
    return item,c

def _query(path,name,limit,bbox=None,after=None,fid_field=""):
    # Numeric keyset avoids SQL OFFSET rescans and preserves native -spat_srs filtering.
    # Whitelist field name: input must originate from trusted ogrinfo layer metadata.
    if after is not None:
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}",fid_field):
            raise ValueError("该GIS数据源缺少可分页的FID字段；需采用范围细分读取")
        if not isinstance(after,int) or isinstance(after,bool) or after<0 or after>2**63-1:
            raise ValueError("分页游标无效")
    args=["-f","GeoJSON","/vsistdout/",str(path),name]
    if bbox is not None:
        w,s,e,n=bbox
        args+=["-spat",str(w),str(s),str(e),str(n),"-spat_srs","EPSG:4326"]
    if after is not None:args+=["-where",f"{fid_field} > {after}"]
    args+=["-t_srs","EPSG:4326","-limit",str(limit),"-preserve_fid","-lco","RFC7946=YES"]
    raw=ogr.text_json("ogr2ogr.exe",*args,timeout=60,limit=16*1024*1024,allow_invalid_utf8=True)
    if raw.get("type")!="FeatureCollection":raise ValueError("GDAL结果不是GeoJSON要素集合")
    feats=raw.get("features",[])
    for f in feats:
        if f.get("id") is None:
            stable=json.dumps([f.get("geometry"),f.get("properties")],ensure_ascii=False,sort_keys=True,separators=(",",":"))
            f["id"]="gis:"+hashlib.sha1(stable.encode("utf-8")).hexdigest()[:24]
    return feats

def _bounds(features):
    xs=[];ys=[]
    def walk(v):
        if isinstance(v,(list,tuple)) and len(v)>=2 and all(isinstance(t,(int,float)) for t in v[:2]):
            xs.append(v[0]);ys.append(v[1])
        elif isinstance(v,(list,tuple)):
            for item in v:walk(item)
    for feat in features:
        geom=feat.get("geometry")
        if geom:walk(geom.get("coordinates"))
    return [[min(ys),min(xs)],[max(ys),max(xs)]] if xs else None

def open_layer(path,name=None):
    p=Path(path)
    layer,cat=_layer(p,name)
    typ=layer.get("geometry","")
    kind="table" if not typ else "point" if "Point" in typ else "line" if "Line" in typ else "polygon"
    sample=_query(p,layer["name"],PREVIEW_LIMIT) if kind!="table" else ogr.text_json(
        "ogr2ogr.exe","-f","GeoJSON","/vsistdout/",str(p),layer["name"],
        "-limit","40",timeout=30,limit=5*1024*1024,allow_invalid_utf8=True).get("features",[])
    return {"name":layer["name"],"path":str(p),"layer":layer["name"],
            "kind":kind,"crs":"EPSG:4326","stream":True,
            "encodingWarning":any("\ufffd" in str(f.get("properties",{})) for f in sample),
            "preview":True,"count":feature_count(str(p),layer["name"]),"shown":len(sample),
            "bounds":_bounds(sample),"driver":cat.get("driver"),
            "geojson":{"type":"FeatureCollection","features":sample},
            "message":"大数据已按需连接；仅分批加载可见范围，原数据不会被修改"}

def viewport(path,name,bbox,limit=STREAM_LIMIT,after=None):
    if not isinstance(bbox,list) or len(bbox)!=4:raise ValueError("范围必须是 [西,南,东,北]")
    try:
        w,s,e,n=[float(v) for v in bbox];limit=int(limit)
    except (ValueError,TypeError) as ex:raise ValueError("查询范围错误") from ex
    if not all(math.isfinite(v) for v in (w,s,e,n)) or not -180<=w<e<=180 or not -90<=s<n<=90:
        raise ValueError("范围必须是有效WGS84经纬度")
    if not 1<=limit<=MAX_VIEWPORT_BATCH:raise ValueError(f"单次最多{MAX_VIEWPORT_BATCH}个要素")
    if after is not None:
        if isinstance(after,bool) or not isinstance(after,int) or after<0 or after>2**63-1:
            raise ValueError("分页游标必须为有效非负整数")
    p=Path(path)
    layer,_=_layer(p,name)
    if not layer.get("geometry"):raise ValueError("非空间表不支持地图范围查询")
    field=layer.get("fidField") or ""
    if after is not None and not field:
        raise ValueError("当前数据源缺少稳定FID，不能使用游标分页")
    feats=_query(p,layer["name"],limit,[w,s,e,n],after=after,fid_field=field)
    if field and feats:
        ids=[f.get("id") for f in feats]
        if any(not isinstance(fid,int) or isinstance(fid,bool) or fid<0 for fid in ids) or any(a>=b for a,b in zip(ids,ids[1:])):
            raise ValueError("源数据FID排序不稳定，已终止分页以避免丢失要素")
        if after is not None and ids[0]<=after:
            raise ValueError("GDAL分页游标未生效，防止要素重复")
    next_cursor=feats[-1]["id"] if field and feats else None
    return {"layer":layer["name"],"count":len(feats),"limit":limit,
            "possiblyMore":len(feats)>=limit,"nextCursor":next_cursor,
            "cursorSupported":bool(field),"crs":"EPSG:4326",
            "encodingWarning":any("\ufffd" in str(f.get("properties",{})) for f in feats),
            "geojson":{"type":"FeatureCollection","features":feats}}

def attributes_page(path,name,page=0,page_size=100,after=None):
    """Read-only GIS attribute page; avoid SQLite full scans for the first page.

    Sequential page navigation uses a native indexed FID keyset when the source
    explicitly exposes a usable FID field. Unknown drivers keep the old safe
    page-index query. The original database is never altered.
    """
    p=Path(path)
    item,_=_layer(p,name)
    if not isinstance(page,int) or isinstance(page,bool) or not 0<=page<=100000:
        raise ValueError("属性表页码无效")
    if not isinstance(page_size,int) or isinstance(page_size,bool) or page_size not in (50,100,200,500):
        raise ValueError("属性表每页允许50、100、200或500条")
    if after is not None:
        if isinstance(after,bool) or not isinstance(after,int) or not 0<=after<=2**63-1:
            raise ValueError("属性表分页游标无效")
    field=item.get("fidField") or ""
    use_keyset=page>0 and after is not None and bool(field)
    if use_keyset and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}",field):
        raise ValueError("属性表FID字段无效")
    base=["-f","GeoJSON","/vsistdout/",str(p)]
    if page==0:
        # Native OGR GetNextFeature + -limit, avoids SQLite virtual table scan.
        args=[*base,item["name"],"-limit",str(page_size),"-nlt","NONE","-preserve_fid"]
    elif use_keyset:
        args=[*base,item["name"],"-where",f"{field} > {after}",
              "-limit",str(page_size),"-nlt","NONE","-preserve_fid"]
    else:
        # GDAL's SQLite virtual layer can renumber FIDs, duplicate pages, and fail
        # inside OpenFileGDB (sqlite3_step / GetNextRawFeature). OGRSQL preserves
        # source feature IDs and supports OFFSET on verified real DBZD data.
        # This fallback also covers random page jumps; it is read-only.
        offset=page*page_size
        escaped=item["name"].replace('"','""')
        sql=f'SELECT * FROM "{escaped}" LIMIT {page_size} OFFSET {offset}'
        args=[*base,"-dialect","OGRSQL","-sql",sql,"-nlt","NONE","-preserve_fid"]
    raw=ogr.text_json("ogr2ogr.exe",*args,
                      timeout=35,limit=16*1024*1024,allow_invalid_utf8=True)
    features=raw.get("features",[])
    if raw.get("type")!="FeatureCollection":raise ValueError("属性表读取格式无效")
    rows=[]
    ids=[]
    for i,f in enumerate(features):
        props=f.get("properties") or {}
        fid=f.get("id")
        if fid is None: fid=props.get(field,props.get("OBJECTID"))
        if isinstance(fid,int) and not isinstance(fid,bool):ids.append(fid)
        stable=fid if fid is not None else page*page_size+i
        rows.append({"id":str(stable),"properties":props})
    cursor_ready=bool(field) and len(ids)==len(rows) and all(
        left<right for left,right in zip(ids,ids[1:]))
    # Any OFFSET page must keep original feature identity. A virtual SQL
    # result with synthetic 0..N ids is invalid and must not reach the UI.
    if page>0 and not use_keyset and field and rows and ids and ids[0]==0:
        raise ValueError("源驱动返回了重新编号的FID，已阻止属性表错页")
    if use_keyset and rows and (not cursor_ready or ids[0]<=after):
        raise ValueError("属性游标未生效，已阻止重复与错页")
    count=feature_count(str(p),item["name"])
    offset=page*page_size
    return {"page":page,"pageSize":page_size,"count":count,
            "hasMore":len(rows)==page_size if count is None else offset+len(rows)<count,
            "fields":list(rows[0]["properties"]) if rows else [],
            "fieldAliases":item.get("fieldAliases",{}),
            "rows":rows,"cursorSupported":cursor_ready,
            "nextCursor":ids[-1] if cursor_ready and ids else None,
            "encodingWarning":any("\ufffd" in str(row["properties"]) for row in rows)}


def attributes_by_fids(path, name, fids):
    """Read one bounded slice of a selection by original OGR feature ID."""
    if not isinstance(fids, list) or not 1 <= len(fids) <= 500:
        raise ValueError("每次按FID读取允许1至500条")
    ordered = []
    for fid in fids:
        if isinstance(fid, bool) or not isinstance(fid, (int, str)) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", str(fid)):
            raise ValueError("属性表FID无效")
        number = int(fid)
        if number > 2**63 - 1:
            raise ValueError("属性表FID超出范围")
        ordered.append(number)
    expected = set(ordered)
    if len(expected) != len(ordered):
        raise ValueError("属性表FID重复")

    path = Path(path)
    layer, _ = _layer(path, name)
    raw = ogr.attribute_fid_features(path, layer["name"], ordered)
    if raw.get("type") != "FeatureCollection":
        raise ValueError("属性表读取格式无效")
    found = {}
    for feature in raw.get("features", []):
        fid = feature.get("id")
        if type(fid) is not int or fid not in expected or fid in found:
            raise ValueError("源驱动返回非请求FID，已停止读取")
        found[fid] = feature.get("properties") or {}
    rows = [{"id": str(fid), "properties": found[fid]} for fid in ordered if fid in found]
    return {"rows": rows, "fields": list(rows[0]["properties"]) if rows else [],
            "fieldAliases": layer.get("fieldAliases", {}),
            "missingFids": [str(fid) for fid in ordered if fid not in found],
            "encodingWarning": any("\ufffd" in str(row["properties"]) for row in rows)}
