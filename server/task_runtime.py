"""Local-only GIS task manager; tasks survive hiding the browser panel.

Finished records are appended to an owner-hashed file under output/b08_task_history.
That file belongs to this TaskManager. It is not a second task center and stores
no executable payload.
"""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import re
import threading
import logging
LOGGER=logging.getLogger('python.tasks')
import time
import uuid
import source_inspect
import tool_registry
from gdal_runtime import BACKGROUND, GdalBusy, GdalCancelled
from gdal_bridge import GdalAborted

_HISTORY_DIR = Path(__file__).resolve().parents[1] / "output" / "b08_task_history"
_TERMINAL = {"completed", "failed", "cancelled"}
_HISTORY_STATUS = {"", "queued", "running", "completed", "failed", "cancelled"}
_TASK_ID = re.compile(r"^[a-f0-9]{32}$")
_PATH_LEAK = re.compile(r"(?i)([A-Za-z]:\\|[\\/](?:Users|home|windows)[\\/]|\.\.)")
_SECRET_WORD = ("password", "passwd", "token", "secret", "cookie", "authorization")
EDIT_TASK_KINDS = {"edit_open","edit_save","edit_close","edit_save_end"}
TABLE_SELECTION_TASKS = {"table_select_attribute", "table_select_location"}
_PHASE = {
    "queued": ("TASK_QUEUED", "INFO", "任务已进入队列"),
    "started": ("TASK_STARTED", "INFO", "任务已启动"),
    "progress": ("TASK_PROGRESS", "INFO", "任务进度已更新"),
    "completed": ("TASK_COMPLETED", "INFO", "任务已完成"),
    "failed": ("TASK_FAILED", "ERROR", "任务失败"),
    "cancelled": ("TASK_CANCELLED", "INFO", "任务已取消"),
    "retry": ("TASK_RETRY", "INFO", "任务已按原参数重试"),
}

def owner_key(owner):
    if not isinstance(owner, str) or not owner:
        return ""
    return hashlib.sha256(owner.encode("utf-8")).hexdigest()[:32]

def _safe_token(value, limit=80):
    text = str(value if value is not None else "")
    folded = text.casefold()
    if _PATH_LEAK.search(text) or any(word in folded for word in _SECRET_WORD):
        return "[REDACTED]"
    return text[:limit]

def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")

class TaskCancelled(Exception):
    pass

class TaskError(ValueError):
    def __init__(self, message, code):
        super().__init__(message)
        self.code = code

