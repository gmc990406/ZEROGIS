"""B08-3 read-only raster conversion on a generated 8x8 sample.

The original GDB is not opened. Output stays in the isolated workspace.
"""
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
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("geostudio_b08_raster", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

import gdal_bridge
import gdal_runtime

WS = ROOT / "workspace"
DEMO = WS / "演示地理影像.tif"
SAFE_CODES = {
    "TASK_QUEUED", "TASK_STARTED", "TASK_PROGRESS", "TASK_COMPLETED",
    "TASK_FAILED", "TASK_CANCELLED", "TASK_RETRY",
}
DETAIL_KEYS = {"taskId", "kind", "status", "ownerKey", "progress", "code", "retryOf"}


def owner_key(owner):
    return hashlib.sha256(owner.encode("utf-8")).hexdigest()[:32]


def make_tif(path, epsg=None, ullr=("119.9", "32.5", "120.0", "32.4")):
    path = Path(path)
    if path.exists():
        path.unlink()
    args = ["-of", "GTiff", "-outsize", "8", "8", "-bands", "3", "-ot", "Byte"]
    if epsg:
        args.extend(["-a_srs", epsg, "-a_ullr", *ullr])
    args.extend(["-a_nodata", "0", "-burn", "11", "-burn", "22", "-burn", "33",
                 "-co", "COMPRESS=NONE", str(path)])
    gdal_bridge.run("gdal_create.exe", *args, timeout=30, limit=1024)


class TestRasterExport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        make_tif(DEMO, epsg="EPSG:4326")
        cls.server = mod.ThreadingHTTPServer(("127.0.0.1", 0), mod.App)
        mod.PORT = cls.server.server_address[1]
        cls.root = "http://127.0.0.1:" + str(cls.server.server_address[1])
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

    def submit(self, client, token, params):
        return self.request(client, "/api/tasks", "POST",
                            {"kind": "raster_export", "params": params},
                            {"X-CSRF-Token": token})

    def test_catalog_lists_raster_without_a_second_task_center(self):
        client, _token = self.auth()
        code, catalog = self.request(client, "/api/tools?q=raster_export")
        self.assertEqual(code, 200, catalog)
        self.assertEqual([tool["id"] for tool in catalog["tools"]], ["raster_export"])
        self.assertEqual(mod.TASKS.executor._max_workers, 2)
        with self.assertRaises(ValueError):
            mod.source_inspect.authorize_read(str(DEMO))

    def test_rejects_unsafe_parameters(self):
        client, token = self.auth()
        outside = Path(os.environ.get("TEMP") or os.environ.get("TMP")) / "b08_outside_raster.tif"
        make_tif(outside, epsg="EPSG:4326")
        missing = WS / ("missing_" + uuid.uuid4().hex[:8] + ".tif")
        try:
            cases = [
                {"path": str(outside), "name": "out.tif"},
                {"path": str(DEMO), "name": "out.shp"},
                {"path": str(DEMO), "name": "out.gdb"},
                {"path": str(DEMO), "name": "../escape.tif"},
                {"path": str(DEMO), "name": "CON.tif"},
                {"path": str(DEMO), "name": "ok.tif", "targetCrs": "EPSG:3857"},
                {"path": str(DEMO), "name": "ok.tif", "bands": "1+2"},
                {"path": str(DEMO), "name": "ok.tif", "bands": "SELECT 1"},
                {"path": str(DEMO), "name": "ok.tif", "layer": "Parcels"},
                {"path": str(DEMO), "name": "ok.tif", "sql": "SELECT 1"},
                {"path": str(missing), "name": "ok.tif"},
            ]
            for params in cases:
                code, body = self.submit(client, token, params)
                self.assertIn(code, (400, 404), (params, code, body))
                self.assertNotEqual(code, 202, (params, body))
            code, denied = self.request(client, "/api/tasks", "POST",
                                        {"kind": "raster_export", "params": {"path": str(DEMO), "name": "csrf.tif"}})
            self.assertEqual(code, 403, denied)
        finally:
            if outside.exists():
                outside.unlink()

    def test_translate_keeps_crs_pixels_and_source(self):
        client, token = self.auth()
        owner = self.session_owner(client)
        other, _other_token = self.auth()
        name = "b08_raster_" + uuid.uuid4().hex[:10] + ".tif"
        target = WS / name
        before = DEMO.stat().st_mtime_ns
        kinds = []
        real = gdal_runtime.GDAL_WORK.job

        def spy(kind, owner_name, **kwargs):
            kinds.append(kind)
            return real(kind, owner_name, **kwargs)

        try:
            with patch.object(gdal_runtime.GDAL_WORK, "job", spy):
                code, body = self.submit(client, token, {"path": str(DEMO), "name": name, "bands": "1,3"})
                self.assertEqual(code, 202, body)
                task = self.wait_task(client, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertFalse(result["synthetic"])
            self.assertTrue(result["readOnlySource"])
            self.assertTrue(result["verified"])
            self.assertEqual(result["engine"], "GDAL")
            self.assertEqual(result["format"], "tif")
            self.assertEqual(result["sourceCrs"], {"authority": "EPSG", "code": 4326})
            self.assertEqual(result["crs"], {"authority": "EPSG", "code": 4326})
            self.assertEqual(result["width"], 8)
            self.assertEqual(result["height"], 8)
            self.assertEqual(result["bandCount"], 2)
            self.assertEqual(result["dataTypes"], ["Byte", "Byte"])
            self.assertEqual(result["noData"], [0, 0])
            self.assertEqual(len(result["geoTransform"]), 6)
            self.assertEqual(result["output"]["bytes"] > 32, True)
            self.assertEqual(result["output"]["bandCount"], 2)
            self.assertEqual(result["output"]["crs"]["code"], 4326)
            self.assertNotIn("featureCount", result)
            self.assertNotIn("fields", result)
            self.assertTrue(target.is_file())
            self.assertEqual(DEMO.stat().st_mtime_ns, before)
            self.assertFalse(list(WS.glob(".*.partial.tif")))
            raw = gdal_bridge.run(
                "gdallocationinfo.exe", "-valonly", "-b", "1", str(target), "0", "0",
                timeout=20, limit=1024)
            self.assertEqual(raw.decode().strip(), "11")
            raw = gdal_bridge.run(
                "gdallocationinfo.exe", "-valonly", "-b", "2", str(target), "7", "7",
                timeout=20, limit=1024)
            self.assertEqual(raw.decode().strip(), "33")
            shown = task["presentation"]
            self.assertIn("波段", shown["summary"])
            self.assertIn("仿射变换", json.dumps(shown, ensure_ascii=False))
            self.assertNotIn("要素", shown["summary"])
            self.assertIn("background", kinds)
            self.assertIn("interactive", kinds)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            code, logs = self.request(
                client, "/api/diagnostics/logs?component=python.tasks&task=" + task["id"] + "&size=50&page=1")
            self.assertEqual(code, 200, logs)
            codes = {item["code"] for item in logs["items"]}
            self.assertTrue({"TASK_QUEUED", "TASK_STARTED", "TASK_PROGRESS", "TASK_COMPLETED"}.issubset(codes), codes)
            blob = json.dumps(logs["items"], ensure_ascii=False)
            self.assertNotIn(str(DEMO), blob)
            self.assertNotIn(str(target), blob)
            self.assertNotIn(":\\", blob)
            self.assertNotIn(owner, blob)
            for item in logs["items"]:
                self.assertIn(item["code"], SAFE_CODES)
                details = item.get("details") or {}
                self.assertTrue(set(details).issubset(DETAIL_KEYS))
                self.assertEqual(details.get("ownerKey"), owner_key(owner))
            code, denied = self.request(
                other, "/api/diagnostics/logs?component=python.tasks&task=" + task["id"] + "&size=50&page=1")
            self.assertEqual(code, 403, denied)
            self.assertEqual(denied["code"], "TASK_LOG_FORBIDDEN")
            code, again = self.submit(client, token, {"path": str(DEMO), "name": name})
            self.assertEqual(code, 409, again)
        finally:
            if target.exists():
                target.unlink()

    def test_explicit_warp_and_missing_crs_and_cancel(self):
        client, token = self.auth()
        projected = WS / ("b08_3857_" + uuid.uuid4().hex[:8] + ".tif")
        plain = WS / ("b08_nocrs_" + uuid.uuid4().hex[:8] + ".tif")
        warped = "b08_warp_" + uuid.uuid4().hex[:8] + ".tif"
        kept = "b08_same_" + uuid.uuid4().hex[:8] + ".tif"
        make_tif(projected, epsg="EPSG:3857", ullr=("13350000", "3820000", "13351000", "3819000"))
        make_tif(plain, epsg=None)
        bridge = gdal_bridge
        real = bridge._spawn
        entered = []

        def controlled(*args, **kwargs):
            if not getattr(gdal_runtime.BACKGROUND.local, "owner", None):
                return real(*args, **kwargs)
            entered.append(args[0] if args else "")
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                event = getattr(bridge._CANCEL, "event", None)
                flag = getattr(gdal_runtime.BACKGROUND.local, "cancel", None)
                if (event is not None and event.is_set()) or (flag is not None and flag.is_set()):
                    raise bridge.GdalAborted("cancelled")
                time.sleep(0.05)
            return real(*args, **kwargs)

        try:
            code, body = self.submit(client, token, {
                "path": str(projected), "name": warped, "targetCrs": "EPSG:4326"})
            self.assertEqual(code, 202, body)
            task = self.wait_task(client, body["task"]["id"], timeout=90)
            self.assertEqual(task["status"], "completed", task)
            result = task["result"]
            self.assertEqual(result["crs"]["code"], 4326)
            self.assertEqual(result["sourceCrs"]["code"], 3857)
            self.assertTrue(result["verified"])
            self.assertGreaterEqual(result["width"], 1)
            self.assertEqual(result["bandCount"], 3)
            self.assertEqual(projected.stat().st_size > 0, True)
            code, body = self.submit(client, token, {
                "path": str(DEMO), "name": kept, "targetCrs": "EPSG:4326"})
            self.assertEqual(code, 202, body)
            same = self.wait_task(client, body["task"]["id"], timeout=90)
            self.assertEqual(same["status"], "completed", same)
            self.assertEqual(same["result"]["crs"]["code"], 4326)
            raw = gdal_bridge.run(
                "gdallocationinfo.exe", "-valonly", "-b", "2", str(WS / kept), "4", "4",
                timeout=20, limit=1024)
            self.assertEqual(raw.decode().strip(), "22")
            code, rejected = self.submit(client, token, {"path": str(plain), "name": "b08_nocrs_out.tif"})
            self.assertEqual(code, 400, rejected)
            self.assertIn("坐标系", rejected["error"])
            self.assertFalse((WS / "b08_nocrs_out.tif").exists())
            with patch.object(bridge, "_spawn", controlled):
                code, body = self.submit(client, token, {"path": str(DEMO), "name": "b08_cancel_should_not_exist.tif"})
                self.assertEqual(code, 202, body)
                jid = body["task"]["id"]
                deadline = time.monotonic() + 8
                while time.monotonic() < deadline and not entered:
                    time.sleep(0.05)
                self.assertTrue(entered)
                code, body = self.request(client, "/api/tasks/" + jid + "/cancel", "POST", {},
                                          {"X-CSRF-Token": token})
                self.assertEqual(code, 200, body)
                cancelled = self.wait_task(client, jid)
            self.assertEqual(cancelled["status"], "cancelled", cancelled)
            self.assertFalse((WS / "b08_cancel_should_not_exist.tif").exists())
            self.assertFalse(list(WS.glob(".*.partial.tif")))
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["activeBackground"], 0)
            self.assertEqual(gdal_runtime.GDAL_WORK.snapshot()["active"], 0)
            code, logs = self.request(
                client, "/api/diagnostics/logs?component=python.tasks&task=" + jid + "&size=50&page=1")
            self.assertEqual(code, 200, logs)
            self.assertIn("TASK_CANCELLED", {item["code"] for item in logs["items"]})
            self.assertNotIn(str(DEMO), json.dumps(logs["items"], ensure_ascii=False))
        finally:
            for path in (projected, plain, WS / warped, WS / kept):
                if path.exists():
                    path.unlink()
            for leftover in WS.glob(".*.partial.tif"):
                leftover.unlink()

    def test_vrt_must_stay_inside_workspace(self):
        client, token = self.auth()
        good = WS / ("b08_good_" + uuid.uuid4().hex[:8] + ".vrt")
        bad = WS / ("b08_bad_" + uuid.uuid4().hex[:8] + ".vrt")
        output = "b08_from_vrt_" + uuid.uuid4().hex[:8] + ".tif"
        good.write_text(
            """<VRTDataset rasterXSize="8" rasterYSize="8">
  <SRS>EPSG:4326</SRS>
  <GeoTransform>119.9, 0.0125, 0, 32.5, 0, -0.0125</GeoTransform>
  <VRTRasterBand dataType="Byte" band="1">
    <NoDataValue>0</NoDataValue>
    <SimpleSource>
      <SourceFilename relativeToVRT="1">演示地理影像.tif</SourceFilename>
      <SourceBand>1</SourceBand>
    </SimpleSource>
  </VRTRasterBand>
</VRTDataset>
""", encoding="utf-8")
        bad.write_text(
            """<VRTDataset rasterXSize="8" rasterYSize="8">
  <VRTRasterBand dataType="Byte" band="1">
    <SimpleSource>
      <SrcSQL>SELECT 1</SrcSQL>
      <SourceFilename relativeToVRT="0">C:/Windows/win.ini</SourceFilename>
    </SimpleSource>
  </VRTRasterBand>
</VRTDataset>
""", encoding="utf-8")
        try:
            code, rejected = self.submit(client, token, {"path": str(bad), "name": "b08_bad_out.tif"})
            self.assertEqual(code, 400, rejected)
            self.assertFalse((WS / "b08_bad_out.tif").exists())
            code, body = self.submit(client, token, {"path": str(good), "name": output})
            self.assertEqual(code, 202, body)
            task = self.wait_task(client, body["task"]["id"])
            self.assertEqual(task["status"], "completed", task)
            self.assertEqual(task["result"]["bandCount"], 1)
            self.assertEqual(task["result"]["crs"]["code"], 4326)
            raw = gdal_bridge.run(
                "gdallocationinfo.exe", "-valonly", "-b", "1", str(WS / output), "1", "1",
                timeout=20, limit=1024)
            self.assertEqual(raw.decode().strip(), "11")
        finally:
            for path in (good, bad, WS / output, WS / "b08_bad_out.tif"):
                if path.exists():
                    path.unlink()


if __name__ == "__main__":
    unittest.main(verbosity=2)
