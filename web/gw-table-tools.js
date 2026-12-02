/* GeoWorkspace Attribute Table Tools: Find/Replace, Goto Row, Export, Print.
   Registers onto GWB3TableMenu while preserving GWInteraction & GWEditor authority. */
(()=>{
"use strict";
if(window.GWTableTools)return;

const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const tbl=()=>window.GWAttributeTable;
const rel=()=>window.GWTableRelations;
const toast=(m,e=false)=>window.GeoWorkspace?.toast?.(m,e);

let findWin=null;
let findAbort=null;
let findEpoch="";
let findState={matches:[],index:-1,truncated:false,totalMatches:0,query:"",field:"__all__",matchMode:"contains",matchCase:false,layerId:"",docId:""};

function clientMatches(source,needle,mode,matchCase){
 let a=source==null?"":String(source);
 let b=needle==null?"":String(needle);
 if(!matchCase){a=a.toLocaleLowerCase();b=b.toLocaleLowerCase();}
 if(mode==="whole")return a===b;
 if(mode==="starts_with")return a.startsWith(b);
 if(mode==="ends_with")return a.endsWith(b);
 return a.includes(b);
}

function cancelPendingFind(){
 if(findAbort){findAbort.abort();findAbort=null;}
 if(findEpoch){
  const e=findEpoch;findEpoch="";
  void window.GWSystem.api("/api/fs/cancel",{method:"POST",data:{epoch:e}}).catch(()=>{});
 }
}

function closeFindDialog(){
 cancelPendingFind();
 if(findWin){
  findWin.remove();
  findWin=null;
  window.GWInteraction?.dialogClosed?.();
 }
}

async function openFindReplaceDialog(){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 closeFindDialog();

 const nativeFields=await rel().getLayerFields(layer);
 const joinCols=rel().joinColumns(layer);
 const pageInfo=apiTable.getPageInfo?.()||{};
 const useAlias=apiTable.fieldDisplay?.alias;

 const fieldOptions=[
  {value:"__all__",label:"全部字段（仅查找）",editable:false},
  ...nativeFields.map(f=>({
   value:f.name,
   label:(useAlias&&f.alias?f.alias+" ("+f.name+")":f.name)+(f.readonly?" [只读]":""),
   editable:!f.readonly
  })),
  ...joinCols.map(c=>({
   value:c.key,
   label:rel().joinColumnLabel(layer,c.key,useAlias)+" [连接·只读]",
   editable:false
  }))
 ];
 const fieldMeta=new Map(fieldOptions.map(o=>[o.value,o]));

 const box=document.createElement("section");
 box.id="gw-find-replace-dialog";
 box.className="gw-dialog gw-find-float";
 box.setAttribute("role","dialog");
 box.setAttribute("aria-modal","false");
 box.setAttribute("aria-label","查找和替换");
 box.innerHTML=`
  <header class="gw-dialog-head">
   <div><span class="gw-mini-label">ATTRIBUTE SEARCH &amp; REPLACE</span><h3>查找和替换 · ${esc(layer.name)}</h3></div>
   <button type="button" class="gw-x" id="gw-fr-close" aria-label="关闭">✕</button>
  </header>
  <div class="gw-dialog-body gw-find-body">
   <label class="gw-form-inline-row"><span>查找内容</span><input id="gw-fr-find" maxlength="500" placeholder="输入要查找的文本或数值" value="${esc(findState.query)}"/></label>
   <label class="gw-form-inline-row"><span>替换为</span><input id="gw-fr-replace" maxlength="2000" placeholder="输入替换内容（可留空）"/></label>
   <div class="gw-grid2">
    <label class="gw-field">目标字段<select id="gw-fr-field">${fieldOptions.map(o=>`<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select></label>
    <label class="gw-field">匹配模式<select id="gw-fr-mode">
     <option value="contains">包含</option>
     <option value="whole">整个字段</option>
     <option value="starts_with">开头是</option>
     <option value="ends_with">结尾是</option>
    </select></label>
   </div>
   <div class="gw-checkrow-group">
    <label class="gw-checkline"><input type="checkbox" id="gw-fr-case"/> 区分大小写</label>
    <span class="gw-find-edit-hint" id="gw-fr-scope-note">${pageInfo.selectedOnly?"作用域：仅已选记录":"作用域：全表记录"}</span>
   </div>
   <div id="gw-fr-status" class="gw-find-status is-empty" role="status">输入关键字后点击“查找”，支持跨分页定位。</div>
   <div id="gw-fr-edit-hint" class="gw-find-edit-hint"></div>
  </div>
  <footer class="gw-dialog-foot">
   <div class="gw-find-nav-actions">
    <button type="button" class="gw-btn gw-primary" id="gw-fr-btn-find">查找</button>
    <button type="button" class="gw-btn" id="gw-fr-btn-prev" disabled>上一个</button>
    <button type="button" class="gw-btn" id="gw-fr-btn-next" disabled>下一个</button>
   </div>
   <div class="gw-find-replace-actions">
    <button type="button" class="gw-btn" id="gw-fr-btn-replace" disabled>替换</button>
    <button type="button" class="gw-btn" id="gw-fr-btn-replace-all" disabled>替换全部</button>
   </div>
  </footer>`;

 (document.getElementById("gw-system-root")||document.body).append(box);
 findWin=box;
 window.GWInteraction?.dialogOpened?.("attribute.find-replace");

 const selField=box.querySelector("#gw-fr-field");
 const selMode=box.querySelector("#gw-fr-mode");
 const chkCase=box.querySelector("#gw-fr-case");
 const inpFind=box.querySelector("#gw-fr-find");
 const inpRepl=box.querySelector("#gw-fr-replace");
 const statusEl=box.querySelector("#gw-fr-status");
 const editHintEl=box.querySelector("#gw-fr-edit-hint");
 const btnFind=box.querySelector("#gw-fr-btn-find");
 const btnPrev=box.querySelector("#gw-fr-btn-prev");
 const btnNext=box.querySelector("#gw-fr-btn-next");
 const btnRepl=box.querySelector("#gw-fr-btn-replace");
 const btnReplAll=box.querySelector("#gw-fr-btn-replace-all");

 if(fieldOptions.some(o=>o.value===findState.field))selField.value=findState.field;
 selMode.value=findState.matchMode||"contains";
 chkCase.checked=Boolean(findState.matchCase);
 setTimeout(()=>inpFind.focus(),0);

 box.querySelector("#gw-fr-close").onclick=closeFindDialog;

 // Subtle titlebar drag within viewport bounds
 const head=box.querySelector(".gw-dialog-head");
 let drag=null;
 head.addEventListener("pointerdown",e=>{
  if(e.target.closest("button")||e.button!==0)return;
  const r=box.getBoundingClientRect();
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:r.left,top:r.top};
  head.setPointerCapture(e.pointerId);
 });
 head.addEventListener("pointermove",e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const x=Math.max(8,Math.min(window.innerWidth-box.offsetWidth-8,drag.left+e.clientX-drag.x));
  const y=Math.max(8,Math.min(window.innerHeight-120,drag.top+e.clientY-drag.y));
  box.style.left=x+"px";box.style.top=y+"px";box.style.right="auto";
 });
 head.addEventListener("pointerup",e=>{if(drag?.id===e.pointerId)drag=null;});
 head.addEventListener("pointercancel",e=>{if(drag?.id===e.pointerId)drag=null;});

 function refreshButtons(){
  const curLayer=tbl()?.activeLayer?.();
  const hasMatches=findState.matches.length>0&&findState.layerId===curLayer?.id;
  btnPrev.disabled=!hasMatches;
  btnNext.disabled=!hasMatches;

  const targetVal=selField.value;
  const meta=fieldMeta.get(targetVal);
  const sess=window.GWEditor?.sessionFor?.(curLayer);
  let reason="";
  if(!curLayer)reason="当前属性表已关闭";
  else if(targetVal==="__all__")reason="仅查找模式下选择了“全部字段”，指定可写字段后即可启用替换。";
  else if(targetVal.startsWith("__gw_join__:"))reason="连接字段来源于外部表，始终为只读，不能直接替换。";
  else if(meta&&!meta.editable)reason="该字段为只读属性字段，不能替换。";
  else if(!sess)reason="当前处于只读浏览模式；请先在“编辑”选项卡开启编辑会话后执行替换。";
  else if(sess.info?.canUpdate===false)reason="当前数据源不支持属性修改。";

  const canReplace=!reason&&Boolean(inpFind.value.trim());
  btnRepl.disabled=!(canReplace&&hasMatches&&findState.index>=0&&findState.index<findState.matches.length);
  btnReplAll.disabled=!canReplace;
  editHintEl.textContent=reason||"编辑会话已就绪，替换将生成单条可撤销编辑命令（Ctrl+Z 可撤销）。";
  const pInfo=tbl()?.getPageInfo?.();
  const scopeEl=box.querySelector("#gw-fr-scope-note");
  if(scopeEl&&pInfo)scopeEl.textContent=pInfo.selectedOnly?"作用域：仅已选记录（"+(tbl()?.selectedCount||0)+" 条）":"作用域：全表记录";
 }

 function showMatchAt(idx){
  if(!findState.matches.length){
   statusEl.className="gw-find-status";
   statusEl.textContent="未找到匹配「"+findState.query+"」的记录。";
   refreshButtons();
   return;
  }
  const len=findState.matches.length;
  findState.index=((idx%len)+len)%len;
  const m=findState.matches[findState.index];
  const label=tbl()?.fieldLabel?.(m.field)||m.field;
  const truncNote=findState.truncated?"（展示前 "+len+" / 共 "+findState.totalMatches+" 项）":"";
  statusEl.className="gw-find-status";
  statusEl.textContent="第 "+(findState.index+1)+" / "+len+" 个匹配 · 第 "+(m.rowIndex+1)+" 行 · 字段 "+label+truncNote;
  tbl()?.focusMatch?.({fid:m.fid,rowIndex:m.rowIndex,field:m.field});
  refreshButtons();
 }

 async function executeSearch({silent=false}={}){
  const curLayer=tbl()?.activeLayer?.();
  if(!curLayer)return toast("当前属性表已关闭",true);
  const query=inpFind.value.trim();
  if(!query){
   statusEl.className="gw-find-status is-error";
   statusEl.textContent="请输入要查找的内容。";
   inpFind.focus();
   return false;
  }
  const field=selField.value,matchMode=selMode.value,matchCase=chkCase.checked;
  const pInfo=tbl()?.getPageInfo?.()||{};
  const selectedFids=pInfo.selectedOnly?(tbl()?.getSelected?.()||[]):null;
  const docNow=window.GWDocuments?.activeId||"map";

  cancelPendingFind();
  btnFind.disabled=true;
  statusEl.className="gw-find-status";
  statusEl.textContent="正在全表检索，请稍候…";
  try{
   let result;
   if(!curLayer.sourcePath&&!window.GWEditor?.sessionFor?.(curLayer)){
    const rawRows=curLayer.features||[];
    const filterQ=(pInfo.filter||"").trim().toLowerCase();
    const selSet=selectedFids?new Set(selectedFids):null;
    const rows=rawRows.filter(f=>{
     if(selSet&&!selSet.has(String(f.id)))return false;
     if(filterQ&&!Object.values(f.properties||{}).some(v=>String(v).toLowerCase().includes(filterQ)))return false;
     return true;
    });
    const scanCols=field==="__all__"
     ?(pInfo.displayedFields?.length?pInfo.displayedFields:nativeFields.map(f=>f.name))
     :[field];
    const matches=[];let total=0,truncated=false;
    for(let ri=0;ri<rows.length;ri++){
     const row=rows[ri];
     for(const col of scanCols){
      const val=col.startsWith("__gw_join__:")?rel().joinedCellValue(curLayer,row,col):row.properties?.[col];
      const text=val==null?"":String(val);
      if(clientMatches(text,query,matchMode,matchCase)){
       total++;
       if(matches.length<2000)matches.push({fid:String(row.id),rowIndex:ri,field:col,value:text.slice(0,200)});
       else truncated=true;
      }
     }
    }
    result={matches,totalMatches:total,truncated};
   }else{
    findAbort=new AbortController();
    findEpoch="f"+(globalThis.crypto?.randomUUID?.()?.replaceAll("-","")||Date.now().toString(36));
    result=await window.GWSystem.api("/api/attributes/find",{
     method:"POST",
     signal:findAbort.signal,
     data:{
      source:rel().layerSourcePayload(curLayer),
      query,
      field,
      matchMode,
      matchCase,
      selectedFids,
      visibleFields:pInfo.displayedFields||[],
      joins:rel().joinsPayloadForBackend(curLayer),
      epoch:findEpoch
     }
    });
    findAbort=null;findEpoch="";
   }
   findState={
    matches:result.matches||[],
    index:-1,
    truncated:Boolean(result.truncated),
    totalMatches:result.totalMatches??(result.matches?.length||0),
    query,field,matchMode,matchCase,
    layerId:curLayer.id,docId:docNow
   };
   if(findState.matches.length)showMatchAt(0);
   else{
    statusEl.className="gw-find-status";
    statusEl.textContent="未找到匹配「"+query+"」的记录。";
    if(!silent)toast("未找到匹配记录");
    refreshButtons();
   }
   return true;
  }catch(ex){
   if(ex.name==="AbortError")return false;
   statusEl.className="gw-find-status is-error";
   statusEl.textContent=ex.message||"查找失败";
   refreshButtons();
   return false;
  }finally{
   btnFind.disabled=false;
  }
 }

 btnFind.onclick=()=>executeSearch();
 btnPrev.onclick=()=>{
  if(findState.matches.length)showMatchAt(findState.index-1);
 };
 btnNext.onclick=()=>{
  if(findState.matches.length)showMatchAt(findState.index+1);
 };
 inpFind.addEventListener("keydown",e=>{
  if(e.key==="Enter"){e.preventDefault();if(findState.matches.length&&findState.query===inpFind.value.trim())showMatchAt(findState.index+1);else void executeSearch();}
 });
 [selField,selMode,chkCase,inpFind].forEach(el=>el.addEventListener("input",()=>{
  findState.matches=[];findState.index=-1;refreshButtons();
 }));
 [selField,selMode,chkCase].forEach(el=>el.addEventListener("change",()=>{
  findState.matches=[];findState.index=-1;refreshButtons();
 }));

 btnRepl.onclick=async()=>{
  const curLayer=tbl()?.activeLayer?.();
  if(!curLayer||findState.index<0||!findState.matches[findState.index])return;
  const m=findState.matches[findState.index];
  if(selField.value==="__all__"||m.field!==selField.value)return;
  btnRepl.disabled=true;btnReplAll.disabled=true;
  try{
   const res=await window.GWEditor.replaceText(curLayer,{
    field:selField.value,
    findText:inpFind.value.trim(),
    replaceText:inpRepl.value,
    matchMode:selMode.value,
    matchCase:chkCase.checked,
    singleFid:m.fid
   });
   if(res?.replacedCount){
    toast("已替换当前匹配记录（Ctrl+Z 可撤销）");
    await executeSearch({silent:true});
   }else{
    statusEl.textContent="当前单元格替换后值未发生变化";
   }
  }catch(ex){
   statusEl.className="gw-find-status is-error";
   statusEl.textContent=ex.message||"替换失败";
  }finally{refreshButtons();}
 };

 btnReplAll.onclick=async()=>{
  const curLayer=tbl()?.activeLayer?.();
  if(!curLayer||selField.value==="__all__")return;
  const pInfo=tbl()?.getPageInfo?.()||{};
  const selectedFids=pInfo.selectedOnly?(tbl()?.getSelected?.()||[]):undefined;
  btnRepl.disabled=true;btnReplAll.disabled=true;
  statusEl.className="gw-find-status";
  statusEl.textContent="正在批量替换并写入编辑草稿…";
  try{
   const res=await window.GWEditor.replaceText(curLayer,{
    field:selField.value,
    findText:inpFind.value.trim(),
    replaceText:inpRepl.value,
    matchMode:selMode.value,
    matchCase:chkCase.checked,
    ...(selectedFids?{fids:selectedFids}:{})
   });
   const cnt=res?.replacedCount||0;
   findState.matches=[];findState.index=-1;
   statusEl.textContent=cnt?"替换全部完成：共更新 "+cnt+" 条记录（Ctrl+Z 可一次撤销）":"未找到可修改的匹配记录";
   if(cnt)toast("替换全部完成：共修改 "+cnt+" 条记录");
  }catch(ex){
   statusEl.className="gw-find-status is-error";
   statusEl.textContent=ex.message||"批量替换失败";
  }finally{refreshButtons();}
 };

 box.addEventListener("pointerenter",refreshButtons);
 box.addEventListener("focusin",refreshButtons);
 refreshButtons();
}

document.addEventListener("keydown",e=>{
 if(e.key==="Escape"&&findWin?.isConnected){
  e.preventDefault();e.stopImmediatePropagation();closeFindDialog();
 }
},true);
document.addEventListener("gw:document-changed",()=>{if(findWin)closeFindDialog();});

function openGotoRowDialog(){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const total=apiTable.getTotalCount?.();
 if(Number.isFinite(total)&&total<=0)return toast("当前属性表没有记录可定位",true);
 const maxHint=Number.isFinite(total)?"1 - "+total.toLocaleString("zh-CN"):"从 1 开始";
 const body=`
  <div class="gw-find-body">
   <label class="gw-form-inline-row"><span>目标行号</span>
    <input id="gw-goto-input" type="number" min="1" ${Number.isFinite(total)?'max="'+total+'"':""} step="1" placeholder="输入 ${esc(maxHint)} 的行号"/>
   </label>
   <div class="gw-find-edit-hint">有效行号范围：${esc(maxHint)}（自动翻页并高亮显示）</div>
   <div id="gw-goto-err" class="gw-editor-error" role="alert" hidden></div>
  </div>`;
 const shell=window.GWSystem.dialog("转至行号",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"跳转",primary:true,run:()=>{
   const val=shell.querySelector("#gw-goto-input").value.trim();
   const err=shell.querySelector("#gw-goto-err");
   const num=Number(val);
   if(!val||!Number.isInteger(num)||num<1||(Number.isFinite(total)&&num>total)){
    err.textContent="行号超出有效范围（"+maxHint+"）";err.hidden=false;return;
   }
   try{
    apiTable.goToRow(num);
    window.GWSystem.closeDialog();
    window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"表格浏览",description:"转至第 "+num+" 行",status:"已定位"});
    toast("已定位至第 "+num+" 行");
   }catch(ex){
    err.textContent=ex.message||"跳转失败";err.hidden=false;
   }
  }}
 ]);
 shell.querySelector(".gw-dialog")?.classList.add("gw-goto-dialog");
 window.GWInteraction?.dialogOpened?.("attribute.goto-row");
 const input=shell.querySelector("#gw-goto-input");
 setTimeout(()=>input?.focus(),0);
 input.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();shell.querySelector(".gw-dialog-foot .gw-primary")?.click();}});
}

function buildColumnsList(layer,fieldsList,colScope,useAlias,includeFid,settingsMap){
 const cols=[];
 if(includeFid)cols.push({key:"__fid__",label:"FID",decimals:null});
 const joinByKey=new Map(rel().joinColumns(layer).map(c=>[c.key,c]));
 const apiTable=tbl();
 const hidden=apiTable.fieldDisplay?.hidden||new Set();
 const chosen=colScope==="all"
  ?[...fieldsList.map(f=>f.name),...rel().joinColumns(layer).map(c=>c.key)]
  :apiTable.getPageInfo?.().displayedFields||[];
 const infoByName=new Map(fieldsList.map(f=>[f.name,f]));
 for(const key of chosen){
  if(colScope!=="all"&&hidden.has(key))continue;
  const jc=joinByKey.get(key);
  let label=key;
  if(jc){
   label=rel().joinColumnLabel(layer,key,useAlias);
  }else{
   const fi=infoByName.get(key);
   const pres=settingsMap?.get(key);
   const alias=pres?.alias||fi?.alias||layer.fieldAliases?.[key]||"";
   label=useAlias&&alias?alias:key;
  }
  const decimals=settingsMap?.get(key)?.decimals;
  cols.push({key,label,decimals:Number.isInteger(decimals)?decimals:null});
 }
 return cols;
}

async function openExportDialog(selectedOnly=false,summary=null){
 const apiTable=tbl(),layer=summary?.layer||apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const selectedFids=apiTable.getSelected?.()||[];
 if(selectedOnly&&!selectedFids.length)return toast("请先在属性表中选择要导出的记录",true);
 const fields=summary?null:await window.GWSystem.blocking("正在读取表结构","spin",()=>rel().getLayerFields(layer));
 const fsList=await window.GWSystem.api("/api/fs/list?mode=folder");
 const targetParent=fsList.workspace||"";
 const totalCount=apiTable.getTotalCount?.();
 const scopeLabel=summary?summary.label:selectedOnly
  ?"仅导出已选记录（"+selectedFids.length.toLocaleString("zh-CN")+" 条）"
  :"导出全表记录"+(Number.isFinite(totalCount)?"（约 "+totalCount.toLocaleString("zh-CN")+" 条）":"");
 const safeName=(layer.name||"属性表").replace(/[<>:"/\\|?*\x00-\x1f]/g,"_");
 const defaultBase=safeName+(summary?"_汇总":selectedOnly?"_已选":"_属性表");

 const body=`
  <div class="gw-export-form">
   <div class="gw-rel-summary"><span>${esc(scopeLabel)}</span><small>图层：${esc(layer.name)}</small></div>
   ${summary?"":`<div class="gw-grid2">
    <label class="gw-field">导出格式<select id="gw-exp-fmt"><option value="csv">CSV（UTF-8 BOM, .csv）</option><option value="xlsx">Excel 工作簿（.xlsx）</option></select></label>
    <label class="gw-field">导出列范围<select id="gw-exp-cols"><option value="visible">当前显示列（按表头顺序）</option><option value="all">全部字段（含隐藏列及连接列）</option></select></label>
   </div>`}
   <div class="gw-form-inline-row gw-export-path"><label for="gw-exp-dir">保存目录</label><div class="gw-path-row">
    <input id="gw-exp-dir" readonly value="${esc(targetParent)}"/>
    <button type="button" class="gw-btn" id="gw-exp-pick-dir">选择目录…</button>
   </div></div>
   <label class="gw-form-inline-row"><span>文件名</span><input id="gw-exp-name" maxlength="120" value="${esc(defaultBase+".csv")}"/></label>
   <div class="gw-checkrow-group">
    ${summary?"":`<label class="gw-checkline"><input type="checkbox" id="gw-exp-alias" ${apiTable.fieldDisplay?.alias?"checked":""}/> 使用字段别名作为列标题</label>
    <label class="gw-checkline"><input type="checkbox" id="gw-exp-fid" checked/> 包含 FID 列</label>`}
    <label class="gw-checkline"><input type="checkbox" id="gw-exp-overwrite"/> 允许覆盖同名文件</label>
   </div>
   <div id="gw-exp-err" class="gw-editor-error" role="alert" hidden></div>
  </div>`;

 const shell=window.GWSystem.dialog(summary?"导出汇总 CSV":selectedOnly?"导出已选记录":"导出属性表",body,[
  {text:"取消",run:()=>window.GWSystem.closeDialog()},
  {text:"开始导出",primary:true,run:async()=>{
   const fmt=shell.querySelector("#gw-exp-fmt")?.value||"csv";
   const colScope=shell.querySelector("#gw-exp-cols")?.value;
   const filename=shell.querySelector("#gw-exp-name").value.trim();
   const parent=shell.querySelector("#gw-exp-dir").value.trim();
   const useAlias=shell.querySelector("#gw-exp-alias")?.checked;
   const includeFid=shell.querySelector("#gw-exp-fid")?.checked;
   const overwrite=shell.querySelector("#gw-exp-overwrite").checked;
   const err=shell.querySelector("#gw-exp-err");
   err.hidden=true;
   if(!filename){err.textContent="请输入导出文件名";err.hidden=false;return;}

   const settings=new Map((layer.fieldPresentation?.fields||[]).map(x=>[x.name,x]));
   const columns=summary?.columns||buildColumnsList(layer,fields,colScope,useAlias,includeFid,settings);
   if(!columns.length){err.textContent="至少需要导出一列数据";err.hidden=false;return;}

   window.GWSystem.closeDialog();
   await executeExportTask({
    layer,
    filename,
    parent,
    format:fmt,
    overwrite,
    selectedFids:selectedOnly?selectedFids:null,
    columns,
    ...(summary?{source:{features:summary.features}}:{})
   });
  }}
 ]);
 window.GWInteraction?.dialogOpened?.("attribute.export");

 const fmtSel=shell.querySelector("#gw-exp-fmt");
 const nameIn=shell.querySelector("#gw-exp-name");
 if(fmtSel)fmtSel.onchange=()=>{
  const ext="."+fmtSel.value;
  nameIn.value=nameIn.value.replace(/\.(csv|xlsx)$/i,"")+ext;
 };
 shell.querySelector("#gw-exp-pick-dir").onclick=async()=>{
  const picked=await window.GWPathPicker?.pick?.({mode:"folder",workspaceOnly:true,title:"选择工作区导出目录"});
  if(picked&&shell.isConnected)shell.querySelector("#gw-exp-dir").value=picked;
 };
}

async function executeExportTask({layer,filename,parent,format,overwrite,selectedFids,columns,paper,orientation,title,source}){
 const params={
  documentId:window.GWDocuments?.activeId||"map",
  taskTitle:"导出属性表："+layer.name,
  source:source||rel().layerSourcePayload(layer),
  parent:parent||null,
  filename,
  format,
  overwrite:Boolean(overwrite),
  selectedFids,
  columns,
  joins:source?[]:rel().joinsPayloadForBackend(layer),
  sheetTitle:layer.name||"属性表",
  paper,orientation,title
 };
 const abort=new AbortController();
 let resultData=null;
 let ok;
 try{ok=await window.GeoWorkspaceTasks.runMapTask("table_export",params,res=>{resultData=res;},null,abort.signal);}
 catch(error){return toast(error.message||"导出属性表失败",true);}
 if(!ok||!resultData)return;
 window.GWB3TableUI?.recordLayerOperation?.(layer,{
  category:"表格导出",
  description:"导出 "+resultData.name+"（"+(resultData.exported||0)+" 条）",
  status:"已完成"
 });
 const doneHtml=`
  <div class="gw-find-body">
   <div class="gw-rel-summary">已成功导出 <strong>${(resultData.exported||0).toLocaleString("zh-CN")}</strong> 条记录（${((resultData.bytes||0)/1024).toFixed(1)} KB）</div>
   <p class="gw-info">工作区文件路径：<br><code>${esc(resultData.path)}</code></p>
  </div>`;
 const dlg=window.GWSystem.dialog("导出完成",doneHtml,[
  ...(resultData.path||resultData.downloadUrl?[{text:"另存为 / 下载",run:()=>{
   void window.GWDownloader?.download?.({
    name:resultData.name,
    sourcePath:resultData.path,
    url:resultData.downloadUrl
   });
  }}]:[]),
  {text:"完成",primary:true,run:()=>window.GWSystem.closeDialog()}
 ]);
 window.GWInteraction?.dialogOpened?.("attribute.export-done");
 void dlg;
 toast("导出完成："+resultData.name);
}

async function openPrintDialog(){
 const apiTable=tbl(),layer=apiTable?.activeLayer?.();
 if(!layer)return toast("请先打开属性表",true);
 const selectedFids=apiTable.getSelected?.()||[];
 const fields=await window.GWSystem.blocking("正在读取表字段","spin",()=>rel().getLayerFields(layer));
 const settings=new Map((layer.fieldPresentation?.fields||[]).map(x=>[x.name,x]));
 const pageInfo=apiTable.getPageInfo?.()||{};

 const body=`
  <div class="gw-print-controls">
   <label class="gw-field">数据范围<select id="gw-pr-scope">
    <option value="all" ${!pageInfo.selectedOnly?"selected":""}>全部记录</option>
    <option value="selected" ${selectedFids.length?"":"disabled"} ${pageInfo.selectedOnly&&selectedFids.length?"selected":""}>仅已选（${selectedFids.length} 条）</option>
    </select></label>
   <label class="gw-field">列范围<select id="gw-pr-cols">
    <option value="visible">当前显示列</option>
    <option value="all">全部字段</option>
   </select></label>
   <label class="gw-field">纸张与方向<select id="gw-pr-paper">
    ${["A4","A3","A5","Letter"].map(paper=>`<option value="${paper}|landscape">${paper} · 横向</option>
     <option value="${paper}|portrait">${paper} · 纵向</option>`).join("")}
   </select></label>
   <label class="gw-field">打印标题<input id="gw-pr-title" maxlength="100" value="${esc((layer.name||"属性表")+" 属性表")}"/></label>
  </div>
  <div class="gw-print-checks gw-checkrow-group">
   <label class="gw-checkline"><input type="checkbox" id="gw-pr-alias" ${apiTable.fieldDisplay?.alias?"checked":""}/> 使用字段别名</label>
   <label class="gw-checkline"><input type="checkbox" id="gw-pr-fid" checked/> 包含 FID 列</label>
   <button type="button" class="gw-btn gw-btn-sm" id="gw-pr-refresh">刷新预览</button>
  </div>
  <div id="gw-pr-banner" class="gw-print-banner" role="status"><span>正在生成预览…</span></div>
  <div id="gw-pr-preview" class="gw-print-preview-wrap"></div>`;

 const shell=window.GWSystem.dialog("打印属性表",body,[
  {text:"导出 HTML",run:async()=>{
   const cfg=currentPrintConfig();
   const columns=buildColumnsList(layer,fields,cfg.colScope,cfg.useAlias,cfg.includeFid,settings);
   if(!columns.length)return toast("请至少保留一列",true);
   const base=((layer.name||"table")+"_打印").replace(/[<>:"/\\|?*\x00-\x1f]/g,"_")+".html";
   window.GWSystem.closeDialog();
   await executeExportTask({
    layer,filename:base,parent:null,format:"html",overwrite:true,
    selectedFids:cfg.selectedOnly?selectedFids:null,columns,
    paper:cfg.paper,orientation:cfg.orientation,title:cfg.title
   });
  }},
  {text:"导出 Excel",run:async()=>{
   const cfg=currentPrintConfig();
   const columns=buildColumnsList(layer,fields,cfg.colScope,cfg.useAlias,cfg.includeFid,settings);
   if(!columns.length)return toast("请至少保留一列",true);
   const base=((layer.name||"table")+"_打印").replace(/[<>:"/\\|?*\x00-\x1f]/g,"_")+".xlsx";
   window.GWSystem.closeDialog();
   await executeExportTask({
    layer,filename:base,parent:null,format:"xlsx",overwrite:true,
    selectedFids:cfg.selectedOnly?selectedFids:null,columns
   });
  }},
  {text:"关闭",run:()=>window.GWSystem.closeDialog()},
  {text:"打印",primary:true,run:()=>{
   const cfg=currentPrintConfig();
   if(!previewState.rows.length)return toast("没有可打印的记录",true);
   triggerBrowserPrint(cfg,previewState);
  }}
 ]);
 shell.querySelector(".gw-dialog")?.classList.add("gw-print-dialog");
 window.GWInteraction?.dialogOpened?.("attribute.print");

 let previewState={columns:[],rows:[],totalCount:0,truncated:false};
 const scopeEl=shell.querySelector("#gw-pr-scope");
 const colsEl=shell.querySelector("#gw-pr-cols");
 const paperEl=shell.querySelector("#gw-pr-paper");
 const titleEl=shell.querySelector("#gw-pr-title");
 const aliasEl=shell.querySelector("#gw-pr-alias");
 const fidEl=shell.querySelector("#gw-pr-fid");
 const bannerEl=shell.querySelector("#gw-pr-banner");
 const wrapEl=shell.querySelector("#gw-pr-preview");

 function currentPrintConfig(){
  const [paper,orientation]=(paperEl.value||"A4|landscape").split("|");
  return {
   selectedOnly:scopeEl.value==="selected"&&selectedFids.length>0,
   colScope:colsEl.value,
   paper:paper||"A4",
   orientation:orientation||"landscape",
   title:titleEl.value.trim()||"属性表",
   useAlias:aliasEl.checked,
   includeFid:fidEl.checked
  };
 }

 function renderSheetHTML(cfg,data){
  const ts=new Date().toLocaleString("zh-CN",{hour12:false});
  return `<div class="gw-print-sheet">
   <div class="gw-print-sheet-head"><h4>${esc(cfg.title)}</h4><span>共 ${data.totalCount.toLocaleString("zh-CN")} 条 · ${esc(cfg.paper)} ${cfg.orientation==="portrait"?"纵向":"横向"} · ${esc(ts)}</span></div>
   <table class="gw-print-preview-table">
    <thead><tr>${data.columns.map(c=>`<th>${esc(c.label)}</th>`).join("")}</tr></thead>
    <tbody>${data.rows.map(r=>`<tr>${r.cells.map(v=>`<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody>
   </table>
  </div>`;
 }

 async function loadPreview(){
  const cfg=currentPrintConfig();
  const columns=buildColumnsList(layer,fields,cfg.colScope,cfg.useAlias,cfg.includeFid,settings);
  if(!columns.length){
   bannerEl.textContent="没有可显示列，请在字段菜单显示至少一列。";
   wrapEl.innerHTML="";
   previewState={columns:[],rows:[],totalCount:0,truncated:false};
   return;
  }
  bannerEl.textContent="正在读取打印预览数据（上限 500 条）…";
  try{
   let data;
   if(!layer.sourcePath&&!window.GWEditor?.sessionFor?.(layer)){
    const raw=layer.features||[];
    const selSet=cfg.selectedOnly?new Set(selectedFids):null;
    const filtered=selSet?raw.filter(r=>selSet.has(String(r.id))):raw;
    const slice=filtered.slice(0,500);
    data={
     rows:slice.map(r=>({
      fid:String(r.id),
      cells:columns.map(c=>{
       if(c.key==="__fid__")return String(r.id);
       const val=c.key.startsWith("__gw_join__:")?rel().joinedCellValue(layer,r,c.key):r.properties?.[c.key];
       if(val===null||val===undefined)return "";
       return Number.isInteger(c.decimals)&&typeof val==="number"&&Number.isFinite(val)?val.toFixed(c.decimals):String(val);
      })
     })),
     totalCount:filtered.length,
     truncated:filtered.length>slice.length
    };
   }else{
    data=await window.GWSystem.api("/api/attributes/preview-rows",{
     method:"POST",
     data:{
      source:rel().layerSourcePayload(layer),
      columns,
      selectedFids:cfg.selectedOnly?selectedFids:null,
      joins:rel().joinsPayloadForBackend(layer),
      limit:500
     }
    });
   }
   if(!shell.isConnected)return;
   previewState={columns,rows:data.rows||[],totalCount:data.totalCount??(data.rows?.length||0),truncated:Boolean(data.truncated)};
   bannerEl.textContent=previewState.truncated
    ?"预览显示前 "+previewState.rows.length+" 条（共 "+previewState.totalCount.toLocaleString("zh-CN")+" 条；导出 HTML / Excel 将输出全部数据）"
    :"预览完整展示 "+previewState.rows.length.toLocaleString("zh-CN")+" 条记录 · 可直接打印或导出";
   wrapEl.innerHTML=renderSheetHTML(cfg,previewState);
  }catch(ex){
   if(!shell.isConnected)return;
   bannerEl.textContent="生成预览失败："+(ex.message||String(ex));
  }
 }

 function triggerBrowserPrint(cfg,data){
  let portal=document.getElementById("gw-print-portal");
  if(!portal){portal=document.createElement("div");portal.id="gw-print-portal";document.body.append(portal);}
  const pageStyle=document.createElement("style");
  pageStyle.id="gw-print-page-style";
  pageStyle.textContent=`@media print{@page{size:${cfg.paper} ${cfg.orientation};margin:12mm;}}`;
  document.getElementById("gw-print-page-style")?.remove();
  document.head.append(pageStyle);
  portal.innerHTML=renderSheetHTML(cfg,data);
  const cleanup=()=>{portal.innerHTML="";pageStyle.remove();};
  window.addEventListener("afterprint",cleanup,{once:true});
  window.GWB3TableUI?.recordLayerOperation?.(layer,{category:"表格打印",description:"发起打印："+cfg.title,status:"已发送"});
  window.print();
 }

 [scopeEl,colsEl,paperEl,aliasEl,fidEl].forEach(el=>el.addEventListener("change",loadPreview));
 titleEl.addEventListener("input",()=>{if(previewState.rows.length)wrapEl.innerHTML=renderSheetHTML(currentPrintConfig(),previewState);});
 shell.querySelector("#gw-pr-refresh").onclick=loadPreview;
 void loadPreview();
}

function bindMenu(){
 const reg=window.GWB3TableMenu?.registerAction;
 if(!reg)return false;
 reg("find_replace",()=>openFindReplaceDialog());
 reg("goto_row",()=>openGotoRowDialog());
 reg("print_table",()=>openPrintDialog());
 reg("export_table",()=>openExportDialog(false));
 reg("export_selected",()=>openExportDialog(true));
 return true;
}
function scheduleBind(){
 if(bindMenu())return;
 window.addEventListener("gw:ui-ready",()=>bindMenu(),{once:true});
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>{if(!bindMenu())setTimeout(bindMenu,0);},{once:true});
 else setTimeout(bindMenu,0);
}
scheduleBind();

window.GWTableTools=Object.freeze({
 openFindReplace:openFindReplaceDialog,
 closeFindReplace:closeFindDialog,
 openGotoRow:openGotoRowDialog,
 openPrint:openPrintDialog,
 openExport:openExportDialog,
 openSummaryExport:summary=>openExportDialog(false,summary)
});
})();
