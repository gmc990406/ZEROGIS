"""Single process-owned heartbeat and structured log center; no Qt dependency."""
from __future__ import annotations
import atexit
from collections import deque
from datetime import datetime, timezone, timedelta
import json
import logging
import os
from pathlib import Path
import re
import sys
import threading
import time
import uuid

COMPONENTS=frozenset(("diagnostics.core","python.api","python.gdal","python.tasks",
                      "desktop.ui","desktop.process","web.ui","web.gis"))
HEARTBEATS=frozenset(("desktop.ui","web.ui","web.gis","python.api","python.gdal","python.tasks"))
LEVELS=frozenset(("DEBUG","INFO","WARNING","ERROR","CRITICAL"))
SECRET=re.compile(r'(?i)(["\']?(?:password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie)["\']?\s*[:=]\s*)(?:"[^"]*"|\'[^\']*\'|[^\s,;}]+)')
BEARER=re.compile(r'(?i)\bBearer\s+[A-Za-z0-9._~+/-]+')
QUERY=re.compile(r'(?i)([?&](?:token|key|password|secret)=)[^&\s]+')
def redact(value,length=640):
    text=str(value if value is not None else "").replace("\r","\\r").replace("\n","\\n")
    text=SECRET.sub(r"\1[REDACTED]",text)
    text=BEARER.sub("Bearer [REDACTED]",text)
    return QUERY.sub(r"\1[REDACTED]",text)[:length]
def log_directory():
    value=os.environ.get("GEOWORKSPACE_DIAGNOSTICS_DIR","").strip()
    if value:return Path(value)
    # Standalone Python development has no GeoWorkspaceStudio.exe; keep logs in
    # the project root. The WPF launcher always overrides this with EXE/logs.
    return Path(__file__).resolve().parents[1]/"logs"

