"""Regression contract for screenshot-layout Analysis Ribbon v2.9."""
from pathlib import Path
from collections import Counter
import json,re,unittest

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"web"

class AnalysisRibbonScreenshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest=json.loads((WEB/"extensions/gis.ref-analysis/manifest.json").read_text(encoding="utf-8"))
        cls.registry=json.loads((WEB/"extensions/registry.json").read_text(encoding="utf-8"))
        cls.app=(WEB/"app.js").read_text(encoding="utf-8")
        cls.css=(WEB/"ribbon-reference.css").read_text(encoding="utf-8")
        m=re.search(r'const analysisReferenceColumns=(\{[^;]+\});',cls.app)
        assert m, "Analysis screenshot layout missing"
        cls.columns=json.loads(m.group(1))
    def test_page_groups_exact_order(self):
        expected=("提取分析","叠加分析","邻近分析","空间统计",
                  "栅格分析","密度与分布","包络分析","分析前处理")
        self.assertEqual(tuple(self.columns),expected)
        self.assertEqual(tuple(dict.fromkeys(x["group"] for x in self.manifest["ribbon"])),expected)
    def test_39_buttons_each_once_exact_column_order(self):
        expected={
          "提取分析":[["g1-a1"],["g1-a2"],["g1-a3","g1-a4","g1-a5"]],
          "叠加分析":[["g2-a1"],["g2-a2"],["g2-a3","g2-a4","g2-a5"],["g2-a6","g2-a7","g2-a8"]],
          "邻近分析":[["g3-a1"],["g3-a2"],["g3-a3","g3-a4","g3-a5"]],
          "空间统计":[["g4-a1"],["g4-a2"],["g4-a3"],["g4-a4","g4-a5","g4-a6"]],
          "栅格分析":[["g5-a1"],["g5-a2","g5-a3","g5-a4"],["g5-a5","g5-a6","g5-a7"]],
          "密度与分布":[["g6-a1"],["g6-a2","g6-a3","g6-a4"]],
          "包络分析":[["g7-a1"]],
          "分析前处理":[["g8-a1","g8-a2","g8-a3"]]
        }
        self.assertEqual(self.columns,expected)
        actual=[key for cols in self.columns.values() for col in cols for key in col]
        expected_ids=[x["command"].split(".")[-1] for x in self.manifest["ribbon"]]
        self.assertEqual(Counter(actual),Counter(expected_ids))
        self.assertEqual(len(actual),39)
    def test_removed_ribbons_not_in_registry_or_core_layout(self):
        self.assertNotIn("/extensions/gis.ref-administration/plugin.js",self.registry["bundled"])
        self.assertIn('const config={"地图":[]}',self.app)
        self.assertNotIn('config["开始"].push',self.app)
        self.assertIn('ribbon("地图");wire();',self.app)
    def test_all_placeholders_preserve_menu_and_do_not_execute_algorithms(self):
        commands={x["id"]:x for x in self.manifest["commands"]}
        self.assertEqual(len(self.manifest["ribbon"]),39)
        self.assertEqual(sum(bool(x["children"]) for x in self.manifest["ribbon"]),8)
        for x in self.manifest["ribbon"]:
            self.assertIsNone(commands[x["command"]]["target"])
            for child in x["children"]:
                self.assertIn(child["command"],commands)
                self.assertIsNone(commands[child["command"]]["target"])
    def test_shared_screenshot_css_without_new_theme_or_scroll(self):
        self.assertIn('gw-screenshot-ribbon',self.app)
        self.assertIn('gw-analysis-screenshot',self.app)
        self.assertIn('#ribbon-content.gw-screenshot-ribbon #gw-ribbon-more',self.css)
        self.assertIn('flex-wrap:wrap',self.css)
        self.assertIn('white-space:nowrap',self.css)
        self.assertIn('left:50%;right:auto;top:auto;bottom:5px',self.css)
        self.assertIn('if(gwHybridTabs.has(currentRibbonTab))',self.app)
        self.assertIn('gw-ribbon-more:not([hidden])',self.css)
if __name__=="__main__":unittest.main()
