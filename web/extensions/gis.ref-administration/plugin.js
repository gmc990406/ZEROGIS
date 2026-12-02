(async()=>{const path="/extensions/gis.ref-administration/manifest.json";
 const r=await fetch(path,{credentials:"same-origin"});
 if(!r.ok)throw Error("Ribbon manifest unavailable: "+path);
 window.GWReferenceRibbon.install(await r.json());
 })().catch(e=>{window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(e.message||e));
 window.GeoWorkspace?.toast?.("Ribbon 页签加载失败："+String(e.message||e),true);});
 