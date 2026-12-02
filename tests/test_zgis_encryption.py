"""Isolated .zgis security and project-lifecycle contract tests; never touch real GIS."""
from pathlib import Path
import os,sys,tempfile,unittest
from unittest.mock import patch
R=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(R/"server"))
import project_crypto,project_store,project_runtime,local_files

PASSWORD="portable-passphrase-19"
ALT="transfer-passphrase-38"

class TestPortableZgis(unittest.TestCase):
    def setUp(self):
        base=os.environ.get("ZERO_OUTPUT_DIR")
        self.tmp=tempfile.TemporaryDirectory(dir=base if base and Path(base).is_dir() else None,prefix="tests-zgis-")
        self.addCleanup(self.tmp.cleanup)
        self.workspace=Path(self.tmp.name)/"workspace"
        self.workspace.mkdir()
        self.patch=patch.object(project_runtime.filesystem,"WORKSPACE",self.workspace)
        self.patch.start();self.addCleanup(self.patch.stop)
        self.rt=project_runtime.ProjectRuntime()

    def make(self,name="园林业务"):
        code,result=self.rt.create_in_folder("owner-a",{"parent":str(self.workspace),"name":name,"password":PASSWORD})
        self.assertEqual(code,201)
        path=Path(result["file_path"])
        self.assertEqual(path.suffix,".zgis")
        self.assertTrue(path.exists())
        return result,path

    def test_roundtrip_and_no_plaintext(self):
        result,path=self.make()
        contents=path.read_bytes()
        self.assertTrue(contents.startswith(project_crypto.MAGIC))
        self.assertNotIn("园林业务".encode("utf8"),contents)
        self.assertNotIn(PASSWORD.encode("utf8"),contents)
        self.assertNotIn(b"zerogis.project",contents)
        self.assertNotIn(b"EPSG:4326",contents)
        self.assertGreater(len(contents),100)
        self.rt.close("owner-a",{"decision":"discard"})
        code,loaded=self.rt.open_project("owner-b",{"path":str(path),"password":PASSWORD})
        self.assertEqual(code,200)
        self.assertEqual(loaded["project"]["project_id"],result["project"]["project_id"])
        self.assertNotIn("password",str(loaded))

    def test_wrong_password_never_clobbers_active_session(self):
        _,path=self.make()
        original=self.rt._view(self.rt._require("owner-a"))
        with self.assertRaises(project_runtime.ProjectError) as caught:
            self.rt.open_project("owner-a",{"path":str(path),"password":"very-wrong-secret-123","decision":"discard"})
        self.assertEqual(caught.exception.code,"PROJECT_DECRYPT_FAILED")
        self.assertEqual(original["file_path"],self.rt._view(self.rt._require("owner-a"))["file_path"])

    def test_tamper_and_truncation_rejected(self):
        _,path=self.make()
        payload=bytearray(path.read_bytes())
        payload[-1]^=1
        with self.assertRaises(project_crypto.ZgisCryptoError):
            project_crypto.unseal(bytes(payload),PASSWORD)
        with self.assertRaises(project_crypto.ZgisCryptoError):
            project_crypto.unseal(bytes(payload[:24]),PASSWORD)

    def test_save_changes_nonce_not_password(self):
        _,path=self.make()
        before=path.read_bytes()
        slot=self.rt._require("owner-a")
        code,view=self.rt.save("owner-a",{"project":slot.project})
        self.assertEqual(code,200)
        after=path.read_bytes()
        self.assertNotEqual(before,after)
        self.assertEqual(before[len(project_crypto.MAGIC):len(project_crypto.MAGIC)+16],
                         after[len(project_crypto.MAGIC):len(project_crypto.MAGIC)+16])
        self.assertNotEqual(before[24:36],after[24:36])
        self.assertEqual(project_store.load_project(path,self.workspace,password=PASSWORD)["project_id"],view["project"]["project_id"])

    def test_cross_machine_password_reopens_by_new_owner(self):
        _,path=self.make()
        self.rt.close("owner-a",{"decision":"discard"})
        other=project_runtime.ProjectRuntime()
        code,view=other.open_project("other-machine-session",{"path":str(path),"password":PASSWORD})
        self.assertEqual(code,200)
        self.assertEqual(view["project"]["name"],"园林业务")

    def test_reject_empty_or_short_password_and_names(self):
        for password in (None,"short",123):
            with self.subTest(password=password),self.assertRaises(project_runtime.ProjectError):
                self.rt.create_in_folder("owner-a",{"name":"工程X","parent":str(self.workspace),"password":password})
        self.assertEqual(list(self.workspace.iterdir()),[])

    def test_old_plaintext_readonly_until_conversion(self):
        name="旧工程"
        target=self.workspace/(name+project_store.LEGACY_SUFFIX)
        source=project_runtime._blank(name)
        project_store.save_project(target,source,self.workspace)
        code,view=self.rt.open_project("owner-a",{"path":str(target)})
        self.assertEqual(code,200)
        with self.assertRaises(project_runtime.ProjectError) as denied:
            self.rt.save("owner-a",{"project":view["project"]})
        self.assertEqual(denied.exception.code,"PROJECT_LEGACY_READONLY")
        new=self.workspace/(name+project_store.PROJECT_SUFFIX)
        code,converted=self.rt.save_as("owner-a",{"path":str(new),"project":view["project"],
                                                  "password":ALT,"overwrite":False})
        self.assertEqual(code,201)
        self.assertTrue(new.read_bytes().startswith(project_crypto.MAGIC))
        self.assertEqual(project_store.load_project(new,self.workspace,password=ALT)["project_id"],source["project_id"])
        self.assertEqual(project_store.load_project(target,self.workspace),source)

    def test_unknown_spatial_crs_and_table_saved_without_guess(self):
        name="未知坐标系测试"
        doc=project_runtime._blank(name)
        for index,kind in enumerate(["polygon","table"]):
            doc["documents"][0]["layers"].append({
                "id":"layer-"+str(index),
                "name":"空间宗地" if index==0 else "关联属性表",
                "kind":kind,"visible":True,"order":index,
                "source":{"scheme":"file","path":r"C:\ExternalData\business.gdb",
                          "layer":"DZZD" if index==0 else "DC_H",
                          "format":"gdb","read_only":True},
                "style":{"color":"#1177dd","opacity":1.0,"radius":6.0,"weight":1.4},
                "source_crs":None,
            })
        secret=project_crypto.new_secret(PASSWORD)
        target=self.workspace/(name+".zgis")
        project_store.save_project(target,doc,self.workspace,secret=secret)
        reopened=project_store.load_project(target,self.workspace,password=PASSWORD)
        self.assertEqual(len(reopened["documents"][0]["layers"]),2)
        self.assertIsNone(reopened["documents"][0]["layers"][0]["source_crs"])
        self.assertIsNone(reopened["documents"][0]["layers"][1]["source_crs"])
        self.assertEqual(reopened["documents"][0]["layers"][0]["source"]["path"],
                         r"C:\ExternalData\business.gdb")
        self.assertFalse((self.workspace/"business.gdb").exists())

    def test_failed_encrypted_replace_preserves_original(self):
        _,target=self.make("备份恢复")
        original=target.read_bytes()
        with patch.object(project_store.os,"replace",side_effect=OSError("disk interrupted")):
            with self.assertRaises(OSError):
                project_store.save_project(target,project_runtime._blank("备份恢复"),
                                           self.workspace,secret=self.rt._require("owner-a").secret)
        self.assertEqual(target.read_bytes(),original)
        self.assertEqual(len(list(target.parent.glob(".*.tmp-*"))),0)


if __name__=="__main__":unittest.main(verbosity=2)
