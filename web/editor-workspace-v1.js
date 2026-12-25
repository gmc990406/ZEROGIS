/* ZEROGIS editor v1. The C++ core owns drafts/history; this module owns views only.
   All transient tools register with the existing GWInteraction, never a second tool registry. */
(()=>{"use strict";
if(window.GWEditor)return;
const $=id=>document.getElementById(id),g=()=>window.GeoWorkspace,st=()=>g()?.state,doc=()=>window.GWDocuments?.activeId||"default",clone=o=>JSON.parse(JSON.stringify(o)),esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])),uid=()=>crypto.randomUUID().replaceAll("-","");
const PREFIX="gis.ref-editor.",C={undo:PREFIX+"g1-undo",redo:PREFIX+"g1-redo",start:PREFIX+"g1-a1",save:PREFIX+"g1-a2",stop:PREFIX+"g1-a3",select:PREFIX+"g2-a1",selectPoint:PREFIX+"g2-a1.item1",selectBox:PREFIX+"g2-a1.item2",selectPolygon:PREFIX+"g2-a1.item3",attr:PREFIX+"g2-a2",clear:PREFIX+"g2-a3",zoom:PREFIX+"g2-a4",scope:PREFIX+"g2-a5",create:PREFIX+"g3-a1",modify:PREFIX+"g3-a2",delete:PREFIX+"g3-a3",vertices:PREFIX+"g4-a1",reshape:PREFIX+"g4-a2",merge:PREFIX+"g4-a3",split:PREFIX+"g4-a4",replace:PREFIX+"g4-a5",move:PREFIX+"g5-a1",moveTo:PREFIX+"g5-a2",align:PREFIX+"g5-a3",rotate:PREFIX+"g5-a4",scale:PREFIX+"g5-a5",transform:PREFIX+"g5-a6",snap:PREFIX+"g6-a1"};
const entries=new Map();let busy=false,applyingSketch=false,sketch=null,pending=null,contextEntry=null,contextMode="summary",activeDialog=null,dialogReturn=null,chain=Promise.resolve(),contextObserver=null;
const editingMaps=new Set(),stoppingMaps=new Set(),joinFailures=new Map();let activeCell=null;const joiningMaps=new Map();let reportTimer=0,reportWanted=false;
const endedSources=new Map();
const allEntries=()=>[...new Set(entries.values())];
 const mapEntries=(documentId=doc())=>allEntries().filter(e=>[...e.bindings.values()].some(b=>b.documentId===documentId));
const sourceKey=l=>(window.GWDocuments?.sourceIdentity?.(l?.sourcePath)||String(l?.sourcePath||"").toLocaleLowerCase())+"|"+String(l?.sourceLayer||"");
const entryFor=l=>l&&!endedSources.get(doc())?.has(sourceKey(l))?entries.get(sourceKey(l)):null;
const currentLayer=()=>st()?.layer||window.GWAttributeTable?.activeLayer?.();
const activeEntry=()=>entryFor(currentLayer())||entryFor(window.GWAttributeTable?.activeLayer?.())||mapEntries()[0];
const views=entry=>{const out=new Map();for(const b of entry.bindings.values())for(const v of window.GWDocuments?.sourceViews?.(b.sourcePath||entry.session.path,b.sourceLayer||entry.session.layer)||[])out.set(v.documentId+"|"+v.layer.id,v);return [...out.values()];};
const layerViews=entry=>(st()?.layers||[]).filter(l=>entryFor(l)===entry);
 const layerIsVisible=l=>Boolean(l&&st()?.layers.includes(l)&&(g()?.layerShown?.(l)??l.visible!==false));
 const shownViews=entry=>layerViews(entry).filter(layerIsVisible);
const selectedIDs=l=>{const a=window.GWAttributeTable;if(a?.activeLayer?.()?.id===l?.id){const ids=a.getSelected?.()||[];if(ids.length)return ids.map(String);}return [...new Set((window.GWSystem?.selected||[]).filter(x=>x.layer?.id===l?.id).map(x=>String(x.feature.id)))];};
const say=(text,error=false)=>g()?.toast?.(text,error);
async function api(route,data={},options={}){return window.GWSystem.api("/api/edit/"+route,{method:"POST",data,...options});}
function payload(e,data={}){return {sessionId:e.session.id,revision:e.session.revision,...data};}
function accept(e,result){if(result.session)e.session=result.session;return result;}
function queue(fn,{reportError=true}={}){const result=chain.then(async()=>{busy=true;paintButtons();try{return await fn();}catch(error){if(reportError)say(error.message||"编辑操作失败",true);throw error;}finally{busy=false;paintButtons();if(reportWanted)requestUnavailableReport();}});chain=result.catch(()=>{});return result;}
async function request(e,route,data={}){const result=await api(route,payload(e,data));return accept(e,result);}
function errorHTML(message){return '<div class="gw-editor-error" role="alert">'+esc(message)+'</div>';}
function form(title,body,buttons,command=""){
 window.GWSystem.closeDialog?.();const before=document.activeElement;
 const shell=window.GWSystem.dialog(title,body,buttons.map(b=>({text:b.text,primary:b.primary,run:async event=>{const button=event?.currentTarget;if(button)button.disabled=true;try{return await b.run(shell);}finally{if(button?.isConnected)button.disabled=false;}}})));
 activeDialog=shell;dialogReturn=before;
 if(command)window.GWInteraction?.dialogOpened(command);
 const input=shell.querySelector("input:not([type=checkbox]),select,textarea");setTimeout(()=>input?.focus(),0);
 shell.addEventListener("keydown",event=>{if(event.key==="Enter"&&!event.target.matches("textarea")){const primary=shell.querySelector(".gw-dialog-foot .gw-primary");if(primary&&!primary.disabled){event.preventDefault();primary.click();}}});
 return shell;
}
function closeForm(){openDatePicker?.close();window.GWSystem.closeDialog?.();activeDialog=null;if(dialogReturn?.isConnected)dialogReturn.focus();}
function confirmChoice(title,body,choices,command=""){return new Promise(resolve=>{let done=false;const finish=value=>{if(done)return;done=true;closeForm();resolve(value);};const shell=form(title,body,choices.map(c=>({...c,run:()=>finish(c.value)})),command);const ob=new MutationObserver(()=>{if(!shell.isConnected){ob.disconnect();if(!done){done=true;resolve(null);}}});ob.observe(shell.parentNode,{childList:true});});}
async function loadSnapshot(e){
 const result=await api("snapshot",payload(e));
 if(result.session?.id===e.session.id&&result.session.revision>=e.session.revision&&entries.get(e.key)===e){
  accept(e,result);e.snapshot=result;
  for(const view of views(e))window.GWB3TableUI?.adoptEditorSnapshot?.(view.layer,result,view.documentId);
 }
 return result;
}
 async function changed(e,invalidate=true){await loadSnapshot(e);await loadOverlay(e);if(invalidate)for(const v of views(e))window.GWAttributeTable?.invalidateSource?.(v.layer.sourcePath,v.layer.sourceLayer);renderContext();paintButtons();window.GWEditorAttributes?.onEditorChanged?.();}
function scheduleGeometryDetails(e){
 clearTimeout(e.detailsTimer);
 e.detailsTimer=setTimeout(async()=>{
  if(entries.get(e.key)!==e)return;
  if(busy||sketch?.drag){scheduleGeometryDetails(e);return;}
  const revision=e.session.revision;
  try{
   const snapshot=await loadSnapshot(e);
   if(entries.get(e.key)!==e||e.session.revision!==revision||snapshot.session?.revision!==revision)return;
   for(const v of views(e))window.GWAttributeTable?.invalidateSource?.(v.layer.sourcePath,v.layer.sourceLayer);
   if(contextMode==="summary"&&!sketch)renderContext();
  }catch(error){if(entries.get(e.key)===e&&e.session.revision===revision)say(error.message,true);}
 },140);
}
function bindView(e,l,documentId=doc()){e.bindings.set(documentId+"|"+l.id,{documentId,layerId:l.id,sourcePath:l.sourcePath,sourceLayer:l.sourceLayer});e.layer=l;}


function unavailableName(l){const file=!l?.sourceDescriptor?String(l?.sourcePath||"").split(/[\\/]/).at(-1):"";return (l?.name||"未命名来源")+(file&&file!==l?.name?"（"+file+"）":"");}
function sourceSignature(l){return [l?.id,l?.sourceDescriptor||"",l?.sourcePath||"",l?.sourceLayer||"",l?.kind||""].join("|");}
const canJoin=(l,documentId)=>!l.graphicsStorage&&!endedSources.get(documentId)?.has(sourceKey(l))&&joinFailures.get(l.id)?.signature!==sourceSignature(l);
async function joinLayers(layers,documentId,runBatch){
 const pending=new Map();
 for(const l of layers){
  const existing=entryFor(l);
  if(existing)bindView(existing,l,documentId);
  else if(canJoin(l,documentId))pending.set(String(l.id),l);
 }
 if(!pending.size)return true;
 const request=[...pending].map(([layerId,l])=>({layerId,kind:l.kind,path:l.sourcePath,
                                              descriptor:l.sourceDescriptor||null,layer:l.sourceLayer}));
 const data={documentId,layers:request};
 const apply=result=>applyOpenedLayers(result,pending,documentId);
 if(runBatch)return await runBatch(data,apply);
 await apply(await api("open-batch",data));
 return true;
}
async function applyOpenedLayers(result,pending,documentId){
 if(!Array.isArray(result?.items))throw Error("开启编辑未收到图层清单，请重新开启以恢复已有会话");
 const affected=new Map();
 for(const item of result.items){
  const l=pending.get(item.layerId);
  if(!l)continue;
  if(!item.ok){
   joinFailures.set(l.id,{signature:sourceSignature(l),documentId,name:unavailableName(l),reason:item.error||"来源无法进入编辑"});
   continue;
  }
  const e=allEntries().find(entry=>entry.session.id===item.session.id)||
   {key:sourceKey(l),session:item.session,bindings:new Map(),layer:l,snapshot:null,layerDisplays:new Map()};
  e.session=item.session;entries.set(e.key,e);bindView(e,l,documentId);joinFailures.delete(l.id);
  window.GWB3TableUI?.recordLayerOperation?.(l,{
   category:"开启编辑",description:"当前图层已进入编辑",status:"已开启",revision:e.session.revision
  },documentId);
  affected.set(e,affected.get(e)||item.cacheRefreshed);
 }
 if(doc()!==documentId)return;
 for(const [e,refreshed] of affected){
  try{
   if(e.session.dirty)await changed(e);
   else for(const l of layerViews(e))window.GWAttributeTable?.invalidateSource?.(l.sourcePath,l.sourceLayer);
   if(refreshed)await reloadSources(e);
  }catch(error){say(error.message,true);}
 }
}
function showUnavailable(){
 clearTimeout(reportTimer);reportTimer=0;
 if(!reportWanted||busy||joiningMaps.has(doc()))return;
 if(activeDialog?.isConnected||window.GWInteraction?.activeCommand)return;
 const items=[...joinFailures.values()].filter(x=>x.documentId===doc()&&!x.reported);
 if(!items.length){reportWanted=false;return;}
 for(const item of items)item.reported=true;reportWanted=false;
 const description=editingMaps.has(doc())?"下列来源无法进入编辑，其他可写来源已加入。":"本次没有图层或表成功进入编辑。";
 form("以下数据无法编辑",'<p>'+description+'</p><table class="data-table"><thead><tr><th>图层或表</th><th>无法编辑的原因</th></tr></thead><tbody>'+items.map(x=>'<tr><td>'+esc(x.name||"未命名来源")+'</td><td>'+esc(x.reason)+'</td></tr>').join("")+'</tbody></table>',[{text:"知道了",primary:true,run:closeForm}]);
}
function requestUnavailableReport(){reportWanted=true;clearTimeout(reportTimer);reportTimer=setTimeout(showUnavailable,100);}
function onLayersChanged(){
  onLayerVisibilityChanged();
 if(!editingMaps.has(doc())||stoppingMaps.has(doc()))return;
 void joinNewLayers().catch(error=>say(error.message,true));
}

 let overlayTail=Promise.resolve(),viewTimer=0;
 function displayViewport(){
  const map=st()?.map?.raw;
  if(!map)return null;
  const bounds=map.getBounds();
  return {bbox:[bounds.getWest(),Math.max(-90,bounds.getSouth()),bounds.getEast(),Math.min(90,bounds.getNorth())],
          tolerance:360/Math.pow(2,map.getZoom())/1024};
 }
 const viewportSignature=(documentId,revision,view)=>JSON.stringify([documentId,revision,view.bbox,view.tolerance]);
 function scheduleViewRefresh(){
  clearTimeout(viewTimer);
  viewTimer=setTimeout(()=>{
   if(busy||stoppingMaps.has(doc())){scheduleViewRefresh();return;}
   for(const e of mapEntries())if(e.session.dirty&&e.session.info.spatial)void loadOverlay(e).catch(error=>say(error.message,true));
   if(sketch?.kind==="vertices")void loadNodeWindow().catch(error=>say(error.message,true));
  },150);
 }
 function loadOverlay(e){
  const map=st()?.map?.raw;
  if(!map||!shownViews(e).length)return Promise.resolve();
  if(!e.session.dirty||!e.session.info.spatial){
   if(e.view||e.layerDisplays.size||e.overlayRequest){e.overlayRequest=null;e.view=null;renderOverlay(e);}
   return Promise.resolve();
  }
  const viewport=displayViewport();
  const signature=viewportSignature(doc(),e.session.revision,viewport);
  if(e.overlayRequest?.signature===signature)return e.overlayRequest.done;
  if(e.view?.signature===signature&&!e.overlayRequest)return Promise.resolve();
  const job={signature,done:null},documentId=doc(),revision=e.session.revision;
  e.overlayRequest=job;
  const current=()=>{
   const now=displayViewport();
   return e.overlayRequest===job&&e.session.revision===revision&&doc()===documentId&&shownViews(e).length>0&&
     now&&viewportSignature(documentId,revision,now)===signature;
  };
  job.done=overlayTail.then(async()=>{
   const changes=[];
   let more=true;
   while(more&&changes.length<24000&&current()){
    const result=await api("overlay",payload(e,{...viewport,offset:changes.length,limit:1000}));
    if(!current()||result.revision!==revision)return;
    changes.push(...result.changes);more=result.hasMore;
    if(more&&!result.changes.length)break;
   }
   if(!current())return;
   e.view={changes,partial:more,signature,documentId,revision};renderOverlay(e);
   if(more)say("当前视野的编辑预览较多，请放大查看；保存编辑会处理全部修改");
  }).finally(()=>{if(e.overlayRequest===job)e.overlayRequest=null;});
  overlayTail=job.done.catch(()=>{});
  return job.done;
 }
 function acceptDisplayPatch(e,patch,documentId,previousRevision,wasDirty){
  const viewport=displayViewport(),revision=e.session.revision;
  if(!patch||!viewport||doc()!==documentId||!shownViews(e).length||
     patch.baseRevision!==previousRevision||revision!==previousRevision+1||
     !patch.viewport||viewportSignature(documentId,revision,patch.viewport)!==viewportSignature(documentId,revision,viewport))return false;
  const prior=e.view;
  if(wasDirty&&(!prior||prior.partial||prior.signature!==viewportSignature(documentId,previousRevision,viewport)))return false;
  const changes=wasDirty?prior.changes.slice():[];
  const index=changes.findIndex(change=>change.fid===patch.fid);
  const previous=index>=0?changes[index]:null;
  if(patch.change){
   if(index<0)changes.push(patch.change);else changes[index]=patch.change;
  }else if(index>=0)changes.splice(index,1);
  e.overlayRequest=null;
  e.view={changes,partial:false,signature:viewportSignature(documentId,revision,viewport),documentId,revision};
  renderOverlay(e,{prior:wasDirty?prior:null,fid:patch.fid,change:patch.change,previous});
  return true;
 }
async function changesPage(l,offset=0){
 const e=entryFor(l);if(!e)return;
 const result=await request(e,"snapshot",{offset,limit:200});e.snapshot=result;
 window.GWB3TableUI?.adoptEditorSnapshot?.(l,result);return result;
}
async function start(startedAt){
 installPointer();registerTools();
 if(!window.GWExtensions?.has?.(C.start))return say("请先启用编辑插件",true);
 const documentId=doc();
 if(editingMaps.has(documentId)||joiningMaps.has(documentId))return;
 const layers=(st()?.layers||[]).filter(l=>!l.graphicsStorage);
 if(!layers.length)return say("当前地图没有可开启编辑的图层或表",true);
 endedSources.delete(documentId);
 for(const [id,item]of joinFailures)if(item.documentId===documentId)joinFailures.delete(id);
 const job=joinLayers(layers,documentId,(data,apply)=>window.GeoWorkspaceTasks.runMapTask("edit_open",data,apply,startedAt)).then(opened=>{
  if(opened&&mapEntries(documentId).length)editingMaps.add(documentId);
  return opened;
 });
 joiningMaps.set(documentId,job);paintButtons();
 try{if(!await job)return;}finally{joiningMaps.delete(documentId);paintButtons();}
 if(doc()!==documentId)return;
 requestUnavailableReport();
 if(editingMaps.has(documentId)){
  say("当前地图已有 "+mapEntries(documentId).length+" 个来源进入编辑");
  const added=(st()?.layers||[]).filter(l=>!entryFor(l)&&canJoin(l,documentId));
  if(added.length)void joinNewLayers(added,documentId).catch(error=>say(error.message,true));
 }
}

function joinNewLayers(layers=[...(st()?.layers||[])],documentId=doc()){
 if(!editingMaps.has(documentId)||stoppingMaps.has(documentId))return Promise.resolve();
 if(joiningMaps.has(documentId))return joiningMaps.get(documentId);
 const job=Promise.resolve().then(async()=>{
  let candidates=layers;
  while(candidates.length){
   await joinLayers(candidates,documentId);
   if(doc()!==documentId||!editingMaps.has(documentId)||stoppingMaps.has(documentId))break;
   candidates=(st()?.layers||[]).filter(l=>!entryFor(l)&&canJoin(l,documentId));
  }
 }).finally(()=>{
  joiningMaps.delete(documentId);
  paintButtons();
  if(doc()!==documentId||!editingMaps.has(documentId))return;
  requestUnavailableReport();
  say("当前地图已有 "+mapEntries(documentId).length+" 个来源进入编辑");
 });
 joiningMaps.set(documentId,job);
 return job;
}
async function waitForJoins(documentId=doc()){
 await joiningMaps.get(documentId);
}

