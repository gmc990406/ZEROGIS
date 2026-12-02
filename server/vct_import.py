"""VCT import orchestration with owned, persistent GeoPackage outputs."""
from __future__ import annotations
import csv
from contextlib import closing
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import tempfile
import uuid
import xml.etree.ElementTree as ET

import gdal_bridge
import local_files
import source_inspect
import vct_format

def source(value):
    if not isinstance(value,str) or not value or len(value)>4096 or value.startswith(("\\\\","//")) or "\x00" in value:
        raise ValueError("VCT 必须是本机绝对文件路径")
    path = Path(value)
    if not path.is_absolute() or source_inspect._linked(value):
        raise ValueError("不允许相对路径、网络路径或符号链接")
    if path.suffix.casefold() not in {".vct",".xml"} or not path.is_file():
        raise ValueError("请选择存在的 VCT 或 XML 文件")
    if not 0<path.stat().st_size<=vct_format.MAX_BYTES:
        raise ValueError("VCT 文件为空或超过 64 MiB")
    return path.resolve()

def validate(params):
    if not isinstance(params,dict) or set(params)!={"path"}:
        raise ValueError("VCT 任务仅接受 path 参数")
    return {"path":str(source(params["path"]))}

def describe(value):
    path=source(value)
    with path.open("rb") as stream:
        decoded=vct_format.read_bytes(stream.read(vct_format.MAX_BYTES+1),schema_only=True)
    crs=crs_definition(decoded["metadata"])
    reference={"authority":"EPSG","code":int(crs.split(":")[1]),"name":crs} if crs.startswith("EPSG:") else {"authority":"","code":None,"name":crs}
    return {"path":str(path),"driver":"GB/T 17798 VCT","format":path.suffix.lstrip("."),
            "datasetType":"vector","sourceReadOnly":True,"crs":reference,
            "layers":[{"name":(path.stem+"_"+row["name"])[:65],"featureCode":row.get("sourceCode",row["code"]),
                       "geometry":{"point":"MultiPoint","line":"MultiLineString","polygon":"MultiPolygon"}[row["kind"]],
                       "count":None,"crs":reference,"fields":[{"name":f["name"],"type":f["type"]} for f in row["fields"]]}
                      for row in decoded["layers"]]}

def _number(meta,key,default=None):
    try:
        val = float(meta.get(key,default))
    except (ValueError,TypeError):
        raise ValueError("VCT 坐标参考参数无效："+key) from None
    if not math.isfinite(val):
        raise ValueError("VCT 坐标参考参数必须是有限数值")
    return val

def crs_definition(meta):
    kind = meta.get("coordinatesystemtype","C").upper()
    if kind not in ("D","P"):
        raise ValueError("VCT 缺少可定位的大地/投影坐标参考系，不猜测当前地图 CRS")
    if meta.get("xyunit","D" if kind=="D" else "M").upper()!=("D" if kind=="D" else "M"):
        raise ValueError("VCT 仅支持大地坐标度或投影坐标米")
    if meta.get("dim","2")=="3" and meta.get("zunit","M").upper()!="M":
        raise ValueError("VCT 高程单位必须是米")
    if meta.get("primemeridian","Greenwich").casefold()!="greenwich" or _number(meta,"primemeridianlongitude","0")!=0:
        raise ValueError("VCT 首子午线必须是 Greenwich 0 度")
    parts = meta.get("spheroid","").split(",")
    if len(parts)!=3:
        raise ValueError("VCT 缺少参考椭球数值，无法确定位置")
    try:
        a,rf = float(parts[1]),float(parts[2])
    except ValueError:
        raise ValueError("参考椭球参数不是数值") from None
    if not all(math.isfinite(v) and v>0 for v in (a,rf)):
        raise ValueError("参考椭球参数无效")
    known = {"wgs84":(4326,6378137,298.257223563),"wgs1984":(4326,6378137,298.257223563),
             "cgcs2000":(4490,6378137,298.257222101),"西安1980":(4610,6378140,298.257),"北京1954":(4214,6378245,298.3)}
    name = parts[0].casefold().replace(" ","").replace("(","").replace(")","")
    if name in known and (abs(a-known[name][1])>1e-5 or abs(rf-known[name][2])>1e-7):
        raise ValueError("参考椭球名称与数值参数不一致")
    if kind=="D":
        return "EPSG:"+str(known[name][0]) if name in known else "+proj=longlat +a=%.17g +rf=%.17g +type=crs" % (a,rf)
    if not any(token in meta.get("projection","").casefold() for token in ("高斯","gauss","transverse","横轴墨卡托")):
        raise ValueError("暂不支持或缺少 VCT 投影类型")
    raw = meta.get("parameters","").split(",")
    if len(raw)!=10 or not raw[0].strip() or not raw[6].strip():
        raise ValueError("高斯投影需十项参数，包括中央经线和东偏")
    try:
        lon,lat,k,x,y = float(raw[0]),float(raw[1] or 0),float(raw[5] or 1),float(raw[6]),float(raw[7] or 0)
    except ValueError:
        raise ValueError("高斯投影参数不是数值") from None
    if not all(math.isfinite(v) for v in (lon,lat,k,x,y)) or not -180<=lon<=180 or not -90<=lat<=90 or k<=0:
        raise ValueError("高斯投影参数无效")
    return "+proj=tmerc +lat_0=%.17g +lon_0=%.17g +k=%.17g +x_0=%.17g +y_0=%.17g +a=%.17g +rf=%.17g +units=m +type=crs" % (lat,lon,k,x,y,a,rf)

