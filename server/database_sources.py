"""Read-only enterprise database metadata and SDE geometry adaptation.
No credentials/SQL are exposed by a public route. Each connection is operation-owned.
Oracle Python driver: Apache-2.0/UPL-1.0; Oracle client carries its bundled license.
"""
from __future__ import annotations
import csv,datetime,decimal,importlib.util,json,os,re,threading
from contextlib import contextmanager
from pathlib import Path
from xml.etree import ElementTree as ET
import gdal_bridge

_ORACLE_LOCK=threading.Lock()
SPATIAL={"st_geometry","sdo_geometry","geometry","geography"}
RASTER={"raster","st_raster","sdo_georaster"}
def qi(value):return '"'+str(value).replace('"','""')+'"'
def ql(value):return "'"+str(value).replace("'","''")+"'"
def _rows(raw):
    for layer in raw.get("layers",[]):
        count=layer.get("featureCount");features=layer.get("features",[])
        if isinstance(count,int) and count!=len(features):raise ValueError("数据库目录响应不完整，已拒绝显示截断目录")
    return [f.get("properties",{}) for layer in raw.get("layers",[]) for f in layer.get("features",[])]
def pg_query(config,sql,timeout=60):
    import layer_sources as sources
    return sources._remote_gdal(config,lambda src:_rows(gdal_bridge.text_json(
        "ogrinfo.exe","-ro","-json","-features",src,"-sql",sql,timeout=timeout,limit=32*1024*1024)))
def oracle_dir():return Path(__file__).resolve().parents[1]/"runtime"/"oracle"/"instantclient_19_19"
def oracle_available():
    return importlib.util.find_spec("oracledb") is not None and (oracle_dir()/"oci.dll").is_file()
def _db_error(exc):
    code=re.search(r"\b(?:ORA|DPI|DPY)-\d+",str(exc))
    label=code.group(0) if code else "DATABASE_READ_FAILED"
    reasons={"ORA-01017":"用户名或密码无效","ORA-12154":"服务名无法解析","ORA-12514":"监听器未注册所填服务名",
             "ORA-12541":"监听器不可达","ORA-01031":"当前账号缺少读取权限","ORA-28595":"SDE外部几何库配置无效",
             "ORA-06520":"SDE外部几何函数加载失败","ORA-28575":"SDE外部过程连接失败","ORA-00942":"对象不存在或无读取权限"}
    return ValueError("Oracle "+label+"："+reasons.get(label,"连接或只读查询失败，请核对网络、服务名及SDE几何函数"))
@contextmanager
def oracle(config,cancel=None):
    import oracledb
    with _ORACLE_LOCK:
        if oracledb.is_thin_mode():oracledb.init_oracle_client(lib_dir=str(oracle_dir()))
    done=threading.Event();watch=None;db=None
    try:
        db=oracledb.connect(user=config["username"],password=config.get("password",""),
            dsn=oracledb.makedsn(config["host"],int(config["port"]),service_name=config["database"]),
            tcp_connect_timeout=8)
        db.call_timeout=15000
        with db.cursor() as cursor:cursor.execute("SET TRANSACTION READ ONLY")
        if cancel is not None:
            def interrupt():
                while not done.wait(.2):
                    if cancel.is_set():
                        try:db.cancel()
                        except oracledb.Error:pass
                        return
            watch=threading.Thread(target=interrupt,name="database-read-cancel",daemon=True);watch.start()
        yield db
    except oracledb.Error as exc:
        if cancel is not None and cancel.is_set():raise gdal_bridge.GdalAborted("数据库读取已取消") from None
        raise _db_error(exc) from None
    finally:
        done.set()
        if watch:watch.join(timeout=1)
        if db is not None:db.close()
def ora_query(db,sql,binds=None):
    with db.cursor() as cur:
        cur.arraysize=1000;cur.execute(sql,binds or {})
        names=[x[0].lower() for x in cur.description]
        return [dict(zip(names,row)) for row in cur]
