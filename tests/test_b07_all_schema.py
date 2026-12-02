"""B07-all server persistence: renderer modes, labeling, reject injection, atomic rollback."""
import copy,hashlib,json,pathlib,sys,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"tests"))
sys.path.insert(0,str(ROOT/"target/server" if (ROOT/"target/server").is_dir() else ROOT/"server"))
from test_b07_project_style import fixture
import project_store
MODELS={
 "graduatedColor":{"mode":"graduatedColor","field":"面积","method":"quantile",
  "cuts":[25,50,100],"colors":["#112233","#224466","#448899","#aabbcc"],"fallback":"#999999"},
 "graduatedSymbol":{"mode":"graduatedSymbol","field":"面积","method":"equal",
  "cuts":[50,100],"sizes":[2,5,8],"fallback":"#999999"},
 "proportionalSymbol":{"mode":"proportionalSymbol","field":"面积","min":0,"max":1000,
  "minSize":2,"maxSize":20,"fallback":"#999999"},
 "rules":{"mode":"rules","field":"面积","numeric":True,
  "rules":[{"op":">=", "value":500,"color":"#221188"},
           {"op":"<","value":500,"color":"#00aa88"}],"fallback":"#cccccc"},
}
LABEL={"enabled":True,"field":"权利人","color":"#313f44","halo":"#ffffff",
 "size":14,"haloWidth":1.5,"minZoom":9,"maxZoom":19,"placement":"auto",
 "font":"sans","priority":5,"prefix":"权属：","suffix":"","classes":[
   {"value":"甲","color":"#11aacc"}]}
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
class AllStyleSchema(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="b07all-")
  self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name)
  self.workspace=self.root/"work";self.workspace.mkdir()
  self.source=self.root/"source.geojson"
  self.source.write_text('{"type":"FeatureCollection","features":[]}',encoding="utf8")
  self.doc=fixture(self.source)
  self.path=self.workspace/"test_project.zgproj.json"
 def new(self,mode,label=True,fmt="geojson",kind="point"):
  doc=copy.deepcopy(self.doc)
  layer=doc["documents"][0]["layers"][0]
  layer["kind"]=kind
  layer["source"]["format"]=fmt
  if fmt=="gdb":
   p=self.root/"source.gdb";p.mkdir(exist_ok=True)
   (p/"a00000001.gdbtable").write_bytes(b"B07-all-no-write")
   layer["source"]["path"]=str(p)
   layer["source"]["layer"]="Parcels"
  if mode:layer["style"]["advanced"]=copy.deepcopy(MODELS[mode])
  if label:layer["style"]["labeling"]=copy.deepcopy(LABEL)
  return doc
 def save(self,doc):return project_store.save_project(self.path,doc,workspace_root=self.workspace)
 def test_each_renderer_geojson_with_chinese_label_and_saved_project(self):
  for name in MODELS:
   with self.subTest(name=name):
    kind="point"
    doc=self.new(name,kind=kind)
    self.save(doc)
    got=project_store.load_project(self.path,workspace_root=self.workspace)
    layer=got["documents"][0]["layers"][0]
    self.assertEqual(layer["style"]["advanced"],MODELS[name])
    self.assertEqual(layer["style"]["labeling"],LABEL)
 def test_native_gdb_all_modes_read_only(self):
  for name in MODELS:
   with self.subTest(name=name):
    doc=self.new(name,fmt="gdb")
    source=pathlib.Path(doc["documents"][0]["layers"][0]["source"]["path"])/"a00000001.gdbtable"
    before=sha(source)
    self.save(doc)
    got=project_store.load_project(self.path,workspace_root=self.workspace)
    self.assertEqual(got["documents"][0]["layers"][0]["style"]["advanced"],MODELS[name])
    self.assertEqual(sha(source),before)
 def test_invalid_styles_never_overwrite_valid_save(self):
  self.save(self.new("graduatedColor"))
  old=sha(self.path)
  bad=[
   ("graduatedColor",{"cuts":[10,10]}),
   ("graduatedColor",{"colors":["#ff0000"]}),
   ("graduatedColor",{"field":"x\n"}),
   ("graduatedColor",{"method":"exec"}),
   ("graduatedColor",{"script":"alert(1)"}),
   ("graduatedSymbol",{"sizes":[3,4,999]}),
   ("proportionalSymbol",{"min":100,"max":10}),
   ("rules",{"rules":[{"op":"__proto__","value":2,"color":"#111111"}]}),
  ]
  for name,attrs in bad:
   doc=self.new(name);doc["documents"][0]["layers"][0]["style"]["advanced"].update(attrs)
   with self.subTest(name=name,attrs=attrs),self.assertRaises((ValueError,TypeError)):
    self.save(doc)
   self.assertEqual(sha(self.path),old)
 def test_invalid_label_and_kind(self):
  self.save(self.new(None))
  before=sha(self.path)
  for attrs in [{"field":""},{"size":100},{"prefix":"X\n"},{"font":"https://evil"},
                {"classes":[{"value":"A","color":"#abcxyz"}]},
                {"minZoom":20,"maxZoom":10},{"badFunction":"eval"}]:
   doc=self.new(None)
   doc["documents"][0]["layers"][0]["style"]["labeling"].update(attrs)
   with self.subTest(attrs=attrs),self.assertRaises((ValueError,TypeError)):
    self.save(doc)
   self.assertEqual(sha(self.path),before)
  doc=self.new("graduatedColor",kind="table")
  with self.assertRaises((ValueError,TypeError)):self.save(doc)
 def test_old_project_schema_v1_still_loads(self):
  doc=self.new(None,label=False)
  self.save(doc)
  self.assertEqual(project_store.load_project(self.path,workspace_root=self.workspace),doc)
if __name__=="__main__":unittest.main(verbosity=2)
