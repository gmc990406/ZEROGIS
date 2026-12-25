/* ZeroDesktop Cartography Layout Workspace Base (M1)
 * 1:N decoupled layouts in .zgis v7, physical mm multi-page canvas,
 * dynamic rulers, aids/guides, mutually-exclusive tool state machine,
 * viewport history stack, and unified Command Undo/Redo stack.
 */
(() => {
  "use strict";
  if (window.GWLayouts) return;

  const PX_PER_MM = 96 / 25.4;
  const PAGE_GAP_MM = 18;
  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 8.0;

  const PAPER_PRESETS = Object.freeze({
    A4: { label: "A4 (210 × 297 mm)", w: 210, h: 297 },
    A3: { label: "A3 (297 × 420 mm)", w: 297, h: 420 },
    A2: { label: "A2 (420 × 594 mm)", w: 420, h: 594 },
    A1: { label: "A1 (594 × 841 mm)", w: 594, h: 841 },
    A0: { label: "A0 (841 × 1189 mm)", w: 841, h: 1189 },
    B5: { label: "B5 (176 × 250 mm)", w: 176, h: 250 },
    Custom: { label: "自定义尺寸", w: 297, h: 210 },
  });

  const layouts = [];
  let activeLayoutId = null;
  let activeTool = "select";
  let seqLayout = 1;
  let seqPage = 1;
  let stageBuilt = false;
  let els = {};
  let isPanning = false;
  let spacePanTemp = false;
  let panStart = null;
  let viewHistoryTimer = null;
  let lastCursorMm = null;
  let seqMapFrame = 1;
  let activeMapFrameId = null;
  let dragOp = null;
  let placeOp = null;
  let marqueeOp = null;
  const EARTH_CIRCUMFERENCE_M = 40075016.68557849;
  const mapFrameRenderers = new Map(); // elId -> { glMap, container, mapId, ready, syncingMove }

  function uid(prefix) {
    return prefix + "-" + Math.random().toString(36).slice(2, 8) + "-" + Date.now().toString(36).slice(-4);
  }

  function toast(msg, err = false) {
    window.GeoWorkspace?.toast?.(String(msg), err);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function paperDims(paper, orientation, customW, customH) {
    const preset = PAPER_PRESETS[paper] || PAPER_PRESETS.A4;
    let w = paper === "Custom" ? Number(customW) || 297 : preset.w;
    let h = paper === "Custom" ? Number(customH) || 210 : preset.h;
    if (paper !== "Custom") {
      if (orientation === "landscape" && w < h) [w, h] = [h, w];
      if (orientation === "portrait" && w > h) [w, h] = [h, w];
    }
    return { width_mm: Math.max(10, Math.min(5000, w)), height_mm: Math.max(10, Math.min(5000, h)) };
  }

  function defaultAids() {
    return {
      rulers: true,
      show_grid: false,
      show_guides: true,
      snap_grid: false,
      snap_guides: true,
      snap_items: true,
      grid_spacing_mm: 10,
      guides: { h: [], v: [] },
    };
  }

  function makePage({ name, paper = "A4", orientation = "landscape", width_mm, height_mm, margin_mm, background = "#ffffff" } = {}) {
    const dims = (width_mm && height_mm)
      ? { width_mm: Number(width_mm), height_mm: Number(height_mm) }
      : paperDims(paper, orientation);
    return {
      id: uid("pg"),
      name: name || `第 ${seqPage++} 页`,
      paper: PAPER_PRESETS[paper] ? paper : "Custom",
      orientation: orientation === "portrait" ? "portrait" : "landscape",
      width_mm: dims.width_mm,
      height_mm: dims.height_mm,
      margin_mm: Array.isArray(margin_mm) && margin_mm.length === 4 ? margin_mm.map(Number) : [10, 10, 10, 10],
      background: background || "#ffffff",
    };
  }

  function makeRuntimeLayout(data) {
    const pages = Array.isArray(data.pages) && data.pages.length
      ? data.pages.map((p, i) => ({
          id: p.id || uid("pg"),
          name: p.name || `第 ${i + 1} 页`,
          paper: p.paper || "A4",
          orientation: p.orientation === "portrait" ? "portrait" : "landscape",
          width_mm: Number(p.width_mm) || 297,
          height_mm: Number(p.height_mm) || 210,
          margin_mm: Array.isArray(p.margin_mm) && p.margin_mm.length === 4 ? p.margin_mm.map(Number) : [10, 10, 10, 10],
          background: p.background || "#ffffff",
        }))
      : [makePage({ name: "第 1 页", paper: "A4", orientation: "landscape" })];

    const aids = Object.assign(defaultAids(), data.aids || {});
    if (!aids.guides || typeof aids.guides !== "object") aids.guides = { h: [], v: [] };
    if (!Array.isArray(aids.guides.h)) aids.guides.h = [];
    if (!Array.isArray(aids.guides.v)) aids.guides.v = [];

    return {
      id: data.id || uid("layout"),
      name: data.name || `布局 ${seqLayout++}`,
      unit: "mm",
      pages,
      elements: Array.isArray(data.elements) ? clone(data.elements) : [],
      aids,
      ...(data.series && typeof data.series === "object" ? { series: clone(data.series) } : {}),
      activePageId: pages[0].id,
      selectedIds: [],
      view: { zoom: 1, panX: 48, panY: 44 },
      viewHistory: [],
      viewHistoryIndex: -1,
      undoStack: [],
      redoStack: [],
      fittedOnce: false,
    };
  }

  function getActiveLayout() {
    return layouts.find((l) => l.id === activeLayoutId) || null;
  }

  function isActive() {
    return Boolean(activeLayoutId && getActiveLayout());
  }

  function emitChange(eventName = "gw:layouts-changed") {
    document.dispatchEvent(new CustomEvent(eventName, {
      detail: { activeLayoutId, count: layouts.length, tool: activeTool },
    }));
  }

  function markDirty() {
    window.GWProject?.noteEdit?.();
  }

  function executeCommand(layout, { label, doFn, undoFn }) {
    if (!layout) return;
    doFn();
    layout.undoStack.push({ label, doFn, undoFn });
    if (layout.undoStack.length > 100) layout.undoStack.shift();
    layout.redoStack.length = 0;
    markDirty();
    renderCanvas();
    updateHud();
    emitChange("gw:layout-state-changed");
  }

  function executeCoalescedCommand(layout, mergeKey, { label, doFn, undoFn, windowMs = 900, skipRender = false }) {
    if (!layout) return;
    const now = Date.now();
    doFn();
    const top = layout.undoStack[layout.undoStack.length - 1];
    if (mergeKey && top && top.mergeKey === mergeKey && (now - (top.ts || 0)) <= windowMs) {
      top.doFn = doFn;
      top.label = label || top.label;
      top.ts = now;
    } else {
      layout.undoStack.push({ label, doFn, undoFn, mergeKey: mergeKey || "", ts: now });
      if (layout.undoStack.length > 100) layout.undoStack.shift();
    }
    layout.redoStack.length = 0;
    markDirty();
    if (!skipRender) renderCanvas();
    updateHud();
    emitChange("gw:layout-state-changed");
  }

  function undo() {
    const layout = getActiveLayout();
    if (!layout || !layout.undoStack.length) return false;
    const cmd = layout.undoStack.pop();
    cmd.undoFn();
    layout.redoStack.push(cmd);
    markDirty();
    renderCanvas();
    updateHud();
    toast(`已撤销：${cmd.label || "操作"}`);
    emitChange("gw:layout-state-changed");
    return true;
  }

  function redo() {
    const layout = getActiveLayout();
    if (!layout || !layout.redoStack.length) return false;
    const cmd = layout.redoStack.pop();
    cmd.doFn();
    layout.undoStack.push(cmd);
    markDirty();
    renderCanvas();
    updateHud();
    toast(`已重做：${cmd.label || "操作"}`);
    emitChange("gw:layout-state-changed");
    return true;
  }

  function ensureStage() {
    const stage = document.getElementById("layout-stage");
    if (!stage) return null;
    if (stageBuilt && els.stage === stage) return stage;

    stage.innerHTML = `
      <div class="gw-layout-shell" id="gw-layout-shell">
        <div class="gw-layout-ruler-corner" data-gw-tip-desc="物理毫米标尺 (mm)">mm</div>
        <canvas class="gw-layout-ruler-h" id="gw-layout-ruler-h"></canvas>
        <canvas class="gw-layout-ruler-v" id="gw-layout-ruler-v"></canvas>
        <div class="gw-layout-viewport" id="gw-layout-viewport">
          <div class="gw-layout-world" id="gw-layout-world"></div>
        </div>
      </div>
      <div class="gw-layout-hud" id="gw-layout-hud" aria-label="布局视图快捷栏">
        <button type="button" data-lhud="undo" data-gw-tip-desc="撤销 (Ctrl+Z)">撤销</button>
        <button type="button" data-lhud="redo" data-gw-tip-desc="重做 (Ctrl+Y)">重做</button>
        <span class="gw-layout-hud-sep"></span>
        <button type="button" data-lhud="prev" data-gw-tip-desc="上一视图">◀</button>
        <button type="button" data-lhud="next" data-gw-tip-desc="下一视图">▶</button>
        <span class="gw-layout-hud-sep"></span>
        <button type="button" data-lhud="out" data-gw-tip-desc="缩小页面">−</button>
        <span class="gw-layout-hud-zoom" id="gw-layout-hud-zoom">100%</span>
        <button type="button" data-lhud="in" data-gw-tip-desc="放大页面">+</button>
        <button type="button" data-lhud="fit" data-gw-tip-desc="适合布局 (Ctrl+0)">适合</button>
        <button type="button" data-lhud="actual" data-gw-tip-desc="实际大小 (Ctrl+1)">100%</button>
      </div>
    `;

    els = {
      stage,
      shell: stage.querySelector("#gw-layout-shell"),
      rulerH: stage.querySelector("#gw-layout-ruler-h"),
      rulerV: stage.querySelector("#gw-layout-ruler-v"),
      viewport: stage.querySelector("#gw-layout-viewport"),
      world: stage.querySelector("#gw-layout-world"),
      hud: stage.querySelector("#gw-layout-hud"),
      hudZoom: stage.querySelector("#gw-layout-hud-zoom"),
    };

    bindStageEvents();
    stageBuilt = true;
    return stage;
  }

  function computePageOffsets(layout) {
    let yMm = 0;
    return layout.pages.map((p, idx) => {
      const topMm = yMm;
      yMm += p.height_mm + PAGE_GAP_MM;
      return { page: p, index: idx, topMm };
    });
  }

  function screenToWorldMm(layout, clientX, clientY) {
    const rect = els.viewport.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const scale = layout.view.zoom * PX_PER_MM;
    return {
      xMm: (sx - layout.view.panX) / scale,
      yMm: (sy - layout.view.panY) / scale,
    };
  }

  function pushViewHistory(layout) {
    if (!layout) return;
    const snap = { zoom: layout.view.zoom, panX: layout.view.panX, panY: layout.view.panY };
    const cur = layout.viewHistory[layout.viewHistoryIndex];
    if (cur && Math.abs(cur.zoom - snap.zoom) < 1e-4 && Math.abs(cur.panX - snap.panX) < 1 && Math.abs(cur.panY - snap.panY) < 1) {
      return;
    }
    layout.viewHistory = layout.viewHistory.slice(0, layout.viewHistoryIndex + 1);
    layout.viewHistory.push(snap);
    if (layout.viewHistory.length > 50) layout.viewHistory.shift();
    layout.viewHistoryIndex = layout.viewHistory.length - 1;
    updateHud();
  }

  function scheduleViewHistory(layout) {
    clearTimeout(viewHistoryTimer);
    viewHistoryTimer = setTimeout(() => pushViewHistory(layout), 260);
  }

  function applyTransform() {
    const layout = getActiveLayout();
    if (!layout || !els.world) return;
    els.world.style.transform = `translate(${layout.view.panX}px, ${layout.view.panY}px) scale(${layout.view.zoom})`;
    drawRulers();
    updateHud();
    updateStatusbar();
  }

  function drawRulers() {
    const layout = getActiveLayout();
    if (!layout || !els.rulerH || !els.rulerV || !layout.aids.rulers) return;
    const dpr = window.devicePixelRatio || 1;
    const scale = layout.view.zoom * PX_PER_MM;
    const isDark = document.documentElement.dataset.theme === "dark" || document.body.classList.contains("theme-night");
    const fg = isDark ? "#94a3b8" : "#64748b";
    const tickColor = isDark ? "#475569" : "#94a3b8";
    const bg = isDark ? "#1a2332" : "#f4f7fb";
    const accent = "#0ea5e9";

    let majorMm = 50;
    if (scale >= 8) majorMm = 5;
    else if (scale >= 4) majorMm = 10;
    else if (scale >= 1.6) majorMm = 20;
    else if (scale >= 0.7) majorMm = 50;
    else majorMm = 100;
    const minorMm = majorMm / 5;

    const hw = els.rulerH.clientWidth || 1;
    const hh = els.rulerH.clientHeight || 22;
    els.rulerH.width = Math.round(hw * dpr);
    els.rulerH.height = Math.round(hh * dpr);
    const hctx = els.rulerH.getContext("2d");
    hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hctx.fillStyle = bg;
    hctx.fillRect(0, 0, hw, hh);
    hctx.strokeStyle = tickColor;
    hctx.fillStyle = fg;
    hctx.font = '10px "Segoe UI", sans-serif';
    hctx.textBaseline = "top";

    const startXMm = Math.floor((-layout.view.panX / scale) / minorMm) * minorMm;
    const endXMm = Math.ceil(((hw - layout.view.panX) / scale) / minorMm) * minorMm;
    hctx.beginPath();
    for (let mm = startXMm; mm <= endXMm; mm += minorMm) {
      const x = Math.round(layout.view.panX + mm * scale) + 0.5;
      const isMajor = Math.abs(Math.round(mm) % majorMm) < 1e-6;
      hctx.moveTo(x, hh);
      hctx.lineTo(x, isMajor ? 5 : 14);
      if (isMajor) hctx.fillText(String(Math.round(mm)), x + 3, 2);
    }
    hctx.stroke();
    if (lastCursorMm) {
      const cx = layout.view.panX + lastCursorMm.xMm * scale;
      hctx.fillStyle = accent;
      hctx.fillRect(cx - 0.5, 0, 1.5, hh);
    }

    const vw = els.rulerV.clientWidth || 22;
    const vh = els.rulerV.clientHeight || 1;
    els.rulerV.width = Math.round(vw * dpr);
    els.rulerV.height = Math.round(vh * dpr);
    const vctx = els.rulerV.getContext("2d");
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.fillStyle = bg;
    vctx.fillRect(0, 0, vw, vh);
    vctx.strokeStyle = tickColor;
    vctx.fillStyle = fg;
    vctx.font = '10px "Segoe UI", sans-serif';

    const startYMm = Math.floor((-layout.view.panY / scale) / minorMm) * minorMm;
    const endYMm = Math.ceil(((vh - layout.view.panY) / scale) / minorMm) * minorMm;
    vctx.beginPath();
    for (let mm = startYMm; mm <= endYMm; mm += minorMm) {
      const y = Math.round(layout.view.panY + mm * scale) + 0.5;
      const isMajor = Math.abs(Math.round(mm) % majorMm) < 1e-6;
      vctx.moveTo(vw, y);
      vctx.lineTo(isMajor ? 5 : 14, y);
      if (isMajor) {
        vctx.save();
        vctx.translate(11, y + 3);
        vctx.rotate(-Math.PI / 2);
        vctx.textAlign = "right";
        vctx.fillText(String(Math.round(mm)), 0, 0);
        vctx.restore();
      }
    }
    vctx.stroke();
    if (lastCursorMm) {
      const cy = layout.view.panY + lastCursorMm.yMm * scale;
      vctx.fillStyle = accent;
      vctx.fillRect(0, cy - 0.5, vw, 1.5);
    }
  }

  function scaleFromZoom(zoom, lat = 32) {
    const cosLat = Math.max(0.01, Math.cos((Number(lat) || 0) * Math.PI / 180));
    const mPerPx = (EARTH_CIRCUMFERENCE_M * cosLat) / (512 * Math.pow(2, Number(zoom) || 0));
    return Math.max(1, Math.round(mPerPx * PX_PER_MM * 1000));
  }

  function zoomFromScale(scaleDenom, lat = 32) {
    const cosLat = Math.max(0.01, Math.cos((Number(lat) || 0) * Math.PI / 180));
    const s = Math.max(1, Number(scaleDenom) || 5000);
    const z = Math.log2((EARTH_CIRCUMFERENCE_M * cosLat * 1000 * PX_PER_MM) / (512 * s));
    return Math.max(0, Math.min(22, z));
  }

  function formatScale(scaleDenom) {
    return "1 : " + Math.max(1, Math.round(Number(scaleDenom) || 1)).toLocaleString();
  }

  function getSelectedElements(layout = getActiveLayout()) {
    if (!layout || !Array.isArray(layout.selectedIds) || !layout.selectedIds.length) return [];
    const set = new Set(layout.selectedIds);
    return layout.elements.filter((e) => set.has(e.id));
  }

  function getSelectedMapFrame(layout = getActiveLayout()) {
    const sel = getSelectedElements(layout);
    if (sel.length === 1 && sel[0].type === "mapFrame") return sel[0];
    return null;
  }

  function syncElementHandles(box, el, isSel, isMapAct, singleSelected) {
    box.querySelectorAll(".gw-el-handle, .gw-el-rotate-stem, .gw-el-rotate-handle, .gw-el-rotate-tip").forEach((n) => n.remove());
    if (isSel && !isMapAct && !el.state?.locked) {
      for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
        const hd = document.createElement("div");
        hd.className = "gw-el-handle";
        hd.dataset.handle = h;
        box.appendChild(hd);
      }
      if (singleSelected) {
        const stem = document.createElement("div");
        stem.className = "gw-el-rotate-stem";
        const rot = document.createElement("div");
        rot.className = "gw-el-rotate-handle";
        rot.dataset.rotateHandle = "1";
        rot.setAttribute("data-gw-tip-desc", "拖动旋转（按住 Shift 以 15° 吸附）"); rot.setAttribute("aria-label", "拖动旋转（按住 Shift 以 15° 吸附）");
        rot.textContent = "↻";
        box.append(stem, rot);
      }
    }
  }

  function selectElements(ids, opts = {}) {
    const layout = getActiveLayout();
    if (!layout) return;
    const next = Array.isArray(ids) ? [...new Set(ids)] : [];
    const changed = JSON.stringify(layout.selectedIds) !== JSON.stringify(next);
    const prevActiveMf = activeMapFrameId;
    layout.selectedIds = next;
    if (activeMapFrameId && !next.includes(activeMapFrameId)) {
      deactivateMapFrame({ silentRender: true });
    }
    const mapActiveChanged = prevActiveMf !== activeMapFrameId;
    if (opts.forceRender && (changed || mapActiveChanged)) {
      renderCanvas();
    } else if (changed || mapActiveChanged) {
      updateSelectionDom(layout);
    }
    if (changed || mapActiveChanged) {
      updateStatusbar();
      window.GWLayerTree?.render?.();
      emitChange("gw:layout-state-changed");
    }
    if (next.length > 0 && !opts.silentPanel) {
      window.GWLayoutM3?.openElementPropertiesPanel?.();
      queueMicrotask(syncRibbonActiveState);
    }
  }

  function updateSelectionDom(layout) {
    if (!els.world || !layout) return;
    const selSet = new Set(layout.selectedIds || []);
    const singleSelected = selSet.size === 1;
    els.world.querySelectorAll(".gw-layout-el").forEach((node) => {
      const id = node.dataset.elId;
      const el = layout.elements.find((x) => x.id === id);
      const isSel = selSet.has(id);
      const isMapAct = activeMapFrameId === id;
      node.classList.toggle("is-selected", isSel);
      node.classList.toggle("is-map-active", isMapAct);
      if (el) {
        node.classList.toggle("is-locked", Boolean(el.state?.locked));
        syncElementHandles(node, el, isSel, isMapAct, singleSelected);
      }
    });
  }

  function destroyMapFrameRenderer(elId) {
    const entry = mapFrameRenderers.get(elId);
    if (!entry) return;
    try { entry.glMap?.remove?.(); } catch (_) {}
    mapFrameRenderers.delete(elId);
  }

  function cleanupUnusedRenderers(layout) {
    const keep = new Set((layout?.elements || []).filter((e) => e.type === "mapFrame").map((e) => e.id));
    for (const id of [...mapFrameRenderers.keys()]) {
      if (!keep.has(id)) destroyMapFrameRenderer(id);
    }
  }

  function destroyAllRenderers() {
    for (const id of [...mapFrameRenderers.keys()]) destroyMapFrameRenderer(id);
  }

  function collectRendererFeatures(renderer, layer) {
    if (Array.isArray(layer?.features) && layer.features.length) return layer.features;
    if (Array.isArray(renderer?.data) && renderer.data.length) return renderer.data;
    if (Array.isArray(renderer?.arr)) {
      const out = [];
      for (const child of renderer.arr) {
        if (Array.isArray(child?.data) && child.data.length) out.push(...child.data);
        else if (Array.isArray(child?.arr)) out.push(...collectRendererFeatures(child, null));
      }
      if (out.length) return out;
    }
    return null;
  }

  function resolveMapDoc(el) {
    if (!el?.props) return null;
    let doc = el.props.map_id ? window.GWDocuments?.getDocument?.(el.props.map_id) : null;
    if (!doc) {
      doc = window.GWDocuments?.getDocument?.() || null;
      if (doc && !el.props.map_id) el.props.map_id = doc.id;
    }
    return doc;
  }

  function computeDataExtentForMapFrame(el, docOverride) {
    const doc = docOverride || resolveMapDoc(el);
    if (!doc) return null;
    const layers = (doc.layers || []).filter((l) => l && l.kind !== "table");
    const overrides = el?.props?.layer_overrides || {};
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    const extend = (w, s, e, n) => {
      if (![w, s, e, n].every(Number.isFinite)) return;
      if (w < -180 || e > 180 || s < -90 || n > 90) return;
      if (w < minLon) minLon = w;
      if (s < minLat) minLat = s;
      if (e > maxLon) maxLon = e;
      if (n > maxLat) maxLat = n;
    };
    const scanLayers = (onlyVisible) => {
      for (const lyr of layers) {
        const ov = overrides[lyr.id];
        const vis = ov && Object.hasOwn(ov, "visible") ? Boolean(ov.visible) : Boolean(lyr.visible);
        if (onlyVisible && !vis) continue;
        const regBbox = lyr.nativeRegistration?.bbox || lyr.nativeRegistration?.layer?.bbox || lyr.bbox;
        if (Array.isArray(regBbox) && regBbox.length === 4) {
          extend(Number(regBbox[0]), Number(regBbox[1]), Number(regBbox[2]), Number(regBbox[3]));
        }
        const renderer = doc.geo?.get?.(lyr.id);
        const rb = renderer?.getBounds?.();
        if (rb && rb.isValid?.()) {
          extend(rb.getWest(), rb.getSouth(), rb.getEast(), rb.getNorth());
        } else if (renderer?.box?.isValid?.()) {
          extend(renderer.box.w, renderer.box.s, renderer.box.e, renderer.box.n);
        }
        if (Array.isArray(lyr.features) && lyr.features.length) {
          for (const ft of lyr.features.slice(0, 500)) {
            const info = geomCenterAndBbox(ft?.geometry);
            if (info?.bbox) extend(info.bbox[0], info.bbox[1], info.bbox[2], info.bbox[3]);
          }
        }
      }
    };
    scanLayers(true);
    if (!Number.isFinite(minLon)) scanLayers(false);
    if (!Number.isFinite(minLon)) return null;
    const cLat = (minLat + maxLat) / 2;
    const cLon = (minLon + maxLon) / 2;
    const wPx = Math.max(80, Number(el?.geometry?.width_mm || 200) * PX_PER_MM);
    const hPx = Math.max(80, Number(el?.geometry?.height_mm || 150) * PX_PER_MM);
    const spanLon = Math.max(1e-5, (maxLon - minLon) * 1.12);
    const spanLat = Math.max(1e-5, (maxLat - minLat) * 1.12);
    const cosLat = Math.max(0.15, Math.cos((cLat * Math.PI) / 180));
    const zLon = Math.log2((360 * wPx) / (512 * spanLon));
    const zLat = Math.log2((360 * cosLat * hPx) / (512 * spanLat));
    const zoom = Math.max(1, Math.min(20, Math.min(zLon, zLat)));
    const scale_denominator = scaleFromZoom(zoom, cLat);
    return { center: [cLat, cLon], zoom, scale_denominator, bbox: [minLon, minLat, maxLon, maxLat] };
  }

  function fitMapFrameToData(elOrId) {
    const layout = getActiveLayout();
    if (!layout) return false;
    const el = typeof elOrId === "string"
      ? layout.elements.find((x) => x.id === elOrId && x.type === "mapFrame")
      : (elOrId || getSelectedMapFrame(layout));
    if (!el) return false;
    const ext = computeDataExtentForMapFrame(el);
    if (!ext) {
      toast("当前绑定地图尚无可用空间图层范围", true);
      return false;
    }
    const prev = clone({ center: el.props.center, zoom: el.props.zoom, scale_denominator: el.props.scale_denominator, scale_locked: el.props.scale_locked });
    executeCommand(layout, {
      label: "缩放地图框至数据全图",
      doFn: () => {
        el.props.center = [...ext.center];
        el.props.zoom = ext.zoom;
        el.props.scale_denominator = ext.scale_denominator;
        el.props.scale_locked = false;
        el.props.auto_extent_pending = false;
      },
      undoFn: () => {
        el.props.center = prev.center;
        el.props.zoom = prev.zoom;
        el.props.scale_denominator = prev.scale_denominator;
        el.props.scale_locked = prev.scale_locked;
      },
    });
    const entry = mapFrameRenderers.get(el.id);
    if (entry?.glMap) {
      entry.syncingMove = true;
      try { glMapJump(entry.glMap, el.props.center, el.props.zoom, el.props.bearing || 0); } finally { entry.syncingMove = false; }
    }
    toast(`已缩放至数据全图（约 ${formatScale(ext.scale_denominator)}）`);
    return true;
  }

  function syncMapFrameLayers(el, entry, opts = {}) {
    const glMap = entry?.glMap;
    if (!glMap || !entry.ready) return;
    if (typeof glMap.isStyleLoaded === "function" && !glMap.isStyleLoaded()) {
      if (!entry._deferredSync) {
        entry._deferredSync = true;
        const retry = () => {
          entry._deferredSync = false;
          if (entry.glMap === glMap && entry.ready) syncMapFrameLayers(entry.el || el, entry, opts);
        };
        try { glMap.once("styledata", retry); } catch (_) {}
        setTimeout(retry, 120);
      }
      return;
    }
    const forceRebuild = Boolean(opts?.force);
    const doc = resolveMapDoc(el);
    const layers = doc?.layers || [];
    const geo = doc?.geo;
    const overrides = el.props?.layer_overrides || {};
    const wantedIds = new Set();
    if (!entry.sourceSigs) entry.sourceSigs = new Map();

    // If MapFrame was created before any data existed in the bound map, auto-sync extent once data arrives
    const spatialLayers = layers.filter((l) => l && l.kind !== "table");
    if (el.props?.auto_extent_pending && spatialLayers.length > 0 && doc) {
      let synced = false;
      if (Array.isArray(doc.center) && doc.center.length === 2 && Number.isFinite(doc.zoom)) {
        el.props.center = [Number(doc.center[0]), Number(doc.center[1])];
        el.props.zoom = Number(doc.zoom);
        el.props.scale_denominator = scaleFromZoom(el.props.zoom, el.props.center[0]);
        entry.syncingMove = true;
        try { glMapJump(glMap, el.props.center, el.props.zoom, el.props.bearing || 0); } finally { entry.syncingMove = false; }
        synced = true;
      }
      if (synced) el.props.auto_extent_pending = false;
    }

    // Update empty-state overlay & badge on container
    const inner = entry.container?.parentElement;
    if (inner) {
      let empty = inner.querySelector(".gw-mf-empty");
      if (!doc || spatialLayers.length === 0) {
        if (!empty) {
          empty = document.createElement("div");
          empty.className = "gw-mf-empty";
          inner.appendChild(empty);
        }
        empty.innerHTML = !doc
          ? `<b>${el.name}</b><span>未绑定源地图（在右侧属性面板绑定）</span>`
          : `<b>${el.name}</b><span>当前绑定地图「${doc.name}」暂无图层，添加数据后将自动同步</span>`;
      } else if (empty) {
        empty.remove();
      }
      const badge = inner.querySelector(".gw-mf-badge");
      if (badge) {
        const scaleTxt = formatScale(el.props?.scale_denominator || scaleFromZoom(el.props?.zoom || 15, el.props?.center?.[0] || 32));
        badge.textContent = `${doc ? doc.name : "未绑定地图"} · ${scaleTxt}${el.props?.scale_locked ? " [锁]" : ""}`;
      }
    }

    // Helper: remove all mf-lyr-* layers attached to a specific source id
    const removeLayersForSource = (sid) => {
      const style = glMap.getStyle?.();
      for (const l of (style?.layers || []).slice().reverse()) {
        if (l.id.startsWith("mf-lyr-" + sid + "-")) {
          try { if (glMap.getLayer(l.id)) glMap.removeLayer(l.id); } catch (_) {}
        }
      }
    };

    const host = globalThis.location?.host || "localhost";
    const activeSpecs = [];

    for (const layer of layers) {
      if (!layer || layer.kind === "table") continue;
      const sid = "mf-src-" + String(layer.id).replace(/[^\w-]/g, "_");
      if (wantedIds.has(sid)) continue;
      wantedIds.add(sid);

      const ov = overrides[layer.id] || {};
      const visible = Object.hasOwn(ov, "visible") ? Boolean(ov.visible) : Boolean(layer.visible);
      const visStr = visible ? "visible" : "none";
      const renderer = geo?.get?.(layer.id);
      const opacity = Object.hasOwn(ov, "opacity")
        ? Math.max(0, Math.min(1, Number(ov.opacity)))
        : (Number.isFinite(layer.opacity) ? Math.max(0, Math.min(1, layer.opacity)) : (layer.kind === "raster" ? 1 : 0.25));
      const color = layer.color || "#1684b8";
      const weight = Number.isFinite(layer.weight) ? Math.max(0.25, Math.min(16, layer.weight)) : 1.4;
      const radius = Number.isFinite(layer.radius) ? Math.max(1, Math.min(30, layer.radius)) : 5.5;
      const tileTpl = renderer?.source?.tileTemplate || layer.nativeRegistration?.tileTemplate;
      const kind = layer.kind || renderer?.source?.layer?.kind || "polygon";

      let sig = "";
      let mode = "none";
      let feats = null;
      if (layer.nativeMvt && tileTpl) {
        mode = "mvt";
        sig = `mvt|${tileTpl}|${kind}|${layer.graphicsStorage ? 1 : 0}`;
      } else if (renderer?.url && renderer?.box?.isValid?.()) {
        mode = "image";
        const box = renderer.box;
        sig = `img|${renderer.url}|${box.w},${box.n},${box.e},${box.s}`;
      } else if (renderer?.url) {
        mode = "raster";
        sig = `ras|${renderer.url}|${renderer.options?.minZoom ?? 0}|${renderer.options?.maxZoom ?? 22}`;
      } else {
        feats = collectRendererFeatures(renderer, layer);
        if (feats && feats.length) {
          mode = "geojson";
          sig = `geo|${feats.length}`;
        }
      }
      activeSpecs.push({ layer, sid, visStr, renderer, opacity, color, weight, radius, tileTpl, kind, sig, mode, feats });
    }

    // 1. Remove obsolete sources & layers that are no longer in doc.layers (or when forceRebuild)
    let anyChanged = forceRebuild;
    if (!entry.styleSigs) entry.styleSigs = new Map();
    if (!entry.mfProxies) entry.mfProxies = new Map();
    const curStyle = glMap.getStyle?.();
    for (const l of (curStyle?.layers || []).slice().reverse()) {
      if (!l.id.startsWith("mf-lyr-")) continue;
      const m = l.id.match(/^mf-lyr-(mf-src-[^-]+(?:-[^-]+)*?)-(overview|fill|pat|line|pt|marker|raster)$/);
      const ownerSid = m ? m[1] : null;
      if (forceRebuild || !ownerSid || !wantedIds.has(ownerSid)) {
        try { if (glMap.getLayer(l.id)) glMap.removeLayer(l.id); } catch (_) {}
        anyChanged = true;
      }
    }
    for (const sid of Object.keys(curStyle?.sources || {})) {
      if (!sid.startsWith("mf-src-")) continue;
      if (forceRebuild || !wantedIds.has(sid)) {
        const oldProxy = entry.mfProxies.get(sid);
        if (oldProxy) { try { window.GWDecor07?.dispose?.(oldProxy); } catch (_) {} entry.mfProxies.delete(sid); }
        removeLayersForSource(sid);
        try { if (glMap.getSource(sid)) glMap.removeSource(sid); } catch (_) {}
        entry.sourceSigs.delete(sid);
        entry.styleSigs.delete(sid);
        anyChanged = true;
      }
    }

    // Helper: mirror full symbology (categorized colors, SLYR fill-pattern, dashes, opacity) onto layout glMap
    if (!entry.decorImagesMap) entry.decorImagesMap = new Map();
    const computeVectorStyleSig = (sp) => {
      const { layer, visStr, opacity, color, weight, radius, kind } = sp;
      const cat = layer.categorized;
      const catSig = cat && Array.isArray(cat.items)
        ? `${cat.field || ""}:${cat.items.length}:${cat.fallback || ""}:${cat.items.map((it) => `${it.value}=${it.color || ""}`).join(",")}`
        : "";
      const symSig = layer.categorizedSymbols ? Object.keys(layer.categorizedSymbols).length : 0;
      return `${visStr}|${opacity}|${color}|${weight}|${radius}|${kind}|${layer.strokeColor || ""}|${layer.symbolFillOpacity ?? ""}|${layer.symbolStrokeOpacity ?? ""}|${layer.symbolId || ""}|${symSig}|${catSig}`;
    };
    const applyMapFrameVectorStyle = (sp) => {
      const { layer, sid, visStr, opacity, color, weight, radius, kind } = sp;
      const lyrFill = "mf-lyr-" + sid + "-fill";
      const lyrPat = "mf-lyr-" + sid + "-pat";
      const lyrLine = "mf-lyr-" + sid + "-line";
      const lyrPt = "mf-lyr-" + sid + "-pt";
      const lyrMk = "mf-lyr-" + sid + "-marker";
      const cat = layer.categorized;
      let fillColorExpr = color;
      let lineColorExpr = layer.strokeColor || color;
      if (cat && Array.isArray(cat.items) && cat.items.length) {
        const items = layer.nativeMvt ? cat.items.slice(0, 64) : cat.items;
        const propName = layer.nativeMvt ? (layer.nativeCategoryProp || "__gw_category") : cat.field;
        const expr = ["match", ["to-string", ["get", propName]]];
        const lineExpr = ["match", ["to-string", ["get", propName]]];
        let hasLineIr = false;
        const seen = new Set();
        for (const it of items) {
          const val = String(it.value ?? "");
          if (!val || seen.has(val)) continue;
          seen.add(val);
          expr.push(val, it.color || color);
          const lyrStroke = layer.categorizedSymbols?.[val]?.layers?.find((l) => l.kind === "simple_line" && !l.nullColor && Number(l.opacity ?? 1) > 0);
          if (lyrStroke?.color) { lineExpr.push(val, lyrStroke.color); hasLineIr = true; }
        }
        if (expr.length >= 4) {
          expr.push(cat.fallback || "#94a3b8");
          fillColorExpr = expr;
          lineColorExpr = hasLineIr ? [...lineExpr, "#b8b2a6"] : expr;
        }
      }
      const symFillOp = Number.isFinite(layer.symbolFillOpacity) ? Math.max(0, Math.min(1, layer.symbolFillOpacity)) : 1;
      const symStrokeOp = Number.isFinite(layer.symbolStrokeOpacity) ? Math.max(0, Math.min(1, layer.symbolStrokeOpacity)) : 0.95;
      const effFillOp = Math.max(0, Math.min(1, opacity * symFillOp));
      const effLineOp = kind === "line" ? Math.max(0.2, opacity * symStrokeOp) : Math.max(0.15, opacity * symStrokeOp);
      if (glMap.getLayer(lyrFill)) {
        glMap.setLayoutProperty(lyrFill, "visibility", visStr);
        glMap.setPaintProperty(lyrFill, "fill-color", fillColorExpr);
        glMap.setPaintProperty(lyrFill, "fill-opacity", effFillOp);
      }
      if (glMap.getLayer(lyrPat)) {
        glMap.setLayoutProperty(lyrPat, "visibility", visStr);
      }
      if (glMap.getLayer(lyrLine)) {
        glMap.setLayoutProperty(lyrLine, "visibility", visStr);
        glMap.setPaintProperty(lyrLine, "line-color", lineColorExpr);
        glMap.setPaintProperty(lyrLine, "line-width", weight);
        glMap.setPaintProperty(lyrLine, "line-opacity", effLineOp);
      }
      if (glMap.getLayer(lyrPt)) {
        glMap.setLayoutProperty(lyrPt, "visibility", visStr);
        glMap.setPaintProperty(lyrPt, "circle-color", fillColorExpr);
        glMap.setPaintProperty(lyrPt, "circle-radius", radius);
      }
      if (glMap.getLayer(lyrMk)) {
        glMap.setLayoutProperty(lyrMk, "visibility", visStr);
      }
      let imgSet = entry.decorImagesMap.get(sid);
      if (!imgSet) { imgSet = new Set(); entry.decorImagesMap.set(sid, imgSet); }
      let mfProxy = entry.mfProxies.get(sid);
      if (!mfProxy || mfProxy.map?.raw !== glMap) {
        mfProxy = { id: "mf-lyr-" + sid, map: { raw: glMap }, _decorImages: imgSet };
        entry.mfProxies.set(sid, mfProxy);
      }
      try { window.GWDecor07?.apply?.(layer, mfProxy); } catch (_) {}
      if (glMap.getLayer(lyrMk)) {
        try { glMap.setLayoutProperty(lyrMk, "visibility", visStr); } catch (_) {}
      }
      if (glMap.getLayer(lyrPat)) {
        try { glMap.setLayoutProperty(lyrPat, "visibility", visStr); } catch (_) {}
      }
    };

    // 2. Non-destructively reconcile each layer: keep existing MVT/raster source alive if signature matches!
    for (const sp of activeSpecs) {
      const { layer, sid, visStr, renderer, opacity, color, weight, radius, tileTpl, kind, sig, mode, feats } = sp;
      if (mode === "none") continue;
      const hasSrc = Boolean(glMap.getSource(sid));
      const sameSig = !forceRebuild && hasSrc && entry.sourceSigs.get(sid) === sig && mode !== "geojson";

      try {
        if (sameSig) {
          // Fast, zero-flicker update: NEVER tear down live MVT/raster tiles!
          const lyrRas = "mf-lyr-" + sid + "-raster";
          if (glMap.getLayer(lyrRas)) {
            const rasSig = `ras|${visStr}|${opacity}`;
            if (entry.styleSigs.get(sid) !== rasSig) {
              glMap.setLayoutProperty(lyrRas, "visibility", visStr);
              glMap.setPaintProperty(lyrRas, "raster-opacity", opacity);
              entry.styleSigs.set(sid, rasSig);
              anyChanged = true;
            }
          } else {
            const vSig = computeVectorStyleSig(sp);
            if (entry.styleSigs.get(sid) !== vSig) {
              applyMapFrameVectorStyle(sp);
              entry.styleSigs.set(sid, vSig);
              anyChanged = true;
            }
          }
          continue;
        }

        // Source is new or changed (or geojson): update cleanly
        if (mode === "geojson" && hasSrc && glMap.getSource(sid)?.setData) {
          glMap.getSource(sid).setData({ type: "FeatureCollection", features: feats });
          entry.sourceSigs.set(sid, sig);
          applyMapFrameVectorStyle(sp);
          entry.styleSigs.set(sid, computeVectorStyleSig(sp));
          anyChanged = true;
          continue;
        }

        if (hasSrc) {
          const oldProxy = entry.mfProxies.get(sid);
          if (oldProxy) { try { window.GWDecor07?.dispose?.(oldProxy); } catch (_) {} entry.mfProxies.delete(sid); }
          removeLayersForSource(sid);
          try { glMap.removeSource(sid); } catch (_) {}
        }

        if (mode === "mvt") {
          const rawBbox = layer.nativeRegistration?.bounds;
          const mvtSrcDef = {
            type: "vector",
            tiles: ["gw://" + host + tileTpl],
            minzoom: 0,
            maxzoom: 22,
          };
          if (Array.isArray(rawBbox) && rawBbox.length === 4 && rawBbox.every((n) => Number.isFinite(Number(n)))) {
            mvtSrcDef.bounds = rawBbox.map(Number);
          }
          glMap.addSource(sid, mvtSrcDef);
          // Match maplibre-native.js: always minzoom: 0 for cadastre so polygons never vanish at low zoom!
          const base = { source: sid, "source-layer": "cadastre", minzoom: 0, layout: { visibility: visStr } };
          if (layer.graphicsStorage) {
            glMap.addLayer({ id: "mf-lyr-" + sid + "-fill", type: "fill", ...base, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": color, "fill-opacity": opacity } });
            glMap.addLayer({ id: "mf-lyr-" + sid + "-line", type: "line", ...base, filter: ["in", ["geometry-type"], ["literal", ["LineString", "Polygon"]]], paint: { "line-color": color, "line-width": weight } });
            glMap.addLayer({ id: "mf-lyr-" + sid + "-pt", type: "circle", ...base, filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": color, "circle-radius": radius } });
          } else if (kind === "polygon") {
            glMap.addLayer({ id: "mf-lyr-" + sid + "-fill", type: "fill", ...base, paint: { "fill-color": color, "fill-opacity": opacity } });
            glMap.addLayer({ id: "mf-lyr-" + sid + "-line", type: "line", ...base, paint: { "line-color": color, "line-width": weight } });
          } else if (kind === "line") {
            glMap.addLayer({ id: "mf-lyr-" + sid + "-line", type: "line", ...base, paint: { "line-color": color, "line-width": weight, "line-opacity": Math.max(0.2, opacity) } });
          } else {
            glMap.addLayer({ id: "mf-lyr-" + sid + "-pt", type: "circle", ...base, paint: { "circle-color": color, "circle-radius": radius, "circle-opacity": Math.max(0.2, opacity) } });
          }
          applyMapFrameVectorStyle(sp);
          entry.sourceSigs.set(sid, sig);
          entry.styleSigs.set(sid, computeVectorStyleSig(sp));
          anyChanged = true;
        } else if (mode === "image") {
          const box = renderer.box;
          glMap.addSource(sid, {
            type: "image",
            url: renderer.url,
            coordinates: [[box.w, box.n], [box.e, box.n], [box.e, box.s], [box.w, box.s]],
          });
          glMap.addLayer({ id: "mf-lyr-" + sid + "-raster", type: "raster", source: sid, layout: { visibility: visStr }, paint: { "raster-opacity": opacity } });
          entry.sourceSigs.set(sid, sig);
          entry.styleSigs.set(sid, `ras|${visStr}|${opacity}`);
          anyChanged = true;
        } else if (mode === "raster") {
          glMap.addSource(sid, {
            type: "raster",
            tiles: ["gwraster://" + host + renderer.url],
            tileSize: 256,
            minzoom: renderer.options?.minZoom ?? 0,
            maxzoom: renderer.options?.maxZoom ?? 22,
          });
          glMap.addLayer({ id: "mf-lyr-" + sid + "-raster", type: "raster", source: sid, layout: { visibility: visStr }, paint: { "raster-opacity": opacity } });
          entry.sourceSigs.set(sid, sig);
          entry.styleSigs.set(sid, `ras|${visStr}|${opacity}`);
          anyChanged = true;
        } else if (mode === "geojson") {
          glMap.addSource(sid, { type: "geojson", data: { type: "FeatureCollection", features: feats } });
          glMap.addLayer({ id: "mf-lyr-" + sid + "-fill", type: "fill", source: sid, filter: ["==", ["geometry-type"], "Polygon"], layout: { visibility: visStr }, paint: { "fill-color": color, "fill-opacity": opacity } });
          glMap.addLayer({ id: "mf-lyr-" + sid + "-line", type: "line", source: sid, filter: ["any", ["==", ["geometry-type"], "LineString"], ["==", ["geometry-type"], "Polygon"]], layout: { visibility: visStr }, paint: { "line-color": color, "line-width": weight } });
          glMap.addLayer({ id: "mf-lyr-" + sid + "-pt", type: "circle", source: sid, filter: ["==", ["geometry-type"], "Point"], layout: { visibility: visStr }, paint: { "circle-color": color, "circle-radius": radius } });
          applyMapFrameVectorStyle(sp);
          entry.sourceSigs.set(sid, sig);
          entry.styleSigs.set(sid, computeVectorStyleSig(sp));
          anyChanged = true;
        }
      } catch (_) {}
    }
    if (anyChanged) { try { glMap.triggerRepaint?.(); } catch (_) {} }
  }

  function syncSurroundElements(layout) {
    const lay = layout || getActiveLayout();
    if (!lay || !isActive()) return;
    const surroundTypes = new Set(["legend", "scaleBar", "text", "northArrow", "adjacentTable"]);
    for (const el of lay.elements) {
      if (surroundTypes.has(el.type)) {
        const box = els.world?.querySelector(`.gw-layout-el[data-el-id="${el.id}"]`);
        const page = lay.pages.find((p) => p.id === el.page_id);
        if (box && page) {
          box.querySelectorAll(":scope > :not(.gw-el-handle):not(.gw-el-rotate-stem):not(.gw-el-rotate-handle):not(.gw-el-lock-badge)").forEach((n) => n.remove());
          window.GWLayoutM3?.renderElement?.(lay, page, el, box, PX_PER_MM);
        }
      }
    }
  }

  function syncAllMapFramesAndSurrounds() {
    const layout = getActiveLayout();
    if (!layout) return;
    for (const el of layout.elements) {
      if (el.type === "mapFrame") {
        const entry = mapFrameRenderers.get(el.id);
        if (entry?.ready) syncMapFrameLayers(el, entry);
      }
    }
    syncSurroundElements(layout);
  }

  function applyMapFrameInteractions(el, entry) {
    const glMap = entry?.glMap;
    if (!glMap) return;
    const isInteractive = activeMapFrameId === el.id;
    const locked = Boolean(el.props?.scale_locked);
    if (isInteractive) {
      glMap.dragPan?.enable?.();
      if (locked) {
        glMap.scrollZoom?.disable?.();
        glMap.doubleClickZoom?.disable?.();
      } else {
        glMap.scrollZoom?.enable?.();
        glMap.doubleClickZoom?.enable?.();
      }
    } else {
      glMap.dragPan?.disable?.();
      glMap.scrollZoom?.disable?.();
      glMap.doubleClickZoom?.disable?.();
    }
  }

  function pushMapFrameHistory(el, center, zoom) {
    if (!el.props) el.props = {};
    const hist = Array.isArray(el.props.view_history) ? el.props.view_history : (el.props.view_history = []);
    let idx = Number.isInteger(el.props.view_history_index) ? el.props.view_history_index : hist.length - 1;
    const next = { center: [Number(center[0]), Number(center[1])], zoom: Number(zoom) };
    const cur = hist[idx];
    if (cur && Math.abs(cur.center[0] - next.center[0]) < 1e-8 && Math.abs(cur.center[1] - next.center[1]) < 1e-8 && Math.abs(cur.zoom - next.zoom) < 1e-6) {
      return;
    }
    hist.splice(idx + 1);
    hist.push(next);
    if (hist.length > 40) hist.shift();
    el.props.view_history_index = hist.length - 1;
  }

  function glMapJump(glMap, center, zoom, bearing = 0) {
    if (!glMap) return;
    const c = glMap.getCenter();
    const z = glMap.getZoom();
    const b = Number(glMap.getBearing?.() || 0);
    if (Math.abs(c.lat - center[0]) > 1e-8 || Math.abs(c.lng - center[1]) > 1e-8 || Math.abs(z - zoom) > 1e-6 || Math.abs(b - bearing) > 1e-4) {
      glMap.jumpTo({ center: [center[1], center[0]], zoom, bearing });
    }
  }

  function ensureMapFrameRenderer(el, container) {
    const GL = window.maplibregl;
    if (!GL || !container) return null;
    let entry = mapFrameRenderers.get(el.id);
    if (entry && entry.container !== container) {
      destroyMapFrameRenderer(el.id);
      entry = null;
    }
    const center = Array.isArray(el.props?.center) && el.props.center.length === 2 ? el.props.center : [32.05372, 118.7735];
    const zoom = Number.isFinite(el.props?.zoom) ? el.props.zoom : 15;
    if (!entry) {
      const glMap = new GL.Map({
        container,
        style: { version: 8, sources: {}, layers: [] },
        center: [center[1], center[0]],
        zoom,
        bearing: Number(el.props?.bearing) || 0,
        attributionControl: false,
        maxZoom: 22,
        dragRotate: false,
        preserveDrawingBuffer: true,
        canvasContextAttributes: { antialias: true, preserveDrawingBuffer: true },
        fadeDuration: 0,
      });
      entry = { glMap, container, el, mapId: el.props?.map_id || null, ready: false, syncingMove: false, sourceSigs: new Map() };
      mapFrameRenderers.set(el.id, entry);
      const canvas = glMap.getCanvas?.();
      if (canvas) {
        canvas.addEventListener("webglcontextlost", (ev) => {
          ev.preventDefault();
          const curEl = entry.el;
          const curCont = entry.container;
          destroyMapFrameRenderer(curEl.id);
          setTimeout(() => {
            if (curCont && document.body.contains(curCont)) ensureMapFrameRenderer(curEl, curCont);
          }, 120);
        });
      }
      glMap.on("load", () => {
        try {
          entry.ready = true;
          const curEl = entry.el || el;
          try { glMap.resize(); } catch (_) {}
          syncMapFrameLayers(curEl, entry);
          applyMapFrameInteractions(curEl, entry);
          const actLay = getActiveLayout();
          if (actLay) refreshMapFrameOverlays(actLay);
        } catch (err) {
          console.warn("[GWLayouts] mapFrame load sync error:", err);
        }
      });
      glMap.on("moveend", () => {
        try {
          const curEl = entry.el || el;
          if (entry.syncingMove || activeMapFrameId !== curEl.id) return;
          const c = glMap.getCenter();
          let z = glMap.getZoom();
          curEl.props.center = [c.lat, c.lng];
          if (curEl.props?.scale_locked && Number.isFinite(Number(curEl.props?.scale_denominator))) {
            const exactZ = zoomFromScale(curEl.props.scale_denominator, c.lat);
            if (Math.abs(exactZ - z) > 1e-4) {
              z = exactZ;
              queueMicrotask(() => {
                if (entry.glMap !== glMap) return;
                entry.syncingMove = true;
                try { glMap.jumpTo({ center: [c.lng, c.lat], zoom: exactZ, bearing: Number(curEl.props?.bearing || 0) }); } catch (_) {} finally { entry.syncingMove = false; }
              });
            }
            curEl.props.zoom = z;
          } else {
            curEl.props.zoom = z;
            curEl.props.scale_denominator = scaleFromZoom(z, c.lat);
          }
          pushMapFrameHistory(curEl, curEl.props.center, z);
          markDirty();
          const badge = container.parentElement?.querySelector(".gw-mf-badge");
          if (badge) {
            const doc = curEl.props?.map_id ? window.GWDocuments?.getDocument?.(curEl.props.map_id) : null;
            badge.textContent = `${doc ? doc.name : "未绑定地图"} · ${formatScale(curEl.props.scale_denominator)}${curEl.props?.scale_locked ? " [锁]" : ""}`;
          }
          const actLay = getActiveLayout();
          if (actLay) {
            refreshMapFrameOverlays(actLay);
            syncSurroundElements(actLay);
          }
          updateStatusbar();
        } catch (err) {
          console.warn("[GWLayouts] mapFrame moveend sync error:", err);
        }
      });
    } else {
      entry.el = el;
      entry.mapId = el.props?.map_id || null;
      try { entry.glMap.resize(); } catch (_) {}
      entry.syncingMove = true;
      try {
        glMapJump(entry.glMap, center, zoom, el.props?.bearing || 0);
      } finally {
        entry.syncingMove = false;
      }
      if (entry.ready) syncMapFrameLayers(el, entry);
    }
    applyMapFrameInteractions(el, entry);
    requestAnimationFrame(() => {
      try {
        entry.glMap.resize();
        entry.glMap.triggerRepaint?.();
      } catch (_) {}
    });
    return entry;
  }

  function snapWithGuide(layout, valMm, sizeMm, axis, ignoreIds) {
    const tolMm = 3.5 / Math.max(0.2, layout.view.zoom);
    const candidates = [];
    if (layout.aids.snap_grid) {
      const sp = Math.max(2, Number(layout.aids.grid_spacing_mm) || 10);
      candidates.push(Math.round(valMm / sp) * sp);
      candidates.push(Math.round((valMm + sizeMm) / sp) * sp);
    }
    if (layout.aids.snap_guides) {
      const list = axis === "x" ? (layout.aids.guides?.v || []) : (layout.aids.guides?.h || []);
      for (const g of list) candidates.push(Number(g));
    }
    if (layout.aids.snap_items) {
      const skip = ignoreIds instanceof Set ? ignoreIds : new Set([ignoreIds]);
      for (const other of layout.elements) {
        if (skip.has(other.id) || other.page_id !== layout.activePageId) continue;
        if (axis === "x") {
          candidates.push(other.geometry.x_mm, other.geometry.x_mm + other.geometry.width_mm / 2, other.geometry.x_mm + other.geometry.width_mm);
        } else {
          candidates.push(other.geometry.y_mm, other.geometry.y_mm + other.geometry.height_mm / 2, other.geometry.y_mm + other.geometry.height_mm);
        }
      }
    }
    const anchors = [0, sizeMm / 2, sizeMm];
    let bestVal = valMm;
    let bestGuide = null;
    let bestDist = tolMm;
    for (const c of candidates) {
      for (const a of anchors) {
        const d = Math.abs((valMm + a) - c);
        if (d < bestDist) {
          bestDist = d;
          bestVal = c - a;
          bestGuide = c;
        }
      }
    }
    return { val: Number(bestVal.toFixed(2)), guide: bestGuide };
  }

  function showSnapLines(pageId, xMm, yMm) {
    clearSnapLines();
    const sheet = els.world?.querySelector(`.gw-layout-page-wrap[data-page-id="${pageId}"] .gw-layout-page`);
    if (!sheet) return;
    if (xMm != null) {
      const v = document.createElement("div");
      v.className = "gw-layout-snap-line-v";
      v.style.left = (xMm * PX_PER_MM) + "px";
      sheet.appendChild(v);
    }
    if (yMm != null) {
      const h = document.createElement("div");
      h.className = "gw-layout-snap-line-h";
      h.style.top = (yMm * PX_PER_MM) + "px";
      sheet.appendChild(h);
    }
  }

  function clearSnapLines() {
    els.world?.querySelectorAll(".gw-layout-snap-line-h, .gw-layout-snap-line-v").forEach((n) => n.remove());
  }

  function createMapFrameElement(layout, page, geom) {
    const activeDoc = window.GWDocuments?.getDocument?.();
    const center = activeDoc?.center ? [...activeDoc.center] : [32.05372, 118.7735];
    const zoom = Number.isFinite(activeDoc?.zoom) ? activeDoc.zoom : 15;
    const scaleDenom = scaleFromZoom(zoom, center[0]);
    return {
      id: uid("mf"),
      type: "mapFrame",
      page_id: page.id,
      name: `地图框 ${seqMapFrame++}`,
      geometry: {
        x_mm: Number(geom.x_mm.toFixed(2)),
        y_mm: Number(geom.y_mm.toFixed(2)),
        width_mm: Math.max(15, Number(geom.width_mm.toFixed(2))),
        height_mm: Math.max(15, Number(geom.height_mm.toFixed(2))),
        rotation_deg: 0,
      },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: "#0f172a", border_width_mm: 0.4, background: "#ffffff" },
      props: {
        map_id: activeDoc?.id || null,
        center,
        zoom,
        scale_denominator: scaleDenom,
        bearing: 0,
        scale_locked: false,
        auto_extent_pending: !((activeDoc?.layers || []).some((l) => l && l.kind !== "table")),
        layer_overrides: {},
        view_history: [{ center: [...center], zoom }],
        view_history_index: 0,
      },
    };
  }


  function formatLonLat(val, isLon, secDecimals = 0) {
    const abs = Math.abs(val);
    const deg = Math.floor(abs);
    const minF = (abs - deg) * 60;
    const min = Math.floor(minF);
    const secRaw = (minF - min) * 60;
    const dec = Math.max(0, Math.min(3, Number(secDecimals) || 0));
    const sec = dec > 0 ? Number(secRaw.toFixed(dec)) : Math.round(secRaw);
    const dir = isLon ? (val >= 0 ? "E" : "W") : (val >= 0 ? "N" : "S");
    if (sec >= 60) return `${deg}°${String(min + 1).padStart(2, "0")}'00"${dir}`;
    if (dec === 0 && sec === 0) return `${deg}°${String(min).padStart(2, "0")}'00"${dir}`;
    const secStr = dec > 0 ? sec.toFixed(dec).padStart(3 + dec, "0") : String(sec).padStart(2, "0");
    return `${deg}°${String(min).padStart(2, "0")}'${secStr}"${dir}`;
  }

  // Ztgeo GeographicCoordinateFormatter.SplitDms: exact DD° + MM′SS″ (always includes seconds, no E/N suffix)
  function splitDmsParts(val, isLon, secDecimals = 0) {
    const abs = Math.abs(Number(val) || 0);
    const dec = Math.max(0, Math.min(3, Number(secDecimals) || 0));
    const factor = Math.pow(10, dec);
    const scaledSeconds = Math.round(abs * 3600 * factor);
    const degUnit = 3600 * factor;
    const minUnit = 60 * factor;
    const degrees = Math.floor(scaledSeconds / degUnit);
    const rem = scaledSeconds % degUnit;
    const minutes = Math.floor(rem / minUnit);
    const seconds = (rem % minUnit) / factor;
    const degStr = `${String(degrees).padStart(isLon ? 3 : 2, "0")}°`;
    const minStr = String(minutes).padStart(2, "0");
    const secStr = dec > 0 ? seconds.toFixed(dec).padStart(3 + dec, "0") : String(Math.round(seconds)).padStart(2, "0");
    const msStr = `${minStr}′${secStr}″`;
    return { deg: degStr, ms: msStr, full: `${degStr}${msStr}` };
  }

  // Scale a fixed grid interval by clean 2x / 5x / 10x multiples when zoomed far out so ticks span the full frame
  function autoScaleFixedStep(span, baseStep, maxLines = 22) {
    let step = baseStep;
    if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(step) || step <= 0) return step;
    const mults = [1, 2, 5];
    let pow10 = 1;
    let guard = 0;
    while (span / step > maxLines && guard < 24) {
      guard++;
      let found = false;
      for (const m of mults) {
        const cand = baseStep * m * pow10;
        if (cand > step && span / cand <= maxLines) {
          step = cand;
          found = true;
          break;
        }
      }
      if (found) break;
      pow10 *= 10;
      step = baseStep * pow10;
    }
    return step;
  }

  function lonLatToWebMercator(lon, lat) {
    const x = lon * 20037508.34 / 180;
    const clampedLat = Math.max(-85, Math.min(85, lat));
    const y = Math.log(Math.tan((90 + clampedLat) * Math.PI / 360)) / (Math.PI / 180) * 20037508.34 / 180;
    return [x, y];
  }

  // CGCS2000 Gauss-Kruger 3-degree / 6-degree zone forward projection (GB spec 4.1.1)
  function lonLatToGauss3(lon, lat, zoneOverride, degWidth = 3) {
    const a = 6378137.0;
    const f = 1 / 298.257222101;
    const e2 = 2 * f - f * f;
    const ep2 = e2 / (1 - e2);
    const is6 = Number(degWidth) === 6;
    const zone = Number.isFinite(Number(zoneOverride)) && Number(zoneOverride) > 0
      ? Math.round(Number(zoneOverride))
      : (is6 ? Math.floor(lon / 6) + 1 : Math.floor((lon + 1.5) / 3));
    const L0 = is6 ? (zone * 6 - 3) : (zone * 3);
    const B = lat * Math.PI / 180;
    const l = (lon - L0) * Math.PI / 180;
    const sinB = Math.sin(B), cosB = Math.cos(B), tanB = Math.tan(B);
    const N = a / Math.sqrt(1 - e2 * sinB * sinB);
    const t2 = tanB * tanB;
    const eta2 = ep2 * cosB * cosB;
    const m0 = a * (1 - e2);
    const m2 = 1.5 * e2 * m0;
    const m4 = 1.25 * e2 * m2;
    const m6 = (7 / 6) * e2 * m4;
    const a0 = m0 + m2 / 2 + (3 / 8) * m4 + (5 / 16) * m6;
    const a2 = m2 / 2 + m4 / 2 + (15 / 32) * m6;
    const a4 = m4 / 8 + (3 / 16) * m6;
    const a6 = m6 / 32;
    const X = a0 * B - (a2 / 2) * Math.sin(2 * B) + (a4 / 4) * Math.sin(4 * B) - (a6 / 6) * Math.sin(6 * B);
    const l2 = l * l, cos2 = cosB * cosB;
    const north = X + (N / 2) * sinB * cosB * l2 * (1 + (cos2 / 12) * (5 - t2 + 9 * eta2 + 4 * eta2 * eta2) * l2);
    const east = 500000 + zone * 1000000 + N * cosB * l * (1 + (cos2 / 6) * (1 - t2 + eta2) * l2 + (cos2 * cos2 / 120) * (5 - 18 * t2 + t2 * t2 + 14 * eta2 - 58 * eta2 * t2) * l2 * l2);
    return { north, east, zone };
  }

  function pickNiceStep(span, targetDivs, steps) {
    if (!Number.isFinite(span) || span <= 0) return steps[0];
    const ideal = span / Math.max(2, targetDivs);
    for (const s of steps) {
      if (s >= ideal * 0.72) return s;
    }
    return steps[steps.length - 1];
  }

  function buildMapFrameGridSvg(el, wPx, hPx) {
    const grid = el.props?.grid;
    if (!grid || (!grid.enabled && !grid.double_frame)) return "";
    const color = grid.color || "#0f172a";
    const lineColor = grid.line_color || "rgba(15, 23, 42, 0.32)";
    const fontSize = Math.max(7, Number(grid.font_size || 8.5));
    const gapPx = Math.max(3.5, Number(grid.frame_gap_mm ?? 7.0) * PX_PER_MM);
    const outerW = Math.max(0.7, Number(grid.outer_width_mm ?? 0.9) * PX_PER_MM * 0.65);
    const innerW = Math.max(0.4, Number(grid.inner_width_mm ?? 0.25) * PX_PER_MM * 0.65);
    const parts = [];

    if (grid.double_frame) {
      parts.push(`<rect x="${(-gapPx).toFixed(1)}" y="${(-gapPx).toFixed(1)}" width="${(wPx + gapPx * 2).toFixed(1)}" height="${(hPx + gapPx * 2).toFixed(1)}" fill="none" stroke="${color}" stroke-width="${outerW.toFixed(2)}"/>`);
      parts.push(`<rect x="0" y="0" width="${wPx.toFixed(1)}" height="${hPx.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${innerW.toFixed(2)}"/>`);
      // Corner extension lines connecting inner & outer neatlines (GB/T 20257 / 14-1 Cadastral spec)
      const corners = [
        [0, 0, -gapPx, 0, 0, -gapPx],
        [wPx, 0, wPx + gapPx, 0, wPx, -gapPx],
        [0, hPx, -gapPx, hPx, 0, hPx + gapPx],
        [wPx, hPx, wPx + gapPx, hPx, wPx, hPx + gapPx],
      ];
      for (const [cx, cy, hx, hy, vx, vy] of corners) {
        parts.push(`<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="${color}" stroke-width="${innerW.toFixed(2)}"/>`);
        parts.push(`<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${vx.toFixed(1)}" y2="${vy.toFixed(1)}" stroke="${color}" stroke-width="${innerW.toFixed(2)}"/>`);
      }
    }

    const entry = mapFrameRenderers.get(el.id);
    let minX, minY, maxX, maxY;
    const b = entry?.glMap?.getBounds?.();
    if (b) {
      minX = b.getWest(); maxX = b.getEast(); minY = b.getSouth(); maxY = b.getNorth();
    } else {
      const c = el.props?.center || [32.05, 118.77];
      const sc = Number(el.props?.scale_denominator || 10000);
      const halfLon = ((el.geometry?.width_mm || 200) * sc / 2000) / (111320 * Math.cos((c[0] * Math.PI) / 180));
      const halfLat = ((el.geometry?.height_mm || 140) * sc / 2000) / 110540;
      minX = c[1] - halfLon; maxX = c[1] + halfLon; minY = c[0] - halfLat; maxY = c[0] + halfLat;
    }

    const mode = grid.type || "graticule"; // "graticule" | "gauss_km" | "gauss6_km" | "kilometer"
    const isProj = mode === "gauss_km" || mode === "gauss6_km" || mode === "kilometer";
    const userDec = grid.coord_decimals !== undefined && grid.coord_decimals !== "" && grid.coord_decimals !== null
      ? Math.max(0, Math.min(3, Number(grid.coord_decimals)))
      : null;

    const projPt = (lon, lat) => {
      if (mode === "gauss_km" || mode === "gauss6_km") {
        const g = lonLatToGauss3(lon, lat, grid.gauss_zone, mode === "gauss6_km" ? 6 : 3);
        return [g.east, g.north];
      }
      return lonLatToWebMercator(lon, lat);
    };

    const fmtProjParts = (meters, stepM, showPrefix = true) => {
      if (grid.coord_unit === "m") {
        const d = userDec !== null ? userDec : (stepM < 1 ? 2 : 0);
        const s = meters.toFixed(d);
        return { small: "", large: s, full: s };
      }
      const km = meters / 1000;
      const autoDec = stepM >= 1000 ? 0 : (stepM >= 100 ? 1 : 2);
      const d = userDec !== null ? userDec : autoDec;
      if (mode === "kilometer") {
        const s = `${km.toFixed(d)} km`;
        return { small: "", large: s, full: s };
      }
      const raw = km.toFixed(d);
      if (grid.gb_omit_prefix && d === 0 && raw.length >= 4) {
        const prefix = raw.slice(0, raw.length - 3);
        const main = raw.slice(raw.length - 3);
        return showPrefix
          ? { small: prefix, large: main, full: `<tspan font-size="0.72em" dy="-0.22em">${prefix}</tspan><tspan dy="0.22em">${main}</tspan>` }
          : { small: "", large: main, full: main };
      }
      return { small: "", large: raw, full: raw };
    };

    const useDmsCorner = grid.corner_coord_mode === "dms" || (grid.corner_coord_mode !== "proj" && (mode === "gauss_km" || mode === "gauss6_km") && grid.double_frame);
    const fmtCorner = (lon, lat, isX) => {
      if (isProj && !useDmsCorner) {
        const [ex, ny] = projPt(lon, lat);
        const unitDiv = grid.coord_unit === "m" ? 1 : 1000;
        const d = userDec !== null ? userDec : 2;
        return isX ? (ex / unitDiv).toFixed(d) : (ny / unitDiv).toFixed(d);
      }
      return isX ? formatLonLat(lon, true, userDec ?? 0) : formatLonLat(lat, false, userDec ?? 0);
    };

    const fontFam = "'Microsoft YaHei',Consolas,sans-serif";
    const labelPos = grid.label_pos || (grid.double_frame ? "band" : "outside"); // "band" | "outside" | "inside"
    const cornerLabelPos = grid.corner_label_pos || (grid.double_frame ? "band" : "outside"); // "band" | "outside"
    const cornerLayout = grid.corner_layout || (useDmsCorner ? "gb_split" : "single_line"); // "gb_split" | "single_line"
    const labelOffPx = Math.max(0.5, Number(grid.label_offset_mm ?? 1.5)) * PX_PER_MM;

    // Corner coordinate labels:
    // - "gb_split" (Ztgeo GeographicCornerAnnotationLayout & GB/T B.3): latitude splits vertically across horizontal corner extension line (deg above, MM′SS″ below); longitude splits horizontally across vertical corner extension line (deg left, MM′SS″ right) hugging outer neatline. Zero squishing!
    // - "single_line": classic single-line corner box style (e.g. projected XX.00 / XX.50).
    if (grid.double_frame && grid.corner_labels !== false) {
      const cfs = Math.max(6, fontSize - 0.8);
      if (cornerLabelPos === "band" && useDmsCorner && cornerLayout === "gb_split") {
        const dmsDec = userDec ?? 0;
        const nwLat = splitDmsParts(maxY, false, dmsDec), nwLon = splitDmsParts(minX, true, dmsDec);
        const neLat = splitDmsParts(maxY, false, dmsDec), neLon = splitDmsParts(maxX, true, dmsDec);
        const swLat = splitDmsParts(minY, false, dmsDec), swLon = splitDmsParts(minX, true, dmsDec);
        const seLat = splitDmsParts(minY, false, dmsDec), seLon = splitDmsParts(maxX, true, dmsDec);
        // Scale corner font cleanly to fit 8mm neatline band without any distortion/squishing
        const latPadX = Math.max(1.2, 0.45 * PX_PER_MM);
        const latGapY = Math.max(1.2, 0.35 * PX_PER_MM);
        const lonGapX = Math.max(1.2, 0.45 * PX_PER_MM);
        const lonOuterPadY = Math.max(1.8, 0.55 * PX_PER_MM);
        const maxSideW = Math.max(12, gapPx - latPadX - 0.45 * PX_PER_MM);
        const sampleMsLen = Math.max(nwLat.ms.length, nwLon.ms.length);
        const maxFitFs = maxSideW / (sampleMsLen * 0.58);
        const splitFs = Math.max(5.5, Math.min(cfs, 7.8, maxFitFs));
        const glyphH = splitFs * 0.82;
        const mkSplit = (x, y, anchor, txt) =>
          `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" font-size="${splitFs.toFixed(2)}" fill="${color}" font-family="${fontFam}">${txt}</text>`;
        const drawSplitCorner = (isWest, isNorth, latP, lonP) => {
          const edgeX = isWest ? 0 : wPx;
          const edgeY = isNorth ? 0 : hPx;
          // Latitude straddles horizontal corner extension line (deg above, MM′SS″ below)
          const latX = isWest ? (edgeX - latPadX) : (edgeX + latPadX);
          const latAnchor = isWest ? "end" : "start";
          parts.push(mkSplit(latX, edgeY - latGapY, latAnchor, latP.deg));
          parts.push(mkSplit(latX, edgeY + latGapY + glyphH, latAnchor, latP.ms));
          // Longitude straddles vertical corner extension line (deg left, MM′SS″ right) near outer neatline
          const lonY = isNorth ? (-gapPx + lonOuterPadY + glyphH) : (hPx + gapPx - lonOuterPadY);
          parts.push(mkSplit(edgeX - lonGapX, lonY, "end", lonP.deg));
          parts.push(mkSplit(edgeX + lonGapX, lonY, "start", lonP.ms));
        };
        drawSplitCorner(true, true, nwLat, nwLon);
        drawSplitCorner(false, true, neLat, neLon);
        drawSplitCorner(true, false, swLat, swLon);
        drawSplitCorner(false, false, seLat, seLon);
      } else {
        const swN = fmtCorner(minX, minY, false), swE = fmtCorner(minX, minY, true);
        const nwN = fmtCorner(minX, maxY, false), nwE = fmtCorner(minX, maxY, true);
        const neN = fmtCorner(maxX, maxY, false), neE = fmtCorner(maxX, maxY, true);
        const seN = fmtCorner(maxX, minY, false), seE = fmtCorner(maxX, minY, true);
        if (cornerLabelPos === "band") {
          const pad = Math.min(2.6, Math.max(1.2, gapPx * 0.1));
          const maxBoxW = Math.max(14, gapPx - pad * 2);
          const mkCornerTxt = (x, y, anchor, txt, fitBox = true) => {
            const estW = String(txt).length * cfs * 0.56;
            let fsUse = cfs;
            if (fitBox && estW > maxBoxW) {
              fsUse = Math.max(5.0, cfs * (maxBoxW / estW));
            }
            return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" font-size="${fsUse.toFixed(2)}" fill="${color}" font-family="${fontFam}">${txt}</text>`;
          };
          const topBandY = -gapPx + Math.min(gapPx * 0.48, cfs + pad);
          const botBandY = hPx + gapPx - pad;
          // NW
          parts.push(mkCornerTxt(-pad, -pad, "end", nwN, true));
          parts.push(mkCornerTxt(pad, topBandY, "start", nwE, false));
          // NE
          parts.push(mkCornerTxt(wPx + pad, -pad, "start", neN, true));
          parts.push(mkCornerTxt(wPx - pad, topBandY, "end", neE, false));
          // SW
          parts.push(mkCornerTxt(-pad, hPx + cfs + pad * 0.6, "end", swN, true));
          parts.push(mkCornerTxt(pad, botBandY, "start", swE, false));
          // SE
          parts.push(mkCornerTxt(wPx + pad, hPx + cfs + pad * 0.6, "start", seN, true));
          parts.push(mkCornerTxt(wPx - pad, botBandY, "end", seE, false));
        } else {
          const outPad = Math.max(2.5, labelOffPx * 0.7);
          // NW & NE
          parts.push(`<text x="${(-gapPx - outPad).toFixed(1)}" y="0" dominant-baseline="central" text-anchor="end" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${nwN}</text>`);
          parts.push(`<text x="1" y="${(-gapPx - outPad).toFixed(1)}" text-anchor="start" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${nwE}</text>`);
          parts.push(`<text x="${(wPx + gapPx + outPad).toFixed(1)}" y="0" dominant-baseline="central" text-anchor="start" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${neN}</text>`);
          parts.push(`<text x="${(wPx - 1).toFixed(1)}" y="${(-gapPx - outPad).toFixed(1)}" text-anchor="end" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${neE}</text>`);
          // SW & SE
          parts.push(`<text x="${(-gapPx - outPad).toFixed(1)}" y="${hPx.toFixed(1)}" dominant-baseline="central" text-anchor="end" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${swN}</text>`);
          parts.push(`<text x="1" y="${(hPx + gapPx + cfs + outPad - 0.5).toFixed(1)}" text-anchor="start" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${swE}</text>`);
          parts.push(`<text x="${(wPx + gapPx + outPad).toFixed(1)}" y="${hPx.toFixed(1)}" dominant-baseline="central" text-anchor="start" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${seN}</text>`);
          parts.push(`<text x="${(wPx - 1).toFixed(1)}" y="${(hPx + gapPx + cfs + outPad - 0.5).toFixed(1)}" text-anchor="end" font-size="${cfs}" fill="${color}" font-family="${fontFam}">${seE}</text>`);
        }
      }
    }

    if (grid.enabled) {
      const targetDivsX = Math.max(2, Math.min(12, Number(grid.divisions_x || 5)));
      const targetDivsY = Math.max(2, Math.min(12, Number(grid.divisions_y || 4)));
      const showLines = grid.style !== "crosshairs" && grid.style !== "ticks";
      const showCross = grid.style === "crosshairs";
      const showLabels = grid.show_labels !== false;

      // Neatline-band tick/connection mode (Ztgeo GridSystemPolicy & LargeScaleFrameTickGeometry):
      // "short_tick" | "connect_both" | "connect_tb" | "connect_lr" | "none"
      const bandMode = grid.band_line_mode || "short_tick";
      const shortTickPx = Math.max(1.5, Number(grid.tick_len_mm ?? 1.5) * PX_PER_MM);
      const tickLenTB = bandMode === "none" ? 0
        : (bandMode === "connect_both" || bandMode === "connect_tb") ? (grid.double_frame ? gapPx : shortTickPx)
        : (grid.double_frame ? Math.min(gapPx, shortTickPx) : shortTickPx);
      const tickLenLR = bandMode === "none" ? 0
        : (bandMode === "connect_both" || bandMode === "connect_lr") ? (grid.double_frame ? gapPx : shortTickPx)
        : (grid.double_frame ? Math.min(gapPx, shortTickPx) : shortTickPx);

      // Compute grid label positions for all 4 sides ("band" | "outside" | "inside")
      const inBand = grid.double_frame && labelPos === "band";
      const inMap = labelPos === "inside";
      const topLabelY = inBand ? (-Math.min(gapPx * 0.54, Math.max(fontSize * 0.65, labelOffPx + fontSize * 0.4)))
        : inMap ? (labelOffPx + fontSize * 0.55)
        : (-gapPx - Math.max(2.5, labelOffPx));
      const botLabelY = inBand ? (hPx + Math.min(gapPx * 0.54, Math.max(fontSize * 0.65, labelOffPx + fontSize * 0.4)))
        : inMap ? (hPx - labelOffPx - fontSize * 0.45)
        : (hPx + gapPx + fontSize + Math.max(2, labelOffPx * 0.6));
      const leftLabelX = inBand ? (-gapPx * 0.5)
        : inMap ? (labelOffPx + 1)
        : (-gapPx - Math.max(3, labelOffPx));
      const rightLabelX = inBand ? (wPx + gapPx * 0.5)
        : inMap ? (wPx - labelOffPx - 1)
        : (wPx + gapPx + Math.max(3, labelOffPx));
      const leftAnchor = inBand ? "middle" : (inMap ? "start" : "end");
      const rightAnchor = inBand ? "middle" : (inMap ? "end" : "start");
      const bandBgPad = inBand && (bandMode === "connect_both" || bandMode === "connect_tb" || bandMode === "connect_lr");

      const xPos = [];
      const yPos = [];

      if (isProj) {
        const [eSW, nSW] = projPt(minX, minY);
        const [eNE, nNE] = projPt(maxX, maxY);
        const minE = Math.min(eSW, eNE), maxE = Math.max(eSW, eNE);
        const minN = Math.min(nSW, nNE), maxN = Math.max(nSW, nNE);
        const niceMeters = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000, 200000, 500000];
        let useStepE, useStepN;
        if (grid.interval_mode === "fixed" && Number(grid.interval_x) > 0 && Number(grid.interval_y) > 0) {
          useStepE = autoScaleFixedStep(maxE - minE, Math.max(5, Number(grid.interval_x)), 22);
          useStepN = autoScaleFixedStep(maxN - minN, Math.max(5, Number(grid.interval_y)), 22);
        } else {
          const stepE = pickNiceStep(maxE - minE, targetDivsX, niceMeters);
          const stepN = pickNiceStep(maxN - minN, targetDivsY, niceMeters);
          const sqStep = pickNiceStep(Math.max(maxE - minE, maxN - minN), Math.max(targetDivsX, targetDivsY), niceMeters);
          useStepE = (maxE - minE) / sqStep >= 2 ? sqStep : stepE;
          useStepN = (maxN - minN) / sqStep >= 2 ? sqStep : stepN;
        }

        const startE = Math.ceil(minE / useStepE) * useStepE;
        const rawE = [];
        for (let e = startE; e < maxE && rawE.length < 28; e += useStepE) {
          const frac = (e - minE) / (maxE - minE);
          if (frac <= 0.02 || frac >= 0.98) continue;
          rawE.push({ px: frac * wPx, val: e });
        }
        rawE.forEach((item, idx) => {
          const p = fmtProjParts(item.val, useStepE, idx === 0 || idx === rawE.length - 1);
          xPos.push({ px: item.px, lbl: p.full, small: p.small, large: p.large });
        });
        const startN = Math.ceil(minN / useStepN) * useStepN;
        const rawN = [];
        for (let n = startN; n < maxN && rawN.length < 28; n += useStepN) {
          const frac = (maxN - n) / (maxN - minN);
          if (frac <= 0.02 || frac >= 0.98) continue;
          rawN.push({ py: frac * hPx, val: n });
        }
        rawN.forEach((item, idx) => {
          const p = fmtProjParts(item.val, useStepN, idx === 0 || idx === rawN.length - 1);
          yPos.push({ py: item.py, lbl: p.full, small: p.small, large: p.large });
        });
      } else {
        const niceDeg = [5 / 3600, 10 / 3600, 15 / 3600, 30 / 3600, 1 / 60, 2 / 60, 5 / 60, 10 / 60, 15 / 60, 30 / 60, 1, 2, 5, 10, 15, 30];
        const stepLon = (grid.interval_mode === "fixed" && Number(grid.interval_x) > 0)
          ? autoScaleFixedStep(maxX - minX, Number(grid.interval_x) / 3600, 22)
          : pickNiceStep(maxX - minX, targetDivsX, niceDeg);
        const stepLat = (grid.interval_mode === "fixed" && Number(grid.interval_y) > 0)
          ? autoScaleFixedStep(maxY - minY, Number(grid.interval_y) / 3600, 22)
          : pickNiceStep(maxY - minY, targetDivsY, niceDeg);
        const startLon = Math.ceil(minX / stepLon) * stepLon;
        for (let lon = startLon; lon < maxX && xPos.length < 28; lon += stepLon) {
          const frac = (lon - minX) / (maxX - minX);
          if (frac <= 0.02 || frac >= 0.98) continue;
          const s = formatLonLat(lon, true, userDec ?? 0);
          xPos.push({ px: frac * wPx, lbl: s, small: "", large: s });
        }
        const startLat = Math.ceil(minY / stepLat) * stepLat;
        for (let lat = startLat; lat < maxY && yPos.length < 28; lat += stepLat) {
          const frac = (maxY - lat) / (maxY - minY);
          if (frac <= 0.02 || frac >= 0.98) continue;
          const s = formatLonLat(lat, false, userDec ?? 0);
          yPos.push({ py: frac * hPx, lbl: s, small: "", large: s });
        }
      }

      const haloAttr = bandBgPad ? ' paint-order="stroke" stroke="#ffffff" stroke-width="2.0" stroke-linejoin="round"' : "";
      const cornerAvoidX = cornerLabelPos === "band" ? Math.max(36, fontSize * 4.4) : 42;
      const cornerAvoidY = cornerLabelPos === "band" ? Math.max(20, fontSize * 2.4) : 22;
      const inwardTickPx = Math.max(0, Math.min(30, Number(grid.inward_tick_mm || 0) * PX_PER_MM));
      const lrDir = grid.left_right_label_dir || "auto";
      const tbConnect = inBand && (bandMode === "connect_both" || bandMode === "connect_tb");
      const lrConnect = inBand && (bandMode === "connect_both" || bandMode === "connect_lr");
      const topBandMidY = -gapPx * 0.5;
      const botBandMidY = hPx + gapPx * 0.5;
      const tbStraddleGap = Math.max(2.0, 0.7 * PX_PER_MM);

      for (const xp of xPos) {
        const px = xp.px;
        if (showLines) {
          parts.push(`<line x1="${px.toFixed(1)}" y1="0" x2="${px.toFixed(1)}" y2="${hPx.toFixed(1)}" stroke="${lineColor}" stroke-width="0.65" stroke-dasharray="${grid.dashed ? "4,3" : ""}"/>`);
        }
        if (inwardTickPx > 0) {
          parts.push(`<line x1="${px.toFixed(1)}" y1="0" x2="${px.toFixed(1)}" y2="${inwardTickPx.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
          parts.push(`<line x1="${px.toFixed(1)}" y1="${(hPx - inwardTickPx).toFixed(1)}" x2="${px.toFixed(1)}" y2="${hPx.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
        }
        if (tickLenTB > 0) {
          parts.push(`<line x1="${px.toFixed(1)}" y1="${(-tickLenTB).toFixed(1)}" x2="${px.toFixed(1)}" y2="0" stroke="${color}" stroke-width="0.8"/>`);
          parts.push(`<line x1="${px.toFixed(1)}" y1="${hPx.toFixed(1)}" x2="${px.toFixed(1)}" y2="${(hPx + tickLenTB).toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
        }
        if (showLabels && px > cornerAvoidX && px < wPx - cornerAvoidX) {
          if (tbConnect) {
            // Ztgeo AddRectangularXLabel: straddle connecting band line (small prefix left, main digits right, centered in band)
            const smFs = Math.max(5.2, fontSize * 0.72);
            const smDy = -fontSize * 0.16;
            if (xp.small) {
              parts.push(`<text x="${(px - tbStraddleGap).toFixed(1)}" y="${(topBandMidY + smDy).toFixed(1)}" dominant-baseline="central" text-anchor="end" font-size="${smFs.toFixed(2)}" fill="${color}" font-family="${fontFam}">${xp.small}</text>`);
              parts.push(`<text x="${(px - tbStraddleGap).toFixed(1)}" y="${(botBandMidY + smDy).toFixed(1)}" dominant-baseline="central" text-anchor="end" font-size="${smFs.toFixed(2)}" fill="${color}" font-family="${fontFam}">${xp.small}</text>`);
            }
            parts.push(`<text x="${(px + tbStraddleGap).toFixed(1)}" y="${topBandMidY.toFixed(1)}" dominant-baseline="central" text-anchor="start" font-size="${fontSize}" fill="${color}" font-family="${fontFam}">${xp.large}</text>`);
            parts.push(`<text x="${(px + tbStraddleGap).toFixed(1)}" y="${botBandMidY.toFixed(1)}" dominant-baseline="central" text-anchor="start" font-size="${fontSize}" fill="${color}" font-family="${fontFam}">${xp.large}</text>`);
          } else {
            const bl = (inBand || inMap) ? ' dominant-baseline="central"' : "";
            parts.push(`<text x="${px.toFixed(1)}" y="${topLabelY.toFixed(1)}"${bl} text-anchor="middle" font-size="${fontSize}" fill="${color}" font-family="${fontFam}"${haloAttr}>${xp.lbl}</text>`);
            parts.push(`<text x="${px.toFixed(1)}" y="${botLabelY.toFixed(1)}"${bl} text-anchor="middle" font-size="${fontSize}" fill="${color}" font-family="${fontFam}"${haloAttr}>${xp.lbl}</text>`);
          }
        }
      }
      for (const yp of yPos) {
        const py = yp.py;
        if (showLines) {
          parts.push(`<line x1="0" y1="${py.toFixed(1)}" x2="${wPx.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${lineColor}" stroke-width="0.65" stroke-dasharray="${grid.dashed ? "4,3" : ""}"/>`);
        }
        if (inwardTickPx > 0) {
          parts.push(`<line x1="0" y1="${py.toFixed(1)}" x2="${inwardTickPx.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
          parts.push(`<line x1="${(wPx - inwardTickPx).toFixed(1)}" y1="${py.toFixed(1)}" x2="${wPx.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
        }
        if (tickLenLR > 0) {
          parts.push(`<line x1="${(-tickLenLR).toFixed(1)}" y1="${py.toFixed(1)}" x2="0" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
          parts.push(`<line x1="${wPx.toFixed(1)}" y1="${py.toFixed(1)}" x2="${(wPx + tickLenLR).toFixed(1)}" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
        }
        // Upright horizontal (字头向北 per PDF A.2.c) or vertical along band per left_right_label_dir
        if (showLabels && py > cornerAvoidY && py < hPx - cornerAvoidY) {
          const plainLen = String(yp.lbl).replace(/<[^>]+>/g, "").length;
          const autoRotate = lrDir === "auto" && inBand && !isProj && (plainLen * fontSize * 0.56 > gapPx - 3);
          const rotDeg = lrDir === "vertical_ccw" || autoRotate ? -90 : (lrDir === "vertical_cw" ? 90 : 0);
          if (rotDeg !== 0) {
            parts.push(`<text x="${leftLabelX.toFixed(1)}" y="${py.toFixed(1)}" dominant-baseline="central" text-anchor="middle" transform="rotate(${rotDeg} ${leftLabelX.toFixed(1)} ${py.toFixed(1)})" font-size="${fontSize}" fill="${color}" font-family="${fontFam}"${haloAttr}>${yp.lbl}</text>`);
            parts.push(`<text x="${rightLabelX.toFixed(1)}" y="${py.toFixed(1)}" dominant-baseline="central" text-anchor="middle" transform="rotate(${rotDeg} ${rightLabelX.toFixed(1)} ${py.toFixed(1)})" font-size="${fontSize}" fill="${color}" font-family="${fontFam}"${haloAttr}>${yp.lbl}</text>`);
          } else if (lrConnect) {
            // Ztgeo AddRectangularHorizontalYLabel: sit strictly ABOVE the horizontal band line (0.6mm clearance, alphabetic baseline) and auto-fit cleanly inside band width (0.5mm margin each side)
            const yAbove = py - Math.max(2.1, 0.6 * PX_PER_MM);
            const maxAllowedW = Math.max(12, gapPx - 1.1 * PX_PER_MM);
            const effChars = (yp.small ? yp.small.length * 0.72 : 0) + String(yp.large || "").length;
            const estW = effChars * fontSize * 0.60;
            const fitFs = estW > maxAllowedW ? Math.max(5.2, fontSize * (maxAllowedW / estW)) : fontSize;
            parts.push(`<text x="${leftLabelX.toFixed(1)}" y="${yAbove.toFixed(1)}" text-anchor="middle" font-size="${fitFs.toFixed(2)}" fill="${color}" font-family="${fontFam}">${yp.lbl}</text>`);
            parts.push(`<text x="${rightLabelX.toFixed(1)}" y="${yAbove.toFixed(1)}" text-anchor="middle" font-size="${fitFs.toFixed(2)}" fill="${color}" font-family="${fontFam}">${yp.lbl}</text>`);
          } else {
            const maxAllowedW = inBand ? Math.max(12, gapPx - 1.1 * PX_PER_MM) : Infinity;
            const effChars = (yp.small ? yp.small.length * 0.72 : 0) + String(yp.large || "").length;
            const estW = effChars * fontSize * 0.60;
            const fitFs = (inBand && estW > maxAllowedW) ? Math.max(5.2, fontSize * (maxAllowedW / estW)) : fontSize;
            parts.push(`<text x="${leftLabelX.toFixed(1)}" y="${py.toFixed(1)}" dominant-baseline="central" text-anchor="${leftAnchor}" font-size="${fitFs.toFixed(2)}" fill="${color}" font-family="${fontFam}"${haloAttr}>${yp.lbl}</text>`);
            parts.push(`<text x="${rightLabelX.toFixed(1)}" y="${py.toFixed(1)}" dominant-baseline="central" text-anchor="${rightAnchor}" font-size="${fitFs.toFixed(2)}" fill="${color}" font-family="${fontFam}"${haloAttr}>${yp.lbl}</text>`);
          }
        }
      }
      if (showCross) {
        const halfCross = Math.max(2, (Number(grid.crosshair_mm ?? 3.0) * PX_PER_MM) / 2);
        for (const xp of xPos) {
          for (const yp of yPos) {
            parts.push(`<path d="M ${(xp.px - halfCross).toFixed(1)} ${yp.py.toFixed(1)} H ${(xp.px + halfCross).toFixed(1)} M ${xp.px.toFixed(1)} ${(yp.py - halfCross).toFixed(1)} V ${(yp.py + halfCross).toFixed(1)}" stroke="${color}" stroke-width="0.8"/>`);
          }
        }
      }
    }
    return parts.join("");
  }

  // === MapFrame Real-Time Feature Labels Cache & SVG Builder (Single + Cadastral Fraction + 0.5mm Halo) ===
  const mfLabelCache = new Map();

  function escSvgTxt(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function geomCenterAndBbox(geom) {
    if (!geom) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const visit = (c) => {
      if (!Array.isArray(c)) return;
      if (typeof c[0] === "number" && typeof c[1] === "number") {
        if (c[0] < minX) minX = c[0];
        if (c[0] > maxX) maxX = c[0];
        if (c[1] < minY) minY = c[1];
        if (c[1] > maxY) maxY = c[1];
      } else {
        for (const sub of c) visit(sub);
      }
    };
    if (geom.type === "GeometryCollection") (geom.geometries || []).forEach((g) => visit(g?.coordinates));
    else visit(geom.coordinates);
    if (!Number.isFinite(minX)) return null;
    return { lon: (minX + maxX) / 2, lat: (minY + maxY) / 2, bbox: [minX, minY, maxX, maxY] };
  }

  async function ensureMapFrameLabelData(el) {
    const cfg = el.props?.labels;
    if (!cfg?.enabled || !cfg.layer_id) return [];
    const doc = resolveMapDoc(el);
    const layer = (doc?.layers || []).find((l) => l && l.id === cfg.layer_id);
    if (!layer) return [];
    const fieldsNeeded = [cfg.top_field, cfg.mode === "fraction" ? cfg.bottom_field : ""].filter(Boolean);
    if (!fieldsNeeded.length) return [];
    const key = `${el.id}|${layer.id}|${fieldsNeeded.join(",")}|${layer.features?.length || 0}`;
    const cached = mfLabelCache.get(el.id);
    if (cached && cached.key === key) return cached.items;

    const items = [];
    if (layer.nativeMvt && layer.nativeRegistration?.id && layer.sourcePath) {
      if (cached && cached.loadingKey === key) return cached.items || [];
      mfLabelCache.set(el.id, { key: "", loadingKey: key, items: cached?.items || [] });
      try {
        const cols = fieldsNeeded.map((f) => ({ key: f, label: f }));
        const prev = await window.GWSystem.api("/api/attributes/preview-rows", {
          method: "POST",
          data: { source: { path: layer.sourcePath, layer: layer.sourceLayer || "" }, columns: cols, limit: 800 },
        });
        const rows = Array.isArray(prev?.rows) ? prev.rows : [];
        const fids = rows.map((r) => Number(r.fid)).filter((n) => Number.isSafeInteger(n) && n >= 0);
        const envMap = new Map();
        for (let i = 0; i < fids.length; i += 400) {
          const envRes = await window.GWSystem.api("/api/gis-v2/features/envelopes", {
            method: "POST",
            data: { token: layer.nativeRegistration.id, fids: fids.slice(i, i + 400) },
          });
          for (const f of envRes?.features || []) {
            if ([f.minX, f.minY, f.maxX, f.maxY].every(Number.isFinite)) {
              envMap.set(Number(f.id), [f.minX, f.minY, f.maxX, f.maxY]);
            }
          }
        }
        for (const r of rows) {
          const bbox = envMap.get(Number(r.fid));
          if (!bbox) continue;
          const cells = Array.isArray(r.cells) ? r.cells : [];
          items.push({
            lon: (bbox[0] + bbox[2]) / 2,
            lat: (bbox[1] + bbox[3]) / 2,
            bbox,
            top: String(cells[0] ?? "").trim(),
            bottom: cols.length > 1 ? String(cells[1] ?? "").trim() : "",
          });
        }
      } catch (_) {}
      mfLabelCache.set(el.id, { key, items });
      const actLay = getActiveLayout();
      if (actLay) refreshMapFrameOverlays(actLay);
      return items;
    }

    for (const ft of (layer.features || []).slice(0, 1200)) {
      const info = geomCenterAndBbox(ft?.geometry);
      if (!info) continue;
      const props = ft?.properties || {};
      items.push({
        lon: info.lon,
        lat: info.lat,
        bbox: info.bbox,
        top: String(props[cfg.top_field] ?? "").trim(),
        bottom: cfg.mode === "fraction" && cfg.bottom_field ? String(props[cfg.bottom_field] ?? "").trim() : "",
      });
    }
    mfLabelCache.set(el.id, { key, items });
    return items;
  }

  function buildMapFrameLabelsSvg(el, wPx, hPx) {
    const cfg = el.props?.labels;
    if (!cfg?.enabled || !cfg.layer_id || !cfg.top_field) return "";
    const entry = mapFrameRenderers.get(el.id);
    const glMap = entry?.glMap;
    if (!glMap || typeof glMap.project !== "function") return "";
    const cached = mfLabelCache.get(el.id);
    const items = cached?.items || [];
    if (!items.length) {
      ensureMapFrameLabelData(el);
      return "";
    }
    const fs = Math.max(6, (Number(cfg.font_size_pt || 8.5) * 96) / 72);
    const col = cfg.color || "#000000";
    const ff = cfg.font_family || "'DengXian','Microsoft YaHei',SimHei,sans-serif";
    const fw = cfg.font_weight || "normal";
    const halo = cfg.halo !== false;
    const haloMm = Math.max(0.1, Number(cfg.halo_mm ?? 0.5));
    const haloCol = cfg.halo_color || "#ffffff";
    const minPx = Math.max(0, Number(cfg.min_px ?? 18));
    const maxLabels = Math.max(10, Math.min(1000, Number(cfg.max_labels || 260)));
    const pfx = String(cfg.prefix || "");
    const sfx = String(cfg.suffix || "");
    const isFrac = cfg.mode === "fraction";
    const haloAttr = halo ? ` paint-order="stroke" stroke="${haloCol}" stroke-width="${(haloMm * PX_PER_MM * 2).toFixed(1)}" stroke-linejoin="round"` : "";
    const parts = [];
    const placed = [];

    for (const it of items) {
      if (!it.top && !it.bottom) continue;
      const topTxt = it.top ? (pfx + it.top + sfx) : "";
      const botTxt = it.bottom || "";
      const pt = glMap.project([it.lon, it.lat]);
      if (pt.x < 6 || pt.x > wPx - 6 || pt.y < 6 || pt.y > hPx - 6) continue;
      if (minPx > 0 && it.bbox) {
        const nw = glMap.project([it.bbox[0], it.bbox[3]]);
        const se = glMap.project([it.bbox[2], it.bbox[1]]);
        const pw = Math.abs(se.x - nw.x);
        const ph = Math.abs(se.y - nw.y);
        if (Math.max(pw, ph) < minPx) continue;
      }
      const estW = Math.max(topTxt.length, botTxt.length) * fs * 0.65 + 8;
      const estH = isFrac && botTxt ? fs * 2.5 : fs * 1.4;
      const box = [pt.x - estW / 2, pt.y - estH / 2, pt.x + estW / 2, pt.y + estH / 2];
      if (cfg.avoid_overlap !== false && placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) {
        continue;
      }
      placed.push(box);

      if (isFrac && botTxt) {
        const lineW = Math.max(16, Math.max(topTxt.length, botTxt.length) * fs * 0.62);
        parts.push(`<text x="${pt.x.toFixed(1)}" y="${(pt.y - 2.2).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="${fw}" fill="${col}" font-family="${ff}"${haloAttr}>${escSvgTxt(topTxt)}</text>`);
        if (halo) {
          parts.push(`<line x1="${(pt.x - lineW / 2).toFixed(1)}" y1="${pt.y.toFixed(1)}" x2="${(pt.x + lineW / 2).toFixed(1)}" y2="${pt.y.toFixed(1)}" stroke="${haloCol}" stroke-width="${(haloMm * PX_PER_MM * 1.6 + 1).toFixed(1)}"/>`);
        }
        parts.push(`<line x1="${(pt.x - lineW / 2).toFixed(1)}" y1="${pt.y.toFixed(1)}" x2="${(pt.x + lineW / 2).toFixed(1)}" y2="${pt.y.toFixed(1)}" stroke="${col}" stroke-width="0.9"/>`);
        parts.push(`<text x="${pt.x.toFixed(1)}" y="${(pt.y + fs + 1.2).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="${fw}" fill="${col}" font-family="${ff}"${haloAttr}>${escSvgTxt(botTxt)}</text>`);
      } else {
        parts.push(`<text x="${pt.x.toFixed(1)}" y="${(pt.y + fs * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="${fw}" fill="${col}" font-family="${ff}"${haloAttr}>${escSvgTxt(topTxt)}</text>`);
      }
      if (placed.length >= maxLabels) break;
    }
    return parts.join("");
  }

  function convertMapFrameLabelsToAnnotations(layout, mf) {
    if (!layout || !mf) return 0;
    const cfg = mf.props?.labels;
    if (!cfg?.enabled || !cfg.layer_id || !cfg.top_field) return 0;
    const entry = mapFrameRenderers.get(mf.id);
    const glMap = entry?.glMap;
    const cached = mfLabelCache.get(mf.id);
    const items = cached?.items || [];
    if (!glMap || !items.length) return 0;
    const wPx = mf.geometry.width_mm * PX_PER_MM;
    const hPx = mf.geometry.height_mm * PX_PER_MM;
    const isFrac = cfg.mode === "fraction";
    const created = [];
    for (const it of items) {
      if (!it.top && !it.bottom) continue;
      const pt = glMap.project([it.lon, it.lat]);
      if (pt.x < 6 || pt.x > wPx - 6 || pt.y < 6 || pt.y > hPx - 6) continue;
      const pxMm = mf.geometry.x_mm + pt.x / PX_PER_MM;
      const pyMm = mf.geometry.y_mm + pt.y / PX_PER_MM;
      const labelTxt = isFrac && it.bottom ? `${it.top}/${it.bottom}` : it.top;
      created.push({
        id: uid("ann"),
        type: "annotation",
        page_id: mf.page_id,
        name: `注记 ${it.top || created.length + 1}`,
        geometry: { x_mm: Number((pxMm + 6).toFixed(2)), y_mm: Number((pyMm - 10).toFixed(2)), width_mm: 24, height_mm: isFrac ? 10 : 7, rotation_deg: 0 },
        state: { locked: false, visible: true, z_index: layout.elements.length + created.length + 1 },
        frame_style: { border_color: "#aaaaaa", border_width_mm: 0.15, background: "transparent" },
        props: {
          text: labelTxt,
          fraction: isFrac && Boolean(it.bottom),
          halo: cfg.halo !== false,
          box_style: "none",
          font_size_pt: Number(cfg.font_size_pt || 8.5),
          text_color: cfg.color || "#000000",
          leader_side: "bl",
          leader_dx_mm: -6,
          leader_dy_mm: 3,
          dot_radius_mm: 0.45,
        },
      });
      if (created.length >= 40) break;
    }
    if (!created.length) return 0;
    const ids = new Set(created.map((c) => c.id));
    executeCommand(layout, {
      label: `生成 ${created.length} 个可移动引线注记`,
      doFn: () => { layout.elements.push(...created); },
      undoFn: () => { layout.elements = layout.elements.filter((x) => !ids.has(x.id)); },
    });
    return created.length;
  }

  // === Marginalia Anchor Engine (图外整饰锚点自动联动，支持多级锚点链收敛求解) ===
  function syncAnchoredElements(layout) {
    if (!layout || !Array.isArray(layout.elements)) return;
    const byId = new Map(layout.elements.map((e) => [e.id, e]));
    for (let pass = 0; pass < 6; pass++) {
      let maxDelta = 0;
      for (const el of layout.elements) {
        const anc = el.anchor;
        if (!anc || !anc.point || anc.point === "none" || !anc.target_id) continue;
        const target = byId.get(anc.target_id);
        if (!target || target.id === el.id || target.page_id !== el.page_id) continue;
        const tg = target.geometry;
        const eg = el.geometry;
        const gap = (target.type === "mapFrame" && target.props?.grid?.double_frame)
          ? Math.max(0, Number(target.props.grid.frame_gap_mm ?? 3.5))
          : 0;
        const ox = Number(anc.offset_x_mm || 0);
        const oy = Number(anc.offset_y_mm || 0);
        const outerL = tg.x_mm - gap;
        const outerT = tg.y_mm - gap;
        const outerR = tg.x_mm + tg.width_mm + gap;
        const outerB = tg.y_mm + tg.height_mm + gap;
        const cx = tg.x_mm + tg.width_mm / 2;
        const cy = tg.y_mm + tg.height_mm / 2;

        let nx = eg.x_mm, ny = eg.y_mm;
        switch (anc.point) {
          case "top-left":      nx = outerL + ox; ny = outerT - eg.height_mm - oy; break;
          case "top-center":    nx = cx - eg.width_mm / 2 + ox; ny = outerT - eg.height_mm - oy; break;
          case "top-right":     nx = outerR - eg.width_mm + ox; ny = outerT - eg.height_mm - oy; break;
          case "bottom-left":   nx = outerL + ox; ny = outerB + oy; break;
          case "bottom-center": nx = cx - eg.width_mm / 2 + ox; ny = outerB + oy; break;
          case "bottom-right":  nx = outerR - eg.width_mm + ox; ny = outerB + oy; break;
          case "left-top":      nx = outerL - eg.width_mm - ox; ny = outerT + oy; break;
          case "left-center":   nx = outerL - eg.width_mm - ox; ny = cy - eg.height_mm / 2 + oy; break;
          case "left-bottom":   nx = outerL - eg.width_mm - ox; ny = outerB - eg.height_mm + oy; break;
          case "right-top":     nx = outerR + ox; ny = outerT + oy; break;
          case "right-center":  nx = outerR + ox; ny = cy - eg.height_mm / 2 + oy; break;
          case "right-bottom":  nx = outerR + ox; ny = outerB - eg.height_mm + oy; break;
          case "inside-top-left":     nx = tg.x_mm + ox; ny = tg.y_mm + oy; break;
          case "inside-top-right":    nx = tg.x_mm + tg.width_mm - eg.width_mm - ox; ny = tg.y_mm + oy; break;
          case "inside-bottom-left":  nx = tg.x_mm + ox; ny = tg.y_mm + tg.height_mm - eg.height_mm - oy; break;
          case "inside-bottom-right": nx = tg.x_mm + tg.width_mm - eg.width_mm - ox; ny = tg.y_mm + tg.height_mm - eg.height_mm - oy; break;
          default: break;
        }
        const rx = Number(nx.toFixed(2));
        const ry = Number(ny.toFixed(2));
        const d = Math.max(Math.abs(rx - eg.x_mm), Math.abs(ry - eg.y_mm));
        if (d > maxDelta) maxDelta = d;
        eg.x_mm = rx;
        eg.y_mm = ry;
      }
      if (maxDelta < 0.01) break;
    }
  }

  // Reverse-resolve anchor offsets after manual drag/resize (mirrors Ztgeo LayoutConstraintReverseResolver)
  function reverseSyncAnchoredElement(layout, el) {
    if (!layout || !el || !el.anchor || !el.anchor.point || el.anchor.point === "none" || !el.anchor.target_id) return null;
    const target = (layout.elements || []).find((e) => e.id === el.anchor.target_id);
    if (!target || target.id === el.id || target.page_id !== el.page_id) return null;
    const tg = target.geometry;
    const eg = el.geometry;
    const gap = (target.type === "mapFrame" && target.props?.grid?.double_frame)
      ? Math.max(0, Number(target.props.grid.frame_gap_mm ?? 3.5))
      : 0;
    const outerL = tg.x_mm - gap;
    const outerT = tg.y_mm - gap;
    const outerR = tg.x_mm + tg.width_mm + gap;
    const outerB = tg.y_mm + tg.height_mm + gap;
    const cx = tg.x_mm + tg.width_mm / 2;
    const cy = tg.y_mm + tg.height_mm / 2;
    let ox = Number(el.anchor.offset_x_mm || 0);
    let oy = Number(el.anchor.offset_y_mm || 0);
    switch (el.anchor.point) {
      case "top-left":      ox = eg.x_mm - outerL; oy = outerT - eg.height_mm - eg.y_mm; break;
      case "top-center":    ox = eg.x_mm - (cx - eg.width_mm / 2); oy = outerT - eg.height_mm - eg.y_mm; break;
      case "top-right":     ox = eg.x_mm - (outerR - eg.width_mm); oy = outerT - eg.height_mm - eg.y_mm; break;
      case "bottom-left":   ox = eg.x_mm - outerL; oy = eg.y_mm - outerB; break;
      case "bottom-center": ox = eg.x_mm - (cx - eg.width_mm / 2); oy = eg.y_mm - outerB; break;
      case "bottom-right":  ox = eg.x_mm - (outerR - eg.width_mm); oy = eg.y_mm - outerB; break;
      case "left-top":      ox = outerL - eg.width_mm - eg.x_mm; oy = eg.y_mm - outerT; break;
      case "left-center":   ox = outerL - eg.width_mm - eg.x_mm; oy = eg.y_mm - (cy - eg.height_mm / 2); break;
      case "left-bottom":   ox = outerL - eg.width_mm - eg.x_mm; oy = eg.y_mm - (outerB - eg.height_mm); break;
      case "right-top":     ox = eg.x_mm - outerR; oy = eg.y_mm - outerT; break;
      case "right-center":  ox = eg.x_mm - outerR; oy = eg.y_mm - (cy - eg.height_mm / 2); break;
      case "right-bottom":  ox = eg.x_mm - outerR; oy = eg.y_mm - (outerB - eg.height_mm); break;
      case "inside-top-left":     ox = eg.x_mm - tg.x_mm; oy = eg.y_mm - tg.y_mm; break;
      case "inside-top-right":    ox = tg.x_mm + tg.width_mm - eg.width_mm - eg.x_mm; oy = eg.y_mm - tg.y_mm; break;
      case "inside-bottom-left":  ox = eg.x_mm - tg.x_mm; oy = tg.y_mm + tg.height_mm - eg.height_mm - eg.y_mm; break;
      case "inside-bottom-right": ox = tg.x_mm + tg.width_mm - eg.width_mm - eg.x_mm; oy = tg.y_mm + tg.height_mm - eg.height_mm - eg.y_mm; break;
      default: return null;
    }
    return { offset_x_mm: Number(ox.toFixed(2)), offset_y_mm: Number(oy.toFixed(2)) };
  }

  function refreshMapFrameOverlays(layout) {
    if (!layout || !els.world) return;
    for (const el of layout.elements) {
      if (el.type !== "mapFrame") continue;
      const box = els.world.querySelector(`.gw-layout-el[data-el-id="${el.id}"]`);
      if (!box) continue;
      const wPx = el.geometry.width_mm * PX_PER_MM;
      const hPx = el.geometry.height_mm * PX_PER_MM;
      // 1. Grid / Double-Frame SVG
      let gridSvg = box.querySelector(":scope > .gw-mf-grid-overlay");
      const svgInner = buildMapFrameGridSvg(el, wPx, hPx);
      if (svgInner) {
        if (!gridSvg) {
          gridSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          gridSvg.setAttribute("class", "gw-mf-grid-overlay");
          box.appendChild(gridSvg);
        }
        gridSvg.setAttribute("width", String(wPx));
        gridSvg.setAttribute("height", String(hPx));
        gridSvg.setAttribute("viewBox", `0 0 ${wPx} ${hPx}`);
        gridSvg.innerHTML = svgInner;
      } else if (gridSvg) {
        gridSvg.remove();
      }

      // 1b. Real-Time Feature Labels SVG (Single & Cadastral Fraction + 0.5mm Halo)
      const inner = box.querySelector(":scope > .gw-mf-inner");
      if (!inner) continue;
      let lblSvg = inner.querySelector(":scope > .gw-mf-labels-overlay");
      const lblInner = buildMapFrameLabelsSvg(el, wPx, hPx);
      if (lblInner) {
        if (!lblSvg) {
          lblSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          lblSvg.setAttribute("class", "gw-mf-labels-overlay");
          inner.appendChild(lblSvg);
        }
        lblSvg.setAttribute("width", String(wPx));
        lblSvg.setAttribute("height", String(hPx));
        lblSvg.setAttribute("viewBox", `0 0 ${wPx} ${hPx}`);
        lblSvg.innerHTML = lblInner;
      } else if (lblSvg) {
        lblSvg.remove();
      }

      // 2. Extent Indicator (Overview / Inset Map red box)
      let extEl = inner.querySelector(":scope > .gw-mf-extent-indicator");
      const extCfg = el.props?.extent_indicator;
      if (extCfg?.enabled && extCfg.target_frame_id && extCfg.target_frame_id !== el.id) {
        const myMap = mapFrameRenderers.get(el.id)?.glMap;
        const targetMap = mapFrameRenderers.get(extCfg.target_frame_id)?.glMap;
        const tb = targetMap?.getBounds?.();
        if (myMap && tb && typeof myMap.project === "function") {
          const nw = myMap.project([tb.getWest(), tb.getNorth()]);
          const se = myMap.project([tb.getEast(), tb.getSouth()]);
          const left = Math.min(nw.x, se.x);
          const top = Math.min(nw.y, se.y);
          const width = Math.max(4, Math.abs(se.x - nw.x));
          const height = Math.max(4, Math.abs(se.y - nw.y));
          if (!extEl) {
            extEl = document.createElement("div");
            extEl.className = "gw-mf-extent-indicator";
            inner.appendChild(extEl);
          }
          extEl.style.left = `${left.toFixed(1)}px`;
          extEl.style.top = `${top.toFixed(1)}px`;
          extEl.style.width = `${width.toFixed(1)}px`;
          extEl.style.height = `${height.toFixed(1)}px`;
          extEl.style.borderColor = extCfg.stroke_color || "#dc2626";
          extEl.style.borderWidth = `${Math.max(1, Number(extCfg.stroke_width || 2))}px`;
          extEl.style.background = extCfg.fill_color || "rgba(220, 38, 38, 0.14)";
        } else if (extEl) {
          extEl.remove();
        }
      } else if (extEl) {
        extEl.remove();
      }
    }
  }

  function renderPageElements(layout, page, elementsLayer, pendingMapFrames = []) {
    const pageEls = layout.elements
      .filter((e) => e.page_id === page.id && e.state?.visible !== false)
      .sort((a, b) => (a.state?.z_index || 0) - (b.state?.z_index || 0));
    const selSet = new Set(layout.selectedIds || []);

    for (const el of pageEls) {
      const box = document.createElement("div");
      const isSel = selSet.has(el.id);
      const isMapAct = activeMapFrameId === el.id;
      box.className = `gw-layout-el gw-layout-${el.type === "mapFrame" ? "mapframe" : el.type}` + (isSel ? " is-selected" : "") + (isMapAct ? " is-map-active" : "");
      box.dataset.elId = el.id;
      box.style.left = (el.geometry.x_mm * PX_PER_MM) + "px";
      box.style.top = (el.geometry.y_mm * PX_PER_MM) + "px";
      box.style.width = (el.geometry.width_mm * PX_PER_MM) + "px";
      box.style.height = (el.geometry.height_mm * PX_PER_MM) + "px";
      box.style.zIndex = String(el.state?.z_index || 1);
      if (el.geometry.rotation_deg) box.style.transform = `rotate(${el.geometry.rotation_deg}deg)`;

      if (el.type === "mapFrame") {
        const inner = document.createElement("div");
        inner.className = "gw-mf-inner";
        inner.style.background = el.frame_style?.background || "#ffffff";
        const bw = Number(el.frame_style?.border_width_mm ?? 0.4);
        inner.style.border = bw > 0 ? `${Math.max(0.5, bw * PX_PER_MM)}px solid ${el.frame_style?.border_color || "#0f172a"}` : "none";
        const clip = el.props?.clip_shape || "rect";
        if (clip === "ellipse") inner.style.borderRadius = "50%";
        else if (clip === "rounded") inner.style.borderRadius = "14px";
        else if (clip === "octagon") inner.style.clipPath = "polygon(15% 0%, 85% 0%, 100% 15%, 100% 85%, 85% 100%, 15% 100%, 0% 85%, 0% 15%)";

        const existing = mapFrameRenderers.get(el.id);
        const mapCont = existing?.container || document.createElement("div");
        mapCont.className = "gw-mf-map-container";
        inner.appendChild(mapCont);

        const doc = el.props?.map_id ? window.GWDocuments?.getDocument?.(el.props.map_id) : null;
        if (!doc) {
          const empty = document.createElement("div");
          empty.className = "gw-mf-empty";
          empty.innerHTML = `<b>${el.name}</b><span>未绑定源地图（双击或打开属性绑定）</span>`;
          inner.appendChild(empty);
        }

        const badge = document.createElement("div");
        badge.className = "gw-mf-badge";
        const scaleTxt = formatScale(el.props?.scale_denominator || scaleFromZoom(el.props?.zoom || 15, el.props?.center?.[0] || 32));
        badge.textContent = `${doc ? doc.name : "未绑定地图"} · ${scaleTxt}${el.props?.scale_locked ? " [锁]" : ""}`;
        inner.appendChild(badge);
        box.appendChild(inner);

        if (isMapAct) {
          const curS = Math.round(el.props?.scale_denominator || scaleFromZoom(el.props?.zoom || 15, el.props?.center?.[0] || 32));
          const bar = document.createElement("div");
          bar.className = "gw-mf-active-bar";
          bar.innerHTML = `<span>地图内容：${el.name}</span>
            <select class="gw-mf-active-scale" data-mf-qscale="1" data-gw-tip-desc="快速设置标准比例尺">
              <option value="">1:${curS.toLocaleString()}</option>
              <option value="500">1:500</option>
              <option value="1000">1:1,000</option>
              <option value="2000">1:2,000</option>
              <option value="5000">1:5,000</option>
              <option value="10000">1:10,000</option>
              <option value="25000">1:25,000</option>
              <option value="50000">1:50,000</option>
            </select>
            <button type="button" data-mf-exit="1">退出激活 (Esc)</button>`;
          bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
          bar.querySelector("[data-mf-qscale]").addEventListener("change", (ev) => {
            ev.stopPropagation();
            const val = Number(ev.target.value);
            if (val >= 10) {
              const nextZ = zoomFromScale(val, el.props?.center?.[0] || 32);
              executeCommand(layout, {
                label: `设置比例尺 1:${val}`,
                doFn: () => { el.props.scale_denominator = val; el.props.zoom = nextZ; },
                undoFn: () => { el.props.scale_denominator = curS; el.props.zoom = zoomFromScale(curS, el.props?.center?.[0] || 32); },
              });
            }
          });
          bar.querySelector("[data-mf-exit]").addEventListener("click", (ev) => {
            ev.stopPropagation();
            deactivateMapFrame();
          });
          box.appendChild(bar);
        }

        pendingMapFrames.push({ el, mapCont });
      } else {
        window.GWLayoutM3?.renderElement?.(layout, page, el, box, PX_PER_MM);
      }

      if (el.state?.locked) {
        box.classList.add("is-locked");
        const lb = document.createElement("div");
        lb.className = "gw-el-lock-badge";
        lb.textContent = "🔒 已锁定";
        box.appendChild(lb);
      }

      syncElementHandles(box, el, isSel, isMapAct, selSet.size === 1);

      elementsLayer.appendChild(box);
    }
  }

  function renderCanvas() {
    const layout = getActiveLayout();
    if (!layout || !ensureStage()) return;
    syncAnchoredElements(layout);

    els.shell.classList.toggle("no-rulers", !layout.aids.rulers);
    els.viewport.classList.toggle("tool-pan", activeTool === "pan" || spacePanTemp);
    els.viewport.classList.toggle("tool-place", activeTool.startsWith("place:"));

    const offsets = computePageOffsets(layout);
    const frag = document.createDocumentFragment();
    const pendingMapFrames = [];

    for (const { page, topMm } of offsets) {
      const wrap = document.createElement("div");
      wrap.className = "gw-layout-page-wrap" + (page.id === layout.activePageId ? " is-active" : "");
      wrap.dataset.pageId = page.id;
      wrap.style.top = (topMm * PX_PER_MM) + "px";

      const meta = document.createElement("div");
      meta.className = "gw-layout-page-meta";
      const oriLabel = page.orientation === "portrait" ? "纵向" : "横向";
      meta.textContent = `${page.name} · ${page.paper} ${oriLabel} · ${page.width_mm} × ${page.height_mm} mm`;
      meta.addEventListener("click", (ev) => {
        if (activeTool === "pan" || spacePanTemp) return;
        ev.stopPropagation();
        layout.activePageId = page.id;
        renderCanvas();
        emitChange("gw:layout-state-changed");
      });
      meta.addEventListener("dblclick", (ev) => {
        if (activeTool === "pan" || spacePanTemp) return;
        ev.stopPropagation();
        layout.activePageId = page.id;
        openPagePropertiesDialog();
      });

      const sheet = document.createElement("div");
      sheet.className = "gw-layout-page";
      sheet.style.width = (page.width_mm * PX_PER_MM) + "px";
      sheet.style.height = (page.height_mm * PX_PER_MM) + "px";
      sheet.style.background = page.background || "#ffffff";
      sheet.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || activeTool === "pan" || spacePanTemp) return;
        if (layout.activePageId !== page.id) {
          layout.activePageId = page.id;
          els.world.querySelectorAll(".gw-layout-page-wrap").forEach((n) => {
            n.classList.toggle("is-active", n.dataset.pageId === page.id);
          });
          emitChange("gw:layout-state-changed");
        }
      });

      const [mt, mr, mb, ml] = page.margin_mm || [10, 10, 10, 10];
      const marginEl = document.createElement("div");
      marginEl.className = "gw-layout-page-margin";
      marginEl.style.top = (mt * PX_PER_MM) + "px";
      marginEl.style.right = (mr * PX_PER_MM) + "px";
      marginEl.style.bottom = (mb * PX_PER_MM) + "px";
      marginEl.style.left = (ml * PX_PER_MM) + "px";
      sheet.appendChild(marginEl);

      if (layout.aids.show_grid) {
        const sp = Math.max(2, Number(layout.aids.grid_spacing_mm) || 10) * PX_PER_MM;
        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("class", "gw-layout-page-grid");
        const patId = `gw-grid-${page.id}`;
        svg.innerHTML = `<defs><pattern id="${patId}" width="${sp}" height="${sp}" patternUnits="userSpaceOnUse"><path d="M ${sp} 0 L 0 0 0 ${sp}" fill="none" stroke="rgba(100,116,139,0.22)" stroke-width="0.7"/></pattern></defs><rect width="100%" height="100%" fill="url(#${patId})"/>`;
        sheet.appendChild(svg);
      }

      const elementsLayer = document.createElement("div");
      elementsLayer.className = "gw-layout-page-elements";
      elementsLayer.dataset.pageId = page.id;
      renderPageElements(layout, page, elementsLayer, pendingMapFrames);
      sheet.appendChild(elementsLayer);

      if (layout.aids.show_guides && ((layout.aids.guides.h?.length || 0) + (layout.aids.guides.v?.length || 0) > 0)) {
        const guidesLayer = document.createElement("div");
        guidesLayer.className = "gw-layout-page-guides";
        for (const yMm of layout.aids.guides.h || []) {
          const g = document.createElement("div");
          g.className = "gw-layout-guide-h";
          g.style.top = (Number(yMm) * PX_PER_MM) + "px";
          guidesLayer.appendChild(g);
        }
        for (const xMm of layout.aids.guides.v || []) {
          const g = document.createElement("div");
          g.className = "gw-layout-guide-v";
          g.style.left = (Number(xMm) * PX_PER_MM) + "px";
          guidesLayer.appendChild(g);
        }
        sheet.appendChild(guidesLayer);
      }

      wrap.append(meta, sheet);
      frag.appendChild(wrap);
    }

    cleanupUnusedRenderers(layout);
    els.world.replaceChildren(frag);
    applyTransform();
    // Mount / sync MapLibre instances ONLY AFTER containers are attached to live DOM with real dimensions!
    for (const { el, mapCont } of pendingMapFrames) {
      ensureMapFrameRenderer(el, mapCont);
      const mfEntry = mapFrameRenderers.get(el.id);
      if (mfEntry?.glMap && Number.isFinite(Number(el.props?.bearing))) {
        const targetBearing = Number(el.props.bearing || 0);
        if (Math.abs((mfEntry.glMap.getBearing?.() || 0) - targetBearing) > 0.1) {
          try { mfEntry.glMap.setBearing(targetBearing); } catch (_) {}
        }
      }
    }
    refreshMapFrameOverlays(layout);
    window.GWLayoutPro?.refreshOutlineIfOpen?.();
  }

  function updateHud() {
    const layout = getActiveLayout();
    if (!els.hud || !layout) return;
    els.hudZoom.textContent = Math.round(layout.view.zoom * 100) + "%";
    const btn = (k) => els.hud.querySelector(`button[data-lhud="${k}"]`);
    if (btn("undo")) btn("undo").disabled = layout.undoStack.length === 0;
    if (btn("redo")) btn("redo").disabled = layout.redoStack.length === 0;
    if (btn("prev")) btn("prev").disabled = layout.viewHistoryIndex <= 0;
    if (btn("next")) btn("next").disabled = layout.viewHistoryIndex >= layout.viewHistory.length - 1;
  }

  function updateStatusbar() {
    if (!isActive()) return;
    const layout = getActiveLayout();
    const coordEl = document.getElementById("map-coordinates");
    const scaleEl = document.getElementById("status-scale");
    if (coordEl) {
      coordEl.textContent = lastCursorMm
        ? `纸面 X ${lastCursorMm.xMm.toFixed(1)} mm　Y ${lastCursorMm.yMm.toFixed(1)} mm`
        : "纸面 X -- mm　Y -- mm";
    }
    if (scaleEl && layout) {
      const mf = getSelectedMapFrame(layout);
      scaleEl.textContent = mf
        ? `布局 ${Math.round(layout.view.zoom * 100)}% · 地图框 ${formatScale(mf.props?.scale_denominator || scaleFromZoom(mf.props?.zoom || 15, mf.props?.center?.[0] || 32))}`
        : `布局 ${Math.round(layout.view.zoom * 100)}%`;
    }
  }

  function zoomAt(factor, clientX, clientY) {
    const layout = getActiveLayout();
    if (!layout || !els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    const sx = clientX != null ? clientX - rect.left : rect.width / 2;
    const sy = clientY != null ? clientY - rect.top : rect.height / 2;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, layout.view.zoom * factor));
    const ratio = nextZoom / layout.view.zoom;
    layout.view.panX = sx - (sx - layout.view.panX) * ratio;
    layout.view.panY = sy - (sy - layout.view.panY) * ratio;
    layout.view.zoom = nextZoom;
    applyTransform();
    scheduleViewHistory(layout);
  }

  function zoomIn() { zoomAt(1.25); }
  function zoomOut() { zoomAt(0.8); }

  function fitLayout() {
    const layout = getActiveLayout();
    if (!layout || !els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    const page = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const offsets = computePageOffsets(layout);
    const entry = offsets.find((o) => o.page.id === page.id) || offsets[0];
    const pad = 44;
    const pw = page.width_mm * PX_PER_MM;
    const ph = page.height_mm * PX_PER_MM;
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min((rect.width - pad * 2) / pw, (rect.height - pad * 2) / ph)));
    layout.view.zoom = z;
    layout.view.panX = (rect.width - pw * z) / 2;
    layout.view.panY = (rect.height - ph * z) / 2 - entry.topMm * PX_PER_MM * z;
    layout.fittedOnce = true;
    applyTransform();
    pushViewHistory(layout);
  }

  function actualSize() {
    const layout = getActiveLayout();
    if (!layout || !els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    const page = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const offsets = computePageOffsets(layout);
    const entry = offsets.find((o) => o.page.id === page.id) || offsets[0];
    layout.view.zoom = 1;
    layout.view.panX = Math.max(24, (rect.width - page.width_mm * PX_PER_MM) / 2);
    layout.view.panY = 36 - entry.topMm * PX_PER_MM;
    applyTransform();
    pushViewHistory(layout);
  }

  function previousView() {
    const layout = getActiveLayout();
    if (!layout || layout.viewHistoryIndex <= 0) return;
    layout.viewHistoryIndex -= 1;
    layout.view = { ...layout.viewHistory[layout.viewHistoryIndex] };
    applyTransform();
  }

  function nextView() {
    const layout = getActiveLayout();
    if (!layout || layout.viewHistoryIndex >= layout.viewHistory.length - 1) return;
    layout.viewHistoryIndex += 1;
    layout.view = { ...layout.viewHistory[layout.viewHistoryIndex] };
    applyTransform();
  }

  function setTool(toolId) {
    activeTool = toolId || "select";
    if (els.viewport) {
      els.viewport.classList.toggle("tool-pan", activeTool === "pan" || spacePanTemp);
      els.viewport.classList.toggle("tool-place", activeTool.startsWith("place:"));
    }
    syncRibbonActiveState();
    emitChange("gw:layout-state-changed");
  }

  function syncRibbonActiveState() {
    const mapCmd = {
      select: "gis.ref-cartography.g0-a1",
      pan: "gis.ref-cartography.g0-a2",
      "activate-map": "gis.ref-cartography.g3-a2",
    };
    const activeCmd = isActive() ? mapCmd[activeTool] : null;
    document.querySelectorAll('#ribbon-content .ribbon-action[data-command^="gis.ref-cartography."]').forEach((btn) => {
      const on = Boolean(activeCmd && btn.dataset.command === activeCmd);
      btn.classList.toggle("active", on);
      btn.classList.toggle("gw-tool-active", on);
      btn.classList.toggle("gw-command-active", on);
    });
  }

  function bindStageEvents() {
    els.viewport.addEventListener("wheel", (ev) => {
      if (!isActive()) return;
      if (activeMapFrameId && ev.target.closest(`.gw-layout-el[data-el-id="${activeMapFrameId}"]`)) return;
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.14 : 1 / 1.14;
      zoomAt(factor, ev.clientX, ev.clientY);
    }, { passive: false });

    els.viewport.addEventListener("dblclick", (ev) => {
      if (!isActive() || activeTool !== "select") return;
      if (ev.target?.isContentEditable || ev.target?.closest?.('[contenteditable="true"]')) return;
      const elDom = ev.target.closest(".gw-layout-el");
      if (!elDom) return;
      // If pointerdown already handled this double-click within 450ms, do not double-fire
      if (window.__gwLastDblHandled && (Date.now() - window.__gwLastDblHandled) < 450) {
        ev.stopPropagation();
        return;
      }
      const layout = getActiveLayout();
      const el = layout?.elements.find((x) => x.id === elDom.dataset.elId);
      if (el?.type === "mapFrame") {
        ev.stopPropagation();
        activateMapFrame(el.id);
      } else if (el) {
        ev.stopPropagation();
        window.GWLayoutM3?.onElementDoubleClick?.(layout, el, elDom, ev.target);
      }
    });

    els.viewport.addEventListener("pointerdown", (ev) => {
      if (!isActive()) return;
      const layout = getActiveLayout();
      if (!layout) return;

      const shouldPan = ev.button === 1 || (ev.button === 0 && (activeTool === "pan" || spacePanTemp));
      if (shouldPan) {
        ev.preventDefault();
        isPanning = true;
        els.viewport.classList.add("is-panning");
        panStart = { x: ev.clientX, y: ev.clientY, panX: layout.view.panX, panY: layout.view.panY };
        try { els.viewport.setPointerCapture?.(ev.pointerId); } catch (_) {}
        return;
      }

      if (ev.button !== 0) return;

      if (activeTool === "place:mapFrame") {
        const sheet = ev.target.closest(".gw-layout-page");
        const wrap = sheet?.closest(".gw-layout-page-wrap");
        const page = layout.pages.find((p) => p.id === (wrap?.dataset.pageId || layout.activePageId)) || layout.pages[0];
        const targetSheet = sheet || els.world.querySelector(`.gw-layout-page-wrap[data-page-id="${page.id}"] .gw-layout-page`);
        if (!targetSheet) return;
        const rect = targetSheet.getBoundingClientRect();
        const scale = layout.view.zoom * PX_PER_MM;
        const sxMm = Math.max(0, Math.min(page.width_mm, (ev.clientX - rect.left) / scale));
        const syMm = Math.max(0, Math.min(page.height_mm, (ev.clientY - rect.top) / scale));
        const ghost = document.createElement("div");
        ghost.className = "gw-layout-place-ghost";
        targetSheet.appendChild(ghost);
        placeOp = { layout, page, sheet: targetSheet, sxMm, syMm, cxMm: sxMm, cyMm: syMm, ghost };
        try { els.viewport.setPointerCapture?.(ev.pointerId); } catch (_) {}
        return;
      }

      if (activeMapFrameId) {
        const insideActive = ev.target.closest(`.gw-layout-el[data-el-id="${activeMapFrameId}"]`);
        if (!insideActive) {
          deactivateMapFrame();
        } else {
          return;
        }
      }

      if (ev.target?.isContentEditable || ev.target?.closest?.('[contenteditable="true"]')) {
        return;
      }

      const rotHandle = ev.target.closest(".gw-el-rotate-handle[data-rotate-handle]");
      if (rotHandle) {
        const box = rotHandle.closest(".gw-layout-el");
        const el = layout.elements.find((x) => x.id === box?.dataset.elId);
        if (el && !el.state?.locked) {
          ev.stopPropagation();
          ev.preventDefault();
          const rect = box.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const startAngle = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI;
          const tip = document.createElement("div");
          tip.className = "gw-el-rotate-tip";
          tip.textContent = `${Math.round(el.geometry.rotation_deg || 0)}°`;
          box.appendChild(tip);
          dragOp = {
            mode: "rotate",
            layout,
            el,
            box,
            tip,
            cx,
            cy,
            startAngle,
            origRot: Number(el.geometry.rotation_deg || 0),
            orig: { ...el.geometry },
            pointerId: ev.pointerId,
            captured: true,
            moved: false,
          };
          try { els.viewport.setPointerCapture?.(ev.pointerId); } catch (_) {}
          return;
        }
      }

      const handleEl = ev.target.closest(".gw-el-handle[data-handle]");
      if (handleEl) {
        const box = handleEl.closest(".gw-layout-el");
        const el = layout.elements.find((x) => x.id === box?.dataset.elId);
        if (el && !el.state?.locked) {
          ev.stopPropagation();
          ev.preventDefault();
          const pt = screenToWorldMm(layout, ev.clientX, ev.clientY);
          dragOp = {
            mode: "resize",
            handle: handleEl.dataset.handle,
            layout,
            el,
            box,
            startXMm: pt.xMm,
            startYMm: pt.yMm,
            orig: { ...el.geometry },
            pointerId: ev.pointerId,
            captured: true,
            moved: false,
          };
          try { els.viewport.setPointerCapture?.(ev.pointerId); } catch (_) {}
          return;
        }
      }

      const elBox = ev.target.closest(".gw-layout-el");
      if (elBox) {
        const el = layout.elements.find((x) => x.id === elBox.dataset.elId);
        if (el) {
          ev.stopPropagation();
          ev.preventDefault();
          layout.activePageId = el.page_id;

          // Rock-solid double-click detection (380ms, 8px)
          const nowTs = Date.now();
          const isDbl = activeTool === "select" && !ev.shiftKey &&
            window.__gwLastElClick &&
            window.__gwLastElClick.id === el.id &&
            (nowTs - window.__gwLastElClick.ts) < 380 &&
            Math.hypot(ev.clientX - window.__gwLastElClick.x, ev.clientY - window.__gwLastElClick.y) < 8;
          window.__gwLastElClick = isDbl ? null : { id: el.id, ts: nowTs, x: ev.clientX, y: ev.clientY };

          if (isDbl) {
            dragOp = null;
            window.__gwLastDblHandled = Date.now();
            const clickTarget = ev.target;
            if (el.type === "mapFrame") {
              if (!(layout.selectedIds || []).includes(el.id)) selectElements([el.id], { silentPanel: true });
              activateMapFrame(el.id);
            } else {
              if (!(layout.selectedIds || []).includes(el.id)) selectElements([el.id], { silentPanel: false });
              setTimeout(() => {
                window.GWLayoutM3?.onElementDoubleClick?.(layout, el, elBox, clickTarget);
              }, 0);
            }
            return;
          }

          const groupIds = el.state?.group_id
            ? layout.elements.filter((x) => x.state?.group_id === el.state.group_id).map((x) => x.id)
            : [el.id];
          if (ev.shiftKey) {
            const cur = new Set(layout.selectedIds || []);
            const allIn = groupIds.every((gid) => cur.has(gid));
            if (allIn) groupIds.forEach((gid) => cur.delete(gid));
            else groupIds.forEach((gid) => cur.add(gid));
            selectElements([...cur]);
          } else if (!(layout.selectedIds || []).includes(el.id)) {
            selectElements(groupIds);
          } else {
            window.GWLayoutM3?.openElementPropertiesPanel?.();
            queueMicrotask(syncRibbonActiveState);
          }
          const selEls = getSelectedElements(layout).filter((x) => !x.state?.locked && x.page_id === el.page_id);
          if (selEls.length && activeTool === "select" && !ev.shiftKey) {
            const pt = screenToWorldMm(layout, ev.clientX, ev.clientY);
            dragOp = {
              mode: "move",
              layout,
              el,
              items: selEls.map((item) => ({
                el: item,
                box: els.world.querySelector(`.gw-layout-el[data-el-id="${item.id}"]`),
                orig: { ...item.geometry },
              })),
              startXMm: pt.xMm,
              startYMm: pt.yMm,
              startClientX: ev.clientX,
              startClientY: ev.clientY,
              orig: { ...el.geometry },
              pointerId: ev.pointerId,
              captured: false,
              moved: false,
            };
          }
          return;
        }
      }

      if (activeTool === "select") {
        const sheet = ev.target.closest(".gw-layout-page");
        const wrap = sheet?.closest(".gw-layout-page-wrap");
        if (sheet && wrap) {
          const page = layout.pages.find((p) => p.id === wrap.dataset.pageId);
          if (page) {
            const rect = sheet.getBoundingClientRect();
            const scale = layout.view.zoom * PX_PER_MM;
            const sxMm = (ev.clientX - rect.left) / scale;
            const syMm = (ev.clientY - rect.top) / scale;
            const box = document.createElement("div");
            box.className = "gw-layout-marquee";
            sheet.appendChild(box);
            marqueeOp = {
              layout, page, sheet, box,
              sxMm, syMm, cxMm: sxMm, cyMm: syMm,
              shiftKey: ev.shiftKey,
              moved: false,
            };
            try { els.viewport.setPointerCapture?.(ev.pointerId); } catch (_) {}
            return;
          }
        }
      }
      if (layout.selectedIds.length) {
        selectElements([]);
      }
    });

    els.viewport.addEventListener("pointermove", (ev) => {
      const layout = getActiveLayout();
      if (!layout) return;
      lastCursorMm = screenToWorldMm(layout, ev.clientX, ev.clientY);

      if (isPanning && panStart) {
        layout.view.panX = panStart.panX + (ev.clientX - panStart.x);
        layout.view.panY = panStart.panY + (ev.clientY - panStart.y);
        applyTransform();
        return;
      }

      if (marqueeOp) {
        const rect = marqueeOp.sheet.getBoundingClientRect();
        const scale = layout.view.zoom * PX_PER_MM;
        marqueeOp.cxMm = (ev.clientX - rect.left) / scale;
        marqueeOp.cyMm = (ev.clientY - rect.top) / scale;
        const x = Math.min(marqueeOp.sxMm, marqueeOp.cxMm);
        const y = Math.min(marqueeOp.syMm, marqueeOp.cyMm);
        const w = Math.abs(marqueeOp.cxMm - marqueeOp.sxMm);
        const h = Math.abs(marqueeOp.cyMm - marqueeOp.syMm);
        if (w > 1.2 || h > 1.2) marqueeOp.moved = true;
        marqueeOp.box.style.left = (x * PX_PER_MM) + "px";
        marqueeOp.box.style.top = (y * PX_PER_MM) + "px";
        marqueeOp.box.style.width = (w * PX_PER_MM) + "px";
        marqueeOp.box.style.height = (h * PX_PER_MM) + "px";
        drawRulers();
        updateStatusbar();
        return;
      }

      if (placeOp) {
        const rect = placeOp.sheet.getBoundingClientRect();
        const scale = layout.view.zoom * PX_PER_MM;
        placeOp.cxMm = Math.max(0, Math.min(placeOp.page.width_mm, (ev.clientX - rect.left) / scale));
        placeOp.cyMm = Math.max(0, Math.min(placeOp.page.height_mm, (ev.clientY - rect.top) / scale));
        const x = Math.min(placeOp.sxMm, placeOp.cxMm);
        const y = Math.min(placeOp.syMm, placeOp.cyMm);
        const w = Math.abs(placeOp.cxMm - placeOp.sxMm);
        const h = Math.abs(placeOp.cyMm - placeOp.syMm);
        placeOp.ghost.style.left = (x * PX_PER_MM) + "px";
        placeOp.ghost.style.top = (y * PX_PER_MM) + "px";
        placeOp.ghost.style.width = (w * PX_PER_MM) + "px";
        placeOp.ghost.style.height = (h * PX_PER_MM) + "px";
        drawRulers();
        updateStatusbar();
        return;
      }

      if (dragOp) {
        if (dragOp.mode === "rotate") {
          const curAngle = Math.atan2(ev.clientY - dragOp.cy, ev.clientX - dragOp.cx) * 180 / Math.PI;
          let deg = dragOp.origRot + (curAngle - dragOp.startAngle);
          if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
          else deg = Math.round(deg);
          deg = ((deg % 360) + 360) % 360;
          if (deg !== dragOp.origRot) dragOp.moved = true;
          dragOp.nextRot = deg;
          if (dragOp.box) dragOp.box.style.transform = deg ? `rotate(${deg}deg)` : "";
          if (dragOp.tip) dragOp.tip.textContent = `${deg}°`;
          return;
        }
        const dx = lastCursorMm.xMm - dragOp.startXMm;
        const dy = lastCursorMm.yMm - dragOp.startYMm;
        if (dragOp.mode === "move" && !dragOp.moved) {
          if (Math.hypot(ev.clientX - (dragOp.startClientX ?? ev.clientX), ev.clientY - (dragOp.startClientY ?? ev.clientY)) < 4) {
            return;
          }
          dragOp.moved = true;
          if (!dragOp.captured && dragOp.pointerId != null) {
            try { els.viewport.setPointerCapture?.(dragOp.pointerId); dragOp.captured = true; } catch (_) {}
          }
        } else if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) {
          dragOp.moved = true;
        }
        const o = dragOp.orig;
        if (dragOp.mode === "move" && Array.isArray(dragOp.items)) {
          const skipIds = new Set(dragOp.items.map((it) => it.el.id));
          const sx = snapWithGuide(layout, o.x_mm + dx, o.width_mm, "x", skipIds);
          const sy = snapWithGuide(layout, o.y_mm + dy, o.height_mm, "y", skipIds);
          const adx = sx.val - o.x_mm;
          const ady = sy.val - o.y_mm;
          showSnapLines(dragOp.el.page_id, sx.guide, sy.guide);
          for (const it of dragOp.items) {
            it.next = {
              x_mm: Number((it.orig.x_mm + adx).toFixed(2)),
              y_mm: Number((it.orig.y_mm + ady).toFixed(2)),
              width_mm: it.orig.width_mm,
              height_mm: it.orig.height_mm,
            };
            if (it.box) {
              it.box.style.left = (it.next.x_mm * PX_PER_MM) + "px";
              it.box.style.top = (it.next.y_mm * PX_PER_MM) + "px";
            }
          }
        } else {
          let nx = o.x_mm, ny = o.y_mm, nw = o.width_mm, nh = o.height_mm;
          const h = dragOp.handle;
          if (h.includes("e")) nw = Math.max(8, o.width_mm + dx);
          if (h.includes("s")) nh = Math.max(8, o.height_mm + dy);
          if (h.includes("w")) {
            const right = o.x_mm + o.width_mm;
            nx = Math.min(right - 8, o.x_mm + dx);
            nw = right - nx;
          }
          if (h.includes("n")) {
            const bottom = o.y_mm + o.height_mm;
            ny = Math.min(bottom - 8, o.y_mm + dy);
            nh = bottom - ny;
          }
          dragOp.next = {
            x_mm: Number(nx.toFixed(2)),
            y_mm: Number(ny.toFixed(2)),
            width_mm: Number(nw.toFixed(2)),
            height_mm: Number(nh.toFixed(2)),
          };
          if (dragOp.box) {
            dragOp.box.style.left = (dragOp.next.x_mm * PX_PER_MM) + "px";
            dragOp.box.style.top = (dragOp.next.y_mm * PX_PER_MM) + "px";
            dragOp.box.style.width = (dragOp.next.width_mm * PX_PER_MM) + "px";
            dragOp.box.style.height = (dragOp.next.height_mm * PX_PER_MM) + "px";
            mapFrameRenderers.get(dragOp.el.id)?.glMap?.resize?.();
          }
        }
      }

      drawRulers();
      updateStatusbar();
    });

    const endPointer = () => {
      if (isPanning) {
        isPanning = false;
        panStart = null;
        els.viewport?.classList.remove("is-panning");
        scheduleViewHistory(getActiveLayout());
      }
      if (marqueeOp) {
        const op = marqueeOp;
        marqueeOp = null;
        op.box.remove();
        if (op.moved) {
          const x1 = Math.min(op.sxMm, op.cxMm);
          const y1 = Math.min(op.syMm, op.cyMm);
          const x2 = Math.max(op.sxMm, op.cxMm);
          const y2 = Math.max(op.syMm, op.cyMm);
          const hitIds = op.layout.elements
            .filter((el) => el.page_id === op.page.id && el.state?.visible !== false && !el.state?.locked)
            .filter((el) => {
              const g = el.geometry;
              return !(g.x_mm + g.width_mm < x1 || g.x_mm > x2 || g.y_mm + g.height_mm < y1 || g.y_mm > y2);
            })
            .map((el) => el.id);
          // Expand grouped elements
          const expanded = new Set(op.shiftKey ? (op.layout.selectedIds || []) : []);
          for (const id of hitIds) {
            const el = op.layout.elements.find((e) => e.id === id);
            if (el?.state?.group_id) {
              op.layout.elements.filter((x) => x.state?.group_id === el.state.group_id).forEach((x) => expanded.add(x.id));
            } else {
              expanded.add(id);
            }
          }
          selectElements([...expanded]);
        } else if (!op.shiftKey && op.layout.selectedIds.length) {
          selectElements([]);
        }
      }
      if (placeOp) {
        const op = placeOp;
        placeOp = null;
        op.ghost.remove();
        let x = Math.min(op.sxMm, op.cxMm);
        let y = Math.min(op.syMm, op.cyMm);
        let w = Math.abs(op.cxMm - op.sxMm);
        let h = Math.abs(op.cyMm - op.syMm);
        if (w < 8 || h < 8) {
          const [mt, mr, mb, ml] = op.page.margin_mm || [10, 10, 10, 10];
          const aw = Math.max(30, op.page.width_mm - ml - mr);
          const ah = Math.max(30, op.page.height_mm - mt - mb);
          w = Number((aw * 0.85).toFixed(2));
          h = Number((ah * 0.85).toFixed(2));
          x = Number((ml + (aw - w) / 2).toFixed(2));
          y = Number((mt + (ah - h) / 2).toFixed(2));
        }
        const mf = createMapFrameElement(op.layout, op.page, { x_mm: x, y_mm: y, width_mm: w, height_mm: h });
        const prevSel = [...op.layout.selectedIds];
        executeCommand(op.layout, {
          label: "添加地图框",
          doFn: () => { op.layout.elements.push(mf); op.layout.selectedIds = [mf.id]; },
          undoFn: () => { op.layout.elements = op.layout.elements.filter((e) => e.id !== mf.id); op.layout.selectedIds = prevSel; },
        });
        setTool("select");
        window.GWLayerTree?.render?.();
        toast(`已添加地图框：${mf.name}`);
      }
      if (dragOp) {
        const op = dragOp;
        dragOp = null;
        clearSnapLines();
        if (op.tip) op.tip.remove();
        if (op.moved && op.mode === "rotate" && Number.isFinite(op.nextRot)) {
          const beforeRot = op.origRot;
          const afterRot = op.nextRot;
          executeCommand(op.layout, {
            label: `旋转元素 (${afterRot}°)`,
            doFn: () => { op.el.geometry.rotation_deg = afterRot; },
            undoFn: () => { op.el.geometry.rotation_deg = beforeRot; },
          });
        } else if (op.moved && op.mode === "move" && Array.isArray(op.items)) {
          const snaps = op.items.map((it) => {
            const before = { ...it.orig };
            const after = { ...it.orig, ...(it.next || it.orig) };
            const prevAnc = it.el.anchor ? { ...it.el.anchor } : null;
            Object.assign(it.el.geometry, after);
            const revAnc = reverseSyncAnchoredElement(op.layout, it.el);
            const nextAnc = (prevAnc && revAnc) ? { ...prevAnc, ...revAnc } : prevAnc;
            Object.assign(it.el.geometry, before);
            return { el: it.el, before, after, prevAnc, nextAnc };
          });
          executeCommand(op.layout, {
            label: snaps.length > 1 ? `移动 ${snaps.length} 个元素` : "移动元素",
            doFn: () => {
              snaps.forEach((s) => {
                Object.assign(s.el.geometry, s.after);
                if (s.nextAnc) s.el.anchor = { ...s.nextAnc };
              });
            },
            undoFn: () => {
              snaps.forEach((s) => {
                Object.assign(s.el.geometry, s.before);
                if (s.prevAnc) s.el.anchor = { ...s.prevAnc };
              });
            },
          });
        } else if (op.moved && op.next) {
          const before = { ...op.orig };
          const after = { ...op.orig, ...op.next };
          const prevAnc = op.el.anchor ? { ...op.el.anchor } : null;
          Object.assign(op.el.geometry, after);
          const revAnc = reverseSyncAnchoredElement(op.layout, op.el);
          const nextAnc = (prevAnc && revAnc) ? { ...prevAnc, ...revAnc } : prevAnc;
          Object.assign(op.el.geometry, before);
          executeCommand(op.layout, {
            label: "调整元素大小",
            doFn: () => {
              Object.assign(op.el.geometry, after);
              if (nextAnc) op.el.anchor = { ...nextAnc };
            },
            undoFn: () => {
              Object.assign(op.el.geometry, before);
              if (prevAnc) op.el.anchor = { ...prevAnc };
            },
          });
        }
      }
    };
    els.viewport.addEventListener("pointerup", endPointer);
    els.viewport.addEventListener("pointercancel", endPointer);

    els.hud.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-lhud]");
      if (!btn) return;
      const act = btn.dataset.lhud;
      if (act === "undo") undo();
      else if (act === "redo") redo();
      else if (act === "prev") previousView();
      else if (act === "next") nextView();
      else if (act === "in") zoomIn();
      else if (act === "out") zoomOut();
      else if (act === "fit") fitLayout();
      else if (act === "actual") actualSize();
    });

    window.addEventListener("resize", () => { if (isActive()) drawRulers(); });
  }

  document.addEventListener("keydown", (ev) => {
    if (!isActive()) return;
    const tag = (ev.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || ev.target?.isContentEditable) return;
    if (ev.code === "Space" && !spacePanTemp) {
      spacePanTemp = true;
      els.viewport?.classList.add("tool-pan");
      ev.preventDefault();
    } else if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      undo();
    } else if ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === "y" || (ev.shiftKey && ev.key.toLowerCase() === "z"))) {
      ev.preventDefault();
      redo();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key === "0") {
      ev.preventDefault();
      fitLayout();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key === "1") {
      ev.preventDefault();
      actualSize();
    } else if (ev.key === "Escape") {
      if (activeMapFrameId) { ev.preventDefault(); deactivateMapFrame(); }
      else if (activeTool !== "select") { ev.preventDefault(); setTool("select"); }
    } else if (ev.key === "Delete" || ev.key === "Backspace") {
      if (!activeMapFrameId) {
        const layout = getActiveLayout();
        const sel = getSelectedElements(layout);
        if (sel.length) {
          ev.preventDefault();
          const ids = new Set(sel.map((e) => e.id));
          const removed = sel.slice();
          executeCommand(layout, {
            label: `删除 ${removed.length} 个元素`,
            doFn: () => {
              layout.elements = layout.elements.filter((e) => !ids.has(e.id));
              layout.selectedIds = [];
            },
            undoFn: () => {
              layout.elements.push(...removed);
              layout.selectedIds = removed.map((e) => e.id);
            },
          });
          window.GWLayerTree?.render?.();
        }
      }
    }
  });

  document.addEventListener("keyup", (ev) => {
    if (ev.code === "Space" && spacePanTemp) {
      spacePanTemp = false;
      els.viewport?.classList.toggle("tool-pan", activeTool === "pan");
    }
  });

  function showStage(visible) {
    const stage = ensureStage();
    if (stage) stage.hidden = !visible;
    const mapStage = document.getElementById("map-stage");
    const tabView = document.getElementById("tabular-view");
    const sceneView = document.getElementById("scene-placeholder");
    if (visible) {
      if (mapStage) mapStage.hidden = true;
      if (tabView) tabView.hidden = true;
      if (sceneView) sceneView.hidden = true;
    } else {
      if (mapStage) mapStage.hidden = false;
    }
  }

  function createLayout(opts = {}) {
    const name = (opts.name || "").trim() || `布局 ${seqLayout++}`;
    let paper = opts.paper || "A4";
    let orientation = opts.orientation === "portrait" ? "portrait" : "landscape";
    let dims = paperDims(paper, orientation, opts.width_mm, opts.height_mm);
    const reqW = Number(opts.width_mm);
    const reqH = Number(opts.height_mm);
    if (Number.isFinite(reqW) && Number.isFinite(reqH) && reqW >= 50 && reqH >= 50) {
      if (Math.abs(reqW - dims.width_mm) > 0.5 || Math.abs(reqH - dims.height_mm) > 0.5) {
        orientation = reqW >= reqH ? "landscape" : "portrait";
        const matched = Object.entries(PAPER_PRESETS).find(([k, v]) => {
          if (k === "Custom") return false;
          const pw = orientation === "landscape" ? Math.max(v.w, v.h) : Math.min(v.w, v.h);
          const ph = orientation === "landscape" ? Math.min(v.w, v.h) : Math.max(v.w, v.h);
          return Math.abs(pw - reqW) <= 0.5 && Math.abs(ph - reqH) <= 0.5;
        });
        paper = matched ? matched[0] : "Custom";
        dims = { width_mm: Math.round(reqW), height_mm: Math.round(reqH) };
      }
    }
    const margin = Array.isArray(opts.margin_mm) && opts.margin_mm.length === 4 ? opts.margin_mm : [10, 10, 10, 10];
    const layout = makeRuntimeLayout({
      name,
      pages: [makePage({ name: "第 1 页", paper, orientation, width_mm: dims.width_mm, height_mm: dims.height_mm, margin_mm: margin, background: opts.background || "#ffffff" })],
      elements: [],
    });
    layouts.push(layout);
    markDirty();
    selectLayout(layout.id);
    toast(`已新建布局：${layout.name}（${paper} ${dims.width_mm}×${dims.height_mm}mm ${orientation === "portrait" ? "纵向" : "横向"}）`);
    return layout;
  }

  function selectLayout(id) {
    const target = layouts.find((l) => l.id === id);
    if (!target) return false;
    activeLayoutId = target.id;
    showStage(true);
    window.GWDocuments?.renderTabs?.();
    renderCanvas();
    queueMicrotask(() => syncAllMapFramesAndSurrounds());
    if (!target.fittedOnce) {
      requestAnimationFrame(() => fitLayout());
    }
    syncRibbonActiveState();
    window.GWLayerTree?.render?.();
    document.title = `ZEROGIS · ${target.name}`;
    emitChange();
    return true;
  }

  function deactivate() {
    if (!activeLayoutId) return;
    activeMapFrameId = null;
    if (activeTool === "activate-map" || activeTool.startsWith("place:")) activeTool = "select";
    destroyAllRenderers();
    activeLayoutId = null;
    showStage(false);
    syncRibbonActiveState();
    window.GWLayerTree?.render?.();
    emitChange();
  }

  function closeLayout(id) {
    const idx = layouts.findIndex((l) => l.id === id);
    if (idx < 0) return false;
    const [removed] = layouts.splice(idx, 1);
    markDirty();
    if (activeLayoutId === removed.id) {
      if (layouts.length) {
        selectLayout(layouts[Math.max(0, idx - 1)].id);
      } else {
        deactivate();
        window.GWDocuments?.renderTabs?.();
      }
    } else {
      window.GWDocuments?.renderTabs?.();
      emitChange();
    }
    toast(`已关闭布局：${removed.name}`);
    return true;
  }

  function requireActiveLayout() {
    const l = getActiveLayout();
    if (!l) {
      toast("请先新建或打开一个布局视图", true);
      return null;
    }
    return l;
  }

  function addPage() {
    const layout = requireActiveLayout();
    if (!layout) return;
    const ref = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[layout.pages.length - 1];
    const newPage = makePage({
      name: `第 ${layout.pages.length + 1} 页`,
      paper: ref.paper,
      orientation: ref.orientation,
      width_mm: ref.width_mm,
      height_mm: ref.height_mm,
      margin_mm: [...ref.margin_mm],
      background: ref.background,
    });
    const prevActive = layout.activePageId;
    executeCommand(layout, {
      label: "添加页面",
      doFn: () => { layout.pages.push(newPage); layout.activePageId = newPage.id; },
      undoFn: () => { layout.pages = layout.pages.filter((p) => p.id !== newPage.id); layout.activePageId = prevActive; },
    });
    toast(`已添加 ${newPage.name}`);
  }

  function deleteActivePage() {
    const layout = requireActiveLayout();
    if (!layout) return;
    if (layout.pages.length <= 1) {
      toast("布局至少保留 1 个页面，无法删除最后页面", true);
      return;
    }
    const idx = layout.pages.findIndex((p) => p.id === layout.activePageId);
    if (idx < 0) return;
    const removed = layout.pages[idx];
    const removedElements = layout.elements.filter((e) => e.page_id === removed.id);
    const nextActive = (layout.pages[idx + 1] || layout.pages[idx - 1]).id;
    executeCommand(layout, {
      label: `删除 ${removed.name}`,
      doFn: () => {
        layout.pages.splice(idx, 1);
        layout.elements = layout.elements.filter((e) => e.page_id !== removed.id);
        layout.activePageId = nextActive;
      },
      undoFn: () => {
        layout.pages.splice(idx, 0, removed);
        layout.elements.push(...removedElements);
        layout.activePageId = removed.id;
      },
    });
    toast(`已删除 ${removed.name}`);
  }

  function toggleAid(key) {
    const layout = requireActiveLayout();
    if (!layout) return;
    const prev = Boolean(layout.aids[key]);
    const labels = {
      rulers: "显示标尺", show_grid: "显示网格", show_guides: "显示参考线",
      snap_grid: "吸附到网格", snap_guides: "吸附到参考线", snap_items: "吸附到元素",
    };
    executeCommand(layout, {
      label: `${prev ? "关闭" : "开启"}${labels[key] || key}`,
      doFn: () => { layout.aids[key] = !prev; },
      undoFn: () => { layout.aids[key] = prev; },
    });
    toast(`${labels[key] || key}：${layout.aids[key] ? "已开启" : "已关闭"}`);
  }

  function openModal({ title, bodyHtml, confirmText = "确定", onMount, onConfirm }) {
    document.querySelectorAll(".gw-layout-backdrop").forEach((n) => n.remove());
    const backdrop = document.createElement("div");
    backdrop.className = "gw-layout-backdrop";
    backdrop.innerHTML = `
      <div class="gw-layout-dialog" role="dialog" aria-modal="true" aria-label="${title}">
        <div class="gw-layout-dialog-head">
          <span>${title}</span>
          <button type="button" class="gw-layout-dialog-close" aria-label="关闭">×</button>
        </div>
        <div class="gw-layout-dialog-body">${bodyHtml}</div>
        <div class="gw-layout-dialog-foot">
          <button type="button" class="gw-layout-btn" data-act="cancel">取消</button>
          <button type="button" class="gw-layout-btn primary" data-act="ok">${confirmText}</button>
        </div>
      </div>
    `;
    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        close();
      }
    };
    const close = () => {
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
    };
    document.addEventListener("keydown", onKeyDown);
    backdrop.querySelector(".gw-layout-dialog-close").addEventListener("click", close);
    backdrop.querySelector('[data-act="cancel"]').addEventListener("click", close);
    backdrop.querySelector('[data-act="ok"]').addEventListener("click", () => {
      if (onConfirm?.(backdrop) !== false) close();
    });
    document.body.appendChild(backdrop);
    onMount?.(backdrop);
  }

  function paperOptionsHtml(selected = "A4") {
    return Object.entries(PAPER_PRESETS).map(([k, v]) =>
      `<option value="${k}"${k === selected ? " selected" : ""}>${v.label}</option>`
    ).join("");
  }

  function bindPaperFields(root) {
    const paperSel = root.querySelector('[name="paper"]');
    const oriSel = root.querySelector('[name="orientation"]');
    const wIn = root.querySelector('[name="width_mm"]');
    const hIn = root.querySelector('[name="height_mm"]');
    const syncFromPreset = () => {
      const p = paperSel.value;
      wIn.readOnly = false;
      hIn.readOnly = false;
      if (p !== "Custom") {
        const d = paperDims(p, oriSel.value);
        wIn.value = d.width_mm;
        hIn.value = d.height_mm;
      }
    };
    const syncFromDims = () => {
      const w = Number(wIn.value);
      const h = Number(hIn.value);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 50 || h < 50) return;
      oriSel.value = w >= h ? "landscape" : "portrait";
      const matched = Object.entries(PAPER_PRESETS).find(([k, v]) => {
        if (k === "Custom") return false;
        const pw = w >= h ? Math.max(v.w, v.h) : Math.min(v.w, v.h);
        const ph = w >= h ? Math.min(v.w, v.h) : Math.max(v.w, v.h);
        return Math.abs(pw - w) <= 0.5 && Math.abs(ph - h) <= 0.5;
      });
      paperSel.value = matched ? matched[0] : "Custom";
    };
    paperSel.addEventListener("change", syncFromPreset);
    oriSel.addEventListener("change", syncFromPreset);
    wIn.addEventListener("input", syncFromDims);
    wIn.addEventListener("change", syncFromDims);
    hIn.addEventListener("input", syncFromDims);
    hIn.addEventListener("change", syncFromDims);
    syncFromPreset();
  }

  function openNewLayoutDialog() {
    const defaultName = `布局 ${layouts.length + 1}`;
    openModal({
      title: "新建布局",
      confirmText: "创建布局",
      bodyHtml: `
        <div class="gw-layout-field"><label>布局名称</label><input type="text" name="name" value="${defaultName}" maxlength="60"/></div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>纸张规格</label><select name="paper">${paperOptionsHtml("A4")}</select></div>
          <div class="gw-layout-field"><label>纸张方向</label><select name="orientation"><option value="landscape" selected>横向</option><option value="portrait">纵向</option></select></div>
        </div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>宽度 (mm)</label><input type="number" name="width_mm" value="297" min="10" max="5000" step="1"/></div>
          <div class="gw-layout-field"><label>高度 (mm)</label><input type="number" name="height_mm" value="210" min="10" max="5000" step="1"/></div>
        </div>
        <div class="gw-layout-field"><label>页边距 (上 / 右 / 下 / 左，mm)</label>
          <div class="gw-layout-row-4">
            <input type="number" name="mt" value="10" min="0" max="500"/>
            <input type="number" name="mr" value="10" min="0" max="500"/>
            <input type="number" name="mb" value="10" min="0" max="500"/>
            <input type="number" name="ml" value="10" min="0" max="500"/>
          </div>
        </div>
      `,
      onMount: bindPaperFields,
      onConfirm: (root) => {
        const name = root.querySelector('[name="name"]').value.trim() || defaultName;
        const paper = root.querySelector('[name="paper"]').value;
        const orientation = root.querySelector('[name="orientation"]').value;
        const width_mm = Number(root.querySelector('[name="width_mm"]').value);
        const height_mm = Number(root.querySelector('[name="height_mm"]').value);
        if (!(width_mm >= 10 && height_mm >= 10)) { toast("请输入有效的纸张尺寸（>= 10 mm）", true); return false; }
        const margin_mm = ["mt", "mr", "mb", "ml"].map((n) => Math.max(0, Number(root.querySelector(`[name="${n}"]`).value) || 0));
        createLayout({ name, paper, orientation, width_mm, height_mm, margin_mm });
      },
    });
  }

  function openInsertPagesDialog() {
    const layout = requireActiveLayout();
    if (!layout) return;
    const cur = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    openModal({
      title: "插入页面",
      confirmText: "插入",
      bodyHtml: `
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>插入位置</label><select name="pos"><option value="after" selected>当前页之后</option><option value="before">当前页之前</option><option value="end">末尾</option></select></div>
          <div class="gw-layout-field"><label>插入页数</label><input type="number" name="count" value="1" min="1" max="20" step="1"/></div>
        </div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>纸张规格</label><select name="paper">${paperOptionsHtml(cur.paper)}</select></div>
          <div class="gw-layout-field"><label>纸张方向</label><select name="orientation"><option value="landscape"${cur.orientation === "landscape" ? " selected" : ""}>横向</option><option value="portrait"${cur.orientation === "portrait" ? " selected" : ""}>纵向</option></select></div>
        </div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>宽度 (mm)</label><input type="number" name="width_mm" value="${cur.width_mm}" min="10" max="5000"/></div>
          <div class="gw-layout-field"><label>高度 (mm)</label><input type="number" name="height_mm" value="${cur.height_mm}" min="10" max="5000"/></div>
        </div>
      `,
      onMount: bindPaperFields,
      onConfirm: (root) => {
        const pos = root.querySelector('[name="pos"]').value;
        const count = Math.max(1, Math.min(20, Math.round(Number(root.querySelector('[name="count"]').value) || 1)));
        const paper = root.querySelector('[name="paper"]').value;
        const orientation = root.querySelector('[name="orientation"]').value;
        const width_mm = Number(root.querySelector('[name="width_mm"]').value);
        const height_mm = Number(root.querySelector('[name="height_mm"]').value);
        const curIdx = Math.max(0, layout.pages.findIndex((p) => p.id === layout.activePageId));
        const insertAt = pos === "before" ? curIdx : pos === "end" ? layout.pages.length : curIdx + 1;
        const created = Array.from({ length: count }, (_, i) => makePage({
          name: `第 ${layout.pages.length + i + 1} 页`, paper, orientation, width_mm, height_mm, margin_mm: [...cur.margin_mm],
        }));
        const prevActive = layout.activePageId;
        executeCommand(layout, {
          label: `插入 ${count} 页`,
          doFn: () => { layout.pages.splice(insertAt, 0, ...created); layout.activePageId = created[0].id; },
          undoFn: () => { layout.pages.splice(insertAt, count); layout.activePageId = prevActive; },
        });
        toast(`已插入 ${count} 个页面`);
      },
    });
  }

  function openPagePropertiesDialog() {
    const layout = requireActiveLayout();
    if (!layout) return;
    if (window.GWLayoutM3?.openPagePropertiesPanel?.()) return;
    const page = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const [mt, mr, mb, ml] = page.margin_mm || [10, 10, 10, 10];
    openModal({
      title: `页面属性 · ${page.name}`,
      confirmText: "应用",
      bodyHtml: `
        <div class="gw-layout-field"><label>页面名称</label><input type="text" name="name" value="${page.name}" maxlength="40"/></div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>纸张规格</label><select name="paper">${paperOptionsHtml(page.paper)}</select></div>
          <div class="gw-layout-field"><label>纸张方向</label><select name="orientation"><option value="landscape"${page.orientation === "landscape" ? " selected" : ""}>横向</option><option value="portrait"${page.orientation === "portrait" ? " selected" : ""}>纵向</option></select></div>
        </div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>宽度 (mm)</label><input type="number" name="width_mm" value="${page.width_mm}" min="10" max="5000"/></div>
          <div class="gw-layout-field"><label>高度 (mm)</label><input type="number" name="height_mm" value="${page.height_mm}" min="10" max="5000"/></div>
        </div>
        <div class="gw-layout-field"><label>页边距 (上 / 右 / 下 / 左，mm)</label>
          <div class="gw-layout-row-4">
            <input type="number" name="mt" value="${mt}" min="0" max="500"/>
            <input type="number" name="mr" value="${mr}" min="0" max="500"/>
            <input type="number" name="mb" value="${mb}" min="0" max="500"/>
            <input type="number" name="ml" value="${ml}" min="0" max="500"/>
          </div>
        </div>
        <div class="gw-layout-field"><label>纸张背景色</label><input type="color" name="background" value="${page.background || "#ffffff"}"/></div>
      `,
      onMount: bindPaperFields,
      onConfirm: (root) => {
        const before = clone(page);
        const after = {
          ...before,
          name: root.querySelector('[name="name"]').value.trim() || before.name,
          paper: root.querySelector('[name="paper"]').value,
          orientation: root.querySelector('[name="orientation"]').value,
          width_mm: Number(root.querySelector('[name="width_mm"]').value),
          height_mm: Number(root.querySelector('[name="height_mm"]').value),
          margin_mm: ["mt", "mr", "mb", "ml"].map((n) => Math.max(0, Number(root.querySelector(`[name="${n}"]`).value) || 0)),
          background: root.querySelector('[name="background"]').value || "#ffffff",
        };
        if (!(after.width_mm >= 10 && after.height_mm >= 10)) { toast("请输入有效尺寸", true); return false; }
        executeCommand(layout, {
          label: "修改页面属性",
          doFn: () => Object.assign(page, after),
          undoFn: () => Object.assign(page, before),
        });
        toast("页面属性已更新");
      },
    });
  }

  function openManageGuidesDialog() {
    const layout = requireActiveLayout();
    if (!layout) return;
    const renderList = (root) => {
      const box = root.querySelector("#gw-guides-list");
      const h = layout.aids.guides.h || [];
      const v = layout.aids.guides.v || [];
      if (!h.length && !v.length) {
        box.innerHTML = '<div style="color:var(--gw-muted);font-size:12px;text-align:center;padding:8px">暂无参考线</div>';
        return;
      }
      box.innerHTML = [
        ...h.map((val, i) => `<div class="gw-layout-guide-item"><span>水平参考线：Y = ${val} mm</span><button type="button" data-del-g="h:${i}">删除</button></div>`),
        ...v.map((val, i) => `<div class="gw-layout-guide-item"><span>垂直参考线：X = ${val} mm</span><button type="button" data-del-g="v:${i}">删除</button></div>`),
      ].join("");
    };
    openModal({
      title: "管理参考线",
      confirmText: "完成",
      bodyHtml: `
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>方向</label><select name="axis"><option value="h">水平 (Y mm)</option><option value="v">垂直 (X mm)</option></select></div>
          <div class="gw-layout-field"><label>位置 (mm)</label><input type="number" name="pos" value="20" min="0" max="5000" step="1"/></div>
        </div>
        <div><button type="button" class="gw-layout-btn" id="gw-add-guide-btn">+ 添加参考线</button></div>
        <div class="gw-layout-guides-list" id="gw-guides-list"></div>
      `,
      onMount: (root) => {
        renderList(root);
        root.querySelector("#gw-add-guide-btn").addEventListener("click", () => {
          const axis = root.querySelector('[name="axis"]').value;
          const val = Number(root.querySelector('[name="pos"]').value);
          if (!Number.isFinite(val) || val < 0) return;
          const prev = clone(layout.aids.guides);
          const next = clone(layout.aids.guides);
          next[axis].push(val);
          next[axis].sort((a, b) => a - b);
          executeCommand(layout, {
            label: "添加参考线",
            doFn: () => { layout.aids.guides = clone(next); layout.aids.show_guides = true; },
            undoFn: () => { layout.aids.guides = clone(prev); },
          });
          renderList(root);
        });
        root.querySelector("#gw-guides-list").addEventListener("click", (ev) => {
          const btn = ev.target.closest("button[data-del-g]");
          if (!btn) return;
          const [axis, idxStr] = btn.dataset.delG.split(":");
          const idx = Number(idxStr);
          const prev = clone(layout.aids.guides);
          const next = clone(layout.aids.guides);
          next[axis].splice(idx, 1);
          executeCommand(layout, {
            label: "删除参考线",
            doFn: () => { layout.aids.guides = clone(next); },
            undoFn: () => { layout.aids.guides = clone(prev); },
          });
          renderList(root);
        });
      },
    });
  }

  function startPlaceMapFrame() {
    let layout = getActiveLayout();
    if (!layout) {
      layout = createLayout({ name: `布局 ${seqLayout}`, paper: "A4", orientation: "landscape" });
    }
    if (activeTool === "place:mapFrame") {
      setTool("select");
      return;
    }
    deactivateMapFrame({ silentRender: true });
    setTool("place:mapFrame");
    toast("请在布局页面上拖拽绘制地图框（或单击放置默认地图框）");
  }

  function activateMapFrame(mfId) {
    const layout = requireActiveLayout();
    if (!layout) return;
    const mf = mfId ? layout.elements.find((e) => e.id === mfId && e.type === "mapFrame") : getSelectedMapFrame(layout);
    if (!mf) {
      toast("请先选中一个地图框，再点击「激活地图内容」", true);
      return;
    }
    if (activeMapFrameId === mf.id) {
      deactivateMapFrame();
      return;
    }
    activeMapFrameId = mf.id;
    layout.selectedIds = [mf.id];
    setTool("activate-map");
    renderCanvas();
    toast(`已激活地图内容：${mf.name}（按 Esc 退出）`);
  }

  function deactivateMapFrame(opts = {}) {
    if (!activeMapFrameId) return;
    activeMapFrameId = null;
    if (activeTool === "activate-map") activeTool = "select";
    syncRibbonActiveState();
    if (!opts.silentRender) renderCanvas();
    emitChange("gw:layout-state-changed");
  }

  function requireSelectedMapFrame() {
    const layout = requireActiveLayout();
    if (!layout) return null;
    const mf = getSelectedMapFrame(layout);
    if (!mf) {
      toast("请先在布局中选中一个地图框", true);
      return null;
    }
    return { layout, mf };
  }

  function useCurrentExtent() {
    const hit = requireSelectedMapFrame();
    if (!hit) return;
    const { layout, mf } = hit;
    const doc = mf.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
    if (!doc || !doc.center) {
      toast("未找到可同步的源地图视图", true);
      return;
    }
    const prev = clone(mf.props);
    const next = clone(mf.props);
    next.center = [...doc.center];
    if (!next.scale_locked && Number.isFinite(doc.zoom)) {
      next.zoom = doc.zoom;
      next.scale_denominator = scaleFromZoom(doc.zoom, next.center[0]);
    }
    executeCommand(layout, {
      label: "使用当前范围",
      doFn: () => {
        mf.props = clone(next);
        pushMapFrameHistory(mf, mf.props.center, mf.props.zoom);
      },
      undoFn: () => { mf.props = clone(prev); },
    });
    toast(`已同步源地图「${doc.name}」当前范围`);
  }

  function navigateMapExtent(delta) {
    const hit = requireSelectedMapFrame();
    if (!hit) return false;
    const { mf } = hit;
    const hist = mf.props?.view_history || [];
    if (!hist.length) return false;
    const idx = (Number.isInteger(mf.props.view_history_index) ? mf.props.view_history_index : hist.length - 1) + delta;
    if (idx < 0 || idx >= hist.length) {
      toast(delta < 0 ? "已到最早地图范围" : "已到最新地图范围");
      return false;
    }
    const target = hist[idx];
    mf.props.view_history_index = idx;
    mf.props.center = [...target.center];
    if (!mf.props.scale_locked) {
      mf.props.zoom = target.zoom;
      mf.props.scale_denominator = scaleFromZoom(target.zoom, target.center[0]);
    }
    markDirty();
    renderCanvas();
    return true;
  }

  function previousMapExtent() { return navigateMapExtent(-1); }
  function nextMapExtent() { return navigateMapExtent(1); }

  function openMapFramePropertiesDialog() {
    const hit = requireSelectedMapFrame();
    if (!hit) return;
    const { mf } = hit;
    selectElements([mf.id], { silentPanel: false });
    if (window.GWLayoutM3?.openElementPropertiesPanel?.()) {
      return;
    }
    const { layout } = hit;
    const docs = window.GWDocuments?.list || [];
    const docOpts = `<option value="">（未绑定源地图）</option>` + docs.map((d) =>
      `<option value="${d.id}"${d.id === mf.props?.map_id ? " selected" : ""}>${d.name}</option>`
    ).join("");
    const curScale = Math.round(mf.props?.scale_denominator || scaleFromZoom(mf.props?.zoom || 15, mf.props?.center?.[0] || 32));
    openModal({
      title: `地图框属性 · ${mf.name}`,
      confirmText: "应用",
      bodyHtml: `
        <div class="gw-layout-field"><label>地图框名称</label><input type="text" name="name" value="${mf.name}" maxlength="40"/></div>
        <div class="gw-layout-field"><label>绑定源地图（1:N 独立绑定）</label><select name="map_id">${docOpts}</select></div>
        <div class="gw-layout-field">
          <label>精确比例尺分母 (1 : N)</label>
          <input type="number" name="scale_denominator" value="${curScale}" min="10" max="500000000"/>
          <div class="gw-layout-scale-presets">
            <button type="button" class="gw-layout-scale-chip" data-scale="500">1:500</button>
            <button type="button" class="gw-layout-scale-chip" data-scale="1000">1:1,000</button>
            <button type="button" class="gw-layout-scale-chip" data-scale="2000">1:2,000</button>
            <button type="button" class="gw-layout-scale-chip" data-scale="5000">1:5,000</button>
            <button type="button" class="gw-layout-scale-chip" data-scale="10000">1:10,000</button>
            <button type="button" class="gw-layout-scale-chip" data-scale="50000">1:50,000</button>
          </div>
        </div>
        <label class="gw-layout-check-row"><input type="checkbox" name="scale_locked"${mf.props?.scale_locked ? " checked" : ""}/> 锁定比例尺（激活态仅平移，不随滚轮改变比例尺）</label>
        <div class="gw-layout-row-4">
          <div class="gw-layout-field"><label>X (mm)</label><input type="number" name="x_mm" value="${mf.geometry.x_mm}" step="0.5"/></div>
          <div class="gw-layout-field"><label>Y (mm)</label><input type="number" name="y_mm" value="${mf.geometry.y_mm}" step="0.5"/></div>
          <div class="gw-layout-field"><label>宽 (mm)</label><input type="number" name="width_mm" value="${mf.geometry.width_mm}" min="15" step="0.5"/></div>
          <div class="gw-layout-field"><label>高 (mm)</label><input type="number" name="height_mm" value="${mf.geometry.height_mm}" min="15" step="0.5"/></div>
        </div>
        <div class="gw-layout-row-2">
          <div class="gw-layout-field"><label>边框颜色</label><input type="color" name="border_color" value="${mf.frame_style?.border_color || "#0f172a"}"/></div>
          <div class="gw-layout-field"><label>边框线宽 (mm)</label><input type="number" name="border_width_mm" value="${mf.frame_style?.border_width_mm ?? 0.4}" min="0" max="10" step="0.1"/></div>
        </div>
      `,
      onMount: (root) => {
        root.querySelectorAll("[data-scale]").forEach((btn) => {
          btn.addEventListener("click", () => {
            root.querySelector('[name="scale_denominator"]').value = btn.dataset.scale;
          });
        });
      },
      onConfirm: (root) => {
        const name = root.querySelector('[name="name"]').value.trim() || mf.name;
        const mapId = root.querySelector('[name="map_id"]').value || null;
        const scaleDenom = Math.max(10, Number(root.querySelector('[name="scale_denominator"]').value) || curScale);
        const scaleLocked = root.querySelector('[name="scale_locked"]').checked;
        const geom = {
          x_mm: Number(root.querySelector('[name="x_mm"]').value) || 0,
          y_mm: Number(root.querySelector('[name="y_mm"]').value) || 0,
          width_mm: Math.max(15, Number(root.querySelector('[name="width_mm"]').value) || mf.geometry.width_mm),
          height_mm: Math.max(15, Number(root.querySelector('[name="height_mm"]').value) || mf.geometry.height_mm),
          rotation_deg: mf.geometry.rotation_deg || 0,
        };
        const style = {
          border_color: root.querySelector('[name="border_color"]').value || "#0f172a",
          border_width_mm: Math.max(0, Number(root.querySelector('[name="border_width_mm"]').value) || 0),
          background: mf.frame_style?.background || "#ffffff",
        };
        const prev = clone({ name: mf.name, geometry: mf.geometry, frame_style: mf.frame_style, props: mf.props });
        const nextProps = clone(mf.props || {});
        if (mapId !== nextProps.map_id) {
          nextProps.map_id = mapId;
          nextProps.layer_overrides = {};
          const doc = mapId ? window.GWDocuments?.getDocument?.(mapId) : null;
          if (doc?.center) nextProps.center = [...doc.center];
        }
        nextProps.scale_denominator = scaleDenom;
        nextProps.scale_locked = scaleLocked;
        nextProps.zoom = zoomFromScale(scaleDenom, nextProps.center?.[0] || 32);

        executeCommand(layout, {
          label: "修改地图框属性",
          doFn: () => {
            mf.name = name;
            mf.geometry = clone(geom);
            mf.frame_style = clone(style);
            mf.props = clone(nextProps);
            pushMapFrameHistory(mf, mf.props.center, mf.props.zoom);
          },
          undoFn: () => {
            mf.name = prev.name;
            mf.geometry = clone(prev.geometry);
            mf.frame_style = clone(prev.frame_style);
            mf.props = clone(prev.props);
          },
        });
        window.GWLayerTree?.render?.();
        toast("地图框属性已更新");
      },
    });
  }

  function setMapFrameLayerOverride(mfId, layerId, patch) {
    const layout = getActiveLayout();
    const mf = layout?.elements.find((e) => e.id === mfId && e.type === "mapFrame");
    if (!mf) return false;
    const prev = clone(mf.props?.layer_overrides || {});
    const next = clone(prev);
    next[layerId] = { ...(next[layerId] || {}), ...patch };
    executeCommand(layout, {
      label: "修改地图框图层覆写",
      doFn: () => { mf.props.layer_overrides = clone(next); },
      undoFn: () => { mf.props.layer_overrides = clone(prev); },
    });
    window.GWLayerTree?.render?.();
    return true;
  }

  function resetMapFrameLayerOverrides(mfId) {
    const layout = getActiveLayout();
    const mf = layout?.elements.find((e) => e.id === mfId && e.type === "mapFrame");
    if (!mf) return false;
    const prev = clone(mf.props?.layer_overrides || {});
    if (!Object.keys(prev).length) {
      const entry = mapFrameRenderers.get(mf.id);
      if (entry?.ready) { try { entry.glMap.resize(); } catch (_) {} syncMapFrameLayers(mf, entry, { force: true }); }
      window.GWLayerTree?.render?.();
      toast("已强制刷新地图框图层与视图");
      return true;
    }
    executeCommand(layout, {
      label: "重置地图框图层覆写",
      doFn: () => { mf.props.layer_overrides = {}; },
      undoFn: () => { mf.props.layer_overrides = clone(prev); },
    });
    window.GWLayerTree?.render?.();
    toast("已重置地图框图层覆写，恢复跟随源地图");
    return true;
  }

  function refreshMapFramesForDocument(docId) {
    const layout = getActiveLayout();
    if (!layout) return;
    for (const el of layout.elements) {
      if (el.type === "mapFrame" && (!docId || !el.props?.map_id || el.props?.map_id === docId)) {
        const entry = mapFrameRenderers.get(el.id);
        if (entry?.ready) syncMapFrameLayers(el, entry);
      }
    }
    syncAllMapFramesAndSurrounds();
    emitChange();
  }

  function captureSnapshot() {
    return layouts.map((l, idx) => {
      const pageIds = new Set((l.pages || []).map((p) => p.id));
      const firstPageId = l.pages?.[0]?.id || "pg-1";
      const snap = {
        id: l.id,
        name: String(l.name || "").trim() || `布局 ${idx + 1}`,
        order: idx,
        unit: "mm",
        pages: l.pages.map((p, pIdx) => ({
          id: p.id,
          name: String(p.name || "").trim() || `第 ${pIdx + 1} 页`,
          paper: String(p.paper || "").trim() || "A4",
          orientation: p.orientation === "portrait" ? "portrait" : "landscape",
          width_mm: Math.min(5000, Math.max(1, Number(p.width_mm) || 297)),
          height_mm: Math.min(5000, Math.max(1, Number(p.height_mm) || 210)),
          margin_mm: (Array.isArray(p.margin_mm) && p.margin_mm.length === 4 ? p.margin_mm : [10, 10, 10, 10]).map((v) => Math.min(1000, Math.max(0, Number(v) || 0))),
          background: String(p.background || "").trim() || "#ffffff",
        })),
        elements: (l.elements || []).map((rawEl) => {
          const g = rawEl.geometry || {};
          const elOut = {
            id: rawEl.id,
            type: String(rawEl.type || "").trim() || "text",
            page_id: pageIds.has(rawEl.page_id) ? rawEl.page_id : firstPageId,
            name: String(rawEl.name || "").trim() || String(rawEl.type || "元素"),
            geometry: {
              x_mm: Number.isFinite(Number(g.x_mm)) ? Number(g.x_mm) : 0,
              y_mm: Number.isFinite(Number(g.y_mm)) ? Number(g.y_mm) : 0,
              width_mm: Math.max(0, Number.isFinite(Number(g.width_mm)) ? Number(g.width_mm) : 10),
              height_mm: Math.max(0, Number.isFinite(Number(g.height_mm)) ? Number(g.height_mm) : 10),
              rotation_deg: Number.isFinite(Number(g.rotation_deg)) ? Number(g.rotation_deg) : 0,
            },
            state: rawEl.state && typeof rawEl.state === "object" ? clone(rawEl.state) : {},
            frame_style: rawEl.frame_style && typeof rawEl.frame_style === "object" ? clone(rawEl.frame_style) : {},
            props: rawEl.props && typeof rawEl.props === "object" ? clone(rawEl.props) : {},
          };
          if (rawEl.anchor && typeof rawEl.anchor === "object") {
            elOut.anchor = clone(rawEl.anchor);
          }
          return elOut;
        }),
        aids: clone(l.aids && typeof l.aids === "object" ? l.aids : defaultAids()),
      };
      if (l.series && typeof l.series === "object") {
        snap.series = clone(l.series);
      }
      return snap;
    });
  }

  function restoreSnapshot(savedLayouts, opts = {}) {
    layouts.length = 0;
    activeLayoutId = null;
    const list = Array.isArray(savedLayouts) ? savedLayouts : [];
    for (const item of list) {
      layouts.push(makeRuntimeLayout(item));
    }
    const targetId = opts.activeLayoutId;
    if (targetId && layouts.some((l) => l.id === targetId)) {
      selectLayout(targetId);
    } else {
      deactivate();
      window.GWDocuments?.renderTabs?.();
    }
    emitChange();
  }

  document.addEventListener("click", (ev) => {
    const closeBtn = ev.target.closest("[data-gw-layout-close]");
    if (closeBtn) {
      ev.stopPropagation();
      closeLayout(closeBtn.dataset.gwLayoutClose);
      return;
    }
    const tab = ev.target.closest(".gw-layout-tab[data-gw-layout]");
    if (tab) {
      ev.stopPropagation();
      selectLayout(tab.dataset.gwLayout);
    }
  });

  window.GWLayouts = Object.freeze({
    PX_PER_MM,
    PAPER_PRESETS,
    getLayouts: () => layouts.slice(),
    getActiveLayout,
    getActiveLayoutId: () => activeLayoutId,
    isActive,
    getTool: () => activeTool,
    setTool,
    createLayout,
    openNewLayoutDialog,
    selectLayout,
    deactivate,
    closeLayout,
    addPage,
    openInsertPagesDialog,
    deleteActivePage,
    openPagePropertiesDialog,
    zoomIn,
    zoomOut,
    fitLayout,
    actualSize,
    previousView,
    nextView,
    toggleAid,
    openManageGuidesDialog,
    executeCommand,
    executeCoalescedCommand,
    refreshMapFrameOverlays,
    buildMapFrameLabelsSvg,
    ensureMapFrameLabelData,
    convertMapFrameLabelsToAnnotations,
    syncAnchoredElements,
    buildMapFrameGridSvg,
    undo,
    redo,
    captureSnapshot,
    restoreSnapshot,
    renderCanvas,
    getSelectedElements,
    getSelectedMapFrame,
    selectElements,
    startPlaceMapFrame,
    activateMapFrame,
    deactivateMapFrame,
    useCurrentExtent,
    previousMapExtent,
    nextMapExtent,
    openMapFramePropertiesDialog,
    syncAllMapFramesAndSurrounds,
    scaleFromZoom,
    zoomFromScale,
    glMapJump,
    mapFrameRenderers,
    setMapFrameLayerOverride,
    resetMapFrameLayerOverrides,
    refreshMapFramesForDocument,
    computeDataExtentForMapFrame,
    fitMapFrameToData,
    scaleFromZoom,
    zoomFromScale,
    formatScale,
    uid,
    clone,
    toast,
    paperDims,
    openModal,
    requireActiveLayout,
  });

  // Register live toggle states for Ribbon submenus (辅助排版)
  if (!window.GWCommandStates) {
    const resolvers = [];
    window.GWCommandStates = {
      register(fn) { if (typeof fn === "function") resolvers.push(fn); },
      get(cmd, srcCmd) {
        for (const fn of resolvers) {
          const v = fn(cmd, srcCmd);
          if (typeof v === "boolean") return v;
        }
        return null;
      },
    };
  }
  window.GWCommandStates.register((cmd, srcCmd) => {
    const id = String(srcCmd || cmd || "").replace(/^gis\.ref-cartography\./, "");
    const layout = getActiveLayout();
    if (!layout) return null;
    const map = {
      "g6-a9.item1": Boolean(layout.aids?.rulers),
      "g6-a9.item2": Boolean(layout.aids?.show_grid),
      "g6-a9.item3": Boolean(layout.aids?.show_guides),
      "g6-a9.item4": Boolean(layout.aids?.snap_grid),
      "g6-a9.item5": Boolean(layout.aids?.snap_guides),
      "g6-a9.item6": Boolean(layout.aids?.snap_items),
    };
    return Object.hasOwn(map, id) ? map[id] : null;
  });

  // Live sync MapFrames & Surrounds whenever map layers change in GeoWorkspace
  let _gwRefreshHooked = false;
  let _gwInteractionHooked = false;
  function installMapSyncHook() {
    if (!_gwInteractionHooked && window.GWInteraction && typeof window.GWInteraction.refresh === "function") {
      const origIntRefresh = window.GWInteraction.refresh;
      window.GWInteraction.refresh = function (...args) {
        const res = origIntRefresh.apply(this, args);
        if (isActive()) syncRibbonActiveState();
        return res;
      };
      _gwInteractionHooked = true;
    }
    if (_gwRefreshHooked) return;
    if (window.GeoWorkspace && typeof window.GeoWorkspace.refresh === "function") {
      const origRefresh = window.GeoWorkspace.refresh;
      window.GeoWorkspace.refresh = function (...args) {
        const res = origRefresh.apply(this, args);
        if (isActive()) {
          queueMicrotask(() => syncAllMapFramesAndSurrounds());
        }
        return res;
      };
      _gwRefreshHooked = true;
    }
  }
  installMapSyncHook();
  if (!_gwRefreshHooked) {
    const t = setInterval(() => {
      installMapSyncHook();
      if (_gwRefreshHooked) clearInterval(t);
    }, 300);
    setTimeout(() => clearInterval(t), 15000);
  }
})();
