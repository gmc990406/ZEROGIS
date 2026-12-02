"""Standard GIS layer definition and style format serializers/parsers.

Supports ZEROGIS (.zglayer), QGIS Layer Definition (.qlr), ArcGIS Pro Layer
Document (.lyrx CIM JSON), QGIS Layer Style (.qml), and OGC SLD (.sld) with
strict path, schema, and XXE XML validation.
"""
from __future__ import annotations

import json
import re
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

import project_store

SAVE_DEFINITION_SUFFIXES = (".zglayer", ".qlr", ".lyrx", ".qml", ".sld")
OPEN_DEFINITION_SUFFIXES = (".zglayer", ".qlr", ".lyrx")
STYLE_ONLY_SUFFIXES = frozenset({".qml", ".sld"})

_UNSAFE_XML_DECL_RE = re.compile(rb"<!\s*(ENTITY|ELEMENT|ATTLIST|NOTATION)\b", re.IGNORECASE)
_DOCTYPE_INTERNAL_RE = re.compile(rb"<!\s*DOCTYPE\b[^>\[]*\[", re.IGNORECASE)


def _clamp(value, lo, hi, default):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    if n != n:
        return default
    return max(lo, min(hi, n))


def _hex_to_rgb(color_hex):
    s = str(color_hex or "#4f9ed9").strip().lstrip("#")
    if len(s) != 6:
        s = "4f9ed9"
    try:
        return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
    except ValueError:
        return 79, 158, 217


def _rgb_to_hex(r, g, b):
    return f"#{max(0, min(255, int(r))):02x}{max(0, min(255, int(g))):02x}{max(0, min(255, int(b))):02x}"


def _qgis_rgba(color_hex, alpha_255=255):
    r, g, b = _hex_to_rgb(color_hex)
    return f"{r},{g},{b},{max(0, min(255, int(alpha_255)))}"


def _cim_rgba(color_hex, opacity=1.0):
    r, g, b = _hex_to_rgb(color_hex)
    return [r, g, b, round(_clamp(opacity, 0.0, 1.0, 1.0) * 100)]


def _parse_qgis_color(text, fallback="#4f9ed9"):
    s = str(text or "").strip()
    if re.fullmatch(r"#[0-9a-f]{6}", s, re.IGNORECASE):
        return s.lower(), 1.0
    m = re.fullmatch(r"(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d{1,3}))?", s)
    if not m:
        return fallback, 1.0
    r, g, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
    a = int(m.group(4)) if m.group(4) is not None else 255
    return _rgb_to_hex(r, g, b), round(_clamp(a / 255.0, 0.0, 1.0, 1.0), 4)


def _parse_cim_color(arr, fallback="#4f9ed9"):
    if isinstance(arr, list) and len(arr) >= 3 and all(isinstance(x, (int, float)) for x in arr[:3]):
        hx = _rgb_to_hex(arr[0], arr[1], arr[2])
        op = _clamp((arr[3] / 100.0) if len(arr) >= 4 else 1.0, 0.0, 1.0, 1.0)
        return hx, round(op, 4)
    return fallback, 1.0


def _px_to_mm(px):
    return round(float(px) * 25.4 / 96.0, 4)


def _mm_to_px(mm):
    return round(float(mm) * 96.0 / 25.4, 2)


def _xe(val):
    return xml_escape("" if val is None else str(val), {'"': "&quot;", "'": "&apos;"})


def _safe_xml_root(raw_bytes):
    if _UNSAFE_XML_DECL_RE.search(raw_bytes) or _DOCTYPE_INTERNAL_RE.search(raw_bytes):
        raise ValueError("XML 包含禁止的实体声明或内部 DTD 子集")
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as ex:
        raise ValueError("图层 XML 文件不是有效的 UTF-8 编码") from ex
    try:
        return ET.fromstring(text)
    except ET.ParseError as ex:
        raise ValueError(f"图层 XML 结构解析失败：{ex}") from ex


def _local_name(tag):
    return tag.split("}", 1)[1] if "}" in tag else tag


def _find_desc(elem, name):
    for node in elem.iter():
        if _local_name(node.tag) == name:
            return node
    return None


def _find_all_desc(elem, name):
    return [node for node in elem.iter() if _local_name(node.tag) == name]


