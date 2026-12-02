/* GIS viewport read and JSON parse worker; Leaflet remains on the UI thread. */
"use strict";
const pending=new Map();
self.onmessage=async({data})=>{
 if(!data||!Number.isSafeInteger(data.id))return;
 const id=data.id;
 if(data.type==="cancel"){pending.get(id)?.abort();return;}
 if(data.type!=="read")return;
 const ctrl=new AbortController();pending.set(id,ctrl);
 let httpStatus=0;
 try{
  const response=await fetch("/api/fs/viewport",{
   method:"POST",credentials:"same-origin",signal:ctrl.signal,
   headers:{"Accept":"application/json","Content-Type":"application/json",
    "X-CSRF-Token":data.csrf||""},
   body:JSON.stringify(data.payload)
  });
  // JSON parsing happens in this worker, not on the interactive map thread.
  httpStatus=response.status;
  const raw=await response.text(),result=JSON.parse(raw);
  if(!response.ok)throw Error(result.error||"GIS读取失败（HTTP "+response.status+"）");
  self.postMessage({type:"result",id,data:result});
 }catch(error){
  self.postMessage({type:"error",id,status:httpStatus,aborted:error.name==="AbortError"||httpStatus===409,
   message:error.message||"GIS线程读取失败"});
 }finally{pending.delete(id);}
};
