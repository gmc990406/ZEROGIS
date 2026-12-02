"""B06 read-only bounded source geometry quality preview.

This is an explicitly labeled sample-level geometry check, NOT a production
cadastral topology validator or a substitute for full source-specific rules.
No source editing, no PyQGIS, no raster correctness claims.
"""
from __future__ import annotations
import math
from pathlib import Path

import data_transfer
import gdal_bridge

MAX_SAMPLE=200
MAX_CHECK_VERTICES=256
ISSUES={
 "NULL_GEOMETRY":"空几何",
 "UNKNOWN_GEOMETRY":"不支持的几何类型",
 "INVALID_COORDINATE":"坐标异常或非有限数值",
 "TOO_FEW_VERTICES":"几何顶点数量不足",
 "RING_NOT_CLOSED":"多边形环未闭合",
 "ZERO_AREA":"多边形零面积",
 "SELF_INTERSECTION":"多边形环自相交",
 "DUPLICATE_VERTEX":"存在连续重复顶点",
 "TOO_COMPLEX":"要素顶点过多，未完成拓扑检查",
}

def _pair(p):
    if not isinstance(p,(list,tuple)) or len(p)<2:return None
    x,y=p[:2]
    if any(isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) for v in (x,y)):
        return None
    if not (-180<=x<=180 and -90<=y<=90):return None
    return float(x),float(y)

def _cross(a,b,c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])

def _on_segment(a,b,p):
    return min(a[0],b[0])<=p[0]<=max(a[0],b[0]) and min(a[1],b[1])<=p[1]<=max(a[1],b[1])

def _intersection(a,b,c,d):
    ab1=_cross(a,b,c);ab2=_cross(a,b,d)
    cd1=_cross(c,d,a);cd2=_cross(c,d,b)
    if ((ab1>0 and ab2<0) or (ab1<0 and ab2>0)) and ((cd1>0 and cd2<0) or (cd1<0 and cd2>0)):
        return True
    return (ab1==0 and _on_segment(a,b,c)) or (ab2==0 and _on_segment(a,b,d)) or (cd1==0 and _on_segment(c,d,a)) or (cd2==0 and _on_segment(c,d,b))

def _ring_problem(raw):
    if not isinstance(raw,list) or len(raw)<4:return "TOO_FEW_VERTICES"
    pts=[_pair(p) for p in raw]
    if any(p is None for p in pts):return "INVALID_COORDINATE"
    if len(pts)>MAX_CHECK_VERTICES:return "TOO_COMPLEX"
    if pts[0]!=pts[-1]:return "RING_NOT_CLOSED"
    if any(pts[i]==pts[i+1] for i in range(len(pts)-1)):return "DUPLICATE_VERTEX"
    edges=len(pts)-1
    for i in range(edges):
        for j in range(i+1,edges):
            if j in (i-1,i,i+1) or (i==0 and j==edges-1):
                continue
            if _intersection(pts[i],pts[i+1],pts[j],pts[j+1]):
                return "SELF_INTERSECTION"
    area=sum(pts[i][0]*pts[i+1][1]-pts[i+1][0]*pts[i][1] for i in range(len(pts)-1))
    if abs(area)<1e-12:return "ZERO_AREA"
    return None

def _line_problem(raw):
    if not isinstance(raw,list) or len(raw)<2:return "TOO_FEW_VERTICES"
    pts=[_pair(p) for p in raw]
    if any(p is None for p in pts):return "INVALID_COORDINATE"
    if any(pts[i]==pts[i+1] for i in range(len(pts)-1)):return "DUPLICATE_VERTEX"
    return None

def check_feature(feature):
    geom=feature.get("geometry") if isinstance(feature,dict) else None
    if not geom:return ["NULL_GEOMETRY"]
    if not isinstance(geom,dict):return ["UNKNOWN_GEOMETRY"]
    typ=geom.get("type");c=geom.get("coordinates")
    if typ=="Point":problems=[] if _pair(c) else ["INVALID_COORDINATE"]
    elif typ=="MultiPoint":problems=[p for item in c or [] for p in check_feature({"geometry":{"type":"Point","coordinates":item}})] if c else ["TOO_FEW_VERTICES"]
    elif typ=="LineString":problems=[_line_problem(c)]
    elif typ=="MultiLineString":problems=[_line_problem(line) for line in c or []] if c else ["TOO_FEW_VERTICES"]
    elif typ=="Polygon":problems=[_ring_problem(ring) for ring in c or []] if c else ["TOO_FEW_VERTICES"]
    elif typ=="MultiPolygon":problems=[_ring_problem(ring) for poly in c or [] for ring in poly] if c else ["TOO_FEW_VERTICES"]
    else:return ["UNKNOWN_GEOMETRY"]
    return list(dict.fromkeys(problem for problem in problems if problem))

def inspect(path,layer,limit=MAX_SAMPLE):
    if not isinstance(limit,int) or isinstance(limit,bool) or not 1<=limit<=MAX_SAMPLE:
        raise ValueError("每次最多抽样检查200个要素")
    source=data_transfer._safe_source(path)
    if source.suffix.lower() not in gdal_bridge.VECTOR_EXT:
        raise ValueError("仅支持矢量几何抽样")
    driver,names=data_transfer._layer_catalog(source,{})
    if layer is None and len(names)==1:layer=names[0]
    if layer not in names:raise ValueError("必须明确指定有效图层")
    raw=gdal_bridge.text_json("ogr2ogr.exe",
         "-f","GeoJSON","/vsistdout/",str(source),layer,
         "-limit",str(limit+1),"-t_srs","EPSG:4326","-lco","RFC7946=YES",
         timeout=60,limit=18*1024*1024,allow_invalid_utf8=True)
    if raw.get("type")!="FeatureCollection":raise ValueError("质检样本格式无效")
    items=raw.get("features") or []
    if not isinstance(items,list):raise ValueError("质检结果结构无效")
    issues=[]
    checked=0
    for idx,feat in enumerate(items[:limit]):
        checked+=1
        fid=feat.get("id") if isinstance(feat,dict) else None
        for code in check_feature(feat):
            issues.append({"index":idx,"fid":fid,"code":code,"message":ISSUES[code]})
    return {"source":str(source),"layer":layer,"driver":driver,
            "checked":checked,"passed":checked-len(set(item["index"] for item in issues)),
            "issues":issues,"hasMore":len(items)>limit,
            "scope":"sample","sourceReadOnly":True,
            "note":f"仅检查源图层前{checked}条基础几何。"+("样本未覆盖全部数据，" if len(items)>limit else "")+
                   "不包含宗地相邻拓扑、重叠面积或行业质检规则。"}
