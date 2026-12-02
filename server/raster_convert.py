"""Read-only raster conversion to a new GeoTIFF inside the project workspace.

The source stays read-only. gdal_translate keeps the source CRS. gdalwarp runs
only when the caller explicitly asks for EPSG:4326. Arguments are a list, never
a shell command. SHP and FileGDB writing are not implemented.
"""
from __future__ import annotations

import math
import os
import re
import secrets
from pathlib import Path

import gdal_bridge
import local_files
import vector_convert

_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = re.compile(r'^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)', re.IGNORECASE)
_VRT_NAME = re.compile(
    r"<SourceFilename\b([^>]*)>(.*?)</SourceFilename>", re.IGNORECASE | re.DOTALL)
_VRT_RELATIVE = re.compile(r"relativeToVRT\s*=\s*[\"']1[\"']", re.IGNORECASE)
_VRT_FORBIDDEN = ("pixelfunction", "srcsql", "<sql", "python", "vrt://", "/vsi")
_ID_WKT = re.compile(r'\bID\["([A-Za-z][A-Za-z0-9]*)",\s*(\d+)\]')
_AUTHORITY_WKT = re.compile(r'AUTHORITY\["([A-Za-z][A-Za-z0-9]*)",\s*"(\d+)"\]')
_MAX_DIM = 4096
_MAX_BANDS = 16
_MAX_SOURCE_BYTES = 64 * 1024 * 1024
_WINDOW = 8


def authorize_output(params):
    """Return the exclusive workspace target. Does not create it."""
    import source_inspect

    name = params.get("name")
    if not isinstance(name, str) or name != name.strip() or not (1 <= len(name) <= 100):
        raise ValueError("成果文件名无效")
    if not name.endswith(".tif"):
        raise ValueError("当前受控栅格转换只写出 .tif")
    declared = params.get("format")
    if declared is not None and declared != "tif":
        raise ValueError("参数 format 不在允许值内")
    if _BAD_FILENAME.search(name) or name.startswith(".") or name.endswith((".", " ")):
        raise ValueError("成果文件名包含非法字符")
    if _RESERVED.match(name):
        raise ValueError("成果文件名为 Windows 保留名称")
    parent = params.get("parent") or str(local_files.WORKSPACE)
    if source_inspect._linked(parent):
        raise ValueError("不允许通过符号链接写入成果")
    target_dir = local_files.resolve(parent)
    if source_inspect._linked(target_dir):
        raise ValueError("不允许通过符号链接写入成果")
    workspace = local_files.WORKSPACE.resolve()
    if not source_inspect._inside(target_dir, workspace):
        raise ValueError("仅允许保存到 ZEROGIS workspace 目录")
    if not target_dir.is_dir() or target_dir.is_symlink():
        raise ValueError("导出目录不存在")
    target = target_dir / name
    if source_inspect._linked(target) or target.is_symlink():
        raise ValueError("不允许通过符号链接写入成果")
    if not source_inspect._inside(target, workspace):
        raise ValueError("仅允许保存到 ZEROGIS workspace 目录")
    if target.exists():
        raise FileExistsError("同名成果文件已存在，禁止自动覆盖")
    source = source_inspect.authorize_read(params["path"], raster=True)
    _guard_vrt(source)
    same = os.path.normcase(str(source)) == os.path.normcase(str(target))
    if same or source_inspect._inside(target, source):
        raise ValueError("转换目标不能写入数据源内部")
    if source.stat().st_size > _MAX_SOURCE_BYTES:
        raise ValueError("源栅格超过本批 64 MiB 上限")
    return source, target