class DiagnosticCenter:
    _active_lock=threading.Lock()
    _active_production=None
    INTERVAL=.75
    HANG_TIMEOUT=5.0
    MAX_BYTES=8*1024*1024
    RETENTION_DAYS=30
    def __init__(self,directory=None,*,clock=time.monotonic,start_watcher=True):
        if start_watcher:
            with self._active_lock:
                if DiagnosticCenter._active_production is not None:
                    raise RuntimeError("全局诊断服务已存在，禁止另行注册监测器")
                DiagnosticCenter._active_production=self
        self.run_id=uuid.uuid4().hex
        self.directory=Path(directory) if directory else log_directory()
        self.clock=clock
        self.lock=threading.RLock()
        self.allowed=set()
        self.sealed=False
        self.closed=False
        self.storage_ok=False
        self._file=None
        self._filename=None
        self._beats={}
        self._states={}
        self._recent=deque(maxlen=256)
        self.incidents=0
        self.rejected=0
        self.events=0
        self._stop=threading.Event()
        self._watcher=None
        self._probes=[]
        for name in sorted(COMPONENTS):self.register(name)
        self.sealed=True
        self.event("diagnostics.core","INFO","STARTUP","统一诊断中心已启动")
        if start_watcher:
            self.heartbeat("python.api",active=True)
            self._watcher=threading.Thread(target=self._monitor,daemon=True,name="GeoWorkspaceGlobalWatchdog")
            self._watcher.start()

    def register(self,name):
        with self.lock:
            if self.sealed or name not in COMPONENTS or name in self.allowed:
                self.rejected+=1
                if self.sealed:self._write("diagnostics.core","WARNING","REGISTRATION_DENIED",f"拒绝注册诊断范围：{redact(name,80)}")
                return False
            self.allowed.add(name)
            return True

    def _day_files(self,day):
        day=self._valid_day(day)
        root=self.directory.resolve()
        parts=[]
        pat=re.compile(rf"^{re.escape(day)}(?:\.(\d+))?\.jsonl$")
        if not self.directory.is_dir():
            return parts
        for f in self.directory.iterdir():
            m=pat.match(f.name)
            if not m:continue
            try:
                if not f.is_symlink() and f.is_file() and f.resolve().parent==root:
                    idx=int(m.group(1)) if m.group(1) else 1
                    parts.append((idx,f))
            except OSError:
                pass
        parts.sort(key=lambda item:item[0])
        return [item[1] for item in parts]

    def _active_day_file(self,day):
        parts=self._day_files(day)
        if not parts:
            return self.directory/(day+".jsonl")
        last=parts[-1]
        try:
            if last.stat().st_size<self.MAX_BYTES:
                return last
        except OSError:
            return last
        pat=re.compile(rf"^{re.escape(day)}(?:\.(\d+))?\.jsonl$")
        m=pat.match(last.name)
        idx=(int(m.group(1)) if (m and m.group(1)) else 1)+1
        return self.directory/f"{day}.{idx}.jsonl"

    def _open(self):
        try:
            self.directory.mkdir(parents=True,exist_ok=True)
            today=datetime.now(timezone.utc).strftime("%Y-%m-%d")
            name=self._active_day_file(today)
            if name!=self._filename or self._file is None:
                if self._file:self._file.close()
                self._file=name.open("a",encoding="utf-8",buffering=1)
                self._filename=name
                cutoff=datetime.now(timezone.utc)-timedelta(days=self.RETENTION_DAYS)
                for f in self.directory.glob("????-??-??*.jsonl"):
                    try:
                        m=re.match(r"^(\d{4}-\d{2}-\d{2})(?:\.\d+)?$",f.stem)
                        if m and datetime.strptime(m.group(1),"%Y-%m-%d").replace(tzinfo=timezone.utc)<cutoff:f.unlink()
                    except (ValueError,OSError):pass
            self.storage_ok=True
        except OSError:
            self.storage_ok=False

    def _write(self,component,level,code,message,details=None):
        record={"at":datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                "run":self.run_id,"component":component,"level":level,
                "code":redact(code,64),"message":redact(message)}
        if isinstance(details,dict):
            forbidden={"password","token","cookie","secret","authorization","body","payload","properties"}
            record["details"]={redact(k,40):redact(v,160) for k,v in list(details.items())[:8] if str(k).lower() not in forbidden}
        self._recent.append(record)
        self.events+=1
        if level in ("ERROR","CRITICAL"):self.incidents+=1
        if not self.closed:
            try:
                self._open()
                if self._filename and self._filename.is_file() and self._filename.stat().st_size>=self.MAX_BYTES:
                    self._open()
                self._file.write(json.dumps(record,ensure_ascii=False,separators=(",",":"))+"\n")
            except OSError:self.storage_ok=False
        return record

    def event(self,component,level,code,message,details=None):
        with self.lock:
            if component not in self.allowed or level not in LEVELS or not re.fullmatch(r"[A-Z][A-Z0-9_]{1,63}",str(code)):
                self.rejected+=1
                self._write("diagnostics.core","WARNING","EVENT_DENIED",f"拒绝非法日志入口：{redact(component,80)}")
                return False
            self._write(component,level,code,message,details)
            return True

    def heartbeat(self,component,active=True):
        with self.lock:
            if component not in HEARTBEATS or component not in self.allowed:
                self.rejected+=1
                self._write("diagnostics.core","WARNING","HEARTBEAT_DENIED",f"拒绝越权监测器：{redact(component,80)}")
                return False
            before=self._states.get(component)
            self._beats[component]=(self.clock(),bool(active))
            self._states[component]="healthy" if active else "paused"
            if before=="stalled" and active:self._write(component,"WARNING","HEARTBEAT_RECOVERED","主线程心跳恢复")
            return True

    def check(self):
        with self.lock:
            for name,(t,active) in tuple(self._beats.items()):
                age=self.clock()-t
                if active and age>=self.HANG_TIMEOUT and self._states.get(name)!="stalled":
                    self._states[name]="stalled"
                    self._write(name,"ERROR","HEARTBEAT_STALLED",f"事件循环无响应 {age:.1f} 秒")
    def _monitor(self):
        while not self._stop.wait(self.INTERVAL):
            try:
                self.heartbeat("python.api",active=True)
                for comp,fn in list(self._probes):
                    try:
                        self.heartbeat(comp,active=bool(fn()))
                    except Exception:
                        pass
                self.check()
            except Exception:pass
    @staticmethod
    def _valid_day(day):
        from datetime import date
        if day is None or day=="":
            return datetime.now(timezone.utc).date().isoformat()
        if not isinstance(day,str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}",day):
            raise ValueError("日志日期无效")
        try:
            return __import__("datetime").date.fromisoformat(day).isoformat()
        except ValueError as exc:
            raise ValueError("日志日期无效") from exc

    def _day_file(self,day):
        day=self._valid_day(day)
        path=self.directory/(day+".jsonl")
        # No arbitrary path/file reads via diagnostics APIs.
        if path.is_symlink() or path.resolve().parent != self.directory.resolve():
            raise ValueError("日志文件路径不受信任")
        return path

    def days(self):
        with self.lock:
            result=[]
            for f in self.directory.glob("????-??-??*.jsonl"):
                try:
                    m=re.match(r"^(\d{4}-\d{2}-\d{2})(?:\.\d+)?$",f.stem)
                    if m and not f.is_symlink() and f.resolve().parent==self.directory.resolve():
                        result.append(self._valid_day(m.group(1)))
                except (ValueError,OSError):
                    pass
            return sorted(set(result),reverse=True)[:self.RETENTION_DAYS]

    @staticmethod
    def _owner_visible(item, owner_key, task_id):
        # Task rows without an owner key are process-internal and stay off the
        # session log view. Other components are unchanged.
        component=item.get("component")
        details=item.get("details") if isinstance(item.get("details"), dict) else {}
        if task_id and details.get("taskId")!=task_id:
            return False
        if component=="python.tasks" and owner_key and details.get("ownerKey")!=owner_key:
            return False
        if task_id and component!="python.tasks":
            return False
        return True

    def query(self, *, day=None, level="", component="", search="", page=1, size=50, owner_key="", task_id=""):
        # Query the one persisted evidence store; never open another log channel.
        day=self._valid_day(day)
        if level and level not in LEVELS:raise ValueError("日志级别不受支持")
        if component and component not in COMPONENTS:raise ValueError("日志模块不受支持")
        if not isinstance(search,str) or len(search)>120:raise ValueError("搜索内容不得超过120个字符")
        if not isinstance(page,int) or isinstance(page,bool) or not 1<=page<=2000:raise ValueError("页码无效")
        if not isinstance(size,int) or isinstance(size,bool) or size not in (25,50,100):raise ValueError("每页数量无效")
        if not isinstance(owner_key,str) or (owner_key and not re.fullmatch(r"[a-f0-9]{32}", owner_key)):
            raise ValueError("日志所有者无效")
        if not isinstance(task_id,str) or (task_id and not re.fullmatch(r"[a-f0-9]{32}", task_id)):
            raise ValueError("任务日志编号无效")
        from collections import deque
        count=0
        buffer=deque(maxlen=page*size)
        with self.lock:
            for path in self._day_files(day):
                with path.open("r",encoding="utf-8",errors="replace") as handle:
                    for line in handle:
                        try:
                            item=json.loads(line)
                        except (ValueError,TypeError):
                            continue
                        if not isinstance(item,dict):continue
                        if not self._owner_visible(item, owner_key, task_id):continue
                        if level and item.get("level")!=level:continue
                        if component and item.get("component")!=component:continue
                        if search and search.lower() not in json.dumps(item,ensure_ascii=False).lower():continue
                        count+=1
                        buffer.append(item)
        start=(page-1)*size
        latest=list(reversed(buffer))
        return {"date":day,"page":page,"pageSize":size,"total":count,
                "hasMore":count>page*size,
                "items":latest[start:start+size],
                "days":self.days()}

    def export_day(self,day,owner_key=""):
        # Only the selected existing, already-redacted daily evidence file.
        # A session export drops other owners' task rows; it does not open another file.
        if not isinstance(owner_key,str) or (owner_key and not re.fullmatch(r"[a-f0-9]{32}", owner_key)):
            raise ValueError("日志所有者无效")
        with self.lock:
            paths=self._day_files(day)
            if not paths:raise FileNotFoundError("所选日期没有日志")
            total_size=sum(p.stat().st_size for p in paths)
            if total_size>self.MAX_BYTES*16+65536:raise ValueError("日志文件超出导出上限")
            raw=b"".join(p.read_bytes() for p in paths)
        if not owner_key:
            return raw
        kept=[]
        for line in raw.splitlines():
            try:
                item=json.loads(line)
            except (ValueError,TypeError):
                continue
            if isinstance(item,dict) and self._owner_visible(item, owner_key, ""):
                kept.append(line)
        if not kept:
            return b""
        return b"\n".join(kept)+b"\n"

    def snapshot(self):
        with self.lock:
            return {"runId":self.run_id,"scopeLocked":self.sealed,"registered":sorted(self.allowed),
                    "storageReady":self.storage_ok,"logDirectory":str(self.directory),
                    "logFile":str(self._filename) if self._filename else None,
                    "rejected":self.rejected,
                    "incidents":self.incidents,"events":self.events,
                    "hangThresholdSeconds":self.HANG_TIMEOUT,
                    "heartbeats":{k:{"status":self._states.get(k),"ageSeconds":round(max(0,self.clock()-v[0]),2)}
                                  for k,v in self._beats.items()},
                    "recent":list(self._recent)[-15:]}
    def close(self):
        with self.lock:
            if self.closed:return
            self._write("diagnostics.core","INFO","SHUTDOWN","诊断中心退出")
            self.closed=True
            self._stop.set()
            if self._file:self._file.close()
        if self._watcher and self._watcher is not threading.current_thread():
            self._watcher.join(timeout=2)
        with self._active_lock:
            if DiagnosticCenter._active_production is self:
                DiagnosticCenter._active_production=None

