/* GeoWorkspace Studio v0.4: immutable visual tokens, unified dialogs, GIS command handlers. */
(()=>{
"use strict";
const $=id=>document.getElementById(id), g=()=>window.GeoWorkspace,s=()=>g()?.state;
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let activeDialog=null,waitMode=null,mode="pan",drawpts=[],clipboard=null,selected=[],markers=[],history=[],busy=false,selectionMode="create",editorSelectionMode="create",selectionOrigin="map",polygonSelect=[],markerPreviewArmed=true,selectionGestureSerial=0;
let measurementEpoch=newMeasurementId(),measurementSerial=0,measurementAbort=null;
function newMeasurementId(){
 if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
 return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{
  const r=Math.random()*16|0;return (c==="x"?r:(r&3|8)).toString(16);
 });
}
const root=document.createElement("div");root.id="gw-system-root";document.body.append(root);
function overlay(title,body,buttons=[]){
 closeDialog();
 const shell=document.createElement("div");shell.className="gw-backdrop";shell.innerHTML='<section class="gw-dialog" role="dialog" aria-modal="true" aria-label="'+esc(title)+'"><header class="gw-dialog-head"><div><span class="gw-mini-label">GEOWORKSPACE / PROFESSIONAL GIS</span><h3>'+esc(title)+'</h3></div><button class="gw-x" data-dlg-close aria-label="关闭">✕</button></header><div class="gw-dialog-body">'+body+'</div><footer class="gw-dialog-foot" id="gw-actions"></footer></section>';
 root.append(shell);activeDialog=shell;
 shell.querySelector("[data-dlg-close]").onclick=closeDialog;
 const foot=shell.querySelector("#gw-actions");
 buttons.forEach(b=>{const el=document.createElement("button");el.className=b.primary?"gw-btn gw-primary":"gw-btn";el.textContent=b.text;el.onclick=b.run;foot.append(el);});
 return shell;
}
function closeDialog(){if(activeDialog){activeDialog.remove();activeDialog=null;window.GWInteraction?.dialogClosed();}}
function setBusy(on){busy=on;document.body.classList.toggle("gw-is-busy",on);}
function wait(kind="spin",label="正在处理"){
 if(busy)throw Error("当前有同步操作尚未完成");
 setBusy(true);waitMode=kind;
 const layer=document.createElement("div");layer.className="gw-wait-backdrop";
 layer.id="gw-wait-overlay";
 layer.innerHTML='<section class="gw-wait-window" role="alertdialog" aria-modal="true" aria-label="同步处理等待"><div class="gw-wait-emblem">◈</div><div id="gw-spin-indicator" class="gw-spinner"></div><div id="gw-wait-title" class="gw-wait-title"></div><div id="gw-wait-step" class="gw-wait-step"></div><div id="gw-wait-meter" class="gw-meter" role="progressbar" aria-label="操作进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden><span id="gw-wait-progress"></span></div><b id="gw-wait-percent" hidden></b><small>请不要重复执行当前操作</small></section>';
 document.body.append(layer);
 layer.querySelector("#gw-wait-title").textContent=label;
 if(kind==="bar"){layer.querySelector("#gw-spin-indicator").hidden=true;layer.querySelector("#gw-wait-meter").hidden=false;layer.querySelector("#gw-wait-percent").hidden=false;}
 return {step(text,percent){
   if(!layer.isConnected)return;
   layer.querySelector("#gw-wait-step").textContent=text||"";
   if(kind==="bar" && Number.isFinite(percent)){
    const p=Math.max(0,Math.min(100,percent));
    layer.querySelector("#gw-wait-progress").style.width=p+"%";
    layer.querySelector("#gw-wait-meter").setAttribute("aria-valuenow",String(p));
    layer.querySelector("#gw-wait-percent").textContent=p+"%";
   }
  },close(){layer.remove();waitMode=null;setBusy(false);}};
}
let currentWait=null;
function phaseWait(outer,index,total){
 if(!outer||typeof outer.step!=="function")return null;
 const count=Math.max(1,Number(total)||1),idx=Math.max(0,Math.min(count-1,Number(index)||0));
 const start=Math.round((idx/count)*92),end=count===1?100:Math.round(((idx+1)/count)*92);
 const prefix="第 "+(idx+1)+" / "+count+" · ";
 let lastPct=start;
 return {
  step(text,pct=null){
   let next=lastPct;
   if(typeof pct==="number"&&Number.isFinite(pct)){
    const clamped=Math.max(0,Math.min(100,pct));
    next=Math.max(lastPct,Math.round(start+(end-start)*(clamped/100)));
   }
   lastPct=next;
   const msg=String(text||"");
   outer.step(msg.startsWith("第 ")?msg:(prefix+msg),next);
  },
  setCancel(fn){outer.setCancel?.(fn);},
  close(){}
 };
}
function waitForPaint(){
 // Paint the progress cover before a synchronous GIS setup call.
 return new Promise(resolve=>{
  let finished=false;
  // A minimized WebView2 may suspend RAF; a bounded timer prevents deadlock.
  const fallback=setTimeout(()=>{if(finished)return;finished=true;resolve();},80);
  requestAnimationFrame(()=>{
   if(finished)return;
   finished=true;clearTimeout(fallback);setTimeout(resolve,0);
  });
 });
}
async function blocking(label,kind,fn,opts={}){
 const existing=opts?.wait||currentWait;
 if(existing&&typeof existing.step==="function"){
  return await fn(existing);
 }
 const w=wait(kind,label);
 await waitForPaint();
 const prev=currentWait;currentWait=w;
 try{return await fn(w);}catch(ex){if(ex.code!=="IMPORT_CANCELLED")window.GWDiagnostics?.emit("web.gis","ERROR","GIS_OPERATION_FAILED",ex.message||"操作失败");g()?.toast?.(ex.message,true);throw ex;}finally{currentWait=prev;w.close();}
}
const activeMapImports=new Set();
async function mapImport(label,owner,run,outerWait=null){
 if(outerWait)return await run(outerWait);
 const map=owner||s()?.map;
 if(activeMapImports.has(map))throw Error("当前地图正在添加数据，请等待本批完成");
 const tasks=window.GeoWorkspaceTasks,id="import-"+newMeasurementId();
 let progress=0;
 const wait={
  step(message,percent){
   if(Number.isFinite(percent))progress=Math.max(progress,Math.min(100,percent));
   tasks?.updateMapStage?.(id,message,progress);
  },
  setCancel(fn){tasks?.setMapStageCancel?.(id,fn);}
 };
 activeMapImports.add(map);
 try{
  tasks?.addMapStage?.(id,label,"正在准备读取数据",0,owner);
  await waitForPaint();
  assertDocumentStillActive(owner);
  return await run(wait);
 }catch(error){
  if(error.code!=="IMPORT_CANCELLED"){
   window.GWDiagnostics?.emit("web.gis","ERROR","GIS_OPERATION_FAILED",error.message||"添加数据失败");
   g()?.toast?.(error.message,true);
  }
  throw error;
 }finally{
  activeMapImports.delete(map);
  tasks?.closeMapStage?.(id);
 }
}
async function readProgressResponse(res,onProgress){
 const reader=res.body.getReader(),decoder=new TextDecoder();
 let pending="";
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   pending+=decoder.decode(value,{stream:true});
   const lines=pending.split("\n");pending=lines.pop();
   for(const line of lines){
    if(!line.trim())continue;
    const message=JSON.parse(line);
    if(message.event==="progress")onProgress(message);
    if(message.event==="result")return message;
   }
  }
 }finally{reader.releaseLock();}
 throw Error("开启编辑未收到完成回执，可重新开启以恢复已有会话");
}
async function api(path,{method="GET",data,signal,onProgress}={}){
 const headers={Accept:onProgress?"application/x-ndjson":"application/json"};
 if(method!=="GET"){headers["Content-Type"]="application/json";headers["X-CSRF-Token"]=s()?.csrf||"";}
 const res=await fetch(path,{method,headers,signal,body:data===undefined?undefined:JSON.stringify(data),credentials:"same-origin"});
 const stream=onProgress&&res.ok&&res.headers.get("Content-Type")?.startsWith("application/x-ndjson");
 const obj=stream?await readProgressResponse(res,onProgress):await res.json();
 if(res.status===401){location.reload();throw Error("登录状态失效，正在返回登录页");}
 if(!res.ok||(stream&&obj.ok===false)){
  window.GWDiagnostics?.emit("web.gis","ERROR","GIS_API_FAILED",obj.error||"GIS API 失败",{endpoint:path.split("?")[0],status:res.status});
  // Project commands branch on body.code. The message stays obj.error for existing callers.
  const failure=Error(obj.error||obj.code||("请求失败 "+res.status));
  if(obj&&typeof obj.code==="string")failure.code=obj.code;
   if(obj&&typeof obj.details==="object")failure.details=obj.details;
  throw failure;
 }
 return obj;
}
const bool=()=>Boolean(s()?.csrf)&&$("login-screen").hidden;
function ensure(){if(!bool()){g()?.toast?.("请登录后操作",true);return false;}return true;}
const ico=t=>({folder:"📁",file:"▤",back:"←"}[t]||"◈");
let fsState=null;
async function chooseLocal({create=false,callback=null,type="",allowedExtensions=null,maxFiles=0,partialBatch=false,command="openfile"}={}){
  if(window.GWFileBrowser)return window.GWFileBrowser.open({create,callback,type,allowedExtensions,maxFiles,partialBatch,command:type==="save"?"export":create?"createfile":command});
 if(!ensure())return;
 const body='<div class="gw-path-row"><button class="gw-btn" id="gw-up">↑ 上级</button><input id="gw-path" aria-label="当前文件路径" placeholder="C:\\..."><button class="gw-btn" id="gw-go">前往</button></div><div class="gw-drives" id="gw-drives"></div><div class="gw-browser-list" id="gw-browser-list"></div><div class="gw-info" id="gw-browser-info">仅列出文件夹与 GeoJSON、JSON、SHP 文件；仅创建当前工程 workspace 中的项目文件。</div>'+(create?'<div class="gw-create-controls"><label>创建类型 <select id="gw-kind"><option value="geojson">GeoJSON 空地图数据</option><option value="folder">新文件夹</option></select></label><label>名称 <input id="gw-filename" placeholder="例如：我的宗地.geojson" maxlength="100" autocomplete="off"></label></div>':'');
 const win=overlay(create?(type==="save"?"导出空间数据到本地文件":"新建本地文件"):"打开本地 GIS 文件",body,[{text:"取消",run:closeDialog},{text:create?"创建":"打开选中文件",primary:true,run:async()=>{
  if(create){
   const kind=$("gw-kind").value,n=$("gw-filename").value;
   try{await blocking(type==="save"?"正在导出 GeoJSON":"正在创建本地文件","bar",async w=>{
    w.step("验证目录、名称与数据",20);
    const endpoint=type==="save"?"/api/fs/save":"/api/fs/create";
    const content={type:"FeatureCollection",features:s()?.layers.flatMap(l=>l.features)||[]};
    const payload=type==="save"?{parent:fsState.path,name:n,content}:{parent:fsState.path,name:n,kind};
    const value=await api(endpoint,{method:"POST",data:payload});
    w.step("写入已完成，刷新目录",80);await fetchList(fsState.path);
    w.step("完成",100);g().toast((type==="save"?"已导出 ":"已创建 ")+value.name);
   });closeDialog();}catch(_){}
  }else{
   if(!fsState?.selected){g().toast("请先选择要打开的文件",true);return;}
   const path=fsState.selected;
   closeDialog();
   if(callback)callback(path);else await loadFile(path);
  }
 }}]);
 fsState={path:"",selected:null,parent:""};
 async function fetchList(path){
  if(!activeDialog)return;
  try{
   const list=await blocking("正在读取本地文件目录","spin",async w=>{w.step("枚举指定目录");return await api("/api/fs/list?path="+encodeURIComponent(path||""));});
   fsState.path=list.path;fsState.parent=list.parent;fsState.selected=null;
   $("gw-path").value=list.path;
   $("gw-drives").replaceChildren();
   for(const d of list.drives){const b=document.createElement("button");b.className="gw-chip";b.textContent=d;b.onclick=()=>fetchList(d);$("gw-drives").append(b);}
   const wrap=$("gw-browser-list");wrap.replaceChildren();
   if(!list.items.length){wrap.innerHTML='<div class="gw-empty">当前目录没有可显示的 GIS 文件</div>';}
   for(const item of list.items){
    const row=document.createElement("button");row.className="gw-file-row";row.dataset.file=item.path;
    row.innerHTML='<span class="gw-file-icon">'+ico(item.folder?"folder":"file")+'</span><span class="gw-file-title"></span><span class="gw-file-meta">'+(item.folder?"文件夹":item.size+" B")+'</span>';
    row.querySelector(".gw-file-title").textContent=item.name;
    row.ondblclick=()=>item.folder?fetchList(item.path):(!create&&(fsState.selected=item.path,win.querySelector("#gw-actions button:last-child").click()));
    row.onclick=()=>{if(item.folder){fsState.selected=null;}else fsState.selected=item.path;wrap.querySelectorAll(".selected").forEach(x=>x.classList.remove("selected"));row.classList.add("selected");};
    wrap.append(row);
   }
   if(create){
    $("gw-kind").disabled=!list.createAllowed;$("gw-filename").disabled=!list.createAllowed;
    $("gw-browser-info").textContent=list.createAllowed?"当前目录允许创建文件，禁止覆盖同名文件。":"为安全起见，创建文件仅允许在本项目 workspace 下；仍可浏览其他本地目录。";
   }else $("gw-browser-info").textContent="双击文件直接打开。仅支持 WGS84 GeoJSON / 可识别的地理坐标 SHP。";
  }catch(ex){if($("gw-browser-info"))$("gw-browser-info").textContent="目录读取失败："+ex.message;}
 }
 if(type==="save"){$("gw-kind").value="geojson";$("gw-kind").disabled=true;$("gw-filename").value="工作站地图成果.geojson";}
 $("gw-up").onclick=()=>fetchList(fsState.parent||fsState.path);
 $("gw-go").onclick=()=>fetchList($("gw-path").value);
 $("gw-path").addEventListener("keydown",e=>{if(e.key==="Enter")fetchList(e.target.value);});
 await fetchList("");
}
 function openRasterPreset(mode,commandId){
  if(!["imagery","dem"].includes(mode)){g()?.toast?.("栅格入口类型无效",true);return false;}
  if(!ensure())return true;
  const owner=window.GWDocuments?.activeId;
  return chooseLocal({command:commandId||("imagery"===mode?"gis.ref-map.g3-a1.item1":"gis.ref-map.g3-a1.item2"),
   allowedExtensions:["tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"],callback:async(path,layerName,wait)=>{
    const loaded=await loadFile(path,layerName,{deferViewUpdate:true,rasterMode:mode,wait});
    assertDocumentStillActive(owner);
    loaded.layer.groupPath=["底图"];
    loaded.layer.rasterMode=mode;
    loaded.layer.rasterPreview=true;
    window.GWProject?.noteEdit?.();
    return loaded;
   }});
 }
 function xyFieldOptions(fields,selected){
  return fields.map(field=>'<option value="'+esc(field)+'" '+(field===selected?'selected':'')+'>'+esc(field)+'</option>').join("");
 }
 function xyPreviewMarkup(profile){
  const fields=profile.fields||[],columns=fields.slice(0,6),samples=profile.samples||[];
  const heads=columns.map(field=>'<th>'+esc(field)+'</th>').join("");
  const rows=samples.map(row=>'<tr>'+columns.map(field=>'<td>'+esc(row[field]||"")+'</td>').join("")+'</tr>').join("");
  return '<div class="gw-info">'+esc(profile.name||"")+' · '+fields.length+' 个字段 · 样例 '+samples.length+' 行'+
   (profile.worksheets?.length>1?' · 工作表 '+profile.worksheets.length+' 个':'')+'</div>'+ 
   '<div class="gw-table-wrap"><table class="gw-table"><thead><tr>'+heads+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
 }
 async function openXYDialog(path,owner,commandId,wait){
  const base={path,encoding:"UTF-8",delimiter:"auto"};
  const initial=await mapImport("正在预览 XY 表",owner,async w=>{w.step("读取表头与最多 5 行样例");return await api("/api/fs/xy-preview",{method:"POST",data:base});},wait);
  if(owner&&window.GWDocuments?.activeId!==owner)throw Error("地图文档已切换，取消过期 XY 导入");
  return await new Promise(resolve=>{
   let profile=initial,settled=false;
   const sheetOptions=(profile.worksheets||[]).map(sheet=>'<option value="'+esc(sheet)+'" '+(sheet===profile.worksheet?'selected':'')+'>'+esc(sheet)+'</option>').join("");
   const body='<p class="gw-hint">源表以只读方式读取；源 CRS 必须由你明确输入，不会静默假设为 EPSG:4326。限 20,000 行，非法坐标会计入跳过数。</p>'+ 
    '<section class="gw-source-section"><h4>表数据</h4><label class="gw-field">表文件<input readonly value="'+esc(path)+'"></label>'+
     (profile.worksheets?.length?'<label class="gw-field">Excel 工作表<select id="gw-xy-sheet">'+sheetOptions+'</select></label>':'')+
    '<div class="gw-source-grid"><label class="gw-field">文本编码<select id="gw-xy-encoding"><option>UTF-8</option><option>GBK</option><option>GB18030</option></select></label>'+ 
    '<label class="gw-field">字段分隔符<select id="gw-xy-delimiter"><option value="auto">自动识别</option><option value="comma">逗号 (,)</option><option value="semicolon">分号 (;)</option><option value="tab">Tab</option><option value="pipe">竖线 (|)</option></select></label></div>'+ 
         '<button class="gw-btn" id="gw-xy-refresh" type="button">更新表头和样例</button><div id="gw-xy-samples"></div></section><section class="gw-source-section"><h4>坐标与输出</h4><div class="gw-source-grid"><label class="gw-field">X 字段<select id="gw-xy-x"></select></label><label class="gw-field">Y 字段<select id="gw-xy-y"></select></label></div>'+ 
    '<div class="gw-source-grid"><label class="gw-field">源坐标系<input id="gw-xy-crs" maxlength="32" placeholder="必须明确输入，例如 EPSG:4326"></label>'+ 
    '<label class="gw-field">输出图层名<input id="gw-xy-name" maxlength="65" autocomplete="off"></label></div>'+ 
    '</section><div class="gw-source-status" role="status">请确认坐标字段、源坐标系与输出名称。</div>';
   const shell=overlay("XY 表转点",body,[
    {text:"取消",run:()=>finish(null)},
    {text:"生成点图层",primary:true,run:convert}
   ]);
   shell.querySelector(".gw-dialog").classList.add("gw-source-dialog");
    window.GWInteraction?.dialogOpened(commandId||"gis.ref-map.g3-a5");
   const onEscape=event=>{if(event.key==="Escape"&&shell.isConnected){event.preventDefault();event.stopImmediatePropagation();finish(null);}};
    const finish=value=>{if(settled)return;settled=true;document.removeEventListener("keydown",onEscape,true);closeDialog();resolve(value);};
    document.addEventListener("keydown",onEscape,true);
   const populate=()=>{
    const x=shell.querySelector("#gw-xy-x"),y=shell.querySelector("#gw-xy-y");
    const oldX=x.value,oldY=y.value;
    x.innerHTML=xyFieldOptions(profile.fields||[],oldX||profile.suggestedX||"");
    y.innerHTML=xyFieldOptions(profile.fields||[],oldY||profile.suggestedY||"");
    if(x.value===y.value&&y.options.length>1)y.selectedIndex=1;
    shell.querySelector("#gw-xy-samples").innerHTML=xyPreviewMarkup(profile);
    const name=shell.querySelector("#gw-xy-name");if(!name.value)name.value=(profile.name||"XY 点图层").replace(/\.[^.]+$/," ").trim().slice(0,65);
   };
   populate();
   shell.querySelector("#gw-xy-refresh").onclick=async()=>{
    try{
     const request={...base,encoding:shell.querySelector("#gw-xy-encoding").value,
      delimiter:shell.querySelector("#gw-xy-delimiter").value,
      worksheet:shell.querySelector("#gw-xy-sheet")?.value||""};
     profile=await mapImport("正在更新 XY 表样例",owner,async w=>{w.step("重新读取所选编码、分隔符与工作表");return await api("/api/fs/xy-preview",{method:"POST",data:request});},wait);
     populate();
    }catch(error){g()?.toast?.(error.message,true);}
   };
   shell.querySelector("[data-dlg-close]").onclick=()=>finish(null);
   async function convert(){
    const xField=shell.querySelector("#gw-xy-x").value,yField=shell.querySelector("#gw-xy-y").value;
    const sourceCrs=shell.querySelector("#gw-xy-crs").value.trim();
    const name=shell.querySelector("#gw-xy-name").value.trim();
    if(!xField||!yField||xField===yField){g()?.toast?.("请选择两个不同的 X/Y 字段",true);return;}
    if(!sourceCrs){g()?.toast?.("请明确输入源坐标系，例如 EPSG:4326",true);return;}
    if(!name||name.length>65){g()?.toast?.("输出图层名必填且不能超过 65 个字符",true);return;}
    if(owner&&window.GWDocuments?.activeId!==owner){finish(null);g()?.toast?.("地图文档已切换，取消过期 XY 导入",true);return;}
    const payload={...base,xField,yField,sourceCrs,encoding:shell.querySelector("#gw-xy-encoding").value,
     delimiter:shell.querySelector("#gw-xy-delimiter").value,worksheet:shell.querySelector("#gw-xy-sheet")?.value||""};
    const action=shell.querySelector("#gw-actions button:last-child");if(action)action.disabled=true;
    try{
     const result=await mapImport("正在转换 XY 点",owner,async w=>{
      w.step("校验坐标并转换至 EPSG:4326");
      const converted=await api("/api/fs/xy-convert",{method:"POST",data:payload});
      w.step("核对有效点、跳过记录与输出几何");
      if(converted.featureCount!==converted.geojson?.features?.length)throw Error("XY 转换结果计数不一致");
       if(converted.featureCount<1)throw Error("没有有效的 XY 点，请核对字段和源坐标系");
      w.step("转换结果已就绪");return converted;
     },wait);
     if(owner&&window.GWDocuments?.activeId!==owner)throw Error("地图文档已切换，拒绝把 XY 结果写入其他文档");
     const layer=window.GWDocuments?.addLocalGraphicLayer?.({kind:"point",name,color:"#197cae",
      groupPath:["表格转换"],features:result.geojson.features});
     if(!layer)throw Error("当前地图文档无法创建 XY 点图层");
     const points=result.geojson.features.map(feature=>feature.geometry.coordinates),
      xs=points.map(point=>point[0]),ys=points.map(point=>point[1]);
     const single=xs.length===1||Math.max(...xs)===Math.min(...xs)&&Math.max(...ys)===Math.min(...ys);
     const bounds=single?null:L.latLngBounds([Math.min(...ys),Math.min(...xs)],[Math.max(...ys),Math.max(...xs)]);
     document.removeEventListener("keydown",onEscape,true);closeDialog();settled=true;
     if(single)s()?.map?.setView?.([ys[0],xs[0]],14);
     else if(bounds?.isValid())s()?.map?.fitBounds?.(bounds.pad(.12),{animate:false,maxZoom:17});
     const skippedIds=(result.skippedRows||[]).slice(0,8);
     const skippedHint=skippedIds.length?"（源表行 "+skippedIds.join("、")+
      ((result.skippedRowsTruncated||skippedIds.length<result.skippedCount)?"…":"")+"）":"";
     g()?.toast?.("已生成 "+result.featureCount+" 个 XY 点；跳过 "+result.skippedCount+" 行"+
      (result.skippedCount?"，请核对源表 "+skippedHint:""),Boolean(result.skippedCount));
     g()?.log?.("XY 表转点："+result.featureCount+" 个点；源表只读，源 CRS "+result.sourceCrs);
     resolve({layer,bounds,stream:false});
    }catch(error){if(action)action.disabled=false;g()?.toast?.(error.message,true);}
   }
  });
 }
 function openXYToPoints(commandId="gis.ref-map.g3-a5"){
  if(!ensure())return true;
  const owner=window.GWDocuments?.activeId;
  return chooseLocal({command:commandId,maxFiles:1,allowedExtensions:["csv","txt","tsv","xlsx"],
   callback:(path,_layer,wait)=>openXYDialog(path,owner,commandId,wait)});
 }
