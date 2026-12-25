/* GeoWorkspaceStudio Cartography M5: Map Series (Atlas) Configuration, Live Preview & Batch Export */
(() => {
  "use strict";
  if (window.GWLayoutM5) return;

  const L = () => window.GWLayouts;
  const M4 = () => window.GWLayoutM4;

  // Per-layout runtime cache (not serialized to .zgis): { key, fields, items }
  const seriesCache = new Map();
  let previewVisible = false;
  let exportFormat = "pdf";
  let exportDpi = 300;
  let exportRange = ""; // "" = all, or "1-5,8"
  let exportPath = "";
  let isBatchExporting = false;
  let cancelRequested = false;
  let batchProgress = { current: 0, total: 0, label: "" };
  let lastAtlasResult = null;
  let isLoadingIndex = false;

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function ensureConfig(layout) {
    if (!layout) return null;
    if (!layout.mapSeries || typeof layout.mapSeries !== "object") {
      const firstMf = (layout.elements || []).find((e) => e.type === "mapFrame");
      layout.mapSeries = {
        enabled: false,
        map_frame_id: firstMf?.id || null,
        index_layer_id: null,
        name_field: "",
        sort_field: "",
        sort_desc: false,
        scale_mode: "best_fit", // "best_fit" | "fixed" | "field"
        margin_pct: 12,
        fixed_scale: 5000,
        scale_field: "",
        filter_field: "",
        filter_op: "contains",
        filter_value: "",
        highlight_current: false,
        mask_surrounding: false,
        file_name_template: "{{index}}_{{name}}",
        current_index: 0,
      };
    }
    const cfg = layout.mapSeries;
    // Auto-bind first MapFrame if missing or deleted
    const mfs = (layout.elements || []).filter((e) => e.type === "mapFrame");
    if (!cfg.map_frame_id || !mfs.some((m) => m.id === cfg.map_frame_id)) {
      cfg.map_frame_id = mfs[0]?.id || null;
    }
    return cfg;
  }

  function getBoundMapFrame(layout) {
    const cfg = ensureConfig(layout);
    if (!cfg) return null;
    return (layout.elements || []).find((e) => e.id === cfg.map_frame_id && e.type === "mapFrame")
      || (layout.elements || []).find((e) => e.type === "mapFrame")
      || null;
  }

  function getVectorLayers(layout) {
    const mf = getBoundMapFrame(layout);
    const doc = mf?.props?.map_id
      ? window.GWDocuments?.getDocument?.(mf.props.map_id)
      : window.GWDocuments?.getDocument?.();
    const layers = doc?.layers || [];
    return layers.filter((l) => l && l.kind !== "table" && l.kind !== "raster");
  }

  function getLayerFields(layer) {
    if (!layer) return [];
    const seen = new Set();
    const out = [];
    const push = (f) => {
      const name = typeof f === "string" ? f : (f?.name || f?.key || "");
      if (name && !seen.has(name)) { seen.add(name); out.push(name); }
    };
    if (Array.isArray(layer.fields)) layer.fields.forEach(push);
    if (Array.isArray(layer.nativeStyleFields)) layer.nativeStyleFields.forEach(push);
    if (Array.isArray(layer.nativeRegistration?.layer?.fields)) {
      layer.nativeRegistration.layer.fields.forEach(push);
    }
    if (!out.length && Array.isArray(layer.features)) {
      for (const ft of layer.features.slice(0, 5)) {
        Object.keys(ft?.properties || {}).forEach(push);
      }
    }
    return out;
  }

  function geomBbox(geom) {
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
    if (geom.type === "GeometryCollection") {
      for (const g of geom.geometries || []) {
        const b = geomBbox(g);
        if (b) {
          minX = Math.min(minX, b[0]); minY = Math.min(minY, b[1]);
          maxX = Math.max(maxX, b[2]); maxY = Math.max(maxY, b[3]);
        }
      }
    } else {
      visit(geom.coordinates);
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
    return [minX, minY, maxX, maxY];
  }

  function sortItems(items, sortField, sortDesc) {
    if (!sortField) return items;
    const dir = sortDesc ? -1 : 1;
    return items.slice().sort((a, b) => {
      const va = sortField === "__FID__" ? a.fid : a.properties?.[sortField];
      const vb = sortField === "__FID__" ? b.fid : b.properties?.[sortField];
      const na = Number(va), nb = Number(vb);
      if (va !== "" && vb !== "" && Number.isFinite(na) && Number.isFinite(nb)) {
        return (na - nb) * dir;
      }
      return String(va ?? "").localeCompare(String(vb ?? ""), "zh-Hans-CN", { numeric: true }) * dir;
    });
  }

  function formatItemName(item, nameField, idx) {
    if (nameField === "__FID__") return `要素 ${item.fid}`;
    const raw = nameField ? item.properties?.[nameField] : null;
    const txt = raw !== undefined && raw !== null ? String(raw).trim() : "";
    return txt || `第 ${idx + 1} 页 (FID ${item.fid})`;
  }


  function filterRawItems(rawItems, cfg) {
    const fField = String(cfg?.filter_field || "").trim();
    const fVal = String(cfg?.filter_value ?? "").trim();
    const op = cfg?.filter_op || "contains";
    if (!fField || !fVal) return rawItems;
    const fLow = fVal.toLowerCase();
    const fNum = Number(fVal);
    return rawItems.filter((it) => {
      const v = it?.properties?.[fField];
      const s = String(v ?? "").trim();
      const sLow = s.toLowerCase();
      if (op === "eq") return sLow === fLow;
      if (op === "neq") return sLow !== fLow;
      if (op === "gt") return Number.isFinite(fNum) && Number(s) > fNum;
      if (op === "lt") return Number.isFinite(fNum) && Number(s) < fNum;
      return sLow.includes(fLow);
    });
  }

  function formatFileStem(item, cfg) {
    const tpl = String(cfg?.file_name_template || "{{index}}_{{name}}").trim() || "{{index}}_{{name}}";
    let out = tpl
      .replaceAll("{{index}}", String(item.index || 1).padStart(3, "0"))
      .replaceAll("{{name}}", String(item.name || "page"));
    if (item.properties) {
      out = out.replace(/\{\{field:([^}]+)\}\}/g, (_, k) => {
        const val = item.properties[k.trim()];
        return val === undefined || val === null ? "" : String(val);
      });
    }
    return out.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_").slice(0, 80) || `${String(item.index || 1).padStart(3, "0")}_${item.name}`;
  }

  function renderSeriesMaskOverlay(layout, mf, item, cfg) {
    const box = document.querySelector(`.gw-layout-el[data-el-id="${mf.id}"] > .gw-mf-inner`);
    if (!box) return;
    let maskEl = box.querySelector(":scope > .gw-mf-series-mask");
    if ((!cfg?.highlight_current && !cfg?.mask_surrounding) || !item?.bbox) {
      if (maskEl) maskEl.remove();
      return;
    }
    const glMap = L()?.mapFrameRenderers?.get?.(mf.id)?.glMap;
    if (!glMap || typeof glMap.project !== "function") return;
    const [minX, minY, maxX, maxY] = item.bbox;
    const nw = glMap.project([minX, maxY]);
    const se = glMap.project([maxX, minY]);
    const x = Math.min(nw.x, se.x);
    const y = Math.min(nw.y, se.y);
    const w = Math.max(6, Math.abs(se.x - nw.x));
    const h = Math.max(6, Math.abs(se.y - nw.y));
    const bw = box.clientWidth || 300;
    const bh = box.clientHeight || 200;
    if (!maskEl) {
      maskEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      maskEl.setAttribute("class", "gw-mf-series-mask");
      box.appendChild(maskEl);
    }
    maskEl.setAttribute("viewBox", `0 0 ${bw} ${bh}`);
    const maskPath = cfg.mask_surrounding
      ? `<path d="M0 0 H${bw} V${bh} H0 Z M${x.toFixed(1)} ${y.toFixed(1)} H${(x + w).toFixed(1)} V${(y + h).toFixed(1)} H${x.toFixed(1)} Z" fill="rgba(255,255,255,0.62)" fill-rule="evenodd"/>`
      : "";
    const hiRect = cfg.highlight_current
      ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="none" stroke="#dc2626" stroke-width="2.2" stroke-dasharray="6,3"/>`
      : "";
    maskEl.innerHTML = maskPath + hiRect;
  }

  async function loadSeriesItems(layout, { force = false } = {}) {
    const cfg = ensureConfig(layout);
    if (!cfg) return { fields: [], items: [] };
    const layers = getVectorLayers(layout);
    const layer = layers.find((l) => l.id === cfg.index_layer_id) || null;
    if (!layer) {
      seriesCache.delete(layout.id);
      return { fields: [], items: [] };
    }

    const cacheKey = `${layer.id}|${layer.sourcePath || ""}|${layer.nativeRegistration?.id || ""}|${layer.features?.length || 0}`;
    const cached = seriesCache.get(layout.id);
    if (!force && cached && cached.key === cacheKey) {
      const sorted = sortItems(filterRawItems(cached.rawItems, cfg), cfg.sort_field, cfg.sort_desc);
      const items = sorted.map((it, idx) => ({
        ...it,
        index: idx + 1,
        count: sorted.length,
        name: formatItemName(it, cfg.name_field, idx),
      }));
      cached.items = items;
      return { fields: cached.fields, items };
    }

    isLoadingIndex = true;
    renderSeriesPanel();
    try {
      let fields = getLayerFields(layer);
      const rawItems = [];

      if (layer.nativeMvt && layer.nativeRegistration?.id && layer.sourcePath) {
        const token = layer.nativeRegistration.id;
        if (!fields.length) {
          try {
            const sfRes = await window.GWSystem.api("/api/gis-v2/style-fields", {
              method: "POST",
              data: { token },
            });
            if (Array.isArray(sfRes?.fields) && sfRes.fields.length) {
              const names = sfRes.fields.filter((f) => f && typeof f.name === "string").slice(0, 128).map((f) => f.name);
              layer.nativeStyleFields = names;
              fields = names;
            }
          } catch (_) {}
        }
        const cleanFields = (fields || []).map((f) => String(f || "").trim()).filter(Boolean);
        const cols = cleanFields.length
          ? cleanFields.slice(0, 40).map((f) => ({ key: f, label: f }))
          : [{ key: "__fid__", label: "FID" }];
        const preview = await window.GWSystem.api("/api/attributes/preview-rows", {
          method: "POST",
          data: {
            source: { path: layer.sourcePath, layer: layer.sourceLayer || "" },
            columns: cols,
            limit: 2000,
          },
        });
        const rows = Array.isArray(preview?.rows) ? preview.rows : [];
        const fids = rows.map((r) => Number(r.fid)).filter((n) => Number.isSafeInteger(n) && n >= 0);
        const envMap = new Map();
        if (fids.length) {
          for (let i = 0; i < fids.length; i += 500) {
            const batch = fids.slice(i, i + 500);
            const envRes = await window.GWSystem.api("/api/gis-v2/features/envelopes", {
              method: "POST",
              data: { token, fids: batch },
            });
            for (const f of envRes?.features || []) {
              if ([f.minX, f.minY, f.maxX, f.maxY].every(Number.isFinite)) {
                envMap.set(Number(f.id), [f.minX, f.minY, f.maxX, f.maxY]);
              }
            }
          }
        }
        for (const r of rows) {
          const fid = Number(r.fid);
          const bbox = envMap.get(fid);
          if (!bbox) continue;
          const props = {};
          const cells = Array.isArray(r.cells) ? r.cells : [];
          cols.forEach((c, idx) => { props[c.key] = cells[idx] ?? ""; });
          rawItems.push({ fid, properties: props, bbox });
        }
      } else {
        const feats = Array.isArray(layer.features) ? layer.features : [];
        if (!fields.length && feats.length) {
          fields = Object.keys(feats[0]?.properties || {});
        }
        feats.forEach((f, i) => {
          const bbox = geomBbox(f?.geometry);
          if (!bbox) return;
          rawItems.push({
            fid: f.id ?? i + 1,
            properties: { ...(f.properties || {}) },
            bbox,
          });
        });
      }

      if (!cfg.name_field && fields.length) {
        const prefer = fields.find((f) => /name|mc|名称|地名|宗地|编号|bh|title/i.test(f));
        cfg.name_field = prefer || fields[0];
      }

      const sorted = sortItems(filterRawItems(rawItems, cfg), cfg.sort_field, cfg.sort_desc);
      const items = sorted.map((it, idx) => ({
        ...it,
        index: idx + 1,
        count: sorted.length,
        name: formatItemName(it, cfg.name_field, idx),
      }));
      seriesCache.set(layout.id, { key: cacheKey, fields, rawItems, items });
      if (cfg.current_index >= items.length) cfg.current_index = 0;
      return { fields, items };
    } catch (err) {
      L()?.toast?.(`加载索引图层失败：${err?.message || err}`, true);
      return { fields: getLayerFields(layer), items: [] };
    } finally {
      isLoadingIndex = false;
      renderSeriesPanel();
      renderPreviewBar();
    }
  }

  function getCachedItems(layout) {
    const cfg = ensureConfig(layout);
    const cached = seriesCache.get(layout?.id);
    if (!cached || !cfg) return [];
    const sorted = sortItems(cached.rawItems, cfg.sort_field, cfg.sort_desc);
    cached.items = sorted.map((it, idx) => ({
      ...it,
      index: idx + 1,
      count: sorted.length,
      name: formatItemName(it, cfg.name_field, idx),
    }));
    return cached.items;
  }

  function getActiveSeriesContext(layout) {
    const cfg = layout?.mapSeries;
    if (!cfg || !cfg.enabled) return null;
    const items = getCachedItems(layout);
    if (!items.length) return null;
    const idx = Math.max(0, Math.min(items.length - 1, Number(cfg.current_index) || 0));
    return items[idx] || null;
  }

  function computeFitView(bbox, mf, cfg) {
    const api = L();
    const [minLon, minLat, maxLon, maxLat] = bbox;
    const centerLat = (minLat + maxLat) / 2;
    const centerLon = (minLon + maxLon) / 2;

    if (cfg.scale_mode === "fixed") {
      const denom = Math.max(10, Number(cfg.fixed_scale) || 5000);
      const zoom = api?.zoomFromScale?.(denom, centerLat) ?? 15;
      return { center: [centerLat, centerLon], zoom, scale: denom };
    }

    // Best fit with margin_pct buffer inside MapFrame physical size
    const marginFactor = 1 + Math.max(0, Math.min(80, Number(cfg.margin_pct) || 12)) / 100;
    const cosLat = Math.max(0.05, Math.cos((centerLat * Math.PI) / 180));
    const groundWm = Math.max(10, (maxLon - minLon) * 111319.49 * cosLat * marginFactor);
    const groundHm = Math.max(10, (maxLat - minLat) * 111132.95 * marginFactor);
    const frameWm = Math.max(0.01, (Number(mf.geometry?.width_mm) || 180) / 1000);
    const frameHm = Math.max(0.01, (Number(mf.geometry?.height_mm) || 120) / 1000);
    const rawScale = Math.max(groundWm / frameWm, groundHm / frameHm, 100);
    const zoom = api?.zoomFromScale?.(rawScale, centerLat) ?? 14;
    const clampedZoom = Math.max(1, Math.min(20.5, zoom));
    const finalScale = api?.scaleFromZoom?.(clampedZoom, centerLat) || rawScale;
    return { center: [centerLat, centerLon], zoom: clampedZoom, scale: finalScale };
  }

  function waitForMapIdle(glMap, timeoutMs = 1800) {
    if (!glMap) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        if (glMap.loaded?.() && !glMap.isMoving?.()) {
          glMap.once("render", finish);
          glMap.triggerRepaint?.();
        } else {
          glMap.once("idle", finish);
        }
      } catch (_) {
        finish();
        return;
      }
      setTimeout(finish, timeoutMs);
    });
  }

  async function applySeriesIndex(layout, targetIndex, { waitForRender = false } = {}) {
    const api = L();
    const cfg = ensureConfig(layout);
    const mf = getBoundMapFrame(layout);
    const items = getCachedItems(layout);
    if (!api || !cfg || !mf || !items.length) return null;

    const idx = Math.max(0, Math.min(items.length - 1, Number(targetIndex) || 0));
    cfg.current_index = idx;
    cfg.enabled = true;
    const item = items[idx];

    const effCfg = { ...cfg };
    if (cfg.scale_mode === "field" && cfg.scale_field && item?.properties) {
      const fv = Number(item.properties[cfg.scale_field]);
      if (Number.isFinite(fv) && fv >= 100) {
        effCfg.scale_mode = "fixed";
        effCfg.fixed_scale = fv;
      }
    }
    const view = computeFitView(item.bbox, mf, effCfg);
    mf.props.center = view.center;
    mf.props.zoom = view.zoom;
    mf.props.scale_denominator = view.scale;
    mf.props.auto_extent_pending = false;

    const entry = api.mapFrameRenderers?.get?.(mf.id);
    if (entry?.glMap) {
      entry.syncingMove = true;
      try {
        api.glMapJump?.(entry.glMap, view.center, view.zoom, mf.props.bearing || 0);
      } finally {
        entry.syncingMove = false;
      }
    }

    api.renderCanvas();
    api.syncAllMapFramesAndSurrounds?.();
    renderSeriesMaskOverlay(layout, mf, item, cfg);
    renderPreviewBar();
    if (document.getElementById("gw-rdock-series")) renderSeriesPanel();

    if (waitForRender && entry?.glMap) {
      await waitForMapIdle(entry.glMap, 1800);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    return item;
  }

  function parsePageRange(expr, total) {
    const clean = String(expr || "").trim();
    if (!clean) return Array.from({ length: total }, (_, i) => i);
    const set = new Set();
    for (const part of clean.split(/[,，\s]+/)) {
      if (!part) continue;
      const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) {
        const a = Math.max(1, Math.min(total, Number(m[1])));
        const b = Math.max(1, Math.min(total, Number(m[2])));
        for (let k = Math.min(a, b); k <= Math.max(a, b); k++) set.add(k - 1);
      } else if (/^\d+$/.test(part)) {
        const k = Number(part);
        if (k >= 1 && k <= total) set.add(k - 1);
      }
    }
    return [...set].sort((a, b) => a - b);
  }

  async function pickAtlasPath() {
    const api = L();
    const layout = api?.getActiveLayout?.();
    const stem = `${(layout?.name || "地图册").replace(/[\\/:*?"<>|]/g, "_")}_地图册`;
    if (typeof window.GWPathPicker?.pickSave === "function") {
      try {
        const picked = await window.GWPathPicker.pickSave({
          title: "选择地图册输出路径",
          defaultName: stem,
          defaultExt: "." + exportFormat,
          formats: [
            { ext: ".pdf", label: "PDF 多页地图册 (*.pdf)" },
            { ext: ".png", label: "PNG 图集目录 (*.png)" },
            { ext: ".jpg", label: "JPEG 图集目录 (*.jpg)" },
            { ext: ".tiff", label: "TIFF 多页影像 (*.tiff)" },
            { ext: ".svg", label: "SVG 矢量图集目录 (*.svg)" },
          ],
          workspaceOnly: false,
        });
        const p = typeof picked === "string" ? picked : picked?.path;
        if (p) {
          exportPath = p;
          renderSeriesPanel();
        }
      } catch (_) {}
    } else {
      api?.toast?.("留空将自动导出到默认 output 地图册目录");
    }
  }

  async function executeAtlasExport() {
    if (isBatchExporting) return;
    const api = L();
    const m4 = M4();
    const layout = api?.requireActiveLayout?.();
    if (!layout || !m4) return;
    const cfg = ensureConfig(layout);
    const mf = getBoundMapFrame(layout);
    if (!mf) {
      api.toast("请先在布局中添加地图框并绑定源地图", true);
      return;
    }
    if (!cfg.index_layer_id) {
      api.toast("请先在「地图系列」中选择索引图层", true);
      return;
    }

    const { items } = await loadSeriesItems(layout);
    if (!items.length) {
      api.toast("当前索引图层没有可用的空间要素", true);
      return;
    }
    const indices = parsePageRange(exportRange, items.length);
    if (!indices.length) {
      api.toast("页码范围无效，请输入如 1-5 或留空导出全部", true);
      return;
    }

    const page = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const origIdx = cfg.current_index;
    const origEnabled = cfg.enabled;
    const origView = {
      center: mf.props.center ? [...mf.props.center] : null,
      zoom: mf.props.zoom,
      scale_denominator: mf.props.scale_denominator,
    };

    isBatchExporting = true;
    cancelRequested = false;
    lastAtlasResult = null;
    batchProgress = { current: 0, total: indices.length, label: "准备地图册批量渲染..." };
    renderSeriesPanel();

    try {
      const pagePayloads = [];
      for (let step = 0; step < indices.length; step++) {
        if (cancelRequested) throw new Error("已取消地图册导出");
        const idx = indices[step];
        const item = items[idx];
        batchProgress = {
          current: step + 1,
          total: indices.length,
          label: `正在渲染 ${step + 1} / ${indices.length}：${item.name}`,
        };
        renderSeriesPanel();

        await applySeriesIndex(layout, idx, { waitForRender: true });
        const payloadItem = {
          name: item.name,
          fileStem: formatFileStem(item, cfg),
          width_mm: page.width_mm,
          height_mm: page.height_mm,
        };
        if (exportFormat === "svg") {
          await m4.waitForMapFrames(layout, page);
          payloadItem.svg = m4.buildPageSvg(layout, page);
        } else {
          const { pngDataUrl, jpegDataUrl } = await m4.rasterizePage(layout, page, exportDpi);
          if (exportFormat === "pdf" || exportFormat === "jpg") {
            payloadItem.jpegDataUrl = jpegDataUrl;
          } else {
            payloadItem.imageDataUrl = pngDataUrl;
          }
        }
        pagePayloads.push(payloadItem);
      }

      if (cancelRequested) throw new Error("已取消地图册导出");
      batchProgress = { current: indices.length, total: indices.length, label: "正在打包输出地图册文件..." };
      renderSeriesPanel();

      const reqPayload = {
        format: exportFormat,
        dpi: exportDpi,
        layoutName: layout.name,
        savePath: exportPath.trim(),
        atlasMode: true,
        pages: pagePayloads,
      };
      const data = await window.GWSystem.api("/api/layout/export", { method: "POST", data: reqPayload });
      if (!data?.ok) throw new Error(data?.error || "地图册导出失败");
      lastAtlasResult = data;
      const kb = (Number(data.bytes || 0) / 1024).toFixed(1);
      api.toast(`地图册导出完成：共 ${data.pageCount} 页（${kb} KB）`);
    } catch (err) {
      lastAtlasResult = { ok: false, error: String(err?.message || err) };
      api.toast(`地图册导出中断：${lastAtlasResult.error}`, true);
    } finally {
      // Restore previous view if series wasn't enabled
      cfg.current_index = origIdx;
      cfg.enabled = origEnabled;
      if (!origEnabled && origView.center) {
        mf.props.center = origView.center;
        mf.props.zoom = origView.zoom;
        mf.props.scale_denominator = origView.scale_denominator;
        const entry = api.mapFrameRenderers?.get?.(mf.id);
        if (entry?.glMap) api.glMapJump?.(entry.glMap, origView.center, origView.zoom, mf.props.bearing || 0);
        api.renderCanvas();
      } else if (origEnabled) {
        await applySeriesIndex(layout, origIdx, { waitForRender: false });
      }
      isBatchExporting = false;
      cancelRequested = false;
      renderSeriesPanel();
      renderPreviewBar();
    }
  }

  function insertSeriesDynamicTitle() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const el = {
      id: api.uid("txt"),
      type: "text",
      page_id: page.id,
      name: "系列标题",
      geometry: {
        x_mm: Number(((page.width_mm - 96) / 2).toFixed(2)),
        y_mm: 12,
        width_mm: 96,
        height_mm: 12,
        rotation_deg: 0,
      },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
      props: {
        dynamic: true,
        content: "{{series_name}}（第 {{series_index}} / {{series_count}} 页 · {{scale}}）",
        font_size_pt: 13,
        font_weight: "bold",
        align: "center",
        color: "#0f172a",
      },
    };
    api.executeCommand(layout, {
      label: "插入系列动态标题",
      doFn: () => { layout.elements.push(el); layout.selectedIds = [el.id]; },
      undoFn: () => { layout.elements = layout.elements.filter((x) => x.id !== el.id); layout.selectedIds = []; },
    });
    api.toast("已插入系列动态标题（支持 {{series_name}}、{{field:字段名}}）");
  }

  // ---------- Floating Preview Bar ----------
  function renderPreviewBar() {
    const stage = document.querySelector(".gw-layout-stage");
    let bar = document.getElementById("gw-series-preview-bar");
    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!previewVisible || !layout || !api?.isActive?.() || !stage) {
      if (bar) bar.remove();
      return;
    }
    const cfg = ensureConfig(layout);
    const items = getCachedItems(layout);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gw-series-preview-bar";
      bar.className = "gw-series-bar";
      stage.appendChild(bar);
    }
    const cur = Math.max(0, Math.min(Math.max(0, items.length - 1), Number(cfg.current_index) || 0));
    const opts = items.length
      ? items.map((it, i) => `<option value="${i}"${i === cur ? " selected" : ""}>${i + 1} / ${items.length} · ${esc(it.name)}</option>`).join("")
      : `<option value="0">未加载系列要素（点击右侧设置）</option>`;

    bar.innerHTML = `
      <span class="gw-series-bar-tag">地图系列预览</span>
      <button type="button" data-sp="first" data-gw-tip-desc="第一页"${cur <= 0 ? " disabled" : ""}>⏮</button>
      <button type="button" data-sp="prev" data-gw-tip-desc="上一页 (PageUp)"${cur <= 0 ? " disabled" : ""}>◀</button>
      <select class="gw-series-bar-sel" data-sp="jump"${!items.length ? " disabled" : ""}>${opts}</select>
      <button type="button" data-sp="next" data-gw-tip-desc="下一页 (PageDown)"${cur >= items.length - 1 ? " disabled" : ""}>▶</button>
      <button type="button" data-sp="last" data-gw-tip-desc="最后一页"${cur >= items.length - 1 ? " disabled" : ""}>⏭</button>
      <span class="gw-series-bar-sep"></span>
      <button type="button" data-sp="config">设置</button>
      <button type="button" class="is-accent" data-sp="export"${!items.length ? " disabled" : ""}>导出地图册</button>
      <button type="button" data-sp="close" data-gw-tip-desc="退出预览">✕</button>
    `;

    bar.querySelector('[data-sp="first"]')?.addEventListener("click", () => applySeriesIndex(layout, 0));
    bar.querySelector('[data-sp="prev"]')?.addEventListener("click", () => applySeriesIndex(layout, cur - 1));
    bar.querySelector('[data-sp="next"]')?.addEventListener("click", () => applySeriesIndex(layout, cur + 1));
    bar.querySelector('[data-sp="last"]')?.addEventListener("click", () => applySeriesIndex(layout, items.length - 1));
    bar.querySelector('[data-sp="jump"]')?.addEventListener("change", (e) => applySeriesIndex(layout, Number(e.target.value) || 0));
    bar.querySelector('[data-sp="config"]')?.addEventListener("click", () => openSeriesPanel());
    bar.querySelector('[data-sp="export"]')?.addEventListener("click", () => openAtlasExport(exportFormat));
    bar.querySelector('[data-sp="close"]')?.addEventListener("click", () => {
      previewVisible = false;
      renderPreviewBar();
    });
  }

  // ---------- Right Dock Panel ----------
  function renderSeriesPanel() {
    const host = document.getElementById("inspector-body");
    if (!host) return;
    const activeTab = document.querySelector(".gw-rdock-tab.is-active")?.dataset?.panelId;
    if (activeTab && activeTab !== "layout-series" && !document.getElementById("gw-rdock-series")) return;

    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!layout) {
      host.innerHTML = `<div class="gw-rdock-empty">请先新建或打开一个布局视图</div>`;
      return;
    }

    const cfg = ensureConfig(layout);
    const mfs = (layout.elements || []).filter((e) => e.type === "mapFrame");
    const vLayers = getVectorLayers(layout);
    if (!cfg.index_layer_id && vLayers.length) {
      cfg.index_layer_id = vLayers[0].id;
    }
    const selLayer = vLayers.find((l) => l.id === cfg.index_layer_id) || null;
    const cached = seriesCache.get(layout.id);
    const fields = cached?.fields?.length ? cached.fields : getLayerFields(selLayer);
    const items = getCachedItems(layout);

    const mfOpts = mfs.map((m) => `<option value="${m.id}"${m.id === cfg.map_frame_id ? " selected" : ""}>${esc(m.name)}</option>`).join("");
    const lyrOpts = vLayers.map((l) => `<option value="${l.id}"${l.id === cfg.index_layer_id ? " selected" : ""}>${esc(l.name)}</option>`).join("");
    const fieldOpts = (selectedVal, allowNone = false) =>
      (allowNone ? `<option value=""${!selectedVal ? " selected" : ""}>按默认顺序</option>` : "") +
      `<option value="__FID__"${selectedVal === "__FID__" ? " selected" : ""}>要素编号 (FID)</option>` +
      fields.map((f) => `<option value="${esc(f)}"${f === selectedVal ? " selected" : ""}>${esc(f)}</option>`).join("");

    const pct = batchProgress.total > 0 ? Math.round((batchProgress.current / batchProgress.total) * 100) : 0;
    const resultHtml = lastAtlasResult
      ? (lastAtlasResult.ok
        ? `<div class="gw-series-result is-ok"><b>✓ 地图册导出完成</b>（${lastAtlasResult.pageCount} 页 · ${(lastAtlasResult.bytes / 1024).toFixed(1)} KB）<br/><span>${esc(lastAtlasResult.primaryFile)}</span></div>`
        : `<div class="gw-series-result is-err"><b>导出未完成：</b>${esc(lastAtlasResult.error)}</div>`)
      : "";

    host.innerHTML = `
      <div class="gw-insp-panel" id="gw-rdock-series">
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">系列数据源</span>
            <span class="gw-insp-badge">${isLoadingIndex ? "加载中..." : (items.length ? `${items.length} 页` : "未加载")}</span>
          </div>
          <label class="gw-insp-check">
            <input type="checkbox" name="ms_enabled"${cfg.enabled ? " checked" : ""}/>
            <span>启用地图系列（动态文本与地图框联动）</span>
          </label>
          <div class="gw-insp-field">
            <label>主地图框</label>
            <select name="ms_mf">${mfOpts || '<option value="">请先添加地图框</option>'}</select>
          </div>
          <div class="gw-insp-field">
            <label>索引图层（按要素逐页出图）</label>
            <select name="ms_layer">${lyrOpts || '<option value="">绑定地图暂无矢量图层</option>'}</select>
          </div>
          <div class="gw-insp-btn-row">
            <button type="button" data-ms-act="reload"${isLoadingIndex || !selLayer ? " disabled" : ""}>刷新索引要素</button>
            <button type="button" class="is-primary" data-ms-act="preview"${!items.length ? " disabled" : ""}>${previewVisible ? "关闭预览条" : "打开预览条"}</button>
          </div>
        </div>

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">页名与排序</span></div>
          <div class="gw-insp-field">
            <label>页名字段（用于动态标题与导出文件名）</label>
            <select name="ms_name_field">${fieldOpts(cfg.name_field, false)}</select>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field">
              <label>排序字段</label>
              <select name="ms_sort_field">${fieldOpts(cfg.sort_field, true)}</select>
            </div>
            <div class="gw-insp-field">
              <label>排序方向</label>
              <select name="ms_sort_desc">
                <option value="0"${!cfg.sort_desc ? " selected" : ""}>升序 (A→Z)</option>
                <option value="1"${cfg.sort_desc ? " selected" : ""}>降序 (Z→A)</option>
              </select>
            </div>
          </div>
          <button type="button" class="gw-insp-full-btn" data-ms-act="insert-title">+ 插入动态系列标题（{{series_name}}）</button>
        </div>

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">属性条件过滤</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>筛选字段</label><select name="ms_filter_field">${fieldOpts(cfg.filter_field, true)}</select></div>
            <div class="gw-insp-field"><label>条件</label>
              <select name="ms_filter_op">
                <option value="contains"${(cfg.filter_op || "contains") === "contains" ? " selected" : ""}>包含</option>
                <option value="eq"${cfg.filter_op === "eq" ? " selected" : ""}>等于</option>
                <option value="neq"${cfg.filter_op === "neq" ? " selected" : ""}>不等于</option>
                <option value="gt"${cfg.filter_op === "gt" ? " selected" : ""}>大于</option>
                <option value="lt"${cfg.filter_op === "lt" ? " selected" : ""}>小于</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-field"><label>筛选值（留空则导出全部）</label><input type="text" name="ms_filter_value" value="${esc(cfg.filter_value || "")}" placeholder="如：宗地 / 2026..."/></div>
        </div>

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">视野、比例尺与高亮遮罩</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field">
              <label>缩放模式</label>
              <select name="ms_scale_mode">
                <option value="best_fit"${cfg.scale_mode === "best_fit" ? " selected" : ""}>自适应要素范围</option>
                <option value="fixed"${cfg.scale_mode === "fixed" ? " selected" : ""}>固定比例尺</option>
                <option value="field"${cfg.scale_mode === "field" ? " selected" : ""}>按字段指定比例尺</option>
              </select>
            </div>
            ${cfg.scale_mode === "fixed"
              ? `<div class="gw-insp-field"><label>比例尺分母 (1:N)</label><input type="number" name="ms_fixed_scale" value="${cfg.fixed_scale || 5000}" min="100" step="500"/></div>`
              : cfg.scale_mode === "field"
                ? `<div class="gw-insp-field"><label>比例尺字段</label><select name="ms_scale_field">${fieldOpts(cfg.scale_field, true)}</select></div>`
                : `<div class="gw-insp-field"><label>外扩边距 (%)</label><input type="number" name="ms_margin_pct" value="${cfg.margin_pct ?? 12}" min="0" max="80" step="2"/></div>`
            }
          </div>
          <label class="gw-insp-check"><input type="checkbox" name="ms_hi_cur"${cfg.highlight_current ? " checked" : ""}/> 红框高亮当前索引要素</label>
          <label class="gw-insp-check"><input type="checkbox" name="ms_mask_sur"${cfg.mask_surrounding ? " checked" : ""}/> 半透明遮罩周边非当前区域</label>
          <div class="gw-insp-field"><label>图片/SVG 文件命名模板</label><input type="text" name="ms_file_tpl" value="${esc(cfg.file_name_template || "{{index}}_{{name}}")}" placeholder="{{index}}_{{name}}"/></div>
        </div>

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">批量导出地图册</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field">
              <label>输出格式</label>
              <select name="ms_exp_fmt">
                <option value="pdf"${exportFormat === "pdf" ? " selected" : ""}>PDF 多页地图册</option>
                <option value="png"${exportFormat === "png" ? " selected" : ""}>PNG 图片图集</option>
                <option value="jpg"${exportFormat === "jpg" ? " selected" : ""}>JPEG 图片图集</option>
                <option value="tiff"${exportFormat === "tiff" ? " selected" : ""}>TIFF 多页影像</option>
                <option value="svg"${exportFormat === "svg" ? " selected" : ""}>SVG 矢量图集</option>
              </select>
            </div>
            <div class="gw-insp-field">
              <label>分辨率 (DPI)</label>
              <select name="ms_exp_dpi"${exportFormat === "svg" ? " disabled" : ""}>
                <option value="150"${exportDpi === 150 ? " selected" : ""}>150 DPI（快速）</option>
                <option value="300"${exportDpi === 300 ? " selected" : ""}>300 DPI（印刷）</option>
                <option value="600"${exportDpi === 600 ? " selected" : ""}>600 DPI（精印）</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-field">
            <label>页码范围（留空导出全部，例：1-5, 8）</label>
            <input type="text" name="ms_exp_range" value="${esc(exportRange)}" placeholder="全部（共 ${items.length || 0} 页）"/>
          </div>
          <div class="gw-insp-field">
            <label>输出路径（留空自动保存到默认 output 目录）</label>
            <div class="gw-insp-path-row">
              <input type="text" name="ms_exp_path" value="${esc(exportPath)}" placeholder="自动生成地图册路径..."/>
              <button type="button" data-ms-act="browse">浏览</button>
            </div>
          </div>
          ${isBatchExporting ? `
            <div class="gw-series-prog">
              <div class="gw-series-prog-text">${esc(batchProgress.label)}</div>
              <div class="gw-series-prog-track"><div class="gw-series-prog-fill" style="width:${pct}%"></div></div>
            </div>
            <button type="button" class="gw-insp-full-btn is-danger" data-ms-act="cancel">取消导出</button>
          ` : `
            <button type="button" class="gw-insp-full-btn is-primary" data-ms-act="run-export"${!items.length ? " disabled" : ""}>开始批量导出地图册</button>
          `}
          ${resultHtml}
        </div>
      </div>
    `;

    const root = host.querySelector("#gw-rdock-series");
    if (!root) return;

    root.querySelector('[name="ms_enabled"]')?.addEventListener("change", async (e) => {
      cfg.enabled = Boolean(e.target.checked);
      if (cfg.enabled && cfg.index_layer_id) {
        const { items: loaded } = await loadSeriesItems(layout);
        if (loaded.length) await applySeriesIndex(layout, cfg.current_index);
      } else {
        api.renderCanvas();
      }
      renderPreviewBar();
    });
    root.querySelector('[name="ms_mf"]')?.addEventListener("change", async (e) => {
      cfg.map_frame_id = e.target.value || null;
      cfg.index_layer_id = null;
      seriesCache.delete(layout.id);
      renderSeriesPanel();
      if (cfg.index_layer_id) await loadSeriesItems(layout, { force: true });
    });
    root.querySelector('[name="ms_layer"]')?.addEventListener("change", async (e) => {
      cfg.index_layer_id = e.target.value || null;
      cfg.name_field = "";
      cfg.sort_field = "";
      cfg.current_index = 0;
      await loadSeriesItems(layout, { force: true });
      if (cfg.enabled && getCachedItems(layout).length) {
        await applySeriesIndex(layout, 0);
      }
    });
    root.querySelector('[name="ms_name_field"]')?.addEventListener("change", (e) => {
      cfg.name_field = e.target.value;
      api.renderCanvas();
      renderPreviewBar();
    });
    root.querySelector('[name="ms_sort_field"]')?.addEventListener("change", (e) => {
      cfg.sort_field = e.target.value;
      if (cfg.enabled && getCachedItems(layout).length) applySeriesIndex(layout, 0);
      else renderPreviewBar();
    });
    root.querySelector('[name="ms_sort_desc"]')?.addEventListener("change", (e) => {
      cfg.sort_desc = e.target.value === "1";
      if (cfg.enabled && getCachedItems(layout).length) applySeriesIndex(layout, 0);
      else renderPreviewBar();
    });
    root.querySelector('[name="ms_filter_field"]')?.addEventListener("change", (e) => {
      cfg.filter_field = e.target.value;
      loadSeriesItems(layout, { force: false }).then(() => { renderSeriesPanel(); renderPreviewBar(); });
    });
    root.querySelector('[name="ms_filter_op"]')?.addEventListener("change", (e) => {
      cfg.filter_op = e.target.value;
      loadSeriesItems(layout, { force: false }).then(() => { renderSeriesPanel(); renderPreviewBar(); });
    });
    root.querySelector('[name="ms_filter_value"]')?.addEventListener("change", (e) => {
      cfg.filter_value = e.target.value;
      loadSeriesItems(layout, { force: false }).then(() => { renderSeriesPanel(); renderPreviewBar(); });
    });
    root.querySelector('[name="ms_scale_field"]')?.addEventListener("change", (e) => {
      cfg.scale_field = e.target.value;
      if (cfg.enabled) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_hi_cur"]')?.addEventListener("change", (e) => {
      cfg.highlight_current = e.target.checked;
      if (cfg.enabled) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_mask_sur"]')?.addEventListener("change", (e) => {
      cfg.mask_surrounding = e.target.checked;
      if (cfg.enabled) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_file_tpl"]')?.addEventListener("change", (e) => {
      cfg.file_name_template = e.target.value.trim() || "{{index}}_{{name}}";
    });
    root.querySelector('[name="ms_scale_mode"]')?.addEventListener("change", (e) => {
      cfg.scale_mode = e.target.value;
      renderSeriesPanel();
      if (cfg.enabled && getCachedItems(layout).length) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_fixed_scale"]')?.addEventListener("change", (e) => {
      cfg.fixed_scale = Math.max(100, Number(e.target.value) || 5000);
      if (cfg.enabled && getCachedItems(layout).length) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_margin_pct"]')?.addEventListener("change", (e) => {
      cfg.margin_pct = Math.max(0, Math.min(80, Number(e.target.value) || 12));
      if (cfg.enabled && getCachedItems(layout).length) applySeriesIndex(layout, cfg.current_index);
    });
    root.querySelector('[name="ms_exp_fmt"]')?.addEventListener("change", (e) => {
      exportFormat = e.target.value;
      renderSeriesPanel();
    });
    root.querySelector('[name="ms_exp_dpi"]')?.addEventListener("change", (e) => {
      exportDpi = Number(e.target.value) || 300;
    });
    root.querySelector('[name="ms_exp_range"]')?.addEventListener("input", (e) => {
      exportRange = e.target.value;
    });
    root.querySelector('[name="ms_exp_path"]')?.addEventListener("input", (e) => {
      exportPath = e.target.value;
    });
    root.querySelector('[data-ms-act="reload"]')?.addEventListener("click", async () => {
      const { items: loaded } = await loadSeriesItems(layout, { force: true });
      if (loaded.length && cfg.enabled) await applySeriesIndex(layout, cfg.current_index);
      api.toast(`已加载 ${loaded.length} 个系列要素`);
    });
    root.querySelector('[data-ms-act="preview"]')?.addEventListener("click", () => togglePreview());
    root.querySelector('[data-ms-act="insert-title"]')?.addEventListener("click", insertSeriesDynamicTitle);
    root.querySelector('[data-ms-act="browse"]')?.addEventListener("click", pickAtlasPath);
    root.querySelector('[data-ms-act="run-export"]')?.addEventListener("click", executeAtlasExport);
    root.querySelector('[data-ms-act="cancel"]')?.addEventListener("click", () => { cancelRequested = true; });
  }

  function registerSeriesPanel() {
    if (!window.GWRightDock?.register) return false;
    window.GWRightDock.register({
      id: "layout-series",
      title: "地图系列",
      desc: "按索引图层要素驱动批量出图与多页地图册",
      onRender: () => renderSeriesPanel(),
    });
    return true;
  }

  async function openSeriesPanel() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return false;
    registerSeriesPanel();
    window.GWRightDock?.openPanel?.("layout-series");
    const cfg = ensureConfig(layout);
    const vLayers = getVectorLayers(layout);
    if (!cfg.index_layer_id && vLayers.length) cfg.index_layer_id = vLayers[0].id;
    if (cfg.index_layer_id && !seriesCache.has(layout.id)) {
      await loadSeriesItems(layout);
    }
    return true;
  }

  async function togglePreview() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return false;
    const cfg = ensureConfig(layout);
    const vLayers = getVectorLayers(layout);
    if (!cfg.index_layer_id && vLayers.length) cfg.index_layer_id = vLayers[0].id;
    if (!cfg.index_layer_id) {
      api.toast("请先添加地图框并确保绑定的地图中包含矢量图层", true);
      openSeriesPanel();
      return false;
    }
    if (!previewVisible) {
      const { items } = await loadSeriesItems(layout);
      if (!items.length) {
        api.toast("索引图层暂无可用要素，请先在「地图系列」中检查配置", true);
        openSeriesPanel();
        return false;
      }
      previewVisible = true;
      await applySeriesIndex(layout, cfg.current_index || 0);
      api.toast(`已开启地图系列预览（共 ${items.length} 页，可用 PageUp / PageDown 翻页）`);
    } else {
      previewVisible = false;
      renderPreviewBar();
      renderSeriesPanel();
    }
    return true;
  }

  async function openAtlasExport(format = "pdf") {
    exportFormat = format;
    lastAtlasResult = null;
    await openSeriesPanel();
    setTimeout(() => {
      document.querySelector('#gw-rdock-series [name="ms_exp_fmt"]')?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }, 60);
    return true;
  }

  // Keyboard PageUp / PageDown when preview bar is open
  document.addEventListener("keydown", (ev) => {
    if (!previewVisible || !L()?.isActive?.()) return;
    if (ev.target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(ev.target?.tagName)) return;
    const layout = L()?.getActiveLayout?.();
    if (!layout) return;
    const cur = Number(layout.mapSeries?.current_index) || 0;
    if (ev.key === "PageDown") {
      ev.preventDefault();
      applySeriesIndex(layout, cur + 1);
    } else if (ev.key === "PageUp") {
      ev.preventDefault();
      applySeriesIndex(layout, cur - 1);
    }
  });

  document.addEventListener("gw:layout-state-changed", () => renderPreviewBar());

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", registerSeriesPanel, { once: true });
  } else {
    registerSeriesPanel();
  }

  window.GWLayoutM5 = Object.freeze({
    openSeriesPanel,
    togglePreview,
    openAtlasExport,
    executeAtlasExport,
    applySeriesIndex,
    getActiveSeriesContext,
    loadSeriesItems,
  });
})();
