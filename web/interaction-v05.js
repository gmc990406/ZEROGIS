/* v0.5: one authoritative Tool selection across Ribbon tabs and maps.
   A Command is transient, but its owning popup remains highlighted until closed.
*/
(()=>{
"use strict";
const TOOL={
 navpan:"pan",select:"select",selectpolygon:"selectpolygon",identify:"identify",marker:"marker",
 point:"point",line:"line",polygon:"polygon",
 measure:"measure",measurearea:"area",measurefeature:"measurefeature",
 selectbox:"selectbox",
 zoomboxin:"boxin",zoomboxout:"boxout"
};
const toolHooks=new Map(),toolAliases=new Map();
const DIALOG_COMMAND=new Set(["openfile","adddata","addgeojson","addshp","addtif","addraster","createfile","export","newmap","locate","setscale","bookmarkAdd","bookmarkManage","selectattr","selectloc","selectmode","symbolLibrary","pastespecial","query","engine","rules","help","planned"]);
let activeTool="navpan", activeDialogCommand=null,activePanel=new Set(),lastIssued=null;
const aliasMode={
 navpan:"pan",select:"select",selectpolygon:"selectpolygon",identify:"identify",marker:"marker",
 point:"point",line:"line",polygon:"polygon",measure:"measure",
 measurearea:"area",measurefeature:"measurefeature",selectbox:"selectbox",
 zoomboxin:"boxin",zoomboxout:"boxout"
};
function refresh(){
 const controls=document.querySelectorAll("[data-command],[data-gw-menu-targets]");
 controls.forEach(el=>{
  // The large dropdown represents its children; highlight the same tool state
  // as a normal data-command button instead of only aria-expanded (open).
  const targets=el.dataset.gwMenuTargets?.split(" ").filter(Boolean)||[el.dataset.command];
  const toolActive=targets.some(key=>toolAliases.get(key)===activeTool||(Object.prototype.hasOwnProperty.call(TOOL,key)&&activeTool===key)||toolHooks.get(activeTool)?.aliases?.includes(key));
  const commandActive=!toolActive&&targets.some(key=>!Object.prototype.hasOwnProperty.call(TOOL,key)&&
   (activeDialogCommand===key||activePanel.has(key)));
  el.classList.toggle("gw-command-active",commandActive);
  el.classList.toggle("gw-tool-active",toolActive);
  el.setAttribute("aria-pressed",String(toolActive||commandActive));
 });
 document.querySelector("#map")?.setAttribute("data-gw-tool",activeTool);
  window.GWUI?.refreshAvailability?.();
}
function setTool(command,{silent=false}={}){
  if(window.GWUI?.isEnabled?.(command)===false)return false;
 if((command==="marker"||command==="identify")&&activeTool===command)command="navpan";
 const descriptor=window.GWUI?.resolve(command);
  if(!Object.prototype.hasOwnProperty.call(TOOL,command)||
     (window.GWUI&&!(descriptor instanceof window.GWUI.GWTool)))
   throw Error("未知或未授权的地图 Tool："+command);
 if(command!==activeTool){
  const gate=new CustomEvent("gw:before-tool-change",{cancelable:true,detail:{command,previous:activeTool}});
  document.dispatchEvent(gate);if(gate.defaultPrevented)return false;
  const prior=toolHooks.get(activeTool);if(prior?.beforeLeave?.(command)===false)return false;
  prior?.onDeactivate?.();
 }
 const extensionTool=toolHooks.get(command);
 if(extensionTool?.ownerCommand&&!window.GWExtensions?.has?.(extensionTool.ownerCommand))throw Error("所属编辑插件未启用");
 const g=window.GeoWorkspace, state=g?.state;
 if(!state?.map)return false;
 // Drawing creates editable draft layers even if no GIS data has been loaded.
 // Cancel every previous (potentially independent) interaction mode.
 state.draw=null;state.coords=[];state.measuring=false;state.measureStart=null;
  window.GWDrawPreview?.cancel();
  state.map.dragging?.enable?.();
  state.map.getContainer().classList.remove("is-drawing");
  state.map.getContainer().style.cursor="";
  if(!state.layers.length&&document.getElementById("map-empty"))document.getElementById("map-empty").hidden=false;
 if(state.tempLayer){state.map.removeLayer(state.tempLayer);state.tempLayer=null;}
 const cm=aliasMode[command];
 window.GWSystem?.setMode?.(cm,{silent});
 if(cm==="measure"){state.measuring=true;state.measureStart=null;}
 if(["point","line","polygon"].includes(cm))g.beginDraw?.(cm);
 // The source ribbon "selectloc" is a box-selection interaction for now.
 activeTool=command;
 toolHooks.get(command)?.onActivate?.();
 refresh();
 if(!silent)g.log?.("当前地图工具："+command);
 return true;
}
function registerTool(id,options={}){
 if(!/^editor-[a-z-]+$/.test(id)||typeof options.label!=="string")throw Error("内部编辑工具定义无效");
 if(toolHooks.has(id)){toolHooks.set(id,options);return true;}
 const ui=window.GWUI;
 if(!ui)return false;
 const controller=new ui.GWTool(id,options.label);
 if(!ui.register(id,controller))return false;
 TOOL[id]=options.mode||"editor";aliasMode[id]=options.mode||"editor";toolHooks.set(id,options);return true;
}
function dispatch(cmd){
 if(TOOL[cmd]){setTool(cmd);return true;}
 return false;
}
function dialogOpened(command){
 if(!command)return;
 activeDialogCommand=command;refresh();
}
function dialogClosed(){
 activeDialogCommand=null;refresh();document.dispatchEvent(new CustomEvent("gw:dialog-closed"));
}
function afterCommand(cmd){
 if(DIALOG_COMMAND.has(cmd)){
  // Web dialog creation is synchronous; only highlight when visible.
  if(document.querySelector(".gw-backdrop:not([hidden])") || document.querySelector("#modal-scrim:not([hidden])")){
   dialogOpened(cmd);
  }
 }
 refresh();
}
function panel(cmd,open){if(open)activePanel.add(cmd);else activePanel.delete(cmd);refresh();}
function clear(){toolHooks.get(activeTool)?.onDeactivate?.();activePanel.clear();dialogClosed();activeTool="navpan";refresh();}
document.addEventListener("keydown",e=>{
 if(e.key==="Escape"&&!e.defaultPrevented){
  if(activeDialogCommand)return;
  if(activeTool!=="navpan")setTool("navpan",{silent:true});
 }
});
const observer=new MutationObserver(()=>{if(activeDialogCommand){
 const dlg=document.querySelector(".gw-backdrop:not([hidden]),#modal-scrim:not([hidden])");
 if(!dlg)dialogClosed();
 }});
observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["hidden"]});
window.GWInteraction={registerTool,bindToolAlias(command,tool){if(!TOOL[tool])throw Error("未注册的目标Tool");toolAliases.set(command,tool);refresh();},dispatch,setTool,refresh,afterCommand,dialogOpened,dialogClosed,panel,clear,track(cmd){lastIssued=cmd;},get lastIssued(){return lastIssued;},
 get activeTool(){return activeTool;},get activeCommand(){return activeDialogCommand;},get categories(){return {tools:Object.keys(TOOL),dialogs:[...DIALOG_COMMAND]};}};
})();
