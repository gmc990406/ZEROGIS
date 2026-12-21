"""GW-Data: GeoWorkspaceStudio intermediate data lifecycle & 3-tier file trust boundary."""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = APP_ROOT / "workspace"
GW_DATA_ROOT = WORKSPACE_ROOT / ".gw-data"
RECYCLE_ROOT = GW_DATA_ROOT / ".recycle"
REGISTRY_FILE = GW_DATA_ROOT / "registry.json"
TRUST_DIRS_FILE = GW_DATA_ROOT / "trust_dirs.json"

BUCKETS = ("ai_scratch", "sessions", "dev_audit", "exports_staging")

BUCKET_TTL_SEC = {
    "ai_scratch": 1 * 86400,      # 24h auto-recycle
    "sessions": 7 * 86400,        # 7d auto-recycle
    "dev_audit": 7 * 86400,       # 7d after linked issue is resolved/ignored
    "exports_staging": 3 * 86400, # 3d auto-recycle
}
RECYCLE_TTL_SEC = 3 * 86400       # 3d auto-purge from recycle bin
MAX_DISPOSABLE_BYTES = 512 * 1024 * 1024  # 512 MiB hard cap (anti-bloat)

SHP_COMPANIONS = (".shp", ".shx", ".dbf", ".prj", ".cpg", ".qix", ".sbn", ".sbx", ".shp.xml", ".fix")

FORBIDDEN_DIR_PREFIXES = (
    "c:\\windows",
    "c:\\program files",
    "c:\\program files (x86)",
    "c:\\programdata",
    "c:\\recovery",
    "c:\\system volume information",
    "c:\\$recycle.bin",
)
FORBIDDEN_PATH_FRAGMENTS = (
    "\\.ssh\\",
    "\\.aws\\",
    "\\.gnupg\\",
    "\\appdata\\local\\google\\chrome\\user data\\",
    "\\appdata\\local\\microsoft\\edge\\user data\\",
    "\\appdata\\roaming\\mozilla\\firefox\\profiles\\",
)
FORBIDDEN_EXTENSIONS = {
    ".exe", ".dll", ".bat", ".cmd", ".ps1", ".psm1", ".msi", ".msp",
    ".vbs", ".vbe", ".scr", ".com", ".sys", ".drv", ".reg", ".inf",
    ".lnk", ".hta", ".cpl", ".jar", ".wsf",
}
ALLOWED_GIS_READ_EXTENSIONS = {
    ".shp", ".geojson", ".json", ".gpkg", ".sqlite", ".db", ".gdb", ".mdb",
    ".vct", ".kml", ".kmz", ".gml", ".dxf", ".tab", ".mif", ".mid",
    ".tif", ".tiff", ".img", ".dem", ".asc", ".ecw", ".jp2", ".vrt",
    ".csv", ".tsv", ".txt", ".xlsx", ".xls", ".dbf",
    ".qml", ".sld", ".xml", ".zlay", ".zproj", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf",
}

_LOCK = threading.RLock()
_ACTIVE_LOCKS: set[str] = set()
_HOUSEKEEPING_THREAD: threading.Thread | None = None
_STOP_EVENT = threading.Event()
_LAST_AUTO_GC_TS = 0.0
_LAST_GC_SUMMARY: dict = {"recycledCount": 0, "purgedCount": 0, "orphanCount": 0, "freedBytes": 0, "at": 0.0}


def ensure_dirs() -> None:
    GW_DATA_ROOT.mkdir(parents=True, exist_ok=True)
    RECYCLE_ROOT.mkdir(parents=True, exist_ok=True)
    for b in BUCKETS:
        (GW_DATA_ROOT / b).mkdir(parents=True, exist_ok=True)


def _norm_key(p: Path | str) -> str:
    return os.path.normcase(str(Path(p).resolve()))


def _load_registry() -> dict:
    ensure_dirs()
    if not REGISTRY_FILE.exists():
        return {"version": 1, "items": {}, "lastGc": 0}
    try:
        data = json.loads(REGISTRY_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("items"), dict):
            return data
    except Exception:
        pass
    return {"version": 1, "items": {}, "lastGc": 0}


