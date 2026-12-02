"""Read-only layer connections, protected profiles and bounded native source imports.
Uses the existing GDAL scheduler and TaskManager; no workers, logger or UI registry.
"""
from __future__ import annotations
import base64,ctypes,hashlib,ipaddress,json,math,os,re,shutil,socket,tempfile,uuid
from ctypes import wintypes
from pathlib import Path
from urllib.error import HTTPError,URLError
from urllib.parse import parse_qsl,quote,urlencode,urlsplit,urlunsplit,urljoin
from urllib.request import Request,build_opener,HTTPRedirectHandler,ProxyHandler
import xml.etree.ElementTree as ET
import gdal_bridge

MAX_XML=8*1024*1024
MAX_TILE=8*1024*1024
MAX_LAYERS=100000
MAX_RECORDS=200000
KINDS={"auto","wms","wmts","xyz","wfs","arcgis","database","arcsde"}
HEX=re.compile(r"^[a-f0-9]{32}$")
MERCATOR=20037508.342789244

class Cancelled(Exception):pass

def root():
    configured=os.environ.get("GW_LAYER_SOURCE_DIR")
    if configured:return Path(configured).resolve()
    return (Path(__file__).resolve().parents[1]/"workspace"/"sources").resolve()

def account_key(account):
    if not isinstance(account,str) or not account:raise ValueError("连接账户无效")
    return hashlib.sha256(account.encode()).hexdigest()[:32]

def _safe_text(value,limit=256,empty=True):
    if not isinstance(value,str) or len(value)>limit or any(ord(c)<32 for c in value) or (not empty and not value.strip()):
        raise ValueError("连接参数无效")
    return value.strip()

def _protected(data,decrypt=False):
    if os.name!="nt":raise ValueError("连接凭据存储需要 Windows 数据保护服务")
    class Blob(ctypes.Structure):
        _fields_=[("size",wintypes.DWORD),("data",ctypes.POINTER(ctypes.c_ubyte))]
    buffer=ctypes.create_string_buffer(data)
    source=Blob(len(data),ctypes.cast(buffer,ctypes.POINTER(ctypes.c_ubyte)));result=Blob()
    crypt=ctypes.WinDLL("crypt32",use_last_error=True);kernel=ctypes.WinDLL("kernel32",use_last_error=True)
    fn=crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.argtypes=[ctypes.POINTER(Blob),ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(Blob)]
    fn.restype=wintypes.BOOL
    kernel.LocalFree.argtypes=[ctypes.c_void_p];kernel.LocalFree.restype=ctypes.c_void_p
    if not fn(ctypes.byref(source),None,None,None,None,1,ctypes.byref(result)):
        raise ValueError("连接凭据无法由当前 Windows 账户保护或读取")
    try:return ctypes.string_at(result.data,result.size)
    finally:kernel.LocalFree(result.data)

def _json_file(path):
    if not path.is_file() or path.is_symlink() or path.stat().st_size>(64*1024*1024 if path.name=="catalog.json" else MAX_XML):raise ValueError("连接描述文件不可用")
    try:return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError,UnicodeError):raise ValueError("连接描述文件损坏") from None

def _write_json(path,value):
    with path.open("x",encoding="utf-8") as handle:json.dump(value,handle,ensure_ascii=False,separators=(",",":"))

def _profile(key,identifier):
    if not HEX.fullmatch(str(key)) or not HEX.fullmatch(str(identifier)):raise ValueError("连接标识无效")
    p=root()/key/"connections"/identifier
    for part in (root(),root()/key,root()/key/"connections",p):
        if part.is_symlink() or part.is_junction():raise ValueError("连接目录不可用")
    return p

def _config(profile):
    path=profile/"connection.dat"
    if not path.is_file() or path.is_symlink() or path.stat().st_size>65536:raise ValueError("连接凭据不可用，请重新连接")
    try:return json.loads(_protected(path.read_bytes(),True).decode())
    except (ValueError,UnicodeError):raise ValueError("连接凭据不可用，请重新连接") from None

def _url(value,*,template=False):
    text=_safe_text(value,4096,False)
    try:u=urlsplit(text);port=u.port
    except ValueError:raise ValueError("服务地址无效") from None
    if u.scheme not in ("http","https") or not u.hostname or u.username is not None or u.password is not None or u.fragment:
        raise ValueError("服务地址必须为不含内嵌用户名密码的 HTTP(S) 地址")
    if any(c in text for c in "\r\n\x00"):raise ValueError("服务地址无效")
    # Internal desktop APIs and cloud instance metadata are not map sources.
    if u.hostname.lower() in ("metadata.google.internal","metadata.azure.internal"):
        raise ValueError("此地址不是地图服务")
    try:
        addresses=socket.getaddrinfo(u.hostname,port or (443 if u.scheme=="https" else 80),type=socket.SOCK_STREAM)
        if not addresses:raise OSError()
        for address in addresses:
            ip=ipaddress.ip_address(address[4][0])
            if ip.is_link_local or ip.is_multicast or ip.is_unspecified:raise ValueError("此地址不是地图服务")
    except OSError:raise ValueError("服务主机无法解析") from None
    if template and not all(x in text for x in ("{z}","{x}","{y}")):raise ValueError("XYZ 地址必须包含 {z}、{x}、{y}")
    return text

