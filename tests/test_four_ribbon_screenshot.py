"""v3.0: four screenshot-aligned ribbons."""
from pathlib import Path
import json,re,unittest
from collections import Counter
ROOT=Path(__file__).resolve().parents[1];WEB=ROOT/"web"
PAGES={
 "质检":("quality","qualityReferenceColumns",("质检任务","几何质量","面域完整","线网连通","空间关系","结果报告"),21),
 "制图":("cartography","cartographyReferenceColumns",("布局","页面","地图框","地图整饰","内容元素","排版","系列制图","输出"),28),
 "编辑":("editor","editorReferenceColumns",("编辑会话","选择","要素编辑","几何编辑","移动变换","捕捉"),25),
 "视图":("view","viewReferenceColumns",("面板",),6)}
class FourRibbonScreenshotTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.app=(WEB/"app.js").read_text(encoding="utf8");cls.css=(WEB/"ribbon-reference.css").read_text(encoding="utf8")
  cls.data={}
  for tab,(slug,const,groups,count) in PAGES.items():
   m=json.loads((WEB/"extensions"/f"gis.ref-{slug}"/"manifest.json").read_text(encoding="utf8"))
   found=re.search(r"const "+const+r"=(\{[^;]+\});",cls.app);assert found,"missing "+tab
   cls.data[tab]=(m,json.loads(found.group(1)))
 def test_groups_and_registered_buttons(self):
  for tab,(_,_,groups,count) in PAGES.items():
   m,layout=self.data[tab];self.assertEqual(tuple(layout),groups)
   self.assertEqual(tuple(dict.fromkeys(x["group"] for x in m["ribbon"])),groups)
   keys=[k for cols in layout.values() for c in cols for k in c]
   if tab=="编辑":keys+=["g2-a5","g6-a1"]
   self.assertEqual(len(keys),count)
   self.assertEqual(Counter(keys),Counter(x["command"].split(".")[-1] for x in m["ribbon"]))
 def test_view_exact_six_placeholders(self):
  m,_=self.data["视图"]
  self.assertEqual([x["title"] for x in m["commands"]],["项目","内容管理","目录","工具箱","目录视图","Python 终端"])
  self.assertTrue(all(x["status"]=="placeholder" and x["target"] is None for x in m["commands"]))
 def test_editor_choice_and_snap_inert(self):
  m,_=self.data["编辑"]
  for x in ("function editorSelectionControls","function editorSnappingControls","data-editor-combine","选择图层...","捕捉尚未接入","尚未接入"):
   self.assertIn(x,self.app)
  snap=self.app.split("function editorSnappingControls",1)[1].split("function ",1)[0]
  self.assertIn("disabled",snap)
  self.assertNotIn("disabled checked",snap)
  self.assertTrue(all(x["target"] is None for x in m["commands"]))
  self.assertEqual(sum(x["status"]=="limited" for x in m["commands"]),19)
  self.assertEqual(sum(x["status"]=="placeholder" for x in m["commands"]),6)
  editor=(WEB/"editor-workspace-v1.js").read_text(encoding="utf-8")
  self.assertIn('window.GWInteraction?.registerTool?.(id',editor)
  self.assertIn('operation:"transform"',editor)
  self.assertIn('window.GWSystem.blocking("正在保存编辑"',editor)
 def test_child_menus_preserved(self):
  for tab in ("质检","制图"):
   m,_=self.data[tab];commands={c["id"] for c in m["commands"]}
   self.assertTrue(any(item["children"] for item in m["ribbon"]))
   for item in m["ribbon"]:
    self.assertIn(item["command"],commands)
    for child in item["children"]:self.assertIn(child["command"],commands)
 def test_shared_css_no_scroll(self):
  for cls in ("gw-quality-screenshot","gw-cartography-screenshot","gw-editor-screenshot","gw-view-screenshot"):
   self.assertIn(cls,self.css);self.assertIn(cls,self.app)
  self.assertIn("gw-screenshot-ribbon",self.app)
  self.assertIn("flex-wrap:wrap",self.css)
  self.assertIn("left:50%;right:auto;top:auto;bottom:5px",self.css)
 def test_new_icons_have_non_fallback_paths(self):
  m,_=self.data["视图"];paths=self.app.split("const paths={",1)[1].split("};",1)[0]
  for x in m["ribbon"]:
   icon=x["icon"]
   self.assertTrue(('"'+icon+'":') in paths or (icon+':') in paths,icon)
if __name__=="__main__":unittest.main()
