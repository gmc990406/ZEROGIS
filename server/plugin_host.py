"""Generic drop-in plugin host for GeoWorkspaceStudio.

Strictly business-agnostic: discovers self-contained plugins under <ROOT>/plugins/<id>/
and %LOCALAPPDATA%/GeoWorkspaceStudio/plugins/<id>/ via manifest.json, serves their
static frontend assets under /plugins/<id>/<path>, isolates per-plugin .deps/,
provides a crash circuit-breaker + Safe Mode, and dispatches /api/plugins/<id>/<subpath>
to optional backend.py modules.
"""
from __future__ import annotations

import base64
import importlib.util
import io
import json
import os
import re
import shutil
import sys
import threading
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import gdal_bridge
import gw_data_manager

ROOT = Path(__file__).resolve().parents[1]
PLUGINS_DIR = ROOT / "plugins"
PLUGIN_ID_RE = re.compile(r"^[a-z][a-z0-9._-]{1,63}$")
CIRCUIT_BREAK_THRESHOLD = 3

STATIC_MIME = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".html": "text/html; charset=utf-8",
    ".woff2": "font/woff2",
}

_MOD_LOCK = threading.Lock()
_LOADED_MODULES: dict[str, tuple[float, Any]] = {}
_CRASH_COUNTS: dict[str, int] = {}
_LAST_ERRORS: dict[str, str] = {}
_SAFE_MODE = os.environ.get("GW_SAFE_MODE", "").strip().lower() in ("1", "true", "yes")


def user_plugins_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        p = Path(local_app) / "GeoWorkspaceStudio" / "plugins"
    else:
        p = gw_data_manager.GW_DATA_ROOT / "user_plugins"
    p.mkdir(parents=True, exist_ok=True)
    return p


def is_safe_mode() -> bool:
    return bool(_SAFE_MODE)


def set_safe_mode(enabled: bool) -> bool:
    global _SAFE_MODE
    _SAFE_MODE = bool(enabled)
    return _SAFE_MODE


@dataclass(frozen=True)
class PluginContext:
    """Host runtime services exposed to a plugin's backend.py."""
    plugin_id: str
    plugin_dir: Path
    root_dir: Path
    user_name: str
    owner: str
    gdal_bin: Path
    oracle_client_dir: Path | None
    gw_data_dir: Path

    def gdal_env(self) -> dict[str, str]:
        return gdal_bridge.environment()


def _detect_oracle_client_dir() -> Path | None:
    candidates = [
        ROOT / "runtime" / "oracle" / "instantclient_19_19",
        ROOT / "release" / "runtime" / "oracle" / "instantclient_19_19",
    ]
    for base in (ROOT / "runtime" / "oracle", ROOT / "release" / "runtime" / "oracle"):
        if base.is_dir():
            for child in sorted(base.iterdir()):
                if child.is_dir() and (child / "oci.dll").is_file():
                    candidates.insert(0, child)
    for cand in candidates:
        if cand.is_dir() and (cand / "oci.dll").is_file():
            return cand
    return None


def _safe_rel(plugin_dir: Path, rel_path: str) -> Path | None:
    if not rel_path or "\\" in rel_path or "\x00" in rel_path:
        return None
    rel = rel_path.lstrip("/")
    if not rel or ".." in Path(rel).parts:
        return None
    target = (plugin_dir / rel).resolve()
    base = plugin_dir.resolve()
    if target != base and base not in target.parents:
        return None
    return target


