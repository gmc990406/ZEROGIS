/* Shared screen-space GIS preview: no MapLibre source churn on mouse movement. */
(()=>{"use strict";
if(window.GWLivePreview)return;
const NS="http://www.w3.org/2000/svg";
let map=null,svg,rect,poly,fill,dots,cursor,label,mode=null,points=[],hover=null,anchor=null,end=null,raf=0;
let layoutDirty=true,fixedDirty=true,fixedLength=0,projected=[],fixedCoords="",movingNode=null,adjacent=[];
const dirtyNodes=new Set();
const stats={frames:0,updates:0};
const ok=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng);
const make=(tag,cls,root)=>{const n=document.createElementNS(NS,tag);n.setAttribute("class",cls);root.append(n);return n;};
const show=(n,yes)=>n.style.display=yes?"":"none";
function attach(m){
 if(!m||m===map&&svg?.isConnected)return;
 if(map){map.raw?.off?.("move",layout);map.raw?.off?.("resize",layout);}
 svg?.remove();map=m;svg=make("svg","gw-live-preview",m.getContainer());
 svg.setAttribute("aria-hidden","true");svg.setAttribute("focusable","false");
 rect=make("rect","gw-live-box",svg);fill=make("polygon","gw-live-fill",svg);
 poly=make("polyline","gw-live-line",svg);dots=make("g","gw-live-vertices",svg);
 cursor=make("circle","gw-live-cursor",svg);cursor.setAttribute("r","4");
 label=make("text","gw-live-label",svg);svg.style.display="none";
 layoutDirty=fixedDirty=true;
 m.raw?.on?.("move",layout);m.raw?.on?.("resize",layout);
 schedule();
}
function proj(p){
 if(!ok(p)||!map)return null;
 const q=map.latLngToContainerPoint(p);
 return Number.isFinite(q.x)&&Number.isFinite(q.y)?q:null;
}
function schedule(){if(!mode||!svg||raf)return;raf=requestAnimationFrame(()=>{raf=0;render();});}
function layout(){layoutDirty=fixedDirty=true;schedule();}
const coordinate=p=>p.x.toFixed(1)+","+p.y.toFixed(1);
function placeDot(index){
 const dot=dots.children[index],point=projected[index];
 show(dot,!!point);
 if(point){dot.setAttribute("cx",point.x);dot.setAttribute("cy",point.y);}
}
function render(){
 if(!mode||!map||!svg)return;
 stats.frames++;svg.style.display="";
 if(layoutDirty){const sz=map.getSize();svg.setAttribute("viewBox","0 0 "+Math.max(1,sz.x)+" "+Math.max(1,sz.y));layoutDirty=false;}
 if(mode==="box"){
  const sz=map.getSize(),a=proj(anchor),b=proj(end||anchor);
  show(poly,false);show(fill,false);show(dots,false);show(cursor,false);
  if(!a||!b){show(rect,false);show(label,false);return;}
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y),w=Math.abs(b.x-a.x),h=Math.abs(b.y-a.y);
  show(rect,true);for(const [key,v] of Object.entries({x,y,width:w,height:h}))rect.setAttribute(key,v);
  show(label,w>12&&h>12);
  label.textContent=Math.round(w)+" × "+Math.round(h)+" px";
  label.setAttribute("x",Math.max(15,Math.min(x+w+8,sz.x-75)));
  label.setAttribute("y",Math.max(17,Math.min(y+h-8,sz.y-9)));
  return;
 }
 show(rect,false);show(label,false);
 if(fixedDirty){
  projected=points.map(proj);
  if(mode!=="nodes"){projected=projected.filter(Boolean);fixedCoords=projected.map(coordinate).join(" ");}
  const count=mode==="nodes"?projected.length:Math.min(projected.length,256);
  while(dots.children.length<count){const dot=make("circle","gw-live-vertex",dots);dot.setAttribute("r","3.7");}
  while(dots.children.length>count)dots.lastChild.remove();
  for(let i=0;i<count;i++)placeDot(i);
  fixedDirty=false;
 }else if(mode==="nodes"){
  for(const index of dirtyNodes){projected[index]=proj(points[index]);placeDot(index);}
 }
 dirtyNodes.clear();
 show(dots,!!projected.length);
 if(mode==="nodes"){
  const center=projected[movingNode],previous=projected[adjacent[0]],next=projected[adjacent[1]];
  const segments=center?[previous,center,next].filter(Boolean):[];
  show(poly,segments.length>=2);if(segments.length>=2)poly.setAttribute("points",segments.map(coordinate).join(" "));
  show(fill,false);show(cursor,false);
  return;
 }
 const last=proj(hover),count=projected.length+(last?1:0);
 const coords=last?(fixedCoords?fixedCoords+" ":"")+coordinate(last):fixedCoords;
 show(poly,count>=2);if(count>=2)poly.setAttribute("points",coords);
 const area=["polygon","area","selectpolygon"].includes(mode)&&count>=3;
 show(fill,area);if(area)fill.setAttribute("points",coords);
 show(cursor,!!last);
 if(last){cursor.setAttribute("cx",last.x);cursor.setAttribute("cy",last.y);}
}
function showBox(a,b){
 if(!map||!ok(a))return;
 mode="box";anchor=a;end=ok(b)?b:a;points=[];hover=null;stats.updates++;schedule();
}
function showPath(type,fixed=[],last=null,reuseFixed=false){
 if(!map||!["point","line","polygon","selectpolygon","area","distance"].includes(type))return;
 if(!Array.isArray(fixed))fixed=[];
 if(!reuseFixed||mode!==type||points!==fixed||fixedLength!==fixed.length)fixedDirty=true;
 mode=type;points=fixed;hover=ok(last)?last:null;anchor=end=null;stats.updates++;schedule();
 fixedLength=points.length;
}
function showNodes(fixed){
 mode="nodes";points=fixed;hover=anchor=end=null;
 fixedDirty=true;movingNode=null;adjacent=[];dirtyNodes.clear();stats.updates++;schedule();
}
function moveNode(index,point,neighbors,alias){
 if(mode!=="nodes"||!points[index]||!ok(point))return;
 points[index]=point;dirtyNodes.add(index);
 if(points[alias]){points[alias]=point;dirtyNodes.add(alias);}
 movingNode=index;adjacent=neighbors;stats.updates++;schedule();
}
function clear(){
 mode=null;anchor=end=hover=null;points=[];
 fixedDirty=true;fixedLength=0;projected=[];fixedCoords="";movingNode=null;adjacent=[];dirtyNodes.clear();
 if(raf){cancelAnimationFrame(raf);raf=0;}
 if(svg)svg.style.display="none";
 // Erase stale SVG geometry too, not merely its visibility flag.
 rect?.setAttribute("width","0");rect?.setAttribute("height","0");
 poly?.setAttribute("points","");fill?.setAttribute("points","");
 dots?.replaceChildren();
 if(cursor)cursor.style.display="none";
}
window.GWLivePreview=Object.freeze({attach,showBox,showPath,showNodes,moveNode,clear,
 get active(){return mode;},get visible(){return Boolean(mode&&svg&&svg.style.display!=="none");},get stats(){return {...stats};}});
})();
