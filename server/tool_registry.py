"""Read-only toolbox catalog and strict parameter validation.

The ids, categories, keywords and parameter schemas are the controlled
description of tools this process can run. Callers cannot register tools,
import arbitrary modules, or supply a schema of their own.
"""
from __future__ import annotations

import threading
import unicodedata


class SchemaRejected(ValueError):
    """Raised when a batch payload fails the server-owned schema."""


_LOCK = threading.RLock()
_FAVORITES: dict[str, set[str]] = {}

_TOOLS = (
    {
        "id": "source_inspect",
        "name": "真实图层统计",
        "category": "数据源",
        "keywords": ["图层", "统计", "gdb", "gpkg", "shp", "要素", "字段", "source_inspect"],
        "summary": "只读打开授权工作区内的 GDB、GPKG 或 SHP，返回真实图层名、要素数和字段。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "数据源",
             "format": "gis-source", "maxLength": 4096,
             "description": "项目 workspace 内的 GDB、GPKG 或 SHP 绝对路径"},
            {"name": "layer", "type": "string", "required": True, "title": "图层",
             "maxLength": 300, "description": "数据源中的图层名，必须与 OGR 图层名一致"},
        ),
    },
    {
        "id": "vector_export",
        "name": "矢量格式转换",
        "category": "转换",
        "keywords": ["导出", "转换", "geojson", "gpkg", "geopackage", "shp", "gdb", "字段", "筛选"],
        "summary": "把 workspace 内的一个矢量图层只读转换为新的 GeoPackage（保持源坐标系）或 GeoJSON（EPSG:4326）。可选输出字段和合法新名称，以及单个字段的等值筛选。比较文字只作为值。不支持表达式、多条件或任意 SQL。禁止覆盖。不写出 SHP 或 GDB。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "数据源",
             "format": "gis-source", "maxLength": 4096,
             "description": "项目 workspace 内的矢量数据源"},
            {"name": "layer", "type": "string", "required": True, "title": "图层",
             "maxLength": 300, "description": "要转换的图层名"},
            {"name": "name", "type": "string", "required": True, "title": "成果文件名",
             "maxLength": 100, "description": "以 .gpkg 或 .geojson 结尾的新文件名，不能覆盖已有文件"},
            {"name": "format", "type": "string", "required": False, "title": "目标格式",
             "enum": ["gpkg", "geojson"], "maxLength": 16,
             "description": "省略时按成果扩展名决定"},
            {"name": "parent", "type": "string", "required": False, "title": "输出目录",
             "format": "workspace-dir", "maxLength": 4096,
             "description": "省略时写入项目 workspace"},
            {"name": "fields", "type": "array", "required": False, "title": "输出字段",
             "minItems": 1, "maxItems": 32,
             "description": "省略则输出全部字段。每项必须是 OGR 元数据中的源字段，可选合法新名称。不支持表达式。",
             "items": {
                 "type": "object",
                 "parameters": (
                     {"name": "source", "type": "string", "required": True, "title": "源字段",
                      "maxLength": 200, "description": "必须与 OGR 字段名完全一致"},
                     {"name": "name", "type": "string", "required": False, "title": "新名称",
                      "maxLength": 64, "description": "省略则沿用源字段名。只允许字母、数字和下划线"},
                 ),
             }},
            {"name": "where", "type": "object", "required": False, "title": "等值筛选",
             "description": "只支持一个字段的等值比较。不支持 AND、OR、LIKE、IN、空值、空间条件和任意 SQL。",
             "parameters": (
                 {"name": "field", "type": "string", "required": True, "title": "字段",
                  "maxLength": 200, "description": "必须是 OGR 字段名"},
                 {"name": "op", "type": "string", "required": True, "title": "运算符",
                  "enum": ["="], "maxLength": 8, "description": "只允许等号"},
                 {"name": "value", "type": "string", "required": True, "title": "比较值",
                  "maxLength": 250, "description": "只作为字段值，不会当作 SQL 表达式"},
             )},
        ),
    },
    {
        "id": "vector_buffer",
        "name": "安全缓冲区",
        "category": "空间分析",
        "keywords": ["缓冲区", "buffer", "距离", "gpkg", "投影"],
        "summary": "用 GDAL 结构化缓冲区把 workspace 内的一个矢量图层写成新的 GeoPackage。距离必须是大于 0 的有限数值，单位只接受数据本身证明的投影线性单位。地理经纬度坐标系直接拒绝。源只读，不覆盖，不写 SHP 或 GDB。本批最多 5000 个要素。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "数据源",
             "format": "gis-source", "maxLength": 4096,
             "description": "项目 workspace 内的 GDB、GPKG 或 SHP。源文件只读。"},
            {"name": "layer", "type": "string", "required": True, "title": "图层",
             "maxLength": 300, "description": "要缓冲的图层名，必须与 OGR 图层名一致"},
            {"name": "distance", "type": "number", "required": True, "title": "缓冲距离",
             "exclusiveMinimum": 0, "maximum": 1000000,
             "placeholder": "投影坐标系的线性单位距离，必须大于 0",
             "description": "大于 0 的有限数值。单位是源坐标系已证明的线性单位，不会暗当成米。"},
            {"name": "name", "type": "string", "required": True, "title": "成果文件名",
             "maxLength": 100,
             "placeholder": "新的 .gpkg 文件名，不能覆盖已有文件",
             "description": "以 .gpkg 结尾的新文件名。不写 SHP 或 GDB，不覆盖已有文件。"},
            {"name": "parent", "type": "string", "required": False, "title": "输出目录",
             "format": "workspace-dir", "maxLength": 4096,
             "placeholder": "留空则写入项目 workspace",
             "description": "省略时写入项目 workspace"},
        ),
    },
    {
        "id": "vector_intersection",
        "name": "叠加相交",
        "category": "空间分析",
        "keywords": ["相交", "交集", "overlay", "intersection", "gpkg", "叠加"],
        "summary": "用 GDAL 结构化图层代数计算两个已授权矢量图层的几何交集，并写成新的 GeoPackage。两边空间参考必须完整且严格一致，不重投影。字段重名统一加 a_ 与 b_ 前缀，也可只保留元数据中的字段白名单。不接受 SQL、表达式或 where。源只读，不覆盖，不写 SHP 或 GDB。每侧最多 5000 个要素，两边要素数乘积不超过 25000。没有重叠时写出合法的 0 要素成果。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "输入数据源",
             "format": "gis-source", "maxLength": 4096,
             "placeholder": "workspace 内的第一份 GDB、GPKG 或 SHP",
             "description": "项目 workspace 内的矢量数据源。源文件只读。"},
            {"name": "layer", "type": "string", "required": True, "title": "输入图层",
             "maxLength": 300, "description": "输入图层名，必须与 OGR 图层名一致"},
            {"name": "methodPath", "type": "string", "required": True, "title": "叠加数据源",
             "format": "gis-source", "maxLength": 4096,
             "placeholder": "workspace 内的第二份 GDB、GPKG 或 SHP",
             "description": "项目 workspace 内的第二份矢量数据源。源文件只读。"},
            {"name": "methodLayer", "type": "string", "required": True, "title": "叠加图层",
             "format": "ogr-layer", "maxLength": 300,
             "description": "叠加图层名，必须与 OGR 图层名一致"},
            {"name": "name", "type": "string", "required": True, "title": "成果文件名",
             "maxLength": 100,
             "placeholder": "新的 .gpkg 文件名，不能覆盖已有文件",
             "description": "以 .gpkg 结尾的新文件名。不写 SHP 或 GDB，不覆盖已有文件。"},
            {"name": "inputFields", "type": "array", "required": False, "title": "输入字段",
             "minItems": 1, "maxItems": 32,
             "description": "省略则保留输入图层全部字段，并统一加上 a_ 前缀。每项必须是 OGR 元数据中的字段。",
             "items": {
                 "type": "object",
                 "parameters": (
                     {"name": "source", "type": "string", "required": True, "title": "源字段",
                      "maxLength": 200, "description": "必须与输入图层的 OGR 字段名完全一致"},
                 ),
             }},
            {"name": "methodFields", "type": "array", "required": False, "title": "叠加字段",
             "minItems": 1, "maxItems": 32,
             "description": "省略则保留叠加图层全部字段，并统一加上 b_ 前缀。每项必须是 OGR 元数据中的字段。",
             "items": {
                 "type": "object",
                 "parameters": (
                     {"name": "source", "type": "string", "required": True, "title": "源字段",
                      "maxLength": 200, "description": "必须与叠加图层的 OGR 字段名完全一致"},
                 ),
             }},
            {"name": "parent", "type": "string", "required": False, "title": "输出目录",
             "format": "workspace-dir", "maxLength": 4096,
             "placeholder": "留空则写入项目 workspace",
             "description": "省略时写入项目 workspace"},
        ),
    },
    {
        "id": "vector_clip",
        "name": "空间裁剪",
        "category": "空间分析",
        "keywords": ["裁剪", "clip", "掩膜", "overlay", "gpkg", "叠加"],
        "summary": "用 GDAL 结构化图层代数按面掩膜裁剪一个已授权矢量图层，并写成新的 GeoPackage。输入可以是点、线或面。掩膜必须是非空的 Polygon 或 MultiPolygon。两边空间参考必须完整且严格一致，不重投影。经纬度面积保持平方度，不会写成平方米。结果只保留输入图层字段，不复制掩膜字段。不接受 SQL、表达式或 where。源只读，不覆盖，不写 SHP 或 GDB。每侧最多 5000 个要素，两边要素数乘积不超过 25000。没有重叠时写出合法的 0 要素成果。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "输入数据源",
             "format": "gis-source", "maxLength": 4096,
             "placeholder": "workspace 内的 GDB、GPKG 或 SHP",
             "description": "被裁剪的矢量数据源。源文件只读。"},
            {"name": "layer", "type": "string", "required": True, "title": "输入图层",
             "maxLength": 300, "description": "输入图层名，必须与 OGR 图层名一致。点、线、面均可。"},
            {"name": "methodPath", "type": "string", "required": True, "title": "掩膜数据源",
             "format": "gis-source", "maxLength": 4096,
             "placeholder": "workspace 内的面图层数据源",
             "description": "掩膜矢量数据源。源文件只读。必须是面图层。"},
            {"name": "methodLayer", "type": "string", "required": True, "title": "掩膜图层",
             "format": "ogr-layer", "maxLength": 300,
             "description": "掩膜图层名，必须是非空的 Polygon 或 MultiPolygon。"},
            {"name": "name", "type": "string", "required": True, "title": "成果文件名",
             "maxLength": 100,
             "placeholder": "新的 .gpkg 文件名，不能覆盖已有文件",
             "description": "以 .gpkg 结尾的新文件名。不写 SHP 或 GDB，不覆盖已有文件。"},
            {"name": "inputFields", "type": "array", "required": False, "title": "输入字段",
             "minItems": 1, "maxItems": 32,
             "hint": "留空则保留输入图层全部字段，字段名不变。掩膜图层的字段不会复制。只允许选择 OGR 元数据中的字段，不能输入表达式或 SQL。",
             "description": "省略则保留输入图层全部字段，字段名不变。掩膜字段不会复制。每项必须是输入图层 OGR 元数据中的字段。",
             "items": {
                 "type": "object",
                 "parameters": (
                     {"name": "source", "type": "string", "required": True, "title": "源字段",
                      "maxLength": 200, "description": "必须与输入图层的 OGR 字段名完全一致"},
                 ),
             }},
            {"name": "parent", "type": "string", "required": False, "title": "输出目录",
             "format": "workspace-dir", "maxLength": 4096,
             "placeholder": "留空则写入项目 workspace",
             "description": "省略时写入项目 workspace"},
        ),
    },
    {
        "id": "raster_export",
        "name": "栅格只读转换",
        "category": "转换",
        "keywords": ["栅格", "tif", "tiff", "转换", "重投影", "raster", "gdal"],
        "summary": "把 workspace 内的一个栅格只读写成新的 GeoTIFF。省略目标坐标系时保持源坐标系；只有选择 EPSG:4326 才重投影。不覆盖已有文件，不写 SHP 或 GDB。本批上限 4096 像素、16 个波段、64 MiB。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "栅格",
             "format": "gis-source", "maxLength": 4096,
             "placeholder": "workspace 内的 tif、tiff、vrt、img 或 jp2",
             "description": "项目 workspace 内的栅格。源文件只读。"},
            {"name": "name", "type": "string", "required": True, "title": "成果文件名",
             "maxLength": 100,
             "placeholder": "新的 .tif 文件名，不能覆盖已有文件",
             "description": "以 .tif 结尾的新文件名"},
            {"name": "bands", "type": "string", "required": False, "title": "波段",
             "maxLength": 80,
             "placeholder": "留空表示全部波段，例如 1,3",
             "description": "只允许逗号分隔的波段号，不允许表达式"},
            {"name": "targetCrs", "type": "string", "required": False, "title": "目标坐标系",
             "enum": ["EPSG:4326"], "maxLength": 16,
             "description": "省略则保持源坐标系。本批只允许显式重投影到 EPSG:4326。"},
            {"name": "format", "type": "string", "required": False, "title": "目标格式",
             "enum": ["tif"], "maxLength": 16,
             "description": "省略时按成果扩展名决定，只允许 tif"},
            {"name": "parent", "type": "string", "required": False, "title": "输出目录",
             "format": "workspace-dir", "maxLength": 4096,
             "placeholder": "留空则写入项目 workspace",
             "description": "省略时写入项目 workspace"},
        ),
    },
    {
        "id": "gis_index",
        "name": "只读空间索引",
        "category": "索引",
        "keywords": ["索引", "gdb", "空间", "native"],
        "summary": "通过已有任务中心提交 C++ 只读空间索引。沿用 /api/gis-v2/index。",
        "capability": "ready",
        "synthetic": False,
        "submit": "gis-index",
        "parameters": (
            {"name": "path", "type": "string", "required": True, "title": "数据源",
             "format": "gis-source", "maxLength": 4096, "description": "已授权的矢量数据源"},
            {"name": "layer", "type": "string", "required": True, "title": "图层",
             "maxLength": 300, "description": "需要建立只读索引的图层"},
        ),
    },
    {
        "id": "inventory",
        "name": "演示图层统计",
        "category": "统计",
        "keywords": ["演示", "虚构", "inventory"],
        "summary": "统计内置演示图层的要素数量。结果来自合成 LAYERS，不能当作真实数据源。",
        "capability": "legacy",
        "synthetic": True,
        "submit": "task",
        "parameters": (),
    },
    {
        "id": "quality",
        "name": "演示几何质检",
        "category": "质检",
        "keywords": ["质检", "几何", "演示", "quality"],
        "summary": "对内置演示要素做基础几何检查。不读取外部 GDB、GPKG 或 SHP。",
        "capability": "legacy",
        "synthetic": True,
        "submit": "task",
        "parameters": (),
    },
    {
        "id": "batch_inspect",
        "name": "批量只读图层统计",
        "category": "数据源",
        "keywords": ["批量", "队列", "统计", "只读", "batch"],
        "summary": "按提交顺序串行统计最多 8 个 workspace 图层。每一项可单独完成、失败或取消。只读，不写 GDB，不执行外部命令。",
        "capability": "ready",
        "synthetic": False,
        "submit": "task",
        "parameters": (
            {"name": "items", "type": "array", "required": True, "title": "批量图层",
             "minItems": 1, "maxItems": 8,
             "description": "按顺序只读统计，最多 8 个图层",
             "items": {
                 "type": "object",
                 "parameters": (
                     {"name": "path", "type": "string", "required": True, "title": "数据源",
                      "format": "gis-source", "maxLength": 4096,
                      "description": "项目 workspace 内的 GDB、GPKG 或 SHP 绝对路径"},
                     {"name": "layer", "type": "string", "required": True, "title": "图层",
                      "maxLength": 300, "description": "数据源中的图层名"},
                 ),
             }},
        ),
    },
)


