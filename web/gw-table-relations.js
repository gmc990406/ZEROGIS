/* Attribute Table Joins & Relates Manager for GeoWorkspace Studio.
   Document-scoped, read-only join projection, and cross-page relate selection. */
(()=>{
"use strict";
if(window.GWTableRelations)return;

const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid=()=>globalThis.crypto?.randomUUID?.()?.replaceAll("-","")||("r"+Date.now().toString(36)+Math.random().toString(36).slice(2,8));
const docId=()=>window.GWDocuments?.activeId||"map";
const availLayers=()=>window.GWAttributeTable?.available?.()||[];
const toast=(msg,err=false)=>window.GeoWorkspace?.toast?.(msg,err);

const storeByDoc=new Map();
const joinCache=new Map();
const schemaCache=new Map();
const inflightLookups=new Map();

function docBucket(d=docId()){
 if(!storeByDoc.has(d))storeByDoc.set(d,{joins:[],relates:[]});
 return storeByDoc.get(d);
}

function normalizeKey(v){
 if(v===null||v===undefined)return null;
 if(typeof v==="boolean")return v?"true":"false";
 if(typeof v==="number"){
  if(!Number.isFinite(v))return null;
  return Number.isInteger(v)?String(v):String(v);
 }
 const s=String(v).trim();
 return s||null;
}

function layerSourcePayload(layer){
 const sess=window.GWEditor?.sessionFor?.(layer);
 if(sess){
  return {sessionId:sess.id,revision:sess.revision,path:layer.sourcePath||"",layer:layer.sourceLayer||""};
 }
 if(layer?.sourcePath){
  return {path:layer.sourcePath,layer:layer.sourceLayer||""};
 }
 return {layer:layer?.name||"",features:(layer?.features||[]).map(f=>({id:String(f.id),properties:f.properties||{}}))};
}

function joinVersion(layer){
 const sess=window.GWEditor?.sessionFor?.(layer);
 if(sess)return "edit:"+sess.id+":"+sess.revision;
 if(layer?.sourcePath)return "remote:"+layer.sourcePath+":"+String(layer.sourceLayer||"");
 return "local:"+String(layer?.features?.length||0);
}

async function getLayerFields(layer){
 if(!layer)return [];
 const sess=window.GWEditor?.sessionFor?.(layer);
 if(sess?.info?.schema?.length){
  return sess.info.schema.map(f=>({name:f.name,alias:layer.fieldPresentation?.fields?.find?.(x=>x.name===f.name)?.alias||f.alias||"",type:f.type||"String",readonly:!!f.readonly}));
 }
 const presMap=new Map((layer.fieldPresentation?.fields||[]).map(x=>[x.name,x]));
 if(layer.sourcePath){
  const key=layer.sourcePath+"|"+String(layer.sourceLayer||"");
  if(!schemaCache.has(key)){
   const info=await window.GWSystem.api("/api/catalog/describe",{method:"POST",data:{path:layer.sourcePath,layer:layer.sourceLayer||null}});
   const lyr=(info.layers||[])[0];
   schemaCache.set(key,(lyr?.fields||[]).map(f=>({name:f.name,alias:f.alias||"",type:f.type||"String",readonly:false})));
  }
  return schemaCache.get(key).map(f=>({...f,alias:presMap.get(f.name)?.alias||layer.fieldAliases?.[f.name]||f.alias||"",readonly:Boolean(presMap.get(f.name)?.readonly)}));
 }
 const keys=Object.keys(layer.features?.[0]?.properties||{});
 return keys.map(name=>({name,alias:presMap.get(name)?.alias||layer.fieldAliases?.[name]||"",type:"String",readonly:Boolean(presMap.get(name)?.readonly)}));
}

function joinsForLayer(layer,d=docId()){
 if(!layer)return [];
 const layerIds=new Set(availLayers().map(l=>String(l.id)));
 const bucket=docBucket(d);
 bucket.joins=bucket.joins.filter(j=>layerIds.has(String(j.targetLayerId))&&layerIds.has(String(j.joinLayerId)));
 return bucket.joins.filter(j=>String(j.targetLayerId)===String(layer.id));
}

function relatesForLayer(layer,d=docId()){
 if(!layer)return [];
 const byId=new Map(availLayers().map(l=>[String(l.id),l]));
 const bucket=docBucket(d);
 bucket.relates=bucket.relates.filter(r=>byId.has(String(r.parentLayerId))&&byId.has(String(r.childLayerId)));
 const id=String(layer.id),out=[];
 for(const rel of bucket.relates){
  if(String(rel.parentLayerId)===id){
   out.push({rel,currentIsParent:true,currentField:rel.parentField,otherLayer:byId.get(String(rel.childLayerId)),otherField:rel.childField});
  }else if(String(rel.childLayerId)===id){
   out.push({rel,currentIsParent:false,currentField:rel.childField,otherLayer:byId.get(String(rel.parentLayerId)),otherField:rel.parentField});
  }
 }
 return out;
}

function joinColumns(layer,d=docId()){
 if(!layer)return [];
 const byId=new Map(availLayers().map(l=>[String(l.id),l]));
 const out=[];
 for(const j of joinsForLayer(layer,d)){
  const jl=byId.get(String(j.joinLayerId));
  for(const rf of j.joinedFields){
   const key="__gw_join__:"+j.id+":"+rf;
   const alias=j.fieldAliases?.[rf]?((j.prefix||"")+j.fieldAliases[rf]):"";
   out.push({
    key,
    name:(j.prefix||"")+rf,
    rawField:rf,
    alias,
    joinId:j.id,
    targetField:j.targetField,
    joinLayerId:j.joinLayerId,
    joinLayerName:jl?.name||j.joinLayerName||"连接表",
    joinField:j.joinField
   });
  }
 }
 return out;
}

function joinColumnByKey(layer,key,d=docId()){
 if(!layer||!String(key||"").startsWith("__gw_join__:"))return null;
 return joinColumns(layer,d).find(c=>c.key===key)||null;
}

function joinColumnLabel(layer,key,useAlias=false,d=docId()){
 const col=joinColumnByKey(layer,key,d);
 if(!col)return key;
 return useAlias&&col.alias?col.alias:col.name;
}

function localJoinLookupMap(join,joinLayer){
 const ck="local|"+join.id+"|"+joinVersion(joinLayer);
 if(joinCache.has(ck))return joinCache.get(ck);
 const map=new Map();
 if(Array.isArray(joinLayer?.features)&&!joinLayer.sourcePath){
  for(const f of joinLayer.features){
   const k=normalizeKey(f?.properties?.[join.joinField]);
   if(k!==null&&!map.has(k)){
    const vals={};
    for(const jf of join.joinedFields)vals[jf]=f?.properties?.[jf]??null;
    map.set(k,vals);
   }
  }
 }
 joinCache.set(ck,map);
 return map;
}

function joinedCellValue(layer,row,key,d=docId()){
 const col=joinColumnByKey(layer,key,d);
 if(!col||!row)return null;
 const j=joinsForLayer(layer,d).find(x=>x.id===col.joinId);
 const jl=availLayers().find(l=>String(l.id)===String(col.joinLayerId));
 if(!j||!jl)return null;
 const k=normalizeKey(row.properties?.[j.targetField]);
 if(k===null)return null;
 if(!jl.sourcePath&&!window.GWEditor?.sessionFor?.(jl)){
  return localJoinLookupMap(j,jl).get(k)?.[col.rawField]??null;
 }
 const ck="remote|"+j.id+"|"+joinVersion(jl);
 return joinCache.get(ck)?.get(k)?.[col.rawField]??null;
}

async function ensureJoinValuesForRows(layer,rows,onReady,d=docId()){
 const joins=joinsForLayer(layer,d);
 if(!joins.length||!rows?.length)return;
 const byId=new Map(availLayers().map(l=>[String(l.id),l]));
 let updated=false;
 await Promise.all(joins.map(async j=>{
  const jl=byId.get(String(j.joinLayerId));
  if(!jl||(!jl.sourcePath&&!window.GWEditor?.sessionFor?.(jl)))return;
  const ver=joinVersion(jl),ck="remote|"+j.id+"|"+ver;
  let cache=joinCache.get(ck);
  if(!cache){cache=new Map();joinCache.set(ck,cache);}
  const missing=[];const seen=new Set();
  for(const row of rows){
   const k=normalizeKey(row?.properties?.[j.targetField]);
   if(k!==null&&!cache.has(k)&&!seen.has(k)){seen.add(k);missing.push(k);}
  }
  if(!missing.length)return;
  const inflightKey=ck+"|"+missing.slice(0,20).join(",");
  if(inflightLookups.has(inflightKey))return inflightLookups.get(inflightKey);
  const promise=window.GWSystem.api("/api/attributes/join-lookup",{
   method:"POST",
   data:{joinSource:layerSourcePayload(jl),joinField:j.joinField,fields:j.joinedFields,keys:missing}
  }).then(res=>{
   const vals=res?.valuesByKey||{};
   for(const k of missing)cache.set(k,vals[k]||null);
   updated=true;
  }).catch(()=>{}).finally(()=>inflightLookups.delete(inflightKey));
  inflightLookups.set(inflightKey,promise);
  await promise;
 }));
 if(updated&&typeof onReady==="function")onReady();
}

function invalidateJoinCaches(){joinCache.clear();}
function joinsPayloadForBackend(layer,d=docId()){
 const byId=new Map(availLayers().map(l=>[String(l.id),l]));
 return joinsForLayer(layer,d).map(j=>{
  const jl=byId.get(String(j.joinLayerId));
  if(!jl)return null;
  return {id:j.id,targetField:j.targetField,prefix:j.prefix||"",joinField:j.joinField,joinedFields:j.joinedFields,joinSource:layerSourcePayload(jl)};
 }).filter(Boolean);
}

function dialogForm(title,body,buttons,command="attribute.relation"){
 const shell=window.GWSystem.dialog(title,body,buttons);
 window.GWInteraction?.dialogOpened?.(command);
 return shell;
}
function onDialogDismissed(shell,cb){
 let done=false;
 const fire=()=>{if(done)return;done=true;cb();};
 const obs=new MutationObserver(()=>{if(!shell.isConnected){obs.disconnect();fire();}});
 obs.observe(document.body,{childList:true,subtree:true});
 return ()=>{obs.disconnect();};
}

async function openAddJoinDialog(target=window.GWAttributeTable?.activeLayer?.()){
 if(!target)return toast("请先打开属性表",true);
 const owner=docId();
 const candidates=availLayers().filter(l=>String(l.id)!==String(target.id));
 if(!candidates.length)return toast("至少需要 2 个已加载图层才能添加连接",true);
 const targetFields=await window.GWSystem.blocking("正在读取图层字段","spin",()=>getLayerFields(target));
 const firstJoin=candidates[0];
 let joinFields=await window.GWSystem.blocking("正在读取连接图层字段","spin",()=>getLayerFields(firstJoin));
 if(owner!==docId()||!availLayers().includes(target))return;

 const body=`
  <div class="gw-rel-form" data-rel-kind="join">
   <div class="gw-rel-summary"><span>目标图层：<strong>${esc(target.name)}</strong></span><small>共 ${targetFields.length} 个源字段 · 按键值即时关联展示，不修改源数据</small></div>
   <div class="gw-grid2">
    <label class="gw-field">目标连接字段<select id="gw-join-target-field">${targetFields.map(f=>`<option value="${esc(f.name)}">${esc(f.alias?f.alias+" ("+f.name+")":f.name)}</option>`).join("")}</select></label>
    <label class="gw-field">连接图层<select id="gw-join-layer">${candidates.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("")}</select></label>
   </div>
   <div class="gw-grid2">
    <label class="gw-field">连接图层字段<select id="gw-join-field"></select></label>
    <label class="gw-field">连接字段前缀<input id="gw-join-prefix" maxlength="64" value="${esc(firstJoin.name+"_")}" placeholder="例如：${esc(firstJoin.name)}_"></label>
   </div>
   <div class="gw-rel-box">
    <div class="gw-rel-box-head">
     <strong>选择要并入属性表的字段（已选 <span id="gw-join-picked-count">0</span> 项）</strong>
     <div class="gw-rel-box-actions">
      <input id="gw-join-filter" type="search" placeholder="筛选字段…" aria-label="筛选连接字段"/>
      <button type="button" class="gw-btn gw-btn-sm" id="gw-join-select-all">全选</button>
      <button type="button" class="gw-btn gw-btn-sm" id="gw-join-clear-all">清空</button>
     </div>
    </div>
    <div id="gw-join-fields-list" class="gw-rel-checklist"></div>
   </div>
   <div id="gw-join-error" class="gw-editor-error" role="alert" hidden></div>
  </div>`;

 const shell=dialogForm("添加连接",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"确定添加",primary:true,run:async()=>{
   const errBox=shell.querySelector("#gw-join-error");
   errBox.hidden=true;
   const targetField=shell.querySelector("#gw-join-target-field").value;
   const joinLayerId=shell.querySelector("#gw-join-layer").value;
   const joinField=shell.querySelector("#gw-join-field").value;
   const prefix=shell.querySelector("#gw-join-prefix").value;
   const checked=[...shell.querySelectorAll(".gw-join-field-cb:checked")].map(el=>el.value);
   if(!targetField||!joinField){errBox.textContent="请选择有效的目标字段和连接字段";errBox.hidden=false;return;}
   if(!checked.length){errBox.textContent="请至少勾选一个要并入的字段";errBox.hidden=false;return;}
   const jl=candidates.find(l=>String(l.id)===String(joinLayerId));
   const existing=joinsForLayer(target);
   if(existing.some(j=>String(j.joinLayerId)===String(joinLayerId)&&j.targetField===targetField&&j.joinField===joinField)){
    errBox.textContent="已存在相同的图层连接定义";errBox.hidden=false;return;
   }
   if(checked.length>50){
    const confirmed=await new Promise(resolve=>{
     let done=false;const end=v=>{if(done)return;done=true;resolve(v);};
     const sub=window.GWSystem.dialog("确认较多连接字段",`<p class="gw-info">已选择 <strong>${checked.length}</strong> 个连接字段，全部加入后属性表列数将显著增加，是否继续？</p>`,[
      {text:"取消",run:()=>{window.GWSystem.closeDialog();end(false);}},
      {text:"继续添加",primary:true,run:()=>{window.GWSystem.closeDialog();end(true);}}
     ]);
     onDialogDismissed(sub,()=>end(false));
    });
    if(!confirmed)return;
   }else{
    window.GWSystem.closeDialog();
   }
   const aliasMap={};
   for(const jf of joinFields)aliasMap[jf.name]=jf.alias||"";
   if(owner!==docId()||!availLayers().includes(target)||!availLayers().includes(jl))return;
   docBucket(owner).joins.push({
    id:uid(),
    targetLayerId:target.id,
    targetField,
    joinLayerId:jl.id,
    joinLayerName:jl.name,
    joinField,
    prefix,
    joinedFields:checked,
    fieldAliases:aliasMap
   });
   joinCache.clear();
   window.GWB3TableUI?.recordLayerOperation?.(target,{category:"连接与关联",description:"添加连接："+jl.name+"（"+checked.length+" 列）",status:"已生效"});
   window.GWAttributeTable?.refreshPresentation?.(target);
   toast("已添加连接："+jl.name+"（"+checked.length+" 个字段）");
  }}
 ]);

 let userEditedPrefix=false;
 const prefixInput=shell.querySelector("#gw-join-prefix");
 prefixInput.addEventListener("input",()=>{userEditedPrefix=true;});

 function renderJoinFieldOptions(fields){
  const joinSel=shell.querySelector("#gw-join-field");
  joinSel.innerHTML=fields.map(f=>`<option value="${esc(f.name)}">${esc(f.alias?f.alias+" ("+f.name+")":f.name)}</option>`).join("");
  const listEl=shell.querySelector("#gw-join-fields-list");
  const filterQ=(shell.querySelector("#gw-join-filter").value||"").trim().toLowerCase();
  listEl.innerHTML=fields.filter(f=>!filterQ||f.name.toLowerCase().includes(filterQ)||(f.alias||"").toLowerCase().includes(filterQ)).map(f=>`
   <label class="gw-rel-checkitem">
    <input type="checkbox" class="gw-join-field-cb" value="${esc(f.name)}" checked/>
    <span>${esc(f.name)}</span>
    ${f.alias?`<small>${esc(f.alias)}</small>`:""}
   </label>`).join("")||'<div class="gw-empty">没有匹配字段</div>';
  updatePickedCount();
 }
 function updatePickedCount(){
  shell.querySelector("#gw-join-picked-count").textContent=String(shell.querySelectorAll(".gw-join-field-cb:checked").length);
 }
 renderJoinFieldOptions(joinFields);
 shell.querySelector("#gw-join-fields-list").addEventListener("change",updatePickedCount);
 shell.querySelector("#gw-join-filter").addEventListener("input",()=>renderJoinFieldOptions(joinFields));
 shell.querySelector("#gw-join-select-all").onclick=()=>{shell.querySelectorAll(".gw-join-field-cb").forEach(c=>c.checked=true);updatePickedCount();};
 shell.querySelector("#gw-join-clear-all").onclick=()=>{shell.querySelectorAll(".gw-join-field-cb").forEach(c=>c.checked=false);updatePickedCount();};
 shell.querySelector("#gw-join-layer").onchange=async e=>{
  const jl=candidates.find(l=>String(l.id)===String(e.target.value));
  if(!jl)return;
  if(!userEditedPrefix)prefixInput.value=jl.name+"_";
  joinFields=await getLayerFields(jl);
  renderJoinFieldOptions(joinFields);
 };
}

