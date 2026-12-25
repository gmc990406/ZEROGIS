"""GeoWorkspaceStudio Persistent Symbol Library & ArcGIS .style Parser (Phase 1).

Stores multi-layer Symbol IR, YSDM mapping rules, and embedded TrueType fonts in
workspace/.gw-data/symbols.db and workspace/.gw-data/symbol_fonts/.
"""
from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import sqlite3
import struct
import threading
import time
import uuid
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "workspace" / ".gw-data"
DB_PATH = DATA_DIR / "symbols.db"
FONTS_DIR = DATA_DIR / "symbol_fonts"
BUILTIN_FONTS_DIR = ROOT / "assets" / "fonts"
BUILTIN_STYLES_DIR = ROOT / "assets" / "styles"
BUILTIN_LIB_ID = "builtin-geoworkspace-topo-standard"
BUILTIN_DLTB_LIB_ID = "builtin-dltb-carto"
BUILTIN_DLTB_LIB_NAME = "GeoWorkspace.DLTB.Carto"
SCHEME_MDIGS_ID = "scheme-mdigs-topo"
SCHEME_TDT_ID = "scheme-tdt-1055"
SCHEME_DLTB_ID = "scheme-dltb-exclusive"
BUILTIN_LIB_NAME = "GeoWorkspace.Topo.Standard"
BUILTIN_STYLE_FILE = BUILTIN_STYLES_DIR / "GeoWorkspace.Topo.Standard.style"
BUILTIN_RULES_FILE = BUILTIN_STYLES_DIR / "GeoWorkspace.Topo.Standard.rules.xlsx"

_LOCK = threading.RLock()

_CLSID_RGB = uuid.UUID("7ee9c496-d123-11d0-8383-080009b996cc").bytes_le
_CLSID_CMYK = uuid.UUID("7ee9c497-d123-11d0-8383-080009b996cc").bytes_le
_CLSID_STDFONT = uuid.UUID("0be35203-8f91-11ce-9de3-00aa004bb851").bytes_le

_SYMBOL_CLSIDS = {
    uuid.UUID("7914e5f9-c892-11d0-8bb6-080009ee4e41").bytes_le: "SimpleLineSymbol",
    uuid.UUID("7914e5fa-c892-11d0-8bb6-080009ee4e41").bytes_le: "MultiLayerLineSymbol",
    uuid.UUID("7914e5fb-c892-11d0-8bb6-080009ee4e41").bytes_le: "CartographicLineSymbol",
    uuid.UUID("7914e5fc-c892-11d0-8bb6-080009ee4e41").bytes_le: "HashLineSymbol",
    uuid.UUID("7914e5fd-c892-11d0-8bb6-080009ee4e41").bytes_le: "MarkerLineSymbol",
    uuid.UUID("7914e5fe-c892-11d0-8bb6-080009ee4e41").bytes_le: "SimpleMarkerSymbol",
    uuid.UUID("7914e5ff-c892-11d0-8bb6-080009ee4e41").bytes_le: "MultiLayerMarkerSymbol",
    uuid.UUID("7914e600-c892-11d0-8bb6-080009ee4e41").bytes_le: "CharacterMarkerSymbol",
    uuid.UUID("7914e602-c892-11d0-8bb6-080009ee4e41").bytes_le: "PictureMarkerSymbol",
    uuid.UUID("7914e603-c892-11d0-8bb6-080009ee4e41").bytes_le: "SimpleFillSymbol",
    uuid.UUID("7914e604-c892-11d0-8bb6-080009ee4e41").bytes_le: "MultiLayerFillSymbol",
    uuid.UUID("7914e606-c892-11d0-8bb6-080009ee4e41").bytes_le: "LineFillSymbol",
    uuid.UUID("7914e608-c892-11d0-8bb6-080009ee4e41").bytes_le: "MarkerFillSymbol",
    uuid.UUID("7914e609-c892-11d0-8bb6-080009ee4e41").bytes_le: "GradientFillSymbol",
}

_SYSTEM_FONT_CACHE: tuple[float, set[str]] = (0.0, set())


def _cmyk_to_hex(c: int, m: int, y: int, k: int) -> str:
    cf = min(max(c, 0), 100) / 100.0
    mf = min(max(m, 0), 100) / 100.0
    yf = min(max(y, 0), 100) / 100.0
    kf = min(max(k, 0), 100) / 100.0
    r = round(255 * (1.0 - cf) * (1.0 - kf))
    g = round(255 * (1.0 - mf) * (1.0 - kf))
    b = round(255 * (1.0 - yf) * (1.0 - kf))
    return f"#{r:02x}{g:02x}{b:02x}"


def _rgb_to_hex(r: int, g: int, b: int) -> str:
    return f"#{min(max(r, 0), 255):02x}{min(max(g, 0), 255):02x}{min(max(b, 0), 255):02x}"


def _scan_system_fonts() -> set[str]:
    global _SYSTEM_FONT_CACHE
    now = time.time()
    if now - _SYSTEM_FONT_CACHE[0] < 30.0 and _SYSTEM_FONT_CACHE[1]:
        return _SYSTEM_FONT_CACHE[1]
    names: set[str] = {
        "arial", "simsun", "宋体", "simhei", "黑体", "microsoft yahei", "微软雅黑",
        "kaiti", "楷体", "fangsong", "仿宋", "times new roman", "wingdings",
        "sans-serif", "serif", "monospace",
    }
    for folder in [Path(r"C:\Windows\Fonts")]:
        if folder.is_dir():
            try:
                for f in folder.iterdir():
                    if f.suffix.lower() in {".ttf", ".otf", ".ttc", ".woff2", ".woff"}:
                        stem = f.stem.lower()
                        names.add(stem)
                        if stem == "esri_11":
                            names.add("esri default marker")
                        elif stem == "esri_39":
                            names.add("esri dimensioning")
            except OSError:
                pass
    if os.name == "nt":
        try:
            import winreg
            for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
                try:
                    with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts") as k:
                        i = 0
                        while True:
                            try:
                                val_name, _, _ = winreg.EnumValue(k, i)
                                clean = re.sub(r"\s*\([^)]*\)\s*$", "", val_name).strip().lower()
                                if clean:
                                    names.add(clean)
                                    for part in re.split(r"\s*&\s*", clean):
                                        p = part.strip()
                                        if p:
                                            names.add(p)
                                i += 1
                            except OSError:
                                break
                except OSError:
                    pass
        except Exception:
            pass
    _SYSTEM_FONT_CACHE = (now, names)
    return names


def _is_font_available(font_name: str, uploaded_names: set[str]) -> bool:
    if not font_name:
        return True
    low = font_name.strip().lower()
    if low in uploaded_names:
        return True
    sys_fonts = _scan_system_fonts()
    if low in sys_fonts:
        return True
    norm = re.sub(r"[^a-z0-9\u4e00-\u9fff]", "", low)
    if not norm:
        return False
    return any(re.sub(r"[^a-z0-9\u4e00-\u9fff]", "", s) == norm for s in sys_fonts)


def _lab_to_hex(L: float, a: float, b: float) -> str:
    """Convert ArcObjects CIE L*a*b* (D65) to sRGB hex."""
    fy = (L + 16.0) / 116.0
    fx = a / 500.0 + fy
    fz = fy - b / 200.0

    def finv(t: float) -> float:
        return t ** 3 if t > 6.0 / 29.0 else 3.0 * (6.0 / 29.0) ** 2 * (t - 4.0 / 29.0)

    X = 0.95047 * finv(fx)
    Y = 1.00000 * finv(fy)
    Z = 1.08883 * finv(fz)
    r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z
    g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z
    bl = 0.0557 * X - 0.2040 * Y + 1.0570 * Z

    def gamma(u: float) -> float:
        u = max(0.0, min(1.0, u))
        return 12.92 * u if u <= 0.0031308 else 1.055 * (u ** (1.0 / 2.4)) - 0.055

    return _rgb_to_hex(round(gamma(r) * 255), round(gamma(g) * 255), round(gamma(bl) * 255))


def _extract_pngs_from_blob(blob: bytes) -> list[str]:
    """Extract embedded PNG images from ArcObjects PictureFillSymbol / PictureMarkerSymbol BLOBs."""
    out: list[str] = []
    sig = b"\x89PNG\r\n\x1a\n"
    iend = b"IEND\xaeB\x60\x82"
    idx = 0
    while len(out) < 2:
        p = blob.find(sig, idx)
        if p == -1:
            break
        q = blob.find(iend, p + 8)
        if q == -1:
            break
        chunk = blob[p:q + len(iend)]
        if 64 <= len(chunk) <= 131072:
            out.append("data:image/png;base64," + base64.b64encode(chunk).decode("ascii"))
        idx = q + len(iend)
    return out


def _extract_colors_from_blob(blob: bytes) -> list[dict[str, Any]]:
    colors: list[dict[str, Any]] = []
    idx = 0
    while True:
        pos = blob.find(_CLSID_RGB, idx)
        if pos == -1 or pos + 24 > len(blob):
            break
        ver = struct.unpack_from("<H", blob, pos + 16)[0]
        if ver in (1, 2, 3, 4):
            decoded = False
            if pos + 45 <= len(blob):
                try:
                    L, a, bb = struct.unpack_from("<ddd", blob, pos + 21)
                    if 0.0 <= L <= 105.0 and -130.0 <= a <= 130.0 and -130.0 <= bb <= 130.0:
                        null_flag = blob[pos + 19] if pos + 19 < len(blob) else 0
                        is_container_placeholder = pos < 40 and abs(L) < 1e-6 and abs(a) < 1e-6 and abs(bb) < 1e-6
                        colors.append({
                            "pos": pos, "model": "lab_rgb", "hex": _lab_to_hex(L, a, bb),
                            "null": bool(null_flag == 1 or is_container_placeholder),
                        })
                        decoded = True
                except Exception:
                    pass
            if not decoded:
                r, g, b = blob[pos + 18], blob[pos + 19], blob[pos + 20]
                null_flag = blob[pos + 21] if pos + 21 < len(blob) else 0
                colors.append({
                    "pos": pos, "model": "rgb", "hex": _rgb_to_hex(r, g, b),
                    "null": bool(null_flag == 1 and r == 0 and g == 0 and b == 0),
                })
        idx = pos + 16
    idx = 0
    while True:
        pos = blob.find(_CLSID_CMYK, idx)
        if pos == -1 or pos + 26 > len(blob):
            break
        ver = struct.unpack_from("<H", blob, pos + 16)[0]
        if ver in (1, 2, 3, 4):
            c, m, y, k = blob[pos + 20], blob[pos + 21], blob[pos + 22], blob[pos + 23]
            if c <= 100 and m <= 100 and y <= 100 and k <= 100:
                null_flag = blob[pos + 24] if pos + 24 < len(blob) else 0
                colors.append({
                    "pos": pos, "model": "cmyk", "cmyk": [c, m, y, k],
                    "hex": _cmyk_to_hex(c, m, y, k),
                    "null": bool(null_flag == 1 and c == 0 and m == 0 and y == 0 and k == 0),
                })
        idx = pos + 16
    colors.sort(key=lambda x: x["pos"])
    return colors


def _extract_fonts_from_blob(blob: bytes) -> list[dict[str, Any]]:
    fonts: list[dict[str, Any]] = []
    idx = 0
    while True:
        pos = blob.find(_CLSID_STDFONT, idx)
        if pos == -1 or pos + 28 > len(blob):
            break
        try:
            size_cy = struct.unpack_from("<I", blob, pos + 22)[0]
            size_pt = round(size_cy / 10000.0, 2) if 10000 <= size_cy <= 2000000 else 12.0
            nlen = blob[pos + 26]
            if 1 <= nlen <= 64 and pos + 27 + nlen <= len(blob):
                fname = blob[pos + 27:pos + 27 + nlen].decode("ascii", errors="ignore").strip()
                if fname and all(32 <= ord(ch) < 127 for ch in fname):
                    glyph_code = None
                    after = pos + 27 + nlen
                    for delta in (0, 2, 4, 8, 12, 16):
                        if after + delta + 4 <= len(blob):
                            v = struct.unpack_from("<I", blob, after + delta)[0]
                            if 32 <= v <= 65535 and v not in (10000, 400):
                                glyph_code = v
                                break
                    fonts.append({"pos": pos, "font": fname, "sizePt": size_pt, "glyph": glyph_code})
        except Exception:
            pass
        idx = pos + 16
    return fonts


_CLSID_SIMPLE_LINE = uuid.UUID("7914e5f9-c892-11d0-8bb6-080009ee4e41").bytes_le
_CLSID_SIMPLE_FILL = uuid.UUID("7914e603-c892-11d0-8bb6-080009ee4e41").bytes_le
_CLSID_LINE_FILL = uuid.UUID("7914e606-c892-11d0-8bb6-080009ee4e41").bytes_le
_CLSID_MARKER_FILL = uuid.UUID("7914e608-c892-11d0-8bb6-080009ee4e41").bytes_le
_CLSID_PIC_MARKER = uuid.UUID("7914e602-c892-11d0-8bb6-080009ee4e41").bytes_le
_LINE_DASH_BY_ENUM = {0: [], 1: [6, 3], 2: [2, 3], 3: [6, 3, 2, 3], 4: [6, 2, 2, 2, 2, 2]}


def _parse_color_at(blob: bytes, pos: int) -> dict[str, Any] | None:
    """Parse a single ArcObjects RgbColor or CmykColor right at its exact CLSID offset."""
    if pos < 0 or pos + 24 > len(blob):
        return None
    sig = blob[pos:pos + 16]
    if sig == _CLSID_RGB:
        ver = struct.unpack_from("<H", blob, pos + 16)[0]
        if ver in (1, 2, 3, 4) and pos + 45 <= len(blob):
            L, a, bb = struct.unpack_from("<ddd", blob, pos + 21)
            if 0.0 <= L <= 105.0 and -130.0 <= a <= 130.0 and -130.0 <= bb <= 130.0:
                # ArcObjects RgbColor ver>=1 stores NullColor/Transparency at pos+46 (0=opaque, 255=null/transparent)
                if pos + 47 <= len(blob):
                    is_null = bool(blob[pos + 46] == 255 or blob[pos + 19] == 1)
                else:
                    is_null = bool(blob[pos + 19] == 1)
                return {"pos": pos, "model": "lab_rgb", "hex": _lab_to_hex(L, a, bb), "null": is_null}
        r, g, b = blob[pos + 18], blob[pos + 19], blob[pos + 20]
        null_flag = blob[pos + 21] if pos + 21 < len(blob) else 0
        return {"pos": pos, "model": "rgb", "hex": _rgb_to_hex(r, g, b), "null": bool(null_flag == 1)}
    if sig == _CLSID_CMYK and pos + 26 <= len(blob):
        c, m, y, k = blob[pos + 20], blob[pos + 21], blob[pos + 22], blob[pos + 23]
        if c <= 100 and m <= 100 and y <= 100 and k <= 100:
            null_flag = blob[pos + 24]
            return {"pos": pos, "model": "cmyk", "cmyk": [c, m, y, k], "hex": _cmyk_to_hex(c, m, y, k), "null": bool(null_flag == 1)}
    return None


def _parse_simple_line_at(blob: bytes, pos: int) -> dict[str, Any] | None:
    """Parse SimpleLineSymbol at its exact CLSID offset (color, widthPt, styleEnum)."""
    if pos < 0 or pos + 40 > len(blob):
        return None
    col_pos = -1
    for sig in (_CLSID_RGB, _CLSID_CMYK):
        p = blob.find(sig, pos + 16, min(len(blob), pos + 40))
        if p != -1:
            col_pos = p
            break
    col = _parse_color_at(blob, col_pos) if col_pos >= 0 else None
    width_pt = 0.75
    style_enum = 0
    if col_pos >= 0 and blob[col_pos:col_pos + 16] == _CLSID_RGB and col_pos + 59 <= len(blob):
        try:
            w = struct.unpack_from("<d", blob, col_pos + 47)[0]
            if 0.05 <= w <= 36.0:
                width_pt = round(w, 2)
            st = struct.unpack_from("<I", blob, col_pos + 55)[0]
            if st in (0, 1, 2, 3, 4, 5):
                style_enum = st
        except Exception:
            pass
    is_null = bool((col and col.get("null")) or style_enum == 5)
    return {
        "color": col["hex"] if col else "#64748b",
        "widthPt": width_pt,
        "width": max(0.5, min(8.0, round(width_pt * 1.333, 2))),
        "dash": list(_LINE_DASH_BY_ENUM.get(style_enum, [])),
        "null": is_null,
    }


def _parse_simple_fill_at(blob: bytes, pos: int) -> dict[str, Any] | None:
    """Parse SimpleFillSymbol at its exact CLSID offset (outline SimpleLineSymbol + fill color)."""
    if pos < 0 or pos + 40 > len(blob):
        return None
    line_pos = blob.find(_CLSID_SIMPLE_LINE, pos + 16, min(len(blob), pos + 40))
    outline = _parse_simple_line_at(blob, line_pos) if line_pos >= 0 else None
    search_start = (line_pos + 75) if line_pos >= 0 else (pos + 18)
    fill_col = None
    for sig in (_CLSID_RGB, _CLSID_CMYK):
        p = blob.find(sig, search_start, min(len(blob), search_start + 80))
        if p != -1:
            fill_col = _parse_color_at(blob, p)
            break
    return {
        "color": fill_col["hex"] if fill_col else "#f3f3f3",
        "null": bool(fill_col and fill_col.get("null")),
        "outline": outline,
    }


def _parse_line_fill_at(blob: bytes, pos: int) -> dict[str, Any] | None:
    """Parse ArcObjects LineFillSymbol (7914e606) at its exact CLSID offset."""
    if pos < 0 or pos + 150 > len(blob):
        return None
    sl_pos = blob.find(_CLSID_SIMPLE_LINE, pos + 16, min(len(blob), pos + 64))
    if sl_pos < 0 or sl_pos + 125 > len(blob):
        return None
    line = _parse_simple_line_at(blob, sl_pos)
    if not line or line.get("null"):
        return None
    angle = 45.0
    offset_pt = 0.0
    spacing_pt = 8.0
    try:
        ang, loff, lsep = struct.unpack_from("<ddd", blob, sl_pos + 101)
        if -360.0 <= ang <= 360.0:
            angle = round(ang, 2)
        if -200.0 <= loff <= 200.0:
            offset_pt = round(loff, 2)
        if 0.5 <= lsep <= 200.0:
            spacing_pt = round(lsep, 2)
    except Exception:
        pass
    return {
        "kind": "hatch_fill",
        "color": line["color"],
        "width": line["width"],
        "widthPt": line["widthPt"],
        "angle": angle,
        "offsetPt": offset_pt,
        "spacingPt": spacing_pt,
        "spacing": max(3.0, round(spacing_pt * 1.333, 2)),
        "dash": line["dash"],
        "opacity": 1.0,
    }


def _parse_marker_fill_at(blob: bytes, pos: int, end_pos: int) -> dict[str, Any] | None:
    """Parse ArcObjects MarkerFillSymbol (7914e608) at its exact CLSID offset."""
    if pos < 0 or pos + 70 > end_pos:
        return None
    x_off_pt, y_off_pt, x_sep_pt, y_sep_pt = 0.0, 0.0, 12.0, 12.0
    try:
        xo, yo, xs, ys = struct.unpack_from("<dddd", blob, pos + 22)
        if -500.0 <= xo <= 500.0:
            x_off_pt = round(xo, 2)
        if -500.0 <= yo <= 500.0:
            y_off_pt = round(yo, 2)
        if 1.0 <= xs <= 500.0:
            x_sep_pt = round(xs, 2)
        if 1.0 <= ys <= 500.0:
            y_sep_pt = round(ys, 2)
    except Exception:
        pass
    sub = blob[pos:end_pos]
    pngs = _extract_pngs_with_meta(sub)
    if pngs:
        pm = pngs[0]
        return {
            "kind": "picture_marker_fill",
            "imageDataUrl": pm["imageDataUrl"],
            "sizePt": pm["sizePt"],
            "imgWidth": pm["width"],
            "imgHeight": pm["height"],
            "xOffsetPt": x_off_pt,
            "yOffsetPt": y_off_pt,
            "xSepPt": x_sep_pt,
            "ySepPt": y_sep_pt,
            "opacity": 1.0,
        }
    return None


def _extract_pngs_with_meta(blob: bytes) -> list[dict[str, Any]]:
    """Extract embedded PNG images + physical sizePt from PictureMarker/MarkerFill BLOBs."""
    out: list[dict[str, Any]] = []
    sig = b"\x89PNG\r\n\x1a\n"
    iend = b"IEND\xaeB\x60\x82"
    idx = 0
    while len(out) < 3:
        p = blob.find(sig, idx)
        if p == -1:
            break
        q = blob.find(iend, p + 8)
        if q == -1:
            break
        chunk = blob[p:q + len(iend)]
        if 64 <= len(chunk) <= 131072:
            w, h = (0, 0)
            if len(chunk) >= 26:
                w, h = struct.unpack(">II", chunk[16:24])
            size_pt = 6.0
            tail_end = min(len(blob) - 7, q + len(iend) + 140)
            for off in range(q + len(iend), tail_end):
                try:
                    v = struct.unpack_from("<d", blob, off)[0]
                    if 1.5 <= v <= 72.0 and abs(v - 1.0) > 0.01:
                        size_pt = round(v, 2)
                        break
                except Exception:
                    pass
            out.append({
                "imageDataUrl": "data:image/png;base64," + base64.b64encode(chunk).decode("ascii"),
                "width": w,
                "height": h,
                "sizePt": size_pt,
            })
        idx = q + len(iend)
    return out


