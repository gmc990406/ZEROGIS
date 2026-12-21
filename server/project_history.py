"""Persisted ZEROGIS project history across WPF restarts and randomized ports.

Per-Windows-user SQLite store under LocalAppData; entries contain project paths
and display metadata only, never project passwords, encryption keys or GIS data.
"""
from __future__ import annotations

import datetime as dt
from contextlib import closing
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

STORE_DIR = (Path(os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME")
                  or Path.home() / ".local" / "share")
             / "ZEROGIS" / "ProjectHistory")
DB_NAME = "projects.sqlite3"
RECENT_LIMIT = 10
_LOCK = threading.RLock()
_IS_FILE = re.compile(r"\.(?:zgis|zgproj\.json)$", re.I)
_DRIVE_ABSOLUTE = re.compile(r"^[A-Za-z]:[\\/]")
_KINDS = ("标准 GIS 工程", "加密 GIS 工程", "旧版工程 · 需转换")
_ZGIS_CRYPTO_MAGIC = b"ZGIS\x00\x01\r\n"


def _probe_file_state(path: str):
    try:
        p = Path(path)
        if not p.is_file():
            return False, False
        with open(p, "rb") as fh:
            return True, fh.read(len(_ZGIS_CRYPTO_MAGIC)) == _ZGIS_CRYPTO_MAGIC
    except OSError:
        return False, False


class HistoryError(ValueError):
    pass


def _user(value):
    if not isinstance(value, str) or not value or len(value) > 128:
        raise HistoryError("无效的登录用户")
    return value.casefold()


def _path(value):
    if not isinstance(value, str) or not 3 <= len(value) <= 1024:
        raise HistoryError("工程路径无效")
    if not _IS_FILE.search(value) or value.startswith(("\\\\", "//")):
        raise HistoryError("仅支持本机绝对路径的工程文件")
    if not (_DRIVE_ABSOLUTE.match(value) or value.startswith("/")):
        raise HistoryError("仅支持本机绝对路径的工程文件")
    if "\x00" in value or any(ord(ch) < 32 for ch in value):
        raise HistoryError("工程路径包含非法字符")
    return value


def _normalize(path):
    return path.replace("/", "\\").rstrip("\\").casefold()


def _safe_label(value, fallback):
    return value.strip() if isinstance(value, str) and 0 < len(value.strip()) <= 160 else fallback


def _kind(path):
    if not path.casefold().endswith(".zgis"):
        return _KINDS[2]
    exists, enc = _probe_file_state(path)
    return _KINDS[1] if (exists and enc) else _KINDS[0]


def _saved(value):
    return value if isinstance(value, str) and len(value) <= 64 else ""


def _now_ms():
    return int(time.time() * 1000)


def _iso_ms(timestamp):
    return dt.datetime.fromtimestamp(timestamp / 1000, tz=dt.timezone.utc).isoformat(
        timespec="seconds").replace("+00:00", "Z")


def _connect():
    STORE_DIR.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(STORE_DIR / DB_NAME), timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=10000")
    db.execute("""
        CREATE TABLE IF NOT EXISTS history(
          username TEXT NOT NULL,
          normalized_path TEXT NOT NULL,
          path TEXT NOT NULL,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          saved TEXT NOT NULL,
          opened_ms INTEGER NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
          pinned_ms INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(username, normalized_path)
        )
    """)
    db.execute("CREATE TABLE IF NOT EXISTS initialized_users (username TEXT PRIMARY KEY)")
    return db


def _item(row):
    path = row["path"]
    exists, enc = _probe_file_state(path)
    if not path.casefold().endswith(".zgis"):
        kind = _KINDS[2]
    elif exists:
        kind = _KINDS[1] if enc else _KINDS[0]
    else:
        kind = row["kind"] or _KINDS[0]
    return {
        "path": path,
        "name": row["name"],
        "type": kind,
        "encrypted": bool(enc),
        "exists": bool(exists),
        "saved": row["saved"],
        "opened": _iso_ms(row["opened_ms"]),
        "pinned": bool(row["pinned"]),
    }


def _snapshot(db, username):
    pinned = [_item(row) for row in db.execute(
        "SELECT * FROM history WHERE username=? AND pinned=1 "
        "ORDER BY pinned_ms DESC, normalized_path ASC", (username,))]
    recent = [_item(row) for row in db.execute(
        "SELECT * FROM history WHERE username=? AND pinned=0 "
        "ORDER BY opened_ms DESC, normalized_path ASC LIMIT ?", (username, RECENT_LIMIT))]
    initialized = db.execute("SELECT 1 FROM initialized_users WHERE username=?", (username,)).fetchone()
    return {"pinned": pinned, "recent": recent, "recent_limit": RECENT_LIMIT,
            "can_import_legacy": initialized is None, "storage": "local-persistent"}