def _system(schema,table):
    return schema.lower() in {"pg_catalog","information_schema","sys","system","mdsys","xdb","ctxsys","wmsys","orddata","ordsys","apex_030200"} or bool(re.fullmatch(r"[ad]\d+",table,re.I)) or table.lower().startswith(("sde_","gdb_","sde_"))
def _items(rows):
    items=[]
    for row in rows:
        schema,table=str(row["schema_name"]),str(row["table_name"])
        kind="vector" if row.get("geometry_column") else "raster" if row.get("raster_column") else "table"
        meta={"schema":schema,"table":table,"kind":kind,"geometry":str(row.get("geometry_type") or "") if kind=="vector" else "",
              "geometryColumn":str(row.get("geometry_column") or ""),"geometryOwner":str(row.get("geometry_owner") or ""),
              "rasterColumn":str(row.get("raster_column") or ""),"system":_system(schema,table),
              "objectType":str(row.get("object_type") or "TABLE")}
        if kind=="raster":
            meta.update(disabled=True,reason="已识别栅格表；企业级SDE栅格块解码尚未接入，不能作为属性表加载")
        items.append({"id":json.dumps([schema,table],ensure_ascii=False,separators=(",",":")),"name":table,"metadata":meta})
    return sorted(items,key=lambda x:(x["metadata"]["schema"].casefold(),x["name"].casefold()))
def catalog(config,databases=False):
    if config["platform"]=="postgres":
        if databases:
            seed={**config,"database":config.get("database") or "postgres"}
            return [x["name"] for x in pg_query(seed,"SELECT datname AS name FROM pg_database WHERE NOT datistemplate AND has_database_privilege(datname,'CONNECT') ORDER BY datname")]
        sql="""SELECT t.table_schema AS schema_name,t.table_name,t.table_type AS object_type,
        max(CASE WHEN lower(c.udt_name) IN ('st_geometry','geometry','geography','sdo_geometry') THEN c.column_name END) AS geometry_column,
        max(CASE WHEN lower(c.udt_name) IN ('st_geometry','geometry','geography','sdo_geometry') THEN c.udt_name END) AS geometry_type,
        max(CASE WHEN lower(c.udt_name) IN ('st_geometry','geometry','geography','sdo_geometry') THEN c.udt_schema END) AS geometry_owner,
        max(CASE WHEN lower(c.udt_name) IN ('raster','st_raster','sdo_georaster') THEN c.column_name END) AS raster_column
        FROM information_schema.tables t LEFT JOIN information_schema.columns c ON c.table_schema=t.table_schema AND c.table_name=t.table_name
        WHERE t.table_schema NOT IN ('pg_catalog','information_schema')
        GROUP BY t.table_schema,t.table_name,t.table_type ORDER BY t.table_schema,t.table_name"""
        rows=pg_query(config,sql)
        registries=pg_query(config,"SELECT table_schema,table_name FROM information_schema.tables WHERE lower(table_name) IN ('raster_columns','sde_raster_columns')")
        for registry in registries:
            table_ref=qi(registry["table_schema"])+"."+qi(registry["table_name"])
            try:
                registered=pg_query(config,"SELECT * FROM "+table_ref)
                for entry in registered:
                    schema=str(entry.get("r_table_schema") or entry.get("owner") or entry.get("owner_name") or registry["table_schema"])
                    table=str(entry.get("r_table_name") or entry.get("table_name") or "")
                    for row in rows:
                        if row["schema_name"]==schema and row["table_name"]==table:row["raster_column"]=str(entry.get("r_raster_column") or entry.get("raster_column") or "SDE raster registry")
            except Exception as exc:
                    if not re.search(r"ORA-(00942|01031)",str(exc)):raise
        return _items(rows)
    if config["platform"]=="oracle":
        with oracle(config) as db:
            if databases:
                # 11g non-CDB has one current service. Schemas belong in the browser.
                return [config["database"]]
            rows=ora_query(db,"""SELECT t.owner AS schema_name,t.table_name,t.object_type,
                MAX(CASE WHEN c.data_type IN ('ST_GEOMETRY','SDO_GEOMETRY') THEN c.column_name END) AS geometry_column,
                MAX(CASE WHEN c.data_type IN ('ST_GEOMETRY','SDO_GEOMETRY') THEN c.data_type END) AS geometry_type,
                MAX(CASE WHEN c.data_type IN ('ST_GEOMETRY','SDO_GEOMETRY') THEN c.data_type_owner END) AS geometry_owner,
                MAX(CASE WHEN c.data_type IN ('ST_RASTER','SDO_GEORASTER') THEN c.column_name END) AS raster_column
                FROM (SELECT owner,table_name,'TABLE' AS object_type FROM all_tables UNION ALL
                      SELECT owner,view_name AS table_name,'VIEW' AS object_type FROM all_views) t
                LEFT JOIN all_tab_columns c ON t.owner=c.owner AND t.table_name=c.table_name
                GROUP BY t.owner,t.table_name,t.object_type ORDER BY t.owner,t.table_name""")
            # ArcSDE raster columns may be numeric raster IDs rather than object types.
            for schema in {x["schema_name"] for x in rows}:
                if not any(x["schema_name"]==schema and x["table_name"]=="RASTER_COLUMNS" for x in rows):continue
                try:
                    registry=ora_query(db,"SELECT * FROM "+qi(schema)+'.RASTER_COLUMNS')
                    lookup={(str(x.get("owner") or x.get("owner_name") or schema),str(x.get("table_name"))) for x in registry}
                    for row in rows:
                        if (row["schema_name"],row["table_name"]) in lookup:row["raster_column"]="SDE raster registry"
                except Exception as exc:
                    if not re.search(r"ORA-(00942|01031)",str(exc)):raise
        return _items(rows)
    return None

