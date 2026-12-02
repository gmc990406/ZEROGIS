"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const toolboxSource = fs.readFileSync(path.join(root, "web", "toolbox-b08.js"), "utf8");
const taskSource = fs.readFileSync(path.join(root, "web", "workstation-v02.js"), "utf8");
assert.equal(toolboxSource.includes("innerHTML"), false);
assert.equal(toolboxSource.includes("eval("), false);
assert.equal(toolboxSource.includes("spec.hint"), true);
assert.equal(taskSource.includes("vector_clip"), true);
assert.equal(taskSource.includes("vector_intersection"), true);
assert.equal(taskSource.includes("areaUnit"), true);

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.textContent = "";
    this.className = "";
    this._id = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.type = "";
    this.maxLength = 0;
    this.placeholder = "";
    this.autocomplete = "";
    this.step = "";
    this.max = "";
    this.inputMode = "";
    this.dataset = {};
    this.style = {};
    this._listeners = {};
  }
  get classList() {
    const self = this;
    return {toggle(name, on) {
      const parts = new Set(self.className.split(/\s+/).filter(Boolean));
      if (on) parts.add(name); else parts.delete(name);
      self.className = [...parts].join(" ");
    }};
  }
  set innerHTML(value) { throw new Error("unexpected innerHTML: " + value); }
  get innerHTML() { return ""; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener() {}
  setAttribute() {}
  closest() { return null; }
  querySelector() { return null; }
  focus() {}
  set id(value) {
    this._id = value;
    if (value) elements.set(value, this);
  }
  get id() { return this._id; }
}

const elements = new Map();
function byId(id) {
  if (!elements.has(id)) elements.set(id, new Element("stub"));
  return elements.get(id);
}
const document = {
  readyState: "complete",
  getElementById: byId,
  createElement: tag => new Element(tag),
  querySelector: () => null,
  addEventListener() {},
};
byId("toolbox-search");
byId("toolbox-categories");
byId("toolbox-list");
byId("toolbox-params");
const context = {
  window: null, document, Map, Set, JSON, Error, Promise, URLSearchParams,
  clearTimeout, setTimeout, clearInterval, setInterval, console, encodeURIComponent,
};
context.window = context;
vm.createContext(context);
vm.runInContext(toolboxSource, context, {filename: "toolbox-b08.js"});
const tool = {
  id: "vector_clip",
  name: "空间裁剪",
  category: "空间分析",
  summary: "按面掩膜裁剪",
  synthetic: false,
  capability: "ready",
  favorite: false,
  submit: "task",
  parameters: [
    {name: "path", type: "string", required: true, title: "输入数据源", format: "gis-source"},
    {name: "layer", type: "string", required: true, title: "输入图层"},
    {name: "methodPath", type: "string", required: true, title: "掩膜数据源", format: "gis-source"},
    {name: "methodLayer", type: "string", required: true, title: "掩膜图层", format: "ogr-layer"},
    {name: "name", type: "string", required: true, title: "成果文件名",
     placeholder: "新的 .gpkg 文件名，不能覆盖已有文件"},
    {name: "inputFields", type: "array", required: false, title: "输入字段", maxItems: 32,
     hint: "留空则保留输入图层全部字段，字段名不变。掩膜图层的字段不会复制。只允许选择 OGR 元数据中的字段，不能输入表达式或 SQL。"},
  ],
};
context.GWToolbox.render({
  total: 1,
  categories: [{id: "空间分析", name: "空间分析", count: 1}],
  tools: [tool],
});
context.GWToolbox.state.selected = "vector_clip";
context.GWToolbox.render({
  total: 1,
  categories: [{id: "空间分析", name: "空间分析", count: 1}],
  tools: context.GWToolbox.state.tools,
});
const layer = byId("tool-param-layer");
const methodLayer = byId("tool-param-methodLayer");
assert.equal(layer.tag, "select");
assert.equal(methodLayer.tag, "select");
byId("tool-param-path").value = "C:\\data\\left.gpkg";
byId("tool-param-layer").value = "left";
byId("tool-param-methodPath").value = "C:\\data\\mask.shp";
byId("tool-param-methodLayer").value = "mask";
byId("tool-param-name").value = "clipped.gpkg";
const values = context.GWToolbox.valuesFrom(tool);
assert.equal(values.path, "C:\\data\\left.gpkg");
assert.equal(values.methodPath, "C:\\data\\mask.shp");
assert.equal(values.layer, "left");
assert.equal(values.methodLayer, "mask");
assert.equal(values.name, "clipped.gpkg");
assert.equal(Object.hasOwn(values, "inputFields"), false);
assert.equal(Object.hasOwn(values, "methodFields"), false);
assert.equal(Object.hasOwn(values, "sql"), false);
assert.equal(Object.hasOwn(values, "where"), false);
function textsOf(node, bag) {
  if (!node) return;
  if (node.textContent) bag.push(String(node.textContent));
  for (const child of node.children || []) textsOf(child, bag);
}
const texts = [];
textsOf(byId("toolbox-params"), texts);
assert.equal(texts.some(text => text.includes("掩膜图层的字段不会复制")), true);
assert.equal(texts.some(text => text.includes("可核对前缀")), false);
console.log("b09 clip form keeps input fields only and does not offer mask fields or SQL");
