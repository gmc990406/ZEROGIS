"""Per-login project lifecycle for the local HTTP API.

Each GIS_SESSION owns one in-memory project and its current path. File bytes
go through project_store, whose default directory is read from local_files
at call time. This module does not render UI and does not open layer sources
for writing.
"""
from __future__ import annotations

import copy
import json
import os
import shutil
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import local_files as filesystem
import project_store
import project_crypto

_MESSAGES = {
    "PROJECT_SCHEMA_INVALID": "工程内容不符合当前格式",
    "PROJECT_SCHEMA_UNSUPPORTED": "工程格式版本不受支持",
    "PROJECT_PATH_POLICY_INVALID": "路径引用模式无效",
    "PROJECT_CRS_UNSUPPORTED": "工程显示坐标系不受支持",
    "PROJECT_CRS_UNKNOWN": "图层源坐标系无法识别",
    "PROJECT_PATH_UNSAFE": "工程路径无效：请选择本机可访问的 .zgis 或 .zgproj.json 文件",
    "PROJECT_RELATIVE_PACKAGE_INVALID": "相对路径超出工程目录",
    "PROJECT_SAVE_VALIDATION_FAILED": "保存后的工程校验失败，正式文件未保留无效内容",
    "PROJECT_TEMP_WRITE_FAILED": "临时工程文件写入失败，正式文件未替换",
    "PROJECT_SAVE_ROLLED_BACK": "保存未能完成，已尝试回滚",
    "PROJECT_SAVE_PATH_REQUIRED": "新工程还没有路径，请先另存为",
    "PROJECT_OPERATION_BUSY": "已有工程操作正在进行",
    "PROJECT_SAVE_CONFLICT": "该工程路径已被其他登录会话打开",
    "PROJECT_SAVE_EXISTS": "目标工程文件已存在，另存为不会覆盖",
    "PROJECT_CLOSE_CONFIRMATION_REQUIRED": "工程有未保存修改，不能直接丢弃",
    "PROJECT_CLOSE_CANCELLED": "已取消关闭",
    "PROJECT_NO_ACTIVE_SESSION": "当前没有打开的工程",
    "PROJECT_CHANGED_DURING_SAVE": "工程文件已写入冻结快照，但保存期间内容又有变化",
    "PROJECT_TEMP_SPACE_INSUFFICIENT": "磁盘空间不足，未写入工程",
    "PROJECT_TARGET_STALE": "工程标识与当前会话不一致",
    "PROJECT_OPERATION_FAILED": "工程操作失败",
    "PROJECT_NOT_FOUND": "接口不存在",
    "PROJECT_VALID": "工程内容通过只读校验",
    "PROJECT_CLOSED": "工程已关闭",
    "PROJECT_SOURCE_MISSING": "图层源缺失，文档仍按工程文件恢复",
    "PROJECT_PASSWORD_REQUIRED": "该工程已启用加密保护，请提供至少 12 字符的工程密码",
    "PROJECT_DECRYPT_FAILED": "工程密码不正确或工程文件已被修改",
    "PROJECT_ENCRYPTED_INVALID": "不是有效的 ZEROGIS 加密工程文件",
    "PROJECT_KEY_UNAVAILABLE": "当前工程没有可用加密密钥，请重新打开工程",
    "PROJECT_LEGACY_READONLY": "旧格式工程仅支持读取，请另存为 .zgis",
    "PROJECT_PACKAGE_INVALID": "加密工程包结构或内容校验失败，未切换当前工程",
    "PROJECT_INCOMPLETE_SNAPSHOT": "工程快照不完整，禁止覆盖原有工程",
}
_STATUS = {
    "PROJECT_OPERATION_BUSY": 409,
    "PROJECT_SAVE_CONFLICT": 409,
    "PROJECT_SAVE_EXISTS": 409,
    "PROJECT_CLOSE_CONFIRMATION_REQUIRED": 409,
    "PROJECT_TARGET_STALE": 409,
    "PROJECT_SAVE_ROLLED_BACK": 500,
    "PROJECT_OPERATION_FAILED": 500,
    "PROJECT_NOT_FOUND": 404,
}
_FEATURE_TYPES = {"Feature", "FeatureCollection"}


