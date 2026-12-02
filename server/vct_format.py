"""Bounded GB/T 17798 text/CSDF XML decoding. Independent of Qt and QGIS."""
from __future__ import annotations
from datetime import date, datetime, time
from pathlib import Path
import math
import re
import xml.etree.ElementTree as ET

MAX_BYTES = 64 * 1024 * 1024
MAX_OBJECTS = 200000
MAX_POINTS = 2000000
MAX_FIELDS = 512
MAX_TYPES = 256
TYPES = {"char", "varchar", "varbin", "int1", "int2", "int4", "int8", "float", "double", "date", "time", "datetime"}

class VctError(ValueError):
    pass

class Cancelled(VctError):
    pass

def guard(cancel):
    if cancel is not None and cancel.is_set():
        raise Cancelled("VCT 导入已取消")

def positive(value, *, zero=False):
    try:
        n = int(value)
    except (TypeError, ValueError):
        raise VctError("对象编号或数量必须是整数") from None
    if n < (0 if zero else 1) or n > 9223372036854775807:
        raise VctError("对象编号或数量超出范围")
    return n

def field(name, kind, width="", scale=""):
    if not name or len(name) > 128 or any(ord(c) < 32 for c in name) or kind.casefold() not in TYPES:
        raise VctError("字段名称或类型无效：" + name)
    w, s = positive(width or 0, zero=True), positive(scale or 0, zero=True)
    if w > 65535 or s > 30:
        raise VctError("字段宽度或精度超出支持范围")
    return {"name":name, "type":kind.casefold(), "width":w, "precision":s}

class Document:
    def __init__(self, cancel=None):
        self.meta, self.tables, self.objects, self.rows, self.texts = {}, {}, {}, {}, {}
        self.definitions, self.warnings = [], []
        self.cancel, self.vertices = cancel, 0

    def point(self, text, separator=","):
        try:
            p = tuple(float(v) for v in (text.split(separator) if separator else text.split()))
            dim = int(self.meta.get("dim", "2"))
        except (ValueError, TypeError):
            raise VctError("坐标或维数无效") from None
        if dim not in (2,3) or len(p) != dim or not all(math.isfinite(v) for v in p):
            raise VctError("坐标必须是声明维数的有限数值")
        self.vertices += 1
        if self.vertices > MAX_POINTS:
            raise VctError("VCT 超过 200 万顶点，请拆分后导入")
        if self.vertices % 1024 == 0:
            guard(self.cancel)
        return p

    def table(self, name, fields):
        key = name.casefold()
        names = [f["name"].casefold() for f in fields]
        if not key or key in self.tables or len(names) > MAX_FIELDS or len(set(names)) != len(names):
            raise VctError("属性表或字段重复/超过 512 个字段")
        self.tables[key] = fields

    def object(self, identifier, code, kind, parts=(), refs=(), ref_kind=""):
        identifier = positive(identifier)
        if identifier in self.objects:
            raise VctError("空间对象编号重复：" + str(identifier))
        if len(self.objects) >= MAX_OBJECTS:
            raise VctError("VCT 超过 20 万对象，请拆分后导入")
        self.objects[identifier] = {"code":code.casefold(), "kind":kind, "parts":parts, "refs":refs, "ref_kind":ref_kind}

class Lines:
    def __init__(self, text):
        self.data, self.index = text.lstrip("\ufeff").splitlines(), 0

    def take(self, *, raw=False, eof=False, preserve=False):
        while self.index < len(self.data):
            value = self.data[self.index]
            self.index += 1
            if raw:
                return value
            if value.strip().casefold() == "commentbegin":
                while self.take(raw=True).strip().casefold() != "commentend":
                    pass
            elif value.strip():
                return value if preserve else value.strip()
        if eof:
            return None
        raise VctError("第 %d 行：文件意外结束" % (self.index+1))

    def peek(self):
        original = self.index
        try:
            return self.take().casefold()
        finally:
            self.index = original

    def expect(self, value):
        if self.take().casefold() != value.casefold():
            raise VctError("第 %d 行：应为 %s" % (self.index,value))

    def count(self, maximum=MAX_POINTS):
        n = positive(self.take(), zero=True)
        if n > maximum:
            raise VctError("声明数量超过资源限额")
        return n

