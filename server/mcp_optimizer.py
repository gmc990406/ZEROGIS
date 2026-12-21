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


def record_telemetry(tool_name: str, dur_ms: int, ok: bool, selector: str = "", error_hint: str = "") -> None:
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

        if (not ok) or dur_ms >= 3500:
            fr = tel.setdefault("friction", [])
            fr.insert(0, scrub_pii({
                "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                "tool": tool_name,
                "durMs": int(dur_ms),
                "ok": bool(ok),
                "selector": str(selector or "")[:120],
                "hint": str(error_hint or ("耗时过长" if dur_ms >= 3500 else "调用失败"))[:180],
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
