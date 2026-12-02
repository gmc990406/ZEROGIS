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
assert.equal(toolboxSource.includes('spec.type==="number"'), true);
assert.equal(taskSource.includes("vector_buffer"), true);
assert.equal(taskSource.includes("raster_export"), true);
assert.equal(taskSource.includes("source_inspect"), true);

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
context.GWToolbox.render({
  total: 1,
  categories: [{id: "空间分析", name: "空间分析", count: 1}],
  tools: [{
    id: "vector_buffer",
    name: "安全缓冲区",
    category: "空间分析",
    summary: "GDAL 缓冲区",
    synthetic: false,
    capability: "ready",
    favorite: false,
    submit: "task",
    parameters: [
      {name: "path", type: "string", required: true, title: "数据源", format: "gis-source"},
      {name: "layer", type: "string", required: true, title: "图层"},
      {name: "distance", type: "number", required: true, title: "缓冲距离", maximum: 1000000,
       placeholder: "投影坐标系的线性单位距离，必须大于 0"},
      {name: "name", type: "string", required: true, title: "成果文件名",
       placeholder: "新的 .gpkg 文件名，不能覆盖已有文件"},
    ],
  }],
});
context.GWToolbox.state.selected = "vector_buffer";
context.GWToolbox.render(context.GWToolbox.state.tools.length ? {
  total: 1,
  categories: [{id: "空间分析", name: "空间分析", count: 1}],
  tools: context.GWToolbox.state.tools,
} : {total: 0, categories: [], tools: []});
const distance = byId("tool-param-distance");
assert.equal(distance.type, "number");
assert.equal(distance.step, "any");
distance.value = "10.5";
const values = context.GWToolbox.valuesFrom(context.GWToolbox.state.tools[0]);
assert.equal(values.distance, 10.5);
const name = byId("tool-param-name");
assert.equal(name.placeholder, "新的 .gpkg 文件名，不能覆盖已有文件");
console.log("b09 buffer form keeps distance as a number");