function openRemoveJoinDialog(layer=window.GWAttributeTable?.activeLayer?.()){
 const owner=docId();
 const list=joinsForLayer(layer);
 if(!list.length)return toast("当前图层暂无已添加的连接",true);
 const body=`<p class="gw-info">选择要从 <strong>${esc(layer.name)}</strong> 移除的连接关系：</p>
  <div class="gw-rel-list">${list.map((j,i)=>`
   <label class="gw-rel-radio-row">
    <input type="radio" name="gw-remove-join-id" value="${esc(j.id)}" ${i===0?"checked":""}/>
    <div><strong>${esc(j.joinLayerName)}</strong><small>${esc(layer.name)}.${esc(j.targetField)} = ${esc(j.joinLayerName)}.${esc(j.joinField)} · 前缀“${esc(j.prefix)}” · ${j.joinedFields.length} 列</small></div>
   </label>`).join("")}</div>`;
 const shell=dialogForm("移除连接",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"移除所选",primary:true,run:()=>{
   const id=shell.querySelector('input[name="gw-remove-join-id"]:checked')?.value;
   if(!id||owner!==docId()||!availLayers().includes(layer))return;
   const bucket=docBucket(owner);
   const removed=bucket.joins.find(j=>j.id===id);
   bucket.joins=bucket.joins.filter(j=>j.id!==id);
   joinCache.clear();
   window.GWSystem.closeDialog();
   window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"连接与关联",description:"移除连接："+(removed?.joinLayerName||id),status:"已生效"});
   window.GWAttributeTable?.refreshPresentation?.(layer);
   toast("已移除连接");
  }}
 ]);
}

