from __future__ import annotations
import unittest,copy,sys,uuid
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from project_store import validate_project
def test_project(kind="polygon",decor=None):
 layer={"id":"unit","name":"样本图层","kind":kind,"visible":True,"order":0,
 "source":{"scheme":"file","path":r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb","layer":"DBZD","format":"gdb","read_only":True},
 "style":{"color":"#336699","opacity":0.7,"radius":6,"weight":1.4},"source_crs":{"authority":"EPSG","code":4528,"wkt_name":"CGCS2000"}}
 if decor is not None: layer["style"]["decoration"]=decor
 return {"schema":"zerogis.project","schema_version":1,"project_id":str(uuid.uuid4()),"name":"B07符号",
 "saved_at":"2026-11-09T12:00:00Z","generation":1,"active_document_id":"map-1",
 "path_policy":{"file_reference_mode":"absolute"},"crs":{"display":"EPSG:4326","authority":"EPSG","code":4326,"geographic":True},
 "documents":[{"id":"map-1","name":"主图","order":0,"view":{"center":[33,118],"zoom":15},"layers":[layer]}]}
DECOR={"marker":"circle","strokeColor":"#ffffff","strokeWidth":1,"dash":"solid","pattern":"solid"}
class Tests(unittest.TestCase):
 def test_all_geometries(self):
  for kind in ("point","line","polygon"):
   c=copy.deepcopy(DECOR)
   if kind=="point":c["marker"]="square"
   if kind=="line":c["dash"]="dash"
   if kind=="polygon":c["pattern"]="crosshatch"
   validate_project(test_project(kind,c))
 def test_legacy(self): validate_project(test_project())
 def test_rejected(self):
  for kind,invalid in [("polygon",{"marker":"square"}),("line",{"pattern":"dots"}),
   ("point",{"dash":"dash"}),("point",{"strokeColor":"bad"}),
   ("point",{"strokeWidth":float("nan")}),("point",{"strokeWidth":10}),
   ("polygon",{"unexpected":"abc"})]:
   c=copy.deepcopy(DECOR);c.update(invalid)
   with self.assertRaises((TypeError,ValueError),msg=(kind,invalid)):
    validate_project(test_project(kind,c))
 def test_conflict(self):
  for kind,c in (("point",{"marker":"square"}),("polygon",{"pattern":"dots"})):
   z=test_project(kind,{**DECOR,**c})
   z["documents"][0]["layers"][0]["style"]["categorized"]={
    "field":"ZDDM","items":[{"value":"A","color":"#112233"}],"fallback":"#ffffff"}
   with self.assertRaises((TypeError,ValueError)):
    validate_project(z)
if __name__=="__main__":unittest.main(verbosity=2)