def _qgis_symbol_xml(sym_id, kind, color, opacity, weight, radius, dec=None):
    dec = dec or {}
    sym_type = {"point": "marker", "line": "line", "polygon": "fill"}[kind]
    layer_cls = {"point": "SimpleMarker", "line": "SimpleLine", "polygon": "SimpleFill"}[kind]
    dash_map = {"solid": "solid", "dash": "dash", "dashed": "dash", "dot": "dot", "dotted": "dot", "dashdot": "dash dot"}
    pat_map = {"solid": "solid", "diagonal": "b_diagonal", "crosshatch": "cross", "dots": "dense5"}
    opts = {}
    if kind == "point":
        opts = {
            "color": _qgis_rgba(color),
            "name": str(dec.get("marker") or "circle"),
            "size": str(_px_to_mm(float(radius) * 2)),
            "size_unit": "MM",
            "outline_color": _qgis_rgba(dec.get("strokeColor") or "#ffffff"),
            "outline_width": str(_px_to_mm(dec.get("strokeWidth") or 1)),
            "outline_width_unit": "MM",
        }
    elif kind == "line":
        opts = {
            "line_color": _qgis_rgba(color),
            "line_width": str(_px_to_mm(weight)),
            "line_width_unit": "MM",
            "line_style": dash_map.get(str(dec.get("dash") or "solid"), "solid"),
        }
    else:
        opts = {
            "color": _qgis_rgba(color),
            "style": pat_map.get(str(dec.get("pattern") or "solid"), "solid"),
            "outline_color": _qgis_rgba(dec.get("strokeColor") or "#ffffff"),
            "outline_width": str(_px_to_mm(dec.get("strokeWidth") or 1)),
            "outline_width_unit": "MM",
            "outline_style": dash_map.get(str(dec.get("dash") or "solid"), "solid"),
        }
    opt_tags = "".join(
        f'<Option name="{_xe(k)}" type="QString" value="{_xe(v)}"/>' for k, v in opts.items()
    )
    return (
        f'<symbol name="{_xe(sym_id)}" type="{sym_type}" alpha="{_clamp(opacity, 0.0, 1.0, 1.0):.4f}" clip_to_extent="1">'
        f'<layer class="{layer_cls}" enabled="1" pass="0"><Option type="Map">{opt_tags}</Option></layer>'
        f"</symbol>"
    )


def _qgis_renderer_xml(layer):
    kind = layer["kind"]
    if kind not in ("point", "line", "polygon"):
        return ""
    st = layer["style"]
    opacity = _clamp(st.get("opacity"), 0.0, 1.0, 0.7)
    weight = _clamp(st.get("weight"), 0.25, 16.0, 1.4)
    radius = _clamp(st.get("radius"), 1.0, 30.0, 5.5)
    dec = st.get("decoration") or {}

    cat = st.get("categorized")
    adv = st.get("advanced")
    if cat and isinstance(cat, dict):
        field = cat.get("field", "")
        items = cat.get("items") or []
        fallback = cat.get("fallback") or st["color"]
        syms = [_qgis_symbol_xml(i, kind, it["color"], opacity, weight, radius, dec) for i, it in enumerate(items)]
        cats = [
            f'<category value="{_xe(it["value"])}" symbol="{i}" render="true" label="{_xe(it["value"])}"/>'
            for i, it in enumerate(items)
        ]
        syms.append(_qgis_symbol_xml(len(items), kind, fallback, opacity, weight, radius, dec))
        cats.append(f'<category value="" symbol="{len(items)}" render="true" label="其他值"/>')
        return (
            f'<renderer-v2 type="categorizedSymbol" attr="{_xe(field)}" symbollevels="0">'
            f'<categories>{"".join(cats)}</categories><symbols>{"".join(syms)}</symbols>'
            f"</renderer-v2>"
        )

    if adv and isinstance(adv, dict) and adv.get("mode") in ("graduatedColor", "graduatedSymbol"):
        field = adv.get("field", "")
        cuts = adv.get("cuts") or []
        mode = adv["mode"]
        values = adv.get("colors" if mode == "graduatedColor" else "sizes") or []
        bounds = [-1e12, *cuts, 1e12]
        syms, ranges = [], []
        for idx, val in enumerate(values):
            c = val if mode == "graduatedColor" else st["color"]
            r = val if (mode == "graduatedSymbol" and kind == "point") else radius
            w = val if (mode == "graduatedSymbol" and kind == "line") else weight
            syms.append(_qgis_symbol_xml(idx, kind, c, opacity, w, r, dec))
            lo, hi = bounds[idx], bounds[idx + 1]
            ranges.append(
                f'<range lower="{lo}" upper="{hi}" symbol="{idx}" render="true" label="{lo} - {hi}"/>'
            )
        return (
            f'<renderer-v2 type="graduatedSymbol" attr="{_xe(field)}" symbollevels="0">'
            f'<ranges>{"".join(ranges)}</ranges><symbols>{"".join(syms)}</symbols>'
            f"</renderer-v2>"
        )

    if adv and isinstance(adv, dict) and adv.get("mode") == "rules":
        field = adv.get("field", "")
        rules = adv.get("rules") or []
        fallback = adv.get("fallback") or st["color"]
        syms, rule_tags = [], []
        for idx, rule in enumerate(rules):
            op = rule.get("op", "==")
            val = rule.get("value", "")
            q_op = "=" if op == "==" else ("<>" if op == "!=" else op)
            literal = str(val) if adv.get("numeric") else "'" + str(val).replace("'", "''") + "'"
            expr = f'"{field}" {q_op} {literal}'
            syms.append(_qgis_symbol_xml(idx, kind, rule.get("color", st["color"]), opacity, weight, radius, dec))
            rule_tags.append(f'<rule filter="{_xe(expr)}" symbol="{idx}" label="{_xe(expr)}"/>')
        fb_idx = len(rules)
        syms.append(_qgis_symbol_xml(fb_idx, kind, fallback, opacity, weight, radius, dec))
        rule_tags.append(f'<rule checkstate="1" symbol="{fb_idx}" label="ELSE"/>')
        return (
            f'<renderer-v2 type="RuleRenderer" symbollevels="0">'
            f'<rules key="rules">{"".join(rule_tags)}</rules><symbols>{"".join(syms)}</symbols>'
            f"</renderer-v2>"
        )

    return (
        f'<renderer-v2 type="singleSymbol" symbollevels="0">'
        f'<symbols>{_qgis_symbol_xml(0, kind, st["color"], opacity, weight, radius, dec)}</symbols>'
        f"</renderer-v2>"
    )