function confirmRemoveAllJoins(){
 const layer=window.GWAttributeTable?.activeLayer?.();
 const list=joinsForLayer(layer);
 if(!list.length)return toast("当前图层暂无已添加的连接",true);
 dialogForm("移除所有连接",`<p class="gw-info">确定移除 <strong>${esc(layer.name)}</strong> 上的全部 <strong>${list.length}</strong> 条属性表连接吗？源数据不会被修改。</p>`,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"全部移除",primary:true,run:()=>{
   const bucket=docBucket();
   bucket.joins=bucket.joins.filter(j=>String(j.targetLayerId)!==String(layer.id));
   joinCache.clear();
   window.GWSystem.closeDialog();
   window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"连接与关联",description:"移除全部连接（"+list.length+" 条）",status:"已生效"});
   window.GWAttributeTable?.refreshPresentation?.(layer);
   toast("已移除全部连接");
  }}
 ]);
}

async function openAddRelateDialog(current=window.GWAttributeTable?.activeLayer?.()){
 if(!current)return toast("请先打开属性表",true);
 const owner=docId();
 const candidates=availLayers().filter(l=>String(l.id)!==String(current.id));
 if(!candidates.length)return toast("至少需要 2 个已加载图层才能添加关联",true);
 const curFields=await window.GWSystem.blocking("正在读取图层字段","spin",()=>getLayerFields(current));
 let other=candidates[0];
 let otherFields=await window.GWSystem.blocking("正在读取关联图层字段","spin",()=>getLayerFields(other));
 if(owner!==docId()||!availLayers().includes(current))return;

 const body=`
  <div class="gw-rel-form" data-rel-kind="relate">
   <div class="gw-field"><span>关联方向</span>
    <div class="gw-rel-dir-group" role="radiogroup">
     <label data-gw-tip-desc="当前图层（${esc(current.name)}）作为主表 → 关联目标"><input type="radio" name="gw-rel-dir" value="current_parent" checked/><span>当前图层（${esc(current.name)}）为主表 →</span></label>
     <label data-gw-tip-desc="关联图层作为主表 → 当前图层（${esc(current.name)}）"><input type="radio" name="gw-rel-dir" value="other_parent"/><span>关联目标为主表 → 当前图层</span></label>
    </div>
   </div>
   <div class="gw-grid2">
    <label class="gw-field">当前图层字段<select id="gw-rel-cur-field">${curFields.map(f=>`<option value="${esc(f.name)}">${esc(f.alias?f.alias+" ("+f.name+")":f.name)}</option>`).join("")}</select></label>
    <label class="gw-field">关联目标图层<select id="gw-rel-other-layer">${candidates.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("")}</select></label>
   </div>
   <div class="gw-grid2">
    <label class="gw-field">关联目标字段<select id="gw-rel-other-field"></select></label>
    <label class="gw-field">关联关系名称<input id="gw-rel-name" maxlength="80" value="${esc(current.name+"_"+other.name)}"/></label>
   </div>
   <p class="gw-hint-callout">提示：关联不会把目标字段并入当前表格，可通过“选择相关记录”、“关联数据”或“相关数据”进行跨表跳转。</p>
   <div id="gw-rel-error" class="gw-editor-error" role="alert" hidden></div>
  </div>`;

 const shell=dialogForm("添加关联",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"确定添加",primary:true,run:()=>{
   const errBox=shell.querySelector("#gw-rel-error");
   errBox.hidden=true;
   const dir=shell.querySelector('input[name="gw-rel-dir"]:checked')?.value||"current_parent";
   const curField=shell.querySelector("#gw-rel-cur-field").value;
   const otherId=shell.querySelector("#gw-rel-other-layer").value;
   const otherField=shell.querySelector("#gw-rel-other-field").value;
   const name=shell.querySelector("#gw-rel-name").value.trim();
   if(!curField||!otherField){errBox.textContent="请选择双方关联字段";errBox.hidden=false;return;}
   if(!name){errBox.textContent="请输入关联关系名称";errBox.hidden=false;return;}
   const target=candidates.find(l=>String(l.id)===String(otherId));
   const curRelates=relatesForLayer(current);
   if(curRelates.some(r=>r.rel.name.toLowerCase()===name.toLowerCase())){
    errBox.textContent="当前图层已存在同名关联关系";errBox.hidden=false;return;
   }
   const isCurParent=dir==="current_parent";
   if(owner!==docId()||!availLayers().includes(current)||!availLayers().includes(target))return;
   docBucket(owner).relates.push({
    id:uid(),
    name,
    parentLayerId:isCurParent?current.id:target.id,
    parentField:isCurParent?curField:otherField,
    childLayerId:isCurParent?target.id:current.id,
    childField:isCurParent?otherField:curField
   });
   window.GWSystem.closeDialog();
   window.GWB3TableUI?.recordLayerOperation?.(current,{category:"连接与关联",description:"添加关联："+name+"（"+target.name+"）",status:"已生效"});
   toast("已添加关联关系："+name);
  }}
 ]);

 let editedName=false;
 const nameInput=shell.querySelector("#gw-rel-name");
 nameInput.addEventListener("input",()=>{editedName=true;});
 const renderOther=fields=>{
  shell.querySelector("#gw-rel-other-field").innerHTML=fields.map(f=>`<option value="${esc(f.name)}">${esc(f.alias?f.alias+" ("+f.name+")":f.name)}</option>`).join("");
 };
 renderOther(otherFields);
 shell.querySelector("#gw-rel-other-layer").onchange=async e=>{
  other=candidates.find(l=>String(l.id)===String(e.target.value));
  if(!other)return;
  if(!editedName)nameInput.value=current.name+"_"+other.name;
  otherFields=await getLayerFields(other);
  renderOther(otherFields);
 };
}

