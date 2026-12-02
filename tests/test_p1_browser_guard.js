"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const web=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const source=fs.readFileSync(path.join(web,"file-browser-v05.js"),"utf8");
const anchor="window.GWFileBrowser={open,close,get isOpen(){return !!dialog?.isConnected;}};";
assert.ok(source.includes(anchor));
assert.ok(source.includes("e.preventDefault();e.stopPropagation();"),"Address Enter must not submit file");
const uiSource=fs.readFileSync(path.join(web,"ui-system.js"),"utf8");
assert.ok(uiSource.includes('case"addtif":chooseLocal({command:"addtif",allowedExtensions:["tif","tiff"]});return true;'));
assert.ok(uiSource.includes('case"addgeojson":chooseLocal({command:"addgeojson",allowedExtensions:["geojson","json"]});return true;'));
assert.ok(uiSource.includes('case"addshp":chooseLocal({command:"addshp",allowedExtensions:["shp"]});return true;'));
assert.ok(uiSource.includes('command:type==="save"?"export":create?"createfile":command'));
const manifest=JSON.parse(fs.readFileSync(path.join(web,"extensions","gis.ref-map","manifest.json"),"utf8"));
assert.equal(manifest.commands.find(x=>x.id==="gis.ref-map.g3-a2.item2")?.target,"addtif");
assert.equal(manifest.commands.find(x=>x.id==="gis.ref-map.g3-a7")?.target,"addgeojson");
assert.equal(manifest.commands.find(x=>x.id==="gis.ref-map.g3-a8")?.target,"addshp");
assert.ok(fs.readFileSync(path.join(web,"app.js"),"utf8").includes('["添加 TIF","addtif","图层"]'),"TIF core dispatch target must be registered before bundled extensions load");
assert.ok(fs.readFileSync(path.join(web,"interaction-v05.js"),"utf8").includes('"addtif"'),"TIF command must use the existing dialog lifecycle");
const calls=[],loads=[],messages=[];
let resolveLayers,resolveNav,resolveBatch;
const def=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const fields={
 "#gw-file-name":{textContent:""},
 "#gw-file-kind":{textContent:""},
 "#gw-select":{disabled:false},
 "#gw-all-files":{disabled:false,textContent:""},
 "#gw-new-parent":{textContent:""}
};
function dialog(){
 return {isConnected:true,remove(){this.isConnected=false;},
  querySelector(q){return fields[q]||null;},querySelectorAll(){return []}};
}
const state={csrf:"present",layer:null,layers:[]};
let owner="doc-A";
const sandbox={window:null,document:{getElementById(){return null;},addEventListener(){}},console,Set,Map,Promise,Number,String,JSON,Array,Math,Error};
sandbox.window=sandbox;
sandbox.GeoWorkspace={state,toast(t){messages.push(t)}};
sandbox.GWDocuments={get activeId(){return owner;}};
sandbox.GWInteraction={dialogClosed(){}};
sandbox.GWSystem={
 async api(url){calls.push(url);if(url.startsWith("/api/fs/layers"))return resolveLayers.promise;
  if(url.startsWith("/api/fs/list"))return resolveNav.promise;
  if(url==="/api/fs/inspect-batch")return resolveBatch.promise;
  throw Error(url);
 },
 async blocking(label,kind,fn){return fn({step(){}})},
 async loadFiles(tasks){loads.push(tasks);return {successes:tasks,failures:[]}}
};
const injected=source.replace(anchor,
 'window.__P1_TEST={openSelected,navigate,render,parseInputPaths,invalidate(){importAttempt++;opening=false;},setState(x){dialog=x.dialog;selected=x.selected;current=x.current||null;allowedExtensions=normalizeExtensions(x.allowedExtensions);opening=false;callback=null;pathInputMode=!!x.pathInputMode;pathOwnerDocument=x.owner||null;pathSelectionApplied=!!x.pathSelectionApplied;},isAllowed:item=>fileAllowed(item),get selected(){return selected.slice();},get sequence(){return requestSequence;}};'+anchor);
