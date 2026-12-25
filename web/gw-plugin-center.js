/* ZEROGIS User-Mode Plugin Center & Ribbon Pinning Context Menu */
(()=>{
"use strict";
if(window.GWPluginCenter)return;

const state={
 open:false,
 loading:false,
 plugins:[],
 safeMode:false,
 userPluginsDir:"",
 filter:"all",
 search:"",
 confirmUninstallId:""
};

let scrimEl=null,dialogEl=null,ctxMenuEl=null;

function esc(s){
 return String(s??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
}

function toast(msg,isErr=false){
 window.GeoWorkspace?.toast?.(String(msg),Boolean(isErr));
}

async function apiJson(url,opts={}){
 if(window.GWSystem?.api){
  return window.GWSystem.api(url,opts);
 }
 const method=(opts.method||"GET").toUpperCase();
 const init={method,credentials:"same-origin",headers:{}};
 if(opts.data!==undefined){
  init.headers["Content-Type"]="application/json";
  init.body=JSON.stringify(opts.data);
 }
 const r=await fetch(url,init);
 const j=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(j.error||("HTTP "+r.status));
 return j;
}

function primaryCommandOf(plugin){
 const cmds=Array.isArray(plugin.commands)?plugin.commands:[];
 if(cmds.length&&cmds[0]?.id)return cmds[0].id;
 const ext=window.GWExtensions?.plugins?.find?.(x=>x.id===plugin.id);
 if(ext?.commands?.length)return ext.commands[0];
 return "";
}

function ribbonPathOf(plugin){
 const ribs=Array.isArray(plugin.ribbon)?plugin.ribbon:[];
 if(ribs.length)return ribs[0].tab+" › "+ribs[0].group;
 const ext=window.GWExtensions?.plugins?.find?.(x=>x.id===plugin.id);
 if(ext?.ribbon?.length)return ext.ribbon[0].tab+" › "+ext.ribbon[0].group;
 return "拓展 › "+(plugin.category||"扩展工具");
}

function ensureDom(){
 if(scrimEl)return;
 scrimEl=document.createElement("div");
 scrimEl.id="gw-plugin-center-scrim";
 scrimEl.className="gw-pc-scrim";
 scrimEl.hidden=true;
 scrimEl.innerHTML=`
  <div class="gw-pc-dialog" role="dialog" aria-modal="true" aria-label="插件中心">
   <div class="gw-pc-header">
    <div class="gw-pc-title-wrap">
     <h2 class="gw-pc-title">插件中心</h2>
     <span class="gw-pc-subtitle" id="gw-pc-stats">加载中...</span>
    </div>
    <div class="gw-pc-head-actions">
     <button type="button" class="gw-pc-btn is-primary" id="gw-pc-import-btn">导入 .gwplug</button>
     <button type="button" class="gw-pc-btn" id="gw-pc-reload-btn">热重载</button>
     <button type="button" class="gw-pc-close" id="gw-pc-close-btn" aria-label="关闭">×</button>
    </div>
   </div>
   <div class="gw-pc-toolbar">
    <div class="gw-pc-filters" id="gw-pc-filters"></div>
    <input type="search" class="gw-pc-search" id="gw-pc-search" placeholder="搜索插件名、分类或命令..." autocomplete="off"/>
   </div>
   <div class="gw-pc-body" id="gw-pc-body"></div>
   <div class="gw-pc-footer">
    <span id="gw-pc-footer-tip">支持拖入 .gwplug / .zip 热安装；右键 Ribbon 插件按钮可快捷钉选到顶栏</span>
    <span id="gw-pc-dir-hint"></span>
   </div>
   <div class="gw-pc-drop-overlay" id="gw-pc-drop-overlay" hidden>松开鼠标即可热安装插件包 (.gwplug / .zip)</div>
  </div>
 `;
 document.body.append(scrimEl);
 dialogEl=scrimEl.querySelector(".gw-pc-dialog");

 scrimEl.querySelector("#gw-pc-close-btn").addEventListener("click",close);
 scrimEl.querySelector("#gw-pc-import-btn").addEventListener("click",()=>void pickAndImportPlugin());
 scrimEl.querySelector("#gw-pc-reload-btn").addEventListener("click",handleHotReload);
 scrimEl.querySelector("#gw-pc-search").addEventListener("input",e=>{
  state.search=e.target.value||"";
  renderBody();
 });

 const dropOverlay=scrimEl.querySelector("#gw-pc-drop-overlay");
 let dragDepth=0;
 dialogEl.addEventListener("dragenter",e=>{e.preventDefault();dragDepth++;dropOverlay.hidden=false;});
 dialogEl.addEventListener("dragover",e=>{e.preventDefault();});
 dialogEl.addEventListener("dragleave",e=>{e.preventDefault();dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)dropOverlay.hidden=true;});
 dialogEl.addEventListener("drop",async e=>{
  e.preventDefault();dragDepth=0;dropOverlay.hidden=true;
  const f=e.dataTransfer?.files?.[0];
  if(f)await importPluginFile(f);
 });

 document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&state.open){close();}
 });
}

