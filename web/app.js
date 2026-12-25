/* GeoWorkspace Studio v0.1 -- Web UI; Python owns authentication and sample data. */
(()=>{
'use strict';
const $=id=>document.getElementById(id);
const paths={
"undo-2":"m9 14-5-5 5-5M4 9h10a6 6 0 0 1 0 12h-2",
"redo-2":"m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h2",
layers:"m12 3-9 5 9 5 9-5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
"layers-3":"m12 3-9 5 9 5 9-5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
"folder-open":"M3 6h7l2 2h9v12H3ZM3 11h18","folder-kanban":"M3 3h18v18H3zM3 9h18M9 3v18",
 "file-pen-line":"M6 3h9l4 4v14H6zM14 3v5h5M9 15l6-6 2 2-6 6-3 1z",
 "briefcase-business":"M4 7h16v13H4zM9 7V4h6v3M4 12h16M10 12v2h4v-2",
 "folders":"M3 7h7l2 2h9v12H3zM1 3h7l2 2h9",
 terminal:"M4 6l6 6-6 6M12 18h8",
search:"M18 18l4 4M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14",
bell:"M6 17h12l-2-3V9a4 4 0 0 0-8 0v5ZM10 20h4", "user-round":"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0",
"chevron-down":"m6 9 6 6 6-6","chevron-up":"m6 15 6-6 6 6","panel-left":"M3 3h18v18H3zM9 3v18",
"panel-left-close":"M3 3h18v18H3zM9 3v18m7-6-3 3 3 3","panel-left-open":"M3 3h18v18H3zM9 3v18m3-6 3 3-3 3",
"panel-right":"M3 3h18v18H3zM15 3v18","panel-right-close":"M3 3h18v18H3zM15 3v18",
plus:"M12 4v16M4 12h16","plus-circle":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v10m-5-5h10",
eye:"M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
"lock-keyhole":"M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v4",
"arrow-right":"M4 12h16m-6-6 6 6-6 6","shield-check":"m12 2 9 5v5c0 5-3 8-9 10-6-2-9-5-9-10V7Zm-4 10 3 3 5-6",
"log-out":"M9 4H3v16h6m5-15 7 7-7 7m7-7H8",
"circle-help":"M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM9 9a3 3 0 1 1 5 3c-2 1-2 2-2 3m0 3h.01",
info:"M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 11v6m0-10h.01",
"hard-drive":"M3 6h18v12H3zm4 8h.01","database":"M3 5c0-4 18-4 18 0s-18 4-18 0Zm0 0v14c0 4 18 4 18 0V5M3 12c0 4 18 4 18 0",
cloud:"M4 18a4 4 0 0 1 1-8 7 7 0 0 1 13-1 5 5 0 0 1 1 9Z",
map:"m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16",
"map-pinned":"m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16M15 8a3 3 0 1 1 0 6 3 3 0 0 1 0-6",
maximize:"M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
"grid-3x3":"M3 3h18v18H3zM3 9h18M3 15h18M9 3v18m6-18v18",
"table-2":"M3 3h18v18H3zM3 9h18M9 3v18",
x:"M5 5l14 14M19 5 5 19",
box:"m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5M12 12v10",
boxes:"m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5M12 12v10",
crosshair:"M12 2v5m0 10v5M2 12h5m10 0h5M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14",
"check-circle-2":"M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-5 10 3 3 7-7",
cpu:"M5 5h14v14H5zM9 9h6v6H9zM2 9h3m14 0h3M2 15h3m14 0h3M9 2v3m6-3v3M9 19v3m6-3v3",
"list-check":"M10 6h12M10 13h12M10 20h12m-9-14 2 2 3-4m-5 9 2 2 3-4",
"sliders-horizontal":"M3 7h18M3 17h18M8 4v6M16 14v6",
"mouse-pointer-2":"M4 3l13 10-6 1-3 6Z",
palette:"M12 2a10 10 0 0 0 0 20c3 0 2-4 5-4a5 5 0 0 0 5-5A10 10 0 0 0 12 2ZM8 8h.01M15 7h.01M6 14h.01",
ruler:"M3 16 16 3l5 5L8 21H3Zm5-5 5 5m-1-9 5 5",
pencil:"m3 21 5-1 13-13-4-4L4 16Z",route:"M5 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM19 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM5 8v5c0 4 14-4 14 3",
pentagon:"m12 2 9 7-4 12H7L3 9Z",
"rotate-ccw":"M3 9V3h6M3 9a9 9 0 1 1-1 6",
"rotate-cw":"M21 9V3h-6m6 6a9 9 0 1 0 1 6",
"mouse-pointer":"M4 3l13 10-6 1-3 6Z",
"file-down":"M6 2h9l5 5v15H6zM14 2v5h6M12 10v8m-4-4 4 4 4-4",
"file-json":"M6 3h9l5 5v13H6zM9 11c-2 0-2 2-2 3s0 3 2 3m6-6c2 0 2 2 2 3s0 3-2 3",
"settings-2":"M3 7h18M3 17h18M8 4v6M16 14v6",
"zoom-in":"M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM6 10h8M10 6v8m6 2 5 5",
"zoom-out":"M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM6 10h8m6 2 5 5",
fingerprint:"M4 10a8 8 0 0 1 16 0M8 12a4 4 0 0 1 8 0c0 5-1 8-3 10M12 12v4M4 14c0 3 1 6 3 8",
"git-branch":"M6 3v18m0-8c0-4 12 0 12-4M4 3h4M4 21h4M16 9h4",
 filter:"M3 4h18l-7 8v7l-4 2v-9Z",
 scissors:"M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM9 9l11 11M9 15 20 4",
 "chart-column":"M4 20V4m0 16h17M8 17v-5h3v5m3 0V7h3v10",
 network:"M4 5h3v3H4zM17 5h3v3h-3zM10 17h4v4h-4zM7 7l5 10m5-10-5 10M7 7h10",
 "arrow-left-right":"M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4",
 move:"M12 2v20M2 12h20m-6-6-4-4-4 4m8 12-4 4-4-4M6 8l-4 4 4 4m12-8 4 4-4 4",
 "circle-dot":"M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
 "scan-line":"M3 7V3h4m10 0h4v4M3 17v4h4m10 0h4v-4M3 12h18"
};
const zgUiAccentPath=name=>({
 "search":"M19 16l2 2","database":"M4 13h16","map":"M15 4v16",
 "folder-open":"M14 10h6","layers":"M7 16l5 3 5-3","layers-3":"M7 16l5 3 5-3",
 "bell":"M10 20h4","cpu":"M9 10h6v5H9z","user-round":"M8 19h8",
 "arrow-right":"M15 8l4 4-4 4","x":"M6 6l12 12",
 "shield-check":"M9 12l2 2 5-5","panel-left":"M9 3v18",
 "chevron-down":"M6 9l6 6 6-6","file-json":"M7 7h4",
 "clipboard":"M9 5h6","settings-2":"M8 4v6","activity":"M7 12l3-3 3 5 4-4",
 "heart-pulse":"M10 12h4","cloud":"M9 15h5",
 "plus-circle":"M12 8v8","folder-kanban":"M9 3v18"
})[name]||"M19 4l2 2";
const ico=name=>'<svg class="zg-ui-picto" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="zg-ui-picto-main" d="'+(paths[name]||paths.box)+'"/><path class="zg-ui-picto-accent" d="'+zgUiAccentPath(name)+'"/></svg>';
function iconify(host=document){
 host.querySelectorAll('i[data-icon]').forEach(n=>{
  const button=n.closest('button');
  const cmd=button?.dataset.gwRefMenu||button?.dataset.command;
  const label=button?.querySelector('span')?.textContent||button?.title||"";
  const key=cmd?window.ZGIcons?.forCommand(cmd,label,n.dataset.icon):n.dataset.icon;
  n.innerHTML=window.ZGIcons?.svg(key)||ico(n.dataset.icon);
 });
}
function zgSendWindowState(authenticated){
  if(typeof window.chrome?.webview?.postMessage==="function")
    document.documentElement.classList.add("zg-desktop-host");
  try{window.chrome?.webview?.postMessage({type:"zg-auth-state",authenticated:!!authenticated});}
  catch(_){ /* Browser-only preview has no native window. */ }
}
function zgSendWindowAction(action){
 if(typeof window.chrome?.webview?.postMessage==="function")
   document.documentElement.classList.add("zg-desktop-host");
 if(!document.documentElement.classList.contains("zg-desktop-host"))return;
 if(!["minimize","toggle-maximize","close","drag"].includes(action))return;
 try{window.chrome?.webview?.postMessage({type:"zg-window-action",action});}
 catch(_){ /* Only WPF owns native window operations. */ }
}
window.ZGWindowChrome=Object.freeze({
 setMaximized(value){
  if(typeof window.chrome?.webview?.postMessage==="function")
    document.documentElement.classList.add("zg-desktop-host");
  const maximized=!!value;
  document.documentElement.classList.toggle("zg-window-maximized",maximized);
  const button=document.getElementById("zg-win-max");
  if(button){
   button.title=maximized?"还原窗口":"最大化窗口";
   button.setAttribute("aria-label",button.title);
  }
 }
});
document.querySelectorAll("#zg-window-controls [data-zg-window-action], #zg-login-window-controls [data-zg-window-action]").forEach(button=>{
 button.addEventListener("click",()=>zgSendWindowAction(button.dataset.zgWindowAction));
});
document.querySelectorAll("#login-screen .zg-login-top, #login-screen .zg-login-art").forEach(zone=>{
 zone.addEventListener("pointerdown",event=>{
  if(!document.documentElement.classList.contains("zg-desktop-host")||
     event.button!==0 || !event.isPrimary)return;
  if(event.target.closest('button,a,input,select,textarea,label,[role="button"],#zg-login-theme-switch,#zg-login-window-controls'))return;
  zgSendWindowAction("drag");
 });
});
document.querySelector(".app-shell > .titlebar")?.addEventListener("pointerdown",event=>{
 if(!document.documentElement.classList.contains("zg-desktop-host")||
    event.button!==0 || !event.isPrimary)return;
 if(event.target.closest('button,a,input,select,textarea,label,[role="button"],#account-menu,#zg-window-controls'))return;
 zgSendWindowAction("drag");
});
document.querySelector(".app-shell > .titlebar")?.addEventListener("dblclick",event=>{
 if(event.target.closest('button,a,input,select,textarea,label,[role="button"],#account-menu,#zg-window-controls'))return;
 zgSendWindowAction("toggle-maximize");
});
const escape=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const S={csrf:null,username:null,layers:[],geo:new Map(),map:null,layer:null,feature:null,
 quality:null,logs:[],leftTab:"layers",rightTab:"details",bottomTab:"attributes",doc:"map",
 draw:null,coords:[],drafts:[],undone:[],measuring:false,measureStart:null,measureLine:null};
let built=false;
async function api(path,method="GET",body=null){
 const headers={Accept:"application/json"};
 if(method!=="GET"){headers["Content-Type"]="application/json";if(S.csrf)headers["X-CSRF-Token"]=S.csrf;}
 const res=await fetch(path,{method,headers,credentials:"same-origin",body:body==null?undefined:JSON.stringify(body)});
 const data=await res.json().catch(()=>({error:"服务端返回无效响应"}));
 if(res.status===401&&path!=="/api/login"){showLogin();throw Error("会话已结束，请重新登录");}
 if(!res.ok){window.GWDiagnostics?.emit("web.ui","ERROR","API_REQUEST_FAILED",data.error||"接口调用失败",{endpoint:path.split("?")[0],status:res.status});throw Error(data.error||"请求错误 "+res.status);}
 return data;
}
const toast=(message,error=false)=>{if(error)window.GWDiagnostics?.emit("web.ui","WARNING","UI_WARNING",message);const n=document.createElement("div");n.className="toast"+(error?" error":"");n.textContent=message;$("toasts").prepend(n);setTimeout(()=>n.remove(),3300);};
const log=msg=>{window.GWDiagnostics?.emit("web.ui","INFO","USER_OPERATION",msg);S.logs.unshift({t:new Date().toLocaleTimeString(),msg});if($("task-count"))$("task-count").textContent=S.logs.length;$("status-msg").textContent=msg;if(S.bottomTab==="tasks")renderBottom();};
function zgAwaitNativeWorkspaceReady(){
 const host=window.chrome?.webview;
 // Ordinary browser preview has no native caption or Win32 dimensions.
 if(typeof host?.postMessage!=="function" ||
    typeof host?.addEventListener!=="function")return Promise.resolve();
 return new Promise((resolve,reject)=>{
  let finished=false;
  const release=()=>{
   if(finished)return false;
   finished=true;clearTimeout(timeout);
   host.removeEventListener?.("message",onMessage);
   return true;
  };
  const onMessage=event=>{
   const type=event?.data?.type;
   if(type==="zg-workspace-ready" && release())resolve();
   else if(type==="zg-workspace-error" && release())
    reject(Error("Windows 主窗口尚未完成最大化，请重试登录"));
  };
  const timeout=setTimeout(()=>{
   if(release())reject(Error("窗口最大化超时，已阻止小窗口工作站闪现"));
  },5000);
  host.addEventListener("message",onMessage);
  // Request native maximize before revealing the first workspace frame.
  zgSendWindowState(true);
 });
}
let entranceRun=null;
function zgNotifyLoginPainted(){
 const post=window.chrome?.webview?.postMessage;
 if(typeof post!=="function")return;
 requestAnimationFrame(()=>requestAnimationFrame(()=>{
  try{window.chrome?.webview?.postMessage({type:"zg-login-ready"});}catch(_){}
 }));
}
function showLogin(){
 entranceRun?.abort();entranceRun=null;window.ZGEntrance?.cancel();
 window.GWDiagnostics?.pause();window.GWFileBrowser?.close?.();window.GWInteraction?.clear();S.csrf=null;
 window.GeoWorkspaceBottom?.close?.();window.GeoWorkspaceTasks?.reset?.();window.GeoWorkspaceContext?.close?.();
 $("login-screen").hidden=false;$("app-shell").hidden=true;zgSendWindowState(false);
 applyRememberedCreds();
 zgNotifyLoginPainted();
}
const zgRuntimeSettled=state=>state==="ready"||state==="unavailable";
async function zgAwaitStartupRuntime(initial,signal,onStatus){
 const probe=new AbortController();
 const stop=()=>probe.abort();
 signal.addEventListener("abort",stop,{once:true});
 const timeout=setTimeout(stop,45000);
 const keys=["qgis","native"];
 let runtime={...initial},reported=false;
 try{
  while(!probe.signal.aborted&&keys.some(key=>!zgRuntimeSettled(runtime[key]))){
   try{
    const response=await fetch("/api/startup/status",{signal:probe.signal,credentials:"same-origin"});
    if(!response.ok)throw Error("入场准备状态读取失败");
    runtime=await response.json();
    if(!probe.signal.aborted)onStatus(runtime);
   }catch(error){
    if(!probe.signal.aborted&&!reported){
     window.GWDiagnostics?.emit("web.ui","WARNING","STARTUP_STATUS_FAILED",error.message);
     reported=true;
    }
   }
   if(!probe.signal.aborted&&keys.some(key=>!zgRuntimeSettled(runtime[key])))
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  for(const key of keys)if(!zgRuntimeSettled(runtime[key]))runtime[key]="timeout";
  if(!signal.aborted)onStatus(runtime);
  return runtime;
 }finally{
  clearTimeout(timeout);signal.removeEventListener("abort",stop);
 }
}
function zgAwaitMapFrame(signal){
 const map=S.map?.raw;
 if(!map)return Promise.reject(Error("地图渲染器未启动，请重启应用后重试"));
 if(S.map._ready||map.loaded())return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const done=error=>{
   clearTimeout(timeout);map.off("load",loaded);signal.removeEventListener("abort",cancel);
   if(error)reject(error);else resolve();
  };
  const loaded=()=>done();
  const cancel=()=>done(Error("工作站准备已中止"));
  const timeout=setTimeout(()=>done(Error("地图首帧准备超时，请重试登录")),15000);
  map.once("load",loaded);signal.addEventListener("abort",cancel,{once:true});
 });
}
function zgPrepareBackground(csrf){
 const prepare=()=>{
  if(S.csrf!==csrf)return;
  const report=error=>window.GWDiagnostics?.emit("web.ui","WARNING","STARTUP_BACKGROUND_FAILED",error.message);
  void api("/api/startup/background","POST",{}).catch(report);
  void window.GWBackstage?.preloadHistory?.().catch(report);
 };
 if(typeof requestIdleCallback==="function")requestIdleCallback(prepare,{timeout:2000});
 else setTimeout(prepare,0);
}
async function showApp(name,csrf,animate=true,initialStartup={}){
 // Cover compact login -> wait for native maximize -> notify WPF once full-screen entrance
 // is painted -> mount app-shell & render first map frame -> smooth fade out.
 const shell=$("app-shell");
 if(animate){
  window.ZGEntrance?.play();
  $("login-screen").hidden=true;
  $("app-shell").hidden=true;
 }
 const started=performance.now();
 entranceRun?.abort();
 const run=entranceRun=new AbortController();
 try{
  if(!built){
   try{window.maplibregl?.prewarm?.();}
   catch(error){window.GWDiagnostics?.emit("web.gis","WARNING","STARTUP_MAP_PREWARM_FAILED",error.message);}
  }
  await zgAwaitNativeWorkspaceReady();
  window.ZGEntrance?.nativeReady();
  if(animate && typeof window.chrome?.webview?.postMessage==="function"){
   await Promise.race([
    new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),
    new Promise(r=>setTimeout(r,120))
   ]);
   try{window.chrome.webview.postMessage({type:"zg-entrance-painted"});}catch(_){}
  }
  const plugins=await (window.GWExtensionLoader?.ready||Promise.resolve({error:"扩展加载器未启动"}));
  if(run.signal.aborted)throw Error("工作站准备已中止");
  window.ZGEntrance?.pluginsComplete(plugins?.error);
  S.username=name;S.csrf=csrf;
  window.GWDiagnostics?.flush();
  $("login-screen").hidden=true;
  shell.inert=true;
  $("app-shell").hidden=false;
  if(!built){built=true;init();}
  else setTimeout(()=>S.map?.invalidateSize(),60);
  await zgAwaitMapFrame(run.signal);
  const firstFrameMs=Math.round(performance.now()-started);
  window.ZGEntrance?.mapReady();
  window.GWDiagnostics?.emit("web.gis","INFO","STARTUP_MAP_FRAME","工作站地图首帧已就绪",{firstFrameMs});
  if(run.signal.aborted)throw Error("工作站准备已中止");
  if(animate)await window.ZGEntrance?.ready();
  if(run.signal.aborted)throw Error("工作站准备已中止");
  shell.inert=false;
  $("global-search-trigger")?.focus({preventScroll:true});
  window.GWDiagnostics?.emit("web.ui","INFO","STARTUP_WORKSPACE_TIMING","工作站入场结束",{
   elapsedMs:Math.round(performance.now()-started),firstFrameMs,mode:"non-blocking-prewarm"
  });
  zgPrepareBackground(csrf);
  if(plugins?.error)toast("部分插件未加载："+plugins.error,true);
 }catch(error){
  // Restore the compact login rather than revealing a broken/clipped GIS UI.
  if(entranceRun===run){
   window.GWDiagnostics?.emit("web.ui","ERROR","STARTUP_WORKSPACE_FAILED",error.message);
   showLogin();
  }
  throw error;
 }finally{
  if(entranceRun===run)entranceRun=null;
  run.abort();
 }
}
const REMEMBER_KEY="gw.login.remember.v1";
function readRememberedCreds(){
 try{
  const raw=localStorage.getItem(REMEMBER_KEY);
  if(!raw)return null;
  const parsed=JSON.parse(raw);
  if(!parsed?.remember||!parsed.u)return null;
  const p=parsed.p?decodeURIComponent(escape(atob(parsed.p))):"";
  return {username:String(parsed.u),password:p};
 }catch(_){return null;}
}
function saveRememberedCreds(username,password){
 try{
  localStorage.setItem(REMEMBER_KEY,JSON.stringify({
   remember:true,
   u:String(username||""),
   p:btoa(unescape(encodeURIComponent(String(password||""))))
  }));
 }catch(_){}
}
function clearRememberedCreds(){
 try{localStorage.removeItem(REMEMBER_KEY);}catch(_){}
}
function applyRememberedCreds(remoteSaved=null){
 const saved=(remoteSaved&&remoteSaved.remember&&remoteSaved.username)?remoteSaved:readRememberedCreds();
 const u=$("login-user"),p=$("login-pass"),chk=$("login-remember");
 if(saved){
  if(u)u.value=saved.username;
  if(p)p.value=saved.password||"";
  if(chk)chk.checked=true;
  if(remoteSaved)saveRememberedCreds(saved.username,saved.password||"");
 }else if(chk){
  chk.checked=false;
 }
}
applyRememberedCreds();
$("login-remember")?.addEventListener("change",e=>{
 if(!e.target.checked){
  clearRememberedCreds();
  void fetch("/api/login/remember-clear",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).catch(()=>{});
 }
});
$("login-form").addEventListener("submit",async e=>{
 e.preventDefault();$("login-submit").disabled=true;$("login-error").hidden=true;
 const username=$("login-user").value,password=$("login-pass").value;
 const remember=Boolean($("login-remember")?.checked);
 try{
  const r=await api("/api/login","POST",{username,password,remember});
  if(remember)saveRememberedCreds(username,password);
  else{clearRememberedCreds();$("login-pass").value="";}
  await showApp(r.username,r.csrf,true,r.startup);
  toast("欢迎进入 ZEROGIS");
 }catch(e){$("login-error").textContent=e.message;$("login-error").hidden=false;}
 finally{$("login-submit").disabled=false;}
});
$("reveal-password").onclick=()=>{
 const p=$("login-pass"),btn=$("reveal-password");
 const showing=p.type==="password";
 p.type=showing?"text":"password";
 btn?.querySelector(".zg-eye-open")?.toggleAttribute("hidden",showing);
 btn?.querySelector(".zg-eye-closed")?.toggleAttribute("hidden",!showing);
};
const legacyConfig={
"开始":[["工程管理",[["新建地图","map","newmap"],["打开本地文件","folder-open","openfile"],["新建本地文件","plus-circle","createfile"],["演示数据","layers","demo"],["成果导出","file-down","export"]]],["常用工具",[["全图显示","maximize","fit"],["属性查询","search","query"],["任务中心","list-check","tasks"]]],["设置",[["引擎信息","cpu","engine"],["控件规范","settings-2","uimanager"],["扩展管理","settings-2","extensions"],["WebGL 原生引擎","cpu","engine"],["使用说明","circle-help","help"]]]],
"地图":[["剪贴板",[["剪切","pencil","cutfeature"],["复制","file-json","copyfeature"],["粘贴","plus","pastefeature"],["复制路径","folder-open","copyfeaturepath"]]],["地图文档",[["新建地图","map","newmap"],["打开本地文件","folder-open","openfile"],["新建本地文件","plus-circle","createfile"]]],["图层",[["添加数据","layers","adddata"],["GeoJSON","file-json","addgeojson"],["SHP 文件","database","addshp"]]],["地图导航",[["平移","mouse-pointer","navpan"],["识别","crosshair","identify"],["定位","map-pinned","locate"],["全图","maximize","fit"],["放大","zoom-in","zoomin"],["缩小","zoom-out","zoomout"],["框放大","zoom-in","zoomboxin"],["框缩小","zoom-out","zoomboxout"]]],["选择",[["选择","mouse-pointer-2","select"],["选择方式","settings-2","selectmode"],["多边形选","pentagon","selectpolygon"],["按属性","search","selectattr"],["按位置","map-pinned","selectloc"],["框选","pentagon","selectbox"],["清除选择","x","clearselect"]]],["量测",[["距离","ruler","measure"],["面积","pentagon","measurearea"],["要素","mouse-pointer","measurefeature"]]],["工具",[["标记","crosshair","marker"]]],["样式",[["符号库管理","palette","symbolLibrary"]]]],
"数据":[["本地文件",[["打开文件","folder-open","openfile"],["新建文件","plus-circle","createfile"],["GeoJSON 导入","file-json","addgeojson"],["SHP 文件","database","addshp"]]],["工作区",[["演示数据","layers","demo"],["属性表","table-2","data"],["导出 GeoJSON","file-down","export"]]],["连接",[["Python 状态","cpu","engine"]]]],
"编辑":[["创建要素",[["选择","mouse-pointer","select"],["绘制点","crosshair","point"],["绘制线","route","line"],["绘制面","pentagon","polygon"]]],["编辑历史",[["结束绘制","check-circle-2","finish"],["撤销","rotate-ccw","undo"],["重做","rotate-cw","redo"]]]],
"空间分析":[["矢量处理",[["属性查询","search","query"],["几何检查","shield-check","quality"],["缓冲区","route","planned"]]],["引擎",[["计算引擎","cpu","engine"],["算法管理","settings-2","planned"]]]],
"质量检查":[["基础质检",[["立即检查","shield-check","quality"],["结果面板","list-check","qualityTab"],["质检规则","settings-2","rules"]]],["输出",[["质检报告","file-down","qaExport"],["任务记录","table-2","tasks"]]]],
"视图":[["工作区",[["图层面板","panel-left","left"],["属性检查器","panel-right","right"],["底部属性表","table-2","bottom"]]],["多文档",[["二维地图","map","map"],["属性数据","table-2","data"],["数据统计","database","inventory"]]]]
};
// No visible home Ribbon: map is the boot-time page. Legacy actions remain in core search.
const config={"地图":[]};
// Preserve reachable existing GIS features as local tools while the seven
// reference Ribbon pages are contributed by trusted GEP providers.