def parse_bands(text):
    """Return 1-based band numbers, or None when every band is requested."""
    if text is None or text == "":
        return None
    if not isinstance(text, str):
        raise ValueError("波段参数无效")
    if re.search(r"[^0-9,\s]", text):
        raise ValueError("波段只允许逗号分隔的正整数，不允许表达式")
    parts = [part.strip() for part in text.split(",")]
    if not parts or any(not part for part in parts):
        raise ValueError("波段参数无效")
    if len(parts) > _MAX_BANDS:
        raise ValueError("波段数量超过上限")
    chosen = []
    for part in parts:
        if not part.isdecimal():
            raise ValueError("波段只允许逗号分隔的正整数，不允许表达式")
        number = int(part)
        if number < 1:
            raise ValueError("波段号必须从 1 开始")
        if number in chosen:
            raise ValueError("波段号重复")
        chosen.append(number)
    return chosen


def preflight(params):
    source, _target = authorize_output(params)
    chosen = parse_bands(params.get("bands"))
    _target_crs(params.get("targetCrs"))
    info = _info(source)
    _select(info, chosen)
    return str(source)


def convert(params, cancel=None, progress=None):
    import source_inspect

    def pulse(percent, message):
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        if progress:
            progress(percent, message)

    created = []
    staging = None
    scratch = None
    ok = False
    try:
        pulse(8, "正在校验栅格参数")
        source, target = authorize_output(params)
        chosen = parse_bands(params.get("bands"))
        warp = _target_crs(params.get("targetCrs"))
        before = source.stat()
        aux = Path(str(source) + ".aux.xml")
        aux_before = aux.exists()
        pulse(24, "正在只读读取栅格信息")
        source_info = _info(source, cancel)
        width, height, crs, transform, bands = _select(source_info, chosen)
        try:
            with gdal_bridge.cancel_scope(cancel):
                if cancel is not None and cancel.is_set():
                    raise source_inspect.SourceCancelled()
                staging = target.with_name(
                    "." + target.stem + "." + secrets.token_hex(8) + ".partial.tif")
                if warp and chosen is not None and chosen != list(range(1, len(source_info["bands"]) + 1)):
                    pulse(40, "正在选择栅格波段")
                    scratch = staging.with_name(staging.name + ".bands.tif")
                    _translate(source, scratch, chosen, cancel)
                    pulse(58, "正在重投影到 EPSG:4326")
                    _warp(scratch, staging, cancel)
                elif warp:
                    pulse(52, "正在重投影到 EPSG:4326")
                    _warp(source, staging, cancel)
                else:
                    pulse(52, "正在写入 GeoTIFF")
                    _translate(source, staging, chosen, cancel)
        except gdal_bridge.GdalAborted as ex:
            raise source_inspect.SourceCancelled() from ex
        pulse(78, "正在回读栅格成果")
        length = vector_convert._publish(staging, target)
        created.append(target)
        staging = None
        output_info = _info(target, cancel)
        verified = _verify(output_info, width, height, crs, transform, bands, warp)
        total = len(source_info.get("bands") or [])
        numbers = chosen or list(range(1, total + 1))
        _verify_pixels(source, target, numbers, width, height, warp, cancel)
        after = source.stat()
        if after.st_mtime_ns != before.st_mtime_ns or after.st_size != before.st_size:
            raise ValueError("源栅格在转换期间发生变化")
        if aux.exists() != aux_before:
            if not aux_before:
                _unlink(aux)
            raise ValueError("转换试图在源旁边写入附属文件")
        if cancel is not None and cancel.is_set():
            raise source_inspect.SourceCancelled()
        out_width, out_height, out_crs, out_transform, out_bands = _facts(output_info)
        payload = {
            "synthetic": False,
            "readOnlySource": True,
            "verified": verified,
            "engine": "GDAL",
            "name": target.name,
            "format": "tif",
            "sourceCrs": {"authority": crs["authority"], "code": crs["code"]},
            "crs": {"authority": out_crs["authority"], "code": out_crs["code"]},
            "width": out_width,
            "height": out_height,
            "bandCount": len(out_bands),
            "dataTypes": [item["dataType"] for item in out_bands],
            "noData": [item["noData"] for item in out_bands],
            "geoTransform": out_transform,
            "output": {
                "path": str(target),
                "bytes": length,
                "bandCount": len(out_bands),
                "crs": {"authority": out_crs["authority"], "code": out_crs["code"]},
                "width": out_width,
                "height": out_height,
                "dataTypes": [item["dataType"] for item in out_bands],
                "noData": [item["noData"] for item in out_bands],
                "geoTransform": out_transform,
            },
        }
        ok = True
        return payload
    finally:
        if scratch is not None:
            _cleanup(scratch)
        if staging is not None:
            _cleanup(staging)
        if not ok:
            for path in created:
                _cleanup(path)


