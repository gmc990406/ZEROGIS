/* ZEROGIS Editor Advanced Panels — 几何编辑 & 移动变换 (11 Tools)
   Reference: ztgeo_desktop (trim, merge, split, replace_geometry, move_to, align, transform)
   Bound per map document via GWRightDock, reusing .gw-efp design tokens. */
(() => {
  "use strict";
  if (window.GWEditorAdvPanels) return;

  const PANEL_IDS = {
    vertices: "editor-vertices",
    reshape: "editor-reshape",
    merge: "editor-merge",
    divide: "editor-divide",
    replace: "editor-replace",
    move: "editor-move",
    moveTo: "editor-move-to",
    align: "editor-align",
    rotate: "editor-rotate",
    scale: "editor-scale",
    transform: "editor-transform"
  };

  const CMD = {
    vertices: "gis.ref-editor.g4-a1",
    reshape: "gis.ref-editor.g4-a2",
    merge: "gis.ref-editor.g4-a3",
    divide: "gis.ref-editor.g4-a4",
    replace: "gis.ref-editor.g4-a5",
    move: "gis.ref-editor.g5-a1",
    moveTo: "gis.ref-editor.g5-a2",
    align: "gis.ref-editor.g5-a3",
    rotate: "gis.ref-editor.g5-a4",
    scale: "gis.ref-editor.g5-a5",
    transform: "gis.ref-editor.g5-a6"
  };

  const ADV_DRAW_TOOL = "editor-adv-draw";
  const g = () => window.GeoWorkspace;
  const st = () => g()?.state;
  const ed = () => window.GWEditor;
  const docId = () => String(window.GWDocuments?.activeId || "default");
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const say = (msg, err = false) => {
    window.GWSystem?.notify?.(msg, err ? "error" : "info") || g()?.toast?.(msg, err);
  };

  const ICO = {
    select: '<svg viewBox="0 0 24 24"><path d="m5 3 14 9-6.5 1.5L10 20Z"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/></svg>',
    draw: '<svg viewBox="0 0 24 24"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    pin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>'
  };

  /* ── Shared Preview Overlay Layer on MapLibre ───────────────────────────── */
  const PART_COLORS = ["#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6"];
  let previewOverlay = null;
  let linkOverlay = null;
  function clearLinkOverlay() {
    if (linkOverlay) {
      try { linkOverlay.remove(); } catch (_) { /* ignore */ }
      linkOverlay = null;
    }
  }
  function clearPreviewOverlay() {
    if (previewOverlay) {
      try { previewOverlay.remove(); } catch (_) { /* ignore */ }
      previewOverlay = null;
    }
  }
  function showPreviewGeometries(geometries, color = "#0ea5e9") {
    clearPreviewOverlay();
    const map = st()?.map;
    if (!map || !geometries?.length) return;
    const fc = {
      type: "FeatureCollection",
      features: geometries.filter(Boolean).map((geom, i) => ({
        type: "Feature",
        id: "adv-prev-" + i,
        properties: {},
        geometry: geom
      }))
    };
    if (!fc.features.length) return;
    previewOverlay = L.geoJSON(fc, { color, fillColor: color, opacity: 0.9, fillOpacity: 0.25, weight: 2.5 });
    previewOverlay._gwEditorOverlay = true;
    previewOverlay.addTo(map);
    previewOverlay.bringToFront?.();
  }
  function showMultiColorPreview(geometries, activeIdx = -1) {
    clearPreviewOverlay();
    const map = st()?.map;
    if (!map || !geometries?.length) return;
    const group = L.featureGroup();
    geometries.filter(Boolean).forEach((geom, i) => {
      const col = PART_COLORS[i % PART_COLORS.length];
      const isAct = i === activeIdx;
      const lyr = L.geoJSON({ type: "Feature", id: "adv-part-" + i, properties: {}, geometry: geom }, {
        color: isAct ? "#ffffff" : col,
        fillColor: col,
        opacity: isAct ? 1 : 0.92,
        fillOpacity: isAct ? 0.48 : 0.26,
        weight: isAct ? 3.5 : 2.2
      });
      lyr._gwEditorOverlay = true;
      group.addLayer(lyr);
    });
    group._gwEditorOverlay = true;
    previewOverlay = group;
    previewOverlay.addTo(map);
  }
  function showTransformLinksOverlay(links, activeIdx = -1) {
    clearLinkOverlay();
    const map = st()?.map;
    if (!map || !links?.length) return;
    const group = L.featureGroup();
    links.forEach((lk, i) => {
      const isAct = i === activeIdx;
      const line = L.geoJSON({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: [lk.src, lk.dst] }
      }, {
        color: isAct ? "#0ea5e9" : "#f59e0b",
        weight: isAct ? 3.5 : 2.4,
        opacity: 0.95,
        dashArray: isAct ? null : "6 4"
      });
      const srcPt = L.circleMarker([lk.src[1], lk.src[0]], { radius: isAct ? 6 : 4.5, color: "#fff", weight: 1.5, fillColor: "#ef4444", fillOpacity: 0.95 });
      const dstPt = L.circleMarker([lk.dst[1], lk.dst[0]], { radius: isAct ? 6 : 4.5, color: "#fff", weight: 1.5, fillColor: "#10b981", fillOpacity: 0.95 });
      group.addLayer(line); group.addLayer(srcPt); group.addLayer(dstPt);
    });
    group._gwEditorOverlay = true;
    linkOverlay = group;
    linkOverlay.addTo(map);
  }

  /* ── Per-Document Panel States ──────────────────────────────────────────── */
  const docStates = new Map();
  function stateFor(id = docId()) {
    const key = String(id || "default");
    let s = docStates.get(key);
    if (!s) {
      s = {
        reshape: { sketchPts: [], resultGeom: null },
        merge: { mode: "existing", preserveFid: null, excludedFids: new Set(), resultGeom: null },
        divide: { mode: "interactive", sketchPts: [], refLayerId: null, previewParts: null, targetLayerId: null, chipScrollLeft: 0, autoApply: false, activePartIdx: -1 },
        replace: { toolMode: "auto", sketchPts: [], dragging: false, activeKey: null, targetLayerId: null, chipScrollLeft: 0, previewGeom: null, autoApply: false },
        move: { dx: "10", dy: "0", crs: "" },
        moveTo: { method: "absolute", p1: "", p2: "", crs: "", targetLayerId: null, chipScrollLeft: 0, excludedFids: new Set(), centroidText: "" },
        align: { inputLayerId: null, refLayerId: null, tolerance: "5", behavior: "prefer_nodes_insert", selectedOnly: true, preview: null },
        rotate: { angle: "15", anchorX: "", anchorY: "", crs: "" },
        scale: { factor: "1.1", anchorX: "", anchorY: "", crs: "" },
        transform: { method: "similarity", links: [], pendingSrc: null, rms: null, residuals: [], preview: null, targetLayerId: null, chipScrollLeft: 0, activeLinkIdx: -1 }
      };
      docStates.set(key, s);
    }
    return s;
  }

  /* ── Helpers for Spatial Editable Layers & Selection ────────────────────── */
  function spatialEditableLayers() {
    return (ed()?.editableLayers?.() || []).filter(l => {
      if (!l || l.kind === "table") return false;
      const info = ed()?.layerInfo?.(l);
      return Boolean(info && info.spatial !== false && info.geometryWritable);
    });
  }

  function editableSelections() {
    return (ed()?.selectedByLayer?.() || []).filter(item => {
      if (!item.layer || item.layer.kind === "table") return false;
      const info = ed()?.layerInfo?.(item.layer);
      return Boolean(item.entry && info && info.spatial !== false && ["clean", "dirty"].includes(item.entry.session?.state));
    });
  }

  function primarySelection() {
    const list = editableSelections();
    if (!list.length) return null;
    const activeId = st()?.active;
    return list.find(x => x.layer.id === activeId) || list[0];
  }

  function geomBoundsOfRows(rows) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    let n = 0;
    const walk = c => {
      if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
        b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]);
        b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
        n++;
      } else if (Array.isArray(c)) c.forEach(walk);
    };
    rows.forEach(r => walk(r.geometry?.coordinates));
    return n ? b : null;
  }

  async function fetchSelectedRows(layer, fids) {
    const res = await ed().requestForLayer(layer, "records", { fids });
    return res?.rows || [];
  }

  async function runGeomOp(operation, payload) {
    return window.GWSystem.api("/api/edit/geometry-op", {
      method: "POST",
      data: { operation, ...payload }
    });
  }

  /* ── Interactive Sketch / Map Pick Engine for Advanced Tools ────────────── */
  let activeDraw = null; // { kind: "reshape"|"divide"|"replace"|"transform-link"|"pick-anchor", docId, panelId, onComplete }

  function rawMap() { return st()?.map?.raw || null; }
  function mapObj() { return st()?.map || null; }

  function registerAdvTool() {
    window.GWInteraction?.registerTool?.(ADV_DRAW_TOOL, {
      label: "高级几何交互",
      mode: "editor",
      onActivate: () => {
        mapObj()?.dragging?.disable?.();
        rawMap()?.dragPan?.disable?.();
        rawMap()?.doubleClickZoom?.disable?.();
      },
      onDeactivate: () => {
        activeDraw = null;
        window.GWLivePreview?.clear?.();
        mapObj()?.dragging?.enable?.();
        rawMap()?.dragPan?.enable?.();
        rawMap()?.doubleClickZoom?.enable?.();
        refreshVisiblePanel();
      }
    });
  }

  function ensureAdvPointer() {
    const container = mapObj()?.getContainer?.();
    if (!container || container.dataset.gwAdvPointer === "1") return;
    container.dataset.gwAdvPointer = "1";

    const getLL = e => {
      if (window.GWSnapper?.resolveEvent) {
        const snapped = window.GWSnapper.resolveEvent(e);
        if (snapped) return snapped;
      }
      const raw = rawMap();
      if (!raw) return null;
      const box = container.getBoundingClientRect();
      const ll = raw.unproject([e.clientX - box.left, e.clientY - box.top]);
      return { lat: ll.lat, lng: ll.lng };
    };
    container.addEventListener("pointerleave", () => {
      if (isLive()) window.GWSnapper?.clearIndicator?.();
    });

    const isLive = () => Boolean(activeDraw && activeDraw.docId === docId() && window.GWInteraction?.activeTool === ADV_DRAW_TOOL);

    container.addEventListener("pointermove", e => {
      if (!isLive()) return;
      const pt = getLL(e);
      if (!pt) return;
      const ds = stateFor();
      if (activeDraw.kind === "reshape") {
        if (ds.reshape.sketchPts.length) window.GWLivePreview?.showPath?.("line", ds.reshape.sketchPts, pt, true);
      } else if (activeDraw.kind === "divide") {
        if (ds.divide.sketchPts.length) window.GWLivePreview?.showPath?.("line", ds.divide.sketchPts, pt, true);
      } else if (activeDraw.kind === "replace") {
        const mode = activeDraw.replaceGeomKind || "polygon";
        if (activeDraw.drawShape === "freehand" && ds.replace.dragging) {
          const prev = ds.replace.sketchPts.at(-1);
          if (!prev || mapObj().latLngToContainerPoint(prev).distanceTo(mapObj().latLngToContainerPoint(pt)) >= 5) {
            ds.replace.sketchPts.push(pt);
          }
          window.GWLivePreview?.showPath?.(mode, ds.replace.sketchPts, null, true);
        } else {
          const pts = buildReplacePreviewPts(activeDraw.drawShape, mode, ds.replace.sketchPts, pt);
          window.GWLivePreview?.showPath?.(mode, pts, activeDraw.drawShape === "multi" ? pt : null, true);
        }
      } else if (activeDraw.kind === "transform-link") {
        if (ds.transform.pendingSrc) {
          window.GWLivePreview?.showPath?.("line", [{ lng: ds.transform.pendingSrc[0], lat: ds.transform.pendingSrc[1] }], pt, true);
        }
      }
    }, true);

    container.addEventListener("pointerdown", e => {
      if (!isLive() || e.button !== 0) return;
      if (activeDraw.kind !== "replace" || activeDraw.drawShape !== "freehand") return;
      const pt = getLL(e);
      if (!pt) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const ds = stateFor();
      ds.replace.dragging = true;
      ds.replace.sketchPts = [pt];
      window.GWLivePreview?.showPath?.(activeDraw.replaceGeomKind || "polygon", ds.replace.sketchPts, null, true);
    }, true);

    container.addEventListener("pointerup", e => {
      if (!isLive() || activeDraw.kind !== "replace" || activeDraw.drawShape !== "freehand") return;
      const ds = stateFor();
      if (!ds.replace.dragging) return;
      e.preventDefault(); e.stopImmediatePropagation();
      ds.replace.dragging = false;
      const minPts = activeDraw.replaceGeomKind === "polygon" ? 3 : 2;
      if (ds.replace.sketchPts.length >= minPts) {
        void activeDraw.onComplete?.();
      } else {
        ds.replace.sketchPts = [];
        window.GWLivePreview?.clear?.();
      }
    }, true);

    container.addEventListener("click", e => {
      if (!isLive() || e.button !== 0) return;
      if (activeDraw.kind === "replace" && activeDraw.drawShape === "freehand") return;
      const pt = getLL(e);
      if (!pt) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const ds = stateFor();

      if (activeDraw.kind === "pick-moveto") {
        ds.moveTo.p1 = pt.lng.toFixed(6);
        ds.moveTo.p2 = pt.lat.toFixed(6);
        stopAdvDraw();
        say(`已拾取目标坐标：(${ds.moveTo.p1}, ${ds.moveTo.p2})`);
        refreshVisiblePanel();
        return;
      }

      if (activeDraw.kind === "pick-anchor") {
        const panelKind = activeDraw.panelId === PANEL_IDS.rotate ? "rotate" : "scale";
        ds[panelKind].anchorX = pt.lng.toFixed(6);
        ds[panelKind].anchorY = pt.lat.toFixed(6);
        window.GWInteraction?.setTool?.("select", { silent: true });
        refreshVisiblePanel();
        return;
      }

      if (activeDraw.kind === "transform-link") {
        if (!ds.transform.pendingSrc) {
          ds.transform.pendingSrc = [pt.lng, pt.lat];
          window.GWLivePreview?.showPath?.("line", [pt], pt, true);
        } else {
          ds.transform.links.push({ src: ds.transform.pendingSrc, dst: [pt.lng, pt.lat] });
          ds.transform.pendingSrc = null;
          window.GWLivePreview?.clear?.();
          void solveTransformPreview();
        }
        refreshVisiblePanel();
        return;
      }

      if (activeDraw.kind === "reshape" || activeDraw.kind === "divide") {
        const arr = ds[activeDraw.kind].sketchPts;
        const prev = arr.at(-1);
        if (prev && mapObj().latLngToContainerPoint(prev).distanceTo(mapObj().latLngToContainerPoint(pt)) < 3) return;
        arr.push(pt);
        window.GWLivePreview?.showPath?.("line", arr, null, true);
        refreshVisiblePanel();
        return;
      }

      if (activeDraw.kind === "replace") {
        const shape = activeDraw.drawShape;
        const mode = activeDraw.replaceGeomKind || "polygon";
        if (mode === "point") {
          ds.replace.sketchPts = [pt];
          void activeDraw.onComplete?.();
          return;
        }
        if (["rect", "circle", "ellipse"].includes(shape)) {
          if (!ds.replace.sketchPts.length) {
            ds.replace.sketchPts = [pt];
          } else {
            ds.replace.sketchPts = [ds.replace.sketchPts[0], pt];
            void activeDraw.onComplete?.();
          }
          refreshVisiblePanel();
          return;
        }
        const prev = ds.replace.sketchPts.at(-1);
        if (prev && mapObj().latLngToContainerPoint(prev).distanceTo(mapObj().latLngToContainerPoint(pt)) < 3) return;
        ds.replace.sketchPts.push(pt);
        window.GWLivePreview?.showPath?.(mode, ds.replace.sketchPts, null, true);
        refreshVisiblePanel();
      }
    }, true);

    container.addEventListener("dblclick", e => {
      if (!isLive()) return;
      if (["reshape", "divide"].includes(activeDraw.kind) || (activeDraw.kind === "replace" && activeDraw.drawShape === "multi")) {
        e.preventDefault(); e.stopImmediatePropagation();
        void activeDraw.onComplete?.();
      }
    }, true);

    container.addEventListener("contextmenu", e => {
      if (!isLive()) return;
      const ds = stateFor();
      if (activeDraw.kind === "transform-link" && ds.transform.pendingSrc) {
        e.preventDefault(); e.stopImmediatePropagation();
        ds.transform.pendingSrc = null;
        window.GWLivePreview?.clear?.();
        refreshVisiblePanel();
        return;
      }
      if (["reshape", "divide", "replace"].includes(activeDraw.kind)) {
        const arr = ds[activeDraw.kind].sketchPts;
        if (arr.length) {
          e.preventDefault(); e.stopImmediatePropagation();
          arr.pop();
          window.GWLivePreview?.clear?.();
          refreshVisiblePanel();
        }
      }
    }, true);
  }

  function buildReplacePreviewPts(shape, geomKind, pts, hover) {
    if (shape === "multi") return pts;
    const p1 = pts[0], p2 = pts[1] || hover;
    if (!p1) return [];
    if (!p2) return [p1];
    const raw = rawMap();
    if (!raw) return [p1, p2];
    const a = raw.project([p1.lng, p1.lat]), b = raw.project([p2.lng, p2.lat]);
    const unp = (x, y) => { const ll = raw.unproject([x, y]); return { lat: ll.lat, lng: ll.lng }; };
    if (shape === "rect") {
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
      const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
      const c = [unp(x1, y1), unp(x2, y1), unp(x2, y2), unp(x1, y2)];
      if (geomKind === "line") c.push(c[0]);
      return c;
    }
    if (shape === "circle") {
      const r = Math.hypot(b.x - a.x, b.y - a.y);
      if (r < 1) return [p1];
      const ring = Array.from({ length: 48 }, (_, i) => {
        const ang = (Math.PI * 2 * i) / 48;
        return unp(a.x + Math.cos(ang) * r, a.y + Math.sin(ang) * r);
      });
      if (geomKind === "line") ring.push(ring[0]);
      return ring;
    }
    if (shape === "ellipse") {
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
      if (rx < 1 || ry < 1) return [p1];
      const ring = Array.from({ length: 48 }, (_, i) => {
        const ang = (Math.PI * 2 * i) / 48;
        return unp(cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry);
      });
      if (geomKind === "line") ring.push(ring[0]);
      return ring;
    }
    return pts;
  }

  function startAdvDraw(cfg) {
    registerAdvTool();
    ensureAdvPointer();
    activeDraw = { ...cfg, docId: docId() };
    const mapEl = document.getElementById("map");
    if (mapEl) mapEl.dataset.gwAdvKind = cfg.kind || "";
    window.GWLivePreview?.clear?.();
    window.GWInteraction?.setTool?.(ADV_DRAW_TOOL, { silent: true });
    refreshVisiblePanel();
  }

  function stopAdvDraw() {
    activeDraw = null;
    const mapEl = document.getElementById("map");
    if (mapEl) delete mapEl.dataset.gwAdvKind;
    window.GWLivePreview?.clear?.();
    window.GWSnapper?.clearIndicator?.();
    if (window.GWInteraction?.activeTool === ADV_DRAW_TOOL) {
      window.GWInteraction.setTool("select", { silent: true });
    }
  }

  /* ── Shared Panel Shell & Selection Card Markup ─────────────────────────── */
  function wrapPanel(id, title, pill, bodyHtml, footHtml = "", isLive = false, fixedBody = false) {
    return `
      <div class="gw-efp" data-efp-kind="${esc(id)}">
        <div class="gw-efp-head">
          <span class="gw-efp-accent"></span>
          <span class="gw-efp-title">${esc(title)}</span>
          <span class="gw-efp-pill ${isLive ? "is-live" : ""}">${esc(pill)}</span>
          <div class="gw-efp-head-right">
            <button type="button" class="gw-efp-icon-btn" data-adv-refresh data-gw-tip-desc="刷新状态">${ICO.refresh}</button>
          </div>
        </div>
        <div class="gw-efp-body ${fixedBody ? "is-fixed-layout" : ""}">${bodyHtml}</div>
        ${footHtml}
      </div>`;
  }

  function emptyEditingHtml(desc) {
    return `
      <div class="gw-efp-empty">
        <div class="gw-efp-empty-ico">${ICO.draw}</div>
        <div class="gw-efp-empty-title">尚未开启编辑会话</div>
        <div class="gw-efp-empty-desc">${esc(desc)}</div>
        <button type="button" class="gw-efp-btn primary sm" data-adv-start-edit>立即开启编辑</button>
      </div>`;
  }

  function selectionCardHtml(sel, emptyMsg = "请在地图中选择目标可编辑要素。") {
    const list = editableSelections();
    const total = list.reduce((a, x) => a + x.fids.length, 0);
    return `
      <div class="gw-efp-sel-card">
        <div class="gw-efp-sel-top">
          <span class="gw-efp-sel-title">当前目标选集（${total}）</span>
          <div style="display:flex;gap:4px">
            <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
            <button type="button" class="gw-efp-btn sm" data-adv-clear ${total ? "" : "disabled"}>清除</button>
          </div>
        </div>
        ${sel
          ? `<div class="gw-efp-sel-chips">
              ${list.slice(0, 5).map(item => `
                <span class="gw-efp-sel-chip">
                  <span class="gw-efp-sel-chip-dot" style="background:${esc(item.layer.color || "#197cae")}"></span>
                  <span>${esc(item.layer.name)}</span>
                  <span>${item.fids.length}</span>
                </span>`).join("")}
            </div>`
          : `<div class="gw-efp-sel-hint">${esc(emptyMsg)}</div>`}
      </div>`;
  }

  function bindCommonActions(host, panelId) {
    host.querySelector("[data-adv-refresh]")?.addEventListener("click", () => renderPanelById(panelId));
    host.querySelector("[data-adv-start-edit]")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g1-a1");
    });
    host.querySelector("[data-adv-select]")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g2-a1");
    });
    host.querySelector("[data-adv-clear]")?.addEventListener("click", () => {
      clearPreviewOverlay();
      void ed()?.handle?.("gis.ref-editor.g2-a3");
    });
  }

  /* ── 1. 编辑折点 (editor-vertices) — Two-Zone Virtualized 3-Way Linked ──── */
  const vtxPanelStates = new Map();
  let vtxFlashOverlay = null;
  let vtxFlashTimer = 0;

  function clearVertexFlash() {
    if (vtxFlashTimer) { clearInterval(vtxFlashTimer); vtxFlashTimer = 0; }
    if (vtxFlashOverlay) {
      try { vtxFlashOverlay.remove(); } catch (_) { /* ignore */ }
      vtxFlashOverlay = null;
    }
  }

  function flashVertexPoint(lng, lat) {
    clearVertexFlash();
    const map = mapObj();
    if (!map || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
    let pulse = 0;
    const fc = {
      type: "FeatureCollection",
      features: [{ type: "Feature", id: "vtx-flash", properties: {}, geometry: { type: "Point", coordinates: [lng, lat] } }]
    };
    const paint = on => {
      if (vtxFlashOverlay) { try { vtxFlashOverlay.remove(); } catch (_) { /* ignore */ } vtxFlashOverlay = null; }
      if (!on) return;
      vtxFlashOverlay = L.geoJSON(fc, { color: "#06b6d4", fillColor: "#22d3ee", radius: 10, opacity: 1, fillOpacity: 0.55, weight: 3 });
      vtxFlashOverlay._gwEditorOverlay = true;
      vtxFlashOverlay.addTo(map);
      vtxFlashOverlay.bringToFront?.();
    };
    paint(true);
    vtxFlashTimer = setInterval(() => {
      pulse++;
      if (pulse >= 6) { clearVertexFlash(); return; }
      paint(pulse % 2 === 0);
    }, 170);
  }

  function vtxStateFor(id = docId()) {
    const key = String(id || "default");
    let vs = vtxPanelStates.get(key);
    if (!vs) {
      vs = {
        filterLayerId: "all",
        searchQuery: "",
        activeKey: null,       // `${layer.id}|${fid}`
        activeLayer: null,
        activeFid: null,
        activeVertexIdx: -1,
        vertices: [],          // [{ idx, lng, lat, part }]
        loading: false,
        splitRatio: 0.42,
        chipScrollLeft: 0,
        listScrollTop: 0,
        vtxScrollTop: 0,
        fetchSeq: 0
      };
      vtxPanelStates.set(key, vs);
    }
    return vs;
  }

  function extractAllVertices(dispGeom, srcGeom = null) {
    const out = [];
    if (!dispGeom || !dispGeom.coordinates) return out;
    const flatCoords = geom => {
      const list = [];
      if (!geom || !geom.coordinates) return list;
      const pushRing = (ring, partLabel, dropClosing = false) => {
        if (!Array.isArray(ring) || !ring.length) return;
        let len = ring.length;
        if (dropClosing && len > 1) {
          const a = ring[0], b = ring[len - 1];
          if (a[0] === b[0] && a[1] === b[1]) len--;
        }
        for (let i = 0; i < len; i++) {
          const c = ring[i];
          if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
            list.push({ x: c[0], y: c[1], part: partLabel });
          }
        }
      };
      const t = geom.type;
      if (t === "Point") list.push({ x: geom.coordinates[0], y: geom.coordinates[1], part: "" });
      else if (t === "MultiPoint") geom.coordinates.forEach((c, i) => list.push({ x: c[0], y: c[1], part: `P${i + 1}` }));
      else if (t === "LineString") pushRing(geom.coordinates, "", false);
      else if (t === "MultiLineString") geom.coordinates.forEach((line, i) => pushRing(line, `L${i + 1}`, false));
      else if (t === "Polygon") geom.coordinates.forEach((ring, ri) => pushRing(ring, ri === 0 ? "" : `H${ri}`, true));
      else if (t === "MultiPolygon") geom.coordinates.forEach((poly, pi) => poly.forEach((ring, ri) => pushRing(ring, ri === 0 ? `P${pi + 1}` : `P${pi + 1}.H${ri}`, true)));
      return list;
    };
    const dispList = flatCoords(dispGeom);
    const srcList = srcGeom ? flatCoords(srcGeom) : [];
    for (let i = 0; i < dispList.length; i++) {
      const d = dispList[i];
      const s = srcList[i] || d;
      out.push({ idx: i + 1, lng: d.x, lat: d.y, x: s.x, y: s.y, part: d.part });
    }
    return out;
  }

  function smoothFlyToGeometry(geom, { vertexCount = 0 } = {}) {
    const raw = rawMap();
    if (!raw || !geom) return false;
    const b = geomBoundsOfRows([{ geometry: geom }]);
    if (!b) return false;
    if (Math.abs(b[2] - b[0]) < 1e-7 && Math.abs(b[3] - b[1]) < 1e-7) {
      raw.easeTo({ center: [b[0], b[1]], zoom: Math.max(raw.getZoom(), 17), duration: 550 });
      return true;
    }
    // Preserve user's zoomed-in viewport when it already intersects the feature
    // (especially for high-vertex polygons > 800 vertices so fitBounds never yanks them out and triggers node-window throttling).
    try {
      const vb = raw.getBounds?.();
      if (vb) {
        const vw = vb.getWest(), vs = vb.getSouth(), ve = vb.getEast(), vn = vb.getNorth();
        const intersects = !(b[2] < vw || b[0] > ve || b[3] < vs || b[1] > vn);
        const featSpanLng = b[2] - b[0];
        const featSpanLat = b[3] - b[1];
        const viewSpanLng = Math.max(1e-9, ve - vw);
        const viewSpanLat = Math.max(1e-9, vn - vs);
        const userCloserThanFeature = featSpanLng > viewSpanLng * 0.9 || featSpanLat > viewSpanLat * 0.9;
        if (intersects && (vertexCount > 800 || userCloserThanFeature)) {
          return false;
        }
      }
    } catch (_) {}
    raw.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 64, maxZoom: 18, duration: 550 });
    return true;
  }

  async function activateVertexFeature(layer, fid, { fly = true, pick = true } = {}) {
    const vs = vtxStateFor();
    const key = `${layer.id}|${fid}`;
    vs.activeKey = key;
    vs.activeLayer = layer;
    vs.activeFid = String(fid);
    vs.activeVertexIdx = -1;
    vs.vtxScrollTop = 0;
    vs.loading = true;
    const seq = ++vs.fetchSeq;
    renderVerticesBottomOnly();

    try {
      const rows = await fetchSelectedRows(layer, [String(fid)]);
      if (vs.fetchSeq !== seq) return;
      const r = rows[0];
      const dispGeom = r?.displayGeometry || r?.geometry || null;
      const srcGeom = r?.geometry || dispGeom;
      const unit = ed()?.layerInfo?.(layer)?.linearUnit || "";
      vs.coordUnit = unit && !/deg/i.test(unit) ? unit : "";
      vs.vertices = extractAllVertices(dispGeom, srcGeom);
      vs.loading = false;
      renderVerticesBottomOnly();

      let didFly = false;
      if (fly && dispGeom) {
        didFly = smoothFlyToGeometry(dispGeom, { vertexCount: vs.vertices.length });
      }
      if (pick) {
        ed()?.setActiveLayer?.(layer);
        void ed()?.nodePick?.(layer, String(fid));
        if (didFly) {
          setTimeout(() => {
            if (vs.activeKey === key && window.GWInteraction?.activeTool === "editor-vertices") {
              void ed()?.nodePick?.(layer, String(fid));
            }
          }, 620);
        }
      }
    } catch (err) {
      if (vs.fetchSeq !== seq) return;
      vs.loading = false;
      vs.vertices = [];
      renderVerticesBottomOnly();
      say(err?.message || "读取要素折点失败", true);
    }
  }

  function renderVerticesBottomOnly() {
    const host = $("inspector-body");
    const bottom = host?.querySelector("[data-vtx-bottom]");
    if (!bottom) return;
    const vs = vtxStateFor();

    const flat = collectEditableSelectionFlat();
    const curIdx = flat.findIndex(x => x.key === vs.activeKey);
    const activeItem = curIdx >= 0 ? flat[curIdx] : null;

    if (!activeItem) {
      bottom.innerHTML = `
        <div class="gw-efp-card-head">
          <span class="gw-efp-opt-label">折点坐标</span>
          <div class="gw-eattr-nav" style="margin-left:auto;display:flex;gap:3px">
            <button type="button" data-vtx-prev disabled data-gw-tip-desc="上一个选中要素">‹</button>
            <button type="button" data-vtx-next disabled data-gw-tip-desc="下一个选中要素">›</button>
          </div>
        </div>
        <div class="gw-efp-pane-scroll" data-vtx-vlist></div>`;
      return;
    }

    const totalVtx = vs.vertices.length;
    const unitTag = vs.coordUnit ? ` (${vs.coordUnit})` : "";
    const decimals = vs.coordUnit ? 4 : 6;
    const fmt = v => Number.isFinite(v) ? Number(v.toFixed(decimals)).toString() : "—";

    bottom.innerHTML = `
      <div class="gw-efp-card-head">
        <span class="gw-eattr-chip-dot" style="background:${esc(activeItem.layer.color || "#197cae")}"></span>
        <span class="gw-efp-opt-label" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">FID ${esc(activeItem.fid)} · ${esc(activeItem.layer.name)}</span>
        <span class="gw-efp-geom-tag" style="margin-left:auto;flex:none">${vs.loading ? "加载中..." : `${totalVtx} 折点`}</span>
        <div class="gw-eattr-nav" style="display:flex;gap:3px;flex:none">
          <button type="button" data-vtx-prev ${curIdx <= 0 ? "disabled" : ""} data-gw-tip-desc="上一个选中要素">‹</button>
          <button type="button" data-vtx-next ${curIdx >= flat.length - 1 ? "disabled" : ""} data-gw-tip-desc="下一个选中要素">›</button>
        </div>
      </div>
      <div class="gw-eattr-detail-body" data-vtx-vlist style="flex:1;min-height:0;overflow:auto;margin:0 -10px -9px;border-radius:0 0 8px 8px">
        ${vs.loading
          ? '<div style="padding:14px;text-align:center;font-size:11.5px;color:var(--gw-subtext,#8ea4b8)">正在读取折点坐标...</div>'
          : totalVtx === 0
            ? ""
            : `<table class="gw-eattr-table gw-eattr-table-geom">
                <thead><tr><th>#</th><th>X${esc(unitTag)}</th><th>Y${esc(unitTag)}</th></tr></thead>
                <tbody data-vtx-tbody></tbody>
              </table>`}
      </div>`;

    bottom.querySelector("[data-vtx-prev]")?.addEventListener("click", () => {
      if (curIdx > 0) {
        const prev = flat[curIdx - 1];
        void activateVertexFeature(prev.layer, prev.fid, { fly: true, pick: true });
        renderVerticesTopSelection();
      }
    });
    bottom.querySelector("[data-vtx-next]")?.addEventListener("click", () => {
      if (curIdx >= 0 && curIdx < flat.length - 1) {
        const next = flat[curIdx + 1];
        void activateVertexFeature(next.layer, next.fid, { fly: true, pick: true });
        renderVerticesTopSelection();
      }
    });

    const vlist = bottom.querySelector("[data-vtx-vlist]");
    const tbody = bottom.querySelector("[data-vtx-tbody]");
    if (vlist && tbody && totalVtx > 0) {
      const ROW_H = 29;
      const paintSlice = () => {
        const stTop = vlist.scrollTop;
        vs.vtxScrollTop = stTop;
        const viewH = vlist.clientHeight || 260;
        const start = Math.max(0, Math.floor(stTop / ROW_H) - 8);
        const end = Math.min(totalVtx, Math.ceil((stTop + viewH) / ROW_H) + 8);
        const padTop = start * ROW_H;
        const padBot = Math.max(0, (totalVtx - end) * ROW_H);
        let html = padTop > 0 ? `<tr aria-hidden="true" style="height:${padTop}px;pointer-events:none"><td colspan="3" style="padding:0;border:0;background:transparent"></td></tr>` : "";
        for (let i = start; i < end; i++) {
          const v = vs.vertices[i];
          const active = i === vs.activeVertexIdx;
          html += `<tr class="${active ? "selected" : ""}" data-vtx-row="${i}" style="height:${ROW_H}px">
            <td>${v.idx}${v.part ? "·" + esc(v.part) : ""}</td>
            <td>${esc(fmt(v.x))}</td>
            <td>${esc(fmt(v.y))}</td>
          </tr>`;
        }
        if (padBot > 0) html += `<tr aria-hidden="true" style="height:${padBot}px;pointer-events:none"><td colspan="3" style="padding:0;border:0;background:transparent"></td></tr>`;
        tbody.innerHTML = html;
      };
      vlist.scrollTop = vs.vtxScrollTop;
      paintSlice();
      vlist.addEventListener("scroll", paintSlice, { passive: true });
      tbody.addEventListener("click", e => {
        const row = e.target.closest("tr[data-vtx-row]");
        if (!row) return;
        const idx = Number(row.dataset.vtxRow);
        const v = vs.vertices[idx];
        if (!v) return;
        vs.activeVertexIdx = idx;
        paintSlice();
        const raw = rawMap();
        if (raw) {
          const b = raw.getBounds();
          if (v.lng < b.getWest() || v.lng > b.getEast() || v.lat < b.getSouth() || v.lat > b.getNorth()) {
            raw.easeTo({ center: [v.lng, v.lat], duration: 420 });
          }
        }
        flashVertexPoint(v.lng, v.lat);
      });
      tbody.addEventListener("dblclick", e => {
        const row = e.target.closest("tr[data-vtx-row]");
        if (!row) return;
        const idx = Number(row.dataset.vtxRow);
        const v = vs.vertices[idx];
        if (!v) return;
        vs.activeVertexIdx = idx;
        paintSlice();
        const raw = rawMap();
        if (raw) raw.easeTo({ center: [v.lng, v.lat], zoom: Math.max(raw.getZoom(), 17), duration: 480 });
        flashVertexPoint(v.lng, v.lat);
      });
    }
  }

  function collectEditableSelectionFlat() {
    const groups = editableSelections();
    const vs = vtxStateFor();
    const q = (vs.searchQuery || "").trim().toLowerCase();
    const out = [];
    for (const gItem of groups) {
      if (vs.filterLayerId !== "all" && gItem.layer.id !== vs.filterLayerId) continue;
      for (const fid of gItem.fids) {
        const sfid = String(fid);
        if (q && !sfid.toLowerCase().includes(q) && !String(gItem.layer.name || "").toLowerCase().includes(q)) continue;
        out.push({ key: `${gItem.layer.id}|${sfid}`, layer: gItem.layer, fid: sfid });
      }
    }
    return out;
  }

  function renderVerticesTopSelection() {
    const host = $("inspector-body");
    const root = host?.querySelector('.gw-eattr[data-vtx-panel="1"]');
    if (!root) return;
    const vs = vtxStateFor();
    root.querySelectorAll("[data-vtx-feat]").forEach(el => {
      el.classList.toggle("active", el.dataset.vtxFeat === vs.activeKey);
    });
  }

  function renderVerticesPanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    if (!isEditing) {
      host.innerHTML = wrapPanel(PANEL_IDS.vertices, "编辑折点", "未编辑", emptyEditingHtml("开启编辑并选中要素后，可在此逐一查看并拖拽编辑要素折点。"));
      bindCommonActions(host, PANEL_IDS.vertices);
      return;
    }

    const groups = editableSelections();
    const totalAll = groups.reduce((a, x) => a + x.fids.length, 0);
    const vs = vtxStateFor();
    if (vs.filterLayerId !== "all" && !groups.some(g0 => g0.layer.id === vs.filterLayerId)) {
      vs.filterLayerId = "all";
    }
    const flat = collectEditableSelectionFlat();

    // Sync activeKey if current active is no longer in selection
    if (vs.activeKey && !flat.some(x => x.key === vs.activeKey)) {
      vs.activeKey = null;
      vs.activeLayer = null;
      vs.activeFid = null;
      vs.vertices = [];
    }
    if (!vs.activeKey && flat.length) {
      const first = flat[0];
      void activateVertexFeature(first.layer, first.fid, { fly: flat.length === 1, pick: true });
    }

    const prevChips = host.querySelector("[data-vtx-chips]");
    if (prevChips) vs.chipScrollLeft = prevChips.scrollLeft;
    const prevList = host.querySelector("[data-vtx-flist]");
    if (prevList) vs.listScrollTop = prevList.scrollTop;

    const chipsHtml = groups.length > 1
      ? `<div class="gw-eattr-chips" data-vtx-chips style="flex:none;padding:2px 0 4px">
          <button type="button" class="gw-eattr-chip ${vs.filterLayerId === "all" ? "active" : ""}" data-vtx-chip="all"><span>全部</span><span class="gw-eattr-chip-cnt">${totalAll.toLocaleString()}</span></button>
          ${groups.map(gr => `
            <button type="button" class="gw-eattr-chip ${vs.filterLayerId === gr.layer.id ? "active" : ""}" data-vtx-chip="${esc(gr.layer.id)}">
              <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
              <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
              <span class="gw-eattr-chip-cnt">${gr.fids.length.toLocaleString()}</span>
            </button>`).join("")}
        </div>`
      : "";

    const body = `
      <div class="gw-efp-sel-card gw-efp-pane is-grow" data-vtx-panel="1">
        <div class="gw-efp-card-head">
          <span class="gw-efp-sel-title">待编辑要素（${totalAll.toLocaleString()}）</span>
          <div style="margin-left:auto;display:flex;gap:4px">
            <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
            <button type="button" class="gw-efp-btn sm" data-adv-clear ${totalAll ? "" : "disabled"}>清除</button>
          </div>
        </div>
        ${totalAll > 5 ? `
          <div class="gw-eattr-search-wrap" style="flex:none">
            <span class="gw-eattr-search-ico"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg></span>
            <input type="text" class="gw-eattr-search" data-vtx-search placeholder="搜索已选要素 FID..." value="${esc(vs.searchQuery)}">
            <button type="button" class="gw-eattr-search-clear" data-vtx-search-clear ${vs.searchQuery ? "" : "hidden"}>×</button>
          </div>` : ""}
        ${chipsHtml}
        <div class="gw-efp-pane-scroll" data-vtx-flist style="position:relative">
          ${flat.length === 0
            ? ""
            : '<div class="gw-eattr-vspacer" data-vtx-fspacer><div class="gw-eattr-vslice" data-vtx-fslice style="display:flex;flex-direction:column;gap:4px"></div></div>'}
        </div>
      </div>
      <div class="gw-efp-opt-card gw-efp-pane is-grow" data-vtx-bottom></div>`;

    const isLive = Boolean(vs.activeKey && window.GWInteraction?.activeTool === "editor-vertices");
    const foot = `
      <div class="gw-efp-foot">
        <div class="gw-efp-status">
          <span class="gw-efp-status-dot ${isLive ? "is-live" : ""}"></span>
          <span>单击折点闪烁 · 双击缩放定位 · 拖动地图蓝点实时同步</span>
        </div>
      </div>`;

    host.innerHTML = wrapPanel(PANEL_IDS.vertices, "编辑折点", isLive ? "交互中" : (totalAll ? `已选 ${totalAll}` : "就绪"), body, foot, isLive, isEditing);
    bindCommonActions(host, PANEL_IDS.vertices);

    const chipsEl = host.querySelector("[data-vtx-chips]");
    if (chipsEl) chipsEl.scrollLeft = vs.chipScrollLeft;
    chipsEl?.addEventListener("click", e => {
      const chip = e.target.closest("[data-vtx-chip]");
      if (!chip) return;
      vs.chipScrollLeft = chipsEl.scrollLeft;
      vs.filterLayerId = chip.dataset.vtxChip;
      vs.listScrollTop = 0;
      renderVerticesPanel();
    });

    const searchEl = host.querySelector("[data-vtx-search]");
    searchEl?.addEventListener("input", () => {
      vs.searchQuery = searchEl.value;
      vs.listScrollTop = 0;
      renderVerticesPanel();
      const next = host.querySelector("[data-vtx-search]");
      if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
    });
    host.querySelector("[data-vtx-search-clear]")?.addEventListener("click", () => {
      vs.searchQuery = "";
      renderVerticesPanel();
    });

    // Virtualized top feature list
    const flist = host.querySelector("[data-vtx-flist]");
    const fspacer = host.querySelector("[data-vtx-fspacer]");
    const fslice = host.querySelector("[data-vtx-fslice]");
    if (flist && fspacer && fslice && flat.length) {
      const ITEM_H = 38;
      fspacer.style.height = (flat.length * ITEM_H) + "px";
      const paintFeatures = () => {
        const stTop = flist.scrollTop;
        vs.listScrollTop = stTop;
        const viewH = flist.clientHeight || 200;
        const start = Math.max(0, Math.floor(stTop / ITEM_H) - 5);
        const end = Math.min(flat.length, Math.ceil((stTop + viewH) / ITEM_H) + 5);
        fslice.style.transform = `translateY(${start * ITEM_H}px)`;
        let html = "";
        for (let i = start; i < end; i++) {
          const item = flat[i];
          const active = item.key === vs.activeKey;
          html += `<div class="gw-efp-layer-item ${active ? "active" : ""}" data-vtx-feat="${esc(item.key)}" data-vtx-fidx="${i}" style="height:34px;box-sizing:border-box">
            <span class="gw-efp-layer-dot" style="background:${esc(item.layer.color || "#197cae")}"></span>
            <span class="gw-efp-layer-name">FID ${esc(item.fid)} · ${esc(item.layer.name)}</span>
            ${active ? '<span class="gw-efp-geom-tag">编辑中</span>' : ""}
          </div>`;
        }
        fslice.innerHTML = html;
      };
      flist.scrollTop = vs.listScrollTop;
      paintFeatures();
      flist.addEventListener("scroll", paintFeatures, { passive: true });
      fslice.addEventListener("click", e => {
        const btn = e.target.closest("[data-vtx-fidx]");
        if (!btn) return;
        const item = flat[Number(btn.dataset.vtxFidx)];
        if (!item) return;
        void activateVertexFeature(item.layer, item.fid, { fly: true, pick: true });
        paintFeatures();
      });
    }

    // Draggable splitter
    const splitter = host.querySelector("[data-vtx-splitter]");
    const topEl = host.querySelector("[data-vtx-top]");
    const rootEl = host.querySelector('.gw-eattr[data-vtx-panel="1"]');
    splitter?.addEventListener("pointerdown", e => {
      e.preventDefault();
      splitter.setPointerCapture?.(e.pointerId);
      const rect = rootEl.getBoundingClientRect();
      const onMove = ev => {
        const ratio = Math.max(0.22, Math.min(0.75, (ev.clientY - rect.top) / Math.max(1, rect.height)));
        vs.splitRatio = ratio;
        topEl.style.height = Math.round(ratio * 100) + "%";
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    renderVerticesBottomOnly();
  }

  function onVertexTargetChanged(layer, fid) {
    if (!layer || fid == null) return;
    const vs = vtxStateFor();
    const key = `${layer.id}|${fid}`;
    if (vs.activeKey === key && vs.vertices.length) return;
    if (window.GWRightDock?.isPanelVisible?.(PANEL_IDS.vertices)) {
      void activateVertexFeature(layer, String(fid), { fly: false, pick: false });
      renderVerticesTopSelection();
    }
  }

  function onVertexEdited(layer, fid) {
    if (!layer || fid == null) return;
    const vs = vtxStateFor();
    if (vs.activeKey === `${layer.id}|${fid}` && window.GWRightDock?.isPanelVisible?.(PANEL_IDS.vertices)) {
      void activateVertexFeature(layer, String(fid), { fly: false, pick: false });
    }
  }

  /* ── 2. 修整要素 (editor-reshape) — Two-Zone + Visual Candidate Switcher ── */
  let reshapeDiscardOverlay = null;
  function clearReshapeDiscardOverlay() {
    if (reshapeDiscardOverlay) {
      try { reshapeDiscardOverlay.remove(); } catch (_) { /* ignore */ }
      reshapeDiscardOverlay = null;
    }
  }

  function showReshapeCandidatesPreview(candidates, activeIdx) {
    clearPreviewOverlay();
    clearReshapeDiscardOverlay();
    const map = mapObj();
    if (!map || !candidates?.length) return;
    // Defer to next animation frame and use simplified previewGeometry to prevent main-thread stalls on dense polygons
    requestAnimationFrame(() => {
      const m = mapObj();
      if (!m) return;
      const kept = candidates[activeIdx]?.previewGeometry || candidates[activeIdx]?.geometry;
      const discarded = candidates
        .filter((_, i) => i !== activeIdx)
        .map(c => c.previewGeometry || c.geometry)
        .filter(Boolean);
      if (discarded.length) {
        reshapeDiscardOverlay = L.geoJSON(
          {
            type: "FeatureCollection",
            features: discarded.map((g0, i) => ({ type: "Feature", id: "rsh-disc-" + i, properties: {}, geometry: g0 }))
          },
          { color: "#ef4444", fillColor: "#ef4444", opacity: 0.78, fillOpacity: 0.14, weight: 2 }
        );
        reshapeDiscardOverlay._gwEditorOverlay = true;
        reshapeDiscardOverlay.addTo(m);
      }
      if (kept) showPreviewGeometries([kept], "#10b981");
    });
  }

  function sketchLengthMeters(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = wgsTo3857(pts[i - 1].lng, pts[i - 1].lat);
      const b = wgsTo3857(pts[i].lng, pts[i].lat);
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return total;
  }

  function renderReshapePanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const ds = stateFor();
    const rs = ds.reshape;
    if (rs.candidates === undefined) rs.candidates = [];
    if (rs.activeCandIdx === undefined) rs.activeCandIdx = 0;
    if (rs.singleIntersection === undefined) rs.singleIntersection = false;
    if (rs.autoApply === undefined) rs.autoApply = false;
    if (rs.activeKey === undefined) rs.activeKey = null;

    // Collect only line & polygon editable selected features
    const linePolyGroups = editableSelections().filter(gr => gr.layer.kind === "line" || gr.layer.kind === "polygon");
    const flatTargets = [];
    for (const gr of linePolyGroups) {
      for (const fid of gr.fids) {
        flatTargets.push({ key: `${gr.layer.id}|${fid}`, layer: gr.layer, fid: String(fid) });
      }
    }
    if (rs.activeKey && !flatTargets.some(x => x.key === rs.activeKey)) {
      rs.activeKey = null;
      rs.candidates = [];
      rs.resultGeom = null;
      clearPreviewOverlay();
      clearReshapeDiscardOverlay();
    }
    if (!rs.activeKey && flatTargets.length) {
      rs.activeKey = flatTargets[0].key;
    }
    const targetItem = flatTargets.find(x => x.key === rs.activeKey) || null;
    const isLive = activeDraw?.kind === "reshape" && window.GWInteraction?.activeTool === ADV_DRAW_TOOL;
    const skLen = sketchLengthMeters(rs.sketchPts);

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可对选中的线或面要素绘制修整线进行裁边或外扩。");
    } else {
      const targetListHtml = flatTargets.length
        ? `<div class="gw-efp-pane-scroll">
            ${flatTargets.slice(0, 120).map(item => {
              const active = item.key === rs.activeKey;
              return `
                <div class="gw-efp-layer-item ${active ? "active" : ""}" data-rsh-target="${esc(item.key)}" data-gw-tip-desc="单击平滑定位并设为修整目标">
                  <span class="gw-efp-layer-dot" style="background:${esc(item.layer.color || "#197cae")}"></span>
                  <span class="gw-efp-layer-name">FID ${esc(item.fid)} · ${esc(item.layer.name)}</span>
                  <span class="gw-efp-geom-tag">${item.layer.kind === "line" ? "线" : "面"}</span>
                </div>`;
            }).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      const candBodyHtml = rs.candidates.length
        ? `<div class="gw-efp-pane-scroll">
            ${rs.candidates.map((c, idx) => `
              <button type="button" class="gw-efp-mod-item ${idx === rs.activeCandIdx ? "active" : ""}" data-rsh-cand="${idx}" style="padding:7px 9px;flex:none">
                <span class="gw-efp-layer-dot" style="background:${idx === rs.activeCandIdx ? "#10b981" : "#ef4444"}"></span>
                <span class="gw-efp-tool-meta">
                  <span class="gw-efp-tool-name">${esc(c.label)}</span>
                  <span class="gw-efp-tool-sub">${c.unit === "m²" ? "面积" : "长度"}：${Number(c.metric).toLocaleString()} ${esc(c.unit)}</span>
                </span>
                ${idx === rs.activeCandIdx ? '<span class="gw-efp-mod-badge is-ready">当前保留</span>' : ""}
              </button>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">待修整目标（${flatTargets.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${flatTargets.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${targetListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">选择保留侧</span>
            <span class="gw-efp-geom-tag" style="margin-left:auto">${rs.candidates.length ? `${rs.candidates.length} 个候选` : "等待画线"}</span>
          </div>
          ${candBodyHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-auto">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">修整草绘线</span>
            <span class="gw-efp-geom-tag" style="margin-left:auto">${rs.sketchPts.length} 点${skLen > 0 ? ` · ${skLen.toFixed(1)} m` : ""}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:5px;font-size:11.5px">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
              <input type="checkbox" data-rsh-opt="singleIntersection" ${rs.singleIntersection ? "checked" : ""}>
              <span>单交点修整（线要素按交点直接截断）</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
              <input type="checkbox" data-rsh-opt="autoApply" ${rs.autoApply ? "checked" : ""}>
              <span>双击画完自动应用（跳过候选确认）</span>
            </label>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn ${isLive ? "primary" : ""}" data-adv-reshape-draw ${targetItem ? "" : "disabled"}>${isLive ? "绘制中（双击完成）" : "开始画修整线"}</button>
            ${isLive ? `<button type="button" class="gw-efp-btn sm" data-rsh-undo ${rs.sketchPts.length ? "" : "disabled"}>撤销一点</button>` : ""}
            <button type="button" class="gw-efp-btn sm" data-adv-reshape-clear>重置</button>
          </div>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${isLive || rs.candidates.length ? "is-live" : ""}"></span>
            <span>${rs.candidates.length ? "可点击上方候选卡片切换保留侧，确认后写入草稿（支持撤销）。" : (isLive ? "跨过目标要素边界画折线，双击完成，右键撤销一点。" : "单击上方目标定位后，点击“开始画修整线”在地图上绘制。")}</span>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn primary" data-adv-reshape-apply ${rs.candidates.length ? "" : "disabled"}>应用修整到草稿</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.reshape, "修整要素", rs.candidates.length ? "待确认" : (isLive ? "绘制中" : "就绪"), body, foot, isLive, isEditing);
    bindCommonActions(host, PANEL_IDS.reshape);

    host.querySelectorAll("[data-rsh-target]").forEach(row => {
      row.addEventListener("click", async () => {
        const item = flatTargets.find(x => x.key === row.dataset.rshTarget);
        if (!item) return;
        rs.activeKey = item.key;
        rs.candidates = [];
        rs.resultGeom = null;
        clearPreviewOverlay();
        clearReshapeDiscardOverlay();
        try {
          const rows = await fetchSelectedRows(item.layer, [item.fid]);
          const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
          if (dg) smoothFlyToGeometry(dg);
        } catch (_) { /* ignore */ }
        renderReshapePanel();
      });
    });

    host.querySelectorAll("[data-rsh-opt]").forEach(chk => {
      chk.addEventListener("change", () => {
        rs[chk.dataset.rshOpt] = chk.checked;
      });
    });

    host.querySelectorAll("[data-rsh-cand]").forEach(btn => {
      btn.addEventListener("click", () => {
        rs.activeCandIdx = Number(btn.dataset.rshCand) || 0;
        rs.resultGeom = rs.candidates[rs.activeCandIdx]?.geometry || null;
        showReshapeCandidatesPreview(rs.candidates, rs.activeCandIdx);
        renderReshapePanel();
      });
    });

    host.querySelector("[data-rsh-undo]")?.addEventListener("click", () => {
      if (rs.sketchPts.length) {
        rs.sketchPts.pop();
        window.GWLivePreview?.showPath?.("line", rs.sketchPts, null, true);
        renderReshapePanel();
      }
    });

    const applyReshapeResult = async (layer, fid, geom) => {
      await ed().replaceGeometryDirect(layer, fid, geom);
      rs.candidates = [];
      rs.resultGeom = null;
      rs.sketchPts = [];
      clearPreviewOverlay();
      clearReshapeDiscardOverlay();
      say("已将修整结果写入编辑草稿（支持撤销）");
      renderReshapePanel();
    };

    host.querySelector("[data-adv-reshape-draw]")?.addEventListener("click", () => {
      if (!targetItem) return say("请先选择 1 个线或面要素", true);
      rs.sketchPts = [];
      rs.candidates = [];
      rs.resultGeom = null;
      clearPreviewOverlay();
      clearReshapeDiscardOverlay();
      startAdvDraw({
        kind: "reshape",
        panelId: PANEL_IDS.reshape,
        onComplete: async () => {
          if (rs.sketchPts.length < 2) return say("修整线至少需要 2 个顶点", true);
          try {
            const rows = await fetchSelectedRows(targetItem.layer, [targetItem.fid]);
            const target = rows[0]?.displayGeometry || rows[0]?.geometry;
            if (!target) throw new Error("目标要素缺少有效几何");
            const sketch = { type: "LineString", coordinates: rs.sketchPts.map(p => [p.lng, p.lat]) };
            const res = await runGeomOp("reshape", {
              target,
              sketch,
              singleIntersection: rs.singleIntersection
            });
            stopAdvDraw();
            rs.candidates = Array.isArray(res.candidates) && res.candidates.length
              ? res.candidates
              : [{ label: "修整结果", geometry: res.geometry, metric: 0, unit: "" }];
            rs.activeCandIdx = 0;
            rs.resultGeom = rs.candidates[0].geometry;
            if (rs.autoApply) {
              await applyReshapeResult(targetItem.layer, targetItem.fid, rs.resultGeom);
            } else {
              showReshapeCandidatesPreview(rs.candidates, 0);
              say(`已生成 ${rs.candidates.length} 个修整候选，可在右侧切换保留侧并应用`);
              renderReshapePanel();
            }
          } catch (err) {
            say(err?.message || "修整计算失败", true);
          }
        }
      });
    });

    host.querySelector("[data-adv-reshape-clear]")?.addEventListener("click", () => {
      rs.sketchPts = [];
      rs.candidates = [];
      rs.resultGeom = null;
      clearPreviewOverlay();
      clearReshapeDiscardOverlay();
      stopAdvDraw();
      renderReshapePanel();
    });

    host.querySelector("[data-adv-reshape-apply]")?.addEventListener("click", async () => {
      if (!targetItem || !rs.resultGeom) return;
      try {
        await applyReshapeResult(targetItem.layer, targetItem.fid, rs.resultGeom);
      } catch (err) {
        say(err?.message || "应用修整失败", true);
      }
    });
  }

  /* ── 3. 合并 (editor-merge) — Fixed Panes + Layer Chips + Attribute Grid ── */
  function loadMergeKeepAttributes(layer, fid, mg) {
    if (!layer || fid == null) {
      mg.attrProps = {};
      mg.attrLoadedKey = null;
      mg.attrLoading = false;
      mg.attrError = "";
      return;
    }
    const key = `${layer.id}|${fid}`;
    if (mg.attrLoadedKey === key) return;
    mg.attrLoadedKey = key;
    mg.attrLoading = true;
    mg.attrError = "";
    const seq = ++mg.attrSeq;
    const timeoutId = setTimeout(() => {
      if (mg.attrSeq === seq && mg.attrLoading) {
        mg.attrLoading = false;
        mg.attrError = "属性读取超时，请点击右上角刷新重试";
        if (window.GWRightDock?.isPanelVisible?.(PANEL_IDS.merge)) renderMergePanel();
      }
    }, 8000);
    void fetchSelectedRows(layer, [String(fid)]).then(rows => {
      clearTimeout(timeoutId);
      if (mg.attrSeq !== seq) return;
      const r = rows[0];
      mg.attrProps = { ...(r?.properties || {}) };
      mg.attrEdits = {};
      mg.attrLoading = false;
      mg.attrError = "";
      if (window.GWRightDock?.isPanelVisible?.(PANEL_IDS.merge)) renderMergePanel();
    }).catch(err => {
      clearTimeout(timeoutId);
      if (mg.attrSeq !== seq) return;
      mg.attrLoading = false;
      mg.attrError = err?.message || "读取保留要素属性失败";
      if (window.GWRightDock?.isPanelVisible?.(PANEL_IDS.merge)) renderMergePanel();
    });
  }

  function renderMergePanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const ds = stateFor();
    const mg = ds.merge;
    if (mg.targetLayerId === undefined) mg.targetLayerId = null;
    if (mg.attrProps === undefined) mg.attrProps = {};
    if (mg.attrEdits === undefined) mg.attrEdits = {};
    if (mg.attrLoadedKey === undefined) mg.attrLoadedKey = null;
    if (mg.attrSeq === undefined) mg.attrSeq = 0;
    if (mg.attrError === undefined) mg.attrError = "";
    if (mg.previewMetric === undefined) mg.previewMetric = null;
    if (mg.chipScrollLeft === undefined) mg.chipScrollLeft = 0;
    if (mg.listScrollTop === undefined) mg.listScrollTop = 0;

    // Preserve scroll positions before re-rendering
    const prevChips = host.querySelector("[data-mrg-chips]");
    if (prevChips) mg.chipScrollLeft = prevChips.scrollLeft;
    const prevList = host.querySelector("[data-mrg-list]");
    if (prevList) mg.listScrollTop = prevList.scrollTop;

    const allGroups = editableSelections();
    const eligibleGroups = allGroups.filter(gr => gr.fids.length >= 2);
    const displayGroups = eligibleGroups.length ? eligibleGroups : allGroups;

    if (mg.targetLayerId && !displayGroups.some(gr => gr.layer.id === mg.targetLayerId)) {
      mg.targetLayerId = null;
      mg.excludedFids.clear();
      mg.attrLoadedKey = null;
      mg.previewMetric = null;
      clearPreviewOverlay();
    }
    if (!mg.targetLayerId && displayGroups.length) {
      mg.targetLayerId = displayGroups[0].layer.id;
    }
    const sel = displayGroups.find(gr => gr.layer.id === mg.targetLayerId) || null;
    const activeFids = sel ? sel.fids.filter(id => !mg.excludedFids.has(String(id))) : [];
    const excludedCount = sel ? sel.fids.length - activeFids.length : 0;

    if (activeFids.length && (!mg.preserveFid || !activeFids.includes(mg.preserveFid))) {
      mg.preserveFid = activeFids[0];
      mg.attrLoadedKey = null;
    }
    if (!activeFids.length) {
      mg.preserveFid = null;
      mg.attrLoadedKey = null;
    } else if (sel && mg.preserveFid != null) {
      loadMergeKeepAttributes(sel.layer, mg.preserveFid, mg);
    }

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可合并同一可编辑图层中的多个选中要素。");
    } else {
      const layerChipsHtml = displayGroups.length > 1
        ? `<div class="gw-eattr-chips" data-mrg-chips style="flex:none;padding:2px 0 4px">
            ${displayGroups.map(gr => `
              <button type="button" class="gw-eattr-chip ${gr.layer.id === mg.targetLayerId ? "active" : ""}" data-mrg-layer="${esc(gr.layer.id)}">
                <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
                <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
                <span class="gw-eattr-chip-cnt">${gr.fids.length}</span>
              </button>`).join("")}
          </div>`
        : "";

      const keepZoneHtml = (mg.mode === "existing" && sel && activeFids.length)
        ? `<div class="gw-mrg-keep-zone" data-mrg-keep-dropzone>
            <div class="gw-mrg-keep-label">
              <span>属性保留区</span>
              <span class="gw-mrg-keep-hint">拖入或双击下方卡片可切换保留对象</span>
            </div>
            <div class="gw-efp-layer-item active" data-adv-merge-keep="${esc(mg.preserveFid)}" data-gw-tip-desc="当前属性保留要素，单击定位">
              <span class="gw-efp-layer-dot" style="background:${esc(sel.layer.color || "#197cae")}"></span>
              <span class="gw-efp-layer-name">FID ${esc(mg.preserveFid)} · ${esc(sel.layer.name)}</span>
              <span class="gw-efp-geom-tag">属性保留</span>
            </div>
          </div>`
        : "";

      const listFids = (mg.mode === "existing" && mg.preserveFid != null)
        ? activeFids.filter(id => String(id) !== String(mg.preserveFid))
        : activeFids;

      const featListHtml = activeFids.length
        ? `<div class="gw-efp-pane-scroll" data-mrg-list>
            ${listFids.map(fid => `
              <div class="gw-efp-layer-item" draggable="${mg.mode === "existing" ? "true" : "false"}" data-adv-merge-keep="${esc(fid)}" data-gw-tip-desc="${mg.mode === "existing" ? "拖动到上方「属性保留区」或双击加入属性保留区；单击平滑定位" : "单击平滑定位"}">
                ${mg.mode === "existing" ? '<span class="gw-mrg-drag-handle" aria-hidden="true">⋮⋮</span>' : ""}
                <span class="gw-efp-layer-dot" style="background:${esc(sel.layer.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(fid)} · ${esc(sel.layer.name)}</span>
                <button type="button" class="gw-efp-vis-btn" data-adv-merge-drop="${esc(fid)}" data-gw-tip-desc="移出本次合并">×</button>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll" data-mrg-list></div>';

      const schema = sel ? (ed()?.layerSchema?.(sel.layer) || []).filter(f => !f.readonly) : [];
      const attrTableHtml = !sel || activeFids.length < 2
        ? '<div class="gw-efp-pane-scroll"></div>'
        : mg.attrLoading
          ? '<div class="gw-efp-pane-scroll"><div class="gw-efp-sel-hint" style="padding:8px 2px">正在读取保留要素属性...</div></div>'
          : mg.attrError
            ? `<div class="gw-efp-pane-scroll"><div class="gw-efp-sel-hint" style="padding:8px 2px;color:#ef4444">${esc(mg.attrError)}</div></div>`
            : !schema.length
              ? '<div class="gw-efp-pane-scroll"><div class="gw-efp-sel-hint" style="padding:8px 2px">该图层暂无可编辑普通字段。</div></div>'
              : `<div class="gw-eattr-detail-body" style="flex:1;min-height:0;overflow:auto;margin:0 -10px -9px;border-radius:0 0 8px 8px">
                  <table class="gw-eattr-table">
                    <thead><tr><th style="width:40%">字段</th><th>合并写入值</th></tr></thead>
                    <tbody>
                      ${schema.slice(0, 40).map(f => {
                        const baseVal = mg.mode === "existing" ? (mg.attrProps[f.name] ?? "") : "";
                        const curVal = Object.prototype.hasOwnProperty.call(mg.attrEdits, f.name) ? mg.attrEdits[f.name] : baseVal;
                        const label = f.alias && f.alias !== f.name ? f.alias : f.name;
                        return `<tr>
                          <td class="gw-eattr-field-name" data-gw-tip-desc="${esc(f.name)}">${esc(label)}</td>
                          <td style="padding:3px 6px"><input class="gw-eattr-inline-input" data-mrg-field="${esc(f.name)}" value="${esc(curVal)}" placeholder="${mg.mode === "new" ? "留空用默认值" : "空"}"></td>
                        </tr>`;
                      }).join("")}
                    </tbody>
                  </table>
                </div>`;

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">参与合并要素（${activeFids.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              ${excludedCount > 0 ? `<button type="button" class="gw-efp-btn sm" data-mrg-restore>恢复(${excludedCount})</button>` : ""}
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${allGroups.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${layerChipsHtml}
          ${keepZoneHtml}
          ${featListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">输出方式与属性</span>
            <div class="gw-eattr-seg" style="margin-left:auto">
              <button type="button" class="${mg.mode === "existing" ? "active" : ""}" data-mrg-mode="existing" style="height:21px;padding:0 8px;font-size:10.5px">保留现有</button>
              <button type="button" class="${mg.mode === "new" ? "active" : ""}" data-mrg-mode="new" style="height:21px;padding:0 8px;font-size:10.5px">新建要素</button>
            </div>
          </div>
          ${attrTableHtml}
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${mg.previewMetric ? "is-live" : ""}"></span>
            <span>${mg.previewMetric ? `合并预览：${mg.previewMetric.unit === "m²" ? "总面积" : "总长度"} ${Number(mg.previewMetric.metric).toLocaleString()} ${esc(mg.previewMetric.unit)}（确认后写入草稿）` : (activeFids.length >= 2 ? `已就绪：将合并「${esc(sel.layer.name)}」中 ${activeFids.length} 个要素（支持撤销）。` : "请在同一可编辑图层中选中至少 2 个要素。")}</span>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn" data-adv-merge-preview ${activeFids.length >= 2 ? "" : "disabled"}>预览合并</button>
            <button type="button" class="gw-efp-btn primary" data-adv-merge-apply ${activeFids.length >= 2 ? "" : "disabled"}>执行合并</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.merge, "合并要素", activeFids.length >= 2 ? `${activeFids.length} 个待合并` : "就绪", body, foot, Boolean(mg.previewMetric), isEditing);
    bindCommonActions(host, PANEL_IDS.merge);

    // Restore horizontal chip scroll and vertical list scroll
    const chipsEl = host.querySelector("[data-mrg-chips]");
    if (chipsEl) chipsEl.scrollLeft = mg.chipScrollLeft;
    const listEl = host.querySelector("[data-mrg-list]");
    if (listEl) listEl.scrollTop = mg.listScrollTop;

    const locateMergeFid = async fid => {
      if (!fid || !sel) return;
      try {
        const rows = await fetchSelectedRows(sel.layer, [String(fid)]);
        const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
        if (dg) smoothFlyToGeometry(dg);
      } catch (_) { /* ignore */ }
    };

    const setPreservedFid = async fid => {
      if (!fid) return;
      if (listEl) mg.listScrollTop = listEl.scrollTop;
      mg.preserveFid = String(fid);
      mg.attrLoadedKey = null;
      renderMergePanel();
      void locateMergeFid(fid);
    };

    host.querySelectorAll("[data-mrg-layer]").forEach(chip => {
      chip.addEventListener("click", () => {
        if (chipsEl) mg.chipScrollLeft = chipsEl.scrollLeft;
        mg.targetLayerId = chip.dataset.mrgLayer;
        mg.excludedFids.clear();
        mg.preserveFid = null;
        mg.attrLoadedKey = null;
        mg.previewMetric = null;
        mg.listScrollTop = 0;
        clearPreviewOverlay();
        renderMergePanel();
      });
    });

    // Drag & Drop into「属性保留区」
    const dropzone = host.querySelector("[data-mrg-keep-dropzone]");
    if (dropzone) {
      dropzone.addEventListener("dragover", e => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        dropzone.classList.add("is-drag-over");
      });
      dropzone.addEventListener("dragleave", e => {
        if (!dropzone.contains(e.relatedTarget)) dropzone.classList.remove("is-drag-over");
      });
      dropzone.addEventListener("drop", e => {
        e.preventDefault();
        dropzone.classList.remove("is-drag-over");
        const fid = e.dataTransfer?.getData("text/plain");
        if (fid) void setPreservedFid(fid);
      });
    }

    host.querySelectorAll("[data-mrg-list] [data-adv-merge-keep]").forEach(el => {
      el.addEventListener("dragstart", e => {
        el.classList.add("is-dragging");
        e.dataTransfer?.setData("text/plain", el.dataset.advMergeKeep || "");
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      el.addEventListener("dragend", () => {
        el.classList.remove("is-dragging");
        dropzone?.classList.remove("is-drag-over");
      });
    });

    host.querySelector("[data-mrg-restore]")?.addEventListener("click", () => {
      mg.excludedFids.clear();
      mg.previewMetric = null;
      clearPreviewOverlay();
      renderMergePanel();
    });

    host.querySelectorAll("[data-mrg-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        mg.mode = btn.dataset.mrgMode;
        mg.attrEdits = {};
        renderMergePanel();
      });
    });

    host.querySelectorAll("[data-mrg-keep-dropzone] [data-adv-merge-keep]").forEach(el => {
      el.addEventListener("click", () => {
        void locateMergeFid(el.dataset.advMergeKeep);
      });
    });

    host.querySelectorAll("[data-mrg-list] [data-adv-merge-keep]").forEach(el => {
      el.addEventListener("click", e => {
        if (e.target.closest("[data-adv-merge-drop]")) return;
        void locateMergeFid(el.dataset.advMergeKeep);
      });
      el.addEventListener("dblclick", e => {
        if (e.target.closest("[data-adv-merge-drop]")) return;
        if (mg.mode === "existing") {
          void setPreservedFid(el.dataset.advMergeKeep);
        } else {
          void locateMergeFid(el.dataset.advMergeKeep);
        }
      });
    });

    host.querySelectorAll("[data-adv-merge-drop]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        mg.excludedFids.add(String(btn.dataset.advMergeDrop));
        mg.previewMetric = null;
        clearPreviewOverlay();
        renderMergePanel();
      });
    });

    host.querySelectorAll("[data-mrg-field]").forEach(inp => {
      inp.addEventListener("input", () => {
        mg.attrEdits[inp.dataset.mrgField] = inp.value;
      });
    });

    const coerceMergeProps = (layer, rawMap) => {
      const schema = ed()?.layerSchema?.(layer) || [];
      const out = {};
      for (const f of schema) {
        if (f.readonly || !Object.prototype.hasOwnProperty.call(rawMap, f.name)) continue;
        const v = rawMap[f.name];
        if (v === "") { if (f.nullable) out[f.name] = null; else if (f.type === "String") out[f.name] = ""; continue; }
        if (f.subtype === "Boolean") out[f.name] = v === "true" || v === true;
        else if (["Integer", "Integer64"].includes(f.type)) { const n = Number(v); if (Number.isInteger(n)) out[f.name] = n; }
        else if (f.type === "Real") { const n = Number(v); if (Number.isFinite(n)) out[f.name] = n; }
        else out[f.name] = v;
      }
      return out;
    };

    const computeMerge = async () => {
      const rows = await fetchSelectedRows(sel.layer, activeFids);
      const geoms = rows.map(r => r.displayGeometry || r.geometry).filter(Boolean);
      if (geoms.length < 2) throw new Error("有效几何不足 2 个");
      return runGeomOp("merge", { geometries: geoms });
    };

    host.querySelector("[data-adv-merge-preview]")?.addEventListener("click", async () => {
      try {
        const res = await computeMerge();
        mg.resultGeom = res.geometry;
        mg.previewMetric = { metric: res.metric, unit: res.unit };
        requestAnimationFrame(() => showPreviewGeometries([res.previewGeometry || res.geometry], "#10b981"));
        say("已生成合并预览");
        renderMergePanel();
      } catch (err) {
        say(err?.message || "合并预览失败", true);
      }
    });

    host.querySelector("[data-adv-merge-apply]")?.addEventListener("click", async () => {
      try {
        const res = await computeMerge();
        clearPreviewOverlay();
        const editedProps = coerceMergeProps(sel.layer, mg.attrEdits);
        if (mg.mode === "existing") {
          const keepFid = mg.preserveFid || activeFids[0];
          const dropFids = activeFids.filter(id => String(id) !== String(keepFid));
          await ed().replaceGeometryDirect(sel.layer, keepFid, res.geometry);
          if (Object.keys(editedProps).length && ed()?.applyAttributeEdits) {
            const expected = Object.fromEntries(Object.keys(editedProps).map(k => [k, mg.attrProps[k] ?? null]));
            await ed().applyAttributeEdits(sel.layer, String(keepFid), editedProps, expected);
          }
          if (dropFids.length) await ed().deleteFidsDirect(sel.layer, dropFids);
        } else {
          await ed().createFeatureDirect(sel.layer, res.geometry, editedProps);
          await ed().deleteFidsDirect(sel.layer, activeFids);
        }
        mg.excludedFids.clear();
        mg.resultGeom = null;
        mg.previewMetric = null;
        mg.attrEdits = {};
        mg.attrLoadedKey = null;
        say(`已完成 ${activeFids.length} 个要素合并并写入草稿（支持撤销）`);
        renderMergePanel();
      } catch (err) {
        say(err?.message || "合并执行失败", true);
      }
    });
  }

  /* ── 4. 分割 (editor-divide) — 3-Pane Fixed Card Layout ─────────────────── */
  function renderDividePanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const dv = stateFor().divide;
    if (!dv.keepPartByFid) dv.keepPartByFid = {};
    if (!dv.partAttrEdits) dv.partAttrEdits = {};
    const groups = editableSelections().filter(gr => gr.layer.kind !== "point");
    if (!dv.targetLayerId || !groups.some(gr => gr.layer.id === dv.targetLayerId)) {
      dv.targetLayerId = groups[0]?.layer.id || null;
    }
    const sel = groups.find(gr => gr.layer.id === dv.targetLayerId) || null;
    const activeFids = sel ? sel.fids : [];
    const isLive = activeDraw?.kind === "divide" && window.GWInteraction?.activeTool === ADV_DRAW_TOOL;

    const prevChips = host.querySelector("[data-div-chips]");
    if (prevChips) dv.chipScrollLeft = prevChips.scrollLeft;

    const flatParts = [];
    if (dv.previewParts?.results?.length) {
      dv.previewParts.results.forEach(item => {
        const fidKey = String(item.fid);
        const keepIdx = Number.isInteger(dv.keepPartByFid[fidKey]) && dv.keepPartByFid[fidKey] < (item.parts || []).length
          ? dv.keepPartByFid[fidKey] : 0;
        dv.keepPartByFid[fidKey] = keepIdx;
        (item.parts || []).forEach((geom, pIdx) => {
          const partKey = `${fidKey}:${pIdx}`;
          const edits = dv.partAttrEdits[partKey] || {};
          flatParts.push({
            key: partKey,
            fid: fidKey,
            partIdx: pIdx,
            isKeep: pIdx === keepIdx,
            editCount: Object.keys(edits).length,
            geom,
            color: PART_COLORS[flatParts.length % PART_COLORS.length]
          });
        });
      });
    }
    const editingPart = dv.editingPartKey ? flatParts.find(p => p.key === dv.editingPartKey) || null : null;
    if (!editingPart) dv.editingPartKey = null;

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可沿绘制的分割线将线或面要素切分为多个独立要素。");
    } else {
      const layerChipsHtml = groups.length > 1
        ? `<div class="gw-eattr-chips" data-div-chips style="flex:none;padding:2px 0 4px">
            ${groups.map(gr => `
              <button type="button" class="gw-eattr-chip ${gr.layer.id === dv.targetLayerId ? "active" : ""}" data-div-layer="${esc(gr.layer.id)}">
                <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
                <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
                <span class="gw-eattr-chip-cnt">${gr.fids.length}</span>
              </button>`).join("")}
          </div>`
        : "";

      const targetListHtml = activeFids.length
        ? `<div class="gw-efp-pane-scroll">
            ${activeFids.slice(0, 120).map(fid => `
              <div class="gw-efp-layer-item" data-div-target="${esc(fid)}" data-gw-tip-desc="单击平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(sel.layer.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(fid)} · ${esc(sel.layer.name)}</span>
                <span class="gw-efp-geom-tag">${sel.layer.kind === "line" ? "线" : "面"}</span>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      const keepParts = flatParts.filter(p => p.isKeep);
      const newParts = flatParts.filter(p => !p.isKeep);
      const schema = sel ? (ed()?.layerSchema?.(sel.layer) || []).filter(f => !f.readonly) : [];

      let partsPaneHtml = '<div class="gw-efp-pane-scroll"></div>';
      if (editingPart && sel) {
        const origProps = dv.previewParts?.rowMap?.get(editingPart.fid) || {};
        const curEdits = dv.partAttrEdits[editingPart.key] || {};
        partsPaneHtml = `
          <div style="display:flex;align-items:center;gap:6px;padding:2px 0 6px;flex:none">
            <button type="button" class="gw-efp-btn sm" data-div-edit-back>← 返回子块</button>
            <span class="gw-efp-layer-dot" style="background:${esc(editingPart.color)}"></span>
            <span style="font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">新建子块 · 原 FID ${esc(editingPart.fid)}（第 ${editingPart.partIdx + 1} 段）</span>
          </div>
          <div class="gw-eattr-detail-body" style="flex:1;min-height:0;overflow:auto;margin:0 -10px -9px;border-radius:0 0 8px 8px">
            <table class="gw-eattr-table">
              <thead><tr><th style="width:40%">字段</th><th>新建写入值</th></tr></thead>
              <tbody>
                ${schema.slice(0, 40).map(f => {
                  const baseVal = origProps[f.name] ?? "";
                  const val = Object.prototype.hasOwnProperty.call(curEdits, f.name) ? curEdits[f.name] : baseVal;
                  const label = f.alias && f.alias !== f.name ? f.alias : f.name;
                  return `<tr>
                    <td class="gw-eattr-field-name" data-gw-tip-desc="${esc(f.name)}">${esc(label)}</td>
                    <td style="padding:3px 6px"><input class="gw-eattr-inline-input" data-div-field="${esc(f.name)}" value="${esc(val)}" placeholder="空"></td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>`;
      } else if (flatParts.length) {
        partsPaneHtml = `
          <div class="gw-mrg-keep-zone" data-div-keep-dropzone>
            <div class="gw-mrg-keep-label">
              <span>原要素保留区</span>
              <span class="gw-mrg-keep-hint">拖入或双击下方子块可切换原要素</span>
            </div>
            ${keepParts.map(p => {
              const gIdx = flatParts.indexOf(p);
              return `
                <div class="gw-efp-layer-item active" data-div-part="${gIdx}" data-gw-tip-desc="保留原 FID ${esc(p.fid)} · 单击定位高亮">
                  <span class="gw-efp-layer-dot" style="background:${esc(p.color)}"></span>
                  <span class="gw-efp-layer-name">子块 #${gIdx + 1} · FID ${esc(p.fid)}（第 ${p.partIdx + 1} 段）</span>
                  <span class="gw-efp-geom-tag">原要素</span>
                </div>`;
            }).join("")}
          </div>
          <div class="gw-efp-pane-scroll">
            ${newParts.map(p => {
              const gIdx = flatParts.indexOf(p);
              return `
                <div class="gw-efp-layer-item ${gIdx === dv.activePartIdx ? "active" : ""}" draggable="true" data-div-part="${gIdx}" data-div-new-key="${esc(p.key)}" data-gw-tip-desc="拖动到上方「原要素保留区」或双击切换为原要素；单击定位高亮">
                  <span class="gw-mrg-drag-handle" aria-hidden="true">⋮⋮</span>
                  <span class="gw-efp-layer-dot" style="background:${esc(p.color)}"></span>
                  <span class="gw-efp-layer-name">子块 #${gIdx + 1} · FID ${esc(p.fid)}（第 ${p.partIdx + 1} 段）</span>
                  <button type="button" class="gw-efp-btn sm" data-div-edit-part="${esc(p.key)}" data-gw-tip-desc="修改此新建要素的字段属性" style="height:20px;padding:0 6px;font-size:10.5px">${p.editCount ? `属性(${p.editCount})` : "属性"}</button>
                </div>`;
            }).join("")}
          </div>`;
      }

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">待分割目标（${activeFids.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${groups.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${layerChipsHtml}
          ${targetListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">分割结果预览</span>
            <span class="gw-efp-geom-tag" style="margin-left:auto">${flatParts.length ? `${dv.previewParts.splitCount} 要素 → ${flatParts.length} 段` : "等待画线"}</span>
          </div>
          ${partsPaneHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-fixed">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">分割草绘线</span>
            <span class="gw-efp-geom-tag" style="margin-left:auto">${dv.sketchPts.length} 点</span>
          </div>
          <label class="gw-efp-check" style="font-size:11.5px"><input type="checkbox" data-div-auto ${dv.autoApply ? "checked" : ""}><span>双击画完自动应用（跳过预览确认）</span></label>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn ${isLive ? "primary" : ""}" data-adv-div-draw ${sel ? "" : "disabled"}>${isLive ? "正在画线（双击完成）" : "开始画分割线"}</button>
            <button type="button" class="gw-efp-btn sm" data-adv-div-clear>重置</button>
          </div>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${flatParts.length ? "is-live" : ""}"></span>
            <span>${flatParts.length ? `已预览：将切分 ${dv.previewParts.splitCount} 个要素为 ${flatParts.length} 段（支持撤销）。` : "单击上方目标定位后，点击“开始画分割线”跨过要素绘制。"}</span>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn primary" data-adv-div-apply ${flatParts.length ? "" : "disabled"}>确认分割到草稿</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.divide, "分割要素", flatParts.length ? "待确认" : (isLive ? "绘制中" : "就绪"), body, foot, isLive, isEditing);
    bindCommonActions(host, PANEL_IDS.divide);

    const chipsEl = host.querySelector("[data-div-chips]");
    if (chipsEl) chipsEl.scrollLeft = dv.chipScrollLeft;

    const setKeepPartByKey = partKey => {
      const part = flatParts.find(p => p.key === partKey);
      if (!part) return;
      dv.keepPartByFid[part.fid] = part.partIdx;
      if (dv.editingPartKey === partKey) dv.editingPartKey = null;
      const gIdx = flatParts.indexOf(part);
      dv.activePartIdx = gIdx;
      showMultiColorPreview(flatParts.map(x => x.geom), gIdx);
      smoothFlyToGeometry(part.geom);
      renderDividePanel();
    };

    host.querySelectorAll("[data-div-layer]").forEach(chip => {
      chip.addEventListener("click", () => {
        if (chipsEl) dv.chipScrollLeft = chipsEl.scrollLeft;
        dv.targetLayerId = chip.dataset.divLayer;
        dv.previewParts = null;
        dv.activePartIdx = -1;
        dv.editingPartKey = null;
        clearPreviewOverlay();
        renderDividePanel();
      });
    });

    host.querySelectorAll("[data-div-target]").forEach(el => {
      el.addEventListener("click", async () => {
        if (!sel) return;
        try {
          const rows = await fetchSelectedRows(sel.layer, [el.dataset.divTarget]);
          const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
          if (dg) smoothFlyToGeometry(dg);
        } catch (_) { /* ignore */ }
      });
    });

    const divDrop = host.querySelector("[data-div-keep-dropzone]");
    if (divDrop) {
      divDrop.addEventListener("dragover", e => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        divDrop.classList.add("is-drag-over");
      });
      divDrop.addEventListener("dragleave", e => {
        if (!divDrop.contains(e.relatedTarget)) divDrop.classList.remove("is-drag-over");
      });
      divDrop.addEventListener("drop", e => {
        e.preventDefault();
        divDrop.classList.remove("is-drag-over");
        const key = e.dataTransfer?.getData("text/plain");
        if (key) setKeepPartByKey(key);
      });
    }

    host.querySelectorAll("[data-div-new-key]").forEach(el => {
      el.addEventListener("dragstart", e => {
        el.classList.add("is-dragging");
        e.dataTransfer?.setData("text/plain", el.dataset.divNewKey || "");
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      el.addEventListener("dragend", () => {
        el.classList.remove("is-dragging");
        divDrop?.classList.remove("is-drag-over");
      });
      el.addEventListener("dblclick", e => {
        if (e.target.closest("[data-div-edit-part]")) return;
        setKeepPartByKey(el.dataset.divNewKey);
      });
    });

    host.querySelectorAll("[data-div-part]").forEach(el => {
      el.addEventListener("click", e => {
        if (e.target.closest("[data-div-edit-part]")) return;
        const idx = Number(el.dataset.divPart);
        const part = flatParts[idx];
        if (!part) return;
        dv.activePartIdx = idx;
        showMultiColorPreview(flatParts.map(x => x.geom), idx);
        smoothFlyToGeometry(part.geom);
        renderDividePanel();
      });
    });

    host.querySelectorAll("[data-div-edit-part]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        dv.editingPartKey = btn.dataset.divEditPart;
        const part = flatParts.find(p => p.key === dv.editingPartKey);
        if (part) {
          const gIdx = flatParts.indexOf(part);
          dv.activePartIdx = gIdx;
          showMultiColorPreview(flatParts.map(x => x.geom), gIdx);
          smoothFlyToGeometry(part.geom);
        }
        renderDividePanel();
      });
    });

    host.querySelector("[data-div-edit-back]")?.addEventListener("click", () => {
      dv.editingPartKey = null;
      renderDividePanel();
    });

    host.querySelectorAll("[data-div-field]").forEach(inp => {
      inp.addEventListener("input", () => {
        if (!dv.editingPartKey) return;
        if (!dv.partAttrEdits[dv.editingPartKey]) dv.partAttrEdits[dv.editingPartKey] = {};
        dv.partAttrEdits[dv.editingPartKey][inp.dataset.divField] = inp.value;
      });
    });

    host.querySelector("[data-div-auto]")?.addEventListener("change", e => {
      dv.autoApply = Boolean(e.target.checked);
    });

    const coerceDivideProps = (layer, origProps, rawEdits) => {
      const merged = { ...origProps };
      if (!rawEdits) return merged;
      const sch = ed()?.layerSchema?.(layer) || [];
      const schMap = new Map(sch.map(f => [f.name, f]));
      for (const [k, v] of Object.entries(rawEdits)) {
        const f = schMap.get(k);
        if (f?.readonly) continue;
        if (v === "" || v === null || v === undefined) {
          merged[k] = f?.nullable === false ? (f.type === "String" ? "" : 0) : null;
        } else if (f && /Int|Real|Double|Float|Numeric/i.test(String(f.type || ""))) {
          const n = Number(v);
          merged[k] = Number.isFinite(n) ? n : v;
        } else {
          merged[k] = v;
        }
      }
      return merged;
    };

    const applyDividePack = async pack => {
      if (!sel || !pack?.results?.length) return;
      clearPreviewOverlay();
      for (const item of pack.results) {
        const fidKey = String(item.fid);
        const origProps = pack.rowMap.get(fidKey) || {};
        const keepIdx = Number.isInteger(dv.keepPartByFid[fidKey]) && dv.keepPartByFid[fidKey] < item.parts.length
          ? dv.keepPartByFid[fidKey] : 0;
        await ed().replaceGeometryDirect(sel.layer, item.fid, item.parts[keepIdx]);
        for (let i = 0; i < item.parts.length; i++) {
          if (i === keepIdx) continue;
          const props = coerceDivideProps(sel.layer, origProps, dv.partAttrEdits[`${fidKey}:${i}`]);
          await ed().createFeatureDirect(sel.layer, item.parts[i], props);
        }
      }
      dv.previewParts = null;
      dv.sketchPts = [];
      dv.activePartIdx = -1;
      dv.editingPartKey = null;
      dv.keepPartByFid = {};
      dv.partAttrEdits = {};
      say(`已完成 ${pack.splitCount} 个要素分割并写入草稿（支持撤销）`);
      renderDividePanel();
    };

    host.querySelector("[data-adv-div-draw]")?.addEventListener("click", () => {
      if (!sel) return say("请先选择要分割的线或面要素", true);
      dv.sketchPts = [];
      dv.previewParts = null;
      dv.activePartIdx = -1;
      clearPreviewOverlay();
      startAdvDraw({
        kind: "divide",
        panelId: PANEL_IDS.divide,
        onComplete: async () => {
          if (dv.sketchPts.length < 2) return say("分割线至少需要 2 个顶点", true);
          try {
            const rows = await fetchSelectedRows(sel.layer, sel.fids);
            const targets = rows.map(r => ({ fid: r.fid, geometry: r.displayGeometry || r.geometry, properties: r.properties })).filter(r => r.geometry);
            const splitter = { type: "LineString", coordinates: dv.sketchPts.map(p => [p.lng, p.lat]) };
            const res = await runGeomOp("divide", { targets, splitter });
            const pack = { ...res, rowMap: new Map(rows.map(r => [String(r.fid), r.properties || {}])) };
            stopAdvDraw();
            if (dv.autoApply) {
              await applyDividePack(pack);
              return;
            }
            dv.previewParts = pack;
            dv.activePartIdx = -1;
            showMultiColorPreview(res.results.flatMap(r => r.parts), -1);
            say(`分割预览成功：命中 ${res.splitCount} 个要素`);
            renderDividePanel();
          } catch (err) {
            say(err?.message || "分割计算失败", true);
          }
        }
      });
    });

    host.querySelector("[data-adv-div-clear]")?.addEventListener("click", () => {
      dv.sketchPts = [];
      dv.previewParts = null;
      dv.activePartIdx = -1;
      clearPreviewOverlay();
      stopAdvDraw();
      renderDividePanel();
    });

    host.querySelector("[data-adv-div-apply]")?.addEventListener("click", async () => {
      try {
        await applyDividePack(dv.previewParts);
      } catch (err) {
        say(err?.message || "应用分割失败", true);
      }
    });
  }

  /* ── 5. 替换几何 (editor-replace) — 2-Pane Fixed Card Layout ────────────── */
  function renderReplacePanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const rp = stateFor().replace;
    const groups = editableSelections();
    if (!rp.targetLayerId || !groups.some(gr => gr.layer.id === rp.targetLayerId)) {
      rp.targetLayerId = groups[0]?.layer.id || null;
    }
    const sel = groups.find(gr => gr.layer.id === rp.targetLayerId) || null;
    const activeFids = sel ? sel.fids : [];
    const targetItems = activeFids.map(fid => ({ key: `${sel.layer.id}|${fid}`, fid: String(fid), layer: sel.layer }));
    if (!rp.activeKey || !targetItems.some(x => x.key === rp.activeKey)) {
      rp.activeKey = targetItems[0]?.key || null;
      rp.previewGeom = null;
    }
    const activeTarget = targetItems.find(x => x.key === rp.activeKey) || null;

    const geomKind = activeTarget?.layer?.kind === "point" ? "point" : activeTarget?.layer?.kind === "line" ? "line" : "polygon";
    const modes = geomKind === "point"
      ? [["multi", "替换点"]]
      : geomKind === "line"
        ? [["multi", "替换线"], ["rect", "矩形线"], ["circle", "圆线"], ["freehand", "自由线"]]
        : [["multi", "替换面"], ["rect", "矩形"], ["circle", "圆"], ["ellipse", "椭圆"], ["freehand", "自由面"]];
    if (!modes.some(m => m[0] === rp.toolMode)) rp.toolMode = modes[0][0];
    const isLive = activeDraw?.kind === "replace" && window.GWInteraction?.activeTool === ADV_DRAW_TOOL;

    const prevChips = host.querySelector("[data-rep-chips]");
    if (prevChips) rp.chipScrollLeft = prevChips.scrollLeft;

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可重绘几何以替换选中要素的形状（保留原属性）。");
    } else {
      const layerChipsHtml = groups.length > 1
        ? `<div class="gw-eattr-chips" data-rep-chips style="flex:none;padding:2px 0 4px">
            ${groups.map(gr => `
              <button type="button" class="gw-eattr-chip ${gr.layer.id === rp.targetLayerId ? "active" : ""}" data-rep-layer="${esc(gr.layer.id)}">
                <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
                <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
                <span class="gw-eattr-chip-cnt">${gr.fids.length}</span>
              </button>`).join("")}
          </div>`
        : "";

      const targetListHtml = targetItems.length
        ? `<div class="gw-efp-pane-scroll">
            ${targetItems.slice(0, 120).map(item => `
              <div class="gw-efp-layer-item ${item.key === rp.activeKey ? "active" : ""}" data-rep-target="${esc(item.key)}" data-gw-tip-desc="单击设为替换目标并平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(item.layer.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(item.fid)} · ${esc(item.layer.name)}</span>
                <span class="gw-efp-geom-tag">${item.key === rp.activeKey ? "目标" : (item.layer.kind === "point" ? "点" : item.layer.kind === "line" ? "线" : "面")}</span>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">目标要素（${targetItems.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${groups.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${layerChipsHtml}
          ${targetListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-fixed">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">绘制方式</span>
            <span class="gw-efp-geom-tag" style="margin-left:auto">${geomKind === "point" ? "点" : geomKind === "line" ? "线" : "面"}</span>
          </div>
          <div class="gw-efp-chip-row">
            ${modes.map(([m, label]) => `<button type="button" class="gw-efp-mini-chip ${rp.toolMode === m ? "active" : ""}" data-adv-rep-mode="${m}">${label}</button>`).join("")}
          </div>
          <label class="gw-efp-check" style="font-size:11.5px;margin-top:4px"><input type="checkbox" data-rep-auto ${rp.autoApply ? "checked" : ""}><span>画完直接应用（跳过预览确认）</span></label>
          <div class="gw-efp-btn-row" style="margin-top:4px">
            <button type="button" class="gw-efp-btn ${isLive ? "primary" : ""}" data-adv-rep-start ${activeTarget ? "" : "disabled"}>${isLive ? "正在绘制（双击完成）" : (rp.previewGeom ? "重新绘制" : "开始绘制新几何")}</button>
            <button type="button" class="gw-efp-btn sm" data-adv-rep-cancel ${isLive || rp.previewGeom ? "" : "disabled"}>重置</button>
          </div>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${isLive || rp.previewGeom ? "is-live" : ""}"></span>
            <span>${rp.previewGeom ? `已预览 FID ${esc(activeTarget?.fid)} 的新几何，确认后替换并保留原属性。` : (isLive ? "在地图上绘制新几何（折线/面双击完成）" : "单击上方锁定目标要素，再选择绘制方式。")}</span>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn primary" data-adv-rep-apply ${activeTarget && rp.previewGeom ? "" : "disabled"}>应用替换到草稿</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.replace, "替换几何", rp.previewGeom ? "待确认" : (isLive ? "绘制中" : "就绪"), body, foot, isLive, isEditing);
    bindCommonActions(host, PANEL_IDS.replace);

    const chipsEl = host.querySelector("[data-rep-chips]");
    if (chipsEl) chipsEl.scrollLeft = rp.chipScrollLeft;

    host.querySelectorAll("[data-rep-layer]").forEach(chip => {
      chip.addEventListener("click", () => {
        if (chipsEl) rp.chipScrollLeft = chipsEl.scrollLeft;
        rp.targetLayerId = chip.dataset.repLayer;
        rp.activeKey = null;
        rp.previewGeom = null;
        clearPreviewOverlay();
        renderReplacePanel();
      });
    });

    host.querySelectorAll("[data-rep-target]").forEach(el => {
      el.addEventListener("click", async () => {
        rp.activeKey = el.dataset.repTarget;
        rp.previewGeom = null;
        clearPreviewOverlay();
        renderReplacePanel();
        const item = targetItems.find(x => x.key === rp.activeKey);
        if (item) {
          try {
            const rows = await fetchSelectedRows(item.layer, [item.fid]);
            const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
            if (dg) smoothFlyToGeometry(dg);
          } catch (_) { /* ignore */ }
        }
      });
    });

    host.querySelector("[data-rep-auto]")?.addEventListener("change", e => {
      rp.autoApply = Boolean(e.target.checked);
    });

    const applyReplaceGeom = async geom => {
      if (!activeTarget || !geom) return;
      clearPreviewOverlay();
      await ed().replaceGeometryDirect(activeTarget.layer, activeTarget.fid, geom);
      rp.sketchPts = [];
      rp.previewGeom = null;
      say(`已替换 FID ${activeTarget.fid} 的几何（保留原属性，支持撤销）`);
      renderReplacePanel();
    };

    const startReplaceDraw = () => {
      if (!activeTarget) return say("请先选择目标要素", true);
      rp.sketchPts = [];
      rp.previewGeom = null;
      clearPreviewOverlay();
      startAdvDraw({
        kind: "replace",
        panelId: PANEL_IDS.replace,
        drawShape: rp.toolMode,
        replaceGeomKind: geomKind,
        onComplete: async () => {
          try {
            const pts = buildReplacePreviewPts(rp.toolMode, geomKind, rp.sketchPts, null);
            let geom;
            if (geomKind === "point") {
              if (!pts.length) return;
              geom = { type: "Point", coordinates: [pts[0].lng, pts[0].lat] };
            } else if (geomKind === "line") {
              if (pts.length < 2) return say("线要素至少需要 2 个顶点", true);
              geom = { type: "LineString", coordinates: pts.map(p => [p.lng, p.lat]) };
            } else {
              if (pts.length < 3) return say("面要素至少需要 3 个顶点", true);
              const coords = pts.map(p => [p.lng, p.lat]);
              coords.push([...coords[0]]);
              geom = { type: "Polygon", coordinates: [coords] };
            }
            stopAdvDraw();
            if (rp.autoApply) {
              await applyReplaceGeom(geom);
              return;
            }
            rp.previewGeom = geom;
            showPreviewGeometries([geom], "#10b981");
            say("已生成新几何预览，确认后应用到草稿");
            renderReplacePanel();
          } catch (err) {
            say(err?.message || "替换几何失败", true);
          }
        }
      });
    };

    host.querySelectorAll("[data-adv-rep-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        rp.toolMode = btn.dataset.advRepMode;
        if (isLive) startReplaceDraw();
        else renderReplacePanel();
      });
    });

    host.querySelector("[data-adv-rep-start]")?.addEventListener("click", startReplaceDraw);
    host.querySelector("[data-adv-rep-cancel]")?.addEventListener("click", () => {
      rp.sketchPts = [];
      rp.previewGeom = null;
      clearPreviewOverlay();
      stopAdvDraw();
      renderReplacePanel();
    });
    host.querySelector("[data-adv-rep-apply]")?.addEventListener("click", async () => {
      try {
        await applyReplaceGeom(rp.previewGeom);
      } catch (err) {
        say(err?.message || "应用替换失败", true);
      }
    });
  }

  /* ── 6 & 7 & 9 & 10. 移动 / 移动至 / 旋转 / 缩放 Panels ─────────────────── */
  function renderSimpleTransformPanel(kind) {
    const host = $("inspector-body");
    if (!host) return;
    const titles = { move: "移动要素", moveTo: "移动至", rotate: "旋转要素", scale: "缩放要素" };
    const panelId = PANEL_IDS[kind];
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const sel = primarySelection();
    const ds = stateFor()[kind];

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml(`开启编辑后，可对选中的要素执行${titles[kind]}变换。`);
    } else {
      let fieldsHtml = "";
      if (kind === "move") {
        fieldsHtml = `
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>ΔX 偏移量</span><input type="number" step="any" data-adv-tf="dx" value="${esc(ds.dx)}"></label>
            <label class="gw-efp-field"><span>ΔY 偏移量</span><input type="number" step="any" data-adv-tf="dy" value="${esc(ds.dy)}"></label>
          </div>`;
      } else if (kind === "moveTo") {
        const lbl1 = ds.method === "absolute" ? "目标 X" : ds.method === "delta" ? "增量 dX" : "方位角 (°)";
        const lbl2 = ds.method === "absolute" ? "目标 Y" : ds.method === "delta" ? "增量 dY" : "距离 (m)";
        fieldsHtml = `
          <label class="gw-efp-field"><span>移动方式</span>
            <select data-adv-tf="method">
              <option value="absolute" ${ds.method === "absolute" ? "selected" : ""}>绝对坐标（包络中心）</option>
              <option value="delta" ${ds.method === "delta" ? "selected" : ""}>增量（ΔX / ΔY）</option>
              <option value="direction" ${ds.method === "direction" ? "selected" : ""}>方向和距离（北起顺时针）</option>
            </select>
          </label>
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>${lbl1}</span><input type="number" step="any" data-adv-tf="p1" value="${esc(ds.p1)}" placeholder="0"></label>
            <label class="gw-efp-field"><span>${lbl2}</span><input type="number" step="any" data-adv-tf="p2" value="${esc(ds.p2)}" placeholder="0"></label>
          </div>`;
      } else if (kind === "rotate") {
        fieldsHtml = `
          <label class="gw-efp-field"><span>逆时针旋转角度 (°)</span><input type="number" step="any" data-adv-tf="angle" value="${esc(ds.angle)}"></label>
          <div class="gw-efp-chip-row">
            ${[15, 45, 90, -90, 180].map(a => `<button type="button" class="gw-efp-mini-chip ${Number(ds.angle) === a ? "active" : ""}" data-adv-preset-val="${a}">${a}°</button>`).join("")}
          </div>
          <div class="gw-efp-opt-row" style="margin-top:4px"><span class="gw-efp-opt-label">旋转基点</span><div style="display:flex;gap:4px"><button type="button" class="gw-efp-btn sm" data-adv-anchor-center>选集中心</button><button type="button" class="gw-efp-btn sm" data-adv-anchor-pick>${ICO.pin} 拾取</button></div></div>
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>基点 X</span><input type="number" step="any" data-adv-tf="anchorX" value="${esc(ds.anchorX)}" placeholder="自动中心"></label>
            <label class="gw-efp-field"><span>基点 Y</span><input type="number" step="any" data-adv-tf="anchorY" value="${esc(ds.anchorY)}" placeholder="自动中心"></label>
          </div>`;
      } else if (kind === "scale") {
        fieldsHtml = `
          <label class="gw-efp-field"><span>等比缩放比例</span><input type="number" step="any" data-adv-tf="factor" value="${esc(ds.factor)}"></label>
          <div class="gw-efp-chip-row">
            ${[0.5, 0.8, 1.1, 1.5, 2.0].map(f => `<button type="button" class="gw-efp-mini-chip ${Number(ds.factor) === f ? "active" : ""}" data-adv-preset-val="${f}">${f}×</button>`).join("")}
          </div>
          <div class="gw-efp-opt-row" style="margin-top:4px"><span class="gw-efp-opt-label">缩放基点</span><div style="display:flex;gap:4px"><button type="button" class="gw-efp-btn sm" data-adv-anchor-center>选集中心</button><button type="button" class="gw-efp-btn sm" data-adv-anchor-pick>${ICO.pin} 拾取</button></div></div>
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>基点 X</span><input type="number" step="any" data-adv-tf="anchorX" value="${esc(ds.anchorX)}" placeholder="自动中心"></label>
            <label class="gw-efp-field"><span>基点 Y</span><input type="number" step="any" data-adv-tf="anchorY" value="${esc(ds.anchorY)}" placeholder="自动中心"></label>
          </div>`;
      }

      body = selectionCardHtml(sel) + `
        <div class="gw-efp-opt-card">
          ${fieldsHtml}
          <label class="gw-efp-field"><span>操作坐标系 (可选，如 EPSG:4549；地理坐标建议填写)</span><input type="text" data-adv-tf="crs" value="${esc(ds.crs)}" placeholder="留空使用源坐标系"></label>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn" data-adv-tf-preview ${sel ? "" : "disabled"}>生成预览</button>
            <button type="button" class="gw-efp-btn primary" data-adv-tf-apply ${sel ? "" : "disabled"}>应用到草稿</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(panelId, titles[kind], sel ? `已选 ${sel.fids.length}` : "就绪", body, foot);
    bindCommonActions(host, panelId);

    host.querySelectorAll("[data-adv-tf]").forEach(inp => {
      const sync = () => {
        ds[inp.dataset.advTf] = inp.value;
        if (inp.dataset.advTf === "method") renderSimpleTransformPanel(kind);
      };
      inp.addEventListener("input", sync);
      inp.addEventListener("change", sync);
    });

    host.querySelectorAll("[data-adv-preset-val]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (kind === "rotate") ds.angle = btn.dataset.advPresetVal;
        else ds.factor = btn.dataset.advPresetVal;
        renderSimpleTransformPanel(kind);
      });
    });

    host.querySelector("[data-adv-anchor-center]")?.addEventListener("click", async () => {
      if (!sel) return say("请先选择要素", true);
      const rows = await fetchSelectedRows(sel.layer, sel.fids);
      const b = geomBoundsOfRows(rows);
      if (!b) return;
      ds.anchorX = ((b[0] + b[2]) / 2).toFixed(6);
      ds.anchorY = ((b[1] + b[3]) / 2).toFixed(6);
      renderSimpleTransformPanel(kind);
    });

    host.querySelector("[data-adv-anchor-pick]")?.addEventListener("click", () => {
      startAdvDraw({ kind: "pick-anchor", panelId });
      say("请在地图上单击设置基点");
    });

    const buildParams = async () => {
      if (!sel) throw new Error("请先选择目标要素");
      const rows = await fetchSelectedRows(sel.layer, sel.fids);
      const b = geomBoundsOfRows(rows);
      if (!b) throw new Error("所选要素没有有效几何");
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
      const ax = ds.anchorX !== "" && Number.isFinite(Number(ds.anchorX)) ? Number(ds.anchorX) : cx;
      const ay = ds.anchorY !== "" && Number.isFinite(Number(ds.anchorY)) ? Number(ds.anchorY) : cy;
      const params = { fids: sel.fids, anchorX: ax, anchorY: ay, operationCRS: (ds.crs || "").trim() };
      if (kind === "move") {
        params.dx = Number(ds.dx) || 0;
        params.dy = Number(ds.dy) || 0;
        return { op: "move", params };
      }
      if (kind === "moveTo") {
        const v1 = Number(ds.p1) || 0, v2 = Number(ds.p2) || 0;
        if (ds.method === "absolute") { params.dx = v1 - cx; params.dy = v2 - cy; }
        else if (ds.method === "delta") { params.dx = v1; params.dy = v2; }
        else {
          const rad = (v1 * Math.PI) / 180;
          params.dx = Math.sin(rad) * v2;
          params.dy = Math.cos(rad) * v2;
        }
        return { op: "move", params };
      }
      if (kind === "rotate") {
        params.angle = Number(ds.angle) || 0;
        return { op: "rotate", params };
      }
      const factor = Number(ds.factor);
      if (!Number.isFinite(factor) || factor <= 0) throw new Error("缩放比例必须大于 0");
      params.scaleX = factor;
      params.scaleY = factor;
      return { op: "scale", params };
    };

    host.querySelector("[data-adv-tf-preview]")?.addEventListener("click", async () => {
      try {
        const { op, params } = await buildParams();
        const res = await ed().previewTransformDirect(sel.layer, op, params);
        showPreviewGeometries((res?.rows || []).map(r => r.displayGeometry).filter(Boolean), "#0ea5e9");
        say(`已生成 ${res?.rows?.length || 0} 个要素的预览`);
      } catch (err) {
        say(err?.message || "预览失败", true);
      }
    });

    host.querySelector("[data-adv-tf-apply]")?.addEventListener("click", async () => {
      try {
        const { op, params } = await buildParams();
        clearPreviewOverlay();
        await ed().applyTransformDirect(sel.layer, op, params);
        say(`已完成${titles[kind]}并写入草稿（支持撤销）`);
      } catch (err) {
        say(err?.message || "执行变换失败", true);
      }
    });
  }

  /* ── 7. 移动至 (editor-move-to) — 2-Pane Fixed Card Layout ─────────────── */
  function renderMoveToPanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const mt = stateFor().moveTo;
    const groups = editableSelections();
    if (!mt.targetLayerId || !groups.some(gr => gr.layer.id === mt.targetLayerId)) {
      mt.targetLayerId = groups[0]?.layer.id || null;
      mt.excludedFids.clear();
    }
    const sel = groups.find(gr => gr.layer.id === mt.targetLayerId) || null;
    const activeFids = sel ? sel.fids.filter(id => !mt.excludedFids.has(String(id))) : [];
    const excludedCount = sel ? (sel.fids.length - activeFids.length) : 0;
    const isPicking = activeDraw?.kind === "pick-moveto" && window.GWInteraction?.activeTool === ADV_DRAW_TOOL;

    const prevChips = host.querySelector("[data-mt-chips]");
    if (prevChips) mt.chipScrollLeft = prevChips.scrollLeft;

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可按绝对坐标、增量或方位距离精确移动选中的要素。");
    } else {
      const layerChipsHtml = groups.length > 1
        ? `<div class="gw-eattr-chips" data-mt-chips style="flex:none;padding:2px 0 4px">
            ${groups.map(gr => `
              <button type="button" class="gw-eattr-chip ${gr.layer.id === mt.targetLayerId ? "active" : ""}" data-mt-layer="${esc(gr.layer.id)}">
                <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
                <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
                <span class="gw-eattr-chip-cnt">${gr.fids.length}</span>
              </button>`).join("")}
          </div>`
        : "";

      const featListHtml = activeFids.length
        ? `<div class="gw-efp-pane-scroll">
            ${activeFids.slice(0, 120).map(fid => `
              <div class="gw-efp-layer-item" data-mt-target="${esc(fid)}" data-gw-tip-desc="单击平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(sel.layer.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(fid)} · ${esc(sel.layer.name)}</span>
                <button type="button" class="gw-efp-vis-btn" data-mt-drop="${esc(fid)}" data-gw-tip-desc="移出本次移动">×</button>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      const lbl1 = mt.method === "absolute" ? "目标 X" : mt.method === "delta" ? "增量 ΔX" : "方位角 (°)";
      const lbl2 = mt.method === "absolute" ? "目标 Y" : mt.method === "delta" ? "增量 ΔY" : "距离 (m)";

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">待移动要素（${activeFids.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              ${excludedCount > 0 ? `<button type="button" class="gw-efp-btn sm" data-mt-restore>恢复(${excludedCount})</button>` : ""}
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${groups.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${layerChipsHtml}
          ${featListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-fixed">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">定位方式</span>
            <div class="gw-eattr-seg" style="margin-left:auto">
              <button type="button" class="${mt.method === "absolute" ? "active" : ""}" data-mt-method="absolute" style="height:21px;padding:0 7px;font-size:10.5px">绝对坐标</button>
              <button type="button" class="${mt.method === "delta" ? "active" : ""}" data-mt-method="delta" style="height:21px;padding:0 7px;font-size:10.5px">增量</button>
              <button type="button" class="${mt.method === "direction" ? "active" : ""}" data-mt-method="direction" style="height:21px;padding:0 7px;font-size:10.5px">方位距离</button>
            </div>
          </div>
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>${lbl1}</span><input type="number" step="any" data-mt-in="p1" value="${esc(mt.p1)}" placeholder="0"></label>
            <label class="gw-efp-field"><span>${lbl2}</span><input type="number" step="any" data-mt-in="p2" value="${esc(mt.p2)}" placeholder="0"></label>
          </div>
          ${mt.method === "absolute" ? `
            <div class="gw-efp-btn-row" style="margin-top:2px">
              <button type="button" class="gw-efp-btn sm ${isPicking ? "primary" : ""}" data-mt-pick ${activeFids.length ? "" : "disabled"}>${isPicking ? "请在地图单击目标点..." : "地图拾取目标点"}</button>
              <button type="button" class="gw-efp-btn sm" data-mt-center ${activeFids.length ? "" : "disabled"}>填入当前中心</button>
            </div>` : ""}
          <label class="gw-efp-field" style="margin-top:2px"><span>操作坐标系（可选，留空用源坐标系）</span><input type="text" data-mt-in="crs" value="${esc(mt.crs)}" placeholder="如 EPSG:4549"></label>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn" data-mt-preview ${activeFids.length ? "" : "disabled"}>预览移动</button>
            <button type="button" class="gw-efp-btn primary" data-mt-apply ${activeFids.length ? "" : "disabled"}>应用移动</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.moveTo, "移动至", isPicking ? "拾取中" : (activeFids.length ? `已选 ${activeFids.length}` : "就绪"), body, foot, isPicking, isEditing);
    bindCommonActions(host, PANEL_IDS.moveTo);

    const chipsEl = host.querySelector("[data-mt-chips]");
    if (chipsEl) chipsEl.scrollLeft = mt.chipScrollLeft;

    host.querySelectorAll("[data-mt-layer]").forEach(chip => {
      chip.addEventListener("click", () => {
        if (chipsEl) mt.chipScrollLeft = chipsEl.scrollLeft;
        mt.targetLayerId = chip.dataset.mtLayer;
        mt.excludedFids.clear();
        clearPreviewOverlay();
        renderMoveToPanel();
      });
    });

    host.querySelectorAll("[data-mt-target]").forEach(el => {
      el.addEventListener("click", async e => {
        if (e.target.closest("[data-mt-drop]") || !sel) return;
        try {
          const rows = await fetchSelectedRows(sel.layer, [el.dataset.mtTarget]);
          const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
          if (dg) smoothFlyToGeometry(dg);
        } catch (_) { /* ignore */ }
      });
    });

    host.querySelectorAll("[data-mt-drop]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        mt.excludedFids.add(String(btn.dataset.mtDrop));
        clearPreviewOverlay();
        renderMoveToPanel();
      });
    });

    host.querySelector("[data-mt-restore]")?.addEventListener("click", () => {
      mt.excludedFids.clear();
      clearPreviewOverlay();
      renderMoveToPanel();
    });

    host.querySelectorAll("[data-mt-method]").forEach(btn => {
      btn.addEventListener("click", () => {
        mt.method = btn.dataset.mtMethod;
        if (isPicking) stopAdvDraw();
        renderMoveToPanel();
      });
    });

    host.querySelectorAll("[data-mt-in]").forEach(inp => {
      const sync = () => { mt[inp.dataset.mtIn] = inp.value; };
      inp.addEventListener("input", sync);
      inp.addEventListener("change", sync);
    });

    host.querySelector("[data-mt-pick]")?.addEventListener("click", () => {
      if (isPicking) { stopAdvDraw(); renderMoveToPanel(); return; }
      startAdvDraw({ kind: "pick-moveto", panelId: PANEL_IDS.moveTo });
      say("请在地图上单击设置目标移动位置");
    });

    host.querySelector("[data-mt-center]")?.addEventListener("click", async () => {
      if (!sel || !activeFids.length) return;
      try {
        const rows = await fetchSelectedRows(sel.layer, activeFids);
        const b = geomBoundsOfRows(rows);
        if (!b) return say("所选要素没有有效几何", true);
        mt.p1 = ((b[0] + b[2]) / 2).toFixed(6);
        mt.p2 = ((b[1] + b[3]) / 2).toFixed(6);
        renderMoveToPanel();
      } catch (err) {
        say(err?.message || "读取中心坐标失败", true);
      }
    });

    const buildMoveToParams = async () => {
      if (!sel || !activeFids.length) throw new Error("请先选择待移动要素");
      const rows = await fetchSelectedRows(sel.layer, activeFids);
      const srcBounds = geomBoundsOfRows(rows);
      if (!srcBounds) throw new Error("所选要素没有有效几何");
      const cx = (srcBounds[0] + srcBounds[2]) / 2, cy = (srcBounds[1] + srcBounds[3]) / 2;
      const isProjected = Math.abs(cx) > 180 || Math.abs(cy) > 90;
      const v1 = Number(mt.p1), v2 = Number(mt.p2);
      if (!Number.isFinite(v1) || !Number.isFinite(v2)) throw new Error("请填写有效的移动数值");
      const params = { fids: activeFids, anchorX: cx, anchorY: cy, operationCRS: (mt.crs || "").trim() };
      if (mt.method === "absolute") {
        if (isProjected && Math.abs(v1) <= 180 && Math.abs(v2) <= 90) {
          // User picked WGS84 (lng, lat) on map while layer is in projected meters
          const dispBounds = geomBoundsOfRows(rows.map(r => ({ geometry: r.displayGeometry || r.geometry })));
          const wCx = dispBounds ? (dispBounds[0] + dispBounds[2]) / 2 : v1;
          const wCy = dispBounds ? (dispBounds[1] + dispBounds[3]) / 2 : v2;
          const cosLat = Math.cos((wCy * Math.PI) / 180) || 1;
          params.dx = (v1 - wCx) * 111320 * cosLat;
          params.dy = (v2 - wCy) * 110540;
        } else {
          params.dx = v1 - cx;
          params.dy = v2 - cy;
        }
      } else if (mt.method === "delta") {
        params.dx = v1;
        params.dy = v2;
      } else {
        if (v2 < 0) throw new Error("移动距离不能为负");
        const rad = (v1 * Math.PI) / 180;
        params.dx = Math.sin(rad) * v2;
        params.dy = Math.cos(rad) * v2;
      }
      return params;
    };

    host.querySelector("[data-mt-preview]")?.addEventListener("click", async () => {
      try {
        const params = await buildMoveToParams();
        const res = await ed().previewTransformDirect(sel.layer, "move", params);
        showPreviewGeometries((res?.rows || []).map(r => r.displayGeometry).filter(Boolean), "#0ea5e9");
        say(`已生成 ${res?.rows?.length || 0} 个要素的移动预览`);
      } catch (err) {
        say(err?.message || "移动预览失败", true);
      }
    });

    host.querySelector("[data-mt-apply]")?.addEventListener("click", async () => {
      try {
        const params = await buildMoveToParams();
        clearPreviewOverlay();
        await ed().applyTransformDirect(sel.layer, "move", params);
        say(`已移动 ${activeFids.length} 个要素到目标位置（支持撤销）`);
        renderMoveToPanel();
      } catch (err) {
        say(err?.message || "移动执行失败", true);
      }
    });
  }

  /* ── 8. 对齐要素 (editor-align) — 3-Pane Fixed Card Layout ─────────────── */
  function renderAlignPanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const layers = spatialEditableLayers();
    const allVec = (st()?.layers || []).filter(l => l.kind !== "raster" && l.kind !== "table");
    const ds = stateFor().align;
    const allSelected = window.GWSystem?.selected || [];
    const selCountByLayer = id => allSelected.filter(s => s.layer?.id === id).length;
    if (!ds.inputLayerId || !layers.some(l => l.id === ds.inputLayerId)) {
      ds.inputLayerId = (layers.find(l => selCountByLayer(l.id) > 0) || layers[0])?.id || null;
    }
    if (!ds.refLayerId || !allVec.some(l => l.id === ds.refLayerId)) {
      ds.refLayerId = (allVec.find(l => l.id !== ds.inputLayerId && selCountByLayer(l.id) > 0)
        || allVec.find(l => l.id !== ds.inputLayerId)
        || allVec[0])?.id || null;
    }

    const inLayer = layers.find(l => l.id === ds.inputLayerId) || null;
    const refLayer = allVec.find(l => l.id === ds.refLayerId) || null;
    const inSel = inLayer ? allSelected.filter(s => s.layer?.id === inLayer.id) : [];
    const refSel = refLayer ? allSelected.filter(s => s.layer?.id === refLayer.id) : [];

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可将输入图层的选中要素节点对齐到参考图层的边界或节点。");
    } else {
      const inListHtml = inSel.length
        ? `<div class="gw-efp-pane-scroll">
            ${inSel.slice(0, 80).map(s => `
              <div class="gw-efp-layer-item" data-align-loc="in:${esc(s.feature?.id)}" data-gw-tip-desc="单击平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(inLayer.color || "#0ea5e9")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(s.feature?.id)} · ${esc(inLayer.name)}</span>
                <span class="gw-efp-geom-tag">输入</span>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      const refListHtml = refSel.length
        ? `<div class="gw-efp-pane-scroll">
            ${refSel.slice(0, 80).map(s => `
              <div class="gw-efp-layer-item" data-align-loc="ref:${esc(s.feature?.id)}" data-gw-tip-desc="单击平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(refLayer.color || "#10b981")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(s.feature?.id)} · ${esc(refLayer.name)}</span>
                <span class="gw-efp-geom-tag">参考</span>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">待对齐目标（${inSel.length}）</span>
            <select data-adv-align="inputLayerId" style="margin-left:auto;max-width:118px;height:22px;border-radius:5px;padding:0 5px;border:1px solid var(--gw-line,#344c63);background:var(--gw-input,#132438);color:var(--gw-text,#e6eef8);font-size:11px">
              ${layers.map(l => `<option value="${esc(l.id)}" ${l.id === ds.inputLayerId ? "selected" : ""}>${esc(l.name)}</option>`).join("")}
            </select>
            <button type="button" class="gw-efp-btn sm" data-adv-select>选择</button>
          </div>
          ${inListHtml}
        </div>
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">参考基准（${refSel.length}）</span>
            <select data-adv-align="refLayerId" style="margin-left:auto;max-width:146px;height:22px;border-radius:5px;padding:0 5px;border:1px solid var(--gw-line,#344c63);background:var(--gw-input,#132438);color:var(--gw-text,#e6eef8);font-size:11px">
              ${allVec.map(l => `<option value="${esc(l.id)}" ${l.id === ds.refLayerId ? "selected" : ""}>${esc(l.name)}</option>`).join("")}
            </select>
          </div>
          ${refListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-fixed">
          <div class="gw-efp-field-grid">
            <label class="gw-efp-field"><span>对齐容差 (米)</span><input type="number" step="0.5" min="0.1" data-adv-align="tolerance" value="${esc(ds.tolerance)}"></label>
            <label class="gw-efp-field"><span>对齐策略</span>
              <select data-adv-align="behavior">
                <option value="prefer_nodes_insert" ${ds.behavior === "prefer_nodes_insert" ? "selected" : ""}>优先节点，贴边</option>
                <option value="prefer_nodes_no_insert" ${ds.behavior === "prefer_nodes_no_insert" ? "selected" : ""}>仅吸附参考节点</option>
                <option value="prefer_closest_insert" ${ds.behavior === "prefer_closest_insert" ? "selected" : ""}>优先最近边界点</option>
                <option value="endpoints_only" ${ds.behavior === "endpoints_only" ? "selected" : ""}>仅对齐线端点</option>
              </select>
            </label>
          </div>
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${ds.preview ? "is-live" : ""}"></span>
            <span>${ds.preview ? `预览命中 ${ds.preview.changedFeatures} 个要素，共调整 ${ds.preview.movedVertices} 个节点。` : "分别选中待对齐要素与参考要素后执行预览或对齐。"}</span>
          </div>
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn" data-adv-align-preview ${inSel.length && refSel.length ? "" : "disabled"}>预览对齐</button>
            <button type="button" class="gw-efp-btn primary" data-adv-align-apply ${inSel.length && refSel.length ? "" : "disabled"}>应用对齐</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.align, "对齐要素", ds.preview ? `命中 ${ds.preview.changedFeatures} 要素` : "就绪", body, foot, Boolean(ds.preview), isEditing);
    bindCommonActions(host, PANEL_IDS.align);

    host.querySelectorAll("[data-adv-align]").forEach(el => {
      el.addEventListener("change", () => {
        ds[el.dataset.advAlign] = el.value;
        ds.preview = null;
        clearPreviewOverlay();
        renderAlignPanel();
      });
    });

    host.querySelectorAll("[data-align-loc]").forEach(el => {
      el.addEventListener("click", async () => {
        const [side, fid] = (el.dataset.alignLoc || "").split(":");
        const lyr = side === "in" ? inLayer : refLayer;
        if (!lyr || !fid) return;
        try {
          if (ed()?.entryFor?.(lyr)) {
            const rows = await fetchSelectedRows(lyr, [fid]);
            const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
            if (dg) smoothFlyToGeometry(dg);
          } else {
            const hit = (side === "in" ? inSel : refSel).find(s => String(s.feature?.id) === fid);
            if (hit?.feature?.geometry) smoothFlyToGeometry(hit.feature.geometry);
          }
        } catch (_) { /* ignore */ }
      });
    });

    const computeAlign = async () => {
      if (!inLayer || !refLayer) throw new Error("请选择有效的输入图层和参考图层");
      if (!inSel.length) throw new Error(`请在输入图层「${inLayer.name}」中选中至少 1 个要素`);
      if (!refSel.length) throw new Error(`请在参考图层「${refLayer.name}」中选中至少 1 个参考要素`);

      const inRows = await fetchSelectedRows(inLayer, inSel.map(s => String(s.feature.id)));
      let refGeoms = [];
      if (ed()?.entryFor?.(refLayer)) {
        const refRows = await fetchSelectedRows(refLayer, refSel.map(s => String(s.feature.id)));
        refGeoms = refRows.map(r => r.displayGeometry || r.geometry).filter(Boolean);
      } else {
        for (const s of refSel) {
          if (s.feature?.geometry) {
            refGeoms.push(s.feature.geometry);
          } else if (refLayer.nativeRegistration?.id && s.feature?.id != null) {
            try {
              const orig = await window.GWSystem.api(
                "/api/gis-v2/features/" + refLayer.nativeRegistration.id + "/" + encodeURIComponent(String(s.feature.id))
              );
              if (orig?.geometry) refGeoms.push(orig.geometry);
            } catch (_) { /* ignore */ }
          }
        }
      }
      if (!refGeoms.length) throw new Error("参考要素缺少几何信息（请单击地图重新选中参考要素）");

      const res = await runGeomOp("align", {
        targets: inRows.map(r => ({ fid: r.fid, geometry: r.displayGeometry || r.geometry })).filter(r => r.geometry),
        references: refGeoms,
        toleranceMeters: Number(ds.tolerance) || 5,
        behavior: ds.behavior
      });
      return { inLayer, res };
    };

    host.querySelector("[data-adv-align-preview]")?.addEventListener("click", async () => {
      try {
        const { res } = await computeAlign();
        ds.preview = res;
        showPreviewGeometries((res.results || []).map(r => r.geometry), "#10b981");
        say(`预览完成：共调整 ${res.changedFeatures} 个要素的 ${res.movedVertices} 个节点`);
        renderAlignPanel();
      } catch (err) {
        say(err?.message || "对齐计算失败", true);
      }
    });

    host.querySelector("[data-adv-align-apply]")?.addEventListener("click", async () => {
      try {
        const { inLayer: il, res } = await computeAlign();
        if (!res.results?.length) return say("容差范围内没有需要移动的节点");
        clearPreviewOverlay();
        for (const item of res.results) {
          await ed().replaceGeometryDirect(il, item.fid, item.geometry);
        }
        ds.preview = null;
        say(`已对齐 ${res.changedFeatures} 个要素（${res.movedVertices} 个节点），已写入草稿`);
        renderAlignPanel();
      } catch (err) {
        say(err?.message || "对齐执行失败", true);
      }
    });
  }

  /* ── 11. 控制点变换 (editor-transform) — 2-Pane Fixed Card Layout ──────── */
  async function solveTransformPreview() {
    const ds = stateFor().transform;
    const min = ds.method === "affine" ? 3 : 2;
    if (ds.links.length < min) {
      ds.rms = null;
      ds.residuals = [];
      return;
    }
    try {
      const res = await runGeomOp("transform", { method: ds.method, links: ds.links, solveOnly: true });
      ds.rms = res.rms;
      ds.residuals = res.residuals || [];
    } catch (_) {
      ds.rms = null;
    }
  }

  function renderTransformPanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const ds = stateFor().transform;
    const groups = editableSelections();
    if (!ds.targetLayerId || !groups.some(gr => gr.layer.id === ds.targetLayerId)) {
      ds.targetLayerId = groups[0]?.layer.id || null;
    }
    const sel = groups.find(gr => gr.layer.id === ds.targetLayerId) || null;
    const activeFids = sel ? sel.fids : [];
    const isLive = activeDraw?.kind === "transform-link" && window.GWInteraction?.activeTool === ADV_DRAW_TOOL;
    const minLinks = ds.method === "affine" ? 3 : 2;

    const prevChips = host.querySelector("[data-tf-chips]");
    if (prevChips) ds.chipScrollLeft = prevChips.scrollLeft;

    if (isEditing && ds.links.length) {
      showTransformLinksOverlay(ds.links, ds.activeLinkIdx);
    } else {
      clearLinkOverlay();
    }

    let body = "";
    let foot = "";
    if (!isEditing) {
      body = emptyEditingHtml("开启编辑后，可通过添加源点→目标点控制链接对选中要素执行空间变换。");
    } else {
      const layerChipsHtml = groups.length > 1
        ? `<div class="gw-eattr-chips" data-tf-chips style="flex:none;padding:2px 0 4px">
            ${groups.map(gr => `
              <button type="button" class="gw-eattr-chip ${gr.layer.id === ds.targetLayerId ? "active" : ""}" data-tf-layer="${esc(gr.layer.id)}">
                <span class="gw-eattr-chip-dot" style="background:${esc(gr.layer.color || "#197cae")}"></span>
                <span class="gw-eattr-chip-name">${esc(gr.layer.name)}</span>
                <span class="gw-eattr-chip-cnt">${gr.fids.length}</span>
              </button>`).join("")}
          </div>`
        : "";

      const featListHtml = activeFids.length
        ? `<div class="gw-efp-pane-scroll">
            ${activeFids.slice(0, 120).map(fid => `
              <div class="gw-efp-layer-item" data-tf-target="${esc(fid)}" data-gw-tip-desc="单击平滑定位">
                <span class="gw-efp-layer-dot" style="background:${esc(sel.layer.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name">FID ${esc(fid)} · ${esc(sel.layer.name)}</span>
                <span class="gw-efp-geom-tag">${sel.layer.kind === "point" ? "点" : sel.layer.kind === "line" ? "线" : "面"}</span>
              </div>`).join("")}
          </div>`
        : '<div class="gw-efp-pane-scroll"></div>';

      const linksTableHtml = `<div class="gw-eattr-detail-body" style="flex:1;min-height:0;overflow:auto;margin:4px -10px -9px;border-radius:0 0 8px 8px">
            <table class="gw-eattr-table gw-eattr-table-geom">
              <thead><tr><th style="width:32px">#</th><th>源 → 目标</th><th style="width:52px">残差</th><th style="width:26px"></th></tr></thead>
              <tbody>
                ${ds.links.map((lk, i) => `
                  <tr class="${i === ds.activeLinkIdx ? "selected" : ""}" data-adv-cp-row="${i}" data-gw-tip-desc="单击定位该控制链接">
                    <td>${i + 1}</td>
                    <td style="font-size:10.5px;white-space:nowrap">${lk.src[0].toFixed(4)},${lk.src[1].toFixed(4)} → ${lk.dst[0].toFixed(4)},${lk.dst[1].toFixed(4)}</td>
                    <td>${ds.residuals[i] != null ? ds.residuals[i] + "m" : "—"}</td>
                    <td style="padding:2px"><button type="button" class="gw-efp-vis-btn" data-adv-cp-del="${i}" data-gw-tip-desc="删除链接">×</button></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>`;

      body = `
        <div class="gw-efp-sel-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-sel-title">待变换要素（${activeFids.length}）</span>
            <div style="margin-left:auto;display:flex;gap:4px">
              <button type="button" class="gw-efp-btn sm" data-adv-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-adv-clear ${groups.length ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${layerChipsHtml}
          ${featListHtml}
        </div>
        <div class="gw-efp-opt-card gw-efp-pane is-grow">
          <div class="gw-efp-card-head">
            <span class="gw-efp-opt-label">控制点链接（${ds.links.length}）</span>
            <div class="gw-eattr-seg" style="margin-left:auto">
              <button type="button" class="${ds.method === "similarity" ? "active" : ""}" data-adv-cp-method="similarity" style="height:21px;padding:0 7px;font-size:10.5px">相似 ≥2</button>
              <button type="button" class="${ds.method === "affine" ? "active" : ""}" data-adv-cp-method="affine" style="height:21px;padding:0 7px;font-size:10.5px">仿射 ≥3</button>
            </div>
          </div>
          <div class="gw-efp-btn-row" style="flex:none;align-items:center">
            <button type="button" class="gw-efp-btn sm ${isLive ? "primary" : ""}" data-adv-cp-add>${isLive ? (ds.pendingSrc ? "请点选目标点..." : "请点选源点...") : "添加控制链接"}</button>
            <button type="button" class="gw-efp-btn sm" data-adv-cp-clear ${ds.links.length ? "" : "disabled"}>清空</button>
            <span class="gw-efp-geom-tag" style="margin-left:auto">RMS: ${ds.rms != null ? ds.rms + " m" : "—"}</span>
          </div>
          ${linksTableHtml}
        </div>`;

      foot = `
        <div class="gw-efp-foot">
          <div class="gw-efp-btn-row">
            <button type="button" class="gw-efp-btn" data-adv-cp-preview ${activeFids.length && ds.links.length >= minLinks ? "" : "disabled"}>预览变换</button>
            <button type="button" class="gw-efp-btn primary" data-adv-cp-apply ${activeFids.length && ds.links.length >= minLinks ? "" : "disabled"}>应用变换</button>
          </div>
        </div>`;
    }

    host.innerHTML = wrapPanel(PANEL_IDS.transform, "控制点变换", isLive ? "拾取链接中" : (ds.rms != null ? `RMS ${ds.rms}m` : "就绪"), body, foot, isLive, isEditing);
    bindCommonActions(host, PANEL_IDS.transform);

    const chipsEl = host.querySelector("[data-tf-chips]");
    if (chipsEl) chipsEl.scrollLeft = ds.chipScrollLeft;

    host.querySelectorAll("[data-tf-layer]").forEach(chip => {
      chip.addEventListener("click", () => {
        if (chipsEl) ds.chipScrollLeft = chipsEl.scrollLeft;
        ds.targetLayerId = chip.dataset.tfLayer;
        clearPreviewOverlay();
        renderTransformPanel();
      });
    });

    host.querySelectorAll("[data-tf-target]").forEach(el => {
      el.addEventListener("click", async () => {
        if (!sel) return;
        try {
          const rows = await fetchSelectedRows(sel.layer, [el.dataset.tfTarget]);
          const dg = rows[0]?.displayGeometry || rows[0]?.geometry;
          if (dg) smoothFlyToGeometry(dg);
        } catch (_) { /* ignore */ }
      });
    });

    host.querySelectorAll("[data-adv-cp-method]").forEach(btn => {
      btn.addEventListener("click", async () => {
        ds.method = btn.dataset.advCpMethod;
        await solveTransformPreview();
        renderTransformPanel();
      });
    });

    host.querySelector("[data-adv-cp-add]")?.addEventListener("click", () => {
      if (isLive) { stopAdvDraw(); renderTransformPanel(); return; }
      ds.pendingSrc = null;
      startAdvDraw({ kind: "transform-link", panelId: PANEL_IDS.transform });
    });

    host.querySelector("[data-adv-cp-clear]")?.addEventListener("click", () => {
      ds.links = []; ds.pendingSrc = null; ds.rms = null; ds.residuals = []; ds.activeLinkIdx = -1;
      clearPreviewOverlay();
      clearLinkOverlay();
      renderTransformPanel();
    });

    host.querySelectorAll("[data-adv-cp-row]").forEach(tr => {
      tr.addEventListener("click", e => {
        if (e.target.closest("[data-adv-cp-del]")) return;
        const idx = Number(tr.dataset.advCpRow);
        const lk = ds.links[idx];
        if (!lk) return;
        ds.activeLinkIdx = idx;
        showTransformLinksOverlay(ds.links, idx);
        smoothFlyToGeometry({ type: "LineString", coordinates: [lk.src, lk.dst] });
        renderTransformPanel();
      });
    });

    host.querySelectorAll("[data-adv-cp-del]").forEach(btn => {
      btn.addEventListener("click", async e => {
        e.stopPropagation();
        ds.links.splice(Number(btn.dataset.advCpDel), 1);
        ds.activeLinkIdx = -1;
        await solveTransformPreview();
        renderTransformPanel();
      });
    });

    const runCP = async () => {
      const rows = await fetchSelectedRows(sel.layer, activeFids);
      return runGeomOp("transform", {
        method: ds.method,
        links: ds.links,
        targets: rows.map(r => ({ fid: r.fid, geometry: r.displayGeometry || r.geometry })).filter(r => r.geometry)
      });
    };

    host.querySelector("[data-adv-cp-preview]")?.addEventListener("click", async () => {
      try {
        const res = await runCP();
        ds.rms = res.rms; ds.residuals = res.residuals || [];
        showPreviewGeometries((res.results || []).map(r => r.geometry), "#0ea5e9");
        say(`预览成功 · RMS 残差 ${res.rms} m`);
        renderTransformPanel();
      } catch (err) {
        say(err?.message || "变换预览失败", true);
      }
    });

    host.querySelector("[data-adv-cp-apply]")?.addEventListener("click", async () => {
      try {
        const res = await runCP();
        clearPreviewOverlay();
        for (const item of (res.results || [])) {
          await ed().replaceGeometryDirect(sel.layer, item.fid, item.geometry);
        }
        say(`已完成控制点变换（RMS ${res.rms} m），已写入草稿`);
        renderTransformPanel();
      } catch (err) {
        say(err?.message || "控制点变换失败", true);
      }
    });
  }

  /* ── Direct Interactive Map Tools (Move / Rotate / Scale — NO Right Panel) ─ */
  const DIRECT_TOOL_IDS = { move: "editor-move", rotate: "editor-rotate", scale: "editor-scale" };
  const EARTH_R = 6378137.0;
  const MAX_LAT = 85.05112877980659;

  function wgsTo3857(lng, lat) {
    const cl = Math.max(-MAX_LAT, Math.min(MAX_LAT, Number(lat)));
    return [
      EARTH_R * ((Number(lng) * Math.PI) / 180),
      EARTH_R * Math.log(Math.tan(Math.PI / 4 + ((cl * Math.PI) / 180) / 2))
    ];
  }
  function m3857ToWgs(x, y) {
    return [
      ((Number(x) / EARTH_R) * 180) / Math.PI,
      ((2 * Math.atan(Math.exp(Number(y) / EARTH_R)) - Math.PI / 2) * 180) / Math.PI
    ];
  }
  function mapCoords(coords, fn) {
    if (!Array.isArray(coords)) return coords;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") return fn(coords[0], coords[1]);
    return coords.map(c => mapCoords(c, fn));
  }
  function transformGeoJSON3857(geom, fn3857) {
    if (!geom || !geom.coordinates) return geom;
    return {
      type: geom.type,
      coordinates: mapCoords(geom.coordinates, (lng, lat) => {
        const [mx, my] = wgsTo3857(lng, lat);
        const [nx, ny] = fn3857(mx, my);
        return m3857ToWgs(nx, ny);
      })
    };
  }

  let directState = null; // { mode, docId, items: [{layer, fid, geom}], anchor3857:[x,y], anchorWgs:[lng,lat], drag:null, submitting:false }
  let anchorOverlay = null;
  let hudEl = null;
  let dragSvg = null;
  let dragGroup = null;
  let dragRaf = 0;
  let pendingTransformCss = "";

  function clearDragSvg() {
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    pendingTransformCss = "";
    if (dragSvg) {
      dragSvg.remove();
      dragSvg = null;
      dragGroup = null;
    }
  }

  function buildDragSvgFromItems(items) {
    clearDragSvg();
    const container = mapObj()?.getContainer?.();
    const raw = rawMap();
    if (!container || !raw || !items?.length) return;
    const NS = "http://www.w3.org/2000/svg";
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "gw-direct-drag-svg");
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1150;overflow:hidden;";
    const grp = document.createElementNS(NS, "g");
    grp.style.willChange = "transform";

    const projRing = ring => {
      if (!Array.isArray(ring) || !ring.length) return "";
      const step = ring.length > 600 ? Math.ceil(ring.length / 600) : 1;
      let d = "";
      for (let i = 0; i < ring.length; i += step) {
        const pt = raw.project([ring[i][0], ring[i][1]]);
        d += (i === 0 ? "M" : "L") + pt.x.toFixed(1) + "," + pt.y.toFixed(1);
      }
      if (step > 1) {
        const last = ring[ring.length - 1];
        const pt = raw.project([last[0], last[1]]);
        d += "L" + pt.x.toFixed(1) + "," + pt.y.toFixed(1);
      }
      return d;
    };

    const addPolyPath = rings => {
      let d = "";
      for (const r of rings) {
        const seg = projRing(r);
        if (seg) d += seg + "Z ";
      }
      if (!d) return;
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      p.setAttribute("fill", "rgba(14,165,233,0.22)");
      p.setAttribute("stroke", "#0284c7");
      p.setAttribute("stroke-width", "2");
      p.setAttribute("stroke-dasharray", "6 4");
      p.setAttribute("fill-rule", "evenodd");
      grp.appendChild(p);
    };

    const addLinePath = coords => {
      const d = projRing(coords);
      if (!d) return;
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      p.setAttribute("fill", "none");
      p.setAttribute("stroke", "#0284c7");
      p.setAttribute("stroke-width", "2.4");
      p.setAttribute("stroke-dasharray", "6 4");
      grp.appendChild(p);
    };

    const addPointDot = coord => {
      const pt = raw.project([coord[0], coord[1]]);
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", pt.x.toFixed(1));
      c.setAttribute("cy", pt.y.toFixed(1));
      c.setAttribute("r", "5");
      c.setAttribute("fill", "rgba(14,165,233,0.35)");
      c.setAttribute("stroke", "#0284c7");
      c.setAttribute("stroke-width", "2");
      grp.appendChild(c);
    };

    for (const it of items) {
      const g0 = it.geom;
      if (!g0 || !g0.coordinates) continue;
      if (g0.type === "Polygon") addPolyPath(g0.coordinates);
      else if (g0.type === "MultiPolygon") g0.coordinates.forEach(addPolyPath);
      else if (g0.type === "LineString") addLinePath(g0.coordinates);
      else if (g0.type === "MultiLineString") g0.coordinates.forEach(addLinePath);
      else if (g0.type === "Point") addPointDot(g0.coordinates);
      else if (g0.type === "MultiPoint") g0.coordinates.forEach(addPointDot);
    }

    svg.appendChild(grp);
    container.appendChild(svg);
    dragSvg = svg;
    dragGroup = grp;
  }

  function scheduleDragSvgTransform(cssTransform) {
    pendingTransformCss = cssTransform;
    if (dragRaf) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (dragGroup) dragGroup.setAttribute("transform", pendingTransformCss);
    });
  }

  function clearAnchorOverlay() {
    if (anchorOverlay) {
      try { anchorOverlay.remove(); } catch (_) { /* ignore */ }
      anchorOverlay = null;
    }
  }
  function showAnchorDot(wgs) {
    clearAnchorOverlay();
    const map = mapObj();
    if (!map || !wgs) return;
    anchorOverlay = L.geoJSON(
      { type: "FeatureCollection", features: [{ type: "Feature", id: "adv-anchor", properties: {}, geometry: { type: "Point", coordinates: wgs } }] },
      { color: "#0284c7", fillColor: "#38bdf8", radius: 6.5, opacity: 1, fillOpacity: 0.95, weight: 2 }
    );
    anchorOverlay._gwEditorOverlay = true;
    anchorOverlay.addTo(map);
    anchorOverlay.bringToFront?.();
  }
  function hideDirectHud() {
    if (hudEl) hudEl.hidden = true;
  }
  function showDirectHud(text) {
    const stage = $("map-stage") || document.body;
    if (!hudEl || !hudEl.isConnected) {
      hudEl = document.createElement("div");
      hudEl.id = "gw-editor-direct-hud";
      hudEl.style.cssText = "position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:1200;pointer-events:none;padding:6px 13px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(15,23,42,.86);color:#f8fafc;box-shadow:0 6px 20px rgba(0,0,0,.22);border:1px solid rgba(56,189,248,.45);white-space:nowrap;font-variant-numeric:tabular-nums;";
      stage.appendChild(hudEl);
    }
    hudEl.textContent = text;
    hudEl.hidden = false;
  }

  function clearDirectVisuals() {
    clearDragSvg();
    clearPreviewOverlay();
    clearAnchorOverlay();
    hideDirectHud();
  }

  async function syncDirectContext(mode) {
    if (!directState || directState.mode !== mode) return;
    const sels = editableSelections();
    const items = [];
    for (const s of sels) {
      try {
        const rows = await fetchSelectedRows(s.layer, s.fids);
        for (const r of rows) {
          const geom = r.displayGeometry || r.geometry;
          if (geom) items.push({ layer: s.layer, fid: r.fid, geom });
        }
      } catch (_) { /* skip unavailable layer */ }
    }
    if (!directState || directState.mode !== mode) return;
    directState.items = items;
    clearAnchorOverlay();
    clearPreviewOverlay();
    if (!items.length) {
      const label = mode === "move" ? "移动要素" : mode === "rotate" ? "旋转" : "缩放";
      showDirectHud(`${label}：当前未选中可编辑要素，请先选择要素后再拖拽`);
      return;
    }
    // Compute metric bounding-box center in EPSG:3857
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      mapCoords(it.geom.coordinates, (lng, lat) => {
        const [mx, my] = wgsTo3857(lng, lat);
        if (mx < minX) minX = mx; if (my < minY) minY = my;
        if (mx > maxX) maxX = mx; if (my > maxY) maxY = my;
        return [lng, lat];
      });
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    directState.anchor3857 = [cx, cy];
    directState.anchorWgs = m3857ToWgs(cx, cy);
    if (mode === "rotate" || mode === "scale") {
      showAnchorDot(directState.anchorWgs);
    }
    if (mode === "move") {
      showDirectHud(`移动要素（已选 ${items.length} 个）：左键拖动平移，松开应用，Esc 退出`);
    } else if (mode === "rotate") {
      showDirectHud(`旋转（已选 ${items.length} 个）：左键拖动旋转，Alt+单击改锚点，按 A 输入角度，Esc 退出`);
    } else {
      showDirectHud(`缩放（已选 ${items.length} 个）：左键拖动缩放，Alt+单击改锚点，按 F 输入比例，Esc 退出`);
    }
  }

  function computeDirectTransformedGeoms(mode, anchor3857, param) {
    if (!directState?.items?.length) return [];
    const [ax, ay] = anchor3857;
    if (mode === "move") {
      const { dx, dy } = param;
      return directState.items.map(it => ({
        ...it,
        nextGeom: transformGeoJSON3857(it.geom, (x, y) => [x + dx, y + dy])
      }));
    }
    if (mode === "rotate") {
      const rad = (Number(param) * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      return directState.items.map(it => ({
        ...it,
        nextGeom: transformGeoJSON3857(it.geom, (x, y) => {
          const rx = x - ax, ry = y - ay;
          return [ax + rx * cos - ry * sin, ay + rx * sin + ry * cos];
        })
      }));
    }
    const factor = Number(param);
    return directState.items.map(it => ({
      ...it,
      nextGeom: transformGeoJSON3857(it.geom, (x, y) => [ax + (x - ax) * factor, ay + (y - ay) * factor])
    }));
  }

  async function commitDirectTransform(mode, param) {
    if (!directState || directState.submitting || !directState.items.length) return;
    const transformed = computeDirectTransformedGeoms(mode, directState.anchor3857, param);
    if (!transformed.length) return;
    directState.submitting = true;
    clearPreviewOverlay();
    try {
      for (const item of transformed) {
        await ed().replaceGeometryDirect(item.layer, item.fid, item.nextGeom);
      }
      const msg = mode === "move"
        ? `已移动 ${transformed.length} 个要素（ΔX ${param.dx.toFixed(2)}m, ΔY ${param.dy.toFixed(2)}m）`
        : mode === "rotate"
          ? `已旋转 ${transformed.length} 个要素（${Number(param).toFixed(2)}°）`
          : `已缩放 ${transformed.length} 个要素（${Number(param).toFixed(3)}×）`;
      say(msg + "，已写入草稿（支持撤销）");
      await syncDirectContext(mode);
    } catch (err) {
      say(err?.message || "几何变换提交失败", true);
    } finally {
      if (directState) directState.submitting = false;
    }
  }

  function registerDirectTools() {
    const specs = [
      ["move", DIRECT_TOOL_IDS.move, CMD.move, "移动要素", "move"],
      ["rotate", DIRECT_TOOL_IDS.rotate, CMD.rotate, "旋转", "grab"],
      ["scale", DIRECT_TOOL_IDS.scale, CMD.scale, "缩放", "nwse-resize"]
    ];
    for (const [mode, toolId, cmdId, label, cursor] of specs) {
      window.GWInteraction?.registerTool?.(toolId, {
        label: "编辑：" + label,
        mode: "editor",
        aliases: [cmdId],
        ownerCommand: cmdId,
        onActivate: () => {
          mapObj()?.dragging?.disable?.();
          rawMap()?.dragPan?.disable?.();
          rawMap()?.doubleClickZoom?.disable?.();
          const c = mapObj()?.getContainer?.();
          if (c) c.style.cursor = cursor;
          directState = { mode, docId: docId(), items: [], anchor3857: null, anchorWgs: null, drag: null, submitting: false };
          void syncDirectContext(mode);
        },
        onDeactivate: () => {
          directState = null;
          clearDirectVisuals();
          const c = mapObj()?.getContainer?.();
          if (c) c.style.cursor = "";
          mapObj()?.dragging?.enable?.();
          rawMap()?.dragPan?.enable?.();
          rawMap()?.doubleClickZoom?.enable?.();
        }
      });
    }
  }

  function ensureDirectPointer() {
    const container = mapObj()?.getContainer?.();
    if (!container || container.dataset.gwDirectPointer === "1") return;
    container.dataset.gwDirectPointer = "1";

    const isDirectActive = () => {
      if (!directState || directState.submitting || directState.docId !== docId()) return false;
      const cur = window.GWInteraction?.activeTool;
      return cur === DIRECT_TOOL_IDS[directState.mode];
    };

    const eventPos = e => {
      const raw = rawMap();
      if (!raw) return null;
      const box = container.getBoundingClientRect();
      const px = e.clientX - box.left;
      const py = e.clientY - box.top;
      const ll = raw.unproject([px, py]);
      return { px, py, wgs: [ll.lng, ll.lat], m: wgsTo3857(ll.lng, ll.lat) };
    };

    container.addEventListener("pointerdown", e => {
      if (!isDirectActive() || e.button !== 0) return;
      const pt = eventPos(e);
      if (!pt) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!directState.items.length) {
        say("请先选中可编辑要素，再进行拖拽操作", true);
        return;
      }
      if (e.altKey && (directState.mode === "rotate" || directState.mode === "scale")) {
        directState.anchor3857 = pt.m;
        directState.anchorWgs = pt.wgs;
        showAnchorDot(pt.wgs);
        say("已更新变换锚点位置");
        return;
      }
      const raw = rawMap();
      const anchorPx = directState.anchorWgs ? raw.project(directState.anchorWgs) : { x: pt.px, y: pt.py };
      if (directState.mode === "scale") {
        const d0 = Math.hypot(pt.m[0] - directState.anchor3857[0], pt.m[1] - directState.anchor3857[1]);
        if (d0 < 1e-4) {
          say("起始点与锚点重合，请在远离锚点处拖动缩放", true);
          return;
        }
        directState.drag = { startPx: [pt.px, pt.py], anchorPx: [anchorPx.x, anchorPx.y], startM: pt.m, startDist: d0, pointerId: e.pointerId, lastVal: 1.0 };
      } else if (directState.mode === "rotate") {
        const a0 = Math.atan2(pt.m[1] - directState.anchor3857[1], pt.m[0] - directState.anchor3857[0]);
        directState.drag = { startPx: [pt.px, pt.py], anchorPx: [anchorPx.x, anchorPx.y], startM: pt.m, startAng: a0, pointerId: e.pointerId, lastVal: 0.0 };
      } else {
        directState.drag = { startPx: [pt.px, pt.py], anchorPx: [anchorPx.x, anchorPx.y], startM: pt.m, pointerId: e.pointerId, lastVal: { dx: 0, dy: 0 } };
      }
      // Build screen-space SVG preview ONCE at pointerdown (60fps CSS transform during drag, zero MapLibre churn!)
      buildDragSvgFromItems(directState.items);
      if (e.isTrusted && container.setPointerCapture) {
        try { container.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }
    }, true);

    container.addEventListener("pointermove", e => {
      if (!isDirectActive() || !directState.drag || directState.drag.pointerId !== e.pointerId) return;
      const pt = eventPos(e);
      if (!pt) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const { mode, anchor3857, drag } = directState;
      const [axPx, ayPx] = drag.anchorPx;
      if (mode === "move") {
        const dxPx = pt.px - drag.startPx[0];
        const dyPx = pt.py - drag.startPx[1];
        const param = { dx: pt.m[0] - drag.startM[0], dy: pt.m[1] - drag.startM[1] };
        drag.lastVal = param;
        scheduleDragSvgTransform(`translate(${dxPx.toFixed(1)},${dyPx.toFixed(1)})`);
        showDirectHud(`移动中：ΔX ${param.dx.toFixed(2)} m · ΔY ${param.dy.toFixed(2)} m（松开应用，Esc 取消）`);
      } else if (mode === "rotate") {
        const ang = Math.atan2(pt.m[1] - anchor3857[1], pt.m[0] - anchor3857[0]);
        let deg = ((ang - drag.startAng) * 180) / Math.PI;
        if (deg > 180) deg -= 360;
        if (deg < -180) deg += 360;
        drag.lastVal = deg;
        scheduleDragSvgTransform(`translate(${axPx.toFixed(1)},${ayPx.toFixed(1)}) rotate(${(-deg).toFixed(2)}) translate(${(-axPx).toFixed(1)},${(-ayPx).toFixed(1)})`);
        showDirectHud(`旋转中：${deg >= 0 ? "+" : ""}${deg.toFixed(1)}°（松开应用，Esc 取消）`);
      } else {
        const d1 = Math.hypot(pt.m[0] - anchor3857[0], pt.m[1] - anchor3857[1]);
        const factor = Math.max(0.05, Math.min(50, d1 / drag.startDist));
        drag.lastVal = factor;
        scheduleDragSvgTransform(`translate(${axPx.toFixed(1)},${ayPx.toFixed(1)}) scale(${factor.toFixed(4)}) translate(${(-axPx).toFixed(1)},${(-ayPx).toFixed(1)})`);
        showDirectHud(`缩放中：${factor.toFixed(2)}×（松开应用，Esc 取消）`);
      }
    }, true);

    const endDrag = (e, commit) => {
      if (!isDirectActive() || !directState.drag || directState.drag.pointerId !== e.pointerId) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (container.hasPointerCapture?.(e.pointerId)) {
        try { container.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }
      const { mode, drag } = directState;
      const val = drag.lastVal;
      directState.drag = null;
      clearDragSvg();
      if (!commit) { void syncDirectContext(mode); return; }
      if (mode === "move" && Math.hypot(val.dx, val.dy) < 1e-4) return;
      if (mode === "rotate" && Math.abs(val) < 1e-4) return;
      if (mode === "scale" && Math.abs(val - 1) < 1e-4) return;
      void commitDirectTransform(mode, val);
    };
    container.addEventListener("pointerup", e => endDrag(e, true), true);
    container.addEventListener("pointercancel", e => endDrag(e, false), true);
  }

  document.addEventListener("keydown", e => {
    if (!directState || directState.submitting) return;
    const curTool = window.GWInteraction?.activeTool;
    if (curTool !== DIRECT_TOOL_IDS[directState.mode]) return;
    if (e.target.closest?.("input,textarea,select,[contenteditable]")) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopImmediatePropagation();
      if (directState.drag) {
        directState.drag = null;
        clearDragSvg();
        clearPreviewOverlay();
        void syncDirectContext(directState.mode);
      } else {
        window.GWInteraction?.setTool?.("select", { silent: true });
      }
      return;
    }
    if (directState.mode === "rotate" && e.key.toLowerCase() === "a") {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!directState.items.length) return say("请先选择要旋转的要素", true);
      void window.GWUI?.promptText?.({ title: "旋转要素", message: "输入逆时针旋转角度（度）：", defaultValue: "15" }).then((raw) => {
        if (raw == null || raw.trim() === "") return;
        const deg = Number(raw);
        if (!Number.isFinite(deg) || Math.abs(deg) < 1e-9) return;
        void commitDirectTransform("rotate", deg);
      });
      return;
    }
    if (directState.mode === "scale" && e.key.toLowerCase() === "f") {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!directState.items.length) return say("请先选择要缩放的要素", true);
      void window.GWUI?.promptText?.({ title: "等比缩放要素", message: "输入等比缩放因子（大于 0）：", defaultValue: "1.1" }).then((raw) => {
        if (raw == null || raw.trim() === "") return;
        const f = Number(raw);
        if (!Number.isFinite(f) || f <= 0 || Math.abs(f - 1) < 1e-9) return;
        void commitDirectTransform("scale", f);
      });
      return;
    }
  }, true);

  function activateDirectTool(mode) {
    if (!DIRECT_TOOL_IDS[mode]) return false;
    registerDirectTools();
    ensureDirectPointer();
    window.GWInteraction?.setTool?.(DIRECT_TOOL_IDS[mode], { silent: true });
    return true;
  }

  /* ── Panel Routing & GWRightDock Registration ───────────────────────────── */
  function renderPanelById(id) {
    switch (id) {
      case PANEL_IDS.vertices: return renderVerticesPanel();
      case PANEL_IDS.reshape: return renderReshapePanel();
      case PANEL_IDS.merge: return renderMergePanel();
      case PANEL_IDS.divide: return renderDividePanel();
      case PANEL_IDS.replace: return renderReplacePanel();
      case PANEL_IDS.moveTo: return renderMoveToPanel();
      case PANEL_IDS.align: return renderAlignPanel();
      case PANEL_IDS.transform: return renderTransformPanel();
      default: return;
    }
  }

  let refreshTimer = 0;
  function refreshVisiblePanel() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (directState && window.GWInteraction?.activeTool === DIRECT_TOOL_IDS[directState.mode] && !directState.drag && !directState.submitting) {
        void syncDirectContext(directState.mode);
      }
      for (const id of Object.values(PANEL_IDS)) {
        if (window.GWRightDock?.isPanelVisible?.(id)) renderPanelById(id);
      }
    }, 30);
  }

  function openByCommand(cmdId) {
    const key = Object.keys(CMD).find(k => CMD[k] === cmdId);
    if (!key) return false;
    if (DIRECT_TOOL_IDS[key]) return activateDirectTool(key);
    const panelId = PANEL_IDS[key];
    window.GWRightDock?.openPanel?.(panelId);
    return true;
  }

  function registerPanels() {
    if (!window.GWRightDock?.register) return;
    const defs = [
      [PANEL_IDS.vertices, "编辑折点", "拖拽或定位调整选中要素节点"],
      [PANEL_IDS.reshape, "修整要素", "绘制修整线修改线/面要素形状"],
      [PANEL_IDS.merge, "合并", "将多个同图层要素合并为单个要素"],
      [PANEL_IDS.divide, "分割", "按分割线切分线或面要素"],
      [PANEL_IDS.replace, "替换几何", "重绘几何替换选中要素形状"],
      [PANEL_IDS.moveTo, "移动至", "按绝对/增量/方位距离移动要素"],
      [PANEL_IDS.align, "对齐要素", "将要素节点对齐到参考几何"],
      [PANEL_IDS.transform, "控制点变换", "通过位移链接执行相似或仿射变换"]
    ];
    for (const [id, title, desc] of defs) {
      window.GWRightDock.register({
        id,
        title,
        desc,
        onRender: () => renderPanelById(id),
        onHide: () => {
          clearPreviewOverlay();
          clearLinkOverlay();
          clearReshapeDiscardOverlay();
          clearVertexFlash();
          if (activeDraw?.panelId === id) stopAdvDraw();
          if (id === PANEL_IDS.vertices && window.GWInteraction?.activeTool === "editor-vertices") {
            window.GWInteraction.setTool("navpan", { silent: true });
          }
        },
        onRelease: dId => {
          clearPreviewOverlay();
          clearLinkOverlay();
          clearReshapeDiscardOverlay();
          clearVertexFlash();
          if (activeDraw?.panelId === id) stopAdvDraw();
          if (id === PANEL_IDS.vertices && window.GWInteraction?.activeTool === "editor-vertices") {
            window.GWInteraction.setTool("navpan", { silent: true });
          }
          docStates.delete(String(dId || docId()));
          vtxPanelStates.delete(String(dId || docId()));
        }
      });
    }
  }

  function init() {
    registerPanels();
    registerAdvTool();
    registerDirectTools();
    ensureAdvPointer();
    ensureDirectPointer();
  }

  document.addEventListener("gw:ui-ready", init);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();

  window.GWEditorAdvPanels = Object.freeze({
    openByCommand,
    activateDirectTool,
    onVertexTargetChanged,
    onVertexEdited,
    onStateChanged: refreshVisiblePanel,
    onBeforeSwitch: () => { clearDirectVisuals(); clearLinkOverlay(); clearVertexFlash(); stopAdvDraw(); directState = null; },
    onDocumentClosed: id => { clearDirectVisuals(); clearLinkOverlay(); clearVertexFlash(); docStates.delete(String(id || docId())); vtxPanelStates.delete(String(id || docId())); }
  });
})();
