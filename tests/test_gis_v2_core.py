"""GeoWorkspace v2 C++/GDAL integration and dependency isolation regression.

Read-only fixture tests. Never imports code or binary dependencies from
C:/python_code. The whole suite may be run with stdlib unittest.
"""
from __future__ import annotations
import base64
import os
from pathlib import Path
import sys
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import gis_core_client as core
import gdal_bridge

SAMPLE = ROOT / "workspace" / "多图层测试库.gpkg"


def parse_varint(data: bytes, offset: int):
    value = 0
    shift = 0
    for _ in range(10):
        if offset >= len(data):
            raise AssertionError("Truncated protobuf varint")
        b = data[offset]
        offset += 1
        value |= (b & 127) << shift
        if not b & 128:
            return value, offset
        shift += 7
    raise AssertionError("Unterminated protobuf varint")


def proto_fields(data: bytes):
    offset = 0
    while offset < len(data):
        tag, offset = parse_varint(data, offset)
        field, wire = tag >> 3, tag & 7
        if wire == 0:
            value, offset = parse_varint(data, offset)
        elif wire == 2:
            length, offset = parse_varint(data, offset)
            value = data[offset:offset + length]
            if len(value) != length:
                raise AssertionError("Truncated protobuf field")
            offset += length
        else:
            raise AssertionError(f"Unexpected protobuf wire type {wire}")
        yield field, value


@unittest.skipUnless(core.EXE.is_file() and SAMPLE.is_file(),
                     "Independent C++ GIS Core and sample GeoPackage required")
