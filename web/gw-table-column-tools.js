/* GeoWorkspace Attribute Table Column Tools — Custom Sort, Field Calculator, Geometry Calculator,
   Browse Statistics, Visualize Statistics, Summarize, and Delete Field.
   Strictly uses GWSystem / GWEditor / GWUI / GWAttributeTable and design-system tokens. */
(()=>{
"use strict";
if(window.GWColumnTools)return;
const tbl=()=>window.GWAttributeTable;
const rel=()=>window.GWTableRelations;
const toast=(msg,err=false)=>window.GeoWorkspace?.toast?.(msg,err);
const esc=v=>String(v??"").replace(/[\x00-\x1f&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]||" "));
const fmtNum=(n,digits=6)=>{
 if(n===null||n===undefined||!Number.isFinite(Number(n)))return "—";
 const val=Number(n);
 if(Number.isInteger(val))return val.toLocaleString("zh-CN");
 return Number(val.toFixed(digits)).toLocaleString("zh-CN",{maximumFractionDigits:digits});
};
const GEOM_LABELS={
 area:"面积",perimeter:"周长",length:"长度",
 centroid_x:"质心 X",centroid_y:"质心 Y",
 start_x:"起点 X",start_y:"起点 Y",
 end_x:"终点 X",end_y:"终点 Y"
};
const AREA_UNITS=[
 ["square_meters","平方米 (m²)"],
 ["square_kilometers","平方千米 (km²)"],
 ["hectares","公顷 (ha)"],
 ["acres","英亩 (acres)"],
 ["square_miles","平方英里 (mi²)"]
];
const LENGTH_UNITS=[
 ["meters","米 (m)"],
 ["kilometers","千米 (km)"],
 ["feet","英尺 (ft)"],
 ["miles","英里 (mi)"],
 ["degrees","度（WGS84）"]
];
const SUMMARY_LABELS={count:"计数",sum:"总和",avg:"平均值",min:"最小值",max:"最大值"};
const seriesColor=index=>"var(--gw-chart-"+(index%8+1)+")";
const fieldExpression=name=>"field("+JSON.stringify(name)+")";
const geometryField=field=>["Real","Integer","Integer64","String"].includes(field?.type)&&field.subtype!=="Boolean";

function openColumnDialog(title,body,buttons,cssClass,command){
 const shell=window.GWSystem.dialog(title,body,buttons);
 shell.querySelector(".gw-dialog").classList.add(cssClass);
 window.GWUI?.bind(shell);
 window.GWInteraction?.dialogOpened?.(command);
 return shell;
}
function tuneCalculationButtons(shell,busy){
 shell.setAttribute("aria-busy",String(busy));
 for(const button of shell.querySelectorAll(".gw-dialog-foot button")){
  if(button.textContent!=="取消")button.disabled=busy;
 }
}

function targetSpecForLayer(layer,selectedOnly=false){
 const session=window.GWEditor?.sessionFor(layer)||null;
 const selectedFids=tbl()?.activeLayer?.()===layer?tbl().getSelected():[];
 const remote=Boolean(session||tbl()?.isRemoteLayer?.(layer));
 const payload=session
  ?{sessionId:session.id,revision:session.revision,layer:layer.sourceLayer||layer.name}
  :remote
   ?{path:layer.sourcePath,layer:layer.sourceLayer}
   :{};
 if(selectedOnly)payload.selectedFids=selectedFids;
 return {layer,session,remote,selectedFids,payload};
}

function toFloatOrNull(v){
 if(v===null||v===undefined||typeof v==="boolean")return null;
 const n=Number(String(v).trim());
 return String(v).trim()!==""&&Number.isFinite(n)?n:null;
}

function localStatistics(layer,field,{selectedOnly=false,includeDistribution=false,bins=10,topN=20}={}){
 const sel=selectedOnly?new Set(tbl()?.getSelected?.()||[]):null;
 const numVals=[];
 const catCounts=new Map();
 let totalCount=0,nullCount=0,minLen=Infinity,maxLen=0;
 for(const row of layer.features||[]){
  if(sel&&!sel.has(String(row.id)))continue;
  totalCount++;
  const v=field==="__fid__"?row.id:row.properties?.[field];
  if(v===null||v===undefined||(typeof v==="number"&&!Number.isFinite(v))){
   nullCount++;
   continue;
  }
  const text=String(v);
  catCounts.set(text,(catCounts.get(text)||0)+1);
  if(text.length<minLen)minLen=text.length;
  if(text.length>maxLen)maxLen=text.length;
  const n=toFloatOrNull(v);
  if(n!==null)numVals.push(n);
 }
 const nonNull=totalCount-nullCount;
 const isNumeric=numVals.length>0,uniqueCount=catCounts.size;
 let minV=null,maxV=null,sumV=null,meanV=null,medianV=null,stdV=null,varV=null,histogram=null;
 if(isNumeric){
  const sorted=[...numVals].sort((a,b)=>a-b);
  minV=sorted[0];maxV=sorted[sorted.length-1];
  sumV=sorted.reduce((a,b)=>a+b,0);
  meanV=sumV/sorted.length;
  const mid=Math.floor(sorted.length/2);
  medianV=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  if(sorted.length>1){
   const sq=sorted.reduce((a,x)=>a+(x-meanV)**2,0);
   varV=sq/(sorted.length-1);
   stdV=Math.sqrt(varV);
  }else{varV=0;stdV=0;}
  if(includeDistribution){
   if(minV===maxV){
    histogram={bins:[minV,maxV+1],counts:[sorted.length],binWidth:1,minValue:minV,maxValue:maxV,totalCount:sorted.length};
   }else{
    const width=(maxV-minV)/bins;
    const edges=Array.from({length:bins+1},(_,i)=>minV+i*width);
    const counts=new Array(bins).fill(0);
    for(const v of sorted){
     const idx=Math.min(bins-1,Math.max(0,Math.floor((v-minV)/width)));
     counts[idx]++;
    }
    histogram={bins:edges,counts,binWidth:width,minValue:minV,maxValue:maxV,totalCount:sorted.length};
   }
  }
 }
 let categories=null;
 if(includeDistribution){
  if(nullCount)catCounts.set(null,nullCount);
  const sortedCats=[...catCounts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,topN);
  categories={
   labels:sortedCats.map(([key])=>key===null?"(空值)":key==="(空值)"&&nullCount?"(空值)（文本）":key),
   counts:sortedCats.map(([,count])=>count),totalCount,uniqueCount:catCounts.size
  };
 }
 return {
  field,totalCount,count:nonNull,numericCount:numVals.length,nullCount,uniqueCount,isNumeric,
  min:minV,max:maxV,sum:sumV,mean:meanV,median:medianV,stdDev:stdV,variance:varV,
  minLength:minLen===Infinity?0:minLen,maxLength:maxLen,histogram,categories
 };
}

function localSummarize(layer,groupField,valueField,summaryType,{selectedOnly=false,limit=2000}={}){
 const sel=selectedOnly?new Set(tbl()?.getSelected?.()||[]):null;
 const features=(layer.features||[]).filter(f=>!sel||sel.has(String(f.id)));
 const groups=new Map();
 for(const row of features){
  const rawG=row.properties?.[groupField];
  const label=rawG==null?null:String(rawG);
  let acc=groups.get(label);
  if(!acc){acc=[0,0,0,null,null];groups.set(label,acc);}
  acc[0]++;
  if(valueField){
   const n=toFloatOrNull(row.properties?.[valueField]);
   if(n!==null){
    acc[1]++;acc[2]+=n;
    if(acc[3]===null||n<acc[3])acc[3]=n;
    if(acc[4]===null||n>acc[4])acc[4]=n;
   }
  }
 }
 const keys=[...groups.keys()].sort((a,b)=>a===b?0:a===null?1:b===null?-1:a<b?-1:1);
 const rows=keys.slice(0,limit).map(g=>{
  const [count,numCount,sum,minV,maxV]=groups.get(g);
  let val=null;
  if(summaryType==="count")val=count;
  else if(numCount>0)val=summaryType==="sum"?sum:summaryType==="avg"?sum/numCount:summaryType==="min"?minV:maxV;
  const group=g===null?"(空值)":g==="(空值)"&&groups.has(null)?"(空值)（文本）":g;
  return {group,count,numericCount:numCount,value:val};
 });
 return {groupField,valueField,summaryType,totalRecords:features.length,totalGroups:keys.length,truncated:keys.length>limit,rows};
}

async function readColumnData(path,data,signal){
 const epoch="a"+crypto.randomUUID().replaceAll("-","");
 const cancel=()=>void window.GWSystem.api("/api/fs/cancel",{method:"POST",data:{epoch}}).catch(error=>{
  window.GWDiagnostics?.emit("web.gis","WARNING","ATTRIBUTE_CANCEL_REQUEST_FAILED",error.message);
 });
 signal.addEventListener("abort",cancel,{once:true});
 try{return await window.GWSystem.api(path,{method:"POST",signal,data:{...data,epoch}});}
 finally{signal.removeEventListener("abort",cancel);}
}
async function fetchStats(layer,field,opts){
 const spec=targetSpecForLayer(layer,opts.selectedOnly);
 if(!spec.remote)return localStatistics(layer,field,opts);
 return readColumnData("/api/attributes/statistics",{
  ...spec.payload,field,includeDistribution:Boolean(opts.includeDistribution),bins:opts.bins||10,topN:opts.topN||20
 },opts.signal);
}

async function fetchSummarize(layer,groupField,valueField,summaryType,opts){
 const spec=targetSpecForLayer(layer,opts.selectedOnly);
 if(!spec.remote)return localSummarize(layer,groupField,valueField,summaryType,opts);
 return readColumnData("/api/attributes/summarize",{
  ...spec.payload,groupField,valueField,summaryType,limit:opts.limit||2000
 },opts.signal);
}

/* ==================== 1. 自定义排序 ==================== */
async function openCustomSort(initialField=""){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const owner=window.GWDocuments?.activeId;
 const fields=await window.GWSystem.blocking("正在读取字段列表","spin",()=>rel()?.getLayerFields?.(layer)||
  (apiTable.fieldDisplay?.fields||[]).map(f=>({name:f,alias:apiTable.fieldLabel(f,layer)})));
 if(owner!==window.GWDocuments?.activeId||apiTable.activeLayer()!==layer)return;
 const colChoices=[{name:"__fid__",alias:"FID"},...fields.filter(f=>!String(f.name).startsWith("__gw_join__:"))];
 const existing=apiTable.getSortSpecs?.()||[];
 const initialRows=existing.length?existing:[{field:initialField||colChoices[0]?.name||"",ascending:true,caseSensitive:false}];

 const body=`
  <div class="gw-tool-stack">
   <div class="gw-rel-summary">
    <span>排序条件（从上到下优先级递减，最多 5 级）</span>
    <small>支持多字段组合及区分大小写</small>
   </div>
   <div id="gw-cs-list" class="gw-cs-list" role="listbox" aria-label="排序条件列表"></div>
   <div class="gw-cs-actions">
    <button type="button" class="gw-btn gw-btn-sm" id="gw-cs-add">+ 添加条件</button>
    <button type="button" class="gw-btn gw-btn-sm" id="gw-cs-up" disabled>上移</button>
    <button type="button" class="gw-btn gw-btn-sm" id="gw-cs-down" disabled>下移</button>
    <button type="button" class="gw-btn gw-btn-sm" id="gw-cs-clear" style="margin-left:auto">清除排序</button>
   </div>
   <div id="gw-cs-err" class="gw-editor-error" role="alert" hidden></div>
  </div>`;

 const shell=openColumnDialog("自定义排序 · "+layer.name,body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"应用排序",primary:true,run:()=>{
   const cards=[...shell.querySelectorAll(".gw-cs-card")];
   const err=shell.querySelector("#gw-cs-err");
   err.hidden=true;
   if(owner!==window.GWDocuments?.activeId||apiTable.activeLayer()!==layer){
    err.textContent="当前属性表已切换，请重新打开排序窗口";err.hidden=false;return;
   }
   const specs=[],seen=new Set();
   for(const card of cards){
    const field=card.querySelector(".gw-cs-field").value;
    if(seen.has(field)){err.textContent="存在重复排序字段："+field;err.hidden=false;return;}
    seen.add(field);
    specs.push({
     field,
     ascending:card.querySelector(".gw-cs-order").value==="asc",
     caseSensitive:card.querySelector(".gw-cs-case").checked
    });
   }
   if(apiTable.setSortSpecs(specs))window.GWSystem.closeDialog();
   else{err.textContent="排序字段已变化，请刷新属性表";err.hidden=false;}
  }}
 ],"gw-cs-dialog","attribute.custom-sort");

 const listEl=shell.querySelector("#gw-cs-list");
 const addBtn=shell.querySelector("#gw-cs-add");
 const upBtn=shell.querySelector("#gw-cs-up");
 const downBtn=shell.querySelector("#gw-cs-down");
 let selectedCard=null;

 const renumber=()=>{
  const cards=[...listEl.querySelectorAll(".gw-cs-card")];
  cards.forEach((c,i)=>{
   c.querySelector(".gw-cs-idx").textContent=String(i+1);
   c.classList.toggle("is-selected",c===selectedCard);
   c.setAttribute("aria-selected",String(c===selectedCard));
  });
  const idx=cards.indexOf(selectedCard);
  upBtn.disabled=idx<=0;
  downBtn.disabled=idx<0||idx>=cards.length-1;
  addBtn.disabled=cards.length>=5;
 };

 const addCard=(spec={field:colChoices[0]?.name||"",ascending:true,caseSensitive:false})=>{
  const card=document.createElement("div");
  card.className="gw-cs-card";
  card.setAttribute("role","option");
  card.innerHTML=`
   <span class="gw-cs-idx" aria-hidden="true"></span>
   <select class="gw-cs-field" aria-label="排序字段">${colChoices.map(f=>`<option value="${esc(f.name)}"${f.name===spec.field?" selected":""}>${esc(f.alias&&f.alias!==f.name?f.alias+" ("+f.name+")":f.name)}</option>`).join("")}</select>
   <select class="gw-cs-order" aria-label="排序方向">
    <option value="asc"${spec.ascending!==false?" selected":""}>升序</option>
    <option value="desc"${spec.ascending===false?" selected":""}>降序</option>
   </select>
   <label class="gw-checkline"><input type="checkbox" class="gw-cs-case"${spec.caseSensitive?" checked":""}/> 区分大小写</label>
   <button type="button" class="gw-btn gw-btn-sm gw-cs-del" aria-label="移除条件" data-gw-tip-desc="移除条件">✕</button>`;
  card.addEventListener("click",e=>{
   if(e.target.closest(".gw-cs-del"))return;
   selectedCard=card;renumber();
  });
  card.querySelector(".gw-cs-del").onclick=()=>{
   const next=card.nextElementSibling||card.previousElementSibling;
   card.remove();
   if(selectedCard===card)selectedCard=next||null;
   renumber();
  };
  listEl.append(card);
  window.GWUI?.bind(card);
  selectedCard=card;
  renumber();
 };

 initialRows.forEach(addCard);
 addBtn.onclick=()=>{if(listEl.children.length<5){const used=new Set([...listEl.querySelectorAll(".gw-cs-field")].map(s=>s.value));const next=colChoices.find(c=>!used.has(c.name))||colChoices[0];addCard({field:next?.name||"",ascending:true,caseSensitive:false});}};
 upBtn.onclick=()=>{const prev=selectedCard?.previousElementSibling;if(prev){listEl.insertBefore(selectedCard,prev);renumber();}};
 downBtn.onclick=()=>{const next=selectedCard?.nextElementSibling;if(next){listEl.insertBefore(next,selectedCard);renumber();}};
 shell.querySelector("#gw-cs-clear").onclick=()=>{listEl.replaceChildren();selectedCard=null;renumber();};
}