async function fetchRegistry(){
 state.loading=true;
 renderBody();
 try{
  const res=await apiJson("/api/plugins/registry?includeDisabled=1");
  state.plugins=Array.isArray(res?.plugins)?res.plugins:[];
  state.safeMode=Boolean(res?.safeMode);
  state.userPluginsDir=String(res?.userPluginsDir||"");
 }catch(err){
  toast("读取插件列表失败："+String(err?.message||err),true);
 }finally{
  state.loading=false;
  renderAll();
 }
}

function renderAll(){
 if(!scrimEl)return;
 const enabledCount=state.plugins.filter(p=>p.enabled).length;
 const statsEl=scrimEl.querySelector("#gw-pc-stats");
 statsEl.textContent=state.safeMode
  ?`安全模式 · 共 ${state.plugins.length} 个插件已暂停`
  :`已启用 ${enabledCount} / 共 ${state.plugins.length} · 支持热插拔`;
 const dirEl=scrimEl.querySelector("#gw-pc-dir-hint");
 if(dirEl)dirEl.textContent=state.userPluginsDir?"用户目录热发现已就绪":"";
 renderFilters();
 renderBody();
}

function renderFilters(){
 const host=scrimEl.querySelector("#gw-pc-filters");
 const cats=[...new Set(state.plugins.map(p=>String(p.category||"").trim()).filter(Boolean))];
 const pills=[
  {id:"all",label:"全部 ("+state.plugins.length+")"},
  {id:"enabled",label:"已启用"},
  {id:"disabled",label:"已停用"},
  {id:"pinned",label:"已钉选"},
  ...cats.map(c=>({id:"cat:"+c,label:c}))
 ];
 host.innerHTML=pills.map(p=>`<button type="button" class="gw-pc-pill ${state.filter===p.id?"is-active":""}" data-filter="${esc(p.id)}">${esc(p.label)}</button>`).join("");
 host.querySelectorAll("[data-filter]").forEach(btn=>{
  btn.addEventListener("click",()=>{
   state.filter=btn.dataset.filter;
   renderFilters();
   renderBody();
  });
 });
}

function filteredPlugins(){
 const q=state.search.trim().toLowerCase();
 return state.plugins.filter(p=>{
  const cmdId=primaryCommandOf(p);
  const pinned=cmdId?Boolean(window.GWExtensions?.isPinned?.(cmdId)):false;
  if(state.filter==="enabled"&&!p.enabled)return false;
  if(state.filter==="disabled"&&p.enabled)return false;
  if(state.filter==="pinned"&&!pinned)return false;
  if(state.filter.startsWith("cat:")&&String(p.category||"")!==state.filter.slice(4))return false;
  if(q){
   const hay=[p.name,p.id,p.category,p.description,ribbonPathOf(p),...(p.commands||[]).map(c=>c.title)].join(" ").toLowerCase();
   if(!hay.includes(q))return false;
  }
  return true;
 });
}

