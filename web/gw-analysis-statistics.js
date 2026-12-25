/**
 * Spatial Statistics dialogs for GeoWorkspaceStudio (分析 -> 空间统计).
 * Covers all 9 concrete spatial statistics operations across 6 Ribbon entries:
 *   g4-a1       -> spatial_join           (空间连接)
 *   g4-a2       -> statistics_by_category (分类统计)
 *   g4-a3.item1 -> summarize_within       (范围内统计)
 *   g4-a3.item2 -> count_points           (面内点计数)
 *   g4-a3.item3 -> sum_line_lengths       (面内线长度汇总)
 *   g4-a3.item4 -> overlap_analysis       (重叠面积与比例)
 *   g4-a4       -> cross_statistics       (交叉统计)
 *   g4-a5       -> zonal_statistics       (分区统计)
 *   g4-a6       -> unique_values          (唯一值统计)
 */
(() => {
 const CMD_TO_MODE = {
  "gis.ref-analysis.g4-a1": "spatial_join",
  "gis.ref-analysis.g4-a2": "statistics_by_category",
  "gis.ref-analysis.g4-a3.item1": "summarize_within",
  "gis.ref-analysis.g4-a3.item2": "count_points",
  "gis.ref-analysis.g4-a3.item3": "sum_line_lengths",
  "gis.ref-analysis.g4-a3.item4": "overlap_analysis",
  "gis.ref-analysis.g4-a4": "cross_statistics",
  "gis.ref-analysis.g4-a5": "zonal_statistics",
  "gis.ref-analysis.g4-a6": "unique_values",
 };

 const MODE_META = {
  spatial_join: {
   cmdId: "gis.ref-analysis.g4-a1",
   title: "空间连接",
   subtitle: "依据空间位置关系将连接图层的属性附加到输入要素，支持 1 对多与面积最大匹配",
   suffix: "_spatial_join",
   needsTarget: true,
   targetLabel: "连接图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="13" width="7" height="7" rx="1.5"/><path d="M10 7.5h2a2 2 0 0 1 2 2v5"/></svg>',
  },
  statistics_by_category: {
   cmdId: "gis.ref-analysis.g4-a2",
   title: "分类统计",
   subtitle: "按字段或表达式分组统计属性值与几何，支持 21 种数值与文本汇总指标",
   suffix: "_category_stats",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7"/><rect x="12" y="6" width="3" height="11"/><rect x="17" y="13" width="3" height="4"/></svg>',
  },
  summarize_within: {
   cmdId: "gis.ref-analysis.g4-a3.item1",
   title: "范围内统计",
   subtitle: "在输入要素范围内汇总连接图层的属性统计指标，输出带汇总字段的要素",
   suffix: "_summarize_within",
   needsTarget: true,
   targetLabel: "汇总统计图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="4,7 12,3 20,8 18,19 6,19"/><circle cx="10" cy="11" r="1.5"/><circle cx="14.5" cy="14" r="1.5"/></svg>',
  },
  count_points: {
   cmdId: "gis.ref-analysis.g4-a3.item2",
   title: "面内点计数",
   subtitle: "统计落入各面要素内的点数量、权重字段合计或唯一类别数",
   suffix: "_count_points",
   needsTarget: true,
   inputLabel: "面图层",
   targetLabel: "点图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><circle cx="15" cy="9" r="1.5"/><circle cx="12" cy="15" r="1.5"/></svg>',
  },
  sum_line_lengths: {
   cmdId: "gis.ref-analysis.g4-a3.item3",
   title: "面内线长度汇总",
   subtitle: "按面要素裁切并汇总相交线的总长度与相交线要素数量",
   suffix: "_sum_lines",
   needsTarget: true,
   inputLabel: "面图层",
   targetLabel: "线图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M5 16L11 9l4 5 4-6"/></svg>',
  },
  overlap_analysis: {
   cmdId: "gis.ref-analysis.g4-a3.item4",
   title: "重叠面积与比例",
   subtitle: "计算输入面图层与多个覆盖面图层的重叠面积（area）及重叠百分比（pc）",
   suffix: "_overlap_stats",
   inputLabel: "输入面图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9.5" cy="12" r="6"/><circle cx="14.5" cy="12" r="6"/></svg>',
  },
  cross_statistics: {
   cmdId: "gis.ref-analysis.g4-a4",
   title: "交叉统计",
   subtitle: "统计分区面内各栅格类别的像元计数，输出 HISTO_<类别值> 字段",
   suffix: "_cross_stats",
   needsRaster: true,
   inputLabel: "分区面图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>',
  },
  zonal_statistics: {
   cmdId: "gis.ref-analysis.g4-a5",
   title: "分区统计",
   subtitle: "按分区面统计栅格像元值，输出计数、合计、均值、最值、标准差等 12 项指标",
   suffix: "_zonal_stats",
   needsRaster: true,
   inputLabel: "分区面图层",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 16v-4M12 16V8M17 16v-6"/></svg>',
  },
  unique_values: {
   cmdId: "gis.ref-analysis.g4-a6",
   title: "唯一值统计",
   subtitle: "提取所选字段的唯一值或唯一组合，输出去重后的属性统计表",
   suffix: "_unique_values",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h14"/><circle cx="18" cy="15" r="3"/></svg>',
  },
 };

 const PREDICATES = [
  { key: "intersects", label: "相交 (Intersects)" },
  { key: "contains", label: "包含 (Contains)" },
  { key: "within", label: "被包含 (Within)" },
  { key: "overlaps", label: "重叠 (Overlaps)" },
  { key: "touches", label: "接触 (Touches)" },
  { key: "crosses", label: "交叉 (Crosses)" },
  { key: "equals", label: "相等 (Equals)" },
  { key: "disjoint", label: "相离 (Disjoint)" },
 ];

 const CAT_METRICS = [
  { key: "records", label: "记录数 (records)", type: "通用" },
  { key: "count", label: "非空计数 (count)", type: "计数" },
  { key: "count_distinct", label: "唯一值数 (count_distinct)", type: "计数" },
  { key: "count_missing", label: "缺失计数 (count_missing)", type: "计数" },
  { key: "sum", label: "总和 (sum)", type: "数值" },
  { key: "mean", label: "平均值 (mean)", type: "数值" },
  { key: "min", label: "最小值 (min)", type: "通用" },
  { key: "max", label: "最大值 (max)", type: "通用" },
  { key: "median", label: "中位数 (median)", type: "数值" },
  { key: "stdev", label: "总体标准差 (stdev)", type: "数值" },
  { key: "stdevsample", label: "样本标准差 (stdevsample)", type: "数值" },
  { key: "range", label: "极差 (range)", type: "数值" },
  { key: "minority", label: "最少数 (minority)", type: "数值" },
  { key: "majority", label: "众数 (majority)", type: "数值" },
  { key: "q1", label: "第一四分位 (q1)", type: "数值" },
  { key: "q3", label: "第三四分位 (q3)", type: "数值" },
  { key: "iqr", label: "四分位距 (iqr)", type: "数值" },
  { key: "min_length", label: "最短文本长度 (min_length)", type: "文本" },
  { key: "max_length", label: "最长文本长度 (max_length)", type: "文本" },
  { key: "concatenate", label: "文本连接 (concatenate)", type: "文本" },
  { key: "concatenate_unique", label: "唯一文本连接 (concatenate_unique)", type: "文本" },
 ];

 const SUMMARIZE_METRICS = [
  { key: "count", label: "非空计数 (count)", type: "通用" },
  { key: "unique", label: "唯一值数 (unique)", type: "通用" },
  { key: "min", label: "最小值 (min)", type: "通用" },
  { key: "max", label: "最大值 (max)", type: "通用" },
  { key: "range", label: "极差 (range)", type: "数值" },
  { key: "sum", label: "总和 (sum)", type: "数值" },
  { key: "mean", label: "平均值 (mean)", type: "数值" },
  { key: "median", label: "中位数 (median)", type: "数值" },
  { key: "stddev", label: "标准差 (stddev)", type: "数值" },
  { key: "minority", label: "最少数 (minority)", type: "数值" },
  { key: "majority", label: "众数 (majority)", type: "数值" },
  { key: "q1", label: "第一四分位 (q1)", type: "数值" },
  { key: "q3", label: "第三四分位 (q3)", type: "数值" },
  { key: "iqr", label: "四分位距 (iqr)", type: "数值" },
  { key: "empty", label: "空值数 (empty)", type: "文本" },
  { key: "filled", label: "非空数 (filled)", type: "文本" },
  { key: "min_length", label: "最短长度 (min_length)", type: "文本" },
  { key: "max_length", label: "最长长度 (max_length)", type: "文本" },
  { key: "mean_length", label: "平均长度 (mean_length)", type: "文本" },
 ];

 const ZONAL_METRICS = [
  { key: "count", label: "像元计数 (count)", type: "计数" },
  { key: "sum", label: "像元合计 (sum)", type: "数值" },
  { key: "mean", label: "平均值 (mean)", type: "数值" },
  { key: "median", label: "中位数 (median)", type: "数值" },
  { key: "stdev", label: "标准差 (stdev)", type: "数值" },
  { key: "min", label: "最小值 (min)", type: "数值" },
  { key: "max", label: "最大值 (max)", type: "数值" },
  { key: "range", label: "极差 (range)", type: "数值" },
  { key: "minority", label: "最少数 (minority)", type: "数值" },
  { key: "majority", label: "众数 (majority)", type: "数值" },
  { key: "variety", label: "唯一值数 (variety)", type: "数值" },
  { key: "variance", label: "方差 (variance)", type: "数值" },
 ];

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

 function getRasterLayers() {
  const layers = g()?.state?.layers || [];
  return layers.filter(l => l && !l.missing && l.kind === "raster" && l.sourcePath);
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
  const rawName = (layer.sourceLayer || layer.name || "stats").replace(/[\\/:*?"<>|]/g, "_");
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

 async function fetchRasterMeta(layer) {
  if (!layer?.sourcePath) return null;
  return await api("/api/analysis/stats/raster-meta", {
   method: "POST",
   data: { path: layer.sourcePath },
  });
 }

 async function pickSavePath(defaultPath, title) {
  const raw = String(defaultPath || "").trim();
  const sep = Math.max(raw.lastIndexOf("\\"), raw.lastIndexOf("/"));
  const initialPath = sep > 0 ? raw.slice(0, sep) : "";
  const baseName = raw ? raw.split(/[\\/]/).pop() : "stats.gpkg";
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
     defaultName: defaultStem || "stats",
     defaultExt,
     formats,
     initialPath,
     workspaceOnly: false,
    });
    return typeof picked === "string" && picked ? picked : (picked?.path || null);
   }
   return null;
  } catch (err) {
   window.GWDiagnostics?.emit?.("web.ui", "WARNING", "STATS_PICK_PATH_CANCEL", String(err?.message || err));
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
   toast("当前地图没有可用的本地矢量图层，请先加载矢量数据后再执行空间统计", true);
   return;
  }
  const rasterLayers = getRasterLayers();
  if (meta.needsRaster && !rasterLayers.length) {
   toast("当前地图没有可用的本地栅格图层，请先加载栅格数据（如 GeoTIFF）后再执行该统计", true);
   return;
  }

  window.GWAnalysisExtract?.close?.();
  window.GWAnalysisOverlay?.close?.();
  window.GWAnalysisProximity?.close?.();
  closeActiveDialog();
  window.GWInteraction?.dialogOpened?.(meta.cmdId);

  const curActiveId = g()?.state?.layer?.id || g()?.state?.activeId;
  const activeLayer = layers.find(l => l.id === curActiveId) || layers.find(l => Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers[0];
  const defaultTarget = layers.find(l => l.id !== activeLayer.id && Number(l.count ?? l.featureCount ?? l.sourceCount ?? 0) > 0) || layers.find(l => l.id !== activeLayer.id) || activeLayer;
  const defaultRaster = rasterLayers[0] || null;

  const state = {
   mode,
   inputLayerId: activeLayer.id,
   selectedOnly: false,
   inputMeta: null,
   // target vector
   targetLayerId: defaultTarget.id,
   targetSelectedOnly: false,
   targetMeta: null,
   // spatial_join & summarize_within
   predicates: new Set(["intersects"]),
   predQuery: "",
   joinMethod: "one_to_many",
   discardNonMatching: false,
   joinFields: new Set(),
   joinFieldQuery: "",
   unmatchedPath: "",
   // statistics_by_category
   groupMode: "fields",
   groupFields: new Set(),
   groupFieldQuery: "",
   groupExpression: "",
   groupExprFieldQuery: "",
   catMethods: new Set(["records", "count", "sum", "mean"]),
   catMethodQuery: "",
   catStatFields: new Set(),
   catStatFieldQuery: "",
   delimiter: "、",
   // summarize_within
   sumFields: new Set(),
   sumFieldQuery: "",
   sumMetrics: new Set(["count", "sum", "mean"]),
   sumMetricQuery: "",
   // count_points
   countMode: "count",
   weightField: "",
   classField: "",
   outputField: "NUMPOINTS",
   // sum_line_lengths
   lenField: "LENGTH",
   countField: "COUNT",
   // overlap_analysis
   overlayLayerIds: new Set(layers.filter(l => l.id !== activeLayer.id).slice(0, 1).map(l => l.id)),
   overlayQuery: "",
   // raster modes (cross_statistics & zonal_statistics)
   rasterLayerId: defaultRaster ? defaultRaster.id : "",
   rasterMeta: null,
   band: 1,
   columnPrefix: mode === "cross_statistics" ? "HISTO_" : "_",
   zonalMetrics: new Set(["count", "sum", "mean", "min", "max"]),
   zonalMetricQuery: "",
   // unique_values
   uniqueFields: new Set(),
   uniqueFieldQuery: "",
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
       <div class="gw-mini-label">SPATIAL STATISTICS · 空间统计</div>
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
      <button type="button" class="gw-btn gw-primary" data-act="run">开始统计</button>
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
  const rasterById = id => rasterLayers.find(l => l.id === id) || rasterLayers[0];

  function layerOptionsHtml(selectedId, list = layers) {
   return list.map(l => {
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

  function filterItems(items, query, getLabel, getType) {
   const q = String(query || "").trim().toLowerCase();
   if (!q) return items;
   return items.filter(it => {
    const a = String(getLabel(it) || "").toLowerCase();
    const b = String(getType ? getType(it) : "").toLowerCase();
    return a.includes(q) || b.includes(q);
   });
  }

  function renderChecklistRows(items, selectedSet, query, listKey, getKey, getLabel, getType) {
   const list = filterItems(items, query, getLabel, getType);
   if (!list.length) {
    return `<div class="gw-extract-uv-empty">未找到匹配“${esc(String(query || "").trim())}”的条目</div>`;
   }
   return list.map(it => {
    const k = getKey(it);
    const label = getLabel(it);
    const typ = getType ? getType(it) : "";
    const checked = selectedSet.has(k);
    return `<label class="gw-field-list-row ${checked ? "is-checked" : ""}">
     <input type="checkbox" data-list-cb="${esc(listKey)}" data-item-key="${esc(k)}" ${checked ? "checked" : ""} />
     <span class="gw-field-list-name" data-gw-tip-desc="${esc(label)}">${esc(label)}</span>
     ${typ ? `<span class="gw-field-list-type">${esc(typ)}</span>` : ""}
    </label>`;
   }).join("");
  }

  function renderChecklistPanel({ listKey, items, selectedSet, query, placeholder, emptyText, getKey, getLabel, getType, compact = false }) {
   if (!items.length) {
    return `<div class="gw-field-list-panel"><div class="gw-extract-uv-empty">${esc(emptyText || "暂无可用条目")}</div></div>`;
   }
   return `<div class="gw-field-list-panel" data-list-panel="${esc(listKey)}">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-list-search="${esc(listKey)}" value="${esc(query)}" placeholder="${esc(placeholder || `搜索…（共 ${items.length} 项）`)}" />
     <div class="gw-field-list-actions">
      <button type="button" class="gw-field-list-btn" data-list-all="${esc(listKey)}">全选</button>
      <button type="button" class="gw-field-list-btn" data-list-clear="${esc(listKey)}">清空</button>
     </div>
    </div>
    <div class="gw-field-list-body ${compact ? "is-compact" : ""}" data-list-rows="${esc(listKey)}">
     ${renderChecklistRows(items, selectedSet, query, listKey, getKey, getLabel, getType)}
    </div>
   </div>`;
  }

  function renderInsertFieldRows(fields, query, key) {
   const list = filterItems(fields, query, f => f.name, f => f.typeName || f.type || "");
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
   return `<div class="gw-field-list-panel" data-stats-ins-panel="${esc(key)}">
    <div class="gw-field-list-toolbar">
     <input type="search" class="gw-field-list-search" data-stats-ins-search="${esc(key)}" value="${esc(query)}" placeholder="搜索字段，点击插入表达式…（共 ${fields.length} 个）" />
    </div>
    <div class="gw-field-list-body is-compact" data-stats-ins-rows="${esc(key)}">
     ${renderInsertFieldRows(fields, query, key)}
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

  // Registry of checklists for uniform event binding
  const listConfigs = () => {
   const inFields = state.inputMeta?.fields || [];
   const tgtFields = state.targetMeta?.fields || [];
   return {
    predicates: {
     items: PREDICATES,
     set: state.predicates,
     getQuery: () => state.predQuery,
     setQuery: v => { state.predQuery = v; },
     getKey: it => it.key,
     getLabel: it => it.label,
     getType: null,
     countSel: '[data-list-count="predicates"]',
     emptyText: "无空间关系选项",
     allLabel: "0",
    },
    joinFields: {
     items: tgtFields,
     set: state.joinFields,
     getQuery: () => state.joinFieldQuery,
     setQuery: v => { state.joinFieldQuery = v; },
     getKey: f => f.name,
     getLabel: f => f.name,
     getType: f => f.typeName || f.type || "",
     countSel: '[data-list-count="joinFields"]',
     emptyText: "连接图层无可用字段",
     allLabel: "全部",
    },
    groupFields: {
     items: inFields,
     set: state.groupFields,
     getQuery: () => state.groupFieldQuery,
     setQuery: v => { state.groupFieldQuery = v; },
     getKey: f => f.name,
     getLabel: f => f.name,
     getType: f => f.typeName || f.type || "",
     countSel: '[data-list-count="groupFields"]',
     emptyText: "输入图层无可用字段",
     allLabel: "0",
    },
    catMethods: {
     items: CAT_METRICS,
     set: state.catMethods,
     getQuery: () => state.catMethodQuery,
     setQuery: v => { state.catMethodQuery = v; },
     getKey: it => it.key,
     getLabel: it => it.label,
     getType: it => it.type,
     countSel: '[data-list-count="catMethods"]',
     emptyText: "无统计指标",
     allLabel: "0",
    },
    catStatFields: {
     items: inFields,
     set: state.catStatFields,
     getQuery: () => state.catStatFieldQuery,
     setQuery: v => { state.catStatFieldQuery = v; },
     getKey: f => f.name,
     getLabel: f => f.name,
     getType: f => f.typeName || f.type || "",
     countSel: '[data-list-count="catStatFields"]',
     emptyText: "输入图层无可用字段",
     allLabel: "0",
    },
    sumFields: {
     items: tgtFields,
     set: state.sumFields,
     getQuery: () => state.sumFieldQuery,
     setQuery: v => { state.sumFieldQuery = v; },
     getKey: f => f.name,
     getLabel: f => f.name,
     getType: f => f.typeName || f.type || "",
     countSel: '[data-list-count="sumFields"]',
     emptyText: "统计图层无可用字段",
     allLabel: "全部",
    },
    sumMetrics: {
     items: SUMMARIZE_METRICS,
     set: state.sumMetrics,
     getQuery: () => state.sumMetricQuery,
     setQuery: v => { state.sumMetricQuery = v; },
     getKey: it => it.key,
     getLabel: it => it.label,
     getType: it => it.type,
     countSel: '[data-list-count="sumMetrics"]',
     emptyText: "无汇总指标",
     allLabel: "全部",
    },
    overlayLayers: {
     items: layers,
     set: state.overlayLayerIds,
     getQuery: () => state.overlayQuery,
     setQuery: v => { state.overlayQuery = v; },
     getKey: l => l.id,
     getLabel: l => l.name,
     getType: l => l.id === state.inputLayerId ? "同输入层" : "矢量",
     countSel: '[data-list-count="overlayLayers"]',
     emptyText: "暂无可选覆盖面图层",
     allLabel: "0",
    },
    zonalMetrics: {
     items: ZONAL_METRICS,
     set: state.zonalMetrics,
     getQuery: () => state.zonalMetricQuery,
     setQuery: v => { state.zonalMetricQuery = v; },
     getKey: it => it.key,
     getLabel: it => it.label,
     getType: it => it.type,
     countSel: '[data-list-count="zonalMetrics"]',
     emptyText: "无分区统计指标",
     allLabel: "0",
    },
    uniqueFields: {
     items: inFields,
     set: state.uniqueFields,
     getQuery: () => state.uniqueFieldQuery,
     setQuery: v => { state.uniqueFieldQuery = v; },
     getKey: f => f.name,
     getLabel: f => f.name,
     getType: f => f.typeName || f.type || "",
     countSel: '[data-list-count="uniqueFields"]',
     emptyText: "输入图层无可用字段",
     allLabel: "0",
    },
   };
  };

  function renderBody() {
   const inLayer = layerById(state.inputLayerId);
   const inSelCount = getSelectedFids(inLayer).length;
   const inFields = state.inputMeta?.fields || [];
   const tgtLayer = meta.needsTarget ? layerById(state.targetLayerId) : null;
   const tgtSelCount = tgtLayer ? getSelectedFids(tgtLayer).length : 0;
   const tgtFields = state.targetMeta?.fields || [];
   const cfgs = listConfigs();

   if (state.mode === "count_points" && tgtFields.length) {
    if (!tgtFields.some(f => f.name === state.weightField)) state.weightField = tgtFields[0].name;
    if (!tgtFields.some(f => f.name === state.classField)) state.classField = tgtFields[0].name;
   }

   const targetGroupHtml = meta.needsTarget ? `
    <div class="gw-extract-group">
     <div class="gw-extract-group-head">
      <span class="gw-extract-group-title">${esc(meta.targetLabel || "目标图层")}</span>
      <div class="gw-extract-badges">
       ${state.targetMeta
        ? `<span class="gw-extract-badge">${Number(state.targetMeta.count ?? 0).toLocaleString()} 要素</span>`
        : `<span class="gw-extract-badge">正在读取元数据...</span>`}
      </div>
     </div>
     <label class="gw-field">
      <select data-bind="targetLayerId">${layerOptionsHtml(state.targetLayerId)}</select>
     </label>
     <label class="gw-extract-check ${tgtSelCount === 0 ? "is-muted" : ""}">
      <input type="checkbox" data-bind="targetSelectedOnly" ${state.targetSelectedOnly ? "checked" : ""} ${tgtSelCount === 0 ? "disabled" : ""} />
      <span>仅使用该图层已选要素（当前已选 ${tgtSelCount} 个）</span>
     </label>
    </div>` : "";

   let modeHtml = "";

   if (state.mode === "spatial_join") {
    modeHtml = targetGroupHtml + `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">空间连接参数</span>
       <span class="gw-extract-badge">已选关系 <b data-list-count="predicates">${state.predicates.size}</b></span>
      </div>
      <div class="gw-field">
       <span>空间关系（满足任一勾选即匹配）</span>
       ${renderChecklistPanel({ listKey: "predicates", ...cfgs.predicates, selectedSet: cfgs.predicates.set, query: state.predQuery, placeholder: "搜索空间关系…", compact: true })}
      </div>
      <label class="gw-field">
       <span>连接方式</span>
       <select data-bind="joinMethod">
        <option value="one_to_many" ${state.joinMethod === "one_to_many" ? "selected" : ""}>一对多（为每个匹配生成独立要素）</option>
        <option value="first" ${state.joinMethod === "first" ? "selected" : ""}>一对一（仅采用首个匹配要素属性）</option>
        <option value="largest_overlap" ${state.joinMethod === "largest_overlap" ? "selected" : ""}>一对一（仅采用最大重叠面积/长度要素）</option>
       </select>
      </label>
      <div class="gw-field">
       <span>保留的连接图层字段（不选默认全部，已选 <b data-list-count="joinFields">${state.joinFields.size > 0 ? state.joinFields.size : "全部"}</b>）</span>
       ${renderChecklistPanel({ listKey: "joinFields", ...cfgs.joinFields, selectedSet: cfgs.joinFields.set, query: state.joinFieldQuery, placeholder: `搜索连接图层字段…（共 ${tgtFields.length} 个）`, compact: true })}
      </div>
      <div class="gw-field">
       <span>未匹配要素处理</span>
       <div class="gw-extract-seg" role="group" aria-label="未匹配要素处理">
        <button type="button" class="${!state.discardNonMatching ? "is-active" : ""}" data-discard="0">保留未匹配要素（属性留空）</button>
        <button type="button" class="${state.discardNonMatching ? "is-active" : ""}" data-discard="1">丢弃未匹配要素</button>
       </div>
      </div>
     </div>`;
   } else if (state.mode === "statistics_by_category") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">分组设置</span>
       <span class="gw-extract-badge">分组方式</span>
      </div>
      <div class="gw-extract-seg" role="group" aria-label="分组方式">
       <button type="button" class="${state.groupMode === "all" ? "is-active" : ""}" data-gmode="all">全图层合并为一组</button>
       <button type="button" class="${state.groupMode === "fields" ? "is-active" : ""}" data-gmode="fields">按字段分组</button>
       <button type="button" class="${state.groupMode === "expression" ? "is-active" : ""}" data-gmode="expression">按表达式分组</button>
      </div>
      ${state.groupMode === "fields" ? `
       <div class="gw-field">
        <span>分组字段（已选 <b data-list-count="groupFields">${state.groupFields.size}</b>）</span>
        ${renderChecklistPanel({ listKey: "groupFields", ...cfgs.groupFields, selectedSet: cfgs.groupFields.set, query: state.groupFieldQuery, placeholder: `搜索分组字段…（共 ${inFields.length} 个）`, compact: true })}
       </div>` : ""}
      ${state.groupMode === "expression" ? `
       <label class="gw-field">
        <span>分组表达式（例如：<code>"XZQDM"</code> 或 <code>left("BSM", 4)</code>）</span>
        <input type="text" data-bind="groupExpression" value="${esc(state.groupExpression)}" placeholder='输入分组表达式，或点击下方字段插入' />
       </label>
       ${renderInsertFieldList(inFields, state.groupExprFieldQuery, "groupExpr")}` : ""}
     </div>
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">统计指标与字段</span>
       <span class="gw-extract-badge">已选指标 <b data-list-count="catMethods">${state.catMethods.size}</b></span>
      </div>
      <div class="gw-field">
       <span>统计指标（已选 <b data-list-count="catMethods">${state.catMethods.size}</b>）</span>
       ${renderChecklistPanel({ listKey: "catMethods", ...cfgs.catMethods, selectedSet: cfgs.catMethods.set, query: state.catMethodQuery, placeholder: "搜索统计指标（21 项）…", compact: true })}
      </div>
      <div class="gw-field">
       <span>待统计字段（除 records 外必填，已选 <b data-list-count="catStatFields">${state.catStatFields.size}</b>）</span>
       ${renderChecklistPanel({ listKey: "catStatFields", ...cfgs.catStatFields, selectedSet: cfgs.catStatFields.set, query: state.catStatFieldQuery, placeholder: `搜索统计字段…（共 ${inFields.length} 个）`, compact: true })}
      </div>
      <label class="gw-field">
       <span>文本连接分隔符（用于 concatenate / concatenate_unique）</span>
       <input type="text" data-bind="delimiter" value="${esc(state.delimiter)}" placeholder="默认顿号 、" />
      </label>
     </div>`;
   } else if (state.mode === "summarize_within") {
    modeHtml = targetGroupHtml + `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">范围内汇总参数</span>
       <span class="gw-extract-badge">已选关系 <b data-list-count="predicates">${state.predicates.size}</b></span>
      </div>
      <div class="gw-field">
       <span>空间关系</span>
       ${renderChecklistPanel({ listKey: "predicates", ...cfgs.predicates, selectedSet: cfgs.predicates.set, query: state.predQuery, placeholder: "搜索空间关系…", compact: true })}
      </div>
      <div class="gw-field">
       <span>汇总字段（不选默认全部，已选 <b data-list-count="sumFields">${state.sumFields.size > 0 ? state.sumFields.size : "全部"}</b>）</span>
       ${renderChecklistPanel({ listKey: "sumFields", ...cfgs.sumFields, selectedSet: cfgs.sumFields.set, query: state.sumFieldQuery, placeholder: `搜索汇总图层字段…（共 ${tgtFields.length} 个）`, compact: true })}
      </div>
      <div class="gw-field">
       <span>汇总指标（不选默认全部，已选 <b data-list-count="sumMetrics">${state.sumMetrics.size > 0 ? state.sumMetrics.size : "全部"}</b>）</span>
       ${renderChecklistPanel({ listKey: "sumMetrics", ...cfgs.sumMetrics, selectedSet: cfgs.sumMetrics.set, query: state.sumMetricQuery, placeholder: "搜索汇总指标（19 项）…", compact: true })}
      </div>
      <div class="gw-field">
       <span>未匹配输入要素处理</span>
       <div class="gw-extract-seg" role="group" aria-label="未匹配输入要素处理">
        <button type="button" class="${!state.discardNonMatching ? "is-active" : ""}" data-discard="0">保留未匹配要素</button>
        <button type="button" class="${state.discardNonMatching ? "is-active" : ""}" data-discard="1">仅输出有匹配要素</button>
       </div>
      </div>
     </div>`;
   } else if (state.mode === "count_points") {
    modeHtml = targetGroupHtml + `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">计数参数</span>
      </div>
      <div class="gw-field">
       <span>统计方式</span>
       <div class="gw-extract-seg" role="group" aria-label="统计方式">
        <button type="button" class="${state.countMode === "count" ? "is-active" : ""}" data-cmode="count">点数量计数</button>
        <button type="button" class="${state.countMode === "weight" ? "is-active" : ""}" data-cmode="weight">按权重字段求和</button>
        <button type="button" class="${state.countMode === "class" ? "is-active" : ""}" data-cmode="class">按类别字段统计唯一数</button>
       </div>
      </div>
      ${state.countMode === "weight" ? `
       <label class="gw-field">
        <span>权重字段（点图层数值字段）</span>
        <select data-bind="weightField">${fieldOptionsHtml(tgtFields, state.weightField, "请选择权重字段")}</select>
       </label>` : ""}
      ${state.countMode === "class" ? `
       <label class="gw-field">
        <span>类别字段（点图层分类字段）</span>
        <select data-bind="classField">${fieldOptionsHtml(tgtFields, state.classField, "请选择类别字段")}</select>
       </label>` : ""}
      <label class="gw-field">
       <span>输出统计字段名</span>
       <input type="text" data-bind="outputField" value="${esc(state.outputField)}" placeholder="NUMPOINTS" />
      </label>
     </div>`;
   } else if (state.mode === "sum_line_lengths") {
    modeHtml = targetGroupHtml + `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">汇总字段命名</span>
      </div>
      <div class="gw-extract-cond-row">
       <label class="gw-field">
        <span>线长度结果字段名</span>
        <input type="text" data-bind="lenField" value="${esc(state.lenField)}" placeholder="LENGTH" />
       </label>
       <label class="gw-field">
        <span>线数量结果字段名</span>
        <input type="text" data-bind="countField" value="${esc(state.countField)}" placeholder="COUNT" />
       </label>
      </div>
      <div class="gw-extract-info">长度按输入面图层坐标系的平面/坐标单位计算，并自动裁剪到各面要素内部。</div>
     </div>`;
   } else if (state.mode === "overlap_analysis") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">覆盖面图层</span>
       <span class="gw-extract-badge">已勾选 <b data-list-count="overlayLayers">${state.overlayLayerIds.size}</b></span>
      </div>
      <div class="gw-field">
       <span>选择参与重叠计算的覆盖图层（每个图层将生成 <code>_area</code> 与 <code>_pc</code> 字段）</span>
       ${renderChecklistPanel({ listKey: "overlayLayers", ...cfgs.overlayLayers, selectedSet: cfgs.overlayLayerIds, query: state.overlayQuery, placeholder: `搜索矢量图层…（共 ${layers.length} 个）` })}
      </div>
     </div>`;
   } else if (state.mode === "cross_statistics" || state.mode === "zonal_statistics") {
    const bands = state.rasterMeta?.bands || [];
    const bandOptionsHtml = bands.length
     ? bands.map(b => `<option value="${b.band}" ${Number(state.band) === Number(b.band) ? "selected" : ""}>${esc(b.label || `波段 ${b.band}`)}</option>`).join("")
     : `<option value="1">波段 1</option>`;
    const rMetaText = state.rasterMeta
     ? `${state.rasterMeta.width}×${state.rasterMeta.height} · ${state.rasterMeta.bandCount} 波段`
     : "正在读取栅格信息...";

    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">栅格数据源</span>
       <span class="gw-extract-badge">${esc(rMetaText)}</span>
      </div>
      <div class="gw-extract-cond-row">
       <label class="gw-field">
        <span>栅格图层</span>
        <select data-bind="rasterLayerId">${layerOptionsHtml(state.rasterLayerId, rasterLayers)}</select>
       </label>
       <label class="gw-field">
        <span>统计波段</span>
        <select data-bind="band">${bandOptionsHtml}</select>
       </label>
      </div>
      <label class="gw-field">
       <span>输出字段前缀</span>
       <input type="text" data-bind="columnPrefix" value="${esc(state.columnPrefix)}" placeholder="${state.mode === "cross_statistics" ? "HISTO_" : "_"}" />
      </label>
      ${state.mode === "zonal_statistics" ? `
       <div class="gw-field">
        <span>统计指标（已选 <b data-list-count="zonalMetrics">${state.zonalMetrics.size}</b>）</span>
        ${renderChecklistPanel({ listKey: "zonalMetrics", ...cfgs.zonalMetrics, selectedSet: cfgs.zonalMetrics.set, query: state.zonalMetricQuery, placeholder: "搜索分区统计指标（12 项）…", compact: true })}
       </div>` : `
       <div class="gw-extract-info">将统计每个分区面内各唯一栅格值的像元个数，输出字段格式为 <code>${esc(state.columnPrefix || "HISTO_")}值</code>。</div>`}
     </div>`;
   } else if (state.mode === "unique_values") {
    modeHtml = `
     <div class="gw-extract-group">
      <div class="gw-extract-group-head">
       <span class="gw-extract-group-title">统计字段</span>
       <span class="gw-extract-badge">已选 <b data-list-count="uniqueFields">${state.uniqueFields.size}</b></span>
      </div>
      <div class="gw-field">
       <span>选择要提取唯一值或唯一组合的字段（输出无几何属性表）</span>
       ${renderChecklistPanel({ listKey: "uniqueFields", ...cfgs.uniqueFields, selectedSet: cfgs.uniqueFields.set, query: state.uniqueFieldQuery, placeholder: `搜索输入图层字段…（共 ${inFields.length} 个）` })}
      </div>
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
      ${state.mode === "spatial_join" ? `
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
   state.groupFields.clear();
   state.catStatFields.clear();
   state.uniqueFields.clear();
   try {
    state.inputMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "STATS_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function refreshTargetMeta() {
   if (!meta.needsTarget) return;
   const layer = layerById(state.targetLayerId);
   state.targetMeta = null;
   state.joinFields.clear();
   state.sumFields.clear();
   try {
    state.targetMeta = await fetchLayerMeta(layer);
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "STATS_TGT_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  async function refreshRasterMeta() {
   if (!meta.needsRaster || !state.rasterLayerId) return;
   const rLayer = rasterById(state.rasterLayerId);
   state.rasterMeta = null;
   try {
    state.rasterMeta = await fetchRasterMeta(rLayer);
    if (state.rasterMeta?.bands?.length) {
     state.band = state.rasterMeta.bands[0].band;
    }
   } catch (err) {
    window.GWDiagnostics?.emit?.("web.ui", "WARNING", "STATS_RASTER_META_FAILED", String(err?.message || err));
   }
   renderBody();
  }

  function bindBodyEvents() {
   const cfgs = listConfigs();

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

   // Raster bindings
   bodyEl.querySelector('[data-bind="rasterLayerId"]')?.addEventListener("change", e => {
    state.rasterLayerId = e.target.value;
    refreshRasterMeta();
   });
   bodyEl.querySelector('[data-bind="band"]')?.addEventListener("change", e => { state.band = Number(e.target.value) || 1; });
   bodyEl.querySelector('[data-bind="columnPrefix"]')?.addEventListener("input", e => { state.columnPrefix = e.target.value; });

   // Mode-specific simple bindings
   bodyEl.querySelector('[data-bind="joinMethod"]')?.addEventListener("change", e => { state.joinMethod = e.target.value; });
   bodyEl.querySelectorAll("[data-discard]").forEach(btn => {
    btn.addEventListener("click", () => { state.discardNonMatching = btn.dataset.discard === "1"; renderBody(); });
   });
   bodyEl.querySelectorAll("[data-gmode]").forEach(btn => {
    btn.addEventListener("click", () => { state.groupMode = btn.dataset.gmode; renderBody(); });
   });
   bodyEl.querySelector('[data-bind="groupExpression"]')?.addEventListener("input", e => { state.groupExpression = e.target.value; });
   bodyEl.querySelector('[data-bind="delimiter"]')?.addEventListener("input", e => { state.delimiter = e.target.value; });

   bodyEl.querySelectorAll("[data-cmode]").forEach(btn => {
    btn.addEventListener("click", () => { state.countMode = btn.dataset.cmode; renderBody(); });
   });
   bodyEl.querySelector('[data-bind="weightField"]')?.addEventListener("change", e => { state.weightField = e.target.value; });
   bodyEl.querySelector('[data-bind="classField"]')?.addEventListener("change", e => { state.classField = e.target.value; });
   bodyEl.querySelector('[data-bind="outputField"]')?.addEventListener("input", e => { state.outputField = e.target.value; });
   bodyEl.querySelector('[data-bind="lenField"]')?.addEventListener("input", e => { state.lenField = e.target.value; });
   bodyEl.querySelector('[data-bind="countField"]')?.addEventListener("input", e => { state.countField = e.target.value; });

   // Uniform vertical checklist bindings (in-place updates)
   const refreshList = key => {
    const cfg = cfgs[key];
    if (!cfg) return;
    const rowsEl = bodyEl.querySelector(`[data-list-rows="${key}"]`);
    if (rowsEl) rowsEl.innerHTML = renderChecklistRows(cfg.items, cfg.set, cfg.getQuery(), key, cfg.getKey, cfg.getLabel, cfg.getType);
    const cntEl = bodyEl.querySelector(cfg.countSel);
    if (cntEl) cntEl.textContent = cfg.set.size > 0 ? String(cfg.set.size) : cfg.allLabel;
   };
   bodyEl.querySelectorAll("[data-list-search]").forEach(inp => {
    inp.addEventListener("input", () => {
     const key = inp.dataset.listSearch;
     const cfg = cfgs[key];
     if (!cfg) return;
     cfg.setQuery(inp.value);
     refreshList(key);
    });
   });
   bodyEl.querySelectorAll("[data-list-rows]").forEach(box => {
    box.addEventListener("change", e => {
     const cb = e.target.closest("[data-list-cb]");
     if (!cb) return;
     const key = cb.dataset.listCb;
     const cfg = cfgs[key];
     if (!cfg) return;
     const itemKey = cb.dataset.itemKey;
     if (cb.checked) cfg.set.add(itemKey);
     else cfg.set.delete(itemKey);
     cb.closest(".gw-field-list-row")?.classList.toggle("is-checked", cb.checked);
     const cntEl = bodyEl.querySelector(cfg.countSel);
     if (cntEl) cntEl.textContent = cfg.set.size > 0 ? String(cfg.set.size) : cfg.allLabel;
    });
   });
   bodyEl.querySelectorAll("[data-list-all]").forEach(btn => {
    btn.addEventListener("click", () => {
     const key = btn.dataset.listAll;
     const cfg = cfgs[key];
     if (!cfg) return;
     filterItems(cfg.items, cfg.getQuery(), cfg.getLabel, cfg.getType).forEach(it => cfg.set.add(cfg.getKey(it)));
     refreshList(key);
    });
   });
   bodyEl.querySelectorAll("[data-list-clear]").forEach(btn => {
    btn.addEventListener("click", () => {
     const key = btn.dataset.listClear;
     const cfg = cfgs[key];
     if (!cfg) return;
     const q = String(cfg.getQuery() || "").trim();
     if (q) filterItems(cfg.items, q, cfg.getLabel, cfg.getType).forEach(it => cfg.set.delete(cfg.getKey(it)));
     else cfg.set.clear();
     refreshList(key);
    });
   });

   // Insert-into-expression field list (statistics_by_category expression mode)
   bodyEl.querySelectorAll("[data-stats-ins-search]").forEach(inp => {
    inp.addEventListener("input", () => {
     const key = inp.dataset.statsInsSearch;
     state.groupExprFieldQuery = inp.value;
     const rowsEl = bodyEl.querySelector(`[data-stats-ins-rows="${key}"]`);
     if (rowsEl) rowsEl.innerHTML = renderInsertFieldRows(state.inputMeta?.fields || [], inp.value, key);
    });
   });
   bodyEl.querySelectorAll("[data-stats-ins-rows]").forEach(box => {
    box.addEventListener("click", e => {
     const btn = e.target.closest("[data-insert-val]");
     if (!btn) return;
     insertIntoInput('[data-bind="groupExpression"]', btn.dataset.insertVal, "groupExpression");
    });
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
    const picked = await pickSavePath(state.outputPath, "选择输出文件");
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

   if (meta.needsTarget) {
    const tgtLayer = layerById(state.targetLayerId);
    p.targetPath = tgtLayer.sourcePath;
    p.targetLayer = tgtLayer.sourceLayer || null;
    p.targetSelectedFids = state.targetSelectedOnly ? getSelectedFids(tgtLayer) : null;
   }

   if (state.mode === "spatial_join") {
    p.predicates = Array.from(state.predicates);
    p.joinMethod = state.joinMethod;
    p.discardNonMatching = state.discardNonMatching;
    p.joinFields = state.joinFields.size ? Array.from(state.joinFields) : null;
    p.unmatchedPath = state.outputMode === "file" ? state.unmatchedPath.trim() : "";
   } else if (state.mode === "statistics_by_category") {
    p.groupMode = state.groupMode;
    p.groupFields = Array.from(state.groupFields);
    p.groupExpression = state.groupExpression;
    p.methods = Array.from(state.catMethods);
    p.statFields = Array.from(state.catStatFields);
    p.delimiter = state.delimiter;
   } else if (state.mode === "summarize_within") {
    p.predicates = Array.from(state.predicates);
    p.statFields = state.sumFields.size ? Array.from(state.sumFields) : null;
    p.summaries = state.sumMetrics.size ? Array.from(state.sumMetrics) : null;
    p.discardNonMatching = state.discardNonMatching;
   } else if (state.mode === "count_points") {
    p.countMode = state.countMode;
    p.weightField = state.weightField;
    p.classField = state.classField;
    p.outputField = state.outputField.trim() || "NUMPOINTS";
   } else if (state.mode === "sum_line_lengths") {
    p.lenField = state.lenField.trim() || "LENGTH";
    p.countField = state.countField.trim() || "COUNT";
   } else if (state.mode === "overlap_analysis") {
    p.overlayLayers = Array.from(state.overlayLayerIds)
     .map(id => layers.find(l => l.id === id))
     .filter(Boolean)
     .map(l => ({ path: l.sourcePath, layer: l.sourceLayer || null, name: l.sourceLayer || l.name }));
   } else if (state.mode === "cross_statistics" || state.mode === "zonal_statistics") {
    const rLayer = rasterById(state.rasterLayerId);
    p.rasterPath = rLayer?.sourcePath || "";
    p.band = Number(state.band) || 1;
    p.columnPrefix = state.columnPrefix;
    if (state.mode === "zonal_statistics") {
     p.statistics = Array.from(state.zonalMetrics);
    }
   } else if (state.mode === "unique_values") {
    p.fields = Array.from(state.uniqueFields);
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
    showStatus("progress", t.message || "正在执行空间统计...", t.progress ?? 10);
    if (t.status === "completed") {
     stopPolling();
     state.running = false;
     runBtn.disabled = false;
     cancelBtn.textContent = "关闭";
     const r = t.result || {};
     const msg = `${meta.title}完成：输出 ${r.outputCount ?? 0} 条记录（耗时 ${r.elapsedMs ?? 0} ms）`;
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
     const errMsg = t.status === "cancelled" ? "空间统计任务已取消" : (t.error || "空间统计失败");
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
   showStatus("progress", "正在提交空间统计任务...", 3);
   try {
    const res = await api("/api/tasks", { method: "POST", data: { kind: "vector_statistics", params } });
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
    showStatus("info", "已请求取消空间统计任务");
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
  if (meta.needsTarget) refreshTargetMeta();
  if (meta.needsRaster) refreshRasterMeta();
 }

 function handle(cmdId) {
  const mode = CMD_TO_MODE[cmdId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisStatistics = { open: openDialog, handle, close: closeActiveDialog };
})();