/* ==================== 2. 计算字段 ==================== */
const CALC_FUNCS=[
 {label:"field(\"名\")",insert:'field("")',tip:"读取指定字段的当前属性值"},
 {label:"coalesce(a, b)",insert:"coalesce(, )",tip:"返回第一个非 NULL 值"},
 {label:"concat(a, b, ...)",insert:'concat(, )',tip:"将多个值拼接为字符串"},
 {label:"if_else(条件, 真, 假)",insert:"if_else( > 0, , )",tip:"条件分支判断"},
 {label:"round(数, 位)",insert:"round(, 2)",tip:"四舍五入到指定小数位"},
 {label:"abs(数)",insert:"abs()",tip:"绝对值"},
 {label:"ceil(数)",insert:"ceil()",tip:"向上取整"},
 {label:"floor(数)",insert:"floor()",tip:"向下取整"},
 {label:"sqrt(数)",insert:"sqrt()",tip:"平方根"},
 {label:"pow(底, 幂)",insert:"pow(, )",tip:"幂运算"},
 {label:"min(a, b)",insert:"min(, )",tip:"最小值"},
 {label:"max(a, b)",insert:"max(, )",tip:"最大值"},
 {label:"upper(文本)",insert:"upper()",tip:"转为大写"},
 {label:"lower(文本)",insert:"lower()",tip:"转为小写"},
 {label:"trim(文本)",insert:"trim()",tip:"去除首尾空格"},
 {label:"length(文本)",insert:"length()",tip:"计算字符长度"},
 {label:"substr(文本, 始, 长)",insert:"substr(, 1, 4)",tip:"截取子串（从 1 开始计数）"},
 {label:"replace(文, 旧, 新)",insert:'replace(, "", "")',tip:"替换文本内容"},
 {label:"left(文本, 位)",insert:"left(, 2)",tip:"从左侧取字符"},
 {label:"right(文本, 位)",insert:"right(, 2)",tip:"从右侧取字符"},
 {label:"fid()",insert:"fid()",tip:"原始要素 FID"},
 {label:"rownum()",insert:"rownum()",tip:"本次计算的行序号"}
];

