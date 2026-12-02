/* Release add-data advances one map stage per batch. */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const titles = [];
const steps = [];
const percents = [];
let waits = 0;
let globalWaits = 0;
let opens = 0;
let taskHits = 0;
let indexPosts = 0;
let indexStatusBody = {ready: false};
let remoteDescriptor;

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
  if (String(child.className).includes("gw-wait-backdrop")) globalWaits += 1;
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
  querySelector() { return makeNode(); },
  querySelectorAll() { return []; }
};

const state = {
  csrf: "token",
  layers: [],
  geo: new Map(),
  map: {fitBounds() {}, setView() {}}
};
global.window = global;
global.document = documentStub;
global.GeoWorkspace = {
  state,
  toast() {},
  log() {},
  activate() {},
  refresh() {},
  bringToFront() {},
  attach() {}
};
global.GWDocuments = {activeId: "doc-1", list: [{id: "doc-1"}]};
const mapStages = new Map();
global.GeoWorkspaceTasks = {
  addMapStage(id, title, message, progress, owner) {
    waits++;
    mapStages.set(id, {owner});
    titles.push(title);
    steps.push(message);
    percents.push(progress);
  },
  updateMapStage(id, message, progress) {
    if (!mapStages.has(id)) throw Error("Unexpected update to an ended wait");
    steps.push(message);
    percents.push(progress);
  },
  setMapStageCancel(id, cancel) { mapStages.get(id).cancel = cancel; },
  closeMapStage(id) { mapStages.delete(id); },
};
global.GWMapLibre = {nativeLayer() { return {addTo() {}}; }};
global.L = {
  latLngBounds() {
    return {
      isValid() { return true; },
      pad() { return this; },
      getSouthWest() { return {lat: 0, lng: 0}; },
      getNorthEast() { return {lat: 1, lng: 1}; },
      extend() { return this; }
    };
  }
};
global.fetch = async (url, opts = {}) => {
  const target = String(url).split("?")[0];
  const method = opts.method || "GET";
  const bodyText = opts.body ? JSON.parse(opts.body) : null;
  const json = (obj, status = 200) => ({ok: status < 400, status, json: async () => obj});
  if (target === "/api/fs/open") {
    if (!mapStages.size || globalWaits) throw Error("A file must open inside the map wait only");
    opens += 1;
    if (String(bodyText.path).includes("bad")) return json({error: "打不开"}, 400);
    return json({name: "层", kind: "point", geojson: {type: "FeatureCollection", features: []}, stream: false});
  }
  if (target === "/api/gis-v2/status") return json({available: true});
  if (target === "/api/gis-v2/layers") return json({layers: [{name: "DBZD", kind: "polygon", crs: "EPSG:4528", count: 378339}]});
  if (target === "/api/gis-v2/index-status") return json(indexStatusBody);
  if (target === "/api/gis-v2/index") {
    indexPosts += 1;
    return json({task: {id: "job-1"}});
  }
  if (target === "/api/tasks/job-1") {
    taskHits += 1;
    if (taskHits === 1) return json({task: {id: "job-1", status: "running", progress: 40, message: "索引"}});
    return json({task: {id: "job-1", status: "completed", progress: 100, message: "完成"}});
  }
  if (target === "/api/gis-v2/register") {
    return json({layer: {name: "DBZD", kind: "polygon", count: 378339, bounds: [119, 32, 120, 33]}, indexedFeatures: 378339});
  }
  if (target === "/api/layer-sources/open") {
    remoteDescriptor = bodyText.path;
    return json({task: {id: "remote-stage"}});
  }
  if (target === "/api/tasks/remote-stage") {
    return json({task: {status: "completed", progress: 100, result: {
      kind: "vector", synthetic: false, descriptor: remoteDescriptor,
      name: "远程图层", path: "C:\\data\\remote.geojson", layer: "data"
    }}});
  }
  if (target === "/api/tasks" && method === "POST" && bodyText.kind === "vct_import") {
    return json({task: {id: "vct-stage"}});
  }
  if (target === "/api/tasks/vct-stage") {
    return json({task: {status: "completed", progress: 100, result: {
      verified: true, warnings: [], path: "C:\\data\\vct.geojson",
      layers: [{layer: "land", name: "VCT 图层", featureCode: "LAND"}]
    }}});
  }
  if (target === "/api/layer-sources/delivery" || target === "/api/import/vct/delivery") {
    return json({ok: true});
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

const script = fs.readFileSync(path.join(__dirname, "..", "release", "web", "ui-system.js"), "utf8");
vm.runInThisContext(script, {filename: "release/web/ui-system.js"});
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
  const sys = global.GWSystem;
  let mark = {waits, opens, steps: steps.length, percents: percents.length, titles: titles.length};
  const batch = await sys.loadFiles([
    {path: "C:\\data\\a.geojson", layer: null},
    {path: "C:\\data\\b.geojson", layer: null},
    {path: "C:\\data\\c.geojson", layer: null}
  ]);
  assert(batch.successes.length === 3 && batch.failures.length === 0, "三个图层应全部加入");
  assert(waits - mark.waits === 1, "一批添加只能打开一个等待框，实际 " + (waits - mark.waits));
  assert(opens === 3, "三个文件都应读取");
  const batchText = steps.slice(mark.steps).join("\n");
  assert(batchText.includes("第 1 / 3"), "进度应标出第 1 个");
  assert(batchText.includes("第 2 / 3"), "进度应标出第 2 个");
  assert(batchText.includes("第 3 / 3"), "进度应标出第 3 个");
  assert(batchText.includes("正在统一显示地图"), "全部挂接后应统一刷新地图");
  assert(titles.slice(mark.titles).includes("正在添加数据"), "等待框标题应为正在添加数据");
  const batchPercents = numbers(mark.percents);
  assert(monotonic(batchPercents), "进度不能倒退：" + batchPercents.join(","));
  assert(batchPercents.some(value => value > 30 && value < 40), "第二层开始前应越过约三分之一");
  assert(batchPercents.some(value => value > 60 && value < 75), "第三层应落在约三分之二");
  assert(batchPercents[batchPercents.length - 1] === 100, "结束时应为 100%");

  mark = {waits, opens, steps: steps.length, percents: percents.length};
  const viaCallback = await sys.loadFiles([
    {path: "C:\\data\\d.geojson", layer: null},
    {path: "C:\\data\\e.geojson", layer: null}
  ], {callback: (file, layer, wait) => sys.loadFile(file, layer, {deferViewUpdate: true, wait})});
  assert(viaCallback.successes.length === 2, "回调添加应成功");
  assert(waits - mark.waits === 1, "回调里的 loadFile 不能再打开等待框");

  mark = {waits, opens};
  const aborted = await sys.loadFiles([{path: "C:\\data\\skip.geojson", layer: null}], {
    prepare: async wait => { wait.step("正在校验文件路径、格式与内部图层"); return false; }
  });
  assert(aborted.aborted === true, "预检失败应中止添加");
  assert(opens === mark.opens, "预检未通过时不能改地图");
  assert(waits - mark.waits === 1, "预检也使用同一个等待框");

  mark = {waits, steps: steps.length};
  const mixed = await sys.loadFiles([
    {path: "C:\\data\\ok.geojson", layer: null},
    {path: "C:\\data\\bad.geojson", layer: null},
    {path: "C:\\data\\tail.geojson", layer: null}
  ]);
  assert(mixed.successes.length === 2 && mixed.failures.length === 1, "失败的一项应跳过并继续");
  assert(waits - mark.waits === 1, "失败时也不能拆成多个等待框");
  assert(steps.slice(mark.steps).some(text => text.includes("未载入")), "失败项要在同一个进度里标出");

  global.GWNativeProgressive = {async open() { return null; }};
  taskHits = 0;
  mark = {waits, steps: steps.length, percents: percents.length};
  const indexed = await sys.loadFiles([{path: "C:\\data\\huge.gdb", layer: "DBZD"}]);
  assert(indexed.successes.length === 1 && indexed.failures.length === 0, "索引路径应加入图层");
  assert(waits - mark.waits === 1, "建索引不能另外打开等待框");
  assert(taskHits >= 2, "应读取到任务进度");
  const indexText = steps.slice(mark.steps).join("\n");
  assert(indexText.includes("正在建立空间索引"), "索引进度应写在同一个等待框里");
  const indexPercents = numbers(mark.percents);
  assert(indexText.includes("40.0%"), "任务报告的 40% 应显示在索引工段");
  assert(indexPercents.some(value => value > 30 && value < 40), "总进度应预留挂接阶段");
  assert(monotonic(indexPercents), "索引进度不能倒退");
  assert(indexPercents[indexPercents.length - 1] === 100, "索引完成后应为 100%");

  let previewCalls = 0;
  global.GWNativeProgressive = {async open() {
    previewCalls += 1;
    return {layer: {id: "preview-1", name: "DBZD"}, bounds: null, stream: false, preview: true, partial: true};
  }};
  indexStatusBody = {ready: true, fastSpatialFilter: true, envelopePending: true, sourceCount: 378339, indexedFeatures: 0};
  mark = {waits, steps: steps.length};
  const postsBefore = indexPosts;
  const hitsBefore = taskHits;
  const quick = await sys.loadFiles([{path: "C:\\data\\huge.gdb", layer: "DBZD"}]);
  assert(quick.successes.length === 1, "已有空间索引的图层应直接挂接");
  assert(waits - mark.waits === 1, "直接挂接不能再打开第二个等待框");
  assert(previewCalls === 0, "第一眼不能再使用十二条有限预览");
  assert(indexPosts === postsBefore + 1, "包络索引应转入任务中心");
  assert(taskHits === hitsBefore, "等待框不能停在包络索引进度上");
  const quickText = steps.slice(mark.steps).join("\n");
  assert(quickText.includes("正在挂接当前窗口"), "应先挂接当前窗口");
  assert(!quickText.includes("有限预览") && !quickText.includes("空间概览"), "不能再提示预览或概览圆点");

  mark = {waits};
  await sys.loadFiles([{path: "C:\\data\\again.geojson", layer: null}]);
  assert(waits - mark.waits === 1, "上一轮结束后应还能再次添加");
  const single = await sys.loadFile("C:\\data\\one.geojson");
  assert(single?.layer && mapStages.size === 0, "直接添加应结束地图等待");
  mark = {waits};
  const remote = await sys.loadFile("C:\\data\\connection.gwsource.json");
  assert(remote.layer.name === "远程图层" && waits - mark.waits === 1 && mapStages.size === 0, "远程来源和结果挂接应共享地图等待");
  mark = {waits};
  const vct = await sys.loadFile("C:\\data\\cadastre.vct");
  assert(vct.importedLayers === 1 && waits - mark.waits === 1 && mapStages.size === 0, "VCT 转换和结果挂接应共享地图等待");
  const documentSwitch = await sys.loadFiles([{path: "C:\\data\\stale.geojson", layer: null}], {
    prepare: () => { global.GWDocuments.activeId = "doc-2"; return true; },
  });
  assert(documentSwitch.successes.length === 0 && mapStages.size === 0, "切换地图后旧批次应清理");
  assert(globalWaits === 0, "任何添加数据路径均不应创建全软件等待层");
  await sys.blocking("其他操作", "spin", async () => {});
  assert(globalWaits === 1, "非添加数据操作仍可使用已有全软件等待层");
  console.log("release add-data wait: ok");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
