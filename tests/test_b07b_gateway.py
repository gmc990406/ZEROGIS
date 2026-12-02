"""B07b owner-scoped style token and tile-cache isolation tests."""
import base64,pathlib,sys,unittest
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"target/server" if (ROOT/"target/server").is_dir() else ROOT/"server"))
import gis_core_client as core

class StyleSession(unittest.TestCase):
 def setUp(self):
  with core.REGISTRY_LOCK:
   core.SOURCES.clear()
   core.STYLE_TOKENS.clear()
   core.SOURCES[("alice","base")]=("C:/data/sample.gdb","Parcels")
   core.SOURCES[("bob","other")]=("C:/data/sample.gdb","Parcels")
  with core.CACHE_LOCK:
   core.TILE_CACHE.clear()
   core.TILE_INFLIGHT.clear()
   core.CACHE_BYTES=0
 def call(self,command,**kw):
  if command=="style_profile":
   if kw["field"]!="用途":raise core.CoreError("STYLE_FIELD_NOT_FOUND")
   return {"ok":True,"field":"用途","values":["耕地","住宅"],"sampleOnly":True,"examined":2048,"partial":True}
  if command=="style_fields":
   return {"ok":True,"fields":[{"name":"用途","type":"string"}]}
  if command=="tile":
   self.calls.append((command,kw.copy()))
   return {"ok":True,"contentBase64":base64.b64encode(bytes([0x1a,1,0x78])).decode(),
           "skipped":0}
  raise AssertionError(command)
 def test_owner_field_authorization_and_cache_revision(self):
  self.calls=[]
  with patch.object(core,"call",side_effect=self.call):
   fields=core.style_fields("alice","base")
   self.assertEqual(fields["fields"][0]["name"],"用途")
   profile=core.style_profile("alice","base","用途")
   self.assertEqual(profile["examined"],2048)
   with self.assertRaises(ValueError):core.style_fields("bob","base")
   token=core.style_register("alice","base","用途",["耕地","住宅"])
   self.assertNotEqual(token["id"],"base")
   self.assertNotIn("C:/data",str(token))
   self.assertEqual(core.STYLE_TOKENS[("alice",token["id"])]["field"],"用途")
   with self.assertRaises(ValueError):core.tile("bob",token["id"],12,3000,1600)
   original=core.tile("alice","base",12,3000,1600)
   styled=core.tile("alice",token["id"],12,3000,1600)
   self.assertEqual(original,styled)
   self.assertEqual(len(self.calls),2)
   self.assertNotIn("style_field",self.calls[0][1])
   self.assertEqual(self.calls[1][1]["style_field"],"用途")
   self.assertEqual(self.calls[1][1]["style_values"],["耕地","住宅"])
   core.tile("alice",token["id"],12,3000,1600)
   self.assertEqual(len(self.calls),2,"same styled tile must use same cache entry")
   raw=core.style_register("alice",token["id"],"",[])
   self.assertNotIn(("alice",raw["id"]),core.STYLE_TOKENS)
   core.tile("alice",raw["id"],12,3000,1600)
   self.assertEqual(len(self.calls),2,"plain tile token reuses same plain cache safely")
   core.remove_owner("alice")
   self.assertFalse([k for k in core.SOURCES if k[0]=="alice"])
   self.assertFalse([k for k in core.STYLE_TOKENS if k[0]=="alice"])
 def test_malicious_field_or_values_rejected_before_native_call(self):
  for values in ([],["x"]*13,["a","a"],["x\n"],[3],["a"*129]):
   with self.assertRaises(ValueError,msg=repr(values)):
    core.style_register("alice","base","用途",values)
  for field in ("", "用途\n", "x"*129, " 用途"):
   with self.assertRaises(ValueError,msg=repr(field)):
    core.style_register("alice","base",field,["耕地"])
  with self.assertRaises(ValueError):
   core.style_profile("bob","base","用途")
  with self.assertRaises(ValueError):
   core.style_register("bob","base","用途",["耕地"])
 def test_style_token_bound_24_and_no_unrelated_tenant_eviction(self):
  with patch.object(core,"call",side_effect=self.call):
   token="base"
   for i in range(30):
    result=core.style_register("alice",token,"用途",["耕地"])
    token=result["id"]
   self.assertLessEqual(len([k for k in core.SOURCES if k[0]=="alice"]),24)
   self.assertIn(("bob","other"),core.SOURCES)
   self.assertEqual(len([k for k in core.STYLE_TOKENS if k[0]=="alice"]),len([k for k in core.SOURCES if k[0]=="alice"])-1 if ("alice","base") in core.SOURCES else len([k for k in core.SOURCES if k[0]=="alice"]))
if __name__=="__main__":unittest.main(verbosity=2)
