/* B07 offline Chinese map labels, bounded viewport sampling and collision placement.
 * Glyphs are rendered by the existing WebView2 OS font stack: no CDN/glyph request.
 * All original GDB reads are performed via the existing read-only MVT worker. */
(()=>{
"use strict";
const RE_COLOR=/^#[0-9a-f]{6}$/i;
function text(s,n=128){
 if(typeof s!=="string"||s.length>n||/[\u0000-\u001f\u007f]/.test(s))throw Error("标注文字或字段无效");
 return s;
}
function normalize(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("标注配置无效");
 const enabled=raw.enabled===true;
 const field=text(raw.field||"");
 if(enabled&&!field)throw Error("必须选择标注字段");
 const color=raw.color||"#2d3748",halo=raw.halo||"#ffffff";
 if(!RE_COLOR.test(color)||!RE_COLOR.test(halo))throw Error("标注颜色无效");
 const size=raw.size??12,width=raw.haloWidth??1;
 if(typeof size!=="number"||size<9||size>28||!Number.isFinite(size)||
    typeof width!=="number"||width<0||width>5||!Number.isFinite(width))
  throw Error("标注字体大小或描边无效");
 const minZoom=raw.minZoom??9,maxZoom=raw.maxZoom??22;
 if(typeof minZoom!=="number"||typeof maxZoom!=="number"||minZoom<0||maxZoom>22||
    minZoom>maxZoom)throw Error("标注比例尺无效");
 const placement=raw.placement||"auto",font=raw.font||"sans";
 if(!["auto","point","line","polygon"].includes(placement)||!["sans","serif","mono"].includes(font))
  throw Error("标注字体或位置类型无效");
 const priority=raw.priority??5;
 if(!Number.isInteger(priority)||priority<0||priority>10)throw Error("标注优先级无效");
 const prefix=text(raw.prefix||"",32),suffix=text(raw.suffix||"",32);
 const rotation=raw.rotation??0,offsetX=raw.offsetX??0,offsetY=raw.offsetY??0;
 if(typeof rotation!=="number"||!Number.isFinite(rotation)||Math.abs(rotation)>180||
    typeof offsetX!=="number"||!Number.isFinite(offsetX)||Math.abs(offsetX)>64||
    typeof offsetY!=="number"||!Number.isFinite(offsetY)||Math.abs(offsetY)>64)
  throw Error("标注旋转或像素偏移越界");
 const expression=text(raw.expression||"",200);
 const fields=raw.fields===undefined?null:normalizeFields(raw.fields,field);
 if(fields&&fields.length>1)compileMultiExpression(expression,fields);
 else compileExpression(expression,field);
 const classes=raw.classes||[];
 if(!Array.isArray(classes)||classes.length>8)throw Error("标注分类最多8类");
 const seen=new Set();
 const classData=classes.map(row=>{
  const value=text(row?.value??""),valueColor=row?.color;
  if(seen.has(value)||!RE_COLOR.test(valueColor||""))throw Error("分类标注无效");
  seen.add(value);return {value,color:valueColor.toLowerCase()};
 });
 return {enabled,field,color:color.toLowerCase(),halo:halo.toLowerCase(),
  size,haloWidth:width,minZoom,maxZoom,placement,font,priority,prefix,suffix,
  rotation,offsetX,offsetY,expression,classes:classData,
  ...(fields?{fields}: {})};
}
/* Small, bounded, single-field QGIS-style expression subset.
 * No eval, dynamic JS, arbitrary columns or regex replacement.
 * Native MVT tokens carry exactly one selected __gw_label attribute. */

/* Explicit 2–3-field expression grammar. This is a bounded display-only
 * subset, not JavaScript/QGIS eval. No nested calls, SQL or unknown columns. */
function normalizeFields(fields,primary){
 if(!Array.isArray(fields)||fields.length<1||fields.length>3||
    fields[0]!==primary)throw Error("标注字段必须以主字段开始，最多3个");
 const seen=new Set();
 for(const f of fields){
  text(f,128);
  if(!f||f!==f.trim()||/["\\]/.test(f)||seen.has(f))
   throw Error("标注字段无效、重复或包含不允许的字符");
  seen.add(f);
 }
 return fields.slice();
}
function compileMultiExpression(expression,fields){
 const refFields=normalizeFields(fields,fields[0]);
 if(refFields.length<2)throw Error("多字段表达式至少选择两个字段");
 const expr=text(expression||"",200).trim();
 const fn=/^(concat|coalesce)\s*\(([\s\S]*)\)$/i.exec(expr);
 if(!fn)throw Error("多字段只支持 concat 和 coalesce 的平坦表达式");
 const mode=fn[1].toLowerCase(),source=fn[2],parts=[];
 const token=/\s*("(?:[^"\\\u0000-\u001f\u007f]+)"|'(?:[^']|'')*')\s*(,|$)/gy;
 let offset=0;
 while(offset<source.length){
  token.lastIndex=offset;
  const m=token.exec(source);
  if(!m||m.index!==offset)throw Error("多字段表达式含非法标记或嵌套函数");
  const raw=m[1];
  if(raw[0]==='"'){
   const name=raw.slice(1,-1);
   if(!refFields.includes(name))throw Error("多字段表达式引用了未选定字段");
   parts.push({field:name});
  }else{
   const literal=raw.slice(1,-1).replace(/''/g,"'");
   if([...literal].length>32)throw Error("表达式文字常量最多32字符");
   parts.push({literal});
  }
  offset=token.lastIndex;
  if(m[2]===""&&offset!==source.length)throw Error("多字段表达式参数列表不完整");
  if(m[2]===","&&offset===source.length)throw Error("多字段表达式不能以逗号结尾");
 }
 if(parts.length<2||parts.length>(mode==="concat"?6:3))
  throw Error("多字段表达式参数数量超出限制");
 const used=new Set(parts.filter(x=>x.field).map(x=>x.field));
 if(used.size<2||used.size!==refFields.length)
  throw Error("多字段表达式应引用所有选定字段且不少于两个");
 return values=>{
  const items=parts.map(p=>Object.hasOwn(p,"literal")?p.literal:values?.[p.field]);
  if(mode==="concat")return items.some(v=>v===null||v===undefined)?"":items.map(String).join("");
  return items.find(v=>v!==null&&v!==undefined&&v!=="")??"";
 };
}
const compiledExpressions=new Map();
function compileExpression(expression,field){
 const expr=text(expression||"",200),name=text(field||"",128);
 if(!expr)return value=>value;
 if(!name||/["\\]/.test(name))throw Error("表达式字段名称不支持引号或反斜线");
 const ref='"'+name+'"';
 const safeRef=ref.replace(/[^a-zA-Z0-9]/g,"\\$&");
 const literal="'(?:[^']|'')*'";
 const pattern=s=>new RegExp("^\\s*"+s+"\\s*$","i");
 const decode=s=>{
  const value=s.slice(1,-1).replace(/''/g,"'");
  if([...value].length>32)throw Error("表达式字符串常量不能超过32字");
  return value;
 };
 if(pattern(safeRef).test(expr))return value=>value;
 let m=expr.match(pattern("(upper|lower|trim)\\s*\\(\\s*"+safeRef+"\\s*\\)"));
 if(m){
  const f=m[1].toLowerCase();
  return value=>value==null?null:f==="upper"?String(value).toUpperCase():
   f==="lower"?String(value).toLowerCase():String(value).trim();
 }
 m=expr.match(pattern("substr\\s*\\(\\s*"+safeRef+"\\s*,\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*\\)"));
 if(m){
  const start=Number(m[1]),len=Number(m[2]);
  if(start<1||start>96||len<1||len>96)throw Error("substr起点/长度必须为1～96");
  return value=>value==null?null:Array.from(String(value)).slice(start-1,start-1+len).join("");
 }
 m=expr.match(pattern("coalesce\\s*\\(\\s*"+safeRef+"\\s*,\\s*("+literal+")\\s*\\)"));
 if(m){
  const fallback=decode(m[1]);
  return value=>value===null||value===undefined||value===""?fallback:value;
 }
 m=expr.match(pattern("concat\\s*\\(\\s*("+literal+")\\s*,\\s*"+safeRef+"\\s*,\\s*("+literal+")\\s*\\)"));
 if(m){
  const prefix=decode(m[1]),suffix=decode(m[2]);
  return value=>value==null?null:prefix+String(value)+suffix;
 }
 m=expr.match(pattern("replace\\s*\\(\\s*"+safeRef+"\\s*,\\s*("+literal+")\\s*,\\s*("+literal+")\\s*\\)"));
 if(m){
  const find=decode(m[1]),replacement=decode(m[2]);
  if(!find)throw Error("replace查找内容不能为空");
  return value=>value==null?null:String(value).split(find).join(replacement);
 }
 throw Error("仅支持单字段、upper/lower/trim、substr、coalesce、concat、replace表达式");
}
function expressionEvaluator(expression,field){
 const key=field+"|"+(expression||"");
 if(compiledExpressions.has(key))return compiledExpressions.get(key);
 const fn=compileExpression(expression,field);
 if(compiledExpressions.size>=64)compiledExpressions.clear();
 compiledExpressions.set(key,fn);
 return fn;
}
function sourceField(feature,config,native){
 const value=native?feature?.properties?.__gw_label:feature?.properties?.[config.field];
 let result;
 if(Array.isArray(config.fields)&&config.fields.length>1){
  const names=normalizeFields(config.fields,config.field),values={};
  names.forEach((f,i)=>{values[f]=native?
    feature?.properties?.[i===0?"__gw_label":"__gw_label_"+i]:
    feature?.properties?.[f];});
  result=compileMultiExpression(config.expression,names)(values);
 }else result=expressionEvaluator(config.expression||"",config.field)(value);
 if(result===undefined||result===null)return "";
 let label=String(result).replace(/[\r\n\t\u0000-\u001f\u007f]/g," ");
 if(!label.trim())return "";
 if([...label].length>96)label=Array.from(label).slice(0,96).join("");
 return config.prefix+label+config.suffix;
}
function classColor(config,feature,native){
 const raw=native?feature?.properties?.__gw_label:feature?.properties?.[config.field];
 const key=raw===undefined||raw===null?"":String(raw);
 return config.classes.find(x=>x.value===key)?.color||config.color;
}
/* B07 geometry-aware offline label anchors, evaluated on bounded visible MVT
 * geometries. No original GDB scan; polygon candidates must be inside the
 * exterior ring and outside its holes. */
function validCoordinate(p){return Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1]);}
function ringPoints(input){
 if(!Array.isArray(input))return [];
 const count=Math.min(input.length,512);
 if(input.length<=512)return input.filter(validCoordinate);
 const step=Math.max(1,Math.ceil(input.length/count));
 const out=[];for(let i=0;i<input.length;i+=step)if(validCoordinate(input[i]))out.push(input[i]);
 return out;
}
function ringArea(ring){
 let sum=0;for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length];sum+=a[0]*b[1]-b[0]*a[1];
 }return sum/2;
}
function pointInRing(p,ring){
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const a=ring[i],b=ring[j];
  if((a[1]>p[1])!==(b[1]>p[1])&&
   p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
 }return inside;
}
function polygonRepresentative(coords){
 const parts=Array.isArray(coords)?coords:[];
 if(!parts.length)return null;
 const candidates=parts.slice(0,16).map(poly=>{
  const rings=(Array.isArray(poly)?poly:[]).slice(0,8).map(ringPoints).filter(r=>r.length>=3);
  return {rings,area:Math.abs(ringArea(rings[0]||[]))};
 }).filter(p=>p.rings.length);
 candidates.sort((a,b)=>b.area-a.area);
 for(const {rings} of candidates){
  const outer=rings[0],xs=outer.map(x=>x[0]),ys=outer.map(x=>x[1]);
  const xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);
  if(xmax<=xmin||ymax<=ymin)continue;
  const inside=p=>pointInRing(p,outer)&&!rings.slice(1).some(r=>pointInRing(p,r));
  let signed=0,sx=0,sy=0;
  for(let i=0;i<outer.length;i++){
   const a=outer[i],b=outer[(i+1)%outer.length],v=a[0]*b[1]-b[0]*a[1];
   signed+=v;sx+=(a[0]+b[0])*v;sy+=(a[1]+b[1])*v;
  }
  if(Math.abs(signed)>1e-15){
   const center=[sx/(3*signed),sy/(3*signed)];
   if(inside(center))return center;
  }
  const score=p=>{
   let nearest=Infinity;
   for(const ring of rings)for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];
    const vx=b[0]-a[0],vy=b[1]-a[1];
    const t=Math.max(0,Math.min(1,
      ((p[0]-a[0])*vx+(p[1]-a[1])*vy)/(vx*vx+vy*vy||1)));
    const dx=p[0]-(a[0]+t*vx),dy=p[1]-(a[1]+t*vy);
    nearest=Math.min(nearest,dx*dx+dy*dy);
   }
   return nearest;
  };
  let best=null,bestScore=-1;
  // Grid cap 7×7×8 rings×512 vertices and 250 labels per refresh.
  for(let y=1;y<=7;y++)for(let x=1;x<=7;x++){
   const p=[xmin+(xmax-xmin)*x/8,ymin+(ymax-ymin)*y/8];
   if(!inside(p))continue;
   const d=score(p);if(d>bestScore){best=p;bestScore=d;}
  }
  if(best)return best;
  // Very thin parcels may miss the grid; use a known interior edge midpoint
  // nudged toward a valid interior cell only if actually inside.
  for(let i=1;i<outer.length;i++){
   const p=[(outer[0][0]+outer[i][0])/2,(outer[0][1]+outer[i][1])/2];
   if(inside(p))return p;
  }
 }
 return null;
}
function position(feature,map,cell){
 const g=feature?.geometry,raw=g?.coordinates;
 const fallback=()=>cell&&cell.length===2?{x:cell[0],y:cell[1]}:null;
 if(!Array.isArray(raw)||!g?.type||typeof map?.project!=="function")return fallback();
 const project=p=>{
  if(!validCoordinate(p))return null;
  const v=map.project({lng:p[0],lat:p[1]});
  return Number.isFinite(v?.x)&&Number.isFinite(v?.y)?{x:v.x,y:v.y}:null;
 };
 if(g.type==="Point")return project(raw)||fallback();
 if(g.type==="MultiPoint")return project(raw.find(validCoordinate))||fallback();
 if(g.type==="Polygon"||g.type==="MultiPolygon"){
  const parts=g.type==="Polygon"?[raw]:raw;
  const anchor=polygonRepresentative(parts);
  return anchor?project(anchor)||fallback():fallback();
 }
 if(g.type==="LineString"||g.type==="MultiLineString"){
  const lines=g.type==="LineString"?[raw]:raw;
  let best=null,longest=0;
  for(const line of lines.slice(0,12)){
   if(!Array.isArray(line))continue;
   const pts=ringPoints(line);
   for(let i=1;i<pts.length;i++){
    const a=project(pts[i-1]),b=project(pts[i]);
    if(!a||!b)continue;
    const dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;
    if(len<=longest)continue;
    longest=len;
    let angle=Math.atan2(dy,dx)*180/Math.PI;
    if(angle>90)angle-=180;
    if(angle< -90)angle+=180;
    best={x:(a.x+b.x)/2,y:(a.y+b.y)/2,angle};
   }
  }
  return best||fallback();
 }
 return fallback();
}
function collide(rect,placed){
 for(const b of placed){
  if(rect.left<b.right+6&&rect.right+6>b.left&&rect.top<b.bottom+4&&rect.bottom+4>b.top)return true;
 }
 return false;
}
function sampleFeatures(raw,renderer,w,h,native){
 const ids=[renderer.id+"-fill",renderer.id+"-line",renderer.id+"-circle",renderer.id+"-marker"].filter(x=>raw.getLayer?.(x));
 if(!ids.length)return [];
 const found=[],seen=new Set();
 const cols=8,rows=6,limit=250;
 for(let y=0;y<rows;y++){
  for(let x=0;x<cols;x++){
   const px=(x+.5)*w/cols,py=(y+.5)*h/rows;
   const a=[Math.max(0,px-w/cols/2),Math.max(0,py-h/rows/2)];
   const b=[Math.min(w,px+w/cols/2),Math.min(h,py+h/rows/2)];
   const hits=raw.queryRenderedFeatures?.([a,b],{layers:ids})||[];
   for(const feature of hits.slice(0,8)){
    const fid=feature.id??feature.properties?.fid??feature.properties?.FID;
    const k=String(fid??feature.properties?.__gw_label??JSON.stringify(feature.properties||{}));
    if(seen.has(k))continue;
    seen.add(k);found.push({feature,cell:[px,py],native});
    if(found.length>=limit)return found;
   }
  }
 }
 return found;
}
let host=null,activeRaw=null,raf=0,last=0,pendingTimer=0,listeners=[];
const systemFont={sans:'"Microsoft YaHei UI","Microsoft YaHei","Noto Sans CJK SC",sans-serif',
 serif:'"SimSun","Noto Serif CJK SC",serif',mono:'"Consolas","Microsoft YaHei",monospace'};
