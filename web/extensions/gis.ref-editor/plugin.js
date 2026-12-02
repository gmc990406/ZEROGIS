(async()=>{const path="/extensions/gis.ref-editor/manifest.json";
 const r=await fetch(path,{credentials:"same-origin"});
 if(!r.ok)throw Error("Ribbon manifest unavailable: "+path);
 const manifest=await r.json(),handlers={};
 for(const command of manifest.commands)handlers[command.id]=()=>{if(!window.GWEditor)throw Error("编辑模块未加载，请重启release");return window.GWEditor.handle(command.id);};
 window.GWReferenceRibbon.install(manifest,handlers);
 })().catch(e=>{window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(e.message||e));
 window.GeoWorkspace?.toast?.("编辑Ribbon加载失败："+String(e.message||e),true);});