async function openFieldCalculator(initialField="",targetLayer=null){
 const apiTable=tbl(),layer=targetLayer||apiTable?.activeLayer?.()||window.GeoWorkspace?.state?.layer;
 if(!layer)return toast("请先打开图层或属性表",true);
 await window.GWEditor.flushCell();
 const session=window.GWEditor?.sessionFor(layer);
 if(!session||!["clean","dirty"].includes(session.state))return toast("请先点击“开启编辑”再计算字段",true);
 const allFields=session.schema;
 const writable=allFields.filter(f=>!f.readonly&&!apiTable?.isFieldReadOnly?.(layer,f.name)&&!apiTable?.isSystemField?.(f.name,layer));
 if(!writable.length)return toast("当前图层没有可写入的字段",true);

 const selectedFids=apiTable?.activeLayer?.()===layer?(apiTable.getSelected?.()||[]):[];
 const totalHint=session.info?.count;
 const preField=(initialField&&writable.some(f=>f.name===initialField))?initialField:writable[0].name;

 const body=`
  <div class="gw-tool-stack">
   <div class="gw-fc-top">
    <label class="gw-form-inline-row gw-fc-target-row"><span>目标字段</span>
     <select id="gw-fc-target">${writable.map(f=>`<option value="${esc(f.name)}"${f.name===preField?" selected":""}>${esc((f.alias?f.alias+" ":"")+f.name+" · "+f.type)}</option>`).join("")}</select>
    </label>
    <div class="gw-fc-scope" role="radiogroup" aria-label="计算范围">
     <span class="gw-fc-scope-lbl">范围：</span>
     <label class="gw-checkline"><input type="radio" name="gw-fc-scope" value="all" ${!selectedFids.length?"checked":""}/><span>全部记录${Number.isFinite(totalHint)?" ("+totalHint.toLocaleString("zh-CN")+")":""}</span></label>
     <label class="gw-checkline"><input type="radio" name="gw-fc-scope" value="selected" ${selectedFids.length?"checked":"disabled"}/><span>仅已选 (${selectedFids.length})</span></label>
    </div>
   </div>
   <div class="gw-fc-workbench">
    <aside class="gw-fc-side">
     <div class="gw-fc-tabs" role="tablist">
      <button type="button" class="gw-fc-tab is-active" data-fc-tab="fields" role="tab" aria-selected="true">字段</button>
      <button type="button" class="gw-fc-tab" data-fc-tab="funcs" role="tab" aria-selected="false">函数</button>
     </div>
     <input id="gw-fc-search" type="search" placeholder="筛选字段或函数…" aria-label="筛选字段或函数"/>
     <div id="gw-fc-sidebar-list" class="gw-fc-list"></div>
    </aside>
    <div class="gw-fc-main">
     <div class="gw-fc-ops" role="toolbar" aria-label="常用运算符">
      ${["+","-","*","/","%","==","!=",">","<","and","or","NULL"].map(op=>`<button type="button" class="gw-btn gw-btn-sm" data-fc-op="${esc(op==="and"||op==="or"?" "+op+" ":op)}">${esc(op)}</button>`).join("")}
     </div>
     <label class="gw-field">表达式（点击左侧字段或函数可插入）
      <textarea id="gw-fc-expr" rows="3" spellcheck="false" autocomplete="off" placeholder='例如：round(field("area") * 1.1, 3)'>${esc(fieldExpression(preField))}</textarea>
     </label>
     <div id="gw-fc-preview" class="gw-editor-feedback"></div>
    </div>
   </div>
  </div>`;

 const shell=openColumnDialog("计算字段 · "+layer.name,body,[
  {text:"生成预览",run:()=>void runCalc(true)},
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"应用计算",primary:true,run:()=>void runCalc(false)}
 ],"gw-fc-dialog","attribute.calculate-field");

 let activeTab="fields";
 const searchIn=shell.querySelector("#gw-fc-search");
 const listEl=shell.querySelector("#gw-fc-sidebar-list");
 const exprEl=shell.querySelector("#gw-fc-expr");
 const targetSel=shell.querySelector("#gw-fc-target");
 const previewEl=shell.querySelector("#gw-fc-preview");

 const insertSnippet=snippet=>{
  const start=exprEl.selectionStart??exprEl.value.length;
  const end=exprEl.selectionEnd??exprEl.value.length;
  exprEl.value=exprEl.value.slice(0,start)+snippet+exprEl.value.slice(end);
  const pos=start+snippet.length;
  exprEl.focus();
  exprEl.setSelectionRange(pos,pos);
 };

 const renderSide=()=>{
  const q=searchIn.value.trim().toLocaleLowerCase();
  listEl.replaceChildren();
  if(activeTab==="fields"){
   for(const f of allFields){
    const text=(f.name+" "+(f.alias||"")).toLocaleLowerCase();
    if(q&&!text.includes(q))continue;
    const b=document.createElement("button");
    b.type="button";b.className="gw-fc-item";b.setAttribute("data-gw-tip-desc",fieldExpression(f.name)+" ("+f.type+")");
    b.innerHTML=`<span>${esc(f.name)}</span><small>${esc(f.type)}</small>`;
    b.onclick=()=>insertSnippet(fieldExpression(f.name));
    listEl.append(b);
   }
  }else{
   for(const fn of CALC_FUNCS){
    if(q&&!fn.label.toLocaleLowerCase().includes(q)&&!fn.tip.toLocaleLowerCase().includes(q))continue;
    const b=document.createElement("button");
    b.type="button";b.className="gw-fc-item";b.setAttribute("data-gw-tip-desc",fn.tip);
    b.innerHTML=`<span>${esc(fn.label)}</span><small>${esc(fn.tip)}</small>`;
    b.onclick=()=>insertSnippet(fn.insert);
    listEl.append(b);
   }
  }
  window.GWUI?.bind(listEl);
 };

 shell.querySelectorAll("[data-fc-tab]").forEach(btn=>{
  btn.onclick=()=>{
   activeTab=btn.dataset.fcTab;
   shell.querySelectorAll("[data-fc-tab]").forEach(x=>{
    const on=x===btn;x.classList.toggle("is-active",on);x.setAttribute("aria-selected",String(on));
   });
   renderSide();
  };
 });
 searchIn.oninput=renderSide;
 shell.querySelectorAll("[data-fc-op]").forEach(btn=>{
  btn.onclick=()=>insertSnippet(btn.dataset.fcOp);
 });
 renderSide();

 async function runCalc(previewOnly){
  if(shell.getAttribute("aria-busy")==="true")return;
  const scope=shell.querySelector('input[name="gw-fc-scope"]:checked')?.value||"all";
  const field=targetSel.value;
  const expression=exprEl.value.trim();
  if(!expression){previewEl.textContent="请输入计算表达式";previewEl.classList.add("is-error");return;}
  if(scope==="selected"&&!selectedFids.length){previewEl.textContent="当前没有已选记录";previewEl.classList.add("is-error");return;}
  previewEl.classList.remove("is-error");
  previewEl.textContent=previewOnly?"正在计算预览…":"正在执行字段计算…";
  const data={field,expression,...(scope==="selected"?{fids:selectedFids}:{scope:"all"})};
  tuneCalculationButtons(shell,true);
  try{
   const res=await window.GWEditor.calculateDirect(layer,"calculate",data,{previewOnly,revision:session.revision});
   if(previewOnly){
    const rows=res.preview||[];
    previewEl.innerHTML=`<strong>计算预览 · ${fmtNum(res.count,0)} 条样本</strong><br>`+
     (rows.slice(0,12).map(r=>`<code>FID ${esc(r.fid)}</code>: ${esc(r.before??"NULL")} → <strong>${esc(r.after??"NULL")}</strong>`).join("<br>")||"无待更新记录");
   }else{
    if(shell.isConnected)window.GWSystem.closeDialog();
    window.GWB3TableUI?.recordLayerOperation?.(layer,{
     category:"批量操作",field,
     description:"计算字段："+field+" = "+expression.slice(0,48)+(expression.length>48?"…":""),
     status:"已应用到草稿"
    });
    toast("计算字段已写入草稿（支持 Ctrl+Z 撤销）");
   }
  }catch(err){
   previewEl.classList.add("is-error");
   previewEl.textContent=err?.message||"字段计算失败";
  }finally{tuneCalculationButtons(shell,false);}
 }
}

