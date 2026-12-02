"""B08 task diagnostics, owner isolation and GDAL background slot release.

Real GPKG/SHP reads stay inside the isolated workspace. The original GDB is
not opened here. Background slots are the GDAL coordinator quota, not the
task-center worker count.
"""
from __future__ import annotations

import hashlib
import http.cookiejar
import importlib.util
import json
import os
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b08_diag", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

import gdal_bridge
import gdal_runtime
from gdal_runtime import GdalCoordinator, GdalCancelled

WS = ROOT / "workspace"
GPKG = WS / "多图层测试库.gpkg"
SHP = WS / "本地测试宗地.shp"
SAFE_CODES = {
    "TASK_QUEUED", "TASK_STARTED", "TASK_PROGRESS", "TASK_COMPLETED",
    "TASK_FAILED", "TASK_CANCELLED", "TASK_RETRY",
}
DETAIL_KEYS = {"taskId", "kind", "status", "ownerKey", "progress", "code", "retryOf"}


def owner_key(owner):
    return hashlib.sha256(owner.encode("utf-8")).hexdigest()[:32]


class TestBackgroundSlots(unittest.TestCase):
    def test_quota_is_independent_of_task_workers_and_spares_viewport(self):
        self.assertEqual(mod.TASKS.executor._max_workers, 2)
        pool = GdalCoordinator(total=5, viewport_limit=2)
        self.assertEqual(pool.background_limit, 3)
        self.assertNotEqual(pool.background_limit, mod.TASKS.executor._max_workers)
        gate = threading.Event()
        acquired = [threading.Event() for _ in range(3)]
        failures = []

        def hold(index):
            try:
                with pool.job("background", "owner", epoch="bgslot" + str(index) + "xxxx", wait=2):
                    acquired[index].set()
                    gate.wait(3)
            except Exception as exc:
                failures.append(exc)

        threads = [threading.Thread(target=hold, args=(i,)) for i in range(3)]
        for thread in threads:
            thread.start()
        try:
            self.assertTrue(all(event.wait(2) for event in acquired), failures)
            self.assertEqual(pool.snapshot()["activeBackground"], 3)
            started = time.monotonic()
            with pool.job("viewport", "owner", epoch="viewport_keep", wait=1):
                self.assertLess(time.monotonic() - started, 0.6)
                self.assertEqual(pool.snapshot()["activeViewport"], 1)
                self.assertEqual(pool.snapshot()["active"], 4)
            waiting = []

            def blocked():
                try:
                    with pool.job("background", "owner", epoch="bgslotblocked", wait=0.4):
                        waiting.append("entered")
                except Exception as exc:
                    waiting.append(type(exc).__name__)

            extra = threading.Thread(target=blocked)
            extra.start()
            extra.join(1.5)
            self.assertEqual(waiting, ["GdalBusy"])
            self.assertFalse(failures)
        finally:
            gate.set()
            for thread in threads:
                thread.join(3)
        self.assertEqual(pool.snapshot()["active"], 0)
        self.assertEqual(pool.snapshot()["activeBackground"], 0)
        self.assertEqual(pool.snapshot()["waitingBackground"], 0)

    def test_cancel_and_exception_release_background_slot(self):
        pool = GdalCoordinator(total=4, viewport_limit=2)
        gate = threading.Event()
        started = [threading.Event(), threading.Event()]
        outcome = []

        def occupy(index):
            try:
                with pool.job("background", "owner", epoch="holdbg0" + str(index), wait=2):
                    started[index].set()
                    gate.wait(3)
            except Exception as exc:
                outcome.append(exc)

        holders = [threading.Thread(target=occupy, args=(i,)) for i in range(2)]
        for thread in holders:
            thread.start()
        self.assertTrue(all(event.wait(2) for event in started))
        queued = []

        def waiter():
            try:
                with pool.job("background", "owner", epoch="waitbg0001", wait=2):
                    queued.append("entered")
            except GdalCancelled:
                queued.append("cancelled")
            except Exception as exc:
                queued.append(type(exc).__name__)

        pending = threading.Thread(target=waiter)
        pending.start()
        for _ in range(30):
            if pool.snapshot()["waitingBackground"]:
                break
            time.sleep(0.02)
        self.assertEqual(pool.snapshot()["waitingBackground"], 1)
        self.assertEqual(pool.cancel("owner", "waitbg0001"), 1)
        pending.join(1.5)
        self.assertEqual(queued, ["cancelled"])
        self.assertEqual(pool.snapshot()["activeBackground"], 2)
        gate.set()
        for thread in holders:
            thread.join(3)
        self.assertEqual(pool.snapshot()["active"], 0)
        self.assertEqual(pool.snapshot()["activeBackground"], 0)
        self.assertEqual(pool.snapshot()["waitingBackground"], 0)
        self.assertFalse(outcome)
        with self.assertRaises(RuntimeError):
            with pool.job("background", "other", epoch="boombg0001", wait=1):
                raise RuntimeError("boom")
        self.assertEqual(pool.snapshot()["active"], 0)
        self.assertEqual(pool.snapshot()["activeBackground"], 0)
        self.assertEqual(pool.snapshot()["waitingBackground"], 0)

    def test_real_subprocess_cancel_releases_background_slot(self):
        pool = GdalCoordinator(total=4, viewport_limit=2)
        result = []
        entered = threading.Event()

        def job():
            try:
                with pool.job("background", "owner", epoch="bgslowproc1", wait=2):
                    entered.set()
                    with patch.object(gdal_bridge, "GDAL_BIN", Path(sys.executable).parent), \
                         patch.object(gdal_bridge, "available", return_value=True), \
                         patch.object(gdal_bridge, "environment", return_value=os.environ.copy()):
                        gdal_bridge.run(Path(sys.executable).name, "-c", "import time;time.sleep(8)", timeout=12)
            except (GdalCancelled, gdal_bridge.GdalAborted):
                result.append("cancelled")

        thread = threading.Thread(target=job)
        thread.start()
        try:
            self.assertTrue(entered.wait(2))
            time.sleep(0.25)
            started = time.monotonic()
            pool.cancel("owner", "bgslowproc1")
            thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertLess(time.monotonic() - started, 2.5)
            self.assertEqual(result, ["cancelled"])
            self.assertEqual(pool.snapshot()["activeBackground"], 0)
            self.assertEqual(pool.snapshot()["active"], 0)
        finally:
            pool.cancel("owner", "bgslowproc1")
            thread.join(4)


