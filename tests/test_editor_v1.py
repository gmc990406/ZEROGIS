"""Real packaged-GDAL/GPKG integration. Each case writes only a generated fixture copy.
The pristine fixture and native worker ship with the first editor batch.
No reference-project modules, databases or user source files are used.
"""
from pathlib import Path
import unittest,copy,hashlib,json,os,shutil,sys,tempfile,types,uuid,importlib.util,sqlite3
ROOT=Path(__file__).resolve().parents[1]
SCOPE=Path(tempfile.mkdtemp(prefix="ed-",dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
sys.path.insert(0,str(ROOT/"release/server"))
def load_module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
    sys.modules[name]=module;spec.loader.exec_module(module);return module
previous=sys.modules.get("gis_core_client")
try:
    core=load_module("gis_core_client",ROOT/"release/server/gis_core_client.py")
    editor=load_module("_zerogis_editor_v1_under_test",ROOT/"release/server/edit_sessions.py")
finally:
    if previous is None:sys.modules.pop("gis_core_client",None)
    else:sys.modules["gis_core_client"]=previous

class EditorIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template=ROOT/"release/workspace/编辑模块手测/编辑测试_原始副本.gpkg"
        if not cls.template.is_file() or not core.EXE.is_file():raise unittest.SkipTest("Install the generated editor fixture and the independently built EditV1 native core")
        SCOPE.mkdir(parents=True,exist_ok=True)
    @classmethod
    def tearDownClass(cls):
        for w in (*core.WORKERS,*core.CONTROL_WORKERS,*core.INDEX_WORKERS):w.kill()
    def setUp(self):
        self.temp=Path(tempfile.mkdtemp(prefix="case-",dir=SCOPE))
        self.source=self.temp/"case.gpkg";shutil.copyfile(self.template,self.source)
        self.service=editor.EditorService(self.temp/"drafts")
        self.s=self.open()
    def open(self,layer="parcels",owner="owner",principal="test-user",service=None,recover=False):
        return (service or self.service).dispatch(owner,principal,"/api/edit/open",{"path":str(self.source),"layer":layer,"documentId":"doc-a","acknowledgeWrite":True,"recover":recover})["session"]
    def call(self,route,**data):
        r=self.service.dispatch("owner","test-user","/api/edit/"+route,{"sessionId":self.s["id"],"revision":self.s["revision"],**data})
        if "session" in r:self.s=r["session"]
        return r
    def command(self,operation,**data):return self.call("command",commandId=uuid.uuid4().hex,operation=operation,**data)
    def rows(self,ids=["1"]):return self.call("records",fids=ids)["rows"]
    def sourceRows(self,ids=["1"],layer="parcels"):return core.call("edit_rows",schemaVersion=1,path=str(self.source),layer=layer,fids=ids,full=True)["rows"]
    def commit(self):
        p=self.call("plan")["plan"];return self.call("execute",commitId=p["commitId"],planHash=p["planHash"])
    def assertError(self,code,fn):
        with self.assertRaises(editor.EditError) as cm:fn()
        self.assertEqual(cm.exception.code,code)
    def test_01_open_is_readonly(self):
        self.assertEqual(hashlib.sha256(self.template.read_bytes()).hexdigest(),hashlib.sha256(self.source.read_bytes()).hexdigest())
        self.assertFalse(self.s["dirty"])
    def test_qgis_applies_a_mixed_type_edit_and_own_rollback(self):
        self.assertEqual(self.s["editRuntime"]["engine"], "QGIS C++")
        values = {"name": "QGIS正式链路", "enabled": False, "note": None, "big_value": "9223372036854775807"}
        result = self.command("setAttributes", fids=["1"], values=values)
        self.assertEqual((result["editEngine"], result["qgisRows"]), ("QGIS C++", 1))
        self.assertEqual({key: self.rows()[0]["properties"][key] for key in values}, values)
        before = self.rows()[0]
        from unittest.mock import patch
        with patch.object(editor.QGIS_EDITOR, "call", side_effect=editor.SourceError("QGIS_EDIT_UNAVAILABLE", "测试进程中断")):
            self.assertError("QGIS_EDIT_UNAVAILABLE",
                             lambda: self.command("setAttributes", fids=["1"], values={"name": "不得写入"}))
        self.assertEqual(self.rows()[0], before)
        committed = self.commit()
        self.assertEqual((committed["durability"], committed["commitEngine"]), ("COMMITTED", "QGIS C++"))
    def test_02_attributes_geometry_shared_undo_commit(self):
        original=self.rows()[0];self.command("setAttributes",fids=["1"],values={"name":"修改甲"})
        self.command("transform",fids=["1"],method="move",params={"dx":20,"dy":10})
        changed=self.rows()[0];self.assertNotEqual(original["wkbHex"],changed["wkbHex"]);self.assertEqual(self.s["undo"],2)
        self.call("undo");self.assertEqual(self.rows()[0]["wkbHex"],original["wkbHex"]);self.assertEqual(self.rows()[0]["properties"]["name"],"修改甲")
        self.call("undo");self.assertFalse(self.s["dirty"])
        self.call("redo");self.call("redo");r=self.commit()
        self.assertEqual(r["durability"],"COMMITTED");self.assertEqual(self.s["undo"],0);self.assertTrue(editor.row_equal(changed,self.sourceRows()[0]))
    def test_03_null_empty_whitespace_distinct(self):
        for value in ["",None," 保留空格 "]:
            self.command("setAttributes",fids=["1"],values={"note":value});self.assertEqual(self.rows()[0]["properties"]["note"],value)
        self.commit();self.assertEqual(self.sourceRows()[0]["properties"]["note"]," 保留空格 ")
    def test_04_int64_and_boolean(self):
        self.command("setAttributes",fids=["1"],values={"big_value":"9223372036854775807","enabled":False});self.commit()
        self.assertEqual(self.sourceRows()[0]["properties"]["big_value"],"9223372036854775807");self.assertIs(self.sourceRows()[0]["properties"]["enabled"],False)
    def test_05_invalid_types_do_not_apply(self):
        for values in [{"name":None},{"name":"x"*25},{"area":"NaN"},{"area":"Infinity"},{"big_value":"9223372036854775808"},{"enabled":"false"}]:
            self.assertError("VALIDATION_FAILED",lambda:self.command("setAttributes",fids=["1"],values=values))
        self.assertFalse(self.s["dirty"])
    def test_06_plain_table_create_remap(self):
        self.s=self.open("observations");self.command("create",properties={"name":"新增行","area":"1.25"})
        page=self.call("page",page=0,pageSize=100);self.assertEqual(page["count"],5);self.assertTrue(page["rows"][-1]["id"].startswith("temp:"))
        r=self.commit();self.assertEqual(len(r["idMap"]),1);self.assertEqual(core.call("edit_info",schemaVersion=1,path=str(self.source),layer="observations")["count"],5)
    def test_attribute_selection_reads_drafts_and_checks_revision(self):
        from threading import Event
        self.s=self.open("observations")
        source_rows=self.call("page",page=0,pageSize=20)["rows"]
        changed,deleted=(row["id"] for row in source_rows[:2])
        self.command("setAttributes",fids=[changed,deleted],values={"name":"待选草稿"})
        self.command("delete",fids=[deleted])
        temporary=self.command("create",properties={"name":"待选草稿","area":"1.25"})["changedFids"][0]
        params={"target":{"sessionId":self.s["id"],"revision":self.s["revision"],"layer":"observations"},
                "field":"name","op":"=","value":"待选草稿"}
        run=lambda owner="owner":self.service.table_selection(owner,"test-user","table_select_attribute",params,Event(),lambda *_:None)
        self.assertEqual(set(run()["fids"]),{changed,temporary})
        self.assertError("SESSION_NOT_FOUND",lambda:run("another-owner"))
        params["target"]["revision"]-=1
        self.assertError("REVISION_MISMATCH",run)
        self.assertEqual(core.call("edit_info",schemaVersion=1,path=str(self.source),layer="observations")["count"],len(source_rows))
    def test_table_invert_enumerates_exact_fids_from_source_and_effective_draft(self):
        from threading import Event
        self.s=self.open("observations")
        source_rows=self.call("page",page=0,pageSize=20)["rows"]
        original={row["id"] for row in source_rows}
        deleted=source_rows[1]["id"]
        self.command("delete",fids=[deleted])
        temporary=self.command("create",properties={"name":"反选草稿","area":"1.25"})["changedFids"][0]
        cancel=Event()
        def scan(target,owner="owner",**params):
            return self.service.table_selection(owner,"test-user","table_select_attribute",
                {"target":target,"action":"enumerate",**params},cancel,lambda *_:None)
        source={"path":str(self.source),"layer":"observations"}
        draft={"sessionId":self.s["id"],"revision":self.s["revision"],"layer":"observations"}
        self.assertEqual(set(scan(source)["fids"]),original)
        effective=scan(draft)
        self.assertEqual(set(effective["fids"]),original-{deleted}|{temporary})
        self.assertEqual(effective["matched"],len(original))
        self.assertError("SESSION_NOT_FOUND",lambda:scan(draft,"another-owner"))
        self.assertError("REVISION_MISMATCH",lambda:scan({**draft,"revision":draft["revision"]-1}))
        self.assertError("INVALID_SELECTION",lambda:scan({**source,"fids":[deleted]}))
        cancel.set()
        self.assertRaises(editor.GdalCancelled,scan,source)

    def test_filegdb_table_invert_ignores_verified_deleted_index_slot(self):
        import re
        import struct
        from threading import Event
        import gdal_bridge as ogr

        dataset=self.temp/"index.gdb"
        source=self.temp/"rows.geojson"
        source.write_text(json.dumps({"type":"FeatureCollection","features":[
            {"type":"Feature","properties":{"label":f"row {i}"},"geometry":{"type":"Point","coordinates":[i,0]}}
            for i in range(1,4)]}),encoding="utf-8")
        ogr.run("ogr2ogr.exe","-f","OpenFileGDB",dataset,source,"-nln","watchdog_rows")
        catalog=ogr.run("ogrinfo.exe","-ro","-oo","LIST_ALL_TABLES=YES",dataset,"GDB_SystemCatalog",
                        "-where","Name = 'watchdog_rows'").decode("utf-8",errors="replace")
        table_id=int(re.search(r"OGRFeature\(GDB_SystemCatalog\):(\d+)",catalog).group(1))
        prefix=f"a{table_id:08x}"
        index=(dataset/f"{prefix}.gdbtablx").read_bytes()
        version,blocks,slots,width=struct.unpack_from("<IIII",index)
        self.assertEqual((version,blocks,slots),(3,1,3))
        deleted_offset=int.from_bytes(index[16+width:16+2*width],"little")
        with (dataset/f"{prefix}.gdbtable").open("r+b") as table:
            table.seek(deleted_offset)
            length=struct.unpack("<i",table.read(4))[0]
            self.assertGreater(length,0)
            table.seek(deleted_offset)
            table.write(struct.pack("<i",-length))
        params={"target":{"path":str(dataset),"layer":"watchdog_rows"},"action":"enumerate"}
        result=self.service.table_selection("owner","test-user","table_select_attribute",params,Event(),lambda *_:None)
        self.assertEqual(result,{"fids":["1","3"],"matched":2,"deletedSlots":1})
        selected=ogr.attribute_fid_features(dataset,"watchdog_rows",[3])
        self.assertEqual(selected["features"][0]["id"],3)
        self.s=self.service.dispatch("owner","test-user","/api/edit/open",{
            "path":str(dataset),"layer":"watchdog_rows","documentId":"doc-a","acknowledgeWrite":True
        })["session"]
        self.command("delete",fids=["1"])
        temporary=self.command("create",properties={"label":"draft point"},
                               geometry={"type":"Point","coordinates":[4,0]},inputCRS="EPSG:4326")["changedFids"][0]
        params["target"]={"layer":"watchdog_rows","sessionId":self.s["id"],"revision":self.s["revision"]}
        result=self.service.table_selection("owner","test-user","table_select_attribute",params,Event(),lambda *_:None)
        self.assertEqual(result["fids"],["3",temporary])
        self.assertEqual(result["deletedSlots"],1)
        params["target"]["revision"]-=1
        self.assertError("REVISION_MISMATCH",lambda:self.service.table_selection(
            "owner","test-user","table_select_attribute",params,Event(),lambda *_:None))
    def test_spatial_selection_matches_current_geometry_on_both_sides(self):
        from threading import Event
        from shapely.geometry import shape, mapping
        original=self.rows()[0]["displayGeometry"]
        point=mapping(shape(original).representative_point())
        self.command("transform",fids=["1"],method="move",params={"dx":100000,"dy":100000})
        temporary=self.command("create",properties={"name":"待选草稿","area":"1.25"},
                               inputCRS="EPSG:4326",geometry=original)["changedFids"][0]
        operand={"sessionId":self.s["id"],"revision":self.s["revision"],"layer":"parcels"}
        run=lambda reference:self.service.table_selection("owner","test-user","table_select_location",
             {"target":operand,"reference":reference,"relation":"intersects"},Event(),lambda *_:None)["fids"]
        result=run({"layer":"reference","features":[{"type":"Feature","geometry":point}]})
        self.assertIn(temporary,result)
        self.assertNotIn("1",result)
        self.assertIn(temporary,run({**operand,"fids":[temporary]}))
        self.assertNotIn("1",run({**operand,"fids":[temporary]}))
        exact=self.service.table_selection("owner","test-user","table_select_location",
              {"target":operand,"reference":{**operand,"fids":[temporary]},"relations":["equals"]},Event(),lambda *_:None)
        self.assertIn(temporary,exact["fids"])
        self.assertNotIn("1",exact["fids"])
        filtered=self.service.table_selection("owner","test-user","table_select_location",
            {"target":{**operand,"fids":["1"]},"reference":{**operand,"fids":[temporary]},"relations":["equals"]},
            Event(),lambda *_:None)
        self.assertEqual(filtered["fids"],[])
    def test_advanced_sql_validates_previews_and_queries_current_drafts(self):
        from threading import Event
        self.s=self.open("observations")
        row_ids=[row["id"] for row in self.call("page",page=0,pageSize=20)["rows"]]
        changed,deleted=row_ids[:2]
        fields={"name":"土地%核查","area":"60.5","note":None}
        self.command("setAttributes",fids=[changed,deleted],values=fields)
        self.command("delete",fids=[deleted])
        temp=self.command("create",properties={**fields,"area":"99.5","note":"通过"})["changedFids"][0]
        below=self.command("create",properties={**fields,"area":"49.0"})["changedFids"][0]
        where='WHERE "area" BETWEEN 50 AND 100 AND ("note" IS NULL OR "note" IN (\'通过\',\'复核\')) AND "name" LIKE \'%土地!%%\' ESCAPE \'!\''
        active={"sessionId":self.s["id"],"layer":"observations","revision":self.s["revision"]}
        def query(action, expression=where,target=active):
            return self.service.table_selection("owner","test-user","table_select_attribute",
                {"target":target,"where":expression,"action":action},Event(),lambda *_:None)
        self.assertTrue(query("validate")["valid"])
        preview=query("preview")
        self.assertEqual(preview["matched"],2)
        self.assertEqual(set(preview["previewFids"]),{changed,temp})
        self.assertNotIn("fids",preview)
        self.assertEqual(set(query("apply")["fids"]),{changed,temp})
        self.assertEqual(query("apply",target={**active,"fids":[changed,deleted]})["fids"],[changed])
        self.assertNotIn(changed,query("apply",target={"path":str(self.source),"layer":"observations"})["fids"])
        operator_queries=[
            ('"note" IS NOT NULL AND "note" NOT IN (\'复核\')',{temp}),
            ('"area" NOT BETWEEN 50 AND 100',{below}),
            ('"name" NOT LIKE \'X%\' AND "name" ILIKE \'%土地!%%\' ESCAPE \'!\' AND "name" NOT ILIKE \'X%\'',{changed,temp,below}),
            ('("area" + 1 - 1) * 2 / 2 >= 50 AND CAST("area" AS INTEGER) % 10 IN (0,9)',{changed,temp}),
        ]
        for expression,expected in operator_queries:
            with self.subTest(expression=expression):
                result=query("apply",expression,{**active,"fids":[changed,temp,below]})
                self.assertEqual(set(result["fids"]),expected)
        for invalid in ('SELECT * FROM observations','"missing" = 1','"name" = \'x\'; DELETE FROM observations'):
            self.assertError("INVALID_WHERE",lambda:query("validate",invalid))
        self.assertEqual(self.call("records",fids=[changed])["rows"][0]["properties"]["name"],fields["name"])
    def test_07_create_polygon_crs_and_remap(self):
        geometry=copy.deepcopy(self.rows()[0]["displayGeometry"])
        self.command("create",properties={"name":"新增面","area":"100"},geometry=geometry,inputCRS="EPSG:4326")
        r=self.commit();newfid=next(iter(r["idMap"].values()));new=self.sourceRows([newfid])[0]
        self.assertAlmostEqual(new["geometry"]["coordinates"][0][0][0],13352000,places=6)
    def test_08_invalid_self_intersection(self):
        g={"type":"Polygon","coordinates":[[[0,0],[2,2],[0,2],[2,0],[0,0]]]}
        with self.assertRaises(editor.EditError):self.command("replaceGeometry",fids=["1"],geometry=g,inputCRS="EPSG:3857")
        self.assertFalse(self.s["dirty"])
    def test_09_transaction_conflict_after_plan(self):
        self.command("setAttributes",fids=["1"],values={"name":"我的"})
        p=self.call("plan")["plan"]
        other=editor.EditorService(self.temp/"other-drafts");s=self.open(service=other,owner="other")
        def othercall(route,**args):
            nonlocal s
            r=other.dispatch("other","test-user","/api/edit/"+route,{"sessionId":s["id"],"revision":s["revision"],**args})
            s=r.get("session",s);return r
        othercall("command",commandId=uuid.uuid4().hex,operation="setAttributes",fids=["1"],values={"name":"外部"})
        plan=othercall("plan")["plan"];othercall("execute",commitId=plan["commitId"],planHash=plan["planHash"])
        self.assertError("SOURCE_CONFLICT",lambda:self.call("execute",commitId=p["commitId"],planHash=p["planHash"]))
        self.assertEqual(self.sourceRows()[0]["properties"]["name"],"外部")
    def test_10_duplicate_command_idempotent(self):
        identifier=uuid.uuid4().hex;oldrev=self.s["revision"]
        r=self.call("command",commandId=identifier,operation="setAttributes",fids=["1"],values={"name":"一次"})
        result=self.service.dispatch("owner","test-user","/api/edit/command",{"sessionId":self.s["id"],"revision":oldrev,"commandId":identifier,"operation":"setAttributes","fids":["1"],"values":{"name":"一次"}})
        self.assertTrue(result["duplicate"]);self.assertEqual(result["session"]["undo"],1)
        self.assertError("IDEMPOTENCY_MISMATCH",lambda:self.call("command",commandId=identifier,operation="setAttributes",fids=["1"],values={"name":"不同"}))
    def test_11_owner_and_revision_guards(self):
        self.assertError("SESSION_NOT_FOUND",lambda:self.service.dispatch("intruder","test-user","/api/edit/snapshot",{"sessionId":self.s["id"]}))
        self.assertError("REVISION_REQUIRED",lambda:self.service.dispatch("owner","test-user","/api/edit/undo",{"sessionId":self.s["id"]}))
        self.assertError("REVISION_MISMATCH",lambda:self.call("undo",revision=99))
    def test_12_encrypted_durable_draft_recovery(self):
        self.command("setAttributes",fids=["1"],values={"name":"私有草稿"})
        target=next((self.temp/"drafts").rglob("workspace-v3.sqlite"));self.assertNotIn("私有草稿".encode(),target.read_bytes())
        fresh=editor.EditorService(self.temp/"drafts");s=self.open(service=fresh,recover=True)
        r=fresh.dispatch("owner","test-user","/api/edit/records",{"sessionId":s["id"],"fids":["1"]})
        self.assertEqual(r["rows"][0]["properties"]["name"],"私有草稿")
    def test_13_ack_loss_queries_receipt_no_rewrite(self):
        self.command("setAttributes",fids=["1"],values={"name":"已写但丢响应"});p=self.call("plan")["plan"];original=self.service._native
        def lost(s,cmd,**args):
            result=original(s,cmd,**args)
            if cmd=="execute":raise editor.EditError("COMMIT_UNKNOWN","模拟响应丢失",409)
            return result
        self.service._native=lost
        self.assertError("COMMIT_UNKNOWN",lambda:self.call("execute",commitId=p["commitId"],planHash=p["planHash"]))
        self.service._native=original
        r=self.call("commit-status");self.assertEqual(r["durability"],"COMMITTED");self.assertFalse(self.s["dirty"])
        self.assertEqual(self.sourceRows()[0]["properties"]["name"],"已写但丢响应")
    def test_14_persist_failure_keeps_previous_draft(self):
        workspace=self.service.sessions[self.s["id"]]["workspace"]
        with sqlite3.connect(workspace) as db:db.execute("CREATE TRIGGER test_fail BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT,'test IO failure'); END")
        self.assertError("WORKSPACE_IO",lambda:self.command("setAttributes",fids=["1"],values={"name":"不应生效"}))
        with sqlite3.connect(workspace) as db:db.execute("DROP TRIGGER test_fail")
        self.assertEqual(self.rows()[0]["properties"]["name"],"测试要素1");self.assertFalse(self.s["dirty"])

    def test_15_effective_paging_deleted_and_new(self):
        self.command("delete",fids=["1"])
        self.command("create",properties={"name":"新面","area":"10"},geometry=self.sourceRows(["2"])[0]["displayGeometry"],inputCRS="EPSG:4326")
        self.assertEqual([x["id"] for x in self.call("page",page=0,pageSize=2)["rows"]],["2","3"])
        page=self.call("page",page=1,pageSize=2);self.assertEqual(page["rows"][0]["id"],"4");self.assertTrue(page["rows"][1]["id"].startswith("temp:"))
        self.assertEqual(self.call("page",page=99,pageSize=2)["rows"],[])
    def test_16_z_geometry_attrs_preserved(self):
        self.s=self.open("points_z");before=self.rows()[0]["wkbHex"]
        self.command("setAttributes",fids=["1"],values={"name":"只改属性"});self.commit()
        after=self.sourceRows(layer="points_z")[0]["wkbHex"];self.assertEqual(before,after)
        self.assertError("CAPABILITY_DENIED",lambda:self.command("transform",fids=["1"],method="move",params={"dx":1,"dy":1}))
    def test_17_source_lease_shared(self):
        second=self.open();self.assertEqual(second["id"],self.s["id"])
        self.assertError("SOURCE_LEASED",lambda:self.open(owner="other"))
    def test_18_close_requires_explicit_discard(self):
        self.command("setAttributes",fids=["1"],values={"note":"未保存"})
        self.assertError("UNSAVED_CHANGES",lambda:self.call("close"))
        self.call("close",discard=True);self.assertIsNone(self.sourceRows()[0]["properties"]["note"])
    def test_19_calculation_preview_group_undo(self):
        r=self.command("calculate",fids=["1","2"],field="area",expression='round(field("area") * 1.1, 3)',previewOnly=True)
        self.assertEqual(len(r["preview"]),2);self.assertFalse(self.s["dirty"])
        self.command("calculate",fids=["1","2"],field="area",expression='round(field("area") * 1.1, 3)')
        self.assertEqual(self.s["undo"],1);self.call("undo");self.assertFalse(self.s["dirty"])
    def test_20_expression_and_source_security(self):
        for expr in ['__import__("os")','field("name").upper()','[x for x in [1]]','2**100000']:
            self.assertError("EXPRESSION_INVALID",lambda:self.command("calculate",fids=["1"],field="area",expression=expr))
        self.assertError("INVALID_FID",lambda:self.command("delete",fids=["1 OR 1=1"]))
        self.assertError("SOURCE_DENIED",lambda:self.service.dispatch("owner","test-user","/api/edit/open",{"path":str(self.source.with_suffix(".gdb")),"layer":"x","documentId":"d","acknowledgeWrite":True}))
    def test_21_rotate_scale_hole_preserved(self):
        before=self.rows(["4"])[0];self.assertEqual(len(before["geometry"]["coordinates"]),2)
        self.command("transform",fids=["4"],method="rotate",params={"angle":30})
        self.command("transform",fids=["4"],method="scale",params={"scale":1.25})
        after=self.rows(["4"])[0];self.assertEqual(len(after["geometry"]["coordinates"]),2);self.commit()
    def test_22_empty_commit_and_protocol_version(self):
        self.assertError("NOT_DIRTY",lambda:self.call("plan"))
        with self.assertRaises(core.CoreError) as cm:core.call("edit_info",schemaVersion=2,path=str(self.source),layer="parcels")
        self.assertEqual(cm.exception.code,"PROTOCOL_VERSION")
    def test_23_commit_idempotency_native(self):
        self.command("setAttributes",fids=["1"],values={"name":"已提交"})
        p=self.call("plan")["plan"];before_hash=hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.call("execute",commitId=p["commitId"],planHash=p["planHash"])
        saved_hash=hashlib.sha256(self.source.read_bytes()).hexdigest()
        again=self.call("commit-status")
        self.assertEqual(again["durability"],"COMMITTED");self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(),saved_hash)
        self.assertNotEqual(before_hash,saved_hash);self.assertEqual(self.sourceRows()[0]["properties"]["name"],"已提交")

    def test_24_conflict_rebase_mine(self):
        self.command("setAttributes",fids=["1"],values={"name":"我的"})
        before=self.sourceRows()[0];after=copy.deepcopy(before);after["properties"]["note"]="外部备注"
        core.call("edit_commit",schemaVersion=1,path=str(self.source),layer="parcels",commitId=uuid.uuid4().hex,planHash="f"*64,schema=core.call("edit_info",schemaVersion=1,path=str(self.source),layer="parcels")["schema"],changes=[{"before":before,"after":after}])
        self.assertError("SOURCE_CONFLICT",lambda:self.call("plan"))
        self.s=self.call("snapshot")["session"]
        self.call("resolve",fids=["1"],choice="mine");self.commit()
        current=self.sourceRows()[0]["properties"];self.assertEqual(current["name"],"我的");self.assertEqual(current["note"],"外部备注")


    def test_25_vertex_preserves_other_source_vertices_and_hole(self):
        before=self.rows(["4"])[0];p=before["displayGeometry"]["coordinates"][0][0]
        self.command("editVertices",fids=["4"],edits=[{"path":[0,0],"coordinate":[p[0]-.00001,p[1]-.00001]}])
        after=self.rows(["4"])[0]
        self.assertEqual(before["geometry"]["coordinates"][1],after["geometry"]["coordinates"][1])
        self.assertEqual(before["geometry"]["coordinates"][0][1:4],after["geometry"]["coordinates"][0][1:4])
        self.assertEqual(after["geometry"]["coordinates"][0][0],after["geometry"]["coordinates"][0][-1])
        self.assertNotEqual(before["wkbHex"],after["wkbHex"])
        self.call("undo");self.assertEqual(self.rows(["4"])[0]["wkbHex"],before["wkbHex"])
        self.call("redo");self.commit();self.assertEqual(self.sourceRows(["4"])[0]["wkbHex"],after["wkbHex"])
    def test_26_native_transaction_rolls_back_earlier_row_on_failure(self):
        first,second=self.sourceRows(["1","2"]);a=copy.deepcopy(first);a["properties"]["name"]="必须回滚"
        b=copy.deepcopy(second);b["properties"]["name"]=None
        with core.write_source(str(self.source)):
            with self.assertRaises(core.CoreError):
                core.call("edit_commit",schemaVersion=1,path=str(self.source),layer="parcels",commitId=uuid.uuid4().hex,planHash="d"*64,schema=core.call("edit_info",schemaVersion=1,path=str(self.source),layer="parcels")["schema"],changes=[{"before":first,"after":a},{"before":second,"after":b}])
        self.assertEqual(self.sourceRows()[0]["properties"]["name"],first["properties"]["name"])
    def test_27_more_than_500_source_rows_and_cross_page_selection(self):
        self.s=self.open("many_records")
        self.assertEqual(self.s["info"]["count"],1205)
        page=self.call("page",page=12,pageSize=100);self.assertEqual(page["count"],1205)
        self.assertEqual([x["id"] for x in page["rows"]],["1201","1202","1203","1204","1205"])
        self.command("setAttributes",fids=["1","1001"],values={"note":"跨页修改"})
        selected=self.call("page",page=0,pageSize=100,selectedFids=["1","1001"])
        self.assertEqual(selected["count"],2);self.assertEqual([x["id"] for x in selected["rows"]],["1","1001"])
        self.assertTrue(all(x["properties"]["note"]=="跨页修改" for x in selected["rows"]))
        self.call("undo");self.assertFalse(self.s["dirty"])
    def test_28_crs_and_params_validation(self):
        for params,code in [({"dx":1,"dy":1,"operationCRS":"https://example.com/crs"},"CRS_INVALID"), ({"dx":1,"dy":1,"unknown":"value"},"INVALID_PARAMETER")]:
            self.assertError(code,lambda:self.command("transform",fids=["1"],method="move",params=params))
        self.assertFalse(self.s["dirty"])
    def test_29_receipt_not_registered_as_public_gpkg_content(self):
        import sqlite3
        self.command("setAttributes",fids=["1"],values={"note":"回执测试"});self.commit()
        with sqlite3.connect(self.source) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM zgw_edit_receipts").fetchone()[0],1)
            self.assertEqual(db.execute("SELECT count(*) FROM gpkg_contents WHERE table_name='zgw_edit_receipts'").fetchone()[0],0)
            result = json.loads(db.execute("SELECT result FROM zgw_edit_receipts").fetchone()[0])
            self.assertEqual(result["commitEngine"], "QGIS C++")

    def test_qgis_geopackage_readback_failure_rolls_back_rows_and_receipt(self):
        with sqlite3.connect(self.source) as db, db:
            db.execute("""CREATE TRIGGER rewrite_test_name AFTER UPDATE OF name ON parcels
                          WHEN NEW.fid = 2 AND NEW.name = 'edit-two'
                          BEGIN UPDATE parcels SET name = 'external-rewrite' WHERE fid = NEW.fid; END""")
        original = self.sourceRows(["1", "2"])
        self.command("setAttributes", fids=["1"], values={"name": "edit-one"})
        self.command("setAttributes", fids=["2"], values={"name": "edit-two"})
        self.assertError("READBACK_FAILED", self.commit)
        self.assertEqual(self.sourceRows(["1", "2"]), original)
        with sqlite3.connect(self.source) as db:
            self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='zgw_edit_receipts'").fetchone())
        current = self.call("snapshot")["session"]
        self.assertEqual(current["state"], "dirty")

    def test_qgis_geopackage_commit_status_recovers_lost_acknowledgement(self):
        from unittest.mock import patch
        self.command("setAttributes", fids=["1"], values={"name": "already-committed"})
        plan = self.call("plan")["plan"]
        actual_call = editor.QGIS_EDITOR.call

        def lost_reply(operation, **options):
            result = actual_call(operation, **options)
            if operation == "file_gpkg_commit":
                raise editor.SourceError("QGIS_EDIT_UNAVAILABLE", "test lost the commit acknowledgement")
            return result

        with patch.object(editor.QGIS_EDITOR, "call", side_effect=lost_reply):
            self.assertError("COMMIT_UNKNOWN", lambda: self.call(
                "execute", commitId=plan["commitId"], planHash=plan["planHash"]))
        status = self.call("commit-status")
        self.assertEqual((status["durability"], status["commitEngine"]), ("COMMITTED", "QGIS C++"))
        self.assertEqual(self.sourceRows()[0]["properties"]["name"], "already-committed")
    def test_30_source_write_gate_drains_readers(self):
        import threading,time
        entered=threading.Event();release=threading.Event();writer=threading.Event()
        original=core._call_unleased;original_release=core.release_dataset;errors=[]
        def read(*args,**kwargs):
            entered.set();release.wait(3);return {"ok":True}
        def reader():
            try:core.call("test_read",path=str(self.source))
            except Exception as e:errors.append(e)
        def write():
            try:
                with core.write_source(str(self.source)):writer.set()
            except Exception as e:errors.append(e)
        core._call_unleased=read;core.release_dataset=lambda path,**kwargs:None
        try:
            r=threading.Thread(target=reader);r.start();self.assertTrue(entered.wait(1))
            w=threading.Thread(target=write);w.start()
            for _ in range(100):
                if core.SOURCE_WRITES:break
                time.sleep(.005)
            self.assertFalse(writer.is_set())
            with self.assertRaises(core.CoreError):core.call("test_read",path=str(self.source))
            release.set();r.join(3);w.join(3);self.assertTrue(writer.is_set());self.assertEqual(errors,[])
        finally:release.set();core._call_unleased=original;core.release_dataset=original_release

    def test_queued_tile_does_not_hold_the_source_write_gate(self):
        import threading
        from queue import Queue
        from unittest.mock import patch

        queued = threading.Event()
        finished = threading.Event()
        outcomes = []

        class WaitingPool(Queue):
            def get(self, *args, **kwargs):
                queued.set()
                return super().get(*args, **kwargs)

        def read_tile():
            try:
                core.call("tile", path=str(self.source))
            except core.CoreBusy as failure:
                outcomes.append(failure)
            finally:
                finished.set()

        pool = WaitingPool()
        with patch.object(core, "TILE_AVAILABLE", pool):
            read = threading.Thread(target=read_tile, daemon=True)
            read.start()
            self.assertTrue(queued.wait(2))
            with core.write_source(self.source, timeout=0.5):
                pool.put(object())
                self.assertTrue(finished.wait(1))
            read.join(1)
        self.assertEqual(len(outcomes), 1)

    def test_31_commit_preserves_owned_tokens_and_refreshes_metadata(self):
        token="qa-token";core.SOURCES[("owner",token)]=(str(self.source),"parcels")
        core.STYLE_TOKENS[("owner",token)]={"field":"category","values":("住宅","耕地"),"mode":"category"}
        self.command("transform",fids=["1"],method="move",params={"dx":1000,"dy":0});self.commit()
        self.assertEqual(core.lookup("owner",token),(str(self.source),"parcels"))
        fresh=self.call("refresh-source",token=token)
        self.assertNotEqual(fresh["id"],token);self.assertEqual(fresh["count"],4)
        self.assertIn("bounds",fresh["layer"])
        self.assertEqual(core.STYLE_TOKENS[("owner",fresh["id"])],core.STYLE_TOKENS[("owner",token)])


    def test_32_readonly_inspection_does_not_accumulate_session_baseline(self):
        self.rows(["1","2","3","4"])
        session=self.service.sessions[self.s["id"]];self.assertNotIn("data",session)
        with sqlite3.connect(session["workspace"]) as db:self.assertEqual(db.execute("SELECT count(*) FROM records WHERE unit=?",(self.s["id"],)).fetchone()[0],0)
        self.command("setAttributes",fids=["1"],values={"name":"读取后修改"})
        with sqlite3.connect(session["workspace"]) as db:self.assertEqual(db.execute("SELECT count(*) FROM records WHERE unit=?",(self.s["id"],)).fetchone()[0],1)
    def test_33_calculation_error_cannot_partially_apply_group(self):
        self.assertError("EXPRESSION_FAILED",lambda:self.command("calculate",fids=["1","2"],field="area",expression='field("area") / (field("area") - 10002.125)'))
        self.assertFalse(self.s["dirty"]);self.assertEqual(self.s["undo"],0)
    def test_34_invalid_vertex_does_not_change_draft(self):
        before=self.rows()[0]["wkbHex"]
        with self.assertRaises(editor.EditError):self.command("editVertices",fids=["1"],edits=[{"path":[99,0],"coordinate":[119.944,31.945]}])
        self.assertFalse(self.s["dirty"]);self.assertEqual(self.rows()[0]["wkbHex"],before)


    def test_35_actual_geometry_z_rejected_even_when_layer_declared_2d(self):
        geometry=copy.deepcopy(self.rows()[0]["displayGeometry"])
        for ring in geometry["coordinates"]:
            for coordinate in ring:coordinate.append(123.456)
        with self.assertRaises(editor.EditError) as cm:
            self.command("create",properties={"name":"禁止降维","area":"1"},geometry=geometry,inputCRS="EPSG:4326")
        self.assertEqual(cm.exception.code,"CAPABILITY_DENIED");self.assertFalse(self.s["dirty"])
    def test_36_operation_crs_must_be_projected(self):
        with self.assertRaises(editor.EditError) as cm:
            self.command("transform",fids=["1"],method="rotate",params={"angle":1,"operationCRS":"EPSG:4326"})
        self.assertEqual(cm.exception.code,"CRS_UNIT_MISMATCH");self.assertFalse(self.s["dirty"])

    def test_37_native_map_history_crosses_layers(self):
        a=self.s
        self.command("setAttributes",fids=["1"],values={"name":"面先改"})
        a=self.s;self.s=self.open("observations")
        self.command("setAttributes",fids=["1"],values={"name":"表后改"})
        b=self.s;self.s=a
        self.call("undo")
        out=self.service.dispatch("owner","test-user","/api/edit/records",{"sessionId":b["id"],"fids":["1"]})
        self.assertEqual(out["rows"][0]["properties"]["name"],"测试要素1")
        self.assertEqual(self.rows()[0]["properties"]["name"],"面先改")
    def test_38_invalid_request_does_not_destroy_native_owner(self):
        self.command("setAttributes",fids=["1"],values={"name":"应保留"})
        pid=core.CONTROL_WORKERS[0].proc.pid
        self.assertError("VALIDATION_FAILED",lambda:self.command("setAttributes",fids=["1"],values={"area":"bad"}))
        self.assertEqual(core.CONTROL_WORKERS[0].proc.pid,pid)
        self.assertEqual(self.rows()[0]["properties"]["name"],"应保留")
    def test_39_release_source_keeps_edit_owner_alive(self):
        self.command("setAttributes",fids=["1"],values={"name":"保留工作区"})
        pid=core.CONTROL_WORKERS[0].proc.pid
        core.release_dataset(str(self.source),keep_registrations=True)
        self.assertEqual(core.CONTROL_WORKERS[0].proc.pid,pid)
        self.assertEqual(self.rows()[0]["properties"]["name"],"保留工作区")
    def test_40_more_than_500_changes_one_save(self):
        self.s=self.open("many_records")
        ids=[str(i) for i in range(1,1206)]
        self.command("setAttributes",fids=ids,values={"note":"整批1205条"})
        self.assertEqual(self.s["counts"]["modified"],1205)
        self.assertEqual(self.s["undo"],1)
        self.commit()
        current=self.sourceRows(["1","601","1205"],layer="many_records")
        self.assertTrue(all(r["properties"]["note"]=="整批1205条" for r in current))
        self.assertFalse(self.s["dirty"])
    def test_41_more_than_200_undo_steps(self):
        for i in range(225):self.command("setAttributes",fids=["1"],values={"note":"步骤"+str(i)})
        self.assertEqual(self.s["undo"],225)
        for i in range(225):self.call("undo")
        self.assertFalse(self.s["dirty"]);self.assertEqual(self.s["redo"],225)
        self.call("redo");self.assertEqual(self.rows()[0]["properties"]["note"],"步骤0")
    def test_42_new_polygon_vertex_before_source_save(self):
        shape=copy.deepcopy(self.rows()[0]["displayGeometry"])
        result=self.command("create",properties={"name":"临时面","area":"1"},geometry=shape,inputCRS="EPSG:4326")
        key=result["changedFids"][0]
        win=self.call("vertices-window",fid=key,bbox=[-180,-90,180,90],limit=1000)
        self.assertEqual(len(win["paths"]),5)
        p=win["paths"][0];xy=p["coordinate"]
        before=self.rows([key])[0]["wkbHex"]
        self.command("editVertices",fids=[key],edits=[{"path":p["path"],"coordinate":[xy[0]-.00001,xy[1]-.00001]}])
        self.assertNotEqual(before,self.rows([key])[0]["wkbHex"])
        self.assertEqual(len(self.sourceRows(["1"])),1);self.assertEqual(self.sourceRows(["1"])[0]["properties"]["name"],"测试要素1")
        self.call("undo");self.assertEqual(before,self.rows([key])[0]["wkbHex"])
        self.call("redo");result=self.commit();self.assertIn(key,result["idMap"])
    def test_43_owner_crash_recovers_native_journal(self):
        self.command("setAttributes",fids=["1"],values={"name":"崩溃恢复"})
        core.CONTROL_WORKERS[0].kill()
        fresh=editor.EditorService(self.temp/"drafts");s=self.open(service=fresh,recover=True)
        out=fresh.dispatch("owner","test-user","/api/edit/records",{"sessionId":s["id"],"fids":["1"]})
        self.assertEqual(out["rows"][0]["properties"]["name"],"崩溃恢复")
        self.assertEqual(s["undo"],1)
    def test_44_cancel_before_command_keeps_owner_and_state(self):
        import threading
        signal=threading.Event();signal.set()
        s=self.service.sessions[self.s["id"]]
        with self.assertRaises(core.CoreError) as cm:core.edit_call("editcore_command",cancel=signal,schemaVersion=3,workspace=s["workspace"],principal=s["principal"],owner=s["owner"],sessionId=s["id"],requestId=uuid.uuid4().hex,revision=0,commandId=uuid.uuid4().hex,operation="delete",fids=["1"])
        self.assertEqual(cm.exception.code,"EDIT_CANCELLED")
        self.assertFalse(self.call("snapshot")["session"]["dirty"])
    def test_45_changes_expose_baseline_and_current_values(self):
        self.command("setAttributes",fids=["1"],values={"name":"第一次"})
        self.command("setAttributes",fids=["1"],values={"name":"第二次"})
        change=self.call("snapshot")["changes"][0]
        value=next(v for v in change["values"] if v["field"]=="name")
        self.assertEqual(value["before"],"测试要素1");self.assertEqual(value["after"],"第二次")
        self.assertNotIn("wkbHex",change["row"])
    def test_46_legacy_protected_draft_import_and_archive(self):
        s=self.service.sessions[self.s["id"]];before=self.rows()[0];after=copy.deepcopy(before);after["properties"]["name"]="旧草稿"
        legacy={"version":1,"principal":"test-user","path":str(self.source),"layer":"parcels","info":self.s["info"],"data":{"revision":1,"state":"dirty","base":{"1":before},"deltas":{"1":after},"undo":[{"label":"旧属性修改","before":{"1":{"present":False,"value":None}},"after":{"1":{"present":True,"value":after}}}],"redo":[],"history":[],"requests":{},"plan":None}}
        file=self.service._file(s);file.write_bytes(editor.layer_sources._protected(json.dumps(legacy,ensure_ascii=False).encode()))
        original=file.read_bytes()
        fresh=editor.EditorService(self.temp/"drafts");state=self.open(service=fresh,recover=True)
        result=fresh.dispatch("owner","test-user","/api/edit/records",{"sessionId":state["id"],"fids":["1"]})
        self.assertEqual(result["rows"][0]["properties"]["name"],"旧草稿");self.assertFalse(file.exists())
        archive=next(file.parent.glob("*.imported-v3"));self.assertEqual(archive.read_bytes(),original)
        self.assertEqual(state["undo"],1)

    def test_47_change_list_pages_all_pending_rows(self):
        self.s=self.open("many_records");self.command("setAttributes",fids=[str(i) for i in range(1,1206)],values={"note":"全部页"})
        seen=[];offset=0
        while True:
            result=self.call("snapshot",offset=offset,limit=200);self.assertEqual(result["totalChanges"],1205)
            seen.extend(x["fid"] for x in result["changes"])
            if not result["hasMore"]:break
            offset+=200
        self.assertEqual(len(set(seen)),1205)
    def test_48_inspection_does_not_persist_source_row_blobs(self):
        session=self.service.sessions[self.s["id"]]
        with sqlite3.connect(session["workspace"]) as db:before=db.execute("SELECT count(*) FROM blobs").fetchone()[0]
        self.rows(["1","2","3","4"])
        self.call("vertices-window",fid="1",bbox=[-180,-90,180,90],limit=1000)
        with sqlite3.connect(session["workspace"]) as db:self.assertEqual(db.execute("SELECT count(*) FROM blobs").fetchone()[0],before)
    def test_49_viewport_overlay_hides_original_and_uses_effective_geometry(self):
        self.command("transform",fids=["1"],method="move",params={"dx":10,"dy":0})
        view=self.call("overlay",bbox=[119,31,121,33],limit=1000,tolerance=0)
        self.assertEqual(len(view["changes"]),1);item=view["changes"][0]
        self.assertTrue(item["hideSource"]);self.assertEqual(item["fid"],"1")
        actual=item["row"]["displayGeometry"];expected=self.rows()[0]["displayGeometry"]
        self.assertEqual(actual["type"],expected["type"])
        self.assertEqual({tuple(x) for x in actual["coordinates"][0]},{tuple(x) for x in expected["coordinates"][0]})
        self.call("undo");self.assertEqual(self.call("overlay",bbox=[119,31,121,33],limit=1000)["changes"],[])

    def test_geometry_command_returns_the_confirmed_viewport_change(self):
        viewport = {"bbox": [119, 31, 121, 33], "tolerance": 0}
        before = self.rows()[0]["displayGeometry"]
        x, y = before["coordinates"][0][1]
        edits = [{"path": [0, 1], "coordinate": [x + .000001, y + .000001]}]
        base_revision = self.s["revision"]
        identifier = uuid.uuid4().hex
        request = {"commandId": identifier, "operation": "editVertices", "fids": ["1"], "edits": edits}
        edited = self.call("command", **request, displayViewport=viewport)
        patch = edited["displayPatch"]
        self.assertEqual(edited["editEngine"], "QGIS C++")
        self.assertEqual(patch["baseRevision"], base_revision)
        self.assertEqual(patch["fid"], "1")
        self.assertTrue(patch["change"]["hideSource"])
        self.assertEqual(self.call("overlay", **viewport)["changes"], [patch["change"]])
        replay = self.call("command", **request, displayViewport={"bbox": [0, 0, 1, 1]})
        self.assertTrue(replay["duplicate"])
        self.assertEqual(self.s["revision"], base_revision + 1)
        self.call("undo")
        elsewhere = self.call("command", **{**request, "commandId": uuid.uuid4().hex},
                              displayViewport={"bbox": [0, 0, 1, 1]})
        self.assertIsNone(elsewhere["displayPatch"]["change"])
        original = self.rows()[0]["displayGeometry"]
        created = self.command("create", properties={"name": "显示增量", "area": "1", "category": "耕地"},
                               geometry=original, inputCRS="EPSG:4326", displayViewport=viewport)
        fid = created["changedFids"][0]
        selection = created["displayPatch"]["selection"]
        self.assertEqual(selection["fid"], fid)
        self.assertEqual(selection["displayGeometry"], self.rows([fid])[0]["displayGeometry"])
        self.assertEqual(created["displayPatch"]["change"], next(
            item for item in self.call("overlay", **viewport)["changes"] if item["fid"] == fid))

    def test_50_attribute_history_shares_one_immutable_geometry(self):
        for i in range(20):self.command("setAttributes",fids=["1"],values={"note":"共享几何"+str(i)})
        session=self.service.sessions[self.s["id"]];raw=self.rows()[0]["wkbHex"].encode()
        with sqlite3.connect(session["workspace"]) as db:encrypted=[r[0] for r in db.execute("SELECT data FROM blobs")]
        values=[editor.layer_sources._protected(value,True) for value in encrypted]
        self.assertEqual(values.count(raw),1)
        jsonrows=[json.loads(v) for v in values if v.startswith(b"{")]
        self.assertTrue(all("geometryRef" in v and "wkbHex" not in v for v in jsonrows))
    def test_51_sqlite_table_source_uses_same_edit_core(self):
        source=self.temp/"source.sqlite"
        with sqlite3.connect(source) as db:
            db.execute("CREATE TABLE records(fid INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,note TEXT)")
            db.execute("INSERT INTO records(name,note) VALUES('SQLite测试',NULL)")
        self.s=self.service.dispatch("owner","test-user","/api/edit/open",{"path":str(source),"layer":"records","documentId":"doc-a"})["session"]
        self.assertEqual(self.s["info"]["driver"],"SQLite")
        self.command("setAttributes",fids=["1"],values={"name":"同一核心修改"})
        self.commit()
        with sqlite3.connect(source) as db:self.assertEqual(db.execute("SELECT name FROM records WHERE fid=1").fetchone()[0],"同一核心修改")

    def test_52_source_generated_field_is_readonly_and_recomputed(self):
        source=self.temp/"generated.sqlite"
        with sqlite3.connect(source) as db:
            db.execute("CREATE TABLE records(fid INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,value INTEGER NOT NULL,doubled INTEGER GENERATED ALWAYS AS(value*2) STORED)")
            db.execute("INSERT INTO records(name,value) VALUES('自动字段',4)")
        self.s=self.service.dispatch("owner","test-user","/api/edit/open",{"path":str(source),"layer":"records","documentId":"doc-a"})["session"]
        generated=next(f for f in self.s["schema"] if f["name"]=="doubled")
        self.assertTrue(generated["readonly"])
        self.assertError("FIELD_READONLY",lambda:self.command("setAttributes",fids=["1"],values={"doubled":99}))
        self.command("setAttributes",fids=["1"],values={"value":7});self.commit()
        with sqlite3.connect(source) as db:self.assertEqual(db.execute("SELECT value,doubled FROM records").fetchone(),(7,14))

    def test_53_noop_remembers_request_without_an_undo_step_or_baseline(self):
        identifier=uuid.uuid4().hex
        out=self.call("command",commandId=identifier,operation="setAttributes",fids=["1"],values={"name":"测试要素1"})
        self.assertTrue(out["unchanged"]);self.assertEqual(self.s["undo"],0)
        self.assertError("IDEMPOTENCY_MISMATCH",lambda:self.call("command",commandId=identifier,operation="setAttributes",fids=["1"],values={"name":"不能重用"}))
        workspace=self.service.sessions[self.s["id"]]["workspace"]
        with sqlite3.connect(workspace) as db:self.assertEqual(db.execute("SELECT count(*) FROM records WHERE unit=?",(self.s["id"],)).fetchone()[0],0)

if __name__=="__main__":unittest.main(verbosity=2)
