/* ZEROGIS File Backstage. GWProject remains the sole project lifecycle and save authority. */
(()=>{"use strict";
if(window.GWBackstage)return;
const shell=document.getElementById("app-shell");if(!shell)return;
const screen=document.createElement("section");
screen.id="zg-file-backstage";screen.hidden=true;screen.className="zg-file-backstage";
screen.setAttribute("role","dialog");screen.setAttribute("aria-modal","true");screen.setAttribute("aria-label","文件与项目管理");
const markup=[
'<aside class="zg-bs-sidebar" aria-label="项目菜单">',
'<button type="button" class="zg-bs-back" id="zg-bs-back">← 返回地图工作站</button>',
'<div class="zg-bs-brand"><strong>ZEROGIS</strong><span>PROJECT CONTROL CENTER</span></div>',
'<div class="zg-bs-security"><span class="zg-bs-pulse"></span> 便携工程工作站 <small>.zgis 标准 · 可选 AES-256-GCM</small></div>',
'<button type="button" class="zg-bs-nav active" data-bs-page="recent">最近使用</button>',
'<button type="button" class="zg-bs-nav" data-bs-page="new">新建项目</button>',
'<button type="button" class="zg-bs-nav" data-bs-page="open">打开项目</button>',
'<button type="button" class="zg-bs-nav" data-bs-action="save">保存项目</button>',
'<button type="button" class="zg-bs-nav" data-bs-action="saveAs">项目另存为</button>',
'<button type="button" class="zg-bs-nav" data-bs-action="close">关闭项目</button>',
'<div class="zg-bs-divider"></div>',
'<button type="button" class="zg-bs-nav" data-bs-page="options">项目选项</button>',
'<button type="button" class="zg-bs-nav" data-bs-action="pluginCenter">插件中心</button></aside>',
'<div class="zg-bs-panel"><div class="zg-bs-dashboard-bar"><span><span class="zg-bs-online"></span> ZEROGIS / PROJECT SYSTEM</span><span>PORTABLE PROJECTS <b>·</b> OPTIONAL AES-256-GCM</span></div><div class="zg-bs-heading"><div><h1 id="zg-bs-heading">最近使用</h1>',
'<p id="zg-bs-subtitle">固定常用项目，快速打开最近访问的工程。</p></div>',
'<div class="zg-bs-heading-right"><div class="zg-bs-quick-actions" id="zg-bs-quick-actions"></div><span class="zg-bs-current" id="zg-bs-current">未打开项目</span></div></div>',
'<div id="zg-bs-content" class="zg-bs-content"></div></div>'
];screen.innerHTML=markup.join("");
shell.append(screen);
const $=id=>document.getElementById(id),content=$("zg-bs-content"),quickActions=$("zg-bs-quick-actions");
let visible=false,active="recent",busy=false,lastFocus=null,recentFilter="";
const NAME=/^[^<>:"/\\|?*\u0000-\u001f]+$/;
const RESERVED=/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const validName=s=>typeof s==="string"&&!!s.trim()&&s.trim().length<=80&&NAME.test(s.trim())&&!/[. ]$/.test(s.trim())&&!RESERVED.test(s.trim());
const validProjectPath=s=>typeof s==="string"&&s.length<1024&&/\.(?:zgis|zgproj\.json)$/i.test(s);
const join=(folder,name)=>String(folder).replace(/[\\/]+$/,"")+(String(folder).includes("\\")?"\\":"/")+name;
const elt=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;};
const setTip=(node,title,desc)=>{if(!node)return;if(title)node.dataset.gwTipTitle=String(title);if(desc)node.dataset.gwTipDesc=String(desc);};
const button=(text,handler,cls="gw-btn")=>{const b=elt("button",cls,text);b.type="button";b.onclick=handler;return b;};
const key=()=> "zerogis.recent.v1."+(window.GeoWorkspace?.state?.username||"local");
const load=(k,v)=>{try{return JSON.parse(localStorage.getItem(k)||"null")??v;}catch(_){return v;}};
const store=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true;}catch(_){return false;}};
let history={pinned:[],recent:[]},historyLoaded=false,historyUser="",historyReady=null,historyRead=null;
let historyChain=Promise.resolve(),lastRecorded="",lastRecordPromise=Promise.resolve(false),historyError="";
const normalizedPath=p=>String(p||"").replace(/\//g,"\\").toLowerCase();
function setHistory(payload){
 history={
  pinned:Array.isArray(payload?.pinned)?payload.pinned:[],
  recent:Array.isArray(payload?.recent)?payload.recent.slice(0,10):[]
 };
 historyLoaded=true;historyError="";
}
function list(){return [...history.pinned,...history.recent];}
function prepareHistoryUser(){
 const user=window.GeoWorkspace?.state?.username;
 if(!user)throw Error("请先登录后查看项目历史");
 if(historyUser!==user){
  historyUser=user;historyReady=null;historyRead=null;historyLoaded=false;
  history={pinned:[],recent:[]};lastRecorded="";historyError="";
 }
 return user;
}
function readHistory(){
 if(!historyRead){
  const request=window.GWSystem.api("/api/project/history");
  historyRead=request;
  void request.catch(()=>{if(historyRead===request)historyRead=null;});
 }
 return historyRead;
}
async function preloadHistory(){
 prepareHistoryUser();
 if(!historyReady)await readHistory();
}
async function ensureHistory(){
 const user=prepareHistoryUser();
 if(!historyReady){
  historyReady=(async()=>{
   let payload=await readHistory();
   if(payload?.can_import_legacy){
    const candidates=load(key(),[]);
    if(Array.isArray(candidates)&&candidates.length){
     payload=await window.GWSystem.api("/api/project/history",{
      method:"POST",data:{action:"import_legacy",items:candidates.slice(0,100)}
     });
    }
   }
   if(historyUser===user)setHistory(payload);
   return payload;
  })().catch(error=>{historyReady=null;historyError=String(error?.message||error);throw error;});
 }
 return historyReady;
}
function loadHistoryForPage(){
 void ensureHistory().then(()=>{
  if(visible&&active==="recent")recent();
 }).catch(error=>{
  historyError=String(error?.message||error);
  if(visible&&active==="recent")recent();
 });
}
function changeHistory(actionName,payload={}){
 const job=historyChain.then(async()=>{
  await ensureHistory();
  const result=await window.GWSystem.api("/api/project/history",{
   method:"POST",data:{action:actionName,...payload}
  });
  setHistory(result);
  if(visible&&active==="recent")recent();
  return true;
 });
 historyChain=job.catch(()=>{});
 return job;
}
function historyAction(actionName,path){
 void changeHistory(actionName,path?{path}:{}).catch(error=>{
  toast("项目列表未保存："+String(error?.message||error),true);
 });
}
function defaults(){
 const v=load("zerogis.newproject.defaults.v1",{});
 return {name:validName(v?.name)?v.name:"新建GIS项目",folder:typeof v?.folder==="string"&&v.folder.length<1024?v.folder:""};
}
const toast=(s,error=false)=>window.GeoWorkspace?.toast?.(String(s),error);
function badge(){
 const s=window.GWProject?.session;
 const encTag=s?.project_id&&s.encrypted?" · 已加密":"";
 $("zg-bs-current").textContent=s?.project_id?(s.name||"未命名工程")+encTag+(s.is_dirty?" · 未保存":""):"未打开项目";
 screen.querySelectorAll("[data-bs-action=save],[data-bs-action=saveAs],[data-bs-action=close]").forEach(x=>x.disabled=busy||!s?.project_id);
}
function record(){
 const s=window.GWProject?.session;
 if(!s?.file_path||!validProjectPath(s.file_path)){
  lastRecorded="";
  return Promise.resolve(false);
 }
 const signature=normalizedPath(s.file_path)+"|"+s.project_id+"|"+(s.saved_at||"");
 if(signature===lastRecorded)return lastRecordPromise;
 lastRecorded=signature;
 lastRecordPromise=changeHistory("visit",{
  path:s.file_path,
  name:s.name||s.file_path.split(/[\\/]/).at(-1),
  saved:s.saved_at||""
 }).catch(error=>{
  if(signature===lastRecorded)lastRecorded="";
  historyError=String(error?.message||error);
  toast("工程操作成功，但最近项目记录保存失败："+historyError,true);
  return false;
 });
 return lastRecordPromise;
}
function busySet(value){
 busy=!!value;screen.querySelectorAll("button").forEach(x=>x.disabled=busy);
 if(!busy)badge();
 $("zg-bs-current").setAttribute("aria-busy",String(busy));
}
function hide(){
 if(!visible)return;
 visible=false;screen.hidden=true;
 (lastFocus?.isConnected?lastFocus:$("top-file"))?.focus?.({preventScroll:true});
 lastFocus=null;
}
function show(page){
 const targetPage=(typeof page==="string"&&["recent","new","open","options"].includes(page))?page:"";
 if(visible){
  if(targetPage){selectPage(targetPage);return;}
  hide();return;
 }
 if($("app-shell")?.hidden)return;
 lastFocus=document.activeElement;visible=true;screen.hidden=false;
 selectPage(targetPage||"recent");$("zg-bs-back").focus({preventScroll:true});
}
async function action(name,callback,stay=false){
 if(busy)return false;
 busySet(true);
 try{
  const r=await callback();
  if(r?.ok===true){
   if(["open","save","saveAs","new","recent"].includes(name))await record();
   if(stay){badge();if(active==="recent")recent();}else hide();
   return true;
  }
  if(r?.code&&!["PROJECT_CLOSE_CANCELLED","PROJECT_SAVE_AS_CANCELLED","PROJECT_OPEN_PAGE_SHOWN"].includes(r.code))
   toast("项目操作未完成："+(r.message||r.code),true);
  return false;
 }catch(e){toast("工程操作失败："+String(e?.message||e),true);return false;}
 finally{busySet(false);}
}
function header(hint,subtitle,showQuick=false){
 $("zg-bs-heading").textContent=hint;$("zg-bs-subtitle").textContent=subtitle;
 content.replaceChildren();quickActions.replaceChildren();
 if(showQuick){
  const btnNew=button("+ 新建项目",()=>selectPage("new"),"gw-btn gw-primary");
  const btnOpen=button("打开本地工程…",()=>selectPage("open"),"gw-btn");
  setTip(btnNew,"新建 GIS 项目","快速创建独立工程目录与 .zgis 便携工程文件（默认无需密码）。");
  setTip(btnOpen,"打开本地工程","浏览并核查本机 .zgis 或旧版工程文件，支持一键打开。");
  quickActions.append(btnNew,btnOpen);
 }
 badge();
 screen.querySelectorAll("[data-bs-page]").forEach(b=>b.classList.toggle("active",b.dataset.bsPage===active));
}
const dateText=s=>{const d=new Date(s||0);return Number.isFinite(d.getTime())&&d.getTime()>0?d.toLocaleString("zh-CN",{hour12:false}):"—";};
const shortPath=p=>{
 const s=String(p||"");
 if(s.length<=54)return s;
 const parts=s.split(/[\\/]/);
 if(parts.length<=3)return s;
 return parts[0]+"\\…\\"+parts.slice(-2).join("\\");
};
function typePill(item){
 const isLegacy=!/\.zgis$/i.test(String(item.path||""));
 const isEnc=item.encrypted===true||(item.exists===false&&String(item.type||"").includes("加密"));
 const pill=elt("span","zg-bs-type-pill "+(isLegacy?"is-legacy":(isEnc?"is-encrypted":"is-plain")),
  isLegacy?"旧版工程":(isEnc?"加密工程":"标准工程"));
 if(item.exists===false){
  const wrap=elt("span","zg-bs-type-group");
  const miss=elt("span","zg-bs-type-pill is-missing","文件缺失");
  setTip(miss,"工程文件缺失","磁盘原路径未找到该工程文件，可能已被移动或删除。");
  wrap.append(pill,miss);
  return wrap;
 }
 return pill;
}
function directOpen(item){
 if(item.exists===false){
  toast("原路径未找到该工程文件，请确认文件未被移动或删除",true);
  return;
 }
 void action("recent",()=>window.GWProject.open({path:item.path}));
}
function recent(){
 header("最近使用","固定常用项目，一键打开最近访问的最多 10 个工程。",true);
 const pinned=history.pinned,recentItems=history.recent;
 const wrap=elt("div","zg-bs-history-wrap");

 const opened=window.GWProject?.session;
 if(opened?.file_path&&validProjectPath(opened.file_path)){
  const inspectCard=elt("div","zg-bs-review-card");
  const leftInfo=elt("div","zg-bs-review-info");
  leftInfo.append(elt("span","zg-bs-review-badge","当前活动工程"),
   elt("strong","",opened.name||opened.file_path),
   elt("small","",opened.file_path));
  const checkBtn=button("核查当前工程包",()=>selectPage("open",opened.file_path),"gw-btn");
  setTip(checkBtn,"核查当前工程包","查看当前工程的内部清单、图层数量与外部数据源可用状态。");
  inspectCard.append(leftInfo,checkBtn);
  wrap.append(inspectCard);
 }

 const pinSection=elt("section","zg-bs-pin-section"),
       pinTop=elt("div","zg-bs-pin-top"),
       pinHeading=elt("div","zg-bs-pin-heading"),
       pinName=elt("h2","","固定项目"),
       pinCounter=elt("span","zg-bs-pin-count",String(pinned.length)+" 个项目");
 pinHeading.append(elt("span","zg-bs-pin-mark","✦"),pinName,pinCounter);
 pinTop.append(pinHeading,elt("p","zg-bs-pin-description","重要工程置顶保留，不受最近 10 条滚动覆盖。"));
 pinSection.append(pinTop);
 const pinList=elt("div","zg-bs-pin-list");
 if(!pinned.length){
  pinList.append(elt("p","zg-bs-pin-empty",
   historyLoaded?"还没有固定项目。可在下方最近项目中点击「固定」置顶常用工程。":
   historyError?"项目历史加载失败："+historyError:"正在加载固定项目…"));
 }
 for(const [index,item] of pinned.entries()){
  const row=elt("article","zg-bs-pin-row"+(item.exists===false?" is-missing":"")),
        serial=elt("span","zg-bs-pin-serial",String(index+1).padStart(2,"0")),
        avatar=elt("span","zg-bs-pin-avatar","▣"),
        main=elt("div","zg-bs-pin-main"),
        name=button(item.name,()=>directOpen(item),"zg-bs-pin-name"),
        meta=elt("div","zg-bs-pin-meta"),
        path=elt("div","zg-bs-pin-path",item.path),
        actions=elt("div","zg-bs-pin-actions");
  setTip(path,"工程路径",item.path);
  setTip(name,"打开工程 · "+item.name,item.encrypted?"点击后将弹出密码框解密并打开工程。":"点击即可直接打开该标准工程（无需密码）。");
  meta.append(typePill(item),elt("span","zg-bs-pin-time","上次使用 "+dateText(item.opened)));
  main.append(name,meta,path);
  const bOpen=button("打开",()=>directOpen(item),"zg-bs-mini is-primary");
  const bInspect=button("详情",()=>selectPage("open",item.path),"zg-bs-mini");
  const bUnpin=button("取消固定",()=>historyAction("unpin",item.path),"zg-bs-mini");
  const bRemove=button("移除",()=>historyAction("remove",item.path),"zg-bs-mini is-danger");
  setTip(bInspect,"查看工程详情","核查工程包内地图文档、图层数量与数据源路径是否可用。");
  setTip(bRemove,"移除记录","仅从历史列表中移除该记录，不会删除磁盘上的工程文件。");
  actions.append(bOpen,bInspect,bUnpin,bRemove);
  row.append(serial,avatar,main,actions);
  pinList.append(row);
 }
 pinSection.append(pinList);
 wrap.append(pinSection);

 const recentCard=elt("section","zg-bs-recent-card"),
       recentTop=elt("div","zg-bs-recent-heading"),
       recentLeft=elt("div","zg-bs-recent-left"),
       title=elt("h2","zg-bs-table-section","最近项目"),
       counter=elt("span","zg-bs-recent-count",String(recentItems.length)+" / 10"),
       filterInput=elt("input","zg-bs-filter-input");
 filterInput.type="search";filterInput.placeholder="筛选项目名称或路径…";
 filterInput.value=recentFilter;filterInput.setAttribute("aria-label","筛选最近项目");
 recentLeft.append(title,counter);
 recentTop.append(recentLeft,filterInput);
 recentCard.append(recentTop);

 const table=elt("div","zg-bs-table");
 const heads=elt("div","zg-bs-table-head");
 for(const h of ["项目名称","类型","保存时间","文件位置","操作"])heads.append(elt("span","",h));
 table.append(heads);
 const body=elt("div","zg-bs-table-body");
 table.append(body);

 const renderRows=()=>{
  body.replaceChildren();
  const q=recentFilter.trim().toLowerCase();
  const filtered=q?recentItems.filter(it=>
   String(it.name||"").toLowerCase().includes(q)||String(it.path||"").toLowerCase().includes(q)
  ):recentItems;
  if(!filtered.length){
   body.append(elt("p","zg-bs-empty",
    !historyLoaded?(historyError?"历史记录加载失败："+historyError:"正在加载最近项目…"):
    (q?"没有匹配「"+recentFilter.trim()+"」的最近项目。":"暂无最近项目。点击右上角「+ 新建项目」或打开已有工程后将显示在这里。")));
   return;
  }
  for(const item of filtered){
   const row=elt("div","zg-bs-table-row"+(item.exists===false?" is-missing":"")),
         name=elt("div","zg-bs-project"),
         link=button(item.name,()=>directOpen(item),"zg-bs-link");
   setTip(link,"打开工程 · "+item.name,item.encrypted?"该工程已加密，点击后将提示输入密码解锁。":"标准工程无需密码，点击即可直接打开。");
   name.append(elt("span","zg-bs-project-icon","▧"),link);
   const path=elt("span","zg-bs-path",shortPath(item.path));
   setTip(path,"完整路径",item.path);
   const buttons=elt("div","zg-bs-row-actions");
   const bOpen=button("打开",()=>directOpen(item),"zg-bs-mini is-primary");
   const bInspect=button("详情",()=>selectPage("open",item.path),"zg-bs-mini");
   const bPin=button("固定",()=>historyAction("pin",item.path),"zg-bs-mini");
   const bRemove=button("移除",()=>historyAction("remove",item.path),"zg-bs-mini is-danger");
   setTip(bInspect,"查看工程详情","进入工程核查页，查看内部文件与数据源状态。");
   setTip(bPin,"固定到顶部","将该工程固定至上方「固定项目」区域，避免被新记录挤出。");
   setTip(bRemove,"移除记录","仅移除列表记录，不会删除本地磁盘工程文件。");
   buttons.append(bOpen,bInspect,bPin,bRemove);
   row.append(name,typePill(item),elt("span","zg-bs-date",dateText(item.saved||item.opened)),path,buttons);
   body.append(row);
  }
 };
 filterInput.addEventListener("input",()=>{recentFilter=filterInput.value;renderRows();});
 renderRows();
 recentCard.append(table);
 wrap.append(recentCard);

 const foot=elt("div","zg-bs-footer");
 const clearBtn=button("清理最近项目",()=>historyAction("clear_recent"),"gw-btn");
 setTip(clearBtn,"清理最近项目","清空下方最近使用记录（不影响上方已固定项目和磁盘工程文件）。");
 foot.append(elt("span","","列表保存在本机用户目录，重启软件不丢失；工程默认无需密码，按需启用 AES-256-GCM 加密。"),clearBtn);
 wrap.append(foot);

 content.append(wrap);
}

function createPage(){
 header("新建项目","创建独立工程目录和 .zgis 便携工程文件；默认无需密码，可按需启用加密保护。");
 const p=defaults(),outer=elt("div","zg-bs-create-card"),left=elt("div","zg-bs-type-panel");
 left.append(elt("h2","","项目类型"));
 const type=elt("div","zg-bs-type-choice","▧  标准 GIS 工程 (.zgis)");left.append(type);
 left.append(elt("p","zg-bs-help","使用 .zgis 便携容器保存地图文档、样式和图层元数据（内置 SHA-256 校验）。默认免密一键打开，也支持按需开启 AES-256-GCM 密码加密；大型外部 GIS 数据继续独立引用。"));
 const form=elt("div","zg-bs-form-panel");
 form.append(elt("h2","","工程基础配置"),elt("p","zg-bs-help","将在所选上级目录下自动新建同名文件夹，并在其中生成 .zgis 工程文件；GDB、MDB、SHP 保持只读引用。"));
 const nlabel=elt("label","zg-bs-label","项目名称"),input=elt("input","zg-bs-input");
 input.id="zg-bs-name";input.maxLength=80;input.value=p.name;nlabel.append(input);
 const dlabel=elt("label","zg-bs-label","上级目录"),row=elt("div","zg-bs-directory-row"),folder=elt("input","zg-bs-input");
 folder.id="zg-bs-folder";folder.setAttribute("aria-label","工程上级目录");folder.placeholder="选择本机工程保存目录";
 const browseFolder=button("浏览…",async()=>{
  if(!window.GWPathPicker?.pick){toast("目录选择器未就绪",true);return;}
  const picked=await window.GWPathPicker.pick({
   mode:"folder",title:"选择新建工程的上级目录",
   initialPath:folder.value||path,workspaceOnly:false
  });
  if(picked&&active==="new")void navigate(picked);
 },"gw-btn");
 row.append(folder,browseFolder,button("前往",()=>navigate(folder.value)),button("↑ 上级",()=>navigate(parent)));
 dlabel.append(row);
 const dirs=elt("div","zg-bs-folders");dirs.id="zg-bs-folders";
 const preview=elt("div","zg-bs-path-preview");preview.id="zg-bs-path-preview";

 const encToggleRow=elt("label","zg-bs-encrypt-toggle");
 const encCheck=elt("input","");encCheck.type="checkbox";encCheck.id="zg-bs-enable-encrypt";encCheck.checked=false;
 encToggleRow.append(encCheck,elt("span","","启用工程密码保护（可选 · AES-256-GCM 加密）"));
 const secrets=elt("div","zg-bs-secret-fields");secrets.hidden=true;
 const passLabel=elt("label","zg-bs-label","工程加密密码（至少 12 字符）");
 const pass=elt("input","zg-bs-input");pass.type="password";pass.autocomplete="new-password";
 pass.id="zg-bs-password";pass.maxLength=256;passLabel.append(pass);
 const confirmLabel=elt("label","zg-bs-label","确认加密密码");
 const confirm=elt("input","zg-bs-input");confirm.type="password";confirm.autocomplete="new-password";
 confirm.id="zg-bs-password-confirm";confirm.maxLength=256;confirmLabel.append(confirm);
 secrets.append(passLabel,confirmLabel);
 const securityHint=elt("p","zg-bs-help","未勾选加密时，工程将以标准 .zgis 容器保存，打开与分享无需输入密码。");

 const msg=elt("p","zg-bs-message");msg.setAttribute("role","status");
 const actions=elt("div","zg-bs-form-actions"),save=button("创建并保存工程",submit,"gw-btn gw-primary");
 save.id="zg-bs-create";save.disabled=true;actions.append(button("返回",()=>selectPage("recent")),save);
 form.append(nlabel,dlabel,dirs,preview,encToggleRow,secrets,securityHint,msg,actions);outer.append(left,form);content.append(outer);
 let path="",parent="",allowed=false,sequence=0;
 const normDir=v=>String(v||"").trim().replace(/\//g,"\\").replace(/\\+$/,"").toLowerCase();
 const effectiveDir=()=>String(folder.value||"").trim()||path;
 const update=()=>{
  const typed=effectiveDir();
  const dirReady=allowed||(!!typed&&normDir(typed)!==normDir(path));
  const useEnc=encCheck.checked;
  secrets.hidden=!useEnc;
  securityHint.textContent=useEnc
   ?"已启用 AES-256-GCM 加密：跨电脑打开需输入该密码，程序不会在磁盘保存密码，遗忘后无法解密。"
   :"未勾选加密时，工程将以标准 .zgis 容器保存，打开与分享无需输入密码。";
  preview.textContent="文件位置："+(dirReady&&validName(input.value)?join(join(typed,input.value.trim()),input.value.trim()+".zgis"):"请选择合法工程名及目录");
  const pwdReady=!useEnc||(pass.value.length>=12&&pass.value===confirm.value);
  save.disabled=busy||!dirReady||!validName(input.value)||!pwdReady;
 };
 encCheck.addEventListener("change",()=>{
  if(!encCheck.checked){pass.value="";confirm.value="";}
  update();
  if(encCheck.checked)pass.focus();
 });
 input.addEventListener("input",update);pass.addEventListener("input",update);confirm.addEventListener("input",update);
 folder.addEventListener("input",update);
 async function navigate(value){
  const serial=++sequence;allowed=false;msg.textContent="正在读取目录…";update();
  try{
   const r=await window.GWSystem.api("/api/fs/list?mode=folder&path="+encodeURIComponent(value||""));
   if(serial!==sequence||active!=="new")return false;
   path=r.path||r.workspace||"";parent=r.parent||"";folder.value=path;allowed=!!path&&r.projectCreateAllowed===true;
   dirs.replaceChildren();
   for(const x of (r.items||[]).filter(v=>v.folder)){
    const entry=button("▸ "+x.name,()=>navigate(x.path),"zg-bs-directory-entry");
    setTip(entry,x.name,x.path);dirs.append(entry);
   }
   if(!dirs.children.length)dirs.append(elt("p","zg-bs-empty","没有下级目录，可直接在当前目录创建工程。"));
   msg.textContent="可在本机可写目录创建工程；现有同名文件不会被覆盖。";update();
   return allowed;
  }catch(e){if(serial===sequence){allowed=false;msg.textContent="目录不可用："+e.message;update();}return false;}
 }
 folder.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();void navigate(folder.value);}};
 const syncTypedFolder=()=>{const typed=String(folder.value||"").trim();if(typed&&normDir(typed)!==normDir(path))void navigate(typed);};
 folder.addEventListener("change",syncTypedFolder);
 folder.addEventListener("blur",syncTypedFolder);
 async function submit(){
  const typed=String(folder.value||"").trim();
  if(typed&&normDir(typed)!==normDir(path)){
   const okNav=await navigate(typed);
   if(!okNav){toast("上级目录无效或不可写，请检查路径",true);return;}
  }
  if(!allowed||!validName(input.value)){toast("项目名或路径无效",true);return;}
  let password="";
  if(encCheck.checked){
   if(pass.value.length<12||pass.value!==confirm.value){toast("请设置并确认至少 12 字符的工程密码",true);return;}
   password=pass.value;
   pass.value="";confirm.value="";
  }
  const ok=await action("new",()=>window.GWProject.create({name:input.value.trim(),parent:path,password}));
  if(!ok)msg.textContent="新建工程尚未完成，请检查提示；如工程文件已存在，请更换项目名称。";
 }
 window.GWSystem.api("/api/fs/list?mode=folder&path=").then(r=>navigate(p.folder||r.workspace||r.path||""))
  .catch(e=>{msg.textContent="无法读取工作区："+e.message;});
}

