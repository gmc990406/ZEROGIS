"""End-to-end unit tests for Vector Proximity Analysis (分析 -> 邻近分析)."""
from __future__ import annotations

import math
from pathlib import Path
import sys
import tempfile
import unittest

from shapely.geometry import LineString, Point, Polygon

ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = ROOT / "release" / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import vector_extraction as ve  # noqa: E402
import vector_proximity as vp  # noqa: E402


def _make_srs(lib, epsg: int):
    srs = lib.OSRNewSpatialReference(None)
    assert lib.OSRImportFromEPSG(srs, epsg) == 0
    return srs


def _write_layer(path: Path, epsg: int, wkb_type: int, schema: list[dict], rows: list[tuple[dict, object]]):
    lib = ve._get_gdal()
    srs = _make_srs(lib, epsg)
    try:
        w = ve._VectorWriter(lib, path, path.stem, srs, wkb_type, schema, overwrite=True)
        for attrs, geom in rows:
            w.write(attrs, geom)
        w.commit()
    finally:
        lib.OSRDestroySpatialReference(srs)


def _read_layer(path: Path):
    lib = ve._get_gdal()
    schema, recs, gtype, srs, _, _ = vp._read_features_with_fids(lib, path, None)
    if srs:
        lib.OSRDestroySpatialReference(srs)
    return schema, recs, gtype


def _schema(*cols: tuple[str, int]):
    return [{"index": i, "name": n, "type": t, "typeName": vp._OFT_TYPE_NAMES.get(t, "String"), "width": 0, "precision": 0}
            for i, (n, t) in enumerate(cols)]


