from pathlib import Path
import unittest,sys,copy,uuid
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"server"))
import project_store
def doc():
 return {
 "schema":"zerogis.project","schema_version":1,"project_id":str(uuid.uuid4()),"name":"P2-Label",
 "saved_at":"2026-11-09T08:00:00Z","generation":9,
 "active_document_id":"map-1","path_policy":{"file_reference_mode":"absolute"},
 "crs":{"display":"EPSG:4326","authority":"EPSG","code":4326,"geographic":True},
 "documents":[{"id":"map-1","name":"地图","order":0,"view":{"center":[33.91,118.39],"zoom":15},
 "layers":[{"id":"a","name":"CBJYQZD","kind":"polygon","visible":True,"order":0,
 "source":{"scheme":"file","path":r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb",
 "layer":"CBJYQZD","format":"gdb","read_only":True},
 "style":{"color":"#112233","opacity":0.8,"radius":5.5,"weight":1.5,
 "labeling":{"enabled":True,"field":"ZDDM","color":"#112233","halo":"#ffffff","size":13,
 "haloWidth":1,"minZoom":9,"maxZoom":20,"placement":"auto","font":"sans","priority":4,
 "prefix":"","suffix":"","classes":[],"rotation":45,"offsetX":20,"offsetY":-10,
 "expression":'concat(\'前-\',"ZDDM",\'-后\')'}},
 "source_crs":{"authority":"EPSG","code":4528,"wkt_name":"CGCS2000"}}]}]}
class TestP2(unittest.TestCase):
 def test_valid_new_and_legacy(self):
  p=doc();project_store.validate_project(p)
  import tempfile
  with tempfile.TemporaryDirectory() as d:
   path=Path(d)/"p2.zgproj.json";project_store.save_project(path,p,d)
   self.assertEqual(project_store.load_project(path,d),p)
  l=p["documents"][0]["layers"][0]["style"]["labeling"]
  for k in ("rotation","offsetX","offsetY","expression"):l.pop(k)
  project_store.validate_project(p)
 def test_invalid_rejected(self):
  for field,value in (("rotation",181),("offsetX",65),("offsetY",-100),("expression",'upper("WRONG")'),
   ("expression",'upper("ZDDM");DROP TABLE'),
   ("expression",'substr("ZDDM",0,2)'),("expression",'replace("ZDDM",\'\',\'x\')'),
   ("expression",'concat(\'abcdefghijklmnopqrstuvwxyzabcdefg\',"ZDDM",\'\')'),
   ("expression",'coalesce("ZDDM",\'x\')||true')):
   p=doc();p["documents"][0]["layers"][0]["style"]["labeling"][field]=value
   with self.assertRaises(ValueError,msg=str((field,value))):
    project_store.validate_project(p)
 def test_expr_parity(self):
  label=doc()["documents"][0]["layers"][0]["style"]["labeling"]
  for expr in ['"ZDDM"','upper("ZDDM")','lower("ZDDM")','trim("ZDDM")',
   'substr("ZDDM",1,8)','concat(\'前-\',"ZDDM",\'-后\')',
   'coalesce("ZDDM",\'空\')','replace("ZDDM",\'A\',\'B\')']:
   label["expression"]=expr
   project_store.validate_project(doc_with_label(label))
def doc_with_label(label):
 p=doc();p["documents"][0]["layers"][0]["style"]["labeling"]=label;return p
if __name__=="__main__":unittest.main(verbosity=2)