function openTable(l){window.GWAttributeTable?.openLayer?.(l);g()?.bottomTab?.("attributes");}
function enabledEntry(l=currentLayer()){const e=l?entryFor(l):activeEntry();if(!e){say("请先点击“开启编辑”",true);return null;}if(!["clean","dirty"].includes(e.session.state)){say("请先处理冲突或核查保存结果",true);return null;}return e;}
 function syncHistory(e){
  // These three fields describe the same document-wide history in every unit.
  for(const other of mapEntries())if(other!==e){
   for(const field of ["undo","redo","nextUndo"])other.session[field]=e.session[field];
  }
 }
 async function send(e,operation,data={}){
  const result=await request(e,"command",{commandId:uid(),operation,...data});
  syncHistory(e);
  await changed(e);return result;
 }
 async function sendGeometry(e,operation,data,layer,queuedAt){
  const documentId=doc(),previousRevision=e.session.revision,wasDirty=e.session.dirty;
  const commandId=uid(),requestStarted=performance.now();
  const result=await request(e,"command",{commandId,operation,...data,displayViewport:displayViewport()});
  const received=performance.now(),revision=e.session.revision;
  const timing={commandId,queueMs:requestStarted-queuedAt,requestMs:received-requestStarted};
  const mark=(overlayAt,paintState)=>({...timing,overlayMs:overlayAt-received,paintMs:performance.now()-overlayAt,paintState});
  syncHistory(e);
  const patch=acceptDisplayPatch(e,result.displayPatch,documentId,previousRevision,wasDirty);
  const observeFrame=async()=>{
   const overlayAt=performance.now();
   const state=await waitForDraftPaint(e,layer,documentId,revision);
   return mark(overlayAt,state);
  };
  const frame=result.unchanged||result.duplicate?Promise.resolve(mark(received,"unchanged")):
   patch?observeFrame():loadOverlay(e).then(observeFrame,error=>{
    say(error.message,true);
    return mark(performance.now(),"overlay_failed");
   });
  scheduleGeometryDetails(e);
  return {result,frame};
 }
 function reportGeometryFrame(timing,selectionMs=0){
  const ms=value=>Math.round(value*100)/100;
  window.GWDiagnostics?.emit("web.ui","INFO","EDIT_GEOMETRY_REQUEST_TIMING","几何编辑请求耗时 "+timing.commandId,{
   commandId:timing.commandId,queueMs:ms(timing.queueMs),requestMs:ms(timing.requestMs),selectionMs:ms(selectionMs)
  });
  window.GWDiagnostics?.emit("web.ui","INFO","EDIT_GEOMETRY_FRAME_TIMING","几何草稿首帧耗时 "+timing.commandId,{
   commandId:timing.commandId,overlayMs:ms(timing.overlayMs),paintMs:ms(timing.paintMs),paintState:timing.paintState
  });
 }

async function refreshMapEntries(target=null){
 const list=mapEntries().filter(x=>!target||x===target||x.session?.dirty||x.session?.state==="dirty"||(x.snapshot?.total||0)>0);
 await Promise.all(list.map(x=>changed(x)));
 return list;
}
async function history(direction,e=activeEntry()){
 await flushCell();e=e&&e.session?.[direction]>0?e:mapEntries().find(x=>x.session?.[direction]>0)||e||activeEntry();if(!e)return say("当前没有编辑会话",true);
 return queue(async()=>{await request(e,direction);syncHistory(e);const touched=new Set(await refreshMapEntries(e));
 const selected=window.GWSystem?.selected||[];
 if(selected.length){
  const bySource=new Map();
  for(const item of selected){const source=entryFor(item.layer);if(source&&touched.has(source)){let arr=bySource.get(source);if(!arr){arr=[];bySource.set(source,arr);}arr.push(item);}}
  const refreshed=new Map();
  for(const [source,items]of bySource.entries()){
   if(items.length>500)continue;
   const rowMap=new Map();
   for(let i=0;i<items.length;i+=200){
    const fids=items.slice(i,i+200).map(it=>String(it.feature.id));
    try{const res=await request(source,"records",{fids,allowMissing:true});for(const row of res.rows||[])rowMap.set(String(row.fid),row);}catch(error){if(error.code!=="FEATURE_MISSING")throw error;}
   }
   refreshed.set(source,rowMap);
  }
  if(refreshed.size){
   const next=[];
   for(const item of selected){
    const source=entryFor(item.layer);
    const rowMap=source?refreshed.get(source):null;
    if(!rowMap){next.push(item);continue;}
    const row=rowMap.get(String(item.feature.id));
    if(!row)continue;
    next.push({layer:item.layer,feature:{type:"Feature",id:row.fid,properties:row.properties,geometry:row.displayGeometry}});
   }
   window.GWSystem?.setSelection?.(next,{skipRefresh:true});
  }
 }
 if(sketch?.kind==="vertices"){try{await loadNodeWindow();}catch(error){if(error.code==="FEATURE_MISSING"){sketch=null;window.GWLivePreview?.clear();}else throw error;}}
 say(direction==="undo"?"已撤销上一步":"已重做上一步");});
}

async function reloadSources(e,registrations){
 const failures=[];for(const v of views(e)){v.layer.sourceCount=e.session.info.count;const renderer=v.renderer;
 if(renderer?.source?.id&&renderer.updateRegistration){try{
  const token=renderer.source.id;
  const fresh=registrations?registrations[token]:await request(e,"refresh-source",{token});
  if(fresh&&renderer.source.id===token){const next={...renderer.source,...fresh,layer:{...renderer.source.layer,...fresh.layer,count:fresh.count}};renderer.setEditorHidden?.([]);renderer.updateRegistration(next);v.layer.nativeRegistration=next;}
 }catch(error){failures.push(error.message);}}
 window.GWAttributeTable?.remapSelection?.(v.documentId,v.layer.id,e.lastIdMap||{});
 }
 for(const v of views(e))window.GWAttributeTable?.invalidateSource?.(v.layer.sourcePath,v.layer.sourceLayer);
 if(failures.length)say("源已保存，但部分视图刷新失败；请重新载入图层。"+failures[0],true);
}
async function applyCommittedView(e,result,ending=false,registrations,closed=false){
 e.lastIdMap=result.idMap||{};
 if(sketch?.entry===e&&sketch.kind==="vertices"){
  sketch.target.fid=e.lastIdMap[sketch.target.fid]||sketch.target.fid;
 }
 // A view error cannot invalidate an acknowledged source commit.
 try{
 const selection=window.GWSystem.selected||[];
 if(selection.some(item=>entryFor(item.layer)===e&&Object.hasOwn(e.lastIdMap,String(item.feature.id)))){
  window.GWSystem.setSelection?.(selection.map(item=>{
   const id=String(item.feature.id);
   return entryFor(item.layer)===e&&Object.hasOwn(e.lastIdMap,id)?{...item,feature:{...item.feature,id:e.lastIdMap[id]}}:item;
  }),{skipRefresh:true});
 }
  if(!closed)await changed(e,false);
  await reloadSources(e,registrations);
  if(!ending&&sketch?.entry===e&&sketch.kind==="vertices")await loadNodeWindow();
 }catch(error){say("源数据已保存。刷新视图失败："+error.message,true);}
}

const unconfirmed=e=>["unknown","committing"].includes(e?.session.state);
const sharedWithAnotherMap=(e,documentId)=>[...e.bindings.values()].some(
 b=>b.documentId!==documentId&&editingMaps.has(b.documentId));
async function runEditTask(list,documentId,kind,{discard=false,retainShared=true,startedAt,fieldChanges}={}){
 if(!list.length)return true;
 const ending=kind!=="edit_save";
 const entriesById=new Map(list.map(e=>[e.session.id,e]));
 const entriesBySource=new Map(list.map(e=>[e.key,e]));
 const units=list.map(e=>{
  const close=ending&&(!retainShared||!sharedWithAnotherMap(e,documentId));
  const saving=Boolean(fieldChanges||e.session.dirty);
  const tokens=kind!=="edit_close"&&saving?
   [...new Set(views(e).map(v=>v.renderer?.source?.id).filter(Boolean))]:[];
  return {sessionId:e.session.id,revision:e.session.revision,save:saving,close,tokens,...(fieldChanges?{fieldChanges}:{})};
 });
 let completed;
 const job=window.GeoWorkspaceTasks.runMapTask(kind,{documentId,units,discard},async result=>{
  if(!Array.isArray(result?.items))throw Error("未收到编辑任务的图层回执，请核对当前编辑状态");
  completed=result;
  const closed=new Set();
  for(const item of result.items){
   const e=entriesById.get(item.sessionId);
   if(!e)continue;
   if(item.commit){
    accept(e,item.commit);syncHistory(e);
    if(item.fieldsSaved){
     const changes=fieldChanges.slice(0,item.fieldsSaved);
     for(const view of views(e)){
      for(const change of changes)if(change.action==="delete")
       window.GWAttributeTable?.onFieldDeleted?.(view.layer,change.field,view.documentId);
      window.GWFieldManager?.remapPresentation(view.layer,changes);
     }
    }
    await applyCommittedView(e,item.commit,ending,item.closed?(item.registrations||{}):item.registrations,item.closed);
   }
   if(item.viewWarning)say("源数据已保存，部分显示数据需重新加载",true);
   if(item.closed||item.detached){
    for(const view of views(e)){
     if(item.closed||view.documentId===documentId){
      window.GWFieldManager?.discard(view.layer,view.documentId,e.session.revision);
      window.GWB3TableUI?.editorEnded(view.layer,view.documentId,{discard,closed:item.closed,saved:item.closed&&Boolean(item.commit),revision:e.session.revision});
     }
    }
    if(!endedSources.has(documentId))endedSources.set(documentId,new Set());
    endedSources.get(documentId).add(e.key);
    if(item.detached){
     for(const [key,binding] of e.bindings)if(binding.documentId===documentId)e.bindings.delete(key);
     if(doc()===documentId)dropOverlay(e);
    }else{
     closed.add(e);removeClosedEntry(e);
    }
   }
  }
  if(discard&&doc()===documentId&&closed.size){
   window.GWSystem?.setSelection?.((window.GWSystem.selected||[]).filter(
    item=>!closed.has(entriesBySource.get(sourceKey(item.layer)))));
  }
  if(ending&&!mapEntries(documentId).length){
   editingMaps.delete(documentId);
   for(const [id,item] of joinFailures)if(item.documentId===documentId)joinFailures.delete(id);
   if(doc()===documentId&&window.GWInteraction?.activeTool!=="navpan")window.GWInteraction?.setTool?.("navpan",{silent:true});
  }
  renderContext();paintButtons();
 },startedAt);
 joiningMaps.set(documentId,job);
 try{if(!await job)return fieldChanges?{ok:false,error:"字段保存任务未获确认，请核查编辑会话。"}:false;}finally{
  if(joiningMaps.get(documentId)===job)joiningMaps.delete(documentId);
  paintButtons();
 }
 const failed=completed.items.filter(item=>!item.ok);
 for(const item of failed){
  const e=entriesById.get(item.sessionId);
  if(!e)continue;
  try{await loadSnapshot(e);}catch(error){say(error.message,true);}
  for(const view of views(e))window.GWB3TableUI?.recordLayerOperation?.(view.layer,{
   category:"失败/异常",description:fieldChanges?"字段变更保存未完成":ending?"结束编辑未完成":"保存编辑未完成",
   status:item.fieldsSaved?"已写回 "+item.fieldsSaved+" 项，剩余草稿待处理":"请核查当前编辑状态",revision:e.session.revision
  },view.documentId);
 }
 if(fieldChanges)return completed.items[0];
 if(failed.length){
  const labels=failed.map(item=>esc(entriesById.get(item.sessionId)?.layer?.name||"数据来源")+" · "+esc(item.error||"未完成"));
  say("已保存 "+completed.saved+" 个来源，已结束 "+completed.closed+" 个来源，"+failed.length+" 项未完成",true);
  if(doc()===documentId){
   const issue=failed.find(item=>item.code==="SOURCE_CONFLICT"||unconfirmed(entriesById.get(item.sessionId)));
   if(issue){
    const e=entriesById.get(issue.sessionId);
    if(issue.code==="SOURCE_CONFLICT")await conflicts(e,issue.details?.conflicts||[]);
    else await checkCommit(e,ending);
   }else form("编辑任务结果",'<ul>'+labels.map(label=>'<li>'+label+'</li>').join("")+'</ul>',[{text:"关闭",run:closeForm}]);
  }
  return false;
 }
 say(ending?"已结束 "+completed.closed+" 个来源的编辑":"已保存 "+completed.saved+" 个来源，可以继续编辑");
 return true;
}

async function save(){
 const startedAt=performance.now();
 await flushCell();
 const documentId=doc();
 if(!editingMaps.has(documentId))return say("请先开启编辑",true);
 return queue(async()=>{
  await waitForJoins(documentId);
  if(pending||hasUnappliedSketch()){say("请先完成或取消当前绘制，再保存",true);return false;}
  const list=mapEntries(documentId);
  for(const e of list)if(unconfirmed(e)&&!await checkCommit(e))return false;
  const dirty=list.filter(e=>e.session.dirty);
  if(!dirty.length){say("当前没有待保存修改");return true;}
  return runEditTask(dirty,documentId,"edit_save",{startedAt});
 });
}

async function checkCommit(e,ending=false){
 const choice=await confirmChoice("核查保存结果","<p>提交结果尚未确认。草稿已保留，不能盲目重复提交或直接丢弃。</p><p>先核查来源回执或文件恢复记录；原库提交确认中断时会保留草稿，不自动重复写入。</p>",[{text:"稍后处理",value:false},{text:"核查事务回执",value:true,primary:true}],C.save);if(!choice)return false;
 try{const result=await request(e,"commit-status");if(result.durability==="COMMITTED"){await applyCommittedView(e,result,ending);say("已确认源数据提交成功，未再次写入");return true;}say(result.message,true);}catch(error){say(error.message,true);}return false;
}
async function conflicts(e,items){
 if(!items.length){try{items=(await request(e,"conflicts")).conflicts||[];}catch(error){say(error.message,true);return false;}}
 const body='<p>源记录被其他操作改动，本次没有覆盖源。选择处理方式后仍需重新保存。</p><div class="gw-editor-conflicts"><table class="data-table"><thead><tr><th>FID</th><th>基线</th><th>我的草稿</th><th>源当前</th></tr></thead><tbody>'+items.map(x=>'<tr><td>'+esc(x.fid)+'</td><td><pre>'+esc(JSON.stringify(x.base,null,2))+'</pre></td><td><pre>'+esc(JSON.stringify(x.mine,null,2))+'</pre></td><td><pre>'+esc(JSON.stringify(x.source,null,2))+'</pre></td></tr>').join("")+'</tbody></table></div><p>首批按记录处理冲突。重基后建立新的撤销边界；源已删除的记录不自动复活，需要人工检查。</p>';
 const choice=await confirmChoice("处理编辑冲突",body,[{text:"保留草稿，稍后处理",value:null},{text:"保留源当前值",value:"source"},{text:"重放我的修改",value:"mine",primary:true}],C.save);
 if(!choice)return false;
 try{await request(e,"resolve",{fids:items.map(x=>x.fid),choice});await changed(e);say("冲突已重基，请检查后重新保存");}catch(error){say(error.message,true);}return false;
}
function removeClosedEntry(e){
 if(sketch?.entry===e){sketch=null;window.GWLivePreview?.clear();}
 if(pending?.entry===e){clearPendingDisplay(pending);pending=null;}
 dropOverlay(e);
 for(const [key,item]of entries)if(item===e)entries.delete(key);
 if(contextEntry===e){contextEntry=null;$("gw-editor-context")?.remove();}
 for(const v of views(e))window.GWAttributeTable?.invalidateSource?.(v.layer.sourcePath,v.layer.sourceLayer);
}
async function confirmFieldDrafts(entries_,documentId){
 const pending=entries_.some(entry=>views(entry).some(view=>view.documentId===documentId&&window.GWFieldManager?.hasDraft(view.layer)));
 if(!pending)return true;
 return Boolean(await confirmChoice("结束编辑","<p>当前地图存在未保存的字段草稿。结束编辑会放弃这些字段草稿。</p>",
  [{text:"返回编辑",value:false},{text:"继续结束编辑",value:true,primary:true}],C.stop));
}
async function stopOne(e=activeEntry()){
 if(!e)return say("当前没有编辑会话");
 if(!await resolvePreview())return false;
 await Promise.all([...joiningMaps.values()]);
 if(!allEntries().includes(e))return true;
 if(unconfirmed(e)){await checkCommit(e);return false;}
 const documentId=doc();
 if(!await confirmFieldDrafts([e],documentId))return false;
 const finish=(kind,discard)=>runEditTask([e],documentId,kind,{discard,retainShared:false});
 if(!e.session.dirty)return finish("edit_close",false);
 const choice=await confirmChoice("结束编辑",'<p>尚有 '+sum(e.session.counts)+' 项净变化未写回来源。</p><p>保存并结束：提交源数据。放弃并结束：只丢弃上次保存后的草稿。取消：保持当前编辑。</p>',[{text:"取消",value:null},{text:"放弃并结束",value:"discard"},{text:"保存并结束",value:"save",primary:true}],C.stop);
 if(choice==="save")return finish("edit_save_end",false);
 if(choice==="discard")return finish("edit_close",true);
 return false;
}

async function stop(){
 const startedAt=performance.now();
 await flushCell();
 const documentId=doc();
 if(!editingMaps.has(documentId)||stoppingMaps.has(documentId))return false;
 if(!await resolvePreview())return false;
 stoppingMaps.add(documentId);
 try{
  return await queue(async()=>{
   await waitForJoins(documentId);
   const list=mapEntries(documentId);
   for(const e of list)if(unconfirmed(e)&&!await checkCommit(e,true))return false;
   if(!await confirmFieldDrafts(list,documentId))return false;
   const choice=list.some(e=>e.session.dirty)?await confirmChoice(
    "结束编辑","<p>当前地图还有未保存修改。保存后结束，或放弃本次未保存的修改。</p>"+
    (list.some(e=>e.session.dirty&&sharedWithAnotherMap(e,documentId))?"<p>其他地图仍在编辑的共享来源会保留会话与未保存草稿。</p>":""),
    [{text:"取消",value:null},{text:"放弃并结束",value:"discard"},{text:"保存并结束",value:"save",primary:true}],C.stop
   ):"close";
   if(!choice)return false;
   return runEditTask(list,documentId,choice==="save"?"edit_save_end":"edit_close",
                      {discard:choice==="discard",startedAt:choice==="close"?startedAt:performance.now()});
  });
 }finally{
  stoppingMaps.delete(documentId);paintButtons();
  if(editingMaps.has(documentId)&&doc()===documentId)onLayersChanged();
 }
}

const sum=c=>(c?.added||0)+(c?.modified||0)+(c?.deleted||0);
function fieldInputs(e,props={},only=null,createMode=false,layer=null){
 return '<div class="gw-editor-fields">'+e.session.schema.filter(f=>!only||only.includes(f.name)).map(f=>{
 const value=props[f.name],readonly=f.readonly||Boolean(layer&&window.GWAttributeTable?.isFieldReadOnly(layer,f.name));
 const control=f.subtype==="Boolean"?'<select aria-label="'+esc(f.name)+'" data-editor-field="'+esc(f.name)+'" '+(readonly?'disabled':'')+'><option value="true" '+(value===true?'selected':'')+'>是 / true</option><option value="false" '+(value===false?'selected':'')+'>否 / false</option></select>':'<input aria-label="'+esc(f.name)+'" data-editor-field="'+esc(f.name)+'" data-editor-type="'+esc(f.type)+'" data-editor-nullable="'+f.nullable+'" data-editor-width="'+(f.width||0)+'" data-editor-subtype="'+esc(f.subtype||"")+'" value="'+esc(value??"")+'" '+(readonly?'disabled ':'')+(f.type==="String"&&f.width?'maxlength="'+f.width+'" ':'')+'autocomplete="off">';
 return '<div class="gw-editor-field"><span>'+esc(f.name)+' <small>'+esc(f.type)+(readonly?' · 只读':f.nullable?' · 可空':' · 不可NULL')+'</small></span>'+control+(createMode&&f.default?'<label class="gw-editor-null-option"><input type="checkbox" data-editor-default="'+esc(f.name)+'" checked> 使用数据源默认值</label>':'')+(f.nullable&&!readonly?'<label class="gw-editor-null-option"><input type="checkbox" data-editor-null="'+esc(f.name)+'" '+(value===null?'checked':'')+'> 设为NULL（与空文本不同）</label>':'')+'</div>';}).join("")+'</div>';
}
function valuesFrom(root,e,only=null,layer=null){const values={};for(const f of e.session.schema){if(f.readonly||only&&!only.includes(f.name)||layer&&window.GWAttributeTable?.isFieldReadOnly(layer,f.name))continue;const control=[...root.querySelectorAll("[data-editor-field]")].find(x=>x.dataset.editorField===f.name);if(!control)continue;const defaultBox=[...root.querySelectorAll("[data-editor-default]")].find(x=>x.dataset.editorDefault===f.name);if(defaultBox?.checked)continue;const nullBox=[...root.querySelectorAll("[data-editor-null]")].find(x=>x.dataset.editorNull===f.name);values[f.name]=nullBox?.checked?null:typedValue(f,control.value);}return values;}