const commands=[
 ["加载演示数据","demo","数据"],["全图显示","fit","地图"],["属性查询","query","数据"],["基础几何质检","quality","质检"],
  ["新建书签","bookmarkAdd","地图导航"],["管理书签","bookmarkManage","地图导航"],
 ["绘制点","point","编辑"],["绘制线","line","编辑"],["绘制面","polygon","编辑"],["撤销","undo","编辑"],["重做","redo","编辑"],
 ["导出 GeoJSON","export","数据"],["符号编辑","style","图层"],["查看计算引擎","engine","系统"],["打开任务中心","tasks","系统"],
 ["显示属性表","bottom","视图"],["控件与主题管理","uimanager","系统"],["添加栅格数据","addraster","图层"],["添加 TIF","addtif","图层"],
 ["插件中心","extensions","拓展"],["热重载插件","pluginsReload","拓展"]
];
// Original command handlers remain registered for mapped real Ribbon actions.
const existingCommands=new Set(commands.map(item=>item[1]));
for(const groups of Object.values(legacyConfig))for(const [group,items] of groups)
 for(const [label,,cmd] of items)if(!existingCommands.has(cmd)){
  existingCommands.add(cmd);commands.push([label,cmd,group]);
 }
for(const [cmd,label] of [["zoomselected","缩放至所选要素"],["measurefeature","要素量测"],["prevview","上一视图"],["nextview","下一视图"],["setscale","缩放到比例尺"],["addraster","添加栅格数据"],["addtif","添加 TIF"],["createdata","新建数据"],["vctimport","VCT 文件"],["pastespecial","选择性粘贴"]])
 if(!existingCommands.has(cmd)){existingCommands.add(cmd);commands.push([label,cmd,"地图"]);}
