"""Isolated SLYR Community Edition (v5.0.0) -> Symbol IR + QGIS 3.x Style XML Bridge.

Parses ArcGIS Desktop .style binary BLOBs via third_party/slyr_community (pure Python,
no ArcGIS Desktop required) and emits:
  1) Exact Multi-Layer Symbol IR (v2) for GeoWorkspaceStudio Workbench & MapLibre
  2) Standard QGIS 3.x <symbol> XML (QgsStyle compatible) for PyQGIS/QGIS rendering & export
  3) Complete recursive font inventory (used_fonts) for automatic missing-font detection
"""
from __future__ import annotations

import base64
import colorsys
import io
import re
import sys
import threading
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
THIRD_PARTY_DIR = ROOT / "third_party"

_INIT_LOCK = threading.Lock()
_SLYR_READY = False
_SLYR_ERROR = ""


def ensure_slyr_ready() -> tuple[bool, str]:
    global _SLYR_READY, _SLYR_ERROR
    if _SLYR_READY:
        return True, ""
    with _INIT_LOCK:
        if _SLYR_READY:
            return True, ""
        try:
            tp = str(THIRD_PARTY_DIR)
            if tp not in sys.path:
                sys.path.insert(0, tp)
            from slyr_community.parser.initalize_registry import initialize_registry
            initialize_registry()
            _SLYR_READY = True
            _SLYR_ERROR = ""
            return True, ""
        except Exception as exc:
            _SLYR_ERROR = str(exc)
            return False, _SLYR_ERROR


def _clamp8(v: float) -> int:
    return max(0, min(255, int(round(v))))


def _rgb_hex(r: int, g: int, b: int) -> str:
    return f"#{_clamp8(r):02x}{_clamp8(g):02x}{_clamp8(b):02x}"


def _hex_to_qgis_rgba(hex_color: str, alpha: float = 1.0) -> str:
    h = (hex_color or "#000000").lstrip("#")
    if len(h) == 6:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    else:
        r, g, b = 0, 0, 0
    a = _clamp8(max(0.0, min(1.0, alpha)) * 255.0)
    return f"{r},{g},{b},{a}"


def _convert_slyr_color(c: Any) -> tuple[str, bool]:
    """Return (hex_color, is_null) from any SLYR Color object or dict."""
    if c is None:
        return "#000000", True
    d = c.to_dict() if hasattr(c, "to_dict") else (c if isinstance(c, dict) else {})
    is_null = bool(d.get("is_null", False))
    ctype = str(d.get("type") or "")
    if ctype == "RgbColor" or ("R" in d and "G" in d and "B" in d):
        return _rgb_hex(d.get("R", 0), d.get("G", 0), d.get("B", 0)), is_null
    if ctype == "CmykColor" or ("C" in d and "M" in d and "Y" in d and "K" in d):
        cf = max(0.0, min(100.0, float(d.get("C", 0)))) / 100.0
        mf = max(0.0, min(100.0, float(d.get("M", 0)))) / 100.0
        yf = max(0.0, min(100.0, float(d.get("Y", 0)))) / 100.0
        kf = max(0.0, min(100.0, float(d.get("K", 0)))) / 100.0
        r = 255.0 * (1.0 - cf) * (1.0 - kf)
        g = 255.0 * (1.0 - mf) * (1.0 - kf)
        b = 255.0 * (1.0 - yf) * (1.0 - kf)
        return _rgb_hex(r, g, b), is_null
    if ctype == "HsvColor" or ("H" in d and "S" in d and "V" in d):
        h = (float(d.get("H", 0)) % 360.0) / 360.0
        s = max(0.0, min(100.0, float(d.get("S", 0)))) / 100.0
        v = max(0.0, min(100.0, float(d.get("V", 0)))) / 100.0
        r, g, b = colorsys.hsv_to_rgb(h, s, v)
        return _rgb_hex(r * 255.0, g * 255.0, b * 255.0), is_null
    if ctype == "HlsColor" or ("H" in d and "L" in d and "S" in d):
        h = (float(d.get("H", 0)) % 360.0) / 360.0
        l = max(0.0, min(100.0, float(d.get("L", 0)))) / 100.0
        s = max(0.0, min(100.0, float(d.get("S", 0)))) / 100.0
        r, g, b = colorsys.hls_to_rgb(h, l, s)
        return _rgb_hex(r * 255.0, g * 255.0, b * 255.0), is_null
    if ctype == "GrayColor" or "G" in d:
        g = _clamp8(d.get("G", 0))
        return _rgb_hex(g, g, g), is_null
    return "#000000", is_null