def _norm(value):
    return "".join(unicodedata.normalize("NFKC", str(value)).casefold().split())


def _require(tool_id):
    if not isinstance(tool_id, str) or not tool_id or len(tool_id) > 80:
        raise ValueError("未知工具")
    for tool in _TOOLS:
        if tool["id"] == tool_id:
            return tool
    raise ValueError("未知工具")


def _public(tool, favorite):
    return {
        "id": tool["id"],
        "name": tool["name"],
        "category": tool["category"],
        "keywords": list(tool["keywords"]),
        "summary": tool["summary"],
        "capability": tool["capability"],
        "synthetic": tool["synthetic"],
        "submit": tool["submit"],
        "favorite": favorite,
        "parameters": [dict(item) for item in tool["parameters"]],
    }


def categories():
    ordered = []
    seen = set()
    for tool in _TOOLS:
        if tool["category"] in seen:
            continue
        seen.add(tool["category"])
        ordered.append(tool["category"])
    return [{"id": name, "name": name,
             "count": sum(1 for tool in _TOOLS if tool["category"] == name)}
            for name in ordered]


def favorites(owner):
    with _LOCK:
        chosen = set(_FAVORITES.get(owner, ()))
    return [{"id": tool["id"], "name": tool["name"]}
            for tool in _TOOLS if tool["id"] in chosen]