def query(url,values):
    u=urlsplit(url);folded={k.casefold() for k in values}
    pairs=[(k,v) for k,v in parse_qsl(u.query,keep_blank_values=True) if k.casefold() not in folded]
    return urlunsplit((u.scheme,u.netloc,u.path,urlencode([*pairs,*values.items()]),""))

class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args):return None

def fetch(config,url,limit=MAX_XML,*,cancel=None):
    if cancel is not None and cancel.is_set():raise gdal_bridge.GdalAborted("服务请求已取消")
    target=_url(url)
    original=urlsplit(config["url"]);requested=urlsplit(target)
    same=(original.scheme,original.netloc)==(requested.scheme,requested.netloc)
    headers={"User-Agent":"GeoWorkspace/LayerSources","Accept-Encoding":"identity"}
    if same and (config.get("username") or config.get("password")):
        token=base64.b64encode((config.get("username","")+":"+config.get("password","")).encode()).decode()
        headers["Authorization"]="Basic "+token
    try:
        with build_opener(ProxyHandler({}),_NoRedirect()).open(Request(target,headers=headers),timeout=15) as response:
            if response.headers.get("Content-Encoding","identity").lower() not in ("","identity"):
                raise ValueError("服务返回了不支持的压缩传输")
            chunks=[];size=0
            while size<=limit:
                if cancel is not None and cancel.is_set():raise gdal_bridge.GdalAborted("服务请求已取消")
                chunk=response.read(min(16384,limit+1-size))
                if not chunk:break
                chunks.append(chunk);size+=len(chunk)
            blob=b"".join(chunks);mime=response.headers.get_content_type()
            if cancel is not None and cancel.is_set():raise gdal_bridge.GdalAborted("服务请求已取消")
            if len(blob)>limit:raise ValueError("服务响应超出读取上限")
            return blob,mime
    except HTTPError as ex:
        if ex.code in (401,403):raise ValueError("服务认证失败或当前账户没有读取权限") from None
        if 300<=ex.code<400:raise ValueError("服务发生重定向，请使用最终服务地址") from None
        raise ValueError("服务返回 HTTP "+str(ex.code)) from None
    except (URLError,TimeoutError,OSError):raise ValueError("服务连接失败或请求超时，请检查地址和网络") from None

def xml_document(blob):
    if b"<!DOCTYPE" in blob.replace(b"\x00",b"").upper() or b"<!ENTITY" in blob.replace(b"\x00",b"").upper():
        raise ValueError("不支持包含 DTD/实体的服务 XML")
    try:element=ET.fromstring(blob)
    except ET.ParseError:raise ValueError("服务能力 XML 无法解析") from None
    pending=[(element,0)];count=0
    while pending:
        node,depth=pending.pop();count+=1
        if depth>64 or count>100000:raise ValueError("服务 XML 结构超出读取上限")
        pending.extend((child,depth+1) for child in node)
    return element

def _text(node,path,default=""):
    if node is None:return default
    value=node.findtext(path)
    if value and len(value)>4096:raise ValueError("服务能力字段超出读取上限")
    return value.strip() if value else default

def _tag(node):return node.tag.rsplit("}",1)[-1]

def _box(node):
    item=node.find("./{*}WGS84BoundingBox")
    try:
        lower=[float(x) for x in _text(item,"./{*}LowerCorner").split()]
        upper=[float(x) for x in _text(item,"./{*}UpperCorner").split()]
        out=[*lower,*upper]
        if len(out)==4 and all(math.isfinite(x) for x in out) and -180<=out[0]<=out[2]<=180 and -90<=out[1]<=out[3]<=90:return out
    except (ValueError,TypeError):pass
    return None

def _item(key,name,**metadata):
    if not key or len(key)>1024 or any(ord(c)<32 for c in key):raise ValueError("服务图层标识无效")
    return {"id":key,"name":str(name or key)[:200],"metadata":metadata}