def _target_crs(value):
    if value in (None, ""):
        return False
    if value == "EPSG:4326":
        return True
    raise ValueError("本批只允许显式重投影到 EPSG:4326")


def _guard_vrt(source, depth=0):
    import source_inspect

    if source.suffix.lower() != ".vrt":
        return
    if depth > 2:
        raise ValueError("VRT 嵌套过深")
    try:
        text = source.read_text(encoding="utf-8")
    except OSError as ex:
        raise ValueError("无法读取 VRT") from ex
    if len(text) > 1_000_000:
        raise ValueError("VRT 超出安全大小")
    folded = text.casefold()
    if any(token in folded for token in _VRT_FORBIDDEN):
        raise ValueError("VRT 含有不允许的表达式或外部协议")
    found = _VRT_NAME.findall(text)
    if not found:
        raise ValueError("VRT 没有可检查的源文件")
    for attrs, raw in found:
        name = " ".join(raw.split())
        if not name or any(ord(ch) < 32 for ch in name) or "://" in name:
            raise ValueError("VRT 源文件无效")
        if name.startswith(("\\\\", "//", "/vsi")):
            raise ValueError("VRT 不允许网络或虚拟路径")
        if _VRT_RELATIVE.search(attrs):
            candidate = source.parent / name
        else:
            candidate = Path(name)
            if not candidate.is_absolute():
                raise ValueError("VRT 源文件必须是绝对路径或标明相对路径")
        child = source_inspect.authorize_read(str(candidate), raster=True)
        _guard_vrt(child, depth + 1)


def _info(path, cancel=None):
    import source_inspect

    source_inspect._cancelled(cancel)
    try:
        data = gdal_bridge.text_json(
            "gdalinfo.exe", "-json", str(path), timeout=45, limit=3 * 1024 * 1024)
    except gdal_bridge.GdalAborted as ex:
        raise source_inspect.SourceCancelled() from ex
    if not isinstance(data, dict):
        raise ValueError("栅格元信息无效")
    return data


def _code(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str) and value.isdecimal():
        return int(value)
    return None


def _pair(authority, code):
    number = _code(code)
    if not isinstance(authority, str) or not authority.strip() or number is None:
        return None
    return authority.strip(), number


def _crs(info):
    stac = info.get("stac") if isinstance(info.get("stac"), dict) else {}
    proj = stac.get("proj:projjson") if isinstance(stac.get("proj:projjson"), dict) else {}
    ident = proj.get("id") if isinstance(proj.get("id"), dict) else {}
    from_proj = _pair(ident.get("authority"), ident.get("code"))
    from_epsg = ("EPSG", _code(stac.get("proj:epsg"))) if _code(stac.get("proj:epsg")) else None
    if from_proj and from_epsg and (
            from_proj[0].upper() != "EPSG" or from_proj[1] != from_epsg[1]):
        raise ValueError("栅格坐标系记录不一致，拒绝猜测")
    if from_proj:
        return {"authority": from_proj[0], "code": from_proj[1]}
    if from_epsg:
        return {"authority": "EPSG", "code": from_epsg[1]}
    coordinate = info.get("coordinateSystem") if isinstance(info.get("coordinateSystem"), dict) else {}
    wkt = str(coordinate.get("wkt") or "")
    found = _ID_WKT.findall(wkt) or _AUTHORITY_WKT.findall(wkt)
    if not found:
        raise ValueError("栅格缺少可读取的坐标系，拒绝猜测")
    authority, code = found[-1]
    return {"authority": authority, "code": int(code)}