def parse_text(text, cancel=None, schema_only=False):
    d, lines = Document(cancel), Lines(text)
    lines.expect("HeadBegin")
    while lines.peek() != "headend":
        text = lines.take()
        if ":" not in text:
            raise VctError("文件头应为 名称:值")
        key, val = text.split(":",1)
        key = key.strip().casefold()
        if key in d.meta:
            raise VctError("文件头字段重复：" + key)
        d.meta[key] = val.strip()
    lines.expect("HeadEnd")
    if d.meta.get("datamark","").casefold() != "cnsdtf-vct":
        raise VctError("不是 CNSDTF-VCT 矢量文件")
    lines.expect("FeatureCodeBegin")
    while lines.peek() != "featurecodeend":
        parts = [v.strip() for v in lines.take().split(",")]
        if len(parts) != 4:
            raise VctError("要素类型应包含编码、名称、几何类型、表名")
        d.definitions.append({"code":parts[0].casefold(),"sourceCode":parts[0],"name":parts[1] or parts[0],"kind":parts[2].casefold(),"table":parts[3].casefold()})
        if len(d.definitions) > MAX_TYPES:
            raise VctError("超过 256 个要素类型")
    lines.expect("FeatureCodeEnd")
    lines.expect("TableStructureBegin")
    while lines.peek() != "tablestructureend":
        pair = lines.take().split(",")
        if len(pair) != 2:
            raise VctError("属性表定义必须为 表名,字段数")
        count = positive(pair[1],zero=True)
        if count > MAX_FIELDS:
            raise VctError("属性字段超过 512 个")
        fields = []
        for _ in range(count):
            parts = [v.strip() for v in lines.take().split(",")]
            if not 2 <= len(parts) <= 4:
                raise VctError("字段定义不完整")
            fields.append(field(*(parts + [""]*(4-len(parts)))))
        d.table(pair[0].strip(),fields)
        lines.expect("0")
    lines.expect("TableStructureEnd")
    if schema_only:
        return d
    separator = d.meta.get("separator",",")
    if len(separator) != 1 or separator.isspace():
        raise VctError("属性分隔符必须是单个非空白字符")
    while True:
        guard(cancel)
        section = lines.take(eof=True)
        if section is None:
            break
        section = section.casefold()
        if section in {"pointbegin","linebegin","polygonbegin"}:
            kind = section[:-5]
            while lines.peek() != kind+"end":
                identifier, code = lines.take(), lines.take()
                lines.take()
                mode = lines.count()
                parts, refs, ref_kind = [], [], ""
                if kind == "point":
                    if mode not in (1,2,4):
                        raise VctError("不支持有向点或其他点类型")
                    count = lines.count() if mode == 4 else 1
                    parts = [[d.point(lines.take()) for _ in range(count)]]
                else:
                    if kind == "polygon":
                        d.point(lines.take())
                    if mode == 100:
                        ref_kind = "line"
                        if kind == "polygon":
                            form = lines.count()
                            if form not in (21,22):
                                raise VctError("间接面构成类型应为 21/22")
                            ref_kind = "line" if form == 21 else "polygon"
                        count = lines.count(MAX_OBJECTS)
                        while len(refs) < count:
                            try:
                                refs.extend(int(v.strip()) for v in lines.take().split(","))
                            except ValueError:
                                raise VctError("间接引用编号无效") from None
                        if len(refs) != count:
                            raise VctError("间接引用数量不匹配")
                    elif mode == 1:
                        for _ in range(lines.count()):
                            if lines.count() != 11:
                                raise VctError("不支持曲线/曲面，仅支持折线和简单多边形")
                            part = [d.point(lines.take()) for _ in range(lines.count())]
                            if kind == "line" and parts and part and parts[-1][-1:] == part[:1]:
                                parts[-1].extend(part[1:])
                            else:
                                parts.append(part)
                    else:
                        raise VctError("不支持的线/面特征类型")
                d.object(identifier,code,kind,parts,refs,ref_kind)
                lines.expect("0")
            lines.expect(kind+"End")
        elif section == "attributebegin":
            while lines.peek() != "attributeend":
                name = lines.take().casefold()
                if name in d.rows:
                    raise VctError("重复的属性表记录段")
                rows = []
                while lines.peek() != "tableend":
                    rows.append(lines.take(preserve=True).split(separator))
                    if len(rows) > MAX_OBJECTS:
                        raise VctError("属性记录超过资源限额")
                d.rows[name] = rows
                lines.expect("TableEnd")
            lines.expect("AttributeEnd")
        elif section == "varcharbegin":
            while lines.peek() != "varcharend":
                identifier = positive(lines.take())
                if identifier in d.texts:
                    raise VctError("变长字符串编号重复")
                body = []
                while True:
                    line = lines.take(raw=True)
                    if line == separator:
                        break
                    body.append(line)
                d.texts[identifier] = "\n".join(body)
            lines.expect("VarcharEnd")
        elif section in {"topologybegin","stylebegin"}:
            nonempty = False
            while lines.peek() != section[:-5]+"end":
                nonempty = bool(lines.take()) or nonempty
            lines.expect(section[:-5]+"End")
            if nonempty:
                d.warnings.append("附加拓扑/图形表现段未导入，空间几何和业务属性保留")
        elif section in {"solidbegin","aggregationbegin","annotationbegin"}:
            lines.expect(section[:-5]+"End")
        else:
            raise VctError("无法识别或不支持的数据段：" + section)
    return d