function openRemoveRelateDialog(layer=window.GWAttributeTable?.activeLayer?.()){
 const owner=docId();
 const list=relatesForLayer(layer);
 if(!list.length)return toast("当前图层暂无关联关系",true);
 const body=`<p class="gw-info">选择要移除的关联关系：</p>
  <div class="gw-rel-list">${list.map((entry,i)=>`
   <label class="gw-rel-radio-row">
    <input type="radio" name="gw-remove-rel-id" value="${esc(entry.rel.id)}" ${i===0?"checked":""}/>
    <div><strong>${esc(entry.rel.name)}</strong><small>${entry.currentIsParent?"为主表":"为子表"} · ${esc(layer.name)}.${esc(entry.currentField)} ↔ ${esc(entry.otherLayer.name)}.${esc(entry.otherField)}</small></div>
   </label>`).join("")}</div>`;
 const shell=dialogForm("移除关联",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"移除所选",primary:true,run:()=>{
   const id=shell.querySelector('input[name="gw-remove-rel-id"]:checked')?.value;
   if(!id||owner!==docId()||!availLayers().includes(layer))return;
   const bucket=docBucket(owner);
   const removed=bucket.relates.find(r=>r.id===id);
   bucket.relates=bucket.relates.filter(r=>r.id!==id);
   window.GWSystem.closeDialog();
   window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"连接与关联",description:"移除关联："+(removed?.name||id),status:"已生效"});
   toast("已移除关联关系");
  }}
 ]);
}

