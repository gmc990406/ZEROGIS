"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");

const source=fs.readFileSync(path.resolve(__dirname,"../web/ui-system.js"),"utf8");
function harness({deferred=false}={}){
 const containerEvents=new Map(),windowEvents=new Map(),calls=[],toasts=[],fits=[];
 let activeDocument="map-a",releaseFetch=null;
 const container={style:{},classList:{toggle(){},remove(){},add(){}},
  getBoundingClientRect:()=>({left:0,top:0,right:500,bottom:400,width:500,height:400}),
  addEventListener(name,fn){containerEvents.set(name,fn);}};
 const mapEvents=new Map(),map={
  raw:{unproject:([x,y])=>({lng:x,lat:y})},
  on(names,fn){for(const name of names.split(" "))mapEvents.set(name,fn);return this;},
  getContainer:()=>container,dragging:{enable(){},disable(){}},
  latLngToContainerPoint(point){const p={x:point.lng,y:point.lat};p.distanceTo=q=>Math.hypot(p.x-q.x,p.y-q.y);return p;},
  closePopup(){},removeLayer(){},addLayer(){},fitBounds(bounds){fits.push(bounds);},
 };
 const feature={type:"Feature",id:7,properties:{},geometry:{type:"Point",coordinates:[20,20]}};
 const layer={id:"layer-a",name:"测试图层",visible:true,kind:"point",features:[feature]};
 const state={map,layers:[layer],geo:new Map(),csrf:"csrf-test",layer:null,feature:null};
 const element=()=>({id:"",className:"",style:{},hidden:true,classList:{toggle(){},remove(){},add(){}},
  append(){},setAttribute(){},querySelector:()=>element(),remove(){},isConnected:true});
 const loginScreen={hidden:true};
 const document={body:Object.assign(element(),{append(){}}),createElement:element,
  getElementById:id=>id==="login-screen"?loginScreen:null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const ctx={document,location:{reload(){}},performance:{now:()=>500},crypto:{randomUUID:()=>"test"},
  setInterval:()=>1,clearInterval(){},setTimeout,clearTimeout,requestAnimationFrame:fn=>{fn();return 1;},
  fetch:async(url,options)=>{
   calls.push({url,data:JSON.parse(options.body)});
   const payload=url.includes("features/envelopes")?
    {features:[{id:7,minX:1,minY:2,maxX:3,maxY:4}],missingGeometry:0,crs:"EPSG:4326"}:{indices:[0]};
   if(deferred)return await new Promise(resolve=>{releaseFetch=()=>resolve({ok:true,status:200,json:async()=>payload});});
   return {ok:true,status:200,json:async()=>payload};
  },
  L:{latLng:(lat,lng)=>({lat,lng}),latLngBounds:()=>({extend(){return this;},isValid:()=>true,pad(){return this;}}),geoJSON:feature=>({feature}),
   featureGroup:()=>({getBounds:()=>({isValid:()=>true,pad(){return this;}})})},
  addEventListener(name,fn){windowEvents.set(name,fn);},
  GeoWorkspace:{state,toast:(text,error)=>toasts.push({text,error}),refresh(){},log(){}},
  GWDocuments:{get activeId(){return activeDocument;}},
  GWInteraction:{dialogClosed(){},get activeTool(){return "selectcircle";}},
  GWMapLibre:{selectBox:()=>[],syncSelection(){}},
  GWLivePreview:{attach(){},showPath(){},showBox(){},clear(){}}};
 ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);vm.runInContext(source,ctx);
 return {ctx,containerEvents,windowEvents,calls,toasts,state,layer,fits,get activeDocument(){return activeDocument;},
  set activeDocument(value){activeDocument=value;},get releaseFetch(){return releaseFetch;},
  pointerDown(){containerEvents.get("pointerdown")({button:0,pointerId:1,clientX:10,clientY:10,target:{closest:()=>null}});},
  pointerUp(){return windowEvents.get("pointerup")({pointerId:1,clientX:30,clientY:10,button:0});}};
}

