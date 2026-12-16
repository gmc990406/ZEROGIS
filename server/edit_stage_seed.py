"""Prepare private FileGDB table copies without entering the edit owner."""

from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass, replace
import json
import msvcrt
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import threading
import time

from gdal_runtime import GDAL_WORK, GdalBusy, GdalCancelled
import gis_core_client as core


@dataclass(frozen=True)
class _Preparation:
    source: str
    layer: str
    offered: float
    primary_only: bool = False


class StageSeeds:
    MAX_PENDING = 12
    MAX_READY_BYTES = 1024 ** 3

    def __init__(self, folder, submit, *, parallel=False):
        self.folder = Path(folder)
        self.submit = submit
        self.parallel = parallel
        self.lock = threading.Lock()
        self.folder_lock = threading.Lock()
        self.pending = OrderedDict()
        self.active = {}
        self.ready = OrderedDict()
        self.outcomes = OrderedDict()
        self.run_folder = None
        self.run_lock = None

    @staticmethod
    def _key(session):
        return (session["owner"], os.path.normcase(session["path"]), session["layer"].casefold())

    def offer(self, session):
        key = self._key(session)
        with self.lock:
            if key in self.ready or (key in self.active and not self.active[key][0].is_set()):
                return True
            if key not in self.pending:
                if len(self.pending) >= self.MAX_PENDING:
                    self._remember(key, "queue_full")
                    return False
                self.outcomes.pop(key, None)
                self.pending[key] = _Preparation(session["path"], session["layer"], time.perf_counter())
            self._schedule()
            return key in self.active or key in self.pending

    def _remember(self, key, outcome):
        self.outcomes[key] = outcome
        self.outcomes.move_to_end(key)
        while len(self.outcomes) > self.MAX_PENDING * 4:
            self.outcomes.popitem(last=False)

    def _schedule(self):
        for extra in ((False, True) if self.parallel else (False,)):
            if any(active_extra == extra for _, active_extra in self.active.values()):
                continue
            key = next((key for key, work in self.pending.items()
                        if key not in self.active and not (extra and work.primary_only)), None)
            if key is None:
                continue
            work = self.pending.pop(key)
            cancel = threading.Event()
            self.active[key] = (cancel, extra)
            args = (key, work, cancel, extra)
            try:
                if extra:
                    # Keep the task center available to run save while both copies are active.
                    threading.Thread(target=self._prepare, args=args, name="filegdb-stage-copy",
                                     daemon=True).start()
                else:
                    self.submit(self._prepare, *args)
            except RuntimeError:
                self.active.pop(key)
                if extra:
                    self.pending[key] = replace(work, primary_only=True)
                    self.pending.move_to_end(key, last=False)
                else:
                    self._remember(key, "scheduler_closed")
                    for waiting in self.pending:
                        self._remember(waiting, "scheduler_closed")
                    self.pending.clear()
                    return

    @staticmethod
    def _event(level, code, message, details=None):
        from diagnostics import install

        install().event("python.tasks", level, code, message, details)

    @staticmethod
    def _cleanup(folder):
        if folder is not None:
            try:
                folder.cleanup()
            except OSError:
                StageSeeds._event("WARNING", "EDIT_STAGE_CLEANUP_FAILED", "FileGDB 后台暂存文件清理失败")

    @staticmethod
    def _is_link(path):
        return path.is_symlink() or path.is_junction()

    def _working_folder(self):
        if self.run_folder is not None:
            return self.run_folder
        self.folder.mkdir(parents=True, exist_ok=True)
        if self._is_link(self.folder):
            raise OSError("Invalid working directory")
        folder = TemporaryDirectory(prefix="run-", dir=self.folder, ignore_cleanup_errors=True)
        path = Path(folder.name)
        lock = (path / ".owner").open("x+b", buffering=0)
        try:
            lock.write(b"1")
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            lock.close()
            self._cleanup(folder)
            raise
        self.run_folder, self.run_lock = folder, lock
        # WPF can terminate its backend on exit. The OS releases the lock,
        # allowing a subsequent instance to remove only known seed files.
        for old in self.folder.glob("run-*"):
            if old != path and not self._is_link(old):
                self._reap(old)
        return folder

    def _reap(self, path):
        sentinel = path / ".owner"
        if self._is_link(sentinel):
            return
        try:
            with sentinel.open("r+b", buffering=0) as lock:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                for copy in path.glob("prepare-*"):
                    if not self._is_link(copy):
                        (copy / "table.seed").unlink(missing_ok=True)
                        copy.rmdir()
            sentinel.unlink(missing_ok=True)
            path.rmdir()
        except OSError:
            # Another live instance can still own this directory.
            pass

    def _prepare(self, key, work, cancel, extra):
        folder = None
        seed = None
        outcome = "unavailable"
        started = time.perf_counter()
        acquired = None
        try:
            with GDAL_WORK.job("background", key[0], wait=0 if extra else 3, cancel=cancel,
                               yield_to_interactive=extra) as signal:
                acquired = time.perf_counter()
                with self.folder_lock:
                    run_folder = self._working_folder().name
                folder = TemporaryDirectory(prefix="prepare-", dir=run_folder)
                target = Path(folder.name) / "table.seed"
                seed = self._copy(work.source, work.layer, target, signal)
        except GdalBusy:
            outcome = "gdal_busy"
        except GdalCancelled:
            outcome = "cancelled"
        except (OSError, ValueError, subprocess.SubprocessError):
            outcome = "failed"
            self._event("WARNING", "EDIT_STAGE_PREPARE_FAILED", "FileGDB 后台暂存失败，保存时按原流程处理")
        finally:
            evicted = []
            prepared_bytes = 0
            deferred = False
            with self.lock:
                if seed and not cancel.is_set():
                    self.ready[key] = (folder, seed)
                    folder = None
                    prepared_bytes = seed["bytes"]
                    ready_bytes = sum(item["bytes"] for _, item in self.ready.values())
                    while ready_bytes > self.MAX_READY_BYTES:
                        evicted_key, (old, item) = self.ready.popitem(last=False)
                        ready_bytes -= item["bytes"]
                        self._remember(evicted_key, "evicted")
                        evicted.append(old)
                elif not cancel.is_set() and key not in self.pending:
                    self._remember(key, outcome)
                    if extra and outcome in ("gdal_busy", "cancelled") and len(self.pending) < self.MAX_PENDING:
                        self.pending[key] = replace(work, primary_only=True)
                        self.pending.move_to_end(key, last=False)
                        deferred = True
            try:
                if prepared_bytes:
                    finished = time.perf_counter()
                    self._event("INFO", "EDIT_STAGE_PREPARED", "FileGDB 已准备表副本",
                                {"layer": work.layer, "lane": 2 if extra else 1, "bytes": prepared_bytes,
                                 "ms": round((finished - started) * 1000, 2),
                                 "queueMs": round((started - work.offered) * 1000, 2),
                                 "leaseMs": round((acquired - started) * 1000, 2)})
                if deferred:
                    self._event("INFO", "EDIT_STAGE_PREPARE_DEFERRED", "FileGDB 副本准备转入主路",
                                {"layer": work.layer, "reason": outcome})
                self._cleanup(folder)
                for old in evicted:
                    self._cleanup(old)
            finally:
                with self.lock:
                    self.active.pop(key)
                    self._schedule()

    @staticmethod
    def _copy(source, layer, target, cancel):
        message = json.dumps({
            "cmd": "editcore_prepare_table", "schemaVersion": 3,
            "path": source, "layer": layer, "copy": str(target),
        }, ensure_ascii=False) + "\n"
        # A one-shot worker avoids the stateful edit owner's serial lock.
        with subprocess.Popen([str(core.EDIT_CORE_EXE)], cwd=core.ROOT, env=core.env(),
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW) as worker:
            try:
                deadline = time.monotonic() + 180
                while not cancel.is_set():
                    try:
                        output, _ = worker.communicate(message, timeout=.2)
                        break
                    except subprocess.TimeoutExpired:
                        message = None
                        if time.monotonic() >= deadline:
                            raise
                else:
                    return None
            finally:
                if worker.poll() is None:
                    worker.kill()
                    worker.wait()
            response = json.loads(output)
            if worker.returncode or not response.get("ok"):
                raise ValueError("Failed FileGDB preparation")
            seed = response.get("seed")
            if seed and (seed.get("copy") != str(target) or type(seed.get("bytes")) is not int
                         or not 0 < seed["bytes"] <= StageSeeds.MAX_READY_BYTES):
                raise ValueError("Invalid FileGDB preparation")
            return seed

    def _remove(self, keys):
        results = {}
        with self.lock:
            for key in keys:
                reason = self.outcomes.pop(key, "not_requested")
                if self.pending.pop(key, None) is not None:
                    reason = "queued"
                if key in self.active:
                    self.active[key][0].set()
                    reason = "running"
                item = self.ready.pop(key, None)
                results[key] = ("ready" if item else reason, item)
        return results

    def discard_owner(self, owner):
        with self.lock:
            keys = set(self.pending) | set(self.ready) | set(self.outcomes)
            keys.update(self.active)
        for _, item in self._remove(key for key in keys if key[0] == owner).values():
            if item is not None:
                self._cleanup(item[0])

    def discard_all(self):
        with self.lock:
            keys = set(self.pending) | set(self.ready) | set(self.outcomes)
            keys.update(self.active)
            run_lock = self.run_lock
            run_folder = self.run_folder
            self.run_lock = None
            self.run_folder = None
        for _, item in self._remove(keys).values():
            if item is not None:
                self._cleanup(item[0])
        if run_lock is not None:
            try:
                run_lock.close()
            except OSError:
                pass
        self._cleanup(run_folder)

    @contextmanager
    def take(self, sessions, *, report=False):
        layers = {self._key(session): session["layer"] for session in sessions}
        results = self._remove(layers)
        selected = [item for _, item in results.values() if item is not None]
        try:
            if report:
                for key, (reason, item) in results.items():
                    self._event("INFO", "EDIT_STAGE_PREPARED_INPUT", "保存取得后台 FileGDB 副本的状态",
                                {"layer": layers[key], "reason": reason, "bytes": item[1]["bytes"] if item else 0})
            yield [seed for _, seed in selected]
        finally:
            for folder, _ in selected:
                self._cleanup(folder)