function confirmRemoveAllRelates(){
 const layer=window.GWAttributeTable?.activeLayer?.();
 const list=relatesForLayer(layer);
 if(!list.length)return toast("当前图层暂无关联关系",true);
 const ids=new Set(list.map(x=>x.rel.id));
 dialogForm("移除所有关联",`<p class="gw-info">确定移除 <strong>${esc(layer.name)}</strong> 参与的全部 <strong>${list.length}</strong> 条关联关系吗？</p>`,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"全部移除",primary:true,run:()=>{
   const bucket=docBucket();
   bucket.relates=bucket.relates.filter(r=>!ids.has(r.id));
   window.GWSystem.closeDialog();
   window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"连接与关联",description:"移除全部关联（"+list.length+" 条）",status:"已生效"});
   toast("已移除全部关联关系");
  }}
 ]);
}

async function pickRelation(layer,list,title){
 if(list.length===1)return list[0];
 return await new Promise(resolve=>{
  let settled=false;
  const finish=v=>{if(settled)return;settled=true;window.GWSystem.closeDialog();resolve(v);};
  const body=`<p class="gw-info"><strong>${esc(layer.name)}</strong> 有多条关联关系，请选择：</p>
   <div class="gw-rel-list">${list.map((entry,i)=>`
    <label class="gw-rel-radio-row">
     <input type="radio" name="gw-pick-rel-id" value="${esc(entry.rel.id)}" ${i===0?"checked":""}/>
     <div><strong>${esc(entry.rel.name)}</strong><small>${esc(layer.name)}.${esc(entry.currentField)} ↔ ${esc(entry.otherLayer.name)}.${esc(entry.otherField)}</small></div>
    </label>`).join("")}</div>`;
  const shell=dialogForm(title,body,[
   {text:"取消",run:()=>finish(null)},
   {text:"确定",primary:true,run:()=>{
    const id=shell.querySelector('input[name="gw-pick-rel-id"]:checked')?.value;
    finish(list.find(x=>x.rel.id===id)||null);
   }}
  ]);
  onDialogDismissed(shell,()=>finish(null));
 });
}

