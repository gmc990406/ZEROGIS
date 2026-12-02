"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const WEB=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
function prepare(fail=false){
 const state={map:null,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
 const ctx={window:null,document:{getElementById(){return null},querySelector(){return null},addEventListener(){}},
  Map,Set,Array,Object,Math,JSON,Promise,Error,Number,String,Date,console,
  setInterval(){return 1},clearInterval(){},setTimeout(){},requestAnimationFrame(x){x()},Node:{TEXT_NODE:3}};
 ctx.window=ctx;
 const calls=[],styles=[];
 ctx.GeoWorkspace={state,toast(){},log(){}};
 ctx.GWProject={pushQuiet(){},popQuiet(){},noteEdit(){}};
 ctx.GWSystem={async api(url,opts){
  assert.equal(url,"/api/gis-v2/style");
  calls.push(opts.data);
  if(fail)throw Error("STYLE_FIELD_NOT_FOUND");
  return {id:"native-styled-token",styleField:opts.data.field,
   tileTemplate:"/api/gis-v2/tiles/native-styled-token/{z}/{x}/{y}.pbf"};
 }};
 vm.createContext(ctx);
 for(const name of ["gw-symbology.js","map-documents-v07.js"])
  vm.runInContext(fs.readFileSync(path.join(WEB,name),"utf8"),ctx);
 const graphic={setStyle(style){styles.push(style)},updateRegistration(next){this.source=next},addTo(){}};
 const fakeLoader=async(path,sourceLayer)=>{
  const layer={id:"old-id",name:"旧层",kind:"polygon",visible:true,nativeMvt:true,
   features:[],nativeRegistration:{id:"plain-token",tileTemplate:"/api/gis-v2/tiles/plain-token/{z}/{x}/{y}.pbf",
    layer:{name:"Parcels",kind:"polygon"}}};
  state.layers.push(layer);state.geo.set(layer.id,graphic);
  return {layer};
 };
 return {ctx,calls,styles,graphic,fakeLoader,state};
}
const category={field:"用途",items:[{value:"林地",color:"#008855"},{value:"宅基地",color:"#774466"}],fallback:"#cccccc"};
const snap={active_document_id:"a",documents:[
 {id:"a",name:"大GDB",order:0,view:{center:[32,118],zoom:12},layers:[
  {id:"L1",name:"权籍",kind:"polygon",visible:true,order:0,
   source:{scheme:"file",path:"C:\\Data\\Original.gdb",layer:"Parcels",format:"gdb",read_only:true},
   style:{color:"#555555",opacity:.5,weight:2,radius:7,categorized:category},
   source_crs:{authority:"EPSG",code:4326,wkt_name:"WGS 84"}}
 ]},
 {id:"b",name:"空图",order:1,view:{center:[31,117],zoom:8},layers:[]}
]};
(async()=>{
 const ok=prepare();
 const warnings=await ok.ctx.GWDocuments.restoreSnapshot(snap,{loadFile:ok.fakeLoader});
 assert.equal(warnings.length,0);
 assert.equal(ok.calls.length,1);
 assert.equal(ok.calls[0].field,"用途");
 assert.deepEqual(Array.from(ok.calls[0].values),["林地","宅基地"]);
 assert.equal(ok.graphic.source.id,"native-styled-token");
 assert.equal(ok.styles.at(-1).color[0],"match");
 assert.equal(ok.styles.at(-1).color[1][1][1],"__gw_category");
 const saved=ok.ctx.GWDocuments.captureSnapshot();
 assert.equal(saved.documents[0].layers[0].style.categorized.field,"用途");
 assert.equal(saved.documents[0].layers[0].source.format,"gdb");
 const bad=prepare(true);
 const warn=await bad.ctx.GWDocuments.restoreSnapshot(snap,{loadFile:bad.fakeLoader});
 assert.ok(warn.some(x=>x.code==="PROJECT_STYLE_RESTORE_FAILED"));
 assert.equal(bad.ctx.GWDocuments.captureSnapshot().documents[0].layers[0].style.categorized,undefined);
 assert.equal(bad.graphic.source,undefined,"must not install unvalidated style token");
 assert.equal(bad.ctx.GWDocuments.captureSnapshot().documents.length,2);
 const raster=prepare();let requestedRasterMode=null;
 const rasterLoader=async(path,sourceLayer,options)=>{
  requestedRasterMode=options.rasterMode;
  const layer={id:"raster-old",name:"地形",kind:"raster",visible:true,rasterMode:options.rasterMode,
   features:[],sourcePath:path,sourceLayer:"",crs:"EPSG:4326"};
  raster.state.layers.push(layer);raster.state.geo.set(layer.id,{addTo(){},remove(){}});
  return {layer};
 };
 const rasterSnapshot={active_document_id:"r",documents:[{id:"r",name:"栅格图",order:0,
  view:{center:[32,118],zoom:10},layers:[{id:"DEM",name:"地形",kind:"raster",visible:true,order:0,
   source:{scheme:"file",path:"C:\\Data\\dem.tif",layer:"",format:"tif",read_only:true},
   style:{color:"#555555",opacity:1,weight:1.4,radius:6,raster_mode:"dem"},source_crs:null}]}]};
 await raster.ctx.GWDocuments.restoreSnapshot(rasterSnapshot,{loadFile:rasterLoader});
 assert.equal(requestedRasterMode,"dem","project restore must request the saved DEM preview mode");
 assert.equal(raster.ctx.GWDocuments.captureSnapshot().documents[0].layers[0].style.raster_mode,"dem");
 raster.state.map={};raster.ctx.GeoWorkspace.attach=()=>{};raster.ctx.GeoWorkspace.activate=()=>{};raster.ctx.GeoWorkspace.refresh=()=>{};
 const xyLayer=raster.ctx.GWDocuments.addLocalGraphicLayer({kind:"point",name:"XY 样例",groupPath:["表格转换"],
  features:[{type:"Feature",id:2,properties:{id:"2"},geometry:{type:"Point",coordinates:[120,32]}}]});
 assert.equal(xyLayer.localGraphic,true);
 raster.state.map=null;
 const xySnapshot=raster.ctx.GWDocuments.captureSnapshot();
 assert.equal(xySnapshot.documents[0].graphics[0].name,"XY 样例");
 assert.deepEqual(Array.from(xySnapshot.documents[0].graphics[0].features[0].geometry.coordinates),[120,32]);
 console.log("B07B_NATIVE_GDB_SNAPSHOT_AND_RASTER_MODE_ROUNDTRIP_PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
