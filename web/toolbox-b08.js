/* B08 toolbox registry: search, categories, favorites and parameter submission.
   Renders only the server catalog. Tool text is assigned with textContent. */
(()=>{
"use strict";
const $=id=>document.getElementById(id);
const state={category:"",favorite:"",selected:"",tools:[],timer:0};
const fieldTargets=[];
let catalogLoad=0;
function api(path,opts){
 if(window.GWSystem?.api)return window.GWSystem.api(path,opts||{});
 const method=(opts&&opts.method)||"GET";
 const headers={Accept:"application/json"};
 if(method!=="GET"){
  headers["Content-Type"]="application/json";
  headers["X-CSRF-Token"]=window.GeoWorkspace?.state?.csrf||"";
 }
 return fetch(path,{method,headers,credentials:"same-origin",
  body:opts&&opts.data!==undefined?JSON.stringify(opts.data):undefined})
  .then(async res=>{
   const body=await res.json();
   if(!res.ok){
    const error=Error(body.error||"工具请求失败");
    if(body&&body.code)error.code=body.code;
    throw error;
   }
   return body;
  });
}
function toast(message,bad){window.GeoWorkspace?.toast?.(message,!!bad);}
function button(label,className){
 const el=document.createElement("button");
 el.type="button";
 el.className=className||"";
 el.textContent=label;
 return el;
}
function fieldControl(spec){
 if(spec.name==="layer"||spec.name==="methodLayer"){
  const select=document.createElement("select");
  select.id="tool-param-"+spec.name;
  const empty=document.createElement("option");
  empty.value="";
  empty.textContent="请选择图层";
  select.append(empty);
  return select;
 }
 if(Array.isArray(spec.enum)&&spec.enum.length){
  const select=document.createElement("select");
  select.id="tool-param-"+spec.name;
  if(!spec.required){
   const blank=document.createElement("option");
   blank.value="";
   blank.textContent=spec.name==="targetCrs"?"保持源坐标系":"按扩展名";
   select.append(blank);
  }
  for(const item of spec.enum){
   const option=document.createElement("option");
   option.value=String(item);
   option.textContent=String(item);
   select.append(option);
  }
  return select;
 }
 const input=document.createElement("input");
 input.id="tool-param-"+spec.name;
 input.maxLength=spec.maxLength||4096;
 input.autocomplete="off";
 if(spec.type==="number"){
  input.type="number";
  input.step="any";
  input.inputMode="decimal";
  if(spec.maximum!=null)input.max=String(spec.maximum);
 }
 if(spec.placeholder)input.placeholder=spec.placeholder;
 else if(spec.name==="path")input.placeholder="workspace 内的 GDB、GPKG 或 SHP";
 else if(spec.name==="name")input.placeholder="新文件名，以 .gpkg 或 .geojson 结尾";
 else if(spec.name==="parent")input.placeholder="留空则写入项目 workspace";
 return input;
}
async function fillLayers(path,preferred,select){
 select=select||$("tool-param-layer");
 if(!select||!path)return;
 select.replaceChildren();
 const waiting=document.createElement("option");
 waiting.value="";
 waiting.textContent="正在读取图层";
 select.append(waiting);
 try{
  const data=await api("/api/fs/layers?path="+encodeURIComponent(path));
  select.replaceChildren();
  const layers=Array.isArray(data.layers)?data.layers:[];
  if(!layers.length){
   const none=document.createElement("option");
   none.value="";
   none.textContent="没有可读取的图层";
   select.append(none);
   refreshFieldChoices();
   return;
  }
  for(const layer of layers){
   const option=document.createElement("option");
   option.value=String(layer.name||"");
   option.textContent=String(layer.name||"")+(layer.geometry?" · "+layer.geometry:"");
   select.append(option);
  }
  const names=layers.map(layer=>String(layer.name||""));
  if(preferred&&names.includes(preferred))select.value=preferred;
  else if(names.length===1)select.value=names[0];
  refreshFieldChoices();
 }catch(error){
  select.replaceChildren();
  const failed=document.createElement("option");
  failed.value="";
  failed.textContent=error.message||"图层读取失败";
  select.append(failed);
  refreshFieldChoices();
 }
}
function fillFieldSelect(select, fields, idle){
 select.replaceChildren();
 const blank=document.createElement("option");
 blank.value="";
 blank.textContent=idle||(fields.length?"选择源字段":"先选择图层以读取字段");
 select.append(blank);
 for(const field of fields){
  const option=document.createElement("option");
  option.value=String(field&&field.name||"");
  option.textContent=String(field&&field.name||"")+(field&&field.type?" · "+field.type:"");
  select.append(option);
 }
}
async function refreshFieldChoices(){
 if(!fieldTargets.length)return;
 const groups=new Map();
 for(const node of fieldTargets){
  const pathId=node._pathId||"tool-param-path";
  const layerId=node._layerId||"tool-param-layer";
  const key=pathId+"\n"+layerId;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(node);
 }
 for(const [key,nodes] of groups){
  const parts=key.split("\n");
  const path=($(parts[0])?.value||"").trim();
  const layer=($(parts[1])?.value||"").trim();
  let fields=[];
  let idle="";
  if(path&&layer){
   try{
    const data=await api("/api/catalog/describe",{method:"POST",data:{path,layer}});
    const layers=Array.isArray(data.layers)?data.layers:[];
    const found=layers.find(item=>item&&item.name===layer)||layers[0];
    fields=Array.isArray(found&&found.fields)?found.fields:[];
   }catch(error){
    fields=[];
    idle="字段读取失败";
   }
  }
  for(const node of nodes){
   if(typeof node._setFields==="function")node._setFields(fields,idle);
  }
 }
}
function renderFieldMap(spec){
 const wrap=document.createElement("div");
 wrap.className="toolbox-fieldmap";
 wrap.id="tool-param-fields";
 const items=[];
 wrap._items=items;
 const help=document.createElement("p");
 help.className="toolbox-help";
 help.textContent="省略则输出全部字段。源字段必须来自当前图层的 OGR 元数据。新名称只允许字母、数字和下划线，不能重复。不支持字段表达式。";
 const source=document.createElement("select");
 source.id="tool-field-source";
 source.setAttribute("aria-label","源字段");
 const name=document.createElement("input");
 name.id="tool-field-name";
 name.maxLength=64;
 name.autocomplete="off";
 name.placeholder="新名称，可留空";
 name.setAttribute("aria-label","字段新名称");
 const add=button("加入字段");
 const list=document.createElement("div");
 function paint(){
  list.replaceChildren();
  items.forEach((item,index)=>{
   const row=document.createElement("div");
   row.className="tool-row";
   const text=document.createElement("span");
   text.textContent=item.name?item.source+" → "+item.name:item.source;
   const remove=button("移除","tool-fav");
   remove.addEventListener("click",()=>{items.splice(index,1);paint();});
   row.append(text,remove);
   list.append(row);
  });
 }
 add.addEventListener("click",()=>{
  const sourceValue=(source.value||"").trim();
  const nameValue=(name.value||"").trim();
  if(!sourceValue){toast("请选择源字段",true);return;}
  const limit=Number(spec.maxItems)||32;
  if(items.length>=limit){toast("输出字段最多 "+limit+" 个",true);return;}
  if(items.some(item=>item.source===sourceValue)){toast("该源字段已选择",true);return;}
  if(nameValue&&!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(nameValue)){
   toast("新名称只允许字母、数字和下划线",true);return;
  }
  if(nameValue&&items.some(item=>(item.name||item.source).toLowerCase()===nameValue.toLowerCase())){
   toast("输出字段名重复",true);return;
  }
  items.push(nameValue?{source:sourceValue,name:nameValue}:{source:sourceValue});
  name.value="";
  paint();
 });
 wrap._setFields=(fields,idle)=>fillFieldSelect(source,fields,idle);
 fieldTargets.push(wrap);
 wrap.append(help,source,name,add,list);
 fillFieldSelect(source,[],"");
 return wrap;
}
function renderFieldPick(spec){
 const wrap=document.createElement("div");
 wrap.className="toolbox-fieldmap";
 wrap.id="tool-param-"+spec.name;
 wrap._pathId=spec.name==="methodFields"?"tool-param-methodPath":"tool-param-path";
 wrap._layerId=spec.name==="methodFields"?"tool-param-methodLayer":"tool-param-layer";
 const items=[];
 wrap._items=items;
 const help=document.createElement("p");
 help.className="toolbox-help";
 help.textContent=spec.hint||"留空则保留该图层全部字段，并统一加上可核对前缀。只允许选择 OGR 元数据中的字段，不能输入表达式或 SQL。";
 const source=document.createElement("select");
 source.setAttribute("aria-label",spec.title||"字段");
 const add=button("加入字段");
 const list=document.createElement("div");
 function paint(){
  list.replaceChildren();
  items.forEach((item,index)=>{
   const row=document.createElement("div");
   row.className="tool-row";
   const text=document.createElement("span");
   text.textContent=item.source;
   const remove=button("移除","tool-fav");
   remove.addEventListener("click",()=>{items.splice(index,1);paint();});
   row.append(text,remove);
   list.append(row);
  });
 }
 add.addEventListener("click",()=>{
  const sourceValue=(source.value||"").trim();
  if(!sourceValue){toast("请选择字段",true);return;}
  const limit=Number(spec.maxItems)||32;
  if(items.length>=limit){toast("字段最多 "+limit+" 个",true);return;}
  if(items.some(item=>item.source===sourceValue)){toast("该字段已选择",true);return;}
  items.push({source:sourceValue});
  paint();
 });
 wrap._setFields=(fields,idle)=>fillFieldSelect(source,fields,idle);
 fieldTargets.push(wrap);
 wrap.append(help,source,add,list);
 fillFieldSelect(source,[],"");
 return wrap;
}
function renderEqualsFilter(){
 const wrap=document.createElement("div");
 wrap.className="toolbox-fieldmap";
 wrap.id="tool-param-where";
 const help=document.createElement("p");
 help.className="toolbox-help";
 help.textContent="只支持一个字段的等值比较。比较文字只作为值。不支持多条件、通配符、空值、空间筛选和任意 SQL。";
 const field=document.createElement("select");
 field.id="tool-where-field";
 field.setAttribute("aria-label","筛选字段");
 const op=document.createElement("select");
 op.id="tool-where-op";
 op.setAttribute("aria-label","等值运算符");
 const only=document.createElement("option");
 only.value="=";
 only.textContent="等于";
 op.append(only);
 const value=document.createElement("input");
 value.id="tool-where-value";
 value.maxLength=250;
 value.autocomplete="off";
 value.placeholder="比较值";
 value.setAttribute("aria-label","比较值");
 wrap._setFields=(fields,idle)=>fillFieldSelect(field,fields,idle);
 wrap._value=()=>{
  const fieldValue=field.value||"";
  const text=value.value||"";
  if(!fieldValue&&!String(text).trim())return null;
  return {field:fieldValue,op:"=",value:text};
 };
 fieldTargets.push(wrap);
 wrap.append(help,field,op,value);
 fillFieldSelect(field,[],"");
 return wrap;
}
function renderItemArray(spec){
 const wrap=document.createElement("div");
 wrap.className="toolbox-batch";
 wrap.id="tool-param-"+spec.name;
 const items=[];
 wrap._items=items;
 const path=document.createElement("input");
 path.maxLength=4096;
 path.autocomplete="off";
 path.placeholder="workspace 内的 GDB、GPKG 或 SHP";
 path.setAttribute("aria-label","批次数据源");
 const layer=document.createElement("select");
 layer.setAttribute("aria-label","批次图层");
 const waiting=document.createElement("option");
 waiting.value="";
 waiting.textContent="请选择图层";
 layer.append(waiting);
 const add=button("加入批次");
 const list=document.createElement("div");
 function paint(){
  list.replaceChildren();
  items.forEach((item,index)=>{
   const row=document.createElement("div");
   row.className="tool-row";
   const text=document.createElement("span");
   text.textContent=(index+1)+". "+item.layer;
   const remove=button("移除","tool-fav");
   remove.addEventListener("click",()=>{items.splice(index,1);paint();});
   row.append(text,remove);
   list.append(row);
  });
 }
 add.addEventListener("click",()=>{
  const pathValue=(path.value||"").trim();
  const layerValue=(layer.value||"").trim();
  if(!pathValue||!layerValue){toast("请先选择数据源和图层",true);return;}
  const limit=Number(spec.maxItems)||8;
  if(items.length>=limit){toast("批次最多 "+limit+" 项",true);return;}
  items.push({path:pathValue,layer:layerValue});
  paint();
 });
 path.addEventListener("change",()=>fillLayers(path.value,"",layer));
 const browse=button("浏览","toolbox-browse");
 browse.addEventListener("click",()=>{
  if(!window.GWFileBrowser?.open){toast("文件浏览器不可用",true);return;}
  window.GWFileBrowser.open({create:false,callback:(chosen,chosenLayer)=>{
   path.value=chosen||"";
   fillLayers(chosen,chosenLayer||"",layer);
  }});
 });
 wrap.append(path,browse,layer,add,list);
 return wrap;
}
function renderTable(spec){
 const table=document.createElement("table");
 table.className="task-result-table";
 const head=document.createElement("tr");
 for(const column of spec.columns||[]){
  const cell=document.createElement("th");
  cell.textContent=String(column.title||column.key||"");
  head.append(cell);
 }
 table.append(head);
 for(const row of (spec.rows||[]).slice(0,80)){
  const tr=document.createElement("tr");
  for(const column of spec.columns||[]){
   const cell=document.createElement("td");
   const value=row&&column.key?row[column.key]:"";
   cell.textContent=value==null?"":String(value);
   tr.append(cell);
  }
  table.append(tr);
 }
 return table;
}
function renderPresentation(parent,presentation){
 if(!parent)return;
 parent.replaceChildren();
 if(!presentation){parent.hidden=true;return;}
 parent.hidden=false;
 const summary=document.createElement("p");
 summary.className="toolbox-help";
 summary.textContent=presentation.summary||"";
 parent.append(summary);
 for(const block of presentation.blocks||[]){
  const line=document.createElement("p");
  line.className="toolbox-help";
  line.textContent=block&&block.text?String(block.text):"";
  parent.append(line);
 }
 for(const table of (presentation.tables||[]).slice(0,8)){
  if(table&&table.title){
   const caption=document.createElement("p");
   caption.className="toolbox-meta";
   caption.textContent=String(table.title);
   parent.append(caption);
  }
  parent.append(renderTable(table||{}));
 }
 if(presentation.html){
  const pre=document.createElement("pre");
  pre.className="task-result-json";
  pre.textContent=String(presentation.html);
  parent.append(pre);
 }
 for(const layer of (presentation.layers||[]).slice(0,40)){
  const line=document.createElement("p");
  line.className="toolbox-meta";
  const role=layer&&layer.role==="output"?"新增图层":"来源图层";
  line.textContent=role+" "+String(layer&&layer.layer||"")+" · "+String(layer&&layer.path||"");
  parent.append(line);
 }
}
async function watchTask(task){
 const host=$("toolbox-result");
 if(!host||!task||!task.id)return;
 host.hidden=false;
 host.replaceChildren();
 const line=document.createElement("p");
 line.className="toolbox-help";
 line.textContent=(task.name||"任务")+" · "+(task.status||"queued");
 host.append(line);
 const deadline=Date.now()+45000;
 while(Date.now()<deadline){
  let body;
  try{body=await api("/api/tasks/"+encodeURIComponent(task.id));}
  catch(error){
   const fail=document.createElement("p");
   fail.className="toolbox-help";
   fail.textContent=error.message||"结果读取失败";
   host.append(fail);
   return;
  }
  const current=body.task;
  if(!current)return;
  if(current.status==="completed"||current.status==="failed"||current.status==="cancelled"){
   renderPresentation(host,current.presentation||{summary:current.message||current.status,blocks:[]});
   if(current.error){
    const err=document.createElement("p");
    err.className="toolbox-help";
    err.textContent=String(current.error);
    host.append(err);
   }
   return;
  }
  await new Promise(resolve=>setTimeout(resolve,250));
 }
}
function renderParams(tool){
 const form=$("toolbox-params");
 if(!form)return;
 fieldTargets.length=0;
 form.replaceChildren();
 if(!tool){form.hidden=true;return;}
 form.hidden=false;
 const title=document.createElement("div");
 title.className="section-caption";
 title.textContent=tool.name;
 const help=document.createElement("p");
 help.className="toolbox-help";
 help.textContent=tool.summary||"";
 const meta=document.createElement("p");
 meta.className="toolbox-meta";
 meta.textContent=(tool.synthetic?"合成数据 · ":"真实数据 · ")+(tool.capability||"");
 form.append(title,help,meta);
 const opened=(window.GeoWorkspace?.state?.layers||[]).filter(layer=>layer&&layer.sourcePath);
 if(opened.length){
  const pick=document.createElement("select");
  pick.ariaLabel="使用已打开图层";
  const blank=document.createElement("option");
  blank.value="";
  blank.textContent="使用已打开图层";
  pick.append(blank);
  opened.forEach((layer,index)=>{
   const option=document.createElement("option");
   option.value=String(index);
   option.textContent=layer.name||layer.sourcePath;
   pick.append(option);
  });
  pick.addEventListener("change",()=>{
   const layer=opened[Number(pick.value)];
   if(!layer)return;
   const path=$("tool-param-path");
   if(path)path.value=layer.sourcePath;
   fillLayers(layer.sourcePath,layer.sourceLayer||"");
  });
  form.append(pick);
 }
 for(const spec of tool.parameters||[]){
  if(spec.type==="array"){
   if(spec.name==="fields"||spec.name==="inputFields"||spec.name==="methodFields"){
    const caption=document.createElement("div");
    caption.className="section-caption";
    caption.textContent=spec.title||"输出字段";
    form.append(caption,spec.name==="fields"?renderFieldMap(spec):renderFieldPick(spec));
   }else form.append(renderItemArray(spec));
   continue;
  }
  if(spec.type==="object"){
   if(spec.name!=="where")continue;
   const caption=document.createElement("div");
   caption.className="section-caption";
   caption.textContent=spec.title||"等值筛选";
   form.append(caption,renderEqualsFilter());
   continue;
  }
  const label=document.createElement("label");
  label.textContent=spec.title||spec.name;
  const control=fieldControl(spec);
  label.append(control);
  form.append(label);
  if(spec.format==="gis-source"){
   const pathName=spec.name;
   const layerName=pathName==="methodPath"?"methodLayer":"layer";
   const browse=button("浏览","toolbox-browse");
   browse.addEventListener("click",()=>{
    if(!window.GWFileBrowser?.open){toast("文件浏览器不可用",true);return;}
    window.GWFileBrowser.open({create:false,callback:(path,layer)=>{
     const input=$("tool-param-"+pathName);
     if(input)input.value=path||"";
     fillLayers(path,layer||"",$("tool-param-"+layerName));
    }});
   });
   form.append(browse);
  }
  if(spec.name==="path"){
   control.addEventListener("change",()=>fillLayers(control.value,""));
  }
  if(spec.name==="methodPath"){
   control.addEventListener("change",()=>fillLayers(control.value,"",$("tool-param-methodLayer")));
  }
  if(spec.name==="layer"||spec.name==="methodLayer"){
   control.addEventListener("change",()=>refreshFieldChoices());
  }
 }
 const run=button(tool.capability==="unavailable"?"当前不可用":"运行","toolbox-run");
 run.disabled=tool.capability==="unavailable";
 run.addEventListener("click",()=>submit(tool));
 form.append(run);
}
function valuesFrom(tool){
 const values={};
 for(const spec of tool.parameters||[]){
  if(spec.type==="array"){
   const node=$("tool-param-"+spec.name);
   const raw=Array.isArray(node&&node._items)?node._items:[];
   if(spec.name==="fields"||spec.name==="inputFields"||spec.name==="methodFields"){
    if(raw.length)values[spec.name]=raw.map(item=>{
     const source=String(item.source||"");
     const name=String(item.name||"");
     return spec.name==="fields"&&name?{source,name}:{source};
    });
    continue;
   }
   values[spec.name]=raw.map(item=>({path:String(item.path||""),layer:String(item.layer||"")}));
   continue;
  }
  if(spec.type==="object"){
   const node=$("tool-param-"+spec.name);
   const raw=node&&typeof node._value==="function"?node._value():null;
   if(raw)values[spec.name]=raw;
   continue;
  }
  const node=$("tool-param-"+spec.name);
  if(!node)continue;
  const raw=spec.type==="boolean"?node.checked:node.value;
  if(!spec.required&&(raw===""||raw==null))continue;
  if(spec.type==="integer"||spec.type==="number"){
   if(raw==="")continue;
   values[spec.name]=Number(raw);
  }else if(spec.type==="boolean")values[spec.name]=!!raw;
  else values[spec.name]=raw;
 }
 return values;
}
async function submit(tool){
 if(!window.GeoWorkspace?.state?.csrf){toast("请先登录",true);return;}
 const values=valuesFrom(tool);
 try{
  if(tool.submit==="gis-index"){
   const result=await api("/api/gis-v2/index",{method:"POST",data:values});
   window.GeoWorkspaceTasks?.open?.();
   toast("已提交"+(result.task?.name||tool.name));
   return;
  }
  const task=await window.GeoWorkspaceTasks?.start?.(tool.id,values);
  if(task){
   toast("已提交"+task.name);
   watchTask(task);
  }
 }catch(error){toast((error.code?error.code+" ":"")+(error.message||"提交失败"),true);}
}
function render(payload){
 const cats=$("toolbox-categories"),list=$("toolbox-list");
 if(!cats||!list)return;
 state.tools=payload.tools||[];
 cats.replaceChildren();
 const all=button("全部 "+(payload.total??state.tools.length));
 all.classList.toggle("active",!state.category);
 all.addEventListener("click",()=>{state.category="";load();});
 cats.append(all);
 for(const category of payload.categories||[]){
  const item=button(category.name+" "+category.count);
  item.classList.toggle("active",state.category===category.id);
  item.addEventListener("click",()=>{state.category=category.id;load();});
  cats.append(item);
 }
 const fav=button(state.favorite==="1"?"收藏中":"只看收藏");
 fav.classList.toggle("active",state.favorite==="1");
 fav.addEventListener("click",()=>{state.favorite=state.favorite==="1"?"":"1";load();});
 cats.append(fav);
 list.replaceChildren();
 if(!state.tools.length){
  const empty=document.createElement("p");
  empty.className="toolbox-help";
  empty.textContent="没有匹配的工具";
  list.append(empty);
 }
 for(const tool of state.tools){
  const row=document.createElement("div");
  row.className="tool-row";
  const open=button(tool.name+(tool.synthetic?"（演示）":""));
  open.addEventListener("click",()=>{state.selected=tool.id;renderParams(tool);});
  const star=button(tool.favorite?"已收藏":"收藏","tool-fav");
  star.addEventListener("click",async()=>{
   try{
    await api("/api/tools/favorites",{method:"POST",data:{toolId:tool.id,favorite:!tool.favorite}});
    await load();
   }catch(error){toast(error.message||"收藏失败",true);}
  });
  row.append(open,star);
  list.append(row);
 }
 const current=state.tools.find(tool=>tool.id===state.selected)||null;
 renderParams(current);
}
async function load(){
 const root=$("toolbox-registry");
 if(!root||!window.GeoWorkspace?.state?.csrf)return;
 const query=new URLSearchParams();
 const text=($("toolbox-search")?.value||"").trim();
 if(text)query.set("q",text);
 if(state.category)query.set("category",state.category);
 if(state.favorite)query.set("favorite",state.favorite);
 const request=++catalogLoad;
 try{const result=await api("/api/tools?"+query.toString());if(request===catalogLoad)render(result);}
 catch(error){toast(error.message||"工具清单读取失败",true);}
}
function mount(){
 const form=$("toolbox-params");
 if(form&&form.dataset.bound!=="1"){
  form.dataset.bound="1";
  form.addEventListener("submit",event=>event.preventDefault());
 }
 const search=$("toolbox-search");
 if(!search||search.dataset.bound==="1")return;
 search.dataset.bound="1";
 search.addEventListener("input",()=>{
  clearTimeout(state.timer);
  state.timer=setTimeout(load,150);
 });
 document.querySelector('[data-lefttab="toolbox"]')?.addEventListener("click",()=>load());
 window.GeoWorkspace?.onLogin?.(()=>load());
}
async function open(id,initial={}){
  const owner=window.GWDocuments?.activeId;
  document.querySelector('[data-lefttab="toolbox"]')?.click();
  // Supersede the tab's asynchronous catalog read before populating a context form.
  const request=++catalogLoad;
  state.category="";state.favorite="";if($("toolbox-search"))$("toolbox-search").value="";
  const payload=await api("/api/tools");
  const tool=(payload.tools||[]).find(t=>t.id===id);
  if(!tool)throw Error("该转换工具不可用");
  if(request!==catalogLoad||owner!==window.GWDocuments?.activeId)throw Error("工具或地图已切换，请重试");
  state.selected=id;render(payload);
  for(const [name,value] of Object.entries(initial)){const input=$("tool-param-"+name);if(input)input.value=value;}
  if(initial.path)await fillLayers(initial.path,initial.layer||"");
  return true;
 }
 window.GWToolbox={open,mount,render,load,state,renderPresentation,valuesFrom};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount);
else mount();
const boot=setInterval(()=>{
 if(window.GeoWorkspace?.state?.csrf&&$("toolbox-registry")){clearInterval(boot);load();}
},700);
const bootStop=setTimeout(()=>clearInterval(boot),20000);
if(typeof boot.unref==="function")boot.unref();
if(typeof bootStop.unref==="function")bootStop.unref();
})();
