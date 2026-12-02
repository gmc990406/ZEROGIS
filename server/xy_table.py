"""Read-only XY table conversion through the isolated project GDAL/OGR runtime."""
from __future__ import annotations

import csv
import math
import os
import re
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Sequence

import gdal_bridge

MAX_SOURCE_BYTES = 32 * 1024 * 1024
MAX_ROWS = 20_000  # Project-local graphic layers have the same persisted feature bound.
MAX_COLUMNS = 256
MAX_RESULT_BYTES = 16 * 1024 * 1024
MAX_XLSX_ENTRIES = 4096
MAX_XLSX_ENTRY_BYTES = 64 * 1024 * 1024
MAX_XLSX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
MAX_XLSX_COMPRESSION_RATIO = 1000
ENCODINGS = {"UTF-8": "utf-8-sig", "GBK": "gbk", "GB18030": "gb18030"}
DELIMITERS = {"comma": ",", "semicolon": ";", "tab": "\t", "pipe": "|"}
X_CANDIDATES = ("x", "lon", "lng", "longitude", "经度", "东经", "x坐标", "坐标x")
Y_CANDIDATES = ("y", "lat", "latitude", "纬度", "北纬", "y坐标", "坐标y")


def _path(value: object) -> Path:
    raw = str(value or "").strip()
    if not raw or raw.startswith(("\\\\", "//")):
        raise ValueError("请选择本机上的 CSV/TXT/TSV/XLSX 文件")
    source = Path(raw).expanduser()
    if not source.is_absolute():
        raise ValueError("XY 表必须使用本机绝对路径")
    source = source.resolve()
    if source.suffix.lower() not in {".csv", ".txt", ".tsv", ".xlsx"} or not source.is_file():
        raise ValueError("仅支持存在的 CSV、TXT、TSV 或 XLSX 文件")
    if source.stat().st_size > MAX_SOURCE_BYTES:
        raise ValueError("XY 表文件超过 32 MiB 读取上限")
    return source


def _encoding(value: object) -> str:
    label = str(value or "UTF-8").strip().upper().replace("_", "-")
    aliases = {"UTF8": "UTF-8", "UTF-8-SIG": "UTF-8", "GB-2312": "GBK"}
    label = aliases.get(label, label)
    if label not in ENCODINGS:
        raise ValueError("文本编码仅支持 UTF-8、GBK 或 GB18030")
    return label


def _delimiter(sample: str, value: object, suffix: str) -> tuple[str, str]:
    label = str(value or "auto").strip().lower()
    if label in DELIMITERS:
        return label, DELIMITERS[label]
    if label != "auto":
        raise ValueError("分隔符仅支持自动、逗号、分号、Tab 或竖线")
    if suffix.lower() == ".tsv":
        return "tab", "\t"
    try:
        found = csv.Sniffer().sniff(sample, delimiters=";,|\t,").delimiter
    except csv.Error:
        found = ","
    key = {v: k for k, v in DELIMITERS.items()}.get(found)
    if key is None:
        raise ValueError("无法识别表格分隔符，请手动选择")
    return key, found


def _header(row: list[object]) -> list[str]:
    fields = [str(value or "").strip() for value in row]
    if not fields or len(fields) > MAX_COLUMNS or any(not field for field in fields):
        raise ValueError("表头缺失、包含空字段或字段超过 256 列")
    if len({field.casefold() for field in fields}) != len(fields):
        raise ValueError("表头存在重复字段名（忽略大小写），不能可靠选择坐标列")
    if any(len(field) > 128 or any(ord(char) < 32 for char in field) for field in fields):
        raise ValueError("表头字段名过长或包含控制字符")
    return fields


