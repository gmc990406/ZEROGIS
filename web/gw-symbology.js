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
 if(!Array.isArray(input.items)||!input.items.length||input.items.length>64)throw Error("分类最多支持64项");
 const seen=new Set(),items=[];
 for(const row of input.items){
  const keys=row&&typeof row==="object"&&!Array.isArray(row)?Object.keys(row).sort().join(","):"";
  if(keys!=="color,value"&&keys!=="color,label,value")
   throw Error("分类项格式无效");
  if(typeof row.value!=="string"||row.value.length>128||/[\u0000-\u001f]/.test(row.value)||seen.has(row.value))
   throw Error("分类值重复或无效");
  if(!colorPattern.test(String(row.color||"")))throw Error("分类颜色无效");
  seen.add(row.value);
  const item={value:row.value,color:safeColor(row.color)};
  if(typeof row.label==="string"&&row.label.trim())item.label=row.label.trim().slice(0,128);
  items.push(item);
 }
 if(!colorPattern.test(String(input.fallback||"")))throw Error("默认分类颜色无效");
 return {field,items,fallback:safeColor(input.fallback)};
}
function categoricalColor(c,native=false,catProp="__gw_category"){
 const expr=["match",["to-string",["get",native?(catProp||"__gw_category"):c.field]]];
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
 const nativeCat=cat?{...cat,items:cat.items.slice(0,64)}:null;
 if(nativeCat&&Array.isArray(layer.nativeStyleFields)&&
    layer.nativeStyleFields.length&&!layer.nativeStyleFields.includes(nativeCat.field))
  throw Error("分类字段不属于已确认的原生属性");
 const before=layer.nativeRegistration;
 const documentId=window.GWDocuments?.activeId;
 const state=window.GeoWorkspace?.state;
 const useLabelCarrier=Boolean(nativeCat&&nativeCat.items.length>12);
 const existingLbl=layer.labeling?.enabled&&layer.labeling?.field&&layer.labeling.field!==nativeCat?.field?layer.labeling.field:"";
 const reqData=useLabelCarrier
  ?(existingLbl
     ?{token:before.id,field:"",values:[],mode:"none",labelField:existingLbl,labelFields:[existingLbl,nativeCat.field]}
     :{token:before.id,field:"",values:[],mode:"none",labelField:nativeCat.field})
  :{token:before.id,field:nativeCat?.field||"",values:nativeCat?.items?.map(x=>x.value)||[]};
 const registered=await window.GWSystem.api("/api/gis-v2/style",{method:"POST",data:reqData});
 if((documentId&&window.GWDocuments?.activeId!==documentId)||
    (state?.layers&&!state.layers.includes(layer))||
    layer.nativeRegistration!==before)
  throw Error("地图文档或图层已切换，过期的样式结果被丢弃");
 const next={...before,...registered};
 geo.updateRegistration(next);
 layer.nativeRegistration=next;
 layer.nativeCategoryProp=useLabelCarrier?(existingLbl?"__gw_label_1":"__gw_label"):"__gw_category";
 if(nativeCat)layer.categorized=nativeCat;else delete layer.categorized;
 apply(layer,geo);
 return next;
}
function apply(layer,geo){
 if(layer?.advanced&&window.GWStyle07?.apply?.(layer,geo))return true;
 if(!layer||!geo||typeof geo.setStyle!=="function")return false;
 const color=safeColor(layer.color);
 const defaultOp=layer.kind==="raster"||layer.kind==="table"?1:.2;
 const layerOp=bounded(layer.opacity,0,1,defaultOp);
 const symFillOp=layer.symbolFillOpacity!==undefined?bounded(layer.symbolFillOpacity,0,1,1):1;
 const symStrokeOp=layer.symbolStrokeOpacity!==undefined?bounded(layer.symbolStrokeOpacity,0,1,1):1;
 const finalFillOp=bounded(layerOp*symFillOp,0,1,layerOp);
 const finalStrokeOp=layer.kind==="line"||layer.kind==="raster"
  ?bounded(layerOp*symStrokeOp,0,1,layerOp)
  :bounded(layer.symbolStrokeOpacity!==undefined?layerOp*symStrokeOp:.95,0,1,.95);
 const radius=bounded(layer.radius,1,30,5.5);
 const weight=bounded(layer.weight,.25,16,layer.kind==="line"?2.2:1.4);
 const native=!!layer.nativeMvt;
 const linked=native&&(layer.nativeRegistration?.styleField===layer.categorized?.field||layer.nativeRegistration?.labelField===layer.categorized?.field||(Array.isArray(layer.nativeRegistration?.labelFields)&&layer.nativeRegistration.labelFields.includes(layer.categorized?.field)));
 const c=layer.categorized&&(!native||linked)?normalizeCategorized(layer.categorized):null;
 const rb=layer.ruleBased?.enabled&&Array.isArray(layer.ruleBased.rules)&&layer.ruleBased.rules.length?layer.ruleBased:null;
 const paint=rb&&window.GWRuleEngine?.buildMapLibreColorExpr
  ?window.GWRuleEngine.buildMapLibreColorExpr(rb.rules,color,native?rb.propMap:null)
  :(c?categoricalColor(c,native,layer.nativeCategoryProp):color);
 const strokePaint=rb&&window.GWRuleEngine?.buildMapLibreStrokeExpr
  ?window.GWRuleEngine.buildMapLibreStrokeExpr(rb.rules,layer.strokeColor?safeColor(layer.strokeColor):color,native?rb.propMap:null)
  :(!c&&layer.strokeColor?safeColor(layer.strokeColor):paint);
 // MapLibre supports expressions for GeoJSON paint properties; Native MVT
 // receives only plain colors until attribute-bearing tiles are implemented.
 geo.setStyle({color:strokePaint,fillColor:paint,fillOpacity:finalFillOp,opacity:finalStrokeOp,weight,radius});
 return true;
}
function setSingle(layer,config={}){
 if(!layer)throw Error("未选择图层");
 layer.color=safeColor(config.color??layer.color);
 layer.opacity=bounded(config.opacity??layer.opacity,0,1,layer.kind==="raster"||layer.kind==="table"?1:.2);
 layer.radius=bounded(config.radius??layer.radius,1,30,5.5);
 layer.weight=bounded(config.weight??layer.weight,.25,16,layer.kind==="line"?2.2:1.4);
 if(config.strokeColor!==undefined){
  if(config.strokeColor)layer.strokeColor=safeColor(config.strokeColor);
  else delete layer.strokeColor;
 }else if(config.color&&config.symbolFillOpacity===undefined&&config.symbolStrokeOpacity===undefined){
  delete layer.strokeColor;
 }
 if(config.symbolFillOpacity!==undefined)layer.symbolFillOpacity=bounded(config.symbolFillOpacity,0,1,1);
 if(config.symbolStrokeOpacity!==undefined)layer.symbolStrokeOpacity=bounded(config.symbolStrokeOpacity,0,1,1);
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
  escape(layer.name)+" · "+(row.label?escape(row.value)+" ("+escape(row.label)+")":escape(c.field)+" = "+escape(row.value))+'</div>').join("")+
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

