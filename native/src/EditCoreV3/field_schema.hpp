#pragma once

namespace gweditcore {

inline A fieldActions(OGRLayer* layer, const std::string& driver)
{
 A actions;
 if (!layer || !(stageDriver(driver) || driver == "GPKG" || driver == "SQLite")) return actions;
 // Empty GeoJSON has no feature properties in which to store a field name.
 if (layer->TestCapability(OLCCreateField) && (driver != "GeoJSON" || layer->GetFeatureCount(FALSE) != 0)) actions.Add("add");
 if (layer->TestCapability(OLCAlterFieldDefn)) actions.Add("rename");
 if (layer->TestCapability(OLCAlterFieldDefn) && driver=="ESRI Shapefile") actions.Add("widen");
 if (layer->TestCapability(OLCDeleteField)) actions.Add("delete");
 return actions;
}

inline A fieldTypes(const std::string& driver)
{
 A result;
 result.Add("String");
 if (driver == "CSV" || driver == "GeoJSON") return result;
 if (driver != "Oracle Original") result.Add("Integer");
 if (driver != "MapInfo File" && driver != "OpenFileGDB" && driver != "ArcSDE Original") result.Add("Integer64");
 result.Add("Real");
 if (driver != "Oracle Original" && driver != "ArcSDE Original" && driver != "OpenFileGDB") result.Add("Date");
 if (driver != "ESRI Shapefile") result.Add("DateTime");
 return result;
}

inline bool hasFieldOption(const A& options, const std::string& option)
{
 for (const auto& value : options) if (value.ToString() == option) return true;
 return false;
}

inline J fieldOptions(const std::string& driver)
{
 J options;
 const bool textWidth=driver!="CSV"&&driver!="GeoJSON";
 const bool constraints=driver=="GPKG"||driver=="SQLite"||driver=="PostgreSQL Original"||driver=="SQL Server Original";
 options.Add("textWidth",textWidth?(driver=="ESRI Shapefile"||driver=="MapInfo File"?254:255):0);
 options.Add("numericPrecision",driver=="ESRI Shapefile"?15:0);
 options.Add("defaultValue",constraints);
 options.Add("nullable",constraints);
 return options;
}

inline std::string fieldDefaultValue(const J& supplied,const std::string& type,int width)
{
 need(supplied.GetType()==J::Type::String,"FIELD_DEFAULT_INVALID","默认值需要填写具体值");
 const auto value=supplied.ToString();
 if(type=="String"){
  need(value.size()<=1024&&std::none_of(value.begin(),value.end(),[](unsigned char ch){return ch<32;})&&
       (!width||CPLStrlenUTF8(value.c_str())<=width),"FIELD_DEFAULT_INVALID","默认文本超过字段长度或含无效字符");
  return value;
 }
 need(type=="Integer"||type=="Integer64"||type=="Real","FIELD_DEFAULT_INVALID","当前类型暂无原来源默认值写入");
 try{
  size_t consumed=0;
  if(type=="Real"){
   need(std::all_of(value.begin(),value.end(),[](char ch){return (ch>='0'&&ch<='9')||ch=='.'||ch=='+'||ch=='-'||ch=='e'||ch=='E';}),
        "FIELD_DEFAULT_INVALID","默认值需要是有限数字");
   const auto number=std::stod(value,&consumed);
   need(std::isfinite(number),"FIELD_DEFAULT_INVALID","默认值需要是有限数字");
  }else{
   const auto number=std::stoll(value,&consumed);
   need(type!="Integer"||(number>=INT32_MIN&&number<=INT32_MAX),"FIELD_DEFAULT_INVALID","默认整数超出字段范围");
   need(consumed==value.size(),"FIELD_DEFAULT_INVALID","默认整数格式无效");
   return std::to_string(number);
  }
  need(consumed==value.size(),"FIELD_DEFAULT_INVALID","默认数字格式无效");
 }catch(const Failure&){throw;}catch(const std::exception&){throw Failure("FIELD_DEFAULT_INVALID","默认数字格式无效或超出范围");}
 return value;
}

inline J validateFieldChange(const J& info, const J& change)
{
 const auto op = change.GetString("action"), oldName = change.GetString("field"), name = change.GetString("name");
 const auto driver = info.GetString("driver");
 need(hasFieldOption(info.GetArray("fieldActions"), op), "FIELD_DDL_UNSUPPORTED", "当前来源未开放该字段结构操作");
 const auto fields = info.GetArray("schema");
 J existing = nil();
 for (const auto& field : fields) if (field.GetString("name") == oldName) existing = field;
 if (op != "add") {
  need(existing.IsValid() && !existing.GetBool("readonly") && !existing.GetBool("primary") &&
       !existing.GetBool("generated") && existing.GetString("name") != info.GetString("fidColumn") &&
       !(driver=="GeoJSON"&&EQUAL(oldName.c_str(),"id")),
       "FIELD_READONLY", "标识、系统或受保护字段不可修改");
  if (op == "delete") {
   const bool textWithImplicitEmpty=existing.GetString("type")=="String"&&(driver=="CSV"||driver=="MapInfo File");
   need(!existing.GetBool("unique") && (textWithImplicitEmpty||(existing.GetBool("nullable", true) && existing.GetString("default").empty())),
        "FIELD_DEPENDENCY", "存在字段约束或默认值，需先在来源中处理依赖");
  }
 }
 if (op == "add" || op == "rename") {
  const size_t limit = driver == "ESRI Shapefile" ? 10 : driver == "Oracle Original" ? 30 : 63;
  const auto letter = [](unsigned char ch) { return ch >= 128 || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch == '_'; };
  need(!name.empty() && name.size() <= limit && letter(name.front()) &&
       std::all_of(name.begin(), name.end(), [&](unsigned char ch) { return letter(ch) || (ch >= '0' && ch <= '9'); }),
       "FIELD_NAME_INVALID", "字段名应以字母、汉字或下划线开头，且符合当前来源的名称长度限制");
  for (const auto& field : fields)
   need(!EQUAL(field.GetString("name").c_str(), name.c_str()), "FIELD_EXISTS", "已存在同名字段");
  need(!EQUAL(info.GetString("fidColumn").c_str(), name.c_str()) && !EQUAL(info.GetString("geometryColumn").c_str(), name.c_str()),
       "FIELD_EXISTS", "名称与标识字段或几何字段冲突");
  need(!STARTS_WITH_CI(name.c_str(),"_gw_")&&!STARTS_WITH_CI(name.c_str(),"zgw_")&&
       !(driver=="GeoJSON"&&EQUAL(name.c_str(),"id")),"FIELD_NAME_INVALID","字段名称属于来源或项目保留标识");
 }
 J result;
 result.Add("action",op);
 if (op != "add") result.Add("field",oldName);
 if (op == "add" || op == "rename") result.Add("name",name);
 const auto options=fieldOptions(driver);
 if(op=="widen"){
  const int width=change.GetInteger("width");
  need(change["width"].GetType()==J::Type::Integer&&existing.GetString("type")=="String"&&
       existing.GetInteger("width")>0&&width>existing.GetInteger("width")&&width<=options.GetInteger("textWidth"),
       "FIELD_WIDTH_INVALID","已有文本字段只支持加长到来源允许的长度");
  result.Add("width",width);
 }
 if (op == "add") {
  const auto type = change.GetString("type");
  need(hasFieldOption(info.GetArray("fieldTypes"), type), "FIELD_TYPE_INVALID", "当前来源不支持该字段类型");
  result.Add("type",type);
  int width=0;
  if(change["width"].IsValid()){
   width=change.GetInteger("width");
   need(change["width"].GetType()==J::Type::Integer&&type=="String"&&width>0&&width<=options.GetInteger("textWidth"),
        "FIELD_WIDTH_INVALID","文本长度超出来源允许范围");
   result.Add("width",width);
  }
  if(change["precision"].IsValid()){
   const auto precision=change.GetInteger("precision",-1),limit=options.GetInteger("numericPrecision");
   need(change["precision"].GetType()==J::Type::Integer&&type=="Real"&&limit>0&&precision>0&&precision<=limit,
        "FIELD_PRECISION_INVALID","数字小数位超出来源允许范围");
   result.Add("precision",precision);
  }
  const bool hasDefault=change["defaultValue"].IsValid();
  if(hasDefault){
   need(options.GetBool("defaultValue"),"FIELD_DDL_UNSUPPORTED","此来源暂无默认值写入能力");
   result.Add("defaultValue",fieldDefaultValue(change["defaultValue"],type,width));
  }
  if(change["nullable"].IsValid()){
   need(change["nullable"].GetType()==J::Type::Boolean&&options.GetBool("nullable"),"FIELD_DDL_UNSUPPORTED","此来源暂无非空约束写入能力");
   const bool nullable=change.GetBool("nullable");
   need(nullable||hasDefault||info.GetDouble("count")==0,"FIELD_DEFAULT_INVALID","已有记录的来源新增非空字段需要默认值");
   result.Add("nullable",nullable);
  }
 }
 return result;
}

inline void verifyFieldChange(const J& before, const J& after, const J& action)
{
 const auto op = action.GetString("action"), oldName = action.GetString("field"), name = action.GetString("name");
 const auto prior = before.GetArray("schema"), saved = after.GetArray("schema");
 std::map<std::string,J> actual;
 for (const auto& field : saved) actual.emplace(field.GetString("name"), field);
 need(actual.size() == size_t(prior.Size() + (op == "add" ? 1 : op == "delete" ? -1 : 0)),
      "FIELD_READBACK_FAILED","回读后的字段数量与计划不一致");
 for (const auto& field : prior) {
  const auto original = field.GetString("name");
  if (op == "delete" && original == oldName) {
   need(!actual.count(original),"FIELD_READBACK_FAILED","来源仍包含待删除字段");
   continue;
  }
  const auto found = actual.find(op=="rename"&&original==oldName ? name : original);
  need(found != actual.end(),"FIELD_READBACK_FAILED","来源未保留计划中的字段名称");
  need(found->second.GetString("type") == field.GetString("type"),
       "FIELD_READBACK_FAILED","来源修改了现有字段的类型");
  if(op=="widen"&&original==oldName)
   need(found->second.GetInteger("width")==action.GetInteger("width"),"FIELD_READBACK_FAILED","来源未保留加长后的字段长度");
 }
 if (op == "add") {
  const auto added = actual.find(name);
  need(added != actual.end() && added->second.GetString("type") == action.GetString("type"),
       "FIELD_READBACK_FAILED","来源未保留新增字段的名称或类型");
  const auto& field=added->second;
  need((!action["width"].IsValid()||field.GetInteger("width")==action.GetInteger("width"))&&
       (!action["precision"].IsValid()||field.GetInteger("precision")==action.GetInteger("precision"))&&
       (!action["nullable"].IsValid()||field.GetBool("nullable")==action.GetBool("nullable"))&&
       (!action["defaultValue"].IsValid()||!field.GetString("default").empty()),
       "FIELD_READBACK_FAILED","来源未保留计划中的字段参数");
 }
}

inline void checkFieldDependencies(GDALDataset* dataset, OGRLayer* layer, const J& change)
{
 if(change.GetString("action")=="add")return;
 const auto name=change.GetString("field");
 const auto index=layer->GetLayerDefn()->GetFieldIndex(name.c_str());
 need(index>=0,"SCHEMA_CHANGED","原字段已变化");
 need(layer->GetLayerDefn()->GetFieldDefn(index)->GetDomainName().empty(),"FIELD_DEPENDENCY","字段绑定了值域");
 for(const auto& key:dataset->GetRelationshipNames()){
  const auto* relationship=dataset->GetRelationship(key);
  if(!relationship)continue;
  const auto references=[&](const std::string& table,const std::vector<std::string>& columns){
   return EQUAL(table.c_str(),layer->GetName())&&std::find(columns.begin(),columns.end(),name)!=columns.end();
  };
  need(!references(relationship->GetLeftTableName(),relationship->GetLeftTableFields())&&
       !references(relationship->GetRightTableName(),relationship->GetRightTableFields()),
       "FIELD_DEPENDENCY","字段参与来源关联");
 }
 const std::string driver=dataset->GetDriver()->GetDescription();
 if(driver!="GPKG"&&driver!="SQLite")return;
 const auto table=literal(layer->GetName());
 auto* indexes=dataset->ExecuteSQL(("SELECT 1 FROM pragma_index_list("+table+") AS i "
    "JOIN pragma_index_info(i.name) AS c WHERE c.name="+literal(name)+" COLLATE NOCASE LIMIT 1").c_str(),nullptr,"SQLITE");
 need(indexes,"FIELD_DEPENDENCY","无法核对字段索引依赖");
 auto indexed=feature(indexes->GetNextFeature());dataset->ReleaseResultSet(indexes);
 need(!indexed,"FIELD_DEPENDENCY","字段参与来源索引");
}

inline void applyOgrField(OGRLayer* layer, const J& action, const std::string& driver)
{
 const auto op = action.GetString("action"), name = action.GetString("name"), type = action.GetString("type");
 const auto index = layer->GetLayerDefn()->GetFieldIndex(action.GetString("field").c_str());
 OGRErr result;
 if (op == "add") {
  OGRFieldDefn field(name.c_str(), OGRFieldDefn::GetFieldTypeByName(type.c_str()));
  if (type == "String" && (driver == "ESRI Shapefile" || driver == "MapInfo File")) field.SetWidth(254);
  if(action["width"].IsValid())field.SetWidth(action.GetInteger("width"));
  if(action["precision"].IsValid()){field.SetWidth(24);field.SetPrecision(action.GetInteger("precision"));}
  if(action["nullable"].IsValid())field.SetNullable(action.GetBool("nullable"));
  if(action["defaultValue"].IsValid()){
   const auto value=action.GetString("defaultValue");
   field.SetDefault((type=="String"?literal(value):value).c_str());
  }
  result = layer->CreateField(&field, FALSE);
  if(result==OGRERR_NONE&&driver=="GeoJSON"){
   layer->ResetReading();auto first=feature(layer->GetNextFeature());
   need(bool(first),"FIELD_DDL_UNSUPPORTED","空 GeoJSON 无法保存独立的字段定义");
   const auto index=first->GetFieldIndex(name.c_str());
   need(index>=0,"FIELD_WRITE_FAILED","GeoJSON 没有保留原字段名");
   first->SetFieldNull(index);
   result=layer->SetFeature(first.get());
  }
 } else {
  need(index >= 0,"SCHEMA_CHANGED","原字段已变化");
  if (op == "delete") result = layer->DeleteField(index);
  else if(op=="widen"){
   OGRFieldDefn field(layer->GetLayerDefn()->GetFieldDefn(index));
   field.SetWidth(action.GetInteger("width"));
   result = layer->AlterFieldDefn(index,&field,ALTER_WIDTH_PRECISION_FLAG);
  }else {
   OGRFieldDefn field(name.c_str(),layer->GetLayerDefn()->GetFieldDefn(index)->GetType());
   result = layer->AlterFieldDefn(index, &field, ALTER_NAME_FLAG);
  }
 }
 need(result == OGRERR_NONE,"FIELD_WRITE_FAILED","来源拒绝字段变更，请检查字段依赖、锁和权限");
}

} // namespace gweditcore