def _qgis_labeling_xml(layer):
    lbl = layer["style"].get("labeling")
    if not isinstance(lbl, dict):
        return ""
    enabled = "1" if lbl.get("enabled") else "0"
    field = lbl.get("field") or ""
    expr = lbl.get("expression") or ""
    is_expr = "1" if expr else "0"
    display_field = expr if expr else field
    font_size = _clamp(lbl.get("size"), 9, 28, 12)
    text_rgb = _qgis_rgba(lbl.get("color") or "#1e293b")
    buf_rgb = _qgis_rgba(lbl.get("halo") or "#ffffff")
    buf_size = _px_to_mm(_clamp(lbl.get("haloWidth"), 0, 5, 1))
    return (
        f'<labeling type="simple">'
        f'<settings calloutType="simple">'
        f'<text-style fieldName="{_xe(display_field)}" isExpression="{is_expr}" '
        f'fontSize="{font_size}" fontSizeUnit="Point" textColor="{text_rgb}" fontWeight="50">'
        f'<text-buffer bufferDraw="{1 if buf_size > 0 else 0}" bufferSize="{buf_size}" bufferSizeUnits="MM" bufferColor="{buf_rgb}"/>'
        f'</text-style>'
        f'<rendering enabled="{enabled}" priority="{int(lbl.get("priority") or 5)}" zIndex="0"/>'
        f"</settings></labeling>"
    )


def _qgis_srs_xml(source_crs):
    if isinstance(source_crs, dict) and source_crs.get("authority") and source_crs.get("code"):
        authid = f"{source_crs['authority']}:{source_crs['code']}"
        desc = source_crs.get("wkt_name") or authid
        return f"<srs><spatialrefsys><authid>{_xe(authid)}</authid><description>{_xe(desc)}</description></spatialrefsys></srs>"
    return "<srs><spatialrefsys><authid></authid><description></description></spatialrefsys></srs>"


def serialize_zglayer(layer):
    doc = {"type": "ZEROGIS_LAYER", "version": 1, "layer": layer}
    return json.dumps(doc, ensure_ascii=False, allow_nan=False, indent=2).encode("utf-8")


def serialize_qlr(layer, source_path_for_file: str):
    src = layer["source"]
    fmt = src["format"].lower()
    sub = src.get("layer") or ""
    datasource = f"{source_path_for_file}|layername={sub}" if (fmt in ("gdb", "gpkg", "sqlite", "db") and sub) else source_path_for_file
    kind = layer["kind"]
    is_raster = kind == "raster"
    provider = "gdal" if is_raster else "ogr"
    checked = "Qt::Checked" if layer.get("visible", True) else "Qt::Unchecked"
    sr = layer.get("scale_range") or {}
    has_scale = "1" if (sr.get("far") or sr.get("near")) else "0"
    min_scale = int(sr.get("far") or 0)
    max_scale = int(sr.get("near") or 0)
    layer_uid = f'{re.sub(r"[^A-Za-z0-9_]", "_", str(layer.get("id") or "layer"))[:48]}_{uuid.uuid4().hex[:8]}'
    spec_json = json.dumps(layer, ensure_ascii=False, separators=(",", ":"))

    if is_raster:
        opacity = _clamp(layer["style"].get("opacity"), 0.0, 1.0, 1.0)
        rtype = "singlebandpseudocolor" if layer["style"].get("raster_mode") == "dem" else "multibandcolor"
        body = (
            f'<maplayer type="raster" hasScaleBasedVisibilityFlag="{has_scale}" minimumScale="{min_scale}" maximumScale="{max_scale}" autoRefreshEnabled="0">'
            f'<id>{_xe(layer_uid)}</id>'
            f'<datasource>{_xe(datasource)}</datasource>'
            f'<layername>{_xe(layer["name"])}</layername>'
            f'{_qgis_srs_xml(layer.get("source_crs"))}'
            f'<provider>{provider}</provider>'
            f'<pipe><rasterrenderer opacity="{opacity:.4f}" type="{rtype}" alphaBand="-1" nodataColor=""/></pipe>'
            f'<customproperties><Option type="Map"><Option name="zerogis/layer_spec_v1" type="QString" value="{_xe(spec_json)}"/></Option></customproperties>'
            f'</maplayer>'
        )
    else:
        geom_attr = {"point": "Point", "line": "Line", "polygon": "Polygon"}.get(kind, "Polygon")
        body = (
            f'<maplayer type="vector" geometry="{geom_attr}" hasScaleBasedVisibilityFlag="{has_scale}" minimumScale="{min_scale}" maximumScale="{max_scale}" readOnly="1">'
            f'<id>{_xe(layer_uid)}</id>'
            f'<datasource>{_xe(datasource)}</datasource>'
            f'<layername>{_xe(layer["name"])}</layername>'
            f'{_qgis_srs_xml(layer.get("source_crs"))}'
            f'<provider encoding="UTF-8">{provider}</provider>'
            f'{_qgis_renderer_xml(layer)}'
            f'{_qgis_labeling_xml(layer)}'
            f'<customproperties><Option type="Map"><Option name="zerogis/layer_spec_v1" type="QString" value="{_xe(spec_json)}"/></Option></customproperties>'
            f'</maplayer>'
        )

    xml_text = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE qgis-layer-definition>\n'
        '<qlr>\n'
        '  <layer-tree-group expanded="1" checked="Qt::Checked" name="">\n'
        f'    <layer-tree-layer id="{_xe(layer_uid)}" name="{_xe(layer["name"])}" checked="{checked}" providerKey="{provider}" source="{_xe(datasource)}" expanded="1"/>\n'
        '  </layer-tree-group>\n'
        f'  <maplayers>{body}</maplayers>\n'
        '</qlr>\n'
    )
    return xml_text.encode("utf-8")


