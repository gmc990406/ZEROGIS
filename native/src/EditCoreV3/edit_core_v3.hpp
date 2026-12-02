// Durable edit history, source capabilities and commit coordinator.
// Incremental encrypted SQLite journal; no application row/history count limit.
#pragma once
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <wincrypt.h>
#include <sqlite3.h>
#include <filesystem>
#include <chrono>
#include <unordered_map>
#include <functional>
#include "editor_ops.hpp"
#include "original_db.hpp"
#pragma comment(lib,"Crypt32.lib")
#pragma comment(lib,"Advapi32.lib")
namespace gweditcore {
using namespace gwedit;
inline J parse(const std::string& text){CPLJSONDocument d;need(d.LoadMemory(text),"WORKSPACE_CORRUPT","编辑工作区数据无法解析，原文件保留");return d.GetRoot();}
inline J nil(){J j;j.Deinit();return j;}
inline std::string hash(const std::string& bytes){
 HCRYPTPROV c=0;HCRYPTHASH h=0;
 need(CryptAcquireContextW(&c,nullptr,nullptr,PROV_RSA_AES,CRYPT_VERIFYCONTEXT)!=0,"CRYPTO_FAILED","无法初始化编辑数据保护");
 if(!CryptCreateHash(c,CALG_SHA_256,0,0,&h)){CryptReleaseContext(c,0);throw Failure("CRYPTO_FAILED","无法初始化工作区摘要");}
 bool ok=CryptHashData(h,reinterpret_cast<const BYTE*>(bytes.data()),DWORD(bytes.size()),0)!=0;
 BYTE raw[32];DWORD size=32;ok=ok&&CryptGetHashParam(h,HP_HASHVAL,raw,&size,0);
 CryptDestroyHash(h);CryptReleaseContext(c,0);need(ok,"CRYPTO_FAILED","工作区摘要失败");
 std::string out;const char* a="0123456789abcdef";for(auto b:raw){out+=a[b>>4];out+=a[b&15];}return out;
}
inline std::string protect(const std::string& value,bool decode=false){
 DATA_BLOB in{DWORD(value.size()),reinterpret_cast<BYTE*>(const_cast<char*>(value.data()))},out{};
 const bool ok=decode?CryptUnprotectData(&in,nullptr,nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out):CryptProtectData(&in,L"ZEROGIS edit workspace",nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out);
 need(ok,"WORKSPACE_PROTECTION_FAILED","无法保护或解密编辑工作区，原文件保留");
 std::string result(reinterpret_cast<char*>(out.pbData),out.cbData);LocalFree(out.pbData);return result;
}
inline J canonicalProperties(const J& props){std::map<std::string,J> fields;for(const auto& v:props.GetChildren())fields.emplace(v.GetName(),v);J result;for(const auto& item:fields)result.Add(item.first,item.second);return result;}
inline bool sourceMatches(OGRFeature* actual,const J& expected){return json(canonicalProperties(properties(actual)))==json(canonicalProperties(expected["properties"]))&&hex(actual->GetGeometryRef())==expected.GetString("wkbHex");}
struct Stmt{
 sqlite3* db;sqlite3_stmt* p=nullptr;
 Stmt(sqlite3* d,const char* sql):db(d){need(sqlite3_prepare_v2(d,sql,-1,&p,nullptr)==SQLITE_OK,"WORKSPACE_IO","无法准备编辑工作区操作");}
 ~Stmt(){if(p)sqlite3_finalize(p);}Stmt(const Stmt&)=delete;Stmt& operator=(const Stmt&)=delete;
 void text(int i,const std::string& v){need(sqlite3_bind_text64(p,i,v.data(),v.size(),SQLITE_TRANSIENT,SQLITE_UTF8)==SQLITE_OK,"WORKSPACE_IO","工作区参数失败");}
 void blob(int i,const std::string& v){need(sqlite3_bind_blob64(p,i,v.data(),v.size(),SQLITE_TRANSIENT)==SQLITE_OK,"WORKSPACE_IO","工作区数据失败");}
 void number(int i,sqlite3_int64 v){sqlite3_bind_int64(p,i,v);}
 bool next(){int n=sqlite3_step(p);need(n==SQLITE_ROW||n==SQLITE_DONE,"WORKSPACE_IO","编辑工作区磁盘不可用，本次命令未发布");return n==SQLITE_ROW;}
 void run(){need(!next(),"WORKSPACE_IO","工作区操作返回异常");}
 std::string str(int i){auto* data=sqlite3_column_blob(p,i);int n=sqlite3_column_bytes(p,i);return data?std::string(static_cast<const char*>(data),n):"";}
 sqlite3_int64 integer(int i){return sqlite3_column_int64(p,i);}
};
struct Store{
 sqlite3* db=nullptr;std::string path;HANDLE ownerLease=nullptr;
 explicit Store(const std::string& p):path(p){
  auto leaseName=std::string("Local\\ZEROGIS.EditWorkspace.")+hash(p);
  ownerLease=CreateMutexA(nullptr,TRUE,leaseName.c_str());const auto leaseError=GetLastError();
  need(ownerLease!=nullptr,"WORKSPACE_BUSY","无法取得编辑工作区所有权");
  if(leaseError==ERROR_ALREADY_EXISTS){CloseHandle(ownerLease);ownerLease=nullptr;throw Failure("WORKSPACE_BUSY","此编辑工作区由另一个程序实例管理，请在原实例结束编辑");}

  if(sqlite3_open_v2(p.c_str(),&db,SQLITE_OPEN_READWRITE|SQLITE_OPEN_CREATE|SQLITE_OPEN_FULLMUTEX,nullptr)!=SQLITE_OK){
   if(db)sqlite3_close(db);db=nullptr;ReleaseMutex(ownerLease);CloseHandle(ownerLease);ownerLease=nullptr;throw Failure("WORKSPACE_IO","无法打开编辑工作区");
  }
  sqlite3_busy_timeout(db,10000);
  try{exec("PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON;PRAGMA cache_size=-16384;PRAGMA mmap_size=0;PRAGMA temp_store=FILE;");
  exec("CREATE VIRTUAL TABLE IF NOT EXISTS edit_bounds USING rtree(recordId,minX,maxX,minY,maxY);");
  exec("CREATE TABLE IF NOT EXISTS units(id TEXT PRIMARY KEY,gid TEXT NOT NULL,meta BLOB NOT NULL,revision INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'clean',plan BLOB);"
       "CREATE TABLE IF NOT EXISTS blobs(id TEXT PRIMARY KEY,data BLOB NOT NULL);CREATE TABLE IF NOT EXISTS bound_versions(recordId INTEGER PRIMARY KEY,signature TEXT NOT NULL);"
       "CREATE TABLE IF NOT EXISTS records(unit TEXT NOT NULL,fid TEXT NOT NULL,base TEXT NOT NULL,current TEXT NOT NULL,PRIMARY KEY(unit,fid));"
       "CREATE TABLE IF NOT EXISTS commands(seq INTEGER PRIMARY KEY AUTOINCREMENT,gid TEXT NOT NULL,unit TEXT NOT NULL,cid TEXT NOT NULL,digest TEXT NOT NULL,label TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,UNIQUE(unit,cid));"
       "CREATE TABLE IF NOT EXISTS patches(seq INTEGER NOT NULL,unit TEXT NOT NULL,fid TEXT NOT NULL,before TEXT NOT NULL,after TEXT NOT NULL,PRIMARY KEY(seq,unit,fid));"
       "CREATE INDEX IF NOT EXISTS commands_group ON commands(gid,active,seq);"
       "CREATE INDEX IF NOT EXISTS records_unit ON records(unit);"
       "CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,unit TEXT NOT NULL,label TEXT NOT NULL,revision INTEGER NOT NULL);"
       "PRAGMA user_version=3;");
  }catch(...){sqlite3_close(db);db=nullptr;if(ownerLease){ReleaseMutex(ownerLease);CloseHandle(ownerLease);ownerLease=nullptr;}throw;}
 }
 ~Store(){if(db)sqlite3_close(db);if(ownerLease){ReleaseMutex(ownerLease);CloseHandle(ownerLease);}}
 void exec(const char* sql){need(sqlite3_exec(db,sql,nullptr,nullptr,nullptr)==SQLITE_OK,"WORKSPACE_IO","编辑工作区写入失败，已保留此前内容");}
 std::string put(const std::string& value){
  const auto key=hash(value);Stmt exists(db,"SELECT 1 FROM blobs WHERE id=?");exists.text(1,key);
  if(!exists.next()){auto encrypted=protect(value);Stmt q(db,"INSERT INTO blobs(id,data) VALUES(?,?)");q.text(1,key);q.blob(2,encrypted);q.run();}return key;
 }
 std::string get(const std::string& key){if(key.empty())return "";Stmt q(db,"SELECT data FROM blobs WHERE id=?");q.text(1,key);need(q.next(),"WORKSPACE_CORRUPT","编辑工作区引用不存在，原文件保留");return protect(q.str(0),true);}
 std::string intern(J r){
  if(!r.IsValid()||r.GetType()==J::Type::Null)return "";
  auto wkb=r.GetString("wkbHex");J canonical;
  canonical.Add("fid",r.GetString("fid"));canonical.Add("id",r.GetString("fid"));canonical.Add("properties",canonicalProperties(r["properties"]));
  canonical.Add("geometryRef",r["geometryRef"].IsValid()?r.GetString("geometryRef"):wkb.empty()?"":put(wkb));return put(json(canonical));
 }
 J raw(const std::string& key){if(key.empty())return nil();J r=parse(get(key));auto gr=r.GetString("geometryRef");r.Delete("geometryRef");r.Add("wkbHex",gr.empty()?"":get(gr));return r;}
 void event(const std::string& unit,const std::string& label,sqlite3_int64 rev){Stmt q(db,"INSERT INTO events(unit,label,revision) VALUES(?,?,?)");q.text(1,unit);q.text(2,label);q.number(3,rev);q.run();}
};
struct Transaction{
 Store& s;bool active=true;explicit Transaction(Store& v):s(v){s.exec("BEGIN IMMEDIATE");}
 void commit(){s.exec("COMMIT");active=false;}
 ~Transaction(){if(active)sqlite3_exec(s.db,"ROLLBACK",nullptr,nullptr,nullptr);}
};
struct Unit{std::string id,gid,state;sqlite3_int64 revision;J meta,plan;};
} // namespace gweditcore
#include "file_stage.hpp"
#include "filegdb_display_cache.hpp"
#include "field_schema.hpp"
namespace gweditcore {
class Runtime{
 std::map<std::string,std::unique_ptr<Store>> stores;
 const std::string runId=hash(std::to_string(GetCurrentProcessId())+std::to_string(std::chrono::steady_clock::now().time_since_epoch().count())).substr(0,32);
 Store& store(const J& req){
  const auto p=req.GetString("workspace");need(!p.empty(),"WORKSPACE_REQUIRED","缺少编辑工作区");
  auto it=stores.find(p);if(it==stores.end())it=stores.emplace(p,std::make_unique<Store>(p)).first;return *it->second;
 }
 Unit unit(Store& s,const J& req){
  Unit u;u.id=req.GetString("sessionId");Stmt q(s.db,"SELECT gid,meta,revision,state,plan FROM units WHERE id=?");q.text(1,u.id);
  need(q.next(),"SESSION_NOT_FOUND","编辑会话不存在");
  u.gid=q.str(0);u.meta=parse(protect(q.str(1),true));u.revision=q.integer(2);u.state=q.str(3);auto plan=q.str(4);u.plan=plan.empty()?nil():parse(protect(plan,true));
  need(u.meta.GetString("principal")==req.GetString("principal")&&u.meta.GetString("owner")==req.GetString("owner"),"SOURCE_DENIED","编辑会话不属于当前登录");
  return u;
 }
 J source(const Unit& u){J r;r.Add("path",u.meta.GetString("path"));r.Add("layer",u.meta.GetString("layer"));return r;}
 void cancel(const J& req){const auto p=req.GetString("cancelFile");need(p.empty()||!std::filesystem::exists(std::filesystem::u8path(p)),"EDIT_CANCELLED","操作已取消，未发布部分变化");}
 void revision(const Unit& u,const J& req){need(req.GetLong("revision",-1)==u.revision,"REVISION_MISMATCH","编辑状态已变化，请刷新后重试");}
 void usable(const Unit& u){need(u.state=="clean"||u.state=="dirty","SESSION_BLOCKED","请先处理冲突或核查保存结果");}
 std::pair<std::string,std::string> refs(Store& s,const Unit& u,const std::string& key,OGRLayer* l,bool remember){
  Stmt q(s.db,"SELECT base,current FROM records WHERE unit=? AND fid=?");q.text(1,u.id);q.text(2,key);
  if(q.next())return {q.str(0),q.str(1)};
  need(key.rfind("temp:",0)!=0,"FEATURE_MISSING","临时要素不存在");
  J id;id.Add("id",key);auto f=feature(l->GetFeature(fid(id["id"])));need(bool(f),"FEATURE_MISSING","源记录已不存在");
  J r;r.Add("fid",key);r.Add("id",key);r.Add("properties",properties(f.get()));r.Add("wkbHex",hex(f->GetGeometryRef()));auto ref=s.intern(r);
  if(remember){Stmt w(s.db,"INSERT INTO records(unit,fid,base,current) VALUES(?,?,?,?)");w.text(1,u.id);w.text(2,key);w.text(3,ref);w.text(4,ref);w.run();}return {ref,ref};
 }
 J display(Store& s,const std::string& ref,OGRLayer* l,bool full){
  auto r=s.raw(ref);if(!r.IsValid())return r;
  if(!full){r.Delete("wkbHex");return r;}
  auto g=unhex(r.GetString("wkbHex"));addGeometry(r,"geometry",g.get());
  if(g&&l->GetSpatialRef()){auto w=crs("EPSG:4326");reproject(g.get(),l->GetSpatialRef(),&w);addGeometry(r,"displayGeometry",g.get());}else r.AddNull("displayGeometry");return r;
 }

