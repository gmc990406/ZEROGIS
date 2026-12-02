"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const SRC=path.resolve(process.env.ZG_FILE_WEB||path.join(__dirname,"../web"));
const code=fs.readFileSync(path.join(SRC,"gw-project.js"),"utf8");
const events=[],calls=[],saved=new Map();
const c={window:null,document:{getElementById(){return {hidden:false}},querySelector(){return null},addEventListener(){},dispatchEvent(e){events.push(e)}},
 CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts.detail}},setInterval(){},clearInterval(){},setTimeout(){},queueMicrotask,
 Date,JSON,Math,Promise,Number,String,Set,Map,Array,Object,console,Error,Intl};
c.window=c;
c.GeoWorkspace={state:{map:null},toast(){}};
c.GWExtensions={install(){}};
c.GWDocuments={captureSnapshot(){return {active_document_id:"map-1",documents:[{id:"map-1",name:"地图",order:0,view:{center:[32,118],zoom:13},layers:[]}],warnings:[]}},async restoreSnapshot(){}};
const ID="68183dbb-edcd-4f8b-a54c-5dfebc16b213";
const now="2026-11-11T07:52:45Z";
c.GWSystem={async blocking(title,style,fn){return fn({step(){}})},async api(route,req){
 calls.push({route,data:req.data});
 const d=req.data||{};
 if(route==="/api/project/create-in-folder"){
  assert.equal(d.parent,"C:\\ZERO-Data\\workspace");assert.equal(d.name,"工程甲");
  const p=d.parent+"\\"+d.name+"\\"+d.name+".zgis";
  const doc={project_id:ID,name:d.name,generation:1,saved_at:now};
  saved.set(p,doc);
  return {project:doc,file_path:p,is_new:false,is_dirty:false};
 }
 if(route==="/api/project/close")return {closed:true};
 if(route==="/api/project/open"){
  if(!saved.has(d.path))throw Error("not found");
  return {project:saved.get(d.path),file_path:d.path,is_dirty:false};
 }
 if(route==="/api/project/save")return {project:{...saved.values().next().value,saved_at:now},file_path:[...saved.keys()][0],is_dirty:false};
 throw Error("Unexpected "+route);
}};
vm.createContext(c);vm.runInContext(code,c);
(async()=>{
 const s=await c.GWProject.create({name:"工程甲",parent:"C:\\ZERO-Data\\workspace",password:"Portable-Test-Passphrase-2026"});
 assert.equal(s.ok,true);
 assert.equal(calls.length,1,"create-in-folder should be one server command");
 assert.equal(calls[0].route,"/api/project/create-in-folder");
 const file="C:\\ZERO-Data\\workspace\\工程甲\\工程甲.zgis";
 assert.equal(c.GWProject.session.file_path,file);
 assert.equal(c.GWProject.session.saved_at,now);
 assert.equal(c.GWProject.session.is_dirty,false);
 assert.equal(events.some(x=>x.type==="gw:project-changed"),true);
 const closed=await c.GWProject.close();assert.equal(closed.ok,true);
 assert.equal(c.GWProject.session.file_path,"");
 const reopened=await c.GWProject.open({path:file,password:"Portable-Test-Passphrase-2026"});assert.equal(reopened.ok,true);
 assert.equal(c.GWProject.session.saved_at,now);
 assert.equal(c.GWProject.session.name,"工程甲");
 console.log("F1_PROJECT_INDIVIDUAL_FOLDER_BROWSER_GATEWAY_PASS",JSON.stringify({checks:11,paths:[...saved.keys()],calls:calls.map(x=>x.route)}));
})().catch(e=>{console.error(e);process.exitCode=1});
