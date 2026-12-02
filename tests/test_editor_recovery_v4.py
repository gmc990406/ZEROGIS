"""Crash-state integration: real encrypted native plans, original-file directory gaps."""
from pathlib import Path
import sys,unittest,tempfile,os,shutil,hashlib,json,sqlite3,uuid
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_editor_v1 as baseline
import layer_sources,gdal_bridge
core,editor=baseline.core,baseline.editor
class FilePublicationRecovery(unittest.TestCase):
 @classmethod
 def setUpClass(cls):baseline.EditorIntegration.setUpClass()
 def setUp(self):
  self.root=Path(tempfile.mkdtemp(prefix="rc-",dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
  self.source=self.root/"source.gdb"
  gdal_bridge.run("ogr2ogr.exe","-f","OpenFileGDB",str(self.source),str(baseline.EditorIntegration.template),"parcels","-nln","source","-select","name,area,note,survey_date",timeout=60)
  self.service=editor.EditorService(self.root/"e")
  self.session=self.service.open("old","recovery-principal",{"path":str(self.source),"layer":"source","documentId":"map"})["session"]
 def tearDown(self):
  for w in (*core.WORKERS,*core.CONTROL_WORKERS,*core.INDEX_WORKERS):w.kill()
  shutil.rmtree(self.root,ignore_errors=True)
 def call(self,route,**data):
  r=self.service.dispatch("old","recovery-principal","/api/edit/"+route,{"sessionId":self.session["id"],"revision":self.session["revision"],**data});self.session=r.get("session",self.session);return r
 def manifest(self,path):
  result=[]
  for f in sorted(path.rglob("*")):
   if f.is_file() and f.suffix.lower() not in {".lock",".lck"}:
    h=hashlib.sha256()
    with f.open("rb") as source:
     for block in iter(lambda:source.read(65536),b""):h.update(block)
    result.append({"name":str(f.relative_to(path)),"sha256":h.hexdigest()})
  return result
 def interrupt(self,published):
  self.call("command",operation="setAttributes",commandId=uuid.uuid4().hex,fids=["1"],values={"name":"恢复验证"})
  plan=self.call("plan")["plan"];self.before=self.manifest(self.source)
  stage=self.root/(".zgw-edit-"+plan["commitId"]);new=stage/"new"/self.source.name;old=stage/"old"/self.source.name
  new.parent.mkdir(parents=True);old.parent.mkdir(parents=True);prepared=self.root/"prepared.gdb";shutil.copytree(self.source,prepared)
  other=editor.EditorService(self.root/"x")
  s=other.open("stage","stage-principal",{"path":str(prepared),"layer":"source","documentId":"stage"})["session"]
  def action(route,**data):
   nonlocal s
   r=other.dispatch("stage","stage-principal","/api/edit/"+route,{"sessionId":s["id"],"revision":s["revision"],**data});s=r.get("session",s);return r
  action("command",operation="setAttributes",commandId=uuid.uuid4().hex,fids=["1"],values={"name":"恢复验证"})
  p=action("plan")["plan"];result=action("execute",commitId=p["commitId"],planHash=p["planHash"]);action("close",discard=False)
  shutil.copytree(prepared,new)
  after=self.manifest(new)
  for w in (*core.WORKERS,*core.CONTROL_WORKERS,*core.INDEX_WORKERS):w.kill()
  # Durable journal at the exact public publication boundary, before source rename.
  workspace=next((self.root/"e").rglob("workspace-v3.sqlite"))
  with sqlite3.connect(workspace) as db:
   encrypted=db.execute("SELECT plan FROM units WHERE id=?",(self.session["id"],)).fetchone()[0]
   stored=json.loads(layer_sources._protected(encrypted,True))
   stored["fileStage"]={"original":str(self.source),"root":str(stage),"directory":True,"before":self.before,"after":after}
   stored["stageResult"]={"ok":True,"durability":"COMMITTED","commitId":plan["commitId"],"idMap":{},"count":result["count"]}
   db.execute("UPDATE units SET state='committing',plan=? WHERE id=?",(layer_sources._protected(editor.packed(stored).encode()),self.session["id"]))
  self.source.rename(old)
  if published:new.rename(self.source)
  self.stage=stage;return workspace
 def test_missing_source_restored_before_catalog_and_draft_retained(self):
  self.interrupt(False);self.assertFalse(self.source.exists())
  recovered=editor.EditorService(self.root/"e");status=recovered.recover_owner("new","recovery-principal")
  self.assertEqual(len(status["restored"]),1);self.assertEqual(status["blocked"],[]);self.assertEqual(self.manifest(self.source),self.before)
  result=recovered.open("new","recovery-principal",{"path":str(self.source),"layer":"source","documentId":"map"})
  self.assertTrue(result["session"]["dirty"]);self.assertFalse(self.stage.exists())
  row=recovered.dispatch("new","recovery-principal","/api/edit/records",{"sessionId":result["session"]["id"],"fids":["1"]})["rows"][0]
  self.assertEqual(row["properties"]["name"],"恢复验证")
 def test_published_files_completed_without_second_write(self):
  self.interrupt(True);after=self.manifest(self.source)
  recovered=editor.EditorService(self.root/"e");status=recovered.recover_owner("new","recovery-principal")
  self.assertEqual(len(status["completed"]),1);self.assertEqual(status["blocked"],[]);self.assertEqual(self.manifest(self.source),after)
  result=recovered.open("new","recovery-principal",{"path":str(self.source),"layer":"source","documentId":"map"})
  self.assertFalse(result["session"]["dirty"]);self.assertEqual(result["session"]["undo"],0);self.assertFalse(self.stage.exists())
if __name__=="__main__":unittest.main()