/* ==================== 3. 计算几何 ==================== */
async function openCalculateGeometry(field="",targetLayer=null){
 const apiTable=tbl(),layer=targetLayer||apiTable?.activeLayer?.()||window.GeoWorkspace?.state?.layer;
 if(!layer)return toast("请先打开属性表",true);
 if(layer.kind==="table")return toast("非空间表不支持计算几何",true);
 await window.GWEditor.flushCell();
 const session=window.GWEditor?.sessionFor(layer);
 if(!session||!["clean","dirty"].includes(session.state))return toast("请先点击“开启编辑”再计算几何",true);
 const writable=session.schema.filter(f=>geometryField(f)&&!f.readonly&&!apiTable?.isFieldReadOnly?.(layer,f.name)&&!apiTable?.isSystemField?.(f.name,layer));
 if(!writable.length)return toast("当前图层没有可写入的字段",true);

 const preField=(field&&writable.some(f=>f.name===field))?field:writable[0].name;
 const selectedFids=apiTable?.activeLayer?.()===layer?(apiTable.getSelected?.()||[]):[];
 const totalHint=session.info?.count;
 const kind=layer.kind==="point"?"point":layer.kind==="line"?"line":layer.kind==="polygon"?"polygon":"any";
 const types=kind==="point"
  ?["centroid_x","centroid_y"]
  :kind==="line"
   ?["length","centroid_x","centroid_y","start_x","start_y","end_x","end_y"]
   :kind==="polygon"
    ?["area","perimeter","centroid_x","centroid_y"]
    :["area","perimeter","length","centroid_x","centroid_y"];

 const body=`
  <div class="gw-tool-stack">
   <label class="gw-form-inline-row"><span>目标字段</span>
    <select id="gw-cg-field">${writable.map(f=>`<option value="${esc(f.name)}"${f.name===preField?" selected":""}>${esc((f.alias?f.alias+" ":"")+f.name+" ("+f.type+")")}</option>`).join("")}</select>
   </label>
   <div class="gw-form-inline-row"><span>计算范围</span>
    <div class="gw-checkrow-group" role="radiogroup">
     <label class="gw-checkline"><input type="radio" name="gw-cg-scope" value="all" ${!selectedFids.length?"checked":""}/><span>全部记录${Number.isFinite(totalHint)?"（"+totalHint.toLocaleString("zh-CN")+" 条）":""}</span></label>
     <label class="gw-checkline"><input type="radio" name="gw-cg-scope" value="selected" ${selectedFids.length?"checked":"disabled"}/><span>仅选中要素（${selectedFids.length} 条）</span></label>
    </div>
   </div>
   <div class="gw-form-inline-row gw-row-top"><span>计算类型</span>
    <div class="gw-cg-type-grid" role="radiogroup">${types.map((t,i)=>`
     <label class="gw-checkline gw-cg-type-pill"><input type="radio" name="gw-cg-type" value="${t}"${i===0?" checked":""}/><span>${esc(GEOM_LABELS[t]||t)}</span></label>`).join("")}
    </div>
   </div>
   <div class="gw-form-inline-row" id="gw-cg-unit-row">
    <label for="gw-cg-unit" id="gw-cg-unit-lbl">面积单位</label>
    <select id="gw-cg-unit"></select>
   </div>
   <div class="gw-form-inline-row gw-row-top"><span>坐标系统</span>
    <div class="gw-cg-crs-box">
     <div class="gw-checkrow-group" role="radiogroup">
      <label class="gw-checkline"><input type="radio" name="gw-cg-crs" value="wgs84_geodesic"/><span>WGS84 椭球大地测量</span></label>
      <label class="gw-checkline"><input type="radio" name="gw-cg-crs" value="layer" checked/><span>图层源坐标系</span></label>
      <label class="gw-checkline"><input type="radio" name="gw-cg-crs" value="projected_epsg"/><span>投影 EPSG</span></label>
     </div>
     <input id="gw-cg-epsg" type="number" min="1" max="999999" placeholder="输入投影 EPSG，例如 4549" hidden/>
    </div>
   </div>
   <div id="gw-cg-preview" class="gw-editor-feedback">选择参数后可直接计算，或先预览前若干条结果；计算结果作为一个整体可撤销的编辑步骤写入草稿。</div>
  </div>`;

 const shell=openColumnDialog("计算几何 · "+layer.name,body,[
  {text:"预览结果",run:()=>void runGeomCalc(true)},
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"确定计算",primary:true,run:()=>void runGeomCalc(false)}
 ],"gw-cg-dialog","attribute.calculate-geometry");

 const unitRow=shell.querySelector("#gw-cg-unit-row");
 const unitLbl=shell.querySelector("#gw-cg-unit-lbl");
 const unitSel=shell.querySelector("#gw-cg-unit");
 const epsgIn=shell.querySelector("#gw-cg-epsg");
 const prevBox=shell.querySelector("#gw-cg-preview");

 const syncUnits=()=>{
  const t=shell.querySelector('input[name="gw-cg-type"]:checked')?.value||types[0];
  const isArea=t==="area",hasUnit=isArea||t==="perimeter"||t==="length";
  unitRow.hidden=!hasUnit;
  if(hasUnit){
   unitLbl.textContent=isArea?"面积单位":"长度单位";
   const mode=shell.querySelector('input[name="gw-cg-crs"]:checked')?.value;
   const opts=isArea?AREA_UNITS:LENGTH_UNITS.filter(([value])=>value!=="degrees"||mode==="wgs84_geodesic");
   const previous=unitSel.value;
   unitSel.innerHTML=opts.map(([v,lbl])=>`<option value="${v}">${esc(lbl)}</option>`).join("");
   if(opts.some(([value])=>value===previous))unitSel.value=previous;
   unitSel.dispatchEvent(new Event("change"));
  }
 };
 const syncCrs=()=>{
  const mode=shell.querySelector('input[name="gw-cg-crs"]:checked')?.value;
  epsgIn.hidden=mode!=="projected_epsg";
  syncUnits();
 };
 shell.querySelectorAll('input[name="gw-cg-type"]').forEach(r=>r.onchange=syncUnits);
 shell.querySelectorAll('input[name="gw-cg-crs"]').forEach(r=>r.onchange=syncCrs);
 syncCrs();

 async function runGeomCalc(previewOnly){
  if(shell.getAttribute("aria-busy")==="true")return;
  const targetField=shell.querySelector("#gw-cg-field").value;
  const calcType=shell.querySelector('input[name="gw-cg-type"]:checked')?.value||types[0];
  const scope=shell.querySelector('input[name="gw-cg-scope"]:checked')?.value||"all";
  const crsMode=shell.querySelector('input[name="gw-cg-crs"]:checked')?.value||"layer";
  const isArea=calcType==="area";
  const unit=unitSel.value||(isArea?"square_meters":"meters");
  const data={
   field:targetField,
   calcType,
   areaUnit:isArea?unit:"square_meters",
   lengthUnit:!isArea&&!["centroid_x","centroid_y","start_x","start_y","end_x","end_y"].includes(calcType)?unit:"meters",
   crsMode,
   ...(scope==="selected"?{fids:selectedFids}:{})
  };
  if(crsMode==="projected_epsg"){
   const epsg=Number(epsgIn.value.trim());
   if(!Number.isInteger(epsg)||epsg<1||epsg>999999){
    prevBox.classList.add("is-error");
    prevBox.textContent="请输入有效的投影坐标系 EPSG 编号";
    return;
   }
   data.epsg=epsg;
  }
  prevBox.classList.remove("is-error");
  prevBox.textContent=previewOnly?"正在计算几何预览…":"正在执行几何计算…";
  tuneCalculationButtons(shell,true);
  try{
   const res=await window.GWEditor.calculateDirect(layer,"calculate_geometry",data,{previewOnly,revision:session.revision});
   if(previewOnly){
    const rows=res.preview||[];
    prevBox.innerHTML=`<strong>预览（示例 ${rows.length} 条${res.skipped?"，跳过无几何 "+res.skipped+" 条":""}）：</strong><br>`+
     (rows.slice(0,10).map(r=>`<code>FID ${esc(r.fid)}</code>: ${esc(r.before??"NULL")} → <strong>${esc(r.after??"NULL")}</strong>`).join("<br>")||"没有可用于计算的要素");
   }else{
    if(shell.isConnected)window.GWSystem.closeDialog();
    window.GWB3TableUI?.recordLayerOperation?.(layer,{
     category:"批量操作",field:targetField,
     description:"计算几何："+targetField+" ("+(GEOM_LABELS[calcType]||calcType)+"，"+(res.calculatedCount||0)+" 条)",
     status:"已应用到草稿"
    });
    toast("已计算 "+res.calculatedCount+" 条，跳过 "+res.skippedCount+" 条（可 Ctrl+Z 撤销）");
   }
  }catch(err){
   prevBox.classList.add("is-error");
   prevBox.textContent=err?.message||"计算几何失败";
  }finally{tuneCalculationButtons(shell,false);}
 }
}