function renderBody(){
 const body=scrimEl.querySelector("#gw-pc-body");
 if(state.loading&&!state.plugins.length){
  body.innerHTML='<div class="gw-pc-empty">正在读取插件清单...</div>';
  return;
 }
 const items=filteredPlugins();
 if(!items.length){
  body.innerHTML=`<div class="gw-pc-empty">
   <div>${state.plugins.length?"没有符合筛选条件的插件":"当前尚未安装任何外置插件"}</div>
   <button type="button" class="gw-pc-btn is-primary" id="gw-pc-empty-import">导入 .gwplug 插件包</button>
  </div>`;
  body.querySelector("#gw-pc-empty-import")?.addEventListener("click",()=>void pickAndImportPlugin());
  return;
 }
 body.innerHTML='<div class="gw-pc-grid">'+items.map(p=>{
  const cmdId=primaryCommandOf(p);
  const isPinned=cmdId?Boolean(window.GWExtensions?.isPinned?.(cmdId)):false;
  const isUser=p.origin==="user";
  const isConfirming=state.confirmUninstallId===p.id;
  const statusBadge=p.circuitOpen
   ?'<span class="gw-pc-badge is-err">已熔断</span>'
   :(p.enabled?'<span class="gw-pc-badge is-ok">运行中</span>':'<span class="gw-pc-badge is-warn">已停用</span>');
  const originBadge=isUser
   ?'<span class="gw-pc-badge is-user">用户热装</span>'
   :'<span class="gw-pc-badge">内置</span>';
  const ribPath=ribbonPathOf(p);
  const cmdCount=(p.commands||[]).length||1;
  return `<article class="gw-pc-card ${p.enabled?"":"is-disabled"}" data-plugin-id="${esc(p.id)}">
   <div class="gw-pc-card-top">
    <div class="gw-pc-card-title-row">
     <span class="gw-pc-card-name">${esc(p.name||p.id)}</span>
     <span class="gw-pc-badge">v${esc(p.version||"1.0.0")}</span>
     ${originBadge}
     ${statusBadge}
    </div>
    <label class="gw-pc-switch" title="${p.enabled?"停用插件（实时卸载）":"启用插件（实时挂载）"}">
     <input type="checkbox" data-action="toggle" ${p.enabled?"checked":""}/>
     <span class="gw-pc-slider"></span>
    </label>
   </div>
   <p class="gw-pc-desc">${esc(p.description||"扩展业务插件")}</p>
   <div class="gw-pc-meta">
    <span class="gw-pc-chip" title="Ribbon 挂载位置">Ribbon: ${esc(ribPath)}</span>
    <span class="gw-pc-chip">命令: ${cmdCount}</span>
    ${p.hasBackend?'<span class="gw-pc-chip">含后端</span>':""}
    ${p.hasDeps?'<span class="gw-pc-chip">独立依赖</span>':""}
   </div>
   <div class="gw-pc-card-foot">
    <div class="gw-pc-card-acts">
     ${p.enabled&&cmdId&&!p.circuitOpen?`<button type="button" class="gw-pc-btn is-primary is-sm" data-action="launch" data-cmd="${esc(cmdId)}">打开</button>`:""}
     ${p.enabled&&cmdId?`<button type="button" class="gw-pc-btn is-sm" data-action="pin" data-cmd="${esc(cmdId)}">${isPinned?"取消钉选":"钉选到顶栏"}</button>`:""}
     ${p.circuitOpen?`<button type="button" class="gw-pc-btn is-sm" data-action="reset-circuit">重置熔断</button>`:""}
    </div>
    <div class="gw-pc-card-acts">
     ${isUser?(isConfirming
      ?`<button type="button" class="gw-pc-btn is-danger is-sm" data-action="uninstall-confirm">确认卸载</button><button type="button" class="gw-pc-btn is-sm" data-action="uninstall-cancel">取消</button>`
      :`<button type="button" class="gw-pc-btn is-danger is-sm" data-action="uninstall-ask">卸载</button>`):""}
    </div>
   </div>
  </article>`;
 }).join("")+'</div>';

 body.querySelectorAll(".gw-pc-card").forEach(card=>{
  const pid=card.dataset.pluginId;
  card.querySelector('[data-action="toggle"]')?.addEventListener("change",async e=>{
   const next=Boolean(e.target.checked);
   e.target.disabled=true;
   try{
    await apiJson("/api/plugins/toggle",{method:"POST",data:{pluginId:pid,enabled:next}});
    await window.GWPlugins?.reload?.();
    toast((next?"已启用并热挂载：":"已停用并热卸载：")+pid);
    await fetchRegistry();
   }catch(err){
    e.target.checked=!next;
    toast("切换插件状态失败："+String(err?.message||err),true);
   }finally{
    e.target.disabled=false;
   }
  });
  card.querySelector('[data-action="launch"]')?.addEventListener("click",e=>{
   const cmdId=e.currentTarget.dataset.cmd;
   close();
   if(cmdId)window.GWExtensions?.execute?.(cmdId);
  });
  card.querySelector('[data-action="pin"]')?.addEventListener("click",e=>{
   const cmdId=e.currentTarget.dataset.cmd;
   const pinnedNow=window.GWExtensions?.togglePin?.(cmdId);
   toast(pinnedNow?"已钉选到顶栏快捷区":"已从顶栏快捷区取消钉选");
   renderAll();
  });
  card.querySelector('[data-action="reset-circuit"]')?.addEventListener("click",async()=>{
   try{
    await apiJson("/api/plugins/reset-circuit",{method:"POST",data:{pluginId:pid}});
    await window.GWPlugins?.reload?.();
    toast("已重置熔断并重载插件");
    await fetchRegistry();
   }catch(err){toast("重置熔断失败："+String(err?.message||err),true);}
  });
  card.querySelector('[data-action="uninstall-ask"]')?.addEventListener("click",()=>{
   state.confirmUninstallId=pid;
   renderBody();
  });
  card.querySelector('[data-action="uninstall-cancel"]')?.addEventListener("click",()=>{
   state.confirmUninstallId="";
   renderBody();
  });
  card.querySelector('[data-action="uninstall-confirm"]')?.addEventListener("click",async()=>{
   state.confirmUninstallId="";
   try{
    await apiJson("/api/plugins/uninstall",{method:"POST",data:{pluginId:pid}});
    await window.GWPlugins?.reload?.();
    toast("已卸载用户插件："+pid);
    await fetchRegistry();
   }catch(err){toast("卸载失败："+String(err?.message||err),true);}
  });
 });
}

