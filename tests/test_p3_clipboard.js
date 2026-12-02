"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const ROOT=path.resolve(__dirname,"..");
class El{
 constructor(){this.children=[];this.dataset={};this.style={};this.hidden=false;this.childNodes=[];this.classList={toggle(){},remove(){},add(){},contains(){return false;}};}
 append(...v){this.children.push(...v);}setAttribute(){}addEventListener(){}querySelector(){return null;}querySelectorAll(){return [];}remove(){}focus(){}
}
function harness(base){
 const view={center:[32,118],zoom:10},events=new Map(),resident=new Set(),messages=[];
 const map={on(n,f){for(const k of n.split(" "))events.set(k,f);return this;},getCenter:()=>({lat:view.center[0],lng:view.center[1]}),
  getZoom:()=>view.zoom,getSize:()=>({x:800,y:600}),setView(c,z){view.center=Array.from(c);view.zoom=z;return this;},
  fitBounds(){view.center=[35,105];view.zoom=4;},eachLayer:f=>resident.forEach(f),addLayer:x=>resident.add(x),removeLayer:x=>resident.delete(x),closePopup(){},invalidateSize(){}};
 const state={map,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null,csrf:"csrf"};
 const bar=new El(),docEvents=new Map();
 const document={title:"",body:new El(),createElement:()=>new El(),createDocumentFragment:()=>new El(),
  getElementById:id=>id==="login-screen"?{hidden:true}:null,querySelector:s=>s===".document-tabs"?bar:null,querySelectorAll:()=>[],
  addEventListener(n,f){if(!docEvents.has(n))docEvents.set(n,[]);docEvents.get(n).push(f);}};
 const ctx={document,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},Node:{TEXT_NODE:3},Element:El,URL,console,setTimeout,clearTimeout,queueMicrotask,
  setInterval:()=>1,clearInterval(){},requestAnimationFrame:f=>f(),MutationObserver:class{observe(){}},
  navigator:{clipboard:{async writeText(t){ctx.copied=t;}}},
  L:{Popup:class{},latLng:(lat,lng)=>({lat,lng}),latLngBounds:()=>({isValid:()=>true})},
  GeoWorkspace:{state,refresh(){},toast:t=>messages.push(t),log(){},activate:l=>state.layer=l,attach(l){
   if(ctx.failAttach)throw Error("renderer failure");
   const r={addTo(){resident.add(r);return r;},remove(){resident.delete(r);}};state.geo.set(l.id,r);if(l.visible)r.addTo(map);return r;
  }},
  GWProject:{pushQuiet(){},popQuiet(){},noteEdit(){},session:{operation:"idle"}},
  GWInteraction:{setTool(){},refresh(){},dialogClosed(){},dialogOpened(){}},
  GWViewport:{cancel(){},onDocumentChanged(){}},GWLayerTree:{groupPath:l=>(l.groupPath||[]).join("/")}};
 ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
 for(const file of ["map-documents-v07.js","ui-system.js","gis-row-interactions-v06.js"])
  vm.runInContext(fs.readFileSync(path.join(base,file),"utf8"),ctx);
 return {ctx,state,messages,view,docEvents};
}
async function run(base){
 const h=harness(base),{ctx:c,state:s}=h,d=c.GWDocuments,sys=c.GWSystem,row=c.GWRowSelection;
 await d.restoreSnapshot({active_document_id:"a",documents:[
  {id:"a",name:"来源地图",order:0,view:{center:[32,118],zoom:10},layers:[],bookmarks:[]},
  {id:"b",name:"目标地图",order:1,view:{center:[30,116],zoom:8},layers:[],bookmarks:[]}]});d.init();
 const features=Array.from({length:50000},(_,id)=>({type:"Feature",id,properties:{},geometry:null}));
 const layer={id:"source",name:"宗地",kind:"polygon",visible:true,color:"#123456",sourcePath:"C:\\gis\\区划.gdb",sourceLayer:"DBZD",
  features,groupPath:["成果","宗地"],categorized:{field:"类型",items:[{value:"A",color:"#123456"}]}};
 s.layers=[layer];s.layer=layer;d.setGroups([["成果","宗地"],["成果","空组"]]);row.choose({kind:"layer",ids:[layer.id],path:layer.groupPath});
 assert.equal(sys.copyContent(false),true);layer.categorized.field="later";
 d.select("b");assert.equal(row.currentNode.kind,"root","selection is scoped to the current document");
 assert.equal(sys.pasteContent(),true);
 assert.strictEqual(s.layers[0].features,features,"large read-only data is shared");
 assert.equal(s.layers[0].categorized.field,"类型","copy freezes the small view definition");
 assert.equal(s.layers[0].name,"宗地");assert.deepEqual(Array.from(s.layers[0].groupPath),[],"paste targets tree root");
 d.select("a");assert.equal(row.currentNode.kind,"layer","tree selection restores with the document");
 row.choose({kind:"group",path:["成果"]});assert.equal(sys.copyContent(false),true);
 d.select("b");row.choose({kind:"root",path:[]});assert.equal(sys.pasteContent({name:"专题",special:true,keepOriginalGroupName:true}),true);
 assert.ok(d.groups.some(p=>p.join("/")==="成果/专题/空组"),"empty descendants and wrapper survive group paste");
 const snap=d.captureSnapshot();assert.ok(snap.documents.find(x=>x.id==="b").groups.length);
 d.select("a");row.choose({kind:"group",path:["成果","空组"]});sys.copyContent(false);
 d.select("b");row.choose({kind:"root",path:[]});assert.equal(sys.pasteContent({name:"纯空组"}),true);
 assert.ok(d.groups.some(p=>p.join("/")==="纯空组"));
 d.select("a");row.choose({kind:"layer",ids:[layer.id],path:layer.groupPath});sys.copyContent(true);
 row.choose({kind:"root",path:[]});assert.equal(sys.pasteContent(),true);
 assert.strictEqual(s.layers[0],layer);assert.equal(layer.id,"source");assert.deepEqual(Array.from(layer.groupPath),[]);
 assert.equal(sys.clipboard,null);
 row.choose({kind:"group",path:["成果"]});sys.copyContent(true);row.choose({kind:"group",path:["成果","空组"]});
 assert.equal(sys.pasteContent(),false,"cycle is rejected");
 row.choose({kind:"layer",ids:[layer.id],path:[]});sys.copyContent(true);
 d.select("b");row.choose({kind:"root",path:[]});c.failAttach=true;const before=s.layers.length;
 assert.equal(sys.pasteContent(),false);assert.equal(s.layers.length,before);d.select("a");assert.ok(s.layers.includes(layer),"failed cut keeps source");
 c.failAttach=false;sys.copyContent(true);d.select("b");row.choose({kind:"root",path:[]});assert.equal(sys.pasteContent(),true);
 d.select("a");assert.equal(s.layers.includes(layer),false);assert.equal(features.length,50000);
 d.select("b");const target=s.layers.at(-1);row.choose({kind:"layer",ids:[target.id],path:target.groupPath});await sys.copyContentPath();assert.equal(c.copied,"C:\\gis\\区划.gdb|layername=DBZD");
 sys.copyContent(false);d.close("b");row.choose({kind:"root",path:[]});assert.equal(sys.pasteContent(),true,"copied snapshot survives source document close");
 const n=d.list.length;await sys.newMap();assert.equal(d.list.length,n+1);assert.equal(d.name,"地图文档");await sys.newMap();assert.equal(d.name,"地图文档 1");
 assert.deepEqual(h.view.center,[35,105]);c.GWProject.session.operation="saving";const count=d.list.length;await sys.newMap();assert.equal(d.list.length,count);
 console.log("CLIPBOARD_DOCUMENT_PARITY_PASS",path.relative(ROOT,base));
}
(async()=>{await run(path.join(ROOT,"web"));await run(path.join(ROOT,"release/web"));})().catch(e=>{console.error(e);process.exitCode=1;});
