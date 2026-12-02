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
assert.equal(taskSource.includes("appendConversionTable"), true);
assert.equal(taskSource.includes('data-task-action="copy"'), true);
assert.equal(taskSource.includes("task-result-table"), true);
assert.equal(taskSource.includes("source_inspect"), true);
assert.equal(taskSource.includes("raster_export"), true);
assert.equal(taskSource.includes('data-task-action="retry"'), true);
assert.equal(taskSource.includes('data-task-action="logs"'), true);
assert.equal(taskSource.includes("/api/diagnostics/logs?"), true);
assert.equal(taskSource.includes("component:\"python.tasks\""), true);
assert.equal(taskSource.includes("renderPresentation"), true);
assert.equal(taskSource.includes("view=history") || taskSource.includes('params.set("view","history")'), true);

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
    this.dataset = {};
    this.style = {};
    this._listeners = {};
    this._items = null;
  }
  get id() { return this._id; }
  set id(value) {
    this._id = value;
    if (value) elements.set(value, this);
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
  addEventListener(type, fn) { this._listeners[type] = fn; }
  setAttribute() {}
  closest() { return null; }
  querySelector() { return null; }
  focus() {}
}

const elements = new Map();
function byId(id) {
  if (!elements.has(id)) elements.set(id, new Element("stub"));
  return elements.get(id);
}
const document = {
  readyState: "complete",
  getElementById: byId,
  createElement(tag) { return new Element(tag); },
  querySelector: () => null,
  addEventListener() {},
};
byId("toolbox-search");
byId("toolbox-categories");
byId("toolbox-list");
byId("toolbox-params");
byId("toolbox-result");
const context = {
  window: null, document, Map, Set, JSON, Error, Promise, URLSearchParams,
  clearTimeout, setTimeout, clearInterval, setInterval, console, encodeURIComponent,
  Date,
};
context.window = context;
vm.createContext(context);
vm.runInContext(toolboxSource, context, {filename: "toolbox-b08.js"});

const malicious = '<img src=x onerror="alert(1)">';
context.GWToolbox.state.selected = "batch_inspect";
context.GWToolbox.render({
  total: 1,
  categories: [{id: "数据源", name: "数据源", count: 1}],
  tools: [{
    id: "batch_inspect",
    name: malicious,
    category: "数据源",
    summary: malicious,
    synthetic: false,
    capability: "ready",
    favorite: false,
    submit: "task",
    parameters: [{
      name: "items", type: "array", required: true, title: "批量图层", maxItems: 8,
      items: {type: "object"},
    }],
  }],
});
const host = byId("tool-param-items");
assert.ok(host && host._items, "batch editor should keep its own item list");
host._items.push({path: malicious, layer: malicious});
const values = context.GWToolbox.valuesFrom(context.GWToolbox.state.tools[0]);
assert.equal(JSON.stringify(values.items), JSON.stringify([{path: malicious, layer: malicious}]));

const output = new Element("div");
context.GWToolbox.renderPresentation(output, {
  summary: malicious,
  blocks: [{text: malicious}],
  tables: [{
    title: malicious,
    columns: [{key: "layer", title: malicious}],
    rows: [{layer: malicious}],
  }],
  html: "<section><h1>" + malicious + "</h1></section>",
  layers: [{role: "output", layer: malicious, path: malicious}],
});
const texts = [];
(function walk(node) {
  if (!node || typeof node !== "object") return;
  if (typeof node.textContent === "string" && node.textContent.includes(malicious)) texts.push(node.tag);
  for (const child of node.children || []) walk(child);
})(output);
assert.ok(texts.length >= 4, "untrusted result text should stay in textContent");
assert.equal(output.hidden, false);
console.log("b08 result pipeline kept untrusted batch values and HTML in textContent");
