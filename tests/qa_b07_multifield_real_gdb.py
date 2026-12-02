"""Real read-only GDB -> C++ MVT -> original FID field-by-field check."""
import os,sys,math,base64,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
import gis_core_client as c
path=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
layer="CBJYQZD"
def var(b,i):
 val=0;shift=0
 while True:
  if i>=len(b) or shift>70:raise ValueError("malformed protobuf varint")
  x=b[i];i+=1;val|=(x&127)<<shift;shift+=7
  if x<128:return val,i
def props(b):
 i=0;out=[]
 while i<len(b):
  key,i=var(b,i);field=key>>3;wire=key&7
  if wire==0:v,i=var(b,i)
  elif wire==2:
   size,i=var(b,i);v=b[i:i+size];i+=size
  elif wire==1:v=b[i:i+8];i+=8
  elif wire==5:v=b[i:i+4];i+=4
  else:raise ValueError("MVT bad wire")
  out.append((field,v))
 return out
def decode(data):
 layers=[v for k,v in props(data) if k==3]
 answer=[]
 for layer_packet in layers:
  items=props(layer_packet)
  keys=[v.decode() for k,v in items if k==3]
  vals=[]
  for k,v in items:
   if k!=4:continue
   fields=props(v)
   val=next((w.decode("utf-8","replace") for field,w in fields if field==1),None)
   if val is None:
    val=next((float("nan") for field,w in fields if field in (2,3,4,5,6)),None)
   vals.append(val)
  ft=[]
  for k,v in items:
   if k!=2:continue
   fields=props(v)
   fid=next((w for field,w in fields if field==1),None)
   packed=next((w for field,w in fields if field==2),b"")
   tags=[];i=0
   while i<len(packed):
    val,i=var(packed,i);tags.append(val)
   row={}
   for idx in range(0,len(tags)-1,2):
    if tags[idx]<len(keys) and tags[idx+1]<len(vals):
     row[keys[tags[idx]]]=vals[tags[idx+1]]
   ft.append((fid,row))
  answer.append((keys,ft))
 return answer
def tilexy(lon,lat,z):
 n=2**z
 return int((lon+180)/360*n),int((1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n)
def allcoords(raw):
 if not isinstance(raw,list):return
 if len(raw)>=2 and all(isinstance(x,(int,float)) for x in raw[:2]):
  yield raw[:2]
 else:
  for sub in raw:
   yield from allcoords(sub)
def run():
 files=list(path.iterdir());onlyfiles=[p for p in files if p.is_file()]
 original=(len(onlyfiles),sum(p.stat().st_size for p in onlyfiles))
 item=c.call("feature",path=str(path),layer=layer,fid=1)
 expected=[item["properties"]["ZDDM"],item["properties"]["BDCDYH"]]
 print("REAL_SOURCE_FID",item["id"],"ZDDM",expected[0],"BDCDYH",expected[1])
 xy=list(allcoords(item["geometry"]["coordinates"]))
 lon=sum(q[0] for q in xy)/len(xy)
 lat=sum(q[1] for q in xy)/len(xy)
 success=False
 for z in (15,16,17):
  x,y=tilexy(lon,lat,z)
  response=c.call("tile",path=str(path),layer=layer,z=z,x=x,y=y,
        label_field="ZDDM",label_fields=["ZDDM","BDCDYH"])
  data=base64.b64decode(response["contentBase64"],validate=True)
  packets=decode(data)
  found=[]
  for keys,rows in packets:
   for fid,values in rows:
    if fid==1:found.append((keys,values))
  print("TILE",z,x,y,"features",response.get("featureCount"),"bytes",len(data),"source_fid1",len(found),
        "label_keys",sorted(set(k for keys,rows in packets for k in keys if k.startswith("__gw_label"))))
  for keys,values in found:
   if values.get("__gw_label")==expected[0] and values.get("__gw_label_1")==expected[1]:
    print("REAL_GDB_MULTIFIELD_FID1_MATCH",z,"fid",1,repr(values))
    success=True;break
  if success:break
 if not success:raise RuntimeError("Fid1 multi-field MVT projection did not match source")
 # Legacy single field must remain identical to old key naming.
 response=c.call("tile",path=str(path),layer=layer,z=z,x=x,y=y,label_field="ZDDM")
 rows=decode(base64.b64decode(response["contentBase64"],validate=True))
 keys=[k for packet,_ in rows for k in packet]
 assert "__gw_label" in keys and "__gw_label_1" not in keys
 legacy=next((v for _,rs in rows for fid,v in rs if fid==1),{})
 assert legacy.get("__gw_label")==expected[0],legacy
 # Verify no source files written in the test (count/size; SHA samples are separate).
 files2=[p for p in path.iterdir() if p.is_file()]
 after=(len(files2),sum(p.stat().st_size for p in files2))
 assert original==after,(original,after)
 print("REAL_GDB_LEGACY_SINGLE_FIELD_PASS","READONLY_TOTAL",after)
if __name__=="__main__":run()
