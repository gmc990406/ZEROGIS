/* GeoWorkspace Ribbon v2.6: trusted GEP reference + group overflow.
 * Presentation only. Existing GWUI/GWInteraction own controls and GIS tools.
 * No python_code runtime imports, independent registries or algorithm dispatch.
 */
(()=>{
"use strict";
let popup=null,anchor=null;
function close(){
 if(popup){popup.remove();popup=null;}
 if(anchor){anchor.setAttribute("aria-expanded","false");anchor=null;}
}
function commandInfo(def,ctx){
 const page=def.page||"GIS",group=def.category||"工具";
 if(def.status==="menu"){ctx.toast("请从「"+def.title+"」下拉菜单中选择具体功能");return;}
 if(def.target){
  if(!window.GWExtensions?.execute(def.target))
   ctx.toast("该按钮的原功能暂不可调用："+def.title,true);
  return;
 }
 ctx.toast("【"+page+" / "+group+"】"+def.title+"：该功能待开发，敬请期待。",true);
}
function install(manifest,providedHandlers={}){
 if(!manifest||manifest.apiVersion!==1||!Array.isArray(manifest.commands))
  throw Error("参考 Ribbon 插件清单不符合 GEP v1");
 const handlers=Object.create(null);
 for(const def of manifest.commands){
  if(!def.id||typeof def.id!=="string"||handlers[def.id])
   throw Error("Ribbon 命令标识重复");
  const override=providedHandlers?.[def.id];
  if(override!==undefined&&typeof override!=="function")throw Error("Ribbon 命令处理器无效："+def.id);
  handlers[def.id]=override||((ctx)=>commandInfo(def,ctx));
 }
 return window.GWExtensions.install(manifest,handlers);
}
function activeGroups(){
 const tab=document.querySelector("#ribbon-tabs .active")?.dataset.tab;
 return window.GWExtensions?.layout?.()?.[tab]||[];
}
function findItem(command){
 for(const [,items] of activeGroups()){
  const item=items.find(v=>v[2]===command);
  if(item)return item;
 }
 return null;
}
function createMenu(trigger,title){
 close();
 anchor=trigger;
 trigger.setAttribute("aria-expanded","true");
 popup=document.createElement("div");
 popup.id="gw-ref-menu";popup.className="gw-ref-menu";
 popup.setAttribute("role","menu");
 popup.setAttribute("aria-label",title);
 const head=document.createElement("div");
 head.className="gw-ref-menu-head";
 head.textContent=title;
 popup.append(head);
 return popup;
}
function statusLabel(status){
 return status==="placeholder"?"待开发":"";
}
function applyToggleVisual(button){
 const cmd=button.dataset.command||"";
 const src=button.dataset.gwSourceCommand||cmd;
 const val=window.GWCommandStates?.get?.(cmd,src);
 if(typeof val!=="boolean")return false;
 button.dataset.gwToggle="1";
 button.classList.toggle("is-toggle-on",val);
 button.classList.toggle("is-toggle-off",!val);
 button.setAttribute("aria-checked",String(val));
 const hint=button.querySelector("small");
 if(hint){
  hint.hidden=false;
  hint.className="gw-menu-toggle-wrap";
  hint.innerHTML=`<span class="gw-menu-toggle-label">${val?"已开启":"已关闭"}</span><span class="gw-menu-switch${val?" is-on":""}" aria-hidden="true"></span>`;
 }
 const label=button.querySelector("span")?.textContent||"";
 button.dataset.gwTipTitle=label;
 button.dataset.gwTipDesc=val?"当前已开启，点击可关闭该状态或面板。":"当前已关闭，点击可立即开启。";
 return true;
}
function refreshPopupToggles(){
 if(!popup)return;
 popup.querySelectorAll('button[data-gw-toggle="1"]').forEach(applyToggleVisual);
}
function menuButton(label,cmd,status="placeholder",sourceCommand=cmd){
 const button=document.createElement("button");
 button.type="button";
 button.setAttribute("role","menuitem");
 button.dataset.command=cmd;
 button.dataset.gwSourceCommand=sourceCommand;
 button.dataset.gwRefStatus=status;
 button.dataset.gwTipTitle=label;
 button.dataset.gwTipCmd=sourceCommand;
 const text=document.createElement("span");
 text.textContent=label;
 const stText=statusLabel(status);
 const hint=document.createElement("small");
 if(stText){
  hint.textContent=stText;
  hint.className="gw-menu-state-dev";
 }else{
  hint.hidden=true;
 }
 // Source ID chooses the pictogram; dispatch still uses the existing target.
 const iconKey=window.ZGIcons?.forCommand(sourceCommand,label,"")||"module";
 const pictogramMarkup=(iconKey&&window.ZGIcons?.svg(iconKey))||window.ZGIcons?.svg("module");
 if(pictogramMarkup){
  const pictogram=document.createElement("i");
  pictogram.dataset.icon=iconKey;
  pictogram.setAttribute("aria-hidden","true");
  pictogram.innerHTML=pictogramMarkup;
  button.append(pictogram);
 }
 button.append(text,hint);
 applyToggleVisual(button);
 return button;
}
function placeMenu(trigger){
 document.body.append(popup);
 const rect=trigger.getBoundingClientRect();
 const {width,height}=popup.getBoundingClientRect();
 const left=Math.min(window.innerWidth-width-8,rect.left);
 const y=rect.bottom+5;
 const top=Math.max(8,Math.min(window.innerHeight-height-8,y));
 popup.style.left=Math.max(8,left)+"px";
 popup.style.top=top+"px";
 window.GWUI?.bind?.(popup);
 window.GWInteraction?.refresh?.();
 window.GWSystem?.refreshClipboardCommands?.();
 window.GWSystem?.refreshSelectionCommands?.();
 (popup.querySelector('button.gw-tool-active[role="menuitem"],button.gw-command-active[role="menuitem"]')||
  popup.querySelector('button[role="menuitem"],summary'))?.focus({preventScroll:true});
}
function open(trigger){
 const item=findItem(trigger.dataset.gwRefMenu);
 const children=item?.[3]?.children;
 if(!Array.isArray(children)||!children.length)return;
 if(anchor===trigger){close();return;}
 createMenu(trigger,item[0]+" · 子菜单");
 popup.dataset.gwMenuOwner=trigger.dataset.gwRefMenu||"";
 for(const child of children)
  popup.append(menuButton(child.label,child.target||child.command,child.status,child.command));
 placeMenu(trigger);
}
function openMore(trigger){
 if(anchor===trigger){close();return;}
 const groups=activeGroups();
 const hidden=[...document.querySelectorAll("#gw-ribbon-group-track>.ribbon-group[hidden]")]
  .map(n=>Number(n.dataset.gwGroupIndex));
 if(!hidden.length)return;
 createMenu(trigger,"更多工具 · "+hidden.length+" 个分组");
 popup.classList.add("gw-ribbon-overflow-popover");
 for(const index of hidden){
  const [groupName,items]=groups[index]||[];
  if(!items?.length)continue;
  const heading=document.createElement("div");
  heading.className="gw-overflow-group";
  heading.textContent=groupName;
  popup.append(heading);
  for(const [label,,id,meta] of items){
   const children=meta?.children||[];
   if(children.length){
    const details=document.createElement("details");
    const summary=document.createElement("summary");
    summary.textContent=label;
    summary.dataset.gwTipTitle=label;
    summary.dataset.gwTipDesc="点击展开「"+label+"」子菜单，选择对应功能命令。";
    details.append(summary);
    const body=document.createElement("div");
    body.className="gw-overflow-submenu";
    for(const child of children)
     body.append(menuButton(child.label,child.target||child.command,child.status,child.command));
    details.append(body);
    popup.append(details);
   }else{
    const status=meta?.status||"ready";
    popup.append(menuButton(label,meta?.target||id,status,id));
   }
  }
 }
 placeMenu(trigger);
}
document.addEventListener("click",e=>{
 const target=e.target;
 const more=target.closest?.("#gw-ribbon-more");
 if(more){
  e.preventDefault();e.stopPropagation();
  openMore(more);
  return;
 }
 const menu=target.closest?.("[data-gw-ref-menu]");
 if(menu){
  if(menu.disabled)return;
  if(menu.dataset.gwRefMenu==="gis.ref-map.g1-a1"){
   const rect=menu.getBoundingClientRect(),arrow=e.target.closest?.(".gw-ribbon-chevron")||e.clientY>=rect.bottom-14;
   if(!arrow){e.preventDefault();e.stopImmediatePropagation();window.GWSystem?.pasteContent?.();return;}
  }
  e.preventDefault();e.stopPropagation();
  open(menu);
  return;
 }
 if(target.closest?.("#gw-ref-menu")){
  if(target.closest("summary"))return;
  const clickedBtn=target.closest("button[data-command]");
  if(clickedBtn){
   const owner=popup?.dataset.gwMenuOwner;
   if(owner==="gis.ref-editor.g2-a1")window.GWSystem?.setSelectionOrigin?.("editor");
   else if(owner==="gis.ref-map.g5-a1")window.GWSystem?.setSelectionOrigin?.("map");
   if(clickedBtn.dataset.gwToggle==="1"){
    setTimeout(refreshPopupToggles, 25);
   }else{
    queueMicrotask(close);
   }
  }
  return;
 }
 close();
},true);
document.addEventListener("keydown",e=>{
 if(e.key==="Escape"&&popup){close();return;}
 if(!popup||!e.target.closest?.("#gw-ref-menu"))return;
 const items=[...popup.querySelectorAll('button[role="menuitem"],summary')].filter(x=>x.getClientRects().length);
 if(!items.length)return;
 const current=items.indexOf(document.activeElement);
 if(e.key==="ArrowDown"){e.preventDefault();items[(current+1)%items.length]?.focus();}
 else if(e.key==="ArrowUp"){e.preventDefault();items[(current+items.length-1)%items.length]?.focus();}
 else if(e.key==="Home"){e.preventDefault();items[0]?.focus();}
 else if(e.key==="End"){e.preventDefault();items.at(-1)?.focus();}
},true);
document.addEventListener("gw:extensions-changed",()=>{close();queueMicrotask(()=>{window.GWSystem?.refreshClipboardCommands?.();window.GWSystem?.refreshSelectionCommands?.();});});
document.addEventListener("gw:project-changed",()=>{window.GWSystem?.refreshClipboardCommands?.();window.GWSystem?.refreshSelectionCommands?.();});
document.addEventListener("keydown",e=>{
 const menu=e.target.closest?.('[data-gw-ref-menu="gis.ref-map.g1-a1"],[data-gw-ref-menu="gis.ref-map.g5-a1"],[data-gw-ref-menu="gis.ref-editor.g2-a1"]');
 if(menu&&!menu.disabled&&e.altKey&&e.key==="ArrowDown"){e.preventDefault();open(menu);}
},true);
window.addEventListener("resize",close);
window.GWReferenceRibbon=Object.freeze({install,close});
})();
