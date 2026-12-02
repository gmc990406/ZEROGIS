"""Backend, API security/redaction, release-parity and browser E2E tests for Layer Properties."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
RELEASE_SERVER = ROOT / "release" / "server"
if str(RELEASE_SERVER) not in sys.path:
    sys.path.insert(0, str(RELEASE_SERVER))

import gdal_bridge
import gis_core_client
import layer_properties
import layer_sources
import local_files
import main as srv


def _find_browser():
    for candidate in (
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    ):
        if candidate.is_file():
            return candidate
    return None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _make_sample_gpkg(path: Path) -> Path:
    geojson = path.with_suffix(".tmp.geojson")
    payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"zddm": "321200001", "mj": 128.5, "qlr": "测试权属人"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.77, 32.05], [118.78, 32.05], [118.78, 32.06], [118.77, 32.06], [118.77, 32.05]]],
                },
            }
        ],
    }
    geojson.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    gdal_bridge.run("ogr2ogr.exe", "-f", "GPKG", str(path), str(geojson), "-nln", "parcels", timeout=20)
    geojson.unlink(missing_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE owners(fid INTEGER PRIMARY KEY, owner_name TEXT, card_no TEXT)")
        db.execute("INSERT INTO owners VALUES(1, '张三', '001')")
        db.execute("INSERT INTO owners VALUES(2, '李四', '002')")
        db.execute("INSERT OR REPLACE INTO gpkg_contents(table_name, data_type, identifier, description, last_change) VALUES('owners', 'attributes', 'owners', '权属人表', '2026-12-02T00:00:00Z')")
        db.execute("CREATE TABLE IF NOT EXISTS zerogis_vct_sources(layer_name TEXT PRIMARY KEY, source_path TEXT, feature_code TEXT, source_sha256 TEXT)")
        db.execute("INSERT OR REPLACE INTO zerogis_vct_sources VALUES('parcels', 'C:\\mock\\demo.vct', '2001010000', 'abc123')")
    return path


def _make_sample_tif(path: Path) -> Path:
    gdal_bridge.run(
        "gdal_create.exe", "-q", "-of", "GTiff",
        "-outsize", "16", "16", "-bands", "3",
        "-a_srs", "EPSG:4326", "-a_ullr", "118.7", "32.1", "118.8", "32.0",
        "-burn", "40", "-burn", "110", "-burn", "190",
        str(path), timeout=20,
    )
    return path


class LayerPropertiesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not gdal_bridge.available():
            raise unittest.SkipTest("project GDAL unavailable")
        tmp_base = Path(os.environ.get("ZERO_TEMP_DIR") or (ROOT / "ZERO-Data" / "temp"))
        tmp_base.mkdir(parents=True, exist_ok=True)
        cls.temp = tempfile.TemporaryDirectory(prefix="lprop-", dir=tmp_base, ignore_cleanup_errors=True)
        cls.home = Path(cls.temp.name)
        cls.geojson = cls.home / "points.geojson"
        cls.geojson.write_text(json.dumps({
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"name": "测点A", "elev": 42.35},
                    "geometry": {"type": "Point", "coordinates": [118.75, 32.04]},
                }
            ],
        }, ensure_ascii=False), encoding="utf-8")
        cls.shp = cls.home / "points.shp"
        gdal_bridge.run("ogr2ogr.exe", "-f", "ESRI Shapefile", "-lco", "ENCODING=UTF-8", str(cls.shp), str(cls.geojson), timeout=20)
        cls.gpkg = _make_sample_gpkg(cls.home / "e2e_lprop.gpkg")
        cls.tif = _make_sample_tif(cls.home / "dem_sample.tif")
        cls.csv = cls.home / "records.csv"
        cls.csv.write_text("code,label,score\nA01,一级,98.5\n", encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        for w in (*gis_core_client.WORKERS, *gis_core_client.CONTROL_WORKERS, *gis_core_client.INDEX_WORKERS):
            try:
                w.kill()
            except Exception:
                pass
        shutil.rmtree(cls.home, ignore_errors=True)

    def test_release_parity_for_layer_properties_files(self):
        pairs = [
            ("server/layer_properties.py", "release/server/layer_properties.py"),
            ("server/main.py", "release/server/main.py"),
            ("web/index.html", "release/web/index.html"),
            ("web/workstation-v02.js", "release/web/workstation-v02.js"),
            ("web/gw-layer-properties.js", "release/web/gw-layer-properties.js"),
            ("web/gw-layer-properties.css", "release/web/gw-layer-properties.css"),
        ]
        for a, b in pairs:
            pa, pb = ROOT / a, ROOT / b
            self.assertTrue(pa.is_file(), f"Missing source file {a}")
            self.assertTrue(pb.is_file(), f"Missing release file {b}")
            self.assertEqual(
                hashlib.sha256(pa.read_bytes()).hexdigest(),
                hashlib.sha256(pb.read_bytes()).hexdigest(),
                f"Source and release diverged: {a} vs {b}",
            )

    def test_vector_shp_sidecars_and_geojson(self):
        gj = layer_properties.inspect("admin", path=str(self.geojson))
        self.assertEqual(gj["datasetType"], "vector")
        self.assertEqual(gj["crs"]["code"], 4326)
        self.assertEqual([f["name"] for f in gj["vector"]["fields"]], ["name", "elev"])

        shp = layer_properties.inspect("admin", path=str(self.shp))
        self.assertEqual(shp["datasetType"], "vector")
        self.assertEqual(shp["driver"], "ESRI Shapefile")
        exts = {item["ext"] for item in shp["storage"]["sidecars"]}
        self.assertTrue({".shp", ".dbf", ".shx", ".prj", ".cpg"}.issubset(exts))
        self.assertEqual(shp["storage"]["encodingHint"], "UTF-8")

    def test_gpkg_vct_provenance_and_pure_table_and_csv(self):
        vec = layer_properties.inspect("admin", path=str(self.gpkg), layer_name="parcels")
        self.assertEqual(vec["datasetType"], "vector")
        self.assertEqual(vec["vector"]["layerName"], "parcels")
        self.assertEqual(vec["vector"]["gpkg"]["vctSource"]["feature_code"], "2001010000")
        self.assertTrue(vec["vector"]["gpkg"]["spatialIndex"])

        tbl = layer_properties.inspect("admin", path=str(self.gpkg), layer_name="owners")
        self.assertEqual(tbl["datasetType"], "table")
        self.assertIn("owner_name", [f["name"] for f in tbl["vector"]["fields"]])

        csv_meta = layer_properties.inspect("admin", path=str(self.csv))
        self.assertEqual(csv_meta["datasetType"], "table")
        self.assertEqual([f["name"] for f in csv_meta["vector"]["fields"]], ["code", "label", "score"])

    def test_raster_geotiff_bands_and_geotransform(self):
        meta = layer_properties.inspect("admin", path=str(self.tif))
        self.assertEqual(meta["datasetType"], "raster")
        self.assertEqual(meta["driver"], "GTiff")
        self.assertEqual(meta["raster"]["width"], 16)
        self.assertEqual(meta["raster"]["height"], 16)
        self.assertEqual(meta["raster"]["bandCount"], 3)
        self.assertEqual([b["colorInterpretation"] for b in meta["raster"]["bands"]], ["Red", "Green", "Blue"])
        self.assertIsNotNone(meta["raster"]["wgs84Bounds"])
        self.assertEqual(len(meta["raster"]["geoTransform"]), 6)

    def test_service_source_redacts_secrets_and_blocks_cross_account(self):
        png_path = self.home / "tile.png"
        gdal_bridge.run("gdal_create.exe", "-q", "-of", "PNG", "-outsize", "64", "64", "-bands", "3", str(png_path), timeout=15)
        png_bytes = png_path.read_bytes()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                u = self.path.split("?")[0]
                if self.headers.get("Authorization") != "Basic " + base64.b64encode(b"svc:secret-pw-99").decode():
                    self.send_response(401)
                    self.end_headers()
                    return
                if u.endswith("/wms"):
                    xml = (
                        '<WMS_Capabilities xmlns="http://www.opengis.net/wms" version="1.3.0">'
                        "<Service><Title>Secure WMS</Title></Service>"
                        "<Capability><Request><GetMap><Format>image/png</Format></GetMap></Request>"
                        "<Layer><CRS>EPSG:4326</CRS><Layer><Name>parcels</Name><Title>宗地影像</Title></Layer></Layer>"
                        "</Capability></WMS_Capabilities>"
                    ).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/xml")
                    self.send_header("Content-Length", str(len(xml)))
                    self.end_headers()
                    self.wfile.write(xml)
                else:
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(png_bytes)))
                    self.end_headers()
                    self.wfile.write(png_bytes)

            def log_message(self, *args):
                pass

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        self.addCleanup(lambda: (httpd.shutdown(), httpd.server_close(), t.join()))

        src_dir = self.home / "layer-src-store"
        with patch.dict(os.environ, {"GW_LAYER_SOURCE_DIR": str(src_dir)}):
            con = layer_sources.connect(
                "account-A",
                {"type": "wms", "url": f"http://127.0.0.1:{httpd.server_port}/auth/wms", "username": "svc", "password": "secret-pw-99"},
            )
            sel = layer_sources.select("account-A", {"profile": con["id"], "items": [con["items"][0]["id"]]})
            gw_source = sel["sources"][0]["path"]

            with patch.object(layer_sources, "_config", side_effect=AssertionError("must never decrypt DPAPI secret")):
                meta = layer_properties.inspect("account-A", path=gw_source)
                self.assertEqual(meta["datasetType"], "service-raster")
                self.assertEqual(meta["service"]["serviceType"], "wms")
                self.assertNotIn("secret-pw-99", json.dumps(meta, ensure_ascii=False))
                with self.assertRaises(ValueError):
                    layer_properties.inspect("account-B", path=gw_source)

    def test_http_endpoint_auth_csrf_and_metadata(self):
        httpd = srv.DiagnosticHTTPServer(("127.0.0.1", 0), srv.App)
        orig_port = srv.PORT
        srv.PORT = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        sid = "lprop-test-session"
        srv.SESSIONS[sid] = {"name": srv.USER, "csrf": "lprop-csrf-token", "expires": time.time() + 600}
        self.addCleanup(lambda: (srv.SESSIONS.pop(sid, None), setattr(srv, "PORT", orig_port), httpd.shutdown(), httpd.server_close(), thread.join()))

        def post(payload, auth=True, csrf=True):
            headers = {"Content-Type": "application/json"}
            if auth:
                headers["Cookie"] = f"GIS_SESSION={sid}"
            if csrf:
                headers["X-CSRF-Token"] = "lprop-csrf-token"
            req = urllib.request.Request(
                f"http://127.0.0.1:{srv.PORT}/api/layer/properties",
                headers=headers,
                data=json.dumps(payload).encode("utf-8"),
            )
            try:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    return resp.status, json.loads(resp.read())
            except urllib.error.HTTPError as ex:
                return ex.code, json.loads(ex.read())

        self.assertEqual(post({"path": str(self.geojson)}, auth=False)[0], 401)
        self.assertEqual(post({"path": str(self.geojson)}, csrf=False)[0], 403)
        self.assertEqual(post({"path": "relative/points.geojson"})[0], 400)
        code, payload = post({"path": str(self.gpkg), "layer": "parcels"})
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["vector"]["layerName"], "parcels")

    def test_real_browser_layer_properties_e2e(self):
        browser = _find_browser()
        if browser is None:
            self.skipTest("Microsoft Edge / Google Chrome not installed")
        if not gis_core_client.EDIT_CORE_EXE.is_file():
            self.skipTest("EditCore native executable required")

        profile_dir = self.home / "cdp-profile"
        profile_dir.mkdir(parents=True, exist_ok=True)
        work_dir = ROOT / "ZERO-Data" / "work" / "layer-properties-20261202"
        work_dir.mkdir(parents=True, exist_ok=True)

        httpd = srv.DiagnosticHTTPServer(("127.0.0.1", 0), srv.App)
        port = httpd.server_address[1]
        orig_port = srv.PORT
        srv.PORT = port
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        thread.start()

        cdp_port = _free_port()
        proc = subprocess.Popen(
            [
                str(browser),
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={profile_dir}",
                "--window-size=1440,920",
                "about:blank",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            env = os.environ.copy()
            env["ZG_LPROP_BROWSER_CFG"] = json.dumps({
                "origin": f"http://127.0.0.1:{port}",
                "cdpPort": cdp_port,
                "username": srv.USER,
                "password": srv.PASSWORD,
                "gpkg": str(self.gpkg),
                "tif": str(self.tif),
                "shotLight": str(work_dir / "preview-light.png"),
                "shotDark": str(work_dir / "preview-dark.png"),
            })
            res = subprocess.run(
                ["node", str(ROOT / "tests" / "test_layer_properties_browser.cjs")],
                cwd=str(ROOT),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
            )
            self.assertEqual(res.returncode, 0, f"Browser E2E failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")
            self.assertIn("LAYER_PROPERTIES_BROWSER_E2E_PASS", res.stdout)
        finally:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            srv.PORT = orig_port
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=3)
            for w in (*gis_core_client.WORKERS, *gis_core_client.CONTROL_WORKERS, *gis_core_client.INDEX_WORKERS):
                try:
                    w.kill()
                except Exception:
                    pass


if __name__ == "__main__":
    unittest.main()
