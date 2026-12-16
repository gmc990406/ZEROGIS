/* GeoWorkspace multiple independent map documents.
 * Runtime Leaflet/MapLibre objects stay in memory. Project save uses captureSnapshot only. */
(()=>{
"use strict";
const state=()=>window.GeoWorkspace?.state;
const docs=[], map=()=>state()?.map;
let active=null,serial=0,initialized=false,restoringView=false,lastObservedView=null;
const $=id=>document.getElementById(id);
const KINDS=new Set(["point","line","polygon","raster","table"]);
const FORMATS=new Set(["geojson","json","shp","gdb","gpkg","sqlite","db","tab","csv","tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"]);
function viewOf(center,zoom){return {center:[Number(center[0]),Number(center[1])],zoom:Number(zoom)};}
function currentView(){const m=map();if(!m)return null;const c=m.getCenter();return viewOf([c.lat,c.lng],m.getZoom());}
function sameView(a,b){return Math.abs(a.center[0]-b.center[0])<1e-9&&Math.abs(a.center[1]-b.center[1])<1e-9&&Math.abs(a.zoom-b.zoom)<1e-9;}
function rememberView(doc,view=currentView()){
 if(!doc||!view||!Array.isArray(view.center)||view.center.length!==2||
    !view.center.every(Number.isFinite)||!Number.isFinite(view.zoom))return false;
 const history=Array.isArray(doc.viewHistory)?doc.viewHistory:(doc.viewHistory=[]);
 let index=Number.isInteger(doc.viewHistoryIndex)?doc.viewHistoryIndex:history.length-1;
 if(index<0||index>=history.length){history.splice(0,history.length,viewOf(doc.center,doc.zoom));index=0;}
 const next=viewOf(view.center,view.zoom),last=history[index];
 doc.center=next.center.slice();doc.zoom=next.zoom;
 if(last&&sameView(last,next))return false;
 history.splice(index+1);history.push(next);doc.viewHistoryIndex=history.length-1;
 return true;
}
function observeViewChange(){
 const view=currentView(),m=map();if(!view||!m)return;
 const rawSize=m.getSize?.(),size=rawSize?{x:Number(rawSize.x),y:Number(rawSize.y)}:null;
 const previous=lastObservedView;
 const resized=Boolean(previous?.size&&size&&(size.x!==previous.size.x||size.y!==previous.size.y));
 const zoomChanged=Boolean(previous&&Math.abs(view.zoom-previous.view.zoom)>1e-9);
 const centerChanged=Boolean(previous&&(Math.abs(view.center[0]-previous.view.center[0])>1e-9||Math.abs(view.center[1]-previous.view.center[1])>1e-9));
 lastObservedView={view,size};
 if(!restoringView&&active&&(zoomChanged||(centerChanged&&!resized)))rememberView(active,view);
}
function parseBookmarks(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>1000)throw Error("PROJECT_SCHEMA_INVALID");
 const seen=new Set();
 return value.map(item=>{
  if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).length!==4||
     Object.keys(item).some(key=>!['id','name','center','zoom'].includes(key))||
     typeof item.id!=="string"||!item.id.trim()||item.id.length>128||seen.has(item.id)||
     typeof item.name!=="string"||!item.name.trim()||item.name.trim().length>65||/[\u0000-\u001f]/.test(item.name)||
     !Array.isArray(item.center)||item.center.length!==2||!item.center.every(Number.isFinite)||
     item.center[0]<-90||item.center[0]>90||item.center[1]<-180||item.center[1]>180||
     !Number.isFinite(item.zoom)||item.zoom<0||item.zoom>24)throw Error("PROJECT_SCHEMA_INVALID");
  seen.add(item.id);
  return {id:item.id,name:item.name.trim(),center:[item.center[0],item.center[1]],zoom:item.zoom};
 });
}
function parseMarkers(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>5000)throw Error("PROJECT_SCHEMA_INVALID");
 const seen=new Set();
 return value.map(item=>{
  if(!item||typeof item!=="object"||Array.isArray(item)||
     Object.keys(item).length!==(6+(Object.hasOwn(item,"label_mode")?1:0)+(Object.hasOwn(item,"icon_id")?1:0))||
      Object.keys(item).some(key=>!['id','name','note','coordinates','color','visible','label_mode','icon_id'].includes(key))||
      (item.label_mode!==undefined&&!["auto","always","hidden"].includes(item.label_mode))||
      (item.icon_id!==undefined&&!["pin","check","alert","flag","flask","device","shield","pulse","user","car","camera","warning"].includes(item.icon_id))||
     typeof item.id!=="string"||!item.id.trim()||item.id.length>128||seen.has(item.id)||
     typeof item.name!=="string"||!item.name.trim()||item.name.trim().length>65||
     typeof item.note!=="string"||item.note.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(item.note)||
     !Array.isArray(item.coordinates)||item.coordinates.length!==2||!item.coordinates.every(Number.isFinite)||
     item.coordinates[0]<-90||item.coordinates[0]>90||item.coordinates[1]<-180||item.coordinates[1]>180||
     typeof item.color!=="string"||!/^#[0-9a-fA-F]{6}$/.test(item.color)||typeof item.visible!=="boolean")
   throw Error("PROJECT_SCHEMA_INVALID");
  seen.add(item.id);
  return {id:item.id,name:item.name.trim(),note:item.note,coordinates:[item.coordinates[0],item.coordinates[1]],color:item.color.toLowerCase(),visible:item.visible,label_mode:item.label_mode||"auto",icon_id:item.icon_id||"pin"};
 });
}
function graphicStyle(value={}){
 const style={radius:Number(value.radius??6),weight:Number(value.weight??1.4),opacity:Number(value.opacity??1)};
 if(Object.keys(value).some(key=>!["radius","weight","opacity"].includes(key))||
    !Number.isFinite(style.radius)||style.radius<=0||style.radius>200||
    !Number.isFinite(style.weight)||style.weight<=0||style.weight>400||
    !Number.isFinite(style.opacity)||style.opacity<0||style.opacity>1)throw Error("PROJECT_SCHEMA_INVALID");
 return style;
}
function normalizeGraphics(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>100)throw Error("PROJECT_SCHEMA_INVALID");
 const seen=new Set();
 return value.map((item,index)=>{
  if(!item||typeof item!=="object"||Array.isArray(item)||typeof item.id!=="string"||!item.id.trim()||seen.has(item.id)||
     typeof item.name!=="string"||!item.name.trim()||item.name.length>65||!['point','line','polygon'].includes(item.kind)||
     !/^#[0-9a-fA-F]{6}$/.test(String(item.color||""))||typeof item.visible!=="boolean"||
     !Array.isArray(item.features)||item.features.length>20000)throw Error("PROJECT_SCHEMA_INVALID");
  seen.add(item.id);
  return {id:item.id,name:item.name.trim(),order:index,kind:item.kind,color:item.color.toLowerCase(),visible:item.visible,
   group_path:parseGroupPath(item.group_path||[]),features:item.features,...(item.style?{style:graphicStyle(item.style)}:{})};
 });
}
function markerColor(value){return /^#[0-9a-fA-F]{6}$/.test(String(value||""))?String(value).toLowerCase():"#197cae";}
function refreshMarkerLayers(doc){
 if(!doc||doc!==active||!map())return false;
 const old=doc.markerLayers||[];
 for(const layer of old)try{layer.remove?.();}catch(_){}
 const oldSet=new Set(old);doc.mapLayers=(doc.mapLayers||[]).filter(layer=>!oldSet.has(layer));
 const groups=new Map();
 for(const marker of doc.markers||[]){if(!marker.visible)continue;const color=markerColor(marker.color);if(!groups.has(color))groups.set(color,[]);
  groups.get(color).push({type:"Feature",id:marker.id,properties:{markerId:marker.id,name:marker.name,note:marker.note},geometry:{type:"Point",coordinates:[marker.coordinates[1],marker.coordinates[0]]}});
 }
 doc.markerLayers=[];
 for(const [color,features] of groups){
  const layer=L.geoJSON({type:"FeatureCollection",features},{color,fillColor:color,radius:7,weight:1.5,fillOpacity:.9}).addTo(map());
  doc.markerLayers.push(layer);doc.mapLayers.push(layer);
 }  window.GWMapAnnotations?.onMarkerChanged?.();
  return true;
 }
 function parseGroups(value=[]){
 if(!Array.isArray(value)||value.length>2000)throw Error("PROJECT_SCHEMA_INVALID");
 const seen=new Set(),out=[];
 for(const item of value){
  const path=parseGroupPath(item);if(!path.length)throw Error("PROJECT_SCHEMA_INVALID");
  for(let i=1;i<=path.length;i++){const p=path.slice(0,i),key=JSON.stringify(p);if(!seen.has(key)){if(out.length>=2000)throw Error("PROJECT_SCHEMA_INVALID");seen.add(key);out.push(p);}}
 }
 return out;
}
function groupsFor(documentId=active?.id){
 const doc=docs.find(d=>d.id===documentId);if(!doc)return [];
 const layers=doc===active?state()?.layers||[]:doc.layers;
 return parseGroups([...new Map([...(doc.groups||[]),...layers.map(l=>parseGroupPath(l.groupPath||[])).filter(p=>p.length)].map(path=>[JSON.stringify(path),path])).values()]);
}
function setGroups(value,documentId=active?.id){
 const doc=docs.find(d=>d.id===documentId);if(!doc)return false;
 doc.groups=parseGroups(value);return true;
}
function removeGroup(documentId,path){
 const doc=docs.find(d=>d.id===documentId);if(!doc)return false;
 const root=parseGroupPath(path),inside=p=>p.length>=root.length&&root.every((v,i)=>p[i]===v);
 if(!root.length)return false;
 doc.groups=groupsFor(documentId).filter(p=>!inside(p));return true;
}
function addGroup(name,parent=[]){
 const root=parseGroupPath(parent),part=parseGroupPath([name]),path=[...root,...part];
 if(!part.length||path.length>16)return false;
 const groups=groupsFor();if(groups.some(p=>JSON.stringify(p)===JSON.stringify(path)))return false;
 setGroups([...groups,path]);window.GeoWorkspace?.refresh?.();window.GWProject?.noteEdit?.();return true;
}

function blank(name){
 return {id:"map-"+(++serial),name,groups:[],layers:[],geo:new Map(),layer:null,feature:null,
  drafts:[],undone:[],quality:null,selected:[],measureLine:null,
  center:[32.05372,118.7735],zoom:15,mapLayers:[],markerLayers:[],markers:[],bookmarks:[],graphics:[],
   viewHistory:[viewOf([32.05372,118.7735],15)],viewHistoryIndex:0};
}
function currentLayers(){
 const arr=[];map()?.eachLayer(layer=>{if(!(layer instanceof L.Popup)&&!window.GWMapAnnotations?.isRuntimeLayer?.(layer)&&!layer?._gwEditorOverlay)arr.push(layer);});
 return arr;
}
function capture(){
 if(!active||!map())return;
 const s=state(),v=map().getCenter();
 // Capture independent collections before switching map documents.
  Object.assign(active,{layers:[...s.layers],geo:new Map(s.geo),layer:s.layer,feature:s.feature,
  drafts:s.drafts,undone:s.undone,quality:s.quality,measureLine:s.measureLine,
  selected:window.GWSystem?.selected?.slice()||[],
  center:[v.lat,v.lng],zoom:map().getZoom(),mapLayers:currentLayers()});
}
function renderTabs(){
 const bar=document.querySelector(".document-tabs"),end=bar?.querySelector(".doc-spacer");
 if(!bar||!end)return;
 // Remove the original static map tab; dynamic document tabs are authoritative.
 bar.querySelectorAll(".doc-tab:not(.gw-document-tab):not(.gw-layout-tab)").forEach(x=>x.remove());
 bar.querySelectorAll(".gw-document-tab,.gw-layout-tab,.gw-document-add").forEach(x=>x.remove());
 const layoutActive=Boolean(window.GWLayouts?.isActive?.());
 const activeLayoutId=window.GWLayouts?.getActiveLayoutId?.()||null;
 const fragment=document.createDocumentFragment();
 for(const d of docs){
  const b=document.createElement("button");
  const isCur=!layoutActive&&active===d;
  b.type="button";b.className="doc-tab gw-document-tab"+(isCur?" active":"");
  b.dataset.gwDoc=d.id;b.setAttribute("aria-selected",String(isCur));
  const mark=document.createElement("span");mark.className="gw-doc-icon";mark.textContent="▧";
  const name=document.createElement("span");name.className="gw-doc-label";name.textContent=d.name;name.title=d.name;
  const x=document.createElement("span");x.className="gw-doc-close";x.dataset.gwClose=d.id;
  x.setAttribute("aria-label","关闭地图文档："+d.name);x.textContent="×";x.title="关闭地图";
  b.append(mark,name,x);fragment.append(b);
 }
 for(const l of (window.GWLayouts?.getLayouts?.()||[])){
  const b=document.createElement("button");
  const isCur=layoutActive&&activeLayoutId===l.id;
  b.type="button";b.className="doc-tab gw-layout-tab"+(isCur?" active":"");
  b.dataset.gwLayout=l.id;b.setAttribute("aria-selected",String(isCur));
  const mark=document.createElement("span");mark.className="gw-doc-icon";mark.textContent="▤";
  const name=document.createElement("span");name.className="gw-doc-label";name.textContent=l.name;name.title=l.name;
  const x=document.createElement("span");x.className="gw-doc-close";x.dataset.gwLayoutClose=l.id;
  x.setAttribute("aria-label","关闭布局："+l.name);x.textContent="×";x.title="关闭布局";
  b.append(mark,name,x);fragment.append(b);
 }
 const plus=document.createElement("button");plus.className="gw-document-add";plus.type="button";
 plus.dataset.command="newmap";plus.title="新建地图文档";plus.setAttribute("aria-label","新建地图文档");plus.textContent="+";
 fragment.append(plus);bar.insertBefore(fragment,end);
 window.GWInteraction?.refresh();
}
function apply(d){
 const s=state(),m=map();if(!s||!m)return;
 window.GWLayouts?.deactivate?.();
 window.GWProject?.pushQuiet?.();
  try{
   window.GWEditor?.beforeDocumentSwitch?.();
   window.GWInteraction?.setTool("navpan",{silent:true});
  window.GWViewport?.cancel?.();   m.closePopup();
   window.GWMapAnnotations?.beforeDocumentSwitch?.();
   for(const layer of currentLayers())m.removeLayer(layer);
  Object.assign(s,{layers:d.layers,geo:d.geo,layer:d.layer,feature:d.feature,
   drafts:d.drafts,undone:d.undone,quality:d.quality,measureLine:d.measureLine});
  active=d;
  window.GeoWorkspaceTasks?.onDocumentChanged?.();
  (d.mapLayers||[]).forEach(layer=>m.addLayer(layer));
  restoringView=true;
   try{m.setView(d.center,d.zoom,{animate:false});}finally{restoringView=false;}
  window.GeoWorkspace?.syncScaleVisibility?.();
  window.GWRowSelection?.adoptDocument?.();
  window.GWSystem?.setSelection?.(d.selected||[],{combine:"create"});
  window.GeoWorkspace?.refresh?.();
  if($("map-empty"))$("map-empty").hidden=s.layers.length>0;
  const caption=document.querySelector(".workspace-caption");
  if(caption){
   // Keep the existing titlebar controls; update only the visible caption.
   const text=[...caption.childNodes].find(n=>n.nodeType===Node.TEXT_NODE);
   if(text)text.textContent=" "+d.name+" ";
  }
  document.title="ZEROGIS · "+d.name;
  renderTabs();
  requestAnimationFrame(()=>m.invalidateSize({pan:false}));
   window.GWViewport?.onDocumentChanged?.();
   window.GWMapAnnotations?.afterDocumentSwitch?.();
   window.GWEditor?.onDocumentChanged?.();
   window.GWEditorAttributes?.onDocumentChanged?.();
   window.GWRightDock?.onDocumentChanged?.();
 }finally{
  window.GWProject?.popQuiet?.();
 }
}
function create(name="未命名地图"){
  if(window.GWEditor?.guardSwitch?.(()=>create(name))===false)return false;
 if(!initialized)return false;
 if(docs.length>=16){window.GeoWorkspace?.toast?.("最多同时打开16张地图",true);return false;}
 capture();
 const d=blank(name.trim()||"未命名地图");
 const prev=active;
 if(prev){d.center=[35,105];d.zoom=4;}
  d.viewHistory=[viewOf(d.center,d.zoom)];d.viewHistoryIndex=0;
 docs.push(d);apply(d);
 window.GeoWorkspace?.log?.("新建地图文档："+d.name);
 window.GWProject?.noteEdit?.();
 return d.id;
}
function select(id){
  if(window.GWEditor?.guardSwitch?.(()=>select(id))===false)return false;
 const doc=docs.find(d=>d.id===id);if(!doc)return false;
 if(doc===active){
  if(window.GWLayouts?.isActive?.()){window.GWLayouts.deactivate();renderTabs();return true;}
  return false;
 }
 capture();apply(doc);return true;
}
function close(id){
  if(window.GWEditor?.guardDocument?.(id,()=>close(id))===false)return false;
 const position=docs.findIndex(d=>d.id===id);if(position<0)return;
 window.GWRightDock?.onDocumentClosed?.(id);
 window.GWEditorAttributes?.onDocumentClosed?.(id);
 const d=docs[position],wasActive=d===active;
 if(wasActive)capture();
 const removedLayers=(d.layers||[]).slice();
 docs.splice(position,1);
 if(!docs.length){
  const fresh=blank("未命名地图");
  docs.push(fresh);apply(fresh);
 }else if(wasActive)apply(docs[Math.min(position,docs.length-1)]);
 else renderTabs();
 releaseUnusedSources(removedLayers);
 window.GWProject?.noteEdit?.();
}
function removeLayers(documentId,layerIds){
  if(window.GWEditor?.guardRemove?.(documentId,layerIds,()=>removeLayers(documentId,layerIds))===false)return false;
 const target=docs.find(doc=>doc.id===documentId),ids=new Set((layerIds||[]).map(String));
 if(!target||!ids.size)return false;
 if(target===active)capture();
 const removed=target.layers.filter(layer=>ids.has(String(layer.id)));
 if(removed.length!==ids.size)return false;
 for(const layer of removed){
  const renderer=target.geo.get(layer.id);
  try{renderer?.remove?.();}catch(_){}
  target.geo.delete(layer.id);
  target.mapLayers=(target.mapLayers||[]).filter(item=>item!==renderer);
 }
 target.layers=target.layers.filter(layer=>!ids.has(String(layer.id)));
 if(ids.has(String(target.layer?.id))){target.layer=target.layers[0]||null;target.feature=null;}
  target.selected=(target.selected||[]).filter(item=>!ids.has(String(item.layer?.id)));
 if(target===active){
  const s=state();if(s){s.layers=target.layers;s.geo=target.geo;
   if(ids.has(String(s.layer?.id))){s.layer=target.layers[0]||null;s.feature=null;}
    window.GWSystem?.setSelection?.(target.selected,{combine:"create",preserveContext:true,skipRefresh:true});
  }
  window.GeoWorkspace?.refresh?.();
 }
 releaseUnusedSources(removed);
 window.GWProject?.noteEdit?.();
 return true;
}
function rename(id,name){
 const doc=docs.find(d=>d.id===id);
 if(!doc)return false;
 if(typeof name!=="string"||!name.trim()||name.trim().length>65)return false;
 const normalized=name.trim();
 if(docs.some(d=>d!==doc&&d.name===normalized))return false;
 if(doc.name===normalized)return true;
 doc.name=normalized;
 if(doc===active){
  const caption=document.querySelector(".workspace-caption");
  const text=[...caption?.childNodes||[]].find(n=>n.nodeType===Node.TEXT_NODE);
  if(text)text.textContent=" "+doc.name+" ";
  document.title="ZEROGIS · "+doc.name;
 }
 renderTabs();window.GWProject?.noteEdit?.();
 return true;
}
function moveDocument(id,index){
 if(!Number.isInteger(index)||index<0||index>=docs.length)return false;
 const before=docs.findIndex(doc=>doc.id===id);
 if(before<0)return false;
 if(before===index)return true;
 capture();
 const [doc]=docs.splice(before,1);
 docs.splice(index,0,doc);
 renderTabs();window.GWProject?.noteEdit?.();
 return true;
}
function navigateHistory(delta){
 const doc=active,m=map();if(!doc||!m)return false;
 if(!Array.isArray(doc.viewHistory)||!doc.viewHistory.length){doc.viewHistory=[viewOf(doc.center,doc.zoom)];doc.viewHistoryIndex=0;}
 const index=(Number.isInteger(doc.viewHistoryIndex)?doc.viewHistoryIndex:doc.viewHistory.length-1)+delta;
 if(index<0||index>=doc.viewHistory.length)return false;
 const view=doc.viewHistory[index];doc.viewHistoryIndex=index;doc.center=view.center.slice();doc.zoom=view.zoom;
 restoringView=true;
 try{m.setView(view.center,view.zoom,{animate:false});}finally{restoringView=false;}
 return true;
}
function previousView(){return navigateHistory(-1);}
function nextView(){return navigateHistory(1);}
function addBookmark(name){
 const doc=active,view=currentView(),label=String(name??"").trim();
 if(!doc||!view||!label||label.length>65||/[\u0000-\u001f]/.test(label))return false;
 if(!Array.isArray(doc.bookmarks))doc.bookmarks=[];
 const id=globalThis.crypto?.randomUUID?.()||("bookmark-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,10));
 doc.bookmarks.push({id,name:label,center:view.center.slice(),zoom:view.zoom});
 window.GWProject?.noteEdit?.();return id;
}
function addMarker({lat,lng,name,note="",color="#197cae",visible=true}={}){
 if(!active||!Number.isFinite(Number(lat))||!Number.isFinite(Number(lng))||Math.abs(Number(lat))>90||Math.abs(Number(lng))>180)return null;
 const id="marker-"+(globalThis.crypto?.randomUUID?.()||Date.now()+"-"+Math.floor(Math.random()*100000));
 const marker={id,name:String(name||"标记 "+((active.markers||[]).length+1)).trim().slice(0,65),note:String(note||"").slice(0,500),
  coordinates:[Number(lat),Number(lng)],color:markerColor(color),visible:Boolean(visible),label_mode:"auto",icon_id:"pin"};
 let next;try{next=parseMarkers([...(active.markers||[]),marker]);}catch(_){return null;}
 active.markers=next;refreshMarkerLayers(active);window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();return id;
}
function updateMarker(id,patch={}){
 if(!active)return false;
 const marker=active.markers?.find(item=>item.id===id);if(!marker)return false;
 const next={...marker};
 if(Object.hasOwn(patch,"name"))next.name=String(patch.name||"").trim().slice(0,65);
 if(Object.hasOwn(patch,"note"))next.note=String(patch.note||"").slice(0,500);
 if(Object.hasOwn(patch,"color"))next.color=markerColor(patch.color);
 if(Object.hasOwn(patch,"visible"))next.visible=Boolean(patch.visible);
  if(Object.hasOwn(patch,"label_mode"))next.label_mode=patch.label_mode;
  if(Object.hasOwn(patch,"icon_id"))next.icon_id=patch.icon_id;
 if(Object.hasOwn(patch,"lat")||Object.hasOwn(patch,"lng"))next.coordinates=[Number(patch.lat??marker.coordinates[0]),Number(patch.lng??marker.coordinates[1])];
 try{active.markers=parseMarkers(active.markers.map(item=>item.id===id?next:item));}catch(_){return false;}
  refreshMarkerLayers(active);window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();return true;
}
function deleteMarker(id){
 if(!active)return false;const before=active.markers?.length||0;
 active.markers=(active.markers||[]).filter(item=>item.id!==id);
 if(active.markers.length===before)return false;
  refreshMarkerLayers(active);window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();return true;
}
function deleteMarkers(ids){
  if(!active||!Array.isArray(ids)||!ids.length)return 0;
  const before=active.markers?.length||0,remove=new Set(ids);
  active.markers=(active.markers||[]).filter(item=>!remove.has(item.id));
  const count=before-active.markers.length;
  if(count){refreshMarkerLayers(active);window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();}
  return count;
 }
 function goMarker(id){
 const marker=active?.markers?.find(item=>item.id===id);if(!marker||!map())return false;
 map().setView(marker.coordinates,map().getZoom(),{animate:false});return true;
}
function restoreGraphicLayer(doc,spec){
 const layer={id:spec.id,name:spec.name,kind:spec.kind,color:spec.color,visible:spec.visible,
  features:spec.features,localGraphic:true,groupPath:parseGroupPath(spec.group_path),scaleRange:spec.scale_range,
  readOnly:false,crs:"EPSG:4326",...graphicStyle(spec.style)};
 doc.layers.push(layer);
 window.GeoWorkspace?.attach?.(layer);
}
function addLocalGraphicLayer(spec={}){
 const kind=String(spec.kind||"");
 const name=String(spec.name||"").trim();
 const features=spec.features;
 if(!active||!map()||!name||name.length>65||/[\u0000-\u001f]/.test(name)||
    !["point","line","polygon"].includes(kind)||!Array.isArray(features)||features.length>20000)
  return null;
 const color=markerColor(spec.color);
 const allowed=kind==="point"?new Set(["Point","MultiPoint"]):kind==="line"?new Set(["LineString","MultiLineString"]):new Set(["Polygon","MultiPolygon"]);
 for(const feature of features){
  if(!feature||feature.type!=="Feature"||!feature.geometry||
     !allowed.has(feature.geometry.type))return null;
 }
 const graphicId=globalThis.crypto?.randomUUID?.()||("local-"+Date.now()+"-"+Math.floor(Math.random()*1e9));
 const layer={id:"graphic-"+graphicId,name,kind,color,visible:true,features,
  localGraphic:true,groupPath:parseGroupPath(spec.groupPath||[]),readOnly:false,crs:"EPSG:4326",...graphicStyle(spec.style)};
 const live=state()?.layers;
 if(!Array.isArray(live))return null;
 live.push(layer);active.layers=live;
 window.GeoWorkspace?.attach?.(layer);
 if(state()?.layers){window.GeoWorkspace?.activate?.(layer);window.GeoWorkspace?.refresh?.();}
 window.GWProject?.noteEdit?.();
 return layer;
 }
function renameBookmark(id,name){
 const doc=active,label=String(name??"").trim(),item=doc?.bookmarks?.find(value=>value.id===id);
 if(!item||!label||label.length>65||/[\u0000-\u001f]/.test(label))return false;
 item.name=label;window.GWProject?.noteEdit?.();return true;
}
function deleteBookmark(id){
 if(!active?.bookmarks)return false;
 const index=active.bookmarks.findIndex(item=>item.id===id);if(index<0)return false;
 active.bookmarks.splice(index,1);window.GWProject?.noteEdit?.();return true;
}
function goBookmark(id){
 const view=active?.bookmarks?.find(item=>item.id===id),m=map();if(!view||!m)return false;
 m.setView(view.center,view.zoom,{animate:false});return true;
}
function bookmarkList(){return (active?.bookmarks||[]).map(item=>({...item,center:item.center.slice()}));}
function formatOf(path){
 const value=String(path||"").replace(/\\/g,"/").toLowerCase();
 if(value.endsWith(".geojson"))return "geojson";
 if(value.endsWith(".json"))return "json";
 if(value.endsWith(".shp"))return "shp";
 if(value.endsWith(".gdb")||value.includes(".gdb/"))return "gdb";
 if(value.endsWith(".gpkg"))return "gpkg";
 for(const ext of ["sqlite","db","tab","csv","tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"])if(value.endsWith("."+ext))return ext;
 return "";
}
function sourceCrsOf(layer){
 // For a Native GIS source, display EPSG:4326 is not proof of source CRS.
 if(layer?.sourceCrsUnknown===true)return null;
 const raw=layer?.sourceCrs??layer?.source_crs;
 if(raw!=null){
  const code=Number(raw.code),authority=String(raw.authority||"").toUpperCase();
  const name=String(raw.wkt_name||raw.wktName||"").trim();
  if(authority==="EPSG"&&Number.isSafeInteger(code)&&code>0&&name)
   return {authority:"EPSG",code,wkt_name:name};
  return null; // Do not guess WGS84 for invalid original metadata.
 }
 // Preserve behavior of legacy WGS84 data without native source metadata.
 if(String(layer?.crs||"").toUpperCase()==="EPSG:4326")
  return {authority:"EPSG",code:4326,wkt_name:"WGS 84"};
 return null;
}
function colorOf(value){
 const color=String(value||"").trim();
 return /^#[0-9a-fA-F]{6}$/.test(color)?color.toLowerCase():"#087ac5";
}
function parseGroupPath(value){
 const parts=Array.isArray(value)?value:String(value||"").split("/");
 return parts.map(part=>String(part||"").trim()).filter(Boolean).slice(0,16).map(part=>{
  if(part.length>65||/[\\\u0000-\u001f]/.test(part))throw Error("PROJECT_SCHEMA_INVALID");
  return part;
 });
}
function serializableLayer(layer,order){
 // Allowlist only. Features, selections and renderer objects never leave memory.
 if(!layer||typeof layer!=="object")return {drop:"invalid"};
 const path=layer.sourceDescriptor||layer.sourcePath||layer.source?.path||"";
 if(!path)return {drop:"memory"};
 const format=FORMATS.has(layer.source?.format)?layer.source.format:formatOf(path);
 if(!FORMATS.has(format))return {drop:"format"};
 const kind=layer.kind==="linestring"?"line":layer.kind;
 if(!KINDS.has(kind))return {drop:"kind"};
 const sourceCrs=sourceCrsOf(layer);
  // Unknown spatial CRS is recorded as null, not silently dropped or guessed.
 const layerName=layer.sourceDescriptor?"":String(layer.sourceLayer??layer.source?.layer??"");
 if(/[\\/\u0000-\u001f]/.test(layerName))return {drop:"layer-name"};
 const groupPath=parseGroupPath(layer.groupPath||[]);
  const opacity=Number(layer.opacity??layer.style?.opacity??1);
 const radius=Number(layer.radius??layer.style?.radius??6);
 const weight=Number(layer.weight??layer.style?.weight??(kind==="line"?3:1.4));
 return {layer:{
  id:String(layer.id),
  name:String(layer.name||"图层").slice(0,200),
  kind,visible:Boolean(layer.visible),order,
  source:{scheme:"file",path:String(path),layer:layerName,format,read_only:true},
  ...(layer.graphicsStorage===true?{graphics_storage:true}:{}),
  ...(kind!=="table"&&layer.scaleRange?{scale_range:{...layer.scaleRange}}:{}),
   ...(layer.fieldPresentation&&(layer.fieldPresentation.order.length||layer.fieldPresentation.fields.length)?
      {field_presentation:layer.fieldPresentation}:{}),
   ...(groupPath.length?{group_path:groupPath}:{}),
  style:{
   color:colorOf(layer.color||layer.style?.color),
   opacity:Number.isFinite(opacity)?Math.min(1,Math.max(0,opacity)):1,
   radius:Number.isFinite(radius)&&radius>0?radius:6,
   weight:Number.isFinite(weight)&&weight>0?weight:(kind==="line"?3:1.4),
    ...(kind==="raster"&&["imagery","dem"].includes(layer.rasterMode||layer.style?.raster_mode)?{raster_mode:layer.rasterMode||layer.style.raster_mode}:{}),
    ...(window.GWSymbology?.serialize?.(layer)?{categorized:window.GWSymbology.serialize(layer)}:{}),
    ...(window.GWStyle07Core?.normalizedForSave?.(layer)?{advanced:window.GWStyle07Core.normalizedForSave(layer)}:{}),
     ...(layer.labeling?{labeling:window.GWLabels07?.normalize?.(layer.labeling)}:{}),
     ...(layer.decoration?{decoration:window.GWDecor07?.normalize?.(layer.decoration,kind)}:{})
   },
   source_crs:kind==="table"?null:sourceCrs
 }};
}
function serializableGraphicLayer(layer,order){
 if(!layer||layer.localGraphic!==true||!Array.isArray(layer.features))return {drop:"invalid-graphic"};
 if(layer.features.length>20000)return {drop:"graphic-feature-limit"};
 const kind=["point","line","polygon"].includes(layer.kind)?layer.kind:"polygon";
 return {graphic:{id:String(layer.id),name:String(layer.name||"图形图层").slice(0,65),order,kind,
  color:colorOf(layer.color),visible:Boolean(layer.visible),group_path:parseGroupPath(layer.groupPath),features:layer.features,
  ...(layer.scaleRange?{scale_range:{...layer.scaleRange}}:{}),style:graphicStyle({radius:layer.radius,weight:layer.weight,opacity:layer.opacity})}};
}
function layerDefinition(layer){
 if(layer.kind==="table"||layer.localGraphic||layer.missing||layer.sourceDescriptor)return null;
 const spec=serializableLayer(layer,0).layer;
 if(!spec)return null;
 delete spec.group_path;
 return spec;
}
function liveLayers(doc){
 if(doc===active&&state()?.layers)return state().layers;
 return doc.layers||[];
}
function captureSnapshot(){
 if(active&&map())capture();
 const warnings=[];
 const documents=docs.map((doc,order)=>{
  if(Array.isArray(doc.drafts)&&doc.drafts.length)
   warnings.push({code:"PROJECT_DRAFTS_NOT_PERSISTED",document_id:doc.id});
  const layers=[],graphics=[];
  for(const layer of liveLayers(doc)){
   if(layer?.ephemeralOwner)continue;
   const item=layer?.localGraphic?serializableGraphicLayer(layer,graphics.length):serializableLayer(layer,layers.length);
   if(item.graphic)graphics.push(item.graphic);
   else if(item.layer)layers.push(item.layer);
    else warnings.push({code:"PROJECT_LAYER_NOT_PERSISTED",reason:item.drop||"unknown",
      document_id:doc.id,layer_id:String(layer?.id||""),name:String(layer?.name||"")});
  }
  const center=Array.isArray(doc.center)&&doc.center.length===2?doc.center:[32.05372,118.7735];
  const zoom=Number.isFinite(Number(doc.zoom))?Number(doc.zoom):15;
  return {id:doc.id,name:doc.name,order,groups:groupsFor(doc.id),view:{center:[Number(center[0]),Number(center[1])],zoom},layers,
    bookmarks:parseBookmarks(doc.bookmarks||[]),markers:parseMarkers(doc.markers||[]),
    graphics};
 });
 return {active_document_id:active?.id||documents[0]?.id||null,documents,warnings};
}
function readSnapshot(snapshot){
 const source=snapshot&&Array.isArray(snapshot.documents)?snapshot:(snapshot?.project||null);
 if(!source||!Array.isArray(source.documents))throw Error("PROJECT_SCHEMA_INVALID");
 const documents=source.documents.slice().sort((a,b)=>(Number(a?.order)||0)-(Number(b?.order)||0));
 if(documents.length<1||documents.length>16)throw Error("PROJECT_SCHEMA_INVALID");
 const ids=new Set();
 for(const doc of documents){
  if(!doc||typeof doc.id!=="string"||!doc.id||ids.has(doc.id))throw Error("PROJECT_SCHEMA_INVALID");
  ids.add(doc.id);
  const center=doc.view?.center,zoom=Number(doc.view?.zoom);
  if(!Array.isArray(center)||center.length!==2)throw Error("PROJECT_SCHEMA_INVALID");
  const lat=Number(center[0]),lng=Number(center[1]);
  if(!Number.isFinite(lat)||!Number.isFinite(lng)||lat<-90||lat>90||lng<-180||lng>180)throw Error("PROJECT_SCHEMA_INVALID");
  if(!Number.isFinite(zoom)||zoom<0||zoom>24)throw Error("PROJECT_SCHEMA_INVALID");
  if(!Array.isArray(doc.layers))throw Error("PROJECT_SCHEMA_INVALID");
   parseBookmarks(doc.bookmarks);parseMarkers(doc.markers);parseGroups(doc.groups||[]);
   normalizeGraphics(doc.graphics);
 }
 const activeId=source.active_document_id;
 if(typeof activeId!=="string"||!ids.has(activeId))throw Error("PROJECT_SCHEMA_INVALID");
 return {documents,activeId};
}
function shellFrom(item){
 const match=/^map-(\d+)$/.exec(item.id);
 if(match)serial=Math.max(serial,Number(match[1]));
 return {id:String(item.id),name:String(item.name||"地图视图"),groups:parseGroups(item.groups||[]),layers:[],geo:new Map(),layer:null,feature:null,
  drafts:[],undone:[],quality:null,selected:[],measureLine:null,
  center:[Number(item.view.center[0]),Number(item.view.center[1])],zoom:Number(item.view.zoom),mapLayers:[],
   viewHistory:[viewOf(item.view.center,item.view.zoom)],viewHistoryIndex:0,
   markerLayers:[],markers:parseMarkers(item.markers),bookmarks:parseBookmarks(item.bookmarks),
   graphics:normalizeGraphics(item.graphics)};
}
function adopt(doc){
 active=doc;
 const s=state();if(!s)return;
 s.layers=doc.layers;s.geo=doc.geo;s.layer=null;s.feature=null;
 s.drafts=doc.drafts;s.undone=doc.undone;s.quality=doc.quality;s.measureLine=null;
}
function detachMap(doc){
 const m=map();if(!m){doc.mapLayers=[];return;}
 doc.mapLayers=currentLayers();
 for(const layer of doc.mapLayers)m.removeLayer(layer);
}
function syncVisibility(doc,layer){
 if(state()?.geo===doc.geo&&window.GeoWorkspace?.syncLayerVisibility){
  window.GeoWorkspace.syncLayerVisibility(layer);return;
 }
 const graphic=doc.geo.get(layer.id),m=map();
 if(!graphic||!m)return;
 try{
  if(layer.visible){if(typeof m.hasLayer!=="function"||!m.hasLayer(graphic))graphic.addTo?.(m);}
  else if(typeof m.hasLayer!=="function"||m.hasLayer(graphic))m.removeLayer(graphic);
 }catch(_){/* A missing renderer must not block the rest of the restore. */}
}
function rememberStyle(doc,layer,spec){
 const previous=layer.id;
 layer.id=spec.id;
 if(previous&&previous!==spec.id&&doc.geo.has(previous)){
  doc.geo.set(spec.id,doc.geo.get(previous));doc.geo.delete(previous);
 }
 layer.name=spec.name;layer.kind=spec.kind;layer.visible=Boolean(spec.visible);
 if(spec.graphics_storage===true)layer.graphicsStorage=true;
 layer.scaleRange=spec.scale_range;
 layer.fieldPresentation=spec.field_presentation;
 layer.color=spec.style?.color||"#087ac5";layer.opacity=spec.style?.opacity??1;
 layer.radius=spec.style?.radius??6;layer.weight=spec.style?.weight??(spec.kind==="line"?3:1.4);
  layer.categorized=spec.style?.categorized?window.GWSymbology?.normalizeCategorized?.(spec.style.categorized):null;
  layer.advanced=spec.style?.advanced?window.GWStyle07Core?.normalizeAdvanced?.(spec.style.advanced,layer.kind):null;
   layer.labeling=spec.style?.labeling?window.GWLabels07?.normalize?.(spec.style.labeling):null;
   layer.decoration=spec.style?.decoration?window.GWDecor07?.normalize?.(spec.style.decoration,layer.kind):null;
   layer.groupPath=parseGroupPath(spec.group_path||[]);
    layer.rasterMode=spec.style?.raster_mode||layer.rasterMode||null;
   if(!layer.sourceDescriptor){layer.sourcePath=spec.source.path;layer.sourceLayer=spec.source.layer||"";}
 layer.crs="EPSG:4326";layer.sourceCrs=spec.source_crs;layer.readOnly=true;layer.missing=false;
 syncVisibility(doc,layer);
   window.GWSymbology?.apply?.(layer,doc.geo.get(layer.id));
   window.GWDecor07?.apply?.(layer,doc.geo.get(layer.id));
 }
function missingLayer(spec,resolvedPath=null){
 return {id:spec.id,name:spec.name||"缺失图层",kind:spec.kind||"polygon",visible:Boolean(spec.visible),fieldPresentation:spec.field_presentation,
  scaleRange:spec.scale_range,graphicsStorage:spec.graphics_storage===true,
  color:spec.style?.color||"#087ac5",opacity:spec.style?.opacity??1,radius:spec.style?.radius??6,
   weight:spec.style?.weight??1.4,rasterMode:spec.style?.raster_mode||null,categorized:spec.style?.categorized||null,
    advanced:spec.style?.advanced||null,labeling:spec.style?.labeling||null,
     decoration:spec.style?.decoration||null,groupPath:parseGroupPath(spec.group_path||[]),
     sourcePath:resolvedPath||spec.source?.path||"",sourceLayer:spec.source?.layer||"",
  crs:"EPSG:4326",sourceCrs:spec.source_crs||null,readOnly:true,missing:true,features:[],stream:false};
}
function resolveSource(path,projectPath,warnings,spec,doc){
 const text=String(path||"");
 if(text.startsWith("\\\\")||text.startsWith("//")){
  warnings.push({code:"PROJECT_PATH_UNSAFE",document_id:doc.id,layer_id:spec.id,path:text});
  return null;
 }
 if(/^(?:[a-zA-Z]:[\\/])/.test(text))return text;
 if(text.split(/[\\/]/).includes("..")){
  warnings.push({code:"PROJECT_RELATIVE_PACKAGE_INVALID",document_id:doc.id,layer_id:spec.id,path:text});
  return null;
 }
 if(!projectPath)return text;
 const parent=String(projectPath).replace(/[\\/][^\\/]*$/,"");
 const sep=String(projectPath).includes("\\")?"\\":"/";
 return parent+sep+text.replace(/[\\/]/g,sep);
}
async function loadOne(doc,spec,options,warnings){
 const source=spec?.source;
 if(!source||source.scheme!=="file"||source.read_only!==true||!source.path){
  warnings.push({code:"PROJECT_SCHEMA_INVALID",document_id:doc.id,layer_id:String(spec?.id||"")});
  return;
 }
 const resolved=resolveSource(source.path,options.projectPath,warnings,spec,doc);
 if(!resolved){if(options.strict)throw Error("图层文件的源路径无效");doc.layers.push(missingLayer(spec));return;}
 const load=options.loadFile||defaultLoad;
 const before=doc.layers.length;
 let loaded=null,error=null;
 const request={deferViewUpdate:true,documentId:doc.id,rasterMode:spec.kind==="raster"?spec.style?.raster_mode||null:null};
 if(spec.graphics_storage===true)request.graphics={name:spec.name};
 if(options.wait)request.wait=options.wait;
 try{loaded=await load(resolved,source.layer||null,request);}
 catch(ex){error=ex;}
 if(error||(doc.layers.length===before&&(!loaded||typeof loaded!=="object"))){
  if(options.strict)throw error||Error("图层文件引用的数据源无法打开");
  doc.layers.push(missingLayer(spec,resolved));
  warnings.push({code:"PROJECT_SOURCE_MISSING",document_id:doc.id,layer_id:spec.id,path:resolved,
   message:String(error?.message||"源不可用")});
  window.GeoWorkspace?.toast?.("图层源缺失，其余图层继续恢复："+(spec.name||spec.id),true);
  return;
 }
 const layer=doc.layers.length>before?doc.layers[doc.layers.length-1]:(loaded.layer||loaded);
 if(options.strict&&layer.kind!==spec.kind){
  removeLayers(doc.id,[layer.id]);
  throw Error("数据源的图层类型已变更");
 }
 if(!doc.layers.includes(layer))doc.layers.push(layer);
  rememberStyle(doc,layer,spec);
  if(layer.nativeMvt&&(layer.categorized||layer.advanced||layer.labeling?.enabled)){
   try{
    if(options.wait)options.wait.step("正在恢复样式");
    const renderer=doc.geo.get(layer.id);
    if(window.GWStyle07?.enableNative)
     await window.GWStyle07.enableNative(layer,renderer,layer.advanced,layer.categorized,layer.labeling);
    else if(layer.categorized)
     await window.GWSymbology?.enableNativeStyle?.(layer,renderer,layer.categorized);
    window.GWSymbology?.apply?.(layer,renderer);
   }catch(error){
    warnings.push({code:"PROJECT_STYLE_RESTORE_FAILED",document_id:doc.id,
      layer_id:spec.id,message:String(error.message||error)});
    delete layer.categorized;delete layer.advanced;
    if(layer.labeling)layer.labeling={...layer.labeling,enabled:false};
    window.GWSymbology?.apply?.(layer,doc.geo.get(layer.id));
   }
  }
  window.GWLabels07?.schedule?.();
  return layer;
}
async function appendLayerDefinition(spec,wait){
 const doc=active;
 if(!doc||!spec?.source)throw Error("图层文件格式无效");
 doc.layers=state().layers;
 const id="definition-"+globalThis.crypto.randomUUID();
 const warnings=[];
 const layer=await loadOne(doc,{...spec,id},{wait,strict:true},warnings);
 if(active!==doc)throw Error("地图已切换");
 const bounds=doc.geo.get(id)?.getBounds?.();
 if(warnings.length)window.GeoWorkspace?.toast?.("图层已加载，部分符号设置恢复失败",true);
 return {layer,bounds:bounds?.isValid?.()?bounds:null,stream:!!layer.stream};
}
async function defaultLoad(path,layerName,loadOptions={}){
 const load=window.GWSystem?.loadFile;
 if(typeof load!=="function")throw Error("PROJECT_SOURCE_MISSING");
 const request={deferViewUpdate:true};
 if(loadOptions?.graphics)request.graphics=loadOptions.graphics;
 if(loadOptions?.rasterMode)request.rasterMode=loadOptions.rasterMode;
 if(loadOptions?.wait)request.wait=loadOptions.wait;
 const result=await load(path,layerName||null,request);
 if(!result?.layer)throw Error("PROJECT_SOURCE_MISSING");
 return result.layer;
}
async function restoreSnapshot(snapshot,options={}){
 const parsed=readSnapshot(snapshot);
 const prevLayers=docs.flatMap(d=>{const list=d===active&&state()?.layers?state().layers:d.layers;return (list||[]).map(l=>({sourcePath:l?.sourcePath,sourceLayer:l?.sourceLayer}));});
 const shells=parsed.documents.map(shellFrom);
 // All document shells exist before any source load, so a layer cannot land in the wrong map.
 docs.splice(0,docs.length,...shells);
 const warnings=[];
 const outer=options.wait||null;
 const phaseWait=window.GWSystem?.phaseWait;
 const total=parsed.documents.reduce((count,spec)=>count+(Array.isArray(spec.layers)?spec.layers.length:0),0);
 let ordinal=0;
 const slotFailed=item=>["PROJECT_SOURCE_MISSING","PROJECT_SCHEMA_INVALID","PROJECT_PATH_UNSAFE","PROJECT_RELATIVE_PACKAGE_INVALID"].includes(item?.code);
 for(let index=0;index<parsed.documents.length;index++){
  const spec=parsed.documents[index],doc=shells[index];
  adopt(doc);
   for(const layer of spec.layers){
    const phase=outer&&typeof phaseWait==="function"&&total?phaseWait(outer,ordinal,total):null;
    ordinal+=1;
    const label=String(layer?.name||layer?.source?.layer||"图层");
    if(phase)phase.step("正在恢复 "+label,0);
    const before=warnings.length;
    await loadOne(doc,layer,phase?{...options,wait:phase}:options,warnings);
    if(phase)phase.step((warnings.slice(before).some(slotFailed)?"未载入 ":"已恢复 ")+label,100);
   }
   for(const graphic of doc.graphics||[])restoreGraphicLayer(doc,graphic);
   refreshMarkerLayers(doc);
   detachMap(doc);
 }
 const target=shells.find(doc=>doc.id===parsed.activeId);
  if(outer)outer.step("正在显示地图");
  if(map())apply(target);
  window.GWLabels07?.schedule?.();
  if(!map()){active=target;const s=state();if(s){s.layers=target.layers;s.geo=target.geo;}renderTabs();}
  releaseUnusedSources(prevLayers);
 return warnings;
}
function init(){
 if(initialized||!map())return;
 initialized=true;
 let seeded=false;
 if(!docs.length){
  seeded=true;
  const d=blank("地图视图");
  const s=state(),v=map().getCenter();
  Object.assign(d,{layers:s.layers,geo:s.geo,layer:s.layer,feature:s.feature,
   drafts:s.drafts,undone:s.undone,quality:s.quality,measureLine:s.measureLine,
   selected:[],center:[v.lat,v.lng],zoom:map().getZoom(),mapLayers:currentLayers(),
    viewHistory:[viewOf([v.lat,v.lng],map().getZoom())],viewHistoryIndex:0});
  docs.push(d);active=d;
 }
 renderTabs();
  window.GWMapAnnotations?.afterDocumentSwitch?.();
    window.GWEditor?.onDocumentChanged?.();
  const bar=document.querySelector(".document-tabs");
  const initialSize=map().getSize?.();
  lastObservedView={view:currentView(),size:initialSize?{x:Number(initialSize.x),y:Number(initialSize.y)}:null};
  map().on?.("moveend",observeViewChange);
  map().on?.("zoomend",observeViewChange);
 bar.addEventListener("click",e=>{
  const closer=e.target.closest("[data-gw-close]");
  if(closer){e.preventDefault();e.stopImmediatePropagation();close(closer.dataset.gwClose);return;}
  const tab=e.target.closest("[data-gw-doc]");
  if(tab){e.preventDefault();e.stopImmediatePropagation();select(tab.dataset.gwDoc);}
 },true);
 bar.addEventListener("dblclick",e=>{
  const label=e.target.closest(".gw-document-tab .gw-doc-label");
  const tab=label?.closest("[data-gw-doc]");
  if(tab){e.preventDefault();e.stopPropagation();window.GWSystem?.renameMap?.(tab.dataset.gwDoc);}
 },true);
 bar.addEventListener("keydown",e=>{
  if(!(e.ctrlKey&&e.shiftKey)||!["ArrowLeft","ArrowRight"].includes(e.key))return;
  const tab=e.target.closest(".gw-document-tab[data-gw-doc]");
  if(!tab)return;
  const at=docs.findIndex(d=>d.id===tab.dataset.gwDoc);
  if(!moveDocument(tab.dataset.gwDoc,at+(e.key==="ArrowLeft"?-1:1)))return;
  e.preventDefault();
  bar.querySelector('[data-gw-doc="'+tab.dataset.gwDoc+'"]')?.focus();
 },true);
 if(!seeded&&active)apply(active);
}
function sourceIdentity(path){
 const parts=[];for(const item of String(path||"").replaceAll("\\","/").toLocaleLowerCase().split("/")){if(!item||item===".")continue;if(item===".."){if(parts.length>1)parts.pop();continue;}parts.push(item);}return parts.join("/");
}
function isSourceInUse(path,layerName=""){
 const targetKey=sourceIdentity(path);
 if(!targetKey)return false;
 const targetLayer=String(layerName||"").trim().toLocaleLowerCase();
 const prefix=targetKey.endsWith("/")?targetKey:(targetKey+"/");
 for(const d of docs){
  const list=d===active&&state()?.layers?state().layers:d.layers;
  for(const layer of (list||[])){
   if(layer?.missing||!layer?.sourcePath)continue;
   const key=sourceIdentity(layer.sourcePath);
   if(!key)continue;
   if(targetLayer){
    const lyr=String(layer.sourceLayer||"").trim().toLocaleLowerCase();
    if(key===targetKey&&lyr===targetLayer)return true;
   }else{
    if(key===targetKey||key.startsWith(prefix))return true;
   }
  }
 }
 return false;
}
function releaseUnusedSources(removedItems){
 const unique=new Map();
 for(const raw of (removedItems||[])){
  if(!raw)continue;
  const pathText=typeof raw==="string"?raw.trim():String(raw.sourcePath||raw.path||"").trim();
  const layerText=typeof raw==="string"?"":String(raw.sourceLayer||raw.layer||"").trim();
  if(!pathText)continue;
  const key=sourceIdentity(pathText)+"|"+layerText.toLocaleLowerCase();
  if(!unique.has(key))unique.set(key,{path:pathText,layer:layerText});
 }
 if(!unique.size)return;
 const toRelease=[];
 for(const item of unique.values()){
  if(!isSourceInUse(item.path,item.layer))toRelease.push(item);
 }
 if(!toRelease.length)return;
 window.GWSystem?.api?.("/api/gis-v2/release",{method:"POST",data:{items:toRelease}}).catch(()=>{});
}
function sourceViews(path,name){
 const key=sourceIdentity(path);
 return docs.flatMap(d=>{const s=d===active?state():null;return (s?.layers||d.layers||[]).filter(l=>sourceIdentity(l.sourcePath)===key&&l.sourceLayer===name).map(layer=>({documentId:d.id,layer,renderer:(s?.geo||d.geo)?.get(layer.id)}));});
}
function getDocument(id=active?.id){
 const doc=docs.find(d=>d.id===id);if(!doc)return null;
 if(doc===active){
  const s=state(),v=currentView();
  return {id:doc.id,name:doc.name,center:v?.center||doc.center,zoom:v?.zoom??doc.zoom,layers:s?.layers||doc.layers||[],geo:s?.geo||doc.geo};
 }
 return {id:doc.id,name:doc.name,center:doc.center,zoom:doc.zoom,layers:doc.layers||[],geo:doc.geo};
}
const watcher=setInterval(()=>{if(map()){clearInterval(watcher);init();}},100);
window.GWDocuments={sourceIdentity,sourceViews,isSourceInUse,releaseUnusedSources,groupsFor,setGroups,addGroup,removeGroup,get groups(){return groupsFor();},removeLayers,create,select,close,rename,moveDocument,init,capture,renderTabs,captureSnapshot,restoreSnapshot,serializableLayer,layerDefinition,appendLayerDefinition,addLocalGraphicLayer,getDocument,
  previousView,nextView,addBookmark,renameBookmark,deleteBookmark,goBookmark,addMarker,updateMarker,deleteMarker,deleteMarkers,goMarker,
  get bookmarks(){return bookmarkList();},
  get markers(){return (active?.markers||[]).map(item=>({...item,coordinates:item.coordinates.slice()}));},
  get markerLayers(){return active?.markerLayers||[];},
 get activeId(){return active?.id||null;},get name(){return active?.name||"";},
 get list(){return docs.map(d=>({id:d.id,name:d.name,layers:d===active&&state()?.layers?state().layers.length:d.layers.length}));}};
})();