def _wmts_matrices(contents,layer):
    sets={_text(x,"./{*}Identifier"):x for x in contents.findall("./{*}TileMatrixSet")}
    for link in layer.findall("./{*}TileMatrixSetLink"):
        key=_text(link,"./{*}TileMatrixSet");node=sets.get(key)
        crs=_text(node,"./{*}SupportedCRS")
        if not re.search(r"(?:3857|900913)$",crs):continue
        matrices={}
        for matrix in node.findall("./{*}TileMatrix"):
            try:
                scale=float(_text(matrix,"./{*}ScaleDenominator"));span=scale*.00028*256
                zoom=round(math.log2(2*MERCATOR/span))
                top=[float(x) for x in _text(matrix,"./{*}TopLeftCorner").split()]
                width=int(_text(matrix,"./{*}MatrixWidth"));height=int(_text(matrix,"./{*}MatrixHeight"))
                if not 0<=zoom<=24 or abs(span-2*MERCATOR/2**zoom)>span*1e-6 or len(top)!=2 or abs(top[0]+MERCATOR)>1 or abs(top[1]-MERCATOR)>1:continue
                if int(_text(matrix,"./{*}TileWidth"))!=256 or int(_text(matrix,"./{*}TileHeight"))!=256 or width!=2**zoom or height!=2**zoom:continue
                matrices[str(zoom)]={"id":_text(matrix,"./{*}Identifier"),"width":width,"height":height}
            except (ValueError,ZeroDivisionError):continue
        if matrices:return key,matrices
    return "",{}

def catalog_service(config):
    kind=config["type"];url=config["url"]
    if kind=="arcsde":
        import arcgis_edit
        return [_item(row["id"],row["name"],schema=row["schema"],kind=row["kind"],
                      reason="由 ArcGIS .sde 连接文件指定数据库及版本") for row in arcgis_edit.catalog(config)]
    if kind=="auto":
        lower=url.lower()
        probes=(["xyz"] if all(v in url for v in ("{z}","{x}","{y}")) else ["arcgis"] if "/mapserver" in lower else ["wms","wmts","wfs","arcgis"])
        for candidate in probes:
            try:
                result=catalog_service({**config,"type":candidate});config["type"]=candidate;return result
            except ValueError:continue
        raise ValueError("无法识别服务类型，请手动选择协议")
    if kind=="xyz":
        _url(url,template=True)
        return [_item("xyz",config.get("name") or "XYZ",minZoom=0,maxZoom=22)]
    if kind=="arcgis":
        blob,_=fetch(config,query(url,{"f":"json"}))
        try:data=json.loads(blob)
        except ValueError:raise ValueError("ArcGIS 服务返回格式无效") from None
        if not isinstance(data,dict) or data.get("error") or not isinstance(data.get("layers"),list):raise ValueError("不是有效的 ArcGIS MapServer")
        if any(not isinstance(row,dict) or type(row.get("id")) is not int or row["id"]<0 for row in data["layers"]):
            raise ValueError("ArcGIS 图层目录无效")
        config["name"]=config.get("name") or data.get("mapName","ArcGIS MapServer")
        return [_item(str(x["id"]),x.get("name"),kind="raster") for x in data["layers"] if not x.get("subLayerIds")]
    document=xml_document(fetch(config,query(url,{"SERVICE":kind.upper(),"REQUEST":"GetCapabilities"}))[0])
    items=[]
    if kind=="wms":
        if _tag(document) not in ("WMS_Capabilities","WMT_MS_Capabilities"):raise ValueError("不是有效的 WMS 能力文档")
        version=_safe_text(document.attrib.get("version","1.3.0"),32,False)
        endpoint=document.find(".//{*}Request/{*}GetMap/{*}DCPType/{*}HTTP/{*}Get/{*}OnlineResource")
        if endpoint is not None:
            address=endpoint.attrib.get("{http://www.w3.org/1999/xlink}href") or endpoint.attrib.get("href")
            if address:config["mapUrl"]=_url(urljoin(url,address))
        formats=[(x.text or "").strip() for x in document.findall(".//{*}Request/{*}GetMap/{*}Format")]
        image="image/png" if "image/png" in formats else "image/jpeg" if "image/jpeg" in formats else ""
        def visit(node,inherited):
            crs=set(inherited)
            for child in node:
                if _tag(child) in ("CRS","SRS"):crs.update((child.text or "").split())
            key=_text(node,"./{*}Name")
            if key:
                chosen=next((x for x in ("EPSG:3857","EPSG:900913","CRS:84","EPSG:4326") if x in crs),"")
                items.append(_item(key,_text(node,"./{*}Title"),version=version,crs=chosen,imageFormat=image,
                                   disabled=not chosen or not image,reason="" if chosen and image else "服务未声明可用的地图坐标系或图像格式"))
            for child in node.findall("./{*}Layer"):visit(child,crs)
        top=document.find("./{*}Capability/{*}Layer")
        if top is not None:visit(top,set())
    elif kind=="wmts":
        contents=document.find("./{*}Contents")
        if contents is None:raise ValueError("不是有效的 WMTS 能力文档")
        for layer in contents.findall("./{*}Layer"):
            key=_text(layer,"./{*}Identifier");matrix,matrices=_wmts_matrices(contents,layer)
            styles=layer.findall("./{*}Style");chosen=next((x for x in styles if x.attrib.get("isDefault","").lower()=="true"),styles[0] if styles else None)
            formats=[(node.text or "").strip() for node in layer.findall("./{*}Format")]
            fmt=next((value for value in ("image/png","image/jpeg") if value in formats),"")
            for resource in layer.findall("./{*}ResourceURL"):
                if resource.attrib.get("resourceType")=="tile" and resource.attrib.get("format") in (None,"",fmt):
                    template=resource.attrib.get("template","")
                    if template:config.setdefault("tileTemplates",{})[key]=urljoin(url,template);break
            items.append(_item(key,_text(layer,"./{*}Title"),matrixSet=matrix,matrices=matrices,
                               style=_text(chosen,"./{*}Identifier"),imageFormat=fmt,bounds=_box(layer),
                               disabled=not bool(matrices) or not fmt,reason="" if matrices and fmt else "当前仅支持已核对的 WebMercator 256 像素矩阵及 PNG/JPEG 图像"))
    elif kind=="wfs":
        if _tag(document)!="WFS_Capabilities":raise ValueError("不是有效的 WFS 能力文档")
        for layer in document.findall("./{*}FeatureTypeList/{*}FeatureType"):
            items.append(_item(_text(layer,"./{*}Name"),_text(layer,"./{*}Title"),bounds=_box(layer),
                               version=_safe_text(document.attrib.get("version","2.0.0"),32,False)))
    else:raise ValueError("服务协议不支持")
    return items

