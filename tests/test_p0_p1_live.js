"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const web=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
function source(name){return fs.readFileSync(path.join(web,name),"utf8");}
class Element{
 constructor(name){this.name=name;this.children=[];this.dataset={};this.className="";this.childNodes=[];this.attributes={};this.hidden=false;this.style={};this.isConnected=true;this.classList={add(){},remove(){},toggle(){},contains(){return false}};}
 append(...nodes){this.children.push(...nodes);}
 insertBefore(node){this.children.push(node);}
 appendChild(node){this.children.push(node);return node;}
 querySelector(q){return q===".doc-spacer"?new Element("spacer"):null;}
 querySelectorAll(){return [];}
 setAttribute(k,v){this.attributes[k]=v;}
 remove(){this.isConnected=false;}
 addEventListener(){}
 focus(){}
}
function makeCtx(){let ctx={window:null,console,Map,Set,Array,Object,Number,String,Error,Promise,Math,JSON,Date,
  Node:{TEXT_NODE:3},setInterval(){return 7;},clearInterval(){},setTimeout,clearTimeout,requestAnimationFrame(fn){fn();}};
 ctx.window=ctx;return ctx;}
function docsTest(){
 const mapLayers=new Set(),map={
  center:{lat:32.05372,lng:118.7735},zoom:12,
  eachLayer(fn){for(const g of [...mapLayers])fn(g);},
  addLayer(g){mapLayers.add(g);},removeLayer(g){mapLayers.delete(g);},
  closePopup(){},getCenter(){return this.center;},getZoom(){return this.zoom;},
  setView(c,z){this.center={lat:c[0],lng:c[1]};this.zoom=z;},
  invalidateSize(){},hasLayer(g){return mapLayers.has(g);}
 };
 const state={map,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
 const tabBar=new Element("bar"),caption=new Element("caption");
 const main={getElementById(id){return id==="map-empty"?{hidden:false}:null;},
  querySelector(q){if(q===".document-tabs")return tabBar;if(q===".workspace-caption")return caption;return null;},
  createDocumentFragment(){return new Element("fragment");},
  createElement(t){return new Element(t);},addEventListener(){}};
 const ctx=makeCtx();ctx.document=main;ctx.L={Popup:class Popup{}};
 ctx.GeoWorkspace={state,refresh(){},log(){},toast(){}};
 ctx.GWSystem={selected:[],setSelection(){}};
 ctx.GWInteraction={refresh(){},setTool(){}};
 ctx.GWViewport={cancel(){},onDocumentChanged(){}};
 ctx.GWRowSelection={reset(){}};
 ctx.GWProject={pushQuiet(){},popQuiet(){},noteEdit(){}};
 vm.createContext(ctx);
 vm.runInContext(source("map-documents-v07.js"),ctx);
 const docs=ctx.GWDocuments;
 docs.init();
 assert.equal(docs.list.length,1);
 const original=[];
 for(let i=0;i<9;i++){
  const l={id:"gdb-"+i,name:"GDB-"+i,features:[],visible:true};
  const group={id:"renderer-"+i};
  state.layers.push(l);state.geo.set(l.id,group);map.addLayer(group);original.push({l,group});
 }
 const origId=docs.activeId;
 for(let cycle=0;cycle<50;cycle++){
  const b=docs.create("test-"+cycle);
  assert.notEqual(docs.activeId,origId);
  assert.equal(state.layers.length,0,"New map must be empty");
  for(let i=0;i<13;i++){
   const l={id:"scratch-"+cycle+"-"+i,visible:true},g={id:"scratch-render-"+i};
   state.layers.push(l);state.geo.set(l.id,g);map.addLayer(g);
  }
  assert.equal(docs.close(b),undefined);
  assert.equal(docs.activeId,origId);
  assert.equal(state.layers.length,9,"Original map must retain nine layers after B closes");
  for(const {l,group} of original){
   assert.ok(state.layers.includes(l),"Original layer preserved");
   assert.equal(state.geo.get(l.id),group);
   assert.ok(mapLayers.has(group),"Renderer restored");
  }
  assert.equal(mapLayers.size,9,"No other document layers should leak into map");
 }
 console.log("P0_MAP_DOCUMENT_FIFTY_CYCLES_AND_RENDERERS_PASS");
}
async function asyncDocGuardTest(){
 const state={csrf:"ok",layers:[],geo:new Map(),map:{},layer:null};
 const ctx=makeCtx();
 const body=new Element("body");
 const doc={body,createElement:t=>new Element(t),getElementById:id=>id==="login-screen"?{hidden:true}:null,addEventListener(){}};
 ctx.document=doc;ctx.GeoWorkspace={state,toast(){},log(){},activate(){throw Error("stale activate")},refresh(){throw Error("stale refresh")}};
 ctx.GWInteraction={};ctx.GWDiagnostics={emit(){}};
 let active="A",registerResolve=null,nativeConstructed=0;
 ctx.GWDocuments={get activeId(){return active;}};
 ctx.GWMapLibre={nativeLayer(){nativeConstructed++;return {addTo(){}};}};
 ctx.fetch=async url=>{
  let bodyValue;
  if(url.startsWith("/api/gis-v2/status"))bodyValue={available:true};
  else if(url.startsWith("/api/gis-v2/layers"))bodyValue={layers:[{name:"Parcels",kind:"polygon"}]};
  else if(url.startsWith("/api/gis-v2/index-status"))bodyValue={ready:true};
  else if(url.startsWith("/api/gis-v2/register"))bodyValue=await new Promise(resolve=>{registerResolve=resolve;});
  else throw Error("Unexpected API "+url);
  return {ok:true,status:200,async json(){return bodyValue}};
 };
 vm.createContext(ctx);vm.runInContext(source("ui-system.js"),ctx);
 const promise=ctx.GWSystem.loadFile("C:\\Data\\Parcels.gdb","Parcels",{deferViewUpdate:true});
 for(let i=0;i<150&&!registerResolve;i++)await new Promise(resolve=>setTimeout(resolve,1));
 assert.ok(registerResolve,"Deferred native register must begin");
 active="B";
 registerResolve({layer:{name:"Parcels",kind:"polygon",count:200,bounds:[0,0,1,1]}});
 await assert.rejects(promise,/地图文档已切换/);
 assert.equal(state.layers.length,0,"Async result cannot enter B");
 assert.equal(nativeConstructed,0,"Async result cannot create renderer in B");
 active="A";
 const summary=await ctx.GWSystem.loadFiles([{path:"C:\\Data\\P.gdb",layer:"Parcels"}],
 {callback:async()=>{active="B";}});
 assert.equal(summary.successes.length,0,"Changed document must not be treated as successful import");
 assert.equal(summary.failures.length,1);
 console.log("P0_DELAYED_GDB_REGISTRATION_CANNOT_LEAK_DOCUMENT_PASS");
}
function qualityTest(){
 const p=path.join(web,"extensions","gis.ref-quality","manifest.json");
 const obj=JSON.parse(fs.readFileSync(p,"utf8"));
 const btn=obj.commands.find(x=>x.id==="gis.ref-quality.g1-a1");
 assert.equal(btn.status,"limited");
 assert.equal(btn.target,"quality");
 const src=source("app.js");
 assert.ok(src.includes('case"quality":return quality();'));
 assert.ok(src.includes('"/api/quality/source"'));
 assert.ok(src.includes("非全库拓扑质检"));
 const r=source("ribbon-reference.js");
 assert.ok(r.includes("if(def.target)"));
 assert.ok(r.includes("GWExtensions?.execute(def.target)"));
 console.log("P1_QUALITY_RIBBON_TO_READ_ONLY_SAMPLE_PASS");
}
function newMapCommandWiringTest(){
 const manifest=JSON.parse(fs.readFileSync(path.join(web,"extensions","gis.ref-map","manifest.json"),"utf8"));
 const command=manifest.commands.find(x=>x.id==="gis.ref-map.g2-a1");
 assert.equal(command?.target,"newmap","Reference Ribbon command must dispatch to the existing core new-map command");
 const ui=source("ui-system.js");
 assert.ok(ui.includes('case"newmap":newMap();return true;'),"Core command must reach the existing new-map dialog");
 assert.ok(ui.includes("docs.create(name)"),"The accepted automatic new-map command must create an independent map document");
 const documents=source("map-documents-v07.js");
 assert.ok(documents.includes('const d=blank(name.trim()||"未命名地图")'),"New map must start with an empty independent state");
 assert.ok(documents.includes("if(prev){d.center=[35,105];d.zoom=4;}"),"New map must start with the accepted national extent and independent data");
 assert.ok(documents.includes("window.GWViewport?.onDocumentChanged?.();"),"Switching maps must start the document-change viewport lifecycle");
 console.log("P1_RIBBON_TO_NEW_MAP_DOCUMENT_ROUTE_PRESENT");
}
async function main(){docsTest();await asyncDocGuardTest();qualityTest();newMapCommandWiringTest();}
main().catch(e=>{console.error(e);process.exitCode=1;});
