"""Tests for multi-format Save As Layer File (.zglayer, .qlr, .lyrx, .qml, .sld) & browser E2E."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE_SERVER = ROOT / "release" / "server"
if str(RELEASE_SERVER) not in sys.path:
    sys.path.insert(0, str(RELEASE_SERVER))

import gdal_bridge
import gis_core_client
import layer_menu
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


class LayerDefinitionFormatsTests(unittest.TestCase):
    def setUp(self):
        tmp_base = ROOT / "ZERO-Data" / "temp"
        tmp_base.mkdir(parents=True, exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(prefix="ldef-", dir=tmp_base, ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.orig_workspace = local_files.WORKSPACE
        local_files.WORKSPACE = self.root
        self.orig_temp = os.environ.get("ZERO_TEMP_DIR")
        os.environ["ZERO_TEMP_DIR"] = str(self.root)

        self.geojson = self.root / "parcels.geojson"
        self.geojson.write_text(json.dumps({
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "id": 1,
                "properties": {"zddm": "321200001", "mj": 100.5},
                "geometry": {"type": "Polygon", "coordinates": [[[118.77, 32.05], [118.78, 32.05], [118.78, 32.06], [118.77, 32.06], [118.77, 32.05]]]},
            }],
        }, ensure_ascii=False), encoding="utf-8")

        self.gpkg = self.root / "bundle.gpkg"
        self.tif = self.root / "dem.tif"
        if gdal_bridge.available():
            gdal_bridge.run("ogr2ogr.exe", "-f", "GPKG", str(self.gpkg), str(self.geojson), "-nln", "parcels", timeout=20)
            gdal_bridge.run(
                "gdal_create.exe", "-q", "-of", "GTiff", "-outsize", "16", "16", "-bands", "3",
                "-a_srs", "EPSG:4326", "-a_ullr", "118.7", "32.1", "118.8", "32.0",
                "-burn", "25", "-burn", "100", "-burn", "180", str(self.tif), timeout=20,
            )

    def tearDown(self):
        for w in (*gis_core_client.WORKERS, *gis_core_client.CONTROL_WORKERS, *gis_core_client.INDEX_WORKERS):
            try:
                w.kill()
            except Exception:
                pass
        local_files.WORKSPACE = self.orig_workspace
        if self.orig_temp is None:
            os.environ.pop("ZERO_TEMP_DIR", None)
        else:
            os.environ["ZERO_TEMP_DIR"] = self.orig_temp
        self.tmp.cleanup()

    def _sample_vector_layer(self, source_path=None, source_layer=""):
        src = source_path or self.geojson
        fmt = src.suffix.lower().lstrip(".")
        return {
            "id": "vec-1",
            "name": "宗地图层",
            "kind": "polygon",
            "visible": True,
            "order": 0,
            "source": {"scheme": "file", "path": str(src), "layer": source_layer, "format": fmt, "read_only": True},
            "source_crs": {"authority": "EPSG", "code": 4326, "wkt_name": "WGS 84"},
            "scale_range": {"far": 50000, "near": 500},
            "style": {
                "color": "#e11d48",
                "opacity": 0.65,
                "radius": 5.5,
                "weight": 2.0,
                "categorized": {
                    "field": "zddm",
                    "items": [{"value": "321200001", "color": "#2563eb"}],
                    "fallback": "#64748b",
                },
                "labeling": {
                    "enabled": True, "field": "zddm", "color": "#1e293b", "halo": "#ffffff",
                    "size": 12, "haloWidth": 1, "minZoom": 9, "maxZoom": 22,
                    "placement": "auto", "font": "sans", "priority": 5,
                    "prefix": "", "suffix": "", "classes": [],
                },
            },
        }

    def test_release_parity(self):
        pairs = [
            ("server/layer_definition_formats.py", "release/server/layer_definition_formats.py"),
            ("server/layer_menu.py", "release/server/layer_menu.py"),
            ("server/local_files.py", "release/server/local_files.py"),
            ("web/workstation-v02.js", "release/web/workstation-v02.js"),
            ("web/gw-path-picker.js", "release/web/gw-path-picker.js"),
            ("web/ui-system.js", "release/web/ui-system.js"),
            ("web/file-browser-v05.js", "release/web/file-browser-v05.js"),
        ]
        for a, b in pairs:
            self.assertEqual(
                hashlib.sha256((ROOT / a).read_bytes()).hexdigest(),
                hashlib.sha256((ROOT / b).read_bytes()).hexdigest(),
                f"Diverged: {a} vs {b}",
            )

    def test_qlr_vector_raster_and_external_qgis_round_trip(self):
        vec = self._sample_vector_layer(self.gpkg if self.gpkg.exists() else self.geojson, "parcels" if self.gpkg.exists() else "")
        qlr_path = self.root / "layer.qlr"
        res = layer_menu.save_definition(str(qlr_path), json.loads(json.dumps(vec)), "tester")
        self.assertEqual(res["format"], "qlr")
        self.assertFalse(res["styleOnly"])
        tree = ET.fromstring(qlr_path.read_text(encoding="utf-8"))
        self.assertEqual(tree.tag, "qlr")
        ds = tree.find(".//datasource").text
        self.assertTrue(ds.startswith("./"))
        if self.gpkg.exists():
            self.assertIn("|layername=parcels", ds)
        reopened = layer_menu.open_definition(str(qlr_path), "tester")["layer"]
        self.assertEqual(reopened["name"], "宗地图层")
        self.assertEqual(reopened["style"]["categorized"]["field"], "zddm")
        self.assertEqual(reopened["style"]["labeling"]["enabled"], True)

        # Pure external QGIS .qlr without ZEROGIS customproperties
        ext_qlr = self.root / "external_qgis.qlr"
        ext_qlr.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<!DOCTYPE qgis-layer-definition>\n'
            '<qlr><layer-tree-group><layer-tree-layer id="ext1" name="外部QGIS宗地" checked="Qt::Unchecked" providerKey="ogr" source="./parcels.geojson"/></layer-tree-group>'
            '<maplayers><maplayer type="vector" geometry="Polygon" hasScaleBasedVisibilityFlag="1" minimumScale="100000" maximumScale="1000">'
            '<id>ext1</id><datasource>./parcels.geojson</datasource><layername>外部QGIS宗地</layername>'
            '<srs><spatialrefsys><authid>EPSG:4326</authid><description>WGS 84</description></spatialrefsys></srs>'
            '<renderer-v2 type="singleSymbol"><symbols><symbol name="0" type="fill" alpha="0.8">'
            '<layer class="SimpleFill" enabled="1"><Option type="Map"><Option name="color" type="QString" value="16,185,129,255"/></Option></layer>'
            '</symbol></symbols></renderer-v2></maplayer></maplayers></qlr>',
            encoding="utf-8",
        )
        ext_loaded = layer_menu.open_definition(str(ext_qlr), "tester")["layer"]
        self.assertEqual(ext_loaded["name"], "外部QGIS宗地")
        self.assertFalse(ext_loaded["visible"])
        self.assertEqual(ext_loaded["source"]["path"], str(self.geojson.resolve()))
        self.assertEqual(ext_loaded["style"]["color"], "#10b981")
        self.assertEqual(ext_loaded["scale_range"], {"far": 100000.0, "near": 1000.0})

        if self.tif.exists():
            rast = {
                "id": "ras-1", "name": "高程DEM", "kind": "raster", "visible": True, "order": 0,
                "source": {"scheme": "file", "path": str(self.tif), "layer": "", "format": "tif", "read_only": True},
                "source_crs": {"authority": "EPSG", "code": 4326, "wkt_name": "WGS 84"},
                "style": {"color": "#849ab3", "opacity": 0.6, "radius": 6, "weight": 1.4, "raster_mode": "dem"},
            }
            r_qlr = self.root / "dem.qlr"
            layer_menu.save_definition(str(r_qlr), rast, "tester")
            r_back = layer_menu.open_definition(str(r_qlr), "tester")["layer"]
            self.assertEqual(r_back["kind"], "raster")
            self.assertEqual(r_back["style"]["raster_mode"], "dem")

    def test_lyrx_round_trip_and_external_arcgis_cim(self):
        vec = self._sample_vector_layer()
        lyrx_path = self.root / "layer.lyrx"
        res = layer_menu.save_definition(str(lyrx_path), json.loads(json.dumps(vec)), "tester")
        self.assertEqual(res["format"], "lyrx")
        self.assertFalse(res["styleOnly"])
        doc = json.loads(lyrx_path.read_text(encoding="utf-8"))
        self.assertEqual(doc["type"], "CIMLayerDocument")
        self.assertEqual(doc["layerDefinitions"][0]["type"], "CIMFeatureLayer")
        reopened = layer_menu.open_definition(str(lyrx_path), "tester")["layer"]
        self.assertEqual(reopened["source"]["path"], str(self.geojson.resolve()))
        self.assertEqual(reopened["style"]["categorized"]["field"], "zddm")

        # Pure external ArcGIS Pro CIM JSON without zerogisExtension
        ext_lyrx = self.root / "external_pro.lyrx"
        ext_lyrx.write_text(json.dumps({
            "type": "CIMLayerDocument",
            "version": "3.0.0",
            "layerDefinitions": [{
                "type": "CIMFeatureLayer",
                "name": "ArcGIS外来层",
                "visibility": True,
                "minScale": 80000,
                "maxScale": 500,
                "featureTable": {
                    "dataConnection": {
                        "type": "CIMStandardDataConnection",
                        "workspaceFactory": "Custom",
                        "workspaceConnectionString": "DATABASE=.",
                        "dataset": "parcels.geojson",
                    }
                },
                "renderer": {
                    "type": "CIMSimpleRenderer",
                    "symbol": {"type": "CIMSymbolReference", "symbol": {
                        "type": "CIMPolygonSymbol",
                        "symbolLayers": [{"type": "CIMSolidFill", "color": [37, 99, 235, 75]}],
                    }},
                },
            }],
        }, ensure_ascii=False), encoding="utf-8")
        ext_back = layer_menu.open_definition(str(ext_lyrx), "tester")["layer"]
        self.assertEqual(ext_back["name"], "ArcGIS外来层")
        self.assertEqual(ext_back["style"]["color"], "#2563eb")
        self.assertEqual(ext_back["style"]["opacity"], 0.75)

    def test_qml_and_sld_export_and_security_guards(self):
        vec = self._sample_vector_layer()
        qml_path = self.root / "style.qml"
        res_qml = layer_menu.save_definition(str(qml_path), json.loads(json.dumps(vec)), "tester")
        self.assertTrue(res_qml["styleOnly"])
        self.assertIn("<renderer-v2", qml_path.read_text(encoding="utf-8"))

        sld_path = self.root / "style.sld"
        res_sld = layer_menu.save_definition(str(sld_path), json.loads(json.dumps(vec)), "tester")
        self.assertTrue(res_sld["styleOnly"])
        self.assertIn("StyledLayerDescriptor", sld_path.read_text(encoding="utf-8"))

        with self.assertRaises(ValueError):
            layer_menu.open_definition(str(qml_path), "tester")

        # XXE entity injection in .qlr must fail
        xxe_qlr = self.root / "xxe.qlr"
        xxe_qlr.write_text('<!DOCTYPE qlr [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]><qlr/>', encoding="utf-8")
        with self.assertRaises(ValueError):
            layer_menu.open_definition(str(xxe_qlr), "tester")

        # Duplicate save protection still holds
        with self.assertRaises(FileExistsError):
            layer_menu.save_definition(str(qml_path), json.loads(json.dumps(vec)), "tester")

        # Raster rejects .qml/.sld cleanly
        if self.tif.exists():
            rast = {
                "id": "r1", "name": "dem", "kind": "raster", "visible": True, "order": 0,
                "source": {"scheme": "file", "path": str(self.tif), "layer": "", "format": "tif", "read_only": True},
                "source_crs": None, "style": {"color": "#849ab3", "opacity": 1.0, "radius": 6, "weight": 1.4},
            }
            with self.assertRaises(ValueError):
                layer_menu.save_definition(str(self.root / "ras.qml"), rast, "tester")

    def test_real_browser_save_as_multi_formats_e2e(self):
        browser = _find_browser()
        if browser is None or not self.gpkg.exists() or not gis_core_client.EDIT_CORE_EXE.is_file():
            self.skipTest("Edge, GDAL and EditCore runtime required")

        work_dir = ROOT / "ZERO-Data" / "work" / "save-layer-formats-20261202"
        work_dir.mkdir(parents=True, exist_ok=True)
        profile_dir = self.root / "cdp-profile"
        profile_dir.mkdir(parents=True, exist_ok=True)

        httpd = srv.DiagnosticHTTPServer(("127.0.0.1", 0), srv.App)
        port = httpd.server_address[1]
        orig_port = srv.PORT
        srv.PORT = port
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        thread.start()

        cdp_port = _free_port()
        proc = subprocess.Popen(
            [
                str(browser), "--headless=new", "--disable-gpu", "--no-first-run",
                "--no-default-browser-check", f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={profile_dir}", "--window-size=1440,920", "about:blank",
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        try:
            env = os.environ.copy()
            env["ZG_LDEF_BROWSER_CFG"] = json.dumps({
                "origin": f"http://127.0.0.1:{port}",
                "cdpPort": cdp_port,
                "username": srv.USER,
                "password": srv.PASSWORD,
                "gpkg": str(self.gpkg),
                "tif": str(self.tif),
                "shotPath": str(work_dir / "save-dialog-formats.png"),
            })
            res = subprocess.run(
                ["node", str(ROOT / "tests" / "test_layer_definition_formats_browser.cjs")],
                cwd=str(ROOT), env=env, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=120,
            )
            self.assertEqual(res.returncode, 0, f"Browser E2E failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")
            self.assertIn("LAYER_DEFINITION_FORMATS_BROWSER_PASS", res.stdout)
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


if __name__ == "__main__":
    unittest.main()
