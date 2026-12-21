"""GeoWorkspaceStudio Creator Mode & Drop-In Plugin Authoring Sandbox.

Strictly gated by Dev Mode + Creator Mode. Never modifies core software files:
all writes are strictly sandboxed to plugins/<plugin_id>/ (and synced to release/
when running inside the development repo).
"""
from __future__ import annotations

import ast
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path
from typing import Any

import dev_mode_auth
import gw_data_manager
import plugin_host

_LOCK = threading.RLock()
_CREATOR_ACTIVE = False
_PLANS_DIR = gw_data_manager.GW_DATA_ROOT / "creator_plans"

VALID_UI_SLOTS = ("ribbon.button", "panel.right", "panel.left", "dialog.modal", "window.detached")

ALLOWED_OSS_LICENSES = {
    "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "BSD", "ISC",
    "MPL-2.0", "PSF-2.0", "Python-2.0", "MulanPSL-2.0", "MulanPSL-1.0", "Unlicense", "0BSD",
}

# Curated open-source & domestic/Xinchuang-friendly package metadata for instant pre-check
KNOWN_OSS_PACKAGES: dict[str, dict[str, Any]] = {
    "openpyxl": {"license": "MIT", "domesticFriendly": True, "note": "Excel 读写（纯 Python）"},
    "xlrd": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "旧版 .xls 读取"},
    "xlsxwriter": {"license": "BSD-2-Clause", "domesticFriendly": True, "note": "高性能 Excel 生成"},
    "python-docx": {"license": "MIT", "domesticFriendly": True, "note": "Word 文档读写"},
    "pypdf": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "PDF 解析与合并"},
    "reportlab": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "PDF 排版生成"},
    "pillow": {"license": "MIT", "domesticFriendly": True, "note": "图像处理"},
    "lxml": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "高性能 XML/GML 解析"},
    "shapely": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "GEOS 空间几何运算"},
    "pyproj": {"license": "MIT", "domesticFriendly": True, "note": "PROJ 坐标系转换"},
    "pandas": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "表格数据分析"},
    "numpy": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "数值计算基础库"},
    "requests": {"license": "Apache-2.0", "domesticFriendly": True, "note": "HTTP 客户端"},
    "httpx": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "异步/同步 HTTP 客户端"},
    "pydantic": {"license": "MIT", "domesticFriendly": True, "note": "数据模型校验"},
    "jinja2": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "模板渲染引擎"},
    "pyyaml": {"license": "MIT", "domesticFriendly": True, "note": "YAML 配置解析"},
    "oracledb": {"license": "Apache-2.0", "domesticFriendly": True, "note": "Oracle 数据库驱动（开源 Apache-2.0）"},
    "psycopg2-binary": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "PostgreSQL / 人大金仓 / HighGo 兼容驱动"},
    "psycopg": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "PostgreSQL 3.x 驱动"},
    "pymysql": {"license": "MIT", "domesticFriendly": True, "note": "MySQL / OceanBase / TiDB 兼容驱动"},
    "sqlalchemy": {"license": "MIT", "domesticFriendly": True, "note": "通用 ORM 与连接池"},
    "dmpython": {"license": "MIT", "domesticFriendly": True, "note": "达梦数据库国产化官方驱动"},
    "clickhouse-connect": {"license": "Apache-2.0", "domesticFriendly": True, "note": "ClickHouse 分析库驱动"},
    "ezdxf": {"license": "MIT", "domesticFriendly": True, "note": "CAD DXF 读写"},
    "pyshp": {"license": "MIT", "domesticFriendly": True, "note": "纯 Python Shapefile 读写"},
    "fiona": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "OGR 矢量读写封装"},
    "chinese-calendar": {"license": "MIT", "domesticFriendly": True, "note": "中国节假日判断"},
    "xpinyin": {"license": "BSD-3-Clause", "domesticFriendly": True, "note": "汉字转拼音"},
    "jieba": {"license": "MIT", "domesticFriendly": True, "note": "中文分词"},
}

DOMESTIC_PYPI_MIRRORS = [
    "https://pypi.tuna.tsinghua.edu.cn/simple",
    "https://mirrors.aliyun.com/pypi/simple",
]


def is_creator_mode() -> bool:
    if not dev_mode_auth.any_dev_mode_active():
        with _LOCK:
            global _CREATOR_ACTIVE
            _CREATOR_ACTIVE = False
        return False
    with _LOCK:
        return bool(_CREATOR_ACTIVE)