/* ==================== 4. 浏览统计数据 ==================== */
async function openBrowseStats(field=""){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const targetField=field||apiTable.fieldDisplay?.fields?.[0]||"";
 if(!targetField)return toast("请指定统计字段",true);
 const label=apiTable.fieldLabel?.(targetField,layer)||targetField;
 const selectedCount=apiTable.selectedCount||0;
 let selectedOnly=Boolean(apiTable.selectedOnly&&selectedCount>0);
 let lastData=null,aborter=null;

 const body=`
  <div class="gw-tool-stack">
   <div class="gw-rel-summary">
    <span>图层：<strong>${esc(layer.name)}</strong> · 字段：<strong>${esc(label+(label!==targetField?" ("+targetField+")":""))}</strong></span>
    <div class="gw-checkrow-group" role="radiogroup">
     <label class="gw-checkline"><input type="radio" name="gw-bs-scope" value="all" ${!selectedOnly?"checked":""}/><span>全部记录</span></label>
     <label class="gw-checkline"><input type="radio" name="gw-bs-scope" value="selected" ${selectedOnly?"checked":""} ${!selectedCount?"disabled":""}/><span>仅选中 (${selectedCount})</span></label>
    </div>
   </div>
   <div id="gw-bs-body" class="gw-stats-wrap" aria-live="polite"></div>
  </div>`;

 const shell=openColumnDialog("浏览统计数据 · "+label,body,[
  {text:"可视化图表…",run:()=>{aborter?.abort();window.GWSystem.closeDialog();void openVisualizeStats(targetField);}},
  {text:"复制统计",run:async()=>{
   if(!lastData)return toast("暂无可复制的统计数据",true);
   const text=buildStatsRows(lastData).map(([k,v])=>`${k}\t${v}`).join("\r\n");
   const ok=await window.GWSystem.copyText(text);
   toast(ok?"已复制统计结果":"复制失败",!ok);
  }},
  {text:"关闭",primary:true,run:()=>{aborter?.abort();window.GWSystem.closeDialog();}}
 ],"gw-stats-dialog","attribute.browse-statistics");

 const host=shell.querySelector("#gw-bs-body");
 function buildStatsRows(d){
  const rows=[
   ["记录总数",fmtNum(d.totalCount,0)],
   ["非空记录数",fmtNum(d.count,0)],
   ["空值记录数",fmtNum(d.nullCount,0)],
   ["唯一值数量",fmtNum(d.uniqueCount,0)]
  ];
  if(d.isNumeric){
   if(d.numericCount!==d.count)rows.push(["参与数值统计",fmtNum(d.numericCount,0)]);
   rows.push(
    ["最小值",fmtNum(d.min)],
    ["最大值",fmtNum(d.max)],
    ["总和",fmtNum(d.sum)],
    ["平均值",fmtNum(d.mean)],
    ["中位数",fmtNum(d.median)],
    ["标准差",fmtNum(d.stdDev)],
    ["方差",fmtNum(d.variance)]
   );
  }else{
   rows.push(["最短文本长度",fmtNum(d.minLength,0)],["最长文本长度",fmtNum(d.maxLength,0)]);
  }
  return rows;
 }

 const load=async()=>{
  aborter?.abort();
  const request=aborter=new AbortController();
  lastData=null;
  host.innerHTML='<div class="gw-stats-wait"><span class="gw-spinner"></span><span>正在扫描计算统计数据…</span></div>';
  try{
   const data=await fetchStats(layer,targetField,{selectedOnly,signal:request.signal});
   if(request.signal.aborted||!shell.isConnected)return;
   lastData=data;
   const rows=buildStatsRows(data);
   host.innerHTML=`
    <table class="gw-stats-table">
     <thead><tr><th>统计项</th><th>值</th></tr></thead>
     <tbody>${rows.map(([k,v])=>`<tr><td>${esc(k)}</td><td class="gw-attr-number">${esc(v)}</td></tr>`).join("")}</tbody>
    </table>`;
  }catch(err){
   if(request.signal.aborted||!shell.isConnected)return;
   host.innerHTML=`<div class="gw-editor-error" role="alert">统计失败：${esc(err?.message||err)}</div>`;
  }
 };
 shell.querySelectorAll('input[name="gw-bs-scope"]').forEach(r=>r.onchange=()=>{selectedOnly=r.value==="selected";void load();});
 document.addEventListener("gw:dialog-closed",()=>aborter?.abort(),{once:true});
 void load();
}