let currentRibbonTab="地图";
window.GWExtensions?.registerCore(config,id=>legacyCommand(id),commands);
function ribbonEntry([label,icon,cmd,meta],index=0){
 const status=meta?.status||"ready",menu=Array.isArray(meta?.children)&&meta.children.length>0;
 const mapped=meta?.target||cmd;
 const ariaTip=status==="placeholder"?label+"（待开发）":label;
 const attrs=menu?
  ' data-gw-ref-menu="'+escape(cmd)+'" data-gw-menu-targets="'+escape(meta.children.map(child=>child.target||child.command).filter(Boolean).join(" "))+'" aria-expanded="false" aria-haspopup="menu"':
  ' data-command="'+escape(mapped)+'"';
 const iconOnly=Boolean(meta?.iconOnly);
 return '<button type="button" class="ribbon-action'+(meta&&index===0?" is-featured":"")+(iconOnly?" gw-icon-only":"")+'"'+attrs+
   ' data-gw-ref-status="'+escape(status)+'" data-gw-tip-title="'+escape(label)+'" data-gw-tip-cmd="'+escape(cmd)+'" aria-label="'+escape(ariaTip)+'">'+
   '<i data-icon="'+escape(window.ZGIcons?.forCommand(cmd,label,icon)||icon)+'" aria-hidden="true"></i>'+(iconOnly?"":'<span>'+escape(label)+'</span>')+
   (menu?'<i class="gw-ribbon-chevron" data-icon="chevron-down" aria-hidden="true"></i>':
    !iconOnly&&status==="placeholder"?
    '<small class="gw-ribbon-state" aria-hidden="true">待</small>':"")+'</button>';
}
const analysisReferenceColumns={"提取分析":[["g1-a1"],["g1-a2"],["g1-a3","g1-a4","g1-a5"]],"叠加分析":[["g2-a1"],["g2-a2"],["g2-a3","g2-a4","g2-a5"],["g2-a6","g2-a7","g2-a8"]],"邻近分析":[["g3-a1"],["g3-a2"],["g3-a3","g3-a4","g3-a5"]],"空间统计":[["g4-a1"],["g4-a2"],["g4-a3"],["g4-a4","g4-a5","g4-a6"]],"栅格分析":[["g5-a1"],["g5-a2","g5-a3","g5-a4"],["g5-a5","g5-a6","g5-a7"]],"密度与分布":[["g6-a1"],["g6-a2","g6-a3","g6-a4"]],"包络分析":[["g7-a1"]],"分析前处理":[["g8-a1","g8-a2","g8-a3"]]};
const qualityReferenceColumns={"质检任务":[["g1-a1"],["g1-a2"],["g1-a3"]],"几何质量":[["g2-a1"],["g2-a2"],["g2-a3"],["g2-a4"]],"面域完整":[["g3-a1"],["g3-a2"]],"线网连通":[["g4-a1"],["g4-a2"],["g4-a3"],["g4-a4"]],"空间关系":[["g5-a1"],["g5-a2"],["g5-a3"],["g5-a4"]],"结果报告":[["g6-a1"],["g6-a2"],["g6-a3"],["g6-a4"]]};
const cartographyReferenceColumns={"布局":[["g1-a1"]],"工具":[["g0-a1"],["g0-a2"],["g0-a3","g0-a4","g0-a5"],["g0-a6","g0-a7","g0-a8"]],"页面":[["g2-a1"],["g2-a2","g2-a3","g2-a4"]],"地图框":[["g3-a1"],["g3-a2"],["g3-a3"],["g3-a5","g3-a6","g3-a4"]],"地图整饰":[["g4-a1"],["g4-a2"],["g4-a3"]],"内容元素":[["g5-a3"],["g5-a1","g5-a2","g5-a4"]],"排版":[["g6-a2"],["g6-a3"],["g6-a8","g6-a4","g6-a5"],["g6-a9","g6-a7","g6-a6"]],"系列制图":[["g7-a1"],["g7-a2"],["g7-a3"]],"输出":[["g8-a1"],["g8-a2"]]};
const editorReferenceColumns={"编辑会话":[["g1-a1"],["g1-a2"],["g1-a3"],["g1-undo","g1-redo"]],"选择":[["g2-a1"],["g2-a2","g2-a3","g2-a4"]],"要素编辑":[["g3-a1"],["g3-a2"],["g3-a3"],["g5-a1"],["g5-a4"],["g5-a5"]],"几何编辑":[["g4-a1"],["g4-a2"],["g4-a3"],["g4-a4"],["g4-a5"]],"移动变换":[["g5-a2"],["g5-a3"],["g5-a6"]],"捕捉":[]};
const viewReferenceColumns={"面板":[["g1-a1"],["g1-a2"],["g1-a3"],["g1-a4"],["g1-a5"],["g1-a6"]]};
const mapReferenceColumns={
 "剪贴板":[["g1-a1"],["g1-a2","g1-a3","g1-a4"]],
 "文档":[["g2-a1"]],
 "图层":[["g3-a1"],["g3-a2"],["g3-a3"],["g3-a4","g3-a5","g3-a6"],["g3-a7","g3-a8","g3-a9"]],
 "地图导航":[["g4-a1","g4-a3","g4-a4"],["g4-a11","g4-a6","g4-a12"],
   ["g4-a7"],["g4-a8"],["g4-a9"],["g4-a10"],["g4-a2"],["g4-a5"],["g4-a13"]],
 "选择":[["g5-a1"],["g5-a2","g5-a3","g5-a4"]],
 "测量":[["g6-a1"],["g6-a2"],["g6-a3"]],
 "工具":[["g7-a1"],["g7-a2"],["g7-a3"]],
 "样式":[["g8-a1"]]
};
function editorSelectionControls(item){
 const mode=window.GWSystem?.editorSelectionMode||"create";
 const scope=window.GWSystem?.selectionScope||{mode:"all",ids:[]};
 const scopeText=scope.mode==="specific"&&scope.ids?.length?("已指定 "+scope.ids.length+" 个图层"):"全部可见图层";
 return '<div class="gw-editor-choice-panel" aria-label="选择选项">'+
  '<div class="gw-editor-option-row"><span>选择方式</span><select data-editor-combine aria-label="编辑要素选择方式">'+[["create","替换"],["add","追加"],["remove","去除"],["filter","保留交集"]].map(x=>'<option value="'+x[0]+'"'+(mode===x[0]?' selected':'')+'>'+x[1]+'</option>').join("")+'</select></div>'+
  '<div class="gw-editor-option-row"><span>作用图层</span><span class="gw-editor-scope-hint">按拾取范围</span></div>'+
  '<button class="gw-editor-layer-placeholder" data-editor-scope-btn data-command="'+escape(item?.[2]||"")+'" type="button" data-gw-tip-title="选择作用图层" data-gw-tip-desc="配置参与交互拾取的目标图层范围（全部可见图层或指定图层），避免底图或行政区面干扰地块点选。" aria-label="选择作用图层"><span class="gw-editor-scope-label">'+escape(scopeText)+'</span><span class="gw-editor-scope-action">选择图层</span></button></div>';
}
function editorSnappingControls(item){
 const cfg=window.GWSnapper?.getConfig?.()||{enabled:true,vertex:true,segment:true,midpoint:false,tolerancePx:10,scope:"editable_layers"};
 return '<div class="ribbon-items gw-editor-snap-panel" aria-label="空间捕捉设置">'+
  '<button type="button" class="ribbon-action is-featured gw-snap-master'+(cfg.enabled?' active gw-command-active':'')+'" data-gw-snap-toggle data-gw-tip-title="启用捕捉" data-gw-tip-desc="总开关：开启或关闭编辑绘制与折点拖拽时的空间自动捕捉辅助。" aria-label="启用捕捉" aria-pressed="'+Boolean(cfg.enabled)+'">'+
   '<span class="gw-snap-dot'+(cfg.enabled?' is-on':'')+'" aria-hidden="true"></span>'+
   '<svg class="gw-snap-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/><path d="m5 8 4 4"/><path d="m12 15 4 4"/></svg>'+
   '<span>启用捕捉</span>'+
  '</button>'+
  '<div class="gw-editor-snap-grid">'+
   '<div class="gw-editor-snap-types" role="group" aria-label="捕捉目标类型">'+
    '<button type="button" class="gw-snap-pill'+(cfg.vertex?' active':'')+'" data-gw-snap-type="vertex"'+(cfg.enabled?'':' disabled')+' data-gw-tip-title="捕捉顶点" data-gw-tip-desc="自动吸附到目标要素的折点、端点与点要素位置。" aria-label="捕捉顶点">顶点</button>'+
    '<button type="button" class="gw-snap-pill'+(cfg.segment?' active':'')+'" data-gw-snap-type="segment"'+(cfg.enabled?'':' disabled')+' data-gw-tip-title="捕捉边线" data-gw-tip-desc="自动吸附到目标线或面要素边界的最近垂足点。" aria-label="捕捉边线">边线</button>'+
    '<button type="button" class="gw-snap-pill'+(cfg.midpoint?' active':'')+'" data-gw-snap-type="midpoint"'+(cfg.enabled?'':' disabled')+' data-gw-tip-title="捕捉中点" data-gw-tip-desc="自动吸附到目标线段或边界边的几何中点。" aria-label="捕捉中点">中点</button>'+
   '</div>'+
   '<div class="gw-editor-snap-row">'+
    '<select data-gw-snap-scope aria-label="捕捉图层范围" data-gw-tip-title="捕捉图层范围" data-gw-tip-desc="选择捕捉仅作用于当前可编辑图层，或扩展至地图上全部可见矢量图层。"'+(cfg.enabled?'':' disabled')+'>'+
     '<option value="editable_layers"'+(cfg.scope==='editable_layers'?' selected':'')+'>可编辑层</option>'+
     '<option value="all_visible"'+(cfg.scope==='all_visible'?' selected':'')+'>全部可见</option>'+
    '</select>'+
    '<label class="gw-snap-tol" data-gw-tip-title="捕捉容差" data-gw-tip-desc="光标距离目标几何在设定像素范围内时触发自动吸附（1~100 px）。"><input type="number" min="1" max="100" step="1" data-gw-snap-tol value="'+escape(cfg.tolerancePx)+'"'+(cfg.enabled?'':' disabled')+'/><span>px</span></label>'+
    '<button type="button" class="gw-snap-more" data-command="'+escape(item?.[2]||"gis.ref-editor.g6-a1")+'" data-gw-tip-title="更多捕捉设置" data-gw-tip-desc="打开空间捕捉高级设置窗口，配置捕捉优先级、容差滑块与全部捕捉规则。" aria-label="更多捕捉设置">···</button>'+
   '</div>'+
  '</div>'+
 '</div>';
}
function renderRibbonItems(tab,title,items){
 const layout=({"地图":mapReferenceColumns,"分析":analysisReferenceColumns,"质检":qualityReferenceColumns,"制图":cartographyReferenceColumns,"编辑":editorReferenceColumns,"视图":viewReferenceColumns}[tab]||{})[title];
 if(!layout){
  if(tab==="拓展"||!["地图","分析","质检","制图","编辑","视图","开始"].includes(tab)){
   const majorItems=[],compactItems=[];
   const hasExplicit=items.some(it=>it[3]?.size==="large"||it[3]?.size==="compact");
   if(items.length<=3&&!hasExplicit){
    majorItems.push(...items);
   }else{
    items.forEach((it,idx)=>{
     const sz=it[3]?.size;
     if(sz==="large"||(!hasExplicit&&idx===0))majorItems.push(it);
     else compactItems.push(it);
    });
   }
   const majorHtml=majorItems.map(item=>'<div class="gw-map-col gw-map-major">'+ribbonEntry(item,0)+'</div>').join("");
   const compactHtml=Array.from({length:Math.ceil(compactItems.length/3)},(_,i)=>
    '<div class="gw-map-col gw-map-stack">'+compactItems.slice(i*3,i*3+3).map(item=>ribbonEntry(item,-1)).join("")+'</div>'
   ).join("");
   return '<div class="ribbon-items gw-map-cols">'+majorHtml+compactHtml+'</div>';
  }
  return '<div class="ribbon-items">'+items.map((item,index)=>ribbonEntry(item,index)).join("")+'</div>';
 }
  if(tab==="编辑"&&title==="捕捉")return editorSnappingControls(items[0]);
  const entries=new Map(items.map(item=>[item[2].split(".").pop(),item]));
 const used=new Set();
 const columns=layout.map(keys=>{
  const found=keys.map(key=>{
   const item=entries.get(key);
   if(item)used.add(key);
   return item;
  }).filter(Boolean);
  if(!found.length)return "";
  const stacked=found.length>1;
  return '<div class="gw-map-col '+(stacked?"gw-map-stack":"gw-map-major")+'">'+
   found.map(item=>ribbonEntry(item,stacked?-1:0)).join("")+'</div>';
 }).join("");
  if(tab==="编辑"&&title==="选择")used.add("g2-a5");
  const leftovers=items.filter(item=>!used.has(item[2].split(".").pop()));
 const extra=Array.from({length:Math.ceil(leftovers.length/3)},(_,i)=>'<div class="gw-map-col gw-map-stack">'+leftovers.slice(i*3,i*3+3).map(item=>ribbonEntry(item,-1)).join("")+'</div>').join("");
  return '<div class="ribbon-items gw-map-cols">'+columns+extra+
    (tab==="编辑"&&title==="选择"?editorSelectionControls(entries.get("g2-a5")):"")+'</div>';
}
/* Scheme B: single-band Ribbon with 54px major buttons and adaptive
   three-row compact columns. Preserve the *original button nodes*, commands,
   menu attributes and delegated listeners when visually rearranging. */
