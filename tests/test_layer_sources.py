"""Synthetic HTTP protocol fixtures; never use external service credentials."""
from pathlib import Path
import base64,json,os,sqlite3,sys,tempfile,threading,unittest
from contextlib import closing
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import parse_qs,urlsplit
from unittest.mock import patch
ROOT=Path(os.environ.get("GW_TEST_PROJECT",Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(ROOT/"server"))
import gdal_bridge,layer_sources

class LayerSources(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  if not gdal_bridge.available():raise unittest.SkipTest("project GDAL unavailable")
  short=Path(os.environ.get("ZERO_DATA_ROOT",os.environ.get("ZERO_TEMP_DIR",tempfile.gettempdir())))/"temp";short.mkdir(parents=True,exist_ok=True)
  cls.temp=tempfile.TemporaryDirectory(prefix="ls-",dir=short)
  cls.home=Path(cls.temp.name)
  png=cls.home/"tile.png"
  gdal_bridge.run("gdal_create.exe","-q","-of","PNG","-outsize","256","256","-bands","3","-burn","32","-burn","128","-burn","192",str(png),timeout=20)
  cls.png=png.read_bytes();cls.calls=[]
  class Handler(BaseHTTPRequestHandler):
   def do_GET(self):
    u=urlsplit(self.path);q={k.lower():v[0] for k,v in parse_qs(u.query).items()};op=q.get("request","").lower()
    cls.calls.append((u.path,q,self.headers.get("Authorization")))
    if u.path.startswith("/auth") and self.headers.get("Authorization")!="Basic "+base64.b64encode(b"svc:fixture-secret-42").decode():
     self.send_response(401);self.end_headers();return
    if u.path=="/redirect":
     self.send_response(302);self.send_header("Location","/xyz/0/0/0");self.end_headers();return
    if u.path.startswith("/xyz") or op in ("getmap","gettile") or u.path.endswith("/export"):
     data=cls.png;mime="image/png"
    elif u.path=="/arcgis/MapServer":
     data=json.dumps({"mapName":"Fixture ArcGIS","layers":[{"id":0,"name":"影像","subLayerIds":None},{"id":1,"name":"分组","subLayerIds":[0]}]}).encode();mime="application/json"
    elif u.path.startswith("/wmts"):
     matrices="".join(f"<TileMatrix><ows:Identifier>mercator:{z}</ows:Identifier><ScaleDenominator>{559082264.0287178/2**z}</ScaleDenominator><TopLeftCorner>-20037508.342789244 20037508.342789244</TopLeftCorner><TileWidth>256</TileWidth><TileHeight>256</TileHeight><MatrixWidth>{2**z}</MatrixWidth><MatrixHeight>{2**z}</MatrixHeight></TileMatrix>" for z in range(3))
     data=f'<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1"><Contents><Layer><ows:Identifier>ortho</ows:Identifier><ows:Title>正射</ows:Title><Style isDefault="true"><ows:Identifier>default</ows:Identifier></Style><Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>WebMercator</TileMatrixSet></TileMatrixSetLink></Layer><TileMatrixSet><ows:Identifier>WebMercator</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>{matrices}</TileMatrixSet></Contents></Capabilities>'.encode();mime="text/xml"
    elif u.path.startswith("/wfs"):
     base=f"http://127.0.0.1:{self.server.server_port}/wfs"
     if op=="describefeaturetype":
      data=b'<?xml version="1.0"?><xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:gml="http://www.opengis.net/gml" xmlns:test="urn:test" targetNamespace="urn:test" elementFormDefault="qualified"><xsd:import namespace="http://www.opengis.net/gml" schemaLocation="http://schemas.opengis.net/gml/2.1.2/feature.xsd"/><xsd:complexType name="pointsType"><xsd:complexContent><xsd:extension base="gml:AbstractFeatureType"><xsd:sequence><xsd:element name="geom" type="gml:PointPropertyType"/><xsd:element name="code" type="xsd:string"/><xsd:element name="number" type="xsd:long"/></xsd:sequence></xsd:extension></xsd:complexContent></xsd:complexType><xsd:element name="points" type="test:pointsType" substitutionGroup="gml:_Feature"/></xsd:schema>'
     elif op=="getfeature":
      if q.get("resulttype","").lower()=="hits":
       data=b'<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs" numberOfFeatures="2"/>'
      else:
       features="".join(f'<gml:featureMember><test:points fid="points.{i}"><test:geom><gml:Point srsName="EPSG:4326"><gml:coordinates>{118+i/1000},32</gml:coordinates></gml:Point></test:geom><test:code>000{i}</test:code><test:number>9007199254740993</test:number></test:points></gml:featureMember>' for i in (17,18)[int(q.get("startindex","0")):])
       data=f'<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs" xmlns:gml="http://www.opengis.net/gml" xmlns:test="urn:test">{features}</wfs:FeatureCollection>'.encode()
     else:
      operations="".join(f'<{name}><DCPType><HTTP><Get onlineResource="{base}?"/></HTTP></DCPType></{name}>' for name in ("GetCapabilities","DescribeFeatureType","GetFeature"))
      data=f'<WFS_Capabilities xmlns="http://www.opengis.net/wfs" xmlns:test="urn:test" version="1.0.0"><Service><Name>WFS</Name><Title>Fixture</Title></Service><Capability><Request>{operations}</Request></Capability><FeatureTypeList><FeatureType><Name>test:points</Name><Title>测试点</Title><SRS>EPSG:4326</SRS><LatLongBoundingBox minx="118" miny="32" maxx="119" maxy="33"/></FeatureType></FeatureTypeList></WFS_Capabilities>'.encode()
     mime="text/xml"
    else:
     crs="EPSG:4326" if "4326" in u.path else "EPSG:3857"
     data=f'<WMS_Capabilities xmlns="http://www.opengis.net/wms" version="1.3.0"><Service><Title>Fixture</Title></Service><Capability><Request><GetMap><Format>image/png</Format></GetMap></Request><Layer><CRS>{crs}</CRS><Layer><Name>parcels</Name><Title>宗地</Title></Layer></Layer></Capability></WMS_Capabilities>'.encode();mime="text/xml"
    if u.path=="/wmts-rest" and op!="gettile":
     resource=('<ResourceURL format="image/png" resourceType="tile" template="http://127.0.0.1:'+str(self.server.server_port)+'/xyz/{TileMatrix}/{TileRow}/{TileCol}"/>').encode()
     data=data.replace(b"<TileMatrixSetLink>",resource+b"<TileMatrixSetLink>",1)
    if u.path=="/wms-endpoint" and op!="getmap":
     endpoint=('<DCPType><HTTP><Get><OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="http://127.0.0.1:'+str(self.server.server_port)+'/alternate-map"/></Get></HTTP></DCPType>').encode()
     data=data.replace(b"</GetMap>",endpoint+b"</GetMap>",1)
    self.send_response(200);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
   def log_message(self,*args):pass
  cls.server=ThreadingHTTPServer(("127.0.0.1",int(os.environ.get("GW_LAYER_FIXTURE_PORT","0"))),Handler);cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()
  cls.base="http://127.0.0.1:"+str(cls.server.server_port)
 @classmethod
 def tearDownClass(cls):
  cls.server.shutdown();cls.server.server_close();cls.thread.join();cls.temp.cleanup()
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="profile-",dir=self.home);self.addCleanup(self.tmp.cleanup)
  self.env=patch.dict(os.environ,{"GW_LAYER_SOURCE_DIR":self.tmp.name});self.env.start();self.addCleanup(self.env.stop)
 def connection(self,kind="wms",path="/wms",**extra):
  return layer_sources.connect("account-A",{"type":kind,"url":self.base+path,**extra})
 def source(self,connection):
  return Path(layer_sources.select("account-A",{"profile":connection["id"],"items":[connection["items"][0]["id"]]})["sources"][0]["path"])
 def test_dpapi_auth_and_source_ownership_and_no_plaintext_secret(self):
  con=self.connection(path="/auth/wms",username="svc",password="fixture-secret-42");source=self.source(con)
  params={"path":str(source),"accountKey":layer_sources.account_key("account-A")}
  result=layer_sources.prepare(params)
  self.assertEqual(result["kind"],"raster")
  for f in Path(self.tmp.name).rglob("*"):
   if f.is_file():self.assertNotIn(b"fixture-secret-42",f.read_bytes())
  with self.assertRaises(ValueError):layer_sources.validate({**params,"accountKey":layer_sources.account_key("account-B")})
  for z,x,y in [(2,3,1),(-1,0,0),(True,0,0)]:
   if z==2:
    blob,mime=layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),z,x,y);self.assertEqual(blob,self.png);self.assertEqual(mime,"image/png")
   else:
    with self.assertRaises(ValueError):layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),z,x,y)
 def test_saved_catalog_is_account_scoped_and_never_decrypts_credentials(self):
   con=self.connection(path="/auth/wms",username="svc",password="fixture-secret-42")
   with patch.object(layer_sources,"_config",side_effect=AssertionError("must not decrypt")):
    summary=layer_sources.saved_catalog("account-A")
    self.assertEqual(summary["connections"][0]["id"],con["id"])
    self.assertEqual(layer_sources.saved_catalog("account-B")["connections"],[])
    details=layer_sources.saved_catalog("account-A",con["id"])
    self.assertEqual(details["items"],con["items"])
    self.assertNotIn("fixture-secret-42",json.dumps([summary,details]))
    self.assertNotIn("password",details)
    for invalid in ["../",con["id"]+"/extra","z"*32]:
     with self.assertRaises(ValueError):layer_sources.saved_catalog("account-A",invalid)
    with self.assertRaises(ValueError):layer_sources.saved_catalog("account-B",con["id"])
 def test_saved_catalog_skips_corrupt_profile_and_rejects_mismatched_id(self):
   con=self.connection()
   folder=layer_sources._profile(layer_sources.account_key("account-A"),"b"*32)
   folder.mkdir(parents=True)
   (folder/"catalog.json").write_text("broken",encoding="utf-8")
   summary=layer_sources.saved_catalog("account-A")
   self.assertEqual(len(summary["connections"]),1)
   self.assertEqual(summary["unavailable"],1)
   with self.assertRaises(ValueError):layer_sources.saved_catalog("account-A","b"*32)
   raw=layer_sources._profile(layer_sources.account_key("account-A"),con["id"])/"catalog.json"
   raw.write_text(json.dumps({"id":"c"*32,"items":[]}),encoding="utf-8")
   with self.assertRaises(ValueError):layer_sources.saved_catalog("account-A",con["id"])
 def test_wms_geographic_axis_and_real_reprojection(self):
  con=self.connection(path="/wms4326");source=self.source(con)
  blob,mime=layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),2,3,1)
  self.assertTrue(blob.startswith(b"\x89PNG"));self.assertEqual(mime,"image/png")
  query=next(q for path,q,_ in reversed(self.calls) if q.get("request","").lower()=="getmap")
  box=list(map(float,query["bbox"].split(",")))
  self.assertAlmostEqual(box[0],0,places=6);self.assertAlmostEqual(box[1],90,places=6)
  self.assertAlmostEqual(box[3],180,places=6);self.assertEqual(query["crs"],"EPSG:4326")
 def test_wmts_uses_declared_matrix_identifier(self):
  con=self.connection("wmts","/wmts");source=self.source(con)
  self.assertFalse(con["items"][0]["metadata"]["disabled"])
  blob,_=layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),2,3,1)
  self.assertEqual(blob,self.png)
  q=self.calls[-1][1];self.assertEqual(q["tilematrix"],"mercator:2");self.assertEqual(q["tilematrixset"],"WebMercator")
 def test_rest_wmts_and_advertised_wms_endpoint(self):
  con=self.connection("wmts","/wmts-rest");source=self.source(con)
  self.assertEqual(layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),2,3,1)[0],self.png)
  self.assertEqual(self.calls[-1][0],"/xyz/mercator%3A2/1/3")
  con=self.connection("wms","/wms-endpoint");source=self.source(con)
  self.assertEqual(layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),2,3,1)[0],self.png)
  self.assertEqual(self.calls[-1][0],"/alternate-map")
 def test_arcgis_auto_catalog_and_real_export_tile(self):
  con=self.connection("auto","/arcgis/MapServer");self.assertEqual(con["type"],"arcgis")
  self.assertEqual(len(con["items"]),1);self.assertEqual(con["items"][0]["id"],"0")
  source=self.source(con)
  self.assertEqual(layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),2,3,1)[0],self.png)
  path,query,_=self.calls[-1]
  self.assertEqual(path,"/arcgis/MapServer/export");self.assertEqual(query["layers"],"show:0")
  self.assertEqual(query["imagesr"],"3857")
 def test_xyz_auto_and_redirect_rejection(self):
  con=self.connection("auto","/xyz/{z}/{x}/{y}");source=self.source(con)
  self.assertEqual(con["type"],"xyz")
  self.assertEqual(layer_sources.tile("account-A",con["id"],source.name.removesuffix(".gwsource.json"),0,0,0)[0],self.png)
  with self.assertRaisesRegex(ValueError,"重定向"):layer_sources.fetch({"url":self.base+"/redirect"},self.base+"/redirect")
  with self.assertRaises(ValueError):layer_sources.normalize({"type":"xyz","url":"file:///C:/secret/{z}/{x}/{y}"})
  with self.assertRaises(ValueError):layer_sources.xml_document(b'<!DOCTYPE x [<!ENTITY a "x">]><x/>')
 def test_wfs_real_gdal_native_dataset_and_owned_cleanup(self):
  con=self.connection("wfs","/wfs");source=self.source(con)
  result=layer_sources.prepare({"path":str(source),"accountKey":layer_sources.account_key("account-A")})
  self.assertEqual(result["featureCount"],2)
  path=Path(result["path"])
  with closing(sqlite3.connect(path)) as db:
   self.assertEqual(db.execute("SELECT COUNT(*) FROM data").fetchone()[0],2)
   self.assertEqual(db.execute("SELECT code FROM data ORDER BY code LIMIT 1").fetchone()[0],"00017")
   self.assertEqual(db.execute("SELECT number FROM data LIMIT 1").fetchone()[0],9007199254740993)
  layer_sources.discard(result);self.assertFalse(path.exists());self.assertTrue(source.exists())
 def test_database_arguments_env_isolation_and_unavailable_driver(self):
  config=layer_sources.normalize({"type":"database","platform":"postgres","host":"localhost","port":"5432","database":"gis","username":"svc","password":"fixture-secret-42"})
  source,environment=layer_sources._database_source(config)
  self.assertNotIn("fixture-secret-42",source);self.assertEqual(environment["PGPASSWORD"],"fixture-secret-42")
  before=gdal_bridge.environment()
  with gdal_bridge.environment_scope(environment):
   self.assertEqual(gdal_bridge.environment()["PGPASSWORD"],"fixture-secret-42")
  self.assertEqual(gdal_bridge.environment().get("PGPASSWORD"),before.get("PGPASSWORD"))
  with patch.object(gdal_bridge,"text_json",side_effect=ValueError("password=fixture-secret-42")):
   with self.assertRaises(ValueError) as caught:layer_sources._remote_gdal(config,lambda source:gdal_bridge.text_json("ogrinfo.exe",source))
   self.assertNotIn("fixture-secret-42",str(caught.exception))
 def test_cancel_before_conversion_and_invalid_source(self):
  source=self.source(self.connection("wfs","/wfs"));flag=threading.Event();flag.set()
  with self.assertRaises(layer_sources.Cancelled):layer_sources.prepare({"path":str(source),"accountKey":layer_sources.account_key("account-A")},cancel=flag)
  self.assertFalse((Path(self.tmp.name)/layer_sources.account_key("account-A")/"imports").exists())
  with self.assertRaises(ValueError):layer_sources.validate({"path":str(self.home/"foreign.gwsource.json"),"accountKey":layer_sources.account_key("account-A")})

 def test_real_http_session_csrf_task_owner_tile_epoch_and_delivery(self):
  import main,time,urllib.request,urllib.error
  app=ThreadingHTTPServer(("127.0.0.1",0),main.App);previous=main.PORT;main.PORT=app.server_port
  thread=threading.Thread(target=app.serve_forever,daemon=True);thread.start()
  self.addCleanup(lambda:(app.shutdown(),app.server_close(),thread.join(),setattr(main,"PORT",previous)))
  ids=["source-test-owner-A","source-test-owner-B"]
  for sid,account in zip(ids,("account-A","account-B")):
   main.SESSIONS[sid]={"name":account,"csrf":"fixture-csrf","expires":time.time()+600}
  self.addCleanup(lambda:[main.SESSIONS.pop(sid,None) for sid in ids])
  def request(path,data=None,owner=0,csrf=True):
   headers={}
   if owner is not None:headers["Cookie"]="GIS_SESSION="+ids[owner]
   if data is not None:
    headers["Content-Type"]="application/json"
    if csrf:headers["X-CSRF-Token"]="fixture-csrf"
   req=urllib.request.Request("http://127.0.0.1:"+str(app.server_port)+path,headers=headers,
       data=json.dumps(data).encode() if data is not None else None)
   try:
    with urllib.request.urlopen(req,timeout=15) as response:
     blob=response.read();return response.status,json.loads(blob) if response.headers.get_content_type()=="application/json" else blob
   except urllib.error.HTTPError as ex:return ex.code,json.loads(ex.read())
  connection={"type":"wfs","url":self.base+"/wfs"}
  self.assertEqual(request("/api/layer-sources/connect",connection,owner=None)[0],401)
  self.assertEqual(request("/api/layer-sources/connect",connection,csrf=False)[0],403)
  code,connected=request("/api/layer-sources/connect",connection);self.assertEqual(code,200,connected)
  code,chosen=request("/api/layer-sources/select",{"profile":connected["id"],"items":[connected["items"][0]["id"]]});self.assertEqual(code,200,chosen)
  source=chosen["sources"][0]["path"]
  self.assertEqual(request("/api/layer-sources/open",{"path":source},owner=1)[0],400)
  code,started=request("/api/layer-sources/open",{"path":source});self.assertEqual(code,202,started)
  jid=started["task"]["id"];deadline=time.monotonic()+15
  while time.monotonic()<deadline:
   code,response=request("/api/tasks/"+jid);job=response.get("task")
   if job and job["status"] not in ("queued","running"):break
   time.sleep(.03)
  self.assertEqual(job["status"],"completed",job)
  self.assertEqual(job["result"]["featureCount"],2)
  self.assertEqual(request("/api/tasks/"+jid,owner=1)[0],404)
  self.assertEqual(request("/api/tasks",{"kind":"layer_source","params":{"path":source,"accountKey":layer_sources.account_key("account-A")}})[0],400)
  self.assertEqual(request("/api/layer-sources/delivery",{"taskId":jid,"commit":True})[0],200)
  self.assertEqual(request("/api/layer-sources/delivery",{"taskId":jid,"commit":False})[1],{"discarded":False,"retained":True})
  self.assertTrue(Path(job["result"]["path"]).is_file())
  code,raster=request("/api/layer-sources/connect",{"type":"wms","url":self.base+"/wms"});self.assertEqual(code,200,raster)
  source=self.source(raster)
  tile="/api/layer-sources/tile/"+raster["id"]+"/"+source.name.removesuffix(".gwsource.json")+"/0/0/0"
  self.assertEqual(request(tile+"?epoch=tileepochfixture0001")[1],self.png)
  request("/api/fs/cancel",{"epoch":"tileepochfixture0002"})
  self.assertEqual(request(tile+"?epoch=tileepochfixture0002")[0],409)
  self.assertEqual(request(tile+"?epoch=tileepochfixture0001",owner=1)[0],400)

if __name__=="__main__":unittest.main()