async function handleHotReload(){
 const btn=scrimEl?.querySelector("#gw-pc-reload-btn");
 if(btn)btn.disabled=true;
 try{
  await window.GWPlugins?.reload?.();
  toast("插件热重载完成");
  await fetchRegistry();
 }catch(err){
  toast("热重载失败："+String(err?.message||err),true);
 }finally{
  if(btn)btn.disabled=false;
 }
}

async function pickAndImportPlugin(){
 try{
  const picked=await window.GWUI?.pickLocalFile?.({
   title:"导入插件包 (.gwplug / .zip)",
   allowedExtensions:[".gwplug",".zip"],
   as:"dataUrl",
   maxBytes:25*1024*1024
  });
  if(!picked)return;
  const name=String(picked.name||picked.path||"plugin.gwplug").split(/[\\/]/).pop()||"plugin.gwplug";
  const b64=String(picked.dataUrl||picked.base64||"");
  if(!b64){toast("读取插件包内容为空",true);return;}
  const res=await apiJson("/api/plugins/import",{method:"POST",data:{filename:name,contentBase64:b64,overwrite:true}});
  await window.GWPlugins?.reload?.();
  const pname=res?.plugin?.name||res?.plugin?.id||name;
  toast("热安装成功并已挂载："+pname);
  await fetchRegistry();
 }catch(err){
  toast("导入插件失败："+String(err?.message||err),true);
 }
}

async function importPluginFile(file){
 const name=String(file.name||"plugin.gwplug");
 if(!/\.(gwplug|zip)$/i.test(name)){
  toast("仅支持导入 .gwplug 或 .zip 格式插件包",true);
  return;
 }
 try{
  const b64=await new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(String(reader.result||""));
   reader.onerror=()=>reject(Error("读取文件失败"));
   reader.readAsDataURL(file);
  });
  const res=await apiJson("/api/plugins/import",{method:"POST",data:{filename:name,contentBase64:b64,overwrite:true}});
  await window.GWPlugins?.reload?.();
  const pname=res?.plugin?.name||res?.plugin?.id||name;
  toast("热安装成功并已挂载："+pname);
  await fetchRegistry();
 }catch(err){
  toast("导入插件失败："+String(err?.message||err),true);
 }
}