class ProjectError(Exception):
    """Client-visible project failure. The message is a fixed phrase, not a token."""

    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


class _Slot:
    def __init__(self, owner):
        self.owner = owner
        self.session_id = ""
        self.project = None
        self.file_path = ""
        self.path_key = ""
        self.secret = None
        self.is_new = True
        self.is_dirty = True
        self.generation = 0
        self.state = "idle"
        self.detached = False
        self.epoch = 0
        self.epoch_at_begin = 0


def _fail(code, status=None):
    raise ProjectError(code, _MESSAGES[code], _STATUS.get(code, 400) if status is None else status)


def _redact(text):
    lowered = text.lower()
    for marker in ("gis_session", "csrf", "password", "cookie", "authorization"):
        if marker in lowered:
            return _MESSAGES["PROJECT_SAVE_ROLLED_BACK"]
    return text


def _from_exc(exc):
    text = str(exc).strip()
    code = text.split()[0] if text else ""
    if code not in _MESSAGES:
        code = "PROJECT_OPERATION_FAILED" if isinstance(exc, OSError) else "PROJECT_SCHEMA_INVALID"
    status = _STATUS.get(code, 400)
    if code == "PROJECT_SAVE_ROLLED_BACK" and "failed_manual_required" in text:
        message = _redact(text)
    else:
        message = _MESSAGES[code]
    return ProjectError(code, message, status)


def _call_store(fn):
    try:
        return fn()
    except ProjectError:
        raise
    except json.JSONDecodeError as ex:
        raise ProjectError(
            "PROJECT_SCHEMA_INVALID", _MESSAGES["PROJECT_SCHEMA_INVALID"], 400,
        ) from ex
    except (project_store.ProjectStoreError, OSError, ValueError, TypeError) as ex:
        raise _from_exc(ex) from ex


def _normkey(path):
    return os.path.normcase(os.fspath(Path(path).resolve(strict=False)))


def _reject_gdb_write(path):
    for part in Path(path).parts:
        if part.lower().endswith(".gdb"):
            _fail("PROJECT_PATH_UNSAFE")


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clean_name(value):
    if value is None:
        value = "未命名工程"
    if not isinstance(value, str):
        _fail("PROJECT_SCHEMA_INVALID")
    name = value.strip()
    if name == "" or len(name) > 200 or any(ord(ch) < 32 for ch in name):
        _fail("PROJECT_SCHEMA_INVALID")
    return name


def _blank(name):
    return {
        "schema": project_store.SCHEMA,
        "schema_version": project_store.SCHEMA_VERSION,
        "project_id": str(uuid.uuid4()),
        "name": name,
        "saved_at": _now(),
        "generation": 1,
        "active_document_id": "map-1",
        "path_policy": {"file_reference_mode": "absolute"},
        "crs": {
            "display": project_store.DISPLAY_CRS,
            "authority": "EPSG",
            "code": 4326,
            "geographic": True,
        },
        "documents": [
            {
                "id": "map-1",
                "name": "地图视图",
                "order": 0,
                "view": {"center": [32.05372, 118.7735], "zoom": 15},
                "layers": [],
                "bookmarks": [],
                "markers": [],
                "graphics": [],
                "tool_results": [],
            },
        ],
    }


def _missing_sources(document):
    warnings = []
    for item in document.get("documents") or []:
        if not isinstance(item, dict):
            continue
        for layer in item.get("layers") or []:
            if not isinstance(layer, dict):
                continue
            source = layer.get("source")
            raw = source.get("path") if isinstance(source, dict) else None
            if not isinstance(raw, str) or raw == "":
                continue
            try:
                present = os.path.lexists(raw)
            except OSError:
                present = False
            if not present:
                warnings.append({
                    "code": "PROJECT_SOURCE_MISSING",
                    "message": _MESSAGES["PROJECT_SOURCE_MISSING"],
                    "document_id": item.get("id"),
                    "layer_id": layer.get("id"),
                })
    return warnings


