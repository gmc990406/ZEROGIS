/* B07 XML style interoperability (safe, deliberately limited QGIS QML/OGC SLD).
 * Only one simple renderer and one marker/line/fill symbol. No DTD, external
 * resources, expressions, URLs, effects, arbitrary SVG, or executable XML. */
(()=>{"use strict";
const MARKERS=new Set(["circle","square","diamond","cross","triangle"]);
const DASH={solid:"solid",dash:"dash",dot:"dot",dashdot:"dashdot",dash_dot:"dashdot","dash dot":"dashdot",
 "dash-dot":"dashdot"};
const FILL={solid:"solid",b_diagonal:"diagonal",f_diagonal:"diagonal",cross:"crosshatch",
 dense5:"dots",dots:"dots",diagonal:"diagonal",crosshatch:"crosshatch"};
const KINDS=new Set(["point","line","polygon"]),HEX=/^#[a-f0-9]{6}$/i;
function kind(value){if(!KINDS.has(value))throw Error("不支持的符号几何类型");return value;}
function xmlRoot(text){
 if(typeof text!=="string"||text.length<10||text.length>65536||/<!\s*(doctype|entity)|<\s*\?(?!xml\b)/i.test(text))
  throw Error("XML文件过大或包含不允许的实体/文档定义");
 if(typeof DOMParser!=="function")throw Error("当前浏览器无法读取XML");
 const doc=new DOMParser().parseFromString(text,"application/xml");
 if(doc.getElementsByTagName("parsererror").length||doc.querySelector("parsererror"))
  throw Error("XML结构不正确");
 const nodes=doc.getElementsByTagName("*");
 if(nodes.length>3000)throw Error("XML符号层过多");
 for(const n of nodes){
  if(/^(script|foreignObject|image|svg|ExternalGraphic|OnlineResource|function)$/i.test(n.localName))
   throw Error("外部资源、函数和嵌入对象不允许导入");
  for(const attr of n.attributes||[]){
   if(attr.name==="xmlns"||attr.prefix==="xmlns")continue;
   if(/^(href|src|schemaLocation)$/i.test(attr.localName)||
      /(?:https?:|file:|data:|javascript:)/i.test(attr.value))
    throw Error("XML中包含外部链接或资源");
  }
 }
 return doc.documentElement;
}
function all(node,name){return [...node.getElementsByTagName("*")].filter(n=>n.localName===name);}
function first(node,name){return all(node,name)[0]||null;}
function attr(node,name,defaultValue=""){return node?.getAttribute(name)??defaultValue;}
function num(text,low,high,defaultValue){
 if(text==null||String(text).trim()==="")return defaultValue;
 const n=Number(text);
 if(!Number.isFinite(n)||n<low||n>high)throw Error("样式数值或单位越界");
 return n;
}
function alphaColor(text){
 const s=String(text??"").trim();
 if(HEX.test(s))return {color:s.toLowerCase(),alpha:1};
 const m=s.match(/^(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})(?:,\s*(\d{1,3}))?$/);
 if(!m)throw Error("不支持的样式颜色："+s.slice(0,24));
 const arr=m.slice(1,4).map(Number),a=m[4]===undefined?255:Number(m[4]);
 if([...arr,a].some(n=>n<0||n>255))throw Error("颜色通道越界");
 return {color:"#"+arr.map(n=>n.toString(16).padStart(2,"0")).join(""),alpha:a/255};
}
function cssMap(node){
 const result={};
 for(const n of [...all(node,"CssParameter"),...all(node,"SvgParameter")]){
  const name=attr(n,"name");if(name&&!(name in result))result[name]=n.textContent?.trim()||"";
 }
 return result;
}
function optMap(node){
 const result={};
 for(const n of [...all(node,"Option"),...all(node,"prop")]){
  const name=attr(n,"name")||attr(n,"k");if(!name)continue;
  const value=attr(n,"value")||attr(n,"v");
  if(value!=="")result[name]=value;
 }
 return result;
}
function defaultPreset(type){
 kind(type);
 return {schema:"zerogis.symbol-preset",version:1,color:"#4f9ed9",opacity:.7,
  radius:5.5,weight:1.4,decoration:{
   marker:"circle",dash:"solid",pattern:"solid",strokeColor:"#ffffff",strokeWidth:1}};
}
function resultPreset(base,color){
 const c=alphaColor(color);base.color=c.color;base.opacity=c.alpha;return base;
}
function qmlSymbol(symbol,type){
 const symType=attr(symbol,"type"),target=kind(type);
 if(symType!==({point:"marker",line:"line",polygon:"fill"})[target])
  throw Error("QML 符号类型与目标图层不符");
 const layers=all(symbol,"layer");
 if(layers.length!==1)throw Error("当前仅支持一层 QML 简单符号");
 const layer=layers[0],className=attr(layer,"class");
 if(className!==({point:"SimpleMarker",line:"SimpleLine",polygon:"SimpleFill"})[target])
  throw Error("暂不支持 QML 复合符号或外部符号层");
 if(all(symbol,"data_defined_properties").length||all(symbol,"effect").length||
    all(symbol,"symbollevels").length||all(layer,"data_defined_properties").length||
    all(layer,"effect").length)
  throw Error("QML 数据定义样式或特效无法无损导入");
 const m=optMap(layer),p=defaultPreset(target);
 const groupOpacity=num(attr(symbol,"alpha"),0,1,1);
 const fill=target==="line"?(m.line_color||m.color):m.color;
 if(fill)resultPreset(p,fill);
 if(target==="point"){
  const shape=String(m.name||"circle").toLowerCase();
  if(!MARKERS.has(shape))throw Error("未支持的 QML 点形状");
  p.decoration.marker=shape;
  p.radius=num(m.size,0.25,30,3)*96/25.4/2;
  if(p.radius>30)throw Error("QML 点大小超出可视范围");
  if(m.outline_color)p.decoration.strokeColor=alphaColor(m.outline_color).color;
  p.decoration.strokeWidth=num(m.outline_width,0,2,0.3)*96/25.4;
 }else if(target==="line"){
  p.weight=num(m.line_width,0.05,4,0.45)*96/25.4;
  p.decoration.dash=DASH[String(m.line_style||"solid").toLowerCase()];
  if(!p.decoration.dash)throw Error("未支持的 QML 线型");
 }else{
  p.decoration.pattern=FILL[String(m.style||"solid").toLowerCase()];
  if(!p.decoration.pattern)throw Error("未支持的 QML 填充纹理");
  if(m.outline_color)p.decoration.strokeColor=alphaColor(m.outline_color).color;
  p.decoration.strokeWidth=num(m.outline_width,0,2,0.35)*96/25.4;
  const s=String(m.outline_style||"solid").toLowerCase();
  p.decoration.dash=DASH[s];
  if(!p.decoration.dash)throw Error("未支持的 QML 轮廓线型");
 }
 p.opacity*=groupOpacity;
 return p;
}
function qml(input,type){
 const root=xmlRoot(input);if(root.localName!=="qgis")throw Error("不是 QGIS QML 样式");
 const renderers=all(root,"renderer-v2");
 if(renderers.length!==1)throw Error("QML 仅支持一个渲染器");
 const renderer=renderers[0];
 const mode=attr(renderer,"type");
 const symbols=first(renderer,"symbols"),items=symbols?all(symbols,"symbol"):[];
 if(!renderer)throw Error("QML 缺少 renderer-v2");
 if(mode==="singleSymbol"){
  if(items.length!==1)throw Error("仅支持一个 QML 简单符号");
  return qmlSymbol(items[0],type);
 }
 if(mode!=="categorizedSymbol")throw Error("QML 当前仅支持单一或按字段唯一值分类符号");
 const field=attr(renderer,"attr");
 if(!field||field.length>128||field!==field.trim()||/[\u0000-\u001f\u007f"\\]/.test(field)||
   /[()+*/=]/.test(field))throw Error("QML 分类必须是单一合法字段名，不允许表达式");
 const categoryRoot=first(renderer,"categories");
 const rows=categoryRoot?all(categoryRoot,"category"):[];
 if(rows.length<2||rows.length>13||items.length>13)
  throw Error("QML 分类需要1～12个类别及1个明确的其他值符号");
 const symbolMap=new Map();
 for(const symbol of items){
  const id=attr(symbol,"name");
  if(!id||symbolMap.has(id))throw Error("QML 符号引用缺失或重复");
  symbolMap.set(id,qmlSymbol(symbol,type));
 }
 const base=[],seen=new Set();let fallback=null,prototype=null,styleKey="";
 for(const row of rows){
  const key=attr(row,"value"),id=attr(row,"symbol");
  const label=attr(row,"label",key);
  if((key!==""&&label!==key)||(key===""&&!["","其他值"].includes(label)))
   throw Error("QML 自定义图例标签不能无损转换，请使用 ZEROGIS JSON");
  if(attr(row,"render","true")!=="true")throw Error("QML 已禁用类别不支持导入");
  const style=symbolMap.get(id);if(!style)throw Error("QML 类别引用了不存在的符号");
  const shape=JSON.stringify({decoration:style.decoration,radius:style.radius,weight:style.weight,opacity:style.opacity});
  if(!prototype){prototype=style;styleKey=shape;}
  if(shape!==styleKey)throw Error("QML 分类项包含不同图案/宽度/透明度；当前分类仅支持逐项颜色");
  if(key===""){
   if(fallback!==null)throw Error("QML 其他值类别重复");
   fallback=style.color;
   continue;
  }
  if(key.length>128||/[\u0000-\u001f\u007f]/.test(key)||seen.has(key))
   throw Error("QML 类别值无效或重复");
  seen.add(key);base.push({value:key,color:style.color});
 }
 if(!prototype||!base.length||fallback===null)throw Error("QML 分类缺少类别或其他值兜底符号");
 if((type==="point"&&prototype.decoration.marker!=="circle")||
    (type==="polygon"&&prototype.decoration.pattern!=="solid"))
  throw Error("分类点形和面纹理会遮挡分类颜色，请改用 ZEROGIS JSON");
 prototype.categorized={field,items:base,fallback};
 return prototype;
}

function cssValue(root,key){
 const row=[...all(root,"CssParameter"),...all(root,"SvgParameter")].
  find(n=>attr(n,"name")===key);
 return row?.textContent?.trim()||"";
}
function sld(input,type){
 const root=xmlRoot(input);
 if(!["StyledLayerDescriptor","FeatureTypeStyle","UserStyle"].includes(root.localName))
  throw Error("不是 SLD 样式");
 const rules=all(root,"Rule");
 if(rules.length!==1)throw Error("仅支持单一规则 SLD，复杂规则请保留为 XML 不导入");
 const rule=rules[0],target=kind(type);
 if(all(rule,"Filter").length||all(rule,"ElseFilter").length)throw Error("暂不支持 SLD 条件过滤");
 const name={point:"PointSymbolizer",line:"LineSymbolizer",polygon:"PolygonSymbolizer"}[target];
 const allSymbols=["PointSymbolizer","LineSymbolizer","PolygonSymbolizer"].flatMap(n=>all(rule,n));
 if(allSymbols.length!==1||allSymbols[0].localName!==name)
  throw Error("SLD 符号类型与目标图层不符或有多个符号层");
 const symbol=allSymbols[0],p=defaultPreset(target);
 if(target==="point"){
  if(all(symbol,"ExternalGraphic").length)throw Error("外部图标不支持");
  const mark=first(symbol,"Mark");if(!mark)throw Error("缺少 SLD Mark");
  const shape=first(mark,"WellKnownName")?.textContent?.trim().toLowerCase()||"circle";
  if(!MARKERS.has(shape))throw Error("不支持的 SLD Mark");
  p.decoration.marker=shape;
  const f=first(mark,"Fill"),s=first(mark,"Stroke");
  if(f){resultPreset(p,cssValue(f,"fill")||"#4f9ed9");p.opacity*=num(cssValue(f,"fill-opacity"),0,1,1);}
  if(s){
   p.decoration.strokeColor=alphaColor(cssValue(s,"stroke")||"#ffffff").color;
   p.decoration.strokeWidth=num(cssValue(s,"stroke-width"),0,8,1);
  }
  const px=num(first(symbol,"Size")?.textContent?.trim(),2,60,11);
  p.radius=px/2;
 }else if(target==="line"){
  const stroke=first(symbol,"Stroke");if(!stroke)throw Error("线符号缺少 Stroke");
  resultPreset(p,cssValue(stroke,"stroke")||"#4f9ed9");
  p.opacity*=num(cssValue(stroke,"stroke-opacity"),0,1,1);
  p.weight=num(cssValue(stroke,"stroke-width"),.25,16,1.4);
  const dash=cssValue(stroke,"stroke-dasharray");
  if(dash){
   const normalized=dash.replace(/,/g," ").trim().split(/\s+/).map(Number);
   if(normalized.some(n=>!Number.isFinite(n)||n<=0))throw Error("不合法的 SLD dasharray");
   const signature=normalized.join(",");
   const shapes={"3,2":"dash","1,2":"dot","3,1,1,1":"dashdot"};
   if(!(signature in shapes))throw Error("不支持的 SLD 自定义虚线数组");
   p.decoration.dash=shapes[signature];
  }
 }else{
  const fill=first(symbol,"Fill"),stroke=first(symbol,"Stroke");
  if(fill){
   if(all(fill,"GraphicFill").length)throw Error("暂不支持 SLD 图形填充");
   resultPreset(p,cssValue(fill,"fill")||"#4f9ed9");
   p.opacity*=num(cssValue(fill,"fill-opacity"),0,1,1);
  }else p.opacity=0;
  if(stroke){
   p.decoration.strokeColor=alphaColor(cssValue(stroke,"stroke")||"#ffffff").color;
   p.decoration.strokeWidth=num(cssValue(stroke,"stroke-width"),0,8,1);
  }else p.decoration.strokeWidth=0;
 }
 return p;
}
function escape(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));}
function exportable(p,type){
 const k=kind(type),o=p||{};
 if(o.advanced||o.categorized||o.labeling?.enabled)
  throw Error("包含分级/分类/标注的预设不能无损转换为简单 XML，请改用 ZEROGIS JSON");
 if(typeof o.color!=="string"||!HEX.test(o.color))throw Error("符号颜色无效");
 const dec=window.GWDecor07.normalize(o.decoration||{},k);
 return {k,dec,color:o.color.toLowerCase(),opacity:num(o.opacity,0,1,1),
  weight:num(o.weight,.25,16,1.4),radius:num(o.radius,1,30,5.5)};
}
function sldExport(p,type){
 const v=exportable(p,type),param=(key,value)=>"<se:SvgParameter name=\""+key+"\">"+escape(value)+"</se:SvgParameter>";
 const stroke=(color,width,dash="solid",opacity=1)=>"<se:Stroke>"+param("stroke",color)+param("stroke-width",width)+param("stroke-opacity",opacity)+
 (dash==="solid"?"":param("stroke-dasharray",({dash:"3 2",dot:"1 2",dashdot:"3 1 1 1"})[dash]))+"</se:Stroke>";
 let xml="";
 if(v.k==="polygon"){
  if(v.dec.pattern!=="solid")throw Error("SLD 简单格式无法完整表达本地纹理，请使用 JSON");
  xml="<se:PolygonSymbolizer><se:Fill>"+param("fill",v.color)+param("fill-opacity",v.opacity)+"</se:Fill>"+stroke(v.dec.strokeColor,v.dec.strokeWidth,v.dec.dash)+"</se:PolygonSymbolizer>";
 }else if(v.k==="line")
  xml="<se:LineSymbolizer>"+stroke(v.color,v.weight,v.dec.dash,v.opacity)+"</se:LineSymbolizer>";
 else
  xml="<se:PointSymbolizer><se:Graphic><se:Mark><se:WellKnownName>"+escape(v.dec.marker)+"</se:WellKnownName><se:Fill>"+param("fill",v.color)+param("fill-opacity",v.opacity)+"</se:Fill>"+stroke(v.dec.strokeColor,v.dec.strokeWidth)+"</se:Mark><se:Size>"+(v.radius*2)+"</se:Size></se:Graphic></se:PointSymbolizer>";
 return '<?xml version="1.0" encoding="UTF-8"?>\n'+
  '<se:StyledLayerDescriptor version="1.1.0" xmlns:se="http://www.opengis.net/se" xmlns:ogc="http://www.opengis.net/ogc">'+
  '<se:NamedLayer><se:Name>ZEROGIS</se:Name><se:UserStyle><se:FeatureTypeStyle><se:Rule>'+
  xml+'</se:Rule></se:FeatureTypeStyle></se:UserStyle></se:NamedLayer></se:StyledLayerDescriptor>';
}
function qmlExport(p,type){
 if(p?.categorized&&!p?.advanced){
  if(p.labeling?.enabled)throw Error("包含标注的 QML 不能完整转换，请改用 ZEROGIS JSON");
  const category=p.categorized,field=category.field;
  if(typeof field!=="string"||field.length>128||!field||/[\u0000-\u001f\u007f"\\()+*/=]/.test(field))
   throw Error("QML 分类字段非法");
  const rows=category.items;
  if(!Array.isArray(rows)||rows.length<1||rows.length>12||
    typeof category.fallback!=="string"||!HEX.test(category.fallback))
   throw Error("QML 分类必须有1～12个类别和兜底颜色");
  const colors=[...rows.map(x=>x.color),category.fallback],values=[...rows.map(x=>x.value),""];
  if(values.slice(0,-1).some(x=>typeof x!=="string"||!x||x.length>128||/[\u0000-\u001f\u007f]/.test(x))||
     new Set(values).size!==values.length||colors.some(c=>typeof c!=="string"||!HEX.test(c)))
   throw Error("QML 分类值与颜色无效");
  if((type==="point"&&p.decoration?.marker&&p.decoration.marker!=="circle")||
      (type==="polygon"&&p.decoration?.pattern&&p.decoration.pattern!=="solid"))
   throw Error("分类点形和面纹理会覆盖分类色，拒绝QML导出");
  const symbols=[],cats=[];
  colors.forEach((color,index)=>{
   const xml=qmlExport({...p,color,advanced:null,categorized:null},type);
   const match=xml.match(/<symbol name="0"[\s\S]*?<\/symbol>/);
   if(!match)throw Error("QML 内部符号序列化失败");
   symbols.push(match[0].replace('name="0"','name="'+index+'"'));
   cats.push('<category value="'+escape(values[index])+'" symbol="'+index+'" render="true" label="'+(index===rows.length?'其他值':escape(values[index]))+'"/>');
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n'+
   '<qgis version="3.34" styleCategories="Symbology"><renderer-v2 type="categorizedSymbol" attr="'+escape(field)+'">'+
   '<categories>'+cats.join("")+'</categories><symbols>'+symbols.join("")+'</symbols></renderer-v2></qgis>';
 }
 const v=exportable(p,type);
 // QGIS singleSymbol alpha is a group-level opacity [0,1].
 const symbolType={point:"marker",line:"line",polygon:"fill"}[v.k],
  layerClass={point:"SimpleMarker",line:"SimpleLine",polygon:"SimpleFill"}[v.k];
 let opts={color:v.color};
 const toMm=px=>+(px*25.4/96).toFixed(4);
 if(v.k==="point")opts={...opts,name:v.dec.marker,size:toMm(v.radius*2),
  outline_color:v.dec.strokeColor,outline_width:toMm(v.dec.strokeWidth)};
 if(v.k==="line")opts={line_color:v.color,line_width:toMm(v.weight),
  line_style:({solid:"solid",dash:"dash",dot:"dot",dashdot:"dash dot"})[v.dec.dash]};
 if(v.k==="polygon")opts={...opts,style:({solid:"solid",diagonal:"b_diagonal",crosshatch:"cross",dots:"dense5"})[v.dec.pattern],
  outline_color:v.dec.strokeColor,outline_width:toMm(v.dec.strokeWidth),
  outline_style:({solid:"solid",dash:"dash",dot:"dot",dashdot:"dash dot"})[v.dec.dash]};
 const qgisColor=c=>{const s=c.slice(1);return [s.slice(0,2),s.slice(2,4),s.slice(4,6)].map(x=>parseInt(x,16)).join(",")+",255";};
 for(const key of ["color","line_color","outline_color"]){if(opts[key])opts[key]=qgisColor(opts[key]);}
 const option=Object.entries(opts).map(([k,value])=>
  '<Option name="'+escape(k)+'" type="QString" value="'+escape(value)+'"/>').join("");
 return '<?xml version="1.0" encoding="UTF-8"?>\n'+
  '<qgis version="3.34" styleCategories="Symbology"><renderer-v2 type="singleSymbol" symbollevels="0">'+
  '<symbols><symbol name="0" type="'+symbolType+'" alpha="'+v.opacity+'"><layer class="'+layerClass+'" enabled="1">'+
  '<Option type="Map">'+option+'</Option></layer></symbol></symbols></renderer-v2></qgis>';
}
function read(input,type,extension=""){
 const ext=String(extension||"").toLowerCase();
 if(ext==="qml")return qml(input,type);
 if(ext==="sld")return sld(input,type);
 throw Error("样式文件扩展名不受支持；仅支持 .qml 或 .sld");
}
window.GWB07XML=Object.freeze({read,qml,sld,qmlExport,sldExport});
})();