def _save_registry(reg: dict) -> None:
    ensure_dirs()
    tmp = REGISTRY_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(REGISTRY_FILE)


def _load_trust_dirs() -> list[str]:
    ensure_dirs()
    if not TRUST_DIRS_FILE.exists():
        return []
    try:
        data = json.loads(TRUST_DIRS_FILE.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [str(x) for x in data if isinstance(x, str) and x.strip()]
    except Exception:
        pass
    return []


def _save_trust_dirs(dirs: list[str]) -> None:
    ensure_dirs()
    tmp = TRUST_DIRS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(dirs, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(TRUST_DIRS_FILE)


def list_trust_dirs() -> list[str]:
    with _LOCK:
        return _load_trust_dirs()


def add_trust_dir(raw_path: str) -> list[str]:
    cleaned = _validate_local_drive_path(raw_path)
    target = Path(cleaned).resolve()
    if _is_forbidden_path(target):
        raise ValueError("该目录属于系统或凭据禁区，禁止授权")
    if not target.exists() or not target.is_dir():
        raise ValueError("指定的授权目录不存在")
    norm = str(target)
    with _LOCK:
        dirs = _load_trust_dirs()
        keys = {_norm_key(d) for d in dirs}
        if _norm_key(norm) not in keys:
            dirs.append(norm)
            _save_trust_dirs(dirs)
        return dirs


def remove_trust_dir(raw_path: str) -> list[str]:
    key = _norm_key(raw_path)
    with _LOCK:
        dirs = [d for d in _load_trust_dirs() if _norm_key(d) != key]
        _save_trust_dirs(dirs)
        return dirs


def _validate_local_drive_path(raw_path: str) -> str:
    s = str(raw_path or "").strip()
    if not s or not re.match(r"^[A-Za-z]:[\\/]", s) or any(ord(c) < 32 for c in s):
        raise ValueError("仅允许有效的本机盘符绝对路径（禁止 UNC/设备路径与控制字符）")
    if s.startswith("\\\\") or s.startswith("//"):
        raise ValueError("禁止访问 UNC 网络路径或设备路径")
    return s


def _is_forbidden_path(target: Path) -> bool:
    low = os.path.normcase(str(target))
    for prefix in FORBIDDEN_DIR_PREFIXES:
        if low == prefix or low.startswith(prefix + "\\"):
            return True
    padded = low + "\\"
    for frag in FORBIDDEN_PATH_FRAGMENTS:
        if frag in padded:
            return True
    if target.suffix.lower() in FORBIDDEN_EXTENSIONS:
        return True
    return False


def _is_under(target: Path, root: Path) -> bool:
    try:
        target.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def classify_path_access(raw_path: str, mode: str = "read", user_explicit: bool = False) -> dict:
    try:
        cleaned = _validate_local_drive_path(raw_path)
        target = Path(cleaned).resolve()
    except (ValueError, OSError) as ex:
        return {"allowed": False, "tier": "tier3_forbidden", "requiresApproval": False, "reason": str(ex), "resolvedPath": ""}

    if _is_forbidden_path(target):
        return {
            "allowed": False,
            "tier": "tier3_forbidden",
            "requiresApproval": False,
            "reason": "目标路径位于系统/凭据禁区或属于禁止的可执行文件类型",
            "resolvedPath": str(target),
        }

    is_write = mode.lower() in ("write", "delete", "modify", "export")
    if _is_under(target, GW_DATA_ROOT):
        return {
            "allowed": True,
            "tier": "tier1_gw_data",
            "requiresApproval": False,
            "reason": "工作站中间数据区（GW-Data）",
            "resolvedPath": str(target),
        }
    if _is_under(target, WORKSPACE_ROOT):
        return {
            "allowed": True,
            "tier": "tier1_workspace",
            "requiresApproval": bool(is_write),
            "reason": "工作站默认工作区（写入需人工审批）" if is_write else "工作站默认工作区",
            "resolvedPath": str(target),
        }

    ext = target.suffix.lower()
    is_dir_dataset = ext == ".gdb" or target.is_dir()
    if not is_dir_dataset and ext and ext not in ALLOWED_GIS_READ_EXTENSIONS:
        return {
            "allowed": False,
            "tier": "tier3_forbidden",
            "requiresApproval": False,
            "reason": f"外部目录仅允许合法 GIS/工程/样式/表格格式，已拦截扩展名：{ext}",
            "resolvedPath": str(target),
        }

    trust_dirs = list_trust_dirs()
    in_trusted = any(_is_under(target, Path(d)) for d in trust_dirs)
    if not is_write:
        if in_trusted or user_explicit:
            return {
                "allowed": True,
                "tier": "tier2_external_authorized",
                "requiresApproval": False,
                "reason": "已授权外部业务目录（只读加载）" if in_trusted else "用户显式指定的外部 GIS 数据路径（只读加载）",
                "resolvedPath": str(target),
            }
        return {
            "allowed": True,
            "tier": "tier2_external_unlisted",
            "requiresApproval": True,
            "reason": "目标位于未加入白名单的外部目录，需用户审批确认后方可读取",
            "resolvedPath": str(target),
        }

    return {
        "allowed": True,
        "tier": "tier2_external_write",
        "requiresApproval": True,
        "reason": "外部业务目录写入/导出/修改必须经用户人工审批放行",
        "resolvedPath": str(target),
    }


def _collect_dataset_members(target: Path) -> list[Path]:
    if not target.exists():
        return []
    if target.is_dir():
        return [target]
    if target.suffix.lower() == ".shp":
        stem = target.with_suffix("")
        members = []
        for ext in SHP_COMPANIONS:
            cand = Path(str(stem) + ext)
            if cand.exists() and cand.is_file():
                members.append(cand)
        return members or [target]
    return [target]


def _path_size(p: Path) -> int:
    if not p.exists():
        return 0
    if p.is_file():
        try:
            return p.stat().st_size
        except OSError:
            return 0
    total = 0
    for sub in p.rglob("*"):
        if sub.is_file():
            try:
                total += sub.stat().st_size
            except OSError:
                pass
    return total


def bucket_path(bucket: str, name: str = "") -> Path:
    if bucket not in BUCKETS:
        raise ValueError(f"未知的 GW-Data 分桶：{bucket}")
    ensure_dirs()
    base = GW_DATA_ROOT / bucket
    if not name:
        return base
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name)).strip(" .")
    if not safe:
        safe = f"item_{int(time.time())}"
    return base / safe