def is_favorite(owner, tool_id):
    with _LOCK:
        return tool_id in _FAVORITES.get(owner, ())


def set_favorite(owner, tool_id, favorite):
    if not isinstance(owner, str) or not owner:
        raise ValueError("任务所有者无效")
    if not isinstance(favorite, bool):
        raise ValueError("收藏标记必须是布尔值")
    tool = _require(tool_id)
    with _LOCK:
        bag = _FAVORITES.setdefault(owner, set())
        if favorite:
            bag.add(tool["id"])
        else:
            bag.discard(tool["id"])
    return favorites(owner)


def get_public(tool_id, owner=""):
    tool = _require(tool_id)
    return _public(tool, is_favorite(owner, tool["id"]))


def query(owner, text="", category="", favorite=""):
    if not isinstance(text, str) or len(text) > 100:
        raise ValueError("搜索内容过长")
    if not isinstance(category, str) or len(category) > 40:
        raise ValueError("分类无效")
    if favorite not in ("", "0", "1"):
        raise ValueError("收藏筛选无效")
    known = {item["id"] for item in categories()}
    if category and category not in known:
        raise ValueError("未知分类")
    needle = _norm(text)
    with _LOCK:
        chosen = set(_FAVORITES.get(owner, ()))
    tools = []
    for tool in _TOOLS:
        if category and tool["category"] != category:
            continue
        if favorite == "1" and tool["id"] not in chosen:
            continue
        if needle:
            blob = _norm(" ".join([tool["id"], tool["name"], tool["category"],
                                   tool["summary"], *tool["keywords"]]))
            if needle not in blob:
                continue
        tools.append(_public(tool, tool["id"] in chosen))
    return {"tools": tools, "categories": categories(), "favorites": favorites(owner),
            "total": len(_TOOLS), "matched": len(tools)}


