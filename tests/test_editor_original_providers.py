"""Real GDAL tests for original-file writes. Only generated temporary sources are used."""
from pathlib import Path
import unittest,uuid,shutil,sys,tempfile,os,sqlite3
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_editor_v1 as baseline
core,editor=baseline.core,baseline.editor
import gdal_bridge
class OriginalFileProviders(unittest.TestCase):
    def setUp(self):
        self.root=Path(tempfile.mkdtemp(prefix="original-provider-",dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
        self.service=editor.EditorService(self.root/"drafts")
    def tearDown(self):
        for worker in (*core.WORKERS,*core.CONTROL_WORKERS,*core.INDEX_WORKERS):worker.kill()
        shutil.rmtree(self.root,ignore_errors=True)
    def fixture(self,fmt,extension,table=False):
        self.source=self.root/("source"+extension)
        args=["-f",fmt,str(self.source),str(baseline.EditorIntegration.template),"observations" if table else "parcels","-nln","source","-select","name,area,note,survey_date"]
        if fmt=="ESRI Shapefile":args+=["-lco","ENCODING=UTF-8"]
        if fmt=="CSV":args+=["-lco","CREATE_CSVT=YES","-nlt","NONE"]
        gdal_bridge.run("ogr2ogr.exe",*args,timeout=60)
        self.layer=core.call("layers",path=str(self.source))["layers"][0]["name"]
        self.session=self.service.open("owner","user",{"path":str(self.source),"layer":self.layer,"documentId":"map"})["session"]
        return self.call("page",page=0,pageSize=100)["rows"]
    @classmethod
    def setUpClass(cls):
        baseline.EditorIntegration.setUpClass()
    def call(self,route,**data):
        r=self.service.dispatch("owner","user","/api/edit/"+route,{"sessionId":self.session["id"],"revision":self.session["revision"],**data})
        self.session=r.get("session",self.session);return r
    def command(self,op,**data):return self.call("command",operation=op,commandId=uuid.uuid4().hex,**data)
    def commit(self):
        plan=self.call("plan")["plan"]
        return self.call("execute",commitId=plan["commitId"],planHash=plan["planHash"])
    def field_change(self,action,**data):
        plan=self.call("plan",fieldChange={"action":action,**data})["plan"]
        result=self.call("execute",commitId=plan["commitId"],planHash=plan["planHash"])
        self.assertEqual(result["durability"],"COMMITTED")
        self.assertTrue(result["schemaChanged"])
        return result

    def test_field_changes_reopen_real_sources(self):
        for fmt,extension,table in [("GPKG",".gpkg",False),("OpenFileGDB",".gdb",False),
                                     ("ESRI Shapefile",".shp",False),("MapInfo File",".tab",False),
                                     ("SQLite",".sqlite",False),("CSV",".csv",True),("GeoJSON",".geojson",False)]:
            with self.subTest(driver=fmt):
                rows=self.fixture(fmt,extension,table)
                actions=self.session["info"]["fieldActions"]
                self.assertIn("add",actions)
                self.field_change("add",name="qa_field",type="String")
                self.assertIn("rename",actions)
                self.assertIn("delete",actions)
                fid=str(rows[0]["id"])
                self.command("setAttributes",fids=[fid],values={"qa_field":"schema round trip"})
                self.commit()
                self.field_change("rename",field="qa_field",name="qa_saved")
                name="qa_saved"
                self.call("close",discard=False)
                self.session=self.service.open("owner","user",{"path":str(self.source),"layer":self.layer,"documentId":"map"})["session"]
                self.assertEqual(self.call("records",fids=[fid])["rows"][0]["properties"][name],"schema round trip")
                if "delete" in actions:
                    self.field_change("delete",field=name)
                    self.assertNotIn(name,self.call("page",page=0,pageSize=100)["fields"])
                page=self.call("page",page=0,pageSize=100)
                self.assertEqual(page["count"],len(rows))
                self.assertEqual(page["rows"],rows)
                self.call("close",discard=False)

    def test_field_changes_require_a_live_clean_session_and_protect_fid(self):
        rows=self.fixture("GPKG",".gpkg")
        fid=str(rows[0]["id"])
        with self.assertRaises(editor.EditError) as denied:
            self.service.dispatch("other","user","/api/edit/plan",{"sessionId":self.session["id"],"revision":0,
                "fieldChange":{"action":"add","name":"qa_field","type":"String"}})
        self.assertEqual(denied.exception.code,"SESSION_NOT_FOUND")
        with self.assertRaises(editor.EditError) as protected:
            self.call("plan",fieldChange={"action":"delete","field":self.session["info"]["fidColumn"]})
        self.assertEqual(protected.exception.code,"FIELD_READONLY")
        with sqlite3.connect(self.source) as database:
            database.execute('CREATE INDEX field_dependency ON source(note)')
        with self.assertRaises(editor.EditError) as indexed:
            self.call("plan",fieldChange={"action":"rename","field":"note","name":"qa_note"})
        self.assertEqual(indexed.exception.code,"FIELD_DEPENDENCY")
        self.command("setAttributes",fids=[fid],values={"name":"retain draft"})
        with self.assertRaises(editor.EditError) as dirty:
            self.call("plan",fieldChange={"action":"add","name":"qa_field","type":"String"})
        self.assertEqual(dirty.exception.code,"FIELD_PENDING_EDITS")
        self.assertEqual(self.call("records",fids=[fid])["rows"][0]["properties"]["name"],"retain draft")

    def test_field_options_round_trip(self):
        for fmt,extension in [("GPKG",".gpkg"),("OpenFileGDB",".gdb"),("ESRI Shapefile",".shp"),
                              ("MapInfo File",".tab"),("SQLite",".sqlite")]:
            with self.subTest(driver=fmt):
                rows=self.fixture(fmt,extension)
                options=dict(name="qa_option",type="String",width=37)
                if fmt in {"SQLite","GPKG"}:options.update(defaultValue="默认'文本",nullable=False)
                self.field_change("add",**options)
                field=next(field for field in self.session["schema"] if field["name"]=="qa_option")
                self.assertEqual(field["width"],37)
                if fmt in {"SQLite","GPKG"}:
                    self.assertFalse(field["nullable"])
                    with sqlite3.connect(self.source) as db:
                        self.assertEqual(db.execute('SELECT qa_option FROM source LIMIT 1').fetchone()[0],"默认'文本")
                if fmt=="ESRI Shapefile":
                    self.field_change("widen",field="qa_option",width=60)
                    self.field_change("add",name="qa_decimal",type="Real",precision=3)
                    by_name={field["name"]:field for field in self.session["schema"]}
                    self.assertEqual((by_name["qa_option"]["width"],by_name["qa_decimal"]["precision"]),(60,3))
                self.assertEqual(self.call("page",page=0,pageSize=100)["count"],len(rows))
                self.call("close",discard=False)

    def test_multiple_field_drafts_report_confirmed_prefix(self):
        self.fixture("GPKG",".gpkg")
        changes=[{"action":"add","name":"qa_batch","type":"String"},
                 {"action":"add","name":"name","type":"String"},
                 {"action":"add","name":"qa_later","type":"String"}]
        unit={"sessionId":self.session["id"],"revision":self.session["revision"],
              "save":True,"close":False,"fieldChanges":changes}
        result=self.service.finish_batch("owner","user",{"documentId":"map","units":[unit]},"edit_save")
        outcome=result["items"][0]
        self.assertFalse(outcome["ok"])
        self.assertEqual(outcome["fieldsSaved"],1)
        self.assertEqual(outcome["code"],"FIELD_EXISTS")
        self.session=outcome["commit"]["session"]
        fields=self.call("page",page=0,pageSize=50)["fields"]
        self.assertIn("qa_batch",fields)
        self.assertNotIn("qa_later",fields)
        history=[item["label"] for item in self.call("snapshot")["history"]]
        self.assertEqual([label for label in history if label.startswith("字段写回：")],
                         ["字段写回：新增字段 qa_batch"])
    def exercise(self,fmt,extension,table=False):
        rows=self.fixture(fmt,extension,table)
        first,second=str(rows[0]["id"]),str(rows[1]["id"])
        before=self.call("records",fids=[first])["rows"][0]
        self.command("setAttributes",fids=[first],values={"name":"修改甲"})
        self.call("undo");self.assertFalse(self.session["dirty"])
        self.call("redo")
        if self.session["info"]["canDelete"]:self.command("delete",fids=[second])
        create={"properties":{"name":"新增乙","area":"1.25"}}
        if not table:
            create.update(geometry=before["displayGeometry"],inputCRS="EPSG:4326")
        result=self.command("create",**create)
        temporary=result["changedFids"][0]
        if not table:
            geometry=self.call("records",fids=[temporary])["rows"][0]["displayGeometry"]
            path=[0,1] if geometry["type"]=="Polygon" else [0,0,1]
            coordinate=geometry["coordinates"][0][1] if geometry["type"]=="Polygon" else geometry["coordinates"][0][0][1]
            self.command("editVertices",fids=[temporary],edits=[{"path":path,"coordinate":[coordinate[0]+0.000001,coordinate[1]+0.000001]}])
        committed=self.commit()
        self.assertEqual(committed["durability"],"COMMITTED")
        self.assertEqual(self.session["undo"],0)
        self.assertIn(temporary,committed["idMap"])
        page=self.call("page",page=0,pageSize=100)
        self.assertEqual(page["count"],len(page["rows"]))
        self.assertEqual(page["count"],4 if self.session["info"]["canDelete"] else 5)
        self.assertEqual(self.call("records",fids=[first])["rows"][0]["properties"]["name"],"修改甲")
        self.command("setAttributes",fids=[first],values={"name":"保存后再改"})
        self.commit()
        self.assertEqual(self.call("records",fids=[first])["rows"][0]["properties"]["name"],"保存后再改")
        self.call("close",discard=False)
        self.assertFalse(list(self.root.glob(".zgw-edit-*")))
    def test_native_invalid_calendar_dates_restore_command_boundary(self):
        rows=self.fixture("GPKG",".gpkg");fid=str(rows[0]["id"])
        for value in ["2026-02-31","2026-02-29","2026-13-01"]:
            with self.assertRaises(editor.EditError) as cm:self.command("setAttributes",fids=[fid],values={"survey_date":value})
            self.assertEqual(cm.exception.code,"VALIDATION_FAILED");self.assertFalse(self.session["dirty"])
        self.command("setAttributes",fids=[fid],values={"survey_date":"2024-02-29"})
        self.assertTrue(self.session["dirty"])
    def test_shapefile(self):self.exercise("ESRI Shapefile",".shp")
    def test_geojson(self):self.exercise("GeoJSON",".geojson")
    def test_mapinfo(self):self.exercise("MapInfo File",".tab")
    def test_filegdb(self):self.exercise("OpenFileGDB",".gdb")
    def test_filegdb_updates_vertices_of_a_persisted_polygon(self):
        rows=self.fixture("OpenFileGDB",".gdb")
        fid=str(rows[0]["id"])
        def ring():
            geom=self.call("records",fids=[fid])["rows"][0]["displayGeometry"]
            polygon=geom["type"]=="Polygon"
            return (geom["coordinates"][0] if polygon else geom["coordinates"][0][0],
                    [0,1] if polygon else [0,0,1])
        vertices,path=ring()
        x,y=vertices[1]
        moved=[x+0.000001,y+0.000001]
        self.command("editVertices",fids=[fid],edits=[{"path":path,"coordinate":moved}])
        self.assertEqual(self.commit()["durability"],"COMMITTED")
        saved,_=ring()
        self.assertEqual(len(saved),len(vertices))
        self.assertLess(min(max(abs(a-moved[0]),abs(b-moved[1])) for a,b in saved),2e-8)
    def test_csv_table(self):self.exercise("CSV",".csv",True)
    def test_csv_delete_has_explicit_reason_and_preserves_draft(self):
        rows=self.fixture("CSV",".csv",True)
        with self.assertRaises(editor.EditError) as cm:self.command("delete",fids=[str(rows[0]["id"])])
        self.assertEqual(cm.exception.code,"CAPABILITY_DENIED")
        self.assertIn("行号",str(cm.exception));self.assertFalse(self.session["dirty"])
    def test_external_modification_after_plan_never_overwritten(self):
        rows=self.fixture("GeoJSON",".geojson");fid=str(rows[0]["id"])
        self.command("setAttributes",fids=[fid],values={"name":"本次修改"})
        plan=self.call("plan")["plan"]
        external=editor.EditorService(self.root/"other")
        s=external.open("other","other",{"path":str(self.source),"layer":self.layer,"documentId":"other"})["session"]
        def invoke(route,**data):
            nonlocal s
            r=external.dispatch("other","other","/api/edit/"+route,{"sessionId":s["id"],"revision":s["revision"],**data});s=r.get("session",s);return r
        invoke("command",operation="setAttributes",commandId=uuid.uuid4().hex,fids=[fid],values={"name":"外部修改"})
        p=invoke("plan")["plan"];invoke("execute",commitId=p["commitId"],planHash=p["planHash"])
        with self.assertRaises(editor.EditError) as cm:self.call("execute",commitId=plan["commitId"],planHash=plan["planHash"])
        self.assertEqual(cm.exception.code,"SOURCE_CONFLICT")
        self.assertFalse(list(self.root.glob(".zgw-edit-*")))
        self.assertEqual(core.call("edit_rows",schemaVersion=1,path=str(self.source),layer=self.layer,fids=[fid])["rows"][0]["properties"]["name"],"外部修改")
if __name__=="__main__":unittest.main()