function open(){
 ensureDom();
 state.open=true;
 state.confirmUninstallId="";
 scrimEl.hidden=false;
 fetchRegistry();
 requestAnimationFrame(()=>scrimEl.querySelector("#gw-pc-search")?.focus({preventScroll:true}));
}

function close(){
 if(!scrimEl)return;
 state.open=false;
 state.confirmUninstallId="";
 scrimEl.hidden=true;
}

function closeCtxMenu(){
 if(ctxMenuEl){ctxMenuEl.remove();ctxMenuEl=null;}
}

document.addEventListener("contextmenu",e=>{
 const btn=e.target?.closest?.("#ribbon-content .ribbon-action[data-command]");
 if(!btn)return;
 const cmdId=btn.dataset.command||"";
 const owner=window.GWExtensions?.getCommandOwner?.(cmdId);
 if(!owner||owner==="core")return;
 e.preventDefault();
 closeCtxMenu();
 const pinned=Boolean(window.GWExtensions?.isPinned?.(cmdId));
 ctxMenuEl=document.createElement("div");
 ctxMenuEl.className="gw-ribbon-ctx-menu";
 ctxMenuEl.setAttribute("role","menu");
 ctxMenuEl.innerHTML=`
  <button type="button" class="gw-ribbon-ctx-item" data-ctx="pin">${pinned?"取消顶栏钉选":"钉选到顶栏快捷区"}</button>
  <button type="button" class="gw-ribbon-ctx-item" data-ctx="center">打开插件中心</button>
 `;
 document.body.append(ctxMenuEl);
 const x=Math.min(e.clientX,window.innerWidth-192);
 const y=Math.min(e.clientY,window.innerHeight-96);
 ctxMenuEl.style.left=Math.max(8,x)+"px";
 ctxMenuEl.style.top=Math.max(8,y)+"px";
 ctxMenuEl.querySelector('[data-ctx="pin"]').addEventListener("click",()=>{
  const next=window.GWExtensions?.togglePin?.(cmdId);
  toast(next?"已钉选到顶栏快捷区":"已从顶栏快捷区取消钉选");
  closeCtxMenu();
 });
 ctxMenuEl.querySelector('[data-ctx="center"]').addEventListener("click",()=>{
  closeCtxMenu();
  open();
 });
});
document.addEventListener("click",e=>{if(ctxMenuEl&&!ctxMenuEl.contains(e.target))closeCtxMenu();});
document.addEventListener("keydown",e=>{if(e.key==="Escape")closeCtxMenu();});


function renderQuickBar(){
 const host=document.getElementById("gw-quick-plugins");
 if(!host)return;
 const list=window.GWExtensions?.getPinnedCommands?.()||[];
 if(!list.length){
  host.innerHTML="";
  host.hidden=true;
  return;
 }
 host.hidden=false;
 host.innerHTML=list.map(item=>`<button type="button" class="gw-qp-btn" data-qp-cmd="${esc(item.id)}" title="${esc(item.title)}（右键可取消顶栏钉选）">${esc(item.title)}</button>`).join("");
 host.querySelectorAll("[data-qp-cmd]").forEach(btn=>{
  btn.addEventListener("click",()=>{
   const id=btn.dataset.qpCmd;
   if(id)window.GWExtensions?.execute?.(id);
  });
  btn.addEventListener("contextmenu",e=>{
   e.preventDefault();
   const id=btn.dataset.qpCmd;
   if(!id)return;
   window.GWExtensions?.togglePin?.(id,false);
   toast("已从顶栏快捷区取消钉选");
  });
 });
}

document.addEventListener("gw:extensions-changed",renderQuickBar);
document.addEventListener("DOMContentLoaded",()=>{
 document.getElementById("gw-plugin-center-open")?.addEventListener("click",open);
 renderQuickBar();
});
if(document.readyState!=="loading"){
 document.getElementById("gw-plugin-center-open")?.addEventListener("click",open);
 renderQuickBar();
}

window.GWPluginCenter=Object.freeze({open,close,refresh:fetchRegistry,renderQuickBar});
})();