const gwHybridTabs=new Set(["地图","符号与注记","分析","质检","制图","编辑","视图","拓展"]);
const gwHybridStates=new WeakMap();
const gwHybridLabelMeasure=document.createElement("canvas").getContext("2d");
function gwHybridPaint(state,demoted,rows){
 const large=state.large.slice(0,state.large.length-demoted);
 const compact=[...state.small,...state.large.slice(state.large.length-demoted)];
 const frag=document.createDocumentFragment();
 for(const button of large){
  button.classList.add("is-featured");
  const col=document.createElement("div");col.className="gw-map-col gw-map-major";
  col.append(button);frag.append(col);
 }
 for(let i=0;i<compact.length;i+=rows){
  const col=document.createElement("div");col.className="gw-map-col gw-map-stack";
  for(const button of compact.slice(i,i+rows)){
   button.classList.remove("is-featured");col.append(button);
  }
  frag.append(col);
 }
 for(const node of state.special)frag.append(node);
 state.items.replaceChildren(frag);
 state.demoted=demoted;
}
function gwHybridGetStates(track){
 let states=gwHybridStates.get(track);
 if(states)return states;
 states=[...track.children].map(group=>{
  const items=group.querySelector(".ribbon-items.gw-map-cols");
  if(!items)return {group,raw:true};
  const large=[],small=[];
  for(const col of [...items.querySelectorAll(":scope>.gw-map-col")]){
   for(const button of [...col.querySelectorAll(":scope>.ribbon-action")]){
    const label=button.querySelector(":scope>span");
    // Complete label must fit the same 54px wide large button.
    const major=col.classList.contains("gw-map-major")&&
     button.classList.contains("is-featured")&&label&&(()=>{const range=document.createRange();range.selectNodeContents(label);
      if(gwHybridLabelMeasure){gwHybridLabelMeasure.font=getComputedStyle(label).font;
        return gwHybridLabelMeasure.measureText(label.textContent||"").width<=46;}
       return range.getBoundingClientRect().width<=46;})();
    (major?large:small).push(button);
   }
  }
  const special=[...items.children].filter(node=>!node.classList.contains("gw-map-col"));
  return {group,items,large,small,special,demoted:0};
 });
 gwHybridStates.set(track,states);
 return states;
}
function gwHybridFit(track,states,rows,available){
 const gap=parseFloat(getComputedStyle(track).columnGap)||0;
 // Each group has a small finite number of possibilities. Measure each one
 // once, then solve the layout without more experimental DOM reflows.
 const options=states.map(state=>{
  if(state.raw)return [state.group.getBoundingClientRect().width];
  const widths=[];
  for(let demoted=0;demoted<=state.large.length;demoted++){
   gwHybridPaint(state,demoted,rows);
   widths.push(state.group.getBoundingClientRect().width);
  }
  gwHybridPaint(state,0,rows);
  return widths;
 });
 // Multiple-choice knapsack: for a fixed count of demotions, keep the
 // minimum possible total width. This retains the MOST large buttons that
 // can fit without moving entire groups onto a second Ribbon band.
 let dp=new Map([[0,{width:0,choices:[]}]]);
 for(const widths of options){
  const next=new Map();
  for(const [cost,candidate] of dp){
   for(let demoted=0;demoted<widths.length;demoted++){
    const total=cost+demoted,width=candidate.width+widths[demoted];
    const old=next.get(total);
    if(!old||width<old.width)
     next.set(total,{width,choices:[...candidate.choices,demoted]});
   }
  }
  dp=next;
 }
 const extra=Math.max(0,states.length-1)*gap;
 const solutions=[...dp.entries()].map(([cost,v])=>({
  cost,width:v.width+extra,choices:v.choices
 }));
 const feasible=solutions.filter(v=>v.width<=available)
  .sort((a,b)=>a.cost-b.cost||a.width-b.width);
 const best=feasible[0]||solutions.sort((a,b)=>a.width-b.width||a.cost-b.cost)[0];
 states.forEach((state,i)=>{if(!state.raw)gwHybridPaint(state,best.choices[i],rows);});
 return {needed:Math.ceil(best.width),major:states.reduce((sum,s)=>
  sum+(s.raw?0:s.large.length-s.demoted),0)};
}
// Preserve the established three-row visual standard. Compressing every group
// to 4/5 rows made GIS tools unreadable and changed the Ribbon's geometry.
function gwHybridApply(){
 if(!gwHybridTabs.has(currentRibbonTab))return;
 const content=$("ribbon-content"),track=$("gw-ribbon-group-track");
 if(!content||!track)return;
 content.classList.add("gw-hybrid");
 content.classList.remove("gw-hybrid-tight");
 content.dataset.gwHybridRows="3";
 content.dataset.gwHybridOverflow="false";
 // Rebuild the group grid consistently even when there is ample screen space.
 // Only compact labels that genuinely fit the 54px major slot remain large;
 // long command captions are arranged in the existing three-row small grid.
 gwHybridGetStates(track).forEach(state=>{
  if(!state.raw)gwHybridPaint(state,0,3);
 });
}

