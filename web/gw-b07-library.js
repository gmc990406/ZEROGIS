/* B07 named offline symbol library: bounded, workstation-local JSON presets only.
 * Domain storage, not a second UI manager, plugin loader or server.
 * The existing GWStyle07.importPreset performs final type/field validation. */
(()=>{"use strict";
const KEY="zerogis-b07-symbol-library-v1";
const TYPES=["point","line","polygon"],MAX_ENTRIES=64,MAX_SIZE=131072;
function name(value){
 if(typeof value!=="string"||value!==value.trim()||!value||[...value].length>48||
  /[\u0000-\u001f\u007f]/.test(value))throw Error("符号名称必须为1～48个有效字符");
 return value;
}
function kind(value){if(!TYPES.includes(value))throw Error("符号图层类型无效");return value;}
function preset(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||value.schema!=="zerogis.symbol-preset"||
   value.version!==1)throw Error("符号预设格式不支持");
 const payload=JSON.stringify(value);
 if(payload.length>16384)throw Error("单个符号预设不能超过16KiB");
 return JSON.parse(payload);
}
function normalize(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||raw.schema!=="zerogis.symbol-library"||
    raw.version!==1||!Array.isArray(raw.entries)||raw.entries.length>MAX_ENTRIES)
  throw Error("符号库文件格式无效");
 const keys=Object.keys(raw).sort().join(",");
 if(keys!=="entries,schema,version")throw Error("符号库包含未知字段");
 const seen=new Set();
 const entries=raw.entries.map(row=>{
  if(!row||typeof row!=="object"||Array.isArray(row)||
      Object.keys(row).sort().join(",")!=="kind,name,preset")throw Error("命名符号结构无效");
  const n=name(row.name),k=kind(row.kind),p=preset(row.preset),id=k+"\u0000"+n.toLowerCase();
  if(seen.has(id))throw Error("命名符号重复");
  seen.add(id);
  return {name:n,kind:k,preset:p};
 });
 const result={schema:"zerogis.symbol-library",version:1,entries};
 if(JSON.stringify(result).length>MAX_SIZE)throw Error("符号库不能超过128KiB");
 return result;
}
function empty(){return {schema:"zerogis.symbol-library",version:1,entries:[]};}
function read(){
 if(typeof localStorage==="undefined")throw Error("当前环境无法访问本地样式库");
 const data=localStorage.getItem(KEY);
 if(!data)return empty();
 if(data.length>MAX_SIZE)throw Error("本地符号库已超过容量限制");
 return normalize(JSON.parse(data));
}
function write(data){
 const valid=normalize(data);
 if(typeof localStorage==="undefined")throw Error("本地样式库存储不可用");
 try{localStorage.setItem(KEY,JSON.stringify(valid));}
 catch(_){throw Error("本地样式库空间不足或禁止写入");}
 return valid;
}
function list(type){const rows=read().entries;return (type?rows.filter(x=>x.kind===kind(type)):rows).map(x=>({name:x.name,kind:x.kind}));}
function save(label,type,value){
 const n=name(label),k=kind(type),p=preset(value),data=read();
 const index=data.entries.findIndex(x=>x.kind===k&&x.name.toLowerCase()===n.toLowerCase());
 const row={name:n,kind:k,preset:p};
 if(index>=0)data.entries[index]=row;
 else data.entries.push(row);
 return write(data);
}
function get(label,type){
 const k=kind(type),n=name(label);
 const row=read().entries.find(x=>x.kind===k&&x.name.toLowerCase()===n.toLowerCase());
 return row?JSON.parse(JSON.stringify(row.preset)):null;
}
function remove(label,type){
 const k=kind(type),n=name(label),data=read(),initial=data.entries.length;
 data.entries=data.entries.filter(x=>!(x.kind===k&&x.name.toLowerCase()===n.toLowerCase()));
 if(data.entries.length===initial)return false;
 write(data);return true;
}
function importLibrary(raw,merge=false){
 const incoming=normalize(raw);
 if(!merge)return write(incoming);
 const data=read();
 for(const row of incoming.entries){
  const index=data.entries.findIndex(x=>x.kind===row.kind&&x.name.toLowerCase()===row.name.toLowerCase());
  if(index>=0)data.entries[index]=row;
  else data.entries.push(row);
 }
 return write(data);
}
window.GWB07Library=Object.freeze({KEY,normalize,list,read,save,get,remove,importLibrary});
})();