let openDatePicker=null;
const datePad=n=>String(n).padStart(2,"0");
function dateParts(text,withTime=false){
 const match=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:(?:T| )(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/.exec(String(text));
 if(!match||(!withTime&&match[4]))throw Error("日期格式无效，请输入年-月-日"+(withTime?" 时:分:秒":""));
 const y=Number(match[1]),m=Number(match[2]),d=Number(match[3]),days=[31,(y%4===0&&y%100!==0||y%400===0)?29:28,31,30,31,30,31,31,30,31,30,31];
 if(y<1||y>9999||m<1||m>12||d<1||d>days[m-1])throw Error("日期格式无效或日期超出实际月份天数");
 const hour=Number(match[4]||0),minute=Number(match[5]||0),second=Number(match[6]||0);
 if(hour>23||minute>59||second>59)throw Error("日期时间格式无效");
 return {year:y,month:m,day:d,date:match[1]+"-"+datePad(m)+"-"+datePad(d),time:datePad(hour)+":"+datePad(minute)+":"+datePad(second)+(match[7]||""),zone:match[8]||""};
}
function typedValue(meta,raw,zone=""){
 if(raw===""){if(meta.nullable)return null;if(meta.type==="String")return "";throw Error("字段不能为空");}
 if(meta.subtype==="Boolean")return typeof raw==="boolean"?raw:raw==="true";
 if(meta.type==="Integer"||meta.type==="Integer64"){
  if(!/^[+-]?\d+$/.test(String(raw)))throw Error("输入字段类型或数值范围不正确，需要整数");
  const value=BigInt(raw),bits=meta.type==="Integer"?(meta.subtype==="Int16"?15n:31n):63n;if(value<-(1n<<bits)||value>=(1n<<bits))throw Error("输入字段类型或数值范围不正确，整数超出范围");
  return meta.type==="Integer"?Number(value):value.toString();
 }
 if(meta.type==="Real"){if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(raw))||(!Number.isFinite(Number(raw))||meta.subtype==="Float32"&&Math.abs(Number(raw))>3.4028234663852886e38))throw Error("输入字段类型或数值范围不正确，需要有限数值");return String(raw);}
 if(meta.type==="Date")return dateParts(raw).date;
 if(meta.type==="DateTime"){const part=dateParts(raw,true);return part.date+"T"+part.time+(part.zone||zone);}
 if(meta.type==="Time"){if(!/^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(String(raw)))throw Error("时间格式无效");return raw;}
 if(meta.type==="String"&&meta.width&&String(raw).length>meta.width)throw Error("文本超过字段长度");
 return raw;
}
function dateEditor(input,meta){
 const root=document.createElement("span");root.className="gw-editor-date-control";
 const button=document.createElement("button");button.type="button";button.className="gw-editor-date-button";button.setAttribute("aria-label","选择日期");button.setAttribute("data-gw-tip-desc","选择日期");button.textContent="▦";
 input.parentNode?.insertBefore(root,input);root.append(input,button);input.type="text";input.placeholder=meta.type==="DateTime"?"YYYY-MM-DD HH:mm:ss":"YYYY-MM-DD";
 let popup=null,year,month;
 const owns=node=>!!node&&(root.contains(node)||popup?.contains(node));
 const close=()=>{popup?.remove();popup=null;if(openDatePicker===picker)openDatePicker=null;};
 const commit=value=>{input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));close();input.focus();};
 function render(){
  const title=popup.querySelector("[data-calendar-title]");title.textContent=year+"年 "+month+"月";
  const grid=popup.querySelector("[data-calendar-grid]");grid.replaceChildren();
  for(const name of ["一","二","三","四","五","六","日"]){const label=document.createElement("span");label.textContent=name;label.className="gw-editor-date-weekday";grid.append(label);}
  const first=new Date(0);first.setUTCFullYear(year,month-1,1);const leading=(first.getUTCDay()+6)%7;
  const days=[31,(year%4===0&&year%100!==0||year%400===0)?29:28,31,30,31,30,31,31,30,31,30,31][month-1];
  for(let i=0;i<leading;i++)grid.append(document.createElement("span"));
  for(let day=1;day<=days;day++){
   const b=document.createElement("button");b.type="button";b.textContent=String(day);b.setAttribute("aria-label",year+"-"+datePad(month)+"-"+datePad(day));
   b.onclick=()=>{let suffix="";if(meta.type==="DateTime"){let old;try{old=dateParts(input.value,true);}catch(_){}const time=popup.querySelector("[data-calendar-time]")?.value||old?.time||"00:00:00";suffix="T"+time+(old?.zone||"");}commit(String(year).padStart(4,"0")+"-"+datePad(month)+"-"+datePad(day)+suffix);};grid.append(b);
  }
  window.GWUI?.bind?.(popup);
 }
 function open(){
  openDatePicker?.close();const now=new Date();let old;try{old=dateParts(input.value,meta.type==="DateTime");}catch(_){}
  year=old?.year||now.getFullYear();month=old?.month||now.getMonth()+1;
  popup=document.createElement("div");popup.className="gw-editor-date-popover";popup.setAttribute("role","dialog");popup.setAttribute("aria-label","日期选择器");
  popup.innerHTML='<header><button type="button" data-calendar-prev aria-label="上个月">‹</button><strong data-calendar-title></strong><button type="button" data-calendar-next aria-label="下个月">›</button></header><div class="gw-editor-date-grid" data-calendar-grid></div>'+(meta.type==="DateTime"?'<label>时间 <input type="time" step="any" data-calendar-time></label>':'')+'<footer><button type="button" data-calendar-today>今天</button>'+(meta.nullable?'<button type="button" data-calendar-clear>清空</button>':'')+'<button type="button" data-calendar-close>关闭</button></footer>';
  document.body.append(popup);openDatePicker=picker;const rect=root.getBoundingClientRect();popup.style.left=Math.max(8,Math.min(rect.left,innerWidth-286))+"px";popup.style.top=Math.max(8,Math.min(rect.bottom+4,innerHeight-346))+"px";
  const navigate=delta=>{month+=delta;if(month<1){month=12;year--;}if(month>12){month=1;year++;}year=Math.max(1,Math.min(9999,year));render();};
  popup.querySelector("[data-calendar-prev]").onclick=()=>navigate(-1);popup.querySelector("[data-calendar-next]").onclick=()=>navigate(1);
  popup.querySelector("[data-calendar-today]").onclick=()=>{const n=new Date();year=n.getFullYear();month=n.getMonth()+1;render();popup.querySelector('[aria-label="'+year+"-"+datePad(month)+"-"+datePad(n.getDate())+'"]')?.click();};
  popup.querySelector("[data-calendar-close]").onclick=()=>{close();input.focus();};
  const clear=popup.querySelector("[data-calendar-clear]");if(clear)clear.onclick=()=>commit("");
  const time=popup.querySelector("[data-calendar-time]");if(time)time.value=old?.time||"00:00:00";
  render();popup.querySelector("[data-calendar-prev]").focus();
 }
 const picker={root,input,owns,close,open,get isOpen(){return !!popup;}};
 button.onclick=event=>{event.preventDefault();event.stopPropagation();popup?close():open();};
 root.addEventListener("pointerdown",event=>event.stopPropagation());root.addEventListener("click",event=>event.stopPropagation());window.GWUI?.bind?.(root);return picker;
}
function enhanceTypedForm(shell){
 for(const input of shell.querySelectorAll("[data-editor-field]")){
  const meta={name:input.dataset.editorField,type:input.dataset.editorType||"String",nullable:input.dataset.editorNullable==="true",width:Number(input.dataset.editorWidth||0),subtype:input.dataset.editorSubtype};
  const original=input.value;const picker=["Date","DateTime"].includes(meta.type)?dateEditor(input,meta):null;
  input.addEventListener("blur",()=>setTimeout(()=>{if(picker?.owns(document.activeElement))return;try{typedValue(meta,input.value);}catch(error){input.value=original;say(meta.name+"："+error.message+"，已恢复原值",true);}},0));
 }
}

function restoreCell(cell){
 if(activeCell===cell)activeCell=null;cell.datePicker?.close();
 if(cell.td.isConnected)cell.td.innerHTML=cell.originalHTML;
}
async function flushCell(cancel=false){
 const cell=activeCell;if(!cell)return true;if(cell.pending)return cell.pending;
 if(cancel||!cell.edited){restoreCell(cell);return true;}
 let value;
 try{value=typedValue(cell.meta,cell.input.value,cell.zone);}catch(error){restoreCell(cell);say(cell.field+"："+error.message+"，已恢复原值",true);return true;}
 if(value===cell.original){restoreCell(cell);return true;}
 cell.input.disabled=true;
 cell.pending=queue(async()=>{await send(cell.entry,"setAttributes",{fids:[cell.fid],values:{[cell.field]:value},expectedValues:{[cell.field]:cell.original}});if(activeCell===cell)activeCell=null;cell.datePicker?.close();return true;},{reportError:false}).catch(error=>{
  if(["VALIDATION_FAILED","FIELD_READONLY","INVALID_PARAMETER","CRS_INVALID"].includes(error.code)){restoreCell(cell);say(cell.field+"："+error.message+"，已恢复原值",true);return true;}
  cell.pending=null;cell.input.disabled=false;say(cell.field+"："+error.message,true);throw error;
 });
 return cell.pending;
}

async function editCell(l,fid,field,record,td=null){
 await flushCell();const e=entryFor(l);if(!e)return say("请先开启编辑",true);if(busy)return;
 const meta=e.session.schema.find(f=>f.name===field);
 if(!meta||meta.readonly||window.GWAttributeTable?.isFieldReadOnly(l,field))return say("此字段由数据源维护或已设为只读",true);
 td=td||[...document.querySelectorAll(".gw-attr-table tbody [data-feature]")].find(r=>r.dataset.feature===String(fid))?.querySelector('[data-field="'+CSS.escape(field)+'"]');
 if(!td)return;
 const original=record?.properties?.[field]??null,input=document.createElement(meta.subtype==="Boolean"?"select":"input");
 input.className="gw-editor-inline";input.setAttribute("aria-label",field);
 if(meta.subtype==="Boolean"){
  for(const [value,title] of [["",""],["true","是"],["false","否"]]){const option=new Option(title,value);input.add(option);}
 }else{
  input.type=meta.type==="Date"?"date":meta.type==="Time"?"time":meta.type==="DateTime"?"datetime-local":"text";
  if(meta.type==="String"&&meta.width)input.maxLength=meta.width;
  if(["Integer","Integer64","Real"].includes(meta.type))input.inputMode=meta.type==="Real"?"decimal":"numeric";
 }
 const dateTime=String(original??"").replaceAll("/","-").replace(" ","T"),zone=meta.type==="DateTime"?(dateTime.match(/(Z|[+-]\d{2}(?::?\d{2})?)$/)?.[1]||""):"";
 if(meta.type==="DateTime"||meta.type==="Time")input.step="any";
 input.value=original==null?"":meta.type==="Date"?String(original).replaceAll("/","-").slice(0,10):meta.type==="DateTime"?(dateTime.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?/)?.[0]||""):String(original);
 activeCell={entry:e,layer:l,fid:String(fid),field,meta,original,input,td,pending:null,edited:false,zone,originalHTML:td.innerHTML,datePicker:null};
 td.replaceChildren(input);if(["Date","DateTime"].includes(meta.type)){activeCell.datePicker=dateEditor(input,meta);input.value=meta.type==="Date"?String(original??"").replaceAll("/","-"):dateTime.replace(zone,"");}input.focus();if(input.type==="text")input.select();
 input.addEventListener("pointerdown",event=>event.stopPropagation());
 input.addEventListener("click",event=>event.stopPropagation());
 input.addEventListener("keydown",event=>{
  if(event.key==="Escape"){event.preventDefault();event.stopImmediatePropagation();void flushCell(true);td.focus();}
  else if(event.key==="Enter"||event.key==="Tab"){event.preventDefault();event.stopImmediatePropagation();const next=event.key==="Tab"?(event.shiftKey?td.previousElementSibling:td.nextElementSibling):td;void flushCell().then(()=>next?.focus()).catch(()=>{});}
 });
 input.addEventListener("beforeinput",event=>{
  if(["Integer","Integer64"].includes(meta.type)&&event.data&&!/^[+\-\d]+$/.test(event.data))event.preventDefault();
 });
 input.addEventListener("input",()=>{input.setCustomValidity("");if(activeCell?.input===input)activeCell.edited=true;});
 input.addEventListener("blur",()=>setTimeout(()=>{if(activeCell?.input===input&&!activeCell.datePicker?.owns(document.activeElement))void flushCell().catch(()=>{});},0));
}