class NativeGisCoreRegression(unittest.TestCase):
    def test_independent_gdal_runtime_not_python_code(self):
        self.assertTrue(gdal_bridge.available())
        self.assertTrue((core.GDAL / "bin" / "gdal.dll").is_file())
        self.assertTrue((core.GDAL / "include" / "gdal.h").is_file())
        self.assertTrue((core.GDAL / "lib" / "gdal_i.lib").is_file())
        self.assertEqual(core.GDAL.resolve(), gdal_bridge.GDAL_HOME.resolve())
        self.assertNotIn("python_code", str(core.GDAL).lower())
        self.assertNotIn("python_code", core.env()["PATH"].lower().split(os.pathsep)[0])
        self.assertTrue(core.EXE.resolve().is_relative_to(ROOT))

    def test_inherited_paths_cannot_resolve_reference_project_dependencies(self):
        from unittest.mock import patch
        reference = r"C:\\python_code\\ztgeo_desktop\\downloads\\gdal"
        with patch.dict(os.environ, {
            "PATH": reference + os.pathsep + r"C:\\Windows\\System32",
            "PYTHONPATH": reference,
            "QGIS_PREFIX_PATH": reference
        }):
            for e in (core.env(), gdal_bridge.environment()):
                self.assertNotIn("python_code", e.get("PATH","").lower())
                self.assertNotIn("python_code", e.get("PYTHONPATH","").lower())
                self.assertNotIn("python_code", e.get("QGIS_PREFIX_PATH","").lower())
                self.assertTrue(e["GDAL_DATA"].startswith(str(core.GDAL)))
                self.assertTrue(e["PROJ_DATA"].startswith(str(core.GDAL)))

    def test_native_process_and_driver(self):
        info = core.call("health")
        self.assertTrue(info["ok"])
        self.assertIn("3.12", info["gdal"])
        self.assertIn("C++", info["engine"])
        self.assertEqual(2, len(core.WORKERS))

    def test_layer_catalog(self):
        info = core.call("layers", path=str(SAMPLE))
        self.assertEqual("GPKG", info["driver"])
        layers = {p["name"]: p for p in info["layers"]}
        self.assertEqual(2, layers["Parcels"]["count"])
        self.assertEqual("polygon", layers["Parcels"]["kind"])
        self.assertEqual("EPSG:4326", layers["Parcels"]["crs"])
        self.assertEqual("point", layers["ControlPoints"]["kind"])

    def test_source_feature_preserves_full_geometry(self):
        record = core.call("feature", path=str(SAMPLE), layer="Parcels", fid=1)
        self.assertEqual(1, record["id"])
        self.assertEqual("Polygon", record["geometry"]["type"])
        self.assertEqual("ZD-S001", record["properties"]["PARCEL_ID"])
        self.assertEqual(5, len(record["geometry"]["coordinates"][0]))

    def test_batch_source_fid_envelopes_are_reprojected_without_geometry_payload(self):
        result = core.call("feature_envelopes", path=str(SAMPLE), layer="Parcels",
                           fids=[1, 2])
        self.assertEqual("EPSG:4326", result["crs"])
        self.assertEqual(0, result["missingGeometry"])
        self.assertEqual([1, 2], [row["id"] for row in result["features"]])
        for row in result["features"]:
            self.assertLess(row["minX"], row["maxX"])
            self.assertLess(row["minY"], row["maxY"])
            self.assertNotIn("geometry", row)

    def test_wgs84_ellipsoidal_measurement_contract_and_numbers(self):
        request_id,epoch=str(uuid.uuid4()),str(uuid.uuid4())
        equator=core.measure_geometry(
            {"type":"LineString","coordinates":[[0,0],[1,0]]},
            request_id=request_id,epoch=epoch)
        self.assertEqual("WGS84",equator["ellipsoid"])
        self.assertEqual(request_id,equator["requestId"])
        self.assertEqual(epoch,equator["epoch"])
        self.assertAlmostEqual(111319.490793, equator["lengthMeters"], places=3)
        self.assertAlmostEqual(equator["lengthMeters"],equator["perimeterMeters"],places=6)
        self.assertEqual(0,equator["areaSquareMeters"])
        square={"type":"Polygon","coordinates":[
            [[0,0],[1,0],[1,1],[0,1],[0,0]],
            [[.2,.2],[.2,.4],[.4,.4],[.4,.2],[.2,.2]]]}
        area=core.measure_geometry(square,request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()))
        self.assertGreater(area["areaSquareMeters"],1.1e10)
        self.assertLess(area["areaSquareMeters"],1.3e10)
        self.assertGreater(area["perimeterMeters"],4.4e5)
        self.assertEqual(10,area["vertexCount"])

    def test_measurement_rejects_unknown_crs_bad_fid_and_oversized_geometry(self):
        base={"type":"LineString","coordinates":[[0,0],[1,0]]}
        with self.assertRaises(ValueError):
            core.measure_geometry(base,request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()),crs="")
        with self.assertRaises(ValueError):
            core.measure_geometry(base,request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()),source_fid=True)
        with self.assertRaises(ValueError):
            core.measure_geometry({"type":"Point","coordinates":[181,0]},
                                  request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()))

    def test_mvt_binary_complete_and_stable_fid(self):
        # The point 118.775E, 32.054N lies on the known sample GPKG polygon.
        import math
        zoom = 15
        lon, lat = 118.7735, 32.0535
        x = int((lon + 180) / 360 * (1 << zoom))
        y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi)
                / 2 * (1 << zoom))
        row = core.call("tile", path=str(SAMPLE), layer="Parcels",
                        z=zoom, x=x, y=y)
        blob = base64.b64decode(row["contentBase64"], validate=True)
        self.assertEqual(row["bytes"], len(blob))
        layers = [value for field, value in proto_fields(blob) if field == 3]
        self.assertEqual(1, len(layers))
        layer_fields = list(proto_fields(layers[0]))
        self.assertIn((1, b"cadastre"), layer_fields)
        self.assertIn((5, 4096), layer_fields)
        self.assertIn((15, 2), layer_fields)
        features = [data for field, data in layer_fields if field == 2]
        self.assertGreater(len(features), 0)
        ids = [dict(proto_fields(item))[1] for item in features]
        self.assertIn(1, ids)

    def test_explicit_index_build_keeps_original_fid_and_source_mtime(self):
        original_mtime = SAMPLE.stat().st_mtime_ns
        result = core.call("index_build", path=str(SAMPLE),
                           layer="Parcels", force=True)
        self.assertTrue(result["ready"])
        self.assertEqual(2, result["indexedFeatures"])
        status = core.index_status(str(SAMPLE), "Parcels")
        self.assertTrue(status["ready"])
        self.assertEqual(2, status["indexedFeatures"])
        self.assertEqual(original_mtime, SAMPLE.stat().st_mtime_ns)

    def test_existing_unified_task_center_can_manage_native_index(self):
        from task_runtime import TaskManager
        import time
        manager = TaskManager()
        try:
            job = manager.start("native-regression-owner", "gis_index", [],
                                lambda *_: None, source=(str(SAMPLE),"Parcels"))
            deadline = time.monotonic() + 5
            while time.monotonic()<deadline:
                status = manager.public(job["id"], "native-regression-owner")
                if status["status"] in ("completed","failed","cancelled"):
                    break
                time.sleep(.05)
            self.assertEqual("completed", status["status"], status)
            self.assertEqual(100, status["progress"])
            self.assertIsNone(manager.public(job["id"],"other-owner"))
        finally:
            manager.executor.shutdown(wait=True)

    def test_session_token_isolation(self):
        a = core.register("regression-owner-a", str(SAMPLE), "Parcels")
        b = core.register("regression-owner-b", str(SAMPLE), "Parcels")
        try:
            self.assertNotEqual(a["id"], b["id"])
            self.assertEqual("Parcels", a["layer"]["name"])
            record = core.feature("regression-owner-a", a["id"], 1)
            self.assertEqual(1, record["id"])
            measured = core.measure_feature(
                "regression-owner-a", a["id"], 1,
                request_id=str(uuid.uuid4()), epoch=str(uuid.uuid4()))
            self.assertEqual(1, measured["sourceFid"])
            self.assertEqual("original-source-fid", measured["geometrySource"])
            self.assertEqual("EPSG:4326", measured["crs"])
            self.assertGreater(measured["areaSquareMeters"], 0)
            envelope = core.feature_envelopes("regression-owner-a", a["id"], [1])
            self.assertEqual(1, envelope["features"][0]["id"])
            with self.assertRaises(ValueError):
                core.feature_envelopes("regression-owner-a", b["id"], [1])
            for invalid in ([True], [-1], [2**53], [1.5], list(range(5001))):
                with self.assertRaises(ValueError):
                    core.feature_envelopes("regression-owner-a", a["id"], invalid)
            with self.assertRaises(ValueError):
                core.feature("regression-owner-a", b["id"], 1)
            with self.assertRaises(ValueError):
                core.measure_feature("regression-owner-a", a["id"], True,
                                     request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()))
            with self.assertRaises(ValueError):
                core.measure_feature("regression-owner-a", b["id"], 1,
                                     request_id=str(uuid.uuid4()),epoch=str(uuid.uuid4()))
        finally:
            core.remove_owner("regression-owner-a")
            core.remove_owner("regression-owner-b")

    def test_concurrent_tiles_share_one_native_computation(self):
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor
        from unittest.mock import patch
        owner="singleflight-regression"
        registration=core.register(owner,str(SAMPLE),"Parcels")
        zoom=15
        import math
        x=int((118.7735+180)/360*(1<<zoom))
        y=int((1-math.asinh(math.tan(math.radians(32.0535)))/math.pi)/2*(1<<zoom))
        real=core.call("tile",path=str(SAMPLE),layer="Parcels",z=zoom,x=x,y=y)
        core.clear_tile_cache(str(SAMPLE),"Parcels")
        count=0
        lock=threading.Lock()
        barrier=threading.Barrier(17,timeout=6)
        def fake_native(command,**kwargs):
            nonlocal count
            with lock:count+=1
            time.sleep(.25)
            return real
        def task():
            barrier.wait()
            return core.tile(owner,registration["id"],zoom,x,y)
        try:
            with patch.object(core,"call",side_effect=fake_native):
                with ThreadPoolExecutor(max_workers=16) as pool:
                    futures=[pool.submit(task) for _ in range(16)]
                    barrier.wait()
                    answers=[future.result(timeout=12) for future in futures]
            self.assertEqual(count,1)
            self.assertTrue(all(row==answers[0] for row in answers))
            self.assertFalse(core.TILE_INFLIGHT)
        finally:
            core.clear_tile_cache(str(SAMPLE),"Parcels")
            core.remove_owner(owner)

    def test_metadata_is_available_during_two_busy_tiles(self):
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor
        from unittest.mock import patch
        barrier=threading.Barrier(3,timeout=8)
        release=threading.Event()
        def occupy(payload,**kwargs):
            barrier.wait()
            if not release.wait(8):raise RuntimeError("tile release missed")
            return {"ok":True}
        try:
            with (patch.object(core.WORKERS[0],"call",side_effect=occupy),
                  patch.object(core.WORKERS[1],"call",side_effect=occupy)):
                with ThreadPoolExecutor(max_workers=2) as pool:
                    a=pool.submit(core.call,"tile")
                    b=pool.submit(core.call,"tile")
                    barrier.wait()
                    start=time.monotonic()
                    self.assertTrue(core.call("health")["ok"])
                    self.assertLess(time.monotonic()-start,3)
                    release.set()
                    self.assertTrue(a.result(timeout=8)["ok"])
                    self.assertTrue(b.result(timeout=8)["ok"])
        finally:
            release.set()
        self.assertEqual(core.TILE_AVAILABLE.qsize(),2)

    def test_source_read_only(self):
        before = SAMPLE.stat().st_mtime_ns
        core.call("feature", path=str(SAMPLE), layer="Parcels", fid=1)
        self.assertEqual(before, SAMPLE.stat().st_mtime_ns)

    def test_invalid_tile_coordinates_rejected(self):
        a = core.register("regression-bounds", str(SAMPLE), "Parcels")
        try:
            with self.assertRaises(ValueError):
                core.tile("regression-bounds", a["id"], 6, 65, 1)
            with self.assertRaises(ValueError):
                core.feature("regression-bounds", a["id"], -1)
        finally:
            core.remove_owner("regression-bounds")


class Zoom8MapMigrationContract(unittest.TestCase):
    """The native tile protocol and both MapLibre clients must agree on zoom 8."""

    def test_overview_and_detailed_zoom_boundaries_match(self):
        cpp=(ROOT/"native"/"src"/"gis_core.cpp").read_text(encoding="utf-8")
        main=(ROOT/"web"/"maplibre-native.js").read_text(encoding="utf-8")
        lab=(ROOT/"web"/"maplibre-lab.js").read_text(encoding="utf-8")
        self.assertIn("t.z<8",cpp)
        self.assertIn("candidateLimit",cpp)
        self.assertIn("return overviewTile(t,*index",cpp)
        self.assertIn("src.overview?8:0",main)
        self.assertIn("DETAIL_MIN_ZOOM=8",main)
        self.assertIn('"source-layer":"overview",maxzoom:22',main)
        self.assertIn("overview?8:0",lab)
        self.assertIn('"source-layer":"overview",minzoom:0,maxzoom:22',lab)
        self.assertIn("TILE_CACHE_MAX=48*1024*1024",main)
        self.assertIn("cachedTile(url)",main)


if __name__ == "__main__":
    unittest.main()

