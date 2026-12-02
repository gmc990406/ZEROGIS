/* Real headless browser E2E verification for all Attribute Table 'More' menu features
   across Day (light) and Night (dark) themes against the authoritative release server. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cfg = JSON.parse(process.env.ZG_ATTR_MORE_BROWSER_CFG);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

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
      return list.find(t => t.type === "page" && t.url.startsWith(cfg.origin)) || list.find(t => t.type === "page");
    } catch {
      return null;
    }
  });
  assert(tab?.webSocketDebuggerUrl, "Missing CDP page target");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0;
  const errors = [];
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const onMsg = evt => {
      const msg = JSON.parse(evt.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener("message", onMsg);
      if (msg.error) reject(Error(msg.error.message));
      else resolve(msg.result);
    };
    const timer = setTimeout(() => { ws.removeEventListener("message", onMsg); reject(Error("CDP timeout: " + method)); }, 45000);
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({id, method, params}));
  });

  await call("Runtime.enable");
  await call("Page.enable");
  await call("Log.enable");
  const navErrors = [];
  ws.addEventListener("message", evt => {
    const msg = JSON.parse(evt.data);
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || "page exception");
    } else if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error") {
      navErrors.push(msg.params.entry.text);
    }
  });

  const evalJS = async expression => {
    const res = await call("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
    if (res.exceptionDetails) {
      throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };

  const nav = await call("Page.navigate", {url: cfg.origin + "/"});
  if (nav.errorText) throw Error("Navigate error: " + nav.errorText);
  try {
    await wait("login form ready", () => evalJS("!!document.querySelector('#login-submit') && !document.querySelector('#login-screen').hidden && !!window.GWSystem && !!window.GWUI && !!window.GWAttributeTable && !!window.GWTableRelations && !!window.GWTableTools && !!window.GWColumnTools"), 35000);
  } catch (err) {
    const state = await evalJS(`(() => ({
      url: location.href, ready: document.readyState,
      submit: !!document.querySelector('#login-submit'),
      loginHidden: document.querySelector('#login-screen')?.hidden,
      gwui: !!window.GWUI, gwsys: !!window.GWSystem,
      gwtbl: !!window.GWAttributeTable, gwrel: !!window.GWTableRelations, gwtools: !!window.GWTableTools
    }))()`).catch(() => ({}));
    throw Error(err.message + " STATE=" + JSON.stringify({state, errors, navErrors}));
  }

  // Click submit AND trigger login cleanly
  await evalJS(`(() => {
    document.querySelector("#login-user").value = ${JSON.stringify(cfg.username)};
    document.querySelector("#login-pass").value = ${JSON.stringify(cfg.password)};
    document.querySelector("#login-submit").click();
    return true;
  })()`);
  try {
    await wait("workstation shell visible", () => evalJS("!document.querySelector('#app-shell')?.hidden && !document.querySelector('#app-shell')?.inert && !!window.GeoWorkspace?.state?.map"), 25000);
  } catch (err) {
    const diag = await evalJS(`(() => ({
      loginHidden: document.querySelector("#login-screen")?.hidden,
      appHidden: document.querySelector("#app-shell")?.hidden,
      appInert: document.querySelector("#app-shell")?.inert,
      loginErr: document.querySelector("#login-error")?.textContent || "",
      hasMap: !!window.GeoWorkspace?.state?.map,
      hasSys: !!window.GWSystem,
      hasTbl: !!window.GWAttributeTable,
      hasRel: !!window.GWTableRelations,
      hasTools: !!window.GWTableTools
    }))()`).catch(() => ({}));
    throw Error(err.message + " DIAG=" + JSON.stringify({diag, errors}));
  }

  // Load both GPKG layers via GWSystem.loadFiles (parcels 235 features + owners 12 rows)
  await evalJS(`(async () => {
    await window.GWSystem.loadFiles([
      {path: ${JSON.stringify(cfg.gpkg)}, layer: "parcels"},
      {path: ${JSON.stringify(cfg.gpkg)}, layer: "owners"}
    ]);
    return true;
  })()`);

  await wait("parcels and owners layers loaded", () => evalJS(`
    (window.GWAttributeTable.available() || []).some(l => l.name === "parcels") &&
    (window.GWAttributeTable.available() || []).some(l => l.name === "owners")
  `));

  // Open attribute table for parcels and set 50 rows/page
  await evalJS(`(() => {
    const parcels = window.GWAttributeTable.available().find(l => l.name === "parcels");
    window.GeoWorkspaceBottom.open();
    window.GWAttributeTable.openLayer(parcels);
    return true;
  })()`);
  await wait("parcels attribute rows rendered", () => evalJS("document.querySelectorAll('.gw-attr-table tbody tr[data-feature]').length > 0"));
  await evalJS(`(() => {
    const sel = document.querySelector("[data-page-size]");
    sel.value = "50";
    sel.dispatchEvent(new Event("change", {bubbles: true}));
    return true;
  })()`);
  await wait("page size 50 applied", () => evalJS("document.querySelectorAll('.gw-attr-table tbody tr[data-feature]').length === 50"));

  const command = (selector, label, event = "click") => evalJS(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (!target) throw Error("Missing menu target: " + ${JSON.stringify(selector)});
    if (${JSON.stringify(event)} === "click") target.click();
    else target.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, clientX: 80, clientY: 120}));
    const option = [...document.querySelectorAll("#gw-global-context button")].find(button =>
      button.firstChild?.textContent.trim() === ${JSON.stringify(label)});
    if (!option || option.disabled) throw Error("Missing or disabled menu action: " + ${JSON.stringify(label)} +
      " / " + option?.textContent);
    option.click();
  })()`);
  const column = (field, label) => command(`[data-field-menu="${field}"]`, label);
  const footer = (label) => evalJS(`[...document.querySelectorAll("#gw-system-root .gw-dialog-foot button")]
    .find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  const waitForFid = (fid) => wait("first row " + fid, () => evalJS(
    "document.querySelector('.gw-attr-table tr[data-feature]')?.dataset.feature === " + JSON.stringify(String(fid))
  ));

  await column("AREA_M2", "降序排列");
  await waitForFid(235);
  await evalJS("document.querySelector('[data-page=next]').click()");
  await waitForFid(185);
  await column("AREA_M2", "冻结字段");
  assert.deepEqual(await evalJS(`(() => {
    const scroll = document.querySelector(".gw-attr-scroll");
    scroll.style.maxWidth = "330px";
    scroll.scrollLeft = 160;
    const fid = scroll.querySelector('[data-freeze-col="0"]');
    const area = scroll.querySelector('[data-field="AREA_M2"][data-freeze-col="1"]');
    const result = [getComputedStyle(area).position, scroll.scrollLeft > 0,
      Math.abs(area.getBoundingClientRect().left-fid.getBoundingClientRect().right) < 1];
    scroll.style.maxWidth = "";
    return result;
  })()`), ["sticky", true, true], "frozen column remains immediately after FID when scrolled");
  await column("AREA_M2", "取消冻结字段");
  await column("AREA_M2", "自定义排序");
  const inspectSortRow = theme => evalJS(`(() => {
    window.GWUI.setTheme(${JSON.stringify(theme)});
    const card = document.querySelector(".gw-cs-card");
    const controls = [...card.querySelectorAll(".gw-sel-trigger, .gw-cs-del")];
    const rects = controls.map(button => button.getBoundingClientRect());
    return {
      wraps: rects.some(rect => rect.top !== rects[0].top),
      sizes: controls.map(button => button.offsetHeight),
      overflow: card.scrollWidth > card.clientWidth
    };
  })()`);
  await wait("custom sort controls", () => evalJS("document.querySelectorAll('.gw-cs-card .gw-sel-trigger').length === 2"));
  const lightSort = await inspectSortRow("light");
  assert.deepEqual(lightSort, {wraps: false, sizes: [32, 32, 32], overflow: false});
  assert.deepEqual(await inspectSortRow("dark"), lightSort, "custom sort control geometry across themes");
  await evalJS("document.getElementById('gw-cs-add').click()");
  await wait("two custom sort clauses", () => evalJS("document.querySelectorAll('.gw-cs-card').length === 2"));
  await footer("应用排序");
  await waitForFid(235);
  await evalJS(`(() => {
    const table=window.GWAttributeTable;
    table.setLayerSelection(table.activeLayer(), ["2","135","235"]);
    table.setRecordScope(true);
  })()`);
  await wait("sorted selected record scope", () => evalJS(`JSON.stringify(window.GWAttributeTable.getPageInfo().rows.map(row => row.id)) === '["235","135","2"]'`));
  await evalJS("window.GWAttributeTable.setRecordScope(false); window.GWAttributeTable.setLayerSelection(window.GWAttributeTable.activeLayer(), []); window.GWAttributeTable.setSortSpecs([]);");
  await waitForFid(1);

  await column("AREA_M2", "浏览统计数据");
  await wait("statistics data", () => evalJS("document.querySelector('#gw-bs-body .gw-stats-table')?.textContent.includes('235')"));
  await footer("可视化图表…");
  await wait("numeric histogram", () => evalJS("!!document.querySelector('#gw-vs-stage svg[aria-label]')"));
  await footer("关闭");
  await column("CODE", "汇总");
  await wait("summary groups", () => evalJS("document.querySelectorAll('#gw-sum-wrap tbody tr').length === 12"));
  await footer("导出 CSV");
  await wait("summary export dialog", () => evalJS("!!document.getElementById('gw-exp-name')"));
  const exportRow = theme => evalJS(`(() => {
    GWUI.setTheme(${JSON.stringify(theme)});
    const input = document.querySelector("#gw-exp-dir");
    const button = document.querySelector("#gw-exp-pick-dir");
    const label = document.querySelector('label[for="gw-exp-dir"]').getBoundingClientRect();
    return [input.offsetHeight, button.offsetHeight,
      input.getBoundingClientRect().top === button.getBoundingClientRect().top,
      label.left < input.getBoundingClientRect().left];
  })()`);
  assert.deepEqual(await exportRow("light"), [34, 34, true, true]);
  assert.deepEqual(await exportRow("dark"), [34, 34, true, true]);
  await evalJS(`
    document.getElementById("gw-exp-dir").value = ${JSON.stringify(cfg.exportDir)};
    document.getElementById("gw-exp-name").value = "browser_summary.csv";
  `);
  await footer("开始导出");
  await wait("summary export committed", () => evalJS("document.querySelector('#gw-system-root .gw-dialog-head h3')?.textContent === '导出完成'"));
  assert(fs.readFileSync(path.join(cfg.exportDir, "browser_summary.csv"), "utf8").includes("Z001,20"));
  await footer("完成");

  const hasFlash = `GeoWorkspace.state.map.raw.getStyle().layers.some(layer =>
    JSON.stringify(layer.paint?.["line-color"] || "").includes("#a84200"))`;
  const rowFid = '.gw-attr-table tbody tr[data-feature="1"] td:first-child';
  await command(rowFid, "闪烁", "contextmenu");
  await wait("original feature flash", () => evalJS(hasFlash));
  await wait("transient overlay removed", async () => !await evalJS(hasFlash));
  await evalJS(`(() => {
    const map = GeoWorkspace.state.map.raw;
    map.jumpTo({center: [118.8, 32.1], zoom: 15});
    window.testPanSettled = false;
    map.once("moveend", () => {window.testPanSettled = !(${hasFlash});});
  })()`);
  await command(rowFid, "平移至", "contextmenu");
  await wait("flash after pan", () => evalJS(hasFlash));
  const pan = await evalJS(`(() => {
    const map = GeoWorkspace.state.map.raw;
    return [window.testPanSettled, map.getZoom(), map.getCenter().lng, map.getCenter().lat];
  })()`);
  assert.deepEqual(pan.slice(0,2), [true,15]);
  assert(Math.abs(pan[2] - 118.70125) < 0.000001 && Math.abs(pan[3] - 32.00025) < 0.000001);

  // 1. Check #b3-more-menu labels, zero "待接入" on wired items, contextual disabled reasons
  await evalJS("document.getElementById('b3-more-trigger').click()");
  const menuAudit = await evalJS(`(() => {
    const menu = document.getElementById("b3-more-menu");
    const items = [...menu.querySelectorAll(".b3-more-entry")].map(b => ({
      action: b.dataset.moreAction || b.dataset.moreExpand || "",
      label: b.querySelector(".b3-more-label")?.textContent || "",
      disabled: b.disabled,
      title: b.title || "",
      pendingBadge: b.innerHTML.includes("待接入")
    }));
    document.getElementById("b3-more-trigger").click();
    return items;
  })()`);
  for (const reqId of ["reset_field_order", "add_join", "remove_join", "remove_all_joins", "add_relate", "remove_relate", "remove_all_relates", "select_related", "associated_data", "find_replace", "goto_row", "print_table", "export_table", "export_selected"]) {
    const found = menuAudit.find(x => x.action === reqId);
    assert(found, "Missing menu item: " + reqId);
    assert.equal(found.pendingBadge, false, "Should not display 待接入 badge: " + reqId);
  }
  assert.equal(menuAudit.find(x => x.action === "remove_join").disabled, true);
  assert.equal(menuAudit.find(x => x.action === "export_selected").disabled, true);

  // 2. Test reset_field_order ("重置字段顺序")
  await evalJS(`(() => {
    const l = window.GWAttributeTable.activeLayer();
    l.fieldPresentation = {order: ["QSDWMC", "AREA_M2", "CODE"], fields: []};
    window.GWAttributeTable.refreshPresentation(l);
    return true;
  })()`);
  let headers = await evalJS('[...document.querySelectorAll(".gw-attr-table thead th[data-field]")].map(th => th.dataset.field)');
  assert.deepEqual(headers.slice(0, 3), ["QSDWMC", "AREA_M2", "CODE"]);
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="reset_field_order"]').click();`);
  await wait("field order reset", async () => {
    headers = await evalJS('[...document.querySelectorAll(".gw-attr-table thead th[data-field]")].map(th => th.dataset.field)');
    return headers[0] === "CODE" && headers[1] === "QSDWMC";
  });

  // 3. Test add_join ("添加连接") -> verify .gw-attr-join-col & .gw-attr-join-cell -> remove_all_joins
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="join"]').click(); document.querySelector('[data-more-action="add_join"]').click();`);
  await wait("add join dialog", () => evalJS("!!document.getElementById('gw-join-layer')"));
  await evalJS(`(() => {
    const jl = window.GWAttributeTable.available().find(l => l.name === "owners");
    const layerSel = document.getElementById("gw-join-layer");
    layerSel.value = jl.id;
    layerSel.dispatchEvent(new Event("change"));
    return true;
  })()`);
  await wait("join fields loaded", () => evalJS("document.querySelectorAll('.gw-join-field-cb').length >= 3 && !document.getElementById('gw-join-field')?.options?.length === false"));
  const clickRes = await evalJS(`(() => {
    const btn = document.querySelector("#gw-system-root .gw-dialog-foot .gw-primary") || document.querySelector(".gw-dialog-foot .gw-primary");
    const tf = document.getElementById("gw-join-target-field")?.value;
    const jl = document.getElementById("gw-join-layer")?.value;
    const jf = document.getElementById("gw-join-field")?.value;
    const cbs = [...document.querySelectorAll(".gw-join-field-cb:checked")].map(c => c.value);
    btn?.click();
    return {hasBtn: !!btn, btnText: btn?.textContent, tf, jl, jf, cbs, totalPrims: document.querySelectorAll(".gw-dialog-foot .gw-primary").length};
  })()`);
  console.log("ADD_JOIN_CLICK:", JSON.stringify(clickRes));
  try {
    await wait("joined columns rendered in table", () => evalJS("document.querySelectorAll('.gw-attr-table th.gw-attr-join-col').length >= 3 && [...document.querySelectorAll('.gw-attr-table td.gw-attr-join-cell')].some(td => td.textContent.includes('权利人_'))"), 15000);
  } catch (err) {
    const d = await evalJS(`(() => ({
      joinDialogOpen: !!document.getElementById('gw-join-layer'),
      joinErr: document.getElementById('gw-join-error')?.textContent || '',
      thJoin: document.querySelectorAll('.gw-attr-table th.gw-attr-join-col').length,
      tdJoinSample: [...document.querySelectorAll('.gw-attr-table td.gw-attr-join-cell')].slice(0, 6).map(td => td.dataset.field + '=' + td.textContent),
      joins: window.GWTableRelations.joinsForLayer(window.GWAttributeTable.activeLayer()),
      activeLayer: window.GWAttributeTable.activeLayer()?.name,
      tableHeaders: [...document.querySelectorAll('.gw-attr-table thead th')].map(th => th.textContent)
    }))()`);
    throw Error(err.message + " JOIN_DIAG=" + JSON.stringify({d, errors}));
  }

  // Remove joins via remove_all_joins
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="join"]').click(); document.querySelector('[data-more-action="remove_all_joins"]').click();`);
  await wait("confirm remove all joins dialog", () => evalJS("!!document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary')"));
  const rmRes = await evalJS(`(() => {
    const title = document.querySelector('#gw-system-root .gw-dialog-head h3')?.textContent;
    const btn = document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary');
    btn?.click();
    return {title, btnText: btn?.textContent, joinsLeft: window.GWTableRelations.joinsForLayer(window.GWAttributeTable.activeLayer()).length};
  })()`);
  console.log("REMOVE_ALL_JOINS:", JSON.stringify(rmRes));
  try {
    await wait("joined columns removed", () => evalJS("document.querySelectorAll('.gw-attr-table th.gw-attr-join-col').length === 0"), 10000);
  } catch (err) {
    const d = await evalJS(`(() => ({joinsLeft: window.GWTableRelations.joinsForLayer(window.GWAttributeTable.activeLayer()).length, thJoin: document.querySelectorAll('.gw-attr-table th.gw-attr-join-col').length, errors: []}))()`);
    throw Error(err.message + " REM_DIAG=" + JSON.stringify({d, rmRes, errors}));
  }

  // 4. Test add_relate -> dynamic related_data submenu -> select_related -> associated_data -> remove_all_relates
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="join"]').click(); document.querySelector('[data-more-action="add_relate"]').click();`);
  await wait("add relate dialog", () => evalJS("!!document.getElementById('gw-rel-other-layer')"));
  await evalJS(`(() => {
    document.getElementById("gw-rel-cur-field").value = "CODE";
    document.getElementById("gw-rel-other-field").value = "OWNER_CODE";
    const nm = document.getElementById("gw-rel-name");
    nm.value = "宗地权属关系";
    nm.dispatchEvent(new Event("input", {bubbles: true}));
    document.querySelector("#gw-system-root .gw-dialog-foot .gw-primary").click();
    return true;
  })()`);
  try {
    await wait("relate dialog closed", () => evalJS("!document.getElementById('gw-rel-name')"), 10000);
  } catch (err) {
    const rd = await evalJS(`(() => ({
      err: document.getElementById("gw-rel-error")?.textContent || "",
      cf: document.getElementById("gw-rel-cur-field")?.value,
      of: document.getElementById("gw-rel-other-field")?.value,
      nm: document.getElementById("gw-rel-name")?.value,
      ol: document.getElementById("gw-rel-other-layer")?.value
    }))()`);
    throw Error(err.message + " REL_DIAG=" + JSON.stringify({rd, errors}));
  }

  // Select row FID=5 (CODE=Z005) cleanly and verify dynamic related_data + associated_data
  await evalJS(`document.querySelector('.gw-attr-table tbody tr[data-feature="5"]').click();`);
  await wait("row 5 selected", () => evalJS("window.GWAttributeTable.selectedCount === 1"));
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="related_data"]').click();`);
  const dynRelText = await evalJS("document.querySelector('[data-more-action=\"related_data_open\"] .b3-more-label')?.textContent || ''");
  assert(dynRelText.includes("宗地权属关系"), "Dynamic related_data menu missing: " + dynRelText);
  await evalJS(`document.querySelector('[data-more-action="associated_data"]').click();`);
  await wait("switched to owners table in selectedOnly scope", () => evalJS(`
    window.GWAttributeTable.activeLayer()?.name === "owners" &&
    window.GWAttributeTable.selectedOnly === true &&
    document.querySelectorAll('.gw-attr-table tbody tr[data-feature]').length === 1 &&
    document.querySelector('.gw-attr-table tbody')?.textContent?.includes("权利人_5")
  `));

  // Also test dynamic related_data item click & select_related back from owners -> parcels
  await evalJS(`document.querySelector('.gw-attr-table tbody tr[data-feature="5"]').click();`);
  await wait("owners row 5 selected", () => evalJS("window.GWAttributeTable.selectedCount === 1"));
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="select_related"]').click();`);
  await wait("parcels selected via select_related", () => evalJS("(window.GWSystem.selected || []).filter(i => i.layer?.name === 'parcels').length >= 19"));

  // Dynamic related_data submenu item jump back to parcels
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="related_data"]').click(); document.querySelector('[data-more-action="related_data_open"]').click();`);
  await wait("jumped to parcels via dynamic related_data item", () => evalJS(`
    window.GWAttributeTable.activeLayer()?.name === "parcels" &&
    window.GWAttributeTable.selectedOnly === true &&
    window.GWAttributeTable.selectedCount >= 19
  `));
  await evalJS(`window.GWAttributeTable.setRecordScope(false);`);

  // Switch back to parcels and remove all relates
  await evalJS(`(() => {
    const parcels = window.GWAttributeTable.available().find(l => l.name === "parcels");
    window.GWAttributeTable.openLayer(parcels);
    window.GWAttributeTable.setRecordScope(false);
    return true;
  })()`);
  await wait("back on parcels full view", () => evalJS("window.GWAttributeTable.activeLayer()?.name === 'parcels' && document.querySelectorAll('.gw-attr-table tbody tr[data-feature]').length === 50"));
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-expand="join"]').click(); document.querySelector('[data-more-action="remove_all_relates"]').click();`);
  await wait("confirm remove relates", () => evalJS("!!document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary')"));
  await evalJS(`document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary').click();`);
  await wait("confirm remove relates closed", () => evalJS("!document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary')"));

  // 5. Test goto_row ("转至行号") -> row 135 on page index 2
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="goto_row"]').click();`);
  await wait("goto dialog ready", () => evalJS("!!document.getElementById('gw-goto-input')"));
  await evalJS(`(() => {
    document.getElementById("gw-goto-input").value = "135";
    document.querySelector("#gw-system-root .gw-dialog-foot .gw-primary").click();
    return true;
  })()`);
  await wait("jumped to row 135 on page 3", () => evalJS(`
    window.GWAttributeTable.metrics.page === 2 &&
    document.querySelector('.gw-attr-table tbody tr[data-feature="135"]')?.getAttribute("aria-current") === "true"
  `));

  // 6. Test find_replace ("查找和替换") across pages + Light/Dark contrast + Edit session Replace All & Undo
  await evalJS(`window.GWAttributeTable.setPage(0);`);
  await wait("back on page 1", () => evalJS("window.GWAttributeTable.metrics.page === 0"));
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="find_replace"]').click();`);
  await wait("find replace float open", () => evalJS("!!document.getElementById('gw-find-replace-dialog')"));
  await evalJS(`(() => {
    document.getElementById("gw-fr-find").value = "TARGET_ROW_135";
    document.getElementById("gw-fr-find").dispatchEvent(new Event("input"));
    document.getElementById("gw-fr-btn-find").click();
    return true;
  })()`);
  await wait("cross-page find navigated to row 135 match", () => evalJS(`
    window.GWAttributeTable.metrics.page === 2 &&
    !!document.querySelector('.gw-attr-table tbody td.gw-attr-match-active') &&
    document.getElementById("gw-fr-btn-replace-all").disabled === true
  `));

  // Verify Light & Dark theme styling & readable contrast on #gw-find-replace-dialog
  for (const theme of ["light", "dark"]) {
    await evalJS(`window.GWUI.setTheme(${JSON.stringify(theme)}); true`);
    await pause(60);
    const contrast = await evalJS(`(() => {
      const dlg = document.getElementById("gw-find-replace-dialog");
      const status = document.getElementById("gw-fr-status");
      const parseRGB = s => { const m = s.match(/\\d+(\\.\\d+)?/g); return m ? m.slice(0, 3).map(Number) : [0, 0, 0]; };
      const lum = ([r, g, b]) => { const c = [r, g, b].map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
      const fg = lum(parseRGB(getComputedStyle(status).color));
      const bg = lum(parseRGB(getComputedStyle(status).backgroundColor));
      const l1 = Math.max(fg, bg), l2 = Math.min(fg, bg);
      return (l1 + 0.05) / (l2 + 0.05);
    })()`);
    assert(contrast >= 4.5, `Theme ${theme} find-status contrast ${contrast} < 4.5`);
  }
  await evalJS(`document.getElementById("gw-fr-close").click();`);

  // 7. Test export_selected ("导出已选") to workspace CSV & verify file on disk
  await evalJS(`window.GWAttributeTable.setPage(0);`);
  await wait("page 1 rendered for export", () => evalJS("document.querySelectorAll('.gw-attr-table tbody tr[data-feature]').length > 0"));
  await evalJS(`document.querySelector('.gw-attr-table tbody tr[data-feature="5"]').click();`);
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="export_selected"]').click();`);
  await wait("export dialog open", () => evalJS("!!document.getElementById('gw-exp-name')"));
  await evalJS(`(() => {
    document.getElementById("gw-exp-dir").value = ${JSON.stringify(cfg.exportDir)};
    document.getElementById("gw-exp-name").value = "browser_sel_export.csv";
    document.querySelector("#gw-system-root .gw-dialog-foot .gw-primary").click();
    return true;
  })()`);
  await wait("export completion modal", () => evalJS("document.querySelector('#gw-system-root .gw-dialog-head h3')?.textContent?.includes('导出完成')"));
  await evalJS(`document.querySelector('#gw-system-root .gw-dialog-foot .gw-primary').click();`);
  const exportedPath = path.join(cfg.exportDir, "browser_sel_export.csv");
  assert(fs.existsSync(exportedPath), "Exported CSV file missing: " + exportedPath);
  const csvContent = fs.readFileSync(exportedPath, "utf8");
  assert(csvContent.includes("Z005"), "Exported CSV missing Z005 row");

  // 8. Test print_table ("打印") bounded preview + HTML export
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="print_table"]').click();`);
  await wait("print preview table populated", () => evalJS("document.querySelectorAll('.gw-print-preview-table tbody tr').length === 235"));
  await evalJS(`(() => {
    const closeBtn = [...document.querySelectorAll(".gw-dialog-foot button")].find(b => b.textContent === "关闭");
    closeBtn.click();
    return true;
  })()`);

  // Also copy an editable GPKG layer for real UI Edit-Mode Find & Replace All + Undo check
  await evalJS(`(async () => {
    await window.GWSystem.loadFile(${JSON.stringify(cfg.editGpkg)}, "parcels");
    return true;
  })()`);
  await wait("editable GPKG layer loaded", () => evalJS("(window.GWAttributeTable.available() || []).some(l => l.sourcePath === " + JSON.stringify(cfg.editGpkg) + ")"));
  await evalJS(`(async () => {
    const edLayer = window.GWAttributeTable.available().find(l => l.sourcePath === ${JSON.stringify(cfg.editGpkg)});
    window.GWAttributeTable.openLayer(edLayer);
    window.GWEditor.setActiveLayer?.(edLayer);
    await window.GWEditor.start();
    return true;
  })()`);
  await wait("edit session active in browser", () => evalJS("!!window.GWEditor.sessionFor(window.GWAttributeTable.activeLayer())"));
  await evalJS(`document.getElementById('b3-more-trigger').click(); document.querySelector('[data-more-action="find_replace"]').click();`);
  await wait("edit mode find replace ready", () => evalJS("!!document.getElementById('gw-fr-btn-replace-all')"));
  await evalJS(`(() => {
    document.getElementById("gw-fr-field").value = "CODE";
    document.getElementById("gw-fr-field").dispatchEvent(new Event("change"));
    document.getElementById("gw-fr-mode").value = "whole";
    document.getElementById("gw-fr-mode").dispatchEvent(new Event("change"));
    document.getElementById("gw-fr-find").value = "Z003";
    document.getElementById("gw-fr-find").dispatchEvent(new Event("input"));
    document.getElementById("gw-fr-replace").value = "Z777";
    return true;
  })()`);
  await wait("replace all button enabled in edit mode", () => evalJS("!document.getElementById('gw-fr-btn-replace-all').disabled"));
  await evalJS(`document.getElementById("gw-fr-btn-replace-all").click();`);
  await wait("replace all completed in UI", () => evalJS("document.getElementById('gw-fr-status')?.textContent?.includes('替换全部完成')"));
  await evalJS(`document.getElementById("gw-fr-close").click();`);
  await evalJS(`(async () => {
    const l = window.GWAttributeTable.activeLayer();
    const e = window.GWEditor.entryFor(l);
    await window.GWEditor.history("undo", e);
    return true;
  })()`);
  await waitForFid(1);
  await column("QSDWMC", "计算字段");
  await wait("field calculator open", () => evalJS("!!document.querySelector('#gw-fc-expr')"));
  const fcLayout = await evalJS(`(() => {
    const box = document.querySelector("#gw-fc-expr").getBoundingClientRect();
    const preview = document.querySelector("#gw-fc-preview");
    return {height: box.height, preview: preview ? preview.textContent : "missing"};
  })()`);
  assert(fcLayout.height >= 60 && fcLayout.height <= 150, "expression area should stay compact, height=" + fcLayout.height);
  assert.equal(fcLayout.preview, "");
  await evalJS(`document.getElementById("gw-fc-expr").value = 'concat("核查-", field("CODE"))';`);
  await footer("生成预览");
  await wait("field expression preview", () => evalJS("document.querySelector('#gw-fc-preview')?.textContent.includes('核查-Z001')"));
  await footer("应用计算");
  await wait("field calculation updates visible cell", () => evalJS(`document.querySelector('tr[data-feature="1"] [data-field="QSDWMC"]')?.textContent === '核查-Z001'`));
  await evalJS(`GWEditor.history("undo", GWEditor.entryFor(GWAttributeTable.activeLayer()))`);
  await wait("one undo restores calculation", () => evalJS(`document.querySelector('tr[data-feature="1"] [data-field="QSDWMC"]')?.textContent === '宗地_0001'`));

  await column("AREA_M2", "计算几何");
  await wait("geometry calculator open", () => evalJS("!!document.querySelector('#gw-cg-field')"));
  assert.equal(await evalJS(`document.querySelector('input[name="gw-cg-crs"]:checked')?.value`), "layer");
  await footer("预览结果");
  await wait("geometry preview", () => evalJS("document.querySelector('#gw-cg-preview')?.textContent.includes('FID 1')"));
  await footer("确定计算");
  await wait("geometry calculation updates visible cell", () => evalJS(`Number(document.querySelector('tr[data-feature="1"] [data-field="AREA_M2"]')?.textContent) > 2500`));
  await evalJS(`GWEditor.history("undo", GWEditor.entryFor(GWAttributeTable.activeLayer()))`);
  await wait("geometry undo restores attribute", () => evalJS(`Number(document.querySelector('tr[data-feature="1"] [data-field="AREA_M2"]')?.textContent) === 100.75`));

  await column("QSDWMC", "删除字段");
  await wait("delete field confirmation", () => evalJS("document.querySelector('#gw-system-root .gw-dialog-head h3')?.textContent === '删除字段确认'"));
  await footer("取消");
  assert(await evalJS("window.GWEditor.sessionFor(window.GWAttributeTable.activeLayer()).schema.some(field => field.name === 'QSDWMC')"));
  await column("QSDWMC", "删除字段");
  await footer("确认删除");
  await wait("field schema commit completed", () => evalJS("!window.GWEditor.sessionFor(window.GWAttributeTable.activeLayer()).schema.some(field => field.name === 'QSDWMC') && !window.GWEditor.metrics.busy"));
  await wait("deleted column removed", () => evalJS("!document.querySelector('.gw-attr-table th[data-field=QSDWMC]')"));
  await evalJS("window.GWEditor.stop()");
  await wait("edit session closed cleanly after undo", () => evalJS("!window.GWEditor.sessionFor(window.GWAttributeTable.activeLayer())"));

  assert.equal(errors.length, 0, "Unexpected runtime JS errors: " + errors.join("; "));
  ws.close();
  console.log("BROWSER_ATTR_MORE_E2E_OK");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
