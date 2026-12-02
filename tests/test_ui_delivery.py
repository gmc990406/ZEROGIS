"""Pre-release contracts: no UI thread stalls, full theme partitions, accessible recovery."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
def read(path):return (ROOT/path).read_text(encoding="utf-8-sig")

class TestUIDelivery(unittest.TestCase):
 def test_map_resident_tiles_and_render_backpressure(self):
  view=read("web/viewport-v08.js")
  app=read("web/app.js")
  for marker in ("MAX_RENDER_BACKLOG=1536","evictDistantTiles(ctx,box)",
                 "ctx.queuedFeatures<MAX_RENDER_BACKLOG",
                 "ctx.paintMsPerFeature","ctx.queuedFeatures=Math.max(0,ctx.queuedFeatures-features.length)",
                 "isInputPending","ctx.packets.push({layer,tile,features","renderBackpressure"):
   self.assertIn(marker,view)
  self.assertIn("_gwTileGroups",app)
  self.assertIn("_gwTileFeatures",app)
  self.assertIn("group.addLayer(bucket)",app)
  self.assertIn("layer._gwCovered?.delete(tile)",view)
  self.assertNotIn("ctx.maxFeatures",view)
  self.assertIn("updateStreamStatus()",app)
 def test_activity_controls_and_failure_recovery(self):
  view=read("web/viewport-v08.js")
  css=read("web/ui-governance-v13.css")
  for marker in ("togglePaused","retryFailed","gw-map-stream-hud",
                 'aria-label="暂停地图后台读取"','ctx.failedTiles.clear()'):
   self.assertIn(marker,view)
  for marker in (".gw-map-stream-hud","gw-stream-pulse",
                 "prefers-reduced-motion:reduce"):
   self.assertIn(marker,css)
 def test_daylight_has_owned_separators(self):
  day=read("web/theme-day.css")
  for marker in ("--day-divider:#C7D6E5","--day-grip:#DCE6F1",
                 ".resize-handle",".ribbon-group",
                 ".document-tabs .doc-tab",".dynamic-results-dock",
                 ".status-divider",".title-separator"):
   self.assertIn(marker,day)
  self.assertIn("var(--day-divider)!important",day)
  self.assertIn(".result-resize-grip",day)
 def test_animation_is_accessible_and_not_layout_heavy(self):
  css=read("web/ui-governance-v13.css")
  for marker in ("--gw-motion-fast:120ms","--gw-motion-normal:190ms",
                 "gw-dialog-enter","gw-popover-enter","prefers-reduced-motion:reduce"):
   self.assertIn(marker,css)
  section=css.split("/* GeoWorkspace Pro: motion system",1)[1]
  self.assertNotIn("transition:width",section)
  self.assertNotIn("transition:height",section)
  self.assertNotIn("transition:top",section)
  self.assertNotIn("transition:left",section)
 def test_copy_layer_does_not_deep_clone_gdb(self):
  code=read("web/workstation-v02.js")
  block=code.split("function clone(l){",1)[1].split("function remove(l){",1)[0]
  self.assertNotIn("JSON.stringify(l)",block)
  self.assertIn("features:l.stream?[]:l.features.slice()",block)
  self.assertIn("if(copy.stream)window.GWViewport?.schedule?.()",block)
  self.assertIn("lastIdlePoll>=10000",code)
 def test_layer_events_reconcile_source_and_numeric_ids(self):
  app=read("web/app.js");context=read("web/workstation-v02.js")
  self.assertIn('if(l.stream)window.GWViewport?.schedule?.()',app)
  self.assertIn('String(x.id)===tr.dataset.feature',app)
  self.assertIn('String(x.id)===e.target.closest("tr").dataset.feature',context)
  self.assertNotIn("权籍空间工作区",read("web/index.html"))

if __name__=="__main__":unittest.main()
