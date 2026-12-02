"""Private, project-owned QGIS command process. The edit owner serializes requests."""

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
from gdal_bridge import ascii_safe_data_dir


ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "runtime" / "qgis-edit-index-scan"


def _ascii_safe_config_dir(target: Path) -> str:
    raw = str(target)
    if raw.isascii() or os.name != "nt":
        return raw
    import hashlib, tempfile
    for env_key in ("LOCALAPPDATA", "TEMP", "TMP"):
        val = os.environ.get(env_key)
        if val and val.isascii():
            base = Path(val)
            break
    else:
        base = Path(tempfile.gettempdir())
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
    safe = base / "zerogis-qgis-config" / digest
    safe.mkdir(parents=True, exist_ok=True)
    return str(safe)


class QgisEditWorker:
    def __init__(self):
        self.process = None
        self.replies = None
        self.lock = threading.Lock()
        self.engine = None

    def close(self):
        process, self.process = self.process, None
        self.replies = self.engine = None
        if process is None:
            return
        try:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=2)
        finally:
            for stream in (process.stdin, process.stdout):
                stream.close()

    def _start(self):
        qgis = RUNTIME / "apps" / "qgis-ltr"
        qt = RUNTIME / "apps" / "Qt5"
        runner = RUNTIME / "zerogis_qgis_field_workbench.exe"
        index_driver = RUNTIME / "ogr-plugins" / "ogr_zerogis_openfilegdb.dll"
        windows = Path(os.environ["SystemRoot"])
        directories = (qgis / "bin", qt / "bin", RUNTIME / "bin", windows / "System32", windows)
        env = {
            "SystemRoot": str(windows),
            "WINDIR": str(windows),
            "TEMP": os.environ.get("TEMP", str(windows / "Temp")),
            "TMP": os.environ.get("TMP", str(windows / "Temp")),
            "PATH": os.pathsep.join(map(str, directories)),
            "QGIS_PREFIX_PATH": str(qgis),
            "QGIS_PROVIDER_FILE": "^$",
            "QT_QPA_PLATFORM": "offscreen",
            "QT_PLUGIN_PATH": str(qt / "plugins"),
            "QGIS_CUSTOM_CONFIG_PATH": _ascii_safe_config_dir(ROOT / "cache" / "qgis-edit"),
            "PROJ_DATA": ascii_safe_data_dir(RUNTIME / "share" / "proj", "qgis-proj"),
            "PROJ_LIB": ascii_safe_data_dir(RUNTIME / "share" / "proj", "qgis-proj"),
            "PROJ_NETWORK": "OFF",
            "GDAL_DATA": ascii_safe_data_dir(RUNTIME / "apps" / "gdal" / "share" / "gdal", "qgis-gdal"),
            "GDAL_DRIVER_PATH": "disable",
        }
        if index_driver.is_file():
            env["GW_QGIS_FILEGDB_INDEX_PLUGIN"] = str(index_driver)
        self.process = subprocess.Popen(
            [str(runner)], cwd=RUNTIME, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, encoding="utf-8", bufsize=1,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        self.replies = Queue()
        threading.Thread(target=self._read, args=(self.process.stdout, self.replies), daemon=True).start()

    @staticmethod
    def _read(stdout, replies):
        try:
            for line in stdout:
                replies.put(line)
        except (OSError, ValueError):
            pass
        finally:
            replies.put(None)

    def call(self, operation, *, cancel=None, **data):
        with self.lock:
            if cancel is not None and cancel.is_set():
                raise SourceError("EDIT_CANCELLED", "编辑任务已取消")
            try:
                if self.process is None or self.process.poll() is not None:
                    self.close()
                    self._start()
                if operation == "health" and self.engine is not None:
                    return self.engine
                request = {"version": 1, "id": uuid.uuid4().hex, "operation": operation, **data}
                self.process.stdin.write(json.dumps(request, ensure_ascii=False, allow_nan=False) + "\n")
                self.process.stdin.flush()
                deadline = time.monotonic() + (900 if operation in {"file_commit", "file_gpkg_commit"} else 45)
                while True:
                    try:
                        raw = self.replies.get(timeout=0.2)
                        break
                    except Empty:
                        if cancel is not None and cancel.is_set():
                            self.close()
                            raise SourceError("EDIT_CANCELLED", "QGIS 编辑已取消，当前命令未提交")
                        if time.monotonic() >= deadline:
                            raise TimeoutError("QGIS")
                if raw is None:
                    raise OSError("QGIS")
                reply = json.loads(raw)
                if reply.get("version") != 1 or reply.get("id") != request["id"]:
                    raise ValueError("QGIS protocol")
                if not reply.get("ok"):
                    message = ("QGIS C++ 未能完成暂存写入，原来源未修改"
                               if operation.startswith("file_") else
                               "QGIS C++ 未能应用编辑，当前命令已撤回")
                    raise SourceError(reply.get("code", "QGIS_EDIT_FAILED"), message)
                if operation == "health":
                    self.engine = reply["result"]
                    if self.engine.get("engine") != "QGIS C++" or not self.engine.get("ogr"):
                        raise ValueError("QGIS health")
                return reply["result"]
            except SourceError:
                raise
            except (OSError, ValueError, KeyError):
                self.close()
                raise SourceError("QGIS_EDIT_UNAVAILABLE", "项目的 QGIS C++ 编辑运行时未响应，当前命令未提交") from None


QGIS_EDITOR = QgisEditWorker()
atexit.register(QGIS_EDITOR.close)