async function runRelatedSelection(relId=null,{openTable=false}={}){
 const apiTable=window.GWAttributeTable;
 const layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const selectedFids=apiTable.getSelected?.()||[];
 if(!selectedFids.length)return toast("请先在当前属性表中选择源记录",true);
 const list=relatesForLayer(layer);
 if(!list.length)return toast("当前图层暂无关联关系",true);
 const chosen=relId?list.find(x=>x.rel.id===relId):await pickRelation(layer,list,openTable?"关联数据":"选择相关记录");
 if(!chosen)return;
 const targetLayer=chosen.otherLayer;
 if(!targetLayer||!availLayers().some(l=>String(l.id)===String(targetLayer.id))){
  return toast("关联目标图层已不在当前地图中",true);
 }

 const res=await window.GWSystem.blocking("正在跨表匹配关联记录","spin",async wait=>{
  wait.step("正在按关键字段匹配「"+targetLayer.name+"」");
  return await window.GWSystem.api("/api/attributes/relate-match",{
   method:"POST",
   data:{
    sourceLayer:layerSourcePayload(layer),
    sourceField:chosen.currentField,
    selectedFids,
    targetLayer:layerSourcePayload(targetLayer),
    targetField:chosen.otherField
   }
  });
 });
 const matched=res?.fids||[];
 apiTable.setLayerSelection(targetLayer,matched,{openTable,selectedOnly:openTable&&matched.length>0});
 window.GWB3TableUI?.recordLayerOperation?.(layer,{
  category:"连接与关联",
  description:(openTable?"关联数据：":"选择相关记录：")+chosen.rel.name+" → "+targetLayer.name+"（命中 "+matched.length+" 条）",
  status:"已完成"
 });
 if(matched.length){
  toast((openTable?"已打开关联表「":"已选中「")+targetLayer.name+"」中的 "+matched.length+" 条记录");
 }else{
  toast("未在「"+targetLayer.name+"」中找到匹配的关联记录");
 }
}