def register_artifact(
    path: str | Path,
    bucket: str,
    label: str = "",
    retain: bool = False,
    source: str = "ai",
    linked_issue_id: str = "",
    retain_reason: str = "",
) -> dict:
    if bucket not in BUCKETS:
        raise ValueError(f"未知的 GW-Data 分桶：{bucket}")
    target = Path(path).resolve()
    if not _is_under(target, GW_DATA_ROOT):
        raise ValueError("GW-Data 仅登记工作站中间目录内的产物，外部目录始终受保护")
    members = _collect_dataset_members(target)
    size = sum(_path_size(m) for m in members)
    now = time.time()
    item_id = f"gwd_{uuid.uuid4().hex[:10]}"
    entry = {
        "id": item_id,
        "bucket": bucket,
        "path": str(target),
        "name": label or target.name,
        "kind": "gdb" if target.suffix.lower() == ".gdb" else ("shp_bundle" if target.suffix.lower() == ".shp" else ("dir" if target.is_dir() else "file")),
        "memberCount": len(members),
        "bytes": size,
        "retain": bool(retain),
        "state": "retained" if retain else "disposable",
        "source": source,
        "linkedIssueId": str(linked_issue_id or "").strip(),
        "retainReason": str(retain_reason or "").strip()[:160],
        "createdAt": now,
        "updatedAt": now,
    }
    with _LOCK:
        reg = _load_registry()
        norm = _norm_key(target)
        for existing_id, existing in list(reg["items"].items()):
            if _norm_key(existing.get("path", "")) == norm and existing.get("state") != "recycled":
                entry["id"] = existing_id
                entry["createdAt"] = existing.get("createdAt", now)
                break
        reg["items"][entry["id"]] = entry
        _save_registry(reg)
    return entry


