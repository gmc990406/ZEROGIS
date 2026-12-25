/* Native MapLibre renderer with a thin API adapter for existing GIS controls.
   IMPORTANT: Leaflet JS and Leaflet Canvas renderers are never loaded. */
(()=>{"use strict";
const GL=window.maplibregl;if(!GL)throw Error("地图渲染引擎未加载");
const layerShown=layer=>window.GeoWorkspace?.layerShown?.(layer)??layer.visible;
// Keep local tile workers saturated without dispatching stale queued views.
// A small bounded browser cache avoids re-fetching tiles when users pan back.
let seq=0,working=0,statusFrame=0,cacheBytes=0,cacheHits=0;
const queue=[],MAX=6,TILE_CACHE_MAX=48*1024*1024,SOURCE_WRITE_WAIT_MS=120000;
const tileCache=new globalThis.Map(),inflight=new globalThis.Map();
const id=()=>`gl-gw-${++seq}`;
function putTile(url,buffer){
 if(buffer.byteLength>TILE_CACHE_MAX)return;
 const old=tileCache.get(url);
 if(old){cacheBytes-=old.byteLength;tileCache.delete(url);}
 tileCache.set(url,buffer);cacheBytes+=buffer.byteLength;
 while(cacheBytes>TILE_CACHE_MAX){const oldest=tileCache.keys().next().value,oldestBuffer=tileCache.get(oldest);
  cacheBytes-=oldestBuffer.byteLength;tileCache.delete(oldest);}
}
function cachedTile(url){
 const buffer=tileCache.get(url);if(!buffer)return null;
 tileCache.delete(url);tileCache.set(url,buffer);cacheHits++;
 return buffer.slice(0); // Do not transfer/detach the stored copy.
}
function refreshLoadStatus(){
 const st=window.GeoWorkspace?.state,map=st?.map?.raw;
 const label=document.getElementById("status-features");
 if(!label||!map||!st?.layers?.some(l=>l.nativeMvt))return;
 const layers=st.layers.filter(l=>l.nativeMvt&&layerShown(l)),zoom=map.getZoom();
 if(!layers.length){label.textContent="WebGL · 图层已隐藏";return;}
 const busy=inflight.size>0||!map.loaded();
 const failed=st.map.tileFailures?.size>0;
 label.textContent="WebGL "+layers.length+" 图层 · "+zoom.toFixed(1)+"级 · "+(failed?"部分瓦片未加载":busy?"正在加载":"已就绪");
 label.dataset.gwLoading=busy?"true":"false";
}
function scheduleLoadStatus(){
 if(statusFrame)return;
 statusFrame=requestAnimationFrame(()=>{statusFrame=0;refreshLoadStatus();});
}
// Pure placement of a frozen frame. The image center is the saved view center.
function frameHoldTransform(projected,zoomDelta,width,height){
 const scale=2**zoomDelta;
 return {tx:projected.x-width/2,ty:projected.y-height/2,scale};
}
// High-FPS rendering contract (90-120fps): never run synchronous canvas PNG readback
// on zoomstart; rely on MapLibre's native GPU tile retention with zero main-thread stall.
function installFrameHold(){
 return ()=>{};
}
const tileAbort=()=>new DOMException("Cancelled","AbortError");
function forgetTile(entry){
 if(inflight.get(entry.url)===entry)inflight.delete(entry.url);
 if(entry.timer)clearTimeout(entry.timer);
 const index=queue.indexOf(entry);
 if(index>=0)queue.splice(index,1);
}
function finishTile(entry,buffer,error){
 forgetTile(entry);
 for(const waiter of entry.waiters){
  waiter.signal.removeEventListener("abort",waiter.abort);
  if(error)waiter.reject(error);else waiter.resolve({data:buffer.slice(0)});
 }
 entry.waiters.clear();
}
function requestTile(url,signal){
 if(signal.aborted)return Promise.reject(tileAbort());
 const buffer=cachedTile(url);
 if(buffer){scheduleLoadStatus();return Promise.resolve({data:buffer});}
 return new Promise((resolve,reject)=>{
  let entry=inflight.get(url);
  if(!entry){
   entry={url,waiters:new Set(),controller:new AbortController(),failures:0,writeWaitStarted:null,timer:0};
   entry.requestUrl=rasterRequest(url,entry.controller.signal);
   inflight.set(url,entry);queue.push(entry);
  }
  const waiter={signal,resolve,reject,abort:()=>{
   entry.waiters.delete(waiter);reject(tileAbort());
   if(!entry.waiters.size){forgetTile(entry);entry.controller.abort();}
   scheduleLoadStatus();
  }};
  entry.waiters.add(waiter);signal.addEventListener("abort",waiter.abort,{once:true});
  scheduleLoadStatus();pump();
 });
}
async function fetchTile(entry){
 const signal=entry.controller.signal;
 let response;
 try{response=await fetch(entry.requestUrl,{signal,credentials:"same-origin"});}
 catch(error){
  if(signal.aborted)throw tileAbort();
  if(error instanceof TypeError&&entry.failures<2)return {delay:++entry.failures*220};
  throw error;
 }
 if(response.ok)return {buffer:await response.arrayBuffer()};
 const issue=await response.json().catch(()=>({}));
 if(response.status===409&&issue.code==="SOURCE_WRITE_PENDING"){
  entry.writeWaitStarted??=Date.now();
  if(Date.now()-entry.writeWaitStarted<SOURCE_WRITE_WAIT_MS){
   const seconds=Number(response.headers?.get("Retry-After"))||1;
   return {delay:Math.min(2000,Math.max(200,seconds*1000))};
  }
  throw Error("等待来源保存后刷新瓦片超时");
 }
 if([502,503,504].includes(response.status)&&entry.failures<2)return {delay:++entry.failures*220};
 throw Error(issue.error||"MVT HTTP "+response.status);
}
function pump(){
 while(working<MAX&&queue.length){
  const entry=queue.shift();
  if(entry.controller.signal.aborted)continue;
  working++;scheduleLoadStatus();
  fetchTile(entry).then(({buffer,delay})=>{
   if(entry.controller.signal.aborted)return;
   if(delay){
    entry.timer=setTimeout(()=>{
     entry.timer=0;
     if(!entry.controller.signal.aborted){queue.push(entry);pump();}
    },delay);
   }else{
    putTile(entry.url,buffer);finishTile(entry,buffer);
   }
  },error=>finishTile(entry,null,error)).finally(()=>{working--;scheduleLoadStatus();pump();});
 }
}
GL.addProtocol("gw",(p,c)=>{
 const pre="gw://"+location.host;
 if(!p.url.startsWith(pre+"/api/gis-v2/tiles/"))return Promise.reject(Error("非法GIS瓦片URL"));
 if(p.url.includes("gw_empty=1"))return Promise.resolve({data:new ArrayBuffer(0)});
 return requestTile(location.origin+p.url.slice(pre.length),c.signal);
});
GL.addProtocol("gwraster",async(p,c)=>{
 const pre="gwraster://"+location.host;
 if(!p.url.startsWith(pre+"/api/layer-sources/tile/"))throw Error("非法栅格瓦片URL");
 const {data:bytes}=await requestTile(location.origin+p.url.slice(pre.length),c.signal);
 if(c.signal.aborted)throw new DOMException("Cancelled","AbortError");
 const bitmap=await createImageBitmap(new Blob([bytes]));
 if(c.signal.aborted){bitmap.close?.();throw new DOMException("Cancelled","AbortError");}
 return {data:bitmap};
});
function rasterRequest(url,signal){
 if(!url.includes("/api/layer-sources/tile/"))return url;
 const epoch=crypto.randomUUID().replace(/-/g,"");
 signal.addEventListener("abort",()=>{
  const csrf=window.GeoWorkspace?.state?.csrf;
  if(csrf)fetch("/api/fs/cancel",{method:"POST",credentials:"same-origin",
   headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({epoch})}).catch(()=>{});
 },{once:true});
 return url+"?epoch="+epoch;
}
const ll=(a,b)=>Array.isArray(a)?{lat:+a[0],lng:+a[1]}:typeof a==="object"?{lat:+a.lat,lng:+(a.lng??a.lon)}:{lat:+a,lng:+b};
const coords=p=>{const q=ll(p);return [q.lng,q.lat];};
class Bounds{constructor(a,b){this.w=Infinity;this.s=Infinity;this.e=-Infinity;this.n=-Infinity;if(a)this.extend(a);if(b)this.extend(b);}
extend(p){if(p instanceof Bounds){if(p.isValid()){this.extend([p.s,p.w]);this.extend([p.n,p.e]);}return this;}if(p?.getSouthWest){this.extend(p.getSouthWest());this.extend(p.getNorthEast());return this;}
if(Array.isArray(p)&&p.length===2&&Array.isArray(p[0])){this.extend(p[0]);this.extend(p[1]);return this;}
const q=ll(p);if(Number.isFinite(q.lat)&&Number.isFinite(q.lng)){this.w=Math.min(this.w,q.lng);this.e=Math.max(this.e,q.lng);this.s=Math.min(this.s,q.lat);this.n=Math.max(this.n,q.lat);}return this;}
isValid(){return [this.w,this.s,this.e,this.n].every(Number.isFinite);}
getWest(){return this.w;}getEast(){return this.e;}getSouth(){return this.s;}getNorth(){return this.n;}
getSouthWest(){return ll(this.s,this.w);}getNorthEast(){return ll(this.n,this.e);}getCenter(){return ll((this.s+this.n)/2,(this.w+this.e)/2);}
pad(f){if(!this.isValid())return new Bounds();const x=Math.max(.00001,(this.e-this.w)*f),y=Math.max(.00001,(this.n-this.s)*f);return new Bounds([this.s-y,this.w-x],[this.n+y,this.e+x]);}
intersects(b){return this.isValid()&&b.isValid()&&this.w<=b.e&&this.e>=b.w&&this.s<=b.n&&this.n>=b.s;}}
const GEOM_TYPES=new Set(["Point","MultiPoint","LineString","MultiLineString","Polygon","MultiPolygon","GeometryCollection"]);
function features(input){return input?.type==="FeatureCollection"?input.features:input?.type==="Feature"?[input]:GEOM_TYPES.has(input?.type)?[{type:"Feature",properties:{},geometry:input}]:Array.isArray(input)?input:[];}
function getBounds(fs){const out=new Bounds();function walk(c){if(!Array.isArray(c))return;if(c.length>=2&&typeof c[0]==="number"&&typeof c[1]==="number"){out.extend([c[1],c[0]]);return;}c.forEach(walk);}function walkGeom(g){if(!g)return;if(g.type==="GeometryCollection")(g.geometries||[]).forEach(walkGeom);else walk(g.coordinates);}fs.forEach(f=>walkGeom(f?.geometry||(GEOM_TYPES.has(f?.type)?f:null)));return out;}
class Base{constructor(){this.id=id();this.map=null;this._popup="";this.options={};}
addTo(m){if(m instanceof Group)return m.addLayer(this);if(this.map===m)return this;if(this.map)this.remove();this.map=m;m._items.add(this);this._mount();return this;}
remove(){if(!this.map)return this;this._unmount();this.map._items.delete(this);this.map=null;return this;}
_mount(){}_unmount(){}
getBounds(){return new Bounds();}on(){return this;}setStyle(v){this.options={...this.options,...v};return this;}bringToFront(){return this;}
bindPopup(s){this._popup=String(s);return this;}openPopup(){if(this.map&&this._popup){const b=this.getBounds();if(b.isValid())new GL.Popup().setLngLat(coords(b.getCenter())).setHTML(this._popup).addTo(this.map.raw);}return this;}
}
class Geo extends Base{constructor(data=[],options={}){super();this.data=features(data).slice();this.options=options;this.children=[];this._layers=[];this.selected=new Set();this._sourceIds=new globalThis.Map();}
getBounds(){const b=getBounds(this.data);for(const c of this.children)b.extend(c.getBounds());return b;}
addLayer(x){this.children.push(x);if(this.map)x.addTo(this.map);return this;}removeLayer(x){this.children=this.children.filter(v=>v!==x);x.remove();return this;}
clearLayers(){this.data=[];for(const x of this.children)x.remove();this.children=[];this._sync();return this;}
eachLayer(fn){if(this.children.length)this.children.forEach(fn);else this.data.forEach(feature=>fn({feature,setStyle:st=>this.setStyle(st),bringToFront:()=>this.bringToFront()}));}
addData(v){this.data.push(...features(v));this._sync();return this;}
 setData(v){this.data=features(v).slice();this._sync();return this;}
 patchEditorFeature(fid,feature){
  const index=this.data.findIndex(item=>String(item.id)===fid);
  if(index<0&&!feature)return this;
  const source=this.map?.raw.getSource(this.id);
  const oldId=index<0?null:this.data[index].id;
  if(feature){
   if(index<0)this.data.push(feature);else this.data[index]=feature;
   this._sourceIds.set(fid,feature.id);
  }else{this.data.splice(index,1);this._sourceIds.delete(fid);}
  if(typeof source?.updateData==="function"){
   if(!feature)source.updateData({remove:[oldId]});
   else if(index<0)source.updateData({add:[feature]});
   else source.updateData({update:[{id:oldId,newGeometry:feature.geometry}]});
   this._applySelectedStates();
  }else this._sync();
  return this;
 }
setLatLngs(v){const points=v.map(coords);this.data=points.length?[{type:"Feature",properties:{},geometry:this.poly&&points.length>=3?{type:"Polygon",coordinates:[[...points,points[0]]]}:{type:"LineString",coordinates:points}}]:[];this._sync();return this;}
setLatLng(v){this.data=[{type:"Feature",properties:{},geometry:{type:"Point",coordinates:coords(v)}}];this._sync();return this;}
_mount(){this.children.forEach(x=>x.addTo(this.map));this._sync();}
_unmount(){this.children.forEach(x=>x.remove());const m=this.map?.raw;if(!m)return;for(const n of this._layers)if(m.getLayer(n))m.removeLayer(n);this._layers=[];
 window.GWDecor07?.dispose?.(this);if(m.getSource(this.id))m.removeSource(this.id);}
setEditorHidden(ids=[]){
  const next=new Set(ids.map(String)),previous=this.editorHidden;
  if(next.size===(previous?.size||0)&&[...next].every(fid=>previous.has(fid)))return;
  this.editorHidden=next;
  this._sync();
 }
 _rememberSourceIds(visible){this._sourceIds=new globalThis.Map(visible.map(f=>{const k=f?.properties?.__gw_editor_fid!==undefined?f.properties.__gw_editor_fid:f?.id;return [String(k),k];}).filter(([,k])=>k!==undefined&&k!==null));}
 _applySelectedStates(){const m=this.map?.raw;if(!m?.getSource(this.id))return;
  for(const id of this.selected){const real=this._sourceIds.get(id);if(real===undefined)continue;
   try{m.setFeatureState({source:this.id,id:real},{selected:true});}catch(_){}}
 }
 _sync(){if(!this.map)return;const m=this.map.raw;this.map._readyDo(()=>{if(this.map?.raw!==m)return;
 const visible=this.editorHidden?.size?this.data.filter(f=>!this.editorHidden.has(String(f.id))):this.data;
  this._rememberSourceIds(visible);
  const data={type:"FeatureCollection",features:visible};
  if(m.getSource(this.id)){m.getSource(this.id).setData(data);this._applySelectedStates();return;}
  const usePromote=visible.some(f=>f?.properties?.__gw_editor_fid!==undefined);
  m.addSource(this.id,usePromote?{type:"geojson",data,promoteId:"__gw_editor_fid"}:{type:"geojson",data});
const o=this.options;
 const highlight=color=>["case",["boolean",["feature-state","selected"],false],"#ffba30",color];
const fillOp=o.fillOpacity??o.opacity??.2,lineOp=o.lineOpacity??o.opacity??.95,circleOp=o.circleOpacity??o.fillOpacity??o.opacity??.2;
const defs=[
 {id:this.id+"-fill",type:"fill",filter:["==",["geometry-type"],"Polygon"],paint:{"fill-color":highlight(o.fillColor||o.color||"#1684b8"),"fill-opacity":fillOp}},
 {id:this.id+"-line",type:"line",filter:["any",["==",["geometry-type"],"LineString"],["==",["geometry-type"],"Polygon"]],paint:{"line-color":highlight(o.color||"#1684b8"),"line-width":o.weight||1.5,"line-opacity":lineOp}},
 {id:this.id+"-circle",type:"circle",filter:["==",["geometry-type"],"Point"],paint:{"circle-color":highlight(o.fillColor||o.color||"#1684b8"),"circle-radius":o.radius||5,"circle-opacity":circleOp}}
 ];for(const layer of defs){m.addLayer({...layer,source:this.id});this._layers.push(layer.id);}
 this._applySelectedStates();
  window.GWDecor07?.apply?.(this._decorLayer||{kind:this.data[0]?.geometry?.type==="Point"?"point":
   this.data[0]?.geometry?.type==="LineString"?"line":"polygon",...this.options},this);
 });}
setStyle(o){super.setStyle(o);const m=this.map?.raw;if(m){const color=this.options.color||"#1684b8";const fill=this.options.fillColor||color;
for(const [suffix,pair] of [["fill",["fill-color",fill]],["line",["line-color",color]],["circle",["circle-color",fill]]])if(m.getLayer(this.id+"-"+suffix))m.setPaintProperty(this.id+"-"+suffix,pair[0],["case",["boolean",["feature-state","selected"],false],"#ffba30",pair[1]]);
const fillOp=this.options.fillOpacity??this.options.opacity??.2,lineOp=this.options.lineOpacity??this.options.opacity??.95,circleOp=this.options.circleOpacity??this.options.fillOpacity??this.options.opacity??.2;
if(m.getLayer(this.id+"-fill"))m.setPaintProperty(this.id+"-fill","fill-opacity",fillOp);
 if(m.getLayer(this.id+"-line")){m.setPaintProperty(this.id+"-line","line-width",this.options.weight??1.5);m.setPaintProperty(this.id+"-line","line-opacity",lineOp);}
 if(m.getLayer(this.id+"-circle")){m.setPaintProperty(this.id+"-circle","circle-radius",this.options.radius??5);m.setPaintProperty(this.id+"-circle","circle-opacity",circleOp);}
 window.GWDecor07?.apply?.(this._decorLayer||{kind:this.data[0]?.geometry?.type==="Point"?"point":
  this.data[0]?.geometry?.type==="LineString"?"line":"polygon",...this.options},this);}
return this;}
select(ids){const next=new Set((ids||[]).map(String)),old=this.selected;this.selected=next;
 const m=this.map?.raw;if(!m?.getSource(this.id))return;
 const mark=(key,flag)=>{const real=this._sourceIds.get(key);if(real===undefined)return;
  try{m.setFeatureState({source:this.id,id:real},{selected:flag});}catch(_){}};
 for(const key of old)if(!next.has(key))mark(key,false);
 for(const key of next)mark(key,true);
 }
 bringToFront(){const m=this.map?.raw;if(m)for(const n of [...this._layers,this.id+"-marker"])if(m.getLayer(n))m.moveLayer(n);return this;}
}
class Group extends Base{constructor(arr=[]){super();this.arr=[...arr];}
addLayer(x){this.arr.push(x);if(this.map)x.addTo(this.map);return this;}removeLayer(x){this.arr=this.arr.filter(v=>v!==x);x.remove();return this;}
clearLayers(){for(const x of this.arr)x.remove();this.arr=[];return this;}
_mount(){this.arr.forEach(x=>x.addTo(this.map));}_unmount(){this.arr.forEach(x=>x.remove());}
eachLayer(fn){this.arr.forEach(fn);}getBounds(){const b=new Bounds();this.arr.forEach(x=>b.extend(x.getBounds()));return b;}
bringToFront(){this.arr.forEach(x=>x.bringToFront());return this;}}
class Native extends Base{constructor(layer,data){super();this.layer=layer;this.source=data;this.id="native-"+layer.id.replace(/[^\w-]/g,"_");this.names=[];this.selected=new Set();this.paintedSelection=new Set();this.paintColor=layer.fillColor||layer.color;this.strokePaintColor=layer.strokeColor||layer.color;this.selectionRefresh=()=>this.paintSelection();}
getBounds(){const b=this.source.layer.bounds;return Array.isArray(b)&&b.length===4?new Bounds([b[1],b[0]],[b[3],b[2]]):new Bounds();}
_tileUrl(src){
 const cnt=Number(src?.layer?.featureCount??this.layer?.sourceCount??this.layer?.count);
 const empty=Number.isFinite(cnt)&&cnt<=0&&!this.layer?.graphicsStorage;
 const base="gw://"+location.host+src.tileTemplate;
 return empty?(base+(base.includes("?")?"&gw_empty=1":"?gw_empty=1")):base;
}
_sourceSpec(src){
 const spec={type:"vector",tiles:[this._tileUrl(src)],minzoom:0,maxzoom:22};
 const b=src?.layer?.bounds;
 if(Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&b[0]<b[2]&&b[1]<b[3]){
  spec.bounds=[Math.max(-180,b[0]),Math.max(-85.0511,b[1]),Math.min(180,b[2]),Math.min(85.0511,b[3])];
 }
 return spec;
}
_mount(){const m=this.map?.raw;this.map?._readyDo(()=>{if(this.map?.raw!==m||m.getSource(this.id))return;const src=this.source;
const spec=this._sourceSpec(src);this._lastTileUrl=spec.tiles[0];
m.addSource(this.id,spec);
const base={source:this.id,"source-layer":"cadastre",minzoom:0};
 const opacity=Number.isFinite(this.layer.opacity)?Math.max(0,Math.min(1,this.layer.opacity)):.2;
 const width=Number.isFinite(this.layer.weight)?Math.max(.25,Math.min(16,this.layer.weight)):1.4;
 const radius=Number.isFinite(this.layer.radius)?Math.max(1,Math.min(30,this.layer.radius)):5.5;
const defs=[];
const highlight=["case",["boolean",["feature-state","selected"],false],"#ffba30",this.paintColor];
const strokeHighlight=["case",["boolean",["feature-state","selected"],false],"#ffba30",this.strokePaintColor||this.paintColor];
if(this.layer.graphicsStorage){
 const geometry=kind=>["==",["geometry-type"],kind];
 defs.push({id:this.id+"-fill",type:"fill",...base,filter:geometry("Polygon"),paint:{"fill-color":highlight,"fill-opacity":opacity}},
  {id:this.id+"-line",type:"line",...base,filter:["in",["geometry-type"],["literal",["LineString","Polygon"]]],paint:{"line-color":strokeHighlight,"line-width":width}},
  {id:this.id+"-circle",type:"circle",...base,filter:geometry("Point"),paint:{"circle-color":highlight,"circle-radius":radius}});
}
else if(src.layer.kind==="polygon")defs.push({id:this.id+"-fill",type:"fill",...base,paint:{"fill-color":highlight,"fill-opacity":opacity}},{id:this.id+"-line",type:"line",...base,paint:{"line-color":strokeHighlight,"line-width":width}});
else if(src.layer.kind==="line")defs.push({id:this.id+"-line",type:"line",...base,paint:{"line-color":strokeHighlight,"line-width":width,"line-opacity":opacity}});
else defs.push({id:this.id+"-circle",type:"circle",...base,paint:{"circle-color":highlight,"circle-radius":radius,"circle-opacity":opacity}});
 for(const d of defs){m.addLayer(d);this.names.push(d.id);}
  this.paintSelection();
  window.GWDecor07?.apply?.(this.layer,this);
  this.editorFilters=new globalThis.Map();if(this.editorHidden?.length)this.setEditorHidden(this.editorHidden);
  });}
_unmount(){const m=this.map?.raw;if(!m)return;
 m.off?.("idle",this.selectionRefresh);this.selectionRefreshBound=false;this.paintedSelection.clear();
 this.map.clearTileFailures?.(this.id);
 for(const n of this.names)if(m.getLayer(n))m.removeLayer(n);this.names=[];
 window.GWDecor07?.dispose?.(this);if(m.getSource(this.id))m.removeSource(this.id);}
bringToFront(){const m=this.map?.raw;if(m){const ordered=[];for(const n of this.names){ordered.push(n);if(n.endsWith("-fill"))ordered.push(this.id+"-pat");}ordered.push(this.id+"-marker");for(const n of ordered)if(m.getLayer(n))m.moveLayer(n);}return this;}
setStyle(o){
 super.setStyle(o);
 const fillCol=o.fillColor??o.color;
 const strokeCol=o.color??o.fillColor;
 if(typeof fillCol==="string")this.layer.color=fillCol;
 if(typeof fillCol==="string"||Array.isArray(fillCol))this.paintColor=fillCol;
 if(typeof strokeCol==="string"||Array.isArray(strokeCol))this.strokePaintColor=strokeCol;
 const fillOp=o.fillOpacity??o.opacity;
 const lineOp=o.opacity??o.fillOpacity;
 if(fillOp!=null&&this.layer.symbolFillOpacity===undefined)this.layer.opacity=fillOp;
 if(typeof o.weight==="number")this.layer.weight=o.weight;
 if(typeof o.radius==="number")this.layer.radius=o.radius;
 const m=this.map?.raw;
 if(m)for(const n of this.names){
  const type=m.getLayer(n)?.type;
  const prop=type==="fill"?"fill-color":type==="line"?"line-color":"circle-color";
  const targetColor=type==="line"?(this.strokePaintColor||this.paintColor):this.paintColor;
  m.setPaintProperty(n,prop,n.endsWith("-overview")?this.layer.color:
    ["case",["boolean",["feature-state","selected"],false],"#ffba30",targetColor]);
  if(type==="fill"&&fillOp!=null)m.setPaintProperty(n,"fill-opacity",fillOp);
  if(type==="line"&&lineOp!=null)m.setPaintProperty(n,"line-opacity",lineOp);
  if(type==="circle"&&!n.endsWith("-overview")&&fillOp!=null)m.setPaintProperty(n,"circle-opacity",fillOp);
  if(type==="line"&&o.weight!=null)m.setPaintProperty(n,"line-width",o.weight);
  if(type==="circle"&&o.radius!=null)m.setPaintProperty(n,"circle-radius",o.radius);
 }
 window.GWDecor07?.apply?.(this.layer,this);
 return this;
}
 updateRegistration(next){
  if(!next||typeof next.tileTemplate!=="string"||!next.id)throw Error("非法原生样式注册结果");
  const active=this.map,raw=active?.raw,previous=this.source;
  const vector=raw?.getSource(this.id);
  const reuse=next.layer.kind===previous.layer.kind&&typeof vector?.setTiles==="function";
  try{
   if(active&&!reuse)this._unmount();
   this.source=next;
   if(active){
    if(reuse){
     active.clearTileFailures?.(this.id);
     const nextTileUrl=this._tileUrl(next);
     if(nextTileUrl!==this._lastTileUrl){this._lastTileUrl=nextTileUrl;vector.setTiles([nextTileUrl]);}
     this.paintSelection(true);
     window.GWDecor07?.apply?.(this.layer,this);
    }else this._mount();
    if(this.selected.size&&typeof raw?.once==="function")
     raw.once("idle",()=>{if(this.map===active&&this.source===next)this.paintSelection(true);});
   }
  }catch(error){
   this.source=previous;
   if(active)try{
    if(reuse)vector.setTiles(["gw://"+location.host+previous.tileTemplate]);else this._mount();
   }catch(restoreError){window.GWDiagnostics?.emit?.("web.gis","ERROR","WEBGL_SOURCE_RESTORE_FAILED",restoreError.message);}
   throw error;
  }
  return this;
 }
 select(ids){this.selected=ids instanceof Set?ids:new Set((ids||[]).map(String));this.paintSelection();}
 paintSelection(force=false){
  const m=this.map?.raw;if(!m?.getSource(this.id))return;
  const visibleOnly=this.selected.size>4000&&typeof m.querySourceFeatures==="function";
  if(visibleOnly&&!this.selectionRefreshBound){
   m.on("idle",this.selectionRefresh);this.selectionRefreshBound=true;
  }else if(!visibleOnly&&this.selectionRefreshBound){
   m.off("idle",this.selectionRefresh);this.selectionRefreshBound=false;
  }
  const ids=visibleOnly?(m.querySourceFeatures(this.id,{sourceLayer:"cadastre"})||[]).map(feature=>String(feature.id))
   .filter(fid=>this.selected.has(fid)):this.selected;
  const next=new Set([...ids].filter(fid=>/^\d+$/.test(fid)&&Number.isSafeInteger(Number(fid))));
  const paint=(fid,selected)=>m.setFeatureState({source:this.id,sourceLayer:"cadastre",id:Number(fid)},{selected});
  for(const fid of this.paintedSelection)if(!next.has(fid))paint(fid,false);
  for(const fid of next)if(force||!this.paintedSelection.has(fid))paint(fid,true);
  this.paintedSelection=next;
 }
 setEditorHidden(ids=[]){
  this.editorHidden=[...ids];const m=this.map?.raw;if(!m)return;
  if(!this.editorFilters)this.editorFilters=new globalThis.Map();
  const names=[...this.names,this.id+"-marker"].filter(n=>m.getLayer(n));
  for(const name of names){const previous=this.editorFilters.get(name),live=m.getFilter(name)||null;
   const base=previous&&JSON.stringify(live)===JSON.stringify(previous.applied)?previous.base:live;
   const numeric=ids.filter(x=>/^\d+$/.test(String(x))&&Number.isSafeInteger(Number(x))).map(Number);
   const excluded=["!",["in",["id"],["literal",numeric]]];
   const applied=numeric.length?(base?["all",base,excluded]:excluded):base;
   if(JSON.stringify(live)!==JSON.stringify(applied))m.setFilter(name,applied);
    this.editorFilters.set(name,{base,applied});
  }
 }
 eachLayer(){}}
class ServiceTiles extends Base{
 constructor(url,options={}){super();this.url=url;this.options=options;}
 getBounds(){return new Bounds(this.options.bounds||[[-85.05112878,-180],[85.05112878,180]]);}
 _mount(){const m=this.map?.raw;this.map?._readyDo(()=>{
  if(this.map?.raw!==m||m.getSource(this.id))return;
  m.addSource(this.id,{type:"raster",tiles:["gwraster://"+location.host+this.url],tileSize:256,...(this.options.bounds?{bounds:[this.options.bounds[0][1],this.options.bounds[0][0],this.options.bounds[1][1],this.options.bounds[1][0]]}:{}),minzoom:this.options.minZoom??0,maxzoom:this.options.maxZoom??22});
  m.addLayer({id:this.id+"-raster",type:"raster",source:this.id,paint:{"raster-opacity":this.options.opacity??1}});
 });}
 _unmount(){const m=this.map?.raw;if(!m)return;if(m.getLayer(this.id+"-raster"))m.removeLayer(this.id+"-raster");if(m.getSource(this.id))m.removeSource(this.id);}
 bringToFront(){const m=this.map?.raw;if(m?.getLayer(this.id+"-raster"))m.moveLayer(this.id+"-raster");return this;}
 setStyle(o){super.setStyle(o);const opacity=o.opacity??o.fillOpacity;if(opacity!=null&&this.map?.raw?.getLayer(this.id+"-raster"))this.map.raw.setPaintProperty(this.id+"-raster","raster-opacity",opacity);return this;}
}
class ImageLayer extends Base{
 constructor(url,bounds,opt={}){super();this.url=url;this.box=new Bounds(bounds);this.options=opt;}
 getBounds(){return this.box;}
 _mount(){const m=this.map?.raw;this.map?._readyDo(()=>{if(this.map?.raw!==m||!this.box.isValid()||m.getSource(this.id))return;
  const b=this.box;
  m.addSource(this.id,{type:"image",url:this.url,coordinates:[[b.w,b.n],[b.e,b.n],[b.e,b.s],[b.w,b.s]]});
  m.addLayer({id:this.id+"-raster",type:"raster",source:this.id,paint:{"raster-opacity":this.options.opacity??1}});
 });}
 _unmount(){const m=this.map?.raw;if(!m)return;if(m.getLayer(this.id+"-raster"))m.removeLayer(this.id+"-raster");if(m.getSource(this.id))m.removeSource(this.id);}
 bringToFront(){const m=this.map?.raw;if(m?.getLayer(this.id+"-raster"))m.moveLayer(this.id+"-raster");return this;}
 setStyle(o){super.setStyle(o);if(o.opacity!=null&&this.map?.raw?.getLayer(this.id+"-raster"))this.map.raw.setPaintProperty(this.id+"-raster","raster-opacity",o.opacity);return this;}
}
class Map{constructor(id,opts={}){this._items=new Set();this._ready=false;this._wait=[];this._identifySerial=0;this.tileFailures=new Set();this.raw=new GL.Map({container:id,style:{version:8,sources:{},layers:[]},center:[118.7735,32.05372],zoom:15,attributionControl:false,maxZoom:22,dragRotate:false,doubleClickZoom:opts.doubleClickZoom!==false,preserveDrawingBuffer:false,fadeDuration:0});
// Desktop GIS responsive wheel zoom (~0.55 zoom/notch vs MapLibre default 1/450 ~0.18/notch).
try{this.raw.scrollZoom?.setWheelZoomRate?.(1/180);this.raw.scrollZoom?.setZoomRate?.(1/90);}catch(_){}
this.dragging={enable:()=>this.raw.dragPan.enable(),disable:()=>this.raw.dragPan.disable()};
this._installDesktopPan();
this.raw.on("load",()=>{this._ready=true;this._wait.splice(0).forEach(fn=>fn());scheduleLoadStatus();});
const failureKey=e=>(e.sourceId||"map")+"|"+(e.tile?.tileID?.key??"source");
this.raw.on("error",e=>{
 if(e.error?.name==="AbortError"||(e.sourceId&&!this.raw.getSource(e.sourceId)))return;
 const msg=e.error?.message||"WebGL 错误";
 this.tileFailures.add(failureKey(e));scheduleLoadStatus();
 const status=document.getElementById("status-msg");
 this.tileFailureMessage="GIS 加载异常："+msg;
 if(status)status.textContent=this.tileFailureMessage;
 window.GWDiagnostics?.emit?.("web.gis","ERROR","WEBGL_TILE_ERROR",msg);
});
this.raw.on("sourcedata",e=>{if(e.tile?.state==="loaded"&&this.tileFailures.delete(failureKey(e)))this.refreshTileFailureStatus();});
let lastView;
this.raw.on("move",()=>{
 const center=this.raw.getCenter(),view=[center.lng,center.lat,this.raw.getZoom()];
 if(lastView?.some((value,index)=>value!==view[index]))this.clearTileFailures();
 lastView=view;
});
for(const event of ["sourcedataloading","sourcedata","idle","zoomend","moveend"])
 this.raw.on(event,scheduleLoadStatus);
this.raw.on("click",e=>this.pick(e));
this.clearHeldFrame=installFrameHold(this.raw);}
_installDesktopPan(){
 const container=this.raw?.getContainer?.();if(!container)return;
 let midDrag=null,spaceActive=false,spaceRestoredDrag=false;
 container.addEventListener("mousedown",e=>{
  if(e.button!==1)return;
  e.preventDefault();
  midDrag={x:e.clientX,y:e.clientY,prevCursor:container.style.cursor};
  container.style.cursor="grabbing";
 });
 window.addEventListener("mousemove",e=>{
  if(!midDrag)return;
  const dx=midDrag.x-e.clientX,dy=midDrag.y-e.clientY;
  midDrag.x=e.clientX;midDrag.y=e.clientY;
  if(dx||dy)this.raw.panBy([dx,dy],{animate:false});
 });
 const endMid=()=>{if(!midDrag)return;container.style.cursor=midDrag.prevCursor||"";midDrag=null;};
 window.addEventListener("mouseup",e=>{if(e.button===1)endMid();});
 window.addEventListener("blur",endMid);
 const isTyping=t=>Boolean(t&&(t.tagName==="INPUT"||t.tagName==="TEXTAREA"||t.tagName==="SELECT"||t.isContentEditable));
 window.addEventListener("keydown",e=>{
  if(e.code!=="Space"||e.repeat||spaceActive||isTyping(e.target))return;
  if(document.querySelector(".gw-modal:not([hidden]),.gw-dialog:not([hidden])"))return;
  spaceActive=true;
  const wasEnabled=Boolean(this.raw.dragPan?.isEnabled?.());
  spaceRestoredDrag=!wasEnabled;
  if(!wasEnabled)this.raw.dragPan?.enable?.();
  container.classList.add("gw-space-pan");
 });
 const endSpace=()=>{
  if(!spaceActive)return;
  spaceActive=false;
  container.classList.remove("gw-space-pan");
  if(spaceRestoredDrag){this.raw.dragPan?.disable?.();spaceRestoredDrag=false;}
 };
 window.addEventListener("keyup",e=>{if(e.code==="Space")endSpace();});
 window.addEventListener("blur",endSpace);
}
clearTileFailures(source){
 if(source){for(const key of this.tileFailures)if(key.startsWith(source+"|"))this.tileFailures.delete(key);}
 else this.tileFailures.clear();
 this.refreshTileFailureStatus();
}
refreshTileFailureStatus(){
 if(!this.tileFailures.size&&this.tileFailureMessage){
  const status=document.getElementById("status-msg");
  if(status?.textContent===this.tileFailureMessage)status.textContent="就绪";
  this.tileFailureMessage=null;
 }
 scheduleLoadStatus();
}
_readyDo(fn){this._ready?fn():this._wait.push(fn);}
async identifyAt(point,lngLat,opts={}){
 const st=window.GeoWorkspace?.state;if(!st||!this.raw)return null;
 const ownerDocument=window.GWDocuments?.activeId,serial=++this._identifySerial;
 const scope=opts.scope??window.GWSystem?.identifyScope??"top_down_stop_at_first";
 const requestedLayerId=String(opts.layerId??window.GWSystem?.identifyLayerId??"").trim();
 const requireTool=!opts.fromScopeChange;
 const isCurrent=()=>this._identifySerial===serial&&window.GWDocuments?.activeId===ownerDocument&&(!requireTool||window.GWInteraction?.activeTool==="identify");
 const visibleLayers=(st.layers||[]).filter(l=>l&&layerShown(l)&&l.kind!=="raster"&&l.kind!=="table");
 const targetLayers=scope==="layer"?visibleLayers.filter(l=>String(l.id)===requestedLayerId):visibleLayers;
 const nativeItems=[...this._items].filter(x=>x instanceof Native&&x.layer?.visible);
 const sourceMap=new globalThis.Map(),allQueryLayers=[],layerOrder=new globalThis.Map();
 targetLayers.forEach((layer,idx)=>{
  layerOrder.set(String(layer.id),idx);
  const renderer=st.geo?.get?.(layer.id)||nativeItems.find(x=>x.layer===layer);
  if(!renderer||renderer.map!==this)return;
  if(renderer instanceof Native){
   const qNames=[...new Set([...renderer.names.filter(n=>!n.endsWith("-overview")),renderer.id+"-marker"])].filter(n=>this.raw.getLayer(n));
   if(qNames.length){sourceMap.set(renderer.id,{layer,renderer,kind:"native"});allQueryLayers.push(...qNames);}
  }else if(renderer instanceof Geo&&renderer.data.length){
   const qNames=[...new Set([...renderer._layers,renderer.id+"-marker"])].filter(n=>this.raw.getLayer(n));
   if(qNames.length){sourceMap.set(renderer.id,{layer,renderer,kind:"geo"});allQueryLayers.push(...qNames);}
  }
 });
 const queryLayers=[...new Set(allQueryLayers)];
 const queryPt=point||(lngLat?this.raw.project(coords(lngLat)):null);
 const exactHits=queryLayers.length&&queryPt?(this.raw.queryRenderedFeatures(queryPt,{layers:queryLayers})||[]):[];
 const tolHits=queryLayers.length&&queryPt&&typeof queryPt.x==="number"?(this.raw.queryRenderedFeatures([[queryPt.x-6,queryPt.y-6],[queryPt.x+6,queryPt.y+6]],{layers:queryLayers})||[]):[];
 const dedup=new globalThis.Map(),ordered=[];
 for(const [rawList,isExact] of [[exactHits,true],[tolHits,false]]){
  for(const h of rawList){
   const src=sourceMap.get(h.source);if(!src)continue;
   const fid=h.id!=null?h.id:JSON.stringify(h.properties||{});
   const key=String(src.layer.id)+"|"+String(fid);
   if(dedup.has(key))continue;
   const item={layer:src.layer,renderer:src.renderer,kind:src.kind,rawHit:h,fid:h.id,isExact};
   dedup.set(key,item);ordered.push(item);
  }
 }
 let chosen=ordered;
 if(scope==="top_down_stop_at_first"&&ordered.length){
  const firstLayerId=String(ordered[0].layer.id);
  chosen=ordered.filter(x=>String(x.layer.id)===firstLayerId);
 }else if(ordered.length>1){
  chosen=[...ordered].sort((a,b)=>{
   const la=layerOrder.get(String(a.layer.id))??9999,lb=layerOrder.get(String(b.layer.id))??9999;
   if(la!==lb)return la-lb;
   if(a.isExact!==b.isExact)return a.isExact?-1:1;
   return 0;
  });
 }
 const hydrated=await Promise.all(chosen.map(async item=>{
  if(item.kind==="geo"){
   const h=item.rawHit,group=item.renderer;
   const f=group.data.find(x=>String(x.id)===String(h.id))||group.data.find(x=>JSON.stringify(x.properties||{})===JSON.stringify(h.properties||{}))||{type:"Feature",id:h.id??null,properties:h.properties||{},geometry:h.geometry||null};
   return {layer:item.layer,feature:f,isExact:item.isExact,sourceKind:"geo"};
  }
  const fid=item.fid;
  try{
   const v=await window.GWSystem.api("/api/gis-v2/features/"+item.renderer.source.id+"/"+encodeURIComponent(String(fid)));
   return {layer:item.layer,feature:{type:"Feature",id:Number(fid),properties:v.properties||{},geometry:v.geometry||null},isExact:item.isExact,sourceKind:"native"};
  }catch(_){
   return {layer:item.layer,feature:{type:"Feature",id:Number(fid),properties:item.rawHit.properties||{"原始FID":Number(fid)},geometry:item.rawHit.geometry||null},isExact:item.isExact,sourceKind:"native"};
  }
 }));
 if(!isCurrent())return null;
 const resolved=hydrated.filter(Boolean);
 window.GWSystem?.showIdentifySnapshot?.({latlng:lngLat,point:queryPt,scope,layerId:requestedLayerId,hits:resolved,fromScopeChange:Boolean(opts.fromScopeChange)});
 return resolved;
}
async pick(e){if(window.GWSystem?.wasBoxGesture?.())return;
 if(window.GWEditor?.pickOverlay?.(e,window.GWInteraction?.activeTool))return;const ownerDocument=window.GWDocuments?.activeId,tool=window.GWInteraction?.activeTool;if(!["select","selectbox","identify","measurefeature","editor-vertices"].includes(tool))return;
if(tool==="identify"){const res=await this.identifyAt(e.point,ll(e.lngLat.lat,e.lngLat.lng));if(res?.length)e.gwHit=true;return;}
const active=[...this._items].filter(x=>x instanceof Native&&x.layer.visible&&(window.GWSystem?.selectionAcceptsLayer?.(x.layer)??true)),names=active.flatMap(x=>x.names.filter(n=>!n.endsWith("-overview")&&this.raw.getLayer(n)));if(!names.length){this.pickLocal(e,tool);return;}
const qLayers=[...new Set([...names,...active.map(x=>x.id+"-marker")])].filter(n=>this.raw.getLayer(n));let hits=this.raw.queryRenderedFeatures(e.point,{layers:qLayers});if(!hits.length&&e.point&&typeof e.point.x==="number")hits=this.raw.queryRenderedFeatures([[e.point.x-6,e.point.y-6],[e.point.x+6,e.point.y+6]],{layers:qLayers});if(!hits.length){this.pickLocal(e,tool);return;}
const h=hits[0],item=active.find(x=>x.id===h.source),fid=h.id;if(!item||fid==null)return;e.gwHit=true;
try{
if(tool==="measurefeature"){
 if(!item.map||window.GWInteraction?.activeTool!==tool||window.GWDocuments?.activeId!==ownerDocument||!window.GeoWorkspace?.state?.layers?.includes(item.layer))return;
 window.GWSystem.measureFeature(item.layer,{type:"Feature",id:Number(fid)},{token:item.source.id,fid:Number(fid),lngLat:e.lngLat,point:e.point});return;
}
if(tool==="editor-vertices"){await window.GWEditor?.nodePick?.(item.layer,String(fid));return;}
 const v=await window.GWSystem.api("/api/gis-v2/features/"+item.source.id+"/"+encodeURIComponent(String(fid)));
if(!item.map||window.GWInteraction?.activeTool!==tool||window.GWDocuments?.activeId!==ownerDocument||!window.GeoWorkspace?.state?.layers?.includes(item.layer))return;
const f={type:"Feature",id:Number(fid),properties:v.properties||{},geometry:v.geometry};
if(["select","selectbox"].includes(tool))window.GWSystem.selectFeature(item.layer,f,e.originalEvent);else window.GWSystem.identifyFeature(item.layer,f,ll(e.lngLat.lat,e.lngLat.lng));
}catch(err){window.GeoWorkspace?.toast?.("原始 FID 查询失败："+err.message,true);}}
pickLocal(e,tool){
 const st=window.GeoWorkspace?.state;if(!st)return;
 const entries=[...st.geo.entries()].filter(([lid,g])=>g instanceof Geo&&g.map===this&&g.data.length&&st.layers.some(l=>l.id===lid&&l.visible&&(!["select","selectbox"].includes(tool)||(window.GWSystem?.selectionAcceptsLayer?.(l)??true))));
 const names=entries.flatMap(([,g])=>g._layers.filter(x=>this.raw.getLayer(x)));
 if(!names.length){if(tool==="measurefeature")window.GWMapTools?.clearFeature?.();return;}
 const qLayers=[...new Set([...names,...entries.map(([,g])=>g.id+"-marker")])].filter(n=>this.raw.getLayer(n));let hits=this.raw.queryRenderedFeatures(e.point,{layers:qLayers});if(!hits.length&&e.point&&typeof e.point.x==="number")hits=this.raw.queryRenderedFeatures([[e.point.x-6,e.point.y-6],[e.point.x+6,e.point.y+6]],{layers:qLayers});if(!hits.length){if(tool==="measurefeature")window.GWMapTools?.clearFeature?.();return;}
 const h=hits[0],entry=entries.find(([,g])=>g.id===h.source);if(!entry)return;
 const layer=st.layers.find(l=>l.id===entry[0]),group=entry[1];
 const f=group.data.find(x=>String(x.id)===String(h.id))||group.data.find(x=>JSON.stringify(x.properties||{})===JSON.stringify(h.properties||{}));
 if(!layer||!f)return;e.gwHit=true;
 if(["select","selectbox"].includes(tool))window.GWSystem.selectFeature(layer,f,e.originalEvent);
 else if(tool==="identify")window.GWSystem.identifyFeature(layer,f,ll(e.lngLat.lat,e.lngLat.lng));
  else if(tool==="editor-vertices")void window.GWEditor?.nodePick?.(layer,f.id);
 else window.GWSystem.measureFeature(layer,f,{lngLat:e.lngLat,point:e.point});
}
on(name,fn){this.raw.on(name,e=>{const p=e.lngLat||this.raw.getCenter();fn({latlng:ll(p.lat,p.lng),originalEvent:e.originalEvent,gwHit:e.gwHit,point:e.point});});return this;}
setView(p,z){this.raw.jumpTo({center:coords(p),zoom:z??this.raw.getZoom()});return this;}
fitBounds(b,opt={}){const v=b instanceof Bounds?b:new Bounds(b);if(v.isValid())this.raw.fitBounds([[v.w,v.s],[v.e,v.n]],{duration:0,padding:opt.padding||24,maxZoom:opt.maxZoom??17});return this;}
getBounds(){const b=this.raw.getBounds();return new Bounds([b.getSouth(),b.getWest()],[b.getNorth(),b.getEast()]);}
getCenter(){const p=this.raw.getCenter();return ll(p.lat,p.lng);}getZoom(){return this.raw.getZoom();}
setZoom(z){this.raw.jumpTo({zoom:z});return this;}zoomIn(){return this.setZoom(this.getZoom()+1);}zoomOut(){return this.setZoom(this.getZoom()-1);}
getContainer(){return this.raw.getContainer();}getSize(){return {x:this.getContainer().clientWidth,y:this.getContainer().clientHeight};}
invalidateSize(){this.raw.resize();return this;}
latLngToContainerPoint(p){const pt=this.raw.project(coords(p));return {x:pt.x,y:pt.y,distanceTo:q=>Math.hypot(pt.x-q.x,pt.y-q.y)};}
distance(a,b){const p=ll(a),q=ll(b),rad=Math.PI/180,v=Math.sin((q.lat-p.lat)*rad/2)**2+Math.cos(p.lat*rad)*Math.cos(q.lat*rad)*Math.sin((q.lng-p.lng)*rad/2)**2;return 12742000*Math.asin(Math.min(1,Math.sqrt(v)));}
addLayer(l){l?.addTo?.(this);return this;}removeLayer(l){l?.remove();return this;}hasLayer(l){return l?.map===this;}eachLayer(fn){this._items.forEach(fn);}
closePopup(){document.querySelectorAll(".maplibregl-popup").forEach(n=>n.remove());}}
const L={
map:(id,options)=>new Map(id,options),latLng:ll,latLngBounds:(a,b)=>new Bounds(a,b),
geoJSON:(d,o)=>new Geo(d,o),layerGroup:()=>new Group(),featureGroup:arr=>new Group(arr),
polyline:(v=[],o={})=>new Geo([],o).setLatLngs(v),
polygon:(v=[],o={})=>{const g=new Geo([],o);g.poly=true;return g.setLatLngs(v);},
rectangle:(v,o={})=>{const b=new Bounds(v),g=new Geo([],o);g.poly=true;return g.setLatLngs([[b.s,b.w],[b.s,b.e],[b.n,b.e],[b.n,b.w]]);},
circleMarker:(p,o={})=>new Geo([],o).setLatLng(p),marker:(p,o={})=>new Geo([],o).setLatLng(p),
imageOverlay:(url,bounds,opts={})=>new ImageLayer(url,bounds,opts),
canvas:()=>({}),DomEvent:{stopPropagation:e=>e?.stopPropagation?.(),stop:e=>{e?.stopPropagation?.();e?.preventDefault?.();}},
Popup:class{},popup:()=>{let p,html;return {setLatLng(x){p=x;return this;},setContent(x){html=x;return this;},openOn(m){new GL.Popup().setLngLat(coords(p)).setHTML(html).addTo(m.raw);return this;}};}
};
window.L=Object.freeze(L); // Legacy method names only; MapLibre is the sole GIS rendering engine.
window.GWMapLibre=Object.freeze({serviceLayer:(url,options)=>new ServiceTiles(url,options),nativeLayer:(l,v)=>new Native(l,v),get raw(){return window.GeoWorkspace?.state?.map?.raw;},
syncSelection(items){const st=window.GeoWorkspace?.state;if(!st)return;const groups=new globalThis.Map();for(const v of items||[]){if(!groups.has(v.layer.id))groups.set(v.layer.id,[]);groups.get(v.layer.id).push(v.feature.id);}for(const [layerId,x] of st.geo)if(x instanceof Native||x instanceof Geo)x.select(groups.get(layerId)||[]);},
syncLayerSelection(layer,fids){const view=window.GeoWorkspace?.state.geo.get(layer.id);
 if(view instanceof Native)view.select(fids);
 else if(view instanceof Geo)view.select([...fids]);
},
selectBox(bounds){
 const st=window.GeoWorkspace?.state,m=st?.map?.raw;if(!m||!bounds?.isValid())return [];
 const layers=[...st.map._items].filter(x=>x instanceof Native&&x.layer.visible&&(window.GWSystem?.selectionAcceptsLayer?.(x.layer)??true));
  const names=layers.flatMap(x=>x.names.filter(n=>!n.endsWith("-overview")&&m.getLayer(n)));
 if(!names.length)return [];
 const sw=m.project([bounds.getWest(),bounds.getSouth()]),ne=m.project([bounds.getEast(),bounds.getNorth()]);
 const hits=m.queryRenderedFeatures([[Math.min(sw.x,ne.x),Math.min(sw.y,ne.y)],[Math.max(sw.x,ne.x),Math.max(sw.y,ne.y)]],{layers:names});
 const ids=new Set(),out=[];
 for(const h of hits){const item=layers.find(x=>x.id===h.source),fid=h.id;if(!item||fid==null)continue;
  const key=item.layer.id+"|"+fid;if(ids.has(key))continue;ids.add(key);
  out.push({layer:item.layer,feature:{type:"Feature",id:Number(fid),properties:{"原始FID":Number(fid),"选择说明":"当前可见 MVT 要素；原始属性与完整几何按 FID 查询"},geometry:null}});
 }
 return out;
},
identifyAt:(point,lngLat,opts)=>window.GeoWorkspace?.state?.map?.identifyAt?.(point,lngLat,opts),
get activeTiles(){return working;},get queuedTiles(){return queue.length;},get cacheHits(){return cacheHits;},
get cachedTiles(){return tileCache.size;},get cacheBytes(){return cacheBytes;},
refreshStatus:refreshLoadStatus,engine:"MapLibre GL JS 5.24.0",frameHoldTransform});
})();
