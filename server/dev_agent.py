"""GeoWorkspaceStudio Self-Contained Local Dev Agent (v1.0).

Zero-model deterministic orchestration layer residing exclusively inside
GeoWorkspaceStudio (no third MCP, zero coupling to external host MCPs).

Provides two high-level MCP Agent entrypoints:
1. prepare_context_brief: One-shot anti-blind-coding brief (runtime state,
   golden/local KB rules, recommended Skills, actionable dev issues, and
   redacted log/heartbeat triage).
2. deliver_and_verify: Delivery guard & read-only verification agent
   (dev<->release SHA256 diff classification, syntax & regression gates,
   byte-level release sync, smart frontend reload_ui vs backend restart-token
   decision, 4D UI audit, log delta scan, and sanitized episode recording).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from collections import Counter
from pathlib import Path
from typing import Any

import dev_mode_auth
import diagnostics
import gw_data_manager
import knowledge_base
import mcp_optimizer

try:
    import micro_models
except Exception:
    micro_models = None  # type: ignore[assignment]

SYNC_DIRS = ("server", "web", "plugins", "skills", "knowledge", "assets", "third_party/slyr_community")
SKIP_NAMES = {"__pycache__", ".pytest_cache", ".git", "node_modules", ".venv", ".deps"}
SKIP_SUFFIXES = {".pyc", ".pyo", ".tmp"}

CORE_JS_FILES = (
    "web/gw-ai-console.js",
    "web/ui-system.js",
    "web/file-browser-v05.js",
    "web/layer-tree-v10.js",
    "web/gw-dev-studio.js",
    "web/gw-symbol-workbench.js",
    "web/gw-decor07.js",
)

_RE_WIN_USER_PATH = re.compile(r"(?i)[A-Z]:\\Users\\[^\\\s\"']+\\")
_RE_IPV4 = re.compile(r"\b(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b")
_RE_SECRET = re.compile(
    r'(?i)(["\']?(?:password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie)["\']?\s*[:=]\s*)'
    r'(?:"[^"]*"|\'[^\']*\'|[^\s,;}]+)'
)


def redact_text(text: str, limit: int = 240) -> str:
    raw = str(text or "").replace("\r", " ").replace("\n", " ").strip()
    raw = _RE_SECRET.sub(r"\1[REDACTED]", raw)
    raw = _RE_WIN_USER_PATH.sub(lambda _: "<USER_HOME>\\", raw)
    raw = _RE_IPV4.sub("<LAN_IP>", raw)
    return raw[:limit]


def resolve_roots(anchor: Path | None = None) -> tuple[Path, Path]:
    """Return (dev_root, release_root) regardless of whether invoked from server/ or release/server/."""
    base = (anchor or Path(__file__).resolve().parent.parent).resolve()
    if base.name.lower() == "release" and (base.parent / "server" / "mcp_gateway.py").exists():
        return base.parent, base
    rel = base / "release"
    if rel.exists() and (rel / "server").exists():
        return base, rel
    return base, base


def _file_sha256(fp: Path) -> str:
    try:
        return hashlib.sha256(fp.read_bytes()).hexdigest()
    except Exception:
        return ""


def _iter_sync_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for rel_dir in SYNC_DIRS:
        src_root = root / rel_dir
        if not src_root.exists():
            continue
        for fp in src_root.rglob("*"):
            if fp.is_dir():
                continue
            if any(part in SKIP_NAMES for part in fp.parts):
                continue
            if fp.suffix.lower() in SKIP_SUFFIXES:
                continue
            files.append(fp)
    return files


def detect_release_diff(dev_root: Path | None = None, release_root: Path | None = None) -> dict[str, Any]:
    """Compare dev source tree against release\\ byte-for-byte across managed SYNC_DIRS."""
    d_root, r_root = (dev_root, release_root) if (dev_root and release_root) else resolve_roots()
    if d_root == r_root:
        return {
            "ok": True,
            "sameRoot": True,
            "devRoot": str(d_root),
            "releaseRoot": str(r_root),
            "changedCount": 0,
            "changedFiles": [],
            "backendFiles": [],
            "frontendFiles": [],
            "otherFiles": [],
            "scope": "no_changes",
        }
    changed: list[str] = []
    backend: list[str] = []
    frontend: list[str] = []
    other: list[str] = []
    for src in _iter_sync_files(d_root):
        rel = src.relative_to(d_root)
        rel_posix = rel.as_posix()
        dst = r_root / rel
        if (not dst.exists()) or (_file_sha256(src) != _file_sha256(dst)):
            changed.append(rel_posix)
            if rel_posix.startswith("server/"):
                backend.append(rel_posix)
            elif rel_posix.startswith("web/") or rel_posix.startswith("plugins/"):
                frontend.append(rel_posix)
            else:
                other.append(rel_posix)
    if backend:
        scope = "backend_touched"
    elif frontend or other:
        scope = "frontend_or_assets_only"
    else:
        scope = "no_changes"
    return {
        "ok": True,
        "sameRoot": False,
        "devRoot": str(d_root),
        "releaseRoot": str(r_root),
        "changedCount": len(changed),
        "changedFiles": changed[:60],
        "backendFiles": backend[:30],
        "frontendFiles": frontend[:30],
        "otherFiles": other[:30],
        "scope": scope,
    }


def scan_recent_logs(log_dir: Path | None = None, max_lines: int = 240) -> dict[str, Any]:
    """Read-only tail scan of daily structured logs (never writes to logs/)."""
    ldir = Path(log_dir) if log_dir else diagnostics.log_directory()
    if not ldir.exists():
        return {"ok": True, "logDir": str(ldir), "file": "", "scannedLines": 0, "errorCount": 0, "warningCount": 0, "heartbeatStalls": 0, "topIssues": []}
    candidates = sorted(
        [p for p in ldir.glob("*.jsonl") if p.is_file()],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not candidates:
        return {"ok": True, "logDir": str(ldir), "file": "", "scannedLines": 0, "errorCount": 0, "warningCount": 0, "heartbeatStalls": 0, "topIssues": []}
    latest = candidates[0]
    try:
        size = latest.stat().st_size
        with latest.open("rb") as fh:
            if size > 262144:
                fh.seek(size - 262144)
            raw = fh.read().decode("utf-8", errors="ignore")
        lines = [ln for ln in raw.splitlines() if ln.strip()][-max_lines:]
    except Exception as ex:
        return {"ok": False, "logDir": str(ldir), "file": latest.name, "error": str(ex)}

    err_cnt = 0
    warn_cnt = 0
    stall_cnt = 0
    abnormal: list[tuple[str, str, str, str, str]] = []
    for ln in lines:
        try:
            obj = json.loads(ln)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        lvl = str(obj.get("level") or "").upper()
        comp = str(obj.get("component") or obj.get("source") or "unknown")
        evt = str(obj.get("event") or obj.get("code") or "")
        msg = redact_text(str(obj.get("message") or obj.get("msg") or ""), limit=140)
        if "HEARTBEAT" in evt.upper() or "STALL" in evt.upper() or "HANG" in evt.upper() or "心跳" in msg:
            if lvl in ("WARNING", "ERROR", "CRITICAL"):
                stall_cnt += 1
        if lvl in ("ERROR", "CRITICAL"):
            err_cnt += 1
            summary = f"{evt}: {msg}" if evt else msg
            feat = micro_models.format_log_feature_text(lvl, comp, evt, msg) if micro_models else summary
            abnormal.append((lvl, comp, summary, feat, evt))
        elif lvl == "WARNING":
            warn_cnt += 1
            summary = f"{evt}: {msg}" if evt else msg
            feat = micro_models.format_log_feature_text(lvl, comp, evt, msg) if micro_models else summary
            abnormal.append((lvl, comp, summary, feat, evt))

    engine = "rule_fallback"
    noise_filtered = 0
    class_breakdown: dict[str, int] = {}
    top_issues: list[dict[str, Any]] = []

    log_model = None
    if micro_models is not None and abnormal:
        try:
            kb_entries = (knowledge_base.query_kb(limit=120).get("entries") or [])
            log_model = micro_models.get_log_triage_model(gw_data_manager.GW_DATA_ROOT / "models", kb_entries)
        except Exception:
            log_model = None

    if log_model is not None and abnormal:
        try:
            preds = log_model.predict([row[3] for row in abnormal])
            engine = "micro_model"
            real_buckets: Counter[tuple[str, str, str, str]] = Counter()
            noise_buckets: Counter[tuple[str, str, str, str]] = Counter()
            bucket_meta: dict[tuple[str, str, str, str], dict[str, Any]] = {}
            cls_counter: Counter[str] = Counter()
            for (lvl, comp, summary, _feat, _evt), pred in zip(abnormal, preds):
                cat = str(pred.get("label") or "runtime_warning")
                cls_counter[cat] += 1
                key = (lvl, comp, summary, cat)
                if key not in bucket_meta:
                    bucket_meta[key] = {
                        "confidence": pred.get("confidence"),
                        "kbHint": pred.get("kbHint"),
                    }
                if cat == "restart_noise":
                    noise_filtered += 1
                    noise_buckets[key] += 1
                else:
                    real_buckets[key] += 1
            class_breakdown = dict(cls_counter)
            for k, c in real_buckets.most_common(8):
                meta = bucket_meta.get(k) or {}
                item = {
                    "level": k[0],
                    "component": k[1],
                    "summary": k[2],
                    "category": k[3],
                    "count": c,
                }
                if meta.get("confidence") is not None:
                    item["confidence"] = meta["confidence"]
                if meta.get("kbHint"):
                    item["kbHint"] = meta["kbHint"]
                top_issues.append(item)
            if len(top_issues) < 8:
                for k, c in noise_buckets.most_common(8 - len(top_issues)):
                    meta = bucket_meta.get(k) or {}
                    item = {
                        "level": k[0],
                        "component": k[1],
                        "summary": k[2],
                        "category": k[3],
                        "count": c,
                    }
                    if meta.get("confidence") is not None:
                        item["confidence"] = meta["confidence"]
                    top_issues.append(item)
            micro_models.record_inference_stat(
                gw_data_manager.GW_DATA_ROOT / "models",
                "log_triage",
                calls=1,
                noiseFiltered=noise_filtered,
                realIssues=max(0, len(abnormal) - noise_filtered),
            )
        except Exception:
            engine = "rule_fallback"
            noise_filtered = 0
            class_breakdown = {}
            top_issues = []

    if engine == "rule_fallback":
        buckets: Counter[tuple[str, str, str]] = Counter()
        for lvl, comp, summary, _feat, _evt in abnormal:
            buckets[(lvl, comp, summary)] += 1
        top_issues = [
            {"level": k[0], "component": k[1], "summary": k[2], "count": c}
            for k, c in buckets.most_common(8)
        ]

    noise_ratio = round(noise_filtered / len(abnormal), 4) if abnormal else 0.0
    return {
        "ok": True,
        "engine": engine,
        "logDir": str(ldir),
        "file": latest.name,
        "scannedLines": len(lines),
        "errorCount": err_cnt,
        "warningCount": warn_cnt,
        "heartbeatStalls": stall_cnt,
        "noiseFiltered": noise_filtered,
        "noiseRatio": noise_ratio,
        "classBreakdown": class_breakdown,
        "topIssues": top_issues,
    }


def _pending_issues_file() -> Path:
    d = gw_data_manager.bucket_path("dev_audit")
    d.mkdir(parents=True, exist_ok=True)
    return d / "pending_issues.jsonl"


def spool_pending_issues(items: list[dict[str, Any]]) -> int:
    """Buffer dev self-check issues when temporarily outside dev mode so none are dropped."""
    if not items:
        return 0
    fp = _pending_issues_file()
    cnt = 0
    try:
        with fp.open("a", encoding="utf-8") as f:
            for it in items:
                if not isinstance(it, dict) or not str(it.get("title") or "").strip():
                    continue
                f.write(json.dumps(it, ensure_ascii=False) + "\n")
                cnt += 1
    except Exception:
        return 0
    return cnt


def count_pending_issues() -> int:
    fp = _pending_issues_file()
    if not fp.exists():
        return 0
    try:
        return sum(1 for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip())
    except Exception:
        return 0


def flush_pending_issues() -> int:
    """Flush buffered pending_issues.jsonl into persistent issues.json once dev mode is active."""
    if not dev_mode_auth.any_dev_mode_active():
        return 0
    fp = _pending_issues_file()
    if not fp.exists():
        return 0
    try:
        lines = [ln.strip() for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
    except Exception:
        return 0
    if not lines:
        return 0
    import mcp_gateway
    flushed = 0
    for ln in lines:
        try:
            obj = json.loads(ln)
            if isinstance(obj, dict) and obj.get("title"):
                mcp_gateway.report_dev_issue(obj)
                flushed += 1
        except Exception:
            continue
    try:
        fp.unlink(missing_ok=True)
    except Exception:
        pass
    return flushed


def _normalize_dev_issue(raw: dict[str, Any], default_source: str = "agent_deliver") -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    ttl = str(raw.get("title") or "").strip()[:160]
    msg = str(raw.get("message") or ttl).strip()[:800]
    if not ttl or not msg:
        return None
    cat = str(raw.get("category") or raw.get("kind") or "bug").strip()[:32] or "bug"
    sev = str(raw.get("severity") or "medium").strip().lower()[:16]
    if sev not in ("high", "medium", "low", "error", "warn"):
        sev = "medium"
    return {
        "title": ttl,
        "message": msg,
        "category": cat,
        "kind": cat,
        "severity": sev,
        "source": str(raw.get("source") or default_source).strip()[:120],
        "reproSteps": str(raw.get("reproSteps") or "").strip()[:2000],
        "expected": str(raw.get("expected") or "").strip()[:1000],
        "actual": str(raw.get("actual") or msg).strip()[:1000],
        "rootCause": str(raw.get("rootCause") or f"由 Local Dev Agent 自动捕获或交付时顺手上报：{msg[:160]}").strip()[:800],
        "proposal": str(raw.get("proposal") or "定位根因并修复后，调用 gis_agent_deliver_and_verify 复核验收").strip()[:800],
        "riskNote": str(raw.get("riskNote") or "").strip()[:400],
        "confidence": str(raw.get("confidence") or "high").strip()[:16],
    }


def _episode_file() -> Path:
    return gw_data_manager.GW_DATA_ROOT / "dev_agent" / "episodes.jsonl"


def record_episode(episode: dict[str, Any]) -> dict[str, Any]:
    """Append a sanitized structured episode to GW-Data/dev_agent/episodes.jsonl for future micro-model flywheel."""
    ep_id = str(episode.get("episodeId") or f"ep_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}")
    payload = {
        "episodeId": ep_id,
        "ts": round(time.time(), 3),
        "action": str(episode.get("action") or "deliver_and_verify"),
        "mode": str(episode.get("mode") or "check_only"),
        "scope": str(episode.get("scope") or "unknown"),
        "ok": bool(episode.get("ok", True)),
        "module": str(episode.get("module") or "")[:48],
        "intent": redact_text(str(episode.get("intent") or ""), limit=180),
        "changedCount": int(episode.get("changedCount") or 0),
        "changedFiles": [str(x)[:120] for x in (episode.get("changedFiles") or [])[:20]],
        "backendTouched": bool(episode.get("backendTouched", False)),
        "restartRequired": bool(episode.get("restartRequired", False)),
        "reloadedUi": bool(episode.get("reloadedUi", False)),
        "uiAuditFindings": int(episode.get("uiAuditFindings") or 0),
        "uiFindingsSample": [redact_text(str(x), limit=140) for x in (episode.get("uiFindingsSample") or [])[:5]],
        "logErrorCount": int(episode.get("logErrorCount") or 0),
        "logTopIssues": [redact_text(str(x), limit=140) for x in (episode.get("logTopIssues") or [])[:5]],
        "heartbeatStalls": int(episode.get("heartbeatStalls") or 0),
        "contractPassed": episode.get("contractPassed"),
        "acceptance": episode.get("acceptance") if isinstance(episode.get("acceptance"), dict) else None,
        "notes": redact_text(str(episode.get("notes") or ""), limit=200),
    }
    try:
        fp = _episode_file()
        fp.parent.mkdir(parents=True, exist_ok=True)
        with fp.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(payload, ensure_ascii=False) + "\n")
        try:
            maybe_trigger_auto_retrain(reason="episode")
        except Exception:
            pass
        return {"ok": True, "episodeId": ep_id, "path": str(fp)}
    except Exception as ex:
        return {"ok": False, "episodeId": ep_id, "error": str(ex)}


def prepare_context_brief(
    *,
    module: str = "",
    intent: str = "",
    include_logs: bool = True,
    ui_snapshot: dict[str, Any] | None = None,
    dev_issues: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """One-shot anti-blind-coding context brief for external LLMs & local workflows."""
    mod = str(module or "").strip()
    want = str(intent or "").strip()

    seen_ids: set[str] = set()
    rules: list[dict[str, str]] = []

    def _collect_kb(q_mod: str = "", q_text: str = "", limit: int = 8) -> None:
        res = knowledge_base.query_kb(module=q_mod, query=q_text, limit=limit)
        for e in (res.get("entries") or []):
            eid = str(e.get("id") or e.get("title") or "")
            if not eid or eid in seen_ids:
                continue
            seen_ids.add(eid)
            rules.append({
                "id": eid,
                "module": str(e.get("module") or ""),
                "kind": str(e.get("kind") or ""),
                "title": str(e.get("title") or ""),
                "rule": str(e.get("rule") or "")[:360],
            })

    _collect_kb(q_mod="ai_thinking_discipline", limit=6)
    if mod:
        _collect_kb(q_mod=mod, limit=8)
    if want:
        _collect_kb(q_text=want, limit=6)

    kb_ranker_engine = "rule_fallback"
    if micro_models is not None and (want or mod):
        try:
            kb_model = micro_models.get_kb_ranker_model(gw_data_manager.GW_DATA_ROOT / "models")
            if kb_model is not None:
                kb_ranker_engine = "micro_model"
                ranked_ids = kb_model.rank_ids(want, mod, top_k=6)
                if ranked_ids:
                    all_entries = (knowledge_base.query_kb(limit=200).get("entries") or [])
                    by_id = {str(e.get("id") or e.get("title") or ""): e for e in all_entries}
                    kb_added = 0
                    for rid in ranked_ids:
                        if rid in seen_ids or rid not in by_id:
                            continue
                        e = by_id[rid]
                        seen_ids.add(rid)
                        kb_added += 1
                        rules.append({
                            "id": rid,
                            "module": str(e.get("module") or ""),
                            "kind": str(e.get("kind") or ""),
                            "title": str(e.get("title") or ""),
                            "rule": str(e.get("rule") or "")[:360],
                            "source": "kb_ranker",
                        })
                    micro_models.record_inference_stat(gw_data_manager.GW_DATA_ROOT / "models", "kb_ranker", calls=1, supplemented=kb_added)
        except Exception:
            kb_ranker_engine = "rule_fallback"

    skills_rec: list[dict[str, str]] = []
    try:
        import skill_manager
        rec = skill_manager.recommend_skills(want or mod) if (want or mod) else skill_manager.list_skills()[:5]
        for s in rec[:5]:
            skills_rec.append({
                "id": str(s.get("id") or ""),
                "name": str(s.get("name") or ""),
                "category": str(s.get("category") or ""),
            })
    except Exception:
        pass

    snap = ui_snapshot if isinstance(ui_snapshot, dict) else {}
    layers = snap.get("layers") if isinstance(snap.get("layers"), list) else []
    state_summary = {
        "doc": snap.get("doc") or "",
        "theme": snap.get("theme") or "",
        "activeRibbonTab": snap.get("activeRibbonTab") or "",
        "activeTool": snap.get("activeTool") or "",
        "layerCount": len(layers),
        "layers": [
            {"name": l.get("name"), "type": l.get("type"), "count": l.get("count"), "crs": l.get("crs"), "visible": l.get("visible")}
            for l in layers[:8]
        ],
        "openDialogs": snap.get("openDialogs") or [],
        "rightDock": snap.get("rightDock") or {},
        "layoutActive": bool((snap.get("layout") or {}).get("active")),
        "editorActive": bool((snap.get("editor") or {}).get("active")),
        "viewport": snap.get("viewport") or {},
    }

    self_chk = mcp_optimizer.run_self_check()
    rel_diff = detect_release_diff()
    log_triage = scan_recent_logs() if include_logs else None

    issues_list = (dev_issues or {}).get("issues") if isinstance(dev_issues, dict) else []
    compact_issues = [
        {"id": x.get("id"), "status": x.get("status"), "severity": x.get("severity"), "title": x.get("title")}
        for x in (issues_list or [])[:10]
    ]

    change_impact: dict[str, Any] | None = None
    matched_fixes: list[dict[str, Any]] = []
    if micro_models is not None:
        mdir = gw_data_manager.GW_DATA_ROOT / "models"
        try:
            changed_files = list(rel_diff.get("changedFiles") or [])
            imp_model = micro_models.get_change_impact_ranker(mdir)
            if imp_model is not None and changed_files:
                change_impact = imp_model.predict_impact(changed_files, top_k=5)
                micro_models.record_inference_stat(
                    mdir,
                    "change_impact_ranker",
                    calls=1,
                    highRiskFlagged=1 if change_impact.get("riskLevel") == "high" else 0,
                    recommendations=len(change_impact.get("recommendedTests") or []),
                )
        except Exception:
            pass
        try:
            rec_model = micro_models.get_error_recipe_matcher(mdir)
            if rec_model is not None:
                err_parts: list[str] = []
                for ti in ((log_triage or {}).get("topIssues") or [])[:3]:
                    if str(ti.get("category") or "") == "restart_noise":
                        continue
                    err_parts.append(str(ti.get("summary") or ti.get("code") or ""))
                for ci in compact_issues[:2]:
                    err_parts.append(str(ci.get("title") or ""))
                if not err_parts and want:
                    err_parts.append(want)
                q_err = " ".join(p for p in err_parts if p).strip()
                if q_err:
                    matched_fixes = rec_model.match(q_err, module=mod, top_k=3)
                    micro_models.record_inference_stat(mdir, "error_recipe_matcher", calls=1, matched=len(matched_fixes))
        except Exception:
            pass

    ep_res = record_episode({
        "action": "prepare_context",
        "mode": "read_only",
        "scope": rel_diff.get("scope") or "no_changes",
        "ok": True,
        "module": mod or "all",
        "intent": want,
        "changedCount": rel_diff.get("changedCount", 0),
        "changedFiles": (rel_diff.get("changedFiles") or [])[:20],
        "logErrorCount": (log_triage or {}).get("errorCount", 0),
        "logTopIssues": [f"[{x.get('level')}] {x.get('component')}: {x.get('summary')}" for x in ((log_triage or {}).get("topIssues") or [])[:5]],
        "heartbeatStalls": (log_triage or {}).get("heartbeatStalls", 0),
        "notes": f"{want[:80] + ' · ' if want else ''}模块={mod or 'all'} · 召回 KB {len(rules)} 条 · Skill {len(skills_rec)} 个",
    })

    base_dir = gw_data_manager.GW_DATA_ROOT / "ui_gate" / "baselines"
    existing_baselines = sorted(p.stem for p in base_dir.glob("*.png")) if base_dir.exists() else []
    impact_ui_cases = list((change_impact or {}).get("uiGateCases") or [])
    if not impact_ui_cases:
        low_mi = f"{mod} {want}".lower()
        if any(k in low_mi for k in ("symbol", "符号", "color", "取色")):
            impact_ui_cases = ["main", "symbol_workbench", "symbol_editor"]
        elif any(k in low_mi for k in ("layout", "制图", "布局")):
            impact_ui_cases = ["main", "layout"]
        else:
            impact_ui_cases = ["main"]

    active_plan = _load_active_plan()
    cur_stage = "plan" if not active_plan else (
        "deliver" if all(s.get("status") == "verified" for s in (active_plan.get("slices") or [])) else "slice_verify"
    )
    stage_tips = micro_models.recommend_stage_tools(cur_stage, want) if (micro_models is not None and hasattr(micro_models, "recommend_stage_tools")) else {"stage": cur_stage, "tools": []}

    prepare_proof = _record_prepare_proof(mod or "(all)", want)
    work_contract = {
        "stageOrder": ["1.prepare(gis_agent_prepare_context开单)", "2.plan(复杂改动先gis_dev_plan)", "3.build+notepad(记事本开启时同步中文思考)", "4.deliver(sync_and_verify后置热刷验图+0运行时报错才签章)"],
        "currentStage": cur_stage,
        "affectedUiGateCases": impact_ui_cases,
        "existingBaselines": existing_baselines,
        "prepareProof": prepare_proof,
        "hardGates": [
            "同步前硬门禁1：上次 gateSeal 后必须先调用 gis_agent_prepare_context 开单",
            "同步前硬门禁2：改动>=3文件、新增文件或跨前后端时，必须先调用 gis_dev_plan(create) 立新计划",
            "同步前硬门禁3：当记事本(gw.ai-notepad)处于打开态时，必须先写入本轮中文思考（免审批直通）",
            "同步前硬门禁4：全量 Python/JS（含 plugins/**/*.js）语法、manifest 校验、禁用原生 alert/confirm/prompt 与 CSS z-index 令牌门禁必须通过",
            "同步后封签硬门禁：热刷后 4D 高危=0、runtimeErrorCount=0 且针对新代码的无头 UI 回归通过，才允许签发 gateSeal",
        ],
    }
    subagent_protocol = {
        "guiWriteLeaseRule": "桌面 GUI 窗口与源码写操作仅允许主控 Builder 单线程持有，严禁多个子进程并发点击窗口或同时改同一文件。",
        "recommendedSubagents": [
            {
                "role": "Explorer（只读调研子进程，可并行 1-2 个）",
                "permission": "strict_read_only",
                "when": "涉及新功能/跨模块改造/移植旧系统（>=3 文件或未知方向）",
                "task": "并行检索既有源码实现、gis_kb_query 避坑铁律与真实数据 Schema，汇齐后再由 Builder 动笔。",
            },
            {
                "role": "Verifier（独立视觉与回归验收子进程）",
                "permission": "no_code_edit",
                "when": "每个切片完成或最终交付前",
                "task": "不带 Builder 写码先入为主偏见，独立核验 capture_visual 真实图像、gis_ui_gate_run（Playwright+pixelmatch+axe-core）与 4D 报告；若宿主不支持子进程，直接调用 gis_ui_gate_run 由软件本地无头进程充当客观裁判。",
            },
        ],
    }

    return {
        "ok": True,
        "agent": "GeoWorkspaceStudio-LocalDevAgent-v1",
        "episode": ep_res,
        "module": mod or "(all)",
        "intent": want,
        "activePlan": active_plan,
        "workContract": work_contract,
        "subagentProtocol": subagent_protocol,
        "stageAwareMcpTips": stage_tips,
        "runtimeSummary": state_summary,
        "selfCheck": {
            "ok": self_chk.get("ok"),
            "codeDrift": self_chk.get("codeDrift"),
            "warnings": self_chk.get("warnings") or [],
        },
        "releaseSyncStatus": {
            "scope": rel_diff.get("scope"),
            "changedCount": rel_diff.get("changedCount", 0),
            "backendFiles": rel_diff.get("backendFiles") or [],
            "frontendFiles": rel_diff.get("frontendFiles") or [],
        },
        "changeImpact": change_impact,
        "matchedFixes": matched_fixes,
        "kbRulesCount": len(rules),
        "kbRankerEngine": kb_ranker_engine,
        "kbRules": rules,
        "recommendedSkills": skills_rec,
        "actionableDevIssues": compact_issues,
        "logTriage": log_triage,
        "nextActionHint": (
            "上下文简报已齐备（已自动覆盖防盲写前置检查）；改完代码后直接调用 "
            "gis_agent_deliver_and_verify(mode='sync_and_verify') 自动完成语法检查、release 同步与体检。"
        ),
    }


def _check_syntax_gates(dev_root: Path) -> dict[str, Any]:
    py_files = sorted((dev_root / "server").glob("*.py"))
    plugins_dir = dev_root / "plugins"
    if plugins_dir.is_dir():
        for pf in sorted(plugins_dir.glob("*/*.py")):
            if pf.parent.name.startswith("."):
                continue
            py_files.append(pf)
    py_errors: list[str] = []
    for f in py_files:
        try:
            compile(f.read_text(encoding="utf-8-sig"), str(f), "exec")
        except Exception as ex:
            py_errors.append(f"{f.relative_to(dev_root).as_posix()}: {ex}")

    js_targets: list[Path] = []
    for rel in CORE_JS_FILES:
        fp = dev_root / rel
        if fp.exists():
            js_targets.append(fp)
    if plugins_dir.is_dir():
        for jf in sorted(plugins_dir.glob("*/*.js")):
            if jf.parent.name.startswith("."):
                continue
            js_targets.append(jf)
    js_checked = 0
    js_errors: list[str] = []
    node_exe = shutil.which("node")
    if node_exe:
        for fp in js_targets:
            try:
                r = subprocess.run([node_exe, "--check", str(fp)], capture_output=True, text=True, timeout=15)
                js_checked += 1
                if r.returncode != 0:
                    js_errors.append(f"{fp.relative_to(dev_root).as_posix()}: {(r.stderr or r.stdout).strip()[:200]}")
            except Exception as ex:
                js_errors.append(f"{fp.relative_to(dev_root).as_posix()}: {ex}")

    ok = (len(py_errors) == 0) and (len(js_errors) == 0)
    return {
        "ok": ok,
        "pythonChecked": len(py_files),
        "pythonErrors": py_errors,
        "jsChecked": js_checked,
        "jsSkippedNoNode": node_exe is None,
        "jsErrors": js_errors,
    }


_Z_INDEX_MAGIC_RE = re.compile(r"(?i)z-index\s*:\s*(\d{3,})\b")
_GATE_SEAL_REL = Path("dev_agent") / "last_gate_pass.json"
_ACTIVE_PLAN_REL = Path("dev_agent") / "active_plan.json"
_PREPARE_PROOF_REL = Path("dev_agent") / "last_prepare_context.json"


def _record_prepare_proof(module: str, intent: str) -> dict[str, Any]:
    p = gw_data_manager.GW_DATA_ROOT / _PREPARE_PROOF_REL
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "ts": time.time(),
        "tsIso": time.strftime("%Y-%m-%d %H:%M:%S"),
        "module": str(module or "")[:64],
        "intent": str(intent or "")[:160],
    }
    try:
        p.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass
    return payload


def _load_prepare_proof() -> dict[str, Any]:
    p = gw_data_manager.GW_DATA_ROOT / _PREPARE_PROOF_REL
    if not p.exists():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _get_last_gate_seal_ts() -> float:
    seal_path = gw_data_manager.GW_DATA_ROOT / _GATE_SEAL_REL
    if not seal_path.exists():
        return 0.0
    try:
        saved = json.loads(seal_path.read_text(encoding="utf-8"))
        return float(saved.get("sealedAt") or 0.0) if isinstance(saved, dict) else 0.0
    except Exception:
        return 0.0


def _get_plan_created_ts(plan: dict[str, Any] | None) -> float:
    if not isinstance(plan, dict):
        return 0.0
    if plan.get("createdAtTs"):
        try:
            return float(plan["createdAtTs"])
        except Exception:
            pass
    raw = str(plan.get("createdAt") or "").strip()
    if raw:
        try:
            return float(time.mktime(time.strptime(raw, "%Y-%m-%d %H:%M:%S")))
        except Exception:
            pass
    return 0.0


def _check_notepad_thinking_gate(last_seal_ts: float) -> dict[str, Any]:
    """When gw.ai-notepad window is open, require at least one substantive entry written since last gate seal."""
    np_state_path = gw_data_manager.GW_DATA_ROOT / "plugins" / "gw.ai-notepad" / "state.json"
    if not np_state_path.exists():
        return {"ok": True, "exempt": True, "isOpen": False, "reason": "notepad_state_not_found"}
    try:
        data = json.loads(np_state_path.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": True, "exempt": True, "isOpen": False, "reason": "notepad_state_unreadable"}
    if not isinstance(data, dict) or not bool(data.get("isOpen", False)):
        return {"ok": True, "exempt": True, "isOpen": False, "reason": "notepad_closed"}
    entries = data.get("entries") if isinstance(data.get("entries"), list) else []
    fresh_count = 0
    for it in entries:
        if not isinstance(it, dict):
            continue
        thought = str(it.get("thought") or "").strip()
        if len(thought) < 15:
            continue
        iso = str(it.get("iso") or "").strip()
        ets = 0.0
        if iso:
            try:
                ets = float(time.mktime(time.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S")))
            except Exception:
                ets = 0.0
        if ets > last_seal_ts or (ets == 0.0 and float(data.get("updatedAt") or 0.0) > last_seal_ts):
            fresh_count += 1
    if fresh_count > 0:
        return {"ok": True, "exempt": False, "isOpen": True, "freshEntriesCount": fresh_count}
    return {
        "ok": False,
        "exempt": False,
        "isOpen": True,
        "freshEntriesCount": 0,
        "error": "检测到「记事本」窗口当前处于打开状态，但本轮改动尚未写入实时中文思考（正文需>=15字）。请先调用 gw.ai-notepad.write（免审批直通）同步你的分析思路后再交付。",
    }


def _check_forbidden_popups(dev_root: Path, target_files: list[str] | None = None) -> dict[str, Any]:
    """Block native window.alert/confirm/prompt in modified web/ and plugins/ JS files."""
    pat = re.compile(r"(?<![.\w$])(?:window\.)?(?:alert|confirm|prompt)\s*\(")
    violations: list[dict[str, Any]] = []
    checked = 0
    files: list[Path] = []
    for rel in (target_files or []):
        rel_s = str(rel).replace("\\", "/")
        if rel_s.endswith(".js") and (rel_s.startswith("web/") or rel_s.startswith("plugins/")):
            fp = dev_root / rel_s
            if fp.exists():
                files.append(fp)
    for fp in files:
        checked += 1
        rel = fp.relative_to(dev_root).as_posix()
        try:
            lines = fp.read_text(encoding="utf-8-sig", errors="replace").splitlines()
        except Exception:
            continue
        for idx, ln in enumerate(lines, start=1):
            s = ln.strip()
            if s.startswith("//") or s.startswith("*") or s.startswith("/*"):
                continue
            m = pat.search(ln)
            if m:
                violations.append({"file": rel, "line": idx, "snippet": s[:120], "rule": "no-native-popup"})
    return {"ok": len(violations) == 0, "checkedFiles": checked, "violationCount": len(violations), "violations": violations[:20]}


def _check_modified_plugins_gate(dev_root: Path, target_files: list[str] | None = None) -> dict[str, Any]:
    """Validate manifest.json schema for any modified plugins/<id>/ folder."""
    plugin_ids: set[str] = set()
    for rel in (target_files or []):
        parts = str(rel).replace("\\", "/").split("/")
        if len(parts) >= 3 and parts[0] == "plugins" and not parts[1].startswith("."):
            plugin_ids.add(parts[1])
    errors: list[str] = []
    checked: list[str] = []
    for pid in sorted(plugin_ids):
        pdir = dev_root / "plugins" / pid
        if not pdir.is_dir():
            continue
        checked.append(pid)
        mp = pdir / "manifest.json"
        if not mp.is_file():
            errors.append(f"plugins/{pid}: 缺少 manifest.json")
            continue
        try:
            mf = json.loads(mp.read_text(encoding="utf-8-sig"))
            if not isinstance(mf, dict):
                errors.append(f"plugins/{pid}/manifest.json: 根节点必须为 JSON 对象")
                continue
            for req_k in ("id", "name", "entry"):
                if not str(mf.get(req_k) or "").strip():
                    errors.append(f"plugins/{pid}/manifest.json: 缺少必填字段 {req_k}")
        except Exception as ex:
            errors.append(f"plugins/{pid}/manifest.json JSON 解析失败: {ex}")
    return {"ok": len(errors) == 0, "checkedPlugins": checked, "errors": errors}


def _load_active_plan() -> dict[str, Any] | None:
    p = gw_data_manager.GW_DATA_ROOT / _ACTIVE_PLAN_REL
    if not p.exists():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _save_active_plan(plan: dict[str, Any] | None) -> None:
    p = gw_data_manager.GW_DATA_ROOT / _ACTIVE_PLAN_REL
    p.parent.mkdir(parents=True, exist_ok=True)
    if plan is None:
        if p.exists():
            p.unlink()
        return
    p.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")


def manage_dev_plan(
    *,
    action: str = "status",
    title: str = "",
    scope: str = "mixed",
    data_schema_probe: str = "",
    ui_target: str = "",
    slices: list[dict[str, Any]] | None = None,
    slice_id: str = "",
    status: str = "",
    evidence: str = "",
    visual_verified: bool = False,
    session_proofs: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Staged slice development contract for live demo-while-building workflows."""
    act = str(action or "status").strip().lower()
    if act == "status":
        plan = _load_active_plan()
        if not plan:
            return {"ok": True, "hasActivePlan": False, "plan": None, "nextAction": "调用 gis_dev_plan(action='create', ...) 登记阶段切片与真实数据探针"}
        sl = plan.get("slices") or []
        done = sum(1 for x in sl if x.get("status") == "verified")
        pending = [x for x in sl if x.get("status") != "verified"]
        nxt = (
            f"继续推进切片 [{pending[0]['id']}] {pending[0]['title']}（完成后调 reload_ui / capture_visual 并 advance）"
            if pending
            else "所有切片已核验通过，请执行 gis_ui_gate_run 与 gis_agent_deliver_and_verify(mode='sync_and_verify')"
        )
        return {"ok": True, "hasActivePlan": True, "plan": plan, "progress": f"{done}/{len(sl)}", "nextAction": nxt}

    if act == "clear":
        _save_active_plan(None)
        return {"ok": True, "cleared": True}

    if act == "create":
        t = str(title or "").strip()[:120]
        if not t:
            return {"ok": False, "error": "创建开发切片计划必须提供 title"}
        norm_slices: list[dict[str, Any]] = []
        raw_slices = slices if isinstance(slices, list) and slices else [
            {"id": "S1", "title": "真实数据/契约探针与 UI 空壳热演示", "acceptance": "reload_ui 后打开界面并通过 capture_visual 实机确认"},
            {"id": "S2", "title": "核心原子业务逻辑实现与实机回放", "acceptance": "gis_run_command/gis_dialog_action 实机跑通且 4D 零报错"},
            {"id": "S3", "title": "UI 回归门禁与最终交付签章", "acceptance": "gis_ui_gate_run + gis_agent_deliver_and_verify 全绿"},
        ]
        for idx, item in enumerate(raw_slices[:12], start=1):
            if not isinstance(item, dict):
                continue
            sid = str(item.get("id") or f"S{idx}").strip()[:24]
            norm_slices.append({
                "id": sid,
                "title": str(item.get("title") or f"切片 {idx}").strip()[:120],
                "acceptance": str(item.get("acceptance") or "").strip()[:240],
                "status": "pending",
                "visualVerified": False,
                "evidence": "",
                "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            })
        plan = {
            "planId": f"plan_{time.strftime('%Y%m%d_%H%M%S')}",
            "title": t,
            "scope": str(scope or "mixed").strip().lower(),
            "dataSchemaProbe": str(data_schema_probe or "").strip()[:400],
            "uiTarget": str(ui_target or "").strip()[:160],
            "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "createdAtTs": time.time(),
            "slices": norm_slices,
        }
        _save_active_plan(plan)
        return {
            "ok": True,
            "hasActivePlan": True,
            "plan": plan,
            "nextAction": f"已立项（共 {len(norm_slices)} 个切片）。请先完成 [{norm_slices[0]['id']}] 并热刷新演示，再调用 gis_dev_plan(action='advance')。",
        }

    if act == "advance":
        plan = _load_active_plan()
        if not plan:
            return {"ok": False, "error": "当前无活动开发计划，请先调用 gis_dev_plan(action='create')"}
        sid = str(slice_id or "").strip()
        st = str(status or "verified").strip().lower()
        if st not in ("pending", "in_progress", "demoed", "verified", "blocked"):
            return {"ok": False, "error": f"不支持的切片状态：{status}"}
        if visual_verified:
            proofs = session_proofs if isinstance(session_proofs, dict) else {}
            now_ts = time.time()
            has_cap = any(
                isinstance(p, dict) and (now_ts - float(p.get("ts") or 0)) <= 1800.0
                for p in (proofs.get("visualProofs") or [])
            )
            ug = proofs.get("uiGateResult") if isinstance(proofs.get("uiGateResult"), dict) else None
            has_ug = bool(ug and ug.get("ok") and (now_ts - float(ug.get("ts") or 0)) <= 1800.0)
            if not (has_cap or has_ug):
                return {
                    "ok": False,
                    "stage": "visual_proof_unverified",
                    "error": "拒绝自报 visualVerified=true：本会话尚未留存有效的真实像素截图（capture_visual）或通过的 UI 回归门禁（gis_ui_gate_run）。请先实机抓图或运行 gis_ui_gate_run，再推进切片状态！",
                }
        matched = None
        for item in (plan.get("slices") or []):
            if item.get("id") == sid or (not sid and item.get("status") != "verified"):
                item["status"] = st
                if evidence:
                    item["evidence"] = str(evidence).strip()[:400]
                if visual_verified:
                    item["visualVerified"] = True
                item["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
                matched = item
                break
        if matched is None:
            return {"ok": False, "error": f"未找到切片：{sid or '(next pending)'}"}
        _save_active_plan(plan)
        sl = plan.get("slices") or []
        done = sum(1 for x in sl if x.get("status") == "verified")
        pending = [x for x in sl if x.get("status") != "verified"]
        nxt = (
            f"切片 [{matched['id']}] 已更新为 {st}；下一步推进 [{pending[0]['id']}] {pending[0]['title']}"
            if pending
            else "全部切片均已 verified！请运行 gis_ui_gate_run 并调用 gis_agent_deliver_and_verify(mode='sync_and_verify') 完成签章交付。"
        )
        return {"ok": True, "updatedSlice": matched, "progress": f"{done}/{len(sl)}", "plan": plan, "nextAction": nxt}

    return {"ok": False, "error": f"不支持的 action：{action}（仅支持 create / advance / status / clear）"}


def _check_css_token_gate(dev_root: Path, target_files: list[str] | None = None) -> dict[str, Any]:
    """Stylelint-compatible static CSS token gate: blocks hardcoded z-index >= 100 outside contract CSS."""
    violations: list[dict[str, Any]] = []
    checked = 0
    if target_files is not None:
        candidates = [dev_root / rel for rel in target_files if str(rel).lower().endswith(".css")]
    else:
        candidates = sorted((dev_root / "web").glob("*.css"))
    for fp in candidates:
        if not fp.exists() or fp.name.lower() == "zerogis-theme-contract.css":
            continue
        checked += 1
        try:
            lines = fp.read_text(encoding="utf-8-sig", errors="replace").splitlines()
        except Exception:
            continue
        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            if stripped.startswith("/*") or stripped.startswith("*") or "var(--zg-z-" in line:
                continue
            m = _Z_INDEX_MAGIC_RE.search(line)
            if m:
                val = int(m.group(1))
                if val >= 100:
                    violations.append({
                        "file": fp.relative_to(dev_root).as_posix(),
                        "line": idx,
                        "rule": "no-hardcoded-z-index",
                        "value": val,
                        "snippet": stripped[:120],
                        "hint": "请使用 var(--zg-z-dock / --zg-z-modal / --zg-z-modal-nested / --zg-z-popover / --zg-z-toast)",
                    })
    return {
        "ok": len(violations) == 0,
        "checkedFiles": checked,
        "violationCount": len(violations),
        "violations": violations[:25],
    }


def compute_source_digest(dev_root: Path | None = None) -> dict[str, Any]:
    root = dev_root or resolve_roots()[0]
    h = hashlib.sha256()
    file_hashes: dict[str, str] = {}
    for src in _iter_sync_files(root):
        rel = src.relative_to(root).as_posix()
        fh = _file_sha256(src)
        file_hashes[rel] = fh
        h.update(f"{rel}:{fh}\n".encode("utf-8"))
    return {
        "digest": h.hexdigest(),
        "filesCount": len(file_hashes),
        "fileHashes": file_hashes,
    }


def write_gate_seal(
    dev_root: Path,
    *,
    visual_proof_count: int = 0,
    ui_audit_findings: int = 0,
    verdict: str = "",
) -> dict[str, Any]:
    snap = compute_source_digest(dev_root)
    seal_path = gw_data_manager.GW_DATA_ROOT / _GATE_SEAL_REL
    seal_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "sealedAt": time.time(),
        "sealedAtIso": time.strftime("%Y-%m-%d %H:%M:%S"),
        "sourceDigest": snap["digest"],
        "filesCount": snap["filesCount"],
        "fileHashes": snap["fileHashes"],
        "visualProofCount": int(visual_proof_count),
        "uiAuditFindings": int(ui_audit_findings),
        "verdict": str(verdict or "")[:240],
    }
    seal_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "ok": True,
        "sealed": True,
        "sealedAtIso": payload["sealedAtIso"],
        "sourceDigest": snap["digest"][:16],
        "filesCount": snap["filesCount"],
    }


def get_gate_seal_status(dev_root: Path | None = None) -> dict[str, Any]:
    root = dev_root or resolve_roots()[0]
    seal_path = gw_data_manager.GW_DATA_ROOT / _GATE_SEAL_REL
    if not seal_path.exists():
        return {"ok": True, "sealed": True, "hasSeal": False, "unsealedFilesCount": 0, "unsealedFiles": []}
    try:
        saved = json.loads(seal_path.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": True, "sealed": True, "hasSeal": False, "unsealedFilesCount": 0, "unsealedFiles": []}
    cur = compute_source_digest(root)
    if cur["digest"] == saved.get("sourceDigest"):
        return {
            "ok": True,
            "sealed": True,
            "hasSeal": True,
            "sealedAtIso": saved.get("sealedAtIso", ""),
            "unsealedFilesCount": 0,
            "unsealedFiles": [],
        }
    old_map = saved.get("fileHashes") or {}
    cur_map = cur["fileHashes"]
    changed = sorted(
        k for k in (set(old_map.keys()) | set(cur_map.keys()))
        if old_map.get(k) != cur_map.get(k)
    )
    return {
        "ok": True,
        "sealed": False,
        "hasSeal": True,
        "sealedAtIso": saved.get("sealedAtIso", ""),
        "unsealedFilesCount": len(changed),
        "unsealedFiles": changed[:20],
        "warning": f"检测到 {len(changed)} 个未经门禁签章放行的源码改动，请调用 gis_agent_deliver_and_verify 复核签章。",
    }


def run_ui_gate(
    *,
    port: int,
    cases: list[str] | str | None = None,
    lock_baseline: bool = False,
    threshold: float = 0.03,
    run_axe: bool = True,
) -> dict[str, Any]:
    """Run local Edge/Chrome Playwright + pixelmatch + axe-core UI regression gate."""
    dev_root, _ = resolve_roots()
    runner = dev_root / "tools" / "ui_gate" / "run_ui_gate.mjs"
    if not runner.exists():
        return {"ok": False, "error": f"UI 回归门禁脚本不存在：{runner}"}
    node_exe = shutil.which("node")
    if not node_exe:
        return {"ok": False, "error": "本机未找到 node 可执行文件，无法启动 Playwright UI 门禁"}

    if isinstance(cases, list):
        cases_arg = ",".join(str(c).strip() for c in cases if str(c).strip()) or "main,symbol_workbench,symbol_editor"
    elif isinstance(cases, str) and cases.strip():
        cases_arg = cases.strip()
    else:
        cases_arg = "main,symbol_workbench,symbol_editor"

    base_dir = gw_data_manager.GW_DATA_ROOT / "ui_gate" / "baselines"
    run_id = time.strftime("%Y%m%d_%H%M%S")
    out_dir = gw_data_manager.GW_DATA_ROOT / "ui_gate" / "runs" / run_id
    cmd = [
        node_exe,
        str(runner),
        "--url", f"http://127.0.0.1:{int(port)}",
        "--cases", cases_arg,
        "--baseline-dir", str(base_dir),
        "--out-dir", str(out_dir),
        "--threshold", str(float(threshold)),
    ]
    if lock_baseline:
        cmd.append("--lock-baseline")
    if not run_axe:
        cmd.append("--no-axe")

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120, encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Playwright UI 门禁执行超时（120s）"}
    except Exception as ex:
        return {"ok": False, "error": f"Playwright UI 门禁启动失败：{ex}"}

    raw_out = (proc.stdout or "").strip()
    if not raw_out:
        return {"ok": False, "error": f"UI 门禁无输出（rc={proc.returncode}）：{(proc.stderr or '')[:300]}"}
    try:
        last_line = raw_out.splitlines()[-1]
        data = json.loads(last_line)
    except Exception as ex:
        return {"ok": False, "error": f"UI 门禁结果 JSON 解析失败：{ex}", "raw": raw_out[:400]}
    return data


def _sync_dev_to_release(dev_root: Path, release_root: Path) -> dict[str, Any]:
    if dev_root == release_root:
        return {"ok": True, "copied": 0, "updatedFiles": [], "note": "devRoot 与 releaseRoot 相同，跳过复制"}
    updated: list[str] = []
    for src in _iter_sync_files(dev_root):
        rel = src.relative_to(dev_root)
        dst = release_root / rel
        if (not dst.exists()) or (_file_sha256(src) != _file_sha256(dst)):
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            if _file_sha256(src) != _file_sha256(dst):
                return {"ok": False, "error": f"同步哈希校验失败：{rel.as_posix()}", "updatedFiles": updated}
            updated.append(rel.as_posix())
    return {"ok": True, "copied": len(updated), "updatedFiles": updated[:60]}


def deliver_and_verify(
    *,
    mode: str = "check_only",
    auto_reload_ui: bool = True,
    run_ui_audit: bool = True,
    run_contract_gate: bool = True,
    capture_visual: bool = False,
    record_ep: bool = True,
    kb_contribution: dict[str, Any] | None = None,
    dev_issues: list[dict[str, Any]] | None = None,
    dispatch_frontend_fn=None,
    session_proofs: dict[str, Any] | None = None,
    live_port: int = 0,
) -> dict[str, Any]:
    """Local Dev Delivery Guard & Read-Only Verification Agent."""
    m = str(mode or "check_only").strip().lower()
    if m not in ("check_only", "sync_and_verify"):
        return {"ok": False, "error": f"不支持的 mode：{mode}（仅支持 check_only / sync_and_verify）"}

    if m == "sync_and_verify":
        run_ui_audit = True
        run_contract_gate = True

    dev_root, release_root = resolve_roots()
    pre_diff = detect_release_diff(dev_root, release_root)
    pre_seal = get_gate_seal_status(dev_root)
    unsealed_ui_files = [
        f for f in (pre_seal.get("unsealedFiles") or [])
        if str(f).startswith("web/") or str(f).startswith("plugins/")
    ]
    all_touched_files = sorted(set(list(pre_diff.get("changedFiles") or []) + list(pre_seal.get("unsealedFiles") or [])))
    ui_check_targets = sorted(set(list(pre_diff.get("frontendFiles") or []) + unsealed_ui_files))
    syntax_gate = _check_syntax_gates(dev_root)
    css_token_gate = _check_css_token_gate(dev_root, target_files=ui_check_targets)
    forbidden_popup_gate = _check_forbidden_popups(dev_root, target_files=ui_check_targets)
    plugin_gate = _check_modified_plugins_gate(dev_root, target_files=all_touched_files)
    if not syntax_gate["ok"]:
        syn_err = "; ".join((syntax_gate.get("pythonErrors") or [])[:3] + (syntax_gate.get("jsErrors") or [])[:3]) or "syntax error"
        auto_syn_issue = _normalize_dev_issue({
            "title": "语法门禁未通过：存在 Python/JS 语法错误",
            "message": syn_err,
            "category": "bug",
            "severity": "high",
            "source": "auto_gate:syntax",
            "rootCause": "修改后的源码未通过 py_compile 或 node --check 静态门禁",
            "proposal": "立即修复语法错误后重跑 gis_agent_deliver_and_verify",
        })
        if auto_syn_issue:
            try:
                if dev_mode_auth.any_dev_mode_active():
                    import mcp_gateway
                    mcp_gateway.report_dev_issue(auto_syn_issue)
                else:
                    spool_pending_issues([auto_syn_issue])
            except Exception:
                pass
        out = {
            "ok": False,
            "mode": m,
            "stage": "syntax_gate_failed",
            "preDiff": pre_diff,
            "syntaxGate": syntax_gate,
            "error": "语法门禁未通过，已拦截同步至 release\\",
        }
        if record_ep:
            out["episode"] = record_episode({"mode": m, "scope": pre_diff.get("scope"), "ok": False, "notes": "syntax_gate_failed", "acceptance": {"autoIssuesFiled": 1}})
        return out

    kb_contrib_res = None
    if isinstance(kb_contribution, dict) and str(kb_contribution.get("title") or "").strip() and str(kb_contribution.get("rule") or "").strip():
        try:
            sc = "golden" if str(kb_contribution.get("scope") or "").strip().lower() == "golden" else "local"
            kb_saved = knowledge_base.save_kb_entry(
                module=str(kb_contribution.get("module") or "general"),
                title=str(kb_contribution.get("title") or ""),
                rule=str(kb_contribution.get("rule") or ""),
                kind=str(kb_contribution.get("kind") or "pitfall"),
                symptom=str(kb_contribution.get("symptom") or ""),
                root_cause=str(kb_contribution.get("rootCause") or ""),
                source_issue_id=str(kb_contribution.get("sourceIssueId") or ""),
                scope=sc,
            )
            kb_ranker_refreshed = False
            if micro_models is not None and kb_saved.get("ok"):
                try:
                    all_kb = knowledge_base.query_kb(limit=500).get("entries") or []
                    if all_kb:
                        tr = micro_models.train_kb_ranker_from_entries(all_kb, gw_data_manager.GW_DATA_ROOT / "models")
                        kb_ranker_refreshed = bool(isinstance(tr, dict) and tr.get("ok"))
                except Exception:
                    kb_ranker_refreshed = False
            kb_contrib_res = {
                "ok": bool(kb_saved.get("ok")),
                "scope": sc,
                "updated": bool(kb_saved.get("updated")),
                "skipped": bool(kb_saved.get("skipped")),
                "syncedMirror": bool(kb_saved.get("syncedMirror")),
                "kbRankerRefreshed": kb_ranker_refreshed,
                "id": (kb_saved.get("entry") or {}).get("id", ""),
                "title": (kb_saved.get("entry") or {}).get("title", ""),
            }
        except Exception as ex:
            kb_contrib_res = {"ok": False, "error": str(ex)}

    sync_res = None
    pre_sync_lkg = None
    proofs = session_proofs if isinstance(session_proofs, dict) else {}
    now_ts = time.time()
    recent_visual_proofs = [
        p for p in (proofs.get("visualProofs") or [])
        if isinstance(p, dict) and (now_ts - float(p.get("ts") or 0)) <= 1800.0
    ]
    ui_gate_proof = proofs.get("uiGateResult") if isinstance(proofs.get("uiGateResult"), dict) else None
    has_fresh_ui_gate_pass = bool(
        ui_gate_proof and ui_gate_proof.get("ok") and (now_ts - float(ui_gate_proof.get("ts") or 0)) <= 1800.0
    )
    has_visual_proof = bool(recent_visual_proofs or has_fresh_ui_gate_pass or capture_visual)
    ui_touched_any = bool(ui_check_targets)
    auto_ui_gate_res = None

    last_seal_ts = _get_last_gate_seal_ts()
    prepare_proof = _load_prepare_proof()
    notepad_gate = _check_notepad_thinking_gate(last_seal_ts)
    active_plan = _load_active_plan()
    has_any_changes = bool(all_touched_files)
    reloaded_plugins = False

    if m == "sync_and_verify":
        # Pre-sync Workflow Gate 1: prepare_context required per delivery cycle
        if has_any_changes:
            prep_ts = float(prepare_proof.get("ts") or 0.0)
            if prep_ts <= last_seal_ts:
                return {
                    "ok": False,
                    "mode": m,
                    "stage": "prepare_context_required",
                    "preDiff": pre_diff,
                    "error": "流程硬门禁拦截：本轮改动前尚未调用 gis_agent_prepare_context 开单对齐运行态与黄金知识库。请先调用 gis_agent_prepare_context(module=..., intent=...) 后再交付。",
                }

        # Pre-sync Workflow Gate 2: dev_plan required for complex/multi-file/new/cross-layer changes
        if has_any_changes:
            has_new_files = any(
                not (release_root / rel).exists()
                for rel in (pre_diff.get("changedFiles") or [])
            ) if dev_root != release_root else False
            cross_layer = bool(pre_diff.get("backendFiles")) and bool(pre_diff.get("frontendFiles"))
            needs_plan = (len(all_touched_files) >= 3) or has_new_files or cross_layer
            if needs_plan:
                plan_ts = _get_plan_created_ts(active_plan)
                if (not active_plan) or (plan_ts <= last_seal_ts):
                    return {
                        "ok": False,
                        "mode": m,
                        "stage": "dev_plan_required",
                        "preDiff": pre_diff,
                        "touchedCount": len(all_touched_files),
                        "error": f"流程硬门禁拦截：本次改动涉及 {len(all_touched_files)} 个文件（多文件/新增文件/跨层改造），尚未在当前交付周期内调用 gis_dev_plan(action='create') 登记切片计划。请先立项后再同步交付。",
                    }

        # Pre-sync Workflow Gate 3: notepad thinking required when notepad window is open
        if has_any_changes and not notepad_gate.get("ok"):
            return {
                "ok": False,
                "mode": m,
                "stage": "notepad_thinking_required",
                "preDiff": pre_diff,
                "notepadGate": notepad_gate,
                "error": notepad_gate.get("error") or "记事本已打开但本轮未写入思考记录，已拦截交付。",
            }

        # Pre-sync Static Gate 4: CSS token gate, forbidden popups, plugin manifest gate
        if not css_token_gate["ok"]:
            return {
                "ok": False,
                "mode": m,
                "stage": "css_token_gate_failed",
                "preDiff": pre_diff,
                "syntaxGate": syntax_gate,
                "cssTokenGate": css_token_gate,
                "error": f"CSS 令牌门禁拦截：检测到 {css_token_gate['violationCount']} 处硬编码 z-index（>=100），请改用 var(--zg-z-*) 令牌后再同步 release\\",
            }
        if not forbidden_popup_gate["ok"]:
            return {
                "ok": False,
                "mode": m,
                "stage": "forbidden_popup_gate_failed",
                "preDiff": pre_diff,
                "forbiddenPopupGate": forbidden_popup_gate,
                "error": f"静态规范门禁拦截：检测到 {forbidden_popup_gate['violationCount']} 处禁用原生弹窗调用（alert/confirm/prompt），请改用内置 Toast/弹窗组件后再同步 release\\",
            }
        if not plugin_gate["ok"]:
            return {
                "ok": False,
                "mode": m,
                "stage": "plugin_gate_failed",
                "preDiff": pre_diff,
                "pluginGate": plugin_gate,
                "error": "外置插件清单门禁拦截：" + "; ".join((plugin_gate.get("errors") or [])[:3]),
            }

        if pre_diff.get("backendFiles"):
            try:
                pre_sync_lkg = create_lkg_snapshot(tag="auto_pre_sync", dev_root=dev_root, release_root=release_root)
            except Exception as ex:
                pre_sync_lkg = {"ok": False, "error": str(ex)}
        sync_res = _sync_dev_to_release(dev_root, release_root)
        if not sync_res.get("ok"):
            return {"ok": False, "mode": m, "stage": "release_sync_failed", "preDiff": pre_diff, "syntaxGate": syntax_gate, "cssTokenGate": css_token_gate, "preSyncLkgSnapshot": pre_sync_lkg, "sync": sync_res}

    contract_res = None
    if run_contract_gate:
        contract_res = mcp_optimizer.run_contract_tests(project_root=dev_root, check_release_sync=(m == "sync_and_verify"))

    backend_touched = bool(pre_diff.get("backendFiles")) or bool(mcp_optimizer.check_code_drift().get("hasDrift"))
    frontend_touched = bool(pre_diff.get("frontendFiles")) or bool(pre_diff.get("otherFiles"))
    plugin_backend_touched = any(
        str(f).startswith("plugins/") and (str(f).endswith(".py") or str(f).endswith("/manifest.json"))
        for f in all_touched_files
    )
    reloaded_ui = False
    reload_res = None
    restart_required = False
    restart_token_issued = False

    if m == "sync_and_verify":
        if plugin_backend_touched and not backend_touched:
            try:
                import plugin_host
                plugin_host.reload_plugins()
                if callable(dispatch_frontend_fn):
                    dispatch_frontend_fn("reload_plugins", {})
                reloaded_plugins = True
            except Exception:
                reloaded_plugins = False
        if backend_touched:
            restart_required = True
            try:
                tok = dev_mode_auth.create_restart_resume_token_for_active(ttl_sec=90, allow_auto_login=True)
                restart_token_issued = bool(tok.get("ok"))
            except Exception:
                restart_token_issued = False
        elif frontend_touched and auto_reload_ui and callable(dispatch_frontend_fn):
            reload_res = dispatch_frontend_fn("session_control", {"action": "reload_ui"})
            reloaded_ui = bool(isinstance(reload_res, dict) and reload_res.get("ok"))
            if reloaded_ui:
                time.sleep(0.8)

    # Post-sync verification (runs on freshly reloaded release\ UI, avoiding chicken-and-egg deadlock)
    ui_audit_res = None
    ui_findings_cnt = 0
    if run_ui_audit and callable(dispatch_frontend_fn):
        ui_audit_res = dispatch_frontend_fn("ui_audit_4d", {"autoReport": bool(dev_mode_auth.any_dev_mode_active())})
        if isinstance(ui_audit_res, dict):
            ui_findings_cnt = len(ui_audit_res.get("findings") or [])

    post_ui_gate_ok = True
    if m == "sync_and_verify" and ui_touched_any and not backend_touched and int(live_port or 0) > 0:
        auto_cases = ["main"]
        if any(k in " ".join(ui_check_targets).lower() for k in ("symbol", "color-picker", "theme-contract")):
            auto_cases = ["main", "symbol_workbench", "symbol_editor"]
        auto_ui_gate_res = run_ui_gate(port=int(live_port), cases=auto_cases, lock_baseline=False, threshold=0.03, run_axe=True)
        if isinstance(auto_ui_gate_res, dict) and auto_ui_gate_res.get("ok"):
            has_fresh_ui_gate_pass = True
            has_visual_proof = True
            post_ui_gate_ok = True
        else:
            post_ui_gate_ok = False

    visual_res = None
    if capture_visual and callable(dispatch_frontend_fn):
        visual_res = dispatch_frontend_fn("canvas_action", {"action": "capture_visual", "target": "map"})

    log_triage = scan_recent_logs()
    self_chk = mcp_optimizer.run_self_check()
    post_diff = detect_release_diff(dev_root, release_root)

    contract_ok = True if contract_res is None else bool(contract_res.get("ok"))
    ui_high_findings = [
        f for f in ((ui_audit_res or {}).get("findings") or [])
        if isinstance(f, dict) and str(f.get("severity") or "").lower() == "high"
    ]
    ui_high_ok = (len(ui_high_findings) == 0) if (m == "sync_and_verify" and frontend_touched) else True
    rt_err_cnt_gate = int((ui_audit_res or {}).get("runtimeErrorCount") or 0)
    rt_err_ok = (rt_err_cnt_gate == 0) if (m == "sync_and_verify" and frontend_touched and ui_audit_res is not None) else True
    all_ok = bool(
        syntax_gate["ok"]
        and css_token_gate["ok"]
        and forbidden_popup_gate["ok"]
        and plugin_gate["ok"]
        and contract_ok
        and ui_high_ok
        and rt_err_ok
        and post_ui_gate_ok
        and (sync_res is None or sync_res.get("ok"))
    )
    gate_seal_res = None
    if m == "sync_and_verify" and all_ok:
        try:
            gate_seal_res = write_gate_seal(
                dev_root,
                visual_proof_count=len(recent_visual_proofs) + (1 if has_fresh_ui_gate_pass else 0),
                ui_audit_findings=ui_findings_cnt,
                verdict="sync_and_verify_passed",
            )
            # Auto-archive fully verified active_plan so next task starts fresh
            if isinstance(active_plan, dict):
                sl = active_plan.get("slices") or []
                if sl and all(str(x.get("status") or "") == "verified" for x in sl):
                    _save_active_plan(None)
        except Exception as ex:
            gate_seal_res = {"ok": False, "error": str(ex)}
    else:
        gate_seal_res = get_gate_seal_status(dev_root)

    # Deterministic self-check auto-filing + devIssues bundling + resolved gate auto-close
    auto_filed_cnt = 0
    reported_cnt = 0
    spooled_cnt = 0
    flushed_cnt = 0
    auto_closed_cnt = 0
    to_auto_file: list[dict[str, Any]] = []
    if contract_res is not None and not contract_ok:
        c_err = str(contract_res.get("error") or contract_res.get("failures") or "contract test failed")[:500]
        item = _normalize_dev_issue({
            "title": "MCP 契约回归门禁未通过",
            "message": c_err,
            "category": "mcp",
            "severity": "high",
            "source": "auto_gate:contract",
            "rootCause": "隔离进程 MCP 契约门禁检测到工具清单、Skill 或同步状态异常",
            "proposal": "检查失败项并修复后重跑 gis_agent_deliver_and_verify",
        })
        if item:
            to_auto_file.append(item)
    if int(log_triage.get("errorCount") or 0) > 0:
        top_err = (log_triage.get("topIssues") or [{}])[0]
        err_sum = str(top_err.get("summary") or "检测到近期运行日志 ERROR")[:300]
        item = _normalize_dev_issue({
            "title": f"运行日志近期出现 {int(log_triage.get('errorCount') or 0)} 条 ERROR",
            "message": err_sum,
            "category": "bug",
            "severity": "high",
            "source": "auto_gate:log_error",
            "rootCause": f"组件 {top_err.get('component') or 'unknown'} 记录未归类错误（engine={log_triage.get('engine') or 'rule_fallback'}）",
            "proposal": "核查 logs/YYYY-MM-DD.jsonl 对应堆栈并修复，必要时同步沉淀到 golden_kb",
        })
        if item:
            to_auto_file.append(item)
    rt_err_cnt = int((ui_audit_res or {}).get("runtimeErrorCount") or 0)
    if rt_err_cnt > 0:
        rt_errs = (ui_audit_res or {}).get("recentRuntimeErrors") or []
        first_rt = rt_errs[0] if rt_errs and isinstance(rt_errs[0], dict) else {}
        rt_msg = f"{first_rt.get('kind') or 'error'}: {first_rt.get('message') or '前端运行时异常'}"[:280]
        item = _normalize_dev_issue({
            "title": f"前端运行时哨兵捕获 {rt_err_cnt} 条 JS/API 异常",
            "message": rt_msg,
            "category": "bug",
            "severity": "high",
            "source": "auto_gate:frontend_runtime",
            "rootCause": "页面交互或接口请求期间触发未捕获异常或 4xx/5xx 失败，已由 __gwRuntimeSentinel 自动捕获",
            "proposal": "根据 uiAuditSummary.recentRuntimeErrors 定位触发脚本或后端接口并修复，复测清零后自动核销",
        })
        if item:
            to_auto_file.append(item)
    if int(log_triage.get("heartbeatStalls") or 0) > 0:
        item = _normalize_dev_issue({
            "title": f"检测到 {int(log_triage.get('heartbeatStalls') or 0)} 次心跳停滞",
            "message": "看门狗日志记录到主线程/渲染线程心跳停滞超过阈值",
            "category": "performance",
            "severity": "medium",
            "source": "auto_gate:heartbeat_stall",
            "rootCause": "可能存在同步阻塞调用、大图渲染或长耗时磁盘/GDAL 操作卡住事件循环",
            "proposal": "排查对应时段日志，将耗时任务下沉到异步线程池或取消旧租约",
        })
        if item:
            to_auto_file.append(item)

    explicit_items: list[dict[str, Any]] = []
    for raw_it in (dev_issues or []):
        norm = _normalize_dev_issue(raw_it, default_source="agent_deliver")
        if norm:
            explicit_items.append(norm)

    if dev_mode_auth.any_dev_mode_active():
        flushed_cnt = flush_pending_issues()
        try:
            import mcp_gateway
            if syntax_gate["ok"]:
                auto_closed_cnt += mcp_gateway.auto_close_dev_issues_by_source("auto_gate:syntax", "语法门禁复测通过，自动核销")
            if contract_res is not None and contract_ok:
                auto_closed_cnt += mcp_gateway.auto_close_dev_issues_by_source("auto_gate:contract", "MCP 契约门禁复测通过，自动核销")
            if ui_audit_res is not None and rt_err_cnt == 0:
                auto_closed_cnt += mcp_gateway.auto_close_dev_issues_by_source("auto_gate:frontend_runtime", "前端运行时异常哨兵复测清零，自动核销")
            for it in to_auto_file:
                r_iss = mcp_gateway.report_dev_issue(it)
                if isinstance(r_iss, dict) and not r_iss.get("ignored"):
                    auto_filed_cnt += 1
            for it in explicit_items:
                r_iss = mcp_gateway.report_dev_issue(it)
                if isinstance(r_iss, dict) and not r_iss.get("ignored"):
                    reported_cnt += 1
        except Exception:
            pass
    else:
        spooled_cnt = spool_pending_issues(to_auto_file + explicit_items)

    if restart_required:
        verdict_msg = (
            f"后端源码已变动（{len(pre_diff.get('backendFiles') or [])} 个文件），已同步 release\\ "
            f"{'并签发 90s DPAPI 开发模式续期令牌' if restart_token_issued else ''}；"
            "必须重启 release\\GeoWorkspaceStudio.exe 并自动登录后再做最终实机核验。"
        )
    elif reloaded_ui:
        verdict_msg = f"仅前端/资源变动，已同步 release\\ 并自动热刷 reload_ui（4D 审计检出 {ui_findings_cnt} 项，日志近期报错 {log_triage.get('errorCount', 0)} 条）。"
    else:
        verdict_msg = f"只读体检完成（待同步 {post_diff.get('changedCount', 0)} 项，4D 审计 {ui_findings_cnt} 项，日志近期报错 {log_triage.get('errorCount', 0)} 条）。"
        if isinstance(gate_seal_res, dict) and gate_seal_res.get("hasSeal") and not gate_seal_res.get("sealed"):
            verdict_msg += f"【警告】存在 {gate_seal_res.get('unsealedFilesCount', 0)} 个未签章改动，check_only 不放行交付，必须调用 mode='sync_and_verify' 过硬门禁并签发哈希签章。"

    rec_tests = recommend_tests_for_files(pre_diff.get("changedFiles") or [])
    out: dict[str, Any] = {
        "ok": all_ok,
        "agent": "GeoWorkspaceStudio-LocalDevAgent-v1",
        "mode": m,
        "verdict": verdict_msg,
        "preDiff": pre_diff,
        "postDiff": {"scope": post_diff.get("scope"), "changedCount": post_diff.get("changedCount", 0)},
        "recommendedTests": rec_tests,
        "syntaxGate": syntax_gate,
        "cssTokenGate": css_token_gate,
        "forbiddenPopupGate": forbidden_popup_gate,
        "pluginGate": plugin_gate,
        "notepadGate": notepad_gate,
        "reloadedPlugins": reloaded_plugins,
        "visualProofSummary": {
            "recentVisualProofs": len(recent_visual_proofs),
            "hasFreshUiGatePass": has_fresh_ui_gate_pass,
            "uiHighFindingsCount": len(ui_high_findings),
            "autoUiGateRan": auto_ui_gate_res is not None,
        },
        "autoUiGate": auto_ui_gate_res,
        "gateSeal": gate_seal_res,
        "preSyncLkgSnapshot": pre_sync_lkg,
        "sync": sync_res,
        "contractGate": contract_res,
        "backendTouched": backend_touched,
        "restartRequired": restart_required,
        "restartTokenIssued": restart_token_issued,
        "reloadedUi": reloaded_ui,
        "reloadResult": reload_res,
        "uiAuditSummary": {
            "executed": ui_audit_res is not None,
            "ok": bool(ui_audit_res.get("ok")) if isinstance(ui_audit_res, dict) else None,
            "findingsCount": ui_findings_cnt,
            "lowContrastCount": int(ui_audit_res.get("lowContrastCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "truncatedCount": int(ui_audit_res.get("truncatedCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "overlapCount": int(ui_audit_res.get("overlapCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "orphanWrapCount": int(ui_audit_res.get("orphanWrapCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "dumbButtonCount": int(ui_audit_res.get("dumbButtonCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "nativeTitleCount": int(ui_audit_res.get("nativeTitleCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "runtimeErrorCount": int(ui_audit_res.get("runtimeErrorCount") or 0) if isinstance(ui_audit_res, dict) else 0,
            "recentRuntimeErrors": (ui_audit_res.get("recentRuntimeErrors") or [])[:5] if isinstance(ui_audit_res, dict) else [],
            "findings": (ui_audit_res.get("findings") or [])[:10] if isinstance(ui_audit_res, dict) else [],
        },
        "logTriage": log_triage,
        "selfCheck": {"ok": self_chk.get("ok"), "warnings": self_chk.get("warnings") or []},
        "selfCheckFiling": {
            "autoFiledCount": auto_filed_cnt,
            "reportedCount": reported_cnt,
            "spooledCount": spooled_cnt,
            "flushedCount": flushed_cnt,
            "autoClosedCount": auto_closed_cnt,
        },
    }
    if micro_models is not None:
        mdir = gw_data_manager.GW_DATA_ROOT / "models"
        try:
            c_files = list(pre_diff.get("changedFiles") or [])
            imp_m = micro_models.get_change_impact_ranker(mdir)
            if imp_m is not None and c_files:
                imp_res = imp_m.predict_impact(c_files, top_k=5)
                out["changeImpact"] = imp_res
                micro_models.record_inference_stat(
                    mdir,
                    "change_impact_ranker",
                    calls=1,
                    highRiskFlagged=1 if imp_res.get("riskLevel") == "high" else 0,
                    recommendations=len(imp_res.get("recommendedTests") or []),
                )
        except Exception:
            pass
        try:
            rec_m = micro_models.get_error_recipe_matcher(mdir)
            if rec_m is not None:
                q_parts: list[str] = []
                for ti in (log_triage.get("topIssues") or [])[:3]:
                    if str(ti.get("category") or "") == "restart_noise":
                        continue
                    q_parts.append(str(ti.get("summary") or ti.get("code") or ""))
                for uf in ((ui_audit_res.get("findings") or [])[:3] if isinstance(ui_audit_res, dict) else []):
                    if isinstance(uf, dict):
                        q_parts.append(str(uf.get("title") or uf.get("message") or ""))
                q_str = " ".join(x for x in q_parts if x).strip()
                if q_str:
                    s_fixes = rec_m.match(q_str, top_k=3)
                    if s_fixes:
                        out["suggestedFixes"] = s_fixes
                    micro_models.record_inference_stat(mdir, "error_recipe_matcher", calls=1, matched=len(s_fixes))
        except Exception:
            pass
        try:
            ui_m = micro_models.get_ui_flow_anomaly_scorer(mdir)
            raw_findings = (ui_audit_res.get("findings") or []) if isinstance(ui_audit_res, dict) else []
            if ui_m is not None and raw_findings:
                scored_ui: list[dict[str, Any]] = []
                flaws_n = 0
                jitter_n = 0
                for uf in raw_findings[:10]:
                    ftxt = f"{uf.get('severity', '')} {uf.get('title') or ''} {uf.get('message') or ''}" if isinstance(uf, dict) else str(uf)
                    sc = ui_m.score_event(ftxt, action="ui_audit_4d", ok=False)
                    if sc.get("severity") in ("flaw", "watch"):
                        flaws_n += 1
                    else:
                        jitter_n += 1
                    scored_ui.append({"finding": ftxt[:120], "severity": sc.get("severity"), "score": sc.get("score"), "suggestedAction": sc.get("suggestedAction")})
                micro_models.record_inference_stat(mdir, "ui_flow_anomaly_scorer", calls=len(scored_ui), flawsDetected=flaws_n, jitterFiltered=jitter_n)
                out["uiAnomalySummary"] = {"flaws": flaws_n, "benign": jitter_n, "items": scored_ui[:6]}
        except Exception:
            pass
        try:
            out["modelsSelfCheck"] = micro_models.validate_all_models(mdir, auto_heal=True)
        except Exception:
            pass

    if kb_contrib_res is not None:
        out["kbContributionResult"] = kb_contrib_res
    else:
        pending_evo = 0
        try:
            pending_evo = int(generate_evolution_proposals(log_triage=log_triage).get("pendingCount") or 0)
        except Exception:
            pending_evo = 0
        if pre_diff.get("changedCount", 0) > 0 or pending_evo > 0:
            out["kbEvolutionHint"] = (
                f"若本次改动提炼出可长期复用的通用铁律/避坑经验，请在交付时附带 kbContribution={{module,title,rule,scope:'golden'|'local'}} "
                f"或调用 gis_kb_save（golden_kb 已支持开发目录与 release\\ 双写同步并自动刷新 kb_ranker）；当前待采纳进化建议 {pending_evo} 条。"
            )
    if visual_res is not None:
        out["visualCapture"] = visual_res
    if record_ep:
        ui_sample = [
            f"{f.get('severity', '')} {f.get('title') or f.get('message') or f}" if isinstance(f, dict) else str(f)
            for f in ((ui_audit_res.get("findings") or [])[:5] if isinstance(ui_audit_res, dict) else [])
        ]
        log_sample = [f"[{x.get('level')}] {x.get('component')}: {x.get('summary')}" for x in (log_triage.get("topIssues") or [])[:5]]
        out["episode"] = record_episode({
            "mode": m,
            "scope": pre_diff.get("scope"),
            "ok": all_ok,
            "changedCount": pre_diff.get("changedCount", 0),
            "changedFiles": (pre_diff.get("changedFiles") or [])[:20],
            "backendTouched": backend_touched,
            "restartRequired": restart_required,
            "reloadedUi": reloaded_ui,
            "uiAuditFindings": ui_findings_cnt,
            "uiFindingsSample": ui_sample,
            "logErrorCount": log_triage.get("errorCount", 0),
            "logTopIssues": log_sample,
            "heartbeatStalls": log_triage.get("heartbeatStalls", 0),
            "contractPassed": contract_ok,
            "acceptance": {
                "syntaxPassed": bool(syntax_gate["ok"]),
                "contractPassed": contract_ok,
                "syncedCount": int((sync_res or {}).get("copied") or 0),
                "lkgSnapshot": str((pre_sync_lkg or {}).get("name") or ""),
                "logEngine": str(log_triage.get("engine") or "rule_fallback"),
                "noiseFiltered": int(log_triage.get("noiseFilteredCount") or 0),
                "uiFindings": ui_findings_cnt,
                "logErrors": int(log_triage.get("errorCount") or 0),
                "kbContribution": kb_contrib_res if (isinstance(kb_contrib_res, dict) and kb_contrib_res.get("ok")) else None,
                "autoIssuesFiled": auto_filed_cnt + reported_cnt,
            },
            "notes": verdict_msg,
        })
    return out


def _backup_root(dev_root: Path | None = None) -> Path:
    d_root, _ = resolve_roots(dev_root)
    return d_root / ".gw-mcp-backups"


def recommend_tests_for_files(changed_files: list[str]) -> list[str]:
    """Map changed source paths to fast, targeted regression test commands."""
    recs: list[str] = []
    seen: set[str] = set()

    def _add(cmd: str) -> None:
        if cmd not in seen:
            seen.add(cmd)
            recs.append(cmd)

    for raw in (changed_files or []):
        p = str(raw or "").replace("\\", "/").lower()
        if any(k in p for k in ("dev_agent.py", "mcp_gateway.py", "mcp_optimizer.py", "knowledge_base.py")):
            _add("python -m unittest tests/test_dev_agent.py -v")
        if "micro_models.py" in p or "models" in p:
            _add("python -m unittest tests/test_micro_models.py -v")
        if p.startswith("web/") and p.endswith(".js"):
            _add(f"node --check {p}")
        if p.startswith("server/") and p.endswith(".py"):
            _add("python scripts/verify_and_sync_release.py")
    return recs[:8]


def create_lkg_snapshot(
    tag: str = "agent_lkg",
    dev_root: Path | None = None,
    release_root: Path | None = None,
    max_keep: int = 10,
) -> dict[str, Any]:
    """Snapshot critical release/server MCP & Agent files for automatic rollback with auto-rotation."""
    d_root, r_root = (dev_root, release_root) if (dev_root and release_root) else resolve_roots()
    safe_tag = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(tag or "lkg"))[:32]
    bname = f"{time.strftime('%Y%m%d_%H%M%S')}_{safe_tag}"
    broot = _backup_root(d_root)
    bdir = broot / bname
    if bdir.exists():
        bname = f"{bname}_{uuid.uuid4().hex[:4]}"
        bdir = broot / bname
    bdir.mkdir(parents=True, exist_ok=True)
    files_meta: list[dict[str, str]] = []
    targets = ("server/mcp_gateway.py", "server/mcp_daemon.py", "server/mcp_optimizer.py", "server/dev_agent.py", "server/main.py")
    for rel in targets:
        src = r_root / rel
        if not src.exists():
            continue
        dst = bdir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        files_meta.append({"file": rel, "sha256": _file_sha256(dst)})
    manifest = {"name": bname, "createdAt": time.time(), "releaseRoot": str(r_root), "files": files_meta}
    (bdir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    pruned = 0
    try:
        keep_n = max(1, int(max_keep or 10))
        all_snaps = sorted(
            [p for p in broot.iterdir() if p.is_dir() and (p / "manifest.json").exists()],
            key=lambda p: p.name,
        )
        if len(all_snaps) > keep_n:
            for old_dir in all_snaps[:-keep_n]:
                shutil.rmtree(old_dir, ignore_errors=True)
                pruned += 1
    except Exception:
        pass
    return {"ok": True, "name": bname, "path": str(bdir), "fileCount": len(files_meta), "prunedOldSnapshots": pruned}


def rollback_lkg_snapshot(backup_name: str = "", dev_root: Path | None = None, release_root: Path | None = None) -> dict[str, Any]:
    """Restore release/server files from the specified or latest LKG snapshot."""
    d_root, r_root = (dev_root, release_root) if (dev_root and release_root) else resolve_roots()
    broot = _backup_root(d_root)
    if not broot.exists():
        return {"ok": False, "error": "未找到 LKG 备份目录"}
    cands = sorted([p for p in broot.iterdir() if p.is_dir() and (p / "manifest.json").exists()], key=lambda p: p.name)
    if not cands:
        return {"ok": False, "error": "无可用的 LKG 快照"}
    chosen = next((p for p in cands if p.name == backup_name), None) if backup_name else cands[-1]
    if chosen is None:
        return {"ok": False, "error": f"未找到指定 LKG 快照：{backup_name}"}
    restored: list[str] = []
    try:
        mf = json.loads((chosen / "manifest.json").read_text(encoding="utf-8"))
        for item in (mf.get("files") or []):
            rel = str(item.get("file") or "") if isinstance(item, dict) else str(item)
            if not rel:
                continue
            src = chosen / rel
            if not src.exists():
                continue
            dst = r_root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            restored.append(rel)
    except Exception as ex:
        return {"ok": False, "error": f"回滚失败：{ex}", "backup": chosen.name}
    return {"ok": True, "backup": chosen.name, "restoredCount": len(restored), "restoredFiles": restored}


MODEL_SLOT_SCHEMA_VERSION = "1.0"
MODEL_SLOTS_CONTRACT: dict[str, dict[str, Any]] = {
    "log_triage": {
        "label": "日志归因分诊",
        "formats": [".onnx", ".gguf", ".npz", ".gwmodel"],
        "timeoutMs": 1500,
        "inputSchema": {"lines": "list[str]", "maxIssues": "int"},
        "outputSchema": {"ok": "bool", "severity": "str", "rootCause": "str", "topIssues": "list[dict]"},
        "fallback": "scan_recent_logs deterministic rules",
    },
    "kb_ranker": {
        "label": "KB/Skill 精准召回",
        "formats": [".onnx", ".gguf", ".npz", ".gwmodel"],
        "timeoutMs": 800,
        "inputSchema": {"intent": "str", "module": "str", "candidates": "list[{id,title,rule}]"},
        "outputSchema": {"ok": "bool", "rankedIds": "list[str]"},
        "fallback": "knowledge_base.query_kb lexical scoring",
    },
}


def get_model_slot_contract() -> dict[str, Any]:
    """Return the drop-in micro-model slot specification for external training workflows."""
    return {
        "schemaVersion": MODEL_SLOT_SCHEMA_VERSION,
        "modelsDir": str(gw_data_manager.GW_DATA_ROOT / "models"),
        "manifestFile": "manifest.json",
        "slots": MODEL_SLOTS_CONTRACT,
        "fallbackPolicy": "timeout_or_error_auto_fallback_to_rules",
    }


def _detect_model_slots() -> dict[str, Any]:
    """Discover optional drop-in micro-model weights without coupling to training code."""
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    found = sorted([p.name for p in mdir.glob("*") if p.is_file()]) if mdir.exists() else []
    manifest_ok = False
    manifest_slots: dict[str, Any] = {}
    mf_path = mdir / "manifest.json"
    if mf_path.exists():
        try:
            mf = json.loads(mf_path.read_text(encoding="utf-8"))
            if isinstance(mf, dict) and isinstance(mf.get("slots"), dict):
                manifest_ok = True
                manifest_slots = mf["slots"]
        except Exception:
            manifest_ok = False

    def _slot_ready(slot_key: str, kw: str) -> bool:
        entry = manifest_slots.get(slot_key)
        if isinstance(entry, dict) and entry.get("file"):
            if (mdir / str(entry["file"])).is_file():
                return True
        exts = tuple(MODEL_SLOTS_CONTRACT[slot_key]["formats"])
        return any(kw in n.lower() and n.lower().endswith(exts) for n in found)

    disabled_slots = micro_models.get_disabled_slots(mdir) if micro_models is not None else set()
    log_ready = _slot_ready("log_triage", "log") and ("log_triage" not in disabled_slots)
    kb_ready = (_slot_ready("kb_ranker", "kb") or _slot_ready("kb_ranker", "rank")) and ("kb_ranker" not in disabled_slots)
    mcp_entry = manifest_slots.get("mcp_selector")
    mcp_ready = bool(
        (isinstance(mcp_entry, dict) and mcp_entry.get("file") and (mdir / str(mcp_entry["file"])).is_file())
        or any("selector" in n.lower() and n.lower().endswith((".npz", ".onnx", ".gwmodel")) for n in found)
    ) and ("mcp_selector" not in disabled_slots)
    hw_info = {}
    if micro_models is not None:
        try:
            hw_info = micro_models.probe_hardware()
        except Exception:
            hw_info = {}
    return {
        "schemaVersion": MODEL_SLOT_SCHEMA_VERSION,
        "modelsDir": str(mdir),
        "manifestValid": manifest_ok,
        "logTriage": "model_ready" if log_ready else "rule_fallback",
        "kbRanker": "model_ready" if kb_ready else "rule_fallback",
        "mcpSelector": "model_ready" if mcp_ready else "rule_fallback",
        "installedCount": len([n for n in found if n.lower() != "manifest.json"]),
        "files": found[:10],
        "hardware": hw_info,
    }


def probe_model_slots() -> dict[str, Any]:
    """Run a non-destructive self-check of GW-Data/models drop-in slots and fallback readiness."""
    info = _detect_model_slots()
    ready_slots = [k for k, v in (("log_triage", info["logTriage"]), ("kb_ranker", info["kbRanker"])) if v == "model_ready"]
    return {
        "ok": True,
        "schemaVersion": MODEL_SLOT_SCHEMA_VERSION,
        "modelsDir": info["modelsDir"],
        "readySlots": ready_slots,
        "fallbackSlots": [k for k in ("log_triage", "kb_ranker") if k not in ready_slots],
        "slots": info,
        "contract": get_model_slot_contract(),
        "message": (
            f"模型槽探测完成：已加载 {len(ready_slots)}/2 个微型模型，其余自动走规则兜底"
            if ready_slots
            else "模型槽就绪（当前 0 个外部权重，全部走纯规则兜底 · 零依赖稳定运行）"
        ),
    }


_AUTO_RETRAIN_LOCK = threading.Lock()
_AUTO_RETRAIN_RUNNING = False
_AUTO_RETRAIN_COOLDOWN_SEC = 300.0


def _auto_train_state_file() -> Path:
    return gw_data_manager.GW_DATA_ROOT / "models" / "auto_train_state.json"


def _evolution_history_file() -> Path:
    return gw_data_manager.GW_DATA_ROOT / "models" / "evolution_history.jsonl"


def _load_auto_train_state() -> dict[str, Any]:
    fp = _auto_train_state_file()
    base = {
        "enabled": True,
        "cooldownSec": int(_AUTO_RETRAIN_COOLDOWN_SEC),
        "lastTrainTs": 0.0,
        "lastTrainAt": "",
        "lastTrigger": "",
        "lastEpisodeCount": 0,
        "lastKbCount": 0,
        "lastHintCount": 0,
    }
    if fp.is_file():
        try:
            d = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(d, dict):
                base.update(d)
        except Exception:
            pass
    return base


def _save_auto_train_state(st: dict[str, Any]) -> None:
    try:
        fp = _auto_train_state_file()
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def _read_evolution_history(limit: int = 8) -> list[dict[str, Any]]:
    fp = _evolution_history_file()
    if not fp.is_file():
        return []
    out: list[dict[str, Any]] = []
    try:
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            ln = ln.strip()
            if not ln:
                continue
            obj = json.loads(ln)
            if isinstance(obj, dict):
                out.append(obj)
    except Exception:
        return []
    return out[-max(1, limit):][::-1]


def _append_evolution_history(rec: dict[str, Any]) -> None:
    try:
        fp = _evolution_history_file()
        fp.parent.mkdir(parents=True, exist_ok=True)
        lines: list[str] = []
        if fp.is_file():
            lines = [ln for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
        lines.append(json.dumps(rec, ensure_ascii=False))
        fp.write_text("\n".join(lines[-50:]) + "\n", encoding="utf-8")
    except Exception:
        pass


def _list_external_models(ext_dir: Path, hw: dict[str, Any]) -> list[dict[str, Any]]:
    if not ext_dir.exists():
        return []
    vram = float(hw.get("vramGb") or 0.0)
    gpu_name = str(hw.get("gpuName") or "CPU Only")
    items: list[dict[str, Any]] = []
    for sub in sorted(ext_dir.iterdir()):
        if sub.is_dir():
            mf = sub / "model.json"
            if not mf.is_file():
                continue
            try:
                meta = json.loads(mf.read_text(encoding="utf-8"))
                if not isinstance(meta, dict):
                    continue
                min_vram = float(meta.get("minVramGb") or 0.0)
                fit_ok = (min_vram <= 0.0) or (vram >= min_vram)
                items.append({
                    "id": str(meta.get("id") or sub.name),
                    "name": str(meta.get("name") or sub.name),
                    "taskType": str(meta.get("taskType") or "vision_seg"),
                    "file": str(meta.get("file") or ""),
                    "sizeMb": round(float(meta.get("sizeMb") or 0.0), 2),
                    "minVramGb": min_vram,
                    "importedAt": str(meta.get("importedAt") or ""),
                    "hardwareFit": "full_ready" if fit_ok else "inference_only_or_migrate",
                    "fitNote": (
                        f"显存达标（{gpu_name} {vram:.1f} GB ≥ {min_vram:.1f} GB）"
                        if fit_ok
                        else f"本机 {gpu_name} ({vram:.1f} GB) 低于微调门槛 {min_vram:.1f} GB：仅建议轻量推理，微调请迁移高显存工作站"
                    ),
                })
            except Exception:
                continue
    return items


def get_models_console_status() -> dict[str, Any]:
    """Return full status for the AI Console 'Models' tab: hardware, dynamic micro-models, auto-train, overlay, external."""
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    slots_info = _detect_model_slots()
    disabled = micro_models.get_disabled_slots(mdir) if micro_models is not None else set()
    hw = slots_info.get("hardware") or (micro_models.probe_hardware() if micro_models is not None else {})

    reg_specs = micro_models.list_registered_model_specs() if micro_models is not None else []
    specs = [(s["id"], s["name"], s["desc"], s["file"], s["metaFile"], bool(s.get("isCustom"))) for s in reg_specs]
    known_ids = {s[0] for s in specs}
    models_list: list[dict[str, Any]] = []
    ready_cnt = 0
    for sid, name, desc, npz_name, meta_name, is_custom in specs:
        npz_fp = mdir / npz_name
        meta_fp = mdir / meta_name
        exists = npz_fp.is_file() and meta_fp.is_file()
        is_dis = sid in disabled
        if exists and not is_dis:
            status = "model_ready"
            ready_cnt += 1
        elif exists and is_dis:
            status = "disabled_fallback"
        else:
            status = "rule_fallback"

        size_kb = 0.0
        updated_at = 0.0
        if npz_fp.is_file():
            size_kb += npz_fp.stat().st_size / 1024.0
            updated_at = max(updated_at, npz_fp.stat().st_mtime)
        if meta_fp.is_file():
            size_kb += meta_fp.stat().st_size / 1024.0
            updated_at = max(updated_at, meta_fp.stat().st_mtime)

        meta_clean: dict[str, Any] = {}
        if meta_fp.is_file():
            try:
                raw_m = json.loads(meta_fp.read_text(encoding="utf-8"))
                if isinstance(raw_m, dict):
                    for k in ("version", "updatedAt", "trainMs", "evalAccuracy", "evalCount", "perClass", "hygiene", "docCount", "hintCount", "recipeCount", "trackedFiles", "episodeCount", "sampleCount", "classes", "numSamples"):
                        if k in raw_m:
                            meta_clean[k] = raw_m[k]
                    if isinstance(raw_m.get("vocab"), dict):
                        meta_clean["vocabSize"] = len(raw_m["vocab"])
            except Exception:
                pass

        models_list.append({
            "id": sid,
            "name": name,
            "desc": desc,
            "status": status,
            "enabled": not is_dis,
            "isCustom": is_custom,
            "file": npz_name,
            "sizeKb": round(size_kb, 1),
            "updatedAt": round(updated_at, 3) if updated_at else 0,
            "meta": meta_clean,
        })

    # Dynamic custom slots from manifest.json (drop-in extensibility without UI code changes)
    mf_fp = mdir / "manifest.json"
    if mf_fp.is_file():
        try:
            mf = json.loads(mf_fp.read_text(encoding="utf-8"))
            for c_id, c_info in (mf.get("slots") or {}).items():
                if c_id in known_ids or not isinstance(c_info, dict):
                    continue
                c_file = str(c_info.get("file") or "")
                c_fp = (mdir / c_file) if c_file else None
                exists = bool(c_fp and c_fp.is_file())
                is_dis = c_id in disabled
                st = "model_ready" if (exists and not is_dis) else ("disabled_fallback" if exists else "rule_fallback")
                if st == "model_ready":
                    ready_cnt += 1
                sz = round(c_fp.stat().st_size / 1024.0, 1) if exists and c_fp else 0.0
                models_list.append({
                    "id": c_id,
                    "name": str(c_info.get("name") or c_id),
                    "desc": str(c_info.get("desc") or "通过 manifest.json 动态接入的自定义微型模型槽"),
                    "status": st,
                    "enabled": not is_dis,
                    "isCustom": True,
                    "file": c_file,
                    "sizeKb": sz,
                    "updatedAt": round(c_fp.stat().st_mtime, 3) if exists and c_fp else 0,
                    "meta": {k: v for k, v in c_info.items() if k not in ("file", "name", "desc")},
                })
        except Exception:
            pass

    ov_fp = mdir / "log_triage_local_overlay.jsonl"
    ov_items: list[dict[str, Any]] = []
    if ov_fp.is_file():
        try:
            for idx, ln in enumerate(ov_fp.read_text(encoding="utf-8", errors="ignore").splitlines()):
                ln = ln.strip()
                if not ln:
                    continue
                obj = json.loads(ln)
                if isinstance(obj, dict):
                    ov_items.append({
                        "index": idx,
                        "ts": str(obj.get("ts") or ""),
                        "label": str(obj.get("label") or ""),
                        "text": str(obj.get("text") or "")[:140],
                        "note": str(obj.get("note") or "")[:80],
                    })
        except Exception:
            pass

    ext_dir = mdir / "external"
    ext_items = _list_external_models(ext_dir, hw)
    auto_st = _load_auto_train_state()
    return {
        "ok": True,
        "schemaVersion": MODEL_SLOT_SCHEMA_VERSION,
        "modelsDir": str(mdir),
        "manifestValid": bool(slots_info.get("manifestValid")),
        "readyCount": ready_cnt,
        "totalSlots": len(models_list),
        "disabledSlots": sorted(disabled),
        "hardware": hw,
        "inferenceStats": micro_models.get_inference_stats(mdir) if micro_models is not None else {},
        "selfCheck": micro_models.validate_all_models(mdir, auto_heal=True) if micro_models is not None else {},
        "selfHealEvents": micro_models.get_self_heal_events(mdir, limit=6) if micro_models is not None else [],
        "autoTrain": {
            "enabled": bool(auto_st.get("enabled", True)),
            "cooldownSec": int(auto_st.get("cooldownSec") or _AUTO_RETRAIN_COOLDOWN_SEC),
            "lastTrainAt": str(auto_st.get("lastTrainAt") or ""),
            "lastTrigger": str(auto_st.get("lastTrigger") or ""),
            "running": _AUTO_RETRAIN_RUNNING,
            "history": _read_evolution_history(limit=8),
        },
        "models": models_list,
        "overlay": {
            "count": len(ov_items),
            "path": str(ov_fp),
            "items": ov_items[-20:][::-1],
        },
        "externalModels": {
            "dir": str(ext_dir),
            "count": len(ext_items),
            "items": ext_items[:20],
            "canTrainVisionFull": bool(hw.get("canTrainVisionFull")),
        },
    }


def retrain_micro_models(*, trigger: str = "manual", guard_regression: bool = True) -> dict[str, Any]:
    """Incrementally retrain all 3 pure-CPU micro-models with accuracy regression guard & evolution log."""
    if micro_models is None:
        return {"ok": False, "error": "micro_models 模块未加载"}
    t0 = time.perf_counter()
    dev_root, release_root = resolve_roots()
    logs_dir = release_root / "logs"
    if not logs_dir.exists():
        logs_dir = dev_root / "logs"
    models_dir = gw_data_manager.GW_DATA_ROOT / "models"
    dataset_dir = gw_data_manager.GW_DATA_ROOT / "dev_agent" / "datasets"
    hints_path = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "GeoWorkspaceStudio" / "mcp_accel" / "selector_hints.json"

    # Snapshot previous log_triage weights for regression rollback guard
    prev_log_npz = (models_dir / "log_triage_base.npz").read_bytes() if (models_dir / "log_triage_base.npz").is_file() else None
    prev_log_meta_bytes = (models_dir / "log_triage_meta.json").read_bytes() if (models_dir / "log_triage_meta.json").is_file() else None
    prev_log_acc: float | None = None
    if prev_log_meta_bytes:
        try:
            pm = json.loads(prev_log_meta_bytes.decode("utf-8"))
            if isinstance(pm, dict) and pm.get("evalAccuracy") is not None:
                prev_log_acc = float(pm["evalAccuracy"])
        except Exception:
            prev_log_acc = None

    # Snapshot LKG for all registered slots before retraining (unified self-heal)
    builtin_ids = {s["id"] for s in micro_models.list_registered_model_specs()}
    for sid in builtin_ids:
        micro_models.snapshot_slot_lkg(models_dir, sid)

    # Preserve any custom slots already registered in manifest.json
    slots_meta: dict[str, dict[str, Any]] = {}
    mf_fp = models_dir / "manifest.json"
    if mf_fp.is_file():
        try:
            old_mf = json.loads(mf_fp.read_text(encoding="utf-8"))
            for k, v in (old_mf.get("slots") or {}).items():
                if k not in builtin_ids and isinstance(v, dict):
                    slots_meta[k] = v
        except Exception:
            pass

    results: dict[str, Any] = {}
    regression_blocked = False

    r_log = micro_models.train_log_triage_from_logs(logs_dir, models_dir, dataset_dir=dataset_dir)
    if r_log.get("ok") and guard_regression and prev_log_acc is not None and prev_log_npz is not None and prev_log_meta_bytes is not None:
        new_acc = float(r_log.get("evalAccuracy") or 0.0)
        if new_acc + 0.03 < prev_log_acc:
            (models_dir / "log_triage_base.npz").write_bytes(prev_log_npz)
            (models_dir / "log_triage_meta.json").write_bytes(prev_log_meta_bytes)
            regression_blocked = True
            r_log["regressionBlocked"] = True
            r_log["prevEvalAccuracy"] = prev_log_acc
            r_log["evalAccuracy"] = prev_log_acc
    results["log_triage"] = r_log
    if r_log.get("ok"):
        slots_meta["log_triage"] = {
            "file": "log_triage_base.npz",
            "metaFile": "log_triage_meta.json",
            "evalAccuracy": r_log.get("evalAccuracy"),
            "sizeKb": (r_log.get("saved") or {}).get("sizeKb"),
        }

    kb_entries = (knowledge_base.query_kb(limit=300).get("entries") or [])
    r_kb = micro_models.train_kb_ranker_from_entries(kb_entries, models_dir)
    results["kb_ranker"] = r_kb
    if r_kb.get("ok"):
        slots_meta["kb_ranker"] = {
            "file": "kb_ranker_base.npz",
            "metaFile": "kb_ranker_meta.json",
            "docCount": (r_kb.get("fit") or {}).get("docCount"),
            "sizeKb": (r_kb.get("saved") or {}).get("sizeKb"),
        }

    hint_count = 0
    if hints_path.exists():
        r_sel = micro_models.train_mcp_selector_from_hints(hints_path, models_dir)
        results["mcp_selector"] = r_sel
        if r_sel.get("ok"):
            hint_count = int((r_sel.get("fit") or {}).get("hintCount") or 0)
            slots_meta["mcp_selector"] = {
                "file": "mcp_selector_base.npz",
                "metaFile": "mcp_selector_meta.json",
                "hintCount": hint_count,
                "sizeKb": (r_sel.get("saved") or {}).get("sizeKb"),
            }

    episodes_all = _read_recent_episodes(limit=400)
    dev_issues_all: list[dict[str, Any]] = []
    try:
        import mcp_gateway
        if hasattr(mcp_gateway, "list_dev_issues"):
            dev_issues_all = list((mcp_gateway.list_dev_issues(include_closed=True) or {}).get("issues") or [])
    except Exception:
        pass

    r_rec = micro_models.train_error_recipe_matcher(kb_entries, dev_issues_all, episodes_all, models_dir)
    results["error_recipe_matcher"] = r_rec
    if r_rec.get("ok"):
        slots_meta["error_recipe_matcher"] = {
            "file": "error_recipe_matcher_base.npz",
            "metaFile": "error_recipe_matcher_meta.json",
            "recipeCount": (r_rec.get("fit") or {}).get("recipeCount"),
            "sizeKb": (r_rec.get("saved") or {}).get("sizeKb"),
        }

    r_imp = micro_models.train_change_impact_ranker(episodes_all, kb_entries, models_dir)
    results["change_impact_ranker"] = r_imp
    if r_imp.get("ok"):
        slots_meta["change_impact_ranker"] = {
            "file": "change_impact_ranker_base.npz",
            "metaFile": "change_impact_ranker_meta.json",
            "trackedFiles": (r_imp.get("fit") or {}).get("trackedFiles"),
            "episodeCount": (r_imp.get("fit") or {}).get("episodeCount"),
            "sizeKb": (r_imp.get("saved") or {}).get("sizeKb"),
        }

    prev_ui_acc: float | None = None
    ui_meta_fp = models_dir / "ui_flow_anomaly_scorer_meta.json"
    if ui_meta_fp.is_file():
        try:
            um = json.loads(ui_meta_fp.read_text(encoding="utf-8"))
            if isinstance(um, dict) and um.get("evalAccuracy") is not None:
                prev_ui_acc = float(um["evalAccuracy"])
        except Exception:
            pass
    r_ui = micro_models.train_ui_flow_anomaly_scorer(episodes_all, dev_issues_all, models_dir)
    if r_ui.get("ok") and guard_regression and prev_ui_acc is not None:
        new_ui_acc = float(r_ui.get("evalAccuracy") or 0.0)
        if new_ui_acc + 0.05 < prev_ui_acc:
            if micro_models.restore_slot_lkg(models_dir, "ui_flow_anomaly_scorer", reason="regression_guard"):
                regression_blocked = True
                r_ui["regressionBlocked"] = True
                r_ui["evalAccuracy"] = prev_ui_acc
    results["ui_flow_anomaly_scorer"] = r_ui
    if r_ui.get("ok"):
        slots_meta["ui_flow_anomaly_scorer"] = {
            "file": "ui_flow_anomaly_scorer_base.npz",
            "metaFile": "ui_flow_anomaly_scorer_meta.json",
            "evalAccuracy": r_ui.get("evalAccuracy"),
            "sampleCount": (r_ui.get("fit") or {}).get("sampleCount"),
            "sizeKb": (r_ui.get("saved") or {}).get("sizeKb"),
        }

    # Train any custom slots registered via register_model_slot(trainFn=...)
    for sp in micro_models.list_registered_model_specs():
        if sp.get("isCustom") and callable(sp.get("trainFn")):
            try:
                cr = sp["trainFn"](models_dir)
                results[sp["id"]] = cr
                if isinstance(cr, dict) and cr.get("ok"):
                    slots_meta[sp["id"]] = {
                        "file": sp["file"],
                        "metaFile": sp["metaFile"],
                        "name": sp["name"],
                        "desc": sp["desc"],
                    }
            except Exception as ex:
                results[sp["id"]] = {"ok": False, "error": str(ex)[:160]}

    if slots_meta:
        micro_models.write_models_manifest(models_dir, slots_meta)
    micro_models.clear_model_caches()
    self_check_res = micro_models.validate_all_models(models_dir, auto_heal=True)
    # Refresh LKG snapshots for healthy slots
    for sl in (self_check_res.get("slots") or []):
        if sl.get("ok"):
            micro_models.snapshot_slot_lkg(models_dir, sl["id"])
    total_ms = round((time.perf_counter() - t0) * 1000, 1)
    ok_cnt = sum(1 for v in results.values() if isinstance(v, dict) and v.get("ok"))

    now_ts = time.time()
    now_str = time.strftime("%Y-%m-%d %H:%M:%S")
    ep_cnt = len(_read_recent_episodes(limit=500))
    st = _load_auto_train_state()
    st.update({
        "lastTrainTs": round(now_ts, 3),
        "lastTrainAt": now_str,
        "lastTrigger": trigger,
        "lastEpisodeCount": ep_cnt,
        "lastKbCount": len(kb_entries),
        "lastHintCount": hint_count,
    })
    _save_auto_train_state(st)
    _append_evolution_history({
        "at": now_str,
        "trigger": trigger,
        "trainedCount": ok_cnt,
        "totalMs": total_ms,
        "logEvalAccuracy": r_log.get("evalAccuracy") if isinstance(r_log, dict) else None,
        "kbDocCount": len(kb_entries),
        "mcpHintCount": hint_count,
        "regressionBlocked": regression_blocked,
    })

    msg = f"增量重训完成：{ok_cnt}/{len(results)} 个微型模型已热更新（耗时 {total_ms} ms）"
    if regression_blocked:
        msg += "；日志分诊新权重准确率下降超阈值，已自动回滚保留旧版"
    return {
        "ok": ok_cnt > 0,
        "trainedCount": ok_cnt,
        "totalMs": total_ms,
        "regressionBlocked": regression_blocked,
        "message": msg,
        "results": results,
        "status": get_models_console_status(),
    }


def set_auto_retrain_enabled(enabled: bool) -> dict[str, Any]:
    st = _load_auto_train_state()
    st["enabled"] = bool(enabled)
    _save_auto_train_state(st)
    return {
        "ok": True,
        "enabled": bool(enabled),
        "message": f"对话自增长（后台空闲自动增量重训）已{'开启' if enabled else '暂停'}",
        "status": get_models_console_status(),
    }


def maybe_trigger_auto_retrain(reason: str = "episode") -> bool:
    """Non-blocking flywheel trigger: starts background CPU retrain when cooldown & new-data thresholds are met."""
    global _AUTO_RETRAIN_RUNNING
    if micro_models is None:
        return False
    st = _load_auto_train_state()
    if not st.get("enabled", True):
        return False
    now = time.time()
    cooldown = float(st.get("cooldownSec") or _AUTO_RETRAIN_COOLDOWN_SEC)
    if (now - float(st.get("lastTrainTs") or 0.0)) < cooldown:
        return False
    if not _AUTO_RETRAIN_LOCK.acquire(blocking=False):
        return False
    try:
        if _AUTO_RETRAIN_RUNNING:
            return False
        ep_cnt = len(_read_recent_episodes(limit=500))
        kb_cnt = len(knowledge_base.query_kb(limit=300).get("entries") or [])
        hints_path = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "GeoWorkspaceStudio" / "mcp_accel" / "selector_hints.json"
        hint_cnt = 0
        if hints_path.is_file():
            try:
                hd = json.loads(hints_path.read_text(encoding="utf-8"))
                hint_cnt = len(hd) if isinstance(hd, dict) else 0
            except Exception:
                pass
        has_new_fuel = (
            (ep_cnt - int(st.get("lastEpisodeCount") or 0)) >= 10
            or kb_cnt != int(st.get("lastKbCount") or 0)
            or (hint_cnt - int(st.get("lastHintCount") or 0)) >= 5
            or reason == "verify_fix"
        )
        if not has_new_fuel:
            return False
        _AUTO_RETRAIN_RUNNING = True

        def _bg() -> None:
            global _AUTO_RETRAIN_RUNNING
            try:
                retrain_micro_models(trigger=f"auto:{reason}", guard_regression=True)
            except Exception:
                pass
            finally:
                _AUTO_RETRAIN_RUNNING = False

        threading.Thread(target=_bg, name="gw-micro-model-flywheel", daemon=True).start()
        return True
    finally:
        _AUTO_RETRAIN_LOCK.release()


def record_ai_feedback_overlay(text: str, label: str, note: str = "") -> dict[str, Any]:
    """Feed verified external AI fix/correction into Local Overlay and nudge auto-retrain flywheel."""
    if micro_models is None or not str(text or "").strip():
        return {"ok": False, "error": "empty_or_unavailable"}
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    res = micro_models.add_local_overlay_correction(mdir, str(text), str(label), note=str(note))
    if res.get("ok"):
        maybe_trigger_auto_retrain(reason="verify_fix")
    return res


def import_external_model(
    source_path: str,
    *,
    name: str = "",
    task_type: str = "vision_seg",
    min_vram_gb: float = 6.0,
) -> dict[str, Any]:
    """Import an external/business weight file into GW-Data/models/external/ with hardware VRAM check."""
    raw_p = str(source_path or "").strip().strip('"').strip("'")
    if not raw_p:
        return {"ok": False, "error": "请填写外部模型权重文件路径（支持 .onnx/.pt/.pth/.safetensors/.gguf/.npz/.zip）"}
    src = Path(raw_p)
    if not src.is_file():
        return {"ok": False, "error": f"找不到模型文件：{src}"}
    allowed_exts = {".onnx", ".pt", ".pth", ".safetensors", ".gguf", ".npz", ".zip", ".gwmodel"}
    if src.suffix.lower() not in allowed_exts:
        return {"ok": False, "error": f"不支持的权重后缀 {src.suffix}（仅支持 {', '.join(sorted(allowed_exts))}）"}
    safe_name = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fa5]+", "_", (name or src.stem).strip()).strip("_") or f"model_{uuid.uuid4().hex[:6]}"
    model_id = f"{safe_name}_{uuid.uuid4().hex[:4]}"
    ext_root = gw_data_manager.GW_DATA_ROOT / "models" / "external" / model_id
    ext_root.mkdir(parents=True, exist_ok=True)
    dst = ext_root / src.name
    shutil.copy2(src, dst)
    size_mb = round(dst.stat().st_size / (1024.0 * 1024.0), 2)
    hw = micro_models.probe_hardware() if micro_models is not None else {}
    vram = float(hw.get("vramGb") or 0.0)
    fit_ok = (min_vram_gb <= 0.0) or (vram >= min_vram_gb)
    meta = {
        "id": model_id,
        "name": (name or src.stem).strip(),
        "taskType": str(task_type or "vision_seg").strip(),
        "file": src.name,
        "sizeMb": size_mb,
        "minVramGb": round(float(min_vram_gb), 1),
        "importedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    (ext_root / "model.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    msg = (
        f"已导入外部模型「{meta['name']}」（{size_mb} MB），本机显存达标"
        if fit_ok
        else f"已导入「{meta['name']}」（{size_mb} MB）；本机显存 {vram:.1f} GB 低于微调门槛 {min_vram_gb:.1f} GB，仅建议推理、微调请迁移高配机"
    )
    return {"ok": True, "model": meta, "hardwareFit": "full_ready" if fit_ok else "inference_only_or_migrate", "message": msg, "status": get_models_console_status()}


def remove_external_model(model_id: str) -> dict[str, Any]:
    mid = str(model_id or "").strip()
    if not mid or "/" in mid or "\\" in mid or ".." in mid:
        return {"ok": False, "error": "无效的外部模型 ID"}
    target = gw_data_manager.GW_DATA_ROOT / "models" / "external" / mid
    if not target.exists():
        return {"ok": False, "error": f"未找到外部模型：{mid}"}
    shutil.rmtree(target, ignore_errors=True)
    return {"ok": True, "removed": mid, "message": f"已移除外部模型：{mid}", "status": get_models_console_status()}


def export_contribution_bundle() -> dict[str, Any]:
    """Export sanitized Local Overlay + local dataset rows as a privacy-checked JSONL for Git PR collaboration."""
    if micro_models is None:
        return {"ok": False, "error": "micro_models 模块未加载"}
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    ddir = gw_data_manager.GW_DATA_ROOT / "dev_agent" / "datasets"
    sources = [mdir / "log_triage_local_overlay.jsonl", ddir / "log_triage_train.jsonl"]
    seen: dict[str, str] = {}
    rows: list[dict[str, str]] = []
    leaks_skipped = 0
    for fp in sources:
        if not fp.is_file():
            continue
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            ln = ln.strip()
            if not ln:
                continue
            try:
                obj = json.loads(ln)
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue
            txt = micro_models.sanitize_log_text(str(obj.get("text") or ""), limit=300)
            lbl = str(obj.get("label") or "").strip()
            if not txt or lbl not in micro_models.CLASS_DESC_ZH:
                continue
            if micro_models.has_privacy_leak(txt):
                leaks_skipped += 1
                continue
            if txt in seen:
                continue
            seen[txt] = lbl
            rows.append({"text": txt, "label": lbl})

    exp_dir = mdir / "exports"
    exp_dir.mkdir(parents=True, exist_ok=True)
    out_fp = exp_dir / f"contrib_log_triage_{time.strftime('%Y%m%d_%H%M%S')}.jsonl"
    out_fp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + ("\n" if rows else ""), encoding="utf-8")
    hyg = micro_models.check_dataset_hygiene([out_fp]) if rows else {"ok": True, "privacyLeaks": 0, "labelConflicts": 0}
    if not hyg.get("ok"):
        out_fp.unlink(missing_ok=True)
        return {"ok": False, "error": "脱敏或冲突复检未通过，已拦截导出", "hygiene": hyg}
    return {
        "ok": True,
        "count": len(rows),
        "leaksSkipped": leaks_skipped,
        "path": str(out_fp),
        "hygiene": hyg,
        "message": f"已导出脱敏贡献包（{len(rows)} 条，0 隐私泄露）：{out_fp.name}",
    }


def toggle_model_slot(slot_id: str, enabled: bool) -> dict[str, Any]:
    if micro_models is None:
        return {"ok": False, "error": "micro_models 模块未加载"}
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    res = micro_models.set_slot_enabled(mdir, slot_id, enabled)
    if res.get("ok"):
        res["message"] = f"已{'启用' if enabled else '停用（切为规则兜底）'}模型槽：{slot_id}"
        res["status"] = get_models_console_status()
    return res


def clear_local_overlay(index: int | None = None) -> dict[str, Any]:
    mdir = gw_data_manager.GW_DATA_ROOT / "models"
    ov_fp = mdir / "log_triage_local_overlay.jsonl"
    if not ov_fp.is_file():
        return {"ok": True, "removed": 0, "message": "本机个人覆盖层当前为空"}
    try:
        lines = [ln for ln in ov_fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
        if index is None or index < 0:
            ov_fp.unlink(missing_ok=True)
            removed = len(lines)
        else:
            if 0 <= index < len(lines):
                lines.pop(index)
                removed = 1
                if lines:
                    ov_fp.write_text("\n".join(lines) + "\n", encoding="utf-8")
                else:
                    ov_fp.unlink(missing_ok=True)
            else:
                removed = 0
        if micro_models is not None:
            micro_models.clear_model_caches()
        return {"ok": True, "removed": removed, "message": f"已清理 {removed} 条个人覆盖层记录", "status": get_models_console_status()}
    except Exception as ex:
        return {"ok": False, "error": f"清理覆盖层失败：{ex}"}


def _evolution_state_file() -> Path:
    return gw_data_manager.GW_DATA_ROOT / "dev_agent" / "evolution_state.json"


def _load_evolution_state() -> dict[str, Any]:
    fp = _evolution_state_file()
    if fp.exists():
        try:
            d = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(d, dict):
                return {"decisions": d.get("decisions") if isinstance(d.get("decisions"), dict) else {}}
        except Exception:
            pass
    return {"decisions": {}}


def _save_evolution_state(state: dict[str, Any]) -> None:
    fp = _evolution_state_file()
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def _prop_id(module: str, kind: str, title: str) -> str:
    raw = f"{module.lower()}|{kind.lower()}|{title.strip().lower()}"
    return "prop_" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]


def generate_evolution_proposals(
    *,
    episodes: list[dict[str, Any]] | None = None,
    opt_summary: dict[str, Any] | None = None,
    log_triage: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Synthesize actionable KB evolution proposals from episodes, MCP friction, and logs."""
    eps = episodes if episodes is not None else _read_recent_episodes(limit=80)
    opt = opt_summary if opt_summary is not None else mcp_optimizer.get_optimizer_summary()
    logs = log_triage if log_triage is not None else scan_recent_logs(max_lines=160)
    ev_state = _load_evolution_state()
    decisions = ev_state.get("decisions") or {}

    raw_props: list[dict[str, Any]] = []

    # 1. Repeated failed delivery / syntax gate episodes
    failed_eps = [e for e in eps if not e.get("ok", True)]
    if len(failed_eps) >= 2:
        raw_props.append({
            "module": "mcp",
            "kind": "pitfall",
            "title": "高频交付门禁拦截：改码后先做语法与契约预检再同步 release",
            "rule": f"近期 Agent 轨迹中连续出现 {len(failed_eps)} 次交付/语法门禁拦截，建议每次修改 server/ 或 web/ 后先执行 gis_agent_deliver_and_verify(mode='check_only') 确认语法与契约通过，再同步至 release\。",
            "evidence": f"失败轨迹 {len(failed_eps)} 次",
            "suggestedScope": "local",
        })

    # 2. Repeated 4D UI audit findings across episodes
    ui_warn_eps = [e for e in eps if int(e.get("uiAuditFindings") or 0) > 0]
    if len(ui_warn_eps) >= 2:
        raw_props.append({
            "module": "ui_visual_qa",
            "kind": "rule",
            "title": "4D 界面审计重复检出异常：前端改动后必须复核溢出与对比度",
            "rule": f"近期有 {len(ui_warn_eps)} 次 Agent 体检检出 4D 界面告警，前端样式与面板改动后必须执行 reload_ui + gis_dev_ui_audit + ui_screenshot 双重核验。",
            "evidence": f"4D 告警轨迹 {len(ui_warn_eps)} 次",
            "suggestedScope": "local",
        })

    # 3. Repeated MCP tool friction from optimizer
    friction = opt.get("recentFriction") or []
    if isinstance(friction, list) and friction:
        tool_cnt: Counter[str] = Counter()
        sample_err: dict[str, str] = {}
        for f in friction:
            if not isinstance(f, dict):
                continue
            tname = str(f.get("tool") or f.get("name") or "").strip()
            if not tname:
                continue
            tool_cnt[tname] += 1
            if tname not in sample_err:
                sample_err[tname] = redact_text(str(f.get("error") or f.get("reason") or "调用失败/超时"), limit=90)
        for tname, cnt in tool_cnt.most_common(2):
            if cnt >= 2:
                raw_props.append({
                    "module": "mcp",
                    "kind": "hotpath",
                    "title": f"高频摩擦工具 {tname}：优先核对作用域与可见性再调用",
                    "rule": f"近期 MCP 监控记录到 {tname} 发生 {cnt} 次摩擦（典型原因：{sample_err.get(tname, '')}），调用前应先用 inspect 或显式 scope 锁定目标控件，减少盲点重试。",
                    "evidence": f"MCP 摩擦 {cnt} 次",
                    "suggestedScope": "local",
                })

    # 4. Recurring log errors or heartbeat stalls
    err_cnt = int(logs.get("errorCount") or 0)
    stall_cnt = int(logs.get("heartbeatStalls") or 0)
    if err_cnt >= 3 or stall_cnt >= 1:
        top = (logs.get("topIssues") or [{}])[0]
        comp = str(top.get("component") or "runtime")
        summ = redact_text(str(top.get("summary") or "高频异常"), limit=100)
        raw_props.append({
            "module": "general",
            "kind": "perf" if stall_cnt >= 1 else "pitfall",
            "title": f"运行日志高频异常（{comp}）：优先排查根因避免带病交付",
            "rule": f"近期日志扫出 {err_cnt} 条错误、{stall_cnt} 次心跳停滞（高频项：{comp} · {summ}），提交交付前须先定位并清零该高频报错。",
            "evidence": f"日志错 {err_cnt} / 心跳停滞 {stall_cnt}",
            "suggestedScope": "local",
        })

    pending: list[dict[str, Any]] = []
    for item in raw_props:
        pid = _prop_id(item["module"], item["kind"], item["title"])
        if pid in decisions:
            continue
        item["id"] = pid
        item["status"] = "pending"
        pending.append(item)

    adopted_cnt = sum(1 for v in decisions.values() if isinstance(v, dict) and v.get("decision") == "adopt")
    ignored_cnt = sum(1 for v in decisions.values() if isinstance(v, dict) and v.get("decision") == "ignore")
    return {
        "ok": True,
        "proposals": pending[:6],
        "pendingCount": len(pending),
        "adoptedCount": adopted_cnt,
        "ignoredCount": ignored_cnt,
    }


def decide_evolution_proposal(
    proposal_id: str,
    decision: str,
    scope: str = "local",
    proposal: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Adopt a generated evolution proposal into KB or ignore it persistently."""
    pid = str(proposal_id or "").strip()
    dec = str(decision or "").strip().lower()
    if not pid or dec not in ("adopt", "ignore"):
        return {"ok": False, "error": "参数无效：需要 proposalId 与 decision(adopt/ignore)"}
    target = proposal
    if not isinstance(target, dict):
        cur = generate_evolution_proposals()
        target = next((x for x in cur.get("proposals") or [] if x.get("id") == pid), None)
    if dec == "adopt" and not isinstance(target, dict):
        return {"ok": False, "error": f"未找到待处理进化建议：{pid}"}

    kb_res = None
    if dec == "adopt":
        sc = "golden" if str(scope or "").strip().lower() == "golden" else "local"
        kb_res = knowledge_base.save_kb_entry(
            module=str(target.get("module") or "general"),
            title=str(target.get("title") or ""),
            rule=str(target.get("rule") or ""),
            kind=str(target.get("kind") or "pitfall"),
            root_cause=str(target.get("evidence") or ""),
            source_issue_id=pid,
            scope=sc,
        )

    kb_ranker_refreshed = False
    if dec == "adopt":
        try:
            import micro_models
            all_kb = knowledge_base.query_kb(limit=500).get("entries") or []
            if all_kb:
                tr = micro_models.train_kb_ranker_from_entries(all_kb, gw_data_manager.GW_DATA_ROOT / "models")
                kb_ranker_refreshed = bool(isinstance(tr, dict) and tr.get("ok"))
        except Exception:
            kb_ranker_refreshed = False

    ev_state = _load_evolution_state()
    ev_state.setdefault("decisions", {})[pid] = {
        "decision": dec,
        "scope": scope if dec == "adopt" else "",
        "kbId": (kb_res or {}).get("entry", {}).get("id") if isinstance(kb_res, dict) else "",
        "kbRankerRefreshed": kb_ranker_refreshed,
        "ts": round(time.time(), 3),
    }
    _save_evolution_state(ev_state)
    return {"ok": True, "proposalId": pid, "decision": dec, "kb": kb_res, "kbRankerRefreshed": kb_ranker_refreshed}


def _read_recent_episodes(limit: int = 80) -> list[dict[str, Any]]:
    fp = _episode_file()
    episodes: list[dict[str, Any]] = []
    if fp.exists():
        try:
            lines = [ln for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
            for ln in lines[-max(limit * 3, 120):]:
                try:
                    obj = json.loads(ln)
                    if isinstance(obj, dict):
                        episodes.append(obj)
                except Exception:
                    continue
        except Exception:
            episodes = []
    return episodes


def _get_lkg_summary() -> dict[str, Any]:
    broot = _backup_root()
    if not broot.exists():
        return {"ok": True, "count": 0, "latest": "", "latestCreatedAt": 0}
    cands = sorted([p for p in broot.iterdir() if p.is_dir()], key=lambda p: p.name)
    if not cands:
        return {"ok": True, "count": 0, "latest": "", "latestCreatedAt": 0}
    latest = cands[-1]
    created_at = 0.0
    mf_path = latest / "manifest.json"
    if mf_path.exists():
        try:
            created_at = float(json.loads(mf_path.read_text(encoding="utf-8")).get("createdAt") or 0)
        except Exception:
            created_at = latest.stat().st_mtime
    else:
        created_at = latest.stat().st_mtime
    return {"ok": True, "count": len(cands), "latest": latest.name, "latestCreatedAt": round(created_at, 3)}


def get_agent_dashboard_summary(limit: int = 30) -> dict[str, Any]:
    """Read-only dashboard summary for the AI Console dedicated Agent tab."""
    episodes = _read_recent_episodes(limit=max(limit, 40))
    total = len(episodes)
    ok_cnt = sum(1 for e in episodes if e.get("ok", True))
    prep_cnt = sum(1 for e in episodes if e.get("action") == "prepare_context")
    deliv_cnt = sum(1 for e in episodes if e.get("action") != "prepare_context")
    reload_cnt = sum(1 for e in episodes if e.get("reloadedUi"))
    restart_cnt = sum(1 for e in episodes if e.get("restartRequired"))
    rel_diff = detect_release_diff()
    log_triage = scan_recent_logs(max_lines=160)
    opt = mcp_optimizer.get_optimizer_summary()
    lkg = _get_lkg_summary()
    evo = generate_evolution_proposals(episodes=episodes, opt_summary=opt, log_triage=log_triage)
    adoption = {"agentCalls": 0, "manualProbeCalls": 0, "adoptionRate": 100.0}
    try:
        import mcp_gateway
        if hasattr(mcp_gateway, "get_agent_adoption_stats"):
            adoption = mcp_gateway.get_agent_adoption_stats()
    except Exception:
        pass
    auto_issues_total = sum(int((e.get("acceptance") or {}).get("autoIssuesFiled") or 0) for e in episodes)
    kb_contrib_total = sum(1 for e in episodes if isinstance((e.get("acceptance") or {}).get("kbContribution"), dict) and ((e.get("acceptance") or {}).get("kbContribution") or {}).get("ok"))
    recent = list(reversed(episodes[-max(1, min(limit, 80)):]))
    return {
        "ok": True,
        "agent": "GeoWorkspaceStudio-LocalDevAgent-v1",
        "stats": {
            "totalRuns": total,
            "passRate": round((ok_cnt / total) * 100, 1) if total else 100.0,
            "prepareContextCount": prep_cnt,
            "deliverVerifyCount": deliv_cnt,
            "autoReloadCount": reload_cnt,
            "restartRequiredCount": restart_cnt,
        },
        "releaseSync": {
            "scope": rel_diff.get("scope"),
            "changedCount": rel_diff.get("changedCount", 0),
            "backendFiles": rel_diff.get("backendFiles") or [],
            "frontendFiles": rel_diff.get("frontendFiles") or [],
        },
        "perfBaseline": {
            "mcpSuccessRate": opt.get("successRate", 100.0),
            "recentFrictionCount": len(opt.get("recentFriction") or []),
            "logErrors": log_triage.get("errorCount", 0),
            "heartbeatStalls": log_triage.get("heartbeatStalls", 0),
        },
        "adoptionStats": adoption,
        "evolutionStats": {
            "autoIssuesFiled": auto_issues_total,
            "kbContributionsCount": kb_contrib_total,
            "pendingSpooledIssues": count_pending_issues(),
        },
        "lkgBackup": lkg,
        "modelSlots": _detect_model_slots(),
        "evolution": evo,
        "episodes": recent,
    }


def ensure_pretrained_models_seeded() -> int:
    """Seed shipped clean pre-trained micro-model base weights & sanitized datasets on first run."""
    seed_dir = Path(__file__).resolve().parent.parent / "knowledge" / "models_base"
    if not seed_dir.is_dir():
        return 0
    copied = 0
    try:
        models_dir = gw_data_manager.GW_DATA_ROOT / "models"
        models_dir.mkdir(parents=True, exist_ok=True)
        for src in seed_dir.iterdir():
            if src.is_file() and (
                src.name.endswith("_base.npz")
                or src.name.endswith("_meta.json")
                or src.name == "manifest.json"
            ):
                dst = models_dir / src.name
                if not dst.exists():
                    shutil.copy2(src, dst)
                    copied += 1
        seed_ds = seed_dir / "datasets"
        if seed_ds.is_dir():
            ds_dir = gw_data_manager.GW_DATA_ROOT / "dev_agent" / "datasets"
            ds_dir.mkdir(parents=True, exist_ok=True)
            for src in seed_ds.glob("*.jsonl"):
                dst = ds_dir / src.name
                if not dst.exists():
                    shutil.copy2(src, dst)
                    copied += 1
    except Exception:
        pass
    return copied


try:
    ensure_pretrained_models_seeded()
except Exception:
    pass