document.addEventListener("gw:document-changed",()=>invalidateJoinCaches());

function bindMenu(){
 const reg=window.GWB3TableMenu?.registerAction;
 if(!reg)return false;
 reg("add_join",()=>openAddJoinDialog());
 reg("remove_join",()=>openRemoveJoinDialog());
 reg("remove_all_joins",()=>confirmRemoveAllJoins());
 reg("add_relate",()=>openAddRelateDialog());
 reg("remove_relate",()=>openRemoveRelateDialog());
 reg("remove_all_relates",()=>confirmRemoveAllRelates());
 reg("select_related",()=>runRelatedSelection(null,{openTable:false}));
 reg("associated_data",()=>runRelatedSelection(null,{openTable:true}));
 reg("related_data_open",ctx=>runRelatedSelection(ctx?.relId||null,{openTable:true}));
 return true;
}
function scheduleBind(){
 if(bindMenu())return;
 window.addEventListener("gw:ui-ready",()=>bindMenu(),{once:true});
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>{if(!bindMenu())setTimeout(bindMenu,0);},{once:true});
 else setTimeout(bindMenu,0);
}
scheduleBind();

window.GWTableRelations=Object.freeze({
 joinsForLayer,relatesForLayer,joinColumns,joinColumnByKey,joinColumnLabel,joinedCellValue,
 ensureJoinValuesForRows,invalidateJoinCaches,joinsPayloadForBackend,layerSourcePayload,getLayerFields,
 openAddJoinDialog,openRemoveJoinDialog,confirmRemoveAllJoins,
 openAddRelateDialog,openRemoveRelateDialog,confirmRemoveAllRelates,
 selectRelatedRecords:id=>runRelatedSelection(id,{openTable:false}),
 openAssociatedData:id=>runRelatedSelection(id,{openTable:true})
});
})();