/* === P0-1 & P0-2: Rule-Based Rendering Engine + Visual Symbol Editor === */
(() => {
  if (window.GWRuleEngine && window.GWSymbolEditor) return;

  function escHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiJson(url, method = "GET", data = null) {
    if (typeof window.GWSystem?.api === "function") {
      return await window.GWSystem.api(url, method === "GET" ? { method: "GET" } : { method, data });
    }
    const opts = { method, headers: {} };
    if (data !== null) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(data);
    }
    const resp = await fetch(url, opts);
    return await resp.json();
  }

  /* ---------- SQL-like Rule Expression Engine ---------- */
  function tokenize(src) {
    const tokens = [];
    const s = String(src || "");
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === "(" || ch === ")" || ch === ",") {
        tokens.push({ type: ch, value: ch });
        i++; continue;
      }
      const two = s.slice(i, i + 2);
      if (two === ">=" || two === "<=" || two === "!=" || two === "<>" || two === "==") {
        tokens.push({ type: "OP", value: two === "==" ? "=" : (two === "<>" ? "!=" : two) });
        i += 2; continue;
      }
      if (ch === "=" || ch === ">" || ch === "<") {
        tokens.push({ type: "OP", value: ch });
        i++; continue;
      }
      if (ch === "'" || ch === '"') {
        const quote = ch;
        let j = i + 1, out = "";
        while (j < s.length) {
          if (s[j] === "\\" && j + 1 < s.length) { out += s[j + 1]; j += 2; continue; }
          if (s[j] === quote) {
            if (s[j + 1] === quote) { out += quote; j += 2; continue; }
            break;
          }
          out += s[j++];
        }
        if (j >= s.length) throw new Error("字符串未闭合");
        tokens.push({ type: "STR", value: out });
        i = j + 1; continue;
      }
      if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(s[i + 1] || ""))) {
        let j = i + (ch === "-" ? 1 : 0);
        while (j < s.length && /[0-9.]/.test(s[j])) j++;
        const num = Number(s.slice(i, j));
        if (!Number.isFinite(num)) throw new Error("非法数字: " + s.slice(i, j));
        tokens.push({ type: "NUM", value: num });
        i = j; continue;
      }
      if (/[\w\u4e00-\u9fa5$]/.test(ch)) {
        let j = i;
        while (j < s.length && /[\w\u4e00-\u9fa5$.]/.test(s[j])) j++;
        const raw = s.slice(i, j);
        const up = raw.toUpperCase();
        if (["AND", "OR", "NOT", "IN", "LIKE", "IS", "NULL", "TRUE", "FALSE", "ELSE"].includes(up)) {
          tokens.push({ type: "KW", value: up });
        } else {
          tokens.push({ type: "IDENT", value: raw });
        }
        i = j; continue;
      }
      throw new Error("无法识别的字符: " + ch);
    }
    return tokens;
  }

  function parseExpr(src) {
    const trimmed = String(src || "").trim();
    if (!trimmed || trimmed.toUpperCase() === "ELSE" || trimmed.toUpperCase() === "TRUE") {
      return { kind: "else" };
    }
    const tokens = tokenize(trimmed);
    let pos = 0;
    const peek = () => tokens[pos] || null;
    const eat = () => tokens[pos++] || null;

    function parseOr() {
      let left = parseAnd();
      while (peek()?.type === "KW" && peek().value === "OR") {
        eat();
        left = { kind: "or", left, right: parseAnd() };
      }
      return left;
    }

    function parseAnd() {
      let left = parseNot();
      while (peek()?.type === "KW" && peek().value === "AND") {
        eat();
        left = { kind: "and", left, right: parseNot() };
      }
      return left;
    }

    function parseNot() {
      if (peek()?.type === "KW" && peek().value === "NOT") {
        eat();
        return { kind: "not", expr: parseNot() };
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tk = peek();
      if (!tk) throw new Error("表达式不完整");
      if (tk.type === "(") {
        eat();
        const inner = parseOr();
        if (eat()?.type !== ")") throw new Error("缺少右括号 )");
        return inner;
      }
      if (tk.type === "KW" && (tk.value === "TRUE" || tk.value === "ELSE")) {
        eat(); return { kind: "else" };
      }
      if (tk.type === "KW" && tk.value === "FALSE") {
        eat(); return { kind: "false" };
      }
      if (tk.type !== "IDENT") throw new Error("期望字段名，实际为: " + tk.value);
      const field = eat().value;
      const nxt = peek();
      if (!nxt) throw new Error("字段 " + field + " 后缺少运算符");

      if (nxt.type === "KW" && nxt.value === "IS") {
        eat();
        let neg = false;
        if (peek()?.type === "KW" && peek().value === "NOT") { eat(); neg = true; }
        if (!(peek()?.type === "KW" && peek().value === "NULL")) throw new Error("IS 后必须是 NULL");
        eat();
        return { kind: "isnull", field, negated: neg };
      }

      let neg = false;
      if (nxt.type === "KW" && nxt.value === "NOT") {
        eat(); neg = true;
      }
      const opTk = peek();
      if (opTk?.type === "KW" && opTk.value === "IN") {
        eat();
        if (eat()?.type !== "(") throw new Error("IN 后必须接 (");
        const list = [];
        while (peek() && peek().type !== ")") {
          const v = eat();
          if (v.type !== "STR" && v.type !== "NUM") throw new Error("IN 列表中只能为字符串或数字");
          list.push(v.value);
          if (peek()?.type === ",") eat();
        }
        if (eat()?.type !== ")") throw new Error("IN 列表缺少右括号 )");
        const node = { kind: "in", field, values: list };
        return neg ? { kind: "not", expr: node } : node;
      }

      if (opTk?.type === "KW" && opTk.value === "LIKE") {
        eat();
        const pat = eat();
        if (!pat || pat.type !== "STR") throw new Error("LIKE 后必须为字符串");
        const node = { kind: "like", field, pattern: pat.value };
        return neg ? { kind: "not", expr: node } : node;
      }

      if (!neg && opTk?.type === "OP") {
        const op = eat().value;
        const val = eat();
        if (!val || (val.type !== "STR" && val.type !== "NUM" && !(val.type === "KW" && (val.value === "NULL" || val.value === "TRUE" || val.value === "FALSE")))) {
          throw new Error("运算符 " + op + " 后缺少合法值");
        }
        const literal = val.type === "KW"
          ? (val.value === "NULL" ? null : val.value === "TRUE")
          : val.value;
        return { kind: "cmp", field, op, value: literal };
      }

      throw new Error("不支持的运算符: " + (opTk?.value || ""));
    }

    const ast = parseOr();
    if (pos < tokens.length) throw new Error("多余的语法片段: " + tokens[pos].value);
    return ast;
  }

  function getFieldVal(props, field) {
    if (!props || typeof props !== "object") return undefined;
    if (Object.prototype.hasOwnProperty.call(props, field)) return props[field];
    const up = field.toUpperCase();
    for (const k of Object.keys(props)) {
      if (k.toUpperCase() === up) return props[k];
    }
    return undefined;
  }

  function evalAst(node, props) {
    if (!node) return false;
    switch (node.kind) {
      case "else": return true;
      case "false": return false;
      case "not": return !evalAst(node.expr, props);
      case "and": return evalAst(node.left, props) && evalAst(node.right, props);
      case "or": return evalAst(node.left, props) || evalAst(node.right, props);
      case "isnull": {
        const v = getFieldVal(props, node.field);
        const isN = v === null || v === undefined || v === "";
        return node.negated ? !isN : isN;
      }
      case "in": {
        const v = getFieldVal(props, node.field);
        if (v === null || v === undefined) return false;
        const sv = String(v);
        const nv = Number(v);
        return node.values.some((it) => typeof it === "number" ? (Number.isFinite(nv) && nv === it) : sv === String(it));
      }
      case "like": {
        const v = getFieldVal(props, node.field);
        if (v === null || v === undefined) return false;
        const rx = "^" + String(node.pattern)
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/%/g, ".*")
          .replace(/_/g, ".") + "$";
        return new RegExp(rx, "i").test(String(v));
      }
      case "cmp": {
        const v = getFieldVal(props, node.field);
        if (v === null || v === undefined) return node.op === "!=" && node.value !== null;
        if (typeof node.value === "number") {
          const nv = Number(v);
          if (!Number.isFinite(nv)) return false;
          if (node.op === "=") return nv === node.value;
          if (node.op === "!=") return nv !== node.value;
          if (node.op === ">") return nv > node.value;
          if (node.op === ">=") return nv >= node.value;
          if (node.op === "<") return nv < node.value;
          if (node.op === "<=") return nv <= node.value;
          return false;
        }
        const sv = String(v), tv = String(node.value ?? "");
        if (node.op === "=") return sv === tv;
        if (node.op === "!=") return sv !== tv;
        if (node.op === ">") return sv > tv;
        if (node.op === ">=") return sv >= tv;
        if (node.op === "<") return sv < tv;
        if (node.op === "<=") return sv <= tv;
        return false;
      }
      default: return false;
    }
  }

  function mapFieldProp(field, propMap) {
    if (!propMap || typeof propMap !== "object") return field;
    if (propMap[field]) return propMap[field];
    const up = String(field || "").toUpperCase();
    for (const k of Object.keys(propMap)) {
      if (k.toUpperCase() === up) return propMap[k];
    }
    return field;
  }

  function astToMapLibre(node, propMap = null) {
    if (!node) return false;
    switch (node.kind) {
      case "else": return true;
      case "false": return false;
      case "not": return ["!", astToMapLibre(node.expr, propMap)];
      case "and": return ["all", astToMapLibre(node.left, propMap), astToMapLibre(node.right, propMap)];
      case "or": return ["any", astToMapLibre(node.left, propMap), astToMapLibre(node.right, propMap)];
      case "isnull": {
        const fp = mapFieldProp(node.field, propMap);
        const has = ["all", ["has", fp], ["!=", ["to-string", ["get", fp]], ""]];
        return node.negated ? has : ["!", has];
      }
      case "in": {
        const fp = mapFieldProp(node.field, propMap);
        const strList = node.values.map((v) => String(v));
        return ["in", ["to-string", ["get", fp]], ["literal", strList]];
      }
      case "like": {
        const fp = mapFieldProp(node.field, propMap);
        const pat = String(node.pattern || "");
        if (pat.endsWith("%") && !pat.slice(0, -1).includes("%") && !pat.includes("_")) {
          const prefix = pat.slice(0, -1);
          return ["==", ["slice", ["to-string", ["get", fp]], 0, prefix.length], prefix];
        }
        return ["in", pat.replace(/%/g, ""), ["to-string", ["get", fp]]];
      }
      case "cmp": {
        const fp = mapFieldProp(node.field, propMap);
        if (typeof node.value === "number") {
          const lhs = ["to-number", ["get", fp], -999999999];
          return [node.op === "=" ? "==" : node.op, lhs, node.value];
        }
        const lhs = ["to-string", ["get", fp]];
        return [node.op === "=" ? "==" : node.op, lhs, String(node.value ?? "")];
      }
      default: return false;
    }
  }

  function collectAstFields(node, out) {
    if (!node) return;
    if (node.field) out.add(node.field);
    if (node.left) collectAstFields(node.left, out);
    if (node.right) collectAstFields(node.right, out);
    if (node.expr) collectAstFields(node.expr, out);
  }

  const astCache = new Map();
  function getAst(expr) {
    const key = String(expr || "");
    if (astCache.has(key)) return astCache.get(key);
    const ast = parseExpr(key);
    if (astCache.size > 400) astCache.clear();
    astCache.set(key, ast);
    return ast;
  }

  function validateExpr(expr) {
    try {
      const ast = parseExpr(expr);
      return { ok: true, ast };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  function evalExpr(expr, props) {
    try {
      return evalAst(getAst(expr), props);
    } catch (_) {
      return false;
    }
  }

  function toMapLibreFilter(expr, propMap = null) {
    try {
      return astToMapLibre(getAst(expr), propMap);
    } catch (_) {
      return false;
    }
  }

  function extractFieldsFromRules(rules) {
    const out = new Set();
    for (const r of (rules || [])) {
      if (r && r.enabled !== false && r.expr) {
        try { collectAstFields(getAst(r.expr), out); } catch (_) {}
      }
    }
    return Array.from(out);
  }

  function matchRule(props, rules, scaleDenom) {
    const sd = Number(scaleDenom || 0);
    for (let i = 0; i < (rules || []).length; i++) {
      const r = rules[i];
      if (!r || r.enabled === false) continue;
      if (sd > 0) {
        const minS = Number(r.minScale || 0);
        const maxS = Number(r.maxScale || 0);
        if (minS > 0 && sd < minS) continue;
        if (maxS > 0 && sd > maxS) continue;
      }
      if (evalExpr(r.expr, props)) return { rule: r, index: i };
    }
    return null;
  }

  function buildMapLibreColorExpr(rules, fallbackColor = "#64748b", propMap = null) {
    const expr = ["case"];
    let count = 0;
    for (const r of (rules || [])) {
      if (!r || r.enabled === false) continue;
      const cond = toMapLibreFilter(r.expr, propMap);
      if (cond === true) {
        fallbackColor = r.color || fallbackColor;
        break;
      }
      if (cond === false) continue;
      expr.push(cond, r.color || fallbackColor);
      count++;
    }
    if (count === 0) return fallbackColor;
    expr.push(fallbackColor);
    return expr;
  }

  function buildMapLibreStrokeExpr(rules, fallbackColor = "#475569", propMap = null) {
    const expr = ["case"];
    let count = 0;
    for (const r of (rules || [])) {
      if (!r || r.enabled === false) continue;
      const cond = toMapLibreFilter(r.expr, propMap);
      if (cond === true) {
        fallbackColor = r.strokeColor || r.color || fallbackColor;
        break;
      }
      if (cond === false) continue;
      expr.push(cond, r.strokeColor || r.color || fallbackColor);
      count++;
    }
    if (count === 0) return fallbackColor;
    expr.push(fallbackColor);
    return expr;
  }

  const PRESET_THIRD_SURVEY_AREA = [
    { id: "r1", enabled: true, label: "水田 (≥2500㎡)", expr: "DLBM = '0101' AND TBDLMJ >= 2500", color: "#f7f3c6", strokeColor: "#b8a950", minScale: 0, maxScale: 0 },
    { id: "r2", enabled: true, label: "水田 (<2500㎡ 细碎)", expr: "DLBM = '0101' AND TBDLMJ < 2500", color: "#fcf9df", strokeColor: "#d6cb8f", minScale: 0, maxScale: 15000 },
    { id: "r3", enabled: true, label: "水浇地 (≥2500㎡)", expr: "DLBM = '0102' AND TBDLMJ >= 2500", color: "#f5edc0", strokeColor: "#b8a950", minScale: 0, maxScale: 0 },
    { id: "r4", enabled: true, label: "旱地 (≥2500㎡)", expr: "DLBM = '0103' AND TBDLMJ >= 2500", color: "#f2e5b8", strokeColor: "#b59648", minScale: 0, maxScale: 0 },
    { id: "r5", enabled: true, label: "林地类 (≥2500㎡)", expr: "DLBM IN ('0301','0302','0305','0307') AND TBDLMJ >= 2500", color: "#cde2b8", strokeColor: "#6e9956", minScale: 0, maxScale: 0 },
    { id: "r6", enabled: true, label: "农村宅基地", expr: "DLBM = '0702'", color: "#f0c4b4", strokeColor: "#b8705a", minScale: 0, maxScale: 0 },
    { id: "r7", enabled: true, label: "工业与商服用地", expr: "DLBM IN ('0601','05H1','0508')", color: "#dfcde0", strokeColor: "#8a6d96", minScale: 0, maxScale: 0 },
    { id: "r8", enabled: true, label: "水域及水利设施", expr: "DLBM IN ('1101','1104','1107','1109')", color: "#bfe0f5", strokeColor: "#4b8db8", minScale: 0, maxScale: 0 },
    { id: "r9", enabled: true, label: "其他地类 (兜底)", expr: "ELSE", color: "#e2e8f0", strokeColor: "#94a3b8", minScale: 0, maxScale: 0 },
  ];

  async function applyRuleBasedToLayer(layer, rules, enabled = true) {
    if (!layer) return false;
    const cleanRules = Array.isArray(rules) ? rules.map((r) => ({ ...r })) : [];
    let propMap = null;
    const st = window.GeoWorkspace?.state;
    const geo = st?.geo?.get?.(layer.id) || null;

    if (enabled && cleanRules.length && layer.nativeMvt && layer.nativeRegistration?.id && typeof window.GWSystem?.api === "function") {
      const rbFields = extractFieldsFromRules(cleanRules).slice(0, 3);
      if (rbFields.length) {
        const before = layer.nativeRegistration;
        const reqData = rbFields.length === 1
          ? { token: before.id, field: "", values: [], mode: "none", labelField: rbFields[0] }
          : { token: before.id, field: "", values: [], mode: "none", labelField: rbFields[0], labelFields: rbFields };
        try {
          const registered = await window.GWSystem.api("/api/gis-v2/style", { method: "POST", data: reqData });
          if (registered) {
            const next = { ...before, ...registered };
            geo?.updateRegistration?.(next);
            layer.nativeRegistration = next;
            propMap = {};
            rbFields.forEach((f, idx) => {
              propMap[f] = idx === 0 ? "__gw_label" : `__gw_label_${idx}`;
            });
          }
        } catch (err) {
          window.GeoWorkspace?.toast?.("原生瓦片字段绑定提示：" + (err.message || err), true);
        }
      }
    }

    layer.ruleBased = {
      enabled: Boolean(enabled),
      rules: cleanRules,
      propMap,
    };
    if (enabled && layer.opacity < 0.5) layer.opacity = 0.82;
    if (geo && typeof geo.setStyle === "function") {
      if (window.GWSymbology?.apply) {
        // Bypass advanced single-style override when ruleBased is active
        const prevAdv = layer.advanced;
        if (enabled) layer.advanced = null;
        window.GWSymbology.apply(layer, geo);
        if (prevAdv) layer.advanced = prevAdv;
      }
    }
    window.GWProject?.noteEdit?.();
    window.GeoWorkspace?.refresh?.();
    window.GWLayout?.refresh?.();
    return true;
  }

  window.GWRuleEngine = Object.freeze({
    parseExpr,
    validateExpr,
    evalExpr,
    toMapLibreFilter,
    extractFieldsFromRules,
    matchRule,
    buildMapLibreColorExpr,
    buildMapLibreStrokeExpr,
    applyRuleBasedToLayer,
    PRESET_THIRD_SURVEY_AREA,
  });

  /* ---------- Visual Symbol Editor + Save-to-Library + Sync-to-Scheme + Rule-Based Modal ---------- */
  function ensureEditorStyles() {
    if (document.getElementById("gw-sympro-style")) return;
    const st = document.createElement("style");
    st.id = "gw-sympro-style";
    st.textContent = `
      .gw-sympro-backdrop{position:fixed;inset:0;z-index:var(--zg-z-modal-nested,12150);background:rgba(15,23,42,.54);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(2px);}
      .gw-sympro-dlg{width:min(1000px,95vw);max-height:92vh;background:var(--gw-panel,#ffffff);color:var(--gw-text,#0f172a);border:1px solid var(--gw-border,#cbd5e1);border-radius:12px;box-shadow:0 22px 54px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden;font-family:var(--gw-font,'Microsoft YaHei',sans-serif);}
      .gw-sympro-hd{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--gw-border,#e2e8f0);background:var(--gw-surface-2,#f8fafc);}
      .gw-sympro-hd h3{margin:0;font-size:15px;font-weight:700;}
      .gw-sympro-hd small{display:block;font-size:11.5px;color:var(--gw-subtext,#64748b);margin-top:2px;}
      .gw-sympro-body{padding:14px 16px;overflow:auto;display:flex;flex-direction:column;gap:12px;flex:1;min-height:0;}
      .gw-sympro-ft{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid var(--gw-border,#e2e8f0);background:var(--gw-surface-2,#f8fafc);}
      .gw-sympro-grid2{display:grid;grid-template-columns:300px minmax(0,1fr);gap:14px;min-height:0;}
      .gw-sympro-card{border:1px solid var(--gw-border,#e2e8f0);border-radius:8px;padding:10px 12px;background:var(--gw-surface,#ffffff);display:flex;flex-direction:column;gap:8px;min-width:0;box-sizing:border-box;}
      .gw-sympro-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;min-width:0;}
      .gw-sympro-field{display:flex;flex-direction:column;gap:3px;font-size:12px;min-width:0;}
      .gw-sympro-field label{font-size:11px;color:var(--gw-subtext,#64748b);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .gw-sympro-field input,.gw-sympro-field select{width:100%;min-width:0;box-sizing:border-box;height:28px;border:1px solid var(--gw-border,#cbd5e1);border-radius:6px;padding:0 8px;font-size:12px;background:var(--gw-input-bg,#fff);color:var(--gw-text,#0f172a);}
      .gw-sympro-glyph-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(36px,1fr));gap:4px;max-height:146px;overflow:auto;padding:6px;border:1px solid var(--gw-border,#e2e8f0);border-radius:6px;background:var(--gw-surface-2,#f8fafc);}
      .gw-sympro-glyph-cell{height:34px;border:1px solid var(--gw-border,#e2e8f0);border-radius:5px;background:var(--gw-surface,#fff);color:var(--gw-text,#0f172a);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:18px;line-height:1;transition:all .1s;}
      .gw-sympro-glyph-cell:hover{border-color:#2563eb;background:rgba(37,99,235,.06);}
      .gw-sympro-glyph-cell.is-active{border-color:#2563eb;background:#2563eb;color:#fff;}
      .gw-sympro-subbox{border:1px dashed var(--gw-border,#cbd5e1);border-radius:7px;padding:8px 10px;background:var(--gw-surface-2,#f8fafc);display:flex;flex-direction:column;gap:7px;}
      .gw-sympro-field input[type="color"]{padding:2px;cursor:pointer;}
      .gw-sympro-btn{height:28px;padding:0 11px;border-radius:6px;border:1px solid var(--gw-border,#cbd5e1);background:var(--gw-surface,#fff);color:var(--gw-text,#0f172a);font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
      .gw-sympro-btn:hover{border-color:#2563eb;color:#1d4ed8;}
      .gw-sympro-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff;}
      .gw-sympro-btn.primary:hover{background:#1d4ed8;color:#fff;}
      .gw-sympro-btn.danger{color:#dc2626;border-color:#fecaca;}
      .gw-sympro-btn.danger:hover{background:#fef2f2;}
      .gw-sympro-layer-list{display:flex;flex-direction:column;gap:5px;max-height:210px;overflow:auto;}
      .gw-sympro-layer-row{display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid var(--gw-border,#e2e8f0);border-radius:6px;cursor:pointer;font-size:12px;}
      .gw-sympro-layer-row.is-active{border-color:#2563eb;background:rgba(37,99,235,.07);}
      .gw-sympro-table{width:100%;border-collapse:collapse;font-size:12px;}
      .gw-sympro-table th,.gw-sympro-table td{border-bottom:1px solid var(--gw-border,#e2e8f0);padding:6px 5px;text-align:left;vertical-align:middle;}
      .gw-sympro-table th{font-size:11px;color:var(--gw-subtext,#64748b);background:var(--gw-surface-2,#f8fafc);position:sticky;top:0;}
      .gw-sympro-table input[type="text"],.gw-sympro-table input[type="number"]{height:26px;border:1px solid var(--gw-border,#cbd5e1);border-radius:5px;padding:0 6px;font-size:11.5px;width:100%;box-sizing:border-box;background:var(--gw-input-bg,#fff);color:var(--gw-text,#0f172a);}
      .gw-sympro-badge-ok{color:#15803d;font-weight:700;font-size:11px;}
      .gw-sympro-badge-err{color:#dc2626;font-weight:700;font-size:11px;}
    `;
    document.head.appendChild(st);
  }

  const _previewImgCache = new Map();
  const _loadedFontFaceUrls = new Set();

  async function ensureFontFaceLoaded(fontName, url) {
    if (!fontName || !url) return;
    const key = `${fontName}@@${url}`;
    if (_loadedFontFaceUrls.has(key)) return;
    try {
      if (typeof FontFace === "function" && document.fonts) {
        const ff = new FontFace(fontName, `url("${url}")`);
        await ff.load();
        document.fonts.add(ff);
        _loadedFontFaceUrls.add(key);
      }
    } catch (_) {}
  }

  function drawSimplePreview(canvas, symType, ir, onAsyncRedraw) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const layers = Array.isArray(ir?.layers) ? ir.layers : [];
    const pad = 16;
    for (const l of layers) {
      ctx.save();
      ctx.globalAlpha = Number.isFinite(l.opacity) ? Math.max(0, Math.min(1, l.opacity)) : 1;
      if (l.kind === "simple_fill") {
        if (!l.nullColor) {
          ctx.fillStyle = l.color || "#93c5fd";
          ctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);
        }
        if (l.outlineColor) {
          ctx.strokeStyle = l.outlineColor;
          ctx.lineWidth = Math.max(0.8, Number(l.outlineWidth || 1));
          ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);
        }
      } else if (l.kind === "hatch_fill") {
        ctx.beginPath();
        ctx.rect(pad, pad, w - pad * 2, h - pad * 2);
        ctx.clip();
        ctx.strokeStyle = l.color || "#334155";
        ctx.lineWidth = Math.max(0.6, Number(l.width || 1));
        const sp = Math.max(4, Number(l.spacing || 8));
        const rad = ((Number(l.angle ?? 45)) * Math.PI) / 180;
        ctx.translate(w / 2, h / 2);
        ctx.rotate(rad);
        for (let x = -w; x <= w; x += sp) {
          ctx.beginPath();
          ctx.moveTo(x, -h);
          ctx.lineTo(x, h);
          ctx.stroke();
        }
      } else if (l.kind === "simple_line") {
        ctx.strokeStyle = l.color || "#1e293b";
        ctx.lineWidth = Math.max(0.8, Number(l.width || 1.6));
        if (Array.isArray(l.dash) && l.dash.length) ctx.setLineDash(l.dash);
        if (symType === "fill") {
          ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);
        } else {
          ctx.beginPath();
          ctx.moveTo(pad, h / 2);
          ctx.lineTo(w - pad, h / 2);
          ctx.stroke();
        }
      } else if (l.kind === "simple_marker") {
        const cx = w / 2, cy = h / 2, r = Math.max(4, Math.min(28, Number(l.size || 10)));
        ctx.fillStyle = l.color || "#ef4444";
        ctx.strokeStyle = l.outlineColor || "#ffffff";
        ctx.lineWidth = Math.max(1, Number(l.outlineWidth || 1.2));
        ctx.beginPath();
        if (l.shape === "square") ctx.rect(cx - r, cy - r, r * 2, r * 2);
        else if (l.shape === "triangle") { ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy + r); ctx.lineTo(cx - r, cy + r); ctx.closePath(); }
        else if (l.shape === "diamond") { ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy); ctx.closePath(); }
        else ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (l.kind === "font_marker") {
        const sz = Math.max(12, Math.min(54, Number(l.size || 24)));
        ctx.fillStyle = l.color || "#0f172a";
        ctx.font = `${sz}px "${l.font || "SDCSYMBOLS"}", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const ch = l.unicode ? String.fromCodePoint(Number(l.unicode)) : (l.glyph || "★");
        ctx.translate(w / 2, h / 2);
        if (Number(l.angle)) ctx.rotate((Number(l.angle) * Math.PI) / 180);
        ctx.fillText(ch, 0, 0);
      } else if (l.kind === "marker_fill") {
        ctx.beginPath();
        ctx.rect(pad, pad, w - pad * 2, h - pad * 2);
        ctx.clip();
        const sz = Math.max(10, Math.min(36, Number(l.size || 16)));
        const sx = Math.max(12, Number(l.stepX || 28));
        const sy = Math.max(12, Number(l.stepY || 22));
        ctx.fillStyle = l.color || "#1e293b";
        ctx.font = `${sz}px "${l.font || "SDCSYMBOLS"}", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const ch = l.unicode ? String.fromCodePoint(Number(l.unicode)) : (l.glyph || "★");
        for (let y = pad + sy / 2; y < h - pad; y += sy) {
          for (let x = pad + sx / 2; x < w - pad; x += sx) {
            ctx.save();
            ctx.translate(x, y);
            if (Number(l.angle)) ctx.rotate((Number(l.angle) * Math.PI) / 180);
            ctx.fillText(ch, 0, 0);
            ctx.restore();
          }
        }
      } else if (l.kind === "picture_marker" && l.dataUrl) {
        const sz = Math.max(14, Math.min(76, Number(l.size || 36)));
        let img = _previewImgCache.get(l.dataUrl);
        if (!img) {
          img = new Image();
          img.onload = () => { if (typeof onAsyncRedraw === "function") onAsyncRedraw(); };
          img.src = l.dataUrl;
          _previewImgCache.set(l.dataUrl, img);
        }
        if (img.complete && img.naturalWidth > 0) {
          ctx.translate(w / 2, h / 2);
          if (Number(l.angle)) ctx.rotate((Number(l.angle) * Math.PI) / 180);
          ctx.drawImage(img, -sz / 2, -sz / 2, sz, sz);
        }
      }
      ctx.restore();
    }
  }

  function defaultLayerForKind(kind) {
    if (kind === "simple_fill") return { kind: "simple_fill", color: "#cde2b8", opacity: 0.85 };
    if (kind === "simple_line") return { kind: "simple_line", color: "#334155", width: 1.2, opacity: 1, dash: [] };
    if (kind === "hatch_fill") return { kind: "hatch_fill", color: "#334155", angle: 45, spacing: 8, width: 1, opacity: 0.85 };
    if (kind === "simple_marker") return { kind: "simple_marker", shape: "circle", color: "#ef4444", size: 10, outlineColor: "#ffffff", outlineWidth: 1.5, opacity: 1 };
    if (kind === "font_marker") return { kind: "font_marker", font: "SDCSYMBOLS", unicode: 57344, size: 24, angle: 0, color: "#0f172a", opacity: 1 };
    if (kind === "marker_fill") return { kind: "marker_fill", font: "SDCSYMBOLS", unicode: 57344, size: 16, stepX: 28, stepY: 22, angle: 0, color: "#2d6a4f", opacity: 1 };
    if (kind === "picture_marker") return { kind: "picture_marker", dataUrl: "", filename: "", size: 36, angle: 0, opacity: 1 };
    return { kind: "simple_fill", color: "#93c5fd", opacity: 0.8 };
  }

  function openEditor(symbolObj = null, opts = {}) {
    ensureEditorStyles();
    const isNew = !symbolObj || opts.asCopy;
    const initType = symbolObj?.symbol_type || opts.symbolType || "fill";
    const state = {
      id: isNew ? "" : (symbolObj.id || ""),
      library_id: isNew ? "lib-user-custom" : (symbolObj.library_id || "lib-user-custom"),
      name: isNew ? (symbolObj ? `${symbolObj.name || "自定义符号"} (副本)` : "新建自定义符号") : (symbolObj.name || "自定义符号"),
      code: symbolObj?.code || "",
      category: symbolObj?.category || "自定义",
      tags: symbolObj?.tags || "",
      symbol_type: initType,
      layers: Array.isArray(symbolObj?.ir?.layers) && symbolObj.ir.layers.length
        ? JSON.parse(JSON.stringify(symbolObj.ir.layers))
        : (initType === "line" ? [defaultLayerForKind("simple_line")]
          : initType === "marker" ? [defaultLayerForKind("simple_marker")]
          : [defaultLayerForKind("simple_fill"), defaultLayerForKind("simple_line")]),
      activeIdx: 0,
      darkBg: false,
      pluginFonts: [],
      systemFonts: [],
      glyphCache: {},
      glyphFilter: "",
    };

    const bd = document.createElement("div");
    bd.className = "gw-sympro-backdrop";
    bd.id = "gw-symbol-editor-modal";
    bd.innerHTML = `
      <section class="gw-sympro-dlg" role="dialog" aria-modal="true" aria-label="可视化符号编辑器">
        <header class="gw-sympro-hd">
          <div>
            <h3>${isNew ? "新建自定义符号" : "编辑符号"}</h3>
            <small>所见即所得多层符号栈编辑 · 支持字体挑拣器、图片/SVG 导入及一键转矢量字体 (.ttf)</small>
          </div>
          <button type="button" class="gw-sympro-btn" data-act="close">✕</button>
        </header>
        <div class="gw-sympro-body">
          <div class="gw-sympro-grid2">
            <div class="gw-sympro-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="font-size:12.5px;">实时预览</strong>
                <button type="button" class="gw-sympro-btn" style="height:22px;font-size:11px;" data-act="toggle-bg">切换底色</button>
              </div>
              <div id="gw-se-prev-wrap" style="border:1px solid var(--gw-border,#cbd5e1);border-radius:8px;background:#ffffff;display:flex;align-items:center;justify-content:center;padding:8px;">
                <canvas id="gw-se-canvas" width="244" height="114"></canvas>
              </div>
              <div class="gw-sympro-field"><label>符号名称 *</label><input type="text" id="gw-se-name" value="${escHtml(state.name)}"/></div>
              <div class="gw-sympro-row">
                <div class="gw-sympro-field"><label>符号类型</label>
                  <select id="gw-se-type">
                    <option value="fill"${state.symbol_type === "fill" ? " selected" : ""}>面符号 (Fill)</option>
                    <option value="line"${state.symbol_type === "line" ? " selected" : ""}>线符号 (Line)</option>
                    <option value="marker"${state.symbol_type === "marker" ? " selected" : ""}>点符号 (Marker)</option>
                  </select>
                </div>
                <div class="gw-sympro-field"><label>要素编码</label><input type="text" id="gw-se-code" value="${escHtml(state.code)}" placeholder="如 0101"/></div>
              </div>
              <div class="gw-sympro-row">
                <div class="gw-sympro-field"><label>所属分类</label><input type="text" id="gw-se-cat" value="${escHtml(state.category)}"/></div>
                <div class="gw-sympro-field"><label>标签</label><input type="text" id="gw-se-tags" value="${escHtml(state.tags)}" placeholder="逗号分隔"/></div>
              </div>
            </div>
            <div class="gw-sympro-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:12.5px;">多层符号栈 (Symbol IR)</strong>
                <div style="display:flex;gap:5px;align-items:center;">
                  <select id="gw-se-add-kind" style="height:26px;font-size:11.5px;border:1px solid var(--gw-border,#cbd5e1);border-radius:6px;padding:0 6px;background:var(--gw-input-bg,#fff);color:var(--gw-text,#0f172a);">
                    <option value="simple_fill">纯色填充 (simple_fill)</option>
                    <option value="simple_line">描边/线型 (simple_line)</option>
                    <option value="hatch_fill">斜线阴影 (hatch_fill)</option>
                    <option value="simple_marker">几何点标 (simple_marker)</option>
                    <option value="font_marker">字体符号 (font_marker)</option>
                    <option value="marker_fill">面内字体平铺 (marker_fill)</option>
                    <option value="picture_marker">图片/SVG 符号 (picture_marker)</option>
                  </select>
                  <button type="button" class="gw-sympro-btn primary" style="height:26px;" data-act="add-layer">+ 添加层</button>
                </div>
              </div>
              <div class="gw-sympro-layer-list" id="gw-se-layer-list"></div>
              <div id="gw-se-layer-props" style="border-top:1px solid var(--gw-border,#e2e8f0);padding-top:8px;display:flex;flex-direction:column;gap:8px;min-width:0;"></div>
            </div>
          </div>
        </div>
        <footer class="gw-sympro-ft">
          <button type="button" class="gw-sympro-btn" data-act="close">取消</button>
          <button type="button" class="gw-sympro-btn primary" id="gw-se-save" data-act="save">保存到符号库</button>
        </footer>
      </section>
    `;
    document.body.appendChild(bd);

    function renderPreview() {
      const wrap = bd.querySelector("#gw-se-prev-wrap");
      if (wrap) wrap.style.background = state.darkBg ? "#0f172a" : "#ffffff";
      drawSimplePreview(bd.querySelector("#gw-se-canvas"), state.symbol_type, { layers: state.layers }, () => renderPreview());
    }

    async function loadAvailableFonts() {
      try {
        const res = await apiJson("/api/symbols/fonts", "GET");
        if (res?.ok) {
          state.pluginFonts = (res.fonts || []).filter((f) => f.enabled !== false);
          state.systemFonts = Array.isArray(res.systemFonts) ? res.systemFonts : [];
          await Promise.all(state.pluginFonts.map((f) => ensureFontFaceLoaded(f.font_name, f.url)));
          const active = state.layers[state.activeIdx];
          if (active && (active.kind === "font_marker" || active.kind === "marker_fill")) {
            renderLayerProps();
            renderPreview();
          }
        }
      } catch (_) {}
    }

    async function loadGlyphsForFont(fontName, force = false) {
      const key = String(fontName || "").trim();
      if (!key) return null;
      if (!force && state.glyphCache[key]) return state.glyphCache[key];
      try {
        const res = await apiJson(`/api/symbols/font-glyphs?font=${encodeURIComponent(key)}&limit=400`, "GET");
        if (res?.ok) {
          if (res.url) await ensureFontFaceLoaded(res.fontName || key, `${res.url}?v=${Date.now()}`);
          state.glyphCache[key] = res;
          return res;
        }
      } catch (_) {}
      return null;
    }

    function buildFontOptionsHtml(currentFont) {
      const cur = String(currentFont || "SDCSYMBOLS").trim();
      const seen = new Set();
      let html = "";
      const pList = state.pluginFonts.length ? state.pluginFonts : [{ font_name: "SDCSYMBOLS", source: "builtin" }];
      html += `<optgroup label="工作站字体库（内置 / 自定义转字体）">`;
      for (const f of pList) {
        const fn = String(f.font_name || "").trim();
        if (!fn || seen.has(fn.toLowerCase())) continue;
        seen.add(fn.toLowerCase());
        const tag = f.source === "builtin" ? "内置" : "自定义";
        html += `<option value="${escHtml(fn)}"${fn.toLowerCase() === cur.toLowerCase() ? " selected" : ""}>${escHtml(fn)} (${tag})</option>`;
      }
      html += `</optgroup>`;
      if (state.systemFonts.length) {
        html += `<optgroup label="本机已安装系统字体">`;
        for (const fn of state.systemFonts) {
          if (!fn || seen.has(fn.toLowerCase())) continue;
          seen.add(fn.toLowerCase());
          html += `<option value="${escHtml(fn)}"${fn.toLowerCase() === cur.toLowerCase() ? " selected" : ""}>${escHtml(fn)}</option>`;
        }
        html += `</optgroup>`;
      }
      if (cur && !seen.has(cur.toLowerCase())) {
        html = `<option value="${escHtml(cur)}" selected>${escHtml(cur)} (当前)</option>` + html;
      }
      return html;
    }

    async function mountGlyphGrid(l) {
      const grid = bd.querySelector("#gw-se-glyph-grid");
      const meta = bd.querySelector("#gw-se-glyph-meta");
      if (!grid) return;
      const fn = l.font || "SDCSYMBOLS";
      grid.innerHTML = `<div style="grid-column:1/-1;font-size:11px;color:var(--gw-subtext,#64748b);padding:8px;">正在加载「${escHtml(fn)}」字形表…</div>`;
      const gdata = await loadGlyphsForFont(fn);
      if (!grid.isConnected) return;
      const cps = Array.isArray(gdata?.codepoints) ? gdata.codepoints : [];
      const gnames = gdata?.glyphNames || {};
      const q = (state.glyphFilter || "").trim().toLowerCase();
      const filtered = q
        ? cps.filter((cp) => {
            const hex = `u+${cp.toString(16).toUpperCase().padStart(4, "0")}`.toLowerCase();
            const nm = String(gnames[String(cp)] || "").toLowerCase();
            return hex.includes(q) || String(cp).includes(q) || nm.includes(q);
          })
        : cps;
      if (meta) {
        const curCp = Number(l.unicode || 0);
        const curHex = curCp ? `U+${curCp.toString(16).toUpperCase().padStart(4, "0")}` : "-";
        meta.textContent = `共 ${cps.length} 个可用字形 · 当前选中：${curHex} (${curCp || "-"})`;
      }
      if (!filtered.length) {
        grid.innerHTML = `<div style="grid-column:1/-1;font-size:11px;color:var(--gw-subtext,#64748b);padding:8px;">未找到匹配字形</div>`;
        return;
      }
      grid.innerHTML = filtered.slice(0, 260).map((cp) => {
        const ch = String.fromCodePoint(cp);
        const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
        const nm = gnames[String(cp)] ? ` · ${gnames[String(cp)]}` : "";
        const isAct = Number(l.unicode) === cp;
        return `<button type="button" class="gw-sympro-glyph-cell${isAct ? " is-active" : ""}" data-glyph-cp="${cp}" title="${escHtml(hex + " (" + cp + ")" + nm)}" style="font-family:'${escHtml(fn)}',sans-serif;">${escHtml(ch)}</button>`;
      }).join("");
      grid.querySelectorAll("[data-glyph-cp]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cp = Number(btn.dataset.glyphCp);
          l.unicode = cp;
          l.glyph = String.fromCodePoint(cp);
          const uInp = bd.querySelector('[data-lp="unicode"]');
          if (uInp) uInp.value = String(cp);
          grid.querySelectorAll(".gw-sympro-glyph-cell.is-active").forEach((x) => x.classList.remove("is-active"));
          btn.classList.add("is-active");
          if (meta) meta.textContent = `共 ${cps.length} 个可用字形 · 当前选中：U+${cp.toString(16).toUpperCase().padStart(4, "0")} (${cp})`;
          renderPreview();
        });
      });
      renderPreview();
    }

    function renderLayerProps() {
      const host = bd.querySelector("#gw-se-layer-props");
      const l = state.layers[state.activeIdx];
      if (!l) {
        host.innerHTML = `<div style="font-size:12px;color:var(--gw-subtext,#64748b);">请先点击或添加一个符号层。</div>`;
        return;
      }
      const opVal = Math.round((Number.isFinite(l.opacity) ? l.opacity : 1) * 100);
      let extra = "";
      if (l.kind === "simple_fill") {
        extra = `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>填充颜色</label><input type="color" data-lp="color" value="${escHtml(l.color || "#cde2b8")}"/></div>
            <div class="gw-sympro-field"><label>不透明度 (%)</label><input type="number" data-lp="opacityPct" min="0" max="100" value="${opVal}"/></div>
          </div>`;
      } else if (l.kind === "simple_line") {
        const dashStr = Array.isArray(l.dash) ? l.dash.join(",") : "";
        extra = `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>线条颜色</label><input type="color" data-lp="color" value="${escHtml(l.color || "#334155")}"/></div>
            <div class="gw-sympro-field"><label>线宽 (px)</label><input type="number" data-lp="width" min="0.2" max="20" step="0.2" value="${Number(l.width || 1.2)}"/></div>
          </div>
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>虚线模式 (如 6,3)</label><input type="text" data-lp="dash" value="${escHtml(dashStr)}" placeholder="留空为实线"/></div>
            <div class="gw-sympro-field"><label>不透明度 (%)</label><input type="number" data-lp="opacityPct" min="0" max="100" value="${opVal}"/></div>
          </div>`;
      } else if (l.kind === "hatch_fill") {
        extra = `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>阴影线颜色</label><input type="color" data-lp="color" value="${escHtml(l.color || "#334155")}"/></div>
            <div class="gw-sympro-field"><label>角度 (°)</label><input type="number" data-lp="angle" min="-180" max="180" step="5" value="${Number(l.angle ?? 45)}"/></div>
          </div>
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>线间距 (px)</label><input type="number" data-lp="spacing" min="3" max="40" step="1" value="${Number(l.spacing || 8)}"/></div>
            <div class="gw-sympro-field"><label>线宽 (px)</label><input type="number" data-lp="width" min="0.3" max="8" step="0.2" value="${Number(l.width || 1)}"/></div>
          </div>`;
      } else if (l.kind === "simple_marker") {
        extra = `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>形状</label>
              <select data-lp="shape">
                ${["circle", "square", "triangle", "diamond"].map((sh) => `<option value="${sh}"${l.shape === sh ? " selected" : ""}>${sh}</option>`).join("")}
              </select>
            </div>
            <div class="gw-sympro-field"><label>半径大小 (px)</label><input type="number" data-lp="size" min="2" max="40" step="1" value="${Number(l.size || 10)}"/></div>
          </div>
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>填充颜色</label><input type="color" data-lp="color" value="${escHtml(l.color || "#ef4444")}"/></div>
            <div class="gw-sympro-field"><label>描边颜色</label><input type="color" data-lp="outlineColor" value="${escHtml(l.outlineColor || "#ffffff")}"/></div>
          </div>`;
      } else if (l.kind === "font_marker" || l.kind === "marker_fill") {
        const isFill = l.kind === "marker_fill";
        extra = `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field">
              <label>选择字体库（已安装 / 系统字体）</label>
              <div style="display:flex;gap:5px;min-width:0;">
                <select data-lp="font" style="flex:1;">${buildFontOptionsHtml(l.font)}</select>
                <button type="button" class="gw-sympro-btn" style="height:28px;padding:0 8px;flex-shrink:0;" data-act="upload-ttf" title="导入本地 .ttf/.otf 字体插件">导入字体</button>
              </div>
            </div>
            <div class="gw-sympro-field">
              <label>Unicode 码点（点下方字形自动填入）</label>
              <div style="display:flex;gap:5px;min-width:0;">
                <input type="number" data-lp="unicode" min="32" max="65535" value="${Number(l.unicode || 57344)}" style="flex:1;"/>
                <input type="text" id="gw-se-glyph-search" value="${escHtml(state.glyphFilter)}" placeholder="搜 U+E001 / 名称" style="width:115px;flex-shrink:0;"/>
              </div>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span id="gw-se-glyph-meta" style="font-size:11px;color:var(--gw-subtext,#64748b);">字形加载中…</span>
            <button type="button" class="gw-sympro-btn" style="height:22px;font-size:11px;padding:0 8px;" data-act="quick-img-to-font">从图片/SVG 生成字形 (.ttf)</button>
          </div>
          <div class="gw-sympro-glyph-grid" id="gw-se-glyph-grid"></div>
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>符号颜色</label><input type="color" data-lp="color" value="${escHtml(l.color || "#0f172a")}"/></div>
            <div class="gw-sympro-field"><label>字号 (px)</label><input type="number" data-lp="size" min="8" max="64" value="${Number(l.size || (isFill ? 16 : 24))}"/></div>
          </div>
          ${isFill ? `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>水平间距 X (px)</label><input type="number" data-lp="stepX" min="10" max="80" value="${Number(l.stepX || 28)}"/></div>
            <div class="gw-sympro-field"><label>垂直间距 Y (px)</label><input type="number" data-lp="stepY" min="10" max="80" value="${Number(l.stepY || 22)}"/></div>
          </div>` : `
          <div class="gw-sympro-row">
            <div class="gw-sympro-field"><label>旋转角 (°)</label><input type="number" data-lp="angle" min="-180" max="180" step="5" value="${Number(l.angle || 0)}"/></div>
            <div class="gw-sympro-field"><label>不透明度 (%)</label><input type="number" data-lp="opacityPct" min="0" max="100" value="${opVal}"/></div>
          </div>`}`;
      } else if (l.kind === "picture_marker") {
        extra = `
          <div class="gw-sympro-subbox">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <span style="font-size:12px;font-weight:600;">${l.filename ? `已导入：${escHtml(l.filename)}` : "尚未导入图片 / SVG 符号"}</span>
              <button type="button" class="gw-sympro-btn primary" style="height:26px;" data-act="pick-image">选择图片 / SVG 导入</button>
            </div>
            <div class="gw-sympro-row">
              <div class="gw-sympro-field"><label>符号尺寸 (px)</label><input type="number" data-lp="size" min="8" max="128" value="${Number(l.size || 36)}"/></div>
              <div class="gw-sympro-field"><label>旋转角 (°)</label><input type="number" data-lp="angle" min="-180" max="180" step="5" value="${Number(l.angle || 0)}"/></div>
            </div>
          </div>
          <div class="gw-sympro-subbox">
            <div style="font-size:12px;font-weight:700;color:var(--gw-text,#0f172a);">图片 / SVG 一键转矢量字体 (.ttf) 并入库</div>
            <div style="font-size:11px;color:var(--gw-subtext,#64748b);">自动提取轮廓（含镂空孔洞）编译为标准 TrueType 字体并热安装，支持任意缩放不失真与改色。</div>
            <div class="gw-sympro-row">
              <div class="gw-sympro-field"><label>目标字体库名</label><input type="text" id="gw-se-ttf-family" value="GWCustomSymbols" placeholder="如 GWCustomSymbols"/></div>
              <div class="gw-sympro-field"><label>字形名称</label><input type="text" id="gw-se-ttf-gname" value="${escHtml((l.filename || "自定义图标").replace(/\.[^.]+$/, ""))}" placeholder="便于检索"/></div>
            </div>
            <div class="gw-sympro-row">
              <div class="gw-sympro-field"><label>二值化阈值 (1-254)</label><input type="number" id="gw-se-ttf-thr" min="1" max="254" value="128"/></div>
              <div class="gw-sympro-field" style="justify-content:flex-end;">
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;height:28px;">
                  <input type="checkbox" id="gw-se-ttf-inv" style="width:auto;height:auto;"/> 反色提取（深底浅图）
                </label>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;">
              <button type="button" class="gw-sympro-btn primary" id="gw-se-btn-img2ttf" data-act="convert-img-to-ttf"${l.dataUrl ? "" : " disabled"}>一键转为矢量字体 (.ttf) 并应用</button>
            </div>
          </div>`;
      } else {
        extra = `<div style="font-size:11.5px;color:var(--gw-subtext,#64748b);">当前层类型 (${escHtml(l.kind)}) 为高级原生结构，保存时将完整保留原始 IR 参数。</div>`;
      }
      host.innerHTML = `<div style="font-size:11.5px;font-weight:700;">第 #${state.activeIdx + 1} 层属性 · ${escHtml(l.kind)}</div>${extra}`;
      host.querySelectorAll("[data-lp]").forEach((inp) => {
        const evt = inp.tagName === "SELECT" ? "change" : "input";
        inp.addEventListener(evt, () => {
          const k = inp.dataset.lp;
          if (k === "opacityPct") l.opacity = Math.max(0, Math.min(1, Number(inp.value || 100) / 100));
          else if (k === "dash") l.dash = String(inp.value || "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
          else if (["width", "angle", "spacing", "size", "unicode", "stepX", "stepY"].includes(k)) l[k] = Number(inp.value);
          else l[k] = inp.value;
          if (k === "unicode" && Number.isFinite(l.unicode) && l.unicode >= 32) {
            l.glyph = String.fromCodePoint(l.unicode);
          }
          if (k === "font") {
            mountGlyphGrid(l);
          }
          renderLayersList();
          renderPreview();
        });
      });
      const gs = host.querySelector("#gw-se-glyph-search");
      if (gs) {
        gs.addEventListener("input", () => {
          state.glyphFilter = gs.value;
          mountGlyphGrid(l);
        });
      }
      if (l.kind === "font_marker" || l.kind === "marker_fill") {
        mountGlyphGrid(l);
      }
    }

    function renderLayersList() {
      const list = bd.querySelector("#gw-se-layer-list");
      list.innerHTML = state.layers.map((l, idx) => `
        <div class="gw-sympro-layer-row${idx === state.activeIdx ? " is-active" : ""}" data-lidx="${idx}">
          <span style="width:14px;height:14px;border-radius:3px;border:1px solid #cbd5e1;background:${escHtml(l.color || "transparent")};display:inline-block;flex-shrink:0;"></span>
          <span style="flex:1;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#${idx + 1} ${escHtml(l.kind)}${l.font ? ` (${escHtml(l.font)})` : ""}${l.filename ? ` (${escHtml(l.filename)})` : ""}</span>
          <button type="button" class="gw-sympro-btn" style="height:22px;padding:0 6px;" data-lact="up" data-lidx="${idx}"${idx === 0 ? " disabled" : ""}>↑</button>
          <button type="button" class="gw-sympro-btn" style="height:22px;padding:0 6px;" data-lact="down" data-lidx="${idx}"${idx === state.layers.length - 1 ? " disabled" : ""}>↓</button>
          <button type="button" class="gw-sympro-btn danger" style="height:22px;padding:0 6px;" data-lact="del" data-lidx="${idx}"${state.layers.length <= 1 ? " disabled" : ""}>删</button>
        </div>
      `).join("");
    }

    function pickFileAndRead(accept) {
      return new Promise((resolve) => {
        const fi = document.createElement("input");
        fi.type = "file";
        fi.accept = accept;
        fi.onchange = () => {
          const file = fi.files?.[0];
          if (!file) { resolve(null); return; }
          const fr = new FileReader();
          fr.onload = () => resolve({ file, result: String(fr.result || "") });
          fr.onerror = () => resolve(null);
          fr.readAsDataURL(file);
        };
        fi.click();
      });
    }

    bd.addEventListener("click", async (e) => {
      const lbtn = e.target.closest("[data-lact]");
      if (lbtn) {
        e.stopPropagation();
        const idx = Number(lbtn.dataset.lidx);
        const lact = lbtn.dataset.lact;
        if (lact === "up" && idx > 0) {
          [state.layers[idx - 1], state.layers[idx]] = [state.layers[idx], state.layers[idx - 1]];
          state.activeIdx = idx - 1;
        } else if (lact === "down" && idx < state.layers.length - 1) {
          [state.layers[idx + 1], state.layers[idx]] = [state.layers[idx], state.layers[idx + 1]];
          state.activeIdx = idx + 1;
        } else if (lact === "del" && state.layers.length > 1) {
          state.layers.splice(idx, 1);
          state.activeIdx = Math.max(0, Math.min(state.activeIdx, state.layers.length - 1));
        }
        renderLayersList();
        renderLayerProps();
        renderPreview();
        return;
      }
      const lrow = e.target.closest("[data-lidx]");
      if (lrow && !e.target.closest("button")) {
        state.activeIdx = Number(lrow.dataset.lidx);
        renderLayersList();
        renderLayerProps();
        return;
      }
      const actEl = e.target.closest("[data-act]");
      if (!actEl) return;
      const act = actEl.dataset.act;
      if (act === "close") { bd.remove(); return; }
      if (act === "toggle-bg") { state.darkBg = !state.darkBg; renderPreview(); return; }
      if (act === "add-layer") {
        const kind = bd.querySelector("#gw-se-add-kind").value;
        state.layers.push(defaultLayerForKind(kind));
        state.activeIdx = state.layers.length - 1;
        renderLayersList();
        renderLayerProps();
        renderPreview();
        return;
      }
      if (act === "upload-ttf") {
        const picked = await pickFileAndRead(".ttf,.otf,.woff2,.woff");
        if (!picked) return;
        const b64 = picked.result.includes(",") ? picked.result.split(",", 2)[1] : picked.result;
        const res = await apiJson("/api/symbols/fonts/upload", "POST", { filename: picked.file.name, dataBase64: b64 });
        if (!res?.ok) {
          window.GeoWorkspace?.toast?.(res?.error || "导入字体失败", true);
          return;
        }
        window.GeoWorkspace?.toast?.(`已安装字体「${res.fontName}」`);
        const curL = state.layers[state.activeIdx];
        if (curL) curL.font = res.fontName;
        delete state.glyphCache[res.fontName];
        await loadAvailableFonts();
        renderLayersList();
        renderLayerProps();
        return;
      }
      if (act === "quick-img-to-font") {
        state.layers.push(defaultLayerForKind("picture_marker"));
        state.activeIdx = state.layers.length - 1;
        renderLayersList();
        renderLayerProps();
        renderPreview();
        return;
      }
      if (act === "pick-image") {
        const picked = await pickFileAndRead(".png,.jpg,.jpeg,.webp,.bmp,.svg");
        if (!picked) return;
        const curL = state.layers[state.activeIdx];
        if (curL && curL.kind === "picture_marker") {
          curL.dataUrl = picked.result;
          curL.filename = picked.file.name;
          renderLayersList();
          renderLayerProps();
          renderPreview();
        }
        return;
      }
      if (act === "convert-img-to-ttf") {
        const curL = state.layers[state.activeIdx];
        if (!curL || !curL.dataUrl) {
          window.GeoWorkspace?.toast?.("请先导入图片或 SVG 文件", true);
          return;
        }
        const btn = bd.querySelector("#gw-se-btn-img2ttf");
        const fam = (bd.querySelector("#gw-se-ttf-family")?.value || "GWCustomSymbols").trim();
        const gname = (bd.querySelector("#gw-se-ttf-gname")?.value || curL.filename || "icon").trim();
        const thr = Number(bd.querySelector("#gw-se-ttf-thr")?.value || 128);
        const inv = Boolean(bd.querySelector("#gw-se-ttf-inv")?.checked);
        if (btn) { btn.disabled = true; btn.textContent = "矢量化编译中…"; }
        try {
          const res = await apiJson("/api/symbols/image-to-font", "POST", {
            dataUrl: curL.dataUrl,
            filename: curL.filename || "icon.png",
            fontFamily: fam,
            glyphName: gname,
            threshold: thr,
            invert: inv,
          });
          if (!res?.ok) {
            window.GeoWorkspace?.toast?.(res?.error || "图片转矢量字体失败", true);
            return;
          }
          await ensureFontFaceLoaded(res.fontName, res.url);
          delete state.glyphCache[res.fontName];
          const targetKind = state.symbol_type === "fill" ? "marker_fill" : "font_marker";
          state.layers[state.activeIdx] = {
            kind: targetKind,
            font: res.fontName,
            unicode: res.unicode,
            glyph: String.fromCodePoint(res.unicode),
            size: targetKind === "marker_fill" ? 18 : 26,
            stepX: 28,
            stepY: 22,
            angle: Number(curL.angle || 0),
            color: "#0f172a",
            opacity: Number.isFinite(curL.opacity) ? curL.opacity : 1,
          };
          await loadAvailableFonts();
          renderLayersList();
          renderLayerProps();
          renderPreview();
          window.GeoWorkspace?.toast?.(`已生成矢量字体「${res.fontName}」${res.hex}（共 ${res.contourCount} 条轮廓）并热安装`);
        } catch (err) {
          window.GeoWorkspace?.toast?.("图片转字体失败：" + (err.message || err), true);
        } finally {
          if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "一键转为矢量字体 (.ttf) 并应用"; }
        }
        return;
      }
      if (act === "save") {
        const name = bd.querySelector("#gw-se-name").value.trim();
        if (!name) { window.GeoWorkspace?.toast?.("请填写符号名称", true); return; }
        const btn = bd.querySelector("#gw-se-save");
        btn.disabled = true;
        btn.textContent = "保存中…";
        try {
          const payload = {
            id: state.id || undefined,
            library_id: state.library_id || "lib-user-custom",
            name,
            code: bd.querySelector("#gw-se-code").value.trim(),
            category: bd.querySelector("#gw-se-cat").value.trim() || "自定义",
            tags: bd.querySelector("#gw-se-tags").value.trim(),
            symbol_type: bd.querySelector("#gw-se-type").value,
            ir: { type: bd.querySelector("#gw-se-type").value, layers: state.layers, engine: "gw-editor" },
          };
          const res = await apiJson("/api/symbols/upsert", "POST", payload);
          if (!res?.ok) {
            window.GeoWorkspace?.toast?.(res?.error || "保存符号失败", true);
          } else {
            window.GeoWorkspace?.toast?.(`已保存符号「${name}」`);
            bd.remove();
            if (typeof opts.onSaved === "function") await opts.onSaved(res);
          }
        } catch (err) {
          window.GeoWorkspace?.toast?.("保存符号失败：" + (err.message || err), true);
        } finally {
          if (btn.isConnected) { btn.disabled = false; btn.textContent = "保存到符号库"; }
        }
      }
    });

    bd.querySelector("#gw-se-type").addEventListener("change", (e) => {
      state.symbol_type = e.target.value;
      renderPreview();
    });

    loadAvailableFonts();
    renderLayersList();
    renderLayerProps();
    renderPreview();
  }

  async function deleteSymbol(symbolObj, opts = {}) {
    if (!symbolObj?.id) return false;
    ensureEditorStyles(); const ok = await new Promise((resolve) => { const bd = document.createElement("div"); bd.className = "gw-sympro-backdrop"; bd.id = "gw-symbol-delete-confirm"; bd.innerHTML = `<section class="gw-sympro-dlg" style="width:min(420px,90vw);" role="dialog" aria-modal="true" aria-label="确认删除符号"><header class="gw-sympro-hd"><div><h3>确认删除符号</h3></div><button type="button" class="gw-sympro-btn" data-dact="cancel">✕</button></header><div class="gw-sympro-body" style="font-size:13px;line-height:1.6;">确认从符号库永久删除「<strong>${escHtml(symbolObj.name || symbolObj.id)}</strong>」？此操作不可撤销。</div><footer class="gw-sympro-ft"><button type="button" class="gw-sympro-btn" data-dact="cancel">取消</button><button type="button" class="gw-sympro-btn danger" data-dact="ok">确认删除</button></footer></section>`; document.body.appendChild(bd); bd.addEventListener("click", (e) => { const a = e.target.closest("[data-dact]")?.dataset?.dact; if (!a) return; bd.remove(); resolve(a === "ok"); }); });
    if (!ok) return false;
    try {
      const res = await apiJson("/api/symbols/delete", "POST", { id: symbolObj.id });
      if (!res?.ok) {
        window.GeoWorkspace?.toast?.(res?.error || "删除符号失败", true);
        return false;
      }
      window.GeoWorkspace?.toast?.(`已删除符号「${symbolObj.name || symbolObj.id}」`);
      if (typeof opts.onDeleted === "function") await opts.onDeleted(res);
      return true;
    } catch (err) {
      window.GeoWorkspace?.toast?.("删除符号失败：" + (err.message || err), true);
      return false;
    }
  }

  function saveLayerToLibrary(layer, opts = {}) {
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先选择一个矢量图层", true);
      return;
    }
    const symType = layer.kind === "line" ? "line" : (layer.kind === "point" ? "marker" : "fill");
    const ir = layer.symbolIR?.layers?.length
      ? JSON.parse(JSON.stringify(layer.symbolIR))
      : {
          type: symType,
          layers: symType === "fill"
            ? [
                { kind: "simple_fill", color: layer.color || "#93c5fd", opacity: Number.isFinite(layer.opacity) ? layer.opacity : 0.8 },
                { kind: "simple_line", color: layer.strokeColor || "#334155", width: Number(layer.weight || 1), opacity: 1, dash: [] },
              ]
            : symType === "line"
              ? [{ kind: "simple_line", color: layer.color || "#2563eb", width: Number(layer.weight || 1.6), opacity: Number.isFinite(layer.opacity) ? layer.opacity : 1, dash: [] }]
              : [{ kind: "simple_marker", shape: "circle", color: layer.color || "#ef4444", size: Number(layer.radius || 8), outlineColor: "#ffffff", outlineWidth: 1.2, opacity: 1 }],
        };
    openEditor({
      name: `${layer.name || "图层"} 符号`,
      code: "",
      category: "图层提取",
      tags: layer.name || "",
      symbol_type: symType,
      ir,
    }, { asCopy: true, ...opts });
  }

  async function openSyncToSchemeModal(layer) {
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先选择一个矢量图层", true);
      return;
    }
    const cat = layer.categorized;
    if (!cat || !Array.isArray(cat.items) || !cat.items.length) {
      window.GeoWorkspace?.toast?.("当前图层尚未配置唯一值分类，无法回写到配图方案", true);
      return;
    }
    ensureEditorStyles();
    let schemes = [];
    try {
      const res = await apiJson("/api/symbols/schemes", "GET");
      schemes = res?.schemes || [];
    } catch (_) {}
    if (!schemes.length) {
      window.GeoWorkspace?.toast?.("未找到可用的配图方案", true);
      return;
    }
    const bd = document.createElement("div");
    bd.className = "gw-sympro-backdrop";
    bd.id = "gw-sync-scheme-modal";
    bd.innerHTML = `
      <section class="gw-sympro-dlg" style="width:min(520px,92vw);" role="dialog" aria-modal="true" aria-label="回写图层分类到配图方案">
        <header class="gw-sympro-hd">
          <div>
            <h3>回写到配图方案</h3>
            <small>将图层「${escHtml(layer.name)}」的 ${cat.items.length} 条唯一值分类（字段：${escHtml(cat.field)}）批量写入配图规则方案</small>
          </div>
          <button type="button" class="gw-sympro-btn" data-act="close">✕</button>
        </header>
        <div class="gw-sympro-body">
          <div class="gw-sympro-field">
            <label>目标配图方案</label>
            <select id="gw-ss-scheme">
              ${schemes.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)} (${s.rule_count ?? 0} 条规则)</option>`).join("")}
            </select>
          </div>
          <div style="font-size:12px;color:var(--gw-subtext,#64748b);line-height:1.6;">
            系统将按字段 <strong>${escHtml(cat.field)}</strong> 的唯一值，把每个分类当前的符号样式（颜色 / 符号 IR）同步更新或新增到所选方案中，后续一键自动配图将直接生效。
          </div>
        </div>
        <footer class="gw-sympro-ft">
          <button type="button" class="gw-sympro-btn" data-act="close">取消</button>
          <button type="button" class="gw-sympro-btn primary" id="gw-ss-confirm" data-act="confirm">确认回写 (${cat.items.length} 类)</button>
        </footer>
      </section>
    `;
    document.body.appendChild(bd);
    bd.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset?.act;
      if (act === "close") { bd.remove(); return; }
      if (act === "confirm") {
        const btn = bd.querySelector("#gw-ss-confirm");
        const schemeId = bd.querySelector("#gw-ss-scheme").value;
        btn.disabled = true;
        btn.textContent = "回写中…";
        try {
          const items = cat.items.map((it) => {
            const val = String(it.value ?? "");
            return {
              value: val,
              label: it.label || val,
              color: it.color || layer.color || "#64748b",
              symbol_ir: layer.categorizedSymbols?.[val] || null,
            };
          });
          const res = await apiJson("/api/symbols/schemes/sync-from-layer", "POST", {
            scheme_id: schemeId,
            field: cat.field,
            geom_type: layer.kind || "polygon",
            fc_code: layer.sourceLayer || layer.name || "",
            items,
          });
          if (!res?.ok) {
            window.GeoWorkspace?.toast?.(res?.error || "回写方案失败", true);
          } else {
            window.GeoWorkspace?.toast?.(`已回写方案：更新 ${res.updated} 条，新增 ${res.inserted} 条规则`);
            bd.remove();
          }
        } catch (err) {
          window.GeoWorkspace?.toast?.("回写方案失败：" + (err.message || err), true);
        } finally {
          if (btn.isConnected) { btn.disabled = false; btn.textContent = `确认回写 (${cat.items.length} 类)`; }
        }
      }
    });
  }

  function openRuleBasedModal(layer) {
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先选择一个矢量图层", true);
      return;
    }
    ensureEditorStyles();
    let enabled = layer.ruleBased ? Boolean(layer.ruleBased.enabled) : true;
    let rules = Array.isArray(layer.ruleBased?.rules) && layer.ruleBased.rules.length
      ? layer.ruleBased.rules.map((r) => ({ ...r }))
      : PRESET_THIRD_SURVEY_AREA.map((r) => ({ ...r }));

    const bd = document.createElement("div");
    bd.className = "gw-sympro-backdrop";
    bd.id = "gw-rule-based-modal";
    bd.innerHTML = `
      <section class="gw-sympro-dlg" style="width:min(980px,95vw);" role="dialog" aria-modal="true" aria-label="基于规则与比例尺分级渲染">
        <header class="gw-sympro-hd">
          <div>
            <h3>基于规则与比例尺分级渲染 · ${escHtml(layer.name)}</h3>
            <small>支持多字段组合条件（=、!=、&gt;=、&lt;、IN、LIKE、AND/OR/NOT、ELSE）与比例尺区间，实时同步地图、布局图例与 600 DPI 导出</small>
          </div>
          <button type="button" class="gw-sympro-btn" data-act="close">✕</button>
        </header>
        <div class="gw-sympro-body">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;cursor:pointer;">
              <input type="checkbox" id="gw-rb-enabled"${enabled ? " checked" : ""}/> 启用基于规则渲染（优先于单符号/唯一值）
            </label>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="gw-sympro-btn" data-act="preset-area">载入三调面积分级示例 (≥2500㎡ / &lt;2500㎡)</button>
              <button type="button" class="gw-sympro-btn primary" data-act="add-rule">+ 添加规则</button>
            </div>
          </div>
          <div style="border:1px solid var(--gw-border,#e2e8f0);border-radius:8px;overflow:auto;max-height:420px;">
            <table class="gw-sympro-table">
              <thead>
                <tr>
                  <th style="width:36px;">启用</th>
                  <th style="width:140px;">图例标签</th>
                  <th>过滤表达式 (SQL 风格)</th>
                  <th style="width:52px;">语法</th>
                  <th style="width:76px;">最小比例尺</th>
                  <th style="width:76px;">最大比例尺</th>
                  <th style="width:48px;">填充</th>
                  <th style="width:48px;">描边</th>
                  <th style="width:94px;">排序/操作</th>
                </tr>
              </thead>
              <tbody id="gw-rb-tbody"></tbody>
            </table>
          </div>
          <div style="font-size:11.5px;color:var(--gw-subtext,#64748b);">
            表达式示例：<code>DLBM = '0101' AND TBDLMJ &gt;= 2500</code> · <code>DLBM IN ('0301','0302')</code> · <code>DLMC LIKE '%林地%'</code> · <code>ELSE</code>（兜底规则）；比例尺填 0 表示不限制（如最大比例尺填 15000 表示仅在 1:15000 及更精细比例尺显示）。
          </div>
        </div>
        <footer class="gw-sympro-ft">
          <button type="button" class="gw-sympro-btn" data-act="close">取消</button>
          <button type="button" class="gw-sympro-btn primary" data-act="apply">应用规则到当前图层</button>
        </footer>
      </section>
    `;
    document.body.appendChild(bd);

    function renderRows() {
      const tb = bd.querySelector("#gw-rb-tbody");
      tb.innerHTML = rules.map((r, idx) => {
        const chk = validateExpr(r.expr);
        return `
          <tr data-ridx="${idx}">
            <td><input type="checkbox" data-rf="enabled"${r.enabled !== false ? " checked" : ""}/></td>
            <td><input type="text" data-rf="label" value="${escHtml(r.label || "")}"/></td>
            <td><input type="text" data-rf="expr" value="${escHtml(r.expr || "")}" style="font-family:Consolas,monospace;"/></td>
            <td class="${chk.ok ? "gw-sympro-badge-ok" : "gw-sympro-badge-err"}" title="${escHtml(chk.error || "表达式语法正确")}">${chk.ok ? "✓" : "✗"}</td>
            <td><input type="number" data-rf="minScale" min="0" step="1000" value="${Number(r.minScale || 0)}"/></td>
            <td><input type="number" data-rf="maxScale" min="0" step="1000" value="${Number(r.maxScale || 0)}"/></td>
            <td><input type="color" data-rf="color" value="${escHtml(r.color || "#93c5fd")}" style="width:36px;height:24px;padding:1px;"/></td>
            <td><input type="color" data-rf="strokeColor" value="${escHtml(r.strokeColor || "#475569")}" style="width:36px;height:24px;padding:1px;"/></td>
            <td>
              <div style="display:flex;gap:3px;">
                <button type="button" class="gw-sympro-btn" style="height:22px;padding:0 5px;" data-ract="up" data-ridx="${idx}"${idx === 0 ? " disabled" : ""}>↑</button>
                <button type="button" class="gw-sympro-btn" style="height:22px;padding:0 5px;" data-ract="down" data-ridx="${idx}"${idx === rules.length - 1 ? " disabled" : ""}>↓</button>
                <button type="button" class="gw-sympro-btn danger" style="height:22px;padding:0 5px;" data-ract="del" data-ridx="${idx}">删</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");
    }

    bd.addEventListener("input", (e) => {
      const row = e.target.closest("tr[data-ridx]");
      if (!row) return;
      const idx = Number(row.dataset.ridx);
      const rf = e.target.dataset.rf;
      if (!rf || !rules[idx]) return;
      if (rf === "enabled") rules[idx].enabled = e.target.checked;
      else if (rf === "minScale" || rf === "maxScale") rules[idx][rf] = Math.max(0, Number(e.target.value) || 0);
      else rules[idx][rf] = e.target.value;
      if (rf === "expr") {
        const chk = validateExpr(rules[idx].expr);
        const badge = row.children[3];
        if (badge) {
          badge.className = chk.ok ? "gw-sympro-badge-ok" : "gw-sympro-badge-err";
          badge.textContent = chk.ok ? "✓" : "✗";
          badge.title = chk.error || "表达式语法正确";
        }
      }
    });

    bd.addEventListener("click", async (e) => {
      const ract = e.target.closest("[data-ract]")?.dataset?.ract;
      if (ract) {
        const idx = Number(e.target.closest("[data-ract]").dataset.ridx);
        if (ract === "up" && idx > 0) [rules[idx - 1], rules[idx]] = [rules[idx], rules[idx - 1]];
        else if (ract === "down" && idx < rules.length - 1) [rules[idx + 1], rules[idx]] = [rules[idx], rules[idx + 1]];
        else if (ract === "del") rules.splice(idx, 1);
        renderRows();
        return;
      }
      const act = e.target.closest("[data-act]")?.dataset?.act;
      if (!act) return;
      if (act === "close") { bd.remove(); return; }
      if (act === "preset-area") {
        rules = PRESET_THIRD_SURVEY_AREA.map((r) => ({ ...r }));
        renderRows();
        window.GeoWorkspace?.toast?.("已载入三调面积分级示例（9 条规则）");
        return;
      }
      if (act === "add-rule") {
        rules.push({
          id: "r" + Date.now(),
          enabled: true,
          label: `规则 ${rules.length + 1}`,
          expr: "DLBM = '0101'",
          color: "#a7f3d0",
          strokeColor: "#047857",
          minScale: 0,
          maxScale: 0,
        });
        renderRows();
        return;
      }
      if (act === "apply") {
        const isEn = bd.querySelector("#gw-rb-enabled").checked;
        if (isEn) {
          for (const r of rules) {
            if (r.enabled === false) continue;
            const chk = validateExpr(r.expr);
            if (!chk.ok) {
              window.GeoWorkspace?.toast?.(`规则「${r.label || r.expr}」语法错误：${chk.error}`, true);
              return;
            }
          }
        }
        await applyRuleBasedToLayer(layer, rules, isEn);
        window.GeoWorkspace?.toast?.(isEn ? `已对「${layer.name}」应用 ${rules.filter((r) => r.enabled !== false).length} 条规则渲染` : `已关闭「${layer.name}」基于规则渲染`);
        bd.remove();
      }
    });

    renderRows();
  }

  window.GWSymbolEditor = Object.freeze({
    openEditor,
    deleteSymbol,
    saveLayerToLibrary,
    openSyncToSchemeModal,
    openRuleBasedModal,
  });
})();

