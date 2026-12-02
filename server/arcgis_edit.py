"""Bridge to the installed ArcGIS Pro workspace editor for .sde connections."""

import atexit
import json
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import threading
import time
import uuid

from edit_original_db import SourceError


ROOT = Path(__file__).resolve().parents[1]


def workspace_path(value):
    if not isinstance(value,str) or not value or value.startswith(("\\\\","//")):
        raise ValueError("请选择本机 ArcGIS .sde 连接文件")
    path=Path(value)
    if not path.is_absolute() or path.suffix.lower()!=".sde" or not path.is_file():
        raise ValueError("请选择有效的 ArcGIS .sde 连接文件")
    if any(p.is_symlink() or p.is_junction() for p in (path,*path.parents)):
        raise ValueError("ArcGIS 连接文件不能经过链接目录")
    resolved=path.resolve()
    if any(part.casefold() in {"python_code","ztgeo_desktop","third_party","runtime"} for part in resolved.parts):
        raise ValueError("此目录中的 ArcGIS 连接不能作为工作数据源")
    return str(resolved)


def interpreter():
    program_files=Path(os.environ.get("ProgramFiles",r"C:\Program Files"))
    return program_files/"ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe"


class ArcGISWorker:
    def __init__(self):
        self.lock=threading.Lock()
        self.process=None

    def stop(self):
        old,self.process=self.process,None
        if old is None:return
        if old.poll() is None:
            old.kill()
            old.wait(timeout=4)
        old.stdin.close();old.stdout.close()

    def start(self):
        exe=interpreter()
        if not exe.is_file():raise SourceError("PROVIDER_UNAVAILABLE","ArcSDE 编辑连接需要已授权的 ArcGIS Pro")
        env={key:value for key,value in os.environ.items() if key.upper() not in
             {"PYTHONPATH","PYTHONHOME","QGIS_PREFIX_PATH","GDAL_DATA","GDAL_DRIVER_PATH","PROJ_LIB","PROJ_DATA","GEOWORKSPACE_DIAG_KEY"}}
        env["PATH"]=os.pathsep.join([str(exe.parent),str(exe.parent/"Library/bin"),
            *[part for part in env.get("PATH","").split(os.pathsep) if "python_code" not in part.casefold()]])
        env.update(PYTHONUTF8="1",PYTHONNOUSERSITE="1",PYTHONDONTWRITEBYTECODE="1")
        self.process=subprocess.Popen([str(exe),"-B","-u",str(Path(__file__).with_name("arcgis_edit_worker.py"))],
            cwd=ROOT,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
            encoding="utf-8",errors="replace",creationflags=subprocess.CREATE_NO_WINDOW)
        replies=self.replies=Queue()
        stdout=self.process.stdout

        def read():
            try:
                for line in stdout:
                    replies.put(line)
            finally:
                replies.put(None)

        threading.Thread(target=read,name="arcgis-edit-replies",daemon=True).start()

    def call(self,operation,data=None,cancel=None):
        if cancel is not None and cancel.is_set():raise SourceError("EDIT_CANCELLED","ArcSDE 操作已取消")
        request={"id":uuid.uuid4().hex,"operation":operation,"data":data or {}}
        try:
            if self.process is None or self.process.poll() is not None:
                self.stop();self.start()
            self.process.stdin.write(json.dumps(request,ensure_ascii=False,allow_nan=False)+"\n")
            self.process.stdin.flush()
            deadline=time.monotonic()+(600 if operation in {"catalog","export"} else 90)
            while time.monotonic()<deadline:
                try:line=self.replies.get(timeout=.15)
                except Empty:
                    if cancel is not None and cancel.is_set():
                        self.stop()
                        raise SourceError("EDIT_CANCELLED","ArcSDE 操作已取消，未确认的事务需要核查")
                    continue
                if line is None:break
                try:reply=json.loads(line)
                except ValueError:continue  # ArcPy may announce initialization on stdout.
                if not isinstance(reply,dict) or reply.get("id")!=request["id"]:continue
                if not reply.get("ok"):
                    code=reply.get("code","SOURCE_IO")
                    message={"CAPABILITY_DENIED":"ArcGIS 未开放此数据集、版本或几何类型的编辑能力",
                             "NOT_ENTERPRISE_GEODATABASE":"该 .sde 文件连接的是普通数据库，请使用 Oracle、SQL Server 或 PostgreSQL 数据库入口",
                             "CONNECTION_CHANGED":"ArcGIS 连接指向的数据库、版本或账号已变化，请重新连接",
                             "COMMIT_UNKNOWN":"ArcSDE 原库提交未获得确认，禁止自动重试",
                             "FIELD_DDL_UNSUPPORTED":"ArcGIS 未开放当前连接的字段结构写入",
                             "FIELD_DEPENDENCY":"ArcGIS 字段受保护、存在依赖或未获得独占架构锁",
                             "SOURCE_CONFLICT":"ArcSDE 原记录已发生变化"}.get(code,"ArcGIS 操作失败，请检查 ArcGIS 许可、连接文件、版本和原库权限")
                    raise SourceError(code,message)
                return reply["result"]
        except (OSError,ValueError,KeyError) as error:
            if isinstance(error,SourceError):raise
            self.stop()
            raise SourceError("SOURCE_UNAVAILABLE","ArcGIS 编辑运行时连接失败") from None
        self.stop()
        raise SourceError("COMMIT_UNKNOWN" if operation=="commit" else "SOURCE_UNAVAILABLE",
                          "ArcGIS 编辑运行时未返回操作结果")


