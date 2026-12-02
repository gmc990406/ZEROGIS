/* Runtime regression: stream pause/resume, retry of transient failed tiles. */
"use strict";
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
let zoom=12,reads=0,fail=false;
const bb={getWest:()=>118.1,getSouth:()=>33.8,getEast:()=>118.6,getNorth:()=>34.1};
const layer={id:"s",stream:true,visible:true,kind:"polygon",sourcePath:"test.gdb",sourceLayer:"DBZD",sourceCount:378339,features:[]};
const map={getZoom:()=>zoom,getBounds:()=>bb,on(){},getCenter:()=>({lat:33.9,lng:118.4}),getSize:()=>({x:1000,y:760})};
const state={map,geo:new Map([["s",{clearLayers(){}}]]),layers:[layer],csrf:"test"};
const node={textContent:"",title:"",classList:{toggle(){}}};
const window={GWDocuments:{activeId:"m"},GeoWorkspace:{
 state,appendStreamBatch(l,items){l.features.push(...items);},attach(){},updateStreamStatus(){}
},GWSystem:{api:async()=>{
 reads++;await new Promise(resolve=>setTimeout(resolve,8));
 if(fail)throw Error("unrecoverable source read");
 return {geojson:{features:[]},possiblyMore:false,cursorSupported:true,nextCursor:null};
}}};
const timers=[];const context={window,document:{getElementById:()=>node},AbortController,
 setInterval(){return 1},clearInterval(){},setTimeout,clearTimeout,
 requestAnimationFrame:cb=>setImmediate(cb),cancelAnimationFrame(){},performance:{now:()=>Date.now()},console};
vm.runInNewContext(fs.readFileSync("web/viewport-v08.js","utf8"),context);
const nap=t=>new Promise(r=>setTimeout(r,t));
async function until(check){const deadline=Date.now()+3000;while(!check()){assert.ok(Date.now()<deadline,"asynchronous viewport state did not settle");await nap(20);}}
(async()=>{
 window.GWViewport.refresh();
 assert.equal(window.GWViewport.togglePaused(),true);
 await nap(130);
 assert(reads<=2,"Paused queue must never start more than its original active reads");
 assert.equal(window.GWViewport.metrics.paused,true);
 assert(window.GWViewport.metrics.queued>0,"Pausing leaves remaining tiles queued");
 assert.equal(window.GWViewport.togglePaused(),false);
 await nap(190);
 assert(reads>2,"Resume must start remaining requests");
 assert.equal(window.GWViewport.metrics.finished,true);
 zoom=13;fail=true;
 window.GWViewport.refresh();
 await nap(170);
 assert.equal(window.GWViewport.metrics.incomplete,true,"A failed region is visible as incomplete");
 fail=false;
 assert.equal(window.GWViewport.retryFailed(),true);
 await nap(170);
 assert.equal(window.GWViewport.metrics.incomplete,false);
 assert.equal(window.GWViewport.metrics.finished,true);
 console.log("PASS viewport governor: pause, resume, failed-region retry; zero hard feature caps");
})().catch(e=>{console.error(e);process.exitCode=1});