async function applyAttributeEdits(l,fid,values,expectedValues){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 return queue(()=>send(e,"setAttributes",{fids:[fid],values,expectedValues}));
}
async function replaceText(l,data={}){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 return queue(async()=>{
  const result=await request(e,"replace",{commandId:uid(),...data});
  if(result?.unchanged)return result;
  syncHistory(e);
  await changed(e);
  return result;
 });
}
async function calculateDirect(layer,operation,data,{previewOnly=false,revision}={}){
 if(!["calculate","calculate_geometry"].includes(operation))throw Error("未知的属性计算操作");
 const owner=doc(),entry=enabledEntry(layer);
 if(!entry||entry.session.info.canUpdate===false)throw Error("当前图层不可编辑");
 await flushCell();
 return queue(()=>{
  if(doc()!==owner||entryFor(layer)!==entry||entry.session.revision!==revision)
   throw Error("当前编辑版本已变化，请重新打开计算窗口");
  if(previewOnly)return request(entry,"command",{commandId:uid(),operation,...data,previewOnly:true});
  return send(entry,operation,data);
 },{reportError:false});
}
async function attributes(l=currentLayer()){
 const e=enabledEntry(l);if(!e)return;const ids=selectedIDs(l);if(!ids.length){openTable(l);say("请先在地图或属性表中选择记录");return;}
 const rows=(await request(e,"records",{fids:[ids[0]]})).rows,r=rows[0];form("要素属性",'<p>FID '+esc(r.fid)+'；当前编辑第一条所选记录。批量修改请使用字段计算。</p>'+fieldInputs(e,r.properties,null,false,l)+'<div class="gw-editor-form-error" role="alert"></div>',[{text:"取消",run:closeForm},{text:"应用到草稿",primary:true,run:async shell=>{try{const candidate=valuesFrom(shell,e,null,l);const values=Object.fromEntries(Object.entries(candidate).filter(([k,v])=>v!==r.properties[k]));if(!Object.keys(values).length){closeForm();return;}await queue(()=>send(e,"setAttributes",{fids:[r.fid],values,expectedValues:Object.fromEntries(Object.keys(values).map(k=>[k,r.properties[k]]))}));closeForm();}catch(error){shell.querySelector(".gw-editor-form-error").textContent=error.message;}}}],C.attr);
}
async function deleteRows(l=currentLayer(),explicitFids=null){
 if(explicitFids){
  const e=enabledEntry(l);if(!e)return;
  if(e.session.info.canDelete===false)return say(e.session.info.deleteReason||"当前数据源不允许删除记录",true);
  const ids=explicitFids;
  if(!ids.length)return say("请先选择要删除的记录",true);
  const owner=doc(),revision=e.session.revision,single=ids.length===1;
  const body=single?'<p>将「'+esc(l.name)+'」的 FID '+esc(ids[0])+' 加入删除草稿。保存前可撤销。</p>':
   '<p>将 '+ids.length+' 条记录加入删除草稿，包含跨页选择。保存前可撤销。</p>';
  const yes=await confirmChoice(single?"删除行":"删除所选",body,[{text:"取消",value:false},{text:"删除到草稿",value:true,primary:true}],C.delete);
  if(yes)await queue(async()=>{
   if(doc()!==owner||!st()?.layers.includes(l)||entryFor(l)!==e||e.session.revision!==revision)
    throw Error("当前编辑会话已变化，请重新打开删除命令");
   return send(e,"delete",{fids:ids});
  });
  return;
 }
 const targets=[],blocked=[];
 for(const layer of (st()?.layers||[])){
  const e=entryFor(layer);
  if(!e||!["clean","dirty"].includes(e.session.state))continue;
  const ids=selectedIDs(layer);
  if(!ids.length)continue;
  if(e.session.info.canDelete===false){blocked.push({layer,reason:e.session.info.deleteReason||"数据源不允许删除"});continue;}
  targets.push({layer,entry:e,fids:ids,revision:e.session.revision});
 }
 if(!targets.length){
  if(blocked.length)return say("所选要素所在图层不允许删除："+blocked.map(b=>b.layer.name+"("+b.reason+")").join("、"),true);
  return say("当前没有可删除的选中要素",true);
 }
 const total=targets.reduce((acc,t)=>acc+t.fids.length,0),owner=doc();
 const listHtml=targets.length===1
  ?'<p>将「'+esc(targets[0].layer.name)+'」中选中的 <strong>'+total+'</strong> 个要素加入删除草稿。保存前可撤销。</p>'
  :'<p>将以下 '+targets.length+' 个图层中共 <strong>'+total+'</strong> 个选中要素加入删除草稿（保存前可撤销）：</p><ul style="margin:6px 0 4px 18px;padding:0;line-height:1.6">'+targets.map(t=>'<li>'+esc(t.layer.name)+'：'+t.fids.length+' 个</li>').join("")+'</ul>';
 const blockedHtml=blocked.length?'<p style="margin-top:6px;opacity:.78;font-size:11.5px">以下图层不支持删除，已跳过：'+blocked.map(b=>esc(b.layer.name)).join("、")+'</p>':"";
 const yes=await confirmChoice("删除要素",listHtml+blockedHtml,[{text:"取消",value:false},{text:"删除到草稿",value:true,primary:true}],C.delete);
 if(!yes)return;
 await queue(async()=>{
  if(doc()!==owner)throw Error("当前地图文档已切换，请重新执行删除");
  for(const t of targets){
   if(!st()?.layers.includes(t.layer)||entryFor(t.layer)!==t.entry||t.entry.session.revision!==t.revision)
    throw Error("图层「"+t.layer.name+"」的编辑会话已变化，请重新执行删除");
   await send(t.entry,"delete",{fids:t.fids});
  }
 });
 window.GWSystem?.clearSelection?.();
 window.GWAttributeTable?.adoptMapSelection?.([]);
 say("已将 "+total+" 个要素加入删除草稿（保存前可撤销）");
}
async function createFeatureDirect(l,geometry,customProps=null){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 if(e.session.info.canInsert===false)throw Error("当前图层不支持新增记录");
 if(e.session.info.spatial&&!e.session.info.geometryWritable)throw Error("当前图层暂不支持写入二维线性几何");
 const props={...defaults(e),...(customProps||{})};
 if(!e.session.info.spatial){
  const result=await queue(()=>send(e,"create",{properties:props,geometry:null}));
  return {fid:result?.changedFids?.[0]??null,layer:l,result};
 }
 if(!geometry)throw Error("缺少有效几何");
 const adapted=adaptGeometry(e,geometry),queuedAt=performance.now();
 const {result,frame}=await queue(()=>sendGeometry(e,"create",{properties:props,geometry:adapted,inputCRS:"EPSG:4326"},l,queuedAt));
 const timing=await frame;
 const key=result?.changedFids?.[0]??null;
 if(key&&layerIsVisible(l)){
  const revision=e.session.revision,documentId=doc();
  const row=result.displayPatch?.selection||(await request(e,"records",{fids:[key]})).rows[0];
  if(row?.displayGeometry&&revision===e.session.revision&&documentId===doc()&&layerIsVisible(l)){
   window.GWSystem.setSelection?.([{layer:l,feature:{type:"Feature",id:key,properties:row.properties,geometry:row.displayGeometry}}]);
  }
 }
 if(timing)reportGeometryFrame(timing,0);
 return {fid:key,layer:l,result};
}
async function replaceGeometryDirect(l,fid,geometry){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 if(!e.session.info.geometryWritable||e.session.info.canUpdate===false)throw Error("当前图层不支持替换几何");
 const adapted=adaptGeometry(e,geometry),queuedAt=performance.now();
 const {result,frame}=await queue(()=>sendGeometry(e,"replaceGeometry",{fids:[String(fid)],geometry:adapted,inputCRS:"EPSG:4326"},l,queuedAt));
 const timing=await frame;
 if(timing)reportGeometryFrame(timing,0);
 return result;
}
async function deleteFidsDirect(l,fids){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 if(e.session.info.canDelete===false)throw Error(e.session.info.deleteReason||"当前图层不支持删除");
 return queue(()=>send(e,"delete",{fids:fids.map(String)}));
}
async function previewTransformDirect(l,op,params){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 const {fids,...inner}=params||{};
 const data={fids:(fids||[]).map(String),method:op==="moveTo"?"move":op,params:inner};
 const res=await request(e,"command",{commandId:uid(),operation:"transform",previewOnly:true,...data});
 return {rows:res?.preview||res?.rows||[],revision:res?.revision};
}
async function applyTransformDirect(l,op,params){
 const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");
 const {fids,...inner}=params||{};
 const data={fids:(fids||[]).map(String),method:op==="moveTo"?"move":op,params:inner};
 const queuedAt=performance.now();
 const {result,frame}=await queue(()=>sendGeometry(e,"transform",data,l,queuedAt));
 const timing=await frame;
 if(timing)reportGeometryFrame(timing,0);
 return result;
}
function requestForLayer(l,kind,data){const e=enabledEntry(l);if(!e)throw Error("当前图层未开启编辑");return request(e,kind,data);}
function getVertexSketch(){return sketch?.kind==="vertices"?sketch:null;}
function editableLayers(){return (st()?.layers||[]).filter(l=>{const e=entryFor(l);return e&&["clean","dirty"].includes(e.session.state);});}
function selectedByLayer(){return (st()?.layers||[]).map(l=>({layer:l,entry:entryFor(l),fids:selectedIDs(l)})).filter(x=>x.fids.length>0);}
function setActiveLayer(l){if(!l||!st()?.layers?.includes(l))return;st().active=l.id;g()?.renderLayers?.();paintButtons();}
async function runCommandForLayer(id,l){
 const target=l||currentLayer();
 if(target)setActiveLayer(target);
 switch(id){
  case C.vertices:return editVertices(target);
  case C.replace:return create(target,true);
  case C.move:return transformDialog("move",target);
  case C.moveTo:return transformDialog("moveTo",target);
  case C.rotate:return transformDialog("rotate",target);
  case C.scale:return transformDialog("scale",target);
  default:return handle(id);
 }
}
async function calculate(l=currentLayer()){
 const e=enabledEntry(l);if(!e)return;let preview=null;
 const fields=e.session.schema.filter(f=>!f.readonly&&!window.GWAttributeTable?.isFieldReadOnly(l,f.name));
 if(!fields.length)return say("当前图层没有可计算的字段",true);
 const shell=form("计算字段",'<p>作用于当前跨页所选记录。计算结果进入同一草稿，一次撤销可恢复整批。</p><div class="gw-editor-fields"><label>目标字段<select id="gw-calc-field">'+fields.map(f=>'<option value="'+esc(f.name)+'">'+esc(f.name)+'</option>').join("")+'</select></label><label>表达式<textarea id="gw-calc-expression" rows="3">field("area") * 1.1</textarea></label></div><p>示例：<code>round(field("area") * 1.1, 3)</code>；<code>concat(field("name"), "-核查")</code>；<code>NULL</code>。支持field/coalesce/concat/upper/lower/trim/round/abs及四则运算。首批不执行Python代码块。</p><div id="gw-calc-result" class="gw-editor-feedback">先选择记录，再生成预览。</div>',[{text:"取消",run:closeForm},{text:"生成预览",run:async()=>{try{const fids=selectedIDs(l);if(!fids.length)throw Error("请先在表格中选择记录");const data={fids,field:$("gw-calc-field").value,expression:$("gw-calc-expression").value};const result=await request(e,"command",{commandId:uid(),operation:"calculate",previewOnly:true,...data});preview={...data,revision:result.revision};$("gw-calc-result").innerHTML="预览 "+result.count+" 条：<br>"+result.preview.slice(0,10).map(r=>esc(r.fid)+": "+esc(r.before)+" → "+esc(r.after)).join("<br>");}catch(error){preview=null;$("gw-calc-result").textContent=error.message;}}},{text:"应用到草稿",primary:true,run:async()=>{if(!preview||preview.revision!==e.session.revision){$("gw-calc-result").textContent="请重新生成预览";return;}try{await queue(()=>send(e,"calculate",preview));closeForm();}catch(error){$("gw-calc-result").textContent=error.message;}}}],C.modify);
 shell.querySelectorAll("select,textarea").forEach(x=>x.addEventListener("input",()=>{preview=null;$("gw-calc-result").textContent="参数已变更，请重新生成预览";}));
}
function selectedRows(e,l){const ids=selectedIDs(l);if(!ids.length)throw Error("请先选择目标记录");if(ids.some(id=>!id.startsWith("temp:")&&!Number.isSafeInteger(Number(id))))throw Error("超大源FID的属性可编辑；首批地图几何工具暂不支持精确显示，请勿通过地图改几何");return request(e,"records",{fids:ids}).then(r=>r.rows);}
function coordinateBounds(rows){const b=[Infinity,Infinity,-Infinity,-Infinity];let count=0;const walk=x=>{if(Array.isArray(x)&&typeof x[0]==="number"&&typeof x[1]==="number"){b[0]=Math.min(b[0],x[0]);b[1]=Math.min(b[1],x[1]);b[2]=Math.max(b[2],x[0]);b[3]=Math.max(b[3],x[1]);count++;}else if(Array.isArray(x))x.forEach(walk);};rows.forEach(r=>walk(r.geometry?.coordinates));if(!count)throw Error("所选记录没有几何");return b;}
async function transformDialog(method,l=currentLayer()){
 const e=enabledEntry(l);if(!e)return;if(!e.session.info.geometryWritable)return say("曲线或ZM要素尚未通过几何修改验收，原始维度保持不变",true);
 const rows=await selectedRows(e,l),b=coordinateBounds(rows),x=(b[0]+b[2])/2,y=(b[1]+b[3])/2;
 const move=method==="move"||method==="moveTo";
 const body='<p>已选 '+rows.length+' 条。源坐标单位：'+esc(e.session.info.linearUnit)+ '。几何预览不会写入草稿。</p><div class="gw-editor-fields">'+(method==="moveTo"?'<label>方式<select id="gw-edit-move-kind"><option value="absolute">将选集包络中心移动到XY</option><option value="delta">ΔX / ΔY</option><option value="direction">北起顺时针方位角 / 距离</option></select></label>':'')+(move?'<label id="gw-edit-p1-label">'+(method==="moveTo"?"目标X":"ΔX")+'<input id="gw-edit-p1" type="number" step="any" value="'+(method==="moveTo"?x:10)+'"></label><label id="gw-edit-p2-label">'+(method==="moveTo"?"目标Y":"ΔY")+'<input id="gw-edit-p2" type="number" step="any" value="'+(method==="moveTo"?y:0)+'"></label>':'<label>'+(method==="rotate"?"逆时针旋转角度（度）":"等比缩放比例")+'<input id="gw-edit-p1" type="number" step="any" value="'+(method==="rotate"?15:1.1)+'"></label>')+'<label>基点X（操作坐标系）<input id="gw-edit-anchor-x" type="number" step="any" value="'+x+'"></label><label>基点Y（操作坐标系）<input id="gw-edit-anchor-y" type="number" step="any" value="'+y+'"></label><label>操作坐标系（投影EPSG；空为源坐标系）<input id="gw-edit-operation-crs" placeholder="例如 EPSG:4549"></label></div><p>地理坐标图层必须明确填写平面操作坐标系。填写后，基点和XY/距离均按该坐标系单位输入。</p><div class="gw-editor-form-error" role="alert"></div>';
 const shell=form(method==="move"?"移动要素":method==="moveTo"?"移动至":method==="rotate"?"旋转":"缩放",body,[{text:"取消",run:closeForm},{text:"生成几何预览",primary:true,run:async shell=>{try{const v=id=>{const input=$(id);if(!input||input.value.trim()===""||!Number.isFinite(Number(input.value)))throw Error("请填写有效数值");return Number(input.value);};const params={anchorX:v("gw-edit-anchor-x"),anchorY:v("gw-edit-anchor-y"),operationCRS:$("gw-edit-operation-crs").value.trim()};const p1=v("gw-edit-p1"),p2=move?v("gw-edit-p2"):0;
 if(method==="move"){params.dx=p1;params.dy=p2;}else if(method==="moveTo"){const kind=$("gw-edit-move-kind").value;if(kind==="absolute"){params.dx=p1-params.anchorX;params.dy=p2-params.anchorY;}else if(kind==="direction"){if(p2<0)throw Error("距离不能为负");params.dx=Math.sin(p1*Math.PI/180)*p2;params.dy=Math.cos(p1*Math.PI/180)*p2;}else{params.dx=p1;params.dy=p2;}}else if(method==="rotate")params.angle=p1;else params.scale=p1;
 const data={fids:rows.map(r=>r.fid),method:move?"move":method,params};const result=await request(e,"command",{commandId:uid(),operation:"transform",previewOnly:true,...data});closeForm();pending={entry:e,layer:l,operation:"transform",data,rows:result.preview,revision:result.revision};contextMode="preview";showContext(e);renderPending();}catch(error){shell.querySelector(".gw-editor-form-error").textContent=error.message;}}}],method==="move"?C.move:method==="moveTo"?C.moveTo:method==="rotate"?C.rotate:C.scale);
 $("gw-edit-operation-crs").addEventListener("input",()=>{$("gw-edit-anchor-x").value="";$("gw-edit-anchor-y").value="";});
}
function defaults(e){const today=new Date(),date=today.getFullYear()+"-"+String(today.getMonth()+1).padStart(2,"0")+"-"+String(today.getDate()).padStart(2,"0");return Object.fromEntries(e.session.schema.filter(f=>!f.readonly).map(f=>[f.name,f.default?null:f.nullable?null:f.type==="String"?"":f.subtype==="Boolean"?false:f.type==="Date"?date:f.type==="DateTime"?date+"T00:00:00":f.type==="Time"?"00:00:00":"0"]));}
function showContext(e,mode=contextMode){contextEntry=e;contextMode=mode;g()?.rightTab?.("details");g()?.togglePanel?.("right",false);renderContext();}
function renderContext(){
 const host=$("inspector-body");if(!host||!contextEntry||!layerViews(contextEntry).length)return;
 if(document.querySelector(".dock-tab.active[data-righttab]")?.dataset.righttab!=="details")return;
 let panel=$("gw-editor-context");if(!panel){panel=document.createElement("section");panel.id="gw-editor-context";panel.className="gw-editor-context";host.prepend(panel);}
 const e=contextEntry,sk=sketch?.entry===e?sketch:null,pr=pending?.entry===e?pending:null;
 let content='<header><b>编辑 · '+esc(e.session.layer)+'</b><button type="button" data-editor-action="hide-context" data-gw-tip-desc="收起编辑参数">×</button></header><p>状态：'+esc(({clean:"编辑中，无修改",dirty:"编辑中，有草稿",conflict:"待处理源冲突",unknown:"提交结果待核查",committing:"正在提交"})[e.session.state]||e.session.state)+' · '+sum(e.session.counts)+' 项净变化</p>';
 if(pr)content+='<p>当前为几何预览，尚未写入草稿。应用后可统一撤销。</p><div class="gw-editor-actions"><button data-editor-action="cancel-preview">取消预览</button><button class="gw-primary" data-editor-action="apply-preview">应用到草稿</button></div>';
 else if(sk){content+='<p>'+esc(sk.kind==="vertices"?"拖动蓝色折点；未动的源坐标不会被重投影写回":sk.kind==="replace"?"在地图绘制新几何，原FID和属性保留":"单击绘制；线/面双击完成。参数和几何都只进入草稿")+'</p>';
 if(sk.kind==="create")content+=fieldInputs(e,sk.properties||defaults(e),null,true);
 content+='<div class="gw-editor-actions"><button data-editor-action="cancel-preview">取消绘制</button><button class="gw-primary" data-editor-action="apply-sketch">应用到草稿</button></div><div class="gw-editor-form-error" role="alert"></div>';
 }else content+='<p>新增 '+e.session.counts.added+' · 修改 '+e.session.counts.modified+' · 删除 '+e.session.counts.deleted+'</p><p>可撤销 '+e.session.undo+' 步；下一步：'+esc(e.session.nextUndo||"—")+'</p><div class="gw-editor-actions"><button data-editor-action="undo">撤销</button><button data-editor-action="redo">重做</button><button data-editor-action="history">修改/操作清单</button></div><p>受保护草稿已保存。保存编辑才写回来源；保存工程只保存工程配置。</p><p class="gw-copyable">'+esc(e.session.path)+'</p>';
 panel.innerHTML=content;enhanceTypedForm(panel);window.GWUI?.bind(panel);
}
async function create(l=currentLayer(),replace=false){
 const e=enabledEntry(l);if(!e)return;if(e.session.info.spatial&&!e.session.info.geometryWritable)return say("首批仅创建二维线性几何，曲线/ZM来源保留属性编辑",true);
 if(!await resolvePreview())return;
 if(!e.session.info.spatial){const props=defaults(e);form("添加非空间记录",fieldInputs(e,props,null,true)+'<div class="gw-editor-form-error"></div>',[{text:"取消",run:closeForm},{text:"添加到草稿",primary:true,run:async shell=>{try{await queue(()=>send(e,"create",{properties:valuesFrom(shell,e),geometry:null}));closeForm();}catch(error){shell.querySelector(".gw-editor-form-error").textContent=error.message;}}}],C.create);return;}
 if(!layerIsVisible(l))return say("请先显示目标图层，再绘制或替换几何",true);
  let target=null;if(replace){const rows=await selectedRows(e,l);if(rows.length!==1)return say("替换几何一次选择一个目标",true);target=rows[0];}
 sketch={entry:e,layer:l,kind:replace?"replace":"create",geometryKind:l.kind,points:[],geometry:null,properties:defaults(e),target};
 registerTools();const tool=drawingTool(l.kind);window.GWInteraction.setTool(tool,{silent:true});say("在地图上绘制；点单击完成，线和面双击完成后立即进入编辑工作区");
}
function geometryFromPoints(sk){const p=sk.points.map(x=>[x.lng,x.lat]);if(sk.geometryKind==="point"){if(p.length<1)throw Error("请先单击地图放置点");return {type:"Point",coordinates:p.at(-1)};}if(sk.geometryKind==="line"){if(p.length<2)throw Error("折线至少需要2个不同点");return {type:"LineString",coordinates:p};}if(p.length<3)throw Error("面至少需要3个不同点");return {type:"Polygon",coordinates:[[...p,p[0]]]};}
function adaptGeometry(e,geometry){const type=e.session.info.geometryType||"";if(type.startsWith("Multi")&&!geometry.type.startsWith("Multi"))return {type:"Multi"+geometry.type,coordinates:[geometry.coordinates]};return geometry;}
function waitForDraftPaint(e,l,documentId,revision){
 const current=()=>doc()===documentId&&e.session.revision===revision&&layerIsVisible(l);
 if(!current())return Promise.resolve("superseded");
 const map=st()?.map?.raw,overlay=e.layerDisplays.get(l)?.overlay;
 if(e.view?.revision!==revision||e.view?.documentId!==documentId||
    !overlay||!map?.isSourceLoaded||!map.on||!map.off)return Promise.resolve("unavailable");
 return new Promise(resolve=>{
  const done=state=>{clearTimeout(timer);map.off("render",render);resolve(state);};
  const render=()=>{
   if(!current()||st()?.map?.raw!==map||e.layerDisplays.get(l)?.overlay!==overlay){done("superseded");return;}
   if(map.getSource(overlay.id)&&map.isSourceLoaded(overlay.id))done("rendered");
  };
  const timer=setTimeout(()=>done(current()?"timeout":"superseded"),650);
  map.on("render",render);
  map.triggerRepaint?.();
 });
}
async function applySketch(){
 if(applyingSketch)return;applyingSketch=true;
 const sk=sketch;if(!sk){applyingSketch=false;return;}const e=sk.entry;
 const queuedAt=performance.now();
 let timing=null,selectionStarted=0;
 try{
 let operation,data;if(sk.kind==="vertices"){if(!sk.edits.size)throw Error("没有折点修改");operation="editVertices";data={fids:[sk.target.fid],edits:[...sk.edits.values()]};}else{const geometry=adaptGeometry(e,sk.geometry||geometryFromPoints(sk));operation=sk.kind==="replace"?"replaceGeometry":"create";data=sk.kind==="replace"?{fids:[sk.target.fid],geometry,inputCRS:"EPSG:4326"}:{properties:$("gw-editor-context")?valuesFrom($("gw-editor-context"),e):sk.properties,geometry,inputCRS:"EPSG:4326"};}
  const {result,frame}=await queue(()=>sendGeometry(e,operation,data,sk.layer,queuedAt));
  sk.finished=true;
  timing=await frame;
  selectionStarted=performance.now();
  if(sketch!==sk)return;
  const visible=isSketchVisible(sk);
  sketch=null;
  if(!visible)return;
  const key=operation==="create"?result.changedFids?.[0]:sk.target?.fid;
  window.GWLivePreview?.clear();window.GWInteraction.setTool("select",{silent:true});
  if(key&&layerIsVisible(sk.layer)){
   const revision=e.session.revision,documentId=doc();
   const row=result.displayPatch?.selection||(await request(e,"records",{fids:[key]})).rows[0];
   if(row?.displayGeometry&&revision===e.session.revision&&documentId===doc()&&layerIsVisible(sk.layer))window.GWSystem.setSelection?.([{layer:sk.layer,feature:{type:"Feature",id:key,properties:row.properties,geometry:row.displayGeometry}}]);
  }
  say("已进入编辑工作区，可直接选择和编辑节点，保存编辑才写回来源");
 }catch(error){if(sketch===sk)sk.geometry=null;const el=$("gw-editor-context")?.querySelector(".gw-editor-form-error");if(el)el.textContent=error.message;else say(error.message,true);}finally{
  applyingSketch=false;
  if(timing)reportGeometryFrame(timing,performance.now()-selectionStarted);
 }
}
function cancelPreview(){clearPendingDisplay(pending);pending=null;if(sketch?.kind==="vertices")resetNodeDrag(sketch,true);sketch=null;window.GWLivePreview?.clear();contextMode="summary";renderContext();window.GWInteraction?.setTool?.("navpan",{silent:true});}
async function applyPreview(){if(!pending)return;const p=pending;if(p.entry.session.revision!==p.revision){say("编辑状态已变化，请重新生成预览",true);return;}clearPendingDisplay(p);pending=null;try{await queue(()=>send(p.entry,p.operation,p.data));showContext(p.entry,"summary");say("几何预览已应用到草稿");}catch(error){pending=p;renderPending();showContext(p.entry,"preview");}}
function hasUnappliedSketch(){
 return !!(sketch&&!sketch.finished&&(sketch.geometry||sketch.points?.length||sketch.edits?.size));
}
async function resolvePreview(){if(!pending&&!hasUnappliedSketch())return true;const choice=await confirmChoice("处理未完成预览","<p>地图中还有尚未应用的几何预览。</p>",[{text:"取消切换",value:null},{text:"放弃预览并继续",value:"discard"},{text:"应用预览后继续",value:"apply",primary:true}]);if(choice==="discard"){cancelPreview();return true;}if(choice==="apply"){if(pending)await applyPreview();else await applySketch();return !pending&&!hasUnappliedSketch();}return false;}

