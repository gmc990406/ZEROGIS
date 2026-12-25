/**
 * Vector Proximity Analysis dialogs for GeoWorkspaceStudio (分析 -> 邻近分析).
 * Covers all 7 concrete proximity operations across 5 Ribbon entries:
 *   g3-a1.item1 -> buffer              (缓冲区)
 *   g3-a1.item2 -> multi_ring_buffer   (多环缓冲区)
 *   g3-a1.item3 -> single_sided_buffer (单侧缓冲区)
 *   g3-a2       -> nearest             (近邻分析)
 *   g3-a3       -> distance_matrix     (距离矩阵)
 *   g3-a4       -> nearest_hub         (最近目标距离)
 *   g3-a5       -> shortest_line       (要素间最短连线)
 */
(() => {
 const CMD_TO_MODE = {
  "gis.ref-analysis.g3-a1.item1": "buffer",
  "gis.ref-analysis.g3-a1.item2": "multi_ring_buffer",
  "gis.ref-analysis.g3-a1.item3": "single_sided_buffer",
  "gis.ref-analysis.g3-a2": "nearest",
  "gis.ref-analysis.g3-a3": "distance_matrix",
  "gis.ref-analysis.g3-a4": "nearest_hub",
  "gis.ref-analysis.g3-a5": "shortest_line",
 };

 const MODE_META = {
  buffer: {
   cmdId: "gis.ref-analysis.g3-a1.item1",
   title: "缓冲区",
   subtitle: "按固定距离或字段表达式生成缓冲面，支持融合与样式控制",
   suffix: "_buffer",
   isBuffer: true,
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" stroke-dasharray="3 2.5"/><circle cx="12" cy="12" r="3"/></svg>',
  },
  multi_ring_buffer: {
   cmdId: "gis.ref-analysis.g3-a1.item2",
   title: "多环缓冲区",
   subtitle: "按等间距生成多环缓冲面，保留原属性、环编号和距离",
   suffix: "_multiring",
   isBuffer: true,
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2.5"/></svg>',
  },
  single_sided_buffer: {
   cmdId: "gis.ref-analysis.g3-a1.item3",
   title: "单侧缓冲区",
   subtitle: "沿线的绘制方向，在左侧或右侧生成单侧缓冲面",
   suffix: "_single_side",
   isBuffer: true,
   inputLabel: "输入线图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L19 5"/><path d="M5 19L12 19L19 12L19 5" stroke-dasharray="3 2"/></svg>',
  },
  nearest: {
   cmdId: "gis.ref-analysis.g3-a2",
   title: "近邻分析",
   subtitle: "为输入要素查找最近要素，保留输入几何并连接近邻属性",
   suffix: "_nearest",
   isPair: true,
   targetLabel: "近邻图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="7" r="2.5"/><path d="M8 15.5L16 8.5" stroke-dasharray="3 2"/></svg>',
  },
  distance_matrix: {
   cmdId: "gis.ref-analysis.g3-a3",
   title: "距离矩阵",
   subtitle: "计算两组单点要素之间的线性、标准或汇总距离矩阵",
   suffix: "_dist_matrix",
   isPair: true,
   targetLabel: "目标点图层",
   inputLabel: "输入点图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>',
  },
  nearest_hub: {
   cmdId: "gis.ref-analysis.g3-a4",
   title: "最近目标距离",
   subtitle: "按包围盒中心查找最近目标，输出中心点与 HubName / HubDist",
   suffix: "_nearest_hub",
   isPair: true,
   targetLabel: "目标图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/></svg>',
  },
  shortest_line: {
   cmdId: "gis.ref-analysis.g3-a5",
   title: "要素间最短连线",
   subtitle: "为输入要素与最近目标生成最短连线，保留双方属性并记录长度",
   suffix: "_shortest_line",
   isPair: true,
   targetLabel: "目标图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="6" r="2.5"/><path d="M7 16.5L17 7.5"/></svg>',
  },
 };

 const OUTPUT_FORMAT_GROUPS = [
  { group: "常用矢量格式", items: [
   { ext: ".gpkg", label: "GeoPackage (.gpkg) · 推荐" },
   { ext: ".gdb", label: "File Geodatabase (.gdb) · OpenFileGDB" },
   { ext: ".shp", label: "ESRI Shapefile (.shp)" },
   { ext: ".geojson", label: "GeoJSON (.geojson)" },
   { ext: ".fgb", label: "FlatGeobuf (.fgb) · 高速流式" },
  ]},
  { group: "数据库与行业交换格式", items: [
   { ext: ".sqlite", label: "SQLite / SpatiaLite (.sqlite)" },
   { ext: ".kml", label: "Keyhole Markup Language (.kml)" },
   { ext: ".gml", label: "Geography Markup Language (.gml)" },
   { ext: ".tab", label: "MapInfo TAB (.tab)" },
   { ext: ".dxf", label: "AutoCAD DXF (.dxf)" },
  ]},
  { group: "属性表与办公格式", items: [
   { ext: ".csv", label: "CSV 表格 (.csv · 含 WKT 几何)" },
   { ext: ".xlsx", label: "Excel 工作簿 (.xlsx)" },
  ]},
 ];
 const ALL_OUTPUT_EXTS = new Set(OUTPUT_FORMAT_GROUPS.flatMap(g => g.items.map(i => i.ext)));
 const NON_MAP_EXTS = new Set([".csv", ".xlsx", ".dxf"]);

 const g = () => window.GeoWorkspace;
 const api = (url, opts) => window.GWSystem.api(url, opts);
 const toast = (msg, err) => g()?.toast?.(msg, !!err);

 function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
   "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
 }

 function getVectorLayers() {
  const layers = g()?.state?.layers || [];
  return layers.filter(l => l && !l.missing && l.kind !== "raster" && l.sourcePath);
 }

 function getSelectedFids(layer) {
  if (!layer) return [];
  const raw = window.GWAttributeTable?.getSelected?.(layer);
  if (raw instanceof Set) return Array.from(raw);
  if (Array.isArray(raw)) return raw.slice();
  const sysSel = window.GWSystem?.selected;
  if (sysSel instanceof Map) {
   const entry = sysSel.get(layer.id);
   if (entry instanceof Set) return Array.from(entry);
   if (Array.isArray(entry)) return entry.slice();
  }
  return [];
 }

 function suggestOutputPath(layer, suffix, ext = ".gpkg") {
  if (!layer?.sourcePath) return "";
  const src = String(layer.sourcePath);
  const sepIdx = Math.max(src.lastIndexOf("\\"), src.lastIndexOf("/"));
  const dir = sepIdx >= 0 ? src.slice(0, sepIdx) : "";
  const rawName = (layer.sourceLayer || layer.name || "proximity").replace(/[\\/:*?"<>|]/g, "_");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(8, 14);
  const base = `${rawName}${suffix}_${stamp}${ext}`;
  return dir ? `${dir}\\${base}` : base;
 }

 function replacePathExt(pathStr, newExt) {
  const s = String(pathStr || "").trim();
  if (!s) return s;
  const re = /\.(gpkg|gdb|shp|geojson|json|fgb|sqlite|kml|gml|tab|dxf|csv|xlsx)$/i;
  if (re.test(s)) return s.replace(re, newExt);
  return s + newExt;
 }

 function currentExt(pathStr) {
  const m = String(pathStr || "").trim().match(/(\.[a-z0-9]+)$/i);
  const raw = m ? m[1].toLowerCase() : ".gpkg";
  if (raw === ".json") return ".geojson";
  return ALL_OUTPUT_EXTS.has(raw) ? raw : ".gpkg";
 }

 async function fetchLayerMeta(layer) {
  if (!layer?.sourcePath) return null;
  return await api("/api/analysis/extract/layer-meta", {
   method: "POST",
   data: { path: layer.sourcePath, layer: layer.sourceLayer || null },
  });
 }

 async function pickSavePath(defaultPath, title) {
  const raw = String(defaultPath || "").trim();
  const sep = Math.max(raw.lastIndexOf("\\"), raw.lastIndexOf("/"));
  const initialPath = sep > 0 ? raw.slice(0, sep) : "";
  const baseName = raw ? raw.split(/[\\/]/).pop() : "proximity.gpkg";
  const dot = baseName.lastIndexOf(".");
  const defaultExt = dot > 0 ? baseName.slice(dot).toLowerCase() : ".gpkg";
  const defaultStem = dot > 0 ? baseName.slice(0, dot) : baseName;
  const formats = [
   { ext: ".gpkg", label: "GeoPackage (*.gpkg) · 推荐" },
   { ext: ".shp", label: "Shapefile (*.shp)" },
   { ext: ".geojson", label: "GeoJSON (*.geojson)" },
   { ext: ".fgb", label: "FlatGeobuf (*.fgb)" },
   { ext: ".sqlite", label: "SQLite / SpatiaLite (*.sqlite)" },
   { ext: ".kml", label: "KML (*.kml)" },
   { ext: ".gml", label: "GML (*.gml)" },
   { ext: ".tab", label: "MapInfo TAB (*.tab)" },
   { ext: ".dxf", label: "CAD DXF (*.dxf)" },
   { ext: ".csv", label: "CSV 表格 (*.csv)" },
   { ext: ".xlsx", label: "Excel 工作簿 (*.xlsx)" },
  ];
  try {
   if (typeof window.GWPathPicker?.pickSave === "function") {
    const picked = await window.GWPathPicker.pickSave({
     title: title || "选择输出文件",
     defaultName: defaultStem || "proximity",
     defaultExt,
     formats,
     initialPath,
     workspaceOnly: false,
    });
    return typeof picked === "string" && picked ? picked : (picked?.path || null);
   }
   return null;
  } catch (err) {
   window.GWDiagnostics?.emit?.("web.ui", "WARNING", "PROXIMITY_PICK_PATH_CANCEL", String(err?.message || err));
   return null;
  }
 }

 let activeBackdrop = null;

 function closeActiveDialog() {
  if (!activeBackdrop) return;
  const node = activeBackdrop;
  activeBackdrop = null;
  node.remove();
  window.GWInteraction?.dialogClosed?.();
  document.dispatchEvent(new CustomEvent("gw:dialog-closed"));
 }

 function openDialog(mode) {
  const meta = MODE_META[mode];
  if (!meta) return;
  const layers = getVectorLayers();
  if (!layers.length) {
   toast("当前地图没有可用的本地矢量图层，请先加载矢量数据后再执行邻近分析", true);
   return;
  }

  window.GWAnalysisExtract?.close?.();
  window.GWAnalysisOverlay?.close?.();
  closeActiveDialog();
  window.GWInteraction?.dialogOpened?.(meta.cmdId);

  const curActiveId = g()?.state?.layer?.id || g()?.state?.activeId;
  const activeLayer = layers.find(l => l.id === curActiveId) || layers.find(l => Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers[0];
  const defaultTarget = layers.find(l => l.id !== activeLayer.id && Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers.find(l => l.id !== activeLayer.id) || activeLayer;

  const state = {
   mode,
   inputLayerId: activeLayer.id,
   selectedOnly: false,
   inputMeta: null,
   // target (pair modes)
   targetLayerId: defaultTarget.id,
   targetSelectedOnly: false,
   targetMeta: null,
   // buffer params
   distanceMode: "fixed",
   distance: "10",
   distanceExpression: "",
   distFieldQuery: "",
   dissolve: false,
   separateDisjoint: false,
   segments: mode === "single_sided_buffer" ? "8" : "5",
   endCapStyle: "round",
   joinStyle: "round",
   miterLimit: "2",
   // multi_ring_buffer
   ringsMode: "fixed",
   rings: "3",
   ringsExpression: "",
   ringsFieldQuery: "",
   // single_sided_buffer
   side: "left",
   // nearest
   neighbors: "1",
   maxDistance: "",
   discardNonMatching: false,
   fieldsToCopy: new Set(),
   copyFieldQuery: "",
   unmatchedPath: "",
   // distance_matrix
   inputField: "",
   targetField: "",
   matrixType: "linear",
   nearestScope: "all",
   nearestPoints: "1",
   // nearest_hub
   hubField: "",
   unit: "meters",
   // shortest_line
   method: "nearest_point",
   // output
   outputMode: "file",
   outputPath: suggestOutputPath(activeLayer, meta.suffix, ".gpkg"),
   overwrite: false,
   addToMap: true,
   // runtime
   running: false,
   taskId: null,
   pollTimer: null,
  };

  const backdrop = document.createElement("div");
  backdrop.className = "gw-backdrop";
  backdrop.innerHTML = `
   <div class="gw-dialog gw-extract-dialog" role="dialog" aria-modal="true" aria-label="${esc(meta.title)}">
    <div class="gw-dialog-head">
     <div class="gw-extract-head-left">
      <div class="gw-extract-head-icon" aria-hidden="true">${meta.icon}</div>
      <div class="gw-extract-head-copy">
       <div class="gw-mini-label">PROXIMITY ANALYSIS · 邻近分析</div>
       <h3>${esc(meta.title)}</h3>
       <div class="gw-extract-subtitle">${esc(meta.subtitle)}</div>
      </div>
     </div>
     <button type="button" class="gw-x" data-act="close" data-gw-tip-desc="关闭">✕</button>
    </div>
    <div class="gw-dialog-body gw-extract-body" data-slot="body"></div>
    <div class="gw-dialog-foot gw-extract-foot">
     <label class="gw-extract-check">
      <input type="checkbox" data-bind="addToMap" checked />
      <span>完成后自动加载到地图</span>
     </label>
     <div class="gw-extract-foot-actions">
      <button type="button" class="gw-btn" data-act="cancel-btn">关闭</button>
      <button type="button" class="gw-btn gw-primary" data-act="run">开始分析</button>
     </div>
    </div>
   </div>`;

  document.body.appendChild(backdrop);
  activeBackdrop = backdrop;
  window.GWUI?.bind?.(backdrop);

  const bodyEl = backdrop.querySelector('[data-slot="body"]');
  const runBtn = backdrop.querySelector('[data-act="run"]');
  const cancelBtn = backdrop.querySelector('[data-act="cancel-btn"]');
  const closeBtn = backdrop.querySelector('[data-act="close"]');
  const addToMapCb = backdrop.querySelector('[data-bind="addToMap"]');
  addToMapCb.addEventListener("change", () => { state.addToMap = addToMapCb.checked; });

  const layerById = id => layers.find(l => l.id === id) || layers[0];

  function layerOptionsHtml(selectedId) {
   return layers.map(l => {
    const selCount = getSelectedFids(l).length;
    const tag = selCount > 0 ? `（已选 ${selCount}）` : "";
    return `<option value="${esc(l.id)}" ${l.id === selectedId ? "selected" : ""}>${esc(l.name)}${esc(tag)}</option>`;
   }).join("");
  }

  function fieldOptionsHtml(fields, selectedName, placeholder = "请选择字段") {
   const opts = [`<option value="">${esc(placeholder)}</option>`];
   fields.forEach(f => {
    const typ = f.typeName || f.type || "";
    opts.push(`<option value="${esc(f.name)}" ${f.name === selectedName ? "selected" : ""}>${esc(f.name)}${typ ? ` [${esc(typ)}]` : ""}</option>`);
   });
   return opts.join("");
  }

  function filterFields(fields, query) {
   const q = String(query || "").trim().toLowerCase();
   if (!q) return fields;
   return fields.filter(f => {
    const name = String(f.name || "").toLowerCase();
    const typ = String(f.typeName || f.type || "").toLowerCase();
    return name.includes(q) || typ.includes(q);
   });
  }

  function renderInsertFieldRows(fields, query, key) {
   const list = filterFields(fields, query);
   if (!list.length) {
    return `<div class="gw-extract-uv-empty">未找到匹配“${esc(String(query || "").trim())}”的字段</div>`;
   }
   return list.map(f => {
    const typeText = f.typeName || f.type || "";
    return `<button type="button" class="gw-field-list-row" data-insert-key="${esc(key)}" data-insert-val="${esc(`"${f.name}"`)}">
     <span class="gw-extract-uv-dot" aria-hidden="true"></span>
     <span class="gw-field-list-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</span>
     ${typeText ? `<span class="gw-field-list-type">${esc(typeText)}</span>` : ""}
    </button>`;
   }).join("");
  }

  function renderInsertFieldList(fields, query, key) {
   if (!fields.length) {
    return `<div class="gw-field-list-panel"><div class="gw-extract-uv-empty">暂无可用字段</div></div>`;
   }
   return `<div class="gw-field-list-panel" data-prox-ins-panel="${esc(key)}">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-prox-ins-search="${esc(key)}" value="${esc(query)}" placeholder="搜索字段，点击插入表达式…（共 ${fields.length} 个）" />
    </div>
    <div class="gw-field-list-body is-compact" data-prox-ins-rows="${esc(key)}">
     ${renderInsertFieldRows(fields, query, key)}
    </div>
   </div>`;
  }

  function renderChecklistRows(fields, selectedSet, query) {
   const list = filterFields(fields, query);
   if (!list.length) {
    return `<div class="gw-extract-uv-empty">未找到匹配“${esc(String(query || "").trim())}”的字段</div>`;
   }
   return list.map(f => {
    const checked = selectedSet.has(f.name);
    const typeText = f.typeName || f.type || "";
    return `<label class="gw-field-list-row ${checked ? "is-checked" : ""}">
     <input type="checkbox" data-copy-cb="1" data-field-name="${esc(f.name)}" ${checked ? "checked" : ""} />
     <span class="gw-field-list-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</span>
     ${typeText ? `<span class="gw-field-list-type">${esc(typeText)}</span>` : ""}
    </label>`;
   }).join("");
  }

  function renderCopyFieldChecklist(fields, selectedSet, query) {
   if (!fields.length) {
    return `<div class="gw-field-list-panel"><div class="gw-extract-uv-empty">近邻图层无可用字段</div></div>`;
   }
   return `<div class="gw-field-list-panel">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-copy-search="1" value="${esc(query)}" placeholder="搜索字段名或类型…（共 ${fields.length} 个）" />
     <div class="gw-field-list-actions">
      <button type="button" class="gw-field-list-btn" data-copy-all="1">全选</button>
      <button type="button" class="gw-field-list-btn" data-copy-clear="1">清空</button>
     </div>
    </div>
    <div class="gw-field-list-body" data-copy-rows="1">
     ${renderChecklistRows(fields, selectedSet, query)}
    </div>
   </div>`;
  }

  function insertIntoInput(selector, text, stateKey) {
   const el = bodyEl.querySelector(selector);
   if (!el) return;
   const start = el.selectionStart ?? el.value.length;
   const end = el.selectionEnd ?? el.value.length;
   const before = el.value.slice(0, start);
   const after = el.value.slice(end);
   const padL = before && !/\s$/.test(before) ? " " : "";
   const padR = after && !/^\s/.test(after) ? " " : "";
   el.value = before + padL + text + padR + after;
   const pos = (before + padL + text + padR).length;
   el.focus();
   el.setSelectionRange(pos, pos);
   state[stateKey] = el.value;
  }

  function renderBody() {
   const inLayer = layerById(state.inputLayerId);
   const inSelCount = getSelectedFids(inLayer).length;
   const inFields = state.inputMeta?.fields || [];
   const inCrs = state.inputMeta?.crs;
   const unitLabel = inCrs?.unit || "图层单位";
   const tgtFields = state.targetMeta?.fields || [];

   if (state.mode === "distance_matrix") {
    if (inFields.length && !inFields.some(f => f.name === state.inputField)) state.inputField = inFields[0].name;
    if (tgtFields.length && !tgtFields.some(f => f.name === state.targetField)) state.targetField = tgtFields[0].name;
   }
   if (state.mode === "nearest_hub") {
    if (tgtFields.length && !tgtFields.some(f => f.name === state.hubField)) state.hubField = tgtFields[0].name;
   }

   const geoWarn = inCrs?.isGeographic
    ? `<div class="gw-extract-warn">提示：输入图层当前为地理坐标系（${esc(inCrs.name)}），距离单位为“度”而非“米”，如需按米计算建议先投影为平面坐标系。</div>`
    : "";

   let modeHtml = "";

   if (state.mode === "buffer") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">缓冲参数</span>
       <span class="gw-extract-badge">单位：${esc(unitLabel)}</span>
      </div>
      <div class="gw-extract-seg" role="group" aria-label="距离设置">
       <button type="button" class="${state.distanceMode === "fixed" ? "is-active" : ""}" data-dmode="fixed">固定距离</button>
       <button type="button" class="${state.distanceMode === "expression" ? "is-active" : ""}" data-dmode="expression">按字段或表达式</button>
      </div>
      ${state.distanceMode === "fixed" ? `
       <label class="gw-field">
        <span>缓冲距离（${esc(unitLabel)}，面图层支持负值内缩）</span>
        <input type="number" step="any" data-bind="distance" value="${esc(state.distance)}" />
       </label>` : `
       <label class="gw-field">
        <span>缓冲距离表达式（单位：${esc(unitLabel)}）</span>
        <input type="text" data-bind="distanceExpression" value="${esc(state.distanceExpression)}" placeholder='例如："radius" 或 "width" * 2' />
       </label>
       <div class="gw-field">
        <span>字段列表（点击插入）</span>
        ${renderInsertFieldList(inFields, state.distFieldQuery, "dist")}
       </div>`}
      <div class="gw-field">
       <span>结果组织</span>
       <div class="gw-extract-seg" role="group" aria-label="结果组织">
        <button type="button" class="${!state.dissolve ? "is-active" : ""}" data-diss="0">分别保留各要素结果</button>
        <button type="button" class="${state.dissolve ? "is-active" : ""}" data-diss="1">融合全部缓冲区</button>
       </div>
      </div>
      ${state.dissolve ? `
       <label class="gw-extract-check">
        <input type="checkbox" data-bind="separateDisjoint" ${state.separateDisjoint ? "checked" : ""} />
        <span>不相连部分分别输出为独立要素</span>
       </label>` : ""}
      <details class="gw-extract-details">
       <summary>高级几何样式（圆弧分段、端点与连接样式）</summary>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>圆弧分段数（每 1/4 圆）</span>
         <input type="number" min="1" max="1000" step="1" data-bind="segments" value="${esc(state.segments)}" />
        </label>
        <label class="gw-field">
         <span>端点样式（线要素）</span>
         <select data-bind="endCapStyle">
          <option value="round" ${state.endCapStyle === "round" ? "selected" : ""}>圆形 (Round)</option>
          <option value="flat" ${state.endCapStyle === "flat" ? "selected" : ""}>平头 (Flat)</option>
          <option value="square" ${state.endCapStyle === "square" ? "selected" : ""}>方形 (Square)</option>
         </select>
        </label>
       </div>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>连接样式</span>
         <select data-bind="joinStyle">
          <option value="round" ${state.joinStyle === "round" ? "selected" : ""}>圆角 (Round)</option>
          <option value="mitre" ${state.joinStyle === "mitre" ? "selected" : ""}>尖角 (Miter)</option>
          <option value="bevel" ${state.joinStyle === "bevel" ? "selected" : ""}>斜角 (Bevel)</option>
         </select>
        </label>
        <label class="gw-field">
         <span>尖角限制（尖角样式有效）</span>
         <input type="number" min="1" step="any" data-bind="miterLimit" value="${esc(state.miterLimit)}" ${state.joinStyle !== "mitre" ? "disabled" : ""} />
        </label>
       </div>
      </details>
      ${geoWarn}
     </div>`;
   } else if (state.mode === "multi_ring_buffer") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">多环参数</span>
       <span class="gw-extract-badge">单位：${esc(unitLabel)}</span>
      </div>
      <div class="gw-field">
       <span>环数设置</span>
       <div class="gw-extract-seg is-compact" role="group" aria-label="环数设置">
        <button type="button" class="${state.ringsMode === "fixed" ? "is-active" : ""}" data-rmode="fixed">固定值</button>
        <button type="button" class="${state.ringsMode === "expression" ? "is-active" : ""}" data-rmode="expression">按字段或表达式</button>
       </div>
      </div>
      ${state.ringsMode === "fixed" ? `
       <label class="gw-field">
        <span>环数（非负整数）</span>
        <input type="number" min="0" max="500" step="1" data-bind="rings" value="${esc(state.rings)}" />
       </label>` : `
       <label class="gw-field">
        <span>环数表达式</span>
        <input type="text" data-bind="ringsExpression" value="${esc(state.ringsExpression)}" placeholder='例如："ring_cnt"' />
       </label>
       <div class="gw-field">
        <span>字段列表（点击插入）</span>
        ${renderInsertFieldList(inFields, state.ringsFieldQuery, "rings")}
       </div>`}
      <div class="gw-field">
       <span>环宽设置</span>
       <div class="gw-extract-seg is-compact" role="group" aria-label="环宽设置">
        <button type="button" class="${state.distanceMode === "fixed" ? "is-active" : ""}" data-dmode="fixed">固定值</button>
        <button type="button" class="${state.distanceMode === "expression" ? "is-active" : ""}" data-dmode="expression">按字段或表达式</button>
       </div>
      </div>
      ${state.distanceMode === "fixed" ? `
       <label class="gw-field">
        <span>每环宽度（${esc(unitLabel)}，正值外扩 / 负值面对内分环）</span>
        <input type="number" step="any" data-bind="distance" value="${esc(state.distance)}" />
       </label>` : `
       <label class="gw-field">
        <span>环宽表达式（单位：${esc(unitLabel)}）</span>
        <input type="text" data-bind="distanceExpression" value="${esc(state.distanceExpression)}" placeholder='例如："step_m"' />
       </label>
       <div class="gw-field">
        <span>字段列表（点击插入）</span>
        ${renderInsertFieldList(inFields, state.distFieldQuery, "dist")}
       </div>`}
      <div class="gw-extract-info">输出保留原属性并追加 <code>ringId</code>（环编号）与 <code>distance</code>（累计距离）；负环宽对面向内分环并输出剩余核心。</div>
      ${geoWarn}
     </div>`;
   } else if (state.mode === "single_sided_buffer") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">单侧缓冲参数</span>
       <span class="gw-extract-badge">仅线图层 · 单位：${esc(unitLabel)}</span>
      </div>
      <div class="gw-extract-seg" role="group" aria-label="距离设置">
       <button type="button" class="${state.distanceMode === "fixed" ? "is-active" : ""}" data-dmode="fixed">固定距离</button>
       <button type="button" class="${state.distanceMode === "expression" ? "is-active" : ""}" data-dmode="expression">按字段或表达式</button>
      </div>
      ${state.distanceMode === "fixed" ? `
       <label class="gw-field">
        <span>缓冲距离（${esc(unitLabel)}，负距离反转所选侧）</span>
        <input type="number" step="any" data-bind="distance" value="${esc(state.distance)}" />
       </label>` : `
       <label class="gw-field">
        <span>缓冲距离表达式（单位：${esc(unitLabel)}）</span>
        <input type="text" data-bind="distanceExpression" value="${esc(state.distanceExpression)}" placeholder='例如："width_m"' />
       </label>
       <div class="gw-field">
        <span>字段列表（点击插入）</span>
        ${renderInsertFieldList(inFields, state.distFieldQuery, "dist")}
       </div>`}
      <div class="gw-field">
       <span>缓冲侧（以线的绘制方向为基准）</span>
       <div class="gw-extract-seg" role="group" aria-label="缓冲侧">
        <button type="button" class="${state.side === "left" ? "is-active" : ""}" data-side="left">左侧（沿线方向）</button>
        <button type="button" class="${state.side === "right" ? "is-active" : ""}" data-side="right">右侧（沿线方向）</button>
       </div>
      </div>
      <details class="gw-extract-details">
       <summary>高级几何样式（圆弧分段与连接样式）</summary>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>圆弧分段数</span>
         <input type="number" min="1" max="1000" step="1" data-bind="segments" value="${esc(state.segments)}" />
        </label>
        <label class="gw-field">
         <span>连接样式</span>
         <select data-bind="joinStyle">
          <option value="round" ${state.joinStyle === "round" ? "selected" : ""}>圆角 (Round)</option>
          <option value="mitre" ${state.joinStyle === "mitre" ? "selected" : ""}>尖角 (Miter)</option>
          <option value="bevel" ${state.joinStyle === "bevel" ? "selected" : ""}>斜角 (Bevel)</option>
         </select>
        </label>
       </div>
       <label class="gw-field">
        <span>尖角限制（尖角样式有效）</span>
        <input type="number" min="1" step="any" data-bind="miterLimit" value="${esc(state.miterLimit)}" ${state.joinStyle !== "mitre" ? "disabled" : ""} />
       </label>
      </details>
      ${geoWarn}
     </div>`;
   } else if (meta.isPair) {
    const tgtLayer = layerById(state.targetLayerId);
    const tgtSelCount = getSelectedFids(tgtLayer).length;
    const diffCrsWarn = (state.inputMeta?.crs?.wkt && state.targetMeta?.crs?.wkt && state.inputMeta.crs.name !== state.targetMeta.crs.name)
     ? `<div class="gw-extract-warn">${esc(meta.targetLabel || "目标图层")}坐标系（${esc(state.targetMeta.crs.name)}）与输入图层不同，将自动重投影至输入图层坐标系计算。</div>` : "";
    const sameHubWarn = state.mode === "nearest_hub" && state.targetLayerId === state.inputLayerId
     ? `<div class="gw-extract-warn">最近目标距离的输入和目标不能是同一图层，请选择另一目标图层。</div>` : "";

    const targetGroupHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">${esc(meta.targetLabel || "目标图层")}</span>
       <div class="gw-extract-badges">
        ${state.targetMeta
         ? `<span class="gw-extract-badge">${Number(state.targetMeta.count ?? 0).toLocaleString()} 要素</span>`
         : `<span class="gw-extract-badge">正在读取...</span>`}
       </div>
      </div>
      <label class="gw-field">
       <select data-bind="targetLayerId">${layerOptionsHtml(state.targetLayerId)}</select>
      </label>
      <label class="gw-extract-check ${tgtSelCount === 0 ? "is-muted" : ""}">
       <input type="checkbox" data-bind="targetSelectedOnly" ${state.targetSelectedOnly ? "checked" : ""} ${tgtSelCount === 0 ? "disabled" : ""} />
       <span>仅使用该图层已选要素（当前已选 ${tgtSelCount} 个）</span>
      </label>
      ${sameHubWarn}
      ${diffCrsWarn}
     </div>`;

    let paramGroupHtml = "";
    if (state.mode === "nearest") {
     paramGroupHtml = `
      <div class="gw-extract-group">
       <div class="gw-extract-group-head">
        <span class="gw-extract-group-title">近邻参数</span>
        <span class="gw-extract-badge">单位：${esc(unitLabel)}</span>
       </div>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>近邻数量（每个输入要素）</span>
         <input type="number" min="1" step="1" data-bind="neighbors" value="${esc(state.neighbors)}" />
        </label>
        <label class="gw-field">
         <span>最大距离（${esc(unitLabel)}，留空不限制）</span>
         <input type="number" min="0" step="any" data-bind="maxDistance" value="${esc(state.maxDistance)}" placeholder="留空不限制距离" />
        </label>
       </div>
       <div class="gw-field">
        <span>未匹配处理</span>
        <div class="gw-extract-seg" role="group" aria-label="未匹配处理">
         <button type="button" class="${!state.discardNonMatching ? "is-active" : ""}" data-discard="0">主结果保留未匹配要素</button>
         <button type="button" class="${state.discardNonMatching ? "is-active" : ""}" data-discard="1">主结果排除未匹配要素</button>
        </div>
       </div>
       <div class="gw-field">
        <span>复制近邻字段（已选 <strong data-copy-count="1">${state.fieldsToCopy.size || "全部"}</strong>，不选默认复制全部）</span>
        ${renderCopyFieldChecklist(tgtFields, state.fieldsToCopy, state.copyFieldQuery)}
       </div>
       ${geoWarn}
      </div>`;
    } else if (state.mode === "distance_matrix") {
     const showScope = state.matrixType !== "standard";
     const showCount = showScope && state.nearestScope === "nearest";
     const matrixHints = {
      linear: "每对点各占一行（InputID、TargetID、Distance）；同一图层自动排除自身。",
      standard: "每个目标点各占一列（ID + 各目标距离列）；目标标识不能为 ID。",
      summary: "每个输入点输出距离均值（MEAN）、总体标准差（STDDEV）、最小值（MIN）和最大值（MAX）。",
     };
     paramGroupHtml = `
      <div class="gw-extract-group">
       <div class="gw-extract-group-head">
        <span class="gw-extract-group-title">距离矩阵参数</span>
        <span class="gw-extract-badge">仅单部件点图层</span>
       </div>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>输入唯一标识字段</span>
         <select data-bind="inputField">${fieldOptionsHtml(inFields, state.inputField, "请选择输入标识字段")}</select>
        </label>
        <label class="gw-field">
         <span>目标唯一标识字段</span>
         <select data-bind="targetField">${fieldOptionsHtml(tgtFields, state.targetField, "请选择目标标识字段")}</select>
        </label>
       </div>
       <label class="gw-field">
        <span>矩阵类型</span>
        <select data-bind="matrixType">
         <option value="linear" ${state.matrixType === "linear" ? "selected" : ""}>线性矩阵（每对点一条）</option>
         <option value="standard" ${state.matrixType === "standard" ? "selected" : ""}>标准矩阵（每目标一列）</option>
         <option value="summary" ${state.matrixType === "summary" ? "selected" : ""}>汇总矩阵（均值、标准差、极值）</option>
        </select>
       </label>
       ${showScope ? `
        <div class="gw-extract-cond-row">
         <div class="gw-field">
          <span>目标数量</span>
          <div class="gw-extract-seg is-compact" role="group" aria-label="目标数量">
           <button type="button" class="${state.nearestScope === "all" ? "is-active" : ""}" data-nscope="all">全部目标</button>
           <button type="button" class="${state.nearestScope === "nearest" ? "is-active" : ""}" data-nscope="nearest">最近 N 个</button>
          </div>
         </div>
         ${showCount ? `
          <label class="gw-field">
           <span>最近目标数</span>
           <input type="number" min="1" step="1" data-bind="nearestPoints" value="${esc(state.nearestPoints)}" />
          </label>` : `<div></div>`}
        </div>` : ""}
       <div class="gw-extract-info">${esc(matrixHints[state.matrixType])}</div>
      </div>`;
    } else if (state.mode === "nearest_hub") {
     paramGroupHtml = `
      <div class="gw-extract-group">
       <div class="gw-extract-group-head">
        <span class="gw-extract-group-title">测距参数</span>
        <span class="gw-extract-badge">按包围盒中心测距</span>
       </div>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>目标标识字段</span>
         <select data-bind="hubField">${fieldOptionsHtml(tgtFields, state.hubField, "请选择目标标识字段")}</select>
        </label>
        <label class="gw-field">
         <span>距离单位</span>
         <select data-bind="unit">
          <option value="meters" ${state.unit === "meters" ? "selected" : ""}>米 (m)</option>
          <option value="kilometers" ${state.unit === "kilometers" ? "selected" : ""}>千米 (km)</option>
          <option value="feet" ${state.unit === "feet" ? "selected" : ""}>英尺 (ft)</option>
          <option value="miles" ${state.unit === "miles" ? "selected" : ""}>英里 (mi)</option>
          <option value="layer" ${state.unit === "layer" ? "selected" : ""}>图层坐标系单位（${esc(unitLabel)}）</option>
         </select>
        </label>
       </div>
       <div class="gw-extract-info">输出输入要素的包围盒中心点，保留输入属性并追加 <code>HubName</code> 与 <code>HubDist</code>；地理坐标系按球面测距换算。</div>
      </div>`;
    } else if (state.mode === "shortest_line") {
     paramGroupHtml = `
      <div class="gw-extract-group">
       <div class="gw-extract-group-head">
        <span class="gw-extract-group-title">连线参数</span>
        <span class="gw-extract-badge">单位：${esc(unitLabel)}</span>
       </div>
       <div class="gw-field">
        <span>连接方式</span>
        <div class="gw-extract-seg" role="group" aria-label="连接方式">
         <button type="button" class="${state.method === "nearest_point" ? "is-active" : ""}" data-method="nearest_point">目标几何的最近点</button>
         <button type="button" class="${state.method === "centroid" ? "is-active" : ""}" data-method="centroid">目标几何的质心</button>
        </div>
       </div>
       <div class="gw-extract-cond-row">
        <label class="gw-field">
         <span>最近目标数</span>
         <input type="number" min="1" step="1" data-bind="neighbors" value="${esc(state.neighbors)}" />
        </label>
        <label class="gw-field">
         <span>最大搜索距离（${esc(unitLabel)}）</span>
         <input type="number" min="0" step="any" data-bind="maxDistance" value="${esc(state.maxDistance)}" placeholder="留空或 0 不限制" />
        </label>
       </div>
       <div class="gw-extract-info">按双方几何最短距离筛选最近目标并生成连线，保留双方属性并追加 <code>distance</code> 字段。</div>
       ${geoWarn}
      </div>`;
    }

    modeHtml = targetGroupHtml + paramGroupHtml;
   }

   const activeExt = currentExt(state.outputPath);
   const formatOptionsHtml = OUTPUT_FORMAT_GROUPS.map(grp =>
    `<optgroup label="${esc(grp.group)}">${grp.items.map(it =>
     `<option value="${it.ext}" ${activeExt === it.ext ? "selected" : ""}>${esc(it.label)}</option>`
    ).join("")}</optgroup>`
   ).join("");

   bodyEl.innerHTML = `
    <div class="gw-extract-group">
     <div class="gw-extract-group-head">
      <span class="gw-extract-group-title">${esc(meta.inputLabel || "输入图层")}</span>
      <div class="gw-extract-badges">
       ${state.inputMeta
        ? `<span class="gw-extract-badge">${Number(state.inputMeta.count ?? 0).toLocaleString()} 要素</span>`
        : `<span class="gw-extract-badge">正在读取元数据...</span>`}
      </div>
     </div>
     <label class="gw-field">
      <select data-bind="inputLayerId">${layerOptionsHtml(state.inputLayerId)}</select>
     </label>
     <label class="gw-extract-check ${inSelCount === 0 ? "is-muted" : ""}">
      <input type="checkbox" data-bind="selectedOnly" ${state.selectedOnly ? "checked" : ""} ${inSelCount === 0 ? "disabled" : ""} />
      <span>仅使用输入图层已选要素（当前已选 ${inSelCount} 个）</span>
     </label>
    </div>
    ${modeHtml}
    <div class="gw-extract-group">
     <div class="gw-extract-group-head">
      <span class="gw-extract-group-title">输出结果</span>
      <div class="gw-extract-seg is-compact" role="group" aria-label="输出方式">
       <button type="button" class="${state.outputMode === "file" ? "is-active" : ""}" data-outmode="file">保存到文件</button>
       <button type="button" class="${state.outputMode === "temp" ? "is-active" : ""}" data-outmode="temp">临时图层</button>
      </div>
     </div>
     ${state.outputMode === "file" ? `
      <label class="gw-field">
       <span>输出格式</span>
       <select data-bind="outputFormat">${formatOptionsHtml}</select>
      </label>
      <label class="gw-field">
       <span>输出文件路径</span>
       <div class="gw-path-row">
        <input type="text" data-bind="outputPath" value="${esc(state.outputPath)}" data-gw-tip-desc="${esc(state.outputPath)}" placeholder="选择或输入输出文件绝对路径" />
        <button type="button" class="gw-btn gw-extract-path-btn" data-act="pick-output">浏览…</button>
       </div>
      </label>
      ${state.mode === "nearest" ? `
       <details class="gw-extract-details" ${state.unmatchedPath ? "open" : ""}>
        <summary>同时导出未匹配要素（可选）</summary>
        <label class="gw-field">
         <span>未匹配要素输出路径</span>
         <div class="gw-path-row">
          <input type="text" data-bind="unmatchedPath" value="${esc(state.unmatchedPath)}" data-gw-tip-desc="${esc(state.unmatchedPath)}" placeholder="留空则不导出未匹配要素" />
          <button type="button" class="gw-btn gw-extract-path-btn" data-act="pick-unmatched">浏览…</button>
         </div>
        </label>
       </details>` : ""}
      <label class="gw-extract-check">
       <input type="checkbox" data-bind="overwrite" ${state.overwrite ? "checked" : ""} />
       <span>允许覆盖同名输出文件</span>
      </label>` : `
      <div class="gw-extract-info">结果将自动保存为临时 GeoPackage 图层（不覆盖原文件），完成后自动加载到地图。</div>`}
    </div>
    <div data-slot="status"></div>`;

   bindBodyEvents();
  }

  function showStatus(kind, text, pct = null) {
   const slot = bodyEl.querySelector('[data-slot="status"]');
   if (!slot) return;
   if (!text) { slot.innerHTML = ""; return; }
   if (kind === "progress") {
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    slot.innerHTML = `
     <div class="gw-extract-progress">
      <div class="gw-extract-progress-track"><div class="gw-extract-progress-fill" style="width:${p}%"></div></div>
      <div class="gw-extract-progress-text"><span>${esc(text)}</span><span>${p}%</span></div>
     </div>`;
   } else {
    const cls = kind === "error" ? "gw-extract-err" : (kind === "ok" ? "gw-extract-ok" : "gw-extract-info");
    slot.innerHTML = `<div class="${cls}">${esc(text)}</div>`;
   }
  }

  async function refreshInputMeta() {
   const layer = layerById(state.inputLayerId);
   state.inputMeta = null;
   state.distFieldQuery = "";
   state.ringsFieldQuery = "";
   try {
    state.inputMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "PROXIMITY_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function refreshTargetMeta() {
   if (!meta.isPair) return;
   const layer = layerById(state.targetLayerId);
   state.targetMeta = null;
   state.fieldsToCopy.clear();
   state.copyFieldQuery = "";
   try {
    state.targetMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "PROXIMITY_TGT_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  function bindBodyEvents() {
   bodyEl.querySelector('[data-bind="inputLayerId"]')?.addEventListener("change", e => {
    state.inputLayerId = e.target.value;
    state.selectedOnly = false;
    state.outputPath = suggestOutputPath(layerById(state.inputLayerId), meta.suffix, currentExt(state.outputPath));
    refreshInputMeta();
   });
   bodyEl.querySelector('[data-bind="selectedOnly"]')?.addEventListener("change", e => { state.selectedOnly = e.target.checked; });
   bodyEl.querySelector('[data-bind="targetLayerId"]')?.addEventListener("change", e => {
    state.targetLayerId = e.target.value;
    state.targetSelectedOnly = false;
    refreshTargetMeta();
   });
   bodyEl.querySelector('[data-bind="targetSelectedOnly"]')?.addEventListener("change", e => { state.targetSelectedOnly = e.target.checked; });

   // Buffer & variant bindings
   bodyEl.querySelectorAll("[data-dmode]").forEach(btn => {
    btn.addEventListener("click", () => { state.distanceMode = btn.dataset.dmode; renderBody(); });
   });
   bodyEl.querySelectorAll("[data-rmode]").forEach(btn => {
    btn.addEventListener("click", () => { state.ringsMode = btn.dataset.rmode; renderBody(); });
   });
   bodyEl.querySelectorAll("[data-diss]").forEach(btn => {
    btn.addEventListener("click", () => { state.dissolve = btn.dataset.diss === "1"; renderBody(); });
   });
   bodyEl.querySelectorAll("[data-side]").forEach(btn => {
    btn.addEventListener("click", () => { state.side = btn.dataset.side; renderBody(); });
   });
   bodyEl.querySelector('[data-bind="distance"]')?.addEventListener("input", e => { state.distance = e.target.value; });
   bodyEl.querySelector('[data-bind="distanceExpression"]')?.addEventListener("input", e => { state.distanceExpression = e.target.value; });
   bodyEl.querySelector('[data-bind="rings"]')?.addEventListener("input", e => { state.rings = e.target.value; });
   bodyEl.querySelector('[data-bind="ringsExpression"]')?.addEventListener("input", e => { state.ringsExpression = e.target.value; });
   bodyEl.querySelector('[data-bind="separateDisjoint"]')?.addEventListener("change", e => { state.separateDisjoint = e.target.checked; });
   bodyEl.querySelector('[data-bind="segments"]')?.addEventListener("input", e => { state.segments = e.target.value; });
   bodyEl.querySelector('[data-bind="endCapStyle"]')?.addEventListener("change", e => { state.endCapStyle = e.target.value; });
   bodyEl.querySelector('[data-bind="joinStyle"]')?.addEventListener("change", e => { state.joinStyle = e.target.value; renderBody(); });
   bodyEl.querySelector('[data-bind="miterLimit"]')?.addEventListener("input", e => { state.miterLimit = e.target.value; });

   // Click-to-insert field lists (buffer / multi_ring / single_sided expression)
   bodyEl.querySelectorAll("[data-prox-ins-search]").forEach(inp => {
    inp.addEventListener("input", () => {
     const key = inp.dataset.proxInsSearch;
     const fields = state.inputMeta?.fields || [];
     if (key === "dist") state.distFieldQuery = inp.value;
     else if (key === "rings") state.ringsFieldQuery = inp.value;
     const rowsEl = bodyEl.querySelector(`[data-prox-ins-rows="${key}"]`);
     if (rowsEl) rowsEl.innerHTML = renderInsertFieldRows(fields, inp.value, key);
    });
   });
   bodyEl.querySelectorAll("[data-prox-ins-rows]").forEach(box => {
    box.addEventListener("click", e => {
     const btn = e.target.closest("[data-insert-val]");
     if (!btn) return;
     const key = btn.dataset.insertKey;
     if (key === "dist") insertIntoInput('[data-bind="distanceExpression"]', btn.dataset.insertVal, "distanceExpression");
     else if (key === "rings") insertIntoInput('[data-bind="ringsExpression"]', btn.dataset.insertVal, "ringsExpression");
    });
   });

   // Nearest / pair bindings
   bodyEl.querySelector('[data-bind="neighbors"]')?.addEventListener("input", e => { state.neighbors = e.target.value; });
   bodyEl.querySelector('[data-bind="maxDistance"]')?.addEventListener("input", e => { state.maxDistance = e.target.value; });
   bodyEl.querySelectorAll("[data-discard]").forEach(btn => {
    btn.addEventListener("click", () => { state.discardNonMatching = btn.dataset.discard === "1"; renderBody(); });
   });

   // Nearest copy-fields multi-select vertical list (in-place updates)
   const updateCopyCount = () => {
    const el = bodyEl.querySelector('[data-copy-count="1"]');
    if (el) el.textContent = state.fieldsToCopy.size > 0 ? String(state.fieldsToCopy.size) : "全部";
   };
   const refreshCopyRows = () => {
    const rowsEl = bodyEl.querySelector('[data-copy-rows="1"]');
    if (rowsEl) rowsEl.innerHTML = renderChecklistRows(state.targetMeta?.fields || [], state.fieldsToCopy, state.copyFieldQuery);
    updateCopyCount();
   };
   bodyEl.querySelector('[data-copy-search="1"]')?.addEventListener("input", e => {
    state.copyFieldQuery = e.target.value;
    refreshCopyRows();
   });
   bodyEl.querySelector('[data-copy-rows="1"]')?.addEventListener("change", e => {
    const cb = e.target.closest('[data-copy-cb="1"]');
    if (!cb) return;
    const name = cb.dataset.fieldName;
    if (cb.checked) state.fieldsToCopy.add(name);
    else state.fieldsToCopy.delete(name);
    cb.closest(".gw-field-list-row")?.classList.toggle("is-checked", cb.checked);
    updateCopyCount();
   });
   bodyEl.querySelector('[data-copy-all="1"]')?.addEventListener("click", () => {
    filterFields(state.targetMeta?.fields || [], state.copyFieldQuery).forEach(f => state.fieldsToCopy.add(f.name));
    refreshCopyRows();
   });
   bodyEl.querySelector('[data-copy-clear="1"]')?.addEventListener("click", () => {
    const q = String(state.copyFieldQuery || "").trim();
    if (q) filterFields(state.targetMeta?.fields || [], q).forEach(f => state.fieldsToCopy.delete(f.name));
    else state.fieldsToCopy.clear();
    refreshCopyRows();
   });

   // Distance matrix bindings
   bodyEl.querySelector('[data-bind="inputField"]')?.addEventListener("change", e => { state.inputField = e.target.value; });
   bodyEl.querySelector('[data-bind="targetField"]')?.addEventListener("change", e => { state.targetField = e.target.value; });
   bodyEl.querySelector('[data-bind="matrixType"]')?.addEventListener("change", e => { state.matrixType = e.target.value; renderBody(); });
   bodyEl.querySelectorAll("[data-nscope]").forEach(btn => {
    btn.addEventListener("click", () => { state.nearestScope = btn.dataset.nscope; renderBody(); });
   });
   bodyEl.querySelector('[data-bind="nearestPoints"]')?.addEventListener("input", e => { state.nearestPoints = e.target.value; });

   // Nearest hub & shortest line bindings
   bodyEl.querySelector('[data-bind="hubField"]')?.addEventListener("change", e => { state.hubField = e.target.value; });
   bodyEl.querySelector('[data-bind="unit"]')?.addEventListener("change", e => { state.unit = e.target.value; });
   bodyEl.querySelectorAll("[data-method]").forEach(btn => {
    btn.addEventListener("click", () => { state.method = btn.dataset.method; renderBody(); });
   });

   // Output bindings
   bodyEl.querySelectorAll("[data-outmode]").forEach(btn => {
    btn.addEventListener("click", () => {
     state.outputMode = btn.dataset.outmode === "temp" ? "temp" : "file";
     renderBody();
    });
   });
   bodyEl.querySelector('[data-bind="outputFormat"]')?.addEventListener("change", e => {
    const ext = e.target.value;
    state.outputPath = replacePathExt(state.outputPath, ext);
    if (state.unmatchedPath.trim()) state.unmatchedPath = replacePathExt(state.unmatchedPath, ext);
    renderBody();
   });
   bodyEl.querySelector('[data-bind="outputPath"]')?.addEventListener("input", e => {
    state.outputPath = e.target.value;
    e.target.setAttribute("data-gw-tip-desc", state.outputPath || "");
   });
   bodyEl.querySelector('[data-bind="unmatchedPath"]')?.addEventListener("input", e => {
    state.unmatchedPath = e.target.value;
    e.target.setAttribute("data-gw-tip-desc", state.unmatchedPath || "");
   });
   bodyEl.querySelector('[data-bind="overwrite"]')?.addEventListener("change", e => { state.overwrite = e.target.checked; });
   bodyEl.querySelector('[data-act="pick-output"]')?.addEventListener("click", async () => {
    const picked = await pickSavePath(state.outputPath, "选择输出矢量文件");
    if (picked) { state.outputPath = picked; renderBody(); }
   });
   bodyEl.querySelector('[data-act="pick-unmatched"]')?.addEventListener("click", async () => {
    const def = state.unmatchedPath || suggestOutputPath(layerById(state.inputLayerId), "_unmatched", currentExt(state.outputPath));
    const picked = await pickSavePath(def, "选择未匹配要素输出文件");
    if (picked) { state.unmatchedPath = picked; renderBody(); }
   });
  }

  function buildParams() {
   const inLayer = layerById(state.inputLayerId);
   const p = {
    mode: state.mode,
    documentId: g()?.state?.activeDocumentId || "",
    inputPath: inLayer.sourcePath,
    inputLayer: inLayer.sourceLayer || null,
    selectedFids: state.selectedOnly ? getSelectedFids(inLayer) : null,
    outputMode: state.outputMode,
    outputPath: state.outputMode === "temp" ? "" : state.outputPath.trim(),
    overwrite: state.outputMode === "temp" ? true : state.overwrite,
    addToMap: state.addToMap,
   };
   if (state.mode === "buffer") {
    p.distanceMode = state.distanceMode;
    p.distance = Number(state.distance);
    p.distanceExpression = state.distanceExpression;
    p.dissolve = state.dissolve;
    p.separateDisjoint = state.separateDisjoint;
    p.segments = Number(state.segments);
    p.endCapStyle = state.endCapStyle;
    p.joinStyle = state.joinStyle;
    p.miterLimit = Number(state.miterLimit);
   } else if (state.mode === "multi_ring_buffer") {
    p.ringsMode = state.ringsMode;
    p.rings = Number(state.rings);
    p.ringsExpression = state.ringsExpression;
    p.distanceMode = state.distanceMode;
    p.distance = Number(state.distance);
    p.distanceExpression = state.distanceExpression;
    p.segments = Number(state.segments);
   } else if (state.mode === "single_sided_buffer") {
    p.distanceMode = state.distanceMode;
    p.distance = Number(state.distance);
    p.distanceExpression = state.distanceExpression;
    p.side = state.side;
    p.segments = Number(state.segments);
    p.joinStyle = state.joinStyle;
    p.miterLimit = Number(state.miterLimit);
   } else if (meta.isPair) {
    const tgtLayer = layerById(state.targetLayerId);
    p.targetPath = tgtLayer.sourcePath;
    p.targetLayer = tgtLayer.sourceLayer || null;
    p.targetSelectedFids = state.targetSelectedOnly ? getSelectedFids(tgtLayer) : null;
    if (state.mode === "nearest") {
     p.neighbors = Number(state.neighbors);
     p.maxDistance = state.maxDistance.trim() === "" ? null : Number(state.maxDistance);
     p.discardNonMatching = state.discardNonMatching;
     p.fieldsToCopy = state.fieldsToCopy.size ? Array.from(state.fieldsToCopy) : null;
     p.unmatchedPath = state.outputMode === "file" ? state.unmatchedPath.trim() : "";
    } else if (state.mode === "distance_matrix") {
     p.inputField = state.inputField;
     p.targetField = state.targetField;
     p.matrixType = state.matrixType;
     p.nearestPoints = (state.matrixType === "standard" || state.nearestScope === "all") ? 0 : Number(state.nearestPoints);
    } else if (state.mode === "nearest_hub") {
     p.hubField = state.hubField;
     p.unit = state.unit;
    } else if (state.mode === "shortest_line") {
     p.method = state.method;
     p.neighbors = Number(state.neighbors);
     p.maxDistance = state.maxDistance.trim() === "" ? null : Number(state.maxDistance);
    }
   }
   return p;
  }

  async function loadResultToMap(filePath) {
   if (!filePath || !state.addToMap || !window.GWSystem?.loadFile) return;
   const outExt = currentExt(filePath);
   if (NON_MAP_EXTS.has(outExt)) {
    toast(`已导出 ${outExt.toUpperCase()} 文件：${filePath}`);
    return;
   }
   try {
    await window.GWSystem.loadFile(filePath);
   } catch (err) {
    toast("结果已生成，但自动加载到地图失败：" + (err?.message || err), true);
   }
  }

  function stopPolling() {
   if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
  }

  async function pollTask(taskId) {
   try {
    const res = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
    const t = res?.task || res;
    if (!t) throw new Error("未找到任务状态");
    showStatus("progress", t.message || "正在执行邻近分析...", t.progress ?? 10);
    if (t.status === "completed") {
     stopPolling();
     state.running = false;
     runBtn.disabled = false;
     cancelBtn.textContent = "关闭";
     const r = t.result || {};
     const msg = `${meta.title}完成：生成 ${r.outputCount ?? 0} 个要素（耗时 ${r.elapsedMs ?? 0} ms）`;
     showStatus("ok", msg);
     toast(msg, false);
     if (r.outputPath) await loadResultToMap(r.outputPath);
     if (r.unmatchedPath && (r.unmatchedCount ?? 0) > 0) await loadResultToMap(r.unmatchedPath);
     return;
    }
    if (t.status === "failed" || t.status === "cancelled") {
     stopPolling();
     state.running = false;
     runBtn.disabled = false;
     cancelBtn.textContent = "关闭";
     const errMsg = t.status === "cancelled" ? "邻近分析任务已取消" : (t.error || "邻近分析失败");
     showStatus("error", errMsg);
     toast(errMsg, true);
     return;
    }
    state.pollTimer = setTimeout(() => pollTask(taskId), 400);
   } catch (err) {
    stopPolling();
    state.running = false;
    runBtn.disabled = false;
    cancelBtn.textContent = "关闭";
    showStatus("error", "查询任务状态失败：" + (err?.message || err));
   }
  }

  async function startRun() {
   if (state.running) return;
   const params = buildParams();
   if (params.outputMode !== "temp" && !params.outputPath) {
    showStatus("error", "请指定输出文件路径");
    return;
   }
   state.running = true;
   runBtn.disabled = true;
   cancelBtn.textContent = "取消任务";
   showStatus("progress", "正在提交邻近分析任务...", 3);
   try {
    const res = await api("/api/tasks", { method: "POST", data: { kind: "vector_proximity", params } });
    const tid = res?.task?.id;
    if (!tid) throw new Error("服务端未返回任务编号");
    state.taskId = tid;
    pollTask(tid);
   } catch (err) {
    state.running = false;
    runBtn.disabled = false;
    cancelBtn.textContent = "关闭";
    showStatus("error", err?.message || String(err));
   }
  }

  async function handleCancelOrClose() {
   if (state.running && state.taskId) {
    try { await api(`/api/tasks/${encodeURIComponent(state.taskId)}/cancel`, { method: "POST" }); } catch {}
    stopPolling();
    state.running = false;
    runBtn.disabled = false;
    cancelBtn.textContent = "关闭";
    showStatus("info", "已请求取消邻近分析任务");
    return;
   }
   stopPolling();
   closeActiveDialog();
  }

  runBtn.addEventListener("click", startRun);
  cancelBtn.addEventListener("click", handleCancelOrClose);
  closeBtn.addEventListener("click", () => { stopPolling(); closeActiveDialog(); });

  renderBody();
  refreshInputMeta();
  if (meta.isPair) refreshTargetMeta();
 }

 function handle(cmdId) {
  const mode = CMD_TO_MODE[cmdId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisProximity = { open: openDialog, handle, close: closeActiveDialog };
})();
