"""GeoWorkspace native GIS Core gateway.  No python_code imports or binaries.

Owns two long-lived C++/GDAL worker processes; process isolation avoids sharing
OGRLayer objects across threads. The existing Python service remains the only
authenticated HTTP listener and the only diagnostics/logging authority.
"""
from __future__ import annotations
import atexit
from contextlib import contextmanager
import base64
from collections import OrderedDict
from concurrent.futures import Future
import csv
import io
import json,math,uuid
import os
from pathlib import Path
import queue
import re
import secrets
import tempfile
import time
import subprocess
import threading

ROOT=Path(__file__).resolve().parents[1]
GDAL=ROOT/"third_party"/"gdal"
DEFAULT_EXE=ROOT/"native"/"bin"/"geoworkspace_gis_core.exe"
STAGED_EXE=ROOT/"native"/"bin"/"Release"/"geoworkspace_gis_core.exe"
# Windows cannot replace an executable while an old research service is using
# it. Use a newer verified local Release build until the next normal publish.
ZOOM15_EXE=ROOT/"native"/"bin"/"Zoom15"/"geoworkspace_gis_core.exe"
ZOOM8_EXE=ROOT/"native"/"bin"/"Zoom8"/"geoworkspace_gis_core.exe"
# B07b field-bearing MVT is a new versioned worker beside the old binaries.
# Never silently run an older core for an attribute-classification request.
B07B_EXE=ROOT/"native"/"bin"/"B07b"/"geoworkspace_gis_core.exe"
B07_ALL_EXE=ROOT/"native"/"bin"/"B07All"/"geoworkspace_gis_core.exe"
# B07 multi-field labels use a side-by-side worker; never overwrite B07All while live.
B07_MULTI_EXE=ROOT/"native"/"bin"/"B07Multi"/"geoworkspace_gis_core.exe"
# IndexV2 is a side-by-side, rollback-safe worker. B07Multi is never overwritten.
# IndexV2 preserves GWI0001 completed caches and adds committed resume checkpoints.
INDEX_V2_EXE=ROOT/"native"/"bin"/"IndexV2"/"geoworkspace_gis_core.exe"
# Durable-state hotfix: verify .gwi headers and retry persistence of a memory index.
INDEX_V2B_EXE=ROOT/"native"/"bin"/"IndexV2b"/"geoworkspace_gis_core.exe"
# SDE1 preserves IndexV2b and distinguishes generic/empty geometry from tables.
SDE_EXE=ROOT/"native"/"bin"/"SDE1"/"geoworkspace_gis_core.exe"
EDIT_EXE=ROOT/"native"/"bin"/"EditV1b"/"geoworkspace_gis_core.exe"
PREVIOUS_EDIT_CORE_EXE=ROOT/"native"/"bin"/"EditCoreV4GdbFlow"/"geoworkspace_gis_core.exe"
LAYER_DELTA_EXE=ROOT/"native"/"bin"/"FileGdbLayerDelta"/"geoworkspace_gis_core.exe"
LABEL_ALL_EXE=ROOT/"native"/"bin"/"LabelAllV1"/"geoworkspace_gis_core.exe"
EDIT_CORE_EXE=ROOT/"native"/"bin"/"FieldWorkbenchV1"/"geoworkspace_gis_core.exe"
EXE=(LABEL_ALL_EXE if LABEL_ALL_EXE.is_file() else
      LAYER_DELTA_EXE if LAYER_DELTA_EXE.is_file() else
      PREVIOUS_EDIT_CORE_EXE if PREVIOUS_EDIT_CORE_EXE.is_file() else
      EDIT_EXE if EDIT_EXE.is_file() else
      SDE_EXE if SDE_EXE.is_file() else
     INDEX_V2B_EXE if INDEX_V2B_EXE.is_file() else
     INDEX_V2_EXE if INDEX_V2_EXE.is_file() else
     B07_MULTI_EXE if B07_MULTI_EXE.is_file() else
     B07_ALL_EXE if B07_ALL_EXE.is_file() else
     B07B_EXE if B07B_EXE.is_file() else
     max((p for p in (DEFAULT_EXE,STAGED_EXE,ZOOM15_EXE,ZOOM8_EXE) if p.is_file()),
         key=lambda p:p.stat().st_mtime_ns,default=DEFAULT_EXE))
# EXE=(STAGED_EXE if STAGED_EXE.is_file() and
#    (not DEFAULT_EXE.is_file() or
#     STAGED_EXE.stat().st_mtime_ns>DEFAULT_EXE.stat().st_mtime_ns)
#    else DEFAULT_EXE)
REGISTRY_LOCK=threading.Lock()
SOURCES={}
SOURCE_ACCESS=threading.Condition(REGISTRY_LOCK)
SOURCE_WRITES=set()
SOURCE_PUBLISHES=set()
SOURCE_READS={}
def _source_key(path):return os.path.normcase(os.path.abspath(str(path)))
@contextmanager
def write_source(path,timeout=15,*,short_publish=False,render_change=None):
    """One physical-source write lease; drain and close cached read handles first."""
    key=_source_key(path);deadline=time.monotonic()+timeout
    with SOURCE_ACCESS:
        if key in SOURCE_WRITES:raise CoreBusy("此数据源正在保存，请稍后重试")
        SOURCE_WRITES.add(key)
        if short_publish:SOURCE_PUBLISHES.add(key)
        try:
            while SOURCE_READS.get(key,0):
                left=deadline-time.monotonic()
                if left<=0:raise CoreBusy("等待此数据源读取结束超时；草稿保留，请停止读取后再保存")
                SOURCE_ACCESS.wait(min(.2,left))
        except BaseException:
            SOURCE_WRITES.discard(key);SOURCE_PUBLISHES.discard(key);SOURCE_ACCESS.notify_all();raise
    try:
        release_dataset(path,keep_registrations=True,render_change=render_change)
        yield
    finally:
        with SOURCE_ACCESS:SOURCE_WRITES.discard(key);SOURCE_PUBLISHES.discard(key);SOURCE_ACCESS.notify_all()
