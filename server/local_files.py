"""Authenticated local GIS file browser; creation is restricted to project/workspace."""
from pathlib import Path
import os,re,json,string
import gdal_bridge
import gdal_stream
PROJECT=Path(__file__).resolve().parents[1]
WORKSPACE=PROJECT/"workspace"
READABLE={".geojson",".json",".vct",".xml",".zglayer",".qlr",".lyrx"} | gdal_bridge.VECTOR_EXT | gdal_bridge.RASTER_EXT
BROWSABLE=READABLE | {".xlsx",".txt",".tsv",".sde",".dbf"}
VECTOR_BROWSE_EXT=gdal_bridge.VECTOR_EXT | {".geojson",".json",".vct"}
TABLE_BROWSE_EXT={".csv",".tsv",".txt",".xlsx",".dbf",".gpkg",".sqlite",".db",".mdb"}
PROJECT_FILES=(".zgis", ".zgproj.json")
BROWSE_MODES=frozenset(("data","raster","vector","table","project","folder","all"))
def _project_file(name):
 return str(name).casefold().endswith(PROJECT_FILES)
def _normalize_exts(exts):
 if not exts:
  return None
 if isinstance(exts,str):
  raw=[part.strip() for part in exts.split(",")]
 else:
  raw=[str(part).strip() for part in exts]
 out=frozenset(("."+s.lstrip(".")).casefold() for s in raw if s and s.lstrip("."))
 return out or None
_HIDDEN_NAMES=frozenset(("system volume information","__pycache__","thumbs.db","desktop.ini"))
def _is_hidden_entry(item):
 name=str(getattr(item,"name","") or "")
 if not name:return True
 if name.startswith((".", "$", "~$")):return True
 return name.casefold() in _HIDDEN_NAMES
def _browse_visible(item,mode,allowed_exts=None):
 try:
  if _is_hidden_entry(item):return False
  suffix=item.suffix.casefold()
  dataset=item.is_dir() and suffix==".gdb"
  if item.is_dir():
   if dataset:
    if allowed_exts is not None:
     return ".gdb" in allowed_exts
    return mode in ("data","vector","all")
   return True
  if mode=="folder":return False
  if mode=="project":return item.is_file() and _project_file(item.name)
  if allowed_exts is not None:
   if _project_file(item.name) and suffix not in allowed_exts:
    return False
   return item.is_file() and suffix in allowed_exts
  if mode=="raster":return item.is_file() and suffix in gdal_bridge.RASTER_EXT
  if mode=="vector":return item.is_file() and suffix in VECTOR_BROWSE_EXT and not _project_file(item.name)
  if mode=="table":return item.is_file() and suffix in TABLE_BROWSE_EXT and not _project_file(item.name)
  if mode=="data":return item.is_file() and suffix in BROWSABLE and not _project_file(item.name)
  return item.is_file() and (suffix in BROWSABLE or _project_file(item.name))
 except OSError:
  return False
MAX_BYTES=15_000_000
def drives():
 if os.name=="nt":
  import ctypes
  bits=ctypes.windll.kernel32.GetLogicalDrives()
  return [f"{ch}:\\" for i,ch in enumerate(string.ascii_uppercase) if bits&(1<<i)]
 return [str(Path.home().anchor)]
def resolve(v):
 s=str(v or WORKSPACE).strip()
 if s.startswith("\\\\"):raise ValueError("不允许网络共享路径")
 p=Path(s).expanduser()
 if not p.is_absolute():raise ValueError("仅接受本机绝对路径")
 return p.resolve()
