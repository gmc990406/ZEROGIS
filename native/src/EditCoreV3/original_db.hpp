// Authenticated database transport, with C++ as the sole edit/geometry authority.
#pragma once
namespace gwedit {
inline std::string providerRequestId;
inline J providerRPC(const std::string& source,const std::string& operation,const J& data=J()){
 static unsigned long long serial=0;const auto id=std::to_string(++serial);
 J request;request.Add("event","provider_request");request.Add("requestId",providerRequestId);request.Add("callId",id);request.Add("source",source);request.Add("operation",operation);request.Add("data",data);
 std::cout<<json(request)<<std::endl;std::string line;need(bool(std::getline(std::cin,line)),"PROVIDER_DISCONNECTED","原来源传输中断，事务结果需要核查");
 CPLJSONDocument document;need(document.LoadMemory(line),"EDIT_PROTOCOL","来源响应无法解析");auto reply=document.GetRoot();
 need(reply.GetString("event")=="provider_reply"&&reply.GetString("requestId")==providerRequestId&&reply.GetString("callId")==id,"EDIT_PROTOCOL","来源响应标识不匹配");
 need(reply.GetBool("ok"),reply.GetString("code","SOURCE_IO"),reply.GetString("error","原来源操作失败"));return reply["result"];
}

inline std::string ogrDatabaseDefault(std::string expression,const std::string& driver)
{
 if(driver=="SQL Server Original"){
  while(expression.size()>1&&expression.front()=='('&&expression.back()==')')
   expression=expression.substr(1,expression.size()-2);
  if(expression.rfind("N'",0)==0)expression.erase(0,1);
 }
 if(driver=="PostgreSQL Original"&&!expression.empty()){
  if(expression.front()=='\''){
   for(size_t i=1;i<expression.size();++i){
    if(expression[i]!='\'')continue;
    if(i+1<expression.size()&&expression[i+1]=='\''){++i;continue;}
    if(expression.compare(i+1,2,"::")==0)return expression.substr(0,i+1);
    break;
   }
  }else{
   const auto cast=expression.find("::");
   if(cast!=std::string::npos&&cast>0&&expression.substr(0,cast).find_first_not_of("0123456789+-.eE")==std::string::npos)
    return expression.substr(0,cast);
  }
 }
 return expression;
}

class OriginalDBLayer final:public OGRLayer{
 std::string source,name,fidName,geomName;J metadata;OGRFeatureDefn* definition=nullptr;std::unique_ptr<OGRSpatialReference> srs;
 A batch;int batchIndex=0;std::string after;bool eof=false;
 F decode(const J& row){
  if(!row.IsValid()||row.GetType()==J::Type::Null)return feature();
  auto f=feature(OGRFeature::CreateFeature(definition));f->SetFID(fid(row["fid"]));setProperties(f.get(),row["properties"],true);auto g=unhex(row.GetString("wkbHex"));f->SetGeometry(g.get());return f;
 }
 J encode(OGRFeature* f,const int* fields=nullptr,int count=-1,bool geometry=true){
  J data,props;auto all=properties(f);
  if(count<0)props=all;else for(int i=0;i<count;++i){const auto key=f->GetFieldDefnRef(fields[i])->GetNameRef();props.Add(key,all[key]);}
  data.Add("fid",f->GetFID()<0?"":std::to_string(f->GetFID()));data.Add("properties",props);data.Add("geometryChanged",geometry);if(geometry)data.Add("wkbHex",hex(f->GetGeometryRef()));return data;
 }
 protected:
 OGRErr ICreateFeature(OGRFeature* f)override{auto result=providerRPC(source,"insert",encode(f));f->SetFID(fid(result["fid"]));return OGRERR_NONE;}
 OGRErr ISetFeature(OGRFeature* f)override{providerRPC(source,"update",encode(f));return OGRERR_NONE;}
 OGRErr IUpdateFeature(OGRFeature* f,int n,const int* fields,int ng,const int*,bool)override{providerRPC(source,"update",encode(f,fields,n,ng!=0));return OGRERR_NONE;}
 public:
 OriginalDBLayer(const std::string& p,const J& schema):source(p),name(schema.GetString("layer")),fidName(schema.GetString("fidColumn")),geomName(schema.GetString("geometryColumn")),metadata(schema){
  definition=new OGRFeatureDefn(name.c_str());definition->Reference();
  for(const auto& item:schema.GetArray("schema")){
   OGRFieldType type=OFTString;const auto kind=item.GetString("type");if(kind=="Integer")type=OFTInteger;else if(kind=="Integer64")type=OFTInteger64;else if(kind=="Real")type=OFTReal;else if(kind=="Date")type=OFTDate;else if(kind=="DateTime")type=OFTDateTime;else if(kind=="Time")type=OFTTime;else if(kind=="Binary")type=OFTBinary;
   OGRFieldDefn field(item.GetString("name").c_str(),type);field.SetNullable(item.GetBool("nullable",true));field.SetWidth(item.GetInteger("width"));field.SetPrecision(item.GetInteger("precision"));if(item.GetString("subtype")=="Boolean")field.SetSubType(OFSTBoolean);else if(item.GetString("subtype")=="Int16")field.SetSubType(OFSTInt16);else if(item.GetString("subtype")=="Float32")field.SetSubType(OFSTFloat32);if(item.GetBool("generated"))field.SetGenerated(true);
   const auto value=ogrDatabaseDefault(item.GetString("default"),schema.GetString("driver"));
   if(!value.empty())field.SetDefault(value.c_str());
   definition->AddFieldDefn(&field);
  }
  definition->SetGeomType(static_cast<OGRwkbGeometryType>(schema.GetInteger("geometryType",wkbNone)));
  if(!schema.GetString("crs").empty()){srs=std::make_unique<OGRSpatialReference>(crs(schema.GetString("crs")));if(definition->GetGeomFieldCount())definition->GetGeomFieldDefn(0)->SetSpatialRef(srs.get());}
  SetDescription(name.c_str());
 }
 ~OriginalDBLayer()override{definition->Release();}
 const J& sourceMetadata()const{return metadata;}
 const OGRFeatureDefn* GetLayerDefn()const override{return definition;}
 const OGRSpatialReference* GetSpatialRef()const override{return srs.get();}
 const char* GetFIDColumn()const override{return fidName.c_str();}
 const char* GetGeometryColumn()const override{return geomName.c_str();}
 void ResetReading()override{batch=A();batchIndex=0;after="";eof=false;}
 OGRFeature* GetFeature(GIntBig key)override{J data;data.Add("fid",std::to_string(key));return decode(providerRPC(source,"get",data)["row"]).release();}
 OGRFeature* GetNextFeature()override{
  while(true){
   if(batchIndex>=batch.Size()){
    if(eof)return nullptr;J data;data.Add("after",after);data.Add("limit",128);auto reply=providerRPC(source,"scan",data);batch=reply.GetArray("rows");batchIndex=0;eof=!reply.GetBool("hasMore");if(batch.Size()==0)return nullptr;
   }
   auto r=batch[batchIndex++];after=r.GetString("fid");auto f=decode(r);
   if(f&&(!m_poFilterGeom||FilterGeometry(f->GetGeometryRef()))&&(!m_poAttrQuery||m_poAttrQuery->Evaluate(f.get())))return f.release();
  }
 }
 GIntBig GetFeatureCount(int force=TRUE)override{if(m_poAttrQuery||m_poFilterGeom)return OGRLayer::GetFeatureCount(force);return providerRPC(source,"count").GetLong("count");}
 int TestCapability(const char* cap)const override{
  if(EQUAL(cap,OLCRandomRead))return !fidName.empty();
  if(EQUAL(cap,OLCRandomWrite))return metadata.GetBool("canUpdate");
  if(EQUAL(cap,OLCSequentialWrite))return metadata.GetBool("canInsert");
  if(EQUAL(cap,OLCDeleteFeature))return metadata.GetBool("canDelete");
  if(EQUAL(cap,OLCTransactions))return true;return false;
 }
 OGRErr DeleteFeature(GIntBig key)override{J data;data.Add("fid",std::to_string(key));providerRPC(source,"delete",data);return OGRERR_NONE;}
};
class OriginalDBDataset final:public GDALDataset{
 std::string source;GDALDriver driver;std::unique_ptr<OriginalDBLayer> value;
 public:
 OriginalDBDataset(const std::string& path):source(path){
  auto metadata=providerRPC(source,"schema");driver.SetDescription(metadata.GetString("driver","OriginalDatabase").c_str());poDriver=&driver;eAccess=GA_Update;
  value=std::make_unique<OriginalDBLayer>(path,metadata);
 }
 int GetLayerCount()const override{return 1;}
 OGRLayer* GetLayer(int index)const override{return index==0?value.get():nullptr;}
 OGRLayer* GetLayerByName(const char* name)override{return name&&EQUAL(name,value->GetName())?value.get():nullptr;}
 OGRErr StartTransaction(int)override{providerRPC(source,"begin");return OGRERR_NONE;}
 OGRErr CommitTransaction()override{providerRPC(source,"commit");return OGRERR_NONE;}
 OGRErr RollbackTransaction()override{providerRPC(source,"rollback");return OGRERR_NONE;}
 int TestCapability(const char* cap)const override{return EQUAL(cap,ODsCTransactions);}
};
inline bool installOriginalDB(){externalSourceOpen=[](const J& req,bool)->GDALDataset*{return new OriginalDBDataset(req.GetString("path"));};return true;}
inline const bool originalDBInstalled=installOriginalDB();
}
