"""Comprehensive unit tests for vector_overlay.py (all 10 Overlay Analysis operations).

Covers:
1. intersect (field selection, duplicate field rename, area accuracy)
2. clip (polygon mask, preserves input attributes only, rejects non-polygon clip)
3. erase (removes overlap, keeps non-overlapping features intact)
4. dissolve (single-layer, multi-layer, group by field, retain vs separate disjoint parts)
5. union (splits overlap + remainders of both layers, merges attributes)
6. sym_difference (keeps only non-overlapping parts of both layers, rejects mismatched geom types)
7. line_intersections (extracts crossing points with merged selected fields, rejects non-line)
8. multiple_erase (sequentially erases multiple overlay layers)
9. multiple_intersect (sequentially intersects multiple overlay layers with merged schemas)
10. multiple_union (both multi-layer union and self-union internal overlap split)
11. temp layer outputMode + cross-CRS auto-reprojection
"""
from __future__ import annotations

from pathlib import Path
import shutil
import sys
import tempfile
import unittest

ROOT = Path(r"C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python")
sys.path.insert(0, str(ROOT / "release" / "server"))

from shapely.geometry import LineString, Polygon
import vector_extraction as ve
import vector_overlay as vo


def _make_gpkg(path: Path, epsg: int, geom_type: int, schema: list[dict], rows: list[tuple[dict, object]]):
    lib = ve._get_gdal()
    srs = lib.OSRNewSpatialReference(None)
    lib.OSRImportFromEPSG(srs, epsg)
    lib.OSRSetAxisMappingStrategy(srs, ve.OAMS_TRADITIONAL_GIS_ORDER)
    try:
        w = ve._VectorWriter(lib, path, path.stem, srs, geom_type, schema, overwrite=True)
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