# Each per-user registration token can optionally request one exact source field
# and up to 12 explicit category values. Tokens do not leak raw source paths.
STYLE_TOKENS={}
CACHE_LOCK=threading.Lock()
TILE_CACHE=OrderedDict()
CACHE_BYTES=0
CACHE_MAX=128*1024*1024
# A duplicate tile request should wait on the existing native computation.
TILE_INFLIGHT: dict[tuple,Future]={}

class CoreError(Exception):
    def __init__(self,message,code=""):
        super().__init__(message);self.code=code
class CoreUnavailable(CoreError):pass
class CoreBusy(CoreError):pass
class SourceWritePending(CoreBusy):pass

def _is_tool_cache(path):
    parts={part.casefold() for part in Path(path).parts}
    return "zero-data" in parts or "localmcp" in parts

def index_cache_dir():
    """Envelope and simplified-boundary sidecars for this product.

    Tests may point GW_GIS_INDEX_DIR at a temporary folder. An inherited MCP
    ZERO-Data path is ignored. The directory is created only for the product
    default, never inside the source dataset.
    """
    preset=os.environ.get("GW_GIS_INDEX_DIR")
    if preset and not _is_tool_cache(preset):
        return Path(preset)
    cache=ROOT/"cache"/"geoworkspace-gis-v2"
    cache.mkdir(parents=True, exist_ok=True)
    return cache

def env():
    e=os.environ.copy()
    e.pop("GEOWORKSPACE_DIAG_KEY",None)
    # Prevent inherited search paths from silently resolving DLLs/Python
    # packages from the strictly read-only python_code reference project.
    parent=[part for part in e.get("PATH","").split(os.pathsep)
            if "python_code" not in part.casefold()]
    e["PATH"]=os.pathsep.join([
        str(GDAL/"bin"/"gdal"),str(GDAL/"bin"),str(GDAL/"bin"/"proj9"),*parent])
    for variable in ("PYTHONPATH","PYTHONHOME","QGIS_PREFIX_PATH","OSGEO4W_ROOT"):
        if "python_code" in e.get(variable,"").casefold():
            e.pop(variable,None)
    from gdal_bridge import ascii_safe_data_dir
    e["PROJ_DATA"]=ascii_safe_data_dir(GDAL/"bin"/"proj9"/"share", "proj")
    e["PROJ_LIB"]=e["PROJ_DATA"]
    e["GDAL_DATA"]=ascii_safe_data_dir(GDAL/"bin"/"gdal-data", "gdal-data")
    e["GDAL_DRIVER_PATH"]=str(GDAL/"bin"/"gdal"/"plugins")
    e["PROJ_NETWORK"]="OFF"
    # Sidecars live beside this product. ZERO_DATA_ROOT is the MCP tool
    # directory and must not receive them; the source GDB is never a cache.
    e["GW_GIS_INDEX_DIR"]=str(index_cache_dir())
    return e

def _rename_csv_header(target, old_name, new_name, fields, cancel):
    """Keep all CSV records and the position-based CSVT declaration byte-for-byte."""
    from edit_original_db import SourceError

    temporary = None
    try:
        with target.open("rb") as source:
            bom = source.read(3) == b"\xef\xbb\xbf"
            start = 3 if bom else 0
            candidates = []
            for delimiter in (",", ";", "\t", "|", " "):
                source.seek(start)
                try:
                    header = next(csv.reader(
                        (line.decode("utf-8", errors="surrogateescape") for line in iter(source.readline, b"")),
                        delimiter=delimiter, strict=True))
                except (csv.Error, StopIteration):
                    continue
                if header.count(old_name)==1 and new_name not in header:
                    matches=sum(value in header for value in fields)
                    candidates.append((matches, delimiter, header, source.tell()))
            if not candidates:
                raise SourceError("FIELD_WRITE_FAILED","CSV 首行没有唯一匹配的原字段，原表未修改")
            candidates.sort(key=lambda item:item[0], reverse=True)
            best=candidates[0]
            if len(candidates)>1 and best[0]==candidates[1][0] and best[2]!=candidates[1][2]:
                raise SourceError("FIELD_WRITE_FAILED","无法确认 CSV 字段分隔符，原表未修改")
            _, delimiter, header, end=best
            header[header.index(old_name)]=new_name
            source.seek(max(start,end-2))
            tail=source.read(end-source.tell())
            newline="\r\n" if tail.endswith(b"\r\n") else "\n"
            source.seek(end)
            rewritten=io.StringIO(newline="")
            csv.writer(rewritten,delimiter=delimiter,lineterminator=newline).writerow(header)
            with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as output:
                temporary=Path(output.name)
                if bom:output.write(b"\xef\xbb\xbf")
                output.write(rewritten.getvalue().encode("utf-8",errors="surrogateescape"))
                while chunk:=source.read(1024*1024):
                    if cancel is not None and cancel.is_set():
                        raise SourceError("EDIT_CANCELLED","CSV 字段操作已取消，原表未修改")
                    output.write(chunk)
        os.replace(temporary,target)
    finally:
        if temporary is not None:temporary.unlink(missing_ok=True)


def _csv_schema(data, cancel):
    """Run the GDAL CSV schema rewrite with exclusive access to the staged copy."""
    from edit_original_db import SourceError
    import gdal_bridge

    target, original = Path(data["path"]), Path(data["original"])
    stage = target.parent.parent
    if (target.suffix.lower() != ".csv" or target.name != original.name or target.parent.name != "new"
            or not re.fullmatch(r"\.zgw-edit-[a-f0-9]{32}", stage.name)
            or stage.parent.resolve() != original.parent.resolve() or target.resolve() == original.resolve()
            or target.is_symlink() or not target.is_file()):
        raise SourceError("STAGE_REQUIRED", "CSV 字段操作只允许写入保存暂存副本")
    change = data["change"]
    action = change["action"]
    if action not in {"delete", "rename"}:
        raise SourceError("EDIT_PROTOCOL", "CSV 字段操作无效")
    if action == "rename":
        fields={field["name"] for field in data["schema"]}
        _rename_csv_header(target,change["field"],change["name"],fields,cancel)
        return {}

    def identifier(value):
        return '"' + value.replace('"', '""') + '"'

    table, field = identifier(data["layer"]), identifier(change["field"])
    try:
        with gdal_bridge.cancel_scope(cancel):
            gdal_bridge.run("ogrinfo.exe", "-update", "-oo", "KEEP_GEOM_COLUMNS=NO", "-sql",
                            "ALTER TABLE " + table + " DROP COLUMN " + field, target, timeout=300, limit=1024*1024)
    except ValueError:
        raise SourceError("FIELD_WRITE_FAILED", "CSV 暂存文件的字段操作失败，原表未修改") from None
    return {}