(async()=>{
 const h=harness();
 h.ctx.GWSystem.setMode("selectcircle");h.ctx.GWSystem.attachMap();
 h.pointerDown();await h.pointerUp();
 assert.equal(h.calls.length,1,"circle drag reaches the Shapely selection API");
 assert.equal(h.calls[0].data.crs,"EPSG:3857","screen circle predicates use the map projection");
 assert.equal(h.ctx.GWSystem.selected.length,1);
 assert.equal(h.ctx.GWSystem.selected[0].feature.id,7);

 const stale=harness({deferred:true});
 stale.ctx.GWSystem.setMode("selectcircle");stale.ctx.GWSystem.attachMap();stale.pointerDown();
 const pending=stale.pointerUp();
 assert.equal(stale.calls.length,1);
 stale.activeDocument="map-b";stale.state.layers=[{id:"layer-b",features:[]}];stale.releaseFetch();
 await pending;
 assert.equal(stale.ctx.GWSystem.selected.length,0,"results from a closed map document are discarded");
 assert.ok(stale.toasts.some(item=>item.text.includes("丢弃过期范围选择")));

 const zoom=harness(),nativeLayer={id:"native-layer",name:"GDB",visible:true,kind:"polygon",nativeMvt:true,
  nativeRegistration:{id:"source-token"},features:[]};
 zoom.state.layers=[nativeLayer];zoom.ctx.GWSystem.setSelection([{layer:nativeLayer,
  feature:{type:"Feature",id:7,geometry:null,properties:{"原始FID":7}}}],{combine:"create"});
 zoom.ctx.GWSystem.route("zoomselected");
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(zoom.calls[0].url,"/api/gis-v2/features/envelopes");
 assert.equal(zoom.calls[0].data.token,"source-token");assert.equal(zoom.calls[0].data.fids[0],7);
 assert.equal(zoom.fits.length,1,"zoom-to-selection uses original FID envelopes for MVT selections");
 console.log("P2_CIRCLE_POINTER_GESTURE_SHAPELY_AND_STALE_DOCUMENT_PASS");
 const poly=harness();
 poly.ctx.GWSystem.setMode("selectpolygon");poly.ctx.GWSystem.attachMap();
 const clickHandler=poly.state.map.on;
 assert.equal(poly.ctx.GWSystem.selectionEnabled("clearselect"),false,"empty selection disables clearselect predicate");
 poly.ctx.GWSystem.clearSelection();
 assert.ok(poly.toasts.some(t=>t.text.includes("当前没有可清除的选中要素")),"empty clearSelection shows friendly toast");
 poly.ctx.GWSystem.setSelection([{layer:poly.layer,feature:poly.layer.features[0]}],{combine:"create"});
 assert.equal(poly.ctx.GWSystem.selectionEnabled("clearselect"),true,"non-empty selection enables clearselect predicate");
 assert.equal(poly.ctx.GWSystem.clearSelection(),true);
 assert.equal(poly.ctx.GWSystem.selected.length,0);
 assert.ok(poly.toasts.some(t=>t.text.includes("已清除 1 个选中要素")),"clearSelection reports cleared feature count");
 console.log("SELECTION_CATEGORY_COMMANDS_PASS");
 const nat=harness();
 nat.state.layers=[{id:"native-a",name:"GDB宗地",visible:true,kind:"polygon",nativeMvt:true,sourcePath:"C:\\test\\a.gdb",sourceLayer:"DBZD",features:[]}];
 nat.ctx.GWSystem.setMode("selectcircle");nat.ctx.GWSystem.attachMap();
 nat.pointerDown();await nat.pointerUp();
 assert.equal(nat.calls.length,1,"nativeMvt circle drag calls /api/select/spatial with targetSource");
 assert.deepEqual(nat.calls[0].data.targetSource,{path:"C:\\test\\a.gdb",layer:"DBZD"});
 assert.ok(!nat.toasts.some(t=>t.text.includes("未参与本次范围选择")),"nativeMvt layer participates in circle selection without warning");
})().catch(error=>{console.error(error);process.exitCode=1;});

