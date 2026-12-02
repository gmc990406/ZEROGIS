const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function test(file) {
  const documentEvents = new Map();
  const windowEvents = new Map();
  const requests = [];
  let clockTick;
  const document = {
    visibilityState: "visible",
    addEventListener(name, fn) { documentEvents.set(name, fn); }
  };
  const context = {
    document, AbortController, console: {error() {}, warn() {}},
    GeoWorkspace: {state: {csrf: "test-csrf", map: {}}},
    setInterval(fn) { clockTick = fn; },
    setTimeout() { return 1; },
    clearTimeout() {},
    addEventListener(name, fn) { windowEvents.set(name, fn); },
    fetch(url, options) {
      assert.equal(url, "/api/diagnostics/heartbeat");
      assert.equal(options.headers["X-CSRF-Token"], "test-csrf");
      const request = { ...JSON.parse(options.body), signal: options.signal, keepalive: options.keepalive };
      requests.push(request);
      return new Promise((resolve, reject) => {
        request.complete = () => resolve({ok: true});
        options.signal.addEventListener("abort", () => reject(new Error("Aborted")), {once: true});
      });
    }
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
  clockTick();
  assert.deepEqual(requests.map(({active}) => active), [true, true]);
  document.visibilityState = "hidden";
  documentEvents.get("visibilitychange")();
  assert.ok(requests.slice(0, 2).every(({signal}) => signal.aborted));
  assert.ok(requests.slice(2).every(({active, keepalive}) => !active && keepalive));
  assert.equal(requests.length, 4);

  document.visibilityState = "visible";
  documentEvents.get("visibilitychange")();
  assert.deepEqual(requests.slice(4).map(({active}) => active), [true, true]);
  await Promise.resolve();
  await Promise.resolve();
  clockTick();
  assert.equal(requests.length, 6, "stale transport completion leaves the current heartbeat in flight");
  windowEvents.get("pagehide")();
  assert.ok(requests.slice(4, 6).every(({signal}) => signal.aborted));
  assert.deepEqual(requests.slice(6).map(({active}) => active), [false, false]);
  requests.slice(6).forEach(request => request.complete());
}

(async () => {
  const root = path.resolve(__dirname, "..");
  for (const base of [root, path.join(root, "release")]) {
    await test(path.join(base, "web", "diagnostics-v11.js"));
  }
  console.log("Heartbeat visibility and page-hide regression passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
