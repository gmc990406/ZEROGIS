import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from edit_stage_seed import StageSeeds
from gdal_runtime import GdalCancelled, GdalCoordinator


class EditorStageSeed(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.jobs = []
        self.seeds = StageSeeds(Path(folder.name) / "prepared", self.submit)
        self.addCleanup(self.release_lock)
        self.session = {"owner": "owner", "path": r"C:\authorized\data.gdb", "layer": "Table"}

    def release_lock(self):
        if self.seeds.run_lock is not None:
            self.seeds.run_lock.close()
            self.seeds.run_folder.cleanup()

    def submit(self, function, *args):
        self.jobs.append((function, args))

    def run_next(self):
        function, args = self.jobs.pop(0)
        function(*args)

    @staticmethod
    def copy_table(source, layer, target, cancel):
        target.write_bytes(b"data")
        return {"copy": str(target), "bytes": 4}

    def test_ready_copy_is_owner_scoped_and_consumed_once(self):
        other = {**self.session, "owner": "other"}
        self.seeds.offer(self.session)
        self.seeds.offer(self.session)
        self.assertEqual(len(self.jobs), 1)
        with patch.object(self.seeds, "_copy", self.copy_table), patch.object(self.seeds, "_event"):
            self.run_next()
        with self.seeds.take([other]) as seeds:
            self.assertEqual(seeds, [])
        with self.seeds.take([self.session]) as seeds:
            seed, = seeds
            path = Path(seed["copy"])
            self.assertEqual(path.read_bytes(), b"data")
        self.assertFalse(path.exists())
        with self.seeds.take([self.session]) as seeds:
            self.assertEqual(seeds, [])

    def test_immediate_save_cancels_running_and_pending_preparation(self):
        second = {**self.session, "layer": "Second"}
        self.seeds.offer(self.session)
        self.seeds.offer(second)
        with patch.object(self.seeds, "_event") as event:
            with self.seeds.take([self.session, second], report=True) as seeds:
                self.assertEqual(seeds, [])
            self.assertEqual([(call.args[3]["layer"], call.args[3]["reason"]) for call in event.call_args_list],
                             [("Table", "running"), ("Second", "queued")])
        with patch.object(self.seeds, "_copy") as copy_table:
            self.run_next()
        copy_table.assert_not_called()
        self.assertEqual(self.jobs, [])

    def test_parallel_copy_leaves_the_save_executor_available(self):
        self.seeds.parallel = True
        second = {**self.session, "layer": "Second"}
        started = {s["layer"]: threading.Event() for s in (self.session, second)}
        exited = {name: threading.Event() for name in started}
        unblock = threading.Event()
        prepare = self.seeds._prepare
        pool = GdalCoordinator()

        def copy_table(source, layer, target, cancel):
            started[layer].set()
            unblock.wait(5)
            self.assertTrue(cancel.is_set())

        def track(key, work, cancel, extra):
            try:
                prepare(key, work, cancel, extra)
            finally:
                exited[work.layer].set()

        with (patch("edit_stage_seed.GDAL_WORK", pool),
              patch.object(self.seeds, "_copy", copy_table),
              patch.object(self.seeds, "_prepare", track),
              patch.object(self.seeds, "_event") as event):
            self.seeds.offer(self.session)
            self.seeds.offer(second)
            self.assertEqual(len(self.jobs), 1)
            worker = threading.Thread(target=self.run_next)
            worker.start()
            try:
                self.assertTrue(all(signal.wait(3) for signal in started.values()))
                self.assertEqual(pool.snapshot()["activeBackground"], 2)
                with self.seeds.take([self.session, second], report=True) as seeds:
                    self.assertEqual(seeds, [])
                self.assertEqual([call.args[3]["reason"] for call in event.call_args_list], ["running", "running"])
            finally:
                unblock.set()
                for signal in exited.values():
                    signal.wait(5)
                worker.join(5)
            self.assertEqual(self.jobs, [])
            self.assertEqual(pool.snapshot()["activeBackground"], 0)

    def test_secondary_copy_requeues_on_the_primary_lane_when_busy(self):
        self.seeds.parallel = True
        second = {**self.session, "layer": "Second"}
        pool = GdalCoordinator(background_limit=1)
        finished = threading.Event()
        prepare = self.seeds._prepare

        def track(key, work, cancel, extra):
            try:
                prepare(key, work, cancel, extra)
            finally:
                if extra:
                    finished.set()

        with (patch("edit_stage_seed.GDAL_WORK", pool),
              patch.object(self.seeds, "_copy", self.copy_table),
              patch.object(self.seeds, "_prepare", track), patch.object(self.seeds, "_event")):
            with pool.job("background", "occupied"):
                self.seeds.offer(self.session)
                self.seeds.offer(second)
                self.assertTrue(finished.wait(3))
            self.run_next()
            self.run_next()
            with self.seeds.take([self.session, second]) as seeds:
                self.assertEqual(len(seeds), 2)

    def test_saturated_pool_yields_only_the_optional_lease_to_an_attribute_query(self):
        pool = GdalCoordinator()
        running = threading.Event()
        stopping = threading.Event()
        yielded = threading.Event()

        def extra_copy():
            try:
                with pool.job("background", "copy-2", yield_to_interactive=True) as signal:
                    running.set()
                    while not signal.is_set() and not stopping.wait(.01):
                        pass
            except GdalCancelled:
                yielded.set()

        with pool.job("background", "copy-1") as primary:
            worker = threading.Thread(target=extra_copy)
            worker.start()
            try:
                self.assertTrue(running.wait(3))
                with (pool.job("viewport", "map", epoch="viewport-01"),
                      pool.job("viewport", "map", epoch="viewport-02"),
                      pool.job("interactive", "attributes", wait=2)):
                    snapshot = pool.snapshot()
                    self.assertEqual((snapshot["active"], snapshot["activeBackground"]), (4, 1))
                    self.assertFalse(primary.is_set())
                self.assertTrue(yielded.wait(2))
            finally:
                stopping.set()
                worker.join(5)

    def test_negative_result_is_available_to_the_save_diagnostic(self):
        self.seeds.offer(self.session)
        with patch.object(self.seeds, "_copy", side_effect=ValueError), patch.object(self.seeds, "_event") as event:
            self.run_next()
            with self.seeds.take([self.session], report=True) as seeds:
                self.assertEqual(seeds, [])
            self.assertEqual(event.call_args.args[3]["reason"], "failed")

    def test_new_instance_reaps_an_unlocked_copy_and_keeps_live_runs(self):
        live = StageSeeds(self.seeds.folder, self.submit)
        live_path = Path(live._working_folder().name)
        old = self.seeds.folder / "run-previous"
        copied = old / "prepare-previous"
        copied.mkdir(parents=True)
        (old / ".owner").write_bytes(b"1")
        (copied / "table.seed").write_bytes(b"data")
        try:
            self.seeds._working_folder()
            self.assertTrue(live_path.exists())
        finally:
            live.run_lock.close()
            live.run_folder.cleanup()
        self.assertFalse(old.exists())
