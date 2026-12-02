"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(process.env.GW_TEST_PROJECT||path.resolve(__dirname,".."),"web/map-documents-v07.js"),"utf8");
class ElementStub{
 constructor(){this.children=[];this.dataset={};this.style={};this.hidden=false;this.childNodes=[];this.classList={toggle(){},add(){},remove(){}};}
 append(...items){this.children.push(...items);}insertBefore(item){this.children.push(item);}addEventListener(){}setAttribute(){}querySelector(){return null;}querySelectorAll(){return [];}remove(){}
}
function context(){
 const events=new Map(),view={center:[32,118],zoom:10},mapLayers=new Set();
 const map={on(names,fn){for(const n of names.split(" ")){if(!events.has(n))events.set(n,[]);events.get(n).push(fn);}return this;},
  emit(name){for(const fn of events.get(name)||[])fn();},getCenter(){return {lat:view.center[0],lng:view.center[1]};},getZoom(){return view.zoom;},getSize(){return {x:800,y:600};},
  setView(center,zoom){view.center=[...center];view.zoom=zoom;this.emit("moveend");return this;},eachLayer(fn){mapLayers.forEach(fn);},
  addLayer(layer){mapLayers.add(layer);},removeLayer(layer){mapLayers.delete(layer);},closePopup(){},invalidateSize(){}};
 const state={map,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
 const spacer=new ElementStub(),bar=new ElementStub();bar.querySelector=selector=>selector===".doc-spacer"?spacer:null;
 const document={title:"",body:new ElementStub(),createElement:()=>new ElementStub(),createDocumentFragment:()=>new ElementStub(),
  getElementById:()=>null,querySelector:selector=>selector===".document-tabs"?bar:null,addEventListener(){},dispatchEvent(){}};
 const ctx={document,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},Node:{TEXT_NODE:3},URL,Map,Set,Array,Object,Math,JSON,Promise,Error,Number,String,Date,console,
  setInterval(){return 1;},clearInterval(){},requestAnimationFrame(fn){fn();},
  L:{Popup:class Popup{},latLng:(lat,lng)=>({lat,lng}),geoJSON(data,options){return {data,options,addTo(m){m.addLayer(this);return this;},remove(){mapLayers.delete(this);}};}},
  GeoWorkspace:{state,refresh(){},toast(){},log(){},attach(layer){const renderer={layer,remove(){mapLayers.delete(this);},addTo(m){m.addLayer(this);return this;}};state.geo.set(layer.id,renderer);renderer.addTo(map);}},
  GWProject:{pushQuiet(){},popQuiet(){},noteEdit(){}},GWInteraction:{setTool(){},refresh(){},afterCommand(){},dialogClosed(){}},
  GWViewport:{cancel(){},onDocumentChanged(){}},GWRowSelection:{reset(){}},GWSystem:{selected:[],setSelection(){}}};
 ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);vm.runInContext(source,ctx);return {ctx,state,map,mapLayers};
}
(async()=>{
 const {ctx,state,mapLayers}=context();
 const old={active_document_id:"map-a",documents:[
  {id:"map-a",name:"甲",order:0,view:{center:[32,118],zoom:10},layers:[],bookmarks:[]},
  {id:"map-b",name:"乙",order:1,view:{center:[31,117],zoom:9},layers:[],bookmarks:[]},
 ]};
 await ctx.GWDocuments.restoreSnapshot(old);ctx.GWDocuments.init();
 const markerId=ctx.GWDocuments.addMarker({lat:32.2,lng:118.4,name:"控制点",note:"现场复核",color:"#197cae"});
 assert.ok(markerId);assert.equal(ctx.GWDocuments.markers.length,1);
 assert.equal([...mapLayers].filter(layer=>layer.data?.features?.[0]?.properties?.markerId===markerId).length,1,"marker is a separate MapLibre GeoJSON overlay");
 assert.equal(ctx.GWDocuments.updateMarker(markerId,{name:"控制点一",visible:false}),true);
 assert.equal([...mapLayers].some(layer=>layer.data?.features?.some(feature=>feature.properties.markerId===markerId)),false,"hidden markers are not rendered");
 const graphic={id:"graphics-1",name:"现场草绘",kind:"polygon",color:"#087ac5",visible:true,localGraphic:true,
  groupPath:["成果","草绘"],features:[{type:"Feature",id:"f-1",properties:{名称:"草绘面"},geometry:{type:"Polygon",coordinates:[[[118,32],[118.1,32],[118.1,32.1],[118,32]]]}}]};
 state.layers=[graphic];
 const snapshot=ctx.GWDocuments.captureSnapshot();
 assert.deepEqual(Array.from(snapshot.documents[0].markers[0].coordinates),[32.2,118.4]);
 assert.equal(snapshot.documents[0].graphics[0].features.length,1);
 assert.deepEqual(Array.from(snapshot.documents[0].graphics[0].group_path),["成果","草绘"]);
 await ctx.GWDocuments.restoreSnapshot(snapshot);
 assert.equal(ctx.GWDocuments.markers[0].visible,false,"marker visibility survives project reopen");
 assert.equal(ctx.GeoWorkspace.state.layers[0].localGraphic,true,"local graphic layer is restored separately from file-backed GIS layers");
 assert.equal(ctx.GeoWorkspace.state.layers[0].features.length,1);
 assert.equal(ctx.GWDocuments.select("map-b"),true);assert.equal(ctx.GWDocuments.markers.length,0,"marker lists are isolated per map document");
 assert.equal(ctx.GWDocuments.select("map-a"),true);assert.equal(ctx.GWDocuments.markers[0].name,"控制点一");
 assert.equal(ctx.GWDocuments.deleteMarker(markerId),true);assert.equal(ctx.GWDocuments.markers.length,0);
 ctx.GWDocuments.capture();
 const empty=ctx.GWDocuments.addLocalGraphicLayer({name:"命名空点图层",kind:"point",color:"#2f6cc2",features:[],style:{radius:7,weight:2,opacity:.35}});
  assert.ok(empty);assert.equal(empty.kind,"point");assert.equal(empty.features.length,0);
  const persisted=ctx.GWDocuments.captureSnapshot();
  assert.equal(persisted.documents[0].graphics.find(g=>g.name==="命名空点图层").style.radius,7);
  await ctx.GWDocuments.restoreSnapshot(persisted);
  const restored=state.layers.find(l=>l.name==="命名空点图层");
  assert.ok(restored);assert.equal(restored.radius,7);assert.equal(restored.opacity,.35);
  state.layers.push({id:"dem-sample",name:"高程",kind:"raster",visible:true,color:"#555555",features:[],sourcePath:"C:\\Data\\dem.tif",sourceLayer:"",rasterMode:"dem",crs:"EPSG:4326"});
  const rasterSnapshot=ctx.GWDocuments.captureSnapshot();
  assert.equal(rasterSnapshot.documents[0].layers.find(l=>l.id==="dem-sample").style.raster_mode,"dem");
  let requestedMode=null;
  await ctx.GWDocuments.restoreSnapshot(rasterSnapshot,{loadFile:async(path,layer,options)=>{
   requestedMode=options.rasterMode;return {kind:"raster",features:[]};
  }});
  assert.equal(requestedMode,"dem","restoring a DEM must use the DEM import pipeline");
  assert.equal(state.layers.find(l=>l.id==="dem-sample").rasterMode,"dem");
  console.log("P3_MARKER_DOCUMENT_ISOLATION_AND_LOCAL_GRAPHIC_SNAPSHOT_PASS");
})().catch(error=>{console.error(error);process.exitCode=1;});
