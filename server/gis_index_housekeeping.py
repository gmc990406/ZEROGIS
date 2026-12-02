"""ZEROGIS native GIS index cache housekeeping.

The product's persisted cache survives startup and elapsed time. Scheduled
cleanup still applies to explicitly scoped temporary roots. The manual
purge command keeps the current path and running-process guards.

Deletion is a filesystem unlink (bypasses the Recycle Bin), not secure
cryptographic erasure on flash media.
"""
from __future__ import annotations
import argparse
import contextlib
import csv
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import threading
import time

LOGGER = logging.getLogger("zerogis.index_housekeeping")
INTERVAL_SECONDS = 3 * 24 * 60 * 60
POLL_SECONDS = 30 * 60
CACHE_FOLDER = "geoworkspace-gis-v2"
STATE_FILE = "geoworkspace-gis-v2-cleanup.json"
LOCK_FILE = ".geoworkspace-gis-v2-cleanup.lock"
INDEX_FILE = re.compile(r"^[0-9a-f]{1,16}\.(?:gwi(?:\.seg\.\d{6}|\.delta)?|gws)(?:\.tmp)?$", re.I)
_ROOT = Path(__file__).resolve().parents[1]
_STOP = threading.Event()
_THREAD = None
_LOCAL = threading.RLock()

class CleanupUnsafe(RuntimeError):
    pass

def data_root(config_root: Path | None = None) -> Path:
    root = Path(config_root) if config_root is not None else _ROOT
    if not root.is_absolute():
        raise CleanupUnsafe("Index cleanup root must be an absolute project path")
    return root

def _not_reparse(path: Path) -> None:
    if path.is_symlink():
        raise CleanupUnsafe("Symbolic link in index path: " + str(path))
    if os.name == "nt" and path.exists():
        st = path.stat(follow_symlinks=False)
        if getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
            raise CleanupUnsafe("Reparse point/junction in index path: " + str(path))

def locations(root: Path) -> tuple[Path, Path, Path]:
    root = data_root(root)
    base = root / "cache"
    target = base / CACHE_FOLDER
    # Never resolve-and-delete an unrelated reparse destination.
    for p in (root, base, target):
        _not_reparse(p)
    if target.parent != base or base.parent != root or target.name != CACHE_FOLDER:
        raise CleanupUnsafe("Index cache whitelist mismatch")
    if root.exists() and not root.is_dir():
        raise CleanupUnsafe("ZERO-Data root is not a directory")
    if base.exists() and not base.is_dir():
        raise CleanupUnsafe("ZERO-Data cache root is not a directory")
    if target.exists() and not target.is_dir():
        raise CleanupUnsafe("Index cache path is not a directory")
    return target, base / STATE_FILE, base / LOCK_FILE

def index_inventory(target: Path) -> tuple[int, int]:
    if not target.exists():
        return (0, 0)
    count, size = 0, 0
    for entry in target.iterdir():
        _not_reparse(entry)
        if not entry.is_file() or not INDEX_FILE.fullmatch(entry.name):
            # Fail closed rather than deleting a newly added non-index file,
            # nested folder, GDB or another service's state.
            raise CleanupUnsafe("Unexpected non-index entry; refusing whole-folder wipe: " + entry.name)
        count += 1
        size += entry.stat().st_size
    return count, size

@contextlib.contextmanager
def _process_lock(lock_file: Path):
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    with lock_file.open("a+b") as handle:
        if handle.seek(0, 2) == 0:
            handle.write(b"\0")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as ex:
                raise CleanupUnsafe("Another cleanup process owns index lock") from ex
            try:
                yield
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as ex:
                raise CleanupUnsafe("Another cleanup process owns index lock") from ex
            try:
                yield
            finally:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

def _state_read(state_file: Path) -> dict | None:
    if not state_file.exists():
        return None
    _not_reparse(state_file)
    data = json.loads(state_file.read_text(encoding="utf-8"))
    last = data.get("last_success_unix")
    if not isinstance(last, (int, float)) or isinstance(last, bool) or last <= 0:
        raise CleanupUnsafe("Invalid previous index cleanup stamp")
    return data

