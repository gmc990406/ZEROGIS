"""Governance of the two explicit palettes, map autonomy and local dataset labels."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
def source(name):return (ROOT/name).read_text(encoding="utf-8-sig")

class ThemeAndMapContract(unittest.TestCase):
 def test_two_approved_theme_files(self):
  page=source("web/index.html")
  controller=source("web/ui-governance-v13.js")
  day=source("web/theme-day.css")
  night=source("web/theme-night.css")
  common=source("web/ui-governance-v13.css")
  self.assertIn('href="/theme-day.css"',page)
  self.assertIn('href="/theme-night.css"',page)
  self.assertEqual(page.count('<option value="light">'),2)  # shared login + workspace selector
  self.assertEqual(page.count('<option value="dark">'),2)  # shared login + workspace selector
  self.assertNotIn('<option value="system">',page)
  self.assertIn('const themes=new Set(["light","dark"])',controller)
  self.assertIn('新增主题需先补充',controller)
  self.assertNotIn('data-gw-theme="light"',common)
  self.assertIn('data-gw-theme="light"',day)
  self.assertIn('data-gw-theme="dark"',night)
  for token in ("--day-accent","--day-text","--day-sidebar","--day-selected","--day-danger"):
   self.assertIn(token,day)

 def test_opened_local_sources_not_fake_workspace(self):
  page=source("web/index.html")
  app=source("web/app.js")
  self.assertNotIn("权籍空间工作区",page)
  self.assertNotIn("PROJECT EXPLORER",page)
  self.assertNotIn('<div class="dock-foot">',page)
  self.assertIn('id="gw-source-caption"',page)
  self.assertNotIn('class="tree-project"',page)
  self.assertIn('id="layer-count"',page)
  self.assertIn("updateSourceCaption",app)

 def test_map_batch_unlimited_and_does_not_rebuild_attr_table(self):
  view=source("web/viewport-v08.js")
  app=source("web/app.js")
  self.assertNotIn("BASE_MAX_FEATURES",view)
  self.assertNotIn("250000",view)
  self.assertNotIn("ctx.maxFeatures",view)
  self.assertNotIn("job.depth<6",view)
  self.assertNotIn("window.GeoWorkspace?.refresh?.()",view)
  self.assertIn("window.GeoWorkspace?.updateStreamStatus?.()",view)
  self.assertIn("const resized=now.size.x!==last.size.x",view)
  self.assertIn("unlimitedBatches:true",view)
  self.assertIn("updateStreamStatus()",app)

 def test_openfilegdb_uses_verified_sql_dialect(self):
  stream=source("server/gdal_stream.py")
  self.assertIn('"OGRSQL","-sql"',stream)
  self.assertNotIn('"SQLITE","-sql"',stream)
  self.assertIn("已阻止属性表错页",stream)

if __name__=="__main__":unittest.main()
