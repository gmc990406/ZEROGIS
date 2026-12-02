/* Opening one project must keep validation and every restored layer in one wait. */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const titles = [];
const steps = [];
const percents = [];
let waits = 0;
let opens = 0;
let lastRasterMode = null;

function makeNode() {
  const kids = new Map();
  const node = {
    className: "",
    id: "",
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    classList: {toggle() {}, add() {}, remove() {}, contains() { return false; }},
    isConnected: true,
    setAttribute() {},
    getAttribute() { return null; },
    append() {},
    appendChild() {},
    remove() { node.isConnected = false; },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector(sel) {
      const id = String(sel).startsWith("#") ? String(sel).slice(1) : String(sel);
      if (!kids.has(id)) {
        const child = makeNode();
        child.id = id;
        kids.set(id, child);
      }
      return kids.get(id);
    },
    innerHTML: ""
  };
  let text = "";
  Object.defineProperty(node, "textContent", {
    get() { return text; },
    set(value) {
      text = String(value ?? "");
      if (node.id === "gw-wait-title") titles.push(text);
      if (node.id === "gw-wait-step") steps.push(text);
      if (node.id === "gw-wait-percent") percents.push(text);
    }
  });
  return node;
}

const byId = new Map();
const body = makeNode();
body.append = child => {
  if (String(child.className).includes("gw-wait-backdrop")) waits += 1;
};
const documentStub = {
  body,
  createElement() { return makeNode(); },
  getElementById(id) {
    if (!byId.has(id)) {
      const node = makeNode();
      node.id = id;
      if (id === "login-screen") node.hidden = true;
      byId.set(id, node);
    }
    return byId.get(id);
  },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() { return true; },
  querySelector() { return null; },
  querySelectorAll() { return []; }
};

function fileLayer(id, name, file, extra) {
  return {
    id, name, kind: extra?.kind || "polygon", visible: true, order: 0,
    source: {scheme: "file", path: file, layer: "", format: extra?.format || "geojson", read_only: true},
    style: {color: "#087ac5", opacity: 1, weight: 1.4, radius: 6, ...(extra?.style || {})},
    source_crs: null
  };
}
function projectOf(name, layers) {
  return {
    project_id: "p-" + name,
    name,
    generation: 1,
    saved_at: "2026-11-17T00:00:00Z",
    active_document_id: "map-1",
    documents: [{
      id: "map-1", name: "地图视图", order: 0,
      view: {center: [32.05, 118.77], zoom: 12},
      layers
    }]
  };
}

const state = {
  csrf: "token",
  layers: [],
  geo: new Map(),
  map: null
};
global.window = global;
global.document = documentStub;
global.CustomEvent = global.CustomEvent || function CustomEvent() {};
global.GeoWorkspace = {
  state,
  toast() {},
  log() {},
  activate() {},
  refresh() {},
  bringToFront() {},
  attach() {}
};
global.GWExtensions = {install() {}};
global.L = {
  latLngBounds() {
    return {
      isValid() { return true; },
      pad() { return this; },
      getSouthWest() { return {lat: 0, lng: 0}; },
      getNorthEast() { return {lat: 1, lng: 1}; },
      extend() { return this; }
    };
  },
  imageOverlay() { return {addTo() {}}; }
};
global.fetch = async (url, opts = {}) => {
  const target = String(url).split("?")[0];
  const method = opts.method || "GET";
  const bodyText = opts.body ? JSON.parse(opts.body) : null;
  const json = (obj, status = 200) => ({ok: status < 400, status, json: async () => obj});
  if (target === "/api/project/open" || target === "/api/project/create-in-folder" || target === "/api/project/create") {
    const name = bodyText?.name || "网络项目";
    const layers = target === "/api/project/open"
      ? [
        fileLayer("a", "宗地", "C:\\data\\a.geojson"),
        fileLayer("b", "缺失", "C:\\data\\bad.geojson"),
        fileLayer("c", "界址", "C:\\data\\c.geojson")
      ]
      : [
        fileLayer("d", "图层一", "C:\\data\\d.geojson"),
        fileLayer("e", "图层二", "C:\\data\\e.geojson")
      ];
    return json({
      project: projectOf(name, layers),
      file_path: bodyText?.path || "C:\\data\\网络项目.zgproj.json",
      is_dirty: false,
      is_new: target !== "/api/project/open"
    });
  }
  if (target === "/api/project/close") return json({ok: true});
  if (target === "/api/fs/open") {
    opens += 1;
    lastRasterMode = bodyText.rasterMode || null;
    if (String(bodyText.path).includes("bad")) return json({error: "打不开"}, 400);
    if (bodyText.rasterMode) {
      return json({
        name: "地形", kind: "raster", stream: false,
        raster: {mode: bodyText.rasterMode, dataUrl: "data:image/png;base64,xx", bounds: [[32, 118], [33, 119]]}
      });
    }
    return json({name: "层", kind: "polygon", geojson: {type: "FeatureCollection", features: []}, stream: false});
  }
  return json({error: "未模拟 " + method + " " + target}, 500);
};