def position(point,meta):
    offset = meta.get("offset","")
    try:
        delta = [float(v) for v in offset.replace(" ",",").split(",")] if offset else [0]*len(point)
    except ValueError:
        raise ValueError("VCT 坐标偏移无效") from None
    if len(delta)!=len(point) or not all(math.isfinite(v) for v in delta):
        raise ValueError("VCT 坐标偏移维数或数值无效")
    shifted = [a+b for a,b in zip(point,delta)]
    dirs = {"E":(0,1),"W":(0,-1),"N":(1,1),"S":(1,-1)}
    x,y = meta.get("xaxisdirection","E").upper(),meta.get("yaxisdirection","N").upper()
    if x not in dirs or y not in dirs or dirs[x][0]==dirs[y][0]:
        raise ValueError("VCT 坐标轴方向无效或不垂直")
    output = shifted[:]
    for index,direction in enumerate((x,y)):
        axis,sign = dirs[direction]
        output[axis] = shifted[index]*sign
    if not all(math.isfinite(v) for v in output):
        raise ValueError("VCT 偏移后的坐标不是有限数值")
    return output

def geometry_wkt(feature,kind,meta):
    from shapely.geometry import MultiPoint,MultiLineString,Polygon,MultiPolygon
    from shapely.validation import explain_validity
    parts = [[position(p,meta) for p in part] for part in feature["parts"]]
    if kind=="point":
        geom = MultiPoint([p for part in parts for p in part])
    elif kind=="line":
        geom = MultiLineString(parts)
    else:
        rings = [Polygon(part) for part in parts]
        if any(not p.is_valid or p.is_empty or p.area<=0 for p in rings):
            raise ValueError("VCT 面边界自交、退化或无效；不自动修复源数据")
        parents = []
        for i,ring in enumerate(rings):
            containers = []
            for j,other in enumerate(rings):
                if i==j:
                    continue
                if ring.equals(other) or ring.boundary.intersects(other.boundary):
                    raise ValueError("VCT 面圈重复、相交或边界接触，无法可靠确定内外环")
                if other.contains(ring):
                    containers.append(j)
            parents.append(min(containers,key=lambda j:rings[j].area) if containers else None)
        depths = []
        for i in range(len(rings)):
            depth,seen,current = 0,set(),parents[i]
            while current is not None:
                if current in seen:
                    raise ValueError("VCT 面圈包含关系存在循环")
                seen.add(current);depth+=1;current=parents[current]
            depths.append(depth)
        polygons = [Polygon(parts[i],[parts[j] for j in range(len(parts)) if parents[j]==i and depths[j]%2==1])
                    for i in range(len(parts)) if depths[i]%2==0]
        geom = MultiPolygon(polygons)
    if geom.is_empty or not geom.is_valid:
        raise ValueError("VCT 几何无效："+explain_validity(geom))
    return geom.wkt,geom.bounds

def _home():
    configured = os.environ.get("GW_VCT_IMPORT_DIR")
    root = Path(configured) if configured else local_files.WORKSPACE/"imports"/"vct"
    if not root.is_absolute() or source_inspect._linked(root):
        raise ValueError("VCT 持久输出目录无效或包含符号链接")
    root.mkdir(parents=True,exist_ok=True)
    return root.resolve()

def discard(result):
    """Only unpublished output identified by this server's import token is removable."""
    if not isinstance(result,dict):
        return
    token = result.get("importId","")
    if not isinstance(token,str) or not re_full_token(token):
        return
    directory = _home()/("vct-"+token)
    expected = directory/"data.gpkg"
    if result.get("path")!=str(expected) or source_inspect._linked(directory):
        return
    import shutil
    import gis_core_client
    gis_core_client.release_dataset(expected)
    if directory.is_dir():
        shutil.rmtree(directory)