def _xlsx_rows(path: Path, worksheet: str | None):
    try:
        from openpyxl import load_workbook
    except Exception as exc:
        raise ValueError("当前运行环境缺少 openpyxl，暂不支持 XLSX") from exc
    _validate_xlsx_container(path)
    try:
        workbook = load_workbook(path, read_only=True, data_only=True)
    except Exception as exc:
        raise ValueError("XLSX 工作簿无法读取") from exc
    sheets = list(workbook.sheetnames)
    if not sheets:
        workbook.close()
        raise ValueError("XLSX 工作簿没有工作表")
    selected = str(worksheet or "").strip()
    if selected and selected not in sheets:
        workbook.close()
        raise ValueError("所选 Excel 工作表不存在")
    if not selected:
        selected = sheets[0]
    sheet = workbook[selected]
    if (sheet.max_column or 0) > MAX_COLUMNS:
        workbook.close()
        raise ValueError("XLSX 工作表超过 256 列读取上限")
    if (sheet.max_row or 0) > MAX_ROWS + 1:
        workbook.close()
        raise ValueError("XY 表超过 20,000 行上限；请先筛选数据")

    def rows():
        try:
            # An explicit bound prevents a damaged worksheet dimension from causing
            # an unbounded XML scan. The extra row lets conversion detect overflow.
            for values in sheet.iter_rows(max_row=MAX_ROWS + 2, values_only=True):
                if len(values) > MAX_COLUMNS:
                    raise ValueError("XLSX 工作表超过 256 列读取上限")
                yield ["" if value is None else (format(value, ".17g") if isinstance(value, float) else str(value).strip())
                       for value in values]
        finally:
            workbook.close()
    return sheets, selected, rows()


def _validate_xlsx_container(path: Path) -> None:
    try:
        with zipfile.ZipFile(path) as archive:
            items = archive.infolist()
            names = {item.filename for item in items}
            if (not items or len(items) > MAX_XLSX_ENTRIES or
                    "[Content_Types].xml" not in names or "xl/workbook.xml" not in names):
                raise ValueError("XLSX 文件结构无效或包含过多压缩成员")
            expanded = 0
            for item in items:
                if item.flag_bits & 0x1:
                    raise ValueError("不支持加密的 XLSX 工作簿")
                if item.file_size < 0 or item.file_size > MAX_XLSX_ENTRY_BYTES:
                    raise ValueError("XLSX 单个压缩成员超过读取上限")
                expanded += item.file_size
                if expanded > MAX_XLSX_UNCOMPRESSED_BYTES:
                    raise ValueError("XLSX 解压后总大小超过 256 MiB 读取上限")
                if item.file_size / max(item.compress_size, 1) > MAX_XLSX_COMPRESSION_RATIO:
                    raise ValueError("XLSX 压缩率异常，已拒绝读取")
    except ValueError:
        raise
    except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
        raise ValueError("XLSX 压缩容器无法读取") from exc


def _text_rows(path: Path, params: dict):
    encoding = _encoding(params.get("encoding"))
    try:
        with path.open("r", encoding=ENCODINGS[encoding], newline="") as handle:
            sample = handle.read(4096)
    except UnicodeDecodeError as exc:
        raise ValueError("文本表编码无法读取，请切换 UTF-8、GBK 或 GB18030") from exc
    except OSError as exc:
        raise ValueError("文本表无法读取") from exc
    delimiter_name, delimiter = _delimiter(sample, params.get("delimiter", "auto"), path.suffix)

    def rows():
        try:
            with path.open("r", encoding=ENCODINGS[encoding], newline="") as handle:
                yield from csv.reader(handle, delimiter=delimiter, strict=True)
        except UnicodeDecodeError as exc:
            raise ValueError("文本表编码错误，请切换正确编码") from exc
        except (OSError, csv.Error) as exc:
            raise ValueError("文本表内容无法解析") from exc
    return [], "", rows(), encoding, delimiter_name


