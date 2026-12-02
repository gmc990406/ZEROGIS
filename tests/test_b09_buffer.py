"""B09 safe buffer: real GDAL geometry, proven linear units, and B08 task center."""
from __future__ import annotations

import http.cookiejar
import importlib.util
import json
import math
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b09", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

import gdal_bridge
import gdal_runtime
import vector_buffer

WS = ROOT / "workspace"
SHP = WS / "投影坐标测试宗地.shp"
GPKG = WS / "多图层测试库.gpkg"
CIRCLE_32 = 0.5 * 32 * 100 * math.sin(2 * math.pi / 32)


class TestB09Buffer(unittest.TestCase):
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
        for item in WS.iterdir():
            if item.name.startswith("b09_") or ".partial.gpkg" in item.name or ".typed.gpkg" in item.name or ".validity.geojson" in item.name:
                try:
                    if item.is_file() or item.is_symlink():
                        item.unlink()
                except OSError:
                    pass

    def client(self):
        jar = http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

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

    def purge(self, path):
        for extra in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm"),
                      Path(str(path) + "-journal")):
            try:
                if extra.exists() or extra.is_symlink():
                    extra.unlink()
            except OSError:
                pass

    def test_schema_rejects_unsafe_distance_and_names(self):
        registry = mod.tool_registry
        self.assertEqual(registry.validate("vector_buffer", {
            "path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "ok.gpkg",
        })["distance"], 10)
        self.assertEqual(registry.validate("vector_buffer", {
            "path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10.5, "name": "ok.gpkg",
        })["distance"], 10.5)
        for payload in (
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 0, "name": "ok.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": -5, "name": "ok.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": "10", "name": "ok.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": True, "name": "ok.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "ok.gpkg", "sql": "drop"},
        ):
            with self.assertRaises(ValueError):
                registry.validate("vector_buffer", payload)
        with self.assertRaises(ValueError):
            vector_buffer.distance_token(0)
        with self.assertRaises(ValueError):
            vector_buffer.distance_token(float("nan"))

    def test_geographic_crs_is_refused_from_the_dataset_definition(self):
        facts = vector_buffer.read_source(SHP, "投影坐标测试宗地")
        self.assertEqual(facts["linearUnit"]["name"], "metre")
        self.assertIs(facts["linearUnit"]["assumedMetres"], False)
        self.assertEqual(facts["linearUnit"]["conversionFactorToMetre"], 1.0)
        self.assertEqual(facts["featureCount"], 2)
        with self.assertRaises(ValueError) as ctx:
            vector_buffer.read_source(GPKG, "Parcels")
        self.assertIn("地理经纬度", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            vector_buffer.read_source(GPKG, "ControlPoints")
        self.assertIn("地理经纬度", str(ctx.exception))

    def test_feature_limit_rejects_without_buffering(self):
        summary = json.loads(json.dumps(vector_buffer._summary(SHP, None)))
        for layer in summary["layers"]:
            if layer.get("name") == "投影坐标测试宗地":
                layer["featureCount"] = 5001
        original = vector_buffer._summary
        vector_buffer._summary = lambda path, cancel=None: summary
        try:
            with self.assertRaises(ValueError) as ctx:
                vector_buffer.read_source(SHP, "投影坐标测试宗地")
            self.assertIn("5000", str(ctx.exception))
        finally:
            vector_buffer._summary = original

    def test_real_shp_and_gpkg_buffer_readback(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        shp_name = "b09_" + uuid.uuid4().hex[:10] + ".gpkg"
        gpkg_name = "b09_" + uuid.uuid4().hex[:10] + ".gpkg"
        shp_out = WS / shp_name
        gpkg_out = WS / gpkg_name
        before = SHP.stat().st_mtime_ns
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "distance": 10, "name": shp_name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertIs(result["synthetic"], False)
            self.assertIs(result["verified"], True)
            self.assertIs(result["readOnlySource"], True)
            self.assertIs(result["assumedMetres"], False)
            self.assertEqual(result["algorithm"], "gdal vector buffer")
            self.assertEqual(result["engine"], "GDAL/OGR")
            self.assertEqual(result["distance"], "10")
            self.assertEqual(result["linearUnit"]["name"], "metre")
            self.assertEqual(result["linearUnit"]["conversionFactorToMetre"], 1)
            self.assertEqual(result["format"], "gpkg")
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertEqual(result["sourceGeometry"], "Polygon")
            self.assertEqual(result["sourceFeatureCount"], 2)
            self.assertEqual(result["featureCount"], 2)
            self.assertEqual(result["invalidCount"], 0)
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertEqual(result["output"]["crs"]["code"], 3857)
            self.assertGreater(result["areaMin"], result["sourceAreaMax"])
            for delta in result["extentDelta"]:
                self.assertAlmostEqual(delta, 10, delta=0.05)
            self.assertEqual(SHP.stat().st_mtime_ns, before)
            self.assertIn("PARCEL_ID", [item["name"] for item in result["fields"]])
            self.assertIn("缓冲区", task["presentation"]["summary"])
            self.assertIn("距离单位", task["presentation"]["html"])
            summary = mod.source_inspect._ogr_summary(shp_out, None)
            reopened = mod.source_inspect._ogr_layer(summary, "投影坐标测试宗地")
            self.assertEqual(mod.source_inspect._count(reopened.get("featureCount")), 2)
            self.assertEqual(reopened["geometryFields"][0]["type"], "MultiPolygon")
            self.assertEqual(mod.source_inspect._crs(reopened)[0]["code"], 3857)
            areas = vector_buffer._areas(shp_out, "投影坐标测试宗地")
            self.assertEqual(len(areas), 2)
            self.assertGreater(min(areas), result["sourceAreaMax"])
            code, logs = self.request(
                owner, "/api/diagnostics/logs?component=python.tasks&task=" + task["id"] + "&size=50&page=1")
            self.assertEqual(code, 200, logs)
            codes = {item["code"] for item in logs["items"]}
            self.assertIn("TASK_COMPLETED", codes)
            self.assertIn("TASK_PROGRESS", codes)
            blob = json.dumps(logs["items"], ensure_ascii=False)
            self.assertNotIn(str(SHP), blob)
            self.assertNotIn(":\\", blob)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"])[0], 404)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"] + "/cancel", "POST", {},
                                          {"X-CSRF-Token": other_csrf})[0], 404)
            gpkg_before = shp_out.stat().st_mtime_ns
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(shp_out), "layer": "投影坐标测试宗地",
                           "distance": 5, "name": gpkg_name}}, token)
            self.assertEqual(code, 202, body)
            second = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(second["status"], "completed", second)
            self.assertEqual(second["result"]["sourceFeatureCount"], 2)
            self.assertEqual(second["result"]["geometry"], "MultiPolygon")
            self.assertGreater(second["result"]["areaMin"], result["areaMax"])
            self.assertEqual(shp_out.stat().st_mtime_ns, gpkg_before)
            self.assertFalse(Path(str(shp_out) + "-wal").exists())
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            self.purge(shp_out)
            self.purge(gpkg_out)

    def test_point_buffer_matches_geos_quadrant_area(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        geo = WS / ("b09_point_" + uuid.uuid4().hex[:8] + ".geojson")
        source = WS / ("b09_point_" + uuid.uuid4().hex[:8] + ".gpkg")
        name = "b09_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        geo.write_text(json.dumps({
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": {"PID": "P1"},
                "geometry": {"type": "Point", "coordinates": [12950000, 4860000]},
            }],
        }), encoding="utf-8")
        try:
            gdal_bridge.run(
                "ogr2ogr.exe", "-f", "GPKG", "-nln", "points", "-nlt", "POINT",
                "-a_srs", "EPSG:3857", str(source), str(geo), timeout=60, limit=1024 * 1024)
            before = source.stat().st_mtime_ns
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(source), "layer": "points",
                           "distance": 10, "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["sourceGeometry"], "Point")
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertEqual(result["featureCount"], 1)
            self.assertEqual(result["linearUnit"]["name"], "metre")
            self.assertAlmostEqual(result["areaMin"], CIRCLE_32, delta=0.01)
            self.assertAlmostEqual(result["areaMax"], CIRCLE_32, delta=0.01)
            for delta in result["extentDelta"]:
                self.assertAlmostEqual(delta, 10, delta=0.05)
            self.assertEqual(source.stat().st_mtime_ns, before)
            reopened = vector_buffer._areas(target, "points")
            self.assertAlmostEqual(reopened[0], CIRCLE_32, delta=0.01)
        finally:
            self.purge(target)
            self.purge(source)
            geo.unlink(missing_ok=True)

    def test_rejects_geographic_zero_traversal_and_unknown_layer(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        cases = [
            {"path": str(GPKG), "layer": "Parcels", "distance": 10, "name": "b09_geo.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 0, "name": "b09_zero.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": -2, "name": "b09_neg.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "..\\outside.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "b09_out.shp"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "b09_out.gdb"},
            {"path": str(SHP), "layer": "没有这层", "distance": 10, "name": "b09_missing.gpkg"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "distance": 10, "name": "b09_sql.gpkg", "sql": "select 1"},
        ]
        for params in cases:
            code, body = self.request(owner, "/api/tasks", "POST",
                                      {"kind": "vector_buffer", "params": params}, token)
            self.assertEqual(code, 400, (params, body))
            self.assertFalse((WS / "b09_geo.gpkg").exists())
            self.assertFalse((WS / "b09_out.shp").exists())
            self.assertFalse((ROOT / "outside.gpkg").exists())
        name = "b09_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "distance": 10, "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "distance": 10, "name": name}}, token)
            self.assertEqual(code, 409, again)
            self.assertTrue(target.is_file())
        finally:
            self.purge(target)

    def test_cancel_and_failure_remove_partials_and_release_slots(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = SHP
        name = "b09_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        bridge = gdal_bridge
        original = bridge.run
        started = threading.Event()

        def aborted(program, *args, **kwargs):
            if program == "gdal.exe" and "buffer" in args:
                started.set()
                deadline = time.monotonic() + 8
                while time.monotonic() < deadline:
                    with mod.TASKS.lock:
                        flags = [flag for jid, flag in mod.TASKS.flags.items()
                                 if mod.TASKS.jobs.get(jid, {}).get("kind") == "vector_buffer"]
                    if any(flag.is_set() for flag in flags):
                        for arg in args:
                            text = str(arg)
                            if text.endswith(".partial.gpkg"):
                                Path(text).write_bytes(b"partial")
                                Path(text + "-wal").write_bytes(b"wal")
                        raise bridge.GdalAborted("旧任务已取消")
                    time.sleep(0.02)
                raise TimeoutError("取消信号没有到达缓冲区")
            return original(program, *args, **kwargs)

        bridge.run = aborted
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "distance": 10, "name": name}}, token)
            self.assertEqual(code, 202, body)
            self.assertTrue(started.wait(8))
            jid = body["task"]["id"]
            code, cancelled = self.request(owner, "/api/tasks/" + jid + "/cancel", "POST", {}, token)
            self.assertEqual(code, 200, cancelled)
            task = self.wait_task(owner, jid)
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".partial.gpkg" in item.name])
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)
            for stale in list(WS.iterdir()):
                if ".partial.gpkg" in stale.name or ".typed.gpkg" in stale.name or ".validity.geojson" in stale.name:
                    stale.unlink(missing_ok=True)

        def failed(program, *args, **kwargs):
            if program == "gdal.exe" and "buffer" in args:
                for arg in args:
                    text = str(arg)
                    if text.endswith(".partial.gpkg"):
                        Path(text).write_bytes(b"partial")
                raise ValueError("模拟缓冲失败")
            return original(program, *args, **kwargs)

        bridge.run = failed
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_buffer",
                "params": {"path": str(source), "layer": "投影坐标测试宗地",
                           "distance": 10, "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("模拟缓冲失败", task["error"])
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".partial.gpkg" in item.name])
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)
            for stale in list(WS.iterdir()):
                if ".partial.gpkg" in stale.name:
                    stale.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