def sync_issue_artifact_lifecycle(issue_id: str, keep: bool, label: str = "", reason: str = "") -> int:
    """Bind a dev_audit snapshot's retention lifecycle to its Dev Issue state."""
    iid = str(issue_id or "").strip()
    if not iid:
        return 0
    updated = 0
    now = time.time()
    with _LOCK:
        reg = _load_registry()
        for item in reg["items"].values():
            if item.get("state") == "recycled":
                continue
            linked = str(item.get("linkedIssueId") or "").strip()
            path_str = str(item.get("path") or "")
            if linked == iid or (item.get("bucket") == "dev_audit" and Path(path_str).name == iid):
                item["linkedIssueId"] = iid
                item["retain"] = bool(keep)
                item["state"] = "retained" if keep else "disposable"
                if label:
                    item["name"] = str(label)[:80]
                item["retainReason"] = str(reason or ("关联待处理自检问题（消除后自动释放）" if keep else "关联自检已消除/忽略，可安全清理"))[:160]
                item["updatedAt"] = now
                updated += 1
        if updated > 0:
            _save_registry(reg)
    return updated


def set_active_locks(paths: list[str]) -> None:
    with _LOCK:
        _ACTIVE_LOCKS.clear()
        for p in paths or []:
            if isinstance(p, str) and p.strip():
                try:
                    _ACTIVE_LOCKS.add(_norm_key(p))
                except Exception:
                    pass


def _is_locked(path_str: str) -> bool:
    try:
        return _norm_key(path_str) in _ACTIVE_LOCKS
    except Exception:
        return False


