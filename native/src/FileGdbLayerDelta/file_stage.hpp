// Original-file write adapter. Internal staging is never exposed as an editable copy.
// No feature/command count limit. Multi-file publication is journaled, not called atomic.
#pragma once
#include <bcrypt.h>
#include <winioctl.h>
#pragma comment(lib, "bcrypt.lib")
namespace gweditcore {
namespace fs=std::filesystem;
inline fs::path fp(const std::string& s){return fs::u8path(s);}
inline std::string ps(const fs::path& p){return p.u8string();}
// FileGDB staging hashes the same source bytes it copies. The completed
// stage and the relocated original are still independently verified.
inline std::string fileHash(const fs::path& p,const fs::path& copyTo={}){
 std::ifstream in(p,std::ios::binary);
 need(bool(in),"SOURCE_IO","无法读取来源文件");
 std::ofstream copy;
 if(!copyTo.empty()){
  copy.open(copyTo,std::ios::binary|std::ios::out);
  need(bool(copy),"SOURCE_IO","无法创建暂存文件");
 }
 std::vector<char> buffer(1024*1024);
 BCRYPT_HASH_HANDLE hash=nullptr;
 need(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE,&hash,nullptr,0,nullptr,0,0)>=0,"CRYPTO_FAILED","无法核对来源文件");
 bool ok=true;
 while(ok&&in){
  in.read(buffer.data(),std::streamsize(buffer.size()));const auto n=in.gcount();
  if(n){
   ok=BCryptHashData(hash,reinterpret_cast<PUCHAR>(buffer.data()),ULONG(n),0)>=0;
   if(copy.is_open()){copy.write(buffer.data(),n);ok=ok&&bool(copy);}
  }
 }
 if(copy.is_open()){copy.close();ok=ok&&bool(copy);}
 BYTE raw[32]{};
 ok=ok&&in.eof()&&BCryptFinishHash(hash,raw,sizeof(raw),0)>=0;
 BCryptDestroyHash(hash);
 need(ok,"SOURCE_IO","无法完整读取或暂存来源文件，请检查磁盘空间、权限或占用");
 std::string result;const char* digits="0123456789abcdef";
 for(auto b:raw){result+=digits[b>>4];result+=digits[b&15];}
 return result;
}
inline bool stageDriver(const std::string& d){return d=="ESRI Shapefile"||d=="GeoJSON"||d=="MapInfo File"||d=="OpenFileGDB"||d=="CSV";}
inline std::vector<fs::path> sourceFiles(const fs::path& path){
 std::vector<fs::path> out;
 if(fs::is_directory(path)){
  for(const auto& item:fs::recursive_directory_iterator(path)){need(!item.is_symlink(),"SOURCE_DENIED","来源目录包含链接，无法安全写回");if(item.is_regular_file()){auto ext=item.path().extension().u8string();if(ext==".lock")continue;out.push_back(item.path());}}
 }else{
  out.push_back(path);auto ext=path.extension().u8string();std::transform(ext.begin(),ext.end(),ext.begin(),[](unsigned char c){return char(std::tolower(c));});
  if(ext==".shp"||ext==".tab"){
   auto stem=path.stem().u8string();for(const auto& item:fs::directory_iterator(path.parent_path())){
    if(!item.is_regular_file()||item.path()==path)continue;auto name=item.path().filename().u8string();auto suffix=name.size()>stem.size()?name.substr(stem.size()):"";
    if(name.rfind(stem,0)!=0)continue;std::transform(suffix.begin(),suffix.end(),suffix.begin(),[](unsigned char c){return char(std::tolower(c));});
    const std::set<std::string> exts={".shp",".shx",".dbf",".prj",".cpg",".qix",".sbn",".sbx",".shp.xml",".qpj",".tab",".dat",".map",".id",".ind"};
    if(exts.count(suffix))out.push_back(item.path());
   }
  }else if(ext==".csv"){auto x=path;x.replace_extension(".csvt");if(fs::is_regular_file(x))out.push_back(x);auto prj=path;prj.replace_extension(".prj");if(fs::is_regular_file(prj))out.push_back(prj);}
 }
 std::sort(out.begin(),out.end());return out;
}
// Only user-table components proven unrelated by this GDB's own catalog
// can share storage. System tables, the target and unknown files stay private.
inline std::set<std::string> siblingTables(const fs::path& dir,const std::string& target){
 std::set<std::string> siblings;
 wchar_t volume[MAX_PATH]{},type[MAX_PATH]{};
 if(target.empty()||!GetVolumePathNameW(dir.c_str(),volume,MAX_PATH)||
    GetDriveTypeW(volume)!=DRIVE_FIXED||!GetVolumeInformationW(volume,nullptr,0,nullptr,nullptr,nullptr,type,MAX_PATH)||
    _wcsicmp(type,L"NTFS")!=0)return {};
 const char* drivers[]={"OpenFileGDB",nullptr};
 const char* options[]={"LIST_ALL_TABLES=YES",nullptr};
 auto* raw=static_cast<GDALDataset*>(GDALOpenEx(ps(dir).c_str(),GDAL_OF_VECTOR|GDAL_OF_READONLY,drivers,options,nullptr));
 if(!raw)return {};
 std::unique_ptr<GDALDataset,decltype(&GDALClose)> database(raw,&GDALClose);
 auto* catalog=raw->GetLayerByName("GDB_SystemCatalog");
 if(!catalog||!raw->GetRelationshipNames().empty())return {};
 const int nameIndex=catalog->GetLayerDefn()->GetFieldIndex("Name");
 if(nameIndex<0)return {};
 bool found=false;
 while(auto* row=catalog->GetNextFeature()){
  auto item=feature(row);
  const auto id=row->GetFID();const char* name=row->GetFieldAsString(nameIndex);
  if(id<=0||id>0xffffffffLL||!name||!*name)return {};
  if(STARTS_WITH_CI(name,"GDB_"))continue;
  char prefix[12]{};std::snprintf(prefix,sizeof(prefix),"a%08x",static_cast<unsigned>(id));
  if(EQUAL(name,target.c_str())){
   if(found||!fs::is_regular_file(dir/(std::string(prefix)+".gdbtable")))return {};
   found=true;
  }else siblings.insert(prefix);
 }
 if(!found)return {};
 return siblings;
}

