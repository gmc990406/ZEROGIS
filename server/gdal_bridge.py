"""Read-only GIS import through the verified local GDAL 3.12 command-line package.

The source reference project is never modified. GDAL transformation always
outputs EPSG:4326 coordinates for Leaflet. Execution is argv-only (no shell).
"""
from __future__ import annotations
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager

_ASCII_MIRROR_LOCK=threading.Lock()
_ASCII_MIRROR_CACHE={}

def ascii_safe_data_dir(source: Path, tag: str) -> str:
    """Return an ASCII path for PROJ_DATA/GDAL_DATA so Windows GDAL/PROJ
    binaries work even when the app is located under a non-ASCII folder."""
    raw = str(source)
    if raw.isascii() or os.name != "nt":
        return raw
    key = (raw, tag)
    cached = _ASCII_MIRROR_CACHE.get(key)
    if cached and Path(cached).is_dir():
        return cached
    with _ASCII_MIRROR_LOCK:
        cached = _ASCII_MIRROR_CACHE.get(key)
        if cached and Path(cached).is_dir():
            return cached
        try:
            buf = ctypes.create_unicode_buffer(1024)
            n = ctypes.windll.kernel32.GetShortPathNameW(raw, buf, 1024)
            if n and buf.value.isascii() and Path(buf.value).is_dir():
                _ASCII_MIRROR_CACHE[key] = buf.value
                return buf.value
        except Exception:
            pass
        bases = []
        for env_key in ("TEMP", "TMP", "LOCALAPPDATA", "ProgramData"):
            val = os.environ.get(env_key)
            if val and val.isascii():
                bases.append(Path(val))
        if not bases:
            bases.append(Path(tempfile.gettempdir()))
        base = bases[0]
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
        target = base / "zerogis-ascii-data" / f"{tag}-{digest}"
        marker = target / ".mirror_ready"
        try:
            if not marker.is_file():
                tmp_target = target.with_name(target.name + f".tmp-{os.getpid()}")
                if tmp_target.exists():
                    shutil.rmtree(tmp_target, ignore_errors=True)
                shutil.copytree(source, tmp_target, dirs_exist_ok=True)
                (tmp_target / ".mirror_ready").write_text(raw, encoding="utf-8")
                if not target.exists():
                    tmp_target.replace(target)
                else:
                    shutil.rmtree(tmp_target, ignore_errors=True)
            resolved = str(target)
            _ASCII_MIRROR_CACHE[key] = resolved
            return resolved
        except Exception:
            return raw

GDAL_HOME=Path(__file__).resolve().parents[1]/"third_party"/"gdal"
GDAL_BIN=GDAL_HOME/"bin"/"gdal"/"apps"
VECTOR_EXT={".shp",".geojson",".json",".gpkg",".gdb",".mdb",".sqlite",".db",".tab",".kml",".gml",".dxf",".csv"}
RASTER_EXT={".tif",".tiff",".vrt",".img",".jp2",".j2k",".asc",".dem",".ecw",".sid",".nc",".grd",".ers",".bil",".bip",".bsq",".rst",".png",".jpg",".jpeg",".bmp"}
MAX_GEOJSON_BYTES=20*1024*1024
MAX_FEATURES=30000
def available():
 return (GDAL_BIN/"ogr2ogr.exe").is_file() and (GDAL_BIN/"gdalinfo.exe").is_file() and (GDAL_HOME/"bin"/"proj9"/"share"/"proj.db").is_file()
