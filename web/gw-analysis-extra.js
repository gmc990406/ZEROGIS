/**
 * Spatial Analysis Extra dialogs for GeoWorkspaceStudio
 * Covers remaining 3 Ribbon groups on「分析」tab (13 operations):
 *   密度与分布 (g6):
 *     g6-a1       -> kernel_density            (核密度／热力分析)
 *     g6-a2       -> line_density              (线密度)
 *     g6-a3       -> nearest_distribution      (最近邻分布分析)
 *     g6-a4       -> mean_center               (平均中心)
 *   包络分析 (g7):
 *     g7-a1       -> minimum_bounding_geometry (最小外包几何)
 *   分析前处理 (g8):
 *     g8-a1.item1 -> check_validity            (几何有效性检查)
 *     g8-a1.item2 -> fix_geometries            (修复几何)
 *     g8-a1.item3 -> geometry_attributes       (添加几何指标)
 *     g8-a2.item1 -> reproject_layer           (图层重投影)
 *     g8-a2.item2 -> join_attributes           (按字段连接属性)
 *     g8-a3.item1 -> raster_pixels_to_points   (栅格像元转点)
 *     g8-a3.item2 -> raster_pixels_to_polygons (栅格像元转面)
 *     g8-a3.item3 -> drape                     (从栅格赋高程)
 */
