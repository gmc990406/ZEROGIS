/* Bounded, non-blocking viewport renderer for large geodatabase layers. */
(()=>{
"use strict";
const state=()=>window.GeoWorkspace?.state;
const docId=()=>window.GWDocuments?.activeId||"default";
const requests=new Map();
let timer=null,sequence=0,ready=false;
function status(text,busy=false){
 let node=document.getElementById("gw-viewport-status");
 if(!node){
  node=document.createElement("span");node.id="gw-viewport-status";
  node.className="gw-viewport-status";
  document.getElementById("status-features")?.after(node);
 }
 node.textContent=text;node.classList.toggle("busy",busy);
}
function cancel(){
 if(timer){clearTimeout(timer);timer=null;}
 for(const x of requests.values())x.controller.abort();
 requests.clear();sequence++;
}
function schedule(){
 if(timer)clearTimeout(timer);
 timer=setTimeout(refresh,320);
}
function bbox(){
 const b=state()?.map?.getBounds();if(!b)return null;
 return [b.getWest(),b.getSouth(),b.getEast(),b.getNorth()].map(x=>+x.toFixed(8));
}
async function load(layer,box,key,doc,runId){
 const controller=new AbortController();
 requests.set(layer.id,{controller,key});
 status("正在读取可见范围…",true);
 try{
  const response=await window.GWSystem.api("/api/fs/viewport",{method:"POST",
   data:{path:layer.sourcePath,layer:layer.sourceLayer,bbox:box,limit:160},
   signal:controller.signal});
  if(controller.signal.aborted||docId()!==doc||runId!==sequence)return;
  const s=state();
  if(!s?.layers.includes(layer))return;
  const old=s.geo.get(layer.id);
  if(old)s.map.removeLayer(old);
  layer.features=response.geojson.features;
  layer.loadedCount=layer.features.length;
  layer.possiblyMore=response.possiblyMore;
  layer.lastViewportKey=key;
  s.geo.delete(layer.id);
  window.GeoWorkspace.attach(layer);
  window.GeoWorkspace.refresh();
  status(response.possiblyMore
    ? "大图层：当前显示前 "+response.count+" 个，请放大地图加载更多"
    : "当前范围已显示 "+response.count+" 个要素");
 }catch(error){
  if(error.name==="AbortError")return;
  if(docId()!==doc||runId!==sequence)return;
  status("范围加载失败："+error.message);
  window.GeoWorkspace?.toast?.("地图范围加载失败："+error.message,true);
 }finally{
  if(requests.get(layer.id)?.controller===controller)requests.delete(layer.id);
 }
}
function refresh(){
 timer=null;
 const s=state(),box=bbox();if(!s?.map||!box)return;
 const runId=++sequence,doc=docId();
 const keys=[];
 for(const layer of s.layers.filter(l=>l.stream&&l.visible&&l.kind!=="table")){
  const key=layer.id+"|"+s.map.getZoom()+"|"+box.map(v=>v.toFixed(4)).join(",");
  keys.push(key);
  if(layer.lastViewportKey===key)continue;
  const prev=requests.get(layer.id);
  if(prev)prev.controller.abort();
  load(layer,box,key,doc,runId);
 }
 if(!keys.length)status("");
}
function onDocumentChanged(){cancel();schedule();}
function init(){
 if(ready||!state()?.map)return;
 ready=true;
 state().map.on("moveend",schedule);
 state().map.on("zoomend",schedule);
}
const watcher=setInterval(()=>{if(state()?.map){clearInterval(watcher);init();}},90);
window.GWViewport={schedule,cancel,refresh,onDocumentChanged,
 get inFlight(){return requests.size;},get status(){return document.getElementById("gw-viewport-status")?.textContent||"";}};
})();