def database_capabilities():
    import database_sources
    text=gdal_bridge.run("ogrinfo.exe","--formats",limit=500000).decode("utf-8",errors="replace")
    return [{"id":key,"name":label,"available":database_sources.oracle_available() if key=="oracle" else driver+" -vector-" in text,"port":port}
            for key,label,driver,port in [("postgres","PostgreSQL / SDE / PostGIS","PostgreSQL","5432"),
             ("mssql","SQL Server","MSSQLSpatial","1433"),("oracle","Oracle / SDE (11g+)","OCI","1521")]]

def _database_source(config):
    driver=config["platform"]
    escape=lambda v:"'"+str(v).replace("\\","\\\\").replace("'","\\'")+"'"
    host=config["host"];port=config["port"];database=config["database"];user=config["username"]
    if driver=="postgres":
        uri="PG:host="+escape(host)+" port="+escape(port)+" dbname="+escape(database)+" user="+escape(user)
        return uri,{"PGPASSWORD":config.get("password",""),"PGCONNECT_TIMEOUT":"10",
                    "PGOPTIONS":"-c default_transaction_read_only=on -c statement_timeout=60000"}
    if driver=="mssql":
        brace=lambda value:"{"+str(value).replace("}","}}")+"}"
        from mssql_edit import available, DRIVERS
        prefix="MSSQL:"
        if available():
            import pyodbc
            prefix+="Driver="+brace(next(name for name in DRIVERS if name in pyodbc.drivers()))+";Encrypt=yes;"
        return prefix+"server="+brace(host+","+port)+";database="+brace(database)+";UID="+brace(user)+";PWD="+brace(config.get("password",""))+";TrustServerCertificate=yes",{"MSSQLSPATIAL_LIST_ALL_TABLES":"YES"}
    raise ValueError("独立 GDAL 当前未提供 Oracle OCI 驱动")

def _remote_gdal(config,fn):
    try:
        source,settings=_database_source(config) if config["type"]=="database" else ("WFS:"+config["url"],{
            "GDAL_HTTP_USERPWD":config.get("username","")+":"+config.get("password",""),
            "GDAL_HTTP_AUTH":"BASIC","GDAL_HTTP_TIMEOUT":"15","OGR_WFS_PAGING_ALLOWED":"ON",
            "OGR_WFS_PAGE_SIZE":"1000"})
        if config["type"]=="wfs" and not config.get("username") and not config.get("password"):
            settings.pop("GDAL_HTTP_USERPWD",None);settings.pop("GDAL_HTTP_AUTH",None)
        with gdal_bridge.environment_scope(settings):return fn(source)
    except gdal_bridge.GdalAborted:raise
    except (ValueError,OSError):raise ValueError("远程图层读取失败：请检查认证、数据库/表权限、服务格式与源坐标系") from None

