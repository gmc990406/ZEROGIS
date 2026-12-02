/* GeoWorkspace MapLibre research view: independent of production Leaflet.
   Only GIS Core APIs are used; original GDB remains read-only. */
(()=>{"use strict";
const $=id=>document.getElementById(id);
let csrf="",map=null,draw=null,source=null,activeKind="",currentBounds=null;
let errors=0,tiles=0,selected=0,drawing=false;
let indexTask=null,indexReady=true,indexGeneration=0;
// Restrict concurrent MapLibre MVT fetches to native tile worker capacity.
// Aborted zoom/pan requests must be dropped before entering the server.
const tileQueue=[];
const MAX_ACTIVE_TILES=2;
let activeTiles=0;
function pumpTiles(){
 while(activeTiles<MAX_ACTIVE_TILES&&tileQueue.length){
  const task=tileQueue.shift();
  if(task.controller.signal.aborted){task.reject(new DOMException("Tile cancelled","AbortError"));continue;}
  activeTiles++;
  (async()=>{
   for(let attempt=0;attempt<3;attempt++){
    const response=await fetch(task.url,{credentials:"same-origin",signal:task.controller.signal});
    if(response.ok)return {data:await response.arrayBuffer()};
    if(![502,503,504].includes(response.status)||attempt===2){
     const detail=await response.json().catch(()=>({}));
     throw Error(detail.error||"MVT tile HTTP "+response.status);
    }
    await new Promise((resolve,reject)=>{
     const onAbort=()=>{clearTimeout(timer);reject(new DOMException("Tile cancelled","AbortError"));};
     const timer=setTimeout(()=>{task.controller.signal.removeEventListener("abort",onAbort);resolve();},180*(attempt+1));
     task.controller.signal.addEventListener("abort",onAbort,{once:true});
    });
   }
  })().then(task.resolve,task.reject).finally(()=>{activeTiles--;pumpTiles();});
 }
}
function installTileProtocol(){
 maplibregl.addProtocol("gw",(params,controller)=>{
  const prefix="gw://"+location.host;
  if(!params.url.startsWith(prefix+"/api/gis-v2/tiles/"))
   return Promise.reject(Error("GIS tile URL rejected"));
  const url=location.origin+params.url.slice(prefix.length);
  if(controller.signal.aborted)return Promise.reject(new DOMException("Tile cancelled","AbortError"));
  return new Promise((resolve,reject)=>{
   const task={url,controller,resolve,reject};
   controller.signal.addEventListener("abort",()=>{
    const i=tileQueue.indexOf(task);
    if(i!==-1){tileQueue.splice(i,1);reject(new DOMException("Tile cancelled","AbortError"));}
   },{once:true});
   tileQueue.push(task);pumpTiles();
  });
 });
}
const sample=new URLSearchParams(location.search);
$("path").value=sample.get("path")||"";
let initialLayer=sample.get("layer")||"";
function message(text,isError=false){
 $("message").textContent=text;
 $("signal").className="status-dot "+(isError?"error":"ready");
 if(isError){$("warn").hidden=false;$("warn").textContent=text;}else $("warn").hidden=true;
}
function plainMessage(text){$("message").textContent=text;}
function element(tag,text){const el=document.createElement(tag);el.textContent=String(text??"");return el;}
async function api(path,opt={}){
 const headers=Object.assign({"Accept":"application/json"},opt.headers||{});
 if(opt.method==="POST"){headers["Content-Type"]="application/json";if(csrf)headers["X-CSRF-Token"]=csrf;}
 const response=await fetch(path,{credentials:"same-origin",...opt,headers});
 const value=await response.json().catch(()=>({error:"无效的服务端响应"}));
 if(response.status===401){$("login-panel").hidden=false;throw Error("请先登录工作站");}
 if(!response.ok)throw Error(value.error||"请求错误："+response.status);
 return value;
}
async function session(){
 try{
  const s=await api("/api/session");
  csrf=s.csrf||"";
  $("login-panel").hidden=!!s.authenticated;
  if(s.authenticated)await coreStatus();
  return !!s.authenticated;
 }catch(ex){$("login-panel").hidden=false;message(ex.message,true);return false;}
}
async function coreStatus(){
 try{
  const result=await api("/api/gis-v2/status");
  $("core-version").textContent=result.available?("GDAL "+result.gdal):"不可用";
  if(!result.available)throw Error(result.reason||"C++ GIS Core 尚未就绪");
  plainMessage("C++ GIS Core 已就绪 · 等待选择本地数据");
  return result;
 }catch(ex){message("GIS Core 不可用："+ex.message,true);throw ex;}
}
function geoMap(){
 if(!window.maplibregl){message("MapLibre 资源未加载",true);return;}
 installTileProtocol();
 const c=document.createElement("canvas");
 const supported=!!(c.getContext("webgl2")||c.getContext("webgl"));
 $("render-engine").textContent=supported?"WebGL":"不可用";
 $("engine-pill").textContent=supported?"MapLibre GL JS 5 · GPU":"WebGL 不可用";
 if(!supported){message("此浏览器或图形驱动不支持当前 WebGL 地图",true);return;}
 try{
  map=new maplibregl.Map({
   container:"map",
   style:{version:8,name:"GeoWorkspace Offline White Canvas",sources:{},layers:[],
          light:{anchor:"viewport",color:"#ffffff",intensity:0}},
   center:[118.775,32.054],zoom:15,
   attributionControl:false,
   maxZoom:22,
   dragRotate:false,pitchWithRotate:false
  });
  map.addControl(new maplibregl.NavigationControl({showCompass:false}),"top-right");
  map.on("load",()=>{
   try{
    if(window.GeoWorkspaceDrawV2)draw=window.GeoWorkspaceDrawV2.create(map);
   }catch(ex){message("绘图适配器初始化失败："+ex.message,true);}
   if(!draw){document.querySelectorAll("[data-draw]").forEach(x=>x.disabled=true);}
   plainMessage("WebGL 地图已就绪 · 本地离线底图");
  });
  map.on("mousemove",e=>{
   $("coords").textContent=e.lngLat.lng.toFixed(5)+"° E　"+e.lngLat.lat.toFixed(5)+"° N";
  });
  map.on("sourcedata",e=>{
   if(e.sourceId==="gis-source"&&e.isSourceLoaded){tiles++;$("tile-state").textContent=tiles+" 事件";}
  });
  map.on("error",e=>{errors++;message("地图加载异常："+(e.error?.message||"未知错误"),true);});
  map.on("click",async e=>{
   if(drawing||!source)return;
   const layers=["gis-fill","gis-outline","gis-line","gis-point"]
     .filter(name=>!!map.getLayer(name));
   if(!layers.length)return;
   const picked=map.queryRenderedFeatures(e.point,{layers});
   if(!picked.length)return;
   const chosen=picked[0];
   const fid=chosen.id;
   if(fid===undefined||fid===null)return message("瓦片要素缺少稳定FID",true);
   selected=Number(fid);
   try{
    plainMessage("正在通过原始FID="+fid+"获取完整要素…");
    const record=await api("/api/gis-v2/features/"+source.id+"/"+encodeURIComponent(String(fid)));
    const panel=$("properties");
    panel.replaceChildren(element("b","原始 FID "+fid));
    for(const [k,v] of Object.entries(record.properties||{})){
     const row=document.createElement("div");row.className="field";
     row.append(element("span",k),element("b",v===null?"—":v));panel.append(row);
    }
    panel.append(element("small","几何类型："+(record.geometry?.type||"无")));
    message("源GDB要素查询完成 · FID="+fid);
   }catch(ex){message("原始要素查询失败："+ex.message,true);}
  });
  window.__GeoWorkspaceMapLibreLab={get map(){return map;},get source(){return source;},
   get draw(){return draw;},get diagnostics(){return{tiles,errors,selected,drawing}},
   setMode:mode=>setDrawMode(mode)};
 }catch(ex){message("MapLibre 初始化失败："+ex.message,true);}
}
function addMapSource(item){
 if(!map||!map.loaded())throw Error("WebGL 地图尚未完成初始化");
 for(const name of ["gis-point","gis-fill","gis-outline","gis-line"])
  if(map.getLayer(name))map.removeLayer(name);
 if(map.getSource("gis-source"))map.removeSource("gis-source");
 map.addSource("gis-source",{type:"vector",
  tiles:["gw://"+location.host+item.tileTemplate],
  minzoom:0,maxzoom:22});
 const kind=item.layer.kind;
 const detailedMinZoom=0;
 const base={source:"gis-source","source-layer":"cadastre"};
 if(kind==="polygon"){
  map.addLayer({id:"gis-fill",type:"fill",...base,minzoom:detailedMinZoom,
   paint:{"fill-color":"#2790c0","fill-opacity":.22}});
  map.addLayer({id:"gis-outline",type:"line",...base,minzoom:detailedMinZoom,
   paint:{"line-color":"#126c9e","line-width":1.25}});
 }else if(kind==="line"){
  map.addLayer({id:"gis-line",type:"line",...base,minzoom:detailedMinZoom,
   paint:{"line-color":"#1975b5","line-width":2.3}});
 }else if(kind==="point"){
  map.addLayer({id:"gis-point",type:"circle",...base,minzoom:detailedMinZoom,
   paint:{"circle-radius":5.5,"circle-color":"#1488b9",
          "circle-stroke-color":"#fff","circle-stroke-width":1}});
 }
 source=item;activeKind=kind;currentBounds=item.layer.bounds||null;
 const indexed=Number(item.indexedFeatures);
  const total=Number(item.layer.count);
  const knownSpatial=item.indexedFeatures!==null&&item.indexedFeatures!==undefined&&Number.isFinite(indexed);
  $("source-count").textContent=knownSpatial?indexed.toLocaleString():(Number.isFinite(total)?total.toLocaleString():"未知");
  const coverage=knownSpatial&&Number.isFinite(total)&&indexed<total?
   "。源记录"+total.toLocaleString()+"条，可绘制空间要素"+indexed.toLocaleString()+
   "条；剩余记录无几何或未被驱动返回，不能当作已渲染":"";
 $("properties").textContent="地图已连接："+item.layer.name+coverage+
  "。请点击要素，以原始FID从GDB读取真实属性。";
 let sampleOnly=false;
 if(currentBounds&&currentBounds.every(Number.isFinite)){
  map.fitBounds([[currentBounds[0],currentBounds[1]],[currentBounds[2],currentBounds[3]]],
    {padding:68,maxZoom:17,duration:0});
 }else if(item.layer.extentMode==="sample_only"&&
          Array.isArray(item.layer.sampleCenter)){
  map.jumpTo({center:item.layer.sampleCenter,zoom:14});
  sampleOnly=true;
 }
 tiles=0;
 message("已连接："+item.layer.name+" · WebGL + MVT · 原始数据只读"+
   (sampleOnly?" · 当前按样本要素定位，非完整图层范围":""));
}
async function loadLayers(){
 const path=$("path").value.trim();
 if(!path)throw Error("请输入本地 GDB/GPKG/SHP 完整路径");
 plainMessage("C++ 正在枚举图层…");
 const result=await api("/api/gis-v2/layers?path="+encodeURIComponent(path));
 const select=$("layer");select.replaceChildren();
 for(const item of result.layers||[]){
  const option=element("option",item.name+" · "+item.kind+
   (item.count===null?"":(" · "+item.count+" 条")));
  option.value=item.name;option.disabled=item.kind==="table";select.append(option);
 }
 if(initialLayer&&result.layers.some(x=>x.name===initialLayer))
  select.value=initialLayer;
 if(select.selectedOptions[0]?.disabled)
  select.value=Array.from(select.options).find(x=>!x.disabled)?.value||"";
 message("已读取 "+result.layers.length+" 个源图层 · "+result.driver);
 await refreshIndexStatus();
}
async function refreshIndexStatus(){
 const epoch=++indexGeneration;
 const path=$("path").value.trim(),layer=$("layer").value;
 if(!layer||!path){$("index-panel").hidden=true;indexReady=false;return;}
 try{
  const result=await api("/api/gis-v2/index-status?path="+
        encodeURIComponent(path)+"&layer="+encodeURIComponent(layer));
  if(epoch!==indexGeneration)return;
  indexReady=!!result.ready;
  $("index-panel").hidden=indexReady;
  $("add-source").disabled=!indexReady;
  if(!indexReady){
   $("index-note").textContent="此图层约 "+Number(result.sourceCount||0).toLocaleString()+
      (result.overviewIndexRequired?" 条记录，需要一次性的全比例尺概览索引，避免低缩放全库重读。":" 条记录，缺少快速空间索引。")+" 只读扫描源数据，索引保存在 ZERO-Data；原始 GDB 不变。";
  }
 }catch(ex){
  if(epoch===indexGeneration)message("空间索引状态检查失败："+ex.message,true);
 }
}
function updateIndexProgress(percent,note){
 const value=Math.max(0,Math.min(100,Number(percent)||0));
 $("index-progress-shell").hidden=false;
 $("index-progress").style.width=value+"%";
 $("index-progress-shell").setAttribute("aria-valuenow",String(value));
 $("index-note").textContent=note;
}
async function prepareIndex(){
 if(indexTask)return;
 const path=$("path").value.trim(),layer=$("layer").value;
 if(!path||!layer)throw Error("请选择空间图层");
 const result=await api("/api/gis-v2/index",{
  method:"POST",body:JSON.stringify({path,layer})});
 const jid=result.task?.id;
 if(!jid)throw Error("未取得任务编号");
 indexTask=jid;
 $("index-build").disabled=true;
 $("index-cancel").hidden=false;
 updateIndexProgress(0,"已经提交到统一 GIS 任务中心，开始只读扫描源图层…");
 while(indexTask===jid){
  let status;
  try{status=(await api("/api/tasks/"+encodeURIComponent(jid))).task;}
  catch(ex){message("索引任务状态暂时无法查询："+ex.message,true);break;}
  if(!status){message("索引任务丢失",true);break;}
  updateIndexProgress(status.progress||0,status.message||"GIS 索引准备中");
  if(["completed","failed","cancelled"].includes(status.status)){
   indexTask=null;$("index-build").disabled=false;
   $("index-cancel").hidden=true;
   if(status.status==="completed"){
    await refreshIndexStatus();
    message("独立空间索引已建立，可以连接 MVT 地图");
   }else message("索引未完成："+(status.error||status.message),true);
   return;
  }
  await new Promise(resolve=>setTimeout(resolve,1250));
 }
 indexTask=null;$("index-build").disabled=false;$("index-cancel").hidden=true;
}
function setDrawMode(mode){
 if(!draw)return message("Terra Draw 适配器尚未加载",true);
 try{
  if(mode==="nav"){draw.setMode("static");drawing=false;}
  else{draw.setMode(mode);drawing=true;}
  document.querySelectorAll("[data-draw],#nav").forEach(button=>
    button.classList.toggle("active",button.dataset.draw===mode||
      (mode==="nav"&&button.id==="nav")));
  message(mode==="nav"?"已切换地图浏览/源要素识别":"草稿绘制模式："+mode+"（不修改GDB）");
 }catch(ex){message("切换绘制模式失败："+ex.message,true);}
}
$("theme").onclick=()=>{
 const t=document.body.dataset.theme==="light"?"dark":"light";
 document.body.dataset.theme=t;
 try{localStorage.setItem("geoworkspace.lab.theme",t);}catch(_){}
};
$("login").onclick=async()=>{
 try{const data=await api("/api/login",{method:"POST",
      body:JSON.stringify({username:$("username").value,password:$("password").value})});
  $("password").value="";csrf=data.csrf;$("login-panel").hidden=true;
  await coreStatus();if($("path").value.trim())await loadLayers();
 }catch(ex){$("login-message").textContent=ex.message;message(ex.message,true);}
};
$("browse-path").onclick=async()=>{
  if(typeof window.GWPathPicker?.pick!=="function"){message("路径浏览器不可用",true);return;}
  const chosen=await window.GWPathPicker.pick({
   mode:"data",title:"选择本地 GIS 数据源",
   initialPath:"",api
  });
  if(chosen){$("path").value=chosen;await loadLayers().catch(ex=>message(ex.message,true));}
 };
 $("read-layers").onclick=()=>loadLayers().catch(ex=>message(ex.message,true));
$("layer").addEventListener("change",()=>refreshIndexStatus());
$("index-build").onclick=()=>prepareIndex().catch(ex=>message(ex.message,true));
$("index-cancel").onclick=async()=>{
 if(!indexTask)return;
 try{
  await api("/api/tasks/"+encodeURIComponent(indexTask)+"/cancel",
    {method:"POST",body:"{}"});
  updateIndexProgress(0,"已发送取消请求，正在释放 C++ GIS 工作进程…");
 }catch(ex){message("取消索引失败："+ex.message,true);}
};
$("add-source").onclick=async()=>{
 try{
  const layer=$("layer").value;if(!layer)throw Error("请选择空间图层");
  plainMessage("C++ 正在注册空间数据源…");
  const item=await api("/api/gis-v2/register",{method:"POST",body:JSON.stringify({
   path:$("path").value.trim(),layer})});
  addMapSource(item);
 }catch(ex){message("MVT连接失败："+ex.message,true);}
};
$("fit").onclick=()=>{if(currentBounds&&map)map.fitBounds(
 [[currentBounds[0],currentBounds[1]],[currentBounds[2],currentBounds[3]]],
 {padding:68,maxZoom:17,duration:0});
};
$("nav").onclick=()=>setDrawMode("nav");
document.querySelectorAll("[data-draw]").forEach(b=>b.onclick=()=>setDrawMode(b.dataset.draw));
$("clear-draw").onclick=()=>{if(draw){draw.clear();message("已清空临时草稿，原始GDB未修改");}};
try{document.body.dataset.theme=localStorage.getItem("geoworkspace.lab.theme")||"light";}catch(_){}
geoMap();
session().then(ok=>{if(ok&&$("path").value.trim())loadLayers().catch(ex=>message(ex.message,true));});
})();

