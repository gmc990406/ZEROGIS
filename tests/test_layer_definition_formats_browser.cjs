/* Real headless browser E2E test for multi-format "另存为图层文件":
 * Verifies vector/raster format dropdown options (.zglayer, .qlr, .lyrx, .qml, .sld),
 * saves real files via GWPathPicker -> /api/fs/layer-definition/save,
 * re-opens .qlr and .lyrx via GWSystem.loadFile -> /api/fs/layer-definition/open,
 * and captures a visual screenshot of the format selector dropdown. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cfg = JSON.parse(process.env.ZG_LDEF_BROWSER_CFG);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function wait(label, check, timeout = 35000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await pause(75);
  }
  throw Error("Timed out waiting for: " + label);
}

async function main() {
  const tab = await wait("headless browser target", async () => {
    try {
      const list = await (await fetch("http://127.0.0.1:" + cfg.cdpPort + "/json/list")).json();
      return list.find((t) => t.type === "page" && t.url.startsWith(cfg.origin)) || list.find((t) => t.type === "page");
    } catch {
      return null;
    }
  });
  assert(tab?.webSocketDebuggerUrl, "Missing CDP target");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 0;
  let trackLogs = false;
  const errors = [];
  const apiFailures = [];
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const onMsg = (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        if (msg.error) reject(Error(msg.error.message));
        else resolve(msg.result);
      };
      const timer = setTimeout(() => {
        ws.removeEventListener("message", onMsg);
        reject(Error("CDP timeout: " + method));
      }, 45000);
      ws.addEventListener("message", onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || "page exception");
    } else if (msg.method === "Log.entryAdded" && trackLogs && msg.params?.entry?.level === "error") {
      errors.push("log:" + (msg.params.entry.text || "error"));
    } else if (msg.method === "Network.responseReceived" && trackLogs) {
      const resp = msg.params.response;
      if ((resp?.url?.includes("/api/fs/layer-definition") || resp?.url?.endsWith(".css")) && resp.status >= 400) {
        apiFailures.push({ url: resp.url, status: resp.status });
      }
    }
  });

  await call("Runtime.enable");
  await call("Page.enable");
  await call("Network.enable");
  await call("Log.enable");

  const evalJS = async (expression) => {
    const res = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result?.value;
  };

  async function openSaveDialogFromLayer(layerId) {
    const pos = await evalJS(`(() => {
      const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.dataset.layer === ${JSON.stringify(layerId)});
      if (!row) return null;
      row.scrollIntoView({ block: 'center' });
      const r = row.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    assert(pos, "Layer row not found in Explorer: " + layerId);
    await evalJS(`(() => {
      const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.dataset.layer === ${JSON.stringify(layerId)});
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${pos.x}, clientY: ${pos.y}, button: 2 }));
      return true;
    })()`);
    await wait("context menu item 另存为图层文件", () =>
      evalJS(`[...document.querySelectorAll('#gis-context-menu button')].some(b => b.textContent.includes('另存为图层文件'))`)
    );
    await evalJS(`(() => {
      const btn = [...document.querySelectorAll('#gis-context-menu button')].find(b => b.textContent.includes('另存为图层文件'));
      btn.click();
      return true;
    })()`);
    await wait("Save PathPicker open", () =>
      evalJS(`!!document.querySelector('.zg-path-picker') && !!document.querySelector('[data-pp-save-ext]') && document.querySelector('[data-pp-confirm]') && !document.querySelector('[data-pp-confirm]').disabled`)
    );
    const expLayout = await evalJS(`getComputedStyle(document.querySelector('.gw-exp-main')).display`);
    assert.equal(expLayout, "grid", "Expected .gw-exp-main to use grid layout");
  }

  async function saveWithFormat(layerId, targetExt, captureShotPath = null) {
    await openSaveDialogFromLayer(layerId);
    await wait("select enhanced", () => evalJS(`!!document.querySelector('.zg-path-picker .gw-sel-trigger')`));
    await evalJS(`(() => {
      const trig = document.querySelector('.zg-path-picker .gw-sel-trigger');
      trig.click();
      return true;
    })()`);
    await wait("portal options visible", () =>
      evalJS(`!document.querySelector('#gw-sel-portal').hidden && document.querySelectorAll('#gw-sel-portal .gw-sel-opt').length >= 3`)
    );
    const optionTexts = await evalJS(`[...document.querySelectorAll('#gw-sel-portal .gw-sel-opt')].map(n => n.textContent.trim())`);
    if (captureShotPath) {
      const shot = await call("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(captureShotPath, Buffer.from(shot.data, "base64"));
    }
    await evalJS(`(() => {
      const opt = [...document.querySelectorAll('#gw-sel-portal .gw-sel-opt')].find(n => n.textContent.includes(${JSON.stringify(targetExt)}));
      if (!opt) throw Error('Missing format option: ' + ${JSON.stringify(targetExt)});
      opt.click();
      return true;
    })()`);
    await wait("target path updates to " + targetExt, () =>
      evalJS(`document.querySelector('[data-pp-selected-label]')?.textContent?.toLowerCase()?.endsWith(${JSON.stringify(targetExt)})`)
    );
    const chosenPath = await evalJS(`document.querySelector('[data-pp-selected-label]').textContent`);
    await evalJS(`(document.querySelector('[data-pp-confirm]').click(), true)`);
    await wait("Save PathPicker closes", () => evalJS(`!document.querySelector('.zg-path-picker')`));
    await wait("Saved file appears on disk: " + chosenPath, () => fs.existsSync(chosenPath));
    return { optionTexts, chosenPath };
  }

  const nav = await call("Page.navigate", { url: cfg.origin + "/" });
  if (nav.errorText) throw Error("Navigate error: " + nav.errorText);

  await wait("login ready", () => evalJS(`!!document.querySelector('#login-submit') && !document.querySelector('#login-screen').hidden && !!window.GeoWorkspace && !!window.GWSystem && !!window.GWPathPicker`));
  await evalJS(`(() => {
    document.querySelector('#login-user').value = ${JSON.stringify(cfg.username)};
    document.querySelector('#login-pass').value = ${JSON.stringify(cfg.password)};
    document.querySelector('#login-submit').click();
    return true;
  })()`);
  await wait("workstation ready", () => evalJS(`!document.querySelector('#app-shell')?.hidden && !document.querySelector('#app-shell')?.inert && !!window.GeoWorkspace?.state?.map`));
  trackLogs = true;

  await evalJS(`(async () => {
    await window.GWSystem.loadFiles([
      { path: ${JSON.stringify(cfg.gpkg)}, layer: "parcels" },
      { path: ${JSON.stringify(cfg.tif)} }
    ]);
    return true;
  })()`);

  await wait("vector and raster loaded", () =>
    evalJS(`
      (window.GeoWorkspace.state.layers || []).some(l => l.name === 'parcels') &&
      (window.GeoWorkspace.state.layers || []).some(l => l.kind === 'raster')
    `)
  );

  // Set light theme & explicit symbology color on parcels
  await evalJS(`(window.GWUI.setTheme("light"), true)`);
  await pause(450);
  const ids = await evalJS(`(() => {
    const s = window.GeoWorkspace.state;
    const vec = s.layers.find(l => l.name === 'parcels');
    const rst = s.layers.find(l => l.kind === 'raster');
    vec.color = '#e11d48';
    vec.opacity = 0.72;
    return { vecId: vec.id, rstId: rst.id };
  })()`);

  // 1. Save vector layer to .qlr (capturing open format dropdown screenshot!)
  const qlrRes = await saveWithFormat(ids.vecId, ".qlr", cfg.shotPath);
  assert.equal(qlrRes.optionTexts.length, 5, "Expected 5 vector layer formats, got: " + JSON.stringify(qlrRes.optionTexts));
  assert(fs.readFileSync(qlrRes.chosenPath, "utf-8").includes("<qlr>"), "Saved .qlr lacks <qlr> root");

  // 2. Save vector layer to .lyrx
  const lyrxRes = await saveWithFormat(ids.vecId, ".lyrx");
  const lyrxJson = JSON.parse(fs.readFileSync(lyrxRes.chosenPath, "utf-8"));
  assert.equal(lyrxJson.type, "CIMLayerDocument");

  // 3. Save vector layer to .qml (light) and .sld (dark theme check)
  const qmlRes = await saveWithFormat(ids.vecId, ".qml");
  assert(fs.readFileSync(qmlRes.chosenPath, "utf-8").includes("<qgis"), "Saved .qml lacks <qgis> root");

  await evalJS(`(window.GWUI.setTheme("dark"), true)`);
  await pause(350);
  const sldRes = await saveWithFormat(ids.vecId, ".sld");
  assert(fs.readFileSync(sldRes.chosenPath, "utf-8").includes("StyledLayerDescriptor"), "Saved .sld lacks StyledLayerDescriptor root");
  await evalJS(`(window.GWUI.setTheme("light"), true)`);
  await pause(250);

  // 4. Verify Raster offers 3 formats (.zglayer, .qlr, .lyrx — no vector style-only options)
  await openSaveDialogFromLayer(ids.rstId);
  await wait("raster select enhanced", () => evalJS(`!!document.querySelector('.zg-path-picker .gw-sel-trigger')`));
  await evalJS(`(document.querySelector('.zg-path-picker .gw-sel-trigger').click(), true)`);
  await wait("raster portal options visible", () => evalJS(`!document.querySelector('#gw-sel-portal').hidden`));
  const rstOpts = await evalJS(`[...document.querySelectorAll('#gw-sel-portal .gw-sel-opt')].map(n => n.textContent.trim())`);
  assert.equal(rstOpts.length, 3, "Expected 3 raster layer formats, got: " + JSON.stringify(rstOpts));
  await evalJS(`(document.querySelector('[data-pp-close]').click(), true)`);
  await wait("picker closed", () => evalJS(`!document.querySelector('.zg-path-picker')`));

  // 5. Remove original parcels and re-open BOTH .qlr and .lyrx cleanly via GWSystem.loadFile
  await evalJS(`(() => {
    const s = window.GeoWorkspace.state;
    const owner = window.GWDocuments.activeId;
    const vec = s.layers.find(l => l.name === 'parcels');
    window.GWDocuments.removeLayers(owner, [vec.id]);
    return true;
  })()`);
  await wait("original removed", () => evalJS(`!window.GeoWorkspace.state.layers.some(l => l.name === 'parcels')`));

  await evalJS(`window.GWSystem.loadFile(${JSON.stringify(qlrRes.chosenPath)})`);
  await wait("reloaded from .qlr", () => evalJS(`window.GeoWorkspace.state.layers.some(l => l.name === 'parcels' && l.color === '#e11d48')`));

  await evalJS(`(() => {
    const s = window.GeoWorkspace.state;
    const owner = window.GWDocuments.activeId;
    const vec = s.layers.find(l => l.name === 'parcels');
    window.GWDocuments.removeLayers(owner, [vec.id]);
    return true;
  })()`);
  await evalJS(`window.GWSystem.loadFile(${JSON.stringify(lyrxRes.chosenPath)})`);
  await wait("reloaded from .lyrx", () => evalJS(`window.GeoWorkspace.state.layers.some(l => l.name === 'parcels' && l.color === '#e11d48')`));

  assert.equal(errors.length, 0, "Page exceptions: " + JSON.stringify(errors));
  assert.equal(apiFailures.length, 0, "Layer definition API failures: " + JSON.stringify(apiFailures));
  ws.close();
  console.log("LAYER_DEFINITION_FORMATS_BROWSER_PASS");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