/* ==================== 5. 可视化统计数据 ==================== */
async function openVisualizeStats(field=""){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const fields=apiTable.fieldDisplay?.fields?.length?apiTable.fieldDisplay.fields:(await rel()?.getLayerFields?.(layer)||[]).map(f=>f.name);
 const targetField=field&&fields.includes(field)?field:(fields[0]||"");
 if(!targetField)return toast("当前图层没有可统计的字段",true);
 const selectedCount=apiTable.selectedCount||0;
 let selectedOnly=Boolean(apiTable.selectedOnly&&selectedCount>0),currentField=targetField,chartType="auto";
 let statsData=null,aborter=null;

 const body=`
  <div class="gw-tool-stack">
   <div class="gw-vs-toolbar">
    <label class="gw-form-inline-row"><span>字段</span>
     <select id="gw-vs-field">${fields.map(f=>`<option value="${esc(f)}"${f===targetField?" selected":""}>${esc(apiTable.fieldLabel?.(f,layer)||f)}</option>`).join("")}</select>
    </label>
    <label class="gw-form-inline-row"><span>图表</span>
     <select id="gw-vs-type">
      <option value="histogram">直方图</option>
      <option value="bar">分类柱状图 (Top 20)</option>
      <option value="pie">分类饼图 (Top 8)</option>
     </select>
    </label>
    <label class="gw-form-inline-row" id="gw-vs-bins-wrap"><span>分组数</span>
     <input id="gw-vs-bins" type="number" min="2" max="50" value="10"/>
    </label>
    <div class="gw-checkrow-group" role="radiogroup">
     <label class="gw-checkline"><input type="radio" name="gw-vs-scope" value="all" ${!selectedOnly?"checked":""}/><span>全部</span></label>
     <label class="gw-checkline"><input type="radio" name="gw-vs-scope" value="selected" ${selectedOnly?"checked":""} ${!selectedCount?"disabled":""}/><span>已选(${selectedCount})</span></label>
    </div>
   </div>
   <div id="gw-vs-stage" class="gw-vs-stage" aria-live="polite"></div>
   <div id="gw-vs-summary" class="gw-rel-summary" style="font-size:11.5px"><span>准备就绪</span><small></small></div>
  </div>`;

 const shell=openColumnDialog("可视化统计数据 · "+layer.name,body,[
  {text:"关闭",primary:true,run:()=>{aborter?.abort();window.GWSystem.closeDialog();}}
 ],"gw-vs-dialog","attribute.visualize-statistics");

 const stage=shell.querySelector("#gw-vs-stage");
 const summary=shell.querySelector("#gw-vs-summary");
 const fieldSel=shell.querySelector("#gw-vs-field");
 const typeSel=shell.querySelector("#gw-vs-type");
 const binsWrap=shell.querySelector("#gw-vs-bins-wrap");
 const binsIn=shell.querySelector("#gw-vs-bins");

 function syncTypeOptions(isNum){
  const cur=typeSel.value;
  typeSel.innerHTML=(isNum?'<option value="histogram">数值直方图</option>':"")+
   '<option value="bar">分类柱状图 (Top 20)</option><option value="pie">分类饼图 (Top 8)</option>';
  if([...typeSel.options].some(o=>o.value===cur))typeSel.value=cur;
  else typeSel.value=isNum?"histogram":"bar";
  chartType=typeSel.value;
  typeSel.dispatchEvent(new Event("change"));
  binsWrap.hidden=chartType!=="histogram";
 }

 function drawChart(){
  if(!statsData)return;
  binsWrap.hidden=chartType!=="histogram"||!statsData.isNumeric;
  const mode=chartType==="histogram"&&statsData.isNumeric?"histogram":chartType==="pie"?"pie":"bar";
  const tip=stage.querySelector(".gw-vs-tip")||document.createElement("div");
  tip.className="gw-vs-tip";tip.hidden=true;

  if(mode==="histogram"&&statsData.histogram){
   const {bins:edges,counts,totalCount}=statsData.histogram;
   const maxC=Math.max(1,...counts);
   const W=660,H=270,PL=54,PR=18,PT=18,PB=46,PW=W-PL-PR,PH=H-PT-PB;
   const n=counts.length,step=PW/n,barW=Math.max(6,step-4);
   const ticks=[0,0.25,0.5,0.75,1].map(t=>({y:PT+PH*(1-t),val:Math.round(maxC*t)}));
   const bars=counts.map((c,i)=>{
    const h=(c/maxC)*PH,x=PL+i*step+(step-barW)/2,y=PT+PH-h;
    const lbl=`[${fmtNum(edges[i],3)}, ${fmtNum(edges[i+1],3)}]`;
    const pct=totalCount?((c*100)/totalCount).toFixed(1):"0.0";
    return `<g class="gw-vs-bar-g" data-tip="${esc(lbl+" · "+c.toLocaleString("zh-CN")+" 条 ("+pct+"%)")}">
     <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1,h).toFixed(1)}" rx="3" fill="${seriesColor(0)}"/>
     ${c>0&&n<=18?`<text x="${(x+barW/2).toFixed(1)}" y="${(y-4).toFixed(1)}" text-anchor="middle" class="gw-vs-lbl">${c}</text>`:""}
    </g>`;
   }).join("");
   const xTicks=[0,Math.floor(n/2),n].filter((v,i,a)=>a.indexOf(v)===i).map(idx=>
    `<text x="${(PL+(idx/n)*PW).toFixed(1)}" y="${H-14}" text-anchor="middle" class="gw-vs-axis">${esc(fmtNum(edges[idx],2))}</text>`).join("");
   stage.innerHTML=`<svg viewBox="0 0 ${W} ${H}" class="gw-vs-svg" role="img" aria-label="数值分布直方图">
    ${ticks.map(t=>`<line x1="${PL}" y1="${t.y.toFixed(1)}" x2="${W-PR}" y2="${t.y.toFixed(1)}" class="gw-vs-grid"/><text x="${PL-6}" y="${(t.y+4).toFixed(1)}" text-anchor="end" class="gw-vs-axis">${t.val}</text>`).join("")}
    <line x1="${PL}" y1="${PT}" x2="${PL}" y2="${PT+PH}" class="gw-vs-base"/>
    <line x1="${PL}" y1="${PT+PH}" x2="${W-PR}" y2="${PT+PH}" class="gw-vs-base"/>
    ${bars}${xTicks}</svg>`;
  }else if(mode==="pie"&&statsData.categories?.labels.length){
   const rawL=statsData.categories.labels,rawC=statsData.categories.counts;
   const topL=rawL.slice(0,8),topC=rawC.slice(0,8);
   const shownSum=topC.reduce((a,b)=>a+b,0);
   const rest=Math.max(0,(statsData.totalCount||shownSum)-shownSum);
   if(rest>0){topL.push("其他 ("+(statsData.categories.uniqueCount-topL.length)+"类)");topC.push(rest);}
   const sum=Math.max(1,topC.reduce((a,b)=>a+b,0));
   let ang=-Math.PI/2;
   const cx=165,cy=135,r=96,ri=46;
   const paths=topC.map((c,i)=>{
    const slice=(c/sum)*Math.PI*2;
    const end=ang+slice,large=slice>Math.PI?1:0;
    const x1=cx+r*Math.cos(ang),y1=cy+r*Math.sin(ang),x2=cx+r*Math.cos(end),y2=cy+r*Math.sin(end);
    const ix1=cx+ri*Math.cos(end),iy1=cy+ri*Math.sin(end),ix2=cx+ri*Math.cos(ang),iy2=cy+ri*Math.sin(ang);
    const d=topC.length===1
     ?`M ${cx} ${cy-r} A ${r} ${r} 0 1 1 ${cx-0.01} ${cy-r} L ${cx-0.01} ${cy-ri} A ${ri} ${ri} 0 1 0 ${cx} ${cy-ri} Z`
     :`M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${ix1.toFixed(2)} ${iy1.toFixed(2)} A ${ri} ${ri} 0 ${large} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)} Z`;
    ang=end;
    const pct=((c*100)/sum).toFixed(1);
    return `<path d="${d}" fill="${seriesColor(i)}" class="gw-vs-bar-g" data-tip="${esc(topL[i]+" · "+c.toLocaleString("zh-CN")+" 条 ("+pct+"%)")}"/>`;
   }).join("");
   const legend=topL.map((l,i)=>{
    const pct=((topC[i]*100)/sum).toFixed(1);
    return `<div class="gw-vs-leg-row"><i style="background:${seriesColor(i)}"></i><span data-gw-tip-desc="${esc(l)}">${esc(l)}</span><small>${topC[i].toLocaleString("zh-CN")} (${pct}%)</small></div>`;
   }).join("");
   stage.innerHTML=`<div class="gw-vs-pie-wrap"><svg viewBox="0 0 330 270" class="gw-vs-svg-pie">${paths}<text x="${cx}" y="${cy+4}" text-anchor="middle" class="gw-vs-lbl">${sum.toLocaleString("zh-CN")} 条</text></svg><div class="gw-vs-legend">${legend}</div></div>`;
  }else if(statsData.categories?.labels.length){
   const labels=statsData.categories.labels,counts=statsData.categories.counts;
   const maxC=Math.max(1,...counts),total=Math.max(1,statsData.totalCount||counts.reduce((a,b)=>a+b,0));
   const n=counts.length,rowH=Math.max(20,Math.min(28,Math.floor(250/Math.max(1,n))));
   const H=Math.max(160,n*rowH+26),W=660,PL=148,PR=76,PW=W-PL-PR;
   const rowsSvg=labels.map((lbl,i)=>{
    const y=12+i*rowH,w=(counts[i]/maxC)*PW,pct=((counts[i]*100)/total).toFixed(1);
    const short=lbl.length>14?lbl.slice(0,13)+"…":lbl;
    return `<g class="gw-vs-bar-g" data-tip="${esc(lbl+" · "+counts[i].toLocaleString("zh-CN")+" 条 ("+pct+"%)")}">
     <text x="${PL-8}" y="${y+14}" text-anchor="end" class="gw-vs-axis">${esc(short)}</text>
     <rect x="${PL}" y="${y+3}" width="${Math.max(2,w).toFixed(1)}" height="${rowH-8}" rx="3" fill="${seriesColor(i)}"/>
     <text x="${(PL+w+6).toFixed(1)}" y="${y+14}" class="gw-vs-lbl">${counts[i].toLocaleString("zh-CN")} (${pct}%)</text>
    </g>`;
   }).join("");
   stage.innerHTML=`<svg viewBox="0 0 ${W} ${H}" class="gw-vs-svg">${rowsSvg}</svg>`;
  }else{
   stage.innerHTML='<div class="gw-stats-wait">当前范围无可视化数据</div>';
  }
  stage.append(tip);
  stage.querySelectorAll(".gw-vs-bar-g").forEach(el=>{
   el.addEventListener("pointerenter",e=>{
    tip.textContent=el.dataset.tip||"";tip.hidden=false;
    const rect=stage.getBoundingClientRect();
    tip.style.left=Math.max(8,Math.min(rect.width-180,e.clientX-rect.left+10))+"px";
    tip.style.top=Math.max(8,e.clientY-rect.top-28)+"px";
   });
   el.addEventListener("pointerleave",()=>{tip.hidden=true;});
  });
  summary.innerHTML=`<span>共 ${fmtNum(statsData.totalCount,0)} 条 · 唯一值 ${fmtNum(statsData.uniqueCount,0)} 个 · 空值 ${fmtNum(statsData.nullCount,0)} 条</span>`+
   (statsData.isNumeric?`<small>均值 ${fmtNum(statsData.mean,3)} · 中位数 ${fmtNum(statsData.median,3)} · 标准差 ${fmtNum(statsData.stdDev,3)}</small>`:"<small>文本 / 分类字段</small>");
 }

 const load=async()=>{
  aborter?.abort();
  const request=aborter=new AbortController();
  statsData=null;
  stage.innerHTML='<div class="gw-stats-wait"><span class="gw-spinner"></span><span>正在计算分布统计…</span></div>';
  try{
   const b=Math.max(2,Math.min(50,Math.round(Number(binsIn.value)||10)));
   const data=await fetchStats(layer,currentField,{selectedOnly,includeDistribution:true,bins:b,topN:20,signal:request.signal});
   if(request.signal.aborted||!shell.isConnected)return;
   statsData=data;
   syncTypeOptions(statsData.isNumeric);
  }catch(err){
   if(request.signal.aborted||!shell.isConnected)return;
   stage.innerHTML=`<div class="gw-editor-error">${esc(err?.message||err)}</div>`;
  }
 };

 fieldSel.onchange=()=>{currentField=fieldSel.value;void load();};
 typeSel.onchange=()=>{chartType=typeSel.value;binsWrap.hidden=chartType!=="histogram";drawChart();};
 binsIn.onchange=()=>{binsIn.value=String(Math.max(2,Math.min(50,Math.round(Number(binsIn.value)||10))));void load();};
 shell.querySelectorAll('input[name="gw-vs-scope"]').forEach(r=>r.onchange=()=>{selectedOnly=r.value==="selected";void load();});
 document.addEventListener("gw:dialog-closed",()=>aborter?.abort(),{once:true});
 void load();
}

