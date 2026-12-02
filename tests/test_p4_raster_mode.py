"""Focused P4 raster display tests using generated data only."""
from __future__ import annotations

import base64
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(os.environ.get("GW_TEST_PROJECT",Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "server"))
import gdal_bridge
import local_files


def make_raster(path: Path, bands: int) -> None:
    gdal_bridge.run(
        "gdal_create.exe", "-of", "GTiff", "-outsize", "8", "8",
        "-bands", str(bands), "-ot", "Int16", "-a_srs", "EPSG:4326",
        "-a_ullr", "119.9", "32.5", "120.0", "32.4", "-a_nodata", "-9999",
        "-burn", "1000", str(path), timeout=30, limit=1024,
    )


class RasterPreviewModes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not gdal_bridge.available():
            raise unittest.SkipTest("isolated project GDAL is unavailable")
        configured = os.environ.get("ZERO_TEMP_DIR")
        cls.temp_root = Path(configured) if configured else Path(tempfile.gettempdir())
        cls.temp_root.mkdir(parents=True, exist_ok=True)

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="p4-raster-", dir=self.temp_root)
        self.directory = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_dem_is_an_explicit_single_band_display_proxy(self):
        source = self.directory / "dem.tif"
        make_raster(source, 1)
        result = local_files.read_gis(str(source), raster_mode="dem")
        raster = result["raster"]
        self.assertEqual("dem", raster["mode"])
        self.assertEqual(1, raster["bandCount"])
        self.assertEqual(-9999.0, raster["noDataValue"])
        self.assertTrue(base64.b64decode(raster["dataUrl"].split(",", 1)[1]).startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertIn("仍未验收", result["note"])

    def test_dem_rejects_multiband_source_instead_of_guessing_a_band(self):
        source = self.directory / "multiband.tif"
        make_raster(source, 3)
        with self.assertRaisesRegex(ValueError, "单波段"):
            local_files.read_gis(str(source), raster_mode="dem")

    def test_unknown_raster_mode_is_rejected(self):
        source = self.directory / "dem.tif"
        make_raster(source, 1)
        with self.assertRaisesRegex(ValueError, "模式无效"):
            local_files.read_gis(str(source), raster_mode="not-a-mode")


if __name__ == "__main__":
    unittest.main()
