"use strict";
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"../web");
const code=fs.readFileSync(path.join(root,"map-documents-v07.js"),"utf8");
const state={map:null,layers:[],geo:new Map(),drafts:[]};
const c={window:null,Map,Set,Array,Object,JSON,Math,Promise,Date,Error,Number,String,Node:{TEXT_NODE:3},
 document:{querySelector(){return null},getElementById(){return null},addEventListener(){}},
 setInterval(){return 1},clearInterval(){},console};
c.window=c;c.GeoWorkspace={state,toast(){},log(){}};
c.GWProject={pushQuiet(){},popQuiet(){},noteEdit(){}};
vm.createContext(c);vm.runInContext(code,c);
const mk=(kind,params={})=>({id:"test-"+kind,name:kind,kind,visible:true,
 sourcePath:"C:\\Source\\gis.gdb",sourceLayer:"spatial",crs:"EPSG:4326",
 color:"#1199dd",...params});
const polygon=c.GWDocuments.serializableLayer(mk("polygon",{sourceCrsUnknown:true}),0);
assert.ok(polygon.layer,"unknown EPSG must still persist source path");
assert.equal(polygon.layer.source_crs,null,"unknown spatial CRS should stay unknown");
assert.equal(polygon.layer.source.path,"C:\\Source\\gis.gdb");
const table=c.GWDocuments.serializableLayer(mk("table",{sourceLayer:"attribute",sourceCrs:null}),0);
assert.equal(table.layer.source_crs,null,"table must not be assigned fabricated CRS");
const known=c.GWDocuments.serializableLayer(mk("polygon",{sourceCrs:{authority:"EPSG",code:4528,wkt_name:"EPSG:4528"}}),0);
assert.equal(known.layer.source_crs.code,4528);
const omitted=c.GWDocuments.serializableLayer(mk("polygon",{sourcePath:""}),0);
assert.equal(omitted.drop,"memory");

(async()=>{
 await c.GWDocuments.restoreSnapshot({documents:[{id:"map-1",name:"地图视图",order:0,
  view:{center:[32,118],zoom:12},layers:[]}],active_document_id:"map-1"});
 state.layers.push(mk("polygon",{sourceCrsUnknown:true}),mk("table",{sourceCrs:null,sourceLayer:"attributes"}));
 let snap=c.GWDocuments.captureSnapshot();
 assert.equal(snap.documents[0].layers.length,2);
 assert.equal(snap.warnings.length,0);
 state.layers.push(mk("polygon",{id:"missing-source",sourcePath:""}));
 snap=c.GWDocuments.captureSnapshot();
 assert.equal(snap.warnings.length,1);
 assert.equal(snap.warnings[0].code,"PROJECT_LAYER_NOT_PERSISTED");
 console.log("ZGIS_SNAPSHOT_UNKNOWN_CRS_TABLE_PRESERVED_AND_INCOMPLETE_WARNING_PASS",JSON.stringify({checks:9}));
})().catch(e=>{console.error(e);process.exitCode=1});