def _pg_facts(config,meta):
    schema,table=meta["schema"],meta["table"]
    columns=pg_query(config,"SELECT column_name AS name,udt_name AS type,udt_schema AS owner FROM information_schema.columns WHERE table_schema="+ql(schema)+" AND table_name="+ql(table)+" ORDER BY ordinal_position")
    if not columns:raise ValueError("所选表已不存在或账号没有读取权限")
    geom=meta.get("geometryColumn")
    if not geom:return columns,"",None
    kind=meta.get("geometry","").lower();owner=meta.get("geometryOwner") or "sde"
    qualified=qi(schema)+"."+qi(table);shape=qi(geom)
    if kind=="st_geometry":
        reg=pg_query(config,"SELECT srid FROM "+qi(owner)+".st_geometry_columns WHERE schema_name="+ql(schema)+" AND table_name="+ql(table)+" AND column_name="+ql(geom))
        srids=pg_query(config,"SELECT DISTINCT "+qi(owner)+".st_srid("+shape+") AS srid FROM "+qualified+" WHERE "+shape+" IS NOT NULL LIMIT 2")
        ids={int(r["srid"]) for r in [*reg,*srids] if r.get("srid") is not None}
        if len(ids)!=1:raise ValueError("SDE图层坐标系缺失或混合SRID，不能可靠重投影")
        srid=ids.pop()
        refs=pg_query(config,"SELECT definition FROM "+qi(owner)+".st_spatial_references WHERE srid="+str(srid))
        crs=str(refs[0].get("definition") or "") if refs else ""
        if not crs:raise ValueError("SDE注册SRID没有坐标系定义；不能把内部SRID当作EPSG代码")
        return columns,crs,srid
    return columns,"",None