class TestTaskDiagnostics(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = mod.ThreadingHTTPServer(("127.0.0.1", 0), mod.App)
        mod.PORT = cls.server.server_address[1]
        cls.root = "http://127.0.0.1:" + str(mod.PORT)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def client(self):
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        opener.jar = jar
        return opener

    def request(self, client, path, method="GET", payload=None, headers=None, timeout=60):
        data = json.dumps(payload).encode() if payload is not None else None
        sent = {"Accept": "application/json", **(headers or {})}
        if data is not None:
            sent["Content-Type"] = "application/json"
        req = urllib.request.Request(self.root + path, method=method, data=data, headers=sent)
        try:
            with client.open(req, timeout=timeout) as res:
                body = res.read()
                if res.headers.get_content_type() == "application/json":
                    return res.status, json.loads(body)
                return res.status, body
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                parsed = raw
            return exc.code, parsed

    def auth(self):
        client = self.client()
        code, body = self.request(client, "/api/login", "POST",
                                  {"username": "admin", "password": "123456"})
        self.assertEqual(code, 200, body)
        return client, body["csrf"]

    def session_owner(self, client):
        for cookie in client.jar:
            if cookie.name == "GIS_SESSION":
                return cookie.value
        self.fail("missing session")

    def wait_task(self, client, jid, timeout=60):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            code, body = self.request(client, "/api/tasks/" + jid)
            self.assertEqual(code, 200, body)
            last = body["task"]
            if last["status"] in ("completed", "failed", "cancelled"):
                return last
            time.sleep(0.05)
        self.fail("task did not finish: " + json.dumps(last, ensure_ascii=False))

    def task_logs(self, client, jid):
        return self.request(client, "/api/diagnostics/logs?component=python.tasks&task=" + jid + "&size=50&page=1")

    def assert_safe(self, items, owner):
        blob = json.dumps(items, ensure_ascii=False)
        self.assertNotIn(str(GPKG), blob)
        self.assertNotIn(str(SHP), blob)
        self.assertNotIn("123456", blob)
        self.assertNotIn("password", blob.casefold())
        self.assertNotIn(":\\", blob)
        self.assertNotIn(owner, blob)
        for item in items:
            self.assertIn(item["code"], SAFE_CODES)
            details = item.get("details") or {}
            self.assertTrue(set(details).issubset(DETAIL_KEYS))
            self.assertEqual(details.get("ownerKey"), owner_key(owner))
            self.assertNotIn("fields", details)
            self.assertNotIn("properties", details)

    def test_real_gpkg_and_shp_are_searchable_and_isolated(self):
        if not GPKG.is_file() or not SHP.is_file():
            self.skipTest("隔离 workspace 缺少 GPKG 或 SHP 小样本")
        owner_client, token = self.auth()
        other_client, _other_token = self.auth()
        owner = self.session_owner(owner_client)
        kinds = []
        real = gdal_runtime.GDAL_WORK.job

        @contextmanager
        def spy(kind, owner_name, **kwargs):
            kinds.append(kind)
            with real(kind, owner_name, **kwargs) as signal:
                yield signal

        with patch.object(gdal_runtime.GDAL_WORK, "job", spy):
            code, body = self.request(owner_client, "/api/tasks", "POST",
                                      {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "Parcels"}},
                                      {"X-CSRF-Token": token})
            self.assertEqual(code, 202, body)
            gpkg_task = self.wait_task(owner_client, body["task"]["id"])
            code, body = self.request(owner_client, "/api/tasks", "POST",
                                      {"kind": "source_inspect", "params": {"path": str(SHP), "layer": "本地测试宗地"}},
                                      {"X-CSRF-Token": token})
            self.assertEqual(code, 202, body)
            shp_task = self.wait_task(owner_client, body["task"]["id"])
        self.assertEqual(gpkg_task["status"], "completed", gpkg_task)
        self.assertEqual(shp_task["status"], "completed", shp_task)
        self.assertGreater(gpkg_task["result"]["featureCount"], 0)
        self.assertGreater(shp_task["result"]["featureCount"], 0)
        self.assertIn("background", kinds)
        self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
        self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        code, logs = self.task_logs(owner_client, gpkg_task["id"])
        self.assertEqual(code, 200, logs)
        codes = {item["code"] for item in logs["items"]}
        self.assertTrue({"TASK_QUEUED", "TASK_STARTED", "TASK_PROGRESS", "TASK_COMPLETED"}.issubset(codes), codes)
        self.assert_safe(logs["items"], owner)
        code, shp_logs = self.task_logs(owner_client, shp_task["id"])
        self.assertEqual(code, 200, shp_logs)
        self.assertIn("TASK_COMPLETED", {item["code"] for item in shp_logs["items"]})
        self.assert_safe(shp_logs["items"], owner)
        code, denied = self.task_logs(other_client, gpkg_task["id"])
        self.assertEqual(code, 403, denied)
        self.assertEqual(denied["code"], "TASK_LOG_FORBIDDEN")
        code, searched = self.request(
            other_client,
            "/api/diagnostics/logs?component=python.tasks&search=" + gpkg_task["id"] + "&size=50&page=1")
        self.assertEqual(code, 200, searched)
        self.assertFalse(any((item.get("details") or {}).get("taskId") == gpkg_task["id"] for item in searched["items"]))
        code, status = self.request(other_client, "/api/diagnostics/status")
        self.assertEqual(code, 200, status)
        recent = json.dumps(status.get("recent") or [], ensure_ascii=False)
        self.assertNotIn(gpkg_task["id"], recent)
        code, exported = self.request(other_client, "/api/diagnostics/export")
        self.assertEqual(code, 200)
        exported_text = exported.decode("utf-8", errors="replace") if isinstance(exported, bytes) else str(exported)
        self.assertNotIn(gpkg_task["id"], exported_text)
        code, forbidden = self.request(owner_client, "/api/diagnostics/logs?owner=someone&size=25&page=1")
        self.assertEqual(code, 403, forbidden)
        self.assertEqual(forbidden["code"], "TASK_LOG_FORBIDDEN")
        code, invalid = self.request(owner_client, "/api/diagnostics/logs?task=not-a-task&size=25&page=1")
        self.assertEqual(code, 400, invalid)
        self.assertEqual(invalid["code"], "TASK_LOG_QUERY")
        missing = "a" * 32
        code, absent = self.request(owner_client, "/api/diagnostics/logs?task=" + missing + "&size=25&page=1")
        self.assertEqual(code, 404, absent)
        self.assertEqual(absent["code"], "TASK_LOG_NOT_FOUND")
        self.assertIn("backgroundCapacity", status["gdalPool"])
        self.assertGreaterEqual(status["gdalPool"]["backgroundCapacity"], 1)
        self.assertLess(status["gdalPool"]["backgroundCapacity"], status["gdalPool"]["totalCapacity"])

    def test_concurrent_cancel_exception_and_retry_release_slots(self):
        if not GPKG.is_file():
            self.skipTest("隔离 workspace 缺少 GPKG 小样本")
        client, token = self.auth()
        owner = self.session_owner(client)
        bridge = mod.source_inspect.gdal_bridge
        real = bridge._spawn
        entered = []
        mode = {"value": "slow"}

        def controlled(*args, **kwargs):
            if not getattr(gdal_runtime.BACKGROUND.local, "owner", None):
                return real(*args, **kwargs)
            if mode["value"] == "boom":
                raise RuntimeError("simulated gdal failure")
            entered.append(threading.get_ident())
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                event = getattr(bridge._CANCEL, "event", None)
                flag = getattr(gdal_runtime.BACKGROUND.local, "cancel", None)
                if (event is not None and event.is_set()) or (flag is not None and flag.is_set()):
                    raise bridge.GdalAborted("cancelled")
                time.sleep(0.05)
            return real(*args, **kwargs)

        with patch.object(bridge, "_spawn", controlled):
            created = []
            for _ in range(2):
                code, body = self.request(client, "/api/tasks", "POST",
                                          {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "Parcels"}},
                                          {"X-CSRF-Token": token})
                self.assertEqual(code, 202, body)
                created.append(body["task"]["id"])
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline and len(entered) < 2:
                time.sleep(0.05)
            self.assertGreaterEqual(len(entered), 2)
            self.assertGreaterEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 1)
            for jid in created:
                code, body = self.request(client, "/api/tasks/" + jid + "/cancel", "POST", {},
                                          {"X-CSRF-Token": token})
                self.assertEqual(code, 200, body)
            finished = [self.wait_task(client, jid) for jid in created]
            self.assertTrue(all(item["status"] == "cancelled" for item in finished), finished)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["waitingBackground"], 0)
            mode["value"] = "boom"
            code, body = self.request(client, "/api/tasks", "POST",
                                      {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "Parcels"}},
                                      {"X-CSRF-Token": token})
            self.assertEqual(code, 202, body)
            failed = self.wait_task(client, body["task"]["id"])
            self.assertEqual(failed["status"], "failed", failed)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            code, logs = self.task_logs(client, failed["id"])
            self.assertEqual(code, 200, logs)
            failed_event = next(item for item in logs["items"] if item["code"] == "TASK_FAILED")
            self.assertEqual(failed_event["details"]["code"], "TASK_RUN_FAILED")
            self.assert_safe(logs["items"], owner)
            self.assertNotIn(str(GPKG), failed.get("error") or "")
        code, logs = self.task_logs(client, finished[0]["id"])
        self.assertEqual(code, 200, logs)
        self.assertIn("TASK_CANCELLED", {item["code"] for item in logs["items"]})
        self.assert_safe(logs["items"], owner)
        code, retried = self.request(client, "/api/tasks/" + finished[0]["id"] + "/retry", "POST", {},
                                     {"X-CSRF-Token": token})
        self.assertEqual(code, 202, retried)
        done = self.wait_task(client, retried["task"]["id"])
        self.assertEqual(done["status"], "completed", done)
        self.assertGreater(done["result"]["featureCount"], 0)
        code, retry_logs = self.task_logs(client, done["id"])
        self.assertEqual(code, 200, retry_logs)
        codes = {item["code"] for item in retry_logs["items"]}
        self.assertIn("TASK_RETRY", codes)
        self.assertIn("TASK_COMPLETED", codes)
        self.assert_safe(retry_logs["items"], owner)
        linked = [item for item in retry_logs["items"] if item["code"] == "TASK_RETRY"]
        self.assertEqual(linked[0]["details"]["retryOf"], finished[0]["id"])
        self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
        self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
