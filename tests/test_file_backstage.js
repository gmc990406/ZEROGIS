"use strict";
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path"),assert=require("node:assert/strict");
const work=path.resolve(process.env.ZG_FILE_WEB||path.resolve(__dirname,"../web"));
const script=fs.readFileSync(path.join(work,"gw-project.js"),"utf8");
function fixture(){
 const calls=[],sessionEvents=[],toasts=[],projectId="605fa3dc-42ac-4c03-a570-9bcf1df861ce",projectName="测试工程";
 const snapshot={documents:[{id:"map-1",name:"地图视图",order:0,view:{center:[32,118],zoom:10},layers:[]}],active_document_id:"map-1",warnings:[]};
 const project={schema:"zerogis.project",schema_version:1,project_id:projectId,name:projectName,generation:1,
   documents:snapshot.documents,active_document_id:"map-1"};
 const ctx={window:null,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},queueMicrotask,
  document:{getElementById(){return {hidden:false}},querySelector(){return null},addEventListener(){},
    dispatchEvent(e){sessionEvents.push(e);}},
  setInterval(){return 1},clearInterval(){},setTimeout(){return 1},Date,JSON,Math,Promise,Number,String,Set,Map,Array,Object,
  console,Error,Intl};
 ctx.window=ctx;
 ctx.GeoWorkspace={toast:(s,isErr)=>toasts.push([s,isErr]),state:{map:null}};
 ctx.GWExtensions={install(manifest,handlers){ctx.handlers=handlers;assert.equal(manifest.id,"gis.project");}};
 ctx.GWDocuments={captureSnapshot(){return snapshot},async restoreSnapshot(){return []}};
 const available=new Map();
 ctx.GWSystem={async api(route,opts){
  assert.equal(opts.method,"POST");
  calls.push({route,data:opts.data});
  if(route==="/api/project/create")return {project:{...project,name:opts.data.name},is_dirty:true,is_new:true,file_path:""};
  if(route==="/api/project/save-as"){
   assert.equal(opts.data.overwrite,false,"new project must never silently overwrite");
   assert.ok(opts.data.path.endsWith(".zgis"));
   available.set(opts.data.path,{...opts.data.project});
   return {project:opts.data.project,file_path:opts.data.path,is_dirty:false};
  }
  if(route==="/api/project/save"){const p=[...available.keys()].at(-1);available.set(p,opts.data.project);return {project:opts.data.project,file_path:p,is_dirty:false};}
  if(route==="/api/project/close")return {closed:true};
  if(route==="/api/project/open"){
   if(!available.has(opts.data.path))throw Error("PROJECT_SOURCE_MISSING");
   return {project:available.get(opts.data.path),is_dirty:false,file_path:opts.data.path};
  }
  if(route==="/api/project/validate")return {valid:true};
  throw Error("Unexpected route:"+route);
 },async blocking(label,kind,fn){assert.equal(kind,"bar");return fn({step(){}});}};
 vm.createContext(ctx);vm.runInContext(script,ctx,{filename:"gw-project.js"});
 return {ctx,calls,project,available,toasts,sessionEvents};
}
(async()=>{
 const {ctx,calls,available,sessionEvents}=fixture();
 let r=await ctx.GWProject.create({name:"林权测试工程",path:"C:\\ZERO-Data\\workspace\\林权测试工程.zgis",password:"Portable-Test-Passphrase-2026"});
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal(calls[0].route,"/api/project/create");
 assert.equal(calls[1].route,"/api/project/save-as");
 assert.equal(calls[1].data.overwrite,false);
 assert.equal(ctx.GWProject.session.file_path,"C:\\ZERO-Data\\workspace\\林权测试工程.zgis");
 assert.equal(ctx.GWProject.session.is_dirty,false);
 assert.equal(available.size,1);
 assert.equal(sessionEvents.some(e=>e.type==="gw:project-changed"),true);
 const bad=await ctx.GWProject.create({name:"非法路径测试",path:"C:\\ZERO-Data\\workspace\\恶意.gdb"});
 assert.equal(bad.ok,false);assert.equal(bad.code,"PROJECT_PATH_UNSAFE");
 assert.equal(available.size,1,"invalid target must not overwrite or delete old project");
 assert.equal(calls.length,2,"invalid spec should not change backend project");
 r=await ctx.GWProject.close();assert.equal(r.ok,true);
 assert.equal(ctx.GWProject.session.project_id,"");
 r=await ctx.GWProject.open({path:"C:\\ZERO-Data\\workspace\\林权测试工程.zgis",password:"Portable-Test-Passphrase-2026"});
 assert.equal(r.ok,true);
 assert.equal(ctx.GWProject.session.is_dirty,false);
 assert.equal(ctx.GWProject.session.name,"林权测试工程");
 r=await ctx.GWProject.save();assert.equal(r.ok,true);
 assert.equal(calls.some(x=>x.route==="/api/project/save"),true);
 console.log("F1_PROJECT_BACKSTAGE_CREATE_AUTOSAVE_COLD_REOPEN_CLOSE_PASS",JSON.stringify({checks:14,calls:calls.map(x=>x.route)}));
})().catch(error=>{console.error(error);process.exitCode=1});
