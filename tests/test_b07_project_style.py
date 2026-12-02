"""B07: categorical symbol schema is backward compatible and never touches source data."""
import copy, hashlib, pathlib, tempfile, unittest, sys
ROOT=pathlib.Path(__file__).resolve().parents[1]
import os
sys.path.insert(0,str(ROOT/"target"/"server" if (ROOT/"target"/"server").exists() else ROOT/"server"))
import project_store
def fixture(source_path):
 layer={
  "id":"layer-1","name":"层","kind":"polygon","visible":True,"order":0,
  "source":{"scheme":"file","path":str(source_path),"layer":"","format":"geojson","read_only":True},
  "style":{"color":"#087ac5","opacity":1,"radius":6,"weight":1.4},
  "source_crs":{"authority":"EPSG","code":4326,"wkt_name":"WGS 84"},
 }
 return {
  "schema":"zerogis.project","schema_version":1,
  "project_id":"2b2d8f58-8dc5-4094-9285-26ae8891bc21",
  "name":"测试","saved_at":"2026-11-09T09:00:00Z","generation":3,
  "active_document_id":"map-1","path_policy":{"file_reference_mode":"absolute"},
  "crs":{"display":"EPSG:4326","authority":"EPSG","code":4326,"geographic":True},
  "documents":[{"id":"map-1","name":"图一","order":0,
    "view":{"center":[32,118],"zoom":12},"layers":[layer]}],
 }
STYLE={"field":"土地用途","items":[
    {"value":"住宅","color":"#cc3344"},{"value":"工业","color":"#55dd99"},
    {"value":"","color":"#666666"}
],"fallback":"#8899aa"}
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
class B07ProjectStyle(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="b07-",
    dir=pathlib.Path(os.environ["GW_B07_TEST_DIR"]) if "GW_B07_TEST_DIR" in os.environ else
    (ROOT/"output" if (ROOT/"output").is_dir() else None))
  self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name)
  self.workspace=self.root/"workspace"
  self.workspace.mkdir()
  self.data=self.root/"原始只读数据.geojson"
  self.data.write_text('{"type":"FeatureCollection","features":[]}',encoding="utf8")
  self.project=fixture(self.data)
  self.layer=self.project["documents"][0]["layers"][0]
  self.path=self.workspace/"样式工程.zgproj.json"
 def save(self,project=None):
  return project_store.save_project(self.path,project or self.project,workspace_root=self.workspace)
 def test_old_v1_projects_remain_valid(self):
  project_store.validate_project(self.project)
  self.save()
  self.assertEqual(project_store.load_project(self.path,workspace_root=self.workspace),self.project)
  self.assertNotIn("categorized",self.layer["style"])
 def test_new_category_roundtrip_and_original_data_readonly(self):
  before=sha(self.data)
  self.layer["style"]["categorized"]=copy.deepcopy(STYLE)
  self.save()
  loaded=project_store.load_project(self.path,workspace_root=self.workspace)
  self.assertEqual(loaded["documents"][0]["layers"][0]["style"]["categorized"],STYLE)
  self.assertEqual(sha(self.data),before)
  self.assertTrue(all(not x.name.endswith(".tmp") for x in self.workspace.iterdir()))
 def test_field_presentation_roundtrip_and_validation(self):
  self.project["schema_version"]=6
  self.project["documents"][0].update(bookmarks=[],markers=[],graphics=[],tool_results=[])
  settings={"order":["面积","名称"],"fields":[{"name":"面积","decimals":2},{"name":"名称","alias":"项目名称","hidden":True,"readonly":True}]}
  self.layer["field_presentation"]=settings
  before=sha(self.data)
  self.save()
  self.assertEqual(project_store.load_project(self.path,workspace_root=self.workspace)["documents"][0]["layers"][0]["field_presentation"],settings)
  self.assertEqual(sha(self.data),before)
  settings["fields"][0]["decimals"]=True
  with self.assertRaises(project_store.ProjectStoreError):
   self.save()
 def test_invalid_styles_never_clobber_saved_project(self):
  self.save()
  before=sha(self.path)
  for bad in (
   {"field":"土地用途","items":[],"fallback":"#8899aa"},
   {"field":"土地用途","items":[{"value":"x","color":"#112233"}]*13,"fallback":"#8899aa"},
   {"field":"土地用途","items":[{"value":"x","color":"#112233"},{"value":"x","color":"#111111"}],"fallback":"#8899aa"},
   {"field":"土地用途","items":[{"value":"x","color":"red"}],"fallback":"#8899aa"},
   {"field":"bad\nfield","items":[{"value":"x","color":"#112233"}],"fallback":"#8899aa"},
   {"field":"土地用途","items":[{"value":"x","color":"#112233"}],"fallback":"#8899aa","private":1},
  ):
   p=copy.deepcopy(self.project)
   p["documents"][0]["layers"][0]["style"]["categorized"]=bad
   with self.assertRaises((ValueError,TypeError),msg=str(bad)):self.save(p)
   self.assertEqual(sha(self.path),before)
 def test_native_gdb_category_roundtrip_read_only(self):
  gdb=self.root/"source.gdb"
  gdb.mkdir()
  sentinel=gdb/"a00000001.gdbtable"
  sentinel.write_bytes(b"read-only-b07b-gdb")
  old=sha(sentinel)
  p=copy.deepcopy(self.project)
  layer=p["documents"][0]["layers"][0]
  layer["source"].update({"path":str(gdb),"format":"gdb","layer":"Parcels"})
  layer["style"]["categorized"]=STYLE
  self.save(p)
  self.assertEqual(project_store.load_project(self.path,workspace_root=self.workspace)
                   ["documents"][0]["layers"][0]["style"]["categorized"],STYLE)
  self.assertEqual(sha(sentinel),old)
  p["documents"][0]["layers"][0]["kind"]="raster"
  with self.assertRaisesRegex(ValueError,"PROJECT_STYLE_SOURCE_UNSUPPORTED"):self.save(p)
 def test_raster_preview_mode_roundtrips_and_is_raster_only(self):
  source=self.root/"dem.tif";source.write_bytes(b"generated test source")
  p=copy.deepcopy(self.project)
  layer=p["documents"][0]["layers"][0]
  layer.update({"kind":"raster"})
  layer["source"].update({"path":str(source),"format":"tif"})
  layer["style"]["raster_mode"]="dem"
  self.save(p)
  loaded=project_store.load_project(self.path,workspace_root=self.workspace)
  self.assertEqual("dem",loaded["documents"][0]["layers"][0]["style"]["raster_mode"])
  bad=copy.deepcopy(p);bad["documents"][0]["layers"][0]["style"]["raster_mode"]="hillshade"
  with self.assertRaises(ValueError):self.save(bad)
  bad=copy.deepcopy(p);bad["documents"][0]["layers"][0]["kind"]="polygon"
  with self.assertRaises(ValueError):self.save(bad)
 def test_unknown_style_keys_rejected(self):
  p=copy.deepcopy(self.project);p["documents"][0]["layers"][0]["style"]["custom_js"]={"evil":"not allowed"}
  with self.assertRaises(ValueError):self.save(p)

if __name__=="__main__":
 unittest.main(verbosity=2)