def browse(path=None,mode="data",exts=None):
 """Authenticated directory view. GIS import and project opening use separate filters.

 Filter *before* the 350-entry display limit so unrelated files cannot hide a
 matching .zgis, and never classify an encrypted project as a GIS data source.
 """
 if mode not in BROWSE_MODES:
  raise ValueError("不支持的文件浏览模式")
 allowed_exts=_normalize_exts(exts)
 p=resolve(path)
 if p.is_file():
  p=p.parent
 if not p.is_dir():raise ValueError("目录不存在")
 try:
  contents=sorted(p.iterdir(),key=lambda x:(not x.is_dir(),x.name.casefold()))
 except OSError as ex:raise ValueError(f"无权访问：{ex}") from ex
 filtered=[x for x in contents if _browse_visible(x,mode,allowed_exts)]
 items=[]
 for x in filtered[:350]:
  try:
   suffix=x.suffix.casefold()
   dataset=suffix==".gdb" and x.is_dir()
   project_file=x.is_file() and _project_file(x.name)
   items.append({"name":x.name,"path":str(x),"folder":x.is_dir() and not dataset,"dataset":dataset,
     "type":"project" if project_file else "raster" if suffix in gdal_bridge.RASTER_EXT else
       "table" if suffix==".xlsx" else "vector" if dataset or suffix in READABLE and not x.is_dir() else "directory",
     "size":None if x.is_dir() else x.stat().st_size})
  except OSError:pass
 wr=WORKSPACE.resolve()
 import project_store
 try:
  project_store._require_project_directory(p)
  project_allowed=os.access(p,os.W_OK)
 except (ValueError,OSError):
  project_allowed=False
 desktop_dir=Path.home()/"Desktop"
 return {"path":str(p),"parent":str(p.parent) if p!=p.parent else "",
         "drives":drives(),"workspace":str(wr),
         "desktop":str(desktop_dir) if desktop_dir.is_dir() else "",
         "items":items,
         "truncated":len(filtered)>350,"mode":mode,
         "createAllowed":p==wr or wr in p.parents,"projectCreateAllowed":project_allowed}

def create(parent,name,kind):
 base=resolve(parent); wr=WORKSPACE.resolve()
 if base!=wr and wr not in base.parents:raise ValueError("仅允许在本项目 workspace 中创建文件")
 if not base.is_dir():raise ValueError("目录不存在")
 n=str(name or "").strip()
 if not (1<=len(n)<=100) or re.search(r'[<>:"/\\|?*\x00-\x1f]',n) or n.startswith(".") or n.endswith((".", " ")):
  raise ValueError("文件名不合法")
 if n.split(".")[0].upper() in ("CON","PRN","AUX","NUL","COM1","LPT1"):raise ValueError("保留文件名")
 dest=base/n
 if kind=="folder":dest.mkdir(exist_ok=False)
 elif kind=="geojson":
  if dest.suffix.lower()!=".geojson":raise ValueError("空间文件应使用 .geojson 扩展名")
  with dest.open("x",encoding="utf-8") as f:json.dump({"type":"FeatureCollection","features":[]},f,ensure_ascii=False,indent=2)
 else:raise ValueError("不支持创建此类型")
 return {"path":str(dest),"name":n,"kind":kind}
def valid_features(obj):
 if not isinstance(obj,dict):raise ValueError("GeoJSON 文件无效")
 crs=obj.get("crs")
 if crs and not any(z in str(crs).upper() for z in ("4326","CRS84","WGS84")):
  raise ValueError("当前坐标系暂不支持直接转换，请先投影为 WGS84 经纬度")
 kind=obj.get("type")
 if kind=="FeatureCollection": feats=obj.get("features")
 elif kind=="Feature":feats=[obj]
 elif kind in ("Point","MultiPoint","LineString","MultiLineString","Polygon","MultiPolygon"):
  feats=[{"type":"Feature","geometry":obj,"properties":{}}]
 else:raise ValueError("不是 GeoJSON 要素或要素集合")
 if not isinstance(feats,list) or len(feats)>30000:raise ValueError("要素数量不合法或超出限制")
 def coords(a):
  if isinstance(a,(list,tuple)) and len(a)>=2 and all(isinstance(z,(float,int)) for z in a[:2]):yield a[:2]
  elif isinstance(a,(list,tuple)):
   for b in a:yield from coords(b)
 for f in feats:
  if not isinstance(f,dict) or f.get("type")!="Feature":raise ValueError("要素类型无效")
  g=f.get("geometry")
  if not g:continue
  if g.get("type") not in ("Point","MultiPoint","LineString","MultiLineString","Polygon","MultiPolygon"):raise ValueError("暂不支持此几何类型")
  for x,y in coords(g.get("coordinates",[])):
   if not -180<=x<=180 or not -90<=y<=90:raise ValueError("坐标超出 WGS84 经纬度范围")
 return feats