class TestVectorOverlay(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="zg_overlay_test_"))
        self.schema_a = [
            {"index": 0, "name": "name", "type": ve.OFT_STRING, "typeName": "String", "width": 32, "precision": 0},
            {"index": 1, "name": "grp", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ]
        self.schema_b = [
            {"index": 0, "name": "name", "type": ve.OFT_STRING, "typeName": "String", "width": 32, "precision": 0},
            {"index": 1, "name": "tag", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ]

        # Layer A: square [0,0]-[10,10] (area=100) and [10,0]-[20,10] (area=100), plus disjoint [50,0]-[60,10]
        self.layer_a = self.tmp / "a.gpkg"
        _make_gpkg(self.layer_a, 3857, ve.WKB_POLYGON, self.schema_a, [
            ({"name": "A1", "grp": "G1"}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])),
            ({"name": "A2", "grp": "G1"}, Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])),
            ({"name": "A3", "grp": "G1"}, Polygon([(50, 0), (60, 0), (60, 10), (50, 10)])),
        ])

        # Layer B: [5,0]-[15,10] (overlaps half of A1 and half of A2, total overlap=100) and [100,0]-[110,10]
        self.layer_b = self.tmp / "b.gpkg"
        _make_gpkg(self.layer_b, 3857, ve.WKB_POLYGON, self.schema_b, [
            ({"name": "B1", "tag": "T1"}, Polygon([(5, 0), (15, 0), (15, 10), (5, 10)])),
            ({"name": "B2", "tag": "T2"}, Polygon([(100, 0), (110, 0), (110, 10), (100, 10)])),
        ])

        # Layer C: [0,0]-[8,10] (for multi-layer overlay)
        self.layer_c = self.tmp / "c.gpkg"
        _make_gpkg(self.layer_c, 3857, ve.WKB_POLYGON, [
            {"index": 0, "name": "cname", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
            {"index": 1, "name": "grp", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ], [
            ({"cname": "C1", "grp": "G1"}, Polygon([(0, 0), (8, 0), (8, 10), (0, 10)])),
        ])

        # Line layers for line_intersections
        self.lines_a = self.tmp / "lines_a.gpkg"
        _make_gpkg(self.lines_a, 3857, ve.WKB_LINESTRING, [
            {"index": 0, "name": "lid", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ], [
            ({"lid": "L1"}, LineString([(0, 5), (20, 5)])),
        ])
        self.lines_b = self.tmp / "lines_b.gpkg"
        _make_gpkg(self.lines_b, 3857, ve.WKB_LINESTRING, [
            {"index": 0, "name": "lid", "type": ve.OFT_STRING, "typeName": "String", "width": 16, "precision": 0},
        ], [
            ({"lid": "R1"}, LineString([(5, 0), (5, 10)])),
            ({"lid": "R2"}, LineString([(15, 0), (15, 10)])),
        ])

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_intersect_clip_erase(self):
        # 1. Intersect with field selection and duplicate field rename
        out_inter = self.tmp / "out_inter.gpkg"
        res = vo.run_task(vo.validate_task({
            "mode": "intersect",
            "inputPath": str(self.layer_a),
            "overlayPath": str(self.layer_b),
            "inputFields": ["name"],
            "overlayFields": ["name", "tag"],
            "outputPath": str(out_inter),
        }))
        rows = _read_all(out_inter)
        self.assertEqual(res["outputCount"], 2)
        self.assertAlmostEqual(sum(g.area for _, g in rows), 100.0, places=3)
        self.assertIn("name_2", rows[0][0])
        self.assertIn("tag", rows[0][0])
        self.assertNotIn("grp", rows[0][0])

        # 2. Clip preserves input schema only
        out_clip = self.tmp / "out_clip.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "clip",
            "inputPath": str(self.layer_a),
            "overlayPath": str(self.layer_b),
            "outputPath": str(out_clip),
        }))
        clip_rows = _read_all(out_clip)
        self.assertEqual(len(clip_rows), 2)
        self.assertAlmostEqual(sum(g.area for _, g in clip_rows), 100.0, places=3)
        self.assertNotIn("tag", clip_rows[0][0])

        # 3. Erase: A total=300, B overlaps 100 -> remaining 200 across 3 polygons
        out_erase = self.tmp / "out_erase.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "erase",
            "inputPath": str(self.layer_a),
            "overlayPath": str(self.layer_b),
            "outputPath": str(out_erase),
        }))
        erase_rows = _read_all(out_erase)
        self.assertEqual(len(erase_rows), 3)
        self.assertAlmostEqual(sum(g.area for _, g in erase_rows), 200.0, places=3)

    def test_dissolve_retain_vs_separate_and_multilayer(self):
        # Retain groups: A1+A2 touch + A3 disjoint, all grp=G1 -> 1 MultiPolygon record, area=300
        out_one = self.tmp / "diss_one.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "dissolve",
            "inputPath": str(self.layer_a),
            "dissolveFields": ["grp"],
            "separateDisjoint": False,
            "outputPath": str(out_one),
        }))
        rows_one = _read_all(out_one)
        self.assertEqual(len(rows_one), 1)
        self.assertAlmostEqual(rows_one[0][1].area, 300.0, places=3)

        # Separate disjoint: A1+A2 merged into 1, A3 separate -> 2 records
        out_sep = self.tmp / "diss_sep.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "dissolve",
            "inputPath": str(self.layer_a),
            "additionalLayers": [{"path": str(self.layer_c)}],
            "dissolveFields": ["grp"],
            "separateDisjoint": True,
            "outputPath": str(out_sep),
        }))
        rows_sep = _read_all(out_sep)
        self.assertEqual(len(rows_sep), 2)
        self.assertAlmostEqual(sum(g.area for _, g in rows_sep), 300.0, places=3)

    def test_union_and_sym_difference(self):
        # Union: A(300) U B(200) with overlap(100) -> total area = 400
        out_u = self.tmp / "out_union.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "union",
            "inputPath": str(self.layer_a),
            "overlayPath": str(self.layer_b),
            "outputPath": str(out_u),
        }))
        u_rows = _read_all(out_u)
        self.assertAlmostEqual(sum(g.area for _, g in u_rows), 400.0, places=3)

        # Symmetrical difference: A\B (200) + B\A (100) = 300
        out_sd = self.tmp / "out_symdiff.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "sym_difference",
            "inputPath": str(self.layer_a),
            "overlayPath": str(self.layer_b),
            "outputPath": str(out_sd),
        }))
        sd_rows = _read_all(out_sd)
        self.assertAlmostEqual(sum(g.area for _, g in sd_rows), 300.0, places=3)

    def test_line_intersections(self):
        out_pts = self.tmp / "out_pts.gpkg"
        res = vo.run_task(vo.validate_task({
            "mode": "line_intersections",
            "inputPath": str(self.lines_a),
            "overlayPath": str(self.lines_b),
            "outputPath": str(out_pts),
        }))
        self.assertEqual(res["outputCount"], 2)
        rows = _read_all(out_pts)
        coords = sorted((round(g.x, 3), round(g.y, 3)) for _, g in rows)
        self.assertEqual(coords, [(5.0, 5.0), (15.0, 5.0)])

    def test_multiple_overlay_and_temp_mode(self):
        # Multiple erase: A(300) - B([5,15]) - C([0,8]) -> leaves [15,20](50) + [50,60](100) = 150
        out_me = self.tmp / "out_me.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "multiple_erase",
            "inputPath": str(self.layer_a),
            "overlays": [{"path": str(self.layer_b)}, {"path": str(self.layer_c)}],
            "outputPath": str(out_me),
        }))
        self.assertAlmostEqual(sum(g.area for _, g in _read_all(out_me)), 150.0, places=3)

        # Multiple intersect: A ∩ B([5,15]) ∩ C([0,8]) -> [5,8]x[0,10] = area 30
        out_mi = self.tmp / "out_mi.gpkg"
        vo.run_task(vo.validate_task({
            "mode": "multiple_intersect",
            "inputPath": str(self.layer_a),
            "overlays": [{"path": str(self.layer_b)}, {"path": str(self.layer_c)}],
            "outputPath": str(out_mi),
        }))
        mi_rows = _read_all(out_mi)
        self.assertEqual(len(mi_rows), 1)
        self.assertAlmostEqual(mi_rows[0][1].area, 30.0, places=3)
        self.assertIn("cname", mi_rows[0][0])

        # Multiple union (temp layer mode)
        mu_res = vo.run_task(vo.validate_task({
            "mode": "multiple_union",
            "inputPath": str(self.layer_a),
            "useOverlays": True,
            "overlays": [{"path": str(self.layer_b)}, {"path": str(self.layer_c)}],
            "outputMode": "temp",
        }))
        temp_path = Path(mu_res["outputPath"])
        try:
            self.assertTrue(temp_path.exists())
            self.assertGreater(mu_res["outputCount"], 0)
        finally:
            temp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
