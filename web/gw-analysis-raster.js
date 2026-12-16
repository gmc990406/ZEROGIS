/**
 * Raster Analysis dialogs for GeoWorkspaceStudio (分析 -> 栅格分析).
 * Covers all 11 concrete raster analysis operations across 7 Ribbon entries:
 *   g5-a1       -> calculate_raster        (栅格计算器)
 *   g5-a2       -> reclassify_raster       (重分类)
 *   g5-a3       -> extract_raster          (栅格提取)
 *   g5-a4.item1 -> cell_statistics         (像元统计)
 *   g5-a4.item2 -> raster_boolean_and      (栅格逻辑与)
 *   g5-a4.item3 -> raster_boolean_or       (栅格逻辑或)
 *   g5-a5       -> slope                   (坡度)
 *   g5-a6       -> aspect                  (坡向)
 *   g5-a7.item1 -> raster_statistics       (栅格整体统计)
 *   g5-a7.item2 -> raster_unique_values    (栅格分类值报告)
 *   g5-a7.item3 -> raster_zonal_statistics (栅格分区统计)
 */
(() => {
 const CMD_TO_MODE = {
  "gis.ref-analysis.g5-a1": "calculate_raster",
  "gis.ref-analysis.g5-a2": "reclassify_raster",
  "gis.ref-analysis.g5-a3": "extract_raster",
  "gis.ref-analysis.g5-a4.item1": "cell_statistics",
  "gis.ref-analysis.g5-a4.item2": "raster_boolean_and",
  "gis.ref-analysis.g5-a4.item3": "raster_boolean_or",
  "gis.ref-analysis.g5-a5": "slope",
  "gis.ref-analysis.g5-a6": "aspect",
  "gis.ref-analysis.g5-a7.item1": "raster_statistics",
  "gis.ref-analysis.g5-a7.item2": "raster_unique_values",
  "gis.ref-analysis.g5-a7.item3": "raster_zonal_statistics",
 };

 const MODE_META = {
  calculate_raster: {
   cmdId: "gis.ref-analysis.g5-a1",
   title: "栅格计算器",
   subtitle: "按波段数学与逻辑表达式逐像元运算，生成新的单波段栅格",
   suffix: "_calc",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/></svg>',
  },
  reclassify_raster: {
   cmdId: "gis.ref-analysis.g5-a2",
   title: "重分类",
   subtitle: "按自定义数值区间将指定栅格波段的像元值映射为新分类值",
   suffix: "_reclass",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/></svg>',
  },
  extract_raster: {
   cmdId: "gis.ref-analysis.g5-a3",
   title: "栅格提取",
   subtitle: "按参考网格、重采样算法、坐标系与矩形范围对齐提取栅格",
   suffix: "_extract",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>',
  },
  cell_statistics: {
   cmdId: "gis.ref-analysis.g5-a4.item1",
   title: "像元统计",
   subtitle: "对多幅栅格的同一像元位置执行求和、均值、最值、众数等 12 种统计",
   suffix: "_cell_stats",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 15v-4M12 15V9M16 15v-2"/></svg>',
  },
  raster_boolean_and: {
   cmdId: "gis.ref-analysis.g5-a4.item2",
   title: "栅格逻辑与",
   subtitle: "多幅栅格同位置像元均为非零值时输出 1，否则输出 0",
   suffix: "_bool_and",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>',
  },
  raster_boolean_or: {
   cmdId: "gis.ref-analysis.g5-a4.item3",
   title: "栅格逻辑或",
   subtitle: "多幅栅格同位置像元任一为非零值时输出 1，全零时输出 0",
   suffix: "_bool_or",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7l4-4 4 4M8 17l4 4 4-4M12 3v18"/></svg>',
  },
  slope: {
   cmdId: "gis.ref-analysis.g5-a5",
   title: "坡度",
   subtitle: "基于高程栅格（DEM）计算地表坡度，支持度与百分比输出",
   suffix: "_slope",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19L19 5v14H3z"/></svg>',
  },
  aspect: {
   cmdId: "gis.ref-analysis.g5-a6",
   title: "坡向",
   subtitle: "基于高程栅格（DEM）计算下坡朝向角（0°~360°）",
   suffix: "_aspect",
   outKind: "raster",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
  },
  raster_statistics: {
   cmdId: "gis.ref-analysis.g5-a7.item1",
   title: "栅格整体统计",
   subtitle: "计算指定波段全部有效像元的计数、最值、均值、标准差与总和",
   suffix: "_stats",
   outKind: "report",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7"/><rect x="12" y="6" width="3" height="11"/><rect x="17" y="13" width="3" height="4"/></svg>',
  },
  raster_unique_values: {
   cmdId: "gis.ref-analysis.g5-a7.item2",
   title: "栅格分类值报告",
   subtitle: "统计所选波段每个不同像元值的像元数、面积与占比，输出统计表",
   suffix: "_unique_vals",
   outKind: "table",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>',
  },
  raster_zonal_statistics: {
   cmdId: "gis.ref-analysis.g5-a7.item3",
   title: "栅格分区统计",
   subtitle: "按分区栅格分类汇总数值栅格的面积、合计、计数、最值、均值与标准差",
   suffix: "_raster_zonal",
   outKind: "table",
   icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18M12 3v18"/></svg>',
  },
 };

 const RASTER_FORMATS = [
  { key: "tif", label: "GeoTIFF (.tif) · 推荐", ext: ".tif" },
  { key: "cog", label: "云优化 GeoTIFF (.tif · COG)", ext: ".tif" },
  { key: "img", label: "ERDAS Imagine (.img)", ext: ".img" },
  { key: "asc", label: "Arc/Info ASCII Grid (.asc)", ext: ".asc" },
  { key: "gpkg", label: "GeoPackage 栅格 (.gpkg)", ext: ".gpkg" },
  { key: "png", label: "PNG 影像 (.png)", ext: ".png" },
  { key: "jpg", label: "JPEG 影像 (.jpg)", ext: ".jpg" },
  { key: "bmp", label: "BMP 位图 (.bmp)", ext: ".bmp" },
 ];

 const TABLE_FORMATS = [
  { key: "gpkg", label: "GeoPackage (.gpkg) · 推荐", ext: ".gpkg" },
  { key: "csv", label: "CSV 表格 (.csv)", ext: ".csv" },
  { key: "xlsx", label: "Excel 工作簿 (.xlsx)", ext: ".xlsx" },
  { key: "geojson", label: "GeoJSON (.geojson)", ext: ".geojson" },
  { key: "shp", label: "Shapefile (.shp)", ext: ".shp" },
  { key: "gdb", label: "ArcGIS 文件地理数据库 (.gdb)", ext: ".gdb" },
  { key: "sqlite", label: "SpatiaLite (.sqlite)", ext: ".sqlite" },
 ];

 const RESAMPLING_OPTIONS = [
  { key: "near", label: "最近邻 (near) · 适合分类栅格" },
  { key: "bilinear", label: "双线性插值 (bilinear) · 适合高程/影像" },
  { key: "cubic", label: "三次卷积 (cubic)" },
  { key: "cubicspline", label: "三次样条 (cubicspline)" },
  { key: "lanczos", label: "Lanczos 窗口 sinc (lanczos)" },
  { key: "average", label: "平均值 (average)" },
  { key: "mode", label: "众数 (mode)" },
  { key: "max", label: "最大值 (max)" },
  { key: "min", label: "最小值 (min)" },
  { key: "med", label: "中位数 (med)" },
  { key: "q1", label: "第一四分位 (q1)" },
  { key: "q3", label: "第三四分位 (q3)" },
 ];

 const CELL_STATS = [
  { key: "sum", label: "总和 (Sum)", hint: "把同一位置的有效数值相加。" },
  { key: "count", label: "有效计数 (Count)", hint: "统计同一位置有数值的图数（0 也算有效值）。" },
  { key: "mean", label: "平均值 (Mean)", hint: "同一位置有效数值的算术平均。" },
  { key: "median", label: "中位数 (Median)", hint: "按大小排序后取中间值。" },
  { key: "stdev", label: "标准差 (StdDev)", hint: "反映同一位置各图数值的离散程度。" },
  { key: "variance", label: "方差 (Variance)", hint: "同一位置各图数值的方差。" },
  { key: "min", label: "最小值 (Min)", hint: "取同一位置最小的数值。" },
  { key: "max", label: "最大值 (Max)", hint: "取同一位置最大的数值。" },
  { key: "minority", label: "最少数 (Minority)", hint: "取出现次数最少的数值（并列时输出 NoData）。" },
  { key: "majority", label: "众数 (Majority)", hint: "取出现次数最多的数值（并列时输出 NoData）。" },
  { key: "range", label: "极差 (Range)", hint: "最大值减最小值。" },
  { key: "variety", label: "唯一值数 (Variety)", hint: "统计同一位置有多少种不同数值。" },
 ];

 const BOUNDARY_OPTIONS = [
  { key: "min_lt_max_le", label: "最小值 < 像元值 ≤ 最大值" },
  { key: "min_le_max_lt", label: "最小值 ≤ 像元值 < 最大值" },
  { key: "min_le_max_le", label: "最小值 ≤ 像元值 ≤ 最大值" },
  { key: "min_lt_max_lt", label: "最小值 < 像元值 < 最大值" },
 ];

 const DTYPES = ["Byte", "Int16", "UInt16", "Int32", "UInt32", "Float32", "Float64"];

 const api = (url, opts) => {
  if (typeof window.GWSystem?.api === "function") return window.GWSystem.api(url, opts);
  const method = opts?.method || "GET";
  const init = { method, credentials: "same-origin", headers: {} };
  if (opts?.data !== undefined) {
   init.headers["Content-Type"] = "application/json";
   init.body = JSON.stringify(opts.data);
  }
  return fetch(url, init).then(async r => {
   const j = await r.json().catch(() => ({}));
   if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
   return j;
  });
 };

 const toast = (msg, err = false) => window.GeoWorkspace?.toast?.(msg, err);
 const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

 function isRasterPath(p) {
  return /\.(tif|tiff|vrt|img|jp2|j2k|asc|dem|ecw|sid|nc|grd|ers|bil|bip|bsq|rst|png|jpg|jpeg|bmp)$/i.test(String(p || ""));
 }

 function listMapRasters() {
  const layers = window.GeoWorkspace?.state?.layers || [];
  const out = [];
  for (const l of layers) {
   if (!l || l.missing || !l.sourcePath) continue;
   if (l.kind === "raster" || l.type === "raster" || isRasterPath(l.sourcePath)) {
    out.push({ id: l.id, name: l.name || baseName(l.sourcePath), path: l.sourcePath });
   }
  }
  return out;
 }

 function baseName(p) {
  const s = String(p || "").replace(/\\/g, "/");
  const last = s.split("/").pop() || "raster";
  return last.replace(/\.[^.]+$/, "") || last;
 }

 function dirOf(p) {
  const s = String(p || "");
  const i = Math.max(s.lastIndexOf("\\"), s.lastIndexOf("/"));
  return i > 0 ? s.slice(0, i) : "";
 }

 function suggestOutPath(refPath, suffix, ext) {
  const dir = dirOf(refPath);
  const name = baseName(refPath) + suffix + "_" + new Date().toTimeString().slice(0, 8).replace(/:/g, "") + ext;
  return dir ? dir + "\\" + name : name;
 }

 async function pickFile(opts) {
  const isSave = opts.mode === "save";
  const defPath = String(opts.defaultPath || "");
  const initialDir = dirOf(defPath);
  if (isSave && typeof window.GWPathPicker?.pickSave === "function") {
   const ext = String(opts.filters || ".tif").split(",")[0].trim() || ".tif";
   const saveFormats = Array.isArray(opts.formats) && opts.formats.length
    ? opts.formats.map(f => ({ ext: f.ext, label: `${f.label} (*${f.ext})` }))
    : [{ ext, label: `${ext.slice(1).toUpperCase()} (*${ext})` }];
   const res = await window.GWPathPicker.pickSave({
    title: opts.title || "选择保存路径",
    defaultName: baseName(defPath) || "raster_output",
    defaultExt: ext,
    formats: saveFormats,
    initialPath: initialDir,
    workspaceOnly: false,
   });
   return typeof res === "string" ? res : (res?.path || "");
  }
  if (!isSave && typeof window.GWPathPicker?.pick === "function") {
   const res = await window.GWPathPicker.pick({
    mode: opts.kind || "raster",
    title: opts.title || "选择栅格文件",
    initialPath: initialDir,
    allowedExtensions: opts.allowedExtensions || null,
    workspaceOnly: false,
   });
   return typeof res === "string" ? res : (res?.path || "");
  }
  const entered = window.prompt(opts.title || "请输入文件路径", defPath);
  return entered ? entered.trim() : "";
 }

 function ensureStyles() {
  if (document.getElementById("gwx-raster-styles")) return;
  const st = document.createElement("style");
  st.id = "gwx-raster-styles";
  st.textContent = `
.gwx-backdrop{position:fixed;inset:0;z-index:6000;display:flex;align-items:center;justify-content:center;background:rgba(3,11,23,.56);backdrop-filter:blur(2px);padding:20px;box-sizing:border-box}
.gwx-dialog{width:min(640px,94vw);max-height:min(88vh,780px);display:flex;flex-direction:column;background:var(--gw-panel,#ffffff);border:1px solid var(--gw-line,#cbd8e4);border-radius:12px;box-shadow:0 22px 54px rgba(5,14,28,.34);overflow:hidden;color:var(--gw-text,#152336);font:13px/1.45 "Microsoft YaHei UI","Segoe UI",sans-serif}
.gwx-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 18px;background:var(--gw-panel-hi,#f2f7fb);border-bottom:1px solid var(--gw-line,#cbd8e4)}
.gwx-header-left{display:flex;align-items:center;gap:11px;min-width:0}
.gwx-header-icon{width:34px;height:34px;border-radius:8px;background:color-mix(in srgb,var(--gw-brand,#197cae) 15%,transparent);border:1px solid color-mix(in srgb,var(--gw-brand,#197cae) 34%,transparent);color:var(--gw-brand,#197cae);display:flex;align-items:center;justify-content:center;font-size:16px;flex-shrink:0}
.gwx-header-kicker{font-size:10px;letter-spacing:.08em;font-weight:700;color:var(--gw-subtext,#5e768a);text-transform:uppercase}
.gwx-header-title{font-size:15.5px;font-weight:700;color:var(--gw-text,#152336);line-height:1.25;margin-top:1px}
.gwx-header-sub{font-size:11.5px;color:var(--gw-subtext,#5e768a);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:470px}
.gwx-close{width:28px;height:28px;border-radius:7px;border:1px solid var(--gw-line,#cbd8e4);background:var(--gw-panel,#ffffff);color:var(--gw-subtext,#5e768a);cursor:pointer;font-size:13px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.gwx-close:hover{background:var(--gw-panel-hi,#eef4f9);color:var(--gw-text,#152336)}
.gwx-body{padding:15px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:14px;flex:1;min-height:0}
.gwx-section{display:flex;flex-direction:column;gap:8px;padding-bottom:13px;border-bottom:1px solid var(--gw-line,#cbd8e4)}
.gwx-section:last-child{border-bottom:none;padding-bottom:2px}
.gwx-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px}
.gwx-section-title{font-size:12.5px;font-weight:700;color:var(--gw-text,#152336);letter-spacing:.2px}
.gwx-field{display:flex;flex-direction:column;gap:4px}
.gwx-label{font-size:12px;font-weight:600;color:var(--gw-text,#24394e)}
.gwx-hint{font-size:11.5px;color:var(--gw-subtext,#5e768a)}
.gwx-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.gwx-input,.gwx-select{width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--gw-line,#cbd8e4);border-radius:7px;background:var(--gw-input,#ffffff);color:var(--gw-text,#152336);font:inherit}
.gwx-input:focus,.gwx-select:focus{outline:none;border-color:var(--gw-brand,#197cae);box-shadow:0 0 0 2px color-mix(in srgb,var(--gw-brand,#197cae) 20%,transparent)}
.gwx-check-row{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--gw-text,#24394e);cursor:pointer;user-select:none}
.gwx-seg{display:inline-flex;border:1px solid var(--gw-line,#cbd8e4);border-radius:7px;overflow:hidden;background:var(--gw-panel-hi,#eef4f9)}
.gwx-seg-btn{padding:4px 11px;border:none;background:transparent;color:var(--gw-subtext,#5e768a);font-size:12px;font-weight:600;cursor:pointer}
.gwx-seg-btn.active{background:var(--gw-brand,#197cae);color:#ffffff}
.gwx-vlist{max-height:172px;overflow-y:auto;border:1px solid var(--gw-line,#cbd8e4);border-radius:8px;background:var(--gw-panel-hi,#f5f8fc);padding:4px;display:flex;flex-direction:column;gap:2px}
.gwx-vlist-row{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;cursor:pointer;background:var(--gw-panel,#ffffff);border:1px solid transparent;color:var(--gw-text,#152336)}
.gwx-vlist-row:hover{background:color-mix(in srgb,var(--gw-brand,#197cae) 10%,var(--gw-panel,#ffffff));border-color:color-mix(in srgb,var(--gw-brand,#197cae) 35%,transparent)}
.gwx-vlist-row.is-selected{background:color-mix(in srgb,var(--gw-brand,#197cae) 14%,var(--gw-panel,#ffffff));border-color:color-mix(in srgb,var(--gw-brand,#197cae) 40%,transparent)}
.gwx-vlist-row[hidden]{display:none}
.gwx-vlist-name{font-weight:600;color:var(--gw-text,#152336);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gwx-vlist-meta{font-size:11px;color:var(--gw-subtext,#5e768a);flex-shrink:0}
.gwx-empty{padding:14px;text-align:center;color:var(--gw-subtext,#5e768a);font-size:12px}
.gwx-table-wrap{border:1px solid var(--gw-line,#cbd8e4);border-radius:8px;overflow:hidden;background:var(--gw-panel,#ffffff)}
.gwx-table{width:100%;border-collapse:collapse;font-size:12.5px;color:var(--gw-text,#152336)}
.gwx-table thead tr{background:var(--gw-panel-hi,#f2f7fb)}
.gwx-table th{padding:7px 10px;border-bottom:1px solid var(--gw-line,#cbd8e4);font-weight:700;color:var(--gw-text,#152336)}
.gwx-table td{padding:6px 10px;border-bottom:1px solid color-mix(in srgb,var(--gw-line,#cbd8e4) 60%,transparent);color:var(--gw-text,#152336)}
.gwx-table tbody tr:last-child td{border-bottom:none}
.gwx-table .gwx-mono{font-family:Consolas,monospace;text-align:right}
.gwx-btn{padding:6px 13px;border-radius:7px;border:1px solid var(--gw-line,#cbd8e4);background:var(--gw-panel,#ffffff);color:var(--gw-text,#152336);font:600 12.5px/1.2 "Microsoft YaHei UI","Segoe UI",sans-serif;cursor:pointer;white-space:nowrap}
.gwx-btn:hover:not(:disabled){background:var(--gw-panel-hi,#eef4f9);border-color:color-mix(in srgb,var(--gw-brand,#197cae) 45%,var(--gw-line,#cbd8e4))}
.gwx-btn:disabled{opacity:.55;cursor:not-allowed}
.gwx-btn-primary{background:var(--gw-brand,#197cae);border-color:var(--gw-brand,#197cae);color:#ffffff}
.gwx-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--gw-brand,#197cae) 86%,#000000);border-color:color-mix(in srgb,var(--gw-brand,#197cae) 86%,#000000)}
.gwx-btn-secondary{background:var(--gw-panel,#ffffff);border-color:var(--gw-line,#cbd8e4);color:var(--gw-text,#24394e)}
.gwx-status{padding:10px 18px;border-top:1px solid var(--gw-line,#cbd8e4);font-size:12.5px}
.gwx-status-progress,.gwx-status-info{background:color-mix(in srgb,var(--gw-brand,#197cae) 12%,var(--gw-panel,#ffffff));color:var(--gw-brand,#197cae)}
.gwx-status-ok{background:color-mix(in srgb,var(--gw-good,#15803d) 12%,var(--gw-panel,#ffffff));color:var(--gw-good,#15803d)}
.gwx-status-error{background:color-mix(in srgb,var(--gw-danger,#dc2626) 12%,var(--gw-panel,#ffffff));color:var(--gw-danger,#dc2626)}
.gwx-progress{height:6px;background:color-mix(in srgb,var(--gw-brand,#197cae) 20%,transparent);border-radius:999px;margin-top:6px;overflow:hidden}
.gwx-progress-bar{height:100%;background:var(--gw-brand,#197cae);transition:width .2s ease}
.gwx-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;background:var(--gw-panel-hi,#f2f7fb);border-top:1px solid var(--gw-line,#cbd8e4)}
.gwx-autoload{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--gw-text,#24394e);cursor:pointer}
.gwx-footer-actions{display:flex;align-items:center;gap:8px}
`;
  document.head.appendChild(st);
 }

 let activeDialog = null;
 function closeActiveDialog() {
  if (activeDialog) {
   activeDialog.remove();
   activeDialog = null;
  }
 }

 function openDialog(mode) {
  const meta = MODE_META[mode];
  if (!meta) return;
  ensureStyles();
  document.querySelectorAll(".gwx-backdrop").forEach(el => el.remove());
  closeActiveDialog();

  const mapRasters = listMapRasters();
  const formats = meta.outKind === "table" ? TABLE_FORMATS : RASTER_FORMATS;
  const defaultFmt = formats[0];
  const initialPath = mapRasters[0]?.path || "";

  const state = {
   mode,
   running: false,
   taskId: null,
   pollTimer: null,
   // Pool of known rasters (map rasters + browsed external rasters)
   rasterPool: mapRasters.map(r => ({ ...r })),
   bandCache: new Map(), // path -> meta from /api/analysis/raster-meta
   // Common inputs
   inputPath: initialPath,
   band: 1,
   referencePath: initialPath,
   zonesPath: mapRasters[1]?.path || initialPath,
   zonesBand: 1,
   refGrid: "value",
   selectedPaths: new Set(initialPath ? [initialPath] : []),
   rasterFilter: "",
   // Calculator
   expression: mapRasters[0] ? `"${mapRasters[0].name}@1" * 1` : "",
   cellSize: "",
   outputCrs: "",
   extent: "",
   // Reclassify
   rangeBoundaries: "min_lt_max_le",
   nodataForMissing: false,
   rules: [
    { min: "0", max: "100", value: "1" },
    { min: "100", max: "500", value: "2" },
   ],
   // Extract
   resampling: "near",
   cellSizeX: "",
   cellSizeY: "",
   // Cell ops
   statistic: "sum",
   ignoreNoData: true,
   dataType: mode === "cell_statistics" ? "Float32" : "Byte",
   noDataValue: mode === "cell_statistics" ? "-9999" : "255",
   // Terrain
   elevationUnit: "meters",
   slopeUnit: "degree",
   zeroForFlat: false,
   trigonometric: false,
   // Output
   outputMode: meta.outKind === "report" ? "report" : "file",
   outputFormat: defaultFmt.key,
   outputPath: initialPath && meta.outKind !== "report" ? suggestOutPath(initialPath, meta.suffix, defaultFmt.ext) : "",
   outputHtmlPath: "",
   overwrite: false,
   autoLoad: true,
   reportRows: null,
  };

  const backdrop = document.createElement("div");
  backdrop.className = "gwx-backdrop";
  backdrop.innerHTML = `
   <div class="gwx-dialog" role="dialog" aria-modal="true" style="max-width:680px">
    <div class="gwx-header">
     <div class="gwx-header-left">
      <div class="gwx-header-icon">${meta.icon}</div>
      <div>
       <div class="gwx-header-kicker">RASTER ANALYSIS · 栅格分析</div>
       <div class="gwx-header-title">${esc(meta.title)}</div>
       <div class="gwx-header-sub">${esc(meta.subtitle)}</div>
      </div>
     </div>
     <button type="button" class="gwx-close" title="关闭">✕</button>
    </div>
    <div class="gwx-body"></div>
    <div class="gwx-status" style="display:none"></div>
    <div class="gwx-footer">
     <label class="gwx-autoload" style="${(meta.outKind === "report" || meta.outKind === "table") ? "visibility:hidden" : ""}">
      <input type="checkbox" class="gwx-autoload-chk" checked/> 完成后自动加载到地图
     </label>
     <div class="gwx-footer-actions">
      <button type="button" class="gwx-btn gwx-btn-secondary gwx-cancel-btn">关闭</button>
      <button type="button" class="gwx-btn gwx-btn-primary gwx-run-btn">开始分析</button>
     </div>
    </div>
   </div>`;
  document.body.appendChild(backdrop);
  activeDialog = backdrop;

  const bodyEl = backdrop.querySelector(".gwx-body");
  const statusEl = backdrop.querySelector(".gwx-status");
  const runBtn = backdrop.querySelector(".gwx-run-btn");
  const cancelBtn = backdrop.querySelector(".gwx-cancel-btn");
  const closeBtn = backdrop.querySelector(".gwx-close");
  const autoLoadChk = backdrop.querySelector(".gwx-autoload-chk");

  function showStatus(kind, text, pct = null) {
   statusEl.style.display = "block";
   statusEl.className = "gwx-status gwx-status-" + kind;
   const bar = pct !== null ? `<div class="gwx-progress"><div class="gwx-progress-bar" style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>` : "";
   statusEl.innerHTML = `<div class="gwx-status-text">${esc(text)}</div>${bar}`;
  }

  function stopPolling() {
   if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
  }

  async function ensureRasterMeta(path) {
   if (!path) return null;
   if (state.bandCache.has(path)) return state.bandCache.get(path);
   try {
    const metaInfo = await api("/api/analysis/raster-meta", { method: "POST", data: { path } });
    state.bandCache.set(path, metaInfo);
    return metaInfo;
   } catch {
    state.bandCache.set(path, null);
    return null;
   }
  }

  function addRasterToPool(path) {
   if (!path) return null;
   let existing = state.rasterPool.find(r => r.path.toLowerCase() === path.toLowerCase());
   if (!existing) {
    let name = baseName(path);
    let idx = 2;
    while (state.rasterPool.some(r => r.name === name)) name = `${baseName(path)}_${idx++}`;
    existing = { id: "ext_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), name, path };
    state.rasterPool.push(existing);
   }
   return existing;
  }

  function rasterSelectHtml(cls, selectedPath, placeholder = "请选择栅格图层或点击右侧浏览...") {
   const opts = [`<option value="">${esc(placeholder)}</option>`];
   for (const r of state.rasterPool) {
    const sel = r.path === selectedPath ? " selected" : "";
    opts.push(`<option value="${esc(r.path)}"${sel}>${esc(r.name)}</option>`);
   }
   if (selectedPath && !state.rasterPool.some(r => r.path === selectedPath)) {
    opts.push(`<option value="${esc(selectedPath)}" selected>${esc(baseName(selectedPath))}</option>`);
   }
   return `<div style="display:flex;gap:8px;align-items:center">
    <select class="gwx-select ${cls}" style="flex:1">${opts.join("")}</select>
    <button type="button" class="gwx-btn gwx-btn-secondary ${cls}-browse" style="white-space:nowrap">浏览…</button>
   </div>`;
  }

  function bandSelectHtml(cls, path, currentBand) {
   const info = state.bandCache.get(path);
   const bands = info?.bands || [{ band: 1, label: "波段 1" }];
   return `<select class="gwx-select ${cls}">${bands.map(b =>
    `<option value="${b.band}"${Number(b.band) === Number(currentBand) ? " selected" : ""}>${esc(b.label || ("波段 " + b.band))}</option>`
   ).join("")}</select>`;
  }

  function renderMultiRasterList() {
   const q = state.rasterFilter.trim().toLowerCase();
   const visible = state.rasterPool.filter(r => !q || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q));
   const rows = visible.length ? visible.map(r => {
    const checked = state.selectedPaths.has(r.path);
    const info = state.bandCache.get(r.path);
    const badge = info ? `${info.bandCount} 波段 · ${info.width}×${info.height}` : "栅格";
    return `<label class="gwx-vlist-row${checked ? " is-selected" : ""}" data-rpath="${esc(r.path)}">
     <input type="checkbox" class="gwx-multi-r-chk" value="${esc(r.path)}"${checked ? " checked" : ""}/>
     <span class="gwx-vlist-name">${esc(r.name)}</span>
     <span class="gwx-vlist-meta">${esc(badge)}</span>
    </label>`;
   }).join("") : `<div class="gwx-empty">暂无栅格图层，请点击右上角「添加外部栅格…」</div>`;

   return `
    <div class="gwx-section">
     <div class="gwx-section-head">
      <span class="gwx-section-title">参与栅格（已选 ${state.selectedPaths.size} 幅）</span>
      <div style="display:flex;gap:6px">
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-add-ext-raster" style="padding:3px 10px;font-size:12px">+ 添加外部栅格…</button>
      </div>
     </div>
     <input type="text" class="gwx-input gwx-rfilter" placeholder="搜索栅格名称或路径..." value="${esc(state.rasterFilter)}" style="margin-bottom:6px"/>
     <div class="gwx-vlist">${rows}</div>
    </div>`;
  }

  function renderOutputSection() {
   if (meta.outKind === "report") {
    return `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">可选 HTML 报告</span></div>
      <div style="display:flex;gap:8px;align-items:center">
       <input type="text" class="gwx-input gwx-html-out" placeholder="留空则仅在下方查看结果；也可选择保存 .html 报告" value="${esc(state.outputHtmlPath)}" style="flex:1"/>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-html-browse">浏览…</button>
      </div>
     </div>
     ${state.reportRows ? renderReportCard(state.reportRows) : ""}`;
   }
   const isFile = state.outputMode !== "temp";
   const fmtOpts = formats.map(f => `<option value="${f.key}"${f.key === state.outputFormat ? " selected" : ""}>${esc(f.label)}</option>`).join("");
   return `
    <div class="gwx-section">
     <div class="gwx-section-head">
      <span class="gwx-section-title">输出结果</span>
      <div class="gwx-seg">
       <button type="button" class="gwx-seg-btn${isFile ? " active" : ""}" data-outmode="file">保存到文件</button>
       <button type="button" class="gwx-seg-btn${!isFile ? " active" : ""}" data-outmode="temp">临时图层</button>
      </div>
     </div>
     <div class="gwx-field">
      <label class="gwx-label">输出格式</label>
      <select class="gwx-select gwx-out-fmt">${fmtOpts}</select>
     </div>
     ${isFile ? `
      <div class="gwx-field">
       <label class="gwx-label">输出文件路径</label>
       <div style="display:flex;gap:8px;align-items:center">
        <input type="text" class="gwx-input gwx-out-path" value="${esc(state.outputPath)}" placeholder="请选择输出保存路径..." style="flex:1"/>
        <button type="button" class="gwx-btn gwx-btn-secondary gwx-out-browse">浏览…</button>
       </div>
      </div>
      <label class="gwx-check-row"><input type="checkbox" class="gwx-overwrite-chk"${state.overwrite ? " checked" : ""}/> 允许覆盖同名输出文件</label>
     ` : `<div class="gwx-hint">结果将输出至系统临时目录并自动加载到当前地图。</div>`}
     ${mode === "raster_unique_values" ? `
      <div class="gwx-field" style="margin-top:8px">
       <label class="gwx-label">附加 HTML 报告（可选）</label>
       <div style="display:flex;gap:8px;align-items:center">
        <input type="text" class="gwx-input gwx-html-out" value="${esc(state.outputHtmlPath)}" placeholder="留空不生成 HTML 报告" style="flex:1"/>
        <button type="button" class="gwx-btn gwx-btn-secondary gwx-html-browse">浏览…</button>
       </div>
      </div>` : ""}
    </div>`;
  }

  function renderReportCard(rows) {
   return `
    <div class="gwx-section">
     <div class="gwx-section-head"><span class="gwx-section-title">统计结果报告</span></div>
     <div class="gwx-table-wrap">
      <table class="gwx-table">
       <thead><tr><th style="text-align:left">统计指标</th><th style="text-align:right">统计值</th></tr></thead>
       <tbody>${rows.map(r => `<tr><td>${esc(r.label)}</td><td class="gwx-mono">${esc(r.value)}</td></tr>`).join("")}</tbody>
      </table>
     </div>
    </div>`;
  }

  function renderBody() {
   let html = "";
   if (mode === "calculate_raster") {
    const selectedRasters = state.rasterPool.filter(r => state.selectedPaths.has(r.path));
    const bandTokens = [];
    for (const r of selectedRasters) {
     const bc = state.bandCache.get(r.path)?.bandCount || 1;
     for (let b = 1; b <= bc; b++) bandTokens.push(`${r.name}@${b}`);
    }
    html += renderMultiRasterList();
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">计算表达式</span></div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
       <select class="gwx-select gwx-band-token-sel" style="flex:1">
        ${bandTokens.length ? bandTokens.map(t => `<option value="${esc('"' + t + '"')}">${esc(t)}</option>`).join("") : `<option value="">请先勾选参与栅格</option>`}
       </select>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-insert-band" ${bandTokens.length ? "" : "disabled"}>插入波段</button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px">
       ${["+", "-", "*", "/", "^", "(", ")", ">", ">=", "<", "<=", "==", "AND", "OR", "abs()", "sqrt()", "where(,,)"].map(op =>
        `<button type="button" class="gwx-btn gwx-btn-secondary gwx-op-btn" data-op="${esc(op)}" style="padding:2px 8px;font-size:12px;font-family:Consolas,monospace">${esc(op)}</button>`
       ).join("")}
      </div>
      <textarea class="gwx-input gwx-expr-input" rows="3" placeholder='例如："DEM@1" * 2 或 ("B4@1" - "B3@1") / ("B4@1" + "B3@1")' style="font-family:Consolas,monospace">${esc(state.expression)}</textarea>
      <div class="gwx-grid-2" style="margin-top:8px">
       <div class="gwx-field"><label class="gwx-label">像元大小（可选）</label><input type="text" class="gwx-input gwx-cellsize" placeholder="留空自动确定" value="${esc(state.cellSize)}"/></div>
       <div class="gwx-field"><label class="gwx-label">输出范围（可选）</label><input type="text" class="gwx-input gwx-extent" placeholder="minx, miny, maxx, maxy" value="${esc(state.extent)}"/></div>
      </div>
     </div>`;
   } else if (mode === "reclassify_raster") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">输入栅格</span></div>
      <div class="gwx-field">${rasterSelectHtml("gwx-input-raster", state.inputPath)}</div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">栅格波段</label>${bandSelectHtml("gwx-band-sel", state.inputPath, state.band)}</div>
       <div class="gwx-field"><label class="gwx-label">区间边界规则</label>
        <select class="gwx-select gwx-boundary-sel">${BOUNDARY_OPTIONS.map(o => `<option value="${o.key}"${o.key === state.rangeBoundaries ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
       </div>
      </div>
      <label class="gwx-check-row"><input type="checkbox" class="gwx-nd-missing"${state.nodataForMissing ? " checked" : ""}/> 未匹配像元设为 NoData（不勾选则保留原值）</label>
     </div>
     <div class="gwx-section">
      <div class="gwx-section-head">
       <span class="gwx-section-title">重分类区间表（支持 -inf / inf）</span>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-add-rule" style="padding:3px 10px;font-size:12px">+ 添加区间</button>
      </div>
      <div class="gwx-table-wrap">
       <table class="gwx-table">
        <thead><tr>
         <th style="text-align:left">最小值</th>
         <th style="text-align:left">最大值</th>
         <th style="text-align:left">新值</th>
         <th style="width:64px;text-align:center">操作</th>
        </tr></thead>
        <tbody>${state.rules.map((r, i) => `
         <tr data-ridx="${i}">
          <td style="padding:4px 6px"><input type="text" class="gwx-input gwx-rule-min" data-idx="${i}" value="${esc(r.min)}"/></td>
          <td style="padding:4px 6px"><input type="text" class="gwx-input gwx-rule-max" data-idx="${i}" value="${esc(r.max)}"/></td>
          <td style="padding:4px 6px"><input type="text" class="gwx-input gwx-rule-val" data-idx="${i}" value="${esc(r.value)}"/></td>
          <td style="padding:4px 6px;text-align:center"><button type="button" class="gwx-btn gwx-btn-secondary gwx-del-rule" data-idx="${i}" style="padding:2px 8px;font-size:12px">删除</button></td>
         </tr>`).join("")}
        </tbody>
       </table>
      </div>
     </div>`;
   } else if (mode === "extract_raster") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">输入与参考网格</span></div>
      <div class="gwx-field"><label class="gwx-label">输入栅格</label>${rasterSelectHtml("gwx-input-raster", state.inputPath)}</div>
      <div class="gwx-field"><label class="gwx-label">参考栅格（可选，决定对齐网格与坐标系）</label>${rasterSelectHtml("gwx-ref-raster", state.referencePath, "留空则使用输入栅格自身网格")}</div>
      <div class="gwx-field"><label class="gwx-label">重采样方法</label>
       <select class="gwx-select gwx-resample-sel">${RESAMPLING_OPTIONS.map(o => `<option value="${o.key}"${o.key === state.resampling ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">像元宽度 X（可选）</label><input type="text" class="gwx-input gwx-cx" placeholder="留空使用参考网格" value="${esc(state.cellSizeX)}"/></div>
       <div class="gwx-field"><label class="gwx-label">像元高度 Y（可选）</label><input type="text" class="gwx-input gwx-cy" placeholder="留空使用参考网格" value="${esc(state.cellSizeY)}"/></div>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">输出坐标系（可选）</label><div style="display:flex;gap:6px"><input type="text" class="gwx-input gwx-out-crs" style="flex:1" placeholder="如 EPSG:4490 / EPSG:4549" value="${esc(state.outputCrs)}"/><button type="button" class="gwx-btn gwx-btn-secondary gwx-pick-crs" style="padding:4px 9px;font-size:12px">选择…</button></div></div>
       <div class="gwx-field"><label class="gwx-label">矩形提取范围（可选）</label><input type="text" class="gwx-input gwx-extent" placeholder="minx, miny, maxx, maxy" value="${esc(state.extent)}"/></div>
      </div>
     </div>`;
   } else if (mode === "cell_statistics" || mode === "raster_boolean_and" || mode === "raster_boolean_or") {
    const statObj = CELL_STATS.find(s => s.key === state.statistic) || CELL_STATS[0];
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">参考网格栅格</span></div>
      <div class="gwx-field">${rasterSelectHtml("gwx-ref-raster", state.referencePath)}</div>
      <div class="gwx-hint">参考栅格决定结果范围、坐标系和行列数，不会自动加入参与列表。</div>
     </div>
     ${renderMultiRasterList()}
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">运算参数</span></div>
      ${mode === "cell_statistics" ? `
       <div class="gwx-field"><label class="gwx-label">统计方法</label>
        <select class="gwx-select gwx-cellstat-sel">${CELL_STATS.map(s => `<option value="${s.key}"${s.key === state.statistic ? " selected" : ""}>${esc(s.label)}</option>`).join("")}</select>
       </div>
       <div class="gwx-hint" style="margin-bottom:8px">${esc(statObj.hint)}</div>
       <label class="gwx-check-row"><input type="checkbox" class="gwx-ignore-nd"${state.ignoreNoData ? " checked" : ""}/> 跳过缺失值（NoData）</label>
      ` : `
       <div class="gwx-grid-2">
        <div class="gwx-field"><label class="gwx-label">输出数据类型</label>
         <select class="gwx-select gwx-dtype-sel">${DTYPES.map(d => `<option value="${d}"${d === state.dataType ? " selected" : ""}>${d}</option>`).join("")}</select>
        </div>
        <div class="gwx-field"><label class="gwx-label">输出 NoData 值</label><input type="text" class="gwx-input gwx-nd-val" value="${esc(state.noDataValue)}"/></div>
       </div>
      `}
     </div>`;
   } else if (mode === "slope" || mode === "aspect") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">高程栅格（DEM）</span></div>
      <div class="gwx-field">${rasterSelectHtml("gwx-input-raster", state.inputPath)}</div>
      ${mode === "slope" ? `
       <div class="gwx-grid-2">
        <div class="gwx-field"><label class="gwx-label">高程单位</label>
         <select class="gwx-select gwx-elev-unit">
          <option value="meters"${state.elevationUnit === "meters" ? " selected" : ""}>米 (m)</option>
          <option value="feet"${state.elevationUnit === "feet" ? " selected" : ""}>英尺 (ft)</option>
         </select>
        </div>
        <div class="gwx-field"><label class="gwx-label">坡度输出单位</label>
         <select class="gwx-select gwx-slope-unit">
          <option value="degree"${state.slopeUnit === "degree" ? " selected" : ""}>角度 (°)</option>
          <option value="percent"${state.slopeUnit === "percent" ? " selected" : ""}>百分比 (%)</option>
         </select>
        </div>
       </div>
      ` : `
       <label class="gwx-check-row"><input type="checkbox" class="gwx-zero-flat"${state.zeroForFlat ? " checked" : ""}/> 平地区域输出 0（默认输出 -9999 NoData）</label>
       <label class="gwx-check-row"><input type="checkbox" class="gwx-trig"${state.trigonometric ? " checked" : ""}/> 使用三角角度（东为 0° 逆时针，默认北为 0° 顺时针）</label>
      `}
     </div>`;
   } else if (mode === "raster_statistics" || mode === "raster_unique_values") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">输入栅格</span></div>
      <div class="gwx-field">${rasterSelectHtml("gwx-input-raster", state.inputPath)}</div>
      <div class="gwx-field"><label class="gwx-label">统计波段</label>${bandSelectHtml("gwx-band-sel", state.inputPath, state.band)}</div>
     </div>`;
   } else if (mode === "raster_zonal_statistics") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">数值与分区栅格</span></div>
      <div class="gwx-field"><label class="gwx-label">数值栅格</label>${rasterSelectHtml("gwx-input-raster", state.inputPath)}</div>
      <div class="gwx-field"><label class="gwx-label">数值波段</label>${bandSelectHtml("gwx-band-sel", state.inputPath, state.band)}</div>
      <div class="gwx-field"><label class="gwx-label">分区栅格</label>${rasterSelectHtml("gwx-zones-raster", state.zonesPath)}</div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">分区波段</label>${bandSelectHtml("gwx-zband-sel", state.zonesPath, state.zonesBand)}</div>
       <div class="gwx-field"><label class="gwx-label">参考对齐网格</label>
        <select class="gwx-select gwx-refgrid-sel">
         <option value="value"${state.refGrid === "value" ? " selected" : ""}>数值栅格的网格</option>
         <option value="zones"${state.refGrid === "zones" ? " selected" : ""}>分区栅格的网格</option>
        </select>
       </div>
      </div>
     </div>`;
   }

   html += renderOutputSection();
   bodyEl.innerHTML = html;
   bindBodyEvents();
  }

  function refreshSuggestedOutput() {
   if (meta.outKind === "report") return;
   const fmtObj = formats.find(f => f.key === state.outputFormat) || formats[0];
   const ref = state.inputPath || state.referencePath || [...state.selectedPaths][0] || "";
   if (ref) state.outputPath = suggestOutPath(ref, meta.suffix, fmtObj.ext);
  }

  function bindBodyEvents() {
   const bindSelectAndBrowse = (cls, prop, onAfter) => {
    const sel = bodyEl.querySelector("." + cls);
    const btn = bodyEl.querySelector("." + cls + "-browse");
    if (sel) sel.addEventListener("change", async () => {
     state[prop] = sel.value;
     if (sel.value) await ensureRasterMeta(sel.value);
     if (onAfter) onAfter();
     renderBody();
    });
    if (btn) btn.addEventListener("click", async () => {
     const p = await pickFile({ mode: "open", title: "选择栅格文件" });
     if (!p) return;
     addRasterToPool(p);
     state[prop] = p;
     await ensureRasterMeta(p);
     if (onAfter) onAfter();
     renderBody();
    });
   };

   bindSelectAndBrowse("gwx-input-raster", "inputPath", () => { state.band = 1; refreshSuggestedOutput(); });
   bindSelectAndBrowse("gwx-ref-raster", "referencePath", () => { if (!state.inputPath) refreshSuggestedOutput(); });
   bindSelectAndBrowse("gwx-zones-raster", "zonesPath", () => { state.zonesBand = 1; });

   bodyEl.querySelector(".gwx-band-sel")?.addEventListener("change", e => { state.band = Number(e.target.value) || 1; });
   bodyEl.querySelector(".gwx-zband-sel")?.addEventListener("change", e => { state.zonesBand = Number(e.target.value) || 1; });
   bodyEl.querySelector(".gwx-refgrid-sel")?.addEventListener("change", e => { state.refGrid = e.target.value; });

   // Multi-raster list (in-place filter preserves IME & focus)
   bodyEl.querySelector(".gwx-rfilter")?.addEventListener("input", e => {
    state.rasterFilter = e.target.value;
    const q = state.rasterFilter.trim().toLowerCase();
    bodyEl.querySelectorAll(".gwx-vlist-row[data-rpath]").forEach(row => {
     const name = (row.querySelector(".gwx-vlist-name")?.textContent || "").toLowerCase();
     const rp = (row.dataset.rpath || "").toLowerCase();
     row.hidden = Boolean(q && !name.includes(q) && !rp.includes(q));
    });
   });
   bodyEl.querySelectorAll(".gwx-multi-r-chk").forEach(chk => {
    chk.addEventListener("change", async () => {
     if (chk.checked) {
      state.selectedPaths.add(chk.value);
      await ensureRasterMeta(chk.value);
     } else {
      state.selectedPaths.delete(chk.value);
     }
     if (!state.outputPath) refreshSuggestedOutput();
     renderBody();
    });
   });
   bodyEl.querySelector(".gwx-add-ext-raster")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "open", title: "添加外部栅格文件" });
    if (!p) return;
    addRasterToPool(p);
    state.selectedPaths.add(p);
    await ensureRasterMeta(p);
    if (!state.referencePath) state.referencePath = p;
    if (!state.outputPath) refreshSuggestedOutput();
    renderBody();
   });

   // Calculator expression
   const exprEl = bodyEl.querySelector(".gwx-expr-input");
   if (exprEl) {
    exprEl.addEventListener("input", () => { state.expression = exprEl.value; });
    const insertAtCursor = text => {
     const start = exprEl.selectionStart ?? exprEl.value.length;
     const end = exprEl.selectionEnd ?? exprEl.value.length;
     const pad = start > 0 && exprEl.value[start - 1] !== " " && text !== "(" && text !== ")" ? " " : "";
     exprEl.value = exprEl.value.slice(0, start) + pad + text + exprEl.value.slice(end);
     state.expression = exprEl.value;
     exprEl.focus();
     const pos = start + pad.length + text.length;
     exprEl.setSelectionRange(pos, pos);
    };
    bodyEl.querySelector(".gwx-insert-band")?.addEventListener("click", () => {
     const val = bodyEl.querySelector(".gwx-band-token-sel")?.value;
     if (val) insertAtCursor(val);
    });
    bodyEl.querySelectorAll(".gwx-op-btn").forEach(b => {
     b.addEventListener("click", () => insertAtCursor(b.dataset.op));
    });
   }
   bodyEl.querySelector(".gwx-cellsize")?.addEventListener("input", e => { state.cellSize = e.target.value; });
   bodyEl.querySelector(".gwx-extent")?.addEventListener("input", e => { state.extent = e.target.value; });

   // Reclassify rules
   bodyEl.querySelector(".gwx-boundary-sel")?.addEventListener("change", e => { state.rangeBoundaries = e.target.value; });
   bodyEl.querySelector(".gwx-nd-missing")?.addEventListener("change", e => { state.nodataForMissing = e.target.checked; });
   bodyEl.querySelector(".gwx-add-rule")?.addEventListener("click", () => {
    const last = state.rules[state.rules.length - 1];
    const nextMin = last ? last.max : "0";
    state.rules.push({ min: nextMin, max: "inf", value: String(state.rules.length + 1) });
    renderBody();
   });
   bodyEl.querySelectorAll(".gwx-rule-min").forEach(i => i.addEventListener("input", () => { state.rules[Number(i.dataset.idx)].min = i.value; }));
   bodyEl.querySelectorAll(".gwx-rule-max").forEach(i => i.addEventListener("input", () => { state.rules[Number(i.dataset.idx)].max = i.value; }));
   bodyEl.querySelectorAll(".gwx-rule-val").forEach(i => i.addEventListener("input", () => { state.rules[Number(i.dataset.idx)].value = i.value; }));
   bodyEl.querySelectorAll(".gwx-del-rule").forEach(b => b.addEventListener("click", () => {
    state.rules.splice(Number(b.dataset.idx), 1);
    renderBody();
   }));

   // Extract / Cell / Terrain
   bodyEl.querySelector(".gwx-resample-sel")?.addEventListener("change", e => { state.resampling = e.target.value; });
   bodyEl.querySelector(".gwx-cx")?.addEventListener("input", e => { state.cellSizeX = e.target.value; });
   bodyEl.querySelector(".gwx-cy")?.addEventListener("input", e => { state.cellSizeY = e.target.value; });
   bodyEl.querySelector(".gwx-out-crs")?.addEventListener("input", e => { state.outputCrs = e.target.value; });
   bodyEl.querySelector(".gwx-pick-crs")?.addEventListener("click", async () => {
    if (typeof window.GWCrsPicker?.pick === "function") {
     const code = await window.GWCrsPicker.pick({ current: state.outputCrs || "EPSG:4490", title: "选择输出坐标系" });
     if (code !== null && code !== undefined) { state.outputCrs = code; renderBody(); }
    }
   });
   bodyEl.querySelector(".gwx-cellstat-sel")?.addEventListener("change", e => { state.statistic = e.target.value; renderBody(); });
   bodyEl.querySelector(".gwx-ignore-nd")?.addEventListener("change", e => { state.ignoreNoData = e.target.checked; });
   bodyEl.querySelector(".gwx-dtype-sel")?.addEventListener("change", e => { state.dataType = e.target.value; });
   bodyEl.querySelector(".gwx-nd-val")?.addEventListener("input", e => { state.noDataValue = e.target.value; });
   bodyEl.querySelector(".gwx-elev-unit")?.addEventListener("change", e => { state.elevationUnit = e.target.value; });
   bodyEl.querySelector(".gwx-slope-unit")?.addEventListener("change", e => { state.slopeUnit = e.target.value; });
   bodyEl.querySelector(".gwx-zero-flat")?.addEventListener("change", e => { state.zeroForFlat = e.target.checked; });
   bodyEl.querySelector(".gwx-trig")?.addEventListener("change", e => { state.trigonometric = e.target.checked; });

   // Output controls
   bodyEl.querySelectorAll(".gwx-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
     state.outputMode = btn.dataset.outmode;
     renderBody();
    });
   });
   bodyEl.querySelector(".gwx-out-fmt")?.addEventListener("change", e => {
    state.outputFormat = e.target.value;
    const fmtObj = formats.find(f => f.key === state.outputFormat) || formats[0];
    if (state.outputPath) state.outputPath = state.outputPath.replace(/\.[^.\\/]+$/, "") + fmtObj.ext;
    else refreshSuggestedOutput();
    renderBody();
   });
   bodyEl.querySelector(".gwx-out-path")?.addEventListener("input", e => { state.outputPath = e.target.value; });
   bodyEl.querySelector(".gwx-out-browse")?.addEventListener("click", async () => {
    const fmtObj = formats.find(f => f.key === state.outputFormat) || formats[0];
    const p = await pickFile({ mode: "save", title: "选择输出保存路径", defaultPath: state.outputPath, filters: fmtObj.ext, formats });
    if (p) { state.outputPath = p; renderBody(); }
   });
   bodyEl.querySelector(".gwx-overwrite-chk")?.addEventListener("change", e => { state.overwrite = e.target.checked; });
   bodyEl.querySelector(".gwx-html-out")?.addEventListener("input", e => { state.outputHtmlPath = e.target.value; });
   bodyEl.querySelector(".gwx-html-browse")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "save", title: "保存 HTML 报告", defaultPath: state.outputHtmlPath, filters: ".html", formats: [{ ext: ".html", label: "HTML 统计报告" }] });
    if (p) { state.outputHtmlPath = p; renderBody(); }
   });
  }

  function buildParams() {
   const docId = window.GWDocuments?.activeId || "default";
   const base = {
    mode,
    documentId: docId,
    outputMode: state.outputMode,
    outputFormat: state.outputFormat,
    outputPath: state.outputPath,
    outputHtmlPath: state.outputHtmlPath,
    overwrite: state.overwrite,
    autoLoad: Boolean(autoLoadChk?.checked),
   };
   if (mode === "calculate_raster") {
    const rasters = state.rasterPool.filter(r => state.selectedPaths.has(r.path)).map(r => ({ path: r.path, name: r.name }));
    return { ...base, rasters, expression: state.expression, cellSize: state.cellSize, outputCrs: state.outputCrs, extent: state.extent };
   }
   if (mode === "reclassify_raster") {
    return { ...base, inputPath: state.inputPath, band: state.band, rangeBoundaries: state.rangeBoundaries, nodataForMissing: state.nodataForMissing, rules: state.rules };
   }
   if (mode === "extract_raster") {
    return { ...base, inputPath: state.inputPath, referencePath: state.referencePath, resampling: state.resampling, cellSizeX: state.cellSizeX, cellSizeY: state.cellSizeY, outputCrs: state.outputCrs, extent: state.extent };
   }
   if (mode === "cell_statistics" || mode === "raster_boolean_and" || mode === "raster_boolean_or") {
    const rasters = [...state.selectedPaths].map(p => ({ path: p }));
    return { ...base, referencePath: state.referencePath, rasters, statistic: state.statistic, ignoreNoData: state.ignoreNoData, dataType: state.dataType, noDataValue: state.noDataValue };
   }
   if (mode === "slope" || mode === "aspect") {
    return { ...base, inputPath: state.inputPath, elevationUnit: state.elevationUnit, slopeUnit: state.slopeUnit, zeroForFlat: state.zeroForFlat, trigonometric: state.trigonometric };
   }
   if (mode === "raster_statistics" || mode === "raster_unique_values") {
    return { ...base, inputPath: state.inputPath, band: state.band };
   }
   if (mode === "raster_zonal_statistics") {
    return { ...base, inputPath: state.inputPath, band: state.band, zonesPath: state.zonesPath, zonesBand: state.zonesBand, refGrid: state.refGrid };
   }
   return base;
  }

  async function loadResultToMap(outputPath) {
   if (!autoLoadChk?.checked || !outputPath) return;
   try {
    if (typeof window.GWSystem?.loadFile === "function") {
     await window.GWSystem.loadFile(outputPath);
    }
   } catch (err) {
    toast("结果已生成，自动加载地图失败：" + (err?.message || err), true);
   }
  }

  async function pollTask(taskId) {
   try {
    const res = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
    const t = res?.task || res || {};
    if (t.status === "running" || t.status === "queued") {
     showStatus("progress", t.message || "正在执行栅格分析...", Number(t.progress || 10));
     state.pollTimer = setTimeout(() => pollTask(taskId), 400);
     return;
    }
    stopPolling();
    state.running = false;
    runBtn.disabled = false;
    cancelBtn.textContent = "关闭";
    if (t.status === "completed" || t.status === "succeeded") {
     const r = t.result || {};
     if (r.reportRows) {
      state.reportRows = r.reportRows;
      renderBody();
     }
     const detail = r.outputType === "report"
      ? `有效像元 ${r.validPixels ?? 0}`
      : r.outputType === "table"
       ? `输出 ${r.outputCount ?? 0} 条记录`
       : `输出 ${r.width ?? 0}×${r.height ?? 0} 栅格`;
     const msg = `${meta.title}完成：${detail}（耗时 ${r.elapsedMs ?? 0} ms）`;
     showStatus("ok", msg);
     toast(msg, false);
     if (r.outputPath && r.outputType !== "table" && r.outputType !== "report") await loadResultToMap(r.outputPath);
     return;
    }
    const errMsg = t.status === "cancelled" ? "栅格分析任务已取消" : (t.error || "栅格分析失败");
    showStatus("error", errMsg);
    toast(errMsg, true);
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
   state.running = true;
   runBtn.disabled = true;
   cancelBtn.textContent = "取消任务";
   showStatus("progress", "正在提交栅格分析任务...", 3);
   try {
    const res = await api("/api/tasks", { method: "POST", data: { kind: "raster_analysis", params } });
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
    showStatus("info", "已请求取消栅格分析任务");
    return;
   }
   stopPolling();
   closeActiveDialog();
  }

  runBtn.addEventListener("click", startRun);
  cancelBtn.addEventListener("click", handleCancelOrClose);
  closeBtn.addEventListener("click", () => { stopPolling(); closeActiveDialog(); });
  backdrop.addEventListener("click", e => {
   if (e.target === backdrop && !state.running) { stopPolling(); closeActiveDialog(); }
  });
  const onKeyDown = e => {
   if (e.key === "Escape" && activeDialog === backdrop && !state.running && !document.querySelector(".zg-path-picker-backdrop,.gw-crs-backdrop")) {
    stopPolling(); closeActiveDialog(); document.removeEventListener("keydown", onKeyDown);
   }
  };
  document.addEventListener("keydown", onKeyDown);

  renderBody();
  Promise.all(state.rasterPool.slice(0, 8).map(r => ensureRasterMeta(r.path))).then(() => {
   if (activeDialog === backdrop) renderBody();
  });
 }

 function handle(cmdId) {
  const mode = CMD_TO_MODE[cmdId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisRaster = { open: openDialog, handle, close: closeActiveDialog };
})();
