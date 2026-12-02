"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../web/map-tools-v1.js"), "utf8");
const document = {
  getElementById() { return null; },
  addEventListener() {},
  querySelector() { return null; },
  querySelectorAll() { return []; }
};
const toasts = [];
const ctx = {
  document, console, Map, Set, Array, Object, Math, JSON, Number, String, Error, Date,
  maplibregl: { Marker: class Marker {} },
  GeoWorkspace: { toast(message) { toasts.push(String(message)); }, state: { layers: [], map: null, rightTab: "details" } },
  GWDocuments: { activeId: "map-1", mutateActive(fn) { return fn({ markers: [], markerGroups: [] }); } }
};
ctx.window = ctx;
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(source, ctx);
const tools = ctx.GWMapTools;

assert.equal(tools.formatDistance(12.5), "12.500 米");
assert.equal(tools.formatDistance(1000), "1.000 千米");
assert.equal(tools.formatDistance(-1), "无法计算");
assert.equal(tools.formatArea(20), "20.000 平方米");
assert.equal(tools.formatArea(1000000), "1.000 平方千米");
assert.equal(tools.formatArea(Number.NaN), "无法计算");

const vertex = tools.nearestSnap({ x: 0, y: 0 }, [{ x: 3, y: 4, lng: 118, lat: 32 }], [], 12);
assert.equal(vertex.lng, 118);
assert.equal(vertex.lat, 32);
assert.equal(tools.nearestSnap({ x: 0, y: 0 }, [{ x: 40, y: 0, lng: 1, lat: 2 }], [], 12), null);
const segment = tools.nearestSnap({ x: 5, y: 1 }, [], [{
  ax: 0, ay: 0, bx: 10, by: 0, lng0: 100, lat0: 30, lng1: 110, lat1: 30
}], 12);
assert.ok(Math.abs(segment.lng - 105) < 0.001);
assert.ok(Math.abs(segment.lat - 30) < 0.001);

const item = { markers: [{ name: "标记 2" }], markerSerial: 0, markerGroups: [
  { id: "parent", parentId: "", visible: true },
  { id: "child", parentId: "parent", visible: false }
], markerRootVisible: true };
assert.equal(tools.takeMarkerName(item), "标记 3");
assert.equal(item.markerSerial, 3);
item.markers = [];
assert.equal(tools.takeMarkerName(item), "标记 4", "取消后的序号不回退");
assert.equal(tools.markerShown(item, { visible: true, groupId: "child" }), false);
assert.equal(tools.markerShown(item, { visible: true, groupId: "" }), true);
item.markerRootVisible = false;
assert.equal(tools.markerShown(item, { visible: true, groupId: "" }), false);

assert.equal(tools.startSwipe(), false);
assert.equal(toasts.at(-1), "请先打开包含空间图层的地图。");
ctx.GeoWorkspace.state.layers = [{ id: "table-1", kind: "table", visible: true }];
assert.equal(tools.startSwipe(), false);
ctx.GeoWorkspace.state.layers = [{ id: "line-1", kind: "line", visible: true, ephemeralOwner: "swipe" }];
assert.equal(tools.startSwipe(), false, "只统计非本次会话临时图层");