def decode_arcobjects_symbol(symbol_type: str, blob: bytes, name: str = "", tags: str = "") -> tuple[dict[str, Any], list[str]]:
    """Decode an ArcObjects binary symbol BLOB into unified multi-layer Symbol IR."""
    if not blob:
        return {"version": 1, "type": symbol_type, "layers": []}, []

    colors = _extract_colors_from_blob(blob)
    fonts = _extract_fonts_from_blob(blob)
    png_items = _extract_pngs_with_meta(blob)
    found_clsids = [cname for clsid_bytes, cname in _SYMBOL_CLSIDS.items() if clsid_bytes in blob]

    valid_colors = [c for c in colors if not c.get("null")]
    primary_color = valid_colors[0]["hex"] if valid_colors else "#1e293b"
    secondary_color = valid_colors[1]["hex"] if len(valid_colors) > 1 else primary_color
    used_fonts = sorted({f["font"] for f in fonts if f.get("font")})

    layers: list[dict[str, Any]] = []
    tag_low = (tags or "").lower()

    if symbol_type == "marker":
        if png_items:
            pm = png_items[0]
            layers.append({
                "kind": "picture_marker",
                "imageDataUrl": pm["imageDataUrl"],
                "sizePt": pm["sizePt"],
                "size": max(4.0, round(pm["sizePt"] * 1.333, 2)),
                "imgWidth": pm["width"],
                "imgHeight": pm["height"],
                "opacity": 1.0,
            })
        elif fonts:
            for i, f in enumerate(fonts):
                col = valid_colors[min(i, len(valid_colors) - 1)]["hex"] if valid_colors else "#0f172a"
                layers.append({
                    "kind": "character_marker",
                    "font": f["font"],
                    "glyph": f.get("glyph") or 65,
                    "size": max(8, min(32, round(f.get("sizePt") or 14, 1))),
                    "color": col,
                    "opacity": 1.0,
                    "angle": 0,
                    "offsetX": 0,
                    "offsetY": 0,
                })
        else:
            layers.append({
                "kind": "simple_marker",
                "shape": "circle",
                "size": 10,
                "color": primary_color,
                "outlineColor": "#0f172a",
                "outlineWidth": 1,
                "opacity": 1.0,
            })
    elif symbol_type == "line":
        sl_pos = blob.find(_CLSID_SIMPLE_LINE)
        parsed_line = _parse_simple_line_at(blob, sl_pos) if sl_pos >= 0 else None
        is_dashed = any(k in tag_low for k in ["dash", "dot", "消失", "时令", "虚线", "地下", "界"])
        if parsed_line and not parsed_line["null"]:
            layers.append({
                "kind": "simple_line",
                "color": parsed_line["color"],
                "width": parsed_line["width"],
                "widthPt": parsed_line["widthPt"],
                "opacity": 1.0,
                "dash": parsed_line["dash"],
                "cap": "round",
                "join": "round",
            })
        elif parsed_line and parsed_line["null"]:
            layers.append({
                "kind": "simple_line",
                "color": parsed_line["color"],
                "width": parsed_line["width"],
                "widthPt": parsed_line["widthPt"],
                "opacity": 0.0,
                "nullColor": True,
                "dash": parsed_line["dash"],
                "cap": "round",
                "join": "round",
            })
        else:
            layers.append({
                "kind": "simple_line",
                "color": primary_color,
                "width": 1.2,
                "widthPt": 0.9,
                "opacity": 1.0,
                "dash": [6, 3] if is_dashed else [],
                "cap": "round",
                "join": "round",
            })
        if fonts:
            layers.append({
                "kind": "marker_line_decoration",
                "font": fonts[0]["font"],
                "glyph": fonts[0].get("glyph") or 65,
                "size": 10,
                "color": secondary_color,
                "interval": 24,
                "opacity": 1.0,
            })
        elif "HashLineSymbol" in found_clsids:
            layers.append({
                "kind": "hash_line",
                "color": primary_color,
                "length": 5,
                "interval": 10,
                "angle": 90,
                "opacity": 1.0,
            })
    elif symbol_type == "fill":
        sf_pos = blob.rfind(_CLSID_SIMPLE_FILL)
        parsed_fill = _parse_simple_fill_at(blob, sf_pos) if sf_pos >= 0 else None
        fill_col = parsed_fill["color"] if (parsed_fill and not parsed_fill["null"]) else (valid_colors[-1]["hex"] if valid_colors else "#f3f3f3")
        fill_null = bool(parsed_fill and parsed_fill["null"])
        if not fill_null:
            layers.append({
                "kind": "simple_fill",
                "color": fill_col,
                "opacity": 1.0,
            })

        # Parse all LineFillSymbol (7914e606) layers in exact bottom-to-top draw order
        lf_positions: list[int] = []
        idx = 0
        while True:
            p = blob.find(_CLSID_LINE_FILL, idx)
            if p == -1:
                break
            lf_positions.append(p)
            idx = p + 16
        for p in reversed(lf_positions):
            lf = _parse_line_fill_at(blob, p)
            if lf:
                layers.append(lf)

        # Parse all MarkerFillSymbol (7914e608) layers with exact X/Y offset & separation
        mf_positions: list[int] = []
        idx = 0
        while True:
            p = blob.find(_CLSID_MARKER_FILL, idx)
            if p == -1:
                break
            mf_positions.append(p)
            idx = p + 16
        if mf_positions:
            mf_layers: list[dict[str, Any]] = []
            for i, p in enumerate(mf_positions):
                next_candidates = [x for x in (mf_positions[i + 1] if i + 1 < len(mf_positions) else -1, sf_pos, len(blob)) if x > p]
                end_p = min(next_candidates) if next_candidates else len(blob)
                mf = _parse_marker_fill_at(blob, p, end_p)
                if mf:
                    mf_layers.append(mf)
            for mf in reversed(mf_layers):
                layers.append(mf)
        elif png_items:
            for pm in png_items:
                layers.append({
                    "kind": "picture_marker_fill",
                    "imageDataUrl": pm["imageDataUrl"],
                    "sizePt": pm["sizePt"],
                    "imgWidth": pm["width"],
                    "imgHeight": pm["height"],
                    "opacity": 1.0,
                })

        if fonts:
            outline_col = parsed_fill["outline"]["color"] if (parsed_fill and parsed_fill.get("outline")) else "#64748b"
            layers.append({
                "kind": "marker_fill",
                "font": fonts[0]["font"],
                "glyph": fonts[0].get("glyph") or 65,
                "color": outline_col,
                "size": 9,
                "spacingX": 16,
                "spacingY": 16,
                "opacity": 1.0,
            })
        outline = parsed_fill.get("outline") if parsed_fill else None
        if outline and not outline["null"]:
            layers.append({
                "kind": "simple_line",
                "color": outline["color"],
                "width": outline["width"],
                "widthPt": outline["widthPt"],
                "opacity": 1.0,
                "dash": outline["dash"],
            })
        elif not outline:
            sl_pos = blob.rfind(_CLSID_SIMPLE_LINE)
            fallback_ln = _parse_simple_line_at(blob, sl_pos) if sl_pos >= 0 else None
            if fallback_ln and not fallback_ln["null"]:
                layers.append({
                    "kind": "simple_line",
                    "color": fallback_ln["color"],
                    "width": fallback_ln["width"],
                    "widthPt": fallback_ln["widthPt"],
                    "opacity": 1.0,
                    "dash": fallback_ln["dash"],
                })
    else:
        layers.append({
            "kind": "text_symbol",
            "font": fonts[0]["font"] if fonts else "Microsoft YaHei",
            "size": fonts[0]["sizePt"] if fonts else 12,
            "color": primary_color,
            "haloColor": "#ffffff",
            "haloWidth": 1.5,
        })

    ir = {
        "version": 1,
        "type": symbol_type,
        "sourceFormat": "arcgis_style",
        "arcClasses": found_clsids,
        "layers": layers,
        "cmykColors": [c["cmyk"] for c in colors if c.get("model") == "cmyk"][:4],
    }
    return ir, used_fonts


def _conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    FONTS_DIR.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(str(DB_PATH), timeout=15.0)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA foreign_keys=ON")
    return c


