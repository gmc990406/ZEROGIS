"use strict";
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path"),assert=require("node:assert/strict");
class Ctx{
 constructor(){this.data=new Uint8ClampedArray(24*24*4);this.strokeStyle="#ffffff";this.fillStyle="#ffffff";}
 clearRect(){} beginPath(){} moveTo(){} lineTo(){} stroke(){} fill(){} rect(){} arc(){} closePath(){} save(){} restore(){} translate(){}
 getImageData(x,y,w,h){return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)};}
}
const canvas={width:24,height:24,getContext(){return new Ctx();}};
const window={};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/gw-decor07.js"),"utf8"),
 {window,document:{createElement(){return Object.create(canvas)}},Math,Set,Number,Object,Array,JSON,Error,console});
const D=window.GWDecor07;
const base={marker:"circle",strokeColor:"#ffffff",strokeWidth:1,dash:"solid",pattern:"solid"};
assert.deepEqual(JSON.parse(JSON.stringify(D.normalize(base,"polygon"))),base);
for(const [raw,kind] of [
 [{marker:"square"},"polygon"],[{pattern:"dots"},"line"],
 [{marker:"diamond",pattern:"diagonal"},"point"],[{strokeWidth:9},"point"],
 [{strokeColor:"#GGAAAA"},"line"],[{dash:"dashed"},"line"],
 [{__proto__:"x",danger:1},"polygon"],[{marker:"cross",strokeWidth:NaN},"point"],
])assert.throws(()=>D.normalize(raw,kind));
assert.throws(()=>D.assertCompatible({...base,marker:"square"},
 {kind:"point",categorized:{field:"A",items:[]}}));
assert.throws(()=>D.assertCompatible({...base,pattern:"dots"},
 {kind:"polygon",advanced:{mode:"graduatedColor"}}));
const make=(kind,layer)=>{const layers=new Map(),paints=new Map(),images=new Map(),layouts=new Map();
 const id="native-L";
 const source={id};
 const l=(suffix,type)=>{layers.set(id+"-"+suffix,{id:id+"-"+suffix,type,source:id,"source-layer":"cadastre"});};
 if(kind==="polygon"){l("fill","fill");l("line","line");}
 if(kind==="line")l("line","line");
 if(kind==="point")l("circle","circle");
 const map={
 getLayer:id=>layers.get(id),setPaintProperty:(id,prop,v)=>paints.set(id+"|"+prop,v),
 getPaintProperty:(id,prop)=>paints.get(id+"|"+prop),addImage:(id,img)=>{assert.ok(img.data.length>0);images.set(id,img);},
 hasImage:id=>images.has(id),removeImage:id=>images.delete(id),
 addLayer:o=>{if(layers.has(o.id))throw Error("duplicate");layers.set(o.id,o);layouts.set(o.id,o.layout||{});},
 removeLayer:id=>layers.delete(id),setLayoutProperty:(id,prop,v)=>{layouts.get(id)[prop]=v;},
 getLayoutProperty:(id,prop)=>layouts.get(id)?.[prop]
 };
 const renderer={id,map:{raw:map},source};return {layer,renderer,map,layers,paints,images};
};
{
 const z=make("polygon",{kind:"polygon",color:"#aabbcc",weight:2,
  decoration:{...base,strokeColor:"#336699",strokeWidth:2,dash:"dashdot",pattern:"diagonal"}});
 assert.equal(D.apply(z.layer,z.renderer),true);
 assert.equal(z.paints.get("native-L-fill|fill-pattern").startsWith("native-L-fill"),true);
 assert.equal(z.images.size,1);
 assert.equal(z.paints.get("native-L-line|line-width"),2);
 assert.equal(z.paints.get("native-L-line|line-color")[3],"#336699");
 assert.deepEqual(JSON.parse(JSON.stringify(z.paints.get("native-L-line|line-dasharray"))),[3,1,1,1]);
 z.layer.decoration={...base,pattern:"dots"};
 D.apply(z.layer,z.renderer);assert.equal(z.images.size,1,"must evict stale texture");
 z.layer.decoration={...base};
 D.apply(z.layer,z.renderer);assert.equal(z.images.size,0);
 assert.equal(z.paints.get("native-L-fill|fill-pattern"),null);
}
{
 const z=make("point",{kind:"point",color:"#22aabb",radius:5.5,
  decoration:{...base,marker:"diamond",strokeColor:"#331122",strokeWidth:2}});
 D.apply(z.layer,z.renderer);
 assert.ok(z.layers.has("native-L-marker"));
 assert.equal(z.images.size,1);
 assert.ok(Array.isArray(z.paints.get("native-L-circle|circle-opacity")));
 z.layer.decoration={...base};
 D.apply(z.layer,z.renderer);
 assert.ok(!z.layers.has("native-L-marker"));
 assert.equal(z.images.size,0);
 assert.equal(z.paints.get("native-L-circle|circle-opacity"),1);
}
{
 const z=make("line",{kind:"line",color:"#11aaff",decoration:{...base,dash:"dot"}});
 D.apply(z.layer,z.renderer);
 assert.deepEqual(JSON.parse(JSON.stringify(z.paints.get("native-L-line|line-dasharray"))),[1,2]);
}
console.log("B07_DECOR_POINT_LINE_POLYGON_TEXTURE_LIFECYCLE_PASS");