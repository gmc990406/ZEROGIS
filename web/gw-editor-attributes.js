/* ZEROGIS Editor Attribute Inspector (gis.ref-editor.g2-a2)
   - Bound per map document (GWDocuments.activeId).
   - Virtualized feature list for 10k+ records across all selected layers.
   - Debounced & AbortController-guarded detail fetching to prevent backend queue stalls.
   - Double-click feature & vertex locate with WGS84 displayGeometry & map flash animation. */
(() => {
  "use strict";
  if (window.GWEditorAttributes) return;

  const ITEM_H = 34;
  const OVERSCAN = 8;
  const MAX_RENDERED_VERTICES = 1500;
  const DETAIL_DEBOUNCE_MS = 70;
  const LAYER_PALETTE = ["#1f7ec4", "#1b9e7e", "#d48b2a", "#8564c9", "#c95367", "#2d9ab8"];
  const CMD_ID = "gis.ref-editor.g2-a2";
  const TAB_ID = "editor-attr";

  const g = () => window.GeoWorkspace;
  const st = () => g()?.state;
  const currentDocId = () => window.GWDocuments?.activeId || "default";
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const docViewStates = new Map();
  let records = [];
  let visibleRecords = [];
  let topHeightPx = null;
  let loadSeq = 0;
  let detailTimer = 0;
  let detailAbort = null;
  let savingEdit = false;
  let vertexMarker = null;
  let flashLayers = [];
  let flashTimer = 0;
  let featureCache = new Map();
  let lastRenderRange = [-1, -1];

  function viewStateFor(docId = currentDocId()) {
    const key = String(docId || "default");
    let vs = docViewStates.get(key);
    if (!vs) {
      vs = {
        activeLayerId: null,
        searchTerm: "",
        selectedKey: null,
        detailTab: "attr",
        selectedVertexIdx: -1,
        editMode: false,
        chipsScrollLeft: 0,
        listScrollTop: 0
      };
      docViewStates.set(key, vs);
    }
    return vs;
  }

  function cancelPendingDetail() {
    if (detailTimer) {
      clearTimeout(detailTimer);
      detailTimer = 0;
    }
    if (detailAbort) {
      try { detailAbort.abort(); } catch (_) {}
      detailAbort = null;
    }
  }

  function clearFlash() {
    if (flashTimer) {
      clearInterval(flashTimer);
      flashTimer = 0;
    }
    for (const layer of flashLayers) {
      try { layer.remove(); } catch (_) {}
    }
    flashLayers = [];
  }

  function clearVertexHighlight() {
    if (vertexMarker) {
      try { vertexMarker.remove(); } catch (_) {}
      vertexMarker = null;
    }
  }

  function isWgs84Coord(x, y) {
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90;
  }

  function isWgs84Geometry(geom) {
    if (!geom || !geom.type) return false;
    const verts = extractVertices(geom, 1);
    if (!verts.length) return false;
    return isWgs84Coord(verts[0].x, verts[0].y);
  }

  function highlightVertexOnMap(lng, lat) {
    clearVertexHighlight();
    const map = st()?.map;
    if (!map || !isWgs84Coord(lng, lat) || typeof L === "undefined") return;
    try {
      vertexMarker = L.circleMarker([lat, lng], {
        radius: 7,
        color: "#ffffff",
        weight: 2.5,
        fillColor: "#00c8ff",
        fillOpacity: 0.95
      }).addTo(map);
    } catch (err) {
      window.GWDiagnostics?.emit?.("WARNING", "EDITOR_ATTR_VERTEX_HIGHLIGHT", String(err?.message || err));
    }
  }

  function flashVertexOnMap(lng, lat) {
    clearFlash();
    clearVertexHighlight();
    const map = st()?.map;
    if (!map || !isWgs84Coord(lng, lat) || typeof L === "undefined") return;
    let step = 0;
    const totalSteps = 6;
    const tick = () => {
      for (const l of flashLayers) { try { l.remove(); } catch (_) {} }
      flashLayers = [];
      if (step >= totalSteps) {
        clearFlash();
        return;
      }
      const bright = step % 2 === 0;
      try {
        const ring = L.circleMarker([lat, lng], {
          radius: bright ? 16 : 9,
          color: bright ? "#ff9800" : "#00d4ff",
          weight: bright ? 3.5 : 2,
          fillColor: bright ? "#ffca28" : "#00d4ff",
          fillOpacity: bright ? 0.32 : 0.12
        }).addTo(map);
        const core = L.circleMarker([lat, lng], {
          radius: bright ? 7 : 5,
          color: "#ffffff",
          weight: 2.5,
          fillColor: bright ? "#ff6d00" : "#00c8ff",
          fillOpacity: 0.98
        }).addTo(map);
        flashLayers.push(ring, core);
      } catch (_) {}
      step += 1;
    };
    tick();
    flashTimer = setInterval(tick, 220);
  }

  function zoomAndFlashVertex(lng, lat) {
    const map = st()?.map;
    if (!map || !isWgs84Coord(lng, lat)) {
      g()?.toast?.("该节点缺少可用的地图经纬度坐标", true);
      return;
    }
    try {
      const z = Math.max(Number(map.getZoom?.() || 16), 18);
      map.setView([lat, lng], z);
      flashVertexOnMap(lng, lat);
    } catch (err) {
      window.GWDiagnostics?.emit?.("WARNING", "EDITOR_ATTR_VERTEX_ZOOM", String(err?.message || err));
    }
  }

  function flashFeatureOnMap(mapGeometry) {
    clearFlash();
    clearVertexHighlight();
    const map = st()?.map;
    if (!map || !mapGeometry || typeof L === "undefined") return;
    const isPoint = mapGeometry.type === "Point" || mapGeometry.type === "MultiPoint";
    const verts = isPoint ? extractVertices(mapGeometry) : [];
    let step = 0;
    const totalSteps = 6;
    const tick = () => {
      for (const l of flashLayers) { try { l.remove(); } catch (_) {} }
      flashLayers = [];
      if (step >= totalSteps) {
        clearFlash();
        return;
      }
      const bright = step % 2 === 0;
      try {
        if (isPoint) {
          for (const v of verts) {
            if (!isWgs84Coord(v.x, v.y)) continue;
            flashLayers.push(L.circleMarker([v.y, v.x], {
              radius: bright ? 13 : 7,
              color: bright ? "#ff6d00" : "#00c8ff",
              weight: bright ? 3.5 : 2,
              fillColor: bright ? "#ffca28" : "#00c8ff",
              fillOpacity: bright ? 0.5 : 0.2
            }).addTo(map));
          }
        } else {
          flashLayers.push(L.geoJSON({ type: "Feature", geometry: mapGeometry, properties: {} }, {
            style: () => ({
              color: bright ? "#ff6d00" : "#00c8ff",
              weight: bright ? 4.5 : 2.5,
              opacity: bright ? 0.98 : 0.45,
              fillColor: bright ? "#ffca28" : "#00c8ff",
              fillOpacity: bright ? 0.34 : 0.08
            })
          }).addTo(map));
        }
      } catch (_) {}
      step += 1;
    };
    tick();
    flashTimer = setInterval(tick, 220);
  }

  function zoomAndFlashGeometry(mapGeometry) {
    const map = st()?.map;
    if (!map || !mapGeometry || typeof L === "undefined") return false;
    try {
      const bounds = L.geoJSON({ type: "Feature", geometry: mapGeometry, properties: {} }).getBounds();
      if (bounds?.isValid?.()) {
        const sw = bounds.getSouthWest?.(), ne = bounds.getNorthEast?.();
        if (sw && ne && Math.abs(sw.lat) <= 90 && Math.abs(ne.lat) <= 90 && Math.abs(sw.lng) <= 180 && Math.abs(ne.lng) <= 180) {
          if (Math.abs(ne.lat - sw.lat) < 1e-7 && Math.abs(ne.lng - sw.lng) < 1e-7) {
            map.setView([sw.lat, sw.lng], Math.max(Number(map.getZoom?.() || 16), 18));
          } else {
            map.fitBounds(bounds.pad(0.25), { maxZoom: 18 });
          }
          flashFeatureOnMap(mapGeometry);
          return true;
        }
      }
    } catch (err) {
      window.GWDiagnostics?.emit?.("WARNING", "EDITOR_ATTR_FEATURE_ZOOM", String(err?.message || err));
    }
    return false;
  }

  function extractVertices(geometry, limit = Infinity) {
    const out = [];
    if (!geometry || !geometry.type) return out;
    const pushPt = pt => {
      if (out.length >= limit) return;
      if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))) {
        out.push({ index: out.length, display: out.length + 1, x: Number(pt[0]), y: Number(pt[1]) });
      }
    };
    const pushRing = ring => {
      if (!Array.isArray(ring) || !ring.length || out.length >= limit) return;
      let len = ring.length;
      if (len > 1) {
        const a = ring[0], b = ring[len - 1];
        if (Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1]) len -= 1;
      }
      for (let i = 0; i < len && out.length < limit; i++) pushPt(ring[i]);
    };
    const c = geometry.coordinates;
    switch (geometry.type) {
      case "Point": pushPt(c); break;
      case "MultiPoint":
      case "LineString": (c || []).forEach(pushPt); break;
      case "MultiLineString": (c || []).forEach(part => (part || []).forEach(pushPt)); break;
      case "Polygon": if (Array.isArray(c) && c[0]) pushRing(c[0]); break;
      case "MultiPolygon": (c || []).forEach(poly => { if (Array.isArray(poly) && poly[0]) pushRing(poly[0]); }); break;
      case "GeometryCollection": (geometry.geometries || []).forEach(sub => extractVertices(sub, limit - out.length).forEach(v => pushPt([v.x, v.y]))); break;
    }
    return out;
  }

  function formatCoord(n) {
    if (!Number.isFinite(n)) return "0";
    return Number(n).toFixed(6).replace(/\.?0+$/, "") || "0";
  }

  function formatVal(v) {
    if (v === null || v === undefined) return { text: "<空>", empty: true };
    const s = String(v);
    if (!s.trim()) return { text: "<空>", empty: true };
    return { text: s, empty: false };
  }

  function needsNativeFeatureFetch(rec) {
    const layer = rec?.layer;
    if (!layer?.nativeMvt || !layer?.nativeRegistration?.id) return false;
    const f = rec.feature;
    if (!f || !f.geometry) return true;
    const keys = Object.keys(f.properties || {});
    if (!keys.length) return true;
    if (keys.every(k => k === "FID" || k === "原始FID" || k === "选择说明")) return true;
    return false;
  }

  function cacheKeyFor(rec) {
    const rev = window.GWEditor?.revisionFor?.(rec.layer) ?? "ro";
    const regId = rec.layer?.nativeRegistration?.id || rec.layerId;
    return `${currentDocId()}::${regId}::${rec.fidKey}::${rev}`;
  }

  async function resolveFeatureDetail(rec, signal) {
    if (!rec) return null;
    const ck = cacheKeyFor(rec);
    if (featureCache.has(ck)) return featureCache.get(ck);

    const editorEntry = window.GWEditor?.entryFor?.(rec.layer);
    if (editorEntry) {
      const res = await window.GWSystem.api("/api/edit/records", {
        method: "POST",
        signal,
        data: {
          sessionId: editorEntry.session.id,
          revision: editorEntry.session.revision,
          fids: [rec.fidKey]
        }
      });
      const row = res?.rows?.[0];
      if (row) {
        const mapGeometry = row.displayGeometry || (isWgs84Geometry(row.geometry) ? row.geometry : null);
        const detail = {
          properties: row.properties || {},
          geometry: row.geometry || mapGeometry || null,
          mapGeometry: mapGeometry || null,
          schema: editorEntry.session.schema || null,
          canUpdate: editorEntry.session.info?.canUpdate !== false,
          linearUnit: editorEntry.session.info?.linearUnit || ""
        };
        featureCache.set(ck, detail);
        return detail;
      }
    }

    if (needsNativeFeatureFetch(rec)) {
      const orig = await window.GWSystem.api(
        "/api/gis-v2/features/" + rec.layer.nativeRegistration.id + "/" + encodeURIComponent(rec.fidKey),
        { signal }
      );
      const geom = orig?.geometry || null;
      const detail = {
        properties: orig?.properties || {},
        geometry: geom,
        mapGeometry: isWgs84Geometry(geom) ? geom : null,
        schema: null,
        canUpdate: false,
        linearUnit: ""
      };
      featureCache.set(ck, detail);
      return detail;
    }

    const geom = rec.feature?.geometry || null;
    const detail = {
      properties: rec.feature?.properties || {},
      geometry: geom,
      mapGeometry: isWgs84Geometry(geom) ? geom : null,
      schema: null,
      canUpdate: false,
      linearUnit: ""
    };
    featureCache.set(ck, detail);
    return detail;
  }

  function collectSelectedRecords() {
    const layers = st()?.layers || [];
    const layerMap = new Map(layers.map(l => [String(l.id), l]));
    const colorMap = new Map();
    let colorIdx = 0;
    const getColor = lid => {
      if (!colorMap.has(lid)) colorMap.set(lid, LAYER_PALETTE[colorIdx++ % LAYER_PALETTE.length]);
      return colorMap.get(lid);
    };

    const seen = new Map();
    const mapSelected = window.GWSystem?.selected || [];
    for (const item of mapSelected) {
      const layer = (item?.layer && layerMap.get(String(item.layer.id))) || item?.layer;
      if (!layer || !layerMap.has(String(layer.id)) || layer.kind === "raster") continue;
      const fidRaw = item?.feature?.id;
      if (fidRaw === undefined || fidRaw === null) continue;
      const fidKey = String(fidRaw);
      const layerId = String(layer.id);
      const key = `${layerId}::${fidKey}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        key,
        layer,
        layerId,
        layerName: layer.name || layerId,
        fid: Number.isFinite(Number(fidRaw)) ? Number(fidRaw) : fidKey,
        fidKey,
        feature: item.feature,
        color: getColor(layerId),
        editable: Boolean(window.GWEditor?.entryFor?.(layer))
      });
    }

    const attrLayer = window.GWAttributeTable?.activeLayer?.();
    if (attrLayer && layerMap.has(String(attrLayer.id))) {
      const ids = window.GWAttributeTable?.getSelected?.() || [];
      for (const raw of ids) {
        const fidKey = String(raw);
        const layerId = String(attrLayer.id);
        const key = `${layerId}::${fidKey}`;
        if (seen.has(key)) continue;
        const localFeat = (attrLayer.features || []).find(f => String(f.id) === fidKey) || {
          type: "Feature", id: Number.isFinite(Number(raw)) ? Number(raw) : raw,
          properties: { "选择说明": "属性表选中要素" }, geometry: null
        };
        seen.set(key, {
          key,
          layer: attrLayer,
          layerId,
          layerName: attrLayer.name || layerId,
          fid: Number.isFinite(Number(raw)) ? Number(raw) : fidKey,
          fidKey,
          feature: localFeat,
          color: getColor(layerId),
          editable: Boolean(window.GWEditor?.entryFor?.(attrLayer))
        });
      }
    }

    const list = [...seen.values()];
    list.sort((a, b) => {
      const ln = a.layerName.localeCompare(b.layerName, "zh-CN");
      if (ln !== 0) return ln;
      const an = Number(a.fid), bn = Number(b.fid);
      if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
      return a.fidKey.localeCompare(b.fidKey);
    });
    return list;
  }

  function applyFilter() {
    const vs = viewStateFor();
    const q = vs.searchTerm.trim().toLowerCase();
    visibleRecords = records.filter(r =>
      (vs.activeLayerId === null || r.layerId === vs.activeLayerId) &&
      (!q || r.fidKey.toLowerCase().includes(q))
    );
    if (!visibleRecords.some(r => r.key === vs.selectedKey)) {
      vs.selectedKey = visibleRecords[0]?.key || null;
      vs.selectedVertexIdx = -1;
      vs.editMode = false;
      clearVertexHighlight();
    }
  }

  function currentRecord() {
    const vs = viewStateFor();
    return visibleRecords.find(r => r.key === vs.selectedKey) || null;
  }

  function syncRibbonActive() {
    const isPanelActive = isOpen();
    document.querySelectorAll(`[data-command="${CMD_ID}"]`).forEach(btn => {
      btn.classList.toggle("gw-command-active", isPanelActive);
      btn.setAttribute("aria-pressed", String(isPanelActive));
    });
  }

  function isOpen() {
    if (window.GWRightDock?.isPanelVisible) {
      return window.GWRightDock.isPanelVisible(TAB_ID);
    }
    const dock = $("right-dock");
    return Boolean(dock && !dock.hidden && st()?.rightTab === TAB_ID);
  }

  function open() {
    if (window.GWRightDock?.openPanel) {
      window.GWRightDock.openPanel(TAB_ID);
    } else {
      const dock = $("right-dock");
      if (dock?.hidden) g()?.togglePanel?.("right", false);
      g()?.rightTab?.(TAB_ID);
      refresh();
    }
    syncRibbonActive();
  }

  function close() {
    if (window.GWRightDock?.closePanel) {
      window.GWRightDock.closePanel(TAB_ID);
    } else {
      onRelease(currentDocId());
    }
    syncRibbonActive();
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  function onHide() {
    cancelPendingDetail();
    clearFlash();
    clearVertexHighlight();
    syncRibbonActive();
  }

  function onRelease(docId = currentDocId()) {
    cancelPendingDetail();
    docViewStates.delete(String(docId || "default"));
    if (String(docId || "default") === String(currentDocId())) {
      records = [];
      visibleRecords = [];
      loadSeq += 1;
      clearFlash();
      clearVertexHighlight();
    }
    const prefix = `${String(docId || "default")}::`;
    for (const k of featureCache.keys()) {
      if (k.startsWith(prefix)) featureCache.delete(k);
    }
    syncRibbonActive();
  }

  function copyText(text, toastMsg) {
    const val = String(text ?? "");
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(val).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (_) {}
      ta.remove();
    }
    if (toastMsg) g()?.toast?.(toastMsg);
  }

  function refresh() {
    if (!isOpen()) {
      syncRibbonActive();
      return;
    }
    const vs = viewStateFor();
    const prevChips = $("gw-eattr-chips");
    if (prevChips) vs.chipsScrollLeft = prevChips.scrollLeft;
    const prevList = $("gw-eattr-list");
    if (prevList) vs.listScrollTop = prevList.scrollTop;

    records = collectSelectedRecords();
    const layerIds = new Set(records.map(r => r.layerId));
    if (vs.activeLayerId !== null && !layerIds.has(vs.activeLayerId)) {
      vs.activeLayerId = null;
    }
    applyFilter();
    renderPanel();
    syncRibbonActive();
  }

  function renderVirtualSlice(force = false) {
    const listEl = $("gw-eattr-list");
    const sliceEl = $("gw-eattr-vslice");
    if (!listEl || !sliceEl) return;

    const total = visibleRecords.length;
    if (!total) {
      lastRenderRange = [-1, -1];
      sliceEl.innerHTML = "";
      return;
    }

    const vs = viewStateFor();
    const scrollTop = listEl.scrollTop;
    vs.listScrollTop = scrollTop;
    const viewH = listEl.clientHeight || 220;
    const start = Math.max(0, Math.floor(scrollTop / ITEM_H) - OVERSCAN);
    const end = Math.min(total, Math.ceil((scrollTop + viewH) / ITEM_H) + OVERSCAN);
    if (!force && start === lastRenderRange[0] && end === lastRenderRange[1]) return;
    lastRenderRange = [start, end];

    sliceEl.style.transform = `translateY(${start * ITEM_H}px)`;
    let html = "";
    for (let i = start; i < end; i++) {
      const r = visibleRecords[i];
      const isSel = r.key === vs.selectedKey;
      html += `<div class="gw-eattr-item${isSel ? " active" : ""}" data-eattr-key="${esc(r.key)}" role="option" aria-selected="${isSel}" tabindex="0" data-gw-tip-desc="单击查看详情 · 双击地图定位闪烁">
        <span class="gw-eattr-item-dot" style="background:${esc(r.color)}"></span>
        <span class="gw-eattr-item-fid">FID ${esc(r.fidKey)}</span>
        <span class="gw-eattr-item-layer" data-gw-tip-desc="${esc(r.layerName)}">${esc(r.layerName)}</span>
        ${r.editable ? '<span class="gw-eattr-item-edit-tag">编辑中</span>' : ""}
      </div>`;
    }
    sliceEl.innerHTML = html;
  }

  function updateIdentityBar() {
    const bar = $("gw-eattr-identity");
    if (!bar) return;
    const cur = currentRecord();
    const curIdx = cur ? visibleRecords.findIndex(r => r.key === cur.key) : -1;
    bar.innerHTML = `
      ${cur ? `
        <span class="gw-eattr-item-dot" style="background:${esc(cur.color)}"></span>
        <span class="gw-eattr-id-fid" data-gw-tip-desc="双击定位到地图">FID ${esc(cur.fidKey)}</span>
        <span class="gw-eattr-id-rank">${(curIdx + 1).toLocaleString()}/${visibleRecords.length.toLocaleString()}</span>
        <span class="gw-eattr-id-layer" data-gw-tip-desc="${esc(cur.layerName)}">${esc(cur.layerName)}</span>
      ` : `<span class="gw-eattr-id-layer">未选择当前要素</span>`}
      <div class="gw-eattr-nav">
        <button type="button" id="gw-eattr-prev" data-gw-tip-desc="上一条 (Alt+↑)"${curIdx > 0 ? "" : " disabled"}>‹</button>
        <button type="button" id="gw-eattr-next" data-gw-tip-desc="下一条 (Alt+↓)"${curIdx >= 0 && curIdx < visibleRecords.length - 1 ? "" : " disabled"}>›</button>
      </div>
    `;
    $("gw-eattr-prev")?.addEventListener("click", () => navigate(-1));
    $("gw-eattr-next")?.addEventListener("click", () => navigate(1));
  }

  function renderPanel() {
    const host = $("inspector-body");
    if (!host || !isOpen()) return;
    const vs = viewStateFor();

    const prevChips = $("gw-eattr-chips");
    if (prevChips) vs.chipsScrollLeft = prevChips.scrollLeft;

    const groups = new Map();
    for (const r of records) {
      if (!groups.has(r.layerId)) groups.set(r.layerId, { id: r.layerId, name: r.layerName, color: r.color, count: 0 });
      groups.get(r.layerId).count += 1;
    }
    const layerCount = groups.size;
    const cur = currentRecord();

    const chipsHtml = [
      `<button type="button" class="gw-eattr-chip${vs.activeLayerId === null ? " active" : ""}" data-eattr-layer="">
         <span class="gw-eattr-chip-name">全部</span><span class="gw-eattr-chip-cnt">${records.length.toLocaleString()}</span>
       </button>`,
      ...[...groups.values()].map(gr =>
        `<button type="button" class="gw-eattr-chip${vs.activeLayerId === gr.id ? " active" : ""}" data-eattr-layer="${esc(gr.id)}" data-gw-tip-desc="${esc(gr.name)}：${gr.count.toLocaleString()} 条">
           <span class="gw-eattr-chip-dot" style="background:${esc(gr.color)}"></span>
           <span class="gw-eattr-chip-name">${esc(gr.name)}</span>
           <span class="gw-eattr-chip-cnt">${gr.count.toLocaleString()}</span>
         </button>`
      )
    ].join("");

    const listBodyHtml = visibleRecords.length
      ? `<div class="gw-eattr-vspacer" style="height:${visibleRecords.length * ITEM_H}px"><div class="gw-eattr-vslice" id="gw-eattr-vslice"></div></div>`
      : "";

    host.innerHTML = `
      <div class="gw-eattr" id="gw-eattr-root">
        <section class="gw-eattr-top" id="gw-eattr-top"${topHeightPx ? ` style="height:${topHeightPx}px"` : ""}>
          <header class="gw-eattr-head">
            <span class="gw-eattr-accent"></span>
            <span class="gw-eattr-title">选中要素</span>
            <span class="gw-eattr-badge" data-gw-tip-desc="当前选中要素总数">共 ${records.length.toLocaleString()} 条</span>
            <span class="gw-eattr-layers-meta">${layerCount} 个图层</span>
            <button type="button" class="gw-eattr-icon-btn" id="gw-eattr-refresh" data-gw-tip-desc="刷新选中要素" aria-label="刷新选中要素">
              <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
            </button>
          </header>
          <div class="gw-eattr-controls">
            <div class="gw-eattr-search-wrap">
              <span class="gw-eattr-search-ico"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span>
              <input type="text" class="gw-eattr-search" id="gw-eattr-search" value="${esc(vs.searchTerm)}" placeholder="搜索要素 FID…" aria-label="搜索要素 FID"/>
              <button type="button" class="gw-eattr-search-clear" id="gw-eattr-search-clear" data-gw-tip-desc="清空搜索"${vs.searchTerm ? "" : " hidden"}>×</button>
            </div>
            <div class="gw-eattr-chips" id="gw-eattr-chips" data-gw-tip-desc="滚轮可左右浏览图层">${chipsHtml}</div>
          </div>
          <div class="gw-eattr-list-wrap" id="gw-eattr-list" role="listbox" aria-label="选中要素列表">${listBodyHtml}</div>
          <footer class="gw-eattr-list-foot">
            <span class="gw-eattr-list-foot-count">显示 ${visibleRecords.length.toLocaleString()} / ${records.length.toLocaleString()}</span>
            <div class="gw-eattr-jump-wrap">
              <span>第</span>
              <input type="number" min="1" max="${Math.max(1, visibleRecords.length)}" class="gw-eattr-jump-input" id="gw-eattr-jump-input" placeholder="序号"${visibleRecords.length ? "" : " disabled"}/>
              <button type="button" class="gw-eattr-jump-btn" id="gw-eattr-jump-btn"${visibleRecords.length ? "" : " disabled"}>跳转</button>
            </div>
          </footer>
        </section>

        <div class="gw-eattr-splitter" id="gw-eattr-splitter" data-gw-tip-desc="拖动调整上下区域高度"></div>

        <section class="gw-eattr-bottom">
          <header class="gw-eattr-identity" id="gw-eattr-identity"></header>
          <div class="gw-eattr-subbar">
            <div class="gw-eattr-seg" role="tablist">
              <button type="button" role="tab" data-eattr-tab="attr" class="${vs.detailTab === "attr" ? "active" : ""}" aria-selected="${vs.detailTab === "attr"}">
                属性 <span class="gw-eattr-seg-cnt" id="gw-eattr-cnt-attr"></span>
              </button>
              <button type="button" role="tab" data-eattr-tab="geom" class="${vs.detailTab === "geom" ? "active" : ""}" aria-selected="${vs.detailTab === "geom"}">
                几何节点 <span class="gw-eattr-seg-cnt" id="gw-eattr-cnt-geom"></span>
              </button>
            </div>
            <div class="gw-eattr-subbar-right" id="gw-eattr-subbar-right"></div>
          </div>
          <div class="gw-eattr-detail-body" id="gw-eattr-detail-body"></div>
          <div class="gw-eattr-edit-bar" id="gw-eattr-edit-bar" hidden>
            <span class="gw-eattr-edit-err" id="gw-eattr-edit-err" role="alert"></span>
            <button type="button" class="gw-eattr-btn" id="gw-eattr-edit-cancel">取消</button>
            <button type="button" class="gw-eattr-btn primary" id="gw-eattr-edit-apply">应用到草稿</button>
          </div>
          <footer class="gw-eattr-node-foot" id="gw-eattr-node-foot" hidden>
            <span id="gw-eattr-node-summary">节点 0 / 0</span>
            <div class="gw-eattr-node-actions">
              <button type="button" class="gw-eattr-link-btn" id="gw-eattr-node-copy" disabled>复制节点</button>
            </div>
          </footer>
        </section>
      </div>
    `;

    const newChips = $("gw-eattr-chips");
    if (newChips && vs.chipsScrollLeft > 0) {
      newChips.scrollLeft = vs.chipsScrollLeft;
    }
    const newList = $("gw-eattr-list");
    if (newList && vs.listScrollTop > 0) {
      newList.scrollTop = vs.listScrollTop;
    }

    lastRenderRange = [-1, -1];
    bindPanelEvents(host);
    renderVirtualSlice(true);
    updateIdentityBar();
    scheduleDetailLoad(cur, { immediate: true });
  }

  function bindPanelEvents(host) {
    const vs = viewStateFor();
    const searchEl = $("gw-eattr-search");
    const clearEl = $("gw-eattr-search-clear");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        vs.searchTerm = searchEl.value;
        vs.listScrollTop = 0;
        applyFilter();
        renderPanel();
        const nextSearch = $("gw-eattr-search");
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(nextSearch.value.length, nextSearch.value.length);
        }
      });
    }
    clearEl?.addEventListener("click", () => {
      vs.searchTerm = "";
      vs.listScrollTop = 0;
      applyFilter();
      renderPanel();
    });

    $("gw-eattr-refresh")?.addEventListener("click", () => {
      const prefix = `${String(currentDocId())}::`;
      for (const k of featureCache.keys()) {
        if (k.startsWith(prefix)) featureCache.delete(k);
      }
      refresh();
      g()?.toast?.("已刷新选中要素属性");
    });

    const chips = $("gw-eattr-chips");
    chips?.addEventListener("scroll", () => {
      vs.chipsScrollLeft = chips.scrollLeft;
    }, { passive: true });
    chips?.addEventListener("wheel", e => {
      if (chips.scrollWidth <= chips.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        chips.scrollLeft += e.deltaY;
        vs.chipsScrollLeft = chips.scrollLeft;
      }
    }, { passive: false });

    chips?.addEventListener("click", e => {
      const btn = e.target.closest("[data-eattr-layer]");
      if (!btn) return;
      vs.chipsScrollLeft = chips.scrollLeft;
      vs.listScrollTop = 0;
      const val = btn.dataset.eattrLayer || "";
      vs.activeLayerId = val ? val : null;
      applyFilter();
      renderPanel();
    });

    const listEl = $("gw-eattr-list");
    listEl?.addEventListener("scroll", () => renderVirtualSlice(false), { passive: true });
    listEl?.addEventListener("click", e => {
      const item = e.target.closest("[data-eattr-key]");
      if (!item) return;
      selectKey(item.dataset.eattrKey, { scroll: false });
    });
    listEl?.addEventListener("dblclick", e => {
      const item = e.target.closest("[data-eattr-key]");
      if (!item) return;
      const rec = visibleRecords.find(r => r.key === item.dataset.eattrKey);
      if (rec) {
        selectKey(rec.key, { scroll: false });
        void locateRecord(rec);
      }
    });

    const doJump = () => {
      const inp = $("gw-eattr-jump-input");
      if (!inp) return;
      const num = parseInt(inp.value, 10);
      if (!Number.isFinite(num) || num < 1 || num > visibleRecords.length) {
        g()?.toast?.(`请输入 1 ～ ${visibleRecords.length} 之间的结果序号`, true);
        inp.focus();
        inp.select();
        return;
      }
      selectKey(visibleRecords[num - 1].key, { scroll: true });
    };
    $("gw-eattr-jump-btn")?.addEventListener("click", doJump);
    $("gw-eattr-jump-input")?.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); doJump(); }
    });

    host.querySelectorAll("[data-eattr-tab]").forEach(btn => {
      btn.addEventListener("click", () => {
        const nextTab = btn.dataset.eattrTab;
        if (nextTab === vs.detailTab) return;
        vs.detailTab = nextTab;
        if (vs.detailTab !== "geom") clearVertexHighlight();
        if (vs.detailTab !== "attr") vs.editMode = false;
        host.querySelectorAll("[data-eattr-tab]").forEach(b => {
          const isAct = b.dataset.eattrTab === vs.detailTab;
          b.classList.toggle("active", isAct);
          b.setAttribute("aria-selected", String(isAct));
        });
        scheduleDetailLoad(currentRecord(), { immediate: true });
      });
    });

    const splitter = $("gw-eattr-splitter");
    const topEl = $("gw-eattr-top");
    const rootEl = $("gw-eattr-root");
    if (splitter && topEl && rootEl) {
      splitter.addEventListener("pointerdown", e => {
        e.preventDefault();
        splitter.classList.add("dragging");
        const startY = e.clientY;
        const startH = topEl.getBoundingClientRect().height;
        const rootH = rootEl.getBoundingClientRect().height;
        const onMove = ev => {
          const next = Math.max(140, Math.min(rootH - 180, startH + (ev.clientY - startY)));
          topHeightPx = Math.round(next);
          topEl.style.height = topHeightPx + "px";
          renderVirtualSlice(false);
        };
        const onUp = () => {
          splitter.classList.remove("dragging");
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }
  }

  function scrollIndexIntoView(idx) {
    const listEl = $("gw-eattr-list");
    if (!listEl || idx < 0) return;
    const itemTop = idx * ITEM_H;
    const itemBottom = itemTop + ITEM_H;
    const viewTop = listEl.scrollTop;
    const viewBottom = viewTop + listEl.clientHeight;
    if (itemTop < viewTop) {
      listEl.scrollTop = itemTop;
    } else if (itemBottom > viewBottom) {
      listEl.scrollTop = Math.max(0, itemBottom - listEl.clientHeight);
    }
  }

  function selectKey(key, { scroll = false } = {}) {
    const vs = viewStateFor();
    if (vs.selectedKey === key && !scroll) return;
    vs.selectedKey = key;
    vs.selectedVertexIdx = -1;
    vs.editMode = false;
    clearVertexHighlight();

    const idx = visibleRecords.findIndex(r => r.key === key);
    if (scroll && idx >= 0) {
      scrollIndexIntoView(idx);
    }
    renderVirtualSlice(true);
    updateIdentityBar();
    scheduleDetailLoad(idx >= 0 ? visibleRecords[idx] : null, { immediate: false });
  }

  function navigate(delta) {
    const cur = currentRecord();
    if (!cur) return;
    const idx = visibleRecords.findIndex(r => r.key === cur.key);
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < visibleRecords.length) {
      selectKey(visibleRecords[nextIdx].key, { scroll: true });
    }
  }

  async function locateRecord(rec) {
    try {
      const detail = await resolveFeatureDetail(rec);
      let geom = detail?.mapGeometry || (isWgs84Geometry(detail?.geometry) ? detail.geometry : null);
      if (!geom && rec.layer?.nativeRegistration?.id && !String(rec.fidKey).startsWith("temp:")) {
        const orig = await window.GWSystem.api(
          "/api/gis-v2/features/" + rec.layer.nativeRegistration.id + "/" + encodeURIComponent(rec.fidKey)
        );
        if (orig?.geometry && isWgs84Geometry(orig.geometry)) {
          geom = orig.geometry;
          if (detail) detail.mapGeometry = geom;
        }
      }
      if (geom && zoomAndFlashGeometry(geom)) return;
      g()?.toast?.("该记录不含可定位的地图几何图形", true);
    } catch (err) {
      g()?.toast?.("要素定位失败：" + (err?.message || "读取几何超时"), true);
    }
  }

  function scheduleDetailLoad(rec, { immediate = false } = {}) {
    cancelPendingDetail();
    const seq = ++loadSeq;
    const body = $("gw-eattr-detail-body");
    if (!rec) {
      void loadAndRenderDetail(null, seq, null);
      return;
    }
    const ck = cacheKeyFor(rec);
    if (featureCache.has(ck) || immediate) {
      const controller = new AbortController();
      detailAbort = controller;
      void loadAndRenderDetail(rec, seq, controller.signal);
      return;
    }
    if (body) {
      body.innerHTML = `<div class="gw-eattr-empty"><small>正在读取 FID ${esc(rec.fidKey)} 详情…</small></div>`;
    }
    detailTimer = setTimeout(() => {
      detailTimer = 0;
      const controller = new AbortController();
      detailAbort = controller;
      void loadAndRenderDetail(rec, seq, controller.signal);
    }, DETAIL_DEBOUNCE_MS);
  }

  async function loadAndRenderDetail(rec, seq, signal) {
    const vs = viewStateFor();
    const body = $("gw-eattr-detail-body");
    const subRight = $("gw-eattr-subbar-right");
    const editBar = $("gw-eattr-edit-bar");
    const nodeFoot = $("gw-eattr-node-foot");
    const cntAttr = $("gw-eattr-cnt-attr");
    const cntGeom = $("gw-eattr-cnt-geom");
    if (!body) return;

    if (editBar) editBar.hidden = true;
    if (nodeFoot) nodeFoot.hidden = true;

    if (!rec) {
      if (cntAttr) cntAttr.textContent = "";
      if (cntGeom) cntGeom.textContent = "";
      if (subRight) subRight.innerHTML = "";
      body.innerHTML = "";
      return;
    }

    if (!featureCache.has(cacheKeyFor(rec))) {
      body.innerHTML = `<div class="gw-eattr-empty"><small>正在读取 FID ${esc(rec.fidKey)} 详情…</small></div>`;
    }

    let detail;
    try {
      detail = await resolveFeatureDetail(rec, signal);
    } catch (err) {
      if (err?.name === "AbortError" || seq !== loadSeq) return;
      if (!body.isConnected) return;
      body.innerHTML = `<div class="gw-eattr-empty">
        <b>读取要素详情失败</b>
        <small>${esc(err?.message || "服务响应超时或繁忙")}</small>
        <button type="button" class="gw-eattr-btn" id="gw-eattr-detail-retry">重试</button>
      </div>`;
      $("gw-eattr-detail-retry")?.addEventListener("click", () => scheduleDetailLoad(rec, { immediate: true }));
      return;
    }
    if (seq !== loadSeq || !body.isConnected) return;

    const props = detail?.properties || {};
    const fieldRows = [{ name: "FID", value: rec.fidKey, readonly: true, type: "integer" }];
    if (Array.isArray(detail?.schema) && detail.schema.length) {
      for (const f of detail.schema) {
        if (String(f.name).toUpperCase() === "FID") continue;
        fieldRows.push({
          name: f.name,
          value: props[f.name],
          readonly: Boolean(f.readonly || window.GWAttributeTable?.isFieldReadOnly?.(rec.layer, f.name)),
          type: f.type || "string",
          nullable: f.nullable !== false
        });
      }
    } else {
      for (const [k, v] of Object.entries(props)) {
        if (k === "FID" || k === "选择说明") continue;
        fieldRows.push({ name: k, value: v, readonly: true, type: "string" });
      }
    }

    const allVertices = extractVertices(detail?.geometry, MAX_RENDERED_VERTICES + 1);
    const verticesTruncated = allVertices.length > MAX_RENDERED_VERTICES;
    const vertices = verticesTruncated ? allVertices.slice(0, MAX_RENDERED_VERTICES) : allVertices;
    const mapVertices = extractVertices(detail?.mapGeometry, MAX_RENDERED_VERTICES);
    if (cntAttr) cntAttr.textContent = `(${fieldRows.length})`;
    if (cntGeom) cntGeom.textContent = verticesTruncated ? `(${MAX_RENDERED_VERTICES}+)` : `(${vertices.length})`;

    const canInlineEdit = Boolean(detail?.canUpdate && window.GWEditor?.entryFor?.(rec.layer) && fieldRows.some(f => !f.readonly));

    if (vs.detailTab === "attr") {
      if (subRight) {
        subRight.innerHTML = canInlineEdit
          ? (vs.editMode
              ? '<span class="gw-eattr-hint-pill">编辑草稿模式</span>'
              : '<button type="button" class="gw-eattr-edit-btn" id="gw-eattr-enter-edit">编辑属性</button>')
          : '<span class="gw-eattr-hint-pill">点击值可复制</span>';
        $("gw-eattr-enter-edit")?.addEventListener("click", () => {
          vs.editMode = true;
          scheduleDetailLoad(rec, { immediate: true });
        });
      }

      if (!fieldRows.length) {
        body.innerHTML = `<div class="gw-eattr-empty"><b>此要素没有属性字段</b></div>`;
        return;
      }

      body.innerHTML = `<table class="gw-eattr-table">
        <thead><tr><th style="width:38%">字段</th><th>值</th></tr></thead>
        <tbody>${fieldRows.map(f => {
          const fv = formatVal(f.value);
          if (vs.editMode && !f.readonly) {
            const rawVal = f.value === null || f.value === undefined ? "" : String(f.value);
            return `<tr>
              <td class="gw-eattr-field-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</td>
              <td><input type="text" class="gw-eattr-inline-input" data-eattr-field="${esc(f.name)}" data-eattr-type="${esc(f.type)}" data-eattr-orig="${esc(rawVal)}" aria-label="${esc(f.name)}" value="${esc(rawVal)}" placeholder="${f.nullable ? "<空>" : "必填"}"/></td>
            </tr>`;
          }
          return `<tr>
            <td class="gw-eattr-field-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</td>
            <td class="gw-eattr-field-val${fv.empty ? " is-empty" : ""}" data-eattr-copy="${esc(fv.empty ? "" : fv.text)}" data-gw-tip-desc="${esc(fv.text)}">${esc(fv.text)}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>`;

      if (vs.editMode && canInlineEdit && editBar) {
        editBar.hidden = false;
        const errEl = $("gw-eattr-edit-err");
        if (errEl) errEl.textContent = "";
        $("gw-eattr-edit-cancel").onclick = () => {
          vs.editMode = false;
          scheduleDetailLoad(rec, { immediate: true });
        };
        $("gw-eattr-edit-apply").onclick = async () => {
          if (savingEdit) return;
          const entry = window.GWEditor?.entryFor?.(rec.layer);
          if (!entry) {
            vs.editMode = false;
            scheduleDetailLoad(rec, { immediate: true });
            return;
          }
          const values = {};
          const expectedValues = {};
          let parseErr = "";
          body.querySelectorAll("[data-eattr-field]").forEach(inp => {
            const name = inp.dataset.eattrField;
            const ftype = (inp.dataset.eattrType || "string").toLowerCase();
            const txt = inp.value;
            const origTxt = inp.dataset.eattrOrig ?? "";
            if (txt === origTxt) return;
            let nextVal;
            if (txt === "") {
              nextVal = null;
            } else if (ftype.includes("int")) {
              if (!/^-?\d+$/.test(txt.trim())) { parseErr = `字段「${name}」需要整数`; return; }
              nextVal = Number(txt.trim());
            } else if (ftype.includes("real") || ftype.includes("float") || ftype.includes("double") || ftype.includes("num")) {
              const num = Number(txt.trim());
              if (!Number.isFinite(num)) { parseErr = `字段「${name}」需要数值`; return; }
              nextVal = num;
            } else {
              nextVal = txt;
            }
            const prevVal = props[name] === undefined ? null : props[name];
            if (nextVal !== prevVal) {
              values[name] = nextVal;
              expectedValues[name] = prevVal;
            }
          });
          if (parseErr) {
            if (errEl) errEl.textContent = parseErr;
            return;
          }
          if (!Object.keys(values).length) {
            vs.editMode = false;
            scheduleDetailLoad(rec, { immediate: true });
            return;
          }
          savingEdit = true;
          const applyBtn = $("gw-eattr-edit-apply");
          if (applyBtn) applyBtn.disabled = true;
          try {
            await window.GWEditor.applyAttributeEdits(rec.layer, rec.fidKey, values, expectedValues);
            featureCache.delete(cacheKeyFor(rec));
            vs.editMode = false;
            g()?.toast?.(`已更新 FID ${rec.fidKey} 的 ${Object.keys(values).length} 项属性到编辑草稿`);
            scheduleDetailLoad(rec, { immediate: true });
          } catch (ex) {
            if (errEl) errEl.textContent = ex?.message || "属性应用失败";
          } finally {
            savingEdit = false;
            if (applyBtn?.isConnected) applyBtn.disabled = false;
          }
        };
      } else {
        body.querySelectorAll(".gw-eattr-field-val").forEach(td => {
          td.addEventListener("click", () => {
            const val = td.dataset.eattrCopy ?? "";
            copyText(val);
            td.classList.add("copied");
            setTimeout(() => td.classList.remove("copied"), 900);
          });
        });
      }
      return;
    }

    if (subRight) {
      subRight.innerHTML = '<span class="gw-eattr-hint-pill">单击高亮 · 双击定位闪烁</span>';
    }
    if (!vertices.length) {
      body.innerHTML = "";
      return;
    }

    const unitSuffix = detail?.linearUnit ? `（${esc(detail.linearUnit)}）` : "";
    if (vs.selectedVertexIdx < 0 || vs.selectedVertexIdx >= vertices.length) vs.selectedVertexIdx = 0;

    const mapPointFor = idx => {
      const mv = mapVertices[idx];
      if (mv && isWgs84Coord(mv.x, mv.y)) return mv;
      const sv = vertices[idx];
      if (sv && isWgs84Coord(sv.x, sv.y)) return sv;
      return null;
    };

    body.innerHTML = `<table class="gw-eattr-table gw-eattr-table-geom">
      <thead><tr><th>#</th><th>X${unitSuffix}</th><th>Y${unitSuffix}</th></tr></thead>
      <tbody>${vertices.map((v, i) => `
        <tr data-eattr-vidx="${i}" class="${i === vs.selectedVertexIdx ? "selected" : ""}" data-gw-tip-desc="单击高亮节点 · 双击地图定位闪烁">
          <td>${v.display}</td>
          <td data-gw-tip-desc="${formatCoord(v.x)}">${formatCoord(v.x)}</td>
          <td data-gw-tip-desc="${formatCoord(v.y)}">${formatCoord(v.y)}</td>
        </tr>`).join("")}
      </tbody>
    </table>`;

    const updateNodeFooter = () => {
      if (!nodeFoot) return;
      nodeFoot.hidden = false;
      const v = vertices[vs.selectedVertexIdx];
      const summary = $("gw-eattr-node-summary");
      const copyBtn = $("gw-eattr-node-copy");
      if (summary) {
        summary.textContent = v
          ? `节点 ${v.display} / ${vertices.length}${verticesTruncated ? "（已截断前1500点）" : ""}`
          : `节点 0 / ${vertices.length}`;
      }
      if (copyBtn) {
        copyBtn.disabled = !v;
        copyBtn.onclick = () => {
          if (v) copyText(`${v.display}\t${formatCoord(v.x)}\t${formatCoord(v.y)}`, "已复制当前节点坐标");
        };
      }
    };

    body.querySelectorAll("tr[data-eattr-vidx]").forEach(tr => {
      tr.addEventListener("click", () => {
        vs.selectedVertexIdx = Number(tr.dataset.eattrVidx);
        body.querySelectorAll("tr.selected").forEach(el => el.classList.remove("selected"));
        tr.classList.add("selected");
        const mp = mapPointFor(vs.selectedVertexIdx);
        if (mp) highlightVertexOnMap(mp.x, mp.y);
        updateNodeFooter();
      });
      tr.addEventListener("dblclick", () => {
        vs.selectedVertexIdx = Number(tr.dataset.eattrVidx);
        body.querySelectorAll("tr.selected").forEach(el => el.classList.remove("selected"));
        tr.classList.add("selected");
        const mp = mapPointFor(vs.selectedVertexIdx);
        if (mp) zoomAndFlashVertex(mp.x, mp.y);
        else g()?.toast?.("该节点缺少可用的地图经纬度坐标", true);
        updateNodeFooter();
      });
    });

    const curMp = mapPointFor(vs.selectedVertexIdx);
    if (curMp) highlightVertexOnMap(curMp.x, curMp.y);
    updateNodeFooter();
  }

  document.addEventListener("keydown", e => {
    if (!isOpen()) return;
    if (e.key === "Escape") {
      const vs = viewStateFor();
      if (vs?.editMode && !savingEdit) {
        e.preventDefault();
        $("gw-eattr-edit-cancel")?.click();
      }
      return;
    }
    if (!e.altKey) return;
    if (e.key === "ArrowUp") { e.preventDefault(); navigate(-1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); navigate(1); }
  });

  function onSelectionChanged() {
    if (isOpen()) refresh();
  }

  function onEditorChanged() {
    const prefix = `${String(currentDocId())}::`;
    for (const k of featureCache.keys()) {
      if (k.startsWith(prefix)) featureCache.delete(k);
    }
    if (isOpen()) refresh();
  }

  function onDocumentChanged() {
    cancelPendingDetail();
    clearFlash();
    clearVertexHighlight();
    if (isOpen()) refresh();
  }

  function onDocumentClosed(docId) {
    onRelease(docId);
  }

  window.GWEditorAttributes = Object.freeze({
    TAB_ID,
    open,
    close,
    toggle,
    isOpen,
    refresh,
    onHide,
    onRelease,
    renderPanel: () => { if (isOpen()) refresh(); },
    onSelectionChanged,
    onEditorChanged,
    onDocumentChanged,
    onDocumentClosed
  });
})();
