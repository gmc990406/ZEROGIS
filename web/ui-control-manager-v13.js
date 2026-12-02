/* Control catalog / theming UI. Uses existing GWUI registry; no new log watchers. */
(()=>{
"use strict";
if(window.GWUIManager)return;
const host=document.createElement("div");host.id="gw-control-manager";host.className="gw-backdrop";host.hidden=true;
host.innerHTML=[
"<section class='gw-dialog gw-control-dialog' role='dialog' aria-modal='true' aria-label='控件规范管理器'>",
"<header class='gw-dialog-head'><div><span class='gw-mini-label'>GEOWORKSPACE / DESIGN SYSTEM</span><h3>控件规范管理器</h3><small>统一外观、Tool / Command 基类与运行时控件注册</small></div>",
"<button id='gw-control-close' type='button' class='gw-x' aria-label='关闭'>×</button></header>",
"<div class='gw-dialog-body'><div id='gw-control-metrics' class='gw-control-metrics'></div>",
"<h4>外观主题</h4><div class='gw-control-theme-list' role='group' aria-label='统一外观主题'>",
"<button type='button' class='gw-theme-card' data-gw-theme-option='light'><b>日间</b><small>浅色工具栏 · 白色地图</small></button>",
"<button type='button' class='gw-theme-card' data-gw-theme-option='dark'><b>夜间</b><small>深色工具栏 · 白色地图</small></button>",
"</div>",
"<h4>统一控件样式</h4><div class='gw-control-samples'><button type='button' class='gw-btn gw-primary'>主要操作</button>",
"<button type='button' class='gw-btn'>次要操作</button><input type='text' placeholder='输入框' aria-label='样例输入框'/>",
"<select aria-label='样例下拉框'><option>下拉选择</option></select><label><input type='checkbox' checked/> 复选框</label></div>",
"<h4>当前控件注册目录</h4><p class='gw-info'>所有命令、地图工具使用 GWControl 基类；Tool 为持续交互，Command 为一次操作。界面只读查看，不允许额外注册不受控的日志或监测范围。</p>",
"<div id='gw-control-registrations' class='gw-control-registrations'></div></div>",
"<footer class='gw-dialog-foot'><span>主题令牌按规范维护 · 新增配色须先补充主题规则并经用户确认</span><button class='gw-btn gw-primary' type='button' id='gw-control-done'>完成</button></footer></section>"
].join("");
document.body.append(host);
let focus=null;
function render(){
 const ui=window.GWUI;if(!ui)return;
 const actions=[...document.querySelectorAll('[data-command]')];
 const data=[["托管按钮",document.querySelectorAll("button.gw-controlled").length],
  ["Tool",actions.filter(b=>b.dataset.gwKind==="tool").length],
  ["Command",actions.filter(b=>b.dataset.gwKind==="command").length],
  ["外观模式","2"]];
 const stats=host.querySelector("#gw-control-metrics");stats.replaceChildren();
 for(const [key,value] of data){
  const cell=document.createElement("div");
  const label=document.createElement("span");label.textContent=key;
  const val=document.createElement("strong");val.textContent=value;
  cell.append(label,val);stats.append(cell);
 }
 host.querySelectorAll("[data-gw-theme-option]").forEach(b=>{
  const on=b.dataset.gwThemeOption===ui.theme;b.classList.toggle("is-active",on);
  b.setAttribute("aria-pressed",String(on));
 });
 const list=host.querySelector("#gw-control-registrations");list.replaceChildren();
 const ids=new Set();
 for(const b of actions){
  const id=b.dataset.command;if(!id||ids.has(id))continue;ids.add(id);
  const line=document.createElement("div"),name=document.createElement("span"),code=document.createElement("code"),kind=document.createElement("b");
  name.textContent=b.title||b.textContent.trim()||id;
  code.textContent=id;kind.textContent=b.dataset.gwKind==="tool"?"Tool":"Command";
  line.append(name,code,kind);list.append(line);
 }
}
function open(){if(!host.hidden)return;focus=document.activeElement;host.hidden=false;window.GWUI?.bind(host);render();host.querySelector("#gw-control-close").focus();}
function close(){if(host.hidden)return;host.hidden=true;focus?.focus?.({preventScroll:true});}
host.addEventListener("click",e=>{
 const theme=e.target.closest("[data-gw-theme-option]");
 if(theme){window.GWUI?.setTheme(theme.dataset.gwThemeOption);render();}
 if(e.target===host)close();
});
host.querySelector("#gw-control-close").addEventListener("click",close);
host.querySelector("#gw-control-done").addEventListener("click",close);
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!host.hidden){e.preventDefault();e.stopImmediatePropagation();close();}},true);
window.GWUIManager=Object.freeze({open,close,render,get isOpen(){return !host.hidden;}});
})();
