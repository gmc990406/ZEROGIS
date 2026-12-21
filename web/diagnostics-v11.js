/* GeoWorkspace global diagnostics: only a WebView2 adapter, never an independent log writer. */
(()=>{
"use strict";
if(Object.prototype.hasOwnProperty.call(window,"GWDiagnostics"))return; // Reject duplicate observer registration.
const allowed=new Set(["web.ui","web.gis"]);
const levels=new Set(["DEBUG","INFO","WARNING","ERROR","CRITICAL"]);
const queue=[],once=new Map();
let sending=false,heartbeat=null;
const clean=s=>String(s??"").replace(/\bBearer\s+\S+/gi,"Bearer [REDACTED]")
 .replace(/([?&](?:token|password|secret|key)=)[^&\s]+/gi,"$1[REDACTED]")
 .replace(/((?:password|token|secret|api[_-]?key|cookie)\s*[:=]\s*)[^\s,;}]+/gi,"$1[REDACTED]")
 .slice(0,500);
const csrf=()=>window.GeoWorkspace?.state?.csrf||"";
const ready=()=>Boolean(csrf());
const allow=(component,level,code)=>allowed.has(component)&&levels.has(level)&&/^[A-Z][A-Z0-9_]{1,63}$/.test(code);
const lastAction={type:"",control:""};
async function request(endpoint,payload,signal){
 const response=await fetch("/api/diagnostics/"+endpoint,{
   method:"POST",credentials:"same-origin",
   priority:endpoint==="heartbeat"?"high":"auto",
   signal,
   headers:{"Content-Type":"application/json","X-CSRF-Token":csrf()},
   body:JSON.stringify(payload),keepalive:endpoint==="event"||payload.active===false});
 if(!response.ok)throw Error("诊断中心不可用");
}
function emit(component,level,code,message,details){
 if(!allow(component,level,code))return false; // No arbitrary component registration.
 const key=component+":"+code+":"+clean(message);
 const now=Date.now();
 if(now-(once.get(key)||0)<1500)return true;
 once.set(key,now);
 if(once.size>180)once.clear();
 queue.push({component,level,code,message:clean(message),
  details:details&&typeof details==="object"?{
   action:lastAction.type,control:lastAction.control,
   ...Object.fromEntries(Object.entries(details).slice(0,4).map(([k,v])=>[clean(k),clean(v)]))}:{
   action:lastAction.type,control:lastAction.control}});
 if(queue.length>60)queue.shift();
 void flush();
 return true;
}
async function flush(){
 if(sending||!ready()||!queue.length)return;
 sending=true;
 try{
  let count=0;
  while(ready()&&queue.length&&count++<15){
   const evt=queue[0];
   await request("event",evt);
   queue.shift();
  }
 }catch(e){/* Network interruptions retain bounded events, no alternate writer. */}
 finally{sending=false;}
}
async function beat(replace=false,active=document.visibilityState!=="hidden"){
 if(!ready()||heartbeat&&!replace)return;
 heartbeat?.abort(new DOMException("heartbeat_replaced","AbortError"));
 const current=new AbortController();
 heartbeat=current;
 const timeout=setTimeout(()=>current.abort(new DOMException("heartbeat_timeout","AbortError")),8000);
 try{
  const jobs=[request("heartbeat",{component:"web.ui",active},current.signal)];
  if(window.GeoWorkspace?.state?.map)
   jobs.push(request("heartbeat",{component:"web.gis",active},current.signal));
  await Promise.allSettled(jobs);
 }finally{
  clearTimeout(timeout);
  if(heartbeat===current){heartbeat=null;void flush();}
 }
}
function pause(){void beat(true,false);}
window.addEventListener("error",e=>{
 const filename=String(e.filename||"").split("/").pop().split("\\").pop();
 emit("web.ui","ERROR","JS_UNHANDLED",e.message||"脚本执行失败",{
  source:filename,line:e.lineno||0,column:e.colno||0});
});
window.addEventListener("unhandledrejection",e=>{
 emit("web.ui","ERROR","JS_REJECTION",e.reason?.message||"Promise 未处理失败");
});
window.addEventListener("pointerdown",e=>{
 const element=e.target?.closest?.("button,[data-command],[data-tool],.layer-row");
 if(element){
  lastAction.type=element.tagName?.toLowerCase()||"click";
  lastAction.control=clean(element.id||element.dataset?.command||element.dataset?.tool||element.className||"").slice(0,100);
 }
},true);
// Do not record user field values, attribute data, coordinates or mouse positions.
const originalError=console.error.bind(console),originalWarn=console.warn.bind(console);
console.error=(...args)=>{
 emit("web.ui","ERROR","CONSOLE_ERROR",args.map(x=>x instanceof Error?x.message:typeof x==="string"?x:"[object]").join(" "));
 originalError(...args);
};
console.warn=(...args)=>{
 emit("web.ui","WARNING","CONSOLE_WARNING",args.map(x=>x instanceof Error?x.message:typeof x==="string"?x:"[object]").join(" "));
 originalWarn(...args);
};
setInterval(()=>{void beat();},750);
document.addEventListener("visibilitychange",()=>void beat(true));
window.addEventListener("pagehide",pause);
Object.defineProperty(window,"GWDiagnostics",{
 value:Object.freeze({emit,flush,pause,get scope(){return [...allowed]}}),
 enumerable:false,configurable:false,writable:false
});
})();