def catalog_database(config,databases=False):
    import database_sources
    if not any(x["id"]==config["platform"] and x["available"] for x in database_capabilities()):
        raise ValueError("当前独立 GIS 运行环境未提供此数据库驱动")
    result=database_sources.catalog(config,databases)
    if result is not None:return result
    def execute(source):
        sql="SELECT name FROM sys.databases WHERE HAS_DBACCESS(name)=1 ORDER BY name"
        if databases:return gdal_bridge.text_json("ogrinfo.exe","-ro","-json","-features",source,"-sql",sql,timeout=40,limit=MAX_XML)
        return gdal_bridge.text_json("ogrinfo.exe","-ro","-json","-so","-al","-nocount","-noextent",source,timeout=60,limit=32*1024*1024)
    raw=_remote_gdal(config,execute)
    if databases:return [str(f.get("properties",{}).get("name","")) for l in raw.get("layers",[]) for f in l.get("features",[]) if f.get("properties",{}).get("name")]
    items=[]
    for layer in raw.get("layers",[]):
        name=layer.get("name")
        if not name:continue
        schema,_,table=name.rpartition(".")
        fields=[field for field in layer.get("geometryFields",[]) if field.get("name")];geometry=fields[0] if len(fields)==1 else {}
        crs=geometry.get("coordinateSystem") or {};epsg=crs.get("id") or {}
        srid=geometry.get("srid")
        if type(srid) is not int and epsg.get("authority")=="EPSG" and type(epsg.get("code")) is int:srid=epsg["code"]
        items.append(_item(name,name,kind="vector" if fields else "table",schema=schema,table=table,
                           geometry=", ".join(field.get("type","") for field in fields),
                           geometryColumn=geometry.get("name",""),geometryType=geometry.get("type",""),
                           geometryWkt=crs.get("wkt",""),geometrySrid=srid,fidField=layer.get("fidColumnName","")))
    return items

def normalize(data,enumeration=False):
    if not isinstance(data,dict):raise ValueError("连接参数无效")
    allowed={"type","name","url","username","password","platform","host","port","database"}
    if set(data)-allowed:raise ValueError("连接包含未知参数")
    kind=_safe_text(data.get("type","auto"),20,False).lower()
    if kind not in KINDS:raise ValueError("连接类型无效")
    config={"type":kind,"name":_safe_text(data.get("name",""),65),
            "username":_safe_text(data.get("username",""),256),"password":data.get("password","")}
    if not isinstance(config["password"],str) or len(config["password"])>1024 or "\x00" in config["password"]:raise ValueError("连接密码无效")
    if kind=="database":
        config.update({k:_safe_text(data.get(k,""),256,False) for k in ("platform","host","port")})
        config["database"]=_safe_text(data.get("database",""),256,empty=enumeration)
        # Accept the ArcSDE instance notation without storing another credential format.
        match=re.fullmatch(r"sde:(postgresql|oracle11g|oracle|sqlserver):(.+)",config["host"],re.I)
        if match:
            config["platform"]={"postgresql":"postgres","sqlserver":"mssql","oracle11g":"oracle","oracle":"oracle"}[match[1].lower()]
            config["host"]=match[2]
            if config["platform"]=="oracle" and "/" in config["host"]:
                config["host"],config["database"]=config["host"].split("/",1)
        if enumeration and not config["database"]:
            config["database"]={"postgres":"postgres","mssql":"master"}.get(config["platform"],"")
        if not config["database"]:raise ValueError("请填写数据库或Oracle服务名")
        if config["platform"] not in ("postgres","mssql","oracle") or not config["port"].isdigit() or not 1<=int(config["port"])<=65535:raise ValueError("数据库平台或端口无效")
        if any(v in config["host"] for v in (";","=","/","\\","'","\"")):raise ValueError("数据库主机无效")
    elif kind=="arcsde":
        import arcgis_edit
        config["url"]=arcgis_edit.workspace_path(data.get("url"))
        config["name"]=config["name"] or Path(config["url"]).stem
    else:config["url"]=_url(data.get("url",""),template=kind=="xyz")
    return config

def connect(account,data):
    config=normalize(data)
    items=catalog_database(config) if config["type"]=="database" else catalog_service(config)
    if not items or len(items)>MAX_LAYERS:raise ValueError("没有可浏览的对象，或目录超过100,000项；请缩小账号可见范围")
    ids=set()
    for item in items:
        if item["id"] in ids:raise ValueError("服务返回了重复图层标识")
        ids.add(item["id"])
    identifier=uuid.uuid4().hex;profile=_profile(account_key(account),identifier)
    profile.mkdir(parents=True,exist_ok=False)
    try:
        with (profile/"connection.dat").open("xb") as handle:handle.write(_protected(json.dumps(config,ensure_ascii=False).encode()))
        public={"id":identifier,"type":config["type"],"name":config["name"] or ("数据库" if config["type"]=="database" else config["type"].upper()),"items":items,"defaultSchema":config.get("username",""),"platform":config.get("platform","")}
        _write_json(profile/"catalog.json",public)
        return public
    except Exception:
        shutil.rmtree(profile);raise

