/* ZEROGIS B07: renderer algorithms; no QGIS/UI dependency, no eval or unsafe expressions. */
(()=>{
"use strict";
const COLORS=["#3d89bf","#55b49d","#c6b657","#e39b55","#c66371","#956dc3","#526fb4","#6dae68"];
const RE_MOD=/^#[0-9a-fA-F]{6}$/;
const safeColor=(s)=>{if(typeof s!=="string"||!RE_MOD.test(s))throw Error("颜色必须为6位十六进制");return s.toLowerCase();};
const safeField=s=>{
 if(typeof s!=="string"||s.length<1||s.length>128||s.trim()!==s||/[\u0000-\u001f\u007f]/.test(s))throw Error("字段名称无效");
 return s;
};
const safeNumber=(n,low=-1e15,high=1e15)=>{
 if(typeof n!=="number"||!Number.isFinite(n)||n<low||n>high)throw Error("非有限或越界数值");
 return n;
};
function percentile(sorted,q){
 if(!sorted.length)throw Error("没有有效数值样本");
 const x=(sorted.length-1)*q,i=Math.floor(x),f=x-i;
 return sorted[i]+(sorted[Math.min(i+1,sorted.length-1)]-sorted[i])*f;
}
function naturalBreaks(sorted,k){
 // Fisher-Jenks dynamic programming. Maximum 512 numeric samples and 7 groups.
 const n=sorted.length;
 if(n<k)throw Error("有效样本少于分组数量");
 const v=new Float64Array((n+1)*(k+1)).fill(Infinity);
 const prev=new Int32Array((n+1)*(k+1));
 const stride=k+1;
 v[0]=0;
 const sums=[0],squares=[0];
 for(const x of sorted){sums.push(sums.at(-1)+x);squares.push(squares.at(-1)+x*x);}
 for(let g=1;g<=k;g++){
  for(let i=g;i<=n;i++){
   for(let j=g-1;j<i;j++){
    const count=i-j,ss=sums[i]-sums[j],sq=squares[i]-squares[j];
    const variance=Math.max(0,sq-ss*ss/count);
    const error=v[j*stride+g-1]+variance;
    if(error<v[i*stride+g]){v[i*stride+g]=error;prev[i*stride+g]=j;}
   }
  }
 }
 const cuts=[];let i=n;
 for(let g=k;g>1;g--){
  const j=prev[i*stride+g];
  cuts.push(sorted[j]);i=j;
 }
 return cuts.reverse();
}
function makeBreaks(sample,method="equal",classes=5,manual=null){
 if(!["equal","quantile","jenks","manual"].includes(method))throw Error("未知分级方法");
 if(!Number.isInteger(classes)||classes<2||classes>7)throw Error("分级级数必须为2～7");
 const sorted=sample.filter(x=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=1e15).sort((a,b)=>a-b);
 if(!sorted.length)throw Error("当前数值字段没有有效样本");
 const low=sorted[0],high=sorted.at(-1);
 if(low===high)throw Error("数值样本全部相同，无法分级");
 let cuts;
 if(method==="manual"){
  if(!Array.isArray(manual)||manual.length!==classes-1)throw Error("自定义分段数量不匹配");
  cuts=manual.map(v=>safeNumber(v));
 }else if(method==="equal"){
  cuts=Array.from({length:classes-1},(_,i)=>low+(high-low)*(i+1)/classes);
 }else if(method==="quantile"){
  cuts=Array.from({length:classes-1},(_,i)=>percentile(sorted,(i+1)/classes));
 }else cuts=naturalBreaks(sorted,classes);
 if(cuts.some((v,i)=>!Number.isFinite(v)||(i>0&&v<=cuts[i-1])))throw Error("断点重复或没有递增；请减少级数");
 return {low,high,cuts};
}
function normalizeAdvanced(config,kind="polygon"){
 if(!config||typeof config!=="object"||Array.isArray(config))throw Error("分级配置无效");
 const mode=config.mode;
 if(!["graduatedColor","graduatedSymbol","proportionalSymbol","rules"].includes(mode))throw Error("渲染模式无效");
 const field=safeField(config.field);
 if(mode==="graduatedSymbol"&&kind==="polygon")throw Error("分级符号仅支持点和线");
 if(mode==="proportionalSymbol"&&kind!=="point")throw Error("比例符号仅支持点图层");
 const fallback=safeColor(config.fallback||"#8b9eac");
 if(mode==="rules"){
  if(typeof config.numeric!=="boolean"||!Array.isArray(config.rules)||!config.rules.length||config.rules.length>12)
   throw Error("规则数目无效");
  const numeric=config.numeric,seen=new Set(),rules=config.rules.map(x=>{
   if(!x||typeof x!=="object"||Array.isArray(x))throw Error("规则无效");
   const op=x.op;
   if(!["==","!=","<","<=",">",">="].includes(op)||(!numeric&&op!=="=="))throw Error("规则运算符不支持");
   const value=numeric?safeNumber(x.value):String(x.value);
   if(!numeric&&(value.length>128||/[\u0000-\u001f]/.test(value)))throw Error("规则值无效");
   const color=safeColor(x.color),key=op+":"+value;
   if(seen.has(key))throw Error("重复规则");
   seen.add(key);return {op,value,color};
  });
  return {mode,field,numeric,rules,fallback};
 }
 if(mode==="proportionalSymbol"){
  const low=safeNumber(config.min),high=safeNumber(config.max);
  if(high<=low)throw Error("最大值必须高于最小值");
  const minSize=safeNumber(config.minSize,1,30),maxSize=safeNumber(config.maxSize,1,30);
  if(maxSize<=minSize)throw Error("符号最大尺寸必须大于最小尺寸");
  return {mode,field,min:low,max:high,minSize,maxSize,fallback};
 }
 const method=config.method;
 if(!["equal","quantile","jenks","manual"].includes(method))throw Error("分级方式无效");
 if(!Array.isArray(config.cuts)||config.cuts.length<1||config.cuts.length>6)throw Error("分级断点数量无效");
 const cuts=config.cuts.map(v=>safeNumber(v));
 if(cuts.some((v,i)=>i>0&&v<=cuts[i-1]))throw Error("断点必须严格递增");
 const length=cuts.length+1;
 if(mode==="graduatedColor"){
  if(!Array.isArray(config.colors)||config.colors.length!==length)throw Error("颜色与级数不匹配");
  return {mode,field,method,cuts,colors:config.colors.map(safeColor),fallback};
 }
 if(!Array.isArray(config.sizes)||config.sizes.length!==length)throw Error("符号大小与级数不匹配");
 const sizes=config.sizes.map(v=>safeNumber(v,.25,30));
 return {mode,field,method,cuts,sizes,fallback};
}
function numericFieldExpression(field,native){return ["to-number",["get",native?"__gw_numeric":field]];}
function classifyExpression(config,native=false,kind="polygon",defaultColor="#4f9ed9"){
 const c=normalizeAdvanced(config,kind);
 const key=native?(c.numeric===false?"__gw_category":"__gw_numeric"):c.field;
 const numeric=c.mode!=="rules"||c.numeric===true;
 const exists=numeric?["all",["has",key],["==",["typeof",["get",key]],"number"]]:["has",key];
 const input=numericFieldExpression(c.field,native);
 if(c.mode==="graduatedColor"){
  const steps=["step",input,c.colors[0]];
  c.cuts.forEach((breakpoint,i)=>steps.push(breakpoint,c.colors[i+1]));
  return {color:["case",exists,steps,c.fallback]};
 }
 if(c.mode==="graduatedSymbol"){
  const steps=["step",input,c.sizes[0]];
  c.cuts.forEach((breakpoint,i)=>steps.push(breakpoint,c.sizes[i+1]));
  return kind==="line"?{weight:["case",exists,steps,2]}:{radius:["case",exists,steps,5]};
 }
 if(c.mode==="proportionalSymbol"){
  return {radius:["case",exists,["interpolate",["linear"],input,c.min,c.minSize,c.max,c.maxSize],5]};
 }
 const expression=["case"];
 for(const rule of c.rules){
  const prop=c.numeric?input:["to-string",["get",key]];
  const condition=[rule.op,prop,rule.value];
  expression.push(condition,rule.color);
 }
 expression.push(c.fallback);
 // Missing native attributes must always use fallback, including rules for "".
 return {color:["case",exists,expression,c.fallback]};
}
function numericValues(layer,field){
 safeField(field);
 if(!Array.isArray(layer?.features))return {values:[],examined:0,partial:false};
 const values=[];const len=Math.min(layer.features.length,2048);
 for(let i=0;i<len;i++){
  const v=Number(layer.features[i]?.properties?.[field]);
  if(layer.features[i]?.properties?.[field]===null||layer.features[i]?.properties?.[field]==="")continue;
  if(Number.isFinite(v)&&Math.abs(v)<=1e15&&values.length<512&&values.length%1===0)values.push(v);
 }
 return {values,examined:len,partial:layer.features.length>len};
}
async function numericProfile(layer,field){
 safeField(field);
 if(!layer?.nativeMvt)return numericValues(layer,field);
 const token=layer.nativeRegistration?.id;
 if(!token||typeof window.GWSystem?.api!=="function")throw Error("未注册的原生矢量图层");
 const response=await window.GWSystem.api("/api/gis-v2/numeric-profile",{
  method:"POST",data:{token,field}});
 if(response?.sampleOnly!==true||!Array.isArray(response.values)||response.values.length>512)
  throw Error("源数值抽样响应无效");
 return {values:response.values.filter(Number.isFinite),examined:response.examined,partial:true,min:response.min,max:response.max};
}
function supported(l){return l&&["point","line","polygon"].includes(l.kind);}
function apply(layer,geo){
 if(!layer?.advanced||!geo||typeof geo.setStyle!=="function")return false;
 const native=!!layer.nativeMvt;
 const c=normalizeAdvanced(layer.advanced,layer.kind);
 const linked=!native||layer.nativeRegistration?.styleField===c.field;
 if(!linked)return false;
 const compiled=classifyExpression(c,native,layer.kind);
 const op=Number.isFinite(Number(layer.opacity))?Math.max(0,Math.min(1,Number(layer.opacity))):.2;
 const other={color:layer.color,fillColor:layer.color,fillOpacity:op,
  opacity:layer.kind==="line"?op:.95,weight:layer.weight,radius:layer.radius};
 if(compiled.color)other.color=other.fillColor=compiled.color;
 if(compiled.weight)other.weight=compiled.weight;
 if(compiled.radius)other.radius=compiled.radius;
 geo.setStyle(other);
 return true;
}
function legend(layer){
 if(!layer?.advanced)return "";
 const c=normalizeAdvanced(layer.advanced,layer.kind);
 const esc=s=>String(s).replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
 let html="";
 if(c.mode==="rules"){
  for(const r of c.rules)html+='<div class="legend-row"><span class="legend-chip" style="--color:'+r.color+'"></span>'+
    esc(c.field)+" "+esc(r.op)+" "+esc(r.value)+"</div>";
 }else if(c.mode==="proportionalSymbol"){
  html='<div class="legend-row">'+esc(c.field)+": "+c.min+"～"+c.max+
    "，尺寸 "+c.minSize+"～"+c.maxSize+" px</div>";
 }else{
  for(let i=0;i<c.cuts.length+1;i++){
   const color=c.mode==="graduatedColor"?c.colors[i]:layer.color;
   html+='<div class="legend-row"><span class="legend-chip" style="--color:'+esc(color)+'"></span>'+
    esc(c.field)+" "+(i===0?"< "+c.cuts[0]:i===c.cuts.length?"≥ "+c.cuts.at(-1):"≥ "+c.cuts[i-1]+" 且 < "+c.cuts[i])+
    (c.mode==="graduatedSymbol"?" · "+c.sizes[i]+" px":"")+"</div>";
  }
 }
 return html;
}
function normalizedForSave(layer){return layer?.advanced?normalizeAdvanced(layer.advanced,layer.kind):null;}
window.GWStyle07Core=Object.freeze({COLORS,safeColor,safeField,makeBreaks,normalizeAdvanced,
 classifyExpression,numericValues,numericProfile,supported,apply,legend,normalizedForSave});
})();