def _tag(e):
    return e.tag.rsplit("}",1)[-1]

def _children(e, name):
    return [node for node in e if _tag(node)==name]

def _one(e, name):
    found = _children(e,name) if e is not None else []
    if len(found)>1:
        raise VctError("XML 中重复元素：" + name)
    return found[0] if found else None

def _value(e, path, default=""):
    for name in path.split("/"):
        e = _one(e,name)
        if e is None:
            return default
    return (e.text or "").strip()

def parse_xml(raw, cancel=None, schema_only=False):
    scan = raw.replace(b"\x00",b"").upper()
    if b"<!DOCTYPE" in scan or b"<!ENTITY" in scan:
        raise VctError("VCT XML 不允许 DTD 或实体声明")
    try:
        parser = ET.XMLPullParser(events=("start","end"))
        depth = nodes = 0
        root = None
        for offset in range(0,len(raw),16384):
            guard(cancel)
            parser.feed(raw[offset:offset+16384])
            for event,node in parser.read_events():
                if event=="start":
                    if root is None:
                        root = node
                    depth += 1
                    nodes += 1
                    if depth>64 or nodes>3000000:
                        raise VctError("VCT XML 结构深度或节点数量超过资源限额")
                else:
                    depth -= 1
        parser.close()
        if root is None:
            raise VctError("VCT XML 为空")
    except (ET.ParseError, ValueError) as ex:
        raise VctError("VCT XML 格式损坏：" + str(ex)) from ex
    namespace = "{http://www.csdf.org/Schema}"
    for node in root.iter():
        if "}" in node.tag and not node.tag.startswith(namespace):
            raise VctError("不支持的 XML 命名空间")
    if _tag(root)!="dataset" or len(root)!=1 or _tag(root[0])!="vectorData":
        raise VctError("XML 不是 CSDF dataset/vectorData 矢量数据")
    d, vector = Document(cancel), root[0]
    meta = _one(vector,"vectorMetaData")
    mapping = {"version":"version","coordinateSystem":"coordinatesystemtype","dim":"dim",
               "xAxisDirection":"xaxisdirection","yAxisDirection":"yaxisdirection","xyUnit/name":"xyunit",
               "zUnit/name":"zunit","projection/type":"projection","envelope/extentMin":"extentmin","envelope/extentMax":"extentmax"}
    d.meta.update({key:_value(meta,path) for path,key in mapping.items() if _value(meta,path)})
    d.meta["spheroid"] = ",".join(_value(meta,"spheroid/"+key) for key in ("name","semiMajor","inverseFlatten"))
    d.meta["separator"] = _value(meta,"separator") or _value(meta,"separtor",",")
    if _one(meta,"separtor") is not None:
        d.warnings.append("已兼容来源 XML 的 separtor 拼写")
    if _one(meta,"offset") is not None:
        d.meta["offset"] = ",".join(_value(meta,"offset").replace(","," ").split())
    if _one(meta,"primeMeridian") is not None:
        d.meta["primemeridian"] = _value(meta,"primeMeridian/name") or _value(meta,"primeMeridian")
        d.meta["primemeridianlongitude"] = _value(meta,"primeMeridian/longitude") or _value(meta,"primeMeridian/longtitude","0")
    names = ("origin_longitude","origin_latitude","first_standard_parallel","second_standard_parallel","azimuth",
             "scale_reduction_factor","false_easting","false_northing","zone_width","zone_number")
    params = [_value(meta,"projectionParameters/"+key) for key in names]
    params[3] = params[3] or _value(meta,"projectionParameters/second_standard_parrallel")
    d.meta["parameters"] = ",".join(params)
    for group in vector:
        guard(cancel)
        name = _tag(group)
        if name=="vectorMetaData" or schema_only and name not in {"featureCodes","tableStructures"}:
            continue
        if name=="featureCodes":
            for node in group:
                if _tag(node)!="featureCode":
                    raise VctError("featureCodes 中存在不支持的定义")
                d.definitions.append({"code":_value(node,"code").casefold(),"sourceCode":_value(node,"code"),"name":_value(node,"name") or _value(node,"code"),"kind":_value(node,"geometryType").casefold(),"table":_value(node,"tableName").casefold()})
            if len(d.definitions)>MAX_TYPES:
                raise VctError("要素类型超过 256 个")
        elif name=="tableStructures":
            for node in group:
                fields = _one(node,"fields")
                if _tag(node)!="tableStructure" or fields is None:
                    raise VctError("属性表定义不完整")
                d.table(_value(node,"tableName"),[field(_value(f,"name"),_value(f,"type"),_value(f,"totalDigitals"),_value(f,"fracDigitals")) for f in fields])
        elif name in {"pointFeatures","curveFeatures","polygonFeatures"}:
            kind = {"pointFeatures":"point","curveFeatures":"line","polygonFeatures":"polygon"}[name]
            itemtag = {"point":"pointFeature","line":"curveFeature","polygon":"polygonFeature"}[kind]
            for node in group:
                if _tag(node)!=itemtag:
                    raise VctError("空间对象类型无效")
                identifier, code = _value(node,"featureProperty/featureID"), _value(node,"featureProperty/featureCode")
                parts, refs, ref_kind = [], [], ""
                if kind=="point":
                    mode = _value(node,"type","1")
                    if mode not in ("1","2","4"):
                        raise VctError("不支持的点特征类型")
                    part = [d.point(p.text or "",None) for p in _children(node,"point")]
                    if mode in ("1","2") and len(part)!=1:
                        raise VctError("独立点/结点应只有一个坐标")
                    parts = [part]
                else:
                    reference = _one(node,"referenceCurve" if kind=="line" else "referencePolygon")
                    if reference is not None:
                        ref_kind = "line"
                        if kind=="polygon":
                            if len(reference)!=1 or _tag(reference[0]) not in {"referenceCurve","referenceSurface"}:
                                raise VctError("间接面引用类型无效")
                            ref_kind = "polygon" if _tag(reference[0])=="referenceSurface" else "line"
                            reference = reference[0]
                        if any(_tag(v)!="referenceCurveID" for v in reference):
                            raise VctError("间接引用对象无效")
                        try:
                            refs = [int(v.text or "") for v in reference]
                        except ValueError:
                            raise VctError("间接引用编号无效") from None
                    else:
                        container = _one(node,"curve" if kind=="line" else "patches")
                        if container is None:
                            raise VctError("空间对象缺少几何")
                        for component in container:
                            expected = "segment" if kind=="line" else "patch"
                            if _tag(component)!=expected or len(component)!=1:
                                raise VctError("线段/面片结构无效")
                            ring = component if kind=="line" else _one(component,"ring")
                            line = _one(ring,"lineString")
                            if ring is None or len(ring)!=1 or line is None or any(_tag(v)!="point" for v in line):
                                raise VctError("不支持曲线/曲面，需要 lineString")
                            part = [d.point(v.text or "",None) for v in line]
                            if kind=="line" and parts and parts[-1][-1:]==part[:1]:
                                parts[-1].extend(part[1:])
                            else:
                                parts.append(part)
                d.object(identifier,code,kind,parts,refs,ref_kind)
        elif name=="attributeTables":
            for node in group:
                rows = _one(node,"records")
                table = _value(node,"tableName").casefold()
                if _tag(node)!="attributeTable" or rows is None or table in d.rows:
                    raise VctError("属性表记录缺失或重复")
                if any(_tag(row)!="row" for row in rows):
                    raise VctError("属性记录格式无效")
                d.rows[table] = [(row.text or "").split(d.meta["separator"]) for row in rows]
        elif name=="varchars":
            nodes = list(group)
            if len(nodes)%2:
                raise VctError("变长字符串编号与正文未配对")
            for i in range(0,len(nodes),2):
                if _tag(nodes[i])!="varcharID" or _tag(nodes[i+1])!="text":
                    raise VctError("变长字符串结构无效")
                identifier = positive(nodes[i].text)
                if identifier in d.texts:
                    raise VctError("变长字符串编号重复")
                d.texts[identifier] = nodes[i+1].text or ""
        elif name in {"topology","topoNodes","topoEdges","styles"}:
            if len(group):
                d.warnings.append("附加拓扑/图形表现段未导入，空间几何和业务属性保留")
        elif name in {"solidFeatures","annotations","annotationFeatures","aggregations","multiGeometryFeatures"}:
            if len(group):
                raise VctError("不支持的对象段：" + name)
        else:
            raise VctError("无法识别的 XML 数据段：" + name)
    return d

