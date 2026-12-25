/* GeoWorkspace source-aware attribute table.
   Server-side GDB/GPKG pagination; full schema, column resizing and stable horizontal scrolling. */
(()=>{
"use strict";
const G=()=>window.GeoWorkspace, S=()=>G()?.state;
const esc=v=>String(v===null||v===undefined?"":v).replace(/[\x00-\x1f&<>"']/g,c=>({
 "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]||" "));
const formatted=n=>Number.isFinite(n)?n.toLocaleString("zh-CN"):"未知";
const state={doc:"",layer:"",page:0,size:100,version:0,renderKey:"",host:null,
 cache:new Map(),loading:null,error:"",colWidths:new Map(),localFilter:"",localLength:-1,localSortKey:"",localRows:[],
 views:new Map(),openByDoc:new Map(),activeByDoc:new Map(),scrollRestore:null,selectedByTable:new Map(),anchorByTable:new Map(),
 presentation:new Map(),selectedOnly:false,matchIndex:0,fields:[],aliases:{}};
const documentKey=()=>window.GWDocuments?.activeId||"default";
const tableKey=(doc,layer)=>doc+"|"+layer;
const presentationIndex=new WeakMap();
function fieldSettings(layer){
 const config=layer?.fieldPresentation;
 if(!config)return null;
 if(!presentationIndex.has(config)){
  presentationIndex.set(config,new Map(config.fields.map(field=>[field.name,field])));
 }
 return presentationIndex.get(config);
}
function selectionFor(layer=layerForTable()){
 const k=tableKey(documentKey(),layer?.id||"");
 if(!state.selectedByTable.has(k))state.selectedByTable.set(k,new Set());
 return state.selectedByTable.get(k);
}
function selectedIDs(layer=layerForTable()){return [...selectionFor(layer)];}
function presentation(layer=layerForTable(),documentId=documentKey()){
 const key=tableKey(documentId,layer?.id||"");
 if(!state.presentation.has(key))state.presentation.set(key,{hidden:new Set(),frozen:new Set(),alias:true,query:"",currentFid:null,sortSpecs:[]});
 const prefs=state.presentation.get(key);
 if(!prefs.frozen)prefs.frozen=new Set();
 if(!Array.isArray(prefs.sortSpecs))prefs.sortSpecs=[];
 if(prefs.project!==layer?.fieldPresentation){
  prefs.project=layer?.fieldPresentation;
  prefs.hidden=new Set((layer?.fieldPresentation?.fields||[]).filter(field=>field.hidden).map(field=>field.name));
 }
 return prefs;
}
function sortSignature(specs){
 return JSON.stringify(specs.map(({field,ascending,caseSensitive})=>[field,ascending,caseSensitive]));
}
function isSystemField(layer,field){
 if(!field)return true;
 const low=String(field).toLowerCase();
 if(/^(?:fid|oid|objectid|shape|shape_length|shape_area|shape_leng|geom|geometry|the_geom)$/.test(low)||low.startsWith("shape_"))return true;
 const info=window.GWEditor?.sessionFor(layer)?.info;
 return Boolean(info&&(info.fidColumn===field||info.geometryColumn===field));
}
function displayedFields(layer,fields=state.fields){
 const prefs=presentation(layer),hidden=prefs.hidden,frozen=prefs.frozen;
 const visible=fields.filter(field=>!hidden.has(field));
 const order=layer?.fieldPresentation?.order;
 const ordered=order?.length?[...order.filter(field=>visible.includes(field)),...visible.filter(field=>!order.includes(field))]:visible;
 const joinKeys=window.GWTableRelations?.joinColumns?.(layer)?.map(col=>col.key).filter(key=>!hidden.has(key))||[];
 const allVisible=joinKeys.length?[...ordered,...joinKeys]:ordered;
 if(!frozen?.size)return allVisible;
 return [...allVisible.filter(f=>frozen.has(f)),...allVisible.filter(f=>!frozen.has(f))];
}
function joinColumnInfo(layer,field){return window.GWTableRelations?.joinColumnByKey?.(layer,field)||null;}
function fieldValue(layer,row,field){
 const join=joinColumnInfo(layer,field);
 return join?window.GWTableRelations.joinedCellValue(layer,row,field):row?.properties?.[field];
}
function fieldLabel(field,layer=layerForTable()){
 const join=joinColumnInfo(layer,field);
 if(join)return window.GWTableRelations.joinColumnLabel(layer,field,presentation(layer).alias);
 const alias=fieldSettings(layer)?.get(field)?.alias||state.aliases[field]||layer?.fieldAliases?.[field]||
  window.GWEditor?.sessionFor(layer)?.info?.schema?.find(item=>item.name===field)?.alias;
 return presentation(layer).alias&&typeof alias==="string"&&alias.trim()?alias:field;
}
function updateFieldDisplay(field,show){
 const prefs=presentation();
 if(!field)prefs.hidden.clear();
 else if(show)prefs.hidden.delete(field);
 else prefs.hidden.add(field);
 state.renderKey="";render();
}
function setSortSpecs(specs=[]){
 const layer=layerForTable();if(!layer)return false;
 const valid=new Set(["__fid__",...state.fields]),normalized=[],seen=new Set();
 for(const item of specs||[]){
  if(!valid.has(item?.field)||seen.has(item.field))return false;
  seen.add(item.field);
  normalized.push({field:item.field,ascending:item.ascending!==false,caseSensitive:Boolean(item.caseSensitive)});
  if(normalized.length>=5)break;
 }
 const prefs=presentation(layer);
 prefs.sortSpecs=normalized;
 const prefix=documentKey()+"|"+layer.id+"|";
 for(const key of [...state.cache.keys()])if(key.startsWith(prefix))state.cache.delete(key);
 cancelRemote();
 state.page=0;state.error="";state.localSortKey="";state.renderKey="";state.version++;
 window.GWB3TableUI?.recordLayerOperation?.(layer,{
  category:"表格浏览",
  description:normalized.length?"排序："+normalized.map(s=>(fieldLabel(s.field,layer)||s.field)+(s.ascending?"(升序)":"(降序)")).join(" → "):"清除排序",
  status:"已设置"
 });
 render();
 return true;
}
function toggleFreezeField(field){
 const layer=layerForTable();if(!layer||!field)return false;
 const frozen=presentation(layer).frozen;
 const freeze=!frozen.has(field);
 if(freeze)frozen.add(field);else frozen.delete(field);
 state.renderKey="";state.version++;
 window.GWB3TableUI?.recordLayerOperation?.(layer,{
  category:"字段显示",field,
  description:(freeze?"冻结字段：":"取消冻结字段：")+field,
  status:"已生效"
 });
 render();
 return freeze;
}
function onFieldDeleted(layer,field,documentId){
 if(!layer||!field)return;
 const prefs=presentation(layer,documentId);
 prefs.hidden.delete(field);
 prefs.frozen?.delete(field);
 if(Array.isArray(prefs.sortSpecs))prefs.sortSpecs=prefs.sortSpecs.filter(s=>s.field!==field);
 if(layerForTable()===layer)state.fields=state.fields.filter(f=>f!==field);
 state.localSortKey="";
}
function setAliases(show){presentation().alias=Boolean(show);state.renderKey="";render();}
function refreshPresentation(layer){
 if(layerForTable()!==layer)return;
 state.renderKey="";render();window.GWB3TableUI?.update?.();
}
function resetFieldOrder(layer=layerForTable()){
 if(!layer)return false;
 const hadOrder=Array.isArray(layer.fieldPresentation?.order)&&layer.fieldPresentation.order.length>0;
 if(hadOrder){
  layer.fieldPresentation.order=[];
  window.GWProject?.noteEdit?.();
 }
 window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"字段管理",description:hadOrder?"重置字段顺序":"确认默认字段顺序",status:"已生效"});
 refreshPresentation(layer);
 window.GeoWorkspace?.toast?.(hadOrder?"已重置为默认字段顺序":"当前已是默认字段顺序");
 return true;
}
function isFieldReadOnly(layer,field){return Boolean(joinColumnInfo(layer,field))||fieldSettings(layer)?.get(field)?.readonly===true;}
const cellText=value=>value==null?"":typeof value==="object"?JSON.stringify(value):String(value);
const tsv=value=>/[\t\r\n"]/.test(value)?'"'+value.replaceAll('"','""')+'"':value;
async function copyRows(layer,selected){
 if(!layer||!selected.length)return;
 const fields=state.layer===layer.id&&state.fields.length?state.fields:
  (await window.GWTableRelations.getLayerFields(layer)).map(field=>field.name).filter(field=>!isSystemField(layer,field));
 const columns=["FID",...displayedFields(layer,fields)];
 const lines=[columns.join("\t")];
 let size=lines[0].length;
 const append=async rows=>{
  if(rows.length&&columns.some(col=>joinColumnInfo(layer,col))){
   await window.GWTableRelations?.ensureJoinValuesForRows?.(layer,rows);
  }
  for(const row of rows){
   const line=[tsv(String(row.id)),...columns.slice(1).map(field=>tsv(cellText(fieldValue(layer,row,field))))].join("\t");
   size+=line.length+2;
   if(size>4_000_000)throw Error("复制内容过大，请缩小选择范围");
   lines.push(line);
  }
 };
 if(isRemote(layer)){
  await window.GWSystem.blocking("正在读取所选属性","spin",async wait=>{
   for(let offset=0;offset<selected.length;offset+=500){
    const batch=selected.slice(offset,offset+500);
    await append((await readSelectedRows(layer,batch)).rows);
    wait.step("已读取 "+Math.min(offset+batch.length,selected.length)+" 条");
   }
  });
 }else{
  const ids=new Set(selected);
  await append((layer.features||[]).filter(row=>ids.has(String(row.id))));
 }
 await copyValue(lines.join("\r\n"));
}
async function copyValue(text){
 if(!text)return G()?.toast?.("该单元格没有内容");
 const ok=await window.GWSystem.copyText(text);
 G()?.toast?.(ok?"已复制到剪贴板":"剪贴板写入失败",!ok);
}
function paintMatches(step=0,focus=false){
 const root=state.host?.isConnected?state.host:document.getElementById("bottom-panel-body");
 const query=presentation().query.trim().toLocaleLowerCase();
 root?.querySelector(".gw-attr-match")?.classList.remove("gw-attr-match");
 const matches=query?[...root?.querySelectorAll(".gw-attribute-host:not([inert]) tr[data-feature] td")||[]]
  .filter(cell=>cell.textContent.toLocaleLowerCase().includes(query)):[];
 state.matchIndex=matches.length?(Math.min(state.matchIndex,matches.length-1)+step+matches.length)%matches.length:0;
 const match=matches[state.matchIndex];
 if(match){
  match.classList.add("gw-attr-match");
  if(focus)match.scrollIntoView({block:"nearest",inline:"nearest"});
 }
 const status=document.getElementById("b3-find-status");
 if(status)status.textContent=match?(state.matchIndex+1)+"/"+matches.length:query?"0 项":"";
 for(const button of document.querySelectorAll("[data-attr-find-step]"))button.disabled=!matches.length;
}
function findOnPage(query){presentation().query=query;state.matchIndex=0;paintMatches(0,true);}
/* The attribute tables and the map share original FIDs, not a second GIS tool.
   Keep the focused table independent from the map's active layer and viewport. */
let mapSyncFrame=0, selectionVersion=0, selectionRun=null;
function mapSelectionItems(){
 const doc=documentKey(),items=[];
 for(const layer of available()){
  const selected=state.selectedByTable.get(tableKey(doc,layer.id));
  if(!selected?.size)continue;
  const remote=isRemote(layer);
  const localFeatures=remote?null:new Map((layer.features||[])
   .filter(feature=>selected.has(String(feature.id))).map(feature=>[String(feature.id),feature]));
  for(const id of selected){
   // Native MVT IDs are numeric OGR FIDs. Local features may carry string IDs.
   if(remote&&!/^\d+$/.test(String(id))&&!(window.GWEditor?.sessionFor(layer)&&String(id).startsWith("temp:")))continue;
   const feature=localFeatures?.get(String(id))||
    {id:/^\d+$/.test(String(id))&&Number.isSafeInteger(Number(id))?Number(id):String(id)};
   items.push({layer,feature});
  }
 }
 return items;
}
function syncTableSelectionToMap(){
 const items=mapSelectionItems();
 if(window.GWSystem?.setSelection)
  window.GWSystem.setSelection(items,{combine:"create",preserveContext:true,skipRefresh:true,origin:"attribute-table"});
 else window.GWMapLibre?.syncSelection?.(items);
}
function scheduleMapSync(){
 selectionVersion++;
 if(mapSyncFrame)return;
 const doc=documentKey();
 mapSyncFrame=requestAnimationFrame(()=>{
  mapSyncFrame=0;
  if(documentKey()===doc)syncTableSelectionToMap();
 });
}
function adoptMapSelection(items){
 const doc=documentKey(),byLayer=new Map(),active=layerForTable();
 let selectionChanged=false;
 for(const item of items||[]){
  if(!item?.layer?.id||item.feature?.id===undefined||item.feature?.id===null)continue;
  const id=String(item.layer.id);
  if(!byLayer.has(id))byLayer.set(id,new Set());
  byLayer.get(id).add(String(item.feature.id));
 }
 for(const layer of available()){
  const key=tableKey(doc,layer.id);
  const old=state.selectedByTable.get(key),next=byLayer.get(String(layer.id));
  if(!old?.size&&!next?.size)continue;
  if(old?.size===next?.size){
   let unchanged=true;
   for(const id of old)if(!next.has(id)){unchanged=false;break;}
   if(unchanged)continue;
  }
  state.selectedByTable.set(key,next||new Set());
  if(layer===active)selectionChanged=true;
 }
 if(selectionChanged){selectionVersion++;refreshSelectionPage();}
 else updateSelectionDOM();
}
function refreshSelectionPage({preservePage=false}={}){
 if(state.selectedOnly&&document.getElementById("bottom-panel-body")){
  const prefs=presentation();
  if(!selectionFor().has(prefs.currentFid))prefs.currentFid=null;
  cancelRemote();state.error="";if(!preservePage)state.page=0;
  state.renderKey="";state.version++;render();
 }else updateSelectionDOM();
}

function setCurrentRow(body,row=null,prefs=presentation()){
 const previous=body.querySelector('tr[aria-current="true"]');
 if(previous!==row)previous?.removeAttribute("aria-current");
 if(row)row.setAttribute("aria-current","true");
 prefs.currentFid=row?.dataset.feature??null;
}

function updateSelectionDOM(){
 const layer=layerForTable(),selected=selectionFor(layer);
 const host=state.host?.isConnected?state.host:document.getElementById("bottom-panel-body");
 if(host){
  const rows=[...host.querySelectorAll(".gw-attribute-host:not([inert]) tr[data-feature]")];
  let visible=0;
  for(const row of rows){
   const marked=selected.has(row.dataset.feature);
   if(marked)visible++;
   row.classList.toggle("selected",marked&&!state.selectedOnly);
   row.setAttribute("aria-selected",String(marked));
  }
  const summary=host.querySelector(".gw-attribute-host:not([inert]) .gw-attr-selection-count");
  if(summary)summary.textContent="本页已选 "+formatted(visible)+" 条";
  const total=host.querySelector(".gw-attr-selected-total");
  if(total)total.textContent="已选 "+formatted(selected.size)+" 条";
 }
 window.GWB3TableUI?.update?.();
 window.GWEditor?.onSelectionChanged?.();
}
function toggleTableRow(row,e){
 const layer=layerForTable();if(!layer)return;
 const selected=selectionFor(layer),id=row.dataset.feature;
 if(state.selectedOnly){
  if(!e.shiftKey&&(e.ctrlKey||e.metaKey)){
   if(selected.delete(id)){scheduleMapSync();refreshSelectionPage({preservePage:true});}
  }else{
   setCurrentRow(row.parentElement,row);
   e.target?.closest("td")?.focus({preventScroll:true});
  }
  return;
 }
 const rows=[...row.closest("tbody").querySelectorAll("tr[data-feature]")],key=tableKey(documentKey(),layer.id);
 const index=rows.indexOf(row),anchor=state.anchorByTable.get(key);
 if(e.shiftKey&&anchor!==undefined&&anchor>=0&&anchor<rows.length){
  if(!e.ctrlKey&&!e.metaKey)selected.clear();
  for(let i=Math.min(anchor,index);i<=Math.max(anchor,index);i++)selected.add(rows[i].dataset.feature);
 }else if(e.ctrlKey||e.metaKey){
  if(selected.has(id))selected.delete(id);else selected.add(id);
  state.anchorByTable.set(key,index);
 }else{selected.clear();selected.add(id);state.anchorByTable.set(key,index);}scheduleMapSync();
 refreshSelectionPage();
}
function applyLayerSelection(layer,ids,items){
 const key=tableKey(documentKey(),layer.id);
 state.selectedByTable.set(key,ids);
 state.anchorByTable.delete(key);
 selectionVersion++;
 window.GWSystem.replaceLayerSelection(layer,items,ids);
 if(layerForTable()===layer)refreshSelectionPage();else updateSelectionDOM();
}
 let pendingJump=null;
function setLayerSelection(targetLayer,fidStrings=[],opts={}){
 if(!targetLayer||!available().some(l=>l.id===targetLayer.id))return false;
 const ids=new Set((fidStrings||[]).map(x=>String(x)));
 let items;
 if(isRemote(targetLayer)){
  items=[...ids].map(id=>({layer:targetLayer,feature:{id:/^\d+$/.test(id)&&Number.isSafeInteger(Number(id))?Number(id):id}}));
 }else{
  const byId=new Map((targetLayer.features||[]).map(f=>[String(f.id),f]));
  items=[...ids].map(id=>byId.get(id)).filter(Boolean).map(feature=>({layer:targetLayer,feature}));
 }
 applyLayerSelection(targetLayer,ids,items);
 if(opts.openTable){
  if(!document.getElementById("bottom-panel-body"))window.GeoWorkspaceBottom?.open?.();
  openLayer(targetLayer);
  setRecordScope(Boolean(opts.selectedOnly&&ids.size>0));
 }
 return true;
}
function clearLayerSelection(layer){
 if(!layer||!selectionFor(layer).size)return;
 cancelSelectionRun();
 applyLayerSelection(layer,new Set(),[]);
}
const clearCurrentSelection=()=>clearLayerSelection(layerForTable());
function canSelectLayer(layer){
 if(!layer||!available().includes(layer)||layer.missing||layer.visible===false||selectionRun)return false;
 if(isRemote(layer)||layer.nativeMvt)return window.GWEditor?.tableSelectionReady?.(layer,"attribute")===true;
 const rows=layer.features;
 return Array.isArray(rows)&&(!layer.sourcePath||Number.isFinite(layer.sourceCount)&&layer.sourceCount===rows.length);
}
const canInvertSelection=()=>canSelectLayer(layerForTable());
function cancelSelectionRun(){
 selectionRun?.abort();
}
function invertSelection(){return selectLayerRecords(layerForTable(),true,true);}
async function selectLayerRecords(layer,invert,fromTable=false){
 if(!canSelectLayer(layer))return;
 const owner=documentKey(),name=invert?"切换选择":"全选";
 const sameLayer=()=>documentKey()===owner&&available().includes(layer)&&(!fromTable||layerForTable()===layer)&&layer.visible!==false;
 const run=new AbortController();
 selectionRun=run;window.GWB3TableUI?.update?.();
 try{
  await window.GWEditor?.flushCell?.();
  if(run.signal.aborted||!sameLayer())return;
  const version=selectionVersion,previous=selectionFor(layer);
  const session=window.GWEditor?.sessionFor(layer),revision=session?.revision;
  const remote=isRemote(layer)||layer.nativeMvt;
  const current=()=>!run.signal.aborted&&sameLayer()&&
   selectionVersion===version&&window.GWEditor?.sessionFor(layer)?.id===session?.id&&
   window.GWEditor?.sessionFor(layer)?.revision===revision;
  const apply=async (records,sourceFids)=>{
   if(!current()){if(!run.signal.aborted)G()?.toast?.("图层、选集或编辑版本已变化，请重新执行"+name,true);return;}
   const ids=new Set(),items=[];
   let frameStart=performance.now();
   for(let i=0;i<records.length;i++){
    if(i%256===0&&performance.now()-frameStart>=6){
     await new Promise(requestAnimationFrame);
     if(!current()){if(!run.signal.aborted)G()?.toast?.("选集或编辑版本已变化，请重新执行"+name,true);return;}
     frameStart=performance.now();
    }
    const record=records[i],id=String(sourceFids?record:record.id);
    if((invert&&previous.has(id))||ids.has(id))continue;
    ids.add(id);
    items.push({layer,feature:sourceFids?{type:"Feature",id,properties:{},geometry:null}:record});
   }
   applyLayerSelection(layer,ids,items);
   G()?.toast?.(name+"完成，当前图层已选 "+formatted(ids.size)+" 条");
  };
  if(remote){
   const target=session?{sessionId:session.id,revision,layer:layer.sourceLayer||layer.name}:
    {path:layer.sourcePath,layer:layer.sourceLayer};
   await window.GeoWorkspaceTasks.runMapTask("table_select_attribute",{documentId:owner,target,action:"enumerate",selectionMode:invert?"invert":"all"},result=>{
    if(!Array.isArray(result?.fids))throw Error("未收到完整的图层 FID 清单");
    return apply(result.fids,true);
   },undefined,run.signal);
  }else await apply(layer.features,false);
 }catch(error){
  if(!run.signal.aborted){
   window.GWDiagnostics?.emit?.("web.gis","ERROR",invert?"ATTRIBUTE_INVERT_FAILED":"LAYER_SELECT_ALL_FAILED",String(error.message||error));
   G()?.toast?.(name+"失败："+(error.message||"无法读取图层记录"),true);
  }
 }finally{
  selectionRun=null;
  window.GWB3TableUI?.update?.();
 }
}
function canZoomSelection(){
 const layer=layerForTable();
 if(!layer||layer.visible===false||layer.kind==="table"||!S()?.map)return false;
 const selected=selectionFor(layer);
 if(!selected.size)return false;
 if(window.GWEditor?.sessionFor(layer))return window.GWEditor.tableSelectionReady(layer,"attribute");
 if(layer.nativeMvt){
  if(!layer.nativeRegistration?.id)return false;
  for(const id of selected)if(/^\d+$/.test(id)&&Number.isSafeInteger(Number(id)))return true;
  return false;
 }
 return (layer.features||[]).some(feature=>feature.geometry&&selected.has(String(feature.id)));
}
function zoomCurrentSelection(){
 if(!canZoomSelection())return;
 if(mapSyncFrame){cancelAnimationFrame(mapSyncFrame);mapSyncFrame=0;syncTableSelectionToMap();}
 const layer=layerForTable();
 return window.GWSystem.zoomSelected(layer.id,null,{useEditGeometry:true,tableStillActive:()=>
  layerForTable()===layer&&layer.visible!==false&&!!document.getElementById("bottom-panel-body")});
}
function selectCurrentPage(scroll=null){
 if(state.selectedOnly)return;
 const layer=layerForTable();if(!layer)return;
 const host=scroll?.closest(".gw-attribute-host")||state.host;
  const rows=[...(host?.querySelectorAll(".gw-attr-table tbody tr[data-feature]")||[])];
 const selected=selectionFor(layer);
 for(const row of rows){selected.add(row.dataset.feature);}scheduleMapSync();
 refreshSelectionPage();
}
const available=()=>S()?.layers?.filter(l=>l&&l.id&&!l.graphicsStorage&&(l.kind==="table"||l.stream||l.features)&&l.kind!=="raster")||[];
function layerForTable(){
 const doc=documentKey(),selected=state.activeByDoc.get(doc);
 if(state.activeByDoc.has(doc))return available().find(l=>l.id===selected)||null;
 return S()?.layer||null;
}
function saveView(){
 if(!state.layer)return;
 const scroll=state.host?.querySelector(".gw-attr-scroll");
 const prior=state.views.get(tableKey(state.doc,state.layer))||{};
 state.views.set(tableKey(state.doc,state.layer),{
   page:state.page,size:state.size,selectedOnly:state.selectedOnly,fields:state.fields,aliases:state.aliases,
   filter:document.getElementById("table-filter")?.value??prior.filter??"",
   left:scroll?.scrollLeft??prior.left??0,top:scroll?.scrollTop??prior.top??0});
}
function listOpen(){
 const doc=documentKey(),current=available(),ids=state.openByDoc.get(doc)||[];
 return ids.map(id=>current.find(l=>l.id===id)).filter(Boolean);
}
function openLayer(layer){
 if(!layer||!available().some(l=>l.id===layer.id))return false;
 if(layer!==layerForTable())cancelSelectionRun();
 window.GWUI?.closeContextMenu?.();
 const doc=documentKey(),ids=state.openByDoc.get(doc)||[];
 if(!ids.includes(layer.id))ids.push(layer.id);
 state.openByDoc.set(doc,ids);
 state.activeByDoc.set(doc,layer.id);
 state.renderKey="";
 render();
 return true;
}
function closeLayer(id){
 window.GWUI?.closeContextMenu?.();
 const doc=documentKey(),ids=(state.openByDoc.get(doc)||[]).filter(x=>x!==id);
 state.openByDoc.set(doc,ids);
 const key=tableKey(doc,id),prefs=state.presentation.get(key);
 if(prefs)prefs.currentFid=null;
 state.selectedByTable.delete(key);state.anchorByTable.delete(key);scheduleMapSync();
 if(state.activeByDoc.get(doc)===id){cancelSelectionRun();state.activeByDoc.set(doc,ids[ids.length-1]||"");}
 state.renderKey="";render();
 if(!ids.length)window.GeoWorkspaceBottom?.close?.();
}
function refreshLayer(){
 const doc=documentKey(),id=layerForTable()?.id;
 if(!id)return;
 for(const key of [...state.cache.keys()])if(key.startsWith(doc+"|"+id+"|"))state.cache.delete(key);
 cancelRemote();state.error="";state.renderKey="";state.version++;render();
}
function selectedPage(layer){
 const ids=selectionFor(layer),start=state.page*state.size,page=[];
 let index=0;
 for(const id of ids){
  if(index++<start)continue;
  page.push(id);if(page.length===state.size)break;
 }
 return {ids:page,count:ids.size};
}
function cacheKey(layer,scope){
 const specs=presentation(layer).sortSpecs;
 const key=[state.doc,layer.id,state.page,state.size];
 if(window.GWEditor?.sessionFor(layer))key.push("edit",window.GWEditor.revisionFor(layer));
 if(specs.length)key.push("sort",sortSignature(specs));
 if(state.selectedOnly){
  if(specs.length)key.push("sorted-selection",selectionVersion);
  else{
   const page=scope||selectedPage(layer);
   key.push("selected",page.count,...page.ids);
  }
 }
 return key.join("|");
}
function nextEpoch(){return "a"+crypto.randomUUID().replace(/-/g,"");}
function cancelRemote(){
 const pending=state.loading;
 if(!pending)return;
 pending.controller?.abort();
 if(pending.epoch&&S()?.csrf)void fetch("/api/fs/cancel",{method:"POST",
  credentials:"same-origin",keepalive:true,
  headers:{"Content-Type":"application/json","X-CSRF-Token":S().csrf},
  body:JSON.stringify({epoch:pending.epoch})}).catch(error=>{
   window.GWDiagnostics?.emit?.("web.gis","WARNING","ATTRIBUTE_CANCEL_REQUEST_FAILED",String(error.message||error));
  });
 state.loading=null;
}
const isRemote=layer=>Boolean(layer?.sourcePath&&layer.sourceLayer&&(window.GWEditor?.sessionFor(layer)||layer.stream||/\.(gpkg|sqlite|db)$/i.test(layer.sourcePath)));
function reset(layer){
 const doc=documentKey(),id=layer?.id||"";
 if(state.doc===doc&&state.layer===id)return;
 saveView();cancelRemote();cancelSelectionRun();
 const previous=state.views.get(tableKey(doc,id));
 state.doc=doc;state.layer=id;state.page=previous?.page??0;state.size=previous?.size??100;
 state.selectedOnly=previous?.selectedOnly??false;state.matchIndex=0;
 state.fields=previous?.fields??[];state.aliases=previous?.aliases??{};
 state.scrollRestore=previous?{left:previous.left||0,top:previous.top||0}:{left:0,top:0};
 state.version++;state.renderKey="";
 state.error="";state.localLength=-1;state.localFilter=previous?.filter?.trim()||"";state.localRows=[];
 const input=document.getElementById("table-filter");if(input)input.value=previous?.filter||"";
}
function setRecordScope(selected){
 if(!layerForTable()||state.selectedOnly===selected)return;
 state.selectedOnly=selected;state.matchIndex=0;state.page=0;
 state.anchorByTable.delete(tableKey(state.doc,state.layer));
 cancelRemote();state.error="";state.renderKey="";state.version++;render();
}
async function readSelectedRows(layer,ids,{epoch,signal}={}){
 const original={path:layer.sourcePath,layer:layer.sourceLayer,epoch:epoch||nextEpoch()};
 const edit=window.GWEditor?.pageRequest?.(layer,{...original,page:0,pageSize:Math.max(1,ids.length),selectedFids:ids});
 const result=await window.GWSystem.api(edit?.path||"/api/fs/attributes",{method:"POST",signal,data:edit?.data||{...original,fids:ids}});
 if(edit&&result.editRevision!==window.GWEditor.revisionFor(layer))throw Error("编辑版本已变化，请重试");
 if(result.rows.length!==ids.length)throw Error("所选记录已变化，请清除失效选择后重试");
 return result;
}
function fetchRemote(layer,scope,host){
 const sortSpecs=presentation(layer).sortSpecs||[];
 const key=cacheKey(layer,scope);
 if(state.cache.has(key))return state.cache.get(key);
 if(state.loading?.key===key){state.loading.host=host;return null;}
 if(state.error)return null;
 cancelRemote();
 const token=++state.version,controller=new AbortController(),epoch=nextEpoch();
 state.error="";
 const loading={key,token,epoch,controller,host,attempt:0};
 state.loading=loading;
 async function read(){
  for(let attempt=0;attempt<3;attempt++){
   if(controller.signal.aborted)return;
   loading.attempt=attempt+1;
   try{
    let data;
    const session=window.GWEditor?.sessionFor(layer);
    if(sortSpecs.length){
     const sortedPayload={
      path:layer.sourcePath,layer:layer.sourceLayer||layer.name,
      ...(session?{sessionId:session.id,revision:session.revision}:{}),
      page:state.page,pageSize:state.size,sortSpecs,epoch,
      ...(state.selectedOnly?{selectedFids:selectedIDs()}:{})
     };
     data=await window.GWSystem.api("/api/attributes/sorted-page",{method:"POST",signal:controller.signal,data:sortedPayload});
     if(session&&data.editRevision!==window.GWEditor.revisionFor(layer)){if(state.loading?.token===token){state.loading=null;state.renderKey="";render(loading.host.id);}return;}
    }else{
     const original={path:layer.sourcePath,layer:layer.sourceLayer,page:state.page,pageSize:state.size,epoch,
       after:state.page>0&&state.cache.get([state.doc,layer.id,state.page-1,state.size].join("|"))?.cursorSupported?
        state.cache.get([state.doc,layer.id,state.page-1,state.size].join("|"))?.nextCursor:null};
     const edit=scope?null:window.GWEditor?.pageRequest?.(layer,original);
     data=scope?
      {...await readSelectedRows(layer,scope.ids,{epoch,signal:controller.signal}),count:scope.count,page:original.page,
       hasMore:(original.page+1)*original.pageSize<scope.count}:
      await window.GWSystem.api(edit?.path||"/api/fs/attributes",{method:"POST",signal:controller.signal,data:edit?.data||original});
     if(edit&&data.editRevision!==window.GWEditor.revisionFor(layer)){if(state.loading?.token===token){state.loading=null;state.renderKey="";render(loading.host.id);}return;}
    }
    if(state.loading?.token===token&&Number.isFinite(data.count)&&state.page>Math.max(0,Math.ceil(data.count/state.size)-1)){state.page=Math.max(0,Math.ceil(data.count/state.size)-1);state.loading=null;state.renderKey="";render(loading.host.id);return;}
    if(controller.signal.aborted)return;
    if(state.cache.size>24)state.cache.delete(state.cache.keys().next().value);
    state.cache.set(key,data);
    if(state.loading?.token===token){state.loading=null;state.renderKey="";render(loading.host.id);}
    return;
   }catch(error){
    if(controller.signal.aborted||error.name==="AbortError")return;
    const msg=error.message||"属性分页读取失败";
    const transient=/503|504|超时|繁忙|稍后重试|GDAL任务队列|空间任务队列/.test(msg);
    if(!transient||attempt===2){
     if(state.loading?.token===token){state.loading=null;state.error=msg;state.renderKey="";render(loading.host.id);}
     return;
    }
    if(state.loading?.token===token){
     const status=loading.host.querySelector(".gw-attr-state-label");
     if(status)status.textContent="属性读取繁忙，正在重试（"+(attempt+2)+"/3）";
    }
    await new Promise(resolve=>setTimeout(resolve,(attempt+1)*500));
   }
  }
 }
 void read();
 return null;
}
function sortFeaturesLocal(list,specs){
 if(!specs?.length)return list;
 const copy=[...list];
 const compareVals=(va,vb,asc,cs)=>{
  const nullA=va===null||va===undefined||(typeof va==="number"&&!Number.isFinite(va));
  const nullB=vb===null||vb===undefined||(typeof vb==="number"&&!Number.isFinite(vb));
  if(nullA&&nullB)return 0;
  if(nullA)return 1; // Nulls always stay at bottom
  if(nullB)return -1;
  let cmp=0;
  if(typeof va==="number"&&typeof vb==="number")cmp=va-vb;
  else if(typeof va==="boolean"&&typeof vb==="boolean")cmp=(va===vb?0:va?1:-1);
  else{
   const sa=cs?String(va):String(va).toLocaleLowerCase();
   const sb=cs?String(vb):String(vb).toLocaleLowerCase();
   cmp=sa<sb?-1:sa>sb?1:0;
  }
  return asc?cmp:-cmp;
 };
 copy.sort((a,b)=>{
  for(const spec of specs){
   const va=spec.field==="__fid__"?Number(a.id):a.properties?.[spec.field];
   const vb=spec.field==="__fid__"?Number(b.id):b.properties?.[spec.field];
   const c=compareVals(va,vb,spec.ascending!==false,spec.caseSensitive);
   if(c!==0)return c;
  }
  return 0;
 });
 return copy;
}
function localPage(layer,filter){
 const specs=presentation(layer).sortSpecs||[];
 const skey=sortSignature(specs);
 if(state.localLength!==layer.features.length||state.localFilter!==filter||state.localSortKey!==skey){
  const q=filter.trim().toLowerCase();
  const base=q?layer.features.filter(f=>Object.values(f.properties||{}).some(v=>String(v).toLowerCase().includes(q))):layer.features;
  state.localRows=sortFeaturesLocal(base,specs);
  state.localLength=layer.features.length;state.localFilter=filter;state.localSortKey=skey;
 }
 const selected=state.selectedOnly?selectionFor(layer):null;
 const all=selected?state.localRows.filter(row=>selected.has(String(row.id))):state.localRows;
 const max=Math.max(0,Math.ceil(all.length/state.size)-1);
 if(state.page>max)state.page=max;
 const start=state.page*state.size;
 return {rows:all.slice(start,start+state.size),count:all.length,page:state.page,
  pageSize:state.size,hasMore:start+state.size<all.length,
  fields:Object.keys(layer.features[0]?.properties||{})};
}
function pageData(layer,filter,host){
 if(isRemote(layer)){
  const sortSpecs=presentation(layer).sortSpecs||[];
  if(state.selectedOnly){
   const count=selectionFor(layer).size;
   state.page=Math.min(state.page,Math.max(0,Math.ceil(count/state.size)-1));
   if(sortSpecs.length){
    if(!count)return {rows:[],fields:state.fields,count:0,page:0,hasMore:false};
    return fetchRemote(layer,null,host);
   }
   const scope=selectedPage(layer);
   if(!scope.ids.length)return {rows:[],fields:state.fields,count:0,page:0,hasMore:false};
   return fetchRemote(layer,scope,host);
  }
  const remote=fetchRemote(layer,null,host);
  if(!remote)return null;
  if(!filter)return remote;
  const q=filter.toLowerCase();
  return {...remote,rows:remote.rows.filter(x=>Object.values(x.properties||{}).some(v=>String(v).toLowerCase().includes(q)))};
 }
 return localPage(layer,filter);
}
function widthsKey(layer,col){return state.doc+"::"+layer.id+"::"+col;}
function columnWidth(layer,col){
 return state.colWidths.get(widthsKey(layer,col))||(col==="#"?98:Math.max(118,Math.min(230,Math.max(135,col.length*13+36))));
}
function updateLabels(layer,data,filter){
 const context=document.getElementById("table-context"),count=document.getElementById("attribute-count");
 if(count)count.textContent=formatted(data?.count??layer?.sourceCount??layer?.features?.length??0);
 if(context)context.textContent=layer?layer.name+" · "+(isRemote(layer)?"源数据分页":"当前图层数据")+
  " · "+formatted(data?.count??layer.sourceCount??layer.features.length)+" 条"+(filter&&isRemote(layer)?" · 仅筛选本页":""):"未选择图层";
 const input=document.getElementById("table-filter");
 if(input)input.placeholder=isRemote(layer)?"筛选当前页（不查询全库）":"筛选当前图层全部已加载记录";
 window.GWB3TableUI?.update?.(layer,data);
}
function markup(layer,data,filter){
 const rows=data.rows,fields=displayedFields(layer,data.fields?.length?data.fields:state.fields);
 const settings=fieldSettings(layer);
 const joinCols=new Map((window.GWTableRelations?.joinColumns?.(layer)||[]).map(c=>[c.key,c]));
 const columns=["#",...fields];
 const widths=columns.map(col=>columnWidth(layer,col));
 const tableWidth=widths.reduce((a,b)=>a+b,0);
 const selection=selectionFor(layer);
 const currentFid=state.selectedOnly?presentation(layer).currentFid:null;
 const start=state.page*state.size;
 const total=Number.isFinite(data.count)?data.count:null;
 const last=Math.max(0,Math.ceil((total||0)/state.size)-1);
 const more=data.hasMore;
 const range=filter&&isRemote(layer)?"本页显示 "+formatted(rows.length)+" 条":
  rows.length?"第 "+formatted(start+1)+"–"+formatted(start+rows.length)+" 条":"本页 0 条";
 const pageControl=total===null?'<span>第 '+formatted(state.page+1)+' 页</span>':
  '<label class="gw-page-number">第 <input type="number" data-page-number aria-label="跳至页码" min="1" max="'+(last+1)+'" value="'+(state.page+1)+'" '+(!last?'disabled':'')+'> / '+formatted(last+1)+' 页</label>';
 const paginator='<div class="gw-attr-pager"><div class="gw-attr-page-summary">'+
  '<div class="gw-attr-count">'+range+(total===null?" · 总数未知":" · 共 "+formatted(total)+" 条")+'</div>'+
  '<strong class="gw-attr-selected-total"></strong><div class="gw-attr-selection-count"></div></div>'+
  '<div class="gw-page-actions">'+
  '<button type="button" data-page="first" aria-label="首页" data-gw-tip-desc="首页" '+(!state.page?'disabled':'')+'>«</button>'+
  '<button type="button" data-page="prev" aria-label="上一页" data-gw-tip-desc="上一页" '+(!state.page?'disabled':'')+'>‹</button>'+
  pageControl+
  '<button type="button" data-page="next" aria-label="下一页" data-gw-tip-desc="下一页" '+(!more?'disabled':'')+'>›</button>'+
  '<button type="button" data-page="last" aria-label="末页" data-gw-tip-desc="末页" '+(total===null||!more?'disabled':'')+'>»</button>'+
  '<label class="gw-page-size"><select data-page-size aria-label="每页显示条数">'+[50,100,200,500].map(v=>'<option value="'+v+'"'+(state.size===v?' selected':'')+'>'+v+' 条/页</option>').join("")+'</select></label>'+
  '<button type="button" data-attr-selection-action="refresh" aria-label="刷新当前页" data-gw-tip-desc="刷新当前页">↻</button></div></div>';
 const note=filter&&isRemote(layer)?'<div class="gw-table-note">当前筛选仅在这一页内生效，翻页可查看其他记录。</div>':"";
 const corrupt=data.encodingWarning?'<div class="gw-table-note gw-attr-warning">源数据中发现无法按 UTF-8 还原的属性字节，已替换异常文本；原始 GIS 文件未被修改。</div>':"";
 const prefs=presentation(layer),frozenSet=prefs.frozen,sortSpecs=prefs.sortSpecs;
 const frozenCount=fields.filter(f=>frozenSet.has(f)).length;
 const stickyLefts=[0];
 for(let i=0;i<frozenCount;i++)stickyLefts.push(stickyLefts[i]+widths[i]);
 const stickyStyles=stickyLefts.map((left,i)=>'--gw-attr-left-'+i+':'+left+'px').join(';');
 const table='<table class="data-table gw-attr-table" role="grid" aria-multiselectable="true" style="width:'+tableWidth+'px;min-width:'+tableWidth+'px;'+stickyStyles+'">'+
  '<colgroup>'+columns.map((col,i)=>'<col data-col-index="'+i+'" style="width:'+widths[i]+'px">').join("")+'</colgroup>';
 const sortIndexMap=new Map(sortSpecs.map((s,idx)=>[s.field,{idx,asc:s.ascending!==false}]));
 const freezeStyle=(i)=>i<=frozenCount?' style="left:var(--gw-attr-left-'+i+')" data-freeze-col="'+i+'"':"";
 const freezeClass=(i)=>i<=frozenCount?("gw-col-frozen"+(i===frozenCount&&frozenCount>0?" gw-col-freeze-edge":"")):"";
 const fullTable=table+
  '<thead><tr>'+columns.map((col,i)=>{
   const join=i?joinCols.get(col):null;
   const title=i?(join?"连接字段："+join.joinLayerName+"."+join.rawField:col):"原始 FID";
   const sortMeta=sortIndexMap.get(i?col:"__fid__");
   const sortBadge=sortMeta?'<em class="gw-th-sort" data-gw-tip-desc="'+(sortMeta.asc?"升序":"降序")+'">'+(sortMeta.asc?"▲":"▼")+(sortSpecs.length>1?(sortMeta.idx+1):"")+'</em>':"";
   const freezeBadge=i&&frozenSet.has(col)?'<em class="gw-th-freeze-pin" data-gw-tip-desc="已冻结列" aria-hidden="true">◆</em>':"";
   const thCls=[join?"gw-attr-join-col":"",freezeClass(i)].filter(Boolean).join(" ");
   const sortAria=sortMeta?.idx===0?' aria-sort="'+(sortMeta.asc?"ascending":"descending")+'"':"";
   return '<th scope="col"'+(thCls?' class="'+thCls+'"':'')+' data-gw-tip-desc="'+esc(title)+'" data-col-index="'+i+'"'+(i?' data-field="'+esc(col)+'"':'')+freezeStyle(i)+sortAria+'>'+
    '<button type="button" class="gw-th-label" data-field-menu="'+(i?esc(col):"__fid__")+'" aria-haspopup="menu"><span>'+(i?esc(fieldLabel(col,layer)):"FID")+'</span>'+sortBadge+freezeBadge+'<i aria-hidden="true">⌄</i></button>'+
    '<span class="gw-col-resize" data-gw-tip-desc="拖动调整列宽" data-col-index="'+i+'"></span></th>';
  }).join("")+'</tr></thead>'+
  '<tbody>'+rows.map((row,i)=>{
   const fid=String(row.id),values=row.properties||{};
   const fidCls=["gw-attr-select-cell",freezeClass(0)].filter(Boolean).join(" ");
   return '<tr data-feature="'+esc(fid)+'" '+(isRemote(layer)?'data-remote="true" ':'')+
    (fid===currentFid?'aria-current="true" ':'')+
    (!state.selectedOnly&&selection.has(fid)?'class="selected"':'')+'>'+
    '<td tabindex="0" class="'+fidCls+'"'+freezeStyle(0)+' data-gw-tip-desc="FID '+esc(fid)+' · 第 '+formatted(start+i+1)+' 条">'+esc(fid)+'</td>'+
    fields.map((f,fi)=>{const colIdx=fi+1;const join=joinCols.get(f);const v=join?window.GWTableRelations.joinedCellValue(layer,row,f):values[f];const content=cellText(v),option=settings?.get(f),decimal=option?.decimals;
     const decimalValue=Number.isInteger(decimal)&&(typeof v==="number"||
      typeof v==="string"&&/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v))?Number(v):NaN;
     const painted=Number.isFinite(decimalValue)?decimalValue.toFixed(decimal):content;
     const cls=[join?"gw-attr-join-cell":"",(typeof v==="number"||Number.isFinite(decimalValue))?"gw-attr-number":"",freezeClass(colIdx)].filter(Boolean).join(" ");
     return '<td tabindex="0" data-field="'+esc(f)+'" '+(cls?'class="'+cls+'" ':'')+freezeStyle(colIdx)+
      (join||option?.readonly?'aria-readonly="true" ':'')+'data-gw-tip-desc="'+esc(content)+'">'+
      (v===null&&!join&&window.GWEditor?.sessionFor(layer)?'<span class="gw-editor-null">NULL</span>':esc(painted))+'</td>';}).join("")+'</tr>';
  }).join("")+(rows.length?"":'<tr class="gw-attr-empty"><td colspan="'+columns.length+'">'+
   (state.selectedOnly?"当前图层没有已选记录":filter?"没有符合筛选条件的记录":"没有记录")+'</td></tr>')+'</tbody></table>';
 return '<div class="gw-attribute-host" data-attr-view="'+esc(tableKey(state.doc,layer.id))+'">'+note+corrupt+'<div class="gw-attr-scroll" tabindex="0" aria-label="可横向滚动及拖动列宽的属性表，Alt加鼠标拖动平移"><div class="gw-attr-table-area">'+fullTable+'</div></div>'+paginator+'</div>';
}
function showPageWait(host,layer,loading){
 const cover=host.querySelector(".gw-attr-read-overlay");
 if(cover?.dataset.epoch===loading.epoch)return;
 endTableMarquee(false);
 const table=host.querySelector(".gw-attribute-host");
 if(table?.dataset.attrView===tableKey(state.doc,layer.id)){
  table.inert=true;
  table.setAttribute("aria-busy","true");
  cover?.remove();
 }else host.replaceChildren();
 const overlay=document.createElement("div");
 overlay.className="gw-attr-read-overlay";
 overlay.dataset.epoch=loading.epoch;
 overlay.setAttribute("role","status");
 overlay.innerHTML='<span class="gw-spinner" aria-hidden="true"></span><span class="gw-attr-state-label"></span>';
 host.append(overlay);
 overlay.lastElementChild.textContent="正在读取第 "+formatted(state.page+1)+" 页属性记录";
}
function patchJoinedCellsDOM(host=state.host?.isConnected?state.host:document.getElementById("bottom-panel-body"),layer=layerForTable()){
 if(!host||!layer)return;
 const joinCols=window.GWTableRelations?.joinColumns?.(layer)||[];
 if(!joinCols.length)return;
 const data=isRemote(layer)?state.cache.get(cacheKey(layer)):localPage(layer,document.getElementById("table-filter")?.value||"");
 if(!data?.rows?.length)return;
 const byFid=new Map(data.rows.map(r=>[String(r.id),r]));
 for(const tr of host.querySelectorAll(".gw-attribute-host:not([inert]) tr[data-feature]")){
  const row=byFid.get(tr.dataset.feature);if(!row)continue;
  for(const td of tr.querySelectorAll("td.gw-attr-join-cell")){
   const v=window.GWTableRelations.joinedCellValue(layer,row,td.dataset.field);
   const txt=cellText(v);
   td.textContent=txt;td.setAttribute("data-gw-tip-desc",txt);
   td.classList.toggle("gw-attr-number",typeof v==="number"&&Number.isFinite(v));
  }
 }
}
function applyPendingJump(host){
 if(!pendingJump||!host)return;
 const target=pendingJump,layer=layerForTable();
 if(!layer||documentKey()!==target.doc||String(layer.id)!==String(target.layerId)){pendingJump=null;return;}
 if(Number.isInteger(target.page)&&state.page!==target.page)return;
 const tbody=host.querySelector(".gw-attribute-host:not([inert]) .gw-attr-table tbody");
 if(!tbody)return;
 let tr=null;
 if(target.fid!=null)tr=[...tbody.querySelectorAll("tr[data-feature]")].find(el=>el.dataset.feature===String(target.fid))||null;
 if(!tr&&Number.isInteger(target.indexInPage))tr=tbody.querySelectorAll("tr[data-feature]")[target.indexInPage]||null;
 tbody.querySelectorAll(".gw-attr-match-active").forEach(el=>el.classList.remove("gw-attr-match-active"));
 tbody.querySelectorAll(".gw-attr-goto-pulse").forEach(el=>el.classList.remove("gw-attr-goto-pulse"));
 if(!tr)return;
 setCurrentRow(tbody,tr);
 let focusEl=tr;
 if(target.field){
  const cell=[...tr.querySelectorAll("td[data-field]")].find(el=>el.dataset.field===target.field);
  if(cell){cell.classList.add("gw-attr-match-active");focusEl=cell;}
 }
 if(target.pulse){tr.classList.add("gw-attr-goto-pulse");setTimeout(()=>tr.classList.remove("gw-attr-goto-pulse"),1800);}
 focusEl.scrollIntoView({block:"center",inline:"center"});
 pendingJump=null;
}
function getTotalCount(){
 const layer=layerForTable();if(!layer)return null;
 if(state.selectedOnly)return selectionFor(layer).size;
 if(!isRemote(layer)){
  const f=document.getElementById("table-filter");
  const q=(f&&!f.hidden?f.value.trim():"");
  if(!q&&Array.isArray(layer.features))return layer.features.length;
  return Array.isArray(state.localRows)?state.localRows.length:(layer.features?.length??null);
 }
 const cached=state.cache.get(cacheKey(layer));
 if(Number.isFinite(cached?.count))return cached.count;
 return Number.isFinite(layer.sourceCount)?layer.sourceCount:null;
}
function goToRow(rowNumber){
 const layer=layerForTable();
 if(!layer)throw Error("请先打开属性表");
 if(!Number.isInteger(rowNumber)||rowNumber<1)throw Error("请输入有效行号");
 const total=getTotalCount();
 if(Number.isFinite(total)&&rowNumber>total)throw Error("行号超出范围（1 - "+total+"）");
 const page=Math.floor((rowNumber-1)/state.size),indexInPage=(rowNumber-1)%state.size;
 pendingJump={doc:documentKey(),layerId:layer.id,page,indexInPage,fid:null,field:null,pulse:true};
 const host=state.host?.isConnected?state.host:document.getElementById("bottom-panel-body");
 if(page===state.page&&host?.querySelector(".gw-attr-table"))applyPendingJump(host);
 else setPage(page);
 return true;
}
function focusMatch({fid=null,rowIndex=null,field=null,selectedOnly=null}={}){
 const layer=layerForTable();
 if(!layer)return false;
 if(selectedOnly!==null&&state.selectedOnly!==Boolean(selectedOnly)){
  state.selectedOnly=Boolean(selectedOnly);state.matchIndex=0;state.page=0;
  cancelRemote();state.error="";state.renderKey="";state.version++;
 }
 const page=Number.isInteger(rowIndex)?Math.floor(rowIndex/state.size):state.page;
 const indexInPage=Number.isInteger(rowIndex)?rowIndex%state.size:null;
 pendingJump={doc:documentKey(),layerId:layer.id,page,indexInPage,fid:fid!=null?String(fid):null,field:field||null,pulse:true};
 const host=state.host?.isConnected?state.host:document.getElementById("bottom-panel-body");
 if(page===state.page&&state.renderKey&&host?.querySelector(".gw-attr-table"))applyPendingJump(host);
 else{
  state.scrollRestore={left:host?.querySelector(".gw-attr-scroll")?.scrollLeft??0,top:0};
  cancelRemote();state.error="";state.page=page;state.version++;state.renderKey="";render();
 }
 return true;
}
function render(hostId="bottom-panel-body"){
 const host=document.getElementById(hostId);if(!host)return;
 const newHost=Boolean(state.host&&state.host!==host);
 const layer=layerForTable();
 reset(layer);
 if(newHost&&state.layer){const saved=state.views.get(tableKey(state.doc,state.layer)),input=document.getElementById("table-filter");
  if(saved&&input&&!input.value)input.value=saved.filter||"";
  if(saved)state.scrollRestore={left:saved.left||0,top:saved.top||0};}
 if(!layer){host.innerHTML='<div class="table-empty">请先从图层目录中选择一个图层</div>';updateLabels(null,null,"");return;}
 const visibleFilter=document.getElementById("table-filter");
 const filter=visibleFilter&&!visibleFilter.hidden?visibleFilter.value.trim():"";
 if(!isRemote(layer)&&state.localFilter!==filter){state.page=0;state.renderKey="";}
 const data=pageData(layer,filter,host);
 if(Array.isArray(data?.fields))state.fields=data.fields;
 if(data?.fieldAliases)state.aliases=data.fieldAliases;
 updateLabels(layer,data,filter);
 if(!data){
  const scroll=host.querySelector(".gw-attr-scroll");
  if(scroll&&!state.scrollRestore)state.scrollRestore={left:scroll.scrollLeft,top:scroll.scrollTop};
  if(state.loading?.key===cacheKey(layer))showPageWait(host,layer,state.loading);
  else host.innerHTML='<div class="gw-attr-loading gw-attr-warning" role="alert">'+esc(state.error||"属性表尚未就绪")+' <button class="gw-btn" type="button" data-attr-read-retry>重试</button></div>';
  paintMatches();
  return;
 }
 const renderKey=[hostId,state.doc,layer.id,state.page,state.size,filter,data.rows.length,
  isRemote(layer)?"remote":layer.features.length,state.version].join("|");
 if(state.host===host&&state.renderKey===renderKey&&host.querySelector(".gw-attr-table")){
  updateSelectionDOM();
  applyPendingJump(host);
  return;
 }
 const old=host.querySelector(".gw-attr-scroll");
 const x=state.scrollRestore?.left??old?.scrollLeft??0,y=state.scrollRestore?.top??old?.scrollTop??0;
 endTableMarquee(false);host.innerHTML=markup(layer,data,filter);
 window.GWUI?.bind(host);
 host.querySelector(".gw-attr-scroll")?.scrollTo(x,y);
 state.scrollRestore=null;
 state.renderKey=renderKey;state.host=host;
 updateSelectionDOM();
 paintMatches();
 applyPendingJump(host);
 if(data.rows.length&&window.GWTableRelations?.joinsForLayer?.(layer)?.length){
  void window.GWTableRelations.ensureJoinValuesForRows(layer,data.rows,()=>patchJoinedCellsDOM(host,layer));
 }
}
function setPage(next,hostId){
 const layer=layerForTable();if(!layer)return;
 const known=state.selectedOnly?selectionFor(layer).size:isRemote(layer)?state.cache.get(cacheKey(layer))?.count:state.localRows.length;
 if(next==="retry"){cancelRemote();state.error="";state.renderKey="";render(hostId);return;}
 let p=state.page;
 if(next==="first")p=0;
 else if(next==="prev")p=Math.max(0,p-1);
 else if(next==="next")p++;
 else if(next==="last"&&Number.isFinite(known))p=Math.max(0,Math.ceil(known/state.size)-1);
 else if(Number.isInteger(next)&&Number.isFinite(known))p=Math.max(0,Math.min(next,Math.ceil(known/state.size)-1));
 else if(Number.isInteger(next)&&next>=0)p=next;
 if(p===state.page)return;
 state.scrollRestore={left:state.host?.querySelector(".gw-attr-scroll")?.scrollLeft??state.scrollRestore?.left??0,top:0};
 cancelRemote();state.error="";state.page=p;state.matchIndex=0;state.anchorByTable.delete(tableKey(state.doc,layer.id));state.version++;state.renderKey="";render();
}
function applyPageNumber(input){
 const page=input.valueAsNumber;
 if(Number.isInteger(page)&&input.checkValidity())setPage(page-1);
 input.value=String(state.page+1);
}
function currentRecord(id){
 const layer=layerForTable();if(!layer)return null;
 const page=isRemote(layer)?state.cache.get(cacheKey(layer)):localPage(layer,document.getElementById("table-filter")?.value||"");
 return page?.rows.find(f=>String(f.id)===String(id))||null;
}
const pending=label=>({label,disabled:true,note:"待接入"});
function columnMenu(field){
 const tools=window.GWColumnTools;
 const sorting=key=>[
  {label:"升序排列",run:()=>setSortSpecs([{field:key,ascending:true,caseSensitive:false}])},
  {label:"降序排列",run:()=>setSortSpecs([{field:key,ascending:false,caseSensitive:false}])},
  {label:"自定义排序",disabled:!tools,note:tools?"":"工具未加载",run:()=>tools.openCustomSort(key)}
 ];
 if(!field)return [...sorting("__fid__"),{separator:true},{label:"复制字段名",run:()=>copyValue("FID")}];
 const layer=layerForTable(),join=joinColumnInfo(layer,field);
 const frozen=presentation(layer).frozen?.has(field);
 if(join){
  return [
   {label:"复制字段名",run:()=>copyValue(join.name)},
   {label:"隐藏连接列",run:()=>updateFieldDisplay(field,false)},
   {label:frozen?"取消冻结字段":"冻结字段",run:()=>toggleFreezeField(field)},
   {label:"显示所有字段",run:()=>updateFieldDisplay(null)},
   {separator:true},
   {label:"移除连接…",run:()=>window.GWTableRelations?.openRemoveJoinDialog?.()}
  ];
 }
 const sysField=isSystemField(layer,field);
 const session=window.GWEditor?.sessionFor(layer);
 const editing=Boolean(session&&session.info?.canUpdate!==false&&["clean","dirty"].includes(session.state)&&!window.GWEditor?.metrics?.busy);
 const schemaField=session?.info?.schema?.find(item=>item.name===field);
 const writableField=Boolean(editing&&schemaField&&!schemaField.readonly&&!isFieldReadOnly(layer,field)&&!sysField);
 const anyWritable=Boolean(editing&&session?.info?.schema?.some(item=>!item.readonly&&!isFieldReadOnly(layer,item.name)&&!isSystemField(layer,item.name)));
 const canDelete=window.GWEditor?.canDeleteField?.(layer,field)===true;
 const canCalculateGeometry=writableField&&session.info?.spatial&&tools?.canCalculateGeometry(schemaField);
 return [
  ...sorting(field),
  {separator:true},
  {label:"隐藏字段",disabled:sysField,note:sysField?"系统字段不可隐藏":"",run:()=>updateFieldDisplay(field,false)},
  {label:frozen?"取消冻结字段":"冻结字段",run:()=>toggleFreezeField(field)},
  {label:"显示所有字段",run:()=>updateFieldDisplay(null)},
  {separator:true},
  {label:"计算字段",disabled:!tools||sysField||!anyWritable,note:!editing?"需开启编辑":sysField?"系统字段不可计算":!anyWritable?"无可编辑字段":!tools?"工具未加载":"",
   run:()=>tools.openFieldCalculator(writableField?field:null,layer)},
  {label:"计算几何",disabled:!canCalculateGeometry,note:!editing?"需开启编辑":!session.info?.spatial?"非空间表不可用":!writableField?"该字段不可写":!tools?"工具未加载":!canCalculateGeometry?"请选择数值或文本字段":"",
   run:()=>tools.openCalculateGeometry(field,layer)},
  {separator:true},
  {label:"浏览统计数据",disabled:!tools,note:tools?"":"工具未加载",run:()=>tools.openBrowseStats(field)},
  {label:"可视化统计数据",disabled:!tools,note:tools?"":"工具未加载",run:()=>tools.openVisualizeStats(field)},
  {label:"汇总",disabled:!tools,note:tools?"":"工具未加载",run:()=>tools.openSummarize(field)},
  {separator:true},
  {label:"删除字段",disabled:!tools||!canDelete,
   note:!session?"需开启编辑":!canDelete?"当前来源或字段不允许删除":!tools?"工具未加载":"",
   run:()=>tools.deleteField(field,layer)}
 ];
}
function rowMenu(row){
 const layer=layerForTable(),fid=row.dataset.feature,record=currentRecord(fid);
 const session=window.GWEditor?.sessionFor(layer);
 const feature=(layer.nativeMvt||session)?{id:fid}:
  record?.geometry?record:layer.features?.find(item=>String(item.id)===fid&&item.geometry);
 const canLocate=layer.kind!=="table"&&Boolean(session&&record||
  (layer.nativeMvt?layer.nativeRegistration?.id&&/^\d+$/.test(fid)&&Number.isSafeInteger(Number(fid)):feature?.geometry));
 const selected=selectionFor(layer).has(fid);
 const canDelete=Boolean(record&&session?.info?.canDelete&&["clean","dirty"].includes(session.state)&&!window.GWEditor?.metrics.busy);
 return [
  {label:"闪烁",disabled:!canLocate,note:canLocate?"":"无可定位几何",
   run:()=>window.GWSystem.flashFeatures([{layer,feature}],{useEditGeometry:true})},
  {label:"缩放至",disabled:!canLocate,note:canLocate?"":"无可定位几何",
   run:()=>window.GWSystem.zoomSelected(layer.id,[{layer,feature}],{useEditGeometry:true})},
  {label:"平移至",disabled:!canLocate,note:canLocate?"":"无可定位几何",
   run:()=>window.GWSystem.zoomSelected(layer.id,[{layer,feature}],{panOnly:true,useEditGeometry:true,
    tableStillActive:()=>layerForTable()===layer})},{separator:true},
  {label:selected?"取消选择":"选择",run:()=>toggleTableRow(row,{ctrlKey:true})}, {separator:true},
  {label:"复制行",disabled:!record,run:()=>copyValue([fid,...state.fields.filter(field=>!presentation(layer).hidden.has(field))
   .map(field=>tsv(cellText(record.properties?.[field])))].join("\t"))},
  {label:"删除行",disabled:!canDelete,note:canDelete?"":session?"当前会话不允许删除":"需开启编辑",
   run:()=>window.GWEditor.deleteRows(layer,[fid])}
 ];
}
function openTableContext(target,x,y){
 if(!target||target.closest("input,textarea,select,[contenteditable],.gw-editor-date-control"))return false;
 const table=target.closest(".gw-attr-table"),cell=target.closest("th,td");
 if(!table||!cell||!layerForTable())return false;
 const field=cell.dataset.field,row=cell.closest("tr[data-feature]");
 const entries=cell.tagName==="TH"?columnMenu(field):row&&field?[
  {label:"复制",run:()=>copyValue(cellText(fieldValue(layerForTable(),currentRecord(row.dataset.feature),field)))},
  pending("粘贴"),{separator:true},{label:"列",children:columnMenu(field)},{label:"行",children:rowMenu(row)}
 ]:row?rowMenu(row):null;
 if(!entries)return false;
 window.GeoWorkspaceContext?.close?.();
 window.GWUI.menuOpen(x,y,entries,target.closest("button")||cell);
 return true;
}
document.addEventListener("contextmenu",e=>{
 if(openTableContext(e.target,e.clientX,e.clientY)){e.preventDefault();e.stopPropagation();}
});
document.addEventListener("keydown",e=>{
 if(e.key!=="ContextMenu"&&!(e.shiftKey&&e.key==="F10"))return;
 const rect=e.target.closest?.(".gw-attr-table :is(th,td)")?.getBoundingClientRect();
 if(rect&&openTableContext(e.target,rect.left,rect.bottom)){e.preventDefault();e.stopImmediatePropagation();}
},true);
// B4.2: One table-owned marquee selection. Synchronize FIDs to map highlighting without moving the viewport.
let tableMarquee=null,ignoreMarqueeClick=false;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
function endTableMarquee(commit=true){
 const d=tableMarquee;tableMarquee=null;
 if(!d)return;
 if(d.frame)cancelAnimationFrame(d.frame);
 d.box?.remove();
 if(!commit&&d.active){
  if(d.focusOnly){
   if(d.body.isConnected)setCurrentRow(d.body,d.originalRow,d.prefs);
  }else{
   d.selection.clear();for(const id of d.original)d.selection.add(id);scheduleMapSync();
   updateSelectionDOM();
  }
 }
}
function marqueeFrame(){
 const d=tableMarquee;if(!d||!d.active)return;
 d.frame=0;
 if(!d.scroll.isConnected||!d.table.isConnected){endTableMarquee(false);return;}
 const rect=d.scroll.getBoundingClientRect();
 const top=rect.top+Math.min(34,Math.max(0,rect.height-4));
 const y=clamp(d.y,top+1,Math.max(top+1,rect.bottom-2));
 const x0=clamp(d.startX,rect.left+2,rect.right-2);
 const x1=clamp(d.x,rect.left+2,rect.right-2);
 const y0=clamp(d.startY,top+1,Math.max(top+1,rect.bottom-2));
 d.box.style.left=Math.min(x0,x1)+"px";
 d.box.style.top=Math.min(y0,y)+"px";
 d.box.style.width=Math.max(2,Math.abs(x1-x0))+"px";
 d.box.style.height=Math.max(2,Math.abs(y-y0))+"px";
 const edge=26,oldTop=d.scroll.scrollTop;
 if(d.y<top+edge)d.scroll.scrollTop-=Math.min(18,Math.max(3,(top+edge-d.y)*.6));
 else if(d.y>rect.bottom-edge)d.scroll.scrollTop+=Math.min(18,Math.max(3,(d.y-rect.bottom+edge)*.6));
 const first=d.rows[0].getBoundingClientRect();
 const lineHeight=Math.max(1,first.height);
 const last=clamp(Math.floor((y-first.top)/lineHeight),0,d.rows.length-1);
 if(d.last!==last){
  d.last=last;
  if(d.focusOnly)setCurrentRow(d.body,d.rows[last],d.prefs);
  else{
   d.selection.clear();
   if(d.additive)for(const id of d.original)d.selection.add(id);
   for(let i=Math.min(d.anchor,last);i<=Math.max(d.anchor,last);i++)d.selection.add(d.rows[i].dataset.feature);scheduleMapSync();
   updateSelectionDOM();
  }
 }
 if(d.scroll.scrollTop!==oldTop)d.frame=requestAnimationFrame(marqueeFrame);
}
function scheduleMarquee(){
 if(tableMarquee&&!tableMarquee.frame)tableMarquee.frame=requestAnimationFrame(marqueeFrame);
}
document.addEventListener("pointerdown",e=>{
 if(e.button!==0||e.altKey||e.target.closest("input,textarea,select,button,[contenteditable],.gw-col-resize"))return;
 const row=e.target.closest(".gw-attr-table tbody tr[data-feature]");
 if(!row||!row.closest(".gw-attribute-host"))return;
 endTableMarquee(false);
 const body=row.parentElement,rows=[...body.querySelectorAll("tr[data-feature]")];
 const layer=layerForTable();if(!layer||!rows.length)return;
 const selection=selectionFor(layer);
 row.closest(".gw-attr-scroll")?.focus({preventScroll:true});
 tableMarquee={pointer:e.pointerId,scroll:row.closest(".gw-attr-scroll"),table:row.closest("table"),rows,
  anchor:rows.indexOf(row),startX:e.clientX,startY:e.clientY,x:e.clientX,y:e.clientY,
  additive:!!(e.ctrlKey||e.metaKey||e.shiftKey),selection,
  focusOnly:state.selectedOnly,body,prefs:state.selectedOnly?presentation(layer):null,
  originalRow:body.querySelector('tr[aria-current="true"]'),
  original:state.selectedOnly?null:new Set(selection),
  active:false,last:-1,box:null,frame:0};
},true);
document.addEventListener("pointermove",e=>{
 const d=tableMarquee;if(!d||d.pointer!==e.pointerId)return;
 if(!(e.buttons&1)){endTableMarquee(true);return;}
 d.x=e.clientX;d.y=e.clientY;
 if(!d.active&&Math.hypot(d.x-d.startX,d.y-d.startY)>5){
  d.active=true;
  d.box=document.createElement("div");d.box.className="gw-attr-marquee";
  d.box.setAttribute("aria-hidden","true");document.body.append(d.box);
  try{d.scroll.setPointerCapture(e.pointerId);}catch(_){}
 }
 if(d.active){e.preventDefault();scheduleMarquee();}
},true);
document.addEventListener("pointerup",e=>{
 const d=tableMarquee;if(!d||d.pointer!==e.pointerId)return;
 const moved=d.active;
 if(moved){d.x=e.clientX;d.y=e.clientY;if(d.frame)cancelAnimationFrame(d.frame);d.frame=0;marqueeFrame();}
 endTableMarquee(true);
 if(moved){ignoreMarqueeClick=true;setTimeout(()=>{ignoreMarqueeClick=false;},80);}
},true);
document.addEventListener("pointercancel",e=>{
 if(tableMarquee?.pointer===e.pointerId)endTableMarquee(false);
},true);
window.addEventListener("blur",()=>endTableMarquee(false));
document.addEventListener("selectstart",e=>{
 if(e.target instanceof Element&&e.target.closest(".gw-attr-table")&&!e.target.closest("input,textarea,select,[contenteditable]"))e.preventDefault();
},true);
document.addEventListener("keydown",e=>{
 if(e.key==="Escape"&&tableMarquee){
  e.preventDefault();endTableMarquee(false);ignoreMarqueeClick=true;
  setTimeout(()=>{ignoreMarqueeClick=false;},80);return;
 }
 if(!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=="a"||e.altKey)return;
 if(!(e.target instanceof Element)||!e.target.closest(".gw-attr-scroll")||
    e.target.closest("input,textarea,select,[contenteditable]"))return;
 e.preventDefault();selectCurrentPage(e.target.closest(".gw-attr-scroll"));
},true);
document.addEventListener("click",e=>{
 const fieldMenu=e.target.closest("[data-field-menu]");
 if(fieldMenu){const rect=fieldMenu.getBoundingClientRect();openTableContext(fieldMenu,rect.left,rect.bottom);return;}
 const selectionAction=e.target.closest("[data-attr-selection-action]");
 if(selectionAction&&!selectionAction.disabled&&selectionAction.closest(".gw-attribute-host,.b3-workbar")){
  switch(selectionAction.dataset.attrSelectionAction){
   case "refresh":refreshLayer();break;
   case "attribute":void window.GWEditor.selectTableByAttribute(layerForTable()).catch(error=>G()?.toast?.(error.message,true));break;
   case "field-capability":void window.GWEditor.fieldsInfo(layerForTable());break;
   case "field-management":window.GWEditor.manageFields(layerForTable());break;
   case "select-by-location":window.GWEditor.selectTableByLocation(layerForTable());break;
   case "copy":void copyRows(layerForTable(),selectedIDs()).catch(error=>{
    window.GWDiagnostics?.emit("web.gis","WARNING","ATTRIBUTE_COPY_FAILED",error.message);
    G()?.toast?.(error.message,true);
   });break;
  }
  return;
 }
 const retry=e.target.closest("[data-attr-read-retry]");
 if(retry){setPage("retry",retry.closest(".gw-attr-loading").parentElement.id);return;}
 const button=e.target.closest("[data-page]");
 if(button&&button.closest(".gw-attribute-host")){e.preventDefault();setPage(button.dataset.page);return;}
 const row=e.target.closest(".gw-attr-table tbody tr[data-feature]");
 if(!row||e.target.closest("input,textarea,select,button,.gw-editor-cell,.gw-editor-date-control"))return;
 // Row clicks keep map navigation independent from table focus and selection.
 e.preventDefault();e.stopImmediatePropagation();
 if(ignoreMarqueeClick){ignoreMarqueeClick=false;return;}toggleTableRow(row,e);
},true);
document.addEventListener("change",e=>{
 const pageNumber=e.target.closest("[data-page-number]");
 if(pageNumber){applyPageNumber(pageNumber);return;}
 const select=e.target.closest("[data-page-size]");
 if(!select)return;
 const size=Number(select.value);if(![50,100,200,500].includes(size))return;
 state.scrollRestore={left:state.host?.querySelector(".gw-attr-scroll")?.scrollLeft??0,top:0};
 cancelRemote();state.error="";state.size=size;state.page=0;state.version++;state.renderKey="";render();
});
document.addEventListener("keydown",e=>{
 const input=e.target.closest?.("[data-page-number]");
 if(e.key==="Enter"&&input){e.preventDefault();applyPageNumber(input);}
});
let resizing=null,panning=null,tablePointerFrame=0,tablePointerX=0,tablePointerY=0;
function applyTablePointer(){
 tablePointerFrame=0;
 if(resizing){
  const {col,table,cols,frozenCols,layer,name,x,base}=resizing;
  if(!table.isConnected)return;
  const width=Math.max(80,Math.min(550,base+tablePointerX-x));
  cols[col].style.width=width+"px";
  let left=0;
  cols.forEach((column,i)=>{
   if(i<frozenCols)table.style.setProperty("--gw-attr-left-"+i,left+"px");
   left+=parseFloat(column.style.width);
  });
  table.style.width=table.style.minWidth=left+"px";
  state.colWidths.set(widthsKey(layer,name),Math.round(width));
 }else if(panning?.scroll.isConnected){
  panning.scroll.scrollLeft=panning.left+panning.x-tablePointerX;
  panning.scroll.scrollTop=panning.top+panning.y-tablePointerY;
 }
}
document.addEventListener("pointerdown",e=>{
 if(resizing||panning)return;
 const grip=e.target.closest(".gw-col-resize");
 if(grip&&e.button===0){
  e.preventDefault();e.stopImmediatePropagation();
  const host=grip.closest(".gw-attribute-host"),table=host.querySelector(".gw-attr-table");
  const col=Number(grip.dataset.colIndex),layer=layerForTable();if(!layer)return;
  const name=col===0?"#":table.tHead.rows[0].cells[col].dataset.field;
  const cols=[...table.querySelectorAll("col")],frozenCols=table.tHead.querySelectorAll("[data-freeze-col]").length;
  resizing={pointer:e.pointerId,layer,col,name,x:e.clientX,base:parseFloat(cols[col].style.width),table,cols,frozenCols};
  grip.setPointerCapture(e.pointerId);return;
 }
 const scroll=e.target.closest(".gw-attr-scroll");
 if(scroll&&(e.button===1||(e.button===0&&e.altKey))){
  e.preventDefault();e.stopImmediatePropagation();
  panning={pointer:e.pointerId,scroll,x:e.clientX,y:e.clientY,left:scroll.scrollLeft,top:scroll.scrollTop};
  scroll.setPointerCapture(e.pointerId);scroll.classList.add("gw-grabbing");
 }
},true);
document.addEventListener("pointermove",e=>{
 if((resizing||panning)?.pointer!==e.pointerId)return;
 tablePointerX=e.clientX;tablePointerY=e.clientY;
 if(!tablePointerFrame)tablePointerFrame=requestAnimationFrame(applyTablePointer);
},true);
function release(e){
 if((resizing||panning)?.pointer!==e.pointerId)return;
 if(tablePointerFrame){
  cancelAnimationFrame(tablePointerFrame);
  applyTablePointer();
 }
 if(resizing?.pointer===e.pointerId)resizing=null;
 if(panning?.pointer===e.pointerId){panning.scroll.classList.remove("gw-grabbing");panning=null;}
}
document.addEventListener("pointerup",release,true);document.addEventListener("pointercancel",release,true);
function invalidateSource(path,name){
 const pairs=(window.GWDocuments?.sourceViews?.(path,name)||[]).map(v=>v.documentId+"|"+v.layer.id+"|");
 for(const key of [...state.cache.keys()])if(pairs.some(p=>key.startsWith(p)))state.cache.delete(key);
 const l=layerForTable(),identity=window.GWDocuments?.sourceIdentity||((x)=>String(x||"").toLowerCase());if(l&&identity(l.sourcePath)===identity(path)&&l.sourceLayer===name){cancelRemote();state.error="";state.version++;state.renderKey="";render();}
}
function remapSelection(documentId,layerId,mapping){const key=tableKey(documentId,layerId),ids=state.selectedByTable.get(key);if(ids)state.selectedByTable.set(key,new Set([...ids].map(id=>mapping[id]||id)));if(documentId===documentKey())scheduleMapSync();}
function resetPage(){state.page=0;refreshLayer();}
window.GWUI?.configure?.("attribute.zoom-selection",{label:"缩放至选择",canExecute:canZoomSelection,execute:zoomCurrentSelection});
window.GWUI?.configure?.("attribute.invert-selection",{label:"切换选择",canExecute:canInvertSelection,execute:invertSelection});
window.GWUI?.configure?.("attribute.clear-selection",{label:"清除选择",canExecute:()=>!!layerForTable()&&selectionFor().size>0,execute:clearCurrentSelection});
window.GWAttributeTable={currentRecord,invalidateSource,remapSelection,resetPage,render,setPage,cancel(){cancelRemote();cancelSelectionRun();},openLayer,closeLayer,listOpen,available,activeLayer:layerForTable,
 setRecordScope,findOnPage,paintMatches,setAliases,updateFieldDisplay,refreshPresentation,resetFieldOrder,isFieldReadOnly,canZoomSelection,canInvertSelection,canSelectLayer,selectLayerRecords,clearLayerSelection,selectedCountFor:layer=>selectionFor(layer).size,copySelected:(layer=layerForTable())=>copyRows(layer,selectedIDs(layer)),fieldLabel,fieldValue,goToRow,focusMatch,setLayerSelection,getTotalCount,refreshJoinedCells:()=>patchJoinedCellsDOM(),
 setSortSpecs,getSortSpecs:()=>[...(presentation().sortSpecs||[])],toggleFreezeField,isFrozenField:f=>Boolean(presentation().frozen?.has(f)),frozenFields:()=>[...(presentation().frozen||[])],isSystemField:(f,l=layerForTable())=>isSystemField(l,f),isRemoteLayer:l=>isRemote(l||layerForTable()),onFieldDeleted,
 get selectedOnly(){return state.selectedOnly;},get query(){return presentation().query;},
 get selectedCount(){return selectionFor().size;},
 get fieldDisplay(){const p=presentation(),l=layerForTable(),joins=window.GWTableRelations?.joinColumns?.(l)?.map(c=>c.key)||[];return {fields:state.fields,allFields:[...state.fields,...joins],hidden:p.hidden,alias:p.alias};},
 saveCurrentView:saveView,refresh:refreshLayer,getSelected:selectedIDs,refreshSelection:updateSelectionDOM,adoptMapSelection,
 getPageInfo:()=>{const l=layerForTable(),data=l?(isRemote(l)?state.cache.get(cacheKey(l)):localPage(l,document.getElementById("table-filter")?.value||"")):null;const filterEl=document.getElementById("table-filter");const filterText=filterEl&&!filterEl.hidden?filterEl.value.trim():"";return {page:state.page,pageSize:state.size,totalCount:getTotalCount(),selectedOnly:state.selectedOnly,filter:filterText,rows:data?.rows||[],fields:[...state.fields],displayedFields:l?displayedFields(l):[]};},
 get metrics(){return {
 page:state.page,size:state.size,cache:state.cache.size,layer:state.layer,
 loading:!!state.loading,attempt:state.loading?.attempt||0,error:state.error};}};
})();
