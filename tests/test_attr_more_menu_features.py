"""Backend, security, EditCore, GDAL/OGR, and task-export tests for Attribute Table 'More' features."""
from __future__ import annotations

import csv
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
RELEASE_SERVER = ROOT / "release" / "server"
if str(RELEASE_SERVER) not in sys.path:
    sys.path.insert(0, str(RELEASE_SERVER))

import openpyxl

import attribute_table_ops as ops
import gdal_bridge
import gis_core_client as core
import local_files
import main as srv
import sqlite3  # Load the bundled spatial runtime before Python's SQLite extension on Windows.


def _make_gpkg(path: Path, *, parcels_count: int = 235) -> Path:
    """Create a multi-layer WGS84 GeoPackage via ZEROGIS's isolated ogr2ogr binary."""
    src_dir = path.parent / f"_src_{uuid.uuid4().hex[:6]}"
    src_dir.mkdir(parents=True, exist_ok=True)
    p_json = src_dir / "parcels.geojson"
    o_json = src_dir / "owners.geojson"

    parcel_feats = []
    for i in range(1, parcels_count + 1):
        code = f"Z{(i - 1) % 12 + 1:03d}"
        name = f"宗地_{i:04d}" if i != 135 else "SPECIAL_TARGET_ROW_135"
        if i == 175:
            name = "Alpha_Special_175"
        parcel_feats.append({
            "type": "Feature",
            "properties": {"CODE": code, "QSDWMC": name, "AREA_M2": round(100.5 + i * 0.25, 2)},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[118.70 + (i % 10) * 0.001, 32.0 + (i // 10) * 0.001],
                                 [118.7005 + (i % 10) * 0.001, 32.0 + (i // 10) * 0.001],
                                 [118.7005 + (i % 10) * 0.001, 32.0005 + (i // 10) * 0.001],
                                 [118.70 + (i % 10) * 0.001, 32.0005 + (i // 10) * 0.001],
                                 [118.70 + (i % 10) * 0.001, 32.0 + (i // 10) * 0.001]]]
            },
        })
    owner_feats = []
    for k in range(1, 13):
        owner_feats.append({
            "type": "Feature",
            "properties": {"OWNER_CODE": f"Z{k:03d}", "OWNER_NAME": f"权利人_{k}", "PHONE": f"1380000{k:04d}"},
            "geometry": None,
        })
    p_json.write_text(json.dumps({"type": "FeatureCollection", "features": parcel_feats}, ensure_ascii=False), encoding="utf-8")
    o_json.write_text(json.dumps({"type": "FeatureCollection", "features": owner_feats}, ensure_ascii=False), encoding="utf-8")
    gdal_bridge.run("ogr2ogr.exe", "-f", "GPKG", "-a_srs", "EPSG:4326", "-nln", "parcels", str(path), str(p_json), timeout=40)
    gdal_bridge.run("ogr2ogr.exe", "-f", "GPKG", "-update", "-nlt", "NONE", "-nln", "owners", str(path), str(o_json), timeout=40)
    shutil.rmtree(src_dir, ignore_errors=True)
    return path


class AttributeMoreMenuBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not gdal_bridge.available() or not core.EDIT_CORE_EXE.is_file():
            raise unittest.SkipTest("Bundled GDAL/EditCore runtime required")
        cls.tmp = Path(tempfile.mkdtemp(prefix="gw-attr-more-", dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
        cls.gpkg = _make_gpkg(cls.tmp / "multi.gpkg", parcels_count=235)
        cls.ws_dir = local_files.WORKSPACE.resolve() / f"__test_attr_more_{uuid.uuid4().hex[:8]}"
        cls.ws_dir.mkdir(parents=True, exist_ok=True)
        cls.server = srv.DiagnosticHTTPServer(("127.0.0.1", 0), srv.App)
        cls.port = cls.server.server_address[1]
        cls._orig_port = srv.PORT
        srv.PORT = cls.port
        cls.thread = threading.Thread(target=cls.server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        srv.PORT = cls._orig_port
        cls.server.shutdown()
        cls.server.server_close()
        for w in (*core.WORKERS, *core.CONTROL_WORKERS, *core.INDEX_WORKERS):
            w.kill()
        shutil.rmtree(cls.tmp, ignore_errors=True)
        shutil.rmtree(cls.ws_dir, ignore_errors=True)

    def _login(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        body = json.dumps({"username": srv.USER, "password": srv.PASSWORD})
        conn.request("POST", "/api/login", body=body, headers={"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"})
        res = conn.getresponse()
        data = json.loads(res.read().decode("utf-8"))
        self.assertEqual(res.status, 200)
        cookie = res.getheader("Set-Cookie").split(";", 1)[0]
        conn.close()
        return cookie, data["csrf"]

    def _req(self, method, path, payload=None, *, cookie="", csrf=""):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        headers = {"Origin": f"http://127.0.0.1:{self.port}"}
        if cookie:
            headers["Cookie"] = cookie
        if method != "GET":
            headers["Content-Type"] = "application/json"
            if csrf:
                headers["X-CSRF-Token"] = csrf
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        conn.request(method, path, body=body, headers=headers)
        res = conn.getresponse()
        raw = res.read()
        ctype = res.getheader("Content-Type", "")
        conn.close()
        if ctype.startswith("application/json"):
            return res.status, json.loads(raw.decode("utf-8"))
        return res.status, raw

    def test_auth_and_csrf_enforced_on_new_endpoints(self):
        cookie, _csrf = self._login()
        for endpoint in ("/api/attributes/join-lookup", "/api/attributes/relate-match",
                         "/api/attributes/find", "/api/attributes/preview-rows", "/api/edit/replace"):
            status, _ = self._req("POST", endpoint, {})
            self.assertEqual(status, 401, endpoint)
            status, _ = self._req("POST", endpoint, {}, cookie=cookie, csrf="bad-csrf")
            self.assertEqual(status, 403, endpoint)
        status, _ = self._req("GET", "/api/attributes/export-download/deadbeef" + "0" * 24)
        self.assertEqual(status, 401)

    def test_cross_page_find_modes_case_and_joins(self):
        cookie, csrf = self._login()
        joins = [{
            "id": "j1",
            "targetField": "CODE",
            "joinField": "OWNER_CODE",
            "prefix": "own_",
            "joinedFields": ["OWNER_NAME", "PHONE"],
            "joinSource": {"path": str(self.gpkg), "layer": "owners"},
        }]
        # Match row 135 on page index 2 (size=50 -> rowIndex 134)
        status, data = self._req("POST", "/api/attributes/find", {
            "source": {"path": str(self.gpkg), "layer": "parcels"},
            "query": "target_row_135",
            "field": "QSDWMC",
            "matchMode": "ends_with",
            "matchCase": False,
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 200)
        self.assertEqual(data["totalMatches"], 1)
        self.assertEqual(data["matches"][0]["rowIndex"], 134)
        self.assertEqual(data["matches"][0]["fid"], "135")

        # Case-sensitive miss vs hit
        status, miss = self._req("POST", "/api/attributes/find", {
            "source": {"path": str(self.gpkg), "layer": "parcels"},
            "query": "alpha_special",
            "field": "QSDWMC",
            "matchMode": "starts_with",
            "matchCase": True,
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 200)
        self.assertEqual(miss["totalMatches"], 0)

        # Joined column search
        status, jhit = self._req("POST", "/api/attributes/find", {
            "source": {"path": str(self.gpkg), "layer": "parcels"},
            "query": "权利人_5",
            "field": "__gw_join__:j1:OWNER_NAME",
            "matchMode": "whole",
            "matchCase": False,
            "joins": joins,
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 200)
        self.assertGreaterEqual(jhit["totalMatches"], 18)

    def test_join_lookup_and_relate_match_across_multipage_gpkg(self):
        cookie, csrf = self._login()
        st, jres = self._req("POST", "/api/attributes/join-lookup", {
            "joinSource": {"path": str(self.gpkg), "layer": "owners"},
            "joinField": "OWNER_CODE",
            "fields": ["OWNER_NAME", "PHONE"],
            "keys": ["Z001", "Z005", "MISSING", None],
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(st, 200)
        self.assertEqual(jres["matchedKeys"], 2)
        self.assertEqual(jres["valuesByKey"]["Z005"]["OWNER_NAME"], "权利人_5")

        # Relate match: from owners Z005 -> matching ~19-20 parcels across pages
        st, rres = self._req("POST", "/api/attributes/relate-match", {
            "sourceLayer": {"path": str(self.gpkg), "layer": "owners"},
            "sourceField": "OWNER_CODE",
            "selectedFids": ["5"],
            "targetLayer": {"path": str(self.gpkg), "layer": "parcels"},
            "targetField": "CODE",
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(st, 200)
        self.assertEqual(rres["keyCount"], 1)
        self.assertGreaterEqual(rres["matched"], 19)
        self.assertIn("5", rres["fids"])
        self.assertIn("173", rres["fids"])

    def test_edit_session_replace_all_single_undo_and_readonly_guard(self):
        cookie, csrf = self._login()
        case_gpkg = self.tmp / f"edit_case_{uuid.uuid4().hex[:6]}.gpkg"
        shutil.copyfile(self.gpkg, case_gpkg)

        st, open_res = self._req("POST", "/api/edit/open", {
            "path": str(case_gpkg), "layer": "parcels", "documentId": "doc-test", "acknowledgeWrite": True
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(st, 200)
        sess = open_res["session"]
        try:
            # Replace ALL occurrences of Z003 -> Z903 across 20 rows (all pages)
            st, rep = self._req("POST", "/api/edit/replace", {
                "sessionId": sess["id"],
                "revision": sess["revision"],
                "field": "CODE",
                "findText": "Z003",
                "replaceText": "Z903",
                "matchMode": "whole",
                "matchCase": True,
            }, cookie=cookie, csrf=csrf)
            self.assertEqual(st, 200, rep)
            self.assertGreaterEqual(rep["replacedCount"], 19)
            rev_after = rep["session"]["revision"]

            # Verify search finds Z903 across edit overlay, and Z003 is 0
            _, fnew = self._req("POST", "/api/attributes/find", {
                "source": {"sessionId": sess["id"], "revision": rev_after, "path": str(case_gpkg), "layer": "parcels"},
                "query": "Z903", "field": "CODE", "matchMode": "whole", "matchCase": True,
            }, cookie=cookie, csrf=csrf)
            self.assertEqual(fnew["totalMatches"], rep["replacedCount"])
            _, fold = self._req("POST", "/api/attributes/find", {
                "source": {"sessionId": sess["id"], "revision": rev_after, "path": str(case_gpkg), "layer": "parcels"},
                "query": "Z003", "field": "CODE", "matchMode": "whole", "matchCase": True,
            }, cookie=cookie, csrf=csrf)
            self.assertEqual(fold["totalMatches"], 0)

            # One Undo reverts entire Replace All batch
            st, undone = self._req("POST", "/api/edit/undo", {
                "sessionId": sess["id"], "revision": rev_after
            }, cookie=cookie, csrf=csrf)
            self.assertEqual(st, 200, rep)
            rev_undone = undone["session"]["revision"]
            _, fold_back = self._req("POST", "/api/attributes/find", {
                "source": {"sessionId": sess["id"], "revision": rev_undone, "path": str(case_gpkg), "layer": "parcels"},
                "query": "Z003", "field": "CODE", "matchMode": "whole", "matchCase": True,
            }, cookie=cookie, csrf=csrf)
            self.assertEqual(fold_back["totalMatches"], rep["replacedCount"])
        finally:
            # Close discarding edits safely
            st_snap, snap = self._req("POST", "/api/edit/snapshot", {"sessionId": sess["id"], "offset": 0, "limit": 1}, cookie=cookie, csrf=csrf)
            rev_cur = snap["session"]["revision"] if st_snap == 200 else sess["revision"]
            self._req("POST", "/api/edit/close", {"sessionId": sess["id"], "revision": rev_cur, "discard": True}, cookie=cookie, csrf=csrf)

    def test_column_sort_statistics_summary_and_cancel(self):
        cookie, csrf = self._login()
        source = {"path": str(self.gpkg), "layer": "parcels"}

        def post(route, **data):
            return self._req("POST", "/api/attributes/" + route, {**source, **data}, cookie=cookie, csrf=csrf)

        specs = [{"field": "AREA_M2", "ascending": False}]
        status, page = post("sorted-page", page=1, pageSize=50, sortSpecs=specs)
        self.assertEqual(status, 200, page)
        self.assertEqual([row["id"] for row in page["rows"]], [str(i) for i in range(185, 135, -1)])
        self.assertEqual((page["count"], page["hasMore"]), (235, True))
        status, selected = post("sorted-page", pageSize=50, sortSpecs=specs, selectedFids=["2", "135", "235"])
        self.assertEqual(status, 200, selected)
        self.assertEqual([row["id"] for row in selected["rows"]], ["235", "135", "2"])
        self.assertEqual(post("sorted-page", pageSize=50, sortSpecs=[{"field": "missing"}])[0], 400)

        status, stats = post("statistics", field="AREA_M2", includeDistribution=True)
        self.assertEqual(status, 200, stats)
        self.assertEqual((stats["totalCount"], stats["nullCount"], stats["uniqueCount"]), (235, 0, 235))
        self.assertEqual((stats["min"], stats["max"], stats["median"]), (100.75, 159.25, 130.0))
        self.assertEqual(sum(stats["histogram"]["counts"]), 235)
        status, again = post("statistics", field="AREA_M2", includeDistribution=True, bins=8)
        self.assertEqual(status, 200, again)
        self.assertEqual((again["min"], again["max"], again["median"]), (100.75, 159.25, 130.0))
        self.assertEqual(len(again["histogram"]["bins"]), 9)
        self.assertEqual(sum(again["histogram"]["counts"]), 235)
        status, coded = post("statistics", field="CODE", includeDistribution=True)
        self.assertEqual(status, 200, coded)
        self.assertEqual((coded["totalCount"], coded["uniqueCount"], coded["isNumeric"], coded["nullCount"]), (235, 12, False, 0))

        status, groups = post("summarize", groupField="CODE", valueField="QSDWMC", summaryType="count")
        self.assertEqual(status, 200, groups)
        self.assertEqual((groups["totalGroups"], groups["totalRecords"]), (12, 235))
        self.assertEqual(groups["rows"][0], {"group": "Z001", "count": 20, "numericCount": 0, "value": 20})
        status, groups = post("summarize", groupField="CODE", valueField="AREA_M2", summaryType="sum", selectedFids=["1", "13"])
        self.assertEqual(status, 200, groups)
        self.assertEqual(groups["rows"], [{"group": "Z001", "count": 2, "numericCount": 2, "value": 204.5}])

        mixed = [{"id": i, "properties": {"value": v}} for i, v in enumerate([None, "(空值)", "X", "10"])]
        status, stats = self._req("POST", "/api/attributes/statistics",
            {"features": mixed, "field": "value", "includeDistribution": True}, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 200, stats)
        self.assertEqual((stats["uniqueCount"], stats["nullCount"], stats["numericCount"]), (3, 1, 1))
        self.assertIn("(空值)（文本）", stats["categories"]["labels"])

        epoch = "a" + uuid.uuid4().hex
        self.assertEqual(self._req("POST", "/api/fs/cancel", {"epoch": epoch}, cookie=cookie, csrf=csrf)[0], 200)
        self.assertEqual(post("statistics", field="AREA_M2", epoch=epoch)[0], 409)
        status, _ = self._req("POST", "/api/attributes/sorted-page", source, cookie=cookie)
        self.assertEqual(status, 403)

    def test_calculate_geometry_from_current_draft_and_undo(self):
        cookie, csrf = self._login()
        path = self.tmp / "known_polygon.gpkg"
        geojson = path.with_suffix(".geojson")
        exterior = [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]]
        hole = [[5, 5], [5, 15], [15, 15], [15, 5], [5, 5]]
        geometry = {"type": "Polygon", "coordinates": [exterior, hole]}
        rows = [{"type": "Feature", "geometry": geom, "properties": {"metric": -1.5, "text": "初值"}}
                for geom in (geometry, None)]
        geojson.write_text(json.dumps({"type": "FeatureCollection", "features": rows}), encoding="utf-8")
        gdal_bridge.run("ogr2ogr.exe", "-f", "GPKG", "-a_srs", "EPSG:3857", "-nln", "polygons", str(path), str(geojson))
        status, opened = self._req("POST", "/api/edit/open", {
            "path": str(path), "layer": "polygons", "documentId": "geometry-test", "acknowledgeWrite": True,
        }, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 200, opened)
        session = opened["session"]

        def request(route, **data):
            nonlocal session
            status, result = self._req("POST", "/api/edit/" + route,
                {"sessionId": session["id"], "revision": session["revision"], **data}, cookie=cookie, csrf=csrf)
            if status == 200 and "session" in result:
                session = result["session"]
            return status, result

        def command(operation, **data):
            return request("command", operation=operation, commandId=uuid.uuid4().hex, **data)

        try:
            probe = {"field": "metric", "crsMode": "layer", "previewOnly": True}
            status, preview = command("calculate_geometry", calcType="area", **probe)
            self.assertEqual(status, 200, preview)
            self.assertEqual((preview["count"], preview["skipped"]), (2, 1))
            self.assertEqual(preview["preview"], [{"fid": "1", "before": -1.5, "after": 1100.0}])
            status, preview = command("calculate_geometry", calcType="perimeter", **probe)
            self.assertEqual(status, 200, preview)
            self.assertEqual(preview["preview"][0]["after"], 180)
            status, preview = command("calculate_geometry", calcType="perimeter", field="metric", previewOnly=True)
            self.assertEqual(status, 200, preview)
            self.assertAlmostEqual(preview["preview"][0]["after"], 179.46, delta=0.1)
            status, error = command("calculate_geometry", field="metric", calcType="area", crsMode="projected_epsg", epsg=4326)
            self.assertEqual(status, 400, error)

            updated = {"type": "Polygon", "coordinates": [exterior]}
            status, result = command("replaceGeometry", fids=["1"], geometry=updated, inputCRS="EPSG:3857")
            self.assertEqual(status, 200, result)
            status, result = command("calculate_geometry", calcType="area", field="metric", crsMode="layer", fids=["1"])
            self.assertEqual(status, 200, result)
            self.assertEqual(result["calculatedCount"], 1)
            self.assertEqual(float(request("records", fids=["1"])[1]["rows"][0]["properties"]["metric"]), 1200)
            self.assertEqual(request("undo")[0], 200)
            self.assertEqual(float(request("records", fids=["1"])[1]["rows"][0]["properties"]["metric"]), -1.5)

            expression = 'if_else(field("metric") < 0, 7, 1/0)'
            status, result = command("calculate", field="metric", expression=expression, scope="all", previewOnly=True)
            self.assertEqual(status, 200, result)
            self.assertEqual([float(row["after"]) for row in result["preview"]], [7, 7])
            self.assertEqual(command("calculate", field="metric", expression=expression, scope="all")[0], 200)
            self.assertEqual([float(row["properties"]["metric"]) for row in request("records", fids=["1", "2"])[1]["rows"]], [7, 7])
            self.assertEqual(request("undo")[0], 200)
        finally:
            request("close", discard=True)

        with sqlite3.connect(path) as connection:
            self.assertEqual(connection.execute("SELECT metric FROM polygons ORDER BY fid").fetchall(), [(-1.5,), (-1.5,)])

    def test_table_export_csv_xlsx_html_and_security(self):
        cookie, csrf = self._login()
        joins = [{
            "id": "j1",
            "targetField": "CODE",
            "joinField": "OWNER_CODE",
            "prefix": "own_",
            "joinedFields": ["OWNER_NAME"],
            "joinSource": {"path": str(self.gpkg), "layer": "owners"},
        }]
        cols = [
            {"key": "__fid__", "label": "FID"},
            {"key": "CODE", "label": "编码"},
            {"key": "QSDWMC", "label": "宗地名称"},
            {"key": "__gw_join__:j1:OWNER_NAME", "label": "权属人"},
        ]

        # Reject escape outside workspace upfront cleanly
        st, task_bad = self._req("POST", "/api/tasks", {
            "kind": "table_export",
            "params": {
                "documentId": "doc1",
                "source": {"path": str(self.gpkg), "layer": "parcels"},
                "parent": str(self.tmp),
                "filename": "escape.csv",
                "format": "csv",
                "columns": cols,
            }
        }, cookie=cookie, csrf=csrf)
        if st == 400:
            self.assertEqual(task_bad.get("code"), "DATA_EXPORT_TARGET_INVALID")
        else:
            self.assertEqual(st, 202)
            bad_id = task_bad["task"]["id"]
            for _ in range(40):
                _, detail = self._req("GET", f"/api/tasks/{bad_id}", cookie=cookie)
                if detail["task"]["status"] in ("failed", "completed", "cancelled"):
                    break
                time.sleep(0.05)
            self.assertEqual(detail["task"]["status"], "failed")
        self.assertFalse((self.tmp / "escape.csv").exists())

        # Valid full CSV with joined column + download check
        _, t_csv = self._req("POST", "/api/tasks", {
            "kind": "table_export",
            "params": {
                "documentId": "doc1",
                "source": {"path": str(self.gpkg), "layer": "parcels"},
                "parent": str(self.ws_dir),
                "filename": "full_parcels.csv",
                "format": "csv",
                "columns": cols,
                "joins": joins,
            }
        }, cookie=cookie, csrf=csrf)
        cid = t_csv["task"]["id"]
        for _ in range(60):
            _, detail = self._req("GET", f"/api/tasks/{cid}", cookie=cookie)
            if detail["task"]["status"] in ("completed", "failed", "cancelled"):
                break
            time.sleep(0.05)
        self.assertEqual(detail["task"]["status"], "completed", detail)
        res = detail["task"]["result"]
        self.assertEqual(res["exported"], 235)
        csv_path = Path(res["path"])
        with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        self.assertEqual(rows[0], ["FID", "编码", "宗地名称", "权属人"])
        self.assertEqual(len(rows), 236)
        self.assertEqual(rows[5][3], "权利人_5")

        # Verify download route works cleanly for owning session & blocks foreign
        dst, dbytes = self._req("GET", res["downloadUrl"], cookie=cookie)
        self.assertEqual(dst, 200)
        self.assertIn("SPECIAL_TARGET_ROW_135".encode("utf-8"), dbytes)
        cookie2, _ = self._login()
        fst, _ = self._req("GET", res["downloadUrl"], cookie=cookie2)
        self.assertEqual(fst, 404)

        # Selected Excel export (.xlsx)
        _, t_xlsx = self._req("POST", "/api/tasks", {
            "kind": "table_export",
            "params": {
                "documentId": "doc1",
                "source": {"path": str(self.gpkg), "layer": "parcels"},
                "parent": str(self.ws_dir),
                "filename": "selected_rows.xlsx",
                "format": "xlsx",
                "selectedFids": ["135", "5"],
                "columns": cols,
                "joins": joins,
            }
        }, cookie=cookie, csrf=csrf)
        xid = t_xlsx["task"]["id"]
        for _ in range(60):
            _, xdet = self._req("GET", f"/api/tasks/{xid}", cookie=cookie)
            if xdet["task"]["status"] in ("completed", "failed", "cancelled"):
                break
            time.sleep(0.05)
        self.assertEqual(xdet["task"]["status"], "completed", xdet)
        wb = openpyxl.load_workbook(xdet["task"]["result"]["path"], read_only=True)
        try:
            ws = wb.active
            xrows = list(ws.iter_rows(values_only=True))
        finally:
            wb.close()
        self.assertEqual(xrows[0], ("FID", "编码", "宗地名称", "权属人"))
        self.assertEqual(xrows[1][0], 135)
        self.assertEqual(xrows[1][2], "SPECIAL_TARGET_ROW_135")
        self.assertEqual(xrows[2][0], 5)
        self.assertEqual(xrows[2][3], "权利人_5")


if __name__ == "__main__":
    unittest.main()