WORKER=ArcGISWorker()
atexit.register(WORKER.stop)


def catalog(config):
    with WORKER.lock:
        result=WORKER.call("catalog",{"workspace":workspace_path(config["url"])})
    config["workspaceIdentity"]=result["identity"]
    return result["datasets"]


def bind(config,item,cancel=None):
    WORKER.call("bind",{"workspace":workspace_path(config["url"]),"name":item["id"],
                       "identity":config["workspaceIdentity"]},cancel)


def export(config,item,target,cancel=None):
    from database_sources import _vrt
    import gdal_bridge

    csv=target.parent/"source.csv"
    vrt=target.parent/"source.vrt"
    alias="gw_wkb_"+uuid.uuid4().hex
    try:
        with WORKER.lock:
            bind(config,item,cancel)
            result=WORKER.call("export",{"csv":str(csv),"geometry":alias},cancel)
        schema=result["schema"]
        geometry=alias if schema["geometryColumn"] else None
        _vrt(vrt,csv,None,geometry,schema["crs"],schema["fidColumn"],schema["schema"],layer="source")
        args=["-f","GPKG",str(target),str(vrt),"-nln","data","-preserve_fid","-lco","FID=_gw_source_fid"]
        if geometry:args.extend(("-t_srs","EPSG:4326"))
        with gdal_bridge.cancel_scope(cancel):
            gdal_bridge.run("ogr2ogr.exe",*args,timeout=600,limit=1024*1024)
        return result["count"]
    finally:
        csv.unlink(missing_ok=True);vrt.unlink(missing_ok=True)


class ArcGISOriginal:
    def __init__(self,descriptor,principal,source):
        import layer_sources
        _,_,self.config,self.item=layer_sources._resolved({"path":descriptor,"accountKey":layer_sources.account_key(principal)})
        self.source=source
        self.bound=False
        self.active=False
        self.cancel=None

    def __call__(self,event):
        if event.get("source")!=self.source:raise SourceError("SOURCE_DENIED","ArcSDE 来源与编辑会话不符")
        operation=event.get("operation")
        if operation not in {"schema","count","get","scan","begin","commit","rollback","insert","update","delete","field_change"}:
            raise SourceError("EDIT_PROTOCOL","不允许的 ArcSDE 原库操作")
        if not self.bound:
            if not WORKER.lock.acquire(timeout=20):raise SourceError("SOURCE_BUSY","ArcGIS 编辑运行时繁忙，请稍后重试")
            self.bound=True
            bind(self.config,self.item,self.cancel)
        result=WORKER.call(operation,event.get("data"),None if operation in {"commit","rollback"} else self.cancel)
        if operation=="begin":self.active=True
        if operation in {"commit","rollback"}:self.active=False
        return result

    def close(self):
        if not self.bound:return
        try:
            if self.active and WORKER.process is not None:WORKER.call("rollback")
        finally:
            self.bound=False
            self.active=False
            WORKER.lock.release()