def _read_profile(path: Path, params: dict):
    if path.suffix.lower() == ".xlsx":
        sheets, selected, rows = _xlsx_rows(path, params.get("worksheet"))
        encoding, delimiter_name = "XLSX", "工作表"
    else:
        sheets, selected, rows, encoding, delimiter_name = _text_rows(path, params)
    iterator = iter(rows)
    try:
        raw_header = next(iterator)
    except StopIteration:
        raise ValueError("表格为空") from None
    fields = _header(raw_header)
    samples = []
    try:
        for physical_row, row in enumerate(iterator, start=2):
            if physical_row > 10_000 and len(samples) < 5:
                raise ValueError("表头后 10,000 行内没有 5 条可预览记录")
            if not any(str(value or "").strip() for value in row):
                continue
            samples.append({field: str(row[index] if index < len(row) and row[index] is not None else "").strip()
                            for index, field in enumerate(fields)})
            if len(samples) == 5:
                break
    finally:
        close = getattr(iterator, "close", None)
        if callable(close):
            close()
    return {"fields": fields, "samples": samples, "worksheets": sheets, "worksheet": selected,
            "encoding": encoding, "delimiter": delimiter_name,
            "suggestedX": _suggest(fields, X_CANDIDATES), "suggestedY": _suggest(fields, Y_CANDIDATES)}


def _suggest(fields: list[str], candidates: Sequence[str]) -> str:
    by_fold = {field.casefold(): field for field in fields}
    for value in candidates:
        if value.casefold() in by_fold:
            return by_fold[value.casefold()]
    normalized = {re.sub(r"[\s_\-()（）]+", "", field.casefold()): field for field in fields}
    for value in candidates:
        match = normalized.get(re.sub(r"[\s_\-()（）]+", "", value.casefold()))
        if match:
            return match
    return ""


def preview(params: object) -> dict:
    if not isinstance(params, dict):
        raise ValueError("XY 表预览参数无效")
    path = _path(params.get("path"))
    return {"path": str(path), "name": path.name, **_read_profile(path, params)}


def _iter_table(path: Path, params: dict):
    if path.suffix.lower() == ".xlsx":
        sheets, selected, rows = _xlsx_rows(path, params.get("worksheet"))
        return selected, iter(rows)
    _sheets, selected, rows, _encoding_name, _delimiter_name = _text_rows(path, params)
    return selected, iter(rows)


