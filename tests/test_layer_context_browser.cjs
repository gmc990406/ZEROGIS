/* Exercise the Explorer layer menu on the authenticated release page via CDP. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const config = JSON.parse(process.env.ZG_LAYER_CONTEXT_TEST);
const graphicsOnly = process.env.ZG_DISK_GRAPHICS_ONLY === "1";
const literal = JSON.stringify;

async function wait(label, predicate, timeout = 25000) {
  const until = Date.now() + timeout;
  do {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < until);
  throw Error("Timed out: " + label);
}

async function main() {
  const tab = await wait("release browser tab", async () => {
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${config.cdpPort}/json/list`)).json();
      return tabs.find(item => item.type === "page" && item.url.startsWith(config.origin));
    } catch (error) {
      if (error instanceof TypeError) return null;
      throw error;
    }
  });
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map(), errors = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    pending.get(message.id)?.(message);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(Error("CDP timeout: " + method)); }, 70000);
    pending.set(requestId, message => {
      clearTimeout(timer);
      pending.delete(requestId);
      if (message.error) reject(Error(message.error.message));
      else resolve(message.result);
    });
    socket.send(literal({id: requestId, method, params}));
  });
  const evaluate = async expression => {
    const answer = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
    if (answer.exceptionDetails) throw Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
    return answer.result.value;
  };
  const click = async selector => {
    await wait(selector, () => evaluate(`(() => {const e=document.querySelector(${literal(selector)});return !!e?.getClientRects().length&&!e.disabled;})()`));
    await evaluate(`document.querySelector(${literal(selector)}).click()`);
  };
  const open = key => evaluate(`(() => {
    const layer=window.contextTestLayers[${literal(key)}];
    const row=document.querySelector('#layer-list .layer-row[data-layer="'+CSS.escape(layer.id)+'"]');
    if(!row)throw Error('Layer row is missing');
    row.dispatchEvent(new MouseEvent('contextmenu',{button:2,clientX:110,clientY:220,bubbles:true,cancelable:true}));
    return [...document.querySelectorAll('#gis-context-menu [role=menuitem]')].map(e=>e.innerText.trim());
  })()`);
  const menu = async name => {
    const result = await evaluate(`(() => {
      const button=[...document.querySelectorAll('#gis-context-menu [role=menuitem]')].find(e=>e.textContent.startsWith(${literal(name)}));
      if(!button||button.disabled) return false;
      button.click();return true;
    })()`);
    assert.ok(result, `Menu command enabled: ${name}`);
  };
  const theme = async setting => {
    await evaluate(`GWUI.setTheme(${literal(setting)})`);
    await open("vector");
    const png = await send("Page.captureScreenshot", {format:"png"});
    fs.writeFileSync(path.join(config.output, `layer-menu-${setting}.png`), Buffer.from(png.data, "base64"));
  };
  try {
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", {width:1920,height:1080,deviceScaleFactor:1,mobile:false});
    await send("Page.navigate", {url: config.origin + "/"});
    await wait("release login", () => evaluate("!!document.querySelector('#login-submit') && !!window.GWSystem"));
    await evaluate(`document.querySelector('#login-user').value=${literal(config.user)};document.querySelector('#login-pass').value=${literal(config.password)}`);
    await click("#login-submit");
    const mapReady = () => evaluate("!!window.GeoWorkspace?.state.map && !!window.GWAttributeTable && !document.querySelector('#app-shell').inert");
    try { await wait("map initialization", mapReady); }
    catch (error) {
      await send("Page.reload", {ignoreCache:true});
      try { await wait("authenticated map after reload", mapReady, 35000); }
      catch (reloadError) {
        const status = await evaluate(`({map:!!window.GeoWorkspace?.state?.map,
          authenticated:!!window.GeoWorkspace?.state?.csrf,
          loginError:document.querySelector('#login-error')?.textContent||'',
          hidden:document.querySelector('#app-shell')?.hidden})`);
        throw Error(reloadError.message + " " + literal({status, errors:errors.slice(-3)}));
      }
    }
    await evaluate(`(async () => {
      window.contextTestLayers={};
      for(const [key,file] of Object.entries(${literal(config.fixtures)})){
        if(${literal(graphicsOnly)}&&key!=='vector')continue;
        contextTestLayers[key]=(await GWSystem.loadFile(file)).layer;
      }
    })()`);

    if (!graphicsOnly) {
    const vector = (await open("vector")).join("\n");
    const table = (await open("table")).join("\n");
    const raster = (await open("raster")).join("\n");
    assert.match(vector,/打开属性表[\s\S]*另存为图层文件[\s\S]*可见比例范围[\s\S]*要素转图形/);
    assert.match(table,/打开属性表[\s\S]*数据\(D\)[\s\S]*连接和关联/);
    assert.doesNotMatch(table,/缩放至图层|可见比例范围|要素转图形|另存为图层文件/);
    assert.match(raster,/另存为图层文件[\s\S]*可见比例范围/);
    assert.doesNotMatch(raster,/属性表|连接和关联|选择\(S\)|CAD|要素转图形/);
    assert.doesNotMatch(vector + table + raster,/开始编辑|待移植/);

    await open("vector"); await menu("可见比例范围"); await menu("设置最小比例");
    const shown = () => evaluate("GeoWorkspace.state.map.hasLayer(GeoWorkspace.state.geo.get(contextTestLayers.vector.id))");
    assert.equal(await shown(), true);
    await evaluate("GeoWorkspace.state.map.zoomOut();true");
    assert.equal(await shown(), false);
    assert.equal(await evaluate("contextTestLayers.vector.visible"), true);
    await open("vector"); await menu("缩放至可见");
    assert.equal(await shown(), true);

    await open("vector"); await menu("另存为图层文件");
    await wait("unified path picker", () => evaluate("!!document.querySelector('[data-pp-save-name]')"));
    await evaluate(`(() => {const box=document.querySelector('[data-pp-save-name]');box.value=${literal(config.name)};box.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click("[data-pp-confirm]");
    const definition = path.join(config.workspace, config.name + ".zglayer");
    await wait("saved layer definition", () => fs.existsSync(definition));
    assert.equal(await evaluate(`(async () => (await fetch('/api/fs/layer-definition/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:${literal(definition)}})})).status)()`), 403);
    const restored = await evaluate(`(async () => {
      const added=(await GWSystem.loadFile(${literal(definition)})).layer;
      return {distinct:added.id!==contextTestLayers.vector.id,range:added.scaleRange,same:added.color===contextTestLayers.vector.color};
    })()`);
    assert.ok(restored.distinct && restored.same && restored.range.far > 0);

    await open("vector"); await menu("选择(S)"); await menu("全选(A)");
    await wait("selected source records", () => evaluate("GWAttributeTable.selectedCountFor(contextTestLayers.vector)===2"));
    await open("vector"); await menu("选择(S)"); await menu("打开显示所选要素的表");
    await wait("selected-only table", () => evaluate("GWAttributeTable.selectedOnly && GWAttributeTable.activeLayer()===contextTestLayers.vector"));
    await open("vector"); await menu("选择(S)"); await menu("切换选择");
    await wait("inverted full selection", () => evaluate("GWAttributeTable.selectedCountFor(contextTestLayers.vector)===0"));

    await open("table"); await menu("连接和关联"); await menu("连接(J)");
    await wait("join uses context target", () => evaluate("document.querySelector('.gw-rel-summary strong')?.textContent===contextTestLayers.table.name"));
    await evaluate("GWSystem.closeDialog()");
    }
    await open("vector"); await menu("要素转图形");
    await click('[role="dialog"][aria-label="要素转图形"] .gw-primary');
    async function saveDiskLayer(name) {
      await wait("graphics save picker", () => evaluate("!!document.querySelector('[data-pp-save-name]')"));
      await evaluate(`(() => {const box=document.querySelector('[data-pp-save-name]');box.value=${literal(name)};box.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await click("[data-pp-confirm]");
      await wait(name + " native load", () => evaluate(`GeoWorkspace.state.layers.some(l=>l.graphicsStorage&&l.nativeMvt&&l.sourcePath.endsWith(${literal(name + ".gpkg")}))`), 65000);
    }
    await saveDiskLayer(config.name + "_converted");
    assert.equal(await evaluate("GeoWorkspace.state.layers.find(l=>l.graphicsStorage).sourceCount"), 2);
    assert.equal(await evaluate("GeoWorkspace.state.layers.find(l=>l.graphicsStorage).features.length"), 0);
    const entered = await evaluate(`(() => {
      const button=[...document.querySelectorAll('#ribbon-content button')].find(e=>e.getClientRects().length&&!e.disabled&&
        (e.textContent.includes('添加图形图层')||e.dataset.command==='gis.ref-map.g3-a6'||e.dataset.command==='addgraphic'));
      if(button){button.click();return 'ribbon';}
      return GWExtensions.has('gis.ref-map.g3-a6')&&GWUI.invoke('gis.ref-map.g3-a6')?'registry':'unavailable';
    })()`);
    assert.notEqual(entered, "unavailable");
    process.stdout.write("Add Graphics Layer entry: " + entered + "\n");
    await click('[role="dialog"][aria-label="添加图形图层"] .gw-primary');
    await saveDiskLayer(config.name + "_empty");
    await evaluate(`window.contextTestLayers.disk=GeoWorkspace.state.layers.find(l=>l.sourcePath?.endsWith(${literal(config.name + "_empty.gpkg")}));true`);
    assert.equal(await evaluate("contextTestLayers.disk.sourceCount"), 0);
    assert.match((await open("disk")).join("\n"), /绘制图形/);
    await menu("绘制图形"); await menu("绘制点");
    await wait("disk drawing mode", () => evaluate("GeoWorkspace.state.draw==='point'"));
    await evaluate("GeoWorkspace.state.coords=[[118.8,32.05]];GeoWorkspace.finishDraw();true");
    await wait("point added to disk", () => evaluate("contextTestLayers.disk.sourceCount===1 && contextTestLayers.disk.features.length===0"));
    assert.equal(await evaluate("GWDocuments.captureSnapshot().documents.flatMap(d=>d.layers).filter(l=>l.graphics_storage).length"),2);

    await theme("light"); await theme("dark");
    assert.deepEqual(errors, []);
    process.stdout.write(graphicsOnly?"Release ribbon, layer conversion, disk drawing and graphics references passed\n":
      "Release layer menu, scale renderer, definition round-trip, selection, join target, and graphics passed\n");
  } finally { socket.close(); }
}

main().catch(error => { process.stderr.write(error.stack + "\n"); process.exitCode = 1; });
