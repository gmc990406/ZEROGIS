"""ZEROGIS v3.6.1: single Canvas2D Blinds prevent persistent WebView2 scanlines."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
def read(p):return (ROOT/p).read_text(encoding="utf-8-sig")
class CanvasBlindsRegression(unittest.TestCase):
 def test_eight_slats_drawn_to_one_canvas_not_eight_gpu_layers(self):
  js=read("web/zerogis-entrance.js")
  self.assertIn('document.createElement("canvas")',js)
  self.assertIn("const BAND_COUNT=8,STAGGER_MS=50,STRIP_DURATION_MS=420",js)
  self.assertIn("for(let i=0;i<BAND_COUNT;i++)",js)
  self.assertIn('canvas.getContext("2d",{alpha:true})',js)
  self.assertIn("ctx.fillRect(",js)
  self.assertIn("elapsed-i*STAGGER_MS",js)
  self.assertIn("p*p*(3-2*p)",js)
  self.assertNotIn('document.createElement("i")',js)
 def test_no_persistent_transform_borders_or_containment(self):
  css=read("web/zerogis-entrance.css")
  part=css.split("/* v3.6.1 Blinds:",1)[1]
  self.assertIn(".zg-entrance-blinds,.zg-theme-blinds{",part)
  self.assertIn("display:block",part)
  self.assertIn("border:0",part)
  self.assertNotIn("border-bottom",part)
  self.assertNotIn("will-change:transform",part)
  self.assertNotIn("contain:layout paint",part)
 def test_animated_canvas_released_after_finish_or_switch(self):
  js=read("web/zerogis-entrance.js")
  self.assertIn("requestAnimationFrame(frame)",js)
  self.assertIn("cancelAnimationFrame(raf)",js)
  self.assertIn("clearTimeout(backup)",js)
  self.assertIn("themeStop?.();themeStop=null",js)
  self.assertIn("themeBlinds?.remove();themeBlinds=null",js)
  self.assertIn("token===themeSequence&&themeBlinds===overlay",js)
  self.assertIn("get active(){return Boolean(themeBlinds?.isConnected);}",js)
 def test_login_blinds_release_before_plugin_startup_finishes(self):
  js=read("web/zerogis-entrance.js")
  self.assertIn('startupBlinds=createBlinds("zg-entrance-blinds")',js)
  self.assertIn("startupStop=runBlinds(startupBlinds,",js)
  self.assertIn("startupBlinds?.remove();startupBlinds=null",js)
  self.assertIn("introFinished=true",js)
  self.assertIn("syncPlugins(window.GWExtensionLoader?.progress",js)
  self.assertNotIn("zg-entrance-skip",read("web/index.html"))
 def test_themes_geometry_and_gis_core_preserved(self):
  gov=read("web/ui-governance-v13.js")
  app=read("web/app.js")
  self.assertIn("window.ZGBlinds.switchTheme(previous,value,commit)",gov)
  self.assertIn('localStorage.setItem("gw.ui.theme.v13",choice)',gov)
  self.assertIn("GWExtensionLoader?.ready",app)
  self.assertIn("await zgAwaitNativeWorkspaceReady()",app)
  self.assertIn('id="ribbon-tabs"',read("web/index.html"))
if __name__=="__main__":unittest.main()
