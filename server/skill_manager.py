"""GeoWorkspaceStudio Built-In Skill Center, Local .gwskill.zip & Team Online Registry Sync."""
from __future__ import annotations

import json
import os
import re
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

import gw_data_manager

ROOT = Path(__file__).resolve().parents[1]
SYSTEM_SKILLS_DIR = ROOT / "skills"
SKILL_ID_RE = re.compile(r"^[a-z][a-z0-9._-]{1,63}$")
REGISTRY_CFG_FILE = gw_data_manager.GW_DATA_ROOT / "skill_registry.json"


def user_skills_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        p = Path(local_app) / "GeoWorkspaceStudio" / "skills"
    else:
        p = gw_data_manager.GW_DATA_ROOT / "skills"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _parse_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    text = raw.replace("\r\n", "\n")
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---\n", 4)
    if end < 0:
        return {}, text
    header = text[4:end]
    body = text[end + 5:]
    meta: dict[str, Any] = {}
    for line in header.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        k = k.strip()
        v = v.strip()
        if v.startswith("[") and v.endswith("]"):
            items = [x.strip().strip('"').strip("'") for x in v[1:-1].split(",") if x.strip()]
            meta[k] = items
        else:
            meta[k] = v.strip('"').strip("'")
    return meta, body


def _load_skill_file(fp: Path, readonly: bool, source: str) -> dict[str, Any] | None:
    if not fp.is_file():
        return None
    try:
        raw = fp.read_text(encoding="utf-8")
    except Exception:
        return None
    meta, body = _parse_frontmatter(raw)
    sid = str(meta.get("id") or fp.stem).strip()
    if not SKILL_ID_RE.fullmatch(sid):
        return None
    triggers = meta.get("triggers")
    if isinstance(triggers, str):
        triggers = [x.strip() for x in triggers.split(",") if x.strip()]
    elif not isinstance(triggers, list):
        triggers = []
    return {
        "id": sid,
        "name": str(meta.get("name") or sid),
        "category": str(meta.get("category") or "通用"),
        "version": str(meta.get("version") or "1.0.0"),
        "description": str(meta.get("description") or ""),
        "triggers": triggers,
        "readonly": readonly,
        "source": source,
        "path": str(fp),
        "updatedAt": int(fp.stat().st_mtime),
        "_body": body,
        "_raw": raw,
    }


def _all_skills_map() -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    if SYSTEM_SKILLS_DIR.is_dir():
        for fp in sorted(SYSTEM_SKILLS_DIR.glob("*.md"), key=lambda p: p.name.lower()):
            item = _load_skill_file(fp, readonly=True, source="system")
            if item:
                result[item["id"]] = item
    udir = user_skills_dir()
    if udir.is_dir():
        for fp in sorted(udir.glob("*.md"), key=lambda p: p.name.lower()):
            item = _load_skill_file(fp, readonly=False, source="user")
            if item and item["id"] not in result:
                result[item["id"]] = item
    return result


def list_skills(category: str = "", query: str = "") -> list[dict[str, Any]]:
    cat = str(category or "").strip().lower()
    q = str(query or "").strip().lower()
    out = []
    for item in _all_skills_map().values():
        if cat and item["category"].lower() != cat:
            continue
        if q:
            hay = " ".join([item["id"], item["name"], item["description"], " ".join(item["triggers"])]).lower()
            if q not in hay:
                continue
        out.append({k: v for k, v in item.items() if not k.startswith("_")})
    out.sort(key=lambda x: (0 if x["readonly"] else 1, x["id"]))
    return out


def read_skill(skill_id: str) -> dict[str, Any]:
    sid = str(skill_id or "").strip()
    item = _all_skills_map().get(sid)
    if not item:
        raise FileNotFoundError(f"未找到 Skill：{sid}")
    res = {k: v for k, v in item.items() if not k.startswith("_")}
    res["content"] = item["_raw"]
    res["body"] = item["_body"]
    return res


def recommend_skills(intent: str, limit: int = 3) -> list[dict[str, Any]]:
    text = str(intent or "").strip().lower()
    if not text:
        return []
    scored = []
    for item in _all_skills_map().values():
        score = 0
        for trig in item["triggers"]:
            t = str(trig).lower()
            if t and t in text:
                score += 3
        for tok in re.findall(r"[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}", text):
            if tok in item["name"].lower() or tok in item["description"].lower():
                score += 1
        if score > 0:
            scored.append((score, {k: v for k, v in item.items() if not k.startswith("_")}))
    scored.sort(key=lambda x: (-x[0], x[1]["id"]))
    return [x[1] for x in scored[:max(1, min(6, limit))]]


def save_user_skill(
    skill_id: str,
    name: str,
    category: str = "自定义",
    description: str = "",
    triggers: list[str] | None = None,
    content: str = "",
    version: str = "1.0.0",
) -> dict[str, Any]:
    sid = str(skill_id or "").strip()
    if not SKILL_ID_RE.fullmatch(sid):
        raise ValueError(f"无效 Skill ID：{sid}")
    if (SYSTEM_SKILLS_DIR / f"{sid}.md").is_file():
        raise PermissionError(f"系统内置 Skill「{sid}」受只读保护，请新建自定义 Skill ID")
    trigs = [str(x).strip() for x in (triggers or []) if str(x).strip()]
    body = str(content or "").strip()
    if body.startswith("---\n"):
        raw = body + "\n"
    else:
        trig_str = ", ".join(trigs)
        raw = (
            f"---\n"
            f"id: {sid}\n"
            f"name: {name or sid}\n"
            f"category: {category or '自定义'}\n"
            f"version: {version or '1.0.0'}\n"
            f"description: {description or name or sid}\n"
            f"triggers: [{trig_str}]\n"
            f"---\n\n"
            f"{body}\n"
        )
    fp = user_skills_dir() / f"{sid}.md"
    fp.write_text(raw, encoding="utf-8")
    return {"ok": True, "skill": read_skill(sid)}