class CentralHandler(logging.Handler):
    def __init__(self,sink):
        super().__init__(logging.INFO)
        self.sink=sink
    def emit(self,record):
        try:
            component="python.gdal" if "gdal" in record.name else ("python.tasks" if "task" in record.name else "python.api")
            self.sink.event(component,record.levelname if record.levelname in LEVELS else "INFO",
                            "PYTHON_LOG",record.getMessage(),{"logger":record.name})
        except Exception:pass

_SINGLETON=None
_LOCK=threading.Lock()
def install():
    global _SINGLETON
    with _LOCK:
        if _SINGLETON is not None:return _SINGLETON
        service=DiagnosticCenter()
        _SINGLETON=service
        root=logging.getLogger()
        root.addHandler(CentralHandler(service))
        if root.level>logging.INFO:root.setLevel(logging.INFO)
        def except_hook(t,v,tb):
            service.event("python.api","CRITICAL","UNHANDLED_EXCEPTION",f"{t.__name__}: {v}")
            sys.__excepthook__(t,v,tb)
        def thread_hook(args):
            service.event("python.api","CRITICAL","THREAD_EXCEPTION",f"{args.exc_type.__name__}: {args.exc_value}",
                          {"thread":args.thread.name if args.thread else "unknown"})
            threading.__excepthook__(args)
        sys.excepthook=except_hook
        threading.excepthook=thread_hook
        atexit.register(service.close)
        return service

