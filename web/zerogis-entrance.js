/* ZEROGIS spatial startup overlay.
 * Login -> immediately cover login -> native maximize -> real plugin
 * registrations and GIS readiness -> reveal. Not a skippable video.
 */
(()=>{
 "use strict";
 if(window.ZGEntrance)return;
 const root=document.getElementById("zg-entrance");
 const stage=document.getElementById("zg-entrance-stage");
 const count=document.getElementById("zg-entrance-preparation-count");
 const progress=document.getElementById("zg-entrance-progress");
 const bar=progress?.firstElementChild;
 const pluginDetail=document.getElementById("zg-entrance-plugin-detail");
 const rows={
  window:document.getElementById("zg-entrance-window"),
  plugins:document.getElementById("zg-entrance-plugin-count"),
  native:document.getElementById("zg-entrance-native"),
  qgis:document.getElementById("zg-entrance-qgis"),
  map:document.getElementById("zg-entrance-map")
 };
 // Eight visible horizontal blinds in ONE lightweight 2D surface.
 // Narrow logical backing buffer (width=10, height<=720) stretched via CSS
 // keeps GPU texture uploads under ~28 KB/frame (vs 33 MB at 4K DPR=2),
 // eliminating WebView2/DComp freezes and ghost 1px scanlines.
 const BAND_COUNT=8,STAGGER_MS=38,STRIP_DURATION_MS=320;
 const TOTAL_BLINDS_MS=STRIP_DURATION_MS+(BAND_COUNT-1)*STAGGER_MS;
 const BLIND_W=10;
 const createBlinds=className=>{
  const canvas=document.createElement("canvas");
  canvas.className=className;
  canvas.dataset.blindCount=String(BAND_COUNT);
  canvas.setAttribute("aria-hidden","true");
  canvas.width=BLIND_W;
  canvas.height=Math.min(720,Math.max(240,Math.round(window.innerHeight||720)));
  return canvas;
 };
 const reduced=()=>window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
 const palette=(mode,theme)=>{
  if(mode==="main")return [theme==="dark"?"#142338":"#edf3f8"];
  return theme==="dark"?["#0b3748","#101c2a"]:["#126479","#f7fafc"];
 };
 function paintBlinds(ctx,w,h,colors,elapsed){
  ctx.clearRect(0,0,w,h);
  const split=colors.length>1?4:w;
  for(let i=0;i<BAND_COUNT;i++){
   const p=Math.max(0,Math.min(1,(elapsed-i*STAGGER_MS)/STRIP_DURATION_MS));
   if(p>=1)continue;
   const eased=p*p*(3-2*p);
   const y=Math.floor(i*h/BAND_COUNT);
   const nextY=Math.ceil((i+1)*h/BAND_COUNT);
   const height=Math.max(0,Math.ceil((nextY-y)*(1-eased)));
   if(!height)continue;
   ctx.fillStyle=colors[0];
   if(colors.length===1){
    ctx.fillRect(0,y,w,height);
   }else{
    ctx.fillRect(0,y,split,height);
    ctx.fillStyle=colors[1];
    ctx.fillRect(split,y,w-split,height);
   }
  }
 }
 function runBlinds(canvas,colors,done,opts){
  const ctx=canvas.getContext("2d",{alpha:true});
  if(!ctx){done?.();return ()=>{};}
  const w=canvas.width,h=canvas.height;
  let stopped=false,raf=0,backup=0,start=0;
  const finish=()=>{
   if(stopped)return;
   stopped=true;cancelAnimationFrame(raf);clearTimeout(backup);
   done?.();
  };
  const frame=now=>{
   if(stopped)return;
   if(!canvas.isConnected){finish();return;}
   if(!start)start=now;
   const elapsed=Math.max(0,now-start);
   paintBlinds(ctx,w,h,colors,elapsed);
   if(elapsed>=TOTAL_BLINDS_MS){finish();return;}
   raf=requestAnimationFrame(frame);
  };
  if(!opts?.skipInitialPaint)paintBlinds(ctx,w,h,colors,0);
  raf=requestAnimationFrame(frame);
  backup=setTimeout(finish,TOTAL_BLINDS_MS+220);
  return ()=>{stopped=true;cancelAnimationFrame(raf);clearTimeout(backup);};
 }
 let startupBlinds=null,startupStop=null;
 const removeStartupBlinds=()=>{
  startupStop?.();startupStop=null;
  startupBlinds?.remove();startupBlinds=null;
 };
 let themeBlinds=null,themeStop=null,themeSequence=0,themeCommitRaf=0;
 const removeThemeBlinds=()=>{
  if(themeCommitRaf){cancelAnimationFrame(themeCommitRaf);themeCommitRaf=0;}
  themeStop?.();themeStop=null;
  themeBlinds?.remove();themeBlinds=null;
 };
 function switchTheme(oldTheme,newTheme,commit){
  const token=++themeSequence;
  removeThemeBlinds();
  if(oldTheme===newTheme||reduced()){commit();return;}
  const overlay=createBlinds("zg-theme-blinds");
  const context=document.getElementById("login-screen")?.hidden?"main":"login";
  const colors=palette(context,oldTheme);
  const ctx=overlay.getContext("2d",{alpha:true});
  if(!ctx){commit();return;}
  paintBlinds(ctx,overlay.width,overlay.height,colors,0);
  document.body.append(overlay);
  themeBlinds=overlay;
  themeCommitRaf=requestAnimationFrame(()=>{
   themeCommitRaf=0;
   if(token!==themeSequence||themeBlinds!==overlay)return;
   try{commit();}catch(error){removeThemeBlinds();throw error;}
   themeStop=runBlinds(overlay,colors,()=>{
    if(token===themeSequence&&themeBlinds===overlay)removeThemeBlinds();
   },{skipInitialPaint:true});
  });
 }
 window.ZGBlinds=Object.freeze({
  switchTheme,
  get active(){return Boolean(themeBlinds?.isConnected);},
  get count(){return themeBlinds?.isConnected?BAND_COUNT:0;}
 });
 let playing=false,readyForWorkspace=false,introFinished=false;
 let phases={};
 let generation=0,timers=[],resolveDone=null,currentPromise=null;
 const clear=()=>{for(const id of timers)clearTimeout(id);timers=[];};
 const setText=(el,text)=>{if(el&&el.textContent!==text)el.textContent=text;};
 const phaseKeys=Object.keys(rows);
 const labels={idle:"等待启动",pending:"正在准备",ready:"已就绪",unavailable:"准备失败",timeout:"准备超时"};
 const settled=state=>state==="ready"||state==="unavailable"||state==="timeout";
 function setPhase(key,state,text=labels[state]){
  phases[key]=state;
  if(rows[key]){
   rows[key].dataset.state=state;
   setText(rows[key],text);
  }
 }
 function renderProgress(){
  const done=phaseKeys.filter(key=>settled(phases[key])).length;
  setText(count,done+" / "+phaseKeys.length+" 项已处理");
  progress?.setAttribute("aria-valuenow",String(done));
  if(bar)bar.style.transform="scaleX("+(done/phaseKeys.length)+")";
 }
 function syncPlugins(snapshot){
  if(!playing||!snapshot)return;
  const data=snapshot;
  const total=Number.isInteger(data.total)&&data.total>=0?data.total:null;
  const loaded=Number.isInteger(data.loaded)?Math.max(0,data.loaded):0;
  const state=data.status==="ready"?"ready":data.status==="error"?"unavailable":"pending";
  const summary=total===null?(state==="pending"?"正在扫描":labels[state]):loaded+" / "+total+" 已注册";
  setPhase("plugins",state,state==="unavailable"&&total!==null?summary+" · 加载失败":summary);
  if(pluginDetail){
   pluginDetail.hidden=state!=="unavailable";
   setText(pluginDetail,state==="unavailable"?(data.lastError||"请查看系统诊断"):"");
  }
  renderProgress();
 }
 function finish(){
  if(!playing||!readyForWorkspace||!introFinished)return;
  playing=false;clear();
  removeStartupBlinds();
  const issues=phaseKeys.some(key=>phases[key]!=="ready");
  setText(stage,issues?"工作站可进入，部分组件未就绪":"工作站准备完成");
  root.classList.remove("is-playing");
  root.classList.add("is-exiting");
  timers.push(setTimeout(()=>{
   root.hidden=true;
   root.classList.remove("is-exiting");
   const next=resolveDone;
   resolveDone=null;
   currentPromise=null;
   clear();
   next?.();
  },reduced()?0:210));
 }
 function play(){
  if(!root)return Promise.resolve();
  if(currentPromise)return currentPromise;
  clear();
  removeStartupBlinds();
  generation++;
  playing=true;
  readyForWorkspace=false;
  introFinished=reduced();
  phases={};
  for(const key of phaseKeys)setPhase(key,"pending");
  renderProgress();
  root.hidden=false;
  root.classList.remove("is-exiting","is-playing","zg-blinds-opening","zg-blinds-done");
  setText(stage,"正在准备空间工作站");
  syncPlugins(window.GWExtensionLoader?.progress||
   {status:"discovering",total:null,loaded:0,failed:0,activeId:null});
  void root.offsetWidth;
  root.classList.add("is-playing");
  currentPromise=new Promise(resolve=>{resolveDone=resolve});
  const token=generation;
  const releaseStartup=()=>{
   if(token!==generation||!playing)return;
   removeStartupBlinds();
   root.classList.add("zg-blinds-done");
   root.classList.remove("zg-blinds-opening");
   introFinished=true;
   finish();
  };
  if(!introFinished){
   startupBlinds=createBlinds("zg-entrance-blinds");
   root.append(startupBlinds);
   root.classList.add("zg-blinds-opening");
   startupStop=runBlinds(startupBlinds,
    palette("login",document.documentElement.dataset.gwTheme||"light"),releaseStartup);
  }
  return currentPromise;
 }
 function nativeReady(){
  if(playing){setPhase("window","ready");renderProgress();}
 }
 function pluginsComplete(error){
  if(!settled(phases.plugins))syncPlugins({status:error?"error":"ready",lastError:error,total:null});
 }
 function runtimeStatus(status){
  if(!playing)return;
  for(const key of ["qgis","native"])setPhase(key,status[key]||"pending");
  renderProgress();
 }
 function mapReady(){
  if(playing){setPhase("map","ready");renderProgress();}
 }
 function ready(){
  if(!playing)return currentPromise||Promise.resolve();
  readyForWorkspace=true;
  finish();
  return currentPromise||Promise.resolve();
 }
 function cancel(){
  if(!root)return;
  generation++;
  playing=false;readyForWorkspace=false;introFinished=false;
  clear();
  removeStartupBlinds();
  root.hidden=true;
  root.classList.remove("is-playing","is-exiting","zg-blinds-opening","zg-blinds-done");
  const next=resolveDone;
  resolveDone=null;currentPromise=null;
  next?.();
 }
 document.addEventListener("zg:plugin-progress",event=>syncPlugins(event.detail));
 window.ZGEntrance=Object.freeze({
  play,ready,cancel,nativeReady,pluginsComplete,runtimeStatus,mapReady,
  get isPlaying(){return playing;}
 });
})();
