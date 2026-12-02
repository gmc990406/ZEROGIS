/* Run against the official application's authenticated service and production page. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cfg = JSON.parse(process.env.ZG_ATTRIBUTE_TABLE_BROWSER_TEST);
const output = process.argv[2];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function wait(label, check, timeout = 35000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await pause(80);
  } while (Date.now() < deadline);
  throw Error("Timed out: " + label);
}

async function main() {
  const tab = await wait("official WebView2 page", async () => {
    try {
      const tabs = await (await fetch("http://127.0.0.1:" + cfg.cdpPort + "/json/list")).json();
      return tabs.find(item => item.type === "page" && item.url.startsWith(cfg.origin));
    } catch (error) {
      if (error instanceof TypeError) return null;
      throw error;
    }
  });
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let serial = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const receive = event => {
      const reply = JSON.parse(event.data);
      if (reply.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      if (reply.error) reject(Error(reply.error.message));
      else resolve(reply.result);
    };
    const timer = setTimeout(() => {
      socket.removeEventListener("message", receive);
      reject(Error("CDP timeout: " + method));
    }, 85000);
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const reply = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
    if (reply.exceptionDetails)
      throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  };
  const click = async selector => {
    const query = JSON.stringify(selector);
    await wait(selector, () => evaluate(`(() => {
      const element = document.querySelector(${query});
      return !!element?.getClientRects().length && !element.disabled;
    })()`));
    await evaluate(`document.querySelector(${query}).click(); true`);
  };
  const visibleFids = () => evaluate(
    '[...document.querySelectorAll(".gw-attr-table tr[data-feature]")].map(row => row.dataset.feature)');
  const pageReady = page => evaluate(
    `GWAttributeTable.metrics.page===${page - 1} && !GWAttributeTable.metrics.loading && ` +
    "!!document.querySelector('.gw-attr-table tr[data-feature]')");
  const goToPage = pageNumber => evaluate(`(() => {
    const page=document.querySelector("[data-page-number]");page.value=${JSON.stringify(String(pageNumber))};
    page.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));return true;
  })()`);
  const holdAttributeRead = () => evaluate(`(() => {
    const fetchPage=window.fetch;
    window.fetch=(url,options)=>{
      if(url!=="/api/fs/attributes" || options?.method!=="POST")return fetchPage(url,options);
      window.fetch=fetchPage;
      return new Promise((resolve,reject)=>{
        window.finishAttributeRead=(fail=false)=>{
          delete window.finishAttributeRead;
          if(fail)reject(new Error("测试属性读取失败"));
          else fetchPage(url,options).then(resolve,reject);
        };
      });
    };
    return true;
  })()`);
  const extent = () => evaluate(
    'JSON.stringify([GeoWorkspace.state.map.raw.getCenter().toArray(), GeoWorkspace.state.map.raw.getZoom()])');
  const screenshot = async theme => {
    const clip = await evaluate(`(() => {
      const dock = document.querySelector("#bottom-dock").getBoundingClientRect();
      return {x: dock.x, y: dock.y, width: dock.width, height: dock.height, scale: 1};
    })()`);
    const image = await send("Page.captureScreenshot", {format: "png", clip, fromSurface: true});
    fs.writeFileSync(path.join(output, "attribute-" + theme + ".png"), Buffer.from(image.data, "base64"));
  };
  try {
    const errors = [];
    socket.addEventListener("message", event => {
      const payload = JSON.parse(event.data);
      if (payload.method === "Runtime.exceptionThrown") {
        const error = payload.params.exceptionDetails;
        errors.push({message:error.exception?.description||error.text, url:error.url});
      }
    });
    await send("Runtime.enable");
    await send("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"no-preference"}]});
    const navigation = await send("Page.navigate", {url:cfg.origin + "/"});
    if (navigation.errorText) throw Error("Could not navigate to the production page: " + navigation.errorText);
    const loginVisible = () => evaluate(
      "!!document.querySelector('#login-submit')?.getClientRects().length && !!window.GWSystem");
    try {
      await wait("login form", loginVisible, 10000);
    } catch (error) {
      await send("Page.reload", {ignoreCache:true});
      try {
        await wait("login form after reload", loginVisible, 22000);
      } catch (reloadError) {
        const state = await evaluate("({url:location.href,title:document.title,ready:document.readyState,length:document.body?.textContent?.length,submit:!!document.querySelector('#login-submit'),system:!!window.GWSystem,ui:!!window.GWUI})");
        throw Error(reloadError.message + " " + JSON.stringify({state,errors:errors.slice(-6)}));
      }
    }
    await evaluate(`document.querySelector('#login-user').value=${JSON.stringify(cfg.user)};
      document.querySelector('#login-pass').value=${JSON.stringify(cfg.password)}; true`);
    await click("#login-submit");
    const mapReady = () => evaluate("!!window.GeoWorkspace?.state.map && !!window.GWAttributeTable && !document.querySelector('#app-shell').inert");
    try {
      await wait("initialized map", mapReady, 22000);
    } catch (error) {
      await send("Page.reload", {ignoreCache: true});
      try {
        await wait("initialized map after authenticated reload", mapReady, 55000);
      } catch (reloadError) {
        const detail = await evaluate(`(() => {
          const status=document.querySelector("#login-error");
          return {map:!!window.GeoWorkspace?.state.map,table:!!window.GWAttributeTable,
                  error:status?.hidden?"":status?.textContent};
        })()`);
        throw Error(reloadError.message+" "+JSON.stringify(detail));
      }
    }
    assert.equal(await evaluate("document.querySelector('#bottom-dock') === null"), true);

    const read = await evaluate(`(async () => {
      const source = ${JSON.stringify(cfg.source)};
      const get = async (layer, page, pageSize, after = null) => {
        const start = performance.now();
        const body = await GWSystem.api("/api/fs/attributes", {method:"POST",data:{
          path:source,layer,page,pageSize,after,epoch:"a"+crypto.randomUUID().replace(/-/g,"")
        }});
        return {count:body.count,ids:body.rows.map(x=>x.id),after:body.nextCursor,
          page:body.page,ms:Math.round(performance.now()-start)};
      };
      const first=await get("DBZD",0,100);
      const next=await get("DBZD",1,100,first.after);
      const last=await get("DBZD",Math.ceil(first.count/100)-1,100);
      const requested=${JSON.stringify(cfg.selectionLayer || "DJZQ")};
      const sample=await get(requested,0,50);
      return {first,next,last,layer:requested,selectionCount:sample.count};
    })()`);
    assert.equal(read.first.ids.length, 100);
    assert.equal(read.next.ids.length, 100);
    assert.equal(read.last.ids.length, read.first.count - read.last.page * 100);
    assert.ok(read.first.after !== null && read.first.after !== undefined);
    assert.ok(BigInt(read.next.ids[0]) > BigInt(read.first.ids.at(-1)));
    assert.ok(BigInt(read.last.ids[0]) > BigInt(read.next.ids.at(-1)));

    await evaluate(`GWSystem.loadFile(${JSON.stringify(cfg.source)},${JSON.stringify(read.layer)}).then(()=>true)`);
    await wait("native vector layer", () => evaluate(
      "!!GeoWorkspace.state.layer?.nativeRegistration?.id && !GeoWorkspace.state.map.raw.isMoving()"));
    await evaluate("GeoWorkspaceBottom.open('attributes'); true");
    if (cfg.watchdogInvert) {
      await evaluate(`GWAttributeTable.openLayer(GeoWorkspace.state.layers.find(layer=>layer.sourceLayer===${JSON.stringify(read.layer)}));true`);
    }
    await wait("first rendered table page", async () => (await visibleFids()).length);
    if (cfg.watchdogInvert) {
      const expected = cfg.watchdogInvert.liveCount;
      const excluded = cfg.watchdogInvert.deletedFids;
      const outputs = [];
      for (const editing of [false, true]) {
        if (editing) {
          await evaluate("void GWEditor.start();true");
          await wait("FileGDB edit session opened", () => evaluate(
            "GWEditor.sessionFor(GWAttributeTable.activeLayer())?.state==='clean' && !GeoWorkspaceTasks.mapBusy"), 90000);
          await wait("editing table ready", () => evaluate("!GWAttributeTable.metrics.loading"));
        }
        const first = (await visibleFids())[0];
        const position = await extent();
        await click(".gw-attr-table tr[data-feature] td");
        await wait("one initial FID selected", () => evaluate("GWAttributeTable.selectedCount===1"));
        const started = Date.now();
        await click("[data-attr-selection-action=switch-selection]");
        await wait("entire FileGDB inversion applied", () => evaluate(
          `GWAttributeTable.selectedCount===${expected - 1} && !GeoWorkspaceTasks.mapBusy`), 90000);
        const elapsedMs = Date.now() - started;
        assert.equal(await evaluate(
          `(()=>{const ids=new Set(GWAttributeTable.getSelected());return ${JSON.stringify([first, ...excluded])}.every(id=>!ids.has(id));})()`), true);
        assert.equal(await extent(), position);
        await click("[data-attr-selection-action=switch-selection]");
        await wait("second inversion restores original FID", () => evaluate(
          `GWAttributeTable.selectedCount===1 && GWAttributeTable.getSelected()[0]===${JSON.stringify(first)} && !GeoWorkspaceTasks.mapBusy`), 90000);
        outputs.push({editing, selected:expected - 1, elapsedMs, restored:first});
      }
      await evaluate("GWEditor.stop().then(()=>true)");
      await wait("FileGDB edit session closed", () => evaluate("!GWEditor.sessionFor(GWAttributeTable.activeLayer())"));
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({layer:read.layer, reported:read.selectionCount, live:expected, excluded, runs:outputs}));
      return;
    }
    const toolbar = await evaluate("Array.from(document.querySelector('.b3-work-main').children, group=>Array.from(group.querySelectorAll('button'),button=>button.textContent.trim()))");
    assert.deepEqual(toolbar, [
      ["全部记录", "仅显示已选"],
      ["字段", "字段能力", "字段管理"],
      ["按属性选择", "按位置选择", "缩放至选择", "切换选择", "清除选择"]
    ]);
    const structuralChecks = await evaluate("(() => {const work=document.querySelector('.b3-work-main');return {dividers:[...work.children].filter(group=>parseFloat(getComputedStyle(group).borderLeftWidth)>0&&group.classList.contains('b3-command-group')).length,fieldManagerDisabled:work.querySelector('[data-attr-selection-action=field-management]').disabled,hasEditorBar:!!document.querySelector('#bottom-panel-body .gw-editor-tablebar')};})()");
    assert.deepEqual(structuralChecks, {dividers:2, fieldManagerDisabled:true, hasEditorBar:false});
    await click("[data-attr-selection-action=field-capability]");
    await wait("original source field capabilities", () => evaluate("document.querySelectorAll('#gw-attribute-field-capabilities tbody tr').length>9"));
    assert.match(await evaluate("document.querySelector('#gw-attribute-field-capabilities').textContent"), /OpenFileGDB.*原始标识/);
    await click('[aria-label="字段能力"] [data-dlg-close]');
    await click("[data-attr-selection-action=select-by-location]");
    assert.equal(await evaluate("GWInteraction.activeCommand"),"attribute.select-by-location");
    assert.equal(await evaluate("document.querySelector('#gw-spatial-target').dataset.layerId===GWAttributeTable.activeLayer().id && !document.querySelector('#gw-spatial-target').matches('select')"), true);
    await click('[aria-label="按位置选择"] [data-dlg-close]');
    assert.equal(await evaluate("document.querySelector('[data-attr-selection-action=switch-selection]').disabled"), false);
    const selectedFirst = (await visibleFids())[0];
    const beforeInvert = await extent();
    await click(".gw-attr-table tr[data-feature] td");
    await click("[data-attr-selection-action=switch-selection]");
    await wait("whole-source complement applied", () => evaluate(
      `GWAttributeTable.selectedCount===${read.selectionCount - 1} &&
      GWSystem.selected.length===${read.selectionCount - 1} &&
      !GWAttributeTable.getSelected().includes(${JSON.stringify(selectedFirst)}) &&
      !GeoWorkspaceTasks.mapBusy`), 90000);
    assert.equal(await extent(), beforeInvert);
    await click("[data-attr-selection-action=clear]");
    await wait("whole-source selection cleared", () => evaluate(
      "GWAttributeTable.selectedCount===0 && GWSystem.selected.length===0"));
    assert.equal(await extent(), beforeInvert);
    await click("#b3-more-trigger");
    assert.equal(await evaluate("!!document.querySelector('#b3-more-menu [data-more-action=copy_selected]')"), true);
    await click("#b3-more-trigger");
    await evaluate(`(() => {
      const size=document.querySelector("[data-page-size]");
      size.value="50";size.dispatchEvent(new Event("change",{bubbles:true}));return true;
    })()`);
    await wait("50 rows", async () => (await visibleFids()).length === 50);
    const fid = (await visibleFids())[0];
    const position = await extent();
    await evaluate(`GWSystem.selectFeature(GWAttributeTable.activeLayer(),{id:Number(${JSON.stringify(fid)})}); true`);
    await wait("map selection shown on the row", () => evaluate(
      "document.querySelector('.gw-attr-table tr[data-feature]').getAttribute('aria-selected')==='true'"));
    assert.equal(await extent(), position);
    assert.match(await evaluate("document.querySelector('.gw-attr-selection-count').textContent"), /本页已选 1 条/);
    assert.equal(await evaluate("document.querySelector('[data-attr-selection-action=locate]').disabled"), false);

    const originalRows = await visibleFids();
    await holdAttributeRead();
    await goToPage(2);
    const waitStyle = () => evaluate(`(() => {
      const cover=document.querySelector('#bottom-panel-body > .gw-attr-read-overlay[role=status]');
      const table=cover.previousElementSibling;
      const spinner=cover.querySelector('.gw-spinner');
      const {width,height,x,y}=cover.getBoundingClientRect();
      const body=cover.parentElement.getBoundingClientRect();
      const css=getComputedStyle(cover);
      const close=document.querySelector('#bottom-close').getBoundingClientRect();
      return {message:cover.textContent,locked:table.inert&&table.getAttribute('aria-busy')==='true',
        fillsBody:width>0&&height>0&&width===body.width&&height===body.height&&x===body.x&&y===body.y,
        blocksTable:cover.contains(document.elementFromPoint(x+width/2,y+height/2)),
        closeAvailable:!!document.elementFromPoint(close.x+close.width/2,close.y+close.height/2)?.closest('#bottom-close'),
        blur:css.backdropFilter,background:css.backgroundColor,ink:css.color,
        animation:getComputedStyle(spinner).animationName};
    })()`);
    const lightWait = await waitStyle();
    assert.match(lightWait.message, /正在读取第 2 页属性记录/);
    assert.deepEqual([lightWait.locked,lightWait.fillsBody,lightWait.blocksTable,lightWait.closeAvailable], [true,true,true,true]);
    assert.equal(lightWait.blur, "blur(5px)");
    assert.equal(lightWait.animation, "gw-spin");
    assert.deepEqual(await visibleFids(), originalRows);
    await screenshot("waiting-light");
    await evaluate("GWUI.setTheme('dark');true");
    const darkWait = await waitStyle();
    assert.notEqual(darkWait.background, lightWait.background);
    assert.notEqual(darkWait.ink, lightWait.ink);
    assert.equal(darkWait.animation, "gw-spin");
    await pause(450);
    await screenshot("waiting-dark");
    await send("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"reduce"}]});
    assert.equal((await waitStyle()).animation,"none");
    await send("Emulation.setEmulatedMedia", {features:[]});
    await evaluate("GWUI.setTheme('light');finishAttributeRead();true");
    await wait("second page", () => pageReady(2));
    assert.notDeepEqual(await visibleFids(), originalRows);
    assert.equal(await evaluate("!document.querySelector('.gw-attr-read-overlay,[data-attr-view][inert]')"), true);
    assert.equal(await extent(), position);
    assert.match(await evaluate("document.querySelector('.gw-attr-selection-count').textContent"), /本页已选 0 条/);
    assert.match(await evaluate("document.querySelector('#b3-selection-brief').textContent"), /已选 1 条/);

    await holdAttributeRead();
    await goToPage(3);
    await evaluate("finishAttributeRead(true);true");
    await wait("read failure replaces the wait overlay", () => evaluate(
      "!document.querySelector('.gw-attr-read-overlay') && document.querySelector('#bottom-panel-body [role=alert]')?.textContent.includes('测试属性读取失败')"));
    await click("[data-attr-read-retry]");
    await wait("failed page can be read again", () => pageReady(3));
    await click('[data-page="first"]');
    await wait("first-page selection restored", () => evaluate(
      "GWAttributeTable.metrics.page===0 && !!document.querySelector('.gw-attr-table tr[aria-selected=true]')"));

    await click("[data-attr-selection-action=clear]");
    await wait("selection cleared in both views", () => evaluate(
      "!GWSystem.selected.length && !document.querySelector('.gw-attr-table tr[aria-selected=true]')"));
    const rowColors = () => evaluate(
      "Array.from(document.querySelectorAll('.gw-attr-table tbody tr[data-feature]')).slice(0,2)" +
      ".map(row=>Array.from(row.cells).slice(0,2).map(cell=>{"+
      "const {backgroundColor,color,fontWeight}=getComputedStyle(cell);return [backgroundColor,color,fontWeight];}))");
    const ordinaryLight = await rowColors();
    await evaluate("GWUI.setTheme('dark');true");
    const ordinaryDark = await rowColors();
    await evaluate("GWUI.setTheme('light');true");
    await click(".gw-attr-table tr[data-feature] td");
    await wait("table selection synchronized to the map", () => evaluate(
      `String(GWSystem.selected[0]?.feature.id)===${JSON.stringify(fid)} && !document.querySelector("[data-attr-selection-action=locate]").disabled`));
    await wait("MapLibre highlight set for the original FID", () => evaluate(`(() => {
      const layer=GWAttributeTable.activeLayer(),group=GeoWorkspace.state.geo.get(layer.id);
      return GeoWorkspace.state.map.raw.getFeatureState({source:group.id,sourceLayer:"cadastre",
        id:Number(${JSON.stringify(fid)})}).selected===true;
    })()`));
    assert.equal(await extent(), position);
    const style = theme => evaluate(`(() => {
      const cell=document.querySelector(".gw-attr-table tr[aria-selected=true] td[data-field]");
      const dock=document.querySelector("#bottom-dock");
      const css=getComputedStyle(cell),rect=dock.getBoundingClientRect();
      return {fg:css.color,bg:css.backgroundColor,width:rect.width,height:rect.height,
              theme:document.documentElement.dataset.gwTheme};
    })()`);
    const light = await style("light");
    assert.equal(light.theme, "light");
    assert.equal(light.bg, "rgb(8, 107, 157)");
    assert.equal(light.fg, "rgb(255, 255, 255)");
    await screenshot("light");
    await evaluate("GWUI.setTheme('dark');true");
    await wait("dark theme applied", () => evaluate("document.documentElement.dataset.gwTheme==='dark'"));
    await pause(400);
    const dark = await style("dark");
    assert.equal(dark.bg, "rgb(35, 104, 142)");
    assert.equal(dark.fg, "rgb(255, 255, 255)");
    assert.deepEqual([light.width, light.height], [dark.width, dark.height]);
    await screenshot("dark");
    await click('[data-page="next"]');
    await wait("cross-page candidate", () => pageReady(2));
    const nextFid = (await visibleFids())[0];
    await evaluate("document.querySelector('.gw-attr-table tr[data-feature] td').dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));true");
    await click('[data-attr-scope="selected"]');
    await wait("selected records collected across original pages", async () => (await visibleFids()).length === 2);
    assert.deepEqual(await visibleFids(), [fid, nextFid]);
    assert.equal(await evaluate("document.querySelectorAll('.gw-attr-table tr[aria-selected=true]').length"),2);
    assert.deepEqual(await rowColors(),ordinaryDark);
    await evaluate("GWUI.setTheme('light');true");
    assert.deepEqual(await rowColors(),ordinaryLight);
    await evaluate("GWUI.setTheme('dark');true");
    assert.equal(await extent(), position);
    assert.match(await evaluate("document.querySelector('.gw-attr-selected-total').textContent"), /已选 2 条/);
    const selectedOnMap = () => evaluate("GWSystem.selected.map(item=>String(item.feature.id))");
    const selectPair = async () => {
      await evaluate("(() => {const layer=GWAttributeTable.activeLayer(); GWSystem.setSelection(" +
        JSON.stringify([fid,nextFid]) + ".map(id=>({layer,feature:{id:Number(id)}})),{preserveContext:true,skipRefresh:true});return true;})()");
      await wait("both selected rows restored", async () => (await visibleFids()).length===2);
    };
    const secondRowCell = ".gw-attr-table tr[data-feature]:nth-child(2) td[data-field]";
    await click(secondRowCell);
    assert.equal(await evaluate("document.querySelector('tr[aria-current=true]').dataset.feature"),nextFid);
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('tr[aria-current=true] td[data-field]')).boxShadow"),"none");
    assert.deepEqual(await rowColors(),ordinaryDark);
    assert.deepEqual(await visibleFids(),[fid,nextFid]);
    assert.deepEqual(await selectedOnMap(),[fid,nextFid]);
    assert.match(await evaluate("document.querySelector('.gw-attr-selected-total').textContent"), /已选 2 条/);
    assert.equal(await extent(),position);
    await evaluate("document.querySelector("+JSON.stringify(secondRowCell)+").dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));true");
    await wait("Ctrl-click removed one selected row",async()=>JSON.stringify(await visibleFids())===JSON.stringify([fid]));
    assert.deepEqual(await selectedOnMap(),[fid]);
    await selectPair();

    const context = async selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ").dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:245,clientY:350}));true");
    const menuText = () => evaluate("document.querySelector('#gw-global-context').textContent");
    await context('.gw-attr-table thead th[data-field]');
    assert.match(await menuText(), /升序排列待接入/);
    assert.match(await menuText(), /冻结字段待接入/);
    assert.equal(await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent.includes('删除字段')).disabled"), true);
    await context('.gw-attr-table tbody td.gw-attr-select-cell');
    assert.match(await menuText(), /缩放至/);
    assert.match(await menuText(), /平移至/);
    assert.match(await menuText(), /删除行需开启编辑/);
    await context('.gw-attr-table tbody td[data-field]');
    assert.match(await menuText(), /粘贴待接入/);
    await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent.trim()==='列 ›').click();true");
    assert.match(await menuText(), /隐藏字段/);
    const columnCount = await evaluate("document.querySelectorAll('.gw-attr-table th').length");
    await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent==='隐藏字段').click();true");
    await wait("hidden field removed", () => evaluate("document.querySelectorAll('.gw-attr-table th').length===" + (columnCount - 1)));
    await click('#b3-fields');
    await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent==='显示所有字段').click();true");
    await wait("restored fields", () => evaluate("document.querySelectorAll('.gw-attr-table th').length===" + columnCount));
    await evaluate("const find=document.querySelector('#b3-find');find.value=document.querySelector('.gw-attr-select-cell').textContent;find.dispatchEvent(new Event('input',{bubbles:true}));true");
    assert.match(await evaluate("document.querySelector('#b3-find-status').textContent"), /^1\//);
    await click('#b3-expand');
    assert.equal(await evaluate("document.querySelector('#bottom-dock').classList.contains('gw-attr-dock-expanded')"), true);
    await click('#b3-expand');
    await context('.gw-attr-table tbody td.gw-attr-select-cell');
    await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent==='取消选择').click();true");
    await wait("row menu removed only the targeted selection",async()=>JSON.stringify(await visibleFids())===JSON.stringify([nextFid]));
    assert.deepEqual(await selectedOnMap(),[nextFid]);
    await selectPair();
    await click('[data-attr-scope="all"]');
    await wait("all records restored", async () => (await visibleFids()).length === 50);
    await click("[data-attr-selection-action=locate]");
    await wait("explicit map location changed the extent", async () => await extent() !== position);
    await holdAttributeRead();
    await goToPage(4);
    await wait("fourth page waiting", () => evaluate("GWAttributeTable.metrics.loading && !!window.finishAttributeRead"));
    // Known geometry fixture exercises the real Task Center and scoped assignment.
    await evaluate("(() => {" +
      "const point=(id,coordinates)=>({type:'Feature',id,properties:{suite:'attribute-location'},geometry:{type:'Point',coordinates}});" +
      "const target=GWDocuments.addLocalGraphicLayer({name:'测试位置目标',kind:'point',features:[point(110,[119.85,32.52]),point(111,[119.93,32.55]),point(112,[120.2,32.8])]});" +
      "const ring=[[119.8,32.48],[119.9,32.48],[119.9,32.53],[119.8,32.53],[119.8,32.48]];" +
      "const otherRing=[[119.91,32.54],[119.95,32.54],[119.95,32.57],[119.91,32.57],[119.91,32.54]];" +
      "const area=(id,boundary)=>({type:'Feature',id,properties:{suite:'attribute-location'},geometry:{type:'Polygon',coordinates:[boundary]}});" +
      "const reference=GWDocuments.addLocalGraphicLayer({name:'测试位置参考',kind:'polygon',features:[area(210,ring),area(211,otherRing)]});" +
      "window.attributeLocationFixture={target,reference};GWAttributeTable.openLayer(target);" +
      "GWSystem.setSelection([{layer:reference,feature:reference.features[0]}],{skipRefresh:true,preserveContext:true});return true;})()");
    await wait("local table is ready", async () => (await visibleFids()).length===3);
    await evaluate("finishAttributeRead();true");
    assert.deepEqual(await visibleFids(), ["110","111","112"]);
    assert.equal(await evaluate("!document.querySelector('.gw-attr-read-overlay') && !GWAttributeTable.metrics.loading"),true);
    await click("[data-attr-selection-action=select-by-location]");
    assert.equal(await evaluate("document.querySelector('#gw-spatial-target').dataset.layerId===attributeLocationFixture.target.id"),true);
    assert.equal(await evaluate("document.querySelector('#gw-spatial-combine-settings').hidden && document.querySelector('#gw-spatial-distance-settings').hidden"),true);
    const changeLocationSelect=(id,value)=>evaluate(`(() => {
      const select=document.getElementById(${JSON.stringify(id)});
      select.value=${value};
      select.dispatchEvent(new Event("change",{bubbles:true}));return true;
    })()`);
    await changeLocationSelect("gw-spatial-ref","attributeLocationFixture.reference.id");
    assert.equal(await evaluate("document.querySelector('#gw-spatial-ref-count').textContent"),"已选 1 个");
    await click("label:has(#gw-spatial-ref-selected)");
    assert.match(await evaluate("document.querySelector('#gw-spatial-summary').textContent"),/已选的 1 个要素/);
    await click('label:has([data-spatial-relation][value="intersects"])');
    await click('label:has([data-spatial-relation][value="equals"])');
    await click('label:has([data-spatial-relation][value="dwithin"])');
    assert.equal(await evaluate("!document.querySelector('#gw-spatial-combine-settings').hidden && !document.querySelector('#gw-spatial-distance-settings').hidden"),true);
    await changeLocationSelect("gw-spatial-combine",JSON.stringify("all"));
    assert.equal(await evaluate("document.querySelector('#gw-spatial-combine-note').hidden"),false);
    await evaluate("document.querySelector('#gw-spatial-epsg').value='32650';document.querySelector('#gw-spatial-epsg').dispatchEvent(new Event('input',{bubbles:true}));true");
    assert.match(await evaluate("document.querySelector('#gw-spatial-summary').textContent"),/50 米 · EPSG:32650/);
    const spatialLayout=()=>evaluate(`(() => {
      const dialog=document.querySelector(".gw-location-query"),layout=dialog.querySelector(".gw-location-layout");
      const [sidebar,relations]=layout.children;
      return {width:dialog.offsetWidth,height:dialog.offsetHeight,
        columns:sidebar.getBoundingClientRect().right<=relations.getBoundingClientRect().left+1,
        overflow:dialog.querySelector(".gw-dialog-body").scrollWidth>dialog.querySelector(".gw-dialog-body").clientWidth};
    })()`);
    const spatialScreenshot=async name=>{
      const clip=await evaluate("(()=>{const {x,y,width,height}=document.querySelector('.gw-location-query').getBoundingClientRect();return {x,y,width,height,scale:1};})()");
      const image=await send("Page.captureScreenshot",{format:"png",clip,fromSurface:true});
      fs.writeFileSync(path.join(output,"location-"+name+".png"),Buffer.from(image.data,"base64"));
    };
    await evaluate("GWUI.setTheme('light');true");
    const spatialDay=await spatialLayout();
    assert.ok(spatialDay.columns&&!spatialDay.overflow);
    await spatialScreenshot("light");
    await evaluate("GWUI.setTheme('dark');true");
    assert.deepEqual(await spatialLayout(),spatialDay);
    await spatialScreenshot("dark");
    await evaluate("GWUI.setTheme('light');true");
    await send("Emulation.setDeviceMetricsOverride",{width:680,height:850,deviceScaleFactor:1,mobile:false});
    const spatialCompact=await spatialLayout();
    assert.ok(!spatialCompact.columns&&!spatialCompact.overflow&&spatialCompact.width<=680);
    await spatialScreenshot("compact");
    await send("Emulation.clearDeviceMetricsOverride");
    await changeLocationSelect("gw-spatial-combine",JSON.stringify("any"));
    await evaluate("[...document.querySelectorAll('[aria-label=按位置选择] #gw-actions button')].find(button=>button.textContent==='预览命中').click();true");
    await wait("advanced location preview",()=>evaluate("document.querySelector('[data-selection-result]').textContent.includes('命中 1 条')"));
    assert.deepEqual(await evaluate("GWAttributeTable.getSelected()"),[]);
    await click('[aria-label="按位置选择"] #gw-actions .gw-primary');
    await wait("real spatial task selected one FID", () => evaluate("GWAttributeTable.getSelected().join(',')==='110'"));
    assert.deepEqual(await evaluate("GWSystem.selected.map(x=>x.feature.id)"),[210,110]);
    await click("[data-attr-selection-action=switch-selection]");
    await wait("local selection inverted", () => evaluate("GWAttributeTable.getSelected().join(',')==='111,112'"));
    assert.deepEqual(await evaluate("GWAttributeTable.getSelected()"),["111","112"]);
    assert.deepEqual(await evaluate("GWSystem.selected.map(x=>x.feature.id)"),[210,111,112]);
    await click("[data-attr-selection-action=clear]");
    assert.deepEqual(await evaluate("GWSystem.selected.map(x=>x.feature.id)"),[210]);
    if(cfg.editFixture){
      await evaluate("GWDocuments.create('属性表迁移验收');true");
      await evaluate("GWSystem.loadFile("+JSON.stringify(cfg.editFixture)+",'AttributeMigration').then(()=>true)");
      await evaluate("GeoWorkspaceBottom.open('attributes');true");
      await wait("three original fixture records",async()=> (await visibleFids()).length===3);
      await evaluate("void GWEditor.start();true");
      await wait("QGIS edit session opened for fixture",()=>evaluate("GWEditor.sessionFor(GWAttributeTable.activeLayer())?.info?.canDelete===true"),60000);
      assert.equal(await evaluate("GWB3TableUI.filter('operations','开启编辑','').length"),1);
      await wait("editing page has three records",async()=> (await visibleFids()).length===3);
      await wait("field manager enabled in edit mode",()=>evaluate("!document.querySelector('[data-attr-selection-action=field-management]').disabled"));
      await click('[data-attr-selection-action=field-management]');
      await click('[aria-label=字段管理] [data-action=add]');
      await wait("field management form",()=>evaluate("!!document.querySelector('[aria-label=字段管理] [data-field-name]')"));
      await evaluate("(()=>{const name=document.querySelector('[data-field-name]'); name.value='qa_column';name.dispatchEvent(new Event('input',{bubbles:true}));return true;})()");
      assert.equal(await evaluate("GWB3TableUI.filter('changes','字段结构','qa_column').length"),1);
      await click('[aria-label=字段管理] .gw-primary');
      await wait("field saved to the active schema",()=>evaluate("GWEditor.sessionFor(GWAttributeTable.activeLayer())?.schema.some(field=>field.name==='qa_column')"));
      await wait("field manager receipt displayed",()=>evaluate("document.querySelector('[data-field-status]').textContent.includes('字段变更已保存')"));
      assert.equal(await evaluate("GWB3TableUI.filter('changes','字段结构','qa_column').length"),0);
      assert.equal(await evaluate("GWB3TableUI.filter('operations','字段结构','qa_column').some(item=>item.status==='源数据已保存')"),true);
      await evaluate("(()=>{[...document.querySelectorAll('[data-field-row]')].find(row=>row.cells[0].textContent==='qa_column').click();return true;})()");
      await click('[aria-label=字段管理] [data-action=delete]');
      await click('[aria-label=字段管理] .gw-primary');
      assert.match(await evaluate("document.querySelector('[data-field-status]').textContent"),/永久删除/);
      await click('[aria-label=字段管理] .gw-primary');
      await wait("confirmed field removal",()=>evaluate("!GWEditor.sessionFor(GWAttributeTable.activeLayer()).schema.some(field=>field.name==='qa_column')"));
      await click('section[aria-label=字段管理] [data-dlg-close]');
      const original = await visibleFids();
      await evaluate("(() => {const layer=GWAttributeTable.activeLayer();GWSystem.setSelection(" +
        JSON.stringify(original.slice(0,2)) + ".map(id=>({layer,feature:{id:Number(id)}})),{preserveContext:true,skipRefresh:true});return true;})()");
      await click('[data-attr-scope="selected"]');
      await wait("two editable selected rows",async()=> (await visibleFids()).length===2);
      await click(secondRowCell);
      await evaluate("document.querySelector("+JSON.stringify(secondRowCell)+").dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true");
      await wait("double-click opened the focused row editor",()=>evaluate("!!document.querySelector('tr[aria-current=true] .gw-editor-inline')"));
      assert.deepEqual(await evaluate("GWAttributeTable.getSelected()"),original.slice(0,2));
      await evaluate("document.querySelector('.gw-editor-inline').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true");
      await click('[data-attr-scope="all"]');
      await wait("original editing page restored",async()=> (await visibleFids()).length===3);
      await click(".gw-attr-table tbody tr[data-feature]:nth-child(1) td");
      await context(".gw-attr-table tbody tr[data-feature]:nth-child(2) td.gw-attr-select-cell");
      await evaluate("[...document.querySelectorAll('#gw-global-context button')].find(b=>b.textContent==='删除行').click();true");
      await wait("single FID delete confirmation",()=>evaluate("!!document.querySelector('[aria-label=\"删除行\"]')"));
      assert.match(await evaluate("document.querySelector('[aria-label=\"删除行\"] .gw-dialog-body').textContent"),new RegExp("FID "+original[1]+" "));
      await click('[aria-label="删除行"] #gw-actions .gw-primary');
      await wait("only the right-clicked row was deleted from the draft",async()=>JSON.stringify(await visibleFids())===JSON.stringify([original[0],original[2]]));
      await click("[data-attr-selection-action=switch-selection]");
      await wait("draft inversion ignores removed rows",()=>evaluate(
        `GWAttributeTable.getSelected().join(',')===${JSON.stringify(original[2])} && !GeoWorkspaceTasks.mapBusy`));
      await click("[data-attr-selection-action=clear]");
      await wait("draft selection cleared",()=>evaluate("GWAttributeTable.selectedCount===0"));
      if(cfg.selectionOnly){
        await evaluate("GWEditor.history('undo').then(()=>true)");
        await wait("original draft restored",async()=>JSON.stringify(await visibleFids())===JSON.stringify(original));
        await evaluate("GWEditor.stop().then(()=>true)");
        await wait("edit session closed",()=>evaluate("!GWEditor.sessionFor(GWAttributeTable.activeLayer())"));
        await click("#bottom-close");
        console.log(JSON.stringify({gisLayer:read.layer,sourceCount:read.selectionCount,
          inverseCount:read.selectionCount-1,clear:true,zoom:true,otherLayerPreserved:true,draftInverse:true,themes:["light","dark"]}));
        return;
      }
      await click('[data-attr-selection-action="attribute"]');
      assert.equal(await evaluate("GWInteraction.activeCommand"),"attribute.select-by-attribute");
      assert.equal(await evaluate("document.querySelector('#gw-query-layer').textContent"),"AttributeMigration");
      assert.equal(await evaluate("document.querySelector('.gw-query-field-filter').textContent.trim()"),"");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.gw-attribute-query #gw-actions button')].map(button=>button.textContent)"),
        ["校验条件","取消","执行选择"]);
      const querySettings=()=>evaluate(`(() => {
        const bar=document.querySelector(".gw-query-settings"),[context,mode,scope]=bar.children;
        const bounds=element=>element.getBoundingClientRect();
        return {
          height:bar.offsetHeight, overflow:bar.scrollWidth>bar.clientWidth,
          gap:bounds(mode).left-bounds(context).right,
          sameRow:[context,mode,scope].every(element=>Math.abs(bounds(element).top+bounds(element).height/2-bounds(mode).top-bounds(mode).height/2)<1)
        };
      })()`);
      const initialSettings=await querySettings();
      assert.ok(initialSettings.sameRow&&!initialSettings.overflow&&initialSettings.height<=54&&initialSettings.gap<=16);
      assert.equal(await evaluate("document.querySelector('.gw-query-sidebar').getBoundingClientRect().right<=document.querySelector('.gw-query-main').getBoundingClientRect().left"),true);
      await evaluate("(()=>{const field=document.querySelector('#gw-query-field-search');field.value='name';field.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
      assert.equal(await evaluate("document.querySelector('[data-query-field-index][title=name]').hidden"),false);
      assert.equal(await evaluate("document.querySelector('[data-query-field-index][title=note]').hidden"),true);
      await click("[data-query-field-index][title=name]");
      assert.equal(await evaluate("document.querySelector('#gw-query-field').value"),"name");
      assert.equal(await evaluate("document.querySelector('[data-query-field-index][title=name]').getAttribute('aria-pressed')"),"true");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-query-field-index][title=name]')).borderRadius"),"0px");
      await evaluate("(()=>{const op=document.querySelector('#gw-query-op');op.value='notNull';op.dispatchEvent(new Event('change'));return true;})()");
      assert.equal(await evaluate("!document.querySelector('[data-query-group],[data-query-add-group]')"),true);
      await click("[data-query-add-clause]");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-query-join]')].map(join=>[join.hidden,join.value])"),[[true,"AND"],[false,"AND"]]);
      await evaluate("(()=>{const row=[...document.querySelectorAll('[data-query-clause]')].at(-1);const op=row.querySelector('[data-query-op]');op.value='notNull';op.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
      const validateCondition=()=>evaluate("[...document.querySelectorAll('.gw-attribute-query #gw-actions button')].find(b=>b.textContent==='校验条件').click();true");
      await validateCondition();
      await wait("flat conditions validated",()=>evaluate("document.querySelector('[data-selection-result]').textContent.includes('条件校验通过')"));
      const queryScreenshot = async theme => {
        const clip = await evaluate("(()=>{const {x,y,width,height}=document.querySelector('.gw-attribute-query').getBoundingClientRect();return {x,y,width,height,scale:1}})()");
        const image = await send("Page.captureScreenshot", {format:"png",clip,fromSurface:true});
        fs.writeFileSync(path.join(output,"attribute-conditions-"+theme+".png"),Buffer.from(image.data,"base64"));
      };
      await evaluate("GWUI.setTheme('light');true");
      await queryScreenshot("light");
      await evaluate("GWUI.setTheme('dark');true");
      assert.deepEqual(await querySettings(),initialSettings);
      await queryScreenshot("dark");
      await evaluate("GWUI.setTheme('light');true");
      await evaluate("(()=>{const join=document.querySelectorAll('[data-query-join]')[1];join.value='OR';join.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
      await click("#gw-query-sql-tab");
      assert.equal(await evaluate("document.querySelector('#gw-query-builder').hidden && !document.querySelector('#gw-query-sql-panel').hidden"),true);
      assert.match(await evaluate("document.querySelector('#gw-query-sql').value"),/\bOR\b/);
      const toolbar=()=>evaluate(`(() => {
        const bar=document.querySelector(".gw-query-sql-tools");
        const buttons=[...bar.querySelectorAll("[data-query-operator]")];
        const panel=document.querySelector("#gw-query-sql-panel");
        const rect=bar.getBoundingClientRect();
        return {count:buttons.length, rows:new Set(buttons.map(button=>button.offsetTop)).size,
          scroll:bar.scrollLeft, max:bar.scrollWidth-bar.clientWidth,
          x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+12),
          panelOverflow:panel.scrollWidth>panel.clientWidth};
      })()`);
      const bar=await toolbar();
      assert.equal(bar.count,26);
      assert.equal(bar.rows,1);
      assert.ok(bar.max>0&&!bar.panelOverflow);
      const wheel=deltaY=>send("Input.dispatchMouseEvent",{type:"mouseWheel",x:bar.x,y:bar.y,deltaY,deltaX:0});
      await wheel(1600);
      await wait("SQL toolbar scrolls to the last operator",async()=>Math.abs((await toolbar()).scroll-bar.max)<=1);
      await wheel(-1600);
      await wait("SQL toolbar scrolls back to the first operator",async()=>(await toolbar()).scroll===0);
      const sqlLayout=()=>evaluate("(()=>{const d=document.querySelector('.gw-attribute-query'),editor=document.querySelector('#gw-query-sql');return [d.offsetWidth,editor.offsetWidth,editor.offsetHeight]})()");
      await evaluate("GWUI.setTheme('light');true");
      const sqlLight=await sqlLayout();
      assert.ok(sqlLight[1]>480&&sqlLight[2]>100);
      const sqlDayScreenshot=await send("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(output,"attribute-sql-light.png"),Buffer.from(sqlDayScreenshot.data,"base64"));
      const sqlBackground=()=>evaluate("getComputedStyle(document.querySelector('#gw-query-sql')).backgroundColor");
      const sqlLightBackground=await sqlBackground();
      await evaluate("GWUI.setTheme('dark');true");
      assert.deepEqual(await sqlLayout(),sqlLight);
      assert.deepEqual(await toolbar(),bar);
      assert.notEqual(await sqlBackground(),sqlLightBackground);
      const sqlScreenshot=await send("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(output,"attribute-sql-dark.png"),Buffer.from(sqlScreenshot.data,"base64"));
      await evaluate("GWUI.setTheme('light');true");
      const setSQL=expression=>evaluate(`(() => {
        const editor=document.querySelector("#gw-query-sql");
        editor.value=${JSON.stringify(expression)};
        editor.setSelectionRange(editor.value.length,editor.value.length);
        return true;
      })()`);
      const insertOperator=label=>click("[data-query-operator][aria-label="+JSON.stringify("插入 "+label)+"]");
      const sqlCursor=()=>evaluate("(()=>{const editor=document.querySelector('#gw-query-sql');return [editor.value,editor.selectionStart,editor.selectionEnd]})()");
      await setSQL("");
      await click("[data-query-field-index][title=name]");
      await insertOperator("=");
      assert.equal(await evaluate("document.querySelector('#gw-query-sql').value"),'"name" = ');
      await setSQL('"name"');
      await insertOperator("NOT IN");
      const listExpression='"name" NOT IN ()';
      assert.deepEqual(await sqlCursor(),[listExpression,listExpression.length-1,listExpression.length-1]);
      await setSQL('"name" LIKE \'x%\'');
      await insertOperator("ESCAPE");
      const escapeExpression='"name" LIKE \'x%\' ESCAPE \'\'';
      assert.deepEqual(await sqlCursor(),[escapeExpression,escapeExpression.length-1,escapeExpression.length-1]);
      await setSQL("SELECT * FROM AttributeMigration");
      await validateCondition();
      await wait("non-predicate SQL rejected",()=>evaluate("document.querySelector('[data-selection-result]').textContent.includes('WHERE 条件无效')"));
      await setSQL('WHERE "name"');
      await insertOperator("IS NOT NULL");
      await validateCondition();
      await wait("SQL syntax validated",()=>evaluate("document.querySelector('[data-selection-result]').textContent.includes('条件校验通过')"));
      await click('[aria-label="按属性选择"] #gw-actions .gw-primary');
      await wait("attribute selection applied and audited",()=>evaluate("GWB3TableUI.filter('operations','条件选择','按属性选择').length===1"));
      assert.deepEqual(await evaluate("GWAttributeTable.getSelected().slice().sort()"),[original[0],original[2]].sort());
      await click('[data-attr-selection-action="attribute"]');
      await click('[aria-label="按属性选择"] [data-dlg-close]');
      assert.equal(errors.some(item=>item.message.includes("Cannot set properties of null")||item.message.includes("reading 'GWTool'")),false);
      const diskCount = await evaluate("GWSystem.api('/api/fs/attributes',{method:'POST',data:{path:"+JSON.stringify(cfg.editFixture)+",layer:'AttributeMigration',page:0,pageSize:50}}).then(page=>page.count)");
      assert.equal(diskCount,3);
      await evaluate("GWEditor.history('undo').then(()=>true)");
      await wait("undo restored the deleted FID",async()=>JSON.stringify(await visibleFids())===JSON.stringify(original));
      await evaluate("GWEditor.stop().then(()=>true)");
      await wait("edit session closed",()=>evaluate("!GWEditor.sessionFor(GWAttributeTable.activeLayer())"));
      await evaluate("GWEditor.start().then(()=>true)");
      await wait("edit session reopened",()=>evaluate("!!GWEditor.sessionFor(GWAttributeTable.activeLayer())"));
      assert.equal(await evaluate("GWB3TableUI.filter('operations','字段结构','qa_column').filter(item=>item.status==='源数据已保存').length"),2);
      assert.equal(await evaluate("GWB3TableUI.filter('operations','结束编辑','').length"),1);
    }
    await click("#bottom-close");
    assert.equal(await evaluate("document.querySelector('#bottom-dock') === null"), true);

    console.log(JSON.stringify({layer:read.layer, count:read.first.count, themes:{light,dark},
      attributesMs:{first:read.first.ms,next:read.next.ms,last:read.last.ms},
      firstFid:read.first.ids[0], lastFid:read.last.ids.at(-1),
      waitOverlay:{dayAndNight:true,reducedMotion:true,retry:true,cancelsOnSwitch:true},
      tableSelectionBothDirections:true,selectionAndPagingPreserveExtent:true,crossPageSelectedOnly:true,
      currentRowPreservesSelection:true,explicitDeselect:true,contextMenus:true,
      advancedSpatialPreview:true,advancedSQLAndFlatConditions:Boolean(cfg.editFixture)}));
  } finally {
    socket.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
