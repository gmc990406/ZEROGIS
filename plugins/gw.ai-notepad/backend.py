"""AI 实时思考记事本插件后端（gw.ai-notepad）。

职责：
1. 持久化记事本窗口的打开/关闭状态、窗口位置尺寸与置顶偏好到 <gw_data_dir>/plugins/gw.ai-notepad/state.json，
   确保刷新 UI 或重启 GeoWorkspaceStudio.exe 后状态不丢失，仅在用户手动关闭窗口时才置 isOpen=False。
2. 按任务分组存储外接大模型实时写入的思考记录（POST /append）：
   - 仅当 isOpen == True 时允许写入；
   - 当 isOpen == False 时直接返回 skipped=True，不做任何写入。
   - 支持按任务名（task，缺省回退 stage）归类，并支持多选任务批量删除（POST /delete_tasks）。
"""
from __future__ import annotations

import datetime
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any

_LOCK = threading.Lock()
_MAX_ENTRIES = 500


def _state_file(ctx) -> Path:
    base = getattr(ctx, "gw_data_dir", None)
    if base:
        p = Path(str(base)) / "plugins" / "gw.ai-notepad" / "state.json"
    else:
        p = Path.home() / ".geoworkspacestudio" / "plugins" / "gw.ai-notepad" / "state.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _entry_task_key(entry: dict[str, Any]) -> str:
    if not isinstance(entry, dict):
        return "默认任务"
    key = str(entry.get("task") or entry.get("stage") or "默认任务").strip()
    return key or "默认任务"


def _default_state() -> dict[str, Any]:
    return {
        "isOpen": False,
        "pinnedTop": True,
        "bounds": {
            "left": 560,
            "top": 96,
            "width": 740,
            "height": 540,
        },
        "entries": [],
        "updatedAt": time.time(),
    }


def _load_state(ctx) -> dict[str, Any]:
    fp = _state_file(ctx)
    if not fp.is_file():
        return _default_state()
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return _default_state()
        st = _default_state()
        st["isOpen"] = bool(data.get("isOpen", False))
        st["pinnedTop"] = bool(data.get("pinnedTop", True))
        b = data.get("bounds")
        if isinstance(b, dict):
            st["bounds"] = {
                "left": max(0, int(b.get("left", 560))),
                "top": max(40, int(b.get("top", 96))),
                "width": max(420, min(1680, int(b.get("width", 740)))),
                "height": max(300, min(1040, int(b.get("height", 540)))),
            }
        entries = data.get("entries")
        if isinstance(entries, list):
            norm_entries: list[dict[str, Any]] = []
            for item in entries[-_MAX_ENTRIES:]:
                if isinstance(item, dict):
                    if not item.get("task"):
                        item["task"] = _entry_task_key(item)
                    norm_entries.append(item)
            st["entries"] = norm_entries
        st["updatedAt"] = float(data.get("updatedAt") or time.time())
        return st
    except Exception:
        return _default_state()


def _save_state(ctx, st: dict[str, Any]) -> None:
    fp = _state_file(ctx)
    st["updatedAt"] = time.time()
    tmp = fp.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, fp)


