from pathlib import Path
from collections import Counter
import json,re,unittest
ROOT=Path(__file__).resolve().parents[1];WEB=ROOT/"web"
class MapRibbonScreenshotTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.manifest=json.loads((WEB/"extensions"/"gis.ref-map"/"manifest.json").read_text(encoding="utf8"))
  cls.app=(WEB/"app.js").read_text(encoding="utf8")
  cls.css=(WEB/"ribbon-reference.css").read_text(encoding="utf8")
  m=re.search(r"const mapReferenceColumns=(\{[\s\S]*?\});",cls.app)
  assert m,"Missing screenshot layout"
  cls.columns=json.loads(m.group(1))
 def test_eight_groups_order(self):
  names=["剪贴板","文档","图层","地图导航","选择","测量","工具","样式"]
  self.assertEqual(list(self.columns),names)
  self.assertEqual(list(dict.fromkeys(x["group"] for x in self.manifest["ribbon"])),names)
 def test_all_reference_buttons_positioned_once(self):
  actual=[x for columns in self.columns.values() for group in columns for x in group]
  expected=[x["command"].split(".")[-1] for x in self.manifest["ribbon"]]
  self.assertEqual(len(actual),38)
  self.assertEqual(Counter(actual),Counter(expected))
 def test_subitems_remain_registered(self):
  ids={x["id"] for x in self.manifest["commands"]}
  for x in self.manifest["ribbon"]:
   self.assertIn(x["command"],ids)
   for child in x.get("children",[]):self.assertIn(child["command"],ids)
 def test_single_line_full_width_labels(self):
  css=self.css.split("/* v2.7.1: screenshot parity")[1]
  for token in ["white-space:nowrap","text-overflow:clip","width:max-content","max-width:none","min-width:max-content"]:
   self.assertIn(token,css)
 def test_map_responsive_group_overflow_without_scrollbar(self):
  self.assertIn('if(gwHybridTabs.has(currentRibbonTab))',self.app)
  self.assertIn('groups.forEach((group,i)=>{group.hidden=i>=visible;});',self.app)
  self.assertIn('flex-wrap:nowrap',self.css)
  self.assertIn('gw-ribbon-more:not([hidden])',self.css)
 def test_idle_style_uniform_and_active_preserved(self):
  self.assertIn('.ribbon-action.is-featured:not(.gw-tool-active):not(.gw-command-active)',self.css)
  self.assertIn('background:transparent;border-color:transparent',self.css)
  self.assertIn('.ribbon-action.gw-tool-active',self.css)
 def test_other_pages_stay_original(self):
  self.assertIn('"地图":mapReferenceColumns',self.app)
  self.assertIn('if(!["地图","分析","质检","制图","编辑","视图"].includes(tab))document.documentElement.style.removeProperty("--ribbon")',self.app)
 def test_map_dropdown_caret_bottom_center(self):
  self.assertIn('.ribbon-action.is-featured[data-gw-ref-menu]>.gw-ribbon-chevron',self.css)
  self.assertIn('left:50%;right:auto;top:auto;bottom:5px',self.css)
  self.assertIn('border-top:4px solid var(--gw-rb-muted)',self.css)
  self.assertIn('pointer-events:none',self.css)
 def test_major_size_and_alignment_contract(self):
  # Shared by all six tabs. Menu and non-menu buttons share their padding.
  css=self.css.split("/* v3.1 Scheme B:")[1]
  self.assertIn('#ribbon-content.gw-screenshot-ribbon.gw-hybrid .gw-map-col.gw-map-major{',css)
  self.assertIn('flex:0 0 54px',css)
  self.assertIn('width:54px;min-width:54px;max-width:54px',css)
  self.assertIn('height:88px;min-height:88px;max-height:88px',css)
  self.assertIn('padding:15px 2px 9px',css)
  self.assertIn('gap:7px;text-align:center',css)
  self.assertIn('text-overflow:clip;line-height:15px;font-size:10px',css)
  self.assertIn('[data-gw-ref-menu]',css)
  self.assertIn('padding-bottom:9px',css)
 def test_scheme_b_dynamic_single_band_and_menu_preservation(self):
  self.assertIn('function gwHybridGetStates(track)',self.app)
  self.assertIn('function gwHybridFit(track,states,rows,available)',self.app)
  self.assertIn('function gwHybridApply()',self.app)
  self.assertIn('gwHybridApply();',self.app)
  self.assertNotIn('const fallback of [4,5]',self.app)
  self.assertIn('majors-result.major<=Math.floor(majors/3)',self.app)
  self.assertIn('content.dataset.gwHybridRows="3"',self.app)
  self.assertIn('label&&(()=>{const range=document.createRange()',self.app)
  self.assertIn('state.items.replaceChildren(frag)',self.app)
  self.assertIn('button.classList.remove("is-featured")',self.app)
  self.assertIn('content.dataset.gwHybridOverflow=',self.app)
  self.assertIn('flex-wrap:nowrap',self.css.split('/* v3.1 Scheme B:')[1])
  self.assertIn('padding-right:15px',self.css)
 def test_frameless_login_then_workspace_maximized(self):
  xaml=(ROOT/"desktop"/"MainWindow.xaml").read_text(encoding="utf8")
  self.assertIn('WindowStyle="None"',xaml)
  self.assertIn('WindowState="Normal"',xaml)
  self.assertIn('LoginCloseButton',xaml)
  cs=(ROOT/"desktop"/"MainWindow.xaml.cs").read_text(encoding="utf8")
  self.assertIn('WindowState = WindowState.Maximized;',cs)
  self.assertIn('WindowStyle = WindowStyle.None;',cs)
  self.assertIn('WindowChrome.SetWindowChrome(this',cs)
  self.assertIn('case "toggle-maximize"',cs)
  self.assertIn('case "close"',cs)
if __name__=="__main__":unittest.main()
