"use strict";
const path=require("node:path"),fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const src=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
class Node {
 constructor(type){this.type=type;this.style={};this.dataset={};this.children=[];this.isConnected=true;}
 setAttribute(n,v){this[n]=v;}append(n){this.children.push(n);}
 replaceChildren(){this.children=[];}remove(){this.isConnected=false;}
}
const root=new Node("div");root.clientWidth=800;root.clientHeight=480;
let queries=0,events=new Map(),zoom=15;
const feature={type:"Feature",id:1001,geometry:{type:"Point",coordinates:[120,33]},properties:{"名称":"中文标注甲"}};
const raw={
 getLayer(name){return name==="gl-gw-1-circle"?{type:"circle"}:null},
 getCanvas(){return {clientWidth:800,clientHeight:480}},
 getContainer(){return root},
 getZoom(){return zoom},
 project(lnglat){return {x:lnglat.lng*3,y:lnglat.lat*4}},
 queryRenderedFeatures(box,opts){queries++;return [feature]},
 on(name,fn){events.set(name,fn)},off(name){events.delete(name)}
};
const layer={id:"p1",name:"汉字点",kind:"point",nativeMvt:false,visible:true,
 labeling:{enabled:true,field:"名称",color:"#225588",halo:"#ffffff",size:15,haloWidth:1,
 minZoom:9,maxZoom:22,placement:"point",font:"sans",priority:5,prefix:"",suffix:"",classes:[]}};
const render={id:"gl-gw-1"};
const timers=[];
const ctx={window:null,console,Date,Math,Number,String,Set,Map,Array,Object,
 document:{createElement:type=>new Node(type)},
 GeoWorkspace:{state:{map:{raw},layers:[layer],geo:new Map([["p1",render]])}},
 setTimeout:(cb,ms)=>{timers.push({cb,ms});return timers.length},clearTimeout:()=>{},
 requestAnimationFrame:cb=>{cb();return 1},cancelAnimationFrame(){}};
ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(src,"gw-labels07.js"),"utf8"),ctx);
const L=ctx.GWLabels07;
const location=L.position(feature,raw,[20,20]);
assert.deepEqual({x:location.x,y:location.y},{x:360,y:132},"labels must follow actual geometry, not center of arbitrary query cell");
L.refresh();
assert.equal(root.children.length,1);
assert.equal(root.children[0].children[0].textContent,"中文标注甲");
assert.ok(root.children[0].children[0].style.cssText.includes("left:360.0px"));
assert.ok(root.children[0].children[0].style.cssText.includes("top:132.0px"));
assert.ok(queries<=60,"scanning 160 cells per layer per refresh is too expensive for 1M-feature GDB");
assert.ok(queries>=24);
assert.equal(events.size,5);
events.get("movestart")();
assert.equal(root.children[0].style.visibility,"hidden","labels must hide while map is dragged");
L.refresh();
assert.equal(root.children[0].style.visibility,"visible","recompute labels after movement");
raw.project=()=>({x:2,y:2});
L.refresh();
assert.equal(root.children[0].dataset.labelCount,"0","labels crossing viewport borders must be omitted");
L.dispose();
assert.equal(events.size,0);
console.log("B07_REAL_LABEL_GEOMETRY_ANCHOR_BOUNDED_VIEWPORT_QUERY_PASS");