def _load_manifest(folder: Path, origin: str = "bundled", include_disabled: bool = False) -> dict[str, Any] | None:
    manifest_file = folder / "manifest.json"
    if not manifest_file.is_file():
        return None
    try:
        raw = json.loads(manifest_file.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    pid = str(raw.get("id") or "").strip()
    if not PLUGIN_ID_RE.fullmatch(pid):
        return None
    if raw.get("apiVersion") != 1:
        return None
    enabled = raw.get("enabled") is not False
    if not enabled and not include_disabled:
        return None
    entry = str(raw.get("entry") or "plugin.js").strip().lstrip("/")
    entry_path = _safe_rel(folder, entry)
    if not entry_path or not entry_path.is_file():
        return None
    styles: list[str] = []
    for st in raw.get("styles") or []:
        st_rel = str(st).strip().lstrip("/")
        st_path = _safe_rel(folder, st_rel)
        if st_path and st_path.is_file():
            styles.append(f"/plugins/{pid}/{st_rel}")
    backend_rel = str(raw.get("backend") or "").strip().lstrip("/")
    has_backend = False
    if backend_rel:
        bp = _safe_rel(folder, backend_rel)
        has_backend = bool(bp and bp.is_file())
    else:
        has_backend = (folder / "backend.py").is_file()
        if has_backend:
            backend_rel = "backend.py"
    mtime = int(max(manifest_file.stat().st_mtime, entry_path.stat().st_mtime))
    crashes = int(_CRASH_COUNTS.get(pid, 0))
    return {
        "id": pid,
        "folder": folder.name,
        "origin": origin,
        "name": str(raw.get("name") or pid),
        "version": str(raw.get("version") or "1.0.0"),
        "category": str(raw.get("category") or "扩展工具"),
        "description": str(raw.get("description") or ""),
        "author": str(raw.get("author") or ""),
        "uiSlot": str(raw.get("uiSlot") or "dialog.modal"),
        "derivedFrom": raw.get("derivedFrom") or None,
        "enabled": enabled,
        "circuitOpen": crashes >= CIRCUIT_BREAK_THRESHOLD,
        "crashCount": crashes,
        "lastError": _LAST_ERRORS.get(pid, ""),
        "hasDeps": (folder / ".deps").is_dir(),
        "apiVersion": 1,
        "entry": f"/plugins/{pid}/{entry}",
        "styles": styles,
        "hasBackend": has_backend,
        "commands": [
            {
                "id": str(c.get("id") or ""),
                "title": str(c.get("title") or ""),
                "category": str(c.get("category") or ""),
                "icon": str(c.get("icon") or "box"),
            }
            for c in (raw.get("commands") or [])
            if isinstance(c, dict) and c.get("id")
        ],
        "ribbon": [
            {
                "tab": str(r.get("tab") or "拓展"),
                "group": str(r.get("group") or str(raw.get("category") or "扩展工具")),
                "command": str(r.get("command") or ""),
                "icon": str(r.get("icon") or "box"),
                "size": str(r.get("size") or ""),
            }
            for r in (raw.get("ribbon") or [])
            if isinstance(r, dict) and r.get("command")
        ],
        "_backend_rel": backend_rel,
        "_dir": folder,
        "mtime": mtime,
    }


def _discover_map(include_disabled: bool = False) -> dict[str, dict[str, Any]]:
    if _SAFE_MODE and not include_disabled:
        return {}
    result: dict[str, dict[str, Any]] = {}
    roots = [(PLUGINS_DIR, "bundled"), (user_plugins_dir(), "user")]
    for base, origin in roots:
        if not base.is_dir():
            continue
        for child in sorted(base.iterdir(), key=lambda p: p.name.lower()):
            if not child.is_dir() or child.name.startswith((".", "_")):
                continue
            meta = _load_manifest(child, origin=origin, include_disabled=include_disabled)
            if meta:
                # User plugin overrides bundled if same id
                if meta["id"] not in result or origin == "user":
                    result[meta["id"]] = meta
    return result


def get_plugin_meta(plugin_id: str, include_disabled: bool = False) -> dict[str, Any] | None:
    return _discover_map(include_disabled=include_disabled).get(str(plugin_id or "").strip())


def list_plugins(include_disabled: bool = False) -> list[dict[str, Any]]:
    items = []
    for meta in _discover_map(include_disabled=include_disabled).values():
        items.append({k: v for k, v in meta.items() if not k.startswith("_")})
    return items


def reload_plugins() -> list[dict[str, Any]]:
    with _MOD_LOCK:
        _LOADED_MODULES.clear()
    return list_plugins()


def reset_circuit(plugin_id: str) -> dict[str, Any]:
    pid = str(plugin_id or "").strip()
    with _MOD_LOCK:
        _CRASH_COUNTS.pop(pid, None)
        _LAST_ERRORS.pop(pid, None)
        _LOADED_MODULES.pop(pid, None)
    return {"ok": True, "pluginId": pid, "circuitOpen": False}


def toggle_plugin(plugin_id: str, enabled: bool) -> dict[str, Any]:
    meta = get_plugin_meta(plugin_id, include_disabled=True)
    if not meta:
        raise FileNotFoundError(f"未找到插件：{plugin_id}")
    mf = meta["_dir"] / "manifest.json"
    raw = json.loads(mf.read_text(encoding="utf-8"))
    raw["enabled"] = bool(enabled)
    mf.write_text(json.dumps(raw, ensure_ascii=False, indent=2), encoding="utf-8")
    reload_plugins()
    return {"ok": True, "pluginId": plugin_id, "enabled": bool(enabled)}


MAX_IMPORT_BYTES = 64 * 1024 * 1024


def import_plugin_archive(content_b64: str, filename: str = "", overwrite: bool = True) -> dict[str, Any]:
    """Hot-install a .gwplug / .zip plugin package into the user plugins directory."""
    b64 = str(content_b64 or "").strip()
    if "," in b64 and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    if not b64:
        raise ValueError("插件包内容为空")
    try:
        raw_bytes = base64.b64decode(b64, validate=False)
    except Exception as ex:
        raise ValueError(f"插件包解码失败：{ex}") from ex
    if not raw_bytes or len(raw_bytes) > MAX_IMPORT_BYTES:
        raise ValueError("插件包大小超过限制（最大 64MB）")
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes))
    except Exception as ex:
        raise ValueError(f"无效的 .gwplug / .zip 压缩包：{ex}") from ex

    with zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if not infos:
            raise ValueError("插件包内没有可用文件")
        # Validate paths and find manifest.json (either root or single top folder)
        manifest_entry = None
        prefix = ""
        for info in infos:
            norm = info.filename.replace("\\", "/").lstrip("/")
            parts = Path(norm).parts
            if not norm or ".." in parts or any(p.endswith(":") for p in parts):
                raise ValueError(f"插件包包含非法路径：{info.filename}")
            if norm == "manifest.json":
                manifest_entry = info
                prefix = ""
                break
            if len(parts) == 2 and parts[1] == "manifest.json":
                manifest_entry = info
                prefix = parts[0] + "/"
        if not manifest_entry:
            raise ValueError("插件包中未找到 manifest.json")

        try:
            manifest = json.loads(zf.read(manifest_entry).decode("utf-8"))
        except Exception as ex:
            raise ValueError(f"manifest.json 解析失败：{ex}") from ex
        if not isinstance(manifest, dict) or manifest.get("apiVersion") != 1:
            raise ValueError("manifest.json 版本不兼容（要求 apiVersion=1）")
        pid = str(manifest.get("id") or "").strip()
        if not PLUGIN_ID_RE.fullmatch(pid):
            raise ValueError(f"无效的插件编号：{pid or '(空)'}")

        entry_rel = str(manifest.get("entry") or "plugin.js").strip().lstrip("/")
        dest_root = user_plugins_dir()
        dest_dir = (dest_root / pid).resolve()
        if dest_dir.parent != dest_root.resolve():
            raise ValueError("目标安装路径不合法")
        if dest_dir.exists() and not overwrite:
            raise FileExistsError(f"插件 {pid} 已存在")

        tmp_dir = dest_root / f".install_{pid}_{os.getpid()}"
        if tmp_dir.exists():
            shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        try:
            total_unpacked = 0
            for info in infos:
                norm = info.filename.replace("\\", "/").lstrip("/")
                if prefix:
                    if not norm.startswith(prefix):
                        continue
                    rel = norm[len(prefix):]
                else:
                    rel = norm
                if not rel or rel.endswith("/"):
                    continue
                target = _safe_rel(tmp_dir, rel)
                if not target:
                    raise ValueError(f"拒绝写入越界文件：{rel}")
                data = zf.read(info)
                total_unpacked += len(data)
                if total_unpacked > MAX_IMPORT_BYTES * 2:
                    raise ValueError("插件解压后体积超过安全上限")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)

            entry_check = _safe_rel(tmp_dir, entry_rel)
            if not entry_check or not entry_check.is_file():
                raise ValueError(f"插件包缺少入口脚本：{entry_rel}")

            if dest_dir.exists():
                shutil.rmtree(dest_dir)
            shutil.move(str(tmp_dir), str(dest_dir))
        finally:
            if tmp_dir.exists():
                shutil.rmtree(tmp_dir, ignore_errors=True)

    reset_circuit(pid)
    reload_plugins()
    meta = get_plugin_meta(pid, include_disabled=True)
    clean_meta = {k: v for k, v in meta.items() if not k.startswith("_")} if meta else {"id": pid}
    return {
        "ok": True,
        "plugin": clean_meta,
        "plugins": list_plugins(include_disabled=True),
        "filename": str(filename or ""),
    }


