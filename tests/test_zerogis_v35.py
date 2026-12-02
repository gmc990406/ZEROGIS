"""ZEROGIS v3.5: titlebar layout and removed map-empty card."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
def read(s):return (ROOT/s).read_text(encoding="utf-8-sig")
class TitlebarV35Contract(unittest.TestCase):
 def test_three_stable_regions(self):
  html=read("web/index.html")
  header=html.split('<header class="titlebar">',1)[1].split('</header>',1)[0]
  for name in ('zg-title-left','zg-title-center','zg-title-actions'):
   self.assertEqual(header.count('class="'+name+'"'),1)
  self.assertLess(header.index('class="zg-title-left"'),header.index('class="zg-title-center"'))
  self.assertLess(header.index('class="zg-title-center"'),header.index('class="zg-title-actions"'))
  for name in ('top-file','global-search-trigger','gw-theme-switch','account-menu-btn','zg-win-min','zg-win-max','zg-win-close'):
   self.assertEqual(header.count('id="'+name+'"'),1)
 def test_fixed_center_and_symmetric_padding(self):
  css=read("web/zerogis-window.css")
  self.assertIn('grid-template-columns:minmax(0,1fr) minmax(170px,252px) minmax(0,1fr)',css)
  self.assertIn('height:52px!important',css)
  self.assertIn('padding:6px 12px!important',css)
  self.assertIn('.zg-title-center .global-search',css)
  self.assertIn('margin:0!important',css)
 def test_window_buttons_are_identical(self):
  css=read("web/zerogis-window.css")
  self.assertIn('#zg-window-controls>button',css)
  for prop in ['flex:0 0 40px!important','width:40px!important','min-width:40px!important','max-width:40px!important','height:40px!important','min-height:40px!important','max-height:40px!important']:
   self.assertIn(prop,css)
  self.assertIn('@media(max-width:1120px)',css)
 def test_blank_map_welcome_card_gone_without_broken_references(self):
  html=read("web/index.html");js=read("web/app.js");css=read("web/zerogis-window.css")
  self.assertIn('<div class="map-view" id="map"></div>',html)
  self.assertIn('<div id="map-empty" hidden aria-hidden="true"></div>',html)
  self.assertNotIn("地图画布已就绪",html)
  self.assertNotIn('id="load-demo-empty"',html)
  self.assertNotIn('$("load-demo-empty").onclick',js)
  self.assertIn('#map-empty{display:none!important;pointer-events:none!important}',css)
  self.assertIn('$("top-file").onclick',js)
 def test_native_buttons_and_theme_unchanged(self):
  cs=read("desktop/MainWindow.xaml.cs")
  for action in ('"minimize"','"toggle-maximize"','"close"'):
   self.assertIn(action,cs)
  self.assertIn('loginThemeSwitch.addEventListener("change"',read("web/ui-governance-v13.js"))
if __name__=="__main__":
 unittest.main()