(() => {
 const CMD_TO_MODE = {
  "gis.ref-analysis.g6-a1": "kernel_density",
  "gis.ref-analysis.g6-a2": "line_density",
  "gis.ref-analysis.g6-a3": "nearest_distribution",
  "gis.ref-analysis.g6-a4": "mean_center",
  "gis.ref-analysis.g7-a1": "minimum_bounding_geometry",
  "gis.ref-analysis.g8-a1.item1": "check_validity",
  "gis.ref-analysis.g8-a1.item2": "fix_geometries",
  "gis.ref-analysis.g8-a1.item3": "geometry_attributes",
  "gis.ref-analysis.g8-a2.item1": "reproject_layer",
  "gis.ref-analysis.g8-a2.item2": "join_attributes",
  "gis.ref-analysis.g8-a3.item1": "raster_pixels_to_points",
  "gis.ref-analysis.g8-a3.item2": "raster_pixels_to_polygons",
  "gis.ref-analysis.g8-a3.item3": "drape",
 };

 const MODE_META = {
  kernel_density: {
   kicker: "DENSITY · 密度与分布", title: "核密度／热力分析",
   subtitle: "基于点要素与搜索半径生成核密度栅格表面",
   outKind: "raster", suffix: "_kde", icon: "◎",
  },
  line_density: {
   kicker: "DENSITY · 密度与分布", title: "线密度",
   subtitle: "按搜索半径统计单位面积内的线要素长度密度",
   outKind: "raster", suffix: "_ldens", icon: "〰",
  },
  nearest_distribution: {
   kicker: "DENSITY · 密度与分布", title: "最近邻分布分析",
   subtitle: "计算平均最近邻指数 R 与 Z 得分，判断聚集或离散模式",
   outKind: "report", suffix: "_nn_report", icon: "∴",
  },
  mean_center: {
   kicker: "DENSITY · 密度与分布", title: "平均中心",
   subtitle: "按全图层或分组计算要素加权几何中心点",
   outKind: "vector", suffix: "_meancenter", icon: "⊕",
  },
  minimum_bounding_geometry: {
   kicker: "ENVELOPE · 包络分析", title: "最小外包几何",
   subtitle: "生成外接矩形、最小旋转矩形、最小外接圆或凸包",
   outKind: "vector", suffix: "_mbg", icon: "⬠",
  },
  check_validity: {
   kicker: "PREPARATION · 几何处理", title: "几何有效性检查",
   subtitle: "逐要素检查自相交与拓扑错误，写出标记结果并汇总统计",
   outKind: "vector", suffix: "_validity", icon: "✓",
  },
  fix_geometries: {
   kicker: "PREPARATION · 几何处理", title: "修复几何",
   subtitle: "自动修复自相交、环方向与退化几何，生成有效副本",
   outKind: "vector", suffix: "_fixed", icon: "🔧",
  },
  geometry_attributes: {
   kicker: "PREPARATION · 几何处理", title: "添加几何指标",
   subtitle: "为点/线/面要素计算坐标、长度、面积与周长字段",
   outKind: "vector", suffix: "_geom_attr", icon: "📏",
  },
  reproject_layer: {
   kicker: "PREPARATION · 投影与关联", title: "图层重投影",
   subtitle: "将矢量图层精准转换至目标坐标系",
   outKind: "vector", suffix: "_reproj", icon: "🌐",
  },
  join_attributes: {
   kicker: "PREPARATION · 投影与关联", title: "按字段连接属性",
   subtitle: "依据公共字段将外部图层或属性表字段关联至目标图层",
   outKind: "vector", suffix: "_joined", icon: "🔗",
  },
  raster_pixels_to_points: {
   kicker: "PREPARATION · 栅格转换", title: "栅格像元转点",
   subtitle: "将栅格每个有效像元中心转换为带数值属性的点要素",
   outKind: "vector", suffix: "_px_pts", icon: "∷",
  },
  raster_pixels_to_polygons: {
   kicker: "PREPARATION · 栅格转换", title: "栅格像元转面",
   subtitle: "将栅格每个有效像元网格转换为带数值属性的多边形",
   outKind: "vector", suffix: "_px_poly", icon: "▦",
  },
  drape: {
   kicker: "PREPARATION · 栅格转换", title: "从栅格赋高程",
   subtitle: "采样高程栅格为矢量顶点赋予 Z 坐标并可选写入高程字段",
   outKind: "vector", suffix: "_draped", icon: "⛰",
  },
 };

 const RASTER_FORMATS = [
  { key: "tif", label: "GeoTIFF (.tif) · 推荐", ext: ".tif" },
  { key: "cog", label: "Cloud Optimized GeoTIFF (.tif)", ext: ".tif" },
  { key: "img", label: "Erdas Imagine (.img)", ext: ".img" },
  { key: "asc", label: "Arc/Info ASCII Grid (.asc)", ext: ".asc" },
  { key: "gpkg", label: "GeoPackage 栅格 (.gpkg)", ext: ".gpkg" },
  { key: "png", label: "PNG 影像 (.png)", ext: ".png" },
  { key: "jpg", label: "JPEG 影像 (.jpg)", ext: ".jpg" },
  { key: "bmp", label: "BMP 影像 (.bmp)", ext: ".bmp" },
 ];

 const VECTOR_FORMATS = [
  { key: "gpkg", label: "GeoPackage (.gpkg) · 推荐", ext: ".gpkg" },
  { key: "shp", label: "ESRI Shapefile (.shp)", ext: ".shp" },
  { key: "geojson", label: "GeoJSON (.geojson)", ext: ".geojson" },
  { key: "fgb", label: "FlatGeobuf (.fgb)", ext: ".fgb" },
  { key: "sqlite", label: "SQLite / SpatiaLite (.sqlite)", ext: ".sqlite" },
  { key: "kml", label: "KML (.kml)", ext: ".kml" },
  { key: "gml", label: "GML (.gml)", ext: ".gml" },
  { key: "tab", label: "MapInfo TAB (.tab)", ext: ".tab" },
  { key: "csv", label: "CSV 表格 (.csv)", ext: ".csv" },
  { key: "xlsx", label: "Excel 工作簿 (.xlsx)", ext: ".xlsx" },
 ];

 const CRS_PRESETS = [
  { code: "EPSG:4490", label: "CGCS2000 地理坐标系 (EPSG:4490)" },
  { code: "EPSG:4326", label: "WGS 84 地理坐标系 (EPSG:4326)" },
  { code: "EPSG:3857", label: "Web Mercator 投影 (EPSG:3857)" },
  { code: "EPSG:4547", label: "CGCS2000 / 3° 带 CM 114E (EPSG:4547)" },
  { code: "EPSG:4548", label: "CGCS2000 / 3° 带 CM 117E (EPSG:4548)" },
  { code: "EPSG:4549", label: "CGCS2000 / 3° 带 CM 120E (EPSG:4549)" },
  { code: "EPSG:4528", label: "CGCS2000 / 3° 带 40 带 (EPSG:4528)" },
  { code: "EPSG:32650", label: "WGS 84 / UTM Zone 50N (EPSG:32650)" },
  { code: "EPSG:32651", label: "WGS 84 / UTM Zone 51N (EPSG:32651)" },
 ];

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
 function baseName(p) {
  const s = String(p || "").replace(/\\/g, "/");
  const last = s.split("/").pop() || "layer";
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

 function listMapLayers() {
  const layers = window.GeoWorkspace?.state?.layers || [];
  const vectors = [];
  const rasters = [];
  for (const l of layers) {
   if (!l || l.missing || !l.sourcePath) continue;
   if (l.kind === "raster" || l.type === "raster" || isRasterPath(l.sourcePath)) {
    rasters.push({ id: l.id, name: l.name || baseName(l.sourcePath), path: l.sourcePath });
   } else {
    vectors.push({
     id: l.id,
     name: l.name || baseName(l.sourcePath),
     path: l.sourcePath,
     layer: l.sourceLayer || "",
     kind: l.kind || "vector",
    });
   }
  }
  return { vectors, rasters };
 }

 async function pickFile(opts) {
  const isSave = opts.mode === "save";
  const defPath = String(opts.defaultPath || "");
  const initialDir = dirOf(defPath);
  if (isSave && typeof window.GWPathPicker?.pickSave === "function") {
   const ext = String(opts.filters || ".gpkg").split(",")[0].trim() || ".gpkg";
   const saveFormats = Array.isArray(opts.formats) && opts.formats.length
    ? opts.formats.map(f => ({ ext: f.ext, label: `${f.label} (*${f.ext})` }))
    : [{ ext, label: `${ext.slice(1).toUpperCase()} (*${ext})` }];
   const res = await window.GWPathPicker.pickSave({
    title: opts.title || "选择保存路径",
    defaultName: baseName(defPath) || "analysis_output",
    defaultExt: ext,
    formats: saveFormats,
    initialPath: initialDir,
    workspaceOnly: false,
   });
   return typeof res === "string" ? res : (res?.path || "");
  }
  if (!isSave && typeof window.GWPathPicker?.pick === "function") {
   const res = await window.GWPathPicker.pick({
    mode: opts.kind || "data",
    title: opts.title || "选择数据文件",
    initialPath: initialDir,
    allowedExtensions: opts.allowedExtensions || null,
    workspaceOnly: false,
   });
   return typeof res === "string" ? res : (res?.path || "");
  }
  const entered = await window.GWUI?.promptText?.({ title: opts.title || "请输入文件路径", defaultValue: defPath });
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
  if (activeDialog) { activeDialog.remove(); activeDialog = null;
  document.dispatchEvent(new CustomEvent("gw:dialog-closed")); }
 }

 function openDialog(mode) {
  const meta = MODE_META[mode];
  if (!meta) return;
  ensureStyles();
  document.querySelectorAll(".gwx-backdrop").forEach(el => el.remove());
  closeActiveDialog();

  const { vectors, rasters } = listMapLayers();
  const isRasterInput = mode === "raster_pixels_to_points" || mode === "raster_pixels_to_polygons";
  const formats = meta.outKind === "raster" ? RASTER_FORMATS : VECTOR_FORMATS;
  const defaultFmt = formats[0].key;
  const activeMapLayer = window.GWSystem?.state?.layer;
  const initVec = (activeMapLayer && vectors.find(v => v.path === (activeMapLayer.sourcePath || activeMapLayer.path) && (!activeMapLayer.sourceLayer || v.layer === activeMapLayer.sourceLayer))) || vectors.find(v => Number(v.count ?? v.featureCount ?? v.sourceCount ?? 0) > 0) || vectors[0] || null;
  const initRas = rasters[0] || null;
  const initPath = isRasterInput ? (initRas?.path || "") : (initVec?.path || "");
  const initLayer = isRasterInput ? "" : (initVec?.layer || "");

  const state = {
   running: false, taskId: null, pollTimer: null,
   vectorPool: vectors.map(v => ({ ...v })),
   rasterPool: rasters.map(r => ({ ...r })),
   fieldCache: new Map(),
   bandCache: new Map(),
   inputPath: initPath,
   inputLayer: initLayer,
   // Density
   weightField: "",
   radius: "500",
   pixelSize: "30",
   kernel: "quartic",
   outputValues: "raw",
   // Group / envelope
   groupField: "",
   geometryType: "convex_hull",
   // Validity / fix / geometry attrs
   outputInvalidOnly: false,
   method: "structure",
   dropEmpty: true,
   calcMethod: "projected",
   distanceUnit: "m",
   areaUnit: "m2",
   // Reproject
   targetCrs: "EPSG:4490",
   // Join attributes
   joinPath: vectors[1]?.path || initVec?.path || "",
   joinLayer: vectors[1]?.layer || initVec?.layer || "",
   targetField: "",
   joinField: "",
   fieldsToCopy: new Set(),
   fieldFilter: "",
   joinType: "one_to_one",
   discardNonMatching: false,
   prefix: "",
   // Raster conversion / drape
   rasterPath: initRas?.path || "",
   band: 1,
   fieldName: "VALUE",
   skipNoData: true,
   noDataValue: "0",
   scale: "1",
   zField: "elev_z",
   // Output
   outputMode: meta.outKind === "report" ? "report" : "file",
   outputFormat: defaultFmt,
   outputPath: initPath ? suggestOutPath(initPath, meta.suffix, formats[0].ext) : "",
   outputHtmlPath: "",
   overwrite: false,
   reportRows: null,
  };

  const backdrop = document.createElement("div");
  backdrop.className = "gwx-backdrop";
  backdrop.innerHTML = `
   <div class="gwx-dialog" role="dialog" aria-modal="true">
    <div class="gwx-header">
     <div class="gwx-header-left">
      <div class="gwx-header-icon">${meta.icon}</div>
      <div>
       <div class="gwx-header-kicker">${esc(meta.kicker)}</div>
       <div class="gwx-header-title">${esc(meta.title)}</div>
       <div class="gwx-header-sub">${esc(meta.subtitle)}</div>
      </div>
     </div>
     <button type="button" class="gwx-close" data-gw-tip-desc="关闭">✕</button>
    </div>
    <div class="gwx-body"></div>
    <div class="gwx-status" style="display:none"></div>
    <div class="gwx-footer">
     <label class="gwx-autoload" style="${meta.outKind === "report" ? "visibility:hidden" : ""}">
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

  async function ensureVectorFields(path, layer) {
   if (!path) return [];
   const key = `${path}::${layer || ""}`;
   if (state.fieldCache.has(key)) return state.fieldCache.get(key);
   try {
    const res = await api("/api/analysis/extract/layer-meta", { method: "POST", data: { path, layer: layer || "" } });
    const fields = Array.isArray(res?.fields) ? res.fields : [];
    state.fieldCache.set(key, fields);
    return fields;
   } catch {
    state.fieldCache.set(key, []);
    return [];
   }
  }

  async function ensureRasterMeta(path) {
   if (!path) return null;
   if (state.bandCache.has(path)) return state.bandCache.get(path);
   try {
    const res = await api("/api/analysis/raster-meta", { method: "POST", data: { path } });
    state.bandCache.set(path, res);
    return res;
   } catch {
    state.bandCache.set(path, null);
    return null;
   }
  }

  function addVectorToPool(path) {
   if (!path) return null;
   let item = state.vectorPool.find(v => v.path.toLowerCase() === path.toLowerCase() && !v.layer);
   if (!item) {
    item = { id: "extv_" + Date.now(), name: baseName(path), path, layer: "", kind: "vector" };
    state.vectorPool.push(item);
   }
   return item;
  }

  function addRasterToPool(path) {
   if (!path) return null;
   let item = state.rasterPool.find(r => r.path.toLowerCase() === path.toLowerCase());
   if (!item) {
    item = { id: "extr_" + Date.now(), name: baseName(path), path };
    state.rasterPool.push(item);
   }
   return item;
  }

  function refreshSuggestedOutput() {
   const ref = state.inputPath || state.rasterPath || "";
   if (!ref) return;
   const fmtObj = formats.find(f => f.key === state.outputFormat) || formats[0];
   state.outputPath = suggestOutPath(ref, meta.suffix, fmtObj.ext);
  }

  function renderVectorSelect(cls, curPath, curLayer) {
   const curVal = `${curPath}::${curLayer || ""}`;
   if (!state.vectorPool.length) return `<select class="gwx-select ${cls}"><option value="">（当前无矢量图层，请点击浏览）</option></select>`;
   return `<select class="gwx-select ${cls}">${state.vectorPool.map(v => {
    const val = `${v.path}::${v.layer || ""}`;
    return `<option value="${esc(val)}" ${val === curVal ? "selected" : ""}>${esc(v.name)}${v.layer ? ` (${esc(v.layer)})` : ""}</option>`;
   }).join("")}</select>`;
  }

  function renderRasterSelect(cls, curPath) {
   if (!state.rasterPool.length) return `<select class="gwx-select ${cls}"><option value="">（当前无栅格图层，请点击浏览）</option></select>`;
   return `<select class="gwx-select ${cls}">${state.rasterPool.map(r => `<option value="${esc(r.path)}" ${r.path === curPath ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select>`;
  }

  function renderFieldSelect(cls, fields, curVal, emptyLabel) {
   const opts = [`<option value="">${esc(emptyLabel)}</option>`];
   for (const f of fields) {
    const n = f.name || f;
    opts.push(`<option value="${esc(n)}" ${n === curVal ? "selected" : ""}>${esc(n)}${f.type ? ` (${esc(f.type)})` : ""}</option>`);
   }
   return `<select class="gwx-select ${cls}">${opts.join("")}</select>`;
  }

  function renderBandSelect(cls, path, curBand) {
   const info = state.bandCache.get(path);
   const count = Math.max(1, Number(info?.bandCount || 1));
   const opts = [];
   for (let b = 1; b <= count; b++) opts.push(`<option value="${b}" ${b === Number(curBand) ? "selected" : ""}>波段 ${b}</option>`);
   return `<select class="gwx-select ${cls}">${opts.join("")}</select>`;
  }

  function renderReportTable() {
   if (!state.reportRows || !state.reportRows.length) return "";
   return `
    <div class="gwx-section">
     <div class="gwx-section-head"><span class="gwx-section-title">分析结果摘要</span></div>
     <div class="gwx-table-wrap">
      <table class="gwx-table">
       <thead><tr><th style="text-align:left">指标</th><th style="text-align:right">数值</th></tr></thead>
       <tbody>${state.reportRows.map(r => `<tr><td>${esc(r.label)}</td><td class="gwx-mono">${esc(r.value)}</td></tr>`).join("")}</tbody>
      </table>
     </div>
    </div>`;
  }

  function renderOutputSection() {
   if (meta.outKind === "report") {
    return `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">可选：导出 HTML 报告</span></div>
      <div style="display:flex;gap:8px">
       <input type="text" class="gwx-input gwx-html-out" placeholder="留空仅在弹窗内展示结果" value="${esc(state.outputHtmlPath)}"/>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-html-browse">浏览...</button>
      </div>
     </div>
     ${renderReportTable()}`;
   }
   return `
    <div class="gwx-section">
     <div class="gwx-section-head">
      <span class="gwx-section-title">输出结果</span>
      <div class="gwx-seg">
       <button type="button" class="gwx-seg-btn ${state.outputMode === "file" ? "active" : ""}" data-outmode="file">保存到文件</button>
       <button type="button" class="gwx-seg-btn ${state.outputMode === "temp" ? "active" : ""}" data-outmode="temp">临时图层</button>
      </div>
     </div>
     <div class="gwx-field">
      <label class="gwx-label">输出格式</label>
      <select class="gwx-select gwx-out-fmt">${formats.map(f => `<option value="${f.key}" ${f.key === state.outputFormat ? "selected" : ""}>${esc(f.label)}</option>`).join("")}</select>
     </div>
     ${state.outputMode === "file" ? `
     <div class="gwx-field">
      <label class="gwx-label">输出文件路径</label>
      <div style="display:flex;gap:8px">
       <input type="text" class="gwx-input gwx-out-path" value="${esc(state.outputPath)}"/>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-out-browse">浏览...</button>
      </div>
     </div>
     <label class="gwx-check-row"><input type="checkbox" class="gwx-overwrite-chk" ${state.overwrite ? "checked" : ""}/> 允许覆盖同名输出文件</label>
     ` : `<div class="gwx-hint">将自动输出到系统临时目录并在完成后加载到地图。</div>`}
    </div>
    ${renderReportTable()}`;
  }

  function renderBody() {
   const inFields = state.fieldCache.get(`${state.inputPath}::${state.inputLayer || ""}`) || [];
   const joinFields = state.fieldCache.get(`${state.joinPath}::${state.joinLayer || ""}`) || [];
   let html = "";

   if (isRasterInput) {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head">
       <span class="gwx-section-title">输入栅格</span>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-browse-in-raster">浏览栅格...</button>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">栅格图层</label>${renderRasterSelect("gwx-in-raster", state.inputPath)}</div>
       <div class="gwx-field"><label class="gwx-label">波段</label>${renderBandSelect("gwx-band", state.inputPath, state.band)}</div>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">像元值字段名</label><input type="text" class="gwx-input gwx-fieldname" value="${esc(state.fieldName)}"/></div>
       <div class="gwx-field" style="justify-content:flex-end"><label class="gwx-check-row"><input type="checkbox" class="gwx-skip-nd" ${state.skipNoData ? "checked" : ""}/> 跳过 NoData 像元</label></div>
      </div>
     </div>`;
   } else {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head">
       <span class="gwx-section-title">输入图层</span>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-browse-in-vec">浏览矢量...</button>
      </div>
      <div class="gwx-field">${renderVectorSelect("gwx-in-vec", state.inputPath, state.inputLayer)}</div>
     </div>`;
   }

   if (mode === "kernel_density" || mode === "line_density") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">密度参数</span></div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">搜索半径（米/地图单位）</label><input type="number" step="any" class="gwx-input gwx-radius" value="${esc(state.radius)}"/></div>
       <div class="gwx-field"><label class="gwx-label">输出像元大小</label><input type="number" step="any" class="gwx-input gwx-px" value="${esc(state.pixelSize)}"/></div>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">权重字段（可选）</label>${renderFieldSelect("gwx-weight-field", inFields, state.weightField, "无权重（均按 1 计算）")}</div>
       ${mode === "kernel_density" ? `
       <div class="gwx-field"><label class="gwx-label">核函数</label>
        <select class="gwx-select gwx-kernel">
         <option value="quartic" ${state.kernel === "quartic" ? "selected" : ""}>四次核 (Quartic)</option>
         <option value="epanechnikov" ${state.kernel === "epanechnikov" ? "selected" : ""}>Epanechnikov</option>
         <option value="triangular" ${state.kernel === "triangular" ? "selected" : ""}>三角核 (Triangular)</option>
         <option value="triweight" ${state.kernel === "triweight" ? "selected" : ""}>三权核 (Triweight)</option>
         <option value="uniform" ${state.kernel === "uniform" ? "selected" : ""}>均匀核 (Uniform)</option>
        </select>
       </div>` : `<div></div>`}
      </div>
     </div>`;
   } else if (mode === "mean_center") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">中心计算参数</span></div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">权重字段（可选）</label>${renderFieldSelect("gwx-weight-field", inFields, state.weightField, "等权重")}</div>
       <div class="gwx-field"><label class="gwx-label">分组字段（可选）</label>${renderFieldSelect("gwx-group-field", inFields, state.groupField, "全部要素合为一组")}</div>
      </div>
     </div>`;
   } else if (mode === "minimum_bounding_geometry") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">包络参数</span></div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">几何类型</label>
        <select class="gwx-select gwx-env-type">
         <option value="convex_hull" ${state.geometryType === "convex_hull" ? "selected" : ""}>凸包 (Convex Hull)</option>
         <option value="envelope" ${state.geometryType === "envelope" ? "selected" : ""}>最小外接矩形 (Envelope)</option>
         <option value="oriented_bbox" ${state.geometryType === "oriented_bbox" ? "selected" : ""}>最小旋转外接矩形 (OBB)</option>
         <option value="circle" ${state.geometryType === "circle" ? "selected" : ""}>最小外接圆 (Circle)</option>
        </select>
       </div>
       <div class="gwx-field"><label class="gwx-label">分组字段（可选）</label>${renderFieldSelect("gwx-group-field", inFields, state.groupField, "全部要素合为一组")}</div>
      </div>
     </div>`;
   } else if (mode === "check_validity") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">检查选项</span></div>
      <label class="gwx-check-row"><input type="checkbox" class="gwx-inv-only" ${state.outputInvalidOnly ? "checked" : ""}/> 仅输出无效几何要素（不勾选则保留全部并附加 _is_valid / _valid_err 字段）</label>
     </div>`;
   } else if (mode === "fix_geometries") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">修复选项</span></div>
      <label class="gwx-check-row"><input type="checkbox" class="gwx-drop-empty" ${state.dropEmpty ? "checked" : ""}/> 丢弃修复后仍为空的要素</label>
     </div>`;
   } else if (mode === "geometry_attributes") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">几何指标单位</span></div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">长度/周长单位</label>
        <select class="gwx-select gwx-dist-u">
         <option value="m" ${state.distanceUnit === "m" ? "selected" : ""}>米 (m)</option>
         <option value="km" ${state.distanceUnit === "km" ? "selected" : ""}>千米 (km)</option>
        </select>
       </div>
       <div class="gwx-field"><label class="gwx-label">面积单位</label>
        <select class="gwx-select gwx-area-u">
         <option value="m2" ${state.areaUnit === "m2" ? "selected" : ""}>平方米 (m²)</option>
         <option value="ha" ${state.areaUnit === "ha" ? "selected" : ""}>公顷 (ha)</option>
         <option value="mu" ${state.areaUnit === "mu" ? "selected" : ""}>亩 (mu)</option>
         <option value="km2" ${state.areaUnit === "km2" ? "selected" : ""}>平方千米 (km²)</option>
        </select>
       </div>
      </div>
     </div>`;
   } else if (mode === "reproject_layer") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head"><span class="gwx-section-title">目标坐标系</span></div>
      <div class="gwx-field"><label class="gwx-label">常用坐标系快捷选择</label>
       <select class="gwx-select gwx-crs-preset">
        ${CRS_PRESETS.map(c => `<option value="${c.code}" ${c.code === state.targetCrs ? "selected" : ""}>${esc(c.label)}</option>`).join("")}
       </select>
      </div>
      <div class="gwx-field"><label class="gwx-label">目标坐标系（支持任意 EPSG 代码或 WKT 定义）</label>
       <div style="display:flex;gap:8px">
        <input type="text" class="gwx-input gwx-target-crs" style="flex:1" value="${esc(state.targetCrs)}" placeholder="如 EPSG:4490"/>
        <button type="button" class="gwx-btn gwx-btn-secondary gwx-pick-crs">选择坐标系…</button>
       </div>
      </div>
     </div>`;
   } else if (mode === "join_attributes") {
    const q = state.fieldFilter.trim().toLowerCase();
    const visibleJoinFields = joinFields;
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head">
       <span class="gwx-section-title">连接表 / 外部图层</span>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-browse-join-vec">浏览文件...</button>
      </div>
      <div class="gwx-field">${renderVectorSelect("gwx-join-vec", state.joinPath, state.joinLayer)}</div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">目标图层连接字段</label>${renderFieldSelect("gwx-target-field", inFields, state.targetField, "请选择字段")}</div>
       <div class="gwx-field"><label class="gwx-label">外部表连接字段</label>${renderFieldSelect("gwx-join-field", joinFields, state.joinField, "请选择字段")}</div>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">连接方式</label>
        <select class="gwx-select gwx-join-type">
         <option value="one_to_one" ${state.joinType === "one_to_one" ? "selected" : ""}>一对一（取首条匹配）</option>
         <option value="one_to_many" ${state.joinType === "one_to_many" ? "selected" : ""}>一对多（展开所有匹配）</option>
        </select>
       </div>
       <div class="gwx-field"><label class="gwx-label">字段前缀（可选）</label><input type="text" class="gwx-input gwx-prefix" value="${esc(state.prefix)}" placeholder="如 j_"/></div>
      </div>
      <label class="gwx-check-row"><input type="checkbox" class="gwx-discard-unmatched" ${state.discardNonMatching ? "checked" : ""}/> 丢弃未匹配到的记录</label>
      <div class="gwx-field">
       <div class="gwx-section-head"><label class="gwx-label">保留连接字段（不勾选默认复制全部）</label><span class="gwx-hint">已选 ${state.fieldsToCopy.size} 个</span></div>
       <input type="text" class="gwx-input gwx-ffilter" placeholder="搜索字段名..." value="${esc(state.fieldFilter)}"/>
       <div class="gwx-vlist">
        ${visibleJoinFields.length ? visibleJoinFields.map(f => {
         const n = f.name || f;
         const hide = q && !String(n).toLowerCase().includes(q);
         return `<label class="gwx-vlist-row${state.fieldsToCopy.has(n) ? " is-selected" : ""}"${hide ? " hidden" : ""}><input type="checkbox" class="gwx-copy-f-chk" data-fname="${esc(n)}" ${state.fieldsToCopy.has(n) ? "checked" : ""}/><span class="gwx-vlist-name">${esc(n)}</span><span class="gwx-vlist-meta">${esc(f.type || "")}</span></label>`;
        }).join("") : `<div class="gwx-hint" style="padding:8px">暂无可选字段</div>`}
       </div>
      </div>
     </div>`;
   } else if (mode === "drape") {
    html += `
     <div class="gwx-section">
      <div class="gwx-section-head">
       <span class="gwx-section-title">高程栅格</span>
       <button type="button" class="gwx-btn gwx-btn-secondary gwx-browse-drape-raster">浏览栅格...</button>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">高程栅格图层</label>${renderRasterSelect("gwx-drape-raster", state.rasterPath)}</div>
       <div class="gwx-field"><label class="gwx-label">波段</label>${renderBandSelect("gwx-band", state.rasterPath, state.band)}</div>
      </div>
      <div class="gwx-grid-2">
       <div class="gwx-field"><label class="gwx-label">无数据默认 Z 值</label><input type="number" step="any" class="gwx-input gwx-nd-z" value="${esc(state.noDataValue)}"/></div>
       <div class="gwx-field"><label class="gwx-label">高程缩放系数</label><input type="number" step="any" class="gwx-input gwx-scale" value="${esc(state.scale)}"/></div>
      </div>
      <div class="gwx-field"><label class="gwx-label">同步写入高程属性字段（可选，留空仅写三维 Z 坐标）</label><input type="text" class="gwx-input gwx-zfield" value="${esc(state.zField)}" placeholder="例如 elev_z"/></div>
     </div>`;
   }

   html += renderOutputSection();
   bodyEl.innerHTML = html;
   bindBodyEvents();
  }

  function bindBodyEvents() {
   bodyEl.querySelector(".gwx-in-vec")?.addEventListener("change", async e => {
    const [p, l] = String(e.target.value || "").split("::");
    state.inputPath = p || ""; state.inputLayer = l || "";
    state.weightField = ""; state.groupField = ""; state.targetField = "";
    refreshSuggestedOutput();
    await ensureVectorFields(state.inputPath, state.inputLayer);
    renderBody();
   });
   bodyEl.querySelector(".gwx-browse-in-vec")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "open", kind: "vector", title: "选择输入矢量图层", defaultPath: state.inputPath });
    if (p) { addVectorToPool(p); state.inputPath = p; state.inputLayer = ""; refreshSuggestedOutput(); await ensureVectorFields(p, ""); renderBody(); }
   });
   bodyEl.querySelector(".gwx-in-raster")?.addEventListener("change", async e => {
    state.inputPath = e.target.value; refreshSuggestedOutput(); await ensureRasterMeta(state.inputPath); renderBody();
   });
   bodyEl.querySelector(".gwx-browse-in-raster")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "open", kind: "raster", title: "选择输入栅格", defaultPath: state.inputPath });
    if (p) { addRasterToPool(p); state.inputPath = p; refreshSuggestedOutput(); await ensureRasterMeta(p); renderBody(); }
   });
   bodyEl.querySelector(".gwx-drape-raster")?.addEventListener("change", async e => {
    state.rasterPath = e.target.value; await ensureRasterMeta(state.rasterPath); renderBody();
   });
   bodyEl.querySelector(".gwx-browse-drape-raster")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "open", kind: "raster", title: "选择高程栅格", defaultPath: state.rasterPath });
    if (p) { addRasterToPool(p); state.rasterPath = p; await ensureRasterMeta(p); renderBody(); }
   });
   bodyEl.querySelector(".gwx-band")?.addEventListener("change", e => { state.band = Number(e.target.value || 1); });
   bodyEl.querySelector(".gwx-fieldname")?.addEventListener("input", e => { state.fieldName = e.target.value; });
   bodyEl.querySelector(".gwx-skip-nd")?.addEventListener("change", e => { state.skipNoData = e.target.checked; });
   bodyEl.querySelector(".gwx-radius")?.addEventListener("input", e => { state.radius = e.target.value; });
   bodyEl.querySelector(".gwx-px")?.addEventListener("input", e => { state.pixelSize = e.target.value; });
   bodyEl.querySelector(".gwx-weight-field")?.addEventListener("change", e => { state.weightField = e.target.value; });
   bodyEl.querySelector(".gwx-kernel")?.addEventListener("change", e => { state.kernel = e.target.value; });
   bodyEl.querySelector(".gwx-group-field")?.addEventListener("change", e => { state.groupField = e.target.value; });
   bodyEl.querySelector(".gwx-env-type")?.addEventListener("change", e => { state.geometryType = e.target.value; });
   bodyEl.querySelector(".gwx-inv-only")?.addEventListener("change", e => { state.outputInvalidOnly = e.target.checked; });
   bodyEl.querySelector(".gwx-drop-empty")?.addEventListener("change", e => { state.dropEmpty = e.target.checked; });
   bodyEl.querySelector(".gwx-dist-u")?.addEventListener("change", e => { state.distanceUnit = e.target.value; });
   bodyEl.querySelector(".gwx-area-u")?.addEventListener("change", e => { state.areaUnit = e.target.value; });
   bodyEl.querySelector(".gwx-crs-preset")?.addEventListener("change", e => {
    state.targetCrs = e.target.value;
    const inp = bodyEl.querySelector(".gwx-target-crs");
    if (inp) inp.value = state.targetCrs;
   });
   bodyEl.querySelector(".gwx-target-crs")?.addEventListener("input", e => { state.targetCrs = e.target.value; });
   bodyEl.querySelector(".gwx-pick-crs")?.addEventListener("click", async () => {
    if (typeof window.GWCrsPicker?.pick === "function") {
     const code = await window.GWCrsPicker.pick({ current: state.targetCrs || "EPSG:4490", title: "选择目标坐标系" });
     if (code) { state.targetCrs = code; renderBody(); }
    }
   });
   bodyEl.querySelector(".gwx-join-vec")?.addEventListener("change", async e => {
    const [p, l] = String(e.target.value || "").split("::");
    state.joinPath = p || ""; state.joinLayer = l || ""; state.joinField = ""; state.fieldsToCopy.clear();
    await ensureVectorFields(state.joinPath, state.joinLayer);
    renderBody();
   });
   bodyEl.querySelector(".gwx-browse-join-vec")?.addEventListener("click", async () => {
    const p = await pickFile({ mode: "open", kind: "vector", allowedExtensions: [".gpkg", ".shp", ".geojson", ".json", ".gdb", ".mdb", ".sqlite", ".db", ".csv", ".tsv", ".xlsx", ".dbf"], title: "选择连接表或矢量文件", defaultPath: state.joinPath });
    if (p) { addVectorToPool(p); state.joinPath = p; state.joinLayer = ""; state.fieldsToCopy.clear(); await ensureVectorFields(p, ""); renderBody(); }
   });
   bodyEl.querySelector(".gwx-target-field")?.addEventListener("change", e => { state.targetField = e.target.value; });
   bodyEl.querySelector(".gwx-join-field")?.addEventListener("change", e => { state.joinField = e.target.value; });
   bodyEl.querySelector(".gwx-join-type")?.addEventListener("change", e => { state.joinType = e.target.value; });
   bodyEl.querySelector(".gwx-prefix")?.addEventListener("input", e => { state.prefix = e.target.value; });
   bodyEl.querySelector(".gwx-discard-unmatched")?.addEventListener("change", e => { state.discardNonMatching = e.target.checked; });
   bodyEl.querySelector(".gwx-ffilter")?.addEventListener("input", e => {
    state.fieldFilter = e.target.value;
    const q = state.fieldFilter.trim().toLowerCase();
    bodyEl.querySelectorAll(".gwx-vlist-row").forEach(row => {
     const fn = (row.querySelector(".gwx-vlist-name")?.textContent || "").toLowerCase();
     row.hidden = Boolean(q && !fn.includes(q));
    });
   });
   bodyEl.querySelectorAll(".gwx-copy-f-chk").forEach(chk => {
    chk.addEventListener("change", () => {
     const fn = chk.dataset.fname;
     if (chk.checked) state.fieldsToCopy.add(fn); else state.fieldsToCopy.delete(fn);
     renderBody();
    });
   });
   bodyEl.querySelector(".gwx-nd-z")?.addEventListener("input", e => { state.noDataValue = e.target.value; });
   bodyEl.querySelector(".gwx-scale")?.addEventListener("input", e => { state.scale = e.target.value; });
   bodyEl.querySelector(".gwx-zfield")?.addEventListener("input", e => { state.zField = e.target.value; });
   bodyEl.querySelectorAll("[data-outmode]").forEach(b => {
    b.addEventListener("click", () => { state.outputMode = b.dataset.outmode; renderBody(); });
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
    const p = await pickFile({ mode: "save", title: "保存 HTML 报告", defaultPath: state.outputHtmlPath, filters: ".html", formats: [{ ext: ".html", label: "HTML 分析报告" }] });
    if (p) { state.outputHtmlPath = p; renderBody(); }
   });
  }

  function buildParams() {
   return {
    mode,
    documentId: window.GWDocuments?.activeId || "default",
    inputPath: state.inputPath,
    inputLayer: state.inputLayer,
    weightField: state.weightField,
    radius: state.radius,
    pixelSize: state.pixelSize,
    kernel: state.kernel,
    outputValues: state.outputValues,
    groupField: state.groupField,
    geometryType: state.geometryType,
    outputInvalidOnly: state.outputInvalidOnly,
    method: state.method,
    dropEmpty: state.dropEmpty,
    calcMethod: state.calcMethod,
    distanceUnit: state.distanceUnit,
    areaUnit: state.areaUnit,
    targetCrs: state.targetCrs,
    joinPath: state.joinPath,
    joinLayer: state.joinLayer,
    targetField: state.targetField,
    joinField: state.joinField,
    fieldsToCopy: [...state.fieldsToCopy],
    joinType: state.joinType,
    discardNonMatching: state.discardNonMatching,
    prefix: state.prefix,
    rasterPath: state.rasterPath,
    band: state.band,
    fieldName: state.fieldName,
    skipNoData: state.skipNoData,
    noDataValue: state.noDataValue,
    scale: state.scale,
    zField: state.zField,
    outputMode: state.outputMode,
    outputFormat: state.outputFormat,
    outputPath: state.outputPath,
    outputHtmlPath: state.outputHtmlPath,
    overwrite: state.overwrite,
    autoLoad: Boolean(autoLoadChk?.checked),
   };
  }

  async function pollTask(taskId) {
   try {
    const res = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
    const t = res?.task || res || {};
    if (t.status === "running" || t.status === "queued") {
     showStatus("progress", t.message || "正在执行分析...", Number(t.progress || 10));
     state.pollTimer = setTimeout(() => pollTask(taskId), 400);
     return;
    }
    stopPolling();
    state.running = false;
    runBtn.disabled = false;
    cancelBtn.textContent = "关闭";
    if (t.status === "completed" || t.status === "succeeded") {
     const r = t.result || {};
     if (r.reportRows) { state.reportRows = r.reportRows; renderBody(); }
     const detail = r.outputType === "raster"
      ? `输出 ${r.width ?? 0}×${r.height ?? 0} 栅格`
      : (r.outputCount != null ? `输出 ${r.outputCount} 条记录` : "已完成");
     const msg = `${meta.title}完成：${detail}（耗时 ${r.elapsedMs ?? 0} ms）`;
     showStatus("ok", msg);
     toast(msg, false);
     if (r.outputPath && autoLoadChk?.checked && typeof window.GWSystem?.loadFile === "function") {
      try { await window.GWSystem.loadFile(r.outputPath); }
      catch (err) { toast("结果已生成，自动加载地图失败：" + (err?.message || err), true); }
     }
     return;
    }
    const errMsg = t.status === "cancelled" ? "分析任务已取消" : (t.error || "分析失败");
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
   showStatus("progress", "正在提交分析任务...", 3);
   try {
    const res = await api("/api/tasks", { method: "POST", data: { kind: "spatial_analysis_extra", params } });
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

  runBtn.addEventListener("click", startRun);
  cancelBtn.addEventListener("click", async () => {
   if (state.running && state.taskId) {
    try { await api(`/api/tasks/${encodeURIComponent(state.taskId)}/cancel`, { method: "POST" }); } catch {}
    stopPolling(); state.running = false; runBtn.disabled = false; cancelBtn.textContent = "关闭";
    showStatus("info", "已请求取消任务");
    return;
   }
   stopPolling(); closeActiveDialog();
  });
  closeBtn.addEventListener("click", () => { stopPolling(); closeActiveDialog(); });
  const onKeyDown = e => {
   if (e.key === "Escape" && activeDialog === backdrop && !state.running && !document.querySelector(".zg-path-picker-backdrop,.gw-crs-backdrop")) {
    e.preventDefault(); stopPolling(); closeActiveDialog(); document.removeEventListener("keydown", onKeyDown);
   }
  };
  document.addEventListener("keydown", onKeyDown);

  renderBody();
  const loaders = [];
  if (!isRasterInput && state.inputPath) loaders.push(ensureVectorFields(state.inputPath, state.inputLayer));
  if (mode === "join_attributes" && state.joinPath) loaders.push(ensureVectorFields(state.joinPath, state.joinLayer));
  if (isRasterInput && state.inputPath) loaders.push(ensureRasterMeta(state.inputPath));
  if (mode === "drape" && state.rasterPath) loaders.push(ensureRasterMeta(state.rasterPath));
  if (loaders.length) Promise.all(loaders).then(() => { if (activeDialog === backdrop) renderBody(); });
 }

 function handle(cmdId) {
  const mode = CMD_TO_MODE[cmdId];
  if (!mode) return false;
  openDialog(mode);
  return true;
 }

 window.GWAnalysisExtra = { open: openDialog, handle, close: closeActiveDialog };
})();
