"""Runs only inside the installed, licensed ArcGIS Pro Python environment."""

import csv
from _datetime import date, datetime, time
import hashlib
from itertools import islice
import json
import ntpath
import struct
import sys

import arcpy


TYPE_MAP = {"SmallInteger": "Integer", "Integer": "Integer", "BigInteger": "Integer64",
            "OID": "Integer64", "Double": "Real", "Single": "Real", "String": "String",
            "Date": "DateTime", "DateOnly": "Date", "TimeOnly": "Time",
            "GUID": "String", "GlobalID": "String"}
GEOMETRY_TYPES = {"Point": 1, "Polyline": 5, "Polygon": 6, "Multipoint": 4, "MultiPoint": 4}


class ArcEditError(ValueError):
    pass


def describe(workspace, name):
    parts = name.split("\\")
    if any(not part or part in {".", ".."} or "/" in part or ":" in part for part in parts):
        raise ArcEditError("SOURCE_DENIED")
    return arcpy.Describe(ntpath.join(workspace, *parts))


def workspace_properties(workspace):
    info=arcpy.Describe(workspace)
    properties=getattr(info,"connectionProperties",None)
    if workspace.lower().endswith(".sde") and (
            properties is None or str(getattr(properties,"is_geodatabase",False)).lower()!="true"):
        raise ArcEditError("NOT_ENTERPRISE_GEODATABASE")
    return properties


def connection_identity(workspace):
    properties=workspace_properties(workspace)
    if properties is None:
        values=[workspace]  # File geodatabases are used by the isolated worker tests.
    else:
        keys=("server","instance","db_connection_properties","database","dbClient",
              "authentication_mode","user","version","branch","historical_name","historical_timestamp")
        values=[str(getattr(properties,key,"")) for key in keys]
        if not any(values[:4]):raise ArcEditError("SOURCE_DENIED")
    return hashlib.sha256(json.dumps(values,ensure_ascii=False).encode("utf-8")).hexdigest()


def catalog(workspace):
    identity=connection_identity(workspace)
    datasets = []
    for directory, _, names in arcpy.da.Walk(workspace, datatype=["FeatureClass", "Table"]):
        for name in names:
            if name.rsplit(".",1)[-1].upper().startswith(("GDB_","SDE_")):
                continue
            path = ntpath.relpath(ntpath.join(directory, name), workspace)
            info = describe(workspace, path)
            if not getattr(info, "hasOID", False):
                continue
            qualified = name.rsplit(".", 2)
            datasets.append({"id": path, "name": name,
                "schema": qualified[-2] if len(qualified)>1 else "",
                "kind": "vector" if getattr(info, "shapeFieldName", None) else "table"})
    return {"datasets": datasets,"identity":identity}


def scalar(value, field_type):
    if value is None or field_type == "Integer":
        return value
    if field_type in {"Date","DateTime","Time"} and hasattr(value,"isoformat"):
        return value.isoformat()
    return str(value)


