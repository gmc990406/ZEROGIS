const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
for (const prefix of ["web", "release/web"]) {
  const frames = new Map(), handlers = new Map();
  let next = 0, reprojects = 0, updates = 0;
  const element = () => ({
    style: {}, children: [], isConnected: true,
    append(child) { this.children.push(child); child.parent = this; },
    setAttribute(key) { if (key === "cx" || key === "cy") updates++; },
    replaceChildren() { this.children.length = 0; },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    get lastChild() { return this.children.at(-1); },
  });
  const dom = element();
  const window = {};
  const testMap = {
    raw: {on(name, callback) { handlers.set(name, callback); }, off(name) { handlers.delete(name); }},
    getContainer: () => dom,
    getSize: () => ({x: 1600, y: 900}),
    latLngToContainerPoint({lat, lng}) { reprojects++; return {x: lng, y: lat}; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, prefix, "gis-live-preview.js"), "utf8"), {
    window, document: {createElementNS: element},
    requestAnimationFrame: callback => { frames.set(++next, callback); return next; },
    cancelAnimationFrame: id => frames.delete(id),
  });
  const preview = window.GWLivePreview;
  function flush() {
    for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
  }
  const nodes = Array.from({length: 1000}, (_, i) => ({lat: i, lng: i}));
  preview.attach(testMap);
  preview.showNodes(nodes.slice());
  flush();
  assert.equal(reprojects, 1000);
  assert.equal(updates, 2000);
  reprojects = updates = 0;
  for (let i = 0; i < 100; i++) preview.moveNode(5, {lat: i, lng: i}, [4, 6]);
  assert.equal(frames.size, 1);
  flush();
  assert.equal(reprojects, 1);
  assert.equal(updates, 2);
  handlers.get("move")();
  flush();
  assert.equal(reprojects, 1001);
  preview.clear();
  reprojects = updates = 0;
  preview.showPath("polygon", nodes, {lat: 5, lng: 2}, true);
  flush();
  assert.equal(reprojects, 1001);
  reprojects = updates = 0;
  for (let i = 0; i < 100; i++) preview.showPath("polygon", nodes, {lat: i, lng: i}, true);
  flush();
  assert.equal(reprojects, 1);
  assert.equal(updates, 2);
  nodes.push({lat: 80, lng: 80});
  preview.showPath("polygon", nodes, {lat: 5, lng: 2}, true);
  flush();
  assert.equal(reprojects, 1003);
  preview.moveNode(0, {lat: 0, lng: 0}, []);
  preview.clear();
  assert.equal(frames.size, 0);
  console.log("Incremental editor SVG passed", prefix);
}

async function verifyDrawingStartsWithoutPreparation(prefix) {
  const source = fs.readFileSync(path.join(root, prefix, "editor-workspace-v1.js"), "utf8");
  const start = source.indexOf("async function create(");
  const end = source.indexOf("function geometryFromPoints(", start);
  assert.ok(start >= 0 && end > start);

  const hints = [];
  const tools = [];
  const layer = {kind: "polygon"};
  const entry = {session: {id: "filegdb-session",
    info: {driver: "OpenFileGDB", spatial: true, geometryWritable: true}}};
  const context = {
    layer, sketch: null,
    enabledEntry: () => entry, resolvePreview: async () => true, layerIsVisible: () => true,
    api: (route, data) => {
      hints.push([route, data.sessionId]);
      return new Promise(() => {});
    },
    defaults: () => ({}), registerTools() {}, drawingTool: () => "draw-polygon", say() {},
    window: {GWInteraction: {setTool: tool => tools.push(tool)}},
  };
  const enteringDrawing = vm.runInNewContext(source.slice(start, end) + "\ncreate(layer);", context);
  let timer;
  try {
    await Promise.race([enteringDrawing, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Drawing waited for background FileGDB preparation")), 1000);
    })]);
  } finally {
    clearTimeout(timer);
  }
  assert.deepEqual(hints, []);
  assert.deepEqual(tools, ["draw-polygon"]);
  assert.equal(context.sketch.entry, entry);
}

async function verifyFrameTiming(prefix) {
  const source = fs.readFileSync(path.join(root, prefix, "editor-workspace-v1.js"), "utf8");
  const marker = source.slice(source.indexOf("function waitForDraftPaint("), source.indexOf("async function applySketch("));
  const reporting = source.slice(source.indexOf("function reportGeometryFrame("), source.indexOf("async function refreshMapEntries("));
  const emitted = [], callbacks = new Map();
  let documentId = "map-one", loaded = true, timeout;
  const map = {
    on: (event, handler) => callbacks.set(event, handler), off: event => callbacks.delete(event),
    getSource: id => id === "draft-overlay", isSourceLoaded: () => loaded, triggerRepaint() {},
  };
  const layer = {}, overlay = {id: "draft-overlay"};
  const entry = {session: {revision: 2}, view: {revision: 2, documentId},
    layerDisplays: new Map([[layer, {overlay}]])};
  const context = {
    doc: () => documentId, layerIsVisible: () => true, st: () => ({map: {raw: map}}),
    setTimeout: fn => { timeout = fn; return 1; }, clearTimeout: () => { timeout = null; },
    window: {GWDiagnostics: {emit: (...event) => emitted.push(event)}},
  };
  vm.runInNewContext(marker + reporting, context);
  const frame = context.waitForDraftPaint(entry, layer, documentId, 2);
  callbacks.get("render")();
  assert.equal(await frame, "rendered");
  assert.equal(callbacks.size, 0);

  loaded = false;
  const late = context.waitForDraftPaint(entry, layer, documentId, 2);
  callbacks.get("render")();
  timeout();
  assert.equal(await late, "timeout");

  const moved = context.waitForDraftPaint(entry, layer, documentId, 2);
  documentId = "map-two";
  callbacks.get("render")();
  assert.equal(await moved, "superseded");

  context.reportGeometryFrame({commandId: "f".repeat(32), queueMs: 2, requestMs: 15,
    overlayMs: 1, paintMs: 650, paintState: "timeout"}, 333);
  assert.deepEqual(emitted.map(event => event[2]), ["EDIT_GEOMETRY_REQUEST_TIMING", "EDIT_GEOMETRY_FRAME_TIMING"]);
  assert.equal(emitted[0][4].selectionMs, 333);
  assert.equal(emitted[1][4].paintState, "timeout");
  assert.ok(emitted.every(event => Object.keys(event[4]).length === 4));
}

Promise.all(["web", "release/web"].flatMap(prefix => [
  verifyDrawingStartsWithoutPreparation(prefix), verifyFrameTiming(prefix),
])).then(
  () => console.log("Drawing starts without copying, and frame outcomes remain distinct"),
  error => { console.error(error); process.exitCode = 1; },
);