class TestVectorProximity(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_buffer_fixed_expression_and_dissolve(self):
        pts = self.dir / "pts.gpkg"
        _write_layer(
            pts, 3857, ve.WKB_POINT,
            _schema(("name", ve.OFT_STRING), ("r", ve.OFT_REAL)),
            [
                ({"name": "A", "r": 5.0}, Point(0, 0)),
                ({"name": "B", "r": 10.0}, Point(8, 0)),
                ({"name": "C", "r": 5.0}, Point(100, 0)),
            ],
        )
        # 1) expression buffer (per-feature)
        out1 = self.dir / "buf_expr.gpkg"
        spec1 = vp.validate_task({
            "mode": "buffer",
            "inputPath": str(pts),
            "distanceMode": "expression",
            "distanceExpression": '"r"',
            "outputPath": str(out1),
            "overwrite": True,
        })
        res1 = vp.run_task(spec1)
        self.assertEqual(res1["outputCount"], 3)
        _, recs1, _ = _read_layer(out1)
        areas = {a["name"]: g.area for _, a, g in recs1}
        self.assertGreater(areas["B"], areas["A"] * 3.5)

        # 2) dissolve + separateDisjoint (A & B overlap at r=10, C is disjoint -> 2 polygons)
        out2 = self.dir / "buf_diss.gpkg"
        spec2 = vp.validate_task({
            "mode": "buffer",
            "inputPath": str(pts),
            "distanceMode": "fixed",
            "distance": 10.0,
            "dissolve": True,
            "separateDisjoint": True,
            "outputPath": str(out2),
            "overwrite": True,
        })
        res2 = vp.run_task(spec2)
        self.assertEqual(res2["outputCount"], 2)

    def test_multi_ring_buffer_outward_and_inward(self):
        poly = self.dir / "poly.gpkg"
        _write_layer(
            poly, 3857, ve.WKB_POLYGON,
            _schema(("id", ve.OFT_STRING)),
            [({"id": "P1"}, Polygon([(0, 0), (100, 0), (100, 100), (0, 100)]))],
        )
        # Outward 3 rings of width 10
        out_pos = self.dir / "mring_pos.gpkg"
        res_pos = vp.run_task(vp.validate_task({
            "mode": "multi_ring_buffer",
            "inputPath": str(poly),
            "rings": 3,
            "distance": 10.0,
            "outputPath": str(out_pos),
            "overwrite": True,
        }))
        self.assertEqual(res_pos["outputCount"], 3)
        _, recs_pos, _ = _read_layer(out_pos)
        self.assertEqual([a["ringId"] for _, a, _ in recs_pos], [1, 2, 3])
        self.assertEqual([a["distance"] for _, a, _ in recs_pos], [10.0, 20.0, 30.0])

        # Inward 2 rings of width -10 -> 2 rings + 1 remaining core = 3 features
        out_neg = self.dir / "mring_neg.gpkg"
        res_neg = vp.run_task(vp.validate_task({
            "mode": "multi_ring_buffer",
            "inputPath": str(poly),
            "rings": 2,
            "distance": -10.0,
            "outputPath": str(out_neg),
            "overwrite": True,
        }))
        self.assertEqual(res_neg["outputCount"], 3)
        _, recs_neg, _ = _read_layer(out_neg)
        self.assertEqual([a["ringId"] for _, a, _ in recs_neg], [1, 2, 3])

    def test_single_sided_buffer_left_and_right(self):
        line = self.dir / "line.gpkg"
        _write_layer(
            line, 3857, ve.WKB_LINESTRING,
            _schema(("name", ve.OFT_STRING)),
            [({"name": "L1"}, LineString([(0, 0), (100, 0)]))],
        )
        out_l = self.dir / "ss_left.gpkg"
        out_r = self.dir / "ss_right.gpkg"
        vp.run_task(vp.validate_task({
            "mode": "single_sided_buffer",
            "inputPath": str(line),
            "distance": 10.0,
            "side": "left",
            "outputPath": str(out_l),
            "overwrite": True,
        }))
        vp.run_task(vp.validate_task({
            "mode": "single_sided_buffer",
            "inputPath": str(line),
            "distance": 10.0,
            "side": "right",
            "outputPath": str(out_r),
            "overwrite": True,
        }))
        _, recs_l, _ = _read_layer(out_l)
        _, recs_r, _ = _read_layer(out_r)
        self.assertGreater(recs_l[0][2].centroid.y, 0)
        self.assertLess(recs_r[0][2].centroid.y, 0)

    def test_nearest_k_max_distance_and_unmatched(self):
        src = self.dir / "src.gpkg"
        nb = self.dir / "nb.gpkg"
        _write_layer(src, 3857, ve.WKB_POINT, _schema(("sid", ve.OFT_STRING)), [
            ({"sid": "S1"}, Point(0, 0)),
            ({"sid": "S2"}, Point(500, 0)),
        ])
        _write_layer(nb, 3857, ve.WKB_POINT, _schema(("nid", ve.OFT_STRING), ("tag", ve.OFT_STRING)), [
            ({"nid": "N1", "tag": "t1"}, Point(3, 4)),
            ({"nid": "N2", "tag": "t2"}, Point(10, 0)),
        ])
        out = self.dir / "nearest_out.gpkg"
        unm = self.dir / "nearest_unm.gpkg"
        res = vp.run_task(vp.validate_task({
            "mode": "nearest",
            "inputPath": str(src),
            "targetPath": str(nb),
            "neighbors": 2,
            "maxDistance": 20.0,
            "discardNonMatching": True,
            "fieldsToCopy": ["nid"],
            "outputPath": str(out),
            "unmatchedPath": str(unm),
            "overwrite": True,
        }))
        self.assertEqual(res["outputCount"], 2)
        self.assertEqual(res["unmatchedCount"], 1)
        schema, recs, _ = _read_layer(out)
        field_names = [f["name"] for f in schema]
        self.assertIn("nid", field_names)
        self.assertNotIn("tag", field_names)
        self.assertAlmostEqual(recs[0][1]["distance"], 5.0, places=5)
        self.assertAlmostEqual(recs[1][1]["distance"], 10.0, places=5)

    def test_distance_matrix_all_three_types_and_validation(self):
        pts = self.dir / "dm_pts.gpkg"
        _write_layer(pts, 3857, ve.WKB_POINT, _schema(("code", ve.OFT_STRING)), [
            ({"code": "A"}, Point(0, 0)),
            ({"code": "B"}, Point(3, 4)),
            ({"code": "C"}, Point(0, 10)),
        ])
        # Linear (same layer excludes self -> 3 * 2 = 6 rows)
        out_lin = self.dir / "dm_lin.gpkg"
        res_lin = vp.run_task(vp.validate_task({
            "mode": "distance_matrix",
            "inputPath": str(pts),
            "targetPath": str(pts),
            "inputField": "code",
            "targetField": "code",
            "matrixType": "linear",
            "outputPath": str(out_lin),
            "overwrite": True,
        }))
        self.assertEqual(res_lin["outputCount"], 6)

        # Standard (3 rows, columns ID, A, B, C)
        out_std = self.dir / "dm_std.gpkg"
        res_std = vp.run_task(vp.validate_task({
            "mode": "distance_matrix",
            "inputPath": str(pts),
            "targetPath": str(pts),
            "inputField": "code",
            "targetField": "code",
            "matrixType": "standard",
            "outputPath": str(out_std),
            "overwrite": True,
        }))
        self.assertEqual(res_std["outputCount"], 3)
        _, recs_std, _ = _read_layer(out_std)
        row_a = next(a for _, a, _ in recs_std if a["ID"] == "A")
        self.assertAlmostEqual(row_a["B"], 5.0, places=5)
        self.assertAlmostEqual(row_a["C"], 10.0, places=5)

        # Summary (nearest 1 -> A's min=max=mean=5.0, stddev=0.0)
        out_sum = self.dir / "dm_sum.gpkg"
        vp.run_task(vp.validate_task({
            "mode": "distance_matrix",
            "inputPath": str(pts),
            "targetPath": str(pts),
            "inputField": "code",
            "targetField": "code",
            "matrixType": "summary",
            "nearestPoints": 1,
            "outputPath": str(out_sum),
            "overwrite": True,
        }))
        _, recs_sum, _ = _read_layer(out_sum)
        sum_a = next(a for _, a, _ in recs_sum if a["InputID"] == "A")
        self.assertAlmostEqual(sum_a["MEAN"], 5.0, places=5)
        self.assertAlmostEqual(sum_a["STDDEV"], 0.0, places=5)

    def test_nearest_hub_and_shortest_line(self):
        polys = self.dir / "polys.gpkg"
        hubs = self.dir / "hubs.gpkg"
        _write_layer(polys, 3857, ve.WKB_POLYGON, _schema(("name", ve.OFT_STRING)), [
            ({"name": "P1"}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])),
        ])
        _write_layer(hubs, 3857, ve.WKB_POINT, _schema(("hname", ve.OFT_STRING)), [
            ({"hname": "H1"}, Point(15, 5)),
            ({"hname": "H2"}, Point(100, 5)),
        ])
        # Nearest hub (bbox center of P1 is (5, 5), distance to H1 (15, 5) is 10m = 0.01km)
        out_hub = self.dir / "hub_out.gpkg"
        vp.run_task(vp.validate_task({
            "mode": "nearest_hub",
            "inputPath": str(polys),
            "targetPath": str(hubs),
            "hubField": "hname",
            "unit": "kilometers",
            "outputPath": str(out_hub),
            "overwrite": True,
        }))
        _, recs_hub, _ = _read_layer(out_hub)
        self.assertEqual(recs_hub[0][1]["HubName"], "H1")
        self.assertAlmostEqual(recs_hub[0][1]["HubDist"], 0.01, places=6)

        # Shortest line (nearest point on P1 boundary to H1 is (10, 5) -> length = 5.0)
        out_sl = self.dir / "sl_out.gpkg"
        vp.run_task(vp.validate_task({
            "mode": "shortest_line",
            "inputPath": str(polys),
            "targetPath": str(hubs),
            "method": "nearest_point",
            "neighbors": 1,
            "outputPath": str(out_sl),
            "overwrite": True,
        }))
        _, recs_sl, _ = _read_layer(out_sl)
        self.assertEqual(recs_sl[0][1]["hname"], "H1")
        self.assertAlmostEqual(recs_sl[0][1]["distance"], 5.0, places=5)
        self.assertEqual(recs_sl[0][2].geom_type, "LineString")


if __name__ == "__main__":
    unittest.main()