def _finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, float) and value.is_integer() and abs(value) <= 2**53:
        return int(value)
    return value


def _size(info):
    size = info.get("size")
    if not isinstance(size, list) or len(size) < 2:
        raise ValueError("栅格尺寸无法读取")
    width, height = size[0], size[1]
    if isinstance(width, bool) or isinstance(height, bool):
        raise ValueError("栅格尺寸无法读取")
    if not isinstance(width, int) or not isinstance(height, int):
        raise ValueError("栅格尺寸无法读取")
    if not (1 <= width <= _MAX_DIM and 1 <= height <= _MAX_DIM):
        raise ValueError("栅格尺寸超出本批 4096 上限")
    return width, height


def _transform(info):
    raw = info.get("geoTransform")
    if not isinstance(raw, list) or len(raw) != 6:
        raise ValueError("栅格缺少仿射变换，拒绝猜测")
    values = []
    for item in raw:
        number = _finite(item)
        if number is None:
            raise ValueError("栅格仿射变换无法读取")
        values.append(number)
    return values


def _band_rows(info):
    raw = info.get("bands")
    if not isinstance(raw, list) or not raw:
        raise ValueError("栅格没有图像波段")
    if len(raw) > _MAX_BANDS:
        raise ValueError("源波段超过本批 16 个上限")
    rows = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("栅格波段结构无效")
        dtype = item.get("type")
        if not isinstance(dtype, str) or not dtype or len(dtype) > 40:
            raise ValueError("栅格数据类型无法读取")
        if "noDataValue" not in item or item.get("noDataValue") is None:
            nodata = None
        else:
            nodata = _finite(item.get("noDataValue"))
            if nodata is None:
                raise ValueError("栅格 NoData 无法读取")
        rows.append({"dataType": dtype, "noData": nodata})
    return rows


def _facts(info):
    return _size(info)[0], _size(info)[1], _crs(info), _transform(info), _band_rows(info)


def _select(info, chosen):
    width, height, crs, transform, rows = _facts(info)
    if chosen is None:
        return width, height, crs, transform, rows
    if any(number > len(rows) for number in chosen):
        raise ValueError("波段号超出源栅格范围")
    return width, height, crs, transform, [rows[number - 1] for number in chosen]


def _translate(source, staging, chosen, cancel):
    import source_inspect

    source_inspect._cancelled(cancel)
    args = ["-q", "-of", "GTiff", "-co", "COMPRESS=DEFLATE", "-co", "TILED=YES"]
    if chosen is not None:
        for number in chosen:
            args.extend(("-b", str(int(number))))
    args.extend((str(source), str(staging)))
    gdal_bridge.run("gdal_translate.exe", *args, timeout=180, limit=1024 * 1024)


def _warp(source, staging, cancel):
    import source_inspect

    source_inspect._cancelled(cancel)
    gdal_bridge.run(
        "gdalwarp.exe", "-q", "-of", "GTiff", "-t_srs", "EPSG:4326", "-r", "near",
        "-co", "COMPRESS=DEFLATE", "-co", "TILED=YES",
        str(source), str(staging), timeout=180, limit=1024 * 1024)


def _close(left, right):
    if len(left) != len(right):
        return False
    for a, b in zip(left, right):
        scale = max(1.0, abs(float(a)), abs(float(b)))
        if abs(float(a) - float(b)) > 1e-6 * scale:
            return False
    return True


def _same_nodata(left, right):
    if left is None or right is None:
        return left is None and right is None
    return abs(float(left) - float(right)) <= 1e-6


