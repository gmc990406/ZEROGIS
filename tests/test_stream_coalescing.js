/* Behavioral test: 3 source pages for one tile must produce 1 Canvas commit. */
"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const appended=[];
const layer={id:"stream",visible:true,stream:true,kind:"polygon",features:[],sourceCount:378339};
const map={getZoom:()=>12};
const node={textContent:"",classList:{toggle(){}},title:""};
const state={layers:[layer],map,csrf:"x"};
const window={
 GWDocuments:{activeId:"map-a"},
 GeoWorkspace:{state,appendStreamBatch(_layer,items,tile){
  appended.push({tile,count:items.length});
  _layer.features.push(...items);
 },updateStreamStatus(){}},
 GWSystem:{api:async()=>({geojson:{features:[]},possiblyMore:false})}
};
const context={window,document:{getElementById:()=>node},
 AbortController,setInterval:()=>1,clearInterval(){},
 setTimeout,clearTimeout,requestAnimationFrame:f=>setImmediate(f),
 cancelAnimationFrame(){},console,
 performance:{now:()=>Date.now()}};
const source=fs.readFileSync("web/viewport-v08.js","utf8");
// Injection happens in TEST MEMORY only. Production code has no extra methods.
const instrumented=source.replace("window.GWViewport={",
 "window.__setTestContext=x=>{current=x}; window.__testQueueDraw=queueDraw; window.GWViewport={");
assert.notEqual(instrumented,source);
vm.runInNewContext(instrumented,context);
const ctx={doc:"map-a",cancelled:false,layers:[layer],zoom:12,key:"x",
 seen:new Map([["stream",new Set()]]),
 queue:[],packets:[],controllers:new Set(),active:0,raf:null,drawTimer:null,
 paused:false,finished:false,incomplete:false,lastUiRefresh:0,
 queuedFeatures:0,accepted:0,drawn:0,calls:0,commits:0,paintMsPerFeature:.03};
window.__setTestContext(ctx);
for(let page=0;page<3;page++){
 const items=Array.from({length:40},(_,i)=>({id:page*40+i+1}));
 window.__testQueueDraw(ctx,layer,items,"3:4");
}
const nap=t=>new Promise(r=>setTimeout(r,t));
(async()=>{
 assert.equal(appended.length,0,"pages are staged, not immediately drawn");
 assert.equal(ctx.queuedFeatures,120);
 await nap(75);
 assert.equal(appended.length,0,"Canvas must not repaint before micro-batch window");
 await nap(140);
 assert.equal(appended.length,1,"one merged commit for three source pages");
 assert.equal(appended[0].count,120);
 assert.equal(ctx.queuedFeatures,0);
 assert.equal(ctx.drawn,120);
 assert.equal(ctx.finished,true);
 assert.equal(layer.features.length,120);
 console.log("PASS source micro-batching: 3 reads -> 1 committed Canvas update (120 features)");
})().catch(e=>{console.error(e);process.exitCode=1});

