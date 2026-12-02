"use strict";
const assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),path=require("node:path");
const WEB=path.join(__dirname,"../web");
const context={window:null,console,Array,Object,Map,Set,JSON,Math,Number,String,Date,Error};
context.window=context;vm.createContext(context);
for(const n of ["gw-labels07.js"])vm.runInContext(fs.readFileSync(path.join(WEB,n),"utf8"),context,{filename:n});
const L=context.GWLabels07;
const baseline={enabled:true,field:"宗地名称",color:"#123456",halo:"#ffffff",size:12,haloWidth:1,
 minZoom:9,maxZoom:20,placement:"auto",font:"sans",priority:5,prefix:"",suffix:"",classes:[],
 rotation:0,offsetX:0,offsetY:0};
const expr='concat("宗地名称", \'-\', "宗地代码")';
const valid=L.normalize({...baseline,expression:expr,fields:["宗地名称","宗地代码"]});
assert.deepEqual(Array.from(valid.fields),["宗地名称","宗地代码"]);
const native={properties:{__gw_label:"林权甲",__gw_label_1:"L00000001"}};
const local={properties:{"宗地名称":"林权甲","宗地代码":"L00000001"}};
assert.equal(L.sourceField(native,valid,true),"林权甲-L00000001");
assert.equal(L.sourceField(local,valid,false),"林权甲-L00000001");
assert.equal(L.sourceField({properties:{__gw_label:"林权甲"}},valid,true),"");
const triple=L.normalize({...baseline,
 expression:'concat("宗地名称", \'-\', "宗地代码", \'/\', "坐落")',
 fields:["宗地名称","宗地代码","坐落"]});
assert.equal(L.sourceField({properties:{__gw_label:"树林",__gw_label_1:"001",__gw_label_2:"南侧"}},triple,true),
 "树林-001/南侧");
const fall=L.normalize({...baseline,fields:["宗地名称","宗地代码"],
 expression:'coalesce("宗地名称", "宗地代码", \'未命名\')'});
assert.equal(L.sourceField({properties:{__gw_label:null,__gw_label_1:"BC"}},fall,true),"BC");
assert.equal(L.sourceField({properties:{__gw_label:"A",__gw_label_1:"BC"}},fall,true),"A");
const old=L.normalize({...baseline,expression:'upper("宗地名称")'});
assert.ok(!Object.hasOwn(old,"fields"));
assert.equal(L.sourceField({properties:{__gw_label:"abc"}},old,true),"ABC");
for(const bad of [
 {fields:["宗地名称","宗地名称"],expression:expr},
 {fields:["宗地代码","宗地名称"],expression:expr},
 {fields:["宗地名称","宗地代码","坐落","X"],expression:expr},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称", \'-\', "未知")'},
 {fields:["宗地名称","宗地代码"],expression:'upper("宗地名称")'},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称", \'-\');alert(1)'},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称", "宗地代码", )'},
 {fields:["宗地名称","宗地代码"],expression:'coalesce("宗地名称", "宗地代码", \'\'.repeat(34))'},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称","宗地代码")||foo'},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称", "宗地代码", "坐落")'},
 {fields:["宗地名称","宗地代码"],expression:'concat("宗地名称", "宗地名称")'},
 {fields:["宗地名称","宗地代码"],expression:''},
]){
 assert.throws(()=>L.normalize({...baseline,...bad}),undefined,JSON.stringify(bad));
}
console.log("B07_MULTIFIELD_LABEL_JS_LEGACY_CONCAT_COALESCE_THREE_FIELDS_SECURITY_PASS");