def environment():
 e=dict(os.environ)
 e.pop("GEOWORKSPACE_DIAG_KEY",None)  # Desktop diagnostic capability must not reach GIS subprocesses.
 bins=[GDAL_HOME/"bin"/"gdal",GDAL_HOME/"bin",GDAL_HOME/"bin"/"proj9"]
 parent=[part for part in e.get("PATH","").split(os.pathsep)
         if "python_code" not in part.casefold()]
 e["PATH"]=os.pathsep.join([*map(str,bins),*parent])
 for variable in ("PYTHONPATH","PYTHONHOME","QGIS_PREFIX_PATH","OSGEO4W_ROOT"):
  if "python_code" in e.get(variable,"").casefold():
   e.pop(variable,None)
 e["PROJ_DATA"]=ascii_safe_data_dir(GDAL_HOME/"bin"/"proj9"/"share", "proj")
 e["PROJ_LIB"]=e["PROJ_DATA"]
 e["GDAL_DATA"]=ascii_safe_data_dir(GDAL_HOME/"bin"/"gdal-data", "gdal-data")
 e["GDAL_DRIVER_PATH"]=str(GDAL_HOME/"bin"/"gdal"/"plugins")
 e["CPL_TMPDIR"]=e.get("ZERO_TEMP_DIR") or e.get("TEMP") or e.get("TMP") or ""
 # Do not download EPSG transformation grids from the network.
 e["PROJ_NETWORK"]="OFF"
 for key in ("PGPASSWORD","PGOPTIONS","PGCONNECT_TIMEOUT","GDAL_HTTP_USERPWD","GDAL_HTTP_AUTH"):e.pop(key,None)
 e.update(getattr(_CANCEL,"settings",{}))
 # Keep sources read-only: do not write .aux.xml beside the dataset.
 e["GDAL_PAM_ENABLED"]="NO"
 return e
_CANCEL=threading.local()


class GdalAborted(Exception):
    """An obsolete GIS operation cancelled by its own session."""


@contextmanager
def environment_scope(settings):
    allowed={"PGPASSWORD","PGCONNECT_TIMEOUT","PGOPTIONS","GDAL_HTTP_USERPWD","GDAL_HTTP_AUTH","GDAL_HTTP_TIMEOUT","OGR_WFS_PAGING_ALLOWED","OGR_WFS_PAGE_SIZE","MSSQLSPATIAL_LIST_ALL_TABLES"}
    if not isinstance(settings,dict) or set(settings)-allowed or any(not isinstance(v,str) for v in settings.values()):
        raise ValueError("GIS连接环境无效")
    previous=getattr(_CANCEL,"settings",{})
    _CANCEL.settings=dict(settings)
    try:yield
    finally:_CANCEL.settings=previous

@contextmanager
def cancel_scope(event):
    previous=getattr(_CANCEL,"event",None)
    _CANCEL.event=event
    try:yield
    finally:_CANCEL.event=previous


def _spawn(program,*args,timeout=50,limit=MAX_GEOJSON_BYTES):
 if not available():raise ValueError("本机空间引擎不可用，请检查软件安装完整性")
 exe=GDAL_BIN/program
 if not exe.is_file():raise ValueError("缺少 GIS 处理组件："+program)
 return _spawn_path(exe,*args,timeout=timeout,limit=limit)


