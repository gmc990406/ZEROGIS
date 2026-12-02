"""Ribbon v2.6 UI architecture contracts — no extra GIS state, correct overflow & theme."""
from pathlib import Path
import json,re,unittest

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"web"
SLUGS=("map","administration","analysis","quality","cartography","editor","view")

class RibbonVisualSystemTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.app=(WEB/"app.js").read_text(encoding="utf8")
  cls.ui=(WEB/"ribbon-reference.js").read_text(encoding="utf8")
  cls.css=(WEB/"ribbon-reference.css").read_text(encoding="utf8")
  cls.manifests=[
   json.loads((WEB/"extensions"/("gis.ref-"+s)/"manifest.json").read_text(encoding="utf8"))
   for s in SLUGS
  ]

 def test_functional_inventory_unchanged(self):
  self.assertEqual(sum(len(m["ribbon"]) for m in self.manifests),162)
  self.assertEqual(sum(len(m["commands"]) for m in self.manifests),297)
  editor=next(m for m in self.manifests if m["id"]=="gis.ref-editor")
  self.assertEqual([r["command"] for r in editor["ribbon"] if r["group"]=="编辑会话"],["gis.ref-editor.g1-a1","gis.ref-editor.g1-a2","gis.ref-editor.g1-a3","gis.ref-editor.g1-undo","gis.ref-editor.g1-redo"])
  for m in self.manifests:
   for entry in m["ribbon"]:
    self.assertIn(entry["command"],{c["id"] for c in m["commands"]})
    self.assertIn(entry["status"],("ready","limited","placeholder","menu"))

 def test_navigation_overflow_preserves_group_sequence(self):
  self.assertIn('id="gw-ribbon-group-track"',self.app)
  self.assertIn('renderRibbonItems(tab,title,items)',self.app)
  self.assertIn('id="gw-ribbon-more"',self.app)
  self.assertIn('let used=0,visible=0,overflow=false;',self.app)
  self.assertIn('if(!overflow&&used+width<=available+1)',self.app)
  self.assertIn('const hidden=[...document.querySelectorAll("#gw-ribbon-group-track>.ribbon-group[hidden]")]',self.ui)
  self.assertIn('document.createElement("details")',self.ui)
  self.assertIn('menuButton(child.label,child.target||child.command,child.status,child.command)',self.ui)

 def test_keyboard_navigation_and_focus_visibility(self):
  self.assertIn('"ArrowRight","ArrowLeft","Home","End"',self.app)
  self.assertIn('preserveTabFocus',self.app)
  self.assertIn('aria-expanded',self.app)
  self.assertIn('aria-label',self.app)
  self.assertIn(':focus-visible',self.css)
  self.assertIn('e.key==="Escape"',self.ui)
  self.assertIn('e.key==="ArrowDown"',self.ui)
  self.assertIn('e.key==="ArrowUp"',self.ui)

 def test_semantic_icons_in_reference(self):
  allc=[c for m in self.manifests for c in m["commands"]]
  self.assertEqual(len([c for c in allc if c["icon"]=="box"]),0)
  icons={c["icon"] for c in allc}
  self.assertGreaterEqual(len(icons),30)
  self.assertTrue({"filter","scissors","chart-column","network","map-pinned"}.issubset(icons))
  for name in ("filter","scissors","chart-column","network","move","circle-dot"):
   self.assertTrue((name+":") in self.app or ('"'+name+'":') in self.app)

 def test_compact_placeholder_status_not_misleading(self):
  self.assertIn('status==="placeholder"?"待"',self.app)
  self.assertIn("待移植",self.ui)
  self.assertIn('data-gw-ref-status',self.app)
  self.assertIn('window.GWExtensions.install(manifest,handlers)',self.ui)
  self.assertNotIn('setInterval(',self.ui)
  self.assertNotIn('python_code\\\\ztgeo_desktop',self.ui)

 def test_scoped_theme_tokens_and_reduced_motion(self):
  self.assertIn(':root[data-gw-theme="light"]',self.css)
  self.assertIn(':root[data-gw-theme="dark"]',self.css)
  self.assertIn('prefers-reduced-motion:reduce',self.css)
  self.assertIn('--ribbon:158px',self.css)
  self.assertIn('.gw-ref-ribbon .ribbon-action.is-featured',self.css)
  self.assertNotIn('animation:',self.css)

 def test_fallback_map_still_webgl(self):
  html=(WEB/"index.html").read_text(encoding="utf8")
  self.assertIn('/ribbon-reference.js',html)
  self.assertIn('/ribbon-reference.css',html)
  self.assertNotIn('vendor/leaflet.js',html)
  self.assertIn('window.GWUI?.bind?.',self.app)
  self.assertIn('window.GWInteraction?.refresh()',self.app)

if __name__=="__main__":unittest.main()
