/* B07 consolidated symbol library manager (ztgeo_desktop layout parity + ZEROGIS UI tokens),
 * graduated/categorized renderers, and offline labeling UI.
 * No layout stylesheet mutations, no Qt dependency, and no source dataset writes. */
(()=>{
"use strict";
const C=()=>window.GWStyle07Core;
const MODE=["single","categorized","graduatedColor","graduatedSymbol","proportionalSymbol","rules"];
const TYPE_TABS=Object.freeze([
 {id:"all",label:"全部"},
 {id:"marker",label:"标记"},
 {id:"line",label:"线"},
 {id:"fill",label:"填充"},
 {id:"ramp",label:"色带"},
 {id:"text_format",label:"文本格式"},
 {id:"label_settings",label:"标注设置"},
 {id:"legend_patch",label:"图例图斑形状"}
]);
const NEW_ITEM_COMMANDS=Object.freeze([
 {id:"marker_symbol",menuText:"标记...",title:"新建标记符号",category:"marker",sepAfter:false},
 {id:"line_symbol",menuText:"线...",title:"新建线符号",category:"line",sepAfter:false},
 {id:"fill_symbol",menuText:"填充...",title:"新建填充符号",category:"fill",sepAfter:true},
 {id:"gradient_ramp",menuText:"渐变色带...",title:"新建渐变色带",category:"ramp",sepAfter:false},
 {id:"preset_ramp",menuText:"颜色预设...",title:"新建预设色带",category:"ramp",sepAfter:false},
 {id:"random_ramp",menuText:"随机...",title:"新建随机色带",category:"ramp",sepAfter:false},
 {id:"cpt_city_ramp",menuText:"色带目录: cpt-city...",title:"新建 cpt-city 色带",category:"ramp",sepAfter:false},
 {id:"color_brewer_ramp",menuText:"色带目录: ColorBrewer...",title:"新建 ColorBrewer 色带",category:"ramp",sepAfter:true},
 {id:"text_format",menuText:"文本格式...",title:"新建文本格式",category:"text_format",sepAfter:false},
 {id:"point_label",menuText:"点标注设置...",title:"新建点标注设置",category:"label_settings",geomType:"point",sepAfter:false},
 {id:"line_label",menuText:"线标注设置...",title:"新建线标注设置",category:"label_settings",geomType:"line",sepAfter:false},
 {id:"polygon_label",menuText:"多边形标注设置...",title:"新建多边形标注设置",category:"label_settings",geomType:"polygon",sepAfter:true},
 {id:"marker_patch",menuText:"标记图例图斑形状...",title:"新建标记图例图斑形状",category:"legend_patch",geomType:"point",sepAfter:false},
 {id:"line_patch",menuText:"线图例图斑形状...",title:"新建线图例图斑形状",category:"legend_patch",geomType:"line",sepAfter:false},
 {id:"fill_patch",menuText:"填充图例图斑形状...",title:"新建填充图例图斑形状",category:"legend_patch",geomType:"polygon",sepAfter:false}
]);
const BREWER_SCHEMES=Object.freeze({
 YlGnBu:["#ffffd9","#c7e9b4","#41b6c4","#1d91c0","#081d58"],
 RdYlBu:["#d73027","#fc8d59","#ffffbf","#91bfdb","#4575b4"],
 Spectral:["#9e0142","#f46d43","#ffffbf","#66c2a5","#5e4fa2"],
 Viridis:["#440154","#3b528b","#21918c","#5ec962","#fde725"],
 Blues:["#eff3ff","#bdd7e7","#6baed6","#3182bd","#08519c"],
 Reds:["#fee5d9","#fcae91","#fb6a4a","#de2d26","#a50f15"],
 Greens:["#edf8e9","#bae4b3","#74c476","#31a354","#006d2c"]
});
const CPT_CATALOG=Object.freeze([
 {id:"dem-elevation",name:"地形高程 (DEM Elevation)",group:"地形高程",stops:["#2fb673","#a8d96c","#f3e576","#d9934c","#8c512a"]},
 {id:"bathy-ocean",name:"海洋水深 (Deep Bathymetry)",group:"海洋水深",stops:["#041f4a","#0c4c8a","#1d81b8","#53b4d9","#c7eefc"]},
 {id:"thermal-temp",name:"温度气象 (Thermal Anomaly)",group:"温度气象",stops:["#1b365d","#3b7ea1","#f2c14e","#e86f2c","#b81d13"]},
 {id:"cadastral-heat",name:"权籍密度 (Cadastral Density)",group:"光谱色系",stops:["#eef6fb","#8ecae6","#219ebc","#023047","#ffb703"]}
]);
const CATALOG_STORAGE_KEY="zerogis-symbol-manager-v2";
const esc=s=>String(s??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));

function defaultCatalog(){
 return {
  databases:[
   {id:"default",name:"默认",builtin:true},
   {id:"project",name:"项目样式",builtin:true}
  ],
  activeDb:"default",
  tags:["彩色","灰度","示例","地形","权籍地籍","行政界线"],
  smartGroups:[
   {id:"sg-point",name:"点状符号",ruleType:"category",ruleValue:"marker"},
   {id:"sg-line",name:"线状符号",ruleType:"category",ruleValue:"line"},
   {id:"sg-fill",name:"面状填充",ruleType:"category",ruleValue:"fill"},
   {id:"sg-ramp",name:"色带与渐变",ruleType:"category",ruleValue:"ramp"},
   {id:"sg-cadastral",name:"权籍常用",ruleType:"tag",ruleValue:"权籍地籍"}
  ],
  items:[
   {id:"sym-pt-black",name:"黑色圆点",category:"marker",db:"default",favorite:false,tags:["灰度","示例"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#20344d",opacity:0.9,radius:6,weight:1.5,decoration:{marker:"circle",strokeColor:"#ffffff",strokeWidth:1.2,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-white",name:"白色圆点",category:"marker",db:"default",favorite:false,tags:["灰度","示例"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#f8fafc",opacity:0.95,radius:6,weight:1.5,decoration:{marker:"circle",strokeColor:"#20344d",strokeWidth:1.8,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-blue",name:"蓝色圆点",category:"marker",db:"default",favorite:true,tags:["彩色","示例"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#217fe8",opacity:0.9,radius:6.5,weight:1.5,decoration:{marker:"circle",strokeColor:"#ffffff",strokeWidth:1.4,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-green",name:"绿色圆点",category:"marker",db:"default",favorite:false,tags:["彩色","地形"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#2fb673",opacity:0.9,radius:6.5,weight:1.5,decoration:{marker:"circle",strokeColor:"#ffffff",strokeWidth:1.4,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-red",name:"红色圆点",category:"marker",db:"default",favorite:true,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#e03131",opacity:0.92,radius:6.5,weight:1.5,decoration:{marker:"circle",strokeColor:"#ffffff",strokeWidth:1.5,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-jzd",name:"界址点方形标",category:"marker",db:"default",favorite:true,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#d9480f",opacity:0.95,radius:6,weight:1.5,decoration:{marker:"square",strokeColor:"#ffffff",strokeWidth:1.5,dash:"solid",pattern:"solid"}}},
   {id:"sym-pt-ctrl",name:"测绘控制点三角",category:"marker",db:"default",favorite:false,tags:["彩色","地形","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#1971c2",opacity:0.95,radius:7,weight:1.5,decoration:{marker:"triangle",strokeColor:"#ffffff",strokeWidth:1.5,dash:"solid",pattern:"solid"}}},
   {id:"sym-ln-black-dash",name:"黑色虚线",category:"line",db:"default",favorite:false,tags:["灰度","示例"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#20344d",opacity:0.9,radius:5.5,weight:2.4,decoration:{marker:"circle",strokeColor:"#20344d",strokeWidth:2.4,dash:"dash",pattern:"solid"}}},
   {id:"sym-ln-blue-dash",name:"蓝色虚线",category:"line",db:"default",favorite:false,tags:["彩色","示例"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#217fe8",opacity:0.9,radius:5.5,weight:2.4,decoration:{marker:"circle",strokeColor:"#217fe8",strokeWidth:2.4,dash:"dash",pattern:"solid"}}},
   {id:"sym-ln-green-dash",name:"绿色虚线",category:"line",db:"default",favorite:false,tags:["彩色","地形"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#2fb673",opacity:0.9,radius:5.5,weight:2.4,decoration:{marker:"circle",strokeColor:"#2fb673",strokeWidth:2.4,dash:"dash",pattern:"solid"}}},
   {id:"sym-ln-red-dash",name:"红色虚线",category:"line",db:"default",favorite:true,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#e03131",opacity:0.95,radius:5.5,weight:2.5,decoration:{marker:"circle",strokeColor:"#e03131",strokeWidth:2.5,dash:"dash",pattern:"solid"}}},
   {id:"sym-ln-zdhx",name:"宗地界址红线",category:"line",db:"default",favorite:true,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#d93829",opacity:0.95,radius:5.5,weight:2.8,decoration:{marker:"circle",strokeColor:"#d93829",strokeWidth:2.8,dash:"solid",pattern:"solid"}}},
   {id:"sym-ln-xzjx",name:"行政区划点划线",category:"line",db:"default",favorite:true,tags:["彩色","行政界线"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#6741d9",opacity:0.9,radius:5.5,weight:2.6,decoration:{marker:"circle",strokeColor:"#6741d9",strokeWidth:2.6,dash:"dashdot",pattern:"solid"}}},
   {id:"sym-fl-zddy",name:"宗地权属蓝透填充",category:"fill",db:"default",favorite:true,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#4f9ed9",opacity:0.55,radius:5.5,weight:1.8,decoration:{marker:"circle",strokeColor:"#1864ab",strokeWidth:1.8,dash:"solid",pattern:"solid"}}},
   {id:"sym-fl-jbnt",name:"基本农田保护斜线面",category:"fill",db:"default",favorite:true,tags:["彩色","地形","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#51cf66",opacity:0.65,radius:5.5,weight:1.6,decoration:{marker:"circle",strokeColor:"#2b8a3e",strokeWidth:1.6,dash:"solid",pattern:"diagonal"}}},
   {id:"sym-fl-jsyd",name:"建设用地网格填充",category:"fill",db:"default",favorite:false,tags:["彩色","权籍地籍"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#f08c00",opacity:0.6,radius:5.5,weight:1.6,decoration:{marker:"circle",strokeColor:"#d9480f",strokeWidth:1.6,dash:"solid",pattern:"crosshatch"}}},
   {id:"sym-fl-water",name:"水系散点纹理面",category:"fill",db:"default",favorite:false,tags:["彩色","地形"],preset:{schema:"zerogis.symbol-preset",version:1,color:"#339af0",opacity:0.65,radius:5.5,weight:1.4,decoration:{marker:"circle",strokeColor:"#1c7ed6",strokeWidth:1.4,dash:"solid",pattern:"dots"}}},
   {id:"sym-rmp-blue",name:"蓝色系",category:"ramp",db:"default",favorite:true,tags:["彩色","示例"],ramp:{subType:"gradient_ramp",stops:["#e6f4ff","#69b1ff","#217fe8","#0958d9","#002c8c"]}},
   {id:"sym-rmp-gy",name:"灰黄色带",category:"ramp",db:"default",favorite:false,tags:["彩色","地形"],ramp:{subType:"gradient_ramp",stops:["#2fb673","#8fd16a","#f0c954","#e25837"]}},
   {id:"sym-rmp-brewer",name:"ColorBrewer 光谱分级",category:"ramp",db:"default",favorite:true,tags:["彩色","示例"],ramp:{subType:"color_brewer_ramp",scheme:"Spectral",stops:["#9e0142","#f46d43","#ffffbf","#66c2a5","#5e4fa2"]}},
   {id:"sym-rmp-dem",name:"cpt-city 地形高程",category:"ramp",db:"default",favorite:false,tags:["彩色","地形"],ramp:{subType:"cpt_city_ramp",catalogId:"dem-elevation",stops:["#2fb673","#a8d96c","#f3e576","#d9934c","#8c512a"]}},
   {id:"sym-txt-default",name:"默认文本",category:"text_format",db:"default",favorite:true,tags:["示例","权籍地籍"],textFormat:{font:"sans",size:13,color:"#1e293b",halo:"#ffffff",haloWidth:1.5}},
   {id:"sym-txt-cadastral",name:"权籍宗地号注记格式",category:"text_format",db:"default",favorite:true,tags:["彩色","权籍地籍"],textFormat:{font:"sans",size:14,color:"#b91c1c",halo:"#ffffff",haloWidth:2}},
   {id:"sym-lbl-point",name:"控制点高程标注设置",category:"label_settings",db:"default",favorite:false,tags:["地形"],labelSettings:{geomType:"point",placement:"point",font:"sans",size:12,color:"#0f4c81",halo:"#ffffff",haloWidth:1.5,prefix:"● ",suffix:"",rotation:0,offsetX:0,offsetY:-8}},
   {id:"sym-lbl-line",name:"道路/界址线走向标注设置",category:"label_settings",db:"default",favorite:false,tags:["行政界线"],labelSettings:{geomType:"line",placement:"line",font:"sans",size:12,color:"#374151",halo:"#ffffff",haloWidth:1.5,prefix:"",suffix:"",rotation:0,offsetX:0,offsetY:0}},
   {id:"sym-lbl-poly",name:"宗地权属多边形标注设置",category:"label_settings",db:"default",favorite:true,tags:["权籍地籍"],labelSettings:{geomType:"polygon",placement:"polygon",font:"sans",size:13,color:"#7c2d12",halo:"#ffffff",haloWidth:2,prefix:"【",suffix:"】",rotation:0,offsetX:0,offsetY:0}},
   {id:"sym-pat-marker",name:"标准标记图例图斑",category:"legend_patch",db:"default",favorite:false,tags:["示例"],patch:{geomType:"point",shape:"cluster",color:"#217fe8",strokeColor:"#ffffff",strokeWidth:1.5}},
   {id:"sym-pat-line",name:"折线图例图斑形状",category:"legend_patch",db:"default",favorite:false,tags:["示例","行政界线"],patch:{geomType:"line",shape:"zigzag",color:"#d93829",strokeColor:"#d93829",strokeWidth:2.4}},
   {id:"sym-pat-fill",name:"标准多边形图例图斑",category:"legend_patch",db:"default",favorite:false,tags:["示例","权籍地籍"],patch:{geomType:"polygon",shape:"cadastral",color:"#4f9ed9",strokeColor:"#1864ab",strokeWidth:1.8}}
  ]
 };
}

function loadCatalogState(){
 const base=defaultCatalog();
 try{
  if(typeof localStorage!=="undefined"){
   const raw=localStorage.getItem(CATALOG_STORAGE_KEY);
   if(raw){
    const parsed=JSON.parse(raw);
    if(parsed&&Array.isArray(parsed.items)){
     base.databases=Array.isArray(parsed.databases)&&parsed.databases.length?parsed.databases:base.databases;
     base.activeDb=parsed.activeDb||"default";
     base.tags=Array.isArray(parsed.tags)&&parsed.tags.length?parsed.tags:base.tags;
     base.smartGroups=Array.isArray(parsed.smartGroups)&&parsed.smartGroups.length?parsed.smartGroups:base.smartGroups;
     base.items=parsed.items;
    }
   }
  }
 }catch(_){}
 try{
  if(window.GWB07Library?.read){
   const lib=window.GWB07Library.read();
   for(const entry of lib.entries||[]){
    const cat=entry.kind==="point"?"marker":entry.kind==="line"?"line":"fill";
    const exists=base.items.find(it=>it.category===cat&&it.name.toLowerCase()===entry.name.toLowerCase());
    if(exists){exists.preset=entry.preset;}
    else{
     base.items.push({
      id:"b07-"+cat+"-"+entry.name,
      name:entry.name,
      category:cat,
      db:"project",
      favorite:true,
      tags:["权籍地籍"],
      preset:entry.preset
     });
    }
   }
  }
 }catch(_){}
 return base;
}

function saveCatalogState(state){
 try{
  if(typeof localStorage!=="undefined"){
   localStorage.setItem(CATALOG_STORAGE_KEY,JSON.stringify({
    databases:state.databases,
    activeDb:state.activeDb,
    tags:state.tags,
    smartGroups:state.smartGroups,
    items:state.items
   }));
  }
 }catch(_){}
}

function syncItemToB07Library(item){
 if(!window.GWB07Library?.save||!item?.preset)return;
 const kind=item.category==="marker"?"point":item.category==="line"?"line":item.category==="fill"?"polygon":null;
 if(!kind)return;
 try{window.GWB07Library.save(item.name,kind,item.preset);}catch(_){}
}

function removeItemFromB07Library(item){
 if(!window.GWB07Library?.remove)return;
 const kind=item.category==="marker"?"point":item.category==="line"?"line":item.category==="fill"?"polygon":null;
 if(!kind)return;
 try{window.GWB07Library.remove(item.name,kind);}catch(_){}
}

function renderItemSvg(item,w=100,h=58){
 const cat=item.category;
 const p=item.preset||{},d=p.decoration||{};
 const col=esc(p.color||"#4f9ed9"),stroke=esc(d.strokeColor||"#ffffff"),sw=Number(d.strokeWidth??1.5);
 if(cat==="marker"){
  const cx=Math.round(w/2),cy=Math.round(h/2),r=Math.min(Math.round(h*0.28),Math.max(6,Number(p.radius||6)*1.35));
  const shape=d.marker||"circle";
  let body='<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="'+col+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
  if(shape==="square")body='<rect x="'+(cx-r)+'" y="'+(cy-r)+'" width="'+(r*2)+'" height="'+(r*2)+'" rx="2" fill="'+col+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
  else if(shape==="diamond")body='<polygon points="'+cx+','+(cy-r*1.25)+' '+(cx+r*1.25)+','+cy+' '+cx+','+(cy+r*1.25)+' '+(cx-r*1.25)+','+cy+'" fill="'+col+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
  else if(shape==="triangle")body='<polygon points="'+cx+','+(cy-r*1.25)+' '+(cx+r*1.25)+','+(cy+r)+' '+(cx-r*1.25)+','+(cy+r)+'" fill="'+col+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
  else if(shape==="cross")body='<path d="M'+(cx-r)+' '+cy+'H'+(cx+r)+'M'+cx+' '+(cy-r)+'V'+(cy+r)+'" stroke="'+col+'" stroke-width="'+(Math.max(3,sw+2))+'" stroke-linecap="round"/>';
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/>'+body+'</svg>';
 }
 if(cat==="line"){
  const cy=Math.round(h/2),lw=Math.max(2,Math.min(6,Number(p.weight||2.4)));
  const dash=d.dash==="dash"?' stroke-dasharray="9 5"':d.dash==="dot"?' stroke-dasharray="3 5"':d.dash==="dashdot"?' stroke-dasharray="10 4 3 4"':"";
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><path d="M16 '+(cy+6)+' L'+(Math.round(w*0.38))+' '+(cy-7)+' L'+(Math.round(w*0.64))+' '+(cy+7)+' L'+(w-16)+' '+(cy-6)+'" fill="none" stroke="'+col+'" stroke-width="'+lw+'" stroke-linecap="round" stroke-linejoin="round"'+dash+'/></svg>';
 }
 if(cat==="fill"){
  const pat=d.pattern||"solid",pid="pat-"+esc(item.id).replace(/[^a-zA-Z0-9_-]/g,"");
  const dash=d.dash==="dash"?' stroke-dasharray="6 4"':d.dash==="dot"?' stroke-dasharray="2 4"':d.dash==="dashdot"?' stroke-dasharray="7 3 2 3"':"";
  let defs="",fillRef=col,fillOp=Number(p.opacity??0.65);
  if(pat==="diagonal"){
   defs='<defs><pattern id="'+pid+'" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="'+col+'" stroke-width="2.2"/></pattern></defs>';
   fillRef="url(#"+pid+")";fillOp=0.95;
  }else if(pat==="crosshatch"){
   defs='<defs><pattern id="'+pid+'" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M0 0L8 8M8 0L0 8" stroke="'+col+'" stroke-width="1.4"/></pattern></defs>';
   fillRef="url(#"+pid+")";fillOp=0.95;
  }else if(pat==="dots"){
   defs='<defs><pattern id="'+pid+'" width="8" height="8" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="1.6" fill="'+col+'"/></pattern></defs>';
   fillRef="url(#"+pid+")";fillOp=0.95;
  }
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true">'+defs+'<rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><rect x="16" y="13" width="'+(w-32)+'" height="'+(h-26)+'" rx="4" fill="'+fillRef+'" fill-opacity="'+fillOp+'" stroke="'+stroke+'" stroke-width="'+Math.max(1,sw)+'"'+dash+'/></svg>';
 }
 if(cat==="ramp"){
  const stops=(item.ramp?.stops&&item.ramp.stops.length>=2)?item.ramp.stops:["#e6f4ff","#217fe8"];
  const gid="grad-"+esc(item.id).replace(/[^a-zA-Z0-9_-]/g,"");
  const stopTags=stops.map((c,i)=>'<stop offset="'+Math.round(i/(stops.length-1)*100)+'%" stop-color="'+esc(c)+'"/>').join("");
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><defs><linearGradient id="'+gid+'" x1="0%" y1="0%" x2="100%" y2="0%">'+stopTags+'</linearGradient></defs><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><rect x="14" y="16" width="'+(w-28)+'" height="'+(h-32)+'" rx="4" fill="url(#'+gid+')" stroke="rgba(148,163,184,0.35)"/></svg>';
 }
 if(cat==="text_format"){
  const tf=item.textFormat||{font:"sans",size:13,color:"#1e293b",halo:"#ffffff",haloWidth:1.5};
  const ff=tf.font==="serif"?"serif":tf.font==="mono"?"monospace":"sans-serif";
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><text x="'+(w/2)+'" y="'+(h/2+5)+'" text-anchor="middle" font-family="'+ff+'" font-size="'+Math.min(18,Math.max(11,Number(tf.size||13)))+'" font-weight="700" fill="'+esc(tf.color||"#1e293b")+'" stroke="'+esc(tf.halo||"#ffffff")+'" stroke-width="'+Math.max(0,Number(tf.haloWidth||1)*1.4)+'" paint-order="stroke fill">Aa 权籍</text></svg>';
 }
 if(cat==="label_settings"){
  const ls=item.labelSettings||{geomType:"polygon",color:"#7c2d12",halo:"#ffffff",prefix:"【",suffix:"】"};
  const badge=ls.geomType==="point"?"点标注":ls.geomType==="line"?"线标注":"面标注";
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><text x="'+(w/2)+'" y="'+(h/2+4)+'" text-anchor="middle" font-size="12" font-weight="700" fill="'+esc(ls.color||"#1e293b")+'" stroke="'+esc(ls.halo||"#ffffff")+'" stroke-width="2.2" paint-order="stroke fill">'+esc((ls.prefix||"")+badge+(ls.suffix||""))+'</text></svg>';
 }
 const pt=item.patch||{geomType:"polygon",color:"#4f9ed9",strokeColor:"#1864ab",strokeWidth:1.6};
 if(pt.geomType==="point"){
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><circle cx="'+(w*0.35)+'" cy="'+(h*0.52)+'" r="5" fill="'+esc(pt.color)+'" stroke="'+esc(pt.strokeColor)+'" stroke-width="1.4"/><circle cx="'+(w*0.52)+'" cy="'+(h*0.42)+'" r="4.5" fill="'+esc(pt.color)+'" stroke="'+esc(pt.strokeColor)+'" stroke-width="1.4"/><circle cx="'+(w*0.66)+'" cy="'+(h*0.56)+'" r="5" fill="'+esc(pt.color)+'" stroke="'+esc(pt.strokeColor)+'" stroke-width="1.4"/></svg>';
 }
 if(pt.geomType==="line"){
  return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><path d="M16 '+(h-16)+' L'+(w*0.42)+' 16 L'+(w*0.58)+' '+(h-16)+' L'+(w-16)+' 16" fill="none" stroke="'+esc(pt.color)+'" stroke-width="'+Math.max(2,Number(pt.strokeWidth||2))+'" stroke-linecap="round" stroke-linejoin="round"/></svg>';
 }
 return '<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true"><rect x="4" y="5" width="'+(w-8)+'" height="'+(h-10)+'" rx="6" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.22)"/><polygon points="20,'+(h-14)+' 30,14 '+(w-18)+',16 '+(w-24)+','+(h-14)+'" fill="'+esc(pt.color)+'" fill-opacity="0.65" stroke="'+esc(pt.strokeColor)+'" stroke-width="'+Math.max(1.4,Number(pt.strokeWidth||1.6))+'"/></svg>';
}

function ensureSymbolLibraryCss(){
 if(typeof document==="undefined"||!document.head?.append||document.getElementById("gw-sym-mgr-style"))return;
 const st=document.createElement("style");
 st.id="gw-sym-mgr-style";
 st.textContent=`
[data-gw-theme="light"]{
 --gw-s07-bg:#f3f6fa;--gw-s07-surface:#ffffff;--gw-s07-surface-alt:#f7f9fc;
 --gw-s07-head-bg:#ffffff;--gw-s07-foot-bg:#fafbfd;
 --gw-s07-border:#d5e0ec;--gw-s07-border-soft:#e6edf5;
 --gw-s07-text:#152336;--gw-s07-muted:#5a6d82;--gw-s07-subtle:#7c8ea3;
 --gw-s07-accent:#1a6da8;--gw-s07-accent-hover:#145a8d;--gw-s07-accent-soft:rgba(26,109,168,0.1);
 --gw-s07-input-bg:#ffffff;--gw-s07-focus:#1e73b8;--gw-s07-focus-ring:rgba(30,115,184,0.18);
 --gw-s07-shadow:0 20px 48px -12px rgba(15,29,48,0.24),0 4px 14px -2px rgba(15,29,48,0.08);
 --gw-s07-card-shadow:0 1px 2px rgba(15,29,48,0.04);
 --gw-s07-scroll:rgba(90,109,130,0.28);--gw-s07-scroll-h:rgba(90,109,130,0.48);
}
[data-gw-theme="dark"]{
 --gw-s07-bg:#0c1420;--gw-s07-surface:#131e2e;--gw-s07-surface-alt:#182538;
 --gw-s07-head-bg:#111b2a;--gw-s07-foot-bg:#101927;
 --gw-s07-border:#25364d;--gw-s07-border-soft:#1d2c40;
 --gw-s07-text:#e8f0f8;--gw-s07-muted:#95abc4;--gw-s07-subtle:#6e85a0;
 --gw-s07-accent:#3d95d6;--gw-s07-accent-hover:#53a6e4;--gw-s07-accent-soft:rgba(61,149,214,0.16);
 --gw-s07-input-bg:#0d1623;--gw-s07-focus:#5db0ee;--gw-s07-focus-ring:rgba(93,176,238,0.22);
 --gw-s07-shadow:0 24px 56px -12px rgba(0,0,0,0.62),0 0 0 1px rgba(148,179,214,0.08);
 --gw-s07-card-shadow:0 1px 3px rgba(0,0,0,0.22);
 --gw-s07-scroll:rgba(149,171,196,0.24);--gw-s07-scroll-h:rgba(149,171,196,0.42);
}
.gw-symbol-library-dialog{
 width:min(1060px,95vw)!important;max-width:1060px!important;
 height:min(740px,91vh)!important;min-height:min(660px,88vh);
 display:flex;flex-direction:column;overflow:hidden;padding:0!important;
 border-radius:12px!important;border:1px solid var(--gw-s07-border)!important;
 background:var(--gw-s07-bg)!important;box-shadow:var(--gw-s07-shadow)!important;
}
.gw-symbol-library-dialog>.gw-dialog-head{
 padding:13px 20px!important;background:var(--gw-s07-head-bg)!important;
 border-bottom:1px solid var(--gw-s07-border)!important;gap:14px;flex-shrink:0;
}
.gw-symbol-library-dialog>.gw-dialog-head .gw-mini-label{
 font-size:10.5px;font-weight:600;letter-spacing:0.08em;color:var(--gw-s07-subtle);
}
.gw-symbol-library-dialog>.gw-dialog-head h3{
 margin:2px 0 0;font-size:15.5px;font-weight:700;color:var(--gw-s07-text);
}
.gw-symbol-library-dialog>.gw-dialog-head .gw-x{
 width:32px;height:32px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;
 border:1px solid var(--gw-s07-border-soft);background:transparent;color:var(--gw-s07-muted);
}
.gw-symbol-library-dialog>.gw-dialog-head .gw-x:hover{
 background:var(--gw-s07-surface-alt);color:var(--gw-s07-text);border-color:var(--gw-s07-border);
}
.gw-sym-head-right{display:flex;align-items:center;gap:8px;margin-left:auto;margin-right:4px;}
.gw-sym-mode-switch{
 display:inline-flex;background:var(--gw-s07-surface-alt);
 border:1px solid var(--gw-s07-border);border-radius:8px;padding:3px;gap:3px;
}
.gw-sym-mode-btn{
 border:0;background:transparent;color:var(--gw-s07-muted);
 font-size:12px;font-weight:600;padding:5px 12px;border-radius:6px;cursor:pointer;line-height:1.3;
 transition:background-color 120ms ease,color 120ms ease;
}
.gw-sym-mode-btn:hover:not(.is-active){color:var(--gw-s07-text);}
.gw-sym-mode-btn.is-active{background:var(--gw-s07-accent);color:#ffffff;box-shadow:0 1px 3px rgba(0,0,0,0.14);}
.gw-sym-source-bar{display:flex;align-items:center;gap:10px;padding:10px 18px 9px;border-bottom:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);flex-shrink:0;}
.gw-sym-source-left{width:204px;flex-shrink:0;display:flex;align-items:center;gap:6px;}
.gw-sym-source-left select{flex:1;min-width:0;height:30px;font-size:12px;padding:0 8px;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);color:var(--gw-s07-text);}
.gw-sym-icon-btn{width:29px;height:29px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);color:var(--gw-s07-text);cursor:pointer;font-size:14px;font-weight:700;padding:0;flex-shrink:0;transition:border-color 120ms ease,color 120ms ease,background-color 120ms ease;}
.gw-sym-icon-btn:hover:not(:disabled){border-color:var(--gw-s07-accent);color:var(--gw-s07-accent);background:var(--gw-s07-accent-soft);}
.gw-sym-icon-btn:disabled{opacity:0.45;cursor:not-allowed;}
.gw-sym-icon-btn.is-active{background:var(--gw-s07-accent);border-color:var(--gw-s07-accent);color:#fff;}
.gw-sym-banner{flex:1;min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:30px;padding:3px 10px;border-radius:7px;background:var(--gw-s07-accent-soft);border:1px solid var(--gw-s07-border-soft);font-size:12px;}
.gw-sym-banner.is-tag-editing{background:rgba(217,75,75,0.12);border-color:rgba(217,75,75,0.42);color:#e05252;font-weight:600;}
.gw-sym-target-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;}
.gw-sym-target-bar label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--gw-s07-muted);margin:0;}
.gw-sym-target-bar select{height:27px;font-size:12px;padding:0 8px;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);color:var(--gw-s07-text);}
.gw-sym-body{flex:1;min-height:0;display:flex;gap:12px;padding:12px 18px 14px;overflow:hidden;background:var(--gw-s07-bg);}
.gw-sym-left-panel{width:204px;flex-shrink:0;display:flex;flex-direction:column;gap:7px;padding:10px;border-radius:10px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);box-shadow:var(--gw-s07-card-shadow);}
.gw-sym-tree{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding-right:2px;}
.gw-sym-tree-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 9px;border-radius:6px;border:0;background:transparent;color:var(--gw-s07-text);font-size:12.5px;text-align:left;cursor:pointer;width:100%;}
.gw-sym-tree-item:hover{background:var(--gw-s07-accent-soft);}
.gw-sym-tree-item.is-selected{background:var(--gw-s07-accent-soft);color:var(--gw-s07-accent);font-weight:600;}
.gw-sym-tree-item.is-tag-editing-target{color:#d94b4b!important;font-weight:700!important;background:rgba(217,75,75,0.14)!important;}
.gw-sym-tree-item.is-child{padding-left:22px;font-size:12px;}
.gw-sym-tree-group-hd{font-size:11px;font-weight:700;color:var(--gw-s07-subtle);padding:8px 8px 3px;display:flex;align-items:center;justify-content:space-between;}
.gw-sym-tree-badge{font-size:11px;opacity:0.8;padding:1px 6px;border-radius:99px;background:var(--gw-s07-surface-alt);border:1px solid var(--gw-s07-border-soft);}
.gw-sym-left-btn{height:30px;width:100%;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface-alt);color:var(--gw-s07-text);font-size:12px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;}
.gw-sym-left-btn:hover:not(:disabled){border-color:var(--gw-s07-accent);color:var(--gw-s07-accent);background:var(--gw-s07-accent-soft);}
.gw-sym-left-btn:disabled{opacity:0.45;cursor:not-allowed;}
.gw-sym-left-btn.is-active-tag-edit{background:#d94b4b;border-color:#d94b4b;color:#fff;}
.gw-sym-right-panel{flex:1;min-width:0;display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);box-shadow:var(--gw-s07-card-shadow);overflow:hidden;}
.gw-sym-tabs{display:flex;align-items:center;gap:3px;padding:7px 12px 0;border-bottom:1px solid var(--gw-s07-border-soft);background:var(--gw-s07-surface-alt);flex-wrap:wrap;}
.gw-sym-tab{border:1px solid transparent;border-bottom:0;background:transparent;color:var(--gw-s07-muted);font-size:12.5px;font-weight:600;padding:6px 12px;border-radius:7px 7px 0 0;cursor:pointer;position:relative;top:1px;}
.gw-sym-tab:hover{color:var(--gw-s07-text);}
.gw-sym-tab.is-active{background:var(--gw-s07-surface);border-color:var(--gw-s07-border-soft);color:var(--gw-s07-accent);}
.gw-sym-view-host{flex:1;min-height:0;overflow-y:auto;padding:12px;}
.gw-sym-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--gw-sym-card-w,136px),1fr));gap:12px;align-content:start;}
.gw-sym-card{display:flex;flex-direction:column;align-items:center;padding:8px 8px 7px;border-radius:8px;border:1px solid var(--gw-s07-border-soft);background:var(--gw-s07-surface-alt);cursor:pointer;position:relative;transition:border-color .12s,box-shadow .12s;user-select:none;}
.gw-sym-card:hover{border-color:var(--gw-s07-accent);}
.gw-sym-card.is-selected{border-color:var(--gw-s07-accent);box-shadow:0 0 0 2px var(--gw-s07-focus-ring);background:var(--gw-s07-accent-soft);}
.gw-sym-card-thumb{display:flex;align-items:center;justify-content:center;width:100%;overflow:hidden;}
.gw-sym-card-title{margin-top:6px;font-size:12px;font-weight:600;color:var(--gw-s07-text);text-align:center;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gw-sym-card-meta{font-size:10.5px;color:var(--gw-s07-muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px;}
.gw-sym-card-fav{position:absolute;top:5px;right:6px;border:0;background:transparent;color:var(--gw-s07-subtle);font-size:13px;cursor:pointer;padding:2px;line-height:1;}
.gw-sym-card-fav.is-fav{color:#f59f00;}
.gw-sym-card-check{position:absolute;top:6px;left:6px;width:15px;height:15px;accent-color:#d94b4b;cursor:pointer;}
.gw-sym-list-table{width:100%;border-collapse:collapse;font-size:12.5px;}
.gw-sym-list-table th,.gw-sym-list-table td{padding:7px 10px;border-bottom:1px solid var(--gw-s07-border-soft);text-align:left;vertical-align:middle;}
.gw-sym-list-table th{font-size:11.5px;color:var(--gw-s07-muted);font-weight:600;position:sticky;top:0;background:var(--gw-s07-surface-alt);}
.gw-sym-list-row{cursor:pointer;}
.gw-sym-list-row:hover{background:var(--gw-s07-accent-soft);}
.gw-sym-list-row.is-selected{background:var(--gw-s07-accent-soft);}
.gw-sym-bottom-bar{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--gw-s07-border-soft);background:var(--gw-s07-surface-alt);flex-shrink:0;position:relative;}
.gw-sym-pop-menu{position:fixed;z-index:10020;min-width:220px;max-height:74vh;overflow-y:auto;padding:5px;border-radius:8px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);box-shadow:var(--gw-s07-shadow);display:flex;flex-direction:column;gap:2px;}
.gw-sym-pop-item{border:0;background:transparent;color:var(--gw-s07-text);font-size:12.5px;text-align:left;padding:6px 10px;border-radius:5px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;}
.gw-sym-pop-item:hover{background:var(--gw-s07-accent);color:#fff;}
.gw-sym-pop-sep{height:1px;background:var(--gw-s07-border-soft);margin:3px 4px;}
.gw-sym-slider-wrap{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--gw-s07-muted);}
.gw-sym-slider-wrap input[type="range"]{width:130px;cursor:pointer;accent-color:var(--gw-s07-accent);}
.gw-sym-search{height:29px;min-width:200px;padding:0 10px;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);color:var(--gw-s07-text);font-size:12px;}
.gw-sym-child-backdrop{position:fixed;inset:0;z-index:10030;background:rgba(2,6,23,0.55);display:flex;align-items:center;justify-content:center;}
.gw-sym-child-dialog{width:min(540px,92vw);max-height:88vh;display:flex;flex-direction:column;border-radius:11px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-surface);color:var(--gw-s07-text);box-shadow:var(--gw-s07-shadow);overflow:hidden;}
.gw-sym-form-row{display:grid;grid-template-columns:120px 1fr;align-items:center;gap:10px;margin-bottom:9px;font-size:12.5px;}
.gw-sym-form-row>span{text-align:right;color:var(--gw-s07-muted);font-weight:600;}
.gw-sym-form-row input:not([type="checkbox"]),.gw-sym-form-row select{height:31px;width:100%;box-sizing:border-box;padding:0 9px;border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);color:var(--gw-s07-text);font-size:12.5px;}

/* ─── PANE 2: LAYER STYLING, CLASSIFICATION & LABELING (REDESIGNED) ─── */
.b07x-hero-bar{
 display:flex;align-items:center;gap:16px;padding:12px 20px;
 background:var(--gw-s07-surface);border-bottom:1px solid var(--gw-s07-border);flex-shrink:0;
}
.b07x-preview-card{
 display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:9px;
 background:var(--gw-s07-surface-alt);border:1px solid var(--gw-s07-border-soft);flex-shrink:0;
}
.b07x-preview-stage{
 width:74px;height:46px;border-radius:6px;flex-shrink:0;
 background-color:#ffffff;
 background-image:
  linear-gradient(45deg,#e5ebf2 25%,transparent 25%),
  linear-gradient(-45deg,#e5ebf2 25%,transparent 25%),
  linear-gradient(45deg,transparent 75%,#e5ebf2 75%),
  linear-gradient(-45deg,transparent 75%,#e5ebf2 75%);
 background-size:10px 10px;background-position:0 0,0 5px,5px -5px,-5px 0;
 border:1px solid var(--gw-s07-border);display:flex;align-items:center;justify-content:center;
}
.b07x-preview-meta{display:flex;flex-direction:column;gap:2px;min-width:74px;}
.b07x-preview-meta strong{font-size:12px;font-weight:700;color:var(--gw-s07-text);white-space:nowrap;}
.b07x-preview-meta span{font-size:11px;color:var(--gw-s07-muted);white-space:nowrap;}
.b07x-hero-controls{
 flex:1;min-width:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;
}
.b07x-workspace{
 flex:1;min-height:0;overflow-y:auto;padding:16px 20px;background:var(--gw-s07-bg);
 display:flex;flex-direction:column;gap:14px;
}
.b07x-workspace::-webkit-scrollbar,.gw-sym-view-host::-webkit-scrollbar,.gw-sym-tree::-webkit-scrollbar{width:6px;height:6px;}
.b07x-workspace::-webkit-scrollbar-track,.gw-sym-view-host::-webkit-scrollbar-track,.gw-sym-tree::-webkit-scrollbar-track{background:transparent;}
.b07x-workspace::-webkit-scrollbar-thumb,.gw-sym-view-host::-webkit-scrollbar-thumb,.gw-sym-tree::-webkit-scrollbar-thumb{background:var(--gw-s07-scroll);border-radius:999px;}
.b07x-workspace::-webkit-scrollbar-thumb:hover,.gw-sym-view-host::-webkit-scrollbar-thumb:hover,.gw-sym-tree::-webkit-scrollbar-thumb:hover{background:var(--gw-s07-scroll-h);}

.b07x-card{
 background:var(--gw-s07-surface);border:1px solid var(--gw-s07-border);
 border-radius:10px;overflow:hidden;box-shadow:var(--gw-s07-card-shadow);flex-shrink:0;
}
.b07x-card-head{
 display:flex;align-items:center;justify-content:space-between;gap:10px;
 padding:10px 15px;background:var(--gw-s07-surface-alt);
 border-bottom:1px solid var(--gw-s07-border-soft);
}
.b07x-card-title{display:flex;align-items:center;gap:8px;min-width:0;}
.b07x-card-title h4{margin:0;font-size:13px;font-weight:700;color:var(--gw-s07-text);white-space:nowrap;}
.b07x-card-sub{font-size:11.5px;color:var(--gw-s07-subtle);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.b07x-card-body{padding:14px 15px;display:flex;flex-direction:column;gap:12px;}

.b07x-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;align-items:end;}
.b07x-grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 16px;align-items:end;}
.b07x-grid-4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px 14px;align-items:end;}
.b07x-span-2{grid-column:span 2;}
.b07x-span-full{grid-column:1 / -1;}

.b07x-field{
 display:flex;flex-direction:column;gap:5px;margin:0!important;min-width:0;
 font-size:12px;font-weight:500;color:var(--gw-s07-muted);
}
.b07x-field[hidden]{display:none!important;}
.b07x-field input[type="text"],
.b07x-field input[type="number"],
.b07x-field select{
 height:33px;width:100%;box-sizing:border-box;padding:0 10px;border-radius:6px;
 border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);
 color:var(--gw-s07-text);font-size:12.5px;transition:border-color 120ms ease,box-shadow 120ms ease;
}
.b07x-field input:focus,.b07x-field select:focus{
 outline:none;border-color:var(--gw-s07-focus);box-shadow:0 0 0 3px var(--gw-s07-focus-ring);
}
.b07x-field .gw-sel-wrap{width:100%;}
.b07x-field .gw-sel-trigger{height:33px;border-radius:6px;font-size:12.5px;}

/* Compact Swatch + Hex Color Picker (replaces 450px wide native color bars) */
.b07x-color-box{
 display:flex;align-items:center;gap:8px;height:33px;padding:3px 10px 3px 4px;
 border-radius:6px;border:1px solid var(--gw-s07-border);background:var(--gw-s07-input-bg);
 transition:border-color 120ms ease,box-shadow 120ms ease;
}
.b07x-color-box:focus-within{border-color:var(--gw-s07-focus);box-shadow:0 0 0 3px var(--gw-s07-focus-ring);}
.b07x-color-box input[type="color"]{
 width:28px;height:24px;padding:0;border:1px solid rgba(15,23,42,0.16);
 border-radius:4px;background:transparent;cursor:pointer;flex-shrink:0;
}
.b07x-color-box input[type="color"]::-webkit-color-swatch-wrapper{padding:0;}
.b07x-color-box input[type="color"]::-webkit-color-swatch{border:none;border-radius:3px;}
.b07x-color-hex{
 font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:600;
 color:var(--gw-s07-text);letter-spacing:0.02em;text-transform:uppercase;user-select:all;
}

/* Opacity Slider + Number Combo */
.b07x-slider-combo{display:flex;align-items:center;gap:8px;height:33px;}
.b07x-slider-combo input[type="range"]{flex:1;min-width:0;accent-color:var(--gw-s07-accent);cursor:pointer;}
.b07x-unit-input{
 position:relative;display:inline-flex;align-items:center;width:74px;flex-shrink:0;
}
.b07x-unit-input input[type="number"]{padding-right:22px;text-align:right;font-variant-numeric:tabular-nums;}
.b07x-unit-suffix{
 position:absolute;right:8px;font-size:11px;color:var(--gw-s07-subtle);pointer-events:none;
}

.b07x-note{
 margin:0;padding:8px 11px;border-radius:7px;font-size:11.5px;line-height:1.5;
 color:var(--gw-s07-muted);background:var(--gw-s07-surface-alt);
 border:1px solid var(--gw-s07-border-soft);
}
.b07x-check-inline{
 display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;
 color:var(--gw-s07-text);cursor:pointer;user-select:none;
}
.b07x-check-inline input[type="checkbox"]{width:15px;height:15px;accent-color:var(--gw-s07-accent);cursor:pointer;}

.b07x-sub-section{
 padding-top:11px;border-top:1px dashed var(--gw-s07-border-soft);
 display:flex;flex-direction:column;gap:10px;
}
.b07x-sub-label{
 font-size:11px;font-weight:700;letter-spacing:0.04em;color:var(--gw-s07-subtle);text-transform:uppercase;
}
.b07x-preset-bar{
 display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:14px;align-items:end;
}
.b07x-inline-row{display:flex;align-items:center;gap:7px;min-width:0;}
.b07x-inline-row>*:first-child{flex:1;min-width:0;}
.b07x-inline-row .gw-btn{height:33px;padding:0 12px;border-radius:6px;font-size:12px;white-space:nowrap;flex-shrink:0;}

.b07x-label-body.is-disabled{opacity:0.55;}
.b07x-entry{
 display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;
 padding:6px 10px;border-radius:7px;background:var(--gw-s07-surface-alt);
 border:1px solid var(--gw-s07-border-soft);margin-bottom:6px;
}
.b07x-entry .b07x-color{width:32px;height:26px;padding:1px;border-radius:5px;border:1px solid var(--gw-s07-border);cursor:pointer;}
.b07x-label-class{
 display:grid!important;grid-template-columns:minmax(0,1fr) auto!important;gap:8px!important;
 align-items:center;padding:6px 8px;border-radius:7px;background:var(--gw-s07-surface-alt);
 border:1px solid var(--gw-s07-border-soft);margin-bottom:6px;
}
.b07x-label-class>div:last-child{display:flex;align-items:center;gap:6px;}
.b07x-label-class .b07x-label-class-color{width:32px;height:28px;padding:1px;border-radius:5px;border:1px solid var(--gw-s07-border);cursor:pointer;}

/* Clean Two-Zone Footer Bar */
.b07x-foot{
 display:flex!important;align-items:center!important;justify-content:space-between!important;
 gap:12px!important;padding:11px 20px!important;
 background:var(--gw-s07-foot-bg)!important;border-top:1px solid var(--gw-s07-border)!important;
 flex-shrink:0;flex-wrap:wrap;
}
.b07x-foot-io{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.b07x-foot-io .gw-btn{
 height:30px;padding:0 10px;border-radius:6px;font-size:12px;
 background:var(--gw-s07-surface);border:1px solid var(--gw-s07-border);color:var(--gw-s07-muted);
}
.b07x-foot-io .gw-btn:hover{border-color:var(--gw-s07-accent);color:var(--gw-s07-accent);}
.b07x-foot-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;}
.b07x-foot-actions .gw-btn{min-width:78px;height:32px;border-radius:7px;font-size:12.5px;font-weight:600;}
.b07x-foot-actions .gw-btn.gw-primary{
 background:var(--gw-s07-accent)!important;border-color:var(--gw-s07-accent)!important;color:#ffffff!important;
}
.b07x-foot-actions .gw-btn.gw-primary:hover:not(:disabled){background:var(--gw-s07-accent-hover)!important;}

@media (max-width:860px){
 .b07x-hero-bar{flex-direction:column;align-items:stretch;}
 .b07x-hero-controls,.b07x-grid-3,.b07x-grid-4,.b07x-preset-bar{grid-template-columns:repeat(2,minmax(0,1fr));}
}
`;
 document.head.append(st);
}

function styleDescriptor(layer,advanced=layer.advanced,category=layer.categorized,label=layer.labeling){
 let mode="none",field="",values=[];
 if(advanced){
  const a=C().normalizeAdvanced(advanced,layer.kind);
  field=a.field;mode=a.mode==="rules"&&!a.numeric?"category":"numeric";
  if(mode==="category")values=a.rules.map(r=>r.value);
 }else if(category){
  const c=window.GWSymbology.normalizeCategorized(category);
  field=c.field;mode="category";values=c.items.map(r=>r.value);
 }
 const l=label?.enabled?window.GWLabels07.normalize(label):null;
 return {mode,field,values,labelField:l?.field||"",
  ...(l?.fields?.length>1?{labelFields:l.fields}:{})};
}
async function enableNative(layer,geo,advanced=layer.advanced,category=layer.categorized,label=layer.labeling){
 if(!layer?.nativeMvt||!layer.nativeRegistration?.id||!geo?.updateRegistration)
  throw Error("当前源图层没有原生样式通道");
 const desc=styleDescriptor(layer,advanced,category,label);
 const old=layer.nativeRegistration;
 const owner=window.GWDocuments?.activeId,state=window.GeoWorkspace?.state;
 const response=await window.GWSystem.api("/api/gis-v2/style",{
  method:"POST",data:{token:old.id,field:desc.field,values:desc.values,mode:desc.mode,
   labelField:desc.labelField,...(desc.labelFields?{labelFields:desc.labelFields}:{})}
 });
 if((owner&&owner!==window.GWDocuments?.activeId)||
    (state?.layers&&!state.layers.includes(layer))||layer.nativeRegistration!==old)
  throw Error("地图或图层已切换，拒绝过期样式返回结果");
 if(!response?.id||response.styleField!==desc.field||
    response.styleMode!==desc.mode||response.labelField!==desc.labelField||
    (desc.labelFields&&JSON.stringify(response.labelFields)!==JSON.stringify(desc.labelFields)))
   throw Error("服务端未确认分类、分级或标注参数");
 const next={...old,...response};
 geo.updateRegistration(next);
 layer.nativeRegistration=next;
 return next;
}
function apply(layer,geo){
 return !!(layer?.advanced&&C()?.apply?.(layer,geo));
}
function snapshot(layer){
 const style={
  color:C().safeColor(layer.color||"#4f9ed9"),
  opacity:Math.max(0,Math.min(1,Number(layer.opacity??(layer.kind==="raster"||layer.kind==="table"?1:.2)))),
  radius:Number(layer.radius)||5.5,weight:Number(layer.weight)||1.4
 };
 if(layer.advanced)style.advanced=C().normalizedForSave(layer);
 if(layer.categorized)style.categorized=window.GWSymbology.normalizeCategorized(layer.categorized);
 if(layer.labeling)style.labeling=window.GWLabels07.normalize(layer.labeling);
 if(layer.decoration)style.decoration=window.GWDecor07.normalize(layer.decoration,layer.kind);
 return style;
}
function exportPreset(obj){
 const output={schema:"zerogis.symbol-preset",version:1,
  color:C().safeColor(obj.color),opacity:obj.opacity,
  radius:obj.radius,weight:obj.weight};
 if(obj.advanced)output.advanced=C().normalizeAdvanced(obj.advanced,obj.kind||"polygon");
 if(obj.categorized)output.categorized=window.GWSymbology.normalizeCategorized(obj.categorized);
 if(obj.labeling)output.labeling=window.GWLabels07.normalize(obj.labeling);
 if(obj.decoration)output.decoration=window.GWDecor07.normalize(obj.decoration,obj.kind||"polygon");
 return output;
}
function importPreset(raw,kind="polygon"){
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||raw.schema!=="zerogis.symbol-preset"||raw.version!==1)throw Error("非 ZEROGIS 符号配置");
 const color=C().safeColor(raw.color),opacity=Number(raw.opacity),radius=Number(raw.radius),weight=Number(raw.weight);
 if(!Number.isFinite(opacity)||opacity<0||opacity>1||!Number.isFinite(radius)||radius<1||radius>30||
    !Number.isFinite(weight)||weight<.25||weight>16)throw Error("符号属性无效");
 if(raw.advanced&&raw.categorized)throw Error("不能混用分类与分级");
 return {color,opacity,radius,weight,
  advanced:raw.advanced?C().normalizeAdvanced(raw.advanced,kind):null,
  categorized:raw.categorized?window.GWSymbology.normalizeCategorized(raw.categorized):null,
  labeling:raw.labeling?window.GWLabels07.normalize(raw.labeling):null,
  decoration:raw.decoration?window.GWDecor07.normalize(raw.decoration,kind):null};
}

function open(initialOptions={}){
 if(initialOptions?.pane!=="layer"&&window.GWSymbolWorkbench?.open){
  return window.GWSymbolWorkbench.open({tab:"symbols"});
 }
 if(document.querySelector("#gw-b07-all-dialog"))return false;
 ensureSymbolLibraryCss();
 const state=window.GeoWorkspace?.state;
 const layers=(state?.layers||[]).filter(C().supported);
 if(!layers.length){
  window.GeoWorkspace?.toast?.("请先加载矢量图层再配置图层符号",true);
  return false;
 }
 const documentId=window.GWDocuments?.activeId;
 const catalog=loadCatalogState();
 let activePane="layer";
 let activeTreeNode="all"; // "favorites" | "all" | "tag:<name>" | "smart:<id>"
 let activeTypeTab=initialOptions?.tab||"all";
 let viewMode="icon"; // "icon" | "list"
 let iconScale=2;
 let searchText="";
 let selectedItemId=catalog.items[0]?.id||"";
 let tagEditActive=false;
 let tagEditTarget="";
 let tagEditChecks=new Map();
 let activePopMenu=null;

 const div=document.createElement("div");
 div.id="gw-b07-all-dialog";div.className="gw-backdrop";
 div.innerHTML='<section class="gw-dialog gw-symbol-library-dialog" role="dialog" aria-modal="true" aria-label="图层符号化配置">'+
  '<header class="gw-dialog-head">'+
   '<div><span class="gw-mini-label">ZEROGIS / LAYER SYMBOLOGY</span><h3>图层符号化配置</h3><small style="font-size:11.5px;color:var(--gw-subtext,#94a3b8);display:block;margin-top:1px;">统一符号、唯一值分类、分级渲染与动态标注（符号资源统一由符号库工作台管理）</small></div>'+
   '<div class="gw-sym-head-right" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">'+
    '<button type="button" class="gw-btn" id="gw-sym-rule-based-btn" style="height:28px;padding:0 10px;font-size:12px;" data-gw-tip-desc="按多字段 SQL 条件与比例尺分级渲染当前图层">基于规则渲染</button>'+
    '<button type="button" class="gw-btn" id="gw-sym-save-lib-btn" style="height:28px;padding:0 10px;font-size:12px;" data-gw-tip-desc="将当前图层符号保存到自定义符号库">存为符号库</button>'+
    '<button type="button" class="gw-btn" id="gw-sym-sync-scheme-btn" style="height:28px;padding:0 10px;font-size:12px;" data-gw-tip-desc="将当前图层的唯一值分类样式回写到配图方案">回写配图方案</button>'+
    '<button type="button" class="gw-btn" id="gw-sym-open-wb-btn" style="height:28px;padding:0 12px;font-size:12px;">从符号库挑选符号…</button>'+
   '</div>'+
   '<button class="gw-x" type="button" data-close data-gw-tip-desc="关闭图层符号化配置" aria-label="关闭">✕</button>'+
  '</header>'+
  /* === PANE 1: ZTGEO_DESKTOP SYMBOL LIBRARY MANAGER LAYOUT === */
  '<div id="gw-sym-manager-pane" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;">'+
   '<div class="gw-sym-source-bar" id="gw-sym-source-bar">'+
    '<div class="gw-sym-source-left">'+
     '<select id="gw-sym-db-select" aria-label="当前样式库"></select>'+
     '<button type="button" class="gw-sym-icon-btn" id="gw-sym-db-add" data-gw-tip-desc="添加样式库" aria-label="添加样式库">＋</button>'+
     '<button type="button" class="gw-sym-icon-btn" id="gw-sym-db-new" data-gw-tip-desc="新建样式库" aria-label="新建样式库">❖</button>'+
    '</div>'+
    '<div class="gw-sym-banner" id="gw-sym-banner">'+
     '<div class="gw-sym-target-bar" id="gw-sym-target-bar">'+
      '<label>当前应用目标图层<select id="gw-sym-target-layer"></select></label>'+
      '<button type="button" class="gw-btn gw-primary" id="gw-sym-apply-to-layer" style="height:26px;padding:0 10px;font-size:12px;">应用选中样式到图层</button>'+
      '<button type="button" class="gw-btn" id="gw-sym-extract-from-layer" style="height:26px;padding:0 10px;font-size:12px;">提取当前图层样式入库</button>'+
      '<span id="gw-sym-selected-summary" style="margin-left:auto;color:var(--gw-subtext,#94a3b8);font-size:11.5px;"></span>'+
     '</div>'+
     '<span id="gw-sym-tag-edit-status" hidden></span>'+
    '</div>'+
   '</div>'+
   '<div class="gw-sym-body">'+
    '<aside class="gw-sym-left-panel" id="gw-sym-left-panel" aria-label="分组与标签树">'+
     '<div class="gw-sym-tree" id="gw-sym-group-tree" role="tree"></div>'+
     '<button type="button" class="gw-sym-left-btn" id="gw-sym-add-tag">添加标签</button>'+
     '<button type="button" class="gw-sym-left-btn" id="gw-sym-assign-tag" disabled data-gw-tip-desc="请先在左侧选择一个具体标签">编辑标签内容</button>'+
     '<button type="button" class="gw-sym-left-btn" id="gw-sym-add-smart">添加智能组</button>'+
     '<button type="button" class="gw-sym-left-btn" id="gw-sym-share-btn">导入/导出 ▾</button>'+
    '</aside>'+
    '<section class="gw-sym-right-panel" id="gw-sym-right-panel" aria-label="符号预览与管理">'+
     '<div class="gw-sym-tabs" id="gw-sym-type-tabs" role="tablist"></div>'+
     '<div class="gw-sym-view-host" id="gw-sym-view-host"></div>'+
     '<footer class="gw-sym-bottom-bar" id="gw-sym-bottom-bar">'+
      '<button type="button" class="gw-sym-icon-btn" id="gw-sym-btn-add" data-gw-tip-desc="新建符号" aria-label="新建">＋</button>'+
      '<button type="button" class="gw-sym-icon-btn" id="gw-sym-btn-remove" data-gw-tip-desc="删除符号" aria-label="删除">－</button>'+
      '<button type="button" class="gw-sym-icon-btn" id="gw-sym-btn-edit" data-gw-tip-desc="编辑符号" aria-label="编辑">✎</button>'+
      '<button type="button" class="gw-sym-icon-btn" id="gw-sym-btn-fav" data-gw-tip-desc="切换收藏状态" aria-label="切换收藏状态">★</button>'+
      '<span style="flex:1"></span>'+
      '<label class="gw-sym-slider-wrap" data-gw-tip-desc="缩放符号预览尺寸"><span>尺寸</span><input type="range" id="gw-sym-icon-slider" min="0" max="10" value="2"></label>'+
      '<button type="button" class="gw-sym-icon-btn is-active" id="gw-sym-view-icon" data-gw-tip-desc="图标视图" aria-label="图标视图">⊞</button>'+
      '<button type="button" class="gw-sym-icon-btn" id="gw-sym-view-list" data-gw-tip-desc="列表视图" aria-label="列表视图">☰</button>'+
      '<input type="search" class="gw-sym-search" id="gw-sym-search" placeholder="过滤符号..." aria-label="过滤符号">'+
     '</footer>'+
    '</section>'+
   '</div>'+
  '</div>'+
  /* === PANE 2: B07 LAYER ADVANCED RENDERER & LABELING INSPECTOR (REDESIGNED) === */
  '<div id="gw-sym-layer-pane" hidden style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;">'+
   '<div class="b07x-hero-bar">'+
    '<div class="b07x-preview-card">'+
     '<div class="b07x-preview-stage" id="b07x-live-preview"></div>'+
     '<div class="b07x-preview-meta"><strong id="b07x-preview-kind">面要素符号</strong><span id="b07x-preview-desc">纯色 · 20%</span></div>'+
    '</div>'+
    '<div class="b07x-hero-controls">'+
     '<label class="b07x-field">目标图层<select id="b07x-layer"></select></label>'+
     '<label class="b07x-field">渲染方式<select id="b07x-mode">'+
      '<option value="single">统一符号</option><option value="categorized">按字段分类</option>'+
      '<option value="graduatedColor">数值分级颜色</option><option value="graduatedSymbol">数值分级符号</option>'+
      '<option value="proportionalSymbol">点比例符号</option><option value="rules">字段规则渲染</option></select></label>'+
     '<label class="b07x-field">分类 / 分级字段<select id="b07x-field"></select></label>'+
    '</div>'+
   '</div>'+
   '<div class="b07x-workspace">'+
    '<section class="b07x-card">'+
     '<div class="b07x-card-head"><div class="b07x-card-title"><h4>基础外观与描边</h4><span class="b07x-card-sub">填充色、轮廓、纹理与透明度实时预览</span></div></div>'+
     '<div class="b07x-card-body">'+
      '<div class="b07x-grid-3">'+
       '<label class="b07x-field">基础颜色<div class="b07x-color-box"><input id="b07x-color" type="color" value="#4f9ed9"><span class="b07x-color-hex" data-hex-for="b07x-color">#4F9ED9</span></div></label>'+
       '<label class="b07x-field">轮廓颜色<div class="b07x-color-box"><input type="color" id="b07x-stroke-color" value="#ffffff"><span class="b07x-color-hex" data-hex-for="b07x-stroke-color">#FFFFFF</span></div></label>'+
       '<label class="b07x-field" id="b07x-fallback-wrap">未匹配类别颜色<div class="b07x-color-box"><input id="b07x-fallback" type="color" value="#4f9ed9"><span class="b07x-color-hex" data-hex-for="b07x-fallback">#4F9ED9</span></div></label>'+
       '<label class="b07x-field">不透明度 (0～100%)<div class="b07x-slider-combo"><input id="b07x-opacity-range" type="range" min="0" max="100" value="75"><span class="b07x-unit-input"><input id="b07x-opacity" type="number" min="0" max="100" value="75"><span class="b07x-unit-suffix">%</span></span></div></label>'+
       '<label class="b07x-field">线宽 (0.25～16 px)<input id="b07x-weight" type="number" min=".25" max="16" step=".25" value="2"></label>'+
       '<label class="b07x-field">轮廓宽度 (0～8 px)<input type="number" id="b07x-stroke-width" min="0" max="8" step=".25" value="1"></label>'+
      '</div>'+
      '<div class="b07x-grid-3" id="b07x-symbol-details">'+
       '<label class="b07x-field" id="b07x-radius-wrap">点半径 (1～30 px)<input id="b07x-radius" type="number" min="1" max="30" value="6"></label>'+
       '<label class="b07x-field" id="b07x-marker-wrap">点形状<select id="b07x-marker">'+
        '<option value="circle">圆形</option><option value="square">正方形</option>'+
        '<option value="diamond">菱形</option><option value="cross">十字</option>'+
        '<option value="triangle">三角形</option></select></label>'+
       '<label class="b07x-field" id="b07x-dash-wrap">线型<select id="b07x-dash">'+
        '<option value="solid">实线</option><option value="dash">虚线</option>'+
        '<option value="dot">点线</option><option value="dashdot">点划线</option></select></label>'+
       '<label class="b07x-field" id="b07x-pattern-wrap">面纹理<select id="b07x-pattern">'+
        '<option value="solid">纯色</option><option value="diagonal">斜线</option>'+
        '<option value="crosshatch">交叉线</option><option value="dots">点状</option></select></label>'+
      '</div>'+
      '<p class="b07x-note">点形状与面纹理采用离线绘制，改变后可保存工程。点形状/面纹理暂不与分级分类同时使用，防止覆盖真实数据驱动颜色。</p>'+
     '</div>'+
    '</section>'+
    '<section class="b07x-card" id="b07x-advanced">'+
     '<div class="b07x-card-head"><div class="b07x-card-title"><h4>分类 / 分级与规则</h4><span class="b07x-card-sub">基于只读样本生成类别与断点</span></div>'+
      '<button class="gw-btn" type="button" id="b07x-generate" style="height:28px;padding:0 11px;font-size:12px;">从只读样本生成类别 / 分级</button></div>'+
     '<div class="b07x-card-body">'+
      '<div class="b07x-grid-2">'+
       '<label class="b07x-field">分级算法<select id="b07x-method"><option value="equal">等距</option>'+
        '<option value="quantile">分位数</option><option value="jenks">自然断点（样本）</option>'+
        '<option value="manual">手工断点</option></select></label>'+
       '<label class="b07x-field">分级数目 (2～7)<input id="b07x-classes" type="number" min="2" max="7" value="5"></label>'+
      '</div>'+
      '<label class="b07x-field" id="b07x-manual-wrap">自定义断点（英文逗号分隔）<input id="b07x-manual" type="text" placeholder="10,20,30,40"></label>'+
      '<div class="b07x-grid-2" id="b07x-proportional-wrap">'+
       '<label class="b07x-field">最小符号大小<input id="b07x-minsize" type="number" value="3" min="1" max="30"></label>'+
       '<label class="b07x-field">最大符号大小<input id="b07x-maxsize" type="number" value="18" min="1" max="30"></label></div>'+
      '<label class="b07x-check-inline" id="b07x-numeric-rules-wrap"><input id="b07x-numeric-rules" type="checkbox">规则使用数值比较</label>'+
      '<div id="b07x-rows"></div>'+
      '<p class="b07x-note" id="b07x-coverage">从已加载或只读源字段抽样。不是全库分类统计。</p>'+
     '</div>'+
    '</section>'+
    '<section class="b07x-card">'+
     '<div class="b07x-card-head"><div class="b07x-card-title"><h4>统一符号库（ArcGIS .style / 国标图式）</h4><span class="b07x-card-sub">全站符号资源已统一归口至「符号库工作台」，避免新旧符号库冲突</span></div></div>'+
     '<div class="b07x-card-body">'+
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">'+
       '<span id="b07x-wb-current-sym" style="font-size:12px;color:var(--gw-subtext,#64748b);">当前图层尚未套用符号库图式</span>'+
       '<button type="button" class="gw-btn gw-primary" id="b07x-open-wb-card-btn" style="height:28px;padding:0 12px;font-size:12px;">打开符号库工作台挑选符号</button>'+
      '</div>'+
     '</div>'+
    '</section>'+
    '<section class="b07x-card">'+
     '<div class="b07x-card-head"><div class="b07x-card-title"><h4>离线中文标注</h4><span class="b07x-card-sub">屏幕可见区避让排版，不扫描完整数据源</span></div>'+
      '<label class="b07x-check-inline"><input id="b07x-label-enabled" type="checkbox">启用标注</label></div>'+
     '<div class="b07x-card-body b07x-label-body" id="b07x-label-body">'+
      '<div class="b07x-sub-label">标注字段与内容</div>'+
      '<div class="b07x-grid-3">'+
       '<label class="b07x-field">标注字段<select id="b07x-label-field"></select></label>'+
       '<label class="b07x-field">第二字段（可选）<select id="b07x-label-extra1"></select></label>'+
       '<label class="b07x-field">第三字段（可选）<select id="b07x-label-extra2"></select></label>'+
       '<label class="b07x-field">文本前缀<input id="b07x-label-prefix" type="text" placeholder="名称："></label>'+
       '<label class="b07x-field">文本后缀<input id="b07x-label-suffix" type="text" placeholder=""></label>'+
       '<label class="b07x-field">标注位置<select id="b07x-label-placement"><option value="auto">自动避让</option><option value="point">点要素</option><option value="line">线要素</option><option value="polygon">面要素</option></select></label>'+
       '<label class="b07x-field b07x-span-full">内容表达式（受限）<input type="text" id="b07x-label-expression" maxlength="200" placeholder="concat(&quot;名称&quot;, \' - \', &quot;宗地号&quot;)"></label>'+
      '</div>'+
      '<div class="b07x-sub-section">'+
       '<div class="b07x-sub-label">字体与样式</div>'+
       '<div class="b07x-grid-3">'+
        '<label class="b07x-field">字体族<select id="b07x-label-font"><option value="sans">无衬线</option><option value="serif">衬线</option><option value="mono">等宽</option></select></label>'+
        '<label class="b07x-field">字号 (9～28 px)<input type="number" id="b07x-label-size" value="12" min="9" max="28"></label>'+
        '<label class="b07x-field">标注优先级 (0～10)<input type="number" id="b07x-label-priority" value="5" min="0" max="10"></label>'+
        '<label class="b07x-field">文字颜色<div class="b07x-color-box"><input type="color" id="b07x-label-color" value="#2d3748"><span class="b07x-color-hex" data-hex-for="b07x-label-color">#2D3748</span></div></label>'+
        '<label class="b07x-field">描边颜色<div class="b07x-color-box"><input type="color" id="b07x-label-halo" value="#ffffff"><span class="b07x-color-hex" data-hex-for="b07x-label-halo">#FFFFFF</span></div></label>'+
        '<label class="b07x-field">描边宽度 (0～5 px)<input type="number" id="b07x-label-halo-width" value="1" min="0" max="5" step=".5"></label>'+
       '</div>'+
      '</div>'+
      '<div class="b07x-sub-section">'+
       '<div class="b07x-sub-label">可见缩放与位移</div>'+
       '<div class="b07x-grid-4">'+
        '<label class="b07x-field">最小缩放级别<input type="number" id="b07x-label-minzoom" value="9" min="0" max="22"></label>'+
        '<label class="b07x-field">最大缩放级别<input type="number" id="b07x-label-maxzoom" value="22" min="0" max="22"></label>'+
        '<label class="b07x-field">旋转角度 (°)<input type="number" id="b07x-label-rotation" min="-180" max="180" step="1" value="0"></label>'+
        '<label class="b07x-field">水平 / 垂直偏移 (px)<div class="b07x-inline-row"><input type="number" id="b07x-label-offset-x" min="-64" max="64" step="1" value="0" data-gw-tip-desc="水平偏移 X" aria-label="水平偏移 X"><input type="number" id="b07x-label-offset-y" min="-64" max="64" step="1" value="0" data-gw-tip-desc="垂直偏移 Y" aria-label="垂直偏移 Y"></div></label>'+
       '</div>'+
      '</div>'+
      '<div class="b07x-sub-section">'+
       '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;"><span class="b07x-sub-label">分类标注颜色（最多 8 项）</span><button id="b07x-add-label-class" class="gw-btn" type="button" style="height:27px;padding:0 10px;font-size:12px;">＋ 新增分类标注颜色</button></div>'+
       '<div id="b07x-label-classes"></div>'+
       '<p class="b07x-note">单字段保持原函数子集；多字段最多 3 个，仅允许平坦 concat("字段1", \' - \', "字段2") 或 coalesce("字段1", "字段2")。标注仅在屏幕可见区域取样避让，最多约 220 条。</p>'+
      '</div>'+
     '</div>'+
    '</section>'+
    '<p class="b07x-note" id="b07x-status">保存配置到工程，所有更改仅影响渲染，不修改原始文件。</p>'+
   '</div>'+
   '<footer class="gw-dialog-foot b07x-foot">'+
    '<div class="b07x-foot-io">'+
     '<button type="button" class="gw-btn" id="b07x-import">导入 JSON/QML/SLD</button>'+
     '<button type="button" class="gw-btn" id="b07x-export">导出 JSON</button>'+
     '<button type="button" class="gw-btn" id="b07x-export-qml">导出 QML</button>'+
     '<button type="button" class="gw-btn" id="b07x-export-sld">导出 SLD</button>'+
    '</div>'+
    '<div class="b07x-foot-actions">'+
     '<button type="button" class="gw-btn" data-close>取消</button>'+
     '<button type="button" class="gw-btn gw-primary" id="b07x-apply">应用</button>'+
    '</div>'+
   '</footer>'+
  '</div>'+
 '</section>';
 document.body.append(div);
 window.GWInteraction?.dialogOpened?.("symbolLibrary");
 const $=id=>div.querySelector("#"+id);

 function closePopMenu(){if(activePopMenu){activePopMenu.remove();activePopMenu=null;}}
 function switchPane(){
  activePane="layer";
  $("gw-sym-manager-pane").hidden=true;
  $("gw-sym-manager-pane").style.display="none";
  $("gw-sym-layer-pane").hidden=false;
  $("gw-sym-layer-pane").style.display="flex";
 }
 const openWorkbenchForCurrent=()=>{
  const lid=current()?.id||"";
  const kind=current()?.kind||"";
  const symType=kind==="polygon"?"fill":kind==="line"?"line":kind==="point"?"marker":"all";
  close();
  window.GWSymbolWorkbench?.open?.({tab:"symbols",type:symType,targetLayerId:lid});
 };
 if($("gw-sym-open-wb-btn"))$("gw-sym-open-wb-btn").onclick=openWorkbenchForCurrent;
 if($("gw-sym-rule-based-btn"))$("gw-sym-rule-based-btn").onclick=()=>{window.GWSymbolEditor?.openRuleBasedModal?.(current());};
 if($("gw-sym-save-lib-btn"))$("gw-sym-save-lib-btn").onclick=()=>{window.GWSymbolEditor?.saveLayerToLibrary?.(current());};
 if($("gw-sym-sync-scheme-btn"))$("gw-sym-sync-scheme-btn").onclick=()=>{window.GWSymbolEditor?.openSyncToSchemeModal?.(current());};
 if($("b07x-open-wb-card-btn"))$("b07x-open-wb-card-btn").onclick=openWorkbenchForCurrent;

 /* === Populate Top Source Bar & Target Layer Selector === */
 function renderDbSelect(){
  const sel=$("gw-sym-db-select");sel.replaceChildren();
  for(const db of catalog.databases){
   const opt=document.createElement("option");opt.value=db.id;opt.textContent=db.name;sel.append(opt);
  }
  sel.value=catalog.activeDb;
  sel.disabled=tagEditActive;
  $("gw-sym-db-add").disabled=tagEditActive;
  $("gw-sym-db-new").disabled=tagEditActive;
 }
 function renderTargetLayerSelect(){
  const sel=$("gw-sym-target-layer");sel.replaceChildren();
  if(!layers.length){
   const opt=document.createElement("option");opt.value="";opt.textContent="当前未加载矢量图层（仅管理符号库）";sel.append(opt);
   sel.disabled=true;$("gw-sym-apply-to-layer").disabled=true;$("gw-sym-extract-from-layer").disabled=true;
   return;
  }
  sel.disabled=false;$("gw-sym-apply-to-layer").disabled=false;$("gw-sym-extract-from-layer").disabled=false;
  for(const l of layers){
   const opt=document.createElement("option");opt.value=l.id;opt.textContent=l.name+" ("+({point:"点",line:"线",polygon:"面"}[l.kind]||l.kind)+")";sel.append(opt);
  }
  const activeLayer=layers.includes(state?.layer)?state.layer:layers[0];
  if(activeLayer)sel.value=activeLayer.id;
 }

 /* === Left Tree & Tag Assignment Mode === */
 function currentTagKey(){
  return activeTreeNode.startsWith("tag:")?activeTreeNode.slice(4):"";
 }
 function itemsInActiveDb(){
  if(catalog.activeDb==="default")return catalog.items;
  return catalog.items.filter(it=>it.db===catalog.activeDb);
 }
 function matchesSmartGroup(item,sg){
  if(!sg)return true;
  if(sg.ruleType==="category")return item.category===sg.ruleValue;
  if(sg.ruleType==="tag")return (item.tags||[]).includes(sg.ruleValue);
  if(sg.ruleType==="keyword")return item.name.toLowerCase().includes(String(sg.ruleValue||"").toLowerCase());
  return true;
 }
 function filteredItems(){
  let list=itemsInActiveDb();
  if(!tagEditActive){
   if(activeTreeNode==="favorites")list=list.filter(it=>it.favorite);
   else if(activeTreeNode.startsWith("tag:")){
    const tag=activeTreeNode.slice(4);
    list=list.filter(it=>(it.tags||[]).includes(tag));
   }else if(activeTreeNode.startsWith("smart:")){
    const sgId=activeTreeNode.slice(6);
    const sg=catalog.smartGroups.find(g=>g.id===sgId);
    list=list.filter(it=>matchesSmartGroup(it,sg));
   }
  }
  if(activeTypeTab!=="all")list=list.filter(it=>it.category===activeTypeTab);
  if(searchText.trim()){
   const q=searchText.trim().toLowerCase();
   list=list.filter(it=>it.name.toLowerCase().includes(q)||(it.tags||[]).some(t=>t.toLowerCase().includes(q)));
  }
  return list;
 }

 function renderTree(){
  const host=$("gw-sym-group-tree");host.replaceChildren();
  const dbItems=itemsInActiveDb();
  const mkNode=(key,label,count,isChild=false)=>{
   const btn=document.createElement("button");
   btn.type="button";
   btn.className="gw-sym-tree-item"+(isChild?" is-child":"")+(activeTreeNode===key?" is-selected":"")+
    (tagEditActive&&key==="tag:"+tagEditTarget?" is-tag-editing-target":"");
   btn.innerHTML='<span>'+esc(label)+'</span><span class="gw-sym-tree-badge">'+count+'</span>';
   btn.onclick=()=>{
    if(tagEditActive){
     window.GeoWorkspace?.toast?.("请先点击「完成标签编辑」，再切换分组或标签。",true);
     return;
    }
    activeTreeNode=key;
    refreshTagAssignmentControls();
    renderTree();
    renderItems();
   };
   return btn;
  };
  host.append(mkNode("favorites","★ 收藏夹",dbItems.filter(x=>x.favorite).length));
  host.append(mkNode("all","❖ 全部",dbItems.length));
  const tagHd=document.createElement("div");tagHd.className="gw-sym-tree-group-hd";tagHd.innerHTML="<span>🏷 标签</span>";
  host.append(tagHd);
  for(const t of catalog.tags){
   const cnt=dbItems.filter(x=>(x.tags||[]).includes(t)).length;
   host.append(mkNode("tag:"+t,t,cnt,true));
  }
  const sgHd=document.createElement("div");sgHd.className="gw-sym-tree-group-hd";sgHd.innerHTML="<span>⚡ 智能组</span>";
  host.append(sgHd);
  for(const sg of catalog.smartGroups){
   const cnt=dbItems.filter(x=>matchesSmartGroup(x,sg)).length;
   host.append(mkNode("smart:"+sg.id,sg.name,cnt,true));
  }
 }

 function refreshTagAssignmentControls(){
  const btn=$("gw-sym-assign-tag"),banner=$("gw-sym-banner"),targetBar=$("gw-sym-target-bar"),status=$("gw-sym-tag-edit-status");
  const tagKey=currentTagKey();
  if(tagEditActive){
   btn.disabled=false;
   btn.textContent="完成标签编辑";
   btn.classList.add("is-active-tag-edit");
   banner.classList.add("is-tag-editing");
   targetBar.hidden=true;
   status.hidden=false;
   status.textContent="正在编辑标签："+tagEditTarget+"。可用上方类型页筛选候选；勾选要归入的符号，完成前不能切换标签或样式库。";
  }else{
   btn.textContent="编辑标签内容";
   btn.classList.remove("is-active-tag-edit");
   btn.disabled=!tagKey;
   btn.title=tagKey?("勾选要归入「"+tagKey+"」的符号"):"请先在左侧选择一个具体标签";
   banner.classList.remove("is-tag-editing");
   targetBar.hidden=false;
   status.hidden=true;
  }
  $("gw-sym-add-tag").disabled=tagEditActive;
  $("gw-sym-add-smart").disabled=tagEditActive;
  $("gw-sym-share-btn").disabled=tagEditActive;
  $("gw-sym-bottom-bar").hidden=tagEditActive;
  renderDbSelect();
 }

 function renderTypeTabs(){
  const host=$("gw-sym-type-tabs");host.replaceChildren();
  for(const tab of TYPE_TABS){
   const btn=document.createElement("button");
   btn.type="button";
   btn.className="gw-sym-tab"+(activeTypeTab===tab.id?" is-active":"");
   btn.dataset.tabId=tab.id;
   btn.textContent=tab.label;
   btn.onclick=()=>{activeTypeTab=tab.id;renderTypeTabs();renderItems();};
   host.append(btn);
  }
 }

 function updateSelectedSummary(){
  const item=catalog.items.find(x=>x.id===selectedItemId);
  const el=$("gw-sym-selected-summary");
  if(!el)return;
  if(!item){el.textContent="未选中符号";return;}
  const catLabel=TYPE_TABS.find(t=>t.id===item.category)?.label||item.category;
  el.textContent="当前选中："+item.name+"（"+catLabel+"）";
 }

 function renderItems(){
  const host=$("gw-sym-view-host");host.replaceChildren();
  const list=filteredItems();
  if(!list.some(x=>x.id===selectedItemId))selectedItemId=list[0]?.id||"";
  updateSelectedSummary();
  const iconW=82+iconScale*6,iconH=48+iconScale*4,cardW=iconW+36;
  host.style.setProperty("--gw-sym-card-w",cardW+"px");
  if(!list.length){
   const empty=document.createElement("p");
   empty.className="gw-hint";
   empty.style.padding="28px";
   empty.style.textAlign="center";
   empty.textContent="当前筛选条件下没有匹配的符号或样式资源。可点击左下角「＋ 新建」创建。";
   host.append(empty);
   return;
  }
  if(viewMode==="list"&&!tagEditActive){
   const table=document.createElement("table");
   table.className="gw-sym-list-table";
   table.innerHTML='<thead><tr><th style="width:96px">预览</th><th>名称</th><th>类型</th><th>标签</th><th>收藏</th></tr></thead><tbody></tbody>';
   const tbody=table.querySelector("tbody");
   for(const item of list){
    const tr=document.createElement("tr");
    tr.className="gw-sym-list-row"+(item.id===selectedItemId?" is-selected":"");
    const catLabel=TYPE_TABS.find(t=>t.id===item.category)?.label||item.category;
    tr.innerHTML='<td>'+renderItemSvg(item,76,38)+'</td><td><b>'+esc(item.name)+'</b></td><td>'+esc(catLabel)+'</td><td>'+esc((item.tags||[]).join(", ")||"—")+'</td><td>'+(item.favorite?"★ 已收藏":"☆")+'</td>';
    tr.onclick=()=>{selectedItemId=item.id;renderItems();};
    tr.ondblclick=()=>{selectedItemId=item.id;openChildEditor({mode:"edit",item});};
    tbody.append(tr);
   }
   host.append(table);
   return;
  }
  const grid=document.createElement("div");
  grid.className="gw-sym-grid";
  for(const item of list){
   const card=document.createElement("div");
   card.className="gw-sym-card"+(item.id===selectedItemId?" is-selected":"");
   card.dataset.itemId=item.id;
   const catLabel=TYPE_TABS.find(t=>t.id===item.category)?.label||item.category;
   const checked=tagEditChecks.get(item.id)??(item.tags||[]).includes(tagEditTarget);
   card.innerHTML=
    (tagEditActive?'<input type="checkbox" class="gw-sym-card-check" '+(checked?"checked":"")+' aria-label="归入标签 '+esc(item.name)+'">':'')+
    '<button type="button" class="gw-sym-card-fav'+(item.favorite?" is-fav":"")+'" data-gw-tip-desc="收藏或取消收藏" aria-label="收藏 '+esc(item.name)+'">★</button>'+
    '<div class="gw-sym-card-thumb">'+renderItemSvg(item,iconW,iconH)+'</div>'+
    '<div class="gw-sym-card-title" data-gw-tip-desc="'+esc(item.name)+'">'+esc(item.name)+'</div>'+
    '<div class="gw-sym-card-meta">'+esc(catLabel+(item.tags?.length?" · "+item.tags.join("/"):""))+'</div>';
   const favBtn=card.querySelector(".gw-sym-card-fav");
   if(favBtn)favBtn.onclick=ev=>{
    ev.stopPropagation();
    item.favorite=!item.favorite;
    saveCatalogState(catalog);
    renderTree();renderItems();
   };
   const chk=card.querySelector(".gw-sym-card-check");
   if(chk)chk.onclick=ev=>{
    ev.stopPropagation();
    tagEditChecks.set(item.id,chk.checked);
   };
   card.onclick=()=>{
    if(tagEditActive&&chk){
     chk.checked=!chk.checked;
     tagEditChecks.set(item.id,chk.checked);
     return;
    }
    selectedItemId=item.id;
    renderItems();
   };
   card.ondblclick=()=>{
    if(tagEditActive)return;
    selectedItemId=item.id;
    openChildEditor({mode:"edit",item});
   };
   grid.append(card);
  }
  host.append(grid);
 }

 /* === Child Dialog Shell for the 15 New Commands & Item Editing & Tag/SmartGroup Creation === */
 function openModalSubDialog(title,subtitle,bodyHtml,onConfirm){
  closePopMenu();
  const scrim=document.createElement("div");
  scrim.className="gw-sym-child-backdrop";
  scrim.innerHTML='<section class="gw-sym-child-dialog" role="dialog" aria-modal="true" aria-label="'+esc(title)+'">'+
   '<header class="gw-dialog-head"><div><span class="gw-mini-label">ZEROGIS / SYMBOL EDITOR</span><h3>'+esc(title)+'</h3>'+(subtitle?'<small style="font-size:11.5px;color:var(--gw-subtext,#94a3b8);">'+esc(subtitle)+'</small>':'')+'</div>'+
   '<button type="button" class="gw-x" data-sub-close aria-label="关闭">✕</button></header>'+
   '<div class="gw-dialog-body" style="overflow-y:auto;padding:14px 18px;">'+bodyHtml+'</div>'+
   '<footer class="gw-dialog-foot"><button type="button" class="gw-btn" data-sub-close>取消</button><button type="button" class="gw-btn gw-primary" data-sub-ok>确定</button></footer></section>';
  div.append(scrim);
  const closeSub=()=>scrim.remove();
  scrim.querySelectorAll("[data-sub-close]").forEach(b=>b.onclick=closeSub);
  scrim.querySelector("[data-sub-ok]").onclick=()=>{
   try{
    if(onConfirm(scrim)!==false)closeSub();
   }catch(err){window.GeoWorkspace?.toast?.(err.message,true);}
  };
  return scrim;
 }

 function openChildEditor({mode="new",cmdId="marker_symbol",item=null}){
  const cmd=NEW_ITEM_COMMANDS.find(c=>c.id===cmdId)||NEW_ITEM_COMMANDS[0];
  const category=item?item.category:cmd.category;
  const geomType=item?(item.labelSettings?.geomType||item.patch?.geomType||(category==="marker"?"point":category==="line"?"line":"polygon")):(cmd.geomType||(category==="marker"?"point":category==="line"?"line":"polygon"));
  const title=mode==="edit"?("编辑 · "+item.name):cmd.title;
  const initName=item?item.name:(cmd.title.replace(/^新建/,"")+" "+(catalog.items.filter(x=>x.category===category).length+1));
  const initTags=item?(item.tags||[]).join(", "):(currentTagKey()||"彩色");
  const initFav=item?Boolean(item.favorite):true;

  let fieldsHtml="";
  if(category==="marker"||category==="line"||category==="fill"){
   const p=item?.preset||{color:"#217fe8",opacity:0.8,radius:6,weight:2.2,decoration:{marker:"circle",strokeColor:"#ffffff",strokeWidth:1.5,dash:"solid",pattern:"solid"}};
   const d=p.decoration||{};
   fieldsHtml=
    '<div class="gw-sym-form-row"><span>主颜色</span><input type="color" id="sub-sym-color" value="'+esc(p.color||"#217fe8")+'"></div>'+
    '<div class="gw-sym-form-row"><span>不透明度 (%)</span><input type="number" id="sub-sym-opacity" min="0" max="100" value="'+Math.round((p.opacity??0.8)*100)+'"></div>'+
    (category==="marker"?
     '<div class="gw-sym-form-row"><span>点形状</span><select id="sub-sym-marker"><option value="circle">圆形</option><option value="square">正方形</option><option value="diamond">菱形</option><option value="cross">十字</option><option value="triangle">三角形</option></select></div>'+
     '<div class="gw-sym-form-row"><span>点半径 (1～30)</span><input type="number" id="sub-sym-radius" min="1" max="30" step="0.5" value="'+(p.radius??6)+'"></div>'+
     '<div class="gw-sym-form-row"><span>轮廓颜色</span><input type="color" id="sub-sym-stroke-color" value="'+esc(d.strokeColor||"#ffffff")+'"></div>'+
     '<div class="gw-sym-form-row"><span>轮廓宽度 (px)</span><input type="number" id="sub-sym-stroke-width" min="0" max="8" step="0.25" value="'+(d.strokeWidth??1.5)+'"></div>'
    :category==="line"?
     '<div class="gw-sym-form-row"><span>线型</span><select id="sub-sym-dash"><option value="solid">实线</option><option value="dash">虚线</option><option value="dot">点线</option><option value="dashdot">点划线</option></select></div>'+
     '<div class="gw-sym-form-row"><span>线宽 (0.25～16)</span><input type="number" id="sub-sym-weight" min="0.25" max="16" step="0.25" value="'+(p.weight??2.4)+'"></div>'
    :
     '<div class="gw-sym-form-row"><span>填充纹理</span><select id="sub-sym-pattern"><option value="solid">纯色填充</option><option value="diagonal">斜线填充</option><option value="crosshatch">交叉网格</option><option value="dots">点状纹理</option></select></div>'+
     '<div class="gw-sym-form-row"><span>边界颜色</span><input type="color" id="sub-sym-stroke-color" value="'+esc(d.strokeColor||"#1864ab")+'"></div>'+
     '<div class="gw-sym-form-row"><span>边界宽度 (px)</span><input type="number" id="sub-sym-stroke-width" min="0" max="8" step="0.25" value="'+(d.strokeWidth??1.6)+'"></div>'+
     '<div class="gw-sym-form-row"><span>边界线型</span><select id="sub-sym-dash"><option value="solid">实线</option><option value="dash">虚线</option><option value="dot">点线</option><option value="dashdot">点划线</option></select></div>'
    );
  }else if(category==="ramp"){
   const subType=item?.ramp?.subType||cmdId;
   const stops=item?.ramp?.stops||["#e6f4ff","#217fe8","#002c8c"];
   if(subType==="color_brewer_ramp"){
    fieldsHtml=
     '<div class="gw-sym-form-row"><span>ColorBrewer 方案</span><select id="sub-ramp-scheme">'+
      Object.keys(BREWER_SCHEMES).map(k=>'<option value="'+k+'">'+k+'</option>').join("")+'</select></div>'+
     '<div class="gw-sym-form-row"><span>颜色数量</span><input type="number" id="sub-ramp-count" min="3" max="9" value="5"></div>';
   }else if(subType==="cpt_city_ramp"){
    fieldsHtml=
     '<div class="gw-sym-form-row"><span>cpt-city 目录</span><select id="sub-ramp-cpt">'+
      CPT_CATALOG.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join("")+'</select></div>';
   }else if(subType==="random_ramp"){
    fieldsHtml=
     '<div class="gw-sym-form-row"><span>颜色数量</span><input type="number" id="sub-ramp-count" min="3" max="12" value="6"></div>'+
     '<div class="gw-sym-form-row"><span>随机种子色</span><input type="color" id="sub-ramp-c1" value="'+esc(stops[0]||"#217fe8")+'"></div>';
   }else{
    fieldsHtml=
     '<div class="gw-sym-form-row"><span>起点颜色</span><input type="color" id="sub-ramp-c1" value="'+esc(stops[0]||"#e6f4ff")+'"></div>'+
     '<div class="gw-sym-form-row"><span>中段颜色</span><input type="color" id="sub-ramp-c2" value="'+esc(stops[Math.floor(stops.length/2)]||"#217fe8")+'"></div>'+
     '<div class="gw-sym-form-row"><span>终点颜色</span><input type="color" id="sub-ramp-c3" value="'+esc(stops.at(-1)||"#002c8c")+'"></div>';
   }
  }else if(category==="text_format"||category==="label_settings"){
   const tf=item?.textFormat||item?.labelSettings||{font:"sans",size:13,color:"#1e293b",halo:"#ffffff",haloWidth:1.5,prefix:"",suffix:"",placement:geomType};
   const geomTitle=geomType==="point"?"点要素位置":geomType==="line"?"线要素沿线":"多边形内部";
   fieldsHtml=
    (category==="label_settings"?'<div class="gw-sym-form-row"><span>几何标注类型</span><input type="text" value="'+geomTitle+' ('+geomType+')" disabled></div>':'')+
    '<div class="gw-sym-form-row"><span>字体族</span><select id="sub-txt-font"><option value="sans">无衬线 (Microsoft YaHei)</option><option value="serif">衬线 (SimSun)</option><option value="mono">等宽 (Consolas)</option></select></div>'+
    '<div class="gw-sym-form-row"><span>字体大小 (9～28)</span><input type="number" id="sub-txt-size" min="9" max="28" value="'+(tf.size||13)+'"></div>'+
    '<div class="gw-sym-form-row"><span>文字颜色</span><input type="color" id="sub-txt-color" value="'+esc(tf.color||"#1e293b")+'"></div>'+
    '<div class="gw-sym-form-row"><span>光晕描边颜色</span><input type="color" id="sub-txt-halo" value="'+esc(tf.halo||"#ffffff")+'"></div>'+
    '<div class="gw-sym-form-row"><span>光晕宽度 (0～5)</span><input type="number" id="sub-txt-halo-w" min="0" max="5" step="0.5" value="'+(tf.haloWidth??1.5)+'"></div>'+
    (category==="label_settings"?
     '<div class="gw-sym-form-row"><span>文本前缀</span><input type="text" id="sub-txt-prefix" value="'+esc(tf.prefix||"")+'" placeholder="例如：【"></div>'+
     '<div class="gw-sym-form-row"><span>文本后缀</span><input type="text" id="sub-txt-suffix" value="'+esc(tf.suffix||"")+'" placeholder="例如：】"></div>'
    :"");
  }else if(category==="legend_patch"){
   const pt=item?.patch||{geomType,color:"#4f9ed9",strokeColor:"#1864ab",strokeWidth:1.6};
   const geomLabel=geomType==="point"?"标记图例图斑":geomType==="line"?"线图例图斑":"填充图例图斑";
   fieldsHtml=
    '<div class="gw-sym-form-row"><span>图斑几何类型</span><input type="text" value="'+geomLabel+'" disabled></div>'+
    '<div class="gw-sym-form-row"><span>主填充/线条色</span><input type="color" id="sub-pat-color" value="'+esc(pt.color||"#4f9ed9")+'"></div>'+
    '<div class="gw-sym-form-row"><span>边框/描边色</span><input type="color" id="sub-pat-stroke" value="'+esc(pt.strokeColor||"#1864ab")+'"></div>'+
    '<div class="gw-sym-form-row"><span>描边线宽 (px)</span><input type="number" id="sub-pat-sw" min="0.5" max="8" step="0.25" value="'+(pt.strokeWidth??1.6)+'"></div>';
  }

  const bodyHtml=
   '<div id="sub-live-preview" style="display:flex;align-items:center;justify-content:center;padding:10px;margin-bottom:12px;border-radius:8px;border:1px solid var(--gw-line,rgba(148,163,184,0.24));background:var(--gw-bg,rgba(15,23,42,0.5));"></div>'+
   '<div class="gw-sym-form-row"><span>名称</span><input type="text" id="sub-sym-name" maxlength="48" value="'+esc(initName)+'"></div>'+
   fieldsHtml+
   '<div class="gw-sym-form-row"><span>所属标签</span><input type="text" id="sub-sym-tags" value="'+esc(initTags)+'" placeholder="多个标签用逗号分隔，如：彩色, 权籍地籍"></div>'+
   '<div class="gw-sym-form-row"><span>收藏夹</span><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="sub-sym-fav" '+(initFav?"checked":"")+'>加入收藏夹</label></div>';

  const modal=openModalSubDialog(title,"配置完成后保存至当前样式库",bodyHtml,scrim=>{
   const q=id=>scrim.querySelector("#"+id);
   const nameVal=q("sub-sym-name")?.value?.trim();
   if(!nameVal)throw Error("请输入有效的符号名称");
   const tagsVal=(q("sub-sym-tags")?.value||"").split(/[,，]/).map(s=>s.trim()).filter(Boolean);
   for(const t of tagsVal)if(!catalog.tags.includes(t))catalog.tags.push(t);
   const favVal=Boolean(q("sub-sym-fav")?.checked);
   const record=buildDraftItem(scrim,nameVal,tagsVal,favVal);
   if(mode==="edit"&&item){
    Object.assign(item,record,{id:item.id});
    selectedItemId=item.id;
   }else{
    record.id="sym-"+category+"-"+Date.now();
    catalog.items.unshift(record);
    selectedItemId=record.id;
   }
   syncItemToB07Library(record);
   saveCatalogState(catalog);
   renderTree();renderItems();refreshLibrary();
   window.GeoWorkspace?.toast?.((mode==="edit"?"已更新样式：":"已新建并保存样式：")+nameVal);
  });

  function buildDraftItem(scrim,nameVal="预览",tagsVal=[],favVal=false){
   const q=id=>scrim.querySelector("#"+id);
   const base={id:item?.id||"preview",name:nameVal,category,db:catalog.activeDb==="default"?"project":catalog.activeDb,favorite:favVal,tags:tagsVal};
   if(category==="marker"||category==="line"||category==="fill"){
    const color=C().safeColor(q("sub-sym-color")?.value||"#217fe8");
    const opacity=Math.max(0,Math.min(1,Number(q("sub-sym-opacity")?.value??80)/100));
    const radius=Math.max(1,Math.min(30,Number(q("sub-sym-radius")?.value??6)));
    const weight=Math.max(0.25,Math.min(16,Number(q("sub-sym-weight")?.value??2.2)));
    const strokeColor=C().safeColor(q("sub-sym-stroke-color")?.value||color);
    const strokeWidth=Math.max(0,Math.min(8,Number(q("sub-sym-stroke-width")?.value??1.5)));
    const marker=category==="marker"?(q("sub-sym-marker")?.value||"circle"):"circle";
    const dash=category!=="marker"?(q("sub-sym-dash")?.value||"solid"):"solid";
    const pattern=category==="fill"?(q("sub-sym-pattern")?.value||"solid"):"solid";
    base.preset={schema:"zerogis.symbol-preset",version:1,color,opacity,radius,weight,decoration:{marker,strokeColor,strokeWidth,dash,pattern}};
   }else if(category==="ramp"){
    const subType=item?.ramp?.subType||cmdId;
    if(subType==="color_brewer_ramp"){
     const scheme=q("sub-ramp-scheme")?.value||"Spectral";
     base.ramp={subType,scheme,stops:(BREWER_SCHEMES[scheme]||BREWER_SCHEMES.Spectral).slice()};
    }else if(subType==="cpt_city_ramp"){
     const cid=q("sub-ramp-cpt")?.value||"dem-elevation";
     const found=CPT_CATALOG.find(c=>c.id===cid)||CPT_CATALOG[0];
     base.ramp={subType,catalogId:found.id,stops:found.stops.slice()};
    }else if(subType==="random_ramp"){
     const cnt=Math.max(3,Math.min(12,Number(q("sub-ramp-count")?.value||6)));
     const c1=q("sub-ramp-c1")?.value||"#217fe8";
     const palette=[c1,"#2fb673","#f08c00","#e03131","#7048e8","#1098ad","#d6336c","#5c940d","#f59f00","#1c7ed6","#be4bdb","#0ca678"];
     base.ramp={subType,stops:palette.slice(0,cnt)};
    }else{
     base.ramp={subType,stops:[q("sub-ramp-c1")?.value||"#e6f4ff",q("sub-ramp-c2")?.value||"#217fe8",q("sub-ramp-c3")?.value||"#002c8c"]};
    }
   }else if(category==="text_format"){
    base.textFormat={font:q("sub-txt-font")?.value||"sans",size:Math.max(9,Math.min(28,Number(q("sub-txt-size")?.value||13))),color:C().safeColor(q("sub-txt-color")?.value||"#1e293b"),halo:C().safeColor(q("sub-txt-halo")?.value||"#ffffff"),haloWidth:Math.max(0,Math.min(5,Number(q("sub-txt-halo-w")?.value??1.5)))};
   }else if(category==="label_settings"){
    base.labelSettings={geomType,placement:geomType,font:q("sub-txt-font")?.value||"sans",size:Math.max(9,Math.min(28,Number(q("sub-txt-size")?.value||13))),color:C().safeColor(q("sub-txt-color")?.value||"#1e293b"),halo:C().safeColor(q("sub-txt-halo")?.value||"#ffffff"),haloWidth:Math.max(0,Math.min(5,Number(q("sub-txt-halo-w")?.value??1.5))),prefix:q("sub-txt-prefix")?.value||"",suffix:q("sub-txt-suffix")?.value||"",rotation:0,offsetX:0,offsetY:0};
   }else{
    base.patch={geomType,shape:"standard",color:C().safeColor(q("sub-pat-color")?.value||"#4f9ed9"),strokeColor:C().safeColor(q("sub-pat-stroke")?.value||"#1864ab"),strokeWidth:Math.max(0.5,Math.min(8,Number(q("sub-pat-sw")?.value??1.6)))};
   }
   return base;
  }

  if(item?.preset?.decoration){
   const d=item.preset.decoration;
   if(modal.querySelector("#sub-sym-marker"))modal.querySelector("#sub-sym-marker").value=d.marker||"circle";
   if(modal.querySelector("#sub-sym-dash"))modal.querySelector("#sub-sym-dash").value=d.dash||"solid";
   if(modal.querySelector("#sub-sym-pattern"))modal.querySelector("#sub-sym-pattern").value=d.pattern||"solid";
  }
  const updateSubPreview=()=>{
   const host=modal.querySelector("#sub-live-preview");
   if(!host)return;
   try{host.innerHTML=renderItemSvg(buildDraftItem(modal),160,68);}catch(_){}
  };
  modal.querySelectorAll("input,select").forEach(el=>el.addEventListener("input",updateSubPreview));
  updateSubPreview();
 }

 /* === Bind Bottom Bar, Left Panel & Top Bar Actions === */
 $("gw-sym-db-select").onchange=()=>{
  if(tagEditActive)return;
  catalog.activeDb=$("gw-sym-db-select").value;
  saveCatalogState(catalog);
  renderTree();renderItems();
 };
 $("gw-sym-db-add").onclick=()=>{
  if(tagEditActive)return;
  void importStylePresetFile();
 };
 $("gw-sym-db-new").onclick=()=>{
  if(tagEditActive)return;
  openModalSubDialog("新建样式库","创建新的工程样式数据库，用于分类存放自定义符号与色带",
   '<div class="gw-sym-form-row"><span>样式库名称</span><input type="text" id="sub-db-name" maxlength="32" value="自定义样式库 '+(catalog.databases.length+1)+'"></div>',
   scrim=>{
    const name=scrim.querySelector("#sub-db-name")?.value?.trim();
    if(!name)throw Error("样式库名称不能为空");
    const id="db-"+Date.now();
    catalog.databases.push({id,name,builtin:false});
    catalog.activeDb=id;
    saveCatalogState(catalog);
    renderDbSelect();renderTree();renderItems();
    window.GeoWorkspace?.toast?.("已创建并切换至样式库："+name);
   });
 };
 $("gw-sym-add-tag").onclick=()=>{
  if(tagEditActive)return;
  openModalSubDialog("添加标签","新建符号分类标签，可在左侧标签树中筛选与管理",
   '<div class="gw-sym-form-row"><span>标签名称</span><input type="text" id="sub-tag-name" maxlength="24" placeholder="例如：专项规划"></div>',
   scrim=>{
    const name=scrim.querySelector("#sub-tag-name")?.value?.trim();
    if(!name||setOfQuestionMarks(name))throw Error("请输入有效的中文或英文标签名称");
    if(catalog.tags.includes(name))throw Error("该标签已存在");
    catalog.tags.push(name);
    activeTreeNode="tag:"+name;
    saveCatalogState(catalog);
    renderTree();refreshTagAssignmentControls();renderItems();
    window.GeoWorkspace?.toast?.("已添加标签："+name);
   });
 };
 function setOfQuestionMarks(s){return [...s].every(ch=>ch==="?"||ch==="？");}
 $("gw-sym-assign-tag").onclick=()=>{
  if(tagEditActive){
   for(const [itemId,checked] of tagEditChecks.entries()){
    const it=catalog.items.find(x=>x.id===itemId);
    if(!it)continue;
    const set=new Set(it.tags||[]);
    if(checked)set.add(tagEditTarget);else set.delete(tagEditTarget);
    it.tags=[...set];
   }
   tagEditActive=false;tagEditTarget="";tagEditChecks.clear();
   saveCatalogState(catalog);
   refreshTagAssignmentControls();renderTree();renderItems();
   window.GeoWorkspace?.toast?.("已完成标签内容更新");
   return;
  }
  const tagKey=currentTagKey();
  if(!tagKey){window.GeoWorkspace?.toast?.("请先在左侧「标签」下选择一个具体标签",true);return;}
  tagEditActive=true;tagEditTarget=tagKey;tagEditChecks.clear();
  for(const it of catalog.items)tagEditChecks.set(it.id,(it.tags||[]).includes(tagKey));
  refreshTagAssignmentControls();renderTree();renderItems();
 };
 $("gw-sym-add-smart").onclick=()=>{
  if(tagEditActive)return;
  openModalSubDialog("添加智能组","按符号类型、标签或名称关键词自动聚合匹配的符号",
   '<div class="gw-sym-form-row"><span>智能组名称</span><input type="text" id="sub-sg-name" maxlength="24" placeholder="例如：红色系符号"></div>'+
   '<div class="gw-sym-form-row"><span>匹配规则</span><select id="sub-sg-type"><option value="keyword">按名称关键词包含</option><option value="tag">按包含指定标签</option><option value="category">按符号几何类别</option></select></div>'+
   '<div class="gw-sym-form-row"><span>匹配值</span><input type="text" id="sub-sg-val" maxlength="24" value="红" placeholder="输入关键词、标签名或 marker/line/fill"></div>',
   scrim=>{
    const name=scrim.querySelector("#sub-sg-name")?.value?.trim();
    const ruleType=scrim.querySelector("#sub-sg-type")?.value||"keyword";
    const ruleValue=scrim.querySelector("#sub-sg-val")?.value?.trim();
    if(!name||!ruleValue)throw Error("请填写智能组名称与匹配值");
    const id="sg-"+Date.now();
    catalog.smartGroups.push({id,name,ruleType,ruleValue});
    activeTreeNode="smart:"+id;
    saveCatalogState(catalog);
    renderTree();renderItems();
    window.GeoWorkspace?.toast?.("已创建智能组："+name);
   });
 };

 function openPopupMenu(anchorBtn,entries){
  closePopMenu();
  const menu=document.createElement("div");
  menu.className="gw-sym-pop-menu";
  for(const entry of entries){
   if(entry.sep){
    const s=document.createElement("div");s.className="gw-sym-pop-sep";menu.append(s);
    continue;
   }
   const itemBtn=document.createElement("button");
   itemBtn.type="button";
   itemBtn.className="gw-sym-pop-item";
   itemBtn.textContent=entry.label;
   if(entry.cmdId)itemBtn.dataset.newCmdId=entry.cmdId;
   itemBtn.onclick=ev=>{ev.stopPropagation();closePopMenu();entry.run();};
   menu.append(itemBtn);
  }
  div.append(menu);
  activePopMenu=menu;
  const rect=anchorBtn.getBoundingClientRect?.()||{left:240,top:480,bottom:510};
  const mHeight=Math.min(420,entries.length*30+16);
  const top=Math.max(16,rect.top>mHeight+20?rect.top-mHeight-6:rect.bottom+4);
  menu.style.left=Math.max(16,Math.min(window.innerWidth?window.innerWidth-250:750,rect.left))+"px";
  menu.style.top=top+"px";
 }

 $("gw-sym-btn-add").onclick=ev=>{
  ev.stopPropagation();
  const entries=[];
  for(const cmd of NEW_ITEM_COMMANDS){
   entries.push({label:cmd.menuText,cmdId:cmd.id,run:()=>openChildEditor({mode:"new",cmdId:cmd.id})});
   if(cmd.sepAfter)entries.push({sep:true});
  }
  openPopupMenu($("gw-sym-btn-add"),entries);
 };
 $("gw-sym-share-btn").onclick=ev=>{
  ev.stopPropagation();
  openPopupMenu($("gw-sym-share-btn"),[
   {label:"导入样式文件 (JSON / QML / SLD)...",run:()=>void importStylePresetFile()},
   {sep:true},
   {label:"导出选中符号 (JSON)...",run:()=>exportSelectedFromLibrary("json")},
   {label:"导出选中符号 (QGIS QML)...",run:()=>exportSelectedFromLibrary("qml")},
   {label:"导出选中符号 (OGC SLD)...",run:()=>exportSelectedFromLibrary("sld")},
   {sep:true},
   {label:"导出完整本机符号库 (.json)...",run:()=>{
    const payload=window.GWB07Library?.read?window.GWB07Library.read():{schema:"zerogis.symbol-library",version:1,entries:[]};
    downloadBlob(JSON.stringify(payload,null,2),"zerogis-symbol-library.json","application/json");
    window.GeoWorkspace?.toast?.("已导出完整符号库 JSON");
   }}
  ]);
 };
 $("gw-sym-btn-edit").onclick=()=>{
  const it=catalog.items.find(x=>x.id===selectedItemId);
  if(!it){window.GeoWorkspace?.toast?.("请先选择一个符号或样式项",true);return;}
  openChildEditor({mode:"edit",item:it});
 };
 $("gw-sym-btn-remove").onclick=()=>{
  const idx=catalog.items.findIndex(x=>x.id===selectedItemId);
  if(idx<0){window.GeoWorkspace?.toast?.("请先选择要删除的符号项",true);return;}
  const [removed]=catalog.items.splice(idx,1);
  removeItemFromB07Library(removed);
  saveCatalogState(catalog);
  renderTree();renderItems();refreshLibrary();
  window.GeoWorkspace?.toast?.("已删除符号："+removed.name);
 };
 $("gw-sym-btn-fav").onclick=()=>{
  const it=catalog.items.find(x=>x.id===selectedItemId);
  if(!it)return;
  it.favorite=!it.favorite;
  saveCatalogState(catalog);
  renderTree();renderItems();
 };
 $("gw-sym-icon-slider").oninput=e=>{
  iconScale=Math.max(0,Math.min(10,Number(e.target.value)||2));
  renderItems();
 };
 $("gw-sym-view-icon").onclick=()=>{
  viewMode="icon";
  $("gw-sym-view-icon").classList.add("is-active");
  $("gw-sym-view-list").classList.remove("is-active");
  renderItems();
 };
 $("gw-sym-view-list").onclick=()=>{
  viewMode="list";
  $("gw-sym-view-list").classList.add("is-active");
  $("gw-sym-view-icon").classList.remove("is-active");
  renderItems();
 };
 $("gw-sym-search").oninput=e=>{
  searchText=e.target.value||"";
  renderItems();
 };

 function downloadBlob(content,filename,mime){
  const blob=new Blob([content],{type:mime});
  void window.GWDownloader?.download?.({name:filename,blob,title:"保存样式文件"});
 }
 function exportSelectedFromLibrary(fmt){
  const it=catalog.items.find(x=>x.id===selectedItemId);
  if(!it){window.GeoWorkspace?.toast?.("请先选择一个符号",true);return;}
  if(!it.preset){
   downloadBlob(JSON.stringify(it,null,2),it.name+".json","application/json");
   window.GeoWorkspace?.toast?.("已导出样式项 JSON："+it.name);
   return;
  }
  const kind=it.category==="marker"?"point":it.category==="line"?"line":"polygon";
  if(fmt==="json"){
   downloadBlob(JSON.stringify(it.preset,null,2),it.name+".json","application/json");
   window.GeoWorkspace?.toast?.("已导出符号 JSON："+it.name);
  }else if(fmt==="qml"){
   const xml=window.GWB07XML.qmlExport(it.preset,kind);
   downloadBlob(xml,it.name+".qml","application/xml;charset=utf-8");
   window.GeoWorkspace?.toast?.("已导出 QGIS QML："+it.name);
  }else if(fmt==="sld"){
   const xml=window.GWB07XML.sldExport(it.preset,kind);
   downloadBlob(xml,it.name+".sld","application/xml;charset=utf-8");
   window.GeoWorkspace?.toast?.("已导出 OGC SLD："+it.name);
  }
 }

 /* === Apply Selected Catalog Item to Target Map Layer === */
 $("gw-sym-apply-to-layer").onclick=async()=>{
  const targetId=$("gw-sym-target-layer")?.value;
  const targetLayer=layers.find(l=>l.id===targetId);
  if(!targetLayer){window.GeoWorkspace?.toast?.("请先选择有效的目标矢量图层",true);return;}
  const it=catalog.items.find(x=>x.id===selectedItemId);
  if(!it){window.GeoWorkspace?.toast?.("请先在右侧选择一个符号、色带或标注样式",true);return;}
  const geo=state?.geo?.get(targetLayer.id);
  try{
   if(it.category==="marker"||it.category==="line"||it.category==="fill"){
    const expectedKind=it.category==="marker"?"point":it.category==="line"?"line":"polygon";
    if(targetLayer.kind!==expectedKind){
     throw Error("所选符号类型（"+({point:"点",line:"线",polygon:"面"}[expectedKind])+"）与目标图层几何类型（"+({point:"点",line:"线",polygon:"面"}[targetLayer.kind])+"）不匹配");
    }
    const preset=importPreset(it.preset,targetLayer.kind);
    if(targetLayer.nativeMvt&&(preset.advanced||preset.categorized||targetLayer.nativeRegistration?.styleField)){
     await enableNative(targetLayer,geo,preset.advanced,preset.categorized,targetLayer.labeling);
    }
    window.GWSymbology.setSingle(targetLayer,preset);
    targetLayer.advanced=preset.advanced||null;
    targetLayer.categorized=preset.categorized||null;
    if(preset.decoration)targetLayer.decoration=preset.decoration;
    if(!apply(targetLayer,geo))window.GWSymbology.apply(targetLayer,geo);
    if(targetLayer.decoration)window.GWDecor07?.apply?.(targetLayer,geo);
   }else if(it.category==="ramp"){
    const stops=it.ramp?.stops||["#217fe8","#002c8c"];
    if(targetLayer.advanced&&(targetLayer.advanced.mode==="graduatedColor")){
     const need=targetLayer.advanced.cuts.length+1;
     targetLayer.advanced.colors=Array.from({length:need},(_,i)=>stops[i%stops.length]);
     apply(targetLayer,geo);
    }else if(targetLayer.categorized?.items?.length){
     targetLayer.categorized.items.forEach((row,i)=>{row.color=stops[i%stops.length];});
     window.GWSymbology.apply(targetLayer,geo);
    }else{
     window.GWSymbology.setSingle(targetLayer,{color:stops[Math.floor(stops.length/2)]||stops[0]});
     window.GWSymbology.apply(targetLayer,geo);
    }
   }else if(it.category==="text_format"||it.category==="label_settings"){
    const src=it.labelSettings||it.textFormat||{};
    const fallbackField=targetLayer.labeling?.field||window.GWSymbology?.fields?.(targetLayer)?.[0]||targetLayer.nativeStyleFields?.[0]||"名称";
    targetLayer.labeling=window.GWLabels07.normalize({
     ...(targetLayer.labeling||{}),
     enabled:true,
     field:fallbackField,
     font:src.font||"sans",
     size:src.size||13,
     color:src.color||"#1e293b",
     halo:src.halo||"#ffffff",
     haloWidth:src.haloWidth??1.5,
     placement:src.placement||"auto",
     prefix:src.prefix??"",
     suffix:src.suffix??""
    });
    if(targetLayer.nativeMvt)await enableNative(targetLayer,geo,targetLayer.advanced,targetLayer.categorized,targetLayer.labeling);
    window.GWLabels07?.schedule?.();
   }else if(it.category==="legend_patch"){
    window.GWSymbology.setSingle(targetLayer,{color:it.patch?.color||"#4f9ed9",weight:it.patch?.strokeWidth||1.8});
    window.GWSymbology.apply(targetLayer,geo);
   }
   window.GWProject?.noteEdit?.();
   window.GeoWorkspace?.refresh?.();
   if(picker&&layers.some(l=>l.id===targetLayer.id)){picker.value=targetLayer.id;showLayer();}
   window.GeoWorkspace?.toast?.("已将「"+it.name+"」应用到图层："+targetLayer.name);
  }catch(err){window.GeoWorkspace?.toast?.("应用失败："+err.message,true);}
 };

 $("gw-sym-extract-from-layer").onclick=()=>{
  const targetId=$("gw-sym-target-layer")?.value;
  const targetLayer=layers.find(l=>l.id===targetId);
  if(!targetLayer){window.GeoWorkspace?.toast?.("请先选择图层",true);return;}
  const snap=snapshot(targetLayer);
  const preset=exportPreset({...snap,kind:targetLayer.kind});
  const cat=targetLayer.kind==="point"?"marker":targetLayer.kind==="line"?"line":"fill";
  const name=targetLayer.name+" 样式";
  const record={id:"sym-"+cat+"-"+Date.now(),name,category:cat,db:"project",favorite:true,tags:["权籍地籍"],preset};
  catalog.items.unshift(record);
  selectedItemId=record.id;
  syncItemToB07Library(record);
  saveCatalogState(catalog);
  renderTree();renderItems();refreshLibrary();
  window.GeoWorkspace?.toast?.("已从图层提取样式入库："+name);
 };

 /* === Original B07 Layer Renderer & Labeling Logic (100% Preserved) === */
 const picker=$("b07x-layer"),mode=$("b07x-mode"),field=$("b07x-field"),labelField=$("b07x-label-field");
 const rows=$("b07x-rows");
 for(const layer of layers){const el=document.createElement("option");el.value=layer.id;el.textContent=layer.name;picker.append(el);}
 if(layers.length){
  const reqLayer=initialOptions?.layerId&&layers.find(l=>l.id===initialOptions.layerId);
  picker.value=(reqLayer||(layers.includes(state.layer)?state.layer:layers[0])).id;
 }
 let epoch=0,dirtyProfile=false,profile=null;
 const current=()=>state?.layers?.find(l=>l.id===picker.value)||null;
 const alive=(i,l)=>div.isConnected&&epoch===i&&l===current()&&
  (!documentId||documentId===window.GWDocuments?.activeId);
 function addRow(data,numeric=false,size=false){
  const divRow=document.createElement("div");
  divRow.className="gw-grid2 b07x-entry";
  const input=document.createElement("input");
  input.className="b07x-value";input.type="text";input.value=String(data.value??"");
  input.setAttribute("aria-label",numeric?"分级断点":"分类值");
  const label=document.createElement("label");label.className="gw-field";
  label.textContent=numeric?"分级起点 / 规则值":"字段值";
  label.append(input);
  const col=document.createElement("label");col.className="gw-field";
  col.textContent="对应颜色";
  const c=document.createElement("input");
  c.type=size?"number":"color";
  c.className=size?"b07x-size":"b07x-color";
  if(size){c.min=".25";c.max="30";c.step=".25";c.value=data.size??5;col.textContent="点半径 / 线宽 (px)";}
  else{c.value=data.color||C().COLORS[0];}
  col.append(c);divRow.append(label,col);
  rows.append(divRow);
 }
 function drawEntries(config){
  rows.replaceChildren();
  if(config?.mode==="graduatedColor"||config?.mode==="graduatedSymbol"){
   const list=config.colors||config.sizes.map((_,i)=>C().COLORS[i%C().COLORS.length]);
   const sized=config.mode==="graduatedSymbol";
   config.cuts.forEach((v,i)=>addRow({value:v,color:list[i],size:config.sizes?.[i]},true,sized));
   addRow({value:"+∞",color:list.at(-1),size:config.sizes?.at(-1)},true,sized);
  }else if(config?.mode==="rules"){
   for(const r of config.rules)addRow({value:r.op+" "+r.value,color:r.color},config.numeric);
  }else if(config?.items){
   for(const item of config.items)addRow(item);
  }
 }
 function entryValues(){return [...rows.querySelectorAll(".b07x-entry")].map(div=>({
  value:div.querySelector(".b07x-value").value,
  color:div.querySelector(".b07x-color")?.value||C().COLORS[0],
  size:div.querySelector(".b07x-size")?Number(div.querySelector(".b07x-size").value):null
 }));}
 async function fetchFields(){
  const ticket=++epoch,l=current();
  if(!l)return;
  field.replaceChildren();labelField.replaceChildren();
  const extra1=$("b07x-label-extra1"),extra2=$("b07x-label-extra2");
  extra1.replaceChildren();extra2.replaceChildren();
  for(const selector of [extra1,extra2]){
   const o=document.createElement("option");o.value="";o.textContent="不使用";selector.append(o);
  }
  let list=[];
  $("b07x-apply").disabled=true;
  try{
   if(l.nativeMvt){
    const metadata=await window.GWSystem.api("/api/gis-v2/style-fields",{
     method:"POST",data:{token:l.nativeRegistration?.id}});
    list=Array.isArray(metadata?.fields)?metadata.fields.slice(0,128):[];
   }else{
    const values=new Map();
    for(const ft of (l.features||[]).slice(0,2000))
     for(const [key,v] of Object.entries(ft?.properties||{})){
      if(key.length>128)continue;
      if(!values.has(key)||values.get(key).type!=="number"&&typeof v==="number")
       values.set(key,{name:key,type:typeof v==="number"?"number":"string"});
     }
    list=[...values.values()].slice(0,128);
   }
   if(!alive(ticket,l))return;
   for(const f of list){
    const a=document.createElement("option");a.value=f.name;a.textContent=f.name;field.append(a);
    const b=document.createElement("option");b.value=f.name;b.textContent=f.name;labelField.append(b);
    for(const selector of [extra1,extra2]){
     const x=document.createElement("option");x.value=f.name;x.textContent=f.name;selector.append(x);
    }
   }
   const configured=l.labeling?.fields||[];
   extra1.value=configured[1]||"";extra2.value=configured[2]||"";
   const pre=l.advanced?.field||l.categorized?.field;
   if(pre&&list.some(f=>f.name===pre))field.value=pre;
   const la=l.labeling?.field;
   if(la&&list.some(f=>f.name===la))labelField.value=la;
   field.dataset.types=JSON.stringify(list);
  }catch(e){if(alive(ticket,l))$("b07x-status").textContent=e.message;}
  finally{if(alive(ticket,l))$("b07x-apply").disabled=false;}
 }
 function syncB07xVisuals(){
  const l=current();
  const kind=l?.kind||"polygon";
  const color=$("b07x-color")?.value||"#4f9ed9";
  const strokeColor=$("b07x-stroke-color")?.value||"#ffffff";
  const opNum=Math.max(0,Math.min(100,Number($("b07x-opacity")?.value??75)||0));
  const rangeEl=$("b07x-opacity-range");
  if(rangeEl&&String(rangeEl.value)!==String(Math.round(opNum)))rangeEl.value=String(Math.round(opNum));
  div.querySelectorAll("[data-hex-for]").forEach(span=>{
   const inp=$(span.dataset.hexFor);
   if(inp?.value)span.textContent=String(inp.value).toUpperCase();
  });
  const lblBody=$("b07x-label-body");
  if(lblBody)lblBody.classList.toggle("is-disabled",!$("b07x-label-enabled")?.checked);
  const stage=$("b07x-live-preview");
  if(stage){
   const cat=kind==="point"?"marker":kind==="line"?"line":"fill";
   const draftItem={
    category:cat,
    preset:{
     color,
     opacity:opNum/100,
     radius:Number($("b07x-radius")?.value)||6,
     weight:Number($("b07x-weight")?.value)||2,
     decoration:{
      marker:$("b07x-marker")?.value||"circle",
      dash:$("b07x-dash")?.value||"solid",
      pattern:$("b07x-pattern")?.value||"solid",
      strokeColor,
      strokeWidth:Number($("b07x-stroke-width")?.value)??1
     }
    }
   };
   stage.innerHTML=renderItemSvg(draftItem,66,40);
  }
  const kindEl=$("b07x-preview-kind");
  const descEl=$("b07x-preview-desc");
  if(kindEl)kindEl.textContent={point:"点要素符号",line:"线要素符号",polygon:"面要素符号"}[kind]||"矢量符号";
  if(descEl){
   const patMap={solid:"纯色",diagonal:"斜线",crosshatch:"交叉线",dots:"点状"};
   const dashMap={solid:"实线",dash:"虚线",dot:"点线",dashdot:"点划线"};
   const detail=kind==="polygon"?(patMap[$("b07x-pattern")?.value]||"纯色"):kind==="line"?(dashMap[$("b07x-dash")?.value]||"实线"):("半径 "+(Number($("b07x-radius")?.value)||6)+"px");
   descEl.textContent=detail+" · "+Math.round(opNum)+"%";
  }
 }
 function updateMode(){
  const c=mode.value;
  $("b07x-advanced").hidden=c==="single";
  const fbWrap=$("b07x-fallback-wrap");
  if(fbWrap)fbWrap.hidden=c==="single";
  $("b07x-manual-wrap").hidden=c!=="graduatedColor"&&c!=="graduatedSymbol"||
   $("b07x-method").value!=="manual";
  $("b07x-proportional-wrap").hidden=c!=="proportionalSymbol";
  $("b07x-numeric-rules-wrap").hidden=c!=="rules";
  $("b07x-method").disabled=!["graduatedColor","graduatedSymbol"].includes(c);
  $("b07x-classes").disabled=!["graduatedColor","graduatedSymbol"].includes(c);
  $("b07x-generate").disabled=c==="single";
  rows.replaceChildren();dirtyProfile=false;profile=null;
  syncB07xVisuals();
 }
 function addLabelClass(value="",color="#548fc2"){
  const wrapper=$("b07x-label-classes");
  if(wrapper.children.length>=8)return false;
  const row=document.createElement("div");
  row.className="gw-grid2 b07x-label-class";
  const name=document.createElement("input");name.type="text";name.maxLength=128;
  name.placeholder="分类值（与标注字段一致）";name.value=value;name.className="b07x-label-class-value";
  const pick=document.createElement("input");pick.type="color";pick.className="b07x-label-class-color";
  pick.value=color;
  const remove=document.createElement("button");remove.type="button";remove.className="gw-btn";
  remove.textContent="移除类别";remove.onclick=()=>row.remove();
  const head=document.createElement("div");head.append(name);
  const trail=document.createElement("div");trail.append(pick,remove);
  row.append(head,trail);wrapper.append(row);return true;
 }
 function renderLabelClasses(classes){
  $("b07x-label-classes").replaceChildren();
  for(const item of classes||[])addLabelClass(item.value,item.color);
 }
 function fillLabels(l){
  const z=l.labeling?window.GWLabels07.normalize(l.labeling):window.GWLabels07.normalize({enabled:false});
  $("b07x-label-enabled").checked=z.enabled;
  $("b07x-label-font").value=z.font;$("b07x-label-size").value=z.size;
  $("b07x-label-color").value=z.color;$("b07x-label-halo").value=z.halo;
  $("b07x-label-halo-width").value=z.haloWidth;
  $("b07x-label-minzoom").value=z.minZoom;$("b07x-label-maxzoom").value=z.maxZoom;
  $("b07x-label-priority").value=z.priority;$("b07x-label-placement").value=z.placement;
  $("b07x-label-prefix").value=z.prefix;$("b07x-label-suffix").value=z.suffix;
  $("b07x-label-rotation").value=z.rotation;
  $("b07x-label-offset-x").value=z.offsetX;$("b07x-label-offset-y").value=z.offsetY;
  $("b07x-label-expression").value=z.expression;
  $("b07x-label-extra1").value=z.fields?.[1]||"";
  $("b07x-label-extra2").value=z.fields?.[2]||"";
  renderLabelClasses(z.classes);
 }
 function refreshLibrary(){
  const select=$("b07x-lib-select");if(!select)return;
  const old=select.value;
  select.replaceChildren();
  try{
   const l=current();if(!l||!window.GWB07Library?.list)return;
   for(const row of window.GWB07Library.list(l.kind)){
    const option=document.createElement("option");option.value=row.name;option.textContent=row.name;
    select.append(option);
   }
   if([...select.options].some(o=>o.value===old))select.value=old;
  }catch(e){$("b07x-status").textContent="样式库："+e.message;}
 }
 function fillPreset(preset){
  $("b07x-color").value=preset.color;
  $("b07x-fallback").value=preset.categorized?.fallback||preset.advanced?.fallback||preset.color;
  $("b07x-opacity").value=Math.round(preset.opacity*100);
  $("b07x-weight").value=preset.weight;$("b07x-radius").value=preset.radius;
  {
   const d=preset.decoration||window.GWDecor07.normalize({strokeColor:preset.color,strokeWidth:current()?.kind==="point"?0:preset.weight},current()?.kind||"polygon");
   $("b07x-marker").value=d.marker;$("b07x-dash").value=d.dash;
   $("b07x-pattern").value=d.pattern;
   $("b07x-stroke-color").value=d.strokeColor;
   $("b07x-stroke-width").value=d.strokeWidth;
  }
  mode.value=preset.advanced?.mode||(preset.categorized?"categorized":"single");
  updateMode();
  if(preset.advanced){
   field.value=preset.advanced.field;drawEntries(preset.advanced);
   if(preset.advanced.mode==="proportionalSymbol")
    profile={low:preset.advanced.min,high:preset.advanced.max};
  }else if(preset.categorized){field.value=preset.categorized.field;drawEntries(preset.categorized);}
  dirtyProfile=true;
  if(preset.labeling){
   const z=preset.labeling;
   $("b07x-label-enabled").checked=z.enabled;labelField.value=z.field;
   $("b07x-label-font").value=z.font;$("b07x-label-size").value=z.size;
   $("b07x-label-color").value=z.color;$("b07x-label-halo").value=z.halo;
   $("b07x-label-halo-width").value=z.haloWidth;
   $("b07x-label-minzoom").value=z.minZoom;$("b07x-label-maxzoom").value=z.maxZoom;
   $("b07x-label-priority").value=z.priority;$("b07x-label-placement").value=z.placement;
   $("b07x-label-prefix").value=z.prefix;$("b07x-label-suffix").value=z.suffix;
   $("b07x-label-rotation").value=z.rotation;
   $("b07x-label-offset-x").value=z.offsetX;$("b07x-label-offset-y").value=z.offsetY;
   $("b07x-label-expression").value=z.expression;
   $("b07x-label-extra1").value=z.fields?.[1]||"";
   $("b07x-label-extra2").value=z.fields?.[2]||"";
   renderLabelClasses(z.classes);
  }
 }
 function showLayer(){
  ++epoch;const l=current();if(!l)return;
  const decor=window.GWDecor07.normalize(l.decoration||{
   strokeColor:l.color||"#4f9ed9",strokeWidth:l.kind==="point"?0:Number(l.weight??1.4)},l.kind);
  $("b07x-marker").value=decor.marker;
  $("b07x-dash").value=decor.dash;$("b07x-pattern").value=decor.pattern;
  $("b07x-stroke-color").value=decor.strokeColor;
  $("b07x-stroke-width").value=decor.strokeWidth;
  $("b07x-marker-wrap").hidden=l.kind!=="point";
  const radWrap=$("b07x-radius-wrap");
  if(radWrap)radWrap.hidden=l.kind!=="point";
  $("b07x-dash-wrap").hidden=l.kind==="point";
  $("b07x-pattern-wrap").hidden=l.kind!=="polygon";
  $("b07x-color").value=l.color||"#4f9ed9";
  $("b07x-fallback").value=l.categorized?.fallback||l.advanced?.fallback||l.color||"#4f9ed9";
  $("b07x-opacity").value=Math.round((l.opacity??(l.kind==="raster"||l.kind==="table"?1:.2))*100);
  $("b07x-weight").value=l.weight??2;
  $("b07x-radius").value=l.radius??5.5;
  mode.value=l.advanced?.mode||(l.categorized?"categorized":"single");
  [...mode.options].find(x=>x.value==="graduatedSymbol").disabled=l.kind==="polygon";
  [...mode.options].find(x=>x.value==="proportionalSymbol").disabled=l.kind!=="point";
  fillLabels(l);updateMode();
  const old=l.advanced||l.categorized;
  if(old){
   if(old.method)$("b07x-method").value=old.method;
   if(old.cuts)$("b07x-classes").value=old.cuts.length+1;
   if(old.minSize)$("b07x-minsize").value=old.minSize;
   if(old.maxSize)$("b07x-maxsize").value=old.maxSize;
   if(old.mode==="proportionalSymbol")profile={low:old.min,high:old.max};
   if(old.numeric)$("b07x-numeric-rules").checked=true;
   drawEntries(old);
   dirtyProfile=true;
  }
  refreshLibrary();
  void fetchFields();
 }
 async function generate(){
  const ticket=++epoch,l=current();
  if(!l||mode.value==="single"||!field.value)return;
  $("b07x-generate").disabled=true;
  try{
   const m=mode.value,fieldName=field.value;
   let sample;
   if(m==="categorized"||m==="rules"&&!$("b07x-numeric-rules").checked){
    sample=l.nativeMvt?await window.GWSymbology.nativeValues(l,fieldName):window.GWSymbology.values(l,fieldName);
    if(!alive(ticket,l))return;
    drawEntries({items:sample.items});
   }else{
    sample=await C().numericProfile(l,fieldName);
    if(!alive(ticket,l))return;
    if(!sample.values.length)throw Error("数值字段无有效样本");
    if(m==="proportionalSymbol"){
     const sorted=[...sample.values].sort((a,b)=>a-b);
     profile={low:sorted[0],high:sorted.at(-1)};
     rows.replaceChildren();
    }else if(m==="rules"){
     drawEntries({mode:"rules",numeric:true,rules:sample.values.slice(0,5).map((x,i)=>({
      op:i?"<=":">=",value:x,color:C().COLORS[i%C().COLORS.length]}))});
    }else{
     const groups=Number($("b07x-classes").value),method=$("b07x-method").value;
     const manual=$("b07x-manual").value.split(",").map(x=>Number(x.trim()));
     const r=C().makeBreaks(sample.values,method,groups,method==="manual"?manual:null);
     profile=r;
     drawEntries({mode:m,method,cuts:r.cuts,colors:Array.from({length:groups},(_,i)=>C().COLORS[i%C().COLORS.length]),
      sizes:Array.from({length:groups},(_,i)=>4+i*2)});
    }
   }
   if(alive(ticket,l)){
    dirtyProfile=true;
    $("b07x-coverage").textContent="只读/已载入样本 "+sample.examined+" 条；"+
     (sample.partial?"后续记录未统计。":"样本范围内已读取。")+
     " 分类与断点均可手工修改，颜色仅代表当前配置。";
   }
  }catch(e){if(alive(ticket,l))window.GeoWorkspace?.toast?.("生成样式失败："+e.message,true);}
  finally{if(alive(ticket,l))$("b07x-generate").disabled=false;}
 }
 function proposed(){
  const l=current(),m=mode.value;
  if(!l)throw Error("无当前图层");
  const base={
   color:C().safeColor($("b07x-color").value),opacity:Number($("b07x-opacity").value)/100,
   weight:Number($("b07x-weight").value),radius:Number($("b07x-radius").value)
  };
  if(!Number.isFinite(base.opacity)||base.opacity<0||base.opacity>1||
     !Number.isFinite(base.weight)||base.weight<.25||base.weight>16||
     !Number.isFinite(base.radius)||base.radius<1||base.radius>30)throw Error("基础符号数值越界");
  let advanced=null,category=null;
  const name=field.value,entries=entryValues(),fallback=C().safeColor($("b07x-fallback").value);
  if(m!=="single"&&!dirtyProfile)throw Error("请先生成或加载分类／分级项");
  if(m==="categorized"){
   category=window.GWSymbology.normalizeCategorized({field:name,
    items:entries.map(v=>({value:v.value,color:v.color})),fallback});
  }else if(m==="graduatedColor"||m==="graduatedSymbol"){
   if(entries.length<2||entries.length>7)throw Error("分级数目需要2～7级");
   const cuts=entries.slice(0,-1).map(v=>Number(v.value));
   if(cuts.some(v=>!Number.isFinite(v)))throw Error("断点必须为有限数值");
   const colors=entries.map(v=>v.color);
   const sizes=entries.map((v,i)=>v.size??Math.min(24,Math.max(2,2+i*3)));
   advanced=C().normalizeAdvanced({mode:m,field:name,method:$("b07x-method").value,cuts,
     colors,sizes,fallback},l.kind);
  }else if(m==="proportionalSymbol"){
   if(!profile)throw Error("需要先读取数值样本");
   advanced=C().normalizeAdvanced({mode:m,field:name,
    min:profile.low,max:profile.high,minSize:Number($("b07x-minsize").value),
    maxSize:Number($("b07x-maxsize").value),fallback},l.kind);
  }else if(m==="rules"){
   const numeric=$("b07x-numeric-rules").checked;
   const rules=entries.map(v=>{
    const match=v.value.match(/^\s*(==|!=|>=|<=|>|<)\s*(.*)$/);
    const op=match?.[1]||"==",val=(match?.[2]??v.value);
    return {op,value:numeric?Number(val):val,color:v.color};
   });
   advanced=C().normalizeAdvanced({mode:m,field:name,numeric,rules,fallback},l.kind);
  }
  const labels=window.GWLabels07.normalize({
   enabled:$("b07x-label-enabled").checked,field:labelField.value,
   font:$("b07x-label-font").value,size:Number($("b07x-label-size").value),
   color:$("b07x-label-color").value,halo:$("b07x-label-halo").value,
   haloWidth:Number($("b07x-label-halo-width").value),
   minZoom:Number($("b07x-label-minzoom").value),maxZoom:Number($("b07x-label-maxzoom").value),
   priority:Number($("b07x-label-priority").value),
   placement:$("b07x-label-placement").value,
   prefix:$("b07x-label-prefix").value,suffix:$("b07x-label-suffix").value,
   rotation:Number($("b07x-label-rotation").value),
   offsetX:Number($("b07x-label-offset-x").value),offsetY:Number($("b07x-label-offset-y").value),
   expression:$("b07x-label-expression").value,
   ...($("b07x-label-extra1").value||$("b07x-label-extra2").value?
    {fields:[labelField.value,$("b07x-label-extra1").value,$("b07x-label-extra2").value].filter(Boolean)}:{}),
   classes:[...$("b07x-label-classes").querySelectorAll(".b07x-label-class")].map(row=>({
    value:row.querySelector(".b07x-label-class-value").value,
    color:row.querySelector(".b07x-label-class-color").value
   }))
  });
  const available=JSON.parse(field.dataset.types||"[]");
  if(labels.enabled&&!available.some(f=>f.name===labels.field))throw Error("标注字段不在源图层中");
  if(labels.enabled&&labels.fields?.some(x=>!available.some(f=>f.name===x)))
   throw Error("多字段标注引用的字段不属于已确认源数据");
  if(category&&available.find(f=>f.name===category.field)?.type==="number")
   throw Error("浮点数字段请使用数值分级，不可使用文本分类");
  if(advanced){
   const definition=available.find(f=>f.name===advanced.field);
   if(!definition)throw Error("渲染字段不存在");
   if((advanced.mode==="rules"&&advanced.numeric||
      advanced.mode!=="rules")&&definition.type==="string"&&advanced.mode!=="categorized")throw Error("数值分级需要数值字段");
   if(advanced.mode==="rules"&&!advanced.numeric&&definition.type==="number")throw Error("文本规则请选非浮点字段");
  }
  const decoration=window.GWDecor07.normalize({
   marker:$("b07x-marker").value,dash:$("b07x-dash").value,
   pattern:$("b07x-pattern").value,
   strokeColor:$("b07x-stroke-color").value,strokeWidth:Number($("b07x-stroke-width").value)
  },l.kind);
  window.GWDecor07.assertCompatible(decoration,{...l,advanced,categorized:category});
  return {base,advanced,category,labeling:labels,decoration};
 }
 const onKeyDown=e=>{
  if(e.key!=="Escape")return;
  if(document.querySelector(".gw-sym-child-backdrop:not([hidden]), .gw-prompt-backdrop:not([hidden])"))return;
  e.preventDefault();
  if(activePopMenu){closePopMenu();return;}
  close();
 };
 document.addEventListener("keydown",onKeyDown);
 function close(){document.removeEventListener("keydown",onKeyDown);closePopMenu();++epoch;div.remove();window.GWInteraction?.dialogClosed?.();}
 picker.onchange=showLayer;
 $("b07x-add-label-class").onclick=()=>{if(!addLabelClass())window.GeoWorkspace?.toast?.("标注分类最多8项",true);};
 if($("b07x-lib-save"))$("b07x-lib-save").onclick=()=>{
  try{
   const l=current(),v=proposed();
   const preset=exportPreset({...v.base,...v,categorized:v.category,kind:l.kind});
   const name=$("b07x-lib-name").value.trim();
   window.GWB07Library.save(name,l.kind,preset);
   const cat=l.kind==="point"?"marker":l.kind==="line"?"line":"fill";
   const existing=catalog.items.find(x=>x.category===cat&&x.name.toLowerCase()===name.toLowerCase());
   if(existing)existing.preset=preset;
   else catalog.items.unshift({id:"b07-"+cat+"-"+Date.now(),name,category:cat,db:"project",favorite:true,tags:["权籍地籍"],preset});
   saveCatalogState(catalog);
   renderTree();renderItems();refreshLibrary();$("b07x-lib-select").value=name;
   window.GeoWorkspace?.toast?.("当前符号已收藏："+name);
  }catch(e){window.GeoWorkspace?.toast?.("保存符号失败："+e.message,true);}
 };
 if($("b07x-lib-load"))$("b07x-lib-load").onclick=()=>{
  try{
   const l=current(),name=$("b07x-lib-select").value;
   const raw=window.GWB07Library.get(name,l.kind);
   if(!raw)throw Error("当前图层类型无可用的收藏符号");
   fillPreset(importPreset(raw,l.kind));
   window.GeoWorkspace?.toast?.("已套用本地符号，请点击“应用”确认");
  }catch(e){window.GeoWorkspace?.toast?.("套用符号失败："+e.message,true);}
 };
 if($("b07x-lib-delete"))$("b07x-lib-delete").onclick=()=>{
  try{
   const l=current(),name=$("b07x-lib-select").value;
   if(!window.GWB07Library.remove(name,l.kind))throw Error("符号不存在");
   const cat=l.kind==="point"?"marker":l.kind==="line"?"line":"fill";
   catalog.items=catalog.items.filter(x=>!(x.category===cat&&x.name.toLowerCase()===name.toLowerCase()));
   saveCatalogState(catalog);
   renderTree();renderItems();refreshLibrary();
   window.GeoWorkspace?.toast?.("已删除本机收藏");
  }catch(e){window.GeoWorkspace?.toast?.("删除收藏失败："+e.message,true);}
 };
 field.onchange=()=>{rows.replaceChildren();dirtyProfile=false;profile=null;};
 mode.onchange=updateMode;
 $("b07x-method").onchange=updateMode;
 $("b07x-generate").onclick=()=>void generate();
 $("b07x-apply").onclick=async()=>{
  const l=current(),geo=l&&state.geo.get(l.id),button=$("b07x-apply");
  if(!l)return;
  button.disabled=true;
  try{
   const v=proposed();
   if(documentId!==window.GWDocuments?.activeId||!state.layers.includes(l))throw Error("地图已经切换");
   if(l.nativeMvt)await enableNative(l,geo,v.advanced,v.category,v.labeling);
   if(documentId!==window.GWDocuments?.activeId||!state.layers.includes(l))throw Error("过期地图样式请求");
   delete l.symbolIR;delete l.symbolId;delete l.symbolName;delete l.symbolFillOpacity;delete l.symbolStrokeOpacity;
   window.GWSymbology.setSingle(l,v.base);
   l.advanced=v.advanced||null;
   l.categorized=v.category||null;
   l.labeling=v.labeling;l.decoration=v.decoration;
   if(!apply(l,geo))window.GWSymbology.apply(l,geo);
   window.GWDecor07.apply(l,geo);
   window.GWProject?.noteEdit?.();
   window.GeoWorkspace?.refresh?.();
   window.GWLabels07?.schedule?.();
   window.GeoWorkspace?.toast?.("符号和标注配置已应用");
   close();
  }catch(e){window.GeoWorkspace?.toast?.(e.message,true);}
  finally{if(div.isConnected)button.disabled=false;}
 };
 $("b07x-export").onclick=()=>{
  try{
   const l=current(),draft=proposed();
   const preset=exportPreset({...draft.base,...draft,kind:l.kind,categorized:draft.category});
   downloadBlob(JSON.stringify(preset,null,2),"zerogis-symbol-preset.json","application/json");
  }catch(e){window.GeoWorkspace?.toast?.(e.message,true);}
 };
 function exportXML(type){
  try{
   const l=current(),draft=proposed();
   const preset=exportPreset({...draft.base,...draft,kind:l.kind,categorized:draft.category});
   const xml=type==="qml"?window.GWB07XML.qmlExport(preset,l.kind):window.GWB07XML.sldExport(preset,l.kind);
   downloadBlob(xml,"zerogis-simple-style."+type,"application/xml;charset=utf-8");
   window.GeoWorkspace?.toast?.("已导出简单 "+type.toUpperCase()+" 符号；复杂分类/多层样式请使用 JSON");
  }catch(e){window.GeoWorkspace?.toast?.("XML 样式导出失败："+e.message,true);}
 }
 $("b07x-export-qml").onclick=()=>exportXML("qml");
 $("b07x-export-sld").onclick=()=>exportXML("sld");
 async function importStylePresetFile(presetPath){
  try{
   const f=await window.GWUI?.pickLocalFile?.({
    title:"导入样式文件 (JSON / QML / SLD / XML)",
    allowedExtensions:[".json",".qml",".sld",".xml"],
    as:"text",
    maxBytes:131072,
    presetPath
   });
   if(!f)return;
   if((f.size||0)>131072)throw Error("配置文件不能超过128KiB");
   const fileName=String(f.name||f.path||"").split(/[\\/]/).pop()||"导入样式";
   const ext=fileName.split(".").at(-1).toLowerCase();
   const baseName=fileName.replace(/\.[^.]+$/,"").slice(0,40)||"导入样式";
   if(!["json","qml","sld","xml"].includes(ext))throw Error("仅允许 JSON、QML、SLD 或 XML 样式文件");
   const value=String(f.text||"");
   if(ext==="json"){
    const parsed=JSON.parse(value);
    if(parsed?.schema==="zerogis.symbol-library"&&window.GWB07Library?.importLibrary){
     window.GWB07Library.importLibrary(parsed,true);
     const nextCat=loadCatalogState();
     catalog.items=nextCat.items;
     saveCatalogState(catalog);
     renderTree();renderItems();refreshLibrary();
     window.GeoWorkspace?.toast?.("已合并导入符号库 JSON（共 "+parsed.entries.length+" 项）");
     return;
    }
   }
   const targetLayer=current()||layers[0];
   const kind=targetLayer?.kind||(activeTypeTab==="marker"?"point":activeTypeTab==="line"?"line":"polygon");
   const raw=ext==="json"?JSON.parse(value):window.GWB07XML.read(value,kind,ext==="xml"?"qml":ext);
   const preset=importPreset(raw,kind);
   const cat=kind==="point"?"marker":kind==="line"?"line":"fill";
   const newRecord={id:"imp-"+cat+"-"+Date.now(),name:baseName,category:cat,db:"project",favorite:true,tags:["彩色"],preset};
   catalog.items.unshift(newRecord);
   selectedItemId=newRecord.id;
   syncItemToB07Library(newRecord);
   saveCatalogState(catalog);
   renderTree();renderItems();refreshLibrary();
   if(targetLayer&&targetLayer.kind===kind)fillPreset(preset);
   window.GeoWorkspace?.toast?.(ext==="json"
    ?"已导入 ZEROGIS 样式至符号库："+baseName
    :"已导入 "+ext.toUpperCase()+" 符号至符号库："+baseName);
  }catch(e){window.GeoWorkspace?.toast?.("导入样式失败："+e.message,true);}
 }
 $("b07x-import").onclick=()=>void importStylePresetFile();

 div.addEventListener("click",()=>closePopMenu());
 div.querySelectorAll("[data-close]").forEach(btn=>btn.onclick=close);

 renderDbSelect();
 renderTargetLayerSelect();
 refreshTagAssignmentControls();
 renderTree();
 renderTypeTabs();
 renderItems();
 switchPane("layer");
 if(layers.length){
  showLayer();
  const modeMap={single:"single",unique:"categorized",categorized:"categorized",graduated:"graduatedColor",graduatedColor:"graduatedColor",graduatedSymbol:"graduatedSymbol",proportionalSymbol:"proportionalSymbol",rules:"rules"};
  if(initialOptions?.mode&&modeMap[initialOptions.mode]){
   mode.value=modeMap[initialOptions.mode];
   updateMode();
  }
  const curL=current();
  const symNote=$("b07x-wb-current-sym");
  if(symNote)symNote.textContent=curL?.symbolName?("当前图层已套用符号库图式：「"+curL.symbolName+"」"):"当前图层尚未套用符号库图式（可点右侧按钮直接从统一符号库选取）";
 }
 const opRange=$("b07x-opacity-range");
 if(opRange)opRange.addEventListener("input",()=>{
  $("b07x-opacity").value=opRange.value;
  syncB07xVisuals();
 });
 ["b07x-color","b07x-stroke-color","b07x-fallback","b07x-opacity","b07x-weight","b07x-radius","b07x-stroke-width","b07x-marker","b07x-dash","b07x-pattern","b07x-label-color","b07x-label-halo","b07x-label-enabled"].forEach(id=>{
  const el=$(id);
  if(!el)return;
  el.addEventListener("input",syncB07xVisuals);
  el.addEventListener("change",syncB07xVisuals);
 });
 syncB07xVisuals();
 window.GWUI?.bind?.(div);
 return true;
}

window.GWStyle07=Object.freeze({
 MODE,TYPE_TABS,NEW_ITEM_COMMANDS,open,styleDescriptor,enableNative,apply,snapshot,exportPreset,importPreset,
 getCatalogState:loadCatalogState,renderItemSvg
});
})();
