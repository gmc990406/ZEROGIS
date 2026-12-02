#include <windows.h>
#include <wincrypt.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include "editor_ops.hpp"
namespace gweditcore {using namespace gwedit;}
#include "file_stage.hpp"
using namespace gweditcore;
static void write(const fs::path& p,const std::string& value){std::ofstream out(p,std::ios::binary);out<<value;out.close();}
static void check(bool ok,const char* message){if(!ok)throw std::runtime_error(message);}

static void checkGdbRecovery(const fs::path& root){
 GDALAllRegister();
 auto* driver=GetGDALDriverManager()->GetDriverByName("OpenFileGDB");
 check(driver!=nullptr,"missing OpenFileGDB driver");
 auto dir=root/"tables.gdb";auto* db=driver->Create(ps(dir).c_str(),0,0,0,GDT_Unknown,nullptr);
 check(db!=nullptr,"could not create FileGDB fixture");
 for(const char* n:{"edited","neighbor"}){
  auto* l=db->CreateLayer(n,nullptr,wkbNone,nullptr);
  check(l!=nullptr,"could not create test table");
  OGRFieldDefn text("label",OFTString);check(l->CreateField(&text)==OGRERR_NONE,"could not create field");
  auto row=feature(OGRFeature::CreateFeature(l->GetLayerDefn()));row->SetField("label",n);
  check(l->CreateFeature(row.get())==OGRERR_NONE,"could not write fixture row");
 }
 GDALClose(db);
 J source;source.Add("path",ps(dir));source.Add("layer","edited");
 FileStage stage(source,"00000000000000000000000000000004");
 const auto names=siblingTables(dir,"edited");
 if(!names.empty()){
  const auto sibling=*names.begin()+".gdbtable";
  check(stage.shared.ids.count(sibling)!=0,"neighbor table did not share storage");
  check(fs::equivalent(dir/sibling,stage.work/sibling),"neighbor files differ");
  std::ofstream writer(stage.work/sibling,std::ios::binary|std::ios::app);
  check(!writer,"writable alias to business data");
 }
 auto* update=static_cast<GDALDataset*>(GDALOpenEx(ps(stage.work).c_str(),GDAL_OF_VECTOR|GDAL_OF_UPDATE,nullptr,nullptr,nullptr));
 check(update!=nullptr,"stage not writable");auto* edited=update->GetLayerByName("edited");
 auto row=feature(edited->GetFeature(1));row->SetField("label","new");check(edited->SetFeature(row.get())==OGRERR_NONE,"stage update failed");
 GDALClose(update);stage.seal();auto journal=stage.journal();stage.retain=true;
 fs::rename(dir,stage.backup);
 FileStage crash(journal);
 check(crash.restore(),"interrupted FileGDB directory swap did not restore");
 check(matchesFiles(dir,stage.before),"rollback did not restore baseline");
 stage.publish();
 check(matchesFiles(dir,stage.after),"committed FileGDB not recognized");
 if(!names.empty()){
  const auto sibling=*names.begin()+".gdbtable";
  auto replaced=root/"replacement";fs::copy_file(dir/sibling,replaced);
  fs::rename(dir/sibling,root/"old-neighbor");fs::rename(replaced,dir/sibling);
  check(!crash.restore(),"recovery overwrote an externally replaced sibling");
  fs::remove(dir/sibling);fs::rename(root/"old-neighbor",dir/sibling);
 }
 check(crash.restore(),"verified rollback failed after publish");
 stage.cleanup();
}

int main(int argc,char** argv){
 try{
  check(argc==2,"test root required");auto root=fs::u8path(argv[1]);fs::create_directories(root);
  const auto source=root/"source.shp",dbf=root/"source.dbf",prj=root/"source.prj";
  write(source,"old shape");write(dbf,"old data");write(prj,"old crs");J src;src.Add("path",ps(source));
  {FileStage stage(src,"00000000000000000000000000000001");write(stage.work,"new shape");write(stage.work.parent_path()/"source.dbf","new data");stage.seal();auto journal=stage.journal();stage.retain=true;
   fs::rename(dbf,stage.backup.parent_path()/"source.dbf");fs::rename(stage.work.parent_path()/"source.dbf",dbf);
   FileStage recovery(journal);check(recovery.restore(),"mixed publication did not restore");check(matchesFiles(source,recovery.before),"restored files differ");recovery.cleanup();}
  {FileStage stage(src,"00000000000000000000000000000002");write(stage.work,"second shape");write(stage.work.parent_path()/"source.dbf","second data");stage.seal();auto journal=stage.journal();stage.retain=true;
   fs::rename(dbf,stage.backup.parent_path()/"source.dbf");fs::rename(stage.work.parent_path()/"source.dbf",dbf);write(prj,"external change");
   FileStage recovery(journal);check(!recovery.restore(),"external change was overwritten");check(fs::exists(recovery.backup.parent_path()/"source.dbf"),"recovery backup lost");check(fileHash(prj)!=manifestMap(recovery.before).at("source.prj"),"external value lost");
   write(prj,"old crs");check(recovery.restore(),"verified recovery could not finish");recovery.cleanup();}
  {FileStage stage(src,"00000000000000000000000000000003");write(stage.work,"final shape");stage.seal();stage.retain=true;stage.publish();check(matchesFiles(source,stage.after),"published files differ");stage.cleanup();}
  VerifiedDigests digests;auto big=root/"digest-check.bin";
   write(big,std::string(1024*1024,'a'));auto time=fs::last_write_time(big);
   auto old=digests.digest(big);check(digests.digest(big)==old,"unstable digest");
   write(big,std::string(1024*1024,'b'));fs::last_write_time(big,time);
   check(digests.digest(big)!=old,"timestamp-preserving rewrite escaped checksum");
   checkGdbRecovery(root);std::cout<<"FileGDB isolation, interruption, external replacement and 3 file publication/recovery cases passed\n";return 0;
 }catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}
}
