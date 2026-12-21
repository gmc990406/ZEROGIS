/* Map ribbon: measure, marker, swipe and compare.
   Interaction follows the read-only reference. Visuals stay on ZEROGIS tokens.
   Distance, area and marker results stay in the right inspector so they can be managed. */
(()=>{
"use strict";
if(window.GWMapTools)return;
const STYLES=[
 ["pin","green","#2f9e44"],["pin","blue","#1c7ed6"],["pin","red","#e03131"],
 ["pin","orange","#f08c00"],["pin","purple","#7048e8"],["pin","pink","#d6336c"],
 ["drop","green","#2f9e44"],["drop","blue","#1c7ed6"],["drop","red","#e03131"],
 ["drop","orange","#f08c00"],["drop","purple","#7048e8"],["drop","pink","#d6336c"]
];
const STYLE_IDS=new Set(STYLES.map(([shape,color])=>shape+"-"+color));
const COLOR_OF=Object.fromEntries(STYLES.map(([shape,color,hex])=>[shape+"-"+color,hex]));
const LAYOUTS=[["h2","左右",2],["v2","上下",2],["g4","四屏",4],["g8","八屏",8],["g16","十六屏",16]];
const LIVE_LIMIT=4;
let section="distance",sketch=[],hover=null,snap=null,featureReading=null,featureLayerIds=[],featureTrackCleanup=null;
let htmlMarkers=[],swipe=null,compare=null,compareMaps=new Map(),treeFrozen=false,selectedSwipe="",compareMenu=null;
const g=()=>window.GeoWorkspace,st=()=>g()?.state,map=()=>st()?.map;
const hasV5=()=>Boolean(window.GWMapAnnotations&&window.GWMapV5);
const esc=value=>String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
function formatDistance(meters){
 const value=Number(meters);
 if(!Number.isFinite(value)||value<0)return "无法计算";
 if(value>=1000)return (value/1000).toFixed(3)+" 千米";
 return value.toFixed(3)+" 米";
}
function formatArea(squareMeters){
 const value=Number(squareMeters);
 if(!Number.isFinite(value)||value<0)return "无法计算";
 if(value>=1000000)return (value/1000000).toFixed(3)+" 平方千米";
 return value.toFixed(3)+" 平方米";
}
function nearestSnap(origin,points,segments,tolerance=12){
 let best=null,bestD=tolerance;
 for(const point of points||[]){
  const d=Math.hypot(point.x-origin.x,point.y-origin.y);
  if(d<=bestD){bestD=d;best={lng:point.lng,lat:point.lat,snapped:true};}
 }
 for(const segment of segments||[]){
  const abx=segment.bx-segment.ax,aby=segment.by-segment.ay,len=abx*abx+aby*aby;
  if(len<=0)continue;
  const t=Math.max(0,Math.min(1,((origin.x-segment.ax)*abx+(origin.y-segment.ay)*aby)/len));
  const x=segment.ax+abx*t,y=segment.ay+aby*t,d=Math.hypot(x-origin.x,y-origin.y);
  if(d<=bestD){bestD=d;best={lng:segment.lng0+(segment.lng1-segment.lng0)*t,lat:segment.lat0+(segment.lat1-segment.lat0)*t,snapped:true};}
 }
 return best;
}
function doc(){return window.GWDocuments?.mutateActive?.(item=>item)||null;}
function records(){const item=doc();if(!item)return [];if(!Array.isArray(item.measureRecords))item.measureRecords=[];return item.measureRecords;}
function groupsOf(item=doc()){if(!item)return [];if(!Array.isArray(item.markerGroups))item.markerGroups=[];return item.markerGroups;}
function markerShown(item,marker){
 if(!marker?.visible)return false;
 if(item?.markerRootVisible===false)return false;
 let groupId=marker.groupId||"",guard=0;
 while(groupId&&guard++<32){
  const group=groupsOf(item).find(entry=>entry.id===groupId);
  if(!group)return true;
  if(group.visible===false)return false;
  groupId=group.parentId||"";
 }
 return true;
}
function takeMarkerName(item){
 const used=new Set((item.markers||[]).map(marker=>marker.name));
 let highest=Number(item.markerSerial)||0;
 for(const name of used){const match=/^标记 (\d+)$/.exec(name);if(match)highest=Math.max(highest,Number(match[1]));}
 let next=highest+1;
 while(used.has("标记 "+next))next++;
 item.markerSerial=next;
 return "标记 "+next;
}
function svgMarkup(styleId,active){
 const [shape,color]=String(styleId||"pin-red").split("-");
 const fill=COLOR_OF[styleId]||"#e03131";
 const body=shape==="drop"
  ? '<path d="M9 1.5c3.6 0 6.5 2.8 6.5 6.4 0 4.8-6.5 12.6-6.5 12.6S2.5 12.7 2.5 7.9C2.5 4.3 5.4 1.5 9 1.5z"/>'
  : '<path d="M9 1.2c3.2 0 5.8 2.5 5.8 5.7 0 4.2-5.8 11.4-5.8 11.4S3.2 11.1 3.2 6.9C3.2 3.7 5.8 1.2 9 1.2z"/>';
 return '<svg viewBox="0 0 18 22" aria-hidden="true"><g fill="'+(active?fill:"none")+'" stroke="'+fill+'" stroke-width="1.4">'+body+'<circle cx="9" cy="7" r="1.7" fill="'+(active?"#ffffff":fill)+'" stroke="none"/></g></svg>';
}
function ensureManageTab(){
 if(typeof document.querySelector!=="function")return;
 const tabs=document.querySelector("#right-dock .dock-tabs");
 if(!tabs||tabs.querySelector('[data-righttab="manage"]'))return;
 const btn=document.createElement("button");
 btn.type="button";
 btn.className="dock-tab";
 btn.dataset.righttab="manage";
 btn.textContent="对比";
 btn.onclick=()=>g()?.rightTab?.("manage");
 tabs.append(btn);
}
function openPanel(next){
 if(hasV5()&&next&&next!=="swipe"&&next!=="compare")return;
 section=next||(hasV5()?(compare?"compare":"swipe"):section);
 if(window.GWRightDock?.openPanel){
  window.GWRightDock.openPanel("manage");
  renderPanel();
  return;
 }
 ensureManageTab();
 const dock=document.getElementById("right-dock");
 if(dock?.hidden)g()?.togglePanel?.("right",false);
 g()?.rightTab?.("manage");
 renderPanel();
}
function renderPanel(){
 const host=document.getElementById("inspector-body");
 if(!host||st()?.rightTab!=="manage")return;
 if(hasV5()&&section!=="swipe"&&section!=="compare")section=compare?"compare":"swipe";
 const item=hasV5()?null:doc();
 host.innerHTML=panelMarkup(item);
 host.querySelectorAll("[data-act]").forEach(node=>node.addEventListener("click",event=>{event.preventDefault();runAction(node.dataset);}));
 host.querySelectorAll("[data-draft]").forEach(node=>node.addEventListener("input",()=>draftField(node)));
 host.querySelectorAll("[data-drag]").forEach(node=>{
  node.addEventListener("dragstart",event=>event.dataTransfer?.setData("text/plain",node.dataset.drag));
  node.addEventListener("dragover",event=>event.preventDefault());
  node.addEventListener("drop",event=>{event.preventDefault();dropSwipe(event.dataTransfer?.getData("text/plain")||"",node.dataset.drop||"");});
 });
 window.GWUI?.bind?.(host);
}
function panelMarkup(item){
 const hint=section==="distance"?"左键逐点采集，右键结束。不足 2 点只取消本次。Esc 取消采集，工具保持打开。捕捉只针对当前已加载矢量，容差 12 像素。"
  :section==="area"?"左键逐点采集，右键在不少于 3 点时计算面积和周长。Esc 取消采集。捕捉只针对当前已加载矢量，容差 12 像素。"
  :section==="marker"?"单击地图放置草稿，在这里保存后才写入地图。Esc 退出标记。"
  :section==="swipe"?"左右是分界线两侧。勾选、排序和互移只影响这一次卷帘，不改来源地图的勾选。"
  :section==="compare"?"各格默认不显示图层。实况同时最多 4 幅；八屏和十六屏保留分格状态。"
  :"选择一项进行管理。";
 const reading=(!hasV5()&&featureReading)?'<section class="gw-mgmt-card"><b>'+esc(featureReading.title)+'</b><p class="gw-mgmt-meta">'+esc(featureReading.text)+'</p><div class="gw-mgmt-actions"><button type="button" data-act="clear-feature">清除要素读数</button></div></section>':"";
 const tabList=hasV5()?[["swipe","卷帘"],["compare","对比"]]:[["distance","距离"],["area","面积"],["marker","标记"],["swipe","卷帘"],["compare","对比"]];
 return '<div class="gw-mgmt"><p class="gw-mgmt-hint">'+hint+'</p>'+reading+
  '<div class="gw-mgmt-switch" role="tablist">'+
  tabList.map(([id,label])=>
   '<button type="button" data-act="section" data-section="'+id+'" aria-pressed="'+(section===id)+'">'+label+'</button>').join("")+
  '</div>'+bodyMarkup(item)+'</div>';
}
function bodyMarkup(item){
 if(section==="swipe")return swipeMarkup();
 if(section==="compare")return compareMarkup();
 if(section==="marker")return markerMarkup(item);
 const kind=section==="area"?"area":"distance";
 const list=records().filter(record=>record.kind===kind);
 const drawing=sketch.length?'<p class="gw-mgmt-meta">正在采集 '+sketch.length+' 个点'+(snap?.snapped?"，已捕捉":"")+'。</p>':"";
 const rows=list.map(record=>'<div class="gw-mgmt-row"><i class="gw-mgmt-swatch" style="--swatch:'+(kind==="area"?"#ff8800":"#ffc440")+'"></i><div class="gw-mgmt-copy"><b>'+esc(record.name)+'</b><small>'+esc(record.text)+'</small></div><div class="gw-mgmt-row-actions"><button type="button" data-act="locate-measure" data-id="'+esc(record.id)+'">定位</button><button type="button" data-act="hide-measure" data-id="'+esc(record.id)+'">'+(record.visible?"隐藏":"显示")+'</button><button type="button" data-act="delete-measure" data-id="'+esc(record.id)+'">删除</button></div></div>').join("");
 return drawing+'<div class="gw-mgmt-actions"><button type="button" data-act="clear-measures" data-kind="'+kind+'">清除本类结果</button></div><div class="gw-mgmt-list">'+(rows||'<p class="gw-mgmt-empty">还没有'+ (kind==="area"?"面积":"距离") +'结果。</p>')+'</div>';
}
function markerMarkup(item){
 const draft=item?.markerDraft;
 if(draft){
  return '<section class="gw-mgmt-card"><b>'+(draft.savedId?"编辑标记":"添加标记")+'</b>'+
   '<label class="gw-mgmt-field">名称<input data-draft="name" maxlength="65" value="'+esc(draft.name)+'"></label>'+
   '<label class="gw-mgmt-field">备注<textarea data-draft="note" maxlength="500" rows="3">'+esc(draft.note||"")+'</textarea></label>'+
   '<div class="gw-mgmt-style">'+STYLES.map(([shape,color])=>{const id=shape+"-"+color;return '<button type="button" data-act="style" data-style="'+id+'" aria-label="'+esc(color+" "+(shape==="pin"?"图钉":"水滴"))+'" aria-pressed="'+(draft.styleId===id)+'">'+svgMarkup(id,true)+'</button>';}).join("")+'</div>'+
   '<div class="gw-mgmt-actions"><button type="button" data-act="save-marker">保存</button><button type="button" data-act="discard-marker">放弃</button>'+(draft.savedId?'<button type="button" data-act="delete-saved" data-id="'+esc(draft.savedId)+'">删除</button>':"")+'</div></section>';
 }
 const tree=markerTree(item,"",0);
 return '<div class="gw-mgmt-actions"><button type="button" data-act="new-marker">新建标记</button><button type="button" data-act="new-group">新建分组</button><button type="button" data-act="show-all">全部显示</button><button type="button" data-act="hide-all">全部隐藏</button><button type="button" data-act="clear-markers">清空标记</button></div><div class="gw-mgmt-tree">'+(tree||'<p class="gw-mgmt-empty">当前地图没有标记。单击「标记」后在地图上落点。</p>')+'</div>';
}
function markerTree(item,parentId,depth){
 if(!item)return "";
 const pad=' style="padding-left:'+(depth*12)+'px"';
 const groups=groupsOf(item).filter(group=>(group.parentId||"")===parentId);
 const markers=(item.markers||[]).filter(marker=>(marker.groupId||"")===parentId);
 return groups.map(group=>'<div class="gw-mgmt-row"'+pad+'><i class="gw-mgmt-swatch"></i><button type="button" class="gw-mgmt-label" data-act="rename-group" data-id="'+esc(group.id)+'">'+esc(group.name)+'</button><div class="gw-mgmt-row-actions"><button type="button" data-act="new-marker" data-group="'+esc(group.id)+'">新建</button><button type="button" data-act="group-vis" data-id="'+esc(group.id)+'">'+(group.visible===false?"显示":"隐藏")+'</button><button type="button" data-act="delete-group" data-id="'+esc(group.id)+'">解散</button></div></div>'+markerTree(item,group.id,depth+1)).join("")+
  markers.map(marker=>'<div class="gw-mgmt-row"'+pad+'><i class="gw-mgmt-swatch" style="--swatch:'+esc(marker.color)+'"></i><div class="gw-mgmt-copy"><b>'+esc(marker.name)+'</b><small>'+Number(marker.coordinates[0]).toFixed(5)+", "+Number(marker.coordinates[1]).toFixed(5)+'</small></div><div class="gw-mgmt-row-actions"><button type="button" data-act="locate-marker" data-id="'+esc(marker.id)+'">定位</button><button type="button" data-act="marker-vis" data-id="'+esc(marker.id)+'">'+(marker.visible?"隐藏":"显示")+'</button><button type="button" data-act="edit-marker" data-id="'+esc(marker.id)+'">编辑</button><button type="button" data-act="delete-saved" data-id="'+esc(marker.id)+'">删除</button></div></div>').join("");
}
function swipeMarkup(){
 if(!swipe)return '<p class="gw-mgmt-empty">从地图「工具 / 卷帘」打开。需要当前地图至少有一个空间图层。</p><div class="gw-mgmt-actions"><button type="button" data-act="start-swipe">打开卷帘</button></div>';
 const side=name=>'<section class="gw-mgmt-card" data-drop="'+name+'"><b>'+(name==="left"?"左侧数据":"右侧数据")+'</b><div class="gw-mgmt-actions"><button type="button" data-act="add-swipe" data-side="'+name+'">添加数据</button></div>'+
  (swipe[name].map((entry,index)=>'<div class="gw-mgmt-row" draggable="true" data-drag="'+esc(entry.id)+"|"+name+"|"+index+'" data-drop="'+name+"|"+index+'"><i class="gw-mgmt-swatch"></i><div class="gw-mgmt-copy"><b>'+esc(layerName(entry.id))+'</b></div><div class="gw-mgmt-row-actions"><button type="button" data-act="swipe-check" data-side="'+name+'" data-id="'+esc(entry.id)+'">'+(entry.visible?"隐藏":"显示")+'</button><button type="button" data-act="swipe-move" data-side="'+name+'" data-id="'+esc(entry.id)+'">移到另一侧</button></div></div>').join("")||'<p class="gw-mgmt-empty">这一侧没有图层。</p>')+'</section>';
 return '<p class="gw-mgmt-meta">分界 '+(Math.round(swipe.position*100))+'%。拖动地图上的竖线只改变裁剪，不重新读数据。</p>'+side("left")+side("right")+'<div class="gw-mgmt-actions"><button type="button" data-act="stop-swipe">关闭卷帘</button></div>';
}
function compareMarkup(){
 if(!compare)return '<p class="gw-mgmt-empty">从地图「工具 / 文档对比」打开。各格单独勾选要看的图层。</p><div class="gw-mgmt-actions"><button type="button" data-act="start-compare">打开文档对比</button></div>';
 const layout=LAYOUTS.map(([id,label])=>'<option value="'+id+'"'+(compare.layout===id?" selected":"")+'>'+label+'</option>').join("");
 const pane=compare.panes[compare.active-1];
 const layers=spatialLayers();
 const checks=layers.map(layer=>'<label class="gw-mgmt-row"><input type="checkbox" data-act="compare-check" data-id="'+esc(layer.id)+'" '+(pane.visibleIds.includes(layer.id)?"checked":"")+'><span class="gw-mgmt-copy"><b>'+esc(layer.name)+'</b></span></label>').join("");
 return '<label class="gw-mgmt-field">地图布局<select data-draft="layout">'+layout+'</select></label>'+
  '<label class="gw-mgmt-field">视角联动<select data-draft="link"><option value="center-scale"'+(compare.link==="center-scale"?" selected":"")+'>中心和比例尺</option><option value="center"'+(compare.link==="center"?" selected":"")+'>仅中心</option><option value="off"'+(compare.link==="off"?" selected":"")+'>关闭</option></select></label>'+
  '<label class="gw-mgmt-row"><input type="checkbox" data-draft="cursor" '+(compare.cursor?"checked":"")+'><span>同位置光标</span></label>'+
  '<div class="gw-mgmt-style">'+compare.panes.slice(0,layoutCount(compare.layout)).map(entry=>'<button type="button" data-act="compare-pane" data-pane="'+entry.id+'" aria-pressed="'+(compare.active===entry.id)+'">'+entry.id+'</button>').join("")+'</div>'+
  '<p class="gw-mgmt-meta">当前格 '+compare.active+(compare.maximized?"，已单独放大":"")+'。'+(layoutCount(compare.layout)>LIVE_LIMIT?"超过 4 格的画面不会同时实况绘制。":"")+'</p>'+
  '<div class="gw-mgmt-actions"><button type="button" data-act="compare-add">添加本地数据</button><button type="button" data-act="compare-rename">重命名</button><button type="button" data-act="compare-link">'+((pane.linked===false)?"参与联动":"退出联动")+'</button><button type="button" data-act="compare-max">'+(compare.maximized?"恢复分屏":"单独放大")+'</button><button type="button" data-act="compare-clear">清空本格</button><button type="button" data-act="stop-compare">关闭对比</button></div>'+
  '<div class="gw-mgmt-list">'+(checks||'<p class="gw-mgmt-empty">没有可对比的空间图层。</p>')+'</div>';
}
function draftField(node){
 if(node.dataset.draft==="layout"||node.dataset.draft==="link"||node.dataset.draft==="cursor"){
  if(!compare)return;
  if(node.dataset.draft==="layout")compare.layout=node.value;
  if(node.dataset.draft==="link")compare.link=node.value;
  if(node.dataset.draft==="cursor")compare.cursor=node.checked;
  rebuildCompare();renderPanel();return;
 }
 const item=doc();if(!item||!item.markerDraft)return;
 item.markerDraft[node.dataset.draft]=node.value;
}
function runAction(data){
 if(data.act==="section"){section=data.section;renderPanel();return;}
 if(data.act==="clear-feature"){clearFeature();renderPanel();return;}
 if(data.act==="locate-measure")return locateMeasure(data.id);
 if(data.act==="hide-measure")return toggleMeasure(data.id);
 if(data.act==="delete-measure")return deleteMeasure(data.id);
 if(data.act==="clear-measures")return clearMeasures(data.kind);
 if(data.act==="style")return setDraftStyle(data.style);
 if(data.act==="save-marker")return saveDraft();
 if(data.act==="discard-marker")return discardDraft(false);
 if(data.act==="new-marker")return beginMarker(data.group||"");
 if(data.act==="edit-marker")return editMarker(data.id);
 if(data.act==="delete-saved")return removeMarker(data.id);
 if(data.act==="locate-marker"){window.GWDocuments?.goMarker?.(data.id);return;}
 if(data.act==="marker-vis")return toggleMarker(data.id);
 if(data.act==="new-group")return createGroup();
 if(data.act==="rename-group")return renameGroup(data.id);
 if(data.act==="group-vis")return toggleGroup(data.id);
 if(data.act==="delete-group")return dissolveGroup(data.id);
 if(data.act==="show-all"||data.act==="hide-all")return setAllVisible(data.act==="show-all");
 if(data.act==="clear-markers")return clearMarkers();
 if(data.act==="start-swipe")return startSwipe();
 if(data.act==="stop-swipe")return stopSwipe();
 if(data.act==="add-swipe")return addSwipeData(data.side);
 if(data.act==="swipe-check")return toggleSwipe(data.side,data.id);
 if(data.act==="swipe-move")return moveSwipe([data.id],data.side,data.side==="left"?"right":"left");
 if(data.act==="start-compare")return startCompare();
 if(data.act==="stop-compare")return stopCompare();
 if(data.act==="compare-pane"){if(compare){compare.active=Number(data.pane);rebuildCompare();renderPanel();}return;}
 if(data.act==="compare-check")return toggleCompareLayer(data.id);
 if(data.act==="compare-add")return addCompareData();
 if(data.act==="compare-rename")return renamePane();
 if(data.act==="compare-link")return togglePaneLink();
 if(data.act==="compare-max")return toggleMaximize();
 if(data.act==="compare-clear")return clearPane();
}
function onMode(next){
 if(hasV5())return false;
 const item=doc();
 if(next!=="measure"&&next!=="area"){sketch=[];hover=null;snap=null;window.GWLivePreview?.clear();if(st()?.rightTab==="manage")renderPanel();}
 if(next!=="measurefeature"){/* keep the reading until the user clears it */}
 if(next!=="marker"&&item?.markerDraft&&!item.markerDraft.savedId)discardDraft(true);
 if(next==="measure"||next==="area"||next==="marker"||next==="measurefeature"){
  openPanel(next==="area"?"area":next==="marker"?"marker":next==="measurefeature"?section:"distance");
  if(next==="marker")g()?.toast?.("请在地图上单击放置标记，按 Esc 退出。");
  else if(next==="measure")g()?.toast?.("左键加点，右键结束距离量测。");
  else if(next==="area")g()?.toast?.("左键加点，右键结束面积量测。");
  else g()?.toast?.("单击要素读取长度或面积。");
  const raw=map()?.raw;
  if(raw?.doubleClickZoom){if(next==="measure"||next==="area")raw.doubleClickZoom.disable();else raw.doubleClickZoom.enable();}
  return true;
 }
 map()?.raw?.doubleClickZoom?.enable?.();
 return false;
}
function handleClick(event,mode){
 if(hasV5())return false;
 if(event.originalEvent?.target?.closest?.(".gw-marker-pin"))return true;
 const latlng=event.latlng;if(!latlng)return false;
 if(mode==="marker"){placeDraft(latlng);return true;}
 if(mode!=="measure"&&mode!=="area")return false;
 const point=snapped(latlng);
 const last=sketch.at(-1);
 const here=map();
 if(last&&here&&here.latLngToContainerPoint(last).distanceTo(here.latLngToContainerPoint(point))<=3)return true;
 sketch.push(point);hover=point;preview();
 if(st()?.rightTab==="manage")renderPanel();
 return true;
}
function previewMove(event,mode){
 if(hasV5())return false;
 if(mode!=="measure"&&mode!=="area"&&mode!=="marker")return false;
 if(!event.latlng)return false;
 if(mode==="marker"){window.GWLivePreview?.showPath("point",[],event.latlng);return true;}
 if(!sketch.length)return true;
 hover=snapped(event.latlng);preview();
 return true;
}
function preview(){
 const kind=window.GWSystem?.mode==="area"?"area":"distance";
 window.GWLivePreview?.showPath(kind,sketch,hover);
}
function snapped(latlng){
 const here=map();if(!here)return {lat:latlng.lat,lng:latlng.lng};
 const origin=here.latLngToContainerPoint(latlng);
 const points=[],segments=[];let seen=0;
 for(const layer of st()?.layers||[]){
  if(!layer.visible||layer.kind==="raster"||layer.kind==="table"||layer.nativeMvt)continue;
  for(const feature of layer.features||[]){
   walk(feature.geometry,null);
   if(seen>2500)break;
  }
 }
 function coord(pair){return {lng:Number(pair[0]),lat:Number(pair[1])};}
 function walk(geometry,previous){
  if(!geometry||seen>2500)return previous;
  const type=geometry.type,coordinates=geometry.coordinates;
  if(type==="GeometryCollection"){for(const child of geometry.geometries||[])walk(child,null);return null;}
  if(type==="Point"){push(coord(coordinates));return null;}
  if(type==="MultiPoint"){coordinates.forEach(pair=>push(coord(pair)));return null;}
  const lines=type==="LineString"?[coordinates]:type==="MultiLineString"?coordinates:type==="Polygon"?coordinates:type==="MultiPolygon"?coordinates.flat():[];
  for(const line of lines){let prev=null;for(const pair of line||[]){const point=coord(pair);push(point);if(prev)segment(prev,point);prev=point;}}
  return null;
 }
 function push(point){
  if(seen++>2500||!Number.isFinite(point.lng)||!Number.isFinite(point.lat))return;
  const pixel=here.latLngToContainerPoint(point);
  points.push({x:pixel.x,y:pixel.y,lng:point.lng,lat:point.lat});
 }
 function segment(a,b){
  const pa=here.latLngToContainerPoint(a),pb=here.latLngToContainerPoint(b);
  segments.push({ax:pa.x,ay:pa.y,bx:pb.x,by:pb.y,lng0:a.lng,lat0:a.lat,lng1:b.lng,lat1:b.lat});
 }
 const found=nearestSnap(origin,points,segments,12);
 snap=found;
 return found||{lat:latlng.lat,lng:latlng.lng};
}
async function finishSketch(){
 if(hasV5())return;
 const mode=window.GWSystem?.mode;
 const points=sketch.slice();
 sketch=[];hover=null;snap=null;window.GWLivePreview?.clear();
 renderPanel();
 if(mode==="measure"&&points.length<2)return;
 if(mode==="area"&&points.length<3)return;
 if(mode!=="measure"&&mode!=="area")return;
 const owner=window.GWDocuments?.activeId,tool=mode==="area"?"measurearea":"measure";
 const geometry=mode==="area"
  ?{type:"Polygon",coordinates:[points.map(point=>[point.lng,point.lat]).concat([[points[0].lng,points[0].lat]])]}
  :{type:"LineString",coordinates:points.map(point=>[point.lng,point.lat])};
 const result=await window.GWSystem?.runMeasurement?.({inputSchema:"geojson.geometry/2d",crs:"EPSG:4326",geometry},{ownerDocument:owner,tool,epoch:window.GWSystem.measurementEpoch});
 if(!result||window.GWDocuments?.activeId!==owner)return;
 const item=doc();if(!item)return;
 const serial=++item.measureSerial||1;item.measureSerial=serial;
 const record=mode==="area"
  ?{id:"area-"+serial,kind:"area",name:"面积 "+serial,visible:true,geometry,text:"面积 "+formatArea(result.areaSquareMeters)+"；周长 "+formatDistance(result.perimeterMeters),areaSquareMeters:result.areaSquareMeters,perimeterMeters:result.perimeterMeters}
  :{id:"distance-"+serial,kind:"distance",name:"距离 "+serial,visible:true,geometry,text:"总长度 "+formatDistance(result.lengthMeters),lengthMeters:result.lengthMeters};
 records().push(record);
 paintMeasures();
 g()?.toast?.(record.text);
 g()?.log?.(mode==="area"?"WGS84 椭球面积量测完成":"WGS84 椭球距离量测完成");
 openPanel(mode==="area"?"area":"distance");
}
function paintMeasures(){
 if(hasV5())return;
 const raw=map()?.raw;if(!raw?.getStyle)return;
 const keep=new Set(records().filter(record=>record.visible).map(record=>record.id));
 for(const layer of raw.getStyle().layers||[])if(String(layer.id).startsWith("gw-meas-")&&!keep.has(layer.id.slice(8).replace(/-(line|fill)$/,"")))try{raw.removeLayer(layer.id);}catch(_){}
 for(const source of Object.keys(raw.getStyle().sources||{}))if(source.startsWith("gw-meas-")&&!keep.has(source.slice(8)))try{raw.removeSource(source);}catch(_){}
 const draw=()=>{
  for(const record of records()){
   if(!record.visible)continue;
   const id="gw-meas-"+record.id;
   if(!raw.getSource(id))raw.addSource(id,{type:"geojson",data:{type:"Feature",properties:{},geometry:record.geometry}});
   else raw.getSource(id).setData({type:"Feature",properties:{},geometry:record.geometry});
   if(record.kind==="area"&&!raw.getLayer(id+"-fill"))raw.addLayer({id:id+"-fill",type:"fill",source:id,paint:{"fill-color":"#ff8800","fill-opacity":.28}});
   if(!raw.getLayer(id+"-line"))raw.addLayer({id:id+"-line",type:"line",source:id,paint:{"line-color":record.kind==="area"?"#ff8800":"#ffc440","line-width":record.kind==="area"?2:3}});
  }
 };
 if(raw.isStyleLoaded?.())draw();else raw.once?.("load",draw);
}
function locateMeasure(id){
 const record=records().find(item=>item.id===id);if(!record)return;
 const bounds=window.L.geoJSON(record.geometry).getBounds();
 if(bounds?.isValid?.())map()?.fitBounds(bounds.pad(.2),{maxZoom:17});
}
function toggleMeasure(id){const record=records().find(item=>item.id===id);if(!record)return;record.visible=!record.visible;paintMeasures();renderPanel();}
function deleteMeasure(id){const item=doc();if(!item)return;item.measureRecords=records().filter(record=>record.id!==id);paintMeasures();renderPanel();}
function clearMeasures(kind){const item=doc();if(!item)return;item.measureRecords=records().filter(record=>record.kind!==kind);paintMeasures();renderPanel();}
function collectFeaturePoints(geom,out=[]){
 if(!geom)return out;
 if(geom.type==="GeometryCollection"){(geom.geometries||[]).forEach(item=>collectFeaturePoints(item,out));return out;}
 const walk=coords=>{
  if(!Array.isArray(coords))return;
  if(coords.length>=2&&typeof coords[0]==="number"&&typeof coords[1]==="number"){
   const lng=Number(coords[0]),lat=Number(coords[1]);
   if(Number.isFinite(lng)&&Number.isFinite(lat)&&Math.abs(lng)<=180&&Math.abs(lat)<=90)out.push([lng,lat]);
   return;
  }
  coords.forEach(walk);
 };
 walk(geom.coordinates);
 return out;
}
function positionFeatureCard(card,reading){
 if(!card||!reading||!card.style)return;
 const m=map(),stage=document.getElementById("map-stage")||document.body;
 const stageRect=stage?.getBoundingClientRect?.();
 if(!stageRect||!stageRect.width||!stageRect.height||typeof m?.latLngToContainerPoint!=="function")return;
 const mapEl=m.getContainer?.(),mapRect=mapEl?.getBoundingClientRect?.();
 const offX=mapRect?(mapRect.left-stageRect.left):0,offY=mapRect?(mapRect.top-stageRect.top):0;
 const toStagePt=pair=>{
  const pt=m.latLngToContainerPoint([pair[1],pair[0]]);
  return pt&&Number.isFinite(pt.x)&&Number.isFinite(pt.y)?{x:pt.x+offX,y:pt.y+offY}:null;
 };
 const anchorPair=Array.isArray(reading.anchorLngLat)&&reading.anchorLngLat.length>=2?reading.anchorLngLat:null;
 const anchorPt=anchorPair?toStagePt(anchorPair):null;
 const rawCoords=collectFeaturePoints(reading.geometry);
 const pts=rawCoords.map(toStagePt).filter(Boolean);
 const cardW=Math.min(card.offsetWidth||292,Math.max(180,stageRect.width-24));
 const cardH=card.offsetHeight||170;
 const margin=12,gap=14;
 const maxLeft=Math.max(margin,stageRect.width-cardW-margin);
 const maxTop=Math.max(margin,stageRect.height-cardH-margin);
 const clampX=x=>Math.max(margin,Math.min(x,maxLeft));
 const clampY=y=>Math.max(margin,Math.min(y,maxTop));
 const fits=(x,y)=>x>=margin&&y>=margin&&x+cardW<=stageRect.width-margin&&y+cardH<=stageRect.height-margin;
 let chosen=null;
 if(pts.length){
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const p of pts){if(p.x<minX)minX=p.x;if(p.y<minY)minY=p.y;if(p.x>maxX)maxX=p.x;if(p.y>maxY)maxY=p.y;}
  const spansMost=(maxX-minX>stageRect.width*.72)&&(maxY-minY>stageRect.height*.72);
  if(!spansMost){
   const candidates=[
    {x:maxX+gap,y:clampY(minY)},
    {x:minX-cardW-gap,y:clampY(minY)},
    {x:clampX(minX),y:maxY+gap},
    {x:clampX(minX),y:minY-cardH-gap}
   ];
   chosen=candidates.find(c=>fits(c.x,c.y))||null;
   if(!chosen&&!anchorPt)chosen={x:clampX(candidates[0].x),y:clampY(candidates[0].y)};
  }
 }
 if(!chosen&&anchorPt){
  let x=anchorPt.x+gap,y=anchorPt.y+gap;
  if(x+cardW>stageRect.width-margin)x=anchorPt.x-cardW-gap;
  if(y+cardH>stageRect.height-margin)y=anchorPt.y-cardH-gap;
  chosen={x:clampX(x),y:clampY(y)};
 }
 if(!chosen)return;
 card.style.left=Math.round(chosen.x)+"px";
 card.style.top=Math.round(chosen.y)+"px";
 card.style.right="auto";
 card.style.bottom="auto";
}
function stopFeatureTracking(){
 try{featureTrackCleanup?.();}catch(_){}
 featureTrackCleanup=null;
}
function startFeatureTracking(card,reading){
 stopFeatureTracking();
 const raw=map()?.raw;
 const update=()=>{if(featureReading===reading)positionFeatureCard(card,reading);};
 if(typeof raw?.on==="function"){raw.on("move",update);raw.on("zoom",update);}
 if(typeof window.addEventListener==="function")window.addEventListener("resize",update);
 featureTrackCleanup=()=>{
  if(typeof raw?.off==="function"){raw.off("move",update);raw.off("zoom",update);}
  if(typeof window.removeEventListener==="function")window.removeEventListener("resize",update);
 };
}
function renderFeatureCard(reading){
 if(typeof document.getElementById!=="function"||typeof document.createElement!=="function")return;
 let card=document.getElementById("gw-feature-measure-card");
 if(!reading){stopFeatureTracking();card?.remove?.();return;}
 const stage=document.getElementById("map-stage")||document.body;
 if(!stage?.append)return;
 if(!card){
  card=document.createElement("aside");
  card.id="gw-feature-measure-card";
  card.className="gw-measure-save-card";
  card.setAttribute?.("role","status");
  ["pointerdown","mousedown","click","dblclick","contextmenu"].forEach(evt=>card.addEventListener?.(evt,e=>e.stopPropagation?.()));
  stage.append(card);
 }
 const res=reading.result||{},gType=String(res.geometryType||reading.geometry?.type||"").toUpperCase();
 const isPoly=gType.includes("POLYGON"),isLine=!isPoly&&gType.includes("LINE"),isPt=!isPoly&&!isLine&&gType.includes("POINT");
 const mainVal=isPoly?"面积："+formatArea(res.areaSquareMeters):isLine?"长度："+formatDistance(res.lengthMeters):isPt&&Array.isArray(reading.geometry?.coordinates)?"坐标：("+Number(reading.geometry.coordinates[0]).toFixed(6)+", "+Number(reading.geometry.coordinates[1]).toFixed(6)+")":(reading.text||"已完成要素量测");
 const subLines=[];
 if(isPoly&&Number.isFinite(res.perimeterMeters))subLines.push("周长："+formatDistance(res.perimeterMeters)+"（WGS84 椭球）");
 else if(isLine)subLines.push("基准：WGS84 椭球测地线");
 else if(isPt)subLines.push("空间参考：EPSG:4326 (WGS84)");
 if(reading.bounds)subLines.push(reading.bounds);
 const canSaveResult=Boolean(window.GWMapAnnotations?.addResult&&reading.geometry&&(isPoly||isLine));
 card.innerHTML='<span class="gw-mini-label">要素量测 / FEATURE MEASUREMENT</span><strong>'+esc(reading.title||"要素量测")+'</strong><div class="gw-measure-save-value">'+esc(mainVal)+'</div>'+(subLines.length?'<small>'+subLines.map(esc).join("<br>")+'</small>':'')+'<div class="gw-measure-save-actions">'+(canSaveResult?'<button type="button" class="gw-btn gw-primary" data-feat-act="save">保留成果</button>':'')+(reading.geometry?'<button type="button" class="gw-btn" data-feat-act="locate">定位要素</button>':'')+'<button type="button" class="gw-btn" data-feat-act="clear">清除</button></div>';
 card.querySelectorAll?.("[data-feat-act]")?.forEach?.(btn=>btn.addEventListener("click",ev=>{
  ev.stopPropagation?.();
  const act=btn.dataset?.featAct;
  if(act==="clear"){clearFeature();return;}
  if(act==="locate"&&reading.geometry&&window.L?.geoJSON){
   const b=window.L.geoJSON(reading.geometry).getBounds?.();
   if(b?.isValid?.())map()?.fitBounds?.(b.pad?.(.2)||b,{maxZoom:18});
   return;
  }
  if(act==="save"&&canSaveResult){
   const geom=reading.geometry;
   const ring=geom.type==="Polygon"?geom.coordinates?.[0]:geom.type==="MultiPolygon"?geom.coordinates?.[0]?.[0]:geom.type==="LineString"?geom.coordinates:geom.type==="MultiLineString"?geom.coordinates?.[0]:null;
   if(Array.isArray(ring)&&ring.length>=2){
    let pts=ring.map(p=>[Number(p[1]),Number(p[0])]).filter(p=>Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180);
    if(isPoly){
     if(pts.length>3&&pts[0][0]===pts[pts.length-1][0]&&pts[0][1]===pts[pts.length-1][1])pts=pts.slice(0,-1);
     if(pts.length>128){
      const sampled=[],step=(pts.length-1)/127;
      for(let i=0;i<128;i++)sampled.push(pts[Math.min(pts.length-1,Math.round(i*step))]);
      pts=sampled;
     }
    }else if(pts.length>2){
     const end=(pts[0][0]===pts[pts.length-1][0]&&pts[0][1]===pts[pts.length-1][1])?pts[Math.floor(pts.length/2)]:pts[pts.length-1];
     pts=[pts[0],end];
    }
    const minPts=isPoly?3:2;
    if(pts.length>=minPts){
     const val=isPoly?Number(res.areaSquareMeters):Number(res.lengthMeters);
     const safeName=String(reading.title||"").replace(/[\u0000-\u001f]/g," ").trim().slice(0,65);
     try{
      const id=window.GWMapAnnotations?.addResult?.({type:isPoly?"area":"distance",points:pts,value:Number.isFinite(val)&&val>=0?val:0,...(safeName?{name:safeName}:{})});
      if(id){window.GWMapV5?.open?.("results",id);g()?.toast?.("要素量测结果已保留到「标记」");}
      else{window.GWDiagnostics?.emit?.("web.gis","WARNING","MEASURE_SAVE_EMPTY","要素量测保留成果返回空标识");g()?.toast?.("未能保留量测成果",true);}
     }catch(err){window.GWDiagnostics?.emit?.("web.gis","ERROR","MEASURE_SAVE_FAILED",String(err?.message||err||"保留量测成果失败"));g()?.toast?.("保留量测成果失败",true);}
    }else g()?.toast?.("要素坐标点不足，无法保留成果",true);
   }
  }
 }));
 positionFeatureCard(card,reading);
 startFeatureTracking(card,reading);
 if(typeof requestAnimationFrame==="function")requestAnimationFrame(()=>{if(featureReading===reading)positionFeatureCard(card,reading);});
}
function showFeatureReading(reading){
 featureReading=reading;paintFeature(reading?.geometry||null);renderFeatureCard(reading);
 if(!hasV5())openPanel(section==="swipe"||section==="compare"?section:"distance");else renderPanel();
}
function paintFeature(geometry){
 const raw=map()?.raw;if(!raw)return;
 for(const id of featureLayerIds){if(raw.getLayer(id))raw.removeLayer(id);if(raw.getSource(id))raw.removeSource(id);}
 featureLayerIds=[];
 if(!geometry)return;
 const id="gw-feature-measure";
 const draw=()=>{
  if(!raw.getSource(id))raw.addSource(id,{type:"geojson",data:{type:"Feature",properties:{},geometry}});
  const gType=String(geometry.type||"");if(gType.includes("Polygon"))raw.addLayer({id:id+"-fill",type:"fill",source:id,paint:{"fill-color":"#ffc440","fill-opacity":0.28}});if(!gType.includes("Point"))raw.addLayer({id:id+"-line",type:"line",source:id,paint:{"line-color":"#ffc440","line-width":3}});if(gType.includes("Point"))raw.addLayer({id:id+"-pt",type:"circle",source:id,paint:{"circle-radius":7,"circle-color":"#ffc440","circle-stroke-color":"#ffffff","circle-stroke-width":2}});featureLayerIds=[id+"-fill",id+"-line",id+"-pt",id];
 };
 if(raw.isStyleLoaded?.())draw();else raw.once?.("load",draw);
}
function clearFeature(){featureReading=null;paintFeature(null);renderFeatureCard(null);renderPanel();}
function placeDraft(latlng){
 const item=doc();if(!item)return;
 const previous=item.markerDraft?.savedId?null:item.markerDraft;
 if(item.markerDraft?.savedId)discardDraft(true);
 item.markerDraft={lat:latlng.lat,lng:latlng.lng,name:previous?.name||takeMarkerName(item),note:previous?.note||"",styleId:previous?.styleId||"pin-red",groupId:previous?.groupId||item.markerTargetGroup||""};
 paintMarkers(item);openPanel("marker");
}
function beginMarker(groupId){
 const item=doc();if(item)item.markerTargetGroup=groupId||"";
 window.GWInteraction?.setTool?.("marker");
 openPanel("marker");
}
function editMarker(id){
 const item=doc();const marker=item?.markers?.find(entry=>entry.id===id);if(!marker)return;
 item.markerDraft={savedId:id,lat:marker.coordinates[0],lng:marker.coordinates[1],name:marker.name,note:marker.note||"",styleId:marker.styleId||"pin-red",groupId:marker.groupId||""};
 paintMarkers(item);openPanel("marker");
}
function setDraftStyle(styleId){const item=doc();if(!item?.markerDraft||!STYLE_IDS.has(styleId))return;item.markerDraft.styleId=styleId;paintMarkers(item);renderPanel();}
function saveDraft(){
 const item=doc();const draft=item?.markerDraft;if(!draft)return;
 const name=String(draft.name||"").trim()||takeMarkerName(item);
 if(name.length>65){g()?.toast?.("标记名称不能超过 65 字",true);return;}
 const color=COLOR_OF[draft.styleId]||"#e03131";
 if(draft.savedId){
  if(!window.GWDocuments?.updateMarker?.(draft.savedId,{name,note:draft.note||"",color,styleId:draft.styleId,groupId:draft.groupId||"",lat:draft.lat,lng:draft.lng}))
   return g()?.toast?.("标记没有保存",true);
 }else{
  const id=window.GWDocuments?.addMarker?.({lat:draft.lat,lng:draft.lng,name,note:draft.note||"",color,visible:true,styleId:draft.styleId,groupId:draft.groupId||""});
  if(!id)return g()?.toast?.("标记没有保存",true);
 }
 item.markerDraft=null;paintMarkers(item);g()?.toast?.("已保存标记");renderPanel();
}
function discardDraft(silent){const item=doc();if(!item)return;item.markerDraft=null;paintMarkers(item);if(!silent)renderPanel();}
function removeMarker(id){
 window.GWDocuments?.deleteMarker?.(id);
 const item=doc();if(item?.markerDraft?.savedId===id)item.markerDraft=null;
 paintMarkers(item);window.GWInteraction?.setTool?.("navpan");renderPanel();
}
function toggleMarker(id){const marker=(doc()?.markers||[]).find(entry=>entry.id===id);if(!marker)return;window.GWDocuments?.updateMarker?.(id,{visible:!marker.visible});renderPanel();}
function createGroup(){
 const item=doc();if(!item)return;
 const name="分组 "+(groupsOf(item).length+1);
 groupsOf(item).push({id:"group-"+(globalThis.crypto?.randomUUID?.()||Date.now()),name,parentId:"",visible:true});
 window.GWProject?.noteEdit?.();renderPanel();
}
async function renameGroup(id,presetName){
 const group=groupsOf().find(entry=>entry.id===id);if(!group)return;
 const name=typeof presetName==="string"?presetName:await promptMarkerName(group.name);if(name==null)return;
 if(!name.trim()||name.trim().length>65){g()?.toast?.("分组名称无效",true);return;}
 group.name=name.trim();window.GWProject?.noteEdit?.();renderPanel();
}
function promptMarkerName(current){
 return window.GWUI?.promptText?.({title:"重命名分组",message:"分组名称",defaultValue:current})??Promise.resolve(current);
}
function toggleGroup(id){const group=groupsOf().find(entry=>entry.id===id);if(!group)return;group.visible=group.visible===false;window.GWDocuments?.refreshMarkers?.();renderPanel();}
function dissolveGroup(id){
 const item=doc();if(!item)return;
 const group=groupsOf(item).find(entry=>entry.id===id);if(!group)return;
 for(const child of groupsOf(item))if(child.parentId===id)child.parentId=group.parentId||"";
 for(const marker of item.markers||[])if(marker.groupId===id)window.GWDocuments.updateMarker(marker.id,{groupId:group.parentId||""});
 item.markerGroups=groupsOf(item).filter(entry=>entry.id!==id);
 paintMarkers(item);window.GWProject?.noteEdit?.();renderPanel();
}
function setAllVisible(visible){
 const item=doc();if(!item)return;
 item.markerRootVisible=visible;
 for(const group of groupsOf(item))group.visible=visible;
 for(const marker of item.markers||[])window.GWDocuments.updateMarker(marker.id,{visible});
 renderPanel();
}
function clearMarkers(){
 const item=doc();if(!item)return;
 if(!item.markerClearArmed){item.markerClearArmed=true;g()?.toast?.("再执行一次「清空标记」才会删除全部标记，分组会保留。");return;}
 item.markerClearArmed=false;
 for(const marker of [...(item.markers||[])])window.GWDocuments.deleteMarker(marker.id);
 item.markerDraft=null;paintMarkers(item);renderPanel();
}
function paintMarkers(item){
 if(hasV5())return;
 for(const marker of htmlMarkers)marker.remove?.();
 htmlMarkers=[];
 const raw=map()?.raw,active=item||doc();if(!raw||!active)return;
 const draft=active.markerDraft;
 const entries=[...(active.markers||[]).filter(marker=>marker.styleId&&markerShown(active,marker)).map(marker=>({marker,draft:false}))];
 if(draft)entries.push({marker:{id:"draft",name:draft.name,coordinates:[draft.lat,draft.lng],styleId:draft.styleId,color:COLOR_OF[draft.styleId]},draft:true});
 for(const entry of entries){
  const holder=document.createElement("div");
  holder.className="gw-marker-pin";
  holder.innerHTML=svgMarkup(entry.marker.styleId,true)+"<b></b>";
  holder.querySelector("b").textContent=entry.marker.name||"";
  if(!entry.draft)holder.addEventListener("click",event=>{
   const tool=window.GWInteraction?.activeTool;
   if(tool&&!["marker","navpan"].includes(tool))return;
   event.stopPropagation();editMarker(entry.marker.id);
  });
  const pin=new window.maplibregl.Marker({element:holder,anchor:"bottom"}).setLngLat([entry.marker.coordinates[1],entry.marker.coordinates[0]]).addTo(raw);
  htmlMarkers.push(pin);
 }
}
function closeCompareMenu(){if(compareMenu){compareMenu.remove();compareMenu=null;}}
function onEscape(){
 if(compareMenu){closeCompareMenu();return true;}
 if(document.querySelector(".gw-backdrop:not([hidden]), #modal-scrim:not([hidden])"))return false;if(window.GWSystem?.mode==="measurefeature"&&featureReading){clearFeature();return true;}
 if(hasV5())return false;
 const mode=window.GWSystem?.mode;
 if(mode==="measure"||mode==="area"){sketch=[];hover=null;snap=null;window.GWLivePreview?.clear();renderPanel();return true;}
 if(mode==="measurefeature"){clearFeature();return true;}
 if(mode==="marker"){discardDraft(true);window.GWInteraction?.setTool?.("navpan");return true;}
 return false;
}
function spatialLayers(){return (st()?.layers||[]).filter(layer=>layer&&layer.kind!=="table");}
function layerName(id){return st()?.layers?.find(layer=>layer.id===id)?.name||id;}
function layoutCount(layout){return LAYOUTS.find(entry=>entry[0]===layout)?.[2]||2;}
function freezeTree(on){treeFrozen=on;document.getElementById("layer-list")?.classList.toggle("gw-tree-frozen",on);}
function startSwipe(){
 if(compare)stopCompare();
 const layers=spatialLayers().filter(layer=>!layer.ephemeralOwner);
 if(!layers.length){g()?.toast?.("请先打开包含空间图层的地图。",true);return false;}
 swipe={documentId:window.GWDocuments?.activeId,position:.5,owned:[],
  left:layers.map(layer=>({id:layer.id,visible:layer.visible!==false})),
  right:layers.map(layer=>({id:layer.id,visible:layer.visible!==false}))};
 freezeTree(true);buildSwipe();openPanel("swipe");
 g()?.toast?.("卷帘已打开。拖动竖线比较左右图层。");
 return true;
}
function buildSwipe(){
 const stage=document.getElementById("map-stage");if(!stage||!swipe)return;
 let overlay=document.getElementById("gw-swipe-overlay");
 if(!overlay){
  overlay=document.createElement("div");overlay.id="gw-swipe-overlay";overlay.className="gw-tool-overlay";
  const holder=document.createElement("div");holder.className="gw-side-map";holder.id="gw-swipe-map";overlay.append(holder);
  const bar=document.createElement("div");bar.className="gw-swipe-bar";bar.id="gw-swipe-bar";overlay.append(bar);
  bar.addEventListener("pointerdown",event=>{
   event.preventDefault();const move=ev=>{const rect=stage.getBoundingClientRect();swipe.position=Math.min(.95,Math.max(.05,(ev.clientX-rect.left)/rect.width));placeSwipe();if(st()?.rightTab==="manage"&&section==="swipe")renderPanel();};
    const up=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",up);};
    window.addEventListener("pointermove",move);window.addEventListener("pointerup",up);
  });
  stage.append(overlay);
 }
 placeSwipe();ensureSideMap();applySwipe();
}
function placeSwipe(){
 const overlay=document.getElementById("gw-swipe-overlay"),bar=document.getElementById("gw-swipe-bar"),side=document.getElementById("gw-swipe-map");
 if(!overlay||!swipe)return;
 const percent=(swipe.position*100).toFixed(2);
 if(side)side.style.clipPath="inset(0 0 0 "+percent+"%)";
 if(bar)bar.style.left=percent+"%";
}
function ensureSideMap(){
 if(swipe?.map||!window.maplibregl)return;
 const here=map();if(!here)return;
 const side=new window.maplibregl.Map({container:"gw-swipe-map",style:{version:8,sources:{},layers:[{id:"bg",type:"background",paint:{"background-color":"#ffffff"}}]},
  center:[here.getCenter().lng,here.getCenter().lat],zoom:here.getZoom(),attributionControl:false,maxZoom:22,dragRotate:false});
 swipe.map=side;let lock=false;
 const pull=(from,to)=>()=>{if(lock)return;lock=true;to.jumpTo({center:from.getCenter(),zoom:from.getZoom()});lock=false;};
 const onMain=pull(here.raw,side);
 here.raw.on("move",onMain);
 side.on("move",pull(side,here.raw));
 swipe.unbind=()=>{try{here.raw.off("move",onMain);}catch(_){}};
 side.on("load",()=>applySwipe());
}
function applySwipe(){
 if(!swipe)return;
 for(const layer of st()?.layers||[])setMainVisible(layer,swipe.left.some(entry=>entry.id===layer.id&&entry.visible));
 const raw=swipe.map;if(!raw?.isStyleLoaded?.())return;
 for(const layer of raw.getStyle().layers||[])if(layer.id.startsWith("gw-swipe-"))raw.removeLayer(layer.id);
 for(const source of Object.keys(raw.getStyle().sources||{}))if(source.startsWith("gw-swipe-"))raw.removeSource(source);
 for(const entry of [...swipe.right].reverse())if(entry.visible)mountCopy(raw,entry.id,"gw-swipe-");
 if(st()?.rightTab==="manage"&&section==="swipe")renderPanel();
}
function setMainVisible(layer,show){
 const raw=map()?.raw,view=st()?.geo?.get(layer.id);if(!raw||!view)return;
 const ids=[...(view._layers||[]),...(view.names||[])];
 if(raw.getLayer(view.id+"-raster"))ids.push(view.id+"-raster");
 for(const id of ids)if(raw.getLayer(id))raw.setLayoutProperty(id,"visibility",show?"visible":"none");
}
function mountCopy(raw,layerId,prefix){
 const layer=st()?.layers?.find(item=>item.id===layerId),view=st()?.geo?.get(layerId);if(!layer||!view)return;
 const id=prefix+String(layerId).replace(/[^\w-]/g,"_");
 if(raw.getSource(id))return;
 if(view.url&&view.box?.isValid?.()){
  const box=view.box;
  raw.addSource(id,{type:"image",url:view.url,coordinates:[[box.w,box.n],[box.e,box.n],[box.e,box.s],[box.w,box.s]]});
  raw.addLayer({id:id+"-raster",type:"raster",source:id,paint:{"raster-opacity":view.options?.opacity??1}});return;
 }
 if(view.url&&!view.box?.isValid?.()){
  raw.addSource(id,{type:"raster",tiles:["gwraster://"+(globalThis.location?.host||"localhost")+view.url],tileSize:256,minzoom:view.options?.minZoom??0,maxzoom:view.options?.maxZoom??22});
  raw.addLayer({id:id+"-raster",type:"raster",source:id,paint:{"raster-opacity":view.options?.opacity??1}});return;
 }
 if(layer.nativeMvt&&layer.nativeRegistration?.tileTemplate){
  raw.addSource(id,{type:"vector",tiles:["gw://"+(globalThis.location?.host||"localhost")+layer.nativeRegistration.tileTemplate],minzoom:0,maxzoom:22});
  const z=layer.nativeRegistration.overview?8:0,base={source:id,"source-layer":"cadastre",minzoom:z};
  const opacity=Number.isFinite(layer.opacity)?Math.max(0,Math.min(1,layer.opacity)):.2;
  const width=Number.isFinite(layer.weight)?Math.max(.25,Math.min(16,layer.weight)):1.4;
  const radius=Number.isFinite(layer.radius)?Math.max(1,Math.min(30,layer.radius)):4.5;
  if(layer.nativeRegistration.overview){
   raw.addLayer({id:id+"-overview",type:"circle",source:id,"source-layer":"overview",maxzoom:22,paint:{"circle-radius":["interpolate",["linear"],["get","count"],1,3,20,6,150,10,1000,16],"circle-color":layer.color||"#1684b8","circle-opacity":.65}});
  }
  if(layer.kind==="line")raw.addLayer({id:id+"-line",type:"line",...base,paint:{"line-color":layer.color||"#1684b8","line-width":width,"line-opacity":opacity}});
  else if(layer.kind==="point")raw.addLayer({id:id+"-circle",type:"circle",...base,paint:{"circle-color":layer.color||"#1684b8","circle-radius":radius,"circle-opacity":opacity}});
  else{raw.addLayer({id:id+"-fill",type:"fill",...base,paint:{"fill-color":layer.color||"#1684b8","fill-opacity":opacity}});raw.addLayer({id:id+"-line",type:"line",...base,paint:{"line-color":layer.color||"#1684b8","line-width":Math.max(1,width-.2)}});}
  return;
 }
 const feats=(layer.features&&layer.features.length)?layer.features:(Array.isArray(view.data)?view.data:[]);
 const opacity=Number.isFinite(layer.opacity)?Math.max(0,Math.min(1,layer.opacity)):.2;
 raw.addSource(id,{type:"geojson",data:{type:"FeatureCollection",features:feats}});
 if(layer.kind==="line")raw.addLayer({id:id+"-line",type:"line",source:id,paint:{"line-color":layer.color||"#1684b8","line-width":1.4,"line-opacity":opacity}});
 else if(layer.kind==="point")raw.addLayer({id:id+"-circle",type:"circle",source:id,paint:{"circle-color":layer.color||"#1684b8","circle-radius":4,"circle-opacity":opacity}});
 else{raw.addLayer({id:id+"-fill",type:"fill",source:id,paint:{"fill-color":layer.color||"#1684b8","fill-opacity":opacity}});raw.addLayer({id:id+"-line",type:"line",source:id,paint:{"line-color":layer.color||"#1684b8","line-width":1.2}}); }
}
function toggleSwipe(side,id){const entry=swipe?.[side]?.find(item=>item.id===id);if(!entry)return;entry.visible=!entry.visible;applySwipe();}
function moveSwipe(ids,from,to,index){
 if(!swipe||from===to)return;
 const moving=swipe[from].filter(entry=>ids.includes(entry.id));
 swipe[from]=swipe[from].filter(entry=>!ids.includes(entry.id));
 const at=Number.isInteger(index)?index:0;
 for(const entry of moving){
  const existing=swipe[to].findIndex(item=>item.id===entry.id);
  if(existing>=0){const kept=swipe[to][existing];swipe[to].splice(existing,1);swipe[to].splice(Math.min(at,swipe[to].length),0,kept);}
  else swipe[to].splice(Math.min(at,swipe[to].length),0,entry);
 }
 applySwipe();
}
function dropSwipe(payload,target){
 const [id,from]=String(payload).split("|");
 const [side,index]=String(target).split("|");
 if(!id||!from||!side)return;
 moveSwipe([id],from,side,index===""?undefined:Number(index));
}
async function addSwipeData(side){
 if(!swipe)return;
 const before=new Set((st()?.layers||[]).map(layer=>layer.id));
 await window.GWSystem?.chooseLocal?.({command:"gis.ref-map.g7-a2",allowedExtensions:["gpkg","shp","geojson","json","gdb","mdb","sqlite","db","kml","gml","tab","dxf","vct","tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"],callback:async path=>{
  const loaded=await window.GWSystem.loadFile(path,null,{deferViewUpdate:true});
  const layer=loaded?.layer;if(!layer||!swipe)return;
  if(layer.kind==="table"){removeEphemeral(layer.id);g()?.toast?.("无几何属性表不能参与卷帘。",true);return;}
  layer.ephemeralOwner="swipe";swipe.owned.push(layer.id);
  if(!before.has(layer.id))swipe[side].unshift({id:layer.id,visible:true});
  applySwipe();g()?.toast?.("已加入"+(side==="left"?"左侧":"右侧")+"数据");
 }});
}
function removeEphemeral(id){
 const state=st();const layer=state?.layers?.find(item=>item.id===id);if(!state||!layer)return;
 try{state.geo.get(id)?.remove?.();}catch(_){}
 state.geo.delete(id);
 state.layers=state.layers.filter(item=>item.id!==id);
 if(state.layer?.id===id)state.layer=state.layers[0]||null;
}
function stopSwipe(){
 if(!swipe)return;
 const owned=swipe.owned.slice(),sideMap=swipe.map,unbind=swipe.unbind;
 try{unbind?.();}catch(_){}
 swipe.map=null;swipe=null;
 document.getElementById("gw-swipe-overlay")?.remove();
 freezeTree(false);
 for(const layer of st()?.layers||[])if(!layer.ephemeralOwner)setMainVisible(layer,layer.visible!==false);
 for(const id of owned)removeEphemeral(id);
 try{sideMap?.remove?.();}catch(_){}
 g()?.refresh?.();renderPanel();
}
function startCompare(){
 if(swipe)stopSwipe();
 const layers=spatialLayers().filter(layer=>!layer.ephemeralOwner);
 if(!layers.length){g()?.toast?.("请先打开包含空间图层的地图。",true);return false;}
 compare={documentId:window.GWDocuments?.activeId,layout:"h2",link:"center-scale",cursor:false,active:1,maximized:0,owned:[],
  panes:Array.from({length:16},(_,index)=>({id:index+1,name:"分格 "+(index+1),linked:true,visibleIds:[]}))};
 freezeTree(true);document.getElementById("map-stage")?.classList.add("is-compare");
 rebuildCompare();openPanel("compare");
 g()?.toast?.("文档对比已打开。勾选当前格要显示的图层。");
 return true;
}
function openCompareMenu(event,paneId){
 closeCompareMenu();
 if(!compare)return;
 compare.active=paneId;
 document.querySelectorAll(".gw-compare-cell").forEach(node=>node.classList.toggle("is-active",Number(node.dataset.paneId)===paneId));
 renderPanel();
 const pane=compare.panes[paneId-1];if(!pane)return;
 const menu=document.createElement("div");
 menu.id="gw-compare-context-menu";
 menu.className="gw-compare-context-menu";
 menu.setAttribute("role","menu");
 const head=document.createElement("b");
 head.textContent=pane.name+"（第 "+paneId+" 格）";
 menu.append(head);
 const items=[
  ["重命名分格",()=>renamePane()],
  [pane.linked===false?"参与视角联动":"退出视角联动",()=>togglePaneLink()],
  [compare.maximized?"恢复分屏布局":"单独放大此格",()=>toggleMaximize()],
  ["清空此格图层",()=>clearPane()],
  ["添加本地数据",()=>addCompareData()],
  ["关闭文档对比",()=>stopCompare()]
 ];
 for(const [label,fn] of items){
  const btn=document.createElement("button");
  btn.type="button";
  btn.textContent=label;
  btn.addEventListener("click",ev=>{ev.stopPropagation();closeCompareMenu();fn();});
  menu.append(btn);
 }
 document.body.append(menu);
 compareMenu=menu;
 const x=Math.max(8,Math.min(event.clientX||200,(window.innerWidth||1400)-170));
 const y=Math.max(8,Math.min(event.clientY||200,(window.innerHeight||900)-220));
 menu.style.left=x+"px";menu.style.top=y+"px";
}
function rebuildCompare(){
 closeCompareMenu();
 const stage=document.getElementById("map-stage");if(!stage||!compare)return;
 let grid=document.getElementById("gw-compare-grid");
 if(!grid){grid=document.createElement("div");grid.id="gw-compare-grid";grid.className="gw-compare-grid";stage.append(grid);}
 const count=compare.maximized?1:layoutCount(compare.layout);
 const panes=compare.maximized?[compare.panes[compare.maximized-1]]:compare.panes.slice(0,count);
 grid.dataset.layout=compare.maximized?"one":compare.layout;
 for(const instance of compareMaps.values()){try{instance.remove();}catch(_){}}
 compareMaps=new Map();
 grid.replaceChildren();
 const liveIds=new Set();
 panes.forEach((pane,index)=>{
  const cell=document.createElement("div");cell.className="gw-compare-cell"+(pane.id===compare.active?" is-active":"");
  cell.dataset.paneId=String(pane.id);
  cell.title=pane.name;
  cell.addEventListener("pointerdown",()=>{closeCompareMenu();if(compare.active===pane.id&&!compare.maximized)return;compare.active=pane.id;document.querySelectorAll(".gw-compare-cell").forEach(node=>node.classList.toggle("is-active",node===cell));renderPanel();});
  cell.addEventListener("contextmenu",ev=>{ev.preventDefault();ev.stopPropagation();openCompareMenu(ev,pane.id);});
  if(compare.maximized||index<LIVE_LIMIT){
   liveIds.add(pane.id);
   const holder=document.createElement("div");holder.className="gw-side-map";holder.id="gw-compare-map-"+pane.id;cell.append(holder);
   const cursor=document.createElement("div");cursor.className="gw-compare-cursor";cursor.hidden=true;cell.append(cursor);
  }else cell.innerHTML='<div class="gw-compare-note">此格的勾选和名称已保留。当前同时实况绘制上限为 4 幅，请改用四屏或更少查看画面。</div>';
  grid.append(cell);
 });
 for(const [id,instance] of compareMaps)if(!liveIds.has(id)){try{instance.remove();}catch(_){}compareMaps.delete(id);}
 for(const id of liveIds)ensureCompareMap(id);
 requestAnimationFrame(()=>{for(const instance of compareMaps.values())instance.resize?.();});
}
function ensureCompareMap(paneId){
 if(compareMaps.has(paneId)||!window.maplibregl)return;
 const here=map();
 const instance=new window.maplibregl.Map({container:"gw-compare-map-"+paneId,style:{version:8,sources:{},layers:[{id:"bg",type:"background",paint:{"background-color":"#ffffff"}}]},
  center:[here?.getCenter?.().lng??118.77,here?.getCenter?.().lat??32.05],zoom:here?.getZoom?.()??12,attributionControl:false,maxZoom:22,dragRotate:false});
 compareMaps.set(paneId,instance);
 instance.on("moveend",()=>broadcast(paneId,instance));
 instance.on("mousemove",event=>moveCursor(paneId,event.lngLat));
 instance.on("mouseout",()=>clearCursors());
 instance.on("load",()=>paintPane(paneId));
}
function broadcast(paneId,instance){
 if(!compare||compare.link==="off"||compare._lock)return;
 const pane=compare.panes[paneId-1];if(pane?.linked===false)return;
 compare._lock=true;
 for(const [id,other] of compareMaps){
  if(id===paneId)continue;
  if(compare.panes[id-1]?.linked===false)continue;
  const center=instance.getCenter();
  if(compare.link==="center")other.jumpTo({center});
  else other.jumpTo({center,zoom:instance.getZoom()});
 }
 compare._lock=false;
}
function moveCursor(paneId,lngLat){
 if(!compare?.cursor)return;
 document.querySelectorAll(".gw-compare-cursor").forEach(node=>node.hidden=true);
 for(const [id,instance] of compareMaps){
  if(id===paneId)continue;
  const point=instance.project(lngLat);
  const cell=document.getElementById("gw-compare-map-"+id)?.parentElement?.querySelector(".gw-compare-cursor");
  if(!cell)continue;
  cell.hidden=false;cell.style.left=point.x+"px";cell.style.top=point.y+"px";
 }
}
function clearCursors(){document.querySelectorAll(".gw-compare-cursor").forEach(node=>node.hidden=true);}
function paintPane(paneId){
 const instance=compareMaps.get(paneId),pane=compare?.panes?.[paneId-1];if(!instance?.isStyleLoaded?.()||!pane)return;
 const style=instance.getStyle();
 for(const layer of style.layers||[])if(layer.id.startsWith("gw-cmp-"))instance.removeLayer(layer.id);
 for(const source of Object.keys(style.sources||{}))if(source.startsWith("gw-cmp-"))instance.removeSource(source);
 for(const id of pane.visibleIds)mountCopy(instance,id,"gw-cmp-"+paneId+"-");
 const layers=spatialLayers().filter(layer=>pane.visibleIds.includes(layer.id));
 if(layers.length&&window.L?.latLngBounds){
  const bounds=window.L.latLngBounds();
  for(const layer of layers){const box=st()?.geo?.get(layer.id)?.getBounds?.();if(box?.isValid?.())bounds.extend(box);}
  const view=instance.getBounds?.();
  if(view){
   const current=window.L.latLngBounds([view.getSouth(),view.getWest()],[view.getNorth(),view.getEast()]);
   if(bounds.isValid()&&!bounds.intersects(current)&&paneId===compare.active){
    instance.fitBounds([[bounds.getWest(),bounds.getSouth()],[bounds.getEast(),bounds.getNorth()]],{duration:0,padding:24});
    broadcast(paneId,instance);
   }
  }
 }
}
function toggleCompareLayer(id){
 const pane=compare?.panes?.[compare.active-1];if(!pane)return;
 pane.visibleIds=pane.visibleIds.includes(id)?pane.visibleIds.filter(item=>item!==id):pane.visibleIds.concat(id);
 paintPane(compare.active);renderPanel();
}
async function addCompareData(){
 if(!compare)return;
 await window.GWSystem?.chooseLocal?.({command:"gis.ref-map.g7-a3",allowedExtensions:["gpkg","shp","geojson","json","gdb","mdb","sqlite","db","kml","gml","tab","dxf","vct","tif","tiff","vrt","img","jp2","j2k","asc","dem","ecw","sid","nc","grd","ers","bil","bip","bsq","rst","png","jpg","jpeg","bmp"],callback:async path=>{
  const loaded=await window.GWSystem.loadFile(path,null,{deferViewUpdate:true});
  const layer=loaded?.layer;if(!layer||!compare)return;
  if(layer.kind==="table"){removeEphemeral(layer.id);g()?.toast?.("无几何属性表不能参与文档对比。",true);return;}
  layer.ephemeralOwner="compare";compare.owned.push(layer.id);
  for(const pane of compare.panes)if(pane.id===compare.active)pane.visibleIds.push(layer.id);
  paintPane(compare.active);renderPanel();
 }});
}
async function renamePane(presetName){
 const pane=compare?.panes?.[compare.active-1];if(!pane)return;
 const name=typeof presetName==="string"?presetName:await window.GWUI?.promptText?.({title:"重命名分格",message:"分格名称",defaultValue:pane.name});
 if(name==null)return;
 if(!name.trim()||name.trim().length>65){g()?.toast?.("分格名称无效",true);return;}
 pane.name=name.trim();renderPanel();
}
function togglePaneLink(){
 const pane=compare?.panes?.[compare.active-1];if(!pane)return;
 pane.linked=pane.linked===false;
 if(pane.linked&&compareMaps.has(compare.active)){
  for(const [id,other] of compareMaps){
   if(id!==compare.active&&compare.panes[id-1]?.linked!==false){
    const activeMap=compareMaps.get(compare.active);
    if(compare.link==="center")activeMap.jumpTo({center:other.getCenter()});
    else if(compare.link==="center-scale")activeMap.jumpTo({center:other.getCenter(),zoom:other.getZoom()});
    break;
   }
  }
 }
 renderPanel();
}
function toggleMaximize(){if(!compare)return;compare.maximized=compare.maximized?0:compare.active;rebuildCompare();renderPanel();}
function clearPane(){const pane=compare?.panes?.[compare.active-1];if(!pane)return;pane.visibleIds=[];paintPane(compare.active);renderPanel();}
function stopCompare(){
 closeCompareMenu();
 if(!compare)return;
 const owned=compare.owned.slice();
 for(const instance of compareMaps.values()){try{instance.remove();}catch(_){}}
 compareMaps=new Map();compare=null;
 document.getElementById("gw-compare-grid")?.remove();
 document.getElementById("map-stage")?.classList.remove("is-compare");
 freezeTree(false);
 for(const id of owned)removeEphemeral(id);
 map()?.invalidateSize?.();g()?.refresh?.();renderPanel();
}
function onDocumentChanged(){
 const id=window.GWDocuments?.activeId;
 if(swipe&&swipe.documentId!==id)stopSwipe();
 if(compare&&compare.documentId!==id)stopCompare();
 if(!hasV5()){paintMeasures();paintMarkers(doc());}
 if(st()?.rightTab==="manage")renderPanel();
}
function onContextMenu(event){
 if(hasV5())return;
 const mode=window.GWSystem?.mode;
 if(!event.target?.closest?.("#map"))return;
 if(mode!=="measure"&&mode!=="area")return;
 event.preventDefault();event.stopPropagation();
 finishSketch();
}
function boot(){
 if(!document.getElementById)return;
 document.addEventListener("gw:document-changed",onDocumentChanged);
 document.addEventListener("contextmenu",onContextMenu,true);
 document.addEventListener("click",event=>{if(compareMenu&&!event.target?.closest?.("#gw-compare-context-menu"))closeCompareMenu();});
 document.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&onEscape()){event.preventDefault();event.stopPropagation();}
  if(!swipe||!event.altKey||!["ArrowUp","ArrowDown"].includes(event.key))return;
  const row=[...document.querySelectorAll("#inspector-body [data-drag]")].find(node=>node.dataset.drag?.startsWith(selectedSwipe));
  if(!row)return;
  const [id,side,indexText]=row.dataset.drag.split("|");
  const index=Number(indexText)+(event.key==="ArrowUp"?-1:1);
  const list=swipe[side];if(index<0||index>=list.length)return;
  const [entry]=list.splice(Number(indexText),1);list.splice(index,0,entry);
  selectedSwipe=id;event.preventDefault();applySwipe();
 },true);
 document.getElementById("inspector-body")?.addEventListener("click",event=>{
  const row=event.target.closest?.("[data-drag]");if(row)selectedSwipe=row.dataset.drag.split("|")[0];
 });
}
window.GWMapTools=Object.freeze({
 formatDistance,formatArea,nearestSnap,markerShown,takeMarkerName,onMode,handleClick,previewMove,finishSketch,
 showFeatureReading,clearFeature,openPanel,renderPanel,paintMarkers,startSwipe,stopSwipe,startCompare,stopCompare,
 toggleSwipe,moveSwipe,toggleCompareLayer,renamePane,togglePaneLink,toggleMaximize,clearPane,boot,
 get section(){return section;},get featureReading(){return featureReading;},get swipeActive(){return Boolean(swipe);},get compareActive(){return Boolean(compare);},
 get swipeState(){return swipe;},get compareState(){return compare;}
});
boot();
})();