def saved_catalog(account, identifier=None):
    """Return only public connection metadata for this authenticated account.
    Credentials are neither decrypted nor included. Never traverse another account.
    """
    key=account_key(account)
    if identifier is not None:
        profile=_profile(key,identifier)
        raw=_json_file(profile/"catalog.json")
        if not isinstance(raw,dict) or raw.get("id")!=identifier or not isinstance(raw.get("items"),list):raise ValueError("连接目录标识不匹配")
        return {k:raw[k] for k in ("id","type","name","platform","defaultSchema","items") if k in raw}
    folder=_profile(key,"0"*32).parent
    if not folder.exists():return {"connections":[],"unavailable":0}
    connections=[];unavailable=0
    for child in sorted(folder.iterdir(),key=lambda p:p.name):
        if not HEX.fullmatch(child.name):continue
        try:
            profile=_profile(key,child.name)
            raw=_json_file(profile/"catalog.json")
            if raw.get("id")!=child.name or not isinstance(raw.get("items"),list):raise ValueError("连接目录无效")
            connections.append({"id":child.name,"type":str(raw.get("type",""))[:32],
                "name":str(raw.get("name","未命名连接"))[:65],
                "platform":str(raw.get("platform",""))[:32],"count":len(raw["items"])})
        except (ValueError,OSError,AttributeError,TypeError):unavailable+=1
    return {"connections":connections,"unavailable":unavailable}

def select(account,data):
    if not isinstance(data,dict) or set(data)!={"profile","items"} or not isinstance(data["items"],list) or not 1<=len(data["items"])<=50 or len(set(data["items"]))!=len(data["items"]):raise ValueError("请选择 1 至 50 个不同图层")
    profile=_profile(account_key(account),data["profile"]);catalog=_json_file(profile/"catalog.json")
    items={item["id"]:item for item in catalog["items"]};selected=[]
    for key in data["items"]:
        item=items.get(key)
        if not item or item["metadata"].get("disabled"):raise ValueError("所选图层不可加载")
    try:
        for key in data["items"]:
            folder=root()/account_key(account)/"sources";folder.mkdir(parents=True,exist_ok=True)
            descriptor=folder/(uuid.uuid4().hex+".gwsource.json")
            _write_json(descriptor,{"schema":"zerogis.layer-source/1","profile":data["profile"],"item":key})
            selected.append({"path":str(descriptor),"name":items[key]["name"]})
        return {"sources":selected}
    except Exception:
        for item in selected:Path(item["path"]).unlink(missing_ok=True)
        raise

def validate(params):
    if not isinstance(params,dict) or set(params)!={"path","accountKey"} or not HEX.fullmatch(str(params["accountKey"])):raise ValueError("服务任务参数无效")
    if not isinstance(params["path"],str) or not params["path"]:raise ValueError("服务来源路径无效")
    path=Path(params["path"])
    if not path.is_absolute():raise ValueError("服务来源必须为本机绝对路径")
    canonical=path.resolve()
    try:parts=canonical.relative_to(root()).parts
    except ValueError:raise ValueError("服务来源不在连接库内") from None
    if len(parts)!=3 or parts[0]!=params["accountKey"] or parts[1]!="sources" or not parts[2].endswith(".gwsource.json") or not HEX.fullmatch(parts[2].removesuffix(".gwsource.json")):
        raise ValueError("此连接来源不属于当前登录账户")
    cursor=path
    while cursor!=cursor.parent:
        if cursor.is_symlink() or cursor.is_junction():raise ValueError("服务来源目录不可用")
        cursor=cursor.parent
    item=_json_file(canonical)
    if item.get("schema")!="zerogis.layer-source/1" or not HEX.fullmatch(str(item.get("profile",""))):raise ValueError("服务来源描述无效")
    return {"path":str(canonical),"accountKey":parts[0]}

def _resolved(params):
    checked=validate(params);path=Path(checked["path"]);descriptor=_json_file(path)
    profile=_profile(checked["accountKey"],descriptor["profile"]);catalog=_json_file(profile/"catalog.json");config=_config(profile)
    item=next((x for x in catalog["items"] if x["id"]==descriptor["item"]),None)
    if not item or item["metadata"].get("disabled"):raise ValueError("服务图层不可用")
    if config["type"]=="database" and not item["metadata"].get("table"):
        # Profiles created before SDE metadata support keep their descriptors.
        candidates=[x for x in catalog_database(config) if item["id"] in (x["id"],x["name"],x["metadata"].get("schema","")+"."+x["name"])]
        if len(candidates)!=1:raise ValueError("旧连接的表无法唯一定位，请重新连接并选择schema下的表")
        item=candidates[0]
    return path,profile,config,item

