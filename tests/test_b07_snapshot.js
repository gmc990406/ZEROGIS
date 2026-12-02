"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const WEB=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const st={map:null,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
const ctx={window:null,document:{getElementById(){return null;},querySelector(){return null},addEventListener(){}},
 Map,Set,Array,Object,Math,JSON,Error,Promise,Number,String,Date,console,
 setInterval(){return 1;},clearInterval(){},setTimeout(){},requestAnimationFrame(f){f()},Node:{TEXT_NODE:3}};
ctx.window=ctx;
ctx.GeoWorkspace={state:st,toast(){},log(){}};
ctx.GWProject={noteEdit(){},pushQuiet(){},popQuiet(){}};
vm.createContext(ctx);
for(const name of ["gw-symbology.js","map-documents-v07.js"])
 vm.runInContext(fs.readFileSync(path.join(WEB,name),"utf8"),ctx,{filename:name});
const c={field:"用途",items:[{value:"耕地",color:"#44aa77"},{value:"住宅",color:"#cc4466"}],fallback:"#888888"};
const snapshot={active_document_id:"m1",documents:[
 {id:"m1",name:"土地分类",order:0,view:{center:[32,118],zoom:12},layers:[
  {id:"first",name:"地类",kind:"polygon",visible:true,order:0,
   source:{scheme:"file",path:"C:\\Data\\geojson.geojson",layer:"",format:"geojson",read_only:true},
   style:{color:"#3388aa",opacity:.3,radius:6,weight:1.5,categorized:c},
   source_crs:{authority:"EPSG",code:4326,wkt_name:"WGS 84"}}
 ]},
 {id:"m2",name:"底图",order:1,view:{center:[33,119],zoom:9},layers:[]}
]};
const applied=[];
const fakeLoader=async(path,sourceLayer,opts)=>{
 const id="interim"+Math.random();
 const layer={id,name:"导入层",kind:"polygon",visible:true,features:[{id:1,properties:{用途:"耕地"},geometry:{type:"Polygon",coordinates:[]}}],sourcePath:path,crs:"EPSG:4326"};
 const graphic={setStyle(o){applied.push(o);return this}};
 st.layers.push(layer);st.geo.set(id,graphic);st.geo.set(layer.id,graphic);
 return {layer};
};
(async()=>{
 const warnings=await ctx.GWDocuments.restoreSnapshot(snapshot,{loadFile:fakeLoader});
 assert.equal(warnings.length,0);
 const doc=ctx.GWDocuments.captureSnapshot();
 assert.equal(doc.documents.length,2);
 assert.equal(doc.documents[0].layers.length,1);
 const saved=doc.documents[0].layers[0];
 assert.equal(saved.style.categorized.field,"用途");
 assert.equal(saved.style.categorized.items.length,2);
 assert.equal(saved.style.categorized.fallback,"#888888");
 assert.equal(saved.style.opacity,.3);
 assert.equal(saved.style.weight,1.5);
 assert.equal(saved.style.radius,6);
 assert.equal(saved.source.path,"C:\\Data\\geojson.geojson");
 assert.equal(doc.documents[1].layers.length,0);
 assert.ok(applied.length===1);
 assert.equal(applied[0].color[0],"match");
 assert.equal(applied[0].color[1][1][1],"用途");
 assert.equal(doc.warnings.length,0);
 console.log("B07_PROJECT_SNAPSHOT_RESTORE_CATEGORY_AND_RENDERER_PASS");
})().catch(e=>{console.error(e);process.exitCode=1;});
