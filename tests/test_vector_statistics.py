import ctypes
from ctypes import c_char_p, c_double, c_int, c_void_p
import os
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from shapely.geometry import LineString, Point, Polygon

ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = ROOT / "release" / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import vector_extraction as ve  # noqa: E402
import vector_proximity as vp  # noqa: E402
import vector_statistics as vs  # noqa: E402


def _make_srs(lib, epsg: int):
    srs = lib.OSRNewSpatialReference(None)
    assert lib.OSRImportFromEPSG(srs, epsg) == 0
    return srs


def _write_vector(path: Path, wkb_type: int, schema: list[dict], rows: list[tuple[dict, object]], epsg: int = 3857) -> Path:
    lib = ve._get_gdal()
    srs = _make_srs(lib, epsg)
    norm_schema = [{"index": i, "width": 0, "precision": 0, **col} for i, col in enumerate(schema)]
    try:
        writer = ve._VectorWriter(lib, path, path.stem, srs, wkb_type, norm_schema, overwrite=True)
        try:
            for attrs, geom in rows:
                writer.write(attrs, geom)
            writer.commit()
        except Exception:
            writer.abort()
            raise
    finally:
        if srs:
            lib.OSRDestroySpatialReference(srs)
    return path


def _read_all(path: Path):
    lib = ve._get_gdal()
    schema, recs, _, srs, _, _ = vp._read_features_with_fids(lib, path, None)
    if srs:
        lib.OSRDestroySpatialReference(srs)
    return schema, recs


def _read_table_rows(path: Path) -> list[dict]:
    lib = ve._get_gdal()
    ds = lib.GDALOpenEx(str(path).encode("utf-8"), ve.GDAL_OF_VECTOR, None, None, None)
    assert ds
    try:
        lyr = lib.GDALDatasetGetLayer(ds, 0)
        defn = lib.OGR_L_GetLayerDefn(lyr)
        fcount = lib.OGR_FD_GetFieldCount(defn)
        schema = []
        for i in range(fcount):
            fd = lib.OGR_FD_GetFieldDefn(defn, i)
            name = lib.OGR_Fld_GetNameRef(fd).decode("utf-8", "replace")
            ftype = lib.OGR_Fld_GetType(fd)
            schema.append({"index": i, "name": name, "type": ftype})
        lib.OGR_L_ResetReading(lyr)
        rows = []
        while True:
            feat = lib.OGR_L_GetNextFeature(lyr)
            if not feat:
                break
            try:
                rows.append(ve._read_feature_attrs(lib, feat, schema))
            finally:
                lib.OGR_F_Destroy(feat)
        return rows
    finally:
        lib.GDALClose(ds)


def _write_geotiff(path: Path, arr: np.ndarray, origin_x: float = 0.0, origin_y: float = 10.0, px: float = 1.0, nodata: float | None = -9999.0, epsg: int = 3857) -> Path:
    lib = vs._configure_raster_gdal(ve._get_gdal())
    drv = lib.GDALGetDriverByName(b"GTiff")
    if not drv:
        raise RuntimeError("GTiff driver unavailable")
    lib.GDALSetRasterNoDataValue.argtypes = [c_void_p, c_double]
    lib.GDALSetRasterNoDataValue.restype = c_int
    h, w = arr.shape
    ds = lib.GDALCreate(drv, str(path).encode("utf-8"), w, h, 1, vs.GDT_FLOAT64, None)
    if not ds:
        raise RuntimeError("Failed to create GeoTIFF")
    try:
        gt = (c_double * 6)(origin_x, px, 0.0, origin_y, 0.0, -px)
        lib.GDALSetGeoTransform(ds, gt)
        srs = _make_srs(lib, epsg)
        try:
            wkt_ptr = c_char_p()
            if lib.OSRExportToWkt(srs, ctypes.byref(wkt_ptr)) == 0 and wkt_ptr.value:
                lib.GDALSetProjection(ds, wkt_ptr.value)
        finally:
            if srs:
                lib.OSRDestroySpatialReference(srs)
        band = lib.GDALGetRasterBand(ds, 1)
        if nodata is not None:
            lib.GDALSetRasterNoDataValue(band, float(nodata))
        buf = np.ascontiguousarray(arr, dtype=np.float64)
        lib.GDALRasterIO(band, 1, 0, 0, w, h, buf.ctypes.data_as(c_void_p), w, h, vs.GDT_FLOAT64, 0, 0)
    finally:
        lib.GDALClose(ds)
    return path


class VectorStatisticsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_spatial_join_methods_and_unmatched(self):
        poly_a = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
        poly_b = Polygon([(20, 0), (30, 0), (30, 10), (20, 10)])
        in_path = _write_vector(
            self.dir / "zones.gpkg",
            ve.WKB_POLYGON,
            [{"name": "ZID", "type": ve.OFT_STRING, "width": 32}],
            [({"ZID": "Z1"}, poly_a), ({"ZID": "Z2"}, poly_b)],
        )
        ov1 = Polygon([(0, 0), (2, 0), (2, 10), (0, 10)])   # area 20 inside Z1
        ov2 = Polygon([(2, 0), (10, 0), (10, 10), (2, 10)])  # area 80 inside Z1
        tgt_path = _write_vector(
            self.dir / "parcels.gpkg",
            ve.WKB_POLYGON,
            [{"name": "PID", "type": ve.OFT_STRING, "width": 32}],
            [({"PID": "P_SMALL"}, ov1), ({"PID": "P_BIG"}, ov2)],
        )

        # one_to_many with unmatched export
        out_m = self.dir / "sj_many.gpkg"
        unm_m = self.dir / "sj_unmatched.gpkg"
        spec = vs.validate_task({
            "mode": "spatial_join",
            "inputPath": str(in_path),
            "targetPath": str(tgt_path),
            "predicates": ["intersects"],
            "joinMethod": "one_to_many",
            "discardNonMatching": True,
            "unmatchedPath": str(unm_m),
            "outputPath": str(out_m),
        })
        res = vs.run_task(spec)
        self.assertEqual(res["outputCount"], 2)
        self.assertEqual(res["unmatchedCount"], 1)
        _, recs_unm = _read_all(unm_m)
        self.assertEqual(recs_unm[0][1]["ZID"], "Z2")

        # largest_overlap picks P_BIG
        out_l = self.dir / "sj_largest.gpkg"
        spec2 = vs.validate_task({
            "mode": "spatial_join",
            "inputPath": str(in_path),
            "targetPath": str(tgt_path),
            "predicates": ["intersects"],
            "joinMethod": "largest_overlap",
            "discardNonMatching": True,
            "outputPath": str(out_l),
        })
        res2 = vs.run_task(spec2)
        self.assertEqual(res2["outputCount"], 1)
        _, recs_l = _read_all(out_l)
        self.assertEqual(recs_l[0][1]["PID"], "P_BIG")

    def test_statistics_by_category_fields_and_expression(self):
        in_path = _write_vector(
            self.dir / "pts.gpkg",
            ve.WKB_POINT,
            [
                {"name": "CAT", "type": ve.OFT_STRING, "width": 32},
                {"name": "VAL", "type": ve.OFT_REAL},
            ],
            [
                ({"CAT": "A", "VAL": 10.0}, Point(0, 0)),
                ({"CAT": "A", "VAL": 20.0}, Point(1, 0)),
                ({"CAT": "B", "VAL": 5.0}, Point(5, 5)),
            ],
        )
        out_path = self.dir / "cat_stats.gpkg"
        spec = vs.validate_task({
            "mode": "statistics_by_category",
            "inputPath": str(in_path),
            "groupMode": "fields",
            "groupFields": ["CAT"],
            "methods": ["records", "sum", "mean", "min", "max"],
            "statFields": ["VAL"],
            "outputPath": str(out_path),
        })
        res = vs.run_task(spec)
        self.assertEqual(res["outputCount"], 2)
        _, recs = _read_all(out_path)
        by_cat = {r[1]["CAT"]: r[1] for r in recs}
        self.assertEqual(by_cat["A"]["记录数"], 2)
        self.assertAlmostEqual(by_cat["A"]["VAL_sum"], 30.0)
        self.assertAlmostEqual(by_cat["A"]["VAL_mean"], 15.0)
        self.assertAlmostEqual(by_cat["B"]["VAL_max"], 5.0)

        # groupMode=expression
        out_expr = self.dir / "cat_expr.gpkg"
        spec_e = vs.validate_task({
            "mode": "statistics_by_category",
            "inputPath": str(in_path),
            "groupMode": "expression",
            "groupExpression": '"CAT"',
            "methods": ["records", "count"],
            "statFields": ["VAL"],
            "outputPath": str(out_expr),
        })
        res_e = vs.run_task(spec_e)
        self.assertEqual(res_e["outputCount"], 2)

    def test_summarize_within(self):
        in_path = _write_vector(
            self.dir / "poly.gpkg",
            ve.WKB_POLYGON,
            [{"name": "NAME", "type": ve.OFT_STRING, "width": 32}],
            [({"NAME": "Box1"}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]))],
        )
        tgt_path = _write_vector(
            self.dir / "samples.gpkg",
            ve.WKB_POINT,
            [{"name": "SCORE", "type": ve.OFT_REAL}],
            [
                ({"SCORE": 4.0}, Point(2, 2)),
                ({"SCORE": 8.0}, Point(5, 5)),
                ({"SCORE": 100.0}, Point(50, 50)),
            ],
        )
        out_path = self.dir / "sum_within.gpkg"
        spec = vs.validate_task({
            "mode": "summarize_within",
            "inputPath": str(in_path),
            "targetPath": str(tgt_path),
            "predicates": ["intersects"],
            "statFields": ["SCORE"],
            "summaries": ["count", "sum", "mean"],
            "outputPath": str(out_path),
        })
        res = vs.run_task(spec)
        self.assertEqual(res["outputCount"], 1)
        _, recs = _read_all(out_path)
        attrs = recs[0][1]
        self.assertEqual(attrs["SCORE_count"], 2)
        self.assertAlmostEqual(attrs["SCORE_sum"], 12.0)
        self.assertAlmostEqual(attrs["SCORE_mean"], 6.0)

    def test_count_points_modes(self):
        in_path = _write_vector(
            self.dir / "poly.gpkg",
            ve.WKB_POLYGON,
            [{"name": "PID", "type": ve.OFT_INTEGER}],
            [({"PID": 1}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]))],
        )
        pt_path = _write_vector(
            self.dir / "pts.gpkg",
            ve.WKB_POINT,
            [
                {"name": "W", "type": ve.OFT_REAL},
                {"name": "CLS", "type": ve.OFT_STRING, "width": 16},
            ],
            [
                ({"W": 2.5, "CLS": "X"}, Point(1, 1)),
                ({"W": 3.5, "CLS": "X"}, Point(2, 2)),
                ({"W": 4.0, "CLS": "Y"}, Point(3, 3)),
                ({"W": 9.0, "CLS": "Z"}, Point(20, 20)),
            ],
        )
        for cmode, extra, expected in [
            ("count", {}, 3.0),
            ("weight", {"weightField": "W"}, 10.0),
            ("class", {"classField": "CLS"}, 2.0),
        ]:
            out = self.dir / f"cp_{cmode}.gpkg"
            spec = vs.validate_task({
                "mode": "count_points",
                "inputPath": str(in_path),
                "targetPath": str(pt_path),
                "countMode": cmode,
                "outputField": "CNT",
                "outputPath": str(out),
                **extra,
            })
            vs.run_task(spec)
            _, recs = _read_all(out)
            self.assertAlmostEqual(float(recs[0][1]["CNT"]), expected)

    def test_sum_line_lengths(self):
        in_path = _write_vector(
            self.dir / "poly.gpkg",
            ve.WKB_POLYGON,
            [{"name": "PID", "type": ve.OFT_INTEGER}],
            [({"PID": 1}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]))],
        )
        ln_path = _write_vector(
            self.dir / "lines.gpkg",
            ve.WKB_LINESTRING,
            [{"name": "LID", "type": ve.OFT_INTEGER}],
            [
                ({"LID": 1}, LineString([(-5, 5), (15, 5)])),  # 10 inside
                ({"LID": 2}, LineString([(2, 0), (2, 4)])),     # 4 inside
            ],
        )
        out = self.dir / "sum_len.gpkg"
        spec = vs.validate_task({
            "mode": "sum_line_lengths",
            "inputPath": str(in_path),
            "targetPath": str(ln_path),
            "lenField": "LEN",
            "countField": "CNT",
            "outputPath": str(out),
        })
        vs.run_task(spec)
        _, recs = _read_all(out)
        self.assertAlmostEqual(recs[0][1]["LEN"], 14.0)
        self.assertEqual(recs[0][1]["CNT"], 2)

    def test_overlap_analysis(self):
        in_path = _write_vector(
            self.dir / "base.gpkg",
            ve.WKB_POLYGON,
            [{"name": "BID", "type": ve.OFT_INTEGER}],
            [({"BID": 1}, Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]))],  # area = 100
        )
        ov1_path = _write_vector(
            self.dir / "ov1.gpkg",
            ve.WKB_POLYGON,
            [{"name": "OID", "type": ve.OFT_INTEGER}],
            [({"OID": 1}, Polygon([(0, 0), (5, 0), (5, 10), (0, 10)]))],  # overlap = 50 (50%)
        )
        ov2_path = _write_vector(
            self.dir / "ov2.gpkg",
            ve.WKB_POLYGON,
            [{"name": "OID", "type": ve.OFT_INTEGER}],
            [({"OID": 2}, Polygon([(0, 0), (10, 0), (10, 2), (0, 2)]))],  # overlap = 20 (20%)
        )
        out = self.dir / "overlap.gpkg"
        spec = vs.validate_task({
            "mode": "overlap_analysis",
            "inputPath": str(in_path),
            "overlayLayers": [
                {"path": str(ov1_path), "name": "ov1"},
                {"path": str(ov2_path), "name": "ov2"},
            ],
            "outputPath": str(out),
        })
        vs.run_task(spec)
        _, recs = _read_all(out)
        attrs = recs[0][1]
        self.assertAlmostEqual(attrs["ov1_area"], 50.0)
        self.assertAlmostEqual(attrs["ov1_pc"], 50.0)
        self.assertAlmostEqual(attrs["ov2_area"], 20.0)
        self.assertAlmostEqual(attrs["ov2_pc"], 20.0)

    def test_cross_and_zonal_statistics(self):
        # 4x4 raster at origin (0, 4), px=1 -> x in [0,4], y in [0,4]
        arr = np.array([
            [1, 1, 2, 2],
            [1, 3, 2, -9999],
            [4, 4, 4, 4],
            [4, 4, 4, 4],
        ], dtype=np.float64)
        tif_path = _write_geotiff(self.dir / "grid.tif", arr, origin_x=0.0, origin_y=4.0, px=1.0, nodata=-9999.0)
        rmeta = vs.inspect_raster_meta(str(tif_path))
        self.assertEqual(rmeta["width"], 4)
        self.assertEqual(rmeta["height"], 4)
        self.assertEqual(rmeta["bandCount"], 1)

        # Zone covering top 2 rows: x in [0, 4], y in [2, 4]
        zone_path = _write_vector(
            self.dir / "zones.gpkg",
            ve.WKB_POLYGON,
            [{"name": "ZNAME", "type": ve.OFT_STRING, "width": 16}],
            [({"ZNAME": "TopHalf"}, Polygon([(0, 2), (4, 2), (4, 4), (0, 4)]))],
        )

        # cross_statistics: top 2 rows have three 1s, three 2s, one 3, one nodata
        out_cross = self.dir / "cross.gpkg"
        spec_c = vs.validate_task({
            "mode": "cross_statistics",
            "inputPath": str(zone_path),
            "rasterPath": str(tif_path),
            "band": 1,
            "columnPrefix": "HISTO_",
            "outputPath": str(out_cross),
        })
        vs.run_task(spec_c)
        _, recs_c = _read_all(out_cross)
        ac = recs_c[0][1]
        self.assertEqual(ac["HISTO_1"], 3)
        self.assertEqual(ac["HISTO_2"], 3)
        self.assertEqual(ac["HISTO_3"], 1)
        self.assertEqual(ac["HISTO_NODATA"], 1)

        # zonal_statistics: valid pixels = [1, 1, 1, 2, 2, 2, 3] -> count=7, sum=12, min=1, max=3, variety=3
        out_zonal = self.dir / "zonal.gpkg"
        spec_z = vs.validate_task({
            "mode": "zonal_statistics",
            "inputPath": str(zone_path),
            "rasterPath": str(tif_path),
            "band": 1,
            "statistics": ["count", "sum", "mean", "min", "max", "variety"],
            "columnPrefix": "Z_",
            "outputPath": str(out_zonal),
        })
        vs.run_task(spec_z)
        _, recs_z = _read_all(out_zonal)
        az = recs_z[0][1]
        self.assertAlmostEqual(az["Z_count"], 7.0)
        self.assertAlmostEqual(az["Z_sum"], 12.0)
        self.assertAlmostEqual(az["Z_mean"], 12.0 / 7.0, places=5)
        self.assertAlmostEqual(az["Z_min"], 1.0)
        self.assertAlmostEqual(az["Z_max"], 3.0)
        self.assertAlmostEqual(az["Z_variety"], 3.0)

    def test_unique_values(self):
        in_path = _write_vector(
            self.dir / "pts.gpkg",
            ve.WKB_POINT,
            [
                {"name": "A", "type": ve.OFT_STRING, "width": 16},
                {"name": "B", "type": ve.OFT_INTEGER},
            ],
            [
                ({"A": "x", "B": 1}, Point(0, 0)),
                ({"A": "x", "B": 1}, Point(1, 1)),
                ({"A": "y", "B": 2}, Point(2, 2)),
            ],
        )
        out = self.dir / "unique.gpkg"
        spec = vs.validate_task({
            "mode": "unique_values",
            "inputPath": str(in_path),
            "fields": ["A", "B"],
            "outputPath": str(out),
        })
        res = vs.run_task(spec)
        self.assertEqual(res["outputCount"], 2)
        rows = _read_table_rows(out)
        self.assertEqual(len(rows), 2)


if __name__ == "__main__":
    unittest.main()