if (typeof global.requestAnimationFrame !== "function") {
  global.requestAnimationFrame = fn => setTimeout(() => fn(Date.now()), 0);
}
const timerIds = [];
const realSetInterval = global.setInterval;
global.setInterval = (fn, ms, ...rest) => {
  const id = realSetInterval(fn, ms, ...rest);
  timerIds.push(id);
  return id;
};

const releaseWeb = path.join(__dirname, "..", "release", "web");
for (const name of ["ui-system.js", "map-documents-v07.js", "gw-project.js"]) {
  vm.runInThisContext(fs.readFileSync(path.join(releaseWeb, name), "utf8"), {filename: name});
}
for (const id of timerIds) clearInterval(id);

function numbers(from) {
  return percents.slice(from).map(text => Number(String(text).replace("%", ""))).filter(Number.isFinite);
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function monotonic(values) {
  for (let i = 1; i < values.length; i += 1) if (values[i] + 1e-9 < values[i - 1]) return false;
  return true;
}

(async () => {
  let mark = {waits, opens, steps: steps.length, percents: percents.length, titles: titles.length};
  const opened = await global.GWProject.open("C:\\data\\网络项目.zgproj.json");
  assert(opened.ok === true, "打开工程应成功");
  assert(waits - mark.waits === 1, "打开工程只能出现一个等待框，实际 " + (waits - mark.waits));
  assert(opens - mark.opens === 3, "三个图层都应发起读取");
  assert(titles.slice(mark.titles).join("|") === "正在打开工程", "不应再弹出添加数据或读取数据等待框：" + titles.slice(mark.titles).join("|"));
  const openText = steps.slice(mark.steps).join("\n");
  assert(openText.includes("正在校验工程文件"), "应先校验工程");
  assert(openText.includes("第 1 / 3"), "应标出第 1 个图层");
  assert(openText.includes("第 2 / 3"), "应标出第 2 个图层");
  assert(openText.includes("第 3 / 3"), "应标出第 3 个图层");
  assert(openText.includes("未载入"), "缺失图层要留在同一个进度里");
  assert(openText.includes("已打开，部分图层未载入"), "结束后应说明部分图层未载入");
  const openPercents = numbers(mark.percents);
  assert(monotonic(openPercents), "打开进度不能倒退：" + openPercents.join(","));
  assert(openPercents.some(value => value > 30 && value < 40), "第二层开始前应越过约三分之一");
  assert(openPercents.some(value => value > 60 && value < 75), "第三层应落在约三分之二");
  assert(openPercents[openPercents.length - 1] === 100, "打开结束时应为 100%");
  const restored = state.layers;
  assert(restored.length === 3, "成功和缺失图层都应留在地图文档中");
  assert(restored.filter(layer => layer.missing).length === 1, "只有缺失源记为未载入");

  mark = {waits, opens, steps: steps.length, titles: titles.length};
  const created = await global.GWProject.create({
    name: "新区",
    parent: "C:\\data",
    password: "folder-secret"
  });
  assert(created.ok === true, "新建目录工程应成功");
  assert(waits - mark.waits === 1, "新建并恢复图层只能有一个等待框，实际 " + (waits - mark.waits));
  assert(opens - mark.opens === 2, "新建工程里的两个图层都应读取");
  assert(titles.slice(mark.titles).join("|") === "正在新建工程目录", "新建不应再打开第二个等待框：" + titles.slice(mark.titles).join("|"));
  const createText = steps.slice(mark.steps).join("\n");
  assert(createText.includes("第 1 / 2") && createText.includes("第 2 / 2"), "新建工程的图层应分到同一个进度");
  assert(createText.includes("工程目录已就绪"), "新建应在图层恢复后才结束");

  mark = {waits, opens, titles: titles.length, steps: steps.length};
  const memory = await global.GWProject.create({name: "内存工程"});
  assert(memory.ok === true, "内存工程恢复多个图层应成功");
  assert(waits - mark.waits === 1, "没有外层等待框时，多个图层仍应共用一个等待框");
  assert(titles.slice(mark.titles).includes("正在恢复工程图层"), "应使用恢复工程图层这一个等待框");
  assert(!titles.slice(mark.titles).includes("正在添加数据"), "不能退回逐层添加数据等待框");
  assert(opens - mark.opens === 2, "内存工程的两个图层都应读取");

  mark = {waits, opens, titles: titles.length};
  await global.GWSystem.blocking("正在打开工程", "bar", wait => global.GWDocuments.restoreSnapshot({
    active_document_id: "map-r",
    documents: [{
      id: "map-r", name: "栅格", order: 0,
      view: {center: [32, 118], zoom: 10},
      layers: [fileLayer("DEM", "地形", "C:\\Data\\dem.tif", {kind: "raster", format: "tif", style: {raster_mode: "dem"}})]
    }]
  }, {projectPath: "C:\\data\\网络项目.zgis", wait}));
  assert(waits - mark.waits === 1, "栅格恢复不能另开等待框");
  assert(lastRasterMode === "dem", "保存的 DEM 预览模式要传到读取请求");
  assert(opens - mark.opens === 1, "栅格只读取一次");
  console.log("release open-project wait: ok");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