def _vrt(path,source,sql,geometry,crs,fid=None,fields=None,layer=None,geometry_encoding="WKB"):
    root=ET.Element("OGRVRTDataSource");node=ET.SubElement(root,"OGRVRTLayer",name="data")
    ET.SubElement(node,"SrcDataSource",relativeToVRT="0",shared="0").text=str(source)
    if sql:ET.SubElement(node,"SrcSQL",dialect="native").text=sql
    if layer:ET.SubElement(node,"SrcLayer").text=layer
    if crs:ET.SubElement(node,"LayerSRS").text=crs
    if geometry:ET.SubElement(node,"GeometryField",encoding=geometry_encoding,field=geometry,reportSrcColumn="FALSE")
    else:ET.SubElement(node,"GeometryType").text="wkbNone"
    if fid:ET.SubElement(node,"FID").text=fid
    for f in fields or []:ET.SubElement(node,"Field",name=f["name"],src=f["name"],type=f["type"])
    ET.ElementTree(root).write(path,encoding="utf-8",xml_declaration=True)

def convert_postgres(config,item,target,cancel=None,progress=None):
    import layer_sources as sources
    meta=item["metadata"];columns,crs,srid=_pg_facts(config,meta)
    geom=meta.get("geometryColumn");kind=meta.get("geometry","").lower()
    fid=next((c["name"] for c in columns if c["name"].lower()=="objectid" and c["type"] in ("int2","int4","int8")),None)
    qualified=qi(meta["schema"])+"."+qi(meta["table"])
    if True: # Prefer the same verified key as the native original-source adapter.
        version=int(pg_query(config,"SELECT current_setting('server_version_num') AS n")[0]["n"])
        nkeys="indnkeyatts" if version>=110000 else "indnatts"
        keys=pg_query(config,"SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0] WHERE i.indrelid="+ql(qualified)+"::regclass AND i.indisunique AND i."+nkeys+"=1 AND i.indisvalid AND i.indpred IS NULL AND a.attnotnull ORDER BY i.indisprimary DESC")
        integer_names={c["name"] for c in columns if c["type"] in ("int2","int4","int8")}
        fid=next((r["name"] for r in keys if r["name"] in integer_names),fid)
    if kind=="st_geometry":
        name="_gw_geometry_"+os.urandom(5).hex()
        selected=[qi(c["name"]) for c in columns if c["name"]!=geom]
        selected.append(qi(meta.get("geometryOwner") or "sde")+".st_asbinary("+qi(geom)+") AS "+qi(name))
        sql="SELECT "+",".join(selected)+" FROM "+qualified
        # GDAL PostgreSQL SQL-result/VRT path raises Invalid index:0 for an empty
        # binary geometry source. Build its exact empty typed schema via CSV VRT.
        if not pg_query(config,"SELECT 1 AS present FROM "+qualified+" LIMIT 1"):
            csvpath=target.parent/"empty.csv";vrt=target.parent/"empty.vrt"
            types={"int2":"Integer","int4":"Integer","int8":"Integer64","float4":"Real","float8":"Real","numeric":"Real"}
            fields=[{"name":c["name"],"type":types.get(c["type"],"String")} for c in columns if c["name"]!=geom]
            try:
                with csvpath.open("w",newline="",encoding="utf-8") as output:csv.writer(output).writerow([f["name"] for f in fields]+[name])
                _vrt(vrt,csvpath,None,name,crs,fid,fields,layer="empty")
                with gdal_bridge.cancel_scope(cancel):gdal_bridge.run("ogr2ogr.exe","-f","GPKG",str(target),str(vrt),"-nln","data","-preserve_fid","-lco","FID=_gw_source_fid","-t_srs","EPSG:4326",timeout=30,limit=100000)
            finally:csvpath.unlink(missing_ok=True);vrt.unlink(missing_ok=True)
            return
        source,env=sources._database_source(config)
        vrt=target.parent/"source.vrt";_vrt(vrt,source,sql,name,crs,fid)
        args=["-f","GPKG",str(target),str(vrt),"-nln","data","-preserve_fid","-lco","FID=_gw_source_fid","-t_srs","EPSG:4326"]
        try:
            with gdal_bridge.environment_scope(env),gdal_bridge.cancel_scope(cancel):
                gdal_bridge.run("ogr2ogr.exe",*args,timeout=600,limit=1024*1024)
        except ValueError:raise ValueError("PostgreSQL SDE几何转换失败：请核对ST_AsBinary函数权限、坐标系定义和原始FID") from None
        finally:vrt.unlink(missing_ok=True)
    else:
        def run(source):
            alias="_gw_fid_"+os.urandom(8).hex();vrt=target.parent/"pk-source.vrt"
            sql="SELECT *"+(","+qi(fid)+"::bigint AS "+qi(alias) if fid else "")+" FROM "+qualified
            args=["-f","GPKG",str(target)]
            if fid:
                _vrt(vrt,source,sql,geom if geom else None,crs,alias,geometry_encoding="Direct")
                args+=[str(vrt)]
            else:args+=[source,"-sql",sql]
            args+=["-nln","data","-preserve_fid","-lco","FID=_gw_source_fid"]
            if geom:args+=["-t_srs","EPSG:4326"]
            try:
                result=gdal_bridge.run("ogr2ogr.exe",*args,timeout=600,limit=1024*1024)
                if fid:
                    import sqlite3
                    cache=sqlite3.connect(target)
                    try:
                        present={r[1] for r in cache.execute("PRAGMA table_info(data)")}
                        if alias in present:cache.execute("ALTER TABLE data DROP COLUMN "+qi(alias))
                        cache.commit()
                    finally:cache.close()
                return result
            finally:vrt.unlink(missing_ok=True)
        with gdal_bridge.cancel_scope(cancel):sources._remote_gdal(config,run)

