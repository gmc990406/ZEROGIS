"use strict";
const vm=require("node:vm"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const src=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
let now=1000,timers=[],num=0,label="初始标注";
class Node{
 constructor(tag){this.tag=tag;this.dataset={};this.style={};this.children=[];this.isConnected=true;}
 setAttribute(){}
 append(el){this.children.push(el);el.isConnected=true;}
 replaceChildren(){this.children=[];}
 remove(){this.isConnected=false;}
}
const container=new Node("div");container.clientWidth=640;container.clientHeight=480;
const raw={
 getContainer(){return container},getCanvas(){return {clientWidth:640,clientHeight:480}},
 getLayer(id){return id==="gl-gw-1-circle"?{type:"circle"}:null},
 getZoom(){return 14},project(){return {x:320,y:240}},
 queryRenderedFeatures(){return [{id:1,geometry:{type:"Point",coordinates:[118,32]},properties:{标注:label}}]},
 on(){},off(){}
};
const layer={id:"L",kind:"point",visible:true,labeling:{enabled:true,field:"标注"},nativeMvt:false};
const DateMock={now:()=>now};
const ctx={window:null,console,Date:DateMock,Math,Array,Object,Set,Map,Number,String,Error,
 document:{createElement:x=>new Node(x)},
 GeoWorkspace:{state:{map:{raw},geo:new Map([["L",{id:"gl-gw-1"}]]),layers:[layer]}},
 requestAnimationFrame:cb=>{cb();return ++num},
 cancelAnimationFrame(){},setTimeout:(cb,ms)=>{timers.push({cb,ms});return timers.length},
 clearTimeout(){}};
ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(src,"gw-labels07.js"),"utf8"),ctx);
const L=ctx.GWLabels07;
L.schedule();
assert.equal(container.children[0].children[0].textContent,"初始标注");
now=1010;
label="变更后的标注";
L.schedule();
assert.equal(timers.length,1,"a refresh inside throttle window must be re-scheduled, not dropped");
now=1100;
timers.shift().cb();
assert.equal(container.children[0].children[0].textContent,"变更后的标注");
L.dispose();
console.log("B07_OFFLINE_LABEL_REFRESH_NOT_DROPPED_DURING_THROTTLE_PASS");
