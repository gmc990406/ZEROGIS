"""Authenticated request contract for the WGS84 measurement endpoint."""
from __future__ import annotations

import http.cookiejar
import importlib.util
import json
import threading
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "workspace" / "多图层测试库.gpkg"
spec = importlib.util.spec_from_file_location("geostudio_measurement_api", ROOT / "server" / "main.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class MeasurementEndpointContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = mod.ThreadingHTTPServer(("127.0.0.1", 0), mod.App)
        mod.PORT = cls.server.server_address[1]
        cls.root = "http://127.0.0.1:" + str(mod.PORT)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def client(self):
        return urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(self, client, method, payload, headers=None,path="/api/gis-v2/measure"):
        data=json.dumps(payload).encode("utf-8")
        req=urllib.request.Request(
            self.root+path,data=data,method=method,
            headers={"Content-Type":"application/json",**(headers or {})})
        try:
            with client.open(req,timeout=10) as response:
                return response.status,json.loads(response.read())
        except urllib.error.HTTPError as exc:
            return exc.code,json.loads(exc.read())

    def auth(self):
        client=self.client()
        req=urllib.request.Request(self.root+"/api/login",data=json.dumps(
            {"username":"admin","password":"123456"}).encode(),method="POST",
            headers={"Content-Type":"application/json"})
        with client.open(req,timeout=10) as response:
            return client,json.loads(response.read())["csrf"]

    def session_id(self,client):
        for handler in client.handlers:
            jar=getattr(handler,"cookiejar",None)
            if jar:
                for cookie in jar:
                    if cookie.name=="GIS_SESSION":return cookie.value
        return None

    def payload(self):
        return {"schemaVersion":1,"inputSchema":"geojson.geometry/2d",
                "requestId":str(uuid.uuid4()),"epoch":str(uuid.uuid4()),
                "crs":"EPSG:4326","geometry":{"type":"LineString",
                "coordinates":[[0,0],[1,0]]}}

    def test_requires_authenticated_session_and_csrf(self):
        self.assertEqual(401,self.request(self.client(),"POST",self.payload())[0])
        client,csrf=self.auth()
        self.assertEqual(403,self.request(client,"POST",self.payload())[0])
        self.assertTrue(csrf)

    def test_versioned_measurement_schema_reaches_native_gateway_only_when_valid(self):
        client,csrf=self.auth()
        payload=self.payload()
        expected={"ok":True,"schemaVersion":1,"requestId":payload["requestId"],
                  "epoch":payload["epoch"],"crs":"EPSG:4326","ellipsoid":"WGS84",
                  "geometryType":"LINESTRING","vertexCount":2,"lengthMeters":111319.49,
                  "perimeterMeters":111319.49,"areaSquareMeters":0,"elapsedMs":0.1}
        with patch.object(mod.gis_core_client,"measure_geometry",return_value=expected) as measure:
            code,body=self.request(client,"POST",payload,{"X-CSRF-Token":csrf})
        self.assertEqual(200,code,body)
        self.assertEqual(expected,body)
        self.assertEqual(payload["requestId"],measure.call_args.kwargs["request_id"])
        invalid={**payload,"inputSchema":"unknown/1"}
        code,body=self.request(client,"POST",invalid,{"X-CSRF-Token":csrf})
        self.assertEqual(400,code,body)
        self.assertEqual("GIS_MEASURE_INVALID",body["code"])

    def test_original_fid_measurement_uses_authenticated_session_registry(self):
        client,csrf=self.auth()
        payload={"schemaVersion":1,"inputSchema":"source-feature/1",
                 "requestId":str(uuid.uuid4()),"epoch":str(uuid.uuid4()),
                 "token":"a"*32,"fid":17}
        expected={"ok":True,"schemaVersion":1,"requestId":payload["requestId"],
                  "epoch":payload["epoch"],"sourceFid":17,"crs":"EPSG:4326",
                  "ellipsoid":"WGS84","geometryType":"POLYGON","vertexCount":5,
                  "lengthMeters":0,"perimeterMeters":443,"areaSquareMeters":12,
                  "geometrySource":"original-source-fid","elapsedMs":.1}
        with patch.object(mod.gis_core_client,"measure_feature",return_value=expected) as measure:
            code,body=self.request(client,"POST",payload,{"X-CSRF-Token":csrf})
        self.assertEqual(200,code,body)
        self.assertEqual(expected,body)
        self.assertEqual(payload["token"],measure.call_args.args[1])
        self.assertEqual(payload["fid"],measure.call_args.args[2])

    def test_authenticated_original_fid_measurement_reaches_native_ogr(self):
        client,csrf=self.auth()
        owner=self.session_id(client)
        try:
            register_code,registration=self.request(
                client,"POST",{"path":str(SAMPLE),"layer":"Parcels"},
                {"X-CSRF-Token":csrf},"/api/gis-v2/register")
            self.assertEqual(200,register_code,registration)
            payload={"schemaVersion":1,"inputSchema":"source-feature/1",
                     "requestId":str(uuid.uuid4()),"epoch":str(uuid.uuid4()),
                     "token":registration["id"],"fid":1}
            code,result=self.request(client,"POST",payload,{"X-CSRF-Token":csrf})
            self.assertEqual(200,code,result)
            self.assertEqual(1,result["sourceFid"])
            self.assertEqual("original-source-fid",result["geometrySource"])
            self.assertEqual("EPSG:4326",result["crs"])
            self.assertGreater(result["areaSquareMeters"],0)
        finally:
            if owner:mod.gis_core_client.remove_owner(owner)


if __name__ == "__main__":
    unittest.main()
