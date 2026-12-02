/* ZEROGIS Map V5: unified explorer annotation and measurement page.
 * Owned by MAP: no modifications to GIS data or edit-layer selection. */
(()=>{"use strict";
 const doc=()=>window.GWDocuments,anno=()=>window.GWMapAnnotations;
 const st=()=>window.GeoWorkspace?.state;
 const iconDefs=Object.freeze([
  {id:"pin",name:"默认位置",category:"通用",paths:'<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>'},
  {id:"check",name:"核查完成",category:"核查",paths:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'},
  {id:"alert",name:"待处理问题",category:"问题",paths:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>'},
  {id:"flag",name:"核查位置",category:"核查",paths:'<path d="M5 22V3m0 1c5-3 9 3 14 0v12c-5 3-9-3-14 0"/>'},
  {id:"flask",name:"现场采样",category:"采样",paths:'<path d="M9 3h6m-5 0v7L4 20h16l-6-10V3M7 16h10"/>'},
  {id:"device",name:"设备设施",category:"设备",paths:'<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 22h8M12 18v4"/>'},
  {id:"shield",name:"风险防护",category:"风险",paths:'<path d="m12 2 9 4v6c0 5-4 8-9 10-5-2-9-5-9-10V6Z"/><path d="m9 12 2 2 4-4"/>'},
  {id:"pulse",name:"监测点位",category:"监测",paths:'<path d="M2 12h5l3-7 4 14 3-7h5"/>'},
  {id:"user",name:"人员位置",category:"人员",paths:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2"/>'},
  {id:"car",name:"车辆位置",category:"车辆",paths:'<path d="m5 16 2-9h10l2 9M4 11h16v8H4zM7 19v2m10-2v2M7 15h.01M17 15h.01"/>'},
  {id:"camera",name:"拍照记录",category:"拍照",paths:'<path d="M4 7h4l2-3h4l2 3h4v13H4Z"/><circle cx="12" cy="13" r="4"/>'},
  {id:"warning",name:"危险警示",category:"警示",paths:'<path d="m12 3 10 18H2Z"/><path d="M12 9v5m0 3h.01"/>'}
 ]);
 const byId=new Map(iconDefs.map(x=>[x.id,x])),categories=[...new Set(iconDefs.map(x=>x.category))];
 const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const validIcon=id=>byId.has(id);
 function iconSVG(id){
  const data=byId.get(id)||iconDefs[0];
  return '<svg class="gw-v5-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+data.paths+"</svg>";
 }
   const model={
   combined:{query:"",category:"all",focus:null,confirm:false,page:1},
  markers:{query:"",category:"all",checked:new Set(),focus:null,editing:false,draftIcon:null,confirm:false,page:1},
  results:{query:"",category:"all",checked:new Set(),focus:null,editing:false,confirm:false,page:1}
 };
 let lastDocId=null,menu=null,editor=null;
 const PAGE_SIZE=20;
 function syncDoc(){
  const next=doc()?.activeId||null;
  if(lastDocId!==next){
   lastDocId=next;closeEditor();model.combined.focus=null;model.combined.confirm=false;model.combined.page=1;for(const entry of [model.markers,model.results]){
     entry.checked.clear();entry.focus=null;entry.editing=false;entry.confirm=false;entry.page=1;
    }
   anno()?.selectResults?.([],"replace");
  }
 }
 function data(type){return type==="markers"?(doc()?.markers||[]):(anno()?.results||[]);}
 function label(type){return type==="markers"?"位置标记":"量测标记";}
   const keyOf=(type,id)=>type+":"+id;
  const entries=()=>["markers","results"].flatMap(type=>data(type).map(item=>({type,item,key:keyOf(type,item.id)})));
  const checkedCount=()=>model.markers.checked.size+model.results.checked.size;
  function filteredEntries(){
   const query=model.combined.query.trim().toLocaleLowerCase(),category=model.combined.category;
   return entries().filter(({type,item})=>{
    if(category==="markers"&&type!=="markers"||category==="results"&&type!=="results")return false;
    if(["distance","area"].includes(category)&&(type!=="results"||item.type!==category))return false;
    if(category.startsWith("marker:")&&(type!=="markers"||(byId.get(item.icon_id)?.category||"通用")!==category.slice(7)))return false;
    if(!query)return true;
    const terms=type==="markers"?[item.name,item.note,"位置标记",byId.get(item.icon_id)?.name,...(item.coordinates||[])]:
     [item.name,item.type==="distance"?"距离":"面积",Number(item.value).toFixed(2),item.unit];
    return terms.some(value=>String(value??"").toLocaleLowerCase().includes(query));
   });
  }
  function prune(){
   for(const type of ["markers","results"]){
    const valid=new Set(data(type).map(x=>x.id));
    for(const id of model[type].checked)if(!valid.has(id))model[type].checked.delete(id);
    if(model[type].focus&&!valid.has(model[type].focus))model[type].focus=null;
   }
   if(model.combined.focus&&!entries().some(x=>x.key===model.combined.focus))model.combined.focus=null;
  }
  function focusEntry(){
   return entries().find(x=>x.key===model.combined.focus)||null;
  }
  function setFocus(type,id){
   model.combined.focus=id?keyOf(type,id):null;
   for(const kind of ["markers","results"])model[kind].focus=kind===type?id:null;
  }
  function currentType(){return st()?.leftTab==="markers"?"combined":null;}
  function ensureDock(){
   window.GeoWorkspace?.togglePanel?.("left",false);
   if(window.GeoWorkspace?.leftTab)window.GeoWorkspace.leftTab("markers");
   else{
    if(st())st().leftTab="markers";
    document.querySelectorAll("[data-lefttab]").forEach(b=>b.classList.toggle("active",b.dataset.lefttab==="markers"));
    for(const name of ["layers","markers","catalog","toolbox"]){const node=document.getElementById("left-"+name);if(node)node.hidden=name!=="markers";}
   }
  }
  function open(type="combined",id=null,editing=false){
   if(!["markers","results","combined"].includes(type))return false;
   syncDoc();ensureDock();
   if(id&&type!=="combined"){
    const found=data(type).some(item=>item.id===id);if(!found){render();return false;}
    setFocus(type,id);
    let index=filteredEntries().findIndex(x=>x.key===keyOf(type,id));
    if(index<0){model.combined.category="all";model.combined.query="";index=filteredEntries().findIndex(x=>x.key===keyOf(type,id));}
    model.combined.page=Math.floor(index/PAGE_SIZE)+1;
   }
   render();
   if(id&&editing)openEditor(type,id);
   return true;
  }
  function openDetails(type,id,editing=false){return open(type,id,editing);}
  function panelHeader(){
   const entry=model.combined,all=entries(),qty=all.length;
   const options=[["all","全部标记"],["markers","位置标记"],["results","全部量测"],["distance","距离"],["area","面积"]];
   const choices=options.map(([id,name])=>'<option value="'+id+'"'+(entry.category===id?' selected':'')+'>'+name+'</option>').join("")+
    '<optgroup label="位置标记分类">'+categories.map(c=>'<option value="marker:'+esc(c)+'"'+(entry.category==="marker:"+c?' selected':'')+'>'+esc(c)+'</option>').join("")+'</optgroup>';
   const counts=all.reduce((out,x)=>{out[x.type==="markers"?"markers":x.item.type]++;return out;},{markers:0,distance:0,area:0});
   return '<section class="gw-v5-pane gw-v5-combined" data-v5-type="combined" aria-label="标记面板">'+
    '<div class="gw-v5-headline"><b>标记</b><small>当前地图 '+qty+' 项</small></div>'+
    '<div class="gw-v5-overview">位置 '+counts.markers+' · 距离 '+counts.distance+' · 面积 '+counts.area+'</div>'+
    '<div class="gw-v5-filter"><label>分类<select data-v5-category aria-label="标记分类">'+choices+'</select></label>'+
    '<label>查询<input type="search" data-v5-query autocomplete="off" maxlength="100" value="'+esc(entry.query)+'" placeholder="名称、备注、坐标或数值" aria-label="搜索标记"/></label></div>'+
    '<div class="gw-v5-toolbar"><button data-v5-action="select-all" type="button">全选筛选结果</button><button data-v5-action="invert" type="button">反选</button>'+
    '<button data-v5-action="delete-checked" type="button"'+(checkedCount()?'':' disabled')+'>删除所选 ('+checkedCount()+')</button></div>'+
    (entry.confirm?'<div class="gw-v5-confirm" role="alert"><b>确定删除所选 '+checkedCount()+' 项？</b><button data-v5-action="confirm-delete" type="button">确认删除</button><button data-v5-action="cancel-delete" type="button">取消</button></div>':"")+
    '<div class="gw-v5-meta"></div><div data-v5-cards class="gw-v5-cards" role="list" aria-label="标记列表"></div>'+
    '<nav class="gw-v5-pagebar" data-v5-page aria-label="标记分页"></nav><div class="gw-v5-summary" data-v5-detail></div></section>';
  }
function card(type,item){
  const entry=model[type],checked=entry.checked.has(item.id),focus=entry.focus===item.id;
  const icon=type==="markers"?iconSVG(item.icon_id):iconSVG(item.type==="distance"?"pin":"flag");
  const summary=type==="markers"
   ?(item.note||Number(item.coordinates?.[0]||0).toFixed(5)+", "+Number(item.coordinates?.[1]||0).toFixed(5))
   :(item.type==="distance"?"距离":"面积")+" "+Number(item.value).toFixed(2)+" "+esc(item.unit);
  return '<article class="gw-v5-card'+(focus?" gw-v5-card-focus":"")+'" data-v5-kind="'+type+'" data-v5-id="'+esc(item.id)+'">'+
   '<input type="checkbox" data-v5-check aria-label="选择 '+esc(item.name)+'"'+(checked?" checked":"")+'/>'+
   '<button type="button" class="gw-v5-card-main" data-v5-action="detail"><span class="gw-v5-card-symbol" style="--gw-v5-color:'+esc(item.color)+'">'+icon+'</span>'+
   '<span class="gw-v5-card-copy"><b title="'+esc(item.name)+'">'+esc(item.name)+'</b><small>'+esc(summary)+'</small></span></button>'+
   '<button type="button" class="gw-v5-card-mini" data-v5-action="locate" title="定位">定位</button>'+
   '<button type="button" class="gw-v5-card-mini" data-v5-action="toggle" title="'+(item.visible?"隐藏":"显示")+'">'+(item.visible?"隐藏":"显示")+'</button>'+
    '<button type="button" class="gw-v5-card-mini" data-v5-action="edit" title="独立窗口编辑">编辑</button></article>';
 }
   function repaintCards(){
   const host=document.querySelector("#left-markers [data-v5-cards]");if(!host)return;
   prune();const list=filteredEntries(),total=Math.max(1,Math.ceil(list.length/PAGE_SIZE)),m=model.combined;
   m.page=Math.max(1,Math.min(Number(m.page)||1,total));
   const shown=list.slice((m.page-1)*PAGE_SIZE,m.page*PAGE_SIZE);
   host.innerHTML=shown.map(({type,item})=>card(type,item)).join("")||'<p class="gw-v5-empty">暂无符合条件的标记。</p>';
   const bar=document.querySelector("#left-markers [data-v5-page]");
   if(bar)bar.innerHTML='<button type="button" data-v5-action="page-prev"'+(m.page===1?' disabled':'')+'>上一页</button><span aria-live="polite">第 '+m.page+' / '+total+' 页</span><button type="button" data-v5-action="page-next"'+(m.page===total?' disabled':'')+'>下一页</button>';
   const meta=document.querySelector("#left-markers .gw-v5-meta");
   if(meta)meta.textContent="筛选 "+list.length+" 项 · 本页 "+shown.length+" 项 · 已选 "+checkedCount()+" 项";
   const del=document.querySelector('#left-markers [data-v5-action="delete-checked"]');
   if(del){del.disabled=!checkedCount();del.textContent="删除所选 ("+checkedCount()+")";}
   if(!m.confirm)document.querySelector("#left-markers .gw-v5-confirm")?.remove();
   window.GWUI?.bind?.(document.getElementById("left-markers"));
  }
function detail(){return "";}
  function repaintDetail(){
   const host=document.querySelector("#left-markers [data-v5-detail]");
   if(host)host.innerHTML="";
  }
function editBody(type,item){
  if(type==="markers"){
   const options=iconDefs.map(info=>'<button type="button" data-v5-edit-icon="'+info.id+
    '" class="gw-v5-icon-option'+(info.id===(item.icon_id||"pin")?" selected":"")+
    '" aria-pressed="'+(info.id===(item.icon_id||"pin")?'true':'false')+'">'+
    iconSVG(info.id)+'<span>'+esc(info.name)+'</span></button>').join("");
   return '<label>名称<input data-v5-edit-field="name" maxlength="65" required value="'+esc(item.name)+'"/></label>'+
    '<label>备注<textarea data-v5-edit-field="note" maxlength="500" rows="4">'+esc(item.note)+'</textarea></label>'+
    '<div class="gw-v51-dialog-grid"><label>颜色<input type="color" data-v5-edit-field="color" value="'+esc(item.color)+'"/></label>'+
    '<label>名称显示<select data-v5-edit-field="label_mode">'+
    '<option value="auto"'+(item.label_mode==="auto"?' selected':'')+'>自动（近距离显示）</option>'+
    '<option value="always"'+(item.label_mode==="always"?' selected':'')+'>始终优先显示</option>'+
    '<option value="hidden"'+(item.label_mode==="hidden"?' selected':'')+'>仅图标</option></select></label></div>'+
    '<div class="gw-v5-icon-caption">标记图标 · 12 种</div>'+
    '<div class="gw-v5-icon-library" data-v5-edit-icons role="group" aria-label="选择标记图标">'+options+'</div>'+
    '<p class="gw-v51-dialog-note">纬度 '+Number(item.coordinates[0]).toFixed(6)+
    ' · 经度 '+Number(item.coordinates[1]).toFixed(6)+'（坐标不可编辑）</p>';
  }
  return '<label>成果名称<input data-v5-edit-field="name" maxlength="65" required value="'+esc(item.name)+'"/></label>'+
   '<label>线条/范围颜色<input data-v5-edit-field="color" type="color" value="'+esc(item.color)+'"/></label>'+
   (item.type==="distance"?'<div class="gw-v51-dialog-grid">'+
      '<label>线型<select data-v5-edit-field="line_style">'+
      '<option value="solid"'+(item.line_style==="solid"?' selected':'')+'>实线</option>'+
      '<option value="dash"'+(item.line_style==="dash"?' selected':'')+'>虚线</option>'+
      '<option value="dot"'+(item.line_style==="dot"?' selected':'')+'>点线</option></select></label>'+
      '<label>线宽（1–8 像素）<input type="number" min="1" max="8" step="0.5" data-v5-edit-field="line_width" value="'+Number(item.line_width||3.3)+'"/></label></div>'+
      '<div class="gw-v52-line-preview" aria-label="距离线样式预览"></div>':'')+
   '<p class="gw-v51-dialog-note">量测结果：'+Number(item.value).toFixed(2)+' '+esc(item.unit)+
   ' · 已保留 '+item.points.length+' 个坐标点，数值及几何不允许在此修改。</p>';
 }
 function closeEditor(){
  if(!editor)return;
  const old=editor;editor=null;
  old.overlay.remove();window.GWInteraction?.dialogClosed?.();
  // Focus returns to the same unified explorer list. The paging/filter/selection model is untouched.
  const back=[...document.querySelectorAll('#left-markers [data-v5-kind]')].find(row=>row.dataset.v5Kind===old.type&&row.dataset.v5Id===old.id)?.querySelector('[data-v5-action="edit"]');
  back?.focus?.({preventScroll:true});
 }
 function openEditor(type,id){
  if(type!=="markers"&&type!=="results")return false;
  const item=data(type).find(x=>x.id===id);
  if(!item)return false;
  closeEditor();
  const blockers=[...document.querySelectorAll(".gw-backdrop,.gw-wait-backdrop")].filter(n=>n.isConnected!==false && !n.hidden &&
     (typeof n.getClientRects!=="function" || n.getClientRects().length>0));
  if(blockers.length){
   window.GeoWorkspace?.toast?.("请先关闭当前弹出窗口，再进行编辑",true);
   return false;
  }
  const node=document.createElement("div");
  node.className="gw-backdrop gw-v51-dialog-backdrop";
  const title=type==="markers"?"编辑位置标记":"编辑量测标记";
  node.innerHTML='<section class="gw-dialog gw-v51-dialog" role="dialog" aria-modal="true" aria-label="'+title+'">'+
   '<header class="gw-dialog-head"><div><span class="gw-mini-label">ZEROGIS / MAP</span><h3>'+title+'</h3></div>'+
   '<button type="button" class="gw-x" data-v51-close aria-label="关闭">✕</button></header>'+
   '<div class="gw-dialog-body"><form data-v51-form class="gw-v51-form">'+editBody(type,item)+'</form></div>'+
   '<footer class="gw-dialog-foot"><button type="button" class="gw-btn" data-v51-close>取消</button>'+
   '<button type="button" class="gw-btn gw-primary" data-v51-save>保存</button></footer></section>';
  document.body.append(node);
  editor={type,id,docId:doc()?.activeId,icon:item.icon_id||"pin",overlay:node};
  node.addEventListener("pointerdown",e=>{if(e.target===node)closeEditor();});
  node.addEventListener("click",e=>{
   if(e.target.closest("[data-v51-close]")){closeEditor();return;}
   const icon=e.target.closest("[data-v5-edit-icon]");
   if(icon){editor.icon=icon.dataset.v5EditIcon;
    node.querySelectorAll("[data-v5-edit-icon]").forEach(b=>{
     const selected=b===icon;b.classList.toggle("selected",selected);b.setAttribute("aria-pressed",String(selected));});
    return;
   }
   if(e.target.closest("[data-v51-save]"))saveEditor();
  });
  node.addEventListener("input",()=>stylePreview(node));
  node.addEventListener("change",()=>stylePreview(node));
  stylePreview(node);
  node.addEventListener("keydown",e=>{
   if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation?.();closeEditor();}
   if(e.key==="Enter"&&e.target?.tagName!=="TEXTAREA"){e.preventDefault();saveEditor();}
  },true);
  window.GWInteraction?.dialogOpened?.("mapV51Annotation");
  node.querySelector('[data-v5-edit-field="name"]')?.focus?.();
  return true;
 }
 function stylePreview(modal){
   const line=modal.querySelector(".gw-v52-line-preview");if(!line)return;
   const read=name=>modal.querySelector('[data-v5-edit-field="'+name+'"]')?.value;
   const width=Math.min(8,Math.max(1,Number(read("line_width"))||3.3));
   line.style.borderTopWidth=width+"px";
   line.style.borderTopColor=read("color")||"#2384ba";
   line.style.borderTopStyle=read("line_style")==="dot"?"dotted":read("line_style")==="dash"?"dashed":"solid";
  }
  function saveEditor(){
  const current=editor;
  if(!current)return false;
  if(doc()?.activeId!==current.docId){closeEditor();return false;}
  const item=data(current.type).find(x=>x.id===current.id);
  if(!item){closeEditor();return false;}
  const form=current.overlay;
  const value=name=>form.querySelector('[data-v5-edit-field="'+name+'"]')?.value;
  const name=String(value("name")||"").trim();
  if(!name||name.length>65||/[ -]/.test(name)){
   window.GeoWorkspace?.toast?.("请填写1-65字的有效名称",true);return false;
  }
  const patch=current.type==="markers"?
   {name,note:value("note")||"",color:value("color")||item.color,
     label_mode:value("label_mode")||"auto",icon_id:current.icon}:
   {name,color:value("color")||item.color,
      ...(item.type==="distance"?{line_style:value("line_style")||"solid",line_width:Number(value("line_width"))}:{} )};
  const ok=current.type==="markers"?
   doc()?.updateMarker?.(current.id,patch):anno()?.updateResult?.(current.id,patch);
  if(!ok){window.GeoWorkspace?.toast?.("保存失败，请检查输入内容",true);return false;}
  closeEditor();refresh();return true;
 }
   let batching=false;
  function render(){
   if(!currentType())return false;
   syncDoc();prune();const host=document.getElementById("left-markers");if(!host)return false;
   host.innerHTML=panelHeader();repaintCards();repaintDetail();
   window.GWUI?.bind?.(host);return true;
  }
  function refresh(){if(!batching&&currentType())render();}
  function deleteItems(type,ids){
   const valid=new Set(data(type).map(x=>x.id)),actual=ids.filter(id=>valid.has(id));
   if(editor?.type===type&&actual.includes(editor.id))closeEditor();
   const count=type==="markers"?(doc()?.deleteMarkers?.(actual)||0):(anno()?.deleteResults?.(actual)||0);
   for(const id of ids)model[type].checked.delete(id);
   if(ids.includes(model[type].focus))model[type].focus=null;
   model[type].confirm=false;model.combined.confirm=false;prune();refresh();
   if(count&&!batching)window.GeoWorkspace?.toast?.("已删除 "+count+" 项"+label(type));
   return count;
  }
  function deleteChecked(){
   const ids={markers:[...model.markers.checked],results:[...model.results.checked]};
   let count=0;batching=true;
   try{for(const type of ["markers","results"])count+=deleteItems(type,ids[type]);}
   finally{batching=false;model.combined.confirm=false;prune();refresh();}
   if(count)window.GeoWorkspace?.toast?.("已删除 "+count+" 项标记");
  }
  function updateChecked(type,id,on){
   if(on)model[type].checked.add(id);else model[type].checked.delete(id);
   model.combined.confirm=false;
   if(type==="results")anno()?.selectResults?.([...model.results.checked],"replace");
   repaintCards();
  }
  function targetEntry(target){
   const row=target.closest("[data-v5-kind]"),type=row?.dataset.v5Kind,id=row?.dataset.v5Id;
   if(type&&id)return {type,id};
   const focused=focusEntry();return focused?{type:focused.type,id:focused.item.id}:null;
  }
  function onClick(e){
   const pane=e.target.closest('[data-v5-type="combined"]');if(!pane)return;
   const button=e.target.closest("[data-v5-action]");if(!button||button.disabled)return;
   const action=button.dataset.v5Action,m=model.combined,target=targetEntry(button);
   if(["detail","locate","toggle","edit","delete-one"].includes(action)){
    if(!target)return;const {type,id}=target,item=data(type).find(x=>x.id===id);if(!item)return;
    if(action==="detail"){
     setFocus(type,id);if(type==="results")anno()?.selectResults?.([id],"replace");repaintCards();repaintDetail();return;
    }
    if(action==="locate"){type==="markers"?doc()?.goMarker?.(id):anno()?.goResult?.(id);return;}
    if(action==="toggle"){type==="markers"?doc()?.updateMarker?.(id,{visible:!item.visible}):anno()?.updateResult?.(id,{visible:!item.visible});refresh();return;}
    if(action==="edit"){setFocus(type,id);openEditor(type,id);return;}
    if(action==="delete-one"){deleteItems(type,[id]);return;}
   }
   if(action==="close-detail"){setFocus(null,null);repaintCards();repaintDetail();return;}
   if(action==="page-prev"||action==="page-next"){
    m.page+=action==="page-prev"?-1:1;const cards=pane.querySelector("[data-v5-cards]");if(cards)cards.scrollTop=0;repaintCards();return;
   }
   if(action==="select-all"||action==="invert"){
    for(const {type,item} of filteredEntries()){
     const checked=model[type].checked;
     if(action==="invert"&&checked.has(item.id))checked.delete(item.id);else checked.add(item.id);
    }
    m.confirm=false;anno()?.selectResults?.([...model.results.checked],"replace");render();return;
   }
   if(action==="delete-checked"){if(checkedCount()){m.confirm=true;render();}return;}
   if(action==="cancel-delete"){m.confirm=false;render();return;}
   if(action==="confirm-delete"){deleteChecked();return;}
  }
  function onInput(e){
   const input=e.target.closest("[data-v5-query]");if(!input)return;
   model.combined.query=input.value;model.combined.page=1;model.combined.confirm=false;repaintCards();
  }
  function onChange(e){
   const check=e.target.closest("[data-v5-check]");
   if(check){const target=targetEntry(check);if(target)updateChecked(target.type,target.id,check.checked);return;}
   const category=e.target.closest("[data-v5-category]");
   if(category){model.combined.category=category.value;model.combined.page=1;model.combined.confirm=false;render();}
  }
function clearResultSelection(){
    model.results.checked.clear();model.results.focus=null;model.results.confirm=false;
     if(model.combined.focus?.startsWith("results:"))setFocus(null,null);
    refresh();
  }
  function onDocumentChanged(){syncDoc();refresh();}
 function isEditingTarget(target){
  return !!target?.closest?.("input,textarea,select,[contenteditable],[role=textbox],.gw-dialog,.gw-backdrop,.gw-file-dialog,.gw-control-dialog,.modal-box");
 }
 function canMapDelete(e){
  if(isEditingTarget(e.target)||document.querySelector(".gw-backdrop,.gw-dialog,#modal-scrim:not([hidden])"))return false;
  const mode=window.GWSystem?.mode;
  return !mode||["pan","navpan","select"].includes(mode);
 }
 function closestResult(e){
  const raw=st()?.map?.raw;
  if(!raw||!raw.project)return null;
  const direct=e.target?.closest?.("[data-v5-result-id]");
  if(direct){const found=anno()?.results?.find(r=>r.id===direct.dataset.v5ResultId);if(found)return found;}
  const canvas=raw.getCanvas?.()||raw.getContainer?.();
  if(!canvas?.getBoundingClientRect)return null;
  const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
  const dot=(p,q)=>p.x*q.x+p.y*q.y;
  let best=null,bestDistance=11;
  for(const result of anno()?.results||[]){
   if(!result.visible)continue;
   const pts=result.points.map(p=>raw.project([p[1],p[0]]));
   if(result.type==="area")pts.push(pts[0]);
   for(let i=1;i<pts.length;i++){
    const a=pts[i-1],b=pts[i],dx=b.x-a.x,dy=b.y-a.y,den=dx*dx+dy*dy;
    const t=den?Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/den)):0;
    const distance=Math.hypot(x-a.x-t*dx,y-a.y-t*dy);
    if(distance<bestDistance){bestDistance=distance;best=result;}
   }
  }
  return best;
 }
 function openContextMenu(e,item){
  menu?.remove();
  const m=document.createElement("div");m.className="gw-v5-context";m.setAttribute("role","menu");
  const title=document.createElement("b");title.textContent=item.name;m.append(title);
  const remove=document.createElement("button");remove.type="button";remove.textContent="删除此成果";
  remove.addEventListener("click",()=>{
   anno()?.deleteResult?.(item.id);anno()?.selectResults?.([],"replace");menu?.remove();menu=null;refresh();
  });
  m.append(remove);document.body.append(m);menu=m;
  m.style.left=Math.max(6,Math.min(e.clientX,(window.innerWidth||1400)-210))+"px";
  m.style.top=Math.max(6,Math.min(e.clientY,(window.innerHeight||900)-100))+"px";
 }
 function onRightClick(e){
  if(!e.target?.closest?.("#map-stage")||isEditingTarget(e.target))return;
  const item=closestResult(e);if(!item)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation?.();
  anno()?.selectResults?.([item.id],"replace");
  model.results.checked.clear();model.results.checked.add(item.id);
  openContextMenu(e,item);
 }
 function onMapClick(e){
  if(menu){menu.remove();menu=null;}
  if(!e.target?.closest?.("#map-stage")||isEditingTarget(e.target))return;
  if(e.target.closest?.(".gw-map-pin-button,.gw-measure-result-tag"))return;
  if(!canMapDelete(e))return;
  const target=closestResult(e);
  if(!target)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation?.();
  anno()?.selectResults?.([target.id],"replace");
  model.results.checked.clear();model.results.checked.add(target.id);
  refresh();
 }
 function onKeyDown(e){
  if(e.key==="Escape"&&menu){menu.remove();menu=null;return;}
  if(e.key!=="Delete"||!canMapDelete(e))return;
  const selection=anno()?.selectedResults||[];
  if(!selection.length)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation?.();
  anno()?.deleteResults?.(selection);
  model.results.checked.clear();model.results.focus=null;refresh();
 }
function captureEditClick(e){
   const button=e.target?.closest?.('#left-markers [data-v5-action="edit"]');if(!button)return;
   const target=targetEntry(button);if(!target)return;
   e.preventDefault();e.stopPropagation();e.stopImmediatePropagation?.();
   setFocus(target.type,target.id);
   if(!openEditor(target.type,target.id))window.GeoWorkspace?.toast?.("无法打开编辑窗口，请关闭其他弹窗后重试",true);
  }
function init(){
   const host=document.getElementById("left-markers");
  if(!host)return;
  host.addEventListener("click",onClick);
   document.addEventListener("click",captureEditClick,true);
  host.addEventListener("input",onInput);
  host.addEventListener("change",onChange);
  document.addEventListener("contextmenu",onRightClick,true);
  document.addEventListener("click",onMapClick,true);
  document.addEventListener("keydown",onKeyDown,true);
 }
 window.GWMapV5=Object.freeze({iconDefs,iconSVG,validIcon,open,openDetails,render,refresh,onDocumentChanged,clearResultSelection,
  openEditor,closeEditor,get PAGE_SIZE(){return PAGE_SIZE;},get editorOpen(){return Boolean(editor);},
  closestResult,deleteItems,get state(){return model;}});
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});
 else init();
})();