/* ZEROGIS Unified Local Data Creator, Feature Dataset Manager & Layer Exporter
 * Supports all software formats + ArcGIS File Geodatabase (.gdb), Personal Geodatabase (.mdb),
 * pure empty database creation, Feature Datasets (要素数据集), and classified layer creation.
 * Strictly dual-theme (light / dark), unified GWPathPicker integration, zero native browser popups. */
(() => {
  "use strict";
  if (window.GWDataCreateExport) return;

  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const VECTOR_FORMAT_GROUPS = [
    {
      group: "ArcGIS 地理数据库（创建纯空库）",
      items: [
        { id: "gdb", ext: ".gdb", label: "ArcGIS 文件地理数据库 (.gdb)", badge: "ArcGIS GDB", container: true },
        { id: "mdb", ext: ".mdb", label: "ArcGIS 个人地理数据库 (.mdb)", badge: "ArcGIS MDB", container: true },
      ],
    },
    {
      group: "空间数据库与矢量数据",
      items: [
        { id: "gpkg", ext: ".gpkg", label: "GeoPackage 空间数据库 (.gpkg)", badge: "GPKG", container: true },
        { id: "sqlite", ext: ".sqlite", label: "SQLite / SpatiaLite (.sqlite)", badge: "SQLite", container: true },
        { id: "shp", ext: ".shp", label: "ESRI Shapefile (.shp)", badge: "SHP", container: false },
        { id: "geojson", ext: ".geojson", label: "GeoJSON (.geojson)", badge: "GeoJSON", container: false },
        { id: "vct", ext: ".vct", label: "国家标准矢量交换格式 (.vct)", badge: "VCT", container: false },
        { id: "fgb", ext: ".fgb", label: "FlatGeobuf (.fgb)", badge: "FGB", container: false },
        { id: "kml", ext: ".kml", label: "Google Earth KML (.kml)", badge: "KML", container: false },
        { id: "tab", ext: ".tab", label: "MapInfo TAB (.tab)", badge: "TAB", container: false },
        { id: "dxf", ext: ".dxf", label: "AutoCAD DXF (.dxf)", badge: "DXF", container: false },
        { id: "gml", ext: ".gml", label: "OGC GML (.gml)", badge: "GML", container: false },
      ],
    },
    {
      group: "属性表格数据",
      items: [
        { id: "csv", ext: ".csv", label: "CSV 表格 (.csv)", badge: "CSV", container: false, tableOnly: true },
        { id: "xlsx", ext: ".xlsx", label: "Excel 工作簿 (.xlsx)", badge: "XLSX", container: false, tableOnly: true },
      ],
    },
  ];

  const RASTER_FORMATS = [
    { id: "tif", ext: ".tif", label: "GeoTIFF 影像 (.tif)", badge: "GeoTIFF" },
    { id: "img", ext: ".img", label: "ERDAS Imagine (.img)", badge: "IMG" },
    { id: "jp2", ext: ".jp2", label: "JPEG2000 (.jp2)", badge: "JP2" },
    { id: "gpkg", ext: ".gpkg", label: "GeoPackage 栅格 (.gpkg)", badge: "GPKG" },
  ];

  const ALL_VECTOR_FORMATS = VECTOR_FORMAT_GROUPS.flatMap(g => g.items);

  const CRS_OPTIONS = [
    { code: "EPSG:4490", label: "EPSG:4490 · CGCS2000 国家大地坐标系（度）" },
    { code: "EPSG:4326", label: "EPSG:4326 · WGS 84 地理坐标系（度）" },
    { code: "EPSG:3857", label: "EPSG:3857 · Web Mercator 投影（米）" },
    { code: "EPSG:4547", label: "EPSG:4547 · CGCS2000 / 3°带 114E（米）" },
    { code: "EPSG:4549", label: "EPSG:4549 · CGCS2000 / 3°带 120E（米）" },
  ];

  const GEOM_OPTIONS = [
    { id: "Polygon", label: "面要素 (Polygon)" },
    { id: "MultiPolygon", label: "多面要素 (MultiPolygon)" },
    { id: "LineString", label: "线要素 (LineString)" },
    { id: "MultiLineString", label: "多线要素 (MultiLineString)" },
    { id: "Point", label: "点要素 (Point)" },
    { id: "MultiPoint", label: "多点要素 (MultiPoint)" },
    { id: "None", label: "独立属性表（无几何）" },
  ];

  const FIELD_TYPES = [
    { id: "String", label: "文本 (String)" },
    { id: "Integer", label: "整数 (Integer)" },
    { id: "Integer64", label: "长整数 (Int64)" },
    { id: "Real", label: "浮点小数 (Real)" },
    { id: "Date", label: "日期 (Date)" },
    { id: "DateTime", label: "日期时间 (DateTime)" },
  ];

  function findFormat(id, isRaster = false) {
    if (isRaster) return RASTER_FORMATS.find(f => f.id === id) || RASTER_FORMATS[0];
    return ALL_VECTOR_FORMATS.find(f => f.id === id) || ALL_VECTOR_FORMATS[0];
  }

  function sanitizeStem(name, fallback = "NewData") {
    return String(name || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 60) || fallback;
  }

  function joinWinPath(dir, name) {
    const base = String(dir || "").replace(/[\\/]+$/, "");
    if (!base) return name;
    return base + "\\" + name;
  }

  function ensureCss() {
    if (document.getElementById("gw-dce-style")) return;
    const st = document.createElement("style");
    st.id = "gw-dce-style";
    st.textContent = `
[data-gw-theme="light"]{
 --gw-dce-bg:#f3f6fa;--gw-dce-surface:#ffffff;--gw-dce-surface-alt:#f7f9fc;
 --gw-dce-border:#d5e0ec;--gw-dce-border-soft:#e6edf5;
 --gw-dce-text:#152336;--gw-dce-muted:#5a6d82;--gw-dce-subtle:#7c8ea3;
 --gw-dce-accent:#1a6da8;--gw-dce-accent-hover:#145a8d;--gw-dce-accent-soft:rgba(26,109,168,0.1);
 --gw-dce-input-bg:#ffffff;--gw-dce-focus-ring:rgba(30,115,184,0.18);
 --gw-dce-shadow:0 20px 48px -12px rgba(15,29,48,0.24),0 4px 14px -2px rgba(15,29,48,0.08);
 --gw-dce-ok-bg:#e7f6ee;--gw-dce-ok-fg:#14633a;
}
[data-gw-theme="dark"]{
 --gw-dce-bg:#0c1420;--gw-dce-surface:#131e2e;--gw-dce-surface-alt:#182538;
 --gw-dce-border:#25364d;--gw-dce-border-soft:#1d2c40;
 --gw-dce-text:#e8f0f8;--gw-dce-muted:#95abc4;--gw-dce-subtle:#6e85a0;
 --gw-dce-accent:#3d95d6;--gw-dce-accent-hover:#53a6e4;--gw-dce-accent-soft:rgba(61,149,214,0.16);
 --gw-dce-input-bg:#0d1623;--gw-dce-focus-ring:rgba(93,176,238,0.22);
 --gw-dce-shadow:0 24px 56px -12px rgba(0,0,0,0.62),0 0 0 1px rgba(148,179,214,0.08);
 --gw-dce-ok-bg:#113426;--gw-dce-ok-fg:#7de3ab;
}
.gw-dce-dialog{
 width:min(760px,94vw)!important;max-width:760px!important;
 max-height:min(740px,90vh)!important;
 display:flex;flex-direction:column;overflow:hidden;padding:0!important;
 border-radius:12px!important;border:1px solid var(--gw-dce-border)!important;
 background:var(--gw-dce-bg)!important;box-shadow:var(--gw-dce-shadow)!important;
}
.gw-dce-dialog.is-compact{width:min(520px,92vw)!important;max-width:520px!important;}
.gw-dce-head{
 display:flex;align-items:center;justify-content:space-between;gap:12px;
 padding:14px 20px!important;background:var(--gw-dce-surface)!important;
 border-bottom:1px solid var(--gw-dce-border)!important;flex-shrink:0;
}
.gw-dce-head .gw-mini-label{font-size:10.5px;font-weight:600;letter-spacing:0.08em;color:var(--gw-dce-subtle);}
.gw-dce-head h3{margin:2px 0 0;font-size:15.5px;font-weight:700;color:var(--gw-dce-text);}
.gw-dce-head .gw-x{
 width:32px;height:32px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;
 border:1px solid var(--gw-dce-border-soft);background:transparent;color:var(--gw-dce-muted);
}
.gw-dce-head .gw-x:hover{background:var(--gw-dce-surface-alt);color:var(--gw-dce-text);border-color:var(--gw-dce-border);}
.gw-dce-body{
 flex:1;min-height:0;overflow-y:auto;padding:16px 20px;
 display:flex;flex-direction:column;gap:13px;background:var(--gw-dce-bg);color:var(--gw-dce-text);
}
.gw-dce-card{
 background:var(--gw-dce-surface);border:1px solid var(--gw-dce-border);
 border-radius:10px;overflow:hidden;flex-shrink:0;
}
.gw-dce-card-head{
 display:flex;align-items:center;justify-content:space-between;gap:8px;
 padding:9px 14px;background:var(--gw-dce-surface-alt);border-bottom:1px solid var(--gw-dce-border-soft);
}
.gw-dce-card-head h4{margin:0;font-size:12.5px;font-weight:700;color:var(--gw-dce-text);}
.gw-dce-card-body{padding:13px 14px;display:flex;flex-direction:column;gap:11px;}
.gw-dce-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px 14px;}
.gw-dce-field{display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:500;color:var(--gw-dce-muted);margin:0;}
.gw-dce-field input[type="text"],.gw-dce-field input[type="number"],.gw-dce-field select{
 height:33px;width:100%;box-sizing:border-box;padding:0 10px;border-radius:6px;
 border:1px solid var(--gw-dce-border);background:var(--gw-dce-input-bg);
 color:var(--gw-dce-text);font-size:12.5px;
}
.gw-dce-field input:focus,.gw-dce-field select:focus{
 outline:none;border-color:var(--gw-dce-accent);box-shadow:0 0 0 3px var(--gw-dce-focus-ring);
}
.gw-dce-field input[readonly]{opacity:0.78;}
.gw-dce-field .gw-sel-wrap{width:100%;}
.gw-dce-field .gw-sel-trigger{height:33px;border-radius:6px;font-size:12.5px;}
.gw-dce-path-row{display:flex;align-items:center;gap:8px;}
.gw-dce-path-row input{flex:1;min-width:0;font-family:ui-monospace,Consolas,monospace;font-size:12px;}
.gw-dce-path-row .gw-btn{height:33px;padding:0 12px;border-radius:6px;font-size:12px;white-space:nowrap;flex-shrink:0;}
.gw-dce-check{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:500;color:var(--gw-dce-text);cursor:pointer;}
.gw-dce-check input[type="checkbox"]{width:15px;height:15px;accent-color:var(--gw-dce-accent);cursor:pointer;}
.gw-dce-checks-row{display:flex;align-items:center;gap:18px;flex-wrap:wrap;}
.gw-dce-badge{
 display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;
 font-size:11px;font-weight:600;background:var(--gw-dce-accent-soft);color:var(--gw-dce-accent);
}
.gw-dce-badge.is-ok{background:var(--gw-dce-ok-bg);color:var(--gw-dce-ok-fg);}
.gw-dce-note{
 margin:0;padding:9px 12px;border-radius:7px;font-size:12px;line-height:1.5;
 color:var(--gw-dce-muted);background:var(--gw-dce-surface-alt);border:1px solid var(--gw-dce-border-soft);
}
.gw-dce-fields-tbl{width:100%;border-collapse:collapse;font-size:12px;}
.gw-dce-fields-tbl th{
 text-align:left;padding:6px 8px;font-size:11.5px;color:var(--gw-dce-muted);
 background:var(--gw-dce-surface-alt);border-bottom:1px solid var(--gw-dce-border);
}
.gw-dce-fields-tbl td{padding:5px 6px;border-bottom:1px solid var(--gw-dce-border-soft);}
.gw-dce-fields-tbl input,.gw-dce-fields-tbl select{
 height:28px;width:100%;box-sizing:border-box;padding:0 7px;border-radius:5px;
 border:1px solid var(--gw-dce-border);background:var(--gw-dce-input-bg);
 color:var(--gw-dce-text);font-size:12px;
}
.gw-dce-del-btn{
 width:26px;height:26px;border-radius:5px;border:1px solid var(--gw-dce-border);
 background:transparent;color:var(--gw-dce-muted);cursor:pointer;font-size:13px;
}
.gw-dce-del-btn:hover{border-color:#d9363e;color:#d9363e;}
.gw-dce-src-banner{
 display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
 padding:10px 14px;border-radius:9px;background:var(--gw-dce-surface);
 border:1px solid var(--gw-dce-border);
}
.gw-dce-src-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--gw-dce-text);}
.gw-dce-scope-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
.gw-dce-radio{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--gw-dce-text);cursor:pointer;}
.gw-dce-radio input{accent-color:var(--gw-dce-accent);}
.gw-dce-foot{
 display:flex!important;align-items:center!important;justify-content:space-between!important;
 gap:12px!important;padding:11px 20px!important;
 background:var(--gw-dce-surface)!important;border-top:1px solid var(--gw-dce-border)!important;
 flex-shrink:0;
}
.gw-dce-foot-status{font-size:12px;color:var(--gw-dce-muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gw-dce-foot-btns{display:flex;align-items:center;gap:8px;flex-shrink:0;}
.gw-dce-foot-btns .gw-btn{min-width:78px;height:32px;border-radius:7px;font-size:12.5px;font-weight:600;}
.gw-dce-foot-btns .gw-btn.gw-primary{background:var(--gw-dce-accent)!important;border-color:var(--gw-dce-accent)!important;color:#fff!important;}
.gw-dce-foot-btns .gw-btn.gw-primary:hover:not(:disabled){background:var(--gw-dce-accent-hover)!important;}
`;
    document.head.append(st);
  }

  function renderFormatOptionsHtml(isRaster = false, selectedId = "gdb") {
    if (isRaster) {
      return RASTER_FORMATS.map(f =>
        `<option value="${esc(f.id)}"${f.id === selectedId ? " selected" : ""}>${esc(f.label)}</option>`
      ).join("");
    }
    return VECTOR_FORMAT_GROUPS.map(g =>
      `<optgroup label="${esc(g.group)}">` +
      g.items.map(f =>
        `<option value="${esc(f.id)}"${f.id === selectedId ? " selected" : ""}>${esc(f.label)}</option>`
      ).join("") +
      `</optgroup>`
    ).join("");
  }

  async function pickTargetSavePath(fmtSpec, defaultName, title, initialPath = "") {
    if (!window.GWPathPicker?.pickSave) {
      window.GeoWorkspace?.toast?.("路径选择器未就绪", true);
      return null;
    }
    const formats = [{ ext: fmtSpec.ext, label: fmtSpec.label }];
    return window.GWPathPicker.pickSave({
      title,
      defaultName: sanitizeStem(defaultName, "NewData"),
      defaultExt: fmtSpec.ext,
      formats,
      initialPath,
      workspaceOnly: false,
    });
  }

  /* ════════════════════════════════════════════════════════════════
     DIALOG 1: 新建本地数据 / 空地理数据库 / 容器内分类新建要素类
     - opts.databasePath: create a layer inside an existing .gdb/.mdb/.gpkg/.sqlite
     - opts.featureDataset: create inside a Feature Dataset
     - opts.geometryType: pre-selected geometry type (Point/LineString/Polygon/None...)
     - opts.folderPath: pre-filled parent folder for new file/database
     - opts.defaultFormat: pre-selected format (gdb/mdb/gpkg/shp/...)
     - opts.onCreated: callback(res) after creation
     ════════════════════════════════════════════════════════════════ */
  function openCreate(opts = {}) {
    ensureCss();
    document.getElementById("gw-dce-modal")?.remove();

    const insideDb = Boolean(opts.databasePath);
    const lockGeometry = Boolean(opts.lockGeometry || (insideDb && opts.geometryType));
    const dbExt = insideDb ? String(opts.databasePath).split(".").pop().toLowerCase() : "";
    const initFormat = insideDb ? (["gdb", "mdb", "gpkg", "sqlite"].includes(dbExt) ? dbExt : "gdb") : (opts.defaultFormat || "gdb");
    const initGeom = opts.geometryType || "Polygon";
    const initFd = String(opts.featureDataset || "").trim();
    const geomLabelMap = Object.fromEntries(GEOM_OPTIONS.map(o => [o.id, o.label]));
    let selectedCrs = opts.crs || "EPSG:4490";
    const crsLabel = code => window.GWCrsPicker?.formatLabel?.(code, false) || code;

    const fieldsState = [
      { name: "NAME", type: "String", width: 100 },
      { name: "CODE", type: "String", width: 50 },
      { name: "REMARK", type: "String", width: 200 },
    ];

    const dialogTitle = insideDb
      ? (initGeom === "None" ? "新建独立属性表" : `新建要素类 · ${geomLabelMap[initGeom] || initGeom}`)
      : "新建本地数据 / 地理数据库";

    const initPathVal = insideDb
      ? opts.databasePath
      : (opts.folderPath ? joinWinPath(opts.folderPath, `NewDatabase${findFormat(initFormat).ext}`) : "");

    const backdrop = document.createElement("div");
    backdrop.id = "gw-dce-modal";
    backdrop.className = "gw-backdrop";
    backdrop.innerHTML =
      `<section class="gw-dialog gw-dce-dialog" role="dialog" aria-modal="true" aria-label="${esc(dialogTitle)}">` +
      `<header class="gw-dialog-head gw-dce-head">` +
      `<div><span class="gw-mini-label">ZEROGIS / ${insideDb ? "NEW FEATURE CLASS" : "CREATE DATA &amp; DATABASE"}</span><h3>${esc(dialogTitle)}</h3></div>` +
      `<button type="button" class="gw-x" data-dce-close aria-label="关闭">✕</button>` +
      `</header>` +
      `<div class="gw-dce-body">` +
      `<section class="gw-dce-card">` +
      `<div class="gw-dce-card-head"><h4>${insideDb ? "目标数据库与图层名称" : "数据类型与保存位置"}</h4>` +
      `<span class="gw-dce-badge" id="gw-dce-fmt-badge">${esc(findFormat(initFormat).badge)}</span></div>` +
      `<div class="gw-dce-card-body">` +
      (insideDb
        ? `<div class="gw-dce-grid-2">` +
          `<label class="gw-dce-field">要素类 / 表名称<input type="text" id="gw-dce-layer" value="${initGeom === "None" ? "NewTable" : "NewFeatureClass"}" maxlength="60" placeholder="例如：ZD_Parcels"></label>` +
          (initFd
            ? `<label class="gw-dce-field">所属要素数据集 (Feature Dataset)<input type="text" id="gw-dce-fd" value="${esc(initFd)}" readonly></label>`
            : `<label class="gw-dce-field">目标数据库<input type="text" id="gw-dce-path" value="${esc(opts.databasePath)}" readonly></label>`) +
          `</div>` +
          (initFd ? `<label class="gw-dce-field">目标数据库路径<input type="text" id="gw-dce-path" value="${esc(opts.databasePath)}" readonly></label>` : "") +
          `<select id="gw-dce-format" hidden>${renderFormatOptionsHtml(false, initFormat)}</select>`
        : `<div class="gw-dce-grid-2">` +
          `<label class="gw-dce-field">数据类型 / 格式<select id="gw-dce-format">${renderFormatOptionsHtml(false, initFormat)}</select></label>` +
          `<label class="gw-dce-field" id="gw-dce-layer-wrap">图层 / 要素类名称<input type="text" id="gw-dce-layer" value="NewLayer" maxlength="60"></label>` +
          `</div>` +
          `<label class="gw-dce-field">本地保存路径` +
          `<div class="gw-dce-path-row">` +
          `<input type="text" id="gw-dce-path" value="${esc(initPathVal)}" placeholder="点击右侧“浏览…”选择本机保存路径，例如 D:\\Data\\Project.gdb">` +
          `<button type="button" class="gw-btn" id="gw-dce-browse">浏览…</button>` +
          `</div></label>` +
          `<p class="gw-dce-note" id="gw-dce-empty-db-note">新建地理数据库（.gdb / .mdb / .gpkg / .sqlite）将创建纯净的空数据库，不含任何初始数据；创建后可在左侧「目录」树中右击该数据库，按分类新建要素数据集、点/线/面要素类或属性表。</p>`) +
      `<div class="gw-dce-checks-row">` +
      `<label class="gw-dce-check"><input type="checkbox" id="gw-dce-overwrite">允许覆盖同名${insideDb ? "要素类/表" : "文件/数据库"}</label>` +
      (!insideDb ? `<label class="gw-dce-check"><input type="checkbox" id="gw-dce-reveal">创建完成后打开所在目录</label>` : "") +
      `</div>` +
      `</div></section>` +
      `<section class="gw-dce-card" id="gw-dce-schema-card">` +
      `<div class="gw-dce-card-head"><h4>${lockGeometry ? "坐标参考系 (Spatial Reference)" : "几何分类与坐标参考系"}</h4>` +
      (lockGeometry ? `<span class="gw-dce-badge is-ok">${esc(geomLabelMap[initGeom] || initGeom)}</span>` : "") +
      `</div>` +
      `<div class="gw-dce-card-body">` +
      `<div class="${lockGeometry ? "" : "gw-dce-grid-2"}">` +
      (lockGeometry
        ? `<input type="hidden" id="gw-dce-geom" value="${esc(initGeom)}">`
        : `<label class="gw-dce-field" id="gw-dce-geom-wrap">几何类型<select id="gw-dce-geom">` +
          GEOM_OPTIONS.map(o => `<option value="${esc(o.id)}"${o.id === initGeom ? " selected" : ""}>${esc(o.label)}</option>`).join("") +
          `</select></label>`) +
      `<label class="gw-dce-field" id="gw-dce-crs-wrap">坐标参考系 (CRS)` +
      `<div class="gw-dce-path-row">` +
      `<input type="text" id="gw-dce-crs-display" value="${esc(crsLabel(selectedCrs))}" readonly>` +
      `<button type="button" class="gw-btn" id="gw-dce-crs-pick">选择坐标系…</button>` +
      `</div></label>` +
      `</div>` +
      `</div></section>` +
      `<section class="gw-dce-card" id="gw-dce-fields-card">` +
      `<div class="gw-dce-card-head"><h4>自定义属性字段</h4><button type="button" class="gw-btn" id="gw-dce-add-field" style="height:26px;padding:0 10px;font-size:11.5px;">＋ 添加字段</button></div>` +
      `<div class="gw-dce-card-body" style="padding:0;">` +
      `<table class="gw-dce-fields-tbl"><thead><tr><th>字段名</th><th style="width:160px">数据类型</th><th style="width:90px">长度</th><th style="width:44px"></th></tr></thead><tbody id="gw-dce-fields-body"></tbody></table>` +
      `</div></section>` +
      `</div>` +
      `<footer class="gw-dialog-foot gw-dce-foot">` +
      `<span class="gw-dce-foot-status" id="gw-dce-status">${insideDb ? "将在目标数据库内创建空结构要素类/表" : "支持创建空 ArcGIS (.gdb / .mdb) 数据库及全部空间矢量与表格"}</span>` +
      `<div class="gw-dce-foot-btns">` +
      `<button type="button" class="gw-btn" data-dce-close>取消</button>` +
      `<button type="button" class="gw-btn gw-primary" id="gw-dce-submit">立即创建</button>` +
      `</div></footer></section>`;

    document.body.append(backdrop);
    window.GWInteraction?.dialogOpened?.("gw.data.create");
    const q = sel => backdrop.querySelector(sel);

    const fmtSel = q("#gw-dce-format");
    const pathInput = q("#gw-dce-path");
    const layerInput = q("#gw-dce-layer");
    const geomSel = q("#gw-dce-geom");
    const crsDisp = q("#gw-dce-crs-display");
    const statusEl = q("#gw-dce-status");
    const submitBtn = q("#gw-dce-submit");

    q("#gw-dce-crs-pick")?.addEventListener("click", async () => {
      const picked = await window.GWCrsPicker?.pick?.({ value: selectedCrs, title: "选择空间参考坐标系" });
      if (picked !== null && picked !== undefined) {
        selectedCrs = picked;
        if (crsDisp) crsDisp.value = crsLabel(selectedCrs);
      }
    });

    function close() {
      backdrop.remove();
      window.GWInteraction?.dialogClosed?.();
    }

    function renderFieldsTable() {
      const tb = q("#gw-dce-fields-body");
      tb.replaceChildren();
      fieldsState.forEach((f, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML =
          `<td><input type="text" value="${esc(f.name)}" data-f-name="${idx}" maxlength="48" placeholder="字段名"></td>` +
          `<td><select data-f-type="${idx}">${FIELD_TYPES.map(t => `<option value="${t.id}"${t.id === f.type ? " selected" : ""}>${t.label}</option>`).join("")}</select></td>` +
          `<td><input type="number" value="${esc(f.width)}" data-f-width="${idx}" min="0" max="255"${f.type !== "String" ? " disabled" : ""}></td>` +
          `<td style="text-align:center"><button type="button" class="gw-dce-del-btn" data-f-del="${idx}" title="移除字段">×</button></td>`;
        tb.append(tr);
      });
      tb.querySelectorAll("[data-f-name]").forEach(el => el.addEventListener("input", () => { fieldsState[Number(el.dataset.fName)].name = el.value; }));
      tb.querySelectorAll("[data-f-type]").forEach(el => el.addEventListener("change", () => {
        const i = Number(el.dataset.fType);
        fieldsState[i].type = el.value;
        if (el.value === "String" && !fieldsState[i].width) fieldsState[i].width = 100;
        renderFieldsTable();
      }));
      tb.querySelectorAll("[data-f-width]").forEach(el => el.addEventListener("input", () => { fieldsState[Number(el.dataset.fWidth)].width = Number(el.value) || 0; }));
      tb.querySelectorAll("[data-f-del]").forEach(el => el.addEventListener("click", () => {
        fieldsState.splice(Number(el.dataset.fDel), 1);
        renderFieldsTable();
      }));
    }

    function syncVisibility() {
      const spec = findFormat(fmtSel.value, false);
      q("#gw-dce-fmt-badge").textContent = spec.badge;
      const isEmptyDbMode = !insideDb && Boolean(spec.container);
      const emptyNote = q("#gw-dce-empty-db-note");
      if (emptyNote) emptyNote.hidden = !isEmptyDbMode;
      const lyrWrap = q("#gw-dce-layer-wrap");
      if (lyrWrap) lyrWrap.hidden = isEmptyDbMode;
      const isTableOnly = Boolean(spec.tableOnly);
      const isNoGeom = geomSel.value === "None";
      q("#gw-dce-schema-card").hidden = isEmptyDbMode || isTableOnly || (lockGeometry && isNoGeom);
      q("#gw-dce-fields-card").hidden = isEmptyDbMode || spec.id === "dxf";
      q("#gw-dce-crs-wrap").hidden = isNoGeom;
      if (!insideDb && pathInput) {
        const curPath = pathInput.value.trim();
        if (curPath) {
          const m = curPath.match(/^(.*?)(\.[A-Za-z0-9]+)$/);
          if (m && m[2].toLowerCase() !== spec.ext.toLowerCase()) {
            pathInput.value = m[1] + spec.ext;
          }
        }
      }
    }

    fmtSel.addEventListener("change", syncVisibility);
    geomSel.addEventListener("change", syncVisibility);
    q("#gw-dce-add-field").addEventListener("click", () => {
      fieldsState.push({ name: "FIELD_" + (fieldsState.length + 1), type: "String", width: 100 });
      renderFieldsTable();
    });

    q("#gw-dce-browse")?.addEventListener("click", async () => {
      const spec = findFormat(fmtSel.value, false);
      const picked = await pickTargetSavePath(
        spec,
        spec.container ? "NewDatabase" : (layerInput?.value || "NewLayer"),
        spec.container ? "选择新建空数据库保存位置" : "选择新建数据保存位置",
        opts.folderPath || ""
      );
      if (picked) pathInput.value = picked;
    });

    submitBtn.addEventListener("click", async () => {
      const spec = findFormat(fmtSel.value, false);
      const outputPath = pathInput.value.trim();
      if (!outputPath) {
        window.GeoWorkspace?.toast?.("请先点击「浏览…」或输入本地保存路径", true);
        pathInput.focus();
        return;
      }
      const createLayer = insideDb ? true : !spec.container;
      submitBtn.disabled = true;
      statusEl.textContent = createLayer ? `正在创建 ${spec.badge} 图层…` : `正在创建空 ${spec.badge} 数据库…`;
      try {
        const res = await window.GWSystem.api("/api/data/create", {
          method: "POST",
          data: {
            format: spec.id,
            outputPath,
            layerName: layerInput?.value?.trim() || "NewLayer",
            featureDataset: initFd,
            createLayer,
            geometryType: spec.tableOnly ? "None" : geomSel.value,
            crs: selectedCrs,
            fields: fieldsState,
            overwrite: Boolean(q("#gw-dce-overwrite")?.checked),
          },
        });
        window.GeoWorkspace?.toast?.(
          res.layer
            ? `已创建要素类/表：${res.layer}`
            : `已创建空数据库：${res.path}`
        );
        if (q("#gw-dce-reveal")?.checked && res.path) {
          window.GWSystem.api("/api/fs/reveal", { method: "POST", data: { path: res.path, action: "folder" } }).catch(() => {});
        }
        if (typeof opts.onCreated === "function") opts.onCreated(res);
        else window.dispatchEvent(new CustomEvent("gw-catalog-changed", { detail: { path: res.path } }));
        close();
      } catch (err) {
        statusEl.textContent = "创建失败：" + (err?.message || err);
        window.GeoWorkspace?.toast?.(err?.message || "创建失败", true);
      } finally {
        if (backdrop.isConnected) submitBtn.disabled = false;
      }
    });

    backdrop.querySelectorAll("[data-dce-close]").forEach(b => b.addEventListener("click", close));
    backdrop.addEventListener("pointerdown", e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(); } });

    renderFieldsTable();
    syncVisibility();
    window.GWUI?.bind?.(backdrop);
    if (insideDb && layerInput) layerInput.focus();
    return true;
  }

  /* ════════════════════════════════════════════════════════════════
     DIALOG 2: 新建要素数据集 (Feature Dataset) inside .gdb / .mdb
     ════════════════════════════════════════════════════════════════ */
  function openCreateFeatureDataset({ databasePath, onCreated } = {}) {
    if (!databasePath) return false;
    ensureCss();
    document.getElementById("gw-dce-modal")?.remove();

    let selectedFdCrs = "EPSG:4490";
    const fdCrsLabel = code => window.GWCrsPicker?.formatLabel?.(code, false) || code;

    const backdrop = document.createElement("div");
    backdrop.id = "gw-dce-modal";
    backdrop.className = "gw-backdrop";
    backdrop.innerHTML =
      `<section class="gw-dialog gw-dce-dialog is-compact" role="dialog" aria-modal="true" aria-label="新建要素数据集">` +
      `<header class="gw-dialog-head gw-dce-head">` +
      `<div><span class="gw-mini-label">ZEROGIS / FEATURE DATASET</span><h3>新建要素数据集 (Feature Dataset)</h3></div>` +
      `<button type="button" class="gw-x" data-dce-close aria-label="关闭">✕</button>` +
      `</header>` +
      `<div class="gw-dce-body">` +
      `<section class="gw-dce-card"><div class="gw-dce-card-body">` +
      `<label class="gw-dce-field">目标地理数据库<input type="text" value="${esc(databasePath)}" readonly></label>` +
      `<label class="gw-dce-field">要素数据集名称<input type="text" id="gw-dce-fd-name" value="FeatureDataset1" maxlength="60" placeholder="例如：Cadastre"></label>` +
      `<label class="gw-dce-field">空间参考系 (CRS)` +
      `<div class="gw-dce-path-row">` +
      `<input type="text" id="gw-dce-fd-crs-disp" value="${esc(fdCrsLabel(selectedFdCrs))}" readonly>` +
      `<button type="button" class="gw-btn" id="gw-dce-fd-crs-pick">选择坐标系…</button>` +
      `</div></label>` +
      `<p class="gw-dce-note">要素数据集用于按统一空间参考系组织多个关联要素类（与 ArcGIS Pro 概念一致），创建后可右击该数据集继续新建点/线/面要素类。</p>` +
      `</div></section>` +
      `</div>` +
      `<footer class="gw-dialog-foot gw-dce-foot">` +
      `<span class="gw-dce-foot-status" id="gw-dce-fd-status">支持 ArcGIS .gdb 与 .mdb 数据库</span>` +
      `<div class="gw-dce-foot-btns">` +
      `<button type="button" class="gw-btn" data-dce-close>取消</button>` +
      `<button type="button" class="gw-btn gw-primary" id="gw-dce-fd-submit">创建数据集</button>` +
      `</div></footer></section>`;

    document.body.append(backdrop);
    window.GWInteraction?.dialogOpened?.("gw.data.createDataset");
    const q = sel => backdrop.querySelector(sel);
    const close = () => { backdrop.remove(); window.GWInteraction?.dialogClosed?.(); };

    q("#gw-dce-fd-crs-pick").addEventListener("click", async () => {
      const picked = await window.GWCrsPicker?.pick?.({ value: selectedFdCrs, title: "选择要素数据集空间参考" });
      if (picked !== null && picked !== undefined) {
        selectedFdCrs = picked;
        q("#gw-dce-fd-crs-disp").value = fdCrsLabel(selectedFdCrs);
      }
    });

    q("#gw-dce-fd-submit").addEventListener("click", async () => {
      const name = q("#gw-dce-fd-name").value.trim();
      if (!name) { window.GeoWorkspace?.toast?.("请输入要素数据集名称", true); return; }
      const btn = q("#gw-dce-fd-submit");
      btn.disabled = true;
      try {
        const res = await window.GWSystem.api("/api/data/create-dataset", {
          method: "POST",
          data: { databasePath, name, crs: selectedFdCrs },
        });
        window.GeoWorkspace?.toast?.(`已创建要素数据集：${res.name}`);
        if (typeof onCreated === "function") onCreated(res);
        close();
      } catch (err) {
        q("#gw-dce-fd-status").textContent = "创建失败：" + (err?.message || err);
        window.GeoWorkspace?.toast?.(err?.message || "创建要素数据集失败", true);
      } finally {
        if (backdrop.isConnected) btn.disabled = false;
      }
    });

    backdrop.querySelectorAll("[data-dce-close]").forEach(b => b.addEventListener("click", close));
    backdrop.addEventListener("pointerdown", e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(); } });
    window.GWUI?.bind?.(backdrop);
    q("#gw-dce-fd-name").focus();
    q("#gw-dce-fd-name").select();
    return true;
  }

  /* ════════════════════════════════════════════════════════════════
     DIALOG 3: 新建文件夹 (for Catalog Folder Right-Click)
     ════════════════════════════════════════════════════════════════ */
  function openCreateFolder({ parentPath, onCreated } = {}) {
    if (!parentPath) return false;
    ensureCss();
    document.getElementById("gw-dce-modal")?.remove();

    const backdrop = document.createElement("div");
    backdrop.id = "gw-dce-modal";
    backdrop.className = "gw-backdrop";
    backdrop.innerHTML =
      `<section class="gw-dialog gw-dce-dialog is-compact" role="dialog" aria-modal="true" aria-label="新建文件夹">` +
      `<header class="gw-dialog-head gw-dce-head">` +
      `<div><span class="gw-mini-label">ZEROGIS / NEW FOLDER</span><h3>新建文件夹</h3></div>` +
      `<button type="button" class="gw-x" data-dce-close aria-label="关闭">✕</button>` +
      `</header>` +
      `<div class="gw-dce-body">` +
      `<section class="gw-dce-card"><div class="gw-dce-card-body">` +
      `<label class="gw-dce-field">所在目录<input type="text" value="${esc(parentPath)}" readonly></label>` +
      `<label class="gw-dce-field">文件夹名称<input type="text" id="gw-dce-dir-name" value="新建文件夹" maxlength="80"></label>` +
      `</div></section></div>` +
      `<footer class="gw-dialog-foot gw-dce-foot">` +
      `<span class="gw-dce-foot-status" id="gw-dce-dir-status"></span>` +
      `<div class="gw-dce-foot-btns">` +
      `<button type="button" class="gw-btn" data-dce-close>取消</button>` +
      `<button type="button" class="gw-btn gw-primary" id="gw-dce-dir-submit">创建</button>` +
      `</div></footer></section>`;

    document.body.append(backdrop);
    window.GWInteraction?.dialogOpened?.("gw.data.mkdir");
    const q = sel => backdrop.querySelector(sel);
    const close = () => { backdrop.remove(); window.GWInteraction?.dialogClosed?.(); };

    q("#gw-dce-dir-submit").addEventListener("click", async () => {
      const name = q("#gw-dce-dir-name").value.trim();
      if (!name) return;
      try {
        const res = await window.GWSystem.api("/api/fs/mkdir", { method: "POST", data: { parentPath, name } });
        window.GeoWorkspace?.toast?.(`已创建文件夹：${res.name}`);
        if (typeof onCreated === "function") onCreated(res);
        close();
      } catch (err) {
        q("#gw-dce-dir-status").textContent = err?.message || "创建失败";
        window.GeoWorkspace?.toast?.(err?.message || "创建文件夹失败", true);
      }
    });

    backdrop.querySelectorAll("[data-dce-close]").forEach(b => b.addEventListener("click", close));
    backdrop.addEventListener("pointerdown", e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(); } });
    q("#gw-dce-dir-name").focus();
    q("#gw-dce-dir-name").select();
    return true;
  }

  /* ════════════════════════════════════════════════════════════════
     DIALOG 4: 导出图层 / 目录数据 (All Software Formats + ArcGIS GDB / MDB)
     ════════════════════════════════════════════════════════════════ */
  function openExport(layer, opts = {}) {
    const state = window.GeoWorkspace?.state;
    const targetLayer = layer || state?.layer;
    if (!targetLayer) {
      window.GeoWorkspace?.toast?.("请先在资源管理器中选择要导出的数据", true);
      return false;
    }
    if (targetLayer.missing) {
      window.GeoWorkspace?.toast?.("当前图层数据源缺失，无法导出", true);
      return false;
    }
    ensureCss();
    document.getElementById("gw-dce-modal")?.remove();

    const isRaster = targetLayer.kind === "raster";
    const isTable = targetLayer.kind === "table";
    const selectedFids = (!isRaster && targetLayer.id && window.GWAttributeTable?.getSelected?.(targetLayer)) || [];
    const selectedCount = selectedFids.length;
    const totalCount = Number.isFinite(targetLayer.sourceCount)
      ? targetLayer.sourceCount
      : Array.isArray(targetLayer.features)
      ? targetLayer.features.length
      : null;
    const defaultFmt = opts.defaultFormat || (isRaster ? "tif" : isTable ? "xlsx" : "gdb");
    const cleanName = sanitizeStem(targetLayer.name || targetLayer.sourceLayer || "ExportLayer", "ExportLayer");

    const backdrop = document.createElement("div");
    backdrop.id = "gw-dce-modal";
    backdrop.className = "gw-backdrop";
    backdrop.innerHTML =
      `<section class="gw-dialog gw-dce-dialog" role="dialog" aria-modal="true" aria-label="导出数据">` +
      `<header class="gw-dialog-head gw-dce-head">` +
      `<div><span class="gw-mini-label">ZEROGIS / EXPORT DATA</span><h3>导出数据 — ${esc(targetLayer.name || "图层")}</h3></div>` +
      `<button type="button" class="gw-x" data-dce-close aria-label="关闭">✕</button>` +
      `</header>` +
      `<div class="gw-dce-body">` +
      `<div class="gw-dce-src-banner">` +
      `<div class="gw-dce-src-meta">` +
      `<strong>${esc(targetLayer.name || "未命名图层")}</strong>` +
      `<span class="gw-dce-badge">${esc({ point: "点图层", line: "线图层", polygon: "面图层", raster: "栅格影像", table: "属性表" }[targetLayer.kind] || targetLayer.kind || "空间数据")}</span>` +
      (totalCount !== null ? `<span class="gw-dce-badge is-ok">共 ${Number(totalCount).toLocaleString("zh-CN")} 条</span>` : "") +
      `</div>` +
      (selectedCount > 0 && !isRaster
        ? `<div class="gw-dce-scope-row">` +
          `<label class="gw-dce-radio"><input type="radio" name="gw-dce-scope" value="all" checked>全部要素</label>` +
          `<label class="gw-dce-radio"><input type="radio" name="gw-dce-scope" value="selected">仅所选要素 (${selectedCount})</label>` +
          `</div>`
        : "") +
      `</div>` +
      `<section class="gw-dce-card">` +
      `<div class="gw-dce-card-head"><h4>目标格式与导出位置</h4><span class="gw-dce-badge" id="gw-dce-exp-badge">${esc(findFormat(defaultFmt, isRaster).badge)}</span></div>` +
      `<div class="gw-dce-card-body">` +
      `<div class="gw-dce-grid-2">` +
      `<label class="gw-dce-field">导出格式<select id="gw-dce-exp-format">${renderFormatOptionsHtml(isRaster, defaultFmt)}</select></label>` +
      `<label class="gw-dce-field" id="gw-dce-exp-layer-wrap">目标要素类 / 表名<input type="text" id="gw-dce-exp-layer" value="${esc(cleanName)}" maxlength="60"></label>` +
      `</div>` +
      `<label class="gw-dce-field">导出目标路径（可新建或写入已有 .gdb / .mdb / .gpkg）` +
      `<div class="gw-dce-path-row">` +
      `<input type="text" id="gw-dce-exp-path" placeholder="点击右侧“浏览…”选择导出目标文件或数据库路径">` +
      `<button type="button" class="gw-btn" id="gw-dce-exp-browse">浏览…</button>` +
      `</div></label>` +
      (!isRaster && !isTable
        ? `<div class="gw-dce-grid-2">` +
          `<label class="gw-dce-field">输出坐标参考系 (CRS)` +
          `<div class="gw-dce-path-row">` +
          `<input type="text" id="gw-dce-exp-crs-disp" value="保持源图层坐标系（默认）" readonly>` +
          `<button type="button" class="gw-btn" id="gw-dce-exp-crs-pick">选择坐标系…</button>` +
          `</div></label>` +
          `<label class="gw-dce-field" id="gw-dce-exp-fd-wrap">目标要素数据集（可选，仅 GDB/MDB）<input type="text" id="gw-dce-exp-fd" placeholder="留空则写入数据库根目录"></label>` +
          `</div>`
        : "") +
      `<div class="gw-dce-checks-row">` +
      `<label class="gw-dce-check"><input type="checkbox" id="gw-dce-exp-overwrite">允许覆盖同名文件或数据库内同名图层</label>` +
      `<label class="gw-dce-check"><input type="checkbox" id="gw-dce-exp-reveal" checked>导出完成后打开所在目录</label>` +
      `</div>` +
      `</div></section>` +
      `</div>` +
      `<footer class="gw-dialog-foot gw-dce-foot">` +
      `<span class="gw-dce-foot-status" id="gw-dce-exp-status">源数据严格只读 · 支持导出至本软件全部格式及 ArcGIS .gdb / .mdb</span>` +
      `<div class="gw-dce-foot-btns">` +
      `<button type="button" class="gw-btn" data-dce-close>取消</button>` +
      `<button type="button" class="gw-btn gw-primary" id="gw-dce-exp-submit">开始导出</button>` +
      `</div></footer></section>`;

    document.body.append(backdrop);
    window.GWInteraction?.dialogOpened?.("gw.data.export");
    const q = sel => backdrop.querySelector(sel);

    const fmtSel = q("#gw-dce-exp-format");
    const pathInput = q("#gw-dce-exp-path");
    const lyrInput = q("#gw-dce-exp-layer");
    const statusEl = q("#gw-dce-exp-status");
    const submitBtn = q("#gw-dce-exp-submit");

    function close() {
      backdrop.remove();
      window.GWInteraction?.dialogClosed?.();
    }

    function syncExportUi() {
      const spec = findFormat(fmtSel.value, isRaster);
      q("#gw-dce-exp-badge").textContent = spec.badge;
      q("#gw-dce-exp-layer-wrap").hidden = !spec.container && spec.id !== "xlsx" && spec.id !== "vct";
      const fdWrap = q("#gw-dce-exp-fd-wrap");
      if (fdWrap) fdWrap.hidden = !["gdb", "mdb"].includes(spec.id);
      const curPath = pathInput.value.trim();
      if (curPath) {
        const m = curPath.match(/^(.*?)(\.[A-Za-z0-9]+)$/);
        if (m && m[2].toLowerCase() !== spec.ext.toLowerCase()) {
          pathInput.value = m[1] + spec.ext;
        }
      }
    }

    let selectedExpCrs = "";
    const expCrsLabel = code => window.GWCrsPicker?.formatLabel?.(code, true) || (code || "保持源图层坐标系（默认）");
    q("#gw-dce-exp-crs-pick")?.addEventListener("click", async () => {
      const picked = await window.GWCrsPicker?.pick?.({ value: selectedExpCrs, allowKeepSource: true, title: "选择导出目标空间参考" });
      if (picked !== null && picked !== undefined) {
        selectedExpCrs = picked;
        const d = q("#gw-dce-exp-crs-disp");
        if (d) d.value = expCrsLabel(selectedExpCrs);
      }
    });

    fmtSel.addEventListener("change", syncExportUi);
    q("#gw-dce-exp-browse").addEventListener("click", async () => {
      const spec = findFormat(fmtSel.value, isRaster);
      const picked = await pickTargetSavePath(spec, cleanName, "选择数据导出位置");
      if (picked) pathInput.value = picked;
    });

    submitBtn.addEventListener("click", async () => {
      const spec = findFormat(fmtSel.value, isRaster);
      const outputPath = pathInput.value.trim();
      if (!outputPath) {
        window.GeoWorkspace?.toast?.("请先点击「浏览…」或输入导出目标路径", true);
        pathInput.focus();
        return;
      }
      const scopeVal = backdrop.querySelector('input[name="gw-dce-scope"]:checked')?.value || "all";
      const useSelected = scopeVal === "selected" && selectedFids.length > 0;
      const body = {
        isRaster,
        format: spec.id,
        outputPath,
        outputLayer: lyrInput.value.trim() || cleanName,
        featureDataset: q("#gw-dce-exp-fd")?.value?.trim() || "",
        targetCrs: selectedExpCrs,
        overwrite: Boolean(q("#gw-dce-exp-overwrite")?.checked),
      };
      if (targetLayer.sourcePath && !targetLayer.localGraphic) {
        body.sourcePath = targetLayer.sourcePath;
        body.sourceLayer = targetLayer.sourceLayer || "";
        if (useSelected) body.fids = selectedFids;
      } else if (Array.isArray(targetLayer.features)) {
        const selSet = useSelected ? new Set(selectedFids.map(String)) : null;
        body.features = targetLayer.features
          .filter(ft => !selSet || selSet.has(String(ft.id)))
          .map(ft => ({ type: "Feature", geometry: ft.geometry || null, properties: ft.properties || {} }));
      } else {
        window.GeoWorkspace?.toast?.("当前图层没有可导出的本地数据源或内存要素", true);
        return;
      }

      submitBtn.disabled = true;
      statusEl.textContent = `正在导出为 ${spec.badge}…`;
      try {
        const res = await window.GWSystem.api("/api/data/export", { method: "POST", data: body });
        window.GeoWorkspace?.toast?.(`导出成功：${res.path}${res.layer ? "（图层：" + res.layer + "）" : ""}`);
        if (q("#gw-dce-exp-reveal")?.checked && res.path) {
          window.GWSystem.api("/api/fs/reveal", { method: "POST", data: { path: res.path, action: "folder" } }).catch(() => {});
        }
        window.dispatchEvent(new CustomEvent("gw-catalog-changed", { detail: { path: res.path } }));
        close();
      } catch (err) {
        statusEl.textContent = "导出失败：" + (err?.message || err);
        window.GeoWorkspace?.toast?.(err?.message || "导出失败", true);
      } finally {
        if (backdrop.isConnected) submitBtn.disabled = false;
      }
    });

    backdrop.querySelectorAll("[data-dce-close]").forEach(b => b.addEventListener("click", close));
    backdrop.addEventListener("pointerdown", e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(); } });

    syncExportUi();
    window.GWUI?.bind?.(backdrop);
    return true;
  }

  window.GWDataCreateExport = Object.freeze({
    openCreate,
    openCreateFeatureDataset,
    openCreateFolder,
    openExport,
  });
})();