def _extract_template_dash(tmpl: dict[str, Any] | None) -> tuple[list[float], float]:
    """Convert SLYR Template {pattern_interval, pattern_parts: [[mark, gap], ...]} to dash array in pt."""
    if not isinstance(tmpl, dict):
        return [], 0.0
    interval = float(tmpl.get("pattern_interval") or 1.0)
    parts = tmpl.get("pattern_parts") or []
    dash: list[float] = []
    total = 0.0
    for part in parts:
        if isinstance(part, (list, tuple)) and len(part) >= 2:
            m = round(max(0.0, float(part[0]) * interval), 2)
            g = round(max(0.0, float(part[1]) * interval), 2)
            if m > 0 or g > 0:
                dash.append(max(0.4, m))
                dash.append(max(0.4, g))
                total += m + g
    return dash, round(total, 2)


def _extract_picture_data_url(pic_dict: dict[str, Any] | None) -> str:
    if not isinstance(pic_dict, dict):
        return ""
    content = pic_dict.get("content")
    if isinstance(content, (bytes, bytearray)) and len(content) > 16:
        raw = bytes(content)
        if raw.startswith(b"\x89PNG\r\n\x1a\n"):
            return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
        if raw.startswith(b"BM"):
            return "data:image/bmp;base64," + base64.b64encode(raw).decode("ascii")
        if raw.startswith(b"\xff\xd8\xff"):
            return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
    return ""


def _convert_marker_layer(d: dict[str, Any], used_fonts: list[str]) -> list[dict[str, Any]]:
    if not isinstance(d, dict):
        return []
    if d.get("enabled") is False:
        return []
    stype = str(d.get("type") or "")
    if stype == "MultiLayerMarkerSymbol":
        out: list[dict[str, Any]] = []
        for lvl in reversed(d.get("levels") or []):
            out.extend(_convert_marker_layer(lvl, used_fonts))
        return out

    color, is_null = _convert_slyr_color(d.get("color"))
    size_pt = round(max(1.0, float(d.get("size") or 8.0)), 2)
    size_px = round(max(2.0, size_pt * 1.3333), 2)
    angle = round(float(d.get("angle") or 0.0), 2)
    x_off = round(float(d.get("x_offset") or 0.0), 2)
    y_off = round(float(d.get("y_offset") or 0.0), 2)

    if stype == "CharacterMarkerSymbol":
        font = str(d.get("font") or "").strip()
        if not font and isinstance(d.get("std_font"), dict):
            font = str(d["std_font"].get("font_name") or "").strip()
        if font and font not in used_fonts:
            used_fonts.append(font)
        ucode = int(d.get("unicode") or 65)
        try:
            glyph_char = chr(ucode) if 0 < ucode <= 0x10FFFF else "A"
        except Exception:
            glyph_char = "A"
        return [{
            "kind": "character_marker",
            "font": font or "Arial",
            "unicode": ucode,
            "glyph": ucode,
            "char": glyph_char,
            "size": size_px,
            "sizePt": size_pt,
            "color": color,
            "nullColor": is_null,
            "opacity": 0.0 if is_null else 1.0,
            "angle": angle,
            "xOffset": x_off,
            "yOffset": y_off,
        }]

    if stype == "SimpleMarkerSymbol":
        mtype = str(d.get("marker_type") or "circle").lower()
        shape_map = {
            "circle": "circle",
            "square": "square",
            "cross": "cross",
            "x": "x",
            "diamond": "diamond",
        }
        out_color, out_null = _convert_slyr_color(d.get("outline_color"))
        outline_enabled = bool(d.get("outline_enabled", False))
        out_width = round(float(d.get("outline_size") or 0.0), 2) if (outline_enabled and not out_null) else 0.0
        return [{
            "kind": "simple_marker",
            "shape": shape_map.get(mtype, "circle"),
            "size": size_px,
            "sizePt": size_pt,
            "color": color,
            "nullColor": is_null,
            "opacity": 0.0 if is_null else 1.0,
            "outlineColor": out_color,
            "outlineWidth": out_width,
            "angle": angle,
            "xOffset": x_off,
            "yOffset": y_off,
        }]

    if stype == "PictureMarkerSymbol":
        img_url = _extract_picture_data_url(d.get("picture"))
        if img_url:
            return [{
                "kind": "picture_marker",
                "imageDataUrl": img_url,
                "size": size_px,
                "sizePt": size_pt,
                "angle": angle,
                "xOffset": x_off,
                "yOffset": y_off,
            }]
        return [{
            "kind": "simple_marker",
            "shape": "square",
            "size": size_px,
            "sizePt": size_pt,
            "color": color,
            "nullColor": is_null,
            "opacity": 0.0 if is_null else 1.0,
            "outlineColor": "#334155",
            "outlineWidth": 1.0,
        }]

    return []


