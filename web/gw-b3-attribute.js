(function B3(){
"use strict";
const a=()=>window.GWAttributeTable,g=()=>window.GeoWorkspace,$=id=>document.getElementById(id),doc=()=>window.GWDocuments?.activeId||"default";
const escape=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const events=new Map(),criteria=new Map(),types=["changes","operations"],names={changes:"修改清单",operations:"操作日志"};
const categoryList={changes:["全部分类","属性修改","几何修改","新增要素","删除要素","批量操作","字段结构","字段显示"],operations:["全部分类","开启编辑","创建","修改属性","几何编辑","删除","批量操作","撤销/重做","阶段保存","字段结构","字段显示","条件选择","结束编辑","失败/异常"]};
const panel={changes:{open:false,pin:null},operations:{open:false,pin:null}};let menuOpen=false,moreOpen=false,host=null;
function closeSmallPanels(except=""){
 for(const type of types)if(type!==except)panel[type].open=false;
 if(except!=="table"){
  menuOpen=false;const tableMenu=$("b3-table-menu");
  if(tableMenu)tableMenu.hidden=true;
  $("b3-table-name")?.setAttribute("aria-expanded","false");
 }
 if(except!=="more"){
  moreOpen=false;const moreMenu=$("b3-more-menu"),moreButton=$("b3-more-trigger");
  if(moreMenu)moreMenu.hidden=true;
  if(moreButton){moreButton.classList.remove("active");moreButton.setAttribute("aria-expanded","false");}
 }
}
function showOne(type){
 const next=!panel[type].open;
 closeSmallPanels(type);
 panel[type].open=next;
 showMenu(false);
 update();
}
function hideUnpinned(){
 let dirty=false;
 for(const type of types)if(panel[type].open&&!panel[type].pin){panel[type].open=false;dirty=true;}
 if(dirty)update();
 return dirty;
}
function inPopoverArea(target){
 return !!target?.closest?.(".b3-panel,#b3-open-changes,#b3-open-operations,#b3-more-trigger,#b3-more-menu,#b3-table-menu,#b3-table-name");
}
const moreHandlers=new Map();
const relCount=()=>window.GWTableRelations?.relatesForLayer?.(a()?.activeLayer?.())?.length||0;
const joinCount=()=>window.GWTableRelations?.joinsForLayer?.(a()?.activeLayer?.())?.length||0;
const hasTable=()=>!!a()?.activeLayer?.();
const twoLayers=()=>hasTable()&&(a()?.available?.()?.length||0)>=2;
const moreCatalog=[
 {id:"copy_selected",name:"复制已选",icon:"copy",enabled:()=>!!a()?.selectedCount,disabledReason:"请先在属性表中选择记录"},
 {id:"field_alias",name:"显示字段别名",icon:"alias",enabled:hasTable,disabledReason:"请先打开属性表"},
 {id:"show_all_fields",name:"显示所有字段",icon:"fields",enabled:hasTable,disabledReason:"请先打开属性表"},
 {id:"reset_field_order",name:"重置字段顺序",icon:"sort",enabled:hasTable,disabledReason:"请先打开属性表"},
 {separator:true},
 {id:"join",name:"连接和关联",icon:"link",children:[
  {id:"add_join",name:"添加连接",icon:"link",enabled:twoLayers,disabledReason:"至少需要 2 个已加载矢量/属性表图层"},
  {id:"remove_join",name:"移除连接",icon:"unlink",enabled:()=>joinCount()>0,disabledReason:"当前图层暂无已添加的连接"},
  {id:"remove_all_joins",name:"移除所有连接",icon:"unlink",enabled:()=>joinCount()>0,disabledReason:"当前图层暂无已添加的连接"},
  {id:"add_relate",name:"添加关联",icon:"link",enabled:twoLayers,disabledReason:"至少需要 2 个已加载矢量/属性表图层"},
  {id:"remove_relate",name:"移除关联",icon:"unlink",enabled:()=>relCount()>0,disabledReason:"当前图层暂无关联关系"},
  {id:"remove_all_relates",name:"移除所有关联",icon:"unlink",enabled:()=>relCount()>0,disabledReason:"当前图层暂无关联关系"}]},
 {id:"related_data",name:"相关数据",icon:"database",children:()=>{
  const layer=a()?.activeLayer?.();
  const list=window.GWTableRelations?.relatesForLayer?.(layer)||[];
  if(!list.length)return [{id:"related_data_list",name:"暂无关联关系",icon:"database",disabledReason:"请先通过“连接和关联 -> 添加关联”建立关联"}];
  return list.map(entry=>({id:"related_data_open",actionId:"related_data_open",relId:entry.rel.id,
   name:entry.rel.name+"（"+entry.otherLayer.name+"）",icon:"database",
   enabled:()=>!!a()?.selectedCount,disabledReason:"请先在属性表中选择至少一条源记录"}));
 }},
 {id:"select_related",name:"选择相关记录",icon:"check",enabled:()=>relCount()>0&&!!a()?.selectedCount,
  disabledReason:()=>relCount()?"请先在属性表中选择至少一条源记录":"当前图层暂无关联关系"},
 {id:"associated_data",name:"关联数据",icon:"database",enabled:()=>relCount()>0&&!!a()?.selectedCount,
  disabledReason:()=>relCount()?"请先在属性表中选择至少一条源记录":"当前图层暂无关联关系"},
 {separator:true},
 {id:"find_replace",name:"查找和替换",icon:"search",enabled:hasTable,disabledReason:"请先打开属性表"},
 {id:"goto_row",name:"转至行号",icon:"goto",enabled:()=>hasTable()&&(a()?.getTotalCount?.()??1)>0,
  disabledReason:()=>hasTable()?"当前属性表没有可跳转的记录":"请先打开属性表"},
 {id:"print_table",name:"打印",icon:"print",enabled:hasTable,disabledReason:"请先打开属性表"},
 {separator:true},
 {id:"export_table",name:"导出表",icon:"export",enabled:hasTable,disabledReason:"请先打开属性表"},
 {id:"export_selected",name:"导出已选",icon:"export",enabled:()=>hasTable()&&!!a()?.selectedCount,
  disabledReason:()=>hasTable()?"请先在属性表中选择记录":"请先打开属性表"}
];
function smallIcon(name){
 const paths={
  refresh:'<path d="M20 7v5h-5M4 17v-5h5M5 9a8 8 0 0 1 14-2M19 15a8 8 0 0 1-14 2"/>',
  changes:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  history:'<path d="M3 11a9 9 0 1 1 3 7M3 4v7h7M12 7v5l3 2"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  alias:'<path d="M4 19h16M5 15l5-11h3l5 11M7 11h9"/>',
  fields:'<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 10h18M10 4v16"/>',
  sort:'<path d="M4 6h16M4 12h12M4 18h8"/>',
  link:'<path d="M10 13a5 5 0 0 0 7 .2l2-2a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.2l-2 2a5 5 0 0 0 7 7l2-2"/>',
  unlink:'<path d="M11 7l-1 1M7 11l-1 1M3 3l18 18M16 9l2-2a4 4 0 0 0-6-5l-1 1M8 15l-2 2a4 4 0 0 0 6 5l1-1"/>',
  database:'<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 2 18 2 18 0V5M3 12c0 3 18 3 18 0"/>',
  check:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 12 3 3 7-7"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  copy:'<path d="M8 8h12v13H8zM16 8V3H3v13h5"/>',
  filter:'<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  location:'<path d="M18 9c0 4.2-6 10-6 10S6 13.2 6 9a6 6 0 1 1 12 0Z"/><circle cx="12" cy="9" r="2"/>',
  locate:'<circle cx="12" cy="12" r="6"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
  switch:'<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  clear:'<path d="m7 7 10 10M17 7 7 17M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5"/>',
  up:'<path d="m6 15 6-6 6 6"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
  expand:'<path d="M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  goto:'<path d="M4 6h16M4 12h10M4 18h16M17 10l4 2-4 2"/>',
  print:'<path d="M7 8V3h10v5M7 18H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2M7 14h10v7H7z"/>',
  export:'<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>'
 };
 return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[name]||paths.more)+'</svg>';
}
function moreEntry(item){
 if(item.separator)return '<div class="b3-more-separator" role="separator"></div>';
 const resolvedChildren=typeof item.children==="function"?item.children():item.children;
 const sub=Array.isArray(resolvedChildren),actionKey=item.actionId||item.id,handler=moreHandlers.get(actionKey);
 const hasHandler=typeof handler==="function";
 const enabled=sub||(hasHandler&&(item.enabled?.()??true));
 const reason=!enabled?(typeof item.disabledReason==="function"?item.disabledReason():item.disabledReason||(hasHandler?"当前状态下不可用":"后续批次接入功能")):"";
 const header='<button type="button" class="b3-more-entry" '+(sub?'data-more-expand="'+escape(item.id)+'" aria-expanded="false"':'data-more-action="'+escape(actionKey)+'"'+(item.relId?' data-rel-id="'+escape(item.relId)+'"':''))+
  (enabled?'':' disabled data-gw-tip-desc="'+escape(reason)+'"')+'><span class="b3-more-icon">'+smallIcon(item.icon)+'</span>'+
  '<span class="b3-more-label">'+escape(item.name)+'</span>'+(sub?'<span class="b3-more-arrow">›</span>':(hasHandler||item.id==="related_data_list")?'':'<small>待接入</small>')+'</button>';
 return sub?'<div class="b3-more-group">'+header+'<div class="b3-more-sub" hidden>'+resolvedChildren.map(moreEntry).join("")+'</div></div>':header;
}
function renderMoreEntries(){
 const menu=$("b3-more-menu");if(!menu||!moreOpen)return;
 menu.innerHTML=moreCatalog.map(moreEntry).join("");
 if(!menu.contains(document.activeElement))menu.querySelector("button:not([disabled])")?.focus({preventScroll:true});
}
function showMore(value){
 if(value){closeSmallPanels("more");update();}
 if(value)ensureMoreModules();
 moreOpen=Boolean(value);
 const menu=$("b3-more-menu"),button=$("b3-more-trigger");
 if(!menu||!button)return;
 menu.hidden=!moreOpen;
 button.classList.toggle("active",moreOpen);
 button.setAttribute("aria-expanded",String(moreOpen));
 if(moreOpen)renderMoreEntries();
}

function identity(layer,documentId=doc()){
 if(!layer)return null;
 const sourceId=String(layer.sourcePath||layer.sourceId||"workspace"),tableId=String(layer.sourceLayer||layer.id);
 return {documentId,sourceId,tableId,name:layer.name||tableId,key:[documentId,sourceId,tableId].join("|")};
}
const current=()=>identity(a()?.activeLayer?.());
function scope(type){
 const pinned=panel[type].pin;
 if(!pinned)return current();
 // A pinned panel follows its original document/table identity, never a same-named table.
 if(pinned.documentId!==doc())return pinned.closed?{...pinned,closed:true}:pinned;
 // A layer remaining in the map is not evidence that its attribute-table session is still open.
 const opened=(a()?.listOpen?.()||[]).map(layer=>identity(layer)).find(x=>x.key===pinned.key);
 pinned.closed=!opened;
 return opened||{...pinned,closed:true};
}
function options(type,scope){
 const k=type+"|"+(scope?.key||"unbound");
 if(!criteria.has(k))criteria.set(k,{category:"全部分类",query:""});
 return criteria.get(k);
}
function source(type,scope){
 const bucket=scope&&!scope.closed&&events.get(scope.key);
 if(!bucket)return [];
 if(type==="changes")return [...(bucket.fieldDrafts||[]),...(bucket.snapshotChanges||[]),...(bucket.changes||[])];
 return [...(bucket.operations||[]),...(bucket.snapshotOperations||[])].sort((a,b)=>b.revision-a.revision);
}
function filtered(type,scope){
 const opt=options(type,scope),q=opt.query.trim().toLocaleLowerCase("zh-CN");
 return source(type,scope).filter(x=>(opt.category==="全部分类"||opt.category===x.category)&&
  (!q||[x.fid,x.field,x.oldValue,x.newValue,x.description,x.category,x.status,x.time].join(" ").toLocaleLowerCase("zh-CN").includes(q)));
}
function add(type,item){
 if(!types.includes(type)||!item?.documentId||!item?.sourceId||!(item.tableId||item.layerId))return false;
 const key=[item.documentId,item.sourceId,item.tableId||item.layerId].join("|");
 const bucket=events.get(key)||{changes:[],operations:[]};
 const obj={category:String(item.category||"未分类").slice(0,80),fid:String(item.fid??"").slice(0,90),
 field:String(item.field??"").slice(0,120),oldValue:String(item.oldValue??"").slice(0,140),
 newValue:String(item.newValue??"").slice(0,140),description:String(item.description??"").slice(0,350),
 status:String(item.status||"已记录").slice(0,80),time:String(item.time||new Date().toLocaleTimeString("zh-CN",{hour12:false})).slice(0,50),
 revision:item.revision??bucket.revision??0};
 bucket[type]??=[];
 bucket[type].unshift(obj);bucket[type].length=Math.min(2500,bucket[type].length);events.set(key,bucket);
 if(scope(type)?.key===key)update();
 return true;
}
function drawResults(type){
 const element=$("b3-pop-"+type),target=element?.querySelector(".b3-results"),count=element?.querySelector(".b3-count");
 if(!target)return;
 const info=scope(type),total=source(type,info),matches=filtered(type,info);
 if(count)count.textContent=info?.closed?"固定的表已关闭":`匹配 ${matches.length} / ${total.length} 条`;
 if(!info){target.innerHTML='<p class="b3-empty">请先打开属性表</p>';return;}
 if(info.closed){target.innerHTML='<p class="b3-empty">固定的表已关闭，可取消固定或重新打开。</p>';return;}
 if(!total.length){target.innerHTML='<p class="b3-empty">本表暂无真实编辑事件；编辑功能接入后才会显示，绝不生成模拟记录。</p>';return;}
 if(!matches.length){target.innerHTML='<p class="b3-empty">没有符合分类和关键词的记录</p>';return;}
 target.innerHTML=matches.slice(0,200).map(x=>`<div class="b3-event"><div><b>${escape(x.category)}${x.fid?" · FID "+escape(x.fid):""}</b><time>${escape(x.time)}</time></div>
 <p>${escape([x.field,x.description].filter(Boolean).join(" · ")||[x.oldValue,x.newValue].filter(Boolean).join(" → ")||x.status)}</p><small>${escape(x.status)}</small>${x.values?.length?'<details><summary>查看原值与当前值</summary><table class="gw-editor-diff"><thead><tr><th>字段</th><th>原值</th><th>当前值</th></tr></thead><tbody>'+x.values.map(v=>'<tr><td>'+escape(v.field)+'</td><td>'+escape(v.before===null?"NULL":v.before)+'</td><td>'+escape(v.after===null?"NULL":v.after)+'</td></tr>').join("")+'</tbody></table></details>':""}</div>`).join("")+
 (matches.length>200?'<p class="b3-empty">仅展示前200条，请进一步缩小筛选范围</p>':"");
}
function drawPanel(type){
 const el=$("b3-pop-"+type);if(!el)return;
 el.hidden=!panel[type].open;if(!panel[type].open)return;
 const info=scope(type),opts=options(type,info),cats=[...new Set([...categoryList[type],...source(type,info).map(x=>x.category)])];
 const active=document.activeElement,focused=active&&el.contains(active)?active:null;
 const focusedQuery=focused?.matches?.('[data-query="'+type+'"]');
 const focusedCategory=focused?.matches?.('[data-category="'+type+'"]');
 const selection=focusedQuery?{start:focused.selectionStart,end:focused.selectionEnd}:null;
 el.innerHTML=`<div class="b3-head"><b>${names[type]} · ${escape(info?.name||"未选表")}</b>
 <button type="button" data-pin="${type}">${panel[type].pin?"已固定":"固定"}</button><button type="button" data-close="${type}" aria-label="关闭">×</button></div>
 <div class="b3-criteria"><select data-category="${type}" aria-label="分类">${cats.map(c=>`<option value="${escape(c)}"${opts.category===c?" selected":""}>${escape(c)}</option>`).join("")}</select>
 <input type="search" data-query="${type}" aria-label="实时模糊搜索" placeholder="FID / 字段 / 内容…" value="${escape(opts.query)}"></div>
 <div class="b3-count"></div><div class="b3-results"></div>
 <div class="b3-foot">当前表 · 分类 AND 模糊搜索（当前页输入即生效）</div>`;
  const paging=type==="changes"&&info?events.get(info.key)?.editPage:null;
  if(paging){const foot=el.querySelector(".b3-foot");const fields=events.get(info.key)?.fieldDrafts?.length||0;foot.textContent="要素修改 "+paging.total+" 项"+(fields?" · 字段修改 "+fields+" 项":"")+" · 第 "+(Math.floor(paging.offset/paging.limit)+1)+" 页 ";for(const [step,label,disabled]of [[-1,"上一页",paging.offset===0],[1,"下一页",!paging.hasMore]]){const b=document.createElement("button");b.type="button";b.textContent=label;b.disabled=disabled;b.addEventListener("click",()=>{const l=(g()?.state?.layers||[]).find(l=>identity(l)?.key===info.key);if(l)void window.GWEditor?.changesPage?.(l,Math.max(0,paging.offset+step*paging.limit));});foot.append(b);}}

 drawResults(type);
 if(focusedQuery||focusedCategory){
  const next=el.querySelector(focusedQuery?'[data-query="'+type+'"]':'[data-category="'+type+'"]');
  next?.focus({preventScroll:true});
  if(focusedQuery&&selection)try{next.setSelectionRange(selection.start,selection.end);}catch(_){}
 }
}
function updateFieldManagement(layer=a()?.activeLayer?.()){
 const control=host?.querySelector('[data-attr-selection-action="field-management"]');
 if(!control)return;
 control.disabled=!window.GWEditor?.canManageFields?.(layer);
 control.setAttribute("data-gw-tip-desc",control.disabled?"当前图层开启编辑后可用":"字段管理");
}
function update(){
 const layer=a()?.activeLayer?.();
 const brief=$("b3-selection-brief"),selectedCount=a()?.selectedCount||0;
 drawTabs(layer);
 const query=$("b3-find");
 if(query&&document.activeElement!==query)query.value=a()?.query??"";
 for(const control of host?.querySelectorAll("[data-attr-scope]")||[]){
  control.disabled=!layer;control.setAttribute("aria-pressed",String((control.dataset.attrScope==="selected")===!!a()?.selectedOnly));
 }
 const availability={attribute:window.GWEditor?.tableSelectionReady?.(layer,"attribute"),
  "field-capability":!!layer,
  "select-by-location":window.GWEditor?.tableSelectionReady?.(layer,"location")};
 for(const [key,enabled] of Object.entries(availability)){
  const control=host?.querySelector('[data-attr-selection-action="'+key+'"]');
  if(control)control.disabled=!enabled;
 }
 if(host)window.GWUI?.refreshAvailability?.(host);
 const condition=host?.querySelector('[data-attr-selection-action="attribute"]');
 if(condition)condition.setAttribute("data-gw-tip-desc","按属性选择");
 const location=host?.querySelector('[data-attr-selection-action="select-by-location"]');
 if(location)location.setAttribute("data-gw-tip-desc",layer?.kind==="table"?"空间选择需要矢量图层":"按位置选择");
 const invert=host?.querySelector('[data-attr-selection-action="switch-selection"]');
 if(invert)invert.setAttribute("data-gw-tip-desc",layer?.visible===false?"图层已隐藏":"切换选择（整层反选）");
 const fieldButton=$("b3-fields");
 if(fieldButton)fieldButton.disabled=!a()?.fieldDisplay.fields.length;
 updateFieldManagement(layer);
 if(brief){brief.textContent="已选 "+selectedCount.toLocaleString("zh-CN")+" 条";brief.classList.toggle("has-selection",selectedCount>0);}
 for(const type of types){
  const btn=$("b3-open-"+type);
  if(btn){const n=source(type,scope(type)).length;
    btn.setAttribute("data-gw-tip-desc",names[type]+(n?"（"+n+"条）":""));
    btn.classList.toggle("active",panel[type].open);
    btn.setAttribute("aria-expanded",String(panel[type].open));
    btn.setAttribute("aria-pressed",String(panel[type].open));
    btn.setAttribute("data-gw-tip-desc",panel[type].open?"关闭"+names[type]: "打开"+names[type]);
   }
  drawPanel(type);
 }
 if(menuOpen)menuResult();
}
function drawTabs(current){
 const root=$("b3-table-tabs");if(!root)return;
 const layers=a()?.listOpen?.()||[];
 const key=JSON.stringify([current?.id,layers.map(l=>[l.id,l.name])]);
 if(root.dataset.key===key)return;
 root.dataset.key=key;
 root.innerHTML=layers.map(layer=>{
  const id=escape(layer.id),name=escape(layer.name),active=layer.id===current?.id;
  return '<div class="b3-table-tab'+(active?' selected':'')+'"><button type="button" class="b3-switch-tab" role="tab" aria-selected="'+active+'" aria-controls="bottom-panel-body" data-switch-table="'+id+'" data-gw-tip-desc="'+name+'">'+name+'</button>'+
    '<button type="button" class="b3-close-tab" data-close-table="'+id+'" aria-label="关闭属性表 '+name+'" data-gw-tip-desc="关闭此表">'+smallIcon("close")+'</button></div>';
 }).join("");
 root.querySelector('[aria-selected="true"]')?.parentElement.scrollIntoView({block:"nearest",inline:"nearest"});
 window.GWUI?.bind?.(root);
}
function fieldsMenu(button){
 const api=a(),prefs=api.fieldDisplay,rect=button.getBoundingClientRect();
 closeSmallPanels();update();
 window.GWUI.menuOpen(rect.left,rect.bottom,[
  {label:(prefs.alias?"✓ ":"")+"显示字段别名",run:()=>api.setAliases(!prefs.alias)},
  {label:"显示所有字段",run:()=>api.updateFieldDisplay(null)},{separator:true},
  ...(prefs.allFields||prefs.fields).map(field=>({label:(!prefs.hidden.has(field)?"✓ ":"")+api.fieldLabel(field),
    run:()=>api.updateFieldDisplay(field,prefs.hidden.has(field))}))
 ],button);
}
function menuResult(){
 const root=$("b3-menu-list");if(!root)return;
 const layers=a()?.available?.()||[],opened=new Set((a()?.listOpen?.()||[]).map(x=>x.id));
 const q=($("b3-table-search")?.value||"").trim().toLocaleLowerCase("zh-CN");
 root.replaceChildren();
 for(const flag of [true,false]){
  const list=layers.filter(x=>opened.has(x.id)===flag&&(!q||[x.name,x.sourcePath,x.sourceLayer].join(" ").toLocaleLowerCase("zh-CN").includes(q)));
  if(!list.length)continue;
  const h=document.createElement("div");h.className="b3-menu-label";h.textContent=flag?"已打开属性表":"可打开属性表";root.append(h);
  for(const l of list){
   const wrap=document.createElement("div");wrap.className="b3-menu-option";
   const btn=document.createElement("button");btn.type="button";btn.dataset.layer=l.id;btn.className="b3-menu-open";
   const total=Number.isFinite(l.sourceCount)?l.sourceCount:l.features?.length;
   btn.innerHTML=`<span>${escape(l.name)}</span><small>${Number.isFinite(total)?total.toLocaleString("zh-CN")+" 条":"源数据分页"}</small>`;
   if(a()?.activeLayer?.()?.id===l.id)wrap.classList.add("selected");
   wrap.append(btn);
   if(flag){const x=document.createElement("button");x.type="button";x.className="b3-menu-close";x.dataset.closeTable=l.id;x.setAttribute("data-gw-tip-desc","关闭此表（不移除数据图层）");x.setAttribute("aria-label","关闭此表");x.textContent="×";wrap.append(x);}
   root.append(wrap);
  }
 }
 if(!root.children.length)root.innerHTML='<p class="b3-empty">没有符合条件的属性表</p>';
}
function showMenu(value){
 if(value){closeSmallPanels("table");update();}
 menuOpen=Boolean(value);
 const node=$("b3-table-menu");if(!node)return;
 node.hidden=!menuOpen;$("b3-table-name")?.setAttribute("aria-expanded",String(menuOpen));
 if(menuOpen){menuResult();$("b3-table-search").focus();}
}
function build(){
 const dock=$("bottom-dock");if(!dock)return;
 if(host===dock&&$("b3-table-name")){update();return;}
 host=dock;dock.classList.add("b3-dock");
 const toolbar=$("result-table-toolbar"),filter=$("table-filter"),context=$("table-context"),close=$("bottom-close");if(!toolbar)return;
 const row=document.createElement("div");row.className="b3-row";
 const command=(action,label,icon)=>{
  const dialog={attribute:"attribute.select-by-attribute","select-by-location":"attribute.select-by-location","field-capability":"attribute.field-capability",
   "field-management":"attribute.field-management"}[action];
  const selection={locate:"attribute.zoom-selection","switch-selection":"attribute.invert-selection",clear:"attribute.clear-selection"}[action];
  return '<button type="button" data-attr-selection-action="'+action+'"'+(dialog?' data-gw-menu-targets="'+dialog+'"':'')+(selection?' data-command="'+selection+'"':'')+
   ' aria-label="'+label+'" data-gw-tip-desc="'+label+'" disabled>'+smallIcon(icon)+'<span>'+label+'</span></button>';
 };
 row.innerHTML='<div class="b3-tabbar"><strong>'+smallIcon("fields")+'属性表</strong><div id="b3-table-tabs" role="tablist" aria-label="已打开属性表"></div>'+
 '<button id="b3-table-name" type="button" aria-label="打开或切换属性表" data-gw-tip-desc="打开或切换属性表" aria-expanded="false">'+smallIcon("down")+'</button>'+
 '<div class="b3-spacer"></div><button type="button" id="b3-expand" class="b3-dock-button" aria-label="展开属性表" data-gw-tip-desc="展开属性表" aria-pressed="false">'+smallIcon("expand")+'</button></div>'+
 '<div class="b3-workbar" role="toolbar" aria-label="属性表工具"><div class="b3-work-main">'+
 '<div class="b3-record-scope" role="group" aria-label="记录显示范围"><button type="button" data-attr-scope="all" aria-pressed="true">全部记录</button><button type="button" data-attr-scope="selected" aria-pressed="false">仅显示已选</button></div>'+
 '<div class="b3-command-group"><button type="button" id="b3-fields" aria-haspopup="menu" disabled>'+smallIcon("fields")+'字段'+smallIcon("down")+'</button>'+
 command("field-capability","字段能力","alias")+command("field-management","字段管理","fields")+'</div>'+
 '<div class="b3-command-group">'+command("attribute","按属性选择","filter")+command("select-by-location","按位置选择","location")+
 command("locate","缩放至选择","locate")+command("switch-selection","切换选择","switch")+command("clear","清除选择","clear")+'</div></div>'+
 '<div class="b3-work-end"><label class="b3-find-box">'+smallIcon("search")+'<input id="b3-find" type="search" placeholder="查找本页" aria-label="查找本页"><span id="b3-find-status" aria-live="polite"></span></label>'+
 '<button type="button" data-attr-find-step="-1" aria-label="上一个匹配" data-gw-tip-desc="上一个匹配" disabled>'+smallIcon("up")+'</button>'+
 '<button type="button" data-attr-find-step="1" aria-label="下一个匹配" data-gw-tip-desc="下一个匹配" disabled>'+smallIcon("down")+'</button>'+
 '<button type="button" id="b3-open-changes" class="b3-icon-button" aria-label="修改清单" data-gw-tip-desc="修改清单">'+smallIcon("changes")+'</button>'+
 '<button type="button" id="b3-open-operations" class="b3-icon-button" aria-label="操作日志" data-gw-tip-desc="操作日志">'+smallIcon("history")+'</button>'+
 '<button type="button" id="b3-more-trigger" class="b3-icon-button" aria-label="更多属性表功能" aria-haspopup="menu" aria-expanded="false" data-gw-tip-desc="更多属性表功能">'+smallIcon("more")+'更多</button></div></div>'+
 '<span class="b3-selection-brief" id="b3-selection-brief" hidden></span>';
 // Retain the existing filter input for programmatic compatibility, but not in the visual toolbar.
 if(filter){filter.classList.add("b3-hidden-filter");filter.hidden=true;row.append(filter);}
 if(close){close.innerHTML=smallIcon("close");close.setAttribute("data-gw-tip-desc","收起属性表");close.setAttribute("aria-label","收起属性表");close.classList.add("b3-dock-x");row.querySelector(".b3-tabbar").append(close);
  // The original bottom-dock closes directly from its own bound listener.
  close.addEventListener("click",()=>{closeSmallPanels();host=null;},{once:true});}
 toolbar.replaceChildren(row);if(context){context.hidden=true;toolbar.append(context);}
 window.GWUI?.bind?.(row);
 const menu=document.createElement("section");menu.id="b3-table-menu";menu.className="b3-table-menu";menu.hidden=true;
 menu.innerHTML='<strong>切换当前属性表</strong><input id="b3-table-search" type="search" placeholder="输入表名立即筛选…" aria-label="搜索属性表"><div id="b3-menu-list"></div>';
 dock.append(menu);
 const more=document.createElement("section");more.id="b3-more-menu";more.className="b3-more-menu";more.hidden=true;more.setAttribute("role","menu");more.setAttribute("aria-label","属性表更多操作");dock.append(more);
 const floats=document.createElement("div");floats.className="b3-floats";
 for(const type of types){const node=document.createElement("section");node.id="b3-pop-"+type;node.className="b3-panel";node.hidden=true;floats.append(node);}dock.append(floats);
 $("b3-table-name").onclick=()=>showMenu(!menuOpen);
 $("b3-expand").onclick=()=>{
  const expanded=window.GeoWorkspaceBottom?.toggleExpanded?.();
  const button=$("b3-expand"),label=expanded?"还原属性表":"展开属性表";
  button.setAttribute("data-gw-tip-desc",label);button.setAttribute("aria-label",label);button.setAttribute("aria-pressed",String(expanded));
 };
 $("b3-fields").onclick=e=>fieldsMenu(e.currentTarget);
 $("b3-find").oninput=e=>a()?.findOnPage?.(e.target.value);
 $("b3-find").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();a()?.paintMatches?.(e.shiftKey?-1:1,true);}};
 $("b3-table-tabs").onclick=e=>{
  const close=e.target.closest("[data-close-table]");if(close){a()?.closeLayer?.(close.dataset.closeTable);update();return;}
  const tab=e.target.closest("[data-switch-table]");if(!tab)return;
  if(tab.getAttribute("aria-selected")==="true")return;
  const layer=a()?.available?.().find(item=>item.id===tab.dataset.switchTable);
  if(layer){a().openLayer(layer);row.querySelector('[aria-selected="true"]')?.focus({preventScroll:true});}
 };
 $("b3-table-tabs").onkeydown=e=>{
  if(e.key!=="ArrowLeft"&&e.key!=="ArrowRight")return;
  const tabs=[...e.currentTarget.querySelectorAll('[role="tab"]')],index=tabs.indexOf(e.target);
  if(index<0)return;e.preventDefault();tabs[(index+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length]?.click();
 };
 $("b3-table-search").oninput=menuResult;
 $("b3-menu-list").onclick=e=>{
  const close=e.target.closest("[data-close-table]");if(close){a()?.closeLayer?.(close.dataset.closeTable);menuResult();update();return;}
  const btn=e.target.closest("[data-layer]");if(!btn)return;
  const l=a()?.available?.().find(x=>x.id===btn.dataset.layer);if(l){a().openLayer(l);showMenu(false);update();}};
 for(const type of types){
  const trigger=$("b3-open-"+type);
  trigger.setAttribute("aria-controls","b3-pop-"+type);
  trigger.onclick=()=>showOne(type);
 }
 $("b3-more-trigger").onclick=()=>showMore(!moreOpen);
 more.addEventListener("click",e=>{
  const expanding=e.target.closest("[data-more-expand]");
  if(expanding){
   const submenu=expanding.nextElementSibling;
   const expanded=submenu.hidden;
   submenu.hidden=!expanded;expanding.setAttribute("aria-expanded",String(expanded));return;
  }
  const action=e.target.closest("[data-more-action]:not([disabled])");if(!action)return;
  const handler=moreHandlers.get(action.dataset.moreAction);
  if(typeof handler!=="function")return;
  showMore(false);
  void Promise.resolve().then(()=>handler({table:a()?.activeLayer?.(),selected:a()?.getSelected?.()||[],relId:action.dataset.relId||""})).catch(ex=>{
   window.GWDiagnostics?.emit("web.ui","WARNING","ATTRIBUTE_COMMAND_FAILED",ex.message);
   g()?.toast?.("属性表操作失败："+(ex.message||String(ex)),true);
  });
 });
 row.addEventListener("click",e=>{
  const scope=e.target.closest("[data-attr-scope]");
  if(scope)a()?.setRecordScope?.(scope.dataset.attrScope==="selected");
  const step=e.target.closest("[data-attr-find-step]");
  if(step)a()?.paintMatches?.(Number(step.dataset.attrFindStep),true);
 });
 floats.addEventListener("click",e=>{
  const close=e.target.closest("[data-close]"),pin=e.target.closest("[data-pin]");
  if(close){const type=close.dataset.close;panel[type].open=false;update();
   $("b3-open-"+type)?.focus({preventScroll:true});return;}
  if(pin){const obj=panel[pin.dataset.pin];obj.pin=obj.pin?null:current();update();}
 });
 floats.addEventListener("input",e=>{const input=e.target.closest("[data-query]");if(!input)return;const type=input.dataset.query;options(type,scope(type)).query=input.value;drawResults(type);});
 floats.addEventListener("change",e=>{const s=e.target.closest("[data-category]");if(!s)return;const type=s.dataset.category;options(type,scope(type)).category=s.value;drawResults(type);});
 if(!(a()?.listOpen?.().length)&&g()?.state?.layer)a()?.openLayer?.(g().state.layer);
 update();
 ensureMoreModules();
}
const MORE_ASSETS_VER="20261201-column-tools-v2";
const pendingModuleLoads=new Map();
function syncModuleHandlers(){
 const rel=window.GWTableRelations;
 if(rel){
  const relMap={
   add_join:()=>rel.openAddJoinDialog?.(),
   remove_join:()=>rel.openRemoveJoinDialog?.(),
   remove_all_joins:()=>rel.confirmRemoveAllJoins?.(),
   add_relate:()=>rel.openAddRelateDialog?.(),
   remove_relate:()=>rel.openRemoveRelateDialog?.(),
   remove_all_relates:()=>rel.confirmRemoveAllRelates?.(),
   select_related:()=>rel.selectRelatedRecords?.(),
   associated_data:()=>rel.openAssociatedData?.(),
   related_data_open:ctx=>rel.openAssociatedData?.(ctx?.relId||null)
  };
  for(const [k,fn] of Object.entries(relMap))if(!moreHandlers.has(k))moreHandlers.set(k,fn);
 }
 const tools=window.GWTableTools;
 if(tools){
  const toolsMap={
   find_replace:()=>tools.openFindReplace?.(),
   goto_row:()=>tools.openGotoRow?.(),
   print_table:()=>tools.openPrint?.(),
   export_table:()=>tools.openExport?.(false),
   export_selected:()=>tools.openExport?.(true)
  };
  for(const [k,fn] of Object.entries(toolsMap))if(!moreHandlers.has(k))moreHandlers.set(k,fn);
 }
}
function loadModuleOnce(file,isReady){
 if(isReady()){syncModuleHandlers();return Promise.resolve(true);}
 if(pendingModuleLoads.has(file))return pendingModuleLoads.get(file);
 const promise=new Promise(resolve=>{
  const s=document.createElement("script");
  s.src="/"+file+"?v="+MORE_ASSETS_VER;
  s.async=false;
  s.onload=()=>{syncModuleHandlers();if(moreOpen)renderMoreEntries();resolve(true);};
  s.onerror=()=>{pendingModuleLoads.delete(file);window.GWDiagnostics?.emit("web.ui","ERROR","ATTR_MORE_LOAD_FAILED","加载属性表功能脚本失败："+file);resolve(false);};
  document.head.append(s);
 });
 pendingModuleLoads.set(file,promise);
 return promise;
}
function ensureMoreModules(){
 syncModuleHandlers();
 if(!document.querySelector('link[href*="gw-table-tools.css"]')){
  const link=document.createElement("link");
  link.rel="stylesheet";link.href="/gw-table-tools.css?v="+MORE_ASSETS_VER;
  document.head.append(link);
 }
 if(!window.GWTableRelations)void loadModuleOnce("gw-table-relations.js",()=>!!window.GWTableRelations);
 if(!window.GWTableTools)void loadModuleOnce("gw-table-tools.js",()=>!!window.GWTableTools);
 if(!window.GWColumnTools)void loadModuleOnce("gw-table-column-tools.js",()=>!!window.GWColumnTools);
}
if(document.readyState==="loading"){
 document.addEventListener("DOMContentLoaded",()=>ensureMoreModules(),{once:true});
}else{
 setTimeout(()=>ensureMoreModules(),0);
}
document.addEventListener("gw:ui-ready",()=>ensureMoreModules());
const bottom=window.GeoWorkspaceBottom;
moreHandlers.set("copy_selected",()=>a().copySelected());
moreHandlers.set("field_alias",()=>a().setAliases(!a().fieldDisplay.alias));
moreHandlers.set("show_all_fields",()=>a().updateFieldDisplay(null));
moreHandlers.set("reset_field_order",()=>a().resetFieldOrder());
if(bottom){
 const oldOpen=bottom.open,oldClose=bottom.close;
 bottom.open=function(...args){const value=oldOpen.apply(this,args);build();return value;};
 bottom.close=function(...args){menuOpen=false;moreOpen=false;for(const t of types)panel[t].open=false;host=null;return oldClose.apply(this,args);};
}
document.addEventListener("pointerdown",e=>{
 if(menuOpen&&!e.target.closest("#b3-table-menu,#b3-table-name"))showMenu(false);
 if(moreOpen&&!e.target.closest("#b3-more-menu,#b3-more-trigger"))showMore(false);
 if(e.target.closest?.("#task-center-trigger,#task-center")){showMenu(false);showMore(false);closeSmallPanels();update();}
 // B3 small popovers are mutually exclusive; clicking outside dismisses the active unpinned panel.
 if(!inPopoverArea(e.target))hideUnpinned();
},true);
document.addEventListener("click",e=>{
 // Keyboard-driven and synthetic clicks do not always dispatch pointerdown.
 if(!inPopoverArea(e.target))hideUnpinned();
},true);
document.addEventListener("focusin",e=>{
 if(!inPopoverArea(e.target))hideUnpinned();
},true);
document.addEventListener("keydown",e=>{
 if(e.key!=="Escape")return;
 if(menuOpen){
  showMenu(false);$("b3-table-name")?.focus({preventScroll:true});
  e.stopImmediatePropagation();e.preventDefault();return;
 }
 if(moreOpen){
  showMore(false);$("b3-more-trigger")?.focus({preventScroll:true});
  e.stopImmediatePropagation();e.preventDefault();return;
 }
 if(types.some(t=>panel[t].open)){
  for(const type of types)panel[type].open=false;
  update();e.stopImmediatePropagation();e.preventDefault();
 }
},true);
function adoptEditorSnapshot(layer,snapshot,documentId){
 const scope=identity(layer,documentId);if(!scope)return;
 const changes=(snapshot.changes||[]).map(x=>({category:x.kind==="added"?"新增要素":x.kind==="deleted"?"删除要素":x.geometryChanged?"几何修改":"属性修改",fid:x.fid,field:(x.fields||[]).join("、"),description:x.kind==="deleted"?"删除草稿":x.kind==="added"?"新增草稿":(x.fields||[]).join("、")+(x.geometryChanged?" / 几何":""),status:"未保存源数据",time:"草稿",values:x.values||[]}));
 const operations=(snapshot.history||[]).map(x=>({category:historyCategory(x.label),description:x.label,
  status:x.label.startsWith("字段写回：")?"源数据已保存":"已确认",revision:x.revision,
  time:x.time?new Date(x.time*1000).toLocaleTimeString("zh-CN",{hour12:false}):"版本 "+x.revision}));
 const bucket=events.get(scope.key)||{};
 if(bucket.sessionId&&bucket.sessionId!==snapshot.session?.id){
  bucket.operations=[...(bucket.operations||[]),...(bucket.snapshotOperations||[])];
  for(const item of bucket.operations)item.revision=-1;
 }
 Object.assign(bucket,{snapshotChanges:changes,snapshotOperations:operations,sessionId:snapshot.session?.id,
  revision:snapshot.session?.revision??0,editPage:{offset:snapshot.offset||0,limit:snapshot.limit||200,total:snapshot.totalChanges||0,hasMore:!!snapshot.hasMore}});
 events.set(scope.key,bucket);if(scope.documentId===doc())update();
}
function historyCategory(label){
 if(label.startsWith("字段写回："))return "字段结构";
 if(/^(撤销|重做|冲突重基)/.test(label))return "撤销/重做";
 if(label.startsWith("保存"))return "阶段保存";
 if(label.startsWith("新增"))return "创建";
 if(label.startsWith("删除"))return "删除";
 if(label.startsWith("计算"))return "批量操作";
 return label.includes("属性")?"修改属性":"几何编辑";
}
function setFieldDrafts(layer,rows,documentId){
 const scope=identity(layer,documentId);if(!scope)return;
 const bucket=events.get(scope.key)||{changes:[],operations:[]};
 bucket.fieldDrafts=rows;events.set(scope.key,bucket);if(scope.documentId===doc())update();
}
function editorEnded(layer,documentId,{discard=false,closed=false,saved=false,revision}={}){
 const scope=identity(layer,documentId);if(!scope)return;
 const bucket=events.get(scope.key);
 if(bucket){bucket.snapshotChanges=[];bucket.editPage=null;}
 if(saved)add("operations",{...scope,category:"阶段保存",description:"要素修改已写入来源",status:"源数据已保存",revision});
 add("operations",{...scope,category:"结束编辑",description:discard?"已放弃要素草稿并结束编辑":"已结束当前图层编辑",revision});
 if(closed){
  const ended=events.get(scope.key);
  ended.operations=source("operations",scope).slice(0,2500).map(item=>({...item,revision:-1}));
  ended.snapshotOperations=[];ended.sessionId=null;ended.revision=0;
 }
}
window.GWB3TableUI=Object.freeze({adoptEditorSnapshot,setFieldDrafts,editorEnded,update,updateFieldManagement,recordChange:e=>add("changes",e),recordOperation:e=>add("operations",e),recordLayerOperation:(layer,event,documentId)=>add("operations",{...identity(layer,documentId),...event}),currentTable:current,
 counts:()=>Object.fromEntries(types.map(t=>[t,source(t,scope(t)).length])),filter:(t,c,q)=>{if(!types.includes(t))return [];const x=options(t,scope(t));x.category=c||"全部分类";x.query=q||"";return filtered(t,scope(t));}});
 window.GWB3TableMenu=Object.freeze({registerAction:(id,handler)=>{
  const known=id==="related_data_open"||moreCatalog.some(x=>x.id===id||(Array.isArray(x.children)&&x.children.some(y=>y.id===id)));
  if(!known||typeof handler!=="function")return false;
  moreHandlers.set(id,handler);if(moreOpen)renderMoreEntries();return true;
 },registered:()=>[...moreHandlers.keys()],catalog:()=>moreCatalog.filter(x=>x.name).map(x=>x.name)});
})();
