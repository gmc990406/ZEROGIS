(async()=>{const path="/extensions/gis.ref-cartography/manifest.json";
 const r=await fetch(path,{credentials:"same-origin"});
 if(!r.ok)throw Error("Ribbon manifest unavailable: "+path);
 const run=(fn)=>()=>{
  if(!window.GWLayouts){window.GeoWorkspace?.toast?.("制图工作区尚未就绪，请刷新重试",true);return;}
  fn(window.GWLayouts);
 };
 const runM3=(fn)=>()=>{
  if(!window.GWLayoutM3){window.GeoWorkspace?.toast?.("制图元素模块尚未就绪，请刷新重试",true);return;}
  fn(window.GWLayoutM3);
 };
 const runM4=(fn)=>()=>{
  if(!window.GWLayoutM4){window.GeoWorkspace?.toast?.("制图导出模块尚未就绪，请刷新重试",true);return;}
  fn(window.GWLayoutM4);
 };
 const runM5=(fn)=>()=>{
  if(!window.GWLayoutM5){window.GeoWorkspace?.toast?.("地图系列模块尚未就绪，请刷新重试",true);return;}
  fn(window.GWLayoutM5);
 };
 const runPro=(fn)=>()=>{
  if(!window.GWLayoutPro){window.GeoWorkspace?.toast?.("专业制图拓展模块尚未就绪，请刷新重试",true);return;}
  fn(window.GWLayoutPro);
 };
 const handlers={
  "gis.ref-cartography.g1-a1":run(L=>L.openNewLayoutDialog()),
  "gis.ref-cartography.g0-a1":run(L=>L.setTool("select")),
  "gis.ref-cartography.g0-a2":run(L=>L.setTool("pan")),
  "gis.ref-cartography.g0-a3":run(L=>L.zoomIn()),
  "gis.ref-cartography.g0-a4":run(L=>L.zoomOut()),
  "gis.ref-cartography.g0-a5":run(L=>L.fitLayout()),
  "gis.ref-cartography.g0-a6":run(L=>L.actualSize()),
  "gis.ref-cartography.g0-a7":run(L=>L.previousView()),
  "gis.ref-cartography.g0-a8":run(L=>L.nextView()),
  "gis.ref-cartography.g2-a1":run(L=>L.addPage()),
  "gis.ref-cartography.g2-a2":run(L=>L.openInsertPagesDialog()),
  "gis.ref-cartography.g2-a3":run(L=>L.deleteActivePage()),
  "gis.ref-cartography.g2-a4":run(L=>L.openPagePropertiesDialog()),
  "gis.ref-cartography.g3-a1":run(L=>L.startPlaceMapFrame()),
  "gis.ref-cartography.g3-a2":run(L=>L.activateMapFrame()),
  "gis.ref-cartography.g3-a3":run(L=>L.useCurrentExtent()),
  "gis.ref-cartography.g3-a4":run(L=>L.openMapFramePropertiesDialog()),
  "gis.ref-cartography.g3-a5":run(L=>L.previousMapExtent()),
  "gis.ref-cartography.g3-a6":run(L=>L.nextMapExtent()),
  "gis.ref-cartography.g4-a1":runM3(M=>M.addLegend()),
  "gis.ref-cartography.g4-a2":runM3(M=>M.addScaleBar()),
  "gis.ref-cartography.g4-a3.item1":runM3(M=>M.openNorthArrowDialog()),
  "gis.ref-cartography.g5-a3.item1":runM3(M=>M.addShape("rectangle")),
  "gis.ref-cartography.g5-a3.item2":runM3(M=>M.addShape("ellipse")),
  "gis.ref-cartography.g5-a3.item6":runM3(M=>M.addShape("triangle")),
  "gis.ref-cartography.g5-a3.item7":runM3(M=>M.addShape("line")),
  "gis.ref-cartography.g5-a3.item3":runM3(M=>M.addShape("polyline")),
  "gis.ref-cartography.g5-a3.item4":runM3(M=>M.addShape("polygon")),
  "gis.ref-cartography.g5-a3.item5":runM3(M=>M.addShape("arrow")),
  "gis.ref-cartography.g5-a3.item8":runM3(M=>M.addShape("marker")),
  "gis.ref-cartography.g5-a1.item1":runM3(M=>M.addText(false)),
  "gis.ref-cartography.g5-a1.item2":runM3(M=>M.addText(true)),
  "gis.ref-cartography.g5-a2":runM3(M=>M.addImage()),
  "gis.ref-cartography.g5-a4.item1":runM3(M=>M.addBlankTable()),
  "gis.ref-cartography.g5-a4.item2":runM3(M=>M.importTableCsv()),
  "gis.ref-cartography.g6-a2.item1":runM3(M=>M.alignElements("left")),
  "gis.ref-cartography.g6-a2.item2":runM3(M=>M.alignElements("center-h")),
  "gis.ref-cartography.g6-a2.item3":runM3(M=>M.alignElements("right")),
  "gis.ref-cartography.g6-a2.item4":runM3(M=>M.alignElements("top")),
  "gis.ref-cartography.g6-a2.item5":runM3(M=>M.alignElements("center-v")),
  "gis.ref-cartography.g6-a2.item6":runM3(M=>M.alignElements("bottom")),
  "gis.ref-cartography.g6-a2.item7":runM3(M=>M.alignElements("center")),
  "gis.ref-cartography.g6-a3.item1":runM3(M=>M.distributeElements("horizontal")),
  "gis.ref-cartography.g6-a3.item2":runM3(M=>M.distributeElements("vertical")),
  "gis.ref-cartography.g6-a8.item1":runM3(M=>M.selectAction("all")),
  "gis.ref-cartography.g6-a8.item2":runM3(M=>M.selectAction("none")),
  "gis.ref-cartography.g6-a8.item3":runM3(M=>M.selectAction("invert")),
  "gis.ref-cartography.g6-a4.item1":runM3(M=>M.matchSize("width")),
  "gis.ref-cartography.g6-a4.item2":runM3(M=>M.matchSize("height")),
  "gis.ref-cartography.g6-a4.item3":runM3(M=>M.matchSize("same")),
  "gis.ref-cartography.g6-a5.item1":runM3(M=>M.orderElements("front")),
  "gis.ref-cartography.g6-a5.item2":runM3(M=>M.orderElements("forward")),
  "gis.ref-cartography.g6-a5.item3":runM3(M=>M.orderElements("backward")),
  "gis.ref-cartography.g6-a5.item4":runM3(M=>M.orderElements("back")),
  "gis.ref-cartography.g6-a7.item1":runM3(M=>M.setLocked(true)),
  "gis.ref-cartography.g6-a7.item2":runM3(M=>M.setLocked(false)),
  "gis.ref-cartography.g6-a6.item1":runM3(M=>M.groupSelected()),
  "gis.ref-cartography.g6-a6.item2":runM3(M=>M.ungroupSelected()),
  "gis.ref-cartography.g6-a9.item1":run(L=>L.toggleAid("rulers")),
  "gis.ref-cartography.g6-a9.item2":run(L=>L.toggleAid("show_grid")),
  "gis.ref-cartography.g6-a9.item3":run(L=>L.toggleAid("show_guides")),
  "gis.ref-cartography.g6-a9.item4":run(L=>L.toggleAid("snap_grid")),
  "gis.ref-cartography.g6-a9.item5":run(L=>L.toggleAid("snap_guides")),
  "gis.ref-cartography.g6-a9.item6":run(L=>L.toggleAid("snap_items")),
  "gis.ref-cartography.g6-a9.item7":run(L=>L.openManageGuidesDialog()),
  "gis.ref-cartography.g8-a1.item1":runM4(M=>M.openExportPanel("pdf")),
  "gis.ref-cartography.g8-a1.item2":runM4(M=>M.openExportPanel("png")),
  "gis.ref-cartography.g8-a1.item3":runM4(M=>M.openExportPanel("svg")),
  "gis.ref-cartography.g7-a1":runM5(M=>M.openSeriesPanel()),
  "gis.ref-cartography.g7-a2":runM5(M=>M.togglePreview()),
  "gis.ref-cartography.g7-a3.item1":runM5(M=>M.openAtlasExport("pdf")),
  "gis.ref-cartography.g7-a3.item2":runM5(M=>M.openAtlasExport("png")),
  "gis.ref-cartography.g7-a3.item3":runM5(M=>M.openAtlasExport("svg")),
  "gis.ref-cartography.g8-a2":runM4(M=>M.printLayout("current")),
  "gis.ref-cartography.g2-a5":runPro(P=>P.openTemplatesPanel()),
  "gis.ref-cartography.g4-a4":runPro(P=>P.addAdjacentTable()),
  "gis.ref-cartography.g4-a5":runPro(P=>P.addChartElement()),
  "gis.ref-cartography.g4-a6":runPro(P=>P.addWatermarkElement("badge")),
  "gis.ref-cartography.g4-a7":runPro(P=>P.addAnnotationElement()),
  "gis.ref-cartography.g6-a10":runPro(P=>P.openOutlinePanel()),
 };
 window.GWReferenceRibbon.install(await r.json(),handlers);
 })().catch(e=>{window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(e.message||e));
 window.GeoWorkspace?.toast?.("Ribbon 页签加载失败："+String(e.message||e),true);});
