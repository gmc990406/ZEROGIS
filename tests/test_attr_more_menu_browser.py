"""Real headless Chromium/Edge CDP end-to-end test for Attribute Table 'More' menu features."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
RELEASE_SERVER = ROOT / "release" / "server"
if str(RELEASE_SERVER) not in sys.path:
    sys.path.insert(0, str(RELEASE_SERVER))

import gdal_bridge
import gis_core_client as core
import local_files
import main as srv
from tests.test_attr_more_menu_features import _make_gpkg


def _find_browser():
    for candidate in (
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    ):
        if candidate.is_file():
            return candidate
    return None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class AttributeMoreMenuBrowserTests(unittest.TestCase):
    def test_all_more_menu_features_in_real_browser(self):
        browser = _find_browser()
        if browser is None:
            self.skipTest("Microsoft Edge / Google Chrome not installed")
        if not gdal_bridge.available() or not core.EDIT_CORE_EXE.is_file():
            self.skipTest("Bundled GDAL/EditCore runtime required")

        tmp = Path(tempfile.mkdtemp(prefix="gw-attr-e2e-", dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
        export_dir = local_files.WORKSPACE.resolve() / f"__test_e2e_{uuid.uuid4().hex[:8]}"
        export_dir.mkdir(parents=True, exist_ok=True)
        gpkg = _make_gpkg(tmp / "e2e_multi.gpkg", parcels_count=235)
        edit_gpkg = _make_gpkg(tmp / "e2e_edit.gpkg", parcels_count=40)
        profile_dir = tmp / "browser-profile"
        profile_dir.mkdir(parents=True, exist_ok=True)

        server = srv.DiagnosticHTTPServer(("127.0.0.1", 0), srv.App)
        port = server.server_address[1]
        orig_port = srv.PORT
        srv.PORT = port
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        thread.start()

        cdp_port = _free_port()
        proc = subprocess.Popen(
            [
                str(browser),
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={profile_dir}",
                "--window-size=1440,920",
                "about:blank",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            env = os.environ.copy()
            env["ZG_ATTR_MORE_BROWSER_CFG"] = json.dumps({
                "origin": f"http://127.0.0.1:{port}",
                "cdpPort": cdp_port,
                "username": srv.USER,
                "password": srv.PASSWORD,
                "gpkg": str(gpkg),
                "editGpkg": str(edit_gpkg),
                "exportDir": str(export_dir),
            })
            run = subprocess.run(
                ["node", str(ROOT / "tests" / "test_attr_more_menu_browser.cjs")],
                cwd=str(ROOT),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=180,
            )
            self.assertEqual(run.returncode, 0, f"STDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}")
            self.assertIn("BROWSER_ATTR_MORE_E2E_OK", run.stdout)
        finally:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            for stream in (proc.stdout, proc.stderr):
                if stream:
                    try:
                        stream.close()
                    except OSError:
                        pass
            srv.PORT = orig_port
            server.shutdown()
            server.server_close()
            for w in (*core.WORKERS, *core.CONTROL_WORKERS, *core.INDEX_WORKERS):
                w.kill()
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(export_dir, ignore_errors=True)

    def test_stale_index_autoloads_more_menu_modules_in_real_browser(self):
        browser = _find_browser()
        if browser is None:
            self.skipTest("Microsoft Edge / Google Chrome not installed")

        import re
        stale_html = re.sub(
            r'<link[^>]*gw-table-tools\.css[^>]*>|<script[^>]*gw-table-(?:relations|tools|column-tools)\.js[^>]*></script>',
            "",
            (srv.WEB / "index.html").read_text(encoding="utf-8"),
        ).encode("utf-8")

        class StaleIndexApp(srv.App):
            def do_GET(self):
                if self.path.split("?")[0] in ("/", "/index.html"):
                    self._headers(200, "text/html; charset=utf-8", len(stale_html))
                    self.wfile.write(stale_html)
                    return
                super().do_GET()

        tmp = Path(tempfile.mkdtemp(prefix="gw-stale-idx-", dir=os.environ.get("ZERO_TEMP_DIR") or tempfile.gettempdir()))
        profile_dir = tmp / "profile"
        profile_dir.mkdir(parents=True, exist_ok=True)
        server = srv.DiagnosticHTTPServer(("127.0.0.1", 0), StaleIndexApp)
        port = server.server_address[1]
        orig_port = srv.PORT
        srv.PORT = port
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True).start()
        cdp_port = _free_port()
        proc = subprocess.Popen(
            [
                str(browser),
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={profile_dir}",
                "about:blank",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        probe_js = r'''
const assert = require("node:assert/strict");
const pause = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  let tab;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch("http://127.0.0.1:" + process.argv[1] + "/json/list")).json();
      tab = list.find(t => t.type === "page");
      if (tab) break;
    } catch {}
    await pause(100);
  }
  assert(tab?.webSocketDebuggerUrl, "Missing CDP tab");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const call = (m, p = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const fn = e => {
      const d = JSON.parse(e.data);
      if (d.id !== id) return;
      ws.removeEventListener("message", fn);
      if (d.error) rej(Error(d.error.message)); else res(d.result);
    };
    ws.addEventListener("message", fn);
    ws.send(JSON.stringify({ id, method: m, params: p }));
  });
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Page.navigate", { url: process.argv[2] + "/" });
  let state = null;
  for (let i = 0; i < 80; i++) {
    const r = await call("Runtime.evaluate", {
      returnByValue: true,
      expression: `JSON.stringify({
        rel: !!window.GWTableRelations,
        tools: !!window.GWTableTools,
        reg: window.GWB3TableMenu?.registered?.() || [],
        css: !!document.querySelector('link[href*="gw-table-tools.css"]')
      })`
    });
    state = JSON.parse(r.result?.value || "{}");
    if (state.rel && state.tools && state.css && state.reg.includes("find_replace") && state.reg.includes("select_related")) break;
    await pause(150);
  }
  assert(state?.rel, "Expected auto-loaded GWTableRelations");
  assert(state?.tools, "Expected auto-loaded GWTableTools");
  assert(state?.css, "Expected auto-loaded gw-table-tools.css");
  for (const id of ["add_join", "select_related", "associated_data", "find_replace", "goto_row", "print_table", "export_table", "export_selected"]) {
    assert(state.reg.includes(id), "Missing auto-bound action: " + id);
  }
  ws.close();
})();
'''
        try:
            run = subprocess.run(
                ["node", "-e", probe_js, str(cdp_port), f"http://127.0.0.1:{port}"],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=45,
            )
            self.assertEqual(run.returncode, 0, f"STDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}")
        finally:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            for stream in (proc.stdout, proc.stderr):
                if stream:
                    try:
                        stream.close()
                    except OSError:
                        pass
            srv.PORT = orig_port
            server.shutdown()
            server.server_close()
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
