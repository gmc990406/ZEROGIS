/* ZEROGIS Unified Spatial Snapping Service & Screen-Space Indicator
   Reference: ztgeo_desktop (SnapConfig, SnapScope, SnapIndicator, SnappingServiceImpl)
   Zero-latency 60fps screen-space snapping via MapLibre queryRenderedFeatures. */
(() => {
  "use strict";
  if (window.GWSnapper) return;

  const STORAGE_KEY = "gw.editor.snapping.v1";
  const NS = "http://www.w3.org/2000/svg";
  const DEFAULTS = {
    enabled: true,
    vertex: true,
    segment: true,
    midpoint: false,
    tolerancePx: 10,
    scope: "editable_layers",
    priority: "vertex_first"
  };

  const g = () => window.GeoWorkspace;
  const st = () => g()?.state;
  const ed = () => window.GWEditor;
  const rawMap = () => st()?.map?.raw || null;

  let cfg = loadConfig();
  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved && typeof saved === "object") {
        const merged = { ...DEFAULTS, ...saved };
        merged.tolerancePx = Math.max(1, Math.min(100, Math.round(Number(merged.tolerancePx) || 10)));
        if (!["editable_layers", "all_visible"].includes(merged.scope)) merged.scope = "editable_layers";
        if (!["vertex_first", "nearest"].includes(merged.priority)) merged.priority = "vertex_first";
        if (!merged.vertex && !merged.segment && !merged.midpoint) merged.vertex = true;
        return merged;
      }
    } catch (_) {}
    return { ...DEFAULTS };
  }

  function saveConfig() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch (_) {}
  }

  function setConfig(patch) {
    if (!patch || typeof patch !== "object") return { ...cfg };
    const next = { ...cfg, ...patch };
    next.enabled = Boolean(next.enabled);
    next.vertex = Boolean(next.vertex);
    next.segment = Boolean(next.segment);
    next.midpoint = Boolean(next.midpoint);
    if (!next.vertex && !next.segment && !next.midpoint) next.vertex = true;
    next.tolerancePx = Math.max(1, Math.min(100, Math.round(Number(next.tolerancePx) || 10)));
    if (!["editable_layers", "all_visible"].includes(next.scope)) next.scope = "editable_layers";
    if (!["vertex_first", "nearest"].includes(next.priority)) next.priority = "vertex_first";
    cfg = next;
    saveConfig();
    syncRibbon();
    if (!cfg.enabled) clearIndicator();
    document.dispatchEvent(new CustomEvent("gw:snapping-changed", { detail: { ...cfg } }));
    return { ...cfg };
  }

  /* ── Screen-Space SVG Snap Indicator (Cursor Search Ring + Hit Marker) ── */
  let indSvg = null, indMap = null, searchRing = null, hitRing = null, hitTag = null;

  function ensureIndicator() {
    const m = st()?.map;
    if (!m) return false;
    const container = m.getContainer?.();
    if (!container) return false;
    if (indSvg && indSvg.isConnected && indMap === m) return true;
    indSvg?.remove();
    indMap = m;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "gw-snap-overlay");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:9;pointer-events:none;overflow:hidden;display:none;";

    searchRing = document.createElementNS(NS, "circle");
    searchRing.setAttribute("fill", "none");
    searchRing.setAttribute("stroke-width", "1.25");
    searchRing.setAttribute("stroke-dasharray", "3 2.5");

    hitRing = document.createElementNS(NS, "circle");
    hitRing.setAttribute("fill", "rgba(16, 185, 129, 0.16)");
    hitRing.setAttribute("stroke", "#0d9488");
    hitRing.setAttribute("stroke-width", "2");
    hitRing.style.display = "none";

    hitTag = document.createElementNS(NS, "text");
    hitTag.setAttribute("font-size", "10.5");
    hitTag.setAttribute("font-weight", "600");
    hitTag.setAttribute("font-family", '"Segoe UI","Microsoft YaHei",sans-serif');
    hitTag.setAttribute("fill", "#0b6e65");
    hitTag.setAttribute("stroke", "#ffffff");
    hitTag.setAttribute("stroke-width", "3");
    hitTag.setAttribute("paint-order", "stroke fill");
    hitTag.style.display = "none";

    svg.append(searchRing, hitRing, hitTag);
    container.append(svg);
    indSvg = svg;
    return true;
  }

  function renderIndicator(cursorPt, hitResult) {
    if (!cfg.enabled || !cursorPt || !ensureIndicator()) {
      clearIndicator();
      return;
    }
    const r = cfg.tolerancePx;
    indSvg.style.display = "";
    searchRing.setAttribute("cx", cursorPt.x.toFixed(1));
    searchRing.setAttribute("cy", cursorPt.y.toFixed(1));
    searchRing.setAttribute("r", String(r));
    searchRing.setAttribute("stroke", hitResult?.hit ? "#0d9488" : "rgba(92, 112, 128, 0.72)");

    if (hitResult?.hit && hitResult.screenPt) {
      const hp = hitResult.screenPt;
      const hitR = Math.max(3.6, Math.min(8, r * 0.28));
      hitRing.setAttribute("cx", hp.x.toFixed(1));
      hitRing.setAttribute("cy", hp.y.toFixed(1));
      hitRing.setAttribute("r", hitR.toFixed(1));
      hitRing.setAttribute("stroke", hitResult.type === "segment" ? "#0284c7" : "#0d9488");
      hitRing.setAttribute("fill", hitResult.type === "segment" ? "rgba(2,132,199,0.18)" : "rgba(16,185,129,0.2)");
      hitRing.style.display = "";

      hitTag.textContent = hitResult.label || "";
      hitTag.setAttribute("fill", hitResult.type === "segment" ? "#0369a1" : "#0b6e65");
      hitTag.setAttribute("x", (hp.x + hitR + 6).toFixed(1));
      hitTag.setAttribute("y", (hp.y - hitR - 3).toFixed(1));
      hitTag.style.display = hitResult.label ? "" : "none";
    } else {
      hitRing.style.display = "none";
      hitTag.style.display = "none";
    }
  }

  function clearIndicator() {
    if (indSvg) indSvg.style.display = "none";
    if (hitRing) hitRing.style.display = "none";
    if (hitTag) hitTag.style.display = "none";
  }

  /* ── Layer Scope & Geometry Snapping Math ─────────────────────────────── */
  function collectTargetRenderLayers() {
    const map = st()?.map;
    const raw = rawMap();
    const layers = st()?.layers || [];
    if (!map || !raw) return [];
    const wantEditable = cfg.scope === "editable_layers";
    const allowedLayers = [];
    for (const l of layers) {
      if (!l || l.visible === false || l.kind === "raster" || l.kind === "table") continue;
      if (wantEditable) {
        const entry = ed()?.entryFor?.(l);
        if (!entry || !["clean", "dirty"].includes(entry.session?.state)) continue;
      }
      allowedLayers.push(l);
    }
    if (!allowedLayers.length) return [];

    const out = [];
    const items = [...(map._items || [])];
    for (const l of allowedLayers) {
      const renderer = st()?.geo?.get?.(l.id) || items.find(x => x && x.layer === l);
      if (renderer) {
        if (Array.isArray(renderer.names)) {
          for (const n of renderer.names) {
            if (n && !n.endsWith("-overview") && raw.getLayer(n)) out.push(n);
          }
        }
        if (Array.isArray(renderer._layers)) {
          for (const n of renderer._layers) {
            if (n && raw.getLayer(n)) out.push(n);
          }
        }
        if (raw.getLayer(renderer.id + "-marker")) out.push(renderer.id + "-marker");
      }
    }
    // Include active editor draft overlays (created/modified unsaved features)
    for (const item of items) {
      if (item && item._gwEditorOverlay && Array.isArray(item._layers)) {
        for (const n of item._layers) {
          if (n && raw.getLayer(n)) out.push(n);
        }
      }
    }
    return [...new Set(out)];
  }

  function pointToSegmentScreen(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-6) return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay), t: 0 };
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const qx = ax + t * dx, qy = ay + t * dy;
    return { x: qx, y: qy, dist: Math.hypot(px - qx, py - qy), t };
  }

  function extractCoordRings(geom) {
    const rings = [];
    if (!geom || !geom.type) return rings;
    const c = geom.coordinates;
    switch (geom.type) {
      case "Point": rings.push({ pts: [c], isPoint: true, closed: false }); break;
      case "MultiPoint": (c || []).forEach(p => rings.push({ pts: [p], isPoint: true, closed: false })); break;
      case "LineString": if (Array.isArray(c)) rings.push({ pts: c, isPoint: false, closed: false }); break;
      case "MultiLineString": (c || []).forEach(line => Array.isArray(line) && rings.push({ pts: line, isPoint: false, closed: false })); break;
      case "Polygon": (c || []).forEach(r => Array.isArray(r) && rings.push({ pts: r, isPoint: false, closed: true })); break;
      case "MultiPolygon": (c || []).forEach(poly => (poly || []).forEach(r => Array.isArray(r) && rings.push({ pts: r, isPoint: false, closed: true }))); break;
      case "GeometryCollection": (geom.geometries || []).forEach(g0 => rings.push(...extractCoordRings(g0))); break;
    }
    return rings;
  }

  function snapAtClientXY(clientX, clientY, opts = {}) {
    const m = st()?.map, raw = rawMap();
    if (!m || !raw) return { hit: false, latlng: null };
    const box = m.getContainer().getBoundingClientRect();
    const px = clientX - box.left, py = clientY - box.top;
    const rawLL = raw.unproject([px, py]);
    const fallbackLL = { lat: rawLL.lat, lng: rawLL.lng };

    if (!cfg.enabled) {
      clearIndicator();
      return { hit: false, latlng: fallbackLL };
    }

    const tol = cfg.tolerancePx;
    const qLayers = collectTargetRenderLayers();
    let bestVertex = null;
    let bestMid = null;
    let bestSeg = null;

    if (qLayers.length) {
      let feats = [];
      try {
        feats = raw.queryRenderedFeatures([[px - tol, py - tol], [px + tol, py + tol]], { layers: qLayers }) || [];
      } catch (_) { feats = []; }

      const excl = opts.excludeFeature;
      const exclFid = excl?.fid != null ? String(excl.fid) : null;

      // Compute geographic tolerance bbox once so vertices/segments outside cursor box
      // are rejected in O(1) numeric comparison before calling raw.project().
      const padTol = tol + 2;
      const llNW = raw.unproject([px - padTol, py - padTol]);
      const llSE = raw.unproject([px + padTol, py + padTol]);
      const minLng = Math.min(llNW.lng, llSE.lng);
      const maxLng = Math.max(llNW.lng, llSE.lng);
      const minLat = Math.min(llNW.lat, llSE.lat);
      const maxLat = Math.max(llNW.lat, llSE.lat);

      const MAX_SCANNED_PTS = 8000;
      const FRAME_BUDGET_MS = 6;
      const tStart = performance.now();
      let scannedPts = 0;
      let budgetExceeded = false;

      for (let fi = 0; fi < Math.min(feats.length, 60) && !budgetExceeded; fi++) {
        const f = feats[fi];
        if (!f?.geometry) continue;
        if (exclFid !== null) {
          const fidCandidate = f.id ?? f.properties?.__gw_editor_fid ?? f.properties?.FID ?? f.properties?.fid;
          if (fidCandidate != null && String(fidCandidate) === exclFid) continue;
        }
        const rings = extractCoordRings(f.geometry);
        for (const ring of rings) {
          if (budgetExceeded) break;
          const pts = ring.pts;
          if (!pts || !pts.length) continue;

          // Lazy projection cache per ring: only project vertices inside tol bbox or endpoints of intersecting segments
          let projCache = null;
          const getProj = (idx) => {
            if (!projCache) projCache = new Map();
            let sp = projCache.get(idx);
            if (sp !== undefined) return sp;
            const p = pts[idx];
            if (!Array.isArray(p) || p.length < 2) { projCache.set(idx, null); return null; }
            const s = raw.project([p[0], p[1]]);
            sp = { x: s.x, y: s.y, lng: p[0], lat: p[1] };
            projCache.set(idx, sp);
            return sp;
          };

          const checkSeg = !ring.isPoint && (cfg.segment || cfg.midpoint);
          const nPts = pts.length;

          for (let i = 0; i < nPts; i++) {
            scannedPts++;
            if ((scannedPts & 255) === 0 && (scannedPts >= MAX_SCANNED_PTS || performance.now() - tStart >= FRAME_BUDGET_MS)) {
              budgetExceeded = true;
              break;
            }
            const p = pts[i];
            if (!Array.isArray(p) || p.length < 2) continue;
            const lng = p[0], lat = p[1];

            // 1) Vertex/endpoint check with O(1) geographic bbox early-reject
            if (cfg.vertex && lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat) {
              const sp = getProj(i);
              if (sp) {
                const d = Math.hypot(px - sp.x, py - sp.y);
                if (d <= tol && (!bestVertex || d < bestVertex.distPx)) {
                  const isEndpoint = !ring.closed && !ring.isPoint && (i === 0 || i === nPts - 1);
                  bestVertex = {
                    hit: true,
                    latlng: { lat, lng },
                    screenPt: { x: sp.x, y: sp.y },
                    type: isEndpoint ? "endpoint" : "vertex",
                    label: isEndpoint ? "端点" : "顶点",
                    distPx: d
                  };
                }
              }
            }

            // 2) Segment/midpoint check with O(1) segment-bbox early-reject
            if (checkSeg && i + 1 < nPts) {
              const q = pts[i + 1];
              if (!Array.isArray(q) || q.length < 2) continue;
              const qLng = q[0], qLat = q[1];
              if (
                (lng < minLng && qLng < minLng) ||
                (lng > maxLng && qLng > maxLng) ||
                (lat < minLat && qLat < minLat) ||
                (lat > maxLat && qLat > maxLat)
              ) {
                continue;
              }
              const a = getProj(i), b = getProj(i + 1);
              if (!a || !b) continue;
              if (cfg.midpoint) {
                const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
                const dm = Math.hypot(px - mx, py - my);
                if (dm <= tol && (!bestMid || dm < bestMid.distPx)) {
                  bestMid = {
                    hit: true,
                    latlng: { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 },
                    screenPt: { x: mx, y: my },
                    type: "midpoint",
                    label: "中点",
                    distPx: dm
                  };
                }
              }
              if (cfg.segment) {
                const seg = pointToSegmentScreen(px, py, a.x, a.y, b.x, b.y);
                if (seg.dist <= tol && (!bestSeg || seg.dist < bestSeg.distPx)) {
                  const ll = {
                    lat: a.lat + seg.t * (b.lat - a.lat),
                    lng: a.lng + seg.t * (b.lng - a.lng)
                  };
                  bestSeg = {
                    hit: true,
                    latlng: ll,
                    screenPt: { x: seg.x, y: seg.y },
                    type: "segment",
                    label: "边线",
                    distPx: seg.dist
                  };
                }
              }
            }
          }
        }
      }
    }

    let chosen = null;
    if (cfg.priority === "vertex_first") {
      if (bestVertex && bestMid) chosen = bestVertex.distPx <= bestMid.distPx ? bestVertex : bestMid;
      else chosen = bestVertex || bestMid || bestSeg;
    } else {
      const cands = [bestVertex, bestMid, bestSeg].filter(Boolean);
      cands.sort((a, b) => a.distPx - b.distPx);
      chosen = cands[0] || null;
    }

    const cursorPt = { x: px, y: py };
    if (!opts.silentIndicator) renderIndicator(cursorPt, chosen);
    return chosen || { hit: false, latlng: fallbackLL };
  }

  function resolveEvent(event, opts = {}) {
    if (!event || typeof event.clientX !== "number") return null;
    return snapAtClientXY(event.clientX, event.clientY, opts).latlng;
  }

  /* ── Ribbon Sync & Settings Dialog ────────────────────────────────────── */
  function syncRibbon() {
    document.querySelectorAll("[data-gw-snap-toggle]").forEach(btn => {
      btn.classList.toggle("active", cfg.enabled);
      btn.classList.toggle("gw-command-active", cfg.enabled);
      btn.setAttribute("aria-pressed", String(cfg.enabled));
      const dot = btn.querySelector(".gw-snap-dot");
      if (dot) dot.classList.toggle("is-on", cfg.enabled);
    });
    document.querySelectorAll("[data-gw-snap-type]").forEach(btn => {
      const key = btn.dataset.gwSnapType;
      const on = Boolean(cfg[key]);
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
      btn.disabled = !cfg.enabled;
    });
    document.querySelectorAll("[data-gw-snap-scope]").forEach(sel => {
      sel.value = cfg.scope;
      sel.disabled = !cfg.enabled;
      sel.dispatchEvent(new Event("change", { bubbles: false }));
    });
    document.querySelectorAll("[data-gw-snap-tol]").forEach(inp => {
      if (document.activeElement !== inp) inp.value = String(cfg.tolerancePx);
      inp.disabled = !cfg.enabled;
    });
  }

  function bindRibbon(root = document) {
    root.querySelectorAll("[data-gw-snap-toggle]").forEach(btn => {
      if (btn.dataset.gwSnapBound) return;
      btn.dataset.gwSnapBound = "1";
      btn.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        setConfig({ enabled: !cfg.enabled });
      });
    });
    root.querySelectorAll("[data-gw-snap-type]").forEach(btn => {
      if (btn.dataset.gwSnapBound) return;
      btn.dataset.gwSnapBound = "1";
      btn.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.dataset.gwSnapType;
        const nextVal = !cfg[key];
        const test = { ...cfg, [key]: nextVal };
        if (!test.vertex && !test.segment && !test.midpoint) {
          g()?.toast?.("请至少保留一种捕捉类型", true);
          return;
        }
        setConfig({ [key]: nextVal });
      });
    });
    root.querySelectorAll("[data-gw-snap-scope]").forEach(sel => {
      if (sel.dataset.gwSnapBound) return;
      sel.dataset.gwSnapBound = "1";
      sel.addEventListener("change", () => setConfig({ scope: sel.value }));
    });
    root.querySelectorAll("[data-gw-snap-tol]").forEach(inp => {
      if (inp.dataset.gwSnapBound) return;
      inp.dataset.gwSnapBound = "1";
      const commitTol = () => setConfig({ tolerancePx: Number(inp.value) || 10 });
      inp.addEventListener("change", commitTol);
      inp.addEventListener("blur", commitTol);
    });
    syncRibbon();
  }

  function openDialog() {
    const modalScrim = document.getElementById("modal-scrim");
    const titleEl = document.getElementById("modal-title");
    const contentEl = document.getElementById("modal-content");
    const confirmBtn = document.getElementById("modal-confirm");
    const dismissBtn = document.getElementById("modal-dismiss");
    const closeBtn = document.getElementById("modal-close");
    if (!modalScrim || !titleEl || !contentEl || !confirmBtn) return;

    titleEl.textContent = "空间捕捉设置";
    contentEl.innerHTML = `
      <div class="gw-snap-dlg">
        <label class="gw-snap-dlg-master">
          <input type="checkbox" id="gw-dlg-snap-on" ${cfg.enabled ? "checked" : ""}>
          <span class="gw-snap-dlg-master-txt">
            <strong>启用空间捕捉</strong>
            <small>在绘制、修整、分割与折点编辑时自动吸附到邻近几何特征</small>
          </span>
          <span class="gw-snap-dlg-pill ${cfg.enabled ? "is-on" : ""}" id="gw-dlg-snap-badge">${cfg.enabled ? "已开启" : "已关闭"}</span>
        </label>

        <div class="gw-snap-dlg-card">
          <div class="gw-snap-dlg-sec">捕捉目标类型</div>
          <div class="gw-snap-dlg-types">
            <label class="gw-snap-dlg-type">
              <input type="checkbox" id="gw-dlg-snap-v" ${cfg.vertex ? "checked" : ""}>
              <span>顶点 / 端点</span>
            </label>
            <label class="gw-snap-dlg-type">
              <input type="checkbox" id="gw-dlg-snap-s" ${cfg.segment ? "checked" : ""}>
              <span>几何边线</span>
            </label>
            <label class="gw-snap-dlg-type">
              <input type="checkbox" id="gw-dlg-snap-m" ${cfg.midpoint ? "checked" : ""}>
              <span>线段中点</span>
            </label>
          </div>
        </div>

        <div class="gw-snap-dlg-card">
          <div class="gw-snap-dlg-sec">容差与匹配规则</div>
          <div class="gw-snap-dlg-grid">
            <label class="gw-snap-dlg-field">
              <span>捕捉容差 (px)</span>
              <input type="number" id="gw-dlg-snap-tol" min="1" max="100" value="${cfg.tolerancePx}">
            </label>
            <label class="gw-snap-dlg-field">
              <span>作用图层范围</span>
              <select id="gw-dlg-snap-scope">
                <option value="editable_layers" ${cfg.scope === "editable_layers" ? "selected" : ""}>仅可编辑图层</option>
                <option value="all_visible" ${cfg.scope === "all_visible" ? "selected" : ""}>全部可见矢量图层</option>
              </select>
            </label>
          </div>
          <label class="gw-snap-dlg-field" style="margin-top:10px">
            <span>命中优先级</span>
            <select id="gw-dlg-snap-prio">
              <option value="vertex_first" ${cfg.priority === "vertex_first" ? "selected" : ""}>顶点 / 中点优先于边线</option>
              <option value="nearest" ${cfg.priority === "nearest" ? "selected" : ""}>屏幕最近距离优先</option>
            </select>
          </label>
        </div>
      </div>`;

    const masterChk = document.getElementById("gw-dlg-snap-on");
    const badgeEl = document.getElementById("gw-dlg-snap-badge");
    masterChk?.addEventListener("change", () => {
      const on = Boolean(masterChk.checked);
      if (badgeEl) {
        badgeEl.textContent = on ? "已开启" : "已关闭";
        badgeEl.classList.toggle("is-on", on);
      }
    });

    const close = () => { modalScrim.hidden = true; };
    dismissBtn.onclick = close;
    if (closeBtn) closeBtn.onclick = close;
    confirmBtn.textContent = "应用设置";
    confirmBtn.onclick = () => {
      setConfig({
        enabled: document.getElementById("gw-dlg-snap-on")?.checked,
        vertex: document.getElementById("gw-dlg-snap-v")?.checked,
        segment: document.getElementById("gw-dlg-snap-s")?.checked,
        midpoint: document.getElementById("gw-dlg-snap-m")?.checked,
        tolerancePx: Number(document.getElementById("gw-dlg-snap-tol")?.value) || 10,
        scope: document.getElementById("gw-dlg-snap-scope")?.value || "editable_layers",
        priority: document.getElementById("gw-dlg-snap-prio")?.value || "vertex_first"
      });
      close();
      g()?.toast?.("捕捉设置已更新");
    };
    modalScrim.hidden = false;
  }

  document.addEventListener("gw:before-tool-change", () => clearIndicator());
  document.addEventListener("gw:ui-ready", () => bindRibbon(document));
  window.addEventListener("blur", () => clearIndicator());

  window.GWSnapper = Object.freeze({
    getConfig: () => ({ ...cfg }),
    setConfig,
    toggle: () => setConfig({ enabled: !cfg.enabled }),
    snapAtClientXY,
    resolveEvent,
    clearIndicator,
    bindRibbon,
    syncRibbon,
    openDialog
  });
})();
