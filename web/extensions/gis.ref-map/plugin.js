(async()=>{const path="/extensions/gis.ref-map/manifest.json";
 const r=await fetch(path,{credentials:"same-origin"});
 if(!r.ok)throw Error("Ribbon manifest unavailable: "+path);
 const handlers=Object.create(null);
 const activateTool=tool=>{
  if(window.GWUI?.invoke)return window.GWUI.invoke(tool);
  if(window.GWInteraction?.setTool)return window.GWInteraction.setTool(tool);
  return window.GWSystem?.route?.(tool);
 };
 const clipboardCommands={
  "gis.ref-map.g1-a1":()=>window.GWSystem.pasteContent(),
  "gis.ref-map.g1-a1.item1":()=>window.GWSystem.pasteContent(),
  "gis.ref-map.g1-a1.item2":()=>window.GWSystem.pasteSpecialContent(),
  "gis.ref-map.g1-a2":()=>window.GWSystem.copyContent(true),
  "gis.ref-map.g1-a3":()=>window.GWSystem.copyContent(false),
  "gis.ref-map.g1-a4":()=>window.GWSystem.copyContentPath(),
  "gis.ref-map.g2-a1":()=>window.GWSystem.newMap()
 };
 const activateMapSelect=tool=>{window.GWSystem?.setSelectionOrigin?.("map");return activateTool(tool);};
 const selectionCommands={
  "gis.ref-map.g5-a1":()=>activateMapSelect(["select","selectbox","selectpolygon"].includes(window.GWInteraction?.activeTool)?window.GWInteraction.activeTool:"select"),
  "gis.ref-map.g5-a1.item1":()=>activateMapSelect("select"),
  "gis.ref-map.g5-a1.item2":()=>activateMapSelect("selectbox"),
  "gis.ref-map.g5-a1.item3":()=>activateMapSelect("selectpolygon"),
  "gis.ref-map.g5-a2":()=>window.GWSystem?.selectByAttribute?window.GWSystem.selectByAttribute():window.GWSystem?.route?.("selectattr"),
  "gis.ref-map.g5-a3":()=>window.GWSystem?.selectByLocation?window.GWSystem.selectByLocation():window.GWSystem?.route?.("selectloc"),
  "gis.ref-map.g5-a4":()=>window.GWSystem?.clearSelection?window.GWSystem.clearSelection():window.GWSystem?.route?.("clearselect")
 };
 const services={
  "gis.ref-map.g3-a2.item3":["database",true],
  "gis.ref-map.g3-a2.item4":["auto",false],
  "gis.ref-map.g3-a3.item1":["wms",true],
  "gis.ref-map.g3-a3.item2":["wmts",true],
  "gis.ref-map.g3-a3.item3":["xyz",true],
  "gis.ref-map.g3-a3.item4":["wfs",true]
 };
 for(const [command,[type,locked]] of Object.entries(services))
  handlers[command]=()=>window.GWSystem.openLayerConnection(type,locked,command);
 Object.assign(handlers,clipboardCommands,selectionCommands);
 handlers["gis.ref-map.g3-a9"]=()=>window.GWSystem.openVctFiles("gis.ref-map.g3-a9");

 for(const [command,mode] of [["gis.ref-map.g3-a1.item1","imagery"],["gis.ref-map.g3-a1.item2","dem"]])
  handlers[command]=ctx=>{
   const open=window.GWSystem?.openRasterPreset;
   if(typeof open==="function")return open(mode,command);
   ctx.toast("本地栅格导入能力不可用",true);
  };
 handlers["gis.ref-map.g3-a4"]=ctx=>{
  if(!window.GeoWorkspace?.state?.map||!window.GWDocuments?.activeId){ctx.toast("请先新建并激活地图文档",true);return;}
  if(typeof window.GWSystem?.chooseLocal!=="function"||!window.GWFileBrowser){ctx.toast("本地路径导入能力不可用",true);return;}
  return window.GWSystem.chooseLocal({command:"gis.ref-map.g3-a4"});
 };
 handlers["gis.ref-map.g3-a5"]=ctx=>{
  const open=window.GWSystem?.openXYToPoints;
  if(typeof open==="function")return open("gis.ref-map.g3-a5");
  ctx.toast("XY 表转点能力不可用",true);
 };
 handlers["gis.ref-map.g3-a6"]=ctx=>{
  if(typeof window.GWDataCreateExport?.openCreate==="function")return window.GWDataCreateExport.openCreate();
  ctx.toast("新建本地数据模块尚未加载",true);
 };
 handlers["gis.ref-map.g7-a2"]=ctx=>{
  if(!window.GWMapTools?.startSwipe){ctx.toast("卷帘尚未加载",true);return;}
  window.GWMapTools.startSwipe();
 };
 handlers["gis.ref-map.g7-a3"]=ctx=>{
  if(!window.GWMapTools?.startCompare){ctx.toast("文档对比尚未加载",true);return;}
  window.GWMapTools.startCompare();
 };
 window.GWReferenceRibbon.install(await r.json(),handlers);
 })().catch(e=>{window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(e.message||e));
 window.GeoWorkspace?.toast?.("Ribbon 页签加载失败："+String(e.message||e),true);});
