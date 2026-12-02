"""ZEROGIS continuous map interaction previews: regression contract."""
from asset_contract import unversion_assets
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
def src(rel): return (ROOT/rel).read_text(encoding="utf-8-sig")

class LiveGISPreviewTests(unittest.TestCase):
 def test_scripts_load_before_consumers_and_styles_present(self):
  html=unversion_assets(src("web/index.html"))
  self.assertIn('href="/gis-live-preview.css"',html)
  self.assertTrue(html.index('src="/maplibre-native.js"')<html.index('src="/gis-live-preview.js"')<
                  html.index('src="/draw-preview-v13.js"')<html.index('src="/app.js"')<
                  html.index('src="/ui-system.js"'))
  css=src("web/gis-live-preview.css")
  for text in ("pointer-events:none","#map > .gw-live-preview",".gw-live-box",".gw-live-fill"):
   self.assertIn(text,css)

 def test_box_drag_is_pointer_driven_and_not_maplibre_style_churn(self):
  code=src("web/ui-system.js")
  for text in ('"pointerdown"','"pointermove"','"pointerup"','"pointercancel"',
               'const current=fromPointer(e);',
               'window.GWLivePreview?.showBox(dragStart,current)',
               'map.raw.unproject([e.clientX-r.left,e.clientY-r.top])',
               'const combineMode=selectionCombine(event)',
                'setSelected(matches,{combine:combineMode})',
               'rectangleSelectionShape(bounds)',
               'crs:"EPSG:3857"',
               'map.fitBounds(bounds.pad(.02),{maxZoom:19})',
               'map.setZoom(Math.max(1,map.getZoom()-2))'):
   self.assertIn(text,code)
  self.assertNotIn("L.rectangle(",code)
  self.assertNotIn("map.removeLayer(rubber)",code)

 def test_related_map_tools_share_overlay_and_clear_on_mode_change(self):
  code=src("web/ui-system.js")
  self.assertIn('new Set(["boxin","boxout","selectbox","select","selectcircle"])',code)
  for text in ('showPath("selectpolygon",polygonSelect,e.latlng)',
               'showPath(mode==="area"?"area":"distance",drawpts,e.latlng)',
               'showPath("point",[],e.latlng)',
               'runMeasurement({inputSchema:"geojson.geometry/2d",crs:"EPSG:4326"',
               'window.GWLivePreview?.clear()'):
   self.assertIn(text,code)
  self.assertIn('cancelPointerPreview();drawpts=[];polygonSelect=[];',code)
  self.assertIn('window.addEventListener("blur",clearDrag)',code)
  app=src("web/app.js")
  self.assertNotIn('showPath("distance",[S.measureStart],e.latlng)',app)
  self.assertIn('window.GWLivePreview?.attach(map)',app)
  draw=src("web/draw-preview-v13.js")
  self.assertIn('window.GWLivePreview?.showPath(kind,points(),cursor)',draw)
  self.assertNotIn(".setLatLngs(",draw)

 def test_select_tool_does_not_clear_drag_selection_on_click(self):
  system=src("web/ui-system.js")
  self.assertIn('wasBoxGesture:()=>performance.now()<suppressClickUntil',system)
  self.assertIn('suppressClickUntil=performance.now()+120',system)
  self.assertIn('window.GWSystem?.wasBoxGesture?.()',src("web/app.js"))
  self.assertIn('window.GWSystem?.wasBoxGesture?.()',src("web/maplibre-native.js"))

 def test_preview_updates_are_bounded_to_one_animation_frame(self):
  code=src("web/gis-live-preview.js")
  self.assertIn('if(!mode||!svg||raf)return;',code)
  self.assertIn('raf=requestAnimationFrame(',code)
  self.assertIn('showPath(type,fixed=[]',code)
  self.assertIn('while(dots.children.length<count)',code)
  self.assertNotIn('addSource(',code)
  self.assertNotIn('setData(',code)
  self.assertNotIn('removeLayer(',code)

if __name__=="__main__":unittest.main()
