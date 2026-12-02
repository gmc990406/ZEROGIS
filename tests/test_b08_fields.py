"""B08-4 controlled field selection, rename and single equality filter."""
from __future__ import annotations

import http.cookiejar
import importlib.util
import json
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b08_fields", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
import vector_convert

WS = ROOT / "workspace"
GPKG = WS / "多图层测试库.gpkg"
SHP = WS / "投影坐标测试宗地.shp"
PARCELS = [
    {"name": "PARCEL_ID", "type": "String", "width": 14},
    {"name": "AREA_M2", "type": "Real", "width": None},
]
POINTS = [
    {"name": "编号", "type": "String", "width": None},
    {"name": "名称", "type": "String", "width": None},
    {"name": "等级", "type": "String", "width": None},
]


class TestB08FieldPlan(unittest.TestCase):
    def test_sql_uses_typed_literals_not_user_syntax(self):
        plan = vector_convert.validate_plan(
            {"fields": [{"source": "PARCEL_ID", "name": "PID"}, {"source": "AREA_M2"}],
             "where": {"field": "PARCEL_ID", "op": "=", "value": "ZD-S001"}},
            2, PARCELS)
        sql = vector_convert.build_sql("Parcels", plan)
        self.assertEqual(
            sql,
            'SELECT "PARCEL_ID" AS PID, "AREA_M2" FROM "Parcels" WHERE "PARCEL_ID" = \'ZD-S001\'')
        injected = vector_convert.validate_plan(
            {"where": {"field": "PARCEL_ID", "op": "=", "value": "' OR '1'='1"}},
            2, PARCELS)
        self.assertEqual(
            vector_convert.build_sql("Parcels", injected),
            "SELECT * FROM \"Parcels\" WHERE \"PARCEL_ID\" = ''' OR ''1''=''1'")
        renamed = vector_convert.validate_plan(
            {"fields": [{"source": "编号", "name": "CODE"}, {"source": "等级", "name": "LEVEL"}],
             "where": {"field": "等级", "op": "=", "value": "一等"}},
            3, POINTS)
        self.assertEqual(
            vector_convert.build_sql("ControlPoints", renamed),
            'SELECT "编号" AS CODE, "等级" AS LEVEL FROM "ControlPoints" WHERE "等级" = \'一等\'')

    def test_rejects_duplicates_length_injection_and_unsupported_forms(self):
        registry = mod.tool_registry
        base = {"path": str(SHP), "layer": "投影坐标测试宗地", "name": "out.gpkg"}
        with self.assertRaises(ValueError) as ctx:
            registry.validate("vector_export", {**base, "fields": [
                {"source": "PARCEL_ID", "expression": "upper(\"PARCEL_ID\")"}]})
        self.assertIn("expression", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            registry.validate("vector_export", {**base, "where": {
                "field": "PARCEL_ID", "op": "LIKE", "value": "ZD"}})
        self.assertIn("不在允许值内", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            registry.validate("vector_export", {**base, "where": {
                "field": "PARCEL_ID", "op": "=", "value": "ZD", "or": "1=1"}})
        self.assertIn("or", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            registry.validate("vector_export", {**base, "fields": [
                {"source": "F%d" % index} for index in range(33)]})
        self.assertIn("超过数量上限", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            registry.validate("vector_export", {**base, "fields": [
                {"source": "PARCEL_ID", "name": "N" * 65}]})
        self.assertIn("长度", str(ctx.exception))
        cases = [
            ({"fields": [{"source": "NO_SUCH", "name": "PID"}]}, "OGR"),
            ({"fields": [{"source": 'PARCEL_ID" OR "1"="1', "name": "PID"}]}, "OGR"),
            ({"fields": [{"source": "PARCEL_ID", "name": "PID;DROP"}]}, "不合法"),
            ({"fields": [{"source": "PARCEL_ID", "name": "select"}]}, "保留字"),
            ({"fields": [{"source": "PARCEL_ID", "name": "PID"},
                         {"source": "AREA_M2", "name": "pid"}]}, "重复"),
            ({"fields": [{"source": "PARCEL_ID"}, {"source": "PARCEL_ID", "name": "PID2"}]}, "重复"),
            ({"fields": [{"source": "编号"}]}, "新名称"),
            ({"fields": [{"source": "PARCEL_ID", "name": "PID"}],
              "where": {"field": "AREA_M2", "op": "=", "value": "1"}}, "必须包含"),
            ({"where": {"field": "AREA_M2", "op": "=", "value": "1 OR 1=1"}}, "表达式"),
            ({"where": {"field": "N", "op": "=", "value": "1 OR 1=1"}}, "表达式"),
            ({"where": {"field": "PARCEL_ID", "op": "=", "value": "123456789012345"}}, "长度"),
            ({"where": {"field": "WHEN", "op": "=", "value": "2020-01-01"}}, "不支持"),
        ]
        extra = PARCELS + [{"name": "N", "type": "Integer", "width": None},
                           {"name": "WHEN", "type": "Date", "width": None},
                           {"name": "编号", "type": "String", "width": None}]
        for patch, needle in cases:
            with self.subTest(patch=patch):
                with self.assertRaises(ValueError) as ctx:
                    vector_convert.validate_plan(patch, 2, extra)
                self.assertIn(needle, str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            vector_convert.validate_plan(
                {"where": {"field": "PARCEL_ID", "op": "=", "value": "ZD-S001"}},
                5001, PARCELS)
        self.assertIn("5000", str(ctx.exception))
        with self.assertRaises(ValueError):
            vector_convert.validate_plan(
                {"where": {"field": "PARCEL_ID", "op": "<>", "value": "ZD-S001"}},
                2, PARCELS)


class TestB08FieldConversion(unittest.TestCase):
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

    def wait_task(self, client, jid, timeout=40):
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
            if extra.exists() or extra.is_symlink():
                extra.unlink()

    def props(self, path, layer):
        payload = mod.source_inspect.gdal_bridge.text_json(
            "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/", str(path), layer,
            timeout=60, limit=8 * 1024 * 1024)
        self.assertEqual(payload.get("type"), "FeatureCollection")
        return [feature.get("properties") for feature in payload.get("features") or []]

    def test_gpkg_shp_and_geojson_field_filter_are_real(self):
        owner, csrf = self.auth()
        other, _other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        gpkg_name = "b084_" + uuid.uuid4().hex[:10] + ".gpkg"
        geo_name = "b084_" + uuid.uuid4().hex[:10] + ".geojson"
        point_name = "b084_" + uuid.uuid4().hex[:10] + ".gpkg"
        gpkg_target = WS / gpkg_name
        geo_target = WS / geo_name
        point_target = WS / point_name
        before = SHP.stat().st_mtime_ns
        gpkg_before = GPKG.stat().st_mtime_ns
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(SHP), "layer": "投影坐标测试宗地",
                    "name": gpkg_name, "format": "gpkg",
                    "fields": [{"source": "PARCEL_ID", "name": "PID"}],
                    "where": {"field": "PARCEL_ID", "op": "=", "value": "ZD-S001"},
                }}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertIs(result["verified"], True)
            self.assertIs(result["synthetic"], False)
            self.assertEqual(result["format"], "gpkg")
            self.assertEqual(result["featureCount"], 1)
            self.assertEqual(result["sourceFeatureCount"], 2)
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertEqual(result["output"]["crs"]["code"], 3857)
            self.assertEqual([item["name"] for item in result["fields"]], ["PID"])
            self.assertEqual(result["attributeFilter"]["value"], "ZD-S001")
            self.assertEqual(result["fieldMap"], [
                {"source": "PARCEL_ID", "name": "PID", "type": "String"}])
            self.assertIn("不支持多条件", result["limitations"])
            self.assertIn("等值筛选", task["presentation"]["html"])
            self.assertIn("已回读", task["presentation"]["html"])
            self.assertEqual(self.props(gpkg_target, "投影坐标测试宗地"), [{"PID": "ZD-S001"}])
            self.assertEqual(SHP.stat().st_mtime_ns, before)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"])[0], 404)
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(SHP), "layer": "投影坐标测试宗地",
                    "name": gpkg_name, "format": "gpkg",
                    "fields": [{"source": "PARCEL_ID", "name": "PID"}],
                    "where": {"field": "PARCEL_ID", "op": "=", "value": "ZD-S001"},
                }}, token)
            self.assertEqual(code, 409, again)

            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(SHP), "layer": "投影坐标测试宗地",
                    "name": geo_name,
                    "fields": [{"source": "PARCEL_ID", "name": "PID"},
                               {"source": "AREA_M2", "name": "AREA"}],
                    "where": {"field": "AREA_M2", "op": "=", "value": "10000.0"},
                }}, token)
            self.assertEqual(code, 202, body)
            geo_task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(geo_task["status"], "completed", geo_task)
            geo = geo_task["result"]
            self.assertEqual(geo["format"], "geojson")
            self.assertEqual(geo["crs"], "EPSG:4326")
            self.assertEqual(geo["featureCount"], 2)
            self.assertEqual(sorted(item["name"] for item in geo["fields"]), ["AREA", "PID"])
            stored = json.loads(geo_target.read_text(encoding="utf-8"))
            self.assertEqual(
                sorted((item["properties"].get("PID"), item["properties"].get("AREA"))
                       for item in stored["features"]),
                [("ZD-S001", 10000.0), ("ZD-S002", 10000.0)])

            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(GPKG), "layer": "ControlPoints",
                    "name": point_name, "format": "gpkg",
                    "where": {"field": "等级", "op": "=", "value": "一等"},
                }}, token)
            self.assertEqual(code, 202, body)
            point_task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(point_task["status"], "completed", point_task)
            point = point_task["result"]
            self.assertIs(point["explicitFields"], False)
            self.assertNotIn("fieldMap", point)
            self.assertEqual(point["featureCount"], 1)
            self.assertEqual(point["sourceFeatureCount"], 3)
            self.assertEqual(point["crs"], "EPSG:4326")
            self.assertEqual(
                sorted(item["name"] for item in point["fields"]),
                ["名称", "等级", "编号"])
            self.assertEqual(self.props(point_target, "ControlPoints"), [
                {"编号": "PT-001", "名称": "样本控制点A", "等级": "一等"}])
            self.assertEqual(GPKG.stat().st_mtime_ns, gpkg_before)
        finally:
            self.purge(gpkg_target)
            self.purge(geo_target)
            self.purge(point_target)

    def test_dangerous_field_sql_and_path_are_rejected(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = str(SHP)
        layer = "投影坐标测试宗地"
        payloads = [
            {"path": source, "layer": layer, "name": "b084_bad.gpkg",
             "fields": [{"source": "PARCEL_ID\" OR \"1\"=\"1", "name": "PID"}]},
            {"path": source, "layer": layer, "name": "b084_bad.gpkg",
             "fields": [{"source": "PARCEL_ID", "name": "PID;DROP"}]},
            {"path": source, "layer": layer, "name": "b084_bad.gpkg",
             "where": {"field": "AREA_M2", "op": "=", "value": "1 OR 1=1"}},
            {"path": source, "layer": layer, "name": "b084_bad.gpkg",
             "where": {"field": "PARCEL_ID", "op": "=", "value": "' OR '1'='1", "and": "1=1"}},
            {"path": source, "layer": layer, "name": "..\\outside.gpkg",
             "fields": [{"source": "PARCEL_ID", "name": "PID"}]},
            {"path": source, "layer": layer, "name": "b084_bad.shp",
             "fields": [{"source": "PARCEL_ID", "name": "PID"}]},
        ]
        for payload in payloads:
            code, body = self.request(owner, "/api/tasks", "POST",
                                      {"kind": "vector_export", "params": payload}, token)
            self.assertEqual(code, 400, (payload, body))
            self.assertIn("error", body)
            self.assertFalse((WS / "b084_bad.gpkg").exists())
            self.assertFalse((WS / "b084_bad.shp").exists())

    def test_quoted_injection_matches_nothing_and_keeps_source(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        name = "b084_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before = SHP.stat().st_mtime_ns
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(SHP), "layer": "投影坐标测试宗地",
                    "name": name, "format": "gpkg",
                    "fields": [{"source": "PARCEL_ID", "name": "PID"}],
                    "where": {"field": "PARCEL_ID", "op": "=", "value": "' OR '1'='1"},
                }}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            self.assertEqual(task["result"]["featureCount"], 0)
            self.assertEqual(task["result"]["sourceFeatureCount"], 2)
            self.assertEqual(task["result"]["crs"], "EPSG:3857")
            self.assertEqual(self.props(target, "投影坐标测试宗地"), [])
            self.assertEqual(len(self.props(SHP, "投影坐标测试宗地")), 2)
            self.assertEqual(SHP.stat().st_mtime_ns, before)
        finally:
            self.purge(target)

    def test_cancel_cleans_partial_and_retry_uses_the_same_plan(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        name = "b084_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        bridge = mod.source_inspect.gdal_bridge
        original = bridge.run

        def aborted(program, *args, **kwargs):
            if program == "ogr2ogr.exe" and "-sql" in args:
                for arg in args:
                    text = str(arg)
                    if ".partial." in text:
                        Path(text).write_bytes(b"partial")
                        Path(text + "-wal").write_bytes(b"wal")
                raise bridge.GdalAborted("旧任务已取消")
            return original(program, *args, **kwargs)

        bridge.run = aborted
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_export",
                "params": {
                    "path": str(SHP), "layer": "投影坐标测试宗地",
                    "name": name, "format": "gpkg",
                    "fields": [{"source": "PARCEL_ID", "name": "PID"}],
                    "where": {"field": "PARCEL_ID", "op": "=", "value": "ZD-S001"},
                }}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".partial." in item.name])
        finally:
            bridge.run = original
            self.purge(target)
        try:
            code, retried = self.request(owner, "/api/tasks/" + task["id"] + "/retry",
                                         "POST", {}, token)
            self.assertEqual(code, 202, retried)
            done = self.wait_task(owner, retried["task"]["id"])
            self.assertEqual(done["status"], "completed", done)
            self.assertEqual(done["result"]["featureCount"], 1)
            self.assertEqual(done["result"]["fieldMap"][0]["name"], "PID")
            self.assertTrue(target.is_file())
        finally:
            self.purge(target)
