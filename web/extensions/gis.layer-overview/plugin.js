/* A trusted bundled GIS extension; uses read-only host context only. */
(async()=>{
 "use strict";
 const request=await fetch("/extensions/gis.layer-overview/manifest.json",{credentials:"same-origin"});
 if(!request.ok)throw Error("图层信息插件清单读取失败");
 const manifest=await request.json();
 window.GWExtensions.install(manifest,{
  "gis.layer-overview.summary"(context){
   const layer=context.getActiveLayer();
   if(!layer){context.toast("请先在图层树选择一个图层");return;}
   const total=Number.isFinite(layer.sourceCount)?layer.sourceCount:layer.features?.length||0;
   const indexed=Number.isFinite(layer.indexedCount)?layer.indexedCount:null;
   const selected=context.getSelected().filter(item=>item.layer?.id===layer.id).length;
   const text="图层："+layer.name+" · 类型："+(layer.kind||"未知")+
    " · 源记录："+total.toLocaleString()+
    (indexed===null?"":" · 空间索引："+indexed.toLocaleString())+
    " · 当前选中："+selected+" · "+(layer.nativeMvt?"C++ MVT 只读":"临时绘制/内存图层");
   context.toast(text);
  }
 });
})().catch(error=>{
 window.GWDiagnostics?.emit("web.ui","ERROR","UI_EXTENSION_LOAD_FAILED",String(error.message||error));
 window.GeoWorkspace?.toast?.("图层信息插件注册失败："+String(error.message||error),true);
});