async function loadNodeWindow(){
 const sk=sketch,documentId=doc(),map=st()?.map?.raw;
 if(sk?.kind!=="vertices"||!map||!isSketchVisible(sk)||sk.drag||sk.submitting)return;
 const b=map.getBounds(),bbox=[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()];
 const fid=sk.target.fid,revision=sk.entry.session.revision;
 const key=JSON.stringify([documentId,fid,revision,bbox]);
 if(sk.window?.key===key)return sk.window.promise;
 const job={key,promise:null};
 sk.window=job;
 const current=()=>sketch===sk&&sk.window===job&&doc()===documentId&&sk.target.fid===fid&&
  sk.entry.session.revision===revision&&isSketchVisible(sk);
 job.promise=(async()=>{
  try{
   const result=await api("vertices-window",payload(sk.entry,{fid,bbox,limit:1000,allowMissing:true}));
   if(!current())return;
   if(result.missing){sketch=null;window.GWLivePreview?.clear();return;}
   if(result.revision!==revision||sk.drag||sk.submitting||sk.edits.size){sk.window=null;return;}
   sk.paths=result.paths;sk.windowComplete=!result.hasMore;showVertexPath();
   if(result.hasMore)say("当前视野节点较多，请放大到需要修改的位置");
  }catch(error){
   if(!current())return;
   sk.window=null;
   if(error.code==="FEATURE_MISSING"){sketch=null;window.GWLivePreview?.clear();return;}
   say(error.message,true);
  }
 })();
 return job.promise;
}
async function nodePick(l,fid){
 if(busy||fid==null||String(fid)===""||!layerIsVisible(l))return;
 const e=enabledEntry(l);
 if(!e||!e.session.info.geometryWritable||e.session.info.canUpdate===false)return;
 if(!selectedIDs(l).includes(String(fid))){
  say("仅可编辑当前已选中的要素，请先使用要素选择工具选中目标",true);
  return;
 }
 if(sketch?.kind==="vertices"&&sketch.edits.size)return;
 sketch={entry:e,layer:l,kind:"vertices",target:{fid:String(fid)},geometry:null,paths:[],edits:new Map(),points:[]};
 window.GWLivePreview?.clear();
 window.GWInteraction.setTool("editor-vertices",{silent:true});
 window.GWEditorAdvPanels?.onVertexTargetChanged?.(l,String(fid));
 await loadNodeWindow();
}

async function editVertices(l=currentLayer()){
 const e=enabledEntry(l);if(!e||!e.session.info.geometryWritable)return say("当前来源不支持节点修改",true);
 if(!await resolvePreview())return;
 const ids=selectedIDs(l);
 if(ids.length===1&&layerIsVisible(l))return nodePick(l,ids[0]);
 sketch=null;window.GWInteraction.setTool("editor-vertices",{silent:true});say("请在地图上点击需要编辑节点的要素");
}

const drawingTool=kind=>kind==="point"?"editor-point":kind==="line"?"editor-line":"editor-polygon";
function editorToolActive(sk){
 const expected=sk.kind==="vertices"?"editor-vertices":drawingTool(sk.geometryKind);
 return window.GWInteraction?.activeTool===expected;
}
function isSketchVisible(sk){
 return sketch===sk&&layerIsVisible(sk.layer)&&entryFor(sk.layer)===sk.entry&&editorToolActive(sk);
}
function restoreNodeDrag(sk,drag){
 if(!drag)return;
 drag.item.coordinate=drag.original;
 if(sk.paths[drag.alias])sk.paths[drag.alias].coordinate=drag.original;
 if(isSketchVisible(sk))showVertexPath();
}
function resetNodeDrag(sk,restore=false){
 const drag=sk.drag;
 if(!drag)return;
 sk.drag=null;
 sk.edits.clear();
 if(drag.container.hasPointerCapture?.(drag.pointerId))drag.container.releasePointerCapture(drag.pointerId);
 if(restore)restoreNodeDrag(sk,drag);
}
function nodeNeighbors(sk,index){
 const item=sk.paths[index],path=item.path,position=path.at(-1);
 if(!path.length)return {neighbors:[]};
 const parent=path.slice(0,-1);
 const samePart=other=>other.path.length===path.length&&parent.every((part,i)=>other.path[i]===part);
 let previous,next,first,last,lastPosition=-1;
 for(let i=0;i<sk.paths.length;i++){
  const other=sk.paths[i];
  if(!samePart(other))continue;
  const at=other.path.at(-1);
  if(at===position-1)previous=i;
  if(at===position+1)next=i;
  if(at===0)first=i;
  if(at>lastPosition){last=i;lastPosition=at;}
 }
 let alias;
 if(sk.windowComplete&&sk.layer.kind==="polygon"&&first!==undefined&&lastPosition>=3&&
    sk.paths[first].coordinate.every((value,i)=>value===sk.paths[last].coordinate[i])){
  if(index===first){alias=last;previous=sk.paths.findIndex(other=>samePart(other)&&other.path.at(-1)===lastPosition-1);}
  if(index===last){alias=first;next=sk.paths.findIndex(other=>samePart(other)&&other.path.at(-1)===1);}
 }
 return {neighbors:[previous,next],alias};
}
function scheduleNodeWindow(sk){
 clearTimeout(sk.nodeTimer);
 sk.nodeTimer=setTimeout(()=>{
  if(isSketchVisible(sk)&&!sk.drag&&!sk.submitting)void loadNodeWindow();
 },120);
}
function showVertexPath(){
 const sk=sketch;
 if(sk?.kind!=="vertices"||!isSketchVisible(sk))return;
 window.GWLivePreview?.showNodes?.(sk.paths.map(p=>L.latLng(p.coordinate[1],p.coordinate[0])));
}
function installPointer(){
 const container=st()?.map?.getContainer();
 if(!container||container.dataset.gwEditorPointer)return;
 container.dataset.gwEditorPointer="1";
 st().map.raw.on("moveend",scheduleViewRefresh);
 const position=(event,opts)=>{
  if(window.GWSnapper?.resolveEvent){
   const snapped=window.GWSnapper.resolveEvent(event,opts);
   if(snapped)return snapped;
  }
  const box=container.getBoundingClientRect(),p=st().map.raw.unproject([event.clientX-box.left,event.clientY-box.top]);
  return {lat:p.lat,lng:p.lng};
 };
 container.addEventListener("click",event=>{
  const sk=sketch;
  if(!sk||sk.geometry||sk.kind==="vertices"||!isSketchVisible(sk))return;
  event.preventDefault();event.stopImmediatePropagation();
  const p=position(event),old=sk.points.at(-1);
  if(old&&st().map.latLngToContainerPoint(old).distanceTo(st().map.latLngToContainerPoint(p))<3)return;
  if(sk.geometryKind==="point")sk.points=[p];else sk.points.push(p);
  window.GWLivePreview.showPath(sk.geometryKind,sk.points,null,true);
  if(sk.geometryKind==="point"){sk.geometry=geometryFromPoints(sk);void applySketch();}
 },true);
 container.addEventListener("dblclick",event=>{
  const sk=sketch;
  if(!sk||sk.kind==="vertices"||!isSketchVisible(sk))return;
  event.preventDefault();event.stopImmediatePropagation();
  try{
   sk.geometry=geometryFromPoints(sk);
   window.GWLivePreview.showPath(sk.geometryKind,sk.points,null,true);
   void applySketch();
  }catch(error){say(error.message,true);}
 },true);
 container.addEventListener("pointerdown",event=>{
  const sk=sketch;
  if(event.button!==0||busy||sk?.kind!=="vertices"||sk.submitting||!isSketchVisible(sk))return;
  const pixel=st().map.latLngToContainerPoint(position(event));
  let best=null;
  for(const [index,item] of sk.paths.entries()){
   const [x,y]=item.coordinate;
   const distance=st().map.latLngToContainerPoint(L.latLng(y,x)).distanceTo(pixel);
   if(distance<=10&&(!best||distance<best.distance))best={index,item,distance};
  }
  if(!best)return;
  event.preventDefault();event.stopImmediatePropagation();
  sk.drag={index:best.index,item:best.item,original:best.item.coordinate,container,pointerId:event.pointerId,...nodeNeighbors(sk,best.index)};
  if(event.isTrusted)container.setPointerCapture(event.pointerId);
 },true);
 container.addEventListener("pointermove",event=>{
  const sk=sketch;
  if(!sk||!isSketchVisible(sk))return;
  if(sk.drag?.pointerId===event.pointerId){
   event.preventDefault();event.stopImmediatePropagation();
   const point=position(event,{excludeFeature:{fid:sk.target?.fid}});
   const {item,index,neighbors,alias}=sk.drag,path=item.path;
   item.coordinate=[point.lng,point.lat];
   if(alias!==undefined)sk.paths[alias].coordinate=item.coordinate;
   sk.edits.set(path.join("."),{path,coordinate:item.coordinate});
   window.GWLivePreview.moveNode(index,point,neighbors,alias);
  }else if(sk.kind==="vertices"){
   position(event,{excludeFeature:{fid:sk.target?.fid}});
  }else if(sk.kind!=="vertices"&&!sk.geometry){
   const point=position(event);
   window.GWLivePreview.showPath(sk.geometryKind,sk.points,point,true);
  }
 },true);
 container.addEventListener("pointerleave",()=>{
  if(sketch&&isSketchVisible(sketch))window.GWSnapper?.clearIndicator?.();
 });
 container.addEventListener("pointerup",event=>{
  const sk=sketch;
  if(sk?.drag?.pointerId!==event.pointerId)return;
  const edits=[...sk.edits.values()],drag=sk.drag;
  resetNodeDrag(sk);
  if(!isSketchVisible(sk)||!edits.length)return;
  sk.submitting=true;
  const queuedAt=performance.now();
  void queue(async()=>{
   if(isSketchVisible(sk)){
    const {frame}=await sendGeometry(sk.entry,"editVertices",{fids:[sk.target.fid],edits},sk.layer,queuedAt);
    void frame.then(timing=>reportGeometryFrame(timing)).catch(error=>say(error.message,true));
    window.GWEditorAdvPanels?.onVertexEdited?.(sk.layer,String(sk.target.fid),edits);
   }
  }).catch(()=>{if(sketch===sk)restoreNodeDrag(sk,drag);}).finally(()=>{
   sk.submitting=false;
   if(sketch===sk&&isSketchVisible(sk))scheduleNodeWindow(sk);
  });
 },true);
 container.addEventListener("pointercancel",event=>{
  const sk=sketch;
  if(sk?.drag?.pointerId!==event.pointerId)return;
  resetNodeDrag(sk,true);
  sk.window=null;
  void loadNodeWindow();
 },true);
}

function registerTools(){
 for(const [id,mode] of [["editor-point","point"],["editor-line","line"],["editor-polygon","polygon"],["editor-vertices","vertices"]]){
  window.GWInteraction?.registerTool?.(id,{
   label:"编辑："+mode,mode:"editor",
   aliases:[id==="editor-vertices"?C.vertices:sketch?.kind==="replace"?C.replace:C.create],
   ownerCommand:id==="editor-vertices"?C.vertices:C.create,
   onActivate:()=>{st()?.map?.dragging?.disable?.();st()?.map?.raw?.doubleClickZoom?.disable?.();},
   onDeactivate:()=>{
    if(id==="editor-vertices"&&sketch?.kind==="vertices"){resetNodeDrag(sketch);sketch=null;}
    window.GWLivePreview?.clear();st()?.map?.raw?.doubleClickZoom?.enable?.();
   },
   beforeLeave:next=>{
    if(!hasUnappliedSketch())return true;
    void resolvePreview().then(ok=>{if(ok)window.GWInteraction.setTool(next,{silent:true});});
    return false;
   }
  });
 }
}
function removeLayerDisplay(e,l){
 const rendered=e.layerDisplays.get(l);
 if(!rendered)return;
 rendered.overlay?.remove();
 rendered.source?.setEditorHidden?.([]);
 e.layerDisplays.delete(l);
}

function dropOverlay(e){
 e.overlayRequest=null;
 e.view=null;
 for(const l of e.layerDisplays.keys())removeLayerDisplay(e,l);
}

function overlayFeature(change){
 if(!change?.row?.displayGeometry)return null;
 return {type:"Feature",id:change.fid,properties:{...change.row.properties,__gw_editor_fid:String(change.fid)},geometry:change.row.displayGeometry};
}
function renderOverlay(e,patch=null){
 const state=st(),map=state?.map;
 const layers=map?shownViews(e):[];
 for(const l of e.layerDisplays.keys())if(!layers.includes(l))removeLayerDisplay(e,l);
 const view=e.view?.documentId===doc()&&e.view.revision===e.session.revision?e.view:null;
 const changes=view?.changes||[];
 if(!changes.length){
  for(const l of e.layerDisplays.keys())removeLayerDisplay(e,l);
  return;
 }
 const update=layers.filter(l=>{
  const display=e.layerDisplays.get(l);
  return display?.view!==view||display.source!==state.geo.get(l.id);
 });
 if(!update.length)return;
 let hidden,data;
 const hiddenIds=()=>hidden||=(changes.filter(change=>change.hideSource).map(change=>change.fid));
 const collection=()=>data||={type:"FeatureCollection",features:changes.map(overlayFeature).filter(Boolean)};
 let mounted=false;
 for(const l of update){
  const source=state.geo.get(l.id),existing=e.layerDisplays.get(l);
  if(existing&&existing.source!==source)removeLayerDisplay(e,l);
  let overlay=existing?.source===source?existing?.overlay:null;
  if(patch&&overlay?.patchEditorFeature&&existing.view===patch.prior){
   if(!!patch.previous?.hideSource!==!!patch.change?.hideSource)source?.setEditorHidden?.(hiddenIds());
   overlay.patchEditorFeature(patch.fid,overlayFeature(patch.change));
   if(!overlay.data.length){overlay.remove();overlay=null;}
  }else{
   source?.setEditorHidden?.(hiddenIds());
   const full=collection();
   if(full.features.length){
    if(overlay)overlay.setData(full);
    else{
     overlay=L.geoJSON(full,{color:l.color,opacity:.42,weight:2});
     overlay._gwEditorOverlay=true;
     overlay.addTo(map);
     mounted=true;
    }
   }else{overlay?.remove();overlay=null;}
  }
  overlay?.select(selectedIDs(l));
  e.layerDisplays.set(l,{source,view,overlay});
 }
 if(mounted)g()?.bringToFront?.();
}

function clearPendingDisplay(p){
 p?.overlay?.remove();
 if(p)p.overlay=null;
}
function renderPending(){
 const p=pending;
 if(!p)return;
 if(!layerIsVisible(p.layer)||entryFor(p.layer)!==p.entry){
  clearPendingDisplay(p);
  return;
 }
 if(p.overlay?.map===st().map)return;
 clearPendingDisplay(p);
 const features=p.rows.filter(row=>row.displayGeometry).map(row=>({type:"Feature",id:row.fid,properties:row.properties,geometry:row.displayGeometry}));
 p.overlay=L.geoJSON({type:"FeatureCollection",features},{color:p.layer.color,opacity:.18,weight:3});
 p.overlay._gwEditorOverlay=true;
 p.overlay.addTo(st().map);
 g()?.bringToFront?.();
}

function bringLayerToFront(l){
 entryFor(l)?.layerDisplays.get(l)?.overlay?.bringToFront();
 if(pending?.layer===l)pending.overlay?.bringToFront();
}

function onLayerVisibilityChanged(){
 for(const e of mapEntries()){
  renderOverlay(e);
  if(!shownViews(e).length)e.overlayRequest=null;
  else if(e.session.dirty)void loadOverlay(e).catch(error=>say(error.message,true));
 }
 renderPending();
 const sk=sketch;
 if(!sk||!editorToolActive(sk))return;
 if(!isSketchVisible(sk)){
  if(sk.kind==="vertices"){resetNodeDrag(sk);sk.window=null;sk.paths=[];}
  window.GWLivePreview?.clear();
 }else if(sk.kind==="vertices")void loadNodeWindow();
 else if(sk.points.length)window.GWLivePreview?.showPath(sk.geometryKind,sk.points);
}

function pickOverlay(event,tool){
 if(!["select","selectbox","identify","editor-vertices"].includes(tool))return false;
 const raw=st()?.map?.raw;if(!raw)return false;
 const byRenderId=new Map();
 for(const e of mapEntries())for(const [l,display] of e.layerDisplays){
  if(!layerIsVisible(l)||!display.overlay?.map)continue;
  if(tool!=="identify"&&!(window.GWSystem?.selectionAcceptsLayer?.(l)??true))continue;
  for(const id of display.overlay._layers)if(raw.getLayer(id))byRenderId.set(id,{e,l,display});
 }
 if(!byRenderId.size)return false;
 const layerIds=[...byRenderId.keys()];
 const findHit=list=>list.find(item=>{
  const owner=byRenderId.get(item.layer.id);
  const fid=item.properties?.__gw_editor_fid;
  return typeof fid==="string"&&owner?.display.view.changes.some(change=>change.fid===fid&&change.row?.displayGeometry);
 });
 let hit=findHit(raw.queryRenderedFeatures(event.point,{layers:layerIds}));
 if(!hit&&event.point&&typeof event.point.x==="number"){
  hit=findHit(raw.queryRenderedFeatures([[event.point.x-6,event.point.y-6],[event.point.x+6,event.point.y+6]],{layers:layerIds}));
 }
 if(!hit)return false;
 const {e,l}=byRenderId.get(hit.layer.id),fid=hit.properties.__gw_editor_fid;
 event.gwHit=true;
 if(tool==="editor-vertices"){void nodePick(l,fid);return true;}
 const documentId=doc();
 void request(e,"records",{fids:[fid],allowMissing:true}).then(result=>{
  if(doc()!==documentId||window.GWInteraction.activeTool!==tool||!layerIsVisible(l)||entryFor(l)!==e)return;
  const r=result.rows[0];if(!r)return;
  const feature={type:"Feature",id:r.fid,properties:r.properties,geometry:r.displayGeometry};
  if(tool==="identify")window.GWSystem.identifyFeature(l,feature,L.latLng(event.lngLat.lat,event.lngLat.lng));
  else window.GWSystem.selectFeature(l,feature,event.originalEvent);
 }).catch(error=>say(error.message,true));
 return true;
}
async function selectOverlayInShape(shape){
 const out=[];
 if(!shape?.geometry)return out;
 for(const e of mapEntries()){
  for(const [l,display] of e.layerDisplays){
   if(!layerIsVisible(l)||!(window.GWSystem?.selectionAcceptsLayer?.(l)??true))continue;
   const features=(display.view?.changes||[]).filter(c=>c?.row?.displayGeometry).map(c=>({
    type:"Feature",id:c.fid,properties:c.row.properties||{},geometry:c.row.displayGeometry
   }));
   if(!features.length)continue;
   try{
    const res=await window.GWSystem.api("/api/select/spatial",{method:"POST",data:{target:features,reference:[shape],relation:"intersects",crs:"EPSG:3857"}});
    for(const idx of (res.indices||[])){
     if(features[idx])out.push({layer:l,feature:features[idx]});
    }
   }catch(_){
    const b=L.geoJSON(shape).getBounds();
    for(const f of features){
     const fb=L.geoJSON(f).getBounds();
     if(b.isValid()&&fb.isValid()&&b.intersects(fb))out.push({layer:l,feature:f});
    }
   }
  }
 }
 return out;
}

