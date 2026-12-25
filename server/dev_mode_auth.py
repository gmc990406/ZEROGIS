"""Dual-layer Developer Mode authentication (Build PBKDF2 hash + Windows DPAPI override)."""
from __future__ import annotations

import ctypes
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from ctypes import wintypes

import gw_data_manager

CRED_FILE = gw_data_manager.GW_DATA_ROOT / ".dev_cred.dpapi"
RESUME_TOKEN_FILE = gw_data_manager.GW_DATA_ROOT / ".dev_resume.dpapi"
PERSIST_DEV_FILE = gw_data_manager.GW_DATA_ROOT / ".dev_mode_persist.dpapi"

_DEFAULT_USER = os.environ.get("ZEROGIS_DEV_USER", "admin").strip() or "admin"
_DEFAULT_SALT = os.environ.get("ZEROGIS_DEV_SALT", "zerogis-dev-v2-salt-20261217")
_DEFAULT_HASH = os.environ.get(
    "ZEROGIS_DEV_HASH",
    hashlib.pbkdf2_hmac("sha256", b"123456", _DEFAULT_SALT.encode("utf-8"), 200_000).hex(),
)

IDLE_TIMEOUT_SEC = 0  # 0 = 开发模式不设空闲自动超时，仅在手动退出或关闭软件时结束
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_SEC = 5 * 60

_LOCK = threading.RLock()
_DEV_SESSIONS: dict[str, dict] = {}
_FAILED_TRACKER: dict[str, dict] = {}


def _pbkdf2_hex(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        200_000,
    ).hex()


def _dpapi_protect(raw: bytes) -> bytes:
    class DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    in_blob = DATA_BLOB(len(raw), ctypes.create_string_buffer(raw, len(raw)))
    out_blob = DATA_BLOB()
    if not ctypes.windll.crypt32.CryptProtectData(
        ctypes.byref(in_blob), "ZEROGIS_DEV_CRED", None, None, None, 0, ctypes.byref(out_blob)
    ):
        raise OSError("Windows DPAPI 加密失败")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(raw: bytes) -> bytes:
    class DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    in_blob = DATA_BLOB(len(raw), ctypes.create_string_buffer(raw, len(raw)))
    out_blob = DATA_BLOB()
    if not ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)
    ):
        raise OSError("Windows DPAPI 解密失败")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out_blob.pbData)


def _load_active_credential() -> tuple[str, str, str, str]:
    if CRED_FILE.exists():
        try:
            raw = _dpapi_unprotect(CRED_FILE.read_bytes())
            data = json.loads(raw.decode("utf-8"))
            u = str(data.get("username") or "").strip()
            s = str(data.get("salt") or "")
            h = str(data.get("hash") or "")
            if u and s and h:
                return u, s, h, "dpapi_override"
        except Exception:
            pass
    return _DEFAULT_USER, _DEFAULT_SALT, _DEFAULT_HASH, "build_default"


def _save_dpapi_credential(username: str, password: str) -> None:
    gw_data_manager.ensure_dirs()
    salt = secrets.token_hex(16)
    payload = json.dumps(
        {
            "username": username.strip(),
            "salt": salt,
            "hash": _pbkdf2_hex(password, salt),
            "updatedAt": time.time(),
        },
        ensure_ascii=False,
    ).encode("utf-8")
    encrypted = _dpapi_protect(payload)
    tmp = CRED_FILE.with_suffix(".tmp")
    tmp.write_bytes(encrypted)
    tmp.replace(CRED_FILE)


def _save_persist_dev_state(owner_id: str, dev_user: str) -> None:
    try:
        gw_data_manager.ensure_dirs()
        payload = json.dumps(
            {"ownerId": str(owner_id), "devUser": str(dev_user or _DEFAULT_USER), "savedAt": time.time()},
            ensure_ascii=False,
        ).encode("utf-8")
        tmp = PERSIST_DEV_FILE.with_suffix(".tmp")
        tmp.write_bytes(_dpapi_protect(payload))
        tmp.replace(PERSIST_DEV_FILE)
    except Exception:
        pass


def _clear_persist_dev_state() -> None:
    try:
        PERSIST_DEV_FILE.unlink(missing_ok=True)
    except Exception:
        pass


def _try_restore_persist_dev_state(owner_id: str = "") -> bool:
    """Restore persistent DPAPI dev-mode state onto the current session cookie (GIS_SESSION rotates on restart)."""
    if not PERSIST_DEV_FILE.exists():
        return False
    try:
        data = json.loads(_dpapi_unprotect(PERSIST_DEV_FILE.read_bytes()).decode("utf-8"))
        dev_u = str(data.get("devUser") or _DEFAULT_USER).strip() or _DEFAULT_USER
        target_owner = str(owner_id or "").strip() or str(data.get("ownerId") or "").strip() or "__dpapi_persist__"
        now = time.time()
        _DEV_SESSIONS[target_owner] = {
            "devUser": dev_u,
            "unlockedAt": now,
            "lastActive": now,
            "expiresAt": (now + IDLE_TIMEOUT_SEC) if IDLE_TIMEOUT_SEC > 0 else 0,
            "source": "dpapi_persist",
        }
        return True
    except Exception:
        return False


