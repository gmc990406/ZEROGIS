// GeoWorkspace GIS Core v0.1 — read-only GDAL/OGR C++ worker.
// Input and output: one JSON object per line. Separate from python_code.
// A dedicated process owns its dataset handles; no cross-thread OGR sharing.
#include <gdal_priv.h>
#include <ogrsf_frmts.h>
#include <cpl_json.h>
#include <cpl_string.h>
#include <cpl_conv.h>
#include <proj9/geodesic.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <functional>
#include <cstdlib>
#include <limits>
#include <iostream>
#include <map>
#include <memory>
#include <cstring>
#include <utility>
#include <stdexcept>
#include <string>
#include <vector>
#include <iomanip>
#include <system_error>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif
using B=std::string;
using J=CPLJSONObject;
static constexpr double HALF=20037508.342789244;
static constexpr int EXTENT=4096;
void vi(B& s,uint64_t n){while(n>127){s.push_back(char((n&127)|128));n>>=7;}s.push_back(char(n));}
void tag(B& b,int id,int wire){vi(b,(uint64_t(id)<<3)|wire);}
void un(B& b,int id,uint64_t n){tag(b,id,0);vi(b,n);}
void bytes(B& b,int id,const B& s){tag(b,id,2);vi(b,s.size());b+=s;}
uint32_t zig(int n){return (uint32_t(n)<<1)^uint32_t(n>>31);}
struct P{int x,y;};
struct Tile {
 int z,x,y;double size,left,top;
 Tile(int Z,int X,int Y):z(Z),x(X),y(Y){
  if(z<0||z>22||x<0||y<0||x>=(1<<z)||y>=(1<<z))throw std::runtime_error("invalid tile coordinates");
  size=HALF*2.0/double(1u<<z);left=-HALF+x*size;top=HALF-y*size;
 }
 P convert(double X,double Y)const{
  auto px=std::llround((X-left)*EXTENT/size),py=std::llround((top-Y)*EXTENT/size);
  return {int(std::clamp(px,-32768LL,32768LL)),int(std::clamp(py,-32768LL,32768LL))};
 }
};
void step(B& b,P p,int& x,int& y){vi(b,zig(p.x-x));vi(b,zig(p.y-y));x=p.x;y=p.y;}
void command(B& b,int op,int n){vi(b,uint64_t((n<<3)|op));}
void writePath(B& b,const OGRLineString* ls,const Tile& t,int& x,int& y,bool isRing=false,bool outer=true){
 if(!ls)return;std::vector<P> pts;
 for(int i=0;i<ls->getNumPoints();i++){
  P p=t.convert(ls->getX(i),ls->getY(i));
  if(pts.empty()||p.x!=pts.back().x||p.y!=pts.back().y)pts.push_back(p);
 }
 if(isRing&&pts.size()>1&&pts.front().x==pts.back().x&&pts.front().y==pts.back().y)pts.pop_back();
 if(pts.size()<(isRing?3u:2u))return;
 if(isRing){
  double area=0;
  for(size_t i=0;i<pts.size();i++){
   P a=pts[i],c=pts[(i+1)%pts.size()];
   area+=double(a.x)*c.y-double(c.x)*a.y;
  }
  if(std::abs(area)<1)return;
  if((area>0)!=outer)std::reverse(pts.begin(),pts.end());
 }
 command(b,1,1);step(b,pts.front(),x,y);
 command(b,2,int(pts.size()-1));
 for(size_t i=1;i<pts.size();i++)step(b,pts[i],x,y);
 if(isRing)command(b,7,1);
}
int geomType(const OGRGeometry* g){
 if(!g)return 0;
 auto type=wkbFlatten(g->getGeometryType());
 if(type==wkbPoint||type==wkbMultiPoint)return 1;
 if(type==wkbLineString||type==wkbMultiLineString)return 2;
 if(type==wkbPolygon||type==wkbMultiPolygon)return 3;
 return 0;
}
void encodeGeom(B& out,const OGRGeometry* geom,const Tile& tile,int& px,int& py){
 if(!geom)return;
 switch(wkbFlatten(geom->getGeometryType())){
 case wkbPoint:{
  auto* p=geom->toPoint();command(out,1,1);step(out,tile.convert(p->getX(),p->getY()),px,py);return;
 }
 case wkbLineString:writePath(out,geom->toLineString(),tile,px,py);return;
 case wkbPolygon:{
  auto* p=geom->toPolygon();writePath(out,p->getExteriorRing(),tile,px,py,true,true);
  for(int i=0;i<p->getNumInteriorRings();i++)writePath(out,p->getInteriorRing(i),tile,px,py,true,false);
  return;
 }
 default:
  if(OGR_GT_IsSubClassOf(wkbFlatten(geom->getGeometryType()),wkbGeometryCollection)){
   auto* c=geom->toGeometryCollection();
   for(int i=0;i<c->getNumGeometries();i++)encodeGeom(out,c->getGeometryRef(i),tile,px,py);
  }
 }
}
struct GD {void operator()(GDALDataset* p)const{if(p)GDALClose(p);}};
struct FG {void operator()(OGRFeature* p)const{if(p)OGRFeature::DestroyFeature(p);}};
struct GM {void operator()(OGRGeometry* p)const{if(p)OGRGeometryFactory::destroyGeometry(p);}};
struct TC {void operator()(OGRCoordinateTransformation* p)const{if(p)OCTDestroyCoordinateTransformation(p);}};
using Data=std::unique_ptr<GDALDataset,GD>;
using Feat=std::unique_ptr<OGRFeature,FG>;
using Geom=std::unique_ptr<OGRGeometry,GM>;
using Trans=std::unique_ptr<OGRCoordinateTransformation,TC>;
OGRSpatialReference srs(int epsg){
 OGRSpatialReference s;s.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
 if(s.importFromEPSG(epsg)!=OGRERR_NONE)throw std::runtime_error("coordinate system unavailable");
 return s;
}
Trans transform(const OGRSpatialReference* src,const OGRSpatialReference* dst){
 if(!src||!dst)throw std::runtime_error("source CRS missing");
 return Trans(OGRCreateCoordinateTransformation(
  const_cast<OGRSpatialReference*>(src),const_cast<OGRSpatialReference*>(dst)));
}
struct GeodesicMeasure{double length=0,area=0,perimeter=0;};
static void geodCoordinate(double lon,double lat){
 if(!std::isfinite(lon)||!std::isfinite(lat)||lon<-180||lon>180||lat<-90||lat>90)
  throw std::runtime_error("measurement coordinate is outside EPSG:4326 bounds");
}
static void geodPoint(const OGRLineString* line,int index,double& lon,double& lat){
 lon=line->getX(index);lat=line->getY(index);
 geodCoordinate(lon,lat);
}
static double geodLineLength(const OGRLineString* line,const geod_geodesic& earth,size_t& vertices){
 if(!line)return 0;
 const int count=line->getNumPoints();vertices+=size_t(std::max(0,count));
 if(vertices>100000)throw std::runtime_error("measurement geometry exceeds 100000 vertices");
 if(count<2)throw std::runtime_error("measurement line requires at least two vertices");
 double total=0;
 for(int i=1;i<count;i++){
  double lon1,lat1,lon2,lat2,distance=0;geodPoint(line,i-1,lon1,lat1);geodPoint(line,i,lon2,lat2);
  geod_inverse(&earth,lat1,lon1,lat2,lon2,&distance,nullptr,nullptr);
  if(!std::isfinite(distance)||distance<0)throw std::runtime_error("geodesic length calculation failed");
  total+=distance;
 }
 return total;
}
static std::pair<double,double> geodRingMetrics(const OGRLinearRing* ring,const geod_geodesic& earth,size_t& vertices){
 if(!ring)throw std::runtime_error("measurement polygon has a missing ring");
 const int count=ring->getNumPoints();vertices+=size_t(std::max(0,count));
 if(vertices>100000)throw std::runtime_error("measurement geometry exceeds 100000 vertices");
 if(count<4)throw std::runtime_error("measurement polygon ring requires three distinct vertices");
 geod_polygon polygon;geod_polygon_init(&polygon,0);
 for(int i=0;i<count;i++){
  double lon,lat;geodPoint(ring,i,lon,lat);geod_polygon_addpoint(&earth,&polygon,lat,lon);
 }
 double area=0,perimeter=0;
 const auto points=geod_polygon_compute(&earth,&polygon,0,1,&area,&perimeter);
 if(points<3||!std::isfinite(area)||!std::isfinite(perimeter))
  throw std::runtime_error("geodesic polygon calculation failed");
 return {std::abs(area),perimeter};
}
static void measureGeodesic(const OGRGeometry* geom,const geod_geodesic& earth,size_t& vertices,GeodesicMeasure& result){
 if(!geom||geom->IsEmpty())throw std::runtime_error("measurement geometry is empty");
 switch(wkbFlatten(geom->getGeometryType())){
 case wkbPoint:{
  const auto* point=geom->toPoint();geodCoordinate(point->getX(),point->getY());
  if(++vertices>100000)throw std::runtime_error("measurement geometry exceeds 100000 vertices");
  return;
 }
 case wkbMultiPoint:{
  const auto* points=geom->toMultiPoint();
  for(int i=0;i<points->getNumGeometries();i++){
   const auto* point=points->getGeometryRef(i)->toPoint();
   geodCoordinate(point->getX(),point->getY());
   if(++vertices>100000)throw std::runtime_error("measurement geometry exceeds 100000 vertices");
  }
  return;
 }
 case wkbLineString:{
  const auto length=geodLineLength(geom->toLineString(),earth,vertices);result.length+=length;result.perimeter+=length;return;
 }
 case wkbPolygon:{
  const auto* polygon=geom->toPolygon();
  const auto shell=geodRingMetrics(polygon->getExteriorRing(),earth,vertices);result.perimeter+=shell.second;
  double holes=0;
  for(int i=0;i<polygon->getNumInteriorRings();i++){
   const auto hole=geodRingMetrics(polygon->getInteriorRing(i),earth,vertices);holes+=hole.first;result.perimeter+=hole.second;
  }
  result.area+=std::max(0.0,shell.first-holes);return;
 }
 default:
  if(OGR_GT_IsSubClassOf(wkbFlatten(geom->getGeometryType()),wkbGeometryCollection)){
   const auto* collection=geom->toGeometryCollection();
   for(int i=0;i<collection->getNumGeometries();i++)measureGeodesic(collection->getGeometryRef(i),earth,vertices,result);
   return;
  }
  throw std::runtime_error("measurement supports only point, line and polygon geometries");
 }
}

