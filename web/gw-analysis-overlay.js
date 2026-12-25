/* ZEROGIS Overlay Analysis (分析 -> 叠加分析)
 * Implements all 10 overlay tools using ZEROGIS Design System v1.8 tokens & dialog chrome:
 * - gis.ref-analysis.g2-a1: 相交 (intersect)
 * - gis.ref-analysis.g2-a2: 裁剪 (clip)
 * - gis.ref-analysis.g2-a3: 擦除 (erase)
 * - gis.ref-analysis.g2-a4: 融合 (dissolve)
 * - gis.ref-analysis.g2-a5: 联合 (union)
 * - gis.ref-analysis.g2-a6: 对称差 (sym_difference)
 * - gis.ref-analysis.g2-a7: 线交点 (line_intersections)
 * - gis.ref-analysis.g2-a8.item1: 多图层擦除 (multiple_erase)
 * - gis.ref-analysis.g2-a8.item2: 多图层相交 (multiple_intersect)
 * - gis.ref-analysis.g2-a8.item3: 多图层联合 (multiple_union)
 */
(function(){
 "use strict";

 const CMD_TO_MODE = {
  "gis.ref-analysis.g2-a1": "intersect",
  "gis.ref-analysis.g2-a2": "clip",
  "gis.ref-analysis.g2-a3": "erase",
  "gis.ref-analysis.g2-a4": "dissolve",
  "gis.ref-analysis.g2-a5": "union",
  "gis.ref-analysis.g2-a6": "sym_difference",
  "gis.ref-analysis.g2-a7": "line_intersections",
  "gis.ref-analysis.g2-a8.item1": "multiple_erase",
  "gis.ref-analysis.g2-a8.item2": "multiple_intersect",
  "gis.ref-analysis.g2-a8.item3": "multiple_union",
 };

 const MODE_META = {
  intersect: {
   title: "相交",
   subtitle: "生成两图层的相交部分，并按需保留双方属性字段",
   suffix: "_intersect",
   cmdId: "gis.ref-analysis.g2-a1",
   overlayLabel: "叠加图层",
   keepFields: true,
   icon: '<svg viewBox="0 0 24 24"><circle cx="9.5" cy="12" r="6"/><circle cx="14.5" cy="12" r="6"/></svg>',
  },
  clip: {
   title: "裁剪",
   subtitle: "保留输入要素在裁剪面图层内的部分，属性仅来自输入图层",
   suffix: "_clip",
   cmdId: "gis.ref-analysis.g2-a2",
   overlayLabel: "裁剪图层（面图层）",
   icon: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>',
  },
  erase: {
   title: "擦除",
   subtitle: "移除输入要素与擦除图层重叠的部分，保留其余部分及输入属性",
   suffix: "_erase",
   cmdId: "gis.ref-analysis.g2-a3",
   overlayLabel: "擦除图层",
   icon: '<svg viewBox="0 0 24 24"><circle cx="9.5" cy="12" r="6"/><path d="M14 9l6 6M20 9l-6 6"/></svg>',
  },
  dissolve: {
   title: "融合",
   subtitle: "融合一个或多个图层的同组要素，消除组内相接或重叠边界",
   suffix: "_dissolve",
   cmdId: "gis.ref-analysis.g2-a4",
   icon: '<svg viewBox="0 0 24 24"><path d="M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7z"/><path d="M9 12h6M12 9v6"/></svg>',
  },
  union: {
   title: "联合",
   subtitle: "联合两个同类型图层，按重叠边界分割并保留双方全部区域及属性",
   suffix: "_union",
   cmdId: "gis.ref-analysis.g2-a5",
   overlayLabel: "叠加图层",
   icon: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="11" height="11" rx="2"/><rect x="10" y="8" width="11" height="11" rx="2"/></svg>',
  },
  sym_difference: {
   title: "对称差",
   subtitle: "保留两个同类型图层互不重叠的几何部分，结果包含双方字段",
   suffix: "_symdiff",
   cmdId: "gis.ref-analysis.g2-a6",
   overlayLabel: "叠加图层",
   icon: '<svg viewBox="0 0 24 24"><circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/><path d="M12 7v10"/></svg>',
  },
  line_intersections: {
   title: "线交点",
   subtitle: "提取两个线图层的交点，按需保留对应线要素的双方属性",
   suffix: "_linepts",
   cmdId: "gis.ref-analysis.g2-a7",
   inputLabel: "输入线图层",
   overlayLabel: "相交线图层",
   keepFields: true,
   icon: '<svg viewBox="0 0 24 24"><path d="M4 18L20 6M4 6l16 12"/><circle cx="12" cy="12" r="2.5"/></svg>',
  },
  multiple_erase: {
   title: "多图层擦除",
   subtitle: "依次扣除所选多个叠加图层覆盖的部分，保留剩余区域和输入图层属性",
   suffix: "_multi_erase",
   cmdId: "gis.ref-analysis.g2-a8.item1",
   multiOverlay: true,
   icon: '<svg viewBox="0 0 24 24"><polygon points="12 3 3 8 12 13 21 8 12 3"/><polyline points="3 13 12 18 21 13"/><path d="M9 19l6-6"/></svg>',
  },
  multiple_intersect: {
   title: "多图层相交",
   subtitle: "依次保留与各叠加图层相交的部分，按输入维度输出并保留各来源字段",
   suffix: "_multi_intersect",
   cmdId: "gis.ref-analysis.g2-a8.item2",
   multiOverlay: true,
   icon: '<svg viewBox="0 0 24 24"><polygon points="12 3 3 8 12 13 21 8 12 3"/><polyline points="3 13 12 18 21 13"/><polyline points="3 17 12 22 21 17"/></svg>',
  },
  multiple_union: {
   title: "多图层联合",
   subtitle: "分割并保留输入与所选图层的全部区域及字段，也可仅处理输入内部重叠",
   suffix: "_multi_union",
   cmdId: "gis.ref-analysis.g2-a8.item3",
   multiOverlay: true,
   overlayOptional: true,
   icon: '<svg viewBox="0 0 24 24"><polygon points="12 3 3 8 12 13 21 8 12 3"/><polyline points="3 13 12 18 21 13"/><circle cx="12" cy="18" r="2.5"/></svg>',
  },
 };

 const OUTPUT_FORMAT_GROUPS = [
  {
   group: "空间数据库",
   items: [
    { ext: ".gpkg", label: "GeoPackage (.gpkg) · 推荐" },
    { ext: ".gdb", label: "File Geodatabase (.gdb)" },
    { ext: ".sqlite", label: "SQLite / SpatiaLite (.sqlite)" },
   ],
  },
  {
   group: "常用矢量",
   items: [
    { ext: ".shp", label: "ESRI Shapefile (.shp)" },
    { ext: ".geojson", label: "GeoJSON (.geojson)" },
    { ext: ".fgb", label: "FlatGeobuf (.fgb)" },
   ],
  },
  {
   group: "交换与 CAD",
   items: [
    { ext: ".kml", label: "Keyhole Markup (.kml · 自动转 WGS84)" },
    { ext: ".gml", label: "Geography Markup (.gml)" },
    { ext: ".tab", label: "MapInfo TAB (.tab)" },
    { ext: ".dxf", label: "AutoCAD DXF (.dxf · 仅几何)" },
   ],
  },
  {
   group: "表格导出",
   items: [
    { ext: ".csv", label: "CSV 表格 (.csv · UTF-8 + WKT)" },
    { ext: ".xlsx", label: "Excel 工作簿 (.xlsx · 仅属性)" },
   ],
  },
 ];

 const ALL_OUTPUT_EXTS = new Set(OUTPUT_FORMAT_GROUPS.flatMap(grp => grp.items.map(i => i.ext)));
 const NON_MAP_EXTS = new Set([".csv", ".xlsx", ".dxf"]);

 const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
 const api = (url, opts) => window.GWSystem.api(url, opts);
 const g = () => window.GeoWorkspace;
 const toast = (msg, err) => g()?.toast?.(msg, !!err);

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
  const rawName = (layer.sourceLayer || layer.name || "overlay").replace(/[\\/:*?"<>|]/g, "_");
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
  const baseName = raw ? raw.split(/[\\/]/).pop() : "overlay.gpkg";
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
     defaultName: defaultStem || "overlay",
     defaultExt,
     formats,
     initialPath,
     workspaceOnly: false,
    });
    return typeof picked === "string" && picked ? picked : (picked?.path || null);
   }
   return null;
  } catch (err) {
   window.GWDiagnostics?.emit?.("web.ui", "WARNING", "OVERLAY_PICK_PATH_CANCEL", String(err?.message || err));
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
   toast("当前地图没有可用的本地矢量图层，请先加载矢量数据后再执行叠加分析", true);
   return;
  }

  window.GWAnalysisExtract?.close?.();
  closeActiveDialog();
  window.GWInteraction?.dialogOpened?.(meta.cmdId);

  const curActiveId = g()?.state?.layer?.id || g()?.state?.activeId;
  const activeLayer = layers.find(l => l.id === curActiveId) || layers.find(l => Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers[0];
  const defaultOv = layers.find(l => l.id !== activeLayer.id && Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers.find(l => l.id !== activeLayer.id) || activeLayer;

  const isPair = ["intersect", "clip", "erase", "union", "sym_difference", "line_intersections"].includes(mode);

  const state = {
   mode,
   inputLayerId: activeLayer.id,
   selectedOnly: false,
   inputMeta: null,
   // pair overlay
   overlayLayerId: defaultOv.id,
   overlaySelectedOnly: false,
   overlayMeta: null,
   selectedInputFields: new Set(),
   selectedOverlayFields: new Set(),
   inFieldQuery: "",
   ovFieldQuery: "",
   // dissolve
   additionalLayerIds: new Set(),
   dissolveFields: new Set(),
   dissFieldQuery: "",
   separateDisjoint: false,
   // multiple overlay
   useOverlays: true,
   multiOverlayIds: new Set(layers.filter(l => l.id !== activeLayer.id).slice(0, 2).map(l => l.id)),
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
       <div class="gw-mini-label">OVERLAY ANALYSIS · 叠加分析</div>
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

  function filterFields(fields, query) {
   const q = String(query || "").trim().toLowerCase();
   if (!q) return fields;
   return fields.filter(f => {
    const name = String(f.name || "").toLowerCase();
    const typ = String(f.typeName || f.type || "").toLowerCase();
    return name.includes(q) || typ.includes(q);
   });
  }

  function renderFieldChecklistRows(fields, selectedSet, key, query) {
   const list = filterFields(fields, query);
   if (!list.length) {
    return `<div class="gw-extract-uv-empty">未找到匹配“${esc(String(query || "").trim())}”的字段</div>`;
   }
   return list.map(f => {
    const checked = selectedSet.has(f.name);
    const typeText = f.typeName || f.type || "";
    return `<label class="gw-field-list-row ${checked ? "is-checked" : ""}">
     <input type="checkbox" data-field-cb="${esc(key)}" data-field-name="${esc(f.name)}" ${checked ? "checked" : ""} />
     <span class="gw-field-list-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</span>
     ${typeText ? `<span class="gw-field-list-type">${esc(typeText)}</span>` : ""}
    </label>`;
   }).join("");
  }

  function renderFieldChecklist(fields, selectedSet, key, query, emptyHint) {
   if (!fields.length) {
    return `<div class="gw-field-list-panel"><div class="gw-extract-uv-empty">${esc(emptyHint)}</div></div>`;
   }
   return `<div class="gw-field-list-panel" data-field-panel="${esc(key)}">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-field-search="${esc(key)}" value="${esc(query)}" placeholder="搜索字段名或类型…（共 ${fields.length} 个）" />
     <div class="gw-field-list-actions">
      <button type="button" class="gw-field-list-btn" data-field-all="${esc(key)}">全选</button>
      <button type="button" class="gw-field-list-btn" data-field-clear="${esc(key)}">清空</button>
     </div>
    </div>
    <div class="gw-field-list-body" data-field-rows="${esc(key)}">
     ${renderFieldChecklistRows(fields, selectedSet, key, query)}
    </div>
   </div>`;
  }

  function renderLayerChecklist(candidateLayers, selectedSet, attrName, emptyText) {
   if (!candidateLayers.length) {
    return `<div class="gw-extract-uv-empty">${esc(emptyText)}</div>`;
   }
   return `<div class="gw-overlay-checklist">${candidateLayers.map(l => {
    const checked = selectedSet.has(l.id);
    return `<label class="gw-overlay-check-row ${checked ? "is-checked" : ""}">
     <input type="checkbox" data-${attrName}="${esc(l.id)}" ${checked ? "checked" : ""} />
     <span class="gw-overlay-check-name">${esc(l.name)}</span>
    </label>`;
   }).join("")}</div>`;
  }

  function renderBody() {
   const inLayer = layerById(state.inputLayerId);
   const inSelCount = getSelectedFids(inLayer).length;
   const inFields = state.inputMeta?.fields || [];
   const ovFields = state.overlayMeta?.fields || [];

   let modeHtml = "";

   if (isPair) {
    const ovLayer = layerById(state.overlayLayerId);
    const ovSelCount = getSelectedFids(ovLayer).length;
    const sameLayerWarn = state.mode === "union" && state.overlayLayerId === state.inputLayerId
     ? `<div class="gw-extract-warn">联合分析需要选择两个不同的图层。</div>` : "";
    const diffCrsWarn = (state.inputMeta?.crs?.wkt && state.overlayMeta?.crs?.wkt && state.inputMeta.crs.name !== state.overlayMeta.crs.name)
     ? `<div class="gw-extract-warn">叠加图层坐标系（${esc(state.overlayMeta.crs.name)}）与输入图层不同，将自动重投影至输入图层坐标系计算。</div>` : "";

    const fieldsHtml = meta.keepFields ? `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">保留字段（可选）</span>
       <span class="gw-extract-badge">不选默认保留全部</span>
      </div>
      <div class="gw-field">
       <span>保留输入字段（已选 <strong data-field-count="infield">${state.selectedInputFields.size || "全部"}</strong>）</span>
       ${renderFieldChecklist(inFields, state.selectedInputFields, "infield", state.inFieldQuery, "输入图层无可用字段")}
      </div>
      <div class="gw-field">
       <span>保留叠加字段（已选 <strong data-field-count="ovfield">${state.selectedOverlayFields.size || "全部"}</strong>）</span>
       ${renderFieldChecklist(ovFields, state.selectedOverlayFields, "ovfield", state.ovFieldQuery, "叠加图层无可用字段")}
      </div>
     </div>` : "";

    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">${esc(meta.overlayLabel || "叠加图层")}</span>
       <div class="gw-extract-badges">
        ${state.overlayMeta
         ? `<span class="gw-extract-badge">${Number(state.overlayMeta.count ?? 0).toLocaleString()} 要素</span>`
         : `<span class="gw-extract-badge">正在读取...</span>`}
       </div>
      </div>
      <label class="gw-field">
       <select data-bind="overlayLayerId">${layerOptionsHtml(state.overlayLayerId)}</select>
      </label>
      <label class="gw-extract-check ${ovSelCount === 0 ? "is-muted" : ""}">
       <input type="checkbox" data-bind="overlaySelectedOnly" ${state.overlaySelectedOnly ? "checked" : ""} ${ovSelCount === 0 ? "disabled" : ""} />
       <span>仅使用叠加图层已选要素（当前已选 ${ovSelCount} 个）</span>
      </label>
      ${sameLayerWarn}${diffCrsWarn}
     </div>${fieldsHtml}`;
   } else if (state.mode === "dissolve") {
    const otherLayers = layers.filter(l => l.id !== state.inputLayerId);
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">融合参数</span>
       <span class="gw-extract-badge">已选 <span data-field-count="dissfield">${state.dissolveFields.size}</span> 个分组字段</span>
      </div>
      <div class="gw-field">
       <span>分组字段（留空则融合全部要素）</span>
       ${renderFieldChecklist(inFields, state.dissolveFields, "dissfield", state.dissFieldQuery, "输入图层无属性字段")}
      </div>
      <div class="gw-field">
       <span>结果组织</span>
       <div class="gw-extract-seg" role="group" aria-label="融合结果组织">
        <button type="button" class="${!state.separateDisjoint ? "is-active" : ""}" data-sep="0">每组一条记录</button>
        <button type="button" class="${state.separateDisjoint ? "is-active" : ""}" data-sep="1">分离部分各一条记录</button>
       </div>
      </div>
      ${otherLayers.length ? `
       <details class="gw-extract-details" ${state.additionalLayerIds.size ? "open" : ""}>
        <summary>附加参与融合的其他图层（可选，已选 ${state.additionalLayerIds.size} 个）</summary>
        ${renderLayerChecklist(otherLayers, state.additionalLayerIds, "addlayer", "没有其他可用图层")}
       </details>` : ""}
     </div>`;
   } else if (meta.multiOverlay) {
    const candidateOverlays = layers.filter(l => l.id !== state.inputLayerId);
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">叠加图层（可多选）</span>
       <span class="gw-extract-badge">${state.useOverlays ? `已勾选 ${state.multiOverlayIds.size} 个` : "仅处理输入内部"}</span>
      </div>
      ${meta.overlayOptional ? `
       <div class="gw-extract-seg" role="group" aria-label="联合方式">
        <button type="button" class="${state.useOverlays ? "is-active" : ""}" data-useov="1">与所选图层联合</button>
        <button type="button" class="${!state.useOverlays ? "is-active" : ""}" data-useov="0">仅处理输入内部重叠</button>
       </div>` : ""}
      ${state.useOverlays
       ? renderLayerChecklist(candidateOverlays.length ? candidateOverlays : layers, state.multiOverlayIds, "multiov", "当前没有可选的叠加图层")
       : `<div class="gw-extract-info">将仅分割输入图层内部的重叠区域，保留全部片段及原属性。</div>`}
     </div>`;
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
   state.selectedInputFields.clear();
   state.dissolveFields.clear();
   state.inFieldQuery = "";
   state.dissFieldQuery = "";
   try {
    state.inputMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "OVERLAY_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function refreshOverlayMeta() {
   if (!isPair) return;
   const layer = layerById(state.overlayLayerId);
   state.overlayMeta = null;
   state.selectedOverlayFields.clear();
   state.ovFieldQuery = "";
   try {
    state.overlayMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "OVERLAY_REF_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  function bindBodyEvents() {
   bodyEl.querySelector('[data-bind="inputLayerId"]')?.addEventListener("change", e => {
    state.inputLayerId = e.target.value;
    state.selectedOnly = false;
    state.additionalLayerIds.delete(state.inputLayerId);
    state.multiOverlayIds.delete(state.inputLayerId);
    state.outputPath = suggestOutputPath(layerById(state.inputLayerId), meta.suffix, currentExt(state.outputPath));
    refreshInputMeta();
   });
   bodyEl.querySelector('[data-bind="selectedOnly"]')?.addEventListener("change", e => { state.selectedOnly = e.target.checked; });
   bodyEl.querySelector('[data-bind="overlayLayerId"]')?.addEventListener("change", e => {
    state.overlayLayerId = e.target.value;
    state.overlaySelectedOnly = false;
    refreshOverlayMeta();
   });
   bodyEl.querySelector('[data-bind="overlaySelectedOnly"]')?.addEventListener("change", e => { state.overlaySelectedOnly = e.target.checked; });

   const fieldMetaMap = {
    infield: {
     fields: () => state.inputMeta?.fields || [],
     set: state.selectedInputFields,
     getQuery: () => state.inFieldQuery,
     setQuery: v => { state.inFieldQuery = v; },
     zeroText: "全部",
    },
    ovfield: {
     fields: () => state.overlayMeta?.fields || [],
     set: state.selectedOverlayFields,
     getQuery: () => state.ovFieldQuery,
     setQuery: v => { state.ovFieldQuery = v; },
     zeroText: "全部",
    },
    dissfield: {
     fields: () => state.inputMeta?.fields || [],
     set: state.dissolveFields,
     getQuery: () => state.dissFieldQuery,
     setQuery: v => { state.dissFieldQuery = v; },
     zeroText: "0",
    },
   };

   function updateFieldCount(key) {
    const cfg = fieldMetaMap[key];
    if (!cfg) return;
    const el = bodyEl.querySelector(`[data-field-count="${key}"]`);
    if (el) el.textContent = cfg.set.size > 0 ? String(cfg.set.size) : cfg.zeroText;
   }

   function refreshFieldRows(key) {
    const cfg = fieldMetaMap[key];
    if (!cfg) return;
    const rowsEl = bodyEl.querySelector(`[data-field-rows="${key}"]`);
    if (rowsEl) rowsEl.innerHTML = renderFieldChecklistRows(cfg.fields(), cfg.set, key, cfg.getQuery());
    updateFieldCount(key);
   }

   bodyEl.querySelectorAll("[data-field-search]").forEach(inp => {
    inp.addEventListener("input", () => {
     const key = inp.dataset.fieldSearch;
     const cfg = fieldMetaMap[key];
     if (!cfg) return;
     cfg.setQuery(inp.value);
     refreshFieldRows(key);
    });
   });

   bodyEl.querySelectorAll("[data-field-rows]").forEach(container => {
    container.addEventListener("change", e => {
     const cb = e.target.closest("[data-field-cb]");
     if (!cb) return;
     const key = cb.dataset.fieldCb;
     const name = cb.dataset.fieldName;
     const cfg = fieldMetaMap[key];
     if (!cfg || !name) return;
     if (cb.checked) cfg.set.add(name);
     else cfg.set.delete(name);
     const row = cb.closest(".gw-field-list-row");
     if (row) row.classList.toggle("is-checked", cb.checked);
     updateFieldCount(key);
    });
   });

   bodyEl.querySelectorAll("[data-field-all]").forEach(btn => {
    btn.addEventListener("click", () => {
     const key = btn.dataset.fieldAll;
     const cfg = fieldMetaMap[key];
     if (!cfg) return;
     filterFields(cfg.fields(), cfg.getQuery()).forEach(f => cfg.set.add(f.name));
     refreshFieldRows(key);
    });
   });

   bodyEl.querySelectorAll("[data-field-clear]").forEach(btn => {
    btn.addEventListener("click", () => {
     const key = btn.dataset.fieldClear;
     const cfg = fieldMetaMap[key];
     if (!cfg) return;
     const q = String(cfg.getQuery() || "").trim();
     if (q) {
      filterFields(cfg.fields(), q).forEach(f => cfg.set.delete(f.name));
     } else {
      cfg.set.clear();
     }
     refreshFieldRows(key);
    });
   });
   bodyEl.querySelectorAll("[data-sep]").forEach(btn => {
    btn.addEventListener("click", () => {
     state.separateDisjoint = btn.dataset.sep === "1";
     renderBody();
    });
   });
   bodyEl.querySelectorAll("[data-addlayer]").forEach(cb => {
    cb.addEventListener("change", () => {
     const id = cb.dataset.addlayer;
     if (cb.checked) state.additionalLayerIds.add(id);
     else state.additionalLayerIds.delete(id);
     renderBody();
    });
   });
   bodyEl.querySelectorAll("[data-useov]").forEach(btn => {
    btn.addEventListener("click", () => {
     state.useOverlays = btn.dataset.useov === "1";
     renderBody();
    });
   });
   bodyEl.querySelectorAll("[data-multiov]").forEach(cb => {
    cb.addEventListener("change", () => {
     const id = cb.dataset.multiov;
     if (cb.checked) state.multiOverlayIds.add(id);
     else state.multiOverlayIds.delete(id);
     renderBody();
    });
   });
   bodyEl.querySelectorAll("[data-outmode]").forEach(btn => {
    btn.addEventListener("click", () => {
     state.outputMode = btn.dataset.outmode === "temp" ? "temp" : "file";
     renderBody();
    });
   });
   bodyEl.querySelector('[data-bind="outputFormat"]')?.addEventListener("change", e => {
    state.outputPath = replacePathExt(state.outputPath, e.target.value);
    renderBody();
   });
   bodyEl.querySelector('[data-bind="outputPath"]')?.addEventListener("input", e => {
    state.outputPath = e.target.value;
    e.target.setAttribute("data-gw-tip-desc", state.outputPath || "");
   });
   bodyEl.querySelector('[data-bind="overwrite"]')?.addEventListener("change", e => { state.overwrite = e.target.checked; });
   bodyEl.querySelector('[data-act="pick-output"]')?.addEventListener("click", async () => {
    const picked = await pickSavePath(state.outputPath, "选择输出文件");
    if (picked) { state.outputPath = picked; renderBody(); }
   });
  }

  function setRunning(flag) {
   state.running = flag;
   runBtn.disabled = flag;
   runBtn.textContent = flag ? "分析中..." : "开始分析";
   cancelBtn.textContent = flag ? "取消任务" : "关闭";
  }

  async function cancelOrClose() {
   if (state.running && state.taskId) {
    try {
     await api(`/api/tasks/${encodeURIComponent(state.taskId)}/cancel`, { method: "POST" });
     showStatus("info", "正在取消任务...");
    } catch (err) {
     toast("取消任务失败：" + (err?.message || err), true);
    }
    return;
   }
   if (state.pollTimer) clearInterval(state.pollTimer);
   closeActiveDialog();
  }

  closeBtn.addEventListener("click", cancelOrClose);
  cancelBtn.addEventListener("click", cancelOrClose);

  runBtn.addEventListener("click", async () => {
   if (state.running) return;
   const inLayer = layerById(state.inputLayerId);
   const payload = {
    mode: state.mode,
    documentId: window.GWDocuments?.activeId || "map",
    inputPath: inLayer.sourcePath,
    inputLayer: inLayer.sourceLayer || null,
    selectedOnly: state.selectedOnly,
    selectedFids: state.selectedOnly ? getSelectedFids(inLayer) : null,
    outputMode: state.outputMode,
    outputPath: state.outputMode === "temp" ? "" : (state.outputPath || "").trim(),
    overwrite: state.outputMode === "temp" ? true : state.overwrite,
   };

   if (isPair) {
    const ovLayer = layerById(state.overlayLayerId);
    payload.overlayPath = ovLayer.sourcePath;
    payload.overlayLayer = ovLayer.sourceLayer || null;
    payload.overlaySelectedOnly = state.overlaySelectedOnly;
    payload.overlaySelectedFids = state.overlaySelectedOnly ? getSelectedFids(ovLayer) : null;
    if (meta.keepFields) {
     payload.inputFields = Array.from(state.selectedInputFields);
     payload.overlayFields = Array.from(state.selectedOverlayFields);
    }
   } else if (state.mode === "dissolve") {
    payload.additionalLayers = Array.from(state.additionalLayerIds)
     .map(id => layerById(id))
     .filter(l => l && l.id !== inLayer.id)
     .map(l => ({ path: l.sourcePath, layer: l.sourceLayer || null }));
    payload.dissolveFields = Array.from(state.dissolveFields);
    payload.separateDisjoint = state.separateDisjoint;
   } else if (meta.multiOverlay) {
    payload.useOverlays = state.useOverlays;
    payload.overlays = state.useOverlays
     ? Array.from(state.multiOverlayIds)
      .map(id => layerById(id))
      .filter(Boolean)
      .map(l => ({ path: l.sourcePath, layer: l.sourceLayer || null }))
     : [];
   }

   setRunning(true);
   showStatus("progress", `正在提交${meta.title}任务...`, 5);
   try {
    const resp = await api("/api/tasks", {
     method: "POST",
     data: { kind: "vector_overlay", params: payload },
    });
    const taskId = resp?.task?.id;
    if (!taskId) throw Error("服务端未返回有效任务编号");
    state.taskId = taskId;

    state.pollTimer = setInterval(async () => {
     try {
      const statusResp = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
      const t = statusResp?.task || statusResp;
      if (!t) return;
      if (t.status === "queued" || t.status === "running") {
       showStatus("progress", t.message || `正在执行${meta.title}...`, t.progress ?? 30);
       return;
      }
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      state.taskId = null;
      setRunning(false);

      if (t.status === "completed") {
       const res = t.result || {};
       const msg = `${meta.title}完成：输入 ${res.inputCount ?? 0} 个，生成 ${res.outputCount ?? 0} 个要素（耗时 ${res.elapsedMs ?? 0} ms）`;
       showStatus("ok", msg);
       toast(msg);
       window.GWDiagnostics?.emit?.("web.ui", "INFO", "OVERLAY_COMPLETED", msg, { mode: state.mode, count: res.outputCount });
       if (state.addToMap && res.outputPath && window.GWSystem?.loadFile) {
        const outExt = currentExt(res.outputPath);
        if (NON_MAP_EXTS.has(outExt)) {
         toast(`已导出 ${outExt.toUpperCase()} 文件：${res.outputPath}`);
        } else {
         try {
          await window.GWSystem.loadFile(res.outputPath);
         } catch (loadErr) {
          toast("成果已生成，但自动加载到地图失败：" + (loadErr?.message || loadErr), true);
         }
        }
       }
      } else if (t.status === "cancelled") {
       showStatus("info", "任务已取消");
       toast(`${meta.title}已取消`);
      } else {
       const errMsg = t.error || t.message || `${meta.title}失败`;
       showStatus("error", errMsg);
       toast(errMsg, true);
       window.GWDiagnostics?.emit?.("web.ui", "ERROR", "OVERLAY_FAILED", errMsg, { mode: state.mode });
      }
     } catch (pollErr) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      state.taskId = null;
      setRunning(false);
      showStatus("error", "轮询任务状态失败：" + (pollErr?.message || pollErr));
     }
    }, 260);
   } catch (err) {
    setRunning(false);
    const errMsg = err?.message || String(err);
    showStatus("error", errMsg);
    toast(errMsg, true);
    window.GWDiagnostics?.emit?.("web.ui", "ERROR", "OVERLAY_SUBMIT_FAILED", errMsg, { mode: state.mode });
   }
  });

  renderBody();
  refreshInputMeta();
  if (isPair) refreshOverlayMeta();
 }

 function handle(commandId) {
  const mode = CMD_TO_MODE[commandId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisOverlay = {
  handle,
  open: openDialog,
  close: closeActiveDialog,
 };
})();
