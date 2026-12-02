"""B09-3 polygon clip: real GDAL layer-algebra, CRS lock, and B08 task center."""
from __future__ import annotations

import hashlib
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
spec = importlib.util.spec_from_file_location("geostudio_b09clip", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

import gdal_bridge
import gdal_runtime
import vector_clip

WS = ROOT / "workspace"
SHP = WS / "投影坐标测试宗地.shp"
GPKG = WS / "多图层测试库.gpkg"
GDB = WS / "模拟文件地理数据库.gdb"
EVIDENCE = ROOT / "output" / "B09_3_geometry_evidence.json"
CHECKPOINT = ROOT / "output" / "B09_3_checkpoint.json"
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


def file_hash(path):
    path = Path(path)
    if path.suffix.lower() == ".shp":
        files = sorted(item for item in path.parent.glob(path.stem + ".*") if item.is_file())
    elif path.is_dir():
        files = sorted(item for item in path.rglob("*") if item.is_file())
    else:
        files = [path]
    digest = hashlib.sha256()
    for item in files:
        digest.update(item.name.casefold().encode("utf-8"))
        digest.update(item.read_bytes())
    return digest.hexdigest()


class TestB09Clip(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = mod.ThreadingHTTPServer(("127.0.0.1", 0), mod.App)
        mod.PORT = cls.server.server_address[1]
        cls.root = "http://127.0.0.1:" + str(mod.PORT)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        raw = gdal_bridge.run("gdal.exe", "--version", timeout=20, limit=4096)
        cls.gdal_version = raw.decode("utf-8", errors="replace").strip()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
        EVIDENCE.write_text(json.dumps({
            "algorithm": vector_clip.ALGORITHM,
            "engine": "GDAL/OGR",
            "gdalVersion": cls.gdal_version,
            "operation": "clip",
            "userSql": False,
            "reprojected": False,
            "squareDegreesAsSquareMetres": False,
            "cases": CASES,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        CHECKPOINT.write_text(json.dumps({
            "task": "T-0080",
            "algorithm": vector_clip.ALGORITHM,
            "gdalVersion": cls.gdal_version,
            "argv": [
                "vector", "layer-algebra", "clip",
                "--input", "--method", "--output",
                "--input-layer", "--method-layer", "--output-layer", "clip",
                "--output-format", "GPKG", "--geometry-type",
                "--all-input-field|--input-field|--no-input-field",
                "--no-method-field", "--quiet",
            ],
            "forbidden": list(vector_clip._FORBIDDEN_ARGV),
            "maskMustBePolygon": True,
            "maskFieldsCopied": False,
            "limits": {"features": 5000, "pairs": 25000, "outputBytes": 64 * 1024 * 1024},
            "cases": [item.get("name") for item in CASES],
            "evidence": "output/B09_3_geometry_evidence.json",
            "extensionsManifest": "missing",
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        for item in WS.iterdir():
            name = item.name
            if name.startswith("b09clip_") or ".clip.partial.gpkg" in name or ".validity.geojson" in name:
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

    def test_schema_rejects_sql_and_requires_a_mask(self):
        registry = mod.tool_registry
        cleaned = registry.validate("vector_clip", {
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
            {"path": str(SHP), "layer": "投影坐标测试宗地", "methodPath": str(GPKG),
             "methodLayer": "Parcels", "name": "ok.gpkg", "--sql": "select 1"},
            {"path": str(SHP), "layer": "投影坐标测试宗地", "name": "ok.gpkg"},
        ):
            with self.assertRaises(ValueError):
                registry.validate("vector_clip", payload)
        self.assertEqual(vector_clip.enforce_limits(100, 200), 20000)
        with self.assertRaises(ValueError):
            vector_clip.enforce_limits(5001, 1)
        with self.assertRaises(ValueError):
            vector_clip.enforce_limits(200, 200)
        with self.assertRaises(ValueError):
            vector_clip._family("LineString", "mask")
        family, (gdal_type, accepted) = vector_clip.resolve_output("LineString")
        self.assertEqual((family, gdal_type), ("line", "MULTILINESTRING"))
        self.assertIn("LineString", accepted)
        facts = {
            "source": Path("left.gpkg"),
            "method": Path("mask.gpkg"),
            "layer": "left",
            "methodLayer": "mask",
            "gdalType": "MULTIPOLYGON",
            "left": {"fields": [{"name": "CODE"}]},
            "plan": [{"side": "input", "source": "CODE", "name": "CODE"}],
        }
        args = vector_clip._algebra_args(facts, Path("out.gpkg"))
        self.assertEqual(args[:3], ["vector", "layer-algebra", "clip"])
        self.assertIn("--no-method-field", args)
        self.assertNotIn("--method-field", args)
        self.assertNotIn("--all-method-field", args)
        self.assertNotIn("--input-prefix", args)
        self.assertNotIn("-sql", args)
        self.assertNotIn("--t_srs", args)
        for banned in vector_clip._FORBIDDEN_ARGV:
            self.assertNotIn(banned, args)

    def test_rectangle_clip_is_exactly_100_square_metres(self):
        owner, csrf = self.auth()
        other, other_csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09clip_left_" + uuid.uuid4().hex[:8] + ".shp"),
            [box(0, 0, 20, 10, {"CODE": "L", "MARK": "left"})])
        right = self.make_dataset(
            WS / ("b09clip_mask_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(10, 0, 20, 10, {"CODE": "R", "MARK": "mask"})])
        name = "b09clip_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before_left = file_hash(left)
        before_right = file_hash(right)
        recorded = []
        original = gdal_bridge.run

        def spy(program, *args, **kwargs):
            if program == "gdal.exe" and len(args) >= 3 and args[:3] == ("vector", "layer-algebra", "clip"):
                recorded.append([item for item in args if str(item).startswith("-") or item in ("vector", "layer-algebra", "clip", "GPKG", "MULTIPOLYGON")])
            return original(program, *args, **kwargs)

        gdal_bridge.run = spy
        try:
            code, denied = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}})
            self.assertEqual(code, 403, denied)
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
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
            self.assertIs(result["maskFieldsCopied"], False)
            self.assertIs(result["assumedMetres"], False)
            self.assertIs(result["squareDegreesAsSquareMetres"], False)
            self.assertEqual(result["algorithm"], "gdal vector layer-algebra clip")
            self.assertEqual(result["format"], "gpkg")
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertEqual(result["featureCount"], 1)
            self.assertIs(result["empty"], False)
            self.assertEqual(result["crs"], "EPSG:3857")
            self.assertEqual(result["output"]["crs"]["code"], 3857)
            self.assertEqual(result["horizontalUnit"], "metre")
            self.assertEqual(result["areaUnit"], "square metre")
            self.assertAlmostEqual(result["areaSum"], 100.0, places=6)
            self.assertEqual(result["extent"], {"minX": 10.0, "minY": 0.0, "maxX": 20.0, "maxY": 10.0})
            self.assertEqual(result["invalidCount"], 0)
            names = [item["name"] for item in result["fields"]]
            self.assertEqual(names, ["CODE", "MARK"])
            self.assertEqual(file_hash(left), before_left)
            self.assertEqual(file_hash(right), before_right)
            self.assertIn("裁剪", task["presentation"]["summary"])
            self.assertIn("平方米", task["presentation"]["html"])
            self.assertNotIn("平方度", task["presentation"]["html"])
            disk = self.direct_geojson(target, "clip")
            self.assertEqual(len(disk["features"]), 1)
            feature = disk["features"][0]
            self.assertEqual(feature["properties"]["CODE"], "L")
            self.assertEqual(feature["properties"]["MARK"], "left")
            self.assertNotEqual(feature["properties"].get("MARK"), "mask")
            ring = exterior(feature["geometry"])
            self.assertEqual(canonical(ring), canonical(
                [[10, 0], [10, 10], [20, 10], [20, 0], [10, 0]]))
            self.assertAlmostEqual(shoelace(ring), 100.0, places=6)
            self.assertTrue(recorded)
            self.assertIn("--no-method-field", recorded[0])
            self.assertNotIn("--sql", recorded[0])
            self.assertNotIn("--t_srs", recorded[0])
            self.assertNotIn("--overwrite", recorded[0])
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"])[0], 404)
            self.assertEqual(self.request(other, "/api/tasks/" + task["id"] + "/cancel", "POST", {},
                                          {"X-CSRF-Token": other_csrf})[0], 404)
            code, logs = self.request(
                owner, "/api/diagnostics/logs?component=python.tasks&task=" + task["id"] + "&size=50&page=1")
            self.assertEqual(code, 200, logs)
            codes = {item["code"] for item in logs["items"]}
            self.assertIn("TASK_COMPLETED", codes)
            blob = json.dumps(logs["items"], ensure_ascii=False)
            self.assertNotIn(str(left), blob)
            self.assertNotIn(":\\", blob)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            code, again = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": name}}, token)
            self.assertEqual(code, 409, again)
            CASES.append({
                "name": "rectangle-100",
                "inputs": ["ESRI Shapefile Polygon EPSG:3857 (0,0)-(20,10)",
                           "GPKG Polygon EPSG:3857 (10,0)-(20,10)"],
                "featureCount": 1,
                "geometry": feature["geometry"]["type"],
                "crs": result["crs"],
                "areaUnit": result["areaUnit"],
                "areaSum": result["areaSum"],
                "extent": result["extent"],
                "shoelace": shoelace(ring),
                "coordinates": ring,
                "fields": names,
                "properties": feature["properties"],
                "argvFlags": recorded[0],
                "sourceHashUnchanged": True,
            })
        finally:
            gdal_bridge.run = original
            self.purge(left)
            self.purge(right)
            self.purge(target)

    def test_line_clip_length_is_10_and_point_inside_is_kept(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        mask = self.make_dataset(
            WS / ("b09clip_poly_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 10, 10, {"CODE": "P", "SECRET": "mask"})])
        line = WS / ("b09clip_seg_" + uuid.uuid4().hex[:8] + ".gpkg")
        points = WS / ("b09clip_pts_" + uuid.uuid4().hex[:8] + ".gpkg")
        geo = line.with_suffix(".src.geojson")
        geo.write_text(json.dumps({"type": "FeatureCollection", "features": [{
            "type": "Feature", "properties": {"CODE": "S"},
            "geometry": {"type": "LineString", "coordinates": [[0, 5], [20, 5]]},
        }]}), encoding="utf-8")
        gdal_bridge.run(
            "ogr2ogr.exe", "-f", "GPKG", "-nln", line.stem, "-a_srs", "EPSG:3857",
            "-nlt", "LINESTRING", str(line), str(geo), timeout=60, limit=1024 * 1024)
        geo.unlink(missing_ok=True)
        geo = points.with_suffix(".src.geojson")
        geo.write_text(json.dumps({"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": {"CODE": "IN"},
             "geometry": {"type": "Point", "coordinates": [5, 5]}},
            {"type": "Feature", "properties": {"CODE": "OUT"},
             "geometry": {"type": "Point", "coordinates": [50, 50]}},
        ]}), encoding="utf-8")
        gdal_bridge.run(
            "ogr2ogr.exe", "-f", "GPKG", "-nln", points.stem, "-a_srs", "EPSG:3857",
            "-nlt", "POINT", str(points), str(geo), timeout=60, limit=1024 * 1024)
        geo.unlink(missing_ok=True)
        line_out = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        point_out = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(line), "layer": line.stem,
                           "methodPath": str(mask), "methodLayer": mask.stem,
                           "name": line_out.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["geometry"], "MultiLineString")
            self.assertEqual(result["featureCount"], 1)
            self.assertAlmostEqual(result["lengthSum"], 10.0, places=6)
            self.assertEqual(result["lengthUnit"], "metre")
            self.assertIsNone(result["areaSum"])
            self.assertEqual(result["extent"]["minX"], 0.0)
            self.assertEqual(result["extent"]["maxX"], 10.0)
            names = [item["name"] for item in result["fields"]]
            self.assertEqual(names, ["CODE"])
            self.assertNotIn("SECRET", names)
            disk = self.direct_geojson(line_out, "clip")
            line_coords = disk["features"][0]["geometry"]["coordinates"][0]
            self.assertEqual(disk["features"][0]["properties"]["CODE"], "S")
            self.assertNotIn("SECRET", disk["features"][0]["properties"])
            CASES.append({
                "name": "line-10",
                "geometry": result["geometry"],
                "featureCount": 1,
                "lengthSum": result["lengthSum"],
                "lengthUnit": result["lengthUnit"],
                "extent": result["extent"],
                "coordinates": line_coords,
                "crs": result["crs"],
                "fields": names,
            })
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(points), "layer": points.stem,
                           "methodPath": str(mask), "methodLayer": mask.stem,
                           "name": point_out.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["featureCount"], 1)
            self.assertIn(result["geometry"], ("Point", "MultiPoint"))
            self.assertIsNone(result["areaSum"])
            self.assertEqual(result["extent"], {"minX": 5.0, "minY": 5.0, "maxX": 5.0, "maxY": 5.0})
            disk = self.direct_geojson(point_out, "clip")
            self.assertEqual(len(disk["features"]), 1)
            self.assertEqual(disk["features"][0]["properties"]["CODE"], "IN")
            CASES.append({
                "name": "point-inside",
                "geometry": result["geometry"],
                "featureCount": 1,
                "extent": result["extent"],
                "properties": disk["features"][0]["properties"],
                "crs": result["crs"],
            })
        finally:
            for path in (mask, line, points, line_out, point_out):
                self.purge(path)

    def test_disjoint_clip_is_a_legal_empty_geopackage(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09clip_base_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 20, 10, {"CODE": "L"})])
        far = self.make_dataset(
            WS / ("b09clip_far_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(100, 100, 110, 110, {"CODE": "F", "SECRET": "no"})])
        target = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(far), "methodLayer": far.stem,
                           "name": target.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["featureCount"], 0, task)
            self.assertIs(result["empty"], True)
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertEqual(result["areaSum"], 0)
            self.assertIsNone(result["extent"])
            self.assertEqual(result["invalidCount"], 0)
            self.assertTrue(target.is_file())
            disk = self.direct_geojson(target, "clip")
            self.assertEqual(disk["features"], [])
            CASES.append({
                "name": "disjoint-empty",
                "featureCount": 0,
                "geometry": result["geometry"],
                "crs": result["crs"],
                "areaSum": 0,
                "extent": None,
                "legalEmpty": True,
            })
        finally:
            for path in (left, far, target):
                self.purge(path)

    def test_shared_edge_is_a_legal_empty_geopackage(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09clip_edge_a_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 10, 10, {"CODE": "L"})])
        right = self.make_dataset(
            WS / ("b09clip_edge_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(10, 0, 20, 10, {"CODE": "R"})])
        target = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": target.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task.get("error"))
            result = task["result"]
            self.assertEqual(result["featureCount"], 0)
            self.assertEqual(result["areaSum"], 0)
            self.assertIsNone(result["extent"])
            self.assertEqual(result["geometry"], "MultiPolygon")
            self.assertTrue(target.is_file())
            disk = self.direct_geojson(target, "clip")
            self.assertEqual(disk["features"], [])
        finally:
            for path in (left, right, target):
                self.purge(path)

    def test_geographic_area_stays_square_degrees(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09clip_geo_a_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 2, 2, {"CODE": "A"})], srs="EPSG:4326")
        right = self.make_dataset(
            WS / ("b09clip_geo_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 1, 2, {"CODE": "B"})], srs="EPSG:4326")
        target = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": target.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["crs"], "EPSG:4326")
            self.assertEqual(result["areaUnit"], "square degree")
            self.assertNotEqual(result["areaUnit"], "square metre")
            self.assertIs(result["assumedMetres"], False)
            self.assertIs(result["squareDegreesAsSquareMetres"], False)
            self.assertIs(result["reprojected"], False)
            self.assertAlmostEqual(result["areaSum"], 2.0, places=6)
            self.assertIn("平方度", task["presentation"]["html"])
            self.assertNotIn("平方米", task["presentation"]["html"])
            disk = self.direct_geojson(target, "clip")
            self.assertAlmostEqual(shoelace(exterior(disk["features"][0]["geometry"])), 2.0, places=6)
            CASES.append({
                "name": "geographic-square-degree",
                "crs": result["crs"],
                "areaUnit": result["areaUnit"],
                "areaSum": result["areaSum"],
                "extent": result["extent"],
                "squareDegreesAsSquareMetres": False,
            })
        finally:
            for path in (left, right, target):
                self.purge(path)

    def test_rejects_crs_mismatch_invalid_geometry_empty_mask_and_paths(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        shp_hash = file_hash(SHP)
        gdb_before = vector_clip._source_stamp(GDB)
        code, body = self.request(owner, "/api/tasks", "POST", {
            "kind": "vector_clip",
            "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                       "methodPath": str(GPKG), "methodLayer": "Parcels",
                       "name": "b09clip_crs.gpkg"}}, token)
        self.assertEqual(code, 400, body)
        self.assertIn("空间参考不一致", body["error"])
        self.assertFalse((WS / "b09clip_crs.gpkg").exists())
        self.assertEqual(file_hash(SHP), shp_hash)
        self.assertEqual(vector_clip._source_stamp(GDB), gdb_before)
        bad_geo = {
            "type": "Feature",
            "properties": {"CODE": "BAD"},
            "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [10, 10], [0, 10], [10, 0], [0, 0]]]},
        }
        bad = self.make_dataset(WS / ("b09clip_bad_" + uuid.uuid4().hex[:8] + ".gpkg"), [bad_geo])
        good = self.make_dataset(
            WS / ("b09clip_good_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 5, 5, {"CODE": "G"})])
        empty = self.make_dataset(WS / ("b09clip_empty_" + uuid.uuid4().hex[:8] + ".gpkg"), [])
        line_mask = WS / ("b09clip_lmask_" + uuid.uuid4().hex[:8] + ".gpkg")
        bad_out = WS / ("b09clip_" + uuid.uuid4().hex[:10] + ".gpkg")
        try:
            before_bad = file_hash(bad)
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(bad), "layer": bad.stem,
                           "methodPath": str(good), "methodLayer": good.stem,
                           "name": bad_out.name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("无效几何", task["error"])
            self.assertFalse(bad_out.exists())
            self.assertEqual(file_hash(bad), before_bad)
            self.assertFalse([item for item in WS.iterdir() if ".clip.partial.gpkg" in item.name])
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(good), "layer": good.stem,
                           "methodPath": str(empty), "methodLayer": empty.stem,
                           "name": "b09clip_empty_out.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertIn("没有要素", body["error"])
            self.assertFalse((WS / "b09clip_empty_out.gpkg").exists())
            geo = line_mask.with_suffix(".src.geojson")
            geo.write_text(json.dumps({"type": "FeatureCollection", "features": [{
                "type": "Feature", "properties": {"CODE": "L"},
                "geometry": {"type": "LineString", "coordinates": [[0, 0], [10, 0]]},
            }]}), encoding="utf-8")
            gdal_bridge.run(
                "ogr2ogr.exe", "-f", "GPKG", "-nln", line_mask.stem, "-a_srs", "EPSG:3857",
                "-nlt", "LINESTRING", str(line_mask), str(geo), timeout=60, limit=1024 * 1024)
            geo.unlink(missing_ok=True)
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(good), "layer": good.stem,
                           "methodPath": str(line_mask), "methodLayer": line_mask.stem,
                           "name": "b09clip_linemask.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertIn("Polygon", body["error"])
            self.assertFalse((WS / "b09clip_linemask.gpkg").exists())
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(good), "layer": good.stem,
                           "methodPath": str(good), "methodLayer": good.stem,
                           "name": "..\\outside.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertFalse((ROOT / "outside.gpkg").exists())
            for unsafe_name in ("b09clip_out.shp", "b09clip_out.gdb"):
                code, body = self.request(owner, "/api/tasks", "POST", {
                    "kind": "vector_clip",
                    "params": {"path": str(good), "layer": good.stem,
                               "methodPath": str(good), "methodLayer": good.stem,
                               "name": unsafe_name}}, token)
                self.assertEqual(code, 400, (unsafe_name, body))
                self.assertFalse((WS / unsafe_name).exists())
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(GDB), "layer": "Parcels",
                           "methodPath": str(GPKG), "methodLayer": "Parcels",
                           "name": "inside.gpkg", "parent": str(GDB)}}, token)
            self.assertEqual(code, 400, body)
            self.assertFalse(any(item.suffix.lower() == ".gpkg" for item in GDB.rglob("*")))
            self.assertEqual(vector_clip._source_stamp(GDB), gdb_before)
            self.assertEqual(file_hash(SHP), shp_hash)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            for path in (bad, good, empty, line_mask, bad_out):
                self.purge(path)

    def test_real_projected_shapefile_keeps_input_fields_and_hash(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        source = self.direct_geojson(SHP, "投影坐标测试宗地")
        parcel = source["features"][0]
        ring = exterior(parcel["geometry"])
        xs = [point[0] for point in ring[:-1]]
        ys = [point[1] for point in ring[:-1]]
        xmin, xmax = min(xs), max(xs)
        ymin, ymax = min(ys), max(ys)
        strip = box(xmin, ymin, xmin + 10, ymax, {"CODE": "STRIP", "SECRET": "mask"})
        method = self.make_dataset(WS / ("b09clip_strip_" + uuid.uuid4().hex[:8] + ".gpkg"), [strip])
        name = "b09clip_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        before = file_hash(SHP)
        expected = 10.0 * (ymax - ymin)
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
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
            self.assertEqual(result["areaUnit"], "square metre")
            self.assertAlmostEqual(result["areaSum"], expected, places=4)
            names = [item["name"] for item in result["fields"]]
            self.assertEqual(names, ["PARCEL_ID"])
            self.assertNotIn("SECRET", names)
            self.assertNotIn("CODE", names)
            self.assertEqual(file_hash(SHP), before)
            disk = self.direct_geojson(target, "clip")
            got = exterior(disk["features"][0]["geometry"])
            self.assertAlmostEqual(shoelace(got), expected, places=4)
            self.assertEqual(disk["features"][0]["properties"]["PARCEL_ID"], parcel["properties"]["PARCEL_ID"])
            self.assertNotIn("SECRET", disk["features"][0]["properties"])
            CASES.append({
                "name": "real-shp-strip",
                "inputs": ["投影坐标测试宗地.shp", method.name],
                "featureCount": result["featureCount"],
                "crs": result["crs"],
                "areaUnit": result["areaUnit"],
                "areaSum": result["areaSum"],
                "expectedArea": expected,
                "extent": result["extent"],
                "shoelace": shoelace(got),
                "fields": names,
                "sourceHash": before,
                "sourceHashUnchanged": True,
            })
        finally:
            self.purge(method)
            self.purge(target)

    def test_pair_limit_rejects_before_algebra(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        left = self.make_dataset(
            WS / ("b09clip_lim_a_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 2, 2, {"CODE": "A"})])
        right = self.make_dataset(
            WS / ("b09clip_lim_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(1, 1, 3, 3, {"CODE": "B"})])
        called = []
        original_summary = vector_clip._summary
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

        vector_clip._summary = inflated
        gdal_bridge.run = spy
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(left), "layer": left.stem,
                           "methodPath": str(right), "methodLayer": right.stem,
                           "name": "b09clip_pairs.gpkg"}}, token)
            self.assertEqual(code, 400, body)
            self.assertIn("25000", body["error"])
            self.assertEqual(called, [])
            self.assertFalse((WS / "b09clip_pairs.gpkg").exists())
        finally:
            vector_clip._summary = original_summary
            gdal_bridge.run = original_run
            self.purge(left)
            self.purge(right)

    def test_cancel_and_failure_remove_partials_and_release_slots(self):
        owner, csrf = self.auth()
        token = {"X-CSRF-Token": csrf}
        shp_hash = file_hash(SHP)
        mask = self.make_dataset(
            WS / ("b09clip_c_b_" + uuid.uuid4().hex[:8] + ".gpkg"),
            [box(0, 0, 10, 10, {"CODE": "B"})])
        name = "b09clip_" + uuid.uuid4().hex[:10] + ".gpkg"
        target = WS / name
        bridge = gdal_bridge
        original = bridge.run
        started = threading.Event()

        def aborted(program, *args, **kwargs):
            if program == "gdal.exe" and len(args) >= 3 and args[:3] == ("vector", "layer-algebra", "clip"):
                started.set()
                with gdal_runtime.BACKGROUND.slot():
                    deadline = time.monotonic() + 12
                    while time.monotonic() < deadline:
                        with mod.TASKS.lock:
                            flags = [flag for jid, flag in mod.TASKS.flags.items()
                                     if mod.TASKS.jobs.get(jid, {}).get("kind") == "vector_clip"]
                        if any(flag.is_set() for flag in flags):
                            for arg in args:
                                text = str(arg)
                                if text.endswith(".clip.partial.gpkg"):
                                    Path(text).write_bytes(b"partial")
                                    Path(text + "-wal").write_bytes(b"wal")
                            raise bridge.GdalAborted("旧任务已取消")
                        time.sleep(0.02)
                    raise TimeoutError("取消信号没有到达裁剪")
            return original(program, *args, **kwargs)

        bridge.run = aborted
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "methodPath": str(mask), "methodLayer": mask.stem,
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            self.assertTrue(started.wait(20))
            jid = body["task"]["id"]
            code, cancelled = self.request(owner, "/api/tasks/" + jid + "/cancel", "POST", {}, token)
            self.assertEqual(code, 200, cancelled)
            task = self.wait_task(owner, jid)
            self.assertEqual(task["status"], "cancelled", task)
            self.assertIsNone(task["result"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".clip.partial.gpkg" in item.name])
            self.assertEqual(file_hash(SHP), shp_hash)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)

        def failed(program, *args, **kwargs):
            if program == "gdal.exe" and len(args) >= 3 and args[:3] == ("vector", "layer-algebra", "clip"):
                for arg in args:
                    text = str(arg)
                    if text.endswith(".clip.partial.gpkg"):
                        Path(text).write_bytes(b"partial")
                raise ValueError("模拟裁剪失败")
            return original(program, *args, **kwargs)

        bridge.run = failed
        try:
            code, body = self.request(owner, "/api/tasks", "POST", {
                "kind": "vector_clip",
                "params": {"path": str(SHP), "layer": "投影坐标测试宗地",
                           "methodPath": str(mask), "methodLayer": mask.stem,
                           "name": name}}, token)
            self.assertEqual(code, 202, body)
            task = self.wait_task(owner, body["task"]["id"])
            self.assertEqual(task["status"], "failed", task)
            self.assertIn("模拟裁剪失败", task["error"])
            self.assertFalse(target.exists())
            self.assertFalse([item for item in WS.iterdir() if ".clip.partial.gpkg" in item.name])
            self.assertEqual(file_hash(SHP), shp_hash)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
        finally:
            bridge.run = original
            self.purge(target)
            self.purge(mask)
            for stale in list(WS.iterdir()):
                if ".clip.partial.gpkg" in stale.name or ".validity.geojson" in stale.name:
                    stale.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
