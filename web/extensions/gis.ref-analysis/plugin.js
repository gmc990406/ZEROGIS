(async()=>{const path="/extensions/gis.ref-analysis/manifest.json";
 const r=await fetch(path,{credentials:"same-origin"});
 if(!r.ok)throw Error("Ribbon manifest unavailable: "+path);
 const handlers={};
 ["gis.ref-analysis.g1-a1","gis.ref-analysis.g1-a2","gis.ref-analysis.g1-a3","gis.ref-analysis.g1-a4","gis.ref-analysis.g1-a5"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisExtract?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("提取分析模块尚未就绪，请刷新重试",true);
  };
 });
 ["gis.ref-analysis.g2-a1","gis.ref-analysis.g2-a2","gis.ref-analysis.g2-a3","gis.ref-analysis.g2-a4","gis.ref-analysis.g2-a5","gis.ref-analysis.g2-a6","gis.ref-analysis.g2-a7","gis.ref-analysis.g2-a8.item1","gis.ref-analysis.g2-a8.item2","gis.ref-analysis.g2-a8.item3"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisOverlay?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("叠加分析模块尚未就绪，请刷新重试",true);
  };
 });
 ["gis.ref-analysis.g3-a1.item1","gis.ref-analysis.g3-a1.item2","gis.ref-analysis.g3-a1.item3","gis.ref-analysis.g3-a2","gis.ref-analysis.g3-a3","gis.ref-analysis.g3-a4","gis.ref-analysis.g3-a5"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisProximity?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("邻近分析模块尚未就绪，请刷新重试",true);
  };
 });
 ["gis.ref-analysis.g4-a1","gis.ref-analysis.g4-a2","gis.ref-analysis.g4-a3.item1","gis.ref-analysis.g4-a3.item2","gis.ref-analysis.g4-a3.item3","gis.ref-analysis.g4-a3.item4","gis.ref-analysis.g4-a4","gis.ref-analysis.g4-a5","gis.ref-analysis.g4-a6"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisStatistics?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("空间统计模块尚未就绪，请刷新重试",true);
  };
 });
 ["gis.ref-analysis.g5-a1","gis.ref-analysis.g5-a2","gis.ref-analysis.g5-a3","gis.ref-analysis.g5-a4.item1","gis.ref-analysis.g5-a4.item2","gis.ref-analysis.g5-a4.item3","gis.ref-analysis.g5-a5","gis.ref-analysis.g5-a6","gis.ref-analysis.g5-a7.item1","gis.ref-analysis.g5-a7.item2","gis.ref-analysis.g5-a7.item3"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisRaster?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("栅格分析模块尚未就绪，请刷新重试",true);
  };
 });
 ["gis.ref-analysis.g6-a1","gis.ref-analysis.g6-a2","gis.ref-analysis.g6-a3","gis.ref-analysis.g6-a4","gis.ref-analysis.g7-a1","gis.ref-analysis.g8-a1.item1","gis.ref-analysis.g8-a1.item2","gis.ref-analysis.g8-a1.item3","gis.ref-analysis.g8-a2.item1","gis.ref-analysis.g8-a2.item2","gis.ref-analysis.g8-a3.item1","gis.ref-analysis.g8-a3.item2","gis.ref-analysis.g8-a3.item3"].forEach(id=>{
  handlers[id]=()=>{
   if(window.GWAnalysisExtra?.handle?.(id))return;
   window.GeoWorkspace?.toast?.("空间分析扩展模块尚未就绪，请刷新重试",true);
  };
 });
 window.GWReferenceRibbon.install(await r.json(),handlers);
 })().catch(e=>{window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(e.message||e));
 window.GeoWorkspace?.toast?.("Ribbon 页签加载失败："+String(e.message||e),true);});
