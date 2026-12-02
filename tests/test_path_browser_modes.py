"""Regression: project files must be visible only in project browsing, not GIS import."""
from pathlib import Path
from unittest.mock import patch
import importlib.util,os,sys,tempfile,unittest

ROOT=Path(os.environ.get("ZEROGIS_TEST_ROOT") or Path(__file__).resolve().parents[1])
sys.path.insert(0,str(ROOT/"server"))
import local_files as live
OVERRIDE=os.environ.get("ZEROGIS_TEST_FS_SOURCE")
if OVERRIDE:
 spec=importlib.util.spec_from_file_location("local_files_stage",OVERRIDE)
 fs=importlib.util.module_from_spec(spec)
 spec.loader.exec_module(fs)
else:fs=live

class TestPathBrowserModes(unittest.TestCase):
 def setUp(self):
  target=os.environ.get("ZERO_OUTPUT_DIR")
  self.temp=tempfile.TemporaryDirectory(prefix="zg-paths-",dir=target if target and Path(target).is_dir() else None)
  self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name)/"workspace"
  self.root.mkdir()
  self.patch=patch.object(fs,"WORKSPACE",self.root)
  self.patch.start()
  self.addCleanup(self.patch.stop)

 def names(self,mode,path=None):
  return {x["name"]:x for x in fs.browse(path or str(self.root),mode=mode)["items"]}

 def test_projects_only_in_project_mode(self):
  nested=self.root/"新建GIS项目2";nested.mkdir()
  f=nested/"新建GIS项目2.zgis";f.write_bytes(b"encrypted-project")
  (nested/"历史工程.zgproj.json").write_text('{"schema":"legacy"}',encoding="utf8")
  (nested/"宗地图形.shp").write_bytes(b"shp")
  result=fs.browse(str(nested),mode="project")
  self.assertEqual(set(x["name"] for x in result["items"]),{"新建GIS项目2.zgis","历史工程.zgproj.json"})
  self.assertTrue(all(x["type"]=="project" for x in result["items"]))
  self.assertNotIn("新建GIS项目2.zgis",self.names("data",nested))
  self.assertIn("宗地图形.shp",self.names("data",nested))
  self.assertNotIn("历史工程.zgproj.json",self.names("data",nested))

 def test_directory_mode_never_confuses_gdb_as_folder(self):
  (self.root/"其他目录").mkdir()
  (self.root/"data.gdb").mkdir()
  (self.root/"test.zgis").write_bytes(b"test")
  folder=self.names("folder")
  self.assertIn("其他目录",folder)
  self.assertNotIn("data.gdb",folder)
  self.assertNotIn("test.zgis",folder)
  data=self.names("data")
  self.assertIn("data.gdb",data)
  self.assertTrue(data["data.gdb"]["dataset"])
  project=self.names("project")
  self.assertNotIn("data.gdb",project)
  self.assertIn("其他目录",project)
  self.assertTrue(fs.browse(str(self.root),mode="folder")["createAllowed"])

 def test_filter_first_before_350_results(self):
  for i in range(420):(self.root/f"a-irrelevant-{i:03}.txt").write_bytes(b".")
  (self.root/"zzzz-final.zgis").write_bytes(b"container")
  result=fs.browse(str(self.root),mode="project")
  self.assertFalse(result["truncated"])
  self.assertEqual([v["name"] for v in result["items"]],["zzzz-final.zgis"])

 def test_all_mode_explicit_and_unknown_rejected(self):
  (self.root/"a.geojson").write_bytes(b"{}")
  (self.root/"b.zgis").write_bytes(b"container")
  self.assertEqual(set(self.names("all")),{"a.geojson","b.zgis"})
  with self.assertRaises(ValueError):fs.browse(str(self.root),mode="unexpected")

if __name__=="__main__":unittest.main(verbosity=2)
