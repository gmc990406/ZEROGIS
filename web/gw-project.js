/* Project lifecycle adapter. Persists server-serializable map state only.
 * Commands register through GWExtensions and do not add Ribbon buttons. */
(()=>{
"use strict";
if(window.GWProject)return;
const session={
 operation:"idle",project_id:"",name:"",file_path:"",is_new:false,is_dirty:false,
 generation:0,savedGeneration:0,saved_at:"",mutatedDuringSave:false,_restoring:false,_editLatch:false
};
let quiet=0;
const RESERVED=new Set(["CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9","LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9"]);
const manifest=Object.freeze({
 id:"gis.project",version:"1.0.0",apiVersion:1,requires:[],
 capabilities:["ui.commands","gis.readonly"],ribbon:[],
 commands:[
  {id:"gis.project.create",title:"新建工程",category:"工程",status:"ready"},
  {id:"gis.project.open",title:"打开工程",category:"工程",status:"ready"},
  {id:"gis.project.save",title:"保存工程",category:"工程",status:"ready"},
  {id:"gis.project.save-as",title:"工程另存为",category:"工程",status:"ready"},
  {id:"gis.project.close",title:"关闭工程",category:"工程",status:"ready"},
  {id:"gis.project.validate",title:"校验工程",category:"工程",status:"ready"}
 ]
});
function toast(message,error=false){window.GeoWorkspace?.toast?.(String(message),error);}
function notifyProject(){document.dispatchEvent(new CustomEvent("gw:project-changed",{detail:snapshotSession()}));}
function renderDirty(){
 const dot=document.getElementById("dirty-dot");
 if(!dot)return;
 dot.hidden=!session.is_dirty;
}
function noteEdit(){
 if(quiet>0||session._restoring||!session.project_id)return;
 if(session.operation==="saving"){session.mutatedDuringSave=true;session.is_dirty=true;renderDirty();return;}
 if(session._editLatch)return;
 session._editLatch=true;session.generation+=1;session.is_dirty=true;renderDirty();
 const clear=()=>{session._editLatch=false;};
 if(typeof queueMicrotask==="function")queueMicrotask(clear);else setTimeout(clear,0);
}
function pushQuiet(){quiet+=1;}
function popQuiet(){const release=()=>{quiet=Math.max(0,quiet-1);};setTimeout(release,300);}
function bindSession(fields={}){
 if(fields.project_id!=null)session.project_id=String(fields.project_id);
 if(fields.name!=null)session.name=String(fields.name);
 if(fields.file_path!=null)session.file_path=String(fields.file_path);
 if(fields.is_new!=null)session.is_new=Boolean(fields.is_new);
 if(fields.is_dirty!=null)session.is_dirty=Boolean(fields.is_dirty);
 if(fields.generation!=null)session.generation=Number(fields.generation)||0;
 if(fields.savedGeneration!=null)session.savedGeneration=Number(fields.savedGeneration)||0;
 if(fields.saved_at!=null)session.saved_at=String(fields.saved_at);
 if(fields.operation!=null)session.operation=String(fields.operation);
 if(fields.mutatedDuringSave!=null)session.mutatedDuringSave=Boolean(fields.mutatedDuringSave);
 renderDirty();notifyProject();
}
function commitSaved(generation){
 session.is_dirty=false;session.is_new=false;session.mutatedDuringSave=false;
 if(Number.isInteger(generation)){session.generation=generation;session.savedGeneration=generation;}
 else session.savedGeneration=session.generation;
 renderDirty();notifyProject();
}
function clearSession(){
 session.project_id="";session.name="";session.file_path="";session.is_new=false;session.is_dirty=false;
 session.generation=0;session.savedGeneration=0;session.saved_at="";session.mutatedDuringSave=false;renderDirty();notifyProject();
}
function snapshotSession(){
 return {operation:session.operation,project_id:session.project_id,name:session.name,file_path:session.file_path,
  is_new:session.is_new,is_dirty:session.is_dirty,generation:session.generation,savedGeneration:session.savedGeneration,saved_at:session.saved_at,
  mutatedDuringSave:session.mutatedDuringSave};
}
function codeOf(error){
 if(error?.code)return String(error.code);
 return /^PROJECT_[A-Z0-9_]+$/.test(String(error?.message||""))?String(error.message):"";
}
async function post(path,data){
 if(typeof window.GWSystem?.api!=="function")throw Error("工程接口不可用");
 try{return await window.GWSystem.api(path,{method:"POST",data});}
 catch(error){if(!error.code){const code=codeOf(error);if(code)error.code=code;}throw error;}
}
function buildEnvelope(){
 const snap=window.GWDocuments.captureSnapshot();
 const drops=(snap.warnings||[]).filter(w=>
   ["PROJECT_LAYER_NOT_PERSISTED","PROJECT_GRAPHIC_NOT_PERSISTED","PROJECT_DRAFTS_NOT_PERSISTED"].includes(w.code));
 if(drops.length){
  const names=drops.slice(0,5).map(w=>w.name||w.layer_id||w.document_id||w.reason).join("、");
  const message="有"+drops.length+"项图层或草稿无法写入工程（"+names+"），已阻止不完整保存";
  toast(message,true);
  const error=new Error(message);error.code="PROJECT_INCOMPLETE_SNAPSHOT";throw error;
 }
 if(!session.project_id||!snap.documents?.length||!snap.active_document_id)throw Error("PROJECT_SCHEMA_INVALID");
 return {warnings:snap.warnings||[],envelope:{
  schema:"zerogis.project",schema_version:7,project_id:session.project_id,name:session.name||"未命名工程",
  saved_at:new Date().toISOString().replace(/\.\d{3}Z$/,"Z"),generation:session.generation,
  active_document_id:snap.active_document_id,path_policy:{file_reference_mode:"absolute"},
  crs:{display:"EPSG:4326",authority:"EPSG",code:4326,geographic:true},documents:snap.documents,
  layouts:window.GWLayouts?.captureSnapshot?.()||[],
  active_layout_id:window.GWLayouts?.getActiveLayoutId?.()||null
 }};
}
function showWarnings(warnings){
 const seen=new Set();
 for(const warning of warnings||[]){
  if(!warning?.code||seen.has(warning.code))continue;
  seen.add(warning.code);
  if(warning.code==="PROJECT_DRAFTS_NOT_PERSISTED")toast("绘制草稿不会写入工程文件",true);
  else if(warning.code==="PROJECT_CRS_UNKNOWN")toast("有图层缺少可识别坐标系，未进入工程快照",true);
   else if(warning.code==="PROJECT_GRAPHICS_EDITOR_UNAVAILABLE")
    toast("此工程包含编辑绘制图形，当前发布版不显示或编辑，但会原样保存在工程文件中",true);
 }
}
function acceptSave(saved,frozen,path){
 const project=saved?.project||{};
 session.file_path=saved?.file_path||path||session.file_path;
 if(project.project_id)session.project_id=project.project_id;
 if(project.name)session.name=project.name;
 if(project.saved_at)session.saved_at=project.saved_at;
 session.is_new=false;
 if(session.mutatedDuringSave){
  session.is_dirty=true;
  session.generation=Math.max(Number(session.generation)||0,frozen+1);
  renderDirty();
  toast("保存期间工程又有修改，写入的是冻结快照，会话仍未保存",true);
  return {ok:true,code:"PROJECT_CHANGED_DURING_SAVE",project};
 }
 session.is_dirty=Boolean(saved?.is_dirty);
 session.generation=Number.isInteger(project.generation)?project.generation:frozen;
 session.savedGeneration=session.generation;renderDirty();
 toast("工程已保存");notifyProject();
 return {ok:true,code:"",project};
}
async function doSave(){
 const outer=session.operation;
 session.operation="saving";
 try{
  if(!session.project_id){toast("请先新建或打开工程",true);return {ok:false,code:"PROJECT_SAVE_PATH_REQUIRED"};}
  const built=buildEnvelope();
  showWarnings(built.warnings);
  if(session.file_path.toLowerCase().endsWith(".zgproj.json"))
  return {ok:false,code:"PROJECT_LEGACY_READONLY",needsPath:true};
 if(!session.file_path){
   try{await post("/api/project/save",{project:built.envelope});}
   catch(error){
    if(codeOf(error)&&codeOf(error)!=="PROJECT_SAVE_PATH_REQUIRED"){
     toast(error.message||"保存失败",true);return {ok:false,code:codeOf(error),message:error.message||""};
    }
   }
   toast("当前工程没有路径，请另存为");
   return {ok:false,code:"PROJECT_SAVE_PATH_REQUIRED",needsPath:true};
  }
  const frozen=session.generation;
  session.mutatedDuringSave=false;
  built.envelope.generation=frozen;
  const saved=await window.GWSystem.blocking("正在保存工程","bar",async wait=>{
   wait.step("校验",0);wait.step("写临时文件");
   const response=await post("/api/project/save",{project:built.envelope});
   wait.step("重验");wait.step("替换",100);return response;
  });
  return acceptSave(saved,frozen,session.file_path);
 }catch(error){toast("工程保存未完成："+(error.message||codeOf(error)),true);
  return {ok:false,code:codeOf(error),message:error.message||""};}
 finally{session.operation=outer;}
}
function validProjectFileName(name){
 if(typeof name!=="string"||name!==name.trim()||name.length<6||name.length>100)return false;
 if(!name.toLowerCase().endsWith(".zgis"))return false;
 if(/[<>:"/\\|?*\u0000-\u001f]/.test(name)||name.startsWith("."))return false;
 const stem=name.slice(0,-".zgis".length);
 if(!stem||/[. ]$/.test(stem)||RESERVED.has(stem.toUpperCase()))return false;
 return true;
}
function joinPath(dir,name){
 const sep=String(dir).includes("\\")?"\\":"/";
 return String(dir).replace(/[\\/]+$/,"")+sep+name;
}
function samePath(a,b){
 const norm=value=>String(value||"").replace(/\//g,"\\").replace(/\\+$/,"").toLowerCase();
 return norm(a)===norm(b);
}
function el(tag,className,text){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(text!=null)node.textContent=text;
 return node;
}
function openDialog(title,command){
 const backdrop=document.createElement("div");backdrop.className="gw-backdrop";
 const section=document.createElement("section");section.className="gw-dialog";
 section.setAttribute("role","dialog");section.setAttribute("aria-modal","true");section.setAttribute("aria-label",title);
 const header=document.createElement("header");header.className="gw-dialog-head";
 const titles=document.createElement("div");
 titles.append(el("span","gw-mini-label","GEOWORKSPACE / PROFESSIONAL GIS"),el("h3","",title));
 const closer=el("button","gw-x","✕");closer.type="button";closer.setAttribute("aria-label","关闭");
 header.append(titles,closer);
 const body=document.createElement("div");body.className="gw-dialog-body";
 const foot=document.createElement("footer");foot.className="gw-dialog-foot";
 section.append(header,body,foot);backdrop.append(section);document.body.append(backdrop);
 window.GWInteraction?.dialogOpened?.(command||"gis.project.open");
 let closed=false;
 function close(){if(closed)return;closed=true;backdrop.remove();window.GWInteraction?.dialogClosed?.();}
 const dismiss=()=>{backdrop._gwDismiss?.();close();};
 closer.onclick=dismiss;
 backdrop.addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();dismiss();}});
 return {backdrop,body,foot,close,section};
}
function askChoice(title,message,spec,command){
 return new Promise(resolve=>{
  const dlg=openDialog(title,command);
  dlg.body.append(el("p","gw-hint",message));
  let settled=false;
  const finish=value=>{if(settled)return;settled=true;dlg.close();resolve(value);};
  dlg.backdrop._gwDismiss=()=>finish(spec.dismiss);
  for(const item of spec.items){
   const button=el("button",item.primary?"gw-btn gw-primary":"gw-btn",item.text);
   button.type="button";if(item.focus)button.dataset.gwFocus="1";
   button.onclick=()=>finish(item.value);dlg.foot.append(button);
  }
  (dlg.foot.querySelector("[data-gw-focus]")||dlg.foot.querySelector("button"))?.focus();
 });
}
function askUnsaved(){
 return askChoice("关闭工程","当前工程有未保存的修改。",{
  dismiss:"cancel",
  items:[
   {text:"保存并关闭",value:"save"},
   {text:"不保存并关闭",value:"discard"},
   {text:"取消",value:"cancel",focus:true}
  ]
 },"gis.project.close");
}
function askName(){
 return new Promise(resolve=>{
  const dlg=openDialog("新建工程","gis.project.create");
  const field=el("label","gw-field","工程名称 ");
  const input=document.createElement("input");input.maxLength=100;input.value="未命名工程";input.setAttribute("aria-label","工程名称");
  field.append(input);
  dlg.body.append(field,el("p","gw-hint","只在内存中新建工程，不会写磁盘，也不会写入 GDB。"));
  const finish=value=>{dlg.close();resolve(value);};
  dlg.backdrop._gwDismiss=()=>finish(null);
  const cancel=el("button","gw-btn","取消");cancel.type="button";cancel.onclick=()=>finish(null);
  const ok=el("button","gw-btn gw-primary","新建");ok.type="button";
  ok.onclick=()=>{
   const name=input.value.trim();
   if(!name||name.length>100){toast("请输入工程名称",true);return;}
   finish(name);
  };
  dlg.foot.append(cancel,ok);input.focus();
 });
}
function askProjectPassword(confirmNew=false){
 return new Promise(resolve=>{
  const dlg=openDialog(confirmNew?"设置加密工程密码":"解密工程","gis.project.open");
  dlg.body.append(el("p","gw-hint",confirmNew?
     "请设置至少12字符的密码；跨电脑打开需要它。密码遗失后无法恢复。":
     "请输入创建工程时设置的密码。工程密码不会写入本地设置。"));
  const label=el("label","gw-field","工程密码");
  const input=el("input","gw-secret");input.type="password";input.autocomplete="off";
  input.minLength=12;input.maxLength=256;label.append(input);dlg.body.append(label);
  let repeated=null;
  if(confirmNew){
   const confirm=el("label","gw-field","确认密码");
   repeated=el("input","gw-secret");repeated.type="password";repeated.autocomplete="off";
   repeated.maxLength=256;confirm.append(repeated);dlg.body.append(confirm);
  }
  let settled=false;
  const finish=v=>{if(settled)return;settled=true;
    input.value="";if(repeated)repeated.value="";dlg.close();resolve(v);};
  dlg.backdrop._gwDismiss=()=>finish(null);
  const cancel=el("button","gw-btn","取消");cancel.type="button";cancel.onclick=()=>finish(null);
  const ok=el("button","gw-btn gw-primary",confirmNew?"创建加密密码":"打开加密工程");ok.type="button";
  ok.onclick=()=>{const value=input.value;
   if(value.length<12||value.length>256){toast("密码需要12～256字符",true);return;}
   if(repeated&&repeated.value!==value){toast("两次密码不一致",true);return;}
   finish(value);
  };
  dlg.foot.append(cancel,ok);input.focus();
 });
}
function chooseProjectPath(mode){
 return new Promise(resolve=>{
  const save=mode==="save-as";
  const dlg=openDialog(save?"工程另存为":"打开工程",save?"gis.project.save-as":"gis.project.open");
  let settled=false;
  const finish=value=>{if(settled)return;settled=true;dlg.close();resolve(value);};
  dlg.backdrop._gwDismiss=()=>finish(null);
  dlg.body.append(el("p","gw-hint",save
   ?"另存为 .zgis 便携工程（默认无需密码）。同盘数据按工程位置保存相对路径；不会自动复制数据。"
   :"支持 .zgis 便携/加密工程及旧版 .zgproj.json 只读导入。"));
  const pathRow=document.createElement("div");pathRow.className="gw-path-row";
  const up=el("button","gw-btn","↑ 上级");up.type="button";
  const pathInput=document.createElement("input");pathInput.setAttribute("aria-label","当前目录");
  const go=el("button","gw-btn","前往");go.type="button";
  pathRow.append(up,pathInput,go);
  const list=document.createElement("div");list.className="gw-browser-list";
  const info=el("div","gw-info","正在读取目录");
  dlg.body.append(pathRow,list,info);
  let nameInput=null;
  if(save){
   const field=el("label","gw-field","文件名 ");
   nameInput=document.createElement("input");nameInput.maxLength=100;nameInput.value="未命名工程.zgis";
   nameInput.setAttribute("aria-label","工程文件名");field.append(nameInput);dlg.body.append(field);
  }
  let current={path:"",parent:"",items:[],selected:""};
  function render(data){
   current={path:data.path||"",parent:data.parent||"",items:data.items||[],selected:"",createAllowed:!!data.createAllowed};
   pathInput.value=current.path;list.replaceChildren();
   const visible=current.items.filter(item=>item.folder||(save?/\.zgis$/i:/\.(?:zgis|zgproj\.json)$/i).test(item.name||""));
   if(!visible.length)list.append(el("div","gw-empty","当前目录没有工程文件"));
   for(const item of visible){
    const row=el("button","gw-file-row",item.name+(item.folder?"\\":""));row.type="button";
    row.onclick=()=>{
     list.querySelectorAll(".selected").forEach(node=>node.classList.remove("selected"));
     row.classList.add("selected");
     current.selected=item.folder?"":item.path;
     if(!item.folder&&nameInput)nameInput.value=item.name;
    };
    row.ondblclick=()=>{
     if(item.folder)navigate(item.path);
     else if(!save)finish(item.path);
     else if(nameInput)nameInput.value=item.name;
    };
    list.append(row);
   }
   info.textContent="双击目录进入；工程文件不会当成 GIS 数据导入。";
  }
  async function navigate(path){
   try{render(await window.GWSystem.api("/api/fs/list?path="+encodeURIComponent(path||"")));}
   catch(error){info.textContent="目录读取失败："+(error.message||"未知错误");}
  }
  up.onclick=()=>navigate(current.parent||"");
  go.onclick=()=>navigate(pathInput.value);
  pathInput.addEventListener("keydown",event=>{if(event.key==="Enter")navigate(pathInput.value);});
  const browse=el("button","gw-btn",save?"浏览目标目录…":"浏览工程文件…");browse.type="button";
  browse.onclick=async()=>{
   if(typeof window.GWPathPicker?.pick!=="function"){toast("路径浏览器不可用",true);return;}
   const chosen=await window.GWPathPicker.pick({
    mode:save?"folder":"project",
    title:save?"选择另存为工程的目标目录":"选择要打开的工程文件",
    initialPath:pathInput.value||current.path||"",
    workspaceOnly:false
   });
   if(!chosen||settled)return;
   if(save){await navigate(chosen);return;}
   if(!/\.(?:zgis|zgproj\.json)$/i.test(chosen)){toast("请选择工程文件",true);return;}
   finish(chosen);
  };
  const cancel=el("button","gw-btn","取消");cancel.type="button";cancel.onclick=()=>finish(null);
  const ok=el("button","gw-btn gw-primary",save?"保存":"打开");ok.type="button";
  ok.onclick=async()=>{
   if(!save){if(!current.selected){toast("请先选择工程文件",true);return;}finish(current.selected);return;}
   const name=nameInput.value.trim();
   if(!validProjectFileName(name)){toast("工程文件名须以 .zgis 结尾，长度不超过 100",true);return;}
   if(!current.path){toast("请先进入要保存的目录",true);return;}
   const exists=current.items.some(item=>!item.folder&&String(item.name||"").toLowerCase()===name.toLowerCase());
   if(exists){
    const choice=await askChoice("替换工程文件","该工程文件已存在。继续保存会先备份再替换，不会修改 GDB。",{
     dismiss:"cancel",items:[{text:"取消",value:"cancel",focus:true},{text:"替换",value:"replace",primary:true}]
    },"gis.project.save-as");
    if(choice!=="replace")return;
   }
   finish({path:joinPath(current.path,name),overwrite:exists});
  };
  dlg.foot.append(browse);
  dlg.foot.append(cancel,ok);cancel.focus();
  window.GWSystem.api("/api/fs/list?path=").then(data=>{
   if(settled)return;
   if(data.workspace)return navigate(data.workspace);
   render(data);
  }).catch(error=>{info.textContent="目录读取失败："+(error.message||"未知错误");});
 });
}
async function doSaveAs(preselected=null){
 const outer=session.operation;
 session.operation="saving";
 try{
  if(!session.project_id){toast("请先新建或打开工程",true);return {ok:false,code:"PROJECT_SAVE_PATH_REQUIRED"};}
  const selection=preselected||await chooseProjectPath("save-as");
  if(!selection)return {ok:false,code:"PROJECT_SAVE_AS_CANCELLED"};
  const picked=typeof selection==="string"?selection:selection.path;
  const overwrite=selection?.overwrite===true;
  if(session.file_path&&samePath(picked,session.file_path))return await doSave();
  if(!/\.zgis$/i.test(String(picked||""))){
   toast("只能另存为 .zgis",true);return {ok:false,code:"PROJECT_PATH_UNSAFE"};
  }
  const password=typeof preselected?.password==="string"&&preselected.password?preselected.password:"";
  const removePwd=preselected?.remove_password===true||preselected?.encrypt===false;
  const built=buildEnvelope();
  showWarnings(built.warnings);
  const frozen=session.generation;
  session.mutatedDuringSave=false;
  built.envelope.generation=frozen;
  const saved=await window.GWSystem.blocking("正在另存工程","bar",async wait=>{
   wait.step("校验",0);wait.step("写临时文件");
   const reqBody={path:picked,project:built.envelope,overwrite};
   if(password)reqBody.password=password;
   else if(removePwd)reqBody.remove_password=true;
   const response=await post("/api/project/save-as",reqBody);
   wait.step("重验");wait.step("替换",100);return response;
  });
  return acceptSave(saved,frozen,picked);
 }catch(error){toast("工程另存为未完成："+(error.message||codeOf(error)),true);
  return {ok:false,code:codeOf(error),message:error.message||""};}
 finally{if(session.operation==="saving")session.operation=outer;}
}
function persistedLayerCount(project){
 const docs=Array.isArray(project?.documents)?project.documents:[];
 return docs.reduce((sum,doc)=>sum+(Array.isArray(doc?.layers)?doc.layers.length:0),0);
}
async function restoreServerProject(project,projectPath,wait=null){
 session._restoring=true;
 try{
  // Open and create pass their own bar. A restore that arrives without one
  // still keeps every saved layer inside a single dialog.
  if(!wait&&persistedLayerCount(project)>1&&typeof window.GWSystem?.blocking==="function"){
   return await window.GWSystem.blocking("正在恢复工程图层","bar",async handle=>{
    handle.step("正在恢复地图",0);
    const warnings=await window.GWDocuments.restoreSnapshot(project,{projectPath,wait:handle});
    window.GWLayouts?.restoreSnapshot?.(project?.layouts||[],{activeLayoutId:project?.active_layout_id||null});
    const missing=(warnings||[]).some(item=>item?.code==="PROJECT_SOURCE_MISSING");
    handle.step(missing?"已完成，部分图层未载入":"工程图层已恢复",100);
    return warnings;
   });
  }
  const options={projectPath};
  if(wait)options.wait=wait;
  const warnings=await window.GWDocuments.restoreSnapshot(project,options);
  window.GWLayouts?.restoreSnapshot?.(project?.layouts||[],{activeLayoutId:project?.active_layout_id||null});
  return warnings;
 }finally{session._restoring=false;}
}
function blankSnapshot(){
 return {active_document_id:"map-1",documents:[{id:"map-1",name:"地图视图",order:0,
  view:{center:[32.05372,118.7735],zoom:15},layers:[],bookmarks:[],markers:[],graphics:[],tool_results:[]}],
  layouts:[],active_layout_id:null};
}
async function confirmDirtyForReplace(){
 if(!session.project_id||!session.is_dirty)return {ok:true};
 const decision=await askUnsaved();
 if(decision!=="save"&&decision!=="discard")return {ok:false,code:"PROJECT_CLOSE_CANCELLED"};
 if(decision==="save"){
  const saved=await doSave();
  const followed=saved.needsPath?await doSaveAs():saved;
  if(!followed.ok||session.is_dirty)return {ok:false,code:followed.code||"PROJECT_CHANGED_DURING_SAVE"};
 }
 return {ok:true};
}
async function dropServerSession(){
 if(!session.project_id)return {ok:true};
 try{await post("/api/project/close",{decision:"discard"});}
 catch(error){toast(error.message||"关闭当前工程失败",true);return {ok:false,code:codeOf(error),message:error.message||""};}
 clearSession();return {ok:true};
}
async function runLocked(name,fn){
 if(session.operation!=="idle"){toast("已有工程操作正在进行",true);return {ok:false,code:"PROJECT_OPERATION_BUSY"};}
 session.operation=name;notifyProject();
 try{return await fn();}
 finally{session.operation="idle";notifyProject();}
}
async function ensureMapSession(){
  if(session.operation!=="idle")return {ok:false,code:"PROJECT_OPERATION_BUSY"};
  if(session.project_id)return {ok:true,created:false};
  return runLocked("creating",async()=>{
   const reply=await post("/api/project/create",{name:"未命名工程"}),project=reply.project||{};
   if(!project.project_id)throw Error("工程会话创建失败");
   bindSession({project_id:project.project_id,name:project.name||"未命名工程",file_path:"",
    is_new:true,is_dirty:true,generation:Number(project.generation)||1,savedGeneration:0});
   return {ok:true,created:true};
  });
 }
 async function create(spec=null){
 return runLocked("creating",async()=>{
  const released=await confirmDirtyForReplace();if(!released.ok)return released;
  const name=spec&&typeof spec==="object"?String(spec.name||"").trim():await askName();
  if(!name)return {ok:false,code:"PROJECT_CLOSE_CANCELLED"};
  if(spec?.path&&(!validProjectFileName(String(spec.path||"").split(/[\\/]/).at(-1))||String(spec.path).length>1024)){
   toast("新建工程路径或文件名不符合安全要求",true);
   return {ok:false,code:"PROJECT_PATH_UNSAFE"};
  }
  if(spec?.parent){
   const password=typeof spec.password==="string"&&spec.password?spec.password:"";
   // The server creates one dedicated folder and file transactionally.
   const result=await window.GWSystem.blocking("正在新建工程目录","bar",async wait=>{
    wait.step("检查目录和名称",0);
    const reqBody={name,parent:String(spec.parent),decision:"discard"};
    if(password)reqBody.password=password;
    const reply=await post("/api/project/create-in-folder",reqBody);
    const newProject=reply.project||{};
    bindSession({project_id:newProject.project_id,name:newProject.name||name,
     file_path:reply.file_path||"",is_new:false,is_dirty:false,encrypted:Boolean(reply.encrypted),
     generation:Number.isInteger(newProject.generation)?newProject.generation:1,
     savedGeneration:Number.isInteger(newProject.generation)?newProject.generation:1,saved_at:newProject.saved_at||""});
    wait.step("已创建工程文件");
    await restoreServerProject(newProject,reply.file_path||"",wait);
    wait.step("工程目录已就绪",100);
    return reply;
   });
   toast("已创建独立项目目录及工程文件");
   return {ok:true,project:result.project||{}};
  }
  const dropped=await dropServerSession();if(!dropped.ok)return dropped;
  const created=await post("/api/project/create",{name});
  const project=created.project||{};
  bindSession({project_id:project.project_id,name:project.name||name,file_path:created.file_path||"",
   is_new:created.is_new!==false,is_dirty:created.is_dirty!==false,
   generation:Number.isInteger(project.generation)?project.generation:1,savedGeneration:Number.isInteger(project.generation)?project.generation:1,saved_at:project.saved_at||""});
  await restoreServerProject(project,"");
  if(spec?.path){
   const saved=await doSaveAs({path:String(spec.path),overwrite:false,password:spec.password});
   if(!saved.ok){
    toast("已创建内存工程，但尚未成功保存。请更换保存位置后另存为。",true);
    return {ok:false,code:saved.code||"PROJECT_SAVE_PATH_REQUIRED",partial:true,message:saved.message||""};
   }
  }
  toast(spec?.path?"已创建并保存工程":"已新建工程");
  return {ok:true,project};
 });
}
async function open(selectedPath=null){
  if(!selectedPath&&window.GWBackstage?.selectPage){
   if(!window.GWBackstage.isOpen)window.GWBackstage.open();
   if(window.GWBackstage.isOpen){window.GWBackstage.selectPage("open");return {ok:false,code:"PROJECT_OPEN_PAGE_SHOWN"};}
  }
 return runLocked("opening",async()=>{
  const released=await confirmDirtyForReplace();if(!released.ok)return released;
  const picked=selectedPath&&typeof selectedPath==="object"?selectedPath.path:(selectedPath||await chooseProjectPath("open"));
  if(!picked)return {ok:false,code:"PROJECT_CLOSE_CANCELLED"};
  if(!/\.(?:zgis|zgproj\.json)$/i.test(String(picked))){
   toast("请选择 .zgis 或旧版工程文件",true);return {ok:false,code:"PROJECT_SCHEMA_INVALID"};
  }
  const isZgis=/\.zgis$/i.test(String(picked));
  let password=(typeof selectedPath==="object"&&typeof selectedPath?.password==="string"&&selectedPath.password)?selectedPath.password:"";
  const runOpen=async pwd=>window.GWSystem.blocking("正在打开工程","bar",async wait=>{
   wait.step("正在校验工程文件",0);
   const reqBody={path:picked,decision:"discard"};
   if(pwd)reqBody.password=pwd;
   const response=await post("/api/project/open",reqBody);
   const project=response.project||{};
   bindSession({project_id:project.project_id,name:project.name||"",file_path:response.file_path||picked,
    is_new:false,is_dirty:Boolean(response.is_dirty),encrypted:Boolean(response.encrypted),
    generation:Number.isInteger(project.generation)?project.generation:1,
    savedGeneration:Number.isInteger(project.generation)?project.generation:1,saved_at:project.saved_at||""});
   wait.step("正在恢复地图");
   const warnings=await restoreServerProject(project,picked,wait);
   const missing=(warnings||[]).some(item=>item?.code==="PROJECT_SOURCE_MISSING");
   wait.step(missing?"已打开，部分图层未载入":"工程已打开",100);
   return {project,warnings,encrypted:Boolean(response.encrypted)};
  });
  let opened;
  try{
   opened=await runOpen(password);
  }catch(err){
   if(isZgis&&!password&&codeOf(err)==="PROJECT_PASSWORD_REQUIRED"){
    password=await askProjectPassword(false);
    if(!password)return {ok:false,code:"PROJECT_CLOSE_CANCELLED"};
    opened=await runOpen(password);
   }else{throw err;}
  }
  showWarnings(opened.warnings);
  toast(opened.encrypted?"加密工程已解密打开":(isZgis?"工程已打开":"已只读导入旧版工程，请另存为 .zgis"));
  return {ok:true,project:opened.project,warnings:opened.warnings};
 });
}
async function save(){
 return runLocked("saving",async()=>{const saved=await doSave();return saved.needsPath?doSaveAs():saved;});
}
async function saveAs(){
 return runLocked("saving",async()=>doSaveAs());
}
async function close(){
 return runLocked("closing",async()=>{
  if(!session.project_id){toast("当前没有打开的工程");return {ok:true};}
  let decision="discard";
  if(session.is_dirty){
   decision=await askUnsaved();
   if(decision!=="save"&&decision!=="discard")return {ok:false,code:"PROJECT_CLOSE_CANCELLED"};
   if(decision==="save"){
    const saved=await doSave();
    const followed=saved.needsPath?await doSaveAs():saved;
    if(!followed.ok||session.is_dirty)return {ok:false,code:followed.code||"PROJECT_CHANGED_DURING_SAVE"};
   }
  }
  await post("/api/project/close",{decision:decision==="save"?"save":"discard"});
  clearSession();
  session._restoring=true;
  try{await window.GWDocuments.restoreSnapshot(blankSnapshot());}
  finally{session._restoring=false;}
  toast("工程已关闭");
  return {ok:true};
 });
}
async function validate(){
 return runLocked("opening",async()=>{
  if(!session.project_id){toast("请先新建或打开工程",true);return {ok:false,code:"PROJECT_SCHEMA_INVALID"};}
  const built=buildEnvelope();
  showWarnings(built.warnings);
  const result=await post("/api/project/validate",{project:built.envelope});
  toast("工程校验通过");
  return {ok:true,result,warnings:built.warnings};
 });
}
function cleanupClientBeforeHostExit(){
 try{window.GWDiagnostics?.pause?.();}catch(_){}
 try{window.GWViewport?.cancel?.();}catch(_){}
 try{window.GWDrawPreview?.cancel?.();}catch(_){}
 try{window.GWLabels07?.dispose?.();}catch(_){}
 try{window.GeoWorkspace?.state?.map?.raw?.remove?.();}catch(_){}
}
async function requestHostClose(){
 if(session.operation!=="idle"){
  toast("工程操作尚未完成，请先结束当前操作",true);
  return false;
 }
 if(typeof window.GWEditor?.guardClose==="function"){
  const editorOk=await window.GWEditor.guardClose();
  if(!editorOk)return false;
 }
 if(window.GeoWorkspaceTasks?.hasActiveTasks?.()){
  const proceed=await new Promise(resolve=>{
   const backdrop=document.createElement("div");
   backdrop.className="gw-backdrop";
   backdrop.innerHTML='<div class="gw-dialog" style="width:min(440px,94vw)">'
    +'<div class="gw-dialog-head"><div><div class="gw-mini-label">EXIT GUARD</div><h3>仍有后台任务正在运行</h3></div>'
    +'<button type="button" class="gw-x" data-act="cancel" aria-label="关闭">×</button></div>'
    +'<div class="gw-dialog-body"><p class="gw-info" style="margin:0">当前有正在执行的空间分析、导出或建索引任务。现在退出将中止这些任务并释放本地计算资源，确定要退出吗？</p></div>'
    +'<div class="gw-dialog-foot"><button type="button" class="gw-btn" data-act="cancel">继续等待</button>'
    +'<button type="button" class="gw-btn gw-primary" data-act="confirm">取消任务并退出</button></div></div>';
   const done=ok=>{backdrop.remove();resolve(ok);};
   backdrop.addEventListener("click",ev=>{
    const act=ev.target.closest("[data-act]")?.dataset.act;
    if(act==="confirm")done(true);
    else if(act==="cancel")done(false);
   });
   document.body.append(backdrop);
  });
  if(!proceed)return false;
  try{await window.GeoWorkspaceTasks.cancelAllActive?.();}catch(_){}
 }
 if(session.project_id&&session.is_dirty){
  const result=await close();
  if(result?.ok!==true)return false;
 }
 cleanupClientBeforeHostExit();
 return true;
}
async function _legacyRequestHostCloseUnused(){
 if(session.operation!=="idle"){
  toast("工程操作尚未完成，请先结束当前操作",true);
  return false;
 }
 if(!session.project_id||!session.is_dirty)return true;
 const result=await close();
 return result?.ok===true;
}
function watchMap(){
 const timer=setInterval(()=>{
  const map=window.GeoWorkspace?.state?.map;
  if(!map||typeof map.on!=="function"||map.__gwProjectMove)return;
  map.__gwProjectMove=true;clearInterval(timer);map.on("moveend",()=>noteEdit());
 },400);
}
document.addEventListener("click",event=>{
 if(event.target?.classList?.contains("layer-check"))noteEdit();
},true);
document.addEventListener("input",event=>{
 const id=event.target?.id;
 if(id==="symbol-color"||id==="symbol-opacity")noteEdit();
},true);
watchMap();
window.GWExtensions.install(manifest,{
 "gis.project.create":()=>create(),
 "gis.project.open":()=>open(),
 "gis.project.save":()=>save(),
 "gis.project.save-as":()=>saveAs(),
 "gis.project.close":()=>close(),
 "gis.project.validate":()=>validate()
});
renderDirty();
window.GWProject=Object.freeze({
 manifest,ensureMapSession,create,open,save,saveAs,close,validate,requestHostClose,noteEdit,pushQuiet,popQuiet,bindSession,commitSaved,
 get session(){return snapshotSession();}
});
})();
