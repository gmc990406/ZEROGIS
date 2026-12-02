/* One read-only view of Python-owned global diagnostics. No new observer/writer. */
(()=>{
"use strict";
if(window.GWDiagnosticsPanel)return; // Only one visual adapter, never another monitor.
const el=id=>document.getElementById(id);
const modal=document.createElement("section");
modal.id="gw-diag-overlay";modal.className="gw-diag-overlay";modal.hidden=true;
modal.innerHTML=[
"<div class='gw-diag-window' role='dialog' aria-modal='true' aria-labelledby='gw-diag-title'>",
"<header class='gw-diag-head'><div class='gw-diag-brand'><span class='gw-diag-symbol'>◉</span><div><span class='gw-mini-label'>GEOWORKSPACE / OBSERVABILITY</span><h2 id='gw-diag-title'>系统诊断中心</h2><p>统一心跳监测 · 全局日志 · 故障追溯</p></div></div>",
"<div class='gw-diag-head-actions'><span id='gw-diag-connection'>连接中</span><button type='button' class='gw-btn' id='gw-diag-refresh'>↻ 刷新</button><button type='button' class='gw-x' id='gw-diag-close' aria-label='关闭诊断中心'>×</button></div></header>",
"<div class='gw-diag-metrics'>",
"<div class='gw-diag-metric'><span>运行监测</span><strong id='gw-diag-health-count'>--</strong><small>界面、服务和日志</small></div>",
"<div class='gw-diag-metric'><span>异常事件</span><strong id='gw-diag-incident-count'>--</strong><small>本次启动累计</small></div>",
"<div class='gw-diag-metric'><span>日志事件</span><strong id='gw-diag-event-count'>--</strong><small>本次启动累计</small></div>",
"<div class='gw-diag-metric'><span>拦截越权</span><strong id='gw-diag-rejected-count'>--</strong><small>全局范围白名单</small></div>",
"</div><div class='gw-diag-body'><aside class='gw-diag-side'>",
"<div class='gw-diag-section'><b>实时监测</b><small>心跳 750ms / 超时 5s</small></div>",
"<div id='gw-diag-services' class='gw-diag-services'>正在获取监测状态…</div>",
"<div class='gw-diag-runtime' id='gw-diag-runtime'>GDAL 调度池：等待数据…</div>",
"<div class='gw-diag-runtime' id='gw-diag-render-perf'>渲染性能：采样中…</div>",
"<div class='gw-diag-separator'></div><div class='gw-diag-section'><b>授权监测范围</b><small>只读白名单</small></div>",
"<div id='gw-diag-scopes' class='gw-diag-scopes'></div>",
"<div class='gw-diag-separator'></div><div class='gw-diag-section'><b>日志存储</b><small>EXE / logs</small></div>",
"<div class='gw-diag-log-path' id='gw-diag-log-path'>--</div>",
"<button type='button' class='gw-btn gw-diag-copy-path' id='gw-diag-copy-path'>复制日志目录</button>",
"<p class='gw-diag-advice'>所有日志均来自唯一的 Python 诊断中心，当前界面不允许添加监测器或日志通道。</p>",
"</aside><main class='gw-diag-main'>",
"<div class='gw-diag-main-head'><div><b>事件日志</b><small>查看已经落盘的原始结构化诊断事件</small></div>",
"<label><input id='gw-diag-auto' type='checkbox' checked> 自动刷新</label></div>",
"<form class='gw-diag-filters' id='gw-diag-filters'>",
"<label>日期 (UTC)<input id='gw-diag-day' type='date'></label>",
"<label>级别<select id='gw-diag-level'><option value=''>全部</option><option value='CRITICAL'>严重</option><option value='ERROR'>错误</option><option value='WARNING'>警告</option><option value='INFO'>信息</option><option value='DEBUG'>调试</option></select></label>",
"<label>模块<select id='gw-diag-component'><option value=''>全部模块</option></select></label>",
"<label class='gw-diag-search'>关键字<input id='gw-diag-search' type='search' maxlength='120' placeholder='代码 / 说明 / 关联信息'></label>",
"<button type='submit' class='gw-btn gw-primary'>查询</button></form>",
"<div class='gw-diag-table-wrap' tabindex='0'><table class='gw-diag-table'><thead><tr><th>时间</th><th>级别</th><th>来源模块</th><th>事件代码</th><th>描述</th></tr></thead>",
"<tbody id='gw-diag-rows'><tr><td colspan='5' class='gw-diag-empty'>正在读取日志…</td></tr></tbody></table></div>",
"<div class='gw-diag-pager'><span id='gw-diag-page-label'>暂无记录</span><div class='gw-diag-page-buttons'>",
"<button type='button' class='gw-btn' id='gw-diag-prev' disabled>上一页</button>",
"<span id='gw-diag-page-number'>第 1 页</span><button type='button' class='gw-btn' id='gw-diag-next' disabled>下一页</button></div>",
"<button type='button' class='gw-btn' id='gw-diag-export'>导出当日日志</button></div>",
"<section class='gw-diag-detail'><div><b>事件详情</b><small>选择日志记录查看完整内容</small></div>",
"<pre id='gw-diag-detail-json'>尚未选择事件</pre><button type='button' class='gw-btn' id='gw-diag-copy-event' disabled>复制详情</button></section>",
"</main></div><footer class='gw-diag-foot'><span id='gw-diag-footer'>所有数据来自现有全局诊断中心 · 只读查询</span>",
"<span>UTC 日期归档 · 保存 30 天</span></footer></div>"
].join("");
document.body.append(modal);
const state={open:false,timer:null,request:0,page:1,size:50,selected:null,status:null,logs:null,focus:null,signature:null,perfRaf:0,perfLast:0,perfFrames:[],perfPainted:0,gpuLabel:""};
function detectGpuLabel(){
 if(state.gpuLabel)return state.gpuLabel;
 try{
  const canvas=window.GeoWorkspace?.state?.map?.raw?.getCanvas?.()||document.createElement("canvas");
  const gl=canvas.getContext("webgl2")||canvas.getContext("webgl");
  if(!gl){state.gpuLabel="WebGL 不可用";return state.gpuLabel;}
  const dbg=gl.getExtension("WEBGL_debug_renderer_info");
  const raw=String((dbg?gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER))||"未知渲染器");
  const soft=/swiftshader|llvmpipe|software|basic render/i.test(raw);
  const shortName=raw.replace(/^ANGLE\s*\([^,]+,\s*/i,"").replace(/\s*\(0x[0-9a-f]+\).*$/i,"").slice(0,48);
  state.gpuLabel=(soft?"软件渲染 ":"硬件 WebGL ")+shortName;
 }catch(_){state.gpuLabel="WebGL 探测受限";}
 return state.gpuLabel;
}
function stopPerfProbe(){
 if(state.perfRaf){cancelAnimationFrame(state.perfRaf);state.perfRaf=0;}
 state.perfLast=0;state.perfFrames.length=0;
}
function startPerfProbe(){
 stopPerfProbe();
 const gpu=detectGpuLabel();
 put("gw-diag-render-perf","渲染性能 · 采样中… · "+gpu);
 const tick=now=>{
  if(!state.open){state.perfRaf=0;return;}
  if(state.perfLast){
   const dt=now-state.perfLast;
   if(dt>0&&dt<500){
    state.perfFrames.push(dt);
    if(state.perfFrames.length>90)state.perfFrames.shift();
   }
  }
  state.perfLast=now;
  if(state.perfFrames.length>=10&&(now-state.perfPainted>=500)){
   state.perfPainted=now;
   const sorted=[...state.perfFrames].sort((a,b)=>a-b);
   const avg=sorted.reduce((s,v)=>s+v,0)/sorted.length;
   const p95=sorted[Math.min(sorted.length-1,Math.floor(sorted.length*0.95))];
   const fps=avg>0?1000/avg:0;
   const capNote=fps<35?"（低刷/远控受限）":fps<65?"（60Hz VSync 档）":fps>=88?"（高刷达标）":"（高刷偏低）";
   put("gw-diag-render-perf","渲染性能 · "+fps.toFixed(1)+" FPS"+capNote+" · p95 "+p95.toFixed(1)+"ms · 目标 ≥90fps · "+gpu);
  }
  state.perfRaf=requestAnimationFrame(tick);
 };
 state.perfRaf=requestAnimationFrame(tick);
}
const pretty=v=>Number(v||0).toLocaleString("zh-CN");
const moduleNames=Object.freeze({
 "diagnostics.core":"诊断核心","python.api":"Python 服务","python.gdal":"GDAL 数据处理",
 "python.tasks":"后台任务","desktop.ui":"桌面主线程","desktop.process":"桌面进程",
 "web.ui":"网页界面","web.gis":"GIS 地图控件"
});
const moduleLabel=v=>moduleNames[v]||"未知模块";
const today=()=>new Date().toISOString().slice(0,10);
const put=(id,v)=>{if(el(id))el(id).textContent=String(v??"--");};
async function api(path){
 const response=await fetch(path,{credentials:"same-origin",headers:{"Accept":"application/json"}});
 if(!response.ok){let msg="查询失败 HTTP "+response.status;
  try{msg=(await response.json()).error||msg;}catch(_){}
  throw Error(msg);
 }
 return response.json();
}
function serviceRow(name,description,stateCode,age){
 const row=document.createElement("div");row.className="gw-diag-service";
 const dot=document.createElement("span");dot.className="gw-diag-dot "+stateCode;
 const label=document.createElement("div");
 const bold=document.createElement("b");bold.textContent=name;
 const subtitle=document.createElement("small");subtitle.textContent=description;
 label.append(bold,subtitle);
 const stateLabel=document.createElement("span");stateLabel.className="gw-diag-state";
 const names={healthy:"正常",paused:"已暂停",stalled:"心跳超时",unavailable:"未接入",online:"运行中",ready:"正常",degraded:"不可写"};
 stateLabel.textContent=names[stateCode]||"未知";
 if(age!=null)stateLabel.title="距离上次心跳 "+age+" 秒";
 row.append(dot,label,stateLabel);return row;
}
function showStatus(snapshot){
 state.status=snapshot;
 put("gw-diag-incident-count",pretty(snapshot.incidents));
 put("gw-diag-event-count",pretty(snapshot.events));
 put("gw-diag-rejected-count",pretty(snapshot.rejected));
 put("gw-diag-log-path",snapshot.logDirectory||"尚未获取日志目录");
 el("gw-diag-copy-path").disabled=!snapshot.logDirectory;
 put("gw-diag-connection","Python 服务已连接");
 el("gw-diag-connection").dataset.state="online";
 const list=el("gw-diag-services");list.replaceChildren();
 let healthy=0;
 const candidates=[["desktop.ui","WPF 主窗口","Dispatcher 主线程"],
   ["web.ui","WebView2 页面","浏览器事件循环"],
   ["web.gis","GIS 地图引擎","MapLibre / 渲染与交互"],
   ["python.api","Python 服务","本地 API 与看门狗"],
   ["python.gdal","GDAL / C++ 内核","空间索引与要素引擎"],
   ["python.tasks","后台任务中心","异步任务调度"],
   ["diagnostics.core","日志存储","多卷日志写入器"]];
 candidates.forEach(([component,title,subtitle])=>{
  let code="unavailable",age=null;
  if(component==="diagnostics.core")code=snapshot.storageReady?"ready":"degraded";
  else if(snapshot.heartbeats?.[component]){
   code=snapshot.heartbeats[component].status;
   age=snapshot.heartbeats[component].ageSeconds;
  }else if(component==="python.api"){
   code="online";
  }
  if(["healthy","online","ready"].includes(code))healthy++;
  list.append(serviceRow(title,subtitle,code,age));
 });
 put("gw-diag-health-count",healthy+" / "+candidates.length);
  const pool=snapshot.gdalPool;
  if(pool)put("gw-diag-runtime","GDAL 调度池 · 地图 "+pool.activeViewport+"/"+pool.viewportCapacity+
   "，后台 "+(pool.activeBackground??0)+"/"+(pool.backgroundCapacity??0)+
   "，任务总占用 "+pool.active+"/"+pool.totalCapacity+
   "，属性等待 "+pool.waitingInteractive+"，地图等待 "+pool.waitingViewport+
   "，后台等待 "+(pool.waitingBackground??0));
 const names=(snapshot.registered||[]).join(",");
 if(el("gw-diag-scopes").dataset.names!==names){
  const scope=el("gw-diag-scopes");scope.replaceChildren();
  (snapshot.registered||[]).forEach(name=>{
   const tag=document.createElement("span");tag.textContent=moduleLabel(name);tag.title=name;scope.append(tag);
  });
  scope.dataset.names=names;
  const select=el("gw-diag-component"),current=select.value;select.replaceChildren(new Option("全部模块",""));
  (snapshot.registered||[]).forEach(name=>select.add(new Option(moduleLabel(name),name)));
  select.value=current;
 }
}
function showDetail(event,row){
 state.selected=event;
 el("gw-diag-rows").querySelectorAll("tr").forEach(r=>r.classList.toggle("selected",r===row));
 put("gw-diag-detail-json",JSON.stringify(event,null,2));
 el("gw-diag-copy-event").disabled=false;
}
function showLogs(logs){
 state.logs=logs;
 const body=el("gw-diag-rows"),previousScroll=body.closest(".gw-diag-table-wrap")?.scrollTop||0;
 body.replaceChildren();
 if(!logs.items?.length){
  const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;
  td.className="gw-diag-empty";td.textContent="该日期和筛选条件下暂无日志";
  tr.append(td);body.append(tr);
 }
 (logs.items||[]).forEach(event=>{
  const tr=document.createElement("tr");tr.tabIndex=0;tr.title="查看事件详情";
  if(state.selected?.at===event.at&&state.selected?.code===event.code&&state.selected?.run===event.run)tr.classList.add("selected");
  const date=new Date(event.at);
  const values=[Number.isNaN(date.getTime())?event.at:date.toLocaleString("zh-CN",{hour12:false}),
   event.level,moduleLabel(event.component),event.code,event.message];
  values.forEach((value,i)=>{
   const td=document.createElement("td");
   if(i===1){const chip=document.createElement("span");chip.className="gw-diag-level level-"+String(value).toLowerCase();
    chip.textContent=value;td.append(chip);
   }else{td.textContent=String(value??"");td.title=String(value??"");}
   tr.append(td);
  });
  const onSelect=()=>showDetail(event,tr);
  tr.addEventListener("click",onSelect);
  tr.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();onSelect();}});
  body.append(tr);
 });
 if(previousScroll)body.closest(".gw-diag-table-wrap")?.scrollTo({top:previousScroll});
 const total=Number(logs.total)||0;
 const from=logs.items.length?(state.page-1)*state.size+1:0;
 const to=from+(logs.items.length?logs.items.length-1:0);
 put("gw-diag-page-label","显示 "+pretty(from)+"–"+pretty(to)+" / "+pretty(total)+" 条");
 put("gw-diag-page-number","第 "+state.page+" / "+Math.max(1,Math.ceil(total/state.size))+" 页");
 el("gw-diag-prev").disabled=state.page<=1;
 el("gw-diag-next").disabled=!logs.hasMore;
 el("gw-diag-export").disabled=!(logs.days||[]).includes(el("gw-diag-day").value);
 if(!state.selected){put("gw-diag-detail-json","尚未选择事件");el("gw-diag-copy-event").disabled=true;}
}
function params(){
 const query=new URLSearchParams({date:el("gw-diag-day").value||today(),page:String(state.page),size:String(state.size)});
 const level=el("gw-diag-level").value,component=el("gw-diag-component").value,search=el("gw-diag-search").value.trim();
 if(level)query.set("level",level);
 if(component)query.set("component",component);
 if(search)query.set("search",search);
 return query;
}
async function refresh(){
 if(!state.open)return;
 const id=++state.request;
 try{
  const [status,logs]=await Promise.all([api("/api/diagnostics/status"),
    api("/api/diagnostics/logs?"+params())]);
  if(!state.open||id!==state.request)return;
  showStatus(status);
  const signature=JSON.stringify([params().toString(),logs.total,(logs.items||[]).map(x=>[x.at,x.code,x.component,x.run])]);
  if(signature!==state.signature){state.signature=signature;showLogs(logs);}else state.logs=logs;
  put("gw-diag-footer","当前日志目录："+(status.logDirectory||"未知")+" · 文件按 UTC 日期保存");
 }catch(error){
  if(!state.open||id!==state.request)return;
  el("gw-diag-connection").textContent="诊断中心暂不可用";
  el("gw-diag-connection").dataset.state="offline";
  const body=el("gw-diag-rows");body.replaceChildren();
  const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;td.className="gw-diag-empty";td.textContent=error.message;
  tr.append(td);body.append(tr);
 }
}
function newQuery(){state.page=1;state.selected=null;state.signature=null;void refresh();}
function startAuto(){
 clearInterval(state.timer);state.timer=null;
 if(state.open&&el("gw-diag-auto").checked)state.timer=setInterval(()=>void refresh(),3500);
}
function open(){
 if(state.open)return;
 state.open=true;state.focus=document.activeElement;modal.hidden=false;
 if(!el("gw-diag-day").value)el("gw-diag-day").value=today();
 el("gw-diag-close").focus({preventScroll:true});
 window.GWDiagnostics?.emit("web.ui","INFO","DIAGNOSTICS_VIEW_OPEN","打开系统诊断中心");
 startPerfProbe();startAuto();void refresh();
}
function close(){
 if(!state.open)return;
 state.open=false;state.request++;clearInterval(state.timer);state.timer=null;stopPerfProbe();modal.hidden=true;
 state.focus?.focus?.({preventScroll:true});
}
async function copyValue(value){
 try{await navigator.clipboard.writeText(value);put("gw-diag-footer","已复制到剪贴板");}
 catch(_){put("gw-diag-footer","无法自动复制，可选择文字后手动复制");}
}
async function exportLogs(){
 const day=el("gw-diag-day").value||today();
 try{
  const saved=await window.GWDownloader?.download?.({
   name:"GeoWorkspace-"+day+".jsonl",
   url:"/api/diagnostics/export?date="+encodeURIComponent(day),
   title:"导出诊断日志"
  });
  if(saved)put("gw-diag-footer","已导出 "+day+" 的日志文件 ("+pretty(saved.bytes)+" 字节) 至 "+saved.path);
 }catch(error){put("gw-diag-footer",error.message);}
}
el("gw-diag-open")?.addEventListener("click",open);
el("gw-diag-status-open")?.addEventListener("click",open);
el("gw-diag-close").addEventListener("click",close);
el("gw-diag-refresh").addEventListener("click",()=>void refresh());
el("gw-diag-filters").addEventListener("submit",e=>{e.preventDefault();newQuery();});
el("gw-diag-prev").addEventListener("click",()=>{if(state.page>1){state.page--;state.selected=null;state.signature=null;void refresh();}});
el("gw-diag-next").addEventListener("click",()=>{if(state.logs?.hasMore){state.page++;state.selected=null;state.signature=null;void refresh();}});
el("gw-diag-auto").addEventListener("change",startAuto);
el("gw-diag-day").addEventListener("change",newQuery);
el("gw-diag-export").addEventListener("click",()=>void exportLogs());
el("gw-diag-copy-path").addEventListener("click",()=>void copyValue(state.status?.logDirectory||""));
el("gw-diag-copy-event").addEventListener("click",()=>void copyValue(JSON.stringify(state.selected,null,2)));
modal.addEventListener("pointerdown",e=>{if(e.target===modal)close();});
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&state.open){e.stopImmediatePropagation();close();}},true);
window.GWDiagnosticsPanel=Object.freeze({open,close,refresh,get isOpen(){return state.open;}});
})();