function openPage(initial=""){
 header("打开项目","选择 .zgis 或旧版工程文件，标准工程自动核查并一键打开，加密工程自动提示输入密码。");
 const layout=elt("div","zg-bs-open-layout"),browser=elt("section","zg-bs-open-browser"),
       details=elt("section","zg-bs-open-details");
 browser.append(elt("h2","","工程文件"));
 const tools=elt("div","zg-bs-open-tools"),folder=elt("input","zg-bs-input");
 folder.id="zg-bs-open-folder";folder.setAttribute("aria-label","工程所在目录");
 let parent="",selected="",serial=0,checking=false,needsPassword=false;
 const chooseDirectory=button("浏览目录",async()=>{
  if(!window.GWPathPicker?.pick){toast("路径浏览器未就绪",true);return;}
  const picked=await window.GWPathPicker.pick({
   mode:"folder",title:"选择工程所在目录",
   initialPath:folder.value||"",workspaceOnly:false
  });
  if(picked&&active==="open")void navigate(picked);
 },"gw-btn");
 const chooseFile=button("浏览工程文件",async()=>{
  if(!window.GWPathPicker?.pick){toast("路径浏览器未就绪",true);return;}
  const picked=await window.GWPathPicker.pick({
   mode:"project",title:"选择 .zgis 工程文件",
   initialPath:folder.value||"",workspaceOnly:false
  });
  if(picked&&active==="open"){
   const dir=picked.replace(/[\\/][^\\/]*$/,"");
   await navigate(dir);
   if(active==="open")select(picked);
  }
 },"gw-btn");
 tools.append(folder,chooseDirectory,chooseFile,button("转到",()=>navigate(folder.value),"gw-btn"),
  button("↑ 上级",()=>navigate(parent),"gw-btn"));
 const files=elt("div","zg-bs-open-files");files.id="zg-bs-open-files";
 browser.append(tools,files,elt("p","zg-bs-help","仅显示 .zgis、旧版 .zgproj.json 及文件夹。"));
 details.append(elt("h2","","工程包核查"));
 const picked=elt("div","zg-bs-open-picked","请先选择一个工程文件"),
       passwordLabel=elt("label","zg-bs-label","工程密码"),
       password=elt("input","zg-bs-input");
 password.id="zg-bs-open-password";password.type="password";
 password.autocomplete="off";password.placeholder="该工程已加密，请输入工程密码";password.maxLength=256;
 passwordLabel.append(password);passwordLabel.hidden=true;
 const message=elt("p","zg-bs-message");message.setAttribute("role","status");
 const info=elt("div","zg-bs-inspection");info.id="zg-bs-inspection";
 const actions=elt("div","zg-bs-form-actions"),
   validate=button("检查工程内容",()=>check(false),"gw-btn"),
   open=button("打开选中工程",()=>openFile(),"gw-btn gw-primary");
 validate.id="zg-bs-inspect";open.id="zg-bs-open-selected";
 actions.append(validate,open);details.append(picked,passwordLabel,info,message,actions);
 layout.append(browser,details);content.append(layout);
 const current=()=>window.GWProject?.session?.file_path||"";
 function update(){
  const available=!!selected&&!checking&&!busy;
  validate.disabled=!available;open.disabled=!available;
  passwordLabel.hidden=!needsPassword;
 }
 function select(path){
  if(!validProjectPath(path))return;
  selected=path;password.value="";needsPassword=false;picked.textContent=path;info.replaceChildren();
  for(const b of files.querySelectorAll("[data-project-path]"))b.classList.toggle("selected",b.dataset.projectPath===path);
  update();
  void check(true);
 }
 async function navigate(value){
  const id=++serial;
  selected="";password.value="";needsPassword=false;picked.textContent="请先选择一个工程文件";
  info.replaceChildren();message.textContent="正在读取目录…";update();
  files.replaceChildren(elt("p","zg-bs-help","正在读取文件夹…"));
  try{
   const r=await window.GWSystem.api("/api/fs/list?mode=project&path="+encodeURIComponent(value||""));
   if(id!==serial||active!=="open")return;
   folder.value=r.path||r.workspace||"";parent=r.parent||"";files.replaceChildren();
   const entries=(r.items||[]).filter(x=>x.folder||validProjectPath(x.path||x.name));
   entries.sort((a,b)=>Number(b.folder)-Number(a.folder)||String(a.name).localeCompare(String(b.name),"zh-CN"));
   for(const x of entries){
    const b=button((x.folder?"▸  ":"▣  ")+x.name,()=>x.folder?navigate(x.path):select(x.path),"zg-bs-open-entry");
    setTip(b,x.name,x.path);
    if(!x.folder)b.dataset.projectPath=x.path;
    files.append(b);
   }
   if(!entries.length)files.append(elt("p","zg-bs-empty","当前目录没有工程文件。"));
   const projects=entries.filter(x=>!x.folder&&validProjectPath(x.path));
   if(projects.length===1)select(projects[0].path);
  }catch(ex){if(id===serial)files.replaceChildren(elt("p","zg-bs-empty","读取失败："+String(ex.message||ex)));}
 }
 function showInfo(result){
  info.replaceChildren();
  const fields=[
   ["工程名称",result.name],["保护状态",result.encrypted?"AES-256-GCM 加密":"标准便携工程（免密）"],
   ["保存时间",dateText(result.saved_at)],
   ["包格式",result.format],["地图文档",String(result.map_documents?.length||0)],
   ["图层数",String(result.layer_count||0)],
   ["随包数据文件",String(result.bundled_source_files||0)],
   ["完整性",result.verified?"已通过":"未通过"]];
  for(const [a,b] of fields){
   const row=elt("div","zg-bs-inspect-row");row.append(elt("span","",a),elt("strong","",b));info.append(row);
  }
  info.append(elt("h3","","工程包内部文件"));
  for(const entry of result.entries||[]){
   const row=elt("div","zg-bs-inspect-entry");
   row.append(elt("span","",entry.name),elt("small","",entry.verified?"已校验 · "+entry.bytes+" B":"未校验"));
   info.append(row);
  }
  info.append(elt("p","zg-bs-help",result.native_qgis_project?
   "包含原生工程配置。":"当前保存工作站地图状态；外部数据文件需要另行复制。"));
  info.append(elt("h3","","数据源引用"));
  for(const source of (result.resources||[]).slice(0,80)){
   const line=elt("div","zg-bs-inspect-source");
   line.append(elt("b","",source.available?"● 可用":"○ 缺失"),
    elt("strong","",source.name),elt("small","",source.path));info.append(line);
  }
  if(!result.resources?.length)info.append(elt("p","zg-bs-help","工程中暂无数据源引用。"));
 }
 async function check(isAuto=false){
  if(!selected)return;
  if(!isAuto&&needsPassword&&password.value.length<12){message.textContent="请填写至少 12 位工程密码";password.focus();return;}
  const target=selected;
  checking=true;update();message.textContent="正在核查工程包与数据源…";
  try{
   const reqBody={path:target};
   if(password.value)reqBody.password=password.value;
   const r=await window.GWSystem.api("/api/project/inspect",{method:"POST",data:reqBody});
   if(target!==selected||active!=="open")return;
   needsPassword=Boolean(r.encrypted)&&target.toLowerCase()!==current().toLowerCase();
   showInfo(r);
   const missing=(r.resources||[]).filter(s=>!s.available).length;
   message.textContent=(r.encrypted?"加密工程校验通过":"标准工程校验通过（无需密码）")+(missing?"，其中 "+missing+" 个外部数据源当前不可用。":"，可直接打开。");
  }catch(ex){
   if(target!==selected||active!=="open")return;
   info.replaceChildren();
   const code=ex?.payload?.code||ex?.code||"";
   if(code==="PROJECT_PASSWORD_REQUIRED"||String(ex?.message||"").includes("密码")){
    needsPassword=true;
    message.textContent="该工程已启用加密保护，请输入工程密码后点击「检查工程内容」或「打开选中工程」。";
    update();
    if(isAuto)password.focus();
   }else{
    message.textContent="核查失败："+String(ex.message||ex);
   }
  }finally{checking=false;update();}
 }
 async function openFile(){
  if(!selected)return;
  if(needsPassword&&password.value.length<12){message.textContent="请输入至少 12 位工程密码";password.focus();return;}
  const spec={path:selected,...(password.value?{password:password.value}:{})};
  const ok=await action("open",()=>window.GWProject.open(spec));
  password.value="";
  if(!ok)message.textContent="未能打开，原工程保持不变。";
 }
 password.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();void openFile();}});
 folder.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();navigate(folder.value);}});
 if(current())browser.append(button("查看当前工程",()=>select(current()),"zg-bs-current-project"));
 window.GWSystem.api("/api/fs/list?mode=project&path=").then(r=>navigate(r.workspace||r.path||"")).then(()=>{
  if(active!=="open")return;
  if(initial&&validProjectPath(initial))select(initial);
  else if(validProjectPath(current()))select(current());
 }).catch(ex=>{message.textContent="工作区不可用："+String(ex.message||ex);});
 update();
}