function onSelectionChanged(){for(const e of mapEntries())for(const [layer,display] of e.layerDisplays)display.overlay?.select(selectedIDs(layer));if(contextMode==="summary")renderContext();paintButtons();window.GWEditorAttributes?.onSelectionChanged?.();window.GWEditorFeaturePanels?.onStateChanged?.();window.GWEditorAdvPanels?.onStateChanged?.();}

function tableToolbar(l){
 const e=entryFor(l),state=e?"编辑中 · "+sum(e.session.counts)+" 项未保存":"浏览";
 const b=(action,text,disabled=false)=>'<button type="button" data-editor-action="'+action+'" '+(disabled?'disabled':'')+'>'+text+'</button>';
 return '<div class="gw-editor-tablebar" data-editor-layer="'+esc(l.id)+'"><span>'+state+'</span>'+b("create",l.kind==="table"?"添加行":"创建要素",!e||busy||e.session.info.canInsert===false||e.session.info.spatial&&!e.session.info.geometryWritable)+b("delete","删除所选",!e||busy||e.session.info.canDelete===false||!selectedIDs(l).length)+b("calculate","计算字段",!e||busy||e.session.info.canUpdate===false)+b("fields","字段与来源能力")+'</div>';
}

function commandEnabled(id){
 const name=Object.keys(C).find(key=>C[key]===id);if(!name)return true;
 const on=editingMaps.has(doc()),e=entryFor(currentLayer()),working=busy||stoppingMaps.has(doc())||joiningMaps.has(doc());
 if(name==="start")return !working&&!on;
 if(name==="save"||name==="stop")return !working&&on;
 if(name==="undo"||name==="redo")return !working&&on&&mapEntries().some(x=>Number(x.session?.[name])>0);
 if(name==="create"){
  if(working||!on)return false;
  return mapEntries().some(x=>["clean","dirty"].includes(x.session.state)&&x.session.info.canInsert!==false&&(!x.session.info.spatial||x.session.info.geometryWritable));
 }
 if(name==="modify"){
  if(working||!on)return false;
  return mapEntries().some(x=>["clean","dirty"].includes(x.session.state));
 }
 if(name==="delete"){
  if(working||!on)return false;
  return (st()?.layers||[]).some(layer=>{const ent=entryFor(layer);return ent&&["clean","dirty"].includes(ent.session.state)&&ent.session.info.canDelete!==false&&selectedIDs(layer).length>0;});
 }
 if(["vertices","reshape","merge","split","replace","move","moveTo","align","rotate","scale","transform"].includes(name)){
  if(working||!on)return false;
  return mapEntries().some(x=>["clean","dirty"].includes(x.session.state)&&x.session.info.spatial!==false&&x.session.info.geometryWritable&&x.session.info.canUpdate!==false);
 }
 return !busy;
}
function installCommandControls(){
 if(!window.GWUI?.configure)return;
 for(const [name,id]of Object.entries(C))window.GWUI.configure(id,{kind:["select","create","replace","vertices","move","rotate","scale"].includes(name)?"tool":"command",canExecute:()=>commandEnabled(id),execute:()=>g()?.command?.(id)});
 window.GWInteraction?.bindToolAlias?.(C.select,"select");
}
function paintButtons(){
 document.querySelectorAll(".gw-editor-tablebar").forEach(bar=>{const l=st()?.layers.find(x=>x.id===bar.dataset.editorLayer);if(l){const fresh=document.createElement("div");fresh.innerHTML=tableToolbar(l);bar.replaceWith(fresh.firstChild);}});
 window.GWInteraction?.refresh?.();window.GWUI?.refreshAvailability?.();
 window.GWB3TableUI?.updateFieldManagement?.();
 window.GWEditorFeaturePanels?.onStateChanged?.();
 window.GWEditorAdvPanels?.onStateChanged?.();
}

function fieldsInfoMarkup(layer,fields,source,session=null){
 const info=session?.info;
 const write=info&&["clean","dirty"].includes(session.state)?[
  "新增记录 "+(info.canInsert?"可用":"不可用"),
  "修改记录 "+(info.canUpdate?"可用":"不可用"),
  "删除记录 "+(info.canDelete?"可用":info.deleteReason||"不可用")
 ].map(esc).join(" · "):"当前为浏览状态";
 const fieldAccess=field=>{
  if(!info||!["clean","dirty"].includes(session.state))return "浏览";
  return field.readonly?"只读 · "+esc(field.readonlyReason||"来源维护字段或类型只读"):info.canUpdate?"可修改属性值":"属性值只读";
 };
 return '<p>'+esc(layer.name)+' · '+esc(source.driver||"本地图层")+' · 原始标识 '+esc(info?.fidColumn||source.fidField||"FID")+'</p>'+
  '<p>'+write+'</p><table class="data-table"><thead><tr><th>字段</th><th>别名</th><th>类型</th><th>长度</th><th>精度</th><th>可空</th><th>字段值能力</th></tr></thead><tbody>'+
  fields.map(field=>'<tr><td>'+esc(field.name)+'</td><td>'+esc(field.alias||"—")+'</td><td>'+esc(field.type||"未知")+
   '</td><td>'+esc(field.width??"—")+'</td><td>'+esc(field.precision??"—")+'</td><td>'+
   (field.nullable===true?"是":field.nullable===false?"否":"未知")+'</td><td>'+fieldAccess(field)+'</td></tr>').join("")+
  '</tbody></table>';
}
async function fieldsInfo(l=currentLayer()){
 if(!l||!st()?.layers.includes(l))return;
 const owner=doc(),entry=entryFor(l);
 const shell=form("字段能力",'<div id="gw-attribute-field-capabilities" aria-live="polite">正在读取字段信息…</div>',
  [{text:"关闭",run:closeForm}],"attribute.field-capability");
 const region=shell.querySelector("#gw-attribute-field-capabilities");
 if(entry){
  region.innerHTML=fieldsInfoMarkup(l,entry.session.schema,entry.session.info,entry.session);
  return;
 }
 if(!l.sourcePath){
  const fields=(window.GWAttributeTable?.fieldDisplay.fields||[]).map(name=>({name,alias:l.fieldAliases?.[name]}));
  region.innerHTML=fieldsInfoMarkup(l,fields,{});
  return;
 }
 try{
  const data=await window.GWSystem.api("/api/catalog/describe",{method:"POST",data:{path:l.sourcePath,layer:l.sourceLayer||null}});
  if(!shell.isConnected)return;
  if(doc()!==owner||!st()?.layers.includes(l)){closeForm();return;}
  const source=l.sourceLayer?data.layers?.find(item=>item.name===l.sourceLayer):data.layers?.[0];
  if(!source)throw Error("数据源不提供字段信息");
  region.innerHTML=fieldsInfoMarkup(l,source.fields||[],{...source,driver:data.driver});
 }catch(error){
  if(shell.isConnected)region.textContent=error.message||"读取字段信息失败";
 }
}
function canManageFields(layer){
 const entry=entryFor(layer);
 return Boolean(editingMaps.has(doc())&&layer&&entry&&!busy&&!joiningMaps.has(doc())&&
  ["clean","dirty"].includes(entry.session.state));
}
function canDeleteField(layer,field){
 return canManageFields(layer)&&!window.GWAttributeTable?.isSystemField?.(field,layer)&&
  window.GWFieldManager?.canDeleteField(entryFor(layer).session,field)===true;
}
async function deleteSingleField(layer,field,revision){
 await flushCell();
 const owner=doc(),entry=entryFor(layer);
 if(!canDeleteField(layer,field))throw Error("当前来源或字段不允许删除");
 return queue(async()=>{
  if(doc()!==owner||entryFor(layer)!==entry||entry.session.revision!==revision)
   throw Error("当前编辑版本已变化，请重新确认删除");
  if(entry.session.dirty||window.GWFieldManager?.hasDraft(layer))
   throw Error("请先处理未保存的要素或字段草稿");
  const result=await runEditTask([entry],owner,"edit_save",{fieldChanges:[{action:"delete",field}]});
  if(!result?.ok||result.fieldsSaved!==1)throw Error(result?.error||"未收到字段删除的写回确认");
  return result;
 },{reportError:false});
}
function manageFields(layer){
 if(!canManageFields(layer))return say("请先开启当前图层的编辑",true);
 const entry=entryFor(layer),owner=doc();
 const isCurrent=()=>doc()===owner&&st()?.layers.includes(layer)&&entryFor(layer)===entry;
 window.GWFieldManager.open({layer,getSession:()=>entry.session,isCurrent,
  submit:async (changes,revision)=>{
   await flushCell();
   if(!isCurrent()||entry.session.revision!==revision)throw Error("当前图层的编辑状态已变化，请核查草稿");
   return queue(()=>runEditTask([entry],owner,"edit_save",{fieldChanges:changes}),{reportError:false});
  }
 });
}
const tableSelectionCommands={attribute:"attribute.select-by-attribute",location:"attribute.select-by-location"};
const tableSelectionRuns=new WeakMap();
const selectionModes=[["create","重新选择"],["add","追加到选中集"],["remove","从选中集中移除"],["filter","仅保留选中集中符合条件的"]];
const selectionRelations=[["intersects","相交"],["contains","目标包含参考"],["within","目标位于参考内"],
 ["touches","接触"],["overlaps","重叠"],["crosses","交叉"],["equals","几何相等"],["disjoint","与所有参考要素相离"],["dwithin","指定距离内"]];
