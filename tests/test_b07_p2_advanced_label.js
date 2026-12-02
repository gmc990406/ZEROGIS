"use strict";
const assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),path=require("node:path");
const WEB=path.resolve(__dirname,"../web");
class El{
 constructor(tag){this.tagName=tag;this.children=[];this.style={};this.dataset={};this.isConnected=true;this.textContent="";}
 setAttribute(n,v){this[n]=v;}append(c){this.children.push(c);c.isConnected=true;}replaceChildren(...x){this.children=x;}
 remove(){this.isConnected=false;}
}
const root=new El("div");root.clientWidth=900;root.clientHeight=600;
let features=[{id:1,geometry:{type:"Point",coordinates:[118,33]},properties:{__gw_label:"林地"} }];
const raw={
 getContainer(){return root;},getCanvas(){return {clientWidth:900,clientHeight:600}},
 getLayer(id){return id==="unit-circle"?{}:null;},getZoom(){return 14;},
 queryRenderedFeatures(){return features;},project(){return {x:450,y:300}},on(){},off(){}
};
const layer={id:"L",kind:"point",nativeMvt:true,visible:true,labeling:{enabled:true,field:"ZDDM",
  color:"#112233",halo:"#ffffff",size:15,haloWidth:1,minZoom:9,maxZoom:20,placement:"auto",
  font:"sans",priority:5,prefix:"",suffix:"",classes:[],rotation:45,offsetX:20,offsetY:-10,
  expression:'concat(\'宗地：\',"ZDDM",\'\')'}};
const ctx={window:null,document:{createElement:t=>new El(t)},console,Map,Set,Array,Object,Math,JSON,Number,String,Date,Error,
 requestAnimationFrame:fn=>{fn();return 1},GeoWorkspace:{state:{map:{raw},layers:[layer],geo:new Map([["L",{id:"unit"}]])}}};
ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(WEB,"gw-labels07.js"),"utf8"),ctx);
const L=ctx.GWLabels07,base=L.normalize(layer.labeling);
assert.equal(base.rotation,45);assert.equal(base.offsetX,20);
assert.equal(L.sourceField(features[0],base,true),"宗地：林地");
const expressions=[
 ['upper("ZDDM")',"Abc","ABC"],
 ['lower("ZDDM")',"AbC","abc"],
 ['trim("ZDDM")',"  林地  ","林地"],
 ['substr("ZDDM",2,2)',"ABCDEFGHI","BC"],
 ['concat(\'前-\',"ZDDM",\'-后\')',"中","前-中-后"],
 ['replace("ZDDM",\'a\',\'z\')',"banana","bznznz"],
 ['coalesce("ZDDM",\'无值\')',null,"无值"],
 ['"ZDDM"',"中文","中文"]
];
for(const [expr,value,want] of expressions){
 const config=L.normalize({...base,expression:expr});
 assert.equal(L.sourceField({properties:{__gw_label:value}},config,true),want,expr);
}
const cjk=L.normalize({...base,field:'名称',expression:'upper("名称")'});
assert.equal(L.sourceField({properties:{__gw_label:'中文地籍'}},cjk,true),'中文地籍');
for(const expr of [
 'evil("ZDDM")','upper("OTHER")','concat("ZDDM",1)','substr("ZDDM",0,2)',
 'coalesce("ZDDM",\'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\')',
 'replace("ZDDM",\'\',\'x\')','("ZDDM") || true','__proto__',
 'upper("ZDDM");alert(1)'
])assert.throws(()=>L.normalize({...base,expression:expr}),undefined,expr);
for(const spec of [{rotation:181},{offsetX:65},{offsetY:-65},{rotation:NaN}])
 assert.throws(()=>L.normalize({...base,...spec}));
L.refresh();
assert.equal(root.children.length,1);
const host=root.children[0];
assert.equal(host.dataset.labelCount,"1");
assert.equal(host.children[0].textContent,"宗地：林地");
assert.ok(host.children[0].style.cssText.includes("rotate(45deg)"));
assert.ok(host.children[0].style.cssText.includes("left:470.0px"));
assert.ok(host.children[0].style.cssText.includes("top:290.0px"));
layer.labeling.rotation=90;layer.labeling.offsetX=64;layer.labeling.offsetY=64;
L.refresh();
assert.equal(host.dataset.labelCount,"1");
layer.labeling.offsetX=0;layer.labeling.offsetY=0;layer.labeling.rotation=0;
layer.labeling.expression="upper(\"ZDDM\")";
features=[{id:2,geometry:{type:"Point",coordinates:[118,33]},properties:{__gw_label:"abc"}}];
L.refresh();
assert.equal(host.children[0].textContent,"ABC");
L.dispose();
console.log("B07_P2_SINGLE_FIELD_EXPRESSION_ROTATION_OFFSET_CJK_RENDER_PASS");