def uninstall_user_plugin(plugin_id: str) -> dict[str, Any]:
    """Uninstall a user-installed drop-in plugin (bundled plugins are protected)."""
    pid = str(plugin_id or "").strip()
    if not PLUGIN_ID_RE.fullmatch(pid):
        raise ValueError("无效的插件编号")
    user_dir = (user_plugins_dir() / pid).resolve()
    if user_dir.parent != user_plugins_dir().resolve() or not user_dir.is_dir():
        meta = get_plugin_meta(pid, include_disabled=True)
        if meta and meta.get("origin") == "bundled":
            raise PermissionError("内置插件受保护不可卸载，请使用停用开关关闭")
        raise FileNotFoundError(f"未找到可卸载的用户插件：{pid}")
    shutil.rmtree(user_dir)
    reset_circuit(pid)
    reload_plugins()
    return {"ok": True, "pluginId": pid, "plugins": list_plugins(include_disabled=True)}


def resolve_static(plugin_id: str, rel_path: str) -> tuple[Path, str] | None:
    if not PLUGIN_ID_RE.fullmatch(plugin_id or ""):
        return None
    meta = _discover_map().get(plugin_id)
    if not meta:
        return None
    target = _safe_rel(meta["_dir"], rel_path)
    if not target or not target.is_file():
        return None
    mime = STATIC_MIME.get(target.suffix.lower())
    if not mime:
        return None
    return target, mime