def delete_user_skill(skill_id: str) -> dict[str, Any]:
    sid = str(skill_id or "").strip()
    if (SYSTEM_SKILLS_DIR / f"{sid}.md").is_file():
        raise PermissionError(f"系统内置 Skill「{sid}」受只读保护，不可删除")
    fp = user_skills_dir() / f"{sid}.md"
    if not fp.is_file():
        raise FileNotFoundError(f"未找到用户 Skill：{sid}")
    fp.unlink()
    return {"ok": True, "deleted": sid}


def export_skill_zip(skill_id: str) -> dict[str, Any]:
    sk = read_skill(skill_id)
    sid = sk["id"]
    ver = sk["version"]
    out_path = gw_data_manager.bucket_path("exports_staging", f"{sid}-{ver}.gwskill.zip")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "format": "gwskill",
        "apiVersion": 1,
        "id": sid,
        "name": sk["name"],
        "category": sk["category"],
        "version": ver,
        "description": sk["description"],
        "triggers": sk["triggers"],
        "exportedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        zf.writestr(f"{sid}.md", sk["content"])
    gw_data_manager.register_artifact(out_path, "exports_staging", label=f"Skill 导出包 {sid} v{ver}", retain=True, source="skill_manager")
    return {"ok": True, "skillId": sid, "zipPath": str(out_path), "bytes": out_path.stat().st_size}


def import_skill_zip(zip_path: str) -> dict[str, Any]:
    zp = Path(str(zip_path or "").strip())
    if not zp.is_file():
        raise FileNotFoundError(f"未找到 Skill 包：{zip_path}")
    imported = []
    with zipfile.ZipFile(zp, "r") as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if ".." in Path(name).parts or name.startswith("/"):
                raise ValueError(f"压缩包包含非法路径：{name}")
            if name.endswith(".md") and not info.is_dir():
                raw = zf.read(info).decode("utf-8", errors="replace")
                meta, _ = _parse_frontmatter(raw)
                sid = str(meta.get("id") or Path(name).stem).strip()
                if not SKILL_ID_RE.fullmatch(sid):
                    continue
                if (SYSTEM_SKILLS_DIR / f"{sid}.md").is_file():
                    sid = f"{sid}-custom"
                fp = user_skills_dir() / f"{sid}.md"
                fp.write_text(raw, encoding="utf-8")
                imported.append(sid)
    if not imported:
        raise ValueError("压缩包中未发现有效的 .md Skill 文件")
    return {"ok": True, "imported": imported, "skills": list_skills()}


def get_registry_config() -> dict[str, Any]:
    if REGISTRY_CFG_FILE.is_file():
        try:
            data = json.loads(REGISTRY_CFG_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {"registryUrl": "", "token": "", "lastSyncAt": 0, "lastSyncStatus": "未配置团队仓库"}


def set_registry_config(registry_url: str, token: str = "") -> dict[str, Any]:
    cfg = get_registry_config()
    cfg["registryUrl"] = str(registry_url or "").strip().rstrip("/")
    if token is not None:
        cfg["token"] = str(token).strip()
    REGISTRY_CFG_FILE.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY_CFG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "config": {**cfg, "token": "***" if cfg.get("token") else ""}}


def sync_from_registry() -> dict[str, Any]:
    cfg = get_registry_config()
    base = str(cfg.get("registryUrl") or "").strip().rstrip("/")
    if not base:
        return {"ok": False, "offline": True, "error": "尚未配置团队在线 Skill 仓库地址（支持离线使用本地内置与导入 Skill）"}
    headers = {"User-Agent": "GeoWorkspaceStudio-SkillSync/1.0", "Accept": "application/json"}
    if cfg.get("token"):
        headers["Authorization"] = f"Bearer {cfg['token']}"
    try:
        req = urllib.request.Request(f"{base}/registry/skills.json", headers=headers)
        with urllib.request.urlopen(req, timeout=12) as resp:
            index = json.loads(resp.read().decode("utf-8"))
    except Exception as ex:
        cfg["lastSyncStatus"] = f"离线回退：{ex}"
        REGISTRY_CFG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"ok": False, "offline": True, "error": f"在线仓库暂不可达，已自动回退本地 Skill：{ex}"}

    items = index.get("skills") if isinstance(index, dict) else (index if isinstance(index, list) else [])
    synced = []
    for it in items:
        if not isinstance(it, dict):
            continue
        sid = str(it.get("id") or "").strip()
        ver = str(it.get("version") or "1.0.0").strip()
        if not SKILL_ID_RE.fullmatch(sid) or (SYSTEM_SKILLS_DIR / f"{sid}.md").is_file():
            continue
        dl_url = str(it.get("url") or f"{base}/registry/skills/{sid}/{ver}.gwskill.zip")
        try:
            r2 = urllib.request.Request(dl_url, headers=headers)
            tmp_zip = gw_data_manager.bucket_path("exports_staging", f"_sync_{sid}_{ver}.gwskill.zip")
            with urllib.request.urlopen(r2, timeout=20) as resp2:
                tmp_zip.write_bytes(resp2.read())
            import_skill_zip(str(tmp_zip))
            tmp_zip.unlink(missing_ok=True)
            synced.append(f"{sid}@{ver}")
        except Exception:
            continue

    cfg["lastSyncAt"] = time.time()
    cfg["lastSyncStatus"] = f"已同步 {len(synced)} 个团队 Skill"
    REGISTRY_CFG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "synced": synced, "skills": list_skills()}
