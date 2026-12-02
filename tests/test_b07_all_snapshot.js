"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const WEB=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
function setup(fail=false){
 const state={map:null,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
 const calls=[],paint=[];
 const c={window:null,document:{getElementById(){return null},querySelector(){return null},addEventListener(){}},
  Set,Map,Object,Array,JSON,Math,Promise,Number,String,Date,Error,console,
  setInterval(){return 1},clearInterval(){},setTimeout(){},
  requestAnimationFrame(fn){fn();return 1},Node:{TEXT_NODE:3}};
 c.window=c;c.GeoWorkspace={state,toast(){},log(){},refresh(){}};
 c.GWProject={noteEdit(){},pushQuiet(){},popQuiet(){}};
 c.GWSystem={async api(endpoint,opt){
  assert.equal(endpoint,"/api/gis-v2/style");
  calls.push(opt.data);
  if(fail)throw Error("STYLE_NUMERIC_REQUIRED");
  return {id:"fresh-token",styleMode:opt.data.mode,styleField:opt.data.field,
   labelField:opt.data.labelField,styleValues:opt.data.values,
   tileTemplate:"/api/gis-v2/tiles/fresh-token/{z}/{x}/{y}.pbf"};
 }};
 vm.createContext(c);
 for(const f of ["gw-symbology.js","gw-style07-core.js","gw-labels07.js","gw-style07.js","map-documents-v07.js"])
  vm.runInContext(fs.readFileSync(path.join(WEB,f),"utf8"),c,{filename:f});
 const graphics={setStyle(o){paint.push(o)},updateRegistration(o){this.registration=o},
   addTo(){},remove(){}};
 const loadFile=async(sourcePath)=>{
  const layer={id:"new-temporary",nativeMvt:true,kind:"polygon",name:"导入层",visible:true,features:[],
   nativeRegistration:{id:"old-token",tileTemplate:"/api/gis-v2/tiles/old-token/{z}/{x}/{y}.pbf"},
   sourcePath,sourceLayer:"CBJYQZD",crs:"EPSG:4326"};
  state.layers.push(layer);state.geo.set(layer.id,graphics);
  return {layer};
 };
 return {c,state,calls,paint,graphics,loadFile};
}
const advanced={mode:"graduatedColor",field:"面积",method:"quantile",cuts:[100,250],
 colors:["#112233","#228855","#eebb77"],fallback:"#999999"};
const labeling={enabled:true,field:"权利人",color:"#2d3748",halo:"#ffffff",
 size:13,haloWidth:1,minZoom:9,maxZoom:18,placement:"auto",font:"sans",priority:5,
 prefix:"权属：",suffix:"",classes:[]};
const doc={active_document_id:"map1",documents:[
 {id:"map1",name:"权籍图",order:0,view:{center:[32.1,118.7],zoom:15},layers:[
 {id:"layer1",name:"GDB宗地",kind:"polygon",visible:true,order:0,
 source:{scheme:"file",path:"C:\\Data\\Original.gdb",layer:"CBJYQZD",format:"gdb",read_only:true},
 style:{color:"#557799",opacity:.4,radius:6,weight:1.5,advanced,labeling},
 source_crs:{authority:"EPSG",code:4326,wkt_name:"WGS84"}}
 ]},
 {id:"map2",name:"独立文档",order:1,view:{center:[30,116],zoom:8},layers:[]}
]};
(async()=>{
 const x=setup();
 let warnings=await x.c.GWDocuments.restoreSnapshot(doc,{loadFile:x.loadFile});
 assert.equal(warnings.length,0);
 assert.equal(x.calls.length,1);
 assert.equal(x.calls[0].mode,"numeric");
 assert.equal(x.calls[0].field,"面积");
 assert.equal(x.calls[0].labelField,"权利人");
 assert.equal(x.graphics.registration.id,"fresh-token");
 assert.ok(x.paint.some(p=>p.color?.[0]==="case"&&p.color[2]?.[0]==="step"));
 const captured=x.c.GWDocuments.captureSnapshot();
 assert.equal(captured.documents.length,2);
 assert.equal(captured.documents[0].layers[0].style.advanced.method,"quantile");
 assert.equal(captured.documents[0].layers[0].style.labeling.field,"权利人");
 assert.equal(captured.documents[1].layers.length,0);
 const fail=setup(true);
 warnings=await fail.c.GWDocuments.restoreSnapshot(doc,{loadFile:fail.loadFile});
 assert.ok(warnings.some(w=>w.code==="PROJECT_STYLE_RESTORE_FAILED"));
 const saved=fail.c.GWDocuments.captureSnapshot().documents[0].layers[0].style;
 assert.equal(saved.advanced,undefined);
 assert.equal(saved.labeling.enabled,false);
 assert.equal(fail.c.GWDocuments.captureSnapshot().documents.length,2);
 console.log("B07_ALL_GDB_GRADUATED_OFFLINE_LABEL_TWO_MAPS_SNAPSHOT_RESTORE_AND_FAILURE_FALLBACK_PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
