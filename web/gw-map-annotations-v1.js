/* ZEROGIS map annotations. Explicitly retained measurements are not editable GIS features. */
(()=>{"use strict";
const Docs=window.GWDocuments,GL=window.maplibregl;
if(!Docs)return;
const resultsByDoc=new Map(),runtimeLayers=new Set();
let layers=[],labels=[],boundRaw=null,offerPanel=null,frame=0,activePopup=null;
 const selectedResults=new Set();
const validColor=s=>/^#[0-9a-fA-F]{6}$/.test(String(s||""));
const color=s=>validColor(s)?s.toLowerCase():"#2384ba";
const fmt=v=>Number(v).toLocaleString("zh-CN",{minimumFractionDigits:1,maximumFractionDigits:2});
const lnglat=p=>[p[1],p[0]];
const currentMap=()=>window.GeoWorkspace?.state?.map;
const activeId=()=>Docs.activeId;
const validPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180;
function normalize(item){
 if(!item||typeof item!=="object"||Array.isArray(item)||![8,10].includes(Object.keys(item).length)||
  Object.keys(item).some(k=>!["id","name","type","points","value","unit","color","visible","line_style","line_width"].includes(k)))throw Error("PROJECT_SCHEMA_INVALID");
 const {id,name,type,points,value,unit,visible}=item;
 const hasStyle=Object.hasOwn(item,"line_style"),hasWidth=Object.hasOwn(item,"line_width");
 if(hasStyle!==hasWidth || (hasStyle&&Object.keys(item).length!==10))throw Error("PROJECT_SCHEMA_INVALID");
 const line_style=hasStyle?item.line_style:"solid",line_width=hasWidth?item.line_width:3.3;
 if(typeof id!=="string"||!id.trim()||id.length>128||
  typeof name!=="string"||!name.trim()||name.length>65||/[\u0000-\u001f]/.test(name)||
  !["distance","area"].includes(type)||!Array.isArray(points)||
  (type==="distance"&&points.length!==2)||points.length<(type==="distance"?2:3)||
  points.length>128||!points.every(validPoint)||!Number.isFinite(value)||value<0||value>1e16||
  unit!==(type==="distance"?"m":"m²")||!validColor(item.color)||typeof visible!=="boolean"||
  !["solid","dash","dot"].includes(line_style)||typeof line_width!=="number"||!Number.isFinite(line_width)||line_width<1||line_width>8)throw Error("PROJECT_SCHEMA_INVALID");
 return {id,name:name.trim(),type,points:points.map(p=>p.slice()),value,unit,color:item.color.toLowerCase(),visible,line_style,line_width};
}
function parseList(data){
 if(data===undefined)return [];
 if(!Array.isArray(data)||data.length>100)throw Error("PROJECT_SCHEMA_INVALID");
 const seen=new Set();
 return data.map(x=>{const v=normalize(x);if(seen.has(v.id))throw Error("PROJECT_SCHEMA_INVALID");seen.add(v.id);return v;});
}
function results(){return (resultsByDoc.get(activeId())||[]).map(i=>({...i,points:i.points.map(p=>p.slice())}));}
function middle(item){
 const p=item.points;
 if(item.type==="distance")return [(p[0][0]+p[1][0])/2,(p[0][1]+p[1][1])/2];
 return [p.reduce((n,x)=>n+x[0],0)/p.length,p.reduce((n,x)=>n+x[1],0)/p.length];
}
function make(tag,cls,t){
 const e=document.createElement(tag);if(cls)e.className=cls;if(t!=null)e.textContent=String(t);return e;
}
function clearLabels(){for(const x of labels)try{x.remove();}catch(_){}labels=[];}
function clearLayers(){for(const x of layers)try{x.remove?.();}catch(_){}layers=[];runtimeLayers.clear();}
function closeOffer(){offerPanel?.remove();offerPanel=null;}
function closePopup(){activePopup?.remove?.();activePopup=null;}
function beforeDocumentSwitch(){
 if(frame&&typeof cancelAnimationFrame==="function"){cancelAnimationFrame(frame);frame=0;}
 clearLabels();clearLayers();closeOffer();closePopup();
}
function isRuntimeLayer(layer){return runtimeLayers.has(layer);}
function popup(position,title,lines,actions){
 const raw=currentMap()?.raw;if(!raw||!GL?.Popup)return;
 const body=make("div","gw-map-note-popup");body.append(make("strong","",title));
 for(const line of lines||[])body.append(make("p","",line));
 if(actions?.length){
  const foot=make("div","gw-map-note-actions");
  for(const a of actions){const b=make("button","",a.label);b.type="button";
   b.addEventListener("click",e=>{e.stopPropagation();a.run();});foot.append(b);}
  body.append(foot);
 }
 closePopup();
  // No explicit anchor: MapLibre chooses top / bottom / left / right automatically
  // as the map moves or zooms. Add a gap to avoid covering symbols/value labels.
  activePopup=new GL.Popup({maxWidth:"290px",offset:24,className:"gw-map-note-popup-container"})
   .setLngLat(position).setDOMContent(body).addTo(raw);
}
function markerPopup(item){
 const p=item.coordinates;
 popup([p[1],p[0]],item.name,
  [...(item.note?[item.note]:[]), "经度 "+p[1].toFixed(6)+" · 纬度 "+p[0].toFixed(6)],
  [{label:"定位",run:()=>Docs.goMarker(item.id)},
    {label:"编辑",run:()=>{closePopup();window.GWMapV5?.openEditor?.("markers",item.id);}},
    {label:"删除",run:()=>{if(Docs.deleteMarker(item.id))closePopup();}}]);
}
function resultPopup(item){
 const p=middle(item);
 popup(lnglat(p),item.name,
  [(item.type==="distance"?"距离：":"面积：")+fmt(item.value)+" "+item.unit,"地图估算结果，仅作工作记录"],
  [{label:"定位",run:()=>goResult(item.id)},
     {label:"编辑",run:()=>{closePopup();window.GWMapV5?.openEditor?.("results",item.id);}},
     {label:"删除",run:()=>{if(deleteResult(item.id))closePopup();}}]);
}
function labelFrame(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;drawLabels();});}
function attachRaw(){
 const raw=currentMap()?.raw;
 if(!raw||raw===boundRaw)return;
 boundRaw=raw;raw.on?.("moveend",labelFrame);raw.on?.("zoomend",labelFrame);raw.on?.("load",labelFrame);
}
function drawLabels(){
  clearLabels();
  const raw=currentMap()?.raw;if(!raw||!GL?.Marker||!activeId())return;
  const zoom=raw.getZoom?.()??15,canvas=raw.getCanvas?.()||raw.getContainer?.()||{};
  const width=canvas.clientWidth||1000,height=canvas.clientHeight||700;
  const used=[],px=p=>raw.project?.(lnglat(p));
  const within=p=>p&&p.x>=-30&&p.y>=-30&&p.x<=width+30&&p.y<=height+30;
  let count=0,labelCount=0;
  function mount(position,node,anchor="center",offset=[0,0]){
    if(count>=500)return false;
    labels.push(new GL.Marker({element:node,anchor,offset}).setLngLat(lnglat(position)).addTo(raw));
    count++;return true;
  }
  for(const marker of Docs.markers||[]){
    if(!marker.visible||!within(px(marker.coordinates)))continue;
    const showName=marker.label_mode!=="hidden"&&(marker.label_mode==="always"||zoom>=12);
    const bounds={x:px(marker.coordinates).x+16,y:px(marker.coordinates).y-13,w:Math.min(205,Math.max(60,marker.name.length*7+24)),h:27};
    const collide=used.some(a=>bounds.x<a.x+a.w&&bounds.x+bounds.w>a.x&&bounds.y<a.y+a.h&&bounds.y+bounds.h>a.y);
    const label=showName&&!collide&&labelCount<80;
    const box=make("button","gw-map-pin-button");box.type="button";box.title=marker.name;
    box.setAttribute("aria-label",marker.name);
    const icon=make("span","gw-map-pin-icon");
    icon.style.setProperty("--gw-pin-color",color(marker.color));
    icon.innerHTML=window.GWMapV5?.iconSVG?.(marker.icon_id)||"●";
    box.append(icon);
    if(label){const text=make("span","gw-map-pin-text",marker.name);box.append(text);used.push(bounds);labelCount++;}
    box.addEventListener("pointerdown",e=>e.stopPropagation());
    box.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();markerPopup(marker);});
    if(!mount(marker.coordinates,box,"left",[-12,0]))break;
  }
  for(const item of results()){
    if(!item.visible)continue;
    const p=middle(item),point=px(p);if(!within(point))continue;
    const box=make("button","gw-measure-result-tag",fmt(item.value)+" "+item.unit);
    box.type="button";box.dataset.v5ResultId=item.id;box.dataset.selected=String(selectedResults.has(item.id));
    box.style.setProperty("--gw-selected-color",selectedResults.has(item.id)?"#ffba30":color(item.color));
    box.addEventListener("pointerdown",e=>e.stopPropagation());
    box.addEventListener("click",e=>{e.stopPropagation();selectResults([item.id]);resultPopup(item);});
    mount(p,box,"bottom",[0,-9]);
    if(item.type==="distance"){
      for(let i=0;i<2;i++){
        const position=item.points[i];if(!within(px(position)))continue;
        const tag=make("span","gw-measure-endpoint",i===0?"起点":"终点");
        tag.style.setProperty("--gw-endpoint-color",i===0?"#158cc0":"#db7c31");
        tag.dataset.v5ResultId=item.id;mount(position,tag,"bottom",[0,-12]);
      }
    }
  }
}
function toGeometry(item){
 if(item.type==="distance")return {type:"LineString",coordinates:item.points.map(lnglat)};
 const points=item.points.map(lnglat);return {type:"Polygon",coordinates:[[...points,points[0]]]};
}
function refreshResults(){
 clearLayers();const map=currentMap();if(!map||!activeId())return;
 const groups=new Map();
 for(const item of results()){
  if(!item.visible)continue;
  const key=[item.type,item.color,selectedResults.has(item.id),item.line_style,item.line_width].join("|");
  if(!groups.has(key))groups.set(key,{type:item.type,color:selectedResults.has(item.id)?"#ffba30":item.color,selected:selectedResults.has(item.id),line_style:item.line_style,line_width:item.line_width,features:[]});
  groups.get(key).features.push({type:"Feature",id:item.id,properties:{resultId:item.id},geometry:toGeometry(item)});
   if(item.type==="distance")item.points.forEach((point,index)=>{
     groups.get(key).features.push({type:"Feature",id:item.id+"-endpoint-"+index,properties:{resultId:item.id,endpoint:index},
       geometry:{type:"Point",coordinates:lnglat(point)}});
   });
 }
 for(const group of groups.values()){
  const layer=window.L?.geoJSON?.({type:"FeatureCollection",features:group.features},
   {color:group.color,fillColor:group.color,fillOpacity:group.type==="area"?.15:0,weight:group.selected?Math.min(10,group.line_width+2):group.line_width,radius:6.5});
  if(!layer)continue;layers.push(layer);runtimeLayers.add(layer);layer.addTo(map);
   // MapLibre L.geoJSON bridge supports width but not line-dasharray in options.
   // Apply the paint property after its own asynchronous _mount/_sync callback.
   if(group.type==="distance"){
    const pattern=group.line_style==="dash"?[3,2]:group.line_style==="dot"?[0.5,2]:null;
    if(pattern)map._readyDo?.(()=>{
     const raw=map.raw,lineId=layer.id+"-line";
     if(raw?.getLayer?.(lineId))raw.setPaintProperty(lineId,"line-dasharray",pattern);
    });
   }
 }
 attachRaw();labelFrame();
}
function onMarkerChanged(){attachRaw();labelFrame();}
function afterDocumentSwitch(){selectedResults.clear();refreshResults();onMarkerChanged();window.GWMapV5?.onDocumentChanged?.();}
function selectResults(ids,mode="replace"){
  if(mode==="replace")selectedResults.clear();
  for(const id of ids||[]){
    if(results().some(item=>item.id===id))selectedResults.add(id);
  }
  refreshResults();window.GWMapV5?.refresh?.();
  return [...selectedResults];
 }
 function deleteResults(ids){
  const key=activeId(),old=resultsByDoc.get(key)||[],remove=new Set(ids||[]);
  const next=old.filter(item=>!remove.has(item.id)),count=old.length-next.length;
  if(count){resultsByDoc.set(key,next);for(const id of remove)selectedResults.delete(id);
    refreshResults();window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();}
  return count;
 }
 function addResult(spec){
 const key=activeId();if(!key)return null;
 const all=resultsByDoc.get(key)||[],type=spec?.type;if(all.length>=100)return null;
 try{
  const item=normalize({id:"result-"+(globalThis.crypto?.randomUUID?.()||Date.now()+"-"+Math.random().toString(36).slice(2)),
   name:String(spec?.name||((type==="distance"?"距离量测":"面积量测")+" "+String(all.length+1).padStart(2,"0"))),
   type,points:spec?.points,value:Number(spec?.value),unit:type==="distance"?"m":"m²",color:color(spec?.color),visible:true,
    line_style:spec?.line_style||"solid",line_width:spec?.line_width??3.3});
  resultsByDoc.set(key,[...all,item]);refreshResults();window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();
  return item.id;
 }catch(err){
  window.GWDiagnostics?.emit?.("web.gis","ERROR","ANNOTATION_ADD_FAILED",String(err?.message||err));
  throw err;
 }
}
function updateResult(id,patch){
 const key=activeId(),all=resultsByDoc.get(key)||[],index=all.findIndex(x=>x.id===id);
 if(index<0)return false;
 let copy;try{copy=normalize({...all[index],...patch});}catch(_){return false;}
 resultsByDoc.set(key,all.map((v,i)=>i===index?copy:v));refreshResults();
  window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();return true;
}
function deleteResult(id){
 const key=activeId(),all=resultsByDoc.get(key)||[],next=all.filter(x=>x.id!==id);
 if(next.length===all.length)return false;
 resultsByDoc.set(key,next);selectedResults.delete(id);refreshResults();window.GWMapV5?.refresh?.();window.GWProject?.noteEdit?.();return true;
}
function goResult(id){
 const item=(resultsByDoc.get(activeId())||[]).find(x=>x.id===id),map=currentMap();
 if(!item||!map)return false;
 map.setView(middle(item),Math.max(map.getZoom(),12),{animate:false});return true;
}
function handleMarkerClick(e){
 const raw=currentMap()?.raw;
 if(!raw||!e?.point||!raw.queryRenderedFeatures)return false;
 const layerIds=(Docs.markerLayers||[]).flatMap(g=>g?._layers||[]).filter(n=>n.endsWith("-circle")&&raw.getLayer?.(n));
 if(!layerIds.length)return false;
 const hits=raw.queryRenderedFeatures(e.point,{layers:layerIds});
 const hit=hits.find(x=>x.properties?.markerId);
 const item=Docs.markers?.find(x=>x.id===hit?.properties?.markerId);
 if(!item)return false;markerPopup(item);return true;
}
function offer(spec){
 closeOffer();
 let item;
 try{item=normalize({id:"preview",name:"临时结果",type:spec?.type,points:spec?.points,value:Number(spec?.value),
   unit:spec?.type==="area"?"m²":"m",color:"#2384ba",visible:true});}catch(_){return false;}
 const card=make("section","gw-measure-save-card");
 card.setAttribute("role","group");card.setAttribute("aria-label","地图量测结果");
 card.append(make("strong","",item.type==="distance"?"距离量测结果":"面积量测结果"),
  make("b","gw-measure-result-number",fmt(item.value)+" "+item.unit),
  make("small","","地图估算结果 · 默认不保存"));
 const foot=make("div","gw-map-note-actions");
 const pin=make("button","gw-measure-retain","保留在地图");pin.type="button";
 pin.addEventListener("click",()=>{
  try{const id=addResult({type:item.type,points:item.points,value:item.value,color:item.color});if(!id){window.GeoWorkspace?.toast?.("工具成果数量已达上限",true);return;}
   closeOffer();window.GeoWorkspace?.toast?.("成果已保留，保存工程后可重新查看");
  }catch(e){window.GeoWorkspace?.toast?.("保留成果失败："+e.message,true);}
 });
 const close=make("button","","关闭结果");close.type="button";close.addEventListener("click",closeOffer);
 foot.append(pin,close);card.append(foot);document.body.append(card);offerPanel=card;return true;
}
const originalCapture=Docs.captureSnapshot;
Docs.captureSnapshot=function(...args){
 const snapshot=originalCapture.apply(Docs,args);
 for(const doc of snapshot.documents)doc.tool_results=parseList(resultsByDoc.get(doc.id)||[]);
 return snapshot;
};
const originalRestore=Docs.restoreSnapshot;
Docs.restoreSnapshot=async function(snapshot,...args){
 const input=snapshot?.documents?snapshot:snapshot?.project;
 if(!input||!Array.isArray(input.documents))throw Error("PROJECT_SCHEMA_INVALID");
 const incoming=new Map();
 for(const doc of input.documents)incoming.set(doc.id,parseList(doc.tool_results));
 const previous=new Map(resultsByDoc);
 beforeDocumentSwitch();resultsByDoc.clear();
 for(const [id,items] of incoming)resultsByDoc.set(id,items);
 try{const out=await originalRestore.call(Docs,snapshot,...args);afterDocumentSwitch();return out;}
 catch(e){resultsByDoc.clear();for(const [id,items] of previous)resultsByDoc.set(id,items);afterDocumentSwitch();throw e;}
};
window.GWMapAnnotations=Object.freeze({parseList,get results(){return results();},
 addResult,updateResult,deleteResult,goResult,offer,closeOffer,refreshResults,onMarkerChanged,
 beforeDocumentSwitch,afterDocumentSwitch,isRuntimeLayer,handleMarkerClick,markerPopup,resultPopup,
  selectResults,deleteResults,get selectedResults(){return [...selectedResults];}});
})();