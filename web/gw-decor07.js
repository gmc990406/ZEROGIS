/* B07 QGIS-inspired offline point, line, polygon decoration subset.
 * Rendering only. Strict whitelist, no remote assets, no source-data writes. */
(()=>{"use strict";
const HEX=/^#[0-9a-f]{6}$/i;
const MARKERS=Object.freeze(["circle","square","diamond","cross","triangle"]);
const DASH=Object.freeze(["solid","dash","dot","dashdot"]);
const PATTERNS=Object.freeze(["solid","diagonal","crosshatch","dots"]);
const ARRAYS=Object.freeze({solid:null,dash:[3,2],dot:[1,2],dashdot:[3,1,1,1]});
function normalize(raw={},kind="polygon"){
 if(!["point","line","polygon"].includes(kind))throw Error("装饰图层类型不支持");
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("符号装饰配置无效");
 const keys=["marker","strokeColor","strokeWidth","dash","pattern"];
 if(Object.keys(raw).some(key=>!keys.includes(key)))throw Error("符号装饰存在未授权参数");
 const marker=raw.marker??"circle",strokeColor=raw.strokeColor??"#ffffff",
  strokeWidth=raw.strokeWidth??1,dash=raw.dash??"solid",pattern=raw.pattern??"solid";
 if(!MARKERS.includes(marker)||!DASH.includes(dash)||!PATTERNS.includes(pattern)||
  typeof strokeColor!=="string"||!HEX.test(strokeColor)||
  typeof strokeWidth!=="number"||!Number.isFinite(strokeWidth)||strokeWidth<0||strokeWidth>8)
   throw Error("符号装饰参数越界");
 if(kind!=="point"&&marker!=="circle"||kind==="point"&&(dash!=="solid"||pattern!=="solid")||
    kind==="line"&&pattern!=="solid"||kind==="polygon"&&marker!=="circle")
   throw Error("当前几何类型不支持此装饰");
 return {marker,strokeColor:strokeColor.toLowerCase(),strokeWidth,dash,pattern};
}
function assertCompatible(config,layer){
 const c=normalize(config,layer.kind);
 if((layer.advanced||layer.categorized)&&(
     (layer.kind==="point"&&c.marker!=="circle")||
     (layer.kind==="polygon"&&c.pattern!=="solid")))
  throw Error("分级分类图层暂不支持覆盖原分类颜色的点形或纹理；请切换统一符号");
 return c;
}
function raster(color,size,paint){
 if(typeof document==="undefined"||!document.createElement)throw Error("离线Canvas不可用");
 const canvas=document.createElement("canvas");canvas.width=canvas.height=size;
 const ctx=canvas.getContext("2d",{willReadFrequently:true});
 if(!ctx)throw Error("离线Canvas初始化失败");
 ctx.clearRect(0,0,size,size);
 ctx.strokeStyle=color;ctx.fillStyle=color;
 ctx.lineWidth=2;ctx.lineCap="round";ctx.lineJoin="round";
 paint(ctx,size);
 return ctx.getImageData(0,0,size,size);
}
function patternImage(config,color){
 return raster(color,24,(ctx,s)=>{
  const n=config;
  if(n==="diagonal"||n==="crosshatch"){
   for(let offset=-s;offset<=s*2;offset+=8){
    ctx.beginPath();ctx.moveTo(offset,0);ctx.lineTo(offset+s,s);ctx.stroke();
    if(n==="crosshatch"){ctx.beginPath();ctx.moveTo(offset,s);ctx.lineTo(offset+s,0);ctx.stroke();}
   }
  }else if(n==="dots"){
   for(let x=4;x<s;x+=8)for(let y=4;y<s;y+=8){
    ctx.beginPath();ctx.arc(x,y,1.5,0,Math.PI*2);ctx.fill();
   }
  }
 });
}
function markerImage(config,color,stroke,strokeColor,radius){
 const size=Math.max(20,Math.min(80,Math.round(radius*4+8)));
 return raster(color,size,(ctx,s)=>{
  const r=Math.max(3,Math.min(s/2-3,radius));
  ctx.save();ctx.translate(s/2,s/2);ctx.beginPath();
  if(config==="square")ctx.rect(-r,-r,r*2,r*2);
  else if(config==="diamond"){ctx.moveTo(0,-r*1.3);ctx.lineTo(r*1.3,0);ctx.lineTo(0,r*1.3);ctx.lineTo(-r*1.3,0);ctx.closePath();}
  else if(config==="triangle"){ctx.moveTo(0,-r*1.28);ctx.lineTo(r*1.25,r);ctx.lineTo(-r*1.25,r);ctx.closePath();}
  else if(config==="cross"){
   const k=r*.42;
   ctx.moveTo(-k,-r);ctx.lineTo(k,-r);ctx.lineTo(k,-k);ctx.lineTo(r,-k);
   ctx.lineTo(r,k);ctx.lineTo(k,k);ctx.lineTo(k,r);ctx.lineTo(-k,r);
   ctx.lineTo(-k,k);ctx.lineTo(-r,k);ctx.lineTo(-r,-k);ctx.lineTo(-k,-k);ctx.closePath();
  }
  ctx.fill();
  if(stroke>0){ctx.strokeStyle=strokeColor;ctx.lineWidth=Math.max(.5,stroke);ctx.stroke();}
  ctx.restore();
 });
}
function imageId(renderer,kind,values){
 const stable=JSON.stringify(values),hash=stable.split("").reduce((a,c)=>Math.imul(a^c.charCodeAt(0),16777619)>>>0,2166136261);
 return renderer.id+"-"+kind+"-"+hash.toString(16);
}
function addImage(m,id,picture,renderer){
 if(!m.hasImage?.(id))m.addImage(id,picture,{pixelRatio:1});
 if(!renderer._decorImages)renderer._decorImages=new Set();
 renderer._decorImages.add(id);
}
function apply(layer,renderer){
 if(!layer?.decoration)return false;
 if(renderer)renderer._decorLayer=layer;
 const c=assertCompatible(layer.decoration,layer);
 const m=renderer?.map?.raw;
 if(!m||typeof m.getLayer!=="function")return false;
 const fill=renderer.id+"-fill",line=renderer.id+"-line",circle=renderer.id+"-circle";
 const shape=renderer.id+"-marker";
 const kind=layer.kind;
 if(m.getLayer(line)){
  m.setPaintProperty(line,"line-dasharray",ARRAYS[c.dash]);
  if(kind==="polygon"){
   const selected=["case",["boolean",["feature-state","selected"],false],"#ffba30",c.strokeColor];
   m.setPaintProperty(line,"line-color",selected);
   m.setPaintProperty(line,"line-width",c.strokeWidth);
  }
 }
 if(m.getLayer(circle)){
  m.setPaintProperty(circle,"circle-stroke-color",c.strokeColor);
  m.setPaintProperty(circle,"circle-stroke-width",c.strokeWidth);
 }
 if(m.getLayer(fill)){
  if(kind==="polygon"&&c.pattern!=="solid"){
   const name=imageId(renderer,"fill",[c.pattern,layer.color]);
   addImage(m,name,patternImage(c.pattern,layer.color),renderer);
   m.setPaintProperty(fill,"fill-pattern",name);
  }else m.setPaintProperty(fill,"fill-pattern",null);
 }
 if(kind==="point"&&m.getLayer(circle)&&c.marker!=="circle"){
  const name=imageId(renderer,"mark",[c.marker,layer.color,c.strokeWidth,c.strokeColor,layer.radius]);
  addImage(m,name,markerImage(c.marker,layer.color,c.strokeWidth,c.strokeColor,Number(layer.radius)||5.5),renderer);
  const original=m.getLayer(circle);
  const def={id:shape,type:"symbol",source:original.source,
   layout:{"icon-image":name,"icon-allow-overlap":true,"icon-ignore-placement":true},
   paint:{"icon-opacity":["case",["boolean",["feature-state","selected"],false],0,layer.opacity??1]}};
  if(m.getLayer(shape))m.setPaintProperty(shape,"icon-opacity",["case",["boolean",["feature-state","selected"],false],0,layer.opacity??1]);
  if(original["source-layer"])def["source-layer"]=original["source-layer"];
  if(original.minzoom!=null)def.minzoom=original.minzoom;
  if(original.filter)def.filter=original.filter;
  if(!m.getLayer(shape))m.addLayer(def);
  else m.setLayoutProperty(shape,"icon-image",name);
  m.setPaintProperty(circle,"circle-opacity",
   ["case",["boolean",["feature-state","selected"],false],1,0]);
 }else if(m.getLayer(shape)){
  m.removeLayer(shape);
  if(m.getLayer(circle))m.setPaintProperty(circle,"circle-opacity",layer.opacity??1);
 }
 // Keep the current image only. No unbounded image cache across style changes.
 const active=new Set();
 if(m.getLayer(shape)){const icon=m.getLayoutProperty?.(shape,"icon-image");if(typeof icon==="string")active.add(icon);}
 if(m.getLayer(fill)){const name=m.getPaintProperty?.(fill,"fill-pattern");if(typeof name==="string")active.add(name);}
 for(const name of renderer._decorImages||[])if(!active.has(name)){
  try{if(m.hasImage?.(name))m.removeImage(name);}catch(_){}
  renderer._decorImages.delete(name);
 }
 return true;
}
function dispose(renderer){
 const m=renderer?.map?.raw;if(!m)return;
 const id=renderer.id+"-marker";
 if(m.getLayer(id))m.removeLayer(id);
 for(const name of renderer._decorImages||[])try{if(m.hasImage?.(name))m.removeImage(name);}catch(_){}
 renderer._decorImages?.clear();
}
window.GWDecor07=Object.freeze({normalize,assertCompatible,apply,dispose,MARKERS,DASH,PATTERNS});
})();