/* GeoWorkspace: GIS row selection is not browser text selection.
   Table: click, Ctrl toggle, Shift range, press-drag select rows.
   Layer tree: click active layer, Shift/Ctrl multi-layer highlight, press-drag range.
*/
(()=>{
"use strict";
const $=s=>document.querySelector(s);
let drag=null,tableAnchor=null,layerAnchor=null,chosenLayers=new Set();
 let selectionDocumentId=window.GWDocuments?.activeId??null,currentNode={kind:"root",path:[]};
 const byDocument=new Map();
 function syncDocument(){
  const current=window.GWDocuments?.activeId??null;
  if(current===selectionDocumentId)return;
  byDocument.set(selectionDocumentId,{ids:[...chosenLayers],node:currentNode,anchor:layerAnchor});
  selectionDocumentId=current;const saved=byDocument.get(current);
  chosenLayers=new Set(saved?.ids||[]);currentNode=saved?.node||{kind:"root",path:[]};
  layerAnchor=saved?.anchor||null;tableAnchor=null;drag=null;
 }
function rowFeature(row){
 const state=window.GeoWorkspace?.state;
 const layer=state?.layer;
 const f=layer?.features.find(x=>String(x.id)===row.dataset.feature);
 return f&&layer?{layer,feature:f}:null;
}
function tableIds(){
 return [...document.querySelectorAll(".data-table tbody tr[data-feature]")].map(n=>n.dataset.feature);
}
function tableItems(ids){
 const state=window.GeoWorkspace?.state,layer=state?.layer;
 return ids.map(id=>layer?.features.find(f=>String(f.id)===id))
    .filter(Boolean).map(feature=>({layer,feature}));
}
function choose(node){
  syncDocument();currentNode={...node,path:[...(node.path||[])]};
  if(node.kind==="root")chosenLayers.clear();
  else if(node.kind==="group"){
   const prefix=node.path.join("/");
   chosenLayers=new Set((window.GeoWorkspace?.state?.layers||[]).filter(l=>{
    const p=window.GWLayerTree?.groupPath?.(l)||"";return p===prefix||p.startsWith(prefix+"/");
   }).map(l=>l.id));
  }else chosenLayers=new Set(node.ids||[]);
  refreshLayerHighlights();
 }
 function refreshLayerHighlights(){
  syncDocument();
 document.querySelectorAll(".layer-row[data-layer]").forEach(n=>{
  n.classList.toggle("gw-layer-multi",chosenLayers.has(n.dataset.layer));
 });
document.querySelectorAll("#layer-list [data-layer-group]").forEach(n=>{
  const selected=currentNode.kind==="group"&&currentNode.path.join("/")===n.dataset.layerGroup;
  n.setAttribute("aria-selected",String(selected));
 });
 window.GWSystem?.refreshClipboardCommands?.();
}
function tableAction(row,event){
 const target=String(row.dataset.feature);
 const ids=tableIds();
 const combine=event.altKey?"remove":event.ctrlKey?"toggle":event.shiftKey?"add":"create";
 const start=event.shiftKey&&tableAnchor&&ids.includes(tableAnchor)?ids.indexOf(tableAnchor):ids.indexOf(target);
 tableAnchor=event.shiftKey&&tableAnchor?tableAnchor:target;
 const from=Math.min(start,ids.indexOf(target)),to=Math.max(start,ids.indexOf(target));
 window.GWSystem?.setSelection(tableItems(ids.slice(from,to+1)),{combine});
 if(event.type==="pointerdown"){drag={kind:"table",anchor:ids.indexOf(target),ids,combine:event.altKey?"remove":event.ctrlKey?"add":"create",last:target};}
}
function layerAction(row,event){
 const state=window.GeoWorkspace?.state;
 const layer=state?.layers.find(l=>l.id===row.dataset.layer);
 if(!layer)return;
 const ids=[...document.querySelectorAll("#layer-list .layer-row[data-layer]")].map(n=>n.dataset.layer);
 const target=layer.id;
 const a=event.shiftKey&&layerAnchor&&ids.includes(layerAnchor)?ids.indexOf(layerAnchor):ids.indexOf(target);
 if(!event.shiftKey)layerAnchor=target;
 const range=ids.slice(Math.min(a,ids.indexOf(target)),Math.max(a,ids.indexOf(target))+1);
 if(event.ctrlKey){if(chosenLayers.has(target))chosenLayers.delete(target);else chosenLayers.add(target);}
 else if(event.shiftKey)range.forEach(id=>chosenLayers.add(id));
 else{chosenLayers.clear();chosenLayers.add(target);}
 window.GeoWorkspace?.activate(layer);
 currentNode={kind:"layer",ids:[...chosenLayers],path:Array.isArray(layer.groupPath)?layer.groupPath.slice():String(layer.groupPath||"").split("/").filter(Boolean)};
 refreshLayerHighlights();
 if(event.type==="pointerdown")drag={kind:"layer",anchor:ids.indexOf(target),ids,combine:event.ctrlKey||event.shiftKey?"add":"create",last:target};
}
document.addEventListener("pointerdown",e=>{
 syncDocument();
  if(e.button!==0)return;
 const category=e.target.closest("#layer-list [data-layer-category]");
  if(category)choose({kind:"root",path:[]});
  const group=e.target.closest("#layer-list .gw-layer-group[data-layer-group]");
 if(group){
  e.preventDefault();e.stopPropagation();
     choose({kind:"group",path:(group.dataset.layerGroup||"").split("/").filter(Boolean)});
   e.stopImmediatePropagation();return;
  }
  if(e.target.closest("input,textarea,select,button,.layer-more,.layer-check,.result-resize-grip"))return;
 if(e.target.closest(".gw-attribute-host .gw-attr-table"))return; // B3 owns mouse selection without moving the map.
 const tr=e.target.closest(".data-table tbody tr[data-feature]");
 if(tr){if(tr.dataset.remote==="true"||e.altKey)return;e.preventDefault();e.stopPropagation();tableAction(tr,e);return;}
 const layer=e.target.closest("#layer-list .layer-row[data-layer]");
 if(layer){e.preventDefault();e.stopPropagation();layerAction(layer,e);}
},true);
document.addEventListener("pointermove",e=>{
 if(!drag||!(e.buttons&1))return;
 const hit=document.elementFromPoint(e.clientX,e.clientY);
 if(!hit)return;
 const target=drag.kind==="table"?hit.closest(".data-table tbody tr[data-feature]"):hit.closest("#layer-list .layer-row[data-layer]");
 if(!target)return;
 const id=drag.kind==="table"?target.dataset.feature:target.dataset.layer;
 if(id===drag.last||!drag.ids.includes(id))return;
 drag.last=id;
 const indexes=[drag.anchor,drag.ids.indexOf(id)].sort((a,b)=>a-b);
 const range=drag.ids.slice(indexes[0],indexes[1]+1);
 if(drag.kind==="table"){
  window.GWSystem?.setSelection(tableItems(range),{combine:drag.combine});
 }else{
  if(drag.combine==="create")chosenLayers.clear();
  range.forEach(v=>chosenLayers.add(v));
  refreshLayerHighlights();
 }
 e.preventDefault();
},true);
document.addEventListener("pointerup",()=>{drag=null;},true);
document.addEventListener("pointercancel",()=>{drag=null;},true);
document.addEventListener("click",e=>{
 if(e.target.closest(".gw-attribute-host .gw-attr-table"))return;
 if(e.target.closest(".data-table tbody tr[data-feature]:not([data-remote='true'])")){e.preventDefault();e.stopImmediatePropagation();}
 else if(e.target.closest("#layer-list .gw-layer-group[data-layer-group]")){e.preventDefault();e.stopImmediatePropagation();}
 else if(e.target.closest("#layer-list .layer-row[data-layer]")&&!e.target.closest(".layer-more,.layer-check,input,button")){e.stopImmediatePropagation();}
},true);
document.addEventListener("selectstart",e=>{
 // selectstart can originate from Text nodes or a document, not only HTMLElement.
  if(e.target instanceof Element && e.target.closest(".data-table,.layer-row,#gw-tree,#gw-entries"))e.preventDefault();
});
document.addEventListener("keydown",e=>{
  if(!(e.ctrlKey||e.metaKey)||e.target.closest?.("input,textarea,select,[contenteditable],.gw-attribute-host"))return;
  const cmd=e.key.toLowerCase()==="c"?"copyfeature":e.key.toLowerCase()==="x"?"cutfeature":e.key.toLowerCase()==="v"?(e.shiftKey?"pastespecial":"pastefeature"):null;
  if(!cmd)return;e.preventDefault();
  if(window.GWSystem?.clipboardEnabled?.(cmd))window.GWExtensions?.execute?.(cmd);
 },true);
 document.addEventListener("contextmenu",e=>{
  const row=e.target.closest?.("#layer-list .layer-row[data-layer]");
  if(row&&!chosenLayers.has(row.dataset.layer))choose({kind:"layer",ids:[row.dataset.layer],path:(row.dataset.groupPath||"").split("/").filter(Boolean)});
 },true);
 const observer=new MutationObserver(()=>refreshLayerHighlights());
const watcher=setInterval(()=>{
 const el=$("#layer-list");if(!el)return;
 clearInterval(watcher);observer.observe(el,{childList:true});
},200);
window.GWRowSelection={choose,adoptDocument(){syncDocument();refreshLayerHighlights();},get currentNode(){syncDocument();return {...currentNode,path:[...(currentNode.path||[])],ids:[...chosenLayers]};},get selectedLayerIds(){syncDocument();return [...chosenLayers];},reset(){currentNode={kind:"root",path:[]};chosenLayers.clear();tableAnchor=null;layerAnchor=null;drag=null;refreshLayerHighlights();}};
})();
