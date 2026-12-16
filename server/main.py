"""WebGIS Studio local-only prototype. Python stdlib, no external server dependencies."""
from __future__ import annotations
import hashlib
import os
import hmac
import json
import math
import re
import secrets
import sys
import threading
import time
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import spatial_selection as _preload_spatial
_preload_spatial._get_gdal()
import sqlite3
from diagnostics import install as install_diagnostics
DIAGNOSTICS = install_diagnostics()
def _probe_gdal():
    try:
        GDAL_WORK.snapshot()
        return bool(gis_core_client.ready())
    except Exception:
        return False
def _probe_tasks():
    try:
        return TASKS is not None
    except Exception:
        return False
DIAGNOSTICS._probes.extend([("python.gdal", _probe_gdal), ("python.tasks", _probe_tasks)])
DIAGNOSTICS.heartbeat("python.gdal", active=_probe_gdal())
DIAGNOSTICS.heartbeat("python.tasks", active=_probe_tasks())
from task_runtime import EDIT_TASK_KINDS, TABLE_SELECTION_TASKS, TASKS, TaskCancelled, TaskError, owner_key
import tool_registry
import source_inspect
import local_files as filesystem
import data_transfer
import data_catalog
import attribute_search
import source_quality
import layer_sources
import attribute_table_ops
import xy_table
import project_runtime
import project_history
import gdal_stream
import gis_core_client
from edit_sessions import EDITOR, EditError
from gdal_runtime import GDAL_WORK, GdalCancelled, GdalBusy
from gdal_bridge import GdalAborted
from spatial_selection import select_spatial
from urllib.parse import parse_qs, unquote, urlsplit

EDITOR.prepare_tables_with(TASKS.executor.submit)

_TASK_IN_PATH = re.compile(r"/[a-f0-9]{32}(?=/|$)")

def _public_route(path):
    # Shared diagnostics must not carry another session's task id.
    return _TASK_IN_PATH.sub("/[task]", path)

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
LOGIN_PREFS_FILE = ROOT / "workspace" / ".login_prefs.json"

def _dpapi_protect(raw: bytes) -> bytes:
    if os.name != "nt":
        return raw
    try:
        import ctypes
        from ctypes import wintypes
        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]
        in_blob = DATA_BLOB(len(raw), ctypes.create_string_buffer(raw, len(raw)))
        out_blob = DATA_BLOB()
        if ctypes.windll.crypt32.CryptProtectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
            try:
                return ctypes.string_at(out_blob.pbData, out_blob.cbData)
            finally:
                ctypes.windll.kernel32.LocalFree(out_blob.pbData)
    except Exception:
        pass
    return raw

def _dpapi_unprotect(raw: bytes) -> bytes:
    if os.name != "nt":
        return raw
    try:
        import ctypes
        from ctypes import wintypes
        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]
        in_blob = DATA_BLOB(len(raw), ctypes.create_string_buffer(raw, len(raw)))
        out_blob = DATA_BLOB()
        if ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
            try:
                return ctypes.string_at(out_blob.pbData, out_blob.cbData)
            finally:
                ctypes.windll.kernel32.LocalFree(out_blob.pbData)
    except Exception:
        pass
    return raw

def _save_remembered_login(username: str, password: str) -> None:
    import base64
    try:
        LOGIN_PREFS_FILE.parent.mkdir(parents=True, exist_ok=True)
        secret = _dpapi_protect(password.encode("utf-8"))
        payload = {"remember": True, "username": username, "secret": base64.b64encode(secret).decode("ascii")}
        LOGIN_PREFS_FILE.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass

def _clear_remembered_login() -> None:
    try:
        if LOGIN_PREFS_FILE.exists():
            LOGIN_PREFS_FILE.unlink()
    except Exception:
        pass

def _load_remembered_login() -> dict | None:
    import base64
    try:
        if not LOGIN_PREFS_FILE.exists():
            return None
        data = json.loads(LOGIN_PREFS_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not data.get("remember") or not data.get("username"):
            return None
        raw = base64.b64decode(str(data.get("secret") or ""))
        pwd = _dpapi_unprotect(raw).decode("utf-8")
        return {"remember": True, "username": str(data["username"]), "password": pwd}
    except Exception:
        return None
PORT = 8770
USER = "admin"
PASSWORD = "123456"  # Loopback-only development default; override before any network deployment.
SESSIONS: dict[str, dict] = {}
LOCK = threading.Lock()
# Project files use their own lock inside ProjectRuntime. Do not hold LOCK across saves.
PROJECTS = project_runtime.ProjectRuntime()
STARTED = time.time()
# One priority-aware GDAL coordinator owns slots and cancellation leases.
# Rendering and attribute requests no longer contend for all worker capacity.
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png", ".svg": "image/svg+xml",
    ".woff": "font/woff", ".woff2": "font/woff2",
    ".json": "application/json; charset=utf-8",
}

def ring(cx, cy, dx, dy):
    return [[cx - dx, cy - dy], [cx + dx, cy - dy],
            [cx + dx, cy + dy], [cx - dx, cy + dy],
            [cx - dx, cy - dy]]

def feat(kind, geom, props, fid):
    return {"type":"Feature", "id": fid, "properties":props,
            "geometry":{"type":kind, "coordinates":geom}}