class TaskManager:
    ALLOWED = {"quality", "inventory", "gis_index", "source_inspect", "vector_export", "batch_inspect", "raster_export", "vector_buffer", "vector_intersection", "vector_clip", "vector_extract", "vector_overlay", "vector_proximity", "vector_statistics", "raster_analysis", "spatial_analysis_extra", "vct_import", "layer_source", "select_attribute", "select_location", "table_export", "layer_menu_data"} | EDIT_TASK_KINDS | TABLE_SELECTION_TASKS
    NAMES = {
        "edit_open": "开启全图编辑",
        "edit_save": "保存编辑",
        "edit_close": "结束编辑",
        "edit_save_end": "保存并结束编辑",
        "vct_import":"VCT/XML 原生矢量导入",
        "layer_source":"远程图层只读加载",
        "gis_index": "原始GDB只读空间索引准备",
        "quality": "基础几何质检",
        "inventory": "图层数据统计",
        "source_inspect": "真实图层统计",
        "vector_export": "矢量格式转换",
        "batch_inspect": "批量只读图层统计",
        "raster_export": "栅格只读转换",
        "vector_buffer": "安全缓冲区",
        "vector_intersection": "叠加相交",
        "vector_clip": "空间裁剪",
        "vector_extract": "提取分析",
        "vector_overlay": "叠加分析",
        "vector_proximity": "邻近分析",
        "vector_statistics": "空间统计",
        "raster_analysis": "栅格分析", "spatial_analysis_extra": "空间分析",
        "select_attribute": "按属性选择",
        "select_location": "按位置选择",
        "table_select_attribute": "属性表 · 按属性选择",
        "table_select_location": "属性表 · 按位置选择",
        "table_export": "属性表导出",
    }
    def __init__(self):
        self.lock = threading.RLock()
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="gis-task")
        self.jobs = OrderedDict()
        self.flags = {}
        self._edit_warmup = None
        self._native_warmup = None
        self._analysis_warmup = None

    def prewarm_edit_runtime(self):
        with self.lock:
            if self._edit_warmup is None:
                self._edit_warmup=self.executor.submit(self._warm_edit_runtime)

    def _warm_edit_runtime(self):
        from diagnostics import install
        from qgis_edit_client import QGIS_EDITOR
        start=time.perf_counter()
        ready=False
        try:
            QGIS_EDITOR.call("health")
            ready=True
        except Exception:
            LOGGER.exception("原生编辑内核预热失败")
        install().event("python.tasks","INFO" if ready else "WARNING","EDIT_QGIS_PREWARM_TIMING",
                        "原生编辑内核后台准备结束",{"ready":ready,"elapsedMs":round((time.perf_counter()-start)*1000,2)})
        return ready

    def prewarm_startup(self):
        self.prewarm_edit_runtime()
        with self.lock:
            if self._native_warmup is None:
                self._native_warmup = self.executor.submit(self._warm_native_runtime)

    def prewarm_analysis(self):
        with self.lock:
            if self._analysis_warmup is None:
                self._analysis_warmup = self.executor.submit(self._warm_analysis_runtime)

    def startup_status(self):
        def state(future):
            if future is None: return "idle"
            if not future.done(): return "pending"
            return "ready" if not future.cancelled() and not future.exception() and future.result() else "unavailable"
        with self.lock:
            return {"qgis": state(self._edit_warmup), "native": state(self._native_warmup),
                    "analysis": state(self._analysis_warmup)}

    def _warm_native_runtime(self):
        import gis_core_client
        return self._startup_check("STARTUP_NATIVE_TIMING", "原生 GIS 进程准备结束",
                                   gis_core_client.prewarm_startup)

    def _warm_analysis_runtime(self):
        def load():
            from shapely.geometry import Point
            from shapely.strtree import STRtree
            point = Point(0, 0)
            if len(STRtree([point]).query(point, predicate="intersects")) != 1:
                raise RuntimeError("空间分析运行时校验失败")
            return {}
        return self._startup_check("STARTUP_ANALYSIS_TIMING", "空间分析库后台准备结束", load)

    @staticmethod
    def _startup_check(code, message, check):
        from diagnostics import install
        start = time.perf_counter()
        details = {}
        ready = False
        try:
            details = check()
            ready = True
        except Exception:
            LOGGER.exception(message)
        install().event("python.tasks", "INFO" if ready else "WARNING", code, message,
                        {**details, "ready": ready, "elapsedMs": round((time.perf_counter()-start)*1000, 2)})
        return ready

    def _event_view(self, job):
        kind = job.get("kind") if job.get("kind") in self.ALLOWED else "unknown"
        status = job.get("status") if job.get("status") in _HISTORY_STATUS else "unknown"
        return {
            "id": job.get("id") or "",
            "owner": job.get("owner") or "",
            "kind": kind,
            "status": status,
            "progress": int(job.get("progress") or 0),
            "code": str(job.get("_errorCode") or ""),
            "retryOf": str(job.get("_retryOf") or ""),
        }
    def _emit(self, phase, view):
        code, level, message = _PHASE[phase]
        if phase=="failed" and view.get("kind") in TABLE_SELECTION_TASKS and view.get("code")=="INVALID_WHERE":
            code,level,message="TASK_INPUT_REJECTED","INFO","属性条件未通过校验"
        details = {
            "taskId": _safe_token(view.get("id"), 32),
            "kind": _safe_token(view.get("kind"), 40),
            "status": _safe_token(view.get("status"), 20),
            "ownerKey": owner_key(view.get("owner") or ""),
            "progress": str(max(0, min(100, int(view.get("progress") or 0)))),
        }
        if view.get("code"):
            details["code"] = _safe_token(view.get("code"), 64)
        if phase == "retry" and view.get("retryOf"):
            details["retryOf"] = _safe_token(view.get("retryOf"), 32)
        try:
            from diagnostics import install
            install().event("python.tasks", level, code, message, details)
        except Exception:
            LOGGER.exception("任务诊断事件写入失败")
    def _fail_code(self, exc):
        if isinstance(exc, GdalBusy):
            return "TASK_GDAL_BUSY"
        text = str(exc)
        if "符号链接" in text or "workspace" in text or "不受信任" in text:
            return "TASK_PATH_DENIED"
        return "TASK_RUN_FAILED"
    def _bind_background(self, jid, cancel):
        with self.lock:
            job = self.jobs.get(jid)
            owner = job.get("owner") if job else ""
        if owner:
            BACKGROUND.bind(owner, cancel, jid)
    def _update(self, jid, **kw):
        emit = None
        with self.lock:
            job = self.jobs.get(jid)
            if not job:
                return
            previous = job.get("status")
            mark = int(job.get("_progressMark", -1))
            job.update(kw)
            job["updated"] = now()
            status = job.get("status")
            phase = None
            if status != previous and status == "running":
                phase = "started"
            elif status != previous and status in _TERMINAL:
                phase = {"completed": "completed", "failed": "failed", "cancelled": "cancelled"}[status]
            elif status == "running":
                progress = int(job.get("progress") or 0)
                bucket = progress // 25
                if bucket > mark and progress < 100:
                    job["_progressMark"] = bucket
                    phase = "progress"
            if phase:
                emit = (phase, self._event_view(job))
            if status in _TERMINAL and not job.get("_archived"):
                job["_archived"] = True
                try:
                    self._archive_locked(job)
                except Exception:
                    job["_archived"] = False
                    LOGGER.exception("任务历史写入失败 task=%s", jid)
        if emit:
            self._emit(*emit)
    def _finish(self, jid, **kw):
        if kw.get("status") == "cancelled":
            kw["cancelState"] = "cancelled"
        error_code = kw.pop("error_code", "")
        if error_code:
            kw["_errorCode"] = error_code
        result = kw.get("result")
        if isinstance(result, dict):
            with self.lock:
                kind = self.jobs.get(jid, {}).get("kind", "")
            try:
                kw["presentation"] = source_inspect.build_presentation(kind, result, kw.get("status") or "")
            except Exception:
                LOGGER.exception("结果呈现失败 task=%s", jid)
                kw["presentation"] = None
        self._update(jid, **kw)
    def start(self, owner, kind, layers, validate, source=None, params=None, retry_of=None, *, edit_job=None, selection_job=None, export_job=None):
        if kind not in self.ALLOWED:
            raise ValueError("不支持的 GIS 任务")
        edit_task=kind in EDIT_TASK_KINDS
        table_selection=kind in TABLE_SELECTION_TASKS
        prepared_output=kind in {"table_export","layer_menu_data","vector_extract","vector_overlay","vector_proximity","vector_statistics","raster_analysis","spatial_analysis_extra"}
        if edit_task and edit_job is None:
            raise ValueError("请从当前地图的编辑页提交编辑任务")
        if table_selection and selection_job is None:
            raise ValueError("请从属性表提交选择任务")
        if prepared_output and export_job is None:
            raise ValueError("请从当前图层提交数据任务")
        if kind=="gis_index" and (not source or len(source)!=2 or not all(source)):
            raise ValueError("空间索引任务需要有效的数据源与图层")
        if retry_of is not None and (not isinstance(retry_of, str) or not _TASK_ID.fullmatch(retry_of)):
            raise TaskError("重试来源无效", "TASK_RETRY_UNAVAILABLE")
        checked=None
        if kind=="layer_source":
            import layer_sources
            checked=layer_sources.validate(params)
        elif kind=="vct_import":
            import vct_import
            checked=vct_import.validate(params)
        elif kind in ("source_inspect", "vector_export", "batch_inspect", "raster_export", "vector_buffer", "vector_intersection", "vector_clip"):
            checked=tool_registry.validate(kind, params)
        elif kind in ("select_attribute", "select_location"):
            if not isinstance(params, dict):
                raise ValueError("选择任务参数格式无效")
            checked=dict(params)
        elif params not in (None, {}):
            raise ValueError("该任务不接受额外参数")
        replay={"kind":kind,"params":checked,
                "source":[str(source[0]),str(source[1])] if source else None}
        with self.lock:
            if edit_task:
                document,run=edit_job
                existing=next((j for j in self.jobs.values() if j["owner"]==owner and j["kind"] in EDIT_TASK_KINDS
                               and j["documentId"]==document and j["status"] not in _TERMINAL
                               and not self.flags[j["id"]].is_set()),None)
                if existing:
                    if existing["kind"]!=kind:raise ValueError("当前地图已有编辑任务，请等待完成")
                    return self._view(existing,compact=True)
            active = sum(1 for j in self.jobs.values()
                         if j["owner"] == owner and j["status"] in ("queued", "running"))
            if active >= 4:
                raise ValueError("最多同时排队或运行 4 个任务")
            jid = uuid.uuid4().hex
            cancel = threading.Event()
            self.jobs[jid] = {
                "id":jid, "owner":owner, "kind":kind,
                "name":self.NAMES.get(kind, kind),
                "status":"queued","progress":0,"created":now(),
                "updated":now(),"started":None,"finished":None,
                "message":"等待执行","result":None,"error":None,
                "cancelState":"none","presentation":None,
                "_replay":replay,"_archived":False,
                "_retryOf":retry_of or "","_errorCode":"","_progressMark":-1
            }
            if edit_task:
                self.jobs[jid].update(documentId=document,cancellable=True,retryable=False,_replay=None)
            elif table_selection:
                self.jobs[jid].update(documentId=selection_job[0],cancellable=True,retryable=False,_replay=None)
                if len(selection_job)>2 and selection_job[2]:
                    self.jobs[jid]["name"]=selection_job[2]
            elif prepared_output:
                self.jobs[jid].update(documentId=export_job[0],cancellable=True,retryable=False,_replay=None)
                if len(export_job)>2 and export_job[2]:
                    self.jobs[jid]["name"]=export_job[2]
            self.flags[jid] = cancel
            old = [k for k,v in self.jobs.items()
                   if v["status"] not in ("queued","running")]
            for k in old[:-80]:
                self.jobs.pop(k,None);self.flags.pop(k,None)
            queued = self._event_view(self.jobs[jid])
        self._emit("queued", queued)
        if retry_of:
            self._emit("retry", queued)
        if edit_task:
            self.executor.submit(self._run_edit_task,jid,kind,run,cancel)
        elif table_selection:
            self.executor.submit(self._run_table_selection,jid,selection_job[1],cancel)
        elif prepared_output:
            title=self.NAMES["table_export"] if kind=="table_export" else export_job[2]
            self.executor.submit(self._run_prepared_output,jid,export_job[1],cancel,title)
        elif kind=="layer_source":
            self.executor.submit(self._run_layer_source,jid,checked,cancel)
        elif kind=="vct_import":
            self.executor.submit(self._run_vct_import,jid,checked,cancel)
        elif kind=="gis_index":
            self.executor.submit(self._run_native_index,jid,source,cancel)
        elif kind=="source_inspect":
            self.executor.submit(self._run_source_inspect,jid,checked,cancel)
        elif kind=="vector_export":
            self.executor.submit(self._run_vector_export,jid,checked,cancel)
        elif kind=="vector_buffer":
            self.executor.submit(self._run_vector_buffer,jid,checked,cancel)
        elif kind=="vector_intersection":
            self.executor.submit(self._run_vector_intersection,jid,checked,cancel)
        elif kind=="vector_clip":
            self.executor.submit(self._run_vector_clip,jid,checked,cancel)
        elif kind=="raster_export":
            self.executor.submit(self._run_raster_export,jid,checked,cancel)
        elif kind=="batch_inspect":
            self.executor.submit(self._run_batch_inspect,jid,list(checked["items"]),cancel)
        elif kind=="select_attribute":
            self.executor.submit(self._run_select_attribute,jid,checked,cancel)
        elif kind=="select_location":
            self.executor.submit(self._run_select_location,jid,checked,cancel)
        else:
            snapshot = [(l["name"],list(l["features"])) for l in layers]
            self.executor.submit(self._run, jid, kind, snapshot, validate, cancel)
        return self.public(jid,owner,compact=edit_task)
    def edit_task_active(self,owner):
        with self.lock:
            return any(j["owner"]==owner and j["kind"] in EDIT_TASK_KINDS and j["status"] not in _TERMINAL
                       for j in self.jobs.values())
    def _run_table_selection(self,jid,run,cancel):
        from spatial_selection import SpatialCancelled
        from edit_sessions import EditError
        if cancel.is_set():return
        self._bind_background(jid,cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在准备属性表选择")
        try:
            result=run(cancel,self._progress(jid,cancel))
            if cancel.is_set():raise TaskCancelled()
            result.setdefault("matched",len(result.get("fids",result.get("indices",[]))))
            if "deletedSlots" in result:
                message=f"已核对 {result['matched']:,} 条有效记录"
                if result["deletedSlots"]:
                    message+=f"，排除 {result['deletedSlots']:,} 个已删除槽位"
            elif result.get("valid") and not any(key in result for key in ("fids","indices","previewFids","previewIndices")):
                message="属性条件校验通过"
            else:
                message=f"属性表选择完成，命中 {result['matched']} 条"
            self._finish(jid,status="completed",progress=100,finished=now(),result=result,
                         message=message)
        except (TaskCancelled,GdalCancelled,GdalAborted,SpatialCancelled,source_inspect.SourceCancelled):
            self._finish(jid,status="cancelled",finished=now(),message="属性表选择已取消")
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",finished=now(),message="属性表选择已取消")
            else:
                code=exc.code if isinstance(exc,EditError) else self._fail_code(exc)
                message=str(exc) if isinstance(exc,(EditError,ValueError,GdalBusy)) else "请检查数据源和选择条件"
                self._finish(jid,status="failed",finished=now(),message="属性表选择失败",error=message,error_code=code)
                if not isinstance(exc,(EditError,ValueError,GdalBusy)):
                    LOGGER.exception("属性表选择执行异常 task=%s code=%s",jid,code)
        finally:
            BACKGROUND.clear()
    def _run_prepared_output(self,jid,run,cancel,title):
        from edit_sessions import EditError
        if cancel.is_set():return
        self._bind_background(jid,cancel)
        self._update(jid,status="running",started=now(),progress=5,message=f"正在准备{title}")
        try:
            result=run(cancel,self._progress(jid,cancel))
            if cancel.is_set():raise TaskCancelled()
            cnt = result.get('outputCount', result.get('matchedCount', result.get('exported', 0))) if isinstance(result, dict) else 0
            self._finish(jid,status="completed",progress=100,finished=now(),result=result,
                         message=f"{title}完成，共 {cnt:,} 条")
        except (TaskCancelled,GdalCancelled,source_inspect.SourceCancelled):
            self._finish(jid,status="cancelled",finished=now(),message=f"{title}已取消")
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",finished=now(),message=f"{title}已取消")
            else:
                code=exc.code if isinstance(exc,EditError) else ("DATA_EXPORT_EXISTS" if isinstance(exc,FileExistsError) else self._fail_code(exc))
                message=str(exc) if isinstance(exc,(EditError,ValueError,FileExistsError,GdalBusy)) else f"{title}失败，请检查数据源与目录权限"
                self._finish(jid,status="failed",finished=now(),message=f"{title}失败",error=message,error_code=code)
                if not isinstance(exc,(EditError,ValueError,FileExistsError,GdalBusy)):
                    LOGGER.exception("图层数据任务执行异常 task=%s code=%s",jid,code)
        finally:
            BACKGROUND.clear()
    def _run_edit_task(self,jid,kind,run,cancel):
        title=self.NAMES[kind]
        # Return the acknowledged outcome once a lifecycle operation begins.
        with self.lock:
            if cancel.is_set():
                return
            message="正在准备可写图层和属性表" if kind=="edit_open" else f"正在准备{title}"
            self._update(jid,status="running",started=now(),cancellable=False,message=message)

        def progress(item):
            self._update(jid,progress=min(99,100*item["completed"]//item["total"]),
                         message=item.get("message") or f'已处理 {item["completed"]} / {item["total"]} 个图层或表')

        try:
            result=run(progress)
            self._log_edit_timing(jid,kind,result)
            keys=("completed","total","opened","fileGdbGroups") if kind=="edit_open" else ("completed","total","saved","closed","failed")
            summary={k:result[k] for k in keys}
            if kind=="edit_open":
                message=f'已处理 {summary["completed"]} / {summary["total"]}，开启 {summary["opened"]} 个图层或表'
            else:
                message=f'已保存 {summary["saved"]} 项，已结束 {summary["closed"]} 项，未完成 {summary["failed"]} 项'
            self._update(jid,status="completed",progress=100,finished=now(),result=summary,_editResult=result,
                         message=message)
        except TaskCancelled:
            self._finish(jid,status="cancelled",message="登录已失效，编辑任务已取消",finished=now())
        except Exception:
            self._finish(jid,status="failed",message=f"{title}任务失败",error="请先核对当前地图的编辑状态",
                         error_code="EDIT_TASK_FAILED",finished=now())
            LOGGER.exception("编辑地图任务失败 task=%s",jid)
    def _log_edit_timing(self,jid,kind,result):
        try:
            from diagnostics import install
            center=install()

            def emit(code, label, metrics, identity):
                metrics=[(key, round(value,2)) for key,value in metrics.items() if type(value) in (int,float)]
                width=8-len(identity)
                for offset in range(0,len(metrics),width):
                    center.event("python.tasks","INFO",code,label,{**identity,**dict(metrics[offset:offset+width])})

            emit("EDIT_TASK_TIMING","编辑任务服务端耗时",result.get("timingMs",{}),{"taskId":jid,"kind":kind})
            group=0
            for item in result.get("items",[]):
                commit=item.get("commit",{})
                if not commit.get("fileTimingMs"):continue
                group+=1
                identity={"taskId":jid,"group":group}
                if commit.get("commitEngine")=="QGIS C++":
                    identity["engine"]="QGIS C++"
                emit("EDIT_FILE_TIMING","FileGDB 保存分段耗时",commit["fileTimingMs"],identity)
                for index in commit.get("fileSpatialIndexTiming", ()):
                    emit("EDIT_FILE_SPATIAL_INDEX_TIMING","FileGDB 图层空间索引耗时",
                         index,{**identity,"layer":index["layer"]})
                totals={key:commit["fileStageStats"][key] for key in
                        ("stageMs","writeMs","flushMs","verifyMs","publishMs","privateBytes","preparedBytes")
                        if key in commit["fileStageStats"]}
                emit("EDIT_FILE_TOTALS","FileGDB 保存阶段合计",totals,identity)
        except Exception:
            LOGGER.exception("编辑任务耗时诊断写入失败")
    def _progress(self,jid,cancel):
        def pulse(percent,message):
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            self._update(jid,progress=max(0,min(99,int(percent))),message=message)
        return pulse
    def _run_layer_source(self,jid,params,cancel):
        import layer_sources
        result=None
        self._bind_background(jid,cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在读取远程图层")
        try:
            result=layer_sources.prepare(params,cancel=cancel,progress=self._progress(jid,cancel))
            if cancel.is_set():raise layer_sources.Cancelled()
            self._finish(jid,status="completed",progress=100,message="图层来源已就绪",result=result,finished=now())
        except Exception as exc:
            if result is not None:layer_sources.discard(result)
            if cancel.is_set() or isinstance(exc,(layer_sources.Cancelled,source_inspect.SourceCancelled,GdalCancelled)):
                self._finish(jid,status="cancelled",message="远程图层读取已取消",finished=now())
            else:
                self._finish(jid,status="failed",message="远程图层读取失败",error=str(exc),error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("远程图层读取失败 task=%s",jid)
        finally:BACKGROUND.clear()

    def _run_vct_import(self,jid,params,cancel):
        import vct_import
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="VCT 导入已取消")
            return
        result=None
        self._bind_background(jid,cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在导入 VCT")
        try:
            result=vct_import.convert(params,cancel=cancel,progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise vct_import.vct_format.Cancelled("已取消")
            self._finish(jid,status="completed",progress=100,message="VCT 转换核对完成",
                         result=result,finished=now())
        except Exception as exc:
            if result is not None:
                vct_import.discard(result)
            if cancel.is_set() or isinstance(exc,(vct_import.vct_format.Cancelled,source_inspect.SourceCancelled,GdalCancelled)):
                self._finish(jid,status="cancelled",message="VCT 导入已取消",finished=now())
            else:
                self._finish(jid,status="failed",message="VCT 导入失败",error=str(exc),
                             error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("VCT 导入失败 task=%s",jid)
        finally:
            BACKGROUND.clear()

    def vct_delivery(self,jid,owner,commit):
        import vct_import
        if not isinstance(jid,str) or not _TASK_ID.fullmatch(jid) or type(commit) is not bool:
            raise ValueError("VCT 交付参数无效")
        with self.lock:
            job=self.jobs.get(jid)
            if not job or job["owner"]!=owner or job["kind"]!="vct_import":
                return None
            if job["status"]!="completed" or not isinstance(job.get("result"),dict) or job.get("_vctDiscarded"):
                raise ValueError("VCT 转换结果尚不可交付")
            if commit:
                job["_vctDelivered"]=True
                return {"committed":True}
            if job.get("_vctDelivered"):
                return {"discarded":False,"retained":True}
            result=job["result"]
            job["_vctDiscarded"]=True
        try:
            vct_import.discard(result)
        except Exception:
            with self.lock:
                job["_vctDiscarded"]=False
            raise
        self._finish(jid,status="cancelled",message="未交付 VCT 结果已撤回",result=None,presentation=None,finished=now())
        return {"discarded":True}

    def source_delivery(self,jid,owner,commit):
        import layer_sources
        if not isinstance(jid,str) or not _TASK_ID.fullmatch(jid) or type(commit) is not bool:
            raise ValueError("远程图层 交付参数无效")
        with self.lock:
            job=self.jobs.get(jid)
            if not job or job["owner"]!=owner or job["kind"]!="layer_source":
                return None
            if job["status"]!="completed" or not isinstance(job.get("result"),dict) or job.get("_sourceDiscarded"):
                raise ValueError("远程图层 转换结果尚不可交付")
            if commit:
                job["_sourceDelivered"]=True
                return {"committed":True}
            if job.get("_sourceDelivered"):
                return {"discarded":False,"retained":True}
            result=job["result"]
            job["_sourceDiscarded"]=True
        try:
            layer_sources.discard(result)
        except Exception:
            with self.lock:
                job["_sourceDiscarded"]=False
            raise
        self._finish(jid,status="cancelled",message="未交付 远程图层 结果已撤回",result=None,presentation=None,finished=now())
        return {"discarded":True}

    def _run_source_inspect(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在统计真实图层")
        try:
            result=source_inspect.inspect(params["path"],params["layer"],cancel=cancel,
                                          progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or "featureCount" not in result:
                raise ValueError("统计结果不是真实数据源")
            self._finish(jid,status="completed",progress=100,message="真实图层统计完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消图层统计",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("真实图层统计未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消图层统计",finished=now())
            else:
                self._finish(jid,status="failed",message="真实图层统计失败",
                             error=str(exc),error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("真实图层统计失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _run_vector_export(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在转换矢量图层")
        try:
            result=source_inspect.export_vector(params,cancel=cancel,
                                                progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or result.get("verified") is not True:
                raise ValueError("转换结果未完成真实回读核对")
            self._finish(jid,status="completed",progress=100,message="矢量转换完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消矢量转换",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("矢量转换未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消矢量转换",finished=now())
            else:
                self._finish(jid,status="failed",message="矢量转换失败",
                             error=str(exc),error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("矢量转换失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _run_vector_buffer(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在计算缓冲区")
        try:
            result=source_inspect.buffer_vector(params,cancel=cancel,
                                                progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or result.get("verified") is not True:
                raise ValueError("缓冲区结果未完成真实回读核对")
            if result.get("algorithm") != "gdal vector buffer" or result.get("assumedMetres") is not False:
                raise ValueError("缓冲区结果未使用已证明单位的 GDAL 算法")
            if result.get("invalidCount") != 0 or result.get("format") != "gpkg":
                raise ValueError("缓冲区结果未完成几何核对")
            self._finish(jid,status="completed",progress=100,message="缓冲区计算完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消缓冲区",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("缓冲区未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消缓冲区",finished=now())
            else:
                self._finish(jid,status="failed",message="缓冲区计算失败",
                             error=str(exc)[:500],error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("缓冲区计算失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _run_vector_intersection(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在计算相交")
        try:
            result=source_inspect.intersect_vector(params,cancel=cancel,
                                                   progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or result.get("verified") is not True:
                raise ValueError("相交结果未完成真实回读核对")
            if result.get("algorithm") != "gdal vector layer-algebra intersection":
                raise ValueError("相交结果未使用 GDAL 图层代数")
            if result.get("reprojected") is not False or result.get("userSql") is not False:
                raise ValueError("相交结果包含重投影或任意 SQL")
            if result.get("invalidCount") != 0 or result.get("format") != "gpkg":
                raise ValueError("相交结果未完成几何核对")
            self._finish(jid,status="completed",progress=100,message="相交计算完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消相交",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("相交未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消相交",finished=now())
            else:
                self._finish(jid,status="failed",message="相交计算失败",
                             error=str(exc)[:500],error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("相交计算失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _run_vector_clip(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在计算裁剪")
        try:
            result=source_inspect.clip_vector(params,cancel=cancel,
                                              progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or result.get("verified") is not True:
                raise ValueError("裁剪结果未完成真实回读核对")
            if result.get("algorithm") != "gdal vector layer-algebra clip":
                raise ValueError("裁剪结果未使用 GDAL 图层代数")
            if result.get("reprojected") is not False or result.get("userSql") is not False:
                raise ValueError("裁剪结果包含重投影或任意 SQL")
            if result.get("assumedMetres") is not False or result.get("squareDegreesAsSquareMetres") is not False:
                raise ValueError("裁剪结果把平方度写成了平方米")
            if result.get("maskFieldsCopied") is not False:
                raise ValueError("裁剪结果复制了掩膜字段")
            if result.get("invalidCount") != 0 or result.get("format") != "gpkg":
                raise ValueError("裁剪结果未完成几何核对")
            self._finish(jid,status="completed",progress=100,message="裁剪计算完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消裁剪",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("裁剪未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消裁剪",finished=now())
            else:
                self._finish(jid,status="failed",message="裁剪计算失败",
                             error=str(exc)[:500],error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("裁剪计算失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _public_failure(self, exc):
        text = str(exc)
        if _PATH_LEAK.search(text):
            return "栅格转换失败"
        return text[:500]
    def _run_raster_export(self,jid,params,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=5,message="正在转换栅格")
        try:
            result=source_inspect.export_raster(params,cancel=cancel,
                                                progress=self._progress(jid,cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            if result.get("synthetic") is not False or result.get("verified") is not True:
                raise ValueError("栅格结果未完成真实回读核对")
            if result.get("engine") != "GDAL" or result.get("format") != "tif":
                raise ValueError("栅格结果未完成真实回读核对")
            self._finish(jid,status="completed",progress=100,message="栅格转换完成",
                         result=result,finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid,status="cancelled",message="用户已取消栅格转换",finished=now())
        except GdalBusy as exc:
            self._finish(jid,status="failed",message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙",error_code="TASK_GDAL_BUSY",finished=now())
            LOGGER.exception("栅格转换未获得后台槽 task=%s",jid)
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid,status="cancelled",message="用户已取消栅格转换",finished=now())
            else:
                self._finish(jid,status="failed",message="栅格转换失败",
                             error=self._public_failure(exc),error_code=self._fail_code(exc),finished=now())
                LOGGER.exception("栅格转换失败 task=%s",jid)
        finally:
            BACKGROUND.clear()
    def _batch_row(self, index, item, status, result=None, error=""):
        row={"index":index,"path":item["path"],"layer":item["layer"],"status":status,
             "featureCount":None,"fieldCount":None,"geometry":"","crs":"","engine":"",
             "error":str(error or "")[:500]}
        if not result:
            return row
        if result.get("synthetic") is not False or "featureCount" not in result:
            row["status"]="failed"
            row["error"]="统计结果不是真实数据源"
            return row
        row["featureCount"]=result.get("featureCount")
        row["fieldCount"]=result.get("fieldCount")
        row["geometry"]=str(result.get("geometry") or "")[:100]
        row["engine"]=str(result.get("engine") or "")[:80]
        row["layer"]=str(result.get("layer") or item["layer"])[:300]
        crs=result.get("crs")
        if isinstance(crs, dict) and crs.get("authority") and crs.get("code") is not None:
            row["crs"]=f"{crs['authority']}:{crs['code']}"
        elif isinstance(crs, str):
            row["crs"]=crs[:80]
        return row
    def _batch_result(self, total, rows):
        return {"synthetic":False,"readOnly":True,"mode":"serial","items":rows,
                "total":total,
                "completed":sum(1 for row in rows if row["status"]=="completed"),
                "failed":sum(1 for row in rows if row["status"]=="failed"),
                "cancelled":sum(1 for row in rows if row["status"]=="cancelled"),
                "note":"只读串行统计，不写源数据，不执行外部命令"}
    def _batch_pulse(self, jid, cancel, index, total):
        def pulse(percent, message):
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            local=max(0,min(99,int(percent)))
            overall=int((index*100+local)/max(1,total))
            self._update(jid,progress=min(99,overall),
                         message=f"第 {index+1}/{total} 项 · {message}")
        return pulse
    def _run_batch_inspect(self, jid, items, cancel):
        # One queue item runs the children serially. Cancel stops the current
        # read and does not start the remaining items.
        rows=[]
        total=len(items)
        if cancel.is_set():
            for index, item in enumerate(items):
                rows.append(self._batch_row(index, item, "cancelled", error="未开始已取消"))
            self._finish(jid,status="cancelled",finished=now(),message="已取消",
                         result=self._batch_result(total, rows))
            return
        self._bind_background(jid, cancel)
        self._update(jid,status="running",started=now(),progress=1,message="正在按顺序统计图层")
        stopped=False
        busy=False
        try:
            for index, item in enumerate(items):
                if cancel.is_set():
                    rows.append(self._batch_row(index, item, "cancelled", error="未开始已取消"))
                    for rest_index, rest in enumerate(items[index+1:], start=index+1):
                        rows.append(self._batch_row(rest_index, rest, "cancelled", error="未开始已取消"))
                    stopped=True
                    break
                self._update(jid,progress=int(index*100/max(1,total)),
                             message=f"正在统计第 {index+1}/{total} 项",
                             result=self._batch_result(total, rows))
                try:
                    result=source_inspect.inspect(item["path"],item["layer"],cancel=cancel,
                                                  progress=self._batch_pulse(jid,cancel,index,total))
                    if cancel.is_set():
                        raise source_inspect.SourceCancelled()
                    rows.append(self._batch_row(index, item, "completed", result=result))
                except (source_inspect.SourceCancelled, GdalCancelled):
                    rows.append(self._batch_row(index, item, "cancelled", error="用户已取消"))
                    for rest_index, rest in enumerate(items[index+1:], start=index+1):
                        rows.append(self._batch_row(rest_index, rest, "cancelled", error="未开始已取消"))
                    stopped=True
                    break
                except GdalBusy:
                    rows.append(self._batch_row(index, item, "failed", error="后台 GIS 队列繁忙"))
                    busy=True
                    LOGGER.exception("批量图层统计未获得后台槽 task=%s index=%s", jid, index)
                except Exception as exc:
                    rows.append(self._batch_row(index, item, "failed", error=str(exc)))
                    LOGGER.exception("批量图层统计失败 task=%s index=%s", jid, index)
        finally:
            BACKGROUND.clear()
        payload=self._batch_result(total, rows)
        if stopped:
            self._finish(jid,status="cancelled",message="批量统计已取消",
                         result=payload,finished=now())
            return
        if any(row["status"]=="failed" for row in rows):
            self._finish(jid,status="failed",message="批量统计存在失败项",
                         error="至少一项图层统计失败",error_code="TASK_GDAL_BUSY" if busy else "TASK_RUN_FAILED",
                         result=payload,finished=now())
            return
        self._finish(jid,status="completed",progress=100,message="批量图层统计完成",
                     result=payload,finished=now())
    def _run_native_index(self,jid,source,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消")
            return
        path,layer=source
        self._update(jid,status="running",started=now(),message="正在只读扫描源图层并建立索引")
        LOGGER.info("GIS原生空间索引开始 layer=%s task=%s",layer,jid)
        try:
            import gis_core_client
            def on_progress(progress):
                current=int(progress.get("processed",0))
                total=int(progress.get("total",0))
                percent=min(99,int(progress.get("percent",0)))
                if progress.get("phase")=="display":
                    message=f"正在准备简化边界：{current:,} / {total:,} 条"
                else:
                    message=f"正在建立空间索引：{current:,} / {total:,} 条"
                self._update(jid,progress=percent,message=message)
            result=gis_core_client.build_index(
                path,layer,on_progress=on_progress,cancel=cancel)
            if cancel.is_set():raise TaskCancelled()
            # The index is reusable after restart only when the product sidecar
            # was actually written. Legacy workers omit this field.
            if result.get("diskPersisted") is False:
                raise RuntimeError("索引仅在内存中完成，未写入工程缓存；请检查缓存目录空间与写入权限")
            self._finish(jid,status="completed",progress=100,
                         message="GIS只读空间索引已准备完毕",result=result,
                         finished=now())
            LOGGER.info("GIS原生空间索引完成 layer=%s task=%s",layer,jid)
        except Exception as exc:
            if cancel.is_set() or isinstance(exc,TaskCancelled):
                self._finish(jid,status="cancelled",message="用户已取消索引构建",
                             finished=now())
                LOGGER.info("GIS原生空间索引取消 task=%s",jid)
            else:
                self._finish(jid,status="failed",message="GIS空间索引构建失败",
                             error=str(exc),finished=now())
                LOGGER.exception("GIS原生空间索引失败 layer=%s task=%s",layer,jid)
    def _run(self,jid,kind,items,validate,cancel):
        if cancel.is_set():
            self._finish(jid,status="cancelled",finished=now(),message="已取消");return
        self._update(jid,status="running",started=now(),message="正在处理")
        LOGGER.info("GIS后台任务开始 kind=%s id=%s",kind,jid)
        try:
            total = sum(len(features) for _,features in items)
            processed = 0
            issues = []
            counts = []
            for layer_name,features in items:
                counts.append({"name":layer_name,"count":len(features)})
                for feature in features:
                    if cancel.is_set():
                        raise TaskCancelled()
                    if kind=="quality":
                        try: error=validate(feature)
                        except Exception as exc: error=str(exc)
                        if error:issues.append({"layer":layer_name,
                                                "feature":feature.get("id"),"message":error})
                    processed+=1
                    self._update(jid,progress=int(processed/max(1,total)*100),
                                 message=f"已处理 {processed}/{total} 要素")
                    # Deliberate prototype pace so progress is visible; not QGIS computation.
                    time.sleep(.018)
            if cancel.is_set():raise TaskCancelled()
            if kind=="quality":
                result={"checked":total,"passed":total-len(issues),"issues":issues,
                        "rules":["坐标范围","空几何","线顶点数量","面环闭合"],
                        "note":"基础几何检查，未连接 PyQGIS 专业拓扑算法"}
            else:
                result={"total":total,"layers":counts,
                        "note":"本机虚构数据图层数量和要素数量统计"}
            self._finish(jid,status="completed",progress=100,message="任务完成",
                         result=result,finished=now())
        except TaskCancelled:
            self._finish(jid,status="cancelled",message="用户取消",finished=now())
            LOGGER.info("GIS后台任务取消 id=%s",jid)
        except Exception as exc:
            self._finish(jid,status="failed",error=str(exc),message="任务失败",finished=now())
            LOGGER.exception("GIS后台任务失败 kind=%s id=%s",kind,jid)
    def _view(self, job, compact=False):
        out = {k:v for k,v in job.items() if k!="owner" and not str(k).startswith("_")}
        if not compact and "_editResult" in job:
            out["result"]=job["_editResult"]
        if compact and out.get("kind")=="layer_menu_data" and isinstance(out.get("result"), dict):
            out["result"]={key:value for key,value in out["result"].items() if key!="features"}
        if compact and out.get("kind") in ({"select_attribute", "select_location"} | TABLE_SELECTION_TASKS) and isinstance(out.get("result"), dict):
            res = dict(out["result"])
            res.pop("fids", None)
            res.pop("indices", None)
            res.pop("rows", None)
            res.pop("previewFids", None)
            res.pop("previewIndices", None)
            out["result"] = res
        return out
    def _history_path(self, owner):
        digest=hashlib.sha256(owner.encode("utf-8")).hexdigest()
        return _HISTORY_DIR / (digest+".jsonl")
    def _read_records(self, owner):
        path=self._history_path(owner)
        if not path.is_file():
            return []
        try:
            text=path.read_text(encoding="utf-8")
        except OSError:
            LOGGER.exception("任务历史读取失败")
            return []
        records=[]
        for line in text.splitlines():
            if not line.strip():
                continue
            try:
                item=json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(item, dict) and isinstance(item.get("public"), dict):
                records.append(item)
        return records[-400:]
    def _write_records(self, owner, records):
        path=self._history_path(owner)
        path.parent.mkdir(parents=True, exist_ok=True)
        blob="".join(json.dumps(item, ensure_ascii=False, separators=(",",":"))+"\n"
                     for item in records[-400:])
        temporary=path.with_suffix(".tmp")
        temporary.write_text(blob, encoding="utf-8")
        temporary.replace(path)
        files=sorted(_HISTORY_DIR.glob("*.jsonl"), key=lambda item: item.stat().st_mtime)
        for stale in files[:-200]:
            try:
                stale.unlink()
            except OSError:
                LOGGER.exception("任务历史清理失败")
    def _archive_locked(self, job):
        replay=job.get("_replay") if isinstance(job.get("_replay"), dict) else None
        safe=None
        if replay is not None:
            safe=json.loads(json.dumps({
                "kind":replay.get("kind"),
                "params":replay.get("params"),
                "source":replay.get("source")}, ensure_ascii=False))
        records=[rec for rec in self._read_records(job["owner"])
                 if (rec.get("public") or {}).get("id")!=job["id"]]
        records.append({"public":self._view(job, compact=True),"replay":safe})
        self._write_records(job["owner"], records)
    def _copy_replay(self, replay):
        if not isinstance(replay, dict):
            raise TaskError("该任务没有可重放的参数","TASK_RETRY_UNAVAILABLE")
        try:
            return json.loads(json.dumps({
                "kind":replay.get("kind"),
                "params":replay.get("params"),
                "source":replay.get("source")}, ensure_ascii=False))
        except (TypeError, ValueError) as exc:
            raise TaskError("该任务没有可重放的参数","TASK_RETRY_UNAVAILABLE") from exc
    def public(self,jid,owner,compact=False):
        with self.lock:
            job=self.jobs.get(jid)
            if job:
                if job["owner"]!=owner:return None
                if not compact and "_editResult" in job:job["_editReceiptRead"]=True
                return self._view(job,compact=compact)
            for rec in self._read_records(owner):
                pub=rec.get("public") or {}
                if pub.get("id")==jid:
                    return pub
            return None
    def list(self,owner):
        with self.lock:
            return [self._view(j, compact=True)
                    for j in reversed(list(self.jobs.values())) if j["owner"]==owner][:100]
    def history_page(self, owner, limit, cursor, status):
        if not isinstance(owner, str) or not owner:
            raise TaskError("任务所有者无效","TASK_HISTORY_QUERY")
        if not isinstance(limit, str) or not isinstance(cursor, str) or not isinstance(status, str):
            raise TaskError("历史查询无效","TASK_HISTORY_QUERY")
        if status not in _HISTORY_STATUS:
            raise TaskError("历史状态无效","TASK_HISTORY_QUERY")
        if limit=="":
            size=20
        elif limit.isdigit() and len(limit)<=2:
            size=int(limit)
        else:
            raise TaskError("历史分页大小无效","TASK_HISTORY_QUERY")
        if not 1<=size<=50:
            raise TaskError("历史分页大小无效","TASK_HISTORY_QUERY")
        if cursor=="":
            offset=0
        elif cursor.isdigit() and len(cursor)<=6:
            offset=int(cursor)
        else:
            raise TaskError("历史游标无效","TASK_HISTORY_QUERY")
        with self.lock:
            by_id={}
            for rec in self._read_records(owner):
                pub=dict(rec.get("public") or {})
                ident=pub.get("id")
                if ident:
                    by_id[ident]=pub
            for job in self.jobs.values():
                if job["owner"]==owner:
                    by_id[job["id"]]=self._view(job, compact=True)
            rows=list(by_id.values())
            if status:
                rows=[row for row in rows if row.get("status")==status]
            rows.sort(key=lambda row: (str(row.get("created") or ""), str(row.get("id") or "")), reverse=True)
            total=len(rows)
            page=rows[offset:offset+size]
            nxt=offset+size
            return {"view":"history","tasks":page,"limit":size,"total":total,
                    "nextCursor":str(nxt) if nxt<total else None,"status":status}
    def replay_of(self, jid, owner):
        if not isinstance(jid, str) or not jid or len(jid)>80:
            return False, None
        with self.lock:
            job=self.jobs.get(jid)
            if job and job["owner"]!=owner:
                return False, None
            if job and job["owner"]==owner:
                if job["status"] not in ("failed","cancelled"):
                    raise TaskError("只有失败或已取消的任务可以重试","TASK_RETRY_STATE")
                return True, self._copy_replay(job.get("_replay"))
            match=None
            for rec in self._read_records(owner):
                if (rec.get("public") or {}).get("id")==jid:
                    match=rec
                    break
            if not match:
                return False, None
            if (match.get("public") or {}).get("status") not in ("failed","cancelled"):
                raise TaskError("只有失败或已取消的任务可以重试","TASK_RETRY_STATE")
            return True, self._copy_replay(match.get("replay"))
    def classify(self, jid, owner):
        if not isinstance(jid, str) or not _TASK_ID.fullmatch(jid):
            raise TaskError("任务日志编号无效", "TASK_LOG_QUERY")
        if not isinstance(owner, str) or not owner:
            raise TaskError("任务所有者无效", "TASK_LOG_QUERY")
        with self.lock:
            job=self.jobs.get(jid)
            if job:
                return "self" if job["owner"]==owner else "foreign"
            for rec in self._read_records(owner):
                if (rec.get("public") or {}).get("id")==jid:
                    return "self"
        return "missing"
    def cancel(self,jid,owner):
        wake=False
        with self.lock:
            job=self.jobs.get(jid)
            if job and job["owner"]==owner:
                if job["status"] in ("queued","running") and job.get("cancellable",True):
                    self.flags[jid].set()
                    if job["kind"] in EDIT_TASK_KINDS:
                        self._finish(jid,status="cancelled",cancellable=False,message="排队中的编辑任务已取消",finished=now())
                    else:
                        job["message"]="正在请求取消"
                        job["cancelState"]="requested"
                        job["updated"]=now()
                        wake=True
                view=self._view(job,compact=job["kind"] in EDIT_TASK_KINDS)
            elif job:
                view=None
            else:
                view=None
                for rec in self._read_records(owner):
                    pub=rec.get("public") or {}
                    if pub.get("id")==jid:
                        view=pub
                        break
        if wake and isinstance(jid, str) and _TASK_ID.fullmatch(jid):
            try:
                from gdal_runtime import GDAL_WORK
                GDAL_WORK.cancel(owner, jid)
            except Exception:
                LOGGER.exception("后台槽取消失败 task=%s", jid)
        return view
    def shutdown(self, wait=False):
        cancelled = 0
        with self.lock:
            for jid, job in list(self.jobs.items()):
                if job.get("status") in ("queued", "running"):
                    flag = self.flags.get(jid)
                    if flag is not None:
                        flag.set()
                    if job.get("status") == "queued":
                        self._finish(jid, status="cancelled", cancellable=False,
                                     message="应用正在关闭，排队任务已取消", finished=now())
                    else:
                        job["message"] = "应用正在关闭，正在取消任务"
                        job["cancelState"] = "requested"
                        job["updated"] = now()
                    cancelled += 1
        try:
            self.executor.shutdown(wait=wait, cancel_futures=True)
        except TypeError:
            self.executor.shutdown(wait=wait)
        except Exception:
            LOGGER.exception("任务中心线程池关闭异常")
        return cancelled

    def clear(self,owner):
        with self.lock:
            keys=[k for k,j in self.jobs.items() if j["owner"]==owner
                  and j["status"] in _TERMINAL
                  and ("_editResult" not in j or j.get("_editReceiptRead"))]
            for k in keys:self.jobs.pop(k,None);self.flags.pop(k,None)
            path=self._history_path(owner)
            if path.is_file():
                kept=[]
                for rec in self._read_records(owner):
                    if (rec.get("public") or {}).get("status") in ("queued","running"):
                        kept.append(rec)
                try:
                    self._write_records(owner, kept)
                except OSError:
                    LOGGER.exception("清理任务历史失败")
            return len(keys)

    def _run_select_attribute(self, jid, params, cancel):
        import attribute_search
        if cancel.is_set():
            self._finish(jid, status="cancelled", finished=now(), message="按属性选择已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid, status="running", started=now(), progress=10, message="正在准备按属性选择")
        try:
            field = str(params.get("field") or "")
            op = str(params.get("op") or "contains")
            value = str(params.get("value") or "")
            combine = str(params.get("combine") or "create")
            layer_name = str(params.get("layerName") or params.get("layer") or "")
            if not field:
                raise ValueError("必须指定查询字段")
            if params.get("path") and params.get("layer"):
                self._update(jid, progress=35, message="正在全库检索匹配要素属性")
                res = attribute_search.query(params.get("path"), params.get("layer"), field, op, value, limit=0)
                if cancel.is_set():
                    raise source_inspect.SourceCancelled()
                fids = list(res.get("fids") or [])
                matched = int(res.get("matched") or len(fids))
                rows = list(res.get("rows") or [])[:200]
                result = {
                    "documentId": params.get("documentId") or "",
                    "layerId": params.get("layerId") or "",
                    "layerName": layer_name,
                    "layer": params.get("layer") or "",
                    "field": field,
                    "op": op,
                    "value": value,
                    "combine": combine,
                    "fids": fids,
                    "rows": rows,
                    "matched": matched,
                }
            else:
                self._update(jid, progress=35, message="正在筛选图层要素属性")
                features = params.get("features")
                if not isinstance(features, list):
                    raise ValueError("缺少图层数据源或要素列表")
                norm = attribute_search._normalize_op(op)
                indices = []
                for idx, feat in enumerate(features):
                    if cancel.is_set():
                        raise source_inspect.SourceCancelled()
                    props = feat.get("properties") if isinstance(feat, dict) else {}
                    val = (props or {}).get(field)
                    v = "" if val is None else str(val)
                    a = v.lower()
                    b = value.lower()
                    hit = False
                    if norm == "empty":
                        hit = val is None or v.strip() == ""
                    elif norm == "notempty":
                        hit = val is not None and v.strip() != ""
                    elif norm == "contains":
                        hit = b in a
                    elif norm == "not_contains":
                        hit = val is not None and b not in a
                    elif norm == "starts":
                        hit = a.startswith(b)
                    elif norm == "ends":
                        hit = a.endswith(b)
                    elif norm in ("=", "!="):
                        try:
                            num_eq = v.strip() != "" and value.strip() != "" and float(v) == float(value)
                            eq = a == b or num_eq
                        except ValueError:
                            eq = a == b
                        hit = eq if norm == "=" else not eq
                    elif norm in (">", ">=", "<", "<="):
                        try:
                            x, y = float(v), float(value)
                            hit = (x > y) if norm == ">" else (x >= y) if norm == ">=" else (x < y) if norm == "<" else (x <= y)
                        except ValueError:
                            hit = False
                    if hit:
                        indices.append(idx)
                result = {
                    "documentId": params.get("documentId") or "",
                    "layerId": params.get("layerId") or "",
                    "layerName": layer_name,
                    "field": field,
                    "op": op,
                    "value": value,
                    "combine": combine,
                    "indices": indices,
                    "matched": len(indices),
                }
            self._finish(jid, status="completed", progress=100,
                         message=f"按属性选择完成，命中 {result['matched']} 条",
                         result=result, finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled):
            self._finish(jid, status="cancelled", message="用户已取消按属性选择", finished=now())
        except GdalBusy:
            self._finish(jid, status="failed", message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙", error_code="TASK_GDAL_BUSY", finished=now())
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid, status="cancelled", message="用户已取消按属性选择", finished=now())
            else:
                self._finish(jid, status="failed", message="按属性选择失败",
                             error=str(exc)[:500], error_code=self._fail_code(exc), finished=now())
                LOGGER.exception("按属性选择失败 task=%s", jid)
        finally:
            BACKGROUND.clear()

    def _run_select_location(self, jid, params, cancel):
        from spatial_selection import SpatialCancelled, select_spatial
        if cancel.is_set():
            self._finish(jid, status="cancelled", finished=now(), message="按位置选择已取消")
            return
        self._bind_background(jid, cancel)
        self._update(jid, status="running", started=now(), progress=10, message="正在准备按位置选择")
        try:
            self._update(jid, progress=35, message="正在加载图层几何并计算空间关系")
            res = select_spatial(params, cancel=cancel, progress=self._progress(jid, cancel))
            if cancel.is_set():
                raise source_inspect.SourceCancelled()
            using_source = bool(params.get("targetSource"))
            result = {
                "documentId": params.get("documentId") or "",
                "targetLayerId": params.get("targetLayerId") or "",
                "targetLayerName": params.get("targetLayerName") or "",
                "refLayerName": params.get("refLayerName") or "",
                "relation": res.get("relation") or params.get("relation") or "intersects",
                "combine": str(params.get("combine") or "create"),
                "selectionScope": "layer" if params.get("selectionScope") == "layer" else "document",
                "fids": list(res.get("fids") or []),
                "indices": None if using_source else list(res.get("indices") or []),
                "matched": int(res.get("matched") or 0),
                "checked": int(res.get("checked") or 0),
                "reference": int(res.get("reference") or 0),
            }
            self._finish(jid, status="completed", progress=100,
                         message=f"按位置选择完成，命中 {result['matched']} 条",
                         result=result, finished=now())
        except (source_inspect.SourceCancelled, GdalCancelled, SpatialCancelled):
            self._finish(jid, status="cancelled", message="用户已取消按位置选择", finished=now())
        except GdalBusy:
            self._finish(jid, status="failed", message="后台 GIS 队列繁忙",
                         error="后台 GIS 队列繁忙", error_code="TASK_GDAL_BUSY", finished=now())
        except Exception as exc:
            if cancel.is_set():
                self._finish(jid, status="cancelled", message="用户已取消按位置选择", finished=now())
            else:
                self._finish(jid, status="failed", message="按位置选择失败",
                             error=str(exc)[:500], error_code=self._fail_code(exc), finished=now())
                LOGGER.exception("按位置选择失败 task=%s", jid)
        finally:
            BACKGROUND.clear()

TASKS=TaskManager()
