"""F1 File Backstage: isolated atomic dedicated project folder tests."""
from pathlib import Path
from unittest.mock import patch
import hashlib,importlib.util,os,sys,tempfile,unittest

ROOT=Path(os.environ.get("ZEROGIS_PROJECT_ROOT") or Path(__file__).resolve().parents[1])
sys.path.insert(0,str(ROOT/"server"))
import project_runtime as live_runtime
import project_store
OVERRIDE=os.environ.get("ZEROGIS_RUNTIME_TEST_SOURCE")
if OVERRIDE:
    spec=importlib.util.spec_from_file_location("project_runtime_isolated",OVERRIDE)
    runtime_module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runtime_module)
else:
    runtime_module=live_runtime

class TestFileBackstageFolder(unittest.TestCase):
    def setUp(self):
        base=os.environ.get("ZERO_OUTPUT_DIR") or os.environ.get("ZERO_DATA_ROOT")
        self.tmp=tempfile.TemporaryDirectory(prefix="zg-file-f1-",dir=base if base and Path(base).is_dir() else None)
        self.addCleanup(self.tmp.cleanup)
        self.workspace=Path(self.tmp.name)/"workspace"
        self.workspace.mkdir()
        self.outside=Path(self.tmp.name)/"outside";self.outside.mkdir()
        self.patch=patch.object(runtime_module.filesystem,"WORKSPACE",self.workspace)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.manager=runtime_module.ProjectRuntime()
        self.owner="f1-file-unit"

    def test_create_in_folder_reopen_without_changing_source(self):
        code,result=self.manager.dispatch(self.owner,"/api/project/create-in-folder",{"name":"林权示例","parent":str(self.workspace),"password":"Portable-Test-Passphrase-2026"})
        self.assertEqual(code,201)
        target=self.workspace/"林权示例"/"林权示例.zgis"
        self.assertTrue(target.is_file())
        self.assertFalse(result["is_new"])
        self.assertFalse(result["is_dirty"])
        self.assertEqual(result["file_path"],str(target))
        old=hashlib.sha256(target.read_bytes()).hexdigest()
        self.assertEqual(self.manager.close(self.owner,{"decision":"discard"})[0],200)
        reopened=self.manager.open_project(self.owner,{"path":str(target),"password":"Portable-Test-Passphrase-2026"})
        self.assertEqual(reopened[0],200)
        self.assertEqual(reopened[1]["project"]["project_id"],result["project"]["project_id"])
        self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(),old)

    def test_duplicate_and_invalid_paths_rejected_before_mutating_session(self):
        name="固定工程"
        self.manager.create_in_folder(self.owner,{"name":name,"parent":str(self.workspace),"password":"Portable-Test-Passphrase-2026"})
        current=self.manager._view(self.manager._require(self.owner))
        scenarios=[
            ("固定工程",str(self.workspace),"PROJECT_SAVE_EXISTS"),
            ("CON",str(self.workspace),"PROJECT_PATH_UNSAFE"),

            ("new.gdb",str(self.workspace),"PROJECT_PATH_UNSAFE"),
        ]
        for item,root,expected in scenarios:
            with self.subTest(name=item),self.assertRaises(runtime_module.ProjectError) as exc:
                self.manager.create_in_folder(self.owner,{"name":item,"parent":root,"password":"Portable-Test-Passphrase-2026"})
            self.assertEqual(exc.exception.code,expected)
        self.assertEqual(self.manager._view(self.manager._require(self.owner))["project"]["project_id"],
                         current["project"]["project_id"])

    def test_failure_removes_only_new_empty_directory(self):
        with patch.object(runtime_module.project_store,"save_project",side_effect=OSError("blocked")):
            with self.assertRaises(runtime_module.ProjectError):
                self.manager.create_in_folder(self.owner,{"name":"写入失败","parent":str(self.workspace),"password":"Portable-Test-Passphrase-2026"})
        self.assertFalse((self.workspace/"写入失败").exists())

    def test_unsaved_project_requires_explicit_decision(self):
        self.manager.create(self.owner,{"name":"未保存"})
        with self.assertRaises(runtime_module.ProjectError) as exc:
            self.manager.create_in_folder(self.owner,{"name":"新项目","parent":str(self.workspace),"password":"Portable-Test-Passphrase-2026"})
        self.assertEqual(exc.exception.code,"PROJECT_CLOSE_CONFIRMATION_REQUIRED")
        self.assertEqual(self.manager._view(self.manager._require(self.owner))["project"]["name"],"未保存")
        code,created=self.manager.create_in_folder(self.owner,{"name":"新项目","parent":str(self.workspace),"password":"Portable-Test-Passphrase-2026","decision":"discard"})
        self.assertEqual(code,201)
        self.assertFalse(created["is_dirty"])
        self.assertTrue((self.workspace/"新项目"/"新项目.zgis").is_file())

if __name__=="__main__":
    unittest.main(verbosity=2)