def _state_write(state_file: Path, old: dict | None, count: int, size: int,
                 now: float, cause: str) -> dict:
    result = {
        "schema": 1,
        "folder": CACHE_FOLDER,
        "interval_seconds": INTERVAL_SECONDS,
        "last_success_unix": now,
        "last_success_utc": datetime.fromtimestamp(now, tz=timezone.utc).isoformat(timespec="seconds"),
        "purge_count": int((old or {}).get("purge_count", 0)) + 1,
        "last_removed_files": count,
        "last_removed_bytes": size,
        "last_reason": cause,
    }
    temp = state_file.with_name(state_file.name + ".tmp")
    try:
        with temp.open("x", encoding="utf-8") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, state_file)
    finally:
        if temp.exists():
            temp.unlink()
    return result

def _process_exists(name: str) -> bool:
    if os.name != "nt":
        return False
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        run = subprocess.run(
            ["tasklist.exe", "/FI", "IMAGENAME eq " + name, "/FO", "CSV", "/NH"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", timeout=12,
            creationflags=flags, check=False)
    except (OSError, subprocess.TimeoutExpired) as ex:
        raise CleanupUnsafe("Unable to verify active GIS processes") from ex
    if run.returncode:
        raise CleanupUnsafe("Windows tasklist failed; cleanup deferred")
    return any(
        row and row[0].casefold() == name.casefold()
        for row in csv.reader(run.stdout.splitlines()) if row)

@contextlib.contextmanager
def _inprocess_idle(tasks, core):
    # During app-driven cleanup, serialize with new task submission and native
    # GIS operations. Refuse cleanup while any index task is queued or running.
    held = []
    task_lock = tasks.lock
    task_lock.acquire()
    cache_lock_acquired = False
    try:
        busy = [
            j for j in tasks.jobs.values()
            if j.get("kind") == "gis_index" and j.get("status") not in
               {"completed", "failed", "cancelled"}
        ]
        if busy:
            raise CleanupUnsafe("Native GIS index job active; cleanup deferred")
        workers = [*core.WORKERS, *core.CONTROL_WORKERS, *core.INDEX_WORKERS]
        for worker in workers:
            if not worker.lock.acquire(blocking=False):
                raise CleanupUnsafe("Native GIS worker busy; cleanup deferred")
            held.append(worker)
        if not core.CACHE_LOCK.acquire(blocking=False):
            raise CleanupUnsafe("MVT cache currently busy; cleanup deferred")
        cache_lock_acquired = True
        if core.TILE_INFLIGHT:
            raise CleanupUnsafe("MVT tile computation still in flight; cleanup deferred")
        # Drop all in-process C++ indices before deleting on-disk sidecars.
        for worker in workers:
            worker.kill()
        core.TILE_CACHE.clear()
        core.CACHE_BYTES = 0
        yield
    finally:
        if cache_lock_acquired:
            core.CACHE_LOCK.release()
        for worker in reversed(held):
            worker.lock.release()
        task_lock.release()

def purge(root: Path | None = None, *, force: bool = False,
          tasks=None, core=None, cause: str = "periodic",
          safe_external: bool = False, clock=None) -> dict:
    """Purge only this named index folder. No recycle-bin move or index copy.

    'force' only bypasses the age check. All path/process/in-flight guards stay.
    """
    now = float(time.time() if clock is None else clock)
    root = data_root(root)
    if not force and root.resolve() == _ROOT:
        # A product-wide timer cannot establish that a layer changed.
        return {"state": "preserved_product_cache", "count": 0, "bytes": 0}
    with _LOCAL:
        target, state_file, lock_file = locations(root)
        if not root.exists():
            raise CleanupUnsafe("ZERO-Data root does not exist")
        with _process_lock(lock_file):
            # Revalidate after lock: avoid replacing a folder with a junction.
            target, state_file, _ = locations(root)
            state = _state_read(state_file)
            if not force and state is None:
                # Start cadence without deleting immediately on first ever start.
                state = _state_write(state_file, None, 0, 0, now, "initialized")
                return {"state": "initialized", "count": 0, "bytes": 0, "next_unix": now+INTERVAL_SECONDS}
            if not force and now < state["last_success_unix"] + INTERVAL_SECONDS:
                return {"state": "not_due", "count": 0, "bytes": 0,
                        "next_unix": state["last_success_unix"]+INTERVAL_SECONDS}
            if safe_external and (_process_exists("GeoWorkspaceStudio.exe") or
                                  _process_exists("geoworkspace_gis_core.exe")):
                return {"state": "deferred_running_app", "count": 0, "bytes": 0}
            guard = _inprocess_idle(tasks, core) if tasks is not None and core is not None else contextlib.nullcontext()
            with guard:
                target, state_file, _ = locations(root)
                count, size = index_inventory(target)
                if target.exists():
                    shutil.rmtree(target)
                if target.exists():
                    raise CleanupUnsafe("Cache directory still exists after attempted deletion")
                updated = _state_write(state_file, state, count, size, now, cause)
                LOGGER.info("Index folder purged; files=%d bytes=%d reason=%s", count, size, cause)
                return {"state": "purged", "count": count, "bytes": size,
                        "next_unix": now+INTERVAL_SECONDS,
                        "last_success_utc": updated["last_success_utc"]}

def status(root: Path | None = None, *, clock=None) -> dict:
    now = float(time.time() if clock is None else clock)
    target, state_file, _ = locations(data_root(root))
    state = _state_read(state_file)
    count, size = index_inventory(target)
    return {"state": "ok", "folder_exists": target.exists(),
            "files": count, "bytes": size,
            "last_purge_utc": (state or {}).get("last_success_utc"),
            "next_due_unix": ((state or {}).get("last_success_unix") or now)+INTERVAL_SECONDS}

def _loop(tasks, core):
    while not _STOP.wait(POLL_SECONDS):
        try:
            purge(tasks=tasks, core=core, cause="periodic")
        except (OSError, CleanupUnsafe, ValueError, json.JSONDecodeError) as ex:
            LOGGER.warning("GIS index cleanup deferred: %s", ex)

def start(tasks, core):
    """Called from release server run(), before accepting normal GIS requests."""
    global _THREAD
    try:
        result = purge(tasks=tasks, core=core, cause="startup")
        LOGGER.info("GIS index cleanup startup: %s", result["state"])
    except (OSError, CleanupUnsafe, ValueError, json.JSONDecodeError) as ex:
        LOGGER.warning("GIS index cleanup startup deferred: %s", ex)
    if _THREAD is None or not _THREAD.is_alive():
        _STOP.clear()
        _THREAD = threading.Thread(target=_loop, args=(tasks, core),
                                   name="gis-index-cleanup", daemon=True)
        _THREAD.start()

def main(argv=None):
    ap = argparse.ArgumentParser()
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument("--status", action="store_true")
    group.add_argument("--purge-now", action="store_true")
    group.add_argument("--scheduled", action="store_true")
    args = ap.parse_args(argv)
    try:
        if args.status:
            result = status()
        elif args.scheduled:
            result = purge(safe_external=True, cause="windows-scheduled")
        else:
            # Explicit manual purge still refuses to collide with a native worker.
            if _process_exists("geoworkspace_gis_core.exe"):
                raise CleanupUnsafe("C++ GIS Core is active; stop indexing first")
            result = purge(force=True, cause="user-request")
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return 0
    except (CleanupUnsafe, OSError, ValueError, json.JSONDecodeError) as ex:
        print(json.dumps({"state":"deferred", "error":str(ex)},ensure_ascii=False),flush=True)
        return 2

if __name__ == "__main__":
    sys.exit(main())
