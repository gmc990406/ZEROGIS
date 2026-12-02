"""FileGDB display cache regression with real native workers and isolated data."""

import base64
import hashlib
import json
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import uuid

import test_editor_v1 as baseline
from test_gis_v2_core import proto_fields


def polygon(x, y=32.45):
    return {"type": "MultiPolygon", "coordinates": [[[
        [x, y], [x + .001, y], [x + .001, y + .001], [x, y + .001], [x, y],
    ]]]}


def tile_at(lon, lat, level=15):
    size = 1 << level
    return (level, int((lon + 180) / 360 * size),
            int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * size))


class FileGdbDisplayDelta(TestCase):
    def setUp(self):
        self.core, self.editor = baseline.core, baseline.editor
        temporary = TemporaryDirectory(prefix="gdb-delta-", dir=os.environ.get("ZERO_TEMP_DIR"))
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.cache = self.folder / "cache"
        self.cache.mkdir()
        self.addCleanup(self.restart)
        self.enterContext(patch.object(self.core, "index_cache_dir", return_value=self.cache))
        if candidate := os.environ.get("ZEROGIS_DELTA_CANDIDATE"):
            self.enterContext(patch.object(self.core, "EXE", Path(candidate)))
            self.enterContext(patch.object(self.core, "EDIT_CORE_EXE", Path(candidate)))
        self.source = self.folder / "fixture.gdb"
        self.shape_file = self.folder / "rows.geojson"
        self.shape_file.write_text(json.dumps({
            "type": "FeatureCollection", "features": [
                {"type": "Feature", "properties": {"name": name}, "geometry": polygon(lon)}
                for name, lon in (("move", 118.330), ("delete", 118.331), ("keep", 118.370))
            ],
        }), encoding="utf-8")
        for layer in ("parcels", "neighbors"):
            flags = ["-update"] if self.source.exists() else ["-f", "OpenFileGDB"]
            self.ogr(*flags, str(self.source), str(self.shape_file), "-nln", layer, "-nlt", "MULTIPOLYGON")
        self.service = self.editor.EditorService(self.folder / "draft")
        self.ids = None

    def ogr(self, *args):
        # Both subprocesses use the released application GDAL dependencies.
        import subprocess
        result = subprocess.run([str(self.core.GDAL / "bin/gdal/apps/ogr2ogr.exe"), *args],
            env=self.core.env(), cwd=self.folder, capture_output=True, encoding="utf-8", timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    def restart(self):
        for worker in (*self.core.WORKERS, *self.core.CONTROL_WORKERS, *self.core.INDEX_WORKERS):
            worker.kill()

    def warm(self):
        self.restart()
        # Existing users already have GWI/GWS keyed by the old whole-source stamp.
        with patch.object(self.core, "EXE", self.core.ROOT / "native/bin/EditCoreV4GdbFlow/geoworkspace_gis_core.exe"):
            for layer in ("parcels", "neighbors"):
                result = self.native("index_build", layer, force=True)
                self.assertTrue(result["diskPersisted"] and result["displayPersisted"])
            self.restart()
        return self.base_hashes()

    def base_hashes(self):
        return {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                for path in self.cache.iterdir() if path.suffix in (".gwi", ".gws")}

    def native(self, operation, layer="parcels", **args):
        return self.core.call(operation, path=str(self.source), layer=layer, **args)

    def open(self):
        self.session = self.service.open("owner", "user", {
            "path": str(self.source), "layer": "parcels", "documentId": "map",
        })["session"]
        self.ids = {row["properties"]["name"]: str(row["id"]) for row in self.edit("page")["rows"]}

    def edit(self, endpoint, **values):
        result = self.service.dispatch("owner", "user", "/api/edit/" + endpoint, {
            "sessionId": self.session["id"], "revision": self.session["revision"], **values,
        })
        self.session = result.get("session", self.session)
        return result

    def command(self, kind, **values):
        return self.edit("command", operation=kind, commandId=uuid.uuid4().hex, **values)

    def save(self):
        plan = self.edit("plan")["plan"]
        result = self.edit("execute", commitId=plan["commitId"], planHash=plan["planHash"])
        self.assertEqual(result["durability"], "COMMITTED")
        return result

    def tile_fids(self, longitude, layer="parcels"):
        z, x, y = tile_at(longitude, 32.4505)
        wire = base64.b64decode(self.native("tile", layer, z=z, x=x, y=y)["contentBase64"])
        return {str(fid) for field, layer_data in proto_fields(wire) if field == 3
                for kind, feature in proto_fields(layer_data) if kind == 2
                for key, fid in proto_fields(feature) if key == 1}

    def assert_warm(self, expected_updates, layer="parcels"):
        result = self.native("index_status", layer)
        self.assertTrue(result["diskPersisted"] and result["displayPersisted"], result)
        self.assertEqual(result["updatedGeometryCount"], expected_updates)
        return result

    def prepare_shared_geometry(self):
        units = []
        for index,name in enumerate(("parcels","neighbors")):
            self.session = self.service.open("owner","user",{
                "path":str(self.source),"layer":name,"documentId":"map"})["session"]
            fid = str(self.edit("page")["rows"][0]["id"])
            self.command("replaceGeometry",fids=[fid],geometry=polygon(118.44+index*.01),inputCRS="EPSG:4326")
            units.append({"sessionId":self.session["id"],"revision":self.session["revision"]})
        return {"documentId":"map","units":units}

    def test_shared_publication_preserves_two_layers_display_caches(self):
        before = self.warm()
        data = self.prepare_shared_geometry()
        result = self.service.finish_batch("owner","user",data,"edit_save")
        self.assertEqual((result["saved"],result["failed"]),(2,0),result["items"])
        stats = result["items"][0]["commit"]["fileStageStats"]
        self.assertEqual((stats["batchLayers"],stats["displayGeometryChanges"]),(2,2))
        self.restart()
        for layer,lon in (("parcels",118.4405),("neighbors",118.4505)):
            self.assert_warm(1,layer)
            self.assertEqual(self.tile_fids(lon,layer),{"1"})
            self.assertNotIn("1",self.tile_fids(118.3305,layer))
        self.assertEqual(self.base_hashes(),before)

    def test_shared_recovery_after_source_swap_confirms_every_session(self):
        data = self.prepare_shared_geometry()
        original_write_source = self.core.write_source

        def interrupt_after_swap(path, **kw):
            self.assertEqual(Path(path),self.source)
            with original_write_source(path,**kw):
                root, = self.folder.glob(".zgw-edit-*")
                self.source.rename(root / "old" / self.source.name)
                (root / "new" / self.source.name).rename(self.source)
                self.core.CONTROL_WORKERS[0].proc.kill()
                raise OSError("Simulated worker interruption after the file exchange")

        with patch.object(self.core,"write_source",side_effect=interrupt_after_swap):
            result = self.service.finish_batch("owner","user",data,"edit_save")
        self.assertEqual((result["saved"],result["failed"]),(0,2))
        recovered = self.service.recover_owner("next-login","user")
        self.assertEqual(len(recovered["completed"]),1)
        self.assertFalse(recovered["blocked"])
        self.assertFalse(list(self.folder.glob(".zgw-edit-*")))
        for name,lon in (("parcels",118.4405),("neighbors",118.4505)):
            self.assertEqual(self.tile_fids(lon,name),{"1"})
            session = self.service.open("owner","user",{
                "path":str(self.source),"layer":name,"documentId":"map"})["session"]
            self.assertFalse(session["dirty"])

    def test_shared_gate_failure_preserves_all_drafts_and_source(self):
        data = self.prepare_shared_geometry()
        saved_files = {p.name: hashlib.sha256(p.read_bytes()).digest() for p in self.source.iterdir()}
        failures = (("SOURCE_BUSY",self.core.CoreBusy("publication unavailable")),
                    ("BATCH_SOURCE_CONFLICT",self.editor.SourceError("SOURCE_CONFLICT","source changed")))
        for code, failure in failures:
            with self.subTest(code=code):
                with patch.object(self.core,"write_source",side_effect=failure):
                    result = self.service.finish_batch("owner","user",data,"edit_save")
                self.assertEqual((result["saved"],result["failed"]),(0,2))
                self.assertEqual([item["code"] for item in result["items"]],[code,code])
                self.assertEqual(saved_files,{p.name: hashlib.sha256(p.read_bytes()).digest() for p in self.source.iterdir()})
                self.assertFalse(list(self.folder.glob(".zgw-edit-*")))
                for item in data["units"]:
                    session = self.service.dispatch("owner","user","/api/edit/snapshot",item)["session"]
                    self.assertEqual((session["state"],session["dirty"]),("dirty",True))
        retry = self.service.finish_batch("owner","user",data,"edit_save")
        self.assertEqual((retry["saved"],retry["failed"]),(2,0))

    def test_repeated_saves_and_restart_reuse_old_geometry_and_neighbor(self):
        baseline_hashes = self.warm()
        self.open()
        moved, deleted, kept = (self.ids[name] for name in ("move", "delete", "keep"))
        self.command("setAttributes", fids=[kept], values={"name": "renamed"})
        self.assertEqual(self.save()["fileStageStats"]["displayGeometryChanges"], 0)
        self.restart()
        self.assert_warm(0)
        self.assert_warm(0, "neighbors")
        self.assertEqual(self.tile_fids(118.3305), {moved, deleted})

        self.command("replaceGeometry", fids=[moved], geometry=polygon(118.440), inputCRS="EPSG:4326")
        self.command("delete", fids=[deleted])
        temp = self.command("create", geometry=polygon(118.441), inputCRS="EPSG:4326",
                            properties={"name": "insert"})["changedFids"][0]
        result = self.save()
        self.assertEqual(result["fileStageStats"]["displayGeometryChanges"], 3)
        new_fid = result["idMap"][temp]
        self.restart()

        self.assertEqual(self.assert_warm(3)["indexedFeatures"], 3)
        self.assert_warm(0, "neighbors")
        self.assertEqual(self.tile_fids(118.3305), set())
        self.assertEqual(self.tile_fids(118.4405), {moved, new_fid})
        self.assertEqual(self.tile_fids(118.3705), {kept})
        self.assertEqual(self.tile_fids(118.3305, "neighbors"), {moved, deleted})
        self.assertEqual(self.base_hashes(), baseline_hashes)
        self.assertTrue(self.native("index_build", force=True)["cached"])
        self.assertEqual(self.base_hashes(), baseline_hashes)
        self.edit("close", discard=False)

        self.restart()
        # An external writer did not publish matching FID changes.
        self.ogr("-update", "-append", str(self.source), str(self.shape_file), "-nln", "parcels")
        self.assertFalse(self.native("index_status")["diskPersisted"])
        self.assert_warm(0, "neighbors")

    def test_cancelled_publication_keeps_previous_generation(self):
        hashes = self.warm()
        self.open()
        moved = self.ids["move"]
        self.command("replaceGeometry", fids=[moved], geometry=polygon(118.440), inputCRS="EPSG:4326")
        with patch.object(self.core, "write_source", side_effect=self.core.CoreBusy("simulated publication contention")):
            with self.assertRaises(self.editor.EditError):
                self.save()
        self.restart()
        self.assert_warm(0)
        self.assertIn(moved, self.tile_fids(118.3305))
        self.assertNotIn(moved, self.tile_fids(118.4405))
        self.assertEqual(self.base_hashes(), hashes)

    def test_attribute_tile_invalidation_respects_style_field_and_extent(self):
        change = self.editor._render_change({
            "layer": "parcels", "otherLayers": [], "precise": True,
            "bounds3857": [[-50, -50, 50, 50]], "geometryChanged": False, "fields": ["name"],
        }, "parcels")
        def hit(layer, z=0, x=0, y=0, field="", label=""):
            return self.core._tile_in_display_change((str(self.source), layer, z, x, y, field, (), "none", label), change)
        self.assertFalse(hit("parcels"))
        self.assertFalse(hit("parcels", field="score"))
        self.assertTrue(hit("parcels", label="name"))
        self.assertFalse(hit("parcels", 10, 0, 0, label="name"))
        self.assertFalse(hit("neighbors", label="name"))

    def test_product_cache_survives_scheduled_expiry(self):
        import gis_index_housekeeping as housekeeping

        with patch.object(housekeeping, "_ROOT", self.folder.resolve()):
            target, state, _ = housekeeping.locations(self.folder)
            target.mkdir(parents=True)
            state.write_text('{"last_success_unix":1}', encoding="utf-8")
            receipt = target / "0123456789abcdef.gwi.delta"
            receipt.write_text("delta", encoding="utf-8")
            result = housekeeping.purge(clock=10 * housekeeping.INTERVAL_SECONDS)
        self.assertEqual(result["state"], "preserved_product_cache")
        self.assertEqual(receipt.read_text(encoding="utf-8"), "delta")