def _ora_columns(db,meta):
    return ora_query(db,"SELECT column_name AS name,data_type AS type,data_precision AS precision,data_scale AS scale FROM all_tab_columns WHERE owner=:owner AND table_name=:table_name ORDER BY column_id",
        {"owner":meta["schema"],"table_name":meta["table"]})
def _ora_crs(db,meta):
    geom=qi(meta["geometryColumn"]);table=qi(meta["schema"])+"."+qi(meta["table"])
    owner=qi(meta.get("geometryOwner") or "SDE")
    kind=meta.get("geometry","").lower()
    if kind=="st_geometry":
        reg=ora_query(db,"SELECT SRID FROM "+owner+".ST_GEOMETRY_COLUMNS WHERE OWNER=:owner AND TABLE_NAME=:name AND COLUMN_NAME=:col",
            {"owner":meta["schema"],"name":meta["table"],"col":meta["geometryColumn"]})
        sample=ora_query(db,"SELECT DISTINCT "+owner+".ST_SRID("+geom+") AS SRID FROM "+table+" WHERE "+geom+" IS NOT NULL AND ROWNUM<=2")
        srids={int(x["srid"]) for x in [*reg,*sample] if x.get("srid") is not None}
        if len(srids)!=1:raise ValueError("Oracle SDE坐标系缺失或混合SRID")
        refs=ora_query(db,"SELECT DEFINITION FROM "+owner+".ST_SPATIAL_REFERENCES WHERE SRID=:srid",{"srid":srids.pop()})
        if not refs or not refs[0].get("definition"):raise ValueError("Oracle SDE内部SRID没有坐标系定义")
        value=refs[0]["definition"];return value.read() if hasattr(value,"read") else str(value)
    refs=ora_query(db,"SELECT s.WKTEXT FROM ALL_SDO_GEOM_METADATA m JOIN MDSYS.CS_SRS s ON s.SRID=m.SRID WHERE m.OWNER=:owner AND m.TABLE_NAME=:table_name AND m.COLUMN_NAME=:col",
        {"owner":meta["schema"],"table_name":meta["table"],"col":meta["geometryColumn"]})
    if not refs:raise ValueError("SDO_GEOMETRY缺少坐标系元数据")
    value=refs[0]["wktext"];return value.read() if hasattr(value,"read") else str(value)
def _ora_field(column):
    kind=column["type"].upper()
    if kind=="NUMBER":
        scale=column.get("scale");precision=column.get("precision")
        if scale==0 and precision and precision<=18:return "Integer64"
        # Decimal and unconstrained NUMBER remain exact decimal text.
        return "String"
    if kind in ("BINARY_FLOAT","BINARY_DOUBLE","FLOAT"):return "Real"
    return "String"