def _convert_line_layer(d: dict[str, Any], used_fonts: list[str]) -> list[dict[str, Any]]:
    if not isinstance(d, dict):
        return []
    if d.get("enabled") is False:
        return []
    stype = str(d.get("type") or "")
    if stype == "MultiLayerLineSymbol":
        out: list[dict[str, Any]] = []
        for lvl in reversed(d.get("levels") or []):
            out.extend(_convert_line_layer(lvl, used_fonts))
        return out

    color, is_null = _convert_slyr_color(d.get("color"))
    width = round(max(0.2, float(d.get("width") or 0.8)), 3)
    offset = round(float(d.get("offset") or 0.0), 2)

    if stype == "SimpleLineSymbol":
        lt = str(d.get("line_type") or "solid").lower()
        dash_map = {
            "solid": [],
            "dashed": [6.0, 3.0],
            "dotted": [1.5, 2.5],
            "dash_dot": [6.0, 2.5, 1.5, 2.5],
            "dash_dot_dot": [6.0, 2.5, 1.5, 2.0, 1.5, 2.5],
            "null": [],
        }
        if lt == "null":
            is_null = True
        return [{
            "kind": "simple_line",
            "color": color,
            "nullColor": is_null,
            "opacity": 0.0 if is_null else 1.0,
            "width": width,
            "dash": dash_map.get(lt, []),
            "cap": "round",
            "join": "round",
            "offset": offset,
        }]

    if stype == "CartographicLineSymbol":
        dash, _ = _extract_template_dash(d.get("template"))
        cap = str(d.get("cap") or "butt").lower()
        join = str(d.get("join") or "miter").lower()
        if cap not in ("butt", "round", "square"):
            cap = "butt"
        if join not in ("miter", "round", "bevel"):
            join = "miter"
        layers: list[dict[str, Any]] = [{
            "kind": "simple_line",
            "subtype": "cartographic_line",
            "color": color,
            "nullColor": is_null,
            "opacity": 0.0 if is_null else 1.0,
            "width": width,
            "dash": dash,
            "cap": cap,
            "join": join,
            "offset": offset,
        }]
        dec = d.get("decoration")
        if isinstance(dec, dict):
            for elem in dec.get("decorations") or []:
                mk = elem.get("marker") if isinstance(elem, dict) else None
                if mk:
                    sub_markers = _convert_marker_layer(mk, used_fonts)
                    if sub_markers:
                        layers.append({
                            "kind": "marker_line",
                            "decoration": True,
                            "interval": 16.0,
                            "offset": offset,
                            "markers": sub_markers,
                            "color": sub_markers[0].get("color", color),
                        })
        return layers

    if stype == "HashLineSymbol":
        dash, total = _extract_template_dash(d.get("template"))
        angle = round(float(d.get("angle") or 90.0), 2)
        hash_len = round(max(1.5, float(d.get("width") or 4.0)), 2)
        line_obj = d.get("line_symbol") or d.get("line")
        line_sub = _convert_line_layer(line_obj, used_fonts) if line_obj else []
        sub_color = line_sub[0]["color"] if line_sub else color
        sub_width = line_sub[0]["width"] if line_sub else 0.6
        sub_null = line_sub[0].get("nullColor", False) if line_sub else is_null
        interval = round(max(2.0, total if total > 0 else (dash[0] + dash[1] if len(dash) >= 2 else 6.0)), 2)
        return [{
            "kind": "hash_line",
            "color": sub_color,
            "nullColor": sub_null,
            "opacity": 0.0 if sub_null else 1.0,
            "angle": angle,
            "length": hash_len,
            "width": sub_width,
            "interval": interval,
            "dash": dash,
            "offset": offset,
        }]

    if stype == "MarkerLineSymbol":
        dash, total = _extract_template_dash(d.get("template"))
        sub_markers = _convert_marker_layer(d.get("pattern_marker"), used_fonts) if d.get("pattern_marker") else []
        interval = round(max(3.0, total if total > 0 else 10.0), 2)
        mk_color = sub_markers[0]["color"] if sub_markers else color
        return [{
            "kind": "marker_line",
            "color": mk_color,
            "interval": interval,
            "dash": dash,
            "offset": offset,
            "markers": sub_markers,
        }]

    return []


