"""B07 multi-field native style contract, owner/cache, persistence, and rejection."""
from pathlib import Path
import sys,unittest,copy,tempfile,base64
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"server"))
sys.path.insert(0,str(ROOT/"tests"))
import gis_core_client as core,project_store
from test_b07_project_style import fixture
LABEL={"enabled":True,"field":"宗地名称","fields":["宗地名称","宗地代码"],"expression":'concat("宗地名称", \'-\', "宗地代码")',
"color":"#123456","halo":"#ffffff","size":12,"haloWidth":1,"minZoom":9,"maxZoom":20,"placement":"auto","font":"sans","priority":5,"prefix":"","suffix":"","classes":[]}
class MultiLabel(unittest.TestCase):
 def setUp(self):
  with core.REGISTRY_LOCK:
   core.SOURCES.clear();core.STYLE_TOKENS.clear()
   core.SOURCES[("alice","base")]=("C:/data/sample.gdb","CBJYQZD")
   core.SOURCES[("bob","other")]=("C:/data/sample.gdb","CBJYQZD")
  with core.CACHE_LOCK:
   core.TILE_CACHE.clear();core.TILE_INFLIGHT.clear();core.CACHE_BYTES=0
  self.tiles=[]
 def fake(self,command,**kw):
  if command=="style_fields":
   return {"fields":[{"name":x,"type":"string"} for x in ("宗地名称","宗地代码","坐落")]}
  if command=="tile":
   self.tiles.append(kw.copy())
   return {"contentBase64":base64.b64encode(b'\x1a\x01x').decode(),"skipped":0}
  raise AssertionError(command)
 def test_native_two_three_field_token_isolation_and_cache(self):
  with patch.object(core,"call",side_effect=self.fake):
   token=core.style_register("alice","base","",[],mode="none",
     label_field="宗地名称",label_fields=["宗地名称","宗地代码"])
   self.assertEqual(token["labelFields"],["宗地名称","宗地代码"])
   self.assertNotEqual(token["id"],"base")
   self.assertEqual(core.STYLE_TOKENS[("alice",token["id"])]["label_fields"],tuple(token["labelFields"]))
   with self.assertRaises(ValueError):core.tile("bob",token["id"],15,27143,13418)
   core.tile("alice",token["id"],15,27143,13418)
   core.tile("alice",token["id"],15,27143,13418)
   self.assertEqual(len(self.tiles),1)
   self.assertEqual(self.tiles[0]["label_fields"],["宗地名称","宗地代码"])
   self.assertEqual(self.tiles[0]["label_field"],"宗地名称")
   token3=core.style_register("alice","base","",[],mode="none",
     label_field="宗地名称",label_fields=["宗地名称","宗地代码","坐落"])
   core.tile("alice",token3["id"],15,27143,13418)
   self.assertEqual(self.tiles[1]["label_fields"],["宗地名称","宗地代码","坐落"])
   old=core.style_register("alice","base","",[],mode="none",label_field="宗地名称")
   self.assertNotIn("labelFields",old)
   core.tile("alice",old["id"],15,27143,13418)
   self.assertNotIn("label_fields",self.tiles[2])
 def test_bad_fields_rejected_before_create(self):
  for wrong in ([1,"宗地代码"],["宗地名称","宗地名称"],["宗地名称","不存在"],
    ["宗地名称","宗地代码","坐落","X"],["宗地代码","宗地名称"],
    ["宗地名称","X\n"],["宗地名称","X"*129],["宗地名称","名字"*65],
    "宗地名称",[]):
   with self.subTest(wrong=wrong),patch.object(core,"call",side_effect=self.fake):
    with self.assertRaises((ValueError,TypeError)):
     core.style_register("alice","base","",[],mode="none",label_field="宗地名称",label_fields=wrong)
 def test_persistence_multifield_and_legacy(self):
  with tempfile.TemporaryDirectory() as td:
   folder=Path(td);workspace=folder/"workspace";workspace.mkdir()
   data=folder/"features.geojson";data.write_text('{"type":"FeatureCollection","features":[]}',encoding="utf8")
   doc=fixture(data);doc["documents"][0]["layers"][0]["style"]["labeling"]=copy.deepcopy(LABEL)
   path=workspace/"multi.zgproj.json"
   project_store.save_project(path,doc,workspace_root=workspace)
   reopened=project_store.load_project(path,workspace_root=workspace)
   self.assertEqual(reopened,doc)
   original=path.read_bytes()
   for update in (
     {"fields":["宗地代码","宗地名称"]},
     {"fields":["宗地名称","宗地名称"]},
     {"fields":["宗地名称","宗地代码"],"expression":'concat("宗地名称","未配置")'},
     {"fields":["宗地名称","宗地代码"],"expression":'concat("宗地名称","宗地代码") + 1'},
     {"fields":["宗地名称","宗地代码"],"expression":'upper("宗地名称")'},
     {"fields":["宗地名称","宗地代码"],"expression":''},
     {"fields":["宗地名称","宗地代码","坐落","X"]},
   ):
    bad=copy.deepcopy(doc);bad["documents"][0]["layers"][0]["style"]["labeling"].update(update)
    with self.assertRaises((ValueError,TypeError),msg=str(update)):
     project_store.save_project(path,bad,workspace_root=workspace)
    self.assertEqual(path.read_bytes(),original)
   doc["documents"][0]["layers"][0]["style"]["labeling"].pop("fields")
   doc["documents"][0]["layers"][0]["style"]["labeling"]["expression"]='upper("宗地名称")'
   project_store.validate_project(doc)
if __name__=="__main__":unittest.main(verbosity=2)
