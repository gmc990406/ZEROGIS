/* B07 GeoWorkspace professional symbol settings.
 * Pure styling state + a scoped dialog using existing ZEROGIS UI tokens.
 * No python_code runtime and NO original GIS data writes.
 * Native MVT carries original FIDs, not attribute values: categorized mode must never
 * claim to classify a GDB until the worker exposes the chosen field explicitly.
 */
(()=>{
"use strict";
const PALETTE=Object.freeze(["#4f9ed9","#4ccdb9","#d8ac65","#f18882","#75be96","#ae94e7",
 "#6f98e2","#ebae60","#5bb5a4","#db8cac","#94b76a","#a79de0"]);
const colorPattern=/^#[0-9a-fA-F]{6}$/;
const safeColor=(x,fallback="#4f9ed9")=>colorPattern.test(String(x||""))?String(x).toLowerCase():fallback;
const bounded=(x,low,high,fallback)=>Number.isFinite(Number(x))?Math.max(low,Math.min(high,Number(x))):fallback;
function safeField(field){
 if(typeof field!=="string"||field.length<1||field.length>128||field.trim()!==field||/[\u0000-\u001f]/.test(field))
  throw Error("分类字段无效");
 return field;
}
function normalizeCategorized(input){
 if(input==null)return null;
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).sort().join(",")!=="fallback,field,items")
  throw Error("分类符号配置无效");
 const field=safeField(input.field);
 if(!Array.isArray(input.items)||!input.items.length||input.items.length>12)throw Error("分类最多支持12项");
 const seen=new Set(),items=[];
 for(const row of input.items){
  if(!row||typeof row!=="object"||Array.isArray(row)||Object.keys(row).sort().join(",")!=="color,value")
   throw Error("分类项格式无效");
  if(typeof row.value!=="string"||row.value.length>128||/[\u0000-\u001f]/.test(row.value)||seen.has(row.value))
   throw Error("分类值重复或无效");
  if(!colorPattern.test(String(row.color||"")))throw Error("分类颜色无效");
  seen.add(row.value);
  items.push({value:row.value,color:safeColor(row.color)});
 }
 if(!colorPattern.test(String(input.fallback||"")))throw Error("默认分类颜色无效");
 return {field,items,fallback:safeColor(input.fallback)};
}
function categoricalColor(c,native=false){
 const expr=["match",["to-string",["get",native?"__gw_category":c.field]]];
 for(const item of c.items)expr.push(item.value,item.color);
 expr.push(c.fallback);
 return expr;
}
function supported(layer){
 return layer&&!layer.nativeMvt&&["point","line","polygon"].includes(layer.kind)&&Array.isArray(layer.features)&&layer.features.length>0;
}
function fields(layer){
 if(!supported(layer))return [];
 const seen=new Set();
 for(const feature of layer.features.slice(0,2000)){
  for(const k of Object.keys(feature?.properties||{}))
   if(typeof k==="string"&&k.length<=128&&!/[\u0000-\u001f]/.test(k))seen.add(k);
 }
 return [...seen].slice(0,128);
}
function values(layer,field){
 safeField(field);
 if(!supported(layer))return {items:[],partial:false,examined:0};
 const seen=new Set(),items=[];let partial=false;
 const source=layer.features.slice(0,3000);
 for(const row of source){
  const p=row?.properties||{};
  if(!Object.prototype.hasOwnProperty.call(p,field))continue;
  const val=p[field]==null?"":String(p[field]);
  if(val.length>128||seen.has(val))continue;
  seen.add(val);
  if(items.length<12)items.push({value:val,color:PALETTE[items.length%PALETTE.length]});
  else partial=true;
 }
 if(layer.features.length>source.length)partial=true;
 return {items,partial,examined:source.length};
}
function nativeAvailable(layer){
 return !!(layer?.nativeMvt&&layer.nativeRegistration?.id&&typeof window.GWSystem?.api==="function");
}
async function nativeFields(layer){
 if(!nativeAvailable(layer))throw Error("原生图层没有有效的服务令牌");
 const response=await window.GWSystem.api("/api/gis-v2/style-fields",{
  method:"POST",data:{token:layer.nativeRegistration.id}
 });
 if(!Array.isArray(response?.fields))throw Error("原生字段清单无效");
 layer.nativeStyleFields=response.fields.filter(f=>f&&typeof f.name==="string").slice(0,128).map(f=>f.name);
 return layer.nativeStyleFields;
}
async function nativeValues(layer,field){
 safeField(field);
 if(!nativeAvailable(layer))throw Error("原生图层未注册");
 const result=await window.GWSystem.api("/api/gis-v2/style-profile",{
  method:"POST",data:{token:layer.nativeRegistration.id,field}
 });
 if(!Array.isArray(result?.values)||result.sampleOnly!==true)throw Error("分类预览不是源字段抽样");
 const items=result.values.slice(0,12).map((value,i)=>({
  value:String(value),color:PALETTE[i%PALETTE.length]
 }));
 return {items,partial:!!result.partial,examined:Number(result.examined)||0};
}
async function enableNativeStyle(layer,geo,config){
 if(!nativeAvailable(layer)||typeof geo?.updateRegistration!=="function")
  throw Error("原生图层不支持受控样式更新");
 const cat=config?normalizeCategorized(config):null;
 if(cat&&Array.isArray(layer.nativeStyleFields)&&
    layer.nativeStyleFields.length&&!layer.nativeStyleFields.includes(cat.field))
  throw Error("分类字段不属于已确认的原生属性");
 const before=layer.nativeRegistration;
 const documentId=window.GWDocuments?.activeId;
 const state=window.GeoWorkspace?.state;
 const registered=await window.GWSystem.api("/api/gis-v2/style",{
  method:"POST",data:{token:before.id,field:cat?.field||"",
   values:cat?.items?.map(x=>x.value)||[]}
 });
 if((documentId&&window.GWDocuments?.activeId!==documentId)||
    (state?.layers&&!state.layers.includes(layer))||
    layer.nativeRegistration!==before)
  throw Error("地图文档或图层已切换，过期的样式结果被丢弃");
 const next={...before,...registered};
 geo.updateRegistration(next);
 layer.nativeRegistration=next;
 if(cat)layer.categorized=cat;else delete layer.categorized;
 apply(layer,geo);
 return next;
}
function apply(layer,geo){
 if(layer?.advanced&&window.GWStyle07?.apply?.(layer,geo))return true;
 if(!layer||!geo||typeof geo.setStyle!=="function")return false;
 const color=safeColor(layer.color);
 const defaultOp=layer.kind==="raster"||layer.kind==="table"?1:.2;
 const opacity=bounded(layer.opacity,0,1,defaultOp);
 const radius=bounded(layer.radius,1,30,5.5);
 const weight=bounded(layer.weight,.25,16,layer.kind==="line"?2.2:1.4);
 const native=!!layer.nativeMvt;
 const linked=native&&layer.nativeRegistration?.styleField===layer.categorized?.field;
 const c=layer.categorized&&(!native||linked)?normalizeCategorized(layer.categorized):null;
 const paint=c?categoricalColor(c,native):color;
 // MapLibre supports expressions for GeoJSON paint properties; Native MVT
 // receives only plain colors until attribute-bearing tiles are implemented.
 geo.setStyle({color:paint,fillColor:paint,fillOpacity:opacity,opacity:layer.kind==="line"||layer.kind==="raster"?opacity:.95,weight,radius});
 return true;
}
function setSingle(layer,config={}){
 if(!layer)throw Error("未选择图层");
 layer.color=safeColor(config.color??layer.color);
 layer.opacity=bounded(config.opacity??layer.opacity,0,1,layer.kind==="raster"||layer.kind==="table"?1:.2);
 layer.radius=bounded(config.radius??layer.radius,1,30,5.5);
 layer.weight=bounded(config.weight??layer.weight,.25,16,layer.kind==="line"?2.2:1.4);
 delete layer.categorized;
 return layer;
}
function setCategorized(layer,input){
 if(!supported(layer))throw Error(layer?.nativeMvt
   ?"原生 GDB 瓦片目前只有几何和FID，暂不开放按字段分类":"仅支持已加载属性的矢量图层按字段分类");
 const config=normalizeCategorized(input);
 if(!fields(layer).includes(config.field))throw Error("分类字段不在当前已加载的要素属性中");
 layer.categorized=config;
 return config;
}
function serialize(layer){
 if(layer?.advanced)return null;
 if(!layer?.categorized)return null;
 if(layer.nativeMvt&&layer.nativeRegistration?.styleField!==layer.categorized.field)return null;
 return normalizeCategorized(layer.categorized);
}
function escape(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function legendHtml(layer){
 if(layer?.advanced)return window.GWStyle07Core?.legend?.(layer)||"";
 if(!layer?.categorized)return "";
 if(layer.nativeMvt&&layer.nativeRegistration?.styleField!==layer.categorized.field)return "";
 const c=normalizeCategorized(layer.categorized);
 return c.items.map(row=>'<div class="legend-row"><span class="legend-chip" style="--color:'+escape(row.color)+'"></span>'+
  escape(layer.name)+" · "+escape(c.field)+" = "+escape(row.value)+'</div>').join("")+
  '<div class="legend-row"><span class="legend-chip" style="--color:'+escape(c.fallback)+'"></span>'+
  escape(layer.name)+" · 其他/空值</div>";
}
function open(){
 const st=window.GeoWorkspace?.state;
 const layers=(st?.layers||[]).filter(l=>["point","line","polygon"].includes(l.kind));
 if(!layers.length){window.GeoWorkspace?.toast?.("请先加载矢量图层",true);return false;}
 if(document.querySelector("#gw-b07-symbol-dialog"))return false;
 const origin=window.GWDocuments?.activeId;
 const chosen=st.layer&&layers.includes(st.layer)?st.layer:layers[0];
 const shell=document.createElement("div");
 shell.className="gw-backdrop";shell.id="gw-b07-symbol-dialog";
 shell.innerHTML='<section class="gw-dialog" role="dialog" aria-modal="true" aria-label="图层符号系统">'+
  '<header class="gw-dialog-head"><div><span class="gw-mini-label">ZEROGIS / MAP STYLING</span><h3>图层符号系统</h3></div>'+
  '<button class="gw-x" type="button" data-close aria-label="关闭">✕</button></header>'+
  '<div class="gw-dialog-body">'+
   '<label class="gw-field">目标图层<select id="b07-layer"></select></label>'+
   '<label class="gw-field">渲染方式<select id="b07-mode"><option value="single">统一符号</option><option value="categorical">按字段分类（只读属性抽样）</option></select></label>'+
   '<div class="gw-grid2"><label class="gw-field">统一颜色<input id="b07-color" type="color"></label>'+
   '<label class="gw-field">填充不透明度（0～100%）<input id="b07-opacity" type="number" min="0" max="100" step="5"></label>'+
   '<label class="gw-field">线宽（px）<input id="b07-weight" type="number" min=".25" max="16" step=".25"></label>'+
   '<label class="gw-field">点半径（px）<input id="b07-radius" type="number" min="1" max="30" step="1"></label></div>'+
   '<div id="b07-categories" hidden><label class="gw-field">分类字段<select id="b07-field"></select></label>'+
   '<div id="b07-rows"></div><p class="gw-hint" id="b07-coverage"></p></div>'+
   '<p class="gw-hint" id="b07-note">只更改地图呈现和工程配置，不修改原始 GIS 数据。</p>'+
  '</div><footer class="gw-dialog-foot"><button type="button" class="gw-btn" data-close>取消</button>'+
   '<button type="button" class="gw-btn gw-primary" id="b07-apply">应用符号</button></footer></section>';
 document.body.append(shell);
 window.GWInteraction?.dialogOpened?.("symbolLibrary");
 const $=id=>shell.querySelector("#"+id);
 const layerPicker=$("b07-layer"),mode=$("b07-mode"),colors=$("b07-color"),opacity=$("b07-opacity"),
   weight=$("b07-weight"),radius=$("b07-radius"),field=$("b07-field"),rows=$("b07-rows");
 for(const layer of layers){
  const option=document.createElement("option");option.value=layer.id;option.textContent=layer.name;
  layerPicker.append(option);
 }
 layerPicker.value=chosen.id;
 function layer(){return st.layers.find(l=>l.id===layerPicker.value);}
 let displayEpoch=0;
 const available=l=>supported(l)||nativeAvailable(l);
 const current=(epoch,l)=>displayEpoch===epoch&&shell.isConnected&&layer()===l&&
   (!origin||origin===window.GWDocuments?.activeId);
 async function updateCoverage(){
  const seq=++displayEpoch,l=layer(),fieldName=field.value;
  rows.replaceChildren();
  if(!available(l)||!fieldName)return;
  const submit=$("b07-apply");submit.disabled=true;
  try{
   const sample=l.nativeMvt?await nativeValues(l,fieldName):values(l,fieldName);
   if(!current(seq,l))return;
   const previous=l.categorized?.field===fieldName?l.categorized:null;
   const entries=previous?.items||sample.items;
   for(const item of entries){
    const row=document.createElement("label");row.className="gw-field";
    const span=document.createElement("span");span.textContent=item.value||"(空值)";
    const picker=document.createElement("input");picker.type="color";
    picker.value=item.color;picker.dataset.value=item.value;
    row.append(span,picker);rows.append(row);
   }
   $("b07-coverage").textContent="只抽样 "+sample.examined+" 条源记录，生成 "+
    entries.length+" 类"+(sample.partial?"；未读记录或超出12类使用默认颜色":"")+
    "。抽样值不是全库类别统计。";
  }catch(error){
   if(current(seq,l))window.GeoWorkspace?.toast?.("字段分类预览失败："+error.message,true);
  }finally{if(current(seq,l))submit.disabled=false;}
 }
 async function updateMode(){
  const seq=++displayEpoch,l=layer(),enabled=available(l);
  $("b07-categories").hidden=mode.value!=="categorical"||!enabled;
  $("b07-note").textContent=l?.nativeMvt
   ?"原生 GDB 只通过独立只读索引与受控字段令牌返回最多12个分类值；仅抽样预览，不代表全库统计。"
   :"按当前已加载的要素字段分类，保存到工程文件；不写入原始数据。";
  if(mode.value!=="categorical"||!enabled)return;
  const submit=$("b07-apply");submit.disabled=true;
  try{
   const keys=l.nativeMvt?await nativeFields(l):fields(l);
   if(!current(seq,l))return;
   field.replaceChildren();
   for(const k of keys){
    const el=document.createElement("option");el.value=k;el.textContent=k;field.append(el);
   }
   const old=l.categorized?.field;
   if(old&&keys.includes(old))field.value=old;
   if(keys.length)await updateCoverage();
   else window.GeoWorkspace?.toast?.("当前图层没有可安全分类的文本或整数字段",true);
  }catch(error){
   if(current(seq,l))window.GeoWorkspace?.toast?.("读取源字段失败："+error.message,true);
  }finally{if(shell.isConnected)submit.disabled=false;}
 }
 function updateLayer(){
  ++displayEpoch;
  const l=layer();if(!l)return;
  colors.value=safeColor(l.color);opacity.value=Math.round(bounded(l.opacity,0,1,l.kind==="raster"||l.kind==="table"?1:.2)*100);
  weight.value=bounded(l.weight,.25,16,l.kind==="line"?2.2:1.4);
  radius.value=bounded(l.radius,1,30,5.5);
  mode.value=l.categorized?"categorical":"single";
  [...mode.options].find(x=>x.value==="categorical").disabled=!available(l);
  void updateMode();
 }
 layerPicker.onchange=updateLayer;
 mode.onchange=()=>{void updateMode();};
 field.onchange=()=>{void updateCoverage();};
 function close(){shell.remove();window.GWInteraction?.dialogClosed?.();}
 shell.querySelectorAll("[data-close]").forEach(btn=>btn.onclick=close);
 shell.addEventListener("pointerdown",event=>{if(event.target===shell)close();});
 let applying=false;
 $("b07-apply").onclick=async()=>{
  if(applying)return;
  applying=true;
  const submit=$("b07-apply");submit.disabled=true;
  try{
   const l=layer(),g=l&&st.geo.get(l.id);
   if(!l||origin!==window.GWDocuments?.activeId||!st.layers.includes(l))
    throw Error("地图已切换，请重新打开符号系统");
   const config={color:colors.value,opacity:Number(opacity.value)/100,
    weight:Number(weight.value),radius:Number(radius.value)};
   if(!colorPattern.test(config.color)||!Number.isFinite(config.opacity)||
      config.opacity<0||config.opacity>1||!Number.isFinite(config.weight)||
      config.weight<.25||config.weight>16||!Number.isFinite(config.radius)||
      config.radius<1||config.radius>30)throw Error("符号大小或透明度超出允许范围");
   let category=null;
   if(mode.value==="categorical"){
    const list=[...rows.querySelectorAll('input[type="color"]')].map(el=>({
     value:el.dataset.value,color:el.value
    }));
    category=normalizeCategorized({field:field.value,items:list,fallback:config.color});
    if(l.nativeMvt){
     if(!Array.isArray(l.nativeStyleFields)||!l.nativeStyleFields.includes(category.field))
      throw Error("原生样式字段未通过服务端校验");
    }else if(!fields(l).includes(category.field))
     throw Error("分类字段不在当前已加载的源要素中");
   }
   if(l.nativeMvt&&(category||l.nativeRegistration?.styleField))
    await enableNativeStyle(l,g,category);
   if(!shell.isConnected||origin!==window.GWDocuments?.activeId||!st.layers.includes(l))
    throw Error("操作期间地图已切换，放弃过期的符号操作");
   setSingle(l,config);
   if(category){
    if(l.nativeMvt)l.categorized=category;
    else setCategorized(l,category);
   }
   apply(l,g);
   window.GWProject?.noteEdit?.();
   window.GeoWorkspace?.refresh?.();
   window.GeoWorkspace?.toast?.(category?
     "已对 "+l.name+" 按 "+category.field+" 生成 "+category.items.length+" 类":"已应用统一符号");
   close();
  }catch(error){window.GeoWorkspace?.toast?.(error.message,true);}
  finally{applying=false;if(shell.isConnected)submit.disabled=false;}
 };
 updateLayer();
 return true;
}
window.GWSymbology=Object.freeze({PALETTE,safeColor,normalizeCategorized,categoricalColor,fields,values,supported,
 nativeAvailable,nativeFields,nativeValues,enableNativeStyle,
 apply,setSingle,setCategorized,serialize,legendHtml,open});
})();
