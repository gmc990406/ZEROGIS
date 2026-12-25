"""Two-tier Pitfall & Interaction Acceleration Knowledge Base for GeoWorkspaceStudio.

Tier 1 (Built-in Golden KB): <PROJECT>/knowledge/golden_kb.json (ships with release, business-agnostic).
Tier 2 (Local Evolving KB):  GW-Data/knowledge/local_kb.json (persisted locally, evolves from dev_audit).
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from pathlib import Path

import gw_data_manager

PROJECT_ROOT = Path(__file__).resolve().parents[1]
GOLDEN_KB_PATH = PROJECT_ROOT / "knowledge" / "golden_kb.json"

_LOCK = threading.RLock()
_VALID_KINDS = ("pitfall", "hotpath", "rule", "perf")
_VALID_STATUSES = ("active", "resolved_in_core", "archived")
_ONE_OFF_TICKET_RE = re.compile(r"(待替换|待修复|待整改|待排查|待补齐|存在\s*\d+\s*个)")


def _entry_status(entry: dict) -> str:
    st = str(entry.get("status") or "active").strip().lower()
    return st if st in _VALID_STATUSES else "active"


def _local_kb_path() -> Path:
    d = gw_data_manager.GW_DATA_ROOT / "knowledge"
    d.mkdir(parents=True, exist_ok=True)
    return d / "local_kb.json"


def _load_json_entries(path: Path, tier: str) -> list[dict]:
    if not path.exists():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        items = raw.get("entries") if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        out: list[dict] = []
        for it in items:
            if isinstance(it, dict) and it.get("title") and it.get("rule"):
                rec = dict(it)
                rec["tier"] = tier
                out.append(rec)
        return out
    except Exception:
        return []


def _mirror_golden_kb_path() -> Path | None:
    """Return the paired dev<->release golden_kb.json path so golden updates never diverge."""
    try:
        if PROJECT_ROOT.name.lower() == "release":
            cand = PROJECT_ROOT.parent / "knowledge" / "golden_kb.json"
            if cand.parent.is_dir() and cand.resolve() != GOLDEN_KB_PATH.resolve():
                return cand
        else:
            cand = PROJECT_ROOT / "release" / "knowledge" / "golden_kb.json"
            if cand.parent.is_dir() and cand.resolve() != GOLDEN_KB_PATH.resolve():
                return cand
    except Exception:
        pass
    return None


def _save_json_entries(path: Path, entries: list[dict], *, mirror_golden: bool = False) -> bool:
    path.parent.mkdir(parents=True, exist_ok=True)
    clean = [{k: v for k, v in it.items() if k != "tier"} for it in entries]
    payload = {"version": 1, "updatedAt": time.time(), "entries": clean}
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)
    mirrored = False
    if mirror_golden:
        mpath = _mirror_golden_kb_path()
        if mpath is not None:
            try:
                mpath.parent.mkdir(parents=True, exist_ok=True)
                mtmp = mpath.with_suffix(".json.tmp")
                mtmp.write_text(text, encoding="utf-8")
                mtmp.replace(mpath)
                mirrored = True
            except Exception:
                mirrored = False
    return mirrored


def _fingerprint(module: str, kind: str, title: str) -> str:
    base = f"{module.strip().lower()}|{kind.strip().lower()}|{title.strip().lower()[:120]}"
    return hashlib.sha1(base.encode("utf-8")).hexdigest()[:12]


def list_kb_summary(include_archived: bool = False) -> dict:
    with _LOCK:
        golden_all = _load_json_entries(GOLDEN_KB_PATH, "golden")
        local_all = _load_json_entries(_local_kb_path(), "local")
        golden = golden_all if include_archived else [e for e in golden_all if _entry_status(e) == "active"]
        local = local_all if include_archived else [e for e in local_all if _entry_status(e) == "active"]
        all_entries = golden + local
        by_kind: dict[str, int] = {}
        by_module: dict[str, int] = {}
        for it in all_entries:
            k = str(it.get("kind") or "pitfall")
            m = str(it.get("module") or "general")
            by_kind[k] = by_kind.get(k, 0) + 1
            by_module[m] = by_module.get(m, 0) + 1
        top = sorted(all_entries, key=lambda x: (int(x.get("hitCount") or 0), float(x.get("updatedAt") or 0)), reverse=True)[:12]
        return {
            "ok": True,
            "goldenCount": len(golden),
            "localCount": len(local),
            "totalCount": len(all_entries),
            "archivedCount": (len(golden_all) - len(golden)) + (len(local_all) - len(local)),
            "byKind": by_kind,
            "byModule": by_module,
            "topEntries": [
                {
                    "id": e.get("id", ""),
                    "tier": e.get("tier", "golden"),
                    "kind": e.get("kind", "pitfall"),
                    "module": e.get("module", "general"),
                    "status": _entry_status(e),
                    "title": e.get("title", ""),
                    "rule": e.get("rule", ""),
                    "hitCount": int(e.get("hitCount") or 0),
                }
                for e in top
            ],
        }


def query_kb(module: str = "", query: str = "", kind: str = "", limit: int = 20, include_archived: bool = False) -> dict:
    mod_q = str(module or "").strip().lower()
    txt_q = str(query or "").strip().lower()
    kind_q = str(kind or "").strip().lower()
    lim = max(1, min(50, int(limit or 20)))

    with _LOCK:
        golden_all = _load_json_entries(GOLDEN_KB_PATH, "golden")
        local_all = _load_json_entries(_local_kb_path(), "local")
        golden = golden_all if include_archived else [e for e in golden_all if _entry_status(e) == "active"]
        local = local_all if include_archived else [e for e in local_all if _entry_status(e) == "active"]
        combined = local + golden
        scored: list[tuple[int, dict]] = []
        tokens = [t for t in txt_q.replace("/", " ").replace("_", " ").split() if t]

        for it in combined:
            it_mod = str(it.get("module") or "").lower()
            it_kind = str(it.get("kind") or "").lower()
            if kind_q and it_kind != kind_q:
                continue
            score = 0
            if mod_q:
                if it_mod == mod_q:
                    score += 50
                elif mod_q in it_mod or it_mod in mod_q:
                    score += 25
                elif it_mod in ("general", "all", "mcp"):
                    score += 5
                else:
                    continue
            hay = " ".join(
                str(it.get(f) or "") for f in ("module", "kind", "title", "symptom", "rootCause", "rule")
            ).lower()
            if tokens:
                hits = sum(1 for t in tokens if t in hay)
                if hits == 0:
                    continue
                score += hits * 15
            else:
                score += 10
            if it.get("tier") == "local":
                score += 3
            score += min(10, int(it.get("hitCount") or 0))
            scored.append((score, it))

        scored.sort(key=lambda pair: (pair[0], float(pair[1].get("updatedAt") or 0)), reverse=True)
        matched = [pair[1] for pair in scored[:lim]]

        matched_local_ids = {m.get("id") for m in matched if m.get("tier") == "local"}
        if matched_local_ids:
            changed = False
            for loc in local:
                if loc.get("id") in matched_local_ids:
                    loc["hitCount"] = int(loc.get("hitCount") or 0) + 1
                    changed = True
            if changed:
                try:
                    _save_json_entries(_local_kb_path(), local)
                except Exception:
                    pass

        return {
            "ok": True,
            "count": len(matched),
            "goldenTotal": len(golden),
            "localTotal": len(local),
            "entries": matched,
        }


def save_kb_entry(
    module: str,
    title: str,
    rule: str,
    kind: str = "pitfall",
    symptom: str = "",
    root_cause: str = "",
    source_issue_id: str = "",
    scope: str = "local",
) -> dict:
    mod = str(module or "general").strip()[:64] or "general"
    knd = str(kind or "pitfall").strip().lower()
    if knd not in _VALID_KINDS:
        knd = "pitfall"
    ttl = str(title or "").strip()[:160]
    rl = str(rule or "").strip()[:1000]
    if not ttl or not rl:
        raise ValueError("知识库词条必须包含 title 与 rule")
    if _ONE_OFF_TICKET_RE.search(ttl):
        raise ValueError("禁止将一次性待修工单写入知识库，请提炼为可长期复用的通用铁律或避坑经验后再保存")

    sc = "golden" if str(scope or "").strip().lower() == "golden" else "local"
    target_path = GOLDEN_KB_PATH if sc == "golden" else _local_kb_path()
    fp = _fingerprint(mod, knd, ttl)
    src_id = str(source_issue_id or "").strip()[:64]
    now = time.time()

    with _LOCK:
        if sc == "local":
            golden_entries = _load_json_entries(GOLDEN_KB_PATH, "golden")
            dup_g = next(
                (
                    e for e in golden_entries
                    if _entry_status(e) == "active"
                    and (e.get("fingerprint") == fp or (src_id and e.get("sourceIssueId") == src_id))
                ),
                None,
            )
            if dup_g:
                rec = dict(dup_g)
                rec["tier"] = "golden"
                return {"ok": True, "updated": False, "skipped": True, "reason": "黄金库已存在同源规范，避免本机库重复沉淀", "entry": rec, "totalInTier": len(golden_entries)}
        else:
            # Promoting/saving to golden: archive any duplicate/same-issue local entry to prevent dual copies
            local_entries = _load_json_entries(_local_kb_path(), "local")
            local_changed = False
            for le in local_entries:
                if _entry_status(le) == "active" and (le.get("fingerprint") == fp or (src_id and le.get("sourceIssueId") == src_id)):
                    le["status"] = "archived"
                    le["updatedAt"] = now
                    local_changed = True
            if local_changed:
                _save_json_entries(_local_kb_path(), local_entries)
        entries = _load_json_entries(target_path, sc)
        existing = next((e for e in entries if e.get("fingerprint") == fp or e.get("id") == f"kb_{fp}"), None)
        if existing:
            existing["title"] = ttl
            existing["rule"] = rl
            if symptom:
                existing["symptom"] = str(symptom).strip()[:500]
            if root_cause:
                existing["rootCause"] = str(root_cause).strip()[:600]
            if source_issue_id:
                existing["sourceIssueId"] = str(source_issue_id).strip()[:64]
            existing["updatedAt"] = now
            rec = dict(existing)
            updated = True
        else:
            rec = {
                "id": f"kb_{fp}",
                "fingerprint": fp,
                "module": mod,
                "kind": knd,
                "title": ttl,
                "symptom": str(symptom or "").strip()[:500],
                "rootCause": str(root_cause or "").strip()[:600],
                "rule": rl,
                "sourceIssueId": str(source_issue_id or "").strip()[:64],
                "status": "active",
                "hitCount": 0,
                "createdAt": now,
                "updatedAt": now,
            }
            entries.insert(0, rec)
            updated = False
        mirrored = _save_json_entries(target_path, entries, mirror_golden=(sc == "golden"))
        rec["tier"] = sc
        return {"ok": True, "updated": updated, "entry": rec, "totalInTier": len(entries), "syncedMirror": mirrored}


def set_kb_status(entry_id: str, status: str = "archived", scope: str = "local") -> dict:
    st = str(status or "archived").strip().lower()
    if st not in _VALID_STATUSES:
        raise ValueError(f"无效知识库状态：{status}，可选：{', '.join(_VALID_STATUSES)}")
    sc = "golden" if str(scope or "").strip().lower() == "golden" else "local"
    target_path = GOLDEN_KB_PATH if sc == "golden" else _local_kb_path()
    with _LOCK:
        entries = _load_json_entries(target_path, sc)
        hit = next((e for e in entries if e.get("id") == entry_id or e.get("fingerprint") == entry_id), None)
        if not hit:
            raise KeyError(f"未找到知识库词条：{entry_id}")
        hit["status"] = st
        hit["updatedAt"] = time.time()
        mirrored = _save_json_entries(target_path, entries, mirror_golden=(sc == "golden"))
        rec = dict(hit)
        rec["tier"] = sc
        return {"ok": True, "entry": rec, "syncedMirror": mirrored}