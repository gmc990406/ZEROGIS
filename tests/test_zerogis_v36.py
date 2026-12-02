"""ZEROGIS v3.6 login-to-splash and theme Blinds transition contract."""
from pathlib import Path
import re
import unittest

ROOT=Path(__file__).resolve().parents[1]
def read(name):return (ROOT/name).read_text(encoding="utf-8-sig")

class BlindsTransitionV36(unittest.TestCase):
 def test_demo_remains_untouched_and_effect_is_actual_scale(self):
  demo=read("docs/WPF登录到主页切换动画演示.html")
  self.assertIn(".ov-blinds{display:flex;flex-direction:column}",demo)
  self.assertIn("@keyframes kf-blind{from{transform:scaleY(1)}to{transform:scaleY(0)}}",demo)
  css=read("web/zerogis-entrance.css")
  self.assertIn(".zg-entrance-blinds,.zg-theme-blinds{",css)
  self.assertIn('const BAND_COUNT=8,STAGGER_MS=50,STRIP_DURATION_MS=420',read('web/zerogis-entrance.js'))
  self.assertIn('ctx.fillRect(0,y,w,height)',read('web/zerogis-entrance.js'))
  self.assertIn('elapsed-i*STAGGER_MS',read('web/zerogis-entrance.js'))
  self.assertIn('p*p*(3-2*p)',read('web/zerogis-entrance.js'))
 def test_startup_opening_blinds_do_not_modify_real_controls(self):
  js=read("web/zerogis-entrance.js")
  app=read("web/app.js")
  self.assertIn('createBlinds("zg-entrance-blinds")',js)
  self.assertIn("for(let i=0;i<BAND_COUNT;i++)",js)
  self.assertIn('root.classList.add("is-playing")',js)
  self.assertIn('root.classList.add("zg-blinds-opening")',js)
  self.assertIn('root.classList.add("zg-blinds-done")',js)
  self.assertIn('ZGEntrance?.play()',app)
  self.assertIn('zgAwaitNativeWorkspaceReady()',app)
  self.assertNotIn('id="zg-entrance-skip"',read("web/index.html"))
  self.assertIn("introFinished=true",js)
 def test_theme_animation_shared_and_synchronous(self):
  gov=read("web/ui-governance-v13.js")
  js=read("web/zerogis-entrance.js")
  self.assertIn("window.ZGBlinds=Object.freeze",js)
  self.assertIn('palette(context,oldTheme)',js)
  self.assertIn('runBlinds(overlay,colors',js)
  self.assertIn("const previous=choice",gov)
  self.assertIn("window.ZGBlinds.switchTheme(previous,value,commit)",gov)
  self.assertIn("else commit()",gov)
  self.assertIn("applyTheme()",gov)
  self.assertIn('localStorage.setItem("gw.ui.theme.v13",choice)',gov)
  self.assertIn('loginThemeSwitch.addEventListener("change"',gov)
  self.assertIn('themeSwitch.addEventListener("change"',gov)
 def test_rapid_toggle_and_reduce_motion_cleanup(self):
  js=read("web/zerogis-entrance.js")
  css=read("web/zerogis-entrance.css")
  self.assertIn("themeSequence",js)
  self.assertIn("themeStop?.()",js)
  self.assertIn("token===themeSequence",js)
  self.assertIn("removeThemeBlinds()",js)
  self.assertIn('prefers-reduced-motion: reduce',js)
  self.assertIn("@media(prefers-reduced-motion:reduce)",css)
  self.assertIn(".zg-entrance-blinds,.zg-theme-blinds{display:none!important",css)
 def test_ribbon_map_and_plugin_loading_preserved(self):
  html=read("web/index.html")
  app=read("web/app.js")
  ext=read("web/extensions-loader.js")
  self.assertIn('class="titlebar"',html)
  self.assertIn('id="ribbon-tabs"',html)
  self.assertIn('id="map"',html)
  self.assertIn('id="zg-entrance-plugin-count"',html)
  self.assertIn("GWExtensionLoader?.ready",app)
  self.assertIn('state.loaded++',ext)
if __name__=="__main__":unittest.main()