const symbolColors=["#f19178","#7bd5a4","#d1a6ee","#f4c36e","#6cc7cb","#e89ab8","#b0cb70","#ed9d68","#94afeb","#d9b56d","#77d5cd","#f68c9d"];
 function newSymbolColor(){
  const used=new Set((s()?.layers||[]).map(l=>l.color?.toLowerCase()));
  const available=symbolColors.filter(c=>!used.has(c.toLowerCase()));
  const palette=available.length?available:symbolColors;
  const random=(typeof crypto!=="undefined"&&crypto.getRandomValues)?crypto.getRandomValues(new Uint32Array(1))[0]/4294967296:Math.random();
  return palette[Math.floor(random*palette.length)];
 }
function assertDocumentStillActive(owner){if(owner&&window.GWDocuments?.activeId!==owner)throw Error("地图文档已切换，取消过期数据加载结果");}
async function loadNativeGIS(path,selectedLayer,{deferViewUpdate=false,wait:outerWait=null,nativeBatch=null,graphics=null}={}){
 const owner=window.GWDocuments?.activeId,activeW=outerWait;
  activeW.step("正在读取 GIS 图层目录");
  const status=nativeBatch?.status||await api("/api/gis-v2/status");
  if(!status.available)throw Error("原生空间内核不可用，请重启应用后重试");
  if(nativeBatch)nativeBatch.status=status;
  let catalogue=nativeBatch?.catalogues.get(path);
  if(!catalogue){
    catalogue=await api("/api/gis-v2/layers?path="+encodeURIComponent(path));
    nativeBatch?.catalogues.set(path,catalogue);
  }
  const source=catalogue.layers?.find(x=>x.name===selectedLayer)||
    (!selectedLayer&&catalogue.layers?.length===1?catalogue.layers[0]:null);
  if(!source)throw Error("未找到选中的 GIS 源图层："+(selectedLayer||"请指定图层"));
  if(source.kind==="table"){
    // Tables have no spatial data and remain native source-paged.
    return await loadFile(path,selectedLayer,{deferViewUpdate,_legacy:true,wait:activeW});
  }
  const index=await api("/api/gis-v2/index-status?path="+
    encodeURIComponent(path)+"&layer="+encodeURIComponent(source.name));
  if(!index.ready){
    // Index is a read-only sidecar in ZERO-Data; never touch the user's GDB.
    const task=await api("/api/gis-v2/index",{method:"POST",data:{path,layer:source.name}});
    if(!task.task?.id)throw Error("空间索引任务没有返回编号");
    const jid=task.task.id;
    const pollIndex=async w=>{
      for(;;){
        const result=await api("/api/tasks/"+encodeURIComponent(jid));
        const t=result.task;
        if(!t)throw Error("空间索引任务丢失");
        const progress=Math.max(0,Math.min(100,Number(t.progress)||0));
        w.step("正在建立空间索引（"+progress.toFixed(1)+"%），只写入项目缓存目录",progress*0.92);
        if(t.status==="completed")break;
        if(t.status==="failed"||t.status==="cancelled")throw Error(t.error||t.message||"空间索引任务未完成");
        await new Promise(resolve=>setTimeout(resolve,650));
      }
    };
    await pollIndex(activeW);
  }else if(index.envelopePending&&!graphics){
    activeW?.step?.("正在挂接当前窗口");
    api("/api/gis-v2/index",{method:"POST",data:{path,layer:source.name}}).catch(()=>{});
  }else{
    activeW?.step?.("正在挂接当前窗口");
  }
  assertDocumentStillActive(owner);
   const item=await api("/api/gis-v2/register",{method:"POST",data:{path,layer:source.name}});
   assertDocumentStillActive(owner);
  if(item.layer?.kind==="table")throw Error("属性表不属于 MVT 矢量图层");
  const state=s(),b=item.layer?.bounds;
  // Keep the original OGR source EPSG distinct from the WGS84 display.
  const epsg=/^EPSG:([1-9]\d{0,7})$/i.exec(String(source.crs||"").trim());
  const sourceCrs=epsg?{authority:"EPSG",code:Number(epsg[1]),wkt_name:"EPSG:"+epsg[1]}:null;
  const layer={id:"native-"+Date.now()+"-"+Math.floor(Math.random()*1000000),
    name:item.layer.name,kind:item.layer.kind,
    color:newSymbolColor(),opacity:.2,visible:true,features:[],stream:true,nativeMvt:true,
    sourcePath:path,sourceLayer:source.name,sourceCount:Number(item.layer.count),
    indexedCount:item.indexedFeatures,crs:"EPSG:4326",sourceCrs,sourceCrsUnknown:!sourceCrs,nativeRegistration:item};
  if(graphics&&!item.graphicsStorage)throw Error("此文件未标识为 ZEROGIS 图形图层");
  if(item.graphicsStorage){
   layer.graphicsStorage=true;
   layer.name=String(path).split(/[\\/]/).at(-1).replace(/\.gpkg$/i,"");
   for(const key of ["name","color","opacity","radius","weight","groupPath"])if(graphics?.[key]!=null)layer[key]=graphics[key];
  }
  const group=window.GWMapLibre.nativeLayer(layer,item);
  state.layers.push(layer);state.geo.set(layer.id,group);group.addTo(state.map);
  document.getElementById("map-empty").hidden=true;
  const bounds=Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)?
    L.latLngBounds([b[1],b[0]],[b[3],b[2]]):null;
  if(!deferViewUpdate){g().activate(layer);g().refresh();g().bringToFront();
    if(bounds?.isValid())state.map.fitBounds(bounds.pad(.14),{maxZoom:16});
    else if(item.layer.extentMode==="sample_only"&&Array.isArray(item.layer.sampleCenter))
      state.map.setView([item.layer.sampleCenter[1],item.layer.sampleCenter[0]],13);}
  const indexed=item.indexedFeatures==null?NaN:Number(item.indexedFeatures),total=Number(item.layer.count);
     if(Number.isFinite(indexed)&&Number.isFinite(total)&&indexed<total){
     const counts="源记录 "+total.toLocaleString()+" 条，空间索引包含 "+indexed.toLocaleString()+" 条";
     if(index.envelopePending)g().log(counts+"，正在准备显示缓存");
     else g().toast(counts+"。未收录的记录缺少可显示几何或读取失败，地图覆盖未达到源记录数量。",true);
   }
  g().log("WebGL + MVT 已载入 "+source.name+" · 原始 FID 只读");
  // loadFile is closed over; the exported wrapper would miss this path. Optional, no-op without a project session.
  window.GWProject?.noteEdit?.();
  activeW.step("已挂接 GIS 图层",100);
  return {layer,bounds,stream:false,native:true};
}
 async function loadFile(path,selectedLayer=null,{deferViewUpdate=false,_legacy=false,rasterMode=null,wait:outerWait=null,nativeBatch=null,graphics=null}={}){
 if(!ensure())return;
 const owner=window.GWDocuments?.activeId;
 return await mapImport("正在读取空间数据",owner,async w=>{
   if(/\.(zglayer|qlr|lyrx)$/i.test(path)){
    const {layer}=await api("/api/fs/layer-definition/open",{method:"POST",data:{path}});
    assertDocumentStillActive(owner);
    const result=await window.GWDocuments.appendLayerDefinition(layer,w);
    if(!deferViewUpdate){g().activate(result.layer);g().refresh();g().bringToFront();}
    if(result.stream&&!deferViewUpdate)window.GWViewport?.schedule?.();
    return result;
   }
   if(/\.gwsource\.json$/i.test(path))return openLayerSourceFile(path,owner,{deferViewUpdate,wait:w});
   if(/\.(vct|xml)$/i.test(path))return importVctFile(path,owner,w);
   if(!_legacy&&/\.(gdb|gpkg|shp)$/i.test(path))
     return await loadNativeGIS(path,selectedLayer,{deferViewUpdate,wait:w,nativeBatch,graphics});
   w.step("验证路径与数据类型");
   const payload={path,layer:selectedLayer};if(rasterMode)payload.rasterMode=rasterMode;
   const response=await api("/api/fs/open",{method:"POST",data:payload});
    assertDocumentStillActive(owner);
   w.step("校验坐标并构造地图图层");
   const state=s(),feat=response.geojson?.features||[];
   const isVector=["point","line","polygon"].includes(response.kind);
   const layer={id:"local-"+Date.now()+"-"+Math.floor(Math.random()*10000),name:response.name,kind:response.kind,
     color:isVector?newSymbolColor():"#849ab3",
     opacity:isVector?.2:1,
     visible:true,features:feat,sourcePath:path,sourceLayer:selectedLayer||response.layer,crs:"EPSG:4326",
       stream:!!response.stream,loadedCount:feat.length,sourceLarge:!!response.stream,
       rasterMode:response.raster?.mode||null,
      sourceCount:Number.isFinite(response.count)?response.count:null};
   state.layers.push(layer);
   if(response.kind==="raster"){
     const overlay=L.imageOverlay(response.raster.dataUrl,response.raster.bounds,{interactive:false,opacity:1});
     state.geo.set(layer.id,overlay);overlay.addTo(state.map);
   }else g().attach(layer);
   $("map-empty").hidden=true;
    if(!deferViewUpdate){g().activate(layer);g().refresh();g().bringToFront();}
   const previewBounds=response.bounds?L.latLngBounds(response.bounds):null;
    const bounds=previewBounds?.isValid()?previewBounds:state.geo.get(layer.id)?.getBounds?.();
    if(!deferViewUpdate&&bounds?.isValid())state.map.fitBounds(bounds.pad(.20),{animate:false,maxZoom:15});
    if(response.stream&&!deferViewUpdate)window.GWViewport?.schedule?.();
    if(response.encodingWarning)g().toast("数据源“"+response.name+"”存在异常属性字节，已尽可能恢复有效几何；请核对损坏字段。",true);
   w.step("建立数据引用与首屏预览完成",100);
    g().log(response.stream
      ? "已连接大数据："+response.name+"（先加载"+feat.length+"条预览，可见范围持续更新）"
      : "加载本地数据："+response.name+" · "+(response.kind==="raster"?"栅格预览":feat.length+" 要素"));
   window.GWProject?.noteEdit?.();
   return {layer,bounds:bounds?.isValid()?bounds:null,stream:!!response.stream};
 },outerWait);
}
async function loadFiles(tasks,{callback=null,prepare=null,wait:outerWait=null}={}){
 if(!ensure())throw Error("请登录后再添加数据");
 const activeDocument=window.GWDocuments?.activeId;
 const batchStartMs=performance.now();
  const runBatch=async w=>{
  if(typeof prepare==="function"){
   const ok=await prepare(w);
   if(ok===false)return {successes:[],failures:[],aborted:true};
  }
  const successes=[],skipped=[],failures=[],nativeBatch={status:null,catalogues:new Map()};
  const normSrcPath=p=>String(p||"").trim().replace(/[\\/]+/g,"\\").toLowerCase();
  const findDuplicateLayer=(path,layerName)=>{const np=normSrcPath(path),nl=String(layerName||"").trim().toLowerCase();if(!np)return null;return (s()?.layers||[]).find(l=>{const lp=normSrcPath(l.sourcePath||l.source?.path);if(!lp||lp!==np)return false;const ll=String(l.sourceLayer||"").trim().toLowerCase();return nl?ll===nl:true;})||null;};
  for(let i=0;i<tasks.length;i+=1){
   const task=tasks[i];
   // Do not accidentally add a late result to a different map document.
   if(activeDocument&&window.GWDocuments?.activeId!==activeDocument){
    failures.push("加载期间切换了地图文档，后续文件已停止导入");break;
   }
   const sub=phaseWait(w,i,tasks.length);
   if(!callback){const dup=findDuplicateLayer(task.path,task.layer);if(dup){sub?.step("已在地图中，跳过重复导入",100);skipped.push({task,existing:dup});continue;}}
   try{
    sub?.step("正在读取数据",0);
    const result=callback?await callback(task.path,task.layer,sub):
     await loadFile(task.path,task.layer,{deferViewUpdate:true,wait:sub,nativeBatch});
    assertDocumentStillActive(activeDocument);
    sub?.step("已载入",100);
    successes.push({task,result});
   }catch(error){
    sub?.step("未载入："+(error.message||"加载失败"),100);
    failures.push(task.path+(task.layer?" / "+task.layer:"")+"："+(error.message||"加载失败"));
    if(error.code==="IMPORT_CANCELLED")break;
   }finally{sub?.setCancel(null);}
  }
  const loadedResults=successes.map(item=>item.result).filter(result=>result?.layer);
  if(loadedResults.length){
   assertDocumentStillActive(activeDocument);
   w.step("正在统一显示地图",tasks.length===1?100:95);
   const last=loadedResults[loadedResults.length-1].layer;
   const ranges=loadedResults.map(result=>result.bounds).filter(b=>b?.isValid?.());
   const combined=ranges.reduce((out,b)=>out?out.extend(b):L.latLngBounds(b.getSouthWest(),b.getNorthEast()),null);
   g().activate(last);
   g().refresh();g().bringToFront();
   if(!combined&&last.nativeRegistration?.layer?.sampleCenter){const c=last.nativeRegistration.layer.sampleCenter;s().map.setView([c[1],c[0]],13);}if(combined?.isValid())s().map.fitBounds(combined.pad(.16),{animate:false,maxZoom:15});
   // Only one viewport request after all layers have been registered.
   if(loadedResults.some(result=>result.stream))window.GWViewport?.schedule?.();
  }
  w.step("完成",100);
  if(!loadedResults.length&&skipped.length&&!failures.length){const lastDup=skipped[skipped.length-1].existing;if(lastDup){g().activate(lastDup);g().refresh();}}
  const loadDurationMs=Math.max(1,Math.round(performance.now()-batchStartMs));
   window.GWLastLoadPerf={count:successes.length,skipped:skipped.length,failures:failures.length,durationMs:loadDurationMs,ts:Date.now()};
   const secStr=(loadDurationMs/1000).toFixed(loadDurationMs<1000?2:1)+"s";
   if(failures.length){const p=[];if(successes.length)p.push("成功 "+successes.length+" 项");if(skipped.length)p.push("跳过重复 "+skipped.length+" 项");p.push("失败 "+failures.length+" 项");g()?.toast?.(p.join("，")+"（耗时 "+secStr+"）："+failures.slice(0,2).join("；"),true);}else if(successes.length&&skipped.length)g()?.toast?.("已添加 "+successes.length+" 个数据图层，跳过 "+skipped.length+" 个重复图层，地图已统一更新（耗时 "+secStr+"）");else if(!successes.length&&skipped.length)g()?.toast?.("所选 "+skipped.length+" 个图层已在当前地图中，已自动跳过重复导入（耗时 "+secStr+"）");else if(successes.length>1)g()?.toast?.("已添加 "+successes.length+" 个数据图层，地图已统一更新（耗时 "+secStr+"）");
   else if(!failures.length&&successes.length===1)g()?.toast?.("已添加数据图层，地图已更新（耗时 "+secStr+"）");
  return {successes,skipped,failures};
 };
 return await mapImport("正在添加数据",activeDocument,runBatch,outerWait);
}
function renameMap(id=window.GWDocuments?.activeId){
 const target=window.GWDocuments?.list?.find(x=>x.id===id);
 if(!target){g()?.toast?.("没有可重命名的地图文档",true);return;}
 const shell=overlay("重命名地图文档",
  '<label class="gw-field">地图名称<input id="gw-rename-map-name" maxlength="65" autocomplete="off"></label>',
  [{text:"取消",run:closeDialog},{text:"保存名称",primary:true,run:()=>{
   const next=shell.querySelector("#gw-rename-map-name")?.value.trim();
   if(!window.GWDocuments?.rename(id,next)){
    g()?.toast?.("地图名称为空、重复或长度超过65字",true);return;
   }
   closeDialog();
  }}]);
 shell.querySelector("#gw-rename-map-name").value=target.name;
 shell.querySelector("#gw-rename-map-name").onkeydown=e=>{
  if(e.key==="Enter"){e.preventDefault();shell.querySelector("#gw-actions button:last-child")?.click();}
  if(e.key==="Escape"){e.preventDefault();closeDialog();}
 };
 window.GWInteraction?.dialogOpened?.("renamemap");
 shell.querySelector("#gw-rename-map-name").focus();
}
async function newMap(){
 if(!ensure())return false;
 const docs=window.GWDocuments;
 if(!docs?.activeId)return g().toast("地图文档管理器尚未就绪",true);
 if(window.GWProject?.session?.operation&&window.GWProject.session.operation!=="idle")return g().toast("已有工程操作正在进行",true);
 try{
  const created=await window.GWProject?.ensureMapSession?.();
  if(created?.ok===false)return false;
  const names=docs.list.map(d=>d.name),base="地图文档";
  const indexes=names.filter(n=>/^地图文档 \d+$/.test(n)).map(n=>Number(n.slice(base.length).trim()));
  const name=names.includes(base)||indexes.length?base+" "+(Math.max(0,...indexes)+1):base;
  const reusable=created?.created&&docs.list.length===1&&!s().layers.length&&!s().drafts?.length;
  const id=reusable?(docs.rename(docs.activeId,name)&&docs.activeId):docs.create(name);
  if(!id)return g().toast("新建地图失败",true);
  // View presentation stays WGS84; source CRS metadata is never guessed or changed.
  s().map.fitBounds?.(L.latLngBounds([15,70],[55,140]),{maxZoom:6});
  docs.capture();window.GWProject?.noteEdit?.();refreshClipboardCommands();return id;
 }catch(error){g().toast("新建地图失败："+error.message,true);return false;}
}
const CSS_PIXELS_PER_METER=96/0.0254,WEB_MERCATOR_M_PER_PIXEL=156543.03392804097;
function scaleDenominator(latitude,zoom){
 const lat=Number(latitude),z=Number(zoom);
 if(!Number.isFinite(lat)||!Number.isFinite(z)||z<0||z>24)return null;
 const scale=WEB_MERCATOR_M_PER_PIXEL*Math.cos(Math.max(-85.05112878,Math.min(85.05112878,lat))*Math.PI/180)/Math.pow(2,z)*CSS_PIXELS_PER_METER;
 return Number.isFinite(scale)&&scale>0?scale:null;
}
function zoomForScale(denominator,latitude){
 const scale=Number(denominator),lat=Number(latitude);
 if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(lat)||Math.abs(lat)>90)return null;
 const base=scaleDenominator(lat,0);if(!base)return null;
 const zoom=Math.log2(base/scale);
 return Number.isFinite(zoom)&&zoom>=0&&zoom<=24?zoom:null;
}
function formattedScale(){
 const m=s()?.map;if(!m)return null;
 const center=m.getCenter(),denominator=scaleDenominator(center.lat,m.getZoom());
 return denominator?Math.max(1,Math.round(denominator)).toLocaleString("zh-CN"):null;
}
function locate(){
 const center=s()?.map?.getCenter(),scale=scaleDenominator(center?.lat??32.05372,s()?.map?.getZoom()??15);
 overlay("定位到坐标",'<p class="gw-hint">输入 WGS84 十进制度，经度和纬度分别使用 EPSG:4326。可选输入比例尺分母。</p><div class="gw-grid2"><label class="gw-field">经度 X <input id="gw-x" type="number" step="any" value="118.7735"></label><label class="gw-field">纬度 Y <input id="gw-y" type="number" step="any" value="32.05372"></label></div><label class="gw-field">目标比例尺 1:N（可留空）<input id="gw-locate-scale" type="number" min="1" step="1" value="'+(scale?String(Math.round(scale)):"")+'"></label>',[{text:"取消",run:closeDialog},{text:"定位",primary:true,run:()=>{
 const x=Number($("gw-x").value),y=Number($("gw-y").value);if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>180||Math.abs(y)>90){g().toast("坐标超出范围",true);return;}
 const text=$("gw-locate-scale").value.trim();let zoom=s().map.getZoom();
 if(text){zoom=zoomForScale(Number(text),y);if(zoom===null){g().toast("比例尺须为正数，且须处于地图支持的缩放范围",true);return;}}
 s().map.setView([y,x],zoom,{animate:false});closeDialog();g().log("定位："+x+","+y);
 }}]);
}
function setScale(){
 const m=s()?.map;if(!m)return false;
 const center=m.getCenter(),scale=scaleDenominator(center.lat,m.getZoom());
 overlay("缩放到比例尺",'<p class="gw-hint">输入比例尺分母，例如 50000 表示 1:50,000。换算使用 Web Mercator 与标准 96 DPI CSS 像素。</p><label class="gw-field">目标比例尺 1:N<input id="gw-target-scale" type="number" min="1" step="1" value="'+(scale?String(Math.round(scale)):"")+'"></label>',[{text:"取消",run:closeDialog},{text:"应用",primary:true,run:()=>{
  const value=Number($("gw-target-scale").value),at=s()?.map?.getCenter(),zoom=zoomForScale(value,at?.lat);
  if(zoom===null){g().toast("比例尺须为正数，且须处于地图支持的缩放范围",true);return;}
  s().map.setView([at.lat,at.lng],zoom,{animate:false});closeDialog();
  g().toast("已缩放到约 1:"+Math.round(value).toLocaleString("zh-CN"));
 }}]);
 return true;
}
function addBookmarkDialog(){
 const list=window.GWDocuments?.bookmarks||[];
 overlay("新建书签",'<p class="gw-hint">将当前地图中心与缩放保存到当前地图文档，并随工程保存。</p><label class="gw-field">书签名称<input id="gw-bookmark-name" maxlength="65" value="书签 '+(list.length+1)+'"></label>',[{text:"取消",run:closeDialog},{text:"保存书签",primary:true,run:()=>{
  const id=window.GWDocuments?.addBookmark($("gw-bookmark-name").value);
  if(!id){g().toast("请输入 1 至 65 个字符的书签名称",true);return;}
  closeDialog();g().toast("书签已保存到当前地图文档");
 }}]);
 return true;
}
function manageBookmarks(){
 const shell=overlay("管理书签",'<p class="gw-hint">书签保存在当前地图文档中。选择定位、修改名称或删除。</p><div id="gw-bookmarks-list"></div>',[{text:"关闭",run:closeDialog}]);
 const host=shell.querySelector("#gw-bookmarks-list");
 const render=()=>{
  host.replaceChildren();const entries=window.GWDocuments?.bookmarks||[];
  if(!entries.length){const empty=document.createElement("div");empty.className="table-empty";empty.textContent="当前地图文档没有书签";host.append(empty);return;}
  for(const item of entries){
   const row=document.createElement("div");row.className="property-row";
   const field=document.createElement("label");field.className="gw-field";field.textContent="书签名称";
   const input=document.createElement("input");input.type="text";input.maxLength=65;input.value=item.name;input.setAttribute("aria-label","书签名称："+item.name);field.append(input);
   const actions=document.createElement("div");actions.className="gw-dialog-foot";
   const make=(label,run,primary=false)=>{const button=document.createElement("button");button.type="button";button.className=primary?"gw-btn gw-primary":"gw-btn";button.textContent=label;button.onclick=run;actions.append(button);};
   make("定位",()=>{window.GWDocuments?.goBookmark(item.id);closeDialog();});
   make("保存名称",()=>{if(!window.GWDocuments?.renameBookmark(item.id,input.value)){g().toast("书签名称不能为空且不能超过65个字符",true);return;}render();g().toast("书签名称已保存");},true);
   make("删除",()=>{window.GWDocuments?.deleteBookmark(item.id);render();});
   row.append(field,actions);host.append(row);window.GWUI?.bind?.(row);
  }
 };
 render();return true;
}
function clearToolArtifacts(){
 const state=s(),map=state?.map;
 // These are temporary tool annotations, never persisted GIS draft layers.
 for(const marker of markers.splice(0))try{marker.remove?.();}catch(_){}
 if(state?.measureLine){try{map?.removeLayer(state.measureLine);}catch(_){}state.measureLine=null;}
}
function setMode(next,{silent=false}={}){
  selectionGestureSerial++;
  measurementSerial++;measurementAbort?.abort();measurementAbort=null;measurementEpoch=newMeasurementId();
  cancelPointerPreview();drawpts=[];polygonSelect=[];clearToolArtifacts();markerPreviewArmed=true;if(next!=="measurefeature")window.GWMapTools?.clearFeature?.();
  if(next!=="identify")closeIdentifyPopup();
  window.GWLivePreview?.clear();
  mode=next;
 const owned=window.GWMapTools?.onMode?.(next)===true;
 if(s()?.map){s().map.getContainer().style.cursor=mode==="measurefeature"?"crosshair":"";
  if(["select","selectbox","selectpolygon","boxin","boxout","area","measure","marker"].includes(mode))s().map.dragging.disable();else s().map.dragging.enable();
  s().map.getContainer().classList.toggle("is-drawing",["area","measure","marker","boxin","boxout","selectbox"].includes(mode));}
 if(!owned&&!silent)g()?.toast?.("地图工具："+({pan:"平移",identify:"识别",select:"点选",marker:"标记",measure:"距离量测",area:"面积量测",measurefeature:"要素量测",selectbox:"矩形选择",selectpolygon:"多边形选择",boxin:"拉框放大",boxout:"拉框缩小",editor:"要素编辑"}[next]||next)); refreshSelectionCommands();
}
function identity(item){return String(item.layer?.id)+"|"+String(item.feature?.id);}
const selectionScopes=new Map();
function selectionScopeState(){return selectionScopes.get(window.GWDocuments?.activeId||"default")||{mode:"all",ids:[]};}
function selectionAcceptsLayer(layer){const scope=selectionScopeState();return scope.mode==="all"||scope.ids.includes(String(layer?.id));}
function setSelectionScope(mode,ids=[]){if(!["all","specific"].includes(mode)||!Array.isArray(ids)||ids.some(id=>typeof id!=="string"))throw Error("图层选择范围无效");selectionScopes.set(window.GWDocuments?.activeId||"default",{mode,ids:[...new Set(ids)]});}
function setSelectionCombine(value){if(!["create","add","remove","filter","toggle"].includes(value))throw Error("选择方式无效");selectionMode=value;}
function setEditorSelectionCombine(value){if(!["create","add","remove","filter","toggle"].includes(value))throw Error("选择方式无效");editorSelectionMode=value;}
function setSelectionOrigin(origin){selectionOrigin=origin==="editor"?"editor":"map";}
function selectionCombine(event){return event?.altKey?"remove":event?.ctrlKey?"toggle":event?.shiftKey?"add":(selectionOrigin==="editor"?editorSelectionMode:selectionMode);}
function circleSelectionShape(center,edge,mapObject=s()?.map){
 if(!mapObject?.latLngToContainerPoint||!mapObject.raw?.unproject)return null;
 const a=mapObject.latLngToContainerPoint(center),b=mapObject.latLngToContainerPoint(edge);
 const radius=Math.hypot(b.x-a.x,b.y-a.y);if(!Number.isFinite(radius)||radius<5)return null;
 const ring=[];
 for(let i=0;i<64;i++){
  const angle=2*Math.PI*i/64,p=mapObject.raw.unproject([a.x+Math.cos(angle)*radius,a.y+Math.sin(angle)*radius]);
  if(!Number.isFinite(p.lng)||!Number.isFinite(p.lat))return null;
  ring.push([p.lng,p.lat]);
 }
 ring.push(ring[0].slice());
 return {type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[ring]}};
}
function rectangleSelectionShape(bounds){
 if(!bounds?.isValid?.())return null;
 const sw=bounds.getSouthWest(),ne=bounds.getNorthEast();
 const ring=[[sw.lng,sw.lat],[ne.lng,sw.lat],[ne.lng,ne.lat],[sw.lng,ne.lat],[sw.lng,sw.lat]];
 return {type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[ring]}};
}
function circlePreviewPoints(center,edge,mapObject=s()?.map){
 const shape=circleSelectionShape(center,edge,mapObject);
 return shape?.geometry.coordinates[0].slice(0,-1).map(pair=>L.latLng(pair[1],pair[0]))||[];
}
function resetSelectionStyles(targetLayer=null,layerFids=null){
 const state=s();if(!state)return;
 let keys;
 for(const layer of targetLayer?[targetLayer]:state.layers){
  const parts=state.geo.get(layer.id);
  if(typeof parts?.select==="function"||typeof parts?.eachLayer!=="function")continue;
  if(!layerFids&&!keys)keys=new Set(selected.map(identity));
  parts.eachLayer(sh=>{
   if(!sh.feature || typeof sh.setStyle!=="function")return;
   const active=layerFids?layerFids.has(String(sh.feature.id)):keys.has(identity({layer,feature:sh.feature}));
   const layerOp=Number.isFinite(Number(layer.opacity))?Math.max(0,Math.min(1,Number(layer.opacity))):.2;
   const base={color:layer.color,fillColor:layer.color,
     weight:layer.kind==="line"?3:1.4,
     opacity:layer.kind==="line"?layerOp:.95,
     fillOpacity:layerOp};
   sh.setStyle(active?{...base,color:"#f6ba47",fillColor:"#f6ba47",
     weight:layer.kind==="point"?3.5:4.5,opacity:1,fillOpacity:layer.kind==="polygon"?.52:1}:base);
   if(active)sh.bringToFront?.();
  });
 }
}
function setSelected(items,{combine="create",preserveContext=false,skipRefresh=false,origin="map",targetLayer=null}={}){
 const state=s();if(!state)return false;
 if(targetLayer&&!state.layers.includes(targetLayer))return false;
 const eligible=items.filter(x=>x?.feature&&x?.layer&&state.layers.includes(x.layer)&&(!targetLayer||x.layer===targetLayer));
 const previous=selected.filter(x=>state.layers.includes(x.layer));
 const old=new Map(previous.filter(x=>!targetLayer||x.layer===targetLayer).map(x=>[identity(x),x]));
 const preserved=targetLayer?previous.filter(x=>x.layer!==targetLayer):[];
 const incoming=new Map(eligible.map(x=>[identity(x),x]));
 if(combine==="create")selected=[...incoming.values()];
 else if(combine==="add")selected=[...new Map([...old,...incoming]).values()];
 else if(combine==="remove")selected=[...old.values()].filter(x=>!incoming.has(identity(x)));
 else if(combine==="toggle"){
  for(const [key,val] of incoming){if(old.has(key))old.delete(key);else old.set(key,val);}
  selected=[...old.values()];
 }else if(combine==="filter")selected=[...old.values()].filter(x=>incoming.has(identity(x)));
 else return false;
 if(targetLayer)selected=preserved.concat(selected);
 if(!preserveContext&&selected.length){state.layer=selected.at(-1).layer;state.feature=selected.length===1?selected[0].feature:null;}
 else if(!preserveContext)state.feature=null;
 resetSelectionStyles();window.GWMapLibre?.syncSelection?.(selected);
  if(origin!=="attribute-table")window.GWAttributeTable?.adoptMapSelection?.(selected);
 refreshSelectionCommands();if(!skipRefresh)g()?.refresh?.();
 if(!skipRefresh)g()?.log?.("选中 "+selected.length+" 个要素");
 return true;
}
function replaceLayerSelection(layer,items,fids){
 const state=s();if(!state?.layers.includes(layer))return;
 const other=selected.filter(item=>item.layer!==layer);
 selected=other.length?other.concat(items):items;
 resetSelectionStyles(layer,fids);
 window.GWMapLibre?.syncLayerSelection?.(layer,fids);
 refreshSelectionCommands();
}
function selectionEnabled(command){
 if(!s()?.map||!window.GWDocuments?.activeId||window.GWProject?.session?.operation&&window.GWProject.session.operation!=="idle")return false;
 if(command==="clearselect"||command==="gis.ref-map.g5-a4")return selected.length>0;
 return true;
}
function refreshSelectionCommands(){
 const activeTool=window.GWInteraction?.activeTool||mode;
 const isSelectTool=["select","selectbox","selectpolygon"].includes(activeTool);
 document.querySelectorAll?.('button[data-gw-ref-menu="gis.ref-map.g5-a1"],button[data-gw-ref-menu="gis.ref-editor.g2-a1"]')?.forEach?.(btn=>{
  btn.classList.toggle("gw-tool-active",isSelectTool);
  btn.setAttribute("aria-pressed",String(isSelectTool));
 });
 document.querySelectorAll?.('button[data-command="gis.ref-map.g5-a4"],button[data-command="clearselect"]')?.forEach?.(btn=>{
  btn.dataset.selectionCount=String(selected.length);
 });
}
function selectionOptions(){
 const values=[["create","重新选择"],["add","追加要素"],["toggle","切换要素"],["remove","从选中集移除"]];
 overlay("选择工具设置",'<p class="gw-hint">选择 Tool 持续激活，直到主动切换或按 Esc。鼠标点选或拖动框选；Shift 追加、Ctrl 切换、Alt 移除。</p><label class="gw-field">默认选择方式<select id="gw-select-combine">'+values.map(x=>'<option value="'+x[0]+'"'+(selectionMode===x[0]?' selected':'')+'>'+x[1]+'</option>').join("")+'</select></label>',
 [{text:"取消",run:closeDialog},{text:"应用",primary:true,run:()=>{
  selectionMode=$("gw-select-combine").value;closeDialog();g().toast("选择方式："+selectionMode);
 }}]);
}
function selectFeature(layer,feature,event){
 if(!s()?.layers.includes(layer)||!selectionAcceptsLayer(layer))return false;
 setSelected([{layer,feature}],{combine:selectionCombine(event)});
 // Selection stays active until the user explicitly changes the map Tool.
 return true;
}
let identifyScope="top_down_stop_at_first",identifyLayerId="",identifyLastPoint=null,identifySnapshot=null,identifyFocusedIndex=-1,identifyPinned=false,identifyWindow=null,identifyHighlightIds=[],identifyContextMenu=null,identifySplitRatio=0.38;
function identifyDisplayName(layer,feature,index){
 const props=feature?.properties||{};
 const preferred=[layer?.displayField,"MC","NAME","TITLE","ZDDM","BDCDYH","BSM","DJH","QLR","YSDM","OBJECTID","FID","ID"].filter(Boolean);
 for(const key of preferred){
  const v=props[key];
  if(v!==null&&v!==undefined&&String(v).trim()!=="")return String(v).trim();
 }
 return feature?.id!==null&&feature?.id!==undefined&&String(feature.id).trim()!==""?"要素 #"+String(feature.id):"要素 "+(index+1);
}
function identifyFormatValue(value){
 if(value===null||value===undefined)return "<空>";
 if(typeof value==="string")return value.trim()===""?"<空>":value;
 if(typeof value==="object")try{return JSON.stringify(value);}catch(_){return String(value);}
 return String(value);
}
function identifyBuildFields(layer,feature,sourceKind){
 const rows=[];
 const props=feature?.properties||{};
 for(const [k,v] of Object.entries(props)){
  if(String(k).startsWith("_gw"))continue;
  rows.push({name:String(k),value:identifyFormatValue(v),derived:false});
 }
 rows.push({name:"要素 ID",value:feature?.id!==null&&feature?.id!==undefined?String(feature.id):"<空>",derived:true});
 rows.push({name:"几何类型",value:feature?.geometry?.type?String(feature.geometry.type):String(layer?.kind||"未知"),derived:true});
 rows.push({name:"数据源",value:(layer?.nativeMvt||sourceKind==="native")?"Native MVT / 原始数据源":"矢量图层",derived:true});
 return rows;
}
function closeIdentifyContextMenu(){
 if(identifyContextMenu){try{identifyContextMenu.remove();}catch(_){}identifyContextMenu=null;}
}
function paintIdentifyHighlight(geometry){
 const raw=s()?.map?.raw;
 if(!raw)return;
 for(const id of identifyHighlightIds){
  try{if(raw.getLayer(id))raw.removeLayer(id);}catch(_){}
  try{if(raw.getSource(id))raw.removeSource(id);}catch(_){}
 }
 identifyHighlightIds=[];
 if(!geometry)return;
 const id="gw-identify-highlight";
 const draw=()=>{
  if(s()?.map?.raw!==raw)return;
  if(!raw.getSource(id))raw.addSource(id,{type:"geojson",data:{type:"Feature",properties:{},geometry}});
  const gType=String(geometry.type||"");
  if(gType.includes("Polygon"))raw.addLayer({id:id+"-fill",type:"fill",source:id,paint:{"fill-color":"#0ea5e9","fill-opacity":0.24}});
  if(!gType.includes("Point"))raw.addLayer({id:id+"-line",type:"line",source:id,paint:{"line-color":"#0ea5e9","line-width":3,"line-opacity":0.92}});
  if(gType.includes("Point"))raw.addLayer({id:id+"-pt",type:"circle",source:id,paint:{"circle-radius":7,"circle-color":"#0ea5e9","circle-opacity":0.88,"circle-stroke-color":"#ffffff","circle-stroke-width":2}});
  identifyHighlightIds=[id+"-fill",id+"-line",id+"-pt",id];
 };
 if(raw.isStyleLoaded?.())draw();else raw.once?.("load",draw);
}
async function zoomIdentifyFeature(index,{panOnly=false}={}){
 const snapshot=identifySnapshot,item=snapshot?.features?.[index];
 if(!item)return;
 return zoomSelected(item.layer.id,[item],{
  panOnly,useEditGeometry:true,maxZoom:18,tableStillActive:()=>identifySnapshot===snapshot
 });
}
function dismissIdentifyPopup(){
 closeIdentifyContextMenu();
 paintIdentifyHighlight(null);
 identifyPinned=false;
 if(identifyWindow)identifyWindow.hidden=true;
}
function closeIdentifyPopup(){
 dismissIdentifyPopup();
 identifySnapshot=null;
 identifyLastPoint=null;
 identifyFocusedIndex=-1;
}
function identifiableVectorLayers(){
 return (s()?.layers||[]).filter(l=>l&&l.visible&&l.kind!=="raster"&&l.kind!=="table");
}
function refreshIdentifyScopeOptions(win=identifyWindow){
 const select=win?.querySelector?.("#gw-identify-scope");
 if(!select)return;
 const layers=identifiableVectorLayers();
 const opts=[
  {value:"top_down_stop_at_first",label:"最上层可识别图层"},
  {value:"top_down_all",label:"所有可见图层"},
  ...layers.map(l=>({value:"layer:"+String(l.id),label:"图层："+String(l.name||l.id)}))
 ];
 if(identifyScope==="layer"&&identifyLayerId&&!layers.some(l=>String(l.id)===String(identifyLayerId))){
  opts.push({value:"layer:"+String(identifyLayerId),label:"图层（当前不可见）"});
 }
 select.replaceChildren();
 for(const opt of opts){
  const el=document.createElement("option");
  el.value=opt.value;el.textContent=opt.label;
  select.append(el);
 }
 select.value=identifyScope==="layer"&&identifyLayerId?"layer:"+String(identifyLayerId):identifyScope;
}
function positionIdentifyWindow(win,point,latlng,forceReanchor=false){
 if(!win||!win.style)return;
 const stage=document.getElementById("map-stage")||document.body;
 const rect=stage?.getBoundingClientRect?.();
 if(!rect||!rect.width||!rect.height)return;
 const w=Math.min(win.offsetWidth||400,Math.max(260,rect.width-24));
 const h=Math.min(win.offsetHeight||520,Math.max(240,rect.height-24));
 const margin=12,offset=14;
 const maxLeft=Math.max(margin,rect.width-w-margin),maxTop=Math.max(margin,rect.height-h-margin);
 if(!forceReanchor&&identifyPinned&&!win.hidden&&win.style.left&&win.style.top){
  const curX=parseFloat(win.style.left),curY=parseFloat(win.style.top);
  if(Number.isFinite(curX)&&Number.isFinite(curY)){
   win.style.left=Math.round(Math.max(margin,Math.min(curX,maxLeft)))+"px";
   win.style.top=Math.round(Math.max(margin,Math.min(curY,maxTop)))+"px";
   return;
  }
 }
 const m=s()?.map,mapEl=m?.getContainer?.(),mapRect=mapEl?.getBoundingClientRect?.();
 const offX=mapRect?(mapRect.left-rect.left):0,offY=mapRect?(mapRect.top-rect.top):0;
 let anchor=point&&Number.isFinite(point.x)&&Number.isFinite(point.y)?{x:point.x+offX,y:point.y+offY}:null;
 if(!anchor&&latlng&&typeof m?.latLngToContainerPoint==="function"){
  const pt=m.latLngToContainerPoint(latlng);
  if(pt&&Number.isFinite(pt.x)&&Number.isFinite(pt.y))anchor={x:pt.x+offX,y:pt.y+offY};
 }
 if(!anchor)anchor={x:Math.round(rect.width*0.42),y:Math.round(rect.height*0.32)};
 let x=anchor.x+offset,y=anchor.y+offset;
 if(x+w>rect.width-margin)x=anchor.x-w-offset;
 if(y+h>rect.height-margin)y=anchor.y-h-offset;
 x=Math.max(margin,Math.min(x,maxLeft));
 y=Math.max(margin,Math.min(y,maxTop));
 win.style.left=Math.round(x)+"px";
 win.style.top=Math.round(y)+"px";
}
function renderIdentifyFields(featureItem){
 const win=identifyWindow;if(!win)return;
 const tbody=win.querySelector("#gw-identify-fields-body"),badge=win.querySelector("#gw-identify-field-count");
 if(!tbody||!badge)return;
 tbody.replaceChildren();
 const fields=featureItem?.fields||[];
 badge.textContent=fields.length+" 个字段";
 if(!fields.length){
  const tr=document.createElement("tr");tr.className="gw-identify-table-empty";
  const td=document.createElement("td");td.colSpan=2;td.textContent=featureItem?"无属性字段":"选择上方命中要素以查看属性";
  tr.append(td);tbody.append(tr);return;
 }
 for(const field of fields){
  const tr=document.createElement("tr");
  if(field.derived)tr.className="is-derived";
  const tdName=document.createElement("td");tdName.textContent=field.name;tdName.title=field.name;
  const tdVal=document.createElement("td");tdVal.textContent=field.value;tdVal.title=field.value;
  tr.append(tdName,tdVal);tbody.append(tr);
 }
}
function focusIdentifyFeature(index){
 const win=identifyWindow;if(!win||!identifySnapshot)return;
 const features=identifySnapshot.features||[];
 if(index<0||index>=features.length){
  identifyFocusedIndex=-1;renderIdentifyFields(null);paintIdentifyHighlight(null);return;
 }
 identifyFocusedIndex=index;
 win.querySelectorAll(".gw-identify-feature-item").forEach(btn=>{
  const active=Number(btn.dataset.index)===index;
  btn.classList.toggle("is-selected",active);
  btn.setAttribute("aria-selected",String(active));
 });
 const focused=features[index];
 renderIdentifyFields(focused);
 paintIdentifyHighlight(focused.feature?.geometry||null);
}
function openIdentifyContextMenu(clientX,clientY,index){
 closeIdentifyContextMenu();
 const menu=document.createElement("div");
 menu.id="gw-identify-context-menu";
 menu.className="gis-context-menu gw-identify-context-menu";
 menu.setAttribute("role","menu");
 const item=identifySnapshot?.features?.[index];
 const items=[
  {label:"闪烁该要素",run:()=>item&&flashFeatures([item])},
  {label:"缩放到该要素",run:()=>{void zoomIdentifyFeature(index);}},
  {label:"平移到该要素",run:()=>{void zoomIdentifyFeature(index,{panOnly:true});}}
 ];
 for(const entry of items){
  const btn=document.createElement("button");
  btn.type="button";btn.textContent=entry.label;
  btn.addEventListener("click",e=>{
   e.stopPropagation();closeIdentifyContextMenu();
   void Promise.resolve().then(entry.run).catch(reportFeatureFlashFailure);
  });
  menu.append(btn);
 }
 document.body.append(menu);
 window.GWUI?.bind(menu);
 const vw=window.innerWidth||1280,vh=window.innerHeight||800;
 const mw=menu.offsetWidth||160,mh=menu.offsetHeight||108;
 menu.style.left=Math.max(8,Math.min(clientX,vw-mw-8))+"px";
 menu.style.top=Math.max(8,Math.min(clientY,vh-mh-8))+"px";
 identifyContextMenu=menu;
}
function renderIdentifyTree(){
 const win=identifyWindow;if(!win)return;
 const tree=win.querySelector("#gw-identify-tree"),badge=win.querySelector("#gw-identify-result-count");
 if(!tree||!badge)return;
 tree.replaceChildren();
 const features=identifySnapshot?.features||[];
 badge.textContent=identifySnapshot?(features.length+" 个要素"):"等待识别";
 if(!features.length){
  const empty=document.createElement("div");empty.className="gw-identify-empty";empty.textContent="当前位置没有可识别结果";
  tree.append(empty);return;
 }
 const grouped=new Map();
 features.forEach((item,index)=>{
  const key=String(item.layerId)+"|"+String(item.layerName);
  if(!grouped.has(key))grouped.set(key,{layerName:item.layerName,items:[]});
  grouped.get(key).items.push({index,item});
 });
 for(const group of grouped.values()){
  const sec=document.createElement("div");sec.className="gw-identify-group";
  const head=document.createElement("button");
  head.type="button";head.className="gw-identify-group-head";head.setAttribute("aria-expanded","true");
  head.innerHTML='<span class="gw-identify-caret">▾</span><span class="gw-identify-group-name"></span><span class="gw-identify-group-count"></span>';
  head.querySelector(".gw-identify-group-name").textContent=group.layerName;
  head.querySelector(".gw-identify-group-count").textContent="("+group.items.length+")";
  const list=document.createElement("div");list.className="gw-identify-group-items";
  head.addEventListener("click",()=>{
   const expanded=head.getAttribute("aria-expanded")==="true";
   head.setAttribute("aria-expanded",String(!expanded));
   head.querySelector(".gw-identify-caret").textContent=expanded?"▸":"▾";
   list.hidden=expanded;
  });
  for(const entry of group.items){
   const itemBtn=document.createElement("button");
   itemBtn.type="button";itemBtn.className="gw-identify-feature-item";
   itemBtn.dataset.index=String(entry.index);
   itemBtn.setAttribute("role","treeitem");
   itemBtn.setAttribute("aria-selected","false");
   itemBtn.textContent=entry.item.displayName;
   itemBtn.title=entry.item.displayName;
   itemBtn.addEventListener("click",()=>{closeIdentifyContextMenu();focusIdentifyFeature(entry.index);});
   itemBtn.addEventListener("dblclick",e=>{e.preventDefault();closeIdentifyContextMenu();focusIdentifyFeature(entry.index);zoomIdentifyFeature(entry.index);});
   itemBtn.addEventListener("contextmenu",e=>{e.preventDefault();e.stopPropagation();focusIdentifyFeature(entry.index);openIdentifyContextMenu(e.clientX,e.clientY,entry.index);});
   list.append(itemBtn);
  }
  sec.append(head,list);tree.append(sec);
 }
}
function ensureIdentifyWindow(){
 if(identifyWindow&&identifyWindow.isConnected)return identifyWindow;
 if(typeof document.createElement!=="function")return null;
 const stage=document.getElementById("map-stage")||document.body;
 if(!stage?.append)return null;
 const win=document.createElement("aside");
 win.id="gw-identify-window";
 win.className="gw-identify-window";
 win.setAttribute("role","dialog");
 win.setAttribute("aria-label","识别结果");
 win.hidden=true;
 win.innerHTML=
  '<header class="gw-identify-head" id="gw-identify-drag-head"><div class="gw-identify-title"><span class="gw-identify-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg></span><strong>识别</strong></div><button type="button" class="gw-identify-close" id="gw-identify-close" aria-label="关闭识别结果" title="关闭">×</button></header>'+
  '<div class="gw-identify-content">'+
   '<div class="gw-identify-card gw-identify-scope-card"><label for="gw-identify-scope">识别范围</label><select id="gw-identify-scope" aria-label="识别范围"></select></div>'+
   '<div class="gw-identify-split" id="gw-identify-split">'+
    '<section class="gw-identify-card gw-identify-panel gw-identify-panel-top" id="gw-identify-result-panel"><header class="gw-identify-section-head"><span>命中要素</span><span class="gw-identify-badge" id="gw-identify-result-count">等待识别</span></header><div class="gw-identify-tree" id="gw-identify-tree" role="tree" aria-label="识别结果"></div></section>'+
    '<div class="gw-identify-splitter" id="gw-identify-splitter" role="separator" aria-orientation="horizontal" data-gw-tip-desc="拖动调整区域高度"></div>'+
    '<section class="gw-identify-card gw-identify-panel gw-identify-panel-bottom" id="gw-identify-field-panel"><header class="gw-identify-section-head"><span>属性信息</span><span class="gw-identify-badge" id="gw-identify-field-count">0 个字段</span></header><div class="gw-identify-table-wrap"><table class="gw-identify-table" aria-label="识别字段"><thead><tr><th>字段</th><th>值</th></tr></thead><tbody id="gw-identify-fields-body"></tbody></table></div></section>'+
   '</div>'+
   '<footer class="gw-identify-card gw-identify-foot"><div class="gw-identify-coord" id="gw-identify-coord">位置：—</div><div class="gw-identify-status" id="gw-identify-status">点击地图查看要素信息</div></footer>'+
  '</div>';
 ["pointerdown","mousedown","click","dblclick","wheel","contextmenu"].forEach(evt=>win.addEventListener?.(evt,e=>{
  if(evt==="pointerdown"&&!e.target?.closest?.("#gw-identify-context-menu"))closeIdentifyContextMenu();
  e.stopPropagation?.();
 }));
 win.querySelector("#gw-identify-close")?.addEventListener("click",e=>{e.stopPropagation();dismissIdentifyPopup();});
 const scopeSelect=win.querySelector("#gw-identify-scope");
 scopeSelect?.addEventListener("change",async()=>{
  const rawVal=String(scopeSelect.value||"top_down_stop_at_first");
  if(rawVal.startsWith("layer:")){identifyScope="layer";identifyLayerId=rawVal.slice(6);}
  else{identifyScope=rawVal;identifyLayerId="";}
  if(identifyLastPoint&&window.GWMapLibre?.identifyAt){
   const m=s()?.map,pt=m?.latLngToContainerPoint?.(identifyLastPoint.latlng)||identifyLastPoint.point;
   await window.GWMapLibre.identifyAt(pt,identifyLastPoint.latlng,{scope:identifyScope,layerId:identifyLayerId,fromScopeChange:true});
   return;
  }
  const hasLayers=identifyScope==="layer"?identifiableVectorLayers().some(l=>String(l.id)===String(identifyLayerId)):identifiableVectorLayers().length>0;
  const statusEl=win.querySelector("#gw-identify-status");
  if(statusEl)statusEl.textContent=hasLayers?"识别范围已切换，请点击地图识别。":(identifyScope==="layer"?"指定图层当前不可识别，请重新选择识别范围。":"当前没有可识别图层。");
 });
 const dragHead=win.querySelector("#gw-identify-drag-head");
 dragHead?.addEventListener("pointerdown",e=>{
  if(e.button!==0||e.target?.closest?.("button"))return;
  e.preventDefault();
  const stageEl=document.getElementById("map-stage")||document.body,stageRect=stageEl?.getBoundingClientRect?.();
  if(!stageRect)return;
  const startX=e.clientX,startY=e.clientY,origLeft=parseFloat(win.style.left)||win.offsetLeft||12,origTop=parseFloat(win.style.top)||win.offsetTop||12;
  const onMove=ev=>{
   const w=win.offsetWidth||400,h=win.offsetHeight||520;
   const nx=Math.max(8,Math.min(origLeft+(ev.clientX-startX),Math.max(8,stageRect.width-w-8)));
   const ny=Math.max(8,Math.min(origTop+(ev.clientY-startY),Math.max(8,stageRect.height-h-8)));
   win.style.left=Math.round(nx)+"px";win.style.top=Math.round(ny)+"px";
   if(Math.abs(ev.clientX-startX)>2||Math.abs(ev.clientY-startY)>2)identifyPinned=true;
  };
  const onUp=()=>{window.removeEventListener("pointermove",onMove,true);window.removeEventListener("pointerup",onUp,true);};
  window.addEventListener("pointermove",onMove,true);window.addEventListener("pointerup",onUp,true);
 });
 const splitter=win.querySelector("#gw-identify-splitter"),splitBox=win.querySelector("#gw-identify-split");
 splitter?.addEventListener("pointerdown",e=>{
  if(e.button!==0||!splitBox)return;
  e.preventDefault();
  const boxRect=splitBox.getBoundingClientRect?.();if(!boxRect||boxRect.height<100)return;
  const onMove=ev=>{
   const ratio=Math.max(0.22,Math.min(0.72,(ev.clientY-boxRect.top)/boxRect.height));
   identifySplitRatio=ratio;
   splitBox.style.setProperty("--gw-identify-top-ratio",(ratio*100).toFixed(1)+"%");
  };
  const onUp=()=>{window.removeEventListener("pointermove",onMove,true);window.removeEventListener("pointerup",onUp,true);};
  window.addEventListener("pointermove",onMove,true);window.addEventListener("pointerup",onUp,true);
 });
 stage.append(win);
 identifyWindow=win;
 return win;
}
function showIdentifySnapshot({latlng,point=null,scope=identifyScope,layerId=identifyLayerId,hits=[],fromScopeChange=false}={}){
 const win=ensureIdentifyWindow();
 if(!win)return false;
 identifyScope=scope||"top_down_stop_at_first";
 identifyLayerId=String(layerId||"");
 if(latlng)identifyLastPoint={latlng,point};
 const features=(hits||[]).map((h,index)=>({
  layer:h.layer,
  layerId:String(h.layer?.id||""),
  layerName:String(h.layer?.name||"未命名图层"),
  feature:h.feature,
  featureId:h.feature?.id??null,
  displayName:identifyDisplayName(h.layer,h.feature,index),
  fields:identifyBuildFields(h.layer,h.feature,h.sourceKind)
 }));
 const layers=identifiableVectorLayers();
 const scopeAvailable=identifyScope==="layer"?layers.some(l=>String(l.id)===String(identifyLayerId)):layers.length>0;
 const message=!scopeAvailable?(identifyScope==="layer"?"指定图层当前不可识别，请重新选择识别范围。":"当前没有可识别图层。"):(features.length?"识别到 "+features.length+" 个要素。":"当前位置未识别到要素。");
 identifySnapshot={latlng:latlng||identifyLastPoint?.latlng||null,crs:"EPSG:4326",scope:identifyScope,layerId:identifyLayerId,features,message};
 refreshIdentifyScopeOptions(win);
 renderIdentifyTree();
 const coordEl=win.querySelector("#gw-identify-coord"),statusEl=win.querySelector("#gw-identify-status");
 if(coordEl){
  const pt=identifySnapshot.latlng;
  coordEl.textContent=pt&&Number.isFinite(Number(pt.lng))&&Number.isFinite(Number(pt.lat))?"位置："+Number(pt.lng).toFixed(3)+"，"+Number(pt.lat).toFixed(3)+" EPSG:4326":"位置：—";
 }
 if(statusEl)statusEl.textContent=message;
 if(features.length)focusIdentifyFeature(0);
 else focusIdentifyFeature(-1);
 const wasHidden=win.hidden;
 win.hidden=false;
 positionIdentifyWindow(win,point,identifySnapshot.latlng,wasHidden||(!fromScopeChange&&!identifyPinned));
 return true;
}
function identifyFeature(layer,feature,latlng){
 if(!s()?.layers.includes(layer))return false;
 const targetLatLng=latlng||window.L?.geoJSON?.(feature)?.getBounds?.()?.getCenter?.()||null;
 return showIdentifySnapshot({latlng:targetLatLng,hits:feature?[{layer,feature}]:[]});
}
function byAttribute(preferredLayer=null){
 if(activeDialog?.dataset?.gwDialogKey==="selectattr"){activeDialog.querySelector?.("select,input")?.focus?.();return true;}
 if(!s()?.map||!window.GWDocuments?.activeId)return g()?.toast?.("请先新建并激活一个地图文档。",true);
 const state=s(),layers=state?.layers.filter(l=>l.kind!=="raster"&&l.kind!=="table")||[];
 if(!layers.length)return g().toast("请先加载矢量图层",true);
  // Native MVT layers use the separate read-only OGRSQL/FID search endpoint.
  const isNonEmptyLayer=l=>{
   const c=Number.isFinite(l?.sourceCount)?l.sourceCount:(Number.isFinite(l?.featureCount)?l.featureCount:(l?.features?.length||0));
   return c>0;
  };
 const initial=layers.includes(preferredLayer)?preferredLayer:(layers.includes(state.layer)&&isNonEmptyLayer(state.layer)?state.layer:(layers.find(isNonEmptyLayer)||(layers.includes(state.layer)?state.layer:layers[0])));
 const form=overlay("按属性选择",'<p class="gw-hint">按参考工作站的选择语义，可指定图层、字段、比较方式以及与现有选中集的合并模式。</p>'+
 '<div class="gw-grid2"><label class="gw-field">选择图层<select id="gw-query-layer">'+layers.map(l=>'<option value="'+esc(l.id)+'"'+(l===initial?' selected':'')+'>'+esc(l.name)+'</option>').join("")+'</select></label>'+
 '<label class="gw-field">字段<select id="gw-query-field"></select></label>'+
 '<label class="gw-field">匹配方式<select id="gw-query-op"><option value="contains">包含</option><option value="not_contains">不包含</option><option value="=">等于</option><option value="!=">不等于</option><option value=">">大于</option><option value=">=">大于等于</option><option value="<">小于</option><option value="<=">小于等于</option><option value="starts">以…开头</option><option value="ends">以…结尾</option><option value="empty">为空</option><option value="notempty">非空</option></select></label>'+
 '<label class="gw-field">选择方式<select id="gw-query-mode"><option value="create">重新选择</option><option value="add">追加到选中集</option><option value="remove">从选中集中移除</option><option value="filter">仅保留选中集内符合条件的</option></select></label></div>'+
 '<label class="gw-field" style="margin-top:12px">字段值<input id="gw-query" placeholder="输入值，例如 ZD-001"></label><p class="gw-hint" id="gw-query-status" style="margin-top:8px"></p>',
 [{text:"取消",run:closeDialog},{text:"执行选择",primary:true,run:async()=>{
  const layer=layers.find(l=>l.id===$("gw-query-layer").value);
  const field=$("gw-query-field").value,op=$("gw-query-op").value,query=$("gw-query").value.trim();
  if(!layer||!field||(!query&&!["empty","notempty","is_null","is_not_null"].includes(op))){g().toast("请先选择字段并输入匹配值",true);return;}
  if([">",">=","<","<="].includes(op)&&!Number.isFinite(Number(query))){g().toast("当前运算符要求输入有效数值。",true);return;}
  const combine=$("gw-query-mode").value,selectedDocument=window.GWDocuments?.activeId;
  if(window.GeoWorkspaceTasks?.start){
   if(layer.nativeMvt&&(!layer.sourcePath||!layer.sourceLayer)){g().toast("图层源信息不完整",true);return;}
   const payload=(layer.nativeMvt||(layer.stream&&layer.sourcePath&&layer.sourceLayer))?
    {documentId:selectedDocument,layerId:layer.id,layerName:layer.name,path:layer.sourcePath,layer:layer.sourceLayer,field,op,value:query,combine}:
    {documentId:selectedDocument,layerId:layer.id,layerName:layer.name,features:layer.features,field,op,value:query,combine};
   const task=await window.GeoWorkspaceTasks.start("select_attribute",payload);
   if(task){closeDialog();g().toast("已将「按属性选择」提交到工作任务中心，正在后台异步处理");}
   return;
  }
  if(layer.nativeMvt){
   if(!layer.sourcePath||!layer.sourceLayer){g().toast("图层源信息不完整",true);return;}
   try{
    const selectedDocument=window.GWDocuments?.activeId;
    const r=await blocking("正在查询原始图层属性","spin",async w=>{
     w.step("服务端按原始FID全库检索匹配要素");
     return api("/api/attributes/search",{method:"POST",
      data:{path:layer.sourcePath,layer:layer.sourceLayer,
       field,op,value:query,limit:0}});
    });
    if(window.GWDocuments?.activeId!==selectedDocument||!s()?.layers.includes(layer)){
     g().toast("地图文档已切换，已取消本次属性选择",true);return;
    }
    const fids=Array.isArray(r.fids)&&r.fids.length?r.fids:(r.rows||[]).map(item=>item.id),rowMap=new Map((r.rows||[]).map(item=>[item.id,item.properties||{}]));
    const matches=fids.map(fid=>({layer,feature:{type:"Feature",id:fid,properties:rowMap.get(fid)||{"原始FID":fid},geometry:null}}));
    if(false)r.rows.map(item=>({layer,feature:{
     type:"Feature",id:item.id,properties:item.properties,geometry:null}}));
    setSelected(matches,{combine:$("gw-query-mode").value});
    closeDialog();
    g().toast((r.matched?"查询命中 "+r.matched+" 条":"没有匹配到任何要素，请调整条件后重试")+
      "，当前选中 "+selected.length+" 条");
   }catch(error){
    // blocking already showed the failure; keep the query dialog open.
   }
   return;
  }
  const test=(value)=>{
   const v=String(value??""),a=v.toLowerCase(),b=query.toLowerCase();
   if(op==="empty")return value===null||value===undefined||v.trim()==="";
   if(op==="notempty")return value!==null&&value!==undefined&&v.trim()!=="";
   if(op==="is_null")return value===null||value===undefined||v.trim()==="";
   if(op==="is_not_null")return value!==null&&value!==undefined&&v.trim()!=="";
   if(op==="contains")return a.includes(b);
   if(op==="not_contains"||op==="notcontains")return value!==null&&value!==undefined&&!a.includes(b);
   if(op==="starts_with")return a.startsWith(b);
   if(op==="ends_with")return a.endsWith(b);
   if(op==="starts")return a.startsWith(b);
   if(op==="ends")return a.endsWith(b);
   if(op==="=")return a===b||(v.trim()!==""&&query!==""&&Number.isFinite(Number(v))&&Number.isFinite(Number(query))&&Number(v)===Number(query));
   if(op==="!=")return (v.trim()!==""&&query!==""&&Number.isFinite(Number(v))&&Number.isFinite(Number(query)))?Number(v)!==Number(query):a!==b;
   const x=Number(v),y=Number(query);
   if(!Number.isFinite(x)||!Number.isFinite(y))return false;
   return op===">"?x>y:op===">="?x>=y:op==="<"?x<y:x<=y;
  };
  const matched=layer.features.filter(f=>test(f.properties?.[field])).map(feature=>({layer,feature}));
  setSelected(matched,{combine:$("gw-query-mode").value});
  closeDialog();g().toast(matched.length?"匹配 "+matched.length+" 条，当前选中 "+selected.length+" 条":"没有匹配到任何要素，请调整条件后重试（当前选中 "+selected.length+" 条）",!matched.length);
 }}]);
 let fieldQueryTicket=0;
 const fillFields=async()=>{
  const layer=layers.find(l=>l.id===$("gw-query-layer").value)||initial;
  const ticket=++fieldQueryTicket;
  const selEl=$("gw-query-field");
  let fields=[...new Set(layer.features.flatMap(f=>Object.keys(f.properties||{})))];
  if(!fields.length&&Array.isArray(layer.fields)&&layer.fields.length){
   fields=layer.fields.map(x=>typeof x==="string"?x:x?.name).filter(Boolean);
  }
  if(layer.nativeMvt&&!fields.length){
   selEl.replaceChildren();
   const loadingOpt=document.createElement("option");
   loadingOpt.value="";loadingOpt.disabled=true;loadingOpt.selected=true;loadingOpt.textContent="正在读取字段…";
   selEl.append(loadingOpt);
   try{
    const meta=await api("/api/catalog/describe",{method:"POST",
      data:{path:layer.sourcePath,layer:layer.sourceLayer}});
    if(ticket!==fieldQueryTicket||$("gw-query-layer")?.value!==layer.id)return;
    const metaLayer=(meta.layers||[]).find(x=>x.name===layer.sourceLayer)||meta.layers?.[0];
    const rawFields=metaLayer?.fields||[];
    fields=rawFields.map(x=>x.name).filter(Boolean);
    if(fields.length&&(!Array.isArray(layer.fields)||!layer.fields.length))layer.fields=rawFields;
   }catch(error){
    if(ticket!==fieldQueryTicket)return;
    g().toast("读取图层字段失败："+error.message,true);
   }
  }
  selEl.replaceChildren();
  if(!fields.length){
   const emptyOpt=document.createElement("option");
   emptyOpt.value="";emptyOpt.disabled=true;emptyOpt.selected=true;emptyOpt.textContent="（该图层无可用属性字段）";
   selEl.append(emptyOpt);
   return;
  }
  fields.forEach(field=>{const opt=document.createElement("option");opt.value=field;opt.textContent=field;selEl.append(opt);});
 };
 const refreshQueryStatus=()=>{
  const opEl=$("gw-query-op"),opVal=opEl?.value||"contains",noVal=["empty","notempty","is_null","is_not_null"].includes(opVal);
  if($("gw-query"))$("gw-query").disabled=noVal;
  const layerObj=layers.find(l=>l.id===$("gw-query-layer")?.value)||initial;
  const fieldVal=$("gw-query-field")?.value||"（未选择字段）",opText=opEl?.selectedOptions?.[0]?.textContent||opVal,modeText=$("gw-query-mode")?.selectedOptions?.[0]?.textContent||"重新选择",valText=$("gw-query")?.value?.trim()||"";
  if($("gw-query-status"))$("gw-query-status").textContent="将在「"+(layerObj?.name||"")+"」图层中按 "+fieldVal+" "+opText+(noVal?"":(" "+(valText||"（待输入匹配值）")))+" 执行"+modeText+"。";
 };
 $("gw-query-layer").onchange=async()=>{await fillFields();refreshQueryStatus();};
 if($("gw-query-field"))$("gw-query-field").onchange=refreshQueryStatus;
 if($("gw-query-mode"))$("gw-query-mode").onchange=refreshQueryStatus;
 if($("gw-query"))$("gw-query").oninput=refreshQueryStatus;
 $("gw-query-op").onchange=refreshQueryStatus;
 form.dataset.gwDialogKey="selectattr";window.GWInteraction?.dialogOpened?.("selectattr");
 Promise.resolve(fillFields()).then(refreshQueryStatus);
}
async function byLocation(preferredLayer=null){
 const ownerDocument=window.GWDocuments?.activeId;
 if(activeDialog?.dataset?.gwDialogKey==="selectloc"){activeDialog.querySelector?.("select")?.focus?.();return true;}
 if(!s()?.map||!ownerDocument)return g()?.toast?.("请先新建并激活一个地图文档。",true);
 const layers=s()?.layers.filter(l=>l.kind!=="raster"&&l.kind!=="table"&&
  (l.features?.length||(l.sourcePath&&l.sourceLayer)))||[];
 if(!layers.length)return g().toast("请先导入矢量图层",true);
 if(preferredLayer&&!layers.includes(preferredLayer))return g().toast("当前属性表没有可参与空间关系查询的矢量图层",true);
 const options=layers.map(l=>'<option value="'+esc(l.id)+'">'+esc(l.name)+' ('+(Number.isFinite(l.sourceCount)?l.sourceCount:(l.features?.length||0))+')</option>').join("");
 overlay("按位置选择",'<p class="gw-hint">根据原始矢量几何计算空间关系。来源图层使用已保存的数据，本地图形使用当前文档的数据。</p>'+
 '<div class="gw-grid2">'+
 '<label class="gw-field">目标图层<select id="gw-spatial-target"'+(preferredLayer?' disabled':'')+'>'+options+'</select></label>'+
 '<label class="gw-field">参考图层<select id="gw-spatial-ref">'+options+'</select></label>'+
 '<label class="gw-field">空间关系<select id="gw-spatial-relation"><option value="intersects">相交</option><option value="contains">包含</option><option value="within">被包含</option><option value="touches">接触</option><option value="overlaps">重叠</option><option value="disjoint">相离</option></select></label>'+
 '<label class="gw-field">选择方式<select id="gw-spatial-mode"><option value="create">重新选择</option><option value="add">追加到选中集</option><option value="remove">从选中集中移除</option><option value="filter">只保留已有选择中符合条件的</option></select></label></div>'+
 '<label class="gw-check-row" style="margin-top:8px"><input id="gw-spatial-ref-selected" type="checkbox"><span id="gw-spatial-ref-selected-label">仅使用参考图层中已选中的要素</span></label><p class="gw-hint" id="gw-spatial-status"></p><p class="gw-hint">支持本地图层与原生 SHP/GDB/GPKG 图层全库空间拓扑选择（自动启用空间索引与几何引擎）。</p>',
 [{text:"取消",run:closeDialog},{text:"运行空间选择",primary:true,run:async()=>{
  if(window.GWDocuments?.activeId!==ownerDocument){closeDialog();g().toast("地图文档已切换，请重新打开按位置选择",true);return;}
  const target=layers.find(l=>l.id===$("gw-spatial-target").value),
        ref=layers.find(l=>l.id===$("gw-spatial-ref").value),
        relation=$("gw-spatial-relation").value,combine=$("gw-spatial-mode").value;
  if(!target||!ref||!s()?.layers.includes(target)||!s()?.layers.includes(ref)){
   g().toast("目标或参考图层已移除，请重新打开按位置选择",true);return;
  }
  const refSelected=Boolean($("gw-spatial-ref-selected")?.checked);
  const locPayload={
   documentId:ownerDocument,targetLayerId:target.id,targetLayerName:target.name,refLayerName:ref.name,combine,relation,
   selectionScope:preferredLayer?"layer":"document",
   target:(!target.nativeMvt&&target.features?.length)?target.features:[],
   reference:(!ref.nativeMvt&&ref.features?.length)?(refSelected?selected.filter(x=>x.layer===ref).map(x=>x.feature):ref.features):[],
   ...(target.nativeMvt||(target.stream&&target.sourcePath&&target.sourceLayer)?{targetSource:{path:target.sourcePath,layer:target.sourceLayer}}:{}),
   ...(ref.nativeMvt||(ref.stream&&ref.sourcePath&&ref.sourceLayer)?{referenceSource:{path:ref.sourcePath,layer:ref.sourceLayer,...(refSelected?{fids:selected.filter(x=>x.layer===ref).map(x=>Number(x.feature.id)).filter(Number.isFinite)}:{})}}:{})
  };
  if(window.GeoWorkspaceTasks?.start){
   const task=await window.GeoWorkspaceTasks.start("select_location",locPayload);
   if(task){closeDialog();g().toast("已将「按位置选择」提交到工作任务中心，正在后台异步处理");}
   return;
  }
  try{
   const result=await blocking("正在执行空间关系选择","spin",async w=>{
     w.step("使用几何引擎计算空间关系");
     return await api("/api/select/spatial",{method:"POST",data:{
       target:(!target.nativeMvt&&target.features?.length)?target.features:[],reference:(!ref.nativeMvt&&ref.features?.length)?($("gw-spatial-ref-selected")?.checked?selected.filter(x=>x.layer===ref).map(x=>x.feature):ref.features):[],...(target.nativeMvt||(target.stream&&target.sourcePath&&target.sourceLayer)?{targetSource:{path:target.sourcePath,layer:target.sourceLayer}}:{}),...(ref.nativeMvt||(ref.stream&&ref.sourcePath&&ref.sourceLayer)?{referenceSource:{path:ref.sourcePath,layer:ref.sourceLayer,...($("gw-spatial-ref-selected")?.checked?{fids:selected.filter(x=>x.layer===ref).map(x=>Number(x.feature.id)).filter(Number.isFinite)}:{})}}:{}),relation}});
   });
   if(window.GWDocuments?.activeId!==ownerDocument||!s()?.layers.includes(target)||!s()?.layers.includes(ref)){
    closeDialog();g().toast("地图文档已切换，已丢弃过期空间选择结果",true);return;
   }
   const fids=Array.isArray(result.fids)?result.fids:(result.rows||[]).map(x=>x.id);
   const items=(!target.nativeMvt&&target.features?.length)?result.indices.map(i=>({layer:target,feature:target.features[i]})).filter(x=>x.feature):fids.map(fid=>({layer:target,feature:{type:"Feature",id:Number(fid),properties:{"原始FID":Number(fid)},geometry:null}}));
   setSelected(items,{combine,...(preferredLayer?{targetLayer:target,preserveContext:true,skipRefresh:true}:{})});closeDialog();
   g().toast(items.length?"空间选择："+items.length+" 条匹配，当前选中 "+selected.length+" 条":"没有匹配到任何要素，请调整空间条件后重试（当前选中 "+selected.length+" 条）",!items.length);
  }catch(ex){g().toast(ex.message,true);}
 }}]);
 const nonEmptyLoc=l=>(Number.isFinite(l?.sourceCount)?l.sourceCount:(Number.isFinite(l?.featureCount)?l.featureCount:(l?.features?.length||0)))>0;
 const initialTarget=preferredLayer||(layers.includes(s()?.layer)&&nonEmptyLoc(s().layer)?s().layer:(layers.find(nonEmptyLoc)||(layers.includes(s()?.layer)?s().layer:layers[0])));
 if($("gw-spatial-target")&&initialTarget)$("gw-spatial-target").value=initialTarget.id;
 if(layers.length>1){$("gw-spatial-ref").value=(layers.find(l=>l!==initialTarget&&nonEmptyLoc(l))||layers.find(l=>l!==initialTarget)||layers[0]).id;}
 const refreshSpatialStatus=()=>{
  const t=layers.find(l=>l.id===$("gw-spatial-target")?.value)||initialTarget;
  const r=layers.find(l=>l.id===$("gw-spatial-ref")?.value)||layers[0];
  const relText=$("gw-spatial-relation")?.selectedOptions?.[0]?.textContent||"相交";
  const modeText=$("gw-spatial-mode")?.selectedOptions?.[0]?.textContent||"重新选择";
  const refSelectedCount=selected.filter(x=>x.layer===r).length,refCheck=$("gw-spatial-ref-selected"),refLabel=$("gw-spatial-ref-selected-label");
  if(refCheck){refCheck.disabled=!refSelectedCount;if(!refSelectedCount)refCheck.checked=false;}
  if(refLabel)refLabel.textContent="仅使用参考图层中已选中的要素（当前已选 "+refSelectedCount+" 个）";
  if($("gw-spatial-status"))$("gw-spatial-status").textContent="将在「"+(t?.name||"")+"」图层中选择与「"+(r?.name||"")+"」图层"+(refCheck?.checked?"已选要素":"")+relText+"的要素，并执行"+modeText+"。";
 };
 if($("gw-spatial-ref-selected"))$("gw-spatial-ref-selected").onchange=refreshSpatialStatus;
 ["gw-spatial-target","gw-spatial-ref","gw-spatial-relation","gw-spatial-mode"].forEach(id=>{if($(id))$(id).onchange=refreshSpatialStatus;});
 if(activeDialog)activeDialog.dataset.gwDialogKey="selectloc";
 window.GWInteraction?.dialogOpened?.("selectloc");
 refreshSpatialStatus();
}
function applySelectionTaskResult(result,task,{manual=false}={}){
 if(!result||typeof result!=="object")return false;
 const docId=result.documentId;
 if(docId&&window.GWDocuments?.activeId&&docId!==window.GWDocuments.activeId){
  if(manual)g()?.toast?.("该选择任务属于其他地图文档，请切换回原文档后再应用",true);
  else g()?.toast?.((task?.name||"异步选择")+"已完成，但当前已切换地图文档，可在任务中心点击「应用到地图」",true);
  return false;
 }
 const targetId=result.layerId||result.targetLayerId;
 const layer=s()?.layers?.find(l=>l.id===targetId);
 if(!layer){
  g()?.toast?.((task?.name||"异步选择")+"已完成，但目标图层已不在当前地图中",true);
  return false;
 }
 let items=[];
 if(Array.isArray(result.indices)&&layer.features?.length){
  items=result.indices.map(i=>({layer,feature:layer.features[i]})).filter(x=>x.feature);
 }else if(Array.isArray(result.fids)){
  const rowMap=new Map((result.rows||[]).map(item=>[Number(item.id),item.properties||{}]));
  items=result.fids.map(fid=>({layer,feature:{type:"Feature",id:Number(fid),properties:rowMap.get(Number(fid))||{"原始FID":Number(fid)},geometry:null}}));
 }
 const tableScoped=result.selectionScope==="layer";
 setSelected(items,{combine:result.combine||"create",
  ...(tableScoped?{targetLayer:layer,preserveContext:true,skipRefresh:true}:{})});
 g()?.toast?.((task?.name||"异步选择")+"完成：命中 "+items.length+" 条，当前选中 "+selected.length+" 条",!items.length);
 return true;
}
function clearSelect(){
 if(!s()?.map||!window.GWDocuments?.activeId)return g()?.toast?.("请先新建并激活一个地图文档。",true);
 const count=selected.length,vectors=s()?.layers?.filter(l=>l.kind!=="raster"&&l.kind!=="table")||[];
 setSelected([],{combine:"create"});
 if(!vectors.length){g()?.toast?.("请先加载矢量图层",true);return false;}
 if(!count){g()?.toast?.("当前没有可清除的选中要素。");return false;}
 g()?.toast?.("已清除 "+count+" 个选中要素");return true;
}
const MAX_FLASH_FEATURES=25;
let featureFlashLayer=null,featureFlashTimer=0,featureFeedbackVersion=0;
function reportFeatureFlashFailure(error){
 window.GWDiagnostics?.emit?.("web.gis","WARNING","FEATURE_FLASH_FAILED",String(error?.message||error));
}
function clearFlash(){
 clearInterval(featureFlashTimer);
 featureFlashTimer=0;
 const layer=featureFlashLayer;
 featureFlashLayer=null;
 try{layer?.remove();}catch(error){reportFeatureFlashFailure(error);}
}
function beginFeatureFeedback(){
 clearFlash();
 return ++featureFeedbackVersion;
}
function unwrapFlashFeatures(inputs){
 const out=[];
 const pushGeom=(g)=>{
  if(!g||typeof g!=="object")return;
  if(g.type==="GeometryCollection"){for(const child of g.geometries||[])pushGeom(child);return;}
  if(g.type&&Array.isArray(g.coordinates)&&g.coordinates.length)out.push({type:"Feature",properties:{},geometry:g});
 };
 for(const item of inputs||[]){
  if(!item)continue;
  pushGeom(item.type==="Feature"?item.geometry:item);
 }
 return out;
}
function flashStyleOptions(bright){
 return {
  color:"#a84200",weight:5,lineOpacity:bright?.98:.2,
  fillColor:"#ffb525",fillOpacity:bright?.42:.06,
  circleOpacity:bright?.95:.18,radius:11
 };
}
function flashGeometries(geometries,targetMap){
 if(s()?.map!==targetMap)return false;
 clearFlash();
 const feats=unwrapFlashFeatures(geometries);
 if(!feats.length)return false;
 try{
  featureFlashLayer=window.L.geoJSON({type:"FeatureCollection",features:feats},flashStyleOptions(true));
  featureFlashLayer.addTo(targetMap);
 }catch(error){
  clearFlash();throw error;
 }
 const reducedMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
 let step=0;
 featureFlashTimer=setInterval(()=>{
  if(++step>=6||reducedMotion||s()?.map!==targetMap){clearFlash();return;}
  try{featureFlashLayer?.setStyle(flashStyleOptions(step%2===0));}
  catch(error){reportFeatureFlashFailure(error);clearFlash();}
 },reducedMotion?1320:220);
 return true;
}
function nativeFeatureRef(layer,feature){
 const raw=feature?.id,token=layer.nativeRegistration?.id;
 const fid=typeof raw==="number"||typeof raw==="string"&&/^\d+$/.test(raw)?Number(raw):NaN;
 return token&&Number.isSafeInteger(fid)&&fid>=0?{token,fid}:null;
}
async function showFeatureFlash(ownerMap,geometries,refs,isCurrent,total){
 for(let start=0;start<refs.length&&isCurrent();start+=3){
  const batch=refs.slice(start,start+3);
  const results=await Promise.allSettled(batch.map(async ({token,fid})=>{
   const row=await api("/api/gis-v2/features/"+encodeURIComponent(token)+"/"+fid);
   if(row.id!==fid)throw Error("闪烁几何返回了不同的原始 FID");
   return row.geometry;
  }));
  for(const result of results){
   if(result.status==="rejected")reportFeatureFlashFailure(result.reason);
   else if(result.value)geometries.push(result.value);
  }
 }
 if(!isCurrent())return false;
 if(!flashGeometries(geometries,ownerMap)){
  g()?.toast?.("所选要素没有可闪烁的原始几何",true);
  return false;
 }
 if(total>geometries.length)g()?.toast?.("已闪烁 "+geometries.length+" 个要素（选择 "+total+" 个）");
 return true;
}
async function flashFeatures(records=null,{useEditGeometry=true}={}){
 const ownerMap=s()?.map,ownerDocument=window.GWDocuments?.activeId;
 if(!ownerMap)return g()?.toast?.("当前没有可闪烁的地图",true);
 const items=records??selected;
 if(!items.length)return g()?.toast?.("尚未选择要闪烁的要素",true);
 const version=beginFeatureFeedback();
 const layers=new Set(),drafts=new Map(),refs=[],geometries=[];
 for(const {layer,feature} of items.slice(0,MAX_FLASH_FEATURES)){
  if(!layer||!feature)continue;
  layers.add(layer);
  const draft=useEditGeometry&&window.GWEditor?.sessionFor(layer);
  if(draft){
   if(!drafts.has(layer))drafts.set(layer,{id:draft.id,revision:draft.revision,fids:[]});
   drafts.get(layer).fids.push(String(feature.id));
  }else if(layer.nativeMvt){
   const ref=nativeFeatureRef(layer,feature);
   if(ref)refs.push({...ref,layer});
  }else if(feature.geometry){
   geometries.push(feature.geometry);
  }
 }
 const isCurrent=()=>version===featureFeedbackVersion&&s()?.map===ownerMap&&
  window.GWDocuments?.activeId===ownerDocument&&[...layers].every(layer=>s().layers.includes(layer))&&
  [...drafts].every(([layer,draft])=>window.GWEditor.sessionFor(layer)?.id===draft.id&&window.GWEditor.revisionFor(layer)===draft.revision)&&
  refs.every(({layer,token})=>layer.nativeRegistration?.id===token);
 for(const [layer,draft] of drafts){
  if(!isCurrent())return false;
  const rows=await window.GWEditor.readSelectionGeometry(layer,draft.fids,draft.revision);
  const fids=new Set(draft.fids);
  for(const row of rows)if(fids.delete(String(row.fid))&&row.displayGeometry)geometries.push(row.displayGeometry);
 }
 return showFeatureFlash(ownerMap,geometries,refs,isCurrent,items.length);
}
async function zoomSelected(layerId=null,records=null,{
 panOnly=false,useEditGeometry=panOnly,tableStillActive=null,maxZoom=17
}={}){
 const ownerState=s(),ownerMap=ownerState?.map;
 if(!ownerMap)return g()?.toast?.("当前没有可定位的地图",true);
 const selectionOwner=selected,items=records??selected;
 const snapshot=layerId?items.filter(item=>item.layer?.id===layerId):items,ownerDocument=window.GWDocuments?.activeId,ownerLayers=ownerState.layers;
 if(!snapshot.length)return g().toast("尚未选择要素",true);
 const version=beginFeatureFeedback(),flashGeoms=[],flashRefs=[];
 const bounds=L.latLngBounds(),native=new Map(),drafts=new Map(),layers=new Set();let located=0,skipped=0;
 const isCurrent=()=>version===featureFeedbackVersion&&(records!==null||selected===selectionOwner)&&window.GWDocuments?.activeId===ownerDocument&&
  s()?.map===ownerMap&&s()?.layers===ownerLayers&&(!tableStillActive||tableStillActive())&&
  [...layers].every(layer=>ownerLayers.includes(layer)&&
   (!native.has(layer)||layer.nativeRegistration?.id===native.get(layer).token)&&
   (!drafts.has(layer)||window.GWEditor?.sessionFor(layer)?.id===drafts.get(layer).sessionId&&
    window.GWEditor?.revisionFor(layer)===drafts.get(layer).revision));
 const stale=()=>g().toast("地图或选择集已变化，已丢弃过期定位结果",true);
 const extendGeometry=geometry=>{
  let found=false;
  const visit=geom=>{
   if(geom?.type==="GeometryCollection"){(geom.geometries||[]).forEach(visit);return;}
   const walk=coordinates=>{
    if(!Array.isArray(coordinates))return;
    if(coordinates.length>=2&&typeof coordinates[0]==="number"&&typeof coordinates[1]==="number"){
     const [x,y]=coordinates;
     if(Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x)<=180&&Math.abs(y)<=90){
      bounds.extend([y,x]);found=true;
     }
     return;
    }
    coordinates.forEach(walk);
   };
   walk(geom?.coordinates);
  };
  visit(geometry);return found;
 };
 for(const item of snapshot){
  layers.add(item.layer);
  const draft=useEditGeometry&&window.GWEditor?.sessionFor(item.layer);
  if(draft){
   if(!drafts.has(item.layer))drafts.set(item.layer,{sessionId:draft.id,revision:draft.revision,fids:[]});
   drafts.get(item.layer).fids.push(String(item.feature.id));
   continue;
  }
  // MVT geometry may be simplified or clipped. Original source FIDs own the extent.
  if(item.layer?.nativeMvt){
   const ref=nativeFeatureRef(item.layer,item.feature);
   if(!ref){skipped++;continue;}
   const {token,fid}=ref;
   if(!native.has(item.layer))native.set(item.layer,{token,fids:new Set()});
   native.get(item.layer).fids.add(fid);
  }else if(extendGeometry(item.feature?.geometry)){
   located++;
   if(panOnly&&flashGeoms.length<MAX_FLASH_FEATURES)flashGeoms.push(item.feature.geometry);
  }else skipped++;
 }
 if(native.size||drafts.size){
  try{
   const ok=await blocking("正在定位所选要素","spin",async waitState=>{
    const total=[...native.values()].reduce((n,x)=>n+x.fids.size,0)+[...drafts.values()].reduce((n,x)=>n+x.fids.length,0);
    let completed=0;
    for(const [layer,source] of drafts){
     for(let start=0;start<source.fids.length;start+=64){
      if(!isCurrent()){stale();return false;}
      const batch=source.fids.slice(start,start+64);
      const rows=await window.GWEditor.readSelectionGeometry(layer,batch,source.revision);
      if(!isCurrent()){stale();return false;}
      const requested=new Set(batch);
      for(const row of rows){
       if(!requested.delete(String(row.fid)))throw Error("编辑几何响应包含意外的 FID");
       if(extendGeometry(row.displayGeometry)){
        located++;
        if(panOnly&&flashGeoms.length<MAX_FLASH_FEATURES)flashGeoms.push(row.displayGeometry);
       }else skipped++;
      }
      skipped+=requested.size;completed+=batch.length;
      waitState.step("读取当前编辑几何 "+completed+" / "+total);
     }
    }
    for(const [layer,source] of native){
     const ids=[...source.fids];
     for(let start=0;start<ids.length;start+=1000){
      if(!isCurrent()){stale();return false;}
      const batch=ids.slice(start,start+1000),requested=new Set(batch),seen=new Set();
      const result=await api("/api/gis-v2/features/envelopes",{method:"POST",data:{token:source.token,fids:batch}});
      if(!isCurrent()){stale();return false;}
      if(result.crs!=="EPSG:4326"||!Array.isArray(result.features))throw Error("所选要素范围响应格式或坐标系无效");
      for(const row of result.features){
       const {id,minX,minY,maxX,maxY}=row;
       if(!requested.has(id)||seen.has(id)||![minX,minY,maxX,maxY].every(Number.isFinite)||
          minX>maxX||minY>maxY||minX< -180||maxX>180||minY< -90||maxY>90)
        throw Error("所选要素返回了无效的原始 FID 范围");
       seen.add(id);bounds.extend([minY,minX]);bounds.extend([maxY,maxX]);located++;
       if(panOnly&&flashGeoms.length+flashRefs.length<MAX_FLASH_FEATURES)flashRefs.push({token:source.token,fid:id});
      }
      skipped+=batch.length-seen.size;completed+=batch.length;
      waitState.step("读取原始 FID 范围 "+completed+" / "+total);
     }
    }
    return true;
   });
   if(!ok)return;
  }catch(_){return;} // The shared blocking handler reports the error and clears the wait cover.
 }
 if(!isCurrent()){stale();return;}
 if(!bounds.isValid())return g().toast("所选要素没有可定位的原始几何",true);
 if(panOnly){
  // The MapLibre adapter uses synchronous jumpTo; its moveend has fired before this frame.
  ownerMap.setView(bounds.getCenter(),ownerMap.getZoom());
  requestAnimationFrame(()=>{
   if(isCurrent())void showFeatureFlash(ownerMap,flashGeoms,flashRefs,isCurrent,located).catch(reportFeatureFlashFailure);
  });
 }else{
  ownerMap.fitBounds(bounds.pad(.2),{maxZoom});
 }
 if(skipped)g().toast("已定位 "+located+" 项；"+skipped+" 项缺少可用几何",true);
 else if(native.size||drafts.size)g().toast((panOnly?"已平移至":drafts.size?"已定位 ":"已按原始 FID 定位 ")+located+" 个要素");
}
function measurementArea(){
 if(!s()?.map)return;
 drawpts=[];setMode("area");
}
function formatMeasure(value,unit){return new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2}).format(value)+" "+unit;}
function measurementMessage(result,kind){
 const type=String(result.geometryType||"").toUpperCase();
 const distance=window.GWMapTools?.formatDistance?value=>window.GWMapTools.formatDistance(value):value=>formatMeasure(value,"m");
 const area=window.GWMapTools?.formatArea?value=>window.GWMapTools.formatArea(value):value=>formatMeasure(value,"m²");
 if(kind==="area"||type.includes("POLYGON"))
  return "面积 "+area(result.areaSquareMeters)+"；周长 "+distance(result.perimeterMeters)+"（WGS84 椭球）";
 if(kind==="distance"||type.includes("LINE"))
  return "距离 "+distance(result.lengthMeters)+"（WGS84 椭球）";
 return "点要素：无长度或面积；坐标 CRS EPSG:4326";
}
function measurementBounds(geometry){
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,count=0;
 const walk=coordinates=>{
  if(!Array.isArray(coordinates))return;
  if(coordinates.length>=2&&typeof coordinates[0]==="number"&&typeof coordinates[1]==="number"){
   minX=Math.min(minX,coordinates[0]);maxX=Math.max(maxX,coordinates[0]);
   minY=Math.min(minY,coordinates[1]);maxY=Math.max(maxY,coordinates[1]);count++;return;
  }
  coordinates.forEach(walk);
 };
 walk(geometry?.coordinates);
 if(!count)return "";
 return "范围 "+minX.toFixed(6)+", "+minY.toFixed(6)+" — "+maxX.toFixed(6)+", "+maxY.toFixed(6);
}
async function runMeasurement(payload,{ownerDocument,tool,epoch=measurementEpoch,guard=()=>true}={}){
 const requestId=newMeasurementId(),serial=++measurementSerial;
 measurementAbort?.abort();const controller=new AbortController();measurementAbort=controller;
 try{
  const result=await api("/api/gis-v2/measure",{method:"POST",signal:controller.signal,data:{
   schemaVersion:1,requestId,epoch,...payload
  }});
  if(controller.signal.aborted||serial!==measurementSerial||epoch!==measurementEpoch||
     window.GWDocuments?.activeId!==ownerDocument||window.GWInteraction?.activeTool!==tool||!guard())return null;
  if(result.requestId!==requestId||result.epoch!==epoch||result.schemaVersion!==1)
   throw Error("量测响应标识不匹配");
  return result;
 }catch(error){
  if(controller.signal.aborted||error.name==="AbortError")return null;
  if(serial===measurementSerial&&epoch===measurementEpoch&&window.GWDocuments?.activeId===ownerDocument&&guard())
   g()?.toast?.("量测失败："+error.message,true);
  return null;
 }finally{if(measurementAbort===controller)measurementAbort=null;}
}
async function measureFeature(layer,feature,source=null){
 if(window.GWInteraction?.activeTool!=="measurefeature")return false;
 if(!layer||!s()?.layers.includes(layer))return false;
 const ownerDocument=window.GWDocuments?.activeId,epoch=measurementEpoch;
 let payload;
 if(source?.token&&Number.isSafeInteger(source.fid)&&source.fid>=0){
  payload={inputSchema:"source-feature/1",token:source.token,fid:source.fid};
 }else{
  if(!feature?.geometry)return g()?.toast?.("此要素没有可量测几何",true);
  payload={inputSchema:"geojson.geometry/2d",crs:"EPSG:4326",geometry:feature.geometry};
 }
 const result=await runMeasurement(payload,{ownerDocument,tool:"measurefeature",epoch,
  guard:()=>s()?.layers.includes(layer)});
 if(!result)return false;
 const label=layer.name||"要素";
 const title="量测要素 - "+label+(result.sourceFid!=null?" / #"+result.sourceFid:"");
 let geom=feature?.geometry||null;if(!geom&&layer.nativeMvt&&source?.token&&Number.isSafeInteger(source.fid)){try{const detail=await api("/api/gis-v2/features/"+source.token+"/"+encodeURIComponent(String(source.fid)));if(detail?.geometry)geom=detail.geometry;}catch(_){}}const bounds=measurementBounds(geom);
 const ptCoord=geom?.type==="Point"&&Array.isArray(geom.coordinates)&&geom.coordinates.length>=2?"坐标：("+Number(geom.coordinates[0]).toFixed(6)+", "+Number(geom.coordinates[1]).toFixed(6)+")":"";const baseMsg=ptCoord||measurementMessage(result,"feature");const text=baseMsg+(bounds?"；"+bounds:"");
 g()?.toast?.(title+" · "+text);
 g()?.log?.("要素量测 · "+label+" · "+String(result.geometryType||"geometry"));
 window.GWMapTools?.showFeatureReading?.({title,text,geometry:geom,result,layerId:layer.id,layerName:label,fid:result.sourceFid??feature?.id??null,bounds,anchorLngLat:source?.lngLat?[Number(source.lngLat.lng),Number(source.lngLat.lat)]:null});
 return true;
}
function markersGo(){
 if(!s()?.map)return;
 setMode("marker");
}
function markerManager(){
 if(window.GWMapTools?.openPanel){window.GWMapTools.openPanel("marker");return null;}
 const list=window.GWDocuments?.markers||[];
 const rows=list.map(marker=>'<div class="gw-marker-row" data-marker-id="'+esc(marker.id)+'"><div class="gw-marker-label"><i style="--marker-color:'+esc(marker.color)+'"></i><b>'+esc(marker.name)+'</b><small>'+Number(marker.coordinates[0]).toFixed(6)+", "+Number(marker.coordinates[1]).toFixed(6)+'</small></div><div class="gw-marker-actions"><button type="button" data-marker-action="locate" aria-label="定位 '+esc(marker.name)+'">定位</button><button type="button" data-marker-action="visibility" aria-label="'+(marker.visible?"隐藏 ":"显示 ")+esc(marker.name)+'">'+(marker.visible?"隐藏":"显示")+'</button><button type="button" data-marker-action="edit" aria-label="编辑 '+esc(marker.name)+'">编辑</button><button type="button" data-marker-action="delete" aria-label="删除 '+esc(marker.name)+'">删除</button></div>'+(marker.note?'<p class="gw-hint">'+esc(marker.note)+'</p>':'')+'</div>').join("");
 const shell=overlay("地图标记",(rows||'<p class="gw-hint">当前地图还没有标记。激活“标记”工具后，在地图上单击可添加。</p>')+
  '<p class="gw-hint">标记是地图文档注记，不会写入源 GIS 图层；工程保存会保存标记。</p>',[{text:"关闭",run:closeDialog}]);
 shell.querySelectorAll("[data-marker-action]").forEach(button=>button.addEventListener("click",()=>{
  const row=button.closest("[data-marker-id]"),id=row?.dataset.markerId,action=button.dataset.markerAction;
  if(!id)return;
  if(action==="locate"){window.GWDocuments?.goMarker?.(id);closeDialog();return;}
  if(action==="visibility"){const marker=(window.GWDocuments?.markers||[]).find(item=>item.id===id);if(marker)window.GWDocuments?.updateMarker?.(id,{visible:!marker.visible});markerManager();return;}
  if(action==="delete"){window.GWDocuments?.deleteMarker?.(id);markerManager();return;}
  if(action==="edit"){editMarker(id);}
 }));
 return shell;
}
function editMarker(id){
 const marker=(window.GWDocuments?.markers||[]).find(item=>item.id===id);if(!marker)return;
 const shell=overlay("编辑地图标记",
  '<label class="gw-field">名称<input id="gw-marker-name" maxlength="65" value="'+esc(marker.name)+'"></label>'+ 
  '<label class="gw-field">备注<textarea id="gw-marker-note" maxlength="500" rows="3">'+esc(marker.note)+'</textarea></label>'+ 
  '<label class="gw-field">颜色<input id="gw-marker-color" type="color" value="'+esc(marker.color)+'"></label>',[
   {text:"取消",run:markerManager},{text:"保存",primary:true,run:()=>{
    const name=shell.querySelector("#gw-marker-name")?.value?.trim();
    if(!name){g().toast("标记名称不能为空",true);return;}
    if(!window.GWDocuments?.updateMarker?.(id,{name,note:shell.querySelector("#gw-marker-note")?.value||"",color:shell.querySelector("#gw-marker-color")?.value||"#197cae"}))
     return g().toast("标记修改未保存",true);
    markerManager();
   }}
  ]);
 window.GWInteraction?.dialogOpened("markerManage");shell.querySelector("#gw-marker-name")?.focus();
}
function symbolLibrary(){
  if(window.GWSymbolWorkbench?.open)return window.GWSymbolWorkbench.open();
  if(window.GWStyle07?.open)return window.GWStyle07.open();
  if(window.GWSymbology?.open)return window.GWSymbology.open();
 if(!s()?.layers.length)return g().toast("先加载图层",true);
 const entries=s().layers;
 const box=overlay("符号库管理",'<p class="gw-hint">对地图图层即时设置符号；复杂外部样式规则暂不支持完整转换。</p><label class="gw-field">目标图层 <select id="gw-symbol-layer">'+entries.map(l=>'<option value="'+esc(l.id)+'">'+esc(l.name)+'</option>').join("")+'</select></label><div class="gw-symbols" id="gw-symbols"></div>',[{text:"关闭",run:closeDialog}]);
 const palette=[["专业蓝","#4f9ed9"],["测绘青","#4ccdb9"],["边界金","#d8ac65"],["警示红","#f18882"],["生态绿","#75be96"],["高亮紫","#ae94e7"]];
 const host=$("gw-symbols");
 palette.forEach(([name,color])=>{const b=document.createElement("button");b.className="gw-symbol";b.innerHTML='<span style="background:'+color+'"></span><b>'+name+'</b><small>'+color+'</small>';b.onclick=()=>{
  const layer=entries.find(x=>x.id===$("gw-symbol-layer").value);
  if(layer){layer.color=color;const geo=s().geo.get(layer.id);if(typeof geo?.eachLayer==="function")geo.eachLayer(x=>x.setStyle?.({color,fillColor:color}));if(layer.nativeMvt)geo?.setStyle?.({color});g().refresh();g().toast("应用符号："+name);}
 };host.append(b);});
}
function normalizedGroupPath(value){
 const parts=Array.isArray(value)?value:String(value||"").split("/");
 if(parts.length>16)throw Error("分组最多16级");
 return parts.map(part=>String(part).trim()).filter(Boolean).map(part=>{
  if(part.length>65||/[\\/\u0000-\u001f]/.test(part))throw Error("分组名称无效");return part;
 });
}
const samePath=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const belowPath=(a,b)=>a.length>=b.length&&b.every((v,i)=>a[i]===v);
function contentNode(){
 const node=window.GWRowSelection?.currentNode;
 if(node)return node;
 const ids=window.GWRowSelection?.selectedLayerIds||[];
 const layer=ids.length?s()?.layers.find(l=>String(l.id)===String(ids.at(-1))):s()?.layer;
 return layer?{kind:"layer",ids:ids.length?ids:[layer.id],path:normalizedGroupPath(layer.groupPath)}:{kind:"root",path:[]};
}
function selectedClipboardLayers(){
 const state=s(),node=contentNode();if(!state||node.kind==="root")return [];
 if(node.kind==="group")return state.layers.filter(l=>belowPath(normalizedGroupPath(l.groupPath),node.path));
 return (node.ids||[]).map(id=>state.layers.find(l=>String(l.id)===String(id))).filter(Boolean);
}
function clipboardGroups(){
 return window.GWDocuments?.groups||[];
}
function clipboardEnabled(command){
 if(!s()?.map||!window.GWDocuments?.activeId||window.GWProject?.session?.operation&&window.GWProject.session.operation!=="idle")return false;
 const node=contentNode(),items=selectedClipboardLayers();
 if(command==="copyfeaturepath")return node.kind==="layer"&&items.some(l=>l.sourceUri||l.sourcePath||l.source?.path);
 if(command==="copyfeature"||command==="cutfeature")return node.kind==="group"||items.length>0;
 if(command==="pastefeature"||command==="pastespecial")return Boolean(clipboard&&["root","group","layer"].includes(node.kind));
 return true;
}
function refreshClipboardCommands(){
 const aliases={"gis.ref-map.g1-a1":"pastefeature","gis.ref-map.g1-a1.item1":"pastefeature","gis.ref-map.g1-a1.item2":"pastespecial",
  "gis.ref-map.g1-a2":"cutfeature","gis.ref-map.g1-a3":"copyfeature","gis.ref-map.g1-a4":"copyfeaturepath"};
 document.querySelectorAll("button[data-command],button[data-gw-ref-menu]").forEach(button=>{
  const id=button.dataset.command||button.dataset.gwRefMenu,cmd=aliases[id]||id;
  if(!["cutfeature","copyfeature","copyfeaturepath","pastefeature","pastespecial"].includes(cmd))return;
  const disabled=!clipboardEnabled(cmd);
  if(button.disabled!==disabled)button.disabled=disabled;
  button.setAttribute("aria-disabled",String(disabled));
 });
}
function copyFeature(cut=false){
 try{
  if(!clipboardEnabled(cut?"cutfeature":"copyfeature"))return g().toast("请先在内容树中选择图层或分组",true);
  const node=contentNode(),items=selectedClipboardLayers(),path=node.kind==="group"?node.path:[];
  clipboard={kind:node.kind==="group"?"group":"layers",title:node.kind==="group"?path.at(-1):items[0]?.name,
   sourceDocumentId:window.GWDocuments.activeId,operation:cut?"cut":"copy",sourceGroupPath:path.slice(),
   groups:node.kind==="group"?clipboardGroups().filter(p=>belowPath(p,path)).map(p=>p.slice()):[],
   items:items.map(layer=>({layerId:String(layer.id),layer,groupPath:normalizedGroupPath(layer.groupPath),
    snapshot:{...layer,features:layer.features,...Object.fromEntries(["categorized","advanced","labeling","decoration"].filter(k=>layer[k]).map(k=>[k,JSON.parse(JSON.stringify(layer[k]))]))}}))};
  g().toast((cut?"已标记剪切：":"已复制：")+clipboard.title+"；源数据保持只读");refreshClipboardCommands();return true;
 }catch(error){g().toast(error.message,true);return false;}
}
function uniqueContentName(name,names){
 const base=String(name||"图层").trim();let next=base,n=2;while(names.has(next))next=base+" ("+(n++)+")";return next;
}
function pasteFeature(options={}){
 const state=s(),doc=window.GWDocuments?.activeId,entry=clipboard;
 if(!entry||!state||!doc)return g().toast("剪贴板中没有可粘贴的图层或分组",true);
 if(!clipboardEnabled("pastefeature"))return g().toast("当前内容树节点不能接收该粘贴内容",true);
 const beforeLayers=state.layers.slice(),beforeGeo=new Map(state.geo),beforeGroups=clipboardGroups(),beforeLayer=state.layer,beforeFeature=state.feature;
 const additions=[],mutations=[];let success=false;
 try{
  const target=normalizedGroupPath(options.groupPath??contentNode().path),name=String(options.name??entry.title??"图层").trim();
  if(!name||name.length>65||/[\\/\u0000-\u001f]/.test(name))throw Error("名称不能为空、超过65字或包含路径分隔符");
  if(target.length&&!beforeGroups.some(p=>samePath(p,target)))throw Error("目标分组不存在，请重新选择");
  const sourceDoc=window.GWDocuments.list.find(d=>d.id===entry.sourceDocumentId);
  if(entry.operation==="cut"&&!sourceDoc)throw Error("剪切来源地图已关闭，请重新复制");
  const sameDocument=entry.operation==="cut"&&doc===entry.sourceDocumentId;
  if(sameDocument&&entry.items.some(item=>!state.layers.includes(item.layer)))throw Error("剪切源图层已移除");
  if(sameDocument&&entry.kind==="group"&&belowPath(target,entry.sourceGroupPath))throw Error("不能把分组移动到自身或其子组");
  let root=null,groups=beforeGroups.map(p=>p.slice());
  if(entry.kind==="group"){
   const existing=new Set(groups.filter(p=>p.length===target.length+1&&belowPath(p,target)&&
    !(sameDocument&&belowPath(p,entry.sourceGroupPath))).map(p=>p.at(-1)));
   const rootName=uniqueContentName(options.keepOriginalGroupName?entry.title:name,existing);
   root=[...target,rootName];
   if(options.keepOriginalGroupName)root=[...root,name];
   if(root.length>16)throw Error("目标分组层级超过16级");
   if(sameDocument)groups=groups.filter(p=>!belowPath(p,entry.sourceGroupPath));
   const old=entry.sourceGroupPath,sub=entry.groups.length?entry.groups:[old];
   if(options.keepOriginalGroupName)groups.push(root.slice(0,-1));
   groups.push(...sub.map(p=>[...root,...p.slice(old.length)]));
  }
  const plan=entry.items.map((item,index)=>{
   const src=sameDocument?item.layer:item.snapshot;
   if(!src||!Array.isArray(src.features))throw Error("剪贴板图层已不可用");
   const path=root?[...root,...item.groupPath.slice(entry.sourceGroupPath.length)]:target;
   if(path.length>16)throw Error("目标分组层级超过16级");
   const desired=entry.kind==="layers"&&entry.items.length===1?name:src.name;
   const names=new Set(state.layers.filter(l=>samePath(normalizedGroupPath(l.groupPath),path)&&(!sameDocument||l!==src)).map(l=>l.name));
   // Source normal paste retains the layer title; special paste resolves conflicts.
   const title=options.special?uniqueContentName(desired,names):desired;
   if(sameDocument)return {layer:src,path,name:title,oldPath:src.groupPath,oldName:src.name};
   const layer={...src,id:"clipboard-"+(globalThis.crypto?.randomUUID?.()||Date.now()+"-"+index+"-"+Math.random()),name:title,groupPath:path,
    features:src.localGraphic?JSON.parse(JSON.stringify(src.features)):src.features};
   for(const k of ["categorized","advanced","labeling","decoration"])if(src[k])layer[k]=JSON.parse(JSON.stringify(src[k]));
   delete layer._gwRendererOverride;delete layer.selection;delete layer.selectedIds;
   return {layer,path,name:title};
  });
  // Stage every renderer before any source removal or tree mutation.
  if(!sameDocument)for(const {layer} of plan){
   additions.push(layer);state.layers.push(layer);
   if(layer.kind==="table")continue;
   if(layer.nativeMvt){
    const view=window.GWMapLibre?.nativeLayer(layer,layer.nativeRegistration);
    if(!view)throw Error("原生图层视图创建失败");
    state.geo.set(layer.id,view);if(layer.visible)view.addTo(state.map);
   }else g().attach(layer);
  }
  for(const change of plan){mutations.push({layer:change.layer,path:change.layer.groupPath,name:change.layer.name});change.layer.groupPath=change.path;change.layer.name=change.name;}
  window.GWDocuments?.setGroups?.(groups);
  if(entry.operation==="cut"&&!sameDocument){
   if(entry.items.length&&!window.GWDocuments.removeLayers(entry.sourceDocumentId,entry.items.map(x=>x.layerId)))throw Error("剪切源移除失败，已撤回目标粘贴");
   if(entry.kind==="group")window.GWDocuments.removeGroup(entry.sourceDocumentId,entry.sourceGroupPath);
  }
  if(entry.operation==="cut")clipboard=null;
  success=true;
  if(plan.length)g().activate(plan[0].layer);
  window.GWRowSelection?.choose?.(root?{kind:"group",path:root}:{kind:"root",path:target});
  g().refresh();window.GWProject?.noteEdit?.();refreshClipboardCommands();
  g().toast("已"+(entry.operation==="cut"?"移动":"粘贴")+(entry.kind==="group"?"分组“"+name+"”":plan.length+" 个图层"));
  return true;
 }catch(error){
  for(const item of mutations){item.layer.groupPath=item.path;item.layer.name=item.name;}
  for(const layer of additions)try{state.geo.get(layer.id)?.remove?.();}catch(_){}
  state.layers=beforeLayers;state.geo=beforeGeo;state.layer=beforeLayer;state.feature=beforeFeature;
  window.GWDocuments?.setGroups?.(beforeGroups);
  g().refresh();g().toast("粘贴失败："+error.message,true);return false;
 }finally{if(!success)refreshClipboardCommands();}
}
function pasteSpecial(){
 if(!clipboardEnabled("pastespecial"))return g().toast("剪贴板为空或当前目标不可用",true);
 const entry=clipboard,owner=window.GWDocuments.activeId,groups=clipboardGroups(),target=contentNode().path;
 const paths=[[],...groups],options=paths.map((p,i)=>'<option value="'+i+'"'+(samePath(p,target)?' selected':'')+'>'+esc(p.length?p.join(" / "):"图层根")+'</option>').join("");
 const shell=overlay("选择性粘贴",
  '<label class="gw-field">'+(entry.kind==="group"?"分组名称":"图层名称")+'<input id="gw-paste-name" maxlength="65" value="'+esc(entry.title)+'"></label>'+
  '<label class="gw-field">目标分组<select id="gw-paste-group">'+options+'</select></label>'+
  (entry.kind==="group"?'<label class="gw-check-row"><input id="gw-paste-keep-group" type="checkbox"><span>保留来源组名（作为外层分组）</span></label>':""),
  [{text:"取消",run:closeDialog},{text:"粘贴",primary:true,run:()=>{
   if(clipboard!==entry||window.GWDocuments.activeId!==owner){closeDialog();return g().toast("地图或剪贴板已变化，请重新打开选择性粘贴",true);}
   const name=shell.querySelector("#gw-paste-name").value.trim();
   const path=paths[Number(shell.querySelector("#gw-paste-group").value)];
   if(!name)return g().toast("名称不能为空",true);
   const keep=Boolean(shell.querySelector("#gw-paste-keep-group")?.checked);
   if(pasteFeature({name,groupPath:path,keepOriginalGroupName:keep,special:true}))closeDialog();
  }}]);
 window.GWInteraction?.dialogOpened("pastespecial");shell.querySelector("#gw-paste-name")?.focus();
}
function newContentGroup(parent=[]){
  const owner=window.GWDocuments?.activeId;
  const shell=overlay("新建分组",'<label class="gw-field">分组名称<input id="gw-content-group-name" maxlength="65" value="新建分组"></label>',
   [{text:"取消",run:closeDialog},{text:"创建",primary:true,run:()=>{
    if(window.GWDocuments?.activeId!==owner){closeDialog();return;}
    try{if(!window.GWDocuments.addGroup(shell.querySelector("#gw-content-group-name").value.trim(),parent))return g().toast("名称为空、重复或无效",true);
     closeDialog();g().refresh();
    }catch(error){g().toast(error.message,true);}
   }}]);
  window.GWInteraction?.dialogOpened?.("newContentGroup");
  shell.querySelector("#gw-content-group-name")?.focus();
}
function safePathText(value){
 const raw=String(value||"").trim();if(!/^https?:\/\//i.test(raw))return raw;
 try{
  const url=new URL(raw);url.username="";url.password="";
  for(const key of [...url.searchParams.keys()])if(/token|password|passwd|secret|signature|api[_-]?key|credential|auth/i.test(key))url.searchParams.delete(key);
  url.hash="";return url.toString();
 }catch(_){return raw.split(/[?#]/,1)[0];}
}
async function copyText(value){
 const text=String(value||"");if(!text)return false;
 try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return true;}}catch(_){}
 try{const input=document.createElement("textarea");input.value=text;input.readOnly=true;input.style.position="fixed";input.style.opacity="0";document.body.append(input);input.select();const ok=document.execCommand("copy");input.remove();return Boolean(ok);}catch(_){return false;}
}
async function copyFeaturePath(){
 if(!clipboardEnabled("copyfeaturepath"))return g().toast("请在内容树选择有来源路径的图层",true);
 const layers=contentNode().kind==="layer"?selectedClipboardLayers():[],paths=[...new Set(layers.map(layer=>safePathText(layer.sourceUri||((layer.sourcePath||layer.source?.path||"")+(/\.(gdb|gpkg)$/i.test(layer.sourcePath||layer.source?.path||"")&&layer.sourceLayer?"|layername="+layer.sourceLayer:"")))).filter(Boolean))];
 if(!paths.length)return g().toast("所选图层没有可复制的本地来源路径",true);
 const ok=await copyText(paths.join("\r\n"));
 g().toast(ok?"已复制 "+paths.length+" 个来源路径":"系统剪贴板不可用，请检查剪贴板权限",!ok);
}
async function saveDiskGraphics(params,graphics,title){
 const owner=params.documentId;
 const defaultName=String(graphics.name).replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").trim().slice(0,75)||"图形图层";
 const output=await window.GWPathPicker.pickSave({title,defaultName,formats:[{ext:".gpkg",label:"图形图层 GeoPackage (*.gpkg)"}],workspaceOnly:true});
 if(!output)return;
 assertDocumentStillActive(owner);
 await window.GeoWorkspaceTasks.runMapTask("layer_menu_data",{...params,output},async result=>{
  if(window.GWDocuments?.activeId!==owner){g().toast("文件已保存，请在原地图中重新添加图形图层");return;}
  try{
   const loaded=await loadFile(result.path,result.layer,{deferViewUpdate:true,graphics});
   assertDocumentStillActive(owner);
   g().activate(loaded.layer);g().refresh();g().bringToFront();
   g().toast(params.action==="graphics_create"?"已创建磁盘图形图层":
    "已生成 "+result.exported.toLocaleString("zh-CN")+" 个图形"+(result.skipped?"，跳过 "+result.skipped+" 个空几何":""));
  }catch(error){
   window.GWDiagnostics?.emit?.("web.gis","WARN","GRAPHICS_ATTACH_FAILED","磁盘图形图层已保存，挂接失败");
   g().toast("文件已保存，地图加载失败："+error.message,true);
  }
 });
}
async function appendDiskGraphic(layer,geometry){
 const owner=window.GWDocuments.activeId;
 await window.GeoWorkspaceTasks.runMapTask("layer_menu_data",{documentId:owner,action:"graphics_append",path:layer.sourcePath,geometry},async result=>{
  const registration=await api("/api/gis-v2/register",{method:"POST",data:{path:result.path,layer:result.layer}});
  for(const view of window.GWDocuments.sourceViews(result.path,result.layer)){
   view.layer.sourceCount=result.total;
   view.layer.nativeRegistration=registration;
   view.renderer?.updateRegistration?.(registration);
  }
  g().bringToFront();g().refresh();
  g().toast("图形已写入磁盘");
 });
}
function addGraphicLayer(){
 if(!ensure())return true;
 const owner=window.GWDocuments?.activeId;
 if(!owner||!s()?.map)return g().toast("请先新建并激活地图文档",true);
 const body='<p class="gw-hint">创建一个可同时容纳点、线、面的空图层。图形保存在磁盘文件中，工程保存图层引用。</p>'+
  '<div class="gw-source-grid"><label class="gw-field">图层名称<input id="gw-graphic-name" maxlength="65" value="图形图层"></label>'+
  '<label class="gw-field">主颜色<input id="gw-graphic-color" type="color" value="#2f6cc2"></label></div>';
 const shell=overlay("添加图形图层",body,[{text:"取消",run:closeDialog},{text:"创建图形图层",primary:true,run:()=>{
  const name=shell.querySelector("#gw-graphic-name").value.trim();
  if(!name||name.length>65||/[\u0000-\u001f]/.test(name))return g().toast("请输入 1 至 65 字的图层名称",true);
  if(owner!==window.GWDocuments?.activeId)return g().toast("地图文档已切换，请重新打开图形图层窗口",true);
  const graphics={name,color:shell.querySelector("#gw-graphic-color").value,opacity:.35,
   groupPath:(window.GWRowSelection?.currentNode?.path||[]).slice()};
  closeDialog();
  void saveDiskGraphics({documentId:owner,action:"graphics_create"},graphics,"保存图形图层").catch(error=>{
   window.GWDiagnostics?.emit?.("web.gis","WARN","GRAPHICS_CREATE_FAILED","创建磁盘图形图层失败");
   g().toast(error.message,true);
  });
 }}]);
 shell.querySelector(".gw-dialog").classList.add("gw-source-dialog");
 window.GWInteraction?.dialogOpened?.("gis.ref-map.g3-a6");shell.querySelector("#gw-graphic-name").focus();
 return true;
}

function openLayerConnection(type="auto",locked=false,commandId="gis.ref-map.g3-a2.item4"){
 if(!ensure())return true;
 const owner=window.GWDocuments?.activeId;
 if(!owner||!s()?.map)return g().toast("请先新建并激活地图文档",true);
 const database=type==="database",types={auto:"自动识别",arcgis:"ArcGIS MapServer",wms:"WMS",wmts:"WMTS",xyz:"XYZ",wfs:"WFS"};
 const options=Object.entries(types).map(([id,label])=>'<option value="'+id+'" '+(id===type?'selected':'')+'>'+label+'</option>').join("");
 const section=(title,content)=>'<section class="gw-source-section"><h4>'+title+'</h4>'+content+'</section>';
 const credentials='<div class="gw-source-grid"><label class="gw-field">用户名<input id="gw-source-user" maxlength="256" autocomplete="off"></label><label class="gw-field">密码<input id="gw-source-password" type="password" maxlength="1024" autocomplete="new-password"></label></div>';
 const body='<p class="gw-hint">'+(database?'选择平台并填写连接参数，验证后浏览 schema 与数据库对象。':'填写服务地址并测试连接，再浏览可添加的图层。')+'</p>'+
  (database?
   section("连接概览",'<div class="gw-source-grid"><label class="gw-field">数据库平台<select id="gw-source-platform"><option value="postgres">PostgreSQL / SDE / PostGIS</option><option value="mssql">SQL Server</option><option value="oracle">Oracle / SDE（11g+）</option></select></label><label class="gw-field">连接名称<input id="gw-source-name" maxlength="65" autocomplete="off" placeholder="可选"></label></div>')+
   section("连接参数",'<div class="gw-source-host-row"><label class="gw-field">主机 / SDE 实例<input id="gw-source-host" maxlength="256" placeholder="主机 IP 或 sde:oracle11g:主机/服务名"></label><label class="gw-field">端口<input id="gw-source-port" type="number" min="1" max="65535" value="5432"></label></div><label class="gw-field" id="gw-source-database-label">数据库 / 服务名<input id="gw-source-database" maxlength="256" value="postgres" placeholder="用于首次连接的目标库"></label>'+credentials)+
   section("数据库选择",'<div class="gw-source-database-row"><label class="gw-field">请选择数据库<select id="gw-source-databases" disabled><option value="">请先获取数据库列表</option></select></label><button type="button" class="gw-btn" id="gw-source-list-databases">获取数据库列表</button></div><p class="gw-hint" id="gw-source-database-hint">也可以直接填写目标库；获取后从下拉列表选择。</p>'):
   section("服务定位",'<div class="gw-source-grid"><label class="gw-field">服务类型<select id="gw-source-type" '+(locked?'disabled':'')+'>'+options+'</select></label><label class="gw-field">服务名称<input id="gw-source-name" maxlength="65" autocomplete="off" placeholder="可选，默认使用服务名称"></label></div>')+
   section("连接参数",'<label class="gw-field">服务地址<input id="gw-source-url" type="url" maxlength="4096" placeholder="https://…"></label>'+credentials))+
  '<div class="gw-source-status" id="gw-source-status" role="status" aria-live="polite">请填写连接参数。凭据由当前 Windows 账户保护。'+(database?'编辑能力按原库权限判断。':'')+'</div>';
 let cached=null,signature="";
 const shell=overlay(database?"数据库连接选择":locked?"连接 "+types[type]:"地图服务",body,[
  ...(database?[{text:"ArcSDE 连接文件",run:()=>{
   closeDialog();
   return chooseLocal({command:commandId,allowedExtensions:["sde"],maxFiles:1,callback:async(path,_layer,wait)=>{
    wait?.step?.("正在读取 ArcGIS 连接中的数据库对象");
    const result=await api("/api/layer-sources/connect",{method:"POST",data:{type:"arcsde",url:path}});
    assertDocumentStillActive(owner);window.dispatchEvent(new Event("gw-source-connections-changed"));
    browseLayerConnection(result,owner,commandId);
   }});
  }}]:[]),
  {text:"测试连接",run:()=>connect(true)},{text:"取消",run:closeDialog},{text:"下一步",primary:true,run:()=>connect(false)}]);
 shell.querySelector(".gw-dialog").classList.add("gw-source-dialog");
 window.GWInteraction?.dialogOpened?.(commandId);
 const status=(message,error=false)=>{const el=shell.querySelector("#gw-source-status");el.textContent=message;el.classList.toggle("gw-source-error",error);};
 const payload=()=>({type:database?"database":shell.querySelector("#gw-source-type").value,
  name:shell.querySelector("#gw-source-name").value.trim(),username:shell.querySelector("#gw-source-user").value.trim(),
  password:shell.querySelector("#gw-source-password").value,
  ...(database?{platform:shell.querySelector("#gw-source-platform").value,host:shell.querySelector("#gw-source-host").value.trim(),
    port:shell.querySelector("#gw-source-port").value,database:shell.querySelector("#gw-source-database").value.trim()}:
    {url:shell.querySelector("#gw-source-url").value.trim()})});
 shell.addEventListener("input",()=>{cached=null;signature="";status("参数已更改，请重新测试连接。");});
 if(database){
  api("/api/layer-sources/database-capabilities").then(result=>{
   if(!shell.isConnected)return;
   const select=shell.querySelector("#gw-source-platform");
   for(const option of select.options){
    const capability=result.platforms.find(item=>item.id===option.value);
    option.disabled=!capability?.available;
    option.textContent=(capability?.name||option.textContent)+(capability?.available?"":"（驱动不可用）");
   }
   window.GWUI?.bind?.(shell);
  }).catch(error=>{if(shell.isConnected)status(error.message,true);});
  const sync=()=>{
   const platform=shell.querySelector("#gw-source-platform").value;
   shell.querySelector("#gw-source-port").value=({postgres:"5432",mssql:"1433",oracle:"1521"}[platform]||"");
   shell.querySelector("#gw-source-database").value=platform==="postgres"?"postgres":platform==="mssql"?"master":"";
   shell.querySelector("#gw-source-databases").replaceChildren(new Option("请先获取数据库列表",""));
   shell.querySelector("#gw-source-databases").disabled=true;
   shell.querySelector("#gw-source-database-hint").textContent=platform==="oracle"?"Oracle 11g 使用服务名连接；schema 在下一步浏览，不等同于 DATABASE。":"获取后从下拉列表选择，也可以直接填写目标库。";
   cached=null;signature="";
  };
  shell.querySelector("#gw-source-platform").onchange=sync;
  shell.querySelector("#gw-source-host").addEventListener("change",()=>{
   const field=shell.querySelector("#gw-source-host"),match=/^sde:(postgresql|oracle11g|oracle|sqlserver):(.+)$/i.exec(field.value.trim());
   if(!match)return;
   const platform=({postgresql:"postgres",oracle11g:"oracle",oracle:"oracle",sqlserver:"mssql"})[match[1].toLowerCase()];
   shell.querySelector("#gw-source-platform").value=platform;sync();
   const parts=match[2].split("/");field.value=parts[0];
   if(platform==="oracle"&&parts[1])shell.querySelector("#gw-source-database").value=parts.slice(1).join("/");
  });
  shell.querySelector("#gw-source-databases").onchange=event=>{
   if(event.target.value)shell.querySelector("#gw-source-database").value=event.target.value;
   cached=null;signature="";status("已选择目标库，可以测试连接或继续。");
  };
  shell.querySelector("#gw-source-list-databases").onclick=async()=>{
   try{
    const result=await blocking("正在获取数据库列表","spin",()=>api("/api/layer-sources/databases",{method:"POST",data:payload()}));
    if(!shell.isConnected)return;
    const list=shell.querySelector("#gw-source-databases");list.replaceChildren();
    const names=result.databases||[];
    if(!names.length){list.append(new Option("当前账号没有可连接的数据库",""));list.disabled=true;status("没有返回可连接的数据库，请核对账号权限。",true);return;}
    list.append(new Option("请选择数据库",""));
    for(const name of names)list.append(new Option(name,name));
    list.disabled=false;
    const current=shell.querySelector("#gw-source-database").value;
    if(names.includes(current))list.value=current;
    status("已获取 "+names.length+" 个"+(payload().platform==="oracle"?"当前连接服务；下一步按 schema 浏览。":"可连接数据库，请从下拉列表选择。"));
    list.focus();
   }catch(error){if(shell.isConnected)status(error.message,true);}
  };
 }
 async function connect(testOnly){
  try{
   const data=payload(),key=JSON.stringify(data);
   const result=cached&&signature===key?cached:await blocking("正在测试连接并读取目录","spin",w=>{w.step("核对连接与空间对象类型");return api("/api/layer-sources/connect",{method:"POST",data});});
   if(!shell.isConnected)return;
   cached=result;signature=key;assertDocumentStillActive(owner);window.dispatchEvent(new Event("gw-source-connections-changed"));
   if(testOnly){status("连接成功，可浏览 "+(result.items?.length||0)+" 个对象。点击“下一步”选择图层。");return;}
   browseLayerConnection(result,owner,commandId);
  }catch(error){if(shell.isConnected)status(error.message,true);}
 }
 window.GWUI?.bind?.(shell);
 shell.querySelector(database?"#gw-source-host":"#gw-source-url").focus();return true;
}
function browseLayerConnection(connection,owner,commandId){
 const chosen=new Set(),highlighted=new Set(),items=connection.items||[],database=["database","arcsde"].includes(connection.type),pageSize=100;
 const kind=item=>item.metadata?.kind||(item.metadata?.geometry||connection.type==="wfs"?"vector":database?"table":"raster");
 const labels={all:"全部对象",vector:database?"矢量表":"矢量图层",raster:database?"栅格表":"栅格图层",table:"属性表"};
 const schemas=[...new Set(items.map(item=>item.metadata?.schema||""))].sort((a,b)=>a.localeCompare(b));
 let schema=database?(schemas.find(x=>x.toLowerCase()===String(connection.defaultSchema||"").toLowerCase())??""):null,category="all",page=0,last=null,dragAnchor=null,dragged=false;
 const body='<p class="gw-hint">'+esc(connection.name)+' · 目录共 '+items.length+' 个对象</p><div class="gw-source-browser">'+
  (database?'<aside class="gw-source-schemas" aria-label="Schema 与数据分类"></aside>':'<aside class="gw-source-schemas gw-source-details"><h4>当前图层</h4><div id="gw-source-details">请选择一个服务图层查看详情。</div></aside>')+
  '<section class="gw-source-results"><div class="gw-source-toolbar"><label class="gw-field">筛选名称<input id="gw-source-search" maxlength="200" placeholder="输入名称或表名"></label>'+
  (database?'<label class="gw-source-system"><input type="checkbox" id="gw-source-system">显示系统对象</label>':'')+'</div>'+
  '<div class="gw-source-selection"><button type="button" class="gw-btn" id="gw-source-all">勾选所选</button><button type="button" class="gw-btn" id="gw-source-uncheck">取消所选</button><button type="button" class="gw-btn" id="gw-source-none">清除勾选</button><span id="gw-source-count" role="status"></span></div>'+
  '<div class="gw-source-table-wrap"><table class="gw-source-table"><thead><tr><th scope="col">勾选</th><th scope="col">名称</th><th scope="col">类型</th><th scope="col">几何 / 说明</th></tr></thead><tbody id="gw-source-items"></tbody></table></div>'+
  '<nav class="gw-source-pages" aria-label="目录分页"><button class="gw-btn" id="gw-source-first">首页</button><button class="gw-btn" id="gw-source-prev">上一页</button><span id="gw-source-page"></span><button class="gw-btn" id="gw-source-next">下一页</button><button class="gw-btn" id="gw-source-last">末页</button></nav></section></div>';
 const shell=overlay(database?"数据库对象浏览":"地图服务图层浏览",body,[{text:"取消",run:closeDialog},{text:"添加所选图层",primary:true,run:load}]);
 shell.querySelector(".gw-dialog").classList.add("gw-source-browser-dialog");
 if(!database)shell.querySelector(".gw-source-browser").classList.add("gw-source-service-browser");
 window.GWInteraction?.dialogOpened?.(commandId);
 const matching=()=>{
  const term=shell.querySelector("#gw-source-search").value.trim().toLowerCase(),system=shell.querySelector("#gw-source-system")?.checked;
  return items.filter(item=>(schema===null||item.metadata?.schema===schema)&&(category==="all"||kind(item)===category)&&(!database||system||!item.metadata?.system)&&(item.name+" "+item.id).toLowerCase().includes(term));
 };
 const update=()=>shell.querySelector("#gw-source-count").textContent="已勾选 "+chosen.size+" / 50（每次添加）";
 const checkItems=(matches,on)=>{for(const item of matches)if(!item.metadata?.disabled){if(on&&chosen.size<50)chosen.add(item.id);else if(!on)chosen.delete(item.id);}render();};
 function render(){
  const list=shell.querySelector("#gw-source-items");list.replaceChildren();
  const matches=matching(),pages=Math.max(1,Math.ceil(matches.length/pageSize));page=Math.min(page,pages-1);
  const visible=matches.slice(page*pageSize,(page+1)*pageSize);
  for(const item of visible){
   const row=document.createElement("tr");row.tabIndex=0;row.dataset.sourceId=item.id;row.classList.toggle("selected",highlighted.has(item.id));row.setAttribute("aria-selected",String(highlighted.has(item.id)));
   const check=document.createElement("input");check.type="checkbox";check.checked=chosen.has(item.id);check.disabled=Boolean(item.metadata?.disabled);check.setAttribute("aria-label","勾选 "+item.name);
   check.onchange=()=>{if(check.checked&&chosen.size>=50){check.checked=false;g().toast("每次最多添加50个图层，可分批继续添加",true);return;}check.checked?chosen.add(item.id):chosen.delete(item.id);update();};
   const cell=document.createElement("td");cell.append(check);row.append(cell);
   for(const value of [item.name,labels[kind(item)]||"图层",item.metadata?.reason||item.metadata?.geometry||item.metadata?.schema||item.id]){
    const td=document.createElement("td");td.textContent=value;td.title=value;row.append(td);
   }
   row.onpointerdown=event=>{if(event.button===0&&event.target!==check){dragAnchor=item.id;dragged=false;}};
   row.onpointerenter=event=>{
    if(!(event.buttons&1)||!dragAnchor)return;
    dragged=true;const a=matches.findIndex(x=>x.id===dragAnchor),b=matches.indexOf(item);
    if(!event.ctrlKey&&!event.shiftKey)highlighted.clear();
    for(let i=Math.min(a,b);a>=0&&i<=Math.max(a,b);i++)highlighted.add(matches[i].id);
    for(const tr of list.querySelectorAll("tr[data-source-id]")){const on=highlighted.has(tr.dataset.sourceId);tr.classList.toggle("selected",on);tr.setAttribute("aria-selected",String(on));}
   };
   const select=event=>{
    if(event.target===check)return;
    if(dragged){dragged=false;dragAnchor=null;return;}
    dragAnchor=null;
    const detail=shell.querySelector("#gw-source-details");
    if(detail){
     detail.replaceChildren();
     for(const [label,value] of [["名称",item.name],["类型",labels[kind(item)]],["图层标识",item.id],["坐标系",item.metadata?.crs||"由服务声明"],["说明",item.metadata?.reason||"可以勾选后添加到地图"]]){
      const title=document.createElement("small"),body=document.createElement("p");title.textContent=label;body.textContent=value;detail.append(title,body);
     }
    }
    if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey)highlighted.clear();
    if(event.shiftKey&&last){const a=matches.findIndex(x=>x.id===last),b=matches.indexOf(item);for(let i=Math.min(a,b);a>=0&&i<=Math.max(a,b);i++)highlighted.add(matches[i].id);}
    else if((event.ctrlKey||event.metaKey)&&highlighted.has(item.id))highlighted.delete(item.id);else highlighted.add(item.id);
    last=item.id;render();
   };
   row.onclick=select;
   row.onkeydown=event=>{if(event.key===" "){event.preventDefault();checkItems([item],!chosen.has(item.id));}else if(event.key==="Enter")select(event);};
   list.append(row);
  }
  if(!visible.length){const row=document.createElement("tr"),cell=document.createElement("td");cell.colSpan=4;cell.textContent="没有符合条件的对象";row.append(cell);list.append(row);}
  shell.querySelector("#gw-source-page").textContent="第 "+(page+1)+" / "+pages+" 页 · "+matches.length+" 项 · 每页 "+pageSize+" 项";
  for(const id of ["first","prev"])shell.querySelector("#gw-source-"+id).disabled=page===0;
  for(const id of ["next","last"])shell.querySelector("#gw-source-"+id).disabled=page>=pages-1;
  update();window.GWUI?.bind?.(list);
 }
 if(database){
  const side=shell.querySelector(".gw-source-schemas");
  const entry=(text,nextSchema,nextKind,parent)=>{
   const button=document.createElement("button");button.type="button";button.className="gw-source-node";button.textContent=text;
   button.onclick=()=>{schema=nextSchema;category=nextKind;page=0;highlighted.clear();for(const b of side.querySelectorAll("button"))b.classList.toggle("selected",b===button);render();};
   parent.append(button);
  };
  entry("全部 schema",null,"all",side);
  for(const name of schemas){
   const group=document.createElement("details");group.open=name===schema;
   const title=document.createElement("summary");title.textContent=name||"默认架构";group.append(title);
   for(const key of ["all","vector","raster","table"]){
    const count=items.filter(item=>(item.metadata?.schema||"")===name&&(key==="all"||kind(item)===key)).length;
    entry(labels[key]+" ("+count+")",name,key,group);
   }
   side.append(group);
  }
 }
 shell.querySelector("#gw-source-search").oninput=()=>{page=0;render();};
 shell.querySelector("#gw-source-system")?.addEventListener("change",()=>{page=0;render();});
 shell.querySelector("#gw-source-all").onclick=()=>checkItems(matching().filter(item=>highlighted.has(item.id)),true);
 shell.querySelector("#gw-source-uncheck").onclick=()=>checkItems(items.filter(item=>highlighted.has(item.id)),false);
 shell.querySelector("#gw-source-none").onclick=()=>{chosen.clear();render();};
 for(const [id,move] of [["first",()=>0],["prev",()=>page-1],["next",()=>page+1],["last",()=>Math.max(0,Math.ceil(matching().length/pageSize)-1)]]){
  shell.querySelector("#gw-source-"+id).onclick=()=>{page=move();render();};
 }
 async function load(){
  if(!chosen.size)return g().toast("请至少勾选一个可加载图层",true);
  try{
   assertDocumentStillActive(owner);
   const selected=await api("/api/layer-sources/select",{method:"POST",data:{profile:connection.id,items:[...chosen]}});
   if(!shell.isConnected)return;
   assertDocumentStillActive(owner);closeDialog();
   await loadFiles(selected.sources.map(source=>({path:source.path,layer:null})),{
    callback:(path,_layer,wait)=>openLayerSourceFile(path,owner,{deferViewUpdate:true,wait})
   });
  }catch(error){g().toast(error.message,true);}
 }
 render();window.GWUI?.bind?.(shell);return true;
}
async function openLayerSourceFile(path,owner=window.GWDocuments?.activeId,{deferViewUpdate=false,wait:outerWait=null}={}){
 return await mapImport("正在加载远程图层",owner,async w=>{
 assertDocumentStillActive(owner);
 let taskId=null,cancelled=false,delivered=false,converted=null;
 const stopped=()=>Object.assign(Error("已取消远程图层加载"),{code:"IMPORT_CANCELLED"});
 const cancel=()=>{cancelled=true;if(taskId)api("/api/tasks/"+encodeURIComponent(taskId)+"/cancel",{method:"POST",data:{}}).catch(()=>{});};
 const key=event=>{if(event.key==="Escape"&&owner===window.GWDocuments?.activeId){event.preventDefault();cancel();}};
 document.addEventListener("keydown",key,true);
 try{
   w.setCancel?.(cancel);
   w.step("正在连接原始数据源");
   const response=await api("/api/layer-sources/open",{method:"POST",data:{path}});
   taskId=response.task?.id;if(!taskId)throw Error("远程图层任务未创建");
   const deadline=Date.now()+11*60*1000;
   for(;;){
    if(owner!==window.GWDocuments?.activeId)cancel();
    if(cancelled)cancel();
    const task=(await api("/api/tasks/"+encodeURIComponent(taskId))).task;
    if(!task)throw Error("远程图层任务不存在");
    w.step(cancelled?"正在取消":task.message,(Number(task.progress)||0)*.9);
    if(task.status==="completed"){if(cancelled)throw stopped();converted=task.result;break;}
    if(task.status==="cancelled")throw stopped();
    if(task.status==="failed")throw Error(task.error||"远程图层加载失败");
    if(Date.now()>deadline){cancel();throw Error("远程图层读取超时，已请求停止");}
    await new Promise(resolve=>setTimeout(resolve,250));
   }
  w.setCancel?.(null);
  if(converted?.synthetic!==false||converted.descriptor!==path)throw Error("远程图层结果无效");
  assertDocumentStillActive(owner);
  let loaded;
  if(converted.kind==="vector"){
   if(!converted.path||converted.layer!=="data")throw Error("远程矢量结果无效");
   loaded=await loadFile(converted.path,converted.layer,{deferViewUpdate:true,wait:{step:text=>w.step(text)}});
   loaded.layer.name=converted.name;loaded.layer.sourceDescriptor=path;window.GWEditor?.onLayersChanged?.();
  }else if(converted.kind==="raster"){
   if(!/^\/api\/layer-sources\/tile\/[a-f0-9]{32}\/[a-f0-9]{32}\/\{z\}\/\{x\}\/\{y\}$/.test(converted.tileUrl)||!window.GWMapLibre?.serviceLayer)
    throw Error("远程栅格渲染器或来源无效");
   const b=converted.bounds,bounds=Array.isArray(b)&&b.length===4?L.latLngBounds([b[1],b[0]],[b[3],b[2]]):null;
   const layer={id:"service-"+(globalThis.crypto?.randomUUID?.()||Date.now()),name:converted.name,kind:"raster",
    color:"#849ab3",visible:true,features:[],readOnly:true,sourcePath:path,sourceDescriptor:path,sourceLayer:"",crs:"EPSG:4326",sourceCrsUnknown:true};
   const renderer=window.GWMapLibre.serviceLayer(converted.tileUrl,{minZoom:converted.minZoom,maxZoom:converted.maxZoom,
    ...(bounds?.isValid()?{bounds:[[b[1],b[0]],[b[3],b[2]]]}:{})});
   renderer.addTo(s().map);s().layers.push(layer);s().geo.set(layer.id,renderer);loaded={layer,bounds,stream:false};
  }else throw Error("远程图层类型无效");
  if(!loaded?.layer)throw Error("远程图层未加载");
  delivered=true;
  await api("/api/layer-sources/delivery",{method:"POST",data:{taskId,commit:true}});
  assertDocumentStillActive(owner);window.GWProject?.noteEdit?.();
  if(!deferViewUpdate){g().activate(loaded.layer);g().refresh();if(loaded.bounds?.isValid())s().map.fitBounds(loaded.bounds.pad(.12),{animate:false,maxZoom:17});}
  w.step("已挂接远程图层",100);
  return loaded;
 }catch(error){
  if(taskId&&!delivered)try{await api("/api/layer-sources/delivery",{method:"POST",data:{taskId,commit:false}});}catch(_){}
  throw error;
 }finally{document.removeEventListener("keydown",key,true);w.setCancel?.(null);}
 },outerWait);
}

function openVctFiles(commandId="gis.ref-map.g3-a9"){
 if(!ensure())return false;
 const owner=window.GWDocuments?.activeId;
 if(!owner)return g().toast("请先激活地图文档",true);
 return chooseLocal({command:commandId,allowedExtensions:["vct","xml"],partialBatch:true,
  callback:(path,_layer,wait)=>importVctFile(path,owner,wait)});
}
async function importVctFile(path,owner=window.GWDocuments?.activeId,outerWait=null){
 if(!ensure())return null;
 return await mapImport("正在导入 VCT / XML",owner,async w=>{
 assertDocumentStillActive(owner);
 const target=(window.GWRowSelection?.currentNode?.path||[]).slice();
 let taskId=null,cancelled=false,delivered=false,converted=null;
 const cancel=()=>{
  if(cancelled)return;
  cancelled=true;
  if(taskId)api("/api/tasks/"+encodeURIComponent(taskId)+"/cancel",{method:"POST",data:{}}).catch(()=>{});
 };
 const key=event=>{if(event.key==="Escape"&&owner===window.GWDocuments?.activeId){event.preventDefault();event.stopImmediatePropagation();cancel();}};
 document.addEventListener("keydown",key,true);
 const stopped=()=>{const error=Error("VCT 导入已取消");error.code="IMPORT_CANCELLED";return error;};
 try{
   w.setCancel?.(cancel);
   w.step("正在准备 VCT 转换");
   const started=await api("/api/tasks",{method:"POST",data:{kind:"vct_import",params:{path}}});
   taskId=started.task?.id;if(!taskId)throw Error("VCT 任务未返回编号");
   if(cancelled)await api("/api/tasks/"+encodeURIComponent(taskId)+"/cancel",{method:"POST",data:{}});
   const deadline=Date.now()+10*60*1000;
   for(;;){
    if(owner!==window.GWDocuments?.activeId)cancel();
    const response=await api("/api/tasks/"+encodeURIComponent(taskId)),task=response.task;
    if(!task)throw Error("VCT 任务已丢失");
    w.step(cancelled?"正在取消 VCT 导入":task.message||"转换 VCT 数据",(Number(task.progress)||0)*.9);
    if(task.status==="completed"){
     if(cancelled)throw stopped();
     const result=task.result;
     if(result?.verified!==true||!result.path||!Array.isArray(result.layers)||!result.layers.length)throw Error("VCT 输出未完成核对");
     converted=result;break;
    }
    if(task.status==="cancelled")throw stopped();
    if(task.status==="failed")throw Error(task.error||"VCT 转换失败");
    if(Date.now()>deadline){cancel();throw Error("VCT 转换超时，已请求停止任务");}
    await new Promise(resolve=>setTimeout(resolve,250));
   }
  assertDocumentStillActive(owner);
  const loaded=[],errors=[],bounds=L.latLngBounds();
  const nav=converted.navigationBounds;
  if(Array.isArray(nav)&&nav.length===4&&nav.every(Number.isFinite))bounds.extend(L.latLngBounds([nav[1],nav[0]],[nav[3],nav[2]]));
  for(const item of converted.layers){
   if(cancelled)break;
   assertDocumentStillActive(owner);
   try{
    const result=await loadFile(converted.path,item.layer,{deferViewUpdate:true,wait:{step:text=>w.step(text)}});
    assertDocumentStillActive(owner);
    if(!result?.layer)throw Error("未返回图层");
    result.layer.name=item.name;result.layer.groupPath=target.slice();
    result.layer.vctSource=converted.source;result.layer.vctFeatureCode=item.featureCode;
    loaded.push(result);
    if(!delivered){
     // The file is retained as soon as any layer refers to it, even if a later layer fails.
     delivered=true;
     await api("/api/import/vct/delivery",{method:"POST",data:{taskId,commit:true}});
    }
    if(result.bounds?.isValid())bounds.extend(result.bounds);
   }catch(error){
    errors.push(item.name+"："+error.message);
    if(owner!==window.GWDocuments?.activeId)throw error;
   }
  }
  if(!loaded.length){
   if(cancelled)throw stopped();
   throw Error(errors.join("；")||"没有可导入的 VCT 图层");
  }
  g().activate(loaded[0].layer);g().refresh();window.GWDocuments?.capture?.();window.GWProject?.noteEdit?.();
  if(bounds.isValid())s().map.fitBounds(bounds.pad(.12),{animate:false,maxZoom:17});
  const notices=[...converted.warnings,...errors];
  g().toast("VCT 已添加 "+loaded.length+" 个图层"+(cancelled?"；后续图层已停止":"")+(notices.length?"；"+notices.slice(0,3).join("；"):""),Boolean(notices.length||cancelled));
  if(cancelled)throw stopped();
  w.step("已挂接 VCT 图层",100);
  return {...loaded[0],importedLayers:loaded.length};
 }catch(error){
  if(taskId&&!delivered){
   try{await api("/api/import/vct/delivery",{method:"POST",data:{taskId,commit:false}});}catch(_){}
  }
  throw error;
 }finally{
  document.removeEventListener("keydown",key,true);
  w.setCancel?.(null);
 }
 },outerWait);
}

function route(cmd){
 if(!ensure())return true;
 switch(cmd){
  case"newmap":newMap();return true;case"renamemap":renameMap();return true;
  case"vctimport":openVctFiles();return true;
  case"openfile":chooseLocal();return true;
  case"adddata":chooseLocal({command:"adddata"});return true;
  case"addgeojson":chooseLocal({command:"addgeojson",allowedExtensions:["geojson","json"]});return true;
  case"addshp":chooseLocal({command:"addshp",allowedExtensions:["shp"]});return true;
  case"addtif":
  case"addraster":chooseLocal({command:cmd,allowedExtensions:["tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"]});return true;
  case"createfile":chooseLocal({create:true});return true;
  case"export":chooseLocal({create:true,type:"save"});return true;
  case"navpan":setMode("pan");return true;
  case"identify":setMode("identify");return true;
  case"locate":locate();return true;
  case"prevview":if(!window.GWDocuments?.previousView?.())g().toast("没有可返回的上一视图",true);return true;
  case"nextview":if(!window.GWDocuments?.nextView?.())g().toast("没有可前进的下一视图",true);return true;
  case"setscale":setScale();return true;
  case"bookmarkAdd":addBookmarkDialog();return true;
  case"bookmarkManage":manageBookmarks();return true;
  case"zoomselected":zoomSelected();return true;
  case"selectattr":byAttribute();return true;
  case"clearselect":clearSelect();return true;
  case"select":setMode("select");return true;
  case"selectbox":setMode("selectbox");return true;
  case"selectmode":selectionOptions();return true;
  case"selectpolygon":polygonSelect=[];setMode("selectpolygon");return true;
  case"selectloc":byLocation();return true;
  case"zoomboxin":setMode("boxin");return true;
  case"zoomboxout":setMode("boxout");return true;
  case"measurearea":measurementArea();return true;
  case"measure":setMode("measure");s().draw=null;s().measuring=true;s().measureStart=null;drawpts=[];g().toast("逐点单击绘制距离线，双击完成；按 Esc 取消");return true;
  case"measurefeature":window.GWInteraction?.setTool?.("measurefeature");return true;
  case"marker":markersGo();return true;
  case"symbolLibrary":symbolLibrary();return true;
  case"cutfeature":copyFeature(true);return true;
  case"copyfeature":copyFeature();return true;
  case"pastefeature":pasteFeature();return true;
  case"pastespecial":pasteSpecial();return true;
  case"copyfeaturepath":copyFeaturePath();return true;
  case"createdata":return Boolean(window.GWDataCreateExport?.openCreate?.());
  case"addgraphic":return addGraphicLayer();
 }
 return false;
}
let mapBound=false, cancelPointerPreview=()=>{},suppressClickUntil=0;
function attachMap(){
 const map=s()?.map;if(!map||mapBound)return;
 mapBound=true;
 window.GWLivePreview?.attach(map);
 const boxModes=new Set(["boxin","boxout","selectbox","select"]);
 const container=map.getContainer();
 let dragStart=null,dragMode=null,dragPointer=null,dragSerial=0;
 function fromPointer(e){
  const r=container.getBoundingClientRect();
  return map.raw.unproject([e.clientX-r.left,e.clientY-r.top]);
 }
 function clearDrag(){
  dragStart=null;dragMode=null;dragPointer=null;dragSerial=0;
  window.GWLivePreview?.clear();
 }
 function previewCircle(center,edge){
  const points=circlePreviewPoints(center,edge,map);
  if(points.length)window.GWLivePreview?.showPath("selectpolygon",points,null);
  else window.GWLivePreview?.clear();
 }
 async function selectShape(shape,event,tool,requestSerial,{nativeMatches=[],label="范围选择"}={}){
  if(!shape)return false;
  const ownerDocument=window.GWDocuments?.activeId,state=s(),ownerLayers=state?.layers;
  const visible=state?.layers.filter(layer=>layer.visible&&layer.kind!=="raster"&&layer.kind!=="table"&&selectionAcceptsLayer(layer))||[];
  const native=visible.filter(layer=>layer.nativeMvt),layers=visible.filter(layer=>!layer.nativeMvt&&layer.features?.length);
  const matches=[...nativeMatches],isCurrent=()=>requestSerial===selectionGestureSerial&&mode===tool&&
   window.GWDocuments?.activeId===ownerDocument&&s()?.layers===ownerLayers;
  if(window.GWEditor?.selectOverlayInShape){
   const overlayHits=await window.GWEditor.selectOverlayInShape(shape);
   if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
   const seen=new Set(matches.map(m=>m.layer.id+"|"+String(m.feature?.id)));
   for(const item of overlayHits){
    const key=item.layer.id+"|"+String(item.feature?.id);
    if(!seen.has(key)){seen.add(key);matches.push(item);}
   }
  }
  let failed=0,partial=0;
  for(const layer of layers){
   if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
   try{
    const result=await api("/api/select/spatial",{method:"POST",data:{target:layer.features,reference:[shape],relation:"intersects",crs:"EPSG:3857"}});
    if(!isCurrent()||!s()?.layers.includes(layer)){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
    result.indices.forEach(index=>{if(layer.features[index])matches.push({layer,feature:layer.features[index]});});
    if(layer.stream)partial++;
   }catch(error){
    if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
    failed++;g().toast(label+"（"+layer.name+"）："+error.message,true);
   }
  }
  if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
  const queryNative=visible.filter(l=>(l.nativeMvt||(l.stream&&!l.features?.length))&&l.sourcePath&&l.sourceLayer);
  const runNativeQueries=async(w)=>{
   for(let idx=0;idx<queryNative.length;idx++){
    const layer=queryNative[idx];
    if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
    w?.step?.("正在查询图层 ("+(idx+1)+"/"+queryNative.length+")："+layer.name);
    try{
     const result=await api("/api/select/spatial",{method:"POST",data:{target:[],targetSource:{path:layer.sourcePath,layer:layer.sourceLayer},reference:[shape],relation:"intersects",crs:"EPSG:3857"}});
     if(!isCurrent()||!s()?.layers.includes(layer)){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
     const fids=Array.isArray(result.fids)?result.fids:(result.rows||[]).map(r=>r.id);
     fids.forEach(fid=>matches.push({layer,feature:{type:"Feature",id:Number(fid),properties:{"原始FID":Number(fid)},geometry:null}}));
    }catch(error){
     if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);return false;}
     failed++;g().toast(label+"（"+layer.name+"）："+error.message,true);
    }
   }
   return true;
  };
  if(queryNative.length){
   const stageId="map-select-"+requestSerial;
   window.GeoWorkspaceTasks?.addMapStage?.(stageId,label,"正在并行查询 "+queryNative.length+" 个空间图层...",35);
   let ok=true;
   try{
    const settled=await Promise.all(queryNative.map(async layer=>{
     try{
      const result=await api("/api/select/spatial",{method:"POST",data:{target:[],targetSource:{path:layer.sourcePath,layer:layer.sourceLayer},reference:[shape],relation:"intersects",crs:"EPSG:3857"}});
      return {layer,result,error:null};
     }catch(error){return {layer,result:null,error};}
    }));
    if(!isCurrent()){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);ok=false;}
    else for(const item of settled){
     if(!s()?.layers.includes(item.layer)){g().toast("地图或选择工具已切换，已丢弃过期范围选择",true);ok=false;break;}
     if(item.error){failed++;g().toast(label+"（"+item.layer.name+"）："+item.error.message,true);continue;}
     const fids=Array.isArray(item.result?.fids)?item.result.fids:(item.result?.rows||[]).map(r=>r.id);
     fids.forEach(fid=>matches.push({layer:item.layer,feature:{type:"Feature",id:Number(fid),properties:{"原始FID":Number(fid)},geometry:null}}));
    }
   }finally{window.GeoWorkspaceTasks?.removeMapStage?.(stageId,"已完成范围查询（命中 "+matches.length+" 项）");}
   if(ok===false)return false;
   if(ok===false)return false;
  }
  const unindexedNative=native.filter(l=>!l.sourcePath||!l.sourceLayer);
  const combineMode=selectionCombine(event);if(window.GeoWorkspaceTasks?.deferUntilMapReady)window.GeoWorkspaceTasks.deferUntilMapReady(()=>setSelected(matches,{combine:combineMode}));else setSelected(matches,{combine:combineMode});
  const notices=[label+"匹配 "+matches.length+" 个要素，当前选中 "+selected.length+" 个"];
  if(unindexedNative.length)notices.push(nativeMatches.length?
   "原生 MVT 只选中当前渲染范围内命中的 "+nativeMatches.length+" 个原始 FID，未查询全库几何":
   "原生 MVT 图层未参与本次范围选择；需按原始 FID 查询全库几何后才能纳入");
  if(partial)notices.push(partial+" 个流式图层只检查当前已加载要素");
  if(failed)notices.push(failed+" 个图层未完成空间查询");
  g().toast(notices.join("；"),Boolean(unindexedNative.length||partial||failed));
  return true;
 }
 cancelPointerPreview=clearDrag;
 function addPoint(collection,p){
  const last=collection.at(-1);
  if(last&&map.latLngToContainerPoint(last).distanceTo(map.latLngToContainerPoint(p))<=3)return;
  collection.push(p);
 }
 map.on("click",e=>{
  if(window.GWSystem?.wasBoxGesture?.())return;
  if(mode==="selectpolygon"){
   selectionGestureSerial++;
   addPoint(polygonSelect,e.latlng);
   window.GWLivePreview?.showPath("selectpolygon",polygonSelect,e.latlng);
   return;
  }
  if(mode==="marker"||mode==="area"||mode==="measure"){
   if(window.GWMapTools?.handleClick?.(e,mode)===true){markerPreviewArmed=false;return;}
   if(mode==="marker"){const id=window.GWDocuments?.addMarker?.({lat:e.latlng.lat,lng:e.latlng.lng});if(id){g().log("创建地图标记");g().toast("已添加地图标记；可在内容树的“地图标记”列表中管理");}markerPreviewArmed=false;window.GWLivePreview?.clear();return;}
   addPoint(drawpts,e.latlng);window.GWLivePreview?.showPath(mode==="area"?"area":"distance",drawpts,e.latlng);
   markerPreviewArmed=false;
   return;
  }
 });
 map.on("mousemove",e=>{
  if(dragStart)return; // The direct pointer stream owns live box geometry.
  if(mode==="selectpolygon"&&polygonSelect.length)window.GWLivePreview?.showPath("selectpolygon",polygonSelect,e.latlng);
  else if((mode==="area"||mode==="measure"||mode==="marker")&&window.GWMapTools?.previewMove?.(e,mode)===true)return;
  else if((mode==="area"||mode==="measure")&&drawpts.length)window.GWLivePreview?.showPath(mode==="area"?"area":"distance",drawpts,e.latlng);
  else if(mode==="marker"&&markerPreviewArmed)window.GWLivePreview?.showPath("point",[],e.latlng);
 });
 map.on("dblclick",async e=>{
  if((mode==="measure"||mode==="area"||mode==="marker")&&window.GWMapTools&&!(window.GWMapAnnotations&&window.GWMapV5))return;
  if(mode==="measure"&&drawpts.length>=2){const coords=drawpts.map(p=>[p.lng,p.lat]),ownerDocument=window.GWDocuments?.activeId,epoch=measurementEpoch;drawpts=[];window.GWLivePreview?.clear();const result=await runMeasurement({inputSchema:"geojson.geometry/2d",crs:"EPSG:4326",geometry:{type:"LineString",coordinates:coords}},{ownerDocument,tool:"measure",epoch});if(result){let rid=null;try{if(window.GWMapAnnotations?.addResult)rid=window.GWMapAnnotations.addResult({type:"distance",points:[[coords[0][1],coords[0][0]],[coords[coords.length-1][1],coords[coords.length-1][0]]],value:Number(result.lengthMeters)});}catch(_){}if(rid){window.GWMapV5?.open?.("results",rid);g().toast("距离已保留到“标记”");}else g().toast(measurementMessage(result,"distance"));g().log("WGS84 椭球距离量测完成");}return;}
  if(mode==="area"&&drawpts.length>=3){const ring=drawpts.map(p=>[p.lng,p.lat]),rawPts=drawpts.map(p=>[p.lat,p.lng]);ring.push(ring[0].slice());const ownerDocument=window.GWDocuments?.activeId,epoch=measurementEpoch;drawpts=[];window.GWLivePreview?.clear();const result=await runMeasurement({inputSchema:"geojson.geometry/2d",crs:"EPSG:4326",geometry:{type:"Polygon",coordinates:[ring]}},{ownerDocument,tool:"measurearea",epoch});if(result){let pts=rawPts;if(pts.length>128){const sampled=[],step=(pts.length-1)/127;for(let i=0;i<128;i++)sampled.push(pts[Math.min(pts.length-1,Math.round(i*step))]);pts=sampled;}let rid=null;try{if(window.GWMapAnnotations?.addResult)rid=window.GWMapAnnotations.addResult({type:"area",points:pts,value:Number(result.areaSquareMeters)});}catch(_){}if(rid){window.GWMapV5?.open?.("results",rid);g().toast("面积已保留到“标记”");}else g().toast(measurementMessage(result,"area"));g().log("WGS84 椭球面积量测完成");}return;}
  if(mode==="selectpolygon"&&polygonSelect.length>=3){
   const pts=polygonSelect.splice(0);
   window.GWLivePreview?.clear();
   const ring=pts.map(p=>[p.lng,p.lat]);ring.push(ring[0]);
   const shape={type:"Feature",geometry:{type:"Polygon",coordinates:[ring]},properties:{}};
   await selectShape(shape,e.originalEvent,"selectpolygon",selectionGestureSerial,{label:"多边形选择"});return;
  }
 });
 // Direct pointer events work even while the left button is held down.
 // Never add/remove MapLibre sources or layers in pointermove.
 container.addEventListener("pointerdown",e=>{
  if(e.button!==0||e.isPrimary===false||!boxModes.has(mode))return;
  if(e.target.closest?.(".maplibregl-popup"))return;
  dragStart=fromPointer(e);dragMode=mode;dragPointer=e.pointerId;dragSerial=++selectionGestureSerial;
  window.GWLivePreview?.showBox(dragStart,dragStart);
 });
 window.addEventListener("pointermove",e=>{
  if(!dragStart||e.pointerId!==dragPointer)return;
  if(!(e.buttons&1)){clearDrag();return;}
  const current=fromPointer(e);
  window.GWLivePreview?.showBox(dragStart,current);
 },{capture:true,passive:true});
 window.addEventListener("pointerup",async e=>{
  if(!dragStart||e.pointerId!==dragPointer)return;
  const initial=dragStart,gesture=dragMode,requestSerial=dragSerial;
  const r=container.getBoundingClientRect();
  const inside=e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
  const last=fromPointer(e);
  clearDrag();
  if(!inside||!boxModes.has(mode)||gesture!==mode)return;
  if(map.latLngToContainerPoint(initial).distanceTo(map.latLngToContainerPoint(last))<5)return;
  suppressClickUntil=performance.now()+120;
  const bounds=L.latLngBounds(initial,last);
  if(!bounds.isValid())return;
  if(gesture==="selectbox"||gesture==="select"){
   const nativeMatches=window.GWMapLibre?.selectBox?.(bounds)||[];
   await selectShape(rectangleSelectionShape(bounds),e,gesture,requestSerial,{nativeMatches,label:"矩形选择"});
  }else if(gesture==="boxin"){
   map.fitBounds(bounds.pad(.02),{maxZoom:19});
  }else if(gesture==="boxout"){
   map.setZoom(Math.max(1,map.getZoom()-2));
  }
 },true);
 window.addEventListener("pointercancel",e=>{if(e.pointerId===dragPointer)clearDrag();},true);
 window.addEventListener("blur",clearDrag);
  container.addEventListener("contextmenu",async e=>{
   if(mode!=="selectpolygon")return;
   e.preventDefault();e.stopPropagation();
   if(polygonSelect.length>=3){
    const pts=polygonSelect.splice(0);window.GWLivePreview?.clear();
    const ring=pts.map(p=>[p.lng,p.lat]);ring.push(ring[0]);
    const shape={type:"Feature",geometry:{type:"Polygon",coordinates:[ring]},properties:{}};
    await selectShape(shape,e,"selectpolygon",selectionGestureSerial,{label:"多边形选择"});
   }else if(polygonSelect.length){
    polygonSelect=[];window.GWLivePreview?.clear();g()?.toast?.("多边形至少需要 3 个顶点，已重置当前草稿",true);
   }
  });
  container.addEventListener("pointerenter",()=>{if(mode==="marker")markerPreviewArmed=true;});
}
const watcher=setInterval(()=>{if(s()?.map){attachMap();clearInterval(watcher);}},150);
document.addEventListener("pointerdown",e=>{
 if(identifyContextMenu&&!e.target?.closest?.("#gw-identify-context-menu"))closeIdentifyContextMenu();
});
document.addEventListener("gw:document-changed",()=>{closeIdentifyPopup();beginFeatureFeedback();});
document.addEventListener("keydown",e=>{
 if(e.key!=="Escape")return;
 if(identifyContextMenu){e.preventDefault();closeIdentifyContextMenu();return;}
 if(activeDialog){e.preventDefault();closeDialog();return;}
 if(mode==="selectpolygon"&&polygonSelect.length){e.preventDefault();polygonSelect=[];window.GWLivePreview?.clear();g()?.toast?.("已取消当前多边形选择草稿");return;}
 if(identifyWindow&&!identifyWindow.hidden&&window.GWInteraction?.activeTool!=="identify"){e.preventDefault();closeIdentifyPopup();return;}
});
async function browseSavedConnection(id){
  const owner=window.GWDocuments?.activeId;
  if(!ensure()||!owner||!s()?.map)return g()?.toast?.("请先新建并激活地图文档",true);
  try{
   const connection=await blocking("正在读取已保存连接","spin",()=>api("/api/layer-sources/catalog?id="+encodeURIComponent(id)));
   assertDocumentStillActive(owner);browseLayerConnection(connection,owner,"gis.ref-map.g3-a2.item4");
  }catch(error){g()?.toast?.("读取连接失败："+error.message,true);}
 }
 window.GWSystem={dialog:overlay,closeDialog,selectionAcceptsLayer,setSelectionScope,setSelectionCombine,setEditorSelectionCombine,setSelectionOrigin,get selectionScope(){return selectionScopeState();},zoomSelected,flashFeatures,flashGeometries,clearFlash,copyText,browseSavedConnection,openLayerConnection,openLayerSourceFile,openVctFiles,importVctFile,newContentGroup,clipboardEnabled,refreshClipboardCommands,copyContent:copyFeature,pasteContent:pasteFeature,pasteSpecialContent:pasteSpecial,copyContentPath:copyFeaturePath,route,chooseLocal,openRasterPreset,openXYToPoints,newMap,renameMap,api,blocking,phaseWait,wait,symbolLibrary,attachMap,loadFile,loadFiles,setMode,markerManager,measureFeature,runMeasurement,get measurementEpoch(){return measurementEpoch;},
  setSelection:setSelected,replaceLayerSelection,selectFeature,identifyFeature,showIdentifySnapshot,closeIdentifyPopup,dismissIdentifyPopup,zoomIdentifyFeature,get identifyScope(){return identifyScope;},get identifyLayerId(){return identifyLayerId;},selectByAttribute:byAttribute,selectByLocation:byLocation,applySelectionTaskResult,clearSelection:clearSelect,selectionEnabled,refreshSelectionCommands,clearToolArtifacts,refreshSelectionStyles:resetSelectionStyles,wasBoxGesture:()=>performance.now()<suppressClickUntil,
  saveDiskGraphics,appendDiskGraphic,scaleDenominator,zoomForScale,circleSelectionShape,circlePreviewPoints,rectangleSelectionShape,get mode(){return mode;},get selectionMode(){return selectionMode;},get editorSelectionMode(){return editorSelectionMode;},get selectionOrigin(){return selectionOrigin;},get selected(){return selected;},get clipboard(){return clipboard;}};
})();