def read_gis(path,layer=None,raster_mode="imagery"):
 if raster_mode not in ("imagery","dem"):raise ValueError("栅格显示模式无效")
 p=resolve(path)
 if _project_file(p.name):raise ValueError("工程文件不能作为 GIS 数据源导入")
 if not p.exists() or p.suffix.lower() not in READABLE:raise ValueError("不支持的 GIS 文件格式或路径不存在")
 if p.is_dir() and p.suffix.lower()!=".gdb":raise ValueError("仅 GDB 容器可以按目录导入")
 if p.suffix.lower() in gdal_bridge.RASTER_EXT:return gdal_bridge.raster(p,raster_mode)
 # Large source: only a small preview and a viewport-only source reference.
 if gdal_stream.is_large(p):return gdal_stream.open_layer(p,layer)
 if gdal_bridge.available():
  result=gdal_bridge.vector(p,layer)
  valid_features(result["geojson"])
  return result
 if not p.is_file() or p.suffix.lower() not in (".geojson",".json",".shp"):raise ValueError("当前环境空间引擎未就绪，仅支持 GeoJSON/SHP")
 if p.stat().st_size>MAX_BYTES:raise ValueError("演示版单文件上限 15 MB")
 if p.suffix.lower() in (".json",".geojson"):
  try:data=json.loads(p.read_text(encoding="utf-8-sig"))
  except (OSError,UnicodeError,json.JSONDecodeError) as ex:raise ValueError(f"读取失败：{ex}") from ex
  feats=valid_features(data)
 else:
  try:import shapefile
  except ImportError as ex:raise ValueError("缺少 pyshp 依赖") from ex
  prj=p.with_suffix(".prj")
  if not prj.is_file():raise ValueError("SHP 缺少 PRJ 坐标系说明，拒绝猜测")
  wkt=prj.read_text(encoding="utf-8-sig",errors="ignore").upper()
  if not ("GEOGCS" in wkt or "GEOGCRS" in wkt) or not any(n in wkt for n in ("WGS_1984","WGS 84","WGS_84")):
   raise ValueError("SHP 当前坐标系暂不支持，请先转换为 WGS84 经纬度")
  with shapefile.Reader(str(p),encoding="utf-8",encodingErrors="replace") as r:
   if len(r)>30000:raise ValueError("SHP 要素超限")
   feats=[{"type":"Feature","id":str(i+1),"geometry":row.shape.__geo_interface__,"properties":row.record.as_dict()} for i,row in enumerate(r.iterShapeRecords())]
  feats=valid_features({"type":"FeatureCollection","features":feats})
 types={f.get("geometry",{}).get("type","") for f in feats if f.get("geometry")}
 k="point" if types and all("Point" in t for t in types) else "line" if types and all("LineString" in t for t in types) else "polygon"
 return {"name":p.stem,"path":str(p),"kind":k,"geojson":{"type":"FeatureCollection","features":feats},"count":len(feats),"crs":"EPSG:4326"}

def save_geojson(parent,name,content):
 base=resolve(parent);wr=WORKSPACE.resolve()
 if base!=wr and wr not in base.parents:raise ValueError("仅允许保存到项目 workspace 内")
 if not base.is_dir():raise ValueError("目录不存在")
 n=str(name or "").strip()
 if not (1<=len(n)<=100) or re.search(r'[<>:"/\\|?*\x00-\x1f]',n) or n.startswith(".") or n.endswith((".", " ")):
  raise ValueError("目标文件名不合法")
 if not n.lower().endswith(".geojson"):raise ValueError("仅支持保存 GeoJSON 数据")
 feats=valid_features(content)
 dest=base/n
 with dest.open("x",encoding="utf-8") as f:
  json.dump({"type":"FeatureCollection","features":feats},f,ensure_ascii=False,indent=2)
 return {"path":str(dest),"name":n,"count":len(feats)}

WORKSPACE.mkdir(parents=True,exist_ok=True)