def serve_static(plugin_id: str, rel_path: str) -> tuple[int, str, bytes]:
    """Serve a validated static asset (JS/CSS/manifest/icon) from a discovered drop-in plugin."""
    resolved = resolve_static(plugin_id, rel_path)
    if not resolved:
        err = json.dumps({"error": "插件资源不存在或已停用"}, ensure_ascii=False).encode("utf-8")
        return 404, "application/json; charset=utf-8", err
    target, mime = resolved
    return 200, mime, target.read_bytes()


def _ensure_plugin_deps_in_syspath(plugin_dir: Path) -> None:
    deps = plugin_dir / ".deps"
    if deps.is_dir():
        s = str(deps.resolve())
        if s not in sys.path:
            sys.path.insert(0, s)


def _load_backend_module(meta: dict[str, Any]):
    pid = meta["id"]
    backend_rel = meta.get("_backend_rel") or ""
    if not backend_rel:
        return None
    bp = _safe_rel(meta["_dir"], backend_rel)
    if not bp or not bp.is_file():
        return None
    _ensure_plugin_deps_in_syspath(meta["_dir"])
    mtime = bp.stat().st_mtime
    with _MOD_LOCK:
        cached = _LOADED_MODULES.get(pid)
        if cached and cached[0] == mtime:
            return cached[1]
        mod_name = f"gw_plugin_{re.sub(r'[^a-zA-Z0-9_]', '_', pid)}"
        spec = importlib.util.spec_from_file_location(mod_name, str(bp))
        if not spec or not spec.loader:
            return None
        mod = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = mod
        spec.loader.exec_module(mod)
        _LOADED_MODULES[pid] = (mtime, mod)
        return mod


def dispatch(
    method: str,
    plugin_id: str,
    subpath: str,
    query: dict[str, list[str]],
    body: Any,
    user_name: str,
    owner: str,
) -> tuple[int, dict[str, Any]]:
    if _SAFE_MODE:
        return 503, {"ok": False, "error": "工作站当前处于安全模式（Safe Mode），已暂停所有外置插件执行"}
    if not PLUGIN_ID_RE.fullmatch(plugin_id or ""):
        return 400, {"error": "无效的插件标识"}
    meta = _discover_map().get(plugin_id)
    if not meta:
        return 404, {"error": f"未找到已启用的插件：{plugin_id}"}
    if int(_CRASH_COUNTS.get(plugin_id, 0)) >= CIRCUIT_BREAK_THRESHOLD:
        return 503, {
            "ok": False,
            "circuitOpen": True,
            "error": f"插件「{meta['name']}」连续异常达到熔断阈值（{CIRCUIT_BREAK_THRESHOLD} 次），已自动隔离以保护主程序。请在插件创造台重置熔断后重试。",
        }
    try:
        mod = _load_backend_module(meta)
    except Exception as ex:
        _CRASH_COUNTS[plugin_id] = int(_CRASH_COUNTS.get(plugin_id, 0)) + 1
        _LAST_ERRORS[plugin_id] = str(ex)
        return 500, {"error": f"插件后端加载失败：{ex}"}
    if not mod or not hasattr(mod, "handle"):
        return 404, {"error": f"插件 {plugin_id} 未提供后端处理入口"}
    ctx = PluginContext(
        plugin_id=plugin_id,
        plugin_dir=meta["_dir"],
        root_dir=ROOT,
        user_name=user_name,
        owner=owner,
        gdal_bin=gdal_bridge.GDAL_BIN,
        oracle_client_dir=_detect_oracle_client_dir(),
        gw_data_dir=gw_data_manager.GW_DATA_ROOT,
    )
    try:
        res = mod.handle(method.upper(), subpath.strip("/"), query, body, ctx)
        if isinstance(res, tuple) and len(res) == 2:
            status, payload = int(res[0]), res[1]
            if status < 500:
                _CRASH_COUNTS[plugin_id] = 0
            return status, payload if isinstance(payload, dict) else {"data": payload}
        if isinstance(res, dict):
            _CRASH_COUNTS[plugin_id] = 0
            return 200, res
        return 200, {"data": res}
    except Exception as ex:
        _CRASH_COUNTS[plugin_id] = int(_CRASH_COUNTS.get(plugin_id, 0)) + 1
        _LAST_ERRORS[plugin_id] = str(ex)
        return 500, {"error": f"插件执行异常：{ex}"}