def _spawn_path(exe,*args,timeout,limit):
 event=getattr(_CANCEL,"event",None)
 if event is not None and event.is_set():raise GdalAborted("旧任务已取消")
 try:
  proc=subprocess.Popen([str(exe),*map(str,args)],env=environment(),
      stdout=subprocess.PIPE,stderr=subprocess.PIPE,
      creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
 except OSError as ex:raise ValueError("无法启动空间处理进程："+str(ex)) from ex
 start=time.monotonic()
 try:
  while True:
   if event is not None and event.is_set():raise GdalAborted("旧任务已取消")
   remaining=timeout-(time.monotonic()-start)
   if remaining<=0:raise ValueError("GIS 数据处理超时，请缩小数据范围")
   try:
    out,err=proc.communicate(timeout=min(.2,remaining))
    break
   except subprocess.TimeoutExpired:
    continue
  if event is not None and event.is_set():raise GdalAborted("旧任务已取消")
  if proc.returncode:
   explanation=err.decode("utf-8",errors="replace").strip()[-1300:]
   raise ValueError("空间引擎无法解析数据："+(explanation or "不支持的格式、图层或坐标转换"))
  if len(out)>limit:raise ValueError(f"GIS单批结果超过{limit//(1024*1024)}MiB，请缩小视野或降低分批条数")
  return out
 finally:
  # Ensure obsolete processes actually stop and release operating-system resources.
  if proc.poll() is None:
   proc.terminate()
   try:proc.communicate(timeout=1.5)
   except subprocess.TimeoutExpired:
    proc.kill();proc.communicate()

def run(program,*args,timeout=50,limit=MAX_GEOJSON_BYTES):
 # Interactive and viewport callers already hold their own lease. A task thread
 # binds BACKGROUND so the real ogr process takes a background slot instead.
 from gdal_runtime import BACKGROUND
 with BACKGROUND.slot():
  return _spawn(program,*args,timeout=timeout,limit=limit)

def text_json(program,*args,allow_invalid_utf8=False,**kwargs):
 return _decode_json(run(program,*args,**kwargs),allow_invalid_utf8)


def _attribute_tool(*args,timeout=35,limit=16*1024*1024):
 from gdal_runtime import BACKGROUND
 exe=GDAL_HOME.parents[1]/"native"/"bin"/"AttributeFids"/"gw_attribute_fids.exe"
 if not available() or not exe.is_file():raise ValueError("本机按 FID 读取组件不可用")
 with BACKGROUND.slot():
  return _spawn_path(exe,*args,timeout=timeout,limit=limit)

def attribute_fid_features(path,name,fids):
 return _decode_json(_attribute_tool(path,name,*fids),True)

def source_fid_geometries(path,name,fids):
 return _decode_json(_attribute_tool("--geometry",path,name,*fids),False)["features"]

def export_source_dxf(path,name,target,fids):
 _attribute_tool("--dxf",path,name,target,*(fids or ()),timeout=240,limit=64*1024)

def write_graphics_package(target, source=None, layer=None, selection=None, *, append=False):
 if source is None:
  args=("--graphics-create",target)
 else:
  args=("--graphics-append" if append else "--graphics-write",source,layer,target)
  if selection is not None:args+= (selection,)
 return _decode_json(_attribute_tool(*args,timeout=900,limit=64*1024),False)


def filegdb_live_fids(path,name,cancel):
 """Read verified physical live slots without materializing attributes or geometry."""
 from gdal_runtime import BACKGROUND
 exe=GDAL_HOME.parents[1]/"native"/"bin"/"AttributeFids"/"gw_attribute_fids.exe"
 if not available() or not exe.is_file():raise ValueError("本机 FileGDB FID 读取组件不可用")
 with BACKGROUND.slot() as signal, cancel_scope(signal or cancel):
  result=_decode_json(_spawn_path(exe,"--filegdb-fids",path,name,timeout=50,limit=64*1024*1024),False)
 return result if result["supported"] else None

def _decode_json(b,allow_invalid_utf8):
 try:
  return json.loads(b.decode("utf-8-sig"))
 except UnicodeDecodeError as ex:
  if allow_invalid_utf8:
   # Preserve valid GIS geometry and attributes; replace only unrecoverable bytes.
   try:return json.loads(b.decode("utf-8-sig",errors="replace"))
   except ValueError as parse_error:raise ValueError("GIS属性文本损坏，当前批次无法解析") from parse_error
  raise ValueError("空间引擎返回了非 UTF-8 属性数据") from ex
 except ValueError as ex:raise ValueError("GDAL 返回了无效格式数据") from ex
def capabilities():
 if not available():return {"available":False,"formats":[],"crs":"无法加载 GDAL"}
 return {"available":True,"engine":"GDAL/OGR 3.12","vector":sorted(VECTOR_EXT),"raster":sorted(RASTER_EXT),
         "gdb":True,"mdb":"依赖 PGeo 驱动及 Access ODBC，实际结果以尝试读取为准",
         "crs":"自动根据源 CRS 重投影至 EPSG:4326；缺少或不明 CRS 不作猜测"}
def layers(path):
 p=Path(path)
 if p.suffix.lower() not in VECTOR_EXT:raise ValueError("不是可枚举表/图层的数据源")
 # Bounding dataset scan: GDAL-info reports layer names; no raster scanning here.
 fast_count=p.suffix.lower() in {".gdb",".gpkg",".shp"}
 args=["ogrinfo.exe","-ro","-so","-al","-json","-noextent"]
 if not fast_count:args.append("-nocount")
 args.append(str(p))
 data=text_json(*args,timeout=40)
 return {"path":str(p),"driver":data.get("driverShortName",""),
         "layers":[{"name":l.get("name",""),"geometry":", ".join(g.get("type","") for g in l.get("geometryFields",[])),
                    "count":l.get("featureCount"),"fidField":l.get("fidColumnName") or "",
                    "fieldAliases":{f["name"]:f["alias"] for f in l.get("fields",[]) if f.get("name") and f.get("alias")}}
                   for l in data.get("layers",[]) if l.get("name")]}
def vector(path,layer=None):
 p=Path(path)
 catalog=layers(p)
 names=[x["name"] for x in catalog["layers"]]
 if layer:
  if layer not in names:raise ValueError("所选图层不在数据源中")
 elif len(names)==1:layer=names[0]
 elif len(names)>1:
  raise ValueError("数据源包含多个表，请先选择要导入的图层")
 else:raise ValueError("该数据源没有可读取的矢量图层")
 # -t_srs reprojects features; GDAL will reject missing/unreadable source CRS.
 source_def=next(l for l in catalog["layers"] if l["name"]==layer)
 is_table=not source_def.get("geometry") or source_def["geometry"].strip().lower() in ("none",)
 arguments=["-f","GeoJSON","/vsistdout/",str(p),layer,"-preserve_fid"]
 if not is_table:arguments+=["-t_srs","EPSG:4326"]
 arguments+=["-lco","RFC7946=YES"]
 raw=text_json("ogr2ogr.exe",*arguments,timeout=65,allow_invalid_utf8=True)
 if raw.get("type")!="FeatureCollection":raise ValueError("无法将此表转换为 GeoJSON")
 feats=raw.get("features",[])
 if len(feats)>MAX_FEATURES:raise ValueError("单次图层超出3万个要素")
 return {"name":layer,"path":str(p),"layer":layer,"driver":catalog["driver"],"kind":"table" if is_table else _kind(feats),"encodingWarning":any("\ufffd" in str(f.get("properties",{})) for f in feats),
         "crs":"EPSG:4326","sourceCrs":"GDAL源图层定义（已重投影）",
         "count":len(feats),"geojson":{"type":"FeatureCollection","features":feats}}
def _kind(feats):
 kinds={f.get("geometry",{}).get("type","") for f in feats if f.get("geometry")}
 return "point" if kinds and all("Point" in k for k in kinds) else "line" if kinds and all("LineString" in k for k in kinds) else "polygon"
def raster(path, mode="imagery"):
 if mode not in ("imagery", "dem"):raise ValueError("栅格预览模式无效")
 import tempfile,math
 p=Path(path);pam_args=["--config","GDAL_PAM_ENABLED","YES"] if Path(str(p)+".aux.xml").is_file() else []
 data=text_json("gdalinfo.exe",*pam_args,"-json",str(p),timeout=45)
 if not data.get("coordinateSystem"):raise ValueError("栅格缺少坐标系，不能猜测定位")
 corners=data.get("wgs84Extent",{}).get("coordinates",[])
 if not corners or not corners[0]:raise ValueError("栅格缺少可转换到WGS84的地理定位信息")
 pts=corners[0];xs=[float(c[0]) for c in pts];ys=[float(c[1]) for c in pts]
 if any(not math.isfinite(v) for v in [*xs,*ys]):raise ValueError("栅格地理范围无效")
 west,east=min(xs),max(xs);south,north=max(-85.0511287798066,min(ys)),min(85.0511287798066,max(ys))
 if not -180<=west<east<=180 or not south<north:raise ValueError("栅格范围不在可显示的WebMercator区域内，或跨越日期变更线")
 bands=data.get("bands",[])
 if not bands:raise ValueError("栅格没有图像波段")
 if mode=="dem" and len(bands)!=1:raise ValueError("DEM显示当前要求单波段；多波段高程源需先明确选择波段")
 half=20037508.342789244
 merc_x=lambda lon:lon/180*half
 merc_y=lambda lat:math.log(math.tan(math.pi/4+math.radians(lat)/2))*half/math.pi
 box=[merc_x(west),merc_y(south),merc_x(east),merc_y(north)]
 dx,dy=box[2]-box[0],box[3]-box[1]
 width=max(1,round(1024*dx/max(dx,dy)));height=max(1,round(1024*dy/max(dx,dy)))
 with tempfile.TemporaryDirectory(prefix="gw-raster-",dir=os.environ.get("ZERO_TEMP_DIR")) as temp:
  warped=Path(temp)/"display.vrt"
  # Warp source pixels (including rotation and nonlinear CRS) before image overlay.
  run("gdalwarp.exe",*pam_args,"-q","-of","VRT","-t_srs","EPSG:3857","-te",*map(str,box),
      "-ts",str(width),str(height),"-r","bilinear","-dstalpha",str(p),str(warped),timeout=65,limit=10000)
  has_alpha=any(str(b.get("colorInterpretation") or "").lower()=="alpha" for b in bands)
  alpha_idx=len(bands) if has_alpha else len(bands)+1
  data_idx=[i+1 for i,b in enumerate(bands) if str(b.get("colorInterpretation") or "").lower()!="alpha"] or [1]
  non_byte=any(str(bands[i-1].get("type") or "Byte")!="Byte" for i in data_idx[:3])
  arguments=["-q","-of","PNG","-ot","Byte"]
  if mode=="dem":arguments+=["-b","1","-b",str(alpha_idx),"-scale_1"]
  elif len(data_idx)<=2:
   arguments+=["-b",str(data_idx[0]),"-b",str(alpha_idx)]
   if non_byte:arguments+=["-scale_1"]
  else:
   arguments+=["-b",str(data_idx[0]),"-b",str(data_idx[1]),"-b",str(data_idx[2]),"-b",str(alpha_idx)]
   if non_byte:arguments+=["-scale_1","-scale_2","-scale_3"]
  arguments += [str(warped),"/vsistdout/"]
  img=run("gdal_translate.exe",*arguments,timeout=65,limit=5_000_000)
 if not img.startswith(b"\x89PNG\r\n\x1a\n"):raise ValueError("栅格显示图像生成失败")
 return {"name":p.stem,"path":str(p),"kind":"raster","count":0,"features":[],"crs":"EPSG:4326",
   "raster":{"bounds":[[south,west],[north,east]],"dataUrl":"data:image/png;base64,"+base64.b64encode(img).decode("ascii"),
     "width":data.get("size",[0,0])[0],"height":data.get("size",[0,0])[1],"displayWidth":width,"displayHeight":height,
     "bandCount":len(bands),"mode":mode,"noDataValue":bands[0].get("noDataValue") if mode=="dem" else None,
     "displayCrs":"EPSG:3857","reprojected":True},
   "note":("DEM单波段灰度显示；" if mode=="dem" else "")+
     "源像素已按实际CRS及旋转参数重投影至WebMercator，NoData使用透明通道；仍为最长边1024像素显示代理，原分辨率瓦片/色带及高程分析仍未验收"}