const comparisonOperators=[["=","等于"],["!=","不等于"],[">","大于"],[">=","大于等于"],["<","小于"],["<=","小于等于"]];
const textOperators=[["contains","包含文本"],["starts","以文本开头"],["ends","以文本结尾"]];
const nullOperators=[["null","是 NULL"],["notNull","不是 NULL"]];
const selectOptions=items=>items.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join("");
const tableSelectInput=(id,label,options,disabled=false)=>'<label class="gw-field">'+label+'<select id="'+id+'"'+(disabled?' disabled':'')+'>'+selectOptions(options)+'</select></label>';
function tableSelectionReady(layer,kind){
 if(!layer||!st()?.layers.includes(layer)||layer.kind==="raster"||kind==="location"&&layer.kind==="table")return false;
 const entry=entryFor(layer);
 return !entry||!busy&&["clean","dirty"].includes(entry.session.state);
}
function selectionOperand(layer,fids){
 const session=entryFor(layer)?.session;
 const source=(layer.nativeMvt||layer.stream||layer.kind==="table")&&layer.sourcePath&&layer.sourceLayer;
 if(session)return {layer:layer.sourceLayer||layer.name,sessionId:session.id,revision:session.revision,...(fids?{fids}:{})};
 if(source)return {layer:layer.sourceLayer,path:layer.sourcePath,...(fids?{fids}:{})};
 const ids=fids?new Set(fids):null;
 return {layer:layer.name,features:ids?layer.features.filter(feature=>ids.has(String(feature.id))):layer.features};
}
async function runTableSelection(layer,kind,options,reference,shell){
 await flushCell();
 if(!shell.isConnected||!tableSelectionReady(layer,kind)||layer!==window.GWAttributeTable?.activeLayer?.())return;
 const owner=doc(),entry=entryFor(layer),revision=entry?.session.revision;
 const refEntry=reference?entryFor(reference):null,refRevision=refEntry?.session.revision;
 const stamp={},title=kind==="attribute"?"按属性选择":"按位置选择",mode=selectionModes.find(item=>item[0]===options.combine)?.[1];
 tableSelectionRuns.set(layer,stamp);
 const restricted=options.action!=="validate"&&["remove","filter"].includes(options.combine);
 const targetIds=restricted?selectedIDs(layer):null;
 const referenceIds=reference&&options.referenceSelected?selectedIDs(reference):null;
 const target=selectionOperand(layer,targetIds);
 const referenceOperand=reference?selectionOperand(reference,referenceIds):null;
 if(options.referenceSelected&&referenceOperand&&!((referenceOperand.fids||referenceOperand.features)?.length))
  throw Error("参考图层没有已选要素");
 const {combine,referenceSelected,showSelected,...query}=options;
 const params={documentId:owner,target,reference:referenceOperand,...query};
 const sameSelection=(candidate,ids)=>{
  if(!ids)return true;
  const currentIds=new Set(selectedIDs(candidate));
  return currentIds.size===ids.length&&ids.every(id=>currentIds.has(id));
 };
 const current=()=>shell.isConnected&&tableSelectionRuns.get(layer)===stamp&&doc()===owner&&window.GWAttributeTable?.activeLayer?.()===layer&&
  entryFor(layer)===entry&&entry?.session.revision===revision&&sameSelection(layer,targetIds)&&(!reference||st()?.layers.includes(reference)&&
   entryFor(reference)===refEntry&&refEntry?.session.revision===refRevision&&sameSelection(reference,referenceIds));
 const cancellation=new AbortController();
 let receipt;
 const dialogClosed=()=>{if(!shell.isConnected&&!receipt)cancellation.abort();};
 document.addEventListener("gw:dialog-closed",dialogClosed);
 try{
  const finished=await window.GeoWorkspaceTasks.runMapTask("table_select_"+kind,params,result=>{
   if(!current()){say("属性表、选集或编辑版本已变化，本次选择结果已失效");return;}
   receipt=result;
   if(query.action!=="apply")return;
   const items=Array.isArray(result.fids)?result.fids.map(id=>({layer,feature:{type:"Feature",id,properties:{},geometry:null}})):
    (result.indices||[]).map(index=>({layer,feature:target.features?.[index]})).filter(item=>item.feature);
   window.GWSystem.setSelection(items,{combine,targetLayer:layer,preserveContext:true,skipRefresh:true});
   if(showSelected)window.GWAttributeTable?.setRecordScope?.("selected");
   const count=selectedIDs(layer).length;
   window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"条件选择",description:title+" · "+mode+" · 命中 "+items.length+" 条",
    status:"当前表选中 "+count+" 条",revision},owner);
   say(title+"命中 "+items.length+" 条，当前表已选 "+count+" 条");
   closeForm();
  },undefined,cancellation.signal);
  if(!finished||!receipt)return null;
  if(receipt.previewIndices)receipt={...receipt,previewFids:receipt.previewIndices.map(index=>target.features?.[index]?.id??index+1)};
  return receipt;
 }catch(error){
  if(current()&&query.action==="apply")window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"失败/异常",description:title+"未完成",status:"未应用选择",revision},owner);
  throw error;
 }finally{document.removeEventListener("gw:dialog-closed",dialogClosed);}
}
const sqlField=name=>'"'+name.replaceAll('"','""')+'"';
const sqlString=value=>"'"+value.replaceAll("'","''")+"'";
function clauseSQL(field,op,value){
 const column=sqlField(field.name);
 if(op==="null"||op==="notNull")return column+(op==="null"?" IS NULL":" IS NOT NULL");
 if(textOperators.some(item=>item[0]===op)){
  if(!value)throw Error("请输入要匹配的文本");
  const escaped=value.replace(/[!%_]/g,char=>"!"+char);
  const pattern=(op==="ends"||op==="contains"?"%":"")+escaped+(op==="starts"||op==="contains"?"%":"");
  return column+" LIKE "+sqlString(pattern)+" ESCAPE '!'";
 }
 if(field.type==="String"&&field.subtype!=="Boolean"&&(op==="="||op==="!=")){
  const escaped=value.replace(/[!%_]/g,char=>"!"+char);
  return column+(op==="="?" LIKE ":" NOT LIKE ")+sqlString(escaped)+" ESCAPE '!'";
 }
 if(field.subtype==="Boolean"){
  const literal={true:"1",false:"0",0:"0",1:"1"}[value.toLowerCase().trim()];
  if(literal!=="0"&&literal!=="1")throw Error("布尔值请输入 true、false、1 或 0");
  return column+" "+op+" "+literal;
 }
 if(["Integer","Integer64","Real"].includes(field.type)){
  const number=value.trim();
  const pattern=field.type==="Real"?/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i:/^[+-]?\d+$/;
  if(!pattern.test(number)||!Number.isFinite(Number(number)))throw Error("请输入有效的数值");
  return column+" "+op+" "+number;
 }
 if(field.type!=="String"&&!value.trim())throw Error("请输入日期或时间");
 return column+" "+op+" "+sqlString(value);
}
function selectionFormRunner(read,run){
 let running=false;
 return async(shell,action)=>{
  if(running)return;
  const status=shell.querySelector("[data-selection-result]"),body=shell.querySelector(".gw-dialog-body");
  running=true;
  try{
   const options=read(shell);
   body.inert=true;
   status.textContent=action==="validate"?"正在校验条件…":"正在读取当前数据…";
   const receipt=await run({...options,action},shell);
   if(!shell.isConnected)return;
   if(!receipt){status.textContent="任务已取消或编辑版本已变化";return;}
   if(action==="validate"){status.textContent="条件校验通过";return;}
   const sample=receipt.previewFids?.length?" · FID 样例 "+receipt.previewFids.join("、"):"";
   const reference=Number.isInteger(receipt.reference)?" · 参考几何 "+receipt.reference.toLocaleString("zh-CN")+" 个":"";
   const crs=receipt.calculationCrs?" · 计算坐标系 "+receipt.calculationCrs:"";
   status.textContent="命中 "+receipt.matched.toLocaleString("zh-CN")+" 条"+sample+reference+crs;
  }catch(error){if(shell.isConnected)status.textContent=error.message||"选择未完成";}
  finally{running=false;body.inert=false;}
 };
}
async function selectTableByAttribute(layer){
 if(!tableSelectionReady(layer,"attribute"))return;
 const session=entryFor(layer)?.session,owner=doc();
 let fields=session?.schema;
 const target=selectionOperand(layer);
 if(!fields&&target.path){
  const data=await window.GWSystem.api("/api/catalog/describe",{method:"POST",data:{path:target.path,layer:target.layer}});
  if(doc()!==owner||window.GWAttributeTable?.activeLayer?.()!==layer)return;
  fields=data.layers?.find(item=>item.name===target.layer)?.fields||[];
 }
 if(!fields){
  const types=new Map();
  for(const feature of target.features||[])for(const [name,value] of Object.entries(feature.properties||{})){
   if(!types.has(name)||types.get(name)==null)types.set(name,value);
  }
  fields=[...types].map(([name,value])=>({name,type:typeof value==="number"?"Real":"String",subtype:typeof value==="boolean"?"Boolean":""}));
 }
 fields=fields.filter(field=>["String","Integer","Integer64","Real","Date","DateTime","Time"].includes(field.type));
 if(!fields.length)return say("当前表没有可比较的字段",true);
 const fieldOptions=fields.map(field=>{
  const label=window.GWAttributeTable?.fieldLabel?.(field.name);
  return [field.name,label&&label!==field.name?label+"（"+field.name+"）":field.name];
 });
 const types={String:"文本",Integer:"整数",Integer64:"64 位整数",Real:"小数",Date:"日期",DateTime:"日期时间",Time:"时间",Boolean:"布尔"};
 const sqlOperatorGroups=[
  ["比较",[["="," = "],["≠"," <> "],[">"," > "],["≥"," >= "],["<"," < "],["≤"," <= "]]],
  ["逻辑",[["AND"," AND "],["OR"," OR "],["NOT"," NOT "],["括号","()",1]]],
  ["算术",[["+"," + "],["−"," - "],["×"," * "],["÷"," / "],["%"," % ",0,"取余"]]],
  ["范围与集合",[["IN"," IN ()",1],["NOT IN"," NOT IN ()",1],["BETWEEN"," BETWEEN "],["NOT BETWEEN"," NOT BETWEEN "]]],
  ["文本匹配",[["LIKE"," LIKE "],["NOT LIKE"," NOT LIKE "],["ILIKE"," ILIKE ",0,"匹配时忽略大小写"],
   ["NOT ILIKE"," NOT ILIKE ",0,"不匹配，忽略大小写"],["ESCAPE"," ESCAPE ''",1,"指定转义字符"]]],
  ["空值",[["IS NULL"," IS NULL"],["IS NOT NULL"," IS NOT NULL"]]]
 ];
 const sqlToolbar=sqlOperatorGroups.map(([group,operators])=>
  '<div class="gw-query-sql-tool-group" role="group" aria-label="'+esc(group)+'">'+operators.map(([label,text,back=0,hint])=>
   '<button type="button" class="gw-btn" data-query-operator="'+esc(text)+'" data-query-caret="'+back+'" aria-label="插入 '+esc(label)+
   '"'+(hint?' data-gw-tip-desc="'+esc(hint)+'"':'')+'>'+esc(label)+'</button>').join("")+'</div>').join("");
 let mode="conditions";
 const conditionsSQL=shell=>[...shell.querySelectorAll("[data-query-clause]")].map((clause,index)=>{
  const field=fields.find(item=>item.name===clause.querySelector("[data-query-field]").value);
  const expression=clauseSQL(field,clause.querySelector("[data-query-op]").value,clause.querySelector("[data-query-value]").value);
  return index>0?clause.querySelector("[data-query-join]").value+" "+expression:expression;
 }).join(" ");
 const run=selectionFormRunner(shell=>{
  const where=(mode==="sql"?shell.querySelector("#gw-query-sql").value:conditionsSQL(shell)).trim();
  if(!where||/^WHERE$/i.test(where))throw Error("请填写 WHERE 条件");
  return {where,combine:shell.querySelector("#gw-query-mode").value,showSelected:shell.querySelector("#gw-query-show-selected").checked};
 },(options,shell)=>runTableSelection(layer,"attribute",options,null,shell));
 const shell=form("按属性选择",'<div class="gw-query-settings" role="group" aria-label="选择设置">'+
  '<div class="gw-query-context">'+
  '<div class="gw-query-context-item"><span>目标表</span><strong id="gw-query-layer" data-gw-tip-desc="'+esc(layer.name)+'">'+esc(layer.name)+'</strong>'+
  (session?'<small data-gw-tip-desc="按当前编辑版本查询">编辑版本</small>':'')+'</div>'+
  '<div class="gw-query-context-item"><span>当前已选</span><strong>'+selectedIDs(layer).length.toLocaleString("zh-CN")+' 条</strong></div></div>'+
  tableSelectInput("gw-query-mode","选择方式",selectionModes)+
  '<label class="gw-check-row"><input id="gw-query-show-selected" type="checkbox"><span>执行后仅显示已选</span></label></div>'+
  '<div class="gw-attribute-query-layout"><aside class="gw-query-sidebar" aria-label="字段">'+
  '<div class="gw-query-field-filter">'+
  '<label class="gw-field"><input type="search" id="gw-query-field-search" aria-label="搜索字段名或别名" placeholder="搜索字段名或别名" autocomplete="off"></label></div>'+
  '<div class="gw-query-field-columns" aria-hidden="true"><span>名称</span><span>类型</span></div>'+
  '<div class="gw-query-field-list" data-query-fields role="group" aria-label="字段列表">'+fieldOptions.map(([name,label],index)=>
   '<button class="gw-query-field-row" type="button" data-query-field-index="'+index+'" data-gw-tip-desc="'+esc(name)+'"><span>'+esc(label)+'</span><small>'+
   esc(types[fields[index].subtype==="Boolean"?"Boolean":fields[index].type])+'</small></button>').join("")+
  '<p class="gw-hint" data-query-empty hidden>没有匹配的字段</p></div></aside>'+
  '<div class="gw-query-main">'+
  '<div class="gw-query-tabs" role="tablist" aria-label="条件输入"><button type="button" class="gw-btn" id="gw-query-builder-tab" role="tab" aria-controls="gw-query-builder" aria-selected="true" data-query-tab="conditions">条件构造</button>'+
  '<button type="button" class="gw-btn" id="gw-query-sql-tab" role="tab" tabindex="-1" aria-controls="gw-query-sql-panel" aria-selected="false" data-query-tab="sql">高级条件 · SQL</button></div>'+
  '<section id="gw-query-builder" role="tabpanel" aria-labelledby="gw-query-builder-tab">'+
  '<div class="gw-query-controls"><strong>筛选条件</strong><button type="button" class="gw-btn" data-query-add-clause>添加条件</button></div>'+
  '<div class="gw-query-clause gw-query-clause-head" aria-hidden="true"><span data-query-chain hidden>逻辑</span><span>字段</span><span>比较方式</span><span>比较值</span><span>操作</span></div>'+
  '<div data-query-clauses></div><p class="gw-hint" data-query-precedence hidden>同时使用「且」和「或」时，先计算「且」。可在 SQL 页签用括号指定顺序。</p></section>'+
  '<section id="gw-query-sql-panel" role="tabpanel" aria-labelledby="gw-query-sql-tab" hidden>'+
  '<div class="gw-query-sql-tools" role="group" aria-label="插入 SQL 运算符">'+sqlToolbar+'</div>'+
  '<label class="gw-field gw-query-sql-editor">WHERE 条件<textarea id="gw-query-sql" class="gw-input" rows="8" maxlength="4096" placeholder="在此键入或粘贴 WHERE 条件" spellcheck="false"></textarea></label>'+
  '<p class="gw-hint">点击左侧字段可插入字段名。字段名用双引号，文本值用单引号。</p></section>'+
  '</div></div><p class="gw-hint gw-query-result" role="status" data-selection-result></p>',
  [{text:"校验条件",run:panel=>run(panel,"validate")},{text:"取消",run:closeForm},
   {text:"执行选择",primary:true,run:panel=>run(panel,"apply")}],tableSelectionCommands.attribute);
 shell.querySelector(".gw-dialog").classList.add("gw-attribute-query");
 const builder=shell.querySelector("#gw-query-builder"),clauseList=builder.querySelector("[data-query-clauses]");
 let first=true;
 let activeClause=null;
 const currentClause=()=>clauseList.contains(activeClause)?activeClause:clauseList.firstElementChild;
 const clearReceipt=()=>{shell.querySelector("[data-selection-result]").textContent="";};
 const refreshClauses=()=>{
  const clauses=[...clauseList.children],multiple=clauses.length>1;
  builder.dataset.queryMultiple=String(multiple);
  builder.querySelector(".gw-query-clause-head [data-query-chain]").hidden=!multiple;
  clauses.forEach((clause,index)=>{
   clause.querySelector("[data-query-chain]").hidden=!multiple;
   clause.querySelector("[data-query-join]").hidden=index===0;
   clause.querySelector("[data-query-remove-clause]").disabled=!multiple;
  });
  const joins=new Set(clauses.slice(1).map(clause=>clause.querySelector("[data-query-join]").value));
  builder.querySelector("[data-query-precedence]").hidden=joins.size<2;
  paintFieldRows();
 };
 const addClause=()=>{
  const clause=document.createElement("div");clause.className="gw-query-clause";clause.dataset.queryClause="";
  clause.innerHTML='<div data-query-chain><select data-query-join aria-label="与前一条件的关系"><option value="AND">且</option><option value="OR">或</option></select></div>'+
   '<select data-query-field aria-label="字段">'+selectOptions(fieldOptions)+'</select>'+
   '<select data-query-op aria-label="比较方式"></select>'+
   '<input aria-label="比较值" data-query-value maxlength="1000" autocomplete="off">'+
   '<button class="gw-btn" aria-label="移除此条件" type="button" data-query-remove-clause>移除</button>';
  const fieldControl=clause.querySelector("[data-query-field]"),op=clause.querySelector("[data-query-op]"),value=clause.querySelector("[data-query-value]");
  if(first){first=false;fieldControl.id="gw-query-field";op.id="gw-query-op";value.id="gw-query";}
  const refresh=()=>{
   const field=fields.find(item=>item.name===fieldControl.value),previous=op.value;
   const boolean=field.subtype==="Boolean",text=field.type==="String"&&!boolean;
   op.innerHTML=selectOptions([...(boolean?comparisonOperators.slice(0,2):comparisonOperators),...(text?textOperators:[]),...nullOperators]);
   if([...op.options].some(option=>option.value===previous))op.value=previous;
   value.disabled=nullOperators.some(item=>item[0]===op.value);
   value.placeholder=boolean?"true 或 false":field.type==="Date"?"YYYY-MM-DD":"";
  };
  fieldControl.onchange=refresh;op.onchange=refresh;refresh();
  clause.querySelector("[data-query-remove-clause]").onclick=()=>{
   if(clauseList.children.length>1){clause.remove();refreshClauses();clearReceipt();}
  };
  clause.addEventListener("focusin",()=>{activeClause=clause;paintFieldRows();});
  clauseList.append(clause);
  window.GWUI?.bind?.(clause);
  refreshClauses();
 };
 builder.querySelector("[data-query-add-clause]").onclick=()=>{addClause();clearReceipt();};
 const editor=$("gw-query-sql");
 const insertSQL=(text,back=0)=>{
  const start=editor.selectionStart,end=editor.selectionEnd;
  const wrapped=text==="()";
  const insertion=wrapped?"("+editor.value.slice(start,end)+")":text;
  if(editor.value.length+insertion.length-(end-start)>editor.maxLength){
   shell.querySelector("[data-selection-result]").textContent="WHERE 条件最多可输入 4096 个字符。";return;
  }
  editor.setRangeText(insertion,start,end,"end");
  if(back&&(!wrapped||start===end)){
   const cursor=editor.selectionStart-back;
   editor.setSelectionRange(cursor,cursor);
  }
  editor.focus();clearReceipt();
 };
 const tabs=[...shell.querySelectorAll("[data-query-tab]")];
 const setMode=next=>{
  if(next===mode)return;
  clearReceipt();
  mode=next;
  const sql=mode==="sql";
  if(sql&&!editor.value&&[...shell.querySelectorAll("[data-query-value]")].some(input=>input.value||input.disabled)){
   try{editor.value=conditionsSQL(shell);}catch(error){shell.querySelector("[data-selection-result]").textContent=error.message;}
  }
  $("gw-query-builder").hidden=sql;$("gw-query-sql-panel").hidden=!sql;
  for(const tab of tabs){tab.setAttribute("aria-selected",String(tab.dataset.queryTab===mode));tab.tabIndex=tab.dataset.queryTab===mode?0:-1;}
  paintFieldRows();
 };
 for(const tab of tabs){
  tab.onclick=()=>setMode(tab.dataset.queryTab);
  tab.onkeydown=event=>{
   if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
   event.preventDefault();
   const target=event.key==="Home"?tabs[0]:event.key==="End"?tabs[1]:tabs.find(item=>item!==tab);
   setMode(target.dataset.queryTab);target.focus();
  };
 }
 const fieldButtons=[...shell.querySelectorAll("[data-query-field-index]")];
 const paintFieldRows=()=>{
  const selected=currentClause()?.querySelector("[data-query-field]").value;
  for(const button of fieldButtons){
   if(mode==="sql")button.removeAttribute("aria-pressed");
   else button.setAttribute("aria-pressed",String(fields[Number(button.dataset.queryFieldIndex)].name===selected));
  }
 };
 for(const button of fieldButtons)button.onclick=()=>{
  const field=fields[Number(button.dataset.queryFieldIndex)];
  if(mode==="sql"){insertSQL(sqlField(field.name));return;}
  const control=currentClause().querySelector("[data-query-field]");
  control.value=field.name;control.dispatchEvent(new Event("change",{bubbles:true}));control.focus();clearReceipt();
 };
 $("gw-query-field-search").oninput=event=>{
  const search=event.target.value.trim().toLocaleLowerCase();
  let visible=false;
  for(const button of fieldButtons){
   button.hidden=!fieldOptions[Number(button.dataset.queryFieldIndex)].some(value=>value.toLocaleLowerCase().includes(search));
   visible||=!button.hidden;
  }
  shell.querySelector("[data-query-empty]").hidden=visible;
 };
 const sqlTools=shell.querySelector(".gw-query-sql-tools");
 sqlTools.addEventListener("wheel",event=>{
  if(event.ctrlKey||event.shiftKey||event.deltaX||!event.deltaY||sqlTools.scrollWidth<=sqlTools.clientWidth)return;
  const before=sqlTools.scrollLeft;
  const unit=event.deltaMode===1?16:event.deltaMode===2?sqlTools.clientWidth:1;
  sqlTools.scrollLeft+=event.deltaY*unit;
  if(sqlTools.scrollLeft!==before)event.preventDefault();
 },{passive:false});
 for(const button of sqlTools.querySelectorAll("[data-query-operator]"))
  button.onclick=()=>insertSQL(button.dataset.queryOperator,Number(button.dataset.queryCaret));
 shell.querySelector(".gw-dialog-body").addEventListener("keydown",event=>{
  if(event.key==="Enter"&&event.target.matches("button,input[type=search]"))event.stopPropagation();
 });
 shell.addEventListener("input",clearReceipt);
 builder.addEventListener("change",()=>{clearReceipt();refreshClauses();});
 shell.querySelector("#gw-query-mode").onchange=clearReceipt;
 addClause();window.GWUI?.bind?.(shell);
}
function selectTableByLocation(layer){
 if(!tableSelectionReady(layer,"location"))return;
 const layers=st().layers.filter(candidate=>!["table","raster"].includes(candidate.kind)&&
  (candidate.sourcePath&&candidate.sourceLayer||candidate.features?.length));
 if(!layers.includes(layer))return say("当前表没有可参与空间选择的几何",true);
 const getReference=id=>layers.find(candidate=>candidate.id===id&&st()?.layers.includes(candidate));
 const getRelations=shell=>[...shell.querySelectorAll("[data-spatial-relation]:checked")].map(control=>control.value);
 const run=selectionFormRunner(shell=>{
  const control=id=>shell.querySelector("#gw-spatial-"+id);
  const reference=getReference(control("ref").value);
  if(!reference)throw Error("参考图层已移除");
  const relations=getRelations(shell);
  if(!relations.length)throw Error("请至少选择一种空间关系");
  const distance=relations.includes("dwithin"),distanceMetres=distance?Number(control("distance").value):undefined;
  const epsg=distance?control("epsg").value.trim():"";
  if(distance&&!(distanceMetres>0&&Number.isFinite(distanceMetres)))throw Error("请输入大于 0 的距离");
  if(epsg&&!/^\d{1,6}$/.test(epsg))throw Error("请输入投影坐标系的 EPSG 编号");
  return {reference,relations,relationCombine:control("combine").value,distanceMetres,
   calculationEpsg:epsg?Number(epsg):undefined,combine:control("mode").value,
   referenceSelected:control("ref-selected").checked,showSelected:control("show-selected").checked};
 },({reference,...options},shell)=>runTableSelection(layer,"location",options,reference,shell));
 const shell=form("按位置选择",'<div class="gw-query-settings" role="group" aria-label="目标图层信息"><div class="gw-query-context">'+
  '<div class="gw-query-context-item"><span>目标图层</span><strong id="gw-spatial-target" data-layer-id="'+esc(layer.id)+'" data-gw-tip-desc="'+esc(layer.name)+'">'+esc(layer.name)+'</strong>'+
  (entryFor(layer)?'<small data-gw-tip-desc="使用当前编辑版本的几何">编辑版本</small>':'')+'</div>'+
  '<div class="gw-query-context-item"><span>当前已选</span><strong>'+selectedIDs(layer).length.toLocaleString("zh-CN")+' 个</strong></div></div></div>'+
  '<div class="gw-location-layout"><div class="gw-location-sidebar">'+
  '<section class="gw-location-section" aria-labelledby="gw-spatial-reference-heading">'+
  '<h4 id="gw-spatial-reference-heading">参考图层</h4><select id="gw-spatial-ref" aria-labelledby="gw-spatial-reference-heading">'+
  selectOptions(layers.map(candidate=>[candidate.id,candidate.name]))+'</select>'+
  '<div class="gw-location-reference-scope"><label class="gw-location-check"><input id="gw-spatial-ref-selected" type="checkbox" aria-describedby="gw-spatial-ref-count">'+
  '<span>仅使用已选要素</span></label><span id="gw-spatial-ref-count" class="gw-location-note"></span></div></section>'+
  '<section class="gw-location-section" aria-labelledby="gw-spatial-result-heading"><h4 id="gw-spatial-result-heading">选择结果</h4>'+
  tableSelectInput("gw-spatial-mode","选择方式",selectionModes)+
  '<label class="gw-location-check"><input id="gw-spatial-show-selected" type="checkbox"><span>执行后仅显示已选</span></label></section></div>'+
  '<section class="gw-location-section" aria-labelledby="gw-spatial-relations-heading"><h4 id="gw-spatial-relations-heading">空间关系</h4>'+
  '<div class="gw-location-relations" role="group" aria-labelledby="gw-spatial-relations-heading">'+selectionRelations.map(([value,label],index)=>
   '<label class="gw-location-check gw-location-relation"><input type="checkbox" data-spatial-relation value="'+value+'"'+(index===0?' checked':'')+'><span>'+label+'</span></label>').join("")+'</div>'+
  '<div id="gw-spatial-combine-settings" class="gw-location-combine" hidden>'+
  tableSelectInput("gw-spatial-combine","匹配规则",[["any","满足任一关系"],["all","满足所有关系"]])+
  '<p id="gw-spatial-combine-note" class="gw-location-note" hidden>每种关系可以由不同的参考要素满足。</p></div>'+
  '<div id="gw-spatial-distance-settings" class="gw-location-distance" role="group" aria-label="距离设置" hidden><div class="gw-location-distance-fields">'+
  '<label class="gw-field">平面距离（米）<input id="gw-spatial-distance" type="number" min="0" step="any" value="50"></label>'+
  '<label class="gw-field">计算坐标系（EPSG）<input id="gw-spatial-epsg" inputmode="numeric" maxlength="6" placeholder="例如 32650"></label>'+
  '</div><p class="gw-location-note">留空时使用目标图层的投影坐标系。目标图层使用经纬度时，需填写投影 EPSG。</p></div></section></div>'+
  '<div class="gw-location-feedback"><p id="gw-spatial-summary"></p><p role="status" data-selection-result></p></div>',
  [{text:"预览命中",run:panel=>run(panel,"preview")},{text:"取消",run:closeForm},
   {text:"执行选择",primary:true,run:panel=>run(panel,"apply")}],tableSelectionCommands.location);
 shell.querySelector(".gw-dialog").classList.add("gw-location-query");
 const control=id=>shell.querySelector("#gw-spatial-"+id);
 const ref=control("ref"),check=control("ref-selected"),combine=control("combine");
 const distance=control("distance"),epsg=control("epsg"),distanceSettings=control("distance-settings");
 const receipt=shell.querySelector("[data-selection-result]");
 const refresh=()=>{
  const reference=getReference(ref.value),count=reference?selectedIDs(reference).length:0;
  check.disabled=!count;if(!count)check.checked=false;
  const total=count.toLocaleString("zh-CN");
  control("ref-count").textContent="已选 "+total+" 个";
  const relations=getRelations(shell),multiple=relations.length>1;
  distanceSettings.hidden=!relations.includes("dwithin");
  control("combine-settings").hidden=!multiple;
  combine.disabled=!multiple;
  control("combine-note").hidden=!multiple||combine.value!=="all";
  const scope=!reference?"参考图层已移除":check.checked?"使用参考图层中已选的 "+total+" 个要素":"使用参考图层全部要素";
  const relationship=multiple?combine.selectedOptions[0].textContent:
   selectionRelations.find(([value])=>value===relations[0])?.[1]||"请选择空间关系";
  const summary=[scope,relationship];
  if(!distanceSettings.hidden)summary.push(distance.value?distance.value+" 米":"待填写距离",
   epsg.value.trim()?"EPSG:"+epsg.value.trim():"目标图层的投影坐标系");
  control("summary").textContent=summary.join(" · ");
  receipt.textContent="";
 };
 ref.value=(layers.find(candidate=>candidate!==layer)||layer).id;
 shell.addEventListener("change",refresh);
 distanceSettings.addEventListener("input",refresh);
 refresh();window.GWUI?.bind?.(shell);
}
function showHistory(e=activeEntry()){if(!e)return;say("打开属性表上方的“修改清单”或“操作日志”查看统一草稿与历史");openTable(layerViews(e)[0]||e.layer);document.getElementById("b3-open-changes")?.click();}
function planned(title,detail){form(title,"<p>"+esc(detail)+"</p><p>此项保留原入口，当前未执行任何替代算法。</p>",[{text:"关闭",run:closeForm}]);}
async function zoomSelection(l=currentLayer()){
 const e=entryFor(l);if(!e)return window.GWSystem.zoomSelected?.();
 const ids=selectedIDs(l);if(!ids.length)return say("请先选择要缩放的记录",true);
 try{const rows=(await request(e,"records",{fids:ids})).rows;
 const features=rows.filter(r=>r.displayGeometry).map(r=>({type:"Feature",id:r.fid,properties:{},geometry:r.displayGeometry}));
 if(!features.length)return say("所选记录没有空间几何",true);
 const bounds=L.geoJSON({type:"FeatureCollection",features}).getBounds();if(bounds.isValid())st().map.fitBounds(bounds.pad(.15),{maxZoom:20});
 }catch(error){say(error.message,true);}
}
async function readSelectionGeometry(layer,fids,revision){
 const entry=entryFor(layer);
 if(!entry||entry.session.revision!==revision)throw Error("编辑版本已变化，请重新缩放至选择");
 const result=await request(entry,"records",{fids,revision,allowMissing:true});
 if(result.revision!==revision)throw Error("编辑版本已变化，请重新缩放至选择");
 return result.rows;
}
function refreshScopeButton(){
 const scope=window.GWSystem?.selectionScope||{mode:"all",ids:[]};
 const text=scope.mode==="specific"&&scope.ids?.length?("已指定 "+scope.ids.length+" 个图层"):"全部可见图层";
 document.querySelectorAll("[data-editor-scope-btn] .gw-editor-scope-label").forEach(el=>{el.textContent=text;});
}
function selectionScope(){
 const state=st(),current=window.GWSystem.selectionScope||{mode:"all",ids:[]};
 const vectorLayers=(state?.layers||[]).filter(l=>!["table","raster"].includes(l.kind));
 const rows=vectorLayers.length?vectorLayers.map(l=>{
  const checked=current.ids.includes(l.id);
  const vis=l.visible!==false;
  return '<label class="gw-scope-item'+(checked?' is-checked':'')+'" data-scope-name="'+esc(String(l.name||"").toLowerCase())+'">'
   +'<input type="checkbox" data-editor-pick-layer="'+esc(l.id)+'" '+(checked?'checked':'')+'>'
   +'<span class="gw-scope-item-name" data-gw-tip-desc="'+esc(l.name)+'">'+esc(l.name)+'</span>'
   +'<span class="gw-scope-badge'+(vis?' is-visible':'')+'">'+(vis?'可见':'已隐藏')+'</span>'
   +'</label>';
 }).join(""):'<div class="gw-scope-empty">当前地图暂无可选矢量图层</div>';
 const body='<div class="gw-scope-wrap">'
  +'<p class="gw-scope-desc">设置地图拾取时允许选中的图层范围，不影响当前编辑写入目标。</p>'
  +'<select id="gw-editor-pick-scope" hidden><option value="all">所有可见矢量图层</option><option value="specific">指定图层</option></select>'
  +'<div class="gw-scope-modes" role="radiogroup" aria-label="拾取范围模式">'
   +'<button type="button" class="gw-scope-mode" data-scope-mode="all" aria-checked="'+(current.mode==="all"?"true":"false")+'"><strong>所有可见矢量图层</strong><small>拾取地图上全部可见矢量要素</small></button>'
   +'<button type="button" class="gw-scope-mode" data-scope-mode="specific" aria-checked="'+(current.mode==="specific"?"true":"false")+'"><strong>仅指定图层</strong><small>限定只在下方勾选的图层中拾取</small></button>'
  +'</div>'
  +'<div class="gw-scope-panel" data-scope-panel>'
   +'<div class="gw-scope-toolbar">'
    +'<input type="search" class="gw-scope-search" data-scope-search placeholder="搜索图层名称...">'
    +'<div class="gw-scope-tools">'
     +'<button type="button" class="gw-scope-mini-btn" data-scope-all>全选</button>'
     +'<button type="button" class="gw-scope-mini-btn" data-scope-none>清空</button>'
     +'<span class="gw-scope-count" data-scope-count></span>'
    +'</div>'
   +'</div>'
   +'<div class="gw-scope-list" data-scope-list>'+rows+'</div>'
  +'</div>'
 +'</div>';
 const shell=form("选择作用图层",body,[
  {text:"取消",run:closeForm},
  {text:"应用拾取范围",primary:true,run:shell=>{
   const mode=$("gw-editor-pick-scope").value;
   const ids=[...shell.querySelectorAll("[data-editor-pick-layer]:checked")].map(x=>x.dataset.editorPickLayer);
   if(mode==="specific"&&!ids.length){say("请至少勾选一个目标图层",true);return;}
   window.GWSystem.setSelectionScope(mode,ids);
   refreshScopeButton();
   closeForm();
   say(mode==="all"?"拾取范围已设为所有可见矢量图层":"已指定 "+ids.length+" 个拾取图层；编辑目标保持不变");
  }}
 ],C.scope);
 shell.classList.add("gw-scope-dialog");
 const selectEl=$("gw-editor-pick-scope");
 const panel=shell.querySelector("[data-scope-panel]");
 const countEl=shell.querySelector("[data-scope-count]");
 const searchEl=shell.querySelector("[data-scope-search]");
 const syncUI=()=>{
  const mode=selectEl.value;
  shell.querySelectorAll("[data-scope-mode]").forEach(btn=>{
   const active=btn.dataset.scopeMode===mode;
   btn.classList.toggle("is-active",active);
   btn.setAttribute("aria-checked",String(active));
  });
  panel.classList.toggle("is-dimmed",mode!=="specific");
  const boxes=[...shell.querySelectorAll("[data-editor-pick-layer]")];
  const checkedCount=boxes.filter(b=>b.checked).length;
  boxes.forEach(b=>b.closest(".gw-scope-item")?.classList.toggle("is-checked",b.checked));
  if(countEl)countEl.textContent="已选 "+checkedCount+" / "+boxes.length;
 };
 selectEl.value=current.mode;
 syncUI();
 shell.addEventListener("click",e=>{
  const modeBtn=e.target.closest("[data-scope-mode]");
  if(modeBtn){selectEl.value=modeBtn.dataset.scopeMode;syncUI();return;}
  if(e.target.closest("[data-scope-all]")){
   selectEl.value="specific";
   shell.querySelectorAll(".gw-scope-item:not([hidden]) [data-editor-pick-layer]").forEach(b=>{b.checked=true;});
   syncUI();return;
  }
  if(e.target.closest("[data-scope-none]")){
   shell.querySelectorAll(".gw-scope-item:not([hidden]) [data-editor-pick-layer]").forEach(b=>{b.checked=false;});
   syncUI();return;
  }
 });
 shell.addEventListener("change",e=>{
  if(e.target.matches("[data-editor-pick-layer]")){
   if(selectEl.value!=="specific")selectEl.value="specific";
   syncUI();
  }
 });
 searchEl?.addEventListener("input",()=>{
  const q=searchEl.value.trim().toLowerCase();
  shell.querySelectorAll(".gw-scope-item").forEach(item=>{
   item.hidden=Boolean(q)&&!(item.dataset.scopeName||"").includes(q);
  });
 });
}
async function handle(id){if(!commandEnabled(id))return false;installPointer();registerTools();const l=currentLayer();switch(id){
 case C.start:{const startedAt=performance.now();await flushCell();return queue(()=>start(startedAt));}
 case C.save:return save();case C.stop:return stop();case C.undo:return history("undo");case C.redo:return history("redo");
 case C.select:{window.GWSystem?.setSelectionOrigin?.("editor");const cur=window.GWInteraction?.activeTool;return window.GWInteraction.setTool(["select","selectbox","selectpolygon"].includes(cur)?cur:"select");}case C.selectPoint:window.GWSystem?.setSelectionOrigin?.("editor");return window.GWInteraction.setTool("select");case C.selectBox:window.GWSystem?.setSelectionOrigin?.("editor");return window.GWInteraction.setTool("selectbox");case C.selectPolygon:window.GWSystem?.setSelectionOrigin?.("editor");return window.GWInteraction.setTool("selectpolygon");case C.attr:return window.GWEditorAttributes?.toggle?window.GWEditorAttributes.toggle():attributes(l);case C.modify:return window.GWEditorFeaturePanels?.openModify?window.GWEditorFeaturePanels.openModify():attributes(l);
 case C.clear:window.GWSystem.clearSelection?.();window.GWAttributeTable?.adoptMapSelection?.([]);return;
 case C.zoom:return zoomSelection(l);case C.scope:return selectionScope();
 case C.create:return window.GWEditorFeaturePanels?.openCreate?window.GWEditorFeaturePanels.openCreate(l):create(l);case C.delete:return deleteRows(l);
 case C.vertices:case C.reshape:case C.merge:case C.split:case C.replace:
 case C.moveTo:case C.align:case C.transform:
  return window.GWEditorAdvPanels?.openByCommand?.(id);
 case C.move:return window.GWEditorAdvPanels?.activateDirectTool?.("move");
 case C.rotate:return window.GWEditorAdvPanels?.activateDirectTool?.("rotate");
 case C.scale:return window.GWEditorAdvPanels?.activateDirectTool?.("scale");
 case C.snap:return window.GWSnapper?.openDialog?.()??false;
 default:return false;}}
