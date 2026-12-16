/* GeoWorkspace Extension Host v1. Trusted bundled providers, not a JS security sandbox.
 * GWUI remains the only control owner; GWInteraction owns GIS tool state.
 */
(()=>{
"use strict";
if(window.GWExtensions)throw Error("Extension Host loaded twice");
const plugins=new Map(), actions=new Map(), caps=new Set(["ui.commands","ui.ribbon","gis.readonly"]);
let coreLayout={},coreReady=false,generation=0;
 const disabled=new Set();
 try{
  const saved=JSON.parse(localStorage.getItem("gw.extensions.disabled.v1")||"[]");
  if(Array.isArray(saved))for(const id of saved)if(typeof id==="string")disabled.add(id);
 }catch(_){}
 function saveDisabled(){
  try{localStorage.setItem("gw.extensions.disabled.v1",JSON.stringify([...disabled]));}catch(_){}
 }
const pluginRe=/^[a-z][a-z0-9]*(?:[.-][a-z][a-z0-9-]*)+$/;
const commandRe=/^[a-z][a-z0-9]*(?:[.-][a-z][a-z0-9-]*)*$/;
const legacyCommandRe=/^[A-Za-z][A-Za-z0-9_-]*$/;
const die=message=>{throw Error("扩展注册失败："+message);};
const emit=()=>document.dispatchEvent(new CustomEvent("gw:extensions-changed",{detail:{generation:++generation}}));
function cloneLayout(layout){
 const out={};
 for(const [tab,groups] of Object.entries(layout)){
  if(!Array.isArray(groups))die("Ribbon 分组无效");
  out[tab]=groups.map(g=>{
   if(!Array.isArray(g)||g.length!==2||typeof g[0]!=="string"||!Array.isArray(g[1]))die("Ribbon 分组定义无效");
   return [g[0],g[1].map(item=>{
    if(!Array.isArray(item)||(item.length!==3&&item.length!==4)||item.slice(0,3).some(v=>typeof v!=="string"||!v.trim())||
        (item.length===4&&(!item[3]||typeof item[3]!=="object")))die("Ribbon 按钮定义无效");
    return [...item];
   })];
  });
 }
 return out;
}
function registerCore(layout,handler,palette=[]){
 if(coreReady)die("核心命令已初始化");
 if(typeof handler!=="function")die("核心命令处理器缺失");
 const clone=cloneLayout(layout),staged=new Map();
 for(const groups of Object.values(clone))for(const [group,items] of groups)
  for(const [title,icon,id] of items){
   if(!legacyCommandRe.test(id)||actions.has(id))die("核心命令冲突："+id);
   if(!staged.has(id))staged.set(id,{id,title,group,icon,owner:"core",handler:()=>handler(id),busy:0});
  }
 for(const item of palette){
  if(!Array.isArray(item)||item.length<3||!legacyCommandRe.test(item[1]))die("核心搜索命令无效");
  if(!staged.has(item[1]))staged.set(item[1],{id:item[1],title:item[0],group:item[2],owner:"core",icon:"box",handler:()=>handler(item[1]),busy:0});
 }
 for(const [id,entry] of staged)actions.set(id,entry);
 coreLayout=clone;coreReady=true;emit();return staged.size;
}
function install(manifest,handlers){
 if(!manifest||typeof manifest!=="object"||Array.isArray(manifest))die("清单无效");
 const {id,version,apiVersion,commands,ribbon=[],requires=[],capabilities=[]}=manifest;
 if(typeof id!=="string"||!pluginRe.test(id)||plugins.has(id))die("插件编号冲突");
 if(apiVersion!==1||typeof version!=="string"||!/^\d+\.\d+\.\d+(?:[-.][a-zA-Z0-9.]+)?$/.test(version))die("版本不兼容");
 if(!Array.isArray(commands)||commands.length===0||commands.length>128||
    !Array.isArray(ribbon)||ribbon.length>128||
    !Array.isArray(requires)||new Set(requires).size!==requires.length||
    !Array.isArray(capabilities)||new Set(capabilities).size!==capabilities.length)die("清单声明不合法");
 for(const required of requires)if(!plugins.get(required)?.enabled)die("缺少或未启用依赖："+required);
 for(const cap of capabilities)if(!caps.has(cap))die("不支持能力："+cap);
 if(!capabilities.includes("ui.commands")||(ribbon.length&&!capabilities.includes("ui.ribbon")))die("缺少授权能力");
 const staged=new Map();
 for(const command of commands){
  if(!command||typeof command.id!=="string"||!commandRe.test(command.id)||
     !command.id.startsWith(id+".")||actions.has(command.id)||staged.has(command.id)||
     typeof command.title!=="string"||!command.title.trim()||command.title.length>100||
     typeof handlers?.[command.id]!=="function")die("命令注册无效："+command?.id);
  staged.set(command.id,{id:command.id,title:command.title,group:command.category||"扩展工具",
   icon:command.icon||"box",owner:id,handler:handlers[command.id],busy:0,status:command.status||"ready"});
 }
 for(const item of ribbon){
  if(!item||typeof item.tab!=="string"||!item.tab.trim()||
    typeof item.group!=="string"||!item.group.trim()||
    !staged.has(item.command)||typeof item.icon!=="string"||!item.icon.trim())die("Ribbon 贡献无效");
  if(item.target&&(!actions.has(item.target)||typeof item.target!=="string"))die("目标核心命令不存在："+item.target);
  if(item.children!==undefined){
   if(!Array.isArray(item.children)||item.children.length>80)die("下拉菜单内容无效");
   for(const child of item.children){
    if(!child||!staged.has(child.command)||typeof child.label!=="string"||
       (child.target&&!actions.has(child.target)))die("下拉菜单命令或目标不存在");
   }
  }
 }
 const record={id,version,requires:[...requires],commands:[...staged.keys()],
    ribbon:ribbon.map(x=>({...x})),capabilities:[...capabilities],enabled:!disabled.has(id),definitions:[...staged.values()]};
 plugins.set(id,record);if(record.enabled)for(const [key,value] of staged)actions.set(key,value);
 emit();return id;
}
function setEnabled(id,enabled){
 const plugin=plugins.get(id);
 if(!plugin)die("找不到插件："+id);
 if(plugin.enabled===Boolean(enabled))return false;
 if(enabled){
  for(const dep of plugin.requires)if(!plugins.get(dep)?.enabled)die("依赖插件尚未启用："+dep);
  for(const entry of plugin.definitions)if(actions.has(entry.id))die("命令编号已占用："+entry.id);
  for(const entry of plugin.definitions)actions.set(entry.id,entry);
  }else{
   const gate=new CustomEvent("gw:extension-before-disable",{cancelable:true,detail:{id}});
   document.dispatchEvent(gate);if(gate.defaultPrevented)die("扩展仍有活动编辑会话："+id);
   for(const other of plugins.values())if(other.id!==id&&other.enabled&&other.requires.includes(id))
   die("存在启用的依赖插件："+other.id);
  if(plugin.commands.some(key=>actions.get(key)?.busy))die("插件命令正在运行："+id);
  for(const key of plugin.commands)actions.delete(key);
 }
 plugin.enabled=Boolean(enabled);
  if(plugin.enabled)disabled.delete(id);else disabled.add(id);
  saveDisabled();
 emit();return true;
}
function uninstall(id){
  const plugin=plugins.get(id);if(!plugin)return false;
   const gate=new CustomEvent("gw:extension-before-disable",{cancelable:true,detail:{id}});
   document.dispatchEvent(gate);if(gate.defaultPrevented)die("扩展仍有活动编辑会话："+id);
for(const p of plugins.values())if(p.id!==id&&p.requires.includes(id))die("先卸载依赖插件："+p.id);
 if(plugin.commands.some(key=>actions.get(key)?.busy))die("命令正在运行："+id);
 for(const key of plugin.commands)actions.delete(key);
 plugins.delete(id);disabled.delete(id);saveDisabled();emit();return true;
}
function execute(id){
 const action=actions.get(id);if(!action)return false;
 if(action.busy||window.GWUI?.isEnabled?.(id)===false)return true;
 action.busy++;
 try{
  const context=Object.freeze({
   getState:()=>window.GeoWorkspace?.state,
   getActiveLayer:()=>window.GeoWorkspace?.state?.layer||null,
   getSelected:()=>window.GWSystem?.selected||[],
   toast:(message,error=false)=>window.GeoWorkspace?.toast?.(String(message),error)
  });
  const result=action.handler(context);
  if(result&&typeof result.then==="function")Promise.resolve(result).catch(error=>{
   window.GWDiagnostics?.emit("web.ui","ERROR","UI_COMMAND_FAILED",String(error.message||error));
   context.toast("扩展命令失败："+String(error.message||error),true);
  }).finally(()=>{action.busy--;});
  else action.busy--;
 }catch(error){
  action.busy--;
  window.GWDiagnostics?.emit("web.ui","ERROR","UI_COMMAND_FAILED",String(error.message||error));
  window.GeoWorkspace?.toast?.("扩展命令失败："+String(error.message||error),true);
 }
 return true;
}
function layout(){
 const out=cloneLayout(coreLayout);
 for(const plugin of plugins.values())if(plugin.enabled)for(const item of plugin.ribbon){
  if(!out[item.tab])out[item.tab]=[];
  let group=out[item.tab].find(x=>x[0]===item.group);
  if(!group){group=[item.group,[]];out[item.tab].push(group);}
  group[1].push([actions.get(item.command).title,item.icon,item.command,{
    status:item.status||"ready",target:item.target||null,source:item.source||"",
    iconOnly:Boolean(item.iconOnly),
    children:Array.isArray(item.children)?item.children.map(child=>({...child})):[]
   }]);
 }
 return out;
}
window.GWExtensions=Object.freeze({
 install,uninstall,setEnabled,execute,registerCore,layout,
 searchable:()=>[...actions.values()].map(a=>[a.title,a.id,a.group+(a.status==="placeholder"?" · 待移植":a.status==="limited"?" · 预研":"")]),
 has:id=>actions.has(id),
 get plugins(){return [...plugins.values()].map(x=>({id:x.id,version:x.version,enabled:x.enabled,commands:[...x.commands]}));},
 get generation(){return generation;},
 get status(){return coreReady?"ready":"initializing";}
});
})();
