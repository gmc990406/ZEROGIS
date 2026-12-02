"""Generated-table coverage for the P4 read-only XY conversion flow."""
from __future__ import annotations

import hashlib
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(os.environ.get("GW_TEST_PROJECT",Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "server"))
import gdal_bridge
import xy_table


class XyTableConversion(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not gdal_bridge.available():
            raise unittest.SkipTest("isolated project GDAL is unavailable")
        configured = os.environ.get("ZERO_TEMP_DIR")
        cls.temp_root = Path(configured) if configured else Path(tempfile.gettempdir())
        cls.temp_root.mkdir(parents=True, exist_ok=True)

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="p4-xy-", dir=self.temp_root)
        self.directory = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_csv_conversion_uses_explicit_crs_and_preserves_rows(self):
        path = self.directory / "points.csv"
        path.write_text("name,longitude,latitude\na,120,32\nb,121,33\nbad,nope,34\n",
                        encoding="utf-8", newline="")
        before = hashlib.sha256(path.read_bytes()).hexdigest()
        profile = xy_table.preview({"path": str(path)})
        self.assertEqual("longitude", profile["suggestedX"])
        self.assertEqual("latitude", profile["suggestedY"])
        result = xy_table.convert({"path": str(path), "xField": "longitude", "yField": "latitude",
                                   "sourceCrs": "EPSG:4326"})
        self.assertEqual(2, result["featureCount"])
        self.assertEqual(1, result["skippedCount"])
        self.assertEqual([4], result["skippedRows"])
        first = result["geojson"]["features"][0]
        self.assertEqual(2, first["id"])
        self.assertEqual([120.0, 32.0], first["geometry"]["coordinates"])
        self.assertEqual({"name": "a", "longitude": "120", "latitude": "32"}, first["properties"])
        self.assertEqual(before, hashlib.sha256(path.read_bytes()).hexdigest())

    def test_projected_coordinates_are_transformed_by_gdal(self):
        path = self.directory / "projected.tsv"
        path.write_text("id\tx\ty\n1\t13358338.895192828\t3763310.627144653\n", encoding="utf-8")
        result = xy_table.convert({"path": str(path), "xField": "x", "yField": "y",
                                   "sourceCrs": "EPSG:3857", "delimiter": "tab"})
        point = result["geojson"]["features"][0]["geometry"]["coordinates"]
        self.assertAlmostEqual(120, point[0], places=5)
        self.assertAlmostEqual(32, point[1], places=5)

    def test_blank_rows_do_not_shift_source_row_ids(self):
        path = self.directory / "rows.csv"
        path.write_text("id,x,y\nfirst,120,32\n\nsecond,121,33\nbad,nope,34\n",
                        encoding="utf-8", newline="")
        result = xy_table.convert({"path": str(path), "xField": "x", "yField": "y",
                                   "sourceCrs": "EPSG:4326"})
        self.assertEqual([2, 4], [feature["id"] for feature in result["geojson"]["features"]])
        self.assertEqual(1, result["skippedCount"])
        self.assertEqual([5], result["skippedRows"])

    def test_out_of_world_transformed_coordinate_is_counted_as_skipped(self):
        path = self.directory / "world.csv"
        path.write_text("id,x,y\nok,120,32\noutside,200,95\n", encoding="utf-8", newline="")
        result = xy_table.convert({"path": str(path), "xField": "x", "yField": "y",
                                   "sourceCrs": "EPSG:4326"})
        self.assertEqual(1, result["featureCount"])
        self.assertEqual(1, result["skippedCount"])
        self.assertEqual([3], result["skippedRows"])

    def test_missing_crs_and_unknown_fields_are_rejected(self):
        path = self.directory / "points.csv"
        path.write_text("x,y\n120,32\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "明确输入源坐标系"):
            xy_table.convert({"path": str(path), "xField": "x", "yField": "y"})
        with self.assertRaisesRegex(ValueError, "不在所选表头"):
            xy_table.convert({"path": str(path), "xField": "missing", "yField": "y",
                              "sourceCrs": "EPSG:4326"})

    @unittest.skipUnless(importlib.util.find_spec("openpyxl"), "openpyxl is optional")
    def test_xlsx_sheet_preview_and_conversion(self):
        from openpyxl import Workbook
        path = self.directory / "points.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Coordinates"
        sheet.append(["id", "经度", "纬度"])
        sheet.append(["1", 120, 32])
        workbook.create_sheet("Other").append(["unused"])
        workbook.save(path)
        profile = xy_table.preview({"path": str(path)})
        self.assertEqual(["Coordinates", "Other"], profile["worksheets"])
        result = xy_table.convert({"path": str(path), "worksheet": "Coordinates", "xField": "经度",
                                   "yField": "纬度", "sourceCrs": "EPSG:4326"})
        self.assertEqual(1, result["featureCount"])
        self.assertEqual("Coordinates", result["name"].split(" - ", 1)[1])

    @unittest.skipUnless(importlib.util.find_spec("openpyxl"), "openpyxl is optional")
    def test_xlsx_expanded_size_is_checked_before_workbook_parse(self):
        from openpyxl import Workbook
        path = self.directory / "bounded.xlsx"
        workbook = Workbook()
        workbook.active.append(["x", "y"])
        workbook.active.append([120, 32])
        workbook.save(path)
        original = xy_table.MAX_XLSX_UNCOMPRESSED_BYTES
        xy_table.MAX_XLSX_UNCOMPRESSED_BYTES = 1
        try:
            with self.assertRaisesRegex(ValueError, "解压后总大小"):
                xy_table.preview({"path": str(path)})
        finally:
            xy_table.MAX_XLSX_UNCOMPRESSED_BYTES = original

    @unittest.skipUnless(importlib.util.find_spec("openpyxl"), "openpyxl is optional")
    def test_xlsx_projected_coordinates_keep_numeric_precision(self):
        from openpyxl import Workbook
        path = self.directory / "projected.xlsx"
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.append(["id", "easting", "northing"])
        worksheet.append(["1", 13358338.895192828, 3763310.627144653])
        workbook.save(path)
        result = xy_table.convert({"path": str(path), "xField": "easting", "yField": "northing",
                                   "sourceCrs": "EPSG:3857"})
        point = result["geojson"]["features"][0]["geometry"]["coordinates"]
        self.assertAlmostEqual(120, point[0], places=5)
        self.assertAlmostEqual(32, point[1], places=5)


if __name__ == "__main__":
    unittest.main()
