"""GeoWorkspaceStudio Cartography Export Engine v2 (100% Zero-Dependency Stdlib).

Works inside embedded Python runtimes without Pillow or any third-party packages:
- Multi-page PDF 1.4 writer with exact physical millimeter MediaBox (1 mm = 72 / 25.4 pt)
  embedding DCTDecode JPEG streams (or FlateDecode RGB fallback from PNG) + optional
  true-vector PDF overlay instructions (`vectorOps`) for razor-sharp borders/grids/shapes.
- GeoPDF spatial reference embedding (ISO 32000-1 / Adobe Geospatial `/VP` & `/Measure` dict).
- Automatic Large-Format Tiled Printing PDF (`tiling`: A4/A3 tiles with overlap + crop marks).
- High-DPI PNG export with injected physical pHYs DPI chunk (exact 150/300/600 DPI).
- High-DPI JPEG export with injected JFIF APP0 DPI header.
- Multi-page Baseline RGB TIFF / GeoTIFF export with exact DPI + standard GeoTIFF tags
  (33550 ModelPixelScaleTag, 33922 ModelTiepointTag, 34735 GeoKeyDirectoryTag, EPSG:4326).
- Vector SVG export (UTF-8) & Atlas/Map-Series batch export.
"""

from __future__ import annotations

import base64
import io
import math
import re
import struct
import time
import zlib
from pathlib import Path
from typing import Any

MM_TO_PT = 72.0 / 25.4
PNG_SIG = b"\x89PNG\r\n\x1a\n"
WGS84_WKT = (
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],'
    'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]'
)
TILE_PAPERS_MM = {
    "A4": (210.0, 297.0),
    "A4_L": (297.0, 210.0),
    "A3": (297.0, 420.0),
    "A3_L": (420.0, 297.0),
}


def _decode_data_url(data_url: str) -> bytes:
    if not isinstance(data_url, str) or not data_url:
        raise ValueError("缺少页面图像数据")
    if "," in data_url and data_url.startswith("data:"):
        _, b64 = data_url.split(",", 1)
    else:
        b64 = data_url
    return base64.b64decode(b64)


def _pdf_escape(text: str) -> str:
    return (
        str(text or "")
        .replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
    )


def _parse_rgb_color(color: Any) -> tuple[float, float, float] | None:
    if not color or color in ("transparent", "none"):
        return None
    s = str(color).strip()
    m = re.match(r"^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)", s, re.I)
    if m:
        return (
            max(0.0, min(1.0, float(m.group(1)) / 255.0)),
            max(0.0, min(1.0, float(m.group(2)) / 255.0)),
            max(0.0, min(1.0, float(m.group(3)) / 255.0)),
        )
    if s.startswith("#"):
        h = s[1:]
        if len(h) == 3:
            h = "".join(ch * 2 for ch in h)
        if len(h) >= 6:
            try:
                return (
                    int(h[0:2], 16) / 255.0,
                    int(h[2:4], 16) / 255.0,
                    int(h[4:6], 16) / 255.0,
                )
            except ValueError:
                return None
    return None


def _parse_jpeg_size(data: bytes) -> tuple[int, int]:
    """Extract (width, height) from raw JPEG SOF marker."""
    if len(data) < 4 or data[0:2] != b"\xff\xd8":
        raise ValueError("无效的 JPEG 图像数据")
    i = 2
    n = len(data)
    while i + 4 <= n:
        if data[i] != 0xFF:
            i += 1
            continue
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            continue
        if i + 2 > n:
            break
        seg_len = struct.unpack(">H", data[i : i + 2])[0]
        if seg_len < 2 or i + seg_len > n:
            break
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            if seg_len >= 7:
                h, w = struct.unpack(">HH", data[i + 3 : i + 7])
                return int(w), int(h)
        i += seg_len
    raise ValueError("无法解析 JPEG 尺寸信息")


def _inject_jpeg_dpi(data: bytes, dpi: int) -> bytes:
    """Inject or update JFIF APP0 DPI metadata (units=1 dots/inch)."""
    if len(data) < 4 or data[0:2] != b"\xff\xd8":
        return data
    dpi_u16 = max(1, min(65535, int(dpi)))
    if len(data) >= 20 and data[2:4] == b"\xff\xe0" and data[6:11] == b"JFIF\x00":
        seg_len = struct.unpack(">H", data[4:6])[0]
        if seg_len >= 16 and 4 + seg_len <= len(data):
            patched = bytearray(data)
            patched[13] = 1
            patched[14:16] = struct.pack(">H", dpi_u16)
            patched[16:18] = struct.pack(">H", dpi_u16)
            return bytes(patched)
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + bytes([1, 1, 1]) + struct.pack(">HH", dpi_u16, dpi_u16) + b"\x00\x00"
    return data[:2] + app0 + data[2:]


def _make_png_chunk(chunk_type: bytes, chunk_data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type)
    crc = zlib.crc32(chunk_data, crc) & 0xFFFFFFFF
    return struct.pack(">I", len(chunk_data)) + chunk_type + chunk_data + struct.pack(">I", crc)