for (const rel of ["../web/map-tools-v1.js", "../release/web/map-tools-v1.js"]) {
  const code = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  const nodes = new Map();
  const makeNode = (id = "") => ({
    id, className: "", dataset: {}, style: {}, hidden: false, innerHTML: "", textContent: "",
    classList: { toggle() {}, add() {}, remove() {} },
    append(child) { if (child?.id) nodes.set(child.id, child); },
    replaceChildren() {},
    remove() { if (this.id) nodes.delete(this.id); },
    addEventListener() {},
    querySelector: () => makeNode(),
    querySelectorAll: () => []
  });
  const stage = makeNode("map-stage");
  const inspector = makeNode("inspector-body");
  const rightDock = makeNode("right-dock");
  const dockTabs = makeNode("dock-tabs");
  nodes.set("map-stage", stage);
  nodes.set("inspector-body", inspector);
  nodes.set("right-dock", rightDock);
  const v5Ctx = {
    document: {
      getElementById: id => nodes.get(id) || null,
      createElement: tag => makeNode(tag),
      addEventListener() {},
      querySelector: sel => sel === "#right-dock .dock-tabs" ? dockTabs : null,
      querySelectorAll: () => [],
      body: makeNode("body")
    },
    console, Map, Set, Array, Object, Math, JSON, Number, String, Error, Date,
    requestAnimationFrame: fn => fn(),
    prompt: () => "对比格A",
    maplibregl: {
      Marker: class Marker {},
      Map: class MockMap {
        constructor() { this._handlers = new Map(); }
        on(ev, fn) { this._handlers.set(ev, fn); if (ev === "load") fn(); }
        off() {}
        remove() {}
        resize() {}
        isStyleLoaded() { return true; }
        getStyle() { return { layers: [], sources: {} }; }
        getSource() { return null; }
        addSource() {}
        addLayer() {}
        removeLayer() {}
        removeSource() {}
        getCenter() { return { lng: 118.77, lat: 32.05 }; }
        getZoom() { return 13; }
        jumpTo() {}
      }
    },
    GWMapAnnotations: { results: [] },
    GWMapV5: { render() {} },
    GeoWorkspace: {
      toast() {}, refresh() {}, togglePanel() {},
      rightTab(t) { this.state.rightTab = t; },
      state: {
        rightTab: "details",
        layers: [
          { id: "l1", name: "宗地", kind: "polygon", visible: true, nativeMvt: true, nativeRegistration: { tileTemplate: "/tiles/{z}/{x}/{y}.pbf", overview: true } },
          { id: "l2", name: "界址线", kind: "line", visible: true, features: [] }
        ],
        geo: new Map([
          ["l1", { id: "native-l1", names: ["native-l1-fill"], _layers: [] }],
          ["l2", { id: "geo-l2", names: [], _layers: ["geo-l2-line"] }]
        ]),
        map: {
          getCenter: () => ({ lng: 118.77, lat: 32.05 }),
          getZoom: () => 13,
          invalidateSize() {},
          raw: {
            on() {}, off() {}, getLayer: () => ({}), setLayoutProperty() {},
            getCenter: () => ({ lng: 118.77, lat: 32.05 }), getZoom: () => 13
          }
        }
      }
    },
    GWDocuments: { activeId: "doc-1", mutateActive: fn => fn({ markers: [], markerGroups: [] }) }
  };
  v5Ctx.window = v5Ctx;
  v5Ctx.globalThis = v5Ctx;
  vm.createContext(v5Ctx);
  vm.runInContext(code, v5Ctx);
  const t = v5Ctx.GWMapTools;
  assert.equal(t.onMode("measure"), false, "V5 模式下不拦截距离测量");
  assert.equal(t.onMode("area"), false, "V5 模式下不拦截面积测量");
  assert.equal(t.onMode("marker"), false, "V5 模式下不拦截地图标记");
  assert.equal(t.startSwipe(), true, "卷帘正常启动: " + rel);
  assert.equal(t.swipeActive, true);
  assert.equal(t.swipeState.left.length, 2);
  t.toggleSwipe("left", "l1");
  assert.equal(t.swipeState.left.find(x => x.id === "l1").visible, false);
  t.moveSwipe(["l2"], "left", "right", 0);
  assert.equal(t.swipeState.left.length, 1);
  assert.ok(inspector.innerHTML.includes("卷帘") && !inspector.innerHTML.includes("距离"), "V5 模式下管理面板只呈现卷帘/对比");
  t.stopSwipe();
  assert.equal(t.swipeActive, false);

  assert.equal(t.startCompare(), true, "文档对比正常启动: " + rel);
  assert.equal(t.compareActive, true);
  t.toggleCompareLayer("l1");
  assert.deepEqual(Array.from(t.compareState.panes[0].visibleIds), ["l1"]);
  t.renamePane();
  assert.equal(t.compareState.panes[0].name, "对比格A");
  t.togglePaneLink();
  assert.equal(t.compareState.panes[0].linked, false);
  t.toggleMaximize();
  assert.equal(t.compareState.maximized, 1);
  t.toggleMaximize();
  assert.equal(t.compareState.maximized, 0);
  t.clearPane();
  assert.deepEqual(Array.from(t.compareState.panes[0].visibleIds), []);
  t.stopCompare();
  assert.equal(t.compareActive, false);

  t.showFeatureReading({
    title: "量测要素 - 宗地 / #7",
    text: "面积 125.500 平方米；周长 45.200 米（WGS84 椭球）",
    bounds: "范围 118.770000, 32.050000 — 118.771000, 32.051000",
    geometry: { type: "Polygon", coordinates: [[[118.77, 32.05], [118.771, 32.05], [118.771, 32.051], [118.77, 32.05]]] },
    result: { geometryType: "Polygon", areaSquareMeters: 125.5, perimeterMeters: 45.2 }
  });
  assert.ok(nodes.has("gw-feature-measure-card"), "要素量测浮动结果卡片正常渲染: " + rel);
  assert.ok(nodes.get("gw-feature-measure-card").innerHTML.includes("125.500 平方米"), "要素量测卡片展示面积: " + rel);
  t.clearFeature();
  assert.equal(nodes.has("gw-feature-measure-card"), false, "清除要素量测后移除结果卡片: " + rel);
}

console.log("MAP_TOOLS_V1_FORMAT_SNAP_MARKER_AND_SWIPE_GUARD_PASS");