def set_creator_mode(enabled: bool) -> dict[str, Any]:
    global _CREATOR_ACTIVE
    if enabled and not dev_mode_auth.any_dev_mode_active():
        raise PermissionError("仅开发模式下允许开启「创造模式」")
    with _LOCK:
        _CREATOR_ACTIVE = bool(enabled)
        return get_status()


def _require_creator_mode() -> None:
    if not dev_mode_auth.any_dev_mode_active():
        raise PermissionError("仅开发模式下允许插件创造操作")
    if not is_creator_mode():
        raise PermissionError("当前未开启「创造模式」，请先在左侧「插件创造台」中开启创造模式")


def _validate_plugin_id(pid: str) -> str:
    clean = str(pid or "").strip()
    if not plugin_host.PLUGIN_ID_RE.fullmatch(clean):
        raise ValueError(f"无效插件 ID：{clean}（须以小写字母开头，仅含小写字母/数字/._-，长度 2-64）")
    return clean


def _target_plugins_root() -> Path:
    """Choose the writable plugin root: dev repo plugins/ if writable, else user AppData plugins/."""
    dev_dir = plugin_host.PLUGINS_DIR
    if dev_dir.exists() and os.access(str(dev_dir), os.W_OK):
        return dev_dir
    return plugin_host.user_plugins_dir()


def _mirror_to_release(pid: str) -> None:
    """If running in source repo alongside release/, sync plugins/<pid> byte-for-byte."""
    src = plugin_host.PLUGINS_DIR / pid
    rel_plugins = plugin_host.ROOT / "release" / "plugins"
    if not src.is_dir() or not (plugin_host.ROOT / "release" / "server").is_dir():
        return
    dst = rel_plugins / pid
    rel_plugins.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)


def _safe_plugin_file(pid: str, rel_path: str) -> Path:
    clean_id = _validate_plugin_id(pid)
    rel = str(rel_path or "").strip().replace("\\", "/").lstrip("/")
    if not rel or ".." in Path(rel).parts or "\x00" in rel:
        raise ValueError(f"非法插件内部路径：{rel_path}")
    # Prevent writing into core or parent directories
    base = (_target_plugins_root() / clean_id).resolve()
    target = (base / rel).resolve()
    if target != base and base not in target.parents:
        raise PermissionError("越界拦截：创造模式严禁修改插件目录之外的任何内核文件")
    return target


def get_status() -> dict[str, Any]:
    dev_on = dev_mode_auth.any_dev_mode_active()
    creator_on = is_creator_mode()
    plugins = plugin_host.list_plugins(include_disabled=True)
    plans = []
    try:
        if _PLANS_DIR.is_dir():
            for fp in sorted(_PLANS_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:30]:
                try:
                    plans.append(json.loads(fp.read_text(encoding="utf-8")))
                except Exception:
                    pass
    except Exception:
        pass
    return {
        "ok": True,
        "devMode": dev_on,
        "creatorMode": creator_on,
        "coreReadOnly": creator_on,
        "pluginsRoot": str(_target_plugins_root()),
        "userPluginsDir": str(plugin_host.user_plugins_dir()),
        "uiSlots": list(VALID_UI_SLOTS),
        "allowedLicenses": sorted(ALLOWED_OSS_LICENSES),
        "plugins": plugins,
        "plans": plans,
    }