 J effectiveRaw(Store& s,const Unit& u,const std::string& key,OGRLayer* l){
  Stmt q(s.db,"SELECT current FROM records WHERE unit=? AND fid=?");q.text(1,u.id);q.text(2,key);
  if(q.next()){need(!q.str(0).empty(),"FEATURE_MISSING","记录已删除");return s.raw(q.str(0));}
  need(key.rfind("temp:",0)!=0,"FEATURE_MISSING","临时要素不存在");
  J id;id.Add("v",key);auto f=feature(l->GetFeature(fid(id["v"])));need(bool(f),"FEATURE_MISSING","源要素不存在");
  J r;r.Add("fid",key);r.Add("id",key);r.Add("properties",properties(f.get()));r.Add("wkbHex",hex(f->GetGeometryRef()));return r;
 }
 J project(J r,OGRLayer* l){
  auto g=unhex(r.GetString("wkbHex"));addGeometry(r,"geometry",g.get());
  if(g&&l->GetSpatialRef()){auto w=crs("EPSG:4326");reproject(g.get(),l->GetSpatialRef(),&w);addGeometry(r,"displayGeometry",g.get());}else r.AddNull("displayGeometry");return r;
 }
 struct EditViewport{
  OGREnvelope bounds;
  OGRPolygon clip;
  OGRSpatialReference wgs=crs("EPSG:4326");
  double tolerance;
  explicit EditViewport(const J& request):tolerance(request.GetDouble("tolerance",0)){
   const auto bbox=request.GetArray("bbox");
   need(bbox.Size()==4,"INVALID_VIEWPORT","缺少地图视野");
   const auto invalid=std::numeric_limits<double>::quiet_NaN();
   bounds.MinX=bbox[0].ToDouble(invalid);bounds.MinY=bbox[1].ToDouble(invalid);
   bounds.MaxX=bbox[2].ToDouble(invalid);bounds.MaxY=bbox[3].ToDouble(invalid);
   need(std::isfinite(bounds.MinX)&&std::isfinite(bounds.MinY)&&std::isfinite(bounds.MaxX)&&
        std::isfinite(bounds.MaxY)&&bounds.MinX<=bounds.MaxX&&bounds.MinY<=bounds.MaxY,
        "INVALID_VIEWPORT","地图视野无效");
   need(std::isfinite(tolerance)&&tolerance>=0,"INVALID_VIEWPORT","地图显示精度无效");
   OGRLinearRing ring;
   ring.addPoint(bounds.MinX,bounds.MinY);ring.addPoint(bounds.MaxX,bounds.MinY);
   ring.addPoint(bounds.MaxX,bounds.MaxY);ring.addPoint(bounds.MinX,bounds.MaxY);
   ring.addPoint(bounds.MinX,bounds.MinY);clip.addRing(&ring);
  }
  J change(const std::string& key,bool hide,G geometry) const{
   J item;item.Add("fid",key);item.Add("hideSource",hide);
   if(geometry){
    OGREnvelope envelope;geometry->getEnvelope(&envelope);
    auto view=bounds.Contains(envelope)?std::move(geometry):geom(geometry->Intersection(&clip));
    need(bool(view),"DISPLAY_FAILED","无法生成编辑视图，原始编辑未修改");
    if(tolerance>0&&!view->IsEmpty()){
     auto simplified=geom(view->SimplifyPreserveTopology(tolerance));if(simplified)view=std::move(simplified);
    }
    if(!view->IsEmpty()){J row,props;row.Add("fid",key);row.Add("properties",props);addGeometry(row,"displayGeometry",view.get());item.Add("row",row);return item;}
   }
   item.AddNull("row");return item;
  }
 };
 J displayPatch(Store& s,const Unit& u,OGRLayer* layer,const std::string& key,const J& requested,bool select){
  const EditViewport view(requested);
  J result;
  result.Add("fid",key);result.Add("baseRevision",GInt64(u.revision));result.Add("viewport",requested);
  Stmt q(s.db,"SELECT r.base,r.current,b.minX,b.maxX,b.minY,b.maxY FROM records r "
              "LEFT JOIN edit_bounds b ON b.recordId=r.rowid WHERE r.unit=? AND r.fid=?");
  q.text(1,u.id);q.text(2,key);
  need(q.next(),"WORKSPACE_CORRUPT","编辑显示记录不存在");
  const auto base=q.str(0),current=q.str(1);
  const auto coordinate=[&](int column){return sqlite3_column_double(q.p,column);};
  const bool inView=base!=current&&sqlite3_column_type(q.p,2)!=SQLITE_NULL&&
   coordinate(2)<=view.bounds.MaxX&&coordinate(3)>=view.bounds.MinX&&
   coordinate(4)<=view.bounds.MaxY&&coordinate(5)>=view.bounds.MinY;
  if(!inView){result.AddNull("change");return result;}
  auto row=s.raw(current);auto geometry=unhex(row.GetString("wkbHex"));
  if(geometry)reproject(geometry.get(),layer->GetSpatialRef(),&view.wgs);
  if(select&&geometry){
   J selected;selected.Add("fid",key);selected.Add("properties",row["properties"]);
   addGeometry(selected,"displayGeometry",geometry.get());result.Add("selection",selected);
  }
  result.Add("change",view.change(key,!base.empty(),std::move(geometry)));
  return result;
 }
 void indexRecord(Store& s,const Unit& u,const std::string& key,OGRLayer* l){
  Stmt r(s.db,"SELECT rowid,base,current FROM records WHERE unit=? AND fid=?");r.text(1,u.id);r.text(2,key);need(r.next(),"WORKSPACE_CORRUPT","编辑索引缺少记录");
  auto id=r.integer(0);std::string signature;
  if(r.str(1)!=r.str(2)&&l->GetSpatialRef()){
   for(int i=1;i<=2;i++){if(!r.str(i).empty())signature+=parse(s.get(r.str(i))).GetString("geometryRef");signature+="|";}
   Stmt cached(s.db,"SELECT signature FROM bound_versions WHERE recordId=?");cached.number(1,id);if(cached.next()&&cached.str(0)==signature)return;
  }
  Stmt del(s.db,"DELETE FROM edit_bounds WHERE recordId=?");del.number(1,id);del.run();
  Stmt version(s.db,"DELETE FROM bound_versions WHERE recordId=?");version.number(1,id);version.run();
  if(r.str(1)==r.str(2)||!l->GetSpatialRef())return;
  Stmt versionWrite(s.db,"INSERT INTO bound_versions(recordId,signature) VALUES(?,?)");versionWrite.number(1,id);versionWrite.text(2,signature);versionWrite.run();
  bool have=false;OGREnvelope envelope;std::string last;
  for(int i=1;i<=2;i++){
   if(r.str(i).empty())continue;auto raw=s.raw(r.str(i));auto wkb=raw.GetString("wkbHex");
   if(wkb.empty()||wkb==last)continue;last=wkb;auto g=unhex(wkb);if(!g||g->IsEmpty())continue;
   auto w=crs("EPSG:4326");reproject(g.get(),l->GetSpatialRef(),&w);OGREnvelope part;g->getEnvelope(&part);if(have)envelope.Merge(part);else{envelope=part;have=true;}
  }
  if(have){Stmt q(s.db,"INSERT INTO edit_bounds(recordId,minX,maxX,minY,maxY) VALUES(?,?,?,?,?)");q.number(1,id);sqlite3_bind_double(q.p,2,envelope.MinX);sqlite3_bind_double(q.p,3,envelope.MaxX);sqlite3_bind_double(q.p,4,envelope.MinY);sqlite3_bind_double(q.p,5,envelope.MaxY);q.run();}
 }
 void deleteBounds(Store& s,const Unit& u){Stmt v(s.db,"DELETE FROM bound_versions WHERE recordId IN (SELECT rowid FROM records WHERE unit=?)");v.text(1,u.id);v.run();Stmt q(s.db,"DELETE FROM edit_bounds WHERE recordId IN (SELECT rowid FROM records WHERE unit=?)");q.text(1,u.id);q.run();}
 sqlite3_int64 count(Store& s,const char* sql,const std::string& id){Stmt q(s.db,sql);q.text(1,id);q.next();return q.integer(0);}
 J summary(Store& s,const Unit& u){
  J j,c;auto added=count(s,"SELECT count(*) FROM records WHERE unit=? AND base='' AND current<>''",u.id);
  auto removed=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>'' AND current=''",u.id);
  auto modified=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>'' AND current<>'' AND base<>current",u.id);
  c.Add("added",GInt64(added));c.Add("modified",GInt64(modified));c.Add("deleted",GInt64(removed));
  j.Add("id",u.id);j.Add("path",u.meta.GetString("path"));j.Add("layer",u.meta.GetString("layer"));j.Add("documentId",u.meta.GetString("documentId"));j.Add("state",u.state);j.Add("revision",GInt64(u.revision));j.Add("schema",u.meta["info"]["schema"]);j.Add("info",u.meta["info"]);j.Add("counts",c);j.Add("dirty",added+removed+modified>0);
  j.Add("undo",GInt64(count(s,"SELECT count(*) FROM commands WHERE gid=? AND active=1",u.gid)));j.Add("redo",GInt64(count(s,"SELECT count(*) FROM commands WHERE gid=? AND active=0",u.gid)));
  Stmt next(s.db,"SELECT label FROM commands WHERE gid=? AND active=1 ORDER BY seq DESC LIMIT 1");next.text(1,u.gid);if(next.next())j.Add("nextUndo",next.str(0));else j.AddNull("nextUndo");
  j.Add("journalSaved",true);j.Add("authority","C++");j.Add("coreRunId",runId);j.Add("plan",u.plan);return j;
 }
 void setState(Store& s,Unit& u,const std::string& state,bool increment=true,bool clearPlan=true){
  if(increment)++u.revision;u.state=state;
  Stmt q(s.db,clearPlan?"UPDATE units SET revision=?,state=?,plan=NULL WHERE id=?":"UPDATE units SET revision=?,state=? WHERE id=?");
  q.number(1,u.revision);q.text(2,state);q.text(3,u.id);q.run();if(clearPlan)u.plan=nil();
 }
 std::string dirty(Store& s,const Unit& u){return count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>current",u.id)?"dirty":"clean";}
 void clearHistory(Store& s,const Unit& u){
  // Saving any source forms a map-wide undo boundary: never undo half of a group.
  Stmt p(s.db,"DELETE FROM patches WHERE seq IN (SELECT seq FROM commands WHERE gid=?)");p.text(1,u.gid);p.run();
  Stmt c(s.db,"DELETE FROM commands WHERE gid=?");c.text(1,u.gid);c.run();
 }
 J finish(Store& s,const Unit& u){J out;out.Add("ok",true);out.Add("session",summary(s,u));return out;}
 std::string schemaSignature(const J& info_,bool ignoreDefault=false){
  A result;for(const auto& item:info_.GetArray("schema")){auto f=parse(json(item));for(const char* k:{"generated","primary","readonlyReason","readonly"})f.Delete(k);if(ignoreDefault)f.Delete("default");result.Add(f);}return json(result);
 }
 DS tryUpdate(const J& src){
  CPLPushErrorHandler(CPLQuietErrorHandler);
  DS dataset;try{dataset=open(src,true);}catch(...){}
  CPLPopErrorHandler();CPLErrorReset();
  return dataset;
 }
 std::set<std::string> qgisFileLayers(const std::string& path,const A& names){
  J data;data.Add("path",path);data.Add("layers",names);
  std::set<std::string> ready;
  for(const auto& name:providerRPC("qgis_file","file_probe",data).GetArray("layers"))ready.insert(name.ToString());
  return ready;
 }
 J providerInfo(const J& src,GDALDataset* dataset,GDALDataset* update,bool locked){
  auto* l=layer(dataset,src);auto j=layerInfo(dataset,l);auto driver=j.GetString("driver");
  const bool sqliteFamily=driver=="GPKG"||driver=="SQLite";
   const bool remote=src.GetString("path").rfind("gwprovider:",0)==0;
   const bool supported=sqliteFamily||stageDriver(driver)||remote;
   auto* writableLayer=update?layer(update,src):nullptr;
   const bool canUpdate=writableLayer&&writableLayer->TestCapability(OLCRandomWrite);
   const bool canInsert=writableLayer&&writableLayer->TestCapability(OLCSequentialWrite);
   bool canDelete=writableLayer&&driver!="CSV"&&writableLayer->TestCapability(OLCDeleteFeature);
   bool stringFeatureIds=false;
   if(driver=="GeoJSON"&&writableLayer){writableLayer->ResetReading();while(auto* raw=writableLayer->GetNextFeature()){auto f=feature(raw);if(f->GetNativeData()){CPLJSONDocument d;if(d.LoadMemory(f->GetNativeData())){auto id=d.GetRoot()["id"];if(id.IsValid()&&id.GetType()==J::Type::String){stringFeatureIds=true;break;}}}}writableLayer->ResetReading();if(stringFeatureIds)canDelete=false;}
   const bool stable=(sqliteFamily||remote)?!j.GetString("fidColumn").empty():writableLayer&&(driver=="CSV"||writableLayer->TestCapability(OLCRandomRead));
   const bool canWrite=!locked&&supported&&stable&&(canUpdate||canInsert||canDelete);
   auto schemaActions=canWrite?fieldActions(writableLayer,driver):A();
   j.Add("canInsert",canWrite&&canInsert);j.Add("canUpdate",canWrite&&canUpdate);j.Add("canDelete",canWrite&&canDelete);
   j.Add("writeAdapter",remote?"original-database-transaction":sqliteFamily?"sqlite-transaction":stageDriver(driver)?"original-file-journal":"none");
   j.Add("deleteReason",driver=="CSV"?"CSV以行号定位，删除会改变后续记录标识；该操作不可用":stringFeatureIds?"GeoJSON使用字符串Feature.id；当前整数标识映射尚不允许删除，防止误指向其他记录":"");
  auto fields=j.GetArray("schema");
   if(driver=="MapInfo File"){auto grid=mapInfoCoordinateGrid(src);if(grid.IsValid())j.Add("mapInfoGrid",grid);else if(j.GetBool("spatial")){j.Delete("geometryWritable");j.Add("geometryWritable",false);j.Add("geometryReason","未能取得MAP文件坐标存储参数，当前仅开放属性编辑");}}
   if(l->GetLayerDefn()->GetGeomFieldCount()){const auto& p=l->GetLayerDefn()->GetGeomFieldDefn(0)->GetCoordinatePrecision();if(p.dfXYResolution>0)j.Add("xyResolution",p.dfXYResolution);}
   if(remote){auto* original=dynamic_cast<OriginalDBLayer*>(l);need(original,"PROVIDER_UNAVAILABLE","原来源图层接口无效");const auto& metadata=original->sourceMetadata();fields=metadata.GetArray("schema");j.Add("xyResolution",metadata.GetDouble("xyResolution"));j.Delete("schema");j.Add("schema",fields);
    if(metadata["geometryWritable"].IsValid()&&!metadata.GetBool("geometryWritable")){j.Delete("geometryWritable");j.Add("geometryWritable",false);j.Add("geometryReason",metadata.GetString("geometryReason"));}
    if(canWrite) schemaActions=metadata.GetArray("fieldActions");
   }std::set<std::string> primary,generatedFields;
  if(driver=="GPKG"||driver=="SQLite"){
   auto* result=dataset->ExecuteSQL(("PRAGMA table_xinfo("+literal(src.GetString("layer"))+")").c_str(),nullptr,"SQLITE");
   if(result){while(auto* fp=result->GetNextFeature()){auto f=feature(fp);if(f->GetFieldAsInteger("pk"))primary.insert(f->GetFieldAsString("name"));if(f->GetFieldIndex("hidden")>=0&&f->GetFieldAsInteger("hidden")>=2)generatedFields.insert(f->GetFieldAsString("name"));}dataset->ReleaseResultSet(result);}
  }
  for(int i=0;i<fields.Size();++i){
   auto f=fields[i];auto* def=l->GetLayerDefn()->GetFieldDefn(i);const bool generated=def->IsGenerated()||generatedFields.count(f.GetString("name"))||f.GetBool("generated");
   f.Add("generated",generated);f.Add("primary",f.GetBool("primary")||bool(primary.count(f.GetString("name"))));
   if(generated||primary.count(f.GetString("name"))||f.GetString("name")==j.GetString("fidColumn")||((driver=="OpenFileGDB")&&(EQUAL(f.GetString("name").c_str(),"Shape_Length")||EQUAL(f.GetString("name").c_str(),"Shape_Area")))){f.Delete("readonly");f.Add("readonly",true);f.Add("readonlyReason",generated?"此字段由数据源自动计算":primary.count(f.GetString("name"))?"此字段参与来源主键":"此字段由地理数据库维护");}
  }
  j.Add("geometryColumn",l->GetGeometryColumn());
  j.Add("fieldActions",schemaActions);j.Add("fieldTypes",fieldTypes(driver));j.Add("fieldOptions",fieldOptions(driver));
  j.Delete("editable");j.Add("editable",canWrite);j.Delete("reason");
  j.Add("reason",canWrite?(remote?"直接读写原库，短事务、行锁校验与回读；提交确认中断时保留草稿并禁止自动重试":sqliteFamily?"原来源支持事务写回":"原来源支持写入；使用内部暂存、文件校验和恢复日志写回同一来源"):locked?"FileGDB存在外部GIS锁文件，请结束占用后重试":!update?"原来源无法以写入模式打开，请检查文件只读属性、目录权限、其他程序占用及驱动写入能力":!supported?"当前驱动未提供已验证的原来源写回适配器":!stable?"来源缺少可稳定定位的要素标识":"原来源未提供新增、修改或删除能力");
  return j;
 }
 J providerInfo(const J& src){
  auto read=open(src);
  const bool locked=EQUAL(read->GetDriver()->GetDescription(),"OpenFileGDB")&&directoryLocked(fp(src.GetString("path")));
  auto update=locked?DS{}:tryUpdate(src);
  return providerInfo(src,read.get(),update.get(),locked);
 }
 J openUnit(Store& s,const J& req,const J& info_,OGRLayer* sourceLayer=nullptr){
  const auto id=req.GetString("unitId");
  need(!id.empty(),"INVALID_SESSION","会话标识无效");
  J out;out.Add("ok",true);out.Add("info",info_);
  Stmt exists(s.db,"SELECT meta,state,plan FROM units WHERE id=?");exists.text(1,id);bool recovered=exists.next();
  if(req.GetBool("inspectOnly")){out.Add("recoveryAvailable",recovered);return out;}
  need(info_.GetBool("editable"),"CAPABILITY_DENIED",info_.GetString("reason"));
  Transaction txn(s);
  J meta;meta.Add("path",req.GetString("path"));meta.Add("layer",req.GetString("layer"));meta.Add("documentId",req.GetString("documentId"));meta.Add("principal",req.GetString("principal"));meta.Add("owner",req.GetString("owner"));meta.Add("info",info_);
  const auto gid=req.GetString("principal")+"|"+req.GetString("documentId");
  if(recovered){
   auto before=parse(protect(exists.str(0),true));
   need(before.GetString("principal")==req.GetString("principal"),"SOURCE_DENIED","草稿身份不匹配");
   const auto pending=exists.str(2).empty()?nil():parse(protect(exists.str(2),true));
   if((exists.str(1)=="unknown"||exists.str(1)=="committing")&&pending["fieldChange"].IsValid()){
    meta.Delete("info");meta.Add("info",before["info"]);
   }else{
    // Earlier SQL Server sessions recorded no column defaults.
    const bool oldMssql=info_.GetString("driver")=="SQL Server Original"&&!before["info"]["fieldOptions"].IsValid();
    need(schemaSignature(before["info"],oldMssql)==schemaSignature(info_,oldMssql),
         "SCHEMA_CHANGED","源字段结构已变化，原草稿保留");
   }
    for(const char* key:{"lastCommit","lastPlan","legacyHash","spatialIndexVersion","canonicalRowVersion"})if(before[key].IsValid())meta.Add(key,before[key]);
   Stmt q(s.db,"UPDATE units SET gid=?,meta=?,state=CASE WHEN state='committing' THEN 'unknown' ELSE state END WHERE id=?");q.text(1,gid);q.blob(2,protect(json(meta)));q.text(3,id);q.run();
  }else{Stmt q(s.db,"INSERT INTO units(id,gid,meta) VALUES(?,?,?)");q.text(1,id);q.text(2,gid);q.blob(3,protect(json(meta)));q.run();}
  txn.commit();J target=req;target.Add("sessionId",id);auto u=unit(s,target);
  if(u.meta.GetInteger("spatialIndexVersion")!=1){
   Transaction indexTxn(s);DS read;
   Stmt changed(s.db,"SELECT fid FROM records WHERE unit=? AND base<>current");changed.text(1,u.id);
   while(changed.next()){
    if(!sourceLayer){read=open(req);sourceLayer=layer(read.get(),req);}
    indexRecord(s,u,changed.str(0),sourceLayer);
   }
   u.meta.Add("spatialIndexVersion",1);Stmt m(s.db,"UPDATE units SET meta=? WHERE id=?");m.blob(1,protect(json(u.meta)));m.text(2,u.id);m.run();indexTxn.commit();
  }
  if(u.meta.GetInteger("canonicalRowVersion")!=1){
   Transaction normalize(s);auto canonical=[&](const std::string& ref){return ref.empty()?std::string():s.intern(parse(s.get(ref)));};
   Stmt rows(s.db,"SELECT fid,base,current FROM records WHERE unit=?");rows.text(1,u.id);
   while(rows.next()){Stmt q(s.db,"UPDATE records SET base=?,current=? WHERE unit=? AND fid=?");q.text(1,canonical(rows.str(1)));q.text(2,canonical(rows.str(2)));q.text(3,u.id);q.text(4,rows.str(0));q.run();}
   Stmt patches(s.db,"SELECT seq,fid,before,after FROM patches WHERE unit=?");patches.text(1,u.id);
   while(patches.next()){Stmt q(s.db,"UPDATE patches SET before=?,after=? WHERE seq=? AND unit=? AND fid=?");q.text(1,canonical(patches.str(2)));q.text(2,canonical(patches.str(3)));q.number(3,patches.integer(0));q.text(4,u.id);q.text(5,patches.str(1));q.run();}
   u.meta.Add("canonicalRowVersion",1);Stmt m(s.db,"UPDATE units SET meta=? WHERE id=?");m.blob(1,protect(json(u.meta)));m.text(2,u.id);m.run();normalize.commit();
  }
  out.Add("session",summary(s,u));out.Add("recovered",recovered);return out;
 }
 J openSingle(Store& s,const J& req){
  auto info=providerInfo(req);
  if(!req.GetBool("inspectOnly")&&info.GetBool("editable")&&info.GetString("driver")=="OpenFileGDB"){
   const auto name=req.GetString("layer");A names;names.Add(name);
   need(qgisFileLayers(req.GetString("path"),names).count(name),
        "QGIS_FILE_EDIT_UNAVAILABLE","QGIS C++ 未能开启此 FileGDB 图层");
   info.Add("openEngine","QGIS C++");
  }
  return openUnit(s,req,info);
 }
 J openGdb(Store& s,const J& req){
  const auto path=req.GetString("path");const auto requests=req.GetArray("layers");
  need(!path.empty()&&EQUAL(fp(path).extension().u8string().c_str(),".gdb")&&fs::is_directory(fp(path)),
       "INVALID_SOURCE","批量开启需要同一个本地 FileGDB 目录");
  need(requests.Size()>0,"INVALID_PARAMETER","缺少待开启图层");
  cancel(req);
  const auto opening=editNow();
  const bool locked=directoryLocked(fp(path));
  auto update=locked?DS{}:tryUpdate(req);DS read;
  if(!update)read=open(req);
  auto* dataset=update?update.get():read.get();
  need(EQUAL(dataset->GetDriver()->GetDescription(),"OpenFileGDB"),"CAPABILITY_DENIED","此来源无法通过 OpenFileGDB 批量开启");
  J timing;timing.Add("datasetOpenMs",editMs(opening));
  A names;for(const auto& requested:requests)names.Add(requested.GetString("layer"));
  const auto qgisOpen=editNow();
  const auto ready=locked?std::set<std::string>{}:qgisFileLayers(path,names);
  timing.Add("qgisFileOpenMs",editMs(qgisOpen));
  double metadataMs=0,draftMs=0;
  int position=0;
  for(const auto& requested:requests){
   cancel(req);
   J item;item.Add("path",path);
   for(const char* key:{"owner","principal","documentId"})item.Add(key,req.GetString(key));
   item.Add("layer",requested.GetString("layer"));item.Add("unitId",requested.GetString("unitId"));
   J result;
   try{
    const auto metadata=editNow();
    auto info=providerInfo(item,dataset,update.get(),locked);
    need(!info.GetBool("editable")||ready.count(item.GetString("layer")),
         "QGIS_FILE_EDIT_UNAVAILABLE","QGIS C++ 未能开启此 FileGDB 图层");
    info.Add("openEngine","QGIS C++");
    metadataMs+=editMs(metadata);
    const auto draft=editNow();
    result=openUnit(s,item,info,layer(dataset,item));
    draftMs+=editMs(draft);
   }catch(const Failure& f){
    result.Add("ok",false);result.Add("code",f.code);result.Add("error",f.what());
   }
   J progress;progress.Add("event","edit_open_progress");progress.Add("requestId",req.GetString("requestId"));
   progress.Add("position",position++);progress.Add("result",result);
   std::cout<<json(progress)<<std::endl;
  }
  timing.Add("layerMetadataMs",metadataMs);timing.Add("draftOpenMs",draftMs);
  J out;out.Add("ok",true);out.Add("completed",position);out.Add("openTimingMs",timing);
  out.Add("sharedDataset",true);return out;
 }
 J command(Store& s,Unit& u,const J& req){
  const auto commandStarted=editNow();
  usable(u);const auto cid=req.GetString("commandId");need(token(cid,32),"INVALID_COMMAND","命令编号无效");
  J semantic=parse(json(req));for(const char* k:{"revision","requestId","cancelFile","workspace","owner","principal","schemaVersion","cmd","displayViewport"})semantic.Delete(k);
  auto digest=hash(json(semantic));Stmt old(s.db,"SELECT digest FROM commands WHERE unit=? AND cid=?");old.text(1,u.id);old.text(2,cid);
  if(old.next()){need(old.str(0)==digest,"IDEMPOTENCY_MISMATCH","重复命令编号参数不一致");auto out=finish(s,u);out.Add("duplicate",true);return out;}
  revision(u,req);const auto op=req.GetString("operation");
   if(op=="create")need(u.meta["info"].GetBool("canInsert",true),"CAPABILITY_DENIED","此原来源不支持新增或没有自动标识分配器");
   else if(op=="delete")need(u.meta["info"].GetBool("canDelete",true),"CAPABILITY_DENIED",u.meta["info"].GetString("deleteReason","此原来源不支持删除"));
   else need(u.meta["info"].GetBool("canUpdate",true),"CAPABILITY_DENIED","此原来源不支持修改");const bool preview=req.GetBool("previewOnly");
  need(op=="setAttributes"||op=="calculate"||op=="delete"||op=="create"||op=="replaceGeometry"||op=="editVertices"||op=="transform","CAPABILITY_DENIED","此编辑操作尚未接入C++核心");
  const bool timedGeometry=!preview&&(op=="create"||op=="replaceGeometry"||op=="editVertices");
  double qgisApplyMs=0,patchMs=0;
  const auto src=source(u);auto ds=open(src);auto* l=layer(ds.get(),src);
  const auto ids=req.GetArray("fids");need(op=="create"||ids.Size()>0,"INVALID_SELECTION","请选择待编辑记录");
  std::string label=op=="setAttributes"?"修改属性":op=="calculate"?"计算字段":op=="delete"?"删除记录":op=="create"?"新增要素":op=="editVertices"?"修改节点":op=="replaceGeometry"?"替换几何":"变换要素";
  Transaction txn(s);cancel(req);
  const auto startingRow=count(s,"SELECT COALESCE(max(rowid),0) FROM records WHERE unit=?",u.id);
  sqlite3_int64 seq=0;
  if(!preview){
   Stmt p(s.db,"DELETE FROM patches WHERE seq IN (SELECT seq FROM commands WHERE gid=? AND active=0)");p.text(1,u.gid);p.run();
   Stmt c(s.db,"DELETE FROM commands WHERE gid=? AND active=0");c.text(1,u.gid);c.run();
   Stmt q(s.db,"INSERT INTO commands(gid,unit,cid,digest,label) VALUES(?,?,?,?,?)");q.text(1,u.gid);q.text(2,u.id);q.text(3,cid);q.text(4,digest);q.text(5,label);q.run();seq=sqlite3_last_insert_rowid(s.db);
  }
  A changed,previews;int changedCount=0;
  auto apply=[&](const std::string& key,const std::string& before,J after){
   const auto afterRef=s.intern(after);if(before==afterRef)return;
   if(preview){if(previews.Size()<100)previews.Add(after);++changedCount;return;}
   Stmt q(s.db,"UPDATE records SET current=? WHERE unit=? AND fid=?");q.text(1,afterRef);q.text(2,u.id);q.text(3,key);q.run();indexRecord(s,u,key,l);
   Stmt p(s.db,"INSERT INTO patches(seq,unit,fid,before,after) VALUES(?,?,?,?,?)");p.number(1,seq);p.text(2,u.id);p.text(3,key);p.text(4,before);p.text(5,afterRef);p.run();
   if(changed.Size()<100)changed.Add(key);++changedCount;
  };
#ifdef GW_QGIS_EDIT_RUNTIME
  struct Pending {std::string key,before;J after;};
  std::vector<Pending> pending;
  A input;
  std::size_t bytes=0;
  auto flush=[&]{
   if(pending.empty())return;
   cancel(req);
   J data;data.Add("rows",input);
   const auto qgisStart=editNow();
   const auto edited=providerRPC("qgis_edit","qgis_edit_apply",data).GetArray("rows");
   if(timedGeometry)qgisApplyMs+=editMs(qgisStart);
   need(edited.Size()==pending.size(),"EDIT_PROTOCOL","QGIS 编辑返回的记录数不一致");
   for(int i=0;i<edited.Size();++i){
    const auto& item=pending[i];
    auto after=item.after;
    const auto result=edited[i];
    need(result.GetString("fid")==item.key,"EDIT_PROTOCOL","QGIS 编辑返回的记录标识不一致");
    if(!after.IsValid()){
     need(result.GetBool("deleted"),"EDIT_PROTOCOL","QGIS 未确认删除");
    }else{
     const auto values=result["values"];
     need(values.GetType()==J::Type::Object,"EDIT_PROTOCOL","QGIS 编辑返回的属性值不完整");
     auto props=parse(json(after["properties"]));
     for(const auto& value:values.GetChildren()){
      props.Delete(value.GetName());
      props.Add(value.GetName(),value);
     }
     after.Delete("properties");
     after.Add("properties",props);
     if(input[i]["wkbHex"].IsValid()){
      need(!result.GetString("wkbHex").empty(),"EDIT_PROTOCOL","QGIS 编辑返回的几何为空");
      after.Delete("wkbHex");
      after.Add("wkbHex",result.GetString("wkbHex"));
     }
    }
    apply(item.key,item.before,after);
   }
   pending.clear();input=A();bytes=0;
  };
  auto stageEdit=[&](const std::string& key,const std::string& before,J after){
   J item;item.Add("fid",key);
   item.Add("kind",before.empty()?"create":after.IsValid()?"update":"delete");
   if(after.IsValid()){
    const auto original=before.empty()?nil():parse(s.get(before));
    J previous,values;
    for(const auto& value:after["properties"].GetChildren()){
     if(before.empty()||json(original["properties"][value.GetName()])!=json(value)){
      values.Add(value.GetName(),value);
      if(!before.empty())previous.Add(value.GetName(),original["properties"][value.GetName()]);
     }
    }
    item.Add("before",previous);item.Add("values",values);
    if(op=="create"||op=="replaceGeometry"||op=="editVertices"||op=="transform"){
     const auto proposed=after.GetString("wkbHex");
     const auto current=before.empty()?"":s.get(original.GetString("geometryRef"));
     if(proposed!=current){
      item.Add("beforeWkb",current);item.Add("wkbHex",proposed);
     }
    }
   }
   const auto size=json(item).size();
   if(pending.size()>=128||(!pending.empty()&&bytes+size>4*1024*1024))flush();
   input.Add(item);bytes+=size;
   pending.push_back({key,before,after});
  };
#else
  const auto& stageEdit=apply;
#endif
  if(op=="create"){
   auto key="temp:"+hash(cid+u.id).substr(0,32);J in=req;
   J row_;row_.Add("fid",key);row_.Add("properties",req["properties"]);in.Add("row",row_);in.Add("path",u.meta.GetString("path"));in.Add("layer",u.meta.GetString("layer"));
   for(const auto& v:req["properties"].GetChildren())for(const auto& f:u.meta["info"].GetArray("schema"))if(f.GetString("name")==v.GetName())need(!f.GetBool("readonly"),"FIELD_READONLY","新增时不能指定自动或主键字段");
   auto prepared=prepareRow(in)["row"];
   for(const auto& f:u.meta["info"].GetArray("schema"))if(!f.GetBool("readonly")&&!f.GetBool("nullable"))need(prepared["properties"][f.GetString("name")].GetType()!=J::Type::Null,"VALIDATION_FAILED","新增记录缺少必填字段");
   Stmt q(s.db,"INSERT INTO records(unit,fid,base,current) VALUES(?,?,'','')");q.text(1,u.id);q.text(2,key);q.run();stageEdit(key,"",prepared);
  }else{
   std::set<std::string> seen;
   for(int i=0;i<ids.Size();++i){
    cancel(req);const auto key=ids[i].ToString();if(!seen.insert(key).second)continue;
    auto ref=refs(s,u,key,l,true);need(!ref.second.empty(),"FEATURE_MISSING","目标记录已删除");
    auto r=(op=="setAttributes"||op=="calculate")?parse(s.get(ref.second)):s.raw(ref.second);J after=r;
    if(op=="delete")after=nil();
    else if(op=="setAttributes"||op=="calculate"){
     auto values=op=="calculate"?req["valuesByFid"][key]:req["values"];need(values.GetType()==J::Type::Object&&!values.GetChildren().empty(),"INVALID_COMMAND","没有待修改字段");
     auto expected=req["expectedValues"];for(const auto& kv:expected.GetChildren())need(json(r["properties"][kv.GetName()])==json(kv),"SOURCE_CONFLICT","单元格值已变化，请刷新");
     for(const auto& v:values.GetChildren()){
 auto def=u.meta["info"].GetArray("schema");bool allowed=false;
 for(int fi=0;fi<def.Size();++fi)if(def[fi].GetString("name")==v.GetName())allowed=!def[fi].GetBool("readonly");
 need(allowed,"FIELD_READONLY","此字段为只读或类型未通过写入适配");
}
auto f=feature(OGRFeature::CreateFeature(l->GetLayerDefn()));setProperties(f.get(),values);
     auto props=parse(json(r["properties"])),typed=properties(f.get());
     for(const auto& v:values.GetChildren()){props.Delete(v.GetName());props.Add(v.GetName(),typed[v.GetName()]);}
     after.Delete("properties");after.Add("properties",props);
    }else if(op=="replaceGeometry"){
     need(ids.Size()==1,"INVALID_SELECTION","替换几何需要一个目标");J q=src;q.Add("geometry",req["geometry"]);q.Add("inputCRS",req.GetString("inputCRS","EPSG:4326"));
     auto g=geometryFor(q,l);validateGeometry(g.get(),l);after.Delete("wkbHex");after.Add("wkbHex",hex(g.get()));
    }else if(op=="editVertices"){
     need(ids.Size()==1,"INVALID_SELECTION","节点编辑需要一个目标");J q=src;q.Add("row",r);q.Add("edits",req["edits"]);after=vertices(q)["row"];
    }else{
     auto params=req["params"];const std::set<std::string> allowed={"dx","dy","angle","scale","anchorX","anchorY","operationCRS","fromWGS","toWGS"};
     for(const auto& v:params.GetChildren()){
      need(allowed.count(v.GetName()),"INVALID_PARAMETER","包含未知变换参数");
      if(v.GetName()=="operationCRS"){auto text=v.ToString();need(text.empty()||(text.rfind("EPSG:",0)==0&&text.size()>5&&std::all_of(text.begin()+5,text.end(),[](char c){return c>='0'&&c<='9';})),"CRS_INVALID","操作坐标系必须是明确的EPSG代码");}
     }
     J q=src;A rows_;rows_.Add(r);q.Add("rows",rows_);q.Add("operation",req.GetString("method"));q.Add("params",params);after=transformRows(q).GetArray("rows")[0];
    }
    stageEdit(key,ref.second,after);
   }
  }
#ifdef GW_QGIS_EDIT_RUNTIME
  flush();
#endif
  cancel(req);
  if(preview){J out;out.Add("ok",true);out.Add("preview",previews);out.Add("count",changedCount);out.Add("revision",GInt64(u.revision));return out;}
  // Untouched reads made by this command are not new baselines.
  Stmt discardUntouched(s.db,"DELETE FROM records WHERE unit=? AND rowid>? AND base=current AND NOT EXISTS(SELECT 1 FROM patches p WHERE p.unit=records.unit AND p.fid=records.fid)");
  discardUntouched.text(1,u.id);discardUntouched.number(2,startingRow);discardUntouched.run();
  if(!changedCount){
   Stmt d(s.db,"UPDATE commands SET active=2 WHERE seq=?");d.number(1,seq);d.run();txn.commit();auto out=finish(s,u);out.Add("unchanged",true);return out;
  }
  J display=nil();std::string displayIssue;
  if(changedCount==1&&l->GetSpatialRef()&&req["displayViewport"].IsValid()&&
     timedGeometry){
   const auto patchStart=editNow();
   try{display=displayPatch(s,u,l,changed[0].ToString(),req["displayViewport"],op!="editVertices");}
   catch(const Failure& error){displayIssue=error.code;}
   patchMs=editMs(patchStart);
  }
  setState(s,u,dirty(s,u));s.event(u.id,label,u.revision);
  const auto commitStart=editNow();
  txn.commit();
  const auto committed=editNow();
  auto out=finish(s,u);out.Add("changedFids",changed);out.Add("changedCount",changedCount);
  if(timedGeometry){
   J timing;
   timing.Add("nativeDraftMs",std::chrono::duration<double,std::milli>(committed-commandStarted).count());
   timing.Add("sqliteCommitMs",std::chrono::duration<double,std::milli>(committed-commitStart).count());
   timing.Add("qgisApplyMs",qgisApplyMs);timing.Add("nativePatchMs",patchMs);
   out.Add("draftTimingMs",timing);
  }
  if(display.IsValid())out.Add("displayPatch",display);
  if(!displayIssue.empty())out.Add("displayRefreshRequired",displayIssue);
  return out;
 }
 J history(Store& s,Unit& u,const J& req,bool undo){
  revision(u,req);usable(u);Transaction txn(s);
  Stmt q(s.db,undo?"SELECT seq,unit,label FROM commands WHERE gid=? AND active=1 ORDER BY seq DESC LIMIT 1":"SELECT seq,unit,label FROM commands WHERE gid=? AND active=0 ORDER BY seq LIMIT 1");q.text(1,u.gid);need(q.next(),"HISTORY_BOUNDARY","已到保存或会话边界");
  auto seq=q.integer(0);auto target=q.str(1);auto label=q.str(2);
  J targetReq=parse(json(req));targetReq.Delete("sessionId");targetReq.Add("sessionId",target);auto v=unit(s,targetReq);auto src=source(v);auto ds=open(src);auto* l=layer(ds.get(),src);
  Stmt p(s.db,undo?"SELECT fid,before FROM patches WHERE seq=?":"SELECT fid,after FROM patches WHERE seq=?");p.number(1,seq);
  while(p.next()){cancel(req);Stmt w(s.db,"UPDATE records SET current=? WHERE unit=? AND fid=?");w.text(1,p.str(1));w.text(2,target);w.text(3,p.str(0));w.run();indexRecord(s,v,p.str(0),l);}
  Stmt c(s.db,"UPDATE commands SET active=? WHERE seq=?");c.number(1,undo?0:1);c.number(2,seq);c.run();
  setState(s,v,dirty(s,v));s.event(v.id,(undo?"撤销：":"重做：")+label,v.revision);txn.commit();
  if(v.id==u.id)u=v;auto out=finish(s,u);out.Add("affectedSessionId",target);return out;
 }
 J records(Store& s,const Unit& u,const J& req){
  const auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);A result;
  Transaction txn(s);auto ids=req.GetArray("fids");
  for(int i=0;i<ids.Size();++i){
    cancel(req);
    try{auto row=effectiveRaw(s,u,ids[i].ToString(),l);result.Add(project(row,l));}
    catch(const Failure& error){if(error.code!="FEATURE_MISSING"||!req.GetBool("allowMissing"))throw;}
   }
  txn.commit();J out;out.Add("ok",true);out.Add("rows",result);out.Add("revision",GInt64(u.revision));return out;
 }
 J selectWhere(Store* s,const Unit* u,const J& req,OGRLayer* l){
  std::unique_ptr<OGRFeatureDefn,void(*)(OGRFeatureDefn*)> local(nullptr,[](OGRFeatureDefn* d){if(d)d->Release();});
  if(!l){
   local.reset(new OGRFeatureDefn("attribute_selection"));
   local->Reference();local->SetGeomType(wkbNone);
   for(const auto& column:req.GetArray("fields")){
    const auto type=column.GetString("type");
    OGRFieldDefn def(column.GetString("name").c_str(),type=="Integer64"?OFTInteger64:type=="Real"?OFTReal:
                                                        type=="Boolean"?OFTInteger:OFTString);
    if(type=="Boolean")def.SetSubType(OFSTBoolean);
    local->AddFieldDefn(&def);
   }
  }
  auto* definition=l?l->GetLayerDefn():local.get();
  const auto where=req.GetString("where"),action=req.GetString("action","apply");
  need(!where.empty()&&where.size()<=16384,"INVALID_WHERE","请输入有效的 WHERE 条件");
  OGRFeatureQuery query;
  CPLPushErrorHandler(CPLQuietErrorHandler);
  const auto compiled=query.Compile(definition,where.c_str(),TRUE);
  CPLPopErrorHandler();
  need(compiled==OGRERR_NONE,"INVALID_WHERE","WHERE 条件无效，请检查字段名、引号及运算符");
  CPLStringList used(query.GetUsedFields(),TRUE);
  for(int i=0;i<used.size();++i)
   need(definition->GetFieldIndex(used[i])>=0,"INVALID_WHERE","WHERE 条件只能引用当前表的字段");
  J out;out.Add("ok",true);out.Add("valid",true);if(u)out.Add("revision",GInt64(u->revision));
  if(action=="validate")return out;
  A matches,examples;GInt64 count_=0;
  const auto collect=[&](OGRFeature* row,const std::string& key,int index=-1){
   if(!query.Evaluate(row))return;
   ++count_;
   if(action=="preview"){
    if(examples.Size()<8){if(index>=0)examples.Add(index);else examples.Add(key);}
   }else if(index>=0)matches.Add(index);else matches.Add(key);
  };
  const auto fromProperties=[&](const J& properties_){
   auto row_=feature(OGRFeature::CreateFeature(definition));
   for(int i=0;i<used.size();++i){
    const int index=definition->GetFieldIndex(used[i]);
    const auto name=definition->GetFieldDefn(index)->GetNameRef();
    const auto value=properties_[name];
    if(!value.IsValid())continue;
    if(value.GetType()==J::Type::Null)row_->SetFieldNull(index);
    else if(value.GetType()==J::Type::Boolean)row_->SetField(index,int(value.ToBool()));
    else row_->SetField(index,value.ToString().c_str());
   }
   return row_;
  };
  if(l){
   std::set<std::string> shadow;
   const bool restricted=req["candidateFids"].IsValid();
   const auto candidateIds=req.GetArray("candidateFids");
   std::set<std::string> candidates;
   for(const auto& id:candidateIds)candidates.insert(id.ToString());
   if(u&&s){
    Stmt q(s->db,"SELECT fid,current FROM records WHERE unit=? AND base<>current");q.text(1,u->id);
    while(q.next()){
     cancel(req);const auto key=q.str(0),current=q.str(1);
     if(restricted&&!candidates.count(key))continue;
     shadow.insert(key);
     if(!current.empty()){
      auto row_=fromProperties(parse(s->get(current))["properties"]);
      collect(row_.get(),key);
     }
    }
   }
   CPLStringList ignored;
   for(int i=0;i<definition->GetFieldCount();++i){
    const auto name=definition->GetFieldDefn(i)->GetNameRef();
    if(used.FindString(name)<0)ignored.AddString(name);
   }
   ignored.AddString("OGR_GEOMETRY");ignored.AddString("OGR_STYLE");
   l->SetIgnoredFields(ignored.List());l->ResetReading();CPLErrorReset();
   cancel(req);
   if(restricted){
    for(const auto& id:candidateIds){
     cancel(req);const auto key=id.ToString();
     if(shadow.count(key))continue;
     need(key.rfind("temp:",0)!=0,"QUERY_READ_FAILED","当前选集中有临时记录已失效，请重新选择");
     auto row_=feature(l->GetFeature(fid(id)));
     need(bool(row_)&&CPLGetLastErrorType()<CE_Failure,"QUERY_READ_FAILED","无法读取当前选集中的 FID "+key);
     collect(row_.get(),key);
    }
   }else{
    GInt64 checked=0;
    while(auto row_=feature(l->GetNextFeature())){
     cancel(req);const auto key=std::to_string(row_->GetFID());
     ++checked;
     need(row_->GetFID()>=0,"INVALID_FID","查询结果缺少稳定的原始标识");
     if(!shadow.count(key))collect(row_.get(),key);
    }
    if(CPLGetLastErrorType()>=CE_Failure){
     const auto estimate=l->GetFeatureCount(FALSE);
     const auto coverage=(estimate>=0?"源报告 "+std::to_string(estimate)+" 条，":"")+"实际读取 "+std::to_string(checked)+" 条";
     throw Failure("QUERY_READ_FAILED","全表读取遇到源记录错误（"+coverage+"）。可从当前选集中执行条件选择");
    }
   }
  }else{
   const auto features=req.GetArray("features");
   for(int index=0;index<features.Size();++index){
    cancel(req);
    auto row_=fromProperties(features[index]["properties"]);
    collect(row_.get(),"",index);
   }
  }
  out.Add("matched",count_);
  if(action=="preview")out.Add(l?"previewFids":"previewIndices",examples);
  else out.Add(l?"fids":"indices",matches);
  return out;
 }
 J selectAttribute(Store* s,const Unit* u,const J& req){
  if(u){
   revision(*u,req);
   need(u->state=="clean"||u->state=="dirty","SESSION_BLOCKED","请先核查编辑会话状态");
  }
  const auto src=u?source(*u):req;auto d=open(src);auto* l=layer(d.get(),src);
  if(req["where"].IsValid())return selectWhere(s,u,req,l);
  const auto field=req.GetString("field"),op=req.GetString("op"),value=req.GetString("value");
  const int index=l->GetLayerDefn()->GetFieldIndex(field.c_str());
  need(index>=0&&field==l->GetLayerDefn()->GetFieldDefn(index)->GetNameRef(),"SCHEMA_CHANGED","查询字段已不存在");
  const auto type=l->GetLayerDefn()->GetFieldDefn(index)->GetType();
  const bool boolean=l->GetLayerDefn()->GetFieldDefn(index)->GetSubType()==OFSTBoolean;
  const bool integer=type==OFTInteger||type==OFTInteger64;
  const bool real=type==OFTReal;
  const bool nullCheck=op=="null"||op=="notNull";
  const bool compare=op=="="||op=="!="||op==">"||op==">="||op=="<"||op=="<=";
  const bool substring=op=="contains"||op=="starts"||op=="ends";
  need(nullCheck||compare||substring,"INVALID_SELECTION","不支持的字段运算符");
  need(!substring||type==OFTString,"INVALID_SELECTION","当前字段不支持文本匹配");
  auto asInteger=[](const std::string& text){
   size_t used=0;long long parsed=0;
   try{parsed=std::stoll(text,&used);}catch(const std::exception&){}
   need(used&&used==text.size(),"INVALID_SELECTION","请输入有效的整数");return parsed;
  };
  auto asReal=[](const std::string& text){
   char* end=nullptr;const double parsed=CPLStrtod(text.c_str(),&end);
   need(end!=text.c_str()&&*end=='\0'&&std::isfinite(parsed),"INVALID_SELECTION","请输入有效的数值");return parsed;
  };
  long long expectedInteger=0;
  if(compare&&integer)expectedInteger=boolean&&value=="true"?1:boolean&&value=="false"?0:asInteger(value);
  const double expectedReal=compare&&real?asReal(value):0;
  const auto test=[&](const std::string& candidate,bool missing){
   if(nullCheck)return op=="null"?missing:!missing;
   if(missing)return false;
   if(substring){
    if(op=="contains")return candidate.find(value)!=std::string::npos;
    if(op=="starts")return candidate.compare(0,value.size(),value)==0;
    return candidate.size()>=value.size()&&candidate.compare(candidate.size()-value.size(),value.size(),value)==0;
   }
   int order=0;
   if(integer){
    const auto number=boolean&&candidate=="true"?1:boolean&&candidate=="false"?0:asInteger(candidate);
    order=(number>expectedInteger)-(number<expectedInteger);
   }else if(real){
    const auto number=asReal(candidate);order=(number>expectedReal)-(number<expectedReal);
   }else order=candidate.compare(value);
   return op=="="?order==0:op=="!="?order!=0:op==">"?order>0:op==">="?order>=0:op=="<"?order<0:order<=0;
  };
  A fids;std::set<std::string> shadow;
  if(u&&s){
   Stmt q(s->db,"SELECT fid,current FROM records WHERE unit=? AND base<>current");q.text(1,u->id);
   while(q.next()){
    cancel(req);const auto key=q.str(0),current=q.str(1);shadow.insert(key);
    if(current.empty())continue;
    const auto stored=parse(s->get(current));const auto entry=stored["properties"];
    J cell;cell.Deinit();
    for(const auto& item:entry.GetChildren())if(item.GetName()==field){cell=item;break;}
    if(test(cell.ToString(),!cell.IsValid()||cell.GetType()==J::Type::Null))fids.Add(key);
   }
  }
  CPLStringList ignored;
  for(int i=0;i<l->GetLayerDefn()->GetFieldCount();++i)if(i!=index)ignored.AddString(l->GetLayerDefn()->GetFieldDefn(i)->GetNameRef());
  ignored.AddString("OGR_GEOMETRY");ignored.AddString("OGR_STYLE");l->SetIgnoredFields(ignored.List());
  l->ResetReading();CPLErrorReset();
  while(auto row_=feature(l->GetNextFeature())){
   cancel(req);const auto key=std::to_string(row_->GetFID());
   need(row_->GetFID()>=0,"INVALID_FID","查询结果缺少稳定的原始标识");
   if(!shadow.count(key)&&test(row_->GetFieldAsString(index),!row_->IsFieldSetAndNotNull(index)))fids.Add(key);
  }
  need(CPLGetLastErrorType()<CE_Failure,"QUERY_READ_FAILED","原来源属性读取未完成");
  J out;out.Add("ok",true);out.Add("fids",fids);if(u)out.Add("revision",GInt64(u->revision));return out;
 }
 J selectionGeometry(Store& s,const Unit& u,const J& req){
  revision(u,req);
  need(u.state=="clean"||u.state=="dirty","SESSION_BLOCKED","请先核查编辑会话状态");
  Stmt q(s.db,"SELECT fid,base,current FROM records WHERE unit=? AND base<>current");q.text(1,u.id);
  A features,shadow;DS dataset;OGRLayer* sourceLayer=nullptr;const auto wgs=crs("EPSG:4326");
  const bool nativeGeometry=req.GetBool("nativeGeometry",false);
  std::string sourceWkt;
  while(q.next()){
   cancel(req);const auto key=q.str(0),before=q.str(1),after=q.str(2);
   const auto current=after.empty()?nil():parse(s.get(after));
   const auto base=before.empty()?nil():parse(s.get(before));
   const auto geometryRef=current.GetString("geometryRef");
   if(!before.empty()&&!after.empty()&&base.GetString("geometryRef")==geometryRef)continue;
   shadow.Add(key);
   if(geometryRef.empty())continue;
   if(!dataset){
    const auto src=source(u);dataset=open(src);sourceLayer=layer(dataset.get(),src);
    if(nativeGeometry){
     auto* srs=sourceLayer->GetSpatialRef();
     need(srs,"CRS_UNDEFINED","草稿的源坐标系未定义");
     char* wkt=nullptr;
     const auto error=srs->exportToWkt(&wkt);
     if(wkt){sourceWkt=wkt;CPLFree(wkt);}
     need(error==OGRERR_NONE&&!sourceWkt.empty(),"CRS_INVALID","无法解析草稿坐标系");
    }
   }
   J feature;feature.Add("type","Feature");feature.Add("id",key);
   const auto encoded=s.get(geometryRef);
   if(nativeGeometry)feature.Add("wkbHex",encoded);
   else{
    auto shape=unhex(encoded);
    reproject(shape.get(),sourceLayer->GetSpatialRef(),&wgs);
    addGeometry(feature,"geometry",shape.get());
   }
   features.Add(feature);
  }
  J out;out.Add("ok",true);out.Add("features",features);out.Add("shadow",shadow);out.Add("revision",GInt64(u.revision));
  if(!sourceWkt.empty())out.Add("sourceWkt",sourceWkt);
  return out;
 }
 J page(Store& s,const Unit& u,const J& req){
  const int size=req.GetInteger("pageSize",100);const auto number=req.GetLong("page",0);
  need(size>0&&size<=1000&&number>=0,"INVALID_PAGE","分页参数无效");auto offset=number*size;
  const auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);A rows_;sqlite3_int64 total=0;
  auto accept=[&](const std::string& key,const J& props){
   if(total>=offset&&rows_.Size()<size){J r;r.Add("id",key);r.Add("properties",props);rows_.Add(r);}++total;
  };
  auto selected=req["selectedFids"];
  if(selected.IsValid()){
   auto ids=req.GetArray("selectedFids");Transaction txn(s);
   for(int i=0;i<ids.Size();++i){cancel(req);auto key=ids[i].ToString();try{auto r=effectiveRaw(s,u,key,l);accept(key,r["properties"]);}catch(const Failure& f){if(f.code!="FEATURE_MISSING")throw;}}
   txn.commit();
  }else{

   const auto deleted=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>'' AND current=''",u.id);
   const auto added=count(s,"SELECT count(*) FROM records WHERE unit=? AND base='' AND current<>''",u.id);
   const auto sourceCount=std::max<GIntBig>(0,visibleFeatureCount(l));const auto effectiveSource=std::max<GInt64>(0,sourceCount-deleted);
   total=effectiveSource+added;GInt64 seen=0;
   if(offset<effectiveSource){
    l->ResetReading();
    if(deleted==0&&!(EQUAL(d->GetDriver()->GetDescription(),"ESRI Shapefile")&&sourceCount!=l->GetFeatureCount())&&l->SetNextByIndex(offset)==OGRERR_NONE)seen=offset;
    while(rows_.Size()<size){
     auto f=feature(l->GetNextFeature());if(!f)break;cancel(req);auto key=std::to_string(f->GetFID());
     Stmt q(s.db,"SELECT current FROM records WHERE unit=? AND fid=?");q.text(1,u.id);q.text(2,key);bool changed=q.next();auto ref=changed?q.str(0):"";
     if(changed&&ref.empty())continue;
     if(seen++<offset)continue;
     J r;r.Add("id",key);r.Add("properties",changed?s.raw(ref)["properties"]:properties(f.get()));rows_.Add(r);
    }
   }
   if(rows_.Size()<size){
    Stmt q(s.db,"SELECT fid,current FROM records WHERE unit=? AND base='' AND current<>'' ORDER BY rowid LIMIT ? OFFSET ?");
    q.text(1,u.id);q.number(2,size-rows_.Size());q.number(3,std::max<GInt64>(0,offset-effectiveSource));
    while(q.next()){cancel(req);J r;r.Add("id",q.str(0));r.Add("properties",s.raw(q.str(1))["properties"]);rows_.Add(r);}
   }
  }
  A fields;for(const auto& f:u.meta["info"].GetArray("schema"))fields.Add(f.GetString("name"));
  J out;out.Add("ok",true);out.Add("rows",rows_);out.Add("fields",fields);out.Add("count",GInt64(total));out.Add("page",GInt64(number));out.Add("pageSize",size);out.Add("hasMore",offset+size<total);out.Add("cursorSupported",false);out.Add("editRevision",GInt64(u.revision));return out;
 }
 J snapshot(Store& s,const Unit& u,const J& req){
  A changes,history_;
  const auto offset=std::max<GInt64>(0,req.GetLong("offset",0));int limit=req.GetInteger("limit",200);
  need(limit>0&&limit<=1000,"INVALID_PAGE","修改清单分页参数无效");
  Stmt q(s.db,"SELECT fid,base,current FROM records WHERE unit=? AND base<>current ORDER BY rowid LIMIT ? OFFSET ?");q.text(1,u.id);q.number(2,limit);q.number(3,offset);
  while(q.next()){
   auto b=q.str(1).empty()?nil():parse(s.get(q.str(1))),a=q.str(2).empty()?nil():parse(s.get(q.str(2)));J item;item.Add("fid",q.str(0));item.Add("kind",q.str(2).empty()?"deleted":q.str(1).empty()?"added":"modified");
   A fields,values;auto bp=b["properties"],ap=a["properties"];std::set<std::string> names;
   for(const auto& v:bp.GetChildren())names.insert(v.GetName());for(const auto& v:ap.GetChildren())names.insert(v.GetName());
   for(const auto& name:names)if(json(bp[name])!=json(ap[name])){fields.Add(name);J v;v.Add("field",name);if(bp[name].IsValid())v.Add("before",bp[name]);else v.AddNull("before");if(ap[name].IsValid())v.Add("after",ap[name]);else v.AddNull("after");values.Add(v);}
   item.Add("fields",fields);item.Add("values",values);item.Add("geometryChanged",b.GetString("geometryRef")!=a.GetString("geometryRef"));
   if(a.IsValid()){
    J view;view.Add("fid",q.str(0));view.Add("properties",a["properties"]);item.Add("row",view);
   }else item.AddNull("row");changes.Add(item);
  }
  Stmt h(s.db,"SELECT label,revision FROM events WHERE unit=? ORDER BY seq DESC LIMIT 100");h.text(1,u.id);while(h.next()){J item;item.Add("label",h.str(0));item.Add("revision",GInt64(h.integer(1)));history_.Add(item);}
  auto out=finish(s,u);auto total=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>current",u.id);out.Add("changes",changes);out.Add("offset",GInt64(offset));out.Add("limit",limit);out.Add("totalChanges",GInt64(total));out.Add("hasMore",offset+changes.Size()<total);out.Add("history",history_);return out;
 }
 J plan(Store& s,Unit& u,const J& req){
  revision(u,req);need(u.state=="dirty"||u.state=="clean"||u.state=="conflict","SESSION_BLOCKED","请先核查未知提交结果");
  const auto total=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>current",u.id);
  const auto fieldRequest=req["fieldChange"];
  need(total>0||fieldRequest.IsValid(),"NOT_DIRTY","没有待保存修改");
  if(fieldRequest.IsValid())need(u.state=="clean"&&total==0,"FIELD_PENDING_EDITS","请先保存此图层的要素编辑，再提交字段结构变更");
  auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);
   auto info_=u.meta["info"].GetString("driver")=="OpenFileGDB"?layerInfo(d.get(),l):providerInfo(src);
   need(schemaSignature(info_)==schemaSignature(u.meta["info"]),"SCHEMA_CHANGED","源字段结构已变化");
  Stmt q(s.db,"SELECT base FROM records WHERE unit=? AND base<>'' AND base<>current");q.text(1,u.id);bool conflict=false;
  while(q.next()){cancel(req);auto before=s.raw(q.str(0));auto f=feature(l->GetFeature(fid(before["fid"])));if(!f||!sourceMatches(f.get(),before)){conflict=true;break;}}
  if(conflict){Transaction txn(s);setState(s,u,"conflict",false);txn.commit();throw Failure("SOURCE_CONFLICT","源记录已被其他操作修改，本次未覆盖来源");}
  J p;p.Add("commitId",req.GetString("commitId"));p.Add("revision",GInt64(u.revision));p.Add("planHash",hash(u.id+std::to_string(u.revision)+req.GetString("commitId")));p.Add("count",GInt64(total));p.Add("transactionGroups",1);p.Add("path",u.meta.GetString("path"));p.Add("layer",u.meta.GetString("layer"));p.Add("createsInternalReceipt",info_.GetString("writeAdapter")=="sqlite-transaction");p.Add("writeAdapter",u.meta["info"].GetString("writeAdapter"));
  if(fieldRequest.IsValid()){
   const auto fieldChange=validateFieldChange(info_.GetString("driver")=="OpenFileGDB"?u.meta["info"]:info_,fieldRequest);
   if(src.GetString("path").rfind("gwprovider:",0)!=0)checkFieldDependencies(d.get(),l,fieldChange);
   p.Add("fieldChange",fieldChange);
   p.Add("fieldSourceCount",info_.GetDouble("count"));
  }
  Transaction txn(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(p)));w.text(2,u.id);w.run();txn.commit();u.plan=p;auto out=finish(s,u);out.Add("plan",p);return out;
 }
 void finalizeUnit(Store& s,Unit& u,const J& result){
  const auto change=u.plan["fieldChange"];
  deleteBounds(s,u);u.meta.Delete("lastCommit");u.meta.Add("lastCommit",result);u.meta.Delete("lastPlan");J receipt;receipt.Add("commitId",u.plan.GetString("commitId"));receipt.Add("planHash",u.plan.GetString("planHash"));u.meta.Add("lastPlan",receipt);Stmt q(s.db,"DELETE FROM records WHERE unit=?");q.text(1,u.id);q.run();clearHistory(s,u);setState(s,u,"clean");s.event(u.id,"保存成功，建立新撤销边界",u.revision);
  if(result["fieldInfo"].IsValid()&&change.IsValid()){
   const auto action=change.GetString("action"),field=change.GetString("field"),name=change.GetString("name");
   std::string label;
   if(action=="add")label="新增字段 "+name;
   else if(action=="rename")label="字段改名 "+field+" → "+name;
   else if(action=="delete")label="删除字段 "+field;
   else if(action=="widen")label="加长字段 "+field+" 至 "+std::to_string(change.GetInteger("width"));
   if(!label.empty())s.event(u.id,"字段写回："+label,u.revision);
  }
  auto info_=result["fieldInfo"].IsValid()?result["fieldInfo"]:u.meta["info"];info_.Delete("count");info_.Add("count",result.GetDouble("count"));u.meta.Delete("info");u.meta.Add("info",info_);
  Stmt m(s.db,"UPDATE units SET meta=? WHERE id=?");m.blob(1,protect(json(u.meta)));m.text(2,u.id);m.run();
 }
 J commitReply(Store& s,const Unit& u,const J& result){
  auto out=finish(s,u);out.Add("durability","COMMITTED");out.Add("idMap",result["idMap"]);out.Add("count",result.GetDouble("count"));if(result["fileStageStats"].IsValid())out.Add("fileStageStats",result["fileStageStats"]);if(result["commitEngine"].IsValid())out.Add("commitEngine",result["commitEngine"]);if(u.meta["lastCommit"]["fieldInfo"].IsValid())out.Add("schemaChanged",true);return out;
 }
 J finalize(Store& s,Unit& u,const J& result){
  Transaction txn(s);finalizeUnit(s,u,result);txn.commit();return commitReply(s,u,result);
 }

 void attachFieldInfo(const Unit& u,J& result,J info_){
  verifyFieldChange(u.meta["info"],info_,u.plan["fieldChange"]);
  need(info_.GetDouble("count")==u.plan.GetDouble("fieldSourceCount"),"FIELD_READBACK_FAILED","字段操作后的记录数与保存前不一致");
  if(u.meta["info"]["openEngine"].IsValid())info_.Add("openEngine",u.meta["info"]["openEngine"]);
  result.Add("fieldInfo",info_);
 }

 J commitRemoteField(const Unit& u,const J& req,const J& src,DS& dataset,bool& active,bool& commitIssued){
  const auto change=u.plan["fieldChange"];
  const auto driver=u.meta["info"].GetString("driver");
  const bool transactional=driver=="PostgreSQL Original"||driver=="SQL Server Original";
  if(transactional){
   need(dataset->StartTransaction(TRUE)==OGRERR_NONE,"TRANSACTION_UNAVAILABLE","无法开始字段结构事务");
   active=true;
   providerRPC(src.GetString("path"),"field_lock",J());
  }
  const auto live=providerInfo(src);
  need(schemaSignature(live)==schemaSignature(u.meta["info"]),"SCHEMA_CHANGED","源字段结构已变化");
  validateFieldChange(live,change);
  cancel(req);
  if(!transactional)commitIssued=true;
  try{providerRPC(src.GetString("path"),"field_change",change);}
  catch(const Failure& error){if(error.code=="FIELD_DEPENDENCY"||error.code=="FIELD_DDL_UNSUPPORTED")commitIssued=false;throw;}
  J result;result.Add("idMap",J());result.Add("count",live.GetDouble("count"));
  result.Add("durability","COMMITTED");result.Add("commitId",u.plan.GetString("commitId"));
  result.Add("commitEngine",driver);
  attachFieldInfo(u,result,providerInfo(src));
  if(transactional){
   commitIssued=true;
   need(dataset->CommitTransaction()==OGRERR_NONE,"COMMIT_UNKNOWN","原库字段提交结果需要核查");
   active=false;
  }
  return result;
 }

 J writable(const Unit& u,const J& props){
  J result;for(const auto& f:u.meta["info"].GetArray("schema"))if(!f.GetBool("readonly")){auto v=props[f.GetString("name")];if(v.IsValid())result.Add(f.GetString("name"),v);}
  return result;
 }

 bool sameCoordinates(const OGRGeometry* a,const OGRGeometry* b,double tolerance){
  if(!a||!b)return a==b;if(a->getGeometryType()!=b->getGeometryType())return false;
  const auto type=wkbFlatten(a->getGeometryType());
  auto xy=[&](double x,double y,double u,double v){const auto epsilon=std::numeric_limits<double>::epsilon()*8*std::max({1.0,std::abs(x),std::abs(y),std::abs(u),std::abs(v)});return std::abs(x-u)<=tolerance+epsilon&&std::abs(y-v)<=tolerance+epsilon;};
  if(type==wkbPoint){auto* p=a->toPoint();auto* q=b->toPoint();return xy(p->getX(),p->getY(),q->getX(),q->getY());}
  if(type==wkbLineString||type==wkbLinearRing){auto* p=a->toLineString();auto* q=b->toLineString();if(p->getNumPoints()!=q->getNumPoints())return false;for(int i=0;i<p->getNumPoints();++i)if(!xy(p->getX(i),p->getY(i),q->getX(i),q->getY(i)))return false;return true;}
  if(type==wkbPolygon){auto* p=a->toPolygon();auto* q=b->toPolygon();if(p->getNumInteriorRings()!=q->getNumInteriorRings()||!sameCoordinates(p->getExteriorRing(),q->getExteriorRing(),tolerance))return false;for(int i=0;i<p->getNumInteriorRings();++i)if(!sameCoordinates(p->getInteriorRing(i),q->getInteriorRing(i),tolerance))return false;return true;}
  if(OGR_GT_IsSubClassOf(type,wkbGeometryCollection)){auto* p=a->toGeometryCollection();auto* q=b->toGeometryCollection();if(p->getNumGeometries()!=q->getNumGeometries())return false;for(int i=0;i<p->getNumGeometries();++i)if(!sameCoordinates(p->getGeometryRef(i),q->getGeometryRef(i),tolerance))return false;return true;}return false;
 }
 bool geometryPersisted(const Unit& u,const OGRGeometry* expected,const OGRGeometry* actual){
  if(!expected||!actual)return expected==actual;
  if(hex(expected)==hex(actual))return true;
  // Orientation/start-ring normalization preserves vertex counts; no topological
  // "Equals" shortcut may conceal dropped vertices or simplified linework.
  auto input=geom(expected->clone());const auto grid=u.meta["info"]["mapInfoGrid"];
  if(grid.IsValid()){
   const double xs=grid.GetDouble("xScale"),ys=grid.GetDouble("yScale"),dx=grid.GetDouble("xDisplacement"),dy=grid.GetDouble("yDisplacement");const int q=grid.GetInteger("quadrant");
   const double xp=std::pow(10.0,std::round(std::log10(xs))),yp=std::pow(10.0,std::round(std::log10(ys)));
   coordinates(input.get(),[&](double x,double y){const bool flipX=q==0||q==2||q==3,flipY=q==0||q==3||q==4;
    const double ix=std::round((flipX?-x:x)*xs+(flipX?-dx:dx)),iy=std::round((flipY?-y:y)*ys+(flipY?-dy:dy));
    x=flipX?-(ix+dx)/xs:(ix-dx)/xs;y=flipY?-(iy+dy)/ys:(iy-dy)/ys;
    return std::make_pair(std::round(x*xp)/xp,std::round(y*yp)/yp);
   });
  }
  auto a=geom(input->Normalize()),b=geom(actual->Normalize());if(!a||!b)return false;
  if(grid.IsValid())return sameCoordinates(a.get(),b.get(),0);
  if(hex(a.get())==hex(b.get()))return true;
  const double resolution=u.meta["info"].GetDouble("xyResolution");
  if(!(resolution>0&&std::isfinite(resolution)))return false;
  if(OGR_GT_HasZ(expected->getGeometryType())||OGR_GT_HasM(expected->getGeometryType()))return false;
  return sameCoordinates(a.get(),b.get(),resolution/2);
 }

 std::string persistedProblem(const Unit& u,OGRFeature* expected,OGRFeature* actual){
   if(!actual)return "无法按原标识回读";
   auto a=writable(u,properties(expected)),b=writable(u,properties(actual));std::string fields;
   for(const auto& f:a.GetChildren())if(json(f)!=json(b[f.GetName()])){if(!fields.empty())fields+="、";fields+=f.GetName();auto describe=[](const J& x){return x.GetType()==J::Type::Null?"NULL":x.GetType()==J::Type::String&&x.ToString().empty()?"空文本":"非空值";};fields+="（"+std::string(describe(f))+" / "+describe(b[f.GetName()])+"）";}
   if(!fields.empty())return "字段回读不一致："+fields;
   return geometryPersisted(u,expected->GetGeometryRef(),actual->GetGeometryRef())?"":"几何回读与来源精度不一致";
  }
 J writeRows(Store& s,Unit& u,const J& req,DS& d,OGRLayer* l,bool staged,GIntBig nextGeoJSONFID){
   const auto liveInfo=u.meta["info"].GetString("driver")=="OpenFileGDB"?layerInfo(d.get(),l):providerInfo(source(u));
    need(schemaSignature(liveInfo)==schemaSignature(u.meta["info"]),"SCHEMA_CHANGED","源字段结构已变化");
   Stmt q(s.db,"SELECT base,current FROM records WHERE unit=? AND base<>current ORDER BY rowid");q.text(1,u.id);J idMap;
   while(q.next()){
    cancel(req);auto before=s.raw(q.str(0)),after=s.raw(q.str(1));const bool add=q.str(0).empty(),del=q.str(1).empty();
    auto f=add?feature(OGRFeature::CreateFeature(l->GetLayerDefn())):feature(l->GetFeature(fid(before["fid"])));
    if(!add)need(f&&sourceMatches(f.get(),before),"SOURCE_CONFLICT","源记录在保存前被修改，当前事务已回滚");
    if(del){need(l->DeleteFeature(f->GetFID())==OGRERR_NONE,"SOURCE_WRITE_FAILED","删除失败，当前源事务已回滚");continue;}
    // Some drivers take ownership of the geometry passed to UpdateFeature.
    // Snapshot the expected feature before handing it to the provider.
    auto expectedWrite=feature(nullptr);
    if(add){f->FillUnsetWithDefault(FALSE,nullptr);setProperties(f.get(),writable(u,after["properties"]));auto g=unhex(after.GetString("wkbHex"));validateGeometry(g.get(),l);f->SetGeometry(g.get());if(staged&&EQUAL(d->GetDriver()->GetDescription(),"GeoJSON")){need(nextGeoJSONFID<std::numeric_limits<GIntBig>::max(),"FID_EXHAUSTED","原来源整数标识已用尽");f->SetFID(nextGeoJSONFID++);}if(!staged)expectedWrite=feature(f->Clone());need(l->CreateFeature(f.get())==OGRERR_NONE,"SOURCE_WRITE_FAILED","新建要素失败，当前源事务已回滚");idMap.Add(after.GetString("fid"),std::to_string(f->GetFID()));}
    else{
     J changed;for(const auto& v:after["properties"].GetChildren())if(json(v)!=json(before["properties"][v.GetName()]))changed.Add(v.GetName(),v);setProperties(f.get(),changed);
     if(before.GetString("wkbHex")!=after.GetString("wkbHex")){auto g=unhex(after.GetString("wkbHex"));validateGeometry(g.get(),l);f->SetGeometry(g.get());}
     std::vector<int> updated;for(const auto& v:changed.GetChildren())updated.push_back(f->GetFieldIndex(v.GetName().c_str()));
     int geometryIndex=0;const int geometryCount=before.GetString("wkbHex")!=after.GetString("wkbHex")?1:0;
     bool generated=false;for(const auto& field:u.meta["info"].GetArray("schema"))generated=generated||field.GetBool("generated");
     if(!staged)expectedWrite=feature(f->Clone());
      if(generated&&source(u).GetString("path").rfind("gwprovider:",0)!=0){
      need(geometryCount==0,"CAPABILITY_DENIED","带自动计算字段的几何写回适配尚未完成；本次事务回滚");
      // Local SQLite-family adapter only. Names come from the verified schema;
      // values come from typed OGR fields, with text quoted as SQL literals.
      // This never handles SDE, Oracle or PostgreSQL.
      std::string statement="UPDATE "+quote(l->GetName())+" SET ";bool first=true;
      for(int index:updated){
       if(!first)statement+=",";first=false;auto* fd=f->GetFieldDefnRef(index);
       statement+=quote(fd->GetNameRef())+"=";
       if(!f->IsFieldSetAndNotNull(index))statement+="NULL";
       else if(fd->GetType()==OFTInteger||fd->GetType()==OFTInteger64||fd->GetType()==OFTReal)statement+=f->GetFieldAsString(index);
       else{auto text=std::string(f->GetFieldAsString(index));if(fd->GetType()==OFTDate||fd->GetType()==OFTDateTime)std::replace(text.begin(),text.end(),'/','-');statement+=literal(text);}
      }
      if(!first){statement+=" WHERE "+quote(l->GetFIDColumn())+"="+std::to_string(f->GetFID());sql(d.get(),statement);}
     }else need(l->UpdateFeature(f.get(),int(updated.size()),updated.empty()?nullptr:updated.data(),geometryCount,geometryCount?&geometryIndex:nullptr,false)==OGRERR_NONE,"SOURCE_WRITE_FAILED","更新要素失败，当前源事务已回滚");
    }
    // Staged drivers are checked from the reopened file below, after indexes flush.
    if(staged)continue;
    auto reread=feature(l->GetFeature(f->GetFID()));auto problem=persistedProblem(u,expectedWrite.get(),reread.get());need(problem.empty(),"READBACK_FAILED","原来源未提交："+problem);
   }
   return idMap;
 }

 struct QgisFileTiming{
  double open=0,commit=0,close=0;
  int spatialRefreshes=0;
  bool reportedIndexRefreshes=false;
  A spatialIndexes;
 };
 void sendQgisRows(Store& s,Unit& u,const J& req,OGRLayer* sourceLayer,bool geoPackage=false){
  Stmt rows(s.db,"SELECT base,current FROM records WHERE unit=? AND base<>current ORDER BY rowid");
  rows.text(1,u.id);
  A batch;
  size_t bytes=0;
  const auto send=[&]{
   if(!batch.Size())return;
   cancel(req);J data;data.Add("rows",batch);auto result=providerRPC("qgis_file","file_rows",data);
   if(geoPackage){
    need(result["geometryDifferences"].GetType()==J::Type::Array,"EDIT_PROTOCOL","GeoPackage 几何回读结果无效");
    for(const auto& difference:result.GetArray("geometryDifferences")){
     const int index=difference.GetInteger("index",-1);
     need(index>=0&&index<batch.Size(),"EDIT_PROTOCOL","GeoPackage 几何回读标识无效");
     const auto row=batch[index];
     const auto expected=unhex(row.GetString(row["wkbHex"].IsValid()?"wkbHex":"expectedWkbHex"));
     const auto actual=unhex(difference.GetString("wkbHex"));
     need(geometryPersisted(u,expected.get(),actual.get()),"READBACK_FAILED","几何回读与来源精度不一致，本次事务已回滚");
    }
   }
   batch=A();bytes=0;
  };
  bool generated=false;
  if(geoPackage)for(const auto& field:u.meta["info"].GetArray("schema"))generated=generated||field.GetBool("generated");
  while(rows.next()){
   cancel(req);
   const bool add=rows.str(0).empty(),remove=rows.str(1).empty();
   const auto before=s.raw(rows.str(0)),after=s.raw(rows.str(1));
   if(!add){
    auto original=feature(sourceLayer->GetFeature(fid(before["fid"])));
    need(original&&sourceMatches(original.get(),before),"SOURCE_CONFLICT","源记录在保存前被修改，原来源未修改");
   }
   J row,values;
   row.Add("kind",add?"create":remove?"delete":"update");
   row.Add("fid",(add?after:before).GetString("fid"));
   if(!remove){
    if(add)values=writable(u,after["properties"]);
    else for(const auto& value:after["properties"].GetChildren())
     if(json(value)!=json(before["properties"][value.GetName()]))values.Add(value.GetName(),value);
    row.Add("values",values);
    const bool changesGeometry=add||before.GetString("wkbHex")!=after.GetString("wkbHex");
    if(changesGeometry){
     need(add||!generated,"CAPABILITY_DENIED","带自动计算字段的几何写回适配尚未完成；本次事务回滚");
     row.Add("wkbHex",after.GetString("wkbHex"));
    }
    if(geoPackage){
     row.Add("expectedValues",writable(u,after["properties"]));
     if(!changesGeometry)row.Add("expectedWkbHex",after.GetString("wkbHex"));
    }
   }
   bytes+=json(row).size();batch.Add(row);
   if(batch.Size()==512||bytes>=4*1024*1024)send();
  }
  send();cancel(req);
 }
 J commitQgisFileLayer(Store& s,Unit& u,const J& req,const J& staged,OGRLayer* sourceLayer,
                       GDALDataset* reader,QgisFileTiming& timing){
  need(schemaSignature(layerInfo(reader,sourceLayer))==schemaSignature(u.meta["info"]),
       "SCHEMA_CHANGED","源字段结构已变化");
  const auto start=editNow();
  J target;target.Add("path",staged.GetString("path"));target.Add("layer",u.meta.GetString("layer"));
  providerRPC("qgis_file","file_begin",target);
  timing.open+=editMs(start);
  try{
   if(u.plan["fieldChange"].IsValid()){
    checkFieldDependencies(reader,sourceLayer,u.plan["fieldChange"]);
    providerRPC("qgis_file","file_schema",u.plan["fieldChange"]);
   }
   else sendQgisRows(s,u,req,sourceLayer);
   auto result=providerRPC("qgis_file","file_commit",J());
   need(result["idMap"].GetType()==J::Type::Object,"EDIT_PROTOCOL","QGIS C++ 未返回要素标识");
   timing.commit+=result.GetDouble("commitMs");
   timing.close+=result.GetDouble("closeMs");
   auto spatial=result.GetObj("spatialIndexTiming");
   if(spatial.GetType()==J::Type::Object){
    spatial.Add("layer",u.meta.GetString("layer"));
    spatial.Add("writerCloseMs",result.GetDouble("closeMs"));
    timing.spatialIndexes.Add(spatial);
   }
   if(result["spatialIndexRefreshes"].IsValid()){
    timing.spatialRefreshes+=result.GetInteger("spatialIndexRefreshes");
    timing.reportedIndexRefreshes=true;
   }
   return result["idMap"];
  }catch(...){
   try{providerRPC("qgis_file","file_abort",J());}catch(const std::exception&){}
   throw;
  }
 }

 J commitQgisGeoPackage(Store& s,Unit& u,const J& req,const J& source,bool& commitIssued){
  const auto id=u.plan.GetString("commitId");
  J target;
  target.Add("path",source.GetString("path"));target.Add("layer",source.GetString("layer"));
  target.Add("commitId",id);target.Add("planHash",u.plan.GetString("planHash"));
  providerRPC("qgis_file","file_gpkg_begin",target);
  try{
   // QGIS now owns the write lock. The reader sees the pre-transaction source.
   {
    auto reader=open(source);auto* sourceLayer=layer(reader.get(),source);
    need(schemaSignature(layerInfo(reader.get(),sourceLayer))==schemaSignature(u.meta["info"]),
         "SCHEMA_CHANGED","源字段结构已变化，本次事务已回滚");
    if(u.plan["fieldChange"].IsValid()){
     checkFieldDependencies(reader.get(),sourceLayer,u.plan["fieldChange"]);
     providerRPC("qgis_file","file_schema",u.plan["fieldChange"]);
    }
    else sendQgisRows(s,u,req,sourceLayer,true);
   }
   cancel(req);
   commitIssued=true;
   auto result=providerRPC("qgis_file","file_gpkg_commit",J());
   need(result.GetString("commitId")==id&&result.GetString("durability")=="COMMITTED"&&
        result.GetString("commitEngine")=="QGIS C++"&&result["idMap"].GetType()==J::Type::Object,
        "COMMIT_UNKNOWN","QGIS C++ 回执不完整，请核查来源回执");
   return result;
  }catch(const Failure& error){
   try{providerRPC("qgis_file","file_abort",J());}catch(const std::exception&){}
   if(error.code=="QGIS_GPKG_ROLLED_BACK"){
    commitIssued=false;
    throw Failure("SOURCE_WRITE_FAILED","QGIS C++ 保存未完成，源事务已回滚，草稿保留");
   }
   if(commitIssued)throw Failure("COMMIT_UNKNOWN","QGIS C++ 提交结果尚未确认，草稿保留，请核查来源回执");
   throw;
  }catch(...){
   try{providerRPC("qgis_file","file_abort",J());}catch(const std::exception&){}
   throw;
  }
 }

 struct VerifiedLayer{
  gdbcache::Overrides geometry;
  std::set<std::string> fields;
  A bounds;
  bool precise=false;
  J displayChange(const std::string& name,const std::vector<std::string>& others)const{
   J change;change.Add("layer",name);change.Add("precise",precise);change.Add("geometryChanged",!geometry.empty());
   if(precise)change.Add("bounds3857",bounds);
   A otherLayers,attributes;for(const auto& layer:others)otherLayers.Add(layer);
   for(const auto& field:fields)attributes.Add(field);
   change.Add("otherLayers",otherLayers);change.Add("fields",attributes);return change;
  }
 };
 VerifiedLayer verifyRows(Store& s,Unit& u,const J& req,OGRLayer* check,const J& idMap,bool directory){
  VerifiedLayer output;
  auto& geometryChanges=output.geometry;auto& renderFields=output.fields;auto& tileBounds=output.bounds;
     const bool spatialGdb=directory&&check->GetGeomType()!=wkbNone;



     bool preciseTileBounds=spatialGdb&&check->GetSpatialRef();
     std::unique_ptr<OGRSpatialReference> mercator;
     if(preciseTileBounds)mercator=std::make_unique<OGRSpatialReference>(crs("EPSG:3857"));
     const auto addTileBounds=[&](const OGRGeometry* geometry){
      if(!preciseTileBounds||!geometry||geometry->IsEmpty())return;
      if(tileBounds.Size()>=4096){preciseTileBounds=false;return;}
      try{
       auto projected=geom(geometry->clone());
       reproject(projected.get(),check->GetSpatialRef(),mercator.get());
       OGREnvelope bounds;projected->getEnvelope(&bounds);
       if(gdbcache::valid(bounds))tileBounds.Add(gdbcache::bounds(bounds));
       else preciseTileBounds=false;
      }catch(const std::exception&){preciseTileBounds=false;}
     };
     Stmt v(s.db,"SELECT base,current FROM records WHERE unit=? AND base<>current ORDER BY rowid");v.text(1,u.id);
     while(v.next()){
      cancel(req);auto before=s.raw(v.str(0)),after=s.raw(v.str(1));std::string key=v.str(1).empty()?before.GetString("fid"):after.GetString("fid");if(v.str(0).empty())key=idMap.GetString(key);
      J fid_;fid_.Add("v",key);auto actual=feature(check->GetFeature(fid(fid_["v"])));
      if(v.str(1).empty())need(!actual,"UNSTABLE_FID","此驱动在删除后改变了要素标识，原来源未修改");
      else{auto expected=feature(OGRFeature::CreateFeature(check->GetLayerDefn()));setProperties(expected.get(),writable(u,after["properties"]));auto geometry=unhex(after.GetString("wkbHex"));expected->SetGeometry(geometry.get());auto problem=persistedProblem(u,expected.get(),actual.get());need(problem.empty(),"READBACK_FAILED","原来源未修改："+problem);}
      if(spatialGdb){
       const auto oldGeometry=unhex(before.GetString("wkbHex"));
       const auto* newGeometry=actual?actual->GetGeometryRef():nullptr;
       if(v.str(0).empty()||v.str(1).empty()||before.GetString("wkbHex")!=after.GetString("wkbHex")){
        auto& envelope=geometryChanges[fid(fid_["v"])];
        if(newGeometry&&!newGeometry->IsEmpty()){
         OGREnvelope bounds;newGeometry->getEnvelope(&bounds);envelope=bounds;
        }
        addTileBounds(oldGeometry.get());
       }else{
        const auto previous=before["properties"],persisted=properties(actual.get());
        for(const auto& value:persisted.GetChildren()){
         if(json(previous[value.GetName()])!=json(value))renderFields.insert(value.GetName());
        }
       }
       addTileBounds(newGeometry);
      }
     }
    output.precise=preciseTileBounds;return output;
 }

 void savePlan(Store& s,const Unit& u){
  Stmt write(s.db,"UPDATE units SET plan=? WHERE id=?");write.blob(1,protect(json(u.plan)));write.text(2,u.id);write.run();
 }
 void verifyPlan(const Unit& u,const J& req){
  revision(u,req);
  need(u.plan.IsValid()&&req.GetString("commitId")==u.plan.GetString("commitId")&&
       req.GetString("planHash")==u.plan.GetString("planHash")&&u.plan.GetLong("revision")==u.revision,
       "PLAN_STALE","保存计划已过期");
  usable(u);
 }
 void clearFilePlan(Unit& u){
  for(const char* key:{"fileStage","stageResult","fileStageId","sharedFileUnits"})u.plan.Delete(key);
 }
 J recoverSharedFile(Store& s,Unit& anchor){
  const auto journal=anchor.plan["fileStage"];
  const auto groupId=anchor.plan.GetString("fileStageId");
  const auto members=anchor.plan.GetArray("sharedFileUnits");
  const auto path=anchor.meta.GetString("path");
  const auto original=fp(path),root=fp(journal.GetString("root"));
  need(token(groupId,32)&&members.Size()>1&&path==journal.GetString("original")&&
       root.parent_path()==original.parent_path()&&root.filename()==(".zgw-edit-"+groupId),
       "WORKSPACE_CORRUPT","同库恢复记录与原来源不一致");
  for(auto folder=original.parent_path();!folder.empty();){
   const auto attrs=GetFileAttributesW(folder.c_str());
   need(attrs==INVALID_FILE_ATTRIBUTES||!(attrs&FILE_ATTRIBUTE_REPARSE_POINT),
        "SOURCE_DENIED","恢复路径含重解析目录，未自动覆盖");
   const auto parent=folder.parent_path();if(parent==folder)break;folder=parent;
  }
  std::vector<Unit> units;
  std::set<std::string> seen;
  for(const auto& item:members){
   const auto id=item.ToString();
   need(seen.insert(id).second,"WORKSPACE_CORRUPT","同库恢复会话重复");
   Stmt ownership(s.db,"SELECT meta FROM units WHERE id=?");ownership.text(1,id);
   need(ownership.next(),"WORKSPACE_CORRUPT","缺少同库编辑会话");
   const auto meta=parse(protect(ownership.str(0),true));
   J target;target.Add("sessionId",id);target.Add("owner",meta.GetString("owner"));
   target.Add("principal",anchor.meta.GetString("principal"));
   auto u=unit(s,target);
   need(u.meta.GetString("path")==path&&u.plan.GetString("fileStageId")==groupId&&
        json(u.plan["fileStage"])==json(journal)&&json(u.plan["sharedFileUnits"])==json(members)&&
        (u.state=="unknown"||u.state=="committing"),"WORKSPACE_CORRUPT","同库恢复会话不完整");
   units.push_back(std::move(u));
  }
  need(seen.count(anchor.id),"WORKSPACE_CORRUPT","恢复会话不在本次同库保存中");
  FileStage recovery(journal);
  const bool committed=recovery.after.Size()&&matchesFiles(recovery.original,recovery.after);
  if(committed){
   for(const auto& u:units)need(u.plan["stageResult"].IsValid(),"WORKSPACE_CORRUPT","缺少同库保存回执");
  }else need(recovery.restore(),"COMMIT_UNKNOWN","来源或备份存在无法确认的外部变化，未自动覆盖");
  J result;
  {
   Transaction txn(s);
   for(auto& u:units){
    auto saved=u.plan["stageResult"];
    if(committed)finalizeUnit(s,u,saved);
    else{clearFilePlan(u);setState(s,u,"dirty",false,false);savePlan(s,u);}
    if(u.id==anchor.id){
     anchor=u;
     result=committed?commitReply(s,u,saved):finish(s,u);
    }
   }
   txn.commit();
  }
  recovery.cleanup();
  if(!committed){result.Add("durability","NOT_COMMITTED");result.Add("message","原来源已核对，整组编辑草稿保留");}
  return result;
 }
 J executeSharedFile(Store& s,const J& req){
  const auto requested=req.GetArray("units");
  need(requested.Size()>1&&req.GetBool("publishGate"),"INVALID_PARAMETER","同库保存需要多个会话和发布保护");
  std::vector<Unit> units;
  std::set<std::string> targets,members;
  A memberIds;
  std::string path;
  for(const auto& item:requested){
   J target=item;
   for(const char* key:{"owner","principal"})target.Add(key,req.GetString(key));
   auto u=unit(s,target);verifyPlan(u,target);
   const auto name=u.meta.GetString("layer"),sourcePath=u.meta.GetString("path");
   if(path.empty())path=sourcePath;
   need(sourcePath==path&&u.meta["info"].GetString("driver")=="OpenFileGDB"&&
        !u.plan["fileStage"].IsValid()&&members.insert(u.id).second&&
        std::none_of(targets.begin(),targets.end(),[&](const auto& prior){return EQUAL(prior.c_str(),name.c_str());}),
        "INVALID_SOURCE","同库保存需要一个 FileGDB 内的不同图层");
   targets.insert(name);
   units.push_back(std::move(u));memberIds.Add(units.back().id);
  }
  const auto groupId=units.front().plan.GetString("commitId");
  need(token(groupId,32),"INVALID_PARAMETER","同库保存编号无效");
  const auto start=GetTickCount64();
  cancel(req);
  J timing;
  FileStage files(source(units.front()),groupId,targets,req.GetArray("stageSeeds"));
  files.addStageTimings(timing);
  const auto stageReady=GetTickCount64();
  const auto saveJournal=[&](bool initial,const std::vector<J>& results){
   Transaction txn(s);
   for(size_t i=0;i<units.size();++i){
    auto& u=units[i];clearFilePlan(u);
    u.plan.Add("fileStage",files.journal());u.plan.Add("fileStageId",groupId);u.plan.Add("sharedFileUnits",memberIds);
    if(!initial)u.plan.Add("stageResult",results[i]);
    setState(s,u,"committing",false,false);savePlan(s,u);
   }
   txn.commit();
  };
  const auto initialJournal=editNow();
  saveJournal(true,{});
  const auto initialJournalMs=editMs(initialJournal);
  bool published=false;
  std::vector<J> results;
  QgisFileTiming qgisTiming;
  try{
   auto staged=source(units.front());staged.Delete("path");staged.Add("path",ps(files.work));
   const auto stagedOpen=editNow();
   auto dataset=open(staged);
   timing.Add("stagedOpenMs",editMs(stagedOpen));
   const auto rowWrite=editNow();
   for(auto& u:units){
    cancel(req);auto src=source(u);auto* l=layer(dataset.get(),src);
    auto ids=commitQgisFileLayer(s,u,req,staged,l,dataset.get(),qgisTiming);
    J result;result.Add("ok",true);result.Add("durability","COMMITTED");result.Add("idMap",ids);
    result.Add("commitEngine","QGIS C++");
    result.Add("commitId",u.plan.GetString("commitId"));results.push_back(result);
   }
   const auto writeElapsed=editMs(rowWrite);
   timing.Add("rowWriteMs",std::max(0.0,writeElapsed-qgisTiming.open-qgisTiming.commit-qgisTiming.close));
   timing.Add("qgisFileOpenMs",qgisTiming.open);
   timing.Add("qgisCommitMs",qgisTiming.commit);
   timing.Add("qgisWriterCloseMs",qgisTiming.close);
   if(qgisTiming.reportedIndexRefreshes)timing.Add("qgisSpatialRefreshes",qgisTiming.spatialRefreshes);
   const auto flushStart=GetTickCount64();
   const auto writerClose=editNow();
   dataset.reset();
   timing.Add("writerCloseMs",editMs(writerClose));
   const auto flushEnd=GetTickCount64();
   const auto readback=editNow();
   auto reader=open(staged);
   std::vector<VerifiedLayer> verified;
   GInt64 geometryCount=0;
   for(size_t i=0;i<units.size();++i){
    auto& u=units[i];auto* l=layer(reader.get(),source(u));
    verified.push_back(verifyRows(s,u,req,l,results[i]["idMap"],true));
    geometryCount+=static_cast<GInt64>(verified.back().geometry.size());
    results[i].Add("count",double(visibleFeatureCount(l)));
   }
   reader.reset();timing.Add("readbackMs",editMs(readback));
   const auto seal=editNow();files.seal(&timing);timing.Add("sealMs",editMs(seal));
   auto stats=files.metrics();stats.Add("batchLayers",int(units.size()));
   const auto commitTime=GInt64(qgisTiming.commit+qgisTiming.close);
   stats.Add("stageMs",GInt64(stageReady-start));stats.Add("writeMs",std::max<GInt64>(0,GInt64(flushStart-stageReady)-commitTime));
   stats.Add("flushMs",GInt64(flushEnd-flushStart)+commitTime);stats.Add("verifyMs",GInt64(GetTickCount64()-flushEnd));
   const auto cachePrepare=editNow();
   gdbcache::Preparation cache;
   try{
    std::map<std::string,gdbcache::Overrides> changes;
    for(size_t i=0;i<units.size();++i)changes.emplace(units[i].meta.GetString("layer"),verified[i].geometry);
    cache=gdbcache::prepare(files.original,files.work,changes);
   }catch(const std::exception&){/* Derived cache errors do not prevent source publication. */}
   stats.Add("displayCacheLayers",GInt64(cache.reused));stats.Add("displayGeometryChanges",geometryCount);
   J renderChange;
   if(cache.identified){
    A layers;
    for(size_t i=0;i<units.size();++i)layers.Add(verified[i].displayChange(units[i].meta.GetString("layer"),cache.otherChanges));
    renderChange.Add("layers",layers);
   }
   timing.Add("cachePrepareMs",editMs(cachePrepare));
   results.front().Add("fileStageStats",stats);
   const auto journal=editNow();
   saveJournal(false,results);
   timing.Add("journalMs",initialJournalMs+editMs(journal));
   cancel(req);
   const auto gate=editNow();
   providerRPC(path,"file_publish",renderChange);
   timing.Add("publishGateMs",editMs(gate));
   files.retain=true;
   const auto publishStart=GetTickCount64();
   files.publish();published=true;
   stats.Add("publishMs",GInt64(GetTickCount64()-publishStart));stats.Delete("verifiedFromCacheBytes");
   stats.Add("verifiedFromCacheBytes",files.verified.reusedBytes);
   results.front().Delete("fileStageStats");results.front().Add("fileStageStats",stats);
   const auto finalizeStart=editNow();
   {
    Transaction txn(s);
    for(size_t i=0;i<units.size();++i)finalizeUnit(s,units[i],results[i]);
    txn.commit();
   }
   timing.Add("finalizeMs",editMs(finalizeStart));
  }catch(...){
   const bool unknown=published||(files.publicationStarted&&!matchesFiles(files.original,files.before));
   Transaction txn(s);
   for(auto& u:units){
    J target;target.Add("sessionId",u.id);target.Add("owner",req.GetString("owner"));target.Add("principal",req.GetString("principal"));
    u=unit(s,target);
    if(!unknown)clearFilePlan(u);
    setState(s,u,unknown?"unknown":"dirty",false,false);savePlan(s,u);
   }
   txn.commit();
   if(!unknown)files.cleanup();
   else throw Failure("COMMIT_UNKNOWN","同库发布结果需核查，备份和整组草稿保留");
   throw;
  }
  const auto cleanup=editNow();files.cleanup();timing.Add("cleanupMs",editMs(cleanup));
  A replies;for(size_t i=0;i<units.size();++i){
   auto reply=commitReply(s,units[i],results[i]);
   if(i==0){
    reply.Add("fileTimingMs",timing);
    if(qgisTiming.spatialIndexes.Size())reply.Add("fileSpatialIndexTiming",qgisTiming.spatialIndexes);
   }
   replies.Add(reply);
  }
  J out;out.Add("ok",true);out.Add("items",replies);return out;
 }
 J execute(Store& s,Unit& u,const J& req,bool statusOnly=false){
  if(!u.plan.IsValid()&&u.meta["lastCommit"].IsValid()){
   auto last=u.meta["lastCommit"],plan_=u.meta["lastPlan"];
   if(statusOnly||(req.GetString("commitId")==plan_.GetString("commitId")&&req.GetString("planHash")==plan_.GetString("planHash"))){
    return commitReply(s,u,last);
   }
  }
  if(u.plan["sharedFileUnits"].IsValid()){
   need(statusOnly&&req.GetBool("publishGate"),"COMMIT_UNKNOWN","请先核查同库提交结果");
   providerRPC(u.meta.GetString("path"),"file_publish",J());
   return recoverSharedFile(s,u);
  }
  if(!statusOnly)revision(u,req);
  need(u.plan.IsValid(),"PLAN_STALE","没有可执行的保存计划");
  if(!statusOnly){need(req.GetString("commitId")==u.plan.GetString("commitId")&&req.GetString("planHash")==u.plan.GetString("planHash")&&u.plan.GetLong("revision")==u.revision,"PLAN_STALE","保存计划已过期");usable(u);}
  auto src=source(u);const bool remote=src.GetString("path").rfind("gwprovider:",0)==0;const bool staged=u.meta["info"].GetString("writeAdapter")=="original-file-journal";
   const bool qgisGeoPackage=!remote&&!staged&&u.meta["info"].GetString("driver")=="GPKG";
   const bool gated=req.GetBool("publishGate")&&staged&&u.meta["info"].GetString("driver")=="OpenFileGDB";
    bool locked=false;
    auto publicationGate=[&](const J& change=J()){
     if(gated&&!locked){providerRPC(u.meta.GetString("path"),"file_publish",change);locked=true;}
    };
    if(staged&&u.plan["fileStage"].IsValid()){
     publicationGate();
    FileStage recovery(u.plan["fileStage"]);
    if(recovery.after.Size()&&matchesFiles(recovery.original,recovery.after)&&u.plan["stageResult"].IsValid()){auto out=finalize(s,u,u.plan["stageResult"]);recovery.cleanup();return out;}
    if(recovery.restore()){recovery.cleanup();Transaction tx(s);setState(s,u,dirty(s,u),false,false);u.plan.Delete("fileStage");u.plan.Delete("stageResult");Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();tx.commit();if(statusOnly){auto out=finish(s,u);out.Add("durability","NOT_COMMITTED");out.Add("message","已核对并恢复原来源文件，全部编辑草稿保留，可重新保存");return out;}}
    else throw Failure("COMMIT_UNKNOWN","原来源与恢复备份仍需人工核查，未覆盖任何无法确认的外部修改");
   }
   if(staged&&statusOnly){
    if(u.plan["fieldChange"].IsValid()&&(u.state=="unknown"||u.state=="committing")){
     Transaction tx(s);setState(s,u,dirty(s,u));tx.commit();
    }
    auto out=finish(s,u);out.Add("durability","NOT_COMMITTED");out.Add("message","未发布来源文件，编辑草稿保留");return out;
   }
   const auto saveStart=GetTickCount64();
   std::unique_ptr<FileStage> files;
   if(staged){files=std::make_unique<FileStage>(src,u.plan.GetString("commitId"),std::set<std::string>{},req.GetArray("stageSeeds"));src.Delete("path");src.Add("path",ps(files->work));}
   J timing;
   if(staged)files->addStageTimings(timing);
   const auto stageReady=GetTickCount64();
   const auto stagedOpen=editNow();
   const bool qgisFile=staged&&files->directory&&u.meta["info"].GetString("driver")=="OpenFileGDB";
   auto d=open(src,!statusOnly&&!qgisFile&&!qgisGeoPackage);need(remote||staged||std::string(d->GetDriver()->GetDescription())=="GPKG"||std::string(d->GetDriver()->GetDescription())=="SQLite","CAPABILITY_DENIED","此来源尚未通过安全写回适配");
   if(staged)timing.Add("stagedOpenMs",editMs(stagedOpen));
  const auto id=u.plan.GetString("commitId"),digest=u.plan.GetString("planHash");
  const auto fieldChange=u.plan["fieldChange"];
  auto existing=(staged||remote)?nil():receipt(d.get(),id,digest);
  if(existing.IsValid()){
   if(fieldChange.IsValid()&&!existing["fieldInfo"].IsValid()){d.reset();attachFieldInfo(u,existing,providerInfo(src));}
   return finalize(s,u,existing);
  }
  if(statusOnly&&fieldChange.IsValid()&&remote&&u.state=="unknown"){
   try{
    J result;result.Add("idMap",J());result.Add("count",u.meta["info"].GetDouble("count"));
    attachFieldInfo(u,result,providerInfo(src));
    return finalize(s,u,result);
   }catch(const Failure& error){if(error.code!="FIELD_READBACK_FAILED")throw;}
  }
  if(statusOnly){auto out=finish(s,u);out.Add("durability","NOT_FOUND");out.Add("message","尚未找到源事务回执；工作区保留，请核对来源后处理，未自动重复提交");return out;}
  auto* l=layer(d.get(),src);
  const auto initialJournal=editNow();
  {Transaction txn(s);setState(s,u,"committing",false,false);txn.commit();}
  const auto initialJournalMs=editMs(initialJournal);
  GIntBig nextGeoJSONFID=0;bool active=false,commitIssued=false;
  try{
    if(remote&&fieldChange.IsValid()){
     auto result=commitRemoteField(u,req,src,d,active,commitIssued);
     return finalize(s,u,result);
    }
    if(qgisGeoPackage){
     d.reset();
     auto result=commitQgisGeoPackage(s,u,req,src,commitIssued);
     if(fieldChange.IsValid())attachFieldInfo(u,result,providerInfo(src));
     return finalize(s,u,result);
    }
       if(staged&&!fieldChange.IsValid()&&std::string(d->GetDriver()->GetDescription())=="GeoJSON"){
     l->ResetReading();while(auto* raw=l->GetNextFeature()){cancel(req);auto f=feature(raw);need(f->GetFID()<std::numeric_limits<GIntBig>::max(),"FID_EXHAUSTED","原来源整数标识已用尽");nextGeoJSONFID=std::max(nextGeoJSONFID,f->GetFID()+1);if(!f->GetNativeData())continue;CPLJSONDocument native;if(native.LoadMemory(f->GetNativeData())){auto data=native.GetRoot();if(!data["id"].IsValid()){data.Add("id",GInt64(f->GetFID()));f->SetNativeData(json(data).c_str());f->SetNativeMediaType("application/vnd.geo+json");need(l->SetFeature(f.get())==OGRERR_NONE,"SOURCE_WRITE_FAILED","GeoJSON标识规范化失败，原来源未修改");}}}l->ResetReading();
    }
if(!staged){need(d->StartTransaction(TRUE)==OGRERR_NONE,"TRANSACTION_UNAVAILABLE","无法开始源事务，数据未修改");active=true;}
   const auto rowWrite=editNow();
   QgisFileTiming qgisTiming;
   J idMap;
   if(qgisFile)idMap=commitQgisFileLayer(s,u,req,src,l,d.get(),qgisTiming);
   else if(fieldChange.IsValid()){
    const auto live=providerInfo(src,d.get(),d.get(),false);
    need(schemaSignature(live)==schemaSignature(u.meta["info"]),"SCHEMA_CHANGED","源字段结构已变化");
    validateFieldChange(live,fieldChange);
    checkFieldDependencies(d.get(),l,fieldChange);
    if(staged&&live.GetString("driver")=="CSV"&&fieldChange.GetString("action")!="add"){
     J requested;requested.Add("path",ps(files->work));requested.Add("original",ps(files->original));
     requested.Add("layer",u.meta.GetString("layer"));requested.Add("change",fieldChange);requested.Add("schema",live["schema"]);
     d.reset();
     providerRPC("csv_schema","csv_schema",requested);
    }else applyOgrField(l,fieldChange,live.GetString("driver"));
   }else idMap=writeRows(s,u,req,d,l,staged,nextGeoJSONFID);
   if(staged)timing.Add("rowWriteMs",std::max(0.0,editMs(rowWrite)-qgisTiming.open-qgisTiming.commit-qgisTiming.close));
   if(qgisFile){
    timing.Add("qgisFileOpenMs",qgisTiming.open);timing.Add("qgisCommitMs",qgisTiming.commit);
    timing.Add("qgisWriterCloseMs",qgisTiming.close);
    if(qgisTiming.reportedIndexRefreshes)timing.Add("qgisSpatialRefreshes",qgisTiming.spatialRefreshes);
   }
   cancel(req);J result;result.Add("ok",true);result.Add("durability","COMMITTED");result.Add("idMap",idMap);result.Add("count",fieldChange.IsValid()?u.plan.GetDouble("fieldSourceCount"):double(l->GetFeatureCount()));result.Add("commitId",id);
   if(qgisFile)result.Add("commitEngine","QGIS C++");
   if(remote){
    u.plan.Add("attemptResult",result);
    {Transaction journal(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();journal.commit();}
    commitIssued=true;need(d->CommitTransaction()==OGRERR_NONE,"COMMIT_UNKNOWN","原库提交结果需要核查");active=false;return finalize(s,u,result);
   }
   if(staged){
     const auto flushStart=GetTickCount64();
      const auto driverFlush=editNow();
      if(!qgisFile&&d){
       need(d->FlushCache()==CE_None,"SOURCE_WRITE_FAILED","暂存来源刷新失败，原来源未修改");
       timing.Add("driverFlushMs",editMs(driverFlush));
      }
      const auto writerClose=editNow();d.reset();timing.Add("writerCloseMs",editMs(writerClose));
     const auto flushEnd=GetTickCount64();
      const auto readback=editNow();
      auto verify=open(src);auto* check=layer(verify.get(),src);
     const auto verifiedRows=verifyRows(s,u,req,check,idMap,files->directory);
     if(fieldChange.IsValid()){
      verify.reset();attachFieldInfo(u,result,providerInfo(src));
      verify=open(src);check=layer(verify.get(),src);
     }
     result.Delete("count");result.Add("count",double(visibleFeatureCount(check)));verify.reset();
     timing.Add("readbackMs",editMs(readback));
     const auto seal=editNow();files->seal(&timing);timing.Add("sealMs",editMs(seal));
     const auto commitTime=GInt64(qgisTiming.commit+qgisTiming.close);
     auto stats=files->metrics();stats.Add("stageMs",GInt64(stageReady-saveStart));stats.Add("writeMs",std::max<GInt64>(0,GInt64(flushStart-stageReady)-commitTime));stats.Add("flushMs",GInt64(flushEnd-flushStart)+commitTime);stats.Add("verifyMs",GInt64(GetTickCount64()-flushEnd));if(files->directory)result.Add("fileStageStats",stats);u.plan.Add("fileStage",files->journal());u.plan.Add("stageResult",result);
     const auto journalStart=editNow();
     {Transaction journal(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();journal.commit();}
     timing.Add("journalMs",initialJournalMs+editMs(journalStart));
     J renderChange;
     const auto cachePrepare=editNow();
     if(files->directory){
      gdbcache::Preparation cacheUpdate;
      try{cacheUpdate=gdbcache::prepare(files->original,files->work,u.meta.GetString("layer"),verifiedRows.geometry);}
      catch(const std::exception&){/* A derived cache must never prevent a verified source save. */}
      if(cacheUpdate.identified)renderChange=verifiedRows.displayChange(u.meta.GetString("layer"),cacheUpdate.otherChanges);
      stats.Add("displayCacheLayers",GInt64(cacheUpdate.reused));
      stats.Add("displayGeometryChanges",GInt64(verifiedRows.geometry.size()));
     }
     timing.Add("cachePrepareMs",editMs(cachePrepare));
     cancel(req);const auto gate=editNow();publicationGate(renderChange);timing.Add("publishGateMs",editMs(gate));
     files->retain=true;commitIssued=true;const auto publishStart=GetTickCount64();files->publish();
     if(files->directory){stats.Add("publishMs",GInt64(GetTickCount64()-publishStart));stats.Delete("verifiedFromCacheBytes");stats.Add("verifiedFromCacheBytes",files->verified.reusedBytes);result.Delete("fileStageStats");result.Add("fileStageStats",stats);}
     const auto finalized=editNow();auto out=finalize(s,u,result);timing.Add("finalizeMs",editMs(finalized));
     const auto cleanup=editNow();files->cleanup();timing.Add("cleanupMs",editMs(cleanup));
     if(files->directory){
      out.Add("fileTimingMs",timing);
      if(qgisTiming.spatialIndexes.Size())out.Add("fileSpatialIndexTiming",qgisTiming.spatialIndexes);
     }
     return out;
    }
    if(fieldChange.IsValid())attachFieldInfo(u,result,providerInfo(src,d.get(),d.get(),false));
    sql(d.get(),"CREATE TABLE IF NOT EXISTS zgw_edit_receipts(id TEXT PRIMARY KEY,plan TEXT NOT NULL,result TEXT NOT NULL)");
   sql(d.get(),"INSERT INTO zgw_edit_receipts(id,plan,result) VALUES("+literal(id)+","+literal(digest)+","+literal(json(result))+")");
   commitIssued=true;need(d->CommitTransaction()==OGRERR_NONE,"COMMIT_UNKNOWN","源提交结果尚未确认，工作区保留，请核查回执");active=false;
   return finalize(s,u,result);
   }catch(...){
    auto failure=std::current_exception();bool conflict=false;
    try{std::rethrow_exception(failure);}catch(const Failure& e){conflict=e.code=="SOURCE_CONFLICT";}catch(...){}
    if(active){try{d->RollbackTransaction();}catch(...){commitIssued=true;}}
    d.reset();
    if(files&&(!commitIssued||!files->publicationStarted||conflict||matchesFiles(files->original,files->before))){commitIssued=false;files->cleanup();u.plan.Delete("fileStage");u.plan.Delete("stageResult");}
    {Transaction txn(s);setState(s,u,commitIssued?"unknown":conflict?"conflict":dirty(s,u),false,false);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();txn.commit();}
    std::rethrow_exception(failure);
   }
 }

 J recoverFileSources(Store& s,const J& req){
  A restored,completed,blocked;Stmt rows(s.db,"SELECT id,gid,meta,revision,state,plan FROM units WHERE state IN ('committing','unknown')");
  std::vector<Unit> pending;
  while(rows.next()){Unit u;u.id=rows.str(0);u.gid=rows.str(1);u.meta=parse(protect(rows.str(2),true));u.revision=rows.integer(3);u.state=rows.str(4);auto plan=rows.str(5);u.plan=plan.empty()?nil():parse(protect(plan,true));if(u.meta.GetString("principal")==req.GetString("principal")&&u.plan["fileStage"].IsValid())pending.push_back(u);}
  for(auto& u:pending){
   J item;item.Add("path",u.meta.GetString("path"));item.Add("layer",u.meta.GetString("layer"));
   try{
    if(u.plan["sharedFileUnits"].IsValid()){
     J key;key.Add("sessionId",u.id);key.Add("owner",u.meta.GetString("owner"));key.Add("principal",req.GetString("principal"));
     u=unit(s,key);
     if(!u.plan["sharedFileUnits"].IsValid())continue;
     auto outcome=recoverSharedFile(s,u);
     if(outcome.GetString("durability")=="COMMITTED")completed.Add(item);else restored.Add(item);
     continue;
    }
    const auto journal=u.plan["fileStage"];const auto original=fp(u.meta.GetString("path")),root=fp(journal.GetString("root"));
    need(ps(original)==journal.GetString("original")&&root.parent_path()==original.parent_path()&&root.filename()==(".zgw-edit-"+u.plan.GetString("commitId")),"WORKSPACE_CORRUPT","恢复记录与原来源不一致，已保留原记录");
    for(auto path=original.parent_path();!path.empty();){auto attributes=GetFileAttributesW(path.c_str());need(attributes==INVALID_FILE_ATTRIBUTES||!(attributes&FILE_ATTRIBUTE_REPARSE_POINT),"SOURCE_DENIED","恢复路径含重解析目录，未自动覆盖");auto parent=path.parent_path();if(parent==path)break;path=parent;}
    FileStage recovery(journal);
    if(recovery.after.Size()&&matchesFiles(original,recovery.after)&&u.plan["stageResult"].IsValid()){finalize(s,u,u.plan["stageResult"]);recovery.cleanup();completed.Add(item);continue;}
    need(recovery.restore(),"COMMIT_UNKNOWN","来源或备份存在无法确认的外部变化，未自动覆盖");
    {Transaction transaction(s);u.plan.Delete("fileStage");u.plan.Delete("stageResult");setState(s,u,"dirty",false,false);Stmt save(s.db,"UPDATE units SET plan=? WHERE id=?");save.blob(1,protect(json(u.plan)));save.text(2,u.id);save.run();transaction.commit();}
    recovery.cleanup();restored.Add(item);
   }catch(const Failure& e){item.Add("code",e.code);item.Add("reason",e.what());blocked.Add(item);}
   catch(...){item.Add("code","RECOVERY_FAILED");item.Add("reason","来源未能自动恢复，备份和草稿均保留");blocked.Add(item);}
  }
  J out;out.Add("ok",true);out.Add("restored",restored);out.Add("completed",completed);out.Add("blocked",blocked);return out;
 }

 void checkClose(Store& s,const Unit& u,const J& req){
  revision(u,req);need(u.state!="unknown"&&u.state!="committing","COMMIT_UNKNOWN","请先核查源事务回执");
  need(dirty(s,u)=="clean"||req.GetBool("discard"),"UNSAVED_CHANGES","仍有未保存修改");
 }
 void removeUnit(Store& s,const Unit& u){
  deleteBounds(s,u);Stmt r(s.db,"DELETE FROM records WHERE unit=?");r.text(1,u.id);r.run();
  Stmt e(s.db,"DELETE FROM events WHERE unit=?");e.text(1,u.id);e.run();Stmt d(s.db,"DELETE FROM units WHERE id=?");d.text(1,u.id);d.run();
 }
 void collectClosedWorkspace(Store& s){
  // Collect unreachable immutable blobs only at an explicit lifecycle boundary.
  // Geometry refs inside encrypted rows remain protected while any unit exists.
  if(count(s,"SELECT count(*) FROM units WHERE id<>?","")==0)s.exec("DELETE FROM blobs");
 }
 J closeUnit(Store& s,Unit& u,const J& req){
  checkClose(s,u,req);
  Transaction txn(s);removeUnit(s,u);clearHistory(s,u);collectClosedWorkspace(s);
  txn.commit();J out;out.Add("ok",true);out.Add("closed",true);return out;
 }
 J closeBatch(Store& s,const J& req){
  const auto requested=req.GetArray("units");
  need(requested.Size()>0,"INVALID_PARAMETER","缺少待关闭的编辑会话");
  Transaction txn(s);
  std::set<std::string> seen;
  std::vector<Unit> closing;
  A items;
  for(const auto& item:requested){
   cancel(req);
   const auto id=item.GetString("sessionId");
   need(!id.empty()&&seen.insert(id).second,"INVALID_SESSION","会话标识缺失或重复");
   J target,result;
   target.Add("sessionId",id);target.Add("revision",item.GetLong("revision",-1));
   target.Add("discard",req.GetBool("discard"));
   for(const char* field:{"principal","owner"})target.Add(field,req.GetString(field));
   result.Add("sessionId",id);
   try{
    auto u=unit(s,target);checkClose(s,u,target);
    closing.push_back(std::move(u));
    result.Add("ok",true);result.Add("closed",true);
   }catch(const Failure& error){
    result.Add("ok",false);result.Add("code",error.code);result.Add("error",error.what());
   }
   items.Add(result);
  }
  for(const auto& u:closing){
   cancel(req);
   removeUnit(s,u);
   // Drop complete commands that touched this unit; retain independent
   // commands for sessions whose drafts remain open.
   Stmt history(s.db,"DELETE FROM commands WHERE unit=? OR seq IN (SELECT seq FROM patches WHERE unit=?)");
   history.text(1,u.id);history.text(2,u.id);history.run();
  }
  if(!closing.empty()){
   s.exec("DELETE FROM patches WHERE NOT EXISTS (SELECT 1 FROM commands WHERE commands.seq=patches.seq)");
   collectClosedWorkspace(s);
  }
  txn.commit();J out;out.Add("ok",true);out.Add("items",items);return out;
 }
 J resolve(Store& s,Unit& u,const J& req){
  revision(u,req);need(u.state=="conflict"||u.state=="dirty","SESSION_BLOCKED","当前没有待处理冲突");
  auto choice=req.GetString("choice");need(choice=="source"||choice=="mine","INVALID_PARAMETER","请选择保留源或重放修改");
  const auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);Transaction txn(s);
  auto ids=req.GetArray("fids");
  for(int i=0;i<ids.Size();++i){
   cancel(req);auto key=ids[i].ToString();auto ref=refs(s,u,key,l,true);need(!ref.first.empty(),"FEATURE_MISSING","新要素没有源冲突");
   J id;id.Add("v",key);auto f=feature(l->GetFeature(fid(id["v"])));need(bool(f),"FEATURE_MISSING","源记录已删除，不能自动复活");
   auto current=row(l,f.get());auto base=s.raw(ref.first),mine=s.raw(ref.second);auto next=parse(json(current));
   if(choice=="mine"){
    if(!mine.IsValid())next=nil();
    else{
     auto props=parse(json(current["properties"]));for(const auto& v:mine["properties"].GetChildren())if(json(v)!=json(base["properties"][v.GetName()])){props.Delete(v.GetName());props.Add(v.GetName(),v);}
     next.Delete("properties");next.Add("properties",props);
     if(base.GetString("wkbHex")!=mine.GetString("wkbHex")){next.Delete("wkbHex");next.Add("wkbHex",mine.GetString("wkbHex"));}
    }
   }
   Stmt q(s.db,"UPDATE records SET base=?,current=? WHERE unit=? AND fid=?");q.text(1,s.intern(current));q.text(2,s.intern(next));q.text(3,u.id);q.text(4,key);q.run();indexRecord(s,u,key,l);
  }
  clearHistory(s,u);setState(s,u,dirty(s,u));s.event(u.id,"冲突重基，建立新的撤销边界",u.revision);txn.commit();return finish(s,u);
 }
 J importLegacy(Store& s,Unit& u,const J& req){
  const auto checksum=req.GetString("legacyHash");
  if(u.meta.GetString("legacyHash")==checksum)return finish(s,u);
  need(dirty(s,u)=="clean"&&u.revision==0,"LEGACY_IMPORT_BLOCKED","新工作区已有编辑，旧草稿保留，不能覆盖");
  auto legacy=req["legacy"];auto data=legacy["data"];
  need(legacy.GetString("principal")==req.GetString("principal")&&legacy.GetString("path")==u.meta.GetString("path")&&legacy.GetString("layer")==u.meta.GetString("layer"),"LEGACY_IMPORT_BLOCKED","旧草稿来源身份不匹配");
  need(schemaSignature(legacy["info"])==schemaSignature(info(source(u))),"SCHEMA_CHANGED","旧草稿字段结构不匹配，原文件保留");
  Transaction txn(s);auto base=data["base"],delta=data["deltas"];std::set<std::string> keys;
  for(const auto& kv:base.GetChildren())keys.insert(kv.GetName());for(const auto& kv:delta.GetChildren())keys.insert(kv.GetName());
  for(const auto& key:keys){
   cancel(req);auto b=base[key];auto a=delta[key].IsValid()?delta[key]:b;
   Stmt q(s.db,"INSERT INTO records(unit,fid,base,current) VALUES(?,?,?,?)");q.text(1,u.id);q.text(2,key);q.text(3,s.intern(b));q.text(4,s.intern(a));q.run();
  }
  auto state=data.GetString("state");u.revision=data.GetLong("revision",0);
  Stmt q(s.db,"UPDATE units SET revision=?,state=?,plan=?,meta=? WHERE id=?");
  q.number(1,u.revision);q.text(2,state=="committing"?"unknown":state);
  auto plan_=data["plan"];
  if(plan_.IsValid()&&plan_.GetType()!=J::Type::Null)q.blob(3,protect(json(plan_)));else sqlite3_bind_null(q.p,3);
  u.meta.Add("legacyHash",checksum);q.blob(4,protect(json(u.meta)));q.text(5,u.id);q.run();
  // Rebuild v1 delta groups as immutable row refs. Redo/undo order stays per-map.
  auto addGroup=[&](const J& group,bool active,int index){
   Stmt c(s.db,"INSERT INTO commands(gid,unit,cid,digest,label,active) VALUES(?,?,?,?,?,?)");
   c.text(1,u.gid);c.text(2,u.id);c.text(3,hash(checksum+std::to_string(index)).substr(0,32));c.text(4,checksum);c.text(5,group.GetString("label"));c.number(6,active?1:0);c.run();auto seq=sqlite3_last_insert_rowid(s.db);
   std::set<std::string> ks;for(const auto& v:group["before"].GetChildren())ks.insert(v.GetName());for(const auto& v:group["after"].GetChildren())ks.insert(v.GetName());
   for(const auto& key:ks){
    auto bf=group["before"][key],af=group["after"][key];auto b=bf.GetBool("present")?bf["value"]:base[key],a=af.GetBool("present")?af["value"]:base[key];
    Stmt p(s.db,"INSERT INTO patches(seq,unit,fid,before,after) VALUES(?,?,?,?,?)");p.number(1,seq);p.text(2,u.id);p.text(3,key);p.text(4,s.intern(b));p.text(5,s.intern(a));p.run();
   }
  };
  auto undo=data.GetArray("undo"),redo=data.GetArray("redo");int index=0;
  for(int i=0;i<undo.Size();++i)addGroup(undo[i],true,index++);
  for(int i=redo.Size()-1;i>=0;--i)addGroup(redo[i],false,index++);
  auto src=source(u);auto ds=open(src);auto* l=layer(ds.get(),src);for(const auto& key:keys)indexRecord(s,u,key,l);
  s.event(u.id,"已导入旧版受保护草稿；原文件保留",u.revision);txn.commit();auto updated=unit(s,req);return finish(s,updated);
 }

 J vertexWindow(Store& s,const Unit& u,const J& req){
  auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);
  Transaction txn(s);J record;
   try{record=effectiveRaw(s,u,req.GetString("fid"),l);}
   catch(const Failure& error){
    if(error.code!="FEATURE_MISSING"||!req.GetBool("allowMissing"))throw;
    txn.commit();J out;out.Add("ok",true);out.Add("missing",true);out.Add("revision",GInt64(u.revision));return out;
   }
   auto g=unhex(record.GetString("wkbHex"));validateGeometry(g.get(),l);
  auto bbox=req.GetArray("bbox");need(bbox.Size()==4,"INVALID_VIEWPORT","缺少节点视野");
  const double west=bbox[0].ToDouble(),south=bbox[1].ToDouble(),east=bbox[2].ToDouble(),north=bbox[3].ToDouble();
  const auto offset=std::max<GInt64>(0,req.GetLong("offset",0));const int limit=req.GetInteger("limit",1000);need(limit>0&&limit<=2000,"INVALID_PAGE","节点窗口大小无效");
  auto w=crs("EPSG:4326");auto from=*l->GetSpatialRef();from.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
  std::unique_ptr<OGRCoordinateTransformation,decltype(&OCTDestroyCoordinateTransformation)> ct(OGRCreateCoordinateTransformation(&from,&w),OCTDestroyCoordinateTransformation);
  need(bool(ct),"CRS_TRANSFORM_FAILED","无法转换节点显示坐标");A paths;GInt64 count_=0,scanned=0;
  auto visit=[&](double x,double y,const std::vector<int>& path){
   if(++scanned%256==0)cancel(req);need(ct->Transform(1,&x,&y)!=0,"CRS_TRANSFORM_FAILED","节点坐标转换失败");
   if(x<west||x>east||y<south||y>north)return;
   if(count_++<offset||paths.Size()>=limit)return;
   J item;A p,xy;for(int n:path)p.Add(n);xy.Add(x);xy.Add(y);item.Add("path",p);item.Add("coordinate",xy);paths.Add(item);
  };
  std::function<void(OGRGeometry*,std::vector<int>)> walk;
  walk=[&](OGRGeometry* value,std::vector<int> path){
   const auto type=wkbFlatten(value->getGeometryType());
   if(type==wkbPoint){auto* p=value->toPoint();visit(p->getX(),p->getY(),path);}
   else if(type==wkbLineString||type==wkbLinearRing){auto* line=value->toLineString();for(int i=0;i<line->getNumPoints();++i){auto p=path;p.push_back(i);visit(line->getX(i),line->getY(i),p);}}
   else if(type==wkbPolygon){auto* poly=value->toPolygon();auto p=path;p.push_back(0);walk(poly->getExteriorRing(),p);for(int i=0;i<poly->getNumInteriorRings();++i){auto p=path;p.push_back(i+1);walk(poly->getInteriorRing(i),p);}}
   else if(OGR_GT_IsSubClassOf(type,wkbGeometryCollection)){auto* c=value->toGeometryCollection();for(int i=0;i<c->getNumGeometries();++i){auto p=path;p.push_back(i);walk(c->getGeometryRef(i),p);}}
  };
  walk(g.get(),{});txn.commit();J out;out.Add("ok",true);out.Add("fid",req.GetString("fid"));out.Add("paths",paths);out.Add("visibleCount",GInt64(count_));out.Add("hasMore",offset+paths.Size()<count_);out.Add("revision",GInt64(u.revision));return out;
 }

 J overlay(Store& s,const Unit& u,const J& req){
  const EditViewport view(req);
  const int limit=req.GetInteger("limit",1000);const auto offset=std::max<GInt64>(0,req.GetLong("offset",0));need(limit>0&&limit<=1000,"INVALID_PAGE","地图窗口分页无效");
  DS dataset;OGRLayer* sourceLayer=nullptr;A changes;bool more=false;
  Stmt q(s.db,"SELECT r.fid,r.base,r.current FROM records r JOIN edit_bounds b ON b.recordId=r.rowid WHERE r.unit=? AND b.minX<=? AND b.maxX>=? AND b.minY<=? AND b.maxY>=? AND r.base<>r.current ORDER BY r.rowid LIMIT ? OFFSET ?");
  q.text(1,u.id);sqlite3_bind_double(q.p,2,view.bounds.MaxX);sqlite3_bind_double(q.p,3,view.bounds.MinX);sqlite3_bind_double(q.p,4,view.bounds.MaxY);sqlite3_bind_double(q.p,5,view.bounds.MinY);q.number(6,limit+1);q.number(7,offset);
  while(q.next()){
   cancel(req);if(changes.Size()>=limit){more=true;break;}
   auto geometry=unhex(s.raw(q.str(2)).GetString("wkbHex"));
   if(geometry){
     if(!dataset){const auto src=source(u);dataset=open(src);sourceLayer=layer(dataset.get(),src);}
     reproject(geometry.get(),sourceLayer->GetSpatialRef(),&view.wgs);
   }
   changes.Add(view.change(q.str(0),!q.str(1).empty(),std::move(geometry)));
  }
  J out;out.Add("ok",true);out.Add("changes",changes);out.Add("hasMore",more);out.Add("revision",GInt64(u.revision));return out;
 }

 J conflicts(Store& s,const Unit& u,const J& req){
  auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);A items;
  Stmt q(s.db,"SELECT fid,base,current FROM records WHERE unit=? AND base<>current AND base<>''");q.text(1,u.id);
  while(q.next()){
   cancel(req);auto base=s.raw(q.str(1)),mine=s.raw(q.str(2));auto f=feature(l->GetFeature(fid(base["fid"])));
   if(f&&sourceMatches(f.get(),base))continue;
   J item;item.Add("fid",q.str(0));item.Add("base",base["properties"]);if(mine.IsValid())item.Add("mine",mine["properties"]);else item.AddNull("mine");
   if(f)item.Add("source",properties(f.get()));else item.AddNull("source");
   item.Add("geometryConflict",!f||base.GetString("wkbHex")!=hex(f->GetGeometryRef()));items.Add(item);if(items.Size()==50)break;
  }
  J out;out.Add("ok",true);out.Add("conflicts",items);return out;
 }