let ribbonOverflowRaf=0;
function updateRibbonOverflow(){
 const track=$("gw-ribbon-group-track"),more=$("gw-ribbon-more"),counter=$("gw-ribbon-more-count");
 if(!track||!more)return;
  gwHybridApply();
 const groups=[...track.children],gap=parseFloat(getComputedStyle(track).columnGap)||0;
 more.hidden=true;
 groups.forEach(group=>{group.hidden=false;});
 // A three-row Ribbon stays at its established height. Never squeeze the
 // complete professional GIS toolset into 4/5 illegible rows.
 if(gwHybridTabs.has(currentRibbonTab)){
  document.documentElement.style.removeProperty("--ribbon");
  const widths=groups.map(group=>group.getBoundingClientRect().width);
  const full=widths.reduce((sum,w)=>sum+w,0)+Math.max(0,groups.length-1)*gap;
  if(full<=track.clientWidth+1){
   counter.textContent="";more.setAttribute("aria-expanded","false");return;
  }
  // Reserve the real More button, then find the largest ORDERED group prefix
  // fitting in three rows. Demote no more than one-third of major buttons.
  more.hidden=false;
  const available=track.clientWidth;
  const states=gwHybridGetStates(track);
  let visible=1;
  for(let count=groups.length-1;count>=1;count--){
   const chosen=states.slice(0,count);
   const result=gwHybridFit(track,chosen,3,available);
   const majors=chosen.reduce((sum,state)=>sum+(state.raw?0:state.large.length),0);
   if(result.needed<=available+1 &&
      majors-result.major<=Math.floor(majors/3)){
    visible=count;break;
   }
  }
  groups.forEach((group,i)=>{group.hidden=i>=visible;});
  const count=groups.length-visible;
  counter.textContent=count+" 个分组";
  more.title="查看其余 "+count+" 个工具分组";
  more.setAttribute("aria-label","更多工具，含 "+count+" 个分组");
  more.setAttribute("aria-expanded","false");
  return;
 }
 const widths=groups.map(group=>group.getBoundingClientRect().width);
 const full=widths.reduce((sum,w)=>sum+w,0)+Math.max(0,groups.length-1)*gap;
 if(full<=track.clientWidth+1){
  counter.textContent="";more.setAttribute("aria-expanded","false");return;
 }
 more.hidden=false;
 const available=track.clientWidth;
 let used=0,visible=0,overflow=false;
 groups.forEach((group,i)=>{
  const width=widths[i]+(visible?gap:0);
  if(!overflow&&used+width<=available+1){used+=width;visible++;group.hidden=false;}
  else{overflow=true;group.hidden=true;}
 });
 const count=groups.length-visible;
 counter.textContent=count+" 个分组";
 more.title="查看其余 "+count+" 个工具分组";
 more.setAttribute("aria-label","更多工具，含 "+count+" 个分组");
 more.setAttribute("aria-expanded","false");
}
function scheduleRibbonOverflow(){
 if(ribbonOverflowRaf)return;
 ribbonOverflowRaf=requestAnimationFrame(()=>{ribbonOverflowRaf=0;updateRibbonOverflow();});
}
window.addEventListener("resize",scheduleRibbonOverflow);
const ribbonTrackCache=new Map();
let ribbonTabsSignature="";
const HIDDEN_RIBBON_TABS=new Set(["质检"]);
function ribbon(tab){
  const preserveTabFocus=Boolean(document.activeElement?.closest?.("#ribbon-tabs [data-tab]"));
  const contributions=window.GWExtensions?.layout?.()||config;
  if(!contributions[tab]||HIDDEN_RIBBON_TABS.has(tab))tab="地图";
  currentRibbonTab=tab;
  if(!gwHybridTabs.has(tab))document.documentElement.style.removeProperty("--ribbon");
  window.GWReferenceRibbon?.close?.();
  const contentEl=$("ribbon-content"),tabsEl=$("ribbon-tabs");
  contentEl.classList.toggle("gw-ref-ribbon",tab!=="开始");
  contentEl.classList.toggle("gw-map-screenshot",tab==="地图");
   contentEl.classList.toggle("gw-analysis-screenshot",tab==="分析");
   contentEl.classList.toggle("gw-screenshot-ribbon",gwHybridTabs.has(tab));
   contentEl.classList.toggle("gw-hybrid",gwHybridTabs.has(tab));
   for(const name of ["质检","制图","编辑","视图"])contentEl.classList.toggle({"质检":"gw-quality-screenshot","制图":"gw-cartography-screenshot","编辑":"gw-editor-screenshot","视图":"gw-view-screenshot"}[name],tab===name);
  const tabKeys=Object.keys(contributions).filter(t=>!HIDDEN_RIBBON_TABS.has(t)),nextTabsSig=tabKeys.join("\x1f");
  if(ribbonTabsSignature!==nextTabsSig||!tabsEl.children.length){
   ribbonTabsSignature=nextTabsSig;
   ribbonTrackCache.clear();
   const coreTabSet=new Set(["地图","符号与注记","分析","制图","编辑","视图","质检","开始"]);
   let sepInserted=false;
   tabsEl.innerHTML=tabKeys.map(t=>{
    const isAddin=!coreTabSet.has(t);
    const sep=(isAddin&&!sepInserted)?(sepInserted=true,'<span class="gw-ribbon-tab-sep" aria-hidden="true"></span>'):"";
    const cls=(t===tab?'active':'')+(isAddin?' is-addin-tab':'');
    return sep+'<button role="tab" type="button" aria-controls="ribbon-content" class="'+cls.trim()+'" aria-selected="'+(t===tab)+'" data-tab="'+escape(t)+'">'+escape(t)+'</button>';
   }).join("");
  }else{
   for(const btn of tabsEl.children){
    if(!btn.dataset?.tab)continue;
    const active=btn.dataset.tab===tab;
    btn.classList.toggle("active",active);
    btn.setAttribute("aria-selected",active?"true":"false");
   }
  }
  const tabGroups=contributions[tab]||[];
  const cacheEntry=ribbonTrackCache.get(tab);
  let moreBtn=$("gw-ribbon-more");
  if(!moreBtn){
   const tpl=document.createElement("div");
   tpl.innerHTML='<button type="button" id="gw-ribbon-more" aria-haspopup="menu" aria-expanded="false" hidden><i data-icon="layers-3" aria-hidden="true"></i><span class="gw-ribbon-more-title">更多工具</span><span id="gw-ribbon-more-count" class="gw-ribbon-more-count"></span></button>';
   moreBtn=tpl.firstElementChild;
   iconify(moreBtn);
  }
  if(cacheEntry&&cacheEntry.groups===tabGroups){
   contentEl.replaceChildren(cacheEntry.track,moreBtn);
  }else{
   const track=document.createElement("div");
   track.id="gw-ribbon-group-track";
   track.innerHTML=tabGroups.map(([title,items],i)=>'<div class="ribbon-group" data-gw-group-index="'+i+'">'+renderRibbonItems(tab,title,items)+'<div class="ribbon-label">'+escape(title)+'</div></div>').join("");
   iconify(track);
   window.GWUI?.bind?.(track);
   ribbonTrackCache.set(tab,{groups:tabGroups,track});
   contentEl.replaceChildren(track,moreBtn);
  }
  window.GWSystem?.refreshClipboardCommands?.();
  window.GWSnapper?.bindRibbon?.(contentEl);
  gwHybridApply(); // Fit before first paint; avoid a transient two-row Ribbon.
  scheduleRibbonOverflow();
   requestAnimationFrame(()=>window.GWInteraction?.refresh());
  if(preserveTabFocus)requestAnimationFrame(()=>[...tabsEl.children].find(x=>x.dataset.tab===tab)?.focus({preventScroll:true}));
}
function saveLayout(){try{localStorage.setItem("geoworkspace.layout.v03",JSON.stringify({rightOpen:!$("right-dock").hidden}));}catch(_){}}
function init(){
 ribbon("地图");wire();
 try{const prefs=JSON.parse(localStorage.getItem("geoworkspace.layout.v03")||"{}");
   if(prefs.rightOpen&&!window.GWRightDock){$("right-dock").hidden=false;$("right-resize").hidden=false;}
   // Result panels are deliberately never restored at startup.
 }catch(_){}
 if(!window.GWMapLibre){toast("地图渲染引擎未加载",true);return;}
 const map=L.map("map",{zoomControl:false,attributionControl:false,doubleClickZoom:false});
 S.map=map;map.setView([32.05372,118.77350],15);
 window.GWLivePreview?.attach(map);
  window.GWDrawPreview?.attach(map);
 // Map navigation is provided by Ribbon and mouse; no corner zoom widgets.
 map.on("mousemove",e=>{
  if(!S._coordEl)S._coordEl=$("map-coordinates");
  S._coordPending=e.latlng;
  if(!S._coordRaf){
   S._coordRaf=requestAnimationFrame(()=>{
    S._coordRaf=0;
    const p=S._coordPending;
    if(p&&S._coordEl)S._coordEl.textContent="经度 "+p.lng.toFixed(6)+"　纬度 "+p.lat.toFixed(6);
   });
  }
  if(S.draw)window.GWDrawPreview?.onMove(e.latlng);
   else if(S.measuring&&S.measureStart)window.GWLivePreview?.showPath("distance",[S.measureStart],e.latlng);
 });
 map.on("zoomend",()=>$("status-scale").textContent="地图缩放 "+map.getZoom());
 map.on("moveend",syncScaleVisibility);
 map.on("click",e=>{
   if(window.GWSystem?.wasBoxGesture?.())return;
  if(S.draw){
   S.coords.push([e.latlng.lng,e.latlng.lat]);
   window.GWDrawPreview?.onClick();
   if(S.draw==="point")finishDraw();
   return;
  }
  if(S.measuring){
   if(!S.measureStart){S.measureStart=e.latlng;window.GWLivePreview?.showPath("distance",[e.latlng],e.latlng);toast("点击第二个位置完成测量");return;}
   const start=S.measureStart;
    const dist=map.distance(start,e.latlng);
   if(S.measureLine){map.removeLayer(S.measureLine);S.measureLine=null;}
   // Completed measurement is a persistent map result, without a redundant popup.
   // Legacy temporary MapLibre popup removed: retained result has its own card.
    window.GWLivePreview?.clear();
   S.measuring=false;S.measureStart=null;
    let resultId=null;
    try{resultId=window.GWMapAnnotations?.addResult?.({type:"distance",points:[[start.lat,start.lng],[e.latlng.lat,e.latlng.lng]],value:dist});}
    catch(err){log("距离成果保存异常："+(err?.message||"未知错误"));}
    if(resultId){window.GWMapV5?.open?.("results",resultId);toast("距离已保留到“标记”");}
    else toast("距离保留失败，请检查工程或成果数量上限",true);
    try{window.GWInteraction?.setTool?.("navpan",{silent:true});}catch(_){}
     log("地图估算距离 "+dist.toFixed(1)+" 米");return;
  }
  const tool=window.GWInteraction?.activeTool;
  if((tool==="select"||tool==="selectbox")&&!e.gwHit){
   // Clicking empty space may clear selections; it must not change Tool.
   if(!e.originalEvent?.shiftKey&&!e.originalEvent?.ctrlKey&&!e.originalEvent?.altKey)
    window.GWSystem?.setSelection([],{combine:"create"});
  }

 });
 map.on("dblclick",e=>{if(S.draw){L.DomEvent.stop(e.originalEvent);finishDraw();}});
 map.on("contextmenu",e=>window.GeoWorkspaceContext?.map(e.originalEvent));
}
function countFeatures(){return S.layers.reduce((n,l)=>n+l.features.length,0);}
function updateSourceCaption(){
 const layers=S.layers||[];
 const sources=[...new Set(layers.filter(l=>l.sourcePath).map(l=>l.sourcePath))];
 const active=S.layer?.sourcePath||sources[0];
 const filename=active?String(active).split(/[\\/]/).filter(Boolean).at(-1):"";
 const caption=sources.length===1?"本地数据 · "+filename:
  sources.length>1?"本地数据 · "+sources.length+" 个数据源":
  layers.length?"示例数据 · "+layers.length+" 个图层":"本地数据 · 尚未添加";
 const name=$("gw-source-caption"),count=$("gw-source-count");
 if(name){name.textContent=caption;name.title=active||caption;}
 if(count)count.textContent=layers.length+" 图层";
}
// A bounded set of Canvas lanes per large source layer. Every incremental
// commit updates one renderer rather than repainting all source geometries.
function streamCanvas(l,index=0){
 if(!l._gwStreamCanvases)l._gwStreamCanvases=[];
 let renderer=l._gwStreamCanvases[index];
 if(renderer)return renderer;
 renderer=L.canvas({padding:.15,tolerance:7});
 const original=renderer._redraw;
 if(!l._gwCanvasPaint)l._gwCanvasPaint={calls:0,totalMs:0,maxMs:0,slowFrames:0};
 renderer._redraw=function(...args){
  const t=performance.now();
  try{return original.apply(this,args);}
  finally{
   const elapsed=performance.now()-t,m=l._gwCanvasPaint;
   if(m){m.calls++;m.totalMs+=elapsed;m.maxMs=Math.max(m.maxMs,elapsed);
    if(elapsed>16)m.slowFrames++;}
  }
 };
 l._gwStreamCanvases[index]=renderer;
 if(index===0)l._gwStreamCanvas=renderer;
 return renderer;
}
function style(l){
 const options={color:l.color,weight:l.kind==="line"?3:1.4,fillColor:l.color,
  fillOpacity:l.opacity??(l.kind==="polygon"?.2:.9),opacity:.95};
 if(l.stream&&S.map)options.renderer=l._gwRendererOverride||streamCanvas(l,0);
 return options;
}
function attach(l){
 l.features.forEach((f,i)=>{if(f.id===undefined||f.id===null)f.id=l.id+"-item-"+i;});
 const group=L.geoJSON({type:"FeatureCollection",features:l.features},{
  style:()=>style(l),
  pointToLayer:(f,ll)=>L.circleMarker(ll,{radius:6,...style(l)}),
  onEachFeature:(f,part)=>{
   if(l.stream && window.GWSystem?.selected?.some(x=>x.layer?.id===l.id&&String(x.feature?.id)===String(f.id))){
     part.setStyle?.({color:"#f6ba47",fillColor:"#f6ba47",weight:4.5,fillOpacity:.52});
   }
   part.on("click",e=>{
     const tool=window.GWInteraction?.activeTool||"navpan";
     if(tool==="select"||tool==="selectbox"){
       L.DomEvent.stopPropagation(e);
       window.GWSystem?.selectFeature(l,f,e.originalEvent);
     }else if(tool==="identify"){
       L.DomEvent.stopPropagation(e);
       window.GWSystem?.identifyFeature(l,f,e.latlng);
     }
     // Pan does not select, zoom, open popups, or change the inspector.
   });
   part.on("contextmenu",e=>{window.GeoWorkspaceContext?.feature(l,f,e.originalEvent);L.DomEvent.stopPropagation(e);});
  }
 });
 S.geo.set(l.id,group);if(layerShown(l))group.addTo(S.map);
 window.GWSystem?.refreshSelectionStyles?.();
}
// Maintain one Leaflet canvas renderer but split large streams into resident
// viewport tiles. Old distant tile geometry can be evicted without touching
// the source or losing the ability to reload on another pan.
function appendStreamBatch(layer,features,tile=null){
 if(!layer?.stream||!Array.isArray(features)||!features.length)return;
 let group=S.geo.get(layer.id);
 if(!group||typeof group.addData!=="function"){
  layer.features=[];attach(layer);group=S.geo.get(layer.id);
 }
 if(tile!==null&&typeof L!=="undefined"&&typeof group.addLayer==="function"){
  if(!(layer._gwTileGroups instanceof Map))layer._gwTileGroups=new Map();
  if(!(layer._gwTileFeatures instanceof Map))layer._gwTileFeatures=new Map();
  let bucket=layer._gwTileGroups.get(tile);
  if(!bucket){
   // Reuse onEachFeature, style, pointToLayer and the shared Canvas renderer.
   bucket=L.geoJSON({type:"FeatureCollection",features:[]},group.options);
   group.addLayer(bucket);layer._gwTileGroups.set(tile,bucket);
   layer._gwTileFeatures.set(tile,[]);
  }
  // Large streams spread committed pages across at most three Canvas lanes;
  // this is renderer isolation, NOT a limit on total rendered features.
  const lanes=layer.sourceCount>=50000?3:1;
  const lane=(layer._gwRenderCommitIndex||0)%lanes;
  layer._gwRenderCommitIndex=(layer._gwRenderCommitIndex||0)+1;
  layer._gwRendererOverride=streamCanvas(layer,lane);
  try{bucket.addData({type:"FeatureCollection",features});}
  finally{layer._gwRendererOverride=null;}
  layer._gwTileFeatures.get(tile).push(...features);
 }else{
  group.addData({type:"FeatureCollection",features});
 }
 layer.features.push(...features);
 layer.loadedCount=layer.features.length;
}
async function loadDemo(){
 try{const r=await api("/api/layers");
  window.GWSystem?.setSelection([],{combine:"create"});
  window.GWRowSelection?.reset();
  window.GWInteraction?.setTool("navpan",{silent:true});
  S.geo.forEach(g=>S.map.removeLayer(g));S.geo.clear();S.layers=r.layers;
  S.layer=S.layers[0]||null;S.feature=null;S.drafts=[];S.undone=[];
  S.layers.forEach(attach);updateSourceCaption();renderLayers();renderInspector();renderBottom();legend();fit();
  $("map-empty").hidden=true;
  $("status-features").textContent=S.layers.some(x=>x.nativeMvt)?("WebGL 图层 · 加载中"):(countFeatures()+" 要素");window.GWMapLibre?.refreshStatus?.();
  log("已加载 4 个图层、"+countFeatures()+" 个合成要素");toast("演示工程加载成功");
 }catch(e){toast(e.message,true);}
}
function fit(){
 if(!S.map)return;
 const active=S.layers.filter(l=>l.visible).map(l=>S.geo.get(l.id)).filter(Boolean);
 if(!active.length){S.map.setView([32.05372,118.77350],15);return;}
 const b=L.featureGroup(active).getBounds();if(b.isValid())S.map.fitBounds(b.pad(.12),{animate:false,maxZoom:17});
}
function legend(){
 if(!$("legend-list"))return;
 $("legend-list").innerHTML=S.layers.filter(l=>l.visible&&l.kind!=="table"&&l.kind!=="raster").map(l=>
  window.GWSymbology?.legendHtml?.(l)||
  '<div class="legend-row"><span class="legend-chip" style="--color:'+escape(l.color)+'"></span>'+escape(l.name)+'</div>').join("");
}
function renderLayers(){if(window.GWLayerTree){window.GWLayerTree.render();return;}
 $("layer-count").textContent=S.layers.length;
 $("layer-list").innerHTML=S.layers.map(l=>'<div class="layer-row '+(S.layer?.id===l.id?'active':'')+'" data-layer="'+escape(l.id)+'" data-kind="'+escape(l.kind)+'" style="--layer-color:'+escape(l.color)+'"><input type="checkbox" class="layer-check" aria-label="图层显隐" '+(l.visible?'checked':'')+'><span class="layer-symbol"></span><span class="layer-info"><b>'+escape(l.name)+'</b><small>'+(l.stream?("显示 "+l.features.length+" 条 · 按需加载"):(l.features.length+" 个要素"))+" · "+(l.kind==="table"?"表":l.kind==="raster"?"栅格":l.kind==="polygon"?"面":l.kind==="line"?"线":"点")+'</small></span><button class="layer-more" title="定位到图层"><i data-icon="maximize"></i></button></div>').join("");
 iconify($("layer-list"));
}
function activate(l){S.layer=l;S.feature=null;updateSourceCaption();renderLayers();renderInspector();renderBottom();}
function select(l,f){
 // Attribute-row and programmatic selection must not open a popup or jump the map.
 window.GWSystem?.setSelection([{layer:l,feature:f}],{combine:"create"});
}
async function inspectAttributeRow(layer,record){
 if(!layer||!record)return;
 try{
  let feature=record;
  if(layer.nativeMvt){
   const fid=Number(record.id);
   if(!Number.isSafeInteger(fid))throw Error("属性行缺少原始FID");
   const original=await window.GWSystem.api("/api/gis-v2/features/"+layer.nativeRegistration.id+"/"+encodeURIComponent(String(fid)));
   feature={type:"Feature",id:fid,properties:original.properties||{},geometry:original.geometry||null};
  }
  window.GWSystem.setSelection([{layer,feature}],{combine:"create"});
  if(feature.geometry){const box=L.geoJSON(feature).getBounds();if(box.isValid())S.map.fitBounds(box.pad(.15),{maxZoom:17});}
 }catch(ex){toast("原始属性行定位失败："+ex.message,true);}
}
function renderInspector(){
 if(window.GWRightDock)return;
 const host=$("inspector-body"),l=S.layer,f=S.feature;
  if(S.rightTab==="editor-attr"&&window.GWEditorAttributes?.renderPanel){window.GWEditorAttributes.renderPanel();return;}
  if(S.rightTab==="manage"&&window.GWMapTools?.renderPanel){window.GWMapTools.renderPanel();return;}if(S.rightTab==="markers"||S.rightTab==="results"){const legacy=S.rightTab;S.rightTab="details";window.GWMapV5?.open?.(legacy);}
 if(S.rightTab==="quality"){
  host.innerHTML=S.quality?'<div class="quality-card"><div class="inspector-title">基础几何质量</div><div class="quality-score">'+(S.quality.issues.length?"需复核":"全部通过")+'</div><p>已检查 '+S.quality.checked+(S.quality.scope==='sample'?' 个源数据抽样要素':' 个原始示例要素')+'</p><small>'+escape(S.quality.note)+'</small></div>':'<div class="inspector-placeholder"><i data-icon="shield-check"></i><b>暂无质检结果</b><p>运行基础几何质检后显示</p></div>';
 }else if(S.rightTab==="symbol"){
  host.innerHTML=l?'<div class="inspector-title">'+escape(l.name)+' · 符号系统</div><div class="inspector-subtitle">当前图层样式 · 实时预览</div><div class="inspector-control"><label>主颜色 <output>'+escape(l.color)+'</output></label><input type="color" id="symbol-color" class="style-color" value="'+escape(l.color)+'"></div><div class="inspector-control"><label>不透明度 <output>'+Math.round((l.opacity??1)*100)+'%</output></label><input type="range" class="style-slider" id="symbol-opacity" min=".2" max="1" step=".05" value="'+(l.opacity??1)+'"></div><div class="inspector-tip">符号调整仅在当前地图中临时生效，不会修改原始 GIS 数据。</div>':'<div class="inspector-placeholder">先选择图层，再管理符号。</div>';
 }else if(f){
  host.innerHTML='<div class="inspector-title">'+escape(f.properties?.名称||"已选要素")+'</div><div class="inspector-subtitle">'+escape(l?.name)+' · '+escape(f.geometry?.type)+'</div><div class="inspector-section">属性字段</div>'+Object.entries(f.properties||{}).map(([k,v])=>'<div class="property-row"><span>'+escape(k)+'</span><strong>'+escape(v)+'</strong></div>').join("");
 }else if(l){
  host.innerHTML='<div class="inspector-title">'+escape(l.name)+'</div><div class="inspector-subtitle">当前选中图层</div><div class="property-row"><span>要素数量</span><strong>'+(l.nativeMvt?(Number.isFinite(l.sourceCount)?l.sourceCount.toLocaleString():"未知"):l.features.length)+'</strong></div><div class="property-row"><span>几何类型</span><strong>'+escape(l.kind)+'</strong></div><div class="property-row"><span>坐标系</span><strong>EPSG:4326</strong></div><div class="inspector-tip">单击地图要素显示详细属性。</div>';
 }else host.innerHTML='<div class="inspector-placeholder"><i data-icon="mouse-pointer-2"></i><b>尚未选择数据</b><p>点击地图或图层查看详细信息</p></div>';
 iconify(host);
}
function tableHtml(){
 return '<div class="table-empty">属性表组件尚未初始化，请刷新界面。</div>';
}
function renderBottom(){
 if(!$("bottom-dock"))return;
 if(S.bottomTab==="attributes"&&window.GWAttributeTable){window.GWAttributeTable.render();return;}
 $("attribute-count").textContent=S.layer?.features.length||0;
 $("table-context").textContent=S.layer?S.layer.name+" · "+S.layer.features.length+" 条已显示数据":"未选择图层";
 if(S.bottomTab==="attributes")$("bottom-panel-body").innerHTML=tableHtml();
 else if(S.bottomTab==="quality")$("bottom-panel-body").innerHTML=S.quality?'<div class="quality-card">检查 '+S.quality.checked+' 条 · 通过 '+S.quality.passed+' 条 · 问题 '+S.quality.issues.length+' 条<small>'+escape(S.quality.note)+'</small></div>':'<div class="table-empty">尚未运行质检</div>';
 else $("bottom-panel-body").innerHTML=S.logs.map(x=>'<div class="property-row" style="padding:8px 13px"><span>'+escape(x.t)+'</span><strong style="flex:1;text-align:left">'+escape(x.msg)+'</strong></div>').join("")||'<div class="table-empty">暂无日志</div>';
}
function doc(t){
 S.doc=t;
 if(t!=="layout")window.GWLayouts?.deactivate?.();
 if(t==="map"&&window.GWDocuments?.activeId)window.GWDocuments.renderTabs();
  else document.querySelectorAll(".doc-tab").forEach(n=>n.classList.toggle("active",n.dataset.doc===t));
 $("map-stage").hidden=t!=="map";$("tabular-view").hidden=t!=="data";$("scene-placeholder").hidden=t!=="scene";
 if($("layout-stage"))$("layout-stage").hidden=t!=="layout";
 if(t==="data"){if(window.GWAttributeTable)window.GWAttributeTable.render("table-standalone");else $("table-standalone").innerHTML=tableHtml();}
 if(t==="map")setTimeout(()=>S.map?.invalidateSize(),100);
}
function leftTab(t){
  if(t==="toolbox")t="layers";
  if(!["layers","markers","catalog"].includes(t))return;
  S.leftTab=t;
  document.querySelectorAll("[data-lefttab]").forEach(n=>n.classList.toggle("active",n.dataset.lefttab===t));
  ["layers","markers","catalog","toolbox"].forEach(name=>{const pane=$("left-"+name);if(pane)pane.hidden=name!==t;});
  if(t==="markers")window.GWMapV5?.render?.();
 }
