/* GeoWorkspace file browser v0.5 - one consistent explorer-style UI for open/create/export.
   Filesystem operations are authenticated and verified by the local Python service.
*/
(()=>{
"use strict";
const $=id=>document.getElementById(id), esc=t=>String(t??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&quot;"}[c]));
const g=()=>window.GeoWorkspace, api=(path,opts)=>window.GWSystem.api(path,opts);
let dialog=null,requestSequence=0,current=null,selected=[],selectionLayer=null,history=[],index=-1,create=false,save=false,callback=null,lastFileIndex=-1,opening=false,importAttempt=0,allowedExtensions=null,maxFiles=0,partialBatch=false;
 const metadataCache=new Map();
const LAST_DIR_KEY="zerogis.filebrowser.lastDir";
let lastBrowseDir=(()=>{try{return sessionStorage.getItem(LAST_DIR_KEY)||"";}catch(_){return "";}})();
function rememberBrowseDir(dir){
 const v=String(dir||"").trim();
 if(!v)return;
 lastBrowseDir=v;
 try{sessionStorage.setItem(LAST_DIR_KEY,v);}catch(_){}
}
function sortTreeFolders(items){
 const PRIORITY=new Map([["desktop",0],["桌面",0],["documents",1],["downloads",2],["users",3]]);
 return [...items].sort((a,b)=>{
  const an=String(a.name||""),bn=String(b.name||"");
  const aDot=an.startsWith(".")||an.startsWith("$")?1:0;
  const bDot=bn.startsWith(".")||bn.startsWith("$")?1:0;
  if(aDot!==bDot)return aDot-bDot;
  const ap=PRIORITY.has(an.toLowerCase())?PRIORITY.get(an.toLowerCase()):99;
  const bp=PRIORITY.has(bn.toLowerCase())?PRIORITY.get(bn.toLowerCase()):99;
  if(ap!==bp)return ap-bp;
  return an.localeCompare(bn,"zh-CN",{sensitivity:"base"});
 });
}let metadataTicket=0,cancelLayerChoice=null,pathInputMode=false,pathOwnerDocument=null,pathSelectionApplied=false;
function normalizeExtensions(values){
 if(!Array.isArray(values)||!values.length)return null;
 const normalized=new Set(values.map(value=>String(value).trim().toLowerCase().replace(/^\./,"")).filter(Boolean));
 return normalized.size?normalized:null;
}
function extensionOf(value){
 const name=String(value?.name||value?.path||value||"").split(/[\\/]/).at(-1)||"";
 const dot=name.lastIndexOf(".");return dot<0?"":name.slice(dot+1).toLowerCase();
}
function fileAllowed(item){return Boolean(item?.folder)||!allowedExtensions||allowedExtensions.has(extensionOf(item));}
function allowedLabel(){return allowedExtensions?[...allowedExtensions].map(value=>"."+value).join(" / "):"";}
function parseInputPaths(text){
 const paths=[],seen=new Set();
 for(const line of String(text||"").split(/\r?\n/)){
  let path=line.trim();if(!path)continue;
  if(path.length>=2&&path.startsWith('"')&&path.endsWith('"'))path=path.slice(1,-1).trim();
  if(!/^[a-z]:[\\/]/i.test(path)||/[\x00-\x1f]/.test(path))throw Error("请逐行填写本机绝对路径；网络共享和服务地址不可用");
  const key=path.replace(/\//g,"\\").toLowerCase();
  if(!seen.has(key)){seen.add(key);paths.push(path);}
  if(paths.length>64)throw Error("每次最多添加 64 个数据源");
 }
 if(!paths.length)throw Error("请至少输入一个本机数据路径");
 return paths;
}
function close(){
 cancelLayerChoice?.();
 if(dialog){dialog.remove();dialog=null;}
 selected=[];allowedExtensions=null;requestSequence++;metadataTicket++;window.GWInteraction?.dialogClosed();
}
function node(name,path,depth=0,active=false){
 const b=document.createElement("button");b.className="gw-tree-node"+(active?" selected":"");b.style.paddingLeft=(12+depth*15)+"px";
 b.innerHTML='<span class="gw-tree-chevron">▸</span><span class="gw-tree-icon">▣</span><span class="gw-tree-label"></span>';
 b.querySelector(".gw-tree-label").textContent=name;
 b.title=path;b.onclick=()=>navigate(path);return b;
}
function breadcrumb(path){
 const parts=path.split(/[\\/]/).filter(Boolean);
 const area=$("gw-breadcrumb");area.replaceChildren();
 let acc=parts[0]&&parts[0].includes(":")?parts[0]+"\\":"/";
 parts.forEach((part,i)=>{
  if(i>0)acc+=part+"\\";
  const b=document.createElement("button");b.className="gw-crumb";b.textContent=part+(i===0?"":"");const pathHere=acc;b.onclick=()=>navigate(pathHere);area.append(b);
  if(i<parts.length-1){const span=document.createElement("span");span.textContent="›";area.append(span);}
 });
}
function row(item){
 const el=document.createElement("button");el.className="gw-explorer-row";el.dataset.file=item.path;el.type="button";
 const selectable=fileAllowed(item);
 if(!item.folder&&!selectable){el.disabled=true;el.setAttribute("aria-disabled","true");el.title="此入口仅支持 "+allowedLabel()+"；此文件不可选。";}
 const typ=item.folder?"目录":item.dataset?"GDB":item.type==="raster"?"栅格影像":(item.name.split(".").at(-1)||"数据").toUpperCase();
 el.innerHTML='<span class="gw-check" aria-hidden="true"></span><span class="gw-exp-icon">'+(item.folder?"📁":item.dataset?"▤":item.type==="raster"?"▧":"▤")+'</span><span class="gw-exp-name"></span><span class="gw-exp-type"></span><span class="gw-exp-size"></span>';
 el.querySelector(".gw-exp-name").textContent=item.name;el.querySelector(".gw-exp-type").textContent=typ;
 el.querySelector(".gw-exp-size").textContent=(v=>{if(v==null||!Number.isFinite(Number(v)))return "";const n=Number(v);return n<1024?n+" B":n<1048576?(n/1024).toFixed(1)+" KB":n<1073741824?(n/1048576).toFixed(1)+" MB":(n/1073741824).toFixed(2)+" GB";})(item.size);
 el.onclick=e=>{pathSelectionApplied=false;
  if(item.folder){selected=[];lastFileIndex=-1;refreshFileSelection();return;}
  if(!selectable)return;
  const paths=[...document.querySelectorAll(".gw-explorer-row[data-file]")].filter(n=>n.dataset.folder==="false"&&!n.disabled).map(n=>n.dataset.file);
  const position=paths.indexOf(item.path);
  if(e.detail>=2&&selected.includes(item.path))return;
   if(e.shiftKey&&lastFileIndex>=0){
   const a=Math.min(lastFileIndex,position),b=Math.max(lastFileIndex,position);
   selected=[...new Set([...selected,...paths.slice(a,b+1)])];
  }else if(e.ctrlKey||e.metaKey||e.target.closest(".gw-check")){
   if(selected.includes(item.path))selected=selected.filter(p=>p!==item.path);
   else selected.push(item.path);
   lastFileIndex=position;
  }else{selected=[item.path];lastFileIndex=position;}
   refreshFileSelection();
  
  
  
 };
 el.dataset.folder=String(item.folder);
  el.setAttribute("aria-pressed","false");
 el.ondblclick=()=>{
  if(item.folder){navigate(item.path);return;}
  if(!create&&selectable){
   pathSelectionApplied=false;
   selected=[item.path];
   refreshFileSelection();
   void openSelected();
  }
 };

 return el;
}
async function previewSourceDetails(){
 const ticket=++metadataTicket;
 if(!dialog||create||selected.length!==1)return;
 const path=selected[0],kind=dialog.querySelector("#gw-file-kind");
 if(!kind)return;
 if(/\.(zglayer|qlr|lyrx)$/i.test(path)){
  const lower=path.toLowerCase();
  kind.textContent=lower.endsWith(".qlr")?"外部图层定义 (.qlr)":lower.endsWith(".lyrx")?"外部图层文件 (.lyrx)":"ZEROGIS 图层文件 (.zglayer)";
  kind.title="使用保存的数据源引用、图层样式和可见比例设置添加图层";
  return;
 }
 try{
  let data=metadataCache.get(path);
  if(!data){
   data=await api("/api/catalog/describe",{method:"POST",data:{path}});
   metadataCache.set(path,data);
   if(metadataCache.size>40)metadataCache.delete(metadataCache.keys().next().value);
  }
  if(ticket!==metadataTicket||!dialog?.isConnected||selected.length!==1||selected[0]!==path)return;
  const count=data.layers?.length||0;
  const first=data.layers?.[0];
  const crs=first?.crs||data.crs;
  const epsg=crs?.authority==="EPSG"&&Number.isInteger(crs?.code)?"EPSG:"+crs.code:"坐标系待确认";
  kind.textContent=(data.driver||data.format||"GIS")+" · "+(data.datasetType==="raster"?"栅格影像":count+" 图层")+" · "+epsg;
  kind.title=(data.layers||[]).slice(0,6).map(l=>l.name+" ["+(l.geometry||"属性表")+"] "+
   (l.fields||[]).slice(0,12).map(f=>f.name).join("、")).join("\n");
 }catch(error){
  if(ticket!==metadataTicket||!dialog?.isConnected)return;
  kind.textContent="数据源元信息不可读";
  kind.title=String(error?.message||"元信息读取失败").slice(0,150);
 }
}
function refreshFileSelection(){
 if(!dialog)return;
 dialog.querySelectorAll(".gw-explorer-row").forEach(n=>{
  const active=selected.includes(n.dataset.file);
  n.classList.toggle("selected",active);
  n.setAttribute("aria-selected",String(active));n.setAttribute("aria-pressed",String(active));
 });
 const label=dialog.querySelector("#gw-file-name"),kind=dialog.querySelector("#gw-file-kind");
 if(label)label.textContent=!selected.length?"未选择文件":selected.length===1?selected[0].split(/[\\/]/).at(-1):"已勾选 "+selected.length+" 个数据源";
 if(kind)kind.textContent=!selected.length?"—":selected.length===1?"单个数据源":"多选";
 void previewSourceDetails();
 const btn=dialog.querySelector("#gw-select");if(btn&&!create)btn.disabled=!selected.length;
 const all=dialog.querySelector("#gw-all-files");
 if(all){
  const rows=[...dialog.querySelectorAll(".gw-explorer-row[data-folder='false']:not(:disabled)")].filter(n=>!n.hidden);
  all.textContent=rows.length>0&&rows.every(n=>selected.includes(n.dataset.file))?"取消全选":"全选";
  all.disabled=!rows.length||create;
 }
}
function render(list,updateHistory=true){
 if(!dialog)return;
 current=list;const path=list.path;
 $("gw-address").value=path;breadcrumb(path);
 const nav=$("gw-tree");nav.replaceChildren();
 rememberBrowseDir(path);
 const top=document.createElement("div");top.className="gw-tree-title";top.textContent="此电脑";nav.append(top);
 const fragments=path.split(/[\\/]/).filter(Boolean);
 const activeDrive=(fragments[0]&&fragments[0].includes(":"))?(fragments[0]+"\\").toLowerCase():"";
 const subFolders=sortTreeFolders(list.items.filter(x=>x.folder)).slice(0,500);
 const appendExpandedHierarchy=(baseDepth)=>{
  let accumulated=fragments[0]?.includes(":")?fragments[0]+"\\":"/";
  for(let i=1;i<fragments.length;i++){
   accumulated+=fragments[i]+"\\";
   nav.append(node(fragments[i],accumulated,Math.min(baseDepth+i-1,4),i===fragments.length-1));
  }
  const childDepth=Math.min(4,baseDepth+Math.max(0,fragments.length-1));
  for(const x of subFolders)nav.append(node(x.name,x.path,childDepth,false));
 };
 let expandedInDrive=false;
 list.drives.forEach(d=>{
  const isActiveDrive=d.toLowerCase()===activeDrive;
  nav.append(node(d,d,0,isActiveDrive&&fragments.length<=1));
  if(isActiveDrive){expandedInDrive=true;appendExpandedHierarchy(1);}
 });
 nav.append(node("本地示例数据目录",list.workspace,0,path.toLowerCase()===list.workspace.toLowerCase()));
 if(list.desktop)nav.append(node("桌面",list.desktop,0,path.toLowerCase()===list.desktop.toLowerCase()));
 if(!expandedInDrive){
  const sep=document.createElement("div");sep.className="gw-tree-title";sep.textContent="当前目录";nav.append(sep);
  appendExpandedHierarchy(0);
 }
 const body=$("gw-entries");body.replaceChildren();const flt=$("gw-exp-filter-input");if(flt)flt.value="";
 const files=list.items;
 if(!files.length)body.innerHTML='<div class="gw-empty-state">'+(allowedExtensions?'这个目录没有匹配格式（'+esc(allowedLabel())+'）的文件':'这个目录没有匹配的空间数据文件')+'</div>';
 files.forEach(it=>body.append(row(it)));
 $("gw-count").textContent=files.length+" 项"+(list.truncated?"（仅显示前 350 项）":"");
 $("gw-up").disabled=!list.parent||list.parent===list.path;
 $("gw-new-parent").textContent=create?(list.createAllowed?"当前目录允许创建":"仅项目 workspace 及子目录允许创建"):(allowedExtensions?"已按格式筛选，仅显示并允许选择："+allowedLabel():"Ctrl / Shift 多选，Ctrl+A 全选；双击文件打开；GDB/MDB/GPKG 可选择内部图层");
 $("gw-new-parent").classList.toggle("gw-error",create&&!list.createAllowed);
 $("gw-kind").disabled=!create||!list.createAllowed;
 $("gw-filename").disabled=!create||!list.createAllowed;
 $("gw-select").disabled=!create||(create&&!list.createAllowed);
 $("gw-save-form").hidden=!create;
 if(!pathSelectionApplied)selected=[];lastFileIndex=-1;selectionLayer=null;refreshFileSelection();
 if(updateHistory){
  history=history.slice(0,index+1);if(history.at(-1)!==path)history.push(path);index=history.length-1;
 }
 $("gw-back").disabled=index<=0;$("gw-next").disabled=index>=history.length-1;
}
async function navigate(path,update=true,silent=false){
 if(!dialog)return false;
 cancelLayerChoice?.();
 importAttempt++;opening=false;
 const request=++requestSequence;
  // A typed directory address is navigation ONLY, never a pending file-open.
  pathSelectionApplied=false;selected=[];lastFileIndex=-1;metadataTicket++;refreshFileSelection();
  const selectButton=dialog.querySelector("#gw-select");
  if(selectButton)selectButton.disabled=true;
 try{
  const extParam=allowedExtensions&&!create?"&exts="+encodeURIComponent([...allowedExtensions].map(e=>"."+e).join(",")):"";
  const result=await api("/api/fs/list?path="+encodeURIComponent(path||"")+extParam);
  if(request!==requestSequence||!dialog)return false;
  render(result,update);
  return true;
 }catch(ex){if(!silent)g()?.toast?.("目录浏览失败："+ex.message,true);return false;}
}
async function pickLayer(path,stale){
 const r=await api("/api/fs/layers?path="+encodeURIComponent(path));
 if(stale())return [];
 const rawNames=r.layers||[];
 if(!rawNames.length)throw Error("数据源没有可导入的图层");
 if(rawNames.length===1)return [rawNames[0].name];
 const isSpatial=it=>{const gm=String(it?.geometry||"").trim().toLowerCase();return Boolean(gm&&gm!=="none"&&gm!=="null"&&gm!=="unknown"&&!gm.includes("属性"));};
 const iconFor=it=>{
  if(!isSpatial(it))return {glyph:"▦",cls:"is-table",label:"属性表"};
  const gm=String(it.geometry||"").toLowerCase();
  if(gm.includes("point"))return {glyph:"●",cls:"is-point",label:"点"};
  if(gm.includes("line"))return {glyph:"╱",cls:"is-line",label:"线"};
  return {glyph:"▰",cls:"is-poly",label:"面"};
 };
 const normSrc=p=>String(p||"").trim().replace(/[\\/]+/g,"\\").toLowerCase();
 const curPathNorm=normSrc(path);
 const loadedSet=new Set((window.GeoWorkspace?.state?.layers||[]).filter(l=>normSrc(l.sourcePath||l.source?.path)===curPathNorm).map(l=>String(l.sourceLayer||l.name||"").trim().toLowerCase()));
 const spatialItems=rawNames.filter(isSpatial);
 const tableItems=rawNames.filter(it=>!isSpatial(it));
 const ordered=[...spatialItems,...tableItems];
 return await new Promise((resolve,reject)=>{
  const srcName=String(path||"").replace(/[\\/]+$/,"").split(/[\\/]/).pop()||"数据源";const dlg=document.createElement("div");dlg.className="gw-layer-chooser";
  const summaryMeta=srcName+' · 驱动 '+r.driver+' · 空间 '+spatialItems.length+' / 表 '+tableItems.length;
  dlg.innerHTML='<div class="gw-layer-inner"><header><div><strong>选择数据源中的图层或表</strong><small title="'+esc(path)+'">'+esc(summaryMeta)+'</small></div></header><div class="gw-layer-toolbar"><input id="gw-layer-filter" type="search" placeholder="筛选图层名或几何类型..." aria-label="筛选图层"><div class="gw-layer-quick">'+(spatialItems.length?'<button id="gw-layer-only-spatial" class="gw-layer-chip" type="button">仅选空间 ('+spatialItems.length+')</button>':'')+(tableItems.length?'<button id="gw-layer-only-table" class="gw-layer-chip" type="button">仅选属性表 ('+tableItems.length+')</button>':'')+'</div></div><div id="gw-layer-rows"></div><footer><span id="gw-layer-counter">已选 0 项</span><div class="gw-layer-footer-btns"><button id="gw-layer-all" class="gw-btn" type="button">全选</button><button id="gw-layer-cancel" class="gw-btn" type="button">取消</button><button id="gw-layer-ok" class="gw-btn gw-primary" type="button" disabled>导入选中图层</button></div></footer></div>';
  dialog.querySelector(".gw-explorer").append(dlg);
  const wrap=dlg.querySelector("#gw-layer-rows");
  let chosen=new Set(),anchor=-1;
  const visibleRowEls=()=>[...wrap.querySelectorAll(".gw-layer-row")].filter(el=>!el.hidden);
  function update(){
   wrap.querySelectorAll(".gw-layer-row").forEach(el=>{
    const active=chosen.has(el.dataset.layerName);
    el.classList.toggle("selected",active);
    el.setAttribute("aria-pressed",String(active));el.setAttribute("aria-selected",String(active));
   });
   let spCount=0,tbCount=0;
   ordered.forEach(it=>{if(chosen.has(it.name)){if(isSpatial(it))spCount++;else tbCount++;}});
   const parts=[];if(spCount)parts.push("空间 "+spCount);if(tbCount)parts.push("表 "+tbCount);
   dlg.querySelector("#gw-layer-counter").textContent="已选 "+chosen.size+" 项"+(parts.length?"（"+parts.join("，")+"）":"");
   const vis=visibleRowEls();
   const allVis=vis.length>0&&vis.every(el=>chosen.has(el.dataset.layerName));
   dlg.querySelector("#gw-layer-all").textContent=allVis?"取消全选":"全选";
   dlg.querySelector("#gw-layer-ok").disabled=!chosen.size;
  }
  function appendGroup(title,items,startIdx){
   if(!items.length)return;
   const head=document.createElement("div");head.className="gw-layer-group-head";
   head.textContent=title+" ("+items.length+")";
   wrap.append(head);
   items.forEach((it,offset)=>{
    const idx=startIdx+offset;
    const b=document.createElement("button");b.type="button";b.className="gw-layer-row";
    b.dataset.layerName=it.name;b.dataset.layerKind=isSpatial(it)?"spatial":"table";b.dataset.orderIndex=String(idx);
    b.setAttribute("aria-pressed","false");
    const ic=iconFor(it);
    const already=loadedSet.has(String(it.name||"").trim().toLowerCase());
    b.innerHTML='<span class="gw-check" aria-hidden="true"></span><span class="gw-layer-icon '+ic.cls+'" title="'+ic.label+'">'+ic.glyph+'</span><span class="gw-layer-name"></span>'+(already?'<span class="gw-layer-loaded-tag">已在地图</span>':'')+'<small></small>';
    b.querySelector(".gw-layer-name").textContent=it.name;
    b.querySelector("small").textContent=(it.geometry||"属性数据表")+(Number.isFinite(it.count)?" · "+it.count.toLocaleString()+" 条":"");
    b.onclick=e=>{
     const vis=visibleRowEls();
     const curVisIdx=vis.indexOf(b);
     if(e.shiftKey&&anchor>=0&&curVisIdx>=0){
      const a=Math.min(anchor,curVisIdx),z=Math.max(anchor,curVisIdx);
      for(let j=a;j<=z;j++)chosen.add(vis[j].dataset.layerName);
     }else{
      if(chosen.has(it.name))chosen.delete(it.name);else chosen.add(it.name);
      anchor=curVisIdx;
     }
     update();
    };
    wrap.append(b);
   });
  }
  appendGroup("矢量空间图层",spatialItems,0);
  appendGroup("属性数据表",tableItems,spatialItems.length);
  const lflt=dlg.querySelector("#gw-layer-filter");
  if(lflt){
   lflt.oninput=()=>{
    const q=(lflt.value||"").trim().toLowerCase();
    wrap.querySelectorAll(".gw-layer-row").forEach(rowEl=>{
     const nm=(rowEl.dataset.layerName||"").toLowerCase();
     const gm=(rowEl.querySelector("small")?.textContent||"").toLowerCase();
     rowEl.hidden=Boolean(q&&!nm.includes(q)&&!gm.includes(q));
    });
    wrap.querySelectorAll(".gw-layer-group-head").forEach(h=>{
     let next=h.nextElementSibling,anyVis=false;
     while(next&&!next.classList.contains("gw-layer-group-head")){
      if(next.classList.contains("gw-layer-row")&&!next.hidden){anyVis=true;break;}
      next=next.nextElementSibling;
     }
     h.hidden=!anyVis;
    });
    update();
   };
  }
  const btnSpatial=dlg.querySelector("#gw-layer-only-spatial");
  if(btnSpatial)btnSpatial.onclick=()=>{chosen=new Set(spatialItems.map(x=>x.name));update();};
  const btnTable=dlg.querySelector("#gw-layer-only-table");
  if(btnTable)btnTable.onclick=()=>{chosen=new Set(tableItems.map(x=>x.name));update();};
  dlg.querySelector("#gw-layer-all").onclick=()=>{
   const vis=visibleRowEls().map(x=>x.dataset.layerName);
   const allVis=vis.length>0&&vis.every(n=>chosen.has(n));
   if(allVis)vis.forEach(n=>chosen.delete(n)); else vis.forEach(n=>chosen.add(n));
   update();
  };
  const cancel=()=>{if(cancelLayerChoice===cancel)cancelLayerChoice=null;dlg.remove();reject(Error("取消图层选择"));};
  cancelLayerChoice=cancel;
  dlg.querySelector("#gw-layer-cancel").onclick=cancel;
  dlg.querySelector("#gw-layer-ok").onclick=()=>{
   if(stale())return cancel();
   if(!chosen.size)return g().toast("至少选择一个图层",true);
   const arr=ordered.map(x=>x.name).filter(x=>chosen.has(x));
   if(cancelLayerChoice===cancel)cancelLayerChoice=null;
   dlg.remove();resolve(arr);
  };
  update();
 });
}
async function openSelected(){
  if(pathInputMode&&(!pathOwnerDocument||pathOwnerDocument!==window.GWDocuments?.activeId))return g().toast("地图文档已切换，请重新打开路径导入",true);
  if(!selected.length)return g().toast("请先选择数据",true);
  if(maxFiles>0&&selected.length>maxFiles)return g().toast("当前工具每次最多选择 "+maxFiles+" 个文件",true);
  if(allowedExtensions&&selected.some(path=>!allowedExtensions.has(extensionOf(path))))
   return g().toast("当前入口仅支持 "+allowedLabel()+" 数据",true);
  if(opening)return;
  opening=true;
  const attempt=++importAttempt;
  const ownerDialog=dialog,ownerRequest=requestSequence;
  const ownerDocument=window.GWDocuments?.activeId;
  const paths=selected.slice(),tasks=[];
  const stale=()=>!dialog||dialog!==ownerDialog||requestSequence!==ownerRequest||attempt!==importAttempt||
    ownerDocument!==window.GWDocuments?.activeId;
  try{
   for(const path of paths){
    if(stale())return;
    const ext=path.split(".").at(-1).toLowerCase();
    const layers=["gdb","mdb","gpkg","sqlite","db"].includes(ext)?await pickLayer(path,stale):[null];
    if(stale())return;
    for(const layer of layers)tasks.push({path,layer});
   }
   // Everything must be prechecked before any mutation of the selected map.
   if(tasks.length>64)throw Error("每批最多添加 64 个内部图层，请减少选择");
   ownerDialog.hidden=true;
   await window.GWSystem.loadFiles(tasks,{callback,prepare:async w=>{
    const singleVerifiedContainer=!pathInputMode&&tasks.length>1&&new Set(tasks.map(t=>t.path)).size===1&&tasks.every(t=>Boolean(t.layer));
    if((tasks.length>1&&!singleVerifiedContainer)||pathInputMode){
     w.step("正在校验文件路径、格式与内部图层");
     const preview=await api("/api/fs/inspect-batch",{method:"POST",data:{sources:tasks}});
     if(stale())return false;
     if(!preview.ok){
      const message=preview.errors.slice(0,2).map(x=>x.message).join("；");
      g().toast("预检未通过 "+preview.errors.length+" 项："+message,true);
      const hint=ownerDialog.querySelector("#gw-new-parent");
      if(hint)hint.textContent="预检未通过："+message;
      if(!partialBatch||!preview.items?.length)return false;
      const valid=new Set(preview.items.map(item=>item.index));
      const ready=tasks.filter((_,index)=>valid.has(index));
      if(!ready.length)return false;
      tasks.splice(0,tasks.length,...ready);
      g().toast("跳过 "+preview.errors.length+" 个无效来源，继续其余 "+ready.length+" 项",true);
     }
    }
    if(stale())return false;
    close();
    return tasks;
   }});
  }catch(e){
   if(!String(e?.message||"").startsWith("取消"))g().toast(e.message,true);
  }finally{
   if(attempt===importAttempt)opening=false;
   if(dialog===ownerDialog&&ownerDialog.hidden){
    if(ownerDocument!==window.GWDocuments?.activeId)close();
    else{ownerDialog.hidden=false;ownerDialog.querySelector("#gw-select")?.focus?.();}
   }
  }
}
async function submit(){
 if(!create)return openSelected();
 const name=$("gw-filename").value.trim(),kind=$("gw-kind").value;
 if(!name)return g().toast("请输入文件名",true);
 const parent=current?.path;if(!current?.createAllowed)return g().toast("不能在该目录创建文件",true);
  let endpoint="/api/fs/create",data={parent,name,kind};
  if(save){
   const active=g()?.state?.layer;
   if(!active){g()?.toast?.("请先在图层树选中需要导出的图层",true);return;}
   if(!["point","line","polygon"].includes(active.kind)){
    g()?.toast?.("本轮仅支持矢量图层导出",true);return;
   }
   if(active.sourcePath){
    // The exclusive workspace export streams ONE layer from GDAL. No
    // browser-side geometry serialization or source file mutation.
    endpoint="/api/fs/export";
    data={parent,name,path:active.sourcePath,layer:active.sourceLayer||null};
   }else{
    if(!Array.isArray(active.features)){
     g()?.toast?.("当前图层没有可导出的要素",true);return;
    }
    endpoint="/api/fs/save";
    data={parent,name,content:{type:"FeatureCollection",features:active.features}};
   }
  }
 try{
  await window.GWSystem.blocking(save?"正在导出 GIS 数据":"正在创建本地文件","bar",async w=>{
   // Stage values represent successful completed phases only.
   w.step("核验文件名称与目标目录",0);
   const result=await api(endpoint,{method:"POST",data});
   w.step("写入成功",100);
   g().toast((save?"导出成功：":"创建成功：")+result.name);
  });
  close();
 }catch(_){}
}
function open(opts={}){
 if(!g()?.state?.csrf)return;
 close();
 create=!!opts.create;save=opts.type==="save";callback=opts.callback||null;partialBatch=opts.partialBatch===true;allowedExtensions=normalizeExtensions(opts.allowedExtensions);maxFiles=Number.isInteger(opts.maxFiles)&&opts.maxFiles>0?Math.min(64,opts.maxFiles):0;opening=false;importAttempt++;
 const owner=opts.command || (save?"export":create?"createfile":"openfile");
 pathInputMode=owner==="gis.ref-map.g3-a4"&&!create;
 pathOwnerDocument=pathInputMode?window.GWDocuments?.activeId:null;pathSelectionApplied=false;
 const el=document.createElement("div");el.className="gw-backdrop";
 el.innerHTML='<section class="gw-dialog gw-explorer" role="dialog" aria-label="GIS 本地文件管理" aria-modal="true">'+
 '<header class="gw-dialog-head"><div><span class="gw-mini-label">GEOWORKSPACE / LOCAL DATA EXPLORER</span><h3>'+(save?"保存 GIS 空间数据":create?"新建 GIS 空间数据":"添加本地 GIS 空间数据")+'</h3></div><button type="button" class="gw-x" id="gw-close" aria-label="关闭">✕</button></header>'+
 '<main class="gw-exp-main"><aside class="gw-exp-tree"><div class="gw-tree-head">文件目录</div><div id="gw-tree"></div></aside>'+
 '<section class="gw-exp-content"><div class="gw-exp-toolbar"><button id="gw-back" title="后退">‹</button><button id="gw-next" title="前进">›</button><button id="gw-up" title="上级">↑</button>'+
 '<div id="gw-breadcrumb" class="gw-breadcrumb"></div></div><div class="gw-exp-address"><span>路径</span><input id="gw-address" aria-label="当前目录路径，回车导航" placeholder="输入本机目录路径后按 Enter"></div>'+
 (pathInputMode?'<div class="gw-path-controls"><div class="gw-path-head"><div class="gw-path-title-group"><label for="gw-path-input">批量添加路径</label><span class="gw-path-badge">每行一个 · 最多 64 条</span></div><div class="gw-path-actions"><button id="gw-path-clear" class="gw-btn" type="button">清空</button><button id="gw-path-apply" class="gw-btn gw-primary" type="button">确认路径</button></div></div><textarea id="gw-path-input" rows="3" aria-label="本机数据路径" placeholder="每行粘贴一个本机完整路径，例如：&#10;D:\\data\\roads.shp&#10;D:\\data\\demo.gdb"></textarea><small class="gw-path-hint">支持 GeoJSON / SHP / TIF 及 .gdb / .gpkg 容器，确认后可继续选择内部图层。</small></div>':'')+
 '<div class="gw-exp-filter"><div class="gw-filter-name"><button id="gw-all-files" class="gw-btn gw-select-all" type="button">全选</button><strong>名称</strong><input id="gw-exp-filter-input" type="search" placeholder="筛选当前目录..." aria-label="筛选当前目录" style="margin-left:8px;max-width:190px;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--gw-line,#cbd8e4);background:var(--gw-input,#f8fafc);color:var(--gw-text,#24394e);font-size:12px;"></div><span>数据类型</span><span>大小</span></div><div id="gw-entries" class="gw-exp-entries"></div>'+
 '<div class="gw-exp-status"><span id="gw-count"></span><span id="gw-new-parent"></span></div>'+
 '<div class="gw-selected"><span id="gw-file-name">未选择文件</span><span id="gw-file-kind">—</span></div>'+
 '<div id="gw-save-form" class="gw-create-controls" hidden><label>创建类型 <select id="gw-kind"><option value="geojson">GeoJSON 空空间数据</option><option value="folder">文件夹</option></select></label><label>文件名 <input id="gw-filename" maxlength="100" placeholder="例如：项目.geojson"></label></div></section></main>'+
 '<footer class="gw-dialog-foot"><button id="gw-cancel" class="gw-btn">取消</button><button id="gw-select" class="gw-btn gw-primary">'+(save?"保存数据":create?"创建":"打开所选数据")+'</button></footer></section>';
 document.body.append(el);dialog=el;
 el.querySelector("#gw-close").onclick=el.querySelector("#gw-cancel").onclick=close;
 // Explicit scroll routing: embedded WebView2 must scroll the hovered explorer pane.
 el.addEventListener("wheel",e=>{
  const pane=e.target.closest("#gw-tree,#gw-entries,.gw-layer-inner");
  if(!pane||pane.scrollHeight<=pane.clientHeight+1)return;
  const previous=pane.scrollTop;
  pane.scrollTop+=e.deltaY;
  if(pane.scrollTop!==previous){e.preventDefault();e.stopPropagation();}
 },{passive:false});
 $("gw-up").onclick=()=>navigate(current?.parent);
 $("gw-back").onclick=()=>{if(index>0){index--;navigate(history[index],false);}};
 $("gw-next").onclick=()=>{if(index<history.length-1){index++;navigate(history[index],false);}};
 $("gw-address").onkeydown=e=>{if(e.key==="Enter"){
    e.preventDefault();e.stopPropagation();
    navigate(e.target.value);
   }};
 if(pathInputMode){
  const input=$("gw-path-input");
  input.oninput=()=>{cancelLayerChoice?.();importAttempt++;opening=false;metadataTicket++;pathSelectionApplied=false;selected=[];refreshFileSelection();};
  const clearBtn=$("gw-path-clear");
  if(clearBtn)clearBtn.onclick=()=>{input.value="";cancelLayerChoice?.();importAttempt++;opening=false;metadataTicket++;pathSelectionApplied=false;selected=[];refreshFileSelection();input.focus();};
  $("gw-path-apply").onclick=()=>{
   try{
    cancelLayerChoice?.();importAttempt++;opening=false;pathSelectionApplied=false;
    selected=parseInputPaths(input.value);pathSelectionApplied=true;lastFileIndex=-1;refreshFileSelection();
    g().toast("已选择 "+selected.length+" 个路径；打开前将检查数据源");
   }catch(error){selected=[];refreshFileSelection();g().toast(error.message,true);}
  };
 }
 const expFilter=$("gw-exp-filter-input");
 if(expFilter){
  expFilter.oninput=()=>{
   const q=(expFilter.value||"").trim().toLowerCase();
   let shown=0;
   dialog.querySelectorAll(".gw-explorer-row").forEach(r=>{
    const name=(r.querySelector(".gw-exp-name")?.textContent||"").toLowerCase();
    const typ=(r.querySelector(".gw-exp-type")?.textContent||"").toLowerCase();
    const ok=!q||name.includes(q)||typ.includes(q);
    r.hidden=!ok;
    if(ok)shown++;
   });
   if(current)$("gw-count").textContent=(q?"匹配 "+shown+" / ":"")+current.items.length+" 项"+(current.truncated?"（仅显示前 350 项）":"");
   refreshFileSelection();
  };
 }
 $("gw-select").onclick=submit;
 $("gw-all-files").onclick=()=>{pathSelectionApplied=false;
  const rows=[...dialog.querySelectorAll(".gw-explorer-row[data-folder='false']:not(:disabled)")].filter(n=>!n.hidden);
  const all=rows.length>0&&rows.every(n=>selected.includes(n.dataset.file));
  selected=all?[]:rows.map(n=>n.dataset.file);
  lastFileIndex=rows.length-1;refreshFileSelection();
 };
 if(save){$("gw-kind").value="geojson";$("gw-filename").value="空间成果.geojson";$("gw-kind").disabled=true;}
 window.GWInteraction?.dialogOpened(owner);
 const startDir=(!create&&!save)?(opts?.initialPath||lastBrowseDir||""):(opts?.initialPath||"");
 if(startDir){
  void navigate(startDir,true,true).then(ok=>{
   if(!ok&&dialog){lastBrowseDir="";try{sessionStorage.removeItem(LAST_DIR_KEY);}catch(_){}void navigate("",true);}
  });
 }else{void navigate("",true);}
}
document.addEventListener("keydown",e=>{
 if(!dialog||dialog.hidden)return;
 if(!create&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="a"&&!["INPUT","TEXTAREA"].includes(document.activeElement?.tagName)){
  e.preventDefault();
  const rows=[...dialog.querySelectorAll(".gw-explorer-row[data-folder='false']:not(:disabled)")].filter(n=>!n.hidden);
  pathSelectionApplied=false;selected=rows.map(n=>n.dataset.file);lastFileIndex=rows.length-1;
  refreshFileSelection();return;
 }
 if(e.key!=="Escape")return;
 const chooser=dialog.querySelector(".gw-layer-chooser");
 if(chooser)chooser.querySelector("#gw-layer-cancel")?.click();else close();
});
window.GWFileBrowser={open,close,get isOpen(){return !!dialog?.isConnected;}};
})();