def re_full_token(token):
    import re
    return bool(re.fullmatch(r"[0-9a-f]{32}",token))

def navigation_bounds(envelope,crs,temporary,cancel):
    west,south,east,north=envelope
    points=[[west,south],[west,north],[east,south],[east,north]]
    source_file=Path(temporary)/"navigation.geojson"
    source_file.write_text(json.dumps({"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"MultiPoint","coordinates":points}}]}),encoding="utf-8")
    with gdal_bridge.cancel_scope(cancel):
        result=gdal_bridge.text_json("ogr2ogr.exe","-f","GeoJSON","/vsistdout/",str(source_file),
                                    "-s_srs",crs,"-t_srs","EPSG:4326","-lco","RFC7946=YES",timeout=30)
    coords=result.get("features",[{}])[0].get("geometry",{}).get("coordinates",[])
    if len(coords)!=4 or any(len(c)<2 or not all(isinstance(v,(int,float)) and math.isfinite(v) for v in c[:2]) or not -180<=c[0]<=180 or not -90<=c[1]<=90 for c in coords):
        raise ValueError("VCT 实际范围无法转换到显示坐标系")
    return [min(c[0] for c in coords),min(c[1] for c in coords),max(c[0] for c in coords),max(c[1] for c in coords)]

def convert(params,cancel=None,progress=None):
    path = source(params["path"])
    tick = progress or (lambda percent,message:None)
    vct_format.guard(cancel)
    tick(5,"读取 VCT 文件及格式")
    with path.open("rb") as stream:
        raw = stream.read(vct_format.MAX_BYTES+1)
    before = hashlib.sha256(raw).hexdigest()
    dataset = vct_format.read_bytes(raw,cancel)
    crs = crs_definition(dataset["metadata"])
    token = uuid.uuid4().hex
    directory = _home()/("vct-"+token)
    directory.mkdir(exist_ok=False)
    output = directory/"data.gpkg"
    result = {"importId":token,"path":str(output)}
    try:
        with tempfile.TemporaryDirectory(prefix="vct-",dir=os.environ.get("ZERO_TEMP_DIR") or None) as temporary:
            temp = Path(temporary)
            layers,full_bounds = [],[]
            nonempty = [layer for layer in dataset["layers"] if layer["features"]]
            for index,layer in enumerate(nonempty):
                vct_format.guard(cancel)
                tick(15+int(70*index/max(1,len(nonempty))),"写入 "+layer["name"])
                names = {f["name"].casefold() for f in layer["fields"]}
                identifier = "_vct_id"
                while identifier.casefold() in names:
                    identifier = "_"+identifier
                # OGR uses a lossless Int64 primary key, never the business OBJECTID.
                if any(f["id"]>9007199254740991 for f in layer["features"]):
                    raise ValueError("VCT 空间对象编号超过当前 WebGIS 安全 FID 范围；业务 Int8 字段不受此限制")
                source_csv = temp/("layer"+str(index)+".csv")
                vrt = temp/("layer"+str(index)+".vrt")
                internal = "vct_"+str(index+1)
                csv_columns = ["_vct_geometry",identifier]+["_vct_field_"+str(i) for i in range(len(layer["fields"]))]
                bounds = []
                with source_csv.open("w",encoding="utf-8",newline="") as stream:
                    writer = csv.writer(stream,quoting=csv.QUOTE_ALL)
                    writer.writerow(csv_columns)
                    for row in layer["features"]:
                        vct_format.guard(cancel)
                        geometry,envelope = geometry_wkt(row,layer["kind"],dataset["metadata"])
                        bounds.append(envelope)
                        writer.writerow([geometry,str(row["id"])]+["" if value is None else str(value) for value in row["values"]])
                root = ET.Element("OGRVRTDataSource")
                view = ET.SubElement(root,"OGRVRTLayer",name=internal)
                ET.SubElement(view,"SrcDataSource",relativeToVRT="0").text = str(source_csv)
                ET.SubElement(view,"SrcLayer").text = source_csv.stem
                options = ET.SubElement(view,"OpenOptions")
                ET.SubElement(options,"OOI",key="EMPTY_STRING_AS_NULL").text = "YES"
                ET.SubElement(options,"OOI",key="AUTODETECT_TYPE").text = "NO"
                ET.SubElement(view,"LayerSRS").text = crs
                ET.SubElement(view,"FID").text = identifier
                ET.SubElement(view,"GeometryField",encoding="WKT",field="_vct_geometry")
                fields = list(layer["fields"])
                ogrtypes = {"char":"String","varbin":"String","varchar":"String","int1":"Integer","int2":"Integer","int4":"Integer","int8":"Integer64",
                            "float":"Real","double":"Real","date":"Date","time":"Time","datetime":"DateTime"}
                for i,f in enumerate(fields):
                    attrs = {"name":f["name"],"src":"_vct_field_"+str(i),"type":ogrtypes[f["type"]]}
                    if f["width"]:
                        attrs["width"] = str(f["width"])
                    if f["precision"]:
                        attrs["precision"] = str(f["precision"])
                    ET.SubElement(view,"Field",attrs)
                ET.ElementTree(root).write(vrt,encoding="utf-8",xml_declaration=True)
                args = ["-f","GPKG",str(output),str(vrt),"-nln",internal,"-lco","FID="+identifier,
                        "-lco","GEOMETRY_NAME=_vct_geometry","-nlt",
                        {"point":"MULTIPOINT","line":"MULTILINESTRING","polygon":"MULTIPOLYGON"}[layer["kind"]]+("Z" if dataset["metadata"].get("dim","2")=="3" else ""),"-preserve_fid"]
                if index:
                    args += ["-update"]
                with gdal_bridge.cancel_scope(cancel):
                    gdal_bridge.run("ogr2ogr.exe",*args,timeout=120)
                # Exact counts/FIDs/Int64 values are checked against the real persistent output.
                with closing(sqlite3.connect(output)) as db, db:
                    columns = {row[1].casefold():row for row in db.execute('PRAGMA table_info("'+internal+'")')}
                    if identifier.casefold() not in columns or columns[identifier.casefold()][5]!=1:
                        raise ValueError("VCT 原始对象编号主键未正确写入")
                    query = 'SELECT "'+identifier.replace('"','""')+'"'+''.join(',"'+f["name"].replace('"','""')+'"' for f in fields)+' FROM "'+internal+'"'
                    saved = {r[0]:r[1:] for r in db.execute(query)}
                    if set(saved)!={f["id"] for f in layer["features"]}:
                        raise ValueError("VCT 写出后对象数或编号不一致")
                    for row in layer["features"]:
                        for f,a,b in zip(fields,row["values"],saved[row["id"]]):
                            if f["type"] not in {"date","time","datetime"} and a!=b:
                                raise ValueError("VCT 写出后字段值改变："+f["name"])
                    db.execute("CREATE TABLE IF NOT EXISTS zerogis_vct_sources(layer_name TEXT PRIMARY KEY,source_path TEXT,feature_code TEXT,source_sha256 TEXT)")
                    db.execute("INSERT INTO zerogis_vct_sources VALUES(?,?,?,?)",(internal,str(path),layer.get("sourceCode",layer["code"]),before))
                layers.append({"layer":internal,"name":(path.stem+"_"+layer["name"])[:65],"kind":layer["kind"],
                               "count":len(layer["features"]),"idField":identifier,"fieldCount":len(fields),"featureCode":layer.get("sourceCode",layer["code"])})
                full_bounds.extend(bounds)
            if not layers:
                raise ValueError("VCT 中没有可交付的图层")
            vct_format.guard(cancel)
            tick(95,"核对源文件与持久输出")
            vct_format.guard(cancel)
            # Check stat/content again to avoid mixing a changed source with the selected batch.
            with path.open("rb") as stream:
                checked = stream.read(vct_format.MAX_BYTES+1)
            if len(checked)>vct_format.MAX_BYTES or hashlib.sha256(checked).hexdigest()!=before:
                raise ValueError("VCT 源文件在导入过程中变化，结果已撤回")
            envelope = [min(b[0] for b in full_bounds),min(b[1] for b in full_bounds),max(b[2] for b in full_bounds),max(b[3] for b in full_bounds)]
            warnings = list(dataset["warnings"])
            for key,actual in (("extentmin",envelope[:2]),("extentmax",envelope[2:])):
                if dataset["metadata"].get(key):
                    try:
                        head = [float(v) for v in dataset["metadata"][key].replace(","," ").split()][:2]
                    except ValueError:
                        head = []
                    if len(head)!=2 or any(abs(a-b)>1e-5 for a,b in zip(head,actual)):
                        warnings.append("头部 "+key+" 与实际几何范围不一致，使用实际范围")
            result.update({"layers":layers,"source":str(path),"sourceSha256":before,"encoding":dataset["encoding"],"sourceCrs":crs,
                           "bounds":envelope,"navigationBounds":navigation_bounds(envelope,crs,temp,cancel),"warnings":warnings,"synthetic":False,"verified":True})
            vct_format.guard(cancel)
            return result
    except BaseException:
        discard(result)
        raise
