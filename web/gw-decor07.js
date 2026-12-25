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
const _irImgCache=new Map();
function loadIrImage(url){
 if(!url)return Promise.resolve(null);
 const cached=_irImgCache.get(url);
 if(cached)return cached;
 const p=new Promise(resolve=>{
  const img=new Image();
  img.onload=()=>resolve(img);
  img.onerror=()=>resolve(null);
  img.src=url;
 });
 _irImgCache.set(url,p);
 return p;
}
function drawCartoMotif(ctx,motif,size,color,accentColor){
 const s=Math.max(5,Number(size||10));
 const r=s*0.5;
 const col=color||"#334155";
 const acc=accentColor||col;
 ctx.save();
 ctx.strokeStyle=col;
 ctx.fillStyle=col;
 ctx.lineCap="round";
 ctx.lineJoin="round";
 ctx.lineWidth=Math.max(0.8,s*0.105);
 switch(String(motif||"")){
  case "paddy":{ // 水田：品字形三叶禾苗+微水基线
   ctx.beginPath();
   ctx.moveTo(-r*0.55,r*0.42);ctx.lineTo(r*0.55,r*0.42);
   ctx.moveTo(0,r*0.42);ctx.lineTo(0,-r*0.52);
   ctx.moveTo(0,r*0.42);ctx.lineTo(-r*0.48,-r*0.26);
   ctx.moveTo(0,r*0.42);ctx.lineTo(r*0.48,-r*0.26);
   ctx.stroke();break;
  }
  case "irrigated":{ // 水浇地：微垄线+灌溉水滴芽
   ctx.beginPath();
   ctx.moveTo(-r*0.56,r*0.32);ctx.lineTo(r*0.56,r*0.32);
   ctx.moveTo(0,r*0.32);ctx.lineTo(0,-r*0.28);
   ctx.stroke();
   ctx.beginPath();ctx.arc(0,-r*0.42,Math.max(0.9,s*0.1),0,Math.PI*2);ctx.fill();break;
  }
  case "dryland":{ // 旱地：舒朗短横+双微点
   ctx.beginPath();ctx.moveTo(-r*0.36,0);ctx.lineTo(r*0.36,0);ctx.stroke();
   ctx.beginPath();
   ctx.arc(-r*0.64,0,Math.max(0.75,s*0.075),0,Math.PI*2);
   ctx.arc(r*0.64,0,Math.max(0.75,s*0.075),0,Math.PI*2);
   ctx.fill();break;
  }
  case "orchard":{ // 果园：果树圆冠+小树干+果点
   ctx.beginPath();ctx.arc(0,-r*0.16,r*0.38,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.22);ctx.lineTo(0,r*0.58);ctx.stroke();
   ctx.beginPath();ctx.arc(r*0.12,-r*0.22,Math.max(0.85,s*0.085),0,Math.PI*2);ctx.fill();break;
  }
  case "tea":{ // 茶园：三点弧形茶丛
   const dr=Math.max(0.95,s*0.1);
   ctx.beginPath();
   ctx.arc(-r*0.42,r*0.12,dr,0,Math.PI*2);
   ctx.arc(0,-r*0.24,dr,0,Math.PI*2);
   ctx.arc(r*0.42,r*0.12,dr,0,Math.PI*2);
   ctx.fill();break;
  }
  case "rubber":{ // 橡胶园：细冠+割胶斜纹
   ctx.beginPath();ctx.ellipse(0,-r*0.16,r*0.3,r*0.42,0,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.26);ctx.lineTo(0,r*0.58);ctx.moveTo(-r*0.18,-r*0.08);ctx.lineTo(r*0.18,-r*0.28);ctx.stroke();break;
  }
  case "other_garden":{ // 其他园地：小圆冠+双侧芽
   ctx.beginPath();ctx.arc(0,-r*0.18,r*0.28,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.1);ctx.lineTo(0,r*0.52);ctx.moveTo(0,r*0.26);ctx.lineTo(-r*0.32,r*0.02);ctx.moveTo(0,r*0.26);ctx.lineTo(r*0.32,r*0.02);ctx.stroke();break;
  }
  case "arbor_forest":{ // 乔木林地：经典地形图阔叶树冠+树干
   ctx.beginPath();ctx.arc(0,-r*0.16,r*0.44,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.28);ctx.lineTo(0,r*0.62);ctx.moveTo(-r*0.24,r*0.62);ctx.lineTo(r*0.24,r*0.62);ctx.stroke();break;
  }
  case "bamboo":{ // 竹林地：竹竿+双侧竹叶
   ctx.beginPath();
   ctx.moveTo(0,r*0.58);ctx.lineTo(0,-r*0.56);
   ctx.moveTo(0,-r*0.08);ctx.lineTo(r*0.48,-r*0.42);
   ctx.moveTo(0,r*0.14);ctx.lineTo(-r*0.46,-r*0.16);
   ctx.stroke();break;
  }
  case "mangrove":{ // 红树林/森林沼泽：树冠+双水波基线
   ctx.beginPath();ctx.arc(0,-r*0.24,r*0.34,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.1);ctx.lineTo(0,r*0.42);ctx.moveTo(-r*0.52,r*0.44);ctx.lineTo(r*0.52,r*0.44);ctx.stroke();break;
  }
  case "shrub":{ // 灌木林地：低矮三枝灌木丛
   ctx.beginPath();
   ctx.arc(0,r*0.12,r*0.42,Math.PI,0);
   ctx.moveTo(-r*0.54,r*0.32);ctx.lineTo(r*0.54,r*0.32);
   ctx.stroke();break;
  }
  case "other_forest":{ // 其他林地：疏朗幼林Y枝
   ctx.beginPath();
   ctx.moveTo(0,r*0.54);ctx.lineTo(0,-r*0.04);
   ctx.lineTo(-r*0.38,-r*0.46);
   ctx.moveTo(0,-r*0.04);ctx.lineTo(r*0.38,-r*0.46);
   ctx.stroke();break;
  }
  case "grass_natural":{ // 天然牧草地：经典三叶草簇
   ctx.beginPath();
   ctx.moveTo(0,r*0.38);ctx.lineTo(0,-r*0.42);
   ctx.moveTo(-r*0.24,r*0.38);ctx.lineTo(-r*0.52,-r*0.22);
   ctx.moveTo(r*0.24,r*0.38);ctx.lineTo(r*0.52,-r*0.22);
   ctx.stroke();break;
  }
  case "grass_marsh":{ // 沼泽草地：草簇+水纹
   ctx.beginPath();
   ctx.moveTo(-r*0.56,r*0.42);ctx.lineTo(r*0.56,r*0.42);
   ctx.moveTo(-r*0.2,r*0.24);ctx.lineTo(-r*0.38,-r*0.32);
   ctx.moveTo(0,r*0.24);ctx.lineTo(0,-r*0.42);
   ctx.moveTo(r*0.2,r*0.24);ctx.lineTo(r*0.38,-r*0.32);
   ctx.stroke();break;
  }
  case "grass_pasture":{ // 人工牧草地：整齐双V草簇
   ctx.beginPath();
   ctx.moveTo(-r*0.52,-r*0.18);ctx.lineTo(-r*0.28,r*0.28);ctx.lineTo(-r*0.04,-r*0.18);
   ctx.moveTo(r*0.08,-r*0.18);ctx.lineTo(r*0.32,r*0.28);ctx.lineTo(r*0.56,-r*0.18);
   ctx.stroke();break;
  }
  case "grass_other":{ // 其他草地：疏朗双叶草
   ctx.beginPath();
   ctx.moveTo(-r*0.12,r*0.32);ctx.lineTo(-r*0.4,-r*0.28);
   ctx.moveTo(r*0.12,r*0.32);ctx.lineTo(r*0.4,-r*0.28);
   ctx.stroke();break;
  }
  case "commercial":{ // 商业服务业设施用地：制图表达商服菱环徽标
   ctx.beginPath();
   ctx.moveTo(0,-r*0.58);ctx.lineTo(r*0.58,0);ctx.lineTo(0,r*0.58);ctx.lineTo(-r*0.58,0);ctx.closePath();
   ctx.stroke();
   ctx.beginPath();ctx.arc(0,0,r*0.18,0,Math.PI*2);ctx.fill();break;
  }
  case "warehouse":{ // 物流仓储用地：仓储坡顶货箱徽标
   ctx.beginPath();
   ctx.moveTo(-r*0.56,-r*0.08);ctx.lineTo(0,-r*0.52);ctx.lineTo(r*0.56,-r*0.08);
   ctx.moveTo(-r*0.44,-r*0.16);ctx.lineTo(-r*0.44,r*0.48);ctx.lineTo(r*0.44,r*0.48);ctx.lineTo(r*0.44,-r*0.16);
   ctx.moveTo(-r*0.44,r*0.14);ctx.lineTo(r*0.44,r*0.14);
   ctx.stroke();break;
  }
  case "industrial":{ // 工业用地：齿轮/厂房徽标
   ctx.beginPath();ctx.arc(0,0,r*0.34,0,Math.PI*2);ctx.stroke();
   for(let i=0;i<6;i++){
    const a=(i*Math.PI)/3;
    ctx.beginPath();ctx.moveTo(Math.cos(a)*r*0.34,Math.sin(a)*r*0.34);ctx.lineTo(Math.cos(a)*r*0.62,Math.sin(a)*r*0.62);ctx.stroke();
   }
   ctx.beginPath();ctx.arc(0,0,r*0.12,0,Math.PI*2);ctx.fill();break;
  }
  case "mining":{ // 采矿用地：交叉矿镐徽标
   ctx.beginPath();
   ctx.moveTo(-r*0.48,r*0.48);ctx.lineTo(r*0.44,-r*0.44);
   ctx.moveTo(r*0.48,r*0.48);ctx.lineTo(-r*0.44,-r*0.44);
   ctx.moveTo(-r*0.54,-r*0.2);ctx.quadraticCurveTo(-r*0.44,-r*0.5,-r*0.14,-r*0.54);
   ctx.moveTo(r*0.54,-r*0.2);ctx.quadraticCurveTo(r*0.44,-r*0.5,r*0.14,-r*0.54);
   ctx.stroke();break;
  }
  case "salt_pan":{ // 盐田：盐晶方格
   ctx.beginPath();ctx.rect(-r*0.42,-r*0.42,r*0.84,r*0.84);
   ctx.moveTo(-r*0.42,0);ctx.lineTo(r*0.42,0);ctx.moveTo(0,-r*0.42);ctx.lineTo(0,r*0.42);
   ctx.stroke();break;
  }
  case "gov_org":{ // 机关团体新闻出版用地：外环+五角星徽标
   ctx.beginPath();ctx.arc(0,0,r*0.6,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();
   for(let i=0;i<5;i++){
    const a1=-Math.PI/2+(i*2*Math.PI)/5,a2=a1+Math.PI/5;
    if(i===0)ctx.moveTo(Math.cos(a1)*r*0.38,Math.sin(a1)*r*0.38);
    else ctx.lineTo(Math.cos(a1)*r*0.38,Math.sin(a1)*r*0.38);
    ctx.lineTo(Math.cos(a2)*r*0.17,Math.sin(a2)*r*0.17);
   }
   ctx.closePath();ctx.fill();break;
  }
  case "edu_med":{ // 科教文卫用地：科教盾书/十字徽标
   ctx.beginPath();
   ctx.moveTo(-r*0.52,-r*0.28);ctx.lineTo(0,-r*0.5);ctx.lineTo(r*0.52,-r*0.28);ctx.lineTo(0,-r*0.06);ctx.closePath();
   ctx.stroke();
   ctx.beginPath();
   ctx.moveTo(-r*0.34,r*0.04);ctx.lineTo(-r*0.34,r*0.42);ctx.quadraticCurveTo(0,r*0.56,r*0.34,r*0.42);ctx.lineTo(r*0.34,r*0.04);
   ctx.stroke();break;
  }
  case "public_facility":{ // 公用设施用地：公用阀门/节点圆环
   ctx.beginPath();ctx.arc(0,0,r*0.42,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();
   ctx.moveTo(-r*0.64,0);ctx.lineTo(r*0.64,0);
   ctx.moveTo(0,-r*0.64);ctx.lineTo(0,r*0.64);
   ctx.stroke();break;
  }
  case "park_green":{ // 公园与绿地：乔木+园路弧
   ctx.beginPath();ctx.arc(0,-r*0.18,r*0.36,0,Math.PI*2);ctx.stroke();
   ctx.beginPath();ctx.moveTo(0,r*0.18);ctx.lineTo(0,r*0.52);
   ctx.moveTo(-r*0.56,r*0.44);ctx.quadraticCurveTo(0,r*0.24,r*0.56,r*0.44);
   ctx.stroke();break;
  }
  case "plaza":{ // 广场用地：方框四角标+中心点
   ctx.beginPath();ctx.rect(-r*0.48,-r*0.48,r*0.96,r*0.96);ctx.stroke();
   ctx.beginPath();ctx.arc(0,0,r*0.16,0,Math.PI*2);ctx.fill();break;
  }
  case "special_land":{ // 特殊用地：制图表达纪念碑+红基座
   ctx.fillStyle=col;
   ctx.fillRect(-r*0.2,-r*0.52,r*0.4,r*0.74);
   ctx.fillStyle=acc;
   ctx.fillRect(-r*0.52,r*0.22,r*1.04,r*0.28);
   break;
  }
  case "rail_transit":{ // 铁路与轨道交通：铁轨枕木徽标
   ctx.beginPath();
   ctx.moveTo(-r*0.62,-r*0.18);ctx.lineTo(r*0.62,-r*0.18);
   ctx.moveTo(-r*0.62,r*0.18);ctx.lineTo(r*0.62,r*0.18);
   ctx.moveTo(-r*0.36,-r*0.42);ctx.lineTo(-r*0.36,r*0.42);
   ctx.moveTo(0,-r*0.42);ctx.lineTo(0,r*0.42);
   ctx.moveTo(r*0.36,-r*0.42);ctx.lineTo(r*0.36,r*0.42);
   ctx.stroke();break;
  }
  case "highway":{ // 公路用地：细双短线
   ctx.beginPath();
   ctx.moveTo(-r*0.56,0);ctx.lineTo(-r*0.14,0);
   ctx.moveTo(r*0.14,0);ctx.lineTo(r*0.56,0);
   ctx.stroke();break;
  }
  case "urban_road":{ // 城镇村道路：微点线
   ctx.beginPath();ctx.moveTo(-r*0.36,0);ctx.lineTo(r*0.36,0);ctx.stroke();break;
  }
  case "station_hub":{ // 交通服务场站：场站圆角牌+轮点
   ctx.beginPath();ctx.rect(-r*0.52,-r*0.36,r*1.04,r*0.72);ctx.stroke();
   ctx.beginPath();ctx.arc(-r*0.22,r*0.02,r*0.12,0,Math.PI*2);ctx.arc(r*0.22,r*0.02,r*0.12,0,Math.PI*2);ctx.fill();break;
  }
  case "rural_road":{ // 农村道路：微斜短道纹
   ctx.beginPath();ctx.moveTo(-r*0.42,r*0.14);ctx.lineTo(r*0.42,-r*0.14);ctx.stroke();break;
  }
  case "airport":{ // 机场用地：极简飞机
   ctx.beginPath();
   ctx.moveTo(0,-r*0.56);ctx.lineTo(0,r*0.56);
   ctx.moveTo(-r*0.56,-r*0.04);ctx.lineTo(r*0.56,-r*0.04);
   ctx.moveTo(-r*0.24,r*0.42);ctx.lineTo(r*0.24,r*0.42);
   ctx.stroke();break;
  }
  case "port_pier":{ // 港口码头用地：极简船锚
   ctx.beginPath();
   ctx.arc(0,-r*0.38,r*0.16,0,Math.PI*2);
   ctx.moveTo(0,-r*0.22);ctx.lineTo(0,r*0.48);
   ctx.moveTo(-r*0.44,r*0.16);ctx.quadraticCurveTo(0,r*0.64,r*0.44,r*0.16);
   ctx.stroke();break;
  }
  case "pipeline":{ // 管道运输用地：管节法兰
   ctx.beginPath();
   ctx.moveTo(-r*0.58,0);ctx.lineTo(r*0.58,0);
   ctx.moveTo(-r*0.36,-r*0.28);ctx.lineTo(-r*0.36,r*0.28);
   ctx.moveTo(r*0.36,-r*0.28);ctx.lineTo(r*0.36,r*0.28);
   ctx.stroke();break;
  }
  case "river_wave":{ // 河流/湖泊/水库：舒朗水波纹
   ctx.beginPath();
   ctx.moveTo(-r*0.62,0);ctx.quadraticCurveTo(-r*0.31,-r*0.34,0,0);ctx.quadraticCurveTo(r*0.31,r*0.34,r*0.62,0);
   ctx.stroke();break;
  }
  case "pond_ripple":{ // 坑塘水面：微弧波纹
   ctx.beginPath();
   ctx.moveTo(-r*0.48,-r*0.08);ctx.quadraticCurveTo(0,r*0.28,r*0.48,-r*0.08);
   ctx.stroke();break;
  }
  case "aquaculture":{ // 养殖坑塘：游鱼曲线
   ctx.beginPath();
   ctx.moveTo(-r*0.52,0);ctx.quadraticCurveTo(-r*0.08,-r*0.36,r*0.36,0);ctx.quadraticCurveTo(-r*0.08,r*0.36,-r*0.52,0);
   ctx.moveTo(r*0.36,0);ctx.lineTo(r*0.58,-r*0.22);ctx.moveTo(r*0.36,0);ctx.lineTo(r*0.58,r*0.22);
   ctx.stroke();break;
  }
  case "mudflat":{ // 滩涂：微沙点+短波
   ctx.beginPath();ctx.moveTo(-r*0.46,r*0.14);ctx.lineTo(r*0.46,r*0.14);ctx.stroke();
   const dr=Math.max(0.75,s*0.075);
   ctx.beginPath();ctx.arc(-r*0.28,-r*0.2,dr,0,Math.PI*2);ctx.arc(r*0.28,-r*0.2,dr,0,Math.PI*2);ctx.fill();break;
  }
  case "canal":{ // 沟渠：双平行水流短线
   ctx.beginPath();
   ctx.moveTo(-r*0.52,-r*0.18);ctx.lineTo(r*0.52,-r*0.18);
   ctx.moveTo(-r*0.52,r*0.18);ctx.lineTo(r*0.52,r*0.18);
   ctx.stroke();break;
  }
  case "wetland":{ // 沼泽地：双水线+芦苇
   ctx.beginPath();
   ctx.moveTo(-r*0.56,r*0.32);ctx.lineTo(r*0.56,r*0.32);
   ctx.moveTo(-r*0.36,r*0.54);ctx.lineTo(r*0.36,r*0.54);
   ctx.moveTo(0,r*0.32);ctx.lineTo(0,-r*0.44);
   ctx.moveTo(-r*0.22,r*0.32);ctx.lineTo(-r*0.38,-r*0.22);
   ctx.moveTo(r*0.22,r*0.32);ctx.lineTo(r*0.38,-r*0.22);
   ctx.stroke();break;
  }
  case "hydraulic":{ // 水工建筑用地：拦水坝梯形+水波
   ctx.beginPath();
   ctx.moveTo(-r*0.52,r*0.22);ctx.lineTo(-r*0.32,-r*0.42);ctx.lineTo(r*0.32,-r*0.42);ctx.lineTo(r*0.52,r*0.22);ctx.closePath();
   ctx.stroke();
   ctx.beginPath();ctx.moveTo(-r*0.58,r*0.48);ctx.quadraticCurveTo(0,r*0.26,r*0.58,r*0.48);ctx.stroke();break;
  }
  case "glacier":{ // 冰川及永久积雪：六角雪花
   for(let i=0;i<3;i++){
    const a=(i*Math.PI)/3;
    ctx.beginPath();ctx.moveTo(-Math.cos(a)*r*0.54,-Math.sin(a)*r*0.54);ctx.lineTo(Math.cos(a)*r*0.54,Math.sin(a)*r*0.54);ctx.stroke();
   }break;
  }
  case "agri_facility":{ // 设施农用地：温室大棚拱棚
   ctx.beginPath();
   ctx.arc(0,r*0.36,r*0.54,Math.PI,0);
   ctx.moveTo(-r*0.58,r*0.36);ctx.lineTo(r*0.58,r*0.36);
   ctx.moveTo(0,-r*0.18);ctx.lineTo(0,r*0.36);
   ctx.stroke();break;
  }
  case "idle_land":{ // 空闲地：极简空心圆
   ctx.beginPath();ctx.arc(0,0,r*0.28,0,Math.PI*2);ctx.stroke();break;
  }
  case "ridge":{ // 田坎：细阶坎短竖
   ctx.beginPath();
   ctx.moveTo(-r*0.5,r*0.12);ctx.lineTo(r*0.5,r*0.12);
   ctx.moveTo(-r*0.24,r*0.12);ctx.lineTo(-r*0.24,-r*0.26);
   ctx.moveTo(r*0.24,r*0.12);ctx.lineTo(r*0.24,-r*0.26);
   ctx.stroke();break;
  }
  case "saline_sand":{ // 盐碱地/沙地/裸地：微颗粒点三角
   const dr=Math.max(0.85,s*0.09);
   ctx.beginPath();
   ctx.arc(-r*0.36,r*0.22,dr,0,Math.PI*2);
   ctx.arc(r*0.36,r*0.22,dr,0,Math.PI*2);
   ctx.arc(0,-r*0.28,dr,0,Math.PI*2);
   ctx.fill();break;
  }
  case "reserve_farm":{ // 后备耕地：虚线垄芽
   ctx.beginPath();
   ctx.moveTo(-r*0.52,r*0.28);ctx.lineTo(-r*0.14,r*0.28);
   ctx.moveTo(r*0.14,r*0.28);ctx.lineTo(r*0.52,r*0.28);
   ctx.moveTo(0,r*0.06);ctx.lineTo(0,-r*0.38);
   ctx.stroke();break;
  }
  default:{
   ctx.beginPath();ctx.arc(0,0,r*0.26,0,Math.PI*2);ctx.fill();
  }
 }
 ctx.restore();
}
function compositeFillPattern(fillLyr,hatchLayers,picLayers,imgs,markerFillLayers=[]){
 const dpr=2,ptToPx=1.333;
 const hasPic=picLayers.length>0,hasHatch=hatchLayers.length>0,hasMkFill=markerFillLayers.length>0;
 let tileW=64,tileH=64;
 if(hasPic){
  const maxSepX=Math.max(...picLayers.map(l=>Number(l.xSepPt||0)),0);
  const maxSepY=Math.max(...picLayers.map(l=>Number(l.ySepPt||0)),0);
  if(maxSepX>0&&maxSepY>0){
   tileW=Math.max(18,Math.min(128,Math.round(maxSepX*ptToPx)));
   tileH=Math.max(18,Math.min(128,Math.round(maxSepY*ptToPx)));
  }else{
   const firstPt=Number(picLayers[0]?.sizePt||5.5);
   const baseIcon=Math.max(12,Math.min(26,Math.round(firstPt*2.8)));
   tileW=Math.max(24,Math.round(baseIcon*1.85));
   tileH=Math.max(24,Math.round(baseIcon*1.65));
  }
 }else if(hasMkFill){
  const maxSx=Math.max(...markerFillLayers.map(l=>Number(l.spacingX||16)),12);
  const maxSy=Math.max(...markerFillLayers.map(l=>Number(l.spacingY||16)),12);
  const hasStagger=markerFillLayers.some(l=>Boolean(l.stagger));
  const sx=Math.max(12,Math.min(192,Math.round(maxSx)));
  const sy=Math.max(12,Math.min(192,Math.round(maxSy)));
  tileW=sx<32?sx*Math.max(1,Math.round(48/sx)):sx;
  tileH=hasStagger?sy*2:(sy<32?sy*Math.max(1,Math.round(48/sy)):sy);
 }else if(hasHatch){
  const sp=Math.max(6,Math.min(32,Math.round(Number(hatchLayers[0]?.spacingPt||hatchLayers[0]?.spacing||8)*ptToPx)));
  const diagPeriod=Math.max(10,Math.round(sp*Math.SQRT2));
  const reps=Math.max(2,Math.round(48/diagPeriod));
  tileW=diagPeriod*reps;tileH=tileW;
 }
 const canvas=document.createElement("canvas");
 canvas.width=tileW*dpr;canvas.height=tileH*dpr;
 const ctx=canvas.getContext("2d",{willReadFrequently:true});
 ctx.scale(dpr,dpr);
 ctx.clearRect(0,0,tileW,tileH);
 if(fillLyr?.color&&!fillLyr.nullColor&&Number(fillLyr.opacity??1)>0){
  ctx.save();
  ctx.globalAlpha=Math.max(0,Math.min(1,Number(fillLyr.opacity??1)));
  ctx.fillStyle=fillLyr.color;
  ctx.fillRect(0,0,tileW,tileH);
  ctx.restore();
 }
 hatchLayers.forEach((lyr)=>{
  ctx.save();
  ctx.globalAlpha=Math.max(0,Math.min(0.42,Number(lyr.opacity??0.42)));
  ctx.strokeStyle=lyr.color||"#94a3b8";
  ctx.lineWidth=Math.max(0.65,Math.min(0.95,Number(lyr.width||0.75)));
  const angDeg=Number.isFinite(Number(lyr.angle))?Number(lyr.angle):45;
  const norm=((angDeg%180)+180)%180;
  const sp=Math.max(11,Math.round(Number(lyr.spacingPt||lyr.spacing||9)*ptToPx*1.35));
  if(Math.abs(norm-45)<5){
   const step=tileW/Math.max(1,Math.round(tileW/(sp*Math.SQRT2)));
   for(let x=-tileH;x<=tileW+tileH;x+=step){ctx.beginPath();ctx.moveTo(x,tileH);ctx.lineTo(x+tileH,0);ctx.stroke();}
  }else if(Math.abs(norm-135)<5){
   const step=tileW/Math.max(1,Math.round(tileW/(sp*Math.SQRT2)));
   for(let x=-tileH;x<=tileW+tileH;x+=step){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x+tileH,tileH);ctx.stroke();}
  }else if(norm<5||norm>175){
   const step=tileH/Math.max(1,Math.round(tileH/sp));
   for(let y=step/2;y<tileH;y+=step){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(tileW,y);ctx.stroke();}
  }else if(Math.abs(norm-90)<5){
   const step=tileW/Math.max(1,Math.round(tileW/sp));
   for(let x=step/2;x<tileW;x+=step){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,tileH);ctx.stroke();}
  }else{
   const rad=(-angDeg*Math.PI)/180;const diag=Math.hypot(tileW,tileH)+sp*2;
   ctx.translate(tileW/2,tileH/2);ctx.rotate(rad);
   for(let y=-diag;y<=diag;y+=sp){ctx.beginPath();ctx.moveTo(-diag,y);ctx.lineTo(diag,y);ctx.stroke();}
  }
  ctx.restore();
 });
 picLayers.forEach((lyr,idx)=>{
  const img=imgs[idx];if(!img)return;
  const pt=Number(lyr.sizePt||5.5);
  const sz=Math.max(6,Math.min(Math.min(tileW,tileH)-1,Math.round(pt*ptToPx*1.05)));
  const xSep=Number(lyr.xSepPt||0)*ptToPx,ySep=Number(lyr.ySepPt||0)*ptToPx;
  const rawOx=Number(lyr.xOffsetPt||0)*ptToPx,rawOy=Number(lyr.yOffsetPt||0)*ptToPx;
  ctx.save();
  ctx.globalAlpha=Math.max(0,Math.min(1,Number(lyr.opacity??1)));
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
  if(xSep>0&&ySep>0){
   const cols=Math.max(1,Math.round(tileW/xSep)),rows=Math.max(1,Math.round(tileH/ySep));
   const sx=tileW/cols,sy=tileH/rows;
   const ox=((rawOx%tileW)+tileW)%tileW,oy=((-rawOy%tileH)+tileH)%tileH;
   for(let r=0;r<rows;r++){
    for(let c=0;c<cols;c++){
     const px=(ox+c*sx)%tileW,py=(oy+r*sy)%tileH;
     for(const wx of [-tileW,0,tileW]){
      for(const wy of [-tileH,0,tileH]){
       const dx=px+wx-sz/2,dy=py+wy-sz/2;
       if(dx+sz>=0&&dx<=tileW&&dy+sz>=0&&dy<=tileH)ctx.drawImage(img,dx,dy,sz,sz);
      }
     }
    }
   }
  }else if(picLayers.length===1){
   ctx.drawImage(img,(tileW-sz)/2,(tileH-sz)/2,sz,sz);
  }else{
   const ox=idx%2===0?tileW*0.26:tileW*0.74,oy=idx%2===0?tileH*0.32:tileH*0.72;
   ctx.drawImage(img,ox-sz/2,oy-sz/2,sz,sz);
  }
  ctx.restore();
 });
 const hasTintedBg=Boolean(fillLyr?.tintedOverlay);
 markerFillLayers.forEach((lyr)=>{
  const sx=Math.max(10,Math.min(tileW,Number(lyr.spacingX||16)));
  const sy=Math.max(10,Math.min(tileH,Number(lyr.spacingY||16)));
  const stagger=Boolean(lyr.stagger);
  const cols=Math.max(1,Math.round(tileW/sx));
  let rows=Math.max(1,Math.round(tileH/sy));
  if(stagger&&rows%2===1)rows=Math.max(2,rows+1);
  const stepX=tileW/cols,stepY=tileH/rows;
  const ox=(((Number(lyr.offsetX||0))%tileW)+tileW)%tileW;
  const oy=(((-Number(lyr.offsetY||0))%tileH)+tileH)%tileH;
  const subs=Array.isArray(lyr.markers)&&lyr.markers.length?lyr.markers:[{kind:"simple_marker",shape:"circle",size:3,color:lyr.color||"#0f172a"}];
  ctx.save();
  ctx.globalAlpha=Math.max(0,Math.min(1,Number(lyr.opacity??1)));
  for(let r=0;r<rows;r++){
   const rowShift=(stagger&&r%2===1)?stepX*0.5:0;
   for(let c=0;c<cols;c++){
    const basePx=(ox+c*stepX+stepX/2+rowShift)%tileW,basePy=(oy+r*stepY+stepY/2)%tileH;
    for(const sm of subs){
     if(sm.nullColor||Number(sm.opacity??1)===0)continue;
     let col=sm.color||lyr.color||"#0f172a";
     if(hasTintedBg&&String(col).toLowerCase()==="#00ff00")col="#228b3b";
     const cp=sm.glyph||sm.unicode;
     const subOx=Number(sm.xOffset||0),subOy=-Number(sm.yOffset||0);
     const angRad=(-Number(sm.angle||0)*Math.PI)/180;
     for(const wx of [-tileW,0,tileW]){
      for(const wy of [-tileH,0,tileH]){
       const px=basePx+wx+subOx,py=basePy+wy+subOy;
       if(px<-20||px>tileW+20||py<-20||py>tileH+20)continue;
       ctx.save();
       ctx.translate(px,py);
       if(angRad)ctx.rotate(angRad);
       if(sm.kind==="vector_motif"&&sm.motif){
        drawCartoMotif(ctx,sm.motif,Number(sm.size||11),col,sm.accentColor);
       }else if(sm.kind==="character_marker"&&cp&&sm.font){
        const sz=Math.max(7,Math.min(20,Number(sm.size||10)));
        ctx.fillStyle=col;ctx.font=`${sz}px "${sm.font}",sans-serif`;ctx.textAlign="center";ctx.textBaseline="middle";
        ctx.fillText(String.fromCodePoint(Number(cp)),0,0);
       }else{
        const rad=Math.max(1.2,Math.min(4,Number(sm.size||3)/2));
        ctx.fillStyle=col;ctx.beginPath();
        if(sm.shape==="square")ctx.rect(-rad,-rad,rad*2,rad*2);
        else ctx.arc(0,0,rad,0,Math.PI*2);
        ctx.fill();
       }
       ctx.restore();
      }
     }
    }
   }
  }
  ctx.restore();
 });
 return ctx.getImageData(0,0,canvas.width,canvas.height);
}
function compositeMarkerIcon(irLayers,imgs){
 const dpr=2,logical=32;
 const canvas=document.createElement("canvas");
 canvas.width=logical*dpr;canvas.height=logical*dpr;
 const ctx=canvas.getContext("2d",{willReadFrequently:true});
 ctx.scale(dpr,dpr);
 ctx.clearRect(0,0,logical,logical);
 const cx=logical/2,cy=logical/2;
 irLayers.forEach((lyr,idx)=>{
  ctx.save();
  ctx.globalAlpha=Math.max(0,Math.min(1,Number(lyr.opacity??1)));
  if(lyr.kind==="picture_marker"&&imgs[idx]){
   const pt=Number(lyr.sizePt||(lyr.size?lyr.size/1.333:6));
   const sz=Math.max(10,Math.min(28,Math.round(pt*2.2)));
   ctx.drawImage(imgs[idx],cx-sz/2,cy-sz/2,sz,sz);
  }else if(lyr.kind==="character_marker"&&(lyr.glyph||lyr.unicode)){
   const sz=Math.max(12,Math.min(26,Number(lyr.size||16)));
   ctx.fillStyle=lyr.color||"#0f172a";
   ctx.font=`${sz}px "${lyr.font||"sans-serif"}",sans-serif`;
   ctx.textAlign="center";ctx.textBaseline="middle";
   ctx.fillText(String.fromCodePoint(Number(lyr.glyph||lyr.unicode)),cx,cy);
  }else if(lyr.kind==="simple_marker"){
   const r=Math.max(3,Math.min(12,Number(lyr.size||10)/2));
   ctx.fillStyle=lyr.color||"#0284c7";
   ctx.strokeStyle=lyr.outlineColor||"#ffffff";
   ctx.lineWidth=Number(lyr.outlineWidth||1);
   ctx.beginPath();
   if(lyr.shape==="square")ctx.rect(cx-r,cy-r,r*2,r*2);
   else if(lyr.shape==="triangle"){ctx.moveTo(cx,cy-r*1.2);ctx.lineTo(cx+r*1.15,cy+r);ctx.lineTo(cx-r*1.15,cy+r);ctx.closePath();}
   else if(lyr.shape==="diamond"){ctx.moveTo(cx,cy-r*1.25);ctx.lineTo(cx+r*1.25,cy);ctx.lineTo(cx,cy+r*1.25);ctx.lineTo(cx-r*1.25,cy);ctx.closePath();}
   else ctx.arc(cx,cy,r,0,Math.PI*2);
   ctx.fill();
   if(ctx.lineWidth>0)ctx.stroke();
  }
  ctx.restore();
 });
 return ctx.getImageData(0,0,canvas.width,canvas.height);
}
function solidTileImage(color,opacity=0.75){
 const dpr=2,sz=16;
 const canvas=document.createElement("canvas");
 canvas.width=sz*dpr;canvas.height=sz*dpr;
 const ctx=canvas.getContext("2d",{willReadFrequently:true});
 ctx.scale(dpr,dpr);
 ctx.clearRect(0,0,sz,sz);
 ctx.globalAlpha=Math.max(0,Math.min(1,Number(opacity??0.75)));
 ctx.fillStyle=color||"#cbd5e1";
 ctx.fillRect(0,0,sz,sz);
 return ctx.getImageData(0,0,canvas.width,canvas.height);
}
function cleanupUnusedImages(m,renderer,fill,shape){
 const active=new Set();
 const patId=renderer.id+"-pat";
 if(m.getLayer(shape)){const icon=m.getLayoutProperty?.(shape,"icon-image");if(typeof icon==="string")active.add(icon);}
 for(const lid of [fill,patId]){
  if(m.getLayer(lid)){
   const pat=m.getPaintProperty?.(lid,"fill-pattern");
   if(typeof pat==="string")active.add(pat);
   else if(Array.isArray(pat)){
    for(const el of pat)if(typeof el==="string"&&renderer._decorImages?.has(el))active.add(el);
   }
  }
 }
 for(const name of renderer._decorImages||[])if(!active.has(name)){
  try{if(m.hasImage?.(name))m.removeImage(name);}catch(_){}
  renderer._decorImages.delete(name);
 }
}
function extractMarkerFillLayers(irLayers){
 return (irLayers||[]).filter(l=>l.kind==="marker_fill"||l.kind==="vector_motif").map(l=>l.kind==="vector_motif"?{kind:"marker_fill",spacingX:Math.max(48,Math.round((Number(l.spacingX)||36)*1.45)),spacingY:Math.max(48,Math.round((Number(l.spacingY)||36)*1.45)),stagger:l.stagger!==false,opacity:Math.min(0.72,Number(l.opacity??0.72)),color:l.color,markers:[l]}:l);
}
const CAT_PAT_MIN_ZOOM=14.8;
const CAT_PAT_PREPARE_ZOOM=14.2;
function detachCatPatZoom(m,renderer){
 if(renderer?._catPatZoomFn&&m?.off){
  try{m.off("moveend",renderer._catPatZoomFn);m.off("zoomend",renderer._catPatZoomFn);}catch(_){}
  renderer._catPatZoomFn=null;
 }
}
function applyCategorizedPatterns(layer,renderer){
 const cat=layer?.categorized;
 const catSyms=layer?.categorizedSymbols;
 if(!cat||!Array.isArray(cat.items)||!cat.items.length||!catSyms||layer.kind!=="polygon")return false;
 const m=renderer?.map?.raw;
 if(!m||typeof m.getLayer!=="function")return false;
 const fill=renderer.id+"-fill",patId=renderer.id+"-pat",lineId=renderer.id+"-line",shape=renderer.id+"-marker";
 if(!m.getLayer(fill))return false;
 if(m.getPaintProperty?.(fill,"fill-pattern"))m.setPaintProperty(fill,"fill-pattern",null);
 const items=layer.nativeMvt?cat.items.slice(0,64):cat.items;
 const catProp=layer.nativeMvt?(layer.nativeCategoryProp||"__gw_category"):cat.field;
 const hasAnyPattern=items.some(it=>{
  const ir=catSyms[String(it.value)];
  const ls=ir?.layers||[];
  return ls.some(l=>l.kind==="marker_fill"||l.kind==="vector_motif"||l.kind==="hatch_fill"||((l.kind==="picture_marker_fill"||l.kind==="picture_fill")&&l.imageDataUrl));
 });
 if(!hasAnyPattern){
  detachCatPatZoom(m,renderer);
  if(m.getLayer(patId))try{m.removeLayer(patId);}catch(_){}
  renderer._catPatSig=null;
  cleanupUnusedImages(m,renderer,fill,shape);
  return false;
 }
 const fillVis=m.getLayoutProperty?.(fill,"visibility")||"visible";
 const sig=[catProp,items.length,layer.opacity??0.92,layer.weight??0.6,items.map(it=>{const v=String(it.value??"");const ir=catSyms[v];return v+":"+(it.color||"")+":"+(ir?.id||ir?.layers?.length||0);}).join("|")].join("#");
 const curZoom=typeof m.getZoom==="function"?m.getZoom():16;
 if(renderer._catPatSig===sig){
  if(m.getLayer(patId)){
   try{m.setLayoutProperty(patId,"visibility",fillVis);}catch(_){}
   return true;
  }
  if(curZoom<CAT_PAT_PREPARE_ZOOM)return true;
 }
 renderer._catPatSig=sig;
 renderer._catPatLayer=layer;
 const strokeExpr=["match",["to-string",["get",catProp]]];
 let hasStrokeMatch=false;
 const seenStroke=new Set();
 for(const it of items){
  const val=String(it.value??"");
  if(!val||seenStroke.has(val))continue;
  seenStroke.add(val);
  const lineLyr=(catSyms[val]?.layers||[]).find(l=>l.kind==="simple_line"&&!l.nullColor&&Number(l.opacity??1)>0);
  if(lineLyr?.color){strokeExpr.push(val,lineLyr.color);hasStrokeMatch=true;}
 }
 if(hasStrokeMatch&&m.getLayer(lineId)){
  strokeExpr.push("#b8b2a6");
  const baseW=Math.max(0.5,Math.min(0.9,Number(layer.weight||0.65)));
  m.setPaintProperty(lineId,"line-color",["case",["boolean",["feature-state","selected"],false],"#ffba30",strokeExpr]);
  m.setPaintProperty(lineId,"line-width",["interpolate",["linear"],["zoom"],10,0.22,13.5,0.42,15.5,baseW,18,Math.min(1.15,baseW*1.35)]);
  m.setPaintProperty(lineId,"line-opacity",0.78);
 }
 const mountOverlay=()=>{
  if(renderer.map?.raw!==m||!m.getLayer(fill)||renderer._catPatSig!==sig)return;
  const token=(renderer._irCatToken=(renderer._irCatToken||0)+1);
  const picUrls=[];
  items.forEach(it=>{
   const ls=catSyms[String(it.value)]?.layers||[];
   ls.forEach(l=>{if((l.kind==="picture_marker_fill"||l.kind==="picture_fill")&&l.imageDataUrl)picUrls.push(l.imageDataUrl);});
  });
  const uniqueUrls=[...new Set(picUrls)];
  Promise.all(uniqueUrls.map(u=>loadIrImage(u))).then(loadedImgs=>{
   if(renderer._irCatToken!==token||renderer.map?.raw!==m||!m.getLayer(fill))return;
   const urlMap=new Map(uniqueUrls.map((u,i)=>[u,loadedImgs[i]]));
   if(!renderer._decorImages)renderer._decorImages=new Set();
   const matchExpr=["match",["to-string",["get",catProp]]];
   const patVals=[];
   const seenVals=new Set();
   for(const it of items){
    const val=String(it.value??"");
    if(!val||seenVals.has(val))continue;
    seenVals.add(val);
    const irLayers=catSyms[val]?.layers||[];
    const hatchFillLayers=irLayers.filter(l=>l.kind==="hatch_fill");
    const markerFillLayers=extractMarkerFillLayers(irLayers);
    const picFillLayers=irLayers.filter(l=>(l.kind==="picture_marker_fill"||l.kind==="picture_fill")&&l.imageDataUrl);
    if(!hatchFillLayers.length&&!markerFillLayers.length&&!picFillLayers.length)continue;
    const imgs=picFillLayers.map(l=>urlMap.get(l.imageDataUrl)||null);
    const key=["catpat2",val,...hatchFillLayers.map(l=>[l.angle||0,l.spacingPt||l.spacing||9,l.color||"",l.width||0.75]),...markerFillLayers.map(l=>[l.spacingX||0,l.spacingY||0,l.stagger?1:0,l.color||"",(l.markers||[]).map(x=>[x.kind,x.motif||x.glyph||"",x.color||"",x.size||0])]),...picFillLayers.map(l=>(l.imageDataUrl||"").slice(-16))];
    const name=imageId(renderer,"catpat",key);
    if(!m.hasImage?.(name)){
     const pic=compositeFillPattern(null,hatchFillLayers,picFillLayers,imgs,markerFillLayers);
     m.addImage(name,pic,{pixelRatio:2});
    }
    renderer._decorImages.add(name);
    matchExpr.push(val,name);
    patVals.push(val);
   }
   if(patVals.length&&matchExpr.length>=4){
    matchExpr.push(matchExpr[3]);
    const origFill=m.getLayer(fill);
    const patFilter=["in",["to-string",["get",catProp]],["literal",patVals]];
    const combinedFilter=origFill.filter?["all",origFill.filter,patFilter]:patFilter;
    const layerOp=Number.isFinite(layer.opacity)?Math.max(0.15,Math.min(0.9,layer.opacity)):0.88;
    const vis=m.getLayoutProperty?.(fill,"visibility")||"visible";
    const opExpr=["interpolate",["linear"],["zoom"],CAT_PAT_MIN_ZOOM,0,CAT_PAT_MIN_ZOOM+0.6,layerOp];
    if(!m.getLayer(patId)){
     const def={id:patId,type:"fill",source:origFill.source,minzoom:CAT_PAT_MIN_ZOOM,filter:combinedFilter,layout:{visibility:vis},paint:{"fill-pattern":matchExpr,"fill-opacity":opExpr}};
     const srcLyr=origFill.sourceLayer||origFill["source-layer"];if(srcLyr)def["source-layer"]=srcLyr;
     const beforeId=m.getLayer(lineId)?lineId:undefined;
     m.addLayer(def,beforeId);
    }else{
     m.setFilter(patId,combinedFilter);
     m.setLayoutProperty(patId,"visibility",vis);
     m.setPaintProperty(patId,"fill-pattern",matchExpr);
     m.setPaintProperty(patId,"fill-opacity",opExpr);
    }
   }
   cleanupUnusedImages(m,renderer,fill,shape);
  });
 };
 detachCatPatZoom(m,renderer);
 if(curZoom>=CAT_PAT_PREPARE_ZOOM){
  mountOverlay();
 }else if(typeof m.on==="function"){
  renderer._catPatZoomFn=()=>{
   if(renderer.map?.raw!==m||!m.getLayer(fill)){detachCatPatZoom(m,renderer);return;}
   if(typeof m.getZoom==="function"&&m.getZoom()>=CAT_PAT_PREPARE_ZOOM){
    detachCatPatZoom(m,renderer);
    if(!m.getLayer(patId)&&renderer._catPatSig===sig)mountOverlay();
   }
  };
  m.on("moveend",renderer._catPatZoomFn);
  m.on("zoomend",renderer._catPatZoomFn);
 }
 return true;
}
function applySymbolIR(layer,renderer){
 const ir=layer?.symbolIR;
 if(!ir||!Array.isArray(ir.layers)||!ir.layers.length)return false;
 if(layer.advanced||layer.categorized)return false;
 const m=renderer?.map?.raw;
 if(!m||typeof m.getLayer!=="function")return false;
 const fill=renderer.id+"-fill",line=renderer.id+"-line",circle=renderer.id+"-circle",shape=renderer.id+"-marker";
 const kind=layer.kind;
 const layerOp=Number.isFinite(layer.opacity)?Math.max(0,Math.min(1,layer.opacity)):1;
 const irLayers=ir.layers;
 const fillLyr=irLayers.find(l=>l.kind==="simple_fill"&&!l.nullColor&&Number(l.opacity??1)>0);
 const lineLyr=irLayers.find(l=>l.kind==="simple_line"&&!l.nullColor)||irLayers.find(l=>(l.kind==="hash_line"||l.kind==="marker_line")&&!l.nullColor);
 const hatchFillLayers=irLayers.filter(l=>l.kind==="hatch_fill");
 const markerFillLayers=extractMarkerFillLayers(irLayers);
 const picFillLayers=irLayers.filter(l=>(l.kind==="picture_marker_fill"||l.kind==="picture_fill")&&l.imageDataUrl);
 const markerLayers=irLayers.filter(l=>l.kind==="picture_marker"||l.kind==="character_marker"||l.kind==="simple_marker");

 // 1. Line / Polygon outline
 if(m.getLayer(line)){
  if(lineLyr){
   const dash=Array.isArray(lineLyr.dash)&&lineLyr.dash.length?lineLyr.dash:null;
   m.setPaintProperty(line,"line-dasharray",dash);
   const selected=["case",["boolean",["feature-state","selected"],false],"#ffba30",lineLyr.color||"#636363"];
   m.setPaintProperty(line,"line-color",selected);
   m.setPaintProperty(line,"line-width",Math.max(0.55,Number(lineLyr.width||0.6)));
   m.setPaintProperty(line,"line-opacity",Math.max(0,Math.min(1,layerOp*Number(lineLyr.opacity??1))));
  }else if(kind==="polygon"){
   m.setPaintProperty(line,"line-dasharray",null);
   m.setPaintProperty(line,"line-opacity",0);
  }
 }

 // 2. Polygon fill (solid or composited HiDPI hatch_fill + picture_marker_fill pattern)
 if(m.getLayer(fill)&&kind==="polygon"){
  if(picFillLayers.length||hatchFillLayers.length||markerFillLayers.length){
   const token=(renderer._irToken=(renderer._irToken||0)+1);
   Promise.all(picFillLayers.map(l=>loadIrImage(l.imageDataUrl))).then(imgs=>{
    if(renderer._irToken!==token||renderer.map?.raw!==m||!m.getLayer(fill))return;
    if(picFillLayers.length&&!imgs.filter(Boolean).length&&!hatchFillLayers.length&&!markerFillLayers.length)return;
    const key=[layer.symbolId||"",fillLyr?.color||"",fillLyr?.opacity??1,...hatchFillLayers.map(l=>[l.angle||0,l.spacingPt||l.spacing||8,l.color||"",l.width||0.8]),...markerFillLayers.map(l=>[l.spacingX||0,l.spacingY||0,l.color||"",(l.markers||[]).length]),...picFillLayers.map(l=>[l.sizePt||0,l.xSepPt||0,l.ySepPt||0,l.xOffsetPt||0,l.yOffsetPt||0,l.opacity??1,(l.imageDataUrl||"").length,(l.imageDataUrl||"").slice(-24)])];
    const name=imageId(renderer,"irfill",key);
    if(!m.hasImage?.(name)){
     const pic=compositeFillPattern(fillLyr,hatchFillLayers,picFillLayers,imgs,markerFillLayers);
     m.addImage(name,pic,{pixelRatio:2});
    }
    if(!renderer._decorImages)renderer._decorImages=new Set();
    renderer._decorImages.add(name);
    m.setPaintProperty(fill,"fill-pattern",name);
    m.setPaintProperty(fill,"fill-opacity",layerOp);
    cleanupUnusedImages(m,renderer,fill,shape);
   });
  }else{
   m.setPaintProperty(fill,"fill-pattern",null);
   if(fillLyr?.color){
    m.setPaintProperty(fill,"fill-color",["case",["boolean",["feature-state","selected"],false],"#ffba30",fillLyr.color]);
    m.setPaintProperty(fill,"fill-opacity",Math.max(0,Math.min(1,layerOp*Number(fillLyr.opacity??1))));
   }else{m.setPaintProperty(fill,"fill-opacity",0);}
  }
 }

 // 3. Point marker (picture_marker / character_marker / simple_marker)
 if(kind==="point"&&m.getLayer(circle)&&markerLayers.length){
  const needsIcon=markerLayers.some(l=>l.kind==="picture_marker"||l.kind==="character_marker"||(l.kind==="simple_marker"&&l.shape&&l.shape!=="circle"));
  if(needsIcon){
   const token=(renderer._irMarkToken=(renderer._irMarkToken||0)+1);
   Promise.all(markerLayers.map(l=>l.imageDataUrl?loadIrImage(l.imageDataUrl):Promise.resolve(null))).then(imgs=>{
    if(renderer._irMarkToken!==token||renderer.map?.raw!==m||!m.getLayer(circle))return;
    const key=[layer.symbolId||"",...markerLayers.map(l=>[l.kind,l.color||"",l.size||0,l.glyph||0,(l.imageDataUrl||"").slice(-24)])];
    const name=imageId(renderer,"irmark",key);
    if(!m.hasImage?.(name)){
     const pic=compositeMarkerIcon(markerLayers,imgs);
     m.addImage(name,pic,{pixelRatio:2});
    }
    if(!renderer._decorImages)renderer._decorImages=new Set();
    renderer._decorImages.add(name);
    const original=m.getLayer(circle);
    const def={id:shape,type:"symbol",source:original.source,
     layout:{"icon-image":name,"icon-allow-overlap":true,"icon-ignore-placement":true},
     paint:{"icon-opacity":["case",["boolean",["feature-state","selected"],false],0,layerOp]}};
    const srcLyr=original.sourceLayer||original["source-layer"];if(srcLyr)def["source-layer"]=srcLyr;
    if(original.minzoom!=null)def.minzoom=original.minzoom;
    if(original.filter)def.filter=original.filter;
    if(!m.getLayer(shape))m.addLayer(def);
    else{
     m.setLayoutProperty(shape,"icon-image",name);
     m.setPaintProperty(shape,"icon-opacity",["case",["boolean",["feature-state","selected"],false],0,layerOp]);
    }
    m.setPaintProperty(circle,"circle-opacity",["case",["boolean",["feature-state","selected"],false],1,0]);
    cleanupUnusedImages(m,renderer,fill,shape);
   });
  }else if(m.getLayer(shape)){
   m.removeLayer(shape);
   m.setPaintProperty(circle,"circle-opacity",layerOp);
  }
 }
 return true;
}
function clearDecorationsIfNeeded(layer,renderer){
 const m=renderer?.map?.raw;
 if(!m||typeof m.getLayer!=="function")return;
 const fill=renderer.id+"-fill",pat=renderer.id+"-pat",line=renderer.id+"-line",circle=renderer.id+"-circle",shape=renderer.id+"-marker";
 detachCatPatZoom(m,renderer);
 renderer._catPatSig=null;
 if(m.getLayer(pat))try{m.removeLayer(pat);}catch(_){}
 if(m.getLayer(fill)&&m.getPaintProperty?.(fill,"fill-pattern"))m.setPaintProperty(fill,"fill-pattern",null);
 if(m.getLayer(line)&&m.getPaintProperty?.(line,"line-dasharray"))m.setPaintProperty(line,"line-dasharray",null);
 if(m.getLayer(shape)){
  m.removeLayer(shape);
  if(m.getLayer(circle))m.setPaintProperty(circle,"circle-opacity",layer?.opacity??1);
 }
 cleanupUnusedImages(m,renderer,fill,shape);
}
function apply(layer,renderer){
 if(layer?.categorized&&layer?.categorizedSymbols&&layer.kind==="polygon"){
  if(renderer)renderer._decorLayer=layer;
  if(applyCategorizedPatterns(layer,renderer))return true;
 }
 if(layer?.symbolIR?.layers?.length&&!layer.advanced&&!layer.categorized){
  if(renderer)renderer._decorLayer=layer;
  return applySymbolIR(layer,renderer);
 }
 if(!layer?.decoration){
  clearDecorationsIfNeeded(layer,renderer);
  return false;
 }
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
  const srcLyr=original.sourceLayer||original["source-layer"];if(srcLyr)def["source-layer"]=srcLyr;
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
 detachCatPatZoom(m,renderer);
 renderer._catPatSig=null;
 const pat=renderer.id+"-pat";
 if(m.getLayer(pat))try{m.removeLayer(pat);}catch(_){}
 const id=renderer.id+"-marker";
 if(m.getLayer(id))m.removeLayer(id);
 for(const name of renderer._decorImages||[])try{if(m.hasImage?.(name))m.removeImage(name);}catch(_){}
 renderer._decorImages?.clear();
}
const _swatchCache=new Map();
function renderSwatchDataUrl(ir,kind="polygon",w=26,h=15,fallbackColor="",fillOpacity=0.72,dprOverride=2){
 if(typeof document==="undefined"||!document.createElement)return "";
 const layers=Array.isArray(ir?.layers)?ir.layers:[];
 const dpr=Math.max(1,Math.min(8,Number(dprOverride)||2));const key=JSON.stringify([kind,w,h,dpr,fallbackColor,fillOpacity,layers.map(l=>[l.kind,l.color,l.nullColor,l.opacity,l.width,l.dash,l.angle,l.stagger,(l.markers||[]).map(m=>[m.kind,m.motif||"",m.font,m.glyph||m.unicode,m.color,m.accentColor||"",m.size])])]);
 if(_swatchCache.has(key))return _swatchCache.get(key);
 const W=Math.max(14,Math.round(w)),H=Math.max(10,Math.round(h));
 const canvas=document.createElement("canvas");
 canvas.width=W*dpr;canvas.height=H*dpr;
 const ctx=canvas.getContext("2d");
 if(!ctx)return "";
 ctx.scale(dpr,dpr);
 ctx.clearRect(0,0,W,H);
 const fillLyr=layers.find(l=>l.kind==="simple_fill"&&!l.nullColor&&Number(l.opacity??1)>0);
 const lineLyr=layers.find(l=>(l.kind==="simple_line"||l.kind==="hash_line"||l.kind==="marker_line")&&!l.nullColor);
 const hatchLs=layers.filter(l=>l.kind==="hatch_fill");
 const mkFillLs=extractMarkerFillLayers(layers);
 const mkLs=layers.filter(l=>l.kind==="character_marker"||l.kind==="simple_marker");
 if(kind==="polygon"){
  const hasPat=hatchLs.length||mkFillLs.length;
  const bgCol=fillLyr?.color||(fallbackColor||"");
  const bgOp=fillLyr?Number(fillLyr.opacity??1):(bgCol?Math.max(0.1,Math.min(1,Number(fillOpacity??0.65))):0);
  if(bgCol&&bgOp>0){
   ctx.save();ctx.globalAlpha=bgOp;ctx.fillStyle=bgCol;ctx.fillRect(0.5,0.5,W-1,H-1);ctx.restore();
  }
  hatchLs.forEach(hl=>{
   ctx.save();ctx.strokeStyle=hl.color||"#475569";ctx.lineWidth=Math.max(0.6,Number(hl.width||0.7));
   const ang=Number(hl.angle||45);const rad=(-ang*Math.PI)/180;
   ctx.translate(W/2,H/2);ctx.rotate(rad);
   for(let y=-W;y<=W;y+=4.5){ctx.beginPath();ctx.moveTo(-W,y);ctx.lineTo(W,y);ctx.stroke();}
   ctx.restore();
  });
  if(mkFillLs.length){
   const lyr=mkFillLs[0];
   const subs=Array.isArray(lyr.markers)&&lyr.markers.length?lyr.markers:[{kind:"simple_marker",size:2.5,color:lyr.color||"#228b3b"}];
   const isEmblem=subs.some(sm=>sm.kind==="vector_motif"&&sm.emblem);
   const pts=isEmblem?[[W*0.5,H*0.52]]:(W>=22?[[W*0.29,H*0.56],[W*0.71,H*0.46]]:[[W*0.5,H*0.52]]);
   const tinted=!fillLyr&&Boolean(fallbackColor);
   ctx.save();
   for(const [px,py] of pts){
    for(const sm of subs){
     if(sm.nullColor||Number(sm.opacity??1)===0)continue;
     let col=sm.color||lyr.color||"#228b3b";
     if(tinted&&String(col).toLowerCase()==="#00ff00")col="#228b3b";
     const cp=sm.glyph||sm.unicode;
     if(sm.kind==="vector_motif"&&sm.motif){
      ctx.save();ctx.translate(px,py);
      const sz=isEmblem?Math.max(8,Math.min(H-3,10.5)):Math.max(6.5,Math.min(H-4,8.5));
      drawCartoMotif(ctx,sm.motif,sz,col,sm.accentColor);
      ctx.restore();
     }else if(sm.kind==="character_marker"&&cp&&sm.font){
      const sz=Math.max(8,Math.min(H-2,Number(sm.size||10)*0.82));
      ctx.fillStyle=col;ctx.font=`${sz}px "${sm.font}",sans-serif`;ctx.textAlign="center";ctx.textBaseline="middle";
      ctx.fillText(String.fromCodePoint(Number(cp)),px,py);
     }else{
      ctx.fillStyle=col;ctx.beginPath();ctx.arc(px,py,1.8,0,Math.PI*2);ctx.fill();
     }
    }
   }
   ctx.restore();
  }
  const strokeCol=(lineLyr?.color)||(!bgCol||bgOp<=0.2?(fallbackColor||"#64748b"):"rgba(15,23,42,0.24)");
  ctx.save();
  ctx.strokeStyle=strokeCol;
  ctx.lineWidth=bgOp<=0.2?1.2:0.75;
  ctx.strokeRect(0.75,0.75,W-1.5,H-1.5);
  ctx.restore();
 }else if(kind==="line"){
  const col=lineLyr?.color||fallbackColor||"#0f172a";
  const lw=Math.max(1.0,Math.min(3.2,Number(lineLyr?.width||1.4)));
  ctx.save();
  ctx.strokeStyle=col;ctx.lineWidth=lw;ctx.lineCap="butt";
  if(Array.isArray(lineLyr?.dash)&&lineLyr.dash.length){
   ctx.setLineDash(lineLyr.dash.map(v=>Math.max(1,Math.min(7,Number(v)*0.65))));
  }
  ctx.beginPath();ctx.moveTo(1.5,H/2);ctx.lineTo(W-1.5,H/2);ctx.stroke();
  ctx.restore();
 }else{
  const sm=mkLs[0];
  const col=sm?.color||fallbackColor||"#0284c7";
  ctx.save();
  if(sm?.kind==="character_marker"&&(sm.glyph||sm.unicode)&&sm.font){
   const sz=Math.max(9,Math.min(H-2,Number(sm.size||11)*0.85));
   ctx.fillStyle=col;ctx.font=`${sz}px "${sm.font}",sans-serif`;ctx.textAlign="center";ctx.textBaseline="middle";
   ctx.fillText(String.fromCodePoint(Number(sm.glyph||sm.unicode)),W/2,H/2);
  }else{
   ctx.fillStyle=col;ctx.strokeStyle=sm?.outlineColor||"#ffffff";ctx.lineWidth=0.9;
   ctx.beginPath();ctx.arc(W/2,H/2,Math.min(4.2,H*0.32),0,Math.PI*2);ctx.fill();ctx.stroke();
  }
  ctx.restore();
 }
 const url=canvas.toDataURL("image/png");
 if(_swatchCache.size>256)_swatchCache.clear();
 _swatchCache.set(key,url);
 return url;
}
const _exportPatCache=new Map();
function buildExportPatternCanvas(ir,fallbackColor="",fillOpacity=0.72){
 if(typeof document==="undefined"||!document.createElement)return null;
 const layers=Array.isArray(ir?.layers)?ir.layers:[];
 if(!layers.length)return null;
 const hatchLs=layers.filter(l=>l.kind==="hatch_fill");
 const mkLs=extractMarkerFillLayers(layers);
 if(!hatchLs.length&&!mkLs.length)return null;
 const key=JSON.stringify([fallbackColor,layers.map(l=>[l.kind,l.color,l.opacity,l.width,l.angle,l.spacing,l.spacingX,l.spacingY,l.stagger,(l.markers||[]).map(m=>[m.kind,m.motif||"",m.font,m.glyph||m.unicode,m.color,m.accentColor||"",m.size])])]);
 if(_exportPatCache.has(key))return _exportPatCache.get(key);
 // Build transparent-background HiDPI (2x) pattern tile reusing compositeFillPattern
 const normHatch=hatchLs.map(l=>({...l,spacing:Math.max(11,Math.round(Number(l.spacing||9)*1.35)),width:Math.max(0.65,Math.min(0.95,Number(l.width||0.8))),opacity:Math.min(0.42,Number(l.opacity??0.42))}));
 const normMk=mkLs.map(l=>{
  const hasMotif=Array.isArray(l.markers)&&l.markers.some(m=>m.kind==="vector_motif");
  if(hasMotif){
   return {...l,spacingX:Math.max(48,Math.round(Number(l.spacingX||34)*1.45)),spacingY:Math.max(48,Math.round(Number(l.spacingY||34)*1.45)),opacity:Math.min(0.75,Number(l.opacity??0.75))};
  }
  return l;
 });
 const imgData=compositeFillPattern(null,normHatch,[],[],normMk);
 if(!imgData)return null;
 const c=document.createElement("canvas");
 c.width=imgData.width;c.height=imgData.height;
 const g=c.getContext("2d");
 if(!g)return null;
 g.putImageData(imgData,0,0);
 if(_exportPatCache.size>128)_exportPatCache.clear();
 _exportPatCache.set(key,c);
 return c;
}
window.GWDecor07=Object.freeze({normalize,assertCompatible,apply,dispose,renderSwatchDataUrl,buildExportPatternCanvas,drawCartoMotif,MARKERS,DASH,PATTERNS});
})();