"""B03-P1B source catalogue and EPSG/field metadata; read-only.

Reference: python_code's source selection/type filters and dataset properties
reader. Reimplemented for ZEROGIS's own GDAL runtime, not imported from Qt.
"""
from __future__ import annotations

from pathlib import Path
import re

import data_transfer
import gdal_bridge
import local_files

MAX_FIELDS=300
MAX_LAYERS=150
MAX_NAME=300
MAX_TERM=100
MAX_SOURCE_SIZE=5000


def _crs(raw):
    if not isinstance(raw, dict):
        return {"known":False,"authority":"","code":None,"name":"","wkt":""}
    p=raw.get("projjson") or {}
    identifier=p.get("id") if isinstance(p,dict) else {}
    code=identifier.get("code") if isinstance(identifier,dict) else None
    authority=str(identifier.get("authority") or "") if isinstance(identifier,dict) else ""
    if isinstance(code,str) and code.isdecimal():code=int(code)
    if not isinstance(code,int) or isinstance(code,bool):code=None
    name=str(p.get("name") or "")[:200] if isinstance(p,dict) else ""
    wkt=str(raw.get("wkt") or "")[:5000]
    return {"known":bool(name or wkt),"authority":authority[:30],"code":code,
            "name":name,"wkt":wkt}


def describe(path,layer=None):
    """Read metadata via ogrinfo -ro; never enumerate geometry or alter source."""
    source=data_transfer._safe_source(path)
    if source.name.lower().endswith(".gwsource.json"):
        import layer_sources
        return layer_sources.describe(source)
    if source.suffix.lower() in {".vct",".xml"}:
        import vct_import
        return vct_import.describe(str(source))
    if source.suffix.lower() in gdal_bridge.RASTER_EXT:
        result=gdal_bridge.text_json("gdalinfo.exe","-json",str(source),
                                      timeout=35,limit=3*1024*1024)
        crs=_crs(result.get("coordinateSystem"))
        return {"path":str(source),"format":source.suffix.lower().lstrip("."),
                "driver":str(result.get("driverShortName") or "")[:100],
                "datasetType":"raster","crs":crs,"layers":[],
                "size":source.stat().st_size,"read_only":True,
                "raster":{"width":(result.get("size") or [None,None])[0],
                          "height":(result.get("size") or [None,None])[1],
                          "bands":len(result.get("bands") or ())}}
    payload=gdal_bridge.text_json("ogrinfo.exe","-ro","-so","-al","-json",
                                 "-nocount","-noextent",str(source),
                                 timeout=45,limit=7*1024*1024)
    layers=payload.get("layers") or []
    if not isinstance(layers,list):
        raise ValueError("GIS 目录返回的图层结构无效")
    if layer is not None:
        if not isinstance(layer,str) or not layer or len(layer)>MAX_NAME:
            raise ValueError("图层名称无效")
        layers=[item for item in layers if item.get("name")==layer]
        if not layers:raise ValueError("所选图层不存在")
    if len(layers)>MAX_LAYERS:
        raise ValueError("数据源图层过多，请指定某个内部图层")
    output=[]
    for entry in layers:
        name=str(entry.get("name") or "")
        fields=entry.get("fields") or []
        if not name or len(name)>MAX_NAME:continue
        if not isinstance(fields,list):fields=[]
        if len(fields)>MAX_FIELDS:raise ValueError("属性字段过多，不能完整展示")
        geometry=entry.get("geometryFields") or []
        primary=geometry[0] if geometry else {}
        if not isinstance(primary,dict):primary={}
        cols=[{"name":str(f.get("name") or "")[:200],
               "type":str(f.get("type") or "Unknown")[:100],
               "alias":str(f.get("alias") or "")[:200],
               "width":f.get("width") if isinstance(f.get("width"),int) else None,
               "precision":f.get("precision") if isinstance(f.get("precision"),int) else None,
               "nullable":f.get("nullable") is not False}
              for f in fields if isinstance(f,dict) and f.get("name")]
        output.append({"name":name,"geometry":str(primary.get("type") or "")[:100],
                       "featureCount":entry.get("featureCount") if isinstance(entry.get("featureCount"),int) else None,
                       "fidField":str(entry.get("fidColumnName") or "")[:150],
                       "fields":cols,"crs":_crs(primary.get("coordinateSystem"))})
    return {"path":str(source),"format":source.suffix.lower().lstrip("."),
            "driver":str(payload.get("driverShortName") or "")[:100],
            "datasetType":"vector","read_only":True,
            "size":source.stat().st_size if source.is_file() else None,
            "layers":output}


def search_directory(path=None,keyword="",extensions=None):
    """Browse one directory only; no recursive scan or filesystem mutation."""
    if not isinstance(keyword,str) or len(keyword)>MAX_TERM:
        raise ValueError("搜索内容过长")
    if extensions is None: extensions=[]
    if not isinstance(extensions,list) or len(extensions)>20:
        raise ValueError("文件类型筛选无效")
    allowed={".geojson",".json",".shp",".gdb",".gpkg",".mdb",".sqlite",
             ".db",".tab",".kml",".gml",".dxf",".csv",
             ".tif",".tiff",".vrt",".img",".jp2"}
    normal=set()
    for suffix in extensions:
        if not isinstance(suffix,str) or not re.fullmatch(r"\.[a-z0-9]{1,8}",suffix.lower()):
            raise ValueError("不支持的后缀筛选")
        if suffix.lower() not in allowed:raise ValueError("不允许的格式")
        normal.add(suffix.lower())
    result=local_files.browse(path)
    query=keyword.strip().casefold()
    filtered=[item for item in result["items"] if
              (item["folder"] or not normal or Path(item["name"]).suffix.lower() in normal)
              and (not query or query in item["name"].casefold())]
    return {**result,"items":filtered,"filteredCount":len(filtered),
            "filter":sorted(normal),"keyword":keyword.strip()}