def serialize_qml(layer):
    if layer["kind"] not in ("point", "line", "polygon"):
        raise ValueError("QGIS 样式 (.qml) 当前仅支持矢量图层，请使用 .qlr、.lyrx 或 .zglayer")
    sr = layer.get("scale_range") or {}
    has_scale = "1" if (sr.get("far") or sr.get("near")) else "0"
    min_scale = int(sr.get("far") or 0)
    max_scale = int(sr.get("near") or 0)
    geom_idx = {"point": "0", "line": "1", "polygon": "2"}.get(layer["kind"], "2")
    xml_text = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE qgis PUBLIC "http://mrcc.com/qgis.dtd" "SYSTEM">\n'
        f'<qgis version="3.34.0-ZEROGIS" hasScaleBasedVisibilityFlag="{has_scale}" minScale="{min_scale}" maxScale="{max_scale}" styleCategories="Symbology|Labeling|Rendering">\n'
        f'  <layerGeometryType>{geom_idx}</layerGeometryType>\n'
        f'  {_qgis_renderer_xml(layer)}\n'
        f'  {_qgis_labeling_xml(layer)}\n'
        '</qgis>\n'
    )
    return xml_text.encode("utf-8")


def _sld_symbolizer(kind, color, opacity, weight, radius, dec=None):
    dec = dec or {}
    param = lambda k, v: f'<se:SvgParameter name="{_xe(k)}">{_xe(v)}</se:SvgParameter>'
    dash_map = {"dash": "3 2", "dashed": "3 2", "dot": "1 2", "dotted": "1 2", "dashdot": "3 1 1 1"}
    dash_val = dash_map.get(str(dec.get("dash") or "solid"), "")
    stroke = (
        lambda sc, sw, op=1.0: f'<se:Stroke>{param("stroke", sc)}{param("stroke-width", sw)}{param("stroke-opacity", round(op, 4))}'
        + (param("stroke-dasharray", dash_val) if dash_val else "")
        + "</se:Stroke>"
    )
    if kind == "point":
        marker = str(dec.get("marker") or "circle")
        return (
            f'<se:PointSymbolizer><se:Graphic><se:Mark>'
            f'<se:WellKnownName>{_xe(marker)}</se:WellKnownName>'
            f'<se:Fill>{param("fill", color)}{param("fill-opacity", round(opacity, 4))}</se:Fill>'
            f'<se:Stroke>{param("stroke", dec.get("strokeColor") or "#ffffff")}{param("stroke-width", dec.get("strokeWidth") or 1)}</se:Stroke>'
            f'</se:Mark><se:Size>{round(float(radius) * 2, 2)}</se:Size></se:Graphic></se:PointSymbolizer>'
        )
    if kind == "line":
        return f'<se:LineSymbolizer>{stroke(color, weight, opacity)}</se:LineSymbolizer>'
    return (
        f'<se:PolygonSymbolizer>'
        f'<se:Fill>{param("fill", color)}{param("fill-opacity", round(opacity, 4))}</se:Fill>'
        f'{stroke(dec.get("strokeColor") or "#ffffff", dec.get("strokeWidth") or 1)}'
        f'</se:PolygonSymbolizer>'
    )