def demo_layers():
    # Synthetic data only. Not derived from real cadastral / property records.
    origin = (118.77350, 32.05372)
    parcels = []
    buildings = []
    for row in range(3):
        for col in range(4):
            i = row * 4 + col + 1
            x = origin[0] + (col-1.5)*.00315
            y = origin[1] + (row-1)*.00243
            parcels.append(feat("Polygon", [ring(x,y,.00144,.00110)],
                 {"编号":f"ZD-{i:03d}","名称":f"第{i:02d}地块",
                  "用途": ["工业","公共管理","商业","绿地"][i%4],
                  "面积_m2":round(31000 + (i%5)*1800,1),"状态":"正常"},f"parcel-{i}"))
            for j in range(2):
                bx=x+(-.00055 if j==0 else .00055)
                by=y+(-.00013 if j==0 else .00017)
                buildings.append(feat("Polygon",[ring(bx,by,.00037,.00036)],
                  {"编号":f"JZ-{i:03d}-{j+1}",
                  "名称":f"{i}号地块-{j+1}号楼",
                  "层数":2+(i+j)%9,
                  "高度_m":round(9+(i+j)%7*5,1),
                  "分类":["办公","生产","仓储","配套"][i%4]},
                  f"building-{i}-{j}"))
    roads = []
    for i in range(4):
        x=origin[0]+(i-1.5)*.00315+.0016
        roads.append(feat("LineString",[[x,origin[1]-.0042],[x,origin[1]+.0043]],
            {"编号":f"DL-{i+1:02d}","名称":f"纵向道路{i+1}","道路等级":"园区支路"} ,f"road-v{i}"))
    for i in range(3):
        y=origin[1]+(i-1)*.00243+.00122
        roads.append(feat("LineString",[[origin[0]-.0065,y],[origin[0]+.0065,y]],
            {"编号":f"DL-{i+5:02d}","名称":f"横向道路{i+1}","道路等级":"园区主路"},f"road-h{i}"))
    controls = []
    for i in range(9):
        lon=origin[0]+((i%3)-1)*.0046
        lat=origin[1]+((i//3)-1)*.0030
        controls.append(feat("Point",[lon,lat],
          {"编号":f"JZD-{i+1:03d}","名称":f"控制点{i+1}",
           "高程_m":round(12.5+i*.6,2),"等级":"三级"},f"control-{i}"))
    return [
      {"id":"parcels","name":"权籍宗地","kind":"polygon","color":"#d8ac65","visible":True,"features":parcels},
      {"id":"buildings","name":"建筑物","kind":"polygon","color":"#4f9ed9","visible":True,"features":buildings},
      {"id":"roads","name":"道路中心线","kind":"line","color":"#4ccdb9","visible":True,"features":roads},
      {"id":"control","name":"测量控制点","kind":"point","color":"#f18882","visible":True,"features":controls}
    ]

LAYERS = demo_layers()

def validate_geometry(feature):
    geom = feature.get("geometry") or {}
    kind = geom.get("type")
    positions = []
    def walk(v):
        if isinstance(v,list) and v and isinstance(v[0],(float,int)):
            if len(v)<2 or not all(isinstance(n,(int,float)) and math.isfinite(n) for n in v[:2]):
                raise ValueError("invalid coordinate")
            if abs(v[0])>180 or abs(v[1])>90:
                raise ValueError("out-of-range WGS84")
            positions.append(v)
        elif isinstance(v,list):
            for a in v: walk(a)
    walk(geom.get("coordinates"))
    if not positions: return "空几何"
    if kind not in ("Point","LineString","Polygon","MultiPoint","MultiLineString","MultiPolygon"):
        return "未知几何类型"
    if kind=="LineString" and len(positions)<2: return "线段顶点不足"
    if kind=="Polygon":
        for r in geom["coordinates"]:
            if len(r)<4 or r[0][:2]!=r[-1][:2]: return "面环未闭合"
    return None

def submit_toolbox_task(owner, kind, params, retry_of=None):
    if kind=="layer_source":
        if not retry_of:raise ValueError("请通过已授权的图层来源入口启动任务")
        return TASKS.start(owner,kind,[],validate_geometry,params=layer_sources.validate(params),retry_of=retry_of)
    if kind=="vct_import":
        import vct_import
        checked=vct_import.validate(params)
        return TASKS.start(owner,kind,[],validate_geometry,params=checked,retry_of=retry_of)
    if kind=="batch_inspect":
        try:
            checked=tool_registry.validate(kind, {} if params is None else params)
        except ValueError as ex:
            raise tool_registry.SchemaRejected(str(ex)) from ex
        with GDAL_WORK.job("interactive", owner, wait=20):
            for item in checked["items"]:
                source_inspect.preflight(item["path"], item["layer"])
        return TASKS.start(owner, kind, [], validate_geometry, params=checked, retry_of=retry_of)
    if kind in ("source_inspect","vector_export","raster_export","vector_buffer","vector_intersection","vector_clip"):
        checked=tool_registry.validate(kind, {} if params is None else params)
        if kind=="source_inspect":
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight(checked["path"], checked["layer"])
        elif kind=="vector_export":
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight_export(checked)
        elif kind=="vector_buffer":
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight_buffer(checked)
        elif kind=="vector_intersection":
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight_intersection(checked)
        elif kind=="vector_clip":
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight_clip(checked)
        else:
            with GDAL_WORK.job("interactive", owner, wait=20):
                source_inspect.preflight_raster(checked)
        return TASKS.start(owner, kind, [], validate_geometry, params=checked, retry_of=retry_of)
    if kind in ("select_attribute","select_location"):
        if not isinstance(params, dict):
            raise ValueError("选择任务参数格式无效")
        return TASKS.start(owner, kind, [], validate_geometry, params=params, retry_of=retry_of)
    if params not in (None, {}):
        raise ValueError("该任务不接受额外参数")
    return TASKS.start(owner, kind, LAYERS, validate_geometry, retry_of=retry_of)

def quality_report():
    issues=[]
    count=0
    for layer in LAYERS:
        for f in layer["features"]:
            count+=1
            try: problem=validate_geometry(f)
            except Exception as ex: problem=str(ex)
            if problem:
                issues.append({"layer":layer["name"],"feature":f["id"],"message":problem})
    return {"checked":count,"issues":issues,
            "passed":count-len(issues),"rules":["坐标范围","空几何","线顶点数量","面环闭合"],
            "note":"基础格式检查，不含专业拓扑重叠/缝隙/自交算法"}

class DiagnosticHTTPServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        kind,value,_ = sys.exc_info()
        if isinstance(value,(BrokenPipeError,ConnectionAbortedError,ConnectionResetError)):
            # Rapid pan/zoom cancels stale HTTP requests. A closed client socket
            # is not a Python server crash; do not inflate critical incident counts.
            return
        DIAGNOSTICS.event("python.api","CRITICAL","REQUEST_HANDLER_CRASH",
            f"{getattr(kind,'__name__','Exception')}: {value}")

def log_edit_save(result):
    if result.get("schemaChanged"):
        DIAGNOSTICS.event("python.api","INFO","EDIT_FIELD_SCHEMA_SAVE","字段结构变更已写回来源",
                          {"engine":result.get("commitEngine") or "原生空间引擎",
                           "driver":result.get("session",{}).get("info",{}).get("driver")})
    if stats := result.get("fileStageStats"):
        DIAGNOSTICS.event("python.api", "INFO", "EDIT_FILEGDB_SAVE", "FileGDB 编辑保存完成", stats)
    elif (result.get("commitEngine") == "QGIS C++" and
          result.get("session", {}).get("info", {}).get("driver") == "GPKG"):
        DIAGNOSTICS.event("python.api", "INFO", "EDIT_GPKG_QGIS_SAVE", "GeoPackage 已由原生编辑内核提交",
                          {"commitEngine": "QGIS C++", "driver": "GPKG"})
    else:
        info=result.get("session",{}).get("info",{})
        if info.get("writeAdapter")=="original-database-transaction":
            DIAGNOSTICS.event("python.api","INFO","EDIT_DATABASE_SAVE","企业数据库编辑已由原库提交",
                              {"driver":info.get("driver","")})


class App(BaseHTTPRequestHandler):
    server_version = "WebGisStudio/0.3"
    def log_message(self, format, *args):  # noqa: A002
        path=urlsplit(self.path).path
        if path.startswith("/api/diagnostics/") or path=="/api/health" or not path.startswith("/api/"):
            return
        # High-frequency GIS viewport, tile, feature-pick and diagnostics polling must not overwhelm
        # the single authoritative log (real failures still use HTTP_ERROR).
        if path=="/api/fs/viewport":return
        if path.startswith("/api/layer-sources/tile/"):return
        if self.command=="GET" and (path in ("/api/session","/api/startup/status","/api/tasks","/api/gis-v2/index-status") or path.startswith("/api/tasks/") or path.startswith("/api/gis-v2/features/") or path.startswith("/api/gis-v2/tile/") or path.startswith("/api/gis-v2/tiles/")):return
        DIAGNOSTICS.event("python.api","INFO",
            "HTTP_REQUEST",f"{self.command} {_public_route(path)}",{"status":args[1] if len(args)>1 else "unknown"})

    def _headers(self, status, mime="application/json; charset=utf-8",size=None,extra=None):
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("X-Frame-Options","DENY")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy",
            "default-src 'self' https://tile.openstreetmap.org data:; "
            "img-src 'self' https://tile.openstreetmap.org data: blob:; "
            "script-src 'self'; style-src 'self' 'unsafe-inline'; "
             "connect-src 'self' https://tile.openstreetmap.org data: blob:; worker-src 'self' blob:; frame-ancestors 'none'")
        if size is not None: self.send_header("Content-Length",str(size))
        if extra:
            for k,v in extra.items(): self.send_header(k,v)
        self.end_headers()

    def _json(self,status,payload,extra=None):
        path=urlsplit(self.path).path
        expected_conflict=status==409 and isinstance(payload,dict) and (
            payload.get("cancelled") or self.command=="GET" and path.startswith("/api/gis-v2/tiles/")
            and payload.get("code")=="SOURCE_WRITE_PENDING")
        if status>=400 and not expected_conflict:
            msg=payload.get("error","HTTP request failed") if isinstance(payload,dict) else "HTTP request failed"
            DIAGNOSTICS.event("python.api","ERROR" if status>=500 else "WARNING",
                "HTTP_ERROR",str(msg),{"status":status,"endpoint":_public_route(path)})
        blob=json.dumps(payload,ensure_ascii=False,separators=(",",":")).encode("utf-8")
        try:
            self._headers(status,size=len(blob),extra=extra)
            self.wfile.write(blob)
        except (BrokenPipeError,ConnectionAbortedError,ConnectionResetError):
            # A cancelled viewport fetch may close its socket while GDAL is busy.
            # Preserve genuine error records, not false server-crash incidents.
            pass

    def _editor_open_progress(self,owner,principal,data):
        linked=True
        def emit(event,payload):
            nonlocal linked
            if not linked:return
            wire=json.dumps({"event":event,**payload},ensure_ascii=False,separators=(",",":"))+"\n"
            try:
                self.wfile.write(wire.encode("utf-8"))
                self.wfile.flush()
            except (BrokenPipeError,ConnectionAbortedError,ConnectionResetError):
                # Finish registering completed sessions for a same-account retry.
                linked=False

        self.close_connection=True
        try:
            self._headers(200,"application/x-ndjson; charset=utf-8",extra={"Connection":"close"})
        except (BrokenPipeError,ConnectionAbortedError,ConnectionResetError):
            return
        try:
            result=EDITOR.open_batch(owner,principal,data,on_progress=lambda progress:emit("progress",progress))
        except EditError as ex:
            return emit("result",{"ok":False,"error":ex.message,"code":ex.code})
        except (OSError,ValueError):
            return emit("result",{"ok":False,"error":"批量开启未完成，可重新开启以恢复已有会话","code":"EDIT_SERVICE_FAILED"})
        DIAGNOSTICS.event("python.api","INFO","EDIT_OPEN_BATCH","全图编辑开启完成",
                          {k:result[k] for k in ("total","opened","fileGdbGroups")})
        emit("result",result)

    def _request_data(self, max_bytes=1024*1024*8):
        if self.headers.get("Content-Type","").split(";")[0].strip()!="application/json":
            raise ValueError("仅接受 application/json")
        length=int(self.headers.get("Content-Length","0"))
        if length<1 or length>max_bytes: raise ValueError(f"请求大小超出限制（最大 {max_bytes // (1024*1024)} MB）")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _session(self, *, recover=True):
        cookie=SimpleCookie()
        try:cookie.load(self.headers.get("Cookie",""))
        except Exception:return None
        token=cookie.get("GIS_SESSION")
        if not token:return None
        with LOCK:
            s=SESSIONS.get(token.value)
            valid=bool(s and s["expires"]>time.time())
            if s and not valid:SESSIONS.pop(token.value,None)
        if valid:
            # Recover authenticated, previously journaled original files before
            # catalog/project reads; a directory-swap crash may leave no source path.
            if recover:
                try:s["editorRecovery"]=EDITOR.recover_owner(token.value,s["name"])
                except EditError:s["editorRecovery"]={"blocked":[{"reason":"编辑恢复暂不可用，请检查原实例或保留的工作区"}]}
            return s
        return None

    def _trusted(self):
        host=self.headers.get("Host","")
        valid_hosts={f"127.0.0.1:{PORT}",f"localhost:{PORT}"}
        if host not in valid_hosts:return False
        origin=self.headers.get("Origin")
        return not origin or origin in {f"http://{h}" for h in valid_hosts}

    def _owner(self):
        cookie=SimpleCookie()
        try:cookie.load(self.headers.get("Cookie",""))
        except Exception:return ""
        token=cookie.get("GIS_SESSION")
        return token.value if token else ""

    def _csrf_ok(self,s):
        return bool(s and hmac.compare_digest(self.headers.get("X-CSRF-Token",""),s["csrf"]))

    def _project_api(self, path, data):
        # Host/Origin already passed. Caller must have a live session and CSRF.
        owner=self._owner()
        if not owner:return self._json(401,{"error":"未登录"})
        try:
            status,payload=PROJECTS.dispatch(owner,path,data)
        except project_runtime.ProjectError as ex:
            return self._json(ex.status,{"error":ex.message,"code":ex.code})
        return self._json(status,payload)

    def do_GET(self):
        if not self._trusted():return self._json(403,{"error":"请求来源不受信任"})
        url=urlsplit(self.path); p=unquote(url.path)
        if p=="/api/health":
            return self._json(200,{"ok":True,"version":"0.9","uptime":round(time.time()-STARTED),
                                   "diagnostics":{"storageReady":DIAGNOSTICS.storage_ok,
                                                  "scopeLocked":DIAGNOSTICS.sealed}})
        if p=="/api/session":
            s=self._session()
            return self._json(200,{"authenticated":bool(s),"username":s["name"] if s else None,
                                   "csrf":s["csrf"] if s else None,
                                   "remembered":None if s else _load_remembered_login()})
        if p.startswith("/api/"):
            s=self._session(recover=p!="/api/startup/status")
            if not s:return self._json(401,{"error":"请先登录"})
            if p=="/api/startup/status":
                return self._json(200,TASKS.startup_status())
            if p=="/api/layer-sources/database-capabilities":
                try:
                    with GDAL_WORK.job("interactive",self._owner(),wait=12):
                        return self._json(200,{"platforms":layer_sources.database_capabilities()})
                except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
            if p.startswith("/api/layer-sources/tile/"):
                try:
                    parts=p.removeprefix("/api/layer-sources/tile/").split("/")
                    if len(parts)!=5:raise ValueError("服务瓦片参数无效")
                    profile,source,z,x,y=parts
                    epoch=parse_qs(url.query).get("epoch",[""])[0]
                    with GDAL_WORK.job("viewport",self._owner(),epoch=epoch,wait=12) as cancel:
                        blob,mime=layer_sources.tile(s["name"],profile,source,int(z),int(x),int(y),cancel=cancel)
                    self._headers(200,mime,size=len(blob))
                    try:self.wfile.write(blob)
                    except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):pass
                    return
                except GdalBusy as ex:return self._json(503,{"error":str(ex)})
                except (GdalCancelled,GdalAborted):return self._json(409,{"cancelled":True})
                except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/project/history":
                try:
                    return self._json(200,project_history.get(s["name"]))
                except (OSError,sqlite3.Error) as ex:
                    return self._json(503,{"error":"项目历史读取失败","code":"PROJECT_HISTORY_STORAGE_FAILED"})
            if p=="/api/diagnostics/status":
                snapshot=DIAGNOSTICS.snapshot()
                # Read-only scheduler health, NOT a second heartbeat/log registry.
                snapshot["gdalPool"]=GDAL_WORK.snapshot()
                key=owner_key(self._owner())
                recent=[]
                for item in snapshot.get("recent") or []:
                    if item.get("component")=="python.tasks":
                        details=item.get("details") if isinstance(item.get("details"), dict) else {}
                        if details.get("ownerKey")!=key:
                            continue
                    recent.append(item)
                snapshot["recent"]=recent
                return self._json(200,snapshot)
            if p=="/api/diagnostics/logs":
                query=parse_qs(url.query)
                denied={"owner","ownerkey","token","password","path","secret","cookie","authorization"}
                if any(str(name).lower() in denied for name in query):
                    return self._json(403,{"error":"不能按会话或路径检索诊断日志","code":"TASK_LOG_FORBIDDEN"})
                task_id=query.get("task",[""])[0]
                try:
                    if task_id:
                        scope=TASKS.classify(task_id, self._owner())
                        if scope=="foreign":
                            return self._json(403,{"error":"不能查看其他会话的任务日志","code":"TASK_LOG_FORBIDDEN"})
                        if scope=="missing":
                            return self._json(404,{"error":"任务日志不存在","code":"TASK_LOG_NOT_FOUND"})
                    page=int(query.get("page",["1"])[0])
                    size=int(query.get("size",["50"])[0])
                    result=DIAGNOSTICS.query(
                        day=query.get("date",[None])[0],
                        level=query.get("level",[""])[0],
                        component=query.get("component",[""])[0],
                        search=query.get("search",[""])[0],page=page,size=size,
                        owner_key=owner_key(self._owner()),task_id=task_id)
                except TaskError as exc:
                    status=403 if exc.code=="TASK_LOG_FORBIDDEN" else 400
                    return self._json(status,{"error":str(exc),"code":exc.code})
                except (ValueError,OverflowError) as exc:
                    return self._json(400,{"error":str(exc),"code":"TASK_LOG_QUERY"})
                return self._json(200,result)
            if p.startswith("/api/attributes/export-download/"):
                from urllib.parse import quote
                token=p.removeprefix("/api/attributes/export-download/")
                entry=attribute_table_ops.get_download_entry(self._owner(),token)
                if not entry:
                    return self._json(404,{"error":"导出文件不存在或已过期"})
                blob=Path(entry["path"]).read_bytes()
                encoded=quote(entry["name"],safe="")
                extra={"Content-Disposition":f"attachment; filename=\"table-export\"; filename*=UTF-8''{encoded}"}
                self._headers(200,entry["mime"],len(blob),extra)
                try:self.wfile.write(blob)
                except (BrokenPipeError,ConnectionAbortedError,ConnectionResetError):pass
                return
            if p=="/api/diagnostics/export":
                try:
                    day=DIAGNOSTICS._valid_day(parse_qs(url.query).get("date",[None])[0])
                    blob=DIAGNOSTICS.export_day(day, owner_key=owner_key(self._owner()))
                except (ValueError,OSError) as exc:
                    return self._json(400,{"error":str(exc)})
                extra={"Content-Disposition":f'attachment; filename="GeoWorkspace-{day}.jsonl"'}
                self._headers(200,"application/x-ndjson; charset=utf-8",len(blob),extra)
                return self.wfile.write(blob)

            if p=="/api/gis-v2/status":
                return self._json(200,gis_core_client.health())
            if p=="/api/gis-v2/index-status":
                try:
                    query=parse_qs(url.query)
                    return self._json(200,gis_core_client.index_status(
                        query.get("path",[None])[0],query.get("layer",[None])[0]))
                except (ValueError,gis_core_client.CoreError,OSError) as ex:
                    return self._json(400,{"error":str(ex)})
            if p=="/api/gis-v2/layers":
                try:
                    source=filesystem.resolve(parse_qs(url.query).get("path",[None])[0])
                    if not source.exists():raise ValueError("数据源不存在")
                    return self._json(200,gis_core_client.call("layers",path=str(source)))
                except (ValueError,gis_core_client.CoreError,OSError) as ex:
                    return self._json(400,{"error":str(ex)})
            if p.startswith("/api/gis-v2/tiles/"):
                try:
                    args=p.split("/")
                    if len(args)!=8 or not args[-1].endswith(".pbf"):
                        raise ValueError("瓦片URL格式错误")
                    _,_,_,_,token,z,x,yfile=args
                    blob,skipped=gis_core_client.tile(
                        self._owner(),token,int(z),int(x),int(yfile[:-4]))
                    self._headers(200,"application/x-protobuf",len(blob),
                                  {"X-GIS-Skipped":str(skipped)})
                    try:
                        return self.wfile.write(blob)
                    except (BrokenPipeError,ConnectionAbortedError,ConnectionResetError):
                        # MapLibre aborted an obsolete zoom/pan request. Headers
                        # were already sent: do not attempt a second 503 reply.
                        return
                except ValueError as ex:
                    return self._json(400,{"error":str(ex)})
                except gis_core_client.SourceWritePending as ex:
                    return self._json(409,{"error":str(ex),"code":"SOURCE_WRITE_PENDING"},{"Retry-After":"1"})
                except (gis_core_client.CoreError,OSError) as ex:
                    return self._json(503,{"error":str(ex)})
            if p.startswith("/api/gis-v2/features/"):
                try:
                    args=p.split("/")
                    if len(args)!=6:raise ValueError("要素请求格式错误")
                    return self._json(200,gis_core_client.feature(
                        self._owner(),args[4],int(args[5])))
                except (ValueError,gis_core_client.CoreError,OSError) as ex:
                    return self._json(400,{"error":str(ex)})
            if p=="/api/layer-sources/catalog":
                try:
                    query=parse_qs(url.query)
                    if set(query)-{"id"} or len(query.get("id",[]))>1:raise ValueError("连接目录参数无效")
                    return self._json(200,layer_sources.saved_catalog(s["name"],query.get("id",[None])[0]))
                except (ValueError,OSError,TypeError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/fs/engine":
                return self._json(200,filesystem.gdal_bridge.capabilities())
            if p=="/api/fs/layers":
                try:
                    with GDAL_WORK.job("interactive",self._owner(),wait=12):
                        result=filesystem.gdal_bridge.layers(filesystem.resolve(parse_qs(url.query).get("path",[None])[0]))
                    return self._json(200,result)
                except GdalBusy as ex:return self._json(503,{"error":str(ex)})
                except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/catalog/inspect-container":
                try:
                    import data_create_export
                    with GDAL_WORK.job("interactive",self._owner(),wait=24):
                        result=data_create_export.inspect_container(parse_qs(url.query).get("path",[None])[0])
                    return self._json(200,result)
                except GdalBusy as ex:return self._json(503,{"error":str(ex)})
                except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/catalog/search":
                try:
                    query=parse_qs(url.query)
                    ext=query.get("format",[])
                    result=data_catalog.search_directory(
                        path=query.get("path",[None])[0],
                        keyword=query.get("q",[""])[0],extensions=ext)
                    return self._json(200,result)
                except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/fs/list":
                try:
                    browse_query=parse_qs(url.query)
                    return self._json(200,filesystem.browse(
                        browse_query.get("path",[None])[0],
                        mode=browse_query.get("mode",["data"])[0],
                        exts=browse_query.get("exts",[None])[0]))
                except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
            if p=="/api/tools" or p.startswith("/api/tools/"):
                return self._tools_get(p, url)
            if p=="/api/tasks":
                query=parse_qs(url.query)
                view=query.get("view",[""])[0]
                if view=="history":
                    try:
                        payload=TASKS.history_page(self._owner(),
                            query.get("limit",[""])[0],
                            query.get("cursor",[""])[0],
                            query.get("status",[""])[0])
                    except TaskError as ex:
                        return self._json(400,{"error":str(ex),"code":ex.code})
                    return self._json(200,payload)
                if view:
                    return self._json(400,{"error":"未知任务视图","code":"TASK_HISTORY_QUERY"})
                return self._json(200,{"tasks":TASKS.list(self._owner())})
            if p.startswith("/api/tasks/"):
                jid=p.removeprefix("/api/tasks/")
                job=TASKS.public(jid,self._owner())
                return self._json(200,{"task":job}) if job else self._json(404,{"error":"任务不存在"})
            if p=="/api/layers":
                return self._json(200,{"layers":LAYERS,"crs":"EPSG:4326","synthetic":True})
            if p=="/api/quality":
                return self._json(200,quality_report())
            if p=="/api/query":
                q=parse_qs(url.query)
                term=(q.get("term",[""])[0])[:100].strip().lower()
                layerid=q.get("layer",[""])[0]
                if not term:return self._json(200,{"items":[]})
                rows=[{"layerId":layer["id"],"layerName":layer["name"],"feature":f}
                  for layer in LAYERS if not layerid or layerid==layer["id"]
                  for f in layer["features"]
                  if term in json.dumps(f.get("properties",{}),ensure_ascii=False).lower()][:100]
                return self._json(200,{"items":rows,"count":len(rows)})
            if p=="/api/engine":
                return self._json(200,{"python":sys.version.split()[0],
                   "engine":"本地空间计算服务","qgis":"就绪",
                   "note":"本地空间计算引擎已就绪"})
            return self._json(404,{"error":"接口不存在"})
        if p=="/":p="/index.html"
        if p.startswith("/web/"):p=p[4:]
        if ".." in Path(p).parts or "\\" in p or "\x00" in p:
            return self._json(404,{"error":"禁止访问"})
        real=(WEB/p.lstrip("/")).resolve()
        if WEB not in real.parents or real.suffix not in MIME or not real.is_file():
            return self._json(404,{"error":"资源不存在"})
        body=real.read_bytes()
        self._headers(200,MIME[real.suffix],len(body))
        self.wfile.write(body)

    def _tools_get(self, path, url):
        if path == "/api/tools":
            query = parse_qs(url.query)
            try:
                payload = tool_registry.query(
                    self._owner(),
                    query.get("q", [""])[0],
                    query.get("category", [""])[0],
                    query.get("favorite", [""])[0])
            except ValueError as ex:
                return self._json(400, {"error": str(ex)})
            return self._json(200, payload)
        ident = path[len("/api/tools/"):]
        if not ident or "/" in ident:
            return self._json(404, {"error": "工具不存在"})
        try:
            return self._json(200, {"tool": tool_registry.get_public(ident, self._owner())})
        except ValueError:
            return self._json(404, {"error": "工具不存在"})

    def do_POST(self):
        if not self._trusted():return self._json(403,{"error":"请求来源不受信任"})
        p=urlsplit(self.path).path
        try:data=self._request_data(1024*1024*128 if p=="/api/layout/export" else 1024*1024*8)
        except (ValueError,json.JSONDecodeError) as ex:
            return self._json(400,{"error":str(ex)})
        if not isinstance(data,dict):return self._json(400,{"error":"请求参数必须是 JSON 对象"})
        if p=="/api/desktop/shutdown":
            configured=os.environ.get("GEOWORKSPACE_DIAG_KEY","")
            presented=self.headers.get("X-GeoWorkspace-Diagnostic-Key","")
            if not (len(configured)>=32 and hmac.compare_digest(configured,presented)):
                return self._json(403,{"error":"未授权的桌面关闭通道"})
            reason=str(data.get("reason") or "desktop_close")[:120]
            self._json(200,{"ok":True,"shuttingDown":True})
            threading.Thread(target=graceful_shutdown,args=(reason,),
                             name="desktop-graceful-shutdown",daemon=True).start()
            return
        if p.startswith("/api/diagnostics/desktop/"):
            configured=os.environ.get("GEOWORKSPACE_DIAG_KEY","")
            presented=self.headers.get("X-GeoWorkspace-Diagnostic-Key","")
            if not (len(configured)>=32 and hmac.compare_digest(configured,presented)):
                return self._json(403,{"error":"未授权的桌面诊断通道"})
            if p=="/api/diagnostics/desktop/heartbeat":
                return self._json(200,{"accepted":DIAGNOSTICS.heartbeat("desktop.ui")})
            if p=="/api/diagnostics/desktop/event":
                accepted=DIAGNOSTICS.event("desktop.process",data.get("level","INFO"),
                    data.get("code","DESKTOP_EVENT"),data.get("message",""))
                return self._json(200 if accepted else 400,{"accepted":accepted})
            return self._json(404,{"error":"未知桌面诊断接口"})
        if p=="/api/login/remember-clear":
            _clear_remembered_login()
            return self._json(200,{"ok":True})
        if p=="/api/login":
            username=str(data.get("username","")).strip()
            password=str(data.get("password",""))
            if not (hmac.compare_digest(username,USER) and hmac.compare_digest(password,PASSWORD)):
                return self._json(401,{"error":"账号或密码不正确"})
            if data.get("remember") is True:
                _save_remembered_login(username, password)
            elif data.get("remember") is False:
                _clear_remembered_login()
            sid=secrets.token_urlsafe(32)
            token=secrets.token_urlsafe(24)
            with LOCK:SESSIONS[sid]={"name":USER,"csrf":token,"expires":time.time()+8*3600}
            return self._json(200,{"username":USER,"csrf":token,"startup":TASKS.startup_status()},
                  {"Set-Cookie":f"GIS_SESSION={sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800"})
        s=self._session(recover=p!="/api/startup/background")
        if not s:return self._json(401,{"error":"未登录"})
        if not self._csrf_ok(s):return self._json(403,{"error":"无效的请求验证令牌"})
        if p=="/api/startup/background":
            TASKS.prewarm_startup()
            TASKS.prewarm_analysis()
            return self._json(202,TASKS.startup_status())
        if p=="/api/layout/export":
            import layout_export
            try:
                out_dir=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),"output")
                res=layout_export.export_layout(data,out_dir)
                return self._json(200,res)
            except (ValueError,TypeError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p in ("/api/fs/layer-definition/open", "/api/fs/layer-definition/save"):
            import layer_menu
            try:
                if p.endswith("/open"):
                    result=layer_menu.open_definition(data.get("path"),s["name"])
                else:
                    result=layer_menu.save_definition(data.get("path"),data.get("layer"),s["name"])
                return self._json(200,result)
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex)})
            except (ValueError,TypeError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问或解析图层文件"})
        if p=="/api/analysis/extract/layer-meta":
            import vector_extraction
            try:
                meta=vector_extraction.inspect_layer_meta(data.get("path"),data.get("layer"))
                return self._json(200,meta)
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/analysis/extract/field-values":
            import vector_extraction
            try:
                res=vector_extraction.sample_field_values(
                    data.get("path"),
                    data.get("layer"),
                    str(data.get("field") or ""),
                    limit=int(data.get("limit") or 100),
                    query=str(data.get("query") or ""),
                    offset=int(data.get("offset") or 0),
                )
                return self._json(200,res)
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/analysis/extract/validate-expression":
            import vector_extraction
            fields=data.get("fields") if isinstance(data.get("fields"),list) else None
            return self._json(200,vector_extraction.validate_expression(str(data.get("expression") or ""),fields))
        if p in ("/api/analysis/stats/raster-meta","/api/analysis/raster-meta"):
            import vector_statistics
            try:
                meta=vector_statistics.inspect_raster_meta(data.get("path"))
                return self._json(200,meta)
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="vector_extract":
            import vector_extraction
            owner=self._owner()
            params=data.get("params")
            try:
                spec=vector_extraction.validate_task(params)
                def run_extract(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return vector_extraction.run_task(spec,cancel,progress)
                    except vector_extraction.ExtractionCancelled:
                        raise TaskCancelled()
                title=f"提取分析 · {spec['title']}"
                task=TASKS.start(owner,"vector_extract",[],validate_geometry,export_job=(spec["documentId"],run_extract,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"EXTRACT_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="vector_overlay":
            import vector_overlay
            owner=self._owner()
            params=data.get("params")
            try:
                spec=vector_overlay.validate_task(params)
                def run_overlay(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return vector_overlay.run_task(spec,cancel,progress)
                    except vector_overlay.OverlayCancelled:
                        raise TaskCancelled()
                title=f"叠加分析 · {spec['title']}"
                task=TASKS.start(owner,"vector_overlay",[],validate_geometry,export_job=(spec["documentId"],run_overlay,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"OVERLAY_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="vector_proximity":
            import vector_proximity
            owner=self._owner()
            params=data.get("params")
            try:
                spec=vector_proximity.validate_task(params)
                def run_proximity(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return vector_proximity.run_task(spec,cancel,progress)
                    except vector_proximity.ProximityCancelled:
                        raise TaskCancelled()
                title=f"邻近分析 · {spec['title']}"
                task=TASKS.start(owner,"vector_proximity",[],validate_geometry,export_job=(spec["documentId"],run_proximity,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"PROXIMITY_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="vector_statistics":
            import vector_statistics
            owner=self._owner()
            params=data.get("params")
            try:
                spec=vector_statistics.validate_task(params)
                def run_statistics(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return vector_statistics.run_task(spec,cancel,progress)
                    except vector_statistics.StatisticsCancelled:
                        raise TaskCancelled()
                title=f"空间统计 · {spec['title']}"
                task=TASKS.start(owner,"vector_statistics",[],validate_geometry,export_job=(spec["documentId"],run_statistics,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"STATS_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="spatial_analysis_extra":
            import spatial_analysis_extra
            owner=self._owner()
            params=data.get("params")
            try:
                spec=spatial_analysis_extra.validate_task(params)
                def run_extra(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return spatial_analysis_extra.run_task(spec,cancel,progress)
                    except spatial_analysis_extra.SpatialExtraCancelled:
                        raise TaskCancelled()
                title=f"空间分析 · {spec['title']}"
                task=TASKS.start(owner,"spatial_analysis_extra",[],validate_geometry,export_job=(spec["documentId"],run_extra,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"EXTRA_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="raster_analysis":
            import raster_analysis
            owner=self._owner()
            params=data.get("params")
            try:
                spec=raster_analysis.validate_task(params)
                def run_raster(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    try:
                        return raster_analysis.run_task(spec,cancel,progress)
                    except raster_analysis.RasterAnalysisCancelled:
                        raise TaskCancelled()
                title=f"栅格分析 · {spec['title']}"
                task=TASKS.start(owner,"raster_analysis",[],validate_geometry,export_job=(spec["documentId"],run_raster,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"RASTER_OUTPUT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问输入或输出路径"})
        if p=="/api/tasks" and data.get("kind")=="layer_menu_data":
            import layer_menu
            owner=self._owner()
            params=data.get("params")
            try:
                spec=layer_menu.validate_task(params,s["name"])
                def convert_layer(cancel,progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    return layer_menu.run_task(spec,cancel,progress)
                title="导出至 CAD" if spec[0]=="dxf" else "要素转图形"
                task=TASKS.start(owner,"layer_menu_data",[],validate_geometry,export_job=(params["documentId"],convert_layer,title))
                return self._json(202,{"task":task})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex)})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex) if isinstance(ex,ValueError) else "无法访问源图层或目标目录"})
        if p=="/api/tasks" and isinstance(data,dict) and data.get("kind")=="table_export":
            owner=self._owner()
            params=data.get("params")
            if not isinstance(params,dict):
                return self._json(400,{"error":"导出参数必须是对象"})
            try:
                attribute_table_ops.validate_export_destination(params)
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"DATA_EXPORT_EXISTS"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex),"code":"DATA_EXPORT_TARGET_INVALID"})
            doc_id=str(params.get("documentId") or "map")[:128]
            def export_rows(cancel,progress):
                with LOCK:
                    if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                return attribute_table_ops.run_export_task(owner,s["name"],params,cancel,progress)
            try:
                title=str(params.get("taskTitle") or "")[:120] or None
                task=TASKS.start(owner,"table_export",[],validate_geometry,export_job=(doc_id,export_rows,title))
                return self._json(202,{"task":task})
            except ValueError as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/tasks" and isinstance(data,dict) and isinstance(data.get("kind"),str) and data["kind"] in TABLE_SELECTION_TASKS:
            owner=self._owner()
            params=data.get("params");kind=data["kind"]
            if not isinstance(params,dict) or not isinstance(params.get("documentId"),str) or not 0<len(params["documentId"])<=128:
                return self._json(400,{"error":"属性表选择需要当前地图文档"})
            def select_rows(cancel,progress):
                with LOCK:
                    if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                return EDITOR.table_selection(owner,s["name"],kind,params,cancel,progress)
            try:
                title=None
                if kind=="table_select_attribute" and params.get("action")=="enumerate":
                    title="图层 · 全选" if params.get("selectionMode")=="all" else "属性表 · 切换选择"
                task=TASKS.start(owner,kind,[],validate_geometry,selection_job=(params["documentId"],select_rows,title))
                return self._json(202,{"task":task})
            except ValueError as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/tasks" and isinstance(data,dict) and isinstance(data.get("kind"),str) and data["kind"] in EDIT_TASK_KINDS:
            owner=self._owner()
            params=data.get("params");kind=data["kind"]
            try:
                document=EDITOR.validate_open_batch(params)[0] if kind=="edit_open" else EDITOR.validate_finish_batch(params)
                def run(progress):
                    with LOCK:
                        if SESSIONS.get(owner) is not s or s["expires"]<=time.time():raise TaskCancelled()
                    if kind=="edit_open":
                        result=EDITOR.open_batch(owner,s["name"],params,on_progress=progress)
                        DIAGNOSTICS.event("python.api","INFO","EDIT_OPEN_BATCH","全图编辑开启完成",
                                          {k:result[k] for k in ("total","opened","fileGdbGroups")})
                    else:
                        result=EDITOR.finish_batch(owner,s["name"],params,kind,on_progress=progress)
                        for item in result["items"]:
                            if commit := item.get("commit"):
                                log_edit_save(commit)
                    return result
                if kind in {"edit_save","edit_save_end"} and params.get("discard"):
                    raise ValueError("保存任务不能放弃草稿")
                task=TASKS.start(owner,kind,[],validate_geometry,edit_job=(document,run))
                return self._json(202,{"task":task})
            except EditError as ex:
                return self._json(ex.status,{"error":ex.message,"code":ex.code})
            except ValueError as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/edit/open-batch" and self.headers.get("Accept")=="application/x-ndjson":
            return self._editor_open_progress(self._owner(),s["name"],data)
        if p=="/api/edit/geometry-op":
            try:
                from edit_geometry_ops import run_geometry_op
                return self._json(200, run_geometry_op(str(data.get("operation") or ""), data))
            except ValueError as ex:
                return self._json(400, {"error": str(ex)})
            except Exception as ex:
                return self._json(500, {"error": f"几何空间计算失败：{ex}"})
        if p.startswith("/api/edit/"):
            try:
                command_started=time.perf_counter() if p=="/api/edit/command" else None
                result=EDITOR.dispatch(self._owner(),s["name"],p,data)
                timing=result.get("draftTimingMs")
                command_id=data.get("commandId")
                if (command_started is not None and timing and isinstance(command_id,str)
                        and re.fullmatch(r"[0-9a-fA-F]{32}",command_id)):
                    measured={k:round(timing[k],2) for k in ("nativeDraftMs","sqliteCommitMs","qgisApplyMs","nativePatchMs")}
                    DIAGNOSTICS.event("python.api","INFO","EDIT_GEOMETRY_SERVICE_TIMING","几何草稿已提交",
                                      {"commandId":command_id,"operation":data.get("operation"),
                                       "dispatchMs":round((time.perf_counter()-command_started)*1000,2),**measured})
                if result.get("editEngine")=="QGIS C++" and not data.get("previewOnly"):
                    DIAGNOSTICS.event("python.api","INFO","EDIT_QGIS_APPLIED","QGIS C++ 编辑命令已记入草稿",
                                      {"operation":data.get("operation"),"rows":result["qgisRows"]})
                if p=="/api/edit/execute":
                    log_edit_save(result)
                return self._json(200,result)
            except EditError as ex:
                return self._json(ex.status,{"error":ex.message,"code":ex.code,"details":ex.details})
            except (GdalCancelled,GdalAborted):
                return self._json(409,{"cancelled":True,"error":"过时的编辑读取已取消","code":"EDIT_READ_CANCELLED"})
            except GdalBusy as ex:
                return self._json(503,{"error":str(ex),"code":"EDITOR_BUSY"})
            except gis_core_client.CoreError as ex:
                return self._json(409,{"error":str(ex),"code":getattr(ex,"code","") or "EDIT_CORE_FAILED"})
            except (OSError,ValueError):
                return self._json(503,{"error":"编辑服务暂不可用；已保存的草稿保留","code":"EDIT_SERVICE_FAILED"})
        if p in ("/api/logout","/api/project/open","/api/project/create","/api/project/close"):
            owner=self._owner()
            if TASKS.edit_task_active(owner):
                return self._json(409,{"error":"请等待编辑任务完成，再切换工程或退出登录","code":"EDIT_TASK_PENDING"})
            if EDITOR.has_open(owner):
                return self._json(409,{"error":"请先在编辑页结束编辑，再打开/关闭工程或退出登录","code":"EDIT_SESSION_ACTIVE"})
        if p=="/api/project/history":
            try:
                return self._json(200,project_history.update(s["name"],data))
            except project_history.HistoryError as ex:
                return self._json(400,{"error":str(ex),"code":"PROJECT_HISTORY_INVALID"})
            except (OSError,sqlite3.Error):
                return self._json(503,{"error":"项目历史保存失败","code":"PROJECT_HISTORY_STORAGE_FAILED"})
        if p.startswith("/api/project/"):
            return self._project_api(p,data)
        if p=="/api/diagnostics/heartbeat":
            comp=data.get("component")
            if comp not in ("web.ui","web.gis"):
                DIAGNOSTICS.heartbeat(str(comp))
                return self._json(403,{"error":"心跳范围未授权"})
            return self._json(200,{"accepted":DIAGNOSTICS.heartbeat(
                comp,active=data.get("active",True) is True)})
        if p=="/api/diagnostics/event":
            component=data.get("component","")
            if component not in ("web.ui","web.gis"):
                DIAGNOSTICS.event(str(component),"INFO","OUT_OF_SCOPE","scope denied")
                return self._json(403,{"error":"日志范围未授权"})
            accepted=DIAGNOSTICS.event(component,data.get("level","INFO"),
                data.get("code","WEB_EVENT"),data.get("message",""),
                data.get("details") if isinstance(data.get("details"),dict) else None)
            return self._json(200 if accepted else 400,{"accepted":accepted})
        if p=="/api/layer-sources/connect":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    return self._json(200,layer_sources.connect(s["name"],data))
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/layer-sources/databases":
            try:
                config=layer_sources.normalize(data,enumeration=True)
                if config["type"]!="database":raise ValueError("仅数据库连接支持数据库枚举")
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    return self._json(200,{"databases":layer_sources.catalog_database(config,True)})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/layer-sources/select":
            try:return self._json(200,layer_sources.select(s["name"],data))
            except (ValueError,OSError,TypeError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/layer-sources/open":
            try:
                if not isinstance(data,dict) or set(data)!={"path"}:raise ValueError("服务来源参数无效")
                checked=layer_sources.validate({"path":data["path"],"accountKey":layer_sources.account_key(s["name"])})
                return self._json(202,{"task":TASKS.start(self._owner(),"layer_source",[],validate_geometry,params=checked)})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/layer-sources/delivery":
            try:
                if not isinstance(data,dict) or set(data)!={"taskId","commit"}:raise ValueError("来源交付参数无效")
                result=TASKS.source_delivery(data["taskId"],self._owner(),data["commit"])
                if result is None:return self._json(404,{"error":"任务不存在"})
                return self._json(200,result)
            except (ValueError,OSError,gis_core_client.CoreError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/quality/source":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=15):
                    result=source_quality.inspect(data.get("path"),data.get("layer"),
                                                  data.get("limit",200))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/attributes/search":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=15):
                    result=attribute_search.query(data.get("path"),data.get("layer"),
                        data.get("field"),data.get("op"),data.get("value",""),
                        data.get("limit",0))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p in ("/api/attributes/join-lookup","/api/attributes/relate-match","/api/attributes/find","/api/attributes/preview-rows","/api/attributes/sorted-page","/api/attributes/statistics","/api/attributes/summarize"):
            try:
                fn={
                    "/api/attributes/join-lookup":attribute_table_ops.join_lookup,
                    "/api/attributes/relate-match":attribute_table_ops.relate_match,
                    "/api/attributes/find":attribute_table_ops.find_matches,
                    "/api/attributes/preview-rows":attribute_table_ops.preview_rows,
                    "/api/attributes/sorted-page":attribute_table_ops.sorted_page,
                    "/api/attributes/statistics":attribute_table_ops.browse_statistics,
                    "/api/attributes/summarize":attribute_table_ops.summarize_by_field,
                }[p]
                owner=self._owner()
                if p in ("/api/attributes/sorted-page","/api/attributes/statistics","/api/attributes/summarize"):
                    with GDAL_WORK.job("interactive",owner,epoch=data.get("epoch"),wait=25) as cancel:
                        result=fn(owner,s["name"],data,cancel=cancel)
                else:
                    result=fn(owner,s["name"],data)
                return self._json(200,result)
            except (GdalCancelled,GdalAborted):
                return self._json(409,{"cancelled":True,"error":"属性请求已取消"})
            except EditError as ex:
                return self._json(ex.status,{"error":ex.message,"code":ex.code,"details":ex.details})
            except GdalBusy as ex:
                return self._json(503,{"error":str(ex)})
            except gis_core_client.CoreError as ex:
                return self._json(409,{"error":str(ex),"code":getattr(ex,"code","") or "EDIT_CORE_FAILED"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/features/envelopes":
            try:
                return self._json(200,gis_core_client.feature_envelopes(
                    self._owner(),data.get("token"),data.get("fids")))
            except gis_core_client.CoreBusy as ex:
                return self._json(503,{"error":str(ex)})
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/measure":
            try:
                if data.get("schemaVersion")!=1:
                    raise ValueError("不支持的量测请求版本")
                request_id=data.get("requestId")
                epoch=data.get("epoch")
                if data.get("inputSchema")=="source-feature/1":
                    result=gis_core_client.measure_feature(
                        self._owner(),data.get("token"),data.get("fid"),
                        request_id=request_id,epoch=epoch)
                elif data.get("inputSchema")=="geojson.geometry/2d":
                    result=gis_core_client.measure_geometry(
                        data.get("geometry"),request_id=request_id,epoch=epoch,
                        crs=data.get("crs"))
                else:
                    raise ValueError("量测 inputSchema 未知")
                return self._json(200,result)
            except ValueError as ex:
                return self._json(400,{"error":str(ex),"code":"GIS_MEASURE_INVALID"})
            except (gis_core_client.CoreError,OSError) as ex:
                return self._json(503,{"error":str(ex),"code":"GIS_MEASURE_FAILED"})
        if p=="/api/catalog/describe":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=15):
                    result=data_catalog.describe(data.get("path"),data.get("layer"))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/layer/properties":
            import layer_properties
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=18):
                    result=layer_properties.inspect(
                        s["name"],
                        path=data.get("path") or "",
                        layer_name=data.get("layer") or "",
                        source_descriptor=data.get("sourceDescriptor") or "",
                    )
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except GdalAborted:return self._json(409,{"cancelled":True,"error":"图层属性读取已取消"})
            except (ValueError,OSError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/inspect-batch":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    result=data_transfer.inspect_batch(data.get("sources"))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/export":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=24):
                    result=data_transfer.export_vector(data.get("parent"),data.get("name"),
                                                       data.get("path"),data.get("layer"))
                return self._json(201,result)
            except FileExistsError as ex:return self._json(409,{"error":str(ex),"code":"DATA_EXPORT_EXISTS"})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except GdalAborted:return self._json(409,{"error":"导出已被取消"})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/save":
            try:return self._json(201,filesystem.save_geojson(data.get("parent"),data.get("name"),data.get("content")))
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/download-save":
            try:
                import base64, shutil, re as _re
                raw_target=str(data.get("targetPath") or "").strip()
                if not raw_target or not _re.match(r"^[A-Za-z]:[\\/]", raw_target) or any(ord(c)<32 for c in raw_target):
                    raise ValueError("请指定有效的本机绝对保存路径")
                target=Path(raw_target).resolve()
                if not target.name or target.name in {".",".."}:
                    raise ValueError("目标文件名无效")
                if target.exists() and target.is_dir():
                    raise ValueError("目标路径是一个目录，请指定文件名")
                target.parent.mkdir(parents=True, exist_ok=True)
                src_path_raw=str(data.get("sourcePath") or "").strip()
                if src_path_raw:
                    src=Path(src_path_raw).resolve()
                    if not src.exists() or not src.is_file():
                        raise ValueError("待下载的源文件不存在")
                    if src!=target:
                        shutil.copy2(str(src), str(target))
                elif data.get("contentBase64") is not None:
                    raw_bytes=base64.b64decode(str(data.get("contentBase64")))
                    target.write_bytes(raw_bytes)
                elif data.get("contentText") is not None:
                    target.write_text(str(data.get("contentText")), encoding="utf-8")
                else:
                    raise ValueError("缺少待保存的文件来源或内容")
                size=target.stat().st_size
                return self._json(201,{"path":str(target),"name":target.name,"directory":str(target.parent),"bytes":size})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/reveal":
            try:
                import subprocess
                raw_path=str(data.get("path") or "").strip()
                action=str(data.get("action") or "folder").strip().lower()
                if not raw_path:raise ValueError("缺少文件路径")
                target=Path(raw_path).resolve()
                if not target.exists():raise ValueError("文件或目录不存在")
                if action=="open":
                    os.startfile(str(target))
                else:
                    if target.is_file():
                        subprocess.Popen(["explorer.exe", f"/select,{str(target)}"])
                    else:
                        subprocess.Popen(["explorer.exe", str(target)])
                return self._json(200,{"ok":True,"path":str(target)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/create":
            try:return self._json(201,filesystem.create(data.get("parent"),data.get("name"),data.get("kind")))
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/data/create":
            try:
                import data_create_export
                with GDAL_WORK.job("interactive",self._owner(),wait=30):
                    result=data_create_export.create_dataset(data)
                return self._json(201,result)
            except FileExistsError as ex:return self._json(409,{"error":str(ex),"code":"DATA_CREATE_EXISTS"})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except GdalAborted:return self._json(409,{"error":"创建操作已取消"})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/data/export":
            try:
                import data_create_export
                with GDAL_WORK.job("interactive",self._owner(),wait=30):
                    result=data_create_export.export_dataset(data)
                return self._json(201,result)
            except FileExistsError as ex:return self._json(409,{"error":str(ex),"code":"DATA_EXPORT_EXISTS"})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except GdalAborted:return self._json(409,{"error":"导出操作已取消"})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/data/create-dataset":
            try:
                import data_create_export
                with GDAL_WORK.job("interactive",self._owner(),wait=24):
                    result=data_create_export.create_feature_dataset(data)
                return self._json(201,result)
            except FileExistsError as ex:return self._json(409,{"error":str(ex)})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/mkdir":
            try:
                import data_create_export
                return self._json(201,data_create_export.make_folder(data.get("parentPath"),data.get("name")))
            except FileExistsError as ex:return self._json(409,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/delete":
            try:
                import data_create_export
                with GDAL_WORK.job("interactive",self._owner(),wait=24):
                    return self._json(200,data_create_export.delete_catalog_item(data))
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/select/spatial":
            try:
                if data.get("targetSource") or data.get("referenceSource"):
                    with GDAL_WORK.job("interactive",self._owner(),wait=25):
                        return self._json(200,select_spatial(data))
                return self._json(200,select_spatial(data))
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except OSError as ex:return self._json(400,{"error":str(ex)})
            except ValueError as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/style-fields":
            try:
                return self._json(200,gis_core_client.style_fields(
                    self._owner(),data.get("token")))
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/style-profile":
            try:
                return self._json(200,gis_core_client.style_profile(
                    self._owner(),data.get("token"),data.get("field")))
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/numeric-profile":
            try:
                return self._json(200,gis_core_client.style_numeric_profile(
                    self._owner(),data.get("token"),data.get("field")))
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/style":
            try:
                return self._json(200,gis_core_client.style_register(
                    self._owner(),data.get("token"),data.get("field"),data.get("values"),
                    mode=data.get("mode","category"),label_field=data.get("labelField",""),
                    label_fields=data.get("labelFields")))
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/preview":
            # Read-only bounded first-record preview. Never decode a whole GDB.
            try:
                source=gis_core_client.valid_source(data.get("path"))
                layer=str(data.get("layer") or "").strip()
                if not layer:raise ValueError("必须指定待预览空间图层")
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    result=gdal_stream.open_layer(source,layer)
                if result.get("kind")=="table":
                    raise ValueError("非空间表没有地图预览")
                features=(result.get("geojson") or {}).get("features",[])
                if not isinstance(features,list) or len(features)>12:
                    raise ValueError("GIS快速预览超出安全数量")
                # Preview is strictly visual. Do not expose it as editable/full data.
                for item in features:
                    if not isinstance(item,dict):raise ValueError("GIS预览要素无效")
                    item["properties"]={}
                result.update(previewOnly=True,complete=False,shown=len(features))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (GdalAborted,GdalCancelled):
                return self._json(409,{"error":"快速预览已取消"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/index":
            try:
                source=gis_core_client.valid_source(data.get("path"))
                layer=str(data.get("layer") or "").strip()
                job=TASKS.start(self._owner(),"gis_index",LAYERS,
                               validate_geometry,source=(str(source),layer))
                return self._json(202,{"task":job})
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/register":
            try:
                result=gis_core_client.register(self._owner(),data.get("path"),data.get("layer"))
                if result.get("driver")=="OpenFileGDB":
                    TASKS.prewarm_edit_runtime()
                return self._json(200,result)
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/gis-v2/release":
            try:
                raw_items=data.get("items")
                raw_paths=data.get("paths")
                if raw_items is not None and not isinstance(raw_items,list):
                    raise ValueError("items 必须是列表")
                if raw_paths is None and raw_items is None:
                    single=data.get("path")
                    raw_paths=[single] if single else []
                if raw_paths is not None and not isinstance(raw_paths,list):
                    raise ValueError("paths 必须是列表")
                cleaned_paths=[str(item).strip() for item in (raw_paths or []) if isinstance(item,str) and str(item).strip()]
                cleaned_items=[
                    {"path":str(item.get("path") or "").strip(),"layer":str(item.get("layer") or "").strip()}
                    for item in (raw_items or [])
                    if isinstance(item,dict) and str(item.get("path") or "").strip()
                ]
                return self._json(200,gis_core_client.release_owner_datasets(self._owner(),paths=cleaned_paths,items=cleaned_items))
            except (ValueError,gis_core_client.CoreError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/fs/xy-preview":
            try:
                return self._json(200,xy_table.preview(data))
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/fs/xy-convert":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    result=xy_table.convert(data)
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (ValueError,OSError) as ex:
                msg=str(ex)
                return self._json(504 if "超时" in msg or "timed out" in msg.lower() else 400,{"error":msg})
        if p=="/api/fs/cancel":
            # Session scoped: client may only cancel its OWN running/queued view.
            try:
                epoch=GDAL_WORK.validate_epoch(data.get("epoch"))
                count=GDAL_WORK.cancel(self._owner(),epoch)
                return self._json(200,{"cancelled":count,"epoch":epoch})
            except ValueError as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/fs/attributes":
            try:
                with GDAL_WORK.job("interactive",self._owner(),epoch=data.get("epoch"),wait=12):
                    source=filesystem.resolve(data.get("path"))
                    if "fids" in data:
                        result=gdal_stream.attributes_by_fids(source,data.get("layer"),data["fids"])
                    else:
                        result=gdal_stream.attributes_page(source,data.get("layer"),data.get("page",0),
                            data.get("pageSize",100),after=data.get("after"))
                return self._json(200,result)
            except (GdalCancelled,GdalAborted):
                return self._json(409,{"cancelled":True,"error":"过时的属性请求已终止"})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:
                msg=str(ex)
                return self._json(504 if "超时" in msg or "timed out" in msg.lower() else 400,{"error":msg})
        if p=="/api/fs/viewport":
            epoch=data.get("epoch") or "vlegacy"+secrets.token_hex(10)
            try:
                with GDAL_WORK.job("viewport",self._owner(),epoch=epoch,wait=2):
                    result=gdal_stream.viewport(
                        filesystem.resolve(data.get("path")),data.get("layer"),
                        data.get("bbox"),data.get("limit",160),data.get("after"))
                return self._json(200,result)
            except (GdalCancelled,GdalAborted):
                return self._json(409,{"cancelled":True,"error":"旧视口数据任务已终止"})
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:
                msg=str(ex)
                return self._json(504 if "超时" in msg or "timed out" in msg.lower() else 400,{"error":msg})
        if p=="/api/fs/open":
            try:
                with GDAL_WORK.job("interactive",self._owner(),wait=12):
                    result=filesystem.read_gis(data.get("path"),data.get("layer"),data.get("rasterMode","imagery"))
                return self._json(200,result)
            except GdalBusy as ex:return self._json(503,{"error":str(ex)})
            except (OSError,ValueError) as ex:return self._json(400,{"error":str(ex)})
        if p=="/api/tools/favorites":
            try:
                favorite=data.get("favorite")
                if not isinstance(favorite, bool):
                    raise ValueError("收藏标记必须是布尔值")
                saved=tool_registry.set_favorite(self._owner(), data.get("toolId"), favorite)
                return self._json(200,{"favorites":saved})
            except ValueError as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/import/vct/delivery":
            try:
                if not isinstance(data,dict) or set(data)!={"taskId","commit"}:
                    raise ValueError("VCT 交付参数无效")
                result=TASKS.vct_delivery(data["taskId"],self._owner(),data["commit"])
                return self._json(200,result) if result is not None else self._json(404,{"error":"任务不存在"})
            except (ValueError,OSError) as ex:
                return self._json(400,{"error":str(ex)})
        if p=="/api/tasks":
            try:
                job=submit_toolbox_task(self._owner(), str(data.get("kind","")), data.get("params", None))
            except tool_registry.SchemaRejected as ex:
                return self._json(400,{"error":str(ex),"code":"TASK_BATCH_SCHEMA"})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex)})
            except (GdalCancelled, GdalAborted):
                return self._json(409,{"error":"图层读取已取消"})
            except (ValueError, OSError, gis_core_client.CoreError) as ex:
                return self._json(400,{"error":str(ex)})
            except GdalBusy as ex:
                return self._json(503,{"error":str(ex)})
            return self._json(202,{"task":job})
        if p=="/api/tasks/clear":
            return self._json(200,{"cleared":TASKS.clear(self._owner())})
        if p.startswith("/api/tasks/") and p.endswith("/retry"):
            jid=p[len("/api/tasks/"):-len("/retry")]
            try:
                found, replay=TASKS.replay_of(jid, self._owner())
                if not found:
                    return self._json(404,{"error":"任务不存在","code":"TASK_NOT_FOUND"})
                kind=str(replay.get("kind") or "")
                if kind=="gis_index":
                    source=replay.get("source")
                    if not isinstance(source, list) or len(source)!=2:
                        raise TaskError("该任务没有可重放的参数","TASK_RETRY_UNAVAILABLE")
                    checked=gis_core_client.valid_source(source[0])
                    layer=str(source[1] or "").strip()
                    job=TASKS.start(self._owner(),"gis_index",LAYERS,validate_geometry,
                                    source=(str(checked),layer),retry_of=jid)
                else:
                    job=submit_toolbox_task(self._owner(), kind, replay.get("params"), retry_of=jid)
            except tool_registry.SchemaRejected as ex:
                return self._json(400,{"error":str(ex),"code":"TASK_BATCH_SCHEMA"})
            except TaskError as ex:
                status=404 if ex.code=="TASK_NOT_FOUND" else 409
                return self._json(status,{"error":str(ex),"code":ex.code})
            except FileExistsError as ex:
                return self._json(409,{"error":str(ex),"code":"TASK_RETRY_OUTPUT"})
            except (GdalCancelled, GdalAborted):
                return self._json(409,{"error":"图层读取已取消"})
            except (ValueError, OSError, gis_core_client.CoreError) as ex:
                return self._json(400,{"error":str(ex)})
            except GdalBusy as ex:
                return self._json(503,{"error":str(ex)})
            return self._json(202,{"task":job,"retriedFrom":jid})
        if p.startswith("/api/tasks/") and p.endswith("/cancel"):
            jid=p[len("/api/tasks/"):-len("/cancel")]
            job=TASKS.cancel(jid,self._owner())
            return self._json(200,{"task":job}) if job else self._json(404,{"error":"任务不存在"})
        if p=="/api/logout":
            PROJECTS.release(self._owner())
            gis_core_client.remove_owner(self._owner())
            GDAL_WORK.cancel_owner(self._owner())
            EDITOR.discard_prepared_tables(self._owner())
            DIAGNOSTICS.heartbeat("web.ui",active=False)
            cookie=SimpleCookie()
            cookie.load(self.headers.get("Cookie",""))
            sid=cookie.get("GIS_SESSION")
            with LOCK:
                if sid:SESSIONS.pop(sid.value,None)
            return self._json(200,{"ok":True},
                    {"Set-Cookie":"GIS_SESSION=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"})
        return self._json(404,{"error":"接口不存在"})

_SHUTDOWN_LOCK=threading.Lock()
_SHUTTING_DOWN=False
_ACTIVE_SERVER=None

def graceful_shutdown(reason="desktop_close"):
    global _SHUTTING_DOWN
    with _SHUTDOWN_LOCK:
        if _SHUTTING_DOWN:
            return
        _SHUTTING_DOWN=True
    try:
        DIAGNOSTICS.event("desktop.process","INFO","DESKTOP_SHUTDOWN",
            f"ZEROGIS 正在优雅释放后端与原生工作进程（{reason}）")
    except Exception:
        pass
    try:
        GDAL_WORK.cancel_all()
    except Exception:
        pass
    try:
        TASKS.shutdown(wait=False)
    except Exception:
        pass
    try:
        EDITOR.shutdown()
    except Exception:
        pass
    try:
        from qgis_edit_client import QGIS_EDITOR
        QGIS_EDITOR.close()
    except Exception:
        pass
    try:
        import arcgis_edit
        arcgis_edit.WORKER.stop()
    except Exception:
        pass
    try:
        gis_core_client.shutdown()
    except Exception:
        pass
    try:
        with LOCK:
            SESSIONS.clear()
    except Exception:
        pass
    try:
        DIAGNOSTICS.close()
    except Exception:
        pass
    srv=_ACTIVE_SERVER
    if srv is not None:
        try:srv.shutdown()
        except Exception:pass

def run(port=PORT):
    global PORT,_ACTIVE_SERVER
    PORT=int(port)
    # Expired GIS index sidecars are cleared on startup and during idle periods.
    # Windows Task Scheduler independently checks the same 72-hour policy.
    import gis_index_housekeeping
    gis_index_housekeeping.start(TASKS,gis_core_client)
    address=("127.0.0.1",PORT)
    with DiagnosticHTTPServer(address,App) as server:
        _ACTIVE_SERVER=server
        DIAGNOSTICS.event("python.api","INFO","SERVER_READY",
            f"WebGIS Studio listening at http://127.0.0.1:{PORT}")
        try:server.serve_forever(poll_interval=.25)
        except KeyboardInterrupt: pass
        finally:
            _ACTIVE_SERVER=None
            graceful_shutdown("server_exit")

if __name__=="__main__":
    import argparse
    ap=argparse.ArgumentParser()
    ap.add_argument("--port",type=int,default=PORT)
    args=ap.parse_args()
    run(args.port)