def _convert_fill_layer(d: dict[str, Any], used_fonts: list[str]) -> list[dict[str, Any]]:
    if not isinstance(d, dict):
        return []
    if d.get("enabled") is False:
        return []
    stype = str(d.get("type") or "")
    if stype == "MultiLayerFillSymbol":
        out: list[dict[str, Any]] = []
        for lvl in reversed(d.get("levels") or []):
            out.extend(_convert_fill_layer(lvl, used_fonts))
        return out

    layers: list[dict[str, Any]] = []
    if stype == "SimpleFillSymbol":
        color, is_null = _convert_slyr_color(d.get("color"))
        fill_style = str(d.get("fill_style") or "solid").lower()
        if fill_style == "null":
            is_null = True
        if not is_null:
            layers.append({
                "kind": "simple_fill",
                "color": color,
                "opacity": 1.0,
            })
        outline = d.get("outline")
        if outline:
            for ol in _convert_line_layer(outline, used_fonts):
                if not ol.get("nullColor"):
                    layers.append(ol)
        if not layers:
            layers.append({
                "kind": "simple_fill",
                "color": color,
                "nullColor": True,
                "opacity": 0.0,
            })
        return layers

    if stype == "LineFillSymbol":
        angle = round(float(d.get("angle") or 0.0), 2)
        sep = round(max(1.5, float(d.get("separation") or 6.0)), 2)
        offset = round(float(d.get("offset") or 0.0), 2)
        line_sub = _convert_line_layer(d.get("line"), used_fonts) if d.get("line") else []
        sub_color = line_sub[0]["color"] if line_sub else "#334155"
        sub_width = line_sub[0]["width"] if line_sub else 0.6
        sub_dash = line_sub[0].get("dash") or [] if line_sub else []
        layers.append({
            "kind": "hatch_fill",
            "color": sub_color,
            "angle": angle,
            "spacingPt": sep,
            "spacing": round(sep * 1.3333, 2),
            "offset": offset,
            "width": sub_width,
            "dash": sub_dash,
            "opacity": 1.0,
        })
        if d.get("outline"):
            for ol in _convert_line_layer(d.get("outline"), used_fonts):
                if not ol.get("nullColor"):
                    layers.append(ol)
        return layers

    if stype == "MarkerFillSymbol":
        sub_markers = _convert_marker_layer(d.get("marker"), used_fonts) if d.get("marker") else []
        raw_sx = d.get("separation_x")
        if raw_sx is None:
            raw_sx = d.get("x_separation")
        raw_sy = d.get("separation_y")
        if raw_sy is None:
            raw_sy = d.get("y_separation")
        sx = round(max(3.0, float(raw_sx or 10.0)), 2)
        sy = round(max(3.0, float(raw_sy or 10.0)), 2)
        ox = round(float(d.get("offset_x") or 0.0), 2)
        oy = round(float(d.get("offset_y") or 0.0), 2)
        mk_color = sub_markers[0]["color"] if sub_markers else "#0f172a"
        layers.append({
            "kind": "marker_fill",
            "color": mk_color,
            "spacingX": round(sx * 1.3333, 2),
            "spacingY": round(sy * 1.3333, 2),
            "spacingXPt": sx,
            "spacingYPt": sy,
            "offsetX": round(ox * 1.3333, 2),
            "offsetY": round(oy * 1.3333, 2),
            "offsetXPt": ox,
            "offsetYPt": oy,
            "gridAngle": round(float(d.get("grid_angle") or 0.0), 2),
            "random": bool(d.get("random", False)),
            "markers": sub_markers,
        })
        if d.get("outline"):
            for ol in _convert_line_layer(d.get("outline"), used_fonts):
                if not ol.get("nullColor"):
                    layers.append(ol)
        return layers

    if stype == "PictureFillSymbol":
        bg_color, bg_null = _convert_slyr_color(d.get("color_background"))
        if not bg_null:
            layers.append({"kind": "simple_fill", "color": bg_color, "opacity": 1.0})
        img_url = _extract_picture_data_url(d.get("picture"))
        if img_url:
            layers.append({
                "kind": "picture_fill",
                "imageDataUrl": img_url,
                "scaleX": round(float(d.get("scale_x") or 1.0), 3),
                "scaleY": round(float(d.get("scale_y") or 1.0), 3),
                "xSepPt": round(float(d.get("separation_x") or 0.0), 2),
                "ySepPt": round(float(d.get("separation_y") or 0.0), 2),
                "xOffsetPt": round(float(d.get("offset_x") or 0.0), 2),
                "yOffsetPt": round(float(d.get("offset_y") or 0.0), 2),
                "angle": round(float(d.get("angle") or 0.0), 2),
                "opacity": 1.0,
            })
        if d.get("outline"):
            for ol in _convert_line_layer(d.get("outline"), used_fonts):
                if not ol.get("nullColor"):
                    layers.append(ol)
        return layers

    if stype == "GradientFillSymbol":
        ramp = d.get("ramp") or {}
        c1, _ = _convert_slyr_color(ramp.get("color1") or ramp.get("from_color"))
        layers.append({"kind": "simple_fill", "color": c1, "opacity": 0.9})
        if d.get("outline"):
            for ol in _convert_line_layer(d.get("outline"), used_fonts):
                if not ol.get("nullColor"):
                    layers.append(ol)
        return layers

    return layers