def serialize_sld(layer):
    if layer["kind"] not in ("point", "line", "polygon"):
        raise ValueError("OGC SLD (.sld) 样式文件当前仅支持矢量图层，请使用 .qlr、.lyrx 或 .zglayer")
    kind = layer["kind"]
    st = layer["style"]
    opacity = _clamp(st.get("opacity"), 0.0, 1.0, 0.7)
    weight = _clamp(st.get("weight"), 0.25, 16.0, 1.4)
    radius = _clamp(st.get("radius"), 1.0, 30.0, 5.5)
    dec = st.get("decoration") or {}
    rules_xml = []
    cat = st.get("categorized")
    adv = st.get("advanced")

    if cat and isinstance(cat, dict):
        field = cat.get("field", "")
        for it in cat.get("items") or []:
            sym = _sld_symbolizer(kind, it["color"], opacity, weight, radius, dec)
            flt = (
                f'<ogc:Filter><ogc:PropertyIsEqualTo>'
                f'<ogc:PropertyName>{_xe(field)}</ogc:PropertyName>'
                f'<ogc:Literal>{_xe(it["value"])}</ogc:Literal>'
                f'</ogc:PropertyIsEqualTo></ogc:Filter>'
            )
            rules_xml.append(f'<se:Rule><se:Name>{_xe(it["value"])}</se:Name>{flt}{sym}</se:Rule>')
        fb = cat.get("fallback") or st["color"]
        rules_xml.append(f'<se:Rule><se:Name>其他值</se:Name><se:ElseFilter/>{_sld_symbolizer(kind, fb, opacity, weight, radius, dec)}</se:Rule>')
    elif adv and isinstance(adv, dict) and adv.get("mode") in ("graduatedColor", "graduatedSymbol"):
        field = adv.get("field", "")
        cuts = adv.get("cuts") or []
        mode = adv["mode"]
        values = adv.get("colors" if mode == "graduatedColor" else "sizes") or []
        bounds = [-1e12, *cuts, 1e12]
        for idx, val in enumerate(values):
            c = val if mode == "graduatedColor" else st["color"]
            r = val if (mode == "graduatedSymbol" and kind == "point") else radius
            w = val if (mode == "graduatedSymbol" and kind == "line") else weight
            lo, hi = bounds[idx], bounds[idx + 1]
            flt = (
                f'<ogc:Filter><ogc:And>'
                f'<ogc:PropertyIsGreaterThanOrEqualTo><ogc:PropertyName>{_xe(field)}</ogc:PropertyName><ogc:Literal>{lo}</ogc:Literal></ogc:PropertyIsGreaterThanOrEqualTo>'
                f'<ogc:PropertyIsLessThan><ogc:PropertyName>{_xe(field)}</ogc:PropertyName><ogc:Literal>{hi}</ogc:Literal></ogc:PropertyIsLessThan>'
                f'</ogc:And></ogc:Filter>'
            )
            rules_xml.append(f'<se:Rule><se:Name>{lo} - {hi}</se:Name>{flt}{_sld_symbolizer(kind, c, opacity, w, r, dec)}</se:Rule>')
    else:
        rules_xml.append(f'<se:Rule><se:Name>{_xe(layer["name"])}</se:Name>{_sld_symbolizer(kind, st["color"], opacity, weight, radius, dec)}</se:Rule>')

    xml_text = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<se:StyledLayerDescriptor version="1.1.0" xmlns:se="http://www.opengis.net/se" xmlns:ogc="http://www.opengis.net/ogc">\n'
        f'  <se:NamedLayer><se:Name>{_xe(layer["name"])}</se:Name>'
        f'<se:UserStyle><se:Name>{_xe(layer["name"])}</se:Name>'
        f'<se:FeatureTypeStyle>{"".join(rules_xml)}</se:FeatureTypeStyle></se:UserStyle></se:NamedLayer>\n'
        '</se:StyledLayerDescriptor>\n'
    )
    return xml_text.encode("utf-8")


def _cim_symbol(kind, color, opacity, weight, radius, dec=None):
    dec = dec or {}
    rgba = _cim_rgba(color, opacity)
    if kind == "point":
        return {
            "type": "CIMPointSymbol",
            "symbolLayers": [{
                "type": "CIMVectorMarker",
                "enable": True,
                "size": round(float(radius) * 2, 2),
                "frame": {"xmin": -5, "ymin": -5, "xmax": 5, "ymax": 5},
                "markerGraphics": [{
                    "type": "CIMMarkerGraphic",
                    "symbol": {"type": "CIMPolygonSymbol", "symbolLayers": [
                        {"type": "CIMSolidFill", "enable": True, "color": rgba},
                        {"type": "CIMSolidStroke", "enable": True, "width": float(dec.get("strokeWidth") or 1), "color": _cim_rgba(dec.get("strokeColor") or "#ffffff", 1.0)},
                    ]},
                }],
            }],
        }
    if kind == "line":
        return {
            "type": "CIMLineSymbol",
            "symbolLayers": [{"type": "CIMSolidStroke", "enable": True, "width": float(weight), "color": rgba}],
        }
    return {
        "type": "CIMPolygonSymbol",
        "symbolLayers": [
            {"type": "CIMSolidStroke", "enable": True, "width": float(dec.get("strokeWidth") or weight), "color": _cim_rgba(dec.get("strokeColor") or color, 1.0)},
            {"type": "CIMSolidFill", "enable": True, "color": rgba},
        ],
    }


