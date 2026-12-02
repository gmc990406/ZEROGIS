/* Real headless browser E2E verification for Explorer context menu "属性(I)..."
 * and all Layer Properties tabs across vector, table, raster, graphic & missing layers,
 * in both Light (day) and Dark (night) themes against release server. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cfg = JSON.parse(process.env.ZG_LPROP_BROWSER_CFG);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function wait(label, check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await pause(75);
  }
  throw Error("Timed out waiting for: " + label);
}

function parseRgb(str) {
  const m = String(str || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLum([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(fgStr, bgStr) {
  const fg = parseRgb(fgStr);
  const bg = parseRgb(bgStr);
  if (!fg || !bg) return null;
  const l1 = relLum(fg);
  const l2 = relLum(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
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
  assert(tab?.webSocketDebuggerUrl, "Missing CDP page target");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 0;
  let trackLogs = false;
  const errors = [];
  const navErrors = [];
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
    } else if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error" && trackLogs) {
      const url = msg.params.entry.url || "";
      const txt = msg.params.entry.text || "";
      if (!url.includes("tile.openstreetmap.org") && !(txt.includes("ERR_CONNECTION_REFUSED") && !url.includes("127.0.0.1"))) {
        navErrors.push({ url, txt });
      }
    } else if (msg.method === "Network.responseReceived" && trackLogs) {
      const resp = msg.params.response;
      if (resp?.url?.includes("/api/layer/properties") && resp.status >= 400) {
        apiFailures.push({ url: resp.url, status: resp.status });
      }
    }
  });

  await call("Runtime.enable");
  await call("Page.enable");
  await call("Log.enable");
  await call("Network.enable");

  const evalJS = async (expression) => {
    const res = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };

  const rightClickAndOpenProperties = async (layerId) => {
    const pos = await evalJS(`(() => {
      const findRow = (id) => [...document.querySelectorAll('#layer-list .layer-row')].find(r =>
        r.dataset.layerId === id || r.dataset.layer === id || r.dataset.id === id || Object.values(r.dataset || {}).includes(id)
      );
      let row = findRow(${JSON.stringify(layerId)});
      if (!row) {
        document.querySelectorAll('#layer-list .tree-group-toggle, #layer-list [data-group-toggle]').forEach(b => b.click?.());
        row = findRow(${JSON.stringify(layerId)});
      }
      if (!row) {
        return { missing: true, rows: [...document.querySelectorAll('#layer-list .layer-row')].map(r => ({text: r.textContent.trim().slice(0,40), dataset: {...r.dataset}})) };
      }
      row.scrollIntoView({block: 'center'});
      const r = row.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), attr: {...row.dataset} };
    })()`);
    assert(pos && !pos.missing && pos.x !== undefined, "Layer row not found in Explorer for " + layerId + ": " + JSON.stringify(pos));
    await evalJS(`(() => {
      const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r =>
        r.dataset.layerId === ${JSON.stringify(layerId)} || r.dataset.layer === ${JSON.stringify(layerId)} || r.dataset.id === ${JSON.stringify(layerId)} || Object.values(r.dataset || {}).includes(${JSON.stringify(layerId)})
      );
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${pos.x}, clientY: ${pos.y}, button: 2 }));
      return true;
    })()`);
    await wait("context menu item 属性(I)...", () =>
      evalJS(`[...document.querySelectorAll('#gis-context-menu button')].some(b => b.textContent.includes('属性(I)'))`)
    );
    await evalJS(`(() => {
      const btn = [...document.querySelectorAll('#gis-context-menu button')].find(b => b.textContent.includes('属性(I)'));
      btn.click();
      return true;
    })()`);
    await wait("#gw-lprop-dialog visible", () => evalJS(`!!document.querySelector('#gw-lprop-dialog') && window.GWLayerProperties.isOpen()`));
    // Wait until backend inspection settles (status badge no longer warns "正在读取")
    await wait("properties metadata settled", () =>
      evalJS(`(() => {
        const badge = document.querySelector('#gw-lp-state-badge');
        return !!badge && !badge.textContent.includes('正在读取');
      })()`)
    );
  };

  const nav = await call("Page.navigate", { url: cfg.origin + "/" });
  if (nav.errorText) throw Error("Navigate error: " + nav.errorText);

  await wait("login form ready", () =>
    evalJS(`!!document.querySelector('#login-submit') && !document.querySelector('#login-screen').hidden && !!window.GWLayerProperties`)
  );

  await evalJS(`(() => {
    document.querySelector("#login-user").value = ${JSON.stringify(cfg.username)};
    document.querySelector("#login-pass").value = ${JSON.stringify(cfg.password)};
    document.querySelector("#login-submit").click();
    return true;
  })()`);

  await wait("workstation ready", () =>
    evalJS(`!document.querySelector('#app-shell')?.hidden && !document.querySelector('#app-shell')?.inert && !!window.GeoWorkspace?.state?.map`)
  );
  trackLogs = true;

  // Load vector + table from GPKG, plus local raster GeoTIFF
  await evalJS(`(async () => {
    await window.GWSystem.loadFiles([
      { path: ${JSON.stringify(cfg.gpkg)}, layer: "parcels" },
      { path: ${JSON.stringify(cfg.gpkg)}, layer: "owners" },
      { path: ${JSON.stringify(cfg.tif)}, rasterMode: "imagery" }
    ]);
    return true;
  })()`);

  await wait("layers rendered in state", () =>
    evalJS(`
      (window.GeoWorkspace.state.layers || []).some(l => l.name === 'parcels') &&
      (window.GeoWorkspace.state.layers || []).some(l => l.name === 'owners') &&
      (window.GeoWorkspace.state.layers || []).some(l => l.kind === 'raster')
    `)
  );

  // Add a local graphic layer and a missing restored snapshot layer to test all layer categories
  const ids = await evalJS(`(() => {
    const s = window.GeoWorkspace.state;
    const created = window.GeoWorkspace.createGraphicLayer?.("sketch_pts", "point");
    const graphic = created && created.id ? created : s.layers.find(l => l.localGraphic);
    if (graphic) {
      graphic.features.push({
        type: "Feature",
        id: 1,
        properties: { tag: "控制点A", elev: 12.5 },
        geometry: { type: "Point", coordinates: [118.78, 32.05] }
      });
    }
    const missing = {
      id: "missing-test-layer",
      name: "缺失工程层",
      kind: "polygon",
      visible: true,
      missing: true,
      readOnly: true,
      sourcePath: "C:\\\\missing\\\\lost_data.gdb",
      sourceLayer: "XZQ",
      crs: "EPSG:4326",
      sourceCrs: "EPSG:4490",
      features: []
    };
    s.layers.push(missing);
    window.GeoWorkspace.refresh();
    return {
      parcels: s.layers.find(l => l.name === "parcels")?.id,
      owners: s.layers.find(l => l.name === "owners")?.id,
      raster: s.layers.find(l => l.kind === "raster")?.id,
      graphic: graphic?.id,
      missing: missing.id,
      createdType: typeof created,
      allNames: s.layers.map(l => ({id: l.id, name: l.name, kind: l.kind, lg: !!l.localGraphic}))
    };
  })()`);
  assert(ids.parcels && ids.owners && ids.raster && ids.graphic && ids.missing, "Failed to register all test layer types: " + JSON.stringify(ids));

  // --- 1. Vector Layer via Right-Click -> 属性(I)... ---
  await evalJS(`(window.GWUI.setTheme("light"), true)`);
  await pause(450);
  await rightClickAndOpenProperties(ids.parcels);
  await pause(280);

  const vecInfo = await evalJS(`(() => {
    const dlg = document.querySelector('#gw-lprop-dialog');
    const txt = document.querySelector('#gw-lp-content').textContent;
    const navBtn = document.querySelector('.gw-lprop-nav-btn.is-active');
    const csNav = getComputedStyle(navBtn);
    const csDlg = getComputedStyle(dlg);
    const bodyBox = document.querySelector('.gw-lprop-shell').getBoundingClientRect();
    return {
      title: document.querySelector('#gw-lp-title').textContent,
      stateBadge: document.querySelector('#gw-lp-state-badge').textContent,
      hasPath: txt.includes('e2e_lprop.gpkg'),
      hasDriver: txt.includes('GPKG') || txt.includes('GeoPackage'),
      navFg: csNav.color,
      navBg: csNav.backgroundColor,
      dlgRadius: csDlg.borderRadius,
      dlgRect: dlg.getBoundingClientRect().toJSON(),
      shellWidth: bodyBox.width,
      shellHeight: bodyBox.height
    };
  })()`);
  assert(vecInfo.title.includes("parcels"), "Unexpected vector title: " + vecInfo.title);
  assert(vecInfo.hasPath, "Vector info tab missing path");
  assert.equal(vecInfo.dlgRadius, "12px", "Dialog must preserve 12px border radius");
  const lightNavContrast = contrastRatio(vecInfo.navFg, vecInfo.navBg);
  assert(lightNavContrast >= 4.5, "Light theme active nav contrast too low: " + lightNavContrast);

  if (cfg.shotLight) {
    const shot = await call("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(cfg.shotLight, Buffer.from(shot.data, "base64"));
  }

  // Tab 2: Source & CRS (WKT expand + RTree + Extent)
  await evalJS(`(document.querySelector('[data-lp-tab="source"]').click(), true)`);
  const srcCheck = await evalJS(`(() => {
    const expandBtn = document.querySelector('[data-lp-toggle-wkt]');
    const before = !!document.querySelector('pre.gw-lprop-pre');
    if (expandBtn) expandBtn.click();
    const after = document.querySelector('pre.gw-lprop-pre')?.textContent || "";
    const txt = document.querySelector('#gw-lp-content').textContent;
    return { hadWktBtn: !!expandBtn, before, hasWktText: after.includes('GEOGCRS') || after.includes('WGS 84'), hasExtent: txt.includes('西经') };
  })()`);
  assert(srcCheck.hadWktBtn && !srcCheck.before && srcCheck.hasWktText && srcCheck.hasExtent, "Source tab WKT/Extent check failed: " + JSON.stringify(srcCheck));

  // Tab 5: Fields & Relations + Search filter
  await evalJS(`(document.querySelector('[data-lp-tab="fields"]').click(), true)`);
  const fieldsCheck = await evalJS(`(() => {
    const totalRows = document.querySelectorAll('#gw-lp-content tbody tr').length;
    const filter = document.querySelector('#gw-lp-field-filter');
    filter.value = 'zddm';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    const filteredRows = [...document.querySelectorAll('#gw-lp-content .gw-lprop-card:first-child tbody tr')];
    return { totalRows, filteredCount: filteredRows.length, firstRowText: filteredRows[0]?.textContent || "" };
  })()`);
  assert(fieldsCheck.totalRows >= 2 && fieldsCheck.filteredCount === 1 && fieldsCheck.firstRowText.includes("zddm"), "Fields filter failed: " + JSON.stringify(fieldsCheck));

  // Tab 3 & 4: Edit Symbology + ScaleRange + Labeling -> Apply -> Verify live state -> OK
  await evalJS(`(document.querySelector('[data-lp-tab="symbology"]').click(), true)`);
  await evalJS(`(() => {
    const nameIn = document.querySelector('#gw-lp-name');
    nameIn.value = '宗地属性编辑版';
    nameIn.dispatchEvent(new Event('input', { bubbles: true }));
    const sm = document.querySelector('#gw-lp-scale-mode');
    sm.value = 'range';
    sm.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await evalJS(`(() => {
    const near = document.querySelector('#gw-lp-scale-near');
    const far = document.querySelector('#gw-lp-scale-far');
    near.value = '500'; near.dispatchEvent(new Event('input', { bubbles: true }));
    far.value = '150000'; far.dispatchEvent(new Event('input', { bubbles: true }));
    const op = document.querySelector('#gw-lp-opacity');
    op.value = '65'; op.dispatchEvent(new Event('input', { bubbles: true }));
    const col = document.querySelector('#gw-lp-color-hex');
    col.value = '#ef4444'; col.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);

  await evalJS(`(document.querySelector('[data-lp-tab="labeling"]').click(), true)`);
  await evalJS(`(() => {
    const en = document.querySelector('#gw-lp-lbl-enabled');
    en.checked = true; en.dispatchEvent(new Event('change', { bubbles: true }));
    const fld = document.querySelector('#gw-lp-lbl-field');
    fld.value = 'zddm'; fld.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#gw-lp-apply-btn').click();
    return true;
  })()`);

  await wait("apply button returns disabled after commit", () => evalJS(`document.querySelector('#gw-lp-apply-btn')?.disabled === true`));
  const afterApply = await evalJS(`(() => {
    const l = window.GeoWorkspace.state.layers.find(x => x.id === ${JSON.stringify(ids.parcels)});
    return {
      name: l.name,
      opacity: l.opacity,
      color: l.color,
      scaleRange: l.scaleRange,
      labeling: l.labeling,
      treeHasNewName: [...document.querySelectorAll('#layer-list .layer-row')].some(r =>
        (r.dataset.layerId === l.id || r.dataset.layer === l.id || r.dataset.id === l.id || Object.values(r.dataset || {}).includes(l.id)) &&
        r.textContent?.includes('宗地属性编辑版')
      )
    };
  })()`);
  assert.equal(afterApply.name, "宗地属性编辑版");
  assert.equal(afterApply.opacity, 0.65);
  assert.equal(afterApply.color, "#ef4444");
  assert.deepEqual(afterApply.scaleRange, { mode: "range", near: 500, far: 150000 });
  assert.equal(afterApply.labeling?.enabled, true);
  assert.equal(afterApply.labeling?.field, "zddm");
  assert(afterApply.treeHasNewName, "Layer tree should reflect renamed layer");

  await evalJS(`(document.querySelector('#gw-lp-ok-btn').click(), true)`);
  await wait("dialog closed on OK", () => evalJS(`!window.GWLayerProperties.isOpen()`));

  // --- 2. Standalone Table Layer via Right-Click -> 属性(I)... ---
  await rightClickAndOpenProperties(ids.owners);
  const tableCheck = await evalJS(`(() => {
    const badge = document.querySelector('#gw-lp-type-badge').textContent;
    document.querySelector('[data-lp-tab="labeling"]').click();
    const lblMsg = document.querySelector('#gw-lp-content').textContent;
    document.querySelector('[data-lp-tab="fields"]').click();
    const fieldsTxt = document.querySelector('#gw-lp-content').textContent;
    return { badge, lblMsg, fieldsTxt };
  })()`);
  assert(tableCheck.badge.includes("属性表"), "Expected table badge, got: " + tableCheck.badge);
  assert(tableCheck.lblMsg.includes("无法放置地图标注"), "Expected non-spatial table labeling notice");
  assert(tableCheck.fieldsTxt.includes("owner_name"), "Table fields missing owner_name");
  await evalJS(`(window.GWLayerProperties.close(), true)`);

  // --- 3. Raster GeoTIFF Layer + Dark Theme Geometry & Contrast Check ---
  await evalJS(`(window.GWUI.setTheme("dark"), true)`);
  await wait("dark theme applied", () => evalJS(`document.documentElement.dataset.gwTheme === "dark"`));
  await pause(450);
  await rightClickAndOpenProperties(ids.raster);
  await pause(280);

  const rasterDark = await evalJS(`(() => {
    const dlg = document.querySelector('#gw-lprop-dialog');
    const navBtn = document.querySelector('.gw-lprop-nav-btn.is-active');
    const csNav = getComputedStyle(navBtn);
    const navFg = csNav.color;
    const navBg = csNav.backgroundColor;
    const dlgRect = dlg.getBoundingClientRect().toJSON();
    const bodyBox = document.querySelector('.gw-lprop-shell').getBoundingClientRect();
    const badge = document.querySelector('#gw-lp-type-badge').textContent;
    const bandTab = document.querySelector('[data-lp-tab="fields"]');
    const bandTabLabel = bandTab.querySelector('.gw-lprop-nav-label')?.textContent?.trim() || bandTab.textContent.trim();
    const bandTabCount = bandTab.querySelector('.gw-lprop-nav-count')?.textContent?.trim() || '';
    bandTab.click();
    const bandsTxt = document.querySelector('#gw-lp-content').textContent;
    document.querySelector('[data-lp-tab="source"]').click();
    const srcTxt = document.querySelector('#gw-lp-content').textContent;
    document.querySelector('[data-lp-tab="symbology"]').click();
    const op = document.querySelector('#gw-lp-opacity');
    op.value = '50'; op.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      badge,
      bandTabLabel,
      bandsTxt,
      srcTxt,
      navFg,
      navBg,
      dlgRect,
      shellWidth: bodyBox.width,
      shellHeight: bodyBox.height
    };
  })()`);
  assert(rasterDark.badge.includes("栅格"), "Expected raster badge: " + rasterDark.badge);
  assert.equal(rasterDark.bandTabLabel, "波段与栅格");
  assert(rasterDark.bandsTxt.includes("Red") && rasterDark.bandsTxt.includes("Byte"), "Raster bands missing Red/Byte");
  assert(rasterDark.srcTxt.includes("16 × 16") || rasterDark.srcTxt.includes("像素尺寸"), "Raster dimensions missing in source tab");

  if (cfg.shotDark) {
    const shot = await call("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(cfg.shotDark, Buffer.from(shot.data, "base64"));
  }

  const darkNavContrast = contrastRatio(rasterDark.navFg, rasterDark.navBg);
  assert(darkNavContrast >= 4.5, "Dark theme active nav contrast too low: " + darkNavContrast + " fg=" + rasterDark.navFg + " bg=" + rasterDark.navBg);
  assert(Math.abs(vecInfo.dlgRect.width - rasterDark.dlgRect.width) <= 2, "Dialog width shifted across themes: light=" + JSON.stringify(vecInfo.dlgRect) + " dark=" + JSON.stringify(rasterDark.dlgRect));
  assert(Math.abs(vecInfo.dlgRect.height - rasterDark.dlgRect.height) <= 2, "Dialog height shifted across themes: light=" + vecInfo.dlgRect.height + " dark=" + rasterDark.dlgRect.height);
  assert(Math.abs(vecInfo.shellWidth - rasterDark.shellWidth) <= 2, "Shell width shifted across themes: light=" + vecInfo.shellWidth + " dark=" + rasterDark.shellWidth);

  await evalJS(`(document.querySelector('#gw-lp-ok-btn').click(), true)`);
  await wait("raster dialog closed", () => evalJS(`!window.GWLayerProperties.isOpen()`));
  const rasterOpacity = await evalJS(`window.GeoWorkspace.state.layers.find(l => l.id === ${JSON.stringify(ids.raster)})?.opacity`);
  assert.equal(rasterOpacity, 0.5, "Raster opacity failed to persist");

  // --- 4. Local Graphic Layer + Missing Restored Layer + Escape Close ---
  await rightClickAndOpenProperties(ids.graphic);
  const gfxTxt = await evalJS(`document.querySelector('#gw-lp-content').textContent`);
  assert(gfxTxt.includes("本地图形"), "Expected local graphic summary");
  await evalJS(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
  await wait("Escape closes dialog", () => evalJS(`!window.GWLayerProperties.isOpen()`));

  await rightClickAndOpenProperties(ids.missing);
  const missCheck = await evalJS(`(() => {
    const badge = document.querySelector('#gw-lp-state-badge').textContent;
    const banner = document.querySelector('.gw-lprop-status-banner')?.textContent || '';
    return { badge, banner };
  })()`);
  assert(missCheck.badge.includes("源缺失") && missCheck.banner.includes("未找到原数据源"), "Missing layer banner mismatch: " + JSON.stringify(missCheck));
  await evalJS(`(window.GWLayerProperties.close(), true)`);

  assert.equal(errors.length, 0, "Page JS exceptions encountered: " + JSON.stringify(errors));
  assert.equal(apiFailures.length, 0, "API /api/layer/properties failures: " + JSON.stringify(apiFailures));
  assert.equal(navErrors.length, 0, "Console errors encountered: " + JSON.stringify(navErrors));
  ws.close();
  console.log("LAYER_PROPERTIES_BROWSER_E2E_PASS");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