def _build_qgis_symbol_xml(symbol_type: str, name: str, ir: dict[str, Any]) -> str:
    """Build standard QGIS 3.x <symbol> XML from our exact SLYR-decoded Symbol IR."""
    qtype = {"marker": "marker", "line": "line", "fill": "fill"}.get(symbol_type, "marker")
    root = ET.Element("symbol", {
        "type": qtype,
        "name": name or "symbol",
        "alpha": "1",
        "clip_to_extent": "1",
        "force_rhr": "0",
    })

    def _add_prop(parent: ET.Element, k: str, v: Any) -> None:
        ET.SubElement(parent, "prop", {"k": str(k), "v": str(v)})

    def _append_marker_layers(parent_sym: ET.Element, mk_layers: list[dict[str, Any]]) -> None:
        for mk in mk_layers:
            if mk.get("kind") == "character_marker":
                el = ET.SubElement(parent_sym, "layer", {"class": "FontMarker", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "chr", mk.get("char") or "A")
                _add_prop(el, "font", mk.get("font") or "Arial")
                _add_prop(el, "size", round(float(mk.get("sizePt") or 8.0), 2))
                _add_prop(el, "size_unit", "Point")
                _add_prop(el, "color", _hex_to_qgis_rgba(mk.get("color", "#000000"), 0.0 if mk.get("nullColor") else 1.0))
                _add_prop(el, "angle", mk.get("angle", 0))
                _add_prop(el, "offset", f"{mk.get('xOffset', 0)},{-float(mk.get('yOffset', 0))}")
                _add_prop(el, "offset_unit", "Point")
            elif mk.get("kind") == "simple_marker":
                el = ET.SubElement(parent_sym, "layer", {"class": "SimpleMarker", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "name", mk.get("shape") or "circle")
                _add_prop(el, "size", round(float(mk.get("sizePt") or 6.0), 2))
                _add_prop(el, "size_unit", "Point")
                _add_prop(el, "color", _hex_to_qgis_rgba(mk.get("color", "#000000"), 0.0 if mk.get("nullColor") else 1.0))
                _add_prop(el, "outline_color", _hex_to_qgis_rgba(mk.get("outlineColor", "#000000"), 1.0 if float(mk.get("outlineWidth", 0)) > 0 else 0.0))
                _add_prop(el, "outline_width", mk.get("outlineWidth", 0))
                _add_prop(el, "outline_width_unit", "Point")
                _add_prop(el, "angle", mk.get("angle", 0))

    layers = ir.get("layers") or []
    for lyr in layers:
        kind = lyr.get("kind") or ""
        if qtype == "marker":
            _append_marker_layers(root, [lyr])
        elif qtype == "line":
            if kind == "simple_line":
                el = ET.SubElement(root, "layer", {"class": "SimpleLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "line_color", _hex_to_qgis_rgba(lyr.get("color", "#000000"), 0.0 if lyr.get("nullColor") else 1.0))
                _add_prop(el, "line_width", lyr.get("width", 0.8))
                _add_prop(el, "line_width_unit", "Point")
                _add_prop(el, "capstyle", lyr.get("cap", "flat"))
                _add_prop(el, "joinstyle", lyr.get("join", "miter"))
                _add_prop(el, "offset", lyr.get("offset", 0))
                _add_prop(el, "offset_unit", "Point")
                dash = lyr.get("dash") or []
                if dash:
                    _add_prop(el, "use_custom_dash", "1")
                    _add_prop(el, "customdash", ";".join(str(x) for x in dash))
                    _add_prop(el, "customdash_unit", "Point")
            elif kind == "hash_line":
                el = ET.SubElement(root, "layer", {"class": "HashedLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "hash_angle", lyr.get("angle", 90))
                _add_prop(el, "hash_length", lyr.get("length", 4.0))
                _add_prop(el, "hash_length_unit", "Point")
                _add_prop(el, "interval", lyr.get("interval", 6.0))
                _add_prop(el, "interval_unit", "Point")
                _add_prop(el, "offset", lyr.get("offset", 0))
                sub = ET.SubElement(el, "symbol", {"type": "line", "name": "hash_sub", "alpha": "1"})
                sl = ET.SubElement(sub, "layer", {"class": "SimpleLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(sl, "line_color", _hex_to_qgis_rgba(lyr.get("color", "#000000"), 0.0 if lyr.get("nullColor") else 1.0))
                _add_prop(sl, "line_width", lyr.get("width", 0.6))
                _add_prop(sl, "line_width_unit", "Point")
            elif kind == "marker_line":
                el = ET.SubElement(root, "layer", {"class": "MarkerLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "interval", lyr.get("interval", 10.0))
                _add_prop(el, "interval_unit", "Point")
                _add_prop(el, "offset", lyr.get("offset", 0))
                sub = ET.SubElement(el, "symbol", {"type": "marker", "name": "line_marker", "alpha": "1"})
                _append_marker_layers(sub, lyr.get("markers") or [])
        elif qtype == "fill":
            if kind == "simple_fill":
                el = ET.SubElement(root, "layer", {"class": "SimpleFill", "enabled": "1", "locked": "0", "pass": "0"})
                is_null = bool(lyr.get("nullColor") or float(lyr.get("opacity", 1.0)) == 0.0)
                _add_prop(el, "color", _hex_to_qgis_rgba(lyr.get("color", "#cccccc"), 0.0 if is_null else float(lyr.get("opacity", 1.0))))
                _add_prop(el, "style", "no" if is_null else "solid")
                _add_prop(el, "outline_style", "no")
            elif kind == "hatch_fill":
                el = ET.SubElement(root, "layer", {"class": "LinePatternFill", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "angle", lyr.get("angle", 45))
                _add_prop(el, "distance", lyr.get("spacingPt", 6.0))
                _add_prop(el, "distance_unit", "Point")
                sub = ET.SubElement(el, "symbol", {"type": "line", "name": "hatch_sub", "alpha": "1"})
                sl = ET.SubElement(sub, "layer", {"class": "SimpleLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(sl, "line_color", _hex_to_qgis_rgba(lyr.get("color", "#334155"), 1.0))
                _add_prop(sl, "line_width", lyr.get("width", 0.6))
                _add_prop(sl, "line_width_unit", "Point")
            elif kind == "marker_fill":
                el = ET.SubElement(root, "layer", {"class": "PointPatternFill", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "distance_x", lyr.get("spacingXPt", 10.0))
                _add_prop(el, "distance_y", lyr.get("spacingYPt", 10.0))
                _add_prop(el, "distance_x_unit", "Point")
                _add_prop(el, "distance_y_unit", "Point")
                sub = ET.SubElement(el, "symbol", {"type": "marker", "name": "fill_marker", "alpha": "1"})
                _append_marker_layers(sub, lyr.get("markers") or [])
            elif kind in ("simple_line", "hash_line", "marker_line"):
                el = ET.SubElement(root, "layer", {"class": "SimpleLine", "enabled": "1", "locked": "0", "pass": "0"})
                _add_prop(el, "line_color", _hex_to_qgis_rgba(lyr.get("color", "#000000"), 0.0 if lyr.get("nullColor") else 1.0))
                _add_prop(el, "line_width", lyr.get("width", 0.6))
                _add_prop(el, "line_width_unit", "Point")
                dash = lyr.get("dash") or []
                if dash:
                    _add_prop(el, "use_custom_dash", "1")
                    _add_prop(el, "customdash", ";".join(str(x) for x in dash))
                    _add_prop(el, "customdash_unit", "Point")

    return ET.tostring(root, encoding="unicode")


def _fallback_parse_custom_com(symbol_type: str, blob: bytes, name: str, err_msg: str) -> tuple[dict[str, Any], list[str], str]:
    """Graceful fallback when a .style BLOB contains a 3rd-party custom ArcObjects COM CLSID."""
    clsid_rgb = bytes.fromhex("96c4e97e23d1d0118383080009b996cc")
    clsid_cmyk = bytes.fromhex("97c4e97e23d1d0118383080009b996cc")
    color = "#1e293b"
    p = blob.find(clsid_rgb)
    if p != -1 and p + 28 <= len(blob):
        r, g, b = blob[p + 20], blob[p + 21], blob[p + 22]
        color = _rgb_hex(r, g, b)
    else:
        q = blob.find(clsid_cmyk)
        if q != -1 and q + 30 <= len(blob):
            c, m, y, k = blob[q + 20], blob[q + 21], blob[q + 22], blob[q + 23]
            if max(c, m, y, k) <= 100:
                color, _ = _convert_slyr_color({"type": "CmykColor", "C": c, "M": m, "Y": y, "K": k})

    m = re.search(r"CLSID:\s*([0-9a-fA-F-]+)", err_msg)
    custom_clsid = m.group(1) if m else "unknown"

    if symbol_type == "line":
        layers = [{"kind": "simple_line", "color": color, "width": 0.9, "dash": [], "cap": "butt", "join": "miter"}]
    elif symbol_type == "fill":
        layers = [
            {"kind": "simple_fill", "color": color, "nullColor": True, "opacity": 0.0},
            {"kind": "simple_line", "color": color, "width": 0.7, "dash": [], "cap": "butt", "join": "miter"},
        ]
    else:
        layers = [{"kind": "simple_marker", "shape": "circle", "size": 8, "sizePt": 6, "color": color, "outlineColor": "#0f172a", "outlineWidth": 0.8}]

    ir = {
        "version": 3,
        "engine": "slyr-qgis",
        "type": symbol_type,
        "layers": layers,
        "meta": {"customComClsid": custom_clsid, "fallback": True},
    }
    qxml = _build_qgis_symbol_xml(symbol_type, name, ir)
    return ir, [], qxml


def decode_style_blob_with_slyr(
    symbol_type: str,
    blob: bytes,
    name: str = "",
    tags: str = "",
) -> tuple[dict[str, Any], list[str], str]:
    """Parse an ArcGIS .style BLOB via SLYR Community Edition 5.0.0.

    Returns: (ir_dict, used_fonts_list, qgis_symbol_xml)
    """
    ok, err = ensure_slyr_ready()
    if not ok:
        raise RuntimeError(f"SLYR 解析引擎初始化失败: {err}")

    if not blob:
        ir = {"version": 3, "engine": "slyr-qgis", "type": symbol_type, "layers": []}
        return ir, [], _build_qgis_symbol_xml(symbol_type, name, ir)

    from slyr_community.parser.stream import Stream

    used_fonts: list[str] = []
    try:
        st = Stream(io.BytesIO(blob), tolerant=True)
        sym = st.read_object()
        sym_dict = sym.to_dict() if hasattr(sym, "to_dict") else {}
    except Exception as exc:
        return _fallback_parse_custom_com(symbol_type, blob, name, str(exc))

    if symbol_type == "marker":
        layers = _convert_marker_layer(sym_dict, used_fonts)
    elif symbol_type == "line":
        layers = _convert_line_layer(sym_dict, used_fonts)
    elif symbol_type == "fill":
        layers = _convert_fill_layer(sym_dict, used_fonts)
    elif symbol_type == "text":
        color, _ = _convert_slyr_color(sym_dict.get("color"))
        font = ""
        if isinstance(sym_dict.get("font"), dict):
            font = str(sym_dict["font"].get("font_name") or "").strip()
        if font and font not in used_fonts:
            used_fonts.append(font)
        layers = [{
            "kind": "text_symbol",
            "font": font or "Microsoft YaHei",
            "size": round(float(sym_dict.get("font_size") or 10.0), 2),
            "color": color,
            "haloColor": "#ffffff",
            "haloWidth": round(float(sym_dict.get("halo_size") or 0.0), 2),
        }]
    else:
        layers = []

    ir: dict[str, Any] = {
        "version": 3,
        "engine": "slyr-qgis",
        "type": symbol_type,
        "slyrType": str(sym_dict.get("type") or ""),
        "layers": layers,
    }
    qxml = _build_qgis_symbol_xml(symbol_type, name, ir)
    return ir, used_fonts, qxml


def wrap_qgis_style_document(symbol_xml_entries: list[str]) -> str:
    """Wrap individual <symbol> XML strings into a complete QGIS 3.x Style XML file."""
    parts = [
        '<!DOCTYPE qgis_style>',
        '<qgis_style version="2">',
        '  <symbols>',
    ]
    for entry in symbol_xml_entries:
        if entry:
            parts.append("    " + entry)
    parts.append('  </symbols>')
    parts.append('  <colorramps/>')
    parts.append('  <textformats/>')
    parts.append('  <labelsettings/>')
    parts.append('  <legendpatchshapes/>')
    parts.append('  <symbols3d/>')
    parts.append('</qgis_style>')
    return "\n".join(parts) + "\n"
