"""Regression contracts for coalesced Canvas commits and native/daylight wait windows."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
def code(rel):return (ROOT/rel).read_text(encoding="utf-8-sig")

class TestStreamCoalescingAndWaitTheme(unittest.TestCase):
 def test_source_read_is_separate_from_canvas_commit(self):
  codeview=code("web/viewport-v08.js")
  for part in ("COALESCE_DELAY=125","COMMIT_PAUSE=90","function scheduleCommit(ctx,",
               "function mergedPacket(ctx,maxSize)","packet.tile!==first.tile",
               "window.GeoWorkspace.appendStreamBatch(batch.layer,batch.features,batch.tile)",
               "ctx.queuedFeatures=Math.max(0,ctx.queuedFeatures-features.length)",
               "canvasRedraws:","canvasPaintMs:","slowCanvasPaints:"):
   self.assertIn(part,codeview)
  self.assertIn("MAX_RENDER_BACKLOG=1536",codeview)
  self.assertIn("if(ctx.drawTimer!==null){clearTimeout(ctx.drawTimer)",codeview)
 def test_per_layer_canvas_isolation_and_real_metrics(self):
  app=code("web/app.js")
  self.assertIn("if(!l._gwStreamCanvases)",app)
  self.assertIn("options.renderer=l._gwRendererOverride||streamCanvas(l,0)",app)
  self.assertIn("const lanes=layer.sourceCount>=50000?3:1",app)
  self.assertIn("l._gwCanvasPaint",app)
  self.assertNotIn("S.map._gwStreamCanvas",app)
 def test_web_wait_modes_are_distinct(self):
  day=code("web/theme-day.css");night=code("web/theme-night.css")
  for tag in (".gw-wait-backdrop",".gw-wait-window",".gw-wait-title",
              ".gw-wait-step",".gw-spinner",".gw-meter","#gw-wait-percent"):
   self.assertIn(tag,day)
   self.assertIn(tag,night)
  self.assertIn("background:#fff!important",day)
  self.assertIn("background:#17293D!important",night)
 def test_accessible_wait_progress_and_first_frame(self):
  system=code("web/ui-system.js")
  self.assertIn('aria-valuenow="0"',system)
  self.assertIn('setAttribute("aria-valuenow",String(p))',system)
  self.assertIn("requestAnimationFrame(()=>",system)
  self.assertIn("const fallback=setTimeout(",system)
  self.assertIn("clearTimeout(fallback)",system)
  self.assertIn(".gw-spinner{animation:none!important}",code("web/design-system.css"))
 def test_wpf_startup_cover_and_titlebar_follow_theme(self):
  xaml=code("desktop/MainWindow.xaml")
  cs=code("desktop/MainWindow.xaml.cs")
  ui=code("web/ui-governance-v13.js")
  self.assertIn('LoadingCover" Background="#F4F8FB"',xaml)
  self.assertIn("ApplyTitlebarTheme",cs)
  self.assertIn("WebMessageReceived",cs)
  self.assertIn('kind.GetString() != "gw-theme"',cs)
  self.assertIn('postMessage?.({type:"gw-theme",value:effective()})',ui)

if __name__=="__main__":unittest.main()
