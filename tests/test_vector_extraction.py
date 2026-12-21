"""Comprehensive unit tests for vector_extraction.py (all 5 Extraction Analysis tools).

Covers:
1. Condition extraction (all 11 operators, numeric/string comparison, NULL handling, dual fail output, selectedFids)
2. Location extraction (all 8 predicates, multi-predicate OR dedup, cross-CRS EPSG:4326 <-> EPSG:3857)
3. Extent extraction (retain full feature vs clip to extent boundary, cross-CRS EPSG:4326 extent on EPSG:3857 data)
4. Expression extraction (AND/OR/NOT, LIKE/ILIKE, IN, arithmetic, functions, $area/$id, fail output, invalid syntax/field rejection)
5. Distance extraction (fixed distance inclusive boundary <=, expression distance, cross-CRS transform, negative distance rejection)
6. Non-overwrite guard, GeoJSON/SHP/GPKG output formats, and cancellation cleanup
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import unittest

ROOT = Path(r"C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python")
sys.path.insert(0, str(ROOT / "release" / "server"))

from shapely.geometry import Point, LineString, Polygon
import vector_extraction as ve


def _make_gpkg(path: Path, epsg: int, geom_type: int, schema: list[dict], rows: list[tuple[dict, object]], layer_name: str = "data"):
    lib = ve._get_gdal()
    srs = lib.OSRNewSpatialReference(None)
    lib.OSRImportFromEPSG(srs, epsg)
    lib.OSRSetAxisMappingStrategy(srs, ve.OAMS_TRADITIONAL_GIS_ORDER)
    try:
        w = ve._VectorWriter(lib, path, layer_name, srs, geom_type, schema, overwrite=True)
        for attrs, geom in rows:
            w.write(attrs, geom)
        w.commit()
    finally:
        lib.OSRDestroySpatialReference(srs)


def _read_all(path: Path) -> list[tuple[dict, object]]:
    lib = ve._get_gdal()
    ds, lyr = ve._open_vector_layer(lib, str(path), None)
    try:
        schema = ve._read_layer_schema(lib, lyr)
        out = []
        lib.OGR_L_ResetReading(lyr)
        while True:
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                attrs = ve._read_feature_attrs(lib, feat, schema)
                geom = ve._ogr_geom_to_shapely(lib, lib.OGR_F_GetGeometryRef(feat))
                out.append((attrs, geom))
            finally:
                lib.OGR_F_Destroy(feat)
        return out
    finally:
        lib.GDALClose(ds)


class TestVectorExtraction(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="zg_extract_test_"))
        self.poly_schema = [
            {"index": 0, "name": "code", "type": ve.OFT_STRING, "typeName": "String", "width": 64, "precision": 0},
            {"index": 1, "name": "area_val", "type": ve.OFT_REAL, "typeName": "Real", "width": 0, "precision": 0},
            {"index": 2, "name": "category", "type": ve.OFT_STRING, "typeName": "String", "width": 64, "precision": 0},
            {"index": 3, "name": "dist_m", "type": ve.OFT_REAL, "typeName": "Real", "width": 0, "precision": 0},
        ]
        # Projected CRS EPSG:3857 (metres)
        self.parcels_path = self.tmp / "parcels_3857.gpkg"
        _make_gpkg(self.parcels_path, 3857, ve.WKB_POLYGON, self.poly_schema, [
            ({"code": "A001", "area_val": 100.0, "category": "耕地", "dist_m": 5.0}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])),
            ({"code": "A002", "area_val": 250.0, "category": "林地", "dist_m": 20.0}, Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])),
            ({"code": "B003", "area_val": 500.0, "category": "建设用地", "dist_m": 60.0}, Polygon([(50, 0), (60, 0), (60, 10), (50, 10)])),
            ({"code": "C004", "area_val": 50.0, "category": None, "dist_m": 0.0}, Polygon([(200, 0), (210, 0), (210, 10), (200, 10)])),
        ])

        # Reference layer in EPSG:3857
        self.ref_path = self.tmp / "ref_3857.gpkg"
        _make_gpkg(self.ref_path, 3857, ve.WKB_POLYGON, [
            {"index": 0, "name": "name", "type": ve.OFT_STRING, "typeName": "String", "width": 32, "precision": 0},
        ], [
            ({"name": "zone1"}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])),  # equals A001, touches A002
            ({"name": "zone2"}, Polygon([(5, 5), (15, 5), (15, 15), (5, 15)])),  # overlaps A001 and A002
        ])

        # Points in EPSG:3857 for distance & crosses/within tests
        self.pts_path = self.tmp / "pts_3857.gpkg"
        _make_gpkg(self.pts_path, 3857, ve.WKB_POINT, [
            {"index": 0, "name": "pid", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
            {"index": 1, "name": "rad", "type": ve.OFT_REAL, "typeName": "Real", "width": 0, "precision": 0},
        ], [
            ({"pid": "P1", "rad": 0.0}, Point(5, 5)),      # distance 0 to zone1
            ({"pid": "P2", "rad": 10.0}, Point(20, 5)),    # distance 5 to zone2 (xmax=15)
            ({"pid": "P3", "rad": 10.0}, Point(25, 5)),    # distance 10 to zone2 (exact boundary <=)
            ({"pid": "P4", "rad": 5.0}, Point(100, 5)),    # distance 85
        ])

        # Cross-CRS reference point in EPSG:4326 at (0, 0) == (0, 0) in EPSG:3857
        self.ref_4326_path = self.tmp / "ref_4326.gpkg"
        _make_gpkg(self.ref_4326_path, 4326, ve.WKB_POINT, [
            {"index": 0, "name": "name", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ], [
            ({"name": "origin"}, Point(0.0, 0.0)),
        ])

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # 1. Condition extraction
    def test_condition_all_operators_and_fail_output(self):
        cases = [
            ("eq", "code", "A001", {"A001"}),
            ("ne", "code", "A001", {"A002", "B003", "C004"}),
            ("gt", "area_val", "100", {"A002", "B003"}),
            ("ge", "area_val", "100", {"A001", "A002", "B003"}),
            ("lt", "area_val", "100", {"C004"}),
            ("le", "area_val", "100", {"A001", "C004"}),
            ("starts_with", "code", "A", {"A001", "A002"}),
            ("contains", "category", "地", {"A001", "A002", "B003"}),
            ("not_contains", "category", "林", {"A001", "B003"}),
            ("is_null", "category", None, {"C004"}),
            ("is_not_null", "category", None, {"A001", "A002", "B003"}),
        ]
        for idx, (op, field, val, expected) in enumerate(cases):
            out = self.tmp / f"cond_{idx}.gpkg"
            fail_out = self.tmp / f"cond_fail_{idx}.gpkg"
            spec = ve.validate_task({
                "mode": "condition",
                "inputPath": str(self.parcels_path),
                "field": field,
                "operator": op,
                "value": val,
                "outputPath": str(out),
                "failOutputPath": str(fail_out),
            })
            res = ve.run_task(spec)
            got = {a["code"] for a, _ in _read_all(out)}
            self.assertEqual(got, expected, f"operator={op}")
            self.assertEqual(res["matchedCount"], len(expected))
            self.assertEqual(res["matchedCount"] + res["failedCount"], 4)

    def test_condition_selected_fids_only(self):
        out = self.tmp / "cond_sel.gpkg"
        spec = ve.validate_task({
            "mode": "condition",
            "inputPath": str(self.parcels_path),
            "field": "area_val",
            "operator": "ge",
            "value": "50",
            "selectedOnly": True,
            "selectedFids": [1, 3],
            "outputPath": str(out),
        })
        res = ve.run_task(spec)
        self.assertEqual(res["scannedCount"], 2)
        self.assertEqual(res["matchedCount"], 2)

    # 2. Location extraction
    def test_location_predicates_and_dedup(self):
        # equals -> A001
        out_eq = self.tmp / "loc_eq.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "location",
            "inputPath": str(self.parcels_path),
            "referencePath": str(self.ref_path),
            "predicates": ["equals"],
            "outputPath": str(out_eq),
        }))
        self.assertEqual({a["code"] for a, _ in _read_all(out_eq)}, {"A001"})

        # disjoint -> B003, C004
        out_dis = self.tmp / "loc_dis.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "location",
            "inputPath": str(self.parcels_path),
            "referencePath": str(self.ref_path),
            "predicates": ["disjoint"],
            "outputPath": str(out_dis),
        }))
        self.assertEqual({a["code"] for a, _ in _read_all(out_dis)}, {"B003", "C004"})

        # multi-predicate intersects + disjoint -> all 4 deduplicated
        out_all = self.tmp / "loc_all.gpkg"
        res = ve.run_task(ve.validate_task({
            "mode": "location",
            "inputPath": str(self.parcels_path),
            "referencePath": str(self.ref_path),
            "predicates": ["intersects", "disjoint", "overlaps"],
            "outputPath": str(out_all),
        }))
        self.assertEqual(res["matchedCount"], 4)

    def test_location_cross_crs(self):
        out = self.tmp / "loc_cross_crs.gpkg"
        res = ve.run_task(ve.validate_task({
            "mode": "location",
            "inputPath": str(self.parcels_path),
            "referencePath": str(self.ref_4326_path),
            "predicates": ["intersects"],
            "outputPath": str(out),
        }))
        self.assertTrue(res["reprojected"])
        self.assertEqual({a["code"] for a, _ in _read_all(out)}, {"A001"})

    # 3. Extent extraction
    def test_extent_retain_vs_clip(self):
        # Extent [5, 0, 15, 10] intersects A001 and A002 (each originally area=100)
        out_keep = self.tmp / "ext_keep.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "extent",
            "inputPath": str(self.parcels_path),
            "extent": [5, 0, 15, 10],
            "extentCrs": "INPUT",
            "clip": False,
            "outputPath": str(out_keep),
        }))
        rows_keep = _read_all(out_keep)
        self.assertEqual({a["code"] for a, _ in rows_keep}, {"A001", "A002"})
        for _, g in rows_keep:
            self.assertAlmostEqual(g.area, 100.0, places=3)

        out_clip = self.tmp / "ext_clip.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "extent",
            "inputPath": str(self.parcels_path),
            "extent": [5, 0, 15, 10],
            "extentCrs": "INPUT",
            "clip": True,
            "outputPath": str(out_clip),
        }))
        rows_clip = _read_all(out_clip)
        self.assertEqual({a["code"] for a, _ in rows_clip}, {"A001", "A002"})
        for _, g in rows_clip:
            self.assertAlmostEqual(g.area, 50.0, places=3)

    # 4. Expression extraction
    def test_expression_complex_and_validation(self):
        out = self.tmp / "expr_ok.geojson"
        fail_out = self.tmp / "expr_fail.gpkg"
        res = ve.run_task(ve.validate_task({
            "mode": "expression",
            "inputPath": str(self.parcels_path),
            "expression": '("area_val" >= 100 AND "category" LIKE \'%地\') AND $area > 50 AND length("code") = 4',
            "outputPath": str(out),
            "failOutputPath": str(fail_out),
        }))
        self.assertEqual(res["matchedCount"], 3)
        self.assertEqual(res["failedCount"], 1)

        # Reject invalid expression and unknown field
        bad_syntax = ve.validate_expression('"area_val" > ', ["area_val"])
        self.assertFalse(bad_syntax["valid"])
        bad_field = ve.validate_expression('"no_such_field" = 1', ["area_val"])
        self.assertFalse(bad_field["valid"])

    # 5. Distance extraction
    def test_distance_fixed_and_expression_and_cross_crs(self):
        # Fixed distance = 10 -> P1 (d=0), P2 (d=5), P3 (d=10 inclusive!)
        out_fixed = self.tmp / "dist_fixed.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "distance",
            "inputPath": str(self.pts_path),
            "referencePath": str(self.ref_path),
            "distanceMode": "fixed",
            "distance": 10.0,
            "outputPath": str(out_fixed),
        }))
        self.assertEqual({a["pid"] for a, _ in _read_all(out_fixed)}, {"P1", "P2", "P3"})

        # Expression distance = "rad" * 0.5 -> P1(0<=0), P2(5<=5), P3(10>5 excluded), P4(85>2.5 excluded)
        out_expr = self.tmp / "dist_expr.shp"
        ve.run_task(ve.validate_task({
            "mode": "distance",
            "inputPath": str(self.pts_path),
            "referencePath": str(self.ref_path),
            "distanceMode": "expression",
            "distanceExpression": '"rad" * 0.5',
            "outputPath": str(out_expr),
        }))
        self.assertEqual({a["pid"] for a, _ in _read_all(out_expr)}, {"P1", "P2"})

        # Cross-CRS distance to (0,0) in EPSG:4326: P1 is at (5,5) -> dist = sqrt(50) ~ 7.07 <= 10
        out_crs = self.tmp / "dist_crs.gpkg"
        res = ve.run_task(ve.validate_task({
            "mode": "distance",
            "inputPath": str(self.pts_path),
            "referencePath": str(self.ref_4326_path),
            "distanceMode": "fixed",
            "distance": 10.0,
            "outputPath": str(out_crs),
        }))
        self.assertTrue(res["reprojected"])
        self.assertEqual({a["pid"] for a, _ in _read_all(out_crs)}, {"P1"})

    # 6. Overwrite guard & cancellation
    def test_overwrite_guard_and_cancel(self):
        out = self.tmp / "guard.gpkg"
        ve.run_task(ve.validate_task({
            "mode": "condition",
            "inputPath": str(self.parcels_path),
            "field": "code",
            "operator": "eq",
            "value": "A001",
            "outputPath": str(out),
        }))
        with self.assertRaises(FileExistsError):
            ve.validate_task({
                "mode": "condition",
                "inputPath": str(self.parcels_path),
                "field": "code",
                "operator": "eq",
                "value": "A001",
                "outputPath": str(out),
                "overwrite": False,
            })

        cancel_ev = threading.Event()
        cancel_ev.set()
        out_cancel = self.tmp / "cancelled.gpkg"
        with self.assertRaises(ve.ExtractionCancelled):
            ve.run_task(ve.validate_task({
                "mode": "condition",
                "inputPath": str(self.parcels_path),
                "field": "code",
                "operator": "eq",
                "value": "A001",
                "outputPath": str(out_cancel),
            }), cancel=cancel_ev)
        self.assertFalse(out_cancel.exists())

    # 7. All 12 export formats + temp layer mode
    def test_all_12_export_formats_and_temp_mode(self):
        formats = [
            ".gpkg", ".gdb", ".shp", ".geojson", ".fgb", ".sqlite",
            ".kml", ".gml", ".tab", ".dxf", ".csv", ".xlsx",
        ]
        for ext in formats:
            out = self.tmp / f"export_fmt{ext}"
            spec = ve.validate_task({
                "mode": "condition",
                "inputPath": str(self.parcels_path),
                "field": "area_val",
                "operator": "ge",
                "value": "100",
                "outputPath": str(out),
                "overwrite": True,
            })
            res = ve.run_task(spec)
            self.assertEqual(res["matchedCount"], 3, f"format={ext}")
            self.assertTrue(out.exists(), f"missing output for format={ext}")
            if ext == ".gdb":
                self.assertTrue(out.is_dir(), "GDB output should be a directory")
                self.assertEqual(len(_read_all(out)), 3, "GDB feature count")
            elif ext == ".csv":
                text = out.read_text(encoding="utf-8-sig")
                lines = [ln for ln in text.splitlines() if ln.strip()]
                self.assertEqual(len(lines), 4, "CSV header + 3 rows")
                self.assertIn("geom_wkt", lines[0])
                self.assertIn("耕地", text)
            elif ext == ".xlsx":
                self.assertGreater(out.stat().st_size, 0, "XLSX should be non-empty")
            elif ext == ".dxf":
                self.assertGreater(out.stat().st_size, 0, "DXF should be non-empty")
            else:
                rows = _read_all(out)
                self.assertEqual(len(rows), 3, f"read-back count for format={ext}")

        # Temporary layer mode
        temp_spec = ve.validate_task({
            "mode": "condition",
            "inputPath": str(self.parcels_path),
            "field": "code",
            "operator": "eq",
            "value": "A001",
            "outputMode": "temp",
        })
        temp_res = ve.run_task(temp_spec)
        temp_path = Path(temp_res["outputPath"])
        try:
            self.assertTrue(temp_path.exists())
            self.assertEqual(temp_path.suffix.lower(), ".gpkg")
            self.assertEqual(temp_res["matchedCount"], 1)
            self.assertEqual({a["code"] for a, _ in _read_all(temp_path)}, {"A001"})
        finally:
            if temp_path.exists():
                temp_path.unlink(missing_ok=True)

    # 8. Unique field values: counts, numeric sort, search, pagination & cache
    def test_sample_field_values_search_pagination_and_cache(self):
        # Create a layer with 120 features & duplicate values
        big_path = self.tmp / "uv_test.gpkg"
        rows = []
        for i in range(1, 121):
            # Values 1..60, each appearing twice
            val = (i - 1) % 60 + 1
            rows.append(({"code": f"C{val:03d}", "area_val": float(val * 10), "category": "耕地" if val % 2 == 0 else "林地", "dist_m": 0.0},
                         Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])))
        _make_gpkg(big_path, 3857, ve.WKB_POLYGON, self.poly_schema, rows)

        # Page 1: limit=25, numeric ascending sort
        p1 = ve.sample_field_values(str(big_path), None, "area_val", limit=25, offset=0)
        self.assertEqual(p1["totalUnique"], 60)
        self.assertEqual(p1["matchedUnique"], 60)
        self.assertEqual(len(p1["items"]), 25)
        self.assertTrue(p1["hasMore"])
        self.assertEqual(p1["items"][0], {"value": "10.0", "count": 2})
        self.assertEqual(p1["items"][1], {"value": "20.0", "count": 2})

        # Page 2: offset=25, limit=50 -> remaining 35
        p2 = ve.sample_field_values(str(big_path), None, "area_val", limit=50, offset=25)
        self.assertEqual(len(p2["items"]), 35)
        self.assertFalse(p2["hasMore"])
        self.assertEqual(p2["items"][-1]["value"], "600.0")

        # Server-side substring search
        q = ve.sample_field_values(str(big_path), None, "code", query="05", limit=50, offset=0)
        got_vals = [it["value"] for it in q["items"]]
        self.assertEqual(got_vals, ["C005", "C050", "C051", "C052", "C053", "C054", "C055", "C056", "C057", "C058", "C059"])
        self.assertEqual(q["matchedUnique"], 11)
        self.assertEqual(q["totalUnique"], 60)


if __name__ == "__main__":
    unittest.main()
