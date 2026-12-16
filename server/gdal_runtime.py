"""Bounded GDAL scheduling and cancellable viewport leases.

This is a work scheduler, NOT an additional logger/heartbeat authority.
The sole diagnostics sink remains server/diagnostics.py.

Background ogrinfo/ogr2ogr work uses the same coordinator. Its quota is the
background slot count, never the task-center thread-pool size. Viewport
permits stay reserved so a background queue cannot starve the interactive map.
"""
from __future__ import annotations

from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
import re
import threading
import time

from gdal_bridge import cancel_scope

_EPOCH = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


class GdalCancelled(Exception):
    """Client made this GIS view obsolete; never report a server incident."""


class GdalBusy(Exception):
    """Capacity guard, not a process crash."""


class _Either:
    """Cancel signal that is set when either the lease or the caller flag is set."""

    def __init__(self, primary, extra):
        self._primary = primary
        self._extra = extra

    def is_set(self):
        if self._primary.is_set():
            return True
        return self._extra is not None and self._extra.is_set()


@dataclass(eq=False)
class _Lease:
    owner: str
    epoch: str | None
    kind: str
    canceled: threading.Event
    active: bool = False
    yield_to_interactive: bool = False


class GdalCoordinator:
    def __init__(self, total=4, viewport_limit=2, max_waiting_viewports=5,
                 background_limit=None, max_waiting_background=8):
        if not 0 < viewport_limit < total:
            raise ValueError("必须为交互式数据查询保留计算执行名额")
        if background_limit is None:
            background_limit = total - viewport_limit
        if isinstance(background_limit, bool) or not isinstance(background_limit, int):
            raise ValueError("后台计算槽数量无效")
        if background_limit < 1 or background_limit > total - viewport_limit:
            raise ValueError("后台计算槽不能占用交互视口保留名额")
        if isinstance(max_waiting_background, bool) or not isinstance(max_waiting_background, int) or max_waiting_background < 1:
            raise ValueError("后台计算排队上限无效")
        self.total = total
        self.viewport_limit = viewport_limit
        self.background_limit = background_limit
        self.max_waiting_viewports = max_waiting_viewports
        self.max_waiting_background = max_waiting_background
        self._cond = threading.Condition()
        self._leases: set[_Lease] = set()
        self._active = 0
        self._viewport_active = 0
        self._background_active = 0
        self._interactive_waiting = 0
        self._viewport_waiting = 0
        self._background_waiting = 0
        self._cancelled_epochs = OrderedDict()

    @staticmethod
    def validate_epoch(epoch):
        if not isinstance(epoch, str) or not _EPOCH.fullmatch(epoch):
            raise ValueError("视口任务编号无效")
        return epoch

    def cancel(self, owner, epoch):
        epoch = self.validate_epoch(epoch)
        if not owner:
            raise ValueError("缺少有效用户会话")
        with self._cond:
            key = (owner, epoch)
            self._cancelled_epochs[key] = time.monotonic()
            self._cancelled_epochs.move_to_end(key)
            # Cache bounded tombstones so a delayed HTTP request cannot restart a
            # process after its viewport epoch was cancelled.
            while len(self._cancelled_epochs) > 256:
                self._cancelled_epochs.popitem(last=False)
            count = 0
            for lease in self._leases:
                if lease.owner == owner and lease.epoch == epoch:
                    lease.canceled.set()
                    count += 1
            self._cond.notify_all()
            return count

    def cancel_owner(self, owner):
        with self._cond:
            count = 0
            for lease in self._leases:
                if lease.owner == owner:
                    lease.canceled.set()
                    count += 1
            self._cond.notify_all()
            return count

    def cancel_all(self):
        with self._cond:
            count = 0
            for lease in self._leases:
                lease.canceled.set()
                count += 1
            self._cond.notify_all()
            return count

    def _cancel_message(self, kind):
        if kind == "background":
            return "后台 GIS 任务已取消"
        return "旧视图已经取消"

    @contextmanager
    def job(self, kind, owner, *, epoch=None, wait=3, cancel=None, yield_to_interactive=False):
        if kind not in ("viewport", "interactive", "background"):
            raise ValueError("未知空间调度类型")
        if yield_to_interactive and kind != "background":
            raise ValueError("仅后台空间任务可让出名额")
        if not owner:
            raise ValueError("空间任务必须绑定登录会话")
        if kind == "viewport":
            self.validate_epoch(epoch)
        elif epoch is not None:
            self.validate_epoch(epoch)
        external = cancel if hasattr(cancel, "is_set") else None
        lease = _Lease(owner, epoch, kind, threading.Event(), yield_to_interactive=yield_to_interactive)
        deadline = time.monotonic() + max(0, wait)

        def aborted():
            return lease.canceled.is_set() or (external is not None and external.is_set())

        with self._cond:
            if epoch and (owner, epoch) in self._cancelled_epochs:
                raise GdalCancelled(self._cancel_message(kind))
            if kind == "viewport":
                if self._viewport_waiting >= self.max_waiting_viewports:
                    raise GdalBusy("当前地图请求较多，已拒绝过时排队任务")
                self._viewport_waiting += 1
            elif kind == "background":
                if self._background_waiting >= self.max_waiting_background:
                    raise GdalBusy("后台 GIS 队列已满，请稍后重试")
                self._background_waiting += 1
            else:
                self._interactive_waiting += 1
            self._leases.add(lease)
            try:
                while True:
                    if aborted():
                        raise GdalCancelled(self._cancel_message(kind))
                    capacity = self._active < self.total
                    if kind == "viewport":
                        capacity = capacity and self._viewport_active < self.viewport_limit
                        capacity = capacity and self._interactive_waiting == 0
                    elif kind == "background":
                        # Idle viewport permits stay free. A viewport that is
                        # already running has consumed its own permit.
                        spare = max(0, self.viewport_limit - self._viewport_active)
                        capacity = (
                            capacity
                            and self._active + spare < self.total
                            and self._background_active < self.background_limit
                            and self._interactive_waiting == 0
                        )
                        if yield_to_interactive:
                            capacity = (capacity and self._active < self.total - 1
                                        and self._viewport_waiting == 0)
                    if capacity:
                        self._active += 1
                        if kind == "viewport":
                            self._viewport_active += 1
                        elif kind == "background":
                            self._background_active += 1
                        lease.active = True
                        break
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise GdalBusy("GDAL任务队列繁忙，请稍后重试")
                    if kind == "interactive":
                        for running in self._leases:
                            if running.active and running.yield_to_interactive:
                                running.canceled.set()
                    self._cond.wait(min(.2, remaining))
            finally:
                if kind == "viewport":
                    self._viewport_waiting -= 1
                elif kind == "background":
                    self._background_waiting -= 1
                else:
                    self._interactive_waiting -= 1
                if not lease.active:
                    self._leases.discard(lease)
        signal = _Either(lease.canceled, external)
        try:
            with cancel_scope(signal):
                if signal.is_set():
                    raise GdalCancelled(self._cancel_message(kind))
                yield signal
                if signal.is_set():
                    raise GdalCancelled(self._cancel_message(kind))
        finally:
            with self._cond:
                if lease.active:
                    self._active -= 1
                    if kind == "viewport":
                        self._viewport_active -= 1
                    elif kind == "background":
                        self._background_active -= 1
                self._leases.discard(lease)
                self._cond.notify_all()

    def snapshot(self):
        with self._cond:
            return {
                "active": self._active,
                "activeViewport": self._viewport_active,
                "activeBackground": self._background_active,
                "waitingViewport": self._viewport_waiting,
                "waitingInteractive": self._interactive_waiting,
                "waitingBackground": self._background_waiting,
                "totalCapacity": self.total,
                "viewportCapacity": self.viewport_limit,
                "backgroundCapacity": self.background_limit,
            }


class _BackgroundContext:
    """Per-task binding so ogrinfo/ogr2ogr take a background slot on that thread only."""

    def __init__(self):
        self.local = threading.local()

    def bind(self, owner, cancel, epoch):
        self.local.owner = owner
        self.local.cancel = cancel
        self.local.epoch = epoch
        self.local.depth = 0

    def clear(self):
        self.local.owner = None
        self.local.cancel = None
        self.local.epoch = None
        self.local.depth = 0

    @contextmanager
    def slot(self):
        owner = getattr(self.local, "owner", None)
        if not owner or getattr(self.local, "depth", 0):
            yield None
            return
        self.local.depth = 1
        try:
            with GDAL_WORK.job(
                "background",
                owner,
                epoch=getattr(self.local, "epoch", None),
                cancel=getattr(self.local, "cancel", None),
                wait=30,
            ) as signal:
                yield signal
        finally:
            self.local.depth = 0


GDAL_WORK = GdalCoordinator()
BACKGROUND = _BackgroundContext()

