"""The existing task queue owns scheduling and receipt delivery for map editing."""
import importlib.util
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import patch

import test_editor_v1 as baseline


class EditorOpenMapTask(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location(
            "_editor_open_task_runtime", baseline.ROOT / "release/server/task_runtime.py")
        runtime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(runtime)
        store = TemporaryDirectory(dir=os.environ.get("ZERO_TEMP_DIR"))
        self.addCleanup(store.cleanup)
        runtime._HISTORY_DIR = Path(store.name)
        self.manager = runtime.TASKS
        self.addCleanup(self.manager.executor.shutdown, wait=True, cancel_futures=True)
        self.release = threading.Event()
        self.addCleanup(self.release.set)
        events = patch.object(self.manager, "_emit")
        events.start()
        self.addCleanup(events.stop)

    def submit(self, run):
        return self.manager.start("alice", "edit_open", [], None, edit_job=("map-main", run))

    def test_multiple_filegdb_layers_schedule_only_one_runtime_prewarm(self):
        with patch.object(self.manager, "_warm_edit_runtime") as warm:
            self.manager.prewarm_edit_runtime()
            self.manager.prewarm_edit_runtime()
            self.manager._edit_warmup.result(timeout=5)
            warm.assert_called_once_with()

    def test_startup_status_reuses_shared_workers_and_reports_failure(self):
        self.assertEqual(self.manager.startup_status(),
                         {"qgis": "idle", "native": "idle", "analysis": "idle"})

        def wait_for_release():
            return self.release.wait(5)

        with patch.object(self.manager, "_warm_edit_runtime", side_effect=wait_for_release) as qgis, \
             patch.object(self.manager, "_warm_native_runtime", return_value=False) as native, \
             patch.object(self.manager, "_warm_analysis_runtime", return_value=True) as analysis:
            try:
                self.manager.prewarm_startup()
                self.manager.prewarm_startup()
                self.manager._native_warmup.result(timeout=5)
                self.assertEqual(self.manager.startup_status(),
                                 {"qgis": "pending", "native": "unavailable", "analysis": "idle"})
            finally:
                self.release.set()
            self.manager.prewarm_analysis()
            self.manager._edit_warmup.result(timeout=5)
            self.manager._analysis_warmup.result(timeout=5)
            self.assertEqual(self.manager.startup_status(),
                             {"qgis": "ready", "native": "unavailable", "analysis": "ready"})
            qgis.assert_called_once_with()
            native.assert_called_once_with()
            analysis.assert_called_once_with()

    def test_running_edit_has_one_job_and_only_the_owner_gets_the_receipt(self):
        started = threading.Event()

        def run(progress):
            progress({"completed": 1, "total": 2})
            started.set()
            if not self.release.wait(5):
                raise TimeoutError("Test did not release the task")
            return {"opened": 2, "completed": 2, "total": 2, "fileGdbGroups": 1,
                    "items": [{"session": {"id": "private-session"}}]}

        job = self.submit(run)
        self.assertTrue(started.wait(5))
        jid = job["id"]
        self.assertTrue(self.manager.edit_task_active("alice"))
        self.assertEqual(self.submit(run)["id"], jid)
        with self.assertRaises(ValueError):
            self.manager.start("alice", "edit_close", [], None, edit_job=("map-main", run))
        self.assertIsNone(self.manager.public(jid, "bob"))
        self.assertIsNone(self.manager.cancel(jid, "bob"))
        running = self.manager.cancel(jid, "alice")
        self.assertEqual((running["status"], running["progress"], running["cancellable"]), ("running", 50, False))

        self.release.set()
        deadline = time.monotonic() + 5
        while self.manager.edit_task_active("alice") and time.monotonic() < deadline:
            time.sleep(.01)
        result = self.manager.list("alice")[0]
        self.assertEqual((result["status"], result["progress"]), ("completed", 100))
        self.assertNotIn("items", result["result"])
        history = self.manager.history_page("alice", "", "", "")
        self.assertNotIn("private-session", str(history))
        history_file = self.manager._history_path("alice")
        self.assertNotIn("private-session", history_file.read_text(encoding="utf-8"))
        self.manager.clear("alice")
        receipt = self.manager.public(jid, "alice")
        self.assertIn("private-session", str(receipt["result"]))
        self.manager.clear("alice")
        self.assertIsNone(self.manager.public(jid, "alice"))

    def test_cancelled_queued_task_never_opens_a_layer(self):
        # Occupy the existing two worker slots so cancellation deterministically happens in the queue.
        for _ in range(2):
            self.manager.executor.submit(self.release.wait, 5)
        attempted = threading.Event()
        job = self.submit(lambda _: attempted.set())
        self.assertEqual(job["status"], "queued")
        self.assertEqual(self.manager.cancel(job["id"], "alice")["status"], "cancelled")
        self.assertFalse(self.manager.edit_task_active("alice"))
        self.release.set()
        self.manager.executor.submit(lambda: None).result(timeout=5)
        self.assertFalse(attempted.is_set())