def convert(params: object) -> dict:
    if not isinstance(params, dict):
        raise ValueError("XY 转点参数无效")
    path = _path(params.get("path"))
    x_field, y_field = str(params.get("xField") or "").strip(), str(params.get("yField") or "").strip()
    if not x_field or not y_field or x_field == y_field:
        raise ValueError("请选择两个不同的 X/Y 字段")
    crs = str(params.get("sourceCrs") or "").strip().upper()
    if not re.fullmatch(r"[A-Z][A-Z0-9_]{1,19}:[0-9]{1,8}", crs):
        raise ValueError("必须明确输入源坐标系，例如 EPSG:4326；不会自动猜测")
    profile = _read_profile(path, params)
    fields = profile["fields"]
    if x_field not in fields or y_field not in fields:
        raise ValueError("X/Y 字段不在所选表头中")
    worksheet, iterator = _iter_table(path, params)
    try:
        header = _header(next(iterator))
    except StopIteration:
        raise ValueError("表格为空") from None
    index_x, index_y = header.index(x_field), header.index(y_field)
    token = uuid.uuid4().hex[:12]
    aux_x, aux_y, aux_row = ("_gw_x_" + token, "_gw_y_" + token, "_gw_row_" + token)
    scratch = os.environ.get("ZERO_TEMP_DIR") or os.environ.get("TEMP") or os.environ.get("TMP")
    with tempfile.TemporaryDirectory(prefix="gw-xy-", dir=scratch) as temp_dir:
        normalized = Path(temp_dir) / "xy.csv"
        scanned = written = 0
        skipped_rows: list[int] = []
        written_rows: set[int] = set()
        physical_rows = 1
        try:
            with normalized.open("w", encoding="utf-8", newline="") as output:
                writer = csv.writer(output)
                writer.writerow([*header, aux_x, aux_y, aux_row])
                for row in iterator:
                    physical_rows += 1
                    if physical_rows > MAX_ROWS + 1:
                        raise ValueError("XY 表超过 20,000 行上限；请先筛选数据")
                    if not any(str(value or "").strip() for value in row):
                        continue
                    scanned += 1
                    if len(row) != len(header):
                        skipped_rows.append(physical_rows)
                        continue
                    x_text = str(row[index_x] if index_x < len(row) and row[index_x] is not None else "").strip()
                    y_text = str(row[index_y] if index_y < len(row) and row[index_y] is not None else "").strip()
                    try:
                        x_value, y_value = float(x_text), float(y_text)
                    except (TypeError, ValueError):
                        skipped_rows.append(physical_rows)
                        continue
                    if not math.isfinite(x_value) or not math.isfinite(y_value) or abs(x_value) > 1e15 or abs(y_value) > 1e15:
                        skipped_rows.append(physical_rows)
                        continue
                    row_values = [str(value if value is not None else "") for value in row[:len(header)]]
                    row_values.extend([""] * (len(header) - len(row_values)))
                    row_values.extend([format(x_value, ".17g"), format(y_value, ".17g"), str(physical_rows)])
                    writer.writerow(row_values)
                    written += 1
                    written_rows.add(physical_rows)
        except (OSError, csv.Error) as exc:
            raise ValueError("XY 表标准化失败") from exc
        finally:
            close = getattr(iterator, "close", None)
            if callable(close):
                close()
        if not written:
            raise ValueError("没有有效坐标记录；请检查字段、编码与数值")
        raw = gdal_bridge.text_json(
            "ogr2ogr.exe", "-f", "GeoJSON", "/vsistdout/", str(normalized),
            "-oo", f"X_POSSIBLE_NAMES={aux_x}", "-oo", f"Y_POSSIBLE_NAMES={aux_y}",
            "-s_srs", crs, "-t_srs", "EPSG:4326", "-lco", "RFC7946=YES", "-skipfailures",
            timeout=70, limit=MAX_RESULT_BYTES,
        )
    if raw.get("type") != "FeatureCollection" or not isinstance(raw.get("features"), list):
        raise ValueError("GDAL/OGR 未生成有效点要素集合")
    features = []
    seen_rows: set[int] = set()
    for feature in raw["features"]:
        props = feature.get("properties") if isinstance(feature, dict) else None
        if not isinstance(props, dict):
            raise ValueError("GDAL/OGR 返回的源表属性或行号缺失")
        try:
            source_row = int(props.pop(aux_row))
        except (TypeError, ValueError, KeyError):
            raise ValueError("GDAL/OGR 返回的源表行号缺失") from None
        if source_row in seen_rows or source_row not in written_rows:
            raise ValueError("GDAL/OGR 返回的源表行号重复或超出原表范围")
        seen_rows.add(source_row)
        props.pop(aux_x, None)
        props.pop(aux_y, None)
        geometry = feature.get("geometry") or {}
        coordinates = geometry.get("coordinates") or []
        if geometry.get("type") != "Point" or len(coordinates) < 2:
            skipped_rows.append(source_row)
            continue
        try:
            lon, lat = float(coordinates[0]), float(coordinates[1])
        except (TypeError, ValueError, OverflowError):
            skipped_rows.append(source_row)
            continue
        if not math.isfinite(lon) or not math.isfinite(lat) or not -180 <= lon <= 180 or not -90 <= lat <= 90:
            skipped_rows.append(source_row)
            continue
        features.append({"type": "Feature", "id": source_row, "properties": props,
                         "geometry": {"type": "Point", "coordinates": [lon, lat]}})
    skipped_rows.extend(sorted(written_rows - seen_rows))
    if len(seen_rows) + len(written_rows - seen_rows) != written:
        raise ValueError("GDAL/OGR 转换结果行数异常；已拒绝静默丢失记录")
    skipped_rows.sort()
    return {"name": path.stem + (" - " + worksheet if worksheet else ""),
            "geometryType": "Point", "crs": "EPSG:4326", "sourceCrs": crs,
            "scannedCount": scanned, "featureCount": len(features), "skippedCount": len(skipped_rows),
            "skippedRows": skipped_rows[:100], "skippedRowsTruncated": len(skipped_rows) > 100,
            "geojson": {"type": "FeatureCollection", "features": features},
            "note": "源表只读；坐标经项目 GDAL/OGR 明确转换至 EPSG:4326。"}
