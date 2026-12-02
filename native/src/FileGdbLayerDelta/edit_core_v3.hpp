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
 std::string schemaSignature(const J& info_){
  A result;for(const auto& item:info_.GetArray("schema")){auto f=parse(json(item));for(const char* k:{"generated","primary","readonlyReason","readonly"})f.Delete(k);result.Add(f);}return json(result);
 }
 J providerInfo(const J& src){
  auto ds=open(src);auto* l=layer(ds.get(),src);auto j=layerInfo(ds.get(),l);auto driver=j.GetString("driver");
  const bool sqliteFamily=driver=="GPKG"||driver=="SQLite";
   const bool remote=src.GetString("path").rfind("gwprovider:",0)==0;
   const bool supported=sqliteFamily||stageDriver(driver)||remote;
   CPLPushErrorHandler(CPLQuietErrorHandler);DS update;try{update=open(src,true);}catch(...){}CPLPopErrorHandler();CPLErrorReset();
   auto* writableLayer=update?layer(update.get(),src):nullptr;
   const bool canUpdate=writableLayer&&writableLayer->TestCapability(OLCRandomWrite);
   const bool canInsert=writableLayer&&writableLayer->TestCapability(OLCSequentialWrite);
   bool canDelete=writableLayer&&driver!="CSV"&&writableLayer->TestCapability(OLCDeleteFeature);
   bool stringFeatureIds=false;
   if(driver=="GeoJSON"&&writableLayer){writableLayer->ResetReading();while(auto* raw=writableLayer->GetNextFeature()){auto f=feature(raw);if(f->GetNativeData()){CPLJSONDocument d;if(d.LoadMemory(f->GetNativeData())){auto id=d.GetRoot()["id"];if(id.IsValid()&&id.GetType()==J::Type::String){stringFeatureIds=true;break;}}}}writableLayer->ResetReading();if(stringFeatureIds)canDelete=false;}
   const bool stable=(sqliteFamily||remote)?!j.GetString("fidColumn").empty():writableLayer&&(driver=="CSV"||writableLayer->TestCapability(OLCRandomRead));
   const bool locked=driver=="OpenFileGDB"&&directoryLocked(fp(src.GetString("path")));const bool canWrite=!locked&&supported&&stable&&(canUpdate||canInsert||canDelete);
   j.Add("canInsert",canWrite&&canInsert);j.Add("canUpdate",canWrite&&canUpdate);j.Add("canDelete",canWrite&&canDelete);
   j.Add("writeAdapter",remote?"original-database-transaction":sqliteFamily?"sqlite-transaction":stageDriver(driver)?"original-file-journal":"none");
   j.Add("deleteReason",driver=="CSV"?"CSV以行号定位，删除会改变后续记录标识；该操作不可用":stringFeatureIds?"GeoJSON使用字符串Feature.id；当前整数标识映射尚不允许删除，防止误指向其他记录":"");
  auto fields=j.GetArray("schema");
   if(driver=="MapInfo File"){auto grid=mapInfoCoordinateGrid(src);if(grid.IsValid())j.Add("mapInfoGrid",grid);else if(j.GetBool("spatial")){j.Delete("geometryWritable");j.Add("geometryWritable",false);j.Add("geometryReason","未能取得MAP文件坐标存储参数，当前仅开放属性编辑");}}
   if(l->GetLayerDefn()->GetGeomFieldCount()){const auto& p=l->GetLayerDefn()->GetGeomFieldDefn(0)->GetCoordinatePrecision();if(p.dfXYResolution>0)j.Add("xyResolution",p.dfXYResolution);}
   if(remote){auto* original=dynamic_cast<OriginalDBLayer*>(l);need(original,"PROVIDER_UNAVAILABLE","原来源图层接口无效");fields=original->sourceMetadata().GetArray("schema");j.Add("xyResolution",original->sourceMetadata().GetDouble("xyResolution"));j.Delete("schema");j.Add("schema",fields);}std::set<std::string> primary,generatedFields;
  if(driver=="GPKG"||driver=="SQLite"){
   auto* result=ds->ExecuteSQL(("PRAGMA table_xinfo("+literal(src.GetString("layer"))+")").c_str(),nullptr,"SQLITE");
   if(result){while(auto* fp=result->GetNextFeature()){auto f=feature(fp);if(f->GetFieldAsInteger("pk"))primary.insert(f->GetFieldAsString("name"));if(f->GetFieldIndex("hidden")>=0&&f->GetFieldAsInteger("hidden")>=2)generatedFields.insert(f->GetFieldAsString("name"));}ds->ReleaseResultSet(result);}
  }
  for(int i=0;i<fields.Size();++i){
   auto f=fields[i];auto* def=l->GetLayerDefn()->GetFieldDefn(i);const bool generated=def->IsGenerated()||generatedFields.count(f.GetString("name"))||f.GetBool("generated");
   f.Add("generated",generated);f.Add("primary",f.GetBool("primary")||bool(primary.count(f.GetString("name"))));
   if(generated||primary.count(f.GetString("name"))||f.GetString("name")==j.GetString("fidColumn")||((driver=="OpenFileGDB")&&(EQUAL(f.GetString("name").c_str(),"Shape_Length")||EQUAL(f.GetString("name").c_str(),"Shape_Area")))){f.Delete("readonly");f.Add("readonly",true);f.Add("readonlyReason",generated?"此字段由数据源自动计算":primary.count(f.GetString("name"))?"此字段参与来源主键":"此字段由地理数据库维护");}
  }
  j.Delete("editable");j.Add("editable",canWrite);j.Delete("reason");
  j.Add("reason",canWrite?(remote?"直接读写原库，短事务、行锁校验与回读；提交确认中断时保留草稿并禁止自动重试":sqliteFamily?"原来源支持事务写回":"原来源支持写入；使用内部暂存、文件校验和恢复日志写回同一来源"):locked?"FileGDB存在外部GIS锁文件，请结束占用后重试":!update?"原来源无法以写入模式打开，请检查文件只读属性、目录权限、其他程序占用及驱动写入能力":!supported?"当前驱动未提供已验证的原来源写回适配器":!stable?"来源缺少可稳定定位的要素标识":"原来源未提供新增、修改或删除能力");
  return j;
 }
 J openUnit(Store& s,const J& req){
  auto src=req;J info_=providerInfo(src);const auto id=req.GetString("unitId");
  need(!id.empty(),"INVALID_SESSION","会话标识无效");
  J out;out.Add("ok",true);out.Add("info",info_);
  Stmt exists(s.db,"SELECT meta,state FROM units WHERE id=?");exists.text(1,id);bool recovered=exists.next();
  if(req.GetBool("inspectOnly")){out.Add("recoveryAvailable",recovered);return out;}
  need(info_.GetBool("editable"),"CAPABILITY_DENIED",info_.GetString("reason"));
  Transaction txn(s);
  J meta;meta.Add("path",req.GetString("path"));meta.Add("layer",req.GetString("layer"));meta.Add("documentId",req.GetString("documentId"));meta.Add("principal",req.GetString("principal"));meta.Add("owner",req.GetString("owner"));meta.Add("info",info_);
  const auto gid=req.GetString("principal")+"|"+req.GetString("documentId");
  if(recovered){
   auto before=parse(protect(exists.str(0),true));
   need(before.GetString("principal")==req.GetString("principal"),"SOURCE_DENIED","草稿身份不匹配");
   need(schemaSignature(before["info"])==schemaSignature(info_),"SCHEMA_CHANGED","源字段结构已变化，原草稿保留");
    for(const char* key:{"lastCommit","lastPlan","legacyHash","spatialIndexVersion","canonicalRowVersion"})if(before[key].IsValid())meta.Add(key,before[key]);
   Stmt q(s.db,"UPDATE units SET gid=?,meta=?,state=CASE WHEN state='committing' THEN 'unknown' ELSE state END WHERE id=?");q.text(1,gid);q.blob(2,protect(json(meta)));q.text(3,id);q.run();
  }else{Stmt q(s.db,"INSERT INTO units(id,gid,meta) VALUES(?,?,?)");q.text(1,id);q.text(2,gid);q.blob(3,protect(json(meta)));q.run();}
  txn.commit();J target=req;target.Add("sessionId",id);auto u=unit(s,target);
  if(u.meta.GetInteger("spatialIndexVersion")!=1){
   Transaction indexTxn(s);auto d=open(src);auto* l=layer(d.get(),src);
   Stmt changed(s.db,"SELECT fid FROM records WHERE unit=? AND base<>current");changed.text(1,u.id);while(changed.next())indexRecord(s,u,changed.str(0),l);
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
 J command(Store& s,Unit& u,const J& req){
  usable(u);const auto cid=req.GetString("commandId");need(token(cid,32),"INVALID_COMMAND","命令编号无效");
  J semantic=parse(json(req));for(const char* k:{"revision","requestId","cancelFile","workspace","owner","principal","schemaVersion","cmd"})semantic.Delete(k);
  auto digest=hash(json(semantic));Stmt old(s.db,"SELECT digest FROM commands WHERE unit=? AND cid=?");old.text(1,u.id);old.text(2,cid);
  if(old.next()){need(old.str(0)==digest,"IDEMPOTENCY_MISMATCH","重复命令编号参数不一致");auto out=finish(s,u);out.Add("duplicate",true);return out;}
  revision(u,req);const auto op=req.GetString("operation");
   if(op=="create")need(u.meta["info"].GetBool("canInsert",true),"CAPABILITY_DENIED","此原来源不支持新增或没有自动标识分配器");
   else if(op=="delete")need(u.meta["info"].GetBool("canDelete",true),"CAPABILITY_DENIED",u.meta["info"].GetString("deleteReason","此原来源不支持删除"));
   else need(u.meta["info"].GetBool("canUpdate",true),"CAPABILITY_DENIED","此原来源不支持修改");const bool preview=req.GetBool("previewOnly");
  need(op=="setAttributes"||op=="calculate"||op=="delete"||op=="create"||op=="replaceGeometry"||op=="editVertices"||op=="transform","CAPABILITY_DENIED","此编辑操作尚未接入C++核心");
  const auto src=source(u);auto ds=open(src);auto* l=layer(ds.get(),src);
  const auto ids=req.GetArray("fids");need(op=="create"||ids.Size()>0,"INVALID_SELECTION","请选择待编辑记录");
  std::string label=op=="setAttributes"?"修改属性":op=="delete"?"删除记录":op=="create"?"新增要素":op=="editVertices"?"修改节点":op=="replaceGeometry"?"替换几何":"变换要素";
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
   const auto edited=providerRPC("qgis_edit","qgis_edit_apply",data).GetArray("rows");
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
  setState(s,u,dirty(s,u));s.event(u.id,label,u.revision);txn.commit();
  auto out=finish(s,u);out.Add("changedFids",changed);out.Add("changedCount",changedCount);return out;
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
  const auto total=count(s,"SELECT count(*) FROM records WHERE unit=? AND base<>current",u.id);need(total>0,"NOT_DIRTY","没有待保存修改");
  auto src=source(u);auto d=open(src);auto* l=layer(d.get(),src);
   auto info_=u.meta["info"].GetString("driver")=="OpenFileGDB"?layerInfo(d.get(),l):providerInfo(src);
   need(schemaSignature(info_)==schemaSignature(u.meta["info"]),"SCHEMA_CHANGED","源字段结构已变化");
  Stmt q(s.db,"SELECT base FROM records WHERE unit=? AND base<>'' AND base<>current");q.text(1,u.id);bool conflict=false;
  while(q.next()){cancel(req);auto before=s.raw(q.str(0));auto f=feature(l->GetFeature(fid(before["fid"])));if(!f||!sourceMatches(f.get(),before)){conflict=true;break;}}
  if(conflict){Transaction txn(s);setState(s,u,"conflict",false);txn.commit();throw Failure("SOURCE_CONFLICT","源记录已被其他操作修改，本次未覆盖来源");}
  J p;p.Add("commitId",req.GetString("commitId"));p.Add("revision",GInt64(u.revision));p.Add("planHash",hash(u.id+std::to_string(u.revision)+req.GetString("commitId")));p.Add("count",GInt64(total));p.Add("transactionGroups",1);p.Add("path",u.meta.GetString("path"));p.Add("layer",u.meta.GetString("layer"));p.Add("createsInternalReceipt",info_.GetString("writeAdapter")=="sqlite-transaction");p.Add("writeAdapter",u.meta["info"].GetString("writeAdapter"));
  Transaction txn(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(p)));w.text(2,u.id);w.run();txn.commit();u.plan=p;auto out=finish(s,u);out.Add("plan",p);return out;
 }
 J finalize(Store& s,Unit& u,const J& result){
  Transaction txn(s);deleteBounds(s,u);u.meta.Delete("lastCommit");u.meta.Add("lastCommit",result);u.meta.Delete("lastPlan");u.meta.Add("lastPlan",u.plan);Stmt q(s.db,"DELETE FROM records WHERE unit=?");q.text(1,u.id);q.run();clearHistory(s,u);setState(s,u,"clean");s.event(u.id,"保存成功，建立新撤销边界",u.revision);
  auto info_=u.meta["info"];info_.Delete("count");info_.Add("count",result.GetDouble("count"));u.meta.Delete("info");u.meta.Add("info",info_);
  Stmt m(s.db,"UPDATE units SET meta=? WHERE id=?");m.blob(1,protect(json(u.meta)));m.text(2,u.id);m.run();txn.commit();
  auto out=finish(s,u);out.Add("durability","COMMITTED");out.Add("idMap",result["idMap"]);out.Add("count",result.GetDouble("count"));if(result["fileStageStats"].IsValid())out.Add("fileStageStats",result["fileStageStats"]);return out;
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
 J execute(Store& s,Unit& u,const J& req,bool statusOnly=false){
  if(!u.plan.IsValid()&&u.meta["lastCommit"].IsValid()){
   auto last=u.meta["lastCommit"],plan_=u.meta["lastPlan"];
   if(statusOnly||(req.GetString("commitId")==plan_.GetString("commitId")&&req.GetString("planHash")==plan_.GetString("planHash"))){
    auto out=finish(s,u);out.Add("durability","COMMITTED");out.Add("idMap",last["idMap"]);out.Add("count",last.GetDouble("count"));return out;
   }
  }
  if(!statusOnly)revision(u,req);
  need(u.plan.IsValid(),"PLAN_STALE","没有可执行的保存计划");
  if(!statusOnly){need(req.GetString("commitId")==u.plan.GetString("commitId")&&req.GetString("planHash")==u.plan.GetString("planHash")&&u.plan.GetLong("revision")==u.revision,"PLAN_STALE","保存计划已过期");usable(u);}
  auto src=source(u);const bool remote=src.GetString("path").rfind("gwprovider:",0)==0;const bool staged=u.meta["info"].GetString("writeAdapter")=="original-file-journal";
   const bool gated=req.GetBool("publishGate")&&staged&&u.meta["info"].GetString("driver")=="OpenFileGDB";
    bool locked=false;
    auto publicationGate=[&](const J& change=J()){
     if(gated&&!locked){providerRPC(u.meta.GetString("path"),"file_publish",change);locked=true;}
    };
    if(staged&&u.plan["fileStage"].IsValid()){
     publicationGate();
    FileStage recovery(u.plan["fileStage"]);
    if(recovery.after.Size()&&matchesFiles(recovery.original,recovery.after)&&u.plan["stageResult"].IsValid()){auto out=finalize(s,u,u.plan["stageResult"]);recovery.cleanup();return out;}
    if(recovery.restore()){recovery.cleanup();Transaction tx(s);setState(s,u,"dirty",false,false);u.plan.Delete("fileStage");u.plan.Delete("stageResult");Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();tx.commit();if(statusOnly){auto out=finish(s,u);out.Add("durability","NOT_COMMITTED");out.Add("message","已核对并恢复原来源文件，全部编辑草稿保留，可重新保存");return out;}}
    else throw Failure("COMMIT_UNKNOWN","原来源与恢复备份仍需人工核查，未覆盖任何无法确认的外部修改");
   }
   if(staged&&statusOnly){auto out=finish(s,u);out.Add("durability","NOT_COMMITTED");out.Add("message","未发布来源文件，编辑草稿保留");return out;}
   const auto saveStart=GetTickCount64();
   std::unique_ptr<FileStage> files;
   if(staged){files=std::make_unique<FileStage>(src,u.plan.GetString("commitId"));src.Delete("path");src.Add("path",ps(files->work));}
   const auto stageReady=GetTickCount64();
   auto d=open(src,!statusOnly);need(remote||staged||std::string(d->GetDriver()->GetDescription())=="GPKG"||std::string(d->GetDriver()->GetDescription())=="SQLite","CAPABILITY_DENIED","此来源尚未通过安全写回适配");
  const auto id=u.plan.GetString("commitId"),digest=u.plan.GetString("planHash");
  auto existing=(staged||remote)?nil():receipt(d.get(),id,digest);if(existing.IsValid())return finalize(s,u,existing);
  if(statusOnly){auto out=finish(s,u);out.Add("durability","NOT_FOUND");out.Add("message","尚未找到源事务回执；工作区保留，请核对来源后处理，未自动重复提交");return out;}
  auto* l=layer(d.get(),src);
  {Transaction txn(s);setState(s,u,"committing",false,false);txn.commit();}
  GIntBig nextGeoJSONFID=0;bool active=false,commitIssued=false;
  try{
       if(staged&&std::string(d->GetDriver()->GetDescription())=="GeoJSON"){
     l->ResetReading();while(auto* raw=l->GetNextFeature()){cancel(req);auto f=feature(raw);need(f->GetFID()<std::numeric_limits<GIntBig>::max(),"FID_EXHAUSTED","原来源整数标识已用尽");nextGeoJSONFID=std::max(nextGeoJSONFID,f->GetFID()+1);if(!f->GetNativeData())continue;CPLJSONDocument native;if(native.LoadMemory(f->GetNativeData())){auto data=native.GetRoot();if(!data["id"].IsValid()){data.Add("id",GInt64(f->GetFID()));f->SetNativeData(json(data).c_str());f->SetNativeMediaType("application/vnd.geo+json");need(l->SetFeature(f.get())==OGRERR_NONE,"SOURCE_WRITE_FAILED","GeoJSON标识规范化失败，原来源未修改");}}}l->ResetReading();
    }
if(!staged){need(d->StartTransaction(TRUE)==OGRERR_NONE,"TRANSACTION_UNAVAILABLE","无法开始源事务，数据未修改");active=true;}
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
      if(generated){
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
   cancel(req);J result;result.Add("ok",true);result.Add("durability","COMMITTED");result.Add("idMap",idMap);result.Add("count",double(l->GetFeatureCount()));result.Add("commitId",id);
   if(remote){
    u.plan.Add("attemptResult",result);
    {Transaction journal(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();journal.commit();}
    commitIssued=true;need(d->CommitTransaction()==OGRERR_NONE,"COMMIT_UNKNOWN","原库提交结果需要核查");active=false;return finalize(s,u,result);
   }
   if(staged){
     const auto flushStart=GetTickCount64();
      need(d->FlushCache()==CE_None,"SOURCE_WRITE_FAILED","暂存来源刷新失败，原来源未修改");d.reset();
     const auto flushEnd=GetTickCount64();
      auto verify=open(src);auto* check=layer(verify.get(),src);
     const bool spatialGdb=files->directory&&check->GetGeomType()!=wkbNone;
     gdbcache::Overrides geometryChanges;
     std::set<std::string> renderFields;
     A tileBounds;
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
     result.Delete("count");result.Add("count",double(visibleFeatureCount(check)));verify.reset();files->seal();auto stats=files->metrics();stats.Add("stageMs",GInt64(stageReady-saveStart));stats.Add("writeMs",GInt64(flushStart-stageReady));stats.Add("flushMs",GInt64(flushEnd-flushStart));stats.Add("verifyMs",GInt64(GetTickCount64()-flushEnd));if(files->directory)result.Add("fileStageStats",stats);u.plan.Add("fileStage",files->journal());u.plan.Add("stageResult",result);
     {Transaction journal(s);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();journal.commit();}
     J renderChange;
     if(files->directory){
      gdbcache::Preparation cacheUpdate;
      try{cacheUpdate=gdbcache::prepare(files->original,files->work,u.meta.GetString("layer"),geometryChanges);}
      catch(const std::exception&){/* A derived cache must never prevent a verified source save. */}
      if(cacheUpdate.identified){
       renderChange.Add("layer",u.meta.GetString("layer"));
       renderChange.Add("precise",preciseTileBounds);
       renderChange.Add("geometryChanged",!geometryChanges.empty());
       if(preciseTileBounds)renderChange.Add("bounds3857",tileBounds);
       A others;for(const auto& name:cacheUpdate.otherChanges)others.Add(name);
       renderChange.Add("otherLayers",others);
       A attributes;for(const auto& name:renderFields)attributes.Add(name);
       renderChange.Add("fields",attributes);
      }
      stats.Add("displayCacheLayers",GInt64(cacheUpdate.reused));
      stats.Add("displayGeometryChanges",GInt64(geometryChanges.size()));
     }
     cancel(req);publicationGate(renderChange);
     files->retain=true;commitIssued=true;const auto publishStart=GetTickCount64();files->publish();if(files->directory){stats.Add("publishMs",GInt64(GetTickCount64()-publishStart));stats.Delete("verifiedFromCacheBytes");stats.Add("verifiedFromCacheBytes",files->verified.reusedBytes);result.Delete("fileStageStats");result.Add("fileStageStats",stats);}auto out=finalize(s,u,result);files->cleanup();return out;
    }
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
    {Transaction txn(s);setState(s,u,commitIssued?"unknown":conflict?"conflict":"dirty",false,false);Stmt w(s.db,"UPDATE units SET plan=? WHERE id=?");w.blob(1,protect(json(u.plan)));w.text(2,u.id);w.run();txn.commit();}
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

 J closeUnit(Store& s,Unit& u,const J& req){
  revision(u,req);need(u.state!="unknown"&&u.state!="committing","COMMIT_UNKNOWN","请先核查源事务回执");
  need(dirty(s,u)=="clean"||req.GetBool("discard"),"UNSAVED_CHANGES","仍有未保存修改");
  Transaction txn(s);deleteBounds(s,u);Stmt r(s.db,"DELETE FROM records WHERE unit=?");r.text(1,u.id);r.run();clearHistory(s,u);
  Stmt e(s.db,"DELETE FROM events WHERE unit=?");e.text(1,u.id);e.run();Stmt d(s.db,"DELETE FROM units WHERE id=?");d.text(1,u.id);d.run();
  // Collect unreachable immutable blobs only at an explicit lifecycle boundary.
  // Geometry refs inside encrypted rows remain protected while any unit exists.
  if(count(s,"SELECT count(*) FROM units WHERE id<>?",u.id)==0)s.exec("DELETE FROM blobs");
  txn.commit();J out;out.Add("ok",true);out.Add("closed",true);return out;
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
  auto bbox=req.GetArray("bbox");need(bbox.Size()==4,"INVALID_VIEWPORT","缺少地图视野");
  const int limit=req.GetInteger("limit",1000);const auto offset=std::max<GInt64>(0,req.GetLong("offset",0));need(limit>0&&limit<=1000,"INVALID_PAGE","地图窗口分页无效");
  DS dataset;OGRLayer* sourceLayer=nullptr;A changes;bool more=false;
  Stmt q(s.db,"SELECT r.fid,r.base,r.current FROM records r JOIN edit_bounds b ON b.recordId=r.rowid WHERE r.unit=? AND b.minX<=? AND b.maxX>=? AND b.minY<=? AND b.maxY>=? AND r.base<>r.current ORDER BY r.rowid LIMIT ? OFFSET ?");
  q.text(1,u.id);sqlite3_bind_double(q.p,2,bbox[2].ToDouble());sqlite3_bind_double(q.p,3,bbox[0].ToDouble());sqlite3_bind_double(q.p,4,bbox[3].ToDouble());sqlite3_bind_double(q.p,5,bbox[1].ToDouble());q.number(6,limit+1);q.number(7,offset);
  OGRLinearRing ring;ring.addPoint(bbox[0].ToDouble(),bbox[1].ToDouble());ring.addPoint(bbox[2].ToDouble(),bbox[1].ToDouble());ring.addPoint(bbox[2].ToDouble(),bbox[3].ToDouble());ring.addPoint(bbox[0].ToDouble(),bbox[3].ToDouble());ring.addPoint(bbox[0].ToDouble(),bbox[1].ToDouble());OGRPolygon clip;clip.addRing(&ring);
  const auto w=crs("EPSG:4326");double tolerance=req.GetDouble("tolerance",0);need(std::isfinite(tolerance)&&tolerance>=0,"INVALID_VIEWPORT","地图显示精度无效");
  while(q.next()){
   cancel(req);if(changes.Size()>=limit){more=true;break;}J item;item.Add("fid",q.str(0));item.Add("hideSource",!q.str(1).empty());
   if(!q.str(2).empty()){
    auto row_=s.raw(q.str(2));auto g=unhex(row_.GetString("wkbHex"));if(g){
     if(!dataset){const auto src=source(u);dataset=open(src);sourceLayer=layer(dataset.get(),src);}
     reproject(g.get(),sourceLayer->GetSpatialRef(),&w);
     OGREnvelope envelope;g->getEnvelope(&envelope);
     auto view=envelope.MinX>=bbox[0].ToDouble()&&envelope.MaxX<=bbox[2].ToDouble()&&
      envelope.MinY>=bbox[1].ToDouble()&&envelope.MaxY<=bbox[3].ToDouble()?std::move(g):geom(g->Intersection(&clip));need(bool(view),"DISPLAY_FAILED","无法生成编辑视图，原始编辑未修改");
     if(tolerance>0&&!view->IsEmpty()){auto simplified=geom(view->SimplifyPreserveTopology(tolerance));if(simplified)view=std::move(simplified);}
     if(!view->IsEmpty()){J r;r.Add("fid",q.str(0));J props;r.Add("properties",props);addGeometry(r,"displayGeometry",view.get());item.Add("row",r);}else item.AddNull("row");
    }else item.AddNull("row");
   }else item.AddNull("row");
   changes.Add(item);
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
   else{
    auto& s=store(req);
    if(command=="editcore_recover_sources")out=recoverFileSources(s,req);
     else if(command=="editcore_open")out=openUnit(s,req);
    else{
     auto u=unit(s,req);
     if(command=="editcore_command")out=this->command(s,u,req);
     else if(command=="editcore_undo"||command=="editcore_redo")out=history(s,u,req,command=="editcore_undo");
     else if(command=="editcore_snapshot")out=snapshot(s,u,req);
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