def get_status(owner_id: str) -> dict:
    now = time.time()
    with _LOCK:
        sess = _DEV_SESSIONS.get(owner_id)
        if sess is None and RESUME_TOKEN_FILE.exists():
            if try_consume_restart_resume_token(owner_id):
                sess = _DEV_SESSIONS.get(owner_id)
        if sess is None and PERSIST_DEV_FILE.exists():
            if _try_restore_persist_dev_state(owner_id):
                sess = _DEV_SESSIONS.get(owner_id)
        if sess and IDLE_TIMEOUT_SEC > 0 and sess.get("expiresAt", 0) <= now:
            _DEV_SESSIONS.pop(owner_id, None)
            sess = None
        if sess:
            sess["lastActive"] = now
            sess["expiresAt"] = (now + IDLE_TIMEOUT_SEC) if IDLE_TIMEOUT_SEC > 0 else 0
        fail = _FAILED_TRACKER.get(owner_id) or {}
        locked_until = float(fail.get("lockedUntil", 0))
        _, _, _, source = _load_active_credential()
        return {
            "mode": "dev" if sess else "user",
            "unlocked": bool(sess),
            "devUser": sess.get("devUser", "") if sess else "",
            "expiresAt": sess.get("expiresAt", 0) if sess else 0,
            "idleTimeoutSec": IDLE_TIMEOUT_SEC,
            "credentialSource": source,
            "lockedSeconds": max(0, int(locked_until - now)) if locked_until > now else 0,
        }


def is_dev_mode(owner_id: str) -> bool:
    return get_status(owner_id)["unlocked"]


def any_dev_mode_active() -> bool:
    now = time.time()
    with _LOCK:
        for oid in list(_DEV_SESSIONS.keys()):
            if IDLE_TIMEOUT_SEC > 0 and _DEV_SESSIONS[oid].get("expiresAt", 0) <= now:
                _DEV_SESSIONS.pop(oid, None)
        if not _DEV_SESSIONS and PERSIST_DEV_FILE.exists():
            _try_restore_persist_dev_state("")
        return bool(_DEV_SESSIONS)


def unlock(owner_id: str, username: str, password: str) -> dict:
    now = time.time()
    with _LOCK:
        fail = _FAILED_TRACKER.setdefault(owner_id, {"count": 0, "lockedUntil": 0.0})
        if fail["lockedUntil"] > now:
            wait_s = int(fail["lockedUntil"] - now)
            raise PermissionError(f"开发模式鉴权失败次数过多，请在 {wait_s} 秒后重试")
        exp_user, salt, exp_hash, source = _load_active_credential()
        cand_user = str(username or "").strip()
        cand_hash = _pbkdf2_hex(str(password or ""), salt)
        ok = hmac.compare_digest(cand_user, exp_user) and hmac.compare_digest(cand_hash, exp_hash)
        if not ok:
            fail["count"] += 1
            if fail["count"] >= MAX_FAILED_ATTEMPTS:
                fail["lockedUntil"] = now + LOCKOUT_SEC
                fail["count"] = 0
                raise PermissionError("连续 5 次开发模式账号或密码错误，已锁定 5 分钟")
            left = MAX_FAILED_ATTEMPTS - fail["count"]
            raise PermissionError(f"开发模式账号或密码不正确（剩余 {left} 次尝试）")
        fail["count"] = 0
        fail["lockedUntil"] = 0.0
        _DEV_SESSIONS[owner_id] = {
            "devUser": exp_user,
            "unlockedAt": now,
            "lastActive": now,
            "expiresAt": (now + IDLE_TIMEOUT_SEC) if IDLE_TIMEOUT_SEC > 0 else 0,
            "source": source,
        }
        _save_persist_dev_state(owner_id, exp_user)
        return get_status(owner_id)


def lock(owner_id: str) -> dict:
    with _LOCK:
        _DEV_SESSIONS.clear()
        _clear_persist_dev_state()
        try:
            RESUME_TOKEN_FILE.unlink(missing_ok=True)
        except Exception:
            pass
        return get_status(owner_id)


def rotate_password(owner_id: str, current_password: str, new_username: str, new_password: str) -> dict:
    if not is_dev_mode(owner_id):
        raise PermissionError("请先解锁进入开发模式后再修改凭据")
    cur_user, salt, exp_hash, _ = _load_active_credential()
    nu = str(new_username or "").strip() or cur_user
    np = str(new_password or "")
    if not nu or len(nu) > 64:
        raise ValueError("开发用户名长度须在 1~64 字符之间")
    if len(np) < 6 or len(np) > 128:
        raise ValueError("新密码长度至少 6 位")
    if not hmac.compare_digest(_pbkdf2_hex(str(current_password or ""), salt), exp_hash):
        raise PermissionError("当前开发密码不正确")
    _save_dpapi_credential(nu, np)
    with _LOCK:
        if owner_id in _DEV_SESSIONS:
            _DEV_SESSIONS[owner_id]["devUser"] = nu
    return get_status(owner_id)


