/* GeoWorkspace shared UI governance: only owner for controls, themes and native-menu policy.
 * GIS command dispatch still uses the existing GWInteraction authoritative state.
 * This file registers no diagnostics/loggers/heartbeat observers. */
(()=>{
"use strict";
if(window.GWUI)return;
const $=id=>document.getElementById(id);
const TOOL_IDS=new Set(["navpan","select","selectpolygon","identify","marker","point","line","polygon","measure","measurearea","measurefeature","selectbox","zoomboxin","zoomboxout"]);
const registered=new Map(),elements=new WeakMap();
class GWControl {
 constructor(id,{label="",kind="control"}={}){
  if(!id||typeof id!=="string")throw TypeError("控件必须有唯一标识");
  this.id=id;this.label=label;this.kind=kind;
 }
 bind(el){
  if(!(el instanceof HTMLButtonElement))return;
  elements.set(el,this);
  el.classList.add("gw-controlled");
  el.dataset.gwKind=this.kind;
  if(!el.title&&this.label)el.title=this.label;
 }
 execute(){return false;}
}
class GWCommand extends GWControl {
 constructor(id,label){super(id,{label,kind:"command"});}
 execute(){if(!isEnabled(this.id))return false;if(this.run)return this.run();const app=window.GeoWorkspace;return app?.command?.(this.id);}
}
class GWTool extends GWControl {
 constructor(id,label){super(id,{label,kind:"tool"});}
 execute(){if(!isEnabled(this.id))return false;if(this.run){const result=this.run();return result===undefined?true:result;}return window.GWInteraction?.setTool?.(this.id)??false;}
}
const catalog={
 navpan:"平移",select:"选择要素",selectpolygon:"多边形选择",identify:"识别要素",
 marker:"地图标记",point:"创建点",line:"创建线",polygon:"创建面",
 measure:"测量距离",measurearea:"测量面积",measurefeature:"测量要素",selectbox:"框选",
 zoomboxin:"框放大",zoomboxout:"框缩小"
};
for(const [key,name] of Object.entries(catalog))registered.set(key,new GWTool(key,name));
function resolve(id,label=""){
 if(!id||typeof id!=="string")return null;
 if(!registered.has(id))registered.set(id,new GWCommand(id,label||id));
 const item=registered.get(id);
 if(label&&!item.label)item.label=label;
 return item;
}
function register(id,instance){
 if(!(instance instanceof GWControl)||instance.id!==id||registered.has(id))return false;
 registered.set(id,instance);return true;
}
function bind(root=document){
 const nodes=[];
 if(root instanceof HTMLButtonElement)nodes.push(root);
 if(root?.querySelectorAll)nodes.push(...root.querySelectorAll("button"));
 for(const button of nodes){
  if(elements.has(button))continue;
  const id=button.dataset.command;
  const label=button.getAttribute("aria-label")||button.title||button.textContent?.trim().replace(/\s+/g," ").slice(0,50)||"操作";
  const ctrl=id?resolve(id,label):new GWControl(button.id||"ui:"+label,{label});
  ctrl.bind(button);
 }
 refreshAvailability(root);
}
function configure(id,{kind="command",label="",canExecute,execute}={}){
 const prior=resolve(id,label);
 const Constructor=kind==="tool"?GWTool:GWCommand;
 const control=prior instanceof Constructor&&prior.kind===kind?prior:new Constructor(id,label||prior?.label||id);
 if(label)control.label=label;
 if(canExecute!==undefined){if(typeof canExecute!=="function")throw TypeError("命令可用性必须是状态函数");control.availability=canExecute;}
 if(execute!==undefined){if(typeof execute!=="function")throw TypeError("命令执行器必须是函数");control.run=execute;}
 registered.set(id,control);refreshAvailability();return control;
}
function isEnabled(id){
 const control=registered.get(id);if(!control||typeof control.availability!=="function")return true;
 try{return control.availability()===true;}catch(error){window.GWDiagnostics?.emit?.("web.ui","ERROR","UI_COMMAND_AVAILABILITY_FAILED",String(error.message||error));return false;}
}
function refreshAvailability(root=document){
 const buttons=[];if(root instanceof HTMLButtonElement)buttons.push(root);if(root?.querySelectorAll)buttons.push(...root.querySelectorAll("button[data-command]"));
 for(const button of buttons){const control=registered.get(button.dataset.command);if(!control||typeof control.availability!=="function")continue;
  if(elements.get(button)!==control)control.bind(button);
  const disabled=!isEnabled(control.id);if(button.disabled!==disabled)button.disabled=disabled;
  button.setAttribute("aria-disabled",String(disabled));
 }
}
function invoke(id, params){
 const controller=resolve(id);
 if(!controller||!isEnabled(id))return false;
 if(!(controller instanceof GWTool)&&params&&typeof params==="object"&&!Array.isArray(params))window.GWExtensions?.prime?.(id, params);
 if(controller instanceof GWTool)return Boolean(controller.execute());
 return controller.execute();
}
// Two intentionally separate, user-selected design systems. No OS/theme auto mode.
const themes=new Set(["light","dark"]);
let choice="light";
try{choice=localStorage.getItem("gw.ui.theme.v13")||"light";}catch(_){}
if(!themes.has(choice))choice="light"; // Migrate legacy "system" preference.
function effective(){return choice;}
function applyTheme(){
 document.documentElement.dataset.gwTheme=effective();
 document.documentElement.dataset.gwThemeChoice=choice;
 document.querySelectorAll("[data-gw-theme-option]").forEach(b=>{
  const active=b.dataset.gwThemeOption===choice;
  b.classList.toggle("is-active",active);
  b.setAttribute("aria-pressed",String(active));
 });
 const control=$("gw-theme-switch");if(control)control.value=choice;
 const loginControl=$("zg-login-theme-switch");if(loginControl)loginControl.value=choice;
 document.querySelector('meta[name="theme-color"]')?.setAttribute("content",effective()==="light"?"#f5f7fa":"#0c1522");
 try{window.chrome?.webview?.postMessage?.({type:"gw-theme",value:effective()});}
 catch(_){ /* Standalone browser has no native host. */ }
}
function setTheme(value){
 if(!themes.has(value))throw Error("尚未注册此配色。新增主题需先补充《统一UI设计规范》的色板令牌、组件规则与两主题回归测试："+value);
 const previous=choice;
 choice=value;
 try{localStorage.setItem("gw.ui.theme.v13",choice);}catch(_){}
 const commit=()=>{
  // Keep storage, both selectors and native WPF caption synchronous.
  applyTheme();
  window.GWDiagnostics?.emit("web.ui","INFO","THEME_CHANGED","切换外观模式："+({light:"日间",dark:"夜间"}[choice]));
 };
 if(previous!==value&&window.ZGBlinds?.switchTheme)
  window.ZGBlinds.switchTheme(previous,value,commit);
 else commit();
}
function textTarget(target){
 const el=target instanceof Element?target:(target?.parentElement||null);
 if(!el)return false;
 return Boolean(el.closest('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="button"]):not([type="submit"]),textarea,[contenteditable="true"],[contenteditable=""],pre,code,.gw-copyable,.gw-selectable,[data-selectable="true"],.gw-diag-detail,.gw-identify-coord'));
}
document.addEventListener("selectstart",e=>{
 if(!textTarget(e.target))e.preventDefault();
},true);
const menu=document.createElement("div");
menu.id="gw-global-context";menu.className="gw-global-context";menu.hidden=true;
menu.setAttribute("role","menu");
document.body.append(menu);
let menuHandlers=[],menuAnchor=null,menuTrail=[];
function hideMenu(restore=false){
 menu.hidden=true;menu.replaceChildren();menuHandlers=[];menuTrail=[];
 if(restore&&menuAnchor?.isConnected)menuAnchor.focus?.({preventScroll:true});
 menuAnchor=null;
}
function menuOpen(x,y,items,anchor=null){
 hideMenu();
 menuAnchor=anchor;
 drawMenu(x,y,items);
}
function drawMenu(x,y,items){
 const frag=document.createDocumentFragment();
 items.forEach((item,i)=>{
  if(item.separator){const sep=document.createElement("hr");sep.setAttribute("role","separator");frag.append(sep);return;}
  const b=document.createElement("button");b.type="button";b.role="menuitem";b.textContent=item.label;b.dataset.index=String(i);
  b.disabled=Boolean(item.disabled);
  if(item.children){b.setAttribute("aria-haspopup","menu");b.append(" ›");}
  if(item.note){const note=document.createElement("small");note.textContent=item.note;b.append(note);}
  frag.append(b);
 });
 menu.replaceChildren(frag);
 menuHandlers=items;
 menu.hidden=false;
 menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+"px";
 menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+"px";
 bind(menu);
 menu.querySelector("button:not(:disabled)")?.focus({preventScroll:true});
}
menu.addEventListener("click",e=>{
 const button=e.target.closest("button[data-index]");if(!button)return;
 const action=menuHandlers[Number(button.dataset.index)];
 if(!action||action.disabled)return;
 const {left,top}=menu.getBoundingClientRect();
 if(action.children){
  menuTrail.push(menuHandlers);
  drawMenu(left,top,[{label:"‹ 返回",back:true},...action.children]);
 }else if(action.back){
  drawMenu(left,top,menuTrail.pop());
 }else{
  hideMenu(true);
  void Promise.resolve().then(()=>action.run?.()).catch(error=>{
   window.GWDiagnostics?.emit("web.ui","ERROR","CONTEXT_MENU_ACTION_FAILED",error.message||"菜单操作失败");
   window.GeoWorkspace?.toast?.(error.message||"菜单操作失败",true);
  });
 }
});
document.addEventListener("contextmenu",e=>{
 // Suppress Chromium/Edge's bright default menu everywhere, including text.
 e.preventDefault();
 const target=e.target instanceof Element?e.target:null;
 if(!target)return;
 if(target.closest("#gis-context-menu,#gw-global-context,.gw-cat-menu"))return;
 if(!textTarget(target)&&target.closest(".gw-attr-table :is(th,td)")){hideMenu();return;}
 if(target.closest("#map-stage,#left-layers,#layer-list,#gw-cat-tree,.tree-project,.tree-group-heading,.data-table tbody tr[data-feature]")){
  hideMenu();return; // GIS project owns these menus.
 }
 if(target.closest("textarea,[contenteditable],input:not([type=password]):not([type=file]):not([type=checkbox]):not([type=radio])")){
  const input=target.closest("textarea,[contenteditable],input:not([type=password]):not([type=file]):not([type=checkbox]):not([type=radio])");
  const start=typeof input.selectionStart==="number"?input.selectionStart:0;
  const end=typeof input.selectionEnd==="number"?input.selectionEnd:start;
  const selectedText=typeof input.value==="string"?input.value.slice(start,end):window.getSelection()?.toString()||"";
  const editable=!input.disabled&&!input.readOnly;
  menuOpen(e.clientX,e.clientY,[
   {label:"复制",run:async()=>{if(!selectedText)return;
     try{await navigator.clipboard.writeText(selectedText);}catch(_){input.focus();document.execCommand("copy");}}},
   {label:"粘贴",run:async()=>{
    if(!editable)return;
    try{
     const text=await navigator.clipboard.readText();
     input.focus();
     if(input.setRangeText&&typeof input.selectionStart==="number"){
      input.setRangeText(text,start,end,"end");
      input.dispatchEvent(new Event("input",{bubbles:true}));
     }else document.execCommand("insertText",false,text);
    }catch(_){window.GWDiagnostics?.emit("web.ui","WARNING","CLIPBOARD_DENIED","剪贴板读取权限不足");}
   }},
   {label:"全选",run:()=>{input.focus();input.select?.();}}
  ]);
 }else if(textTarget(target)){
  const selectedText=window.getSelection()?.toString()||"";
  if(selectedText){
   menuOpen(e.clientX,e.clientY,[{label:"复制选中内容",run:async()=>{
    try{await navigator.clipboard.writeText(selectedText);}catch(_){document.execCommand("copy");}
   }}]);
  }else{hideMenu();}
 }else{
  hideMenu();
 }
},true);
document.addEventListener("pointerdown",e=>{if(!menu.hidden&&!e.target.closest("#gw-global-context"))hideMenu();},true);
document.addEventListener("keydown",e=>{
 if(menu.hidden)return;
 if(e.key==="Escape"){hideMenu(true);e.preventDefault();e.stopImmediatePropagation();return;}
 if(e.key!=="ArrowDown"&&e.key!=="ArrowUp")return;
 const buttons=[...menu.querySelectorAll("button:not(:disabled)")];
 if(!buttons.length)return;
 const index=buttons.indexOf(document.activeElement),step=e.key==="ArrowDown"?1:-1;
 buttons[(index+step+buttons.length)%buttons.length]?.focus();
 e.preventDefault();e.stopImmediatePropagation();
},true);
/* Unified custom dropdown select enhancer (global across Ribbon, panels, dialogs) */
const selPortal=document.createElement("div");
selPortal.id="gw-sel-portal";selPortal.className="gw-sel-menu";selPortal.hidden=true;
selPortal.setAttribute("role","listbox");
document.body.append(selPortal);
let openSel=null,openTrigger=null,openFocusIdx=-1;
function closeSelMenu(restore=false){
 if(!openSel)return;
 const prevTrigger=openTrigger;
 selPortal.hidden=true;selPortal.replaceChildren();
 prevTrigger?.setAttribute("aria-expanded","false");
 openSel=null;openTrigger=null;openFocusIdx=-1;
 if(restore&&prevTrigger?.isConnected)prevTrigger.focus({preventScroll:true});
}
function syncSelTrigger(select){
 const trig=select?._gwSelTrigger;
 if(!trig||!trig.isConnected)return;
 const opt=select.selectedOptions?.[0]||select.options?.[select.selectedIndex]||select.options?.[0];
 const lbl=trig.querySelector(".gw-sel-label");
 if(lbl)lbl.textContent=opt?opt.textContent:"—";
 trig.disabled=Boolean(select.disabled);
 const tipVal=opt?.textContent||select.getAttribute("data-gw-tip-desc")||"";
 if(tipVal)trig.dataset.gwTipDesc=tipVal;else delete trig.dataset.gwTipDesc;
}
function openSelMenu(select,trig){
 if(openSel===select){closeSelMenu();return;}
 closeSelMenu();
 if(select.disabled||!select.options.length)return;
 openSel=select;openTrigger=trig;
 trig.setAttribute("aria-expanded","true");
 const frag=document.createDocumentFragment();
 const opts=[...select.options];
 openFocusIdx=Math.max(0,select.selectedIndex);
 opts.forEach((opt,idx)=>{
  const item=document.createElement("button");
  item.type="button";item.className="gw-sel-opt"+(idx===select.selectedIndex?" is-selected":"");
  item.setAttribute("role","option");
  item.setAttribute("aria-selected",String(idx===select.selectedIndex));
  item.disabled=Boolean(opt.disabled);
  item.dataset.idx=String(idx);
  const txt=document.createElement("span");txt.className="gw-sel-opt-text";txt.textContent=opt.textContent;
  const chk=document.createElement("span");chk.className="gw-sel-check";
  chk.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  item.append(txt,chk);
  item.addEventListener("click",e=>{
   e.preventDefault();e.stopPropagation();
   if(opt.disabled)return;
   const changed=select.selectedIndex!==idx;
   select.selectedIndex=idx;
   syncSelTrigger(select);
   closeSelMenu(true);
   if(changed){
    select.dispatchEvent(new Event("input",{bubbles:true}));
    select.dispatchEvent(new Event("change",{bubbles:true}));
   }
  });
  frag.append(item);
 });
 selPortal.replaceChildren(frag);
 selPortal.hidden=false;
 const r=trig.getBoundingClientRect();
 const menuW=Math.max(r.width,124);
 selPortal.style.width=Math.min(menuW,innerWidth-16)+"px";
 const mh=Math.min(selPortal.scrollHeight||220,260);
 const below=innerHeight-r.bottom-8;
 const top=(below>=mh||below>=r.top)?(r.bottom+4):Math.max(8,r.top-mh-4);
 const left=Math.max(8,Math.min(r.left,innerWidth-menuW-8));
 selPortal.style.left=left+"px";
 selPortal.style.top=top+"px";
 selPortal.querySelector(".gw-sel-opt.is-selected")?.scrollIntoView({block:"nearest"});
}
function enhanceSelect(select){
 if(!(select instanceof HTMLSelectElement))return;
 if(select.dataset.gwSelEnhanced==="1"||select.multiple||select.size>1||select.hasAttribute("data-native-select"))return;
 if(select.hidden||select.style.display==="none"||select.id==="gw-theme-switch"||select.id==="zg-login-theme-switch")return;
 const parent=select.parentElement;
 if(!parent)return;
 select.dataset.gwSelEnhanced="1";
 const wrap=document.createElement("span");
 wrap.className="gw-sel-wrap";
 const st=select.style;
 if(st.marginLeft)wrap.style.marginLeft=st.marginLeft;
 if(st.maxWidth)wrap.style.maxWidth=st.maxWidth;
 if(st.minWidth)wrap.style.minWidth=st.minWidth;
 if(st.width)wrap.style.width=st.width;
 else if(parent.tagName==="LABEL"||parent.classList.contains("gw-efp-field"))wrap.style.width="100%";
 const trig=document.createElement("button");
 trig.type="button";trig.className="gw-sel-trigger";
 trig.setAttribute("aria-haspopup","listbox");trig.setAttribute("aria-expanded","false");
 if(st.height)trig.style.height=st.height;
 if(st.fontSize)trig.style.fontSize=st.fontSize;
 trig.innerHTML='<span class="gw-sel-label"></span><svg class="gw-sel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
 parent.insertBefore(wrap,select);
 wrap.append(select,trig);
 select.classList.add("gw-sel-native");
 select.tabIndex=-1;
 select._gwSelTrigger=trig;
 syncSelTrigger(select);
 trig.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();openSelMenu(select,trig);});
 trig.addEventListener("keydown",e=>{
  if(e.key==="ArrowDown"||e.key==="ArrowUp"||e.key==="Enter"||e.key===" "){
   e.preventDefault();openSelMenu(select,trig);
  }
 });
 select.addEventListener("change",()=>syncSelTrigger(select));
}
let selScanRaf=0;
function scheduleSelectScan(){
 if(selScanRaf)return;
 selScanRaf=requestAnimationFrame(()=>{
  selScanRaf=0;
  document.querySelectorAll('select:not([data-gw-sel-enhanced="1"])').forEach(enhanceSelect);
  document.querySelectorAll('select[data-gw-sel-enhanced="1"]').forEach(syncSelTrigger);
 });
}
document.addEventListener("pointerdown",e=>{
 if(openSel&&!e.target.closest("#gw-sel-portal")&&!e.target.closest(".gw-sel-trigger"))closeSelMenu();
},true);
document.addEventListener("scroll",e=>{
 if(openSel&&!selPortal.contains(e.target))closeSelMenu();
},true);
window.addEventListener("resize",()=>closeSelMenu());
document.addEventListener("keydown",e=>{
 if(!openSel)return;
 if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();closeSelMenu(true);return;}
 const items=[...selPortal.querySelectorAll(".gw-sel-opt:not(:disabled)")];
 if(!items.length)return;
 if(e.key==="ArrowDown"||e.key==="ArrowUp"){
  e.preventDefault();e.stopImmediatePropagation();
  const cur=items.findIndex(x=>x.classList.contains("is-focused")||x.classList.contains("is-selected"));
  const next=(cur+(e.key==="ArrowDown"?1:-1)+items.length)%items.length;
  items.forEach((x,i)=>x.classList.toggle("is-focused",i===next));
  items[next]?.scrollIntoView({block:"nearest"});
 }else if(e.key==="Enter"){
  e.preventDefault();e.stopImmediatePropagation();
  const focused=selPortal.querySelector(".gw-sel-opt.is-focused")||selPortal.querySelector(".gw-sel-opt.is-selected");
  focused?.click();
 }
},true);
const scope=document.documentElement;
bind();
scheduleSelectScan();
const observer=new MutationObserver(mutations=>{
 let sawSelect=false;
 for(const record of mutations){
  if(record.target instanceof HTMLSelectElement)sawSelect=true;
  for(const child of record.addedNodes)if(child instanceof Element){
   bind(child);
   if(child.tagName==="SELECT"||child.tagName==="OPTION"||child.tagName==="OPTGROUP"||child.querySelector?.("select"))sawSelect=true;
  }
 }
 if(sawSelect)scheduleSelectScan();
});
observer.observe(scope,{childList:true,subtree:true});
const themeSwitch=$("gw-theme-switch");
if(themeSwitch)themeSwitch.addEventListener("change",e=>setTheme(e.target.value));
document.querySelectorAll("[data-gw-theme-option]").forEach(btn=>{
 btn.addEventListener("click",()=>{
  const next=btn.dataset.gwThemeOption;
  if(next&&next!==choice)setTheme(next);
 });
});
const loginThemeSwitch=$("zg-login-theme-switch");
if(loginThemeSwitch)loginThemeSwitch.addEventListener("change",e=>setTheme(e.target.value));
applyTheme();
let activePromptCancel=null;
function promptText(opts){
 const cfg=typeof opts==="string"?{title:opts}:(opts||{});
 if(cfg.presetValue!==undefined)return Promise.resolve(cfg.presetValue===null?null:String(cfg.presetValue));
 if(typeof activePromptCancel==="function")activePromptCancel();
 return new Promise(resolvePrompt=>{
  const prevFocus=document.activeElement;
  const overlay=document.createElement("div");
  overlay.className="gw-backdrop gw-prompt-backdrop";
  overlay.style.zIndex="10200";
  const box=document.createElement("div");
  box.className="gw-dialog gw-prompt-dialog";
  box.setAttribute("role","dialog");
  box.setAttribute("aria-modal","true");
  box.style.width="min(420px,92vw)";
  const head=document.createElement("div");
  head.className="gw-dialog-head";
  head.style.padding="12px 16px";
  const titleEl=document.createElement("h3");
  titleEl.style.cssText="font-size:14px;margin:0";
  titleEl.textContent=cfg.title||"请输入";
  const btnX=document.createElement("button");
  btnX.type="button";btnX.className="gw-x";btnX.setAttribute("aria-label","关闭");btnX.textContent="×";
  head.append(titleEl,btnX);
  const body=document.createElement("div");
  body.className="gw-dialog-body";
  body.style.cssText="padding:14px 16px;display:flex;flex-direction:column;gap:8px";
  if(cfg.message){
   const msg=document.createElement("div");
   msg.style.cssText="font-size:12px;color:var(--gw-subtext,#94aec5)";
   msg.textContent=String(cfg.message);
   body.append(msg);
  }
  const input=document.createElement("input");
  input.type="text";
  input.value=cfg.defaultValue==null?"":String(cfg.defaultValue);
  if(cfg.placeholder)input.placeholder=String(cfg.placeholder);
  input.style.width="100%";
  const errEl=document.createElement("div");
  errEl.style.cssText="font-size:12px;color:var(--gw-danger,#ef9393);min-height:16px;display:none";
  body.append(input,errEl);
  const foot=document.createElement("div");
  foot.className="gw-dialog-foot";
  foot.style.padding="10px 16px";
  const btnCancel=document.createElement("button");
  btnCancel.type="button";btnCancel.className="gw-btn";btnCancel.textContent=cfg.cancelText||"取消";
  const btnOk=document.createElement("button");
  btnOk.type="button";btnOk.className="gw-btn gw-primary";btnOk.textContent=cfg.confirmText||"确定";
  foot.append(btnCancel,btnOk);
  box.append(head,body,foot);
  overlay.append(box);
  document.body.append(overlay);
  let settled=false;
  const onDocKey=e=>{
   if(e.key==="Escape"){e.preventDefault();e.stopPropagation();finish(null);}
  };
  const cancelSelf=()=>finish(null);
  const finish=val=>{
   if(settled)return;
   settled=true;
   if(activePromptCancel===cancelSelf)activePromptCancel=null;
   document.removeEventListener("keydown",onDocKey,true);
   overlay.remove();
   if(prevFocus&&typeof prevFocus.focus==="function"&&prevFocus.isConnected){try{prevFocus.focus();}catch(_){}}
   resolvePrompt(val);
  };
  activePromptCancel=cancelSelf;
  const submit=()=>{
   const v=input.value;
   if(typeof cfg.validate==="function"){
    const err=cfg.validate(v);
    if(err){errEl.textContent=String(err);errEl.style.display="block";input.focus();return;}
   }
   finish(v);
  };
  btnX.onclick=()=>finish(null);
  btnCancel.onclick=()=>finish(null);
  btnOk.onclick=submit;
  document.addEventListener("keydown",onDocKey,true);
  input.addEventListener("keydown",e=>{
   if(e.key==="Enter"){e.preventDefault();submit();}
  });
  setTimeout(()=>{input.focus();input.select();},0);
 });
}
async function pickLocalFile(opts){
 const cfg=opts||{};
 let chosen=typeof cfg.presetPath==="string"?cfg.presetPath.trim():"";
 if(!chosen){
  if(typeof window.GWPathPicker?.pick!=="function")return null;
  const res=await window.GWPathPicker.pick({
   mode:cfg.mode||"all",
   title:cfg.title||"选择文件",
   initialPath:cfg.initialPath||"",
   allowedExtensions:cfg.allowedExtensions||null,
   workspaceOnly:Boolean(cfg.workspaceOnly)
  });
  chosen=typeof res==="string"?res.trim():String(res?.path||"").trim();
 }
 if(!chosen)return null;
 const as=cfg.as||"text";
 if(as==="path")return chosen;
 const payload={path:chosen,encoding:as==="dataUrl"?"base64":"text"};
 if(cfg.maxBytes)payload.maxBytes=cfg.maxBytes;
 if(typeof window.GWSystem?.api==="function"){
  return await window.GWSystem.api("/api/fs/read-local",{method:"POST",data:payload});
 }
 const headers={"Content-Type":"application/json"};
 const csrf=document.cookie.match(/(?:^|;\s*)gw_csrf=([^;]+)/)?.[1];
 if(csrf)headers["X-CSRF-Token"]=decodeURIComponent(csrf);
 const resp=await fetch("/api/fs/read-local",{method:"POST",credentials:"same-origin",headers,body:JSON.stringify(payload)});
 const body=await resp.json().catch(()=>({}));
 if(!resp.ok)throw Error(body.error||("读取文件失败："+resp.status));
 return body;
}
window.GWUI=Object.freeze({
 GWControl,GWTool,GWCommand,resolve,register,configure,isEnabled,refreshAvailability,invoke,bind,setTheme,menuOpen,closeContextMenu:hideMenu,
 promptText,pickLocalFile,
 get theme(){return choice;},get effectiveTheme(){return effective();},
 get count(){return registered.size;},get tools(){return [...registered.values()].filter(x=>x instanceof GWTool).map(x=>x.id);},
 get currentContextMenu(){return menu.hidden?null:menu;}
});
document.dispatchEvent(new CustomEvent("gw:ui-ready"));
})();