vm.createContext(sandbox);
vm.runInContext(injected,sandbox);
const control=sandbox.__P1_TEST;
async function main(){
 resolveLayers=def();resolveNav=def();resolveBatch=def();
 let picker=dialog();
 control.setState({dialog:picker,selected:["C:\\Data\\Old.gdb"],current:{path:"C:\\Data"}});
 const pending=control.openSelected();
 assert.equal(calls[0].startsWith("/api/fs/layers"),true);
 const nav=control.navigate("C:\\Data\\Next");
 assert.equal(control.selected.length,0,"New path must immediately invalidate old selected files");
 assert.equal(fields["#gw-select"].disabled,true,"Open must be disabled while navigating");
 resolveLayers.resolve({driver:"OpenFileGDB",layers:[{name:"Parcels"},{name:"Roads"}]});
 await pending;
 assert.equal(loads.length,0,"Stale layer chooser response must not submit import");
 assert.equal(messages.length,0,"Stale multi-layer response must not attempt to create a chooser or show an error");
 assert.equal(picker.isConnected,true,"Navigation must keep browser open");
 // Deliberately abandon nav result; it must not commit any import.
 resolveNav.resolve({path:"C:\\Data\\Next",items:[],drives:[],parent:"C:\\Data",workspace:"C:\\Workspace"});
 try{await nav;}catch{} 
 messages.length=0;resolveLayers=def();picker=dialog();
 control.setState({dialog:picker,selected:["C:\\Data\\Old.gdb"]});
 const oldWindow=control.openSelected();
 sandbox.GWFileBrowser.close();
 const replacement=dialog();control.setState({dialog:replacement,selected:[]});
 resolveLayers.resolve({driver:"OpenFileGDB",layers:[{name:"Parcels"},{name:"Roads"}]});
 await oldWindow;
 assert.equal(messages.length,0,"Old response must not create a chooser in a replacement dialog");
 assert.equal(loads.length,0);
 assert.equal(replacement.isConnected,true);
 resolveLayers=def();picker=dialog();
 control.setState({dialog:picker,selected:["C:\\Data\\Old.gdb"]});
 const oldDocument=control.openSelected();owner="doc-B";
 resolveLayers.resolve({driver:"OpenFileGDB",layers:[{name:"Parcels"},{name:"Roads"}]});
 await oldDocument;owner="doc-A";
 assert.equal(messages.length,0,"Response for another document must not open a chooser");
 assert.equal(loads.length,0);
 calls.length=0;loads.length=0;
 picker=dialog();resolveBatch=def();
 control.setState({dialog:picker,selected:["C:\\Data\\a.geojson","C:\\Data\\b.geojson"],current:{path:"C:\\Data"}});
 const one=control.openSelected(),two=control.openSelected();
 await Promise.resolve();
 assert.equal(calls.filter(x=>x==="/api/fs/inspect-batch").length,1,"Double-click cannot double-submit");
 resolveBatch.resolve({ok:true,errors:[],items:[],ready:2,total:2});
 await Promise.all([one,two]);
 assert.equal(loads.length,1,"One request must import exactly once");
 assert.equal(loads[0].length,2,"All prechecked files retained");
 assert.equal(picker.isConnected,false,"Browser closes only after preflight");
 const before=loads.length;picker=dialog();resolveBatch=def();
 control.setState({dialog:picker,selected:["C:\\Data\\mistake.geojson"],current:{path:"C:\\Data"},allowedExtensions:["tif","tiff"]});
 assert.equal(control.isAllowed({name:"imagery.tif",folder:false}),true);
 assert.equal(control.isAllowed({name:"wrong.shp",folder:false}),false);
 await control.openSelected();
 assert.equal(loads.length,before,"Mismatched extension must never reach the loader");
 assert.equal(picker.isConnected,true,"Rejected selection keeps the chooser open for correction");
 assert.ok(messages.at(-1).includes("仅支持"),"Rejected selection must have an explicit explanation");
 assert.deepEqual(Array.from(control.parseInputPaths(' "C:\\Data\\a.shp"\n c:/data/A.shp\nD:\\Data\\b.gdb ')),["C:\\Data\\a.shp","D:\\Data\\b.gdb"]);
  for(const bad of ["", "relative.shp", "\\\\server\\share\\a.shp", "https://example.org/a.shp", "C:\\bad\u0000.shp",Array.from({length:65},(_,i)=>`C:\\Data\\${i}.shp`).join("\n")])
   assert.throws(()=>control.parseInputPaths(bad));
  calls.length=0;loads.length=0;messages.length=0;picker=dialog();resolveBatch=def();
  control.setState({dialog:picker,selected:["C:\\Data\\a.shp"],pathInputMode:true,owner:"doc-A"});
  const pathImport=control.openSelected();await Promise.resolve();
  assert.equal(calls.filter(x=>x==="/api/fs/inspect-batch").length,1,"Even a single typed path must be preflighted");
  resolveBatch.resolve({ok:true,errors:[],items:[],ready:1,total:1});await pathImport;
  assert.equal(loads.length,1);assert.equal(picker.isConnected,false);
  picker=dialog();owner="doc-B";
  control.setState({dialog:picker,selected:["C:\\Data\\a.shp"],pathInputMode:true,owner:"doc-A"});
  await control.openSelected();owner="doc-A";
  assert.equal(loads.length,1,"A path entered for an old document cannot be loaded in another document");
  assert.equal(picker.isConnected,true);
  assert.ok(messages.at(-1).includes("地图文档已切换"));
  picker=dialog();resolveBatch=def();
  control.setState({dialog:picker,selected:["C:\\Data\\bad.shp"],pathInputMode:true,owner:"doc-A"});
  const rejected=control.openSelected();await Promise.resolve();
  resolveBatch.resolve({ok:false,errors:[{message:"invalid source"}]});await rejected;
  assert.equal(loads.length,1,"Failed path preflight must not mutate the map");assert.equal(picker.isConnected,true);
  let handlers,chosen=null;const pluginMessages=[];
  const pluginSandbox={window:null,fetch:async()=>({ok:true,json:async()=>manifest}),console};pluginSandbox.window=pluginSandbox;
  pluginSandbox.GeoWorkspace={state:{map:{}}};pluginSandbox.GWDocuments={activeId:"doc-A"};pluginSandbox.GWFileBrowser={};
  pluginSandbox.GWSystem={chooseLocal:opts=>{chosen=opts.command}};
  pluginSandbox.GWReferenceRibbon={install(_manifest,h){handlers=h}};
  vm.runInNewContext(fs.readFileSync(path.join(web,"extensions/gis.ref-map/plugin.js"),"utf8"),pluginSandbox);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(handlers);handlers["gis.ref-map.g3-a4"]({toast:t=>pluginMessages.push(t)});
  assert.equal(chosen,"gis.ref-map.g3-a4","Ribbon path command opens the path-input mode");
  chosen=null;pluginSandbox.GWDocuments.activeId=null;handlers["gis.ref-map.g3-a4"]({toast:t=>pluginMessages.push(t)});
  assert.equal(chosen,null);assert.ok(pluginMessages.at(-1).includes("地图文档"));
  picker=dialog();resolveBatch=def();
  control.setState({dialog:picker,selected:["C:\\Data\\a.shp"],pathInputMode:true,owner:"doc-A"});
  const abandoned=control.openSelected();await Promise.resolve();control.invalidate();
  resolveBatch.resolve({ok:true,errors:[]});await abandoned;
  assert.equal(loads.length,1,"An edited path invalidates an in-flight preflight");assert.equal(picker.isConnected,true);
  const element=()=>({style:{},classList:{toggle(){}},replaceChildren(){},append(){},querySelector(){return element();},setAttribute(){}});
  const elements=new Map();sandbox.document.getElementById=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)};
  sandbox.document.createElement=element;
  picker=dialog();control.setState({dialog:picker,selected:["C:\\Data\\a.shp"],pathInputMode:true,owner:"doc-A",pathSelectionApplied:true});
  control.render({path:"C:\\",drives:[],items:[],workspace:"C:\\",parent:"C:\\"});
  assert.deepEqual(Array.from(control.selected),["C:\\Data\\a.shp"],"A late initial directory listing must preserve applied typed paths");
  resolveNav=def();const next=control.navigate("D:\\");assert.equal(control.selected.length,0,"Explicit navigation clears the applied paths");
  resolveNav.resolve({path:"D:\\",drives:[],items:[],workspace:"C:\\",parent:"D:\\"});await next;
  assert.equal(control.selected.length,0);
  console.log("P1_BROWSER_GUARDS_AND_PATH_INPUT_PASS");
}
main().catch(e=>{console.error(e);process.exitCode=1});
