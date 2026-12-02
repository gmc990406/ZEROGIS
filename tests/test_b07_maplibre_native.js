"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const src=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const ctx={window:null,globalThis:null,console,Map,Set,Array,Object,Promise,Math,Number,String,Error,TypeError,
 AbortController,DOMException,setTimeout,clearTimeout,
 location:{host:"127.0.0.1:8000",origin:"http://127.0.0.1:8000"},
 document:{getElementById(){return null}},requestAnimationFrame(){}};
ctx.window=ctx;ctx.globalThis=ctx;
const protocols=new Map();
ctx.maplibregl={addProtocol(name,handler){protocols.set(name,handler);},Popup:class{}};
ctx.GeoWorkspace={state:{map:null},toast(){}};
vm.createContext(ctx);
for(const f of ["maplibre-native.js","gw-symbology.js"])
 vm.runInContext(fs.readFileSync(path.join(src,f),"utf8"),ctx);
function surface(){
 const sources=new Map(),layers=new Map(),paintCalls=[],featureCalls=[];
 const raw={
  getSource:id=>sources.get(id),addSource:(id,source)=>sources.set(id,{...source,setTiles(tiles){this.tiles=tiles;}}),removeSource:id=>sources.delete(id),
  getLayer:id=>layers.get(id),addLayer:def=>layers.set(def.id,def),removeLayer:id=>layers.delete(id),
  setPaintProperty:(id,key,v)=>{paintCalls.push({id,key,v});layers.get(id).paint[key]=v;},
  setFeatureState:(key,obj)=>featureCalls.push({key,obj}),moveLayer(){},
 };
 return {map:{raw,_items:new Set(),_readyDo(fn){fn()}},sources,layers,paintCalls,featureCalls};
}
const poly={id:"fid-original",kind:"polygon",color:"#2288bb",opacity:.33,weight:2,radius:6};
const data={layer:{kind:"polygon",bounds:[118,32,119,33]},tileTemplate:"/api/gis-v2/tiles/test/{z}/{x}/{y}",overview:false};
const surfaceA=surface(),native=ctx.GWMapLibre.nativeLayer(poly,data);
native.addTo(surfaceA.map);
const fill=surfaceA.layers.get(native.id+"-fill"),outline=surfaceA.layers.get(native.id+"-line");
assert.ok(fill&&outline);
assert.equal(fill.paint["fill-opacity"],.33);
assert.equal(outline.paint["line-width"],2);
ctx.GWSymbology.setSingle(poly,{color:"#ffaa44",opacity:.55,weight:4,radius:9});
ctx.GWSymbology.apply(poly,native);
assert.equal(fill.paint["fill-opacity"],.55);
assert.equal(outline.paint["line-width"],4);
assert.equal(outline.paint["line-color"][0],"case");
assert.equal(poly.color,"#ffaa44");
native.select([12,50]);
assert.equal(surfaceA.featureCalls.length,2);
assert.equal(surfaceA.featureCalls[0].key.id,12);
assert.equal(surfaceA.featureCalls[1].key.id,50);
assert.equal(surfaceA.featureCalls[0].obj.selected,true);
native.updateRegistration({...data,id:"updated",tileTemplate:"/api/gis-v2/tiles/updated/{z}/{x}/{y}.pbf"});
assert.equal(surfaceA.layers.get(fill.id),fill);
assert.equal(surfaceA.sources.get(native.id).tiles[0],"gw://127.0.0.1:8000/api/gis-v2/tiles/updated/{z}/{x}/{y}.pbf");
assert.equal(surfaceA.featureCalls.filter(call=>call.key.id===12&&call.obj.selected).length,2);
native.remove();native.addTo(surfaceA.map);
assert.equal(surfaceA.featureCalls.filter(call=>call.key.id===12&&call.obj.selected).length,3);
const surfaceB=surface(),point={id:"p",kind:"point",color:"#aabbcc",radius:7};
const pointGroup=ctx.GWMapLibre.nativeLayer(point,{...data,layer:{...data.layer,kind:"point"}});
pointGroup.addTo(surfaceB.map);
const circle=surfaceB.layers.get(pointGroup.id+"-circle");
assert.equal(circle.paint["circle-radius"],7);
ctx.GWSymbology.apply({...point,color:"#bb99aa",radius:11,opacity:.5,weight:2},pointGroup);
assert.equal(circle.paint["circle-radius"],11);
const geo=ctx.L.geoJSON({type:"FeatureCollection",features:[
 {type:"Feature",id:1,geometry:{type:"Point",coordinates:[118,32]},properties:{用途:"耕地"}}]});
const surfaceC=surface();geo.addTo(surfaceC.map);
const geoLayer={id:"geo",kind:"point",color:"#88aa66",opacity:.4,radius:6,features:[{properties:{用途:"耕地"}}]};
ctx.GWSymbology.setCategorized(geoLayer,{field:"用途",items:[{value:"耕地",color:"#aaccdd"}],fallback:"#555555"});
ctx.GWSymbology.apply(geoLayer,geo);
function containsCategory(expression){
 if(!Array.isArray(expression))return false;
 return expression[0]==="match"&&JSON.stringify(expression[1])===JSON.stringify(["to-string",["get","用途"]])&&expression.includes("#aaccdd")||
  expression.some(containsCategory);
}
assert.ok(surfaceC.paintCalls.some(x=>x.key==="circle-color"&&containsCategory(x.v)),
 "Categorized point paint must preserve the field match inside the selection expression");
assert.ok(surfaceC.sources.has(geo.id));
async function tileRecovery(){
 const calls=new Map();
 const ready={ok:true,arrayBuffer:async()=>new Uint8Array([1]).buffer};
 const pending={ok:false,status:409,headers:{get:()=>".2"},json:async()=>({code:"SOURCE_WRITE_PENDING"})};
 ctx.fetch=async url=>{
  const tag=url.split("/")[6],attempt=(calls.get(tag)||0)+1;
  calls.set(tag,attempt);
  if(tag==="network"&&attempt===1)throw new TypeError("Failed to fetch");
  if((tag==="saving-a"||tag==="saving-b")&&attempt===1||tag==="obsolete")return pending;
  return ready;
 };
 const get=(tag,controller=new AbortController())=>protocols.get("gw")(
  {url:"gw://127.0.0.1:8000/api/gis-v2/tiles/"+tag+"/0/0/0.pbf"},controller);
 const a=get("saving-a"),b=get("saving-b"),duplicate=get("saving-a");
 await get("other-layer");
 assert.equal(calls.get("saving-a"),1,"the pending write must release the request slot");
 await Promise.all([a,b,duplicate]);
 assert.equal(calls.get("saving-a"),2,"same tile must share the retry");
 await get("network");
 assert.equal(calls.get("network"),2);
 const old=new AbortController(),obsolete=get("obsolete",old);
 old.abort();
 await assert.rejects(obsolete,{name:"AbortError"});
 await new Promise(resolve=>setTimeout(resolve,240));
 assert.equal(calls.get("obsolete"),1,"cancelled tiles must not retry");
 console.log("B07_NATIVE_MVT_SELECTION_AND_TILE_RECOVERY_PASS");
}
tileRecovery().catch(error=>{console.error(error);process.exitCode=1;});
