"""Real FileGDB batch session and progress regression."""

import hashlib
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import uuid

import test_editor_v1 as baseline


class EditorOpenBatch(unittest.TestCase):
    def setUp(self):
        self.core, self.editor = baseline.core, baseline.editor
        work = TemporaryDirectory(prefix="open-batch-", dir=os.environ.get("ZERO_TEMP_DIR"))
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.source = self.folder / "shared.gdb"
        self.service = self.editor.EditorService(self.folder / "drafts")
        self.addCleanup(self.core.shutdown)
        fixture = Path(__file__).resolve().parents[1] / "release/workspace/编辑模块手测/编辑测试_原始副本.gpkg"
        ogr = self.core.GDAL / "bin/gdal/apps/ogr2ogr.exe"
        for options, original, layer in (
            (["-f", "OpenFileGDB"], "parcels", "parcels"),
            (["-update"], "parcels", "other"),
            (["-update", "-nlt", "NONE"], "observations", "observations"),
        ):
            p = subprocess.run([str(ogr), *options, "-nln", layer, str(self.source), str(fixture), original],
                               env=self.core.env(), capture_output=True, text=True, encoding="utf-8", timeout=25)
            self.assertEqual(p.returncode, 0, p.stderr)

    def signatures(self):
        return {entry.name: hashlib.sha256(entry.read_bytes()).hexdigest() for entry in self.source.iterdir()
                if entry.is_file() and entry.suffix.casefold() not in (".lock", ".lck")}

    def layer(self, layer_id, layer, **values):
        return {"layerId":layer_id,"layer":layer,"path":str(self.source),**values}

    def open(self, owner, layers, progress=None):
        return self.service.open_batch(owner, "account", {"documentId":"map", "layers":layers}, on_progress=progress)

    def test_all_layers_are_usable_before_the_batch_returns(self):
        hashes = self.signatures()
        progress = []
        layers = [
            self.layer("a","parcels"),
            self.layer("b","other",visible=False),
            self.layer("c","observations",kind="table"),
            self.layer("alias","parcels"),
            self.layer("missing","missing"),
            {"layerId":"raster","kind":"raster"},
        ]
        with patch.object(self.core, "edit_call", wraps=self.core.edit_call) as call:
            result = self.open("owner", layers, progress.append)
        self.assertEqual([args.args[0] for args in call.call_args_list], ["editcore_open_gdb"])
        self.assertEqual(len(call.call_args.kwargs["layers"]), 4)
        self.assertEqual(result["fileGdbGroups"], 1)
        self.assertEqual([event["completed"] for event in progress], list(range(1,7)))
        self.assertEqual({event["layerId"] for event in progress},{item["layerId"] for item in layers})
        self.assertEqual(result["opened"],4)
        self.assertEqual(result["items"][3]["session"]["id"],result["items"][0]["session"]["id"])
        self.assertEqual([item["code"] for item in result["items"][4:]],["LAYER_UNAVAILABLE","CAPABILITY_DENIED"])
        self.assertEqual(self.signatures(),hashes)

        for item in result["items"][:3]:
            session=item["session"]
            self.assertEqual(session["editRuntime"]["engine"],"QGIS C++")
            rows=self.service.dispatch("owner","account","/api/edit/page",{"sessionId":session["id"],"pageSize":1})["rows"]
            applied=self.service.dispatch("owner","account","/api/edit/command",{
                "sessionId":session["id"],"revision":session["revision"],"commandId":uuid.uuid4().hex,
                "operation":"setAttributes","fids":[str(rows[0]["id"])],"values":{"name":"batch-test"},
            })
            self.assertEqual(applied["editEngine"],"QGIS C++")
        self.assertEqual(self.signatures(),hashes)

    def test_retry_returns_existing_lease_and_other_login_cannot_take_it(self):
        layers = [self.layer("a","parcels"),self.layer("b","other")]
        original = self.open("first",layers)
        retry = self.open("first",layers)
        self.assertEqual(retry["fileGdbGroups"],0)
        self.assertEqual([item["session"]["id"] for item in original["items"]],
                         [item["session"]["id"] for item in retry["items"]])
        self.assertTrue(all(item["shared"] for item in retry["items"]))
        other = self.open("second",layers)
        self.assertEqual(other["opened"],0)
        self.assertTrue(all(item["code"]=="SOURCE_LEASED" for item in other["items"]))

    def test_preparation_starts_after_the_first_committed_geometry_draft(self):
        jobs = []
        self.service.prepare_tables_with(lambda function, *args: jobs.append(args))
        native = self.service._native

        def open_with_large_counts(s, operation, **kwargs):
            if operation == "open_gdb":
                progress = kwargs["on_open_progress"]

                def existing_large_layer(event):
                    if event["result"]["ok"]:
                        event["result"]["session"]["info"]["count"] = 370_000
                    progress(event)

                kwargs["on_open_progress"] = existing_large_layer
            return native(s, operation, **kwargs)

        with patch.object(self.service, "_native", side_effect=open_with_large_counts):
            opened = self.open("owner", [self.layer("a", "parcels"), self.layer("b", "other")])
        self.assertEqual(opened["opened"], 2)
        session = opened["items"][1]["session"]
        unit = {"sessionId": session["id"], "revision": session["revision"]}
        self.service.dispatch("owner", "account", "/api/edit/snapshot", unit)
        self.assertEqual(jobs, [])
        with self.assertRaises(self.editor.EditError):
            self.service.dispatch("owner", "account", "/api/edit/prepare-table", unit)
        ring = [[118,31],[118.0001,31],[118.0001,31.0001],[118,31.0001],[118,31]]
        multi = session["info"]["geometryType"].lower().replace(" ", "").startswith("multipolygon")
        geometry = {"type":"MultiPolygon","coordinates":[[ring]]} if multi else {"type":"Polygon","coordinates":[ring]}
        applied = self.service.dispatch("owner", "account", "/api/edit/command", {
            **unit, "commandId":uuid.uuid4().hex, "operation":"create", "inputCRS":"EPSG:4326",
            "geometry":geometry, "properties":{"name":"draft-timing","area":"1.25"},
        })
        self.assertTrue(applied["session"]["dirty"])
        timing = applied["draftTimingMs"]
        self.assertGreaterEqual(timing["nativeDraftMs"], timing["sqliteCommitMs"])
        self.assertGreater(timing["qgisApplyMs"], 0)
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0][1].layer, "other")

    def test_batch_close_releases_clean_units_and_retains_an_independent_draft(self):
        sessions = [item["session"] for item in self.open("owner", [
            self.layer("a", "parcels"), self.layer("b", "other"),
            self.layer("c", "observations", kind="table")])["items"]]
        dirty = sessions[1]
        fid = self.service.dispatch("owner", "account", "/api/edit/page",
                                    {"sessionId": dirty["id"], "pageSize": 1})["rows"][0]["id"]
        change = self.service.dispatch("owner","account","/api/edit/command",{
            "sessionId":dirty["id"],"revision":dirty["revision"],"commandId":uuid.uuid4().hex,
            "operation":"setAttributes","fids":[str(fid)],"values":{"name":"keep-draft"},
        })
        sessions[1] = change["session"]
        units = [{"sessionId": item["id"], "revision": item["revision"]} for item in sessions]
        data = {"documentId": "map", "units": units}
        with patch.object(self.core,"edit_call",wraps=self.core.edit_call) as native:
            result = self.service.finish_batch("owner", "account", data, "edit_close")
        self.assertEqual([call.args[0] for call in native.call_args_list], ["editcore_close_batch"])
        self.assertEqual([item.get("code") for item in result["items"]], [None,"UNSAVED_CHANGES",None])
        self.assertEqual((result["closed"],result["failed"]), (2,1))
        snapshot = self.service.dispatch("owner","account","/api/edit/snapshot",units[1])["session"]
        self.assertTrue(snapshot["dirty"])
        self.assertEqual(snapshot["undo"],1)
        foreign = self.service.finish_batch("foreign","account",
            {"documentId":"elsewhere","units":[units[1]],"discard":True},"edit_close")
        self.assertEqual(foreign["items"][0]["code"],"SESSION_NOT_FOUND")
        stale = {"sessionId":units[1]["sessionId"],"revision":units[1]["revision"]-1}
        guarded = self.service.finish_batch("owner","account",
            {"documentId":"map","units":[stale],"discard":True},"edit_close")
        self.assertEqual(guarded["items"][0]["code"],"REVISION_MISMATCH")

    def test_save_and_end_reports_preflight_failures_and_can_retry(self):
        items = self.open("owner", [self.layer("a","parcels"), self.layer("b","other"),
                                    self.layer("c","observations",kind="table")])["items"]
        units = []
        for item in items:
            session = item["session"]
            if item["layerId"] != "c":
                page = self.service.dispatch("owner","account","/api/edit/page",
                                             {"sessionId":session["id"],"pageSize":1})
                session = self.service.dispatch("owner","account","/api/edit/command",{
                    "sessionId":session["id"],"revision":session["revision"],"commandId":uuid.uuid4().hex,
                    "operation":"setAttributes","fids":[str(page["rows"][0]["id"])],"values":{"name":"batch-save"},
                })["session"]
            units.append({"sessionId":session["id"],"revision":session["revision"],"save":session["dirty"]})
        hashes = self.signatures()
        stale = {**units[1],"revision":units[1]["revision"]-1}
        result = self.service.finish_batch("owner","account",
            {"documentId":"map","units":[units[0],stale,units[2]]},"edit_save_end")
        self.assertEqual((result["saved"],result["closed"],result["failed"]),(0,1,2))
        self.assertEqual([item.get("code") for item in result["items"]],
                         ["SAVE_PREFLIGHT_FAILED","REVISION_MISMATCH",None])
        self.assertEqual(self.signatures(),hashes)
        result = self.service.finish_batch("owner","account",
            {"documentId":"map","units":units[:2]},"edit_save_end")
        self.assertEqual((result["saved"],result["closed"],result["failed"]),(2,2,0))
        self.assertTrue(all(item["commit"]["durability"]=="COMMITTED" for item in result["items"]))
        self.assertEqual(result["items"][0]["commit"]["fileStageStats"]["batchLayers"],2)
        self.assertNotIn("fileStageStats",result["items"][1]["commit"])
        self.assertFalse(self.service.has_open("owner"))

    def test_shared_save_applies_spatial_and_nonspatial_changes(self):
        units,readback=[],[]
        spatial_indexes={entry.name: (hashlib.sha256(entry.read_bytes()).hexdigest(),entry.stat().st_mtime_ns)
                         for entry in self.source.glob("*.spx")}
        self.assertTrue(spatial_indexes)
        for item in self.open("owner",[self.layer("a","parcels"),
                                         self.layer("b","observations",kind="table")])["items"]:
            session=item["session"]
            self.assertTrue(session["editRuntime"]["fileGdbIndexBatch"])
            selector={"sessionId":session["id"],"revision":session["revision"]}
            page=self.service.dispatch("owner","account","/api/edit/page",{**selector,"pageSize":1})
            fid=str(page["rows"][0]["id"])
            new_value="shared-"+item["layerId"]
            result=self.service.dispatch("owner","account","/api/edit/command",{
                **selector,"commandId":uuid.uuid4().hex,"operation":"setAttributes",
                "fids":[fid],"values":{"name":new_value}})
            self.assertEqual(result["editEngine"],"QGIS C++")
            units.append({**selector,"revision":result["session"]["revision"]})
            readback.append((session["layer"],fid,new_value))
        tokens=["old-test-1","old-test-2"]
        for token in tokens:
            self.core.SOURCES[("owner",token)]=(str(self.source),"parcels")
            self.addCleanup(self.core.SOURCES.pop,("owner",token),None)
        units[0]["tokens"]=tokens
        with patch.object(self.core,"call",wraps=self.core.call) as native:
            result=self.service.finish_batch("owner","account",{"documentId":"map","units":units},"edit_save")
        self.assertEqual(sum(call.args[0]=="layers" for call in native.call_args_list),1)
        self.assertEqual(result["timingMs"]["catalogReads"],1)
        self.assertGreater(result["timingMs"]["catalogMs"],0)
        registrations=result["items"][0]["registrations"]
        self.assertEqual(list(registrations),tokens)
        for registration in registrations.values():
            self.addCleanup(self.core.SOURCES.pop,("owner",registration["id"]),None)
        self.assertEqual(len({registration["id"] for registration in registrations.values()}),2)
        self.assertGreater(result["items"][0]["commit"]["fileTimingMs"]["rowWriteMs"],0)
        self.assertGreater(result["items"][0]["commit"]["fileTimingMs"]["qgisCommitMs"],0)
        self.assertEqual(result["items"][0]["commit"]["fileTimingMs"]["qgisSpatialRefreshes"],0)
        timing=result["items"][0]["commit"]["fileTimingMs"]
        stage=result["items"][0]["commit"]["fileStageStats"]
        self.assertEqual(timing["stageCheckHashedBytes"]+timing["stageCheckReusedBytes"], stage["privateBytes"])
        self.assertEqual(timing["stageSeedsOffered"],timing["stageSeedsReused"]+timing["stageSeedsRejected"])
        self.assertEqual({entry.name: (hashlib.sha256(entry.read_bytes()).hexdigest(),entry.stat().st_mtime_ns)
                          for entry in self.source.glob("*.spx")},spatial_indexes)
        self.assertTrue(all(item["commit"]["commitEngine"]=="QGIS C++" for item in result["items"]))
        self.assertEqual((result["saved"],result["closed"],result["failed"]),(2,0,0))
        self.assertEqual(result["items"][0]["commit"]["fileStageStats"]["batchLayers"],2)
        for layer,fid,expected in readback:
            rows=self.core.call("edit_rows",schemaVersion=1,path=str(self.source),layer=layer,fids=[fid],full=True)["rows"]
            self.assertEqual(rows[0]["properties"]["name"],expected)