def prepare(params,cancel=None,progress=None):
    path,profile,config,item=_resolved(params)
    tick=lambda n,text:progress(n,text) if progress else None
    check=lambda:(_ for _ in ()).throw(Cancelled()) if cancel and cancel.is_set() else None
    check();tick(10,"正在验证远程图层")
    if config["type"] not in ("database","wfs","arcsde"):
        parts=path.relative_to(root()).parts;descriptor=_json_file(path)
        return {"synthetic":False,"kind":"raster","name":item["name"],"descriptor":str(path),
                "tileUrl":"/api/layer-sources/tile/"+descriptor["profile"]+"/"+parts[2].removesuffix(".gwsource.json")+"/{z}/{x}/{y}",
                "bounds":item["metadata"].get("bounds"),
                "minZoom":min(map(int,item["metadata"]["matrices"])) if item["metadata"].get("matrices") else 0,
                "maxZoom":max(map(int,item["metadata"]["matrices"])) if item["metadata"].get("matrices") else 22}
    output=root()/params["accountKey"]/"imports"/uuid.uuid4().hex;output.mkdir(parents=True,exist_ok=False)
    target=output/"data.gpkg"
    try:
        tick(20,"正在只读转换远程源；取消将停止 GDAL 子进程")
        def convert(source):
            args=["-f","GPKG",str(target),source,item["id"],"-nln","data","-preserve_fid",
                  "-lco","FID=_gw_source_fid"]
            if config["type"]!="database":args+=["-limit",str(MAX_RECORDS+1)]
            if config["type"]=="wfs" or item["metadata"].get("geometry"):args+=["-t_srs","EPSG:4326"]
            return gdal_bridge.run("ogr2ogr.exe",*args,timeout=600,limit=1024*1024)
        if config["type"]=="arcsde":
            import arcgis_edit
            expected=arcgis_edit.export(config,item,target,cancel)
        elif config["type"]=="database" and config["platform"] in ("postgres","oracle"):
            import database_sources
            expected=None
            if config["platform"]=="postgres":database_sources.convert_postgres(config,item,target,cancel,tick)
            else:expected=database_sources.convert_oracle(config,item,target,cancel,tick)
        else:
            expected=None
            with gdal_bridge.cancel_scope(cancel):_remote_gdal(config,convert)
        check();tick(85,"正在核对已转换结果")
        raw=gdal_bridge.text_json("ogrinfo.exe","-ro","-json","-so",str(target),"data",timeout=30,limit=MAX_XML)
        layers=raw.get("layers",[])
        if len(layers)!=1 or type(layers[0].get("featureCount")) is not int:raise ValueError("远程转换结果无法核对")
        count=layers[0]["featureCount"]
        if config["type"]=="wfs" and count>MAX_RECORDS:raise ValueError("远程图层超过 200,000 条转换上限，整项未加载；请先在服务端筛选")
        if expected is not None and expected!=count:raise ValueError("数据库转换条数不一致，整项已撤销")
        if item["metadata"].get("kind")=="vector" and not layers[0].get("geometryFields"):
            raise ValueError("空间表转换后丢失几何，整项已撤销，不能降为属性表")
        check();tick(95,"远程只读数据已就绪")
        return {"synthetic":False,"kind":"vector","name":item["name"],"descriptor":str(path),
                "path":str(target),"layer":"data","featureCount":count,"ownedRun":str(output)}
    except Exception:
        shutil.rmtree(output);raise

def discard(result):
    owned=result.get("ownedRun")
    if not owned:return
    run=Path(owned);path=Path(result.get("path",""))
    try:parts=run.resolve().relative_to(root()).parts
    except ValueError:raise ValueError("拒绝清理非本次拥有的数据源") from None
    if len(parts)!=3 or parts[1]!="imports" or not all(HEX.fullmatch(parts[i]) for i in (0,2)) or path!=run/"data.gpkg":
        raise ValueError("拒绝清理非本次拥有的数据源")
    import gis_core_client
    gis_core_client.release_dataset(path)
    if run.exists():shutil.rmtree(run)

def describe(path):
    canonical=Path(path).resolve()
    try:key=canonical.relative_to(root()).parts[0]
    except (ValueError,IndexError):raise ValueError("服务来源不在连接库内") from None
    checked=validate({"path":str(canonical),"accountKey":key})
    spec=_json_file(canonical);profile=_profile(key,spec["profile"]);catalog=_json_file(profile/"catalog.json")
    item=next((x for x in catalog["items"] if x["id"]==spec["item"]),None)
    if not item:raise ValueError("服务图层不可用")
    return {"path":checked["path"],"format":"json","driver":catalog["type"].upper()+" connection",
            "datasetType":item["metadata"].get("kind","vector") if catalog["type"] in ("database","wfs","arcsde") else "raster","read_only":True,
            "size":canonical.stat().st_size,"layers":[],"crs":{"known":False,"authority":"","code":None,"name":"","wkt":""}}

def _tile_parameters(z,x,y):
    if any(type(n) is not int for n in (z,x,y)) or not 0<=z<=24 or not 0<=x<2**z or not 0<=y<2**z:raise ValueError("瓦片坐标无效")
    span=2*MERCATOR/2**z;west=-MERCATOR+x*span;east=west+span;north=MERCATOR-y*span;south=north-span
    return west,south,east,north

def _image(blob,mime):
    png=blob.startswith(b"\x89PNG\r\n\x1a\n");jpeg=blob.startswith(b"\xff\xd8\xff")
    if not png and not jpeg:raise ValueError("地图服务未返回有效 PNG/JPEG 图像")
    return blob,"image/png" if png else "image/jpeg"

