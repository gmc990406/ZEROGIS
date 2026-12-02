/* ZEROGIS bundled plugin loader. Only explicitly allowlisted local scripts
   can be loaded. Real registration events power the login entrance progress. */
(()=>{
 "use strict";
 const state={status:"discovering",total:null,loaded:0,failed:0,activeId:null,lastError:null};
 let readyPromise=null;
 const announce=(extra={})=>document.dispatchEvent(
  new CustomEvent("zg:plugin-progress",{detail:{...state,...extra}}));
 async function boot(){
  try{
   const response=await fetch("/extensions/registry.json",
    {credentials:"same-origin",cache:"no-store"});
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
    const metadataResponse=await fetch(metadataUrl,{credentials:"same-origin",cache:"no-store"});
    if(!metadataResponse.ok)throw Error("插件元数据不存在："+path);
    const metadata=await metadataResponse.json();
    if(metadata.apiVersion!==1||!metadata.id||!path.includes("/"+metadata.id+"/"))
      throw Error("插件路径与元数据身份不一致："+path);
    await new Promise((resolve,reject)=>{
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
  }
 }
 window.GWExtensionLoader=Object.freeze({
  boot,
  get progress(){return {...state};},
  get ready(){return readyPromise;}
 });
 // Do not swallow errors silently: a typed error result survives to startup UI.
 readyPromise=window.GWExtensionLoader.boot().catch(error=>({
  error:String(error?.message||error),
  plugins:window.GWExtensions?.plugins||[]
 }));
})();