def clear_all_sessions() -> None:
    with _LOCK:
        _DEV_SESSIONS.clear()


def create_restart_resume_token(owner_id: str, dev_user: str = "", ttl_sec: int = 60, allow_auto_login: bool = False) -> dict:
    """Create a short-lived DPAPI-encrypted single-use token so a dev-mode restart resumes seamlessly."""
    now = time.time()
    ttl = max(10, min(120, int(ttl_sec or 60)))
    with _LOCK:
        eff_auto_login = bool(allow_auto_login)
        eff_expires = now + ttl
        # Preserve an existing valid controlled-restart auto-login token if _shutdown() writes a plain 60s token
        if not eff_auto_login and RESUME_TOKEN_FILE.exists():
            try:
                existing = json.loads(_dpapi_unprotect(RESUME_TOKEN_FILE.read_bytes()).decode("utf-8"))
                ex_exp = float(existing.get("expiresAt") or 0)
                if ex_exp > now and bool(existing.get("allowAutoLogin")):
                    eff_auto_login = True
                    eff_expires = max(eff_expires, ex_exp)
            except Exception:
                pass
        sess = _DEV_SESSIONS.get(owner_id) or {}
        user = str(dev_user or sess.get("devUser") or _DEFAULT_USER).strip() or _DEFAULT_USER
        payload = json.dumps(
            {
                "ownerId": str(owner_id),
                "devUser": user,
                "expiresAt": eff_expires,
                "createdAt": now,
                "allowAutoLogin": eff_auto_login,
            },
            ensure_ascii=False,
        ).encode("utf-8")
        gw_data_manager.ensure_dirs()
        RESUME_TOKEN_FILE.write_bytes(_dpapi_protect(payload))
        return {"ok": True, "expiresAt": eff_expires, "ttlSec": ttl, "allowAutoLogin": eff_auto_login}


def has_valid_restart_auto_login_token() -> bool:
    """Read-only check whether a valid, unexpired controlled-restart auto-login DPAPI token exists."""
    with _LOCK:
        if not RESUME_TOKEN_FILE.exists():
            return False
        try:
            data = json.loads(_dpapi_unprotect(RESUME_TOKEN_FILE.read_bytes()).decode("utf-8"))
        except Exception:
            try:
                RESUME_TOKEN_FILE.unlink(missing_ok=True)
            except Exception:
                pass
            return False
        if float(data.get("expiresAt") or 0) <= time.time():
            try:
                RESUME_TOKEN_FILE.unlink(missing_ok=True)
            except Exception:
                pass
            return False
        return bool(data.get("allowAutoLogin"))


def try_consume_restart_resume_token(owner_id: str) -> bool:
    """Consume a valid single-use restart resume token if owner matches (never eaten by mismatched caller)."""
    with _LOCK:
        if not RESUME_TOKEN_FILE.exists():
            return False
        try:
            raw = RESUME_TOKEN_FILE.read_bytes()
            data = json.loads(_dpapi_unprotect(raw).decode("utf-8"))
        except Exception:
            try:
                RESUME_TOKEN_FILE.unlink(missing_ok=True)
            except Exception:
                pass
            return False
        now = time.time()
        if float(data.get("expiresAt") or 0) <= now:
            try:
                RESUME_TOKEN_FILE.unlink(missing_ok=True)
            except Exception:
                pass
            return False
        if not str(owner_id or "").strip():
            return False
        try:
            RESUME_TOKEN_FILE.unlink(missing_ok=True)
        except Exception:
            pass
        dev_u = str(data.get("devUser") or _DEFAULT_USER)
        _DEV_SESSIONS[owner_id] = {
            "devUser": dev_u,
            "unlockedAt": now,
            "lastActive": now,
            "expiresAt": (now + IDLE_TIMEOUT_SEC) if IDLE_TIMEOUT_SEC > 0 else 0,
            "source": "restart_resume",
        }
        _save_persist_dev_state(owner_id, dev_u)
        return True


def create_restart_resume_token_for_active(ttl_sec: int = 60, allow_auto_login: bool = False) -> dict:
    """If any dev session (or persisted DPAPI dev state) is active, issue a DPAPI single-use token for restart."""
    with _LOCK:
        if not _DEV_SESSIONS:
            _try_restore_persist_dev_state()
        if not _DEV_SESSIONS:
            return {"ok": False, "reason": "no_active_dev_session"}
        oid, sess = next(iter(_DEV_SESSIONS.items()))
        return create_restart_resume_token(
            oid,
            dev_user=str(sess.get("devUser") or ""),
            ttl_sec=ttl_sec,
            allow_auto_login=allow_auto_login,
        )
