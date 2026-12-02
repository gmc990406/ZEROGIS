/* GeoWorkspace viewport streaming v0.9
   Stable tile coverage per zoom: pan never clears or redraws the existing vector layer.
   Bounded background workers perform HTTP/JSON parsing; Leaflet Canvas painting stays
   time-sliced on the UI thread to preserve feature hit testing and GIS interactions. */
(()=>{
"use strict";
const S=()=>window.GeoWorkspace?.state;
const layerShown=layer=>window.GeoWorkspace?.layerShown?.(layer)??layer.visible;
const currentDoc=()=>window.GWDocuments?.activeId||"default";
const WORKERS=2,PARALLEL_GDAL_REQUESTS=2,PAGE=250,GRID=3,MAX_PAGE=4096,
 FRAME_SLICE=640,DEBOUNCE=170,MAX_RENDER_BACKLOG=1536,COALESCE_DELAY=125,COMMIT_PAUSE=90;
const percentBatch=l=>Number.isFinite(l.sourceCount)&&l.sourceCount>0?Math.max(1,Math.ceil(l.sourceCount*.01)):PAGE;
// Per-page transport bound only; no global total feature or page limit.
 const requestSize=l=>Math.min(512,MAX_PAGE,percentBatch(l));
let timer=null,current=null,ready=false,lastMessage="",serial=0,nextWorkerJob=0;
 const newEpoch=()=>("v"+Date.now().toString(36)+Math.random().toString(36).slice(2,14)+(++serial).toString(36));
const pool=[];
let poolDisabled=false;
function getStatus(){
 let elem=document.getElementById("gw-viewport-status");
 if(!elem){elem=document.createElement("span");elem.id="gw-viewport-status";elem.className="gw-viewport-status";
  document.getElementById("status-features")?.after(elem);}
 return elem;
}
function hud(){
 const stage=document.getElementById("map-stage");if(!stage||typeof stage.querySelector!=="function")return null;
 let root=stage.querySelector("#gw-map-stream-hud");
 if(root)return root;
 root=document.createElement("div");root.id="gw-map-stream-hud";
 root.className="gw-map-stream-hud";root.hidden=true;
 root.setAttribute("role","status");root.setAttribute("aria-live","off");
 root.innerHTML='<span class="gw-map-work-dot" aria-hidden="true"></span>'+
  '<span class="gw-map-work-label"></span>'+
  '<button type="button" data-gw-stream-action="toggle" aria-label="暂停地图后台读取">暂停</button>'+
  '<button type="button" data-gw-stream-action="retry" aria-label="重新读取失败的地图区域" hidden>重试</button>';
 root.addEventListener("click",event=>{
  const button=event.target.closest("[data-gw-stream-action]");if(!button)return;
  if(button.dataset.gwStreamAction==="toggle")togglePaused();
  if(button.dataset.gwStreamAction==="retry")retryFailed();
 });
 stage.append(root);
 window.GWUI?.bind?.(root);
 return root;
}
function refreshHud(ctx){
 const root=hud();if(!root)return;
 if(!ctx||!active(ctx)){root.hidden=true;return;}
 const outstanding=ctx.queue.length+ctx.active;
 const processing=outstanding>0||ctx.queuedFeatures>0;
 root.hidden=!processing&&!ctx.incomplete&&!ctx.paused;
 if(root.hidden)return;
 root.classList.toggle("is-paused",ctx.paused);
 root.classList.toggle("is-error",ctx.incomplete&&!processing);
 root.classList.toggle("is-working",!ctx.paused&&processing);
 root.querySelector(".gw-map-work-label").textContent=ctx.paused?
  "后台加载已暂停 · 保留已绘制要素":
  ctx.incomplete&&!processing?
  "部分范围加载失败 · 可重试":
  "后台绘制 "+ctx.drawn.toLocaleString()+" 条 · 待处理 "+outstanding+" 批";
 const toggle=root.querySelector('[data-gw-stream-action="toggle"]');
 toggle.textContent=ctx.paused?"继续":"暂停";
 toggle.setAttribute("aria-label",ctx.paused?"继续地图后台读取":"暂停地图后台读取");
 root.querySelector('[data-gw-stream-action="retry"]').hidden=!ctx.incomplete||processing;
}
function togglePaused(){
 const ctx=current;if(!active(ctx))return false;
 ctx.paused=!ctx.paused;
 if(!ctx.paused)pump(ctx);
 updateCounts(ctx);
 return ctx.paused;
}
function retryFailed(){
 const ctx=current,box=viewportBounds();
 if(!active(ctx)||!box||!ctx.failedTiles.size)return false;
 ctx.failedTiles.clear();ctx.incomplete=false;ctx.error="";
 ctx.paused=false;ctx.finished=false;
 ctx.layers.forEach((layer,i)=>tileJobs(ctx,box,layer,i));
 pump(ctx);updateCounts(ctx);
 return true;
}
function status(msg,busy=false){
 lastMessage=msg;const el=getStatus();el.textContent=msg;el.classList.toggle("busy",busy);el.title=msg;
}
function active(ctx){return current===ctx&&!ctx.cancelled&&currentDoc()===ctx.doc;}
function stop(){
 if(timer!==null){clearTimeout(timer);timer=null;}
 const ctx=current;current=null;if(!ctx)return;
 ctx.cancelled=true;ctx.queue.length=0;ctx.packets.length=0;
 if(ctx.drawTimer!==null){clearTimeout(ctx.drawTimer);ctx.drawTimer=null;}
 for(const ctrl of ctx.controllers)ctrl.abort();
 if(ctx.epoch&&S()?.csrf&&typeof fetch==="function"){
  void fetch("/api/fs/cancel",{method:"POST",credentials:"same-origin",keepalive:true,
   headers:{"Content-Type":"application/json","X-CSRF-Token":S().csrf},
   body:JSON.stringify({epoch:ctx.epoch})}).catch(()=>{});
 }
 ctx.controllers.clear();
 if(ctx.raf!==null)cancelAnimationFrame(ctx.raf);
 const node=document.getElementById("gw-map-stream-hud");
 if(node)node.hidden=true;
}
function schedule(){
 const s=S(),zoom=s?.map?.getZoom(),doc=currentDoc();
 // Same zoom and document: finish previous reads; only queue uncovered tiles.
 if(current&&(current.zoom!==zoom||current.doc!==doc))stop();
 if(timer!==null)clearTimeout(timer);
 timer=setTimeout(refresh,DEBOUNCE);
}
function viewportBounds(){
 const b=S()?.map?.getBounds();if(!b)return null;
 const w=Math.max(-180,b.getWest()),e=Math.min(180,b.getEast()),
       s=Math.max(-90,b.getSouth()),n=Math.min(90,b.getNorth());
 if(![w,s,e,n].every(Number.isFinite)||e<=w||n<=s)return null;
 return [w,s,e,n].map(x=>+x.toFixed(8));
}
function prepareLayer(layer,zoom){
 if(layer._gwStreamZoom===zoom&&layer._gwCovered instanceof Set&&layer._gwCell)return;
 const group=S().geo.get(layer.id);
 if(group&&typeof group.clearLayers==="function")group.clearLayers();
 else{layer.features=[];window.GeoWorkspace?.attach?.(layer);}
 layer.features=[];layer.loadedCount=0;layer.possiblyMore=true;
 layer._gwAdaptiveLimit=null;
 layer._gwTileGroups=new Map();layer._gwTileFeatures=new Map();
 layer.streamReady=false;layer._gwStreamZoom=zoom;
 layer._gwCovered=new Set();layer._gwCell=null;
}
function tileJobs(ctx,box,layer,index){
 const [w,s,e,n]=box;
 if(!layer._gwCell){
  layer._gwCell={dx:Math.max(.000000001,(e-w)/GRID),dy:Math.max(.000000001,(n-s)/GRID)};
 }
 const {dx,dy}=layer._gwCell,cx=(w+e)/2,cy=(s+n)/2;
 const x0=Math.floor((w+180)/dx),x1=Math.floor((e+180-1e-10)/dx),
       y0=Math.floor((s+90)/dy),y1=Math.floor((n+90-1e-10)/dy);
 let added=0;
 for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){
  const tile=x+":"+y,rootKey=layer.id+"|"+tile;
  if(layer._gwCovered.has(tile)||ctx.pendingTiles.has(rootKey)||ctx.failedTiles.has(rootKey))continue;
  const l=Math.max(-180,-180+x*dx-dx*.004),r=Math.min(180,-180+(x+1)*dx+dx*.004);
  const b=Math.max(-90,-90+y*dy-dy*.004),t=Math.min(90,-90+(y+1)*dy+dy*.004);
  if(!(l<r&&b<t))continue;
  ctx.pendingTiles.add(rootKey);ctx.tileOpen.set(rootKey,1);
  ctx.queue.push({layer,box:[l,b,r,t],after:null,depth:0,rootKey,tile,
   priority:Math.pow((l+r)/2-cx,2)/(dx*dx)+Math.pow((b+t)/2-cy,2)/(dy*dy)+index*.001});
  added++;
 }
 return added;
}
function evictDistantTiles(ctx,box){
 // Keep only the current viewport plus a one-viewport navigation margin.
 // This is a *resident-cache* policy, never a maximum amount of data that
 // may be queried; returning to a region loads its source features again.
 const [w,s,e,n]=box,marginX=e-w,marginY=n-s;
 for(const layer of ctx.layers){
  const group=S()?.geo?.get(layer.id),cell=layer._gwCell,tiles=layer._gwTileGroups;
  const stored=layer._gwTileFeatures;
  if(!cell||!(tiles instanceof Map)||!(stored instanceof Map))continue;
  let evicted=false;
  for(const [tile,bucket] of tiles){
   const [tx,ty]=tile.split(":").map(Number);
   const left=-180+tx*cell.dx,right=left+cell.dx;
   const bottom=-90+ty*cell.dy,top=bottom+cell.dy;
   if(right>=w-marginX&&left<=e+marginX&&top>=s-marginY&&bottom<=n+marginY)continue;
   group?.removeLayer?.(bucket);
   tiles.delete(tile);stored.delete(tile);
   layer._gwCovered?.delete(tile);
   ctx.failedTiles.delete(layer.id+"|"+tile);
   evicted=true;
  }
  if(evicted){
   const preview=[];for(const batch of stored.values())preview.push(...batch);
   layer.features=preview;layer.loadedCount=preview.length;
   ctx.seen.set(layer.id,new Set(preview.map(f=>String(f.id))));
  }
 }
}
function ensureWorkers(){
 if(poolDisabled||pool.length||typeof Worker==="undefined")return;
 try{
  for(let i=0;i<WORKERS;i++){
   const worker=new Worker("/viewport-worker-v09.js",{name:"GeoWorkspace GIS "+(i+1)});
   pool.push({worker,busy:false,failed:false});
  }
 }catch(error){
  window.GWDiagnostics?.emit?.("web.gis","ERROR","VIEWPORT_WORKER_INIT_FAILED",String(error?.message||error));
  poolDisabled=true;for(const slot of pool)slot.worker.terminate();pool.length=0;
 }
}
function pageFromWorker(job,ctrl){
 const payload={path:job.layer.sourcePath,layer:job.layer.sourceLayer,
  bbox:job.box,limit:job.limit||Math.min(requestSize(job.layer),job.layer._gwAdaptiveLimit||MAX_PAGE),after:job.after,epoch:job.epoch};
 ensureWorkers();
 const slot=!job.noWorker&&pool.find(s=>!s.busy&&!s.failed);
 if(!slot)return window.GWSystem.api("/api/fs/viewport",{method:"POST",signal:ctrl.signal,data:payload});
 slot.busy=true;
 const id=++nextWorkerJob;
 return new Promise((resolve,reject)=>{
  function clean(){
   slot.busy=false;slot.worker.removeEventListener("message",onMessage);
   slot.worker.removeEventListener("error",onError);
   ctrl.signal.removeEventListener("abort",onAbort);
  }
  function onMessage(e){
   if(e.data?.id!==id)return;
   clean();
   if(e.data.type==="result")resolve(e.data.data);
   else{if(e.data.status===401)window.location?.reload?.();
    const error=new Error(e.data.message||"GIS工作线程失败");
    if(e.data.aborted||e.data.status===409)error.name="AbortError";reject(error);}
  }
  function onError(e){
   clean();slot.failed=true;poolDisabled=true;
   window.GWDiagnostics?.emit?.("web.gis","ERROR","VIEWPORT_WORKER_ERROR",String(e?.message||"GIS工作线程异常"));
   const error=new Error("GIS工作线程异常");reject(error);
  }
  function onAbort(){slot.worker.postMessage({type:"cancel",id});}
  slot.worker.addEventListener("message",onMessage);
  slot.worker.addEventListener("error",onError);
  ctrl.signal.addEventListener("abort",onAbort,{once:true});
  try{slot.worker.postMessage({type:"read",id,payload,csrf:S()?.csrf||""});}
  catch(e){clean();slot.failed=true;reject(new Error("GIS工作线程异常："+e.message));}
  if(ctrl.signal.aborted)onAbort();
 });
}
function updateCounts(ctx,final=false){
 if(!active(ctx))return;
 final=final||ctx.finished;
 const total=ctx.layers.reduce((v,l)=>v+(l.features?.length||0),0);
 const features=document.getElementById("status-features");
 if(features)features.textContent=S().layers.reduce((n,l)=>n+(l.features?.length||0),0)+" 要素";
 const pending=ctx.queue.length+ctx.active;
 const suffix=ctx.paused?"已暂停后台读取，可继续加载":
  ctx.incomplete?"部分区域读取失败，可能仍有未显示要素":
  final?"当前范围已加载；同级别平移只补充新区域":
  "并行读取中"+(pending?"（待处理 "+pending+" 批）":"");
 status(total.toLocaleString()+" 要素已缓存绘制 · "+suffix,!final&&!ctx.paused);
 refreshHud(ctx);
 if(final){
  for(const layer of ctx.layers){layer.lastViewportKey=ctx.key;
   layer.streamReady=!ctx.incomplete;layer.possiblyMore=ctx.incomplete;}
 }
 const now=performance.now();
 if(final||now-ctx.lastUiRefresh>700){
  ctx.lastUiRefresh=now;
   // GIS worker updates ONLY counts, never the attribute table or inspector.
   window.GeoWorkspace?.updateStreamStatus?.();
 }
}
// Source pages are buffered until a short commit window. They are then
// merged by source/tile into a single Leaflet addData call. This is a
// *bounded micro-batch*, never a single all-GDB commit that freezes the UI.
function queueDraw(ctx,layer,features,tile="legacy"){
 if(!active(ctx)||!features?.length)return;
 const seen=ctx.seen.get(layer.id),unique=[];
 for(const f of features){
  if(seen.has(String(f.id)))continue;
  seen.add(String(f.id));ctx.accepted++;unique.push(f);
 }
 if(unique.length){
  ctx.packets.push({layer,tile,features:unique,at:0});
  ctx.queuedFeatures+=unique.length;
 }
 scheduleCommit(ctx);
}
function scheduleCommit(ctx,immediate=false){
 if(!active(ctx)||!ctx.packets.length||ctx.raf!==null)return;
 if(ctx.drawTimer!==null){
  if(!immediate)return;
  clearTimeout(ctx.drawTimer);ctx.drawTimer=null;
 }
 if(immediate){draw(ctx);return;}
 ctx.drawTimer=setTimeout(()=>{
  ctx.drawTimer=null;draw(ctx);
 },COALESCE_DELAY);
}
function mergedPacket(ctx,maxSize){
 const first=ctx.packets[0];if(!first)return null;
 const features=[];
 for(let i=0;i<ctx.packets.length&&features.length<maxSize;){
  const packet=ctx.packets[i];
  if(packet.layer!==first.layer||packet.tile!==first.tile){i++;continue;}
  const take=Math.min(maxSize-features.length,packet.features.length-packet.at);
  for(let j=0;j<take;j++)features.push(packet.features[packet.at+j]);
  packet.at+=take;
  if(packet.at>=packet.features.length)ctx.packets.splice(i,1);
  else i++;
 }
 ctx.queuedFeatures=Math.max(0,ctx.queuedFeatures-features.length);
 return {layer:first.layer,tile:first.tile,features};
}
function draw(ctx){
 if(!active(ctx)||ctx.raf!==null||!ctx.packets.length)return;
 ctx.raf=requestAnimationFrame(()=>{
  ctx.raf=null;if(!active(ctx))return;
  const deadline=performance.now()+7;
  let commits=0;
  while(ctx.packets.length&&performance.now()<deadline&&commits<2){
   if(commits&&typeof navigator!=="undefined"&&navigator.scheduling?.isInputPending?.())break;
   const capacity=Math.max(32,Math.min(FRAME_SLICE,
    Math.floor(5/(ctx.paintMsPerFeature||.03))));
   const batch=mergedPacket(ctx,capacity);
   if(!batch?.features.length)break;
   if(!S()?.layers.includes(batch.layer))continue;
   try{
    const started=performance.now();
    window.GeoWorkspace.appendStreamBatch(batch.layer,batch.features,batch.tile);
    const ms=performance.now()-started;
    if(ms>0)ctx.paintMsPerFeature=ctx.paintMsPerFeature*.8+
     (ms/Math.max(1,batch.features.length))*.2;
    ctx.drawn+=batch.features.length;
    ctx.commits++;
   }catch(error){
    ctx.incomplete=true;ctx.error=error.message;ctx.queue.length=0;
    for(const ctrl of ctx.controllers)ctrl.abort();break;
   }
   commits++;
  }
  // Leave the next frame free for Leaflet's actual Canvas repaint,
  // and avoid streaming geometry into consecutive layout frames.
  if(ctx.packets.length)
   ctx.drawTimer=setTimeout(()=>{ctx.drawTimer=null;draw(ctx);},COMMIT_PAUSE);
  else if(!ctx.active&&!ctx.queue.length)finish(ctx);
  if(ctx.queuedFeatures<MAX_RENDER_BACKLOG)pump(ctx);
  updateCounts(ctx);
 });
}
function finish(ctx){
 if(!active(ctx)||ctx.packets.length||ctx.active||ctx.queue.length)return;
 ctx.finished=true;updateCounts(ctx,true);
}
function settleTile(ctx,job,spawned=0,failed=false){
 const left=(ctx.tileOpen.get(job.rootKey)||1)+spawned-1;
 if(failed)ctx.failedTiles.add(job.rootKey);
 if(left>0){ctx.tileOpen.set(job.rootKey,left);return;}
 ctx.tileOpen.delete(job.rootKey);ctx.pendingTiles.delete(job.rootKey);
 if(!ctx.failedTiles.has(job.rootKey))job.layer._gwCovered.add(job.tile);
}
function enqueueFollowup(ctx,job,followups){
 for(const item of followups)ctx.queue.push(item);
 settleTile(ctx,job,followups.length,false);
}
async function loadJob(ctx,job){
 const ctrl=new AbortController();ctx.controllers.add(ctrl);ctx.active++;
 try{
  const response=await pageFromWorker({...job,epoch:ctx.epoch},ctrl);
  if(!active(ctx)||ctrl.signal.aborted)return;
  ctx.calls++;queueDraw(ctx,job.layer,response.geojson?.features||[],job.tile);
  if(response.possiblyMore){
   if(response.cursorSupported&&response.nextCursor!==null&&response.nextCursor!==undefined){
    enqueueFollowup(ctx,job,[{...job,after:response.nextCursor,priority:job.priority+1}]);
   }else{
    // No artificial batch/depth cap. Stop only if spatial subdivision loses
    // numeric precision (cannot safely read remaining features).
    const [w,s,e,n]=job.box,mx=(w+e)/2,my=(s+n)/2;
    if(mx<=w||mx>=e||my<=s||my>=n||e-w<1e-10||n-s<1e-10){
     ctx.incomplete=true;ctx.error="数据源缺少稳定FID，当前区域无法继续无损分页";
     settleTile(ctx,job,0,true);
    }else{
     const children=[[w,s,mx,my],[mx,s,e,my],[w,my,mx,n],[mx,my,e,n]];
     enqueueFollowup(ctx,job,children.map(box=>({...job,box,after:null,depth:job.depth+1,priority:job.priority+1})));
    }
   }
  }else settleTile(ctx,job);
 }catch(error){
  if(error.name==="AbortError"||!active(ctx))return;
  const msg=error.message||"GIS读取错误",size=job.limit||Math.min(requestSize(job.layer),job.layer._gwAdaptiveLimit||MAX_PAGE);
  const overloaded=msg.includes("超时")||msg.includes("timed out")||msg.includes("繁忙")||
   msg.includes("504")||msg.includes("503");
  const oversize=msg.includes("单批结果超过")||msg.includes("读取结果超出");
  const attempts=job.retryCount||0;
  if((overloaded||oversize)&&attempts<3){
   // Reduce per-request work on overloaded GDB sources without capping the
   // cumulative visible features at this zoom.
   const reduced=Math.max(64,Math.floor(size/2));
   job.layer._gwAdaptiveLimit=Math.min(job.layer._gwAdaptiveLimit||MAX_PAGE,reduced);
   enqueueFollowup(ctx,job,[{...job,limit:reduced,retryCount:attempts+1,
    priority:job.priority+20*(attempts+1)}]);
  }else if(!job.noWorker&&msg.includes("GIS工作线程")){
   enqueueFollowup(ctx,job,[{...job,noWorker:true,priority:job.priority+1}]);
  }else{ctx.incomplete=true;ctx.error=msg;settleTile(ctx,job,0,true);}
 }finally{
  ctx.controllers.delete(ctrl);ctx.active--;
  if(active(ctx)){
   pump(ctx);
   if(!ctx.active&&!ctx.queue.length&&!ctx.packets.length)finish(ctx);
  }
 }
}
function pump(ctx){
 if(!active(ctx)||ctx.paused)return;
 ctx.queue.sort((a,b)=>a.priority-b.priority);
 while(ctx.active<PARALLEL_GDAL_REQUESTS&&ctx.queue.length&&ctx.queuedFeatures<MAX_RENDER_BACKLOG){
  const job=ctx.queue.shift();
  if(!layerShown(job.layer)||!S()?.layers.includes(job.layer))continue;
  void loadJob(ctx,job);
 }
 if(!ctx.active&&!ctx.queue.length&&!ctx.packets.length)finish(ctx);
}
function refresh(){
 timer=null;
 const s=S(),box=viewportBounds();if(!s?.map||!box)return;
 const zoom=s.map.getZoom(),key=zoom+"|"+box.map(x=>x.toFixed(6)).join(",");
 const layers=s.layers.filter(l=>l.stream&&layerShown(l)&&l.kind!=="table"&&l.kind!=="raster");
 if(!layers.length){stop();status("");return;}
 const same=current&&!current.cancelled&&current.doc===currentDoc()&&current.zoom===zoom&&
  current.layers.length===layers.length&&layers.every(l=>current.layers.includes(l));
 if(same&&current.key===key){
  const ctx=current;ctx.finished=false;
  let queued=0;layers.forEach((layer,i)=>{queued+=tileJobs(ctx,box,layer,i);});
  if(queued)status("同一缩放级别，保留已有要素并增量加载新区域…",true);
  pump(ctx);return;
 }
 stop();
 const ctx={id:++serial,epoch:newEpoch(),doc:currentDoc(),zoom,key,layers,queue:[],packets:[],
  controllers:new Set(),seen:new Map(),pendingTiles:new Set(),failedTiles:new Set(),tileOpen:new Map(),
  active:0,accepted:0,drawn:0,commits:0,drawTimer:null,queuedFeatures:0,paintMsPerFeature:.03,calls:0,raf:null,cancelled:false,paused:false,incomplete:false,
  lastUiRefresh:0,finished:false};
 current=ctx;
 layers.forEach(layer=>prepareLayer(layer,zoom));
 evictDistantTiles(ctx,box);
 layers.forEach((layer,i)=>{
  ctx.seen.set(layer.id,new Set(layer.features.map(f=>String(f.id))));
  ctx.accepted+=layer.features.length;
  tileJobs(ctx,box,layer,i);
 });
 status("GIS读取线程池并行加载视野数据…",true);
 pump(ctx);
}
function onDocumentChanged(){stop();schedule();}
function init(){
 if(ready||!S()?.map)return;ready=true;
 const map=S().map;
 const snapshot=()=>({center:map.getCenter(),zoom:map.getZoom(),size:map.getSize()});
  let last=snapshot();
  map.on("moveend",()=>{
   const now=snapshot();
   // Attribute dock / inspector resizes can emit moveend and shift map center.
   // Resize is not navigation; retain the running GDAL viewport epoch.
   const resized=now.size.x!==last.size.x||now.size.y!==last.size.y;
   const navigated=now.zoom!==last.zoom||
    Math.abs(now.center.lat-last.center.lat)>1e-8||
    Math.abs(now.center.lng-last.center.lng)>1e-8;
   last=now;
   if(!resized&&navigated)schedule();
  });
  map.on("zoomend",()=>{last=snapshot();schedule();});
}
const watcher=setInterval(()=>{if(S()?.map){clearInterval(watcher);init();}},90);
window.GWViewport={schedule,cancel:stop,refresh,onDocumentChanged,
 togglePaused,retryFailed,
 get inFlight(){return current?.active||0;},
 get status(){return lastMessage;},
 get metrics(){return current?{
  generation:current.epoch,drawn:current.drawn,accepted:current.accepted,requests:current.calls,
  active:current.active,queued:current.queue.length,renderQueued:current.packets.length,
  queuedFeatures:current.queuedFeatures,paintMsPerFeature:current.paintMsPerFeature,
  commits:current.commits,coalesceDelayMs:COALESCE_DELAY,
  canvasRedraws:current.layers.reduce((n,l)=>n+(l._gwCanvasPaint?.calls||0),0),
  canvasPaintMs:Math.round(current.layers.reduce((n,l)=>n+(l._gwCanvasPaint?.totalMs||0),0)),
  maxCanvasPaintMs:Math.round(current.layers.reduce((n,l)=>Math.max(n,l._gwCanvasPaint?.maxMs||0),0)*10)/10,
  slowCanvasPaints:current.layers.reduce((n,l)=>n+(l._gwCanvasPaint?.slowFrames||0),0),
  residentFeatures:current.layers.reduce((n,l)=>n+(l.features?.length||0),0),
  renderBackpressure:current.queuedFeatures>=MAX_RENDER_BACKLOG,
  finished:current.finished,incomplete:current.incomplete,paused:current.paused,unlimitedBatches:true,
  zoom:current.zoom,cachedTiles:current.layers.reduce((n,l)=>n+(l._gwCovered?.size||0),0),
  max:null,workers:WORKERS,activeGDALLimit:PARALLEL_GDAL_REQUESTS,backgroundParse:pool.some(s=>!s.failed)
 }:{drawn:0,active:0,finished:false};}
};
})();

