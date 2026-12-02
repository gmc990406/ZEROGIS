"""ZEROGIS history persistence regressions (no user project data is modified)."""
import concurrent.futures
from contextlib import closing
import importlib.util
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
TARGET = Path(os.environ.get("ZG_HISTORY_MODULE", ROOT / "server/project_history.py"))
spec = importlib.util.spec_from_file_location("project_history_tested", TARGET)
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)


def source(n):
    return f"C:\\TestProjects\\林权工程{n}\\林权工程{n}.zgis"


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="zg-history-", dir=os.environ.get("ZERO_OUTPUT_DIR") or None)
        self.addCleanup(self.tmp.cleanup)
        self.old = h.STORE_DIR
        h.STORE_DIR = Path(self.tmp.name) / "db"
        self.addCleanup(setattr,h,"STORE_DIR",self.old)

    def visit(self,n,user="admin"):
        return h.update(user,{"action":"visit","path":source(n),"name":f"林权工程{n}","saved":"2026-11-12T08:00:00Z"})

    def test_restart_open_and_ten_recent(self):
        for n in range(13):self.visit(n)
        snap=h.get("admin")
        self.assertEqual(len(snap["recent"]),10)
        self.assertEqual([x["name"] for x in snap["recent"]],[f"林权工程{n}" for n in range(12,2,-1)])
        self.assertFalse(snap["can_import_legacy"])
        assert (h.STORE_DIR/h.DB_NAME).is_file()
        # Re-open a new SQLite connection, simulating a fresh process startup.
        self.assertEqual(h.get("admin")["recent"],snap["recent"])
        with closing(sqlite3.connect(h.STORE_DIR/h.DB_NAME)) as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM history").fetchone()[0],10)

    def test_pin_unpin_and_keep_fixed_forever(self):
        for n in range(16):
            self.visit(n)
            if n%2==0:
                h.update("admin",{"action":"pin","path":source(n)})
        old=h.get("admin")
        self.assertEqual(len(old["pinned"]),8)
        self.assertEqual(len(old["recent"]),8)
        for n in range(16,30):self.visit(n)
        now=h.get("admin")
        self.assertEqual(len(now["pinned"]),8)
        self.assertEqual(len(now["recent"]),10)
        h.update("admin",{"action":"unpin","path":source(0)})
        self.assertEqual(len(h.get("admin")["pinned"]),7)
        self.assertEqual(h.get("admin")["recent"][0]["path"],source(0))
        h.update("admin",{"action":"clear_recent"})
        self.assertEqual(len(h.get("admin")["recent"]),0)
        self.assertEqual(len(h.get("admin")["pinned"]),7)

    def test_users_isolated_path_casefold_dedup_and_removal(self):
        self.visit(1,"admin");self.visit(1,"tester")
        self.assertEqual(len(h.get("tester")["recent"]),1)
        a=h.update("admin",{"action":"visit","path":source(1).upper(),"name":"UPPER"})
        self.assertEqual(len(a["recent"]),1)
        self.assertEqual(a["recent"][0]["name"],"UPPER")
        h.update("admin",{"action":"remove","path":source(1)})
        self.assertFalse(h.get("admin")["recent"])
        self.assertEqual(len(h.get("tester")["recent"]),1)

    def test_legacy_import_once_and_no_resurrection(self):
        first=h.get("admin")
        self.assertTrue(first["can_import_legacy"])
        old=[{"name":f"历史{n}","path":source(n),"pinned":n==0} for n in range(13)]
        result=h.update("admin",{"action":"import_legacy","items":old})
        self.assertEqual(len(result["pinned"]),1)
        self.assertEqual(len(result["recent"]),10)
        h.update("admin",{"action":"remove","path":source(0)})
        h.update("admin",{"action":"clear_recent"})
        second=h.update("admin",{"action":"import_legacy","items":old})
        self.assertFalse(second["pinned"])
        self.assertFalse(second["recent"])

    def test_deny_unsafe_and_sensitive_fields_not_persisted(self):
        for path in ("relative.zgis",r"\\server\share\project.zgis",r"C:\abc\file.geojson","",None):
            with self.assertRaises(h.HistoryError):
                h.update("admin",{"action":"visit","path":path})
        h.update("admin",{"action":"visit","path":source(1),"name":"工程1",
                          "password":"SECRET_NEVER_WRITE_2026","secret":"sensitive"})
        content=(h.STORE_DIR/h.DB_NAME).read_bytes()
        self.assertNotIn(b"SECRET_NEVER_WRITE_2026",content)
        with self.assertRaises(h.HistoryError):
            h.update("admin",{"action":"pin","path":source(100)})

    def test_concurrent_visits(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(self.visit,range(31)))
        self.assertEqual(len(h.get("admin")["recent"]),10)
        self.assertEqual(h.get("admin")["recent"][0]["name"],"林权工程30")

    def test_real_subprocess_restart(self):
        # Independent Python interpreter reading the exact saved file on disk.
        self.visit(4)
        env={**os.environ,"LOCALAPPDATA":self.tmp.name}
        # Reuse the same database directory using the production's deterministic convention.
        expected=Path(self.tmp.name)/"ZEROGIS"/"ProjectHistory"
        expected.mkdir(parents=True,exist_ok=True)
        import shutil
        shutil.copy2(h.STORE_DIR/h.DB_NAME,expected/h.DB_NAME)
        script="import sys;sys.path.insert(0,sys.argv[1]);import project_history; assert len(project_history.get('admin')['recent'])==1;print('SEPARATE_PROCESS_RESTART_PASS')"
        run=subprocess.run([sys.executable,"-B","-c",script,str(TARGET.parent)],
                           env=env,capture_output=True,text=True,timeout=35)
        self.assertEqual(run.returncode,0,run.stderr)
        self.assertIn("SEPARATE_PROCESS_RESTART_PASS",run.stdout)

if __name__=="__main__":
    unittest.main(verbosity=2)
