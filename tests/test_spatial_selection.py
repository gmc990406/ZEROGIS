import copy
import math
import unittest

from server.spatial_selection import SpatialConditions, _project_geometry, select_spatial


class SpatialSelectionProjectionTests(unittest.TestCase):
    def test_advanced_spatial_relations_and_match_sets(self):
        def geometry(kind,coordinates):
            return {"geometry":{"type":kind,"coordinates":coordinates}}
        base=geometry("LineString",[[0,0],[0,1]])
        cross=geometry("LineString",[[-1,.5],[1,.5]])
        apart=geometry("LineString",[[2,0],[2,1]])
        data={"target":[base,cross,apart],"reference":[base]}
        self.assertEqual(select_spatial(data,conditions=SpatialConditions(["equals","crosses"],"any"))["indices"],[0,1])
        self.assertEqual(select_spatial(data,conditions=SpatialConditions(["equals","crosses"],"all"))["indices"],[])
        self.assertEqual(select_spatial(data,conditions=SpatialConditions(["disjoint"],"any"))["indices"],[2])

    def test_distance_reprojects_coordinates_and_checks_the_threshold(self):
        from threading import Event
        from server.spatial_selection import SpatialCancelled
        def point(metres):
            longitude=metres*180/(math.pi*6378137)
            return {"geometry":{"type":"Point","coordinates":[longitude,0]}}
        data={"target":[point(49.99),point(50.01)],"reference":[point(0)]}
        near=SpatialConditions(["dwithin"],"any",50,3857)
        self.assertEqual(select_spatial(data,conditions=near)["indices"],[0])
        with self.assertRaisesRegex(ValueError,"投影坐标系"):
            select_spatial(data,conditions=SpatialConditions(["dwithin"],"any",50,4326))
        stop=Event();stop.set()
        with self.assertRaises(SpatialCancelled):select_spatial(data,cancel=stop,conditions=near)
    def test_screen_geometry_can_be_checked_in_web_mercator(self):
        target = [{"type": "Feature", "id": 17, "geometry": {
            "type": "Point", "coordinates": [0.0, 60.0]}, "properties": {}}]
        reference = [{"type": "Feature", "geometry": {
            "type": "Polygon", "coordinates": [[
                [-0.001, 59.999], [0.001, 59.999], [0.001, 60.001],
                [-0.001, 60.001], [-0.001, 59.999],
            ]]}, "properties": {}}]
        original = copy.deepcopy((target, reference))

        result = select_spatial({"target": target, "reference": reference,
                                 "relation": "intersects", "crs": "EPSG:3857"})

        self.assertEqual(result["indices"], [0])
        self.assertEqual(result["crs"], "EPSG:3857")
        self.assertEqual((target, reference), original, "projection must not mutate map features")

    def test_projection_matches_web_mercator_formula_and_keeps_z(self):
        projected = _project_geometry({"type": "Point", "coordinates": [1, 1, 7]})
        radius = 6378137.0
        self.assertAlmostEqual(projected["coordinates"][0], radius * math.pi / 180)
        self.assertAlmostEqual(projected["coordinates"][1], radius * math.log(math.tan(math.pi / 4 + math.pi / 360)))
        self.assertEqual(projected["coordinates"][2], 7)

    def test_projection_rejects_coordinates_outside_web_mercator(self):
        with self.assertRaisesRegex(ValueError, "Web Mercator 纬度范围"):
            _project_geometry({"type": "Point", "coordinates": [0, 86]})

    def test_attribute_search_supports_not_contains_and_numeric_equality(self):
        import pathlib, sys
        sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "server"))
        from server.attribute_search import where_clause
        self.assertEqual(where_clause("DLMC", "not_contains", "水田"), "NOT (\"DLMC\" ILIKE '%水田%')")
        self.assertEqual(where_clause("DLMC", "starts_with", "01"), "\"DLMC\" ILIKE '01%'")
        self.assertEqual(where_clause("DLMC", "ends_with", "01"), "\"DLMC\" ILIKE '%01'")
        self.assertEqual(where_clause("DLMC", "is_null", ""), "\"DLMC\" IS NULL")
        self.assertEqual(where_clause("DLMC", "is_not_null", ""), "\"DLMC\" IS NOT NULL")
        self.assertEqual(where_clause("MJ", "=", "125.5", numeric=True), "\"MJ\" = 125.5")
        self.assertEqual(where_clause("MJ", "!=", "125.5", numeric=True), "\"MJ\" != 125.5")

    def test_native_source_spatial_selection_and_unlimited_attribute_search(self):
        import pathlib, sys
        root = pathlib.Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root / "server"))
        import attribute_search
        gpkg = root / "workspace" / "多图层测试库.gpkg"
        if gpkg.is_file():
            attr_res = attribute_search.query(str(gpkg), "Parcels", "PARCEL_ID", "contains", "ZD")
            self.assertEqual(attr_res["matched"], 2)
            self.assertEqual(attr_res["fids"], [1, 2])
            self.assertFalse(attr_res["hasMore"])
            loc_res = select_spatial({
                "targetSource": {"path": str(gpkg), "layer": "Parcels"},
                "referenceSource": {"path": str(gpkg), "layer": "ControlPoints"},
                "relation": "intersects",
            })
            self.assertGreaterEqual(loc_res["matched"], 1)
            self.assertTrue(len(loc_res["fids"]) >= 1)
            circle_poly = {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.772, 32.052], [118.775, 32.052], [118.775, 32.0545], [118.772, 32.0545], [118.772, 32.052]]],
                },
            }
            circle_res = select_spatial({
                "targetSource": {"path": str(gpkg), "layer": "Parcels"},
                "reference": [circle_poly],
                "relation": "intersects",
                "crs": "EPSG:3857",
            })
            self.assertEqual(circle_res["fids"], [1])
        gdb = pathlib.Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if gdb.exists():
            gdb_attr = attribute_search.query(str(gdb), "DJZQ", "YSDM", "notempty", "")
            self.assertGreater(gdb_attr["matched"], 200, "attribute search must not truncate at 200 features")
            self.assertEqual(len(gdb_attr["fids"]), gdb_attr["matched"])
            self.assertFalse(gdb_attr["hasMore"])


if __name__ == "__main__":
    unittest.main()
