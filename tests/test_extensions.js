// Regression test: command registration, rollback, dependency and lifecycle.
"use strict";
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
async function run(){
 const events=[],messages=[];
 const window={GeoWorkspace:{toast:(...args)=>messages.push(args)},GWSystem:{selected:[]}};
 const document={dispatchEvent:e=>events.push(e.type)};
 class CustomEvent{constructor(type,detail){this.type=type;this.detail=detail;}}
 vm.runInNewContext(fs.readFileSync("web/gw-extensions.js","utf8"),
  {window,document,CustomEvent,Map,Set,Object,Error,Promise,console});
 const host=window.GWExtensions,history=[];
 assert.equal(host.status,"initializing");
 const count=host.registerCore({地图:[["工具",[["工具","box","fit"],["样式","box","symbolLibrary"]]]]},
  id=>history.push(id),[["任务中心","tasks","系统"]]);
 assert.equal(count,3);
 assert.equal(host.execute("symbolLibrary"),true);
 assert.deepEqual(history,["symbolLibrary"]);
 const p={id:"gis.unit-test",version:"1.0.0",apiVersion:1,
  capabilities:["ui.commands","ui.ribbon"],requires:[],
  commands:[{id:"gis.unit-test.echo",title:"测试动作"}],
  ribbon:[{tab:"地图",group:"扩展工具",command:"gis.unit-test.echo",icon:"box"}]};
 host.install(p,{"gis.unit-test.echo":ctx=>ctx.toast("plugin ok")});
 assert.equal(host.layout().地图.at(-1)[0],"扩展工具");
 assert.equal(host.execute("gis.unit-test.echo"),true);
 assert.equal(messages.at(-1)[0],"plugin ok");
 assert.equal(host.setEnabled(p.id,false),true);
 assert.equal(host.has("gis.unit-test.echo"),false);
 assert.equal(host.layout().地图.length,1);
 assert.equal(host.setEnabled(p.id,true),true);
 assert.equal(host.has("gis.unit-test.echo"),true);
 assert.throws(()=>host.install(p,{"gis.unit-test.echo":()=>{}}));
 assert.equal(host.plugins.length,1);
 assert.throws(()=>host.install({...p,id:"gis.bad-plugin",commands:[{id:"gis.unit-test.echo",title:"X"}]},
  {"gis.unit-test.echo":()=>{}}));
 assert.equal(host.plugins.length,1);
 const child={id:"gis.child-plugin",version:"1.0.0",apiVersion:1,requires:[p.id],
  capabilities:["ui.commands"],commands:[{id:"gis.child-plugin.action",title:"子动作"}]};
 host.install(child,{"gis.child-plugin.action":()=>{}});
 assert.throws(()=>host.uninstall(p.id));
 assert.equal(host.uninstall(child.id),true);
 assert.equal(host.uninstall(p.id),true);
 assert.equal(host.has("gis.unit-test.echo"),false);
 assert.equal(host.has("fit"),true);
 assert.equal(host.layout().地图.length,1);
 assert.ok(events.length>=7);
 console.log("EXTENSION_HOST_TEST_PASS",JSON.stringify({core:count,events:events.length,plugins:host.plugins.length}));
}
async function verifyReferenceDispatch(){
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const ROOT=path.resolve(__dirname,"..");
async function verify(base){
 const calls=[],messages=[],events=[];
 const sys={
  openVctFiles:id=>calls.push("vct:"+id),
  openLayerConnection:(type,locked,id)=>calls.push("service:"+type+":"+locked+":"+id),
  chooseLocal:options=>calls.push("picker:"+options.command),
  pasteContent:()=>calls.push("paste"),
  pasteSpecialContent:()=>calls.push("special"),
  copyContent:cut=>calls.push(cut?"cut":"copy"),
  copyContentPath:()=>calls.push("path"),
  newMap:()=>{calls.push("newmap");return Promise.resolve("map-id");},
  selectByAttribute:()=>{calls.push("selectattr");return true;},
  selectByLocation:()=>{calls.push("selectloc");return true;},
  clearSelection:()=>{calls.push("clearselect");return true;},
  route:id=>{calls.push("core:"+id);return true;}
 };
 const context={console,URL,queueMicrotask,setTimeout,clearTimeout,CustomEvent:class{constructor(type){this.type=type;}},
  document:{addEventListener(){},dispatchEvent:e=>events.push(e.type),querySelector(){return null;}},
  GeoWorkspace:{state:{map:{}},toast:(message)=>messages.push(message)},GWDocuments:{activeId:"qa"},GWFileBrowser:{},GWSystem:sys,GWInteraction:{activeTool:"navpan",setTool(id){this.activeTool=id;calls.push("tool:"+id);return true;}},
  localStorage:{getItem:()=>null,setItem(){}},addEventListener(){}};
 context.window=context;context.legacyCommand=id=>sys.route(id);context.GWMapTools={startSwipe:()=>{calls.push("swipe");return true;},startCompare:()=>{calls.push("compare");return true;}};
 context.fetch=async url=>({ok:true,json:async()=>JSON.parse(fs.readFileSync(path.join(base,url.replace(/^\//,"")),"utf8"))});
 vm.createContext(context);
 const load=file=>vm.runInContext(fs.readFileSync(path.join(base,file),"utf8"),context,{filename:path.join(base,file)});
 load("gw-extensions.js");
 const app=fs.readFileSync(path.join(base,"app.js"),"utf8");
 const start=app.indexOf("const legacyConfig="),end=app.indexOf("function ribbonEntry(",start);
 assert.ok(start>=0&&end>start,"real app command registration block is present");
 vm.runInContext(app.slice(start,end),context);
 assert.equal(context.GWExtensions.has("pastespecial"),true,"special paste must be registered for menu targets and Ctrl+Shift+V");
 load("ribbon-reference.js");await load("extensions/gis.ref-map/plugin.js");
 const host=context.GWExtensions;
 assert.equal(host.has("gis.ref-map.g1-a1.item2"),true,"shipped plugin must install: "+messages.join("; "));
 const group=host.layout()["地图"].find(([name])=>name==="剪贴板");
 const child=group[1].flatMap(item=>item[3].children||[]).find(item=>item.command==="gis.ref-map.g1-a1.item2");
 assert.ok(child,"real dropdown must contain special paste");
 assert.equal(child.target,"pastespecial","dropdown must resolve to the real core handler");
 assert.notEqual(child.status,"placeholder","implemented action cannot remain a placeholder");
 const pairs=[["gis.ref-map.g1-a1.item2","special"],["gis.ref-map.g1-a1.item1","paste"],
  ["gis.ref-map.g1-a2","cut"],["gis.ref-map.g1-a3","copy"],["gis.ref-map.g1-a4","path"],["gis.ref-map.g2-a1","newmap"]];
 for(const [id,expected] of pairs){assert.equal(host.execute(id),true);assert.equal(calls.at(-1),expected,id+" must use the plugin handler");}
 assert.equal(host.execute(child.target),true);assert.equal(calls.at(-1),"core:pastespecial");
 const selGroup=host.layout()["地图"].find(([name])=>name==="选择");
 assert.ok(selGroup,"地图 Ribbon 必须包含选择分组");
 const selChildren=selGroup[1].find(item=>item[2]==="gis.ref-map.g5-a1")?.[3]?.children||[];
 assert.deepEqual(selChildren.map(c=>[c.command,c.target]),[
  ["gis.ref-map.g5-a1.item1","select"],
  ["gis.ref-map.g5-a1.item2","selectbox"],
  ["gis.ref-map.g5-a1.item3","selectpolygon"]
 ]);
 assert.ok(selChildren.every(c=>c.status!=="placeholder"),"选择下拉子项均已实现，不应为 placeholder");
 const selPairs=[
  ["gis.ref-map.g5-a1","tool:select"],
  ["gis.ref-map.g5-a1.item1","tool:select"],
  ["gis.ref-map.g5-a1.item2","tool:selectbox"],
  ["gis.ref-map.g5-a1.item3","tool:selectpolygon"],
  ["gis.ref-map.g5-a2","selectattr"],
  ["gis.ref-map.g5-a3","selectloc"],
  ["gis.ref-map.g5-a4","clearselect"]
 ];
 for(const [id,expected] of selPairs){assert.equal(host.execute(id),true);assert.equal(calls.at(-1),expected,id+" must dispatch selection handler");}
 assert.equal(host.has("vctimport"),true);
 host.execute("gis.ref-map.g3-a9");assert.equal(calls.at(-1),"vct:gis.ref-map.g3-a9");
 host.execute("gis.ref-map.g3-a4");assert.equal(calls.at(-1),"picker:gis.ref-map.g3-a4",
  "the actual path entry must retain its typed-path command identity");
 const layerGroup=host.layout()["地图"].find(([name])=>name==="图层");
 assert.equal(layerGroup[1].find(item=>item[0]==="从路径添加数据")[2],"gis.ref-map.g3-a4");
 for(const [id,type,locked] of [
  ["gis.ref-map.g3-a2.item3","database",true],["gis.ref-map.g3-a2.item4","auto",false],
  ["gis.ref-map.g3-a3.item1","wms",true],["gis.ref-map.g3-a3.item2","wmts",true],
  ["gis.ref-map.g3-a3.item3","xyz",true],["gis.ref-map.g3-a3.item4","wfs",true]]){
  host.execute(id);assert.equal(calls.at(-1),"service:"+type+":"+locked+":"+id);
 }
 assert.ok(!messages.some(x=>/待移植|暂不可调用|失败/.test(x)),messages.join("\n"));
 host.execute("gis.ref-map.g7-a2");assert.equal(calls.at(-1),"swipe","卷帘命令必须分发到 GWMapTools.startSwipe");
 host.execute("gis.ref-map.g7-a3");assert.equal(calls.at(-1),"compare","文档对比命令必须分发到 GWMapTools.startCompare");
 console.log("SPECIAL_PASTE_DISPATCH_PASS",path.relative(ROOT,base));
}
for(const base of (process.argv.length>2?process.argv.slice(2):["web","release/web"]))await verify(path.resolve(ROOT,base));
}
run().then(verifyReferenceDispatch).catch(err=>{console.error(err);process.exitCode=1;});