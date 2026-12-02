"""Release tiles draw simplified real boundaries. Density dots are not a layer."""
from __future__ import annotations

import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "release"
sys.path.insert(0, str(RELEASE / "server"))
import gis_core_client  # noqa: E402


def _tile_xy(lon, lat, zoom):
    scale = 2 ** zoom
    x = int((lon + 180.0) / 360.0 * scale)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * scale)
    return x, y


class ReleaseBoundaryContract(unittest.TestCase):
    def test_release_sources_do_not_advertise_density_dots(self):
        cpp = (RELEASE / "native" / "src" / "SDE1" / "gis_core.cpp").read_text(encoding="utf-8")
        native = (RELEASE / "web" / "maplibre-native.js").read_text(encoding="utf-8")
        client = (RELEASE / "server" / "gis_core_client.py").read_text(encoding="utf-8")
        adder = (RELEASE / "web" / "ui-system.js").read_text(encoding="utf-8")
        tools = (RELEASE / "web" / "map-tools-v1.js").read_text(encoding="utf-8")
        self.assertNotIn("overviewTile", cpp)
        self.assertNotIn('bytes(layerdata,1,"overview")', cpp)
        self.assertIn("belowOnePixel", cpp)
        self.assertIn("SimplifyPreserveTopology", cpp)
        self.assertIn("GWS0001!", cpp)
        self.assertIn("preserveDrawingBuffer:false", native)
        self.assertNotIn("toDataURL", native)
        self.assertIn("frameHoldTransform", native)
        self.assertIn("def index_cache_dir", client)
        self.assertNotIn('Path(data_root)/"cache"', client)
        self.assertNotIn("空间概览", native)
        self.assertNotIn("边界优先", native)
        self.assertNotIn("真实边界", native)
        self.assertNotIn('"source-layer":"overview"', native)
        self.assertNotIn("DETAIL_MIN_ZOOM", native)
        self.assertIn('"source-layer":"cadastre",minzoom:0', native)
        self.assertNotIn("overviewIndexRequired", client)
        self.assertIn('"overview":False', client)
        self.assertIn("envelopePending", client)
        self.assertNotIn("GWNativeProgressive", adder)
        self.assertIn("envelopePending", adder)
        self.assertNotIn('"source-layer":"overview"', tools)

    def test_low_zoom_tile_keeps_real_boundaries_and_skips_subpixel(self):
        exe = gis_core_client.EXE
        self.assertTrue(exe.is_file(), f"GIS Core 未编译：{exe}")
        directory = Path(tempfile.mkdtemp(prefix="gw-boundary-"))
        try:
            parcels = directory / "parcels.geojson"
            lines = directory / "lines.geojson"
            points = directory / "points.geojson"
            small = []
            for index, (lon, lat) in enumerate((
                (118.20, 32.20), (118.201, 32.20), (118.20, 32.201), (118.201, 32.201)
            )):
                size = 0.0005
                small.append({
                    "type": "Feature",
                    "properties": {"kind": "small", "n": index},
                    "geometry": {"type": "Polygon", "coordinates": [[
                        [lon, lat], [lon + size, lat], [lon + size, lat + size],
                        [lon, lat + size], [lon, lat],
                    ]]},
                })
            parcels.write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "properties": {"kind": "city"},
                    "geometry": {"type": "Polygon", "coordinates": [[
                        [118, 30], [122, 30], [122, 34], [118, 34], [118, 30],
                    ]]},
                }, *small],
            }), encoding="utf-8")
            lines.write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"kind": "long"},
                     "geometry": {"type": "LineString", "coordinates": [[118, 32], [122, 32]]}},
                    {"type": "Feature", "properties": {"kind": "short"},
                     "geometry": {"type": "LineString", "coordinates": [[118.2, 32.2], [118.20008, 32.20008]]}},
                ],
            }), encoding="utf-8")
            points.write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature", "properties": {"kind": "mark"},
                    "geometry": {"type": "Point", "coordinates": [118.2, 32.2]},
                }],
            }), encoding="utf-8")
            env = gis_core_client.env()
            env["GW_GIS_INDEX_DIR"] = str(directory / "index")
            os.makedirs(env["GW_GIS_INDEX_DIR"], exist_ok=True)
            proc = subprocess.Popen(
                [str(exe)], cwd=str(RELEASE), env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                wide = self._tile(proc, parcels, 0, 0, 0)
                self.assertFalse(wide["overview"])
                self.assertFalse(wide["lodPartial"])
                self.assertEqual(wide["featureCount"], 1)
                self.assertGreaterEqual(wide["skipped"], 4)
                blob = self._decode(wide["contentBase64"])
                self.assertIn(b"cadastre", blob)
                self.assertNotIn(b"overview", blob)
                zx, zy = _tile_xy(118.2, 32.2, 14)
                close = self._tile(proc, parcels, 14, zx, zy)
                self.assertFalse(close["overview"])
                self.assertGreaterEqual(close["featureCount"], 5)
                self.assertNotIn(b"overview", self._decode(close["contentBase64"]))
                roads = self._tile(proc, lines, 0, 0, 0)
                self.assertEqual(roads["featureCount"], 1)
                self.assertGreaterEqual(roads["skipped"], 1)
                self.assertNotIn(b"overview", self._decode(roads["contentBase64"]))
                marks = self._tile(proc, points, 0, 0, 0)
                self.assertEqual(marks["featureCount"], 1)
                self.assertNotIn(b"overview", self._decode(marks["contentBase64"]))
                sidecars = list((directory / "index").glob("*.gws"))
                self.assertGreaterEqual(len(sidecars), 3)
                for item in (directory / "index").glob("*.gwi"):
                    side = item.with_suffix(".gws")
                    self.assertTrue(side.is_file(), side.name)
                    self.assertEqual(side.read_bytes()[:8], b"GWS0001!")
            finally:
                if proc.poll() is None:
                    proc.kill()
                for stream in (proc.stdin, proc.stdout, proc.stderr):
                    if stream is not None:
                        stream.close()
                proc.wait(timeout=5)
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    def test_project_cache_ignores_mcp_zero_data(self):
        saved = {key: os.environ.get(key) for key in ("ZERO_DATA_ROOT", "GW_GIS_INDEX_DIR")}
        try:
            os.environ["ZERO_DATA_ROOT"] = (
                r"C:\Users\Administrator\Desktop\test\LocalMCP\src\ZERO"
                r"\bin\Debug\net9.0-windows\ZERO-Data")
            os.environ["GW_GIS_INDEX_DIR"] = os.environ["ZERO_DATA_ROOT"] + r"\cache\geoworkspace-gis-v2"
            chosen = gis_core_client.index_cache_dir()
            self.assertEqual(chosen, RELEASE / "cache" / "geoworkspace-gis-v2")
            self.assertNotIn("zero-data", str(chosen).casefold())
            self.assertNotIn("localmcp", str(chosen).casefold())
            os.environ.pop("GW_GIS_INDEX_DIR", None)
            self.assertEqual(gis_core_client.index_cache_dir(), chosen)
            custom = Path(tempfile.mkdtemp(prefix="gw-index-dir-"))
            try:
                os.environ["GW_GIS_INDEX_DIR"] = str(custom)
                self.assertEqual(gis_core_client.index_cache_dir(), custom)
            finally:
                shutil.rmtree(custom, ignore_errors=True)
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

    def test_shared_edge_is_snapped_once(self):
        exe = gis_core_client.EXE
        self.assertTrue(exe.is_file(), f"GIS Core 未编译：{exe}")
        directory = Path(tempfile.mkdtemp(prefix="gw-shared-edge-"))
        try:
            path = directory / "shared.geojson"
            def square(lon, lat):
                return [[lon, lat], [lon + 0.01, lat], [lon + 0.01, lat + 0.01], [lon, lat + 0.01], [lon, lat]]
            path.write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"n": 1},
                     "geometry": {"type": "Polygon", "coordinates": [square(118.20, 32.20)]}},
                    {"type": "Feature", "properties": {"n": 2},
                     "geometry": {"type": "Polygon", "coordinates": [square(118.21, 32.20)]}},
                ],
            }), encoding="utf-8")
            env = gis_core_client.env()
            env["GW_GIS_INDEX_DIR"] = str(directory / "index")
            os.makedirs(env["GW_GIS_INDEX_DIR"], exist_ok=True)
            proc = subprocess.Popen(
                [str(exe)], cwd=str(RELEASE), env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                layer = self._layer_name(proc, path)
                self._ask(proc, {"cmd": "index_build", "path": str(path), "layer": layer, "force": True})
                sidecars = list((directory / "index").glob("*.gws"))
                self.assertEqual(len(sidecars), 1)
                feats = self._parse_gws(sidecars[0])
                self.assertEqual(len(feats), 2)
                left = self._band_points(feats[0][1], 0)
                right = self._band_points(feats[1][1], 0)
                self.assertIsNotNone(left)
                self.assertIsNotNone(right)
                self.assertGreaterEqual(len(set(left) & set(right)), 2)
            finally:
                if proc.poll() is None:
                    proc.kill()
                for stream in (proc.stdin, proc.stdout, proc.stderr):
                    if stream is not None:
                        stream.close()
                proc.wait(timeout=5)
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    def _parse_gws(self, path):
        data = Path(path).read_bytes()
        self.assertEqual(data[:8], b"GWS0001!")
        _signature, count, blob_size = struct.unpack_from("<QQQ", data, 8)
        self.assertEqual(len(data), 32 + count * 24 + blob_size)
        blob = data[32 + count * 24:32 + count * 24 + blob_size]
        feats = []
        previous = None
        for index in range(count):
            fid, offset, length, _pad = struct.unpack_from("<qQII", data, 32 + index * 24)
            self.assertGreaterEqual(length, 1)
            if previous is not None:
                self.assertGreater(fid, previous)
            previous = fid
            feats.append((fid, blob[offset:offset + length]))
        return feats

    def _band_points(self, record, band):
        mask = record[0]
        if not (mask & (1 << band)):
            return None
        pos = 1
        for index in range(3):
            if not (mask & (1 << index)):
                continue
            _kind = record[pos]
            pos += 1
            part_count = struct.unpack_from("<H", record, pos)[0]
            pos += 2
            points = []
            for _part in range(part_count):
                ring_count = struct.unpack_from("<H", record, pos)[0]
                pos += 2
                for _ring in range(ring_count):
                    count = struct.unpack_from("<I", record, pos)[0]
                    pos += 4
                    for _point in range(count):
                        points.append(struct.unpack_from("<ii", record, pos))
                        pos += 8
            if index == band:
                return points
        return None

    def _ask(self, proc, payload):
        proc.stdin.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
        proc.stdin.flush()
        while True:
            line = proc.stdout.readline()
            if not line:
                raise AssertionError("GIS Core 未返回结果：" + payload["cmd"])
            result = json.loads(line)
            if result.get("event") == "index_progress":
                continue
            if not result.get("ok"):
                raise AssertionError(result.get("error") or result)
            return result

    def _layer_name(self, proc, path):
        listed = self._ask(proc, {"cmd": "layers", "path": str(path)})
        names = [item["name"] for item in listed["layers"]]
        self.assertEqual(len(names), 1, names)
        return names[0]

    def _tile(self, proc, path, z, x, y):
        layer = self._layer_name(proc, path)
        self._ask(proc, {"cmd": "index_build", "path": str(path), "layer": layer, "force": True})
        return self._ask(proc, {"cmd": "tile", "path": str(path), "layer": layer, "z": z, "x": x, "y": y})

    @staticmethod
    def _decode(text):
        import base64
        return base64.b64decode(text, validate=True)


if __name__ == "__main__":
    unittest.main()
