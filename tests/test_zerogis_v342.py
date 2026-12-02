"""ZEROGIS 3.4.2: do not expose resized login; real plugin load progress."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
def read(p):return (ROOT/p).read_text(encoding="utf-8-sig")

class ZgV342Login(unittest.TestCase):
 def test_no_skip_button_or_escape_fast_forward(self):
  html=read("web/index.html")
  js=read("web/zerogis-entrance.js")
  self.assertNotIn('id="zg-entrance-skip"',html)
  self.assertNotIn('id="zg-entrance-skip"',js)
  self.assertNotIn('e.key==="Escape"',js)
  self.assertIn('id="zg-entrance-plugin-count"',html)
  self.assertIn('id="zg-entrance-progress"',html)
 def test_splash_precedes_native_maximize_and_login_is_hidden(self):
  app=read("web/app.js")
  flow=app.split("async function showApp(",1)[1].split('$("login-form").addEventListener',1)[0]
  self.assertLess(flow.index("window.ZGEntrance?.play()"),flow.index("await zgAwaitNativeWorkspaceReady()"))
  self.assertLess(flow.index('$("login-screen").hidden=true'),flow.index("await zgAwaitNativeWorkspaceReady()"))
  self.assertLess(flow.index('await zgAwaitNativeWorkspaceReady()'),flow.index('$("app-shell").hidden=false'))
  self.assertLess(flow.index("window.GWExtensionLoader?.ready"),flow.index('$("app-shell").hidden=false'))
  self.assertLess(flow.index('$("app-shell").hidden=false'),flow.index("await window.ZGEntrance?.ready()"))
  self.assertIn("showLogin()",flow)
  self.assertIn("window.ZGEntrance?.cancel()",app)
 def test_real_plugin_registry_progress_without_fake_percent(self):
  loader=read("web/extensions-loader.js")
  screen=read("web/zerogis-entrance.js")
  self.assertIn('"/extensions/registry.json"',loader)
  self.assertIn('"zg:plugin-progress"',loader)
  self.assertIn('state.loaded++',loader)
  self.assertIn('window.GWExtensions.plugins.some',loader)
  self.assertLess(loader.index('window.GWExtensions.plugins.some'),loader.index('state.loaded++'))
  self.assertIn('state.status="error"',loader)
  self.assertIn("get ready(){return readyPromise;}",loader)
  self.assertIn('loaded+" / "+total+" 已注册"',screen)
  self.assertIn('document.addEventListener("zg:plugin-progress"',screen)
  self.assertIn("readyForWorkspace",screen)
  self.assertIn("introFinished",screen)
 def test_startup_waits_for_runtime_and_real_map_before_unlock(self):
  app=read("web/app.js")
  flow=app.split("async function showApp(",1)[1].split('$("login-form").addEventListener',1)[0]
  self.assertLess(flow.index("shell.inert=true"),flow.index('$("app-shell").hidden=false'))
  self.assertLess(flow.index("Promise.all([preparing,frame])"),flow.index("await window.ZGEntrance?.ready()"))
  self.assertLess(flow.index("await window.ZGEntrance?.ready()"),flow.index("shell.inert=false"))
  self.assertIn('map.once("load",loaded)',app)
  self.assertIn('fetch("/api/startup/status"',app)
 def test_native_dpi_independent_maximize_confirmation(self):
  cs=read("desktop/MainWindow.xaml.cs")
  self.assertIn("GetWindowRect",cs)
  self.assertIn("MonitorFromWindow",cs)
  self.assertIn("GetMonitorInfo",cs)
  self.assertIn("NativeWindowCoversMonitor()",cs)
  self.assertNotIn("ActualWidth >= work.Width - 32",cs)
  self.assertIn('zg-workspace-ready',cs)
  self.assertIn('UpdateWindowCornerRegion();',cs)
 def test_animation_is_not_fake_plugin_loading(self):
  css=read("web/zerogis-entrance.css")
  self.assertIn(".zg-entrance-progress span",css)
  self.assertNotIn("animation:zg-progress",css)
  self.assertIn("background:var(--enter-line)",css)

if __name__=="__main__":
 unittest.main()
