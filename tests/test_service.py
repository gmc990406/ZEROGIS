"""WebGIS Studio local Python service smoke/regression tests."""
import http.cookiejar
import importlib.util
import json
import time
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from asset_contract import unversion_assets
from pathlib import Path
from http.server import ThreadingHTTPServer

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("geostudio_service",ROOT/"server"/"main.py")
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class TestGISService(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server=ThreadingHTTPServer(("127.0.0.1",0),mod.App)
        mod.PORT=cls.server.server_address[1]
        cls.root="http://127.0.0.1:"+str(mod.PORT)
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def client(self):
        jar=http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    def request(self,client,path,method="GET",payload=None,headers=None):
        data=json.dumps(payload).encode() if payload is not None else None
        h={"Accept":"application/json",**(headers or {})}
        if data is not None:h["Content-Type"]="application/json"
        req=urllib.request.Request(self.root+path,method=method,data=data,headers=h)
        try:
            with client.open(req,timeout=6) as res:
                body=res.read()
                return res.status,json.loads(body) if res.headers.get_content_type()=="application/json" else body
        except urllib.error.HTTPError as e:
            return e.code,json.loads(e.read())

    def auth(self):
        c=self.client()
        code,r=self.request(c,"/api/login","POST",{"username":"admin","password":"123456"})
        self.assertEqual(code,200)
        return c,r["csrf"]

    def test_01_health_and_static(self):
        c=self.client()
        code,r=self.request(c,"/api/health")
        self.assertEqual(code,200)
        self.assertTrue(r["ok"])
        for path in ("/","/app.js","/style.css","/workstation-v02.js","/workstation-v02.css","/vendor/maplibre-gl.js"):
            code,_=self.request(c,path)
            self.assertEqual(code,200,path)

    def test_02_wrong_password_and_anonymous(self):
        c=self.client()
        code,_=self.request(c,"/api/layers")
        self.assertEqual(code,401)
        code,_=self.request(c,"/api/login","POST",{"username":"admin","password":"incorrect"})
        self.assertEqual(code,401)
        code,s=self.request(c,"/api/session")
        self.assertEqual(code,200)
        self.assertFalse(s["authenticated"])

    def test_table_export_rejects_invalid_destination_before_creating_task(self):
        from unittest.mock import patch
        client,csrf=self.auth()
        headers={"X-CSRF-Token":csrf}
        with patch.object(mod.TASKS,"start") as start:
            status,response=self.request(client,"/api/tasks","POST",{
                "kind":"table_export","params":{"parent":"relative-folder","filename":"roads.csv"}
            },headers)
            self.assertEqual(status,400)
            self.assertEqual(response["code"],"DATA_EXPORT_TARGET_INVALID")
            status,_=self.request(client,"/api/tasks","POST",[],headers)
            self.assertEqual(status,400)
            start.assert_not_called()

    def test_tile_read_during_write_has_retryable_conflict(self):
        from unittest.mock import patch
        client,_=self.auth()
        core=mod.gis_core_client
        source=str(ROOT/"tests"/"tile-save-probe.gdb")
        route="/api/gis-v2/tiles/test/0/0/0.pbf"
        self.assertEqual(self.request(self.client(),route)[0],401)
        with patch.object(core,"lookup",return_value=(source,"probe")), \
             patch.object(core,"release_dataset"), \
             patch.object(core,"_call_unleased",wraps=core._call_unleased) as native_calls, \
             patch.object(mod.DIAGNOSTICS,"event",wraps=mod.DIAGNOSTICS.event) as events, \
             core.write_source(source,short_publish=True):
            status,result=self.request(client,route)
            self.assertEqual(status,409)
            self.assertEqual(result["code"],"SOURCE_WRITE_PENDING")
            self.assertFalse(any(call.args[0]=="tile" for call in native_calls.call_args_list))
            self.assertFalse(any(call.args[2]=="HTTP_ERROR" for call in events.call_args_list if len(call.args)>2))
        with patch.object(core,"tile",side_effect=core.CoreError("读取失败")):
            self.assertEqual(self.request(client,route)[0],503)

    def test_03_authenticated_layers_query_and_quality(self):
        c,csrf=self.auth()
        code,layerdata=self.request(c,"/api/layers")
        self.assertEqual(code,200)
        self.assertEqual(len(layerdata["layers"]),4)
        self.assertEqual(sum(len(l["features"]) for l in layerdata["layers"]),52)
        code,q=self.request(c,"/api/query?term=ZD-001")
        self.assertEqual(code,200)
        self.assertGreaterEqual(q["count"],1)
        code,report=self.request(c,"/api/quality")
        self.assertEqual(code,200)
        self.assertEqual(report["checked"],52)
        self.assertEqual(len(report["issues"]),0)
        code,e=self.request(c,"/api/engine")
        self.assertEqual(code,200)
        self.assertIn("尚未连接",e["qgis"])

    def test_04_csrf_logout_and_cookie(self):
        c,csrf=self.auth()
        code,_=self.request(c,"/api/logout","POST",{},headers={"X-CSRF-Token":"incorrect"})
        self.assertEqual(code,403)
        code,_=self.request(c,"/api/logout","POST",{},headers={"X-CSRF-Token":csrf})
        self.assertEqual(code,200)
        code,_=self.request(c,"/api/layers")
        self.assertEqual(code,401)

    def test_05_static_restrictions(self):
        c=self.client()
        for route in ("/server/main.py","/../server/main.py","/web/../server/main.py","/WebGisShell.csproj","/no-such-file.html"):
            code,_=self.request(c,route)
            self.assertEqual(code,404,route)
        code,_=self.request(c,"/api/health",headers={"Host":"untrusted.example"})
        self.assertEqual(code,403)

    def test_06_background_quality_lifecycle(self):
        client,csrf=self.auth()
        token={"X-CSRF-Token":csrf}
        code,r=self.request(client,"/api/tasks","POST",{"kind":"quality"},token)
        self.assertEqual(code,202)
        jid=r["task"]["id"]
        self.assertIn(r["task"]["status"],("queued","running"))
        deadline=time.monotonic()+8
        final=None
        while time.monotonic()<deadline:
            code,r=self.request(client,"/api/tasks/"+jid)
            self.assertEqual(code,200)
            final=r["task"]
            if final["status"] in ("completed","failed","cancelled"):break
            time.sleep(.10)
        self.assertEqual(final["status"],"completed",final)
        self.assertEqual(final["progress"],100)
        self.assertEqual(final["result"]["checked"],52)
        self.assertEqual(final["result"]["passed"],52)
        code,r=self.request(client,"/api/tasks")
        self.assertEqual(code,200)
        self.assertTrue(any(t["id"]==jid for t in r["tasks"]))
        code,r=self.request(client,"/api/tasks/clear","POST",{},token)
        self.assertEqual(code,200)
        self.assertGreaterEqual(r["cleared"],1)

    def test_07_task_validation_isolation_and_cancel(self):
        owner,csrf=self.auth()
        other,other_csrf=self.auth()
        code,_=self.request(owner,"/api/tasks","POST",{"kind":"arbitrary"}, {"X-CSRF-Token":csrf})
        self.assertEqual(code,400)
        code,_=self.request(owner,"/api/tasks","POST",{"kind":"quality"})
        self.assertEqual(code,403)
        code,r=self.request(owner,"/api/tasks","POST",{"kind":"inventory"},{"X-CSRF-Token":csrf})
        self.assertEqual(code,202)
        jid=r["task"]["id"]
        code,_=self.request(other,"/api/tasks/"+jid)
        self.assertEqual(code,404)
        code,_=self.request(other,"/api/tasks/"+jid+"/cancel","POST",{},{"X-CSRF-Token":other_csrf})
        self.assertEqual(code,404)
        code,_=self.request(owner,"/api/tasks/"+jid+"/cancel","POST",{},{"X-CSRF-Token":csrf})
        self.assertEqual(code,200)
        deadline=time.monotonic()+4
        while time.monotonic()<deadline:
            _,r=self.request(owner,"/api/tasks/"+jid)
            if r["task"]["status"] not in ("queued","running"):break
            time.sleep(.05)
        self.assertIn(r["task"]["status"],("cancelled","completed"))
        code,r=self.request(other,"/api/tasks")
        self.assertEqual(code,200)
        self.assertFalse(any(t["id"]==jid for t in r["tasks"]))

    def test_08_map_canvas_and_on_demand_panel_assets(self):
        c=self.client()
        status,html=self.request(c,"/")
        self.assertEqual(status,200)
        self.assertIn(b"/workstation-bottom.js",html)
        self.assertIn(b"/workstation-bottom.css",html)
        self.assertNotIn(b'id="bottom-dock"',html)
        for route in ("/workstation-bottom.js","/workstation-bottom.css"):
            status,data=self.request(c,route)
            self.assertEqual(status,200,route)
            self.assertGreater(len(data),500,route)
        status,css=self.request(c,"/style.css")
        self.assertEqual(status,200)
        self.assertIn(b".map-view.maplibregl-map{background-color:#fff;background-image:none",css)

    def test_09_local_file_browser_requires_login(self):
        owner=self.client()
        code,_=self.request(owner,"/api/fs/list")
        self.assertEqual(code,401)
        code,_=self.request(owner,"/api/fs/open","POST",{"path":"C:\\\\Windows\\\\win.ini"})
        self.assertEqual(code,401)
        c,csrf=self.auth()
        code,r=self.request(c,"/api/fs/list")
        self.assertEqual(code,200)
        self.assertIn("items",r)
        self.assertTrue(r["createAllowed"])
        code,_=self.request(c,"/api/fs/create","POST",
                            {"parent":r["path"],"name":"x.geojson","kind":"geojson"})
        self.assertEqual(code,403)

    def test_10_create_open_and_overwrite_protection(self):
        import uuid
        c,csrf=self.auth()
        _,info=self.request(c,"/api/fs/list")
        name="unit_"+uuid.uuid4().hex[:10]+".geojson"
        payload={"parent":info["workspace"],"name":name,"kind":"geojson"}
        token={"X-CSRF-Token":csrf}
        from pathlib import Path
        f=Path(info["workspace"])/name
        try:
            code,res=self.request(c,"/api/fs/create","POST",payload,token)
            self.assertEqual(code,201,res)
            self.assertTrue(f.exists())
            code,res=self.request(c,"/api/fs/open","POST",{"path":str(f)},token)
            self.assertEqual(code,200,res)
            self.assertEqual(res["count"],0)
            code,res=self.request(c,"/api/fs/create","POST",payload,token)
            self.assertEqual(code,400)
            code,res=self.request(c,"/api/fs/create","POST",
                         {"parent":str(Path(info["workspace"]).parent),"name":"escape.geojson","kind":"geojson"},token)
            self.assertEqual(code,400)
        finally:
            f.unlink(missing_ok=True)

    def test_11_sample_geojson_and_shp(self):
        from pathlib import Path
        c,csrf=self.auth()
        workspace=Path(__file__).resolve().parents[1]/"workspace"
        token={"X-CSRF-Token":csrf}
        for filename,expected in (("本地测试点位.geojson",3),("本地测试宗地.shp",2)):
            self.assertTrue((workspace/filename).exists(),filename)
            code,res=self.request(c,"/api/fs/open","POST",{"path":str(workspace/filename)},token)
            self.assertEqual(code,200,res)
            self.assertEqual(res["count"],expected)

    def test_12_untrusted_path_rejected(self):
        from pathlib import Path
        c,csrf=self.auth()
        token={"X-CSRF-Token":csrf}
        code,res=self.request(c,"/api/fs/open","POST",
                 {"path":str(Path(__file__).resolve().parents[1]/"server"/"main.py")},token)
        self.assertEqual(code,400)
        self.assertIn("不支持",res["error"])

    def test_13_design_system_assets(self):
        c=self.client()
        status,html=self.request(c,"/")
        self.assertEqual(status,200)
        self.assertIn(b"/design-system.css",html)
        self.assertIn(b"/ui-system.js",html)
        for path in ("/design-system.css","/ui-system.js"):
            status,payload=self.request(c,path)
            self.assertEqual(status,200,path)
            self.assertGreater(len(payload),4000)

    def test_14_save_file_api_and_no_overwrite(self):
        import uuid
        from pathlib import Path
        owner,csrf=self.auth()
        _,info=self.request(owner,"/api/fs/list")
        name="saved_"+uuid.uuid4().hex[:10]+".geojson"
        token={"X-CSRF-Token":csrf}
        content={"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[118.75,32.03]},"properties":{"test":True}}]}
        payload={"parent":info["workspace"],"name":name,"content":content}
        dst=Path(info["workspace"])/name
        try:
            code,r=self.request(owner,"/api/fs/save","POST",payload,token)
            self.assertEqual(code,201,r)
            self.assertEqual(r["count"],1)
            code,r=self.request(owner,"/api/fs/open","POST",{"path":str(dst)},token)
            self.assertEqual(code,200,r)
            self.assertEqual(r["count"],1)
            code,_=self.request(owner,"/api/fs/save","POST",payload,token)
            self.assertEqual(code,400)
            content["features"][0]["geometry"]["coordinates"]=[500,100]
            payload["name"]="invalid_"+name
            code,_=self.request(owner,"/api/fs/save","POST",payload,token)
            self.assertEqual(code,400)
        finally:
            dst.unlink(missing_ok=True)

    def test_15_gdal_crs_reprojection(self):
        from pathlib import Path
        source=Path(__file__).resolve().parents[1]/"workspace"/"投影坐标测试宗地.shp"
        self.assertTrue(source.is_file())
        owner,csrf=self.auth()
        code,result=self.request(owner,"/api/fs/open","POST",{"path":str(source)},{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,result)
        self.assertEqual(result["crs"],"EPSG:4326")
        self.assertEqual(result["count"],2)
        point=result["geojson"]["features"][0]["geometry"]["coordinates"][0][0]
        self.assertAlmostEqual(point[0],118.773,places=3)
        self.assertAlmostEqual(point[1],32.053,places=3)

    def test_16_multilayer_geopackage_and_filegdb(self):
        from pathlib import Path
        owner,csrf=self.auth()
        root=Path(__file__).resolve().parents[1]/"workspace"
        for file in ("多图层测试库.gpkg","模拟文件地理数据库.gdb"):
            path=str(root/file)
            code,listing=self.request(owner,"/api/fs/layers?path="+urllib.parse.quote(path,safe=""))
            self.assertEqual(code,200,listing)
            self.assertIn("Parcels",[l["name"] for l in listing["layers"]])
            self.assertIn("ControlPoints",[l["name"] for l in listing["layers"]])
            code,data=self.request(owner,"/api/fs/open","POST",
                 {"path":path,"layer":"ControlPoints"},{"X-CSRF-Token":csrf})
            self.assertEqual(code,200,data)
            self.assertEqual(data["count"],3)

    def test_17_geotiff_preview(self):
        from pathlib import Path
        owner,csrf=self.auth()
        path=str(Path(__file__).resolve().parents[1]/"workspace"/"演示地理影像.tif")
        code,data=self.request(owner,"/api/fs/open","POST",{"path":path},{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,data)
        self.assertEqual(data["kind"],"raster")
        self.assertEqual(len(data["raster"]["bounds"]),2)
        self.assertTrue(data["raster"]["dataUrl"].startswith("data:image/png;base64,"))
        self.assertGreater(len(data["raster"]["dataUrl"]),100)

    def test_18_data_capabilities_browser_and_security(self):
        from pathlib import Path
        owner,csrf=self.auth()
        code,drivers=self.request(owner,"/api/fs/engine")
        self.assertEqual(code,200)
        self.assertTrue(drivers["available"])
        self.assertIn(".gdb",drivers["vector"])
        self.assertIn(".mdb",drivers["vector"])
        self.assertIn(".tif",drivers["raster"])
        code,browser=self.request(owner,"/api/fs/list")
        self.assertEqual(code,200)
        item=next(i for i in browser["items"] if i["name"]=="模拟文件地理数据库.gdb")
        self.assertTrue(item["dataset"])
        self.assertFalse(item["folder"])
        code,_=self.request(self.client(),"/api/fs/layers?path="+urllib.parse.quote(item["path"],safe=""))
        self.assertEqual(code,401)
        status,html=self.request(self.client(),"/")
        self.assertEqual(status,200)
        self.assertIn(b"/interaction-v05.js",html)
        self.assertIn(b"/file-browser-v05.js",html)

    def test_19_spatial_geometry_predicates(self):
        def polygon(x,y):
            return {"type":"Feature","geometry":{"type":"Polygon","coordinates":[[
                [x,y],[x+1,y],[x+1,y+1],[x,y+1],[x,y]
            ]]},"properties":{}}
        targets=[polygon(0,0),polygon(4,4)]
        references=[polygon(0.5,0.5)]
        owner,csrf=self.auth()
        headers={"X-CSRF-Token":csrf}
        code,data=self.request(owner,"/api/select/spatial","POST",
            {"target":targets,"reference":references,"relation":"intersects"},headers)
        self.assertEqual(code,200,data)
        self.assertEqual(data["indices"],[0])
        code,data=self.request(owner,"/api/select/spatial","POST",
            {"target":targets,"reference":references,"relation":"disjoint"},headers)
        self.assertEqual(code,200,data)
        self.assertEqual(data["indices"],[1])
        code,data=self.request(owner,"/api/select/spatial","POST",
            {"target":targets,"reference":references,"relation":"contains"},headers)
        self.assertEqual(code,200,data)
        self.assertEqual(data["indices"],[])  # Reference extends outside target polygon.
        small=[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.75,0.75]},"properties":{}}]
        code,data=self.request(owner,"/api/select/spatial","POST",
            {"target":targets,"reference":small,"relation":"contains"},headers)
        self.assertEqual(code,200,data)
        self.assertEqual(data["indices"],[0])

    def test_20_spatial_selection_auth_and_invalid_relation(self):
        owner,csrf=self.auth()
        payload={"target":[],"reference":[],"relation":"INVALID"}
        code,_=self.request(self.client(),"/api/select/spatial","POST",payload)
        self.assertEqual(code,401)
        code,_=self.request(owner,"/api/select/spatial","POST",payload)
        self.assertEqual(code,403)
        code,body=self.request(owner,"/api/select/spatial","POST",payload,
                     {"X-CSRF-Token":csrf})
        self.assertEqual(code,400)
        self.assertIn("不支持",body["error"])

    def test_21_gis_interaction_assets_and_toolbar_regression(self):
        from pathlib import Path
        root=Path(__file__).resolve().parents[1]/"web"
        raw=(root/"app.js").read_text(encoding="utf-8")
        self.assertNotIn("i===0?'featured'",raw)
        self.assertIn("window.GWSystem?.selectFeature",raw)
        self.assertIn("window.GWSystem?.identifyFeature",raw)
        selection=(root/"ui-system.js").read_text(encoding="utf-8")
        self.assertRegex(selection,r'function setSelected\(items,\{combine="create"[^}]*\}=\{\}\)')
        self.assertIn('async function byLocation()',selection)
        self.assertIn('selectionMode="create"',selection)
        self.assertIn('function selectFeature(layer,feature,event)',selection)
        # Selection must not switch back to Pan on click.
        row=(root/"gis-row-interactions-v06.js").read_text(encoding="utf-8")
        self.assertIn("pointermove",row)
        self.assertIn("selectstart",row)
        scroll=(root/"file-browser-v05.js").read_text(encoding="utf-8")
        self.assertIn('el.addEventListener("wheel"',scroll)
        self.assertIn("pane.scrollTop+=e.deltaY",scroll)
        owner=self.client()
        for path in ("/gis-interactions-v06.css","/gis-row-interactions-v06.js"):
            code,payload=self.request(owner,path)
            self.assertEqual(code,200,path)
            self.assertGreater(len(payload),500,path)

    def test_22_large_real_gdb_is_streamed_not_fully_exported(self):
        from pathlib import Path
        p=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not p.exists():self.skipTest("用户的大型GDB不在本机")
        c,csrf=self.auth()
        code,data=self.request(c,"/api/fs/open","POST",
            {"path":str(p),"layer":"DBZD"},{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,data)
        self.assertTrue(data["stream"])
        self.assertLessEqual(data["shown"],12)
        self.assertTrue(data["bounds"])

    def test_23_real_gdb_viewport_is_bounded(self):
        from pathlib import Path
        p=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not p.exists():self.skipTest("用户的大型GDB不在本机")
        c,csrf=self.auth()
        code,r=self.request(c,"/api/fs/viewport","POST",{
          "path":str(p),"layer":"DBZD","bbox":[118.1,33.8,118.6,34.1],"limit":80
        },{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,r)
        self.assertLessEqual(r["count"],80)
        self.assertGreater(r["count"],0)
        self.assertEqual(len(r["geojson"]["features"]),r["count"])

    def test_24_viewport_access_and_limits(self):
        c,csrf=self.auth()
        payload={"path":str(__import__("pathlib").Path(__file__).resolve().parents[1]/"workspace"/"模拟文件地理数据库.gdb"),
                 "layer":"ControlPoints","bbox":[-180,-90,180,90],"limit":4097}
        code,_=self.request(self.client(),"/api/fs/viewport","POST",payload)
        self.assertEqual(code,401)
        code,_=self.request(c,"/api/fs/viewport","POST",payload)
        self.assertEqual(code,403)
        code,_=self.request(c,"/api/fs/viewport","POST",payload,{"X-CSRF-Token":csrf})
        self.assertEqual(code,400)
        payload["limit"]=100
        code,r=self.request(c,"/api/fs/viewport","POST",payload,{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,r)
        self.assertEqual(r["count"],3)

    def test_25_documents_and_gis_cursors_assets(self):
        owner=self.client()
        code,html=self.request(owner,"/")
        self.assertEqual(code,200)
        for name in ("map-documents-v07.js","maplibre-native.js","v07-experience.css"):
            self.assertIn(name.encode(),html)
            code,payload=self.request(owner,"/"+name)
            self.assertEqual(code,200)
            self.assertGreater(len(payload),1000)
        from pathlib import Path
        ui=(Path(__file__).resolve().parents[1]/"web"/"ui-system.js").read_text(encoding="utf8")
        self.assertIn("docs.create(name)",ui)
        self.assertIn("ensureMapSession",ui)
        self.assertIn("GWViewport?.schedule",ui)
        self.assertIn('case"selectpolygon"',ui)
        self.assertIn('case"selectmode"',ui)

    def test_26_real_gdb_feature_ids_are_unique_and_stable(self):
        import sys
        sys.path.insert(0,str(__import__("pathlib").Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        source=r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb"
        if not __import__("pathlib").Path(source).exists():self.skipTest("真实GDB不可用")
        initial=gdal_stream.open_layer(source,"DBZD")["geojson"]["features"]
        repeated=gdal_stream.open_layer(source,"DBZD")["geojson"]["features"]
        ids=[f["id"] for f in initial]
        self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual(ids,[f["id"] for f in repeated])
        viewport=gdal_stream.viewport(source,"DBZD",[118.1,33.8,118.6,34.1],80)["geojson"]["features"]
        self.assertEqual(len({f["id"] for f in viewport}),len(viewport))

    def test_27_large_nonspatial_gdb_table_is_previewed(self):
        import sys
        sys.path.insert(0,str(__import__("pathlib").Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        source=r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb"
        if not __import__("pathlib").Path(source).exists():self.skipTest("真实GDB不可用")
        layer=gdal_stream.open_layer(source,"DC_DJDCBXX")
        self.assertEqual(layer["kind"],"table")
        self.assertTrue(layer["stream"])
        self.assertLessEqual(layer["shown"],40)
        self.assertGreater(layer["shown"],0)

    def test_28_real_gdb_three_pages_match_600_features(self):
        from pathlib import Path
        import sys
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        source=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not source.exists():self.skipTest("真实大GDB不存在")
        box=[118.1,33.8,118.6,34.1]
        expected=gdal_stream._query(source,"DBZD",600,box)
        after=None;pages=[]
        for i in range(3):
            result=gdal_stream.viewport(source,"DBZD",box,200,after)
            self.assertTrue(result["cursorSupported"])
            self.assertEqual(result["count"],200)
            self.assertTrue(result["possiblyMore"])
            pages+=result["geojson"]["features"]
            after=result["nextCursor"]
        self.assertEqual([f["id"] for f in expected],[f["id"] for f in pages])
        self.assertEqual(len({f["id"] for f in pages}),600)

    def test_29_gdb_cursor_endpoint_rejects_injection_and_returns_next(self):
        from pathlib import Path
        source=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not source.exists():self.skipTest("真实大GDB不存在")
        client,csrf=self.auth()
        payload={"path":str(source),"layer":"DBZD",
                 "bbox":[118.1,33.8,118.6,34.1],"limit":100}
        for bad in (-1,"1 OR 1=1",{},True):
            code,_=self.request(client,"/api/fs/viewport","POST",
                  {**payload,"after":bad},{"X-CSRF-Token":csrf})
            self.assertEqual(code,400,str(bad))
        code,first=self.request(client,"/api/fs/viewport","POST",payload,
                          {"X-CSRF-Token":csrf})
        self.assertEqual(code,200)
        self.assertTrue(first["cursorSupported"])
        payload["after"]=first["nextCursor"]
        code,second=self.request(client,"/api/fs/viewport","POST",payload,
                           {"X-CSRF-Token":csrf})
        self.assertEqual(code,200,second)
        ids1={f["id"] for f in first["geojson"]["features"]}
        ids2={f["id"] for f in second["geojson"]["features"]}
        self.assertTrue(ids1.isdisjoint(ids2))

    def test_30_parallel_viewport_read_threads(self):
        import concurrent.futures,sys
        from pathlib import Path
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        src=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not src.exists():self.skipTest("真实大GDB不存在")
        boxes=[[118.1,33.8,118.3,33.95],[118.3,33.8,118.6,33.95],
               [118.1,33.95,118.6,34.1]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            results=list(executor.map(lambda b:gdal_stream.viewport(src,"DBZD",b,200),boxes))
        self.assertEqual(len(results),3)
        self.assertTrue(all(0<=r["count"]<=200 for r in results))
        self.assertGreater(sum(r["count"] for r in results),200)

    def test_31_concurrent_viewport_frontend_asset(self):
        from pathlib import Path
        js=(Path(__file__).resolve().parents[1]/"web"/"viewport-v08.js").read_text(encoding="utf8")
        for item in ("WORKERS=2","PAGE=250","unlimitedBatches:true","pageFromWorker","pendingTiles",
                     "requestAnimationFrame","nextCursor","queueDraw",
                     "inFlight","controller","AbortController"):
            self.assertIn(item.replace("controller","controllers") if item=="controller" else item,js)


    def test_32_file_checkbox_and_background_worker_assets(self):
        from pathlib import Path
        root=Path(__file__).resolve().parents[1]/"web"
        browser=(root/"file-browser-v05.js").read_text(encoding="utf8")
        styling=(root/"file-browser-v05.css").read_text(encoding="utf8")
        view=(root/"viewport-v08.js").read_text(encoding="utf8")
        worker=(root/"viewport-worker-v09.js").read_text(encoding="utf-8-sig")
        for marker in ("gw-check","gw-all-files","gw-layer-all","refreshFileSelection","data-folder='false'"):
            self.assertIn(marker,browser)
        self.assertIn(".gw-explorer-row.selected .gw-check",styling)
        for marker in ("tileJobs","pendingTiles","_gwCovered","pageFromWorker","WORKERS=2"):
            self.assertIn(marker,view)
        self.assertIn("self.onmessage",worker)
        self.assertIn('credentials:"same-origin"',worker)
        code,content=self.request(self.client(),"/viewport-worker-v09.js")
        self.assertEqual(code,200)
        self.assertGreater(len(content),500)

    def test_33_dynamic_one_percent_source_batch(self):
        import math,sys
        from pathlib import Path
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        source=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not source.exists():self.skipTest("真实GDB不可用")
        total=gdal_stream.feature_count(str(source),"DBZD")
        self.assertGreater(total,25000)
        batch=min(4096,math.ceil(total*.01))
        result=gdal_stream.viewport(source,"DBZD",[118.1,33.8,118.6,34.1],batch)
        self.assertEqual(result["count"],batch)
        self.assertTrue(result["possiblyMore"])


    def test_34_corrupt_attribute_row_does_not_block_gdb(self):
        from pathlib import Path
        import sys
        src=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not src.exists():self.skipTest("真实大型 GDB 不在本机")
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
        import gdal_stream
        response=gdal_stream.open_layer(src,"CBJYQZD")
        self.assertEqual(response["kind"],"polygon")
        self.assertEqual(response["shown"],12)
        self.assertTrue(response["encodingWarning"])
        self.assertEqual(len(response["geojson"]["features"]),12)

    def test_35_source_attribute_paging_auth_and_full_fields(self):
        from pathlib import Path
        src=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
        if not src.exists():self.skipTest("真实大型 GDB 不在本机")
        payload={"path":str(src),"layer":"CBJYQZD","page":0,"pageSize":50}
        anon=self.client()
        code,_=self.request(anon,"/api/fs/attributes","POST",payload)
        self.assertEqual(code,401)
        user,csrf=self.auth()
        code,_=self.request(user,"/api/fs/attributes","POST",payload)
        self.assertEqual(code,403)
        code,first=self.request(user,"/api/fs/attributes","POST",payload,{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,first)
        self.assertEqual(len(first["rows"]),50)
        self.assertGreater(len(first["fields"]),9)
        self.assertEqual(first["page"],0)
        self.assertTrue(first["hasMore"])
        self.assertGreater(first["count"],100000)
        code,second=self.request(user,"/api/fs/attributes","POST",
             {**payload,"page":1},{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,second)
        self.assertEqual(len(second["rows"]),50)
        self.assertNotEqual(first["rows"][0]["id"],second["rows"][0]["id"])
        fids=[second["rows"][0]["id"],first["rows"][0]["id"]]
        selection={"path":str(src),"layer":"CBJYQZD","fids":fids,"epoch":"selected-test-d4e640ef"}
        code,_=self.request(user,"/api/fs/attributes","POST",selection)
        self.assertEqual(code,403)
        code,selected=self.request(user,"/api/fs/attributes","POST",selection,{"X-CSRF-Token":csrf})
        self.assertEqual(code,200,selected)
        self.assertEqual([row["id"] for row in selected["rows"]],fids)
        self.assertEqual(selected["missingFids"],[])
        code,_=self.request(user,"/api/fs/attributes","POST",
             {**payload,"pageSize":10000},{"X-CSRF-Token":csrf})
        self.assertEqual(code,400)

    def test_36_layer_tree_and_attribute_ui_assets(self):
        root=Path(__file__).resolve().parents[1]/"web"
        index=(root/"index.html").read_text(encoding="utf-8")
        browser=(root/"layer-tree-v10.js").read_text(encoding="utf-8-sig")
        table=(root/"attribute-table-v10.js").read_text(encoding="utf-8-sig")
        bottom=(root/"workstation-bottom.js").read_text(encoding="utf-8")
        self.assertIn("GWLayerTree",browser)
        self.assertIn("gw-layer-grip",browser)
        self.assertIn("gw-attr-scroll",table)
        self.assertIn("/api/fs/attributes",table)
        self.assertIn("gw-col-resize",table)
        self.assertNotIn('id="load-demo-left"',index)
        self.assertNotIn('data-bottom="quality"',bottom)
        self.assertNotIn('id="clear-filter"',bottom)
        for name in ("layer-tree-v10.js","attribute-table-v10.js",
                     "layer-tree-v10.css","attribute-table-v10.css"):
            self.assertIn(name,index)
            code,payload=self.request(self.client(),"/"+name)
            self.assertEqual(code,200)
            self.assertGreater(len(payload),200)


    def test_37_global_diagnostics_auth_and_scope(self):
        from unittest.mock import patch
        import os
        client=self.client()
        code,_=self.request(client,"/api/diagnostics/status")
        self.assertEqual(code,401)
        signed,csrf=self.auth()
        code,status=self.request(signed,"/api/diagnostics/status")
        self.assertEqual(code,200)
        self.assertTrue(status["scopeLocked"])
        self.assertIn("web.ui",status["registered"])
        self.assertNotIn("evil.plugin",status["registered"])
        code,_=self.request(signed,"/api/diagnostics/event","POST",
            {"component":"web.ui","level":"INFO","code":"TEST_EVENT","message":"hi"})
        self.assertEqual(code,403)
        headers={"X-CSRF-Token":csrf}
        code,data=self.request(signed,"/api/diagnostics/event","POST",
            {"component":"web.ui","level":"INFO","code":"TEST_EVENT","message":"GIS test"},headers)
        self.assertEqual(code,200)
        self.assertTrue(data["accepted"])
        code,_=self.request(signed,"/api/diagnostics/event","POST",
            {"component":"evil.plugin","level":"INFO","code":"BAD","message":"blocked"},headers)
        self.assertEqual(code,403)
        code,_=self.request(signed,"/api/diagnostics/heartbeat","POST",
            {"component":"python.gdal","active":True},headers)
        self.assertEqual(code,403)
        code,_=self.request(signed,"/api/diagnostics/heartbeat","POST",
            {"component":"web.ui","active":True},headers)
        self.assertEqual(code,200)
        code,status=self.request(signed,"/api/diagnostics/status")
        self.assertEqual(status["heartbeats"]["web.ui"]["status"],"healthy")
        key="5"*64
        with patch.dict(os.environ,{"GEOWORKSPACE_DIAG_KEY":key}):
            code,_=self.request(signed,"/api/diagnostics/desktop/heartbeat","POST",{})
            self.assertEqual(code,403)
            code,data=self.request(self.client(),"/api/diagnostics/desktop/heartbeat","POST",{},
                {"X-GeoWorkspace-Diagnostic-Key":key})
            self.assertEqual(code,200)
            self.assertTrue(data["accepted"])
        code,status=self.request(signed,"/api/diagnostics/status")
        self.assertEqual(status["heartbeats"]["desktop.ui"]["status"],"healthy")

    def test_native_feature_envelope_api_requires_session_csrf_and_owner_token(self):
        sample=ROOT/"workspace"/"多图层测试库.gpkg"
        core=mod.gis_core_client
        if not core.EXE.is_file() or not sample.is_file():
            self.skipTest("Native GIS Core and sample GeoPackage are required")
        path="/api/gis-v2/features/envelopes"
        payload={"token":"not-a-real-token","fids":[1]}
        anonymous=self.client()
        code,_=self.request(anonymous,path,"POST",payload,{"X-CSRF-Token":"invalid"})
        self.assertEqual(code,401)

        client,csrf=self.auth()
        code,_=self.request(client,path,"POST",payload,{"X-CSRF-Token":"invalid"})
        self.assertEqual(code,403)
        processor=next(item for item in client.handlers
                       if isinstance(item,urllib.request.HTTPCookieProcessor))
        owner=next(cookie.value for cookie in processor.cookiejar
                    if cookie.name=="GIS_SESSION")
        registration=core.register(owner,str(sample),"Parcels")
        try:
            request={"token":registration["id"],"fids":[1]}
            code,result=self.request(client,path,"POST",request,{"X-CSRF-Token":csrf})
            self.assertEqual(code,200,result)
            self.assertEqual(result["features"][0]["id"],1)
            other,other_csrf=self.auth()
            code,_=self.request(other,path,"POST",request,{"X-CSRF-Token":other_csrf})
            self.assertEqual(code,400)
        finally:
            core.remove_owner(owner)

    def test_38_diagnostic_assets_and_singleton_script(self):
        from pathlib import Path
        web=Path(__file__).resolve().parents[1]/"web"
        index=unversion_assets((web/"index.html").read_text(encoding="utf-8"))
        js=(web/"diagnostics-v11.js").read_text(encoding="utf-8-sig")
        self.assertIn('src="/diagnostics-v11.js"',index)
        self.assertLess(index.index('src="/diagnostics-v11.js"'),index.index('src="/app.js"'))
        for marker in ("GWDiagnostics","unhandledrejection","HEARTBEAT","/api/diagnostics/",
                       "Object.defineProperty"):
            if marker=="HEARTBEAT":continue
            self.assertIn(marker,js)
        code,body=self.request(self.client(),"/diagnostics-v11.js")
        self.assertEqual(code,200)
        self.assertGreater(len(body),500)

    def test_39_diagnostic_log_query_auth_filter_export(self):
        client=self.client()
        code,_=self.request(client,"/api/diagnostics/logs")
        self.assertEqual(code,401)
        code,_=self.request(client,"/api/diagnostics/export")
        self.assertEqual(code,401)
        user,_=self.auth()
        code,status=self.request(user,"/api/diagnostics/status")
        self.assertEqual(code,200)
        self.assertTrue(status["logDirectory"].endswith("logs"))
        marker="DIAG_QUERY_TEST_"+__import__("uuid").uuid4().hex[:8].upper()
        mod.DIAGNOSTICS.event("web.ui","WARNING",marker,"测试日志查询")
        day=mod.DIAGNOSTICS._valid_day(None)
        query="/api/diagnostics/logs?date="+day+"&level=WARNING&component=web.ui&search="+marker
        code,rows=self.request(user,query)
        self.assertEqual(code,200)
        self.assertEqual(rows["total"],1)
        self.assertEqual(rows["items"][0]["code"],marker)
        self.assertEqual(rows["page"],1)
        code,payload=self.request(user,"/api/diagnostics/export?date="+day)
        self.assertEqual(code,200)
        self.assertIn(marker.encode(),payload)
        for endpoint in ("/api/diagnostics/logs?date=2026-13-45",
                         "/api/diagnostics/export?date=..%2F..%2Fsecret",
                         "/api/diagnostics/logs?page=0",
                         "/api/diagnostics/logs?component=arbitrary.plugin",
                         "/api/diagnostics/logs?size=5000"):
            code,_=self.request(user,endpoint)
            self.assertEqual(code,400,endpoint)

    def test_40_visual_dashboard_assets_and_single_authority(self):
        root=Path(__file__).resolve().parents[1]
        html=(root/"web"/"index.html").read_text(encoding="utf-8")
        js=(root/"web"/"diagnostic-center-v12.js").read_text(encoding="utf-8-sig")
        css=(root/"web"/"diagnostic-center-v12.css").read_text(encoding="utf-8-sig")
        self.assertIn('id="gw-diag-open"',html)
        self.assertIn('id="gw-diag-status-open"',html)
        self.assertIn('src="/diagnostic-center-v12.js"',html)
        self.assertIn('href="/diagnostic-center-v12.css"',html)
        self.assertIn("/api/diagnostics/logs",js)
        self.assertIn("/api/diagnostics/export",js)
        self.assertIn("GWDiagnosticsPanel",js)
        self.assertNotIn("new Worker(",js)
        self.assertIn(".gw-diag-window",css)
        for asset in ("/diagnostic-center-v12.js","/diagnostic-center-v12.css"):
            code,payload=self.request(self.client(),asset)
            self.assertEqual(code,200)
            self.assertGreater(len(payload),400)

    def test_41_cancelled_viewport_socket_not_critical(self):
        from unittest.mock import patch
        fake=object.__new__(mod.App)
        fake.path="/api/fs/viewport"
        fake.command="POST"
        def abort_response(*args,**kwargs):
            raise ConnectionAbortedError(10053,"Client cancelled request")
        fake._headers=abort_response
        with patch.object(mod.DIAGNOSTICS,"event") as event:
            fake._json(200,{"ok":True})
            event.assert_not_called()
            fake.log_message("%s %s", "GET", "200")
            event.assert_not_called()
        server=object.__new__(mod.DiagnosticHTTPServer)
        with patch.object(mod.DIAGNOSTICS,"event") as event:
            try:raise ConnectionAbortedError(10053,"Client cancelled request")
            except ConnectionAbortedError:server.handle_error(None,None)
            event.assert_not_called()

    def test_42_ui_governance_and_drawing_assets(self):
        web=ROOT/"web"
        page=unversion_assets((web/"index.html").read_text(encoding="utf8"))
        scripts=("ui-governance-v13.js","ui-control-manager-v13.js","draw-preview-v13.js")
        for filename in scripts:
            self.assertIn('src="/'+filename+'"',page)
            status,content=self.request(self.client(),"/"+filename)
            self.assertEqual(status,200)
            self.assertGreater(len(content),200)
        self.assertIn('href="/ui-governance-v13.css"',page)
        self.assertIn('id="gw-theme-switch"',page)
        manager=(web/"ui-governance-v13.js").read_text(encoding="utf-8-sig")
        self.assertIn("class GWControl",manager)
        self.assertIn("class GWTool extends GWControl",manager)
        self.assertIn("class GWCommand extends GWControl",manager)
        self.assertIn('e.preventDefault();',manager)
        self.assertIn("dataset.gwKind",manager)
        preview=(web/"draw-preview-v13.js").read_text(encoding="utf-8-sig")
        for token in ('window.GWLivePreview?.showPath','onMove','redraw','normalize'):
            self.assertIn(token,preview)
        renderer=(web/"app.js").read_text(encoding="utf8")
        self.assertIn("window.GWDrawPreview?.onMove",renderer)
        self.assertIn("window.GWDrawPreview?.finish",renderer)
        self.assertIn("window.GWUI?.invoke",renderer)
        self.assertIn('case"uimanager"',renderer)

    def test_43_white_gis_map_and_chinese_diagnostics(self):
        css=(ROOT/"web"/"ui-governance-v13.css").read_text(encoding="utf-8-sig")
        self.assertIn("#map.maplibregl-map",css)
        self.assertIn("background:#fff!important",css)
        self.assertIn('data-gw-theme="light"',(ROOT/"web"/"theme-day.css").read_text(encoding="utf8"))
        self.assertNotIn('data-gw-theme="light"',css)
        self.assertIn('data-gw-theme="dark"',(ROOT/"web"/"theme-night.css").read_text(encoding="utf8"))
        self.assertNotIn('data-gw-theme="dark"',css)
        diag=(ROOT/"web"/"diagnostic-center-v12.js").read_text(encoding="utf8")
        for module in ("diagnostics.core","python.api","python.gdal","python.tasks",
                       "desktop.ui","desktop.process","web.ui","web.gis"):
            self.assertIn('"'+module+'":',diag)
        self.assertIn("moduleLabel(event.component)",diag)
        guard=(ROOT/"web"/"gis-row-interactions-v06.js").read_text(encoding="utf8")
        self.assertIn("e.target instanceof Element",guard)
        backend=(ROOT/"server"/"main.py").read_text(encoding="utf8")
        self.assertIn('if path=="/api/fs/viewport":return',backend)
        self.assertIn('ConnectionAbortedError',backend)

    def test_44_viewport_epoch_cancel_session_csrf_and_pool_health(self):
        c,csrf=self.auth()
        other,other_csrf=self.auth()
        epoch="testepoch_"+__import__("uuid").uuid4().hex[:16]
        req={"epoch":epoch}
        code,_=self.request(c,"/api/fs/cancel","POST",req)
        self.assertEqual(code,403)
        code,result=self.request(c,"/api/fs/cancel","POST",req,{"X-CSRF-Token":csrf})
        self.assertEqual(code,200)
        self.assertEqual(result["epoch"],epoch)
        status,health=self.request(c,"/api/diagnostics/status")
        self.assertEqual(status,200)
        pool=health["gdalPool"]
        self.assertEqual(pool["totalCapacity"],4)
        self.assertEqual(pool["viewportCapacity"],2)
        code,payload=self.request(c,"/api/fs/viewport","POST",
            {"epoch":epoch,"path":"nonexistent.gdb","layer":"X","bbox":[1,2,3,4]},
            {"X-CSRF-Token":csrf})
        self.assertEqual(code,409)
        self.assertTrue(payload["cancelled"])
        # Owner-bound tombstone: same epoch from another login is not blocked.
        code,payload=self.request(other,"/api/fs/viewport","POST",
            {"epoch":epoch,"path":"nonexistent.gdb","layer":"X","bbox":[1,2,3,4]},
            {"X-CSRF-Token":other_csrf})
        self.assertNotEqual(code,409)
        status,_=self.request(c,"/api/fs/cancel","POST",{"epoch":"../../escape"},
                              {"X-CSRF-Token":csrf})
        self.assertEqual(status,400)

    def test_45_http_attribute_priority_under_busy_viewport_pool(self):
        from unittest.mock import patch
        held=[threading.Event(),threading.Event()]
        release=threading.Event()
        failures=[]
        def occupy(index):
            try:
                with mod.GDAL_WORK.job("viewport","pool-test",
                                       epoch="viewport_hold_"+str(index),wait=2):
                    held[index].set()
                    release.wait(3)
            except Exception as ex:
                failures.append(ex)
        threads=[threading.Thread(target=occupy,args=(i,),daemon=True) for i in range(2)]
        for t in threads:t.start()
        try:
            self.assertTrue(all(event.wait(2) for event in held))
            c,csrf=self.auth()
            source=str((ROOT/"workspace"/"多图层测试库.gpkg").resolve())
            fake={"page":0,"pageSize":50,"count":1,"hasMore":False,
                  "fields":["编号"],"rows":[{"id":"1","properties":{"编号":"A"}}]}
            with patch.object(mod.gdal_stream,"attributes_page",return_value=fake) as call:
                start=time.monotonic()
                status,result=self.request(c,"/api/fs/attributes","POST",
                    {"path":source,"layer":"Parcels","page":0,"pageSize":50,
                     "epoch":"attributes_http_test"},
                    {"X-CSRF-Token":csrf})
                elapsed=time.monotonic()-start
            self.assertEqual(status,200)
            self.assertEqual(result["rows"][0]["id"],"1")
            self.assertLess(elapsed,1.5,"前端属性表不得等待地图后台任务释放槽位")
            self.assertEqual(call.call_count,1)
            self.assertFalse(failures)
        finally:
            release.set()
            for t in threads:t.join(3)
        self.assertEqual(mod.GDAL_WORK.snapshot()["active"],0)


    def test_51_vct_http_auth_schema_owner_and_delivery(self):
        import tempfile,os
        from unittest.mock import patch
        from test_vct_import import point_text
        import task_runtime
        with tempfile.TemporaryDirectory(dir=os.environ.get("ZERO_TEMP_DIR") or None) as folder:
            home=Path(folder)
            source=home/"合同.vct";source.write_text(point_text(),encoding="utf-8")
            with patch.dict(os.environ,{"GW_VCT_IMPORT_DIR":str(home/"imports")}),patch.object(task_runtime,"_HISTORY_DIR",home/"history"):
                anonymous=self.client()
                code,_=self.request(anonymous,"/api/tasks","POST",{"kind":"vct_import","params":{"path":str(source)}})
                self.assertEqual(code,401)
                owner,csrf=self.auth();other,other_csrf=self.auth()
                headers={"X-CSRF-Token":csrf}
                code,_=self.request(owner,"/api/tasks","POST",{"kind":"vct_import","params":{"path":str(source)}})
                self.assertEqual(code,403)
                code,_=self.request(owner,"/api/tasks","POST",{"kind":"vct_import","params":{"path":str(source),"output":"x"}},headers)
                self.assertEqual(code,400)
                code,body=self.request(owner,"/api/tasks","POST",{"kind":"vct_import","params":{"path":str(source)}},headers)
                self.assertEqual(code,202,body);jid=body["task"]["id"]
                deadline=time.monotonic()+20
                while time.monotonic()<deadline:
                    status,reply=self.request(owner,"/api/tasks/"+jid)
                    self.assertEqual(status,200,reply)
                    if reply["task"]["status"] not in ("queued","running"):break
                    time.sleep(.03)
                self.assertEqual(reply["task"]["status"],"completed",reply)
                output=Path(reply["task"]["result"]["path"])
                self.assertTrue(output.is_file())
                code,_=self.request(other,"/api/tasks/"+jid)
                self.assertEqual(code,404)
                code,_=self.request(other,"/api/import/vct/delivery","POST",{"taskId":jid,"commit":False},{"X-CSRF-Token":other_csrf})
                self.assertEqual(code,404)
                code,_=self.request(owner,"/api/import/vct/delivery","POST",{"taskId":jid,"commit":False})
                self.assertEqual(code,403)
                code,body=self.request(owner,"/api/import/vct/delivery","POST",{"taskId":jid,"commit":True},headers)
                self.assertEqual(code,200,body)
                code,body=self.request(owner,"/api/import/vct/delivery","POST",{"taskId":jid,"commit":False},headers)
                self.assertEqual(code,200,body);self.assertTrue(body["retained"])
                self.assertTrue(output.is_file())


if __name__=="__main__":
    unittest.main(verbosity=2)
