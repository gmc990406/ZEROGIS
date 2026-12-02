"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const WEB=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const source=n=>fs.readFileSync(path.join(WEB,n),"utf8");
const calls=[],paint=[],states=[],layers=new Map(),sources=new Map(),idleListeners=[];
const ctx={window:null,globalThis:null,console,Set,Map,Array,Object,Promise,Math,Number,String,Error,
 location:{host:"127.0.0.1:8000",origin:"http://127.0.0.1:8000"},
 document:{querySelector(){return null;},getElementById(){return null;}},
 requestAnimationFrame(){},setTimeout(){},maplibregl:{addProtocol(){},Popup:class{}}};
ctx.window=ctx;ctx.globalThis=ctx;
let activeId="A",delayStyle=null,sequence=0;
ctx.GWDocuments={get activeId(){return activeId;}};
const layer={id:"L",name:"Parcel",kind:"polygon",nativeMvt:true,visible:true,
 color:"#77aabb",opacity:.34,weight:2,radius:6,features:[],
 nativeRegistration:{id:"token-0",tileTemplate:"/api/gis-v2/tiles/token-0/{z}/{x}/{y}.pbf",
  layer:{kind:"polygon",bounds:[118,32,119,33]},overview:false}};
const raw={
 getSource:id=>sources.get(id),addSource:(id,source)=>sources.set(id,source),removeSource:id=>sources.delete(id),
 getLayer:id=>layers.get(id),addLayer:def=>layers.set(def.id,def),removeLayer:id=>layers.delete(id),
 setPaintProperty:(id,key,value)=>{paint.push({id,key,value});layers.get(id).paint[key]=value;},
 setFeatureState:(key,value)=>states.push({key,value}),moveLayer(){},
 once:(event,cb)=>idleListeners.push(cb)
};
const map={raw,_items:new Set(),_readyDo(fn){fn()}};
ctx.GeoWorkspace={state:{map,layers:[layer],geo:new Map()},refresh(){},toast(){}};
ctx.GWSystem={async api(url,options){
 calls.push({url,data:options?.data});
 if(url==="/api/gis-v2/style-fields")
  return {ok:true,fields:[{name:"用途",type:"string"},{name:"编号",type:"integer"}]};
 if(url==="/api/gis-v2/style-profile")
  return {ok:true,field:"用途",values:["耕地","住宅","道路"],sampleOnly:true,examined:2048,partial:true};
 if(url==="/api/gis-v2/style"){
  if(delayStyle){const pending=delayStyle;delayStyle=null;await pending;}
  const n=++sequence;
  return {id:"token-"+n,styleField:options.data.field,tileTemplate:"/api/gis-v2/tiles/token-"+n+"/{z}/{x}/{y}.pbf"};
 }
 throw Error("Unexpected route "+url);
}};
vm.createContext(ctx);
for(const n of ["maplibre-native.js","gw-symbology.js"])vm.runInContext(source(n),ctx);
const sym=ctx.GWSymbology,geo=ctx.GWMapLibre.nativeLayer(layer,layer.nativeRegistration);
ctx.GeoWorkspace.state.geo.set(layer.id,geo);
geo.addTo(map);
geo.select([9,12]);
assert.equal(states.length,2);
(async()=>{
 const opts=await sym.nativeFields(layer);
 assert.equal(opts.length,2);
 const sample=await sym.nativeValues(layer,"用途");
 assert.equal(sample.items.length,3);
 assert.equal(sample.examined,2048);
 assert.equal(sample.partial,true);
 const cfg={field:"用途",items:[{value:"耕地",color:"#117799"},{value:"住宅",color:"#bb6644"}],fallback:"#999999"};
 const a=await sym.enableNativeStyle(layer,geo,cfg);
 assert.equal(a.id,"token-1");
 assert.equal(layer.nativeRegistration.styleField,"用途");
 assert.equal(sources.get(geo.id).tiles[0].includes("token-1"),true);
 assert.equal(layer.categorized.field,"用途");
 const expr=layers.get(geo.id+"-fill").paint["fill-color"];
 assert.equal(expr[0],"case");
 assert.equal(expr[3][0],"match");
 assert.equal(expr[3][1][1][1],"__gw_category");
 assert.equal(expr[3].at(-1),"#999999");
 assert.equal(sym.serialize(layer).items.length,2);
 assert.ok(sym.legendHtml(layer).includes("用途"));
 assert.equal(idleListeners.length,1);
 idleListeners.shift()();
 assert.ok(states.some(x=>x.key.id===9&&x.value.selected===true));
 assert.ok(states.some(x=>x.key.id===12&&x.value.selected===true));
 const callsBefore=calls.length;
 await sym.enableNativeStyle(layer,geo,null);
 assert.equal(layer.nativeRegistration.styleField,"");
 assert.equal(sources.get(geo.id).tiles[0].includes("token-2"),true);
 assert.equal(layer.categorized,undefined);
 assert.equal(sym.serialize(layer),null);
 assert.equal(typeof layers.get(geo.id+"-fill").paint["fill-color"][3],"string");
 assert.equal(calls.length,callsBefore+1);
 // Promise resolves after user switches maps: never commit stale result.
 let resolve;delayStyle=new Promise(r=>resolve=r);
 const pending=sym.enableNativeStyle(layer,geo,cfg);
 await Promise.resolve();
 activeId="B";resolve();
 await assert.rejects(pending,/切换/);
 assert.equal(layer.nativeRegistration.styleField,"");
 assert.equal(sources.get(geo.id).tiles[0].includes("token-2"),true);
 console.log("B07B_NATIVE_FIELDS_REGISTER_STYLE_TOKEN_REPAINT_AND_FID_PRESERVED_PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