public:
 J request(const J& req){
  J out;
  try{
   need(req.GetInteger("schemaVersion")==3,"PROTOCOL_VERSION","C++编辑协议版本不匹配");
   providerRequestId=req.GetString("requestId");
    const auto command=req.GetString("cmd");
   if(command=="editcore_health"){out.Add("ok",true);out.Add("authority","C++");out.Add("sqlite",sqlite3_libversion());out.Add("encryptedBlobs",true);}
   else if(command=="editcore_prepare_table")out=prepareTableCopy(req);
   else if(command=="editcore_select_source_attribute")out=selectAttribute(nullptr,nullptr,req);
   else if(command=="editcore_select_inline_attribute")out=selectWhere(nullptr,nullptr,req,nullptr);
   else{
    auto& s=store(req);
    if(command=="editcore_recover_sources")out=recoverFileSources(s,req);
     else if(command=="editcore_open")out=openSingle(s,req);
     else if(command=="editcore_open_gdb")out=openGdb(s,req);
     else if(command=="editcore_close_batch")out=closeBatch(s,req);
     else if(command=="editcore_execute_gdb")out=executeSharedFile(s,req);
    else{
     auto u=unit(s,req);
     if(command=="editcore_command")out=this->command(s,u,req);
     else if(command=="editcore_undo"||command=="editcore_redo")out=history(s,u,req,command=="editcore_undo");
     else if(command=="editcore_snapshot")out=snapshot(s,u,req);
     else if(command=="editcore_select_attribute")out=selectAttribute(&s,&u,req);
     else if(command=="editcore_selection_geometry")out=selectionGeometry(s,u,req);
     else if(command=="editcore_page")out=page(s,u,req);
     else if(command=="editcore_records")out=records(s,u,req);
     else if(command=="editcore_plan")out=plan(s,u,req);
     else if(command=="editcore_execute")out=execute(s,u,req);
     else if(command=="editcore_status")out=execute(s,u,req,true);
     else if(command=="editcore_resolve")out=resolve(s,u,req);
     else if(command=="editcore_import")out=importLegacy(s,u,req);
     else if(command=="editcore_vertex_window")out=vertexWindow(s,u,req);
     else if(command=="editcore_overlay")out=overlay(s,u,req);
     else if(command=="editcore_conflicts")out=conflicts(s,u,req);
     else if(command=="editcore_close")out=closeUnit(s,u,req);
     else throw Failure("CAPABILITY_DENIED","此编辑核心操作尚未接入");
    }
   }
  }catch(const Failure& f){out=J();out.Add("ok",false);out.Add("code",f.code);out.Add("error",f.what());}
  catch(const std::exception&){out=J();out.Add("ok",false);out.Add("code","EDIT_CORE_FAILED");out.Add("error","编辑核心执行失败，原工作区保留；请先刷新状态");}
  out.Add("schemaVersion",3);out.Add("coreRunId",runId);out.Add("requestId",req.GetString("requestId"));return out;
 }
};
inline J request(const J& req){static Runtime owner;return owner.request(req);}
} // namespace gweditcore
