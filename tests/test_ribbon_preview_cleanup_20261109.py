"""Regression tests for Ribbon inward selection border and GIS preview cleanup."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
def read(rel):return (ROOT/rel).read_text(encoding="utf-8-sig")

class RibbonAndGISCleanupTests(unittest.TestCase):
 def test_ribbon_selection_has_all_four_inner_edges(self):
  css=read("web/ribbon-reference.css")
  self.assertIn("#ribbon-content.gw-ref-ribbon .ribbon-action:is(.gw-tool-active,.gw-command-active)",css)
  block=css.split("/* Selected/pressed Ribbon buttons:")[1]
  self.assertIn("outline:none!important",block)
  self.assertIn("inset 0 0 0 1px var(--gw-rb-accent)",block)
  self.assertIn("border:1px solid var(--gw-rb-accent)!important",block)
  self.assertIn(".ribbon-action:focus-visible",block)
 def test_svg_uses_reliable_display_visibility(self):
  src=read("web/gis-live-preview.js")
  self.assertIn('svg.style.display="none"',src)
  self.assertIn('svg.style.display=""',src)
  self.assertNotIn("svg.hidden=true",src)
  self.assertNotIn("svg.hidden=false",src)
  self.assertIn('get visible(){return Boolean(mode&&svg&&svg.style.display!=="none");}',src)
  self.assertIn('rect?.setAttribute("width","0")',src)
  self.assertIn('poly?.setAttribute("points","")',src)
  self.assertIn("dots?.replaceChildren()",src)
 def test_draw_finish_does_not_rearm_on_move(self):
  src=read("web/draw-preview-v13.js")
  self.assertIn("awaitNextClick=true",src)
  self.assertIn("if(!kind||!latlng||awaitNextClick)return;",src)
  self.assertIn("if(awaitNextClick){awaitNextClick=false;cursor=null;}",src)
  self.assertIn("window.GWLivePreview?.clear()",src)
 def test_measure_results_do_not_leave_transient_webgl_shapes(self):
  ui=read("web/ui-system.js")
  app=read("web/app.js")
  self.assertNotIn('const poly=L.polygon(drawpts',ui)
  self.assertNotIn('S.measureLine=L.polyline',app)
  self.assertIn('api("/api/gis-v2/measure"',ui)
  self.assertIn('measurementMessage(result,"area")',ui)
  self.assertIn('measurementMessage(result,"distance")',ui)
  self.assertNotIn('估算面积',ui)
  self.assertNotIn('估算距离',app)
  self.assertIn('drawpts=[];window.GWLivePreview?.clear()',ui)
  self.assertIn('window.GWLivePreview?.attach(map)',app)
 def test_marker_and_mode_reset_clear_previous_results(self):
  ui=read("web/ui-system.js")
  self.assertIn("function clearToolArtifacts()",ui)
  self.assertIn("for(const marker of markers.splice(0))",ui)
  self.assertIn("clearToolArtifacts();markerPreviewArmed=true",ui)
  self.assertIn("markerPreviewArmed=false;window.GWLivePreview?.clear();",ui)
  self.assertIn('mode==="area"&&drawpts.length>=3',ui)
  self.assertIn('mode==="selectpolygon"&&polygonSelect.length',ui)
 def test_authoritative_tool_lifecycle_remains(self):
  src=read("web/interaction-v05.js")
  self.assertIn("window.GWDrawPreview?.cancel()",src)
  self.assertIn("window.GWSystem?.setMode?.(cm,{silent})",src)
  self.assertIn("if(activeTool!==",src)
if __name__=="__main__":unittest.main()
