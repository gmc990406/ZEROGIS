// Original-file write adapter. Internal staging is never exposed as an editable copy.
// No feature/command count limit. Multi-file publication is journaled, not called atomic.
#pragma once
#include <atomic>
#include <bcrypt.h>
#include <future>
#include <mutex>
#include <winioctl.h>
#pragma comment(lib, "bcrypt.lib")
namespace gweditcore {
namespace fs=std::filesystem;
inline fs::path fp(const std::string& s){return fs::u8path(s);}
inline std::string ps(const fs::path& p){return p.u8string();}
inline auto editNow(){return std::chrono::steady_clock::now();}
inline double editMs(std::chrono::steady_clock::time_point start){
 return std::chrono::duration<double,std::milli>(editNow()-start).count();
}
struct FileCopyTiming{double read=0,hash=0,write=0;GIntBig bytes=0;};
struct WindowsFileHandle{
 HANDLE h=INVALID_HANDLE_VALUE;
 ~WindowsFileHandle(){if(h!=INVALID_HANDLE_VALUE)CloseHandle(h);}
};
// FileGDB staging hashes the same source bytes it copies. The completed
// stage and the relocated original are still independently verified.
inline std::string fileHash(const fs::path& p,const fs::path& copyTo={},FileCopyTiming* timing=nullptr,bool sequential=false){
 WindowsFileHandle input;
 if(sequential)
  input.h=CreateFileW(p.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_SEQUENTIAL_SCAN,nullptr);
 const bool direct=input.h!=INVALID_HANDLE_VALUE;
 std::ifstream in;
 if(!direct){
  in.open(p,std::ios::binary);
  need(bool(in),"SOURCE_IO","无法读取来源文件");
 }
 std::ofstream copy;
 if(!copyTo.empty()){
  copy.open(copyTo,std::ios::binary|std::ios::out);
  need(bool(copy),"SOURCE_IO","无法创建暂存文件");
 }
 std::vector<char> buffer((direct?4:1)*1024*1024);
 BCRYPT_HASH_HANDLE hash=nullptr;
 need(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE,&hash,nullptr,0,nullptr,0,0)>=0,"CRYPTO_FAILED","无法核对来源文件");
 bool ok=true;
 while(ok){
  const auto reading=timing?editNow():std::chrono::steady_clock::time_point{};
  DWORD n=0;
  if(direct)ok=ReadFile(input.h,buffer.data(),DWORD(buffer.size()),&n,nullptr)!=FALSE;
  else{
   in.read(buffer.data(),std::streamsize(buffer.size()));n=DWORD(in.gcount());
   ok=!in.bad()&&(in||in.eof());
  }
  if(timing)timing->read+=editMs(reading);
  if(!ok||!n)break;
  {
   const auto hashing=timing?editNow():std::chrono::steady_clock::time_point{};
   ok=BCryptHashData(hash,reinterpret_cast<PUCHAR>(buffer.data()),ULONG(n),0)>=0;
   if(timing){timing->hash+=editMs(hashing);timing->bytes+=n;}
   if(copy.is_open()){
    const auto writing=timing?editNow():std::chrono::steady_clock::time_point{};
    copy.write(buffer.data(),n);ok=ok&&bool(copy);
    if(timing)timing->write+=editMs(writing);
   }
  }
  if(!direct&&in.eof())break;
 }
 if(copy.is_open()){
  const auto closing=timing?editNow():std::chrono::steady_clock::time_point{};
  copy.close();ok=ok&&bool(copy);
  if(timing)timing->write+=editMs(closing);
 }
 BYTE raw[32]{};
 ok=ok&&BCryptFinishHash(hash,raw,sizeof(raw),0)>=0;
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
inline std::set<std::string> siblingTables(const fs::path& dir,const std::set<std::string>& targets,
                                         std::string* singleTarget=nullptr){
 std::set<std::string> siblings;
 wchar_t volume[MAX_PATH]{},type[MAX_PATH]{};
 if(targets.empty()||!GetVolumePathNameW(dir.c_str(),volume,MAX_PATH)||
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
 std::set<std::string> found;
 std::string targetPrefix;
 while(auto* row=catalog->GetNextFeature()){
  auto item=feature(row);
  const auto id=row->GetFID();const char* name=row->GetFieldAsString(nameIndex);
  if(id<=0||id>0xffffffffLL||!name||!*name)return {};
  if(STARTS_WITH_CI(name,"GDB_"))continue;
  char prefix[12]{};std::snprintf(prefix,sizeof(prefix),"a%08x",static_cast<unsigned>(id));
  const auto target=std::find_if(targets.begin(),targets.end(),[&](const auto& t){return EQUAL(name,t.c_str());});
  if(target!=targets.end()){
   if(!found.insert(*target).second||!fs::is_regular_file(dir/(std::string(prefix)+".gdbtable")))return {};
   if(singleTarget)targetPrefix=prefix;
  }else siblings.insert(prefix);
 }
 if(found!=targets)return {};
 if(singleTarget)*singleTarget=targetPrefix;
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
 using Handle=WindowsFileHandle;
 std::mutex entriesMutex;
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
 std::string digest(const fs::path& path,const fs::path& copyTo={},FileCopyTiming* timing=nullptr,bool sequential=false){
  const auto size=fs::file_size(path);
  if(size<1024*1024)return fileHash(path,copyTo,timing);
  Handle guard;guard.h=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  std::string key;USN usn=0;
  if(guard.h==INVALID_HANDLE_VALUE||!version(path,guard.h,key,usn))return fileHash(path,copyTo,timing,sequential);
  if(copyTo.empty()){
   std::lock_guard<std::mutex> lock(entriesMutex);
   auto hit=entries.find(key);
   if(hit!=entries.end()&&hit->second.version==usn){
    reusedBytes+=static_cast<GIntBig>(size);return hit->second.sha;
   }
  }
  auto sha=fileHash(path,copyTo,timing,sequential);
  std::lock_guard<std::mutex> lock(entriesMutex);
  entries[key]={usn,sha};return sha;
 }
};

// A prepared file is optional. Both content and the recorded source are bound
// to a live, write-excluding NTFS handle when the copy is adopted.
inline std::string stageFileVersion(const fs::path& path,HANDLE handle){
 std::string key;USN usn=0;
 if(handle==INVALID_HANDLE_VALUE||!VerifiedDigests::version(path,handle,key,usn))return {};
 return key+"/"+std::to_string(usn);
}
inline J prepareTableCopy(const J& req){
 J result;result.Add("ok",true);
 const auto original=fp(req.GetString("path")),copy=fp(req.GetString("copy"));
 need(EQUAL(original.extension().u8string().c_str(),".gdb")&&fs::is_directory(original)&&
      copy.filename()==L"table.seed"&&!fs::exists(copy),"INVALID_SOURCE","后台暂存参数无效");
 wchar_t sourceVolume[MAX_PATH]{},copyVolume[MAX_PATH]{};
 if(!GetVolumePathNameW(original.c_str(),sourceVolume,MAX_PATH)||
    !GetVolumePathNameW(copy.parent_path().c_str(),copyVolume,MAX_PATH)||
    _wcsicmp(sourceVolume,copyVolume)!=0)return result;
 SetPriorityClass(GetCurrentProcess(),BELOW_NORMAL_PRIORITY_CLASS);
 std::string table;siblingTables(original,{req.GetString("layer")},&table);
 if(table.empty())return result;
 const auto name=table+".gdbtable";
 const auto source=original/fp(name);
 const auto attributes=GetFileAttributesW(source.c_str());
 if(attributes==INVALID_FILE_ATTRIBUTES||(attributes&FILE_ATTRIBUTE_REPARSE_POINT))return result;
 const auto bytes=fs::file_size(source);
 if(bytes<8*1024*1024||bytes>1024ULL*1024*1024)return result;
 std::string originalVersion;
 {
  VerifiedDigests::Handle handle;
  handle.h=CreateFileW(source.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  originalVersion=stageFileVersion(source,handle.h);
 }
 if(originalVersion.empty())return result;
 const auto digest=fileHash(source,copy);
 VerifiedDigests::Handle from,to;
 from.h=CreateFileW(source.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 if(stageFileVersion(source,from.h)!=originalVersion||fs::file_size(copy)!=bytes)return result;
 fs::last_write_time(copy,fs::last_write_time(source));
 {
  VerifiedDigests::Handle pending;
  pending.h=CreateFileW(copy.c_str(),GENERIC_WRITE,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(pending.h==INVALID_HANDLE_VALUE||!FlushFileBuffers(pending.h))return result;
 }
 to.h=CreateFileW(copy.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 const auto copyVersion=stageFileVersion(copy,to.h);
 // Check the saved bytes independently before passing their version to FileStage.
 if(copyVersion.empty()||fileHash(copy)!=digest||stageFileVersion(copy,to.h)!=copyVersion)return result;
 J seed;seed.Add("file",name);seed.Add("copy",ps(copy));seed.Add("sourceVersion",originalVersion);
 seed.Add("copyVersion",copyVersion);seed.Add("sha256",digest);seed.Add("bytes",GIntBig(bytes));
 result.Add("seed",seed);return result;
}
inline std::string adoptPreparedTable(const fs::path& source,const fs::path& target,const J& seed,VerifiedDigests& verified){
 const auto copy=fp(seed.GetString("copy"));
 if(copy.filename()!=L"table.seed")return {};
 VerifiedDigests::Handle from,to;
 from.h=CreateFileW(source.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 to.h=CreateFileW(copy.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 std::string sourceKey,copyKey;USN sourceUsn=0,copyUsn=0;
 if(from.h==INVALID_HANDLE_VALUE||!VerifiedDigests::version(source,from.h,sourceKey,sourceUsn)||
    to.h==INVALID_HANDLE_VALUE||!VerifiedDigests::version(copy,to.h,copyKey,copyUsn))return {};
 const auto originalVersion=sourceKey+"/"+std::to_string(sourceUsn),copyVersion=copyKey+"/"+std::to_string(copyUsn);
 if(originalVersion!=seed.GetString("sourceVersion")||
    copyVersion!=seed.GetString("copyVersion"))return {};
 if(originalVersion.substr(0,originalVersion.find('-'))!=copyVersion.substr(0,copyVersion.find('-')))return {};
 const auto digest=seed.GetString("sha256");
 if(digest.size()!=64||digest.find_first_not_of("0123456789abcdef")!=std::string::npos)return {};
 std::error_code error;fs::rename(copy,target,error);
 if(error)return {};
 verified.entries[sourceKey]={sourceUsn,digest};
 // The open handle excludes writers across the same-volume rename.
 std::string stagedKey;USN stagedUsn=0;
 if(VerifiedDigests::version(target,to.h,stagedKey,stagedUsn)&&stagedKey==copyKey)
  verified.entries[stagedKey]={stagedUsn,digest};
 return digest;
}
struct SealTiming{double read=0,hash=0;GIntBig hashedBytes=0,reusedBytes=0;int lanes=1;};
inline A fileManifest(const fs::path& source,const std::map<std::string,std::string>& shared={},VerifiedDigests* cache=nullptr,SealTiming* seal=nullptr){
 const auto dir=fs::is_directory(source)?source:source.parent_path();A result;
 const auto files=sourceFiles(source);
 std::vector<std::string> linked(files.size()),hashes(files.size());
 std::vector<size_t> pending;
 for(size_t i=0;i<files.size();++i){
  const auto link=shared.find(ps(files[i].lexically_relative(dir)));
  if(link==shared.end())pending.push_back(i);
  else{
   need(SharedGdbFiles::identity(files[i])==link->second,"SOURCE_CONFLICT","关联文件在保存期间被替换");
   linked[i]=link->second;
  }
 }
 if(seal){
  std::vector<uintmax_t> sizes(files.size());
  for(const auto i:pending)sizes[i]=fs::file_size(files[i]);
  std::sort(pending.begin(),pending.end(),[&](size_t l,size_t r){return sizes[l]>sizes[r];});
  std::vector<FileCopyTiming> timing(files.size());
  const auto oldReused=cache?cache->reusedBytes:0;
  std::atomic_size_t cursor{0};
  const auto calculate=[&]{
   for(auto k=cursor.fetch_add(1);k<pending.size();k=cursor.fetch_add(1)){
    const auto i=pending[k];const auto& file=files[i];
    const auto sequential=sizes[i]>=4*1024*1024;
    hashes[i]=cache?cache->digest(file,{},&timing[i],sequential):fileHash(file,{},&timing[i],sequential);
   }
  };
  std::future<void> other;
  if(pending.size()>1&&sizes[pending[1]]>=8*1024*1024){
   try{other=std::async(std::launch::async,calculate);seal->lanes=2;}
   catch(const std::system_error&){/* The caller still handles the entire manifest. */}
  }
  calculate();
  if(other.valid())other.get();
  for(const auto i:pending){
   seal->read+=timing[i].read;seal->hash+=timing[i].hash;seal->hashedBytes+=timing[i].bytes;
  }
  if(cache)seal->reusedBytes=cache->reusedBytes-oldReused;
 }else{
  for(const auto i:pending)hashes[i]=cache?cache->digest(files[i]):fileHash(files[i]);
 }
 for(size_t i=0;i<files.size();++i){
  J item;item.Add("name",ps(files[i].lexically_relative(dir)));
  if(linked[i].empty())item.Add("sha256",hashes[i]);else item.Add("fileId",linked[i]);
  result.Add(item);
 }
 return result;
}
inline std::map<std::string,std::string> manifestMap(const A& a){std::map<std::string,std::string> out;for(int i=0;i<a.Size();++i)out.emplace(a[i].GetString("name"),a[i].GetString("sha256"));return out;}
inline bool matchesFiles(const fs::path& path,const A& manifest,VerifiedDigests* cache=nullptr,SealTiming* timing=nullptr){
 if(!fs::exists(path))return false;
 try{
  std::map<std::string,std::string> ids;
  for(const auto& item:manifest)if(item["fileId"].IsValid())ids.emplace(item.GetString("name"),item.GetString("fileId"));
  return manifestMap(fileManifest(path,ids,cache,timing))==manifestMap(manifest);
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
 VerifiedDigests verified;SharedGdbFiles shared;GIntBig privateBytes=0,sharedBytes=0,preparedBytes=0;
 FileCopyTiming copyTiming;SealTiming stageCheckTiming;double catalogTime=0,stageCheckTime=0;
 int stageSeedsOffered=0,stageSeedsReused=0;
 FileStage(const J& src,const std::string& id,std::set<std::string> targets={},const A& prepared=A()){
  original=fp(src.GetString("path"));directory=fs::is_directory(original);need(!directory||!directoryLocked(original),"SOURCE_LOCKED","FileGDB存在外部GIS锁文件，请结束占用后重试；未删除任何锁文件");
  root=original.parent_path()/(".zgw-edit-"+id);need(!fs::exists(root),"SOURCE_RECOVERY_REQUIRED","存在尚未核查的写回暂存目录，请先核查保存结果");
  work=root/"new"/original.filename();backup=root/"old"/original.filename();
  if(!directory)before=fileManifest(original);
  try{fs::create_directories(work.parent_path());fs::create_directories(backup.parent_path());
   if(directory){
     fs::create_directory(work);
      stageSeedsOffered=prepared.Size();
      if(targets.empty())targets.insert(src.GetString("layer"));
      const auto catalogStart=editNow();
      const auto siblings=siblingTables(original,targets);
      catalogTime=editMs(catalogStart);
      for(const auto& f:sourceFiles(original)){
       const auto name=f.lexically_relative(original),target=work/name;
       fs::create_directories(target.parent_path());
       J item;item.Add("name",ps(name));
       const auto filename=name.filename().u8string();
       const auto dot=filename.find('.');
       if(name.parent_path().empty()&&dot==9&&siblings.count(filename.substr(0,dot))&&shared.link(f,target,ps(name))){
        item.Add("fileId",shared.ids.at(ps(name)));sharedBytes+=static_cast<GIntBig>(fs::file_size(f));
       }else{
        std::string digest;
        if(name.parent_path().empty()&&f.extension()==L".gdbtable"){
         for(const auto& seed:prepared)if(seed.GetString("file")==filename){
          digest=adoptPreparedTable(f,target,seed,verified);break;
         }
        }
        const auto bytes=static_cast<GIntBig>(fs::file_size(f));
        if(digest.empty()){
         digest=verified.digest(f,target,&copyTiming);
         fs::last_write_time(target,fs::last_write_time(f));
        }
        else {preparedBytes+=bytes;++stageSeedsReused;}
        item.Add("sha256",digest);privateBytes+=bytes;
       }
       before.Add(item);
      }
    }
   else for(const auto& f:sourceFiles(original))fs::copy_file(f,work.parent_path()/f.filename());
   const auto checking=editNow();
   need(matchesFiles(work,before,&verified,directory?&stageCheckTiming:nullptr),"SOURCE_CONFLICT","来源在内部暂存期间变化，未发布不完整副本");
   stageCheckTime=editMs(checking);
  }catch(...){shared.unlock();std::error_code ec;fs::remove_all(root,ec);throw Failure("SOURCE_IO","创建来源内部暂存失败，原来源未修改");}
 }
 ~FileStage(){if(!retain)cleanup();}
 FileStage(const J& journal){
  retain=true;
  original=fp(journal.GetString("original"));root=fp(journal.GetString("root"));directory=journal.GetBool("directory");work=root/"new"/original.filename();backup=root/"old"/original.filename();before=journal.GetArray("before");after=journal.GetArray("after");
 }
 J journal()const{J j;j.Add("original",ps(original));j.Add("root",ps(root));j.Add("directory",directory);j.Add("before",before);j.Add("after",after);return j;}
 void seal(J* timing=nullptr){
  SealTiming stats;
  after=fileManifest(work,shared.ids,&verified,directory?&stats:nullptr);
  shared.unlock();
  if(directory&&timing){
   timing->Add("sealReadWorkMs",stats.read);timing->Add("sealHashWorkMs",stats.hash);
   timing->Add("sealHashedBytes",stats.hashedBytes);timing->Add("sealReusedBytes",stats.reusedBytes);
   timing->Add("sealLanes",stats.lanes);
  }
 }
 J metrics()const{J j;j.Add("privateBytes",privateBytes);j.Add("sharedBytes",sharedBytes);j.Add("sharedFiles",int(shared.ids.size()));j.Add("verifiedFromCacheBytes",verified.reusedBytes);j.Add("preparedBytes",preparedBytes);return j;}
 void addStageTimings(J& out)const{
  out.Add("catalogProbeMs",catalogTime);out.Add("copyReadMs",copyTiming.read);out.Add("copyHashMs",copyTiming.hash);
  out.Add("copyWriteMs",copyTiming.write);out.Add("stageCheckMs",stageCheckTime);
  if(directory){
   out.Add("stageCheckReadWorkMs",stageCheckTiming.read);out.Add("stageCheckHashWorkMs",stageCheckTiming.hash);
   out.Add("stageCheckHashedBytes",stageCheckTiming.hashedBytes);
   out.Add("stageCheckReusedBytes",stageCheckTiming.reusedBytes);
   out.Add("stageCheckLanes",stageCheckTiming.lanes);
   out.Add("stageSeedsOffered",stageSeedsOffered);out.Add("stageSeedsReused",stageSeedsReused);
   out.Add("stageSeedsRejected",stageSeedsOffered-stageSeedsReused);
  }
 }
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
