"""GEP v2.5: python_code Ribbon structural copy of *presentation metadata*.
This regression intentionally never reads python_code at runtime.
"""
from asset_contract import unversion_assets
from pathlib import Path
import json,re,unittest
from collections import Counter

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"web"
SLUGS=("map","administration","analysis","quality","cartography","editor","view")
TABS=("地图","系统管理","分析","质检","制图","编辑","视图")
GROUPS={
 "地图":("剪贴板","文档","图层","地图导航","选择","测量","工具","样式"),
 "系统管理":("系统管理",),
 "分析":("提取分析","叠加分析","邻近分析","空间统计","栅格分析","密度与分布","包络分析","分析前处理"),
 "质检":("质检任务","几何质量","面域完整","线网连通","空间关系","结果报告"),
 "制图":("布局","页面","地图框","地图整饰","内容元素","排版","系列制图","输出"),
 "编辑":("编辑会话","选择","要素编辑","几何编辑","移动变换","捕捉"),
 "视图":("面板",)
}
class RibbonCatalogTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.m=[json.loads((WEB/"extensions"/f"gis.ref-{slug}"/"manifest.json").read_text(encoding="utf8")) for slug in SLUGS]
 def test_reference_tabs_and_group_order(self):
  self.assertEqual(len(self.m),7)
  for m,page in zip(self.m,TABS):
   self.assertEqual({x["tab"] for x in m["ribbon"]},{page})
   group_names=list(dict.fromkeys(x["group"] for x in m["ribbon"]))
   self.assertEqual(group_names,list(GROUPS[page]))
 def test_complete_reference_inventory_counts(self):
  self.assertEqual(sum(len(x["commands"]) for x in self.m),297)
  self.assertEqual(sum(len(x["ribbon"]) for x in self.m),162)
  editor=next(m for m in self.m if m["id"]=="gis.ref-editor")
  self.assertEqual([r["command"] for r in editor["ribbon"] if r["group"]=="编辑会话"],["gis.ref-editor.g1-a1","gis.ref-editor.g1-a2","gis.ref-editor.g1-a3","gis.ref-editor.g1-undo","gis.ref-editor.g1-redo"])
  for m in self.m:
   self.assertLessEqual(len(m["commands"]),128)
   self.assertLessEqual(len(m["ribbon"]),128)
 def test_map_manifest_summary_matches_commands(self):
  manifest=next(m for m in self.m if m["id"]=="gis.ref-map")
  summary=manifest["summary"]
  statuses=Counter(command["status"] for command in manifest["commands"])
  top_level=len(manifest["ribbon"])
  children=sum(len(entry.get("children",[])) for entry in manifest["ribbon"])
  self.assertEqual((38,17,55),(top_level,children,len(manifest["commands"])))
  self.assertEqual(summary["mainButtons"],top_level)
  self.assertEqual(summary["subItems"],children)
  self.assertEqual(summary["commandCount"],len(manifest["commands"]))
  self.assertEqual(summary["real"],statuses["ready"])
  self.assertEqual(summary["limited"],statuses["limited"])
  self.assertEqual(summary["placeholder"],statuses["placeholder"])
  self.assertEqual(summary["menus"],statuses["menu"])
 def test_command_namespace_collision_and_dropdown_children(self):
  seen=set()
  for m in self.m:
   own={x["id"] for x in m["commands"]}
   self.assertEqual(len(own),len(m["commands"]))
   self.assertTrue(all(x.startswith(m["id"]+".") for x in own))
   self.assertFalse(seen.intersection(own))
   seen.update(own)
   for entry in m["ribbon"]:
    self.assertIn(entry["command"],own)
    self.assertIn(entry["status"],("ready","limited","menu","placeholder"))
    self.assertTrue(entry["source"].startswith("src/"))
    for child in entry.get("children",[]):
     self.assertIn(child["command"],own)
     self.assertIn(child["status"],("ready","limited","placeholder"))
 def test_placeholders_are_not_connected_to_fake_gis_algorithms(self):
  for tab,m in zip(TABS,self.m):
   if tab in ("分析","质检","制图","系统管理"):
    connected=[(x["id"],x["target"],x["status"]) for x in m["commands"] if x.get("target")]
    allowed=[("gis.ref-quality.g1-a1","quality","limited")] if tab=="质检" else []
    self.assertEqual(connected,allowed,
     "Only the B06 bounded read-only sample quality checker may be connected")
   for item in m["commands"]:
    if item["status"]=="placeholder":self.assertIsNone(item["target"])
  self.assertGreater(sum(sum(x["status"]=="placeholder" for x in m["commands"]) for m in self.m),180)
 def test_explicit_compatible_commands_and_tool_state(self):
  map_manifest=self.m[0]
  def button_in(group,title):
   return next(c for c in map_manifest["commands"] if c["category"]==group and c["title"]==title)
  self.assertEqual(button_in("地图导航","平移")["target"],"navpan")
  self.assertEqual(button_in("地图导航","识别")["target"],"identify")
  self.assertEqual(button_in("地图导航","全图")["target"],"fit")
  for command,target in (("gis.ref-map.g4-a3","prevview"),("gis.ref-map.g4-a6","nextview"),
                         ("gis.ref-map.g4-a10","setscale"),
                         ("gis.ref-map.g4-a13.item1","bookmarkAdd"),
                         ("gis.ref-map.g4-a13.item2","bookmarkManage")):
   item=next(c for c in map_manifest["commands"] if c["id"]==command)
   self.assertEqual((item["target"],item["status"]),(target,"limited"))
  app=(WEB/"app.js").read_text(encoding="utf8")
  self.assertIn('const config={"地图":[]}',app)
  governance=(WEB/"ui-governance-v13.js").read_text(encoding="utf8")
  interaction=(WEB/"interaction-v05.js").read_text(encoding="utf8")
  self.assertNotIn('selectcircle:"圆形选择"',governance)
  self.assertNotIn('selectcircle:"selectcircle"',interaction)
  self.assertNotIn('"圆形选择","selectcircle","选择"',app)
  self.assertIn('window.GWUI?.bind?.(',app)
  self.assertIn('renderRibbonItems(tab,title,items)',app)
  self.assertIn('data-gw-ref-menu',app)
  self.assertIn('gw-ref-ribbon',app)
 def test_reference_is_bundled_local_no_external_code(self):
  index=unversion_assets((WEB/"index.html").read_text(encoding="utf8"))
  self.assertTrue(index.index('src="/app.js"')<index.index('src="/ribbon-reference.js"')<index.index('src="/extensions-loader.js"'))
  self.assertIn('href="/ribbon-reference.css"',index)
  code=(WEB/"ribbon-reference.js").read_text(encoding="utf8")
  self.assertNotIn('python_code\\\\ztgeo_desktop',code)
  self.assertNotIn("eval(",code)
  self.assertIn("GWExtensions.install",code)
  self.assertIn("待移植",code)
 def test_reference_view_is_dynamic_adaptation(self):
  self.assertEqual(len(self.m[-1]["ribbon"]),6)
  self.assertTrue(all(c["status"]=="placeholder" and c["target"] is None for c in self.m[-1]["commands"]))
  self.assertEqual(self.m[-1]["ribbon"][0]["group"],"面板")

if __name__=="__main__":unittest.main()
