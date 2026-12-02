"""v3.4.1 regression contract: no intermediate small window before GIS desktop."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
def read(s):return (ROOT/s).read_text(encoding="utf-8-sig")
class LoginWindowTransition(unittest.TestCase):
 def test_region_reset_before_maximize_and_no_intermediate_size(self):
  cs=read("desktop/MainWindow.xaml.cs")
  part=cs.split("private void ApplyWorkspaceMode(bool authenticated)",1)[1].split("private async Task ConfirmWorkspaceMaximizedAsync",1)[0]
  branch=part.split("if (authenticated)",1)[1].split("else",1)[0]
  self.assertLess(branch.index("UpdateWindowCornerRegion();"),branch.index("WindowState = WindowState.Maximized;"))
  self.assertNotIn("\n            Width =",branch)
  self.assertNotIn("\n            Height =",branch)
  self.assertIn("ConfirmWorkspaceMaximizedAsync(transition)",branch)
  self.assertIn('SetWindowRgn(hwnd, IntPtr.Zero, true)',cs)
 def test_native_ack_after_render_and_dimensions(self):
  cs=read("desktop/MainWindow.xaml.cs")
  method=cs.split("private async Task ConfirmWorkspaceMaximizedAsync",1)[1].split("private void SyncWebChromeState",1)[0]
  self.assertIn("DispatcherPriority.Render",method)
  self.assertIn("NativeWindowCoversMonitor()",method)
  self.assertIn("GetMonitorInfo",cs)
  self.assertIn("GetWindowRect",cs)
  self.assertIn("!_loginRegionActive",method)
  self.assertIn('zg-workspace-ready',method)
  self.assertIn('zg-workspace-error',method)
 def test_frontend_waits_ack_before_reveal_and_animation(self):
  js=read("web/app.js")
  block=js.split("async function showApp(",1)[1].split('$("login-form").addEventListener',1)[0]
  self.assertLess(block.index("await zgAwaitNativeWorkspaceReady()"),block.index('$("app-shell").hidden=false'))
  self.assertLess(block.index("window.ZGEntrance?.play()"),block.index("await zgAwaitNativeWorkspaceReady()"))
  self.assertLess(block.index('$("login-screen").hidden=true'),block.index("await zgAwaitNativeWorkspaceReady()"))
  self.assertEqual(js.count('zgSendWindowState(true);'),1)
  self.assertIn("host.addEventListener",js)
  self.assertIn("zg-workspace-ready",js)
  self.assertIn("zg-workspace-error",js)
 def test_still_has_auth_return_and_user_window_controls(self):
  js=read("web/app.js")
  cs=read("desktop/MainWindow.xaml.cs")
  self.assertIn("zgSendWindowState(false)",js)
  for k in ("minimize","toggle-maximize","close"):
   self.assertIn(k,cs)
  self.assertIn("WindowState = WindowState.Normal;",cs)
if __name__=="__main__":unittest.main()