/* ==================== 6. 汇总 ==================== */
async function openSummarize(initialField=""){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const fields=apiTable.fieldDisplay?.fields?.length?apiTable.fieldDisplay.fields:(await rel()?.getLayerFields?.(layer)||[]).map(f=>f.name);
 const groupDefault=initialField&&fields.includes(initialField)?initialField:(fields[0]||"");
 if(!groupDefault)return toast("当前图层没有可汇总的字段",true);
 const selectedCount=apiTable.selectedCount||0;
 let selectedOnly=Boolean(apiTable.selectedOnly&&selectedCount>0),lastResult=null,aborter=null;

 const body=`
  <div class="gw-tool-stack">
   <div class="gw-rel-summary">
    <span>图层：<strong>${esc(layer.name)}</strong></span>
    <div class="gw-checkrow-group" role="radiogroup">
     <label class="gw-checkline"><input type="radio" name="gw-sum-scope" value="all" ${!selectedOnly?"checked":""}/><span>全部记录</span></label>
     <label class="gw-checkline"><input type="radio" name="gw-sum-scope" value="selected" ${selectedOnly?"checked":""} ${!selectedCount?"disabled":""}/><span>仅选中 (${selectedCount})</span></label>
    </div>
   </div>
   <div class="gw-sum-controls">
    <label class="gw-field">分组字段<select id="gw-sum-group">${fields.map(f=>`<option value="${esc(f)}"${f===groupDefault?" selected":""}>${esc(apiTable.fieldLabel?.(f,layer)||f)}</option>`).join("")}</select></label>
    <label class="gw-field">值字段<select id="gw-sum-value"><option value="">(无 · 仅计数)</option>${fields.map(f=>`<option value="${esc(f)}">${esc(apiTable.fieldLabel?.(f,layer)||f)}</option>`).join("")}</select></label>
    <label class="gw-field">汇总方式<select id="gw-sum-type">${Object.entries(SUMMARY_LABELS).map(([k,v])=>`<option value="${k}">${esc(v)}</option>`).join("")}</select></label>
   </div>
   <div id="gw-sum-wrap" class="gw-stats-wrap" aria-live="polite"></div>
   <div id="gw-sum-note" class="gw-find-edit-hint"></div>
  </div>`;

 const shell=openColumnDialog("汇总 · "+layer.name,body,[
  {text:"导出 CSV",run:async()=>{
   if(!lastResult?.rows?.length)return toast("没有可导出的汇总数据",true);
   const modeLabel=SUMMARY_LABELS[lastResult.summaryType]||"值";
   const columns=[{key:"group",label:lastResult.groupField},{key:"count",label:"记录数"}];
   if(lastResult.summaryType!=="count")columns.push({key:"value",label:lastResult.valueField+" · "+modeLabel});
   const features=lastResult.rows.map((properties,id)=>({id,properties}));
   const label=lastResult.truncated?
    "导出预览的 "+fmtNum(features.length,0)+" 个分组（共 "+fmtNum(lastResult.totalGroups,0)+" 个）":
    "导出 "+fmtNum(features.length,0)+" 个分组";
   try{await window.GWTableTools.openSummaryExport({layer,columns,features,label});}
   catch(error){toast(error.message||"准备汇总导出失败",true);}
  }},
  {text:"关闭",primary:true,run:()=>{aborter?.abort();window.GWSystem.closeDialog();}}
 ],"gw-sum-dialog","attribute.summarize");

 const grpSel=shell.querySelector("#gw-sum-group");
 const valSel=shell.querySelector("#gw-sum-value");
 const typeSel=shell.querySelector("#gw-sum-type");
 const wrap=shell.querySelector("#gw-sum-wrap");
 const note=shell.querySelector("#gw-sum-note");

 const run=async()=>{
  aborter?.abort();lastResult=null;
  const summaryType=typeSel.value,groupField=grpSel.value,valueField=summaryType==="count"?"":valSel.value;
  valSel.disabled=summaryType==="count";
  const withValue=summaryType!=="count";
  note.textContent="";
  if(summaryType!=="count"&&!valueField){
   wrap.innerHTML='<div class="gw-stats-wait">选择“'+esc(SUMMARY_LABELS[summaryType])+'”时请先指定值字段</div>';
   return;
  }
  const request=aborter=new AbortController();
  wrap.innerHTML='<div class="gw-stats-wait"><span class="gw-spinner"></span><span>正在扫描分组汇总…</span></div>';
  try{
   const data=await fetchSummarize(layer,groupField,valueField,summaryType,{selectedOnly,limit:2000,signal:request.signal});
   if(request.signal.aborted||!shell.isConnected)return;
   lastResult=data;
   const valTitle=valueField?`${valueField} (${SUMMARY_LABELS[summaryType]})`:SUMMARY_LABELS[summaryType];
   wrap.innerHTML=`
    <table class="gw-stats-table">
     <thead><tr><th>${esc(groupField)}</th><th>记录数</th>${withValue?`<th>${esc(valTitle)}</th>`:""}</tr></thead>
     <tbody>${data.rows.map(r=>`<tr><td>${esc(r.group)}</td><td class="gw-attr-number">${fmtNum(r.count,0)}</td>${withValue?`<td class="gw-attr-number">${fmtNum(r.value)}</td>`:""}</tr>`).join("")||
      `<tr><td colspan="${withValue?3:2}">无汇总结果</td></tr>`}</tbody>
    </table>`;
   note.textContent=`共 ${fmtNum(data.totalGroups,0)} 个分组，累计 ${fmtNum(data.totalRecords,0)} 条记录`+
    (data.truncated?"（仅预览并导出前 2,000 个分组）":"");
  }catch(err){
   if(request.signal.aborted||!shell.isConnected)return;
   wrap.innerHTML=`<div class="gw-editor-error" role="alert">汇总失败：${esc(err?.message||err)}</div>`;
  }
 };

 grpSel.onchange=()=>void run();
 valSel.onchange=()=>void run();
 typeSel.onchange=()=>void run();
 shell.querySelectorAll('input[name="gw-sum-scope"]').forEach(r=>r.onchange=()=>{selectedOnly=r.value==="selected";void run();});
 document.addEventListener("gw:dialog-closed",()=>aborter?.abort(),{once:true});
 void run();
}