class ProjectRuntime:
    """Session-scoped project commands. The lock never wraps unrelated HTTP APIs."""

    def __init__(self):
        self._lock = threading.RLock()
        self._by_owner = {}
        self._by_path = {}

    def dispatch(self, owner, path, data):
        if not isinstance(owner, str) or owner == "":
            _fail("PROJECT_NO_ACTIVE_SESSION", 401)
        if not isinstance(data, dict):
            _fail("PROJECT_SCHEMA_INVALID")
        method = {
            "/api/project/create": self.create,
            "/api/project/create-in-folder": self.create_in_folder,
            "/api/project/open": self.open_project,
            "/api/project/save": self.save,
            "/api/project/save-as": self.save_as,
            "/api/project/close": self.close,
            "/api/project/validate": self.validate,
            "/api/project/inspect": self.inspect,
        }.get(path)
        if method is None:
            _fail("PROJECT_NOT_FOUND")
        return method(owner, data)

    def release(self, owner):
        """Drop memory for a logging-out session. Does not write or delete files."""
        if not isinstance(owner, str) or owner == "":
            return
        with self._lock:
            slot = self._by_owner.get(owner)
            if slot is None:
                return
            self._unbind_path(slot)
            self._by_owner.pop(owner, None)
            slot.detached = True
            slot.project = None
            slot.secret = None

    def create(self, owner, data):
        name = _clean_name(data.get("name"))
        document = _blank(name)
        _call_store(lambda: project_store.validate_project(document))
        decision = data.get("decision")
        with self._lock:
            slot = self._by_owner.get(owner)
            fresh = False
            need_save = False
            if slot is not None and not slot.detached:
                if slot.state != "idle":
                    _fail("PROJECT_OPERATION_BUSY")
                if decision == "cancel":
                    return 200, self._cancelled(slot)
                if slot.is_dirty and decision not in ("save", "discard"):
                    _fail("PROJECT_CLOSE_CONFIRMATION_REQUIRED")
                if slot.is_dirty and decision == "save":
                    if not slot.file_path:
                        _fail("PROJECT_SAVE_PATH_REQUIRED")
                    slot.state = "saving"
                    slot.epoch_at_begin = slot.epoch
                    need_save = True
                else:
                    slot.state = "creating"
            else:
                slot = _Slot(owner)
                slot.state = "creating"
                self._by_owner[owner] = slot
                fresh = True
        try:
            if need_save:
                if not self._persist(slot, {"project": copy.deepcopy(slot.project)}, slot.file_path, allow_overwrite=True):
                    _fail("PROJECT_CHANGED_DURING_SAVE")
            with self._lock:
                if slot.detached:
                    _fail("PROJECT_NO_ACTIVE_SESSION")
                self._unbind_path(slot)
                self._install_new(slot, document)
                slot.state = "idle"
            return 201, self._view(slot)
        except Exception:
            with self._lock:
                if fresh and not slot.detached:
                    self._by_owner.pop(owner, None)
                    slot.detached = True
                elif slot.detached:
                    pass
                elif self._by_owner.get(owner) is slot:
                    slot.state = "idle"
            raise

    def create_in_folder(self, owner, data):
        """Create parent/name/name.zgis without altering an existing project.

        The selected local directory and valid project document are prepared
        before replacing the owner's current session. No GIS source is edited.
        """
        name = _clean_name(data.get("name"))
        if not isinstance(data.get("parent"), str):
            _fail("PROJECT_PATH_UNSAFE")
        raw_parent = data["parent"]
        if not raw_parent.strip() or raw_parent.startswith(("\\\\", "//")):
            _fail("PROJECT_PATH_UNSAFE")
        parent = Path(raw_parent)
        workspace = Path(filesystem.WORKSPACE)
        try:
            project_store._reject_unsafe_component(name)
            if name.lower().endswith((".gdb", ".mdb", ".shp", ".gpkg", ".tif", ".tiff")):
                _fail("PROJECT_PATH_UNSAFE")
            parent = project_store._require_project_directory(parent)
        except (OSError, ValueError, project_store.ProjectStoreError) as ex:
            raise _from_exc(ex) from ex
        directory = parent / name
        target = directory / f"{name}{project_store.PROJECT_SUFFIX}"
        document = _blank(name)
        _call_store(lambda: project_store.validate_project(document))
        raw_pwd = data.get("password")
        secret = _call_store(lambda: project_crypto.new_secret(raw_pwd)) if isinstance(raw_pwd, str) and raw_pwd else None
        with self._lock:
            previous = self._by_owner.get(owner)
            if previous is not None and not previous.detached:
                if previous.state != "idle":
                    _fail("PROJECT_OPERATION_BUSY")
                if previous.is_dirty and data.get("decision") != "discard":
                    _fail("PROJECT_CLOSE_CONFIRMATION_REQUIRED")
            _reject_gdb_write(target)
            if directory.exists():
                _fail("PROJECT_SAVE_EXISTS")
            self._ensure_space(parent, document)
            try:
                directory.mkdir(exist_ok=False)
            except FileExistsError as ex:
                raise _from_exc(ex) from ex
            except OSError as ex:
                raise _from_exc(ex) from ex
            try:
                approved_target = _call_store(lambda: project_store._require_project_path(
                    str(target), workspace))
                saved = _call_store(lambda: project_store.save_project(
                    approved_target, document, workspace_root=workspace, secret=secret))
            except Exception:
                # Only remove our newly-created empty folder; never recursively
                # delete anything that another process may have written.
                try:
                    directory.rmdir()
                except OSError:
                    pass
                raise
            if previous is not None and not previous.detached:
                self._unbind_path(previous)
                slot = previous
            else:
                slot = _Slot(owner)
                self._by_owner[owner] = slot
            self._install_new(slot, saved)
            slot.secret = secret
            slot.file_path = str(target)
            slot.path_key = _normkey(target)
            slot.is_new = False
            slot.is_dirty = False
            self._by_path[slot.path_key] = owner
            return 201, self._view(slot)

    def open_project(self, owner, data):
        decision = data.get("decision")
        raw_path = data.get("path")
        with self._lock:
            slot = self._by_owner.get(owner)
            fresh = False
            if slot is not None and not slot.detached:
                if slot.state != "idle":
                    _fail("PROJECT_OPERATION_BUSY")
                if decision == "cancel":
                    return 200, self._cancelled(slot)
                if slot.is_dirty and decision not in ("save", "discard"):
                    _fail("PROJECT_CLOSE_CONFIRMATION_REQUIRED")
                if slot.is_dirty and decision == "save" and not slot.file_path:
                    _fail("PROJECT_SAVE_PATH_REQUIRED")
                slot.state = "opening"
                slot.epoch_at_begin = slot.epoch
            else:
                slot = _Slot(owner)
                slot.state = "opening"
                self._by_owner[owner] = slot
                fresh = True
        try:
            document, target, opened_secret = self._load_file(raw_path, data.get("password"))
            key = _normkey(target)
            if slot.is_dirty and decision == "save":
                if not self._persist(slot, {"project": copy.deepcopy(slot.project)}, slot.file_path, allow_overwrite=True):
                    _fail("PROJECT_CHANGED_DURING_SAVE")
            with self._lock:
                if slot.detached:
                    _fail("PROJECT_NO_ACTIVE_SESSION")
                holder = self._by_path.get(key)
                if holder is not None and holder != owner:
                    _fail("PROJECT_SAVE_CONFLICT")
                if slot.path_key and slot.path_key != key:
                    self._unbind_path(slot)
                slot.session_id = str(uuid.uuid4())
                slot.project = copy.deepcopy(document)
                slot.secret = opened_secret
                slot.file_path = str(target)
                slot.path_key = key
                slot.is_new = False
                slot.is_dirty = False
                slot.generation = document["generation"]
                slot.epoch += 1
                slot.state = "idle"
                self._by_path[key] = owner
            view = self._view(slot)
            warnings = _missing_sources(document)
            if warnings:
                view["warnings"] = warnings
                view["selection_restored"] = False
                view["tool_restored"] = "navpan"
            return 200, view
        except Exception:
            with self._lock:
                if fresh and not slot.detached:
                    self._unbind_path(slot)
                    self._by_owner.pop(owner, None)
                    slot.detached = True
                elif slot.detached:
                    pass
                elif self._by_owner.get(owner) is slot:
                    slot.state = "idle"
            raise

    def save(self, owner, data):
        slot = self._begin(owner, "saving")
        try:
            if not slot.file_path:
                _fail("PROJECT_SAVE_PATH_REQUIRED")
            if str(slot.file_path).lower().endswith(project_store.LEGACY_SUFFIX):
                _fail("PROJECT_LEGACY_READONLY")
            cleared = self._persist(slot, data, slot.file_path, allow_overwrite=True)
            view = self._view(slot)
            if not cleared:
                view["code"] = "PROJECT_CHANGED_DURING_SAVE"
            return 200, view
        finally:
            self._idle(slot)

    def save_as(self, owner, data):
        slot = self._begin(owner, "saving")
        try:
            raw_path = data.get("path")
            if raw_path is None or raw_path == "":
                _fail("PROJECT_SAVE_PATH_REQUIRED")
            if not isinstance(raw_path, str):
                _fail("PROJECT_PATH_UNSAFE")
            target = _call_store(lambda: project_store._require_project_path(raw_path, filesystem.WORKSPACE))
            _reject_gdb_write(target)
            if not str(target).lower().endswith(project_store.PROJECT_SUFFIX):
                _fail("PROJECT_LEGACY_READONLY")
            key = _normkey(target)
            same = bool(slot.path_key) and key == slot.path_key
            allow_overwrite = same or data.get("overwrite") is True
            cleared = self._persist(slot, data, target, allow_overwrite=allow_overwrite)
            view = self._view(slot)
            if not cleared:
                view["code"] = "PROJECT_CHANGED_DURING_SAVE"
            return (200 if same else 201), view
        finally:
            self._idle(slot)

    def close(self, owner, data):
        decision = data.get("decision")
        if decision not in (None, "save", "discard", "cancel"):
            _fail("PROJECT_SCHEMA_INVALID")
        with self._lock:
            slot = self._require(owner)
            if slot.state != "idle":
                _fail("PROJECT_OPERATION_BUSY")
            if decision == "cancel":
                return 200, self._cancelled(slot)
            if slot.is_dirty and decision is None:
                _fail("PROJECT_CLOSE_CONFIRMATION_REQUIRED")
            if slot.is_dirty and decision == "save" and not slot.file_path:
                _fail("PROJECT_SAVE_PATH_REQUIRED")
            slot.state = "closing"
            slot.epoch_at_begin = slot.epoch
            dirty_save = bool(slot.is_dirty and decision == "save")
        try:
            if dirty_save:
                cleared = self._persist(slot, data, slot.file_path, allow_overwrite=True)
                if not cleared or slot.is_dirty:
                    view = self._view(slot)
                    view["closed"] = False
                    view["code"] = "PROJECT_CHANGED_DURING_SAVE"
                    return 409, view
            self._drop(owner, slot)
            return 200, {
                "closed": True,
                "code": "PROJECT_CLOSED",
                "session_id": "",
                "is_new": False,
                "is_dirty": False,
                "file_path": "",
                "project": None,
            }
        finally:
            self._idle(slot)

    def inspect(self, owner, data):
        """Read-only verified list for Backstage, independent from opening."""
        path = data.get("path")
        with self._lock:
            slot = self._by_owner.get(owner)
            if slot is not None and not slot.detached and slot.state != "idle":
                _fail("PROJECT_OPERATION_BUSY")
            if path is None:
                if slot is None or slot.detached or not slot.file_path:
                    _fail("PROJECT_NO_ACTIVE_SESSION")
                path = slot.file_path
            if not isinstance(path, str) or not path:
                _fail("PROJECT_PATH_UNSAFE")
            use_current = (slot is not None and not slot.detached
                           and slot.file_path and _normkey(path) == slot.path_key)
            secret = slot.secret if use_current else None
            dirty = bool(slot.is_dirty) if use_current else False
        workspace = filesystem.WORKSPACE
        result = _call_store(lambda: project_store.inspect_project(
            path, workspace, password=data.get("password"), secret=secret))
        result["current_open"] = bool(use_current)
        result["unsaved_changes"] = dirty
        return 200, result

    def validate(self, owner, data):
        with self._lock:
            slot = self._by_owner.get(owner)
            if slot is not None and not slot.detached and slot.state != "idle":
                _fail("PROJECT_OPERATION_BUSY")
        if "project" not in data:
            _fail("PROJECT_SCHEMA_INVALID")
        document = data["project"]
        self._require_snapshot_document(document, project_id=None)
        snapshot = copy.deepcopy(document)
        _call_store(lambda: project_store.validate_project(snapshot))
        return 200, {
            "ok": True,
            "can_continue": True,
            "code": "PROJECT_VALID",
            "writes": False,
        }

    def _begin(self, owner, state):
        with self._lock:
            slot = self._require(owner)
            if slot.state != "idle":
                _fail("PROJECT_OPERATION_BUSY")
            slot.state = state
            slot.epoch_at_begin = slot.epoch
            return slot

    def _idle(self, slot):
        with self._lock:
            if slot.detached:
                return
            if self._by_owner.get(slot.owner) is slot:
                slot.state = "idle"

    def _require(self, owner):
        slot = self._by_owner.get(owner)
        if slot is None or slot.detached or slot.project is None:
            _fail("PROJECT_NO_ACTIVE_SESSION")
        return slot

    def _install_new(self, slot, document):
        slot.session_id = str(uuid.uuid4())
        slot.project = copy.deepcopy(document)
        slot.file_path = ""
        slot.path_key = ""
        slot.is_new = True
        slot.is_dirty = True
        slot.generation = 1
        slot.secret = None
        slot.epoch += 1

    def _unbind_path(self, slot):
        if slot.path_key and self._by_path.get(slot.path_key) == slot.owner:
            self._by_path.pop(slot.path_key, None)
        slot.path_key = ""

    def _drop(self, owner, slot):
        with self._lock:
            self._unbind_path(slot)
            slot.file_path = ""
            slot.secret = None
            if self._by_owner.get(owner) is slot:
                self._by_owner.pop(owner, None)
            slot.detached = True
            slot.project = None
            slot.secret = None
            slot.state = "idle"

    def _view(self, slot, **extra):
        with self._lock:
            payload = {
                "session_id": slot.session_id,
                "is_new": bool(slot.is_new),
                "is_dirty": bool(slot.is_dirty),
                "encrypted": isinstance(slot.secret, project_crypto.ZgisSecret),
                "file_path": slot.file_path or "",
                "project": copy.deepcopy(slot.project) if slot.project is not None else None,
            }
        payload.update(extra)
        return payload

    def _cancelled(self, slot):
        view = self._view(slot)
        view["closed"] = False
        view["code"] = "PROJECT_CLOSE_CANCELLED"
        return view

    def _load_file(self, raw_path, password=None):
        if not isinstance(raw_path, str) or not raw_path.strip():
            _fail("PROJECT_PATH_UNSAFE")
        workspace = filesystem.WORKSPACE

        def run():
            target = project_store._require_project_path(raw_path, workspace)
            _reject_gdb_write(target)
            document, secret = project_store.load_project(
                target, workspace_root=workspace, password=password, include_secret=True)
            document = project_store.resolved_project(document, target)
            return document, target, secret

        return _call_store(run)

    def _persist(self, slot, data, target_path, *, allow_overwrite):
        workspace = filesystem.WORKSPACE
        target = _call_store(lambda: project_store._require_project_path(target_path, workspace))
        _reject_gdb_write(target)
        key = _normkey(target)
        reserved_new = False
        is_zgis = str(target).lower().endswith(project_store.PROJECT_SUFFIX)
        if is_zgis:
            raw_pwd = data.get("password")
            if data.get("remove_password") is True or data.get("encrypt") is False:
                pending_secret = None
            elif isinstance(raw_pwd, str) and raw_pwd:
                pending_secret = _call_store(lambda: project_crypto.new_secret(raw_pwd))
            else:
                pending_secret = slot.secret
        else:
            # Legacy JSON remains readable for conversion, never writable via API.
            _fail("PROJECT_LEGACY_READONLY")
        with self._lock:
            if slot.detached:
                _fail("PROJECT_NO_ACTIVE_SESSION")
            holder = self._by_path.get(key)
            if holder is not None and holder != slot.owner:
                _fail("PROJECT_SAVE_CONFLICT")
            if target.is_file() and key != slot.path_key and not allow_overwrite:
                _fail("PROJECT_SAVE_EXISTS")
            if holder is None:
                self._by_path[key] = slot.owner
                reserved_new = True
        try:
            snapshot = self._snapshot(slot, data, target)
            self._ensure_space(target.parent, snapshot)
            portable = _call_store(lambda: project_store.portable_project(snapshot, target))
            stored = _call_store(lambda: project_store.save_project(
                target, portable, workspace_root=workspace, secret=pending_secret,
            ))
            saved = _call_store(lambda: project_store.resolved_project(stored, target))
        except Exception:
            if reserved_new:
                with self._lock:
                    if self._by_path.get(key) == slot.owner and slot.path_key != key:
                        self._by_path.pop(key, None)
            raise
        with self._lock:
            if slot.detached:
                if self._by_path.get(key) == slot.owner:
                    self._by_path.pop(key, None)
                return False
            changed = slot.epoch != slot.epoch_at_begin
            old = slot.path_key
            slot.file_path = str(target)
            slot.secret = pending_secret
            slot.path_key = key
            slot.is_new = False
            self._by_path[key] = slot.owner
            if old and old != key and self._by_path.get(old) == slot.owner:
                self._by_path.pop(old, None)
            if changed:
                slot.is_dirty = True
                return False
            slot.project = copy.deepcopy(saved)
            slot.generation = saved["generation"]
            slot.is_dirty = False
            return True

    def _snapshot(self, slot, data, target):
        if isinstance(data, dict) and data.get("project") is not None:
            document = data["project"]
        else:
            document = slot.project
        expected = None if slot.project is None else slot.project.get("project_id")
        self._require_snapshot_document(document, project_id=expected)
        snapshot = _call_store(lambda: project_store.resolved_project(
            document, slot.file_path or target))
        return snapshot

    def _require_snapshot_document(self, document, project_id):
        if not isinstance(document, dict):
            _fail("PROJECT_SCHEMA_INVALID")
        if document.get("type") in _FEATURE_TYPES or (
            document.get("schema") != project_store.SCHEMA and "features" in document
        ):
            _fail("PROJECT_SCHEMA_INVALID")
        try:
            raw_size = len(json.dumps(document, ensure_ascii=False, allow_nan=False).encode("utf-8"))
        except (TypeError, ValueError) as ex:
            raise ProjectError(
                "PROJECT_SCHEMA_INVALID", _MESSAGES["PROJECT_SCHEMA_INVALID"], 400,
            ) from ex
        if raw_size > project_store.MAX_BYTES:
            _fail("PROJECT_SCHEMA_INVALID")
        if project_id is not None and document.get("project_id") != project_id:
            _fail("PROJECT_TARGET_STALE")

    def _ensure_space(self, directory, document):
        try:
            estimate = len(json.dumps(document, ensure_ascii=False, allow_nan=False).encode("utf-8"))
            free = shutil.disk_usage(directory).free
        except (OSError, TypeError, ValueError) as ex:
            raise ProjectError(
                "PROJECT_TEMP_SPACE_INSUFFICIENT",
                _MESSAGES["PROJECT_TEMP_SPACE_INSUFFICIENT"],
                400,
            ) from ex
        if free < estimate * 3 + 65536:
            _fail("PROJECT_TEMP_SPACE_INSUFFICIENT")


__all__ = ["ProjectError", "ProjectRuntime"]
