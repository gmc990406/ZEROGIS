"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const WEB=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
class ElementStub{
 constructor(name=""){this.name=name;this.children=[];this.childNodes=[];this.dataset={};this.style={};this.hidden=false;this.classList={toggle(){},remove(){},add(){}};}
 append(...items){this.children.push(...items);}
 setAttribute(){}
 addEventListener(){}
 querySelector(selector){return selector===".doc-spacer"?spacer:null;}
 querySelectorAll(){return [];}
 insertBefore(){}
 remove(){}
}
const spacer=new ElementStub("spacer");
function context(){
 const events=new Map(),view={center:[32,118],zoom:10},size={x:800,y:600};
 const mapContainer={style:{},classList:{toggle(){},remove(){}}};
 const map={
  on(names,handler){for(const name of names.split(" ")){if(!events.has(name))events.set(name,[]);events.get(name).push(handler);}return this;},
  emit(name){for(const handler of events.get(name)||[])handler();},
  getCenter(){return {lat:view.center[0],lng:view.center[1]};},getZoom(){return view.zoom;},getSize(){return {...size};},
  setView(center,zoom){const changed=view.center[0]!==center[0]||view.center[1]!==center[1]||view.zoom!==zoom;view.center=[center[0],center[1]];view.zoom=zoom;if(changed){this.emit("zoomend");this.emit("moveend");}return this;},
  resize(center,nextSize){size.x=nextSize.x;size.y=nextSize.y;view.center=[center[0],center[1]];this.emit("moveend");},
  eachLayer(){},closePopup(){},removeLayer(){},addLayer(){},invalidateSize(){},
  getContainer(){return mapContainer;},dragging:{enable(){},disable(){}},
 };
 const state={map,layers:[],geo:new Map(),layer:null,feature:null,drafts:[],undone:[],quality:null,measureLine:null};
 const bar=new ElementStub("bar");bar.querySelector=selector=>selector===".doc-spacer"?spacer:null;
 const document={title:"",body:new ElementStub("body"),
  createElement:name=>new ElementStub(name),createDocumentFragment:()=>new ElementStub("fragment"),
  getElementById:()=>null,querySelector:selector=>selector===".document-tabs"?bar:null,addEventListener(){}};
 let activeTool="navpan";
 const ctx={document,Node:{TEXT_NODE:3},L:{Popup:class Popup{},latLng:(lat,lng)=>({lat,lng})},crypto:{randomUUID:()=>"bookmark-test-id"},AbortController,
  setInterval(){return 1;},clearInterval(){},requestAnimationFrame(fn){fn();},console,Map,Set,Array,Object,Math,JSON,Promise,Error,Number,String,Date,
  GeoWorkspace:{state,refresh(){},toast(){},log(){}},
  GWProject:{pushQuiet(){},popQuiet(){},noteEdit(){}},
  GWInteraction:{get activeTool(){return activeTool;},setTool(value){activeTool=value;},setActiveTool(value){activeTool=value;},refresh(){}},GWViewport:{cancel(){},onDocumentChanged(){}},
  GWRowSelection:{reset(){}},GWSystem:{selected:[],setSelection(){}}};
 ctx.window=ctx;ctx.globalThis=ctx;
 vm.createContext(ctx);
 vm.runInContext(fs.readFileSync(path.join(WEB,"map-documents-v07.js"),"utf8"),ctx);
 vm.runInContext(fs.readFileSync(path.join(WEB,"ui-system.js"),"utf8"),ctx);
 return {ctx,map,view,state};
}
(async()=>{
 const {ctx,map,view}=context();
 const snapshot={active_document_id:"a",documents:[
  {id:"a",name:"地图A",order:0,view:{center:[32,118],zoom:10},layers:[],bookmarks:[
   {id:"saved-a",name:"原始书签",center:[31.5,117.5],zoom:9}]},
  {id:"b",name:"地图B",order:1,view:{center:[30,116],zoom:8},layers:[],bookmarks:[]},
 ]};
 assert.equal((await ctx.GWDocuments.restoreSnapshot(snapshot)).length,0);
 ctx.GWDocuments.init();
 map.setView([33,119],11);map.setView([34,120],12);
 assert.equal(ctx.GWDocuments.previousView(),true);
 assert.deepEqual(view.center,[33,119]);assert.equal(view.zoom,11);
 assert.equal(ctx.GWDocuments.nextView(),true);
 assert.deepEqual(view.center,[34,120]);assert.equal(view.zoom,12);
 assert.equal(ctx.GWDocuments.previousView(),true);
 map.resize([35,121],{x:1000,y:700});
 assert.equal(ctx.GWDocuments.previousView(),true);
 assert.deepEqual(view.center,[32,118],"dock resize does not become a history step");
 map.setView([33,119],11);map.setView([34,120],12);
 assert.equal(ctx.GWDocuments.previousView(),true);
 map.setView([30,110],9);
 assert.equal(ctx.GWDocuments.nextView(),false,"a new navigation must discard the forward branch");
 const id=ctx.GWDocuments.addBookmark("工作区");assert.equal(id,"bookmark-test-id");
 assert.equal(ctx.GWDocuments.bookmarks.length,2);
 const aBookmark=ctx.GWDocuments.bookmarks.find(item=>item.id===id);
 assert.deepEqual(Array.from(aBookmark.center),[30,110]);
 assert.equal(ctx.GWDocuments.select("b"),true);
 assert.equal(ctx.GWDocuments.bookmarks.length,0,"bookmarks are isolated by map document");
 map.setView([29,109],7);
 assert.equal(ctx.GWDocuments.select("a"),true);
 assert.equal(ctx.GWDocuments.goBookmark(id),true);
 assert.deepEqual(view.center,[30,110]);assert.equal(view.zoom,9);
 assert.equal(ctx.GWDocuments.renameBookmark(id,"现场"),true);
 const saved=ctx.GWDocuments.captureSnapshot();
 assert.equal(saved.documents[0].bookmarks.find(item=>item.id===id).name,"现场");
 assert.equal(ctx.GWDocuments.deleteBookmark(id),true);
 assert.equal(ctx.GWDocuments.bookmarks.some(item=>item.id===id),false);
 assert.equal(ctx.GWDocuments.select("b"),true);
 assert.equal(ctx.GWDocuments.previousView(),true);
 assert.deepEqual(view.center,[30,116],"view history is isolated by map document");
 const staleLayer={id:"layer-from-a"};ctx.GeoWorkspace.state.layers=[{id:"layer-from-b"}];
 ctx.GWSystem.setSelection([{layer:staleLayer,feature:{id:99,properties:{}}}],{combine:"create"});
 assert.equal(ctx.GWSystem.selected.length,0,"late feature selections from another document are rejected");
 const scale=ctx.GWSystem.scaleDenominator(32,ctx.GWSystem.zoomForScale(50000,32));
 assert.ok(Math.abs(scale-50000)/50000<0.001,"1:50,000 conversion stays within 0.1% at 96 CSS DPI");
 assert.equal(ctx.GWSystem.zoomForScale(0,32),null);
 assert.equal(ctx.GWSystem.zoomForScale(50000,91),null);
 const flatMap={latLngToContainerPoint:p=>({x:p.lng,y:p.lat}),raw:{unproject:([x,y])=>({lng:x,lat:y})}};
 const circle=ctx.GWSystem.circleSelectionShape({lat:10,lng:20},{lat:10,lng:30},flatMap);
 const ring=circle.geometry.coordinates[0];
 assert.equal(circle.geometry.type,"Polygon");assert.equal(ring.length,65);
 assert.deepEqual(ring[0],ring.at(-1));
 assert.ok(Math.abs(Math.hypot(ring[0][0]-20,ring[0][1]-10)-10)<1e-9);
 assert.equal(ctx.GWSystem.circlePreviewPoints({lat:10,lng:20},{lat:10,lng:30},flatMap).length,64);
 assert.equal(ctx.GWSystem.circleSelectionShape({lat:10,lng:20},{lat:10,lng:22},flatMap),null,"tiny circle drags are ignored");
 const rectangle=ctx.GWSystem.rectangleSelectionShape({isValid:()=>true,
  getSouthWest:()=>({lat:1,lng:2}),getNorthEast:()=>({lat:3,lng:4})});
 assert.equal(JSON.stringify(rectangle.geometry.coordinates[0]),JSON.stringify([[2,1],[4,1],[4,3],[2,3],[2,1]]),"box selection becomes a closed polygon for exact geometry predicates");
 ctx.crypto.randomUUID=()=>"da9a4801-6130-48d5-8a72-c4052b4651d0";
 ctx.GWSystem.setMode("measurefeature");ctx.GWInteraction.setActiveTool("measurefeature");
 const measuredLayer={id:"measure-layer",name:"本地宗地"};ctx.GeoWorkspace.state.layers=[measuredLayer];
 const requests=[];
 ctx.fetch=async(url,options)=>{
  const body=JSON.parse(options.body);requests.push({url,options,body});
  return {ok:true,status:200,async json(){return {ok:true,schemaVersion:1,requestId:body.requestId,
   epoch:body.epoch,crs:"EPSG:4326",ellipsoid:"WGS84",geometryType:"POLYGON",
   vertexCount:5,lengthMeters:0,perimeterMeters:443770.9,areaSquareMeters:12308778361.4,elapsedMs:.1,
   ...(body.inputSchema==="source-feature/1"?{sourceFid:body.fid,geometrySource:"original-source-fid"}:{})};}};
 };
 const polygon={type:"Polygon",coordinates:[[[0,0],[1,0],[1,1],[0,1],[0,0]]]};
 assert.equal(await ctx.GWSystem.measureFeature(measuredLayer,{geometry:polygon}),true);
 assert.equal(requests[0].url,"/api/gis-v2/measure");
 assert.equal(requests[0].body.inputSchema,"geojson.geometry/2d");
 assert.equal(requests[0].body.crs,"EPSG:4326");
 assert.deepEqual(requests[0].body.geometry,polygon,"local feature measurement posts the original GeoJSON geometry");
 assert.equal(await ctx.GWSystem.measureFeature(measuredLayer,{id:7},{token:"session-token",fid:7}),true);
 assert.equal(requests[1].body.inputSchema,"source-feature/1");
 assert.equal(requests[1].body.fid,7);
 assert.equal("geometry" in requests[1].body,false,"native MVT uses original session-owned OGR FID without transferring geometry");
 console.log("P2_PER_DOCUMENT_VIEW_HISTORY_BOOKMARKS_SCALE_AND_CIRCLE_GEOMETRY_PASS");
})().catch(error=>{console.error(error);process.exitCode=1;});
