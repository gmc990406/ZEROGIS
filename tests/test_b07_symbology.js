"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const web=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const ctx={window:null,console,Map,Set,JSON,Array,Object,String,Number,Math,Error,Date};
ctx.window=ctx;ctx.GeoWorkspace={state:null,toast(){}};
ctx.document={querySelector(){return null}};
vm.createContext(ctx);
const load=name=>vm.runInContext(fs.readFileSync(path.join(web,name),"utf8"),ctx,{filename:name});
load("gw-symbology.js");
const symbol=ctx.GWSymbology;
const layer={id:"L-a",name:"宗地<危险>",kind:"polygon",visible:true,color:"#2277cc",opacity:.3,weight:2,
 sourcePath:"C:\\Data\\demo.geojson",sourceLayer:"Parcels",crs:"EPSG:4326",
 features:[{properties:{土地用途:"住宅",面积:200}},
           {properties:{土地用途:"道路",面积:100}},
           {properties:{土地用途:"住宅",面积:145}},
           {properties:{土地用途:"工业",面积:250}}]};
assert.ok(symbol.fields(layer).includes("土地用途"));
assert.equal(symbol.values(layer,"土地用途").items.length,3);
assert.equal(symbol.supported(layer),true);
const cats={field:"土地用途",items:[
 {value:"住宅",color:"#FF0033"},
 {value:"道路",color:"#22cc99"}],fallback:"#999999"};
symbol.setCategorized(layer,cats);
assert.equal(layer.categorized.items[0].color,"#ff0033");
const paint=[];const geo={setStyle(o){paint.push(o);return this;}};
assert.equal(symbol.apply(layer,geo),true);
assert.equal(paint.length,1);
const expr=paint[0].color;
assert.equal(expr[0],"match");
assert.equal(expr[1][0],"to-string");
assert.equal(expr[1][1][1],"土地用途");
assert.equal(expr.at(-1),"#999999");
assert.equal(expr[2],"住宅");
assert.equal(expr[3],"#ff0033");
assert.equal(paint[0].fillOpacity,.3);
assert.equal(paint[0].weight,2);
assert.equal(symbol.serialize(layer).field,"土地用途");
assert.ok(symbol.legendHtml(layer).includes("&lt;危险&gt;"));
assert.equal(symbol.legendHtml(layer).includes("宗地<危险>"),false,"XSS-safe legend");
for(const wrong of [
 {field:"土地用途",items:[{value:"a",color:"red"}],fallback:"#000000"},
 {field:"土地用途",items:[],fallback:"#000000"},
 {field:"土地用途",items:[{value:"a",color:"#000000"},{value:"a",color:"#111111"}],fallback:"#000000"},
 {field:"foo\nbar",items:[{value:"a",color:"#000000"}],fallback:"#000000"},
 {field:"土地用途",items:[{value:"a",color:"#000000"}],fallback:"#000000",unexpected:7},
])assert.throws(()=>symbol.normalizeCategorized(wrong));
assert.throws(()=>symbol.setCategorized({...layer,nativeMvt:true},cats),/GDB/);
assert.throws(()=>symbol.setCategorized({...layer,features:[{properties:{a:1}}]},cats),/分类字段/);
symbol.setSingle(layer,{color:"#BADA55",opacity:.7,weight:5,radius:11});
assert.equal(layer.categorized,undefined);
assert.equal(layer.color,"#bada55");
symbol.apply(layer,geo);
assert.equal(paint[1].color,"#bada55");
assert.equal(paint[1].weight,5);
assert.equal(paint[1].radius,11);
assert.equal(symbol.serialize(layer),null);
const native={...layer,nativeMvt:true};
const nativeStyles=[];symbol.apply(native,{setStyle:o=>nativeStyles.push(o)});
assert.equal(typeof nativeStyles[0].color,"string");
assert.equal(nativeStyles[0].radius,11);
assert.equal(symbol.legendHtml(native),"");
const endless={...layer,features:Array.from({length:27},(_,i)=>({properties:{土地用途:"类别-"+i}}))};
const sampled=symbol.values(endless,"土地用途");
assert.equal(sampled.items.length,12);
assert.equal(sampled.partial,true);
const huge={...layer,features:Array(525720).fill({properties:{土地用途:"住宅"}})};
assert.equal(symbol.values(huge,"土地用途").examined,3000,"only a bounded preview may be scanned");
assert.ok(symbol.fields(huge).includes("土地用途"));
console.log("B07_SYMBOLOGY_PURE_RENDERER_CLASSIFICATION_PASS 525720_RECORD_BOUNDED_SAMPLE");
