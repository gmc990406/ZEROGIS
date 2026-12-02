"""B08 toolbox registry and real read-only layer statistics."""
from __future__ import annotations

import http.cookiejar
import importlib.util
import json
import os
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b08", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

WS = ROOT / "workspace"
GPKG = WS / "多图层测试库.gpkg"
SHP = WS / "本地测试宗地.shp"
GDB = WS / "模拟文件地理数据库.gdb"


class TestB08Toolbox(unittest.TestCase):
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
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def request(self, client, path, method="GET", payload=None, headers=None, timeout=30):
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

    def wait_task(self, client, jid, timeout=25):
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

    def test_schema_rejects_unknown_and_wrong_types(self):
        registry = mod.tool_registry
        schema = (
            {"name": "limit", "type": "integer", "required": True, "minimum": 1, "maximum": 5},
            {"name": "mode", "type": "string", "required": True, "enum": ["read", "copy"]},
            {"name": "force", "type": "boolean", "required": True},
        )
        self.assertEqual(
            registry.validate_schema(schema, {"limit": 2, "mode": "read", "force": False}),
            {"limit": 2, "mode": "read", "force": False})
        for payload in (
            {"limit": True, "mode": "read", "force": False},
            {"limit": 0, "mode": "read", "force": False},
            {"limit": 2, "mode": "write", "force": False},
            {"limit": 2, "mode": "read", "force": 1},
            {"limit": 2, "mode": "read", "force": False, "extra": 1},
            ["not", "an", "object"],
        ):
            with self.assertRaises(ValueError):
                registry.validate_schema(schema, payload)
        with self.assertRaises(ValueError):
            registry.validate("not_a_tool", {})

    def test_catalog_search_categories_and_favorites(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        code, _ = self.request(self.client(), "/api/tools")
        self.assertEqual(code, 401)
        code, catalog = self.request(owner, "/api/tools")
        self.assertEqual(code, 200, catalog)
        self.assertGreaterEqual(catalog["total"], 5)
        self.assertEqual(sum(item["count"] for item in catalog["categories"]), catalog["total"])
        by_category = {}
        for tool in catalog["tools"]:
            by_category[tool["category"]] = by_category.get(tool["category"], 0) + 1
        self.assertEqual(
            {item["id"]: item["count"] for item in catalog["categories"]}, by_category)
        self.assertEqual(len(catalog["tools"]), catalog["matched"])
        code, missing = self.request(owner, "/api/tools/not-a-real-tool")
        self.assertEqual(code, 404, missing)
        code, found = self.request(owner, "/api/tools?q=" + "source_inspect")
        self.assertEqual(code, 200, found)
        self.assertEqual([tool["id"] for tool in found["tools"]], ["source_inspect"])
        self.assertEqual(sum(item["count"] for item in found["categories"]), found["total"])
        code, bad = self.request(owner, "/api/tools?category=" + urllib.parse.quote("不存在"))
        self.assertEqual(code, 400, bad)
        token = {"X-CSRF-Token": csrf}
        code, _ = self.request(owner, "/api/tools/favorites", "POST",
                               {"toolId": "source_inspect", "favorite": True})
        self.assertEqual(code, 403)
        code, saved = self.request(owner, "/api/tools/favorites", "POST",
                                   {"toolId": "source_inspect", "favorite": True}, token)
        self.assertEqual(code, 200, saved)
        self.assertEqual(saved["favorites"], [{"id": "source_inspect", "name": "真实图层统计"}])
        code, only = self.request(owner, "/api/tools?favorite=1")
        self.assertEqual([tool["name"] for tool in only["tools"]], ["真实图层统计"])
        code, theirs = self.request(other, "/api/tools?favorite=1")
        self.assertEqual(theirs["favorites"], [])
        code, _ = self.request(owner, "/api/tools/favorites", "POST",
                               {"toolId": "missing", "favorite": True}, token)
        self.assertEqual(code, 400)
        code, _ = self.request(owner, "/api/tools/favorites", "POST",
                               {"toolId": "source_inspect", "favorite": "yes"}, token)
        self.assertEqual(code, 400)
        self.request(owner, "/api/tools/favorites", "POST",
                     {"toolId": "source_inspect", "favorite": False}, token)
        self.assertEqual(self.request(other, "/api/tools/favorites", "POST",
                                      {"toolId": "quality", "favorite": True},
                                      {"X-CSRF-Token": other_csrf})[0], 200)
        code, owner_fav = self.request(owner, "/api/tools?favorite=1")
        self.assertEqual(owner_fav["favorites"], [])

    def test_rejects_missing_malicious_and_unknown_layer(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        cases = [
            {"kind": "source_inspect", "params": {}},
            {"kind": "source_inspect", "params": {"path": str(GPKG)}},
            {"kind": "source_inspect", "params": {"path": 12, "layer": "Parcels"}},
            {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "Parcels", "drop": "x"}},
            {"kind": "source_inspect", "params": {"path": "relative.gpkg", "layer": "Parcels"}},
            {"kind": "source_inspect", "params": {"path": "\\\\server\\share\\a.shp", "layer": "Parcels"}},
            {"kind": "source_inspect", "params": {"path": str(ROOT / "server" / "main.py"), "layer": "Parcels"}},
            {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "NoSuchLayer"}},
            {"kind": "source_inspect", "params": {"path": str(GPKG), "layer": "Parcels\x00"}},
            {"kind": "not_a_tool"},
        ]
        for payload in cases:
            code, body = self.request(owner, "/api/tasks", "POST", payload, token)
            self.assertEqual(code, 400, (payload, body))
            self.assertNotIn("featureCount", body)
        outside = ROOT / "output" / "b08_outside_sample.geojson"
        outside.parent.mkdir(parents=True, exist_ok=True)
        outside.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
        code, body = self.request(owner, "/api/tasks", "POST", {
            "kind": "source_inspect",
            "params": {"path": str(outside), "layer": "b08_outside_sample"}}, token)
        self.assertEqual(code, 400, body)
        self.assertIn("workspace", body["error"])
        link = WS / "b08_escape_link.gpkg"
        try:
            if link.exists() or link.is_symlink():
                link.unlink()
            os.symlink(GPKG, link)
        except OSError as exc:
            self.skipTest("symlink was not created: " + str(exc))
        else:
            try:
                code, body = self.request(owner, "/api/tasks", "POST", {
                    "kind": "source_inspect",
                    "params": {"path": str(link), "layer": "Parcels"}}, token)
                self.assertEqual(code, 400, body)
                self.assertIn("符号链接", body["error"])
            finally:
                link.unlink(missing_ok=True)
        code, _ = self.request(owner, "/api/tasks", "POST", {
            "kind": "source_inspect",
            "params": {"path": str(GPKG), "layer": "Parcels"}})
        self.assertEqual(code, 403)

    def _inspect(self, owner, token, path, layer):
        before = path.stat().st_mtime_ns
        code, body = self.request(owner, "/api/tasks", "POST", {
            "kind": "source_inspect", "params": {"path": str(path), "layer": layer}}, token)
        self.assertEqual(code, 202, body)
        task = self.wait_task(owner, body["task"]["id"])
        self.assertEqual(task["status"], "completed", task)
        self.assertEqual(path.stat().st_mtime_ns, before)
        result = task["result"]
        self.assertIs(result["synthetic"], False)
        self.assertNotIn("虚构", json.dumps(result, ensure_ascii=False))
        self.assertNotIn("权籍宗地", json.dumps(result, ensure_ascii=False))
        self.assertEqual(result["layer"], layer)
        self.assertTrue(result["engine"])
        self.assertGreaterEqual(result["fieldCount"], 1)
        self.assertTrue(all(item.get("name") and item.get("type") for item in result["fields"]))
        return result

    def test_real_gpkg_shp_gdb_counts_and_owner_isolation(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        parcels = self._inspect(owner, token, GPKG, "Parcels")
        self.assertEqual(parcels["featureCount"], 2)
        self.assertEqual(parcels["engine"], "C++ GDAL/OGR")
        self.assertIn("PARCEL_ID", [item["name"] for item in parcels["fields"]])
        self.assertEqual(parcels["crs"]["code"], 4326)
        points = self._inspect(owner, token, GPKG, "ControlPoints")
        self.assertEqual(points["featureCount"], 3)
        shp = self._inspect(owner, token, SHP, "本地测试宗地")
        self.assertEqual(shp["featureCount"], 2)
        gdb = self._inspect(owner, token, GDB, "Parcels")
        self.assertEqual(gdb["featureCount"], 2)
        self.assertNotEqual(parcels["featureCount"], 52)
        code, listed = self.request(other, "/api/tasks")
        self.assertEqual(code, 200)
        self.assertFalse(any(item["kind"] == "source_inspect" for item in listed["tasks"]))
        code, hidden = self.request(owner, "/api/tasks")
        jid = next(item["id"] for item in hidden["tasks"] if item["kind"] == "source_inspect")
        self.assertEqual(self.request(other, "/api/tasks/" + jid)[0], 404)
        self.assertEqual(self.request(other, "/api/tasks/" + jid + "/cancel", "POST", {},
                                      {"X-CSRF-Token": other_csrf})[0], 404)

    def test_cancel_stops_running_inspect(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        original = mod.source_inspect.inspect
        started = threading.Event()

        def blocked(path, layer, cancel=None, progress=None):
            started.set()
            while cancel is None or not cancel.is_set():
                time.sleep(0.01)
            raise mod.source_inspect.SourceCancelled()

        mod.source_inspect.inspect = blocked
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "source_inspect",
                "params": {"path": str(GPKG), "layer": "Parcels"}}, token)
            self.assertEqual(code, 202, body)
            self.assertTrue(started.wait(8))
            jid = body["task"]["id"]
            code, cancelled = self.request(owner, "/api/tasks/" + jid + "/cancel", "POST", {}, token)
            self.assertEqual(code, 200, cancelled)
            task = self.wait_task(owner, jid)
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
        finally:
            mod.source_inspect.inspect = original

    def test_native_cancel_does_not_invent_a_count(self):
        cancel = threading.Event()

        def fake_call(command, **kwargs):
            self.assertIsNotNone(kwargs.get("cancel"))
            kwargs["cancel"].set()
            raise mod.gis_core_client.CoreError("原生GIS任务已取消")

        original = mod.gis_core_client.call
        mod.gis_core_client.call = fake_call
        try:
            with self.assertRaises(mod.source_inspect.SourceCancelled):
                mod.source_inspect.inspect(str(GPKG), "Parcels", cancel=cancel)
        finally:
            mod.gis_core_client.call = original

    def test_legacy_inventory_remains_synthetic(self):
        owner, csrf = self.auth()
        code, body = self.request(owner, "/api/tasks", "POST", {"kind": "inventory"},
                                  {"X-CSRF-Token": csrf})
        self.assertEqual(code, 202, body)
        task = self.wait_task(owner, body["task"]["id"])
        self.assertEqual(task["status"], "completed", task)
        self.assertEqual(task["result"]["total"], 52)
        self.assertIn("虚构", task["result"]["note"])

    def test_geojson_export_records_source_and_does_not_overwrite(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        name = "b08_" + uuid.uuid4().hex[:10] + ".geojson"
        target = WS / name
        before = GPKG.stat().st_mtime_ns
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(GPKG), "layer": "ControlPoints", "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=40)
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["featureCount"], 3)
            self.assertEqual(result["format"], "geojson")
            self.assertEqual(result["sourceLayer"], "ControlPoints")
            self.assertEqual(result["crs"], "EPSG:4326")
            self.assertGreaterEqual(result["fieldCount"], 1)
            self.assertTrue(target.is_file())
            self.assertEqual(GPKG.stat().st_mtime_ns, before)
            self.assertFalse(target.samefile(GPKG))
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(GPKG), "layer": "ControlPoints", "name": name}}, token)
            self.assertEqual(code, 409, again)
            code, escaped = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(GPKG), "layer": "ControlPoints",
                           "name": "..\\outside.geojson"}}, token)
            self.assertEqual(code, 400, escaped)
        finally:
            target.unlink(missing_ok=True)

    def _purge_output(self, path):
        for extra in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm"),
                      Path(str(path) + "-journal")):
            if extra.exists() or extra.is_symlink():
                extra.unlink()

    def test_gpkg_conversion_reopens_and_blocks_unsafe_output(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = WS / "投影坐标测试宗地.shp"
        name = "b08b_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before = source.stat().st_mtime_ns
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "name": name, "format": "gpkg"}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=40)
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertIs(result["verified"], True)
            self.assertIs(result["synthetic"], False)
            self.assertEqual(result["format"], "gpkg")
            self.assertEqual(result["featureCount"], 2)
            self.assertEqual(result["output"]["featureCount"], 2)
            self.assertEqual(result["output"]["layer"], "投影坐标测试宗地")
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertEqual(result["sourceCrs"]["code"], 3857)
            self.assertEqual(result["output"]["crs"]["code"], 3857)
            self.assertEqual(
                [item["name"] for item in result["output"]["fields"]],
                ["PARCEL_ID", "AREA_M2"])
            self.assertEqual(source.stat().st_mtime_ns, before)
            self.assertTrue(target.is_file())
            summary = mod.source_inspect._ogr_summary(target, None)
            reopened = mod.source_inspect._ogr_layer(summary, "投影坐标测试宗地")
            self.assertEqual(mod.source_inspect._count(reopened.get("featureCount")), 2)
            self.assertEqual(mod.source_inspect._crs(reopened)[0]["code"], 3857)
            code, listed = self.request(other, "/api/tasks")
            self.assertFalse(any(item["id"] == task["id"] for item in listed["tasks"]))
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"])[0], 404)
            self.assertEqual(self.request(
                other, "/api/tasks/" + task["id"] + "/cancel", "POST", {},
                {"X-CSRF-Token": other_csrf})[0], 404)
            occupied = target.read_bytes()
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "name": name, "format": "gpkg"}}, token)
            self.assertEqual(code, 409, again)
            self.assertEqual(target.read_bytes(), occupied)
            for payload in (
                {"path": str(source), "layer": "投影坐标测试宗地", "name": "..\\outside.gpkg"},
                {"path": str(source), "layer": "投影坐标测试宗地", "name": "b08b_out.shp"},
                {"path": str(source), "layer": "投影坐标测试宗地", "name": "b08b_out.gpkg",
                 "format": "geojson"},
                {"path": str(source), "layer": "投影坐标测试宗地", "name": "b08b_out.gpkg",
                 "format": "shp"},
                {"path": str(source), "layer": "没有这层", "name": "b08b_missing.gpkg"},
                {"path": str(source), "layer": "投影坐标测试宗地", "name": "b08b_parent.gpkg",
                 "parent": str(ROOT / "output")},
            ):
                code, denied = self.request(owner, "/api/tasks", "POST", {
                    "kind": "vector_export", "params": payload}, token)
                self.assertEqual(code, 400, (payload, denied))
                self.assertIn("error", denied)
                self.assertFalse((WS / "b08b_out.shp").exists())
                self.assertFalse((WS / "b08b_out.gpkg").exists())
                self.assertFalse((ROOT / "output" / "b08b_parent.gpkg").exists())
            link = WS / ("b08b_link_" + uuid.uuid4().hex[:8] + ".gpkg")
            try:
                os.symlink(source, link)
            except OSError as exc:
                self.fail("symlink was not created: " + str(exc))
            else:
                try:
                    code, denied = self.request(owner, "/api/tasks", "POST", {
                        "kind": "vector_export",
                        "params": {"path": str(source), "layer": "投影坐标测试宗地",
                                   "name": link.name, "format": "gpkg"}}, token)
                    self.assertEqual(code, 400, denied)
                    self.assertIn("符号链接", denied["error"])
                    self.assertTrue(link.is_symlink())
                    self.assertEqual(source.stat().st_mtime_ns, before)
                finally:
                    link.unlink(missing_ok=True)
        finally:
            self._purge_output(target)

    def test_conversion_cancel_and_failure_remove_partial_output(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = WS / "投影坐标测试宗地.shp"
        name = "b08b_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        bridge = mod.source_inspect.gdal_bridge
        original = bridge.run

        def aborted(program, *args, **kwargs):
            if program == "ogr2ogr.exe" and "GPKG" in args:
                for arg in args:
                    text = str(arg)
                    if ".partial.gpkg" in text:
                        Path(text).write_bytes(b"partial")
                        Path(text + "-wal").write_bytes(b"wal")
                raise bridge.GdalAborted("旧任务已取消")
            return original(program, *args, **kwargs)

        bridge.run = aborted
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "name": name, "format": "gpkg"}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=40)
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".partial.gpkg" in item.name])
        finally:
            bridge.run = original
            self._purge_output(target)
            for stale in WS.iterdir():
                if ".partial.gpkg" in stale.name:
                    stale.unlink(missing_ok=True)

        def failed(program, *args, **kwargs):
            if program == "ogr2ogr.exe" and "GPKG" in args:
                for arg in args:
                    text = str(arg)
                    if ".partial.gpkg" in text:
                        Path(text).write_bytes(b"partial")
                raise ValueError("模拟转换失败")
            return original(program, *args, **kwargs)

        bridge.run = failed
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "name": name, "format": "gpkg"}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=40)
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("模拟转换失败", task["error"])
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".partial.gpkg" in item.name])
        finally:
            bridge.run = original
            self._purge_output(target)
            for stale in WS.iterdir():
                if ".partial.gpkg" in stale.name:
                    stale.unlink(missing_ok=True)

    def test_toolbox_page_exposes_registry_without_removing_legacy_buttons(self):
        client = self.client()
        code, html = self.request(client, "/")
        self.assertEqual(code, 200)
        self.assertIn(b'data-lefttab="toolbox"', html)
        self.assertIn(b'id="toolbox-search"', html)
        self.assertIn(b'id="toolbox-registry"', html)
        self.assertIn(b"/toolbox-b08.js", html)
        self.assertIn("全属性查询".encode(), html)
        self.assertIn("几何基础质检".encode(), html)
        code, script = self.request(client, "/toolbox-b08.js")
        self.assertEqual(code, 200)
        self.assertIn(b"GWToolbox", script)
        self.assertNotIn(b"innerHTML", script)
        code, css = self.request(client, "/workstation-v02.css")
        self.assertNotIn(b'#left-toolbox,[data-lefttab="toolbox"]{display:none', css)
        code, task_js = self.request(client, "/workstation-v02.js")
        self.assertIn(b"source_inspect", task_js)
        self.assertIn(b"data-task-action=\"copy\"", task_js)
        self.assertIn(b"appendConversionTable", task_js)
        self.assertIn(b"task-result-table", task_js)


if __name__ == "__main__":
    unittest.main()
