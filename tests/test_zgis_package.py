"""Compatibility tests for ZGIS v2 authenticated ZIP payload and v1 JSON imports."""
from pathlib import Path
from unittest.mock import patch
import hashlib,io,os,sys,tempfile,unittest,zipfile
R=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(R/"server"))
import project_crypto,project_package,project_store,project_runtime

PASS="Sample-Transfer-Password-2026"
class TestZgisPackage(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(prefix="zgpackage-",dir=os.environ.get("ZERO_OUTPUT_DIR") or None)
  self.addCleanup(self.t.cleanup)
  self.workspace=Path(self.t.name);self.workspace.mkdir(exist_ok=True)
  self.patch=patch.object(project_runtime.filesystem,"WORKSPACE",self.workspace)
  self.patch.start();self.addCleanup(self.patch.stop)
  self.rt=project_runtime.ProjectRuntime()

 def make_doc(self):
  doc=project_runtime._blank("工程数据核查")
  doc["documents"][0]["layers"].append({
   "id":"layer-1","name":"林权宗地","kind":"polygon","visible":True,"order":0,
   "source":{"scheme":"file","path":r"C:\GISData\land.gdb","layer":"LQ_ZD","format":"gdb","read_only":True},
   "style":{"color":"#167ec1","opacity":0.7,"radius":6.0,"weight":1.0},
   "source_crs":None
  })
  return doc

 def test_v2_entries_manifest_and_details(self):
  doc=self.make_doc()
  target=self.workspace/"test.zgis"
  project_store.save_project(target,doc,self.workspace,secret=project_crypto.new_secret(PASS))
  raw=target.read_bytes()
  self.assertTrue(raw.startswith(project_crypto.MAGIC))
  self.assertNotIn(b"manifest.json",raw)
  self.assertNotIn(b"GISData",raw)
  decrypted, _=project_crypto.unseal(raw,PASS)
  with zipfile.ZipFile(io.BytesIO(decrypted)) as archive:
   self.assertEqual(set(archive.namelist()),project_package.ENTRIES)
   self.assertNotIn("project.qgz",archive.namelist())
  restored=project_store.load_project(target,self.workspace,password=PASS)
  self.assertEqual(restored,doc)
  report=project_store.inspect_project(target,self.workspace,password=PASS)
  self.assertEqual(report["layer_count"],1)
  self.assertEqual(report["resources"][0]["path"],r"C:\GISData\land.gdb")
  self.assertFalse(report["resources"][0]["bundled"])
  self.assertFalse(report["native_qgis_project"])
  self.assertEqual(len(report["entries"]),3)
  self.assertTrue(all(x["verified"] for x in report["entries"]))

 def test_existing_v1_zgis_supported_and_upgraded_on_save(self):
  doc=self.make_doc()
  secret=project_crypto.new_secret(PASS)
  old_payload=project_store._dump(doc)
  file=self.workspace/"old.zgis"
  file.write_bytes(project_crypto.seal(old_payload,secret))
  before=project_store.inspect_project(file,self.workspace,password=PASS)
  self.assertEqual(before["version"],1)
  self.assertEqual(project_store.load_project(file,self.workspace,password=PASS),doc)
  code,open_result=self.rt.open_project("owner",{"path":str(file),"password":PASS})
  self.assertEqual(code,200)
  code,_=self.rt.save("owner",{"project":open_result["project"]})
  self.assertEqual(code,200)
  self.assertEqual(project_store.inspect_project(file,self.workspace,password=PASS)["version"],2)

 def test_wrong_password_never_changes_current_project(self):
  target=self.workspace/"one.zgis"
  project_store.save_project(target,self.make_doc(),self.workspace,secret=project_crypto.new_secret(PASS))
  owner="owner"
  self.rt.create(owner,{"name":"在用项目"})
  before=self.rt._require(owner).project["project_id"]
  with self.assertRaises(project_runtime.ProjectError) as error:
   self.rt.open_project(owner,{"path":str(target),"password":"Wrong-Pass-123456","decision":"discard"})
  self.assertEqual(error.exception.code,"PROJECT_DECRYPT_FAILED")
  self.assertEqual(self.rt._require(owner).project["project_id"],before)

 def test_inspect_before_open_does_not_replace_active(self):
  target=self.workspace/"one.zgis"
  project_store.save_project(target,self.make_doc(),self.workspace,secret=project_crypto.new_secret(PASS))
  self.rt.create("owner",{"name":"当前内存项目"})
  code,info=self.rt.dispatch("owner","/api/project/inspect",{"path":str(target),"password":PASS})
  self.assertEqual(code,200)
  self.assertEqual(info["layer_count"],1)
  self.assertFalse(info["current_open"])
  self.assertEqual(self.rt._require("owner").project["name"],"当前内存项目")

 def test_tampered_zip_manifest_rejected_even_with_correct_encryption(self):
  project=self.make_doc()
  buf=project_package.build(project)
  with zipfile.ZipFile(io.BytesIO(buf)) as z:
   items={name:z.read(name) for name in z.namelist()}
  items["resources.json"]=items["resources.json"].replace(b"external_reference_only",b"external_referencX_only")
  stream=io.BytesIO()
  with zipfile.ZipFile(stream,"w",zipfile.ZIP_DEFLATED) as z:
   for name,contents in items.items():z.writestr(name,contents)
  bad=self.workspace/"bad.zgis"
  bad.write_bytes(project_crypto.seal(stream.getvalue(),project_crypto.new_secret(PASS)))
  with self.assertRaises(project_package.PackageError):
   project_store.load_project(bad,self.workspace,password=PASS)

if __name__=="__main__":unittest.main(verbosity=2)
