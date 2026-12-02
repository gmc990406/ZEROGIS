"use strict";
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,fs.existsSync(path.join(__dirname,"../target/web"))?"../target/web":"../web");
const context={window:null,console,Map,Set,Object,Array,JSON,Number,String,Math,Error,Date};
context.window=context;
context.GeoWorkspace={state:{layers:[]},toast(){}};
context.GWSystem={api:async()=>{throw Error("Not requested")}};
vm.createContext(context);
for(const n of ["gw-symbology.js","gw-style07-core.js","gw-labels07.js","gw-style07.js"])
 vm.runInContext(fs.readFileSync(path.join(root,n),"utf8"),context,{filename:n});
const core=context.GWStyle07Core,labels=context.GWLabels07,style=context.GWStyle07;
const nums=[1,2,3,4,5,6,7,8,9,10,11,12];
const equal=core.makeBreaks(nums,"equal",4);
assert.deepEqual(Array.from(equal.cuts),[3.75,6.5,9.25]);
const quant=core.makeBreaks(nums,"quantile",4);
assert.equal(quant.cuts.length,3);assert.ok(quant.cuts[1]>quant.cuts[0]);
const manual=core.makeBreaks(nums,"manual",4,[2,4,9]);
assert.deepEqual(Array.from(manual.cuts),[2,4,9]);
const jenks=core.makeBreaks([1,2,2.1,2.2,30,31,31.5,60,63,64,64.5],"jenks",3);
assert.equal(jenks.cuts.length,2);assert.ok(jenks.cuts[1]>jenks.cuts[0]);
assert.throws(()=>core.makeBreaks([1,1,1],"equal",3),/相同/);
assert.throws(()=>core.makeBreaks([1,1,1,2],"quantile",3),/重复/);
const grouped={
 mode:"graduatedColor",field:"面积",method:"equal",cuts:[10,100],
 colors:["#447799","#55aa88","#ee9955"],fallback:"#aaaaaa"};
const color=core.classifyExpression(grouped,true,"polygon").color;
assert.equal(color[0],"case");assert.equal(color[1][0],"all");
assert.equal(color[1][2][1][0],"typeof");assert.equal(color[1][2][2],"number");
assert.equal(color[2][0],"step");
assert.equal(color[2][1][1][1],"__gw_numeric");
assert.deepEqual(Array.from(color[2].slice(2)),["#447799",10,"#55aa88",100,"#ee9955"]);
const sizes={mode:"graduatedSymbol",field:"面积",method:"jenks",cuts:[10,20],
 sizes:[2,5,9],fallback:"#aaaaaa"};
const line=core.classifyExpression(sizes,true,"line");
assert.equal(line.weight[2][0],"step");
const pt=core.classifyExpression(sizes,true,"point");
assert.equal(pt.radius[2][0],"step");
assert.throws(()=>core.normalizeAdvanced(sizes,"polygon"),/点和线/);
const proportional={mode:"proportionalSymbol",field:"人口",min:0,max:1000,
 minSize:2,maxSize:20,fallback:"#666666"};
assert.equal(core.classifyExpression(proportional,true,"point").radius[2][0],"interpolate");
assert.throws(()=>core.normalizeAdvanced(proportional,"polygon"),/点图层/);
const rules={mode:"rules",field:"面积",numeric:true,fallback:"#777777",
 rules:[{op:">=",value:100,color:"#ff0000"},{op:"<",value:100,color:"#00ff00"}]};
const expr=core.classifyExpression(rules,true,"polygon").color;
assert.equal(expr[0],"case");
assert.equal(expr[1][0],"all");
assert.equal(expr[2][1][0],">=");
assert.equal(expr[2][1][1][0],"to-number","numeric rules must compile to a numeric expression accepted by MapLibre");
assert.equal(expr[2][1][1][1][1],"__gw_numeric");
assert.throws(()=>core.normalizeAdvanced({...rules,numeric:false},"polygon"),/运算符/);
const geometryLayer={id:"1",kind:"polygon",color:"#225588",opacity:.5,weight:1.5,radius:5,
 advanced:grouped};
const calls=[];
assert.equal(core.apply(geometryLayer,{setStyle:o=>calls.push(o)}),true);
assert.equal(calls.at(-1).color[0],"case");
assert.equal(core.normalizedForSave(geometryLayer).method,"equal");
assert.ok(core.legend(geometryLayer).includes("面积"));
assert.ok(core.legend(geometryLayer).includes("< 10"));
assert.ok(core.legend(geometryLayer).includes("≥ 100"));
const textRules={mode:"rules",field:"地类",numeric:false,rules:[{op:"==",value:"住宅",color:"#2266cc"}],fallback:"#999999"};
const textExpr=core.classifyExpression(textRules,true,"polygon").color;
assert.equal(textExpr[1][0],"has");
assert.equal(textExpr[2][1][1][0],"to-string");
const conf=labels.normalize({enabled:true,field:"权属单位",size:16,halo:"#ffffff",color:"#221100",
 prefix:"【",suffix:"】",classes:[{value:"甲",color:"#abdd22"}]});
assert.equal(conf.font,"sans");assert.equal(conf.size,16);
assert.equal(labels.sourceField({properties:{"权属单位":"村民一组"}},conf,false),"【村民一组】");
assert.equal(labels.sourceField({properties:{__gw_label:"村民二组"}},conf,true),"【村民二组】");
assert.equal(labels.classColor(conf,{properties:{"权属单位":"甲"}},false),"#abdd22");
assert.throws(()=>labels.normalize({...conf,size:100}),/字体/);
assert.throws(()=>labels.normalize({...conf,field:"bad\n"}),/无效/);
const visualPreset=style.exportPreset({
 color:"#225588",opacity:.5,weight:1.5,radius:5,
 advanced:grouped,labeling:conf,kind:"polygon"});
const again=style.importPreset(JSON.parse(JSON.stringify(visualPreset)),"polygon");
assert.equal(again.advanced.field,"面积");
assert.equal(again.labeling.field,"权属单位");
assert.throws(()=>style.importPreset({...visualPreset,version:99},"polygon"),/非 ZEROGIS/);
assert.equal(context.GWStyle07.MODE.length,6);
assert.equal(context.GWStyle07.TYPE_TABS.length,8,"8个符号类型页签（隐藏3D符号）");
assert.deepEqual(Array.from(context.GWStyle07.TYPE_TABS.map(t=>t.label)),["全部","标记","线","填充","色带","文本格式","标注设置","图例图斑形状"]);
assert.equal(context.GWStyle07.NEW_ITEM_COMMANDS.length,15,"15项新建命令契约");
const catalog=context.GWStyle07.getCatalogState();
assert.ok(catalog.databases.some(d=>d.name==="默认")&&catalog.databases.some(d=>d.name==="项目样式"));
for(const catId of ["marker","line","fill","ramp","text_format","label_settings","legend_patch"]){
 const sampleItem=catalog.items.find(x=>x.category===catId);
 assert.ok(sampleItem,"内置符号库包含类别: "+catId);
 const svg=context.GWStyle07.renderItemSvg(sampleItem);
 assert.ok(svg.startsWith("<svg")&&svg.endsWith("</svg>"),"实时SVG预览生成正常: "+catId);
}
console.log("B07_ALL_EQUAL_QUANTILE_JENKS_MANUAL_GRADUATED_PROPORTIONAL_RULES_CJK_PRESET_PASS");