/* ==================== 7. 删除字段 ==================== */
async function deleteField(field,targetLayer=null){
 const apiTable=tbl(),layer=targetLayer||apiTable?.activeLayer?.();
 if(!layer||!field)return;
 const session=window.GWEditor?.sessionFor(layer);
 if(!session||!["clean","dirty"].includes(session.state))return toast("请先点击“开启编辑”再删除字段",true);
 if(!window.GWEditor.canDeleteField(layer,field))return toast("当前来源或字段不允许删除",true);
 if(session.dirty||window.GWFieldManager?.hasDraft(layer)){
  openColumnDialog("请先处理编辑草稿",`<div class="gw-find-body"><p class="gw-info">请先保存或放弃「${esc(layer.name)}」的要素与字段草稿，再删除字段。</p></div>`,[
   {text:"关闭",run:()=>window.GWSystem.closeDialog()},
   {text:"打开字段管理",primary:true,run:()=>{window.GWSystem.closeDialog();window.GWEditor.manageFields?.(layer);}}
  ],"gw-delete-field-dialog","attribute.delete-field");
  return;
 }
 openColumnDialog("删除字段确认",`<div class="gw-find-body">
  <p class="gw-info">确定从图层 <strong>${esc(layer.name)}</strong> 中永久删除字段 <strong>${esc(field)}</strong> 及其全部属性值吗？</p>
  <p class="gw-hint-callout">提示：字段结构变更将直接写回当前数据源并刷新属性表，删除后不可通过属性撤销恢复。</p>
 </div>`,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"确认删除",primary:true,run:async()=>{
   window.GWSystem.closeDialog();
   try{
    await window.GWEditor.deleteSingleField(layer,field,session.revision);
    toast("已永久删除字段："+field);
   }catch(err){
    toast("删除字段失败："+(err?.message||err),true);
   }
  }}
 ],"gw-delete-field-dialog","attribute.delete-field");
}

window.GWColumnTools=Object.freeze({
 openCustomSort,openFieldCalculator,openCalculateGeometry,canCalculateGeometry:geometryField,
 openBrowseStats,openVisualizeStats,openSummarize,deleteField
});
})();
