/* ZEROGIS draw draft preview: one SVG overlay, no WebGL GeoJSON setData per move. */
(()=>{"use strict";
if(window.GWDrawPreview)return;
let map=null,kind=null,cursor=null,awaitNextClick=false;
const S=()=>window.GeoWorkspace?.state;
function attach(m){map=m;window.GWLivePreview?.attach(m);}
function cancel(){
 kind=null;cursor=null;awaitNextClick=false;
 window.GWLivePreview?.clear();
 map?.getContainer()?.classList.remove("gw-draft-preview");
}
function begin(type){
 cancel();
 if(!map||!["point","line","polygon"].includes(type))return;
 kind=type;awaitNextClick=false;map.getContainer().classList.add("gw-draft-preview");
 window.GWLivePreview?.showPath(kind,[],null);
}
function points(){return (S()?.coords||[]).map(([lng,lat])=>L.latLng(lat,lng));}
function redraw(){if(kind)window.GWLivePreview?.showPath(kind,points(),cursor);}
function onMove(latlng){
 if(!kind||!latlng||awaitNextClick)return;
 cursor=latlng;
 // GWLivePreview schedules ONE RAF. No nested RAF or expensive WebGL layer rebuild.
 redraw();
}
function onClick(){
 if(!kind)return;
 // A completed gesture stays visually clean until the first NEW vertex.
 // Do not resurrect its old cursor or polyline on the next mousemove.
 if(awaitNextClick){awaitNextClick=false;cursor=null;}
 redraw();
}
function finish(){
 if(!kind)return;
 cursor=null;awaitNextClick=true;
 window.GWLivePreview?.clear();
}
function normalize(raw,minimum=1){
 if(!map)return raw;
 const clean=[];
 for(const c of raw){
  if(!Array.isArray(c)||c.length<2||!c.every(Number.isFinite))continue;
  const p=map.latLngToContainerPoint(L.latLng(c[1],c[0]));
  if(clean.length){
   const last=clean[clean.length-1];
   const previous=map.latLngToContainerPoint(L.latLng(last[1],last[0]));
   if(p.distanceTo(previous)<=3)continue;
  }
  clean.push(c);
 }
 return clean;
}
window.GWDrawPreview=Object.freeze({attach,begin,cancel,finish,onMove,onClick,normalize,
 get active(){return kind;},get points(){return points().length;},
 get hasOverlay(){return Boolean(kind&&window.GWLivePreview?.visible);}});
})();