def _coerce(spec, value):
    kind = spec["type"]
    name = spec["name"]
    if kind == "string":
        if not isinstance(value, str):
            raise ValueError(f"参数 {name} 类型必须为 string")
        if any(ord(ch) < 32 for ch in value):
            raise ValueError(f"参数 {name} 包含非法字符")
        limit = spec.get("maxLength", 4096)
        if len(value) > limit:
            raise ValueError(f"参数 {name} 超出长度限制")
        text = value.strip()
        if spec.get("required") and not text:
            raise ValueError(f"参数 {name} 不能为空")
        if "minLength" in spec and len(text) < spec["minLength"]:
            raise ValueError(f"参数 {name} 长度不足")
        allowed = spec.get("enum")
        if allowed is not None and text not in allowed:
            raise ValueError(f"参数 {name} 不在允许值内")
        return text
    if kind == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"参数 {name} 类型必须为 integer")
        if "minimum" in spec and value < spec["minimum"]:
            raise ValueError(f"参数 {name} 小于下限")
        if "maximum" in spec and value > spec["maximum"]:
            raise ValueError(f"参数 {name} 大于上限")
        return value
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"参数 {name} 类型必须为 number")
        if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
            raise ValueError(f"参数 {name} 必须是有限数值")
        if "minimum" in spec and value < spec["minimum"]:
            raise ValueError(f"参数 {name} 小于下限")
        if "exclusiveMinimum" in spec and value <= spec["exclusiveMinimum"]:
            raise ValueError(f"参数 {name} 必须大于 {spec['exclusiveMinimum']}")
        if "maximum" in spec and value > spec["maximum"]:
            raise ValueError(f"参数 {name} 大于上限")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise ValueError(f"参数 {name} 类型必须为 boolean")
        return value
    if kind == "object":
        if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
            raise ValueError(f"参数 {name} 类型必须为 object")
        return validate_schema(spec.get("parameters") or (), value)
    if kind == "array":
        if not isinstance(value, list):
            raise ValueError(f"参数 {name} 类型必须为 array")
        minimum = spec.get("minItems", 0)
        maximum = spec.get("maxItems", 8)
        if len(value) < minimum:
            raise ValueError(f"参数 {name} 数量不足")
        if len(value) > maximum:
            raise ValueError(f"参数 {name} 超过数量上限")
        item_spec = spec.get("items")
        if not isinstance(item_spec, dict):
            raise ValueError(f"参数 {name} 缺少条目声明")
        cleaned = []
        for index, item in enumerate(value):
            nested = dict(item_spec)
            nested["name"] = f"{name}[{index}]"
            cleaned.append(_coerce(nested, item))
        return cleaned
    raise ValueError(f"参数 {name} 使用了未支持的类型")


def validate_schema(parameters, params):
    """Validate params against an explicit schema. Unknown keys are rejected."""
    if params is None:
        params = {}
    if not isinstance(params, dict) or any(not isinstance(key, str) for key in params):
        raise ValueError("参数必须是对象")
    known = {item["name"] for item in parameters}
    extra = sorted(key for key in params if key not in known)
    if extra:
        raise ValueError("存在未声明参数：" + ",".join(extra))
    cleaned = {}
    for spec in parameters:
        name = spec["name"]
        if name not in params or params[name] is None:
            if spec.get("required"):
                raise ValueError("缺少参数：" + name)
            continue
        cleaned[name] = _coerce(spec, params[name])
    return cleaned


def validate(tool_id, params):
    tool = _require(tool_id)
    if tool["capability"] == "unavailable":
        raise ValueError("工具当前不可用")
    return validate_schema(tool["parameters"], params)