def convert_oracle(config,item,target,cancel=None,progress=None):
    meta=item["metadata"];csvpath=target.parent/"rows.csv";vrt=target.parent/"rows.vrt"
    try:
        with oracle(config,cancel) as db:
            columns=_ora_columns(db,meta);geom=meta.get("geometryColumn");crs=_ora_crs(db,meta) if geom else ""
            fields=[c for c in columns if c["name"]!=geom]
            fid=next((c["name"] for c in fields if c["name"].upper()=="OBJECTID" and c["type"]=="NUMBER"),None)
            if True: # A field named OBJECTID is not automatically the primary key.
                keys=ora_query(db,"SELECT c.COLUMN_NAME AS name FROM ALL_CONSTRAINTS k JOIN ALL_CONS_COLUMNS c ON c.OWNER=k.OWNER AND c.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.OWNER=:owner AND k.TABLE_NAME=:table_name AND k.CONSTRAINT_TYPE IN ('P','U') AND k.STATUS='ENABLED' AND EXISTS (SELECT 1 FROM ALL_TAB_COLUMNS z WHERE z.OWNER=k.OWNER AND z.TABLE_NAME=k.TABLE_NAME AND z.COLUMN_NAME=c.COLUMN_NAME AND z.NULLABLE='N') AND (SELECT count(*) FROM ALL_CONS_COLUMNS n WHERE n.OWNER=k.OWNER AND n.CONSTRAINT_NAME=k.CONSTRAINT_NAME)=1 ORDER BY k.CONSTRAINT_TYPE",{"owner":meta["schema"],"table_name":meta["table"]})
                integer_names={c["name"] for c in fields if c["type"]=="NUMBER" and (c.get("scale") or 0)==0}
                fid=next((c["name"] for c in keys if c["name"] in integer_names),fid)
            geometry="_gw_geometry_"+os.urandom(5).hex()
            selected=[qi(c["name"]) for c in fields]
            if geom:
                function=qi(meta.get("geometryOwner") or "SDE")+".ST_ASBINARY" if meta.get("geometry","").lower()=="st_geometry" else "MDSYS.SDO_UTIL.TO_WKBGEOMETRY"
                selected.append(function+"("+qi(geom)+") AS "+qi(geometry))
            count=0
            with db.cursor() as cur,csvpath.open("w",newline="",encoding="utf-8") as output:
                cur.arraysize=500;cur.execute("SELECT "+",".join(selected)+" FROM "+qi(meta["schema"])+"."+qi(meta["table"]))
                writer=csv.writer(output,quoting=csv.QUOTE_ALL);writer.writerow([c["name"] for c in fields]+([geometry] if geom else []))
                while True:
                    if cancel is not None and cancel.is_set():raise gdal_bridge.GdalAborted("数据库读取已取消")
                    batch=cur.fetchmany(500)
                    if not batch:break
                    for row in batch:
                        values=[]
                        for value in row:
                            if hasattr(value,"read"):value=value.read()
                            if isinstance(value,(bytes,bytearray,memoryview)):value=bytes(value).hex()
                            if isinstance(value,(datetime.datetime,datetime.date)):value=value.isoformat()
                            values.append(value)
                        writer.writerow(values);count+=1
                    if progress:progress(35,"已读取 "+str(count)+" 条数据库记录")
            _vrt(vrt,csvpath,None,geometry if geom else None,crs,fid,
                 [{"name":c["name"],"type":_ora_field(c)} for c in fields],layer="rows")
            args=["-f","GPKG",str(target),str(vrt),"-nln","data","-preserve_fid","-lco","FID=_gw_source_fid"]
            if geom:args+=["-t_srs","EPSG:4326"]
            with gdal_bridge.cancel_scope(cancel):gdal_bridge.run("ogr2ogr.exe",*args,timeout=600,limit=1024*1024)
            return count
    finally:
        csvpath.unlink(missing_ok=True);vrt.unlink(missing_ok=True)