class Workspace:
    def __init__(self, workspace, name):
        info = describe(workspace, name)
        self.workspace, self.name = workspace, name
        self.path = info.catalogPath
        self.fid = info.OIDFieldName
        self.geometry = getattr(info, "shapeFieldName", "")
        self.spatial_reference = getattr(info, "spatialReference", None)
        self.editor = None
        self.versioned = bool(getattr(info, "isVersioned", False))
        properties=workspace_properties(workspace)
        branch=bool(getattr(info,"isBranchVersioned",False) or getattr(properties,"branch",None))
        historical=bool(getattr(properties,"historical_name",None) or getattr(properties,"historical_timestamp",None))
        traditional=bool(getattr(info,"isTraditionalVersioned",False) or getattr(properties,"version",None))
        self.editable=not (branch or historical or self.versioned and not traditional)
        self.fields = {}
        for field in arcpy.ListFields(self.path):
            if field.type not in TYPE_MAP:
                continue
            readonly = not field.editable or field.type in {"OID", "GlobalID"}
            self.fields[field.name] = {
                "name": field.name, "type": TYPE_MAP[field.type], "subtype": "None", "nullable": field.isNullable,
                "width": field.length if field.type == "String" else 0, "precision": field.scale or 0,
                "unique": field.name == self.fid, "primary": field.name == self.fid,
                "default": "", "readonly": readonly, "generated": field.type in {"OID", "GlobalID"},
                "readonlyReason": "ArcGIS 地理数据库系统字段" if readonly else ""}
        if self.fid not in self.fields:
            raise ArcEditError("CAPABILITY_DENIED")
        self.geometry_kind = GEOMETRY_TYPES.get(getattr(info,"shapeType",None),100)
        if self.geometry and (not self.spatial_reference or self.spatial_reference.name == "Unknown" or self.geometry_kind == 100):
            raise ArcEditError("CAPABILITY_DENIED")
        self.geometry_editable = bool(self.geometry and not (getattr(info,"hasZ",False) or getattr(info,"hasM",False)))
        self.columns = [*self.fields, *(["SHAPE@WKB"] if self.geometry else [])]
        if self.geometry:
            with arcpy.da.SearchCursor(self.path, ["SHAPE@WKB"]) as cursor:
                first = next((value for value, in islice(cursor, 100) if value), None)
            if first and len(first)>=5:
                self.geometry_kind = struct.unpack("<I" if first[0] else ">I", first[1:5])[0]

    def schema(self):
        crs=self.spatial_reference.exportToString().split(";",1)[0] if self.geometry else ""
        return {"driver":"ArcSDE Original","layer":self.name,"fidColumn":self.fid,
                "geometryColumn":self.geometry,"geometryType":self.geometry_kind,"crs":crs,
                "schema":list(self.fields.values()),"editable":self.editable,"geometryWritable":self.geometry_editable,
                "xyResolution":getattr(self.spatial_reference,"XYResolution",0) or 0,
                "canInsert":self.editable and (not self.geometry or self.geometry_editable),
                "canUpdate":self.editable,"canDelete":self.editable,
                "geometryReason":"ArcSDE 的 Z/M 几何暂不可直接编辑" if self.geometry and not self.geometry_editable else "",
                "writeAdapter":"original-database-transaction",
                "fieldActions":["add","rename","delete"] if self.editable and not self.versioned else []}

    def change_field(self,data):
        action,name,field=(data.get(key,"") for key in ("action","name","field"))
        if self.editor or not self.editable or self.versioned or action not in {"add","rename","delete"}:
            raise ArcEditError("FIELD_DDL_UNSUPPORTED")
        if not arcpy.TestSchemaLock(self.path):
            raise ArcEditError("FIELD_DEPENDENCY")
        if action!="delete" and (not name or arcpy.ValidateFieldName(name,self.workspace)!=name):
            raise ArcEditError("FIELD_DEPENDENCY")
        if action!="add":
            target=next((item for item in arcpy.ListFields(self.path) if item.name==field),None)
            if (not target or target.required or not target.editable or target.domain or target.type in {"OID","Geometry","GlobalID"}
                    or getattr(arcpy.Describe(self.path),"relationshipClassNames",[])
                    or any(subtype.get("SubtypeField") for subtype in arcpy.da.ListSubtypes(self.path).values())
                    or any(any(item.name==field for item in index.fields) for index in arcpy.ListIndexes(self.path))):
                raise ArcEditError("FIELD_DEPENDENCY")
        if action=="add":
            types={"String":"TEXT","Integer":"LONG","Real":"DOUBLE","DateTime":"DATE"}
            kind=types.get(data.get("type"))
            if not kind:raise ArcEditError("FIELD_DDL_UNSUPPORTED")
            arcpy.management.AddField(self.path,name,kind,field_length=data.get("width",255) if kind=="TEXT" else None)
        elif action=="rename":arcpy.management.AlterField(self.path,field,new_field_name=name)
        else:arcpy.management.DeleteField(self.path,field)
        self.__init__(self.workspace,self.name)
        return {}

    def clause(self, operator, value):
        if not isinstance(value,str) or not value.isascii() or not value.isdecimal() or len(value)>19:
            raise ArcEditError("INVALID_FID")
        return arcpy.AddFieldDelimiters(self.path,self.fid) + " " + operator + " " + value

    def row(self, values):
        props={name:scalar(value,self.fields[name]["type"]) for name,value in zip(self.fields,values)}
        key=str(props[self.fid]);wkb=values[-1] if self.geometry else None
        return {"fid":key,"id":key,"properties":props,"wkbHex":bytes(wkb).hex() if wkb else ""}

    def search(self, condition=None, limit=None, ordered=False):
        order=arcpy.AddFieldDelimiters(self.path,self.fid)
        with arcpy.da.SearchCursor(self.path,self.columns,condition,
                sql_clause=(None,"ORDER BY "+order) if ordered else (None,None)) as cursor:
            for values in islice(cursor,limit) if limit is not None else cursor:
                yield self.row(values)

    def begin(self):
        if self.editor or not self.editable:
            raise ArcEditError("CAPABILITY_DENIED")
        editor=arcpy.da.Editor(self.workspace)
        editor.startEditing(False,self.versioned)
        try:
            editor.startOperation()
        except Exception:
            editor.stopEditing(False)
            raise
        self.editor=editor

    def finish(self, commit):
        if not self.editor:
            return
        editor,self.editor=self.editor,None
        if commit:
            try:
                editor.stopOperation()
                editor.stopEditing(True)
            except Exception:
                try:
                    if editor.isEditing:editor.stopEditing(False)
                except Exception:
                    pass
                raise ArcEditError("COMMIT_UNKNOWN") from None
        else:
            try:editor.abortOperation()
            finally:editor.stopEditing(False)

    def values(self, data, insert):
        fields=[];values=[]
        for name,value in data.get("properties",{}).items():
            field=self.fields.get(name)
            if not field or field["readonly"]:
                if insert:continue
                raise ArcEditError("FIELD_READONLY")
            field_type=field["type"]
            if value is not None:
                if field_type in {"Integer","Integer64"}:value=int(value)
                elif field_type=="Real":value=float(value)
                elif field_type=="DateTime":value=datetime.fromisoformat(value.replace("/","-"))
                elif field_type=="Date":value=date.fromisoformat(value.replace("/","-"))
                elif field_type=="Time":value=time.fromisoformat(value)
            fields.append(name);values.append(value)
        if self.geometry and data.get("geometryChanged"):
            if not self.geometry_editable:raise ArcEditError("CAPABILITY_DENIED")
            geometry=data.get("wkbHex","")
            fields.append("SHAPE@")
            values.append(arcpy.FromWKB(bytearray.fromhex(geometry),self.spatial_reference) if geometry else None)
        return fields,values

    def edit(self, operation, data):
        if not self.editor:raise ArcEditError("EDIT_PROTOCOL")
        if operation=="insert":
            fields,values=self.values(data,True)
            with arcpy.da.InsertCursor(self.path,fields,explicit=True) as cursor:
                return {"fid":str(cursor.insertRow(values))}
        where=self.clause("=",data.get("fid"))
        if operation=="delete":
            with arcpy.da.UpdateCursor(self.path,["OID@"],where) as cursor:
                if next(cursor,None) is None:raise ArcEditError("SOURCE_CONFLICT")
                cursor.deleteRow()
            if next(self.search(where,1),None) is not None:raise ArcEditError("READBACK_FAILED")
            return {}
        fields,values=self.values(data,False)
        if fields:
            with arcpy.da.UpdateCursor(self.path,fields,where,explicit=True) as cursor:
                before=next(cursor,None)
                if before is None:raise ArcEditError("SOURCE_CONFLICT")
                for value in before:
                    if getattr(value,"hasCurves",False):
                        raise ArcEditError("CAPABILITY_DENIED")
                cursor.updateRow(values)
        return {}

    def dispatch(self, operation, data):
        if operation=="schema":return self.schema()
        if operation=="field_change":return self.change_field(data)
        if operation=="count":return {"count":int(arcpy.management.GetCount(self.path)[0])}
        if operation=="get":return {"row":next(self.search(self.clause("=",data.get("fid")),1),None)}
        if operation=="scan":
            limit=data.get("limit",128)
            if type(limit) is not int or not 1<=limit<=128:raise ArcEditError("INVALID_PAGE")
            rows=list(self.search(self.clause(">",data["after"]) if data.get("after") else None,limit+1,True))
            return {"rows":rows[:limit],"hasMore":len(rows)>limit}
        if operation=="export":
            count=0
            with open(data["csv"],"x",encoding="utf-8",newline="") as output:
                writer=csv.writer(output,quoting=csv.QUOTE_ALL)
                writer.writerow([*self.fields,*([data["geometry"]] if self.geometry else [])])
                for row in self.search():
                    writer.writerow([*row["properties"].values(),*([row["wkbHex"]] if self.geometry else [])]);count+=1
            return {"count":count,"schema":self.schema()}
        if operation=="begin":self.begin()
        elif operation in {"commit","rollback"}:self.finish(operation=="commit")
        elif operation in {"insert","update","delete"}:return self.edit(operation,data)
        else:raise ArcEditError("EDIT_PROTOCOL")
        return {}


def main():
    workspace=None
    for line in sys.stdin:
        request=json.loads(line)
        reply={"id":request["id"]}
        try:
            op=request["operation"];data=request.get("data",{})
            if op=="catalog":result=catalog(data["workspace"])
            elif op=="bind":
                if workspace:workspace.finish(False)
                if data.get("identity") and connection_identity(data["workspace"])!=data["identity"]:
                    raise ArcEditError("CONNECTION_CHANGED")
                workspace=Workspace(data["workspace"],data["name"]);result={}
            elif workspace:result=workspace.dispatch(op,data)
            else:raise ArcEditError("EDIT_PROTOCOL")
            reply.update(ok=True,result=result)
        except ArcEditError as error:
            reply.update(ok=False,code=str(error))
        except Exception:
            reply.update(ok=False,code="SOURCE_WRITE_FAILED" if op in {"insert","update","delete"} else "SOURCE_UNAVAILABLE")
        print(json.dumps(reply,ensure_ascii=False,allow_nan=False),flush=True)
    if workspace:workspace.finish(False)


if __name__=="__main__":
    main()