function guardEntries(list,retry){if(!list.length)return true;const proceed=async()=>{for(const e of list){if(allEntries().includes(e)&&!await stopOne(e))return;}retry?.();};void proceed().catch(error=>say(error.message,true));return false;}
async function guardClose(){if(activeCell){try{await flushCell();}catch(_){}}for(const e of allEntries()){if(allEntries().includes(e)&&!await stopOne(e))return false;}return true;}
function guardDocument(id,retry){if(joiningMaps.has(id)){void waitForJoins(id).then(()=>retry?.()).catch(error=>say(error.message,true));return false;}const list=mapEntries(id);const end=()=>{editingMaps.delete(id);endedSources.delete(id);};if(!list.length){end();return true;}return guardEntries(list,()=>{end();retry?.();});}
function guardRemove(documentId,layerIds,retry){if(joiningMaps.has(documentId)){void waitForJoins(documentId).then(()=>retry?.()).catch(error=>say(error.message,true));return false;}const ids=new Set(layerIds.map(String));return guardEntries(allEntries().filter(e=>[...e.bindings.values()].some(b=>b.documentId===documentId&&ids.has(String(b.layerId)))),retry);}
function guardSwitch(retry){if(activeCell){void flushCell().then(()=>retry()).catch(()=>{});return false;}if(!pending&&!hasUnappliedSketch())return true;void resolvePreview().then(ok=>{if(ok)retry();});return false;}
function beforeDocumentSwitch(){window.GWEditorFeaturePanels?.onBeforeSwitch?.();window.GWEditorAdvPanels?.onBeforeSwitch?.();st()?.map?.clearHeldFrame?.();clearPendingDisplay(pending);for(const e of allEntries())dropOverlay(e);if(sketch&&!sketch.points?.length&&!sketch.edits?.size)sketch=null;window.GWLivePreview?.clear();}
function onDocumentChanged(){for(const e of allEntries())for(const l of layerViews(e))bindView(e,l);installPointer();onLayerVisibilityChanged();if(contextEntry&&!layerViews(contextEntry).length){contextEntry=null;$("gw-editor-context")?.remove();}paintButtons();window.GWEditorAttributes?.onDocumentChanged?.();window.GWEditorFeaturePanels?.onStateChanged?.();window.GWEditorAdvPanels?.onStateChanged?.();if([...joinFailures.values()].some(item=>item.documentId===doc()&&!item.reported))requestUnavailableReport();void joinNewLayers().catch(error=>say(error.message,true));}
document.addEventListener("dblclick",event=>{const td=event.target.closest(".gw-attr-table tbody td[data-field]"),tr=td?.closest("[data-feature]");if(!td||!tr||!entryFor(window.GWAttributeTable.activeLayer()))return;event.preventDefault();event.stopImmediatePropagation();void editCell(window.GWAttributeTable.activeLayer(),tr.dataset.feature,td.dataset.field,window.GWAttributeTable.currentRecord?.(tr.dataset.feature),td);},true);
document.addEventListener("click",event=>{const button=event.target.closest("[data-editor-action]");if(!button||button.disabled)return;event.preventDefault();event.stopImmediatePropagation();const action=button.dataset.editorAction,host=button.closest("[data-editor-layer]"),l=host?st()?.layers.find(l=>l.id===host.dataset.editorLayer):currentLayer(),e=entryFor(l)||contextEntry||activeEntry();
 const run=async()=>{switch(action){case"start":return queue(()=>start());case"save":return save();case"stop":return stop();case"undo":case"redo":return history(action,e);case"create":return create(l);case"delete":return deleteRows(l);case"calculate":return calculate(l);case"fields":return fieldsInfo(l);case"hide-context":contextEntry=null;$("gw-editor-context")?.remove();return;case"cancel-preview":cancelPreview();return;case"apply-preview":return applyPreview();case"apply-sketch":return applySketch();case"history":return showHistory(e);}};void run().catch(error=>say(error.message,true));},true);
document.addEventListener("keydown",event=>{if(event.key==="Escape"&&openDatePicker?.isOpen){event.preventDefault();event.stopImmediatePropagation();openDatePicker.close();activeCell?.input.focus();return;}const input=event.target.closest?.("input,textarea,select,[contenteditable]");if((event.ctrlKey||event.metaKey)&&(!input||event.key.toLowerCase()==="s")){if(event.key.toLowerCase()==="z"||event.key.toLowerCase()==="y"){const e=activeEntry();if(!e)return;event.preventDefault();event.stopImmediatePropagation();void history(event.key.toLowerCase()==="y"||event.shiftKey?"redo":"undo",e).catch(()=>{});}if(event.key.toLowerCase()==="s"&&activeEntry()){event.preventDefault();event.stopImmediatePropagation();void save().catch(()=>{});}}
 if(event.key==="Escape"&&(pending||sketch)&&!activeDialog?.isConnected){event.preventDefault();event.stopImmediatePropagation();cancelPreview();}
 if(event.key==="F2"&&!input){const td=document.activeElement?.closest?.("td[data-field]");if(td)void editCell(window.GWAttributeTable.activeLayer(),td.parentElement.dataset.feature,td.dataset.field,window.GWAttributeTable.currentRecord(td.parentElement.dataset.feature));}},true);
document.addEventListener("gw:before-tool-change",event=>{if(!pending)return;event.preventDefault();void resolvePreview().then(ok=>{if(ok)window.GWInteraction.setTool(event.detail.command,{silent:true});});});
document.addEventListener("change",event=>{if(event.target.matches?.("[data-editor-combine]"))window.GWSystem.setEditorSelectionCombine(event.target.value);});
document.addEventListener("gw:extensions-changed",()=>queueMicrotask(paintButtons));
document.addEventListener("click",event=>{if(event.target.closest("[data-tab]"))queueMicrotask(paintButtons);});
document.addEventListener("gw:extension-before-disable",event=>{if(event.detail?.id==="gis.ref-editor"&&entries.size){event.preventDefault();say("请先结束编辑会话，再停用编辑插件",true);}});
document.addEventListener("click",event=>{const button=event.target.closest("#zg-win-close");if(!button||button.dataset.editorApproved==="1"||!entries.size)return;event.preventDefault();event.stopImmediatePropagation();void guardEntries(allEntries(),()=>{button.dataset.editorApproved="1";button.click();delete button.dataset.editorApproved;});},true);


document.addEventListener("pointerdown",event=>{
 const cell=activeCell;if(!cell||cell.td.contains(event.target)||cell.datePicker?.owns(event.target))return;
 const target=event.target.closest("button,[data-command],a");
 if(!target){void flushCell().catch(()=>{});return;}
 event.preventDefault();event.stopImmediatePropagation();
 void flushCell().then(()=>{if(target.isConnected&&!target.disabled)target.click();}).catch(()=>{});
},true);

function init(){installCommandControls();registerTools();installPointer();paintButtons();onLayersChanged();
 const host=$("inspector-body");if(host&&!contextObserver){contextObserver=new MutationObserver(()=>{if(contextEntry&&!$("gw-editor-context"))queueMicrotask(renderContext);});contextObserver.observe(host,{childList:true});}
}
document.addEventListener("gw:ui-ready",()=>{installCommandControls();registerTools();paintButtons();});
document.addEventListener("gw:dialog-closed",()=>{if(reportWanted)requestUnavailableReport();});

window.GWEditor=Object.freeze({commandEnabled,onLayersChanged,onLayerVisibilityChanged,bringLayerToFront,handle,start,save,stop,history,editCell,applyAttributeEdits,replaceText,calculate,calculateDirect,deleteRows,fieldsInfo,manageFields,canManageFields,canDeleteField,deleteSingleField,tableSelectionReady,selectTableByAttribute,selectTableByLocation,selectedRows,pickOverlay,selectOverlayInShape,tableToolbar,entryFor,guardDocument,guardRemove,guardSwitch,guardClose,beforeDocumentSwitch,onDocumentChanged,onSelectionChanged,
 state:()=>{const active=editingMaps.has(doc());const list=mapEntries(doc());let dirtyCount=0,canUndo=false,canRedo=false;for(const e of list){if(e.session?.state==="dirty")dirtyCount++;if(Number(e.session?.undo)>0)canUndo=true;if(Number(e.session?.redo)>0)canRedo=true;}return {available:true,active,editableLayerCount:editableLayers().length,sessionCount:list.length,dirtyCount,canUndo,canRedo,sketch:sketch?.kind||null,pending:!!pending};},
 isEditingActive:()=>editingMaps.has(doc()),editableLayers,layerSchema:l=>entryFor(l)?.session?.schema||[],layerInfo:l=>entryFor(l)?.session?.info||null,selectedByLayer,setActiveLayer,createFeatureDirect,replaceGeometryDirect,deleteFidsDirect,previewTransformDirect,applyTransformDirect,requestForLayer,getVertexSketch,runCommandForLayer,
 revisionFor:l=>entryFor(l)?.session.revision??"readonly",sessionFor:l=>entryFor(l)?.session||null,
 pageRequest:(l,data)=>{const e=entryFor(l);return e?{path:"/api/edit/page",data:payload(e,data)}:null;},
 zoomSelection,readSelectionGeometry,flushCell,nodePick,changesPage,
 get metrics(){return {sessions:allEntries().length,busy,sketch:sketch?.kind||null,pending:!!pending};}});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();
