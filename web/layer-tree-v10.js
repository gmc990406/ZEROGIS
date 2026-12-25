/* Categorized layer explorer; same-class drag changes Leaflet draw priority. */
(()=>{
"use strict";
const G=()=>window.GeoWorkspace,S=()=>G()?.state;
const types=["graphics","vector","table","raster"],titles={graphics:"图形图层",vector:"矢量图层",table:"属性数据",raster:"栅格影像"};
const foldedGroups=new Set();
const expandedSymbols=new Set();
const autoExpandedOnce=new Set();
const folded=new Set(),esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function hasSymbolSubtree(layer){
 if(!layer||layer.kind==="table"||layer.kind==="raster")return false;
 if(layer.categorized&&Array.isArray(layer.categorized.items)&&layer.categorized.items.length)return true;
 if(layer.symbolIR&&Array.isArray(layer.symbolIR.layers)&&layer.symbolIR.layers.length)return true;
 return false;
}
function renderLayerRowSwatch(layer){
 const isCat=Boolean(layer.categorized&&Array.isArray(layer.categorized.items)&&layer.categorized.items.length);
 if(isCat){
  const cs=layer.categorized.items.slice(0,4).map(it=>it.color||"#94a3b8");
  while(cs.length<4)cs.push(cs[cs.length-1]||"#cbd5e1");
  return '<span class="layer-symbol gw-sym-multi" data-gw-tip-desc="多分类符号（点击左侧三角展开查看全部）" style="display:inline-grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:1px;padding:1px;background:rgba(15,23,42,0.12);border-radius:3px;width:16px;height:16px;flex:0 0 auto;">'+
   cs.map(c=>'<i style="display:block;border-radius:1px;background:'+esc(c)+'"></i>').join("")+
  '</span>';
 }
 if(layer.symbolIR?.layers?.length&&window.GWDecor07?.renderSwatchDataUrl){
  const symFillOp=Number.isFinite(layer.symbolFillOpacity)?layer.symbolFillOpacity:1;
  const effOp=Number.isFinite(layer.opacity)?layer.opacity*symFillOp:0.7;
  const url=window.GWDecor07.renderSwatchDataUrl(layer.symbolIR,layer.kind||"polygon",20,14,layer.color||"",effOp);
  if(url){
   return '<img class="layer-symbol gw-sym-img" src="'+url+'" alt="" data-gw-tip-desc="'+esc(layer.symbolName||"SLYR 符号")+'" style="width:20px;height:14px;flex:0 0 auto;border-radius:2px;display:block;"/>';
  }
 }
 return '<span class="layer-symbol" data-gw-tip-desc="矢量符号"></span>';
}
function renderSymbolSubtree(layer){
 const isCat=Boolean(layer.categorized&&Array.isArray(layer.categorized.items)&&layer.categorized.items.length);
 if(isCat){
  const items=layer.categorized.items.slice(0,64);
  const field=layer.categorized.field||"";
  const header='<div class="gw-layer-sym-head">分类字段：<b>'+esc(field)+'</b> · '+items.length+' 类</div>';
  const rows=items.map(it=>{
   const val=String(it.value??"");
   const ir=layer.categorizedSymbols?.[val]||null;
   let swatch="";
   if(ir?.layers?.length&&window.GWDecor07?.renderSwatchDataUrl){
    const url=window.GWDecor07.renderSwatchDataUrl(ir,layer.kind||"polygon",26,15,it.color||"#cbd5e1",0.62);
    if(url)swatch='<img class="gw-layer-sym-swatch" src="'+url+'" alt=""/>';
   }
   if(!swatch){
    swatch='<span class="gw-layer-sym-chip" style="background:'+esc(it.color||"#94a3b8")+'"></span>';
   }
   const label=it.label||val;
   const showCode=it.label&&it.label!==val?'<code class="gw-layer-sym-code">'+esc(val)+'</code>':"";
   return '<div class="gw-layer-sym-item" data-sym-layer="'+esc(layer.id)+'" title="'+esc(label+' ('+val+')')+'">'+swatch+'<span class="gw-layer-sym-name">'+esc(label)+'</span>'+showCode+'</div>';
  }).join("");
  return '<div class="gw-layer-sym-tree" data-sym-tree="'+esc(layer.id)+'">'+header+rows+'</div>';
 }
 if(layer.symbolIR?.layers?.length){
  const symFillOp=Number.isFinite(layer.symbolFillOpacity)?layer.symbolFillOpacity:1;
  const effOp=Number.isFinite(layer.opacity)?layer.opacity*symFillOp:0.7;
  const url=window.GWDecor07?.renderSwatchDataUrl?.(layer.symbolIR,layer.kind||"polygon",26,15,layer.color||"",effOp)||"";
  const swatch=url?'<img class="gw-layer-sym-swatch" src="'+url+'" alt=""/>':'<span class="gw-layer-sym-chip" style="background:'+esc(layer.color||"#94a3b8")+'"></span>';
  const label=layer.symbolName||"当前符号";
  return '<div class="gw-layer-sym-tree" data-sym-tree="'+esc(layer.id)+'"><div class="gw-layer-sym-item" data-sym-layer="'+esc(layer.id)+'">'+swatch+'<span class="gw-layer-sym-name">'+esc(label)+'</span></div></div>';
 }
 return "";
}
const category=l=>l?.graphicsStorage?"graphics":l?.kind==="table"?"table":l?.kind==="raster"?"raster":"vector";
const groupPath=l=>Array.isArray(l?.groupPath)?l.groupPath.map(x=>String(x||"").trim()).filter(Boolean).join("/"):String(l?.groupPath||"");
let moving=null;
function drawOrder(){
 const st=S();if(!st)return;
 const stack=["graphics","vector","raster"].flatMap(cat=>st.layers.filter(l=>category(l)===cat));
 for(let i=stack.length-1;i>=0;i--){
  const layer=stack[i];
  if(!layer.visible)continue;
  st.geo.get(layer.id)?.bringToFront?.();
  window.GWEditor?.bringLayerToFront?.(layer);
 }
}
function move(source,target){
 const st=S();if(!st||source===target)return false;
 const a=st.layers.findIndex(l=>l.id===source),b=st.layers.findIndex(l=>l.id===target);
 if(a<0||b<0||category(st.layers[a])!==category(st.layers[b]))return false;
 const [l]=st.layers.splice(a,1);
 const insert=st.layers.findIndex(x=>x.id===target)+(a<b?1:0);
  st.layers.splice(insert,0,l);
 G().refresh();drawOrder();G().log("已调整图层叠放优先级："+l.name);
 return true;
}
function shift(id,direction){
 const st=S(),l=st?.layers.find(x=>x.id===id);if(!l)return;
 const same=st.layers.filter(x=>category(x)===category(l)),i=same.indexOf(l),other=same[i+direction];
 if(other)move(id,other.id);
}
function render(){
 const st=S(),container=document.getElementById("layer-list");if(!st||!container||moving)return;
 const mf=window.GWLayouts?.isActive?.()?window.GWLayouts.getSelectedMapFrame?.():null;
 const mfDoc=mf&&mf.props?.map_id?window.GWDocuments?.getDocument?.(mf.props.map_id):null;
 const targetLayers=mf?(mfDoc?.layers||[]):st.layers;
 const overrides=mf?(mf.props?.layer_overrides||{}):null;
 const isLayerVisible=l=>overrides&&Object.hasOwn(overrides[l.id]||{}, "visible")?Boolean(overrides[l.id].visible):Boolean(l.visible);
 document.getElementById("layer-count").textContent=targetLayers.length;
 const mfBanner=mf?('<div class="gw-mf-layer-banner" data-mf-id="'+esc(mf.id)+'"><div><b>覆写：'+esc(mf.name)+'</b><small>源地图：'+esc(mfDoc?.name||"未绑定")+' · 仅改本图框显隐</small></div><button type="button" data-mf-reset-ov="1">重置覆写</button></div>'):"";
 container.innerHTML=mfBanner+types.map(type=>{
  const items=targetLayers.filter(l=>category(l)===type);
  if(type==="graphics"&&!items.length)return "";
  const closed=folded.has(type);
  const header='<button type="button" class="gw-layer-category" data-layer-category="'+type+'" aria-expanded="'+(!closed)+'"><span class="gw-chevron">'+(closed?"▸":"▾")+'</span><b>'+titles[type]+'</b><small>'+items.length+'</small></button>';
   const allGroups=mf?[]:(window.GWDocuments?.groups||[]),groups=allGroups.filter(path=>{
    const key=path.join("/"),has=targetLayers.some(l=>groupPath(l)===key||groupPath(l).startsWith(key+"/"));
    return items.some(l=>groupPath(l)===key||groupPath(l).startsWith(key+"/"))||(!has&&type==="vector");
   });
   const emitted=new Set();
   function heading(path){
    const key=path.join("/");if(emitted.has(key))return "";emitted.add(key);
    const count=targetLayers.filter(l=>groupPath(l)===key||groupPath(l).startsWith(key+"/")).length;
    return '<button type="button" class="gw-layer-group" data-layer-group="'+esc(key)+'" data-layer-class="'+type+'" aria-label="选择分组 '+esc(key)+'" data-gw-tip-desc="单击选择完整分组；双击展开或折叠"><span aria-hidden="true">▦</span><b>'+esc(path.join(" / "))+'</b><small>'+count+'</small></button>';
   }
   function card(layer){
    const vector=type==="vector"||type==="graphics",count=layer.features?.length||0;
    const detail=type==="graphics"?"磁盘 · "+(Number.isFinite(layer.sourceCount)?layer.sourceCount.toLocaleString():"未知")+" 个图形":
     layer.nativeMvt?("WebGL 瓦片 · 源记录 "+(Number.isFinite(layer.sourceCount)?layer.sourceCount.toLocaleString():"未知")):
     type==="table"?("源记录 "+(Number.isFinite(layer.sourceCount)?layer.sourceCount.toLocaleString():count.toLocaleString())):
     layer.stream?("已显示 "+count.toLocaleString()+" / "+(Number.isFinite(layer.sourceCount)?layer.sourceCount.toLocaleString():"未知")):count.toLocaleString()+" 条";
    const more=type==="table"?"table-2":"maximize",path=groupPath(layer),checked=isLayerVisible(layer);
    const visControl=type==="table"
     ?'<span class="layer-table-badge" aria-hidden="true" data-gw-tip-desc="纯属性表（无地图几何）" style="display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;font-size:11px;color:var(--gw-muted,#64748b);flex:0 0 auto;">▦</span>'
     :'<input type="checkbox" class="layer-check" aria-label="图层显隐" '+(checked?'checked':'')+'>';
    const canExpandSym=vector&&hasSymbolSubtree(layer);
    if(canExpandSym&&layer.categorized?.items?.length&&!autoExpandedOnce.has(layer.id)){
     autoExpandedOnce.add(layer.id);
     expandedSymbols.add(layer.id);
    }
    const symOpen=canExpandSym&&expandedSymbols.has(layer.id);
    const symToggle=canExpandSym
     ?'<button type="button" class="gw-layer-sym-toggle'+(symOpen?' is-open':'')+'" data-sym-toggle="'+esc(layer.id)+'" aria-expanded="'+symOpen+'" aria-label="展开或折叠图层符号" data-gw-tip-desc="'+(symOpen?'折叠符号图例':'展开查看具体符号')+'">'+(symOpen?'▾':'▸')+'</button>'
     :(vector?'<span class="gw-layer-sym-spacer" aria-hidden="true"></span>':'');
    const symBadge=layer.categorized?.items?.length?' · '+layer.categorized.items.length+'类符号':'';
    const subTree=symOpen?renderSymbolSubtree(layer):'';
 return '<div class="layer-row'+(st.layer?.id===layer.id?' active':'')+(symOpen?' has-sym-open':'')+'" data-layer="'+esc(layer.id)+'" data-kind="'+esc(layer.kind)+'" data-layer-class="'+type+'" data-group-path="'+esc(path)+'" style="--layer-color:'+esc(layer.color||"#88a4ba")+'">'+
    symToggle+
    visControl+
    '<button type="button" class="gw-layer-grip" aria-label="拖动排序 '+esc(layer.name)+'" data-gw-tip-desc="拖动改变显示优先级，或用上下方向键">⠿</button>'+
    (vector?renderLayerRowSwatch(layer):'')+
    '<span class="layer-info"><b data-gw-tip-desc="'+esc(layer.name)+'">'+esc(layer.name)+'</b><small>'+detail+(type==="graphics"?"":" · "+(type==="raster"?"栅格":type==="table"?"属性表":layer.kind==="line"?"线":layer.kind==="point"?"点":"面"))+symBadge+'</small></span>'+
    '<button type="button" class="layer-more" aria-label="'+(type==="table"?"打开属性表":"缩放到图层")+'" data-gw-tip-desc="'+(type==="table"?"打开属性表":"缩放到图层")+'"><i data-icon="'+more+'"></i></button></div>'+subTree;
   }
   function children(parent){
    const key=parent.join("/");
    let html=items.filter(l=>groupPath(l)===key).map(card).join("");
    for(const path of groups.filter(p=>p.length===parent.length+1&&parent.every((v,i)=>p[i]===v)))html+=heading(path)+(foldedGroups.has(path.join('/'))?'':children(path));
    return html;
   }
   const cards=closed?"":children([]);
  return '<section class="gw-layer-section" data-group="'+type+'">'+header+cards+'</section>';
 }).join("");
 const resetBtn=container.querySelector("[data-mf-reset-ov]");
 if(resetBtn&&mf)resetBtn.addEventListener("click",e=>{e.stopPropagation();window.GWLayouts?.resetMapFrameLayerOverrides?.(mf.id);});
 const ico=window.GeoWorkspace?.iconify;
 if(ico)ico(container);
 else container.querySelectorAll('i[data-icon]').forEach(i=>{i.textContent=i.dataset.icon==="maximize"?"⤢":"▦";});
}
function updateCounts(){
 const st=S(),node=document.getElementById("layer-list");if(!st||!node)return;
 for(const layer of st.layers){
  if(!layer.stream||layer.kind==="table")continue;
  const row=[...node.querySelectorAll(".layer-row")].find(x=>x.dataset.layer===layer.id);
  const label=row?.querySelector(".layer-info small");if(!label)continue;
  const text="已显示 "+(layer.features?.length||0).toLocaleString()+" / "+
   (Number.isFinite(layer.sourceCount)?layer.sourceCount.toLocaleString():"未知")+
   " · "+(layer.kind==="line"?"线":layer.kind==="point"?"点":"面");
  if(label.textContent!==text)label.textContent=text;
 }
}
function wire(){
 const node=document.getElementById("layer-list");if(!node)return;
 // Capture category and grip clicks so the default active-layer click doesn't run.
 node.addEventListener("click",e=>{
  const symToggle=e.target.closest("[data-sym-toggle]");
  if(symToggle){e.preventDefault();e.stopImmediatePropagation();const lid=symToggle.dataset.symToggle;
   if(expandedSymbols.has(lid))expandedSymbols.delete(lid);else expandedSymbols.add(lid);render();return;}
  const symItem=e.target.closest("[data-sym-layer]");
  if(symItem){e.stopImmediatePropagation();const lid=symItem.dataset.symLayer;
   const st=S(),lyr=st?.layers?.find(x=>x.id===lid);
   if(lyr){st.layer=lyr;G()?.refresh?.();}
   if(e.target.closest(".gw-layer-sym-swatch,.gw-layer-sym-chip"))window.GWSymbolWorkbench?.open?.();
   return;}
  const head=e.target.closest("[data-layer-category]");
  if(head){e.stopImmediatePropagation();const key=head.dataset.layerCategory;
   if(folded.has(key))folded.delete(key);else folded.add(key);render();}
  if(e.target.closest(".gw-layer-grip"))e.stopImmediatePropagation();
 },true);
 node.addEventListener("click",e=>{
  const manage=e.target.closest("[data-marker-manage]");
  if(manage){e.preventDefault();e.stopPropagation();window.GWSystem?.markerManager?.();}
 });
 node.addEventListener("pointerdown",e=>{
  const grip=e.target.closest(".gw-layer-grip");
  if(!grip||e.button!==0)return;
  const row=grip.closest(".layer-row");
  if(!row)return;
  e.preventDefault();e.stopImmediatePropagation();
  moving={id:row.dataset.layer,target:null,type:row.dataset.layerClass,pointer:e.pointerId};
  row.classList.add("gw-dragging");grip.setPointerCapture(e.pointerId);
 },true);
 node.addEventListener("pointermove",e=>{
  if(!moving||moving.pointer!==e.pointerId)return;
  node.querySelectorAll(".gw-drop-target").forEach(x=>x.classList.remove("gw-drop-target"));
  const row=document.elementFromPoint(e.clientX,e.clientY)?.closest("#layer-list .layer-row");
  const valid=row&&row.dataset.layerClass===moving.type&&row.dataset.layer!==moving.id;
  moving.target=valid?row.dataset.layer:null;
  if(valid)row.classList.add("gw-drop-target");
 });
 const stop=e=>{
  if(!moving||moving.pointer!==e.pointerId)return;
  const {id,target}=moving;moving=null;
  node.querySelectorAll(".gw-dragging,.gw-drop-target").forEach(x=>x.classList.remove("gw-dragging","gw-drop-target"));
  if(e.type==="pointerup"&&target)move(id,target);
 };
 node.addEventListener("pointerup",stop);
 node.addEventListener("pointercancel",stop);
 node.addEventListener("keydown",e=>{
  const grip=e.target.closest(".gw-layer-grip");if(!grip||!["ArrowUp","ArrowDown"].includes(e.key))return;
  const row=grip.closest(".layer-row"),id=row.dataset.layer;e.preventDefault();
  shift(id,e.key==="ArrowUp"?-1:1);
  [...node.querySelectorAll(".layer-row")].find(n=>n.dataset.layer===id)?.querySelector(".gw-layer-grip")?.focus();
 });
}
document.addEventListener("contextmenu",e=>{
  const group=e.target.closest?.("#layer-list [data-layer-group]"),root=e.target.closest?.("#layer-list [data-layer-category]");
  if(!group&&!root)return;
  e.preventDefault();e.stopImmediatePropagation();
  if(group)window.GeoWorkspaceContext?.group?.((group.dataset.layerGroup||"").split("/").filter(Boolean),e);
  else window.GeoWorkspaceContext?.root?.(e);
 },true);
const observer=setInterval(()=>{if(document.getElementById("layer-list")){clearInterval(observer);wire();render();}},80);
window.GWLayerTree={render,updateCounts,category,drawOrder,move,shift,groupPath};
})();

