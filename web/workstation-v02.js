/* GeoWorkspace Studio 0.2: map/tree context actions + async Python task center. */
(()=>{
"use strict";
const $=id=>document.getElementById(id);
const G=()=>window.GeoWorkspace;
const S=()=>G()?.state;
const safe=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const menu=$("gis-context-menu"), panel=$("task-center");
let menuActions=[],tasks=[],liveTasks=[],busy=false,seen=new Set(),resultText=new Map();
let historyMode=false,historyCursor="",historyStack=[],taskLogs=new Map();
let menuTrail=[],menuOwner=null,menuOrigin=null;
function closeMenu(){menu.hidden=true;menuActions=[];menuTrail=[];}
function drawMenu(label,entries,back=false){
 menuActions=entries;
 menu.innerHTML=(back?'<button type="button" data-menu-back>‹ 返回</button>':'')+'<div class="gis-menu-heading">'+safe(label)+'</div>'+
 entries.map((x,i)=>x.separator?'<div class="gis-menu-divider" role="separator"></div>':
 '<button type="button" role="menuitem" data-index="'+i+'" '+(x.disabled?'disabled aria-disabled="true"':'')+
 (x.children?' aria-haspopup="menu"':'')+(x.reason?' data-gw-tooltip="'+safe(x.reason)+'"':'')+'><span>'+safe(x.name)+'</span><small>'+safe(x.placeholder?'待开发':x.children?'›':x.shortcut||'')+'</small></button>').join("");
 menu.hidden=false;
 const w=Math.max(234,menu.offsetWidth),h=menu.offsetHeight;
 menu.style.left=Math.max(8,Math.min(window.innerWidth-w-8,menuOrigin.x))+"px";
 menu.style.top=Math.max(8,Math.min(window.innerHeight-h-8,menuOrigin.y))+"px";
 window.GWUI?.bind?.(menu);
 menu.querySelector('button:not([disabled])')?.focus({preventScroll:true});
}
function openMenu(e,label,entries){
 if(!e)return;
 e.preventDefault?.();e.stopPropagation?.();closeMenu();
 menuOwner=window.GWDocuments?.activeId;menuOrigin={x:e.clientX??e.pageX??0,y:e.clientY??e.pageY??0};
 menuTrail=[{label,entries}];drawMenu(label,entries);
}
function menuBack(){
 if(menuTrail.length<2){closeMenu();return;}
 menuTrail.pop();const current=menuTrail.at(-1);drawMenu(current.label,current.entries,menuTrail.length>1);
}
menu.addEventListener("click",e=>{
 const b=e.target.closest("button");if(!b||b.disabled)return;
 if(b.hasAttribute("data-menu-back")){menuBack();return;}
 const a=menuActions[Number(b.dataset.index)];if(!a)return;
 if(menuOwner!==window.GWDocuments?.activeId){closeMenu();G()?.toast?.("地图已切换，请重新打开菜单",true);return;}
 if(a.children){menuTrail.push({label:a.name,entries:a.children});drawMenu(a.name,a.children,true);return;}
 closeMenu();
 Promise.resolve().then(()=>a.run?.()).catch(reportLayerMenuError);
});
document.addEventListener("pointerdown",e=>{
 if(!menu.hidden&&!e.target.closest("#gis-context-menu"))closeMenu();
 if(!panel.hidden&&!e.target.closest("#task-center,#task-center-trigger"))closeTaskPanel();
},true);
document.addEventListener("keydown",e=>{
 if(e.key==="Escape"){if(!menu.hidden){e.preventDefault();menuBack();}else closeTaskPanel();return;}
 if(menu.hidden)return;
 const items=[...menu.querySelectorAll("button:not([disabled])")];
 if(e.key==="ArrowDown"||e.key==="ArrowUp"){
  e.preventDefault();const i=items.indexOf(document.activeElement);
  items[(i+(e.key==="ArrowDown"?1:items.length-1))%items.length]?.focus();
 }
 if(e.key==="ArrowLeft"){e.preventDefault();menuBack();}
 if((e.key==="Enter"||e.key==="ArrowRight")&&menu.contains(document.activeElement)){
  e.preventDefault();document.activeElement.click();
 }
});
function setLayer(l){G().activate(l);}
function fitLayer(l){
 const group=S().geo.get(l.id);
 const b=group?.getBounds();
 if(b?.isValid())S().map.fitBounds(b.pad(.16),{maxZoom:17,animate:false});
 setLayer(l);
}
function redraw(){
 G().refresh();
 G().bringToFront();
}
function stats(){return S().layers.reduce((n,l)=>n+l.features.length,0);}
async function rename(l,presetName){
 const name=typeof presetName==="string"?presetName:await window.GWUI?.promptText?.({title:"重命名图层",message:"设置图层名称",defaultValue:l.name});
 if(name==null)return;
 const trimmed=name.trim();
 if(!trimmed||trimmed.length>80){G().toast("图层名需要 1–80 个字符",true);return;}
 l.name=trimmed;redraw();G().log("已重命名图层："+trimmed);
}
function reorder(l,delta){
 if(window.GWLayerTree){window.GWLayerTree.shift(l.id,delta);return;}
 const list=S().layers,i=list.indexOf(l),j=i+delta;
 if(i<0||j<0||j>=list.length)return;
 [list[i],list[j]]=[list[j],list[i]];
 redraw();G().log("调整图层顺序："+l.name);
}
function clone(l){
 // A GIS "duplicate layer" shares the original *read-only* source, not a
 // JSON deep-copy of hundreds of thousands of geometries on the UI thread.
 const copy={...l,id:"copy-"+Date.now()+"-"+Math.floor(Math.random()*10000),
  name:l.name+" - 副本",visible:true,
  features:l.stream?[]:l.features.slice(),
  loadedCount:l.stream?0:l.features.length};
 for(const key of Object.keys(copy))if(key.startsWith("_gw"))delete copy[key];
 const list=S().layers;list.splice(list.indexOf(l),0,copy);
 G().attach(copy);redraw();G().activate(copy);
 if(copy.stream)window.GWViewport?.schedule?.();
 G().log("复制图层引用："+l.name+"（未复制原始数据）");
}
function remove(l){
 G().showConfirm("移除图层","确定从当前地图移除「"+l.name+"」？此操作不会删除后台 GIS 文件，但将丢失当前未导出的修改。",()=>{
  const state=S(),group=state.geo.get(l.id);
  if(group)state.map.removeLayer(group);
  state.geo.delete(l.id);
  state.layers=state.layers.filter(x=>x.id!==l.id);
  state.drafts=state.drafts.filter(d=>d.id!==l.id);
  state.undone=state.undone.filter(d=>d.id!==l.id);
  if(state.layer?.id===l.id)state.layer=state.layers[0]||null;
  state.feature=null;
  window.GWDocuments?.releaseUnusedSources?.([l]);
  redraw();G().log("移除工作区图层："+l.name);
 });
}
function makeVisible(l,visible){
 G().setLayersVisible([l],visible);
 redraw();
 G().log((visible?"显示":"隐藏")+"图层："+l.name);
}
function showProps(l){
 const target=l?live(l):S()?.layer;
 if(target)setLayer(target);
 if(window.GWLayerProperties?.open){window.GWLayerProperties.open(target);return;}
 G()?.toast?.("图层属性窗口组件尚未就绪",true);
}
function showStyle(l){
 const target=l?live(l):S()?.layer;
 if(target)setLayer(target);
 if(window.GWLayerProperties?.open){window.GWLayerProperties.open(target,{tab:"symbology"});return;}
 window.GWStyle07?.open?.({pane:"layer"});
}
function showTable(l){
 setLayer(l);
 window.GWAttributeTable?.openLayer?.(l);
 G().bottomTab("attributes");
}
const sep={separator:true};
const pending=name=>({name,disabled:true,placeholder:true,reason:"此项尚未移植，保留参考项目入口"});
const execute=id=>window.GWUI?.invoke?.(id)??window.GWExtensions?.execute?.(id);
const live=l=>{if(!S()?.layers.includes(l))throw Error("图层已移除，请重新打开菜单");return l;};
function reportLayerMenuError(error){
 window.GWDiagnostics?.emit?.("web.ui","WARN","GIS_CONTEXT_ACTION_FAILED","GIS 右键菜单操作未完成");
 G()?.toast?.(error.message,true);
}
const pathOf=l=>Array.isArray(l.groupPath)?l.groupPath:String(l.groupPath||"").split("/").filter(Boolean);
const inside=(l,p)=>p.every((v,i)=>pathOf(l)[i]===v);
function selectedLayers(l){
 const ids=window.GWRowSelection?.selectedLayerIds||[];
 return ids.includes(l.id)?S().layers.filter(x=>ids.includes(x.id)):[l];
}
function removeContents(layers,path=null){
 const owner=window.GWDocuments?.activeId,ids=layers.map(l=>l.id);
 G().showConfirm("移除地图内容","从当前地图移除"+ids.length+" 个图层"+(path?"及分组“"+path.join(" / ")+"”":"")+"？源数据文件不会删除。",()=>{
  if(owner!==window.GWDocuments?.activeId)return G().toast("地图已切换，操作已取消",true);
  if(ids.length&&!window.GWDocuments?.removeLayers?.(owner,ids))return G().toast("图层已变化，请重试",true);
  if(path)window.GWDocuments?.removeGroup?.(owner,path);
  else window.GWDocuments?.setGroups?.([]);
  window.GWRowSelection?.reset?.();G().refresh();window.GWProject?.noteEdit?.();
 });
}
function setManyVisible(layers,value){
 G().setLayersVisible(layers,value);
 G().refresh();window.GWViewport?.schedule?.();window.GWProject?.noteEdit?.();
}
function clipboardMenu(name,id){return {name,disabled:!window.GWSystem?.clipboardEnabled?.(id),run:()=>execute(id)};}
function fitContents(layers){
 const bounds=layers.map(l=>S().geo.get(l.id)?.getBounds?.()).filter(b=>b?.isValid?.());
 const combined=bounds.reduce((a,b)=>a?a.extend(b):window.L.latLngBounds(b.getSouthWest(),b.getNorthEast()),null);
 if(combined?.isValid())S().map.fitBounds(combined.pad(.16),{maxZoom:17,animate:false});
 else G().toast("当前目标没有可定位的空间范围",true);
}
function openLabelSettings(){
 const layer=S()?.layer;
 if(!layer||["raster","table"].includes(layer.kind)){
  const vector=S()?.layers.find(l=>!["raster","table"].includes(l.kind));
  if(vector)setLayer(vector);else return G()?.toast?.("没有可标注的矢量图层",true);
 }
 window.GWStyle07?.open?.();
 const control=document.getElementById("b07x-label-enabled");
 control?.scrollIntoView?.({block:"center"});control?.focus?.();
}
const layerFileFormats={
 dxf:[{ext:".dxf",label:"AutoCAD DXF (*.dxf)"}],
 definition:[
  {ext:".zglayer",label:"ZEROGIS 图层 (*.zglayer)"},
  {ext:".qlr",label:"QGIS 图层定义 (*.qlr)"},
  {ext:".lyrx",label:"ArcGIS Pro 图层文件 (*.lyrx)"}
 ],
 definitionVector:[
  {ext:".zglayer",label:"ZEROGIS 图层 (*.zglayer)"},
  {ext:".qlr",label:"QGIS 图层定义 (*.qlr)"},
  {ext:".lyrx",label:"ArcGIS Pro 图层文件 (*.lyrx)"},
  {ext:".qml",label:"QGIS 图层样式 (*.qml · 仅样式)"},
  {ext:".sld",label:"OGC SLD 样式 (*.sld · 仅样式)"}
 ]
};
function pickLayerOutput(layer,format,title){
 const defaultName=layer.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").trim().slice(0,75)||"图层";
 const key=format==="definition"&&["point","line","polygon"].includes(layer?.kind)?"definitionVector":format;
 const formats=Array.isArray(layerFileFormats[key])?layerFileFormats[key]:[layerFileFormats[key]];
 return window.GWPathPicker.pickSave({title,defaultName,formats,workspaceOnly:true});
}
async function saveLayerDefinition(layer){
 const owner=window.GWDocuments.activeId;
 const path=await pickLayerOutput(layer,"definition","另存为图层文件");
 if(!path||owner!==window.GWDocuments.activeId)return;
 const spec=window.GWDocuments.layerDefinition(live(layer));
 if(!spec)throw Error("当前图层没有可保存的本地数据源引用");
 const res=await window.GWSystem.api("/api/fs/layer-definition/save",{method:"POST",data:{path,layer:spec}});
 G().toast(res?.styleOnly?"已保存样式文件，可在「符号库管理」中导入应用":"已保存图层文件，可从「添加数据」重新加载");
}
function currentScale(){
 const map=S().map;
 return window.GWSystem.scaleDenominator(map.getCenter().lat,map.getZoom());
}
function setScaleRange(layer,bound){
 const range=bound?{far:null,near:null,...layer.scaleRange,[bound]:currentScale()}:null;
 if(range?.far&&range.near&&range.near>range.far)throw Error("当前比例超出另一端的限制，请调整地图比例后再设置");
 layer.scaleRange=range;
 if(G().syncLayerVisibility(layer)){
  window.GWEditor?.onLayerVisibilityChanged?.();window.GWLabels07?.schedule?.();
  window.GWMapLibre?.refreshStatus?.();G().bringToFront();window.GWViewport?.schedule?.();
 }
 window.GWProject?.noteEdit?.();
 G().toast(range?"已设置图层比例为 1:"+Math.round(range[bound]).toLocaleString("zh-CN"):"已清除图层可见比例范围");
}
function zoomToVisible(layer){
 const {far,near}=layer.scaleRange||{};
 const map=S().map,latitude=map.getCenter().lat;
 const zoom=window.GWSystem.zoomForScale(near||far,latitude);
 if(zoom===null||zoom>(map.raw?.getMaxZoom?.()??22))throw Error("图层的可见比例超出当前位置支持的缩放范围");
 map.setZoom(zoom);
}
async function convertLayerData(layer,action,fids,owner){
 const documents=window.GWDocuments,stillCurrent=()=>documents.activeId===owner&&S().layers.includes(layer);
 if(!stillCurrent())throw Error("地图或图层已切换，请重新打开菜单");
 const params={documentId:owner,action};
 if(layer.sourcePath)Object.assign(params,{path:layer.sourcePath,layer:layer.sourceLayer||"",fids});
 else{
  const selected=fids?new Set(fids):null;
  params.geometries=layer.features.filter(feature=>feature.geometry&&(!selected||selected.has(String(feature.id)))).map(feature=>feature.geometry);
 }
 if(action==="graphics"){
  const graphics={name:layer.name.slice(0,62)+" 图形",color:layer.color,groupPath:pathOf(layer),
   radius:layer.radius,weight:layer.weight,opacity:layer.opacity};
  return window.GWSystem.saveDiskGraphics(params,graphics,"保存转换后的图形图层");
 }
 if(fids?.length>1000)throw Error("单次导出所选要素最多 1,000 个，请缩小选择范围或导出全部");
 params.output=await pickLayerOutput(layer,"dxf","导出至 CAD");
 if(!params.output||!stillCurrent())return;
 await window.GeoWorkspaceTasks.runMapTask("layer_menu_data",params,
  result=>G().toast("已写出 DXF，共 "+result.exported.toLocaleString("zh-CN")+" 个 CAD 图元"));
}
function openLayerConversion(layer,action){
 const owner=window.GWDocuments.activeId;
 const count=window.GWAttributeTable?.selectedCountFor?.(layer)||0;
 const title=action==="dxf"?"导出至 CAD":"要素转图形";
 const description=action==="dxf"?"DXF 使用原始源坐标，输出几何图元。":"从原始要素生成磁盘图形图层。";
 const limit=action==="dxf"?1000:Infinity;
 const launch=selected=>{
  window.GWSystem.closeDialog();
  void Promise.resolve().then(()=>{
   if(window.GWDocuments.activeId!==owner)return;
   const fids=selected?window.GWAttributeTable.getSelected(layer):null;
   if(selected&&!fids.length)throw Error("当前图层已无选中的要素");
   return convertLayerData(layer,action,fids,owner);
  }).catch(reportLayerMenuError);
 };
 const buttons=[{text:"取消",run:()=>window.GWSystem.closeDialog()},{text:"全部要素",run:()=>launch(false),primary:!count}];
 if(count&&count<=limit)buttons.push({text:"所选要素（"+count.toLocaleString("zh-CN")+"）",primary:true,run:()=>launch(true)});
 window.GWSystem.dialog(title,'<p class="gw-info">'+description+(count>limit?" 所选范围超过 "+limit.toLocaleString("zh-CN")+" 个要素的单次上限。":"")+'</p>',buttons);
}
function layerEntries(l){
 const table=l.kind==="table",raster=l.kind==="raster",graphics=l.localGraphic===true||l.graphicsStorage===true;
 const vector=["point","line","polygon"].includes(l.kind)&&!graphics;
 const spatial=raster||vector||graphics,ready=!l.missing;
 const source=ready&&l.sourcePath&&!l.sourceDescriptor;
 const tableApi=window.GWAttributeTable,relations=window.GWTableRelations;
 const selected=tableApi?.selectedCountFor?.(l)||0;
 const relationTarget=tableApi?.available?.().some(other=>other!==l&&!other.missing&&!other.localGraphic);
 const action=(name,fn,disabled=false,reason="")=>({name,disabled,reason,run:()=>{live(l);return fn();}});
 const entries=[];
 if(table||vector)entries.push(action("打开属性表",()=>showTable(l),!ready,"打开当前图层的原始属性"),sep);
 entries.push(clipboardMenu("复制(C)","copyfeature"),action("移除(R)",()=>{
  const owner=window.GWDocuments.activeId,items=selectedLayers(l);
  G().showConfirm("移除图层","从当前地图移除 "+items.length+" 个图层？源数据会保留。",()=>{
   if(owner!==window.GWDocuments.activeId)return;
   window.GWDocuments.removeLayers(owner,items.map(x=>x.id));window.GWRowSelection?.reset?.();
  });
 }));
 if(table)entries.push({name:"数据(D)",children:[action("导出数据(E)...",()=>{
  if(window.GWDataCreateExport?.openExport)return window.GWDataCreateExport.openExport(l);
  showTable(l);return window.GWTableTools.openExportDialog(false);
 },!ready,"导出当前数据至本地文件或 ArcGIS 数据库")]});
 if(vector||raster&&source){
  const children=[action("导出数据(E)...",()=>{
   if(window.GWDataCreateExport?.openExport)return window.GWDataCreateExport.openExport(l);
   return window.GWToolbox.open(raster?"raster_export":"vector_export",{path:l.sourcePath,layer:l.sourceLayer||""});
  },!ready||(!source&&!l.features?.length),"导出数据为软件支持的所有格式或 ArcGIS GDB / MDB")];
  if(vector)children.push(action("导出至 CAD(C)...",()=>openLayerConversion(l,"dxf"),!source,"使用已保存的源要素写出 DXF"));
  entries.push({name:"数据(D)",children});
 }
 if(table||vector||raster||graphics){
  const canExport=ready&&(source||Array.isArray(l.features));
  entries.push(action("导出(E)...",()=>window.GWDataCreateExport?.openExport?.(l),!canExport||!window.GWDataCreateExport,
   canExport?"导出为全部支持的数据格式及 ArcGIS .gdb / .mdb 数据库":"当前图层暂无可导出的本地数据"));
 }
 if(spatial&&!graphics&&!l.sourceDescriptor){
  const canSave=window.GWDocuments?.layerDefinition?.(l);
  entries.push(sep,action("另存为图层文件(Y)...",()=>saveLayerDefinition(l),!canSave,
   canSave?"保存图层样式、比例范围和数据源引用":"当前图层没有可保存的本地数据源引用"));
 }
 if(table||vector)entries.push({name:"连接和关联(J)",children:[
  action("连接(J)...",()=>relations.openAddJoinDialog(l),!ready||!relations||!relationTarget,"需要另一个可用的属性图层"),
  action("移除连接(E)...",()=>relations.openRemoveJoinDialog(l),!relations?.joinsForLayer(l).length,"移除当前图层已有的字段连接"),
  action("关联(R)...",()=>relations.openAddRelateDialog(l),!ready||!relations||!relationTarget,"需要另一个可用的属性图层"),
  action("移除关联(M)...",()=>relations.openRemoveRelateDialog(l),!relations?.relatesForLayer(l).length,"移除当前图层参与的表关联")
 ]});
 if(spatial)entries.push(sep,
  action("缩放至图层(Z)",()=>fitContents([l]),!ready),
  action("缩放至可见(M)",()=>zoomToVisible(l),!ready||!l.visible||!l.scaleRange,"需要已勾选图层和已设置的可见比例"),
  {name:"可见比例范围(V)",disabled:!ready,children:[
   action("设置最小比例(N)",()=>setScaleRange(l,"far"),false,"以当前比例作为最远可见距离"),
   action("设置最大比例(X)",()=>setScaleRange(l,"near"),false,"以当前比例作为最近可见距离"),
   action("清除比例范围(C)",()=>setScaleRange(l,null),!l.scaleRange)
  ]});
 if(vector)entries.push({name:"选择(S)",disabled:!ready,children:[
  action("缩放至所选要素(Z)",()=>window.GWSystem.zoomSelected(l.id),!selected||!l.visible),
  action("平移至所选要素(T)",()=>window.GWSystem.zoomSelected(l.id,null,{panOnly:true}),!selected||!l.visible),
  action("清除所选要素(C)",()=>tableApi.clearLayerSelection(l),!selected),
  action("切换选择(S)",()=>tableApi.selectLayerRecords(l,true),!tableApi?.canSelectLayer?.(l),"反选当前图层的完整记录集"),
  action("全选(A)",()=>tableApi.selectLayerRecords(l,false),!tableApi?.canSelectLayer?.(l),"选择当前图层的全部有效记录"),
  action("复制所选要素的记录(R)",()=>tableApi.copySelected(l),!selected),
  action("打开显示所选要素的表(E)",()=>{showTable(l);tableApi.setRecordScope(true);},!selected)
 ]},sep,
  action("标注要素(L)",()=>{setLayer(l);openLabelSettings();},!ready,"打开当前图层的符号与标注设置"),
  action("要素转图形(F)...",()=>openLayerConversion(l,"graphics"),!ready||!(source||l.features?.length),"从已保存的原始几何创建图形图层"));
 if(l.graphicsStorage&&ready)entries.push({name:"绘制图形",children:[
  action("绘制点",()=>{setLayer(l);return execute("point");}),
  action("绘制线",()=>{setLayer(l);return execute("line");}),
  action("绘制面",()=>{setLayer(l);return execute("polygon");})
 ]});
 entries.push(sep,action("属性(I)...",()=>showProps(l)));
 return entries;
}
function layerMenu(l,e){
 live(l);setLayer(l);
 if(!(window.GWRowSelection?.selectedLayerIds||[]).includes(l.id))window.GWRowSelection?.choose?.({kind:"layer",ids:[l.id],path:pathOf(l)});
 openMenu(e,l.name,layerEntries(l));
}
function projectEntries(){
 const layers=S().layers;
 return [
  {name:"添加数据(T)...",run:()=>execute("adddata")},
  {name:"新建图层组(G)",run:()=>window.GWSystem.newContentGroup([])},sep,
  clipboardMenu("粘贴(P)","pastefeature"),clipboardMenu("选择性粘贴...","pastespecial"),sep,
  {name:"打开所有图层(Y)",disabled:!layers.some(l=>!l.visible),run:()=>setManyVisible(layers,true)},
  {name:"关闭所有图层(L)",disabled:!layers.some(l=>l.visible),run:()=>setManyVisible(layers,false)},
  {name:"移除所有图层(R)",disabled:!layers.length&&!(window.GWDocuments?.groups||[]).length,run:()=>removeContents(layers)},sep,
  {name:"展开所有图层(X)",run:()=>window.GWLayerTree.setExpanded(true)},
  {name:"折叠所有图层(C)",run:()=>window.GWLayerTree.setExpanded(false)},
  {name:"参考比例(S)",children:[pending("设置参考比例(S)"),pending("清除参考比例(E)"),pending("缩放至参考比例(Z)")]},
  {name:"标记(B)",children:[{name:"标注管理器(M)...",disabled:!layers.some(l=>!["raster","table"].includes(l.kind)),run:()=>openLabelSettings()},pending("暂停标注(A)"),pending("查看未放置的标注(U)")]},sep,
  pending("要素转图形(F)..."),sep,pending("将图形转换为要素(V)...")
 ];
}
function projectMenu(e){
 window.GWRowSelection?.choose?.({kind:"root",path:[]});
 openMenu(e,"图层列表",projectEntries());
}
function groupMenu(path,e){
 window.GWRowSelection?.choose?.({kind:"group",path});
 const layers=S().layers.filter(l=>inside(l,path));
 openMenu(e,path.join(" / "),[
  {name:"新建图层组(G)",run:()=>window.GWSystem.newContentGroup(path)},sep,
  clipboardMenu("复制(C)","copyfeature"),clipboardMenu("粘贴(P)","pastefeature"),clipboardMenu("选择性粘贴...","pastespecial"),
  {name:"移除(R)",run:()=>removeContents(layers,path)},pending("取消分组(U)"),sep,
  {name:"缩放至图层(Z)",disabled:!layers.some(l=>l.kind!=="table"),run:()=>fitContents(layers)},sep,
  pending("重命名图层组(M)...")
 ]);
}
function featureMenu(l,f,e){
 openMenu(e,(f.properties?.名称||f.properties?.编号||"地图要素"),[
  {name:"查看要素属性",run:()=>G().select(l,f)},
  {name:"缩放至要素",run:()=>G().select(l,f)},
  {name:"打开所属图层属性表",run:()=>showTable(l)},
  {name:"复制要素编号",run:()=>navigator.clipboard?.writeText(String(f.properties?.编号||f.id||""))},
  {name:"查看所属图层",run:()=>showProps(l)}
 ]);
}
document.addEventListener("contextmenu",e=>{
 if(!S()?.csrf||$("app-shell").hidden)return;
 const row=e.target.closest("#layer-list .layer-row");
 if(row){const l=S().layers.find(x=>x.id===row.dataset.layer);if(l)layerMenu(l,e);return;}
 if(e.target.closest(".tree-project,.tree-group-heading,#left-layers")){projectMenu(e);return;}
 if(e.target.closest(".gw-attr-table"))return; // The attribute table owns its row and field menus.
 if(e.target.closest("#bottom-panel-body tr[data-feature]")){
  const l=S().layer,f=l?.features.find(x=>String(x.id)===e.target.closest("tr").dataset.feature);
  if(l&&f)featureMenu(l,f,e);return;
 }
 if(e.target.closest("#map-stage")&&!e.target.closest("button,input")){
   openMenu(e,"地图操作",[
    {name:"全图范围",run:()=>G().fit()},
    {name:"打开图层目录",run:()=>G().togglePanel("left",false)},
    {name:"打开当前属性表",run:()=>S().layer?showTable(S().layer):G().toast("未选择图层")},
    {name:"开始绘制点",run:()=>G().command("point")},
    {name:"任务中心",run:()=>openTaskPanel()}
   ]);
 }
});
window.GeoWorkspaceContext={layer:layerMenu,root:projectMenu,group:groupMenu,layerEntries,projectEntries,map:e=>{if(e){openMenu(e,"地图操作",[
 {name:"全图显示",run:()=>G().fit()},
 {name:"绘制点",run:()=>G().command("point")},
 {name:"绘制线",run:()=>G().command("line")},
 {name:"绘制面",run:()=>G().command("polygon")},
 {name:"打开属性表",run:()=>S().layer?showTable(S().layer):G().toast("未选图层")},
 {name:"任务中心",run:()=>openTaskPanel()}
 ]);}},feature:featureMenu,close:closeMenu};
async function call(path,method="GET",body){
 const headers={Accept:"application/json"};
 if(method!=="GET"){headers["Content-Type"]="application/json";headers["X-CSRF-Token"]=S()?.csrf||"";}
 const response=await fetch(path,{method,headers,body:body==null?undefined:JSON.stringify(body),credentials:"same-origin"});
 const result=await response.json();
 if(response.status===401){location.reload();throw new Error("登录状态失效");}
 if(!response.ok)throw new Error(result.error||"任务操作失败");
 return result;
}
function openTaskPanel(){
 panel.hidden=false;
 $("task-center-trigger").setAttribute("aria-expanded","true");
  window.GWInteraction?.panel("tasks",true);
 void refreshTasks();
}
function closeTaskPanel(){
 panel.hidden=true;
 $("task-center-trigger").setAttribute("aria-expanded","false");
  window.GWInteraction?.panel("tasks",false);
}
function describeResult(t){
 const r=t.result;
 if(!r)return "";
 if(t.kind==="edit_open")return "已开启 "+r.opened+" / "+r.total+" 个图层或表";
 if(t.kind==="quality")return "检查 "+r.checked+" · 通过 "+r.passed+" · 问题 "+(r.issues?r.issues.length:0);
 if(t.kind==="source_inspect")return "真实图层 "+(r.layer||"")+" · 要素 "+r.featureCount+" · 字段 "+(r.fieldCount??0)+" · "+(r.engine||"");
 if(t.kind==="vector_export")return "已转换 "+(r.name||"")+" · "+(r.format||"")+" · 要素 "+(r.featureCount??"")+" · 字段 "+(r.fieldCount??0)+(r.verified?" · 已回读":"");
 if(t.kind==="vector_buffer"){
  const unit=r.linearUnit&&r.linearUnit.name?r.linearUnit.name:"";
  return "缓冲区 "+(r.distance??"")+" "+unit+" · 要素 "+(r.featureCount??"")+" · "+(r.geometry||"")+(r.verified?" · 已回读":"");
 }
 if(t.kind==="vector_intersection"){
  const area=r.areaSum==null?"":" · 面积 "+r.areaSum;
  return "相交 · 要素 "+(r.featureCount??"")+" · "+(r.geometry||"")+(r.empty?" · 空结果":"")+area+(r.verified?" · 已回读":"");
 }
 if(t.kind==="vector_clip"){
  const area=r.areaSum==null?"":" · 面积 "+r.areaSum+" "+(r.areaUnit||"");
  const length=r.lengthSum==null?"":" · 长度 "+r.lengthSum+" "+(r.lengthUnit||"");
  return "裁剪 · 要素 "+(r.featureCount??"")+" · "+(r.geometry||"")+(r.empty?" · 空结果":"")+area+length+(r.extent?" · 范围已回读":"")+(r.verified?" · 已回读":"");
 }
 if(t.kind==="raster_export")return "已转换 "+(r.name||"")+" · "+(r.width??"")+"×"+(r.height??"")+" · 波段 "+(r.bandCount??"")+" · "+crsLabel(r.crs)+(r.verified?" · 已回读":"");
 if(t.kind==="batch_inspect")return "批量完成 "+(r.completed??0)+"/"+(r.total??0)+" · 失败 "+(r.failed??0)+" · 取消 "+(r.cancelled??0);
 if(t.kind==="inventory"&&r.total!=null)return "统计 "+r.total+" 个要素"+(r.note?" · "+r.note:"");
 if(t.kind==="select_attribute")return "图层 "+(r.layerName||r.layer||"")+" · 命中 "+(r.matched??0)+" 条";
 if(t.kind==="select_location")return "目标 "+(r.targetLayerName||"")+" · 命中 "+(r.matched??0)+" 条";
 if(r.total!=null)return "统计 "+r.total+" 个要素";
 return "";
}
function crsLabel(crs){
 if(!crs)return "";
 if(typeof crs==="string")return crs;
 if(crs.authority&&crs.code!=null)return String(crs.authority)+":"+String(crs.code);
 return crs.name?String(crs.name):"";
}
function appendConversionTable(parent,result){
 const output=result.output||{};
 const table=document.createElement("table");
 table.className="task-result-table";
 const head=document.createElement("tr");
 for(const label of ["项目","回读结果"]){
  const cell=document.createElement("th");
  cell.textContent=label;
  head.append(cell);
 }
 table.append(head);
 const rows=[
  ["格式",result.format],
  ["图层",output.layer||result.sourceLayer],
  ["要素数",output.featureCount??result.featureCount],
  ["坐标系",crsLabel(output.crs||result.crs)],
  ["核对",result.verified?"要素数、字段与坐标系已回读":"未完成坐标系核对"],
 ];
 if(result.attributeFilter&&result.attributeFilter.field){
  rows.push(["等值筛选",String(result.attributeFilter.field)+" = "+String(result.attributeFilter.value??"")]);
 }
 if(Array.isArray(result.fieldMap)&&result.fieldMap.length){
  rows.push(["字段映射",result.fieldMap.map(item=>String(item&&item.source||"")+" → "+String(item&&item.name||"")).join(", ")]);
 }
 if(result.limitations)rows.push(["范围",String(result.limitations)]);
 for(const pair of rows){
  const tr=document.createElement("tr");
  const name=document.createElement("td");
  const value=document.createElement("td");
  name.textContent=pair[0];
  value.textContent=pair[1]==null?"":String(pair[1]);
  tr.append(name,value);
  table.append(tr);
 }
 const fields=Array.isArray(output.fields)?output.fields:(Array.isArray(result.fields)?result.fields:[]);
 for(const field of fields){
  const tr=document.createElement("tr");
  const name=document.createElement("td");
  const value=document.createElement("td");
  name.textContent=field&&field.name?String(field.name):"";
  value.textContent=field&&field.type?String(field.type):"";
  tr.append(name,value);
  table.append(tr);
 }
 parent.append(table);
}
const taskActive=t=>t.status==="queued"||t.status==="running";
const taskCancellable=t=>taskActive(t)&&t.cancellable!==false&&t.cancelState!=="requested";
function renderTasks(){
 const active=liveTasks.filter(taskActive).length;
 $("task-running").hidden=!active;
 $("task-running").textContent=active;
 $("task-summary").textContent=active?active+" 个进行中 · 共 "+tasks.length+" 个任务":"共 "+tasks.length+" 个任务";
 resultText.clear();
 if(!tasks.length){
  $("task-center-list").innerHTML='<div class="task-empty">没有运行中的任务。真实图层统计从左侧工具注册表提交。</div>';
  return;
 }
 const labels={queued:"排队中",running:"运行中",completed:"已完成",cancelled:"已取消",failed:"失败"};
 const cancelLabel={requested:"正在取消",cancelled:"已取消"};
 $("task-center-list").innerHTML=tasks.map(t=>{
  const isSelectTask=t.kind==="select_attribute"||t.kind==="select_location";
  if(t.result&&!isSelectTask)resultText.set(t.id,JSON.stringify(t.result,null,2));
  const summary=describeResult(t);
  const copyable=t.status==="completed"&&t.result&&(t.kind==="source_inspect"||t.kind==="vector_export"||t.kind==="raster_export"||t.kind==="vector_buffer"||t.kind==="vector_intersection"||t.kind==="vector_clip");
  return '<article class="task-item" data-task="'+safe(t.id)+'">'+
  '<div class="task-row"><strong>'+safe(t.name)+'</strong><span class="task-state '+safe(t.status)+'">'+safe(labels[t.status]||t.status)+'</span></div>'+
  '<div class="task-progress"><div style="width:'+Math.min(100,Math.max(0,Number(t.progress)||0))+'%"></div></div>'+
  '<div class="task-row task-desc"><span>'+safe(t.message||"")+'</span><span>'+safe(t.progress)+'%</span></div>'+
  (summary?'<div class="task-result">'+safe(summary)+'</div>':'')+
  (t.cancelState&&t.cancelState!=="none"?'<div class="task-result">'+safe(cancelLabel[t.cancelState]||t.cancelState)+'</div>':'')+
  (copyable||t.presentation?'<div class="task-detail"></div>':'')+
  (t.error?'<div class="task-error">'+safe(t.error)+'</div>':'')+
  '<div class="task-meta"><span>'+safe(t.created||"")+'</span><div>'+
   (taskCancellable(t)?'<button data-task-action="cancel">取消</button>':'')+
   (t.status==="completed"&&t.kind==="quality"?'<button data-task-action="quality">查看结果</button>':'')+
   (t.status==="completed"&&(t.kind==="select_attribute"||t.kind==="select_location")&&t.result?'<button type="button" data-task-action="apply-selection">应用到地图</button>':'')+
   (copyable?'<button type="button" data-task-action="copy">复制结果</button>':'')+
   (t.retryable!==false&&(t.status==="failed"||t.status==="cancelled")?'<button type="button" data-task-action="retry">重试</button>':'')+
   '<button type="button" data-task-action="logs">诊断日志</button>'+
   '</div></div></article>';
 }).join("");
 for(const node of $("task-center-list").querySelectorAll(".task-detail")){
  const id=node.closest("[data-task]")?.dataset.task;
  const task=tasks.find(item=>item.id===id);
  if(task&&task.kind==="vector_export"&&task.result)appendConversionTable(node,task.result);
  if(task&&task.presentation&&window.GWToolbox?.renderPresentation){
   const host=document.createElement("div");
   host.className="task-presentation";
   window.GWToolbox.renderPresentation(host,task.presentation);
   node.append(host);
  }
  if(resultText.has(id)){
   const pre=document.createElement("pre");
   pre.className="task-result-json";
   pre.textContent=resultText.get(id)||"";
   node.append(pre);
  }
 }
 for(const node of $("task-center-list").querySelectorAll(".task-item")){
  const id=node.dataset.task;
  if(!taskLogs.has(id))continue;
  const pre=document.createElement("pre");
  pre.className="task-log";
  pre.textContent=taskLogs.get(id);
  node.append(pre);
 }
}
async function showTaskLogs(task){
 try{
  const query=new URLSearchParams({component:"python.tasks",task:task.id,size:"50",page:"1"});
  const result=await call("/api/diagnostics/logs?"+query.toString());
  const lines=(result.items||[]).map(event=>{
   const progress=event.details&&event.details.progress?" "+event.details.progress+"%":"";
   const code=event.details&&event.details.code?" "+event.details.code:"";
   return (event.code||"")+progress+code+" "+(event.message||"");
  });
  taskLogs.set(task.id,lines.length?lines.join("\n"):"这条任务还没有可显示的诊断事件");
  renderTasks();
 }catch(err){G().toast(err.message,true);}
}
const MAP_TASK_KINDS=new Set(["select_attribute","select_location","table_select_attribute","table_select_location","layer_menu_data","gis_index","edit_open","edit_save","edit_close","edit_save_end"]);
const followingMapTasks=new Set();
let trackedMapTaskIds=new Set(),deferredMapSelectionTasks=[],localMapStages=new Map(),glassShield=null;
function ensureGlassShield(){
 if(glassShield?.isConnected)return glassShield;
 const stage=$("map-stage");if(!stage)return null;
 glassShield=document.createElement("div");
 glassShield.id="gw-map-glass-shield";
 glassShield.hidden=true;
 glassShield.setAttribute("role","region");
 glassShield.setAttribute("aria-label","地图后台工段进度");
 glassShield.innerHTML='<div class="gw-glass-card"><div class="gw-glass-head"><div class="gw-glass-head-title"><strong><span class="gw-glass-pulse"></span>地图后台任务执行中</strong><small>为防止与地图显示冲突，将在所有关联地图的任务完成后统一开放地图控件</small></div><span class="gw-glass-badge" id="gw-glass-badge">0 / 0</span></div><div class="gw-glass-list" id="gw-glass-list"></div><div class="gw-glass-foot"><span id="gw-glass-foot-text">正在同步后台工段进度...</span></div></div>';
 glassShield.addEventListener("click",async e=>{
  const btn=e.target.closest("button[data-glass-cancel]");
  if(!btn)return;
  const tid=btn.dataset.glassCancel;
  if(!tid)return;
  const local=localMapStages.get(tid);
  if(local){
   const cancel=local.cancel;local.cancel=null;renderGlassShield();
   try{await cancel?.();}catch(err){G()?.toast?.(err.message,true);}
   return;
  }
  try{await call("/api/tasks/"+encodeURIComponent(tid)+"/cancel","POST",{});await refreshTasks();}
  catch(err){G()?.toast?.(err.message,true);}
 });
 stage.append(glassShield);
 return glassShield;
}
function renderGlassShield(){
 const shield=ensureGlassShield();if(!shield)return;
 const activeDocument=window.GWDocuments?.activeId||"default";
 const mapTasks=liveTasks.filter(t=>!t.documentId||t.documentId===activeDocument);
 const backendTracked=mapTasks.filter(t=>trackedMapTaskIds.has(t.id));
 for(const t of mapTasks){
  if(MAP_TASK_KINDS.has(t.kind)&&taskActive(t)&&!trackedMapTaskIds.has(t.id)){
   trackedMapTaskIds.add(t.id);backendTracked.push(t);
  }
 }
 const syncing=t=>t.status==="completed"&&followingMapTasks.has(t.id);
 const activeBackend=backendTracked.filter(t=>taskActive(t)||syncing(t));
 const allLocal=[...localMapStages.values()].filter(s=>!s.documentId||s.documentId===activeDocument);
 const activeLocal=allLocal.filter(s=>s.status!=="completed"&&s.status!=="cancelled"&&s.status!=="failed");
 const totalActive=activeBackend.length+activeLocal.length;
 if(totalActive===0){
  shield.hidden=true;
  for(const t of backendTracked)trackedMapTaskIds.delete(t.id);
  for(const stage of allLocal)localMapStages.delete(stage.id);
  if(deferredMapSelectionTasks.length){
   const queue=deferredMapSelectionTasks.splice(0);
   void (async()=>{
    for(const item of queue){
     try{
      if(typeof item.fn==="function"){await item.fn();continue;}
      const full=await call("/api/tasks/"+encodeURIComponent(item.id));
      if(full?.task?.result)window.GWSystem?.applySelectionTaskResult?.(full.task.result,full.task);
     }catch(err){G()?.toast?.(err.message,true);}
    }
   })();
  }
  return;
 }
 shield.hidden=false;
 const allRows=[
  ...allLocal.map((s,idx)=>({id:s.id,title:s.title||"范围选择",status:s.status||"running",progress:s.progress??50,message:s.message||"正在查询空间图层...",cancellable:typeof s.cancel==="function",order:idx+1})),
  ...backendTracked.map((t,idx)=>({id:t.id,title:t.name||t.kind,status:syncing(t)?"running":t.status,progress:Number(t.progress)||0,message:syncing(t)?"正在同步编辑状态":t.message||"",cancellable:taskCancellable(t),order:allLocal.length+idx+1}))
 ];
 const doneCount=allRows.filter(r=>r.status==="completed").length;
 const badge=$("gw-glass-badge"),list=$("gw-glass-list"),foot=$("gw-glass-foot-text");
 if(badge)badge.textContent="工段 "+(doneCount)+" / "+allRows.length+" 完成";
 if(foot)foot.textContent="当前共 "+totalActive+" 个关联地图的后台工段正在运行，全部完成后自动应用并解封地图";
 const stateLabel={queued:"排队中",running:"执行中",completed:"已完成 ✓",cancelled:"已取消",failed:"失败"};
 if(list){
  list.innerHTML=allRows.map(r=>{
   const percent=Math.min(100,Math.max(0,r.progress));
   return '<div class="gw-glass-stage" data-stage-id="'+safe(r.id)+'">'+
   '<div class="gw-glass-stage-row"><strong>[工段 '+r.order+'] '+safe(r.title)+'</strong>'+
   '<span>'+safe(stateLabel[r.status]||r.status)+' '+(r.cancellable?'<button type="button" class="gw-glass-cancel" data-glass-cancel="'+safe(r.id)+'">取消</button>':'')+'</span></div>'+
   '<div class="gw-glass-stage-bar" role="progressbar" aria-label="'+safe(r.title)+'" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+percent+'"><div style="width:'+percent+'%"></div></div>'+
   '<div class="gw-glass-stage-meta"><span>'+safe(r.message)+'</span><span>'+Math.round(percent)+'%</span></div></div>';
  }).join("");
  window.GWUI?.bind?.(list);
 }
}
function addLocalMapStage(id,title,message="正在查询空间要素...",progress=35,documentId=null){
 localMapStages.set(id,{id,title,message,progress,status:"running",documentId});
 renderGlassShield();
}
function updateLocalMapStage(id,message,progress=65,status="running"){
 const item=localMapStages.get(id);
 if(item){if(message)item.message=message;if(progress!=null)item.progress=progress;if(status)item.status=status;renderGlassShield();}
}
function removeLocalMapStage(id,doneMessage="已完成空间范围查询，等待其余工段完成..."){
 const item=localMapStages.get(id);
 if(item){
  item.status="completed";
  item.progress=100;
  item.message=doneMessage;
 }
 renderGlassShield();
}
function setMapStageCancel(id,cancel){
 const item=localMapStages.get(id);
 if(item){item.cancel=cancel;renderGlassShield();}
}
function closeMapStage(id){
 localMapStages.delete(id);renderGlassShield();
}
function deferUntilMapReady(fn){
 if(typeof fn!=="function")return;
 if(glassShield&&!glassShield.hidden){
  deferredMapSelectionTasks.push({fn});
 }else{
  fn();
 }
}
async function refreshTasks(){
 if(!S()?.csrf||$("app-shell").hidden||busy)return;
 busy=true;
 try{
  let path="/api/tasks";
  if(historyMode){
   const params=new URLSearchParams();
   params.set("view","history");
   params.set("limit","20");
   if(historyCursor)params.set("cursor",historyCursor);
   const status=$("task-history-status")?.value||"";
   if(status)params.set("status",status);
   path="/api/tasks?"+params.toString();
  }
  const [r,live]=await Promise.all([call(path),path==="/api/tasks"?null:call("/api/tasks")]);
  liveTasks=(live||r).tasks||[];
  tasks=r.tasks||[];
  for(const t of liveTasks){
   if(t.status==="completed"&&t.kind==="quality"&&t.result&&!seen.has(t.id)){
    seen.add(t.id);G().applyQuality(t.result);
   }
   if(t.status==="completed"&&(t.kind==="select_attribute"||t.kind==="select_location")&&t.result&&!seen.has(t.id)){
    seen.add(t.id);deferredMapSelectionTasks.push({id:t.id,task:t});
   }
   if(t.status==="failed"&&!seen.has(t.id)){
    seen.add(t.id);
    if(!followingMapTasks.has(t.id))G().toast("任务失败："+t.name,true);
   }
  }
  const pager=$("task-history-pager");
  if(pager)pager.hidden=!historyMode;
  const page=$("task-history-page");
  if(page)page.textContent=historyMode?"共 "+(r.total??tasks.length)+" 条":"";
  const next=$("task-history-next");
  if(next){next.disabled=!r.nextCursor;next.dataset.cursor=r.nextCursor||"";}
  const prev=$("task-history-prev");
  if(prev)prev.disabled=!historyCursor;
  $("task-history")?.classList.toggle("active",historyMode);
  renderTasks();
  renderGlassShield();
 }catch(e){if(!panel.hidden)$("task-summary").textContent="任务中心连接异常："+e.message;}
 finally{busy=false;}
}
async function startTask(kind,params){
 if(!S()?.csrf){G()?.toast("请先登录",true);return;}
 try{
  const body={kind};
  if(params&&typeof params==="object")body.params=params;
  const r=await call("/api/tasks","POST",body);
  if(MAP_TASK_KINDS.has(kind)&&r.task?.id)trackedMapTaskIds.add(r.task.id);
  liveTasks=[r.task,...liveTasks.filter(t=>t.id!==r.task.id)];
  if(!historyMode)tasks=liveTasks;
  if(!MAP_TASK_KINDS.has(kind))openTaskPanel();
  else{renderTasks();renderGlassShield();setTimeout(()=>void refreshTasks(),160);}
  G().log("已提交后台任务："+r.task.name);
  return r.task;
 }catch(e){G().toast("启动任务失败："+e.message,true);return null;}
}
async function runMapTask(kind,params,apply,startedAt,signal){
 const now=()=>window.performance?.now?.()??Date.now();
 const started=startedAt??now();
 let task=await startTask(kind,params);
 if(!task?.id)return false;
 const id=task.id;
 const detailPath="/api/tasks/"+encodeURIComponent(id);
 const cancel=()=>{
  if(taskActive(task))void call(detailPath+"/cancel","POST",{}).catch(error=>{
   window.GWDiagnostics?.emit("web.ui","WARN","MAP_TASK_CANCEL_FAILED","地图任务取消请求失败",{taskId:id});
   G()?.toast?.(error.message,true);
  });
 };
 let receipt;
 let received,applied;
 followingMapTasks.add(id);trackedMapTaskIds.add(id);renderGlassShield();
 if(signal?.aborted)cancel();
 else signal?.addEventListener("abort",cancel,{once:true});
 try{
  // A fast edit task can settle before the next whole task-center refresh.
  if((kind==="edit_open"||kind==="edit_close")&&taskActive(task)){
   let delay=kind==="edit_close"?50:160;
   do{
    await new Promise(resolve=>setTimeout(resolve,delay));
    ({task}=await call(detailPath));
    delay=160;
   }while(taskActive(task)&&now()-started<1200);
   if(!taskActive(task)){
    receipt=task;
    const {status,progress,message,cancellable}=task;
    liveTasks=liveTasks.map(t=>t.id===id?{...t,status,progress,message,cancellable}:t);
    if(!historyMode){tasks=liveTasks;renderTasks();}
    renderGlassShield();
   }
  }
  while(taskActive(task)){
   await new Promise(resolve=>setTimeout(resolve,450));
   task=liveTasks.find(t=>t.id===id)||(await call(detailPath)).task;
  }
  if(task.status==="cancelled"||signal?.aborted)return false;
  if(task.status!=="completed")throw Error(task.error||task.message||"地图任务未完成");
  const completed=receipt||(await call(detailPath)).task;
  if(signal?.aborted)return false;
  received=now();
  await apply(completed.result);
  applied=now();
  return true;
 }finally{
  signal?.removeEventListener("abort",cancel);
  followingMapTasks.delete(id);renderGlassShield();
  if(applied!=null&&kind.startsWith("edit_")){
   window.GWDiagnostics?.emit("web.ui","INFO","EDIT_MAP_TIMING","编辑结果已同步 "+id,{
    taskId:id,receiptMs:Math.round(received-started),applyMs:Math.round(applied-received),
    unlockMs:glassShield&&!glassShield.hidden?null:Math.round(now()-started)
   });
  }
 }
}
$("task-center-trigger").onclick=()=>panel.hidden?openTaskPanel():closeTaskPanel();
$("task-center-close").onclick=closeTaskPanel;
$("task-start-inventory").onclick=()=>startTask("inventory");
$("task-clear").onclick=async()=>{
 try{await call("/api/tasks/clear","POST",{});await refreshTasks();}
 catch(e){G()?.toast(e.message,true);}
};
$("task-history").onclick=()=>{
 historyMode=!historyMode;
 historyCursor="";
 historyStack=[];
 void refreshTasks();
};
$("task-history-status").onchange=()=>{
 historyCursor="";
 historyStack=[];
 if(historyMode)void refreshTasks();
};
$("task-history-next").onclick=()=>{
 const next=$("task-history-next").dataset.cursor||"";
 if(!next)return;
 historyStack.push(historyCursor);
 historyCursor=next;
 void refreshTasks();
};
$("task-history-prev").onclick=()=>{
 historyCursor=historyStack.pop()||"";
 void refreshTasks();
};
$("task-center-list").addEventListener("click",async e=>{
 const b=e.target.closest("button[data-task-action]"),item=b?.closest("[data-task]");
 if(!b||!item)return;
 const t=tasks.find(t=>t.id===item.dataset.task);if(!t)return;
 if(b.dataset.taskAction==="cancel"){
  try{await call("/api/tasks/"+encodeURIComponent(t.id)+"/cancel","POST",{});await refreshTasks();}
  catch(err){G().toast(err.message,true);}
 }
 if(b.dataset.taskAction==="quality"&&t.result){
   G().applyQuality(t.result);G().togglePanel("right",false);G().rightTab("quality");
   G().bottomTab("quality");
 }
 if(b.dataset.taskAction==="retry"){
  try{
   await call("/api/tasks/"+encodeURIComponent(t.id)+"/retry","POST",{});
   historyMode=false;historyCursor="";historyStack=[];
   await refreshTasks();
  }catch(err){G().toast(err.message,true);}
 }
 if(b.dataset.taskAction==="logs"){
  await showTaskLogs(t);
 }
 if(b.dataset.taskAction==="apply-selection"&&t.result){
  try{
   const full=await call("/api/tasks/"+encodeURIComponent(t.id));
   if(full?.task?.result)window.GWSystem?.applySelectionTaskResult?.(full.task.result,full.task,{manual:true});
  }catch(err){G().toast(err.message,true);}
 }
 if(b.dataset.taskAction==="copy"){
  const text=resultText.get(t.id)||"";
  try{
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);
   else G().toast("当前环境不能写入剪贴板",true);
   if(navigator.clipboard?.writeText)G().toast("已复制任务结果");
  }catch(err){G().toast("复制失败："+err.message,true);}
 }
});
window.GeoWorkspaceTasks={open:openTaskPanel,close:closeTaskPanel,start:startTask,runMapTask,refresh:refreshTasks,addMapStage:addLocalMapStage,updateMapStage:updateLocalMapStage,removeMapStage:removeLocalMapStage,setMapStageCancel,closeMapStage,onDocumentChanged:renderGlassShield,deferUntilMapReady,get mapBusy(){return Boolean(glassShield&&!glassShield.hidden);},hasActiveTasks(){return liveTasks.some(taskActive)||Boolean(glassShield&&!glassShield.hidden);},async cancelAllActive(){const running=liveTasks.filter(taskActive);await Promise.allSettled(running.map(t=>call("/api/tasks/"+encodeURIComponent(t.id)+"/cancel","POST",{})));},reset(){closeTaskPanel();tasks=[];liveTasks=[];seen.clear();trackedMapTaskIds.clear();followingMapTasks.clear();deferredMapSelectionTasks=[];localMapStages.clear();renderTasks();renderGlassShield();},get tasks(){return tasks;}};
let lastIdlePoll=0;
 setInterval(()=>{
  if(!S()?.csrf||$("app-shell").hidden)return;
  const now=Date.now();
  const active=liveTasks.some(taskActive)||Boolean(glassShield&&!glassShield.hidden);
  if(!panel.hidden||active||now-lastIdlePoll>=10000){
   lastIdlePoll=now;void refreshTasks();
  }
 },450);
})();