function refresh(){
 const st=window.GeoWorkspace?.state,raw=st?.map?.raw;
 if(!raw||typeof raw.getContainer!=="function"||typeof raw.queryRenderedFeatures!=="function")return;
 const root=raw.getContainer();
 if(!root)return;
 if(activeRaw!==raw){
  for(const [event,fn] of listeners)activeRaw?.off?.(event,fn);
  listeners=[];host?.remove?.();host=null;activeRaw=raw;
   const hideForMove=()=>{if(host)host.style.visibility="hidden";};
   raw.on?.("movestart",hideForMove);listeners.push(["movestart",hideForMove]);
  for(const ev of ["moveend","zoomend","idle","sourcedata"]){
   const fn=()=>schedule();
   raw.on?.(ev,fn);listeners.push([ev,fn]);
  }
 }
 if(!host||!host.isConnected){
  host=document.createElement("div");
  host.id="gw-b07-offline-labels";
  host.setAttribute("aria-hidden","true");
  host.style.cssText="position:absolute;inset:0;z-index:3;pointer-events:none;overflow:hidden;";
  root.append(host);
 }
  host.style.visibility="visible";
 host.replaceChildren();
 const zoom=raw.getZoom?.()??0;
 if(!Number.isFinite(zoom))return;
 const canvas=raw.getCanvas?.(),w=canvas?.clientWidth||root.clientWidth||0,h=canvas?.clientHeight||root.clientHeight||0;
 if(w<=0||h<=0)return;
 const layers=(st.layers||[]).filter(l=>(window.GeoWorkspace?.layerShown?.(l)??l.visible)&&l.labeling?.enabled&&st.geo?.has(l.id))
  .sort((a,b)=>(b.labeling?.priority||0)-(a.labeling?.priority||0));
 const placed=[];let count=0;
 for(const layer of layers){
  if(count>=220)break;
  let c;
  try{c=normalize(layer.labeling);}catch(_){continue}
  if(zoom<c.minZoom||zoom>c.maxZoom||layer.nativeMvt&&zoom<8)continue;
  const renderer=st.geo.get(layer.id);
  if(!renderer?.id)continue;
  const hits=sampleFeatures(raw,renderer,w,h,!!layer.nativeMvt);
  for(const hit of hits){
   if(count>=220)break;
   const f=hit.feature,label=sourceField(f,c,!!layer.nativeMvt);
   if(!label)continue;
   const typ=f?.geometry?.type||"";
   if(c.placement!=="auto"&&!typ.toLowerCase().includes(c.placement==="point"?"point":c.placement==="line"?"line":"polygon"))continue;
   const p=position(f,raw,hit.cell);
   if(!p)continue;
   const px=p.x+c.offsetX,py=p.y+c.offsetY;
   if(px<0||py<0||px>w||py>h)continue;
   const length=[...label].length;
   const halfWidth=length*c.size*.42,halfHeight=c.size*.72;
   const effectiveRotation=c.rotation+(c.placement==="line"&&Number.isFinite(p.angle)?p.angle:0);
   const angle=effectiveRotation*Math.PI/180,co=Math.abs(Math.cos(angle)),si=Math.abs(Math.sin(angle));
   const dx=co*halfWidth+si*halfHeight,dy=si*halfWidth+co*halfHeight;
   const rect={left:px-dx,right:px+dx,top:py-dy,bottom:py+dy};
   if(rect.left<4||rect.right>w-4||rect.top<4||rect.bottom>h-4)continue;
   if(collide(rect,placed))continue;
   const el=document.createElement("span");
   el.className="gw-b07-label";
   el.textContent=label;
   const color=classColor(c,f,!!layer.nativeMvt);
   el.style.cssText="position:absolute;white-space:nowrap;pointer-events:none;user-select:none;"+
    "transform:translate(-50%,-50%) rotate("+effectiveRotation+"deg);font-weight:500;line-height:1.2;"+
    "left:"+px.toFixed(1)+"px;top:"+py.toFixed(1)+"px;"+
    "font-size:"+c.size+"px;font-family:"+systemFont[c.font]+";color:"+color+";"+
    "text-shadow:0 0 "+c.haloWidth+"px "+c.halo+",0 0 "+(c.haloWidth*2)+"px "+c.halo+";";
   host.append(el);placed.push(rect);count++;
  }
 }
 host.dataset.labelCount=String(count);
}
function schedule(){
 if(raf||pendingTimer)return;
 const delay=Math.max(0,90-(Date.now()-last));
 if(delay>0){
  pendingTimer=setTimeout(()=>{pendingTimer=0;schedule();},delay);
  return;
 }
 const frame=window.requestAnimationFrame||requestAnimationFrame;
 raf=-1;
 const handle=frame(()=>{raf=0;last=Date.now();refresh();});
 if(raf===-1)raf=handle;
}
function dispose(){
 if(activeRaw)for(const [ev,fn] of listeners)activeRaw.off?.(ev,fn);
 if(pendingTimer)clearTimeout(pendingTimer);
 pendingTimer=0;
 if(raf>0)(window.cancelAnimationFrame||(()=>{}))(raf);
 listeners=[];activeRaw=null;host?.remove?.();host=null;raf=0;
}
window.GWLabels07=Object.freeze({normalize,normalizeFields,compileExpression,compileMultiExpression,sourceField,classColor,position,polygonRepresentative,collide,sampleFeatures,
 refresh,schedule,dispose});
})();
