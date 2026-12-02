"""Regression checks for the original data-source contracts."""

import os
from pathlib import Path
import sys
from unittest import mock

import pytest

RELEASE = Path(__file__).resolve().parents[1] / "release"
sys.path.insert(0, str(RELEASE / "server"))
import arcgis_edit
import layer_sources
import mssql_edit
from edit_original_db import SourceError


def test_sql_server_catalog_keeps_plain_tables_and_real_spatial_columns():
    layers = [
        {"name": "dbo.records", "fidColumnName": "PK", "geometryFields": [{"name": "", "type": "Geometry"}]},
        {"name": "maps.points", "fidColumnName": "ID", "geometryFields": [
            {"name": "Shape", "type": "Point", "coordinateSystem": {"id": {"authority": "EPSG", "code": 4326}, "wkt": "definition"}}]},
    ]
    with mock.patch.object(layer_sources, "database_capabilities", return_value=[{"id": "mssql", "available": True}]), \
            mock.patch.object(layer_sources, "_remote_gdal", return_value={"layers": layers}):
        table, vector = layer_sources.catalog_database({"platform": "mssql"})
    assert table["metadata"]["kind"] == "table"
    assert table["metadata"]["fidField"] == "PK"
    assert vector["metadata"]["schema"] == "maps"
    assert vector["metadata"]["table"] == "points"
    assert vector["metadata"]["geometryColumn"] == "Shape"
    assert vector["metadata"]["geometrySrid"] == 4326


def test_sql_server_requires_registry_visibility_before_raw_writes():
    denied = mock.Mock(side_effect=[[], [{"catalog_visible": 0, "database_read": 0}]])
    with pytest.raises(SourceError, match="无法确认"):
        mssql_edit.is_registered(denied, "dbo", "parcels")
    registered = mock.Mock(side_effect=[[{"schema_name": "sde", "table_name": "SDE_table_registry"}], [{"present": 1}]])
    assert mssql_edit.is_registered(registered, "dbo", "parcels")


def test_arcgis_binding_sends_the_original_workspace_identity(tmp_path):
    source = tmp_path / "connection.sde"
    source.write_bytes(b"synthetic connection descriptor")
    config = {"url": str(source), "workspaceIdentity": "digest-from-arcgis"}
    with mock.patch.object(arcgis_edit.WORKER, "call") as call:
        arcgis_edit.bind(config, {"id": "owner.parcels"})
    call.assert_called_once_with("bind", {"workspace": str(source.resolve()), "name": "owner.parcels",
                                         "identity": "digest-from-arcgis"}, None)
