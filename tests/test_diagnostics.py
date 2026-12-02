"""Global diagnostic center: scope locks, dedupe, heartbeat and security."""
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from diagnostics import DiagnosticCenter, install, redact

class GlobalDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.clock=[100.0]
        self.center=DiagnosticCenter(Path(self.temp.name),start_watcher=False,clock=lambda:self.clock[0])
        self.addCleanup(self.center.close)

    def test_single_scope_registry_and_denied_registration(self):
        self.assertEqual(self.center.snapshot()["registered"],sorted(self.center.allowed))
        self.assertFalse(self.center.register("web.ui"))
        self.assertFalse(self.center.register("plugin.unapproved"))
        self.assertFalse(self.center.heartbeat("plugin.unapproved"))
        self.assertFalse(self.center.event("plugin.unapproved","ERROR","BAD_EVENT","blocked"))
        self.assertEqual(self.center.snapshot()["rejected"],4)
        self.assertTrue(self.center.snapshot()["scopeLocked"])

    def test_real_tick_then_stall_then_recovery_once(self):
        self.assertNotIn("web.ui",self.center.snapshot()["heartbeats"])
        self.center.check()  # no tick yet -> never generate an incident
        self.assertEqual(self.center.snapshot()["incidents"],0)
        self.assertTrue(self.center.heartbeat("web.ui"))
        self.clock[0]=104.9
        self.center.check()
        self.assertEqual(self.center.snapshot()["incidents"],0)
        self.clock[0]=105.1
        self.center.check()
        self.center.check()
        self.assertEqual(self.center.snapshot()["incidents"],1)
        self.assertEqual(self.center.snapshot()["heartbeats"]["web.ui"]["status"],"stalled")
        self.center.heartbeat("web.ui")
        self.assertEqual(self.center.snapshot()["heartbeats"]["web.ui"]["status"],"healthy")
        events=[e["code"] for e in self.center.snapshot()["recent"]]
        self.assertEqual(events.count("HEARTBEAT_STALLED"),1)
        self.assertEqual(events.count("HEARTBEAT_RECOVERED"),1)

    def test_paused_heartbeat_never_flags_as_hang(self):
        self.center.heartbeat("web.ui",active=False)
        self.clock[0]+=100
        self.center.check()
        self.assertEqual(self.center.snapshot()["incidents"],0)
        self.assertEqual(self.center.snapshot()["heartbeats"]["web.ui"]["status"],"paused")

    def test_structured_log_redacts_sensitive_data(self):
        self.assertTrue(self.center.event("python.api","ERROR","TEST_CASE",
            "Password=foo? token=bar Bearer abc.def",{"password":"secret","kind":"test"}))
        path=next(Path(self.temp.name).glob("*.jsonl"))
        content=path.read_text(encoding="utf-8")
        self.assertNotIn("foo?",content)
        self.assertNotIn("token=bar",content)
        self.assertNotIn("Bearer abc.def",content)
        self.assertNotIn('"password": "secret"',content)
        self.assertIn("[REDACTED]",content)
        self.assertIn('"component":"python.api"',content)

    def test_daily_query_filters_pagination_and_raw_export(self):
        import json
        for i in range(62):
            severity="ERROR" if i%3==0 else "INFO"
            self.center.event("web.gis",severity,"GIS_BATCH", "feature page "+str(i))
        first=self.center.query(level="ERROR",component="web.gis",page=1,size=25)
        self.assertEqual(first["total"],21)
        self.assertEqual(len(first["items"]),21)
        self.assertEqual(first["items"][0]["message"],"feature page 60")
        all_first=self.center.query(page=1,size=25)
        all_second=self.center.query(page=2,size=25)
        self.assertEqual(len(all_first["items"]),25)
        self.assertEqual(len(all_second["items"]),25)
        self.assertNotEqual(all_first["items"][0],all_second["items"][0])
        self.assertTrue(all_first["hasMore"])
        found=self.center.query(search="feature page 35",page=1,size=25)
        self.assertEqual(found["total"],1)
        self.assertTrue(any("35" in i["message"] for i in found["items"]))
        day=self.center._valid_day(None)
        self.assertIn(day,self.center.days())
        raw=self.center.export_day(day)
        self.assertIn(b"GIS_BATCH",raw)
        for line in raw.splitlines():
            json.loads(line)

    def test_path_traversal_date_and_out_of_scope_rejected(self):
        for day in ("../../secret","2026-99-98","2026-11-03/../", "nonsense"):
            with self.assertRaises(ValueError):
                self.center.query(day=day)
            with self.assertRaises(ValueError):
                self.center.export_day(day)
        for size in (500,100000):
            with self.assertRaises(ValueError):
                self.center.query(size=size)
        with self.assertRaises(ValueError):
            self.center.query(component="plugin.rogue")
        with self.assertRaises(ValueError):
            self.center.query(search="x"*121)

    def test_dev_log_dir_and_explicit_exe_override(self):
        from diagnostics import log_directory
        root=Path(__file__).resolve().parents[1]
        with patch.dict(os.environ,{},clear=True):
            self.assertEqual(log_directory(),root/"logs")
        exe_logs=Path(self.temp.name)/"GeoWorkspaceStudio"/"logs"
        with patch.dict(os.environ,{"GEOWORKSPACE_DIAGNOSTICS_DIR":str(exe_logs)}):
            self.assertEqual(log_directory(),exe_logs)
            center=DiagnosticCenter(start_watcher=False)
            self.addCleanup(center.close)
            self.assertEqual(center.directory,exe_logs)
            self.assertTrue((exe_logs/center._valid_day(None)).with_suffix(".jsonl").exists())
        desktop=(root/"desktop"/"MainWindow.xaml.cs").read_text(encoding="utf-8")
        self.assertIn('Path.Combine(AppContext.BaseDirectory, "logs")',desktop)
        self.assertIn('psi.Environment["GEOWORKSPACE_DIAGNOSTICS_DIR"]',desktop)

    def test_singleton_install_is_idempotent(self):
        authoritative=install()
        self.assertIs(authoritative,install())
        with self.assertRaises(RuntimeError):
            DiagnosticCenter(Path(self.temp.name)/"rogue-center")

if __name__=="__main__":
    unittest.main()

    def test_multi_volume_daily_log_rotation_never_stops_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            center=DiagnosticCenter(Path(tmp),start_watcher=False)
            self.addCleanup(center.close)
            center.MAX_BYTES=600
            for i in range(15):
                self.assertTrue(center.event("web.gis","INFO","ROTATE_TEST",f"volume record {i:02d}"))
            self.assertTrue(center.snapshot()["storageReady"])
            day=center._valid_day(None)
            parts=center._day_files(day)
            self.assertGreaterEqual(len(parts),2)
            res=center.query(day=day,search="ROTATE_TEST",page=1,size=25)
            self.assertEqual(res["total"],15)
            exported=center.export_day(day)
            self.assertIn(b"volume record 00",exported)
            self.assertIn(b"volume record 14",exported)
