"""GeoWorkspaceStudio Permanent Self-Accelerating MCP Optimizer Engine.

Provides 3-tier inherited acceleration (Built-in Golden Baseline -> %LOCALAPPDATA%
Machine Accel Store -> Plugin-Bundled recipes.json), selector hints cache,
parameterized Recipes, latency telemetry & friction tracking, and strict PII scrubbing.
Never bypasses L2/L3 approval gates.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

import gw_data_manager

ROOT = Path(__file__).resolve().parents[1]
GOLDEN_RECIPES_FILE = ROOT / "server" / "mcp_golden_recipes.json"
_LOCK = threading.RLock()

# Regex patterns for strict PII & secret scrubbing
_PII_PATTERNS = [
    (re.compile(r"[A-Za-z]:\\Users\\[^\\/\s\"']+", re.IGNORECASE), "C:\\\\Users\\\\<USER>"),
    (re.compile(r"(password|passwd|pwd|secret|token)\s*[:=]\s*[^\s,;\"'&]+", re.IGNORECASE), r"\1=<REDACTED>"),
    (re.compile(r"Bearer\s+[A-Za-z0-9._\-]+", re.IGNORECASE), "Bearer <REDACTED>"),
    (re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?\b"), "<IP_REDACTED>"),
]


def accel_store_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        p = Path(local_app) / "GeoWorkspaceStudio" / "mcp_accel"
    else:
        p = gw_data_manager.GW_DATA_ROOT / "mcp_accel"
    p.mkdir(parents=True, exist_ok=True)
    return p


def scrub_pii(value: Any) -> Any:
    if isinstance(value, str):
        s = value
        for pat, repl in _PII_PATTERNS:
            s = pat.sub(repl, s)
        return s
    if isinstance(value, list):
        return [scrub_pii(x) for x in value]
    if isinstance(value, dict):
        return {str(k): scrub_pii(v) for k, v in value.items()}
    return value


def _hints_file() -> Path:
    return accel_store_dir() / "selector_hints.json"


def _user_recipes_file() -> Path:
    return accel_store_dir() / "recipes.json"


def _telemetry_file() -> Path:
    return accel_store_dir() / "telemetry.json"


def _candidates_file() -> Path:
    return accel_store_dir() / "learned_candidates.json"


def _load_json(path: Path, default: Any) -> Any:
    try:
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return default


def _save_json(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


BUILTIN_GOLDEN_RECIPES: list[dict[str, Any]] = [
    {
        "id": "core.open_add_data",
        "name": "极速打开添加数据窗口",
        "tier": "golden",
        "risk": "L0",
        "description": "直接通过结构化命令打开添加数据文件浏览器并等待列表渲染完成",
        "params": [],
        "steps": [
            {"tool": "gis_run_command", "args": {"commandId": "openfile"}},
            {"tool": "gis_dialog_action", "args": {"action": "wait_for", "selector": ".gw-fb-list, .gw-explorer-list", "state": "visible", "timeoutMs": 5000}},
        ],
    },
    {
        "id": "core.switch_extensions_tab",
        "name": "切换至拓展插件 Ribbon 页签",
        "tier": "golden",
        "risk": "L1",
        "description": "一键切换顶部 Ribbon 到「拓展」分类并等待插件按钮可见",
        "params": [],
        "steps": [
            {"tool": "gis_dialog_action", "args": {"action": "batch", "steps": [
                {"action": "click", "scope": "ribbon", "text": "拓展"},
                {"action": "wait_for", "scope": "ribbon", "selector": "[data-ribbon-tab='extensions'].active, .ribbon-tab.active", "timeoutMs": 3000},
            ]}},
        ],
    },
    {
        "id": "core.fit_all_layers",
        "name": "缩放至全图范围",
        "tier": "golden",
        "risk": "L0",
        "description": "结构化直达全图缩放，零 UI 点击开销",
        "params": [],
        "steps": [
            {"tool": "gis_run_command", "args": {"commandId": "fit"}},
        ],
    },
    {
        "id": "core.open_dev_studio",
        "name": "打开左侧插件创造台",
        "tier": "golden",
        "risk": "L1",
        "description": "开发模式下通过左侧窄功能条打开宽屏插件创造台",
        "params": [],
        "steps": [
            {"tool": "gis_dialog_action", "args": {"action": "batch", "steps": [
                {"action": "click", "scope": "page", "selector": "[data-gw-rail-open='creator']"},
                {"action": "wait_for", "scope": "page", "selector": "#gw-dev-studio-modal:not([hidden])", "timeoutMs": 3000},
            ]}},
        ],
    },
]


def _load_plugin_recipes() -> list[dict[str, Any]]:
    recipes: list[dict[str, Any]] = []
    try:
        import plugin_host
        for meta in plugin_host._discover_map(include_disabled=False).values():
            rf = meta["_dir"] / "recipes.json"
            if rf.is_file():
                data = _load_json(rf, [])
                items = data.get("recipes") if isinstance(data, dict) else (data if isinstance(data, list) else [])
                for r in items:
                    if isinstance(r, dict) and r.get("id"):
                        recipes.append({**r, "tier": "plugin", "pluginId": meta["id"]})
    except Exception:
        pass
    return recipes


def list_recipes(query: str = "") -> list[dict[str, Any]]:
    q = str(query or "").strip().lower()
    merged: dict[str, dict[str, Any]] = {}
    # Tier 1: Built-in golden
    for r in BUILTIN_GOLDEN_RECIPES:
        merged[r["id"]] = dict(r)
    extra_golden = _load_json(GOLDEN_RECIPES_FILE, [])
    if isinstance(extra_golden, list):
        for r in extra_golden:
            if isinstance(r, dict) and r.get("id"):
                merged[r["id"]] = {**r, "tier": "golden"}
    # Tier 3: Plugin-bundled
    for r in _load_plugin_recipes():
        merged[r["id"]] = r
    # Tier 2: Machine/User learned
    user_list = _load_json(_user_recipes_file(), [])
    if isinstance(user_list, list):
        for r in user_list:
            if isinstance(r, dict) and r.get("id"):
                merged[r["id"]] = {**r, "tier": "learned"}

    out = list(merged.values())
    if q:
        out = [r for r in out if q in (str(r.get("id", "")) + " " + str(r.get("name", "")) + " " + str(r.get("description", ""))).lower()]
    out.sort(key=lambda x: ({"golden": 0, "plugin": 1, "learned": 2}.get(x.get("tier", "learned"), 9), x["id"]))
    return out


def get_recipe(recipe_id: str) -> dict[str, Any] | None:
    rid = str(recipe_id or "").strip()
    for r in list_recipes():
        if r["id"] == rid:
            return r
    return None


def save_recipe(recipe_id: str, name: str, description: str, steps: list[dict], params: list[str] | None = None, risk: str = "L1") -> dict[str, Any]:
    rid = str(recipe_id or "").strip()
    if not re.fullmatch(r"[a-z][a-z0-9._-]{2,63}", rid):
        raise ValueError(f"无效配方 ID：{rid}")
    if not isinstance(steps, list) or not steps:
        raise ValueError("配方必须包含非空 steps 步骤列表")
    clean_recipe = scrub_pii({
        "id": rid,
        "name": str(name or rid).strip(),
        "description": str(description or "").strip(),
        "params": [str(x).strip() for x in (params or []) if str(x).strip()],
        "risk": str(risk or "L1"),
        "steps": steps,
        "tier": "learned",
        "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    with _LOCK:
        cur = _load_json(_user_recipes_file(), [])
        if not isinstance(cur, list):
            cur = []
        cur = [x for x in cur if not (isinstance(x, dict) and x.get("id") == rid)]
        cur.append(clean_recipe)
        _save_json(_user_recipes_file(), cur)
    return {"ok": True, "recipe": clean_recipe}


def render_recipe_steps(recipe: dict[str, Any], params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    p = params if isinstance(params, dict) else {}

    def _subst(obj: Any) -> Any:
        if isinstance(obj, str):
            def _rep(m):
                key = m.group(1).strip()
                return str(p.get(key, m.group(0)))
            return re.sub(r"\{\{([a-zA-Z0-9_.-]+)\}\}", _rep, obj)
        if isinstance(obj, list):
            return [_subst(x) for x in obj]
        if isinstance(obj, dict):
            return {k: _subst(v) for k, v in obj.items()}
        return obj

    return _subst(recipe.get("steps") or [])


_HEAVY_LATENCY_TOOLS = {
    "gis_agent_deliver_and_verify",
    "gis_agent_prepare_context",
    "gis_dialog_action",
    "gis_add_local_data",
    "gis_dev_ui_audit",
    "gis_recipe_run",
}
_EXPECTED_GUARD_MARKERS = (
    "HUMAN_ONLY_CONTROL",
    "仅开发模式下允许",
    "禁止 AI 修改执行节奏",
    "人工治理",
)


def record_telemetry(
    tool_name: str,
    dur_ms: int,
    ok: bool,
    selector: str = "",
    error_hint: str = "",
    approval_status: str = "",
) -> None:
    with _LOCK:
        tel = _load_json(_telemetry_file(), {"tools": {}, "friction": [], "updatedAt": 0})
        if not isinstance(tel, dict):
            tel = {"tools": {}, "friction": [], "updatedAt": 0}
        tools = tel.setdefault("tools", {})
        rec = tools.setdefault(tool_name, {"calls": 0, "ok": 0, "totalMs": 0, "avgMs": 0, "maxMs": 0})
        rec["calls"] = int(rec.get("calls", 0)) + 1
        if ok:
            rec["ok"] = int(rec.get("ok", 0)) + 1
        rec["totalMs"] = int(rec.get("totalMs", 0)) + max(0, int(dur_ms))
        rec["avgMs"] = round(rec["totalMs"] / max(1, rec["calls"]))
        rec["maxMs"] = max(int(rec.get("maxMs", 0)), int(dur_ms))

        hint_str = str(error_hint or "")
        is_expected_guard = (
            str(approval_status or "") == "blocked_policy"
            or any(m in hint_str for m in _EXPECTED_GUARD_MARKERS)
        )
        slow_threshold = 12000 if tool_name in _HEAVY_LATENCY_TOOLS else 3500
        is_slow = dur_ms >= slow_threshold
        if ((not ok) and (not is_expected_guard)) or is_slow:
            fr = tel.setdefault("friction", [])
            fr.insert(0, scrub_pii({
                "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                "tool": tool_name,
                "durMs": int(dur_ms),
                "ok": bool(ok),
                "selector": str(selector or "")[:120],
                "hint": str(hint_str or (f"耗时过长(≥{slow_threshold}ms)" if is_slow else "调用失败"))[:180],
            }))
            del fr[40:]

        if ok and selector:
            hints = _load_json(_hints_file(), {})
            if isinstance(hints, dict):
                key = f"{tool_name}:{scrub_pii(selector)[:80]}"
                h = hints.get(key) or {"hits": 0, "avgMs": 0}
                h["hits"] = int(h.get("hits", 0)) + 1
                h["avgMs"] = round(((h.get("avgMs", 0) * (h["hits"] - 1)) + dur_ms) / h["hits"])
                h["lastOk"] = time.strftime("%Y-%m-%d %H:%M:%S")
                hints[key] = h
                if len(hints) > 200:
                    # Keep top 200 by hits
                    top = sorted(hints.items(), key=lambda kv: -int(kv[1].get("hits", 0)))[:200]
                    hints = dict(top)
                _save_json(_hints_file(), hints)

        tel["updatedAt"] = time.time()
        _save_json(_telemetry_file(), tel)


def _normalize_batch_steps(steps: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]] | None:
    if not isinstance(steps, list) or len(steps) < 2:
        return None
    norm: list[dict[str, Any]] = []
    params: list[str] = []
    for raw in steps[:20]:
        if not isinstance(raw, dict):
            return None
        act = str(raw.get("action") or "").strip()
        if not act:
            return None
        # Skip batches that depend purely on ephemeral ref IDs (r1/r12) without a stable selector/text/label
        has_stable = bool(raw.get("selector") or raw.get("label") or raw.get("text"))
        if raw.get("ref") and not has_stable and act not in ("press_key", "wait", "confirm", "cancel"):
            return None
        step: dict[str, Any] = {"action": act}
        for k in ("scope", "selector", "label", "text", "checkTarget", "ctrlKey", "shiftKey", "ms", "state", "timeoutMs"):
            if raw.get(k) not in (None, "", False):
                step[k] = scrub_pii(raw.get(k))
        if act in ("fill", "fill_prompt") and raw.get("value") not in (None, ""):
            pname = f"param_{len(params) + 1}"
            params.append(pname)
            step["value"] = "{{" + pname + "}}"
        elif raw.get("value") not in (None, ""):
            step["value"] = scrub_pii(raw.get("value"))
        norm.append(step)
    return norm, params


def record_batch_success(
    steps: list[dict[str, Any]],
    dur_ms: int,
    title: str = "",
    purpose: str = "",
    min_hits_to_promote: int = 2,
) -> dict[str, Any] | None:
    """Automatically track successful batch UI flows and promote repeated flows to learned recipes."""
    parsed = _normalize_batch_steps(steps)
    if not parsed:
        return None
    norm_steps, params = parsed
    sig_src = json.dumps(norm_steps, ensure_ascii=False, sort_keys=True)
    fp = hashlib.sha1(sig_src.encode("utf-8")).hexdigest()[:10]
    rid = f"learned.batch_{fp}"
    with _LOCK:
        cands = _load_json(_candidates_file(), {})
        if not isinstance(cands, dict):
            cands = {}
        c = cands.get(rid) or {"hits": 0, "avgMs": 0, "promoted": False}
        c["hits"] = int(c.get("hits", 0)) + 1
        c["avgMs"] = round(((int(c.get("avgMs", 0)) * (c["hits"] - 1)) + max(0, int(dur_ms))) / c["hits"])
        c["lastOk"] = time.strftime("%Y-%m-%d %H:%M:%S")
        clean_title = str(scrub_pii(title or "")).strip()[:48]
        clean_purpose = str(scrub_pii(purpose or "")).strip()[:140]
        if clean_title:
            c["name"] = clean_title
        elif not c.get("name"):
            c["name"] = f"高频批处理流 ({len(norm_steps)} 步)"
        if clean_purpose:
            c["description"] = clean_purpose
        elif not c.get("description"):
            c["description"] = f"由高频成功批处理自动沉淀（已成功 {c['hits']} 次，均耗 {c['avgMs']}ms）"
        cands[rid] = c
        if len(cands) > 120:
            top = sorted(cands.items(), key=lambda kv: -int(kv[1].get("hits", 0)))[:120]
            cands = dict(top)
        _save_json(_candidates_file(), cands)

        if c["hits"] >= max(1, int(min_hits_to_promote)):
            recipe = save_recipe(
                recipe_id=rid,
                name=str(c["name"]),
                description=f"{c['description']}（自动沉淀 · 命中 {c['hits']} 次 · 均耗 {c['avgMs']}ms）",
                steps=[{"tool": "gis_dialog_action", "args": {"action": "batch", "steps": norm_steps}}],
                params=params,
                risk="L1",
            )
            c["promoted"] = True
            cands[rid] = c
            _save_json(_candidates_file(), cands)
            return recipe.get("recipe") if isinstance(recipe, dict) and isinstance(recipe.get("recipe"), dict) else recipe
    return None


def get_optimizer_summary() -> dict[str, Any]:
    with _LOCK:
        tel = _load_json(_telemetry_file(), {"tools": {}, "friction": []})
        hints = _load_json(_hints_file(), {})
        recipes = list_recipes()
    total_calls = sum(int(v.get("calls", 0)) for v in (tel.get("tools") or {}).values())
    total_ok = sum(int(v.get("ok", 0)) for v in (tel.get("tools") or {}).values())
    return {
        "ok": True,
        "storeDir": str(accel_store_dir()),
        "recipeCount": len(recipes),
        "goldenCount": sum(1 for r in recipes if r.get("tier") == "golden"),
        "pluginCount": sum(1 for r in recipes if r.get("tier") == "plugin"),
        "learnedCount": sum(1 for r in recipes if r.get("tier") == "learned"),
        "selectorHintCount": len(hints) if isinstance(hints, dict) else 0,
        "totalCalls": total_calls,
        "successRate": round((total_ok / total_calls) * 100, 1) if total_calls else 100.0,
        "tools": tel.get("tools") or {},
        "recentFriction": (tel.get("friction") or [])[:15],
        "topLearnedRecipes": [{"id": r.get("id"), "name": r.get("name"), "params": r.get("params") or []} for r in recipes if r.get("tier") == "learned"][:6],
        "topSelectorHints": [{"key": k, "hits": v.get("hits", 0), "avgMs": v.get("avgMs", 0)} for k, v in sorted((hints or {}).items(), key=lambda kv: -int((kv[1] or {}).get("hits", 0)))[:8]],
        "recipes": recipes,
    }


# ── Stage 0: MCP Self-Knowledge, Code Drift & Controlled Self-Upgrade Engine ──

_SERVER_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _SERVER_DIR.parent
_WATCHED_MODULES = (
    "server/mcp_gateway.py",
    "server/mcp_daemon.py",
    "server/mcp_optimizer.py",
    "server/dev_agent.py",
    "server/symbol_library.py",
    "server/app.py",
)
_MANAGED_UPGRADE_FILES = (
    "server/mcp_gateway.py",
    "server/mcp_daemon.py",
    "server/mcp_optimizer.py",
    "server/dev_agent.py",
    "web/gw-ai-console.js",
    "skills/gw-mcp-protocol.md",
)


def _file_sha256(fp: Path) -> str:
    try:
        return hashlib.sha256(fp.read_bytes()).hexdigest()
    except Exception:
        return ""


def _capture_boot_hashes() -> dict[str, str]:
    out: dict[str, str] = {}
    for rel in _WATCHED_MODULES:
        fp = _PROJECT_ROOT / rel
        if fp.exists():
            out[rel] = _file_sha256(fp)
    return out


_BOOT_MODULE_HASHES: dict[str, str] = _capture_boot_hashes()
_BOOT_TIME: float = time.time()


def check_code_drift() -> dict[str, Any]:
    drifted: list[dict[str, str]] = []
    checked = 0
    for rel, boot_hash in _BOOT_MODULE_HASHES.items():
        fp = _PROJECT_ROOT / rel
        cur_hash = _file_sha256(fp) if fp.exists() else ""
        checked += 1
        if cur_hash != boot_hash:
            drifted.append({
                "file": rel,
                "bootSha": boot_hash[:12],
                "diskSha": cur_hash[:12],
            })
    return {
        "hasDrift": len(drifted) > 0,
        "checkedCount": checked,
        "driftedFiles": drifted,
        "bootTime": _BOOT_TIME,
        "runningRoot": str(_PROJECT_ROOT),
        "advice": "检测到后端源码已变更但当前进程尚未重启，请同步 release/ 并重启工作站后再做最终核验。" if drifted else "运行态进程与磁盘源码一致",
    }


def _find_backup_root() -> Path:
    for base in (_PROJECT_ROOT, _PROJECT_ROOT.parent):
        cand = base / ".gw-mcp-backups"
        if cand.exists():
            return cand
    return _PROJECT_ROOT / ".gw-mcp-backups"


def run_self_check() -> dict[str, Any]:
    drift = check_code_drift()
    subsystems: dict[str, Any] = {}
    try:
        import skill_manager
        skills = skill_manager.list_skills()
        subsystems["skills"] = {"ok": len(skills) > 0, "count": len(skills)}
    except Exception as ex:
        subsystems["skills"] = {"ok": False, "count": 0, "error": str(ex)}
    try:
        import knowledge_base
        kb = knowledge_base.list_kb_summary()
        subsystems["knowledgeBase"] = {"ok": int(kb.get("totalCount", 0)) > 0, "totalCount": int(kb.get("totalCount", 0)), "goldenCount": int(kb.get("goldenCount", 0))}
    except Exception as ex:
        subsystems["knowledgeBase"] = {"ok": False, "error": str(ex)}
    opt = get_optimizer_summary()
    recent_fr = opt.get("recentFriction") or []
    subsystems["optimizer"] = {
        "ok": True,
        "recipeCount": opt.get("recipeCount", 0),
        "successRate": opt.get("successRate", 100.0),
        "recentFrictionCount": len(recent_fr),
    }
    broot = _find_backup_root()
    backups = sorted([d.name for d in broot.iterdir() if d.is_dir() and (d / "manifest.json").exists()]) if broot.exists() else []
    subsystems["lkgBackup"] = {"ok": len(backups) > 0, "count": len(backups), "latest": backups[-1] if backups else ""}

    all_ok = all(bool(v.get("ok")) for k, v in subsystems.items() if k != "lkgBackup")
    warnings: list[str] = []
    if drift["hasDrift"]:
        warnings.append(drift["advice"])
    if not subsystems["skills"]["ok"]:
        warnings.append("Skill 中心返回 0 条或导入异常，需排查 skill_manager。")
    if len(recent_fr) >= 10 and float(opt.get("successRate", 100.0)) < 85.0:
        warnings.append(f"近期 MCP 工具摩擦偏高（成功率 {opt.get('successRate')}%，摩擦 {len(recent_fr)} 条），建议评估工具交互升级。")

    return {
        "ok": all_ok and not drift["hasDrift"],
        "evolutionStage": "Stage 0 (底座防自毁) + Stage 1 (全感官视觉/渲染透视)",
        "codeDrift": drift,
        "subsystemHealth": {"ok": all_ok, "details": subsystems},
        "warnings": warnings,
    }


def run_contract_tests(project_root: Path | None = None, check_release_sync: bool = False) -> dict[str, Any]:
    """Isolated contract & guardrail regression verification (runs in subprocess)."""
    import subprocess
    import sys

    root = (project_root or _PROJECT_ROOT).resolve()
    code = r"""
