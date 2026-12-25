/* Field workbench. The editor session owns source writes; the project owns display settings. */
(()=>{
"use strict";
const drafts=new WeakMap();
const tr=Object.freeze({String:"文本",Integer:"32 位整数",Integer64:"64 位整数",Real:"小数",Date:"日期",DateTime:"日期时间",Time:"时间"});
const some=(list,value)=>list?.includes(value);
const text=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const footprint=schema=>JSON.stringify(schema.map(({name,type,width,precision,nullable})=>[name,type,width,precision,nullable]));
const physicalName=row=>row.meta&&row.name===row.meta.name?row.name:row.name.trim();
const layout=`<p class="gw-field-source"></p><div class="gw-field-workbench">
 <section class="gw-field-list" aria-label="字段列表">
  <div class="gw-field-toolbar" role="toolbar" aria-label="字段操作">
   <button type="button" class="gw-btn" data-action="add">＋ 新增字段</button>
   <button type="button" class="gw-btn" data-action="delete">删除选中字段</button>
   <button type="button" class="gw-btn" data-action="restore">还原所选</button>
   <input data-filter type="search" placeholder="搜索字段名或别名" aria-label="搜索字段名或别名">
  </div>
  <div class="gw-field-grid" tabindex="0" aria-label="字段表滚动区域">
   <table class="data-table" aria-label="字段清单"><thead><tr>
    <th scope="col" aria-sort="none"><button type="button" class="gw-field-sort" data-action="sort">字段名 <span aria-hidden="true">↕</span></button></th>
    <th scope="col">显示别名</th><th scope="col">类型</th><th scope="col">长度</th><th scope="col">小数位</th>
    <th scope="col">可空</th><th scope="col">显示</th><th scope="col">状态</th>
   </tr></thead><tbody data-fields></tbody></table>
  </div>
  <p class="gw-field-count"></p>
 </section>
 <section class="gw-field-details" aria-label="所选字段属性">
  <header><strong data-selected-name></strong><p data-selected-state></p></header>
  <div class="gw-field-toolbar" role="group" aria-label="字段属性范围">
   <button type="button" class="gw-btn" data-scope="schema" aria-pressed="true">数据源结构</button>
   <button type="button" class="gw-btn" data-scope="display" aria-pressed="false">图层显示</button>
  </div>
  <div class="gw-editor-fields" data-properties></div>
 </section>
</div><div class="gw-field-summary" aria-live="polite"><strong data-pending></strong><div data-field-status></div></div>`;

function displayValues(option={}){
 return {alias:option.alias||"",hidden:option.hidden===true,readonly:option.readonly===true,decimals:option.decimals??""};
}
function fieldRow(id,meta,layer,option){
 const display=displayValues(option);
 const alias=meta.alias||layer.fieldAliases?.[meta.name];
 return {id,meta,name:meta.name,type:meta.type,width:meta.width||0,precision:meta.precision||0,
  nullable:meta.nullable!==false,defaultValue:meta.default||"",useDefault:false,removed:false,
  baseDisplay:display,display:{...display},sourceAlias:typeof alias==="string"?alias:""};
}
function initialState(layer,session){
 const config=layer.fieldPresentation||{order:[],fields:[]};
 const options=new Map(config.fields.map(field=>[field.name,field]));
 const rows=session.schema.map((field,id)=>fieldRow(id+1,field,layer,options.get(field.name)));
 const byName=new Map(rows.map(field=>[field.name,field.id]));
 // Keep the provider's field order as the fallback for fields omitted by the project.
 const order=[...config.order.map(name=>byName.get(name)).filter(Boolean)];
 for(const field of rows)if(!order.includes(field.id))order.push(field.id);
 return {sessionId:session.id,signature:footprint(session.schema),rows,order,initialOrder:order.slice(),
  selected:rows[0]?.id,serial:rows.length};
}
function sourceProtected(row,info){
 const field=row.meta;
 return field&&(field.readonly||field.primary||field.generated||field.domain||
  field.name===info.fidColumn||info.driver==="GeoJSON"&&field.name.toLowerCase()==="id");
}
function canRemove(row,info){
 if(row.removed||sourceProtected(row,info))return false;
 if(!row.meta)return true;
 const field=row.meta;
 return some(info.fieldActions,"delete")&&!field.unique&&
  (field.nullable!==false&&!field.default||["CSV","MapInfo File"].includes(info.driver)&&field.type==="String");
}
function wantedSource(row){
 return !row.meta||row.removed||row.name!==row.meta.name||row.width!==(row.meta.width||0);
}
function editedDisplay(row){return JSON.stringify(row.display)!==JSON.stringify(row.baseDisplay);}
function hasDraft(draft){
 return Boolean(draft&&(draft.rows.some(row=>wantedSource(row)||editedDisplay(row))||
  draft.order.some((id,index)=>draft.initialOrder[index]!==id)));
}
function describeDraft(draft){
 const result=new Map();
 const add=(key,category,field,description,before,after)=>result.set(key,{category,field,description,
  status:category==="字段结构"?"未保存源数据":"未应用到工程",time:"草稿",
  values:before===undefined?[]:[{field:description,before,after}]});
 const displayLabels={alias:"显示别名",hidden:"可见性",readonly:"项目内只读",decimals:"显示小数位"};
 const value=(key,v)=>key==="hidden"?(v?"隐藏":"显示"):key==="readonly"?(v?"只读":"可编辑"):v===""?"默认":String(v);
 for(const row of draft.rows){
  const name=physicalName(row)||"未命名字段";
  const schema=(key,description,before,after)=>add(row.id+":"+key,"字段结构",name,description,before,after);
  const presentation=(key,description,before,after)=>add(row.id+":"+key,"字段显示",name,description,before,after);
  if(!row.meta){
   const settings=[tr[row.type]||row.type,row.width?"长度 "+row.width:"",row.precision?"小数位 "+row.precision:"",
    row.nullable?"允许空值":"不允许空值",row.useDefault?"已设置默认值":""].filter(Boolean).join("、");
   schema("source","新增字段（"+settings+"）");
  }else if(row.removed){schema("source","删除字段");continue;}
  else{
   if(row.meta.name!==name)schema("rename","字段改名",row.meta.name,name);
   if((row.meta.width||0)!==row.width)schema("width","字段长度",row.meta.width||0,row.width);
  }
  for(const [key,label] of Object.entries(displayLabels)){
   if(row.baseDisplay[key]!==row.display[key])presentation(key,label,value(key,row.baseDisplay[key]),value(key,row.display[key]));
  }
  const before=draft.initialOrder.indexOf(row.id),after=draft.order.indexOf(row.id);
  if(before>=0&&after>=0&&before!==after)presentation("order","显示顺序",before+1,after+1);
 }
 return result;
}
function draftFor(layer,session){
 let draft=drafts.get(layer);
 if(draft?.sessionId!==session.id||!hasDraft(draft)){
  draft=initialState(layer,session);drafts.set(layer,draft);
 }
 return draft;
}

function orderedChanges(draft,session){
 const live=draft.rows.filter(row=>!row.removed);
 const names=new Set([session.info.fidColumn,session.info.geometryColumn].filter(Boolean).map(name=>name.toLowerCase()));
 const used=new Map();
 for(const row of live){
  const name=physicalName(row).toLowerCase();
  used.set(name,(used.get(name)||0)+1);
 }
 const caps=session.info.fieldOptions||{};
 const driver=session.info.driver;
 const nameSize=driver==="ESRI Shapefile"?10:driver==="Oracle Original"?30:63;
 for(const row of live){
  if(row.display.alias.trim()&&/[\u0000-\u001f]/.test(row.display.alias))throw Error("别名中包含无效字符");
  if(row.display.decimals!==""&&(!Number.isInteger(row.display.decimals)||row.display.decimals<0||row.display.decimals>12))
   throw Error("显示小数位应在 0 到 12 之间");
  if(!wantedSource(row))continue;
  const name=physicalName(row);
  if(!row.meta||name!==row.meta.name){
   if(!name)throw Error("请输入字段的物理名称");
   if(!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)||new TextEncoder().encode(name).length>nameSize)
    throw Error("字段名称无效，当前来源的字段名最多 "+nameSize+" 个字节");
   if(used.get(name.toLowerCase())>1||names.has(name.toLowerCase()))throw Error("字段名重复或与系统字段冲突");
  }
  if(row.width!==(row.meta?.width||0)&&(!Number.isInteger(row.width)||row.width<0||row.width>caps.textWidth)){
   throw Error("长度超出当前来源允许范围");
  }
  if(row.meta&&row.width<(row.meta.width||0))throw Error("已有文本字段的长度可加长");
  if(!row.meta&&row.precision&&(!Number.isInteger(row.precision)||row.precision<0||row.precision>caps.numericPrecision))
   throw Error("小数位超出当前来源允许范围");
  if(!row.meta&&!row.nullable&&!row.useDefault&&session.info.count>0)throw Error("为已有记录的图层新增非空字段时，请设置默认值");
  if(!row.meta&&row.useDefault&&row.type!=="String"&&!row.defaultValue.trim())throw Error("请填写数字默认值");
 }
 const taken=new Set(session.schema.map(field=>field.name.toLowerCase()));
 const renames=live.filter(row=>row.meta&&physicalName(row)!==row.meta.name);
 const changes=[];
 while(renames.length){
  const index=renames.findIndex(row=>!taken.has(physicalName(row).toLowerCase()));
  if(index<0)throw Error("新名称仍被已有字段占用。请先为占用该名称的字段改名并保存");
  const [row]=renames.splice(index,1);
  const name=physicalName(row);
  taken.delete(row.meta.name.toLowerCase());taken.add(name.toLowerCase());
  changes.push({row,data:{action:"rename",field:row.meta.name,name}});
 }
 for(const row of live){
  const name=physicalName(row);
  if(!row.meta){
   if(taken.has(name.toLowerCase()))throw Error("新增名称仍被待删除字段占用");
   const data={action:"add",name,type:row.type};
   if(row.type==="String"&&row.width)data.width=row.width;
   if(row.type==="Real"&&row.precision)data.precision=row.precision;
   if(row.useDefault)data.defaultValue=row.defaultValue;
   if(!row.nullable)data.nullable=false;
   changes.push({row,data});
  }else if(row.width!==(row.meta.width||0)){
   changes.push({row,data:{action:"widen",field:name,width:row.width}});
  }
 }
 for(const row of draft.rows.filter(row=>row.removed))changes.push({row,data:{action:"delete",field:row.meta.name}});
 return changes;
}

function remapPresentation(layer,changes){
 const before=layer?.fieldPresentation;
 if(!before?.order.length&&!before?.fields.length)return;
 const translated=name=>{
  for(const change of changes){
   if(change.field!==name)continue;
   if(change.action==="delete")return null;
   if(change.action==="rename")name=change.name;
  }
  return name;
 };
 const next={order:before.order.map(translated).filter(Boolean),
  fields:before.fields.map(field=>({...field,name:translated(field.name)})).filter(field=>field.name)};
 if(JSON.stringify(before)===JSON.stringify(next))return;
 layer.fieldPresentation=next;
 window.GWProject?.noteEdit?.();
 window.GWAttributeTable?.refreshPresentation?.(layer);
}

function acceptChanges(draft,changes,session){
 const saved=new Map(session.schema.map(field=>[field.name,field]));
 for(const {row,data} of changes){
  if(data.action==="delete"){
   draft.rows=draft.rows.filter(item=>item!==row);
   draft.order=draft.order.filter(id=>id!==row.id);
   draft.initialOrder=draft.initialOrder.filter(id=>id!==row.id);
   continue;
  }
  const meta=saved.get(data.name||data.field);
  if(!meta)continue;
  const pendingWidth=row.meta&&row.width!==(row.meta.width||0)&&data.action==="rename"?row.width:null;
  row.meta=meta;row.name=meta.name;row.width=pendingWidth??meta.width??0;row.precision=meta.precision||0;
  row.nullable=meta.nullable!==false;row.defaultValue=meta.default||"";row.useDefault=false;
 }
 if(!draft.rows.some(row=>row.id===draft.selected))draft.selected=draft.rows[0]?.id;
 draft.signature=footprint(session.schema);
}

function applyDisplay(layer,draft){
 const live=draft.rows.filter(row=>row.meta&&!row.removed);
 const byId=new Map(live.map(row=>[row.id,row]));
 const order=draft.order.filter(id=>byId.has(id)).map(id=>byId.get(id).meta.name);
 const fields=live.flatMap(row=>{
  const {alias,hidden,readonly,decimals}=row.display;
  const option={name:row.meta.name,...(alias.trim()?{alias:alias.trim()}:{}),...(hidden?{hidden:true}:{}),
   ...(readonly?{readonly:true}:{}),...(row.type==="Real"&&decimals!==""?{decimals}:{})};
  return Object.keys(option).length>1?[option]:[];
 });
 // An untouched default order needs no project metadata.
 const effectiveOrder=order.every((name,index)=>name===live[index].meta.name)?[]:order;
 const next={order:effectiveOrder,fields};
 if(JSON.stringify(next)!==JSON.stringify(layer.fieldPresentation||{order:[],fields:[]})){
  layer.fieldPresentation=next;
  window.GWProject?.noteEdit?.();
  window.GWAttributeTable?.refreshPresentation?.(layer);
 }
 for(const row of live)row.baseDisplay={...row.display};
 draft.initialOrder=draft.order.slice();
}

function open({layer,getSession,isCurrent,submit}){
 const focusReturn=document.activeElement;
 let draft=draftFor(layer,getSession());
 const owner=window.GWDocuments?.activeId;
 let audited=describeDraft(draft),shown="";
 const history=(entry,description,status)=>window.GWB3TableUI?.recordLayerOperation?.(layer,{
  category:entry.category,field:entry.field,description,status,revision:getSession().revision
 },owner);
 const publish=({record=false,reset=false}={})=>{
  const next=describeDraft(draft);
  if(record){
   for(const [key,row] of next){
    if(JSON.stringify(row)===JSON.stringify(audited.get(key)))continue;
    history(row,row.description+(row.values.length?"  "+row.values[0].before+" → "+row.values[0].after:""),"草稿待保存");
   }
   for(const [key,row] of audited)if(!next.has(key))history(row,"还原 "+row.description,"已撤回字段草稿");
  }
  if(record||reset)audited=next;
  const rows=[...next.values()],signature=JSON.stringify(rows);
  if(signature!==shown){shown=signature;window.GWB3TableUI?.setFieldDrafts?.(layer,rows,owner);}
 };
 let scope="schema",sort=0,saving=false,previousDeleteKey="";
 const shell=window.GWSystem.dialog("字段管理",layout,[
  {text:"关闭",run:()=>close()},
  {text:"放弃草稿",run:()=>reset()},
  {text:"保存变更",primary:true,run:()=>void save()}
 ]);
 shell.querySelector(".gw-dialog").classList.add("gw-field-manager");
 const find=selector=>shell.querySelector(selector);
 const status=message=>{find("[data-field-status]").textContent=message;};
 const info=()=>getSession().info;
 const canWrite=()=>isCurrent()&&getSession().state==="clean"&&!getSession().dirty&&
  draft.signature===footprint(getSession().schema);
 const current=()=>draft.rows.find(row=>row.id===draft.selected);
 const close=()=>{
  if(saving)return;
  publish({record:true});
  window.GWSystem.closeDialog();
  if(focusReturn?.isConnected)focusReturn.focus();
 };
 const reset=()=>{
  draft=initialState(layer,getSession());drafts.set(layer,draft);previousDeleteKey="";
  publish({record:true});
  status("");render();
 };
 const label=row=>row.display.alias||row.sourceAlias||"—";
 const stateOf=row=>row.removed?"待删除":!row.meta?"待新增":
  wantedSource(row)||editedDisplay(row)||draft.order.indexOf(row.id)!==draft.initialOrder.indexOf(row.id)?"待修改":
  sourceProtected(row,info())?"受保护":"—";

 function renderGrid(){
  const query=find("[data-filter]").value.trim().toLowerCase();
  const rows=draft.rows.filter(row=>[row.name,label(row)].some(item=>item.toLowerCase().includes(query)));
  const slots=new Map(draft.order.map((id,index)=>[id,index]));
  if(sort)rows.sort((a,b)=>sort*a.name.localeCompare(b.name,"zh-CN"));
  else if(scope==="display")rows.sort((a,b)=>slots.get(a.id)-slots.get(b.id));
  const first=rows.some(row=>row.id===draft.selected)?draft.selected:rows[0]?.id;
  find("[data-fields]").innerHTML=rows.map(row=>'<tr data-field-row="'+row.id+'" tabindex="'+(row.id===first?0:-1)+
   '" aria-selected="'+(row.id===draft.selected)+'"'+(row.removed?' class="is-deleted"':'')+'>'+
   [row.name||"未命名字段",label(row),tr[row.type]||row.type,row.width||"—",row.type==="Real"?row.precision:"—",
    row.nullable?"是":"否",row.display.hidden?"否":"是",stateOf(row)].map(value=>'<td data-gw-tip-desc="'+text(value)+'">'+text(value)+'</td>').join("")+'</tr>').join("")||
    '<tr><td colspan="8">没有匹配的字段</td></tr>';
  find(".gw-field-count").textContent="显示 "+rows.length+" / "+draft.rows.length+" 个字段";
  find("[data-action=sort]").parentElement.setAttribute("aria-sort",sort===1?"ascending":sort===-1?"descending":"none");
  find("[data-action=sort] span").textContent=sort===1?"↑":sort===-1?"↓":"↕";
  if(window.GWUI?.bind)window.GWUI.bind(find("[data-fields]"));
 }
 function property(row,key,title,options={}){
  const {type="text",values,disabled,max,min}=options;
  const lock=disabled||row.removed;
  const attrs=' data-field-property="'+key+'"'+(lock?' disabled':'')+
   (Number.isInteger(max)?' max="'+max+'" maxlength="'+max+'"':'')+
   (Number.isInteger(min)?' min="'+min+'"':'');
  const field=row[key];
  if(type==="checkbox")return '<label class="gw-editor-check"><input type="checkbox"'+attrs+(field?' checked':'')+'>'+title+'</label>';
  const input=values?'<select'+attrs+'>'+values.map(key=>'<option value="'+text(key)+'"'+(key===field?' selected':'')+'>'+text(tr[key]||key)+'</option>').join("")+'</select>':
   '<input type="'+type+'"'+attrs+(key==="name"?' data-field-name':'')+' value="'+text(field)+'" autocomplete="off">';
  return '<label>'+title+input+'</label>';
 }
 function renderProperties(){
  const row=current();
  find("[data-selected-name]").textContent=row?.name||"字段属性";
  find("[data-selected-state]").textContent=row?stateOf(row)==="—"?"已选字段 · "+(tr[row.type]||row.type):stateOf(row):"选择左侧字段";
  if(!row){find("[data-properties]").replaceChildren();return;}
  const caps=info().fieldOptions||{};
  const locked=!canWrite()||sourceProtected(row,info());
  const options=[...new Set([...(info().fieldTypes||[]),row.type])];
  const width=row.type==="String"&&caps.textWidth&&(!row.meta||some(info().fieldActions,"widen")&&row.meta.width>0);
  const scale=!row.meta&&row.type==="Real"&&caps.numericPrecision;
  const defaultAllowed=!row.meta&&caps.defaultValue&&["String","Integer","Integer64","Real"].includes(row.type);
  let body;
  if(scope==="schema"){
   body=property(row,"name","物理字段名",{disabled:locked||Boolean(row.meta)&&!some(info().fieldActions,"rename"),max:63})+
    property(row,"type","数据类型",{values:options,disabled:locked||Boolean(row.meta)})+
    '<div class="gw-field-two">'+property(row,"width","长度",{type:"number",min:row.meta?.width||0,max:caps.textWidth,disabled:locked||!width})+
    property(row,"precision","小数位",{type:"number",min:0,max:caps.numericPrecision,disabled:locked||!scale})+'</div>'+
    property(row,"nullable","允许空值",{type:"checkbox",disabled:locked||Boolean(row.meta)||!caps.nullable})+
    (defaultAllowed?property(row,"useDefault","设置来源默认值",{type:"checkbox",disabled:locked}):"")+
    property(row,"defaultValue","默认值",{max:240,disabled:locked||!defaultAllowed||!row.useDefault})+
    '<label>值域<input disabled aria-label="值域" value="'+text(row.meta?.domain||"")+'"></label>';
  }else{
   const order=draft.order.filter(id=>!draft.rows.find(row=>row.id===id)?.removed);
   const index=order.indexOf(row.id);
   body=property(row.display,"alias","显示别名",{max:80,disabled:row.removed})+
    property(row.display,"hidden","在属性表中隐藏",{type:"checkbox",disabled:row.removed})+
    property(row.display,"readonly","属性表只读",{type:"checkbox",disabled:row.removed||sourceProtected(row,info())})+
    (row.type==="Real"?property(row.display,"decimals","显示小数位",{type:"number",min:0,max:12,disabled:row.removed}):"")+
    '<div class="gw-field-toolbar gw-field-order"><span>显示顺序</span><button type="button" class="gw-btn" data-action="up"'+
    (index<=0?' disabled':'')+'>上移</button><button type="button" class="gw-btn" data-action="down"'+
    (index<0||index>=order.length-1?' disabled':'')+'>下移</button></div>';
  }
  find("[data-properties]").innerHTML=body;
  window.GWUI?.bind?.(find("[data-properties]"));
 }
 function renderStatus(){
  const row=current(),unapplied=hasDraft(draft);
  find("[data-action=add]").disabled=!canWrite()||!some(info().fieldActions,"add");
  find("[data-action=delete]").disabled=!row||!canWrite()||!canRemove(row,info());
  find("[data-action=restore]").disabled=!row||stateOf(row)==="—"||stateOf(row)==="受保护";
  [...find(".gw-dialog-foot").querySelectorAll("button")][1].disabled=!unapplied||saving;
  find(".gw-dialog-foot .gw-primary").disabled=!unapplied||saving||!isCurrent();
  const pending=draft.rows.filter(row=>stateOf(row).startsWith("待")).length;
  find("[data-pending]").textContent=pending?pending+" 个字段有待保存变更":"无待保存变更";
 }
 function render(){
  const session=getSession();
  const detail=session.dirty?" · 要素草稿待保存":!info().fieldActions?.length?" · 来源结构只读":
   info().fidColumn?" · 原始标识 "+info().fidColumn:"";
  find(".gw-field-source").textContent=layer.name+" · "+info().driver+detail;
  renderGrid();renderProperties();renderStatus();
 }
 function choose(id,focus=true){
  draft.selected=id;previousDeleteKey="";status("");render();
  if(focus)find('[data-field-row="'+id+'"]')?.focus({preventScroll:true});
 }
 function selectScope(next){
  scope=next;
  shell.querySelectorAll("[data-scope]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.scope===scope)));
  render();
 }
 function restoreRow(row){
  if(!row.meta){
   draft.rows=draft.rows.filter(f=>f!==row);draft.order=draft.order.filter(id=>id!==row.id);
   draft.selected=draft.rows[0]?.id;
  }else{
   Object.assign(row,{name:row.meta.name,width:row.meta.width||0,removed:false,display:{...row.baseDisplay}});
   const old=draft.initialOrder.indexOf(row.id),now=draft.order.indexOf(row.id);
   if(old>=0&&now>=0){
    const originalSlot=draft.initialOrder[old+1];
    draft.order.splice(now,1);
    const next=draft.order.indexOf(originalSlot);
    draft.order.splice(next<0?draft.order.length:next,0,row.id);
   }
  }
 }
 function action(name){
  const row=current();
  previousDeleteKey="";status("");
  if(name==="sort"){sort=sort===0?1:sort===1?-1:0;renderGrid();return;}
  if(name==="add"){
   const id=++draft.serial;
   const field=fieldRow(id,{name:"",type:info().fieldTypes?.[0]||"String"},layer);
   field.meta=null;draft.rows.push(field);draft.order.push(id);draft.selected=id;
   publish({record:true});
   find("[data-filter]").value="";selectScope("schema");
   find("[data-field-name]").focus();
   find('[data-field-row="'+id+'"]')?.scrollIntoView({block:"nearest"});
   return;
  }
  if(!row)return;
  if(name==="restore")restoreRow(row);
  if(name==="delete"){
   if(row.meta){row.removed=true;status("已标记删除 "+row.name+"，保存前可还原。");}
   else restoreRow(row);
  }
  if(name==="up"||name==="down"){
   const index=draft.order.indexOf(row.id),offset=name==="up"?-1:1;
   let other=index+offset;
   while(other>=0&&other<draft.order.length&&draft.rows.some(item=>item.removed&&item.id===draft.order[other]))other+=offset;
   if(other>=0&&other<draft.order.length)[draft.order[index],draft.order[other]]=[draft.order[other],draft.order[index]];
   sort=0;
  }
  publish({record:true});render();
 }
 async function save(){
  if(saving||!hasDraft(draft))return;
  if(!isCurrent())return status("当前图层的编辑会话已变化，请重新打开字段管理。");
  publish({record:true});
  try{
   const session=getSession();
   if(draft.signature!==footprint(session.schema))throw Error("来源字段已变化。放弃旧草稿后可继续编辑");
   const changes=orderedChanges(draft,session);
   if(changes.length&&!canWrite())throw Error("请先保存该图层的要素草稿，再保存字段结构变更");
   const removing=changes.filter(change=>change.data.action==="delete").map(change=>change.data.field);
   const deleteKey=JSON.stringify(removing);
   if(removing.length&&previousDeleteKey!==deleteKey){
    previousDeleteKey=deleteKey;return status("再次点击「保存变更」将永久删除 "+removing.join("、")+" 及其数据。");
   }
   saving=true;renderStatus();
   if(changes.length){
    shell.style.display="none";
    const result=await submit(changes.map(change=>change.data),session.revision);
    const confirmed=changes.slice(0,result.fieldsSaved||0);
    if(confirmed.length){acceptChanges(draft,confirmed,getSession());publish({reset:true});}
    if(!result.ok){
     const count=confirmed.length?"已保存 "+confirmed.length+" 项。":"";
     status(count+(result.error||"未收到提交确认，请核查来源。"));
     return;
    }
   }
   const presentation=[...describeDraft(draft).values()].filter(row=>row.category==="字段显示");
   const previous=layer.fieldPresentation;
   applyDisplay(layer,draft);
   if(previous!==layer.fieldPresentation)
    for(const row of presentation)history(row,row.description+(row.values.length?"  "+row.values[0].before+" → "+row.values[0].after:""),"已应用到工程");
   draft=initialState(layer,getSession());drafts.set(layer,draft);
   publish({reset:true});
   status(changes.length?"字段变更已保存。":"图层显示已应用，保存工程后可在重开时恢复。");
  }catch(error){status(error.message||"字段变更未完成");}
  finally{
   if(saving){previousDeleteKey="";saving=false;shell.style.display="";}
   render();
  }
 }
 find("[data-filter]").addEventListener("input",renderGrid);
 find("[data-fields]").addEventListener("keydown",event=>{
  const row=event.target.closest("[data-field-row]");
  if(!row)return;
  const target=event.key==="ArrowDown"?row.nextElementSibling:event.key==="ArrowUp"?row.previousElementSibling:
    ["Enter"," "].includes(event.key)?row:null;
  if(target?.dataset.fieldRow){event.preventDefault();choose(Number(target.dataset.fieldRow));}
 });
 shell.addEventListener("click",event=>{
  if(saving)return;
  const button=event.target.closest("button[data-action],button[data-scope]");
  if(button&&!button.disabled){
   if(button.dataset.scope)selectScope(button.dataset.scope);else action(button.dataset.action);
  }else{
   const row=event.target.closest("[data-field-row]");
   if(row)choose(Number(row.dataset.fieldRow));
  }
 });
 find("[data-properties]").addEventListener("input",event=>{
  const field=event.target,key=field.dataset.fieldProperty,row=current();
  if(!key||!row||field.disabled)return;
  const target=scope==="schema"?row:row.display;
  target[key]=field.type==="checkbox"?field.checked:field.type==="number"?(field.value===""&&key==="decimals"?"":Number(field.value)):field.value;
  if(key==="type"){
   if(row.type!=="String")row.width=0;
   if(row.type!=="Real")row.precision=0;
   if(!["String","Integer","Integer64","Real"].includes(row.type))row.useDefault=false;
  }
  previousDeleteKey="";status("");renderGrid();renderStatus();
  publish();
  if(["type","useDefault"].includes(key)){
   renderProperties();
   find('[data-field-property="'+key+'"]')?.focus();
  }
 });
 find("[data-properties]").addEventListener("change",()=>publish({record:true}));
 window.GWInteraction?.dialogOpened("attribute.field-management");
 window.GWUI?.bind?.(shell);
 render();
 publish();
 find("[data-filter]").focus();
}

window.GWFieldManager=Object.freeze({open,remapPresentation,
 canDeleteField:(session,name)=>{
  const meta=session?.schema?.find(field=>field.name===name);
  return Boolean(meta&&canRemove({meta},session.info));
 },
 hasDraft:layer=>hasDraft(drafts.get(layer)),discard:(layer,documentId,revision)=>{
  const draft=drafts.get(layer);
  if(hasDraft(draft))window.GWB3TableUI?.recordLayerOperation?.(layer,{
   category:"字段结构",description:"结束编辑时放弃字段草稿",status:"已撤回字段草稿",revision
  },documentId);
  drafts.delete(layer);
  window.GWB3TableUI?.setFieldDrafts?.(layer,[],documentId);
 }});
})();