def serialize_lyrx(layer, source_path_for_file: str):
    src = layer["source"]
    fmt = src["format"].lower()
    sub = src.get("layer") or ""
    is_raster = layer["kind"] == "raster"
    sr = layer.get("scale_range") or {}
    slug = re.sub(r"[^A-Za-z0-9_]", "_", str(layer.get("id") or "layer"))[:48]
    cim_path = f"CIMPATH=map/{slug}.json"
    p_obj = Path(source_path_for_file)

    if is_raster:
        ws_factory = "Raster"
        ws_conn = f"DATABASE={p_obj.parent.as_posix() if str(p_obj.parent) not in ('', '.') else '.'}"
        dataset_name = p_obj.name
    elif fmt == "gdb":
        ws_factory = "FileGDB"
        ws_conn = f"DATABASE={source_path_for_file}"
        dataset_name = sub or p_obj.stem
    elif fmt in ("gpkg", "sqlite", "db"):
        ws_factory = "Sql"
        ws_conn = f"DATABASE={source_path_for_file}"
        dataset_name = sub or p_obj.stem
    elif fmt == "shp":
        ws_factory = "Shapefiles"
        ws_conn = f"DATABASE={p_obj.parent.as_posix() if str(p_obj.parent) not in ('', '.') else '.'}"
        dataset_name = p_obj.name
    else:
        ws_factory = "Custom"
        ws_conn = f"DATABASE={p_obj.parent.as_posix() if str(p_obj.parent) not in ('', '.') else '.'}"
        dataset_name = p_obj.name

    st = layer["style"]
    opacity = _clamp(st.get("opacity"), 0.0, 1.0, 1.0 if is_raster else 0.7)
    data_conn = {
        "type": "CIMStandardDataConnection",
        "workspaceConnectionString": ws_conn,
        "workspaceFactory": ws_factory,
        "dataset": dataset_name,
        "datasetType": "esriDTRasterDataset" if is_raster else "esriDTFeatureClass",
    }

    if is_raster:
        layer_def = {
            "type": "CIMRasterLayer",
            "name": layer["name"],
            "uRI": cim_path,
            "visibility": bool(layer.get("visible", True)),
            "minScale": int(sr.get("far") or 0),
            "maxScale": int(sr.get("near") or 0),
            "transparency": round((1.0 - opacity) * 100),
            "dataConnection": data_conn,
            "colorizer": {
                "type": "CIMRasterStretchColorizer" if st.get("raster_mode") == "dem" else "CIMRasterRGBColorizer",
            },
        }
    else:
        kind = layer["kind"]
        weight = _clamp(st.get("weight"), 0.25, 16.0, 1.4)
        radius = _clamp(st.get("radius"), 1.0, 30.0, 5.5)
        dec = st.get("decoration") or {}
        renderer = {
            "type": "CIMSimpleRenderer",
            "symbol": {"type": "CIMSymbolReference", "symbol": _cim_symbol(kind, st["color"], opacity, weight, radius, dec)},
        }
        if isinstance(st.get("categorized"), dict):
            cat = st["categorized"]
            renderer = {
                "type": "CIMUniqueValueRenderer",
                "fields": [cat["field"]],
                "defaultSymbol": {"type": "CIMSymbolReference", "symbol": _cim_symbol(kind, cat["fallback"], opacity, weight, radius, dec)},
                "useDefaultSymbol": True,
                "groups": [{
                    "type": "CIMUniqueValueGroup",
                    "heading": cat["field"],
                    "classes": [{
                        "type": "CIMUniqueValueClass",
                        "label": it["value"],
                        "values": [{"type": "CIMUniqueValue", "fieldValues": [it["value"]]}],
                        "symbol": {"type": "CIMSymbolReference", "symbol": _cim_symbol(kind, it["color"], opacity, weight, radius, dec)},
                    } for it in cat.get("items", [])],
                }],
            }
        elif isinstance(st.get("advanced"), dict) and st["advanced"].get("mode") in ("graduatedColor", "graduatedSymbol"):
            adv = st["advanced"]
            cuts = adv.get("cuts") or []
            mode = adv["mode"]
            vals = adv.get("colors" if mode == "graduatedColor" else "sizes") or []
            bounds = [-1e12, *cuts, 1e12]
            renderer = {
                "type": "CIMClassBreaksRenderer",
                "field": adv["field"],
                "breaks": [{
                    "type": "CIMClassBreak",
                    "label": f"{bounds[i]} - {bounds[i + 1]}",
                    "upperBound": bounds[i + 1],
                    "symbol": {
                        "type": "CIMSymbolReference",
                        "symbol": _cim_symbol(
                            kind,
                            val if mode == "graduatedColor" else st["color"],
                            opacity,
                            val if (mode == "graduatedSymbol" and kind == "line") else weight,
                            val if (mode == "graduatedSymbol" and kind == "point") else radius,
                            dec,
                        ),
                    },
                } for i, val in enumerate(vals)],
            }
        lbl = st.get("labeling")
        label_classes = []
        if isinstance(lbl, dict) and lbl.get("field"):
            label_classes.append({
                "type": "CIMLabelClass",
                "expression": lbl.get("expression") or f'$feature["{lbl["field"]}"]',
                "visibility": bool(lbl.get("enabled")),
                "textSymbol": {
                    "type": "CIMSymbolReference",
                    "symbol": {"type": "CIMTextSymbol", "height": lbl.get("size", 12), "symbol": {"type": "CIMPolygonSymbol", "symbolLayers": [{"type": "CIMSolidFill", "color": _cim_rgba(lbl.get("color", "#1e293b"), 1.0)}]}},
                },
            })
        layer_def = {
            "type": "CIMFeatureLayer",
            "name": layer["name"],
            "uRI": cim_path,
            "visibility": bool(layer.get("visible", True)),
            "minScale": int(sr.get("far") or 0),
            "maxScale": int(sr.get("near") or 0),
            "featureTable": {"type": "CIMFeatureTable", "dataConnection": data_conn},
            "renderer": renderer,
            "labelVisibility": bool(isinstance(lbl, dict) and lbl.get("enabled")),
            **({"labelClasses": label_classes} if label_classes else {}),
        }

    doc = {
        "type": "CIMLayerDocument",
        "version": "3.0.0",
        "build": 36056,
        "layers": [cim_path],
        "layerDefinitions": [layer_def],
        "zerogisExtension": {"version": 1, "layer": layer},
    }
    return json.dumps(doc, ensure_ascii=False, allow_nan=False, indent=2).encode("utf-8")


def _infer_format_from_path(raw_source):
    s = str(raw_source or "").strip().lower()
    for ext in ("geojson", "json", "shp", "gdb", "gpkg", "sqlite", "db", "tab", "csv", "tif", "tiff", "vrt", "img", "jp2"):
        if s.endswith("." + ext):
            return ext
    return ""


