/* ZEROGIS read-only quick preview + Task Center native index + safe MVT promotion.
 * Only a bounded (<=12) non-editable visual proxy is displayed before indexing.
 * Full authoritative vectors become available only after the complete validated index.
 */
(()=>{"use strict";
 const jobs=new Map();
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const G=()=>window.GeoWorkspace;
 const docs=()=>window.GWDocuments;
 const ownerActive=item=>!item.owner||docs()?.activeId===item.owner;
 const hasOwner=item=>!item.owner||docs()?.list?.some(d=>d.id===item.owner);
 const currentLayer=item=>G()?.state?.layers?.includes(item.layer);
 function updateTree(item){
  if(ownerActive(item))window.GWLayerTree?.render?.();
 }
 function message(text,isError=false){G()?.toast?.(text,isError);}
 async function promote(item){
  if(!ownerActive(item)||!currentLayer(item))return false;
  const state=G()?.state,layer=item.layer;
  const info=await window.GWSystem.api("/api/gis-v2/register",{
    method:"POST",data:{path:item.path,layer:item.source.name}});
  if(!ownerActive(item)||!currentLayer(item))return false;
  const old=state.geo.get(layer.id),map=state.map;
  const original={
   features:layer.features,nativeMvt:layer.nativeMvt,nativePreview:layer.nativePreview,
   previewOnly:layer.previewOnly,nativeRegistration:layer.nativeRegistration,
   stream:layer.stream,sourceCount:layer.sourceCount};
  try{
   if(old)map.removeLayer(old);
   layer.features=[];layer.nativeMvt=true;layer.nativePreview=false;
   layer.previewOnly=false;layer.previewState="ready";
   layer.nativeRegistration=info;layer.stream=true;
   layer.sourceCount=Number(info.layer?.count??layer.sourceCount);
   const native=window.GWMapLibre.nativeLayer(layer,info);
   state.geo.set(layer.id,native);native.addTo(map);
   G()?.refresh?.();G()?.bringToFront?.();
   message("空间索引已完成，已从有限预览切换为完整的 WebGL 矢量瓦片");
   return true;
  }catch(error){
   Object.assign(layer,original);
   state.geo.set(layer.id,old);
   if(old)try{old.addTo(map);}catch(_){}
   updateTree(item);
   throw error;
  }
 }
 async function monitor(item){
  const api=window.GWSystem.api;
  let queryErrors=0;
  for(;;){
   if(!hasOwner(item)){jobs.delete(item.layer.id);return;}
   try{
    const result=await api("/api/tasks/"+encodeURIComponent(item.jobId));
    const task=result.task;
    if(!task)throw Error("索引任务状态丢失");
    queryErrors=0;
    item.layer.previewProgress=Math.max(0,Math.min(99,Number(task.progress)||0));
    if(task.status==="completed"){
     item.ready=true;item.layer.previewProgress=100;
     // The source is still provisional if a different map document is active.
     while(hasOwner(item)&&!ownerActive(item))await sleep(1500);
     if(hasOwner(item)){
      await promote(item);
      jobs.delete(item.layer.id);
     }
     return;
    }
    if(task.status==="failed"||task.status==="cancelled"){
     item.layer.previewState="failed";
     updateTree(item);
     message("空间索引"+(task.status==="cancelled"?"被取消":"失败")+"；地图目前仅显示有限预览。"+(task.error||task.message||""),true);
     jobs.delete(item.layer.id);
     return;
    }
    updateTree(item);
   }catch(error){
    if(++queryErrors>=3){
     item.layer.previewState="failed";
     updateTree(item);
     message("索引任务状态或正式图层切换失败，保留有限预览："+error.message,true);
     jobs.delete(item.layer.id);return;
    }
   }
   await sleep(1200);
  }
 }
 async function open({path,source,owner,deferViewUpdate=false,color}){
  const api=window.GWSystem?.api;
  if(typeof api!=="function")return null;
  let preview;
  try{
   preview=await api("/api/gis-v2/preview",{method:"POST",data:{path,layer:source.name}});
  }catch(error){
   // Preview must never break the existing safe, blocking index path.
   console.warn("Native GIS finite preview unavailable; falling back:",error.message);
   return null;
  }
  if(!ownerActive({owner}))throw Error("地图已切换，已取消过期预览");
  if(!preview?.previewOnly||!Array.isArray(preview.geojson?.features)||
     preview.geojson.features.length>12)throw Error("GIS有限预览协议错误");
  const state=G()?.state;
  if(!state||!state.map)throw Error("地图尚未初始化");
  const id="preview-"+Date.now()+"-"+Math.floor(Math.random()*10000000);
  const epsg=/^EPSG:([1-9]\d{0,7})$/i.exec(String(source.crs||"").trim());
  const layer={id,name:source.name,kind:source.kind,color:color||"#1884ab",
   visible:true,features:[],readOnly:true,stream:false,sourceLarge:true,
   nativePreview:true,previewOnly:true,previewState:"indexing",previewProgress:0,
   previewCount:preview.geojson.features.length,sourceCount:Number(source.count),
   sourcePath:path,sourceLayer:source.name,crs:"EPSG:4326",
   sourceCrs:epsg?{authority:"EPSG",code:Number(epsg[1]),wkt_name:"EPSG:"+epsg[1]}:null,
   sourceCrsUnknown:!epsg};
  const overlay=L.geoJSON(preview.geojson,{
   interactive:false,color:layer.color,fillColor:layer.color,fillOpacity:.14,
   radius:4,weight:1});
  state.layers.push(layer);state.geo.set(id,overlay);
  try{overlay.addTo(state.map);}catch(error){
   state.layers.splice(state.layers.indexOf(layer),1);state.geo.delete(id);
   throw error;
  }
  const b=preview.bounds;
  const bounds=Array.isArray(b)&&b.length===2&&b.every(x=>Array.isArray(x)&&x.length===2)?
   L.latLngBounds(b):null;
  document.getElementById("map-empty")?.setAttribute("hidden","");
  G()?.refresh?.();
  message("已显示 "+layer.previewCount+" 条有限预览；正在后台建立索引，预览不代表完整数据");
  window.GWProject?.noteEdit?.();
  const item={owner,layer,path,source,jobId:null,ready:false};
  try{
   const task=await api("/api/gis-v2/index",{method:"POST",data:{path,layer:source.name}});
   if(!task?.task?.id)throw Error("后台任务未返回编号");
   item.jobId=task.task.id;
   jobs.set(id,item);
   void monitor(item);
  }catch(error){
   layer.previewState="failed";updateTree(item);
   message("后台索引启动失败，地图只显示有限预览："+error.message,true);
  }
  return {layer,bounds:bounds?.isValid?.()?bounds:null,stream:false,
   native:false,preview:true,partial:true};
 }
 window.GWNativeProgressive=Object.freeze({open,get pendingJobs(){return jobs.size;}});
})();