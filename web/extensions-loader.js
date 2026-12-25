/* ZEROGIS bundled plugin loader. Only explicitly allowlisted local scripts
   can be loaded. Real registration events power the login entrance progress. */
(()=>{
 "use strict";
 const state={status:"discovering",total:null,loaded:0,failed:0,activeId:null,lastError:null};
 let readyPromise=null;
 let inflightBoot=null;
 const announce=(extra={})=>document.dispatchEvent(
  new CustomEvent("zg:plugin-progress",{detail:{...state,...extra}}));
 async function fetchWithRetry(url,init,attempts=5,baseDelayMs=250){
  let lastErr=null;
  for(let i=0;i<attempts;i++){
   try{
    const resp=await fetch(url,init);
    if(resp.ok||(resp.status>=400&&resp.status<500))return resp;
    lastErr=Error("HTTP "+resp.status);
   }catch(err){
    lastErr=err;
   }
   if(i<attempts-1)await new Promise(r=>setTimeout(r,baseDelayMs*(i+1)));
  }
  throw lastErr||Error("Failed to fetch");
 }
 async function boot(){
  if(inflightBoot)return inflightBoot;
  inflightBoot=(async()=>{
   state.status="discovering";state.loaded=0;state.failed=0;state.lastError=null;
  try{
   const response=await fetchWithRetry("/extensions/registry.json",
    {credentials:"same-origin",cache:"no-store"},5,250);
   if(!response.ok)throw Error("扩展清单 HTTP "+response.status);
   const doc=await response.json();
   if(doc.apiVersion!==1||!Array.isArray(doc.bundled)||doc.bundled.length>32)
    throw Error("扩展清单不兼容");
   state.total=doc.bundled.length;
   state.status="loading";
   announce();
   const seen=new Set();
   for(const path of doc.bundled){
    if(typeof path!=="string"||
      !/^\/extensions\/[a-z][a-z0-9.-]*\/plugin\.js$/.test(path)||seen.has(path))
      throw Error("禁止非预装插件路径："+path);
    seen.add(path);
    state.activeId=path.split("/")[2];
    announce();
    const metadataUrl=path.replace(/\/plugin\.js$/,"/manifest.json");
    const metadataResponse=await fetchWithRetry(metadataUrl,{credentials:"same-origin",cache:"no-store"},4,200);
    if(!metadataResponse.ok)throw Error("插件元数据不存在："+path);
    const metadata=await metadataResponse.json();
    if(metadata.apiVersion!==1||!metadata.id||!path.includes("/"+metadata.id+"/"))
      throw Error("插件路径与元数据身份不一致："+path);
    if(!window.GWExtensions.plugins.some(item=>item.id===metadata.id))await new Promise((resolve,reject)=>{
     let done=false;
     const finish=error=>{
      if(done)return;
      done=true;clearTimeout(timer);
      document.removeEventListener("gw:extensions-changed",check);
      if(error)reject(error);else resolve();
     };
     const check=()=>{
      if(window.GWExtensions.plugins.some(item=>item.id===metadata.id))finish();
     };
     const timer=setTimeout(()=>finish(Error("插件注册未完成："+metadata.id)),5000);
     document.addEventListener("gw:extensions-changed",check);
     const script=document.createElement("script");
     script.src=path;script.async=true;
     script.onload=check;
     script.onerror=()=>finish(Error("插件加载失败："+path));
     document.head.append(script);
    });
    // Do not increment until the trusted script has called GWExtensions.install().
    state.loaded++;
    state.activeId=metadata.id;
    announce({pluginStatus:"registered"});
   }
   state.status="ready";
   state.activeId=null;
   announce();
   await loadDropInPlugins();
   return window.GWExtensions.plugins;
  }catch(error){
   state.status="error";
   state.failed++;
   state.lastError=String(error?.message||error);
   announce();
   window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",
    String(error.message||error));
   window.GeoWorkspace?.toast?.("预装插件加载失败："+String(error.message||error),true);
   throw error;
  }finally{
   inflightBoot=null;
  }
  })();
  return inflightBoot;
 }
 const loadedDropIn=new Map();
 async function loadDropInPlugins(){
  try{
   const resp=await fetchWithRetry("/plugins/registry.json",{credentials:"same-origin",cache:"no-store"},3,250);
   if(!resp.ok)return [];
   const doc=await resp.json();
   const list=Array.isArray(doc?.plugins)?doc.plugins:[];
   for(const meta of list){
    if(!meta?.id||!meta?.entry)continue;
    if(loadedDropIn.has(meta.id))continue;
    loadedDropIn.set(meta.id,meta);
    const v="?v="+(meta.mtime||0)+"_"+Date.now();
    for(const href of (meta.styles||[])){
     if(!document.querySelector('link[data-gw-plugin-style="'+meta.id+'"][href^="'+href+'"]')){
      const link=document.createElement("link");
      link.rel="stylesheet";link.href=href+v;
      link.dataset.gwPluginStyle=meta.id;
      document.head.append(link);
     }
    }
    await new Promise(resolve=>{
     const script=document.createElement("script");
     script.src=meta.entry+v;script.async=true;
     script.dataset.gwPluginEntry=meta.id;
     script.onload=()=>resolve();
     script.onerror=()=>{
      window.GWDiagnostics?.emit("web.ui","WARN","UI_PLUGIN_LOAD_FAILED","外置插件加载失败："+meta.id);
      resolve();
     };
     document.head.append(script);
    });
   }
   return list;
  }catch(_){
   return [];
  }
 }
 async function pluginApi(pluginId,subpath,options={}){
  const cleanId=encodeURIComponent(String(pluginId||"").trim());
  const cleanSub=String(subpath||"").replace(/^\/+/,"");
  const url="/api/plugins/"+cleanId+"/"+cleanSub;
  if(window.GWSystem?.api){
   const payload=options.data!==undefined?options.data:options.body;
   return window.GWSystem.api(url,{...options,data:payload});
  }
  const method=(options.method||"GET").toUpperCase();
  const headers={...(options.headers||{})};
  const init={method,credentials:"same-origin",headers};
  if(options.body!==undefined){
   headers["Content-Type"]="application/json";
   init.body=typeof options.body==="string"?options.body:JSON.stringify(options.body);
  }
  const resp=await fetch(url,init);
  const data=await resp.json().catch(()=>({}));
  if(!resp.ok)throw Error(data.error||("HTTP "+resp.status));
  return data;
 }
 window.GWPlugins=Object.freeze({
  list:()=>[...loadedDropIn.values()],
  loadDropInPlugins,
  api:pluginApi,
  async reload(){
   for(const pid of [...loadedDropIn.keys()]){
     try{window.GWExtensions?.uninstall?.(pid);}catch(_){}
     document.querySelectorAll('script[data-gw-plugin-entry="'+pid+'"],link[data-gw-plugin-style="'+pid+'"]').forEach(n=>n.remove());
    }
    loadedDropIn.clear();
   const res=await (window.GWSystem?.api?window.GWSystem.api("/api/plugins/reload",{method:"POST",data:{}}):fetch("/api/plugins/reload",{method:"POST",credentials:"same-origin"}));
   await loadDropInPlugins();
   return res;
  }
 });
 function startBoot(){
  readyPromise=boot().catch(error=>({
   error:String(error?.message||error),
   plugins:window.GWExtensions?.plugins||[]
  }));
  return readyPromise;
 }
 window.GWExtensionLoader=Object.freeze({
  boot,
  ensureReady:()=>state.status==="error"?startBoot():readyPromise,
  get progress(){return {...state};},
  get ready(){return state.status==="error"?startBoot():readyPromise;}
 });
 // Do not swallow errors silently: a typed error result survives to startup UI.
 startBoot();
})();