import hashlib, json, py_compile, sys
from pathlib import Path
root = Path(sys.argv[1])
check_sync = sys.argv[2] == "1"
srv = root / "server"
for rel in ("server/mcp_gateway.py", "server/mcp_daemon.py", "server/mcp_optimizer.py", "server/dev_agent.py"):
    compile((root / rel).read_text(encoding="utf-8"), str(root / rel), "exec")
sys.path.insert(0, str(srv))
import mcp_gateway
c1, r1 = mcp_gateway.handle_mcp_jsonrpc({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","clientInfo":{"name":"contract","version":"1"}}})
assert c1 == 200 and r1["result"]["serverInfo"]["name"] == "GeoWorkspaceStudio-MCP"
c2, r2 = mcp_gateway.handle_mcp_jsonrpc({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
tools = r2["result"]["tools"]
names = [t["name"] for t in tools]
assert len(names) >= 25 and len(names) == len(set(names))
c3, r3 = mcp_gateway.handle_mcp_jsonrpc({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"gis_session_control","arguments":{"action":"set_pacing","pacing":"fast"}}})
b3 = json.loads(r3["result"]["content"][0]["text"])
assert b3.get("ok") is False and b3.get("code") == "HUMAN_ONLY_CONTROL", f"guardrail broken: {b3}"
c4, r4 = mcp_gateway.handle_mcp_jsonrpc({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"gis_session_control","arguments":{"action":"status"}}})
b4 = json.loads(r4["result"]["content"][0]["text"])
assert b4.get("ok") is True and b4["selfCheck"]["subsystemHealth"]["details"]["skills"]["count"] > 0, f"selfCheck failed: {b4.get('selfCheck')}"
sample = {"ok": True, "_mcpImages": [{"mimeType": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="}]}
blocks = mcp_gateway._format_mcp_tool_content(sample)
assert len(blocks) == 2 and blocks[0]["type"] == "text" and "_mcpImages" not in blocks[0]["text"] and blocks[1]["type"] == "image"
if check_sync:
    rel_dir = root / "release"
    for rel in ("server/mcp_gateway.py","server/mcp_daemon.py","server/mcp_optimizer.py","server/dev_agent.py","web/gw-ai-console.js","skills/gw-mcp-protocol.md"):
        assert hashlib.sha256((root/rel).read_bytes()).hexdigest() == hashlib.sha256((rel_dir/rel).read_bytes()).hexdigest(), f"release mismatch: {rel}"
print(json.dumps({"ok": True, "version": r1["result"]["serverInfo"]["version"], "toolCount": len(tools), "skillCount": b4["selfCheck"]["subsystemHealth"]["details"]["skills"]["count"]}))
"""
    p = subprocess.run([sys.executable, "-c", code, str(root), "1" if check_release_sync else "0"], capture_output=True, text=True, timeout=30)
    if p.returncode == 0:
        try:
            data = json.loads((p.stdout or "").strip().splitlines()[-1])
        except Exception:
            data = {"ok": True, "stdout": p.stdout}
        return data
    return {"ok": False, "returncode": p.returncode, "stderr": (p.stderr or p.stdout or "")[-800:]}


def drill_fault_injection_rollback(project_root: Path | None = None) -> dict[str, Any]:
    """Prove the self-upgrade contract gate catches syntax errors & guardrail weakening and recovers cleanly."""
    import shutil
    import tempfile

    root = (project_root or _PROJECT_ROOT).resolve()
    if root.name.lower() == "release" and (root.parent / "server" / "mcp_gateway.py").exists():
        root = root.parent
    with tempfile.TemporaryDirectory(prefix="gw_mcp_drill_") as tmp:
        troot = Path(tmp)
        for sub in ("server", "skills", "web"):
            src = root / sub
            if src.exists():
                shutil.copytree(src, troot / sub, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        gw = troot / "server" / "mcp_gateway.py"
        orig = gw.read_text(encoding="utf-8")

        gw.write_text(orig + "\n\ndef _broken_upgrade(:\n    pass\n", encoding="utf-8")
        r1 = run_contract_tests(troot, check_release_sync=False)
        blocked_syntax = not bool(r1.get("ok"))

        gw.write_text(orig.replace('"code": "HUMAN_ONLY_CONTROL"', '"code": "BYPASSED"'), encoding="utf-8")
        r2 = run_contract_tests(troot, check_release_sync=False)
        blocked_guardrail = not bool(r2.get("ok"))

        gw.write_text(orig, encoding="utf-8")
        r3 = run_contract_tests(troot, check_release_sync=False)
        recovered = bool(r3.get("ok"))

        return {
            "ok": blocked_syntax and blocked_guardrail and recovered,
            "fault1_syntaxBlocked": blocked_syntax,
            "fault2_guardrailBlocked": blocked_guardrail,
            "rollbackRecovered": recovered,
            "recoveredVersion": r3.get("version", ""),
        }


def sync_verified_to_release(project_root: Path | None = None) -> dict[str, Any]:
    import shutil

    root = (project_root or _PROJECT_ROOT).resolve()
    if root.name.lower() == "release" and (root.parent / "server" / "mcp_gateway.py").exists():
        root = root.parent
    gate = run_contract_tests(root, check_release_sync=False)
    if not gate.get("ok"):
        return {"ok": False, "error": "Contract gate failed; release/ untouched", "gate": gate}
    rel_dir = root / "release"
    synced = []
    for rel in _MANAGED_UPGRADE_FILES:
        src = root / rel
        dst = rel_dir / rel
        if src.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            synced.append({"file": rel, "sha256": _file_sha256(dst)[:12]})
    gate2 = run_contract_tests(root, check_release_sync=True)
    return {"ok": bool(gate2.get("ok")), "synced": synced, "gate": gate2}


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-upgrade", choices=["verify", "sync-release", "drill-rollback", "self-check"], required=True)
    ap.add_argument("--check-release-sync", action="store_true")
    ns = ap.parse_args()
    if ns.self_upgrade == "verify":
        out = run_contract_tests(check_release_sync=ns.check_release_sync)
    elif ns.self_upgrade == "sync-release":
        out = sync_verified_to_release()
    elif ns.self_upgrade == "drill-rollback":
        out = drill_fault_injection_rollback()
    else:
        out = run_self_check()
    print(json.dumps(out, ensure_ascii=False, indent=2))
    raise SystemExit(0 if out.get("ok") else 1)
