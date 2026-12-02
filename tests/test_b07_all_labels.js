"use strict";
const vm=require("node:vm"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const WEB=path.resolve(__dirname,fs.existsSync(path.resolve(__dirname,"../target/web"))?"../target/web":"../web");
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.style={};this.dataset={};this.isConnected=true;this.textContent="";}
 setAttribute(k,v){this[k]=v;}
 append(x){this.children.push(x);x.isConnected=true;}
 replaceChildren(...items){this.children=items;}
 remove(){this.isConnected=false;}
}
const root=new Element("div");
root.clientWidth=800;root.clientHeight=550;
const seen=[],evt=new Map();
let zoom=13,calls=0,features;
const raw={
 getContainer(){return root;},getCanvas(){return {clientWidth:800,clientHeight:550}},
 getLayer(id){return id==="native-L-fill"?{}:null},
 getZoom(){return zoom},queryRenderedFeatures(){
  calls++;return features;
 },project({lng,lat}){return {x:400,y:275}},
 on(name,fn){evt.set(name,fn)},off(name){evt.delete(name)}
};
const layer={id:"L",name:"矢量 GDB",kind:"polygon",visible:true,nativeMvt:true,
 labeling:{enabled:true,field:"名称",color:"#2d3748",halo:"#ffffff",
  size:16,haloWidth:1,minZoom:9,maxZoom:19,placement:"auto",
  font:"sans",priority:5,prefix:"【",suffix:"】",classes:[]}};
const graphic={id:"native-L"};
const ctx={window:null,document:{createElement:tag=>new Element(tag)},
 console,Map,Set,Number,String,Array,Object,Math,JSON,Date,Error,
 requestAnimationFrame:fn=>{fn();return 1},GeoWorkspace:{state:{map:{raw},layers:[layer],geo:new Map([["L",graphic]])}}};
ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(WEB,"gw-labels07.js"),"utf8"),ctx);
const labels=ctx.GWLabels07;
features=[{id:5,geometry:{type:"Polygon",coordinates:[[[118,32],[118.1,32],[118.1,32.1],[118,32.1],[118,32]]]},properties:{__gw_label:"汉字地块一号"}},
          {id:5,geometry:{type:"Polygon",coordinates:[[[118,32],[118.1,32],[118.1,32.1],[118,32.1],[118,32]]]},properties:{__gw_label:"汉字地块一号"}}];
labels.refresh();
assert.equal(root.children.length,1);
let host=root.children[0];
assert.equal(host.dataset.labelCount,"1");
assert.equal(host.children[0].textContent,"【汉字地块一号】");
assert.ok(host.children[0].style.cssText.includes("Microsoft YaHei"));
assert.equal(evt.size,5);
assert.equal(calls,48,"bounded 8×6 viewport coverage after performance optimization");
zoom=7;labels.refresh();
assert.equal(host.dataset.labelCount,"0","overview must not claim detail labels");
zoom=14;layer.labeling.enabled=false;labels.refresh();
assert.equal(host.dataset.labelCount,"0");
layer.labeling.enabled=true;
features=[{id:12,geometry:{type:"Polygon",coordinates:[[[118,32],[118.1,32],[118.1,32.1],[118,32.1],[118,32]]]},properties:{__gw_label:"</span><script>alert(1)</script>"}}];
labels.refresh();
assert.equal(host.children.length,1);
assert.equal(host.children[0].textContent,"【</span><script>alert(1)</script>】");
assert.equal(host.children[0].children.length,0,"untrusted label must stay textContent");
labels.dispose();
assert.equal(evt.size,0);
console.log("B07_ALL_OFFLINE_CJK_VIEWPORT_COLLISION_ZOOM_XSS_AND_DISPOSE_PASS");
