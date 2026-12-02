"""Original database IO for the C++ editor; no drafts, deltas, undo or plans here.
Only authenticated descriptor metadata determines SQL identifiers. All values bind.
Connections live for one native request and rollback on every unconfirmed exit.
"""
from __future__ import annotations
import ctypes as C, os, re, json, datetime, decimal,threading
from pathlib import Path
import layer_sources as sources
import database_sources as catalog
import gis_core_client as core
class SourceError(ValueError):
    def __init__(self,code,message):super().__init__(message);self.code=code
def deny(text):raise SourceError("CAPABILITY_DENIED",text)
def qi(value):return '"'+str(value).replace('"','""')+'"'
def scalar(value):
    if hasattr(value,"read"):value=value.read()
    if isinstance(value,(bytes,bytearray,memoryview)):return bytes(value).hex()
    if isinstance(value,(datetime.datetime,datetime.date,datetime.time)):return value.isoformat()
    if isinstance(value,decimal.Decimal):return str(value)
    return value
class PG:
    """Own libpq. No dependency on a reference project's runtime or Python packages."""
    def __init__(self,config,cancel=None):
        self.handle=None;self.dirs=[];self.cancel=cancel
        for folder in (core.GDAL/"bin",core.GDAL/"bin/proj9"):
            if folder.exists():self.dirs.append(os.add_dll_directory(str(folder)))
        self.dll=C.CDLL(str(core.GDAL/"bin/libpq.dll"));p=C.c_void_p;s=C.c_char_p;i=C.c_int
        signatures={"PQconnectdbParams":(p,[C.POINTER(s),C.POINTER(s),i]),"PQstatus":(i,[p]),"PQerrorMessage":(s,[p]),"PQfinish":(None,[p]),
            "PQexecParams":(p,[p,s,i,p,C.POINTER(s),p,p,i]),"PQsendQueryParams":(i,[p,s,i,p,C.POINTER(s),p,p,i]),
            "PQconsumeInput":(i,[p]),"PQisBusy":(i,[p]),"PQgetResult":(p,[p]),"PQgetCancel":(p,[p]),"PQcancel":(i,[p,s,i]),"PQfreeCancel":(None,[p]),"PQresultStatus":(i,[p]),"PQclear":(None,[p]),
            "PQntuples":(i,[p]),"PQnfields":(i,[p]),"PQfname":(s,[p,i]),"PQgetisnull":(i,[p,i,i]),
            "PQgetvalue":(s,[p,i,i]),"PQresultErrorField":(s,[p,i]),"PQcmdTuples":(s,[p])}
        for name,(result,args) in signatures.items():fn=getattr(self.dll,name);fn.restype=result;fn.argtypes=args
        params={"host":config["host"],"port":config["port"],"dbname":config["database"],"user":config["username"],
            "password":config.get("password",""),"connect_timeout":"8","client_encoding":"UTF8","gssencmode":"disable",
            "options":"-c statement_timeout=0 -c DateStyle=ISO","keepalives":"1","keepalives_idle":"30","keepalives_interval":"5","keepalives_count":"3"}
        keys=(s*(len(params)+1))(*[str(x).encode() for x in params],None)
        values=(s*(len(params)+1))(*[str(x).encode() for x in params.values()],None)
        self.handle=self.dll.PQconnectdbParams(keys,values,0)
        if not self.handle or self.dll.PQstatus(self.handle)!=0:
            message=(self.dll.PQerrorMessage(self.handle) or b"").decode("utf-8","replace").lower() if self.handle else ""
            reason="网络连接超时或端口不可达" if "timeout" in message or "refused" in message else "账号或密码认证失败" if "password" in message or "authentication" in message else "服务器不支持配置的会话参数" if "unrecognized configuration parameter" in message else "服务器认证或连接协商失败"
            self.close();raise SourceError("SOURCE_UNAVAILABLE","PostgreSQL原库连接失败："+reason)
        self.notice_callback=C.CFUNCTYPE(None,C.c_void_p,C.c_char_p)(lambda _arg,_message:None)
        self.dll.PQsetNoticeProcessor.restype=C.c_void_p
        self.dll.PQsetNoticeProcessor.argtypes=[C.c_void_p,C.c_void_p,C.c_void_p]
        self.dll.PQsetNoticeProcessor(self.handle,C.cast(self.notice_callback,C.c_void_p),None)
    def query(self,sql,values=()):
        cancellable=sql.strip().upper() not in {"COMMIT","ROLLBACK"}
        if cancellable and self.cancel is not None and self.cancel.is_set():raise SourceError("EDIT_CANCELLED","原来源操作已取消，未自动重复提交")
        encoded=[None if v is None else ("true" if v is True else "false" if v is False else str(v)).encode("utf-8") for v in values]
        params=(C.c_char_p*len(encoded))(*encoded) if encoded else None
        if self.dll.PQsendQueryParams(self.handle,sql.encode("utf-8"),len(encoded),None,params,None,None,0)!=1:raise SourceError("SOURCE_IO","PostgreSQL原库发送失败")
        cancelled=False;rows=[];problem=None;pause=threading.Event()
        while True:
            while self.dll.PQisBusy(self.handle):
                if not self.dll.PQconsumeInput(self.handle):raise SourceError("SOURCE_UNAVAILABLE","PostgreSQL原库连接中断，事务结果需要核查")
                if cancellable and not cancelled and self.cancel is not None and self.cancel.is_set():
                    request=self.dll.PQgetCancel(self.handle)
                    if request:
                        error=C.create_string_buffer(256)
                        try:self.dll.PQcancel(request,error,len(error))
                        finally:self.dll.PQfreeCancel(request)
                    cancelled=True
                if self.dll.PQisBusy(self.handle):pause.wait(.02)
            result=self.dll.PQgetResult(self.handle)
            if not result:break
            try:
                if self.dll.PQresultStatus(result) not in (1,2):
                    state=(self.dll.PQresultErrorField(result,ord("C")) or b"").decode("ascii","replace")
                    text="原库账号没有所需写入权限" if state=="42501" else "来源正在被其他事务修改或锁定" if state in {"40001","40P01","55P03"} else "输入违反原库非空、唯一、外键或检查约束" if state.startswith("23") else "输入字段类型或数值范围不正确" if state.startswith("22") else "原来源操作已取消" if state=="57014" and cancelled else "原库操作未完成"
                    code="EDIT_CANCELLED" if state=="57014" and cancelled else "SOURCE_CONFLICT" if state in {"40001","40P01","55P03"} else "VALIDATION_FAILED" if state.startswith(("22","23")) else "SOURCE_IO"
                    problem=SourceError(code,text+"（SQLSTATE "+state+"）");continue
                names=[self.dll.PQfname(result,n).decode("utf-8") for n in range(self.dll.PQnfields(result))]
                rows.extend(dict(zip(names,[None if self.dll.PQgetisnull(result,r,n) else self.dll.PQgetvalue(result,r,n).decode("utf-8") for n in range(len(names))])) for r in range(self.dll.PQntuples(result)))
            finally:self.dll.PQclear(result)
        if problem:raise problem
        return rows
    def close(self):
        if self.handle:self.dll.PQfinish(self.handle);self.handle=None
        for d in self.dirs:d.close()
        self.dirs=[]
