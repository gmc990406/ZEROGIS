import json
import sqlite3
import sys
import tempfile
import threading
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import gdal_bridge
import layer_menu
import local_files
import project_store


@pytest.fixture
def source(monkeypatch):
    work = ROOT / "ZERO-Data" / "work"
    work.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="layer-context-", dir=work) as folder:
        root = Path(folder)
        monkeypatch.setattr(local_files, "WORKSPACE", root)
        monkeypatch.setenv("ZERO_TEMP_DIR", str(root))
        source = root / "样本.geojson"
        source.write_text(json.dumps({"type": "FeatureCollection", "features": [
            {"type": "Feature", "id": fid, "properties": {"label": label},
             "geometry": {"type": "Point", "coordinates": [118 + fid / 1000, 32]}}
            for fid, label in [(7, "first"), (92, "second")]
        ]}), encoding="utf-8")
        yield source


def test_definition_round_trip_and_scale_validation(source):
    target = source.with_suffix(".zglayer")
    layer = {"id": "source-1", "name": "样本", "kind": "point", "visible": True, "order": 0,
             "source": {"scheme": "file", "path": str(source), "layer": "", "format": "geojson", "read_only": True},
             "source_crs": {"authority": "EPSG", "code": 4326, "wkt_name": "EPSG:4326"},
             "scale_range": {"far": 20000, "near": 1500},
             "style": {"color": "#1266aa", "opacity": .5, "radius": 6, "weight": 1}}
    copy = json.loads(json.dumps(layer))
    layer_menu.save_definition(str(target), copy, "tester")
    assert json.loads(target.read_text(encoding="utf-8"))["layer"]["source"]["path"] == source.name
    assert layer_menu.open_definition(str(target), "tester")["layer"] == layer
    with pytest.raises(FileExistsError):
        layer_menu.save_definition(str(target), layer, "tester")
    layer["scale_range"]["near"] = 20001
    with pytest.raises(project_store.ProjectStoreError):
        layer_menu.save_definition(str(target.with_name("invalid.zglayer")), layer, "tester")


@pytest.mark.skipif(not gdal_bridge.available(), reason="project GDAL unavailable")
def test_original_geometry_and_selected_cad_export(source):
    original = source.read_bytes()
    graphics = source.with_suffix(".gpkg")
    params = {"documentId": "map-1", "action": "graphics", "path": str(source), "layer": "",
              "output": str(graphics), "fids": ["92"]}
    progress = lambda *_: None
    cancel = threading.Event()
    task = layer_menu.validate_task(params, "tester")
    result = layer_menu.run_task(task, cancel, progress)
    assert result == {"path": str(graphics), "layer": "graphics", "exported": 1, "skipped": 0, "total": 1}
    assert layer_menu.is_disk_graphics(graphics, "graphics")
    assert gdal_bridge.source_fid_geometries(graphics, "graphics", ["1"])[0]["geometry"] == {
        "type": "Point", "coordinates": [118.092, 32.0]}
    target = source.with_suffix(".dxf")
    params.update(action="dxf", output=str(target))
    result = layer_menu.run_task(layer_menu.validate_task(params, "tester"), cancel, progress)
    assert result["exported"] == 1
    assert target.stat().st_size > 100
    failed = source.with_name("missing.gpkg")
    params.update(action="graphics", output=str(failed), fids=["17"])
    with pytest.raises(ValueError, match="FID"):
        layer_menu.run_task(layer_menu.validate_task(params, "tester"), cancel, progress)
    cancel.set()
    with pytest.raises(layer_menu.GdalCancelled):
        layer_menu.run_task(layer_menu.validate_task(params, "tester"), cancel, progress)
    assert not failed.exists()
    assert source.read_bytes() == original


@pytest.mark.skipif(not gdal_bridge.available(), reason="project GDAL unavailable")
def test_disk_graphics_create_and_add_mixed_geometry(source):
    import gis_core_client
    package = source.with_name("draw.gpkg")

    def run(**params):
        spec = layer_menu.validate_task({"documentId": "map-1", **params}, "tester")
        return layer_menu.run_task(spec, threading.Event(), lambda *_: None)

    assert run(action="graphics_create", output=str(package))["total"] == 0
    geometries = [
        {"type": "Point", "coordinates": [118, 32]},
        {"type": "LineString", "coordinates": [[118, 32], [119, 33]]},
        {"type": "Polygon", "coordinates": [[[118, 32], [119, 32], [119, 33], [118, 32]]]},
    ]
    try:
        if gis_core_client.EXE.is_file():
            assert gis_core_client.register("graphics-test", str(package), "graphics")["layer"]["count"] == 0
        for i, geometry in enumerate(geometries, 1):
            assert run(action="graphics_append", path=str(package), geometry=geometry)["total"] == i
        if gis_core_client.EXE.is_file():
            assert gis_core_client.register("graphics-test", str(package), "graphics")["layer"]["count"] == 3
    finally:
        gis_core_client.release_dataset(package)
    rows = gdal_bridge.source_fid_geometries(package, "graphics", ["1", "2", "3"])
    assert [item["geometry"] for item in rows] == geometries
    connection = sqlite3.connect(package)
    try:
        assert connection.execute("SELECT COUNT(*) FROM rtree_graphics_geom").fetchone() == (3,)
        assert connection.execute("SELECT geometry_type_name FROM gpkg_geometry_columns").fetchone() == ("GEOMETRY",)
    finally:
        connection.close()