def summary_and_list() -> dict:
    ensure_dirs()
    with _LOCK:
        reg = _load_registry()
        items = []
        bucket_bytes = {b: 0 for b in BUCKETS}
        bucket_counts = {b: 0 for b in BUCKETS}
        recycle_bytes = 0
        recycle_count = 0
        changed = False
        now = time.time()
        cleanable_count = 0
        cleanable_bytes = 0
        for item_id, item in list(reg["items"].items()):
            p = Path(item.get("path", ""))
            state = item.get("state", "disposable")
            if state == "recycled":
                rp = Path(item.get("recyclePath", ""))
                if not rp.exists():
                    reg["items"].pop(item_id, None)
                    changed = True
                    continue
                sz = _path_size(rp)
                item["bytes"] = sz
                recycle_bytes += sz
                recycle_count += 1
                rem_days = max(0, int((RECYCLE_TTL_SEC - (now - float(item.get("recycledAt", now)))) // 86400))
                items.append({
                    **item,
                    "locked": False,
                    "canDelete": True,
                    "lifecycleStatus": "recycled",
                    "lifecycleLabel": "可彻底删除",
                    "lifecycleHint": f"位于回收站，约 {rem_days} 天后自动彻底清理",
                    "expiresInDays": rem_days,
                })
                continue
            if not p.exists():
                reg["items"].pop(item_id, None)
                changed = True
                continue
            members = _collect_dataset_members(p)
            sz = sum(_path_size(m) for m in members)
            item["bytes"] = sz
            item["memberCount"] = len(members)
            locked = _is_locked(str(p))
            eff_state = "active" if locked else ("retained" if item.get("retain") else "disposable")
            b = item.get("bucket", "ai_scratch")
            ttl_sec = BUCKET_TTL_SEC.get(b, 7 * 86400)
            rem_days = max(0, int((ttl_sec - (now - float(item.get("updatedAt", now)))) // 86400))
            if locked:
                lc_st, lc_lbl, lc_hint, can_del, exp_d = "active_lock", "图层引用中", "当前地图图层正在使用，受保护不可删除", False, None
            elif item.get("retain") and item.get("linkedIssueId"):
                lc_st, lc_lbl, lc_hint, can_del, exp_d = "issue_bound", "自检关联", item.get("retainReason") or "关联未消除的自检问题，消除后自动转为可清理", False, None
            elif item.get("retain"):
                lc_st, lc_lbl, lc_hint, can_del, exp_d = "manual_retain", "手动保留", item.get("retainReason") or "已设为手动保留，不会自动清理", False, None
            else:
                lc_st, lc_lbl, lc_hint, can_del, exp_d = "disposable", "可安全清理", item.get("retainReason") or f"临时产物，约 {rem_days} 天后自动回收", True, rem_days
                cleanable_count += 1
                cleanable_bytes += sz
            if b in bucket_bytes:
                bucket_bytes[b] += sz
                bucket_counts[b] += 1
            items.append({
                **item,
                "state": eff_state,
                "locked": locked,
                "canDelete": can_del,
                "lifecycleStatus": lc_st,
                "lifecycleLabel": lc_lbl,
                "lifecycleHint": lc_hint,
                "expiresInDays": exp_d,
            })
        if changed:
            _save_registry(reg)
        items.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
        return {
            "root": str(GW_DATA_ROOT),
            "buckets": {b: {"bytes": bucket_bytes[b], "count": bucket_counts[b], "ttlDays": BUCKET_TTL_SEC[b] // 86400} for b in BUCKETS},
            "recycle": {"bytes": recycle_bytes, "count": recycle_count, "ttlDays": RECYCLE_TTL_SEC // 86400},
            "cleanable": {"count": cleanable_count, "bytes": cleanable_bytes},
            "totalBytes": sum(bucket_bytes.values()) + recycle_bytes,
            "maxDisposableBytes": MAX_DISPOSABLE_BYTES,
            "items": items[:200],
            "trustDirs": _load_trust_dirs(),
            "lastGc": reg.get("lastGc", 0),
            "lastGcSummary": dict(_LAST_GC_SUMMARY),
        }


def set_retain(item_id: str, retain: bool) -> dict:
    with _LOCK:
        reg = _load_registry()
        item = reg["items"].get(item_id)
        if not item:
            raise ValueError("未找到指定中间数据项")
        if item.get("state") == "recycled":
            raise ValueError("回收站中的项目请先恢复再修改保留状态")
        item["retain"] = bool(retain)
        item["state"] = "retained" if retain else "disposable"
        item["updatedAt"] = time.time()
        _save_registry(reg)
        return item


def recycle_item(item_id: str) -> dict:
    with _LOCK:
        reg = _load_registry()
        item = reg["items"].get(item_id)
        if not item:
            raise ValueError("未找到指定中间数据项")
        p = Path(item["path"]).resolve()
        if not _is_under(p, GW_DATA_ROOT):
            raise ValueError("禁止清理工作站中间目录之外的数据")
        if _is_locked(str(p)):
            raise ValueError("该中间数据正被当前地图图层引用，已锁定无法清理")
        if item.get("state") == "recycled":
            return item
        members = _collect_dataset_members(p)
        dst_dir = RECYCLE_ROOT / f"{item_id}_{int(time.time())}"
        dst_dir.mkdir(parents=True, exist_ok=True)
        moved = []
        for m in members:
            dst = dst_dir / m.name
            shutil.move(str(m), str(dst))
            moved.append(m.name)
        item["state"] = "recycled"
        item["recyclePath"] = str(dst_dir)
        item["recycledMembers"] = moved
        item["recycledAt"] = time.time()
        item["updatedAt"] = time.time()
        _save_registry(reg)
        return item


def restore_item(item_id: str) -> dict:
    with _LOCK:
        reg = _load_registry()
        item = reg["items"].get(item_id)
        if not item or item.get("state") != "recycled":
            raise ValueError("回收站中未找到该项目")
        rp = Path(item.get("recyclePath", ""))
        orig = Path(item["path"])
        if not rp.exists():
            reg["items"].pop(item_id, None)
            _save_registry(reg)
            raise ValueError("回收站文件已不存在")
        orig.parent.mkdir(parents=True, exist_ok=True)
        for child in list(rp.iterdir()):
            shutil.move(str(child), str(orig.parent / child.name))
        shutil.rmtree(rp, ignore_errors=True)
        item["state"] = "retained" if item.get("retain") else "disposable"
        item.pop("recyclePath", None)
        item.pop("recycledMembers", None)
        item.pop("recycledAt", None)
        item["updatedAt"] = time.time()
        _save_registry(reg)
        return item


def purge_item(item_id: str) -> dict:
    with _LOCK:
        reg = _load_registry()
        item = reg["items"].get(item_id)
        if not item:
            raise ValueError("未找到指定中间数据项")
        if item.get("state") == "recycled":
            rp = Path(item.get("recyclePath", ""))
            if rp.exists() and _is_under(rp, RECYCLE_ROOT):
                shutil.rmtree(rp, ignore_errors=True)
        else:
            p = Path(item["path"]).resolve()
            if not _is_under(p, GW_DATA_ROOT):
                raise ValueError("禁止删除外部目录文件")
            if _is_locked(str(p)):
                raise ValueError("该中间数据正被地图图层引用，已锁定无法删除")
            for m in _collect_dataset_members(p):
                if m.is_dir():
                    shutil.rmtree(m, ignore_errors=True)
                else:
                    m.unlink(missing_ok=True)
        reg["items"].pop(item_id, None)
        _save_registry(reg)
        return {"ok": True, "purgedId": item_id}


def _sweep_orphans_locked(reg: dict, now: float) -> tuple[int, int, int]:
    """Discover unregistered temp files & orphaned dev_audit/recycle dirs so GW-Data never bloats."""
    orphan_registered = 0
    orphan_purged = 0
    orphan_freed = 0
    known_paths = {_norm_key(it.get("path", "")) for it in reg["items"].values() if it.get("path")}
    known_recycles = {_norm_key(it.get("recyclePath", "")) for it in reg["items"].values() if it.get("recyclePath")}

    # Load active dev_audit issue statuses so orphaned snapshots are released immediately
    active_issue_ids: set[str] = set()
    issues_file = GW_DATA_ROOT / "dev_audit" / "issues.json"
    if issues_file.exists():
        try:
            raw = json.loads(issues_file.read_text(encoding="utf-8"))
            for iss in (raw.get("issues") or []):
                if isinstance(iss, dict) and iss.get("id") and iss.get("status") not in ("fixed", "ignored"):
                    active_issue_ids.add(str(iss["id"]))
        except Exception:
            pass

    # Release any registered dev_audit item whose linked issue no longer exists or is closed
    for it in reg["items"].values():
        if it.get("state") == "recycled" or it.get("bucket") != "dev_audit":
            continue
        iid = str(it.get("linkedIssueId") or Path(str(it.get("path") or "")).name)
        if iid.startswith("iss_") and iid not in active_issue_ids and it.get("retain"):
            it["retain"] = False
            it["state"] = "disposable"
            it["retainReason"] = "关联自检已消除或不存在，自动转为可清理"
            it["updatedAt"] = now

    # Scan buckets for unregistered temp files/dirs
    for b in BUCKETS:
        bdir = GW_DATA_ROOT / b
        if not bdir.exists():
            continue
        for child in list(bdir.iterdir()):
            if b == "dev_audit" and child.name in ("issues.json", "issues.json.tmp"):
                continue
            nk = _norm_key(child)
            if nk in known_paths:
                continue
            try:
                st = child.stat()
                mtime = float(st.st_mtime)
            except OSError:
                mtime = now
            # Unregistered orphan dev_audit folder not in active issues -> disposable immediately
            keep = False
            reason = "自动纳管的未登记临时产物，将按生命周期清理"
            if b == "dev_audit" and child.name in active_issue_ids:
                keep = True
                reason = "关联待处理自检问题（消除后自动释放）"
            sz = _path_size(child)
            item_id = f"gwd_{uuid.uuid4().hex[:10]}"
            reg["items"][item_id] = {
                "id": item_id,
                "bucket": b,
                "path": str(child.resolve()),
                "name": child.name,
                "kind": "dir" if child.is_dir() else "file",
                "memberCount": 1,
                "bytes": sz,
                "retain": keep,
                "state": "retained" if keep else "disposable",
                "source": "auto_sweep",
                "linkedIssueId": child.name if (b == "dev_audit" and child.name.startswith("iss_")) else "",
                "retainReason": reason,
                "createdAt": mtime,
                "updatedAt": mtime,
            }
            known_paths.add(nk)
            orphan_registered += 1

    # Sweep untracked stale folders inside .recycle
    if RECYCLE_ROOT.exists():
        for rchild in list(RECYCLE_ROOT.iterdir()):
            if _norm_key(rchild) in known_recycles:
                continue
            try:
                age = now - float(rchild.stat().st_mtime)
            except OSError:
                age = RECYCLE_TTL_SEC + 1
            if age >= RECYCLE_TTL_SEC:
                orphan_freed += _path_size(rchild)
                if rchild.is_dir():
                    shutil.rmtree(rchild, ignore_errors=True)
                else:
                    rchild.unlink(missing_ok=True)
                orphan_purged += 1

    return orphan_registered, orphan_purged, orphan_freed


def run_cleanup(force_all_disposable: bool = False, sweep_orphans: bool = True) -> dict:
    global _LAST_AUTO_GC_TS, _LAST_GC_SUMMARY
    ensure_dirs()
    now = time.time()
    recycled_count = 0
    purged_count = 0
    orphan_count = 0
    freed_bytes = 0
    with _LOCK:
        reg = _load_registry()
        if sweep_orphans:
            o_reg, o_purged, o_freed = _sweep_orphans_locked(reg, now)
            orphan_count += o_reg
            purged_count += o_purged
            freed_bytes += o_freed
            _save_registry(reg)
        for item_id, item in list(reg["items"].items()):
            if item.get("state") == "recycled":
                age = now - float(item.get("recycledAt", now))
                if force_all_disposable or age >= RECYCLE_TTL_SEC:
                    freed_bytes += int(item.get("bytes", 0))
                    purge_item(item_id)
                    purged_count += 1
        reg = _load_registry()
        disposables = []
        for item_id, item in list(reg["items"].items()):
            if item.get("state") == "recycled" or item.get("retain"):
                continue
            if _is_locked(item.get("path", "")):
                continue
            ttl = BUCKET_TTL_SEC.get(item.get("bucket", "ai_scratch"), 7 * 86400)
            age = now - float(item.get("updatedAt", now))
            if force_all_disposable or age >= ttl:
                try:
                    recycle_item(item_id)
                    recycled_count += 1
                    freed_bytes += int(item.get("bytes", 0))
                except Exception:
                    pass
            else:
                disposables.append((float(item.get("updatedAt", now)), item_id, int(item.get("bytes", 0))))
        total_disp = sum(x[2] for x in disposables)
        if total_disp > MAX_DISPOSABLE_BYTES:
            disposables.sort(key=lambda x: x[0])
            for _, item_id, sz in disposables:
                if total_disp <= MAX_DISPOSABLE_BYTES:
                    break
                try:
                    recycle_item(item_id)
                    recycled_count += 1
                    freed_bytes += sz
                    total_disp -= sz
                except Exception:
                    pass
        reg = _load_registry()
        reg["lastGc"] = now
        _save_registry(reg)
        _LAST_AUTO_GC_TS = now
        _LAST_GC_SUMMARY = {
            "recycledCount": recycled_count,
            "purgedCount": purged_count,
            "orphanCount": orphan_count,
            "freedBytes": freed_bytes,
            "at": now,
        }
    return {
        "ok": True,
        "recycledCount": recycled_count,
        "purgedCount": purged_count,
        "orphanCount": orphan_count,
        "freedBytes": freed_bytes,
        "at": now,
    }


def ensure_auto_gc(min_interval_sec: float = 180.0) -> dict | None:
    """Proactively run lifecycle GC when software or AI console starts/opens (throttled)."""
    if time.time() - _LAST_AUTO_GC_TS < float(min_interval_sec):
        return None
    try:
        return run_cleanup(force_all_disposable=False, sweep_orphans=True)
    except Exception:
        return None


def start_housekeeping() -> None:
    global _HOUSEKEEPING_THREAD
    ensure_dirs()
    # Immediately clean expired/orphan intermediate data on software startup
    try:
        run_cleanup(force_all_disposable=False, sweep_orphans=True)
    except Exception:
        pass
    if _HOUSEKEEPING_THREAD and _HOUSEKEEPING_THREAD.is_alive():
        return
    _STOP_EVENT.clear()

    def _loop():
        while not _STOP_EVENT.wait(1800):
            try:
                run_cleanup(force_all_disposable=False, sweep_orphans=True)
            except Exception:
                pass

    _HOUSEKEEPING_THREAD = threading.Thread(target=_loop, name="gw-data-housekeeping", daemon=True)
    _HOUSEKEEPING_THREAD.start()


def stop_housekeeping() -> None:
    _STOP_EVENT.set()