"use strict";
const path=require("node:path"),fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const src=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const painting=[],actual=new Map(),sources=new Map();
const raw={
 getLayer(id){return actual.get(id)},
 addLayer(layer){actual.set(layer.id,JSON.parse(JSON.stringify(layer)))},
 removeLayer(id){actual.delete(id)},
 getSource(id){return sources.get(id)},
 addSource(id,data){sources.set(id,{...data,setData(next){this.data=next}})},
 removeSource(id){sources.delete(id)},
 moveLayer(id){},
 setPaintProperty(id,field,value){painting.push([id,field,value]);actual.get(id).paint[field]=value}
};
const map={raw,_items:new Set(),_readyDo(f){f()}};
const ctx={window:null,globalThis:null,console,Set,Map,Array,Object,Math,Number,String,JSON,Promise,Error,
 location:{host:"127.0.0.1:8888",origin:"http://127.0.0.1:8888"},
 document:{getElementById(){return null}},requestAnimationFrame(){},
 maplibregl:{addProtocol(){},Popup:class{}},
 GeoWorkspace:{state:{map}}};
ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(src,"maplibre-native.js"),"utf8"),ctx,{filename:"maplibre-native.js"});
const f={type:"Feature",properties:{value:4},geometry:{type:"Point",coordinates:[118,32]}};
const poly=ctx.L.geoJSON({type:"FeatureCollection",features:[f]},{
 color:"#112233",fillColor:"#112233",weight:1.5,radius:5,fillOpacity:.5
});
poly.addTo(map);
const source=poly.id;
assert.equal(actual.get(source+"-circle").paint["circle-radius"],5);
const radius=["case",["has","value"],["step",["get","value"],4,8,12],6];
const weight=["case",["has","value"],["step",["get","value"],2,8,7],2];
poly.setStyle({color:"#cc5522",fillColor:"#aa7788",radius,weight,fillOpacity:.7});
assert.deepEqual(actual.get(source+"-circle").paint["circle-radius"],radius,"dynamic point radius must reach actual MapLibre canvas");
assert.deepEqual(actual.get(source+"-line").paint["line-width"],weight,"dynamic line width must reach actual MapLibre canvas");
assert.equal(actual.get(source+"-fill").paint["fill-opacity"],.7);
poly.setStyle({radius:13,weight:6});
assert.equal(actual.get(source+"-circle").paint["circle-radius"],13);
assert.equal(actual.get(source+"-line").paint["line-width"],6);
console.log("B07_REAL_MAPLIBRE_GEOJSON_RADIUS_WIDTH_DYNAMIC_RENDER_PASS");