def handle(method: str, subpath: str, query: dict[str, Any], body: dict[str, Any], ctx) -> tuple[int, dict[str, Any]]:
    method = (method or "GET").upper()
    subpath = (subpath or "").strip("/")
    body = body if isinstance(body, dict) else {}

    if method == "GET" and subpath in ("", "state", "status"):
        with _LOCK:
            st = _load_state(ctx)
            return 200, {
                "ok": True,
                "isOpen": st["isOpen"],
                "pinnedTop": st["pinnedTop"],
                "bounds": st["bounds"],
                "entries": st["entries"],
                "count": len(st["entries"]),
                "updatedAt": st["updatedAt"],
            }

    if method == "POST" and subpath == "state":
        with _LOCK:
            st = _load_state(ctx)
            if "isOpen" in body:
                st["isOpen"] = bool(body["isOpen"])
            if "pinnedTop" in body:
                st["pinnedTop"] = bool(body["pinnedTop"])
            if isinstance(body.get("bounds"), dict):
                b = body["bounds"]
                st["bounds"] = {
                    "left": max(0, int(b.get("left", st["bounds"]["left"]))),
                    "top": max(40, int(b.get("top", st["bounds"]["top"]))),
                    "width": max(420, min(1680, int(b.get("width", st["bounds"]["width"])))),
                    "height": max(300, min(1040, int(b.get("height", st["bounds"]["height"])))),
                }
            _save_state(ctx, st)
            return 200, {
                "ok": True,
                "isOpen": st["isOpen"],
                "pinnedTop": st["pinnedTop"],
                "bounds": st["bounds"],
                "count": len(st["entries"]),
                "updatedAt": st["updatedAt"],
            }

    if method == "POST" and subpath == "append":
        with _LOCK:
            st = _load_state(ctx)
            if not st["isOpen"]:
                return 200, {
                    "ok": True,
                    "written": False,
                    "skipped": True,
                    "isOpen": False,
                    "reason": "记事本窗口当前未打开，按规则不写入思考内容。",
                    "count": len(st["entries"]),
                }
            thought = str(body.get("thought") or body.get("text") or body.get("message") or body.get("content") or "").strip()
            if not thought:
                return 400, {"ok": False, "error": "思考内容（thought/text）不能为空"}
            if bool(body.get("clear")):
                st["entries"] = []
            now = datetime.datetime.now()
            stage = str(body.get("stage") or "实时思考").strip()[:24] or "实时思考"
            task_name = str(body.get("task") or body.get("taskName") or stage).strip()[:48] or stage
            entry = {
                "id": f"nt_{uuid.uuid4().hex[:10]}",
                "ts": now.strftime("%H:%M:%S"),
                "iso": now.isoformat(timespec="seconds"),
                "task": task_name,
                "stage": stage,
                "title": str(body.get("title") or "").strip()[:120],
                "thought": thought,
                "plan": str(body.get("plan") or "").strip(),
                "risk": str(body.get("risk") or "").strip(),
                "model": str(body.get("model") or "外接旗舰大模型").strip()[:48],
            }
            st["entries"].append(entry)
            if len(st["entries"]) > _MAX_ENTRIES:
                st["entries"] = st["entries"][-_MAX_ENTRIES:]
            _save_state(ctx, st)
            return 200, {
                "ok": True,
                "written": True,
                "skipped": False,
                "isOpen": True,
                "entry": entry,
                "count": len(st["entries"]),
                "updatedAt": st["updatedAt"],
            }

    if method == "POST" and subpath == "delete_tasks":
        with _LOCK:
            st = _load_state(ctx)
            raw_tasks = body.get("tasks")
            if not isinstance(raw_tasks, list):
                return 400, {"ok": False, "error": "tasks 参数必须为任务名数组"}
            target_set = {str(t or "").strip() for t in raw_tasks if str(t or "").strip()}
            if not target_set:
                return 400, {"ok": False, "error": "请至少选择一个要删除的任务"}
            before = len(st["entries"])
            st["entries"] = [it for it in st["entries"] if _entry_task_key(it) not in target_set]
            deleted_entries = before - len(st["entries"])
            _save_state(ctx, st)
            return 200, {
                "ok": True,
                "isOpen": st["isOpen"],
                "deletedTasks": len(target_set),
                "deletedEntries": deleted_entries,
                "entries": st["entries"],
                "count": len(st["entries"]),
                "updatedAt": st["updatedAt"],
            }

    if method == "POST" and subpath == "clear":
        with _LOCK:
            st = _load_state(ctx)
            st["entries"] = []
            _save_state(ctx, st)
            return 200, {
                "ok": True,
                "isOpen": st["isOpen"],
                "count": 0,
                "updatedAt": st["updatedAt"],
            }

    return 404, {"ok": False, "error": f"未知记事本接口：{method} {subpath}"}