// Non-fast-spatial-filter GDB layers need a ONE-TIME spatial envelope index.
// This is a READ-ONLY sidecar, optionally persisted under ZERO_CACHE_DIR.
// Never silently truncate source features or replace true cadastral geometry.
struct IndexEntry{
 int64_t fid;
 double minX,minY,maxX,maxY;
};
static_assert(sizeof(IndexEntry)==40,"GW tile index file format requires packed 40-byte records");
struct IndexSet{
 uint64_t signature=0;
 std::vector<IndexEntry> entries;
};
static uint64_t stableHash(const std::string& text){
 uint64_t h=14695981039346656037ull;
 for(unsigned char c:text){h^=c;h*=1099511628211ull;}
 return h;
}
static uint64_t sourceStamp(const std::string& path,const std::string& layer){
 namespace fs=std::filesystem;
 uint64_t result=stableHash(path+"\n"+layer);
 try{
  const auto p=fs::u8path(path);
  auto entry=[&](const fs::path& file){
   if(!fs::is_regular_file(file))return;
   const auto time=fs::last_write_time(file).time_since_epoch().count();
   const auto len=fs::file_size(file);
   result^=stableHash(file.filename().u8string()+":"+
                       std::to_string(time)+":"+std::to_string(len));
  };
  if(fs::is_directory(p)){
   for(const auto& child:fs::directory_iterator(p))entry(child.path());
  }else entry(p);
 }catch(const fs::filesystem_error& e){
  throw std::runtime_error(std::string("cannot validate GDB index freshness: ")+e.what());
 }
 return result;
}
static std::filesystem::path indexFile(const std::string& path,const std::string& layer){
 const char* cache=std::getenv("GW_GIS_INDEX_DIR");
 if(!cache||!*cache)return {};
 std::ostringstream name;name<<std::hex<<stableHash(path+"\n"+layer)<<".gwi";
 return std::filesystem::u8path(cache)/name.str();
}
static bool readIndex(const std::filesystem::path& p,IndexSet& out,uint64_t signature){
 if(p.empty()||!std::filesystem::is_regular_file(p))return false;
 std::ifstream in(p,std::ios::binary);
 if(!in)return false;
 char magic[8]{};
 uint64_t stored=0,count=0;
 if(!in.read(magic,8)||std::string(magic,8)!="GWI0001!"||
    !in.read(reinterpret_cast<char*>(&stored),8)||
    !in.read(reinterpret_cast<char*>(&count),8)||
    stored!=signature||count>100000000ull)return false;
 if(std::filesystem::file_size(p)!=24+count*sizeof(IndexEntry))return false;
 std::vector<IndexEntry> rows(static_cast<size_t>(count));
 if(count&&!in.read(reinterpret_cast<char*>(rows.data()),count*sizeof(IndexEntry)))return false;
 out.signature=signature;
 out.entries=std::move(rows);
 return true;
}
static bool writeIndex(const std::filesystem::path& path,const IndexSet& index){
  if(path.empty())return false; // no ZERO cache scope: memory index only
 namespace fs=std::filesystem;
 try{
  fs::create_directories(path.parent_path());
  const fs::path tmp=path.string()+".tmp";
  {
   std::ofstream out(tmp,std::ios::binary|std::ios::trunc);
   if(!out)throw std::runtime_error("index cache could not be opened");
   out.write("GWI0001!",8);
   out.write(reinterpret_cast<const char*>(&index.signature),8);
   const uint64_t n=index.entries.size();
   out.write(reinterpret_cast<const char*>(&n),8);
   if(n)out.write(reinterpret_cast<const char*>(index.entries.data()),n*sizeof(IndexEntry));
   if(!out)throw std::runtime_error("index cache file write failed");
  }
  if(fs::exists(path))fs::remove(path);
   fs::rename(tmp,path);
   return true;
  }catch(const std::exception& e){
   // A complete in-memory index is useful but MUST NOT be reported durable.
   CPLError(CE_Warning,CPLE_AppDefined,"Index disk cache not saved: %s",e.what());
   return false;
  }
 }


 // Checkpoint segment wire format (v2, does not alter legacy GWI0001 final index):
 // 8 bytes magic, five uint64 fields: source signature, scanned-to, row count,
 // last scanned source FID bits, and FNV checksum; followed by <=25k 40-byte rows.
 // The source and source-FID order must be unchanged on restart.
 static constexpr uint64_t CHECKPOINT_STEP=25000;
 struct Checkpoint{
  uint64_t scanned=0,segments=0;
  int64_t lastFid=-1;
  std::vector<IndexEntry> entries;
 };
 static std::filesystem::path segmentFile(const std::filesystem::path& base,uint64_t number){
  if(base.empty())return {};
  std::ostringstream path;
  path<<base.string()<<".seg."<<std::setw(6)<<std::setfill('0')<<number;
  return std::filesystem::u8path(path.str());
 }
 static uint64_t checkpointHash(uint64_t signature,uint64_t scanned,uint64_t size,
                                int64_t lastFid,const std::vector<IndexEntry>& data){
  uint64_t h=14695981039346656037ull;
  const auto feed=[&](const void* input,size_t count) {
   const auto* bytes=static_cast<const unsigned char*>(input);
   for(size_t i=0;i<count;++i){h^=bytes[i];h*=1099511628211ull;}
  };
  feed(&signature,8);feed(&scanned,8);feed(&size,8);feed(&lastFid,8);
  if(!data.empty())feed(data.data(),data.size()*sizeof(IndexEntry));
  return h;
 }
 static bool checkpointRead(const std::filesystem::path& file,uint64_t signature,
                            uint64_t previous,uint64_t& scanned,int64_t& last,
                            std::vector<IndexEntry>& rows){
  namespace fs=std::filesystem;
  if(file.empty()||!fs::is_regular_file(file))return false;
  std::ifstream in(file,std::ios::binary);
  if(!in)return false;
  char magic[8]{};uint64_t stored=0,end=0,n=0,hash=0;int64_t fid=-1;
  if(!in.read(magic,8)||B(magic,8)!="GWC0002!"||
     !in.read(reinterpret_cast<char*>(&stored),8)||
     !in.read(reinterpret_cast<char*>(&end),8)||
     !in.read(reinterpret_cast<char*>(&n),8)||
     !in.read(reinterpret_cast<char*>(&fid),8)||
     !in.read(reinterpret_cast<char*>(&hash),8)||
     stored!=signature||end<=previous||end-previous>CHECKPOINT_STEP||
     n>CHECKPOINT_STEP||fs::file_size(file)!=48+n*sizeof(IndexEntry))return false;
  std::vector<IndexEntry> chunk(static_cast<size_t>(n));
  if(n&&!in.read(reinterpret_cast<char*>(chunk.data()),n*sizeof(IndexEntry)))return false;
  if(hash!=checkpointHash(signature,end,n,fid,chunk))return false;
  rows.insert(rows.end(),chunk.begin(),chunk.end());
  scanned=end;last=fid;
  return true;
 }
 static Checkpoint checkpointLoad(const std::filesystem::path& base,uint64_t signature){
  Checkpoint result;
  if(base.empty())return result;
  // Hard cap prevents a crafted directory from triggering unbounded iteration.
  for(uint64_t i=0;i<4001;++i){
   const auto file=segmentFile(base,i);
   uint64_t next=result.scanned;int64_t last=result.lastFid;
   if(!checkpointRead(file,signature,result.scanned,next,last,result.entries))break;
   result.scanned=next;result.lastFid=last;++result.segments;
  }
  return result;
 }
 static void checkpointWrite(const std::filesystem::path& base,uint64_t number,
                             uint64_t signature,uint64_t scanned,int64_t lastFid,
                             const std::vector<IndexEntry>& batch){
  namespace fs=std::filesystem;
  if(base.empty())return; // no durable data-root provided
  if(batch.size()>CHECKPOINT_STEP)throw std::runtime_error("INDEX_CHECKPOINT_SIZE_INVALID");
  const auto file=segmentFile(base,number),tmp=fs::u8path(file.string()+".tmp");
  fs::create_directories(file.parent_path());
  {
   std::ofstream out(tmp,std::ios::binary|std::ios::trunc);
   if(!out)throw std::runtime_error("INDEX_CHECKPOINT_OPEN_FAILED");
   const uint64_t n=batch.size(),hash=checkpointHash(signature,scanned,n,lastFid,batch);
   out.write("GWC0002!",8);
   out.write(reinterpret_cast<const char*>(&signature),8);
   out.write(reinterpret_cast<const char*>(&scanned),8);
   out.write(reinterpret_cast<const char*>(&n),8);
   out.write(reinterpret_cast<const char*>(&lastFid),8);
   out.write(reinterpret_cast<const char*>(&hash),8);
   if(n)out.write(reinterpret_cast<const char*>(batch.data()),n*sizeof(IndexEntry));
   out.flush();
   if(!out)throw std::runtime_error("INDEX_CHECKPOINT_WRITE_FAILED");
  }
  std::error_code ignored;
  if(fs::exists(file))fs::remove(file,ignored);
  fs::rename(tmp,file);
 }
 static void checkpointClear(const std::filesystem::path& base){
  if(base.empty())return;
  for(uint64_t i=0;i<4001;++i){
   const auto file=segmentFile(base,i);
   std::error_code ignored;
   if(!std::filesystem::exists(file))break;
   if(!std::filesystem::remove(file,ignored)||ignored)break;
  }
 }


 static bool durableIndexHeader(const std::filesystem::path& file,uint64_t stamp){
  namespace fs=std::filesystem;
  std::error_code ec;
  if(file.empty()||!fs::is_regular_file(file,ec)||ec)return false;
  std::ifstream in(file,std::ios::binary);
  if(!in)return false;
  char magic[8]{};
  uint64_t signature=0,entries=0;
  if(!in.read(magic,8)||B(magic,8)!="GWI0001!"||
     !in.read(reinterpret_cast<char*>(&signature),8)||
     !in.read(reinterpret_cast<char*>(&entries),8)||
     signature!=stamp||entries>100000000ull)return false;
  return fs::file_size(file,ec)==24+entries*sizeof(IndexEntry)&&!ec;
 }

 struct Engine {

 std::map<std::string,IndexSet> indices;
 std::map<std::string,Data> ds;
 GDALDataset* dataset(const std::string& path){
  if(path.empty())throw std::runtime_error("dataset path missing");
  auto it=ds.find(path);if(it!=ds.end())return it->second.get();
  GDALDataset* p=static_cast<GDALDataset*>(GDALOpenEx(
    path.c_str(),GDAL_OF_VECTOR|GDAL_OF_READONLY,nullptr,nullptr,nullptr));
  if(!p)throw std::runtime_error(std::string("GDAL open: ")+CPLGetLastErrorMsg());
  return ds.emplace(path,Data(p)).first->second.get();
 }
 OGRLayer* layer(const J& req){
  auto* l=dataset(req.GetString("path"))->GetLayerByName(req.GetString("layer").c_str());
  if(!l)throw std::runtime_error("layer not found");
  return l;
 }
 J list(const J& req){
  auto* d=dataset(req.GetString("path"));J out;out.Add("ok",true);out.Add("driver",d->GetDriverName());
  CPLJSONArray layers;
  for(int i=0;i<d->GetLayerCount();i++){
   auto* l=d->GetLayer(i);if(!l)continue;
   J e;e.Add("name",l->GetName());
   auto g=wkbFlatten(l->GetGeomType());
   int typ=(g==wkbPoint||g==wkbMultiPoint)?1:(g==wkbLineString||g==wkbMultiLineString)?2:
           (g==wkbPolygon||g==wkbMultiPolygon)?3:0;
       const bool spatial=l->GetLayerDefn()->GetGeomFieldCount()>0&&g!=wkbNone;
    if(typ==0&&spatial){
     // A generic geometry column is spatial even when it is empty.
     // Bounded probing identifies the display family without scanning the layer.
     l->ResetReading();
     for(int sample=0;sample<8;sample++){
      std::unique_ptr<OGRFeature> feature(l->GetNextFeature());
      if(!feature)break;
      auto* shape=feature->GetGeometryRef();
      if(shape&&!shape->IsEmpty()){typ=geomType(shape);if(typ)break;}
     }
     l->ResetReading();
     e.Add("geometryUnknown",typ==0);
    }
    e.Add("kind",typ==1?"point":typ==2?"line":(typ==3||spatial)?"polygon":"table");
   auto count=l->GetFeatureCount(FALSE);
   if(count<0)e.AddNull("count");else e.Add("count",double(count));
   const auto* src=l->GetSpatialRef();
   if(src){
    std::unique_ptr<OGRSpatialReference> owned(src->Clone());
    owned->AutoIdentifyEPSG();
    if(const char* code=owned->GetAuthorityCode(nullptr))e.Add("crs",std::string("EPSG:")+code);
    OGREnvelope b;
    bool haveBounds=false;
    if(l->GetExtent(&b,FALSE)==OGRERR_NONE){
     auto wgs=srs(4326);auto ct=transform(src,&wgs);
     double xx[]={b.MinX,b.MinX,b.MaxX,b.MaxX},yy[]={b.MinY,b.MaxY,b.MinY,b.MaxY};
     if(ct&&ct->Transform(4,xx,yy)){
      const double loX=*std::min_element(xx,xx+4),hiX=*std::max_element(xx,xx+4);
      const double loY=*std::min_element(yy,yy+4),hiY=*std::max_element(yy,yy+4);
      if(std::isfinite(loX)&&std::isfinite(hiX)&&std::isfinite(loY)&&
         std::isfinite(hiY)&&loX>=-180&&hiX<=180&&loY>=-85&&hiY<=85&&
         loX<hiX&&loY<hiY){
       CPLJSONArray bounds;
       bounds.Add(loX);bounds.Add(loY);bounds.Add(hiX);bounds.Add(hiY);
       e.Add("bounds",bounds);haveBounds=true;
      }
     }
    }
     if(!haveBounds&&wkbFlatten(l->GetGeomType())!=wkbNone){
     // Some GDB layers have no cheap GetExtent() despite valid geometries.
     // Never perform a full table scan in a metadata request. A single
     // existing feature gives a navigation hint, NOT full layer bounds.
     Feat first(l->GetFeature(1));
     if(!first||!first->GetGeometryRef()){
      l->ResetReading();
      for(int attempt=0;attempt<12;++attempt){
       first.reset(l->GetNextFeature());
       if(!first)break;
       if(first->GetGeometryRef()&&!first->GetGeometryRef()->IsEmpty())break;
      }
     }
     if(first&&first->GetGeometryRef()&&!first->GetGeometryRef()->IsEmpty()){
      OGREnvelope sample;
      first->GetGeometryRef()->getEnvelope(&sample);
      double xx=(sample.MinX+sample.MaxX)*.5;
      double yy=(sample.MinY+sample.MaxY)*.5;
      auto wgs=srs(4326);auto ct=transform(src,&wgs);
      if(ct&&ct->Transform(1,&xx,&yy)){
       CPLJSONArray point;point.Add(xx);point.Add(yy);
       e.Add("sampleCenter",point);
       e.Add("extentMode","sample_only");
      }
     }
    }
   }
   layers.Add(e);
  }
  out.Add("layers",layers);return out;
 }
 J feature(const J& req){
  auto* l=layer(req);
  auto fid=req.GetLong("fid",-1);
  if(fid<0)throw std::runtime_error("invalid feature FID");
  Feat f(l->GetFeature(fid));if(!f)throw std::runtime_error("feature not found");
  J out,props;out.Add("ok",true);out.Add("id",double(fid));
  for(int i=0;i<f->GetFieldCount();i++){
   std::string key=f->GetDefnRef()->GetFieldDefn(i)->GetNameRef();
   if(!f->IsFieldSetAndNotNull(i)){props.AddNull(key);continue;}
   switch(f->GetFieldDefnRef(i)->GetType()){
   case OFTInteger:props.Add(key,f->GetFieldAsInteger(i));break;
   case OFTReal:props.Add(key,f->GetFieldAsDouble(i));break;
   case OFTInteger64:props.Add(key,std::to_string(f->GetFieldAsInteger64(i)));break;
   default:props.Add(key,f->GetFieldAsString(i));break;
   }
  }
  out.Add("properties",props);
  if(auto* geom=f->GetGeometryRef()){
   auto wgs=srs(4326);auto ct=transform(l->GetSpatialRef(),&wgs);
   if(!ct)throw std::runtime_error("feature CRS transform failed");
   Geom copy(geom->clone());
   if(copy->transform(ct.get())!=OGRERR_NONE)throw std::runtime_error("feature reprojection failed");
   char* text=copy->exportToJson();if(!text)throw std::runtime_error("GeoJSON export failed");
   CPLJSONDocument parsed;bool success=parsed.LoadMemory(text);CPLFree(text);
   if(!success)throw std::runtime_error("invalid GeoJSON geometry");
   out.Add("geometry",parsed.GetRoot());
  }
  return out;
 }
 J featureEnvelopes(const J& req){
  auto* l=layer(req);const CPLJSONArray ids=req.GetArray("fids");
  if(ids.Size()<1||ids.Size()>1000)throw std::runtime_error("FID包络查询每批需为1到1000条");
  auto wgs=srs(4326);auto ct=transform(l->GetSpatialRef(),&wgs);
  if(!ct)throw std::runtime_error("feature CRS transform failed");
  CPLJSONArray rows;int missing=0;
  for(int i=0;i<ids.Size();++i){
   const auto value=ids[i];const auto type=value.GetType();
   if(type!=CPLJSONObject::Type::Integer&&type!=CPLJSONObject::Type::Long&&
      type!=CPLJSONObject::Type::Double)throw std::runtime_error("invalid feature FID");
   const double raw=value.ToDouble(-1);
   if(!std::isfinite(raw)||raw<0||raw>9007199254740991.0||std::floor(raw)!=raw)
    throw std::runtime_error("invalid feature FID");
   const auto fid=static_cast<GIntBig>(raw);
   Feat f(l->GetFeature(fid));if(!f)throw std::runtime_error("feature not found");
   const auto* source=f->GetGeometryRef();
   if(!source||source->IsEmpty()){++missing;continue;}
   Geom copy(source->clone());
   if(copy->transform(ct.get())!=OGRERR_NONE)throw std::runtime_error("feature reprojection failed");
   OGREnvelope env;copy->getEnvelope(&env);
   J row;row.Add("id",raw);row.Add("minX",env.MinX);row.Add("minY",env.MinY);
   row.Add("maxX",env.MaxX);row.Add("maxY",env.MaxY);rows.Add(row);
  }
  J out;out.Add("ok",true);out.Add("features",rows);out.Add("missingGeometry",missing);
  out.Add("crs","EPSG:4326");return out;
 }

 J measureGeometry(const J& req){
  const auto started=std::chrono::steady_clock::now();
  if(req.GetLong("schemaVersion",-1)!=1||
     req.GetString("inputSchema")!="geojson.geometry/2d")
   throw std::runtime_error("unsupported measurement request schema");
  const std::string requestId=req.GetString("requestId");
  const std::string epoch=req.GetString("epoch");
  if(requestId.size()<16||requestId.size()>64||epoch.size()<16||epoch.size()>64)
   throw std::runtime_error("measurement request id or epoch is invalid");
  if(req.GetString("crs")!="EPSG:4326")
   throw std::runtime_error("measurement geometry must use EPSG:4326");
  const auto geometryObject=req.GetObj("geometry");
  if(geometryObject.GetType()!=CPLJSONObject::Type::Object)
   throw std::runtime_error("measurement geometry must be a GeoJSON object");
  Geom geom(OGRGeometryFactory::createFromGeoJson(geometryObject));
  if(!geom)throw std::runtime_error("invalid GeoJSON measurement geometry");
  geod_geodesic earth;geod_init(&earth,6378137.0,1.0/298.257223563);
  GeodesicMeasure result;size_t vertices=0;
  measureGeodesic(geom.get(),earth,vertices,result);
  J out;out.Add("ok",true);out.Add("schemaVersion",1);out.Add("requestId",requestId);
  out.Add("epoch",epoch);out.Add("crs","EPSG:4326");out.Add("ellipsoid","WGS84");
  out.Add("geometryType",geom->getGeometryName());out.Add("vertexCount",int(vertices));
  out.Add("lengthMeters",result.length);out.Add("perimeterMeters",result.perimeter);
  out.Add("areaSquareMeters",result.area);
  const auto elapsed=std::chrono::duration<double,std::milli>(
   std::chrono::steady_clock::now()-started).count();
  out.Add("elapsedMs",elapsed);
  const auto fid=req.GetLong("sourceFid",-1);
  if(fid>=0)out.Add("sourceFid",fid);
  return out;
 }

 J measureFeature(const J& req){
  const auto started=std::chrono::steady_clock::now();
  if(req.GetLong("schemaVersion",-1)!=1||req.GetString("inputSchema")!="source-feature/1")
   throw std::runtime_error("unsupported source-feature measurement schema");
  const std::string requestId=req.GetString("requestId"),epoch=req.GetString("epoch");
  if(requestId.size()<16||requestId.size()>64||epoch.size()<16||epoch.size()>64)
   throw std::runtime_error("measurement request id or epoch is invalid");
  const auto rawFid=req.GetLong("fid",-1);
  if(rawFid<0||rawFid>9007199254740991LL)throw std::runtime_error("invalid source feature FID");
  auto* sourceLayer=layer(req);
  const auto* sourceCrs=sourceLayer->GetSpatialRef();
  if(!sourceCrs)throw std::runtime_error("source CRS is undefined; measurement refused");
  Feat feature(sourceLayer->GetFeature(rawFid));
  if(!feature)throw std::runtime_error("source feature not found");
  const auto* sourceGeometry=feature->GetGeometryRef();
  if(!sourceGeometry||sourceGeometry->IsEmpty())throw std::runtime_error("source feature has no geometry");
  OGRSpatialReference source(*sourceCrs);source.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
  auto wgs=srs(4326);auto ct=transform(&source,&wgs);
  if(!ct)throw std::runtime_error("source CRS cannot be transformed to EPSG:4326");
  Geom geometry(sourceGeometry->clone());
  if(geometry->transform(ct.get())!=OGRERR_NONE)
   throw std::runtime_error("source feature reprojection failed");
  geod_geodesic earth;geod_init(&earth,6378137.0,1.0/298.257223563);
  GeodesicMeasure result;size_t vertices=0;
  measureGeodesic(geometry.get(),earth,vertices,result);
  J out;out.Add("ok",true);out.Add("schemaVersion",1);out.Add("requestId",requestId);
  out.Add("epoch",epoch);out.Add("sourceFid",double(rawFid));out.Add("crs","EPSG:4326");
  out.Add("ellipsoid","WGS84");out.Add("geometryType",geometry->getGeometryName());
  out.Add("vertexCount",int(vertices));out.Add("lengthMeters",result.length);
  out.Add("perimeterMeters",result.perimeter);out.Add("areaSquareMeters",result.area);
  out.Add("geometrySource","original-source-fid");
  const auto elapsed=std::chrono::duration<double,std::milli>(
   std::chrono::steady_clock::now()-started).count();
  out.Add("elapsedMs",elapsed);return out;
 }


  // B07b: read-only metadata and a bounded categorical preview.  No feature
  // geometry, no file writes, and NO full-table category aggregation.
  static bool safeStyleValue(const std::string& v,bool allowEmpty){
   if((!allowEmpty&&v.empty())||v.size()>128||
      !CPLIsUTF8(v.c_str(),int(v.size())))return false;
   for(unsigned char c:v)if(c<32||c==127)return false;
   return true;
  }
  static int categoryField(OGRLayer* l,const std::string& field){
   if(!safeStyleValue(field,false))throw std::runtime_error("STYLE_FIELD_INVALID");
   const int idx=l->GetLayerDefn()->GetFieldIndex(field.c_str());
   if(idx<0||std::string(l->GetLayerDefn()->GetFieldDefn(idx)->GetNameRef())!=field)
    throw std::runtime_error("STYLE_FIELD_NOT_FOUND");
   const auto type=l->GetLayerDefn()->GetFieldDefn(idx)->GetType();
   if(type!=OFTString&&type!=OFTInteger&&type!=OFTInteger64)
    throw std::runtime_error("STYLE_FIELD_TYPE_UNSUPPORTED");
   return idx;
  }
   static int numericField(OGRLayer* layer,const std::string& field){
    if(!safeStyleValue(field,false))throw std::runtime_error("STYLE_FIELD_INVALID");
    const int idx=layer->GetLayerDefn()->GetFieldIndex(field.c_str());
    if(idx<0||std::string(layer->GetLayerDefn()->GetFieldDefn(idx)->GetNameRef())!=field)
     throw std::runtime_error("STYLE_FIELD_NOT_FOUND");
    const auto type=layer->GetLayerDefn()->GetFieldDefn(idx)->GetType();
    if(type!=OFTReal&&type!=OFTInteger&&type!=OFTInteger64)
     throw std::runtime_error("STYLE_NUMERIC_REQUIRED");
    return idx;
   }
   static int labelField(OGRLayer* layer,const std::string& field){
    if(!safeStyleValue(field,false))throw std::runtime_error("LABEL_FIELD_INVALID");
    const int idx=layer->GetLayerDefn()->GetFieldIndex(field.c_str());
    if(idx<0||std::string(layer->GetLayerDefn()->GetFieldDefn(idx)->GetNameRef())!=field)
     throw std::runtime_error("LABEL_FIELD_NOT_FOUND");
    const auto type=layer->GetLayerDefn()->GetFieldDefn(idx)->GetType();
    if(type!=OFTReal&&type!=OFTInteger&&type!=OFTInteger64&&type!=OFTString)
     throw std::runtime_error("LABEL_FIELD_TYPE_UNSUPPORTED");
    return idx;
   }
   J styleNumericProfile(const J& req){
    auto* l=layer(req);const auto field=req.GetString("field");
    const int idx=numericField(l,field);
    struct Reset{OGRLayer* layer;~Reset(){layer->ResetReading();}} clean{l};
    l->SetSpatialFilter(nullptr);l->ResetReading();
    CPLJSONArray values;int checked=0,valid=0;double low=0,high=0;
    for(;checked<2048;){
     Feat feature(l->GetNextFeature());if(!feature)break;++checked;
     if(!feature->IsFieldSetAndNotNull(idx))continue;
     const double v=feature->GetFieldAsDouble(idx);
     if(!std::isfinite(v)||std::abs(v)>1e15)continue;
     if(!valid){low=v;high=v;}else{low=std::min(low,v);high=std::max(high,v);}
     ++valid;
     if(valid%4==1&&values.Size()<512)values.Add(v);
    }
    J out;out.Add("ok",true);out.Add("field",field);
    out.Add("values",values);out.Add("min",low);out.Add("max",high);
    out.Add("sampleOnly",true);out.Add("partial",checked>=2048);
    out.Add("examined",checked);out.Add("valid",valid);
    return out;
   }
   J styleFields(const J& req){
   auto* l=layer(req);
   CPLJSONArray fields;
   auto* def=l->GetLayerDefn();
   int supported=0;
   for(int i=0;i<def->GetFieldCount();++i){
    const auto* f=def->GetFieldDefn(i);
    const auto type=f->GetType();
    if(type!=OFTString&&type!=OFTInteger&&type!=OFTInteger64&&type!=OFTReal)continue;
    const std::string name=f->GetNameRef();
    if(!safeStyleValue(name,false))continue;
    if(supported++>=128)continue;
    J item;item.Add("name",name);
    item.Add("type",type==OFTString?"string":type==OFTReal?"number":"integer");
    fields.Add(item);
   }
   J out;out.Add("ok",true);out.Add("fields",fields);
   out.Add("truncated",supported>128);
   return out;
  }
  J styleProfile(const J& req){
   auto* l=layer(req);
   const std::string field=req.GetString("field");
   const int idx=categoryField(l,field);
   // The worker never calls GetFeatureCount(TRUE).  Read at most 2048 rows.
   struct Reset{OGRLayer* layer;~Reset(){layer->ResetReading();}} clean{l};
   l->SetSpatialFilter(nullptr);l->ResetReading();
   std::map<std::string,int> seen;
   CPLJSONArray items;
   int checked=0;bool partial=false;
   for(;checked<2048;){
    Feat feature(l->GetNextFeature());
    if(!feature)break;
    ++checked;
    if(!feature->IsFieldSetAndNotNull(idx))continue;
    const std::string value=feature->GetFieldAsString(idx);
    if(!safeStyleValue(value,true))continue;
    if(seen.count(value))continue;
    if(seen.size()>=12){partial=true;continue;}
    seen.emplace(value,int(seen.size()));
    items.Add(value);
   }
   // May be more features after the bounded prefix even when categories fit.
   if(checked==2048)partial=true;
   J out;out.Add("ok",true);out.Add("field",field);
   out.Add("values",items);out.Add("examined",checked);
   out.Add("partial",partial);out.Add("sampleOnly",true);
   return out;
  }
 std::string indexKey(const J& req){
  return req.GetString("path")+"\n"+req.GetString("layer");
 }
 IndexSet* loadedIndex(const J& req){
  const auto key=indexKey(req);
  const auto stamp=sourceStamp(req.GetString("path"),req.GetString("layer"));
  auto it=indices.find(key);
  if(it!=indices.end()){
   if(it->second.signature==stamp)return &it->second;
   indices.erase(it);
  }
  IndexSet fresh;
  if(readIndex(indexFile(req.GetString("path"),req.GetString("layer")),
               fresh,stamp)){
   return &(indices.emplace(key,std::move(fresh)).first->second);
  }
  return nullptr;
 }
 J indexStatus(const J& req){
  auto* l=layer(req);
  const bool fast=l->TestCapability(OLCFastSpatialFilter)!=0;
  auto* existing=loadedIndex(req);
  J out;out.Add("ok",true);out.Add("fastSpatialFilter",fast);
  out.Add("ready",fast||existing!=nullptr);
  out.Add("indexedFeatures",existing?double(existing->entries.size()):0.0);
  out.Add("sourceCount",double(l->GetFeatureCount(FALSE)));
   const auto cache=indexFile(req.GetString("path"),req.GetString("layer"));
   out.Add("cacheMode",cache.empty()?"memory":"ZERO-Data disk and memory");
   out.Add("diskPersisted",existing!=nullptr&&durableIndexHeader(cache,sourceStamp(req.GetString("path"),req.GetString("layer"))));
   if(!existing&&!cache.empty()){
    const auto checkpoint=checkpointLoad(cache,sourceStamp(req.GetString("path"),req.GetString("layer")));
    out.Add("resumeAvailable",checkpoint.scanned>0);
    out.Add("checkpointProcessed",double(checkpoint.scanned));
    out.Add("checkpointSegments",double(checkpoint.segments));
   }else{
    out.Add("resumeAvailable",false);
    out.Add("checkpointProcessed",0.0);
    out.Add("checkpointSegments",0.0);
   }
   return out;
 }

  J buildIndex(const J& req){
   auto* l=layer(req);
   const bool fast=l->TestCapability(OLCFastSpatialFilter)!=0;
   const auto base=indexFile(req.GetString("path"),req.GetString("layer"));
   if(fast&&!req.GetBool("force",false)){
    J out;out.Add("ok",true);out.Add("ready",true);
    out.Add("fastSpatialFilter",true);out.Add("indexedFeatures",0);
    out.Add("diskPersisted",false);return out;
   }
   if(auto* cached=loadedIndex(req)){
    J out;out.Add("ok",true);out.Add("ready",true);
    out.Add("fastSpatialFilter",fast);
    out.Add("indexedFeatures",double(cached->entries.size()));
    bool durable=durableIndexHeader(base,sourceStamp(req.GetString("path"),req.GetString("layer")));
    if(!durable){
     // Repair a previous memory-only result if the ZERO-Data volume is now writable.
     durable=writeIndex(base,*cached);
     if(durable)checkpointClear(base);
    }
    out.Add("cached",true);
    out.Add("diskPersisted",durable);
    out.Add("resumed",false);
    return out;
   }
   const auto stamp=sourceStamp(req.GetString("path"),req.GetString("layer"));
   l->SetSpatialFilter(nullptr);
   l->ResetReading();
   IndexSet rows;rows.signature=stamp;
   const auto count=l->GetFeatureCount(FALSE);
   if(count>=0&&count<=100000000)rows.entries.reserve(size_t(count));
   const auto checkpoint=checkpointLoad(base,stamp);
   rows.entries=checkpoint.entries;
   uint64_t scanned=0,sequence=checkpoint.segments;
   bool resumed=false;
   B resumeMode="none";
   if(checkpoint.scanned>0){
    // OGR iteration order is confirmed by a saved last-FID for any restored cursor.
    const auto verifyLast=[&](OGRFeature* feat){
     return feat&&(checkpoint.lastFid<0||feat->GetFID()==checkpoint.lastFid);
    };
    if(l->TestCapability(OLCFastSetNextByIndex) &&
       l->SetNextByIndex(static_cast<GIntBig>(checkpoint.scanned-1))==OGRERR_NONE){
     Feat last(l->GetNextFeature());
     if(verifyLast(last.get())&&
        l->SetNextByIndex(static_cast<GIntBig>(checkpoint.scanned))==OGRERR_NONE){
      scanned=checkpoint.scanned;resumed=true;resumeMode="native-seek";
     }
    }
    if(!resumed){
     l->ResetReading();
     int64_t last=-1;
     uint64_t passed=0;
     for(;passed<checkpoint.scanned;++passed){
      Feat feature(l->GetNextFeature());
      if(!feature)break;
      last=feature->GetFID();
     }
     if(passed==checkpoint.scanned &&
        (checkpoint.lastFid<0||last==checkpoint.lastFid)){
      scanned=passed;resumed=true;resumeMode="sequential-skip";
     }
    }
    if(!resumed){
     // Source order changed without a detectable path stamp. Rebuild safely.
     l->ResetReading();rows.entries.clear();sequence=0;
    }
   }
   std::vector<IndexEntry> batch;
   batch.reserve(CHECKPOINT_STEP);
   int64_t lastFid=checkpoint.lastFid;
   while(true){
    Feat f(l->GetNextFeature());
    if(!f)break;
    ++scanned;lastFid=f->GetFID();
    if(lastFid>=0&&f->GetGeometryRef()&&!f->GetGeometryRef()->IsEmpty()){
     OGREnvelope b;f->GetGeometryRef()->getEnvelope(&b);
     IndexEntry row{lastFid,b.MinX,b.MinY,b.MaxX,b.MaxY};
     rows.entries.push_back(row);batch.push_back(row);
     if(rows.entries.size()>100000000)
      throw std::runtime_error("index safety budget exceeded, source unchanged");
    }
    if(scanned%CHECKPOINT_STEP==0){
     // Checkpoint ALL scanned records, including null and invalid geometry.
     checkpointWrite(base,sequence++,stamp,scanned,lastFid,batch);
     batch.clear();
     J progress;progress.Add("event","index_progress");
     progress.Add("processed",double(scanned));
     progress.Add("total",double(count));
     progress.Add("percent",count>0?std::min(99,int(double(scanned)*100/count)):0);
     progress.Add("checkpointed",!base.empty());
     progress.Add("resumed",resumed);
     std::cout<<progress.Format(J::PrettyFormat::Plain)<<'\n'<<std::flush;
    }
   }
   if(!batch.empty()||scanned%CHECKPOINT_STEP!=0){
    checkpointWrite(base,sequence++,stamp,scanned,lastFid,batch);
   }
   if(sourceStamp(req.GetString("path"),req.GetString("layer"))!=stamp)
    throw std::runtime_error("GDB changed during index construction; please retry");
   std::sort(rows.entries.begin(),rows.entries.end(),
             [](const IndexEntry& a,const IndexEntry& b){return a.minX<b.minX;});
   const bool persisted=writeIndex(base,rows);
   if(persisted)checkpointClear(base);
   const auto n=rows.entries.size();
   indices[indexKey(req)]=std::move(rows);
   J out;out.Add("ok",true);out.Add("ready",true);
   out.Add("fastSpatialFilter",fast);out.Add("indexedFeatures",double(n));
   out.Add("cached",false);out.Add("diskPersisted",persisted);
   out.Add("resumed",resumed);out.Add("resumeMode",resumeMode);
   out.Add("resumeFrom",double(checkpoint.scanned));
   out.Add("scanned",double(scanned));
   return out;
  }

 // At low zoom, emit a visibly DIFFERENT density overview instead of
 // 100k raw cadastre polygons in a single MVT. Fine zoom uses every source FID.
 // Overview cells have no authoritative geometry and MUST NOT be edited.
 J overviewTile(const Tile& t,const IndexSet& index,
                OGRCoordinateTransformation* toMerc,
                double sx0,double sy0,double sx1,double sy1){
  constexpr int N=32;
  int cells[N*N]{};
  const double dx=std::max(1e-12,sx1-sx0),dy=std::max(1e-12,sy1-sy0);
  const auto end=std::upper_bound(index.entries.begin(),index.entries.end(),sx1,
      [](double x,const IndexEntry& e){return x<e.minX;});
  int considered=0;
  for(auto it=index.entries.begin();it!=end;++it){
   if(it->maxX<sx0||it->maxY<sy0||it->minY>sy1)continue;
   const double cx=std::clamp((it->minX+it->maxX)*.5,sx0,sx1);
   const double cy=std::clamp((it->minY+it->maxY)*.5,sy0,sy1);
   const int x=std::clamp(int((cx-sx0)/dx*N),0,N-1);
   const int y=std::clamp(int((cy-sy0)/dy*N),0,N-1);
   cells[y*N+x]++;considered++;
  }
  B features,values;
  std::map<int,int> valueIndex;
  int groups=0,represented=0;
  for(int y=0;y<N;++y)for(int x=0;x<N;++x){
   const int count=cells[y*N+x];if(!count)continue;
   double mx=sx0+(x+.5)*dx/N,my=sy0+(y+.5)*dy/N;
   if(!toMerc->Transform(1,&mx,&my))continue;
    const double tileMargin=t.size/64;
    if(mx<t.left-tileMargin||mx>t.left+t.size+tileMargin||
       my<t.top-t.size-tileMargin||my>t.top+tileMargin)continue;
   const auto point=t.convert(mx,my);
   B geom;int px=0,py=0;command(geom,1,1);step(geom,point,px,py);
   auto it=valueIndex.find(count);
   int indexValue=0;
   if(it==valueIndex.end()){
    indexValue=int(valueIndex.size());valueIndex[count]=indexValue;
    B value;un(value,5,uint64_t(count));bytes(values,4,value);
   }else indexValue=it->second;
   B tags;vi(tags,0);vi(tags,uint64_t(indexValue));
   B feature;un(feature,1,uint64_t(y*N+x+1));
   bytes(feature,2,tags);un(feature,3,1);bytes(feature,4,geom);
   bytes(features,2,feature);groups++;represented+=count;
  }
  B layerdata;bytes(layerdata,1,"overview");layerdata+=features;
  bytes(layerdata,3,"count");layerdata+=values;
  un(layerdata,5,EXTENT);un(layerdata,15,2);
  B data;bytes(data,3,layerdata);
  char* base64=CPLBase64Encode(int(data.size()),reinterpret_cast<const GByte*>(data.data()));
  if(!base64)throw std::runtime_error("density overview MVT encoding failed");
  J out;out.Add("ok",true);out.Add("contentBase64",base64);
  out.Add("featureCount",groups);out.Add("representedFeatures",represented);
  out.Add("overview",true);out.Add("skipped",0);
  out.Add("bytes",int(data.size()));out.Add("candidates",considered);
  CPLFree(base64);return out;
 }
 J tile(const J& req){
   auto* l=layer(req);
   // Optional B07b categorical payload: only whitelisted 12 known class
   // values, never an entire GDB row. Keep old tiles byte-compatible.
    const std::string styleField=req.GetString("style_field");
    const std::string numericName=req.GetString("numeric_field");
    const std::string labelName=req.GetString("label_field");
    if(!styleField.empty()&&!numericName.empty())
     throw std::runtime_error("STYLE_SINGLE_FIELD_ONLY");
    const int numberIndex=numericName.empty()?-1:numericField(l,numericName);
     const int textIndex=labelName.empty()?-1:labelField(l,labelName);
     std::vector<int> labelIndices;
     if(textIndex>=0)labelIndices.push_back(textIndex);
     const CPLJSONArray requestedLabels=req.GetArray("label_fields");
     if(requestedLabels.Size()>0){
      if(textIndex<0||requestedLabels.Size()<2||requestedLabels.Size()>3||
         requestedLabels[0].GetType()!=CPLJSONObject::Type::String||
         requestedLabels[0].ToString()!=labelName)
       throw std::runtime_error("LABEL_FIELDS_INVALID");
      std::vector<std::string> names={labelName};
      for(int i=1;i<requestedLabels.Size();++i){
       if(requestedLabels[i].GetType()!=CPLJSONObject::Type::String)
        throw std::runtime_error("LABEL_FIELDS_INVALID");
       const std::string name=requestedLabels[i].ToString();
       if(std::find(names.begin(),names.end(),name)!=names.end())
        throw std::runtime_error("LABEL_FIELDS_INVALID");
       names.push_back(name);
       labelIndices.push_back(labelField(l,name));
      }
     }
     std::map<std::string,int> styleCategories;
    int styleIndex=-1;
   if(!styleField.empty()){
    styleIndex=categoryField(l,styleField);
    const CPLJSONArray items=req.GetArray("style_values");
    if(items.Size()<1||items.Size()>12)throw std::runtime_error("STYLE_CATEGORIES_INVALID");
    for(int i=0;i<items.Size();i++){
     const std::string value=items[i].ToString();
     if(!safeStyleValue(value,true)||styleCategories.count(value))
      throw std::runtime_error("STYLE_CATEGORIES_INVALID");
     styleCategories.emplace(value,i);
    }
   }
   Tile t(req.GetInteger("z",-1),req.GetInteger("x",-1),req.GetInteger("y",-1));
  auto merc=srs(3857);
  auto toSrc=transform(&merc,l->GetSpatialRef()),toMerc=transform(l->GetSpatialRef(),&merc);
  if(!toSrc||!toMerc)throw std::runtime_error("tile reprojection failed");
   IndexSet* index=loadedIndex(req);
   // WebMercator world-scale corners can be invalid in a local source CRS.
   // For zoom <=4, use the full read-only index and clip overview points to
   // the requested tile; detailed zooms retain precise source envelopes.
   if(index&&index->entries.size()>=50000&&t.z<=4){
    double a=std::numeric_limits<double>::infinity();
    double b=std::numeric_limits<double>::infinity();
    double c=-std::numeric_limits<double>::infinity();
    double d=-std::numeric_limits<double>::infinity();
    for(const auto& e:index->entries){
     a=std::min(a,e.minX);b=std::min(b,e.minY);
     c=std::max(c,e.maxX);d=std::max(d,e.maxY);
    }
    return overviewTile(t,*index,toMerc.get(),a,b,c,d);
   }
  const double margin=t.size/64;
  double xmin=t.left-margin,xmax=t.left+t.size+margin;
  double ymin=t.top-t.size-margin,ymax=t.top+margin;
  double xx[]={xmin,xmin,xmax,xmax},yy[]={ymin,ymax,ymin,ymax};
  if(!toSrc->Transform(4,xx,yy))throw std::runtime_error("tile bbox transform failed");
  const double sourceMinX=*std::min_element(xx,xx+4);
  const double sourceMinY=*std::min_element(yy,yy+4);
  const double sourceMaxX=*std::max_element(xx,xx+4);
  const double sourceMaxY=*std::max_element(yy,yy+4);
  const bool fast=l->TestCapability(OLCFastSpatialFilter)!=0;
  
  if(!fast&&!index)
   throw std::runtime_error("NO_SPATIAL_INDEX: this GDB layer needs a one-time read-only index build");
  // Zoomed-out overview is explicitly non-authoritative. Never generate
  // unbounded 1-million-polygon geometry payloads for a world-scale tile.
  if(index&&index->entries.size()>=50000&&t.z<8)
   return overviewTile(t,*index,toMerc.get(),sourceMinX,sourceMinY,sourceMaxX,sourceMaxY);
  bool hybridLod=false;
   B overviewPayload;
   std::vector<int64_t> representativeFids;
   // Low-zoom detail is allowed from z8, but vast city-wide GDB
   // tiles may contain hundreds of thousands of source parcels. Return an
   // explicitly non-authoritative overview for those tiles rather than
   // stalling the native worker or silently truncating authoritative FIDs.
   if(index&&index->entries.size()>=50000&&t.z>=8&&t.z<15){
    const size_t candidateLimit=(t.z<=10?3500u:(t.z<=12?6000u:10000u));
    const auto end=std::upper_bound(index->entries.begin(),index->entries.end(),sourceMaxX,
      [](double x,const IndexEntry& row){return x<row.minX;});
    size_t visible=0;
    for(auto it=index->entries.begin();it!=end;++it){
     if(it->maxX<sourceMinX||it->maxY<sourceMinY||it->minY>sourceMaxY)continue;
     if(++visible>candidateLimit){hybridLod=true;break;}
    }
   }
   if(hybridLod){
    const auto end=std::upper_bound(index->entries.begin(),index->entries.end(),sourceMaxX,
      [](double x,const IndexEntry& row){return x<row.minX;});
    std::vector<const IndexEntry*> entries;
    for(auto it=index->entries.begin();it!=end;++it)
     if(it->maxX>=sourceMinX&&it->maxY>=sourceMinY&&it->minY<=sourceMaxY)
      entries.push_back(&*it);
    const size_t sampleCount=std::min(t.z<=10?600u:1000u,unsigned(entries.size()));
    const double sx=std::max(1e-12,sourceMaxX-sourceMinX);
    const double sy=std::max(1e-12,sourceMaxY-sourceMinY);
    const auto score=[&](const IndexEntry* e){
     return std::max((e->maxX-e->minX)/sx,(e->maxY-e->minY)/sy);
    };
    std::partial_sort(entries.begin(),entries.begin()+sampleCount,entries.end(),
      [&](const IndexEntry* a,const IndexEntry* b){
       const double x=score(a),y=score(b);return x==y?a->fid<b->fid:x>y;
      });
    representativeFids.reserve(sampleCount);
    for(size_t i=0;i<sampleCount;++i)representativeFids.push_back(entries[i]->fid);
    const J overview=overviewTile(t,*index,toMerc.get(),
      sourceMinX,sourceMinY,sourceMaxX,sourceMaxY);
    const B b64=overview.GetString("contentBase64");
    std::vector<GByte> decoded(b64.begin(),b64.end());decoded.push_back(0);
    const int n=CPLBase64DecodeInPlace(decoded.data());
    if(n<=0)throw std::runtime_error("overview MVT decoding failed");
    overviewPayload.assign(reinterpret_cast<const char*>(decoded.data()),size_t(n));
   }
   struct FilterReset{OGRLayer* l;~FilterReset(){l->SetSpatialFilter(nullptr);}} clean{l};
  if(fast&&!index){
   l->SetSpatialFilterRect(sourceMinX,sourceMinY,sourceMaxX,sourceMaxY);
   l->ResetReading();
  }else l->SetSpatialFilter(nullptr);
  OGRLinearRing r;
  r.addPoint(xmin,ymin);r.addPoint(xmax,ymin);r.addPoint(xmax,ymax);
  r.addPoint(xmin,ymax);r.addPoint(xmin,ymin);
  OGRPolygon tileClip;tileClip.addRing(&r);
   B records;int count=0,skipped=0,candidates=0;
   // A fixed small list of category values plus only the numeric and label
   // fields explicitly selected by the user; no full OGR attributes embedded.
   B tileValues;
    int labelFeatureCount=0;
   std::map<std::string,int> labelValueIndex;
   int nextValue=int(styleCategories.size());
   if(styleIndex>=0){
    std::vector<std::string> ordered(styleCategories.size());
    for(const auto& c:styleCategories)ordered[size_t(c.second)]=c.first;
    for(const auto& value:ordered){B proto;bytes(proto,1,value);bytes(tileValues,4,proto);}
   }
   auto doubleValue=[&](double d){
    B proto;tag(proto,3,1);
    uint64_t bits=0;std::memcpy(&bits,&d,sizeof(bits));
    for(int i=0;i<8;++i)proto.push_back(char((bits>>(i*8))&255));
    return proto;
   };
   auto accept=[&](Feat f){
   if(!f)return;
   ++candidates;
   auto* g=f->GetGeometryRef();
   if(!g||g->IsEmpty()||f->GetFID()<0){++skipped;return;}
   Geom geom(g->clone());
   if(geom->transform(toMerc.get())!=OGRERR_NONE){++skipped;return;}
   OGREnvelope bounds;geom->getEnvelope(&bounds);
   if(bounds.MaxX<xmin||bounds.MinX>xmax||bounds.MaxY<ymin||bounds.MinY>ymax)return;
   if(bounds.MinX<xmin||bounds.MaxX>xmax||bounds.MinY<ymin||bounds.MaxY>ymax){
    Geom c(geom->Intersection(&tileClip));
    if(!c||c->IsEmpty()){++skipped;return;}
    geom=std::move(c);
   }
   if(geom->getDimension()>0){
    Geom simple(geom->SimplifyPreserveTopology(t.size/EXTENT*.65));
    if(simple&&!simple->IsEmpty())geom=std::move(simple);
   }
   auto type=geomType(geom.get());if(!type){++skipped;return;}
   B commands;int px=0,py=0;encodeGeom(commands,geom.get(),t,px,py);
   if(commands.empty()){++skipped;return;}
     B record;un(record,1,uint64_t(f->GetFID()));
     B featureTags;
     if(styleIndex>=0&&f->IsFieldSetAndNotNull(styleIndex)){
      const std::string value=f->GetFieldAsString(styleIndex);
      const auto it=styleCategories.find(value);
      if(it!=styleCategories.end()){
       vi(featureTags,0);vi(featureTags,uint64_t(it->second));
      }
     }
     if(numberIndex>=0&&f->IsFieldSetAndNotNull(numberIndex)){
      const double value=f->GetFieldAsDouble(numberIndex);
      if(std::isfinite(value)&&std::abs(value)<=1e15){
       vi(featureTags,0);vi(featureTags,uint64_t(nextValue++));
       bytes(tileValues,4,doubleValue(value));
      }
     }
      if(!labelIndices.empty()&&labelFeatureCount<512){
       bool hasLabel=false;
       for(size_t i=0;i<labelIndices.size();++i){
        const int index=labelIndices[i];
        if(!f->IsFieldSetAndNotNull(index))continue;
        const std::string value=f->GetFieldAsString(index);
        if(value.empty()||value.size()>96||!CPLIsUTF8(value.c_str(),int(value.size())))continue;
        bool valid=true;for(unsigned char c:value)if(c<32||c==127){valid=false;break;}
        if(!valid)continue;
        auto it=labelValueIndex.find(value);
        if(it==labelValueIndex.end()){
         const int idx=nextValue++;
         labelValueIndex[value]=idx;
         B proto;bytes(proto,1,value);bytes(tileValues,4,proto);
         it=labelValueIndex.find(value);
        }
        const size_t key=(styleIndex>=0?1u:0u)+(numberIndex>=0?1u:0u)+i;
        vi(featureTags,uint64_t(key));
        vi(featureTags,uint64_t(it->second));
        hasLabel=true;
       }
       if(hasLabel)++labelFeatureCount;
      }
     if(!featureTags.empty())bytes(record,2,featureTags);
     un(record,3,type);bytes(record,4,commands);
   if(hybridLod&&records.size()+record.size()>1200u*1024u){++skipped;return;}
    bytes(records,2,record);
   count++;
   if(records.size()+tileValues.size()>8u*1024u*1024u-4096u)
    throw std::runtime_error("tile exceeds 8MiB; zoom in, no data silently truncated");
  };
  if(hybridLod){
    for(auto fid:representativeFids)accept(Feat(l->GetFeature(fid)));
   }else if(index){
    // Select by source CRS bounds in memory, then random-read ORIGINAL FIDs.
   // This entirely avoids O(N) GDB scans for each tile lacking a spatial index.
   const auto end=std::upper_bound(index->entries.begin(),index->entries.end(),sourceMaxX,
       [](double x,const IndexEntry& e){return x<e.minX;});
   for(auto it=index->entries.begin();it!=end;++it){
    if(it->maxX<sourceMinX||it->maxY<sourceMinY||it->minY>sourceMaxY)continue;
    accept(Feat(l->GetFeature(it->fid)));
   }
  }else{
   while(true){
    Feat f(l->GetNextFeature());if(!f)break;
    accept(std::move(f));
   }
  }
   B layerdata;bytes(layerdata,1,"cadastre");layerdata+=records;
    if(styleIndex>=0)bytes(layerdata,3,"__gw_category");
    if(numberIndex>=0)bytes(layerdata,3,"__gw_numeric");
     if(textIndex>=0){
      bytes(layerdata,3,"__gw_label");
      for(size_t i=1;i<labelIndices.size();++i)
       bytes(layerdata,3,"__gw_label_"+std::to_string(i));
     }
     layerdata+=tileValues;
    un(layerdata,5,EXTENT);un(layerdata,15,2);
  B tiledata;bytes(tiledata,3,layerdata);
   if(hybridLod)tiledata+=overviewPayload;
  char* str=CPLBase64Encode(int(tiledata.size()),(const GByte*)tiledata.data());
  if(!str)throw std::runtime_error("tile Base64 conversion failed");
  J out;out.Add("ok",true);out.Add("contentBase64",str);
  out.Add("featureCount",count);out.Add("skipped",skipped);
   out.Add("lodPartial",hybridLod);out.Add("sampledBoundaryCount",hybridLod?count:0);out.Add("bytes",int(tiledata.size()));out.Add("candidates",candidates);
  CPLFree(str);return out;
 }
 J request(const J& req){
  auto cmd=req.GetString("cmd");
  if(cmd=="health"){
   J o;o.Add("ok",true);o.Add("engine","C++ GDAL/OGR");o.Add("gdal",GDALVersionInfo("RELEASE_NAME"));
   o.Add("cachedDatasets",int(ds.size()));return o;
  }
  if(cmd=="layers")return list(req);
  if(cmd=="index_status")return indexStatus(req);
  if(cmd=="index_build")return buildIndex(req);
   if(cmd=="feature")return feature(req);
   if(cmd=="feature_envelopes")return featureEnvelopes(req);
   if(cmd=="measure_geometry")return measureGeometry(req);
   if(cmd=="measure_feature")return measureFeature(req);
   if(cmd=="style_fields")return styleFields(req);
    if(cmd=="style_profile")return styleProfile(req);
    if(cmd=="style_numeric_profile")return styleNumericProfile(req);
    if(cmd=="tile")return tile(req);
  throw std::runtime_error("unsupported GIS Core command");
 }
};
int main(){
#ifdef _WIN32
 _setmode(_fileno(stdin),_O_BINARY);
 _setmode(_fileno(stdout),_O_BINARY);
#endif
 CPLSetConfigOption("PROJ_NETWORK","OFF");
 GDALAllRegister();
 Engine engine;std::string line;
 while(std::getline(std::cin,line)){
  try{
   CPLJSONDocument doc;
   if(!doc.LoadMemory(line))throw std::runtime_error("invalid request JSON");
   std::cout<<engine.request(doc.GetRoot()).Format(J::PrettyFormat::Plain)<<'\n';
  }catch(const std::exception& e){
   J err;err.Add("ok",false);err.Add("error",e.what());
   std::cout<<err.Format(J::PrettyFormat::Plain)<<'\n';
  }
  std::cout.flush();
 }
 return 0;
}

