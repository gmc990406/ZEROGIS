"""B08 history pagination, result pipeline and read-only serial batch."""
from __future__ import annotations

import hashlib
import http.cookiejar
import importlib.util
import json
import os
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b08_history", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

WS = ROOT / "workspace"
GPKG = WS / "多图层测试库.gpkg"
SHP = WS / "本地测试宗地.shp"
GDB = WS / "模拟文件地理数据库.gdb"
HIST = ROOT / "output" / "b08_task_history"


def snapshot(path):
    rows = {}
    for item in path.rglob("*"):
        if item.is_file() and not item.is_symlink():
            stat = item.stat()
            rows[str(item.relative_to(path))] = (stat.st_size, stat.st_mtime_ns)
    return rows


def source_marks():
    marks = {}
    for path in (GPKG, SHP, GDB, WS / "投影坐标测试宗地.shp"):
        marks[str(path)] = path.stat().st_mtime_ns
    return marks


def result_names():
    names = []
    for item in WS.iterdir():
        suffix = item.suffix.lower()
        if suffix in {".gpkg", ".geojson", ".shp"} or item.name.endswith(".gdb"):
            names.append(item.name)
    return sorted(names)


class TestB08HistoryBatch(unittest.TestCase):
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

    def owner(self, client):
        for cookie in client.jar:
            if cookie.name == "GIS_SESSION":
                return cookie.value
        self.fail("missing session")

    def history_file(self, owner):
        digest = hashlib.sha256(owner.encode("utf-8")).hexdigest()
        return HIST / (digest + ".jsonl")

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

    def test_schema_history_query_and_owner_gate(self):
        owner, csrf = self.auth()
        other, _ = self.auth()
        token = {"X-CSRF-Token": csrf}
        code, _ = self.request(self.client(), "/api/tasks?view=history")
        self.assertEqual(code, 401)
        for path in (
            "/api/tasks?view=nope",
            "/api/tasks?view=history&limit=0",
            "/api/tasks?view=history&limit=51",
            "/api/tasks?view=history&cursor=abc",
            "/api/tasks?view=history&status=dropped",
        ):
            code, body = self.request(owner, path)
            self.assertEqual(code, 400, (path, body))
            self.assertEqual(body["code"], "TASK_HISTORY_QUERY")
        code, live = self.request(owner, "/api/tasks")
        self.assertEqual(code, 200, live)
        self.assertIn("tasks", live)
        self.assertNotIn("nextCursor", live)
        cases = [
            {"kind": "batch_inspect", "params": {}},
            {"kind": "batch_inspect", "params": {"items": []}},
            {"kind": "batch_inspect", "params": {"items": [{"path": str(GPKG), "layer": "Parcels"}] * 9}},
            {"kind": "batch_inspect", "params": {"items": [{"path": str(GPKG), "layer": "Parcels", "exec": "cmd.exe"}]}},
            {"kind": "batch_inspect", "params": {"items": [{"path": str(GPKG), "layer": "Parcels\x00"}]}},
            {"kind": "batch_inspect", "params": {"items": "cmd.exe"}},
        ]
        for payload in cases:
            code, body = self.request(owner, "/api/tasks", "POST", payload, token)
            self.assertEqual(code, 400, (payload, body))
            self.assertEqual(body.get("code"), "TASK_BATCH_SCHEMA", body)
            self.assertNotIn("featureCount", body)
        code, _ = self.request(owner, "/api/tasks", "POST", {
            "kind": "batch_inspect",
            "params": {"items": [{"path": str(GPKG), "layer": "Parcels"}]}}, {})
        self.assertEqual(code, 403)
        outside = ROOT / "output" / "b08_outside_sample.geojson"
        outside.parent.mkdir(parents=True, exist_ok=True)
        outside.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
        code, denied = self.request(owner, "/api/tasks", "POST", {
            "kind": "batch_inspect",
            "params": {"items": [{"path": str(outside), "layer": "b08_outside_sample"}]}}, token)
        self.assertEqual(code, 400, denied)
        self.assertIn("workspace", denied["error"])

    def test_query_codes_are_explicit(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        code, missing = self.request(other, "/api/tasks/missing-task/retry", "POST", {},
                                     {"X-CSRF-Token": other_csrf})
        self.assertEqual(code, 404, missing)
        self.assertEqual(missing["code"], "TASK_NOT_FOUND")
        code, _ = self.request(owner, "/api/tasks/missing-task/retry", "POST", {},
                               {"X-CSRF-Token": csrf})
        self.assertEqual(code, 404)

    def test_real_batch_history_and_result_pipeline(self):
        owner, csrf = self.auth()
        other, _ = self.auth()
        token = {"X-CSRF-Token": csrf}
        before = source_marks()
        names = result_names()
        code, body = self.request(owner, "/api/tasks", "POST", {
            "kind": "batch_inspect",
            "params": {"items": [
                {"path": str(GPKG), "layer": "Parcels"},
                {"path": str(GPKG), "layer": "ControlPoints"},
                {"path": str(SHP), "layer": "本地测试宗地"},
                {"path": str(GDB), "layer": "Parcels"},
            ]}}, token, timeout=30)
        self.assertEqual(code, 202, body)
        task = self.wait_task(owner, body["task"]["id"], timeout=90)
        self.assertEqual(task["status"], "completed", task)
        self.assertEqual(source_marks(), before)
        self.assertEqual(result_names(), names)
        result = task["result"]
        self.assertIs(result["synthetic"], False)
        self.assertEqual(result["mode"], "serial")
        self.assertEqual([item["featureCount"] for item in result["items"]], [2, 3, 2, 2])
        self.assertEqual([item["status"] for item in result["items"]], ["completed"] * 4)
        self.assertTrue(all(item["crs"] for item in result["items"]))
        shown = task["presentation"]
        self.assertEqual(shown["version"], 1)
        self.assertIn("<table>", shown["html"])
        self.assertNotIn("<script", shown["html"].lower())
        self.assertEqual(shown["tables"][0]["rows"][0]["featureCount"], "2")
        self.assertEqual(shown["tables"][0]["rows"][1]["featureCount"], "3")
        self.assertTrue(all(layer["role"] == "source" for layer in shown["layers"]))
        self.assertEqual(len(shown["layers"]), 4)
        code, live = self.request(owner, "/api/tasks")
        self.assertNotIn("nextCursor", live)
        code, page = self.request(owner, "/api/tasks?view=history&limit=1&status=completed")
        self.assertEqual(code, 200, page)
        self.assertEqual(page["limit"], 1)
        self.assertGreaterEqual(page["total"], 1)
        self.assertEqual(len(page["tasks"]), 1)
        seen = {page["tasks"][0]["id"]}
        cursor = page["nextCursor"]
        while cursor:
            code, page = self.request(owner, "/api/tasks?view=history&limit=1&status=completed&cursor=" + cursor)
            self.assertEqual(code, 200, page)
            if page["tasks"]:
                seen.add(page["tasks"][0]["id"])
            cursor = page["nextCursor"]
        self.assertIn(task["id"], seen)
        code, theirs = self.request(other, "/api/tasks?view=history")
        self.assertFalse(any(item["id"] == task["id"] for item in theirs["tasks"]))
        stored = self.history_file(self.owner(owner))
        self.assertTrue(stored.is_file())
        self.assertNotIn(self.owner(owner), stored.name)
        text = stored.read_text(encoding="utf-8")
        self.assertNotIn(self.owner(owner), text)
        self.assertNotIn("GIS_SESSION", text)
        with mod.TASKS.lock:
            mod.TASKS.jobs.pop(task["id"], None)
            mod.TASKS.flags.pop(task["id"], None)
        code, again = self.request(owner, "/api/tasks/" + task["id"])
        self.assertEqual(code, 200, again)
        self.assertNotIn("replay", again["task"])
        self.assertNotIn("_replay", again["task"])
        code, denied = self.request(owner, "/api/tasks/" + task["id"] + "/retry", "POST", {}, token)
        self.assertEqual(code, 409, denied)
        self.assertEqual(denied["code"], "TASK_RETRY_STATE")
        code, cleared = self.request(owner, "/api/tasks/clear", "POST", {}, token)
        self.assertEqual(code, 200, cleared)
        code, after = self.request(owner, "/api/tasks?view=history&limit=50")
        self.assertFalse(any(item["id"] == task["id"] for item in after["tasks"]))

    def test_cancel_is_item_scoped_and_retry_replays_failed_batch(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        original = mod.source_inspect.inspect
        started = threading.Event()
        calls = {"n": 0}

        def blocked(path, layer, cancel=None, progress=None):
            calls["n"] += 1
            if calls["n"] == 1:
                return original(path, layer, cancel=cancel, progress=progress)
            if calls["n"] == 2:
                started.set()
                while cancel is None or not cancel.is_set():
                    time.sleep(0.01)
                raise mod.source_inspect.SourceCancelled()
            raise AssertionError("a cancelled successor must not start")

        before = source_marks()
        names = result_names()
        mod.source_inspect.inspect = blocked
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "batch_inspect",
                "params": {"items": [
                    {"path": str(GPKG), "layer": "Parcels"},
                    {"path": str(GPKG), "layer": "ControlPoints"},
                    {"path": str(GPKG), "layer": "Parcels"},
                ]}}, token)
            self.assertEqual(code, 202, body)
            self.assertTrue(started.wait(30))
            jid = body["task"]["id"]
            code, cancelled = self.request(owner, "/api/tasks/" + jid + "/cancel", "POST", {}, token)
            self.assertEqual(code, 200, cancelled)
            self.assertEqual(cancelled["task"]["cancelState"], "requested")
            task = self.wait_task(owner, jid)
        finally:
            mod.source_inspect.inspect = original
        self.assertEqual(task["status"], "cancelled", task)
        self.assertEqual(task["cancelState"], "cancelled")
        self.assertEqual([item["status"] for item in task["result"]["items"]],
                         ["completed", "cancelled", "cancelled"])
        self.assertEqual(task["result"]["items"][0]["featureCount"], 2)
        self.assertEqual(calls["n"], 2)
        self.assertEqual(source_marks(), before)
        self.assertEqual(result_names(), names)
        self.assertIn("已取消", json.dumps(task["presentation"], ensure_ascii=False))
        code, listed = self.request(other, "/api/tasks?view=history&status=cancelled")
        self.assertFalse(any(item["id"] == task["id"] for item in listed["tasks"]))

        def broken(path, layer, cancel=None, progress=None):
            raise RuntimeError("批量样例失败")

        mod.source_inspect.inspect = broken
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "batch_inspect",
                "params": {"items": [{"path": str(GPKG), "layer": "Parcels"}]}}, token)
            self.assertEqual(code, 202, body)
            failed = self.wait_task(owner, body["task"]["id"])
        finally:
            mod.source_inspect.inspect = original
        self.assertEqual(failed["status"], "failed", failed)
        self.assertEqual(failed["result"]["items"][0]["status"], "failed")
        self.assertIn("批量样例失败", failed["result"]["items"][0]["error"])
        self.assertEqual(source_marks(), before)
        self.assertEqual(result_names(), names)
        with mod.TASKS.lock:
            mod.TASKS.jobs.pop(failed["id"], None)
            mod.TASKS.flags.pop(failed["id"], None)
        code, hidden = self.request(other, "/api/tasks/" + failed["id"] + "/retry", "POST", {},
                                    {"X-CSRF-Token": other_csrf})
        self.assertEqual(code, 404, hidden)
        code, retried = self.request(owner, "/api/tasks/" + failed["id"] + "/retry", "POST", {}, token)
        self.assertEqual(code, 202, retried)
        self.assertNotEqual(retried["task"]["id"], failed["id"])
        self.assertEqual(retried["retriedFrom"], failed["id"])
        done = self.wait_task(owner, retried["task"]["id"])
        self.assertEqual(done["status"], "completed", done)
        self.assertEqual(done["result"]["items"][0]["featureCount"], 2)
        code, old = self.request(owner, "/api/tasks/" + failed["id"])
        self.assertEqual(old["task"]["status"], "failed")

    def test_export_presentation_records_new_layer_without_touching_source(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        name = "b08hist_" + uuid.uuid4().hex[:10] + ".geojson"
        target = WS / name
        before = GPKG.stat().st_mtime_ns
        gdb_before = snapshot(GDB)
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(GPKG), "layer": "ControlPoints", "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=40)
            self.assertEqual(task["status"], "completed", task)
            layers = task["presentation"]["layers"]
            self.assertEqual(layers[0]["role"], "output")
            self.assertEqual(layers[0]["layer"], "ControlPoints")
            self.assertEqual(layers[0]["featureCount"], 3)
            self.assertTrue(target.is_file())
            self.assertEqual(GPKG.stat().st_mtime_ns, before)
            self.assertEqual(snapshot(GDB), gdb_before)
            self.assertIn("已回读", task["presentation"]["html"])
        finally:
            target.unlink(missing_ok=True)

    def test_symlink_batch_item_is_refused(self):
        owner, csrf = self.auth()
        link = WS / ("b08hist_link_" + uuid.uuid4().hex[:8] + ".gpkg")
        try:
            os.symlink(GPKG, link)
        except OSError as exc:
            self.skipTest("symlink was not created: " + str(exc))
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "batch_inspect",
                "params": {"items": [{"path": str(link), "layer": "Parcels"}]}},
                {"X-CSRF-Token": csrf})
            self.assertEqual(code, 400, body)
            self.assertIn("符号链接", body["error"])
        finally:
            link.unlink(missing_ok=True)

    def test_added_sources_have_no_shell_or_pickle(self):
        for name in ("task_runtime.py", "tool_registry.py", "source_inspect.py"):
            text = (ROOT / "server" / name).read_text(encoding="utf-8")
            self.assertNotIn("pickle", text)
            self.assertNotIn("shell=True", text)
            self.assertNotIn("os.system", text)


if __name__ == "__main__":
    unittest.main()