def create_plan(
    plugin_id: str,
    name: str,
    category: str = "扩展工具",
    ui_slot: str = "dialog.modal",
    description: str = "",
    core_apis: list[str] | None = None,
    third_party_deps: list[str] | None = None,
    derived_from: str = "",
) -> dict[str, Any]:
    _require_creator_mode()
    pid = _validate_plugin_id(plugin_id)
    slot = str(ui_slot or "dialog.modal").strip()
    if slot not in VALID_UI_SLOTS:
        raise ValueError(f"不支持的 UI 形态：{slot}，可选：{', '.join(VALID_UI_SLOTS)}")
    deps_check = [check_dep_compliance(d) for d in (third_party_deps or []) if str(d).strip()]
    blocked = [d for d in deps_check if not d.get("compliant")]
    plan = {
        "pluginId": pid,
        "name": str(name or pid).strip(),
        "category": str(category or "扩展工具").strip(),
        "uiSlot": slot,
        "description": str(description or "").strip(),
        "coreApis": [str(x).strip() for x in (core_apis or []) if str(x).strip()],
        "thirdPartyDeps": deps_check,
        "derivedFrom": str(derived_from or "").strip(),
        "createdAt": time.time(),
        "approved": len(blocked) == 0,
        "guidance": (
            f"设计蓝图已登记：插件 {pid} 采用 {slot} 形态。"
            "请严格遵守：1) 复用 --gw-* 日/夜配色变量，禁止原生 alert/confirm/prompt；"
            "2) 严禁修改内核 server/ 与 web/ 文件；3) 数据加载与地图交互优先调用 window.GWSystem / window.GWSlots。"
        ),
    }
    _PLANS_DIR.mkdir(parents=True, exist_ok=True)
    (_PLANS_DIR / f"{pid}.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "plan": plan, "blockedDeps": blocked}


def scaffold_plugin(
    plugin_id: str,
    name: str,
    category: str = "扩展工具",
    description: str = "",
    author: str = "Developer",
    ui_slot: str = "dialog.modal",
    with_backend: bool = True,
) -> dict[str, Any]:
    _require_creator_mode()
    pid = _validate_plugin_id(plugin_id)
    slot = str(ui_slot or "dialog.modal").strip()
    if slot not in VALID_UI_SLOTS:
        slot = "dialog.modal"
    pdir = _target_plugins_root() / pid
    if pdir.exists():
        raise FileExistsError(f"插件目录已存在：{pid}，如需基于已有插件二次开发请使用「派生（Fork）」")
    pdir.mkdir(parents=True, exist_ok=True)

    cmd_id = f"{pid}.open"
    manifest = {
        "apiVersion": 1,
        "id": pid,
        "name": str(name or pid).strip(),
        "version": "1.0.0",
        "category": str(category or "扩展工具").strip(),
        "description": str(description or f"{name} 定制化扩展插件").strip(),
        "author": str(author or "Developer").strip(),
        "uiSlot": slot,
        "entry": "plugin.js",
        "styles": ["plugin.css"],
        "backend": "backend.py" if with_backend else "",
        "capabilities": ["ui.commands", "ui.ribbon"],
        "requires": [],
        "commands": [
            {
                "id": cmd_id,
                "title": str(name or pid).strip(),
                "category": str(category or "扩展工具").strip(),
                "icon": "sparkles",
                "status": "ready",
            }
        ],
        "ribbon": [
            {
                "tab": "拓展",
                "group": str(category or "扩展工具").strip(),
                "command": cmd_id,
                "icon": "sparkles",
            }
        ],
        "enabled": True,
    }
    (pdir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    plugin_js = f'''/* Auto-scaffolded GeoWorkspaceStudio Drop-In Plugin: {pid} */
(() => {{
  "use strict";
  const PLUGIN_ID = {json.dumps(pid)};
  const PLUGIN_NAME = {json.dumps(manifest["name"], ensure_ascii=False)};
  const COMMAND_ID = {json.dumps(cmd_id)};
  const UI_SLOT = {json.dumps(slot)};
  const MANIFEST = {json.dumps({
      "apiVersion": 1,
      "id": pid,
      "version": "1.0.0",
      "capabilities": ["ui.commands", "ui.ribbon"],
      "requires": [],
      "commands": manifest["commands"],
      "ribbon": manifest["ribbon"],
  }, ensure_ascii=False)};

  function buildBodyHtml() {{
    return (
      '<div class="gwp-root" data-plugin="' + PLUGIN_ID + '">' +
      '  <div class="gwp-hero">' +
      '    <div class="gwp-title">' + PLUGIN_NAME + '</div>' +
      '    <div class="gwp-sub">' + {json.dumps(manifest["description"], ensure_ascii=False)} + '</div>' +
      '  </div>' +
      '  <div class="gwp-body">' +
      '    <button type="button" class="gw-btn gw-primary" data-gwp-act="ping">测试插件后端连通</button>' +
      '    <div class="gwp-status" data-gwp-status>就绪</div>' +
      '  </div>' +
      '</div>'
    );
  }}

  function bindEvents(container) {{
    if (!container) return;
    const btn = container.querySelector('[data-gwp-act="ping"]');
    const st = container.querySelector('[data-gwp-status]');
    if (btn && st) {{
      btn.addEventListener("click", async () => {{
        st.textContent = "正在调用插件后端...";
        try {{
          const res = await window.GWPlugins.api(PLUGIN_ID, "ping", {{ method: "GET" }});
          st.textContent = "连通成功：" + (res.message || "OK");
        }} catch (err) {{
          st.textContent = "调用失败：" + String(err?.message || err);
        }}
      }});
    }}
  }}

  function openPluginSurface() {{
    if (window.GWSlots && UI_SLOT === "window.detached") {{
      const win = window.GWSlots.openWindow({{
        id: PLUGIN_ID,
        title: PLUGIN_NAME,
        width: 560,
        height: 420,
        html: buildBodyHtml(),
      }});
      bindEvents(win);
      return;
    }}
    if (window.GWSlots && UI_SLOT === "panel.right") {{
      const body = window.GWSlots.openRightPanel({{
        id: PLUGIN_ID,
        title: PLUGIN_NAME,
        html: buildBodyHtml(),
      }});
      bindEvents(body);
      return;
    }}
    if (window.GWSlots) {{
      const body = window.GWSlots.openDialog({{
        id: PLUGIN_ID,
        title: PLUGIN_NAME,
        width: 620,
        html: buildBodyHtml(),
      }});
      bindEvents(body);
    }}
  }}

  function register() {{
    if (!window.GWExtensions || typeof window.GWExtensions.install !== "function") {{
      setTimeout(register, 120);
      return;
    }}
    window.GWExtensions.install(MANIFEST, {{
      [COMMAND_ID]: openPluginSurface,
    }});
  }}
  register();
}})();
'''
    (pdir / "plugin.js").write_text(plugin_js, encoding="utf-8")

    plugin_css = f'''/* Scoped styles for {pid} (strictly uses authoritative --gw-* tokens from web/design-system.css) */
.gwp-root[data-plugin="{pid}"] {{
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--gw-text);
  font-size: 13px;
}}
.gwp-root[data-plugin="{pid}"] .gwp-hero {{
  padding: 12px 14px;
  border-radius: var(--gw-radius, 9px);
  background: var(--gw-panel-hi);
  border: 1px solid var(--gw-line);
}}
.gwp-root[data-plugin="{pid}"] .gwp-title {{
  font-size: 15px;
  font-weight: 600;
  color: var(--gw-text);
}}
.gwp-root[data-plugin="{pid}"] .gwp-sub {{
  margin-top: 4px;
  font-size: 12px;
  color: var(--gw-subtext);
}}
.gwp-root[data-plugin="{pid}"] .gwp-body {{
  display: flex;
  align-items: center;
  gap: 10px;
}}
.gwp-root[data-plugin="{pid}"] .gwp-status {{
  font-size: 12px;
  color: var(--gw-subtext);
}}
'''
    (pdir / "plugin.css").write_text(plugin_css, encoding="utf-8")

    if with_backend:
        backend_py = f'''"""Backend handler for GeoWorkspaceStudio plugin: {pid}."""
from __future__ import annotations

from typing import Any


def handle(method: str, subpath: str, query: dict, body: Any, ctx: Any) -> tuple[int, dict]:
    sub = str(subpath or "").strip("/")
    if method == "GET" and sub in ("", "ping", "health"):
        return 200, {{
            "ok": True,
            "pluginId": ctx.plugin_id,
            "message": "{manifest["name"]} 后端运行正常",
        }}
    return 404, {{"ok": False, "error": f"未知插件接口：{{method}} /{{sub}}"}}
'''
        (pdir / "backend.py").write_text(backend_py, encoding="utf-8")

    _mirror_to_release(pid)
    plugins = plugin_host.reload_plugins()
    return {"ok": True, "pluginId": pid, "path": str(pdir), "manifest": manifest, "plugins": plugins}


def write_plugin_file(plugin_id: str, rel_path: str, content: str) -> dict[str, Any]:
    _require_creator_mode()
    pid = _validate_plugin_id(plugin_id)
    target = _safe_plugin_file(pid, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(str(content), encoding="utf-8")
    _mirror_to_release(pid)
    return {"ok": True, "pluginId": pid, "relPath": rel_path, "bytes": target.stat().st_size}


def read_plugin_file(plugin_id: str, rel_path: str) -> dict[str, Any]:
    pid = _validate_plugin_id(plugin_id)
    target = _safe_plugin_file(pid, rel_path)
    if not target.is_file():
        # Fallback to read from any discovered plugin dir
        meta = plugin_host.get_plugin_meta(pid)
        if meta:
            alt = plugin_host._safe_rel(meta["_dir"], rel_path)
            if alt and alt.is_file():
                target = alt
    if not target.is_file():
        raise FileNotFoundError(f"文件不存在：{pid}/{rel_path}")
    return {"ok": True, "pluginId": pid, "relPath": rel_path, "content": target.read_text(encoding="utf-8", errors="replace")}


def fork_plugin(source_id: str, target_id: str, new_name: str = "", description: str = "") -> dict[str, Any]:
    _require_creator_mode()
    src_id = _validate_plugin_id(source_id)
    dst_id = _validate_plugin_id(target_id)
    if src_id == dst_id:
        raise ValueError("目标插件 ID 不能与源插件相同")
    src_meta = plugin_host.get_plugin_meta(src_id)
    if not src_meta:
        raise FileNotFoundError(f"未找到源插件：{src_id}")
    src_dir: Path = src_meta["_dir"]
    dst_dir = _target_plugins_root() / dst_id
    if dst_dir.exists():
        raise FileExistsError(f"目标插件目录已存在：{dst_id}")

    shutil.copytree(src_dir, dst_dir, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    manifest_path = dst_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    old_name = str(manifest.get("name") or src_id)
    manifest["id"] = dst_id
    manifest["name"] = str(new_name or f"{old_name} (派生)").strip()
    if description:
        manifest["description"] = str(description).strip()
    manifest["derivedFrom"] = {
        "id": src_id,
        "name": old_name,
        "version": str(manifest.get("version") or "1.0.0"),
        "forkedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # Safely rewrite plugin id string literals in plugin.js & plugin.css
    for fname in ("plugin.js", "plugin.css"):
        fpath = dst_dir / fname
        if fpath.is_file():
            txt = fpath.read_text(encoding="utf-8", errors="replace")
            txt = txt.replace(f'"{src_id}"', f'"{dst_id}"').replace(f"'{src_id}'", f"'{dst_id}'")
            fpath.write_text(txt, encoding="utf-8")

    _mirror_to_release(dst_id)
    plugins = plugin_host.reload_plugins()
    return {
        "ok": True,
        "sourceId": src_id,
        "pluginId": dst_id,
        "path": str(dst_dir),
        "manifest": manifest,
        "plugins": plugins,
        "message": f"已基于「{old_name}」派生新插件「{manifest['name']}」（源插件完全未受影响）",
    }


CORE_RIBBON_TABS = {"地图", "分析", "制图", "编辑", "视图", "插入"}

_FALLBACK_GW_TOKENS = {
    "--gw-bg", "--gw-panel", "--gw-panel-hi", "--gw-input", "--gw-line", "--gw-line-active",
    "--gw-text", "--gw-subtext", "--gw-brand", "--gw-accent", "--gw-good", "--gw-danger",
    "--gw-shadow", "--gw-radius", "--gw-gap", "--gw-font",
    "--gw-day-app", "--gw-day-chrome", "--gw-day-panel", "--gw-day-panel-subtle",
    "--gw-day-hover", "--gw-day-active", "--gw-day-border", "--gw-day-ink",
    "--gw-day-muted", "--gw-day-subtle", "--gw-day-link", "--gw-day-success",
    "--gw-day-danger", "--gw-day-focus",
}

_TOKEN_SUGGESTIONS = {
    "--gw-surface": "--gw-panel",
    "--gw-surface-2": "--gw-panel-hi 或 --gw-input",
    "--gw-border": "--gw-line",
    "--gw-muted": "--gw-subtext",
    "--gw-scrim": "rgba(3, 11, 23, 0.56) 或复用 .gw-backdrop",
}

_CORE_SERVER_MODULES = {
    "main", "mcp_gateway", "mcp_daemon", "mcp_optimizer", "plugin_host", "plugin_creator",
    "dev_mode_auth", "gw_data_manager", "diagnostics", "edit_sessions", "gis_core_client",
    "local_files", "project_runtime", "taizhou_warehouse", "knowledge_base", "skill_manager",
    "tailscale_manager",
}


def _collect_authoritative_gw_tokens() -> set[str]:
    tokens = set(_FALLBACK_GW_TOKENS)
    web_dir = plugin_host.ROOT / "web"
    for fname in ("design-system.css", "theme-day.css", "theme-night.css", "styles.css"):
        fp = web_dir / fname
        if fp.is_file():
            try:
                txt = fp.read_text(encoding="utf-8", errors="replace")
                for m in re.finditer(r"(--gw-[a-zA-Z0-9_-]+)\s*:", txt):
                    tokens.add(m.group(1))
            except Exception:
                pass
    return tokens


def validate_plugin(plugin_id: str) -> dict[str, Any]:
    pid = _validate_plugin_id(plugin_id)
    meta = plugin_host.get_plugin_meta(pid, include_disabled=True)
    if not meta:
        raise FileNotFoundError(f"未找到插件：{pid}")
    pdir: Path = meta["_dir"]
    issues: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []

    # 1. Check manifest & Ribbon tab boundary
    mf = pdir / "manifest.json"
    if not mf.is_file():
        issues.append({"file": "manifest.json", "message": "缺少 manifest.json"})
    else:
        try:
            m = json.loads(mf.read_text(encoding="utf-8"))
            if m.get("apiVersion") != 1:
                issues.append({"file": "manifest.json", "message": "apiVersion 必须为 1"})
            ribbon = m.get("ribbon")
            if isinstance(ribbon, list):
                for idx, item in enumerate(ribbon):
                    if isinstance(item, dict):
                        tab = str(item.get("tab") or "").strip()
                        if tab in CORE_RIBBON_TABS:
                            issues.append({
                                "file": "manifest.json",
                                "message": f"ribbon[{idx}].tab='{tab}' 越权占用核心 Tab，外置插件必须挂载在 '拓展' 页签下",
                            })
                        st = str(item.get("status") or "").strip()
                        if st == "limited":
                            issues.append({
                                "file": "manifest.json",
                                "message": f"ribbon[{idx}] 禁止使用 status='limited'，已实现请标 'ready'（不显示状态标签），未实现仅允许 'placeholder'（显示待开发）",
                            })
            commands = m.get("commands")
            if isinstance(commands, list):
                for idx, cmd in enumerate(commands):
                    if isinstance(cmd, dict):
                        st = str(cmd.get("status") or "").strip()
                        if st == "limited":
                            issues.append({
                                "file": "manifest.json",
                                "message": f"commands[{idx}] 禁止使用 status='limited'，请按实际实现改为 'ready' 或 'placeholder'",
                            })
                        if not str(cmd.get("description") or cmd.get("tooltip") or "").strip():
                            warnings.append({
                                "file": "manifest.json",
                                "message": f"commands[{idx}] 建议补充详尽的 description/tooltip 简介，供 GWTooltip 自定义悬浮卡展示",
                            })
        except Exception as ex:
            issues.append({"file": "manifest.json", "message": f"JSON 解析失败：{ex}"})

    # 2. Check plugin.js for banned native dialogs, GWExtensions.install signature & credential hygiene
    pjs = pdir / "plugin.js"
    if pjs.is_file():
        js_txt = pjs.read_text(encoding="utf-8", errors="replace")
        for banned in ("window.alert(", "alert(", "window.confirm(", "confirm(", "window.prompt(", "prompt("):
            if banned in js_txt:
                issues.append({"file": "plugin.js", "message": f"禁止使用原生浏览器弹窗 {banned}，请使用 GWSlots.openDialog 或 toast"})
        for core_tab in sorted(CORE_RIBBON_TABS):
            if re.search(rf"tab\s*:\s*[\'\"]{re.escape(core_tab)}[\'\"]", js_txt):
                issues.append({"file": "plugin.js", "message": f"plugin.js 中硬编码了核心 Ribbon 页签 tab: '{core_tab}'，外置插件必须挂载在 '拓展' 页签下"})
        if re.search(
            r"(?:backdrop|scrim|overlay)\s*\.\s*(?:addEventListener\s*\(\s*[\'\"](?:click|pointerdown|mousedown)[\'\"]|on(?:click|pointerdown|mousedown)\s*=)[\s\S]{0,180}?target\s*===\s*(?:backdrop|scrim|overlay)",
            js_txt,
        ):
            issues.append({
                "file": "plugin.js",
                "message": "禁止为模态遮罩层（backdrop/scrim/overlay）绑定点击关闭事件（易在框选拖出时误关且破坏弹窗唯一出口），仅允许通过关闭/取消按钮或 Esc 关闭",
            })
        if re.search(r"\b(?:setAttribute\s*\(\s*[\'\"]title[\'\"]|\stitle\s*=\s*[\'\"][^\'\"]+[\'\"])", js_txt):
            issues.append({
                "file": "plugin.js",
                "message": "禁止使用原生浏览器 title 属性（原生黄底黑字样式不符合工作站 UI），请改用 data-gw-tip-title / data-gw-tip-desc 或 window.GWTooltip.register",
            })
        if re.search(r"[\'\"](?:预研|待移植)[\'\"]", js_txt):
            issues.append({
                "file": "plugin.js",
                "message": "禁止使用 '预研'/'待移植' 状态标签；已实现功能不显示状态标识，未实现功能仅允许使用 '待开发'",
            })
        if "GWExtensions" not in js_txt:
            warnings.append({"file": "plugin.js", "message": "未检测到 GWExtensions.install(manifest, handlers) 注册调用"})
        if re.search(r"localStorage\.setItem\([^)]*(?:pass|pwd|secret|token)", js_txt, re.I):
            warnings.append({"file": "plugin.js", "message": "检测到向 localStorage 写入密码/口令，请改用安全连接配置或由用户每次输入"})
        if re.search(r"password\s*=\s*['\"][^'\"]{2,}['\"]", js_txt, re.I):
            warnings.append({"file": "plugin.js", "message": "检测到前端硬编码默认密码，请移除明文默认密码"})
    else:
        issues.append({"file": "plugin.js", "message": "缺少入口文件 plugin.js"})

    # 3. Check backend.py syntax & kernel private imports via AST
    bpy = pdir / "backend.py"
    if bpy.is_file():
        try:
            tree = ast.parse(bpy.read_text(encoding="utf-8", errors="replace"), filename=str(bpy))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        top = (alias.name or "").split(".")[0]
                        if top in _CORE_SERVER_MODULES:
                            warnings.append({
                                "file": "backend.py",
                                "message": f"直接 import 内核模块 '{alias.name}'（L{node.lineno}），可能影响 .gwplugin.zip 独立便携性，建议通过标准 ctx/公开接口解耦",
                            })
                elif isinstance(node, ast.ImportFrom):
                    top = (node.module or "").split(".")[0]
                    if top in _CORE_SERVER_MODULES:
                        priv = [a.name for a in node.names if a.name.startswith("_")]
                        if priv:
                            warnings.append({
                                "file": "backend.py",
                                "message": f"直接导入内核私有符号 {node.module}.{', '.join(priv)}（L{node.lineno}），内核重构时易失效，建议解耦",
                            })
                        else:
                            warnings.append({
                                "file": "backend.py",
                                "message": f"直接耦合内核模块 '{node.module}'（L{node.lineno}），建议保持插件独立可移植",
                            })
        except SyntaxError as ex:
            issues.append({"file": "backend.py", "message": f"Python 语法错误 (L{ex.lineno}): {ex.msg}"})

    # 4. Check CSS theme token usage against authoritative design-system.css tokens
    pcss = pdir / "plugin.css"
    if pcss.is_file():
        css_txt = pcss.read_text(encoding="utf-8", errors="replace")
        if "--gw-" not in css_txt:
            warnings.append({"file": "plugin.css", "message": "建议使用 --gw-* 主题变量以兼容日/夜间模式"})
        else:
            valid_tokens = _collect_authoritative_gw_tokens()
            used_tokens = sorted(set(re.findall(r"var\(\s*(--gw-[a-zA-Z0-9_-]+)", css_txt)))
            unknown = [t for t in used_tokens if t not in valid_tokens]
            for tok in unknown:
                sug = _TOKEN_SUGGESTIONS.get(tok)
                hint = f"，请改用 {sug}" if sug else "，请查阅 web/design-system.css 使用真实令牌（如 --gw-panel/--gw-panel-hi/--gw-input/--gw-line/--gw-text/--gw-subtext/--gw-brand）"
                issues.append({"file": "plugin.css", "message": f"引用了不存在的 CSS 令牌 {tok}{hint}"})
        # Guard against plugin modal backdrops being clipped by workstation .titlebar (z-index: 1250)
        for m_zi in re.finditer(r"([^{}]*(?:backdrop|scrim|modal-overlay)[^{}]*)\{[^}]*z-index\s*:\s*(\d+)", css_txt, re.I | re.S):
            zi_val = int(m_zi.group(2))
            if zi_val < 1300:
                sel_name = m_zi.group(1).strip().splitlines()[-1].strip()
                issues.append({
                    "file": "plugin.css",
                    "message": f"模态遮罩 {sel_name} 的 z-index={zi_val} 低于工作站顶栏 .titlebar (1250)，会导致弹窗顶部被遮挡，请设为 >= 2600（且 < 3000 以不遮挡 toast 与文件选择器）",
                })

    return {
        "ok": True,
        "pluginId": pid,
        "passed": len(issues) == 0,
        "issues": issues,
        "warnings": warnings,
    }


def export_plugin(plugin_id: str) -> dict[str, Any]:
    pid = _validate_plugin_id(plugin_id)
    meta = plugin_host.get_plugin_meta(pid, include_disabled=True)
    if not meta:
        raise FileNotFoundError(f"未找到插件：{pid}")
    pdir: Path = meta["_dir"]
    ver = str(meta.get("version") or "1.0.0")
    out_path = gw_data_manager.bucket_path("exports_staging", f"{pid}-{ver}.gwplugin.zip")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fp in pdir.rglob("*"):
            if fp.is_dir() or "__pycache__" in fp.parts or fp.suffix == ".pyc":
                continue
            rel = fp.relative_to(pdir).as_posix()
            zf.write(fp, arcname=f"{pid}/{rel}")
    gw_data_manager.register_artifact(out_path, "exports_staging", label=f"插件导出包 {pid} v{ver}", retain=True, source="plugin_creator")
    return {
        "ok": True,
        "pluginId": pid,
        "version": ver,
        "zipPath": str(out_path),
        "bytes": out_path.stat().st_size,
        "message": f"已导出便携插件包：{out_path.name}（解压至 plugins/ 目录即可即插即用）",
    }


def check_dep_compliance(package_spec: str) -> dict[str, Any]:
    raw = str(package_spec or "").strip()
    pkg_name = re.split(r"[=<>!~;\s\[]+", raw, maxsplit=1)[0].strip().lower()
    if not pkg_name or not re.fullmatch(r"[a-z0-9._-]+", pkg_name):
        return {"package": raw, "compliant": False, "reason": "无效 Python 包名"}
    known = KNOWN_OSS_PACKAGES.get(pkg_name)
    if known:
        lic = known["license"]
        ok = lic in ALLOWED_OSS_LICENSES and bool(known.get("domesticFriendly"))
        return {
            "package": raw,
            "name": pkg_name,
            "license": lic,
            "domesticFriendly": bool(known.get("domesticFriendly")),
            "compliant": ok,
            "note": known.get("note", ""),
            "reason": "符合开源协议与国产化/信创合规白名单" if ok else "许可证不在白名单内",
        }
    return {
        "package": raw,
        "name": pkg_name,
        "license": "UNKNOWN",
        "domesticFriendly": False,
        "compliant": False,
        "note": "未在内置开源国产化白名单中",
        "reason": f"包 {pkg_name} 未在预审开源国产化白名单中，需提供明确许可证（MIT/Apache-2.0/BSD/MulanPSL-2.0）并由用户人工确认后方可安装",
    }


def install_plugin_dep(plugin_id: str, package_spec: str, verified_license: str = "") -> dict[str, Any]:
    _require_creator_mode()
    pid = _validate_plugin_id(plugin_id)
    meta = plugin_host.get_plugin_meta(pid, include_disabled=True)
    if not meta:
        raise FileNotFoundError(f"未找到插件：{pid}")
    check = check_dep_compliance(package_spec)
    if not check.get("compliant"):
        lic = str(verified_license or "").strip()
        if lic in ALLOWED_OSS_LICENSES:
            check["license"] = lic
            check["compliant"] = True
            check["reason"] = f"已按声明的开源许可证 {lic} 放行"
        else:
            raise PermissionError(check.get("reason") or "依赖包未通过开源与国产化合规审查")

    pdir: Path = meta["_dir"]
    deps_dir = pdir / ".deps"
    deps_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable, "-m", "pip", "install",
        "--target", str(deps_dir),
        "--upgrade",
        "-i", DOMESTIC_PYPI_MIRRORS[0],
        "--trusted-host", "pypi.tuna.tsinghua.edu.cn",
        str(package_spec).strip(),
    ]
    cp = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=180,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if cp.returncode != 0:
        raise RuntimeError(f"安装依赖失败 (rc={cp.returncode})：{(cp.stderr or cp.stdout)[-500:]}")

    audit_file = pdir / "deps_audit.json"
    audit_list = []
    if audit_file.is_file():
        try:
            audit_list = json.loads(audit_file.read_text(encoding="utf-8"))
        except Exception:
            audit_list = []
    audit_list.append({
        "package": package_spec,
        "name": check.get("name"),
        "license": check.get("license"),
        "domesticMirror": DOMESTIC_PYPI_MIRRORS[0],
        "installedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    audit_file.write_text(json.dumps(audit_list, ensure_ascii=False, indent=2), encoding="utf-8")
    _mirror_to_release(pid)
    return {
        "ok": True,
        "pluginId": pid,
        "package": package_spec,
        "depsDir": str(deps_dir),
        "compliance": check,
        "message": f"已将开源依赖 {package_spec} 隔离安装至插件专属 .deps/ 目录（未污染内核环境）",
    }
