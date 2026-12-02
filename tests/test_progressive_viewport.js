/* Behavioral regression: same-zoom pan preserves streamed layers and covered tiles.
 * Run: node tests/test_progressive_viewport.js
 */
"use strict";
const fs=require("fs"),vm=require("vm"),assert=require("node:assert/strict");
let zoom=12,box=[118.1,33.8,118.6,34.1],reads=0,clears=0;
const bounds=()=>({getWest:()=>box[0],getSouth:()=>box[1],getEast:()=>box[2],getNorth:()=>box[3]});
const layer={id:"stream",stream:true,visible:true,kind:"polygon",sourcePath:"dummy.gdb",
 sourceLayer:"DBZD",sourceCount:378339,features:[]};
const group={clearLayers:()=>clears++};
const state={layers:[layer],geo:new Map([[layer.id,group]]),csrf:"test",
 map:{getZoom:()=>zoom,getBounds:bounds,on:()=>{}}};
const node={textContent:"",title:"",classList:{toggle(){}}};
const window={GWDocuments:{activeId:"doc"},
 GeoWorkspace:{state,appendStreamBatch(l,features){l.features.push(...features);},refresh(){},attach(){}},
 GWSystem:{api:async()=>{reads++;return {geojson:{features:[]},possiblyMore:false,
   cursorSupported:true,nextCursor:null};}}};
const context={window,document:{getElementById:()=>node},performance:{now:()=>Date.now()},
 AbortController,setInterval:()=>1,clearInterval(){},setTimeout,clearTimeout,
 requestAnimationFrame:cb=>setImmediate(cb),cancelAnimationFrame(){},console};
const source=fs.readFileSync("web/viewport-v08.js","utf8");
vm.runInNewContext(source,context);
const settle=()=>new Promise(resolve=>setTimeout(resolve,70));
(async()=>{
 window.GWViewport.refresh();await settle();
 const baseline=reads,originalClears=clears;
 assert(baseline>0&&layer._gwCovered.size>0,"initial view has covered tiles");
 box=[118.3,33.8,118.8,34.1];
 window.GWViewport.refresh();await settle();
 assert(reads>baseline,"panning must query newly uncovered area");
 assert.equal(clears,originalClears,"same zoom pan must NOT clear existing canvas");
 const afterPan=reads;
 window.GWViewport.refresh();await settle();
 assert.equal(reads,afterPan,"covered tiles must not be queried a second time");
 zoom=13;window.GWViewport.refresh();await settle();
 assert(clears>originalClears,"zoom must start a new geometry viewport");
 console.log("PASS incremental pan:",baseline,"initial tiles,",afterPan-baseline,
  "additional tile requests, zero duplicate reads/clears while panning");
})().catch(error=>{console.error(error);process.exitCode=1});