def tile(account,profile_id,source_id,z,x,y,*,cancel=None):
    profile=_profile(account_key(account),profile_id)
    if not HEX.fullmatch(source_id):raise ValueError("服务图层标识无效")
    path=root()/account_key(account)/"sources"/(source_id+".gwsource.json")
    if _json_file(path).get("profile")!=profile_id:raise ValueError("服务图层连接不匹配")
    _,_,config,item=_resolved({"path":str(path),"accountKey":account_key(account)})
    box=_tile_parameters(z,x,y);meta=item["metadata"];kind=config["type"];url=config.get("url","")
    if kind=="xyz":
        target=url.replace("{z}",str(z)).replace("{x}",str(x)).replace("{y}",str(y))
        return _image(*fetch(config,target,MAX_TILE,cancel=cancel))
    if kind=="wmts":
        matrix=meta.get("matrices",{}).get(str(z))
        if not matrix:raise ValueError("此缩放级别不在服务矩阵范围内")
        template=config.get("tileTemplates",{}).get(item["id"])
        if template:
            replacements={"TileMatrix":matrix["id"],"TileRow":str(y),"TileCol":str(x),"TileMatrixSet":meta["matrixSet"],
                          "Style":meta.get("style",""),"Layer":item["id"]}
            target=template
            for key,value in replacements.items():target=target.replace("{"+key+"}",quote(value,safe=""))
            return _image(*fetch(config,target,MAX_TILE,cancel=cancel))
        target=query(url,{"SERVICE":"WMTS","REQUEST":"GetTile","VERSION":"1.0.0","LAYER":item["id"],
            "STYLE":meta.get("style",""),"FORMAT":meta.get("imageFormat","image/png"),"TILEMATRIXSET":meta["matrixSet"],
            "TILEMATRIX":matrix["id"],"TILEROW":str(y),"TILECOL":str(x)})
        return _image(*fetch(config,target,MAX_TILE,cancel=cancel))
    if kind=="arcgis":
        u=urlsplit(url);url=urlunsplit((u.scheme,u.netloc,u.path.rstrip("/")+"/export",u.query,""))
        target=query(url,{"f":"image","bbox":",".join(map(str,box)),"bboxSR":"3857","imageSR":"3857","size":"256,256",
                          "format":"png32","transparent":"true","layers":"show:"+item["id"]})
        return _image(*fetch(config,target,MAX_TILE,cancel=cancel))
    if kind!="wms":raise ValueError("此连接不是栅格地图服务")
    crs=meta["crs"];version=meta["version"];request_box=box
    geographic=crs in ("EPSG:4326","CRS:84")
    if geographic:
        lon=lambda value:value/MERCATOR*180
        lat=lambda value:math.degrees(2*math.atan(math.exp(value/MERCATOR*math.pi))-math.pi/2)
        request_box=(lon(box[0]),lat(box[1]),lon(box[2]),lat(box[3]))
    axis_box=(request_box[1],request_box[0],request_box[3],request_box[2]) if version.startswith("1.3") and crs=="EPSG:4326" else request_box
    values={"SERVICE":"WMS","REQUEST":"GetMap","VERSION":version,"LAYERS":item["id"],"STYLES":"",
            "FORMAT":meta["imageFormat"],"TRANSPARENT":"TRUE","WIDTH":"256","HEIGHT":"256","BBOX":",".join(map(str,axis_box))}
    values["CRS" if version.startswith("1.3") else "SRS"]=crs
    blob,mime=_image(*fetch(config,query(config.get("mapUrl",url),values),MAX_TILE,cancel=cancel))
    if not geographic:return blob,mime
    # Geographic image rows are linear in latitude. Warp them to the actual
    # WebMercator tile instead of stretching a 4326 rectangle as a 3857 image.
    with tempfile.TemporaryDirectory(prefix="gw-wms-",dir=os.environ.get("ZERO_TEMP_DIR")) as temp:
        original=Path(temp)/"source.png";vrt=Path(temp)/"source.vrt";warped=Path(temp)/"tile.tif"
        original.write_bytes(blob);w,s,e,n=request_box
        gdal_bridge.run("gdal_translate.exe","-q","-of","VRT","-a_srs","EPSG:4326","-a_ullr",str(w),str(n),str(e),str(s),str(original),str(vrt),timeout=20,limit=1024)
        gdal_bridge.run("gdalwarp.exe","-q","-t_srs","EPSG:3857","-te",*map(str,box),"-ts","256","256","-r","bilinear","-dstalpha",str(vrt),str(warped),timeout=20,limit=1024)
        blob=gdal_bridge.run("gdal_translate.exe","-q","-of","PNG",str(warped),"/vsistdout/",timeout=20,limit=MAX_TILE)
        return _image(blob,"image/png")
