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
assert.equal(toolboxSource.includes("methodPath"), true);
assert.equal(toolboxSource.includes("methodLayer"), true);
assert.equal(taskSource.includes("vector_intersection"), true);
assert.equal(taskSource.includes("vector_buffer"), true);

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
  id: "vector_intersection",
  name: "叠加相交",
  category: "空间分析",
  summary: "几何交集",
  synthetic: false,
  capability: "ready",
  favorite: false,
  submit: "task",
  parameters: [
    {name: "path", type: "string", required: true, title: "输入数据源", format: "gis-source"},
    {name: "layer", type: "string", required: true, title: "输入图层"},
    {name: "methodPath", type: "string", required: true, title: "叠加数据源", format: "gis-source"},
    {name: "methodLayer", type: "string", required: true, title: "叠加图层", format: "ogr-layer"},
    {name: "name", type: "string", required: true, title: "成果文件名",
     placeholder: "新的 .gpkg 文件名，不能覆盖已有文件"},
    {name: "inputFields", type: "array", required: false, title: "输入字段", maxItems: 32},
    {name: "methodFields", type: "array", required: false, title: "叠加字段", maxItems: 32},
  ],
};
context.GWToolbox.render({
  total: 1,
  categories: [{id: "空间分析", name: "空间分析", count: 1}],
  tools: [tool],
});
context.GWToolbox.state.selected = "vector_intersection";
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
byId("tool-param-methodPath").value = "C:\\data\\right.shp";
byId("tool-param-methodLayer").value = "right";
byId("tool-param-name").value = "overlap.gpkg";
const values = context.GWToolbox.valuesFrom(tool);
assert.equal(values.path, "C:\\data\\left.gpkg");
assert.equal(values.methodPath, "C:\\data\\right.shp");
assert.equal(values.layer, "left");
assert.equal(values.methodLayer, "right");
assert.equal(values.name, "overlap.gpkg");
assert.equal(Object.hasOwn(values, "inputFields"), false);
assert.equal(Object.hasOwn(values, "sql"), false);
console.log("b09 intersection form keeps two sources and omits empty field lists");