def _resolve_relative_spec_path(raw_path, file_path: Path):
    text = str(raw_path or "").strip()
    if not text:
        return text
    if text.startswith("./") or text.startswith(".\\"):
        text = text[2:]
    p = Path(text)
    if not p.is_absolute():
        if ".." in p.parts:
            return str((file_path.parent / text.replace("\\", "/")).resolve())
        return text.replace("\\", "/")
    return text


def parse_qlr(raw_bytes: bytes, file_path: Path, validate_layer_fn):
    root = _safe_xml_root(raw_bytes)
    if _local_name(root.tag) != "qlr":
        raise ValueError("无法识别此 QGIS 图层定义文件 (.qlr)")
    ml = _find_desc(root, "maplayer")
    if ml is None:
        raise ValueError("QLR 文件中没有可读取的 <maplayer> 定义")

    # Prefer lossless ZEROGIS spec inside customproperties when present, then verify cleanly.
    for opt in _find_all_desc(ml, "Option"):
        if opt.attrib.get("name") == "zerogis/layer_spec_v1" and opt.attrib.get("value"):
            try:
                candidate = json.loads(opt.attrib["value"])
                if isinstance(candidate, dict):
                    return validate_layer_fn(candidate, file_path)
            except (json.JSONDecodeError, ValueError, TypeError):
                break

    ds_node = _find_desc(ml, "datasource")
    ds_text = (ds_node.text or "").strip() if ds_node is not None else ""
    if not ds_text:
        raise ValueError("QLR 文件缺少 <datasource> 数据源路径")
    parts = ds_text.split("|")
    raw_src = _resolve_relative_spec_path(parts[0], file_path)
    sublayer = ""
    for part in parts[1:]:
        if part.startswith("layername="):
            sublayer = part[len("layername="):].strip()
    fmt = _infer_format_from_path(raw_src)
    if not fmt:
        raise ValueError("QLR 引用的数据源格式不受支持")

    ml_type = (ml.attrib.get("type") or "").strip().lower()
    geom_attr = (ml.attrib.get("geometry") or "").strip().lower()
    if ml_type == "raster":
        kind = "raster"
    elif "point" in geom_attr:
        kind = "point"
    elif "line" in geom_attr:
        kind = "line"
    else:
        kind = "polygon"

    name_node = _find_desc(ml, "layername")
    layer_name = (name_node.text or "").strip() if name_node is not None else ""
    if not layer_name:
        layer_name = sublayer or Path(raw_src).stem or "图层"

    visible = True
    tree_layer = _find_desc(root, "layer-tree-layer")
    if tree_layer is not None and tree_layer.attrib.get("checked") == "Qt::Unchecked":
        visible = False

    style = {"color": "#4f9ed9", "opacity": 1.0 if kind == "raster" else 0.4, "radius": 5.5, "weight": 1.4}
    if kind == "raster":
        rr = _find_desc(ml, "rasterrenderer")
        if rr is not None:
            style["opacity"] = _clamp(rr.attrib.get("opacity"), 0.0, 1.0, 1.0)
            if rr.attrib.get("type") == "singlebandpseudocolor":
                style["raster_mode"] = "dem"
    else:
        r2 = _find_desc(ml, "renderer-v2")
        if r2 is not None:
            sym = _find_desc(r2, "symbol")
            if sym is not None:
                alpha = _clamp(sym.attrib.get("alpha"), 0.0, 1.0, 0.7)
                style["opacity"] = alpha
                opt_map = {
                    o.attrib.get("name") or o.attrib.get("k"): o.attrib.get("value") or o.attrib.get("v")
                    for o in [*_find_all_desc(sym, "Option"), *_find_all_desc(sym, "prop")]
                    if (o.attrib.get("name") or o.attrib.get("k"))
                }
                col_raw = opt_map.get("line_color" if kind == "line" else "color")
                if col_raw:
                    c, _ = _parse_qgis_color(col_raw)
                    style["color"] = c
                if kind == "line" and opt_map.get("line_width"):
                    try:
                        style["weight"] = _clamp(_mm_to_px(float(opt_map["line_width"])), 0.25, 16.0, 1.4)
                    except ValueError:
                        pass
                if kind == "point" and opt_map.get("size"):
                    try:
                        style["radius"] = _clamp(_mm_to_px(float(opt_map["size"])) / 2.0, 1.0, 30.0, 5.5)
                    except ValueError:
                        pass

    scale_range = None
    if ml.attrib.get("hasScaleBasedVisibilityFlag") == "1":
        far_raw = _clamp(ml.attrib.get("minimumScale"), 0.0, 1e9, 0.0)
        near_raw = _clamp(ml.attrib.get("maximumScale"), 0.0, 1e9, 0.0)
        far_val = far_raw if far_raw > 0 else None
        near_val = near_raw if near_raw > 0 else None
        if far_val and near_val and near_val > far_val:
            far_val, near_val = near_val, far_val
        if far_val or near_val:
            scale_range = {"far": far_val, "near": near_val}

    source_crs = None
    authid_node = _find_desc(ml, "authid")
    authid = (authid_node.text or "").strip() if authid_node is not None else ""
    if ":" in authid:
        auth, code_s = authid.split(":", 1)
        if auth.strip() and code_s.strip().isdecimal() and int(code_s) > 0:
            desc_node = _find_desc(ml, "description")
            source_crs = {
                "authority": auth.strip().upper(),
                "code": int(code_s),
                "wkt_name": (desc_node.text or "").strip() if desc_node is not None and (desc_node.text or "").strip() else authid,
            }

    candidate = {
        "id": f"qlr-{uuid.uuid4().hex[:12]}",
        "name": layer_name[:200],
        "kind": kind,
        "visible": visible,
        "order": 0,
        "source": {"scheme": "file", "path": raw_src, "layer": sublayer, "format": fmt, "read_only": True},
        **({"scale_range": scale_range} if scale_range else {}),
        "style": style,
        "source_crs": source_crs,
    }
    return validate_layer_fn(candidate, file_path)