/* ArcGIS Pro style Resource Catalog Tree (本机目录树 + 数据库 + 要素数据集 + 分类新建与导出) */
(()=>{
"use strict";
const root=document.getElementById("left-catalog"),G=()=>window.GeoWorkspace,sys=()=>window.GWSystem;
if(!root)return;

const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const api=(url,opts)=>sys().api(url,opts);
const toast=(msg,bad=false)=>G()?.toast?.(msg,bad);
const isDbPath=p=>/\.(gdb|mdb|gpkg|sqlite|db)$/i.test(String(p||""));
const dbExtOf=p=>String(p||"").split(".").pop().toLowerCase();

const ICONS={
 section:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2 6.5h12"/></svg>',
 drive:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="4.5" width="12" height="7" rx="1.5"/><circle cx="11.5" cy="8" r="0.9" fill="currentColor"/></svg>',
 folder:'<svg viewBox="0 0 16 16" fill="none" stroke="#d99226" stroke-width="1.5"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.5h4.6A1.5 1.5 0 0 1 14 6v6A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>',
 db:'<svg viewBox="0 0 16 16" fill="none" stroke="#1a6da8" stroke-width="1.5"><ellipse cx="8" cy="3.8" rx="5.2" ry="2"/><path d="M2.8 3.8v8.4c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2V3.8"/><path d="M2.8 8c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2"/></svg>',
 fd:'<svg viewBox="0 0 16 16" fill="none" stroke="#c87a12" stroke-width="1.5"><path d="M2.5 4.2h4.2l1.2 1.4h5.6v6.8h-11z"/><path d="M5 9.2h6M8 7.2v4"/></svg>',
 point:'<svg viewBox="0 0 16 16" fill="none"><circle cx="5" cy="6" r="2.2" fill="#2b8a3e"/><circle cx="11" cy="5.5" r="2" fill="#2b8a3e"/><circle cx="8" cy="11.2" r="2.2" fill="#2b8a3e"/></svg>',
 line:'<svg viewBox="0 0 16 16" fill="none" stroke="#1c7ed6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12L6 5.5l4 5 3.5-6"/></svg>',
 polygon:'<svg viewBox="0 0 16 16" fill="rgba(26,109,168,0.22)" stroke="#1a6da8" stroke-width="1.5"><polygon points="3,4 12.5,3 13.5,12 5,13 2.5,8.5"/></svg>',
 raster:'<svg viewBox="0 0 16 16" fill="none" stroke="#7950f2" stroke-width="1.3"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1.5"/><path d="M6 2.2v11.6M10 2.2v11.6M2.2 6h11.6M2.2 10h11.6"/></svg>',
 table:'<svg viewBox="0 0 16 16" fill="none" stroke="#495057" stroke-width="1.4"><rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.2"/><path d="M2.2 6h11.6M6.5 6v7.2"/></svg>',
 conn:'<svg viewBox="0 0 16 16" fill="none" stroke="#0ca678" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M2.8 8h10.4M8 2.5c1.8 2 1.8 9 0 11M8 2.5c-1.8 2-1.8 9 0 11"/></svg>',
};

function geomIcon(g){
 const s=String(g||"").toLowerCase();
 if(s.includes("point"))return ICONS.point;
 if(s.includes("line"))return ICONS.line;
 if(s.includes("poly"))return ICONS.polygon;
 if(s==="raster")return ICONS.raster;
 if(s==="none"||s==="table"||!s)return ICONS.table;
 return ICONS.polygon;
}
function geomToLayerKind(g){
 const s=String(g||"").toLowerCase();
 if(s.includes("point"))return "point";
 if(s.includes("line"))return "line";
 if(s.includes("poly"))return "polygon";
 if(s==="raster")return "raster";
 return "table";
}

root.innerHTML=
 '<div class="gw-cat-toolbar">'+
  '<div class="gw-cat-toolbar-row">'+
   '<input id="gw-cat-search" class="gw-cat-search" type="search" placeholder="筛选目录树中的文件夹/数据库/图层…" aria-label="筛选目录">'+
   '<button type="button" class="gw-cat-tbtn" id="gw-cat-new-btn" data-gw-tip-desc="新建本地数据库或矢量文件">＋ 新建</button>'+
   '<button type="button" class="gw-cat-tbtn" id="gw-cat-refresh-btn" data-gw-tip-desc="刷新目录树" aria-label="刷新目录树">↻</button>'+
  '</div>'+
  '<div class="gw-cat-toolbar-row">'+
   '<button type="button" class="gw-cat-tbtn" style="flex:1" data-command="adddata">添加数据</button>'+
   '<button type="button" class="gw-cat-tbtn" style="flex:1" data-command="gis.ref-map.g3-a2.item3">数据库</button>'+
   '<button type="button" class="gw-cat-tbtn" style="flex:1" data-command="gis.ref-map.g3-a2.item4">地图服务</button>'+
  '</div>'+
 '</div>'+
 '<div class="gw-cat-tree-wrap" id="gw-cat-tree" role="tree" aria-label="本机数据目录树"></div>'+
 '<div class="gw-cat-foot" id="gw-cat-foot">双击图层加载到地图 · 右击文件夹/数据库/数据集管理</div>';

const $=id=>root.querySelector("#"+id);
const treeEl=$("gw-cat-tree"),footEl=$("gw-cat-foot");

const expanded=new Set(["sec:computer","sec:favorites"]);
const childrenCache=new Map(); // key -> { loading, error, nodes: [...] }
const nodeRegistry=new Map();  // key -> node object
let workspacePath="",drivesList=[],connectionsList=[],selectedKey="",filterText="",activeMenu=null,booted=false;

function favorites(){
 try{const v=JSON.parse(localStorage.getItem("gw.catalog.folders.v1")||"[]");return Array.isArray(v)?v.filter(x=>typeof x==="string"&&x.length<=4096).slice(0,32):[];}catch(_){return [];}
}
function saveFavorites(list){
 try{localStorage.setItem("gw.catalog.folders.v1",JSON.stringify(list.slice(0,32)));}catch(_){}
}

function closeMenu(){if(activeMenu){activeMenu.remove();activeMenu=null;}}
document.addEventListener("pointerdown",e=>{if(activeMenu&&!activeMenu.contains(e.target))closeMenu();},true);
document.addEventListener("keydown",e=>{if(e.key==="Escape")closeMenu();},true);

async function loadBootstrap(){
 if(!G()?.state?.csrf)return;
 try{
  const [fsRes,connRes]=await Promise.all([
   api("/api/fs/list?path=").catch(()=>null),
   api("/api/layer-sources/catalog").catch(()=>({connections:[]})),
  ]);
  if(fsRes){
   workspacePath=fsRes.workspace||fsRes.path||"";
   drivesList=Array.isArray(fsRes.drives)?fsRes.drives:[];
   if(workspacePath&&!booted){
    expanded.add("dir:"+workspacePath);
    childrenCache.set("dir:"+workspacePath,{loading:false,error:"",nodes:mapFsItems(fsRes.items||[])});
   }
  }
  connectionsList=Array.isArray(connRes?.connections)?connRes.connections:[];
  booted=true;
  renderTree();
 }catch(err){
  footEl.textContent="目录初始化失败："+(err?.message||err);
 }
}

function mapFsItems(items){
 return (items||[]).map(it=>{
  const p=it.path||"";
  if(isDbPath(p)){
   return {key:"db:"+p,kind:"database",name:it.name,path:p,ext:dbExtOf(p),expandable:true,tag:dbExtOf(p).toUpperCase()};
  }
  if(it.folder){
   return {key:"dir:"+p,kind:"folder",name:it.name,path:p,expandable:true};
  }
  const type=it.type==="raster"?"raster":it.type==="table"?"table":"vector";
  return {key:"file:"+p,kind:"file",name:it.name,path:p,fileType:type,expandable:false,tag:p.split(".").pop().toUpperCase()};
 });
}

async function loadFolder(key,dirPath){
 childrenCache.set(key,{loading:true,error:"",nodes:[]});
 renderTree();
 try{
  const data=await api("/api/fs/list?path="+encodeURIComponent(dirPath));
  childrenCache.set(key,{loading:false,error:"",nodes:mapFsItems(data.items||[])});
 }catch(err){
  childrenCache.set(key,{loading:false,error:err?.message||"读取失败",nodes:[]});
 }
 renderTree();
}

async function loadDatabase(key,dbPath){
 childrenCache.set(key,{loading:true,error:"",nodes:[]});
 renderTree();
 try{
  const info=await api("/api/catalog/inspect-container?path="+encodeURIComponent(dbPath));
  const nodes=[];
  for(const fd of info.featureDatasets||[]){
   const fdKey="fd:"+dbPath+"::"+fd.name;
   const fdChildren=(fd.layers||[]).map(l=>({
    key:"lyr:"+dbPath+"::"+l.name,kind:"layer",name:l.name,path:dbPath,layer:l.name,
    featureDataset:fd.name,geometryType:l.geometryType,featureCount:l.featureCount,crs:l.crs,expandable:false,
   }));
   childrenCache.set(fdKey,{loading:false,error:"",nodes:fdChildren});
   nodes.push({
    key:fdKey,kind:"featureDataset",name:fd.name,path:dbPath,featureDataset:fd.name,
    crs:fd.crs||"",count:fdChildren.length,expandable:true,tag:"数据集",
   });
  }
  for(const l of info.layers||[]){
   nodes.push({
    key:"lyr:"+dbPath+"::"+l.name,kind:"layer",name:l.name,path:dbPath,layer:l.name,
    featureDataset:"",geometryType:l.geometryType,featureCount:l.featureCount,crs:l.crs,expandable:false,
   });
  }
  for(const t of info.tables||[]){
   nodes.push({
    key:"tbl:"+dbPath+"::"+t.name,kind:"table",name:t.name,path:dbPath,layer:t.name,
    featureDataset:"",geometryType:"None",featureCount:t.featureCount,crs:"",expandable:false,tag:"表",
   });
  }
  childrenCache.set(key,{loading:false,error:"",nodes,meta:info});
 }catch(err){
  childrenCache.set(key,{loading:false,error:err?.message||"容器读取失败",nodes:[]});
 }
 renderTree();
}

function refreshNode(node){
 if(!node)return loadBootstrap();
 if(node.kind==="folder"||node.kind==="drive"){
  expanded.add(node.key);
  return loadFolder(node.key,node.path);
 }
 if(node.kind==="database"){
  expanded.add(node.key);
  return loadDatabase(node.key,node.path);
 }
 if(node.kind==="featureDataset"){
  const dbKey="db:"+node.path;
  expanded.add(dbKey);expanded.add(node.key);
  return loadDatabase(dbKey,node.path);
 }
 return loadBootstrap();
}

function toggleNode(node){
 if(!node?.expandable)return;
 if(expanded.has(node.key)){
  expanded.delete(node.key);
  renderTree();
  return;
 }
 expanded.add(node.key);
 if(!childrenCache.has(node.key)){
  if(node.kind==="folder"||node.kind==="drive"){void loadFolder(node.key,node.path);return;}
  if(node.kind==="database"){void loadDatabase(node.key,node.path);return;}
 }
 renderTree();
}

async function addItemToMap(node){
 if(!window.GWDocuments?.activeId){toast("请先新建或激活地图文档",true);return;}
 try{
  if(node.kind==="file"){
   if(/\.(xlsx|txt|tsv)$/i.test(node.path||"")){toast("表格文件请使用「XY 表转点」加载或右键导出",true);return;}
   await sys().loadFiles([{path:node.path,layer:null}]);
  }else if(node.kind==="layer"||node.kind==="table"){
   await sys().loadFiles([{path:node.path,layer:node.layer}]);
  }else if(node.kind==="featureDataset"){
   const c=childrenCache.get(node.key);
   const list=(c?.nodes||[]).map(x=>({path:x.path,layer:x.layer}));
   if(!list.length){toast("该要素数据集为空",true);return;}
   await sys().loadFiles(list);
  }
 }catch(err){
  toast("添加到地图失败："+(err?.message||err),true);
 }
}

function nodeIcon(node){
 if(node.kind==="section")return ICONS.section;
 if(node.kind==="drive")return ICONS.drive;
 if(node.kind==="folder")return ICONS.folder;
 if(node.kind==="database")return ICONS.db;
 if(node.kind==="featureDataset")return ICONS.fd;
 if(node.kind==="connection")return ICONS.conn;
 if(node.kind==="table")return ICONS.table;
 if(node.kind==="layer")return geomIcon(node.geometryType);
 if(node.kind==="file"){
  if(node.fileType==="raster")return ICONS.raster;
  if(node.fileType==="table")return ICONS.table;
  return ICONS.polygon;
 }
 return ICONS.folder;
}

function renderNodeHtml(node,depth){
 nodeRegistry.set(node.key,node);
 const q=filterText.trim().toLowerCase();
 const isOpen=expanded.has(node.key);
 const cache=childrenCache.get(node.key);

 // If filtering and leaf doesn't match, hide it
 if(q&&!node.expandable&&!node.name.toLowerCase().includes(q))return "";

 let tagHtml="";
 if(node.kind==="database")tagHtml=`<span class="gw-cat-tag is-db">${esc(node.tag||"DB")}</span>`;
 else if(node.kind==="featureDataset")tagHtml=`<span class="gw-cat-tag is-fd">数据集 (${node.count||0})</span>`;
 else if(node.kind==="layer"&&Number.isFinite(node.featureCount))tagHtml=`<span class="gw-cat-tag">${node.featureCount}</span>`;
 else if(node.tag)tagHtml=`<span class="gw-cat-tag">${esc(node.tag)}</span>`;

 const titleAttr=node.path?(node.layer?`${node.path} | ${node.layer}`:node.path):node.name;
 let html=
  `<div class="gw-cat-node${node.kind==="section"?" is-section":""}${selectedKey===node.key?" is-selected":""}" `+
  `style="--depth:${depth}" data-cat-key="${esc(node.key)}" data-gw-tip-desc="${esc(titleAttr)}" role="treeitem" aria-expanded="${node.expandable?String(isOpen):"false"}">`+
  `<span class="gw-cat-arrow${node.expandable?(isOpen?" is-open":""):" is-leaf"}" data-cat-toggle="${esc(node.key)}">▸</span>`+
  `<span class="gw-cat-ico">${nodeIcon(node)}</span>`+
  `<span class="gw-cat-label">${esc(node.name)}</span>`+
  tagHtml+`</div>`;

 if(node.expandable&&isOpen){
  if(node.children){
   if(!node.children.length){
    html+=`<div class="gw-cat-msg" style="--depth:${depth+1}">${esc(node.emptyText||"（空）")}</div>`;
   }else{
    for(const child of node.children)html+=renderNodeHtml(child,depth+1);
   }
  }else if(cache?.loading){
   html+=`<div class="gw-cat-msg" style="--depth:${depth+1}">正在加载…</div>`;
  }else if(cache?.error){
   html+=`<div class="gw-cat-msg" style="--depth:${depth+1}">读取失败：${esc(cache.error)}</div>`;
  }else if(cache?.nodes){
   if(!cache.nodes.length){
    html+=`<div class="gw-cat-msg" style="--depth:${depth+1}">${node.kind==="database"?"（空数据库 · 右击新建要素数据集或图层）":node.kind==="featureDataset"?"（空要素数据集 · 右击新建要素类）":"（空目录）"}</div>`;
   }else{
    for(const child of cache.nodes)html+=renderNodeHtml(child,depth+1);
   }
  }
 }
 return html;
}

function renderTree(){
 nodeRegistry.clear();
 const favs=favorites();
 const favNodes=favs.map(p=>({
  key:"dir:"+p,kind:isDbPath(p)?"database":"folder",
  name:p.split(/[\\/]/).filter(Boolean).at(-1)||p,path:p,expandable:true,isFavorite:true,
  tag:isDbPath(p)?dbExtOf(p).toUpperCase():"",
 }));
 const computerChildren=[];
 if(workspacePath){
  computerChildren.push({key:"dir:"+workspacePath,kind:"folder",name:"工作区 (workspace)",path:workspacePath,expandable:true,tag:"默认"});
 }
 for(const drv of drivesList){
  computerChildren.push({key:"dir:"+drv,kind:"drive",name:drv,path:drv,expandable:true});
 }
 const dbConns=connectionsList.filter(c=>c.type==="database").map(c=>({
  key:"conn:"+c.id,kind:"connection",name:c.name,connId:c.id,tag:c.platform||"DB",expandable:false,
 }));
 const svcConns=connectionsList.filter(c=>c.type!=="database").map(c=>({
  key:"conn:"+c.id,kind:"connection",name:c.name,connId:c.id,tag:(c.type||"SVC").toUpperCase(),expandable:false,
 }));

 const roots=[
  {key:"sec:favorites",kind:"section",name:"收藏夹",expandable:true,children:favNodes,emptyText:"右击任意文件夹或数据库可加入收藏"},
  {key:"sec:computer",kind:"section",name:"本机目录",expandable:true,children:computerChildren,emptyText:"正在读取磁盘…"},
  {key:"sec:dbconn",kind:"section",name:"数据库连接",expandable:true,children:dbConns,emptyText:"暂无已保存数据库连接"},
  {key:"sec:svcconn",kind:"section",name:"GIS 服务连接",expandable:true,children:svcConns,emptyText:"暂无已保存服务连接"},
 ];
 treeEl.innerHTML=roots.map(r=>renderNodeHtml(r,0)).join("");
}

/* ─── Rich ArcGIS Pro / ztgeo_desktop Context Menu Builder ─── */
function buildMenuItems(node){
 const items=[];
 const sep={sep:true};
 const dce=window.GWDataCreateExport;
 const favList=favorites();
 const isFav=Boolean(node.path&&favList.includes(node.path));

 const copyPath=()=>{
  if(!node.path)return;
  const full=node.layer?`${node.path}\\${node.layer}`:node.path;
  if(sys()?.copyText)sys().copyText(full);
  else navigator.clipboard?.writeText?.(full).then(()=>toast("已复制路径"));
 };
 const reveal=()=>{
  if(!node.path)return;
  api("/api/fs/reveal",{method:"POST",data:{path:node.path,action:"folder"}}).catch(e=>toast(e.message,true));
 };
 const toggleFav=()=>{
  if(!node.path)return;
  const list=favorites();
  const idx=list.indexOf(node.path);
  if(idx>=0){list.splice(idx,1);toast("已从收藏夹移除");}
  else{list.unshift(node.path);toast("已添加到收藏夹");}
  saveFavorites(list);
  renderTree();
 };
 const confirmDelete=(label,payload,parentRefreshPath)=>{
  if(window.GWDocuments?.isSourceInUse?.(payload?.path,payload?.layer||"")){
   toast(payload?.layer
    ?`表/图层「${payload.layer}」正在地图中使用，请先从图层树移除后再删除`
    :`「${label}」中仍有图层正在地图中使用，请先从图层树移除后再删除`,true);
   return;
  }
  G().showConfirm("确认删除",`确定永久删除「${label}」吗？此操作不可撤销。`,async()=>{
   try{
    await api("/api/fs/delete",{method:"POST",data:payload});
    toast("已删除："+label);
    if(parentRefreshPath){
     const dbKey="db:"+parentRefreshPath,dirKey="dir:"+parentRefreshPath;
     if(childrenCache.has(dbKey))await loadDatabase(dbKey,parentRefreshPath);
     else if(childrenCache.has(dirKey))await loadFolder(dirKey,parentRefreshPath);
     else await loadBootstrap();
    }else await loadBootstrap();
   }catch(err){toast("删除失败："+(err?.message||err),true);}
  });
 };

 if(node.kind==="folder"||node.kind==="drive"){
  items.push({
   label:"新建",
   submenu:[
    {label:"文件夹…",run:()=>dce?.openCreateFolder?.({parentPath:node.path,onCreated:()=>refreshNode(node)})},
    {group:"ArcGIS 地理数据库（空库）"},
    {label:"文件地理数据库 (.gdb)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"gdb",onCreated:()=>refreshNode(node)})},
    {label:"个人地理数据库 (.mdb)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"mdb",onCreated:()=>refreshNode(node)})},
    {group:"矢量与表格文件"},
    {label:"GeoPackage (.gpkg)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"gpkg",onCreated:()=>refreshNode(node)})},
    {label:"Shapefile (.shp)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"shp",onCreated:()=>refreshNode(node)})},
    {label:"GeoJSON (.geojson)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"geojson",onCreated:()=>refreshNode(node)})},
    {label:"国标 VCT (.vct)…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"vct",onCreated:()=>refreshNode(node)})},
    {label:"Excel / CSV 表格…",run:()=>dce?.openCreate?.({folderPath:node.path,defaultFormat:"xlsx",onCreated:()=>refreshNode(node)})},
   ],
  });
  items.push(sep,{label:"刷新",run:()=>refreshNode(node)});
  if(node.kind==="folder"){
   items.push({label:isFav?"从收藏夹移除":"添加到收藏夹",run:toggleFav});
  }
  items.push(sep,{label:"复制路径",run:copyPath},{label:"在文件资源管理器中显示",run:reveal});
  if(node.kind==="folder"&&node.path!==workspacePath){
   const parentDir=node.path.replace(/[\\/][^\\/]+$/,"");
   items.push(sep,{label:"删除文件夹",danger:true,run:()=>confirmDelete(node.name,{path:node.path},parentDir)});
  }
  return items;
 }

 if(node.kind==="database"){
  const supportsFd=["gdb","mdb"].includes(node.ext);
  const newSub=[];
  if(supportsFd){
   newSub.push({label:"要素数据集 (Feature Dataset)…",run:()=>dce?.openCreateFeatureDataset?.({databasePath:node.path,onCreated:()=>refreshNode(node)})});
  }
  newSub.push(
   {group:"按几何分类新建图层"},
   {label:"点要素类 (Point)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"Point",onCreated:()=>refreshNode(node)})},
   {label:"线要素类 (LineString)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"LineString",onCreated:()=>refreshNode(node)})},
   {label:"面要素类 (Polygon)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"Polygon",onCreated:()=>refreshNode(node)})},
   {label:"多点要素类 (MultiPoint)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"MultiPoint",onCreated:()=>refreshNode(node)})},
   {label:"多线要素类 (MultiLineString)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"MultiLineString",onCreated:()=>refreshNode(node)})},
   {label:"多面要素类 (MultiPolygon)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"MultiPolygon",onCreated:()=>refreshNode(node)})},
   {group:"非空间表"},
   {label:"独立属性表 (Table)…",run:()=>dce?.openCreate?.({databasePath:node.path,geometryType:"None",onCreated:()=>refreshNode(node)})}
  );
  items.push({label:"新建",submenu:newSub});
  items.push(sep,{label:"刷新",run:()=>refreshNode(node)},{label:isFav?"从收藏夹移除":"添加到收藏夹",run:toggleFav});
  items.push(sep,{label:"复制路径",run:copyPath},{label:"在文件资源管理器中显示",run:reveal});
  const parentDir=node.path.replace(/[\\/][^\\/]+$/,"");
  items.push(sep,{label:"删除数据库",danger:true,run:()=>confirmDelete(node.name,{path:node.path},parentDir)});
  return items;
 }

 if(node.kind==="featureDataset"){
  items.push({
   label:"新建要素类",
   submenu:[
    {group:"在数据集「"+node.name+"」内创建"},
    {label:"点要素类 (Point)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"Point",onCreated:()=>refreshNode(node)})},
    {label:"线要素类 (LineString)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"LineString",onCreated:()=>refreshNode(node)})},
    {label:"面要素类 (Polygon)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"Polygon",onCreated:()=>refreshNode(node)})},
    {label:"多点要素类 (MultiPoint)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"MultiPoint",onCreated:()=>refreshNode(node)})},
    {label:"多线要素类 (MultiLineString)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"MultiLineString",onCreated:()=>refreshNode(node)})},
    {label:"多面要素类 (MultiPolygon)…",run:()=>dce?.openCreate?.({databasePath:node.path,featureDataset:node.name,crs:node.crs||"EPSG:4490",geometryType:"MultiPolygon",onCreated:()=>refreshNode(node)})},
   ],
  });
  items.push({label:"全部添加到当前地图",run:()=>addItemToMap(node)});
  items.push(sep,{label:"刷新",run:()=>refreshNode(node)});
  items.push(sep,{label:"删除空要素数据集",danger:true,run:()=>confirmDelete(node.name,{path:node.path,featureDataset:node.name},node.path)});
  return items;
 }

 if(node.kind==="layer"||node.kind==="table"||node.kind==="file"){
  const exportTarget={
   name:node.name,
   sourcePath:node.path,
   sourceLayer:node.layer||"",
   kind:node.kind==="file"?(node.fileType==="raster"?"raster":node.fileType==="table"?"table":"polygon"):geomToLayerKind(node.geometryType),
  };
  items.push({label:"添加到当前地图",run:()=>addItemToMap(node)});
  items.push(sep,{
   label:"导出",
   submenu:[
    {label:"导出数据（全部格式 / GDB / MDB）…",run:()=>dce?.openExport?.(exportTarget)},
    {group:"快捷导出"},
    {label:"导出至 ArcGIS GDB (.gdb)…",run:()=>dce?.openExport?.(exportTarget,{defaultFormat:"gdb"})},
    {label:"导出至 ArcGIS MDB (.mdb)…",run:()=>dce?.openExport?.(exportTarget,{defaultFormat:"mdb"})},
    {label:"导出为 Shapefile (.shp)…",run:()=>dce?.openExport?.(exportTarget,{defaultFormat:"shp"})},
    {label:"导出为 GeoJSON (.geojson)…",run:()=>dce?.openExport?.(exportTarget,{defaultFormat:"geojson"})},
    {label:"导出为 GeoPackage (.gpkg)…",run:()=>dce?.openExport?.(exportTarget,{defaultFormat:"gpkg"})},
   ],
  });
  items.push(sep,{label:"复制路径",run:copyPath});
  if(node.kind==="file"){
   items.push({label:"在文件资源管理器中显示",run:reveal});
   const parentDir=node.path.replace(/[\\/][^\\/]+$/,"");
   items.push(sep,{label:"删除文件",danger:true,run:()=>confirmDelete(node.name,{path:node.path},parentDir)});
  }else{
   items.push(sep,{label:"从数据库删除",danger:true,run:()=>confirmDelete(node.name,{path:node.path,layer:node.layer},node.path)});
  }
  return items;
 }

 if(node.kind==="connection"){
  items.push({label:"浏览连接内容",run:()=>sys().browseSavedConnection(node.connId)});
  return items;
 }
 return items;
}

function showContextMenu(node,e){
 closeMenu();
 const items=buildMenuItems(node);
 if(!items.length)return;
 const menu=document.createElement("div");
 menu.className="gw-cat-menu";
 menu.setAttribute("role","menu");
 const head=document.createElement("div");
 head.className="gw-cat-menu-head";
 head.textContent=node.name;
 menu.append(head);

 for(const it of items){
  if(it.sep){
   const s=document.createElement("div");s.className="gw-cat-menu-sep";menu.append(s);continue;
  }
  if(it.submenu){
   const wrap=document.createElement("div");wrap.className="gw-cat-submenu-wrap";
   const btn=document.createElement("button");btn.type="button";btn.className="gw-cat-menu-item";
   btn.innerHTML=`<span>${esc(it.label)}</span><span>▸</span>`;
   const sub=document.createElement("div");sub.className="gw-cat-submenu";
   for(const ch of it.submenu){
    if(ch.group){
     const g=document.createElement("div");g.className="gw-cat-submenu-group";g.textContent=ch.group;sub.append(g);continue;
    }
    const sb=document.createElement("button");sb.type="button";sb.className="gw-cat-menu-item";
    sb.textContent=ch.label;
    sb.onclick=()=>{closeMenu();ch.run?.();};
    sub.append(sb);
   }
   wrap.append(btn,sub);
   menu.append(wrap);
  }else{
   const btn=document.createElement("button");btn.type="button";
   btn.className="gw-cat-menu-item"+(it.danger?" is-danger":"");
   btn.textContent=it.label;
   btn.onclick=()=>{closeMenu();it.run?.();};
   menu.append(btn);
  }
 }
 document.body.append(menu);
 const rect=menu.getBoundingClientRect();
 const left=Math.max(6,Math.min(window.innerWidth-rect.width-12,e.clientX));
 const top=Math.max(6,Math.min(window.innerHeight-rect.height-12,e.clientY));
 menu.style.left=left+"px";menu.style.top=top+"px";
 activeMenu=menu;
}

treeEl.addEventListener("click",e=>{
 const row=e.target.closest("[data-cat-key]");if(!row)return;
 const node=nodeRegistry.get(row.dataset.catKey);if(!node)return;
 selectedKey=node.key;
 if(node.path)footEl.textContent=node.layer?`${node.path} | ${node.layer}`:node.path;
 if(node.kind==="connection"){void sys().browseSavedConnection(node.connId);return;}
 if(e.target.closest("[data-cat-toggle]")||node.expandable){toggleNode(node);return;}
 renderTree();
});
treeEl.addEventListener("dblclick",e=>{
 const row=e.target.closest("[data-cat-key]");if(!row)return;
 const node=nodeRegistry.get(row.dataset.catKey);if(!node)return;
 if(node.kind==="file"||node.kind==="layer"||node.kind==="table")void addItemToMap(node);
});
treeEl.addEventListener("contextmenu",e=>{
 const row=e.target.closest("[data-cat-key]");if(!row)return;
 const node=nodeRegistry.get(row.dataset.catKey);if(!node)return;
 e.preventDefault();e.stopPropagation();
 selectedKey=node.key;renderTree();
 showContextMenu(node,e);
});

$("gw-cat-search").addEventListener("input",e=>{filterText=e.target.value;renderTree();});
$("gw-cat-new-btn").addEventListener("click",()=>window.GWDataCreateExport?.openCreate?.({folderPath:workspacePath,onCreated:()=>loadBootstrap()}));
$("gw-cat-refresh-btn").addEventListener("click",()=>{
 childrenCache.clear();
 void loadBootstrap();
});
document.querySelector('[data-lefttab="catalog"]')?.addEventListener("click",()=>{if(!booted)void loadBootstrap();});
window.addEventListener("gw-source-connections-changed",()=>{if(!root.hidden)void loadBootstrap();});
window.addEventListener("gw-catalog-changed",e=>{
 // Refresh currently expanded folders/databases in-place WITHOUT collapsing the tree!
 if(!booted)return;
 const tasks=[];
 for(const k of expanded){
  if(k.startsWith("dir:"))tasks.push(loadFolder(k,k.slice(4)));
  else if(k.startsWith("db:"))tasks.push(loadDatabase(k,k.slice(3)));
 }
 if(!tasks.length)void loadBootstrap();
});
G()?.onLogin?.(()=>{booted=false;childrenCache.clear();void loadBootstrap();});
window.GWUI?.bind?.(root);
})();