// Hold a kernel share-deny-write-and-delete handle on every shared file
// until the writable GDAL dataset and its verification reader have closed.
struct SharedGdbFiles{
 std::vector<HANDLE> handles;
 std::map<std::string,std::string> ids;
 static std::string identity(HANDLE h){
  BY_HANDLE_FILE_INFORMATION i{};
  if(!GetFileInformationByHandle(h,&i)||(i.nFileIndexHigh==0&&i.nFileIndexLow==0))return {};
  return std::to_string(i.dwVolumeSerialNumber)+"-"+std::to_string(i.nFileIndexHigh)+"-"+std::to_string(i.nFileIndexLow);
 }
 static std::string identity(const fs::path& path){
  HANDLE h=CreateFileW(path.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(h==INVALID_HANDLE_VALUE)return {};
  auto id=identity(h);CloseHandle(h);return id;
 }
 bool link(const fs::path& source,const fs::path& dest,const std::string& name){
  auto attrs=GetFileAttributesW(source.c_str());
  if(attrs==INVALID_FILE_ATTRIBUTES||(attrs&FILE_ATTRIBUTE_REPARSE_POINT))return false;
  if(!CreateHardLinkW(dest.c_str(),source.c_str(),nullptr))return false;
  HANDLE h=CreateFileW(dest.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(h!=INVALID_HANDLE_VALUE){
   auto id=identity(h);
   if(!id.empty()&&id==identity(source)){
    handles.push_back(h);ids.emplace(name,id);return true;
   }
   CloseHandle(h);
  }
  fs::remove(dest);return false;
 }
 void unlock(){for(auto h:handles)CloseHandle(h);handles.clear();}
 ~SharedGdbFiles(){unlock();}
};
// An in-process shortcut for repeated SHA-256 checks of the same NTFS file.
// The durable journal always contains the digest for independently copied files.
// Recovery starts with an empty cache. Filesystems without a usable change journal
// and files with an active writer take the ordinary checksum path.
struct VerifiedDigests{
 struct Entry{USN version;std::string sha;};
 std::map<std::string,Entry> entries;
 GIntBig reusedBytes=0;
 struct Handle{
  HANDLE h=INVALID_HANDLE_VALUE;
  ~Handle(){if(h!=INVALID_HANDLE_VALUE)CloseHandle(h);}
 };
 static bool version(const fs::path& path,HANDLE file,std::string& key,USN& usn){
  wchar_t mount[MAX_PATH]{},volume[MAX_PATH]{};
  if(!GetVolumePathNameW(path.c_str(),mount,MAX_PATH)||GetDriveTypeW(mount)!=DRIVE_FIXED||
     !GetVolumeNameForVolumeMountPointW(mount,volume,MAX_PATH))return false;
  std::wstring device(volume);if(device.empty()||device.back()!=L'\\')return false;device.pop_back();
  Handle disk;disk.h=CreateFileW(device.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,0,nullptr);
  DWORD count=0;USN_JOURNAL_DATA_V0 journal{};
  if(disk.h==INVALID_HANDLE_VALUE||!DeviceIoControl(disk.h,FSCTL_QUERY_USN_JOURNAL,nullptr,0,&journal,sizeof(journal),&count,nullptr))return false;
  READ_FILE_USN_DATA versions{2,2};
  alignas(USN_RECORD_V2) BYTE record[4096]{};
  if(!DeviceIoControl(file,FSCTL_READ_FILE_USN_DATA,&versions,sizeof(versions),record,sizeof(record),&count,nullptr)||
     count<offsetof(USN_RECORD_V2,FileName))return false;
  auto* r=reinterpret_cast<const USN_RECORD_V2*>(record);
  if(r->MajorVersion!=2||r->Usn<=0||r->Usn<journal.LowestValidUsn||r->Usn>=journal.NextUsn)return false;
  auto id=SharedGdbFiles::identity(file);if(id.empty())return false;
  key=id+"/"+std::to_string(journal.UsnJournalID);usn=r->Usn;return true;
 }
 std::string digest(const fs::path& path,const fs::path& copyTo={}){
  const auto size=fs::file_size(path);
  if(size<1024*1024)return fileHash(path,copyTo);
  Handle guard;guard.h=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  std::string key;USN usn=0;
  if(guard.h==INVALID_HANDLE_VALUE||!version(path,guard.h,key,usn))return fileHash(path,copyTo);
  auto hit=entries.find(key);
  if(copyTo.empty()&&hit!=entries.end()&&hit->second.version==usn){
   reusedBytes+=static_cast<GIntBig>(size);return hit->second.sha;
  }
  auto sha=fileHash(path,copyTo);entries[key]={usn,sha};return sha;
 }
};
inline A fileManifest(const fs::path& source,const std::map<std::string,std::string>& shared={},VerifiedDigests* cache=nullptr){
 const auto dir=fs::is_directory(source)?source:source.parent_path();A result;
 for(const auto& f:sourceFiles(source)){
  const auto name=ps(f.lexically_relative(dir));J item;item.Add("name",name);
  auto link=shared.find(name);
  if(link==shared.end())item.Add("sha256",cache?cache->digest(f):fileHash(f));
  else{
   need(SharedGdbFiles::identity(f)==link->second,"SOURCE_CONFLICT","关联文件在保存期间被替换");
   item.Add("fileId",link->second);
  }
  result.Add(item);
 }
 return result;
}
inline std::map<std::string,std::string> manifestMap(const A& a){std::map<std::string,std::string> out;for(int i=0;i<a.Size();++i)out.emplace(a[i].GetString("name"),a[i].GetString("sha256"));return out;}
inline bool matchesFiles(const fs::path& path,const A& manifest,VerifiedDigests* cache=nullptr){
 if(!fs::exists(path))return false;
 try{
  std::map<std::string,std::string> ids;
  for(const auto& item:manifest)if(item["fileId"].IsValid())ids.emplace(item.GetString("name"),item.GetString("fileId"));
  return manifestMap(fileManifest(path,ids,cache))==manifestMap(manifest);
 }catch(...){return false;}
}

// MapInfo MAP header coordinate codec, documented by GDAL/MITAB v3.12.
// Reference: OSGeo/gdal, mitab_mapheaderblock.cpp (MIT/X license).
// Read metadata only; all geometry remains in the C++ edit authority.
inline J mapInfoCoordinateGrid(const J& src){
 J none;none.Deinit();auto path=fp(src.GetString("path"));path.replace_extension(".map");std::ifstream in(path,std::ios::binary);
 unsigned char bytes[512]{};if(!in.read(reinterpret_cast<char*>(bytes),sizeof(bytes)))return none;
 auto u32=[&](int n){return unsigned(bytes[n])|(unsigned(bytes[n+1])<<8)|(unsigned(bytes[n+2])<<16)|(unsigned(bytes[n+3])<<24);};
 if(u32(0x100)!=42424242U)return none;const unsigned version=unsigned(bytes[0x104])|(unsigned(bytes[0x105])<<8);
 auto number=[&](int n){double value;std::memcpy(&value,bytes+n,sizeof(value));CPL_LSBPTR64(&value);return value;};
 double x=number(0x170),y=number(0x178),dx=number(0x180),dy=number(0x188);
 if(version<=100){x=y=std::pow(10.0,bytes[0x160]);dx=dy=0;}
 if(!(x>0&&y>0&&std::isfinite(x)&&std::isfinite(y)&&std::isfinite(dx)&&std::isfinite(dy)))return none;
 J result;result.Add("xScale",x);result.Add("yScale",y);result.Add("xDisplacement",dx);result.Add("yDisplacement",dy);result.Add("quadrant",int(bytes[0x161]));
 return result;
}


// Share reads and deletion/rename, but exclude any existing or future writer.
struct FileReadLease{
 std::vector<HANDLE> handles;
 explicit FileReadLease(const std::vector<fs::path>& roots){
  try{std::set<std::wstring> seen;for(const auto& root:roots)for(const auto& file:sourceFiles(root)){
   if(!fs::is_regular_file(file)||!seen.insert(file.wstring()).second)continue;
   auto h=CreateFileW(file.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
   need(h!=INVALID_HANDLE_VALUE,"SOURCE_LOCKED","来源被其他程序写入或占用，本次未发布；请结束占用后重试");handles.push_back(h);
  }}catch(...){release();throw;}
 }
 void release(){for(auto h:handles)CloseHandle(h);handles.clear();}
 ~FileReadLease(){release();}
};

inline bool directoryLocked(const fs::path& p){if(!fs::is_directory(p))return false;for(const auto& f:fs::directory_iterator(p)){auto ext=f.path().extension().u8string();std::transform(ext.begin(),ext.end(),ext.begin(),[](unsigned char c){return char(std::tolower(c));});if(ext==".lock"||ext==".lck")return true;}return false;}
struct FileStage{
 fs::path original,root,work,backup;A before,after;bool directory=false,published=false,retain=false,publicationStarted=false;std::unique_ptr<FileReadLease> publicationLease;
 VerifiedDigests verified;SharedGdbFiles shared;GIntBig privateBytes=0,sharedBytes=0;
 FileStage(const J& src,const std::string& id){
  original=fp(src.GetString("path"));directory=fs::is_directory(original);need(!directory||!directoryLocked(original),"SOURCE_LOCKED","FileGDB存在外部GIS锁文件，请结束占用后重试；未删除任何锁文件");
  root=original.parent_path()/(".zgw-edit-"+id);need(!fs::exists(root),"SOURCE_RECOVERY_REQUIRED","存在尚未核查的写回暂存目录，请先核查保存结果");
  work=root/"new"/original.filename();backup=root/"old"/original.filename();
  if(!directory)before=fileManifest(original);
  try{fs::create_directories(work.parent_path());fs::create_directories(backup.parent_path());
   if(directory){
     fs::create_directory(work);
      const auto siblings=siblingTables(original,src.GetString("layer"));
      for(const auto& f:sourceFiles(original)){
       const auto name=f.lexically_relative(original),target=work/name;
       fs::create_directories(target.parent_path());
       J item;item.Add("name",ps(name));
       const auto filename=name.filename().u8string();
       const auto dot=filename.find('.');
       if(name.parent_path().empty()&&dot==9&&siblings.count(filename.substr(0,dot))&&shared.link(f,target,ps(name))){
        item.Add("fileId",shared.ids.at(ps(name)));sharedBytes+=static_cast<GIntBig>(fs::file_size(f));
       }else{
        item.Add("sha256",verified.digest(f,target));privateBytes+=static_cast<GIntBig>(fs::file_size(f));
        fs::last_write_time(target,fs::last_write_time(f));
       }
       before.Add(item);
      }
    }
   else for(const auto& f:sourceFiles(original))fs::copy_file(f,work.parent_path()/f.filename());
   need(matchesFiles(work,before,&verified),"SOURCE_CONFLICT","来源在内部暂存期间变化，未发布不完整副本");
  }catch(...){shared.unlock();std::error_code ec;fs::remove_all(root,ec);throw Failure("SOURCE_IO","创建来源内部暂存失败，原来源未修改");}
 }
 ~FileStage(){if(!retain)cleanup();}
 FileStage(const J& journal){
  retain=true;
  original=fp(journal.GetString("original"));root=fp(journal.GetString("root"));directory=journal.GetBool("directory");work=root/"new"/original.filename();backup=root/"old"/original.filename();before=journal.GetArray("before");after=journal.GetArray("after");
 }
 J journal()const{J j;j.Add("original",ps(original));j.Add("root",ps(root));j.Add("directory",directory);j.Add("before",before);j.Add("after",after);return j;}
 void seal(){after=fileManifest(work,shared.ids,&verified);shared.unlock();}
 J metrics()const{J j;j.Add("privateBytes",privateBytes);j.Add("sharedBytes",sharedBytes);j.Add("sharedFiles",int(shared.ids.size()));j.Add("verifiedFromCacheBytes",verified.reusedBytes);return j;}
 void publish(){
  if(!directory)publicationLease=std::make_unique<FileReadLease>(std::vector<fs::path>{original,work});
  // Windows directory rename excludes open children. Keeping our own child
  // leases would prohibit the swap too; the directory path is the barrier.
  if(!directory)need(matchesFiles(original,before),"SOURCE_CONFLICT","原来源文件在保存期间发生变化，未发布暂存结果");
  publicationStarted=true;
  try{
   if(directory){need(!directoryLocked(original),"SOURCE_LOCKED","FileGDB在保存期间被占用");fs::rename(original,backup);if(directoryLocked(backup)||!matchesFiles(backup,before,&verified)){fs::rename(backup,original);publicationStarted=false;throw Failure("SOURCE_CONFLICT","原来源在交换前发生变化，已恢复该来源，未发布暂存");}fs::rename(work,original);}
   else{
    const auto old=manifestMap(before),next=manifestMap(after);std::set<std::string> names;for(const auto& x:old)names.insert(x.first);for(const auto& x:next)names.insert(x.first);
    for(const auto& name:names){auto target=original.parent_path()/fp(name),saved=backup.parent_path()/fp(name),input=work.parent_path()/fp(name);if(fs::exists(target))fs::rename(target,saved);if(fs::exists(input))fs::rename(input,target);}
   }
   need(matchesFiles(original,after,&verified),"SOURCE_IO","发布后文件核对失败");published=true;
  }catch(...){if(!publicationStarted)throw;if(restore())throw Failure("SOURCE_WRITE_FAILED","来源发布失败，已完整恢复原文件，编辑草稿保留");throw Failure("COMMIT_UNKNOWN","来源多文件写回需要恢复，备份与草稿均已保留，请先核查保存结果");}
 }
 bool restore(){
  try{
   std::unique_ptr<FileReadLease> recoveryLease;if(!directory)recoveryLease=std::make_unique<FileReadLease>(std::vector<fs::path>{original,work,backup});
   if(matchesFiles(original,before))return true;
   if(directory){
    // Never erase externally changed files while recovering.
    if(fs::exists(original)&&!matchesFiles(original,after))return false;
    if(!matchesFiles(backup,before))return false;
    if(fs::exists(original)){if(fs::exists(work))return false;fs::rename(original,work);if(!matchesFiles(work,after)){fs::rename(work,original);return false;}}fs::rename(backup,original);return matchesFiles(original,before);
   }
   const auto old=manifestMap(before),next=manifestMap(after);std::set<std::string> names;for(const auto& x:old)names.insert(x.first);for(const auto& x:next)names.insert(x.first);
   for(const auto& name:names){
    auto target=original.parent_path()/fp(name),saved=backup.parent_path()/fp(name);
    if(fs::exists(target)){auto h=fileHash(target);if((!old.count(name)||h!=old.at(name))&&(!next.count(name)||h!=next.at(name)))return false;}
    if(old.count(name)&&(!fs::exists(target)||fileHash(target)!=old.at(name))&&(!fs::exists(saved)||fileHash(saved)!=old.at(name)))return false;
   }
   for(const auto& name:names){
    auto target=original.parent_path()/fp(name),saved=backup.parent_path()/fp(name);
    if(old.count(name)){if(!fs::exists(target)||fileHash(target)!=old.at(name)){if(fs::exists(target))fs::remove(target);fs::rename(saved,target);}}
    else if(fs::exists(target))fs::remove(target);
   }
   return matchesFiles(original,before);
  }catch(...){return false;}
 }
 void cleanup(){shared.unlock();publicationLease.reset();std::error_code ec;fs::remove_all(root,ec);}
};
}