def _trim_recent(db, username):
    # Do not limit pinned projects. Only retain the ten most recent non-pinned projects.
    db.execute("""
      DELETE FROM history
      WHERE username=? AND pinned=0 AND normalized_path NOT IN (
        SELECT normalized_path FROM history WHERE username=? AND pinned=0
        ORDER BY opened_ms DESC, normalized_path ASC LIMIT ?
      )
    """, (username, username, RECENT_LIMIT))


def get(username):
    user = _user(username)
    with _LOCK, closing(_connect()) as db, db:
        return _snapshot(db, user)


def update(username, payload):
    user = _user(username)
    if not isinstance(payload, dict):
        raise HistoryError("记录操作格式无效")
    action = payload.get("action")
    if action not in ("visit", "pin", "unpin", "remove", "clear_recent", "import_legacy"):
        raise HistoryError("不支持的记录操作")

    with _LOCK, closing(_connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if action == "clear_recent":
            db.execute("DELETE FROM history WHERE username=? AND pinned=0", (user,))
        elif action == "import_legacy":
            # Only migrate browser records into a completely empty persistent history.
            # Never let an old WebView2 origin overwrite newer authoritative entries.
            existing = db.execute(
                "SELECT 1 FROM history WHERE username=? LIMIT 1", (user,)).fetchone()
            raw = payload.get("items", [])
            if not isinstance(raw, list) or len(raw) > 100:
                raise HistoryError("旧历史记录数量不合法")
            initialized = db.execute(
                "SELECT 1 FROM initialized_users WHERE username=?", (user,)).fetchone()
            if not existing and not initialized:
                epoch = _now_ms()
                seen = set()
                for i, item in enumerate(raw):
                    if not isinstance(item, dict):
                        continue
                    try:
                        path = _path(item.get("path"))
                    except HistoryError:
                        continue
                    norm = _normalize(path)
                    if norm in seen:
                        continue
                    seen.add(norm)
                    db.execute("""
                      INSERT INTO history
                        (username, normalized_path, path, name, kind, saved,
                         opened_ms, pinned, pinned_ms)
                      VALUES (?,?,?,?,?,?,?,?,?)
                    """, (user, norm, path,
                          _safe_label(item.get("name"), Path(path).name),
                          _kind(path), _saved(item.get("saved")), epoch - i * 1000,
                          int(item.get("pinned") is True),
                          epoch - i * 1000 if item.get("pinned") is True else 0))
        else:
            path = _path(payload.get("path"))
            norm = _normalize(path)
            if action == "visit":
                name = _safe_label(payload.get("name"), path.replace("\\", "/").split("/")[-1])
                kind = _kind(path)
                saved = _saved(payload.get("saved"))
                ms = max(_now_ms(), 1 + (db.execute(
                    "SELECT COALESCE(MAX(opened_ms),0) FROM history WHERE username=?", (user,)
                ).fetchone()[0]))
                db.execute("""
                  INSERT INTO history (username,normalized_path,path,name,kind,saved,opened_ms)
                  VALUES (?,?,?,?,?,?,?)
                  ON CONFLICT(username,normalized_path) DO UPDATE SET
                      path=excluded.path,name=excluded.name,kind=excluded.kind,
                      saved=CASE WHEN excluded.saved='' THEN history.saved
                                 ELSE excluded.saved END,
                      opened_ms=excluded.opened_ms
                """, (user, norm, path, name, kind, saved, ms))
            elif action == "pin":
                count = db.execute(
                    "UPDATE history SET pinned=1,pinned_ms=? "
                    "WHERE username=? AND normalized_path=?",
                    (_now_ms(), user, norm)).rowcount
                if count != 1:
                    raise HistoryError("找不到待固定的项目")
            elif action == "unpin":
                count = db.execute(
                    "UPDATE history SET pinned=0,pinned_ms=0,opened_ms=? "
                    "WHERE username=? AND normalized_path=?",
                    (_now_ms(), user, norm)).rowcount
                if count != 1:
                    raise HistoryError("找不到待取消固定的项目")
            elif action == "remove":
                db.execute(
                    "DELETE FROM history WHERE username=? AND normalized_path=?",
                    (user, norm))
        db.execute("INSERT OR IGNORE INTO initialized_users(username) VALUES (?)", (user,))
        _trim_recent(db, user)
        return _snapshot(db, user)