def _inject_png_dpi(data: bytes, dpi: int) -> bytes:
    """Inject or replace PNG pHYs chunk with exact pixels-per-meter for dpi."""
    if not data.startswith(PNG_SIG):
        return data
    ppm = max(1, int(round(dpi / 0.0254)))
    phys_chunk = _make_png_chunk(b"pHYs", struct.pack(">IIB", ppm, ppm, 1))
    out = bytearray(PNG_SIG)
    pos = 8
    n = len(data)
    inserted = False
    while pos + 12 <= n:
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        end = pos + 12 + length
        if end > n:
            out.extend(data[pos:])
            break
        if ctype == b"pHYs":
            if not inserted:
                out.extend(phys_chunk)
                inserted = True
        else:
            out.extend(data[pos:end])
            if ctype == b"IHDR" and not inserted:
                out.extend(phys_chunk)
                inserted = True
        pos = end
    return bytes(out)


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _decode_png_rgb(data: bytes) -> tuple[int, int, bytes]:
    """Pure-Python PNG decoder returning (width, height, raw_rgb_bytes) with white alpha compositing."""
    if not data.startswith(PNG_SIG):
        raise ValueError("无效的 PNG 图像数据")
    pos = 8
    n = len(data)
    w = h = bit_depth = color_type = interlace = 0
    idat_parts: list[bytes] = []
    while pos + 12 <= n:
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        cdata = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            w, h, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", cdata)
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break
    if bit_depth != 8 or interlace != 0 or color_type not in (2, 6):
        raise ValueError(f"不支持的 PNG 格式 (depth={bit_depth}, color={color_type}, interlace={interlace})")
    bpp = 3 if color_type == 2 else 4
    stride = w * bpp
    raw = zlib.decompress(b"".join(idat_parts))
    rgb = bytearray(w * h * 3)
    prev = bytearray(stride)
    cur = bytearray(stride)
    src = 0
    dst = 0
    for _ in range(h):
        ftype = raw[src]
        src += 1
        row = raw[src : src + stride]
        src += stride
        if ftype == 0:
            cur[:] = row
        elif ftype == 1:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (row[i] + left) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                cur[i] = (row[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (row[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                up = prev[i]
                up_left = prev[i - bpp] if i >= bpp else 0
                cur[i] = (row[i] + _paeth(left, up, up_left)) & 0xFF
        else:
            raise ValueError(f"未知 PNG 滤镜类型: {ftype}")
        if bpp == 3:
            rgb[dst : dst + stride] = cur
            dst += stride
        else:
            for x in range(0, stride, 4):
                a = cur[x + 3]
                if a == 255:
                    rgb[dst] = cur[x]
                    rgb[dst + 1] = cur[x + 1]
                    rgb[dst + 2] = cur[x + 2]
                elif a == 0:
                    rgb[dst] = 255
                    rgb[dst + 1] = 255
                    rgb[dst + 2] = 255
                else:
                    inv = 255 - a
                    rgb[dst] = (cur[x] * a + 255 * inv) // 255
                    rgb[dst + 1] = (cur[x + 1] * a + 255 * inv) // 255
                    rgb[dst + 2] = (cur[x + 2] * a + 255 * inv) // 255
                dst += 3
        prev, cur = cur, prev
    return w, h, bytes(rgb)


def _valid_geo_bounds(gb: Any) -> dict[str, Any] | None:
    if not isinstance(gb, dict):
        return None
    try:
        min_x = float(gb["minX"])
        min_y = float(gb["minY"])
        max_x = float(gb["maxX"])
        max_y = float(gb["maxY"])
    except (KeyError, TypeError, ValueError):
        return None
    if not (math.isfinite(min_x) and math.isfinite(min_y) and math.isfinite(max_x) and math.isfinite(max_y)):
        return None
    if max_x <= min_x or max_y <= min_y:
        return None
    return {
        "minX": min_x,
        "minY": min_y,
        "maxX": max_x,
        "maxY": max_y,
        "frameMm": gb.get("frameMm") if isinstance(gb.get("frameMm"), dict) else None,
        "pageMm": gb.get("pageMm") if isinstance(gb.get("pageMm"), dict) else None,
    }


def _build_multipage_tiff(
    pages_rgb: list[tuple[int, int, bytes]],
    dpi: int,
    geo_list: list[dict[str, Any] | None] | None = None,
) -> bytes:
    """Pure-Python Baseline Uncompressed Multi-Page RGB TIFF / GeoTIFF writer."""
    out = bytearray()
    out.extend(b"II")
    out.extend(struct.pack("<HI", 42, 0))
    prev_next_ifd_pos = 4

    for idx, (w, h, rgb_bytes) in enumerate(pages_rgb):
        while len(out) % 4 != 0:
            out.append(0)
        strip_offset = len(out)
        out.extend(rgb_bytes)
        strip_byte_count = len(rgb_bytes)

        while len(out) % 4 != 0:
            out.append(0)
        bps_offset = len(out)
        out.extend(struct.pack("<HHH", 8, 8, 8))
        xres_offset = len(out)
        out.extend(struct.pack("<II", int(dpi), 1))
        yres_offset = len(out)
        out.extend(struct.pack("<II", int(dpi), 1))

        entries: list[tuple[int, int, int, int]] = [
            (256, 4, 1, w),
            (257, 4, 1, h),
            (258, 3, 3, bps_offset),
            (259, 3, 1, 1),
            (262, 3, 1, 2),
            (273, 4, 1, strip_offset),
            (277, 3, 1, 3),
            (278, 4, 1, h),
            (279, 4, 1, strip_byte_count),
            (282, 5, 1, xres_offset),
            (283, 5, 1, yres_offset),
            (296, 3, 1, 2),
        ]

        gb = _valid_geo_bounds(geo_list[idx]) if geo_list and idx < len(geo_list) else None
        if gb and w > 0 and h > 0:
            # Map frame pixel rectangle inside full page (or full page if frameMm absent)
            fx, fy, fw, fh = 0.0, 0.0, float(w), float(h)
            if gb["frameMm"] and gb["pageMm"]:
                pw = max(1.0, float(gb["pageMm"].get("w") or 297.0))
                ph = max(1.0, float(gb["pageMm"].get("h") or 210.0))
                fx = float(gb["frameMm"].get("x") or 0.0) / pw * w
                fy = float(gb["frameMm"].get("y") or 0.0) / ph * h
                fw = max(1.0, float(gb["frameMm"].get("w") or pw) / pw * w)
                fh = max(1.0, float(gb["frameMm"].get("h") or ph) / ph * h)
            scale_x = (gb["maxX"] - gb["minX"]) / fw
            scale_y = (gb["maxY"] - gb["minY"]) / fh
            while len(out) % 8 != 0:
                out.append(0)
            scale_offset = len(out)
            out.extend(struct.pack("<3d", scale_x, scale_y, 0.0))
            tie_offset = len(out)
            out.extend(struct.pack("<6d", fx, fy, 0.0, gb["minX"], gb["maxY"], 0.0))
            # GeoKeyDirectoryTag (34735): header + 3 keys (WGS84 Geographic EPSG:4326)
            geo_keys = [
                1, 1, 0, 3,        # KeyDirectoryVersion=1, KeyRevision=1, Minor=0, NumberOfKeys=3
                1024, 0, 1, 2,     # GTModelTypeGeoKey = ModelTypeGeographic (2)
                1025, 0, 1, 1,     # GTRasterTypeGeoKey = RasterPixelIsArea (1)
                2048, 0, 1, 4326,  # GeographicTypeGeoKey = GCS_WGS_84 (4326)
            ]
            geokey_offset = len(out)
            out.extend(struct.pack(f"<{len(geo_keys)}H", *geo_keys))
            entries.extend([
                (33550, 12, 3, scale_offset),   # ModelPixelScaleTag (DOUBLE)
                (33922, 12, 6, tie_offset),     # ModelTiepointTag (DOUBLE)
                (34735, 3, len(geo_keys), geokey_offset),  # GeoKeyDirectoryTag (SHORT)
            ])

        entries.sort(key=lambda e: e[0])
        while len(out) % 4 != 0:
            out.append(0)
        ifd_offset = len(out)
        struct.pack_into("<I", out, prev_next_ifd_pos, ifd_offset)
        out.extend(struct.pack("<H", len(entries)))
        for tag, typ, cnt, val in entries:
            out.extend(struct.pack("<HHII", tag, typ, cnt, val))
        prev_next_ifd_pos = len(out)
        out.extend(struct.pack("<I", 0))

    return bytes(out)


def _render_vector_ops_pdf(ops: list[dict[str, Any]], page_h_pt: float) -> bytes:
    """Translate lightweight vectorOps (mm coordinates, top-left origin) to native PDF vector commands."""
    if not isinstance(ops, list) or not ops:
        return b""
    cmds: list[str] = ["q"]
    for op in ops[:8000]:
        if not isinstance(op, dict):
            continue
        kind = str(op.get("type") or "")
        stroke = _parse_rgb_color(op.get("stroke"))
        fill = _parse_rgb_color(op.get("fill"))
        sw_pt = max(0.15, float(op.get("strokeWidth") or 0.3) * MM_TO_PT)
        dash = op.get("dash")

        cmds.append("q")
        if stroke:
            cmds.append(f"{stroke[0]:.4f} {stroke[1]:.4f} {stroke[2]:.4f} RG")
            cmds.append(f"{sw_pt:.3f} w")
        if fill:
            cmds.append(f"{fill[0]:.4f} {fill[1]:.4f} {fill[2]:.4f} rg")
        if isinstance(dash, list) and dash:
            d_str = " ".join(f"{max(0.5, float(v) * MM_TO_PT):.2f}" for v in dash[:4])
            cmds.append(f"[{d_str}] 0 d")

        if kind == "rect":
            x = float(op.get("x") or 0) * MM_TO_PT
            y_top = float(op.get("y") or 0) * MM_TO_PT
            w = float(op.get("w") or 0) * MM_TO_PT
            h = float(op.get("h") or 0) * MM_TO_PT
            y = page_h_pt - y_top - h
            paint = "B" if (fill and stroke) else ("f" if fill else ("S" if stroke else ""))
            if paint and w > 0 and h > 0:
                cmds.append(f"{x:.3f} {y:.3f} {w:.3f} {h:.3f} re {paint}")
        elif kind == "line":
            x1 = float(op.get("x1") or 0) * MM_TO_PT
            y1 = page_h_pt - float(op.get("y1") or 0) * MM_TO_PT
            x2 = float(op.get("x2") or 0) * MM_TO_PT
            y2 = page_h_pt - float(op.get("y2") or 0) * MM_TO_PT
            if stroke:
                cmds.append(f"{x1:.3f} {y1:.3f} m {x2:.3f} {y2:.3f} l S")
        elif kind in ("polyline", "polygon"):
            pts = op.get("points") or []
            if isinstance(pts, list) and len(pts) >= 2:
                parts = []
                for pi, pt in enumerate(pts):
                    px = float(pt[0]) * MM_TO_PT
                    py = page_h_pt - float(pt[1]) * MM_TO_PT
                    parts.append(f"{px:.3f} {py:.3f} {'m' if pi == 0 else 'l'}")
                if kind == "polygon":
                    parts.append("h")
                    paint = "B" if (fill and stroke) else ("f" if fill else ("S" if stroke else ""))
                else:
                    paint = "S" if stroke else ""
                if paint:
                    cmds.append(" ".join(parts) + " " + paint)
        elif kind == "ellipse":
            cx = float(op.get("cx") or 0) * MM_TO_PT
            cy = page_h_pt - float(op.get("cy") or 0) * MM_TO_PT
            rx = float(op.get("rx") or 0) * MM_TO_PT
            ry = float(op.get("ry") or 0) * MM_TO_PT
            k = 0.5522847498
            kx, ky = rx * k, ry * k
            paint = "B" if (fill and stroke) else ("f" if fill else ("S" if stroke else ""))
            if paint and rx > 0 and ry > 0:
                cmds.append(
                    f"{cx + rx:.3f} {cy:.3f} m "
                    f"{cx + rx:.3f} {cy + ky:.3f} {cx + kx:.3f} {cy + ry:.3f} {cx:.3f} {cy + ry:.3f} c "
                    f"{cx - kx:.3f} {cy + ry:.3f} {cx - rx:.3f} {cy + ky:.3f} {cx - rx:.3f} {cy:.3f} c "
                    f"{cx - rx:.3f} {cy - ky:.3f} {cx - kx:.3f} {cy - ry:.3f} {cx:.3f} {cy - ry:.3f} c "
                    f"{cx + kx:.3f} {cy - ry:.3f} {cx + rx:.3f} {cy - ky:.3f} {cx + rx:.3f} {cy:.3f} c h {paint}"
                )
        cmds.append("Q")
    cmds.append("Q\n")
    return ("\n".join(cmds)).encode("ascii")


def _build_geopdf_vp(gb: dict[str, Any], w_mm: float, h_mm: float, add_obj) -> int:
    """Create ISO 32000-1 / Adobe Geospatial PDF /Measure + /VP dictionary for a page."""
    fm = gb.get("frameMm") or {"x": 0, "y": 0, "w": w_mm, "h": h_mm}
    x1 = float(fm.get("x") or 0) * MM_TO_PT
    y_top = float(fm.get("y") or 0) * MM_TO_PT
    fw = max(1.0, float(fm.get("w") or w_mm)) * MM_TO_PT
    fh = max(1.0, float(fm.get("h") or h_mm)) * MM_TO_PT
    y1 = (h_mm * MM_TO_PT) - y_top - fh
    x2 = x1 + fw
    y2 = y1 + fh

    gcs_id = add_obj(
        f"<< /Type /GEOGCS /EPSG 4326 /WKT ({_pdf_escape(WGS84_WKT)}) >>".encode("ascii")
    )
    # GPTS order matches LPTS: BL(0,0), TL(0,1), TR(1,1), BR(1,0) in (lat, lon) pairs
    gpts = (
        f"{gb['minY']:.8f} {gb['minX']:.8f} "
        f"{gb['maxY']:.8f} {gb['minX']:.8f} "
        f"{gb['maxY']:.8f} {gb['maxX']:.8f} "
        f"{gb['minY']:.8f} {gb['maxX']:.8f}"
    )
    measure_id = add_obj(
        (
            f"<< /Type /Measure /Subtype /GEO "
            f"/Bounds [0 0 0 1 1 1 1 0] "
            f"/LPTS [0 0 0 1 1 1 1 0] "
            f"/GPTS [{gpts}] "
            f"/GCS {gcs_id} 0 R >>"
        ).encode("ascii")
    )
    vp_id = add_obj(
        (
            f"[ << /Type /Viewport /Name (MapFrame) "
            f"/BBox [{x1:.4f} {y1:.4f} {x2:.4f} {y2:.4f}] "
            f"/Measure {measure_id} 0 R >> ]"
        ).encode("ascii")
    )
    return vp_id


def build_multipage_pdf(
    pages: list[dict[str, Any]],
    title: str = "GeoWorkspaceStudio Layout",
    georeferenced: bool = False,
    vector_overlay: bool = False,
    tiling: dict[str, Any] | None = None,
) -> bytes:
    """Build a standards-compliant multi-page PDF 1.4 with optional Vector Overlay, GeoPDF, and Tiling."""
    if not pages:
        raise ValueError("没有可导出的页面")

    objects: list[bytes] = []

    def add_obj(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    catalog_id = add_obj(b"")
    pages_id = add_obj(b"")
    page_ids: list[int] = []

    tile_cfg = tiling if isinstance(tiling, dict) and tiling.get("enabled") else None

    for idx, p in enumerate(pages):
        w_mm = max(10.0, float(p.get("width_mm") or 297.0))
        h_mm = max(10.0, float(p.get("height_mm") or 210.0))
        w_pt = w_mm * MM_TO_PT
        h_pt = h_mm * MM_TO_PT

        jpg_url = p.get("jpegDataUrl") or ""
        img_url = p.get("imageDataUrl") or ""
        raw_jpg = _decode_data_url(jpg_url) if jpg_url else b""
        if not raw_jpg and img_url:
            raw_cand = _decode_data_url(img_url)
            if raw_cand.startswith(b"\xff\xd8"):
                raw_jpg = raw_cand

        img_name = f"/Im{idx + 1}"
        if raw_jpg:
            px_w, px_h = _parse_jpeg_size(raw_jpg)
            img_header = (
                f"<< /Type /XObject /Subtype /Image /Width {px_w} /Height {px_h} "
                f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode "
                f"/Length {len(raw_jpg)} >>\nstream\n"
            ).encode("ascii")
            img_obj_id = add_obj(img_header + raw_jpg + b"\nendstream")
        else:
            raw_png = _decode_data_url(img_url)
            px_w, px_h, rgb_bytes = _decode_png_rgb(raw_png)
            zdata = zlib.compress(rgb_bytes, level=6)
            img_header = (
                f"<< /Type /XObject /Subtype /Image /Width {px_w} /Height {px_h} "
                f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode "
                f"/Length {len(zdata)} >>\nstream\n"
            ).encode("ascii")
            img_obj_id = add_obj(img_header + zdata + b"\nendstream")

        vec_bytes = _render_vector_ops_pdf(p.get("vectorOps") or [], h_pt) if vector_overlay else b""
        base_draw = f"q\n{w_pt:.4f} 0 0 {h_pt:.4f} 0 0 cm\n{img_name} Do\nQ\n".encode("ascii") + vec_bytes

        if tile_cfg:
            tile_key = str(tile_cfg.get("tilePaper") or "A4_L").upper()
            tw_mm, th_mm = TILE_PAPERS_MM.get(tile_key, (297.0, 210.0))
            overlap_mm = max(0.0, min(40.0, float(tile_cfg.get("overlapMm") or 10.0)))
            margin_mm = 8.0
            crop_marks = bool(tile_cfg.get("cropMarks", True))
            printable_w = max(20.0, tw_mm - 2 * margin_mm)
            printable_h = max(20.0, th_mm - 2 * margin_mm)
            step_x = max(10.0, printable_w - overlap_mm)
            step_y = max(10.0, printable_h - overlap_mm)
            cols = max(1, int(math.ceil(max(0.0, w_mm - overlap_mm) / step_x)))
            rows = max(1, int(math.ceil(max(0.0, h_mm - overlap_mm) / step_y)))
            tw_pt = tw_mm * MM_TO_PT
            th_pt = th_mm * MM_TO_PT
            m_pt = margin_mm * MM_TO_PT
            pw_pt = printable_w * MM_TO_PT
            ph_pt = printable_h * MM_TO_PT

            for r in range(rows):
                for c in range(cols):
                    ox_mm = c * step_x
                    oy_mm = r * step_y
                    # Shift full page so (ox_mm, oy_mm) top-left aligns with (margin_mm, margin_mm) top-left of tile
                    tx_pt = m_pt - ox_mm * MM_TO_PT
                    ty_pt = (th_pt - m_pt) - (h_pt - oy_mm * MM_TO_PT)
                    crop_cmds = ""
                    if crop_marks:
                        cl = 5.0 * MM_TO_PT
                        # 4 corner crop marks around printable box [m_pt, m_pt, pw_pt, ph_pt]
                        xL, xR = m_pt, m_pt + pw_pt
                        yB, yT = m_pt, m_pt + ph_pt
                        crop_cmds = (
                            f"q 0.35 w 0.2 0.2 0.2 RG "
                            f"{xL - cl:.2f} {yB:.2f} m {xL:.2f} {yB:.2f} l S "
                            f"{xL:.2f} {yB - cl:.2f} m {xL:.2f} {yB:.2f} l S "
                            f"{xR:.2f} {yB:.2f} m {xR + cl:.2f} {yB:.2f} l S "
                            f"{xR:.2f} {yB - cl:.2f} m {xR:.2f} {yB:.2f} l S "
                            f"{xL - cl:.2f} {yT:.2f} m {xL:.2f} {yT:.2f} l S "
                            f"{xL:.2f} {yT:.2f} m {xL:.2f} {yT + cl:.2f} l S "
                            f"{xR:.2f} {yT:.2f} m {xR + cl:.2f} {yT:.2f} l S "
                            f"{xR:.2f} {yT:.2f} m {xR:.2f} {yT + cl:.2f} l S Q\n"
                        )
                    tile_stream = (
                        f"q\n{m_pt:.3f} {m_pt:.3f} {pw_pt:.3f} {ph_pt:.3f} re W n\n"
                        f"1 0 0 1 {tx_pt:.4f} {ty_pt:.4f} cm\n"
                    ).encode("ascii") + base_draw + b"Q\n" + crop_cmds.encode("ascii")

                    content_obj_id = add_obj(
                        f"<< /Length {len(tile_stream)} >>\nstream\n".encode("ascii")
                        + tile_stream
                        + b"endstream"
                    )
                    page_dict = (
                        f"<< /Type /Page /Parent {pages_id} 0 R "
                        f"/MediaBox [0 0 {tw_pt:.4f} {th_pt:.4f}] "
                        f"/Resources << /XObject << {img_name} {img_obj_id} 0 R >> >> "
                        f"/Contents {content_obj_id} 0 R >>"
                    ).encode("ascii")
                    page_ids.append(add_obj(page_dict))
        else:
            content_obj_id = add_obj(
                f"<< /Length {len(base_draw)} >>\nstream\n".encode("ascii")
                + base_draw
                + b"endstream"
            )
            vp_entry = ""
            if georeferenced:
                gb = _valid_geo_bounds(p.get("geoBounds"))
                if gb:
                    vp_id = _build_geopdf_vp(gb, w_mm, h_mm, add_obj)
                    vp_entry = f" /VP {vp_id} 0 R"

            page_dict = (
                f"<< /Type /Page /Parent {pages_id} 0 R "
                f"/MediaBox [0 0 {w_pt:.4f} {h_pt:.4f}]"
                f"{vp_entry} "
                f"/Resources << /XObject << {img_name} {img_obj_id} 0 R >> >> "
                f"/Contents {content_obj_id} 0 R >>"
            ).encode("ascii")
            page_ids.append(add_obj(page_dict))

    kids_str = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[pages_id - 1] = (
        f"<< /Type /Pages /Kids [{kids_str}] /Count {len(page_ids)} >>"
    ).encode("ascii")
    objects[catalog_id - 1] = (
        f"<< /Type /Catalog /Pages {pages_id} 0 R >>"
    ).encode("ascii")

    info_id = add_obj(
        (
            f"<< /Title ({_pdf_escape(title)}) "
            f"/Creator (GeoWorkspaceStudio) "
            f"/Producer (GeoWorkspaceStudio Layout Export Engine v2) >>"
        ).encode("utf-8", errors="replace")
    )

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = [0]
    for i, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode("ascii"))
        out.write(body)
        out.write(b"\nendobj\n")

    xref_pos = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    out.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.write(f"{off:010d} 00000 n \n".encode("ascii"))

    out.write(
        (
            f"trailer\n<< /Size {len(objects) + 1} /Root {catalog_id} 0 R "
            f"/Info {info_id} 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n"
        ).encode("ascii")
    )
    return out.getvalue()


def _sanitize_stem(name: str) -> str:
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name or "layout").strip())
    return s or "layout"


def export_layout(payload: dict[str, Any], default_output_dir: str | Path) -> dict[str, Any]:
    fmt = str(payload.get("format") or "pdf").strip().lower().lstrip(".")
    if fmt == "jpeg":
        fmt = "jpg"
    if fmt == "tif":
        fmt = "tiff"
    if fmt not in ("pdf", "png", "jpg", "tiff", "svg"):
        raise ValueError(f"不支持的导出格式：{fmt}")

    dpi = max(72, min(1200, int(payload.get("dpi") or 300)))
    layout_name = str(payload.get("layoutName") or "布局导出").strip()
    pages = payload.get("pages") or []
    if not isinstance(pages, list) or not pages:
        raise ValueError("没有可导出的页面数据")

    atlas_mode = bool(payload.get("atlasMode"))
    georeferenced = bool(payload.get("georeferenced"))
    vector_overlay = bool(payload.get("vectorOverlay", True))
    tiling = payload.get("tiling") if isinstance(payload.get("tiling"), dict) else None
    save_path_raw = str(payload.get("savePath") or "").strip()
    out_dir = Path(default_output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")

    if save_path_raw:
        target = Path(save_path_raw)
        if fmt in ("pdf", "tiff") or not atlas_mode:
            if target.suffix.lower().lstrip(".") != fmt:
                target = target.with_suffix(f".{fmt}")
            target.parent.mkdir(parents=True, exist_ok=True)
            atlas_dir = target.parent / target.stem
        else:
            atlas_dir = target.with_suffix("") if target.suffix else target
            atlas_dir.mkdir(parents=True, exist_ok=True)
            target = atlas_dir / f"{_sanitize_stem(layout_name)}.{fmt}"
    else:
        suffix_tag = "_地图册" if atlas_mode else ("_拼页" if (tiling and tiling.get("enabled")) else "")
        target = out_dir / f"{_sanitize_stem(layout_name)}{suffix_tag}_{stamp}.{fmt}"
        atlas_dir = out_dir / f"{_sanitize_stem(layout_name)}_地图册_{stamp}"
        if atlas_mode and fmt in ("png", "jpg", "svg"):
            atlas_dir.mkdir(parents=True, exist_ok=True)

    def _atlas_page_path(idx: int, p: dict[str, Any], ext: str) -> Path:
        if atlas_mode and fmt in ("png", "jpg", "svg"):
            atlas_dir.mkdir(parents=True, exist_ok=True)
            custom = str(p.get("fileStem") or "").strip()
            if custom:
                stem = _sanitize_stem(custom)[:80]
                return atlas_dir / f"{stem}.{ext}"
            stem = _sanitize_stem(str(p.get("name") or f"第{idx}页"))[:64]
            return atlas_dir / f"{idx:03d}_{stem}.{ext}"
        return target if len(pages) == 1 else target.with_name(f"{target.stem}_p{idx}.{ext}")

    written_files: list[str] = []
    total_bytes = 0

    if fmt == "pdf":
        pdf_bytes = build_multipage_pdf(
            pages,
            title=layout_name,
            georeferenced=georeferenced,
            vector_overlay=vector_overlay,
            tiling=tiling,
        )
        target.write_bytes(pdf_bytes)
        written_files.append(str(target))
        total_bytes = len(pdf_bytes)
    elif fmt == "svg":
        for idx, p in enumerate(pages, start=1):
            svg_text = str(p.get("svg") or "")
            if not svg_text:
                if len(pages) == 1:
                    raise ValueError("缺少 SVG 矢量内容")
                continue
            p_path = _atlas_page_path(idx, p, "svg")
            b = svg_text.encode("utf-8")
            p_path.write_bytes(b)
            written_files.append(str(p_path))
            total_bytes += len(b)
    elif fmt == "png":
        for idx, p in enumerate(pages, start=1):
            raw_png = _decode_data_url(p.get("imageDataUrl") or "")
            out_bytes = _inject_png_dpi(raw_png, dpi)
            out_path = _atlas_page_path(idx, p, "png")
            out_path.write_bytes(out_bytes)
            written_files.append(str(out_path))
            total_bytes += len(out_bytes)
    elif fmt == "jpg":
        for idx, p in enumerate(pages, start=1):
            raw_jpg = _decode_data_url(p.get("jpegDataUrl") or p.get("imageDataUrl") or "")
            out_bytes = _inject_jpeg_dpi(raw_jpg, dpi)
            out_path = _atlas_page_path(idx, p, "jpg")
            out_path.write_bytes(out_bytes)
            written_files.append(str(out_path))
            total_bytes += len(out_bytes)
    elif fmt == "tiff":
        pages_rgb = [_decode_png_rgb(_decode_data_url(p.get("imageDataUrl") or "")) for p in pages]
        geo_list = [p.get("geoBounds") for p in pages] if georeferenced else None
        tiff_bytes = _build_multipage_tiff(pages_rgb, dpi, geo_list=geo_list)
        target.write_bytes(tiff_bytes)
        written_files.append(str(target))
        total_bytes = len(tiff_bytes)

    return {
        "ok": True,
        "format": fmt,
        "dpi": dpi,
        "pageCount": len(pages),
        "georeferenced": georeferenced,
        "vectorOverlay": vector_overlay,
        "tiled": bool(tiling and tiling.get("enabled")),
        "files": written_files,
        "primaryFile": str(atlas_dir) if (atlas_mode and fmt in ("png", "jpg", "svg")) else (written_files[0] if written_files else ""),
        "bytes": total_bytes,
    }


def extract_raw_vector_features(
    source_path: str,
    source_layer: str = "",
    bounds: list[float] | tuple[float, ...] | None = None,
    field: str = "",
    max_features: int = 120000,
) -> dict[str, Any]:
    """Extract UNSIMPLIFIED original vector geometries in EPSG:3857 clipped to WGS84 bounds
    directly via local GDAL ogr2ogr for true high-DPI (300/600 DPI) cartographic export."""
    import json
    import subprocess
    import gdal_bridge

    src = str(source_path or "").strip()
    if not src:
        raise ValueError("缺少数据源路径")
    if not gdal_bridge.available():
        raise ValueError("本机 GDAL 引擎不可用")
    if not isinstance(bounds, (list, tuple)) or len(bounds) != 4:
        raise ValueError("缺少有效的地图框地理范围 bounds")
    west, south, east, north = [float(v) for v in bounds]
    if not (math.isfinite(west) and math.isfinite(south) and math.isfinite(east) and math.isfinite(north)):
        raise ValueError("地图框地理范围包含无效数值")
    if east <= west or north <= south:
        raise ValueError("地图框地理范围无效")

    # Small margin (~1%) so polygons straddling the map frame border are never clipped prematurely
    pad_x = max(1e-5, (east - west) * 0.015)
    pad_y = max(1e-5, (north - south) * 0.015)
    args = [
        str(gdal_bridge.GDAL_BIN / "ogr2ogr.exe"),
        "-f", "GeoJSONSeq",
        "/vsistdout/",
        src,
    ]
    lyr = str(source_layer or "").strip()
    if lyr:
        args.append(lyr)
    args.extend([
        "-spat",
        f"{west - pad_x:.8f}",
        f"{south - pad_y:.8f}",
        f"{east + pad_x:.8f}",
        f"{north + pad_y:.8f}",
        "-spat_srs", "EPSG:4326",
        "-t_srs", "EPSG:4326",
        "-lco", "COORDINATE_PRECISION=7",
    ])
    fld = str(field or "").strip()
    extra_fields = []
    if isinstance(field, (list, tuple)):
        extra_fields = [str(x).strip() for x in field if str(x).strip()]
        fld = extra_fields[0] if extra_fields else ""
    elif "," in fld:
        extra_fields = [x.strip() for x in fld.split(",") if x.strip()]
        fld = extra_fields[0] if extra_fields else ""
    if extra_fields:
        args.extend(["-select", ",".join(extra_fields)])
    elif fld:
        args.extend(["-select", fld])
    else:
        args.extend(["-select", ""])

    MERC_MAX = 20037508.342789244
    DEG_TO_RAD = math.pi / 180.0
    LNG_SCALE = MERC_MAX / 180.0
    LAT_SCALE = MERC_MAX / math.pi

    def _to_merc_pt(pt: Any) -> list[float]:
        lng = float(pt[0])
        lat = max(-85.05112878, min(85.05112878, float(pt[1])))
        return [
            round(lng * LNG_SCALE, 2),
            round(math.log(math.tan(math.pi * 0.25 + lat * DEG_TO_RAD * 0.5)) * LAT_SCALE, 2),
        ]

    def _to_merc_geom(g: dict[str, Any]) -> dict[str, Any] | None:
        gt = g.get("type")
        c = g.get("coordinates")
        if not gt or c is None:
            return None
        if gt == "Polygon":
            return {"type": gt, "coordinates": [[_to_merc_pt(p) for p in ring] for ring in c]}
        if gt == "MultiPolygon":
            return {"type": gt, "coordinates": [[[_to_merc_pt(p) for p in ring] for ring in poly] for poly in c]}
        if gt == "LineString":
            return {"type": gt, "coordinates": [_to_merc_pt(p) for p in c]}
        if gt == "MultiLineString":
            return {"type": gt, "coordinates": [[_to_merc_pt(p) for p in line] for line in c]}
        if gt == "Point":
            return {"type": gt, "coordinates": _to_merc_pt(c)}
        if gt == "MultiPoint":
            return {"type": gt, "coordinates": [_to_merc_pt(p) for p in c]}
        return None

    proc = subprocess.Popen(
        args,
        env=gdal_bridge.environment(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    features: list[dict[str, Any]] = []
    truncated = False
    cap = max(1000, min(250000, int(max_features or 120000)))
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith(b""):
                line = line[1:].strip()
            if not line:
                continue
            try:
                feat = json.loads(line.decode("utf-8", errors="ignore"))
            except Exception:
                continue
            geom = feat.get("geometry")
            if not geom or not geom.get("type"):
                continue
            props = feat.get("properties") or {}
            val = ""
            if fld:
                raw_v = props.get(fld)
                if raw_v is None:
                    # Case-insensitive fallback
                    fld_cf = fld.casefold()
                    for k, v in props.items():
                        if str(k).casefold() == fld_cf:
                            raw_v = v
                            break
                if raw_v is not None:
                    val = str(raw_v)
            merc_geom = _to_merc_geom(geom)
            if not merc_geom:
                continue
            if extra_fields:
                features.append({"v": val, "p": props, "g": merc_geom})
            else:
                features.append({"v": val, "g": merc_geom})
            if len(features) >= cap:
                truncated = True
                proc.terminate()
                break
        _, err_bytes = proc.communicate(timeout=30)
        if not truncated and proc.returncode not in (0, None):
            err_msg = (err_bytes or b"").decode("utf-8", errors="ignore").strip()
            raise ValueError(f"原始矢量提取失败: {err_msg[:260]}")
    finally:
        if proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass
    return {
        "ok": True,
        "count": len(features),
        "truncated": truncated,
        "crs": "EPSG:3857",
        "features": features,
    }


def get_visible_legend_values(
    source_path: str,
    source_layer: str,
    bounds_wgs84: list[float],
    field: str,
    max_scan: int = 80000,
) -> dict[str, Any]:
    """Return distinct attribute values (and counts) intersecting a MapFrame's WGS84 bbox."""
    import json
    import subprocess
    import gdal_bridge

    src = str(source_path or "").strip()
    fld = str(field or "").strip()
    if not src or not Path(src).exists():
        raise ValueError("矢量数据源路径不存在")
    if not fld:
        raise ValueError("缺少分类字段名")
    if not isinstance(bounds_wgs84, (list, tuple)) or len(bounds_wgs84) != 4:
        raise ValueError("无效的地图框范围")
    west, south, east, north = [float(x) for x in bounds_wgs84]
    ogr2ogr = gdal_bridge.GDAL_BIN / "ogr2ogr.exe"
    if not ogr2ogr or not Path(ogr2ogr).exists():
        raise ValueError("未找到内置 GDAL ogr2ogr 工具")

    args = [
        str(ogr2ogr),
        "-f", "GeoJSONSeq",
        "/vsistdout/",
        src,
    ]
    lyr = str(source_layer or "").strip()
    if lyr:
        args.append(lyr)
    args.extend([
        "-spat", f"{west:.8f}", f"{south:.8f}", f"{east:.8f}", f"{north:.8f}",
        "-spat_srs", "EPSG:4326",
        "-select", fld,
        "-nlt", "NONE",
    ])
    proc = subprocess.Popen(
        args,
        env=gdal_bridge.environment(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    counts: dict[str, int] = {}
    scanned = 0
    cap = max(1000, min(250000, int(max_scan or 80000)))
    fld_cf = fld.casefold()
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith(b"\x1e"):
                line = line[1:].strip()
            if not line:
                continue
            try:
                feat = json.loads(line.decode("utf-8", errors="ignore"))
            except Exception:
                continue
            props = feat.get("properties") or {}
            raw_v = props.get(fld)
            if raw_v is None:
                for k, v in props.items():
                    if str(k).casefold() == fld_cf:
                        raw_v = v
                        break
            if raw_v is not None:
                sv = str(raw_v).strip()
                if sv:
                    counts[sv] = counts.get(sv, 0) + 1
            scanned += 1
            if scanned >= cap:
                proc.terminate()
                break
        proc.communicate(timeout=20)
    finally:
        if proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return {
        "ok": True,
        "field": fld,
        "scanned": scanned,
        "values": [k for k, _ in ordered],
        "counts": dict(ordered),
    }
