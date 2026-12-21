"""GeoWorkspace Extension Platform: architecture and bundled manifest contracts."""
from asset_contract import unversion_assets
from pathlib import Path
import json
import unittest

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"web"

class ExtensionArchitectureTests(unittest.TestCase):
    def test_host_load_order(self):
        page=unversion_assets((WEB/"index.html").read_text(encoding="utf-8"))
        self.assertTrue(page.index('src="/gw-extensions.js"') <
                        page.index('src="/app.js"') <
                        page.index('src="/extensions-loader.js"'))
        self.assertNotIn('src="/vendor/leaflet.js"',page)

    def test_bundled_manifest_and_trusted_catalog(self):
        registry=json.loads((WEB/"extensions"/"registry.json").read_text(encoding="utf-8"))
        self.assertEqual(registry["apiVersion"],1)
        self.assertEqual(registry["bundled"],[
            *[f"/extensions/gis.ref-{slug}/plugin.js" for slug in
              ("map","analysis","quality","cartography","editor","view")],
            "/extensions/gis.layer-overview/plugin.js",
        ])
        manifest=json.loads((WEB/"extensions"/"gis.layer-overview"/"manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["id"],"gis.layer-overview")
        self.assertEqual(manifest["apiVersion"],1)
        self.assertIn("ui.ribbon",manifest["capabilities"])
        self.assertIn("ui.commands",manifest["capabilities"])
        self.assertTrue(all(c["id"].startswith(manifest["id"]+".") for c in manifest["commands"]))
        self.assertTrue(all(r["command"] in {c["id"] for c in manifest["commands"]} for r in manifest["ribbon"]))

    def test_core_command_routing_preserves_authoritative_tool_state(self):
        app=(WEB/"app.js").read_text(encoding="utf-8")
        self.assertIn("GWExtensions?.registerCore(config",app)
        self.assertIn("GWExtensions?.execute(c)",app)
        self.assertIn("GWInteraction?.dispatch(c)",app)
        self.assertIn("GWExtensions?.layout?.()",app)
        self.assertIn("gw:extensions-changed",app)
        self.assertIn("openExtensionManager()",app)
        self.assertIn("GWUI?.bind?.",app)

    def test_no_external_plugin_execution_or_separate_diagnostics(self):
        loader=(WEB/"extensions-loader.js").read_text(encoding="utf-8")
        self.assertIn('"/extensions/registry.json"',loader)
        self.assertIn("manifest.json",loader)
        self.assertIn("gw:extensions-changed",loader)
        self.assertIn('GWDiagnostics?.emit("web.ui"',loader)
        host=(WEB/"gw-extensions.js").read_text(encoding="utf-8")
        self.assertIn('["ui.commands","ui.ribbon","gis.readonly"]',host)
        self.assertIn("gw.extensions.disabled.v1",host)
        self.assertNotIn("eval(",host)
        self.assertNotIn("new Function(",host)
        self.assertNotIn("setInterval(",host)

    def test_gis_native_dependency_is_still_independent(self):
        gateway=(ROOT/"server"/"gis_core_client.py").read_text(encoding="utf-8")
        self.assertIn('ROOT/"third_party"/"gdal"',gateway)
        self.assertNotIn("import ztgeo_desktop",gateway)
        self.assertIn("ZOOM8_EXE",gateway)

if __name__=="__main__":
    unittest.main()