function rightTab(t){if(t==="markers"||t==="results")return window.GWMapV5?.open?.(t);if(["details","symbol","quality"].includes(t))return;S.rightTab=t;if(window.GWRightDock?.openPanel){window.GWRightDock.openPanel(t);return;}document.querySelectorAll("[data-righttab]").forEach(n=>n.classList.toggle("active",n.dataset.righttab===t));renderInspector();}
function bottomTab(t){if(t==="quality")return;S.bottomTab=t;window.GeoWorkspaceBottom?.open(t);}
function togglePanel(t,hide){
 if(t==="right"&&window.GWRightDock){
  if(hide===true){window.GWRightDock.hide();return;}
  if(hide===false){if(window.GWRightDock.openIds.length)window.GWRightDock.show();return;}
  if($("right-dock").hidden){if(window.GWRightDock.openIds.length)window.GWRightDock.show();}
  else window.GWRightDock.hide();
  return;
 }
 const panel=$(t+"-dock"),handle=$(t+"-resize");
 panel.hidden=hide??!panel.hidden;if(handle)handle.hidden=panel.hidden;
 if(t==="left")$("left-reopen").hidden=!panel.hidden;
  window.GWInteraction?.panel(t,!panel.hidden);
  if(t==="right" && panel.hidden)window.GWInteraction?.panel("style",false);
  if(t==="right")saveLayout();
 setTimeout(()=>S.map?.invalidateSize(),100);
}
function resize(id,panel,varname,sign){
 const h=$(id);let start=null,w=0;
 h.addEventListener("pointerdown",e=>{if(e.button!==0)return;start=e.clientX;w=$(panel).getBoundingClientRect().width;h.setPointerCapture(e.pointerId);h.classList.add("dragging");});
 h.addEventListener("pointermove",e=>{if(start===null)return;document.documentElement.style.setProperty(varname,Math.max(170,Math.min(430,w+(e.clientX-start)*sign))+"px");S.map?.invalidateSize();});
 const end=()=>{start=null;h.classList.remove("dragging");};
 h.addEventListener("pointerup",end);h.addEventListener("pointercancel",end);
}
function modal(title,msg){
 $("modal-title").textContent=title;$("modal-content").textContent=msg;$("modal-scrim").hidden=false;$("modal-confirm").hidden=true;
  window.GWInteraction?.dialogOpened(window.GWInteraction?.lastIssued);
}
function closeModal(){$("modal-scrim").hidden=true;window.GWInteraction?.dialogClosed();}
function beginDraw(kind){
 if(!S.map||!["point","line","polygon"].includes(kind))return false;
 if(!S.layer?.graphicsStorage&&(!S.layer?.localGraphic||S.layer.kind!==kind))createGraphicLayer(undefined,kind);
 S.draw=kind;S.coords=[];S.measuring=false;
 $("map").classList.add("is-drawing");$("map-empty").hidden=true;
 S.map.getContainer().style.cursor="crosshair";
 S.map.dragging?.disable?.();
 window.GWDrawPreview?.begin(kind);
 toast(kind==="point"?"移动鼠标预览点位，单击完成点":
  kind==="line"?"逐点单击绘制线，移动鼠标预览下一段，双击结束":
  "逐点单击绘制面，移动鼠标预览填充与边界，双击结束");
 return true;
}
function createGraphicLayer(name,kind="polygon"){
 return window.GWDocuments?.addLocalGraphicLayer?.({name:name||({point:"点图形图层",line:"线图形图层",polygon:"面图形图层"}[kind]),kind,color:"#2f6cc2",features:[],groupPath:[]})||false;
}
function finishDraw(){
 if(!S.draw)return false;
 const kind=S.draw,points=window.GWDrawPreview?.normalize(S.coords)||S.coords;
 const minimum=kind==="point"?1:kind==="line"?2:3;
 if(points.length<minimum){toast("至少需要 "+minimum+" 个不重复的顶点",true);return false;}
 const geometry=kind==="point"?{type:"Point",coordinates:points[0]}:
  kind==="line"?{type:"LineString",coordinates:points}:
  {type:"Polygon",coordinates:[[...points,points[0]]]};
 if(S.layer?.graphicsStorage){
  const layer=S.layer;
  S.coords=[];
  window.GWDrawPreview?.finish();
  void window.GWSystem.appendDiskGraphic(layer,geometry).catch(error=>{
   window.GWDiagnostics?.emit?.("web.gis","WARN","GRAPHICS_DRAW_FAILED","磁盘图形操作未完成");
   toast(error.message,true);
  });
  return true;
 }
 const f={type:"Feature",id:"temp-"+Date.now()+"-"+Math.floor(Math.random()*10000),
  properties:{"名称":"临时绘制","状态":"未保存","来源":"当前地图临时草稿"},geometry};
 let layer=S.layer?.localGraphic&&S.layer.kind===kind?S.layer:null;
 if(!layer){layer=createGraphicLayer(undefined,kind);if(!layer)return false;}
 const id=layer.id;
 layer.features.push(f);S.drafts.push({id,f});S.undone=[];
 if(S.geo.has(id))S.map.removeLayer(S.geo.get(id));attach(layer);
 S.draw=kind;S.coords=[];$("map").classList.add("is-drawing");
 S.map.getContainer().style.cursor="crosshair";
 window.GWDrawPreview?.finish();
 activate(layer);legend();$("status-features").textContent=S.layers.some(x=>x.nativeMvt)?("WebGL 图层 · 加载中"):(countFeatures()+" 要素");window.GWMapLibre?.refreshStatus?.();
 log("新增"+({point:"点",line:"线",polygon:"面"}[kind])+
  "草稿（"+points.length+"顶点，未保存至 GIS 数据源）");
 return true;
}
function undo(){
 const x=S.drafts.pop();if(!x)return toast("没有可撤销的操作");
 S.undone.push(x);const l=S.layers.find(n=>n.id===x.id);
 if(l){l.features=l.features.filter(f=>f.id!==x.f.id);S.map.removeLayer(S.geo.get(l.id));
 if(l.features.length||l.localGraphic)attach(l);else {S.layers=S.layers.filter(n=>n.id!==l.id);S.geo.delete(l.id);S.layer=S.layers[0];}}
 renderLayers();renderInspector();renderBottom();legend();$("status-features").textContent=S.layers.some(x=>x.nativeMvt)?("WebGL 图层 · 加载中"):(countFeatures()+" 要素");window.GWMapLibre?.refreshStatus?.();log("撤销绘制");
}
function redo(){
 const x=S.undone.pop();if(!x)return toast("没有可重做的操作");
 let l=S.layers.find(n=>n.id===x.id);
 if(!l){const kind=x.f.geometry.type.toLowerCase();l={id:x.id,name:"绘制草稿",kind:kind==="linestring"?"line":kind,color:"#ecab69",visible:true,features:[]};S.layers.push(l);}
 l.features.push(x.f);S.drafts.push(x);
 if(S.geo.has(l.id))S.map.removeLayer(S.geo.get(l.id));attach(l);activate(l);legend();$("status-features").textContent=S.layers.some(x=>x.nativeMvt)?("WebGL 图层 · 加载中"):(countFeatures()+" 要素");window.GWMapLibre?.refreshStatus?.();log("重做绘制");
}
async function quality(){
 try{
  const layer=S.layer;
  if(layer?.sourcePath&&layer?.sourceLayer&&["point","line","polygon"].includes(layer.kind)){
   const doc=window.GWDocuments?.activeId;
   const result=await window.GWSystem.blocking("正在检查真实 GIS 图层抽样几何","spin",async w=>{
    w.step("只读加载前200个源FID，检测基础几何异常");
    return await window.GWSystem.api("/api/quality/source",
     {method:"POST",data:{path:layer.sourcePath,layer:layer.sourceLayer,limit:200}});
   });
   if(doc!==window.GWDocuments?.activeId||!S.layers.includes(layer)){
    toast("地图已切换，抽样质检结果未写入当前文档",true);return;
   }
   S.quality=result;
   rightTab("quality");
   log("真实源抽样质检 "+result.checked+" 条 · "+result.issues.length+" 项基础异常");
   toast("只读抽样质检 "+result.passed+"/"+result.checked+" 条通过"+
    (result.hasMore?"；尚有未抽样源要素":"")+"（非全库拓扑质检）");
   return;
  }
  if(window.GeoWorkspaceTasks)return await window.GeoWorkspaceTasks.start("quality");
  S.quality=await api("/api/quality");
  rightTab("quality");
  log("基础质检检查 "+S.quality.checked+" 条原始要素");
  toast("质检完成 · "+S.quality.passed+"/"+S.quality.checked+" 通过");
 }catch(e){toast(e.message,true);}
}
async function query(){
 const term=await window.GWUI?.promptText?.({title:"属性查询",message:"输入属性关键字（例如 ZD-001、建筑、工业）",placeholder:"例如 ZD-001、建筑、工业"});
 if(!term?.trim())return;
 try{const r=await api("/api/query?term="+encodeURIComponent(term.trim()));
 if(!r.items.length)return modal("查询结果","没有找到包含该关键字的属性记录。");
 const entry=r.items[0],l=S.layers.find(n=>n.id===entry.layerId);
 if(l){doc("map");select(l,entry.feature);}
 toast("找到 "+r.count+" 个要素，已定位第一条");log("属性查询 "+term+"："+r.count+" 条");
 }catch(e){toast(e.message,true);}
}
async function engine(){try{const d=await api("/api/gis-v2/status");modal("GIS 原生引擎","主渲染：原生 GPU 矢量瓦片引擎\n后台：原生空间计算内核\n地图数据：矢量瓦片流式加载\n原始FID读取：只读");}catch(e){toast(e.message,true);}}
function download(name,data){
 const content=typeof data==="string"?data:JSON.stringify(data,null,2);
 void window.GWDownloader?.download?.({name,content,mime:"application/json"});
}
function palette(open){
 $("command-scrim").hidden=!open;
 if(open){$("command-input").value="";filterCommands();$("command-input").focus();}
}
function filterCommands(){
 const q=$("command-input").value.trim().toLowerCase();
 $("command-results").innerHTML=(window.GWExtensions?.searchable?.()||commands).filter(c=>(c[0]+c[2]+c[1]).toLowerCase().includes(q)).map(c=>'<button data-command="'+c[1]+'"><span>'+escape(c[0])+'</span><small>'+escape(c[2])+'</small></button>').join("")||'<div class="table-empty">没有匹配的命令</div>';
}
function openExtensionManager(){
 if(window.GWPluginCenter?.open){window.GWPluginCenter.open();return;}
 const plugins=window.GWExtensions?.plugins||[];
 modal("GeoWorkspace 扩展管理","当前只执行可信预装插件；在线下载和第三方原生代码尚未启用。");
 const host=$("modal-content");
 const note=document.createElement("p");
 note.textContent="插件命令由统一注册表分发，停用后 Ribbon 与搜索入口同步撤销；不会中断 GIS Core。";
 host.append(note);
 if(!plugins.length){const empty=document.createElement("p");empty.textContent="当前没有预装扩展";host.append(empty);return;}
 for(const plugin of plugins){
  const row=document.createElement("div");
  row.className="property-row";
  const details=document.createElement("span");
  details.textContent=plugin.id+" · "+plugin.version+" · "+plugin.commands.length+" 条命令 · "+(plugin.enabled?"已启用":"已停用");
  const button=document.createElement("button");
  button.type="button";button.className="gw-btn";
  button.textContent=plugin.enabled?"停用":"启用";
  button.setAttribute("aria-label",(plugin.enabled?"停用":"启用")+" "+plugin.id);
  button.onclick=()=>{
   try{window.GWExtensions.setEnabled(plugin.id,!plugin.enabled);openExtensionManager();}
   catch(error){toast(error.message,true);}
  };
  row.append(details,button);host.append(row);
 }
}
function command(c){
  const ran=window.GWExtensions?.execute(c);
  if(ran)return window.GWExtensions.consumeResult?.()||ran;
  return legacyCommand(c);
}
async function legacyCommand(c){
 window.GWInteraction?.track(c);
  if(window.GWInteraction?.dispatch(c))return;
  if(window.GWSystem?.route(c)){window.GWInteraction?.afterCommand(c);return;}
 switch(c){
 case"demo":return loadDemo();case"fit":return fit();case"zoomin":S.map?.zoomIn();return true;case"zoomout":S.map?.zoomOut();return true;
 case"grid":return; // Legacy call intentionally disabled: map canvas is always solid.
 case"quality":return quality();case"qualityTab":return bottomTab("quality");case"query":window.GWSystem?.route("selectattr");window.GWInteraction?.dialogOpened("query");return;
 case"uimanager":return window.GWUIManager?.open();
  case"extensions":return openExtensionManager();
  case"pluginsReload":return (async()=>{
   try{
    await window.GWPlugins?.reload?.();
    toast("插件热重载完成");
   }catch(err){
    toast("插件热重载失败："+String(err?.message||err),true);
   }
  })();
   case"maplibrelab":{
   const params=new URLSearchParams();
   if(S.layer?.sourcePath)params.set("path",S.layer.sourcePath);
   if(S.layer?.sourceLayer)params.set("layer",S.layer.sourceLayer);
   location.href="/maplibre-lab.html"+(params.toString()?"?"+params:"");
   return;
  }
 case"style":togglePanel("right",false);window.GWInteraction?.panel("style",true);return rightTab("symbol");case"engine":return engine();
 case"point":case"line":case"polygon":return beginDraw(c);
 case"finish":if(finishDraw())return window.GWInteraction?.setTool("navpan",{silent:true});return;case"undo":return undo();case"redo":return redo();
 case"select":S.draw=null;S.coords=[];window.GWDrawPreview?.cancel();$("map").classList.remove("is-drawing");return toast("已切换为要素选择模式");
 case"measure":S.draw=null;S.measuring=true;S.measureStart=null;return toast("地图上点击两点进行球面距离估算");
 case"export":if(!S.layers.length)return toast("请先加载数据");download("GeoWorkspace_演示要素.geojson",{type:"FeatureCollection",features:S.layers.flatMap(l=>l.features)});log("已导出 GeoJSON");return;
 case"qaExport":if(!S.quality)return toast("先运行质检");download("GeoWorkspace_基础质检.json",S.quality);return;
 case"rules":return modal("基础质检规则","已实现：坐标有效范围、空几何、线顶点数、面环闭合。\n专业宗地拓扑与扩展质检规则正在陆续接入。");
 case"left":return togglePanel("left");case"right":return togglePanel("right");
 case"bottom":return window.GeoWorkspaceBottom?.isOpen?window.GeoWorkspaceBottom.close():bottomTab("attributes");
 case"catalog":return leftTab("catalog");case"layers":return leftTab("layers");
 case"tasks":return window.GeoWorkspaceTasks?.open();case"inventory":return window.GeoWorkspaceTasks?.start("inventory");case"map":return doc("map");case"data":return bottomTab("attributes");case"scene":return modal("功能规划","当前没有加载三维引擎，本阶段先保留完整二维地图。");
 case"help":return modal("操作说明","加载演示数据 → 图层管理 → 地图选择与属性表 → GIS 基础质检。\nCtrl+K 搜索功能。可拖动左右面板边缘。\n演示数据均为虚构数据。");
 case"planned":return modal("专业功能移植中","该专业功能模块正在持续迭代接入中。");
 default:return toast("暂不支持此命令");
 }
}
function layerShown(layer){
 if(!layer.visible)return false;
 if(!layer.scaleRange||!S.map)return true;
 const scale=window.GWSystem?.scaleDenominator?.(S.map.getCenter().lat,S.map.getZoom());
 if(!scale)return true;
 const {far,near}=layer.scaleRange;
 return (!far||scale<=far*(1+1e-9))&&(!near||scale>=near*(1-1e-9));
}
function syncLayerVisibility(layer){
 const renderer=S.geo.get(layer.id),map=S.map;
 if(!renderer||!map)return false;
 const show=layerShown(layer);
 if(show===map.hasLayer(renderer))return false;
 if(show)map.addLayer(renderer);else map.removeLayer(renderer);
 return true;
}
function syncScaleVisibility(){
 let changed=false;
 for(const layer of S.layers)if(layer.scaleRange&&syncLayerVisibility(layer))changed=true;
 if(!changed)return;
 window.GWEditor?.onLayerVisibilityChanged?.();
 window.GWLabels07?.schedule?.();
 window.GWMapLibre?.refreshStatus?.();
 window.GeoWorkspace?.bringToFront?.();
}
function setLayersVisible(layers,visible){
 S.map?.clearHeldFrame?.();
 for(const layer of layers){
  layer.visible=visible;
  syncLayerVisibility(layer);
 }
 window.GWEditor?.onLayerVisibilityChanged?.();
 window.GeoWorkspace?.bringToFront?.();
}
function wire(){
 $("ribbon-tabs").onclick=e=>{const t=e.target.closest("[data-tab]");if(t)ribbon(t.dataset.tab);};
 $("ribbon-tabs").onkeydown=e=>{
  if(!["ArrowRight","ArrowLeft","Home","End"].includes(e.key))return;
  e.preventDefault();
  const tabs=[...$("ribbon-tabs").querySelectorAll("[data-tab]")];
  const at=tabs.findIndex(b=>b.dataset.tab===currentRibbonTab);
  const next=e.key==="Home"?0:e.key==="End"?tabs.length-1:
   (at+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;
  const name=tabs[next]?.dataset.tab;
  if(name){ribbon(name);$("ribbon-tabs").querySelectorAll("[data-tab]")[next]?.focus({preventScroll:true});}
 };
 document.addEventListener("click",e=>{
  const c=e.target.closest("[data-command]");
   if(c&&!c.disabled&&c.getAttribute("aria-disabled")!=="true"){palette(false);(window.GWUI?.invoke(c.dataset.command)??command(c.dataset.command));}
  const d=e.target.closest("[data-doc]");if(d)doc(d.dataset.doc);
 });
 // The redundant central map-empty welcome card was removed in v3.5.
 // Toolbar actions are provided by the Ribbon; corner controls were removed.
 $("top-file").onclick=()=>window.GWBackstage?.open?.();$("notifications").onclick=()=>toast("暂无新通知");
 $("account-menu-btn").onclick=()=>$("account-menu").hidden=!$("account-menu").hidden;
 $("logout-btn").onclick=async()=>{try{await api("/api/logout","POST",{});}catch(_){}showLogin();$("account-menu").hidden=true;};
 document.querySelectorAll("[data-lefttab]").forEach(b=>b.onclick=()=>leftTab(b.dataset.lefttab));
 document.querySelectorAll("[data-righttab]").forEach(b=>b.onclick=()=>rightTab(b.dataset.righttab));
 document.querySelectorAll("[data-bottom]").forEach(b=>b.onclick=()=>bottomTab(b.dataset.bottom));
 $("layer-list").onclick=e=>{
  const row=e.target.closest("[data-layer]");if(!row||e.target.closest(".gw-layer-grip"))return;
  const mf=window.GWLayouts?.isActive?.()?window.GWLayouts.getSelectedMapFrame?.():null;
  if(mf&&e.target.matches(".layer-check")){
   window.GWLayouts.setMapFrameLayerOverride(mf.id,row.dataset.layer,{visible:e.target.checked});
   return;
  }
  const l=S.layers.find(x=>x.id===row.dataset.layer);if(!l)return;
  if(e.target.matches(".layer-check")){
   setLayersVisible([l],e.target.checked);
   renderLayers();legend();window.GWLayouts?.refreshMapFramesForDocument?.(window.GWDocuments?.activeId);log((l.visible?"显示":"隐藏")+"图层："+l.name);
    if(l.stream)window.GWViewport?.schedule?.();
  }else if(e.target.closest(".layer-more")){activate(l);if(l.kind==="table")bottomTab("attributes");else{const b=S.geo.get(l.id)?.getBounds();if(b?.isValid())S.map.fitBounds(b.pad(.20),{maxZoom:17});}}
  else activate(l);
 };
 const rowHandler=e=>{const tr=e.target.closest("tr[data-feature]");if(tr&&S.layer){const f=S.layer.features.find(x=>String(x.id)===tr.dataset.feature);if(f){doc("map");select(S.layer,f);}}};
 $("table-standalone").onclick=rowHandler;
 // Result panel owns its own filtering handlers and is created only when opened.
 $("inspector-body").oninput=e=>{
  const l=S.layer;if(!l)return;
  if(e.target.id==="symbol-color"){l.color=e.target.value;delete l.categorized;}
  else if(e.target.id==="symbol-opacity")l.opacity=Number(e.target.value);
  else return;
  const g=S.geo.get(l.id);g?.eachLayer(n=>n.setStyle?.({color:l.color,fillColor:l.color,fillOpacity:l.opacity??.2}));if(l.nativeMvt)g?.setStyle?.({color:l.color,fillOpacity:l.opacity??.2});
  const out=e.target.closest(".inspector-control")?.querySelector("output");
  if(out)out.textContent=e.target.id==="symbol-color"?l.color:Math.round(l.opacity*100)+"%";
  renderLayers();legend();window.GWLayouts?.refreshMapFramesForDocument?.(window.GWDocuments?.activeId);window.GWProject?.noteEdit?.();
 };
 // No persistent bottom tab/toggle exists. Dynamic panel has an explicit close/remove button.
 $("left-collapse").onclick=()=>togglePanel("left",true);$("left-show").onclick=()=>togglePanel("left",false);
 $("right-collapse").onclick=()=>togglePanel("right",true);
 $("toggle-right").onclick=()=>togglePanel("right");
 resize("left-resize","left-dock","--left",1);resize("right-resize","right-dock","--right",-1);
 // One map document. Attribute table is a collapsible dock; no empty document tabs.
 $("modal-close").onclick=$("modal-dismiss").onclick=closeModal;
 $("global-search-trigger").onclick=()=>palette(true);
 $("command-input").oninput=filterCommands;
 $("command-results").onclick=null; // Registered commands use the common document delegate.
 $("command-scrim").addEventListener("pointerdown",e=>{if(e.target.id==="command-scrim")palette(false);});
 $("command-input").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();
   const b=$("command-results").querySelector("[data-command]");
   if(b){palette(false);(window.GWUI?.invoke(b.dataset.command)??command(b.dataset.command));}
  }};
 document.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();palette($("command-scrim").hidden);}
  if(e.key==="Escape"){palette(false);closeModal();$("account-menu").hidden=true;window.GWInteraction?.setTool("navpan",{silent:true});}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();undo();}
 });
 document.addEventListener("click",e=>{if(!e.target.closest("#account-menu,#account-menu-btn"))$("account-menu").hidden=true;});
}
iconify();
document.addEventListener("gw:extensions-changed",()=>{
  if(built)ribbon(currentRibbonTab);
  if(!$("command-scrim").hidden)filterCommands();
 });
 api("/api/session").then(async r=>{
 if(r.authenticated)return showApp(r.username,r.csrf);
 if(r.autoLoginAllowed){
  try{
   const ar=await api("/api/session/relogin-remembered","POST",{autoRestart:true});
   if(ar&&ar.ok&&ar.username)return showApp(ar.username,ar.csrf);
  }catch(_){}
 }
 showLogin();
 if(r.remembered)applyRememberedCreds(r.remembered);
}).catch(()=>showLogin());
window.GeoWorkspace={get state(){return S;},loadDemo,command,quality,query,createGraphicLayer,
  refresh(){updateSourceCaption();renderLayers();renderInspector();renderBottom();legend();window.GWLayouts?.refreshMapFramesForDocument?.(window.GWDocuments?.activeId);window.GWEditor?.onLayersChanged?.();$("status-features").textContent=S.layers.some(x=>x.nativeMvt)?("WebGL 图层 · 加载中"):(countFeatures()+" 要素");window.GWMapLibre?.refreshStatus?.();},
  updateStreamStatus(){
   $("status-features").textContent=countFeatures().toLocaleString()+" 要素";
   window.GWLayerTree?.updateCounts?.();
  },
  appendStreamBatch,setLayersVisible,layerShown,syncLayerVisibility,syncScaleVisibility,
  activate,select,inspectAttributeRow,attach,fit,log,toast,leftTab,rightTab,bottomTab,togglePanel,saveLayout,renderBottom,renderInspectorCore:renderInspector,beginDraw,finishDraw,
  showConfirm(title,message,callback){modal(title,message);$("modal-confirm").hidden=false;
    $("modal-confirm").onclick=()=>{closeModal();$("modal-confirm").hidden=true;callback();};},
  applyQuality(report){S.quality=report;renderInspector();renderBottom();log("基础质检完成："+report.checked+" 个要素");},
  bringToFront(){if(window.GWLayerTree){window.GWLayerTree.drawOrder();return;}for(const layer of [...S.layers].reverse())if(layer.visible){S.geo.get(layer.id)?.bringToFront();window.GWEditor?.bringLayerToFront?.(layer);}},iconify
};
})();
