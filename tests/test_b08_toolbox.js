"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.textContent = "";
    this.className = "";
    this.id = "";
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
    this._html = "";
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
  get innerHTML() { return this._html; }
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
const file = path.join(__dirname, "..", "web", "toolbox-b08.js");
vm.runInContext(fs.readFileSync(file, "utf8"), context, {filename: "toolbox-b08.js"});
const malicious = '<img src=x onerror="alert(1)">';
context.GWToolbox.render({
  total: 1,
  categories: [{id: "数据源", name: "数据源", count: 1}],
  tools: [{
    id: "source_inspect",
    name: malicious,
    category: "数据源",
    summary: malicious,
    synthetic: false,
    capability: "ready",
    favorite: false,
    submit: "task",
    parameters: [{name: "path", type: "string", required: true, title: malicious, format: "gis-source", maxLength: 20}],
  }],
});
const list = byId("toolbox-list");
const names = [];
(function walk(node) {
  if (!node || typeof node !== "object") return;
  if (typeof node.textContent === "string" && node.textContent.includes(malicious)) names.push(node.tag);
  for (const child of node.children || []) walk(child);
})(list);
assert.ok(names.length >= 1, "tool name should be rendered as text");
assert.equal(context.GWToolbox.state.tools[0].name, malicious);
console.log("b08 toolbox render kept untrusted names in textContent");