def typed(raw, spec, texts):
    clean, kind = raw.strip(), spec["type"]
    if not clean:
        return None
    try:
        if kind.startswith("int"):
            value = int(clean)
            bits = int(kind[3:])*8
            if not -(2**(bits-1))<=value<2**(bits-1):
                raise ValueError()
            return value
        if kind in ("float","double"):
            value = float(clean)
            if not math.isfinite(value):
                raise ValueError()
            return value
        if kind in ("date","time","datetime"):
            cls = {"date":date,"time":time,"datetime":datetime}[kind]
            return cls.fromisoformat(clean).isoformat()
        if kind=="varchar":
            return texts[positive(clean)]
        return raw
    except (ValueError, KeyError, OverflowError):
        raise VctError("字段 %s 的值不符合 %s 类型" % (spec["name"],kind)) from None

def assemble(d, schema_only=False):
    if "17798" not in d.meta.get("version",""):
        raise VctError("文件必须声明 GB/T 17798 版本")
    try:
        dim = int(d.meta.get("dim","2"))
    except ValueError:
        raise VctError("坐标维数无效") from None
    if dim not in (2,3):
        raise VctError("仅支持二维/三维坐标")
    separator = d.meta.get("separator",",")
    if len(separator)!=1 or separator.isspace():
        raise VctError("属性分隔符无效")
    definitions = {}
    for spec in d.definitions:
        if not spec["code"] or spec["code"] in definitions or spec["kind"] not in ("point","line","polygon"):
            raise VctError("要素类型编码重复或几何类型不支持")
        if spec["table"] and spec["table"] not in d.tables:
            raise VctError("要素引用未定义的属性表")
        definitions[spec["code"]] = {**spec,"fields":d.tables.get(spec["table"],[]),"features":[]}
    if not definitions:
        raise VctError("没有可导入的空间要素类型")
    if schema_only:
        return {"metadata":d.meta,"layers":list(definitions.values()),"warnings":d.warnings}
    attributes = {}
    for name,rows in d.rows.items():
        guard(d.cancel)
        if name not in d.tables:
            raise VctError("记录使用未定义的属性表")
        fields, indexed = d.tables[name], {}
        for index,row in enumerate(rows):
            if index%512==0:
                guard(d.cancel)
            if len(row)!=len(fields)+1:
                raise VctError("属性记录字段数与声明不匹配")
            identifier = positive(row[0])
            if identifier in indexed or identifier not in d.objects:
                raise VctError("属性对象编号重复或缺少对应几何")
            target = definitions.get(d.objects[identifier]["code"])
            if not target or target["table"]!=name:
                raise VctError("属性关联到了错误的对象表")
            indexed[identifier] = [typed(raw,f,d.texts) for raw,f in zip(row[1:],fields)]
        attributes[name] = indexed
    resolved = {}
    expanded_vertices = 0
    def geometry(identifier, visiting):
        nonlocal expanded_vertices
        guard(d.cancel)
        if identifier in resolved:
            return resolved[identifier]
        if identifier in visiting:
            raise VctError("空间对象存在循环引用")
        if len(visiting)>=128 or identifier not in d.objects:
            raise VctError("间接引用不存在或深度超过 128")
        item = d.objects[identifier]
        parts = [list(p) for p in item["parts"]]
        pending = []
        size = sum(len(part) for part in parts)
        for ref in item["refs"]:
            if ref==0:
                if pending:
                    parts.append(pending)
                    pending = []
                continue
            child = d.objects.get(abs(ref))
            if not child or child["kind"]!=item["ref_kind"]:
                raise VctError("间接引用编号或几何类型无效")
            source = geometry(abs(ref),visiting|{identifier})
            size += sum(len(part) for part in source)
            if size>MAX_POINTS:
                raise VctError("间接引用展开超过 200 万顶点")
            if ref<0:
                source = [list(reversed(p)) for p in reversed(source)]
            if item["ref_kind"]=="polygon":
                parts.extend(source)
            else:
                for part in source:
                    if pending and pending[-1:]==part[:1]:
                        pending.extend(part[1:])
                    else:
                        if pending:
                            parts.append(pending)
                        pending = list(part)
        if pending:
            parts.append(pending)
        minimum = {"point":1,"line":2,"polygon":4}[item["kind"]]
        if not parts or any(len(p)<minimum for p in parts):
            raise VctError("对象坐标数量不足")
        if item["kind"]=="polygon" and any(p[0]!=p[-1] for p in parts):
            raise VctError("多边形边界未闭合")
        expanded_vertices += sum(len(part) for part in parts)
        if expanded_vertices>MAX_POINTS:
            raise VctError("解析间接引用后的顶点数超过 200 万")
        resolved[identifier] = parts
        return parts
    for identifier,item in d.objects.items():
        guard(d.cancel)
        spec = definitions.get(item["code"])
        if not spec or spec["kind"]!=item["kind"]:
            raise VctError("空间对象要素类型未定义或不匹配")
        attrs = attributes.get(spec["table"],{}).get(identifier)
        if spec["table"] and attrs is None:
            raise VctError("空间对象缺少对应属性记录")
        spec["features"].append({"id":identifier,"parts":geometry(identifier,set()),"values":attrs or []})
    if not d.objects:
        raise VctError("VCT 中没有空间对象")
    return {"metadata":d.meta,"layers":list(definitions.values()),"warnings":d.warnings}

def read_bytes(raw, cancel=None, schema_only=False):
    guard(cancel)
    if not raw or len(raw)>MAX_BYTES:
        raise VctError("VCT 文件为空或超过 64 MiB")
    sniff = raw.replace(b"\x00",b"").lstrip(b"\xef\xbb\xbf\xff\xfe \t\r\n")
    if sniff.startswith(b"<"):
        d, encoding = parse_xml(raw,cancel,schema_only), "XML"
    else:
        d = None
        for encoding in ("utf-8-sig","gb18030"):
            try:
                decoded = raw.decode(encoding)
            except UnicodeDecodeError:
                continue
            d = parse_text(decoded,cancel,schema_only)
            break
        if d is None:
            raise VctError("VCT 文本编码无效，需要 UTF-8 或 GB18030")
    result = assemble(d,schema_only)
    result["encoding"] = encoding
    return result
