/* ZEROGIS Extraction Analysis (分析 -> 提取分析)
 * Implements 5 tools using ZEROGIS Design System v1.8 tokens & dialog chrome:
 * - gis.ref-analysis.g1-a1: 条件提取 (condition)
 * - gis.ref-analysis.g1-a2: 位置提取 (location)
 * - gis.ref-analysis.g1-a3: 范围提取 (extent)
 * - gis.ref-analysis.g1-a4: 按表达式提取 (expression)
 * - gis.ref-analysis.g1-a5: 按距离提取 (distance)
 */
(function(){
 "use strict";

 const CMD_TO_MODE = {
  "gis.ref-analysis.g1-a1": "condition",
  "gis.ref-analysis.g1-a2": "location",
  "gis.ref-analysis.g1-a3": "extent",
  "gis.ref-analysis.g1-a4": "expression",
  "gis.ref-analysis.g1-a5": "distance",
 };

 const MODE_META = {
  condition: {
   title: "条件提取",
   subtitle: "按属性字段与条件规则筛选要素，支持样本值速填与双输出",
   suffix: "_condition",
   cmdId: "gis.ref-analysis.g1-a1",
   icon: '<svg viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
  },
  location: {
   title: "位置提取",
   subtitle: "按空间拓扑关系提取与参考图层满足指定谓词的要素",
   suffix: "_location",
   cmdId: "gis.ref-analysis.g1-a2",
   icon: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="12" height="12" rx="2"/><rect x="9" y="9" width="12" height="12" rx="2"/></svg>',
  },
  extent: {
   title: "范围提取",
   subtitle: "按地图视口、图层范围或自定义矩形边界提取或裁剪要素",
   suffix: "_extent",
   cmdId: "gis.ref-analysis.g1-a3",
   icon: '<svg viewBox="0 0 24 24"><path d="M4 9V5a1 1 0 0 1 1-1h4"/><path d="M15 4h4a1 1 0 0 1 1 1v4"/><path d="M20 15v4a1 1 0 0 1-1 1h-4"/><path d="M9 20H5a1 1 0 0 1-1-1v-4"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>',
  },
  expression: {
   title: "按表达式提取",
   subtitle: "使用字段、逻辑与内置函数表达式筛选要素，支持双输出",
   suffix: "_expression",
   cmdId: "gis.ref-analysis.g1-a4",
   icon: '<svg viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  },
  distance: {
   title: "按距离提取",
   subtitle: "提取与参考图层平面距离小于等于指定阈值的要素",
   suffix: "_distance",
   cmdId: "gis.ref-analysis.g1-a5",
   icon: '<svg viewBox="0 0 24 24"><path d="M21 6H3"/><path d="M6 3v6"/><path d="M18 3v6"/><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M9 17h6"/></svg>',
  },
 };

 const CONDITION_OP_GROUPS = [
  {
   group: "比较运算",
   items: [
    { value: "eq", label: "等于 (=)", sym: "=" },
    { value: "ne", label: "不等于 (≠)", sym: "!=" },
    { value: "gt", label: "大于 (>)", sym: ">" },
    { value: "ge", label: "大于等于 (≥)", sym: ">=" },
    { value: "lt", label: "小于 (<)", sym: "<" },
    { value: "le", label: "小于等于 (≤)", sym: "<=" },
   ],
  },
  {
   group: "文本匹配",
   items: [
    { value: "contains", label: "包含", sym: "CONTAINS" },
    { value: "not_contains", label: "不包含", sym: "NOT CONTAINS" },
    { value: "starts_with", label: "始于", sym: "STARTS WITH" },
   ],
  },
  {
   group: "空值判断",
   items: [
    { value: "is_null", label: "为空", sym: "IS NULL" },
    { value: "is_not_null", label: "不为空", sym: "IS NOT NULL" },
   ],
  },
 ];

 const CONDITION_OP_MAP = Object.fromEntries(
  CONDITION_OP_GROUPS.flatMap(g => g.items.map(i => [i.value, i]))
 );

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

 const PREDICATES = [
  { id: "intersects", label: "任意相交" },
  { id: "contains", label: "包含" },
  { id: "disjoint", label: "不相交" },
  { id: "equals", label: "相等" },
  { id: "touches", label: "接触" },
  { id: "overlaps", label: "重叠" },
  { id: "within", label: "位于内部" },
  { id: "crosses", label: "交叉" },
 ];

 const EXPR_TOKENS = [
  "=", "!=", ">", ">=", "<", "<=", "AND", "OR", "NOT",
  "LIKE", "ILIKE", "IN ()", "IS NULL", "IS NOT NULL",
  "$area", "$length", "$id", "length()", "upper()", "lower()",
 ];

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
  const rawName = (layer.sourceLayer || layer.name || "extract").replace(/[\\/:*?"<>|]/g, "_");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(8, 14);
  const base = `${rawName}${suffix}_${stamp}${ext}`;
  return dir ? `${dir}\\${base}` : base;
 }

 function replacePathExt(pathStr, newExt) {
  const s = String(pathStr || "").trim();
  if (!s) return s;
  const re = /\.(gpkg|gdb|shp|geojson|json|fgb|sqlite|kml|gml|tab|dxf|csv|xlsx)$/i;
  if (re.test(s)) {
   return s.replace(re, newExt);
  }
  return s + newExt;
 }

 function currentExt(pathStr) {
  const m = String(pathStr || "").trim().match(/(\.[a-z0-9]+)$/i);
  const raw = m ? m[1].toLowerCase() : ".gpkg";
  if (raw === ".json") return ".geojson";
  return ALL_OUTPUT_EXTS.has(raw) ? raw : ".gpkg";
 }

 function getMapViewportExtent() {
  const map = g()?.state?.map;
  if (!map || typeof map.getBounds !== "function") return null;
  const b = map.getBounds();
  if (!b) return null;
  const west = typeof b.getWest === "function" ? b.getWest() : null;
  const south = typeof b.getSouth === "function" ? b.getSouth() : null;
  const east = typeof b.getEast === "function" ? b.getEast() : null;
  const north = typeof b.getNorth === "function" ? b.getNorth() : null;
  if ([west, south, east, north].every(Number.isFinite)) {
   return [west, south, east, north];
  }
  return null;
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
  const baseName = raw ? raw.split(/[\\/]/).pop() : "extracted.gpkg";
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
     defaultName: defaultStem || "extracted",
     defaultExt,
     formats,
     initialPath,
     workspaceOnly: false,
    });
    return typeof picked === "string" && picked ? picked : (picked?.path || null);
   }
   return null;
  } catch (err) {
   window.GWDiagnostics?.emit?.("web.ui", "WARNING", "EXTRACT_PICK_PATH_CANCEL", String(err?.message || err));
   return null;
  }
 }

 function formatConditionRule(field, operator, value, fieldType) {
  if (!field) return { text: "请选择属性字段", incomplete: true };
  const opInfo = CONDITION_OP_MAP[operator] || { sym: operator };
  const needVal = !["is_null", "is_not_null"].includes(operator);
  if (!needVal) {
   return { text: `"${field}" ${opInfo.sym}`, incomplete: false };
  }
  const raw = String(value ?? "").trim();
  if (!raw) {
   return { text: `"${field}" ${opInfo.sym} ?`, incomplete: true };
  }
  const isNumeric = /^(Integer|Integer64|Real)$/i.test(fieldType || "") && /^-?\d+(\.\d+)?$/.test(raw);
  const literal = isNumeric ? raw : `'${raw.replace(/'/g, "''")}'`;
  return { text: `"${field}" ${opInfo.sym} ${literal}`, incomplete: false };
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
   toast("当前地图没有可用的本地矢量图层，请先加载矢量数据后再执行提取分析", true);
   return;
  }

  closeActiveDialog();
  window.GWInteraction?.dialogOpened?.(meta.cmdId);

  const curActiveId = g()?.state?.layer?.id || g()?.state?.activeId;
  const activeLayer = layers.find(l => l.id === curActiveId) || layers.find(l => Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers[0];
  const defaultRef = layers.find(l => l.id !== activeLayer.id && Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers.find(l => l.id !== activeLayer.id) || activeLayer;

  const state = {
   mode,
   inputLayerId: activeLayer.id,
   selectedOnly: false,
   refLayerId: defaultRef.id,
   refSelectedOnly: false,
   inputMeta: null,
   refMeta: null,
   // condition
   field: "",
   operator: "eq",
   value: "",
   sampleOpen: false,
   sampleQuery: "",
   sampleItems: [],
   sampleTotalUnique: 0,
   sampleMatchedUnique: 0,
   sampleHasMore: false,
   sampleTruncated: false,
   loadingSamples: false,
   loadingMoreSamples: false,
   sampleSearchTimer: null,
   sampleReqSeq: 0,
   // location
   predicates: new Set(["intersects"]),
   // extent
   extentSource: "canvas",
   extentLayerId: defaultRef.id,
   extentCoords: getMapViewportExtent() || [0, 0, 1, 1],
   extentCrs: "EPSG:4326",
   clip: false,
   // expression
   expression: "",
   exprStatus: null,
   exprFieldQuery: "",
   // distance
   distanceMode: "fixed",
   distance: "100",
   distanceExpression: "",
   distFieldQuery: "",
   // output
   outputMode: "file",
   outputPath: suggestOutputPath(activeLayer, meta.suffix, ".gpkg"),
   failOutputPath: "",
   overwrite: false,
   addToMap: true,
   // task runtime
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
       <div class="gw-mini-label">EXTRACTION ANALYSIS · 提取分析</div>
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
      <button type="button" class="gw-btn gw-primary" data-act="run">开始提取</button>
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

  function renderInsertFieldRows(fields, query, insertAttr) {
   const q = String(query || "").trim().toLowerCase();
   const list = q ? fields.filter(f => {
    const name = String(f.name || "").toLowerCase();
    const typ = String(f.typeName || f.type || "").toLowerCase();
    return name.includes(q) || typ.includes(q);
   }) : fields;
   if (!list.length) {
    return `<div class="gw-extract-uv-empty">未找到匹配“${esc(String(query || "").trim())}”的字段</div>`;
   }
   return list.map(f => {
    const typeText = f.typeName || f.type || "";
    return `<button type="button" class="gw-field-list-row" ${insertAttr}="${esc(`"${f.name}"`)}">
     <span class="gw-extract-uv-dot" aria-hidden="true"></span>
     <span class="gw-field-list-name" data-gw-tip-desc="${esc(f.name)}">${esc(f.name)}</span>
     ${typeText ? `<span class="gw-field-list-type">${esc(typeText)}</span>` : ""}
    </button>`;
   }).join("");
  }

  function renderInsertFieldList(fields, query, key, insertAttr) {
   if (!fields.length) {
    return `<div class="gw-field-list-panel"><div class="gw-extract-uv-empty">暂无可用字段</div></div>`;
   }
   return `<div class="gw-field-list-panel" data-extract-field-panel="${esc(key)}">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-extract-field-search="${esc(key)}" value="${esc(query)}" placeholder="搜索字段，点击插入表达式…（共 ${fields.length} 个）" />
    </div>
    <div class="gw-field-list-body is-compact" data-extract-field-rows="${esc(key)}">
     ${renderInsertFieldRows(fields, query, insertAttr)}
    </div>
   </div>`;
  }

  function renderBody() {
   const inLayer = layerById(state.inputLayerId);
   const inSelCount = getSelectedFids(inLayer).length;
   const inFields = state.inputMeta?.fields || [];
   const inCrs = state.inputMeta?.crs;

   if (state.mode === "condition" && inFields.length && !inFields.some(f => f.name === state.field)) {
    state.field = inFields[0].name;
    resetSamples();
   }

   let modeHtml = "";

   if (state.mode === "condition") {
    const needValue = !["is_null", "is_not_null"].includes(state.operator);
    const curFieldObj = inFields.find(f => f.name === state.field);
    const rule = formatConditionRule(state.field, state.operator, state.value, curFieldObj?.type);

    const sampleHtml = state.sampleOpen ? `
     <div class="gw-extract-uv-panel">
      <div class="gw-extract-uv-head">
       <span data-slot="uv-summary">${esc(formatSampleSummary())}</span>
       <button type="button" class="gw-extract-fmt-pill" data-act="close-samples">收起</button>
      </div>
      <div class="gw-extract-uv-search-row">
       <input type="search" class="gw-extract-uv-search" data-bind="sampleQuery" value="${esc(state.sampleQuery)}" placeholder="搜索唯一值（支持大数据量即时过滤）…" autocomplete="off" />
      </div>
      <div class="gw-extract-uv-list" data-slot="uv-list" role="listbox" aria-label="字段唯一值列表">
       ${renderSampleListInnerHtml()}
      </div>
     </div>` : "";

    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">筛选条件</span>
       <div class="gw-extract-badges">
        <span class="gw-extract-badge">${inFields.length} 个属性字段</span>
       </div>
      </div>
      <div class="gw-extract-cond-row">
       <label class="gw-field">
        <span>属性字段</span>
        <select data-bind="field">
         ${inFields.length
          ? inFields.map(f => `<option value="${esc(f.name)}" ${f.name === state.field ? "selected" : ""}>${esc(f.name)} [${esc(f.type)}]</option>`).join("")
          : `<option value="">正在读取字段...</option>`}
        </select>
       </label>
       <label class="gw-field">
        <span>条件运算符</span>
        <select data-bind="operator">
         ${CONDITION_OP_GROUPS.map(grp => `
          <optgroup label="${esc(grp.group)}">
           ${grp.items.map(o => `<option value="${esc(o.value)}" ${o.value === state.operator ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </optgroup>`).join("")}
        </select>
       </label>
      </div>
      ${needValue ? `
       <label class="gw-field">
        <span>比较值</span>
        <div class="gw-extract-val-row">
         <input type="text" data-bind="value" value="${esc(state.value)}" placeholder="输入匹配值，或点击右侧读取唯一样本值" />
         <button type="button" class="gw-btn" data-act="load-samples" ${state.loadingSamples || !state.field ? "disabled" : ""}>${state.loadingSamples ? "读取中..." : "获取唯一值"}</button>
        </div>
       </label>
       ${sampleHtml}` : ""}
      <div class="gw-extract-rule-bar ${rule.incomplete ? "is-incomplete" : ""}" data-slot="rule-bar">
       <span class="gw-extract-rule-label">规则</span>
       <code class="gw-extract-rule-code" data-slot="rule-code">${esc(rule.text)}</code>
      </div>
     </div>`;
   } else if (state.mode === "location") {
    const refLayer = layerById(state.refLayerId);
    const refSelCount = getSelectedFids(refLayer).length;
    const refCrs = state.refMeta?.crs;
    const diffCrs = inCrs?.valid && refCrs?.valid && inCrs.name !== refCrs.name;
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">参考图层</span>
       <div class="gw-extract-badges">
        ${refCrs?.name ? `<span class="gw-extract-badge">${esc(refCrs.name)}</span>` : ""}
       </div>
      </div>
      <label class="gw-field">
       <select data-bind="refLayerId">${layerOptionsHtml(state.refLayerId)}</select>
      </label>
      <label class="gw-extract-check ${refSelCount === 0 ? "is-muted" : ""}">
       <input type="checkbox" data-bind="refSelectedOnly" ${state.refSelectedOnly ? "checked" : ""} ${refSelCount === 0 ? "disabled" : ""} />
       <span>仅使用参考图层已选要素（当前已选 ${refSelCount} 个）</span>
      </label>
      ${diffCrs ? `<div class="gw-extract-warn">参考图层坐标系（${esc(refCrs.name)}）与输入图层不同，执行时将自动重投影至输入图层坐标系。</div>` : ""}
     </div>
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">空间关系谓词</span>
       <span class="gw-extract-badge">可多选 · 满足任一即提取</span>
      </div>
      <div class="gw-extract-chip-grid">
       ${PREDICATES.map(p => `<button type="button" class="gw-extract-chip ${state.predicates.has(p.id) ? "is-active" : ""}" data-pred="${esc(p.id)}">${esc(p.label)}</button>`).join("")}
      </div>
     </div>`;
   } else if (state.mode === "extent") {
    const [xmin, ymin, xmax, ymax] = state.extentCoords;
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">提取范围</span>
       <span class="gw-extract-badge">${esc(state.extentCrs === "INPUT" ? (inCrs?.name || "输入图层坐标系") : state.extentCrs)}</span>
      </div>
      <div class="gw-extract-seg">
       <button type="button" class="${state.extentSource === "canvas" ? "is-active" : ""}" data-extsrc="canvas">当前地图视口</button>
       <button type="button" class="${state.extentSource === "layer" ? "is-active" : ""}" data-extsrc="layer">使用图层范围</button>
       <button type="button" class="${state.extentSource === "manual" ? "is-active" : ""}" data-extsrc="manual">手动输入坐标</button>
      </div>
      ${state.extentSource === "layer" ? `
       <label class="gw-field">
        <span>参考范围图层</span>
        <select data-bind="extentLayerId">${layerOptionsHtml(state.extentLayerId)}</select>
       </label>` : ""}
      <div class="gw-extract-bbox-grid">
       <label class="gw-field"><span>最小 X (xmin)</span><input type="number" step="any" data-bbox="0" value="${esc(xmin)}" ${state.extentSource === "manual" ? "" : "readonly"} /></label>
       <label class="gw-field"><span>最大 X (xmax)</span><input type="number" step="any" data-bbox="2" value="${esc(xmax)}" ${state.extentSource === "manual" ? "" : "readonly"} /></label>
       <label class="gw-field"><span>最小 Y (ymin)</span><input type="number" step="any" data-bbox="1" value="${esc(ymin)}" ${state.extentSource === "manual" ? "" : "readonly"} /></label>
       <label class="gw-field"><span>最大 Y (ymax)</span><input type="number" step="any" data-bbox="3" value="${esc(ymax)}" ${state.extentSource === "manual" ? "" : "readonly"} /></label>
      </div>
      <div class="gw-extract-inline-opts">
       <label class="gw-extract-check">
        <input type="radio" name="gw-extract-clip" value="0" ${!state.clip ? "checked" : ""} />
        <span>保留完整要素</span>
       </label>
       <label class="gw-extract-check">
        <input type="radio" name="gw-extract-clip" value="1" ${state.clip ? "checked" : ""} />
        <span>裁剪到范围边界</span>
       </label>
      </div>
     </div>`;
   } else if (state.mode === "expression") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">筛选表达式</span>
       <button type="button" class="gw-extract-fmt-pill" data-act="validate-expr">校验语法</button>
      </div>
      <label class="gw-field">
       <textarea data-bind="expression" placeholder='示例："area" > 1000 AND "type" = '\''耕地'\'''>${esc(state.expression)}</textarea>
      </label>
      <div class="gw-field">
       <span>字段列表（点击插入）</span>
       ${renderInsertFieldList(inFields, state.exprFieldQuery, "expr", "data-insert")}
      </div>
      <div class="gw-extract-token-bar">
       ${EXPR_TOKENS.map(t => `<button type="button" class="gw-extract-token" data-insert="${esc(t)}">${esc(t)}</button>`).join("")}
      </div>
      ${state.exprStatus ? `<div class="${state.exprStatus.valid ? "gw-extract-ok" : "gw-extract-err"}">${esc(state.exprStatus.message)}</div>` : ""}
     </div>`;
   } else if (state.mode === "distance") {
    const refLayer = layerById(state.refLayerId);
    const refSelCount = getSelectedFids(refLayer).length;
    const refCrs = state.refMeta?.crs;
    const unitLabel = inCrs?.unit || "图层单位";
    const diffCrs = inCrs?.valid && refCrs?.valid && inCrs.name !== refCrs.name;
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">参考图层</span>
       <div class="gw-extract-badges">
        ${refCrs?.name ? `<span class="gw-extract-badge">${esc(refCrs.name)}</span>` : ""}
       </div>
      </div>
      <label class="gw-field">
       <select data-bind="refLayerId">${layerOptionsHtml(state.refLayerId)}</select>
      </label>
      <label class="gw-extract-check ${refSelCount === 0 ? "is-muted" : ""}">
       <input type="checkbox" data-bind="refSelectedOnly" ${state.refSelectedOnly ? "checked" : ""} ${refSelCount === 0 ? "disabled" : ""} />
       <span>仅使用参考图层已选要素（当前已选 ${refSelCount} 个）</span>
      </label>
      ${diffCrs ? `<div class="gw-extract-warn">参考图层坐标系（${esc(refCrs.name)}）与输入图层不同，将自动转换至输入图层坐标系计算平面距离。</div>` : ""}
     </div>
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">距离阈值（平面距离 &le;）</span>
       <span class="gw-extract-badge">单位：${esc(unitLabel)}</span>
      </div>
      <div class="gw-extract-seg">
       <button type="button" class="${state.distanceMode === "fixed" ? "is-active" : ""}" data-dmode="fixed">固定距离</button>
       <button type="button" class="${state.distanceMode === "expression" ? "is-active" : ""}" data-dmode="expression">按字段或表达式</button>
      </div>
      ${state.distanceMode === "fixed" ? `
       <label class="gw-field">
        <span>最大距离（${esc(unitLabel)}）</span>
        <input type="number" step="any" min="0" data-bind="distance" value="${esc(state.distance)}" />
       </label>` : `
       <label class="gw-field">
        <span>距离表达式（结果须为非负数值，单位：${esc(unitLabel)}）</span>
        <input type="text" data-bind="distanceExpression" value="${esc(state.distanceExpression)}" placeholder='例如："buffer_m" 或 "width" * 2' />
       </label>
       <div class="gw-field">
        <span>字段列表（点击插入）</span>
        ${renderInsertFieldList(inFields, state.distFieldQuery, "dist", "data-insert-dist")}
       </div>`}
      ${inCrs?.isGeographic ? `<div class="gw-extract-warn">提示：输入图层当前为地理坐标系（${esc(inCrs.name)}），距离单位为“度”而非“米”，如需按米提取建议先投影为平面坐标系。</div>` : ""}
     </div>`;
   }

   const dualOutput = state.mode === "condition" || state.mode === "expression";
   const dualLabel = state.mode === "condition" ? "同时导出不符合条件的要素（可选）" : "同时导出不符合表达式的要素（可选）";
   const activeExt = currentExt(state.outputPath);
   const formatOptionsHtml = OUTPUT_FORMAT_GROUPS.map(grp =>
    `<optgroup label="${esc(grp.group)}">${grp.items.map(it =>
     `<option value="${it.ext}" ${activeExt === it.ext ? "selected" : ""}>${esc(it.label)}</option>`
    ).join("")}</optgroup>`
   ).join("");

   bodyEl.innerHTML = `
    <div class="gw-extract-group">
     <div class="gw-extract-group-head">
      <span class="gw-extract-group-title">输入图层</span>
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
      <span>仅提取已选要素（当前已选 ${inSelCount} 个）</span>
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
       <span>${dualOutput ? "符合结果的要素输出路径" : "输出文件路径"}</span>
       <div class="gw-path-row">
        <input type="text" data-bind="outputPath" value="${esc(state.outputPath)}" data-gw-tip-desc="${esc(state.outputPath)}" placeholder="选择或输入输出文件绝对路径" />
        <button type="button" class="gw-btn gw-extract-path-btn" data-act="pick-output">浏览…</button>
       </div>
      </label>
      ${dualOutput ? `
       <details class="gw-extract-details" ${state.failOutputPath ? "open" : ""}>
        <summary>${esc(dualLabel)}</summary>
        <div class="gw-path-row">
         <input type="text" data-bind="failOutputPath" value="${esc(state.failOutputPath)}" data-gw-tip-desc="${esc(state.failOutputPath)}" placeholder="留空则不导出不符合要素" />
         <button type="button" class="gw-btn gw-extract-path-btn" data-act="pick-fail-output">浏览…</button>
        </div>
       </details>` : ""}
      <label class="gw-extract-check">
       <input type="checkbox" data-bind="overwrite" ${state.overwrite ? "checked" : ""} />
       <span>允许覆盖同名输出文件</span>
      </label>` : `
      <div class="gw-extract-info">结果将自动保存为临时 GeoPackage 图层（不覆盖原文件），完成后自动加载到地图。</div>
      ${dualOutput ? `
       <details class="gw-extract-details" ${state.failOutputPath ? "open" : ""}>
        <summary>${esc(dualLabel)}</summary>
        <div class="gw-path-row">
         <input type="text" data-bind="failOutputPath" value="${esc(state.failOutputPath)}" data-gw-tip-desc="${esc(state.failOutputPath)}" placeholder="留空则不导出不符合要素" />
         <button type="button" class="gw-btn gw-extract-path-btn" data-act="pick-fail-output">浏览…</button>
        </div>
       </details>` : ""}`}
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

  function resetSamples() {
   if (state.sampleSearchTimer) {
    clearTimeout(state.sampleSearchTimer);
    state.sampleSearchTimer = null;
   }
   state.sampleOpen = false;
   state.sampleQuery = "";
   state.sampleItems = [];
   state.sampleTotalUnique = 0;
   state.sampleMatchedUnique = 0;
   state.sampleHasMore = false;
   state.sampleTruncated = false;
   state.loadingSamples = false;
   state.loadingMoreSamples = false;
   state.sampleReqSeq += 1;
  }

  function formatSampleSummary() {
   if (state.loadingSamples && !state.sampleItems.length) {
    return `正在扫描字段 “${state.field}” 唯一值...`;
   }
   const totalStr = `${Number(state.sampleTotalUnique).toLocaleString()}${state.sampleTruncated ? "+" : ""}`;
   if (state.sampleQuery.trim()) {
    return `字段 “${state.field}” 唯一值 · 匹配 ${Number(state.sampleMatchedUnique).toLocaleString()} / 共 ${totalStr} 个`;
   }
   return `字段 “${state.field}” 唯一值 · 共 ${totalStr} 个（已显示 ${state.sampleItems.length.toLocaleString()}）`;
  }

  function renderSampleListInnerHtml() {
   if (state.loadingSamples && !state.sampleItems.length) {
    return `<div class="gw-extract-uv-empty">正在读取字段唯一值...</div>`;
   }
   if (!state.sampleItems.length) {
    return `<div class="gw-extract-uv-empty">${state.sampleQuery.trim() ? "没有匹配的唯一值" : "当前字段没有非空样本值"}</div>`;
   }
   const curVal = String(state.value ?? "");
   const rows = state.sampleItems.map(it => {
    const valStr = String(it.value ?? "");
    const active = curVal !== "" && curVal === valStr;
    return `<button type="button" class="gw-extract-uv-item ${active ? "is-active" : ""}" role="option" aria-selected="${active ? "true" : "false"}" data-pick-val="${esc(valStr)}" data-gw-tip-desc="${esc(valStr)}">
     <span class="gw-extract-uv-dot" aria-hidden="true"></span>
     <span class="gw-extract-uv-val">${esc(valStr)}</span>
     <span class="gw-extract-uv-meta">${Number(it.count ?? 1).toLocaleString()} 条</span>
    </button>`;
   }).join("");
   const remaining = Math.max(0, state.sampleMatchedUnique - state.sampleItems.length);
   const moreBtn = state.sampleHasMore
    ? `<button type="button" class="gw-extract-uv-more" data-act="load-more-samples" ${state.loadingMoreSamples ? "disabled" : ""}>${state.loadingMoreSamples ? "正在加载更多..." : `加载更多（剩余 ${remaining.toLocaleString()} 个）`}</button>`
    : "";
   return rows + moreBtn;
  }

  function updateConditionRuleDom() {
   const curFieldObj = (state.inputMeta?.fields || []).find(f => f.name === state.field);
   const rule = formatConditionRule(state.field, state.operator, state.value, curFieldObj?.type);
   const bar = bodyEl.querySelector('[data-slot="rule-bar"]');
   const code = bodyEl.querySelector('[data-slot="rule-code"]');
   if (code) code.textContent = rule.text;
   if (bar) bar.classList.toggle("is-incomplete", rule.incomplete);
   const curVal = String(state.value ?? "");
   bodyEl.querySelectorAll(".gw-extract-uv-item").forEach(btn => {
    const active = curVal !== "" && btn.dataset.pickVal === curVal;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
   });
  }

  function updateSampleListDom() {
   const sumEl = bodyEl.querySelector('[data-slot="uv-summary"]');
   if (sumEl) sumEl.textContent = formatSampleSummary();
   const listEl = bodyEl.querySelector('[data-slot="uv-list"]');
   if (!listEl) return;
   const prevTop = listEl.scrollTop;
   listEl.innerHTML = renderSampleListInnerHtml();
   listEl.scrollTop = prevTop;
  }

  async function refreshInputMeta() {
   const layer = layerById(state.inputLayerId);
   state.inputMeta = null;
   resetSamples();
   try {
    state.inputMeta = await fetchLayerMeta(layer);
    if (state.mode === "extent" && state.extentSource === "layer" && state.extentLayerId === state.inputLayerId && state.inputMeta?.bbox) {
     state.extentCoords = state.inputMeta.bbox.slice();
     state.extentCrs = "INPUT";
    }
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "EXTRACT_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function refreshRefMeta() {
   if (!["location", "distance"].includes(state.mode)) return;
   const layer = layerById(state.refLayerId);
   state.refMeta = null;
   try {
    state.refMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "EXTRACT_REF_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function fetchFieldSamples({ append = false, renderFull = false } = {}) {
   const layer = layerById(state.inputLayerId);
   if (!layer?.sourcePath || !state.field) return;
   const reqSeq = ++state.sampleReqSeq;
   const offset = append ? state.sampleItems.length : 0;
   if (append) {
    state.loadingMoreSamples = true;
    updateSampleListDom();
   } else {
    state.sampleOpen = true;
    state.loadingSamples = true;
    if (renderFull) renderBody();
    else updateSampleListDom();
   }
   try {
    const res = await api("/api/analysis/extract/field-values", {
     method: "POST",
     data: {
      path: layer.sourcePath,
      layer: layer.sourceLayer || null,
      field: state.field,
      query: state.sampleQuery,
      offset,
      limit: 100,
     },
    });
    if (reqSeq !== state.sampleReqSeq) return;
    const incoming = Array.isArray(res?.items)
     ? res.items
     : (Array.isArray(res?.values) ? res.values.map(v => ({ value: v, count: 1 })) : []);
    state.sampleItems = append ? state.sampleItems.concat(incoming) : incoming;
    state.sampleTotalUnique = Number(res?.totalUnique ?? state.sampleItems.length);
    state.sampleMatchedUnique = Number(res?.matchedUnique ?? state.sampleItems.length);
    state.sampleHasMore = !!res?.hasMore;
    state.sampleTruncated = !!res?.truncated;
   } catch (err) {
    if (reqSeq !== state.sampleReqSeq) return;
    toast("读取唯一值失败：" + (err?.message || err), true);
    if (!append) state.sampleItems = [];
   } finally {
    if (reqSeq !== state.sampleReqSeq) return;
    state.loadingSamples = false;
    state.loadingMoreSamples = false;
    if (renderFull) renderBody();
    else updateSampleListDom();
   }
  }

  async function loadFieldSamples() {
   state.sampleQuery = "";
   state.sampleItems = [];
   await fetchFieldSamples({ append: false, renderFull: true });
  }

  async function applyExtentSource(src) {
   state.extentSource = src;
   if (src === "canvas") {
    const vp = getMapViewportExtent();
    if (vp) {
     state.extentCoords = vp.map(v => Number(v.toFixed(6)));
     state.extentCrs = "EPSG:4326";
    }
    renderBody();
   } else if (src === "layer") {
    const lyr = layerById(state.extentLayerId);
    try {
     const m = await fetchLayerMeta(lyr);
     if (m?.bbox) {
      state.extentCoords = m.bbox.map(v => Number(v.toFixed(6)));
      state.extentCrs = m.crs?.wkt || "INPUT";
     }
    } catch (err) {
     toast("读取参考图层范围失败：" + (err?.message || err), true);
    }
    renderBody();
   } else {
    state.extentCrs = "INPUT";
    if (state.inputMeta?.bbox) {
     state.extentCoords = state.inputMeta.bbox.map(v => Number(v.toFixed(6)));
    }
    renderBody();
   }
  }

  function insertIntoText(selector, token, key) {
   const el = bodyEl.querySelector(selector);
   if (!el) return;
   const start = el.selectionStart ?? el.value.length;
   const end = el.selectionEnd ?? el.value.length;
   const pad = start > 0 && !/\s$/.test(el.value.slice(0, start)) ? " " : "";
   const next = el.value.slice(0, start) + pad + token + " " + el.value.slice(end);
   el.value = next;
   state[key] = next;
   el.focus();
   const pos = start + pad.length + token.length + 1;
   el.setSelectionRange(pos, pos);
  }

  function bindBodyEvents() {
   bodyEl.querySelector('[data-bind="inputLayerId"]')?.addEventListener("change", e => {
    state.inputLayerId = e.target.value;
    state.selectedOnly = false;
    state.outputPath = suggestOutputPath(layerById(state.inputLayerId), meta.suffix, currentExt(state.outputPath));
    refreshInputMeta();
   });
   bodyEl.querySelector('[data-bind="selectedOnly"]')?.addEventListener("change", e => { state.selectedOnly = e.target.checked; });
   bodyEl.querySelector('[data-bind="refLayerId"]')?.addEventListener("change", e => {
    state.refLayerId = e.target.value;
    state.refSelectedOnly = false;
    refreshRefMeta();
   });
   bodyEl.querySelector('[data-bind="refSelectedOnly"]')?.addEventListener("change", e => { state.refSelectedOnly = e.target.checked; });
   bodyEl.querySelector('[data-bind="field"]')?.addEventListener("change", e => {
    state.field = e.target.value;
    resetSamples();
    renderBody();
   });
   bodyEl.querySelector('[data-bind="operator"]')?.addEventListener("change", e => { state.operator = e.target.value; renderBody(); });
   bodyEl.querySelector('[data-bind="value"]')?.addEventListener("input", e => {
    state.value = e.target.value;
    updateConditionRuleDom();
   });
   bodyEl.querySelector('[data-act="load-samples"]')?.addEventListener("click", loadFieldSamples);
   bodyEl.querySelector('[data-act="close-samples"]')?.addEventListener("click", () => {
    resetSamples();
    renderBody();
   });
   bodyEl.querySelector('[data-bind="sampleQuery"]')?.addEventListener("input", e => {
    state.sampleQuery = e.target.value;
    if (state.sampleSearchTimer) clearTimeout(state.sampleSearchTimer);
    state.sampleSearchTimer = setTimeout(() => {
     state.sampleSearchTimer = null;
     fetchFieldSamples({ append: false, renderFull: false });
    }, 180);
   });
   const uvListEl = bodyEl.querySelector('[data-slot="uv-list"]');
   if (uvListEl) {
    uvListEl.addEventListener("click", e => {
     const moreBtn = e.target.closest('[data-act="load-more-samples"]');
     if (moreBtn) {
      if (state.sampleHasMore && !state.loadingMoreSamples) {
       fetchFieldSamples({ append: true, renderFull: false });
      }
      return;
     }
     const itemBtn = e.target.closest("[data-pick-val]");
     if (!itemBtn) return;
     state.value = itemBtn.dataset.pickVal;
     const valInput = bodyEl.querySelector('[data-bind="value"]');
     if (valInput) valInput.value = state.value;
     updateConditionRuleDom();
    });
    uvListEl.addEventListener("scroll", () => {
     if (!state.sampleHasMore || state.loadingMoreSamples || state.loadingSamples) return;
     if (uvListEl.scrollTop + uvListEl.clientHeight >= uvListEl.scrollHeight - 40) {
      fetchFieldSamples({ append: true, renderFull: false });
     }
    });
   }
   bodyEl.querySelectorAll("[data-pred]").forEach(btn => {
    btn.addEventListener("click", () => {
     const id = btn.dataset.pred;
     if (state.predicates.has(id)) {
      if (state.predicates.size > 1) state.predicates.delete(id);
     } else {
      state.predicates.add(id);
     }
     renderBody();
    });
   });
   bodyEl.querySelectorAll("[data-extsrc]").forEach(btn => {
    btn.addEventListener("click", () => applyExtentSource(btn.dataset.extsrc));
   });
   bodyEl.querySelector('[data-bind="extentLayerId"]')?.addEventListener("change", e => {
    state.extentLayerId = e.target.value;
    applyExtentSource("layer");
   });
   bodyEl.querySelectorAll("[data-bbox]").forEach(inp => {
    inp.addEventListener("input", () => {
     const idx = Number(inp.dataset.bbox);
     state.extentCoords[idx] = Number(inp.value);
    });
   });
   bodyEl.querySelectorAll('input[name="gw-extract-clip"]').forEach(r => {
    r.addEventListener("change", () => { state.clip = r.value === "1"; });
   });
   bodyEl.querySelector('[data-bind="expression"]')?.addEventListener("input", e => {
    state.expression = e.target.value;
    state.exprStatus = null;
   });
   bodyEl.querySelectorAll(".gw-extract-token-bar [data-insert]").forEach(btn => {
    btn.addEventListener("click", () => insertIntoText('[data-bind="expression"]', btn.dataset.insert, "expression"));
   });
   bodyEl.querySelector('[data-extract-field-rows="expr"]')?.addEventListener("click", e => {
    const btn = e.target.closest("[data-insert]");
    if (btn) insertIntoText('[data-bind="expression"]', btn.dataset.insert, "expression");
   });
   bodyEl.querySelector('[data-extract-field-rows="dist"]')?.addEventListener("click", e => {
    const btn = e.target.closest("[data-insert-dist]");
    if (btn) insertIntoText('[data-bind="distanceExpression"]', btn.dataset.insertDist, "distanceExpression");
   });
   bodyEl.querySelectorAll("[data-extract-field-search]").forEach(inp => {
    inp.addEventListener("input", () => {
     const key = inp.dataset.extractFieldSearch;
     const fields = state.inputMeta?.fields || [];
     if (key === "expr") {
      state.exprFieldQuery = inp.value;
      const rowsEl = bodyEl.querySelector('[data-extract-field-rows="expr"]');
      if (rowsEl) rowsEl.innerHTML = renderInsertFieldRows(fields, state.exprFieldQuery, "data-insert");
     } else if (key === "dist") {
      state.distFieldQuery = inp.value;
      const rowsEl = bodyEl.querySelector('[data-extract-field-rows="dist"]');
      if (rowsEl) rowsEl.innerHTML = renderInsertFieldRows(fields, state.distFieldQuery, "data-insert-dist");
     }
    });
   });
   bodyEl.querySelector('[data-act="validate-expr"]')?.addEventListener("click", async () => {
    const fields = (state.inputMeta?.fields || []).map(f => f.name);
    try {
     const res = await api("/api/analysis/extract/validate-expression", {
      method: "POST",
      data: { expression: state.expression, fields },
     });
     state.exprStatus = {
      valid: !!res.valid,
      message: res.valid ? `语法校验通过（引用字段：${res.fields?.length ? res.fields.join("、") : "无"}）` : `语法错误：${res.error}`,
     };
     renderBody();
    } catch (err) {
     state.exprStatus = { valid: false, message: "校验请求失败：" + (err?.message || err) };
     renderBody();
    }
   });
   bodyEl.querySelectorAll("[data-dmode]").forEach(btn => {
    btn.addEventListener("click", () => { state.distanceMode = btn.dataset.dmode; renderBody(); });
   });
   bodyEl.querySelector('[data-bind="distance"]')?.addEventListener("input", e => { state.distance = e.target.value; });
   bodyEl.querySelector('[data-bind="distanceExpression"]')?.addEventListener("input", e => { state.distanceExpression = e.target.value; });
   bodyEl.querySelectorAll("[data-outmode]").forEach(btn => {
    btn.addEventListener("click", () => {
     state.outputMode = btn.dataset.outmode === "temp" ? "temp" : "file";
     renderBody();
    });
   });
   bodyEl.querySelector('[data-bind="outputFormat"]')?.addEventListener("change", e => {
    const ext = e.target.value;
    state.outputPath = replacePathExt(state.outputPath, ext);
    if (state.failOutputPath.trim()) state.failOutputPath = replacePathExt(state.failOutputPath, ext);
    renderBody();
   });
   bodyEl.querySelector('[data-bind="outputPath"]')?.addEventListener("input", e => {
    state.outputPath = e.target.value;
    e.target.setAttribute("data-gw-tip-desc", state.outputPath || "");
   });
   bodyEl.querySelector('[data-bind="failOutputPath"]')?.addEventListener("input", e => {
    state.failOutputPath = e.target.value;
    e.target.setAttribute("data-gw-tip-desc", state.failOutputPath || "");
   });
   bodyEl.querySelector('[data-bind="overwrite"]')?.addEventListener("change", e => { state.overwrite = e.target.checked; });
   bodyEl.querySelector('[data-act="pick-output"]')?.addEventListener("click", async () => {
    const picked = await pickSavePath(state.outputPath, "选择输出矢量文件");
    if (picked) { state.outputPath = picked; renderBody(); }
   });
   bodyEl.querySelector('[data-act="pick-fail-output"]')?.addEventListener("click", async () => {
    const defFail = state.failOutputPath || suggestOutputPath(layerById(state.inputLayerId), `${meta.suffix}_unmatched`, currentExt(state.outputPath));
    const picked = await pickSavePath(defFail, "选择不符合要素输出文件");
    if (picked) { state.failOutputPath = picked; renderBody(); }
   });
  }

  function setRunning(flag) {
   state.running = flag;
   runBtn.disabled = flag;
   runBtn.textContent = flag ? "提取中..." : "开始提取";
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
   if (state.sampleSearchTimer) clearTimeout(state.sampleSearchTimer);
   closeActiveDialog();
  }

  closeBtn.addEventListener("click", cancelOrClose);
  cancelBtn.addEventListener("click", cancelOrClose);

  runBtn.addEventListener("click", async () => {
   if (state.running) return;
   const inLayer = layerById(state.inputLayerId);
   const refLayer = layerById(state.refLayerId);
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

   if (state.mode === "condition") {
    payload.field = state.field;
    payload.operator = state.operator;
    payload.value = state.value;
    if (state.failOutputPath.trim()) payload.failOutputPath = state.failOutputPath.trim();
   } else if (state.mode === "location") {
    payload.referencePath = refLayer.sourcePath;
    payload.referenceLayer = refLayer.sourceLayer || null;
    payload.referenceSelectedOnly = state.refSelectedOnly;
    payload.referenceSelectedFids = state.refSelectedOnly ? getSelectedFids(refLayer) : null;
    payload.predicates = Array.from(state.predicates);
   } else if (state.mode === "extent") {
    payload.extent = state.extentCoords.map(Number);
    payload.extentCrs = state.extentCrs;
    payload.clip = state.clip;
   } else if (state.mode === "expression") {
    payload.expression = state.expression;
    if (state.failOutputPath.trim()) payload.failOutputPath = state.failOutputPath.trim();
   } else if (state.mode === "distance") {
    payload.referencePath = refLayer.sourcePath;
    payload.referenceLayer = refLayer.sourceLayer || null;
    payload.referenceSelectedOnly = state.refSelectedOnly;
    payload.referenceSelectedFids = state.refSelectedOnly ? getSelectedFids(refLayer) : null;
    payload.distanceMode = state.distanceMode;
    if (state.distanceMode === "fixed") payload.distance = Number(state.distance);
    else payload.distanceExpression = state.distanceExpression;
   }

   setRunning(true);
   showStatus("progress", "正在提交提取分析任务...", 5);
   try {
    const resp = await api("/api/tasks", {
     method: "POST",
     data: { kind: "vector_extract", params: payload },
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
       showStatus("progress", t.message || "正在执行提取分析...", t.progress ?? 30);
       return;
      }
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      state.taskId = null;
      setRunning(false);

      if (t.status === "completed") {
       const res = t.result || {};
       const msg = `${meta.title}完成：扫描 ${res.scannedCount ?? 0} 个，提取 ${res.matchedCount ?? 0} 个${res.failOutputPath ? `，未匹配 ${res.failedCount ?? 0} 个` : ""}（耗时 ${res.elapsedMs ?? 0} ms）`;
       showStatus("ok", msg);
       toast(msg);
       window.GWDiagnostics?.emit?.("web.ui", "INFO", "EXTRACT_COMPLETED", msg, { mode: state.mode, matched: res.matchedCount });
       if (state.addToMap && res.outputPath && window.GWSystem?.loadFile) {
        const outExt = currentExt(res.outputPath);
        if (NON_MAP_EXTS.has(outExt)) {
         toast(`已导出 ${outExt.toUpperCase()} 文件：${res.outputPath}`);
        } else {
         try {
          await window.GWSystem.loadFile(res.outputPath);
          if (res.failOutputPath && (res.failedCount ?? 0) > 0 && !NON_MAP_EXTS.has(currentExt(res.failOutputPath))) {
           await window.GWSystem.loadFile(res.failOutputPath);
          }
         } catch (loadErr) {
          toast("成果已生成，但自动加载到地图失败：" + (loadErr?.message || loadErr), true);
         }
        }
       }
      } else if (t.status === "cancelled") {
       showStatus("info", "任务已取消");
       toast(`${meta.title}已取消`);
      } else {
       const errMsg = t.error || t.message || "提取分析失败";
       showStatus("error", errMsg);
       toast(errMsg, true);
       window.GWDiagnostics?.emit?.("web.ui", "ERROR", "EXTRACT_FAILED", errMsg, { mode: state.mode });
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
    window.GWDiagnostics?.emit?.("web.ui", "ERROR", "EXTRACT_SUBMIT_FAILED", errMsg, { mode: state.mode });
   }
  });

  renderBody();
  refreshInputMeta();
  if (["location", "distance"].includes(mode)) refreshRefMeta();
 }

 function handle(commandId) {
  const mode = CMD_TO_MODE[commandId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisExtract = {
  handle,
  open: openDialog,
  close: closeActiveDialog,
 };
})();
