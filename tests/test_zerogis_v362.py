"""ZEROGIS v3.6.2 native Windows maximization / taskbar-safe work area contract."""
from pathlib import Path
import re,unittest
ROOT=Path(__file__).resolve().parents[1]
def src(p):return (ROOT/p).read_text(encoding="utf-8-sig")
def work_limits(monitor,work):
 mx,my,mw,mh=monitor; wx,wy,ww,wh=work
 return (wx-mx,wy-my,ww,wh)
class WindowWorkAreaTests(unittest.TestCase):
 def test_monitor_api_and_native_getminmaxinfo_hook(self):
  cs=src("desktop/MainWindow.xaml.cs")
  for phrase in ["private const int WmGetMinMaxInfo = 0x0024;",
      "private struct NativeMinMaxInfo",
      "source.AddHook(HandleNativeWindowMessage)",
      "Marshal.PtrToStructure<NativeMinMaxInfo>(lParam)",
      "Marshal.StructureToPtr(limits, lParam, false)",
      "handled = true"]:
   self.assertIn(phrase,cs)
 def test_workarea_instead_of_screen_extent(self):
  cs=src("desktop/MainWindow.xaml.cs")
  self.assertIn("limits.MaxSize.X = info.Work.Width",cs)
  self.assertIn("limits.MaxSize.Y = info.Work.Height",cs)
  self.assertNotIn("limits.MaxSize.X = info.Monitor.Width",cs)
  self.assertNotIn("limits.MaxSize.Y = info.Monitor.Height",cs)
  self.assertEqual(work_limits((0,0,1920,1080),(0,0,1920,1040)),(0,0,1920,1040))
 def test_nonbottom_taskbar_and_second_monitor_offsets(self):
  cs=src("desktop/MainWindow.xaml.cs")
  self.assertIn("limits.MaxPosition.X = info.Work.Left - info.Monitor.Left",cs)
  self.assertIn("limits.MaxPosition.Y = info.Work.Top - info.Monitor.Top",cs)
  self.assertEqual(work_limits((0,0,1920,1080),(0,40,1920,1040)),(0,40,1920,1040))
  self.assertEqual(work_limits((-1920,0,1920,1080),(-1880,0,1880,1080)),(40,0,1880,1080))
  self.assertEqual(work_limits((1920,-100,2560,1440),(1920,-100,2515,1440)),(0,0,2515,1440))
 def test_maximize_ack_checks_both_vertical_edges(self):
  cs=src("desktop/MainWindow.xaml.cs")
  self.assertIn("Math.Abs(rectangle.Top - info.Work.Top) <= tolerance",cs)
  self.assertIn("Math.Abs(rectangle.Bottom - info.Work.Bottom) <= tolerance",cs)
  self.assertIn("Math.Abs(rectangle.Left - info.Work.Left) <= tolerance",cs)
  self.assertIn("Math.Abs(rectangle.Right - info.Work.Right) <= tolerance",cs)
  self.assertNotIn("rectangle.Height >= info.Work.Height - 40",cs)
 def test_native_login_layout_and_web_ribbon_preserved(self):
  cs=src("desktop/MainWindow.xaml.cs")
  xaml=src("desktop/MainWindow.xaml")
  web=src("web/index.html")
  self.assertIn("Width = 990;",cs)
  self.assertIn("Height = 640;",cs)
  self.assertIn("WindowState = WindowState.Maximized;",cs)
  self.assertIn("ResizeMode = ResizeMode.CanResize;",cs)
  self.assertIn('WindowStyle="None"',xaml)
  self.assertIn('id="ribbon-tabs"',web)
  self.assertIn('id="map"',web)
if __name__=="__main__":unittest.main()
