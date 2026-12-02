"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const file = path.join(__dirname, "..", "web", "toolbox-b08.js");
const source = fs.readFileSync(file, "utf8");
assert.equal(source.includes("innerHTML"), false);
assert.equal(source.includes("eval("), false);
assert.equal(source.includes("不支持多条件"), true);
assert.equal(source.includes("等值"), true);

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
vm.runInContext(source, context, {filename: "toolbox-b08.js"});

const malicious = '<img src=x onerror="alert(1)">';
const tool = {
  id: "vector_export",
  name: "矢量格式转换",
  category: "转换",
  summary: "字段选择与等值筛选",
  synthetic: false,
  capability: "ready",
  favorite: false,
  submit: "task",
  parameters: [
    {name: "path", type: "string", required: true, title: "数据源", format: "gis-source"},
    {name: "layer", type: "string", required: true, title: "图层"},
    {name: "name", type: "string", required: true, title: "成果文件名"},
    {name: "fields", type: "array", required: false, title: "输出字段", maxItems: 32, items: {type: "object"}},
    {name: "where", type: "object", required: false, title: "等值筛选", parameters: []},
  ],
};
context.GWToolbox.state.selected = "vector_export";
context.GWToolbox.render({
  total: 1,
  categories: [{id: "转换", name: "转换", count: 1}],
  tools: [tool],
});
const params = byId("toolbox-params");
const texts = [];
(function walk(node) {
  if (!node || typeof node !== "object") return;
  if (typeof node.textContent === "string" && node.textContent) texts.push(node.textContent);
  for (const child of node.children || []) walk(child);
})(params);
assert.ok(texts.some(text => text.includes("不支持多条件")));
assert.ok(texts.some(text => text.includes("不支持字段表达式")));

const sourceSelect = byId("tool-field-source");
const nameInput = byId("tool-field-name");
sourceSelect.value = malicious;
nameInput.value = "PID";
const fields = byId("tool-param-fields");
let add = null;
(function walk(node) {
  if (!node || typeof node !== "object" || add) return;
  if (node.textContent === "加入字段" && node._listeners.click) add = node;
  for (const child of node.children || []) walk(child);
})(fields);
assert.ok(add, "field add button should exist");
add._listeners.click();
const shown = [];
(function walk(node) {
  if (!node || typeof node !== "object") return;
  if (typeof node.textContent === "string" && node.textContent.includes(malicious)) shown.push(node.tag);
  for (const child of node.children || []) walk(child);
})(fields);
assert.ok(shown.length >= 1, "chosen field name stays in textContent");

byId("tool-where-field").value = "PARCEL_ID";
byId("tool-where-value").value = "ZD-S001";
const values = JSON.parse(JSON.stringify(context.GWToolbox.valuesFrom(tool)));
assert.deepEqual(values.fields, [{source: malicious, name: "PID"}]);
assert.deepEqual(values.where, {field: "PARCEL_ID", op: "=", value: "ZD-S001"});
console.log("b08 field controls kept names in textContent and submitted one equality");
