"""Project schemas preserve bookmarks, markers and local graphics."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import project_package
import project_store


def project(version=2):
    document = {
        "id": "map-1", "name": "地图一", "order": 0,
        "view": {"center": [32.0, 118.0], "zoom": 12}, "layers": [],
    }
    if version >= 2:
        document["bookmarks"] = [
            {"id": "bm-1", "name": "主城", "center": [32.1, 118.2], "zoom": 14.5},
            {"id": "bm-2", "name": "边界", "center": [31.9, 117.8], "zoom": 10},
        ]
    if version >= 3:
        document["markers"] = [
            {"id": "mk-1", "name": "控制点", "note": "现场核验", "coordinates": [32.2, 118.3],
             "color": "#197cae", "visible": True},
        ]
        document["graphics"] = [
            {"id": "graphics-1", "name": "草绘", "order": 0, "kind": "polygon", "color": "#087ac5",
             "visible": True, "group_path": ["成果"], "features": [
              {"type": "Feature", "id": "draft-1", "properties": {"名称": "草绘面"},
               "geometry": {"type": "Polygon", "coordinates": [[[118, 32], [118.1, 32], [118.1, 32.1], [118, 32]]]}}
             ]}
        ]
    return {
        "schema": "zerogis.project", "schema_version": version,
        "project_id": str(uuid.uuid4()), "name": "书签工程",
        "saved_at": "2026-11-11T09:00:00Z", "generation": 1,
        "active_document_id": "map-1",
        "path_policy": {"file_reference_mode": "absolute"},
        "crs": {"display": "EPSG:4326", "authority": "EPSG", "code": 4326, "geographic": True},
        "documents": [document],
    }


class MapBookmarkSchemaTests(unittest.TestCase):
    def test_v2_bookmarks_round_trip_in_native_project_package(self):
        source = project()
        project_store.validate_project(source)
        payload = project_package.build(source)
        restored, _summary = project_package.unpack(payload)
        self.assertEqual(restored, source)
        self.assertEqual(restored["documents"][0]["bookmarks"][0]["center"], [32.1, 118.2])

    def test_v1_without_bookmarks_remains_valid(self):
        legacy = project(version=1)
        project_store.validate_project(legacy)
        self.assertNotIn("bookmarks", legacy["documents"][0])

    def test_v2_rejects_missing_or_invalid_bookmarks(self):
        missing = project()
        del missing["documents"][0]["bookmarks"]
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(missing)
        for bad in (
            [{"id": "bm-1", "name": "", "center": [32, 118], "zoom": 12}],
            [{"id": "bm-1", "name": "bad", "center": [91, 118], "zoom": 12}],
            [{"id": "bm-1", "name": "bad", "center": [32, 118], "zoom": 25}],
            [{"id": "bm-1", "name": "bad", "center": [32, 118], "zoom": 12, "extra": True}],
            [
                {"id": "bm-1", "name": "one", "center": [32, 118], "zoom": 12},
                {"id": "bm-1", "name": "two", "center": [31, 117], "zoom": 11},
            ],
        ):
            value = deepcopy(project())
            value["documents"][0]["bookmarks"] = bad
            with self.subTest(bookmarks=bad), self.assertRaises((ValueError, TypeError)):
                project_store.validate_project(value)

    def test_v1_does_not_silently_accept_v2_fields(self):
        value = project(version=1)
        value["documents"][0]["bookmarks"] = []
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(value)

    def test_v3_markers_graphics_groups_round_trip(self):
        source = project(version=3)
        project_store.validate_project(source)
        payload = project_package.build(source)
        restored, _summary = project_package.unpack(payload)
        self.assertEqual(restored, source)
        self.assertEqual(restored["documents"][0]["markers"][0]["coordinates"], [32.2, 118.3])
        self.assertEqual(restored["documents"][0]["graphics"][0]["group_path"], ["成果"])

    def test_v3_empty_nested_groups_survive_package_round_trip(self):
        value = project(version=3)
        groups = [["成果"], ["成果", "空组"], ["成果", "空组", "子组"]]
        value["documents"][0]["groups"] = groups
        project_store.validate_project(value)
        restored, _ = project_package.unpack(project_package.build(value))
        self.assertEqual(restored["documents"][0]["groups"], groups)

    def test_v3_group_validation_rejects_corrupt_or_excessive_paths(self):
        for groups in (None, "组", [[]], [[""]], [["组"]]*2,
                       [["过长"*40]], [["a"]*17], [["bad\x00name"]],
                       [[str(i)] for i in range(2001)]):
            value = project(version=3)
            value["documents"][0]["groups"] = groups
            with self.subTest(groups=str(groups)[:80]), self.assertRaises((ValueError, TypeError)):
                project_store.validate_project(value)

    def test_v3_optional_marker_style_and_groups_round_trip(self):
        source = project(version=3)
        source["documents"][0]["markers"][0]["styleId"] = "pin-red"
        source["documents"][0]["markers"][0]["groupId"] = "group-1"
        source["documents"][0]["marker_groups"] = [
            {"id": "group-1", "name": "外业", "parentId": "", "visible": True},
            {"id": "group-2", "name": "补测", "parentId": "group-1", "visible": False},
        ]
        source["documents"][0]["marker_root_visible"] = False
        project_store.validate_project(source)
        restored, _summary = project_package.unpack(project_package.build(source))
        self.assertEqual(restored, source)

    def test_v3_rejects_bad_marker_style_or_group_cycle(self):
        styled = project(version=3)
        styled["documents"][0]["markers"][0]["styleId"] = "star-red"
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(styled)
        dangling = project(version=3)
        dangling["documents"][0]["markers"][0]["groupId"] = "missing"
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(dangling)
        cycle = project(version=3)
        cycle["documents"][0]["marker_groups"] = [
            {"id": "a", "name": "甲", "parentId": "b", "visible": True},
            {"id": "b", "name": "乙", "parentId": "a", "visible": True},
        ]
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(cycle)

    def test_v3_rejects_invalid_marker_and_graphic_geometry(self):
        bad_marker = project(version=3)
        bad_marker["documents"][0]["markers"][0]["coordinates"] = [91, 118]
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(bad_marker)
        bad_graphic = project(version=3)
        bad_graphic["documents"][0]["graphics"][0]["features"][0]["geometry"]["coordinates"][0][0] = [181, 32]
        with self.assertRaisesRegex(ValueError, "PROJECT_SCHEMA_INVALID"):
            project_store.validate_project(bad_graphic)


if __name__ == "__main__":
    unittest.main(verbosity=2)
