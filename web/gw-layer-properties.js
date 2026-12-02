/* GeoWorkspace / ZEROGIS Comprehensive Layer Properties Dialog
 * Supports all local/native/service vector, raster, table, graphic and missing layers.
 * Strictly read-only against source datasets; UI governed via GWUI & GWInteraction. */
(() => {
  "use strict";
  if (window.GWLayerProperties) return;

  const CACHE = new Map();
  const MAX_CACHE = 40;
  let activeModal = null;
  let activeAbort = null;

  const esc = (x) =>
    String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const g = () => window.GeoWorkspace;
  const s = () => g()?.state;
  const sys = () => window.GWSystem;

  const NAV_ICONS = {
    information:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    source:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/></svg>',
    symbology:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 8 4.5v11L12 22l-8-4.5v-11z"/><path d="m12 22 0-9.5"/><path d="m20 6.5-8 6-8-6"/></svg>',
    labeling:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>',
    fields:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M9 10v10"/></svg>',
    bands:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="4" rx="1"/><rect x="3" y="16" width="18" height="4" rx="1"/></svg>',
  };

  function safeHex(val, fallback = "#38bdf8") {
    const text = String(val || "").trim();
    return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
  }

  function clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function fmtBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return "未知";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MB";
    return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function fmtCoord(v, digits = 6) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    if (Math.abs(n) >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
    return n.toFixed(digits);
  }

  function fmtScale(den) {
    const n = Number(den);
    if (!Number.isFinite(n) || n <= 0) return "未知";
    return "1 : " + Math.round(n).toLocaleString();
  }

  function ogrTypeLabel(type, subType = "") {
    const map = {
      String: "文本 (String)",
      Integer: "32位整数 (Integer)",
      Integer64: "64位整数 (Integer64)",
      Real: "双精度浮点 (Real)",
      Date: "日期 (Date)",
      Time: "时间 (Time)",
      DateTime: "日期时间 (DateTime)",
      Binary: "二进制 (Binary)",
      StringList: "文本数组 (StringList)",
      IntegerList: "整型数组 (IntegerList)",
      Integer64List: "长整型数组 (Int64List)",
      RealList: "浮点数组 (RealList)",
      boolean: "布尔型 (Boolean)",
      number: "数值型 (Number)",
      string: "文本 (String)",
    };
    const base = map[type] || (type ? String(type) : "未知");
    return subType && subType !== "None" ? `${base} [${subType}]` : base;
  }

  function kindLabel(layer, meta) {
    if (!layer) return "未知图层";
    if (layer.kind === "raster") {
      if (layer.sourceDescriptor || meta?.service) {
        const svc = String(meta?.service?.serviceType || "SERVICE").toUpperCase();
        return `在线栅格服务 (${svc})`;
      }
      return layer.rasterMode === "dem" ? "单波段 DEM 栅格" : "本地影像栅格";
    }
    if (layer.kind === "table") return "独立属性表 (非空间)";
    const baseMap = { point: "点要素图层", line: "线要素图层", polygon: "面要素图层" };
    const prefix = baseMap[layer.kind] || "矢量图层";
    const geom = meta?.vector?.geometryType;
    return geom && geom !== "None (纯属性表)" ? `${prefix} · ${geom}` : prefix;
  }

  function engineLabel(layer, meta) {
    if (layer.missing) return "离线占位层（源未连接）";
    if (layer.kind === "table") return "纯属性表模型（不参与地图绘制）";
    if (layer.kind === "raster") {
      return layer.sourceDescriptor || meta?.service
        ? "MapLibre WebGL 在线瓦片渲染器 (ServiceTiles)"
        : "MapLibre WebGL 本地影像叠加层 (ImageLayer)";
    }
    if (layer.nativeMvt) return "C++ GDAL / MapLibre 原生 MVT 矢量瓦片通道";
    if (layer.graphicsStorage) return "MapLibre WebGL 持久化图形图层";
    if (layer.localGraphic) return "MapLibre WebGL 内存图形草稿层 (GeoJSON)";
    return "MapLibre WebGL GeoJSON 矢量图层";
  }

  function sourceModeLabel(layer, meta) {
    if (layer.missing) return "数据源缺失（仅保留工程元数据）";
    if (layer.graphicsStorage) return "本地持久化图形图层（支持绘制编辑）";
    if (layer.localGraphic) return "本地图形 / 临时要素图层（未绑定外部文件）";
    if (layer.sourceDescriptor && layer.kind === "raster") return "在线地图 / 瓦片服务描述符 (.gwsource.json)";
    if (layer.sourceDescriptor && layer.sourcePath) return "远程数据库 / WFS 转本地 GeoPackage 缓存";
    if (layer.nativeMvt) return `原生大数据矢量源 (${meta?.driver || layer.nativeRegistration?.driver || "GDAL/OGR"})`;
    if (layer.sourcePath) return `本地 GIS 数据源 (${(meta?.driver || pathExt(layer.sourcePath) || "File").toUpperCase()})`;
    return "内存演示示例图层";
  }

  function pathExt(p) {
    const text = String(p || "");
    const idx = text.lastIndexOf(".");
    return idx >= 0 ? text.slice(idx + 1).toLowerCase() : "";
  }

  function normalizeLabelDraft(layer) {
    const src = layer?.labeling && typeof layer.labeling === "object" ? layer.labeling : {};
    return {
      enabled: src.enabled === true,
      field: String(src.field || ""),
      font: ["sans", "serif", "mono"].includes(src.font) ? src.font : "sans",
      size: clampNum(src.size ?? 12, 9, 28, 12),
      color: safeHex(src.color, "#1e293b"),
      halo: safeHex(src.halo, "#ffffff"),
      haloWidth: clampNum(src.haloWidth ?? 1, 0, 5, 1),
      minZoom: clampNum(src.minZoom ?? 9, 0, 22, 9),
      maxZoom: clampNum(src.maxZoom ?? 22, 0, 22, 22),
      placement: ["auto", "point", "line", "polygon"].includes(src.placement) ? src.placement : "auto",
      priority: Math.round(clampNum(src.priority ?? 5, 0, 10, 5)),
      prefix: String(src.prefix || "").slice(0, 32),
      suffix: String(src.suffix || "").slice(0, 32),
      rotation: clampNum(src.rotation ?? 0, -180, 180, 0),
      offsetX: clampNum(src.offsetX ?? 0, -64, 64, 0),
      offsetY: clampNum(src.offsetY ?? 0, -64, 64, 0),
      expression: String(src.expression || "").slice(0, 200),
      ...(Array.isArray(src.fields) ? { fields: src.fields.slice(0, 3) } : {}),
      ...(Array.isArray(src.classes) ? { classes: src.classes.slice(0, 8) } : {}),
    };
  }

  function buildDraft(layer) {
    const sr = layer.scaleRange;
    const isRange = sr?.mode === "range";
    return {
      name: String(layer.name || ""),
      visible: layer.visible !== false,
      scaleMode: isRange ? "range" : "none",
      scaleNear: isRange && Number.isFinite(Number(sr.near)) ? String(sr.near) : "500",
      scaleFar: isRange && Number.isFinite(Number(sr.far)) ? String(sr.far) : "250000",
      color: safeHex(layer.color, "#38bdf8"),
      opacity: clampNum(layer.opacity ?? (layer.kind === "raster" || layer.kind === "table" ? 1 : 0.2), 0, 1, 0.2),
      weight: clampNum(layer.weight ?? 1.4, 0.25, 16, 1.4),
      radius: clampNum(layer.radius ?? 5.5, 1, 30, 5.5),
      dash: ["solid", "dashed", "dotted"].includes(layer.decoration?.dash) ? layer.decoration.dash : "solid",
      resetSingleSymbol: false,
      labeling: normalizeLabelDraft(layer),
    };
  }

  function snapshotSignature(draft) {
    return JSON.stringify(draft);
  }

  function getLayerBounds(layer, meta) {
    const renderer = s()?.geo?.get?.(layer.id);
    const rb = renderer?.getBounds?.();
    if (rb?.isValid?.()) {
      return {
        bounds: [rb.getWest(), rb.getSouth(), rb.getEast(), rb.getNorth()],
        crs: "EPSG:4326",
        exact: true,
        source: "地图渲染边界",
      };
    }
    const nb = layer.nativeRegistration?.layer?.bounds;
    if (Array.isArray(nb) && nb.length === 4 && nb.every((n) => Number.isFinite(Number(n)))) {
      return { bounds: nb.map(Number), crs: "EPSG:4326", exact: true, source: "原生通道边界" };
    }
    const rpb = layer.rasterPreview?.bounds;
    if (Array.isArray(rpb) && rpb.length === 2 && Array.isArray(rpb[0]) && Array.isArray(rpb[1])) {
      return {
        bounds: [Number(rpb[0][1]), Number(rpb[0][0]), Number(rpb[1][1]), Number(rpb[1][0])],
        crs: "EPSG:4326",
        exact: true,
        source: "栅格预览外接矩形",
      };
    }
    const wb = meta?.raster?.wgs84Bounds || meta?.service?.bounds;
    if (Array.isArray(wb) && wb.length === 4 && wb.every((n) => Number.isFinite(Number(n)))) {
      return { bounds: wb.map(Number), crs: "EPSG:4326", exact: true, source: meta?.raster ? "GDAL WGS84 范围" : "服务声明范围" };
    }
    const gpkgB = meta?.vector?.gpkg?.contents?.bounds;
    if (
      meta?.crs?.authority === "EPSG" &&
      meta?.crs?.code === 4326 &&
      Array.isArray(gpkgB) &&
      gpkgB.length === 4 &&
      gpkgB.every((n) => n !== null && n !== undefined && Number.isFinite(Number(n))) &&
      Number(gpkgB[0]) < Number(gpkgB[2]) &&
      Number(gpkgB[1]) < Number(gpkgB[3])
    ) {
      return { bounds: gpkgB.map(Number), crs: "EPSG:4326", exact: true, source: "GeoPackage 元表范围" };
    }
    const sc = layer.nativeRegistration?.layer?.sampleCenter;
    if (Array.isArray(sc) && sc.length === 2 && sc.every((n) => Number.isFinite(Number(n)))) {
      return { sampleCenter: sc.map(Number), crs: "EPSG:4326", exact: false, source: "首条样本要素中心点（非全图精确外包）" };
    }
    return null;
  }

  function collectFields(layer, meta, nativeFields = [], relFields = []) {
    const fpRoot = layer.fieldPresentation?.fields || layer.fieldPresentation || {};
    const presFor = (name) => (fpRoot && typeof fpRoot[name] === "object" ? fpRoot[name] : null);
    const out = [];
    const seen = new Set();

    const pushRow = (raw) => {
      const name = String(raw?.name || "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      const fp = presFor(name);
      out.push({
        index: raw.index ?? out.length,
        name,
        alias: fp?.alias || raw.alias || "",
        type: raw.type || "String",
        subType: raw.subType || "",
        width: raw.width ?? null,
        precision: raw.precision ?? null,
        nullable: raw.nullable ?? null,
        unique: Boolean(raw.unique),
        defaultValue: raw.defaultValue ?? "",
        visibleInTable: fp?.visible !== false && fp?.hidden !== true,
        readOnly: Boolean(fp?.readOnly || fp?.protected),
        decimals: Number.isInteger(fp?.decimals) ? fp.decimals : null,
      });
    };

    if (Array.isArray(meta?.vector?.fields)) {
      meta.vector.fields.forEach(pushRow);
    }

    if (Array.isArray(relFields)) {
      relFields.forEach((f) => {
        if (typeof f === "string") pushRow({ name: f, type: "String" });
        else if (f && typeof f === "object") pushRow({ name: f.name || f.field, type: f.type || "String", alias: f.alias });
      });
    }

    if (Array.isArray(nativeFields)) {
      nativeFields.forEach((f) => {
        if (typeof f === "string") pushRow({ name: f, type: "String" });
        else if (f && typeof f === "object") pushRow({ name: f.name || f.field, type: f.type || "String" });
      });
    }

    if (Array.isArray(layer.features) && layer.features.length) {
      const sample = layer.features.slice(0, 25);
      for (const feat of sample) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        for (const [k, v] of Object.entries(props)) {
          if (seen.has(k)) continue;
          let typ = "String";
          if (typeof v === "boolean") typ = "boolean";
          else if (typeof v === "number") typ = Number.isInteger(v) ? "Integer" : "Real";
          pushRow({ name: k, type: typ });
        }
      }
    }
    return out;
  }

  function cacheKeyFor(layer) {
    return [layer.sourcePath || "", layer.sourceLayer || "", layer.sourceDescriptor || ""].join("|");
  }

  async function fetchDeepMetadata(layer, { force = false, signal } = {}) {
    if (!layer || layer.missing || (!layer.sourcePath && !layer.sourceDescriptor)) {
      return { ok: true, localOnly: true };
    }
    const key = cacheKeyFor(layer);
    if (!force && CACHE.has(key)) return CACHE.get(key);
    const data = await sys().api("/api/layer/properties", {
      method: "POST",
      data: {
        path: layer.sourcePath || "",
        layer: layer.sourceLayer || "",
        sourceDescriptor: layer.sourceDescriptor || "",
      },
      signal,
    });
    if (CACHE.size >= MAX_CACHE) {
      const firstKey = CACHE.keys().next().value;
      if (firstKey !== undefined) CACHE.delete(firstKey);
    }
    CACHE.set(key, data);
    return data;
  }

  async function fetchNativeStyleFields(layer, signal) {
    if (!layer?.nativeMvt || !layer?.nativeRegistration?.id) return [];
    try {
      const res = await sys().api("/api/gis-v2/style-fields", {
        method: "POST",
        data: { token: layer.nativeRegistration.id },
        signal,
      });
      return Array.isArray(res?.fields) ? res.fields : [];
    } catch (_) {
      return [];
    }
  }

  function renderSymbolPreviewSvg(draft, kind) {
    const color = safeHex(draft.color);
    const op = clampNum(draft.opacity, 0, 1, 0.2);
    const w = clampNum(draft.weight, 0.5, 8, 1.5);
    const r = clampNum(draft.radius, 2, 14, 5.5);
    const dash = draft.dash === "dashed" ? ' stroke-dasharray="6,4"' : draft.dash === "dotted" ? ' stroke-dasharray="2,3"' : "";
    if (kind === "point") {
      return `<svg viewBox="0 0 68 44" width="68" height="44" aria-hidden="true"><circle cx="34" cy="22" r="${r}" fill="${esc(color)}" fill-opacity="${Math.max(0.2, op)}" stroke="#0f172a" stroke-opacity="0.7" stroke-width="${Math.min(2.5, w)}"/></svg>`;
    }
    if (kind === "line") {
      return `<svg viewBox="0 0 68 44" width="68" height="44" aria-hidden="true"><path d="M8 32 Q 26 10, 42 24 T 60 12" fill="none" stroke="${esc(color)}" stroke-opacity="${Math.max(0.2, op)}" stroke-width="${Math.min(6, w * 1.4)}" stroke-linecap="round"${dash}/></svg>`;
    }
    return `<svg viewBox="0 0 68 44" width="68" height="44" aria-hidden="true"><polygon points="12,34 18,11 46,8 56,28 32,36" fill="${esc(color)}" fill-opacity="${op}" stroke="${esc(color)}" stroke-width="${Math.min(4, w)}"${dash}/></svg>`;
  }

  function kvRow(k, v, { copyable = false, code = false } = {}) {
    const valHtml = code ? `<code class="gw-copyable">${esc(v)}</code>` : esc(v);
    return `<div class="gw-lprop-kv"><span class="gw-lprop-kv-k">${esc(k)}</span><span class="gw-lprop-kv-v${copyable ? " gw-copyable" : ""}">${valHtml}</span></div>`;
  }

  function closeModal() {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    if (activeModal) {
      document.removeEventListener("keydown", activeModal.onKeyDown, true);
      activeModal.shell.remove();
      activeModal = null;
      window.GWInteraction?.dialogClosed?.();
    }
  }

  function open(initialLayer = null, options = {}) {
    const state = s();
    const layers = state?.layers || [];
    let currentLayer = initialLayer && layers.includes(initialLayer) ? initialLayer : state?.layer || layers[0];
    if (!currentLayer) {
      g()?.toast?.("当前地图没有可查看属性的图层", true);
      return false;
    }
    closeModal();

    const openedDocId = window.GWDocuments?.activeId;
    let activeTab = ["information", "source", "symbology", "labeling", "fields"].includes(options?.tab)
      ? options.tab
      : "information";
    let draft = buildDraft(currentLayer);
    let baselineSig = snapshotSignature(draft);
    let metaState = { loading: false, error: "", data: null, nativeFields: [], relFields: [] };
    let fieldQuery = "";
    let wktExpanded = false;

    const shell = document.createElement("div");
    shell.id = "gw-lprop-backdrop";
    shell.className = "gw-backdrop";
    shell.innerHTML =
      '<section id="gw-lprop-dialog" class="gw-dialog gw-lprop-dialog" role="dialog" aria-modal="true" aria-label="图层属性">' +
      '<header class="gw-dialog-head gw-lprop-head">' +
      '<div class="gw-lprop-head-title">' +
      '<span class="gw-mini-label">ZEROGIS / LAYER PROPERTIES</span>' +
      '<div class="gw-lprop-title-row"><h3 id="gw-lp-title"></h3><span id="gw-lp-type-badge" class="gw-lprop-badge"></span><span id="gw-lp-state-badge" class="gw-lprop-badge"></span></div>' +
      "</div>" +
      '<div class="gw-lprop-head-controls">' +
      '<span class="gw-lprop-switch-label">当前图层</span>' +
      '<select id="gw-lp-layer-select" class="gw-lprop-layer-switch" aria-label="切换查看图层"></select>' +
      '<button class="gw-x" type="button" data-lp-close aria-label="关闭">✕</button>' +
      "</div>" +
      "</header>" +
      '<div class="gw-lprop-shell">' +
      '<nav class="gw-lprop-nav" role="tablist" aria-label="图层属性分类"></nav>' +
      '<main class="gw-lprop-content" id="gw-lp-content"></main>' +
      "</div>" +
      '<footer class="gw-dialog-foot gw-lprop-foot">' +
      '<div class="gw-lprop-foot-status-wrap"><span class="gw-lprop-foot-dot" id="gw-lp-foot-dot"></span><span class="gw-lprop-foot-status" id="gw-lp-foot-status">就绪</span></div>' +
      '<div class="gw-lprop-foot-buttons">' +
      '<button type="button" class="gw-btn" data-lp-action="cancel">取消</button>' +
      '<button type="button" class="gw-btn" data-lp-action="apply" id="gw-lp-apply-btn">应用</button>' +
      '<button type="button" class="gw-btn gw-primary" data-lp-action="ok" id="gw-lp-ok-btn">确定</button>' +
      "</div>" +
      "</footer>" +
      "</section>";

    document.body.append(shell);
    window.GWInteraction?.dialogOpened?.("gw.layer.properties");

    const $q = (sel) => shell.querySelector(sel);
    const titleEl = $q("#gw-lp-title");
    const typeBadgeEl = $q("#gw-lp-type-badge");
    const stateBadgeEl = $q("#gw-lp-state-badge");
    const layerSelEl = $q("#gw-lp-layer-select");
    const navEl = $q(".gw-lprop-nav");
    const contentEl = $q("#gw-lp-content");
    const footDotEl = $q("#gw-lp-foot-dot");
    const footStatusEl = $q("#gw-lp-foot-status");
    const applyBtn = $q("#gw-lp-apply-btn");

    const isDirty = () => snapshotSignature(draft) !== baselineSig;

    function syncFooterAndHeader() {
      const meta = metaState.data;
      titleEl.textContent = "图层属性 — " + (draft.name || currentLayer.name || "未命名图层");
      typeBadgeEl.textContent = kindLabel(currentLayer, meta);
      stateBadgeEl.className = "gw-lprop-badge";
      if (currentLayer.missing) {
        stateBadgeEl.textContent = "源缺失";
        stateBadgeEl.classList.add("is-err");
      } else if (metaState.loading) {
        stateBadgeEl.textContent = "正在读取源元数据…";
        stateBadgeEl.classList.add("is-warn");
      } else if (metaState.error) {
        stateBadgeEl.textContent = "部分源信息不可用";
        stateBadgeEl.classList.add("is-warn");
      } else {
        stateBadgeEl.textContent = currentLayer.readOnly !== false ? "只读源安全" : "内存中可编辑";
        stateBadgeEl.classList.add("is-ok");
      }
      const dirty = isDirty();
      applyBtn.disabled = !dirty;
      if (footDotEl) {
        footDotEl.className = "gw-lprop-foot-dot" + (dirty ? " is-dirty" : metaState.loading ? " is-loading" : "");
      }
      footStatusEl.textContent = dirty
        ? "有未应用的显示或标注更改"
        : metaState.loading
        ? "正在通过 GDAL/OGR 只读读取详细源元数据…"
        : "源数据严格只读 · 更改仅影响当前地图视图";
    }

    function populateLayerSelector() {
      const list = s()?.layers || [];
      layerSelEl.replaceChildren();
      list.forEach((l) => {
        const opt = document.createElement("option");
        opt.value = l.id;
        opt.textContent = l.name || l.id;
        if (l.id === currentLayer.id) opt.selected = true;
        layerSelEl.append(opt);
      });
      layerSelEl.disabled = list.length <= 1;
      const trigLbl = layerSelEl._gwSelTrigger?.querySelector?.(".gw-sel-label");
      if (trigLbl) trigLbl.textContent = currentLayer.name || currentLayer.id;
    }

    function renderNav() {
      const isRaster = currentLayer.kind === "raster";
      const fieldOrBandCount = isRaster
        ? (metaState.data?.raster?.bands?.length ?? metaState.data?.raster?.bandCount ?? 0)
        : collectFields(currentLayer, metaState.data, metaState.nativeFields, metaState.relFields).length;
      const tabs = [
        { id: "information", label: "信息", icon: NAV_ICONS.information },
        { id: "source", label: "源与坐标", icon: NAV_ICONS.source },
        { id: "symbology", label: "显示与符号", icon: NAV_ICONS.symbology },
        { id: "labeling", label: "标注", icon: NAV_ICONS.labeling },
        {
          id: "fields",
          label: isRaster ? "波段与栅格" : "字段与关联",
          icon: isRaster ? NAV_ICONS.bands : NAV_ICONS.fields,
          count: fieldOrBandCount > 0 ? fieldOrBandCount : null,
        },
      ];
      navEl.replaceChildren();
      const groupLbl = document.createElement("div");
      groupLbl.className = "gw-lprop-nav-group-label";
      groupLbl.textContent = "属性分类";
      navEl.append(groupLbl);
      tabs.forEach((t) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gw-lprop-nav-btn" + (activeTab === t.id ? " is-active" : "");
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(activeTab === t.id));
        btn.dataset.lpTab = t.id;
        btn.innerHTML =
          `${t.icon}<span class="gw-lprop-nav-label">${esc(t.label)}</span>` +
          (t.count !== null && t.count !== undefined ? `<span class="gw-lprop-nav-count">${esc(t.count)}</span>` : "");
        btn.onclick = () => {
          activeTab = t.id;
          renderNav();
          renderBody();
        };
        navEl.append(btn);
      });
      const foot = document.createElement("div");
      foot.className = "gw-lprop-nav-foot";
      foot.innerHTML =
        `<div class="gw-lprop-nav-stat">` +
        `<span class="gw-lprop-nav-stat-k">当前比例尺</span>` +
        `<span class="gw-lprop-nav-stat-v">${esc(fmtScale(currentMapScale()))}</span>` +
        `</div>` +
        `<div class="gw-lprop-nav-stat">` +
        `<span class="gw-lprop-nav-stat-k">图层标识</span>` +
        `<span class="gw-lprop-nav-stat-v is-code gw-copyable" title="${esc(currentLayer.id)}（点击复制）">${esc(currentLayer.id)}</span>` +
        `</div>`;
      navEl.append(foot);
      window.GWUI?.bind?.(navEl);
    }

    function currentMapScale() {
      const map = s()?.map;
      const c = map?.getCenter?.();
      const z = map?.getZoom?.();
      return c && Number.isFinite(z) && sys()?.scaleDenominator ? sys().scaleDenominator(c.lat, z) : null;
    }

    function featureCountText() {
      if (currentLayer.kind === "raster") {
        const bands = metaState.data?.raster?.bandCount;
        return Number.isFinite(bands) ? `${bands} 波段` : currentLayer.sourceDescriptor ? "远程瓦片服务" : "栅格影像";
      }
      if (Number.isFinite(currentLayer.sourceCount)) return Number(currentLayer.sourceCount).toLocaleString();
      if (Number.isFinite(currentLayer.nativeRegistration?.layer?.count)) {
        return Number(currentLayer.nativeRegistration.layer.count).toLocaleString();
      }
      if (Array.isArray(currentLayer.features)) return currentLayer.features.length.toLocaleString();
      return metaState.loading ? "读取中…" : "未知";
    }

    function selectedCountText() {
      if (currentLayer.kind === "raster") return "不适用";
      const attrSel = window.GWAttributeTable?.selectedCountFor?.(currentLayer);
      if (Number.isFinite(attrSel) && attrSel > 0) return attrSel.toLocaleString();
      const mapSel = (sys()?.selected || []).filter((item) => item?.layer?.id === currentLayer.id).length;
      return mapSel.toLocaleString();
    }

    function crsLabelText() {
      const c = metaState.data?.crs;
      if (c?.known) {
        const code = c.authority && c.code ? `${c.authority}:${c.code}` : "";
        return [code, c.name].filter(Boolean).join(" · ");
      }
      if (currentLayer.nativeRegistration?.layer?.crs) return currentLayer.nativeRegistration.layer.crs;
      if (currentLayer.sourceCrs) return currentLayer.sourceCrs;
      if (currentLayer.sourceCrsUnknown) return "未声明（按服务或未知处理）";
      return currentLayer.crs || "EPSG:4326";
    }

    function zoomToCurrentLayer() {
      const map = s()?.map;
      if (!map) return;
      const b = getLayerBounds(currentLayer, metaState.data);
      if (b?.bounds) {
        const [w, sLat, e, n] = b.bounds;
        if (window.L?.latLngBounds) {
          map.fitBounds(window.L.latLngBounds([sLat, w], [n, e]).pad(0.1), { maxZoom: 17, animate: false });
          g()?.toast?.("已缩放到图层范围");
          return;
        }
      }
      if (b?.sampleCenter) {
        map.setView([b.sampleCenter[1], b.sampleCenter[0]], 14, { animate: false });
        g()?.toast?.("图层无完整外接矩形，已定位到首条抽样要素");
        return;
      }
      g()?.toast?.("当前图层没有可用于定位的 WGS84 范围", true);
    }

    async function revealInExplorer(path) {
      if (!path) return;
      try {
        await sys().api("/api/fs/reveal", { method: "POST", data: { path, action: "folder" } });
      } catch (err) {
        g()?.toast?.(err.message || "无法打开所在目录", true);
      }
    }

    function copyToClipboard(text, label = "内容") {
      if (!text) return;
      if (sys()?.copyText) {
        sys().copyText(text);
        return;
      }
      navigator.clipboard?.writeText(String(text)).then(
        () => g()?.toast?.(`已复制${label}`),
        () => g()?.toast?.("剪贴板访问受限", true)
      );
    }

    function renderInformationTab() {
      const meta = metaState.data;
      const fields = collectFields(currentLayer, meta, metaState.nativeFields, metaState.relFields);
      const isRaster = currentLayer.kind === "raster";
      const joins = window.GWTableRelations?.joinsForLayer?.(currentLayer) || [];
      const relates = window.GWTableRelations?.relatesForLayer?.(currentLayer) || [];
      const extentInfo = getLayerBounds(currentLayer, meta);
      const extentStr = extentInfo?.bounds
        ? `${fmtCoord(extentInfo.bounds[0], 4)}, ${fmtCoord(extentInfo.bounds[1], 4)} ~ ${fmtCoord(extentInfo.bounds[2], 4)}, ${fmtCoord(extentInfo.bounds[3], 4)}`
        : extentInfo?.sampleCenter
        ? `抽样中心 (${fmtCoord(extentInfo.sampleCenter[0], 4)}, ${fmtCoord(extentInfo.sampleCenter[1], 4)})`
        : "未计算（避免扫描大表）";
      const groupText = Array.isArray(currentLayer.groupPath) && currentLayer.groupPath.length
        ? currentLayer.groupPath.join(" / ")
        : String(currentLayer.groupPath || "根目录（无分组）");

      const statusBanner = currentLayer.missing
        ? `<div class="gw-lprop-status-banner is-err"><span>当前图层在重新打开工程时未找到原数据源，仅展示已保存的只读工程快照。</span></div>`
        : metaState.error
        ? `<div class="gw-lprop-status-banner is-warn"><span>源深度元数据探测返回提示：${esc(metaState.error)}（当前展示缓存与运行时元信息）</span></div>`
        : "";

      const kpiHtml =
        `<div class="gw-lprop-kpi-grid">` +
        `<div class="gw-lprop-kpi"><span class="gw-lprop-kpi-label">${isRaster ? "波段 / 瓦片" : "要素 / 记录数"}</span><span class="gw-lprop-kpi-value">${esc(featureCountText())}</span></div>` +
        `<div class="gw-lprop-kpi"><span class="gw-lprop-kpi-label">${isRaster ? "栅格尺寸" : "属性字段数"}</span><span class="gw-lprop-kpi-value">${
          isRaster
            ? meta?.raster?.width && meta?.raster?.height
              ? `${meta.raster.width} × ${meta.raster.height}`
              : currentLayer.rasterPreview?.width
              ? `${currentLayer.rasterPreview.width} × ${currentLayer.rasterPreview.height}`
              : "动态瓦片"
            : `${fields.length} 个`
        }</span></div>` +
        `<div class="gw-lprop-kpi"><span class="gw-lprop-kpi-label">当前选中</span><span class="gw-lprop-kpi-value">${esc(selectedCountText())}</span></div>` +
        `<div class="gw-lprop-kpi"><span class="gw-lprop-kpi-label">磁盘占用</span><span class="gw-lprop-kpi-value">${
          meta?.storage ? esc(fmtBytes(meta.storage.bytes)) : currentLayer.localGraphic ? "内存草稿" : "—"
        }</span></div>` +
        `</div>`;

      const scaleText =
        draft.scaleMode === "range"
          ? `1:${Number(draft.scaleNear).toLocaleString()} ~ 1:${Number(draft.scaleFar).toLocaleString()}`
          : "全比例尺可见（无限制）";

      const vctProv = meta?.vector?.gpkg?.vctSource;
      const quickActions = [];
      if (currentLayer.kind !== "table") {
        quickActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-zoom>缩放到图层</button>`);
      }
      if (!isRaster && !currentLayer.missing) {
        quickActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-attr>打开属性表</button>`);
      }
      if (currentLayer.sourcePath && !currentLayer.localGraphic && !currentLayer.missing) {
        quickActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-reveal>打开所在目录</button>`);
        quickActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-refresh>刷新源元数据</button>`);
      }

      return (
        statusBanner +
        kpiHtml +
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>常规概览</h4><div class="gw-lprop-card-actions">${quickActions.join("")}</div></div>` +
        `<div class="gw-lprop-card-body"><div class="gw-lprop-kv-list">` +
        kvRow("图层名称", draft.name || currentLayer.name, { copyable: true }) +
        kvRow("数据类型", kindLabel(currentLayer, meta)) +
        kvRow("来源方式", sourceModeLabel(currentLayer, meta)) +
        kvRow("渲染引擎", engineLabel(currentLayer, meta)) +
        kvRow("所属分组", groupText) +
        kvRow("地图可见性", draft.visible ? "可见" : "隐藏") +
        kvRow("可见比例尺范围", scaleText) +
        kvRow("连接与关联", isRaster ? "栅格不支持表关联" : `${joins.length} 个连接 · ${relates.length} 个关联`) +
        kvRow("图层内部 ID", currentLayer.id, { copyable: true, code: true }) +
        `</div></div></div>` +
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>空间与数据源摘要</h4></div>` +
        `<div class="gw-lprop-card-body"><div class="gw-lprop-kv-list">` +
        kvRow("坐标系", crsLabelText(), { copyable: true }) +
        kvRow("空间范围 (WGS84)", extentStr, { copyable: true }) +
        (currentLayer.sourcePath ? kvRow("源路径", currentLayer.sourcePath, { copyable: true, code: true }) : "") +
        (currentLayer.sourceLayer ? kvRow("内部数据层 / 表名", currentLayer.sourceLayer, { copyable: true }) : "") +
        (vctProv ? kvRow("VCT 溯源要素类", `${vctProv.layer_name || ""} (代码: ${vctProv.feature_code || "—"}) · 源文件: ${vctProv.source_path || ""}`, { copyable: true }) : "") +
        kvRow("大数据集保护与只读策略", "严禁全表扫描及修改原始 GDB / 源文件；MVT 瓦片仅作显示抽象，量测与编辑回源核验原始 FID。") +
        `</div></div></div>`
      );
    }

    function renderSourceTab() {
      const meta = metaState.data;
      const crs = meta?.crs;
      const extentInfo = getLayerBounds(currentLayer, meta);
      const storage = meta?.storage;
      const vec = meta?.vector;
      const rast = meta?.raster;
      const svc = meta?.service;

      const sourceCardRows = [
        kvRow("来源分类", sourceModeLabel(currentLayer, meta)),
        kvRow("物理路径 / 描述符", currentLayer.sourcePath || currentLayer.sourceDescriptor || "（内存临时数据源，无磁盘路径）", {
          copyable: Boolean(currentLayer.sourcePath || currentLayer.sourceDescriptor),
          code: Boolean(currentLayer.sourcePath || currentLayer.sourceDescriptor),
        }),
      ];
      if (meta?.driver || meta?.format) {
        sourceCardRows.push(kvRow("GDAL/OGR 驱动", `${meta.driver || "—"} (${meta.driverLongName || meta.format || ""})`));
      }
      if (storage) {
        const sizeLabel = storage.scanIncomplete ? `${fmtBytes(storage.bytes)}+ (已达扫描上限)` : fmtBytes(storage.bytes);
        sourceCardRows.push(kvRow("存储占用与文件数", `${sizeLabel} · ${storage.fileCount} 个文件`));
        if (storage.encodingHint) {
          sourceCardRows.push(kvRow("代码页提示 (.cpg)", storage.encodingHint, { copyable: true }));
        }
      }
      if (vec) {
        sourceCardRows.push(kvRow("内部图层 / 表名", vec.layerName || currentLayer.sourceLayer || "—", { copyable: true }));
        sourceCardRows.push(kvRow("几何字段与类型", `${vec.geometryColumn || "(默认/隐式)"} · ${vec.geometryType || "—"}`));
        sourceCardRows.push(kvRow("FID 主键列名", vec.fidColumn || (currentLayer.nativeMvt ? "OGR FID" : "要素 id / FID")));
        if (vec.gpkg?.contents) {
          sourceCardRows.push(kvRow("GeoPackage R-Tree 空间索引", vec.gpkg.spatialIndex ? "已建立 RTree 空间索引" : "未检测到独立 RTree 索引"));
          if (vec.gpkg.contents.lastChange) sourceCardRows.push(kvRow("GPKG 元表更新时间", vec.gpkg.contents.lastChange));
        }
        if (vec.domains?.length) sourceCardRows.push(kvRow("编码域 / 属性域 (Domains)", vec.domains.join("、")));
        if (vec.relationships?.length) sourceCardRows.push(kvRow("数据库关系类", vec.relationships.join("、")));
      }
      if (currentLayer.nativeMvt && currentLayer.nativeRegistration) {
        const reg = currentLayer.nativeRegistration;
        const idxCount = Number.isFinite(currentLayer.indexedCount)
          ? currentLayer.indexedCount
          : Number.isFinite(reg.indexedFeatures)
          ? reg.indexedFeatures
          : null;
        sourceCardRows.push(kvRow("C++ MVT 通道令牌", reg.id || "—", { copyable: true, code: true }));
        sourceCardRows.push(kvRow("边车包络空间索引", idxCount !== null ? `已索引 ${idxCount.toLocaleString()} 个要素（存储于 ZERO-Data）` : "使用原生空间索引 / 流式读取"));
      }
      if (svc) {
        sourceCardRows.push(kvRow("服务连接名称", svc.profileTitle || "—"));
        sourceCardRows.push(kvRow("服务端点 (已脱敏)", svc.endpoint || "（连接参数已安全隐藏）", { copyable: Boolean(svc.endpoint), code: Boolean(svc.endpoint) }));
        sourceCardRows.push(kvRow("服务图层标识", `${svc.itemTitle || ""} (${svc.itemId || ""})`));
        if (svc.matrixSet) sourceCardRows.push(kvRow("瓦片矩阵集 (TileMatrixSet)", svc.matrixSet));
        if (svc.imageFormat) sourceCardRows.push(kvRow("瓦片格式", svc.imageFormat));
        if (svc.minZoom !== undefined || svc.maxZoom !== undefined) {
          sourceCardRows.push(kvRow("声明缩放级别", `Z${svc.minZoom ?? "?"} ~ Z${svc.maxZoom ?? "?"}`));
        }
      }

      let sidecarHtml = "";
      if (storage?.sidecars?.length) {
        sidecarHtml =
          `<div class="gw-lprop-chip-list">` +
          storage.sidecars.map((sc) => `<span class="gw-lprop-chip">${esc(sc.name)} (${esc(fmtBytes(sc.bytes))})</span>`).join("") +
          `</div>`;
      }

      const wktText = crs?.wkt || "";
      const crsCardHtml =
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>坐标参考系 (CRS)</h4>` +
        `<div class="gw-lprop-card-actions">${
          wktText ? `<button type="button" class="gw-lprop-mini-btn" data-lp-copy-wkt>复制 WKT</button><button type="button" class="gw-lprop-mini-btn" data-lp-toggle-wkt>${wktExpanded ? "收起 WKT" : "展开完整 WKT"}</button>` : ""
        }</div></div>` +
        `<div class="gw-lprop-card-body"><div class="gw-lprop-kv-list">` +
        kvRow("地图显示坐标系", "EPSG:4326 / Web Mercator 画布") +
        kvRow("源坐标系名称", crsLabelText(), { copyable: true }) +
        (crs?.type ? kvRow("坐标系类型 / 单位", `${crs.isGeographic ? "地理坐标系 (经纬度)" : crs.isProjected ? "投影坐标系" : crs.type}${crs.units ? " · 单位: " + crs.units : ""}`) : "") +
        (crs?.datum ? kvRow("大地基准面 / 椭球体", [crs.datum, crs.ellipsoid].filter(Boolean).join(" / ")) : "") +
        `</div>` +
        (wktExpanded && wktText ? `<pre class="gw-lprop-pre gw-copyable">${esc(wktText)}</pre>` : "") +
        `</div></div>`;

      let extentHtml = `<div class="gw-lprop-meta-chip">当前无可用空间边界（可能是非空间表、空图层或未建立边界的超大 GDB）。</div>`;
      if (extentInfo?.bounds) {
        const [w, sLat, e, n] = extentInfo.bounds;
        extentHtml =
          `<div class="gw-lprop-extent-box">` +
          `<div class="gw-lprop-extent-cell"><span>西经 (Min X)</span><b class="gw-copyable">${esc(fmtCoord(w))}</b></div>` +
          `<div class="gw-lprop-extent-cell"><span>东经 (Max X)</span><b class="gw-copyable">${esc(fmtCoord(e))}</b></div>` +
          `<div class="gw-lprop-extent-cell"><span>南纬 (Min Y)</span><b class="gw-copyable">${esc(fmtCoord(sLat))}</b></div>` +
          `<div class="gw-lprop-extent-cell"><span>北纬 (Max Y)</span><b class="gw-copyable">${esc(fmtCoord(n))}</b></div>` +
          `</div>` +
          `<span class="gw-lprop-meta-chip">来源：${esc(extentInfo.source)}（${esc(extentInfo.crs)}）</span>`;
      } else if (extentInfo?.sampleCenter) {
        extentHtml = `<div class="gw-lprop-meta-chip">抽样要素中心点 (WGS84)：${esc(fmtCoord(extentInfo.sampleCenter[0]))}, ${esc(fmtCoord(extentInfo.sampleCenter[1]))}（大数据集不执行全表扫描计算精确包络）</div>`;
      }

      let rasterSpecHtml = "";
      if (rast) {
        const c = rast.corners || {};
        rasterSpecHtml =
          `<div class="gw-lprop-card">` +
          `<div class="gw-lprop-card-head"><h4>栅格空间与仿射参数</h4></div>` +
          `<div class="gw-lprop-card-body"><div class="gw-lprop-kv-list">` +
          kvRow("像素尺寸 (宽 × 高)", `${rast.width ?? "—"} × ${rast.height ?? "—"} px`) +
          kvRow("像素分辨率 (X, Y)", `${rast.pixelSizeX ?? "—"} , ${rast.pixelSizeY ?? "—"}`) +
          kvRow("左上角原点 (Origin)", `${rast.originX ?? "—"} , ${rast.originY ?? "—"}`) +
          kvRow("栅格采样类型 / 压缩", `${rast.areaOrPoint || "Area"} · 压缩: ${rast.compression || "未压缩/默认"} · 交错: ${rast.interleave || "—"}`) +
          (c.upperLeft ? kvRow("源角点 (左上 / 右下)", `[${c.upperLeft.join(", ")}] → [${(c.lowerRight || []).join(", ")}]`, { copyable: true }) : "") +
          `</div></div></div>`;
      }

      const sourceBtns = [];
      if (currentLayer.sourcePath && !currentLayer.localGraphic) {
        sourceBtns.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-copy-path>复制路径</button>`);
        if (!currentLayer.missing) {
          sourceBtns.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-reveal>打开所在目录</button>`);
          sourceBtns.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-refresh>重新探测</button>`);
        }
      }

      return (
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>数据源与存储</h4><div class="gw-lprop-card-actions">${sourceBtns.join("")}</div></div>` +
        `<div class="gw-lprop-card-body"><div class="gw-lprop-kv-list">${sourceCardRows.join("")}</div>${sidecarHtml}</div></div>` +
        crsCardHtml +
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>空间范围 (Extent)</h4><div class="gw-lprop-card-actions">${
          extentInfo && currentLayer.kind !== "table" ? `<button type="button" class="gw-lprop-mini-btn" data-lp-zoom>缩放到此范围</button>` : ""
        }</div></div>` +
        `<div class="gw-lprop-card-body">${extentHtml}</div></div>` +
        rasterSpecHtml
      );
    }

    function renderSymbologyTab() {
      const isTable = currentLayer.kind === "table";
      const isRaster = currentLayer.kind === "raster";
      const opPct = Math.round(draft.opacity * 100);
      const advancedMode = currentLayer.advanced?.mode && currentLayer.advanced.mode !== "single" ? currentLayer.advanced.mode : "";
      const hasCategorized = Boolean(currentLayer.categorized?.classes?.length);
      const isComplexRenderer = !draft.resetSingleSymbol && Boolean(advancedMode || hasCategorized);

      const generalHtml =
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>显示与名称</h4></div>` +
        `<div class="gw-lprop-card-body"><div class="gw-lprop-form-grid">` +
        `<label class="gw-lprop-field span-2">图层显示名称<input type="text" id="gw-lp-name" maxlength="120" value="${esc(draft.name)}"></label>` +
        (isTable
          ? `<div class="gw-lprop-meta-chip span-2">当前图层为非空间属性表，不参与地图画布渲染与比例尺可见性控制。</div>`
          : `<label class="gw-lprop-check span-2"><input type="checkbox" id="gw-lp-visible"${draft.visible ? " checked" : ""}>在地图上显示此图层</label>`) +
        `</div></div></div>`;

      const scaleHtml = isTable
        ? ""
        : `<div class="gw-lprop-card">` +
          `<div class="gw-lprop-card-head"><h4>比例尺依赖可见性</h4></div>` +
          `<div class="gw-lprop-card-body"><div class="gw-lprop-form-grid">` +
          `<label class="gw-lprop-field span-2">可见策略<select id="gw-lp-scale-mode">` +
          `<option value="none"${draft.scaleMode === "none" ? " selected" : ""}>在所有比例尺下均显示</option>` +
          `<option value="range"${draft.scaleMode === "range" ? " selected" : ""}>仅在指定比例尺范围内显示</option>` +
          `</select></label>` +
          `<label class="gw-lprop-field">最大放大比例尺 1:N（最近 / 较小分母）` +
          `<div class="gw-lprop-inline-tools"><input type="number" id="gw-lp-scale-near" min="1" step="1" value="${esc(draft.scaleNear)}"${draft.scaleMode === "none" ? " disabled" : ""} style="flex:1">` +
          `<button type="button" class="gw-lprop-mini-btn" data-lp-use-scale="near"${draft.scaleMode === "none" ? " disabled" : ""}>当前比例</button></div></label>` +
          `<label class="gw-lprop-field">最小缩小比例尺 1:N（最远 / 较大分母）` +
          `<div class="gw-lprop-inline-tools"><input type="number" id="gw-lp-scale-far" min="1" step="1" value="${esc(draft.scaleFar)}"${draft.scaleMode === "none" ? " disabled" : ""} style="flex:1">` +
          `<button type="button" class="gw-lprop-mini-btn" data-lp-use-scale="far"${draft.scaleMode === "none" ? " disabled" : ""}>当前比例</button></div></label>` +
          `</div></div></div>`;

      let styleHtml = "";
      if (isRaster) {
        styleHtml =
          `<div class="gw-lprop-card">` +
          `<div class="gw-lprop-card-head"><h4>栅格渲染设置</h4></div>` +
          `<div class="gw-lprop-card-body"><div class="gw-lprop-form-grid">` +
          `<label class="gw-lprop-field span-2">图层不透明度` +
          `<div class="gw-lprop-range-row"><input type="range" id="gw-lp-opacity" min="0" max="100" step="1" value="${opPct}"><span class="gw-lprop-range-num" id="gw-lp-opacity-val">${opPct}%</span></div></label>` +
          `<div class="gw-lprop-meta-chip span-2">栅格类型：${currentLayer.rasterMode === "dem" ? "单波段高程 DEM 伪彩模式" : currentLayer.sourceDescriptor ? "远程服务影像瓦片" : "多波段影像渲染"}。实时调整透明度后点击「应用」或「确定」生效。</div>` +
          `</div></div></div>`;
      } else if (!isTable) {
        let legendHtml = "";
        if (isComplexRenderer) {
          const rows = (hasCategorized ? currentLayer.categorized.classes : currentLayer.advanced?.classes || currentLayer.advanced?.rules || []).slice(0, 30);
          const modeName = hasCategorized
            ? `唯一值分类（字段：${currentLayer.categorized.field}）`
            : advancedMode === "graduated"
            ? `分级色彩（字段：${currentLayer.advanced.field}）`
            : advancedMode === "rules"
            ? "基于规则样式"
            : "唯一值分类";
          legendHtml =
            `<div class="gw-lprop-status-banner"><span>当前使用高级渲染器：<strong>${esc(modeName)}</strong></span>` +
            `<button type="button" class="gw-lprop-mini-btn" data-lp-reset-single>切换为单一符号</button></div>` +
            (rows.length
              ? `<div class="gw-lprop-legend-list">${rows
                  .map(
                    (c) =>
                      `<div class="gw-lprop-legend-row"><span class="gw-lprop-legend-chip" style="background:${esc(safeHex(c.color))}"></span><span>${esc(c.label || c.value || c.name || "类别")}</span></div>`
                  )
                  .join("")}</div>`
              : "");
        }

        const symActions = [];
        if (window.GWStyle07?.open && !currentLayer.missing) {
          symActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-open-style>打开完整符号库与分级器…</button>`);
        }

        styleHtml =
          `<div class="gw-lprop-card">` +
          `<div class="gw-lprop-card-head"><h4>符号系统配置</h4><div class="gw-lprop-card-actions">${symActions.join("")}</div></div>` +
          `<div class="gw-lprop-card-body">` +
          `<div class="gw-lprop-sym-preview">` +
          `<div class="gw-lprop-swatch-stage" id="gw-lp-swatch-stage">${renderSymbolPreviewSvg(draft, currentLayer.kind)}</div>` +
          `<div style="min-width:0"><strong style="font-size:13px">${isComplexRenderer ? "高级多类渲染模式" : "单一符号 (Simple Renderer)"}</strong>` +
          `<div class="gw-lprop-meta-chip">支持实时调整填充/线条透明度、主色、线宽、点半径与虚线样式；完整色带和 QML/SLD 预设请使用「打开完整符号库」。</div></div>` +
          `</div>` +
          legendHtml +
          `<div class="gw-lprop-form-grid cols-3">` +
          `<label class="gw-lprop-field">符号主颜色` +
          `<div class="gw-lprop-color-pair"><input type="color" id="gw-lp-color" value="${esc(draft.color)}"${isComplexRenderer ? " disabled" : ""}><input type="text" id="gw-lp-color-hex" value="${esc(draft.color)}" maxlength="7"${isComplexRenderer ? " disabled" : ""}></div></label>` +
          `<label class="gw-lprop-field">边线宽 (px)<input type="number" id="gw-lp-weight" min="0.25" max="16" step="0.25" value="${esc(draft.weight)}"></label>` +
          (currentLayer.kind === "point"
            ? `<label class="gw-lprop-field">点半径 (px)<input type="number" id="gw-lp-radius" min="1" max="30" step="0.5" value="${esc(draft.radius)}"></label>`
            : `<label class="gw-lprop-field">线型模式<select id="gw-lp-dash">` +
              `<option value="solid"${draft.dash === "solid" ? " selected" : ""}>实线 (Solid)</option>` +
              `<option value="dashed"${draft.dash === "dashed" ? " selected" : ""}>虚线 (Dashed)</option>` +
              `<option value="dotted"${draft.dash === "dotted" ? " selected" : ""}>点线 (Dotted)</option>` +
              `</select></label>`) +
          `<label class="gw-lprop-field span-2">不透明度 (${opPct}%)` +
          `<div class="gw-lprop-range-row"><input type="range" id="gw-lp-opacity" min="0" max="100" step="1" value="${opPct}"><span class="gw-lprop-range-num" id="gw-lp-opacity-val">${opPct}%</span></div></label>` +
          `</div></div></div>`;
      }

      return generalHtml + scaleHtml + styleHtml;
    }

    function renderLabelingTab() {
      if (currentLayer.kind === "raster") {
        return `<div class="gw-lprop-card"><div class="gw-lprop-card-head"><h4>图层标注</h4></div><div class="gw-lprop-card-body"><div class="gw-lprop-status-banner"><span>栅格影像或服务图层没有矢量字段，不支持地图要素标注。</span></div></div></div>`;
      }
      if (currentLayer.kind === "table") {
        return `<div class="gw-lprop-card"><div class="gw-lprop-card-head"><h4>图层标注</h4></div><div class="gw-lprop-card-body"><div class="gw-lprop-status-banner"><span>独立非空间属性表没有地理坐标，无法放置地图标注。</span></div></div></div>`;
      }
      const lb = draft.labeling;
      const fields = collectFields(currentLayer, metaState.data, metaState.nativeFields, metaState.relFields);
      const fieldNames = fields.map((f) => f.name);
      if (lb.field && !fieldNames.includes(lb.field)) fieldNames.unshift(lb.field);

      const optionsHtml =
        `<option value="">— 选择标注字段 —</option>` +
        fieldNames.map((n) => `<option value="${esc(n)}"${lb.field === n ? " selected" : ""}>${esc(n)}</option>`).join("");

      return (
        `<div class="gw-lprop-card">` +
        `<div class="gw-lprop-card-head"><h4>矢量要素标注设置</h4>` +
        `<div class="gw-lprop-card-actions">${
          window.GWStyle07?.open && !currentLayer.missing
            ? `<button type="button" class="gw-lprop-mini-btn" data-lp-open-labels>在符号库管理分类标注…</button>`
            : ""
        }</div></div>` +
        `<div class="gw-lprop-card-body">` +
        `<label class="gw-lprop-check"><input type="checkbox" id="gw-lp-lbl-enabled"${lb.enabled ? " checked" : ""}>启用此图层的矢量标注（离线碰撞避让排版）</label>` +
        (currentLayer.nativeMvt
          ? `<div class="gw-lprop-meta-chip">原生 MVT 图层提示：启用标注后，将在保存时同步向本地原生渲染通道注册主标注字段；为保障性能，原生 MVT 标注默认于 Zoom ≥ 8 显示。</div>`
          : "") +
        `<div class="gw-lprop-form-grid cols-3">` +
        `<label class="gw-lprop-field">标注主字段<select id="gw-lp-lbl-field">${optionsHtml}</select></label>` +
        `<label class="gw-lprop-field">字体族<select id="gw-lp-lbl-font">` +
        `<option value="sans"${lb.font === "sans" ? " selected" : ""}>无衬线 (Sans / 微软雅黑)</option>` +
        `<option value="serif"${lb.font === "serif" ? " selected" : ""}>衬线体 (Serif)</option>` +
        `<option value="mono"${lb.font === "mono" ? " selected" : ""}>等宽字体 (Monospace)</option>` +
        `</select></label>` +
        `<label class="gw-lprop-field">字号 (9–28 px)<input type="number" id="gw-lp-lbl-size" min="9" max="28" step="1" value="${esc(lb.size)}"></label>` +
        `<label class="gw-lprop-field">文本颜色<div class="gw-lprop-color-pair"><input type="color" id="gw-lp-lbl-color" value="${esc(lb.color)}"><input type="text" id="gw-lp-lbl-color-hex" value="${esc(lb.color)}" maxlength="7"></div></label>` +
        `<label class="gw-lprop-field">光晕颜色<div class="gw-lprop-color-pair"><input type="color" id="gw-lp-lbl-halo" value="${esc(lb.halo)}"><input type="text" id="gw-lp-lbl-halo-hex" value="${esc(lb.halo)}" maxlength="7"></div></label>` +
        `<label class="gw-lprop-field">光晕宽度 (0–5 px)<input type="number" id="gw-lp-lbl-halow" min="0" max="5" step="0.5" value="${esc(lb.haloWidth)}"></label>` +
        `<label class="gw-lprop-field">标注位置<select id="gw-lp-lbl-place">` +
        `<option value="auto"${lb.placement === "auto" ? " selected" : ""}>自动匹配几何 (Auto)</option>` +
        `<option value="point"${lb.placement === "point" ? " selected" : ""}>点中心偏移</option>` +
        `<option value="line"${lb.placement === "line" ? " selected" : ""}>沿线方向</option>` +
        `<option value="polygon"${lb.placement === "polygon" ? " selected" : ""}>多边形代表点</option>` +
        `</select></label>` +
        `<label class="gw-lprop-field">最小缩放级别 (0–22)<input type="number" id="gw-lp-lbl-minz" min="0" max="22" step="1" value="${esc(lb.minZoom)}"></label>` +
        `<label class="gw-lprop-field">最大缩放级别 (0–22)<input type="number" id="gw-lp-lbl-maxz" min="0" max="22" step="1" value="${esc(lb.maxZoom)}"></label>` +
        `<label class="gw-lprop-field">前缀文本<input type="text" id="gw-lp-lbl-prefix" maxlength="32" value="${esc(lb.prefix)}"></label>` +
        `<label class="gw-lprop-field">后缀文本<input type="text" id="gw-lp-lbl-suffix" maxlength="32" value="${esc(lb.suffix)}"></label>` +
        `<label class="gw-lprop-field">优先级 (0–10)<input type="number" id="gw-lp-lbl-prio" min="0" max="10" step="1" value="${esc(lb.priority)}"></label>` +
        `<label class="gw-lprop-field">旋转角度 (-180~180°)<input type="number" id="gw-lp-lbl-rot" min="-180" max="180" step="1" value="${esc(lb.rotation)}"></label>` +
        `<label class="gw-lprop-field">水平偏移 X (px)<input type="number" id="gw-lp-lbl-ox" min="-64" max="64" step="1" value="${esc(lb.offsetX)}"></label>` +
        `<label class="gw-lprop-field">垂直偏移 Y (px)<input type="number" id="gw-lp-lbl-oy" min="-64" max="64" step="1" value="${esc(lb.offsetY)}"></label>` +
        `<label class="gw-lprop-field span-2" style="grid-column:1 / -1">有界标注表达式（可选，如 upper("字段")、trim("字段") 或 concat('前', "字段", '后')）<input type="text" id="gw-lp-lbl-expr" maxlength="200" value="${esc(lb.expression)}" placeholder="留空则直接显示所选字段原值"></label>` +
        `</div></div></div>`
      );
    }

    function renderFieldsOrBandsTab() {
      const meta = metaState.data;
      if (currentLayer.kind === "raster") {
        const bands = meta?.raster?.bands || [];
        const rowsHtml = bands.length
          ? bands
              .map((b) => {
                const statTxt = Object.keys(b.cachedStats || {}).length
                  ? `min=${b.cachedStats.STATISTICS_MINIMUM ?? "?"}, max=${b.cachedStats.STATISTICS_MAXIMUM ?? "?"}`
                  : "头文件无缓存统计";
                return (
                  `<tr>` +
                  `<td>${esc(b.band)}</td>` +
                  `<td class="gw-copyable">${esc(b.description || "Band " + b.band)}</td>` +
                  `<td>${esc(b.dataType || "—")}</td>` +
                  `<td>${esc(b.colorInterpretation || "—")}</td>` +
                  `<td>${b.noDataValue !== null && b.noDataValue !== undefined ? esc(b.noDataValue) : "未设定"}</td>` +
                  `<td>${Array.isArray(b.block) && b.block.length === 2 ? `${b.block[0]}×${b.block[1]}` : "—"}</td>` +
                  `<td>${esc(b.overviewsCount ?? 0)}</td>` +
                  `<td class="gw-copyable">${esc(statTxt)}</td>` +
                  `</tr>`
                );
              })
              .join("")
          : `<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--gw-lp-muted)">${
              currentLayer.sourceDescriptor
                ? "当前为远程瓦片服务，客户端仅按视图请求渲染图像瓦片。"
                : metaState.loading
                ? "正在读取栅格波段结构…"
                : "暂无可解析的本地波段头信息"
            }</td></tr>`;
        return (
          `<div class="gw-lprop-card is-table-card is-flex-grow">` +
          `<div class="gw-lprop-card-head"><div class="gw-lprop-card-title-group"><h4>栅格波段结构 (Bands)</h4><span class="gw-lprop-card-count">${bands.length}</span></div></div>` +
          `<div class="gw-lprop-card-body">` +
          `<div class="gw-lprop-table-wrap"><table class="gw-lprop-table">` +
          `<thead><tr><th class="col-idx">#</th><th>描述</th><th>数据类型</th><th>色彩解释</th><th>NoData 值</th><th>分块尺寸</th><th>金字塔层数</th><th>头缓存统计</th></tr></thead>` +
          `<tbody>${rowsHtml}</tbody>` +
          `</table></div>` +
          `<div class="gw-lprop-card-foot-note">只读保护：仅读取栅格头文件固有统计，不触发全图像素直方图扫描。</div>` +
          `</div></div>`
        );
      }

      const allFields = collectFields(currentLayer, meta, metaState.nativeFields, metaState.relFields);
      const q = fieldQuery.trim().toLowerCase();
      const filtered = q
        ? allFields.filter(
            (f) => f.name.toLowerCase().includes(q) || (f.alias || "").toLowerCase().includes(q) || (f.type || "").toLowerCase().includes(q)
          )
        : allFields;

      const fieldTypeClass = (t) => {
        const sType = String(t || "").toLowerCase();
        if (sType.includes("string") || sType.includes("text") || sType.includes("char")) return "is-str";
        if (sType.includes("int") || sType.includes("real") || sType.includes("float") || sType.includes("double") || sType.includes("num")) return "is-num";
        if (sType.includes("date") || sType.includes("time")) return "is-date";
        return "";
      };

      const fieldRows = filtered.length
        ? filtered
            .map((f) => {
              const statusTags = [];
              if (!f.visibleInTable) statusTags.push("表隐藏");
              if (f.readOnly) statusTags.push("只读");
              if (f.unique) statusTags.push("唯一");
              if (f.decimals !== null) statusTags.push(`${f.decimals}位小数`);
              const lenTxt = f.width ? (f.precision ? `${f.width},${f.precision}` : String(f.width)) : "—";
              const dotCls = !f.visibleInTable ? "is-muted" : f.readOnly ? "is-warn" : "";
              return (
                `<tr>` +
                `<td class="col-idx">${esc(f.index + 1)}</td>` +
                `<td class="col-fname gw-copyable">${esc(f.name)}</td>` +
                `<td class="gw-copyable">${esc(f.alias || "—")}</td>` +
                `<td><span class="gw-lprop-type-pill ${fieldTypeClass(f.type)}">${esc(ogrTypeLabel(f.type, f.subType))}</span></td>` +
                `<td class="col-num">${esc(lenTxt)}</td>` +
                `<td>${f.nullable === false ? "否" : "是"}</td>` +
                `<td><span class="gw-lprop-state-tag"><span class="gw-lprop-state-dot ${dotCls}"></span>${esc(statusTags.join(" · ") || "正常可见")}</span></td>` +
                `</tr>`
              );
            })
            .join("")
        : `<tr><td colspan="7" class="gw-lprop-empty-cell">${
            metaState.loading ? "正在加载字段结构…" : allFields.length ? "没有匹配的字段" : "当前图层暂无字段定义"
          }</td></tr>`;

      const joins = window.GWTableRelations?.joinsForLayer?.(currentLayer) || [];
      const relates = window.GWTableRelations?.relatesForLayer?.(currentLayer) || [];
      const joinRows = joins.length
        ? joins
            .map(
              (j) =>
                `<tr><td>连接 (Join)</td><td>${esc(j.targetName || j.targetLayerId)}</td><td class="col-fname">${esc(j.sourceField)} = ${esc(j.targetField)}</td><td>${esc((j.joinedFields || []).length || "全部")} 个扩展列</td></tr>`
            )
            .join("")
        : "";
      const relRows = relates.length
        ? relates
            .map(
              (r) =>
                `<tr><td>关联 (Relate)</td><td>${esc(r.targetName || r.targetLayerId)}</td><td class="col-fname">${esc(r.sourceField)} ↔ ${esc(r.targetField)}</td><td>${esc(r.cardinality || "一对多")}</td></tr>`
            )
            .join("")
        : "";
      const relBody =
        joinRows || relRows
          ? joinRows + relRows
          : `<tr><td colspan="4" class="gw-lprop-empty-cell">尚未配置属性连接或一对多关联</td></tr>`;

      const fieldActions = [];
      if (window.GWEditor?.canManageFields?.(currentLayer) && !currentLayer.missing) {
        fieldActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-manage-fields>结构字段管理…</button>`);
      }
      if (!currentLayer.missing) {
        fieldActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-attr>打开属性表</button>`);
      }

      const relActions = [];
      if (window.GWTableRelations?.openAddJoinDialog && !currentLayer.missing) {
        relActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-add-join>添加连接…</button>`);
      }
      if (window.GWTableRelations?.openAddRelateDialog && !currentLayer.missing) {
        relActions.push(`<button type="button" class="gw-lprop-mini-btn" data-lp-add-relate>添加关联…</button>`);
      }

      const relTotal = joins.length + relates.length;
      const countBadge = q ? `${filtered.length} / ${allFields.length}` : String(allFields.length);

      return (
        `<div class="gw-lprop-card is-table-card is-flex-grow">` +
        `<div class="gw-lprop-card-head">` +
        `<div class="gw-lprop-card-title-group"><h4>属性字段结构</h4><span class="gw-lprop-card-count">${esc(countBadge)}</span></div>` +
        `<div class="gw-lprop-card-actions">` +
        `<span class="gw-lprop-search-box">` +
        `<svg class="gw-lprop-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>` +
        `<input type="search" id="gw-lp-field-filter" class="gw-lprop-search-input" placeholder="筛选字段名/别名/类型…" value="${esc(fieldQuery)}">` +
        `</span>` +
        `${fieldActions.join("")}</div></div>` +
        `<div class="gw-lprop-card-body">` +
        `<div class="gw-lprop-table-wrap"><table class="gw-lprop-table">` +
        `<thead><tr><th class="col-idx">#</th><th>字段名</th><th>别名</th><th>数据类型</th><th>长度/精度</th><th>可空</th><th>表展示状态</th></tr></thead>` +
        `<tbody>${fieldRows}</tbody>` +
        `</table></div></div></div>` +
        `<div class="gw-lprop-card is-table-card is-rel-card">` +
        `<div class="gw-lprop-card-head">` +
        `<div class="gw-lprop-card-title-group"><h4>属性连接 (Joins) 与空间关联 (Relates)</h4>${relTotal ? `<span class="gw-lprop-card-count">${relTotal}</span>` : ""}</div>` +
        `<div class="gw-lprop-card-actions">${relActions.join("")}</div></div>` +
        `<div class="gw-lprop-card-body">` +
        `<div class="gw-lprop-table-wrap"><table class="gw-lprop-table">` +
        `<thead><tr><th>类型</th><th>目标表/图层</th><th>键匹配规则</th><th>附注</th></tr></thead>` +
        `<tbody>${relBody}</tbody>` +
        `</table></div></div></div>`
      );
    }

    function wireTabEvents() {
      contentEl.querySelector("[data-lp-zoom]")?.addEventListener("click", zoomToCurrentLayer);
      contentEl.querySelector("[data-lp-reveal]")?.addEventListener("click", () => revealInExplorer(currentLayer.sourcePath));
      contentEl.querySelector("[data-lp-refresh]")?.addEventListener("click", () => loadMetadata(true));
      contentEl.querySelector("[data-lp-copy-path]")?.addEventListener("click", () =>
        copyToClipboard(currentLayer.sourcePath || currentLayer.sourceDescriptor, "数据源路径")
      );
      contentEl.querySelector("[data-lp-copy-wkt]")?.addEventListener("click", () =>
        copyToClipboard(metaState.data?.crs?.wkt || "", "坐标系 WKT")
      );
      contentEl.querySelector("[data-lp-toggle-wkt]")?.addEventListener("click", () => {
        wktExpanded = !wktExpanded;
        renderBody();
      });
      contentEl.querySelector("[data-lp-attr]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWAttributeTable?.openLayer?.(target);
        g()?.bottomTab?.("attributes");
      });
      contentEl.querySelector("[data-lp-open-style]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWStyle07?.open?.({ pane: "layer" });
      });
      contentEl.querySelector("[data-lp-open-labels]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWStyle07?.open?.({ pane: "layer" });
      });
      contentEl.querySelector("[data-lp-manage-fields]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWEditor?.manageFields?.(target);
      });
      contentEl.querySelector("[data-lp-add-join]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWTableRelations?.openAddJoinDialog?.(target);
      });
      contentEl.querySelector("[data-lp-add-relate]")?.addEventListener("click", () => {
        const target = currentLayer;
        closeModal();
        g()?.activate?.(target);
        window.GWTableRelations?.openAddRelateDialog?.(target);
      });

      const onDraftChange = () => {
        syncFooterAndHeader();
      };

      const nameInput = contentEl.querySelector("#gw-lp-name");
      if (nameInput) {
        nameInput.addEventListener("input", () => {
          draft.name = nameInput.value;
          onDraftChange();
        });
      }
      const visInput = contentEl.querySelector("#gw-lp-visible");
      if (visInput) {
        visInput.addEventListener("change", () => {
          draft.visible = visInput.checked;
          onDraftChange();
        });
      }
      const scaleModeEl = contentEl.querySelector("#gw-lp-scale-mode");
      const scaleNearEl = contentEl.querySelector("#gw-lp-scale-near");
      const scaleFarEl = contentEl.querySelector("#gw-lp-scale-far");
      if (scaleModeEl) {
        scaleModeEl.addEventListener("change", () => {
          draft.scaleMode = scaleModeEl.value === "range" ? "range" : "none";
          renderBody();
          syncFooterAndHeader();
        });
      }
      if (scaleNearEl) {
        scaleNearEl.addEventListener("input", () => {
          draft.scaleNear = scaleNearEl.value;
          onDraftChange();
        });
      }
      if (scaleFarEl) {
        scaleFarEl.addEventListener("input", () => {
          draft.scaleFar = scaleFarEl.value;
          onDraftChange();
        });
      }
      contentEl.querySelectorAll("[data-lp-use-scale]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cur = currentMapScale();
          if (!cur) return g()?.toast?.("无法读取当前地图比例尺", true);
          const val = String(Math.max(1, Math.round(cur)));
          if (btn.dataset.lpUseScale === "near") {
            draft.scaleNear = val;
            if (scaleNearEl) scaleNearEl.value = val;
          } else {
            draft.scaleFar = val;
            if (scaleFarEl) scaleFarEl.value = val;
          }
          onDraftChange();
        });
      });

      contentEl.querySelector("[data-lp-reset-single]")?.addEventListener("click", () => {
        draft.resetSingleSymbol = true;
        renderBody();
        onDraftChange();
      });

      const refreshPreviewSwatch = () => {
        const stage = contentEl.querySelector("#gw-lp-swatch-stage");
        if (stage) stage.innerHTML = renderSymbolPreviewSvg(draft, currentLayer.kind);
      };

      const opInput = contentEl.querySelector("#gw-lp-opacity");
      const opValEl = contentEl.querySelector("#gw-lp-opacity-val");
      if (opInput) {
        opInput.addEventListener("input", () => {
          const pct = clampNum(opInput.value, 0, 100, 100);
          draft.opacity = Number((pct / 100).toFixed(2));
          if (opValEl) opValEl.textContent = Math.round(pct) + "%";
          refreshPreviewSwatch();
          onDraftChange();
        });
      }
      const colorEl = contentEl.querySelector("#gw-lp-color");
      const colorHexEl = contentEl.querySelector("#gw-lp-color-hex");
      if (colorEl && colorHexEl) {
        colorEl.addEventListener("input", () => {
          draft.color = safeHex(colorEl.value, draft.color);
          colorHexEl.value = draft.color;
          refreshPreviewSwatch();
          onDraftChange();
        });
        colorHexEl.addEventListener("input", () => {
          if (/^#[0-9a-f]{6}$/i.test(colorHexEl.value.trim())) {
            draft.color = colorHexEl.value.trim().toLowerCase();
            colorEl.value = draft.color;
            refreshPreviewSwatch();
            onDraftChange();
          }
        });
      }
      const weightEl = contentEl.querySelector("#gw-lp-weight");
      if (weightEl) {
        weightEl.addEventListener("input", () => {
          draft.weight = clampNum(weightEl.value, 0.25, 16, draft.weight);
          refreshPreviewSwatch();
          onDraftChange();
        });
      }
      const radiusEl = contentEl.querySelector("#gw-lp-radius");
      if (radiusEl) {
        radiusEl.addEventListener("input", () => {
          draft.radius = clampNum(radiusEl.value, 1, 30, draft.radius);
          refreshPreviewSwatch();
          onDraftChange();
        });
      }
      const dashEl = contentEl.querySelector("#gw-lp-dash");
      if (dashEl) {
        dashEl.addEventListener("change", () => {
          draft.dash = dashEl.value;
          refreshPreviewSwatch();
          onDraftChange();
        });
      }

      const bindLabel = (sel, key, fn) => {
        const el = contentEl.querySelector(sel);
        if (!el) return;
        const ev = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input";
        el.addEventListener(ev, () => {
          fn(el);
          onDraftChange();
        });
      };
      bindLabel("#gw-lp-lbl-enabled", "enabled", (el) => (draft.labeling.enabled = el.checked));
      bindLabel("#gw-lp-lbl-field", "field", (el) => (draft.labeling.field = el.value));
      bindLabel("#gw-lp-lbl-font", "font", (el) => (draft.labeling.font = el.value));
      bindLabel("#gw-lp-lbl-size", "size", (el) => (draft.labeling.size = clampNum(el.value, 9, 28, draft.labeling.size)));
      bindLabel("#gw-lp-lbl-halow", "haloWidth", (el) => (draft.labeling.haloWidth = clampNum(el.value, 0, 5, draft.labeling.haloWidth)));
      bindLabel("#gw-lp-lbl-place", "placement", (el) => (draft.labeling.placement = el.value));
      bindLabel("#gw-lp-lbl-minz", "minZoom", (el) => (draft.labeling.minZoom = clampNum(el.value, 0, 22, draft.labeling.minZoom)));
      bindLabel("#gw-lp-lbl-maxz", "maxZoom", (el) => (draft.labeling.maxZoom = clampNum(el.value, 0, 22, draft.labeling.maxZoom)));
      bindLabel("#gw-lp-lbl-prefix", "prefix", (el) => (draft.labeling.prefix = el.value.slice(0, 32)));
      bindLabel("#gw-lp-lbl-suffix", "suffix", (el) => (draft.labeling.suffix = el.value.slice(0, 32)));
      bindLabel("#gw-lp-lbl-prio", "priority", (el) => (draft.labeling.priority = Math.round(clampNum(el.value, 0, 10, draft.labeling.priority))));
      bindLabel("#gw-lp-lbl-rot", "rotation", (el) => (draft.labeling.rotation = clampNum(el.value, -180, 180, draft.labeling.rotation)));
      bindLabel("#gw-lp-lbl-ox", "offsetX", (el) => (draft.labeling.offsetX = clampNum(el.value, -64, 64, draft.labeling.offsetX)));
      bindLabel("#gw-lp-lbl-oy", "offsetY", (el) => (draft.labeling.offsetY = clampNum(el.value, -64, 64, draft.labeling.offsetY)));
      bindLabel("#gw-lp-lbl-expr", "expression", (el) => (draft.labeling.expression = el.value.slice(0, 200)));

      const lblColor = contentEl.querySelector("#gw-lp-lbl-color");
      const lblColorHex = contentEl.querySelector("#gw-lp-lbl-color-hex");
      if (lblColor && lblColorHex) {
        lblColor.addEventListener("input", () => {
          draft.labeling.color = safeHex(lblColor.value, draft.labeling.color);
          lblColorHex.value = draft.labeling.color;
          onDraftChange();
        });
        lblColorHex.addEventListener("input", () => {
          if (/^#[0-9a-f]{6}$/i.test(lblColorHex.value.trim())) {
            draft.labeling.color = lblColorHex.value.trim().toLowerCase();
            lblColor.value = draft.labeling.color;
            onDraftChange();
          }
        });
      }
      const lblHalo = contentEl.querySelector("#gw-lp-lbl-halo");
      const lblHaloHex = contentEl.querySelector("#gw-lp-lbl-halo-hex");
      if (lblHalo && lblHaloHex) {
        lblHalo.addEventListener("input", () => {
          draft.labeling.halo = safeHex(lblHalo.value, draft.labeling.halo);
          lblHaloHex.value = draft.labeling.halo;
          onDraftChange();
        });
        lblHaloHex.addEventListener("input", () => {
          if (/^#[0-9a-f]{6}$/i.test(lblHaloHex.value.trim())) {
            draft.labeling.halo = lblHaloHex.value.trim().toLowerCase();
            lblHalo.value = draft.labeling.halo;
            onDraftChange();
          }
        });
      }

      const fieldFilterEl = contentEl.querySelector("#gw-lp-field-filter");
      if (fieldFilterEl) {
        fieldFilterEl.addEventListener("input", () => {
          const pos = fieldFilterEl.selectionStart ?? fieldFilterEl.value.length;
          fieldQuery = fieldFilterEl.value;
          renderBody();
          const nextInput = contentEl.querySelector("#gw-lp-field-filter");
          if (nextInput) {
            nextInput.focus({ preventScroll: true });
            nextInput.setSelectionRange?.(pos, pos);
          }
        });
      }
    }

    function renderBody() {
      contentEl.classList.toggle("is-fields-layout", activeTab === "fields");
      let html = "";
      if (activeTab === "information") html = renderInformationTab();
      else if (activeTab === "source") html = renderSourceTab();
      else if (activeTab === "symbology") html = renderSymbologyTab();
      else if (activeTab === "labeling") html = renderLabelingTab();
      else html = renderFieldsOrBandsTab();
      contentEl.innerHTML = html;
      wireTabEvents();
      window.GWUI?.bind?.(contentEl);
      syncFooterAndHeader();
    }

    async function loadMetadata(force = false) {
      if (activeAbort) activeAbort.abort();
      const ctrl = new AbortController();
      activeAbort = ctrl;
      const targetId = currentLayer.id;
      metaState = {
        loading: Boolean(!currentLayer.missing && (currentLayer.sourcePath || currentLayer.sourceDescriptor)),
        error: "",
        data: metaState.data && !force ? metaState.data : null,
        nativeFields: [],
        relFields: [],
      };
      renderBody();
      if (!metaState.loading) return;
      try {
        const [data, nativeFields, relFields] = await Promise.all([
          fetchDeepMetadata(currentLayer, { force, signal: ctrl.signal }),
          fetchNativeStyleFields(currentLayer, ctrl.signal),
          !currentLayer.missing && window.GWTableRelations?.getLayerFields
            ? Promise.resolve(window.GWTableRelations.getLayerFields(currentLayer)).catch(() => [])
            : Promise.resolve([]),
        ]);
        if (ctrl.signal.aborted || activeModal?.shell !== shell || currentLayer.id !== targetId) return;
        metaState = { loading: false, error: "", data, nativeFields, relFields: Array.isArray(relFields) ? relFields : [] };
      } catch (err) {
        if (err?.name === "AbortError" || ctrl.signal.aborted) return;
        window.GWDiagnostics?.emit?.("web.ui", "WARN", "LAYER_PROPERTIES_INSPECT_FAILED", String(err?.message || err));
        metaState = { loading: false, error: String(err?.message || "源元数据读取失败"), data: null, nativeFields: [], relFields: [] };
      }
      if (activeModal?.shell === shell && currentLayer.id === targetId) {
        renderNav();
        renderBody();
      }
    }

    async function applyDraft({ closeAfter = false } = {}) {
      if (!isDirty()) {
        if (closeAfter) closeModal();
        return true;
      }
      if (window.GWDocuments?.activeId !== openedDocId || !s()?.layers?.includes(currentLayer)) {
        g()?.toast?.("地图文档或目标图层已变化，未保存更改", true);
        return false;
      }
      const nextName = draft.name.trim();
      if (!nextName) {
        activeTab = "symbology";
        renderNav();
        renderBody();
        contentEl.querySelector("#gw-lp-name")?.focus?.();
        g()?.toast?.("图层名称不能为空", true);
        return false;
      }

      let nextScaleRange = null;
      if (currentLayer.kind !== "table" && draft.scaleMode === "range") {
        const near = Number(draft.scaleNear);
        const far = Number(draft.scaleFar);
        if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= 0 || near > far) {
          activeTab = "symbology";
          renderNav();
          renderBody();
          g()?.toast?.("可见比例尺范围无效：请确保正整数分母且最近比例尺分母 ≤ 最远比例尺分母", true);
          return false;
        }
        nextScaleRange = { mode: "range", near, far };
      }

      let normalizedLabel = null;
      const labelBefore = snapshotSignature(normalizeLabelDraft(currentLayer));
      const labelAfter = snapshotSignature(draft.labeling);
      const labelChanged = labelBefore !== labelAfter;
      if (!["raster", "table"].includes(currentLayer.kind) && (labelChanged || draft.labeling.enabled)) {
        if (window.GWLabels07?.normalize) {
          try {
            normalizedLabel = window.GWLabels07.normalize(draft.labeling);
          } catch (err) {
            activeTab = "labeling";
            renderNav();
            renderBody();
            g()?.toast?.(err.message || "标注设置无效", true);
            return false;
          }
        } else {
          normalizedLabel = { ...draft.labeling };
        }
      }

      const renderer = s()?.geo?.get?.(currentLayer.id);
      const needsNativeLabelSync = Boolean(
        currentLayer.nativeMvt &&
        renderer &&
        window.GWStyle07?.enableNative &&
        (draft.resetSingleSymbol || ((draft.labeling.enabled || currentLayer.labeling?.enabled) && labelChanged))
      );

      try {
        if (needsNativeLabelSync && normalizedLabel) {
          await window.GWStyle07.enableNative(
            currentLayer,
            renderer,
            draft.resetSingleSymbol ? null : currentLayer.advanced,
            draft.resetSingleSymbol ? null : currentLayer.categorized,
            normalizedLabel
          );
        }
      } catch (err) {
        g()?.toast?.(err.message || "原生 MVT 标注同步失败", true);
        return false;
      }

      currentLayer.name = nextName;
      if (currentLayer.kind !== "table") {
        if (Boolean(currentLayer.visible) !== draft.visible) {
          g()?.setLayersVisible?.([currentLayer], draft.visible);
        }
        currentLayer.scaleRange = nextScaleRange;
        currentLayer.opacity = draft.opacity;

        if (currentLayer.kind === "raster") {
          renderer?.setStyle?.({ opacity: currentLayer.opacity });
        } else {
          currentLayer.weight = draft.weight;
          currentLayer.radius = draft.radius;
          if (draft.resetSingleSymbol) {
            delete currentLayer.categorized;
            if (currentLayer.advanced && currentLayer.advanced.mode !== "single") {
              currentLayer.advanced = { mode: "single" };
            }
          }
          if (!currentLayer.categorized && !(currentLayer.advanced?.mode && currentLayer.advanced.mode !== "single")) {
            currentLayer.color = draft.color;
          }
          if (window.GWDecor07?.normalize && draft.dash !== (currentLayer.decoration?.dash || "solid")) {
            try {
              currentLayer.decoration = window.GWDecor07.normalize({ ...(currentLayer.decoration || {}), dash: draft.dash }, currentLayer.kind);
            } catch (_) {}
          }
          if (currentLayer.nativeMvt) {
            renderer?.setStyle?.({
              color: currentLayer.color,
              fillColor: currentLayer.color,
              fillOpacity: currentLayer.opacity,
              opacity: Math.min(1, Math.max(0.2, currentLayer.opacity + 0.35)),
              weight: currentLayer.weight,
              radius: currentLayer.radius,
            });
            if (currentLayer.decoration) window.GWDecor07?.apply?.(currentLayer, renderer);
          } else if (renderer) {
            renderer.eachLayer?.((n) =>
              n.setStyle?.({
                color: currentLayer.color,
                fillColor: currentLayer.color,
                fillOpacity: currentLayer.opacity,
                weight: currentLayer.weight,
                radius: currentLayer.radius,
              })
            );
            if (currentLayer.categorized) window.GWSymbology?.apply?.(currentLayer, renderer);
            else if (currentLayer.advanced) window.GWStyle07?.apply?.(currentLayer, renderer);
            if (currentLayer.decoration) window.GWDecor07?.apply?.(currentLayer, renderer);
          }
        }
        if (normalizedLabel) {
          currentLayer.labeling = normalizedLabel;
          window.GWLabels07?.schedule?.();
        }
        g()?.syncScaleVisibility?.();
      }

      draft = buildDraft(currentLayer);
      baselineSig = snapshotSignature(draft);
      window.GWProject?.noteEdit?.();
      g()?.refresh?.();
      populateLayerSelector();
      renderBody();
      g()?.toast?.("已应用图层属性：" + currentLayer.name);
      if (closeAfter) closeModal();
      return true;
    }

    layerSelEl.addEventListener("change", () => {
      const target = (s()?.layers || []).find((l) => l.id === layerSelEl.value);
      if (!target || target === currentLayer) return;
      currentLayer = target;
      draft = buildDraft(currentLayer);
      baselineSig = snapshotSignature(draft);
      metaState = { loading: false, error: "", data: null, nativeFields: [], relFields: [] };
      fieldQuery = "";
      wktExpanded = false;
      renderNav();
      loadMetadata(false);
    });

    shell.querySelector("[data-lp-close]").onclick = closeModal;
    shell.querySelector('[data-lp-action="cancel"]').onclick = closeModal;
    shell.querySelector('[data-lp-action="apply"]').onclick = () => applyDraft({ closeAfter: false });
    shell.querySelector('[data-lp-action="ok"]').onclick = () => applyDraft({ closeAfter: true });
    shell.addEventListener("pointerdown", (e) => {
      if (e.target === shell) closeModal();
    });

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeModal();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    activeModal = { shell, onKeyDown };

    populateLayerSelector();
    renderNav();
    window.GWUI?.bind?.(shell);
    loadMetadata(false);
    return true;
  }

  window.GWLayerProperties = Object.freeze({
    open,
    close: closeModal,
    isOpen: () => Boolean(activeModal),
    clearCache: () => CACHE.clear(),
  });
})();