def parse_lyrx(raw_bytes: bytes, file_path: Path, validate_layer_fn):
    try:
        data = json.loads(raw_bytes.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as ex:
        raise ValueError(f"ArcGIS 图层文件 (.lyrx) JSON 解析失败：{ex}") from ex

    if not isinstance(data, dict) or data.get("type") != "CIMLayerDocument":
        raise ValueError("无法识别此 ArcGIS Pro 图层文件 (.lyrx)")

    ext = data.get("zerogisExtension")
    if isinstance(ext, dict) and isinstance(ext.get("layer"), dict):
        return validate_layer_fn(ext["layer"], file_path)

    defs = data.get("layerDefinitions")
    if not isinstance(defs, list) or not defs or not isinstance(defs[0], dict):
        raise ValueError("LYRX 文件缺少 layerDefinitions 定义")
    ldef = defs[0]
    ldef_type = ldef.get("type") or ""
    conn = (ldef.get("featureTable") or {}).get("dataConnection") if ldef_type == "CIMFeatureLayer" else ldef.get("dataConnection")
    if not isinstance(conn, dict):
        raise ValueError("LYRX 图层缺少 dataConnection 数据连接信息")

    ws_conn = str(conn.get("workspaceConnectionString") or "").strip()
    if ws_conn.upper().startswith("DATABASE="):
        ws_conn = ws_conn.split("=", 1)[1].strip()
    dataset = str(conn.get("dataset") or "").strip()
    ws_factory = str(conn.get("workspaceFactory") or "").strip()
    if not ws_conn or not dataset:
        raise ValueError("LYRX 数据连接缺少数据库路径或数据集名称")

    if ws_factory in ("FileGDB", "Sql") or _infer_format_from_path(ws_conn) in ("gdb", "gpkg", "sqlite", "db"):
        raw_src = _resolve_relative_spec_path(ws_conn, file_path)
        sublayer = dataset
    else:
        base_dir = Path(_resolve_relative_spec_path(ws_conn, file_path))
        raw_src = str(base_dir / dataset) if ws_conn != "." else dataset
        sublayer = ""

    fmt = _infer_format_from_path(raw_src)
    if not fmt:
        raise ValueError("LYRX 引用的数据源格式不受支持")

    if ldef_type == "CIMRasterLayer":
        kind = "raster"
    else:
        sym = ((ldef.get("renderer") or {}).get("symbol") or {}).get("symbol") or {}
        sym_type = str(sym.get("type") or "")
        kind = "point" if "Point" in sym_type else "line" if "Line" in sym_type else "polygon"

    style = {"color": "#4f9ed9", "opacity": 1.0 if kind == "raster" else 0.4, "radius": 5.5, "weight": 1.4}
    if kind == "raster":
        tr = _clamp(ldef.get("transparency"), 0.0, 100.0, 0.0)
        style["opacity"] = round(1.0 - tr / 100.0, 4)
        if str((ldef.get("colorizer") or {}).get("type") or "") == "CIMRasterStretchColorizer":
            style["raster_mode"] = "dem"
    else:
        sym = ((ldef.get("renderer") or {}).get("symbol") or {}).get("symbol") or {}
        for sl in sym.get("symbolLayers") or []:
            if not isinstance(sl, dict):
                continue
            if sl.get("type") in ("CIMSolidFill", "CIMSolidStroke") and isinstance(sl.get("color"), list):
                c, op = _parse_cim_color(sl["color"])
                style["color"] = c
                style["opacity"] = op
                if sl.get("type") == "CIMSolidStroke" and isinstance(sl.get("width"), (int, float)):
                    style["weight"] = _clamp(sl["width"], 0.25, 16.0, 1.4)
                break
            if sl.get("type") == "CIMVectorMarker" and isinstance(sl.get("size"), (int, float)):
                style["radius"] = _clamp(float(sl["size"]) / 2.0, 1.0, 30.0, 5.5)

    scale_range = None
    min_s = _clamp(ldef.get("minScale"), 0.0, 1e9, 0.0)
    max_s = _clamp(ldef.get("maxScale"), 0.0, 1e9, 0.0)
    far_val = min_s if min_s > 0 else None
    near_val = max_s if max_s > 0 else None
    if far_val and near_val and near_val > far_val:
        far_val, near_val = near_val, far_val
    if far_val or near_val:
        scale_range = {"far": far_val, "near": near_val}

    candidate = {
        "id": f"lyrx-{uuid.uuid4().hex[:12]}",
        "name": str(ldef.get("name") or sublayer or Path(raw_src).stem or "图层")[:200],
        "kind": kind,
        "visible": bool(ldef.get("visibility", True)),
        "order": 0,
        "source": {"scheme": "file", "path": raw_src, "layer": sublayer, "format": fmt, "read_only": True},
        **({"scale_range": scale_range} if scale_range else {}),
        "style": style,
        "source_crs": None,
    }
    return validate_layer_fn(candidate, file_path)