class Oracle:
    def __init__(self,config,cancel=None):
        self.cancel=cancel;self.done=threading.Event();self.watch=None
        import oracledb
        with catalog._ORACLE_LOCK:
            if oracledb.is_thin_mode():oracledb.init_oracle_client(lib_dir=str(catalog.oracle_dir()))
        try:self.db=oracledb.connect(user=config["username"],password=config.get("password",""),
            dsn=oracledb.makedsn(config["host"],int(config["port"]),service_name=config["database"]),tcp_connect_timeout=8)
        except oracledb.Error:raise SourceError("SOURCE_UNAVAILABLE","Oracle原库连接失败，请检查网络、认证和服务名") from None
        self.db.call_timeout=0
        if cancel is not None:
            def interrupt():
                while not self.done.wait(.1):
                    if cancel.is_set():
                        try:self.db.cancel()
                        except Exception:pass
                        return
            self.watch=threading.Thread(target=interrupt,name="edit-original-oracle-cancel",daemon=True);self.watch.start()
    def query(self,sql,values=()):
        import oracledb
        try:
            with self.db.cursor() as cur:
                if values:cur.setinputsizes(*[oracledb.DB_TYPE_BLOB if isinstance(v,(bytes,bytearray)) else None for v in values])
                cur.execute(sql,values or None)
                if not cur.description:return []
                names=[x[0].lower() for x in cur.description]
                return [dict(zip(names,[scalar(x) for x in row])) for row in cur]
        except oracledb.Error as exc:
            code=getattr(exc.args[0],"code",0)
            text="原来源操作已取消" if code==1013 else "原库账号没有所需权限" if code==1031 else "输入违反原库字段类型、范围或约束" if code in {1,1400,1438,1722,1841,1843,1847,12899} else "来源正在被其他事务修改或锁定" if code in {54,60,8177,30006} else "Oracle原库操作未完成"
            raise SourceError("EDIT_CANCELLED" if code==1013 else "SOURCE_CONFLICT" if code in {54,60,8177,30006} else "VALIDATION_FAILED" if code in {1,1400,1438,1722,1841,1843,1847,12899} else "SOURCE_IO",text+"（ORA-"+str(code).zfill(5)+"）") from None
    def close(self):
        self.done.set()
        if self.watch:self.watch.join(timeout=1)
        if self.db:
            try:self.db.rollback()
            finally:self.db.close();self.db=None