class Worker:
    def __init__(self,stateful=False):
        self.stateful=stateful
        self.lock=threading.RLock() if stateful else threading.Lock()
        self.proc=None
        self.open_paths=set()
    def _start(self):
        binary=EDIT_CORE_EXE if self.stateful else EXE
        if not binary.is_file():
            raise CoreUnavailable("原生空间内核未就绪，请检查软件安装")
        self.proc=subprocess.Popen([str(binary)],cwd=str(ROOT),
            env=env(),stdin=subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,text=True,encoding="utf-8",errors="replace",bufsize=1,
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    def kill(self):
        proc=self.proc
        self.proc=None
        self.open_paths.clear()
        if proc is not None:
            try:
                if proc.poll() is None:proc.kill()
                proc.wait(timeout=2)
            except (OSError,subprocess.TimeoutExpired):pass
            finally:
                for stream in (proc.stdin,proc.stdout):
                    if stream:
                        try:stream.close()
                        except OSError:pass
    def _has_open_path(self,canonical):
        if canonical in self.open_paths:
            return True
        prefix=canonical.rstrip("\\/")+os.sep
        return any(p.startswith(prefix) for p in self.open_paths)
    def release_path(self,path):
        # The editor opens short owned source handles. Closing a read source must
        # never destroy its authoritative workspace/journal process.
        if self.stateful:return False
        canonical=_source_key(path)
        if not self._has_open_path(canonical):
            return False
        if not self.lock.acquire(timeout=10):
            raise CoreBusy("待清理数据源仍被原生查询使用，请稍后重试")
        try:
            if not self._has_open_path(canonical):
                return False
            # No native operation is active while this lock is held. All data
            # handles are read-only; the normal worker lifecycle reopens any
            # other cached source on demand, preserving its committed indices.
            self.kill()
            return True
        finally:
            self.lock.release()
    def call(self,payload,timeout=25,on_progress=None,cancel=None,lock_timeout=2,provider=None):
        if self.stateful:return self._edit_exchange(payload,cancel,provider,on_progress)
        if not self.lock.acquire(timeout=lock_timeout):
            raise CoreBusy("原生GIS工作进程繁忙")
        try:
            if self.proc is None or self.proc.poll() is not None:
                self.kill()
                self._start()
            value={}
            def exchange():
                try:
                    self.proc.stdin.write(json.dumps(payload,ensure_ascii=False,
                         separators=(",",":"))+"\n")
                    self.proc.stdin.flush()
                    while True:
                        line=self.proc.stdout.readline()
                        if not line:raise CoreUnavailable("原生空间内核异常退出")
                        result=json.loads(line)
                        if result.get("event")=="index_progress":
                            if on_progress:
                                try:on_progress(result)
                                except Exception:pass
                            continue
                        if not result.get("ok"):
                            raise CoreError(str(result.get("error") or "GIS处理失败"),str(result.get("code") or ""))
                        value["result"]=result
                        break
                except (OSError,ValueError,CoreError) as ex:
                    value["error"]=ex
            job=threading.Thread(target=exchange,daemon=True)
            job.start()
            deadline=time.monotonic()+timeout
            while job.is_alive():
                remaining=deadline-time.monotonic()
                if remaining<=0:
                    self.kill()
                    job.join(1)
                    raise CoreUnavailable("原生空间内核请求超时，已终止工作进程")
                job.join(min(.2,remaining))
                if cancel is not None and cancel.is_set():
                    self.kill()
                    job.join(1)
                    raise CoreError("原生GIS索引任务已取消，工作进程已回收")
            if "error" in value:
                self.kill()
                raise value["error"]
            if "result" not in value:
                self.kill()
                raise CoreUnavailable("原生空间内核未响应")
            if payload.get("path"):
                self.open_paths.add(_source_key(payload["path"]))
            return value["result"]
        finally:
            self.lock.release()


    def _edit_exchange(self,payload,cancel,provider=None,on_progress=None):
        """Pinned owner. Domain errors/cancellation do not kill other sessions.
        Cancellation is a per-request native boundary flag, not process death."""
        import tempfile
        if cancel is not None and cancel.is_set():raise CoreError("编辑任务已取消","EDIT_CANCELLED")
        while not self.lock.acquire(timeout=.2):
            if cancel is not None and cancel.is_set():raise CoreError("编辑任务已取消","EDIT_CANCELLED")
        cancel_path=None
        try:
            if self.proc is None or self.proc.poll() is not None:
                self.kill();self._start()
            fd,cancel_path=tempfile.mkstemp(prefix="ec3-",suffix=".cancel")
            os.close(fd);os.unlink(cancel_path)
            wire={**payload,"cancelFile":cancel_path}
            result={}
            proc=self.proc
            def exchange():
                qgis_rows = 0
                try:
                    proc.stdin.write(json.dumps(wire,ensure_ascii=False,separators=(",",":"))+"\n");proc.stdin.flush()
                    while True:
                        line=proc.stdout.readline()
                        if not line:raise CoreUnavailable("原生编辑内核异常退出；工作区已保留，请核查保存结果","EDIT_CORE_EXITED")
                        response=json.loads(line)
                        if response.get("event")=="edit_open_progress":
                            if wire["cmd"]!="editcore_open_gdb" or response.get("requestId")!=wire["requestId"]:
                                raise CoreUnavailable("批量开启进度标识不匹配","EDIT_PROTOCOL")
                            if on_progress is not None:on_progress(response)
                            continue
                        if response.get("event")!="provider_request":break
                        if response.get("requestId")!=wire.get("requestId"):
                            raise CoreUnavailable("原来源请求不属于此会话","EDIT_PROTOCOL")
                        reply={"event":"provider_reply","requestId":wire["requestId"],"callId":response.get("callId")}
                        try:
                            if response.get("operation")=="qgis_edit_apply" and response.get("source")=="qgis_edit":
                                from qgis_edit_client import QGIS_EDITOR
                                result_ = QGIS_EDITOR.call("apply",cancel=cancel,rows=response["data"]["rows"])
                                qgis_rows += len(result_["rows"])
                            elif response.get("operation")=="csv_schema" and response.get("source")=="csv_schema":
                                result_ = _csv_schema(response.get("data",{}),cancel)
                            elif response.get("source")=="qgis_file":
                                from qgis_edit_client import QGIS_EDITOR
                                operation = response["operation"]
                                if operation not in {"file_probe","file_begin","file_rows","file_schema","file_commit","file_abort",
                                                     "file_gpkg_begin","file_gpkg_commit"}:
                                    raise CoreUnavailable("文件编辑请求无效","EDIT_PROTOCOL")
                                result_ = QGIS_EDITOR.call(operation,
                                    cancel=None if operation=="file_abort" else cancel, **response["data"])
                            elif provider is not None:
                                result_ = provider(response)
                            else:
                                raise CoreUnavailable("原来源请求不属于此会话","EDIT_PROTOCOL")
                            reply.update(ok=True,result=result_)
                        except Exception as exc:
                            from edit_original_db import SourceError
                            reply.update(ok=False,code=exc.code if isinstance(exc,SourceError) else "SOURCE_IO",error=str(exc) if isinstance(exc,SourceError) else "原来源操作失败，事务未确认")
                        proc.stdin.write(json.dumps(reply,ensure_ascii=False,separators=(",",":"))+"\n");proc.stdin.flush()
                    if response.get("requestId")!=wire.get("requestId") or response.get("schemaVersion")!=3:
                        raise CoreUnavailable("编辑响应版本或请求标识不匹配","EDIT_PROTOCOL")
                    if response.get("ok") and qgis_rows:
                        response.update(editEngine="QGIS C++", qgisRows=qgis_rows)
                    result["value"]=response
                except (OSError,ValueError,CoreError) as ex:result["error"]=ex
            thread=threading.Thread(target=exchange,daemon=True);thread.start()
            while thread.is_alive():
                thread.join(.2)
                if cancel is not None and cancel.is_set() and payload.get("cmd")!="editcore_status":
                    Path(cancel_path).touch(exist_ok=True)
            if "error" in result:
                self.kill();raise result["error"]
            response=result["value"]
            if not response.get("ok"):
                # A validation error belongs to this request, never the owner lifetime.
                raise CoreError(str(response.get("error") or "编辑操作失败"),str(response.get("code") or "EDIT_CORE_FAILED"))
            return response
        finally:
            if cancel_path:
                try:os.unlink(cancel_path)
                except FileNotFoundError:pass
            self.lock.release()

@contextmanager
def edit_owner():
    """Admit requests to the serial owner before taking a GDAL permit."""
    with CONTROL_WORKERS[0].lock:
        yield

def edit_call(command,*,cancel=None,provider=None,on_progress=None,**args):
    if not command.startswith("editcore_") or args.get("schemaVersion")!=3:
        raise CoreError("编辑协议无效","EDIT_PROTOCOL")
    if not EDIT_CORE_EXE.is_file():raise CoreUnavailable("原生编辑内核未安装，请使用完整安装包","EDIT_CORE_UNAVAILABLE")
    return CONTROL_WORKERS[0].call({"cmd":command,**args},cancel=cancel,provider=provider,on_progress=on_progress)

# Native worker queues isolate interactive calls and one-time indexing from
# map tiles. A queued request never fails solely due to a 2s lock timeout.
WORKERS=[Worker(),Worker()]
CONTROL_WORKERS=[Worker(stateful=True),Worker()]
INDEX_WORKERS=[Worker()]
TILE_AVAILABLE=queue.Queue()
CONTROL_AVAILABLE=queue.Queue()
INDEX_AVAILABLE=queue.Queue()
for worker in WORKERS:TILE_AVAILABLE.put(worker)
for worker in CONTROL_WORKERS[1:]:CONTROL_AVAILABLE.put(worker)
for worker in INDEX_WORKERS:INDEX_AVAILABLE.put(worker)

@contextmanager
def _native_worker(command,cancel):
    pool=(TILE_AVAILABLE if command=="tile" else
          INDEX_AVAILABLE if command=="index_build" else CONTROL_AVAILABLE)
    # Queue admission waits for a free worker; pending index work is cancellable.
    while True:
        if cancel is not None and cancel.is_set():
            raise CoreError("原生GIS任务已取消")
        try:
            worker=pool.get(timeout=.2)
            break
        except queue.Empty:
            continue
    try:
        yield worker
    finally:
        pool.put(worker)

def _call_unleased(command,*,worker,on_progress=None,cancel=None,**args):
    timeout=3600 if command=="index_build" else 120 if command=="tile" else 60
    return worker.call({"cmd":command,**args},timeout=timeout,on_progress=on_progress,
                       cancel=cancel,lock_timeout=2)

def _check_source_read(key, *, wait_for_publish=True):
    if wait_for_publish and key in SOURCE_PUBLISHES:
        SOURCE_ACCESS.wait_for(lambda:key not in SOURCE_PUBLISHES,timeout=1.0)
    if key in SOURCE_WRITES:raise SourceWritePending("此来源正在保存，请稍后读取")

def call(command,*,on_progress=None,cancel=None,**args):
    path=args.get("path")
    key=_source_key(path) if path else None
    reading=bool(key and command not in ("edit_commit","edit_commit_status"))
    if reading:
        with SOURCE_ACCESS:
            _check_source_read(key,wait_for_publish=command!="tile")
    # A queued tile has no open dataset handle. Only admitted reads drain a
    # source writer. Check permission again once the worker is ours.
    with _native_worker(command,cancel) as worker:
        if reading:
            with SOURCE_ACCESS:
                _check_source_read(key,wait_for_publish=command!="tile")
                SOURCE_READS[key]=SOURCE_READS.get(key,0)+1
        try:
            return _call_unleased(command,worker=worker,on_progress=on_progress,cancel=cancel,**args)
        finally:
            if reading:
                with SOURCE_ACCESS:
                    SOURCE_READS[key]-=1
                    if not SOURCE_READS[key]:SOURCE_READS.pop(key,None)
                    SOURCE_ACCESS.notify_all()

def ready():
    return EXE.is_file() and (GDAL/"bin"/"gdal"/"gdal312.dll").exists() or (
        EXE.is_file() and any((GDAL/"bin").glob("gdal*.dll")))

def health():
    if not EXE.is_file():return {"available":False,"reason":"C++ GIS Core 尚未编译"}
    if not GDAL.is_dir():return {"available":False,"reason":"GeoWorkspace 独立 GDAL 依赖不存在"}
    try:
        return {"available":True,**call("health"),"workers":len(WORKERS),"native":True}
    except (CoreError,OSError) as ex:
        return {"available":False,"reason":str(ex)}

def prewarm_startup():
    """Prepare the actual read, tile and edit workers without opening a source."""
    from gdal_runtime import GDAL_WORK
    owner = "workstation-startup"
    timings = {}
    for name, command, count in (("readMs", "health", 1), ("tileMs", "tile", len(WORKERS))):
        start = time.perf_counter()
        for _ in range(count):
            with GDAL_WORK.job("interactive", owner, wait=2):
                with _native_worker(command, None) as worker:
                    worker.call({"cmd": "health"}, timeout=5)
        timings[name] = round((time.perf_counter()-start)*1000, 2)
    start = time.perf_counter()
    with edit_owner(), GDAL_WORK.job("interactive", owner, wait=2):
        edit_call("editcore_health", schemaVersion=3, requestId=uuid.uuid4().hex)
    timings["editMs"] = round((time.perf_counter()-start)*1000, 2)
    return timings

def valid_source(path):
    import local_files
    p=local_files.resolve(path)
    if not p.exists() or p.suffix.lower() not in local_files.gdal_bridge.VECTOR_EXT:
        raise ValueError("路径不存在或不是支持的 GIS 数据集")
    if p.is_dir() and p.suffix.lower()!=".gdb":
        raise ValueError("只能选择GDB目录或独立GIS文件")
    return p

def index_status(path,layer):
    p=valid_source(path)
    if not str(layer or "").strip():raise ValueError("必须选择空间图层")
    result=call("index_status",path=str(p),layer=str(layer))
    # A fast spatial filter can draw the current window immediately. The
    # read-only envelope index is only a background acceleration for large
    # layers, so it must not block registration or switch the graphic type.
    large=float(result.get("sourceCount") or 0)>=50000
    indexed=float(result.get("indexedFeatures") or 0)
    has_index=bool(result.get("diskPersisted")) or indexed>0
    # Older workers omit this field. A new worker keeps the background index
    # running until the simplified-boundary sidecar exists beside the envelopes.
    display=result.get("displayPersisted")
    display_ready=True if display is None else bool(display)
    result["envelopePending"]=bool(
        large and result.get("fastSpatialFilter") and
        not (has_index and (display_ready or result.get("incrementalDisplay"))))
    result["overview"]=False
    return result

def clear_tile_cache(path,layer):
    global CACHE_BYTES
    with CACHE_LOCK:
        for key in [k for k in TILE_CACHE if k[0]==str(path) and k[1]==str(layer)]:
            blob,_=TILE_CACHE.pop(key)
            CACHE_BYTES-=len(blob)

def build_index(path,layer,on_progress=None,cancel=None):
    p=valid_source(path)
    if not str(layer or "").strip():raise ValueError("必须选择空间图层")
    result=call("index_build",path=str(p),layer=str(layer),force=True,
                on_progress=on_progress,cancel=cancel)
    clear_tile_cache(p,layer)
    return result

def register(owner,path,layer):
    p=valid_source(path)
    catalog=call("layers",path=str(p))
    items=catalog.get("layers",[])
    if not layer and len(items)==1:layer=items[0]["name"]
    item=next((x for x in items if x["name"]==layer),None)
    if not item:raise ValueError("请选择有效的 GDB 空间图层")
    if item["kind"]=="table":raise ValueError("非空间表不能显示为MVT")
    from layer_menu import is_disk_graphics
    graphics=is_disk_graphics(p,layer)
    status=index_status(str(p),item["name"])
    if not status.get("ready"):
        raise ValueError("此图层缺少快速空间索引，请先执行一次性的只读索引准备")
    token=secrets.token_hex(16)
    with REGISTRY_LOCK:
        existing=[key for key in SOURCES if key[0]==owner]
        for old_key in existing[:max(0,len(existing)-23)]:
            SOURCES.pop(old_key,None)
            STYLE_TOKENS.pop(old_key,None)
        SOURCES[(owner,token)]=(str(p),item["name"])
    return {"id":token,"layer":item,"driver":catalog.get("driver"),"graphicsStorage":graphics,
            "sourceLayer":"cadastre","type":"vector",
            "overview":False,
             "indexedFeatures":(int(status["indexedFeatures"])
                                if status.get("indexedFeatures") else None),
            "tileTemplate":f"/api/gis-v2/tiles/{token}/{{z}}/{{x}}/{{y}}.pbf"}

def style_fields(owner,token):
    """Return the native source's strict categorical fields; no feature scan."""
    path,layer=lookup(owner,token)
    return call("style_fields",path=path,layer=layer)


def style_profile(owner,token,field):
    """Bounded 2048-feature category preview; not an authoritative inventory."""
    path,layer=lookup(owner,token)
    if not isinstance(field,str) or not 0<len(field.encode("utf-8"))<=128:
        raise ValueError("STYLE_FIELD_INVALID")
    return call("style_profile",path=path,layer=layer,field=field)


def style_numeric_profile(owner,token,field):
    """Bounded numerical sample; cannot be mistaken for exact statistics."""
    path,layer=lookup(owner,token)
    if not _style_safe_field(field):
        raise ValueError("STYLE_FIELD_INVALID")
    return call("style_numeric_profile",path=path,layer=layer,field=field)


def _style_safe_field(field):
    return (isinstance(field,str) and 0<len(field.encode("utf-8"))<=128
            and field.strip()==field and not any(ord(ch)<32 or ord(ch)==127 for ch in field))


def _style_safe_values(values):
    return (isinstance(values,list) and 1<=len(values)<=12
            and all(isinstance(v,str) and len(v.encode("utf-8"))<=128
                    and not any(ord(ch)<32 or ord(ch)==127 for ch in v)
                    for v in values) and len(values)==len(set(values)))


def style_register(owner,token,field,values,mode="category",label_field="",label_fields=None):
    """A new immutable, session-bound token for categorical, numeric, label or plain tile."""
    if mode not in ("category","numeric","none"):
        raise ValueError("STYLE_MODE_INVALID")
    if not isinstance(label_field,str) or (label_field and not _style_safe_field(label_field)):
        raise ValueError("LABEL_FIELD_INVALID")
    if label_fields is not None:
        if (not isinstance(label_fields,list) or not 2<=len(label_fields)<=3 or
            not label_field or label_fields[0]!=label_field or
            len(set(map(str,label_fields)))!=len(label_fields) or
            not all(_style_safe_field(x) for x in label_fields)):
            raise ValueError("LABEL_FIELDS_INVALID")
    if mode=="category":
        if field=="" and values==[]:
            mode="none"
        elif not _style_safe_field(field) or not _style_safe_values(values):
            raise ValueError("STYLE_CATEGORIES_INVALID")
    elif mode=="numeric":
        if not _style_safe_field(field) or values!=[]:
            raise ValueError("STYLE_NUMERIC_INVALID")
    elif field!="" or values!=[]:
        raise ValueError("STYLE_MODE_INVALID")
    path,layer=lookup(owner,token)
    sample={"examined":0}
    if mode=="category":
        sample=call("style_profile",path=path,layer=layer,field=field)
        if sample.get("field")!=field:
            raise CoreError("STYLE_FIELD_MISMATCH")
    elif mode=="numeric":
        sample=call("style_numeric_profile",path=path,layer=layer,field=field)
        if sample.get("field")!=field:
            raise CoreError("STYLE_NUMERIC_FIELD_MISMATCH")
    if label_field:
        metadata=call("style_fields",path=path,layer=layer)
        available={item["name"] for item in metadata.get("fields",[]) if "name" in item}
        if any(f not in available for f in (label_fields or [label_field])):
            raise ValueError("LABEL_FIELD_NOT_FOUND")
    new_token=secrets.token_hex(16)
    with REGISTRY_LOCK:
        existing=[k for k in SOURCES if k[0]==owner]
        for key in existing[:max(0,len(existing)-23)]:
            SOURCES.pop(key,None)
            STYLE_TOKENS.pop(key,None)
        SOURCES[(owner,new_token)]=(path,layer)
        if mode!="none" or label_field:
            STYLE_TOKENS[(owner,new_token)]={
                "field":field if mode!="none" else "",
                "values":tuple(values),
                "mode":mode,"label_field":label_field,
                **({"label_fields":tuple(label_fields)} if label_fields is not None else {})}
    return {
        "id":new_token,"styleField":field if mode!="none" else "",
        "styleMode":mode,"styleValues":values,"labelField":label_field,
        **({"labelFields":label_fields} if label_fields is not None else {}),
        "tileTemplate":f"/api/gis-v2/tiles/{new_token}/{{z}}/{{x}}/{{y}}.pbf",
        "sourceLayer":"cadastre","type":"vector",
        "sampleOnly":mode!="none","examined":sample.get("examined",0)
    }


def lookup(owner,token):
    with REGISTRY_LOCK:row=SOURCES.get((owner,token))
    if not row:raise ValueError("数据源未注册或不属于当前会话")
    return row

def tile(owner,token,z,x,y):
    global CACHE_BYTES
    path,layer=lookup(owner,token)
    z,x,y=int(z),int(x),int(y)
    if not 0<=z<=22 or not (0<=x<(1<<z) and 0<=y<(1<<z)):
        raise ValueError("瓦片坐标错误")
    with REGISTRY_LOCK:
        style=STYLE_TOKENS.get((owner,token))
    field=style["field"] if style else ""
    values=style["values"] if style else ()
    mode=style.get("mode","category") if style else "none"
    label_field=style.get("label_field","") if style else ""
    label_fields=style.get("label_fields") if style else None
    # Keep the legacy cache-key shape precisely unchanged for one-field tiles.
    key=(path,layer,z,x,y,field,values,mode,label_field)+(
        (label_fields,) if label_fields is not None else ())
    with CACHE_LOCK:
        hit=TILE_CACHE.get(key)
        if hit is not None:
            TILE_CACHE.move_to_end(key)
            return hit
        pending=TILE_INFLIGHT.get(key)
        owner_of_job=pending is None
        if owner_of_job:
            pending=Future()
            TILE_INFLIGHT[key]=pending
    if not owner_of_job:
        return pending.result()
    try:
        request={"path":path,"layer":layer,"z":z,"x":x,"y":y}
        if mode=="category" and field:
            request["style_field"]=field
            request["style_values"]=list(values)
        elif mode=="numeric" and field:
            request["numeric_field"]=field
        if label_field:
            request["label_field"]=label_field
        if label_fields is not None:
            request["label_fields"]=list(label_fields)
        result=call("tile",**request)
        blob=base64.b64decode(result["contentBase64"],validate=True)
        if len(blob)>8*1024*1024+4096:raise CoreError("MVT瓦片超过可接受大小")
        value=(blob,result.get("skipped",0))
        if len(blob)<CACHE_MAX//2:
            with CACHE_LOCK:
                # A publication may invalidate a computation after its source
                # read lease was released but before it reaches this cache.
                if TILE_INFLIGHT.get(key) is not pending:
                    pending.set_result(value)
                    return value
                while TILE_CACHE and CACHE_BYTES+len(blob)>CACHE_MAX:
                    _,old=TILE_CACHE.popitem(last=False)
                    CACHE_BYTES-=len(old[0])
                TILE_CACHE[key]=value
                CACHE_BYTES+=len(blob)
        pending.set_result(value)
        return value
    except Exception as exc:
        pending.set_exception(exc)
        raise
    finally:
        with CACHE_LOCK:
            if TILE_INFLIGHT.get(key) is pending:
                TILE_INFLIGHT.pop(key,None)

def feature(owner,token,fid):
    path,layer=lookup(owner,token)
    fid=int(fid)
    if not 0<=fid<=2**53-1:
        raise ValueError("FID超出当前Web精度范围")
    return call("feature",path=path,layer=layer,fid=fid)

def feature_envelopes(owner,token,fids):
    """Return source-FID envelopes in EPSG:4326 without transferring geometry."""
    if (not isinstance(fids,list) or not 1<=len(fids)<=1000 or
        any(isinstance(fid,bool) or not isinstance(fid,int) or not 0<=fid<=2**53-1
            for fid in fids)):
        raise ValueError("FID包络查询每批需为1到1000个安全整数")
    if not isinstance(token,str) or not token:
        raise ValueError("数据源令牌无效")
    path,layer=lookup(owner,token)
    return call("feature_envelopes",path=path,layer=layer,fids=fids)

def _valid_measurement_id(value,label):
    if not isinstance(value,str) or not 16<=len(value)<=64:
        raise ValueError(f"{label}无效")
    try:uuid.UUID(value)
    except (ValueError,AttributeError) as exc:raise ValueError(f"{label}必须是 UUID") from exc
    return value

def _measurement_vertices(geometry,depth=0):
    if depth>8:raise ValueError("量测 geometry 嵌套层级超过限制")
    kind=geometry.get("type")
    if kind=="GeometryCollection":
        children=geometry.get("geometries")
        if not isinstance(children,list) or not children:
            raise ValueError("测量 GeometryCollection 不能为空")
        total=0
        for child in children:
            if not isinstance(child,dict):raise ValueError("GeoJSON geometry 无效")
            total+=_measurement_vertices(child,depth+1)
            if total>100000:raise ValueError("量测几何超过 100000 个顶点")
        return total
    coords=geometry.get("coordinates")
    def visit(value,level=0):
        if level>8:raise ValueError("量测 coordinates 嵌套层级超过限制")
        if not isinstance(value,list) or not value:
            raise ValueError("GeoJSON coordinates 不能为空")
        if (len(value)==2 and all(isinstance(n,(int,float)) and not isinstance(n,bool)
                                  for n in value)):
            lon,lat=map(float,value)
            if (not math.isfinite(lon) or not math.isfinite(lat) or
                not -180<=lon<=180 or not -90<=lat<=90):
                raise ValueError("量测坐标必须是有效 EPSG:4326 经度/纬度")
            return 1
        total=0
        for item in value:
            total+=visit(item,level+1)
            if total>100000:raise ValueError("量测几何超过 100000 个顶点")
        return total
    return visit(coords,depth)

def measure_geometry(geometry,*,request_id,epoch,source_fid=None,crs="EPSG:4326"):
    """Measure a bounded 2D GeoJSON geometry on the isolated native worker."""
    request_id=_valid_measurement_id(request_id,"requestId")
    epoch=_valid_measurement_id(epoch,"measurement epoch")
    if crs!="EPSG:4326":raise ValueError("量测输入 CRS 必须明确为 EPSG:4326")
    if not isinstance(geometry,dict) or geometry.get("type") not in {
        "Point","MultiPoint","LineString","MultiLineString","Polygon",
        "MultiPolygon","GeometryCollection"}:
        raise ValueError("只支持 GeoJSON 点、线、多边形及其 Multi/Collection 类型")
    count=_measurement_vertices(geometry)
    if not 1<=count<=100000:raise ValueError("量测几何需为 1 至 100000 个顶点")
    encoded=json.dumps(geometry,ensure_ascii=False,separators=(",",":"),allow_nan=False)
    if len(encoded.encode("utf-8"))>2*1024*1024:
        raise ValueError("量测几何超过 2 MiB")
    if source_fid is not None and (isinstance(source_fid,bool) or
       not isinstance(source_fid,int) or not 0<=source_fid<=2**53-1):
        raise ValueError("原始 FID 必须是安全非负整数")
    request={"schemaVersion":1,"inputSchema":"geojson.geometry/2d",
             "requestId":request_id,"epoch":epoch,"crs":crs,"geometry":geometry}
    if source_fid is not None:request["sourceFid"]=source_fid
    result=call("measure_geometry",**request)
    if (result.get("schemaVersion")!=1 or result.get("requestId")!=request_id or
        result.get("epoch")!=epoch or result.get("crs")!="EPSG:4326"):
        raise CoreError("GIS_MEASURE_RESPONSE_MISMATCH")
    return result

def measure_feature(owner,token,fid,*,request_id,epoch):
    """Measure the original OGR geometry selected from a session-owned source FID."""
    request_id=_valid_measurement_id(request_id,"requestId")
    epoch=_valid_measurement_id(epoch,"measurement epoch")
    if isinstance(fid,bool) or not isinstance(fid,int) or not 0<=fid<=2**53-1:
        raise ValueError("原始 FID 必须是安全非负整数")
    if (not isinstance(token,str) or len(token)!=32 or
        any(ch not in "0123456789abcdef" for ch in token)):
        raise ValueError("地图图层注册令牌无效")
    path,layer=lookup(owner,token)
    result=call("measure_feature",schemaVersion=1,inputSchema="source-feature/1",
                 requestId=request_id,epoch=epoch,path=path,layer=layer,fid=fid)
    if (result.get("schemaVersion")!=1 or result.get("requestId")!=request_id or
        result.get("epoch")!=epoch or result.get("sourceFid")!=fid or
        result.get("geometrySource")!="original-source-fid"):
        raise CoreError("GIS_MEASURE_RESPONSE_MISMATCH")
    return result

def remove_owner(owner):
    with REGISTRY_LOCK:
        for key in [k for k in SOURCES if k[0]==owner]:
            SOURCES.pop(key,None)
            STYLE_TOKENS.pop(key,None)

def _tile_in_display_change(key, change):
    if isinstance(change,tuple):
        return any(_tile_in_display_change(key,item) for item in change)
    _, layer, z, x, y, *_ = key
    if layer in change["otherLayers"]:
        return True
    if layer != change["layer"]:
        return False
    if not change["geometryChanged"]:
        style_field, label_field = key[5], key[8]
        extra_labels = key[9] if len(key)>9 else ()
        if change["fields"].isdisjoint((style_field, label_field, *extra_labels)):
            return False
    if not change["precise"]:
        return True
    half_world = 20037508.342789244
    size = 2 * half_world / (1 << z)
    left, top = -half_world + x * size, half_world - y * size
    pad = size / 64
    return any(a <= left + size + pad and c >= left - pad and
               b <= top + pad and d >= top - size - pad
               for a, b, c, d in change["bounds3857"])


def _matches_source_key(candidate,target_key):
    cand=_source_key(candidate)
    if cand==target_key:
        return True
    prefix=target_key.rstrip("\\/")+os.sep
    return cand.startswith(prefix)


def release_dataset(path,*,keep_registrations=False,render_change=None):
    """Close only this dataset in existing workers before deleting an owned unpublished import."""
    text=str(path)
    target_key=_source_key(text)
    for worker in (*WORKERS,*CONTROL_WORKERS,*INDEX_WORKERS):
        worker.release_path(text)
    with REGISTRY_LOCK:
        for key in ([] if keep_registrations else [key for key,value in SOURCES.items() if _matches_source_key(value[0],target_key)]):
            SOURCES.pop(key,None);STYLE_TOKENS.pop(key,None)
    with CACHE_LOCK:
        def invalidated(key):
            return (_matches_source_key(key[0],target_key) and
                    (render_change is None or _tile_in_display_change(key, render_change)))
        for key in [key for key in TILE_INFLIGHT if invalidated(key)]:
            TILE_INFLIGHT.pop(key)
        for key in [key for key in TILE_CACHE if invalidated(key)]:
            blob,_=TILE_CACHE.pop(key)
            global CACHE_BYTES
            CACHE_BYTES-=len(blob)


def _active_edit_layers(target_key,layer_cf=""):
    matched=[]
    try:
        import edit_sessions
        editor=getattr(edit_sessions,"EDITOR",None)
        if editor is None:
            return matched
        with editor.lock:
            sessions=list(editor.sessions.values())
        for s in sessions:
            sp=s.get("path")
            if not sp:continue
            sl=str(s.get("layer") or "")
            if layer_cf:
                if _source_key(sp)==target_key and sl.casefold()==layer_cf:
                    matched.append(sl)
            elif _matches_source_key(sp,target_key):
                matched.append(sl or Path(sp).name)
    except Exception:
        pass
    return matched


def is_in_use(path,layer=""):
    """Check whether a dataset (or specific table/layer within it) is currently loaded or being edited."""
    target_key=_source_key(path)
    layer_cf=str(layer or "").strip().casefold()
    layers=[]
    writing=False
    with REGISTRY_LOCK:
        for _,val in SOURCES.items():
            sp,sl=val[0],str(val[1] or "")
            if layer_cf:
                if _source_key(sp)==target_key and sl.casefold()==layer_cf:
                    layers.append(sl)
            elif _matches_source_key(sp,target_key):
                layers.append(sl or Path(sp).name)
        for wk in SOURCE_WRITES:
            if layer_cf:
                if wk==target_key:
                    writing=True;break
            elif _matches_source_key(wk,target_key):
                writing=True;break
    edit_layers=_active_edit_layers(target_key,layer_cf)
    all_layers=sorted({x for x in (*layers,*edit_layers) if x})
    return {"inUse":bool(all_layers or writing),"layers":all_layers,"editing":bool(edit_layers or writing)}


def release_owner_datasets(owner,paths=None,items=None):
    """Unregister owner's specific (path, layer) entries and close worker handles only when the whole DB is unused."""
    entries=[]
    seen=set()
    for item in (items or ()):
        if not isinstance(item,dict):continue
        text=str(item.get("path") or "").strip()
        if not text:continue
        layer=str(item.get("layer") or "").strip()
        key=_source_key(text)
        sig=(key,layer.casefold())
        if sig not in seen:
            seen.add(sig)
            entries.append((key,text,layer))
    for raw in (paths or ()):
        text=str(raw or "").strip()
        if not text:continue
        key=_source_key(text)
        sig=(key,"")
        if sig not in seen:
            seen.add(sig)
            entries.append((key,text,""))

    released_tables=[]
    touched_dbs={}
    for key,text,layer in entries:
        layer_cf=layer.casefold()
        touched_dbs.setdefault(key,text)
        with REGISTRY_LOCK:
            for reg_key in [
                k for k,v in SOURCES.items()
                if k[0]==owner and _source_key(v[0])==key and (not layer_cf or str(v[1] or "").casefold()==layer_cf)
            ]:
                SOURCES.pop(reg_key,None)
                STYLE_TOKENS.pop(reg_key,None)
        with CACHE_LOCK:
            def _tile_matches(tile_key):
                if _source_key(tile_key[0])!=key:
                    return False
                if layer_cf and str(tile_key[1] or "").casefold()!=layer_cf:
                    return False
                return True
            for tk in [tk for tk in TILE_INFLIGHT if _tile_matches(tk)]:
                TILE_INFLIGHT.pop(tk,None)
            for tk in [tk for tk in TILE_CACHE if _tile_matches(tk)]:
                blob,_=TILE_CACHE.pop(tk)
                global CACHE_BYTES
                CACHE_BYTES-=len(blob)
        released_tables.append({"path":text,"layer":layer})

    released=[]
    skipped=[]
    for key,text in touched_dbs.items():
        still_used=is_in_use(text,layer="")["inUse"]
        if not still_used:
            for worker in (*WORKERS,*CONTROL_WORKERS,*INDEX_WORKERS):
                worker.release_path(text)
            released.append(text)
        else:
            skipped.append(text)
    return {"ok":True,"released":released,"releasedTables":released_tables,"skipped":skipped}

@atexit.register
def shutdown():
    global CACHE_BYTES
    with REGISTRY_LOCK:
        SOURCES.clear()
        STYLE_TOKENS.clear()
    with CACHE_LOCK:
        TILE_INFLIGHT.clear()
        TILE_CACHE.clear()
        CACHE_BYTES=0
    for worker in (*WORKERS,*CONTROL_WORKERS,*INDEX_WORKERS):
        try:worker.kill()
        except Exception:pass

