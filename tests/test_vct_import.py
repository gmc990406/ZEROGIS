"""VCT import: independent format, OGR output, identity, topology and cancellation."""
from pathlib import Path
from contextlib import closing
import hashlib
import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
ROOT=Path(os.environ.get("GW_TEST_PROJECT",Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(ROOT/"server"))
import gdal_bridge
import vct_format
import vct_import

def point_text(*,identifier=17,value="9007199254740993",coord="118,32",dim=2,fields=None,row=None):
    fields=fields or ["编号,Int8","地籍号,Char,30","备注,Char,40","空值,Double","日期,Datetime"]
    row=row or f"{identifier}|{value}|000017|中文,文字||20261116T12:30:04.123456"
    return "\n".join(["HeadBegin","DataMark:CNSDTF-VCT","Version:GB/T 17798-2007","CoordinateSystemType:D",
        f"Dim:{dim}","XYUnit:D","Spheroid:WGS84,6378137,298.257223563","Separator:|","HeadEnd",
        "FeatureCodeBegin","P,宗地点,Point,属性","FeatureCodeEnd","TableStructureBegin",
        f"属性,{len(fields)}",*fields,"0","TableStructureEnd",
        "PointBegin",str(identifier),"P","0","1",coord,"0","PointEnd",
        "AttributeBegin","属性",row,"TableEnd","AttributeEnd"])+"\n"

def point_xml():
    return """<?xml version="1.0" encoding="UTF-8"?>
<dataset xmlns="http://www.csdf.org/Schema"><vectorData>
<vectorMetaData><version>GB/T 17798-2007</version><coordinateSystem>D</coordinateSystem><dim>2</dim><xyUnit><name>D</name></xyUnit>
<spheroid><name>WGS84</name><semiMajor>6378137</semiMajor><inverseFlatten>298.257223563</inverseFlatten></spheroid><separator>|</separator></vectorMetaData>
<featureCodes><featureCode><code>P</code><name>宗地点</name><geometryType>Point</geometryType><tableName>属性</tableName></featureCode></featureCodes>
<tableStructures><tableStructure><tableName>属性</tableName><fields>
<field><name>编号</name><type>Int8</type></field><field><name>地籍号</name><type>Char</type><totalDigitals>30</totalDigitals></field>
<field><name>备注</name><type>Char</type><totalDigitals>40</totalDigitals></field><field><name>空值</name><type>Double</type></field>
<field><name>日期</name><type>Datetime</type></field></fields></tableStructure></tableStructures>
<pointFeatures><pointFeature><featureProperty><featureID>17</featureID><featureCode>P</featureCode></featureProperty><type>1</type><point>118 32</point></pointFeature></pointFeatures>
<attributeTables><attributeTable><tableName>属性</tableName><records><row>17|9007199254740993|000017|中文,文字||20261116T12:30:04.123456</row></records></attributeTable></attributeTables>
</vectorData></dataset>"""

def indirect_text():
    return """HeadBegin
DataMark:CNSDTF-VCT
Version:GB/T 17798-2007
CoordinateSystemType:D
Spheroid:WGS84,6378137,298.257223563
HeadEnd
FeatureCodeBegin
L,边界,Line,
A,宗地,Polygon,
FeatureCodeEnd
TableStructureBegin
TableStructureEnd
LineBegin
1
L
0
1
1
11
3
0,0
2,0
2,2
0
2
L
0
1
1
11
3
0,0
0,2
2,2
0
3
L
0
100
2
1,-2
0
LineEnd
PolygonBegin
4
A
0
100
1,1
21
1
3
0
5
A
0
100
1,1
22
1
-4
0
PolygonEnd
"""

class VctTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix="gw-vct-test-",dir=os.environ.get("ZERO_TEMP_DIR") or None)
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.env=patch.dict(os.environ,{"GW_VCT_IMPORT_DIR":str(self.home/"imports")})
        self.env.start();self.addCleanup(self.env.stop)

    def file(self,text=None,suffix=".vct"):
        f=self.home/("input"+suffix)
        f.write_bytes((text or point_text()).encode("utf-8"))
        return f

    def test_text_xml_equal_types_and_identity(self):
        a=vct_format.read_bytes(point_text().encode())
        b=vct_format.read_bytes(point_xml().encode())
        self.assertEqual(a["layers"],b["layers"])
        self.assertEqual(a["layers"][0]["features"][0]["values"],[9007199254740993,"000017","中文,文字",None,"2026-11-16T12:30:04.123456"])
        self.assertEqual(a["layers"][0]["sourceCode"],"P")

    def test_supported_encodings_and_content_sniff(self):
        for encoding in ("utf-8-sig","gb2312","gb18030"):
            self.assertEqual(vct_format.read_bytes(point_text().encode(encoding))["layers"][0]["features"][0]["id"],17)
        xml=point_xml().replace("UTF-8","UTF-16")
        self.assertEqual(vct_format.read_bytes(xml.encode("utf-16"))["layers"][0]["features"][0]["id"],17)
        self.assertEqual(vct_format.read_bytes(("\n"*300+point_xml().split("?>",1)[1]).encode())["encoding"],"XML")

    def test_rejects_bad_xml_entities_namespace_and_depth(self):
        for xml in ["<config/>","<dataset xmlns='urn:other'><vectorData/></dataset>",
                    "<dataset><imageData/></dataset>","<!DOCTYPE dataset [<!ENTITY x 'x'>]><dataset>&x;</dataset>",
                    "<dataset><vectorData/>",
                    "<dataset><vectorData>"+"<a>"*70+"</a>"*70+"</vectorData></dataset>"]:
            with self.subTest(xml=xml[:60]),self.assertRaises(vct_format.VctError):
                vct_format.read_bytes(xml.encode())

    def test_rejects_missing_duplicate_and_bad_attributes(self):
        valid=point_text()
        for bad in [valid.replace("17|9007199254740993","17|bad"),valid.replace("|000017|","|"),
                    valid.replace("17|9007199254740993|000017|中文,文字||20261116T12:30:04.123456\n",""),
                    valid.replace("PointEnd","17\nP\n0\n1\n119,33\n0\nPointEnd"),
                    valid.replace("Int8","Int1")]:
            with self.subTest(bad=bad[-100:]),self.assertRaises(vct_format.VctError):
                vct_format.read_bytes(bad.encode())

    def test_signed_indirect_references_and_cycles(self):
        parsed=vct_format.read_bytes(indirect_text().encode())
        a,b=parsed["layers"][1]["features"]
        expected=[(0,0),(2,0),(2,2),(0,2),(0,0)]
        self.assertEqual(a["parts"],[expected])
        self.assertEqual(b["parts"],[list(reversed(expected))])
        with self.assertRaisesRegex(vct_format.VctError,"循环"):
            vct_format.read_bytes(indirect_text().replace("1,-2","3,-2").encode())
        with self.assertRaisesRegex(vct_format.VctError,"引用"):
            vct_format.read_bytes(indirect_text().replace("1,-2","99,-2").encode())

    def test_bounded_expansion_and_cancel(self):
        flag=threading.Event();flag.set()
        with self.assertRaises(vct_format.Cancelled):
            vct_format.read_bytes(point_text().encode(),flag)
        with patch.object(vct_format,"MAX_POINTS",5),self.assertRaises(vct_format.VctError):
            vct_format.read_bytes(indirect_text().encode())

    def test_no_crs_guess_and_invalid_parameters(self):
        meta=vct_format.read_bytes(point_text().encode())["metadata"]
        self.assertEqual(vct_import.crs_definition(meta),"EPSG:4326")
        for change in [{"spheroid":""},{"coordinatesystemtype":"C"},{"spheroid":"WGS84,6000000,298.257223563"},
                       {"primemeridianlongitude":"2"},{"xyunit":"M"},{"coordinatesystemtype":"P","projection":"unknown"}]:
            with self.subTest(change=change),self.assertRaises(ValueError):
                vct_import.crs_definition({**meta,**change})

    def test_axis_offset_and_3d_are_explicit(self):
        self.assertEqual(vct_import.position([1,2,3],{"offset":"4,5,6","xaxisdirection":"N","yaxisdirection":"W"}),[-7,5,9])
        for meta in [{"offset":"1,2"},{"offset":"nan,2,3"},{"xaxisdirection":"N","yaxisdirection":"S"}]:
            with self.assertRaises(ValueError):
                vct_import.position([1,2,3],meta)
        parsed=vct_format.read_bytes(point_text(coord="118,32,10",dim=3).encode())
        wkt,_=vct_import.geometry_wkt(parsed["layers"][0]["features"][0],"point",parsed["metadata"])
        self.assertIn("Z",wkt);self.assertIn("10",wkt)

    def test_polygon_holes_islands_and_invalid_boundaries(self):
        rings=[[(25,25),(35,25),(35,35),(25,35),(25,25)],
               [(20,20),(40,20),(40,40),(20,40),(20,20)],
               [(50,50),(51,50),(51,51),(50,51),(50,50)],
               [(27,27),(28,27),(28,28),(27,28),(27,27)]]
        wkt,bounds=vct_import.geometry_wkt({"parts":rings},"polygon",{})
        from shapely import wkt as parser
        self.assertEqual(parser.loads(wkt).area,302)
        self.assertEqual(bounds,(20,20,51,51))
        for parts in [[[(0,0),(1,1),(0,1),(1,0),(0,0)]],[rings[0],rings[0]]]:
            with self.assertRaises(ValueError):
                vct_import.geometry_wkt({"parts":parts},"polygon",{})

    def test_path_schema_and_size_guards(self):
        for params in [{"path":"relative.vct"},{"path":"//host/share/test.vct"},{"path":str(self.home/"x.exe")},{"path":str(self.file()),"output":"bad"}]:
            with self.subTest(params=params),self.assertRaises(ValueError):
                vct_import.validate(params)
        f=self.file()
        with f.open("r+b") as stream:stream.truncate(vct_format.MAX_BYTES+1)
        with self.assertRaises(ValueError):
            vct_import.source(str(f))

    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_real_geopackage_identity_fields_roundtrip_and_ownership(self):
        path=self.file();before=hashlib.sha256(path.read_bytes()).hexdigest()
        result=vct_import.convert({"path":str(path)})
        self.assertTrue(result["verified"])
        self.assertEqual(result["navigationBounds"],[118,32,118,32])
        self.assertEqual(result["layers"][0]["featureCode"],"P")
        with closing(sqlite3.connect(result["path"])) as db:
            row=db.execute('SELECT _vct_id,"编号","地籍号","备注","空值","日期" FROM vct_1').fetchone()
            self.assertEqual(row[:5],(17,9007199254740993,"000017","中文,文字",None))
            self.assertEqual(db.execute("SELECT data_type,srs_id FROM gpkg_contents WHERE table_name='vct_1'").fetchone(),("features",4326))
            self.assertEqual(db.execute("SELECT geometry_type_name FROM gpkg_geometry_columns WHERE table_name='vct_1'").fetchone()[0],"MULTIPOINT")
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),before)
        second=vct_import.convert({"path":str(path)})
        self.assertNotEqual(result["path"],second["path"])
        vct_import.discard(result)
        self.assertFalse(Path(result["path"]).exists())
        self.assertTrue(Path(second["path"]).exists())

    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_id_field_collision_and_null_types(self):
        f=self.file(point_text(fields=["_vct_id,Char,20"],row="17|0017"))
        result=vct_import.convert({"path":str(f)})
        self.assertEqual(result["layers"][0]["idField"],"__vct_id")
        with closing(sqlite3.connect(result["path"])) as db:
            self.assertEqual(db.execute('SELECT __vct_id,_vct_id FROM vct_1').fetchone(),(17,"0017"))

    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_cancel_during_conversion_removes_only_owned_output(self):
        f=self.file();flag=threading.Event()
        def progress(percent,message):
            if percent>=95:flag.set()
        # A late cancellation after output verification must still prevent publication.
        with self.assertRaises(vct_format.Cancelled):
            vct_import.convert({"path":str(f)},flag,progress)
        self.assertFalse(list((self.home/"imports").rglob("*.gpkg")))


    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_task_owner_delivery_and_unpublished_cleanup(self):
        import time as clock
        import task_runtime
        with patch.object(task_runtime,"_HISTORY_DIR",self.home/"task-history"):
            manager=task_runtime.TaskManager()
            self.addCleanup(manager.executor.shutdown,wait=True)
            task=manager.start("owner-A","vct_import",[],lambda x:None,params={"path":str(self.file())})
            deadline=clock.monotonic()+20
            while clock.monotonic()<deadline:
                job=manager.public(task["id"],"owner-A")
                if job["status"] not in ("queued","running"):break
                clock.sleep(.02)
            self.assertEqual(job["status"],"completed",job.get("error"))
            self.assertIsNone(manager.public(task["id"],"owner-B"))
            self.assertIsNone(manager.vct_delivery(task["id"],"owner-B",False))
            path=Path(job["result"]["path"])
            self.assertTrue(path.is_file())
            self.assertEqual(manager.vct_delivery(task["id"],"owner-A",False),{"discarded":True})
            self.assertFalse(path.exists())
            self.assertEqual(manager.public(task["id"],"owner-A")["status"],"cancelled")

    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_committed_task_output_survives_clear_or_discard(self):
        import time as clock
        import task_runtime
        with patch.object(task_runtime,"_HISTORY_DIR",self.home/"task-history"):
            manager=task_runtime.TaskManager()
            self.addCleanup(manager.executor.shutdown,wait=True)
            task=manager.start("owner-A","vct_import",[],lambda x:None,params={"path":str(self.file())})
            deadline=clock.monotonic()+20
            while clock.monotonic()<deadline:
                job=manager.public(task["id"],"owner-A")
                if job["status"] not in ("queued","running"):break
                clock.sleep(.02)
            self.assertEqual(job["status"],"completed",job.get("error"))
            path=Path(job["result"]["path"])
            self.assertEqual(manager.vct_delivery(task["id"],"owner-A",True),{"committed":True})
            self.assertEqual(manager.vct_delivery(task["id"],"owner-A",False),{"discarded":False,"retained":True})
            manager.clear("owner-A")
            self.assertTrue(path.is_file())



    @unittest.skipUnless(gdal_bridge.available(),"project-owned GDAL unavailable")
    def test_imported_geometry_reaches_real_native_query_and_tile(self):
        import math
        import gis_core_client
        self.addCleanup(gis_core_client.shutdown)
        if not gis_core_client.health().get("available"):
            self.skipTest("native GIS Core unavailable")
        result=vct_import.convert({"path":str(self.file())})
        item=next(x for x in gis_core_client.call("layers",path=result["path"])["layers"] if x["name"]=="vct_1")
        self.assertEqual(item["kind"],"point")
        feature=gis_core_client.call("feature",path=result["path"],layer="vct_1",fid=17)
        self.assertEqual(feature["geometry"]["coordinates"],[[118,32]])
        self.assertEqual(feature["properties"]["编号"],"9007199254740993")
        owner="vct-native-test"
        try:
            registration=gis_core_client.register(owner,result["path"],"vct_1")
            z=14;scale=2**z
            x=int((118+180)/360*scale)
            y=int((1-math.asinh(math.tan(math.radians(32)))/math.pi)/2*scale)
            blob,skipped=gis_core_client.tile(owner,registration["id"],z,x,y)
            self.assertGreater(len(blob),20)
            self.assertEqual(skipped,0)
            vct_import.discard(result)
            self.assertFalse(Path(result["path"]).exists(),"unpublished native-opened output is deletable")
        finally:
            gis_core_client.remove_owner(owner)


if __name__=="__main__":unittest.main()