class DatabaseIO:
    def __init__(self,descriptor,principal,source):
        _,_,self.config,self.item=sources._resolved({"path":descriptor,"accountKey":sources.account_key(principal)})
        if self.config["type"]!="database":deny("此服务没有已接入的原来源要素事务接口；未编辑本地显示缓存")
        self.platform=self.config["platform"]
        if self.platform not in {"postgres","oracle","mssql"}:deny("此数据库平台没有原库事务适配")
        self.source=source;self.db=None;self.metadata=None;self.in_transaction=False;self.closed=False
    def connect(self):
        if self.db is None:
            if self.platform=="mssql":
                from mssql_edit import SQLServer
                factory=SQLServer
            else:factory=PG if self.platform=="postgres" else Oracle
            self.db=factory(self.config,getattr(self,"cancel",None))
    def close(self):
        if self.db:
            try:
                if self.in_transaction:self._finish_transaction(False)
            finally:self.db.close();self.db=None
        self.closed=True
    def q(self,sql,values=()):
        self.connect();return self.db.query(sql,values)
    def bind(self,n):return {"postgres":"$"+str(n),"oracle":":"+str(n),"mssql":"?"}[self.platform]
    def _finish_transaction(self,commit):
        if self.platform=="mssql":self.db.finish(commit)
        elif self.platform=="postgres":self.q("COMMIT" if commit else "ROLLBACK")
        elif commit:self.db.db.commit()
        else:self.db.db.rollback()
    def _sde_guard(self,meta):
        """Fail closed for registered geodatabases until a version-aware adapter exists.
        ST_Geometry storage alone is supported; bypassing Esri versioning is not."""
        if self.platform=="postgres":
            found=self.q("SELECT table_schema,table_name FROM information_schema.tables WHERE lower(table_name) IN ('sde_table_registry','table_registry') AND lower(table_schema)='sde'")
            for table in found:
                rows=self.q("SELECT * FROM "+qi(table["table_schema"])+"."+qi(table["table_name"])+" WHERE lower(owner)=lower($1) AND lower(table_name)=lower($2)",[meta["schema"],meta["table"]])
                if rows:deny("这是ArcSDE注册数据。当前连接仅有数据库接口，尚无版本/归档/关系维护接口；直接写基础表会绕过地理数据库规则，因此未加入编辑")
        elif self.platform=="oracle":
            tables=self.q("SELECT owner,table_name FROM all_tables WHERE owner='SDE' AND table_name IN ('TABLE_REGISTRY','SDE_TABLE_REGISTRY')")
            for table in tables:
                rows=self.q("SELECT * FROM "+qi(table["owner"])+"."+qi(table["table_name"])+" WHERE OWNER=:1 AND TABLE_NAME=:2",[meta["schema"],meta["table"]])
                if rows:deny("这是ArcSDE注册数据。当前Oracle连接尚无版本/归档/关系维护接口；不能绕过地理数据库规则直接修改基础表")
        else:
            from mssql_edit import is_registered
            if is_registered(self.q,meta["schema"],meta["table"]):
                deny("这是 ArcSDE 注册数据，请通过 ArcGIS 地理数据库编辑连接，普通 SQL Server 连接不能直接修改基础表")
    def schema(self):
        if self.metadata is not None:return self.metadata
        meta=dict(self.item["metadata"]);self.meta=meta
        if meta.get("kind")=="raster":deny("这是栅格表，不提供要素与属性记录写入接口")
        if meta.get("objectType","TABLE").upper() not in {"TABLE","BASE TABLE"}:deny("此来源是视图；尚未验证其稳定主键与写入触发器")
        if meta.get("system"):deny("这是数据库或地理数据库系统表，不允许通过要素编辑修改")
        sql_table=None
        if self.platform=="mssql":
            from mssql_edit import resolve_table
            sql_table=resolve_table(self.q,meta)
            meta.update(schema=sql_table["schema_name"],table=sql_table["table_name"])
        self._sde_guard(meta)
        self.table=qi(meta["schema"])+"."+qi(meta["table"]);self.geom=meta.get("geometryColumn") or ""
        if self.platform=="postgres":fields,fid,rights=self._pg_schema(meta)
        elif self.platform=="oracle":fields,fid,rights=self._ora_schema(meta)
        else:
            from mssql_edit import source_fields
            fields,fid,rights=source_fields(self.q,sql_table["object_id"],self.table,self.geom)
            if meta.get("kind")=="vector" and not self.geom:deny("SQL Server 来源缺少唯一的空间列")
            if fid and meta.get("fidField")!=fid:deny("SQL Server 显示图层未使用已验证的原表主键，请重新连接并加载图层")
        if not fid:deny("原表没有可验证的单列整型主键或唯一非空整型标识，不能稳定定位编辑记录")
        self.fid=fid;self.fields={x["name"]:x for x in fields};self.srid=None;self.geometry_function=None;self.geometry_constructor=None;self.geometry_kind=0 if self.geom else 100;crs=""
        if self.geom:crs=self._geometry(meta)
        if not any(rights):deny("原库账号没有此表的新增、修改或删除权限")
        self.metadata={"driver":{"postgres":"PostgreSQL Original","oracle":"Oracle Original","mssql":"SQL Server Original"}[self.platform],"layer":self.item["name"],
            "fidColumn":fid,"geometryColumn":self.geom,"schema":fields,"geometryType":self.geometry_kind,"crs":crs,
            "canInsert":rights[0],"canUpdate":rights[1],"canDelete":rights[2],"editable":True,"writeAdapter":"original-database-transaction",
            "xyResolution":getattr(self,"xyResolution",0),"reason":"直接读写原库，使用短事务和写入回读；提交结果不确定时保留草稿并禁止自动重试"}
        self.metadata["fieldActions"]=(["add","rename","delete"]
            if getattr(self,"inspect_field_schema",True) and self._may_alter_fields() else [])
        return self.metadata

    def _may_alter_fields(self):
        if self.platform=="postgres":
            rows=self.q("SELECT pg_has_role(relowner,'USAGE') AS permitted FROM pg_class WHERE oid=$1::regclass",[self.table])
            return bool(rows and rows[0]["permitted"]=="t")
        if self.platform=="mssql":
            rows=self.q("SELECT HAS_PERMS_BY_NAME(?, 'OBJECT', 'ALTER') AS permitted",[self.table])
            return bool(rows and str(rows[0]["permitted"])=="1")
        return self.meta["schema"]==self.config["username"].upper()

    def _field_dependencies(self,name):
        if self.platform=="postgres":
            return self.q("""SELECT 1 FROM pg_depend d JOIN pg_attribute a ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
                WHERE d.refclassid='pg_class'::regclass AND a.attrelid=$1::regclass AND a.attname=$2 LIMIT 1""",[self.table,name])
        if self.platform=="mssql":
            return self.q("""SELECT c.column_id FROM sys.columns c WHERE c.object_id=OBJECT_ID(?) AND c.name=?
                AND (EXISTS(SELECT 1 FROM sys.index_columns i WHERE i.object_id=c.object_id AND i.column_id=c.column_id)
                OR EXISTS(SELECT 1 FROM sys.sql_expression_dependencies d WHERE d.referenced_id=c.object_id
                    AND d.referenced_minor_id IN (0,c.column_id)))""",[self.table,name])
        args=[self.meta["schema"],self.meta["table"],name]
        return (self.q("SELECT 1 FROM all_cons_columns WHERE owner=:1 AND table_name=:2 AND column_name=:3",args)
                or self.q("SELECT 1 FROM all_ind_columns WHERE table_owner=:1 AND table_name=:2 AND column_name=:3",args)
                or self.q("SELECT 1 FROM all_dependencies WHERE referenced_owner=:1 AND referenced_name=:2 AND referenced_type='TABLE'",args[:2]))

    def _field_change(self,data):
        action=data.get("action")
        if action not in self.metadata["fieldActions"] or (self.platform!="oracle" and not self.in_transaction):
            raise SourceError("FIELD_DDL_UNSUPPORTED","当前原库账号或事务状态不允许字段变更")
        if self.platform=="oracle" and self.in_transaction:
            raise SourceError("FIELD_DDL_UNSUPPORTED","Oracle 字段变更需要独立提交")
        field=data.get("field","")
        if action!="add" and (field not in self.fields or self.fields[field]["readonly"] or self._field_dependencies(field)):
            raise SourceError("FIELD_DEPENDENCY","字段受保护或有索引、约束和对象依赖")
        name=data.get("name","")
        if action!="delete" and (not name or any(x.casefold()==name.casefold() for x in (*self.fields,self.geom))):
            raise SourceError("FIELD_DEPENDENCY","字段名冲突")
        ddl="ALTER TABLE "+self.table
        if action=="add":
            types={"postgres":{"String":"text","Integer":"integer","Integer64":"bigint","Real":"double precision","Date":"date","DateTime":"timestamp"},
                   "mssql":{"String":"nvarchar(255)","Integer":"int","Integer64":"bigint","Real":"float(53)","Date":"date","DateTime":"datetime2"},
                   "oracle":{"String":"VARCHAR2(255 CHAR)","Integer64":"NUMBER(18,0)","Real":"BINARY_DOUBLE","DateTime":"TIMESTAMP"}}
            sql_type=types[self.platform].get(data.get("type"))
            if not sql_type:raise SourceError("FIELD_DDL_UNSUPPORTED","当前库不支持该字段类型")
            if data.get("width"):
                width=int(data["width"])
                sql_type={"postgres":f"varchar({width})","mssql":f"nvarchar({width})","oracle":f"VARCHAR2({width} CHAR)"}[self.platform]
            ddl+=(" ADD COLUMN " if self.platform=="postgres" else " ADD ")+qi(name)+" "+sql_type
            if "defaultValue" in data:
                value=data["defaultValue"]
                if data["type"]=="String":
                    prefix={"mssql":"N","postgres":"E"}.get(self.platform,"")
                    if self.platform=="postgres":
                        value=value.replace("\\","\\\\")
                    value=prefix+"'"+value.replace("'","''")+"'"
                elif not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?",value):
                    raise SourceError("FIELD_DEFAULT_INVALID","默认数字格式无效")
                ddl+=" DEFAULT "+value
            if data.get("nullable") is False:
                ddl+=" NOT NULL"
        elif action=="delete":
            ddl+=" DROP COLUMN "+qi(field)
        elif self.platform=="mssql":
            self.q("EXEC sys.sp_rename @objname=?, @newname=?, @objtype=N'COLUMN'",
                   [self.table+"."+qi(field),name])
            self.metadata=None
            return {}
        else:
            ddl+=" RENAME COLUMN "+qi(field)+" TO "+qi(name)
        self.q(ddl)
        self.metadata=None
        return {}
    def _pg_schema(self,meta):
        version=int(self.q("SELECT current_setting('server_version_num') AS n")[0]["n"])
        identity="is_identity" if version>=100000 else "'NO' AS is_identity"
        generated="is_generated" if version>=120000 else "'NEVER' AS is_generated"
        cols=self.q("SELECT column_name,udt_name,udt_schema,is_nullable,character_maximum_length,numeric_precision,numeric_scale,column_default,"+identity+","+generated+" FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position",[meta["schema"],meta["table"]])
        keys=self.q(("""SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
            WHERE i.indrelid=$1::regclass AND i.indisunique AND i.indnkeyatts=1 AND i.indisvalid AND i.indpred IS NULL AND a.attnotnull ORDER BY i.indisprimary DESC""").replace("i.indnkeyatts","i.indnkeyatts" if version>=110000 else "i.indnatts"),[self.table])
        byname={c["column_name"]:c for c in cols};fid=next((x["name"] for x in keys if byname.get(x["name"],{}).get("udt_name") in {"int2","int4","int8"}),None)
        p=self.q("SELECT has_table_privilege($1,'INSERT') AS ins,has_table_privilege($1,'UPDATE') AS upd,has_table_privilege($1,'DELETE') AS del",[self.table])[0]
        rights=[p["ins"]=="t",p["upd"]=="t",p["del"]=="t"]
        types={"int2":"Integer","int4":"Integer","int8":"Integer64","float4":"Real","float8":"Real","bool":"Integer","date":"Date","timestamp":"DateTime","timestamptz":"DateTime","time":"Time"}
        result=[]
        for c in cols:
            name=c["column_name"];kind=c["udt_name"]
            if name==self.geom:continue
            generated=c.get("is_generated") not in (None,"NEVER") or c.get("is_identity")=="YES"
            readonly=generated or name==fid or kind in {"bytea","json","jsonb","xml"} or kind.startswith("_")
            # An exact decimal remains text rather than passing through a binary float.
            result.append({"name":name,"type":types.get(kind,"String"),"subtype":"Boolean" if kind=="bool" else "Int16" if kind=="int2" else "Float32" if kind=="float4" else "None",
                "nullable":c["is_nullable"]=="YES","width":int(c["character_maximum_length"] or 0),"precision":int(c["numeric_scale"] or 0),
                "unique":name==fid,"default":c.get("column_default") or "","readonly":readonly,"generated":generated,"primary":name==fid,
                "readonlyReason":"来源主键、自动字段或不支持的复杂字段" if readonly else ""})
        if fid:
            self.identity=byname[fid].get("column_default") or byname[fid].get("is_identity")=="YES"
            if rights[0] and not self.identity:rights[0]=False
        return result,fid,rights
    def _ora_schema(self,meta):
        cols=self.q("""SELECT column_name,data_type,data_length,char_length,data_precision,data_scale,nullable,data_default,virtual_column
            FROM all_tab_cols WHERE owner=:1 AND table_name=:2 AND hidden_column='NO' ORDER BY column_id""",[meta["schema"],meta["table"]])
        keys=self.q("""SELECT c.column_name FROM all_constraints k JOIN all_cons_columns c ON c.owner=k.owner AND c.constraint_name=k.constraint_name
            WHERE k.owner=:1 AND k.table_name=:2 AND k.constraint_type IN ('P','U') AND k.status='ENABLED'
            AND (SELECT count(*) FROM all_cons_columns n WHERE n.owner=k.owner AND n.constraint_name=k.constraint_name)=1
            ORDER BY k.constraint_type""",[meta["schema"],meta["table"]])
        byname={c["column_name"]:c for c in cols}
        fid=next((x["column_name"] for x in keys if byname.get(x["column_name"],{}).get("data_type")=="NUMBER" and (byname[x["column_name"]].get("data_scale") or 0)==0 and byname[x["column_name"]].get("nullable")=="N"),None)
        own=meta["schema"]==self.config["username"].upper()
        grants=[] if own else self.q("""SELECT privilege FROM all_tab_privs WHERE table_schema=:1 AND table_name=:2 AND
            (grantee=USER OR grantee='PUBLIC' OR grantee IN (SELECT role FROM session_roles))""",[meta["schema"],meta["table"]])
        privileges={x["privilege"] for x in grants};rights=[own or x in privileges for x in ["INSERT","UPDATE","DELETE"]]
        result=[]
        for c in cols:
            name=c["column_name"];kind=c["data_type"]
            if name==self.geom:continue
            precision=c.get("data_precision");scale=c.get("data_scale")
            typed="Integer64" if kind=="NUMBER" and scale==0 and precision and precision<=18 else "Real" if kind in {"BINARY_FLOAT","BINARY_DOUBLE"} else "DateTime" if kind=="DATE" or kind.startswith("TIMESTAMP") else "String"
            generated=c.get("virtual_column")=="YES";readonly=generated or name==fid or kind in {"BLOB","RAW","LONG RAW","BFILE"} or kind.endswith("GEOMETRY")
            result.append({"name":name,"type":typed,"subtype":"None","nullable":c["nullable"]=="Y","width":int(c.get("char_length") or 0),
                "precision":int(scale or 0),"unique":name==fid,"default":str(c.get("data_default") or ""),"readonly":readonly,
                "generated":generated,"primary":name==fid,"readonlyReason":"来源主键、自动字段或不支持的复杂字段" if readonly else ""})
        # Identity/default/row triggers own the ID. Never SELECT MAX(id)+1.
        if fid:
            default=byname[fid].get("data_default");triggers=self.q("SELECT trigger_name FROM all_triggers WHERE table_owner=:1 AND table_name=:2 AND status='ENABLED' AND triggering_event LIKE '%INSERT%'",[meta["schema"],meta["table"]])
            self.identity=bool(default or triggers)
            try:
                identity=self.q("SELECT column_name FROM all_tab_identity_cols WHERE owner=:1 AND table_name=:2",[meta["schema"],meta["table"]])
                self.identity=self.identity or any(x["column_name"]==fid for x in identity)
            except SourceError:pass # Oracle 11g has no identity catalog.
            if rights[0] and not self.identity:rights[0]=False
        return result,fid,rights
    def _geometry(self,meta):
        kind=meta.get("geometry","").lower();owner=qi(meta.get("geometryOwner") or ("sde" if self.platform=="postgres" else "SDE"));column=qi(self.geom)
        if self.platform=="mssql":
            return self._mssql_geometry(meta,column)
        if self.platform=="postgres":
            if kind=="st_geometry":
                rows=self.q("SELECT srid FROM "+owner+".st_geometry_columns WHERE schema_name=$1 AND table_name=$2 AND column_name=$3",[meta["schema"],meta["table"],self.geom])
                ids={int(r["srid"]) for r in rows};samples=self.q("SELECT DISTINCT "+owner+".st_srid("+column+") AS srid FROM "+self.table+" WHERE "+column+" IS NOT NULL LIMIT 2");ids.update(int(r["srid"]) for r in samples)
                if len(ids)!=1:deny("SDE几何的SRID缺失或混合，不能猜测来源坐标系")
                self.srid=ids.pop();refs=self.q("SELECT definition,xyunits FROM "+owner+".st_spatial_references WHERE srid=$1",[self.srid]);crs=refs[0]["definition"] if refs else "";self.xyResolution=1/float(refs[0]["xyunits"]) if refs and float(refs[0].get("xyunits") or 0)>0 else 0
                self.geometry_function=owner+".st_asbinary";self.geometry_constructor=owner+".st_geomfromwkb"
            elif kind in {"geometry","geography"}:
                # Resolve extension schema instead of trusting search_path.
                ext=self.q("SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='postgis'")
                if not ext:deny("PostGIS扩展不可用")
                ns=qi(ext[0]["nspname"]);refs=self.q("SELECT srid,type FROM "+ns+".geometry_columns WHERE f_table_schema=$1 AND f_table_name=$2 AND f_geometry_column=$3",[meta["schema"],meta["table"],self.geom])
                if not refs and kind=="geography":refs=self.q("SELECT srid,type FROM "+ns+".geography_columns WHERE f_table_schema=$1 AND f_table_name=$2 AND f_geography_column=$3",[meta["schema"],meta["table"],self.geom])
                ids={int(r["srid"]) for r in refs};sample=self.q("SELECT DISTINCT "+ns+".ST_SRID("+column+"::"+ns+".geometry) AS srid FROM "+self.table+" WHERE "+column+" IS NOT NULL LIMIT 2");ids.update(int(r["srid"]) for r in sample)
                if len(ids)!=1:deny("原图层的SRID缺失或混合")
                self.srid=ids.pop();ref=self.q("SELECT srtext FROM "+ns+".spatial_ref_sys WHERE srid=$1",[self.srid]);crs=ref[0]["srtext"] if ref else ""
                self.geometry_function=ns+".ST_AsBinary";self.geometry_constructor=ns+".ST_GeomFromWKB";self.geography=kind=="geography"
                if refs:self.geometry_kind={"POINT":1,"LINESTRING":2,"POLYGON":3,"MULTIPOINT":4,"MULTILINESTRING":5,"MULTIPOLYGON":6}.get(refs[0]["type"].upper(),0)
            else:deny("此空间类型没有原来源WKB读写接口")
        else:
            if kind=="st_geometry":
                rows=self.q("SELECT SRID FROM "+owner+".ST_GEOMETRY_COLUMNS WHERE OWNER=:1 AND TABLE_NAME=:2 AND COLUMN_NAME=:3",[meta["schema"],meta["table"],self.geom]);ids={int(r["srid"]) for r in rows}
                samples=self.q("SELECT DISTINCT "+owner+".ST_SRID("+column+") AS SRID FROM "+self.table+" WHERE "+column+" IS NOT NULL AND ROWNUM<=2");ids.update(int(r["srid"]) for r in samples)
                if len(ids)!=1:deny("Oracle SDE几何的SRID缺失或混合")
                self.srid=ids.pop();refs=self.q("SELECT DEFINITION,XYUNITS FROM "+owner+".ST_SPATIAL_REFERENCES WHERE SRID=:1",[self.srid]);crs=refs[0]["definition"] if refs else "";self.xyResolution=1/float(refs[0]["xyunits"]) if refs and float(refs[0].get("xyunits") or 0)>0 else 0
                self.geometry_function=owner+".ST_ASBINARY";self.geometry_constructor=owner+".ST_GEOMFROMWKB"
            elif kind=="sdo_geometry":
                rows=self.q("SELECT m.SRID,s.WKTEXT FROM ALL_SDO_GEOM_METADATA m JOIN MDSYS.CS_SRS s ON s.SRID=m.SRID WHERE m.OWNER=:1 AND m.TABLE_NAME=:2 AND m.COLUMN_NAME=:3",[meta["schema"],meta["table"],self.geom])
                if len(rows)!=1:deny("Oracle SDO几何缺少唯一的坐标系元数据")
                self.srid=int(rows[0]["srid"]);crs=rows[0]["wktext"];self.geometry_function="MDSYS.SDO_UTIL.TO_WKBGEOMETRY";self.geometry_constructor="SDO_GEOMETRY"
            else:deny("此Oracle空间类型没有原来源WKB读写接口")
        if not crs:deny("来源SRID没有坐标系定义")
        return str(crs)
    def _mssql_geometry(self,meta,column):
        columns=self.q("""SELECT TYPE_NAME(user_type_id) AS kind FROM sys.columns
                          WHERE object_id=OBJECT_ID(?) AND name=?""",(self.table,self.geom))
        kind=columns[0]["kind"] if len(columns)==1 else ""
        if kind not in {"geometry","geography"}:deny("SQL Server 空间列类型无法核实")
        samples=self.q("SELECT DISTINCT TOP (2) "+column+".STSrid AS srid FROM "+self.table+" WHERE "+column+" IS NOT NULL")
        crs=meta.get("geometryWkt","")
        if len(samples)>1:deny("SQL Server 图层包含多个来源 SRID")
        if samples:self.srid=int(samples[0]["srid"])
        elif type(meta.get("geometrySrid")) is int:self.srid=meta["geometrySrid"]
        else:deny("空的 SQL Server 空间表缺少可核实的 SRID")
        if kind=="geography":
            refs=self.q("SELECT well_known_text FROM sys.spatial_reference_systems WHERE spatial_reference_id=?",(self.srid,))
            if len(refs)==1:crs=refs[0]["well_known_text"]
        if not crs:deny("SQL Server 空间列缺少源坐标系定义")
        self.geometry_kind={"Point":1,"LineString":2,"Polygon":3,"MultiPoint":4,"MultiLineString":5,"MultiPolygon":6}.get(meta.get("geometryType"),0)
        self.geometry_function=column+".AsBinaryZM()";self.geometry_constructor=kind+"::STGeomFromWKB"
        return crs
    def _selection(self):
        cols=[qi(f) for f in self.fields]
        if self.geom:
            expression=self.geometry_function if self.platform=="mssql" else self.geometry_function+"("+qi(self.geom)+("::geometry" if self.platform=="postgres" and getattr(self,"geography",False) else "")+")"
            cols.append(("encode("+expression+",'hex')" if self.platform=="postgres" else expression)+" AS "+qi("_gw_wkb"))
        return ",".join(cols)
    def _row(self,row):
        props={}
        for name,field in self.fields.items():
            value=scalar(row.get(name if self.platform=="postgres" else name.lower()))
            if field.get("subtype")=="Boolean" and value is not None:value=value in (True,1,"t","true","1")
            elif field["type"]=="Integer" and value is not None:value=int(value)
            elif value is not None and not isinstance(value,str):value=str(value)
            props[name]=value
        key=props[self.fid]
        if key is None or not re.fullmatch(r"\d+",str(key)):deny("来源标识必须是非负64位整型")
        return {"fid":str(key),"id":str(key),"properties":props,"wkbHex":str(scalar(row.get("_gw_wkb")) or "")}
    def _wkb_expr(self,values,wkb):
        if wkb=="" or wkb is None:return "NULL"
        if not isinstance(wkb,str) or len(wkb)%2 or not re.fullmatch(r"[0-9a-fA-F]+",wkb):raise SourceError("INVALID_GEOMETRY","几何编码无效")
        values.append(wkb if self.platform=="postgres" else bytes.fromhex(wkb));param=self.bind(len(values))
        raw="decode("+param+",'hex')" if self.platform=="postgres" else param
        expression=self.geometry_constructor+"("+raw+","+str(self.srid)+")"
        if self.platform=="postgres" and getattr(self,"geography",False):expression+="::geography"
        return expression
    def _value(self,name,value):
        field=self.fields.get(name)
        if not field or field.get("readonly"):raise SourceError("FIELD_READONLY","字段不可编辑："+str(name))
        if self.platform=="oracle" and field["type"] in {"Date","DateTime","Time"} and value is not None:
            if field["type"]=="Date":return datetime.date.fromisoformat(value.replace("/","-"))
            return datetime.datetime.fromisoformat(value.replace("/","-").replace("Z","+00:00"))
        return value
    def __call__(self,event):
        if event.get("source")!=self.source:raise SourceError("SOURCE_DENIED","来源请求与当前登录会话不一致")
        method=event.get("operation");data=event.get("data") or {}
        if method not in {"commit","rollback"}:self.schema()
        if method=="schema":return self.metadata
        if method=="field_lock":
            if not self.in_transaction or not self.metadata["fieldActions"]:
                raise SourceError("FIELD_DDL_UNSUPPORTED","当前原库账号或事务状态不允许字段变更")
            if self.platform=="postgres":self.q("LOCK TABLE "+self.table+" IN ACCESS EXCLUSIVE MODE NOWAIT")
            elif self.platform=="mssql":self.q("SELECT TOP (1) 1 AS locked FROM "+self.table+" WITH (TABLOCKX,HOLDLOCK)")
            self.metadata=None
            return {}
        if method=="field_change":return self._field_change(data)
        if method=="count":return {"count":int(self.q("SELECT count(*) AS n FROM "+self.table)[0]["n"])}
        if method in {"get","scan"}:
            values=[];condition=""
            if method=="get":
                value=str(data.get("fid",""))
                if not re.fullmatch(r"\d{1,19}",value):raise SourceError("INVALID_FID","来源标识无效")
                values=[int(value)];condition=" WHERE "+qi(self.fid)+"="+self.bind(1)
            elif data.get("after"):
                value=str(data["after"])
                if not re.fullmatch(r"\d{1,19}",value):raise SourceError("INVALID_FID","来源分页标识无效")
                values=[int(value)];condition=" WHERE "+qi(self.fid)+">"+self.bind(1)
            target=self.table+(" WITH (UPDLOCK,HOLDLOCK)" if self.platform=="mssql" and self.in_transaction and method=="get" else "")
            sql="SELECT "+self._selection()+" FROM "+target+condition+" ORDER BY "+qi(self.fid)
            if method=="scan":
                limit=data.get("limit",128)
                if type(limit) is not int or not 1<=limit<=128:raise SourceError("INVALID_PAGE","来源传输分页无效")
                sql+=" LIMIT "+str(limit+1) if self.platform=="postgres" else ""
                if self.platform=="oracle":sql="SELECT * FROM ("+sql+") WHERE ROWNUM<="+str(limit+1)
                if self.platform=="mssql":sql=sql.replace("SELECT ",f"SELECT TOP ({limit+1}) ",1)
            elif self.in_transaction and self.platform!="mssql":sql+=" FOR UPDATE" # conflict check and DML share the row lock
            rows=[self._row(row) for row in self.q(sql,values)]
            if method=="get":return {"row":rows[0] if rows else None}
            return {"rows":rows[:limit],"hasMore":len(rows)>limit}
        if method=="begin":
            if self.in_transaction:raise SourceError("EDIT_PROTOCOL","重复开始来源事务")
            if self.platform=="oracle":self.db.db.rollback()
            if self.platform=="mssql":self.db.begin()
            else:self.q("BEGIN ISOLATION LEVEL SERIALIZABLE" if self.platform=="postgres" else "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
            self.in_transaction=True;self.metadata=None;self.schema();return {}
        if method in {"commit","rollback"}:
            if not self.in_transaction:raise SourceError("EDIT_PROTOCOL","来源事务不存在")
            try:
                self._finish_transaction(method=="commit")
            except Exception:
                if method=="commit":raise SourceError("COMMIT_UNKNOWN","原库提交确认中断，草稿保留；禁止自动重复提交") from None
                raise
            self.in_transaction=False;return {}
        if method not in {"insert","update","delete"}:raise SourceError("EDIT_PROTOCOL","不允许的来源操作")
        if not self.in_transaction:raise SourceError("EDIT_PROTOCOL","来源写入必须在事务内")
        if not self.metadata[{"insert":"canInsert","update":"canUpdate","delete":"canDelete"}[method]]:deny("原来源没有此项写入能力")
        values=[];names=[];expressions=[]
        for name,value in (data.get("properties") or {}).items():
            if method=="insert" and self.fields.get(name,{}).get("readonly"):continue
            values.append(self._value(name,value));names.append(qi(name));expressions.append(self.bind(len(values)))
        if self.geom and data.get("geometryChanged"):
            names.append(qi(self.geom));expressions.append(self._wkb_expr(values,data.get("wkbHex")))
        if method=="insert":
            if self.platform=="postgres":
                sql="INSERT INTO "+self.table+(" ("+",".join(names)+") VALUES ("+",".join(expressions)+")" if names else " DEFAULT VALUES")+" RETURNING "+qi(self.fid)
                return {"fid":str(self.q(sql,values)[0][self.fid])}
            if self.platform=="mssql":
                sql=("DECLARE @created TABLE (fid bigint); INSERT INTO "+self.table+
                     (" ("+",".join(names)+")" if names else "")+" OUTPUT inserted."+qi(self.fid)+" INTO @created(fid)"+
                     (" VALUES ("+",".join(expressions)+")" if names else " DEFAULT VALUES")+"; SELECT fid FROM @created;")
                created=self.q(sql,values)
                if len(created)!=1 or created[0]["fid"] is None:raise SourceError("READBACK_FAILED","无法核对 SQL Server 新增主键")
                return {"fid":str(created[0]["fid"])}
            import oracledb
            with self.db.db.cursor() as cur:
                out=cur.var(oracledb.DB_TYPE_NUMBER)
                sql="INSERT INTO "+self.table+(" ("+",".join(names)+") VALUES ("+",".join(expressions)+")" if names else " ("+qi(self.fid)+") VALUES (DEFAULT)")+" RETURNING "+qi(self.fid)+" INTO :"+str(len(values)+1)
                try:
                    if values:cur.setinputsizes(*[oracledb.DB_TYPE_BLOB if isinstance(v,(bytes,bytearray)) else None for v in values],None)
                    cur.execute(sql,[*values,out])
                except oracledb.Error:raise SourceError("SOURCE_WRITE_FAILED","Oracle新增失败，请检查自动标识、字段类型和约束；事务未提交") from None
                actual=out.getvalue()
                if isinstance(actual,list):actual=actual[0]
                return {"fid":str(actual)}
        key=str(data.get("fid",""))
        if not re.fullmatch(r"\d{1,19}",key):raise SourceError("INVALID_FID","来源标识无效")
        values.append(int(key));condition=" WHERE "+qi(self.fid)+"="+self.bind(len(values))
        if method=="delete":
            self.q("DELETE FROM "+self.table+condition,values)
            if self.platform=="mssql" and self.q("SELECT 1 AS present FROM "+self.table+condition,values):
                raise SourceError("READBACK_FAILED","SQL Server 删除后仍能读到原记录，事务已撤回")
            return {}
        if names:self.q("UPDATE "+self.table+" SET "+",".join(a+"="+b for a,b in zip(names,expressions))+condition,values)
        return {}