def _init_db() -> None:
    with _LOCK:
        with _conn() as c:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS libraries (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                source_format TEXT NOT NULL DEFAULT 'builtin',
                source_path TEXT DEFAULT '',
                description TEXT DEFAULT '',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS symbols (
                id TEXT PRIMARY KEY,
                library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
                symbol_type TEXT NOT NULL,
                name TEXT NOT NULL,
                code TEXT DEFAULT '',
                category TEXT DEFAULT '',
                tags TEXT DEFAULT '',
                favorite INTEGER NOT NULL DEFAULT 0,
                ir_json TEXT NOT NULL,
                used_fonts_json TEXT NOT NULL DEFAULT '[]',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_symbols_lib_type ON symbols(library_id, symbol_type);
            CREATE INDEX IF NOT EXISTS idx_symbols_cat ON symbols(category);
            CREATE INDEX IF NOT EXISTS idx_symbols_code ON symbols(code);
            CREATE TABLE IF NOT EXISTS mapping_rules (
                id TEXT PRIMARY KEY,
                library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
                ysdm TEXT DEFAULT '',
                mdigs_code TEXT DEFAULT '',
                gtdm TEXT DEFAULT '',
                category_name TEXT DEFAULT '',
                feature_name TEXT DEFAULT '',
                geom_type TEXT DEFAULT '',
                fc_code TEXT DEFAULT '',
                symbol_id TEXT DEFAULT '',
                note TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_rules_lib_ysdm ON mapping_rules(library_id, ysdm);
            CREATE TABLE IF NOT EXISTS fonts (
                id TEXT PRIMARY KEY,
                font_name TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                format TEXT NOT NULL DEFAULT 'ttf',
                size_bytes INTEGER NOT NULL DEFAULT 0,
                uploaded_at REAL NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                source TEXT NOT NULL DEFAULT 'user'
            );
            """)
            cols = {r["name"] for r in c.execute("PRAGMA table_info(fonts)").fetchall()}
            if "enabled" not in cols:
                c.execute("ALTER TABLE fonts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1")
            if "source" not in cols:
                c.execute("ALTER TABLE fonts ADD COLUMN source TEXT NOT NULL DEFAULT 'user'")
            sym_cols = {r["name"] for r in c.execute("PRAGMA table_info(symbols)").fetchall()}
            if "qgis_xml" not in sym_cols:
                c.execute("ALTER TABLE symbols ADD COLUMN qgis_xml TEXT NOT NULL DEFAULT ''")
            c.executescript("""
            CREATE TABLE IF NOT EXISTS rule_schemes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                source_type TEXT NOT NULL DEFAULT 'user',
                library_id TEXT NOT NULL DEFAULT 'builtin-geoworkspace-topo-standard',
                is_default INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            """)
            rule_cols = {r["name"] for r in c.execute("PRAGMA table_info(mapping_rules)").fetchall()}
            if "gtdm" not in rule_cols:
                c.execute("ALTER TABLE mapping_rules ADD COLUMN gtdm TEXT DEFAULT ''")
            if "scheme_id" not in rule_cols:
                c.execute("ALTER TABLE mapping_rules ADD COLUMN scheme_id TEXT DEFAULT 'scheme-mdigs-topo'")
            if "fallback_color" not in rule_cols:
                c.execute("ALTER TABLE mapping_rules ADD COLUMN fallback_color TEXT DEFAULT ''")
            c.execute("CREATE INDEX IF NOT EXISTS idx_rules_lib_gtdm ON mapping_rules(library_id, gtdm)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_rules_scheme_ysdm ON mapping_rules(scheme_id, ysdm)")

            # Purge legacy/deprecated junk libraries (builtin-gb-core, Ztgeo.Cadastral.V1, old raw MDIGS)
            c.execute("DELETE FROM libraries WHERE id='builtin-gb-core'")
            c.execute("DELETE FROM libraries WHERE lower(name) LIKE '%ztgeo.cadastral%'")
            c.execute("DELETE FROM libraries WHERE name LIKE 'MDIGS地形图图式%'")

            _sync_disk_fonts(c)

        # Ensure official built-in GeoWorkspace.Topo.Standard library is seeded via SLYR engine
        need_seed = False
        with _conn() as c:
            row = c.execute("SELECT COUNT(*) AS n FROM symbols WHERE library_id=?", (BUILTIN_LIB_ID,)).fetchone()
            if not row or row["n"] == 0:
                need_seed = True
            else:
                sample = c.execute("SELECT ir_json FROM symbols WHERE library_id=? LIMIT 1", (BUILTIN_LIB_ID,)).fetchone()
                if not sample or '"slyr-qgis"' not in (sample["ir_json"] or "") or '"version": 3' not in (sample["ir_json"] or ""):
                    need_seed = True
        if need_seed and BUILTIN_STYLE_FILE.is_file():
            import_style_file(
                str(BUILTIN_STYLE_FILE),
                library_name=BUILTIN_LIB_NAME,
                force_lib_id=BUILTIN_LIB_ID,
                source_format="builtin",
                description="GeoWorkspaceStudio 内置标准地形图图式库（SLYR + QGIS XML 引擎解析）",
                skip_init=True,
            )
        with _conn() as c:
            _sync_builtin_gtdm_rules(c)
            _seed_dltb_carto_library(c)
            _sync_builtin_rule_schemes(c)


def _load_gtdm_from_xlsx(xlsx_path: Path) -> dict[tuple[str, str, str], str]:
    """Zero-dependency parser for GeoWorkspace.Topo.Standard.rules.xlsx GTDM column."""
    import xml.etree.ElementTree as ET
    import zipfile
    if not xlsx_path.is_file():
        return {}
    mapping: dict[tuple[str, str, str], str] = {}
    try:
        with zipfile.ZipFile(xlsx_path) as z:
            ss: list[str] = []
            if "xl/sharedStrings.xml" in z.namelist():
                sr = ET.fromstring(z.read("xl/sharedStrings.xml"))
                for si in sr:
                    if si.tag.endswith("}si"):
                        ss.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
            root = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
            ns_uri = root.tag.split("}")[0].strip("{") if "}" in root.tag else ""
            row_tag = f"{{{ns_uri}}}row" if ns_uri else "row"
            c_tag = f"{{{ns_uri}}}c" if ns_uri else "c"
            v_tag = f"{{{ns_uri}}}v" if ns_uri else "v"
            is_tag = f"{{{ns_uri}}}is" if ns_uri else "is"
            t_tag = f"{{{ns_uri}}}t" if ns_uri else "t"
            col_map: dict[str, str] = {}
            for idx, r in enumerate(root.iter(row_tag)):
                cells: dict[str, str] = {}
                for c_el in r.findall(c_tag):
                    ref = c_el.attrib.get("r", "")
                    col = "".join(ch for ch in ref if ch.isalpha())
                    ct = c_el.attrib.get("t", "")
                    is_el = c_el.find(is_tag)
                    v_el = c_el.find(v_tag)
                    if ct == "inlineStr" and is_el is not None:
                        val = "".join(t.text or "" for t in is_el.iter(t_tag))
                    elif ct == "s" and v_el is not None and v_el.text:
                        val = ss[int(v_el.text)]
                    elif v_el is not None and v_el.text is not None:
                        val = v_el.text
                    else:
                        val = ""
                    cells[col] = val.strip()
                if idx == 0:
                    for col, name in cells.items():
                        col_map[name] = col
                    continue
                ysdm = cells.get(col_map.get("规范要素代码", "C"), "")
                mdigs = cells.get(col_map.get("MDIGS代码", "D"), "")
                fc = cells.get(col_map.get("要素分层", "F"), "")
                gtdm = cells.get(col_map.get("GTDM", "M"), "")
                if gtdm and (ysdm or mdigs):
                    mapping[(ysdm, mdigs, fc)] = gtdm
                    mapping.setdefault((ysdm, mdigs, ""), gtdm)
                    if mdigs:
                        mapping.setdefault(("", mdigs, ""), gtdm)
    except Exception:
        return {}
    return mapping


def _sync_builtin_gtdm_rules(c: sqlite3.Connection) -> int:
    """Backfill GTDM (国土代码) onto builtin GeoWorkspace.Topo.Standard mapping rules."""
    if not BUILTIN_RULES_FILE.is_file():
        return 0
    has_gtdm = c.execute(
        "SELECT COUNT(*) AS n FROM mapping_rules WHERE library_id=? AND gtdm != ''",
        (BUILTIN_LIB_ID,),
    ).fetchone()["n"]
    if has_gtdm >= 900:
        return int(has_gtdm)
    gtdm_map = _load_gtdm_from_xlsx(BUILTIN_RULES_FILE)
    if not gtdm_map:
        return 0
    rows = c.execute(
        "SELECT id, ysdm, mdigs_code, fc_code FROM mapping_rules WHERE library_id=?",
        (BUILTIN_LIB_ID,),
    ).fetchall()
    updates = []
    for r in rows:
        ysdm = (r["ysdm"] or "").strip()
        mdigs = (r["mdigs_code"] or "").strip()
        fc = (r["fc_code"] or "").strip()
        gtdm = gtdm_map.get((ysdm, mdigs, fc)) or gtdm_map.get((ysdm, mdigs, "")) or gtdm_map.get(("", mdigs, "")) or ""
        if gtdm:
            updates.append((gtdm, r["id"]))
    if updates:
        c.executemany("UPDATE mapping_rules SET gtdm=? WHERE id=?", updates)
    return len(updates)


def _extract_ttf_family_name(raw_bytes: bytes) -> str:
    """Read TrueType/OpenType name table (nameID=1 Family Name) from font bytes."""
    try:
        if len(raw_bytes) < 12:
            return ""
        num_tables = struct.unpack(">H", raw_bytes[4:6])[0]
        if num_tables <= 0 or num_tables > 128:
            return ""
        name_off = name_len = 0
        for i in range(num_tables):
            off = 12 + i * 16
            if off + 16 > len(raw_bytes):
                break
            if raw_bytes[off:off + 4] == b"name":
                name_off, name_len = struct.unpack(">II", raw_bytes[off + 8:off + 16])
                break
        if not name_off or name_off + 6 > len(raw_bytes):
            return ""
        _fmt, count, str_off = struct.unpack(">HHH", raw_bytes[name_off:name_off + 6])
        best_win = ""
        best_mac = ""
        for i in range(count):
            rec = name_off + 6 + i * 12
            if rec + 12 > len(raw_bytes):
                break
            pid, eid, _lid, nid, length, offset = struct.unpack(">HHHHHH", raw_bytes[rec:rec + 12])
            if nid != 1 or length <= 0:
                continue
            s_start = name_off + str_off + offset
            if s_start + length > len(raw_bytes):
                continue
            chunk = raw_bytes[s_start:s_start + length]
            if pid in (0, 3):
                val = chunk.decode("utf-16-be", "ignore").strip()
                if val and not best_win:
                    best_win = val
            elif pid == 1:
                val = chunk.decode("latin1", "ignore").strip()
                if val and not best_mac:
                    best_mac = val
        return best_win or best_mac
    except Exception:
        return ""


def _sync_disk_fonts(c: sqlite3.Connection) -> None:
    """Auto-discover & auto-install fonts dropped into assets/fonts/ or symbol_fonts/."""
    now = time.time()
    for folder, src in ((BUILTIN_FONTS_DIR, "builtin"), (FONTS_DIR, "user")):
        if not folder.is_dir():
            continue
        try:
            for fp in sorted(folder.iterdir()):
                if not fp.is_file():
                    continue
                ext = fp.suffix.lower().lstrip(".")
                if ext not in {"ttf", "otf", "woff2", "woff"}:
                    continue
                fname = (_extract_ttf_family_name(fp.read_bytes()) if ext in {'ttf', 'otf'} else '') or fp.stem.strip()
                if not fname:
                    continue
                existing = c.execute("SELECT id, file_name, source FROM fonts WHERE lower(font_name)=lower(?)", (fname,)).fetchone()
                if not existing:
                    c.execute(
                        "INSERT INTO fonts (id, font_name, file_name, format, size_bytes, uploaded_at, enabled, source) VALUES (?,?,?,?,?,?,1,?)",
                        (f"font-{uuid.uuid4().hex[:10]}", fname, fp.name, ext, fp.stat().st_size, now, src),
                    )
        except OSError:
            pass


def _seed_builtin_library(c: sqlite3.Connection) -> None:
    now = time.time()
    c.execute(
        "INSERT OR REPLACE INTO libraries (id, name, source_format, source_path, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
        ("builtin-gb-core", "ZEROGIS 国标基础符号库", "builtin", "", "内置常用点、线、面与注记文本基础图式预设", now, now),
    )
    presets = [
        ("marker", "等级三角点", "11010210", "测量控制点", "控制点;三角点;国标", {"version": 1, "type": "marker", "layers": [{"kind": "simple_marker", "shape": "triangle", "size": 12, "color": "#ffffff", "outlineColor": "#0f172a", "outlineWidth": 1.6}, {"kind": "simple_marker", "shape": "circle", "size": 3, "color": "#0f172a", "outlineColor": "#0f172a", "outlineWidth": 0}]}),
        ("marker", "图根控制点", "11010315", "测量控制点", "控制点;图根点;国标", {"version": 1, "type": "marker", "layers": [{"kind": "simple_marker", "shape": "circle", "size": 10, "color": "#ffffff", "outlineColor": "#0f172a", "outlineWidth": 1.5}, {"kind": "simple_marker", "shape": "circle", "size": 3, "color": "#0f172a", "outlineColor": "#0f172a", "outlineWidth": 0}]}),
        ("marker", "界址点", "20010100", "地籍权属", "界址点;宗地;红圈", {"version": 1, "type": "marker", "layers": [{"kind": "simple_marker", "shape": "circle", "size": 9, "color": "#ffffff", "outlineColor": "#dc2626", "outlineWidth": 1.8}]}),
        ("marker", "水准点", "11020110", "测量控制点", "水准点;高程", {"version": 1, "type": "marker", "layers": [{"kind": "simple_marker", "shape": "square", "size": 10, "color": "#ffffff", "outlineColor": "#0f172a", "outlineWidth": 1.5}, {"kind": "simple_marker", "shape": "circle", "size": 3, "color": "#0f172a", "outlineColor": "#0f172a", "outlineWidth": 0}]}),
        ("line", "常年单线河", "21010140", "水系", "河流;单线河;水系", {"version": 1, "type": "line", "layers": [{"kind": "simple_line", "color": "#00aeef", "width": 1.6, "dash": [], "cap": "round", "join": "round"}]}),
        ("line", "时令河", "21020060", "水系", "时令河;虚线;水系", {"version": 1, "type": "line", "layers": [{"kind": "simple_line", "color": "#00aeef", "width": 1.4, "dash": [7, 4], "cap": "round", "join": "round"}]}),
        ("line", "标准轨铁路", "41010140", "交通", "铁路;黑白相间;复合线", {"version": 1, "type": "line", "layers": [{"kind": "simple_line", "color": "#0f172a", "width": 3.4, "dash": [], "cap": "butt", "join": "miter"}, {"kind": "simple_line", "color": "#ffffff", "width": 2.0, "dash": [8, 8], "cap": "butt", "join": "miter"}]}),
        ("line", "县级行政界线", "61030140", "境界", "行政界线;点划线", {"version": 1, "type": "line", "layers": [{"kind": "simple_line", "color": "#475569", "width": 1.8, "dash": [10, 4, 2, 4], "cap": "round", "join": "round"}]}),
        ("line", "宗地界址线", "20010200", "地籍权属", "界址线;红线;宗地", {"version": 1, "type": "line", "layers": [{"kind": "simple_line", "color": "#dc2626", "width": 1.8, "dash": [], "cap": "round", "join": "round"}]}),
        ("fill", "水田", "20010101", "土地利用", "水田;耕地;三调", {"version": 1, "type": "fill", "layers": [{"kind": "simple_fill", "color": "#fdf3a7", "opacity": 0.78}, {"kind": "simple_line", "color": "#b49b38", "width": 0.8, "dash": []}]}),
        ("fill", "旱地", "20010103", "土地利用", "旱地;耕地;三调", {"version": 1, "type": "fill", "layers": [{"kind": "simple_fill", "color": "#fce7b2", "opacity": 0.78}, {"kind": "simple_line", "color": "#b48a38", "width": 0.8, "dash": []}]}),
        ("fill", "常年双线河构面", "21010170", "水系", "水域;双线河;构面", {"version": 1, "type": "fill", "layers": [{"kind": "simple_fill", "color": "#d8f3fc", "opacity": 0.82}, {"kind": "simple_line", "color": "#0095d9", "width": 1.0, "dash": []}]}),
        ("fill", "城镇住宅用地", "20010701", "土地利用", "建设用地;住宅;三调", {"version": 1, "type": "fill", "layers": [{"kind": "simple_fill", "color": "#f6c6c7", "opacity": 0.75}, {"kind": "simple_line", "color": "#d66b6d", "width": 0.9, "dash": []}]}),
        ("fill", "乔木林地", "20010301", "土地利用", "林地;植被;三调", {"version": 1, "type": "fill", "layers": [{"kind": "simple_fill", "color": "#bce6b6", "opacity": 0.78}, {"kind": "hatch_fill", "color": "#4f9a53", "angle": 45, "spacing": 8, "width": 0.7}, {"kind": "simple_line", "color": "#4f9a53", "width": 0.8, "dash": []}]}),
        ("text", "行政区划注记", "TXT-XZQ", "国标注记", "行政区;黑体;光晕", {"version": 1, "type": "text", "layers": [{"kind": "text_symbol", "font": "SimHei", "size": 14, "color": "#0f172a", "haloColor": "#ffffff", "haloWidth": 2.0, "letterSpacing": 2}]}),
        ("text", "水系斜体注记", "TXT-HYD", "国标注记", "水系;蓝字;斜体", {"version": 1, "type": "text", "layers": [{"kind": "text_symbol", "font": "Microsoft YaHei", "size": 11, "color": "#0284c7", "haloColor": "#ffffff", "haloWidth": 1.6, "italic": True, "letterSpacing": 1}]}),
        ("text", "宗地号注记", "TXT-ZDH", "地籍权属", "宗地;地籍;等线", {"version": 1, "type": "text", "layers": [{"kind": "text_symbol", "font": "Microsoft YaHei", "size": 10.5, "color": "#b91c1c", "haloColor": "#ffffff", "haloWidth": 1.5}]}),
    ]
    for idx, (stype, name, code, cat, tags, ir) in enumerate(presets, 1):
        c.execute(
            "INSERT OR IGNORE INTO symbols (id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (f"builtin-{stype}-{idx:03d}", "builtin-gb-core", stype, name, code, cat, tags, 1 if idx <= 6 else 0, json.dumps(ir, ensure_ascii=False), "[]", now, now),
        )


def _get_uploaded_font_names(c: sqlite3.Connection) -> set[str]:
    rows = c.execute("SELECT font_name FROM fonts WHERE enabled=1").fetchall()
    return {r["font_name"].strip().lower() for r in rows if r["font_name"]}


def list_fonts() -> dict[str, Any]:
    _init_db()
    with _conn() as c:
        _sync_disk_fonts(c)
        uploaded_rows = [dict(r) for r in c.execute("SELECT * FROM fonts ORDER BY CASE WHEN source='builtin' THEN 0 ELSE 1 END, uploaded_at DESC").fetchall()]
        uploaded_set = {r["font_name"].strip().lower() for r in uploaded_rows if r.get("enabled", 1)}
        ref_counts: dict[str, int] = {}
        for r in c.execute("SELECT used_fonts_json FROM symbols WHERE used_fonts_json != '[]'").fetchall():
            try:
                for fn in json.loads(r["used_fonts_json"] or "[]"):
                    if fn:
                        ref_counts[fn] = ref_counts.get(fn, 0) + 1
            except Exception:
                pass
        missing: list[dict[str, Any]] = []
        referenced: list[dict[str, Any]] = []
        for fn, cnt in sorted(ref_counts.items(), key=lambda x: -x[1]):
            avail = _is_font_available(fn, uploaded_set)
            entry = {
                "fontName": fn, "refCount": cnt, "available": avail,
                "source": "uploaded" if fn.lower() in uploaded_set else ("system" if avail else "missing"),
            }
            referenced.append(entry)
            if not avail:
                missing.append(entry)
        for u in uploaded_rows:
            u["url"] = f"/api/symbols/fonts/{u['file_name']}"
            u["enabled"] = bool(u.get("enabled", 1))
            u["source"] = u.get("source") or "user"
            u["refCount"] = sum(cnt for k, cnt in ref_counts.items() if k.lower() == str(u["font_name"]).lower())
        sys_fonts_all = _scan_system_fonts()
        curated_sys = [
            cand for cand in [
                "ESRI Default Marker", "ESRI Dimensioning", "ESRI Cartography",
                "Wingdings", "Wingdings 2", "Wingdings 3", "Webdings", "Symbol",
                "Segoe UI Symbol", "Arial", "Times New Roman", "宋体", "SimSun", "黑体", "SimHei", "微软雅黑", "Microsoft YaHei",
            ] if cand.lower() in sys_fonts_all
        ]
        return {
            "ok": True,
            "fonts": uploaded_rows,
            "referencedFonts": referenced,
            "missingFonts": missing,
            "systemFonts": curated_sys,
            "autoInstallDir": str(BUILTIN_FONTS_DIR),
        }


def list_libraries() -> dict[str, Any]:
    _init_db()
    with _conn() as c:
        libs = [
            dict(r)
            for r in c.execute(
                "SELECT * FROM libraries ORDER BY CASE WHEN source_format='builtin' OR id=? THEN 0 ELSE 1 END, updated_at DESC",
                (BUILTIN_LIB_ID,),
            ).fetchall()
        ]
        uploaded_set = _get_uploaded_font_names(c)
        for lib in libs:
            counts = {
                r["symbol_type"]: r["n"]
                for r in c.execute("SELECT symbol_type, COUNT(*) AS n FROM symbols WHERE library_id=? GROUP BY symbol_type", (lib["id"],)).fetchall()
            }
            lib["counts"] = {
                "marker": counts.get("marker", 0),
                "line": counts.get("line", 0),
                "fill": counts.get("fill", 0),
                "text": counts.get("text", 0),
                "total": sum(counts.values()),
            }
            rrow = c.execute("SELECT COUNT(*) AS n FROM mapping_rules WHERE library_id=?", (lib["id"],)).fetchone()
            lib["ruleCount"] = rrow["n"] if rrow else 0
            miss_syms = 0
            for r in c.execute("SELECT used_fonts_json FROM symbols WHERE library_id=? AND used_fonts_json != '[]'", (lib["id"],)).fetchall():
                try:
                    uf = json.loads(r["used_fonts_json"] or "[]")
                    if any(not _is_font_available(fn, uploaded_set) for fn in uf):
                        miss_syms += 1
                except Exception:
                    pass
            lib["missingSymbolCount"] = miss_syms
        fonts_info = list_fonts()
        return {"ok": True, "libraries": libs, "fonts": fonts_info["fonts"], "missingFonts": fonts_info["missingFonts"]}


def upload_font(filename: str, raw_bytes: bytes, font_name: str = "") -> dict[str, Any]:
    _init_db()
    safe = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]", "_", Path(filename).name)
    ext = Path(safe).suffix.lower().lstrip(".")
    if ext not in {"ttf", "otf", "woff2", "woff"}:
        return {"ok": False, "error": "仅支持 .ttf / .otf / .woff2 / .woff 字体文件"}
    if not raw_bytes or len(raw_bytes) > 40 * 1024 * 1024:
        return {"ok": False, "error": "字体文件为空或超过 40MB 限制"}
    fname = (font_name or (_extract_ttf_family_name(raw_bytes) if ext in {"ttf", "otf"} else "") or Path(safe).stem).strip()
    FONTS_DIR.mkdir(parents=True, exist_ok=True)
    target = FONTS_DIR / safe
    target.write_bytes(raw_bytes)
    now = time.time()
    fid = f"font-{uuid.uuid4().hex[:10]}"
    with _LOCK:
        with _conn() as c:
            c.execute(
                "INSERT INTO fonts (id, font_name, file_name, format, size_bytes, uploaded_at) VALUES (?,?,?,?,?,?) "
                "ON CONFLICT(font_name) DO UPDATE SET file_name=excluded.file_name, format=excluded.format, size_bytes=excluded.size_bytes, uploaded_at=excluded.uploaded_at",
                (fid, fname, safe, ext, len(raw_bytes), now),
            )
    return {"ok": True, "fontName": fname, "fileName": safe, "url": f"/api/symbols/fonts/{safe}", "sizeBytes": len(raw_bytes)}


def toggle_font(font_id: str, enabled: bool) -> dict[str, Any]:
    _init_db()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, font_name FROM fonts WHERE id=? OR lower(font_name)=lower(?)", (font_id, font_id)).fetchone()
            if not row:
                return {"ok": False, "error": "未找到该字体资源"}
            c.execute("UPDATE fonts SET enabled=? WHERE id=?", (1 if enabled else 0, row["id"]))
    return {"ok": True, "id": row["id"], "fontName": row["font_name"], "enabled": bool(enabled)}


def delete_font(font_id: str) -> dict[str, Any]:
    _init_db()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, font_name, file_name, source FROM fonts WHERE id=? OR lower(font_name)=lower(?)", (font_id, font_id)).fetchone()
            if not row:
                return {"ok": False, "error": "未找到该字体资源"}
            if row["source"] == "builtin":
                return {"ok": False, "error": "内置自动安装字体不可卸载，可点击「停用」热拔出"}
            c.execute("DELETE FROM fonts WHERE id=?", (row["id"],))
            fp = FONTS_DIR / Path(row["file_name"]).name
            try:
                if fp.is_file():
                    fp.unlink()
            except OSError:
                pass
    return {"ok": True, "deleted": row["id"], "fontName": row["font_name"]}


def get_font_file(file_name: str) -> tuple[bytes, str] | None:
    safe = Path(file_name).name
    fp = FONTS_DIR / safe
    if not fp.is_file():
        fp = BUILTIN_FONTS_DIR / safe
    if not fp.is_file():
        return None
    ext = fp.suffix.lower()
    ctype = {".ttf": "font/ttf", ".otf": "font/otf", ".woff2": "font/woff2", ".woff": "font/woff"}.get(ext, "application/octet-stream")
    return fp.read_bytes(), ctype


def query_symbols(
    library_id: str = "",
    symbol_type: str = "",
    category: str = "",
    q: str = "",
    favorite_only: bool = False,
    missing_fonts_only: bool = False,
    missing_font: str = "",
    page: int = 1,
    page_size: int = 60,
) -> dict[str, Any]:
    _init_db()
    page = max(1, int(page or 1))
    page_size = max(12, min(200, int(page_size or 60)))
    where = ["1=1"]
    params: list[Any] = []
    if library_id:
        where.append("library_id = ?")
        params.append(library_id)
    if symbol_type and symbol_type != "all":
        where.append("symbol_type = ?")
        params.append(symbol_type)
    if category:
        where.append("category = ?")
        params.append(category)
    if favorite_only:
        where.append("favorite = 1")
    if q:
        like = f"%{q.strip()}%"
        where.append("(name LIKE ? OR code LIKE ? OR category LIKE ? OR tags LIKE ?)")
        params.extend([like, like, like, like])
    clause = " AND ".join(where)
    with _conn() as c:
        uploaded_set = _get_uploaded_font_names(c)
        if missing_fonts_only or missing_font:
            all_rows = c.execute(
                f"SELECT * FROM symbols WHERE {clause} AND used_fonts_json != '[]' ORDER BY favorite DESC, symbol_type ASC, code ASC, name ASC",
                params,
            ).fetchall()
            filtered_items = []
            mf_low = missing_font.strip().lower()
            for r in all_rows:
                used = json.loads(r["used_fonts_json"] or "[]")
                miss = [fn for fn in used if not _is_font_available(fn, uploaded_set)]
                if not miss:
                    continue
                if mf_low and not any(fn.lower() == mf_low for fn in miss):
                    continue
                d = dict(r)
                d["ir"] = json.loads(d.pop("ir_json") or "{}")
                d["usedFonts"] = used
                d["missingFonts"] = miss
                d["favorite"] = bool(d["favorite"])
                d["hasQgisXml"] = bool(d.get("qgis_xml"))
                d.pop("qgis_xml", None)
                filtered_items.append(d)
            total = len(filtered_items)
            missing_sym_count = total
            start = (page - 1) * page_size
            items = filtered_items[start:start + page_size]
        else:
            total = c.execute(f"SELECT COUNT(*) AS n FROM symbols WHERE {clause}", params).fetchone()["n"]
            rows = c.execute(
                f"SELECT * FROM symbols WHERE {clause} ORDER BY favorite DESC, symbol_type ASC, code ASC, name ASC LIMIT ? OFFSET ?",
                params + [page_size, (page - 1) * page_size],
            ).fetchall()
            items = []
            for r in rows:
                d = dict(r)
                d["ir"] = json.loads(d.pop("ir_json") or "{}")
                used = json.loads(d.pop("used_fonts_json") or "[]")
                d["usedFonts"] = used
                d["missingFonts"] = [fn for fn in used if not _is_font_available(fn, uploaded_set)]
                d["favorite"] = bool(d["favorite"])
                d["hasQgisXml"] = bool(d.get("qgis_xml"))
                d.pop("qgis_xml", None)
                items.append(d)
            missing_sym_count = 0
            for r in c.execute(f"SELECT used_fonts_json FROM symbols WHERE {clause} AND used_fonts_json != '[]'", params).fetchall():
                try:
                    uf = json.loads(r["used_fonts_json"] or "[]")
                    if any(not _is_font_available(fn, uploaded_set) for fn in uf):
                        missing_sym_count += 1
                except Exception:
                    pass
        cat_where = ["1=1"]
        cat_params: list[Any] = []
        if library_id:
            cat_where.append("library_id = ?")
            cat_params.append(library_id)
        if symbol_type and symbol_type != "all":
            cat_where.append("symbol_type = ?")
            cat_params.append(symbol_type)
        cat_rows = c.execute(
            f"SELECT COALESCE(NULLIF(category, ''), '未分类') AS cat, COUNT(*) AS n FROM symbols WHERE {' AND '.join(cat_where)} GROUP BY cat ORDER BY n DESC, cat ASC LIMIT 120",
            cat_params,
        ).fetchall()
        return {
            "ok": True,
            "items": items,
            "total": total,
            "missingSymbolCount": missing_sym_count,
            "page": page,
            "pageSize": page_size,
            "categories": [{"name": r["cat"], "count": r["n"]} for r in cat_rows],
        }


def query_mapping_rules(
    library_id: str = "",
    q: str = "",
    geom_type: str = "",
    page: int = 1,
    page_size: int = 50,
    scheme_id: str = "",
) -> dict[str, Any]:
    _init_db()
    page = max(1, int(page or 1))
    page_size = max(10, min(200, int(page_size or 50)))
    where = ["1=1"]
    params: list[Any] = []
    if scheme_id:
        where.append("r.scheme_id = ?")
        params.append(scheme_id)
    elif library_id:
        where.append("r.library_id = ?")
        params.append(library_id)
    if geom_type:
        where.append("r.geom_type = ?")
        params.append(geom_type)
    if q:
        like = f"%{q.strip()}%"
        where.append("(r.ysdm LIKE ? OR r.mdigs_code LIKE ? OR r.gtdm LIKE ? OR r.category_name LIKE ? OR r.feature_name LIKE ? OR r.fc_code LIKE ? OR r.note LIKE ?)")
        params.extend([like, like, like, like, like, like, like])
    clause = " AND ".join(where)
    with _conn() as c:
        total = c.execute(f"SELECT COUNT(*) AS n FROM mapping_rules r WHERE {clause}", params).fetchone()["n"]
        rows = c.execute(
            f"SELECT r.*, s.name AS symbol_name, s.symbol_type, s.ir_json AS symbol_ir_json FROM mapping_rules r LEFT JOIN symbols s ON s.id = r.symbol_id WHERE {clause} ORDER BY r.ysdm ASC, r.mdigs_code ASC LIMIT ? OFFSET ?",
            params + [page_size, (page - 1) * page_size],
        ).fetchall()
        items = []
        for r in rows:
            d = dict(r)
            raw_ir = d.pop("symbol_ir_json", "")
            try:
                d["symbol_ir"] = json.loads(raw_ir) if raw_ir else None
            except Exception:
                d["symbol_ir"] = None
            items.append(d)
        return {"ok": True, "items": items, "total": total, "page": page, "pageSize": page_size}


def toggle_favorite(symbol_id: str) -> dict[str, Any]:
    _init_db()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT favorite FROM symbols WHERE id=?", (symbol_id,)).fetchone()
            if not row:
                return {"ok": False, "error": "符号不存在"}
            nxt = 0 if row["favorite"] else 1
            c.execute("UPDATE symbols SET favorite=?, updated_at=? WHERE id=?", (nxt, time.time(), symbol_id))
            return {"ok": True, "id": symbol_id, "favorite": bool(nxt)}


def delete_library(library_id: str) -> dict[str, Any]:
    _init_db()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, source_format FROM libraries WHERE id=?", (library_id,)).fetchone()
            if not row:
                return {"ok": False, "error": "符号库不存在"}
            if row["source_format"] == "builtin" or row["id"] == BUILTIN_LIB_ID:
                return {"ok": False, "error": "内置标准符号库不可删除"}
            cur = c.execute("DELETE FROM libraries WHERE id=?", (library_id,))
            return {"ok": cur.rowcount > 0, "deleted": cur.rowcount}


def import_style_file(
    file_path: str,
    library_name: str = "",
    *,
    force_lib_id: str = "",
    source_format: str = "arcgis_style",
    description: str = "",
    skip_init: bool = False,
) -> dict[str, Any]:
    """Import an ArcGIS Desktop .style (Jet 4.0 MDB) file via SLYR Community Edition + QGIS XML."""
    if not skip_init:
        _init_db()
    fp = Path(file_path)
    if not fp.is_file():
        return {"ok": False, "error": f"文件不存在：{file_path}"}
    if fp.suffix.lower() not in {".style", ".mdb"}:
        return {"ok": False, "error": "仅支持 ArcGIS .style 文件"}
    try:
        import pyodbc
    except Exception as exc:
        return {"ok": False, "error": f"当前 Python 环境缺少 pyodbc：{exc}"}

    import slyr_bridge
    ok_slyr, err_slyr = slyr_bridge.ensure_slyr_ready()
    if not ok_slyr:
        return {"ok": False, "error": f"SLYR 符号解析引擎不可用：{err_slyr}"}

    conn_str = f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={fp};"
    try:
        mdb = pyodbc.connect(conn_str, readonly=True)
    except Exception as exc:
        return {"ok": False, "error": f"无法打开 .style 数据库（需安装 Microsoft Access 驱动）：{exc}"}

    lib_name = (library_name or fp.stem).strip()
    lib_id = force_lib_id.strip() if force_lib_id else f"style-{uuid.uuid4().hex[:10]}"
    now = time.time()
    counts = {"marker": 0, "line": 0, "fill": 0, "text": 0}
    font_ref_counts: dict[str, int] = {}
    code_to_symbol_id: dict[str, str] = {}
    rule_count = 0

    try:
        cur = mdb.cursor()
        existing_tables = {row.table_name for row in cur.tables(tableType="TABLE")}
        table_map = [
            ("Marker Symbols", "marker"),
            ("Line Symbols", "line"),
            ("Fill Symbols", "fill"),
            ("Text Symbols", "text"),
        ]
        symbols_batch: list[tuple[Any, ...]] = []
        for tbl_name, stype in table_map:
            if tbl_name not in existing_tables:
                continue
            cur.execute(f"SELECT * FROM [{tbl_name}]")
            cols = [d[0] for d in cur.description]
            col_idx = {name.lower(): i for i, name in enumerate(cols)}
            for row in cur.fetchall():
                raw_name = str(row[col_idx["name"]] or "").strip() if "name" in col_idx else ""
                raw_cat = str(row[col_idx["category"]] or "").strip() if "category" in col_idx else ""
                raw_tags = str(row[col_idx["tags"]] or "").strip() if "tags" in col_idx else ""
                raw_obj = row[col_idx["object"]] if "object" in col_idx else b""
                blob = bytes(raw_obj) if raw_obj else b""
                code = raw_name
                display_name = raw_name or f"{stype}-{counts[stype] + 1}"
                if raw_tags and not any(tok in raw_tags.lower() for tok in ["cmyk;", "rgb;", "cartographic", "simple"]) and re.match(r"^[0-9A-Za-z._-]+$", raw_name):
                    display_name = raw_tags
                ir, used_fonts, qgis_xml = slyr_bridge.decode_style_blob_with_slyr(stype, blob, display_name, raw_tags)
                for fn in used_fonts:
                    font_ref_counts[fn] = font_ref_counts.get(fn, 0) + 1
                sid = f"{lib_id}-{stype[:1]}{counts[stype] + 1:04d}"
                symbols_batch.append((
                    sid, lib_id, stype, display_name, code, raw_cat, raw_tags, 0,
                    json.dumps(ir, ensure_ascii=False), json.dumps(used_fonts, ensure_ascii=False), qgis_xml, now, now,
                ))
                counts[stype] += 1
                if code:
                    code_to_symbol_id.setdefault(code, sid)
                if raw_cat:
                    code_to_symbol_id.setdefault(raw_cat, sid)

        rules_batch: list[tuple[Any, ...]] = []
        if "aa" in existing_tables:
            cur.execute("SELECT * FROM [aa]")
            cols = [d[0] for d in cur.description]
            cidx = {name.lower(): i for i, name in enumerate(cols)}
            def _get(r, *keys):
                for k in keys:
                    if k.lower() in cidx:
                        v = r[cidx[k.lower()]]
                        if v is not None:
                            return str(v).strip()
                return ""
            for r in cur.fetchall():
                ysdm = _get(r, "ysdm")
                mdigs = _get(r, "MDIGS")
                cat_name = _get(r, "分类名称")
                mc = _get(r, "mc")
                geom = _get(r, "几何特征")
                fc = _get(r, "fc")
                note = _get(r, "备注")
                if not (ysdm or mdigs or mc):
                    continue
                matched_sid = code_to_symbol_id.get(mdigs) or code_to_symbol_id.get(ysdm) or ""
                rules_batch.append((f"{lib_id}-r{rule_count + 1:04d}", lib_id, ysdm, mdigs, cat_name, mc, geom, fc, matched_sid, note))
                rule_count += 1
    finally:
        try:
            mdb.close()
        except Exception:
            pass

    desc = description or f"从 {fp.name} 导入（SLYR + QGIS XML · {sum(counts.values())} 符号 / {rule_count} 映射规则）"
    with _LOCK:
        with _conn() as c:
            if force_lib_id:
                c.execute("DELETE FROM libraries WHERE id=?", (lib_id,))
            else:
                old = c.execute("SELECT id FROM libraries WHERE source_path=? AND source_path!='' AND source_format!='builtin'", (str(fp),)).fetchone()
                if old:
                    c.execute("DELETE FROM libraries WHERE id=?", (old["id"],))
            c.execute(
                "INSERT INTO libraries (id, name, source_format, source_path, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                (lib_id, lib_name, source_format, str(fp), desc, now, now),
            )
            c.executemany(
                "INSERT INTO symbols (id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, qgis_xml, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                symbols_batch,
            )
            if rules_batch:
                c.executemany(
                    "INSERT INTO mapping_rules (id, library_id, ysdm, mdigs_code, category_name, feature_name, geom_type, fc_code, symbol_id, note) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    rules_batch,
                )
            uploaded_set = _get_uploaded_font_names(c)
            missing_details = [
                {"fontName": fn, "refCount": cnt}
                for fn, cnt in sorted(font_ref_counts.items(), key=lambda x: -x[1])
                if not _is_font_available(fn, uploaded_set)
            ]
            missing_fonts = [d["fontName"] for d in missing_details]
            missing_sym_count = sum(
                1 for row in symbols_batch
                if any(not _is_font_available(fn, uploaded_set) for fn in json.loads(row[9] or "[]"))
            )

    return {
        "ok": True,
        "engine": "slyr-qgis",
        "libraryId": lib_id,
        "name": lib_name,
        "symbolCount": sum(counts.values()),
        "counts": counts,
        "ruleCount": rule_count,
        "fontsUsed": sorted(font_ref_counts.keys()),
        "missingFonts": missing_fonts,
        "missingFontDetails": missing_details,
        "missingSymbolCount": missing_sym_count,
    }


def export_qgis_xml(library_id: str = "") -> dict[str, Any]:
    """Export library symbols as a standard QGIS 3.x Style XML document."""
    _init_db()
    import slyr_bridge
    with _conn() as c:
        if library_id:
            lib = c.execute("SELECT name FROM libraries WHERE id=?", (library_id,)).fetchone()
            lib_name = lib["name"] if lib else library_id
            rows = c.execute("SELECT qgis_xml FROM symbols WHERE library_id=? AND qgis_xml != '' ORDER BY symbol_type, code, name", (library_id,)).fetchall()
        else:
            lib_name = "GeoWorkspace.AllSymbols"
            rows = c.execute("SELECT qgis_xml FROM symbols WHERE qgis_xml != '' ORDER BY symbol_type, code, name").fetchall()
    xml_text = slyr_bridge.wrap_qgis_style_document([r["qgis_xml"] for r in rows])
    return {
        "ok": True,
        "fileName": f"{lib_name}.qgis.xml",
        "symbolCount": len(rows),
        "xml": xml_text,
    }


def export_zstyle(library_id: str = "") -> dict[str, Any]:
    _init_db()
    with _conn() as c:
        if library_id:
            libs = [dict(r) for r in c.execute("SELECT * FROM libraries WHERE id=?", (library_id,)).fetchall()]
            syms = [dict(r) for r in c.execute("SELECT * FROM symbols WHERE library_id=?", (library_id,)).fetchall()]
            rules = [dict(r) for r in c.execute("SELECT * FROM mapping_rules WHERE library_id=?", (library_id,)).fetchall()]
        else:
            libs = [dict(r) for r in c.execute("SELECT * FROM libraries").fetchall()]
            syms = [dict(r) for r in c.execute("SELECT * FROM symbols").fetchall()]
            rules = [dict(r) for r in c.execute("SELECT * FROM mapping_rules").fetchall()]
        for s in syms:
            s["ir"] = json.loads(s.pop("ir_json") or "{}")
            s["usedFonts"] = json.loads(s.pop("used_fonts_json") or "[]")
        return {
            "schema": "zerogis.zstyle",
            "version": 1,
            "exportedAt": time.time(),
            "libraries": libs,
            "symbols": syms,
            "mappingRules": rules,
        }


def import_zstyle(payload: dict[str, Any]) -> dict[str, Any]:
    _init_db()
    if not isinstance(payload, dict) or payload.get("schema") != "zerogis.zstyle":
        return {"ok": False, "error": "无效的 .zstyle 符号包格式"}
    libs = payload.get("libraries") or []
    syms = payload.get("symbols") or []
    rules = payload.get("mappingRules") or []
    now = time.time()
    imported_syms = 0
    with _LOCK:
        with _conn() as c:
            id_map: dict[str, str] = {}
            for lib in libs:
                old_id = str(lib.get("id") or "")
                new_id = old_id if old_id == BUILTIN_LIB_ID else f"zstyle-{uuid.uuid4().hex[:10]}"
                id_map[old_id] = new_id
                if new_id != BUILTIN_LIB_ID:
                    c.execute(
                        "INSERT INTO libraries (id, name, source_format, source_path, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                        (new_id, str(lib.get("name") or "导入符号库"), "zstyle", "", str(lib.get("description") or ""), now, now),
                    )
            for s in syms:
                lid = id_map.get(str(s.get("library_id") or ""))
                if not lid:
                    continue
                sid = f"{lid}-{uuid.uuid4().hex[:8]}"
                c.execute(
                    "INSERT OR IGNORE INTO symbols (id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        sid, lid, str(s.get("symbol_type") or "marker"), str(s.get("name") or "未命名符号"),
                        str(s.get("code") or ""), str(s.get("category") or ""), str(s.get("tags") or ""),
                        1 if s.get("favorite") else 0,
                        json.dumps(s.get("ir") or {}, ensure_ascii=False),
                        json.dumps(s.get("usedFonts") or [], ensure_ascii=False),
                        now, now,
                    ),
                )
                imported_syms += 1
            for r in rules:
                lid = id_map.get(str(r.get("library_id") or ""))
                if not lid:
                    continue
                c.execute(
                    "INSERT INTO mapping_rules (id, library_id, ysdm, mdigs_code, category_name, feature_name, geom_type, fc_code, symbol_id, note) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (
                        f"{lid}-r{uuid.uuid4().hex[:8]}", lid, str(r.get("ysdm") or ""), str(r.get("mdigs_code") or ""),
                        str(r.get("category_name") or ""), str(r.get("feature_name") or ""),
                        str(r.get("geom_type") or ""), str(r.get("fc_code") or ""), "", str(r.get("note") or ""),
                    ),
                )
    return {"ok": True, "importedLibraries": len(libs), "importedSymbols": imported_syms}


def _extract_primary_style_props(ir: dict[str, Any], geom_kind: str, fallback_color: str = "") -> dict[str, Any]:
    """Extract MapLibre-ready fallback paint properties from SLYR Symbol IR v2."""
    layers = ir.get("layers") if isinstance(ir, dict) else []
    if not isinstance(layers, list):
        layers = []
    fill_lyr = next((l for l in layers if l.get("kind") == "simple_fill" and not l.get("nullColor") and float(l.get("opacity", 1)) > 0), None)
    line_lyr = (
        next((l for l in layers if l.get("kind") == "simple_line" and not l.get("nullColor")), None)
        or next((l for l in layers if l.get("kind") in ("hash_line", "marker_line") and not l.get("nullColor")), None)
    )
    mk_lyr = next((l for l in layers if l.get("kind") in ("character_marker", "simple_marker", "picture_marker")), None)
    has_pat = any(l.get("kind") in ("hatch_fill", "marker_fill", "picture_marker_fill", "picture_fill") for l in layers)

    def _safe_hex(val: Any, default: str) -> str:
        s = str(val or "").strip()
        if len(s) == 7 and s.startswith("#"):
            return s.lower()
        return default

    fb_hex = _safe_hex(fallback_color, "")
    if geom_kind == "polygon":
        if fill_lyr:
            color = _safe_hex(fill_lyr.get("color"), fb_hex or "#64748b")
        elif fb_hex:
            # Transparent-background pattern symbols (e.g. marker_fill/hatch_fill): use rule's standard pastel tint instead of neon marker/outline color
            color = fb_hex
        else:
            color = _safe_hex(line_lyr.get("color") if line_lyr else "#64748b", "#64748b")
        stroke = _safe_hex(line_lyr.get("color") if line_lyr else color, color)
        fill_op = float(fill_lyr.get("opacity", 1.0)) if fill_lyr else (1.0 if has_pat else 0.0)
        stroke_op = float(line_lyr.get("opacity", 1.0)) if line_lyr else 0.95
        width = float(line_lyr.get("width", 0.8)) if line_lyr else 0.8
        radius = 5.5
    elif geom_kind == "line":
        color = _safe_hex(line_lyr.get("color") if line_lyr else "#0f172a", "#0f172a")
        stroke = color
        fill_op = 0.0
        stroke_op = float(line_lyr.get("opacity", 1.0)) if line_lyr else 1.0
        width = max(0.6, float(line_lyr.get("width", 1.2)) if line_lyr else 1.2)
        radius = 5.5
    else:
        color = _safe_hex(mk_lyr.get("color") if mk_lyr else "#0f172a", "#0f172a")
        stroke = _safe_hex(mk_lyr.get("outlineColor") if mk_lyr else "#ffffff", "#ffffff")
        fill_op = 1.0
        stroke_op = 1.0
        width = float(mk_lyr.get("outlineWidth", 0.8)) if mk_lyr else 0.8
        raw_sz = float(mk_lyr.get("size", 10)) if mk_lyr else 10.0
        radius = max(3.0, min(16.0, raw_sz * 0.55))

    return {
        "color": color,
        "strokeColor": stroke,
        "width": round(width, 3),
        "fillOpacity": round(max(0.0, min(1.0, fill_op)), 3),
        "strokeOpacity": round(max(0.0, min(1.0, stroke_op)), 3),
        "radius": round(radius, 2),
        "hasPattern": has_pat,
    }


def _make_fallback_symbol(rd: dict[str, Any], want_stype: str) -> dict[str, Any] | None:
    col = (rd.get("fallback_color") or "").strip()
    if not re.match(r"^#[0-9a-fA-F]{6}$", col):
        return None
    name = (rd.get("feature_name") or rd.get("category_name") or rd.get("ysdm") or "方案符号").strip()
    code = (rd.get("ysdm") or rd.get("mdigs_code") or rd.get("gtdm") or rd.get("fc_code") or "").strip()
    if want_stype == "line":
        is_bound = any(k in name for k in ("界", "边", "线"))
        ir_layers = [{"kind": "simple_line", "color": col, "width": 1.6 if is_bound else 1.2, "opacity": 1.0, "dash": [8, 3, 2, 3] if "界" in name else []}]
    elif want_stype == "marker":
        ir_layers = [{"kind": "simple_marker", "color": col, "outlineColor": "#1e293b", "outlineWidth": 0.8, "size": 7, "opacity": 1.0}]
    else:
        is_hollow = any(k in name for k in ("行政区", "调查区", "地籍区", "地籍子区", "宗地", "城镇村", "光伏板", "推土", "拆除未尽"))
        if is_hollow:
            ir_layers = [
                {"kind": "simple_fill", "color": col, "opacity": 0.10, "nullColor": False},
                {"kind": "simple_line", "color": col, "width": 1.4, "opacity": 0.95},
            ]
        else:
            ir_layers = [
                {"kind": "simple_fill", "color": col, "opacity": 0.82, "nullColor": False},
                {"kind": "simple_line", "color": "#64748b", "width": 0.5, "opacity": 0.55},
            ]
    return {
        "id": f"rule-color-{rd.get('id') or code}",
        "name": name,
        "code": code,
        "category": rd.get("category_name") or "方案配色",
        "symbol_type": want_stype,
        "ir": {"version": 2, "engine": "rule-scheme", "layers": ir_layers},
        "missingFonts": [],
    }


def auto_match_symbology(layers: list[dict[str, Any]], library_id: str = "", scheme_id: str = "") -> dict[str, Any]:
    """Match loaded vector layers & feature codes (YSDM/MDIGS/GTDM/DLBM/DLMC/FC/Name) against selected rule scheme & symbol library."""
    _init_db()
    target_lib = (library_id or BUILTIN_LIB_ID).strip()
    geom_to_sym = {"point": "marker", "line": "line", "polygon": "fill"}

    with _conn() as c:
        uploaded_set = _get_uploaded_font_names(c)
        target_scheme = (scheme_id or "").strip()
        if not target_scheme:
            def_row = c.execute("SELECT id FROM rule_schemes ORDER BY is_default DESC, created_at ASC LIMIT 1").fetchone()
            target_scheme = def_row["id"] if def_row else SCHEME_MDIGS_ID
        sch_row = c.execute("SELECT library_id FROM rule_schemes WHERE id=?", (target_scheme,)).fetchone()
        pref_lib = (sch_row["library_id"] if sch_row and sch_row["library_id"] else target_lib) or target_lib

        # Load all symbols so cross-library bindings (e.g. GeoWorkspace.DLTB.Carto + Topo.Standard) always resolve;
        # order preferred library first for code/name priority.
        sym_rows = c.execute(
            "SELECT id, library_id, name, code, category, symbol_type, ir_json, used_fonts_json FROM symbols "
            "ORDER BY CASE WHEN library_id=? THEN 0 WHEN library_id=? THEN 1 ELSE 2 END, id ASC",
            (pref_lib, target_lib),
        ).fetchall()
        rule_rows = c.execute(
            "SELECT id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note FROM mapping_rules WHERE scheme_id=?",
            (target_scheme,),
        ).fetchall()

    # Build fast lookup indices partitioned by symbol_type
    sym_by_id: dict[str, dict[str, Any]] = {}
    sym_by_code: dict[tuple[str, str], dict[str, Any]] = {}
    sym_by_name: dict[tuple[str, str], dict[str, Any]] = {}

    for sr in sym_rows:
        try:
            ir = json.loads(sr["ir_json"] or "{}")
        except Exception:
            ir = {}
        try:
            used_fonts = json.loads(sr["used_fonts_json"] or "[]")
        except Exception:
            used_fonts = []
        miss_fonts = [fn for fn in used_fonts if not _is_font_available(fn, uploaded_set)]
        sdict = {
            "id": sr["id"],
            "name": sr["name"] or "",
            "code": (sr["code"] or "").strip(),
            "category": sr["category"] or "",
            "symbol_type": sr["symbol_type"] or "marker",
            "ir": ir,
            "missingFonts": miss_fonts,
        }
        sym_by_id[sdict["id"]] = sdict
        stype = sdict["symbol_type"]
        if sdict["code"]:
            sym_by_code.setdefault((stype, sdict["code"].lower()), sdict)
        if sdict["name"]:
            sym_by_name.setdefault((stype, sdict["name"].strip().lower()), sdict)

    # Index rules by ysdm / mdigs / gtdm / fc_code / category_name / feature_name
    rules_by_key: dict[str, list[dict[str, Any]]] = {}
    rules_by_fc: dict[str, list[dict[str, Any]]] = {}
    for rr in rule_rows:
        rd = dict(rr)
        for field_k in ("ysdm", "mdigs_code", "gtdm", "feature_name"):
            v = (rd.get(field_k) or "").strip().lower()
            if v:
                rules_by_key.setdefault(v, []).append(rd)
        fc_v = (rd.get("fc_code") or "").strip().lower()
        if fc_v:
            for part in re.split(r"[,;/\s]+", fc_v):
                if part:
                    rules_by_fc.setdefault(part, []).append(rd)

    def _resolve_rule_to_sym(rd: dict[str, Any], want_stype: str) -> dict[str, Any] | None:
        sid = (rd.get("symbol_id") or "").strip()
        if sid and sid in sym_by_id and sym_by_id[sid]["symbol_type"] == want_stype:
            return sym_by_id[sid]
        for cand_code in (rd.get("mdigs_code"), rd.get("ysdm"), rd.get("gtdm")):
            ck = (cand_code or "").strip().lower()
            if ck and (want_stype, ck) in sym_by_code:
                return sym_by_code[(want_stype, ck)]
        for cand_name in (rd.get("feature_name"), rd.get("category_name")):
            nk = (cand_name or "").strip().lower()
            if nk and (want_stype, nk) in sym_by_name:
                return sym_by_name[(want_stype, nk)]
        return _make_fallback_symbol(rd, want_stype)

    def _match_single_code(code_raw: str, want_stype: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None, str]:
        ck = str(code_raw or "").strip()
        if not ck:
            return None, None, ""
        low = ck.lower()
        # Tier 1: rule match (ysdm / mdigs / gtdm)
        for rd in rules_by_key.get(low, []):
            sym = _resolve_rule_to_sym(rd, want_stype)
            if sym:
                matched_by = "ysdm" if (rd.get("ysdm") or "").strip().lower() == low else (
                    "mdigs" if (rd.get("mdigs_code") or "").strip().lower() == low else "gtdm"
                )
                return sym, rd, matched_by
        # Tier 2: direct symbol code or name match
        if (want_stype, low) in sym_by_code:
            return sym_by_code[(want_stype, low)], None, "symbol_code"
        if (want_stype, low) in sym_by_name:
            return sym_by_name[(want_stype, low)], None, "symbol_name"
        # Substring fallback for Chinese feature names (>= 2 chars)
        if len(low) >= 2:
            for (st_k, nm_k), sym in sym_by_name.items():
                if st_k == want_stype and (low in nm_k or nm_k in low):
                    return sym, None, "name_fuzzy"
        return None, None, ""

    results: list[dict[str, Any]] = []
    total_matched_layers = 0
    total_matched_codes = 0
    all_missing_fonts: set[str] = set()

    for lyr in (layers or []):
        lid = str(lyr.get("layerId") or "")
        lname = str(lyr.get("layerName") or "")
        gkind = str(lyr.get("geomKind") or "").lower()
        want_stype = geom_to_sym.get(gkind, "")
        field_name = str(lyr.get("fieldName") or "").strip()
        raw_codes = lyr.get("codes") if isinstance(lyr.get("codes"), list) else []
        uniq_codes: list[str] = []
        seen_c: set[str] = set()
        for cval in raw_codes:
            s = str(cval if cval is not None else "").strip()
            if s and s not in seen_c:
                seen_c.add(s)
                uniq_codes.append(s)

        # For large native-MVT DLTB layers whose frontend sample is partial, expand with scheme's DLTB codes (up to 64)
        is_partial = bool(lyr.get("partial"))
        f_up = field_name.upper()
        if want_stype == "fill" and (is_partial or len(uniq_codes) <= 12) and (f_up in ("DLBM", "DLMC") or "DLTB" in lname.upper()):
            for rr in rule_rows:
                fc_u = (rr["fc_code"] or "").upper()
                if "DLTB" not in fc_u:
                    continue
                cand = (rr["feature_name"] if f_up == "DLMC" else rr["ysdm"]) or ""
                cand = cand.strip()
                if cand and cand not in seen_c and len(uniq_codes) < 64:
                    seen_c.add(cand)
                    uniq_codes.append(cand)

        if not want_stype:
            results.append({
                "layerId": lid, "layerName": lname, "geomKind": gkind, "fieldName": field_name,
                "mode": "unmatched", "reason": "非点/线/面矢量图层", "matches": [], "unmatchedCodes": uniq_codes, "missingFonts": [],
            })
            continue

        matches: list[dict[str, Any]] = []
        unmatched: list[str] = []
        lyr_missing_fonts: set[str] = set()

        for code_val in uniq_codes:
            sym, rd, matched_by = _match_single_code(code_val, want_stype)
            if sym:
                props = _extract_primary_style_props(sym["ir"], gkind, (rd or {}).get("fallback_color", ""))
                for mf in sym["missingFonts"]:
                    lyr_missing_fonts.add(mf)
                    all_missing_fonts.add(mf)
                matches.append({
                    "code": code_val,
                    "matchedBy": matched_by,
                    "symbolId": sym["id"],
                    "symbolName": sym["name"],
                    "symbolCode": sym["code"],
                    "symbolType": sym["symbol_type"],
                    "ir": sym["ir"],
                    "missingFonts": sym["missingFonts"],
                    "paint": props,
                    "rule": {
                        "ysdm": (rd or {}).get("ysdm", ""),
                        "mdigs_code": (rd or {}).get("mdigs_code", ""),
                        "gtdm": (rd or {}).get("gtdm", ""),
                        "feature_name": (rd or {}).get("feature_name", ""),
                        "fc_code": (rd or {}).get("fc_code", ""),
                    } if rd else None,
                })
            else:
                unmatched.append(code_val)

        # Tier 3: Layer-name / FC fallback when no code matched
        if not matches and lname:
            clean_nm = re.sub(r"\.(shp|geojson|gpkg|gdb|json)$", "", lname.strip(), flags=re.I)
            fc_hit = None
            rd_hit = None
            raw_tokens = [clean_nm] + [t for t in re.split(r"[_\-\s]+", clean_nm) if t]
            seen_tk: set[str] = set()
            for token in raw_tokens:
                tk = token.strip().lower()
                if not tk or tk in seen_tk:
                    continue
                seen_tk.add(tk)
                for rd in rules_by_fc.get(tk, []):
                    sym = _resolve_rule_to_sym(rd, want_stype)
                    if sym:
                        fc_hit, rd_hit = sym, rd
                        break
                if fc_hit:
                    break
                sym, rd, _ = _match_single_code(token, want_stype)
                if sym:
                    fc_hit, rd_hit = sym, rd
                    break
            if fc_hit:
                props = _extract_primary_style_props(fc_hit["ir"], gkind, (rd_hit or {}).get("fallback_color", ""))
                for mf in fc_hit["missingFonts"]:
                    lyr_missing_fonts.add(mf)
                    all_missing_fonts.add(mf)
                matches.append({
                    "code": clean_nm,
                    "matchedBy": "layer_name",
                    "symbolId": fc_hit["id"],
                    "symbolName": fc_hit["name"],
                    "symbolCode": fc_hit["code"],
                    "symbolType": fc_hit["symbol_type"],
                    "ir": fc_hit["ir"],
                    "missingFonts": fc_hit["missingFonts"],
                    "paint": props,
                    "rule": {
                        "ysdm": (rd_hit or {}).get("ysdm", ""),
                        "mdigs_code": (rd_hit or {}).get("mdigs_code", ""),
                        "gtdm": (rd_hit or {}).get("gtdm", ""),
                        "feature_name": (rd_hit or {}).get("feature_name", ""),
                        "fc_code": (rd_hit or {}).get("fc_code", ""),
                    } if rd_hit else None,
                })

        if not matches:
            mode = "unmatched"
        elif len(matches) == 1 and (not field_name or matches[0]["matchedBy"] == "layer_name" or len(uniq_codes) <= 1):
            mode = "single"
        else:
            mode = "categorized"

        if matches:
            total_matched_layers += 1
            total_matched_codes += len(matches)

        results.append({
            "layerId": lid,
            "layerName": lname,
            "geomKind": gkind,
            "fieldName": field_name,
            "mode": mode,
            "matchedCount": len(matches),
            "totalCodes": len(uniq_codes),
            "matches": matches,
            "unmatchedCodes": unmatched[:30],
            "missingFonts": sorted(lyr_missing_fonts),
        })

    return {
        "ok": True,
        "libraryId": target_lib,
        "schemeId": target_scheme,
        "layerCount": len(results),
        "matchedLayerCount": total_matched_layers,
        "matchedCodeCount": total_matched_codes,
        "missingFonts": sorted(all_missing_fonts),
        "plans": results,
    }



# ============================================================================
# Three-Source Bespoke DLTB Cartographic Symbol Library (62 Classes)
# Sources:
#   1. ArcGIS Representation Template GDB (制图表达模板库.gdb · 29 Rules)
#   2. TD/T 1055 & Academic Cartographic Optimization (三生空间 + 面积反比饱和度)
#   3. GeoWorkspace.Topo.Standard Staggered 品字形 Rhythm
# ============================================================================

# Tuple: (dlbm, dlmc, cat, fill_hex, border_hex, border_dash, style_kind, motif_or_hatch, fg_hex, accent_hex, size_px, spacing_px, is_emblem)
_DLTB_CARTO_SPEC: list[tuple[str, str, str, str, str, list[float], str, str, str, str, float, float, bool]] = [
    # --- 01 耕地 (Warm Cream-Yellow · Staggered Botanical Motifs) ---
    ("0101", "水田", "耕地", "#faf4cb", "#bfb382", [], "motif", "paddy", "#587d4b", "", 7.5, 34, False),
    ("0102", "水浇地", "耕地", "#f5edc0", "#b8ab7c", [], "motif", "irrigated", "#4b7a5e", "", 7.5, 34, False),
    ("0103", "旱地", "耕地", "#fcf7d8", "#c5ba8e", [], "motif", "dryland", "#8c7d4b", "", 7.0, 34, False),
    # --- 02 园地 (Soft Sage-Yellow-Green · Staggered Orchard/Tea/Rubber) ---
    ("0201", "果园", "园地", "#e5f0d3", "#9eb385", [], "motif", "orchard", "#557a46", "", 8.0, 32, False),
    ("0201K", "可调整果园", "园地", "#eaf3da", "#7e9968", [4, 2.5], "motif", "orchard", "#5f8550", "#a87c3e", 8.0, 32, False),
    ("0202", "茶园", "园地", "#dff0d4", "#93ae82", [], "motif", "tea", "#467349", "", 7.5, 32, False),
    ("0203", "橡胶园", "园地", "#d7ebd0", "#89a67d", [], "motif", "rubber", "#3f6b47", "", 8.0, 32, False),
    ("0204", "其他园地", "园地", "#e8f2d8", "#9eb489", [], "motif", "other_garden", "#5a7f4e", "", 7.5, 32, False),
    ("0204K", "可调整其他园地", "园地", "#edf5e0", "#7e9968", [4, 2.5], "motif", "other_garden", "#618754", "#a87c3e", 7.5, 32, False),
    # --- 03 林地 (Ecological Soft Botanical Greens · Staggered Forest/Bamboo/Shrub) ---
    ("0301", "乔木林地", "林地", "#cde4c4", "#84a67b", [], "motif", "arbor_forest", "#3f6e44", "", 8.5, 32, False),
    ("0302", "竹林地", "林地", "#c5e0bc", "#7ca173", [], "motif", "bamboo", "#3b6b45", "", 8.5, 32, False),
    ("0303", "红树林地", "林地", "#bfe0cf", "#6f9d8c", [], "motif", "mangrove", "#2e6b5c", "", 8.5, 32, False),
    ("0304", "森林沼泽", "林地", "#c4e2d3", "#75a08d", [], "motif", "wetland", "#336e60", "", 8.0, 32, False),
    ("0305", "灌木林地", "林地", "#d7e9ce", "#91b086", [], "motif", "shrub", "#4a784e", "", 7.5, 32, False),
    ("0307", "其他林地", "林地", "#d2e6c8", "#8aa980", [], "motif", "other_forest", "#48754b", "", 8.0, 32, False),
    ("0307K", "可调整其他林地", "林地", "#dbeed2", "#72946a", [4, 2.5], "motif", "other_forest", "#507d53", "#a87c3e", 8.0, 32, False),
    # --- 04 草地 (Light Meadow Chartreuse-Green · Staggered Tuft Motifs) ---
    ("0401", "天然牧草地", "草地", "#e2f0cf", "#9ab37c", [], "motif", "grass_natural", "#567c3d", "", 7.5, 30, False),
    ("0402", "沼泽草地", "草地", "#d9eed8", "#84ab8f", [], "motif", "grass_marsh", "#3f7560", "", 7.5, 30, False),
    ("0403", "人工牧草地", "草地", "#e5f2d2", "#9eb782", [], "motif", "grass_pasture", "#5c8241", "", 7.5, 30, False),
    ("0404", "其他草地", "草地", "#eaf4db", "#a6bc8c", [], "motif", "grass_other", "#628549", "", 7.0, 30, False),
    # --- 05 商服用地 (Warm Rose-Coral Pastel · Centered Emblems · Source 1 Rules 12-13) ---
    ("05H1", "商业服务业设施用地", "商服用地", "#f7d4da", "#c98c97", [], "motif", "commercial", "#9e4457", "", 10.5, 40, True),
    ("0508", "物流仓储用地", "商服用地", "#f2cad4", "#bf8291", [], "motif", "warehouse", "#8c4057", "", 10.5, 40, True),
    # --- 06 工矿用地 (Muted Lavender-Umber · Centered Emblems · Source 1 Rules 14-15) ---
    ("0601", "工业用地", "工矿用地", "#e2dae8", "#9f92aa", [], "motif", "industrial", "#5f4f73", "", 10.5, 40, True),
    ("0602", "采矿用地", "工矿用地", "#d9cedf", "#92849e", [], "motif", "mining", "#544666", "", 10.5, 40, True),
    ("0603", "盐田", "工矿用地", "#e3e8ee", "#8fa0b2", [], "motif", "salt_pan", "#4b637a", "", 9.0, 34, False),
    # --- 07 住宅用地 (Warm Terracotta-Blush · Authentic Source 1 Rules 16-17 Fine Hatching) ---
    ("0701", "城镇住宅用地", "住宅用地", "#f6d5d1", "#c48d87", [], "cross_hatch", "", "#bf7e77", "", 0.55, 9, False),
    ("0702", "农村宅基地", "住宅用地", "#f8e0d5", "#c79d8c", [], "diag_hatch", "", "#c2917c", "", 0.55, 9, False),
    # --- 08 公共管理与公共服务用地 (Warm Apricot-Amber & Park Mint · Source 1 Rules 18-23) ---
    ("08H1", "机关团体新闻出版用地", "公共管理", "#f9dfc4", "#c99d73", [], "motif", "gov_org", "#9e5b27", "#c9413b", 10.5, 40, True),
    ("08H2", "科教文卫用地", "公共管理", "#fbe6cc", "#cca57b", [], "motif", "edu_med", "#9a602d", "", 10.5, 40, True),
    ("0809", "公用设施用地", "公共管理", "#edd8e5", "#b08da3", [], "motif", "public_facility", "#734a66", "", 10.5, 40, True),
    ("0810", "公园与绿地", "公共管理", "#cdecd9", "#7eb092", [], "motif", "park_green", "#2e7350", "", 10.0, 36, True),
    ("0810A", "广场用地", "公共管理", "#f2eadc", "#b8ab96", [], "motif", "plaza", "#7a6b54", "", 10.0, 38, True),
    # --- 09 特殊用地 (Stone-Rose with Red Accent · Source 1 Rule 24) ---
    ("09", "特殊用地", "特殊用地", "#ebd8d8", "#b08080", [], "motif", "special_land", "#704242", "#c93838", 10.5, 40, True),
    # --- 10 交通运输用地 (Refined Neutral Cool-Gray / Slate-Lavender / Warm-Sand · Rules 25-26) ---
    ("1001", "铁路用地", "交通运输", "#dbd5df", "#978fa0", [], "motif", "rail_transit", "#564d63", "", 10.0, 36, True),
    ("1002", "轨道交通用地", "交通运输", "#d6d2e0", "#8e89a1", [], "motif", "rail_transit", "#4b466b", "", 10.0, 36, True),
    ("1003", "公路用地", "交通运输", "#e0e3e7", "#9aa1ab", [], "motif", "highway", "#5c6673", "", 9.0, 34, False),
    ("1004", "城镇村道路用地", "交通运输", "#eaeced", "#aab0b8", [], "motif", "urban_road", "#6e7782", "", 8.5, 36, False),
    ("1005", "交通服务场站用地", "交通运输", "#dde1e8", "#919aa8", [], "motif", "station_hub", "#4d5a70", "", 10.0, 38, True),
    ("1006", "农村道路", "交通运输", "#ebe5dc", "#b8ae9e", [], "motif", "rural_road", "#877a66", "", 8.0, 34, False),
    ("1007", "机场用地", "交通运输", "#dce3ec", "#8d9cb0", [], "motif", "airport", "#445973", "", 10.5, 42, True),
    ("1008", "港口码头用地", "交通运输", "#d4e2ed", "#829cb3", [], "motif", "port_pier", "#3b5d7a", "", 10.5, 40, True),
    ("1009", "管道运输用地", "交通运输", "#e2e1e6", "#9a98a6", [], "motif", "pipeline", "#5e5b6e", "", 9.0, 34, False),
    # --- 11 水域及水利设施用地 (Serene Sky-Blue / Teal-Blue · Source 1 Rules 27 & 29) ---
    ("1101", "河流水面", "水域及水利", "#cbe6f7", "#76add1", [], "motif", "river_wave", "#3c82b0", "", 9.0, 34, False),
    ("1102", "湖泊水面", "水域及水利", "#c5e3f6", "#6fa7cd", [], "motif", "river_wave", "#357aa8", "", 9.0, 34, False),
    ("1103", "水库水面", "水域及水利", "#bedef5", "#659ec7", [], "motif", "pond_ripple", "#2e73a3", "", 9.0, 34, False),
    ("1104", "坑塘水面", "水域及水利", "#d2eaf9", "#7eb4d6", [], "motif", "pond_ripple", "#4388b5", "", 8.5, 32, False),
    ("1104A", "养殖坑塘", "水域及水利", "#c7e8f5", "#6aa9c7", [], "motif", "aquaculture", "#2f7d9e", "", 9.0, 34, False),
    ("1104K", "可调整养殖坑塘", "水域及水利", "#d3eef8", "#5f9bb8", [4, 2.5], "motif", "aquaculture", "#3884a3", "#a87c3e", 9.0, 34, False),
    ("1105", "沿海滩涂", "水域及水利", "#d8eae8", "#8ab0ac", [], "motif", "mudflat", "#4b7a75", "", 8.5, 32, False),
    ("1106", "内陆滩涂", "水域及水利", "#dfece9", "#92b3ac", [], "motif", "mudflat", "#558078", "", 8.5, 32, False),
    ("1107", "沟渠", "水域及水利", "#d6eefb", "#82b8d9", [], "motif", "canal", "#468bb5", "", 8.0, 30, False),
    ("1108", "沼泽地", "水域及水利", "#cde6e1", "#7da8a0", [], "motif", "wetland", "#3b7369", "", 8.5, 32, False),
    ("1109", "水工建筑用地", "水域及水利", "#d5e4ee", "#859fb3", [], "motif", "hydraulic", "#3f6380", "", 10.0, 38, True),
    ("1110", "冰川及永久积雪", "水域及水利", "#eef6fb", "#a6c4d9", [], "motif", "glacier", "#5b89ab", "", 9.0, 36, False),
    # --- 12 其他土地 (Soft Warm Sand / Olive-Beige · Source 1 Rule 28) ---
    ("1201", "空闲地", "其他土地", "#f1ede4", "#bab2a0", [], "motif", "idle_land", "#877f6d", "", 8.5, 34, False),
    ("1202", "设施农用地", "其他土地", "#f5ecd1", "#bfb084", [], "motif", "agri_facility", "#7d6a36", "", 10.0, 38, True),
    ("1203", "田坎", "其他土地", "#ede3c7", "#b8aa82", [], "motif", "ridge", "#857548", "", 8.0, 30, False),
    ("1204", "盐碱地", "其他土地", "#ecebe6", "#b3b0a4", [], "motif", "saline_sand", "#7c796c", "", 8.0, 32, False),
    ("1205", "沙地", "其他土地", "#f5eedb", "#bfb497", [], "motif", "saline_sand", "#8f805c", "", 8.0, 32, False),
    ("1206", "裸土地", "其他土地", "#ede7dd", "#b5aba0", [], "motif", "idle_land", "#80766a", "", 8.0, 32, False),
    ("1207", "裸岩石砾地", "其他土地", "#e5e3df", "#a8a59e", [], "motif", "saline_sand", "#706d66", "", 8.5, 32, False),
    ("1208", "后备耕地", "其他土地", "#f7f1d4", "#bfb58a", [4, 2.5], "motif", "reserve_farm", "#7a703c", "", 8.5, 34, False),
]

_DLTB_CARTO_VERSION = 1


def _build_dltb_symbol_ir(spec: tuple) -> dict[str, Any]:
    dlbm, dlmc, cat, fill_hex, border_hex, border_dash, style_kind, motif_name, fg_hex, accent_hex, sz, sp, is_emblem = spec
    layers: list[dict[str, Any]] = [
        {"kind": "simple_fill", "color": fill_hex, "opacity": 0.92, "nullColor": False},
    ]
    if style_kind == "cross_hatch":
        layers.append({
            "kind": "hatch_fill", "color": fg_hex, "angle": 45, "spacing": sp,
            "width": sz, "opacity": 0.65, "dash": [],
        })
        layers.append({
            "kind": "hatch_fill", "color": fg_hex, "angle": -45, "spacing": sp,
            "width": sz, "opacity": 0.65, "dash": [],
        })
    elif style_kind == "diag_hatch":
        layers.append({
            "kind": "hatch_fill", "color": fg_hex, "angle": 45, "spacing": sp,
            "width": sz, "opacity": 0.62, "dash": [],
        })
    elif style_kind == "motif" and motif_name:
        layers.append({
            "kind": "vector_motif",
            "motif": motif_name,
            "color": fg_hex,
            "accentColor": accent_hex or fg_hex,
            "size": sz,
            "spacingX": sp,
            "spacingY": sp,
            "stagger": True,
            "emblem": is_emblem,
            "opacity": 0.92,
        })
    layers.append({
        "kind": "simple_line",
        "color": border_hex,
        "width": 0.6,
        "widthPt": 0.45,
        "opacity": 0.78,
        "dash": list(border_dash),
        "cap": "round",
        "join": "round",
    })
    return {
        "version": 3,
        "type": "fill",
        "engine": "dltb-carto",
        "cartoVersion": _DLTB_CARTO_VERSION,
        "layers": layers,
    }


def _seed_dltb_carto_library(c: sqlite3.Connection) -> None:
    """Seed or upgrade the built-in GeoWorkspace.DLTB.Carto 62-symbol library."""
    now = time.time()
    c.execute(
        "INSERT OR REPLACE INTO libraries (id, name, source_format, source_path, description, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?)",
        (
            BUILTIN_DLTB_LIB_ID,
            BUILTIN_DLTB_LIB_NAME,
            "builtin",
            "",
            "三源融合（制图表达模板库 + TD/T 1055 三生空间美学 + 地形图品字形节奏）DLTB 专属 62 类矢量面符号库",
            now,
            now,
        ),
    )
    existing_cnt = c.execute(
        "SELECT COUNT(*) AS n FROM symbols WHERE library_id=?",
        (BUILTIN_DLTB_LIB_ID,),
    ).fetchone()["n"]
    sample = c.execute(
        "SELECT ir_json FROM symbols WHERE library_id=? LIMIT 1",
        (BUILTIN_DLTB_LIB_ID,),
    ).fetchone()
    up_to_date = (
        existing_cnt == len(_DLTB_CARTO_SPEC)
        and sample is not None
        and f'"cartoVersion": {_DLTB_CARTO_VERSION}' in (sample["ir_json"] or "")
    )
    if up_to_date:
        return
    rows = []
    for spec in _DLTB_CARTO_SPEC:
        dlbm, dlmc, cat = spec[0], spec[1], spec[2]
        sid = f"dltb-sym-{dlbm.lower()}"
        ir = _build_dltb_symbol_ir(spec)
        tags = f"DLTB;三调;制图表达;{cat};{dlbm};{dlmc}"
        rows.append((
            sid, BUILTIN_DLTB_LIB_ID, "fill", dlmc, dlbm, cat, tags, 0,
            json.dumps(ir, ensure_ascii=False), "[]", "", now, now,
        ))
    c.executemany(
        "INSERT OR REPLACE INTO symbols "
        "(id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, qgis_xml, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        rows,
    )


# ============================================================================
# Multi-Scheme Mapping Rule Management (Built-in Schemes + CRUD + Excel/XML)
# ============================================================================

_TDT_1055_SEED: list[tuple[str, str, str, str, str, str, str, str]] = [
    ("1000600200", "65020140", "640202", "境界与政区", "行政区界线", "line", "XZQJX", "#dc2626"),
    ("1000600500", "67050140", "640203", "境界与政区", "村级调查区界线", "line", "CJDCQJX", "#f97316"),
    ("1000600100", "", "", "境界与政区", "行政区", "polygon", "XZQ", "#ef4444"),
    ("1000600400", "", "", "境界与政区", "村级调查区", "polygon", "CJDCQ", "#f59e0b"),
    ("1000600300", "", "", "地籍权籍", "地籍区", "polygon", "DJQ", "#e11d48"),
    ("1000600600", "", "", "地籍权籍", "地籍子区", "polygon", "DJZQ", "#ea580c"),
    ("2001010100", "", "", "地籍权籍", "宗地", "polygon", "ZD,DBZD,JTTDSYQZD,CBJYQZD", "#f97316"),
    ("2099100100", "81050170", "", "三调专项", "林木范围", "polygon", "LMFW", "#22c55e"),
    ("2099030100", "", "", "三调专项", "城镇村等用地", "polygon", "CZCDYD", "#f43f5e"),
    ("2099060100", "", "", "三调专项", "光伏板区", "polygon", "GFBQ", "#3b82f6"),
    ("2099070100", "", "", "三调专项", "推土区", "polygon", "TTQ", "#d97706"),
    ("2099080100", "", "", "三调专项", "拆除未尽区", "polygon", "CCWJQ", "#a855f7"),
    ("0101", "81030170", "", "耕地", "水田", "polygon", "DLTB", "#f8f3c6"),
    ("0102", "81030370", "", "耕地", "水浇地", "polygon", "DLTB", "#f4ecb2"),
    ("0103", "81030270", "", "耕地", "旱地", "polygon", "DLTB", "#fbf6d2"),
    ("0201", "81040170", "", "园地", "果园", "polygon", "DLTB", "#d8ecc8"),
    ("0202", "81040370", "", "园地", "茶园", "polygon", "DLTB", "#a7f3d0"),
    ("0203", "81040470", "", "园地", "橡胶园", "polygon", "DLTB", "#6ee7b7"),
    ("0204", "81040670", "", "园地", "其他园地", "polygon", "DLTB", "#86efac"),
    ("0301", "81050170", "", "林地", "乔木林地", "polygon", "DLTB", "#c4e3b8"),
    ("0302", "81050470", "", "林地", "竹林地", "polygon", "DLTB", "#b5dba8"),
    ("0305", "81050370", "", "林地", "灌木林地", "polygon", "DLTB", "#d0e9c2"),
    ("0307", "81050570", "", "林地", "其他林地", "polygon", "DLTB", "#beddb0"),
    ("0401", "81060275", "", "草地", "天然牧草地", "polygon", "DLTB", "#a3e635"),
    ("0403", "81060277", "", "草地", "人工牧草地", "polygon", "DLTB", "#84cc16"),
    ("0404", "81060470", "", "草地", "其他草地", "polygon", "DLTB", "#e5f1d3"),
    ("05H1", "", "", "商服用地", "商业服务业设施用地", "polygon", "DLTB", "#f7bcc8"),
    ("0508", "", "", "商服用地", "物流仓储用地", "polygon", "DLTB", "#f472b6"),
    ("0601", "", "", "工矿用地", "工业用地", "polygon", "DLTB", "#dcc7ef"),
    ("0602", "", "", "工矿用地", "采矿用地", "polygon", "DLTB", "#a855f7"),
    ("0701", "", "", "住宅用地", "城镇住宅用地", "polygon", "DLTB", "#f5b8b8"),
    ("0702", "", "", "住宅用地", "农村宅基地", "polygon", "DLTB", "#f6c9c9"),
    ("08H1", "", "", "公共管理", "机关团体新闻出版用地", "polygon", "DLTB", "#fb923c"),
    ("08H2", "", "", "公共管理", "科教文卫用地", "polygon", "DLTB", "#fdba74"),
    ("0809", "", "", "公共管理", "公用设施用地", "polygon", "DLTB", "#f4c8dc"),
    ("0810", "82010070", "", "公共管理", "公园与绿地", "polygon", "DLTB", "#34d399"),
    ("1001", "41010170", "", "交通运输", "铁路用地", "polygon", "DLTB", "#94a3b8"),
    ("1003", "42010170", "", "交通运输", "公路用地", "polygon", "DLTB", "#cbd5e1"),
    ("1004", "43050170", "", "交通运输", "城镇村道路用地", "polygon", "DLTB", "#e2e8f0"),
    ("1006", "44020070", "", "交通运输", "农村道路", "polygon", "DLTB", "#d6d3d1"),
    ("1101", "21010170", "", "水域及水利", "河流水面", "polygon", "DLTB", "#60a5fa"),
    ("1103", "24010170", "", "水域及水利", "水库水面", "polygon", "DLTB", "#3b82f6"),
    ("1104", "23010270", "", "水域及水利", "坑塘水面", "polygon", "DLTB", "#38bdf8"),
    ("1104A", "23010270", "", "水域及水利", "养殖坑塘", "polygon", "DLTB", "#0ea5e9"),
    ("1107", "22020170", "", "水域及水利", "沟渠", "polygon", "DLTB", "#7dd3fc"),
    ("1202", "33040070", "", "其他土地", "设施农用地", "polygon", "DLTB", "#fde047"),
    ("1203", "", "", "其他土地", "田坎", "polygon", "DLTB", "#eab308"),
]


def _sync_builtin_rule_schemes(c: sqlite3.Connection) -> None:
    now = time.time()
    has_default = c.execute("SELECT COUNT(*) AS n FROM rule_schemes WHERE is_default=1").fetchone()["n"] > 0
    c.execute(
        "INSERT OR IGNORE INTO rule_schemes (id, name, description, source_type, library_id, is_default, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?)",
        (
            SCHEME_MDIGS_ID,
            "MDIGS 地形图国标方案 (1:500~1:2000)",
            "内置 1,002 条 YSDM / MDIGS / GTDM 地形图映射规则，绑定 GeoWorkspace.Topo.Standard 基础符号库",
            "builtin",
            BUILTIN_LIB_ID,
            0 if has_default else 1,
            now,
            now,
        ),
    )
    c.execute(
        "INSERT OR IGNORE INTO rule_schemes (id, name, description, source_type, library_id, is_default, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?)",
        (
            SCHEME_TDT_ID,
            "国土三调 / 权籍出图方案 (TD/T 1055)",
            "内置国土三调（DLTB/XZQJX/CJDCQJX/LMFW/CZCDYD）与地籍权籍规则，优先绑定基础符号库并附带国标配色",
            "builtin",
            BUILTIN_LIB_ID,
            0,
            now + 0.01,
            now + 0.01,
        ),
    )
    c.execute("UPDATE mapping_rules SET scheme_id=? WHERE scheme_id IS NULL OR scheme_id=''", (SCHEME_MDIGS_ID,))

    sym_by_code: dict[tuple[str, str], str] = {}
    sym_by_name: dict[tuple[str, str], str] = {}
    for sr in c.execute("SELECT id, symbol_type, code, name FROM symbols WHERE library_id=?", (BUILTIN_LIB_ID,)).fetchall():
        st = sr["symbol_type"] or ""
        if sr["code"]:
            sym_by_code.setdefault((st, sr["code"].strip().lower()), sr["id"])
        if sr["name"]:
            sym_by_name.setdefault((st, sr["name"].strip().lower()), sr["id"])
    g2s = {"point": "marker", "line": "line", "polygon": "fill"}

    tdt_cnt = c.execute("SELECT COUNT(*) AS n FROM mapping_rules WHERE scheme_id=?", (SCHEME_TDT_ID,)).fetchone()["n"]
    if tdt_cnt == 0:
        rows_to_insert = []
        for idx, (ysdm, mdigs, gtdm, cat, fname, gtype, fc, color) in enumerate(_TDT_1055_SEED, 1):
            want_st = g2s.get(gtype, "fill")
            sid = ""
            if mdigs and (want_st, mdigs.lower()) in sym_by_code:
                sid = sym_by_code[(want_st, mdigs.lower())]
            elif (want_st, fname.lower()) in sym_by_name:
                sid = sym_by_name[(want_st, fname.lower())]
            elif (want_st, f"{fname}面".lower()) in sym_by_name:
                sid = sym_by_name[(want_st, f"{fname}面".lower())]
            rows_to_insert.append((
                f"rule-tdt-{idx:03d}",
                BUILTIN_LIB_ID,
                SCHEME_TDT_ID,
                ysdm,
                mdigs,
                gtdm,
                cat,
                fname,
                gtype,
                fc,
                sid,
                color,
                "TD/T 1055 国标三调/权籍规则",
            ))
        c.executemany(
            "INSERT OR IGNORE INTO mapping_rules (id, library_id, scheme_id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            rows_to_insert,
        )
    else:
        # Backfill newly verified GeoWorkspace.Topo.Standard bindings onto built-in rule-tdt-* rows
        for idx, (ysdm, mdigs, _gtdm, _cat, fname, gtype, _fc, _color) in enumerate(_TDT_1055_SEED, 1):
            rid = f"rule-tdt-{idx:03d}"
            want_st = g2s.get(gtype, "fill")
            if mdigs and (want_st, mdigs.lower()) in sym_by_code:
                sid = sym_by_code[(want_st, mdigs.lower())]
                c.execute(
                    "UPDATE mapping_rules SET mdigs_code=?, symbol_id=? WHERE id=? AND scheme_id=? AND (symbol_id IS NULL OR symbol_id='')",
                    (mdigs, sid, rid, SCHEME_TDT_ID),
                )
            elif rid == "rule-tdt-009" and not mdigs:
                # Clear legacy erroneous 31090085 (廊房面) binding on 城镇村等用地
                c.execute(
                    "UPDATE mapping_rules SET mdigs_code='', symbol_id='' WHERE id=? AND scheme_id=? AND mdigs_code='31090085'",
                    (rid, SCHEME_TDT_ID),
                )

    # Seed/sync exclusive DLTB cartographic scheme (62 rules, 100% bound to GeoWorkspace.DLTB.Carto, 0 fallback-only rows)
    c.execute(
        "INSERT OR IGNORE INTO rule_schemes (id, name, description, source_type, library_id, is_default, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?)",
        (
            SCHEME_DLTB_ID,
            "DLTB 专属制图表达方案（三源融合美学版）",
            "融合 ArcGIS 制图表达模板库、三生空间美学与地形图品字形节奏，全量 62 类 DLTB 100% 绑定专属矢量符号，零国标纯色兜底",
            "builtin",
            BUILTIN_DLTB_LIB_ID,
            0,
            now + 0.02,
            now + 0.02,
        ),
    )
    dltb_rule_cnt = c.execute(
        "SELECT COUNT(*) AS n FROM mapping_rules WHERE scheme_id=?",
        (SCHEME_DLTB_ID,),
    ).fetchone()["n"]
    if dltb_rule_cnt < len(_DLTB_CARTO_SPEC):
        dltb_rows = []
        for idx, spec in enumerate(_DLTB_CARTO_SPEC, 1):
            dlbm, dlmc, cat, fill_hex = spec[0], spec[1], spec[2], spec[3]
            sid = f"dltb-sym-{dlbm.lower()}"
            dltb_rows.append((
                f"rule-dltb-{idx:03d}",
                BUILTIN_DLTB_LIB_ID,
                SCHEME_DLTB_ID,
                dlbm,
                f"DLTB-{dlbm}",
                dlbm,
                cat,
                dlmc,
                "polygon",
                "DLTB",
                sid,
                fill_hex,
                "三源融合 DLTB 专属制图表达符号",
            ))
        c.executemany(
            "INSERT OR REPLACE INTO mapping_rules "
            "(id, library_id, scheme_id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            dltb_rows,
        )

    # Upgrade scheme-tdt-1055 unbound DLTB rows (construction/commercial/industrial/residential/public-service) to GeoWorkspace.DLTB.Carto
    dltb_spec_by_code = {spec[0].lower(): spec for spec in _DLTB_CARTO_SPEC}
    tdt_dltb_rows = c.execute(
        "SELECT id, ysdm, symbol_id FROM mapping_rules WHERE scheme_id=? AND upper(fc_code)='DLTB'",
        (SCHEME_TDT_ID,),
    ).fetchall()
    for r in tdt_dltb_rows:
        code_low = (r["ysdm"] or "").strip().lower()
        spec = dltb_spec_by_code.get(code_low)
        if spec:
            sid = f"dltb-sym-{spec[0].lower()}"
            if not (r["symbol_id"] or "").strip():
                c.execute(
                    "UPDATE mapping_rules SET symbol_id=?, fallback_color=? WHERE id=?",
                    (sid, spec[3], r["id"]),
                )
            else:
                c.execute(
                    "UPDATE mapping_rules SET fallback_color=? WHERE id=?",
                    (spec[3], r["id"]),
                )


def list_rule_schemes() -> dict[str, Any]:
    _init_db()
    with _conn() as c:
        rows = c.execute(
            "SELECT s.*, (SELECT COUNT(*) FROM mapping_rules r WHERE r.scheme_id = s.id) AS rule_count "
            "FROM rule_schemes s ORDER BY s.is_default DESC, CASE WHEN s.source_type='builtin' THEN 0 ELSE 1 END, s.created_at ASC"
        ).fetchall()
        items = []
        for r in rows:
            d = dict(r)
            d["is_default"] = bool(d.get("is_default"))
            items.append(d)
        return {"ok": True, "schemes": items}


def create_rule_scheme(name: str, description: str = "", library_id: str = "") -> dict[str, Any]:
    _init_db()
    nm = (name or "").strip()
    if not nm:
        return {"ok": False, "error": "方案名称不能为空"}
    sid = f"scheme-{uuid.uuid4().hex[:10]}"
    now = time.time()
    lib_id = (library_id or BUILTIN_LIB_ID).strip()
    with _LOCK:
        with _conn() as c:
            c.execute(
                "INSERT INTO rule_schemes (id, name, description, source_type, library_id, is_default, created_at, updated_at) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (sid, nm, (description or "").strip(), "user", lib_id, 0, now, now),
            )
    return {"ok": True, "id": sid, "name": nm}


def delete_rule_scheme(scheme_id: str) -> dict[str, Any]:
    _init_db()
    sid = (scheme_id or "").strip()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, source_type, is_default FROM rule_schemes WHERE id=?", (sid,)).fetchone()
            if not row:
                return {"ok": False, "error": "未找到该规则方案"}
            if row["source_type"] == "builtin" or sid in {SCHEME_MDIGS_ID, SCHEME_TDT_ID}:
                return {"ok": False, "error": "内置标准规则方案不可删除"}
            c.execute("DELETE FROM mapping_rules WHERE scheme_id=?", (sid,))
            c.execute("DELETE FROM rule_schemes WHERE id=?", (sid,))
            if row["is_default"]:
                c.execute("UPDATE rule_schemes SET is_default=1 WHERE id=?", (SCHEME_MDIGS_ID,))
    return {"ok": True, "deleted": sid}


def set_default_rule_scheme(scheme_id: str) -> dict[str, Any]:
    _init_db()
    sid = (scheme_id or "").strip()
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, name FROM rule_schemes WHERE id=?", (sid,)).fetchone()
            if not row:
                return {"ok": False, "error": "未找到该规则方案"}
            c.execute("UPDATE rule_schemes SET is_default=0")
            c.execute("UPDATE rule_schemes SET is_default=1, updated_at=? WHERE id=?", (time.time(), sid))
    return {"ok": True, "id": sid, "name": row["name"]}


def upsert_mapping_rule(payload: dict[str, Any]) -> dict[str, Any]:
    _init_db()
    scheme_id = str(payload.get("schemeId") or payload.get("scheme_id") or SCHEME_MDIGS_ID).strip()
    rule_id = str(payload.get("id") or "").strip()
    ysdm = str(payload.get("ysdm") or "").strip()
    mdigs = str(payload.get("mdigsCode") or payload.get("mdigs_code") or "").strip()
    gtdm = str(payload.get("gtdm") or "").strip()
    cat = str(payload.get("categoryName") or payload.get("category_name") or "").strip()
    fname = str(payload.get("featureName") or payload.get("feature_name") or "").strip()
    gtype = str(payload.get("geomType") or payload.get("geom_type") or "polygon").strip()
    fc = str(payload.get("fcCode") or payload.get("fc_code") or "").strip()
    symbol_id = str(payload.get("symbolId") or payload.get("symbol_id") or "").strip()
    fb_color = str(payload.get("fallbackColor") or payload.get("fallback_color") or "").strip()
    note = str(payload.get("note") or "").strip()
    if not (ysdm or mdigs or gtdm or fname or fc):
        return {"ok": False, "error": "请至少填写主编码（YSDM/DLBM）、地物名称或要素类之一"}
    if fb_color and not re.match(r"^#[0-9a-fA-F]{6}$", fb_color):
        fb_color = ""
    with _LOCK:
        with _conn() as c:
            sch = c.execute("SELECT id, library_id FROM rule_schemes WHERE id=?", (scheme_id,)).fetchone()
            if not sch:
                return {"ok": False, "error": "目标规则方案不存在"}
            lib_id = sch["library_id"] or BUILTIN_LIB_ID
            if rule_id:
                ex = c.execute("SELECT id FROM mapping_rules WHERE id=?", (rule_id,)).fetchone()
                if ex:
                    c.execute(
                        "UPDATE mapping_rules SET scheme_id=?, ysdm=?, mdigs_code=?, gtdm=?, category_name=?, feature_name=?, geom_type=?, fc_code=?, symbol_id=?, fallback_color=?, note=? WHERE id=?",
                        (scheme_id, ysdm, mdigs, gtdm, cat, fname, gtype, fc, symbol_id, fb_color, note, rule_id),
                    )
                    return {"ok": True, "id": rule_id, "action": "updated"}
            new_id = rule_id or f"rule-{uuid.uuid4().hex[:10]}"
            c.execute(
                "INSERT INTO mapping_rules (id, library_id, scheme_id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (new_id, lib_id, scheme_id, ysdm, mdigs, gtdm, cat, fname, gtype, fc, symbol_id, fb_color, note),
            )
            return {"ok": True, "id": new_id, "action": "created"}


def delete_mapping_rule(rule_id: str) -> dict[str, Any]:
    _init_db()
    rid = (rule_id or "").strip()
    if not rid:
        return {"ok": False, "error": "缺少规则 ID"}
    with _LOCK:
        with _conn() as c:
            cur = c.execute("DELETE FROM mapping_rules WHERE id=?", (rid,))
            return {"ok": cur.rowcount > 0, "deleted": cur.rowcount}


def _parse_rules_from_xlsx_bytes(raw_bytes: bytes) -> list[dict[str, str]]:
    import io
    import xml.etree.ElementTree as ET
    import zipfile
    rows_out: list[dict[str, str]] = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as z:
        ss: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            sr = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in sr:
                if si.tag.endswith("}si"):
                    ss.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
        sheet_names = [n for n in z.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")]
        if not sheet_names:
            return []
        root = ET.fromstring(z.read(sorted(sheet_names)[0]))
        ns_uri = root.tag.split("}")[0].strip("{") if "}" in root.tag else ""
        row_tag = f"{{{ns_uri}}}row" if ns_uri else "row"
        c_tag = f"{{{ns_uri}}}c" if ns_uri else "c"
        v_tag = f"{{{ns_uri}}}v" if ns_uri else "v"
        is_tag = f"{{{ns_uri}}}is" if ns_uri else "is"
        headers: dict[str, str] = {}
        for row_el in root.iter(row_tag):
            cells: dict[str, str] = {}
            for c_el in row_el.findall(c_tag):
                ref = c_el.attrib.get("r", "")
                col = "".join(ch for ch in ref if ch.isalpha())
                t_attr = c_el.attrib.get("t", "")
                val = ""
                if t_attr == "s":
                    v_el = c_el.find(v_tag)
                    if v_el is not None and v_el.text and v_el.text.isdigit():
                        idx = int(v_el.text)
                        if 0 <= idx < len(ss):
                            val = ss[idx]
                elif t_attr == "inlineStr":
                    is_el = c_el.find(is_tag)
                    if is_el is not None:
                        val = "".join(x.text or "" for x in is_el.iter() if x.tag.endswith("}t"))
                else:
                    v_el = c_el.find(v_tag)
                    if v_el is not None and v_el.text:
                        val = v_el.text
                cells[col] = val.strip()
            if not any(cells.values()):
                continue
            if not headers:
                headers = {col: v for col, v in cells.items() if v}
                continue
            rec = {headers[col]: v for col, v in cells.items() if col in headers}
            rows_out.append(rec)
    return rows_out


def _parse_rules_from_xml_bytes(raw_bytes: bytes) -> list[dict[str, str]]:
    import xml.etree.ElementTree as ET
    root = ET.fromstring(raw_bytes.decode("utf-8-sig", errors="replace"))
    rows_out: list[dict[str, str]] = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1].lower()
        if tag in {"rule", "item", "mapping", "row", "record"}:
            rec: dict[str, str] = {}
            for k, v in elem.attrib.items():
                rec[k.strip()] = (v or "").strip()
            for child in elem:
                ctag = child.tag.split("}")[-1].strip()
                if child.text and child.text.strip():
                    rec[ctag] = child.text.strip()
            if rec:
                rows_out.append(rec)
    return rows_out


def _parse_rules_from_csv_bytes(raw_bytes: bytes) -> list[dict[str, str]]:
    import csv, io
    txt = ""
    for enc in ("utf-8-sig", "gb18030", "utf-8"):
        try:
            txt = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    reader = csv.DictReader(io.StringIO(txt))
    return [{(k or "").strip(): (v or "").strip() for k, v in row.items() if k} for row in reader]


def _pick_col(rec: dict[str, str], keys: tuple[str, ...]) -> str:
    low_map = {k.strip().lower(): v.strip() for k, v in rec.items() if k and v is not None}
    for k in keys:
        if k.lower() in low_map and low_map[k.lower()]:
            return low_map[k.lower()]
    return ""


def import_rules_file(scheme_id: str, filename: str, raw_bytes: bytes, replace: bool = False) -> dict[str, Any]:
    _init_db()
    sid = (scheme_id or SCHEME_MDIGS_ID).strip()
    ext = Path(filename or "").suffix.lower()
    if ext == ".xlsx":
        raw_rows = _parse_rules_from_xlsx_bytes(raw_bytes)
    elif ext == ".xml":
        raw_rows = _parse_rules_from_xml_bytes(raw_bytes)
    elif ext == ".csv":
        raw_rows = _parse_rules_from_csv_bytes(raw_bytes)
    else:
        return {"ok": False, "error": "仅支持导入 .xlsx、.xml 或 .csv 规则文件"}
    if not raw_rows:
        return {"ok": False, "error": "未在文件中解析到有效规则行，请检查表头或 XML 节点"}

    with _LOCK:
        with _conn() as c:
            sch = c.execute("SELECT id, library_id FROM rule_schemes WHERE id=?", (sid,)).fetchone()
            if not sch:
                return {"ok": False, "error": "目标规则方案不存在"}
            lib_id = sch["library_id"] or BUILTIN_LIB_ID
            sym_by_code: dict[str, str] = {}
            sym_by_name: dict[str, str] = {}
            for sr in c.execute("SELECT id, code, name FROM symbols WHERE library_id=?", (lib_id,)).fetchall():
                if sr["code"]:
                    sym_by_code.setdefault(sr["code"].strip().lower(), sr["id"])
                if sr["name"]:
                    sym_by_name.setdefault(sr["name"].strip().lower(), sr["id"])
            if replace:
                c.execute("DELETE FROM mapping_rules WHERE scheme_id=?", (sid,))
            inserted = 0
            bound = 0
            for rec in raw_rows:
                ysdm = _pick_col(rec, ("ysdm", "要素代码", "主编码", "dlbm", "地类编码", "code", "编码"))
                mdigs = _pick_col(rec, ("mdigs", "mdigs_code", "mdigs编码", "图式编码"))
                gtdm = _pick_col(rec, ("gtdm", "国土代码", "国标代码"))
                cat = _pick_col(rec, ("category_name", "category", "分类名称", "大类", "类别"))
                fname = _pick_col(rec, ("feature_name", "name", "地物名称", "地类名称", "dlmc", "名称"))
                gtype = _pick_col(rec, ("geom_type", "geom", "几何", "几何类型", "类型")) or "polygon"
                fc = _pick_col(rec, ("fc_code", "fc", "要素类", "图层名", "layer"))
                sym_ref = _pick_col(rec, ("symbol_id", "symbol_name", "symbol_code", "匹配符号", "符号名称", "符号编码"))
                fb_color = _pick_col(rec, ("fallback_color", "color", "颜色", "配色", "填充色"))
                note = _pick_col(rec, ("note", "备注", "说明"))
                if not (ysdm or mdigs or gtdm or fname or fc):
                    continue
                if fb_color and not re.match(r"^#[0-9a-fA-F]{6}$", fb_color):
                    fb_color = ""
                resolved_sid = ""
                for cand in (sym_ref, mdigs, ysdm, gtdm, fname):
                    ck = (cand or "").strip().lower()
                    if not ck:
                        continue
                    if ck in sym_by_code:
                        resolved_sid = sym_by_code[ck]
                        break
                    if ck in sym_by_name:
                        resolved_sid = sym_by_name[ck]
                        break
                if resolved_sid:
                    bound += 1
                c.execute(
                    "INSERT INTO mapping_rules (id, library_id, scheme_id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (f"rule-{uuid.uuid4().hex[:10]}", lib_id, sid, ysdm, mdigs, gtdm, cat, fname, gtype, fc, resolved_sid, fb_color, note),
                )
                inserted += 1
    return {"ok": True, "schemeId": sid, "imported": inserted, "boundSymbols": bound}


def export_rules_file(scheme_id: str, fmt: str = "xml") -> dict[str, Any]:
    _init_db()
    sid = (scheme_id or SCHEME_MDIGS_ID).strip()
    with _conn() as c:
        sch = c.execute("SELECT id, name FROM rule_schemes WHERE id=?", (sid,)).fetchone()
        if not sch:
            return {"ok": False, "error": "规则方案不存在"}
        rows = c.execute(
            "SELECT r.*, s.name AS symbol_name FROM mapping_rules r LEFT JOIN symbols s ON s.id = r.symbol_id WHERE r.scheme_id=? ORDER BY r.ysdm ASC, r.mdigs_code ASC",
            (sid,),
        ).fetchall()
    safe_name = re.sub(r"[^A-Za-z0-9._\-一-鿿]", "_", sch["name"])
    if fmt.lower() == "csv":
        import csv, io
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["YSDM", "MDIGS", "GTDM", "分类名称", "地物名称", "几何类型", "要素类", "符号名称", "配色", "备注"])
        for r in rows:
            w.writerow([r["ysdm"], r["mdigs_code"], r["gtdm"], r["category_name"], r["feature_name"], r["geom_type"], r["fc_code"], r["symbol_name"] or "", r["fallback_color"] or "", r["note"]])
        return {"ok": True, "filename": f"{safe_name}.csv", "mime": "text/csv;charset=utf-8", "content": "﻿" + buf.getvalue(), "count": len(rows)}
    import xml.etree.ElementTree as ET
    root = ET.Element("GeoWorkspaceMappingRules", {"schemeId": sid, "schemeName": sch["name"], "count": str(len(rows))})
    for r in rows:
        ET.SubElement(root, "rule", {
            "ysdm": r["ysdm"] or "",
            "mdigs_code": r["mdigs_code"] or "",
            "gtdm": r["gtdm"] or "",
            "category_name": r["category_name"] or "",
            "feature_name": r["feature_name"] or "",
            "geom_type": r["geom_type"] or "",
            "fc_code": r["fc_code"] or "",
            "symbol_name": r["symbol_name"] or "",
            "fallback_color": r["fallback_color"] or "",
            "note": r["note"] or "",
        })
    try:
        ET.indent(root, space="  ")
    except Exception:
        pass
    xml_str = '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")
    return {"ok": True, "filename": f"{safe_name}.xml", "mime": "application/xml;charset=utf-8", "content": xml_str, "count": len(rows)}


USER_CUSTOM_LIB_ID = "lib-user-custom"
USER_CUSTOM_LIB_NAME = "用户自定义符号库"


def _ensure_user_custom_library(c: sqlite3.Connection) -> str:
    row = c.execute("SELECT id FROM libraries WHERE id=?", (USER_CUSTOM_LIB_ID,)).fetchone()
    if row:
        return USER_CUSTOM_LIB_ID
    now = time.time()
    c.execute(
        "INSERT INTO libraries (id, name, source_format, source_path, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
        (USER_CUSTOM_LIB_ID, USER_CUSTOM_LIB_NAME, "custom", "", "用户在工作站内新建、编辑或从图层保存的自定义符号库", now, now),
    )
    return USER_CUSTOM_LIB_ID


def _collect_fonts_from_ir(ir: dict[str, Any]) -> list[str]:
    fonts: list[str] = []
    for lyr in (ir.get("layers") or []):
        if not isinstance(lyr, dict):
            continue
        for k in ("font", "fontFamily", "font_name"):
            v = str(lyr.get(k) or "").strip()
            if v and v not in fonts:
                fonts.append(v)
    return fonts


def upsert_symbol(payload: dict[str, Any]) -> dict[str, Any]:
    """Create or update a symbol in symbols.db (visual editor / save-from-layer)."""
    _init_db()
    if not isinstance(payload, dict):
        return {"ok": False, "error": "参数格式错误"}
    name = str(payload.get("name") or "").strip()
    if not name:
        return {"ok": False, "error": "符号名称不能为空"}
    raw_type = str(payload.get("symbolType") or payload.get("symbol_type") or payload.get("geomType") or "fill").strip().lower()
    type_map = {"polygon": "fill", "fill": "fill", "line": "line", "polyline": "line", "point": "marker", "marker": "marker"}
    symbol_type = type_map.get(raw_type, "fill")
    code = str(payload.get("code") or "").strip()
    category = str(payload.get("category") or "自定义").strip()
    tags = str(payload.get("tags") or "").strip()
    sym_id = str(payload.get("id") or "").strip()
    lib_id = str(payload.get("libraryId") or payload.get("library_id") or "").strip()

    ir = payload.get("ir") or payload.get("symbolIR")
    if isinstance(ir, str):
        try:
            ir = json.loads(ir)
        except Exception:
            ir = None
    if not isinstance(ir, dict) or not isinstance(ir.get("layers"), list) or not ir["layers"]:
        layers: list[dict[str, Any]] = []
        fill_color = str(payload.get("fillColor") or payload.get("color") or "#4f81bd").strip()
        fill_opacity = float(payload.get("fillOpacity") if payload.get("fillOpacity") is not None else 0.85)
        stroke_color = str(payload.get("strokeColor") or "#334155").strip()
        stroke_width = float(payload.get("strokeWidth") if payload.get("strokeWidth") is not None else 1.0)
        dash = payload.get("dash") if isinstance(payload.get("dash"), list) else []
        if symbol_type == "fill":
            layers.append({
                "kind": "simple_fill",
                "color": fill_color,
                "opacity": max(0.0, min(1.0, fill_opacity)),
                "outlineColor": stroke_color,
                "outlineWidth": max(0.0, stroke_width),
            })
            hatch_style = str(payload.get("hatchStyle") or "").strip()
            if hatch_style and hatch_style != "none":
                layers.append({
                    "kind": "line_fill",
                    "color": str(payload.get("hatchColor") or stroke_color).strip(),
                    "angle": float(payload.get("hatchAngle") if payload.get("hatchAngle") is not None else 45),
                    "separation": max(2.0, float(payload.get("hatchSpacing") if payload.get("hatchSpacing") is not None else 7)),
                    "width": max(0.4, float(payload.get("hatchWidth") if payload.get("hatchWidth") is not None else 0.8)),
                    "style": hatch_style,
                })
            motif = str(payload.get("markerMotif") or "").strip()
            if motif and motif != "none":
                layers.append({
                    "kind": "marker_fill",
                    "motif": motif,
                    "color": str(payload.get("markerColor") or stroke_color).strip(),
                    "size": max(3.0, float(payload.get("markerSize") if payload.get("markerSize") is not None else 8)),
                    "stepX": max(8.0, float(payload.get("markerSpacing") if payload.get("markerSpacing") is not None else 20)),
                    "stepY": max(8.0, float(payload.get("markerSpacing") if payload.get("markerSpacing") is not None else 20)),
                })
            if stroke_width > 0:
                layers.append({
                    "kind": "simple_line",
                    "color": stroke_color,
                    "width": stroke_width,
                    "dash": dash,
                })
        elif symbol_type == "line":
            layers.append({
                "kind": "simple_line",
                "color": stroke_color or fill_color,
                "width": max(0.4, stroke_width),
                "dash": dash,
                "opacity": max(0.0, min(1.0, fill_opacity)),
            })
        else:
            layers.append({
                "kind": "simple_marker",
                "shape": str(payload.get("markerShape") or "circle").strip(),
                "color": fill_color,
                "outlineColor": stroke_color,
                "outlineWidth": max(0.0, stroke_width),
                "size": max(3.0, float(payload.get("markerSize") if payload.get("markerSize") is not None else 10)),
            })
        ir = {"type": symbol_type, "layers": layers}
    else:
        ir = {**ir, "type": ir.get("type") or symbol_type}

    used_fonts = _collect_fonts_from_ir(ir)
    now = time.time()
    with _LOCK:
        with _conn() as c:
            existing = c.execute("SELECT id, library_id FROM symbols WHERE id=?", (sym_id,)).fetchone() if sym_id else None
            if existing:
                c.execute(
                    "UPDATE symbols SET symbol_type=?, name=?, code=?, category=?, tags=?, ir_json=?, used_fonts_json=?, updated_at=? WHERE id=?",
                    (symbol_type, name, code, category, tags, json.dumps(ir, ensure_ascii=False), json.dumps(used_fonts, ensure_ascii=False), now, sym_id),
                )
                lib_id = existing["library_id"]
                c.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now, lib_id))
                action = "updated"
            else:
                if not lib_id or not c.execute("SELECT 1 FROM libraries WHERE id=?", (lib_id,)).fetchone():
                    lib_id = _ensure_user_custom_library(c)
                sym_id = f"sym-usr-{uuid.uuid4().hex[:10]}"
                c.execute(
                    "INSERT INTO symbols (id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, created_at, updated_at) "
                    "VALUES (?,?,?,?,?,?,?,0,?,?,?,?)",
                    (sym_id, lib_id, symbol_type, name, code, category, tags, json.dumps(ir, ensure_ascii=False), json.dumps(used_fonts, ensure_ascii=False), now, now),
                )
                c.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now, lib_id))
                action = "created"
    return {
        "ok": True,
        "action": action,
        "id": sym_id,
        "libraryId": lib_id,
        "name": name,
        "symbolType": symbol_type,
        "ir": ir,
    }


def delete_symbol(symbol_id: str) -> dict[str, Any]:
    _init_db()
    sid = str(symbol_id or "").strip()
    if not sid:
        return {"ok": False, "error": "缺少符号 ID"}
    with _LOCK:
        with _conn() as c:
            row = c.execute("SELECT id, library_id, name FROM symbols WHERE id=?", (sid,)).fetchone()
            if not row:
                return {"ok": False, "error": "符号不存在"}
            c.execute("DELETE FROM symbols WHERE id=?", (sid,))
            c.execute("UPDATE mapping_rules SET symbol_id='' WHERE symbol_id=?", (sid,))
            c.execute("UPDATE libraries SET updated_at=? WHERE id=?", (time.time(), row["library_id"]))
    return {"ok": True, "id": sid, "name": row["name"]}


def sync_layer_to_scheme(scheme_id: str, field: str, items: list[dict[str, Any]], geom_type: str = "面", fc_code: str = "") -> dict[str, Any]:
    """Reverse-sync edited layer unique-value classes back into a mapping rule scheme."""
    _init_db()
    sid = str(scheme_id or "").strip()
    if not sid:
        return {"ok": False, "error": "请选择目标配图规则方案"}
    if not isinstance(items, list) or not items:
        return {"ok": False, "error": "当前图层没有可回写的分类符号项"}
    gtype = str(geom_type or "面").strip()
    sym_type_map = {"面": "fill", "polygon": "fill", "线": "line", "line": "line", "点": "marker", "point": "marker"}
    sym_type = sym_type_map.get(gtype.lower(), "fill")
    now = time.time()
    updated = 0
    inserted = 0
    with _LOCK:
        with _conn() as c:
            sch = c.execute("SELECT id, name, library_id FROM rule_schemes WHERE id=?", (sid,)).fetchone()
            if not sch:
                return {"ok": False, "error": "目标规则方案不存在"}
            lib_id = sch["library_id"] or _ensure_user_custom_library(c)
            if not c.execute("SELECT 1 FROM libraries WHERE id=?", (lib_id,)).fetchone():
                lib_id = _ensure_user_custom_library(c)
            for it in items:
                if not isinstance(it, dict):
                    continue
                val = str(it.get("value") or "").strip()
                if not val:
                    continue
                label = str(it.get("label") or val).strip()
                color = str(it.get("color") or "").strip()
                sym_ir = it.get("symbolIR") if isinstance(it.get("symbolIR"), dict) else None
                bound_sym_id = ""
                if sym_ir and isinstance(sym_ir.get("layers"), list) and sym_ir["layers"]:
                    _ensure_user_custom_library(c)
                    existing_sym = c.execute(
                        "SELECT id FROM symbols WHERE library_id=? AND code=? AND symbol_type=? LIMIT 1",
                        (USER_CUSTOM_LIB_ID, val, sym_type),
                    ).fetchone()
                    used_fonts = _collect_fonts_from_ir(sym_ir)
                    if existing_sym:
                        bound_sym_id = existing_sym["id"]
                        c.execute(
                            "UPDATE symbols SET name=?, ir_json=?, used_fonts_json=?, updated_at=? WHERE id=?",
                            (label, json.dumps(sym_ir, ensure_ascii=False), json.dumps(used_fonts, ensure_ascii=False), now, bound_sym_id),
                        )
                    else:
                        bound_sym_id = f"sym-sync-{uuid.uuid4().hex[:10]}"
                        c.execute(
                            "INSERT INTO symbols (id, library_id, symbol_type, name, code, category, tags, favorite, ir_json, used_fonts_json, created_at, updated_at) "
                            "VALUES (?,?,?,?,?,?,?,0,?,?,?,?)",
                            (bound_sym_id, USER_CUSTOM_LIB_ID, sym_type, label, val, f"回写:{sch['name']}", field or "", json.dumps(sym_ir, ensure_ascii=False), json.dumps(used_fonts, ensure_ascii=False), now, now),
                        )
                existing_rule = c.execute(
                    "SELECT id, symbol_id FROM mapping_rules WHERE scheme_id=? AND (ysdm=? OR mdigs_code=? OR gtdm=?) LIMIT 1",
                    (sid, val, val, val),
                ).fetchone()
                if existing_rule:
                    new_sid = bound_sym_id or existing_rule["symbol_id"] or ""
                    c.execute(
                        "UPDATE mapping_rules SET feature_name=?, fallback_color=?, symbol_id=? WHERE id=?",
                        (label, color, new_sid, existing_rule["id"]),
                    )
                    updated += 1
                else:
                    c.execute(
                        "INSERT INTO mapping_rules (id, library_id, scheme_id, ysdm, mdigs_code, gtdm, category_name, feature_name, geom_type, fc_code, symbol_id, fallback_color, note) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (f"rule-{uuid.uuid4().hex[:10]}", lib_id, sid, val, "", val, field or "图层回写", label, gtype, fc_code or "", bound_sym_id, color, "从图层符号回写"),
                    )
                    inserted += 1
    return {"ok": True, "schemeId": sid, "schemeName": sch["name"], "updated": updated, "inserted": inserted}
# ==============================================================================
# TrueType (.ttf) Glyph Reader & Image/SVG -> TTF Vector Font Compiler
# ==============================================================================
def read_ttf_codepoints(ttf_bytes: bytes, max_glyphs: int = 500) -> list[int]:
    if not ttf_bytes or len(ttf_bytes) < 12:
        return []
    try:
        sfnt_ver, num_tables = struct.unpack(">IH", ttf_bytes[:6])
        if sfnt_ver not in (0x00010000, 0x4F54544F, 0x74727565):
            return []
        cmap_off = 0
        pos = 12
        for _ in range(num_tables):
            if pos + 16 > len(ttf_bytes):
                break
            tag = ttf_bytes[pos : pos + 4]
            off, _length = struct.unpack(">II", ttf_bytes[pos + 8 : pos + 16])
            if tag == b"cmap":
                cmap_off = off
                break
            pos += 16
        if not cmap_off or cmap_off + 4 > len(ttf_bytes):
            return []
        _ver, num_sub = struct.unpack(">HH", ttf_bytes[cmap_off : cmap_off + 4])
        subtables: list[tuple[int, int, int]] = []
        sp = cmap_off + 4
        for _ in range(num_sub):
            if sp + 8 > len(ttf_bytes):
                break
            pid, eid, sub_off = struct.unpack(">HHI", ttf_bytes[sp : sp + 8])
            subtables.append((pid, eid, cmap_off + sub_off))
            sp += 8

        def _rank(item: tuple[int, int, int]) -> int:
            pid, eid, _ = item
            return {(3, 10): 0, (3, 1): 1, (0, 4): 2, (0, 3): 3, (3, 0): 4}.get((pid, eid), 10)

        subtables.sort(key=_rank)
        codepoints: set[int] = set()
        for pid, eid, off in subtables:
            if off + 4 > len(ttf_bytes):
                continue
            fmt = struct.unpack(">H", ttf_bytes[off : off + 2])[0]
            if fmt == 4 and off + 14 <= len(ttf_bytes):
                seg_count_x2 = struct.unpack(">H", ttf_bytes[off + 6 : off + 8])[0]
                seg_count = seg_count_x2 // 2
                end_off = off + 14
                start_off = end_off + seg_count * 2 + 2
                range_off = start_off + seg_count * 4
                if range_off + seg_count * 2 > len(ttf_bytes):
                    continue
                for i in range(seg_count):
                    end_c = struct.unpack(">H", ttf_bytes[end_off + i * 2 : end_off + i * 2 + 2])[0]
                    start_c = struct.unpack(">H", ttf_bytes[start_off + i * 2 : start_off + i * 2 + 2])[0]
                    if start_c == 0xFFFF and end_c == 0xFFFF:
                        continue
                    span = min(end_c - start_c + 1, 512)
                    for c in range(start_c, start_c + span):
                        if c >= 0x20:
                            codepoints.add(c)
                        if len(codepoints) >= max_glyphs * 2:
                            break
                    if len(codepoints) >= max_glyphs * 2:
                        break
                if codepoints:
                    break
            elif fmt == 12 and off + 16 <= len(ttf_bytes):
                num_groups = struct.unpack(">I", ttf_bytes[off + 12 : off + 16])[0]
                gp = off + 16
                for _ in range(num_groups):
                    if gp + 12 > len(ttf_bytes):
                        break
                    sc, ec, _gid = struct.unpack(">III", ttf_bytes[gp : gp + 12])
                    gp += 12
                    span = min(ec - sc + 1, 512)
                    for c in range(sc, sc + span):
                        if 0x20 <= c <= 0xFFFF:
                            codepoints.add(c)
                        if len(codepoints) >= max_glyphs * 2:
                            break
                    if len(codepoints) >= max_glyphs * 2:
                        break
                if codepoints:
                    break
        res = sorted(codepoints)
        if len(res) > max_glyphs:
            pua = [c for c in res if (0xE000 <= c <= 0xF8FF) or (0x2000 <= c <= 0x2BFF)]
            ascii_c = [c for c in res if 0x21 <= c <= 0x7E]
            seen = set(pua) | set(ascii_c)
            others = [c for c in res if c not in seen]
            res = (pua + ascii_c + others)[:max_glyphs]
        return res
    except Exception:
        return []


def _resolve_font_bytes_and_meta(font_name: str) -> tuple[bytes | None, str, str, dict[str, str]]:
    target = (font_name or "").strip()
    if not target:
        return None, "missing", "", {}
    _init_db()
    with _conn() as c:
        _sync_disk_fonts(c)
        row = c.execute(
            "SELECT font_name, file_name, source FROM fonts WHERE lower(font_name)=lower(?) OR lower(file_name)=lower(?) LIMIT 1",
            (target, target),
        ).fetchone()
    if row:
        fname = row["file_name"]
        got = get_font_file(fname)
        gnames: dict[str, str] = {}
        meta_fp = FONTS_DIR / f"{Path(fname).stem}.glyphs.json"
        if meta_fp.is_file():
            try:
                gnames = dict(json.loads(meta_fp.read_text(encoding="utf-8")).get("names") or {})
            except Exception:
                gnames = {}
        if got:
            return got[0], (row["source"] or "user"), f"/api/symbols/fonts/{fname}", gnames

    win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    tl = target.lower()
    if win_fonts.is_dir():
        for ext in ("*.ttf", "*.otf"):
            for fp in win_fonts.glob(ext):
                if fp.stem.lower() == tl:
                    try:
                        return fp.read_bytes(), "system", "", {}
                    except OSError:
                        pass
        for fp in win_fonts.glob("*.ttf"):
            try:
                if fp.stat().st_size > 12 * 1024 * 1024:
                    continue
                b = fp.read_bytes()
                fam = (_extract_ttf_family_name(b) or "").strip().lower()
                if fam == tl:
                    return b, "system", "", {}
            except OSError:
                continue
    return None, "missing", "", {}


def list_font_glyphs(font_name: str, max_glyphs: int = 400) -> dict[str, Any]:
    raw, src, url, gnames = _resolve_font_bytes_and_meta(font_name)
    if not raw:
        fallback_cps = list(range(0x21, 0x7F)) + [0x25A0, 0x25A1, 0x25B2, 0x25B3, 0x25BC, 0x25C6, 0x25CF, 0x25CB, 0x2605, 0x2606, 0x2666, 0x271A, 0x2716]
        return {
            "ok": True,
            "fontName": font_name,
            "source": "system_fallback",
            "url": "",
            "codepoints": fallback_cps[:max_glyphs],
            "glyphNames": {},
            "total": len(fallback_cps),
        }
    cps = read_ttf_codepoints(raw, max_glyphs=max_glyphs)
    return {
        "ok": True,
        "fontName": font_name,
        "source": src,
        "url": url,
        "codepoints": cps,
        "glyphNames": gnames,
        "total": len(cps),
    }


def _rasterize_simple_svg(svg_bytes: bytes, size: int = 512):
    import cv2
    import numpy as np
    from PIL import Image

    text = svg_bytes.decode("utf-8", errors="ignore")
    vb_m = re.search(r'viewBox\s*=\s*["\']([^"\']+)["\']', text)
    if vb_m:
        parts = [float(x) for x in re.split(r"[\s,]+", vb_m.group(1).strip()) if x]
        vx, vy, vw, vh = (parts[0], parts[1], parts[2], parts[3]) if len(parts) == 4 else (0.0, 0.0, 100.0, 100.0)
    else:
        wm = re.search(r'\bwidth\s*=\s*["\']([0-9.]+)', text)
        hm = re.search(r'\bheight\s*=\s*["\']([0-9.]+)', text)
        vx, vy = 0.0, 0.0
        vw = float(wm.group(1)) if wm else 100.0
        vh = float(hm.group(1)) if hm else 100.0
    vw, vh = max(vw, 1.0), max(vh, 1.0)
    scale = (size * 0.88) / max(vw, vh)
    ox = (size - vw * scale) * 0.5 - vx * scale
    oy = (size - vh * scale) * 0.5 - vy * scale
    canvas = np.full((size, size), 255, dtype=np.uint8)

    def _px(x: float, y: float) -> tuple[int, int]:
        return (int(round(ox + x * scale)), int(round(oy + y * scale)))

    for m in re.finditer(r"<circle\b([^>]*)/?>", text, re.I):
        a = m.group(1)
        cx = float((re.search(r'cx=["\']([^"\']+)', a) or [None, "0"])[1])
        cy = float((re.search(r'cy=["\']([^"\']+)', a) or [None, "0"])[1])
        r = float((re.search(r'\br=["\']([^"\']+)', a) or [None, "0"])[1])
        if r > 0:
            cv2.circle(canvas, _px(cx, cy), max(1, int(round(r * scale))), 0, -1)

    for m in re.finditer(r"<rect\b([^>]*)/?>", text, re.I):
        a = m.group(1)
        rx = float((re.search(r'\bx=["\']([^"\']+)', a) or [None, "0"])[1])
        ry = float((re.search(r'\by=["\']([^"\']+)', a) or [None, "0"])[1])
        rw = float((re.search(r'\bwidth=["\']([^"\']+)', a) or [None, "0"])[1])
        rh = float((re.search(r'\bheight=["\']([^"\']+)', a) or [None, "0"])[1])
        if rw > 0 and rh > 0:
            cv2.rectangle(canvas, _px(rx, ry), _px(rx + rw, ry + rh), 0, -1)

    for m in re.finditer(r"<(polygon|polyline)\b([^>]*)/?>", text, re.I):
        tag = m.group(1).lower()
        pm = re.search(r'points=["\']([^"\']+)', m.group(2))
        if pm:
            nums = [float(x) for x in re.findall(r"-?\d*\.?\d+(?:e[-+]?\d+)?", pm.group(1), re.I)]
            pts = np.array([_px(nums[i], nums[i + 1]) for i in range(0, len(nums) - 1, 2)], dtype=np.int32)
            if len(pts) >= 2:
                if tag == "polygon":
                    cv2.fillPoly(canvas, [pts], 0)
                else:
                    cv2.polylines(canvas, [pts], False, 0, max(2, int(round(2 * scale))))

    for m in re.finditer(r'<path\b[^>]*\bd=["\']([^"\']+)["\']', text, re.I):
        tokens = re.findall(r"[MmLlHhVvCcQqZz]|-?\d*\.?\d+(?:e[-+]?\d+)?", m.group(1))
        idx, cmd = 0, ""
        cx = cy = sx = sy = 0.0
        polys: list[list[tuple[int, int]]] = []
        cur: list[tuple[int, int]] = []
        while idx < len(tokens):
            t = tokens[idx]
            if re.match(r"^[A-Za-z]$", t):
                cmd = t
                idx += 1
                if cmd in ("Z", "z"):
                    if cur:
                        polys.append(cur)
                        cur = []
                    cx, cy = sx, sy
                continue
            try:
                if cmd in ("M", "m", "L", "l"):
                    x, y = float(tokens[idx]), float(tokens[idx + 1])
                    idx += 2
                    if cmd in ("m", "l"):
                        x += cx; y += cy
                    if cmd in ("M", "m"):
                        if cur:
                            polys.append(cur)
                        cur = [_px(x, y)]
                        sx, sy = x, y
                        cmd = "L" if cmd == "M" else "l"
                    else:
                        cur.append(_px(x, y))
                    cx, cy = x, y
                elif cmd in ("H", "h"):
                    x = float(tokens[idx]); idx += 1
                    cx = cx + x if cmd == "h" else x
                    cur.append(_px(cx, cy))
                elif cmd in ("V", "v"):
                    y = float(tokens[idx]); idx += 1
                    cy = cy + y if cmd == "v" else y
                    cur.append(_px(cx, cy))
                elif cmd in ("C", "c"):
                    x1, y1, x2, y2, x3, y3 = [float(tokens[idx + k]) for k in range(6)]
                    idx += 6
                    if cmd == "c":
                        x1 += cx; y1 += cy; x2 += cx; y2 += cy; x3 += cx; y3 += cy
                    for s in range(1, 9):
                        u = s / 8.0; iu = 1.0 - u
                        bx = iu**3 * cx + 3 * iu**2 * u * x1 + 3 * iu * u**2 * x2 + u**3 * x3
                        by = iu**3 * cy + 3 * iu**2 * u * y1 + 3 * iu * u**2 * y2 + u**3 * y3
                        cur.append(_px(bx, by))
                    cx, cy = x3, y3
                elif cmd in ("Q", "q"):
                    x1, y1, x2, y2 = [float(tokens[idx + k]) for k in range(4)]
                    idx += 4
                    if cmd == "q":
                        x1 += cx; y1 += cy; x2 += cx; y2 += cy
                    for s in range(1, 7):
                        u = s / 6.0; iu = 1.0 - u
                        bx = iu**2 * cx + 2 * iu * u * x1 + u**2 * x2
                        by = iu**2 * cy + 2 * iu * u * y1 + u**2 * y2
                        cur.append(_px(bx, by))
                    cx, cy = x2, y2
                else:
                    idx += 1
            except (IndexError, ValueError):
                break
        if cur:
            polys.append(cur)
        valid_polys = [np.array(p, dtype=np.int32) for p in polys if len(p) >= 3]
        if valid_polys:
            cv2.fillPoly(canvas, valid_polys, 0)
    return Image.fromarray(canvas, mode="L")


def _extract_glyph_contours_from_image(
    raw_bytes: bytes, filename: str = "icon.png", threshold: int = 128, invert: bool = False, simplify_eps: float = 1.6
) -> list[list[tuple[int, int]]]:
    import cv2
    import numpy as np
    from PIL import Image

    is_svg = filename.lower().endswith(".svg") or raw_bytes.lstrip()[:200].lower().find(b"<svg") != -1
    if is_svg:
        gray = np.array(_rasterize_simple_svg(raw_bytes, size=512), dtype=np.uint8)
        mask = (gray < max(1, min(254, int(threshold)))).astype(np.uint8) * 255
    else:
        im = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
        max_side = max(im.width, im.height)
        if max_side > 512:
            ratio = 512.0 / max_side
            im = im.resize((max(16, int(im.width * ratio)), max(16, int(im.height * ratio))), Image.LANCZOS)
        arr = np.array(im, dtype=np.uint8)
        alpha = arr[:, :, 3]
        has_alpha = int((alpha < 240).sum()) > (alpha.size * 0.05)
        if has_alpha:
            mask = (alpha >= 64).astype(np.uint8) * 255
        else:
            gray = cv2.cvtColor(arr[:, :, :3], cv2.COLOR_RGB2GRAY)
            mask = (gray < max(1, min(254, int(threshold)))).astype(np.uint8) * 255

    if invert:
        mask = 255 - mask
    mask = cv2.copyMakeBorder(mask, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=0)
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not contours or hierarchy is None:
        return []

    valid_all = [c.reshape(-1, 2) for c in contours if len(c) >= 3]
    if not valid_all:
        return []
    all_pts = np.vstack(valid_all)
    min_x, min_y = float(all_pts[:, 0].min()), float(all_pts[:, 1].min())
    max_x, max_y = float(all_pts[:, 0].max()), float(all_pts[:, 1].max())
    bw, bh = max(1.0, max_x - min_x), max(1.0, max_y - min_y)
    em_box = 840.0
    scale = em_box / max(bw, bh)
    off_x = (1000.0 - bw * scale) * 0.5
    off_y = 20.0 + (em_box - bh * scale) * 0.5

    def _signed_area(pts: list[tuple[int, int]]) -> float:
        a = 0.0
        n = len(pts)
        for i in range(n):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % n]
            a += (x1 * y2 - x2 * y1)
        return a * 0.5

    hier = hierarchy[0]
    out: list[list[tuple[int, int]]] = []
    eps_px = max(0.3, float(simplify_eps))
    for i, cnt in enumerate(contours):
        if abs(cv2.contourArea(cnt)) < 4.0:
            continue
        pts_raw = cv2.approxPolyDP(cnt, eps_px, True).reshape(-1, 2)
        if len(pts_raw) < 3:
            continue
        em_pts: list[tuple[int, int]] = []
        for px, py in pts_raw:
            ex = int(round(off_x + (float(px) - min_x) * scale))
            ey = int(round(off_y + (max_y - float(py)) * scale))
            if not em_pts or em_pts[-1] != (ex, ey):
                em_pts.append((ex, ey))
        if len(em_pts) >= 2 and em_pts[-1] == em_pts[0]:
            em_pts.pop()
        if len(em_pts) < 3:
            continue
        is_hole = int(hier[i][3]) >= 0
        sa = _signed_area(em_pts)
        if (not is_hole and sa > 0) or (is_hole and sa < 0):
            em_pts.reverse()
        out.append(em_pts)
    return out


def _ttf_checksum(data: bytes) -> int:
    pad = (4 - (len(data) % 4)) % 4
    padded = data + b"\x00" * pad
    total = 0
    for i in range(0, len(padded), 4):
        total = (total + struct.unpack(">I", padded[i : i + 4])[0]) & 0xFFFFFFFF
    return total


def _encode_ttf_simple_glyph(contours: list[list[tuple[int, int]]]) -> tuple[bytes, tuple[int, int, int, int]]:
    if not contours:
        return b"", (0, 0, 0, 0)
    all_x = [p[0] for c in contours for p in c]
    all_y = [p[1] for c in contours for p in c]
    xmin, ymin, xmax, ymax = min(all_x), min(all_y), max(all_x), max(all_y)
    end_pts: list[int] = []
    flat_pts: list[tuple[int, int]] = []
    for c in contours:
        flat_pts.extend(c)
        end_pts.append(len(flat_pts) - 1)
    header = struct.pack(">hhhhh", len(contours), xmin, ymin, xmax, ymax)
    end_pts_bytes = struct.pack(f">{len(end_pts)}H", *end_pts)
    flags = bytes([0x01] * len(flat_pts))
    xs, ys = bytearray(), bytearray()
    px = py = 0
    for x, y in flat_pts:
        xs += struct.pack(">h", x - px)
        ys += struct.pack(">h", y - py)
        px, py = x, y
    raw = header + end_pts_bytes + b"\x00\x00" + flags + bytes(xs) + bytes(ys)
    pad = (4 - (len(raw) % 4)) % 4
    return raw + b"\x00" * pad, (xmin, ymin, xmax, ymax)


def _compile_ttf_bytes(font_family: str, glyphs_by_cp: dict[int, list[list[tuple[int, int]]]]) -> bytes:
    units_per_em, ascent, descent = 1000, 880, -120
    notdef = [[(100, 0), (100, 800), (600, 800), (600, 0)], [(160, 60), (540, 60), (540, 740), (160, 740)]]
    sorted_cps = sorted(int(cp) for cp in glyphs_by_cp.keys() if 0x20 <= int(cp) <= 0xFFFF)

    glyf_chunks: list[bytes] = []
    loca_offsets: list[int] = []
    hmtx_entries: list[tuple[int, int]] = []
    cur_off = max_pts = max_contours = 0
    g_xmin, g_ymin, g_xmax, g_ymax = 0, descent, 1000, ascent

    def _add(contours: list[list[tuple[int, int]]], adv: int = 1000) -> None:
        nonlocal cur_off, max_pts, max_contours, g_xmin, g_ymin, g_xmax, g_ymax
        loca_offsets.append(cur_off)
        gb, (x0, y0, x1, y1) = _encode_ttf_simple_glyph(contours)
        glyf_chunks.append(gb)
        cur_off += len(gb)
        hmtx_entries.append((adv, x0))
        max_pts = max(max_pts, sum(len(c) for c in contours))
        max_contours = max(max_contours, len(contours))
        if gb:
            g_xmin, g_ymin = min(g_xmin, x0), min(g_ymin, y0)
            g_xmax, g_ymax = max(g_xmax, x1), max(g_ymax, y1)

    _add(notdef, adv=700)
    cp_to_gid: dict[int, int] = {}
    for idx, cp in enumerate(sorted_cps, start=1):
        _add(glyphs_by_cp[cp], adv=1000)
        cp_to_gid[cp] = idx
    loca_offsets.append(cur_off)

    num_glyphs = len(hmtx_entries)
    glyf_table = b"".join(glyf_chunks)
    loca_table = struct.pack(f">{len(loca_offsets)}I", *loca_offsets)
    hmtx_table = b"".join(struct.pack(">Hh", adv, lsb) for adv, lsb in hmtx_entries)
    maxp_table = struct.pack(">IHHHHHHHHHHHHHH", 0x00010000, num_glyphs, max_pts, max_contours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)
    hhea_table = struct.pack(">IhhhHhhhhhhhhhhhH", 0x00010000, ascent, descent, 0, 1000, g_xmin, 0, g_xmax, 1, 0, 0, 0, 0, 0, 0, 0, num_glyphs)
    mac_epoch = int(time.time()) + 2082844800
    head_table = struct.pack(">IIIIHHQQhhhhHHhhh", 0x00010000, 0x00010000, 0, 0x5F0F3CF5, 0x000B, units_per_em, mac_epoch, mac_epoch, g_xmin, g_ymin, g_xmax, g_ymax, 0, 8, 2, 1, 0)
    first_c = sorted_cps[0] if sorted_cps else 0x0020
    last_c = sorted_cps[-1] if sorted_cps else 0x0020
    os2_table = struct.pack(
        ">HhHHHhhhhhhhhhhh10sIIII4sHHHhhhHHIIhhHHH",
        4, 1000, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0,
        b"\x02\x00\x05\x00\x00\x00\x00\x00\x00\x00", 0, 0, 0, 0, b"GWST",
        0x0040, first_c, last_c, ascent, descent, 0, ascent, abs(descent), 1, 0, 500, 700, 0, 0x0020, 1,
    )

    segments: list[tuple[int, int, int]] = []
    for cp in sorted_cps:
        delta = (cp_to_gid[cp] - cp) & 0xFFFF
        if segments and segments[-1][1] + 1 == cp and segments[-1][2] == delta:
            segments[-1] = (segments[-1][0], cp, delta)
        else:
            segments.append((cp, cp, delta))
    segments.append((0xFFFF, 0xFFFF, 1))
    sc = len(segments)
    es = int(math.floor(math.log2(max(1, sc))))
    sr = 2 * (1 << es)
    fmt4 = (
        struct.pack(">HHHHHHH", 4, 16 + sc * 8, 0, sc * 2, sr, es, sc * 2 - sr)
        + struct.pack(f">{sc}H", *[s[1] for s in segments])
        + b"\x00\x00"
        + struct.pack(f">{sc}H", *[s[0] for s in segments])
        + struct.pack(f">{sc}H", *[s[2] for s in segments])
        + struct.pack(f">{sc}H", *([0] * sc))
    )
    cmap_table = struct.pack(">HH", 0, 2) + struct.pack(">HHIHHI", 0, 3, 20, 3, 1, 20) + fmt4

    fam = font_family.strip() or "GWCustomSymbols"
    ps_name = re.sub(r"[^A-Za-z0-9\-]", "", fam) or "GWCustomSymbols"
    entries = [(0, "GeoWorkspaceStudio Custom Symbol Font"), (1, fam), (2, "Regular"), (3, f"GWST:{fam}:1.0"), (4, fam), (5, "Version 1.0"), (6, ps_name)]
    recs = [(1, 0, 0, nid, txt.encode("ascii", errors="replace")) for nid, txt in entries] + [
        (3, 1, 0x0409, nid, txt.encode("utf-16-be")) for nid, txt in entries
    ]
    recs.sort(key=lambda r: r[:4])
    str_blob, rec_bytes = bytearray(), bytearray()
    for pid, eid, lid, nid, b in recs:
        rec_bytes += struct.pack(">HHHHHH", pid, eid, lid, nid, len(b), len(str_blob))
        str_blob += b
    name_table = struct.pack(">HHH", 0, len(recs), 6 + len(rec_bytes)) + bytes(rec_bytes) + bytes(str_blob)
    post_table = struct.pack(">IIhhIIIII", 0x00030000, 0, -100, 50, 0, 0, 0, 0, 0)

    tables = {
        b"OS/2": os2_table, b"cmap": cmap_table, b"glyf": glyf_table, b"head": head_table,
        b"hhea": hhea_table, b"hmtx": hmtx_table, b"loca": loca_table, b"maxp": maxp_table,
        b"name": name_table, b"post": post_table,
    }
    tags = sorted(tables.keys())
    nt = len(tags)
    es_t = int(math.floor(math.log2(nt)))
    sr_t = 16 * (1 << es_t)
    offset_table = struct.pack(">IHHHH", 0x00010000, nt, sr_t, es_t, nt * 16 - sr_t)
    dir_entries, data_blob = bytearray(), bytearray()
    cur_data_off = 12 + nt * 16
    head_off = 0
    for tag in tags:
        raw_t = tables[tag]
        if tag == b"head":
            head_off = cur_data_off
        dir_entries += struct.pack(">4sIII", tag, _ttf_checksum(raw_t), cur_data_off, len(raw_t))
        data_blob += raw_t + b"\x00" * ((4 - (len(raw_t) % 4)) % 4)
        cur_data_off += len(raw_t) + ((4 - (len(raw_t) % 4)) % 4)

    buf = bytearray(offset_table + dir_entries + data_blob)
    adj = (0xB1B0AFBA - _ttf_checksum(bytes(buf))) & 0xFFFFFFFF
    struct.pack_into(">I", buf, head_off + 8, adj)
    return bytes(buf)


def convert_image_to_font(
    raw_bytes: bytes,
    filename: str = "icon.png",
    font_family: str = "GWCustomSymbols",
    glyph_name: str = "",
    threshold: int = 128,
    invert: bool = False,
    simplify_eps: float = 1.6,
) -> dict[str, Any]:
    if not raw_bytes or len(raw_bytes) > 15 * 1024 * 1024:
        return {"ok": False, "error": "图片为空或超过 15MB 限制"}
    clean_family = re.sub(r"[^A-Za-z0-9_\-\u4e00-\u9fff]", "_", (font_family or "GWCustomSymbols").strip()) or "GWCustomSymbols"
    try:
        contours = _extract_glyph_contours_from_image(
            raw_bytes, filename=filename, threshold=threshold, invert=invert, simplify_eps=simplify_eps
        )
    except Exception as exc:
        return {"ok": False, "error": f"图片轮廓提取失败：{exc}"}
    if not contours:
        return {"ok": False, "error": "未能从图片中提取有效轮廓，请调整二值化阈值或勾选反色"}

    FONTS_DIR.mkdir(parents=True, exist_ok=True)
    ttf_file = f"{clean_family}.ttf"
    meta_path = FONTS_DIR / f"{clean_family}.glyphs.json"
    glyphs_map: dict[int, list[list[tuple[int, int]]]] = {}
    glyph_names: dict[str, str] = {}
    if meta_path.is_file():
        try:
            saved = json.loads(meta_path.read_text(encoding="utf-8"))
            for k, v in (saved.get("glyphs") or {}).items():
                glyphs_map[int(k)] = [[(int(pt[0]), int(pt[1])) for pt in c] for c in v]
            glyph_names = dict(saved.get("names") or {})
        except Exception:
            glyphs_map = {}

    next_cp = 0xE001
    while next_cp in glyphs_map and next_cp < 0xF8FF:
        next_cp += 1
    glyphs_map[next_cp] = contours
    glyph_names[str(next_cp)] = (glyph_name or Path(filename).stem).strip()

    ttf_bytes = _compile_ttf_bytes(clean_family, glyphs_map)
    try:
        from PIL import ImageFont
        tf = ImageFont.truetype(io.BytesIO(ttf_bytes), 48)
        _ = tf.getbbox(chr(next_cp))
    except Exception as exc:
        return {"ok": False, "error": f"生成的 TTF 字体校验失败：{exc}"}

    meta_path.write_text(
        json.dumps(
            {"fontName": clean_family, "updatedAt": time.time(), "names": glyph_names, "glyphs": {str(k): v for k, v in glyphs_map.items()}},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    up = upload_font(ttf_file, ttf_bytes, font_name=clean_family)
    if not up.get("ok"):
        return up
    return {
        "ok": True,
        "fontName": clean_family,
        "fileName": ttf_file,
        "url": f"{up['url']}?v={int(time.time()*1000)}",
        "unicode": next_cp,
        "hex": f"U+{next_cp:04X}",
        "glyphCount": len(glyphs_map),
        "contourCount": len(contours),
        "glyphName": glyph_names[str(next_cp)],
    }