def _verify(info, width, height, crs, transform, bands, warp):
    out_width, out_height, out_crs, out_transform, out_bands = _facts(info)
    driver = str(info.get("driverShortName") or "")
    if driver != "GTiff":
        raise ValueError("回读成果不是 GeoTIFF")
    if len(out_bands) != len(bands):
        raise ValueError("回读波段数与请求不一致")
    for source_band, output_band in zip(bands, out_bands):
        if source_band["dataType"] != output_band["dataType"]:
            raise ValueError("回读数据类型与源波段不一致")
        if not _same_nodata(source_band["noData"], output_band["noData"]):
            raise ValueError("回读 NoData 与源波段不一致")
    if warp:
        if out_crs["authority"].upper() != "EPSG" or out_crs["code"] != 4326:
            raise ValueError("重投影成果坐标系不是 EPSG:4326")
        if out_width < 1 or out_height < 1:
            raise ValueError("重投影成果尺寸无效")
    else:
        if out_width != width or out_height != height:
            raise ValueError("回读尺寸与源栅格不一致")
        if out_crs["authority"] != crs["authority"] or out_crs["code"] != crs["code"]:
            raise ValueError("回读坐标系与源栅格不一致")
        if not _close(out_transform, transform):
            raise ValueError("回读仿射变换与源栅格不一致")
    return True


def _values(path, band, width, height, cancel):
    import source_inspect

    source_inspect._cancelled(cancel)
    window = min(_WINDOW, width, height)
    try:
        raw = gdal_bridge.run(
            "gdal_translate.exe", "-q", "-of", "XYZ", "-srcwin", "0", "0",
            str(window), str(window), "-b", str(int(band)), str(path), "/vsistdout/",
            timeout=60, limit=2 * 1024 * 1024)
    except gdal_bridge.GdalAborted as ex:
        raise source_inspect.SourceCancelled() from ex
    values = []
    for line in raw.decode("utf-8", errors="replace").splitlines():
        parts = line.split()
        if len(parts) != 3:
            raise ValueError("栅格像素回读无效")
        try:
            values.append(float(parts[2]))
        except ValueError as ex:
            raise ValueError("栅格像素回读无效") from ex
    if len(values) != window * window:
        raise ValueError("栅格像素回读数量不正确")
    return values


def _center(path, band, width, height, cancel):
    import source_inspect

    source_inspect._cancelled(cancel)
    column = min(width - 1, max(0, width // 2))
    row = min(height - 1, max(0, height // 2))
    try:
        raw = gdal_bridge.run(
            "gdallocationinfo.exe", "-valonly", "-b", str(int(band)),
            str(path), str(column), str(row), timeout=30, limit=1024)
    except gdal_bridge.GdalAborted as ex:
        raise source_inspect.SourceCancelled() from ex
    parts = raw.decode("utf-8", errors="replace").strip().split()
    if len(parts) != 1:
        raise ValueError("栅格像素回读无效")
    try:
        return float(parts[0])
    except ValueError as ex:
        raise ValueError("栅格像素回读无效") from ex


def _verify_pixels(source, target, numbers, width, height, warp, cancel):
    import source_inspect

    out_width, out_height, _crs_value, _transform_value, out_bands = _facts(_info(target, cancel))
    if len(out_bands) != len(numbers):
        raise ValueError("回读波段数与请求不一致")
    for offset, source_band in enumerate(numbers, start=1):
        source_inspect._cancelled(cancel)
        if warp:
            left = _center(source, source_band, width, height, cancel)
            right = _center(target, offset, out_width, out_height, cancel)
            if abs(left - right) > 0.51:
                raise ValueError("重投影中心像素与源栅格不一致")
            continue
        left = _values(source, source_band, width, height, cancel)
        right = _values(target, offset, out_width, out_height, cancel)
        if not _close(left, right):
            raise ValueError("回读像素与源栅格不一致")


def _unlink(path):
    try:
        if path.is_symlink() or path.is_file():
            path.unlink()
    except OSError:
        pass


def _cleanup(path):
    vector_convert._purge(path)
    path = Path(path)
    for extra in (Path(str(path) + ".aux.xml"), Path(str(path) + ".msk"), Path(str(path) + ".ovr")):
        _unlink(extra)
