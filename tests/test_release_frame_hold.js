/* The zoom hold is a still image placed over the last correct frame. */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const file = path.join(__dirname, "..", "release", "web", "maplibre-native.js");
const source = fs.readFileSync(file, "utf8");
assert.ok(source.includes("preserveDrawingBuffer:false"));
assert.ok(!source.includes("toDataURL"));
assert.ok(source.includes("fadeDuration:0"));
assert.ok(!source.includes("空间概览"));

const sandbox = {
  console,
  requestAnimationFrame(fn) { return 0; },
  document: {getElementById() { return null; }, querySelectorAll() { return []; }, createElement() { return {}; }}
};
sandbox.window = sandbox;
sandbox.maplibregl = {
  addProtocol() {},
  Map() {},
  Popup() {}
};
sandbox.window.maplibregl = sandbox.maplibregl;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, {filename: file});
const still = sandbox.GWMapLibre.frameHoldTransform({x: 100, y: 50}, 0, 200, 100);
assert.strictEqual(still.tx, 0);
assert.strictEqual(still.ty, 0);
assert.strictEqual(still.scale, 1);
const zoomed = sandbox.GWMapLibre.frameHoldTransform({x: 400, y: 300}, 1, 200, 200);
assert.strictEqual(zoomed.tx, 300);
assert.strictEqual(zoomed.ty, 200);
assert.strictEqual(zoomed.scale, 2);
console.log("release frame hold: ok");
