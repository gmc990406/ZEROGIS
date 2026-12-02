const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const manifest = JSON.parse(fs.readFileSync("web/extensions/gis.ref-map/manifest.json", "utf8"));
const plugin = fs.readFileSync("web/extensions/gis.ref-map/plugin.js", "utf8");
const ribbonSource = fs.readFileSync("web/ribbon-reference.js", "utf8");
const calls = [];
let installed = null;
const context = {
  window: {
    GWReferenceRibbon: {
      install(value, handlers) { installed = { value, handlers }; }
    },
    GWSystem: {
      openRasterPreset(mode, command) { calls.push({ mode, command }); },
      openXYToPoints(command) { calls.push({ mode: "xy", command }); }
    }
  },
  fetch: async () => ({ ok: true, json: async () => manifest })
};

async function main() {
  vm.runInNewContext(plugin, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(installed, "map reference plugin installs its manifest");
  for (const [command, mode] of [
    ["gis.ref-map.g3-a1.item1", "imagery"],
    ["gis.ref-map.g3-a1.item2", "dem"]
  ]) {
    assert.equal(typeof installed.handlers[command], "function");
    installed.handlers[command]({ toast() { assert.fail("available raster service should not toast an error"); } });
    assert.deepEqual(calls.at(-1), { mode, command });
  }
  assert.equal(manifest.commands.find(x => x.id.endsWith("g3-a1.item1")).status, "limited");
  assert.equal(manifest.commands.find(x => x.id.endsWith("g3-a1.item2")).status, "limited");
  installed.handlers["gis.ref-map.g3-a5"]({toast(){assert.fail("available XY service should not toast an error");}});
  assert.deepEqual(calls.at(-1),{mode:"xy",command:"gis.ref-map.g3-a5"});
  let registration = null;
  const reference = { document: { addEventListener() {} }, GWExtensions: {
    install(value, handlers) { registration = { value, handlers }; }
  }, addEventListener() {} };
  reference.window = reference;
  vm.runInNewContext(ribbonSource, reference);
  const override = () => "handled";
  reference.GWReferenceRibbon.install({apiVersion:1,commands:[{id:"gis.ref-map.example"}]},
    {"gis.ref-map.example":override});
  assert.equal(registration.handlers["gis.ref-map.example"], override,
    "reference ribbon must forward plugin-owned commands into GEP");
  console.log("P4_RASTER_RIBBON_HANDLERS_PASS");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
