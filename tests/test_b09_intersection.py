"""B09-2 overlay intersection: real GDAL geometry, CRS lock, and B08 task center."""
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
spec = importlib.util.spec_from_file_location("geostudio_b09ix", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

import gdal_bridge
import gdal_runtime
import vector_intersection

WS = ROOT / "workspace"
SHP = WS / "投影坐标测试宗地.shp"
GPKG = WS / "多图层测试库.gpkg"
GDB = WS / "模拟文件地理数据库.gdb"
EVIDENCE = ROOT / "output" / "B09_2_geometry_evidence.json"
CASES = []


def box(x0, y0, x1, y1, props):
    ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    return {"type": "Feature", "properties": props,
            "geometry": {"type": "Polygon", "coordinates": [ring]}}


def shoelace(ring):
    origin_x, origin_y = float(ring[0][0]), float(ring[0][1])
    total = 0.0
    for index in range(len(ring) - 1):
        x1 = float(ring[index][0]) - origin_x
        y1 = float(ring[index][1]) - origin_y
        x2 = float(ring[index + 1][0]) - origin_x
        y2 = float(ring[index + 1][1]) - origin_y
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


def exterior(geometry):
    coords = geometry["coordinates"]
    if geometry["type"] == "MultiPolygon":
        return coords[0][0]
    if geometry["type"] == "Polygon":
        return coords[0]
    raise AssertionError(geometry["type"])


def canonical(ring):
    points = [(round(float(point[0]), 6), round(float(point[1]), 6)) for point in ring[:-1]]
    size = len(points)
    start = min(range(size), key=lambda index: points[index])
    forward = tuple(points[(start + index) % size] for index in range(size))
    backward = tuple(points[(start - index) % size] for index in range(size))
    return min(forward, backward)


class TestB09Intersection(unittest.TestCase):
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
        if CASES:
            EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
            EVIDENCE.write_text(json.dumps({
                "algorithm": vector_intersection.ALGORITHM,
                "engine": "GDAL/OGR",
                "operation": "intersection",
                "userSql": False,
                "reprojected": False,
                "cases": CASES,
            }, ensure_ascii=False, indent=2), encoding="utf-8")
        for item in WS.iterdir():
            name = item.name
            if name.startswith("b09ix_") or ".ix.partial.gpkg" in name or ".validity.geojson" in name:
                try:
                    if item.is_file() or item.is_symlink():
                        item.unlink()
                except OSError:
                    pass

    def client(self):
        jar = http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def request(self, client, path, method="GET", payload=None, headers=None, timeout=90):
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

    def wait_task(self, client, jid, timeout=90):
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
        path = Path(path)
        targets = [path, Path(str(path) + "-wal"), Path(str(path) + "-shm"), Path(str(path) + "-journal")]
        if path.suffix.lower() == ".shp":
            targets.extend(path.parent.glob(path.stem + ".*"))
        for extra in targets:
            try:
                if extra.exists() or extra.is_symlink():
                    extra.unlink()
            except OSError:
                pass

    def make_dataset(self, path, features, srs="EPSG:3857", geometry="POLYGON"):
        path = Path(path)
        self.purge(path)
        geo = path.with_name(path.stem + ".src.geojson")
        geo.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
        driver = "GPKG" if path.suffix.lower() == ".gpkg" else "ESRI Shapefile"
        try:
            gdal_bridge.run(
                "ogr2ogr.exe", "-f", driver, "-nln", path.stem, "-a_srs", srs,
                "-nlt", geometry, str(path), str(geo), timeout=60, limit=1024 * 1024)
        finally:
            geo.unlink(missing_ok=True)
        return path

    def direct_geojson(self, path, layer):
        return gdal_bridge.text_json(
            "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/",
            "-lco", "COORDINATE_PRECISION=15", str(path), layer,
            timeout=60, limit=4 * 1024 * 1024)

    def test_schema_rejects_sql_and_requires_two_layers(self):
        registry = mod.tool_registry
        cleaned = registry.validate("vector_intersection", {
            "path": str(SHP), "layer": "投影坐标测试宗地",
            "methodPath": str(GPKG), "methodLayer": "Parcels",
            "name": "ok.gpkg",
            "inputFields": [{"source": "PARCEL_ID"}],
        })
        self.assertEqual(cleaned["inputFields"], [{"source": "PARCEL_ID"}])
        self.assertNotIn("methodFields", cleaned)
        for payload in (
            {"path": str(SHP), "layer": "投影坐标测试宗地", "methodPath": str(GPKG),
             "methodLayer": "Parcels", "name": "ok.gpkg", "sql": "select 1"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "methodPath": str(GPKG),
             "methodLayer": "Parcels", "name": "ok.gpkg", "where": "1=1"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "name": "ok.gpkg"},
        ):
            with self.assertRaises(ValueError):
                registry.validate("vector_intersection", payload)
        self.assertEqual(vector_intersection.enforce_limits(100, 200), 20000)
        with self.assertRaises(ValueError):
            vector_intersection.enforce_limits(5001, 1)
        with self.assertRaises(ValueError):
            vector_intersection.enforce_limits(200, 200)
        with self.assertRaises(ValueError):
            vector_intersection.resolve_output("LineString", "LineString")

    def test_rectangle_overlap_is_exactly_100_square_metres(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09ix_left_" + uuid.uuid4().hex[:8] + ".shp"),
            [box(0, 0, 20, 10, {"CODE": "L", "MARK": "left"})])
        right = self.make_dataset(
            WS / ("b09ix_right_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(10, 0, 30, 10, {"CODE": "R", "MARK": "right"})])
        name = "b09ix_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before_left = left.stat().st_mtime_ns
        before_right = right.stat().st_mtime_ns
        try:
            code, denied = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}})
            self.assertEqual(code, 403, denied)
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertIs(result["synthetic"], False)
            self.assertIs(result["verified"], True)
            self.assertIs(result["readOnlySource"], True)
            self.assertIs(result["reprojected"], False)
            self.assertIs(result["userSql"], False)
            self.assertEqual(result["algorithm"], "gdal vector layer-algebra intersection")
            self.assertEqual(result["format"], "gpkg")
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertEqual(result["featureCount"], 1)
            self.assertIs(result["empty"], False)
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertEqual(result["output"]["crs"]["code"], 3857)
            self.assertEqual(result["horizontalUnit"], "metre")
            self.assertIs(result["assumedMetres"], False)
            self.assertAlmostEqual(result["areaSum"], 100.0, places=6)
            self.assertEqual(result["invalidCount"], 0)
            self.assertEqual(result["inputPrefix"], "a_")
            self.assertEqual(result["methodPrefix"], "b_")
            names = [item["name"] for item in result["fields"]]
            self.assertEqual(names, ["a_CODE", "a_MARK", "b_CODE", "b_MARK"])
            self.assertEqual(left.stat().st_mtime_ns, before_left)
            self.assertEqual(right.stat().st_mtime_ns, before_right)
            self.assertIn("相交", task["presentation"]["summary"])
            self.assertIn("空间参考", task["presentation"]["html"])
            disk = self.direct_geojson(target, "intersection")
            self.assertEqual(len(disk["features"]), 1)
            feature = disk["features"][0]
            self.assertEqual(feature["properties"]["a_CODE"], "L")
            self.assertEqual(feature["properties"]["b_CODE"], "R")
            ring = exterior(feature["geometry"])
            self.assertEqual(canonical(ring), canonical(
                [[10, 0], [10, 10], [20, 10], [20, 0], [10, 0]]))
            self.assertAlmostEqual(shoelace(ring), 100.0, places=6)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"])[0], 404)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"] + "/cancel", "POST", {},
                                          {"X-CSRF-Token": other_csrf})[0], 404)
            code, logs = self.request(
                owner, "/api/diagnostics/logs?component=python.tasks&task=" + task["id"] + "&size=50&page=1")
            self.assertEqual(code, 200, logs)
            codes = {item["code"] for item in logs["items"]}
            self.assertIn("TASK_COMPLETED", codes)
            self.assertIn("TASK_PROGRESS", codes)
            blob = json.dumps(logs["items"], ensure_ascii=False)
            self.assertNotIn(str(left), blob)
            self.assertNotIn(":\\", blob)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}}, token)
            self.assertEqual(code, 409, again)
            CASES.append({
                "name": "rectangle-100",
                "inputs": ["ESRI Shapefile Polygon EPSG:3857 (0,0)-(20,10)",
                           "GPKG Polygon EPSG:3857 (10,0)-(30,10)"],
                "featureCount": 1,
                "geometry": feature["geometry"]["type"],
                "crs": result["crs"],
                "horizontalUnit": result["horizontalUnit"],
                "areaSum": result["areaSum"],
                "shoelace": shoelace(ring),
                "coordinates": ring,
                "fields": names,
                "properties": feature["properties"],
                "sourceUnchanged": True,
            })
        finally:
            self.purge(left)
            self.purge(right)
            self.purge(target)

    def test_real_projected_shapefile_strip(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = self.direct_geojson(SHP, "投影坐标测试宗地")
        parcel = source["features"][0]
        ring = exterior(parcel["geometry"])
        xs = [point[0] for point in ring[:-1]]
        ys = [point[1] for point in ring[:-1]]
        xmin, xmax = min(xs), max(xs)
        ymin, ymax = min(ys), max(ys)
        strip = box(xmin, ymin, xmin + 10, ymax, {"CODE": "STRIP"})
        method = self.make_dataset(WS / ("b09ix_strip_" + uuid.uuid4().hex[:8] + ".gpkg"), [strip])
        name = "b09ix_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before = SHP.stat().st_mtime_ns
        expected = 10.0 * (ymax - ymin)
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "methodPath": str(method), "methodLayer": method.stem,
                           "name": name,
                           "inputFields": [{"source": "PARCEL_ID"}]}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["featureCount"], 1)
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertAlmostEqual(result["areaSum"], expected, places=4)
            names = [item["name"] for item in result["fields"]]
            self.assertIn("a_PARCEL_ID", names)
            self.assertNotIn("a_AREA_M2", names)
            self.assertIn("b_CODE", names)
            self.assertEqual(SHP.stat().st_mtime_ns, before)
            disk = self.direct_geojson(target, "intersection")
            got = exterior(disk["features"][0]["geometry"])
            self.assertAlmostEqual(shoelace(got), expected, places=4)
            self.assertEqual(disk["features"][0]["properties"]["a_PARCEL_ID"], parcel["properties"]["PARCEL_ID"])
            CASES.append({
                "name": "real-shp-strip",
                "inputs": ["投影坐标测试宗地.shp", method.name],
                "featureCount": result["featureCount"],
                "crs": result["crs"],
                "areaSum": result["areaSum"],
                "expectedArea": expected,
                "shoelace": shoelace(got),
                "coordinates": got,
                "fields": names,
                "parcel": parcel["properties"]["PARCEL_ID"],
            })
        finally:
            self.purge(method)
            self.purge(target)

    def test_boundary_touch_and_disjoint_are_legal_empty_packages(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09ix_base_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 20, 10, {"CODE": "L"})])
        touch = self.make_dataset(
            WS / ("b09ix_touch_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(20, 0, 30, 10, {"CODE": "T"})])
        far = self.make_dataset(
            WS / ("b09ix_far_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(100, 100, 110, 110, {"CODE": "F"})])
        touch_out = WS / ("b09ix_" + uuid.uuid4().hex[:10] + ".gpkg")
        far_out = WS / ("b09ix_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            for method, target, label in ((touch, touch_out, "boundary-touch"), (far, far_out, "disjoint")):
                code, body = self.request(owner, "/api/tasks", "POST", {
                    "kind": "vector_intersection",
                    "params": {"path": str(left), "layer": left.stem,
                               "methodPath": str(method), "methodLayer": method.stem,
                               "name": target.name}}, token)
                self.assertEqual(code, 202, body)
                task = self.wait_task(owner, body["task"]["id"])
                self.assertEqual(task["status"], "completed", task)
                result = task["result"]
                self.assertEqual(result["featureCount"], 0, task)
                self.assertIs(result["empty"], True)
                self.assertEqual(result["geometry"], "MultiPolygon")
                self.assertEqual(result["areaSum"], 0)
                self.assertEqual(result["invalidCount"], 0)
                self.assertTrue(target.is_file())
                disk = self.direct_geojson(target, "intersection")
                self.assertEqual(disk["features"], [])
                CASES.append({
                    "name": label,
                    "featureCount": 0,
                    "geometry": result["geometry"],
                    "crs": result["crs"],
                    "areaSum": 0,
                    "legalEmpty": True,
                })
        finally:
            for path in (left, touch, far, touch_out, far_out):
                self.purge(path)

    def test_rejects_crs_mismatch_invalid_geometry_and_line_line(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        gdb_before = vector_intersection._source_stamp(GDB)
        code, body = self.request(owner, "/api/tasks", "POST", {
            "kind": "vector_intersection",
            "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                       "methodPath": str(GPKG), "methodLayer": "Parcels",
                       "name": "b09ix_crs.gpkg"}}, token)
        self.assertEqual(code, 400, body)
        self.assertIn("空间参考不一致", body["error"])
        self.assertFalse((WS / "b09ix_crs.gpkg").exists())
        self.assertEqual(vector_intersection._source_stamp(GDB), gdb_before)
        bad_geo = {
            "type": "Feature",
            "properties": {"CODE": "BAD"},
            "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [10, 10], [0, 10], [10, 0], [0, 0]]]},
        }
        bad = self.make_dataset(WS / ("b09ix_bad_" + uuid.uuid4().hex[:8] + ".gpkg"), [bad_geo])
        good = self.make_dataset(
            WS / ("b09ix_good_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 5, 5, {"CODE": "G"})])
        bad_out = WS / ("b09ix_" + uuid.uuid4().hex[:10] + ".gpkg")
        line_a = WS / ("b09ix_la_" + uuid.uuid4().hex[:8] + ".gpkg")
        line_b = WS / ("b09ix_lb_" + uuid.uuid4().hex[:8] + ".gpkg")
        try:
            before_bad = bad.stat().st_mtime_ns
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(bad), "layer": bad.stem,
                           "methodPath": str(good), "methodLayer": good.stem,
                           "name": bad_out.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("无效几何", task["error"])
            self.assertFalse(bad_out.exists())
            self.assertEqual(bad.stat().st_mtime_ns, before_bad)
            self.assertFalse([item for item in WS.iterdir() if ".ix.partial.gpkg" in item.name])
            for path, coords in (
                (line_a, [[0, 0], [10, 10]]),
                (line_b, [[0, 10], [10, 0]]),
            ):
                geo = path.with_suffix(".src.geojson")
                geo.write_text(json.dumps({"type": "FeatureCollection", "features": [{
                    "type": "Feature", "properties": {"CODE": "L"},
                    "geometry": {"type": "LineString", "coordinates": coords},
                }]}), encoding="utf-8")
                gdal_bridge.run(
                    "ogr2ogr.exe", "-f", "GPKG", "-nln", path.stem, "-a_srs", "EPSG:3857",
                    "-nlt", "LINESTRING", str(path), str(geo), timeout=60, limit=1024 * 1024)
                geo.unlink(missing_ok=True)
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(line_a), "layer": line_a.stem,
                           "methodPath": str(line_b), "methodLayer": line_b.stem,
                           "name": "b09ix_lines.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertIn("明确拒绝", body["error"])
            self.assertFalse((WS / "b09ix_lines.gpkg").exists())
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(good), "layer": good.stem,
                           "methodPath": str(good), "methodLayer": good.stem,
                           "name": "..\\outside.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertFalse((ROOT / "outside.gpkg").exists())
            for unsafe_name in ("b09ix_out.shp", "b09ix_out.gdb"):
                code, body = self.request(owner, "/api/tasks", "POST", {
                    "kind": "vector_intersection",
                    "params": {"path": str(good), "layer": good.stem,
                               "methodPath": str(good), "methodLayer": good.stem,
                               "name": unsafe_name}}, token)
                self.assertEqual(code, 400, (unsafe_name, body))
                self.assertFalse((WS / unsafe_name).exists())
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            self.assertEqual(vector_intersection._source_stamp(GDB), gdb_before)
        finally:
            for path in (bad, good, bad_out, line_a, line_b):
                self.purge(path)

    def test_pair_limit_rejects_before_algebra(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09ix_lim_a_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 2, 2, {"CODE": "A"})])
        right = self.make_dataset(
            WS / ("b09ix_lim_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(1, 1, 3, 3, {"CODE": "B"})])
        called = []
        original_summary = vector_intersection._summary
        original_run = gdal_bridge.run

        def inflated(path, cancel=None):
            payload = json.loads(json.dumps(original_summary(path, cancel)))
            for layer in payload.get("layers") or []:
                if layer.get("name") in (left.stem, right.stem):
                    layer["featureCount"] = 200
            return payload

        def spy(program, *args, **kwargs):
            if program == "gdal.exe" and "layer-algebra" in args:
                called.append(True)
            return original_run(program, *args, **kwargs)

        vector_intersection._summary = inflated
        gdal_bridge.run = spy
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": "b09ix_pairs.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertIn("25000", body["error"])
            self.assertEqual(called, [])
            self.assertFalse((WS / "b09ix_pairs.gpkg").exists())
        finally:
            vector_intersection._summary = original_summary
            gdal_bridge.run = original_run
            self.purge(left)
            self.purge(right)

    def test_line_polygon_intersection_keeps_the_clipped_segment(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        line = WS / ("b09ix_seg_" + uuid.uuid4().hex[:8] + ".gpkg")
        poly = self.make_dataset(
            WS / ("b09ix_poly_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 20, 10, {"CODE": "P"})])
        geo = line.with_suffix(".src.geojson")
        geo.write_text(json.dumps({"type": "FeatureCollection", "features": [{
            "type": "Feature", "properties": {"CODE": "S"},
            "geometry": {"type": "LineString", "coordinates": [[5, -5], [5, 15]]},
        }]}), encoding="utf-8")
        gdal_bridge.run(
            "ogr2ogr.exe", "-f", "GPKG", "-nln", line.stem, "-a_srs", "EPSG:3857",
            "-nlt", "LINESTRING", str(line), str(geo), timeout=60, limit=1024 * 1024)
        geo.unlink(missing_ok=True)
        target = WS / ("b09ix_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(line), "layer": line.stem,
                           "methodPath": str(poly), "methodLayer": poly.stem,
                           "name": target.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["geometry"], "MultiLineString")
            self.assertEqual(result["featureCount"], 1)
            self.assertAlmostEqual(result["lengthSum"], 10.0, places=6)
            disk = self.direct_geojson(target, "intersection")
            line_coords = disk["features"][0]["geometry"]["coordinates"][0]
            self.assertEqual(canonical(line_coords + [line_coords[0]]), canonical(
                [[5, 0], [5, 10], [5, 0]]))
            CASES.append({
                "name": "line-polygon",
                "geometry": result["geometry"],
                "featureCount": 1,
                "lengthSum": result["lengthSum"],
                "coordinates": line_coords,
                "crs": result["crs"],
            })
        finally:
            self.purge(line)
            self.purge(poly)
            self.purge(target)

    def test_cancel_and_failure_remove_partials_and_release_slots(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09ix_c_a_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 4, 4, {"CODE": "A"})])
        right = self.make_dataset(
            WS / ("b09ix_c_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(1, 1, 5, 5, {"CODE": "B"})])
        name = "b09ix_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        bridge = gdal_bridge
        original = bridge.run
        started = threading.Event()

        def aborted(program, *args, **kwargs):
            if program == "gdal.exe" and "layer-algebra" in args:
                started.set()
                deadline = time.monotonic() + 12
                while time.monotonic() < deadline:
                    with mod.TASKS.lock:
                        flags = [flag for jid, flag in mod.TASKS.flags.items()
                                 if mod.TASKS.jobs.get(jid, {}).get("kind") == "vector_intersection"]
                    if any(flag.is_set() for flag in flags):
                        for arg in args:
                            text = str(arg)
                            if text.endswith(".ix.partial.gpkg"):
                                Path(text).write_bytes(b"partial")
                                Path(text + "-wal").write_bytes(b"wal")
                        raise bridge.GdalAborted("旧任务已取消")
                    time.sleep(0.02)
                raise TimeoutError("取消信号没有到达相交")
            return original(program, *args, **kwargs)

        bridge.run = aborted
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            self.assertTrue(started.wait(12))
            jid = body["task"]["id"]
            code, cancelled = self.request(owner, "/api/tasks/" + jid + "/cancel", "POST", {}, token)
            self.assertEqual(code, 200, cancelled)
            task = self.wait_task(owner, jid)
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".ix.partial.gpkg" in item.name])
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)

        def failed(program, *args, **kwargs):
            if program == "gdal.exe" and "layer-algebra" in args:
                for arg in args:
                    text = str(arg)
                    if text.endswith(".ix.partial.gpkg"):
                        Path(text).write_bytes(b"partial")
                raise ValueError("模拟相交失败")
            return original(program, *args, **kwargs)

        bridge.run = failed
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("模拟相交失败", task["error"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".ix.partial.gpkg" in item.name])
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)
            self.purge(left)
            self.purge(right)
            for stale in list(WS.iterdir()):
                if ".ix.partial.gpkg" in stale.name or ".validity.geojson" in stale.name:
                    stale.unlink(missing_ok=True)

    def test_same_crs_gdb_stays_readonly(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        before = vector_intersection._source_stamp(GDB)
        name = "b09ix_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_intersection",
                "params": {"path": str(GDB), "layer": "Parcels",
                           "methodPath": str(GPKG), "methodLayer": "Parcels",
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"], timeout=120)
            self.assertIn(task["status"], ("completed", "failed"), task)
            if task["status"] == "completed":
                self.assertEqual(task["result"]["format"], "gpkg")
                self.assertIs(task["result"]["reprojected"], False)
                self.assertEqual(task["result"]["crs"], "EPSG:4326")
                self.assertFalse(str(target).startswith(str(GDB)))
            self.assertEqual(vector_intersection._source_stamp(GDB), before)
            self.assertFalse(any(item.suffix.lower() == ".gpkg" for item in GDB.rglob("*")))
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            self.purge(target)


if __name__ == "__main__":
    unittest.main()