// Exercise zoom with the real MapLibre bounds adapter in source and release.
(()=>{
"use strict";
const A=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
function setup(base,{deferred=false,bad=false,empty=false}={}){
 const calls=[],fits=[],pans=[],messages=[];let activeId="a",release;
 const el=()=>({style:{},isConnected:true,classList:{toggle(){},remove(){},add(){}},
 append(){},setAttribute(){},remove(){},querySelector:()=>el()});
 const state={map:{fitBounds:b=>fits.push([b.getWest(),b.getSouth(),b.getEast(),b.getNorth()]),
  setView:(center,zoom)=>pans.push([center.lng,center.lat,zoom]),getZoom:()=>13},layers:[],geo:new Map(),csrf:"csrf"};
 const c={document:{body:el(),createElement:el,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},
 getElementById:id=>id==="login-screen"?{hidden:true}:null},location:{host:"localhost",origin:"http://localhost"},
 maplibregl:{addProtocol(){}},performance:{now:()=>0},setTimeout,clearTimeout,setInterval(){},clearInterval(){},
 requestAnimationFrame:f=>{f();return 1;},addEventListener(){},GWDocuments:{get activeId(){return activeId;}},
 GWInteraction:{dialogClosed(){}},GeoWorkspace:{state,toast:t=>messages.push(t),refresh(){},log(){}},
 fetch:async(url,o)=>{const data=JSON.parse(o.body);calls.push(data);
 if(deferred)await new Promise(r=>{release=r;});
 return {ok:!bad,status:bad?503:200,json:async()=>bad?{error:"GIS繁忙"}:
 {crs:"EPSG:4326",features:empty?[]:data.fids.map(id=>({id,minX:110,minY:30,maxX:111,maxY:31}))}};}};
 c.window=c;c.globalThis=c;vm.createContext(c);
 for(const f of ["maplibre-native.js","ui-system.js"])vm.runInContext(fs.readFileSync(path.join(base,f),"utf8"),c);
 return {c,state,calls,fits,pans,messages,set doc(v){activeId=v;},release:()=>release(),
 select(items){state.layers=[...new Set(items.map(x=>x.layer))];c.GWSystem.setSelection(items);},
 zoom(){c.GWSystem.route("zoomselected");}};
}
const layer=(id,nativeMvt=true)=>({id,name:id,nativeMvt,nativeRegistration:{id:"token-"+id},features:[]});
const item=(layer,id,geometry=null)=>({layer,feature:{type:"Feature",id,geometry,properties:{}}});
async function until(fn){for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error("timeout");}
async function run(base){
 let h=setup(base);h.zoom();A.match(h.messages[0],/尚未选择/);A.equal(h.fits.length,0);
 h=setup(base);const a=layer("a"),b=layer("b");
 h.select([item(a,7,{type:"Point",coordinates:[0,0]}),item(b,9),
 item(layer("local",false),1,{type:"GeometryCollection",geometries:[{type:"Point",coordinates:[120,40]}]})]);
 h.zoom();await until(()=>h.fits.length);A.equal(h.calls.length,2);A.equal(h.calls[0].token,"token-a");
 A.ok(h.fits[0][0]>100);A.ok(h.fits[0][2]>=120&&h.fits[0][3]>=40);A.equal(h.c.GWSystem.selected.length,3);
 h=setup(base);const l=layer("many");h.select(Array.from({length:1001},(_,i)=>item(l,i)));h.zoom();
 await until(()=>h.fits.length);A.deepEqual(h.calls.map(x=>x.fids.length),[1000,1]);
 for(const change of ["document","selection","layer","token","map"]){
 h=setup(base,{deferred:true});const l=layer(change);h.select([item(l,7)]);h.zoom();await until(()=>h.calls.length);
 if(change==="document")h.doc="b";if(change==="selection")h.c.GWSystem.setSelection([]);
 if(change==="layer")h.state.layers.splice(0,1);if(change==="token")l.nativeRegistration.id="new";
 if(change==="map")h.state.map={};h.release();await until(()=>h.messages.length);
 A.equal(h.fits.length,0);A.match(h.messages.at(-1),/丢弃过期/);
 }
 for(const opt of [{empty:true},{bad:true}]){
 h=setup(base,opt);h.select([item(layer("x"),7)]);h.zoom();await until(()=>h.messages.length);A.equal(h.fits.length,0);
 }
 h=setup(base);const inv=layer("invalid");h.select([null,true,"",-1].map(id=>item(inv,id)));h.zoom();A.equal(h.calls.length,0);
 h=setup(base);h.select([item(layer("point",false),1,{type:"Point",coordinates:[118,32]})]);h.zoom();A.equal(h.fits.length,1);
 h=setup(base);h.select([item(a,7),item(b,9)]);
 await h.c.GWSystem.zoomSelected(a.id,[item(a,8)],{panOnly:true});
 A.deepEqual(h.pans,[[110.5,30.5,13]]);A.equal(h.fits.length,0);
 A.deepEqual(Array.from(h.c.GWSystem.selected,x=>x.feature.id),[7,9]);
 h.c.GWSystem.setSelection([item(a,8)],{targetLayer:a});
 A.deepEqual(Array.from(h.c.GWSystem.selected,x=>x.feature.id),[9,8]);
 h.c.GWSystem.setSelection([item(a,8)],{targetLayer:a,combine:"remove"});
 A.deepEqual(Array.from(h.c.GWSystem.selected,x=>x.feature.id),[9]);
 const temporary="temp:00000000000000000000000000000001";
 h=setup(base);h.select([item(a,7),item(b,9)]);
 h.c.GWSystem.replaceLayerSelection(a,[item(a,temporary)],new Set([temporary]));
 A.deepEqual(Array.from(h.c.GWSystem.selected,x=>x.feature.id),[9,temporary]);
 const session={id:"edit-session",revision:3};
 h.c.GWEditor={sessionFor:subject=>subject===a?session:null,revisionFor:()=>session.revision,
  readSelectionGeometry:async (subject,ids,revision)=>{
   A.equal(subject,a);A.deepEqual(Array.from(ids),[temporary]);A.equal(revision,3);
   return [{fid:temporary,displayGeometry:{type:"Point",coordinates:[118,32]}}];
  }};
 await h.c.GWSystem.zoomSelected(a.id,null,{useEditGeometry:true});
 A.equal(h.calls.length,0);
 A.equal(h.fits.length,1);
 const [west,south,east,north]=h.fits[0];
 A.ok(west<=118&&east>=118&&south<=32&&north>=32&&east-west<.001&&north-south<.001);
 h.c.GWSystem.replaceLayerSelection(a,[],new Set());
 A.deepEqual(Array.from(h.c.GWSystem.selected,x=>x.feature.id),[9]);
 console.log("ZOOM_SELECTED_PASS",path.relative(root,base));
 const nodes=new Map(),applied=[];
 const makeEl=id=>({id:id||"",hidden:true,innerHTML:"",textContent:"",dataset:{},className:"",isConnected:true,classList:{toggle(){},add(){},remove(){}},setAttribute(){},addEventListener(){},append(child){if(child?.id)nodes.set(child.id,child);},querySelector:()=>null,querySelectorAll:()=>[]});
 for(const id of ["app-shell","map-stage","task-center","task-center-list","task-running","task-summary","task-center-trigger","task-center-close","task-start-inventory","task-clear","task-history","task-history-status","task-history-next","task-history-prev","task-history-pager","task-history-page","gw-glass-badge","gw-glass-list","gw-glass-foot-text"]){
  const n=makeEl(id);if(id==="app-shell")n.hidden=false;nodes.set(id,n);
 }
 let apiTasks=[],editDetailReads=0;
 const gctx={
  document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,makeEl(id));return nodes.get(id);},createElement:tag=>makeEl(tag),querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}},
  window:null,globalThis:null,console,Map,Set,Array,Object,Math,JSON,Number,String,Error,Date,URLSearchParams,
  setTimeout:(fn,delay)=>[50,160,450].includes(delay)?setTimeout(fn,1):1,clearTimeout(){},setInterval:()=>1,clearInterval(){},
  fetch:async(url,opts)=>{
   if(url==="/api/tasks"&&opts?.method==="POST"){
    const body=JSON.parse(opts.body);
    const t={id:"t-"+(apiTasks.length+1),kind:body.kind,name:body.kind==="select_location"?"按位置选择":"按属性选择",status:"running",progress:25,message:"正在计算..."};
    if(body.kind==="edit_open")Object.assign(t,{name:"开启全图编辑",documentId:body.params.documentId,
      status:"queued",progress:0,message:"等待执行"});
    apiTasks.unshift(t);
    return {ok:true,status:200,json:async()=>({task:t})};
   }
   if(url.startsWith("/api/tasks/t-")){
    const id=url.split("/").pop();
    const found=apiTasks.find(x=>x.id===id);
    if(found?.kind==="edit_open"){
     editDetailReads++;
     return {ok:true,status:200,json:async()=>({task:{...found,result:{items:["edit-receipt"]}}})};
    }
    return {ok:true,status:200,json:async()=>({task:{...found,result:{fids:[101,102],combine:"create"}}})};
   }
   return {ok:true,status:200,json:async()=>({tasks:apiTasks})};
  },
  GeoWorkspace:{state:{csrf:"csrf-1",layers:[],layer:null},toast(){},log(){},refresh(){},togglePanel(){},rightTab(){},bottomTab(){},applyQuality(){}},
  GWDocuments:{activeId:"current"},
  GWSystem:{applySelectionTaskResult:(res,task)=>applied.push({type:"backend",id:task.id,count:res.fids.length})}
 };
 gctx.window=gctx;gctx.globalThis=gctx;vm.createContext(gctx);
 vm.runInContext(fs.readFileSync(path.join(base,"workstation-v02.js"),"utf8"),gctx);
 const tasksApi=gctx.GeoWorkspaceTasks;
 A.equal(tasksApi.mapBusy,false,"初始状态下玻璃膜未开启");
 tasksApi.addMapStage("local-1","矩形选择","正在查询 2 个图层...",40);
 A.equal(tasksApi.mapBusy,true,"本地范围选择开启玻璃膜");
 await tasksApi.start("select_location",{targetLayerName:"DBZD"});
 A.equal(tasksApi.mapBusy,true,"加入后端按位置选择任务后玻璃膜保持开启");
 tasksApi.deferUntilMapReady(()=>applied.push({type:"local",id:"local-1"}));
 tasksApi.removeMapStage("local-1","已完成范围查询（命中 5 项）");
 A.equal(tasksApi.mapBusy,true,"本地工段完成但后端任务仍在运行时，玻璃膜保持锁定");
 A.equal(applied.length,0,"所有地图关联工段完成前不提前应用结果");
 A.ok(nodes.get("gw-glass-list").innerHTML.includes("已完成 ✓"),"已完成的工段在玻璃膜列表中保留显示已完成状态");
 apiTasks[0].status="completed";apiTasks[0].progress=100;apiTasks[0].result={matched:2,combine:"create"};
 await tasksApi.refresh();
 await new Promise(r=>setImmediate(r));
 A.equal(tasksApi.mapBusy,false,"所有工段完成后自动解封地图玻璃膜");
 A.deepEqual(applied.map(x=>x.id),["local-1","t-1"],"玻璃膜解封后按入队顺序统一回填地图选择结果");
 console.log("GLASS_SHIELD_MULTI_STAGE_QUEUE_PASS",path.relative(root,base));

 let acknowledge;
 const receipt=new Promise(resolve=>{acknowledge=resolve;});
 const opening=tasksApi.runMapTask("edit_open",{documentId:"current"},async result=>{
  A.deepEqual(result.items,["edit-receipt"]);
  A.equal(tasksApi.mapBusy,true,"编辑会话同步期间继续遮罩当前地图");
  await receipt;
 });
 await new Promise(resolve=>setImmediate(resolve));
 A.equal(tasksApi.mapBusy,true);
 A.ok(nodes.get("gw-glass-list").innerHTML.includes("排队中"));
 A.ok(nodes.get("task-center-list").innerHTML.includes("开启全图编辑"));
 gctx.GWDocuments.activeId="other";
 tasksApi.onDocumentChanged();
 A.equal(tasksApi.mapBusy,false,"切换地图后保留后台任务，遮罩留在原地图");
 gctx.GWDocuments.activeId="current";
 tasksApi.onDocumentChanged();
 A.equal(tasksApi.mapBusy,true);
 apiTasks[0].status="running";apiTasks[0].progress=50;apiTasks[0].message="已处理 1 / 2 个图层或表";
 await tasksApi.refresh();
 A.ok(nodes.get("gw-glass-list").innerHTML.includes("已处理 1 / 2"));
 apiTasks[0].status="completed";apiTasks[0].progress=100;
 A.equal(tasksApi.mapBusy,true);
 acknowledge();
 A.equal(await opening,true);
 A.ok(editDetailReads>0,"开启编辑直接读取任务回执");
 A.equal(tasksApi.mapBusy,false);
 console.log("EDIT_OPEN_USES_MAP_TASK_QUEUE_PASS",path.relative(root,base));
}
(async()=>{await run(path.join(root,"web"));await run(path.join(root,"release/web"));})().catch(e=>{console.error(e);process.exitCode=1;});

})();