function optionsPage(){
 header("项目选项","设置新建项目默认参数，不修改当前工程或已存在 GIS 数据源。");
 const p=defaults(),card=elt("div","zg-bs-options-card");
 card.append(elt("h2","","新建工程默认设置"));
 const n=elt("label","zg-bs-label","默认项目名称"),name=elt("input","zg-bs-input");
 name.value=p.name;name.maxLength=80;n.append(name);
 const f=elt("label","zg-bs-label","默认项目上级目录"),folder=elt("input","zg-bs-input");
 folder.value=p.folder;folder.placeholder="留空＝项目工作区";
 const folderRow=elt("div","zg-bs-directory-row");
 const folderBrowse=button("浏览…",async()=>{
  if(!window.GWPathPicker?.pick){msg.textContent="路径浏览器未就绪";return;}
  const picked=await window.GWPathPicker.pick({
   mode:"folder",title:"选择默认工程目录",initialPath:folder.value||"",workspaceOnly:false
  });
  if(picked&&active==="options")folder.value=picked;
 },"gw-btn");
 folderRow.append(folder,folderBrowse);f.append(folderRow);
 const explanation=elt("p","zg-bs-help","当前工程格式：.zgis 便携工程文件（默认无需密码，可在新建或另存为时按需启用 AES-256-GCM 加密）；图层原始 CRS 独立记录，同盘数据按相对路径定位。");
 const msg=elt("p","zg-bs-message");msg.setAttribute("role","status");
 const actions=elt("div","zg-bs-form-actions");
 actions.append(button("恢复默认",()=>{name.value="新建GIS项目";folder.value="";msg.textContent="点击保存设置后生效。";}),
 button("保存项目选项",async()=>{
  if(!validName(name.value)){msg.textContent="无效的默认项目名称";return;}
  try{
   if(folder.value.trim()){
    const result=await window.GWSystem.api("/api/fs/list?mode=folder&path="+encodeURIComponent(folder.value.trim()));
    if(!result.path||result.projectCreateAllowed!==true)throw Error("请选择本机可写的工程目录");
    folder.value=result.path;
   }
   if(!store("zerogis.newproject.defaults.v1",{name:name.value.trim(),folder:folder.value.trim()}))
    throw Error("本地设置存储不可用");
   msg.textContent="设置已保存，下次新建工程会自动预填。";
  }catch(e){msg.textContent="设置保存失败："+e.message;}
 },"gw-btn gw-primary"));
 card.append(n,f,explanation,msg,actions);content.append(card);
}
function selectPage(p,selectedPath=""){
 active=["recent","new","open","options"].includes(p)?p:"recent";
 if(active==="recent"){recent();if(!historyLoaded&&!historyReady)loadHistoryForPage();}
 if(active==="new")createPage();
 if(active==="open")openPage(selectedPath);
 if(active==="options")optionsPage();
}
screen.addEventListener("click",e=>{
 const page=e.target.closest("[data-bs-page]");
 if(page){selectPage(page.dataset.bsPage);return;}
 const cmd=e.target.closest("[data-bs-action]")?.dataset.bsAction;
 if(cmd==="pluginCenter"){hide();window.GWPluginCenter?.open?.();return;}
 const ops={save:()=>window.GWProject.save(),
  saveAs:()=>window.GWProject.saveAs(),close:()=>window.GWProject.close()};
 if(cmd&&ops[cmd])void action(cmd,ops[cmd],cmd==="close");
});
$("zg-bs-back").onclick=hide;
document.addEventListener("keydown",e=>{
 if(!visible)return;
 if(e.key==="Escape"&&!document.querySelector(".gw-backdrop:not([hidden]),#modal-scrim:not([hidden])")){
  e.preventDefault();hide();return;}
 if(e.key!=="Tab"||document.querySelector(".gw-backdrop:not([hidden])"))return;
 const controls=[...screen.querySelectorAll("button:not(:disabled),input:not(:disabled)")];
 if(!controls.length)return;
 if(e.shiftKey&&document.activeElement===controls[0]){e.preventDefault();controls.at(-1).focus();}
 else if(!e.shiftKey&&document.activeElement===controls.at(-1)){e.preventDefault();controls[0].focus();}
},true);
document.addEventListener("gw:project-changed",()=>{void record();if(visible)badge();});
window.GWBackstage=Object.freeze({open:show,close:hide,selectPage,preloadHistory,get isOpen(){return visible;},get recent(){return list().map(x=>({...x}));}});
})();
