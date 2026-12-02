/* UI layout resize must never invalidate the active GDAL viewport epoch. */
"use strict";
const fs=require("fs"),vm=require("vm"),assert=require("node:assert/strict");
const handlers={};let center={lat:32,lng:118.7},size={x:1400,y:820};
let zoom=12,box=[118.1,33.8,118.6,34.1],reads=0,wholeRefresh=0;
const map={
 getCenter:()=>({...center}),getSize:()=>({...size}),getZoom:()=>zoom,
 getBounds:()=>({getWest:()=>box[0],getSouth:()=>box[1],getEast:()=>box[2],getNorth:()=>box[3]}),
 on:(event,callback)=>{handlers[event]=callback;}
};
const layer={id:"a",stream:true,visible:true,kind:"polygon",
 sourcePath:"fake.gdb",sourceLayer:"DBZD",sourceCount:378339,features:[]};
const state={map,layers:[layer],geo:new Map([["a",{clearLayers(){}}]]),csrf:"demo"};
const fakeNode={textContent:"",title:"",classList:{toggle(){}}};
const window={GWDocuments:{activeId:"map"},GeoWorkspace:{
 state,appendStreamBatch(l,features){l.features.push(...features);},
 updateStreamStatus(){},refresh(){wholeRefresh++;},attach(){}
},GWSystem:{api:async()=>{reads++;return {geojson:{features:[]},cursorSupported:true,nextCursor:null,possiblyMore:false};}}};
const context={window,document:{getElementById:()=>fakeNode},performance:{now:()=>Date.now()},
 AbortController,setInterval:fn=>{queueMicrotask(fn);return 1;},clearInterval(){},
 setTimeout,clearTimeout,requestAnimationFrame:cb=>setImmediate(cb),cancelAnimationFrame(){},console};
vm.runInNewContext(fs.readFileSync("web/viewport-v08.js","utf8"),context);
const nap=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await nap(20);assert(handlers.moveend,"viewport subscribes to Leaflet moveend");
 window.GWViewport.refresh();await nap(100);
 const first=window.GWViewport.metrics.generation,base=reads;
 assert(first,"initial viewport epoch exists");
 center={lat:32,lng:118.701};size={x:1120,y:620};
 handlers.moveend();await nap(230);
 assert.equal(window.GWViewport.metrics.generation,first,
  "Opening attribute table changes Leaflet size but must keep existing epoch");
 assert.equal(reads,base,"Layout resize must not issue extra source reads");
 assert.equal(wholeRefresh,0,"Map progress must not rebuild attribute table");
 center={lat:32,lng:118.711};box=[118.3,33.8,118.8,34.1];
 handlers.moveend();await nap(240);
 assert.notEqual(window.GWViewport.metrics.generation,first,
  "Actual pan must request a new viewport epoch");
 assert(reads>base,"Real pan requests new uncovered tiles");
 console.log("PASS viewport isolated: resize=no new GDAL epoch, pan=refresh, no global UI refresh");
})().catch(e=>{console.error(e);process.exitCode=1;});

