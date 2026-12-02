/* ZEROGIS ArcGIS Pro Style Spatial Reference / Coordinate System Picker
 * Provides searchable hierarchical CRS tree (Favorites, Current Map Layers, Geographic, Projected:
 * CGCS2000 3°/6° GK, WGS84/UTM, Web Mercator, Xian 80, Beijing 54) + live details inspector. */
(() => {
  "use strict";
  if (window.GWCrsPicker) return;

  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const FAV_KEY = "gw.crs.favorites.v1";
  const DEFAULT_FAVS = ["EPSG:4490", "EPSG:4326", "EPSG:3857", "EPSG:4547", "EPSG:4549"];

  function buildCatalog() {
    const cgcs3Zone = [];
    for (let z = 25; z <= 45; z++) {
      const epsg = 4513 + (z - 25);
      const cm = z * 3;
      cgcs3Zone.push({
        code: `EPSG:${epsg}`,
        name: `CGCS2000 / 3°带 高斯-克吕格 ${z}带 (${cm}°E 含带号)`,
        en: `CGCS2000 / 3-degree Gauss-Kruger zone ${z}`,
        kind: "projected",
        datum: "China Geodetic Coordinate System 2000",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 ${z}500000m`,
      });
    }
    const cgcs3Cm = [];
    for (let i = 0; i <= 20; i++) {
      const epsg = 4534 + i;
      const cm = 75 + i * 3;
      cgcs3Cm.push({
        code: `EPSG:${epsg}`,
        name: `CGCS2000 / 3°带 高斯-克吕格 CM ${cm}°E（无带号）`,
        en: `CGCS2000 / 3-degree Gauss-Kruger CM ${cm}E`,
        kind: "projected",
        datum: "China Geodetic Coordinate System 2000",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 500000m`,
      });
    }
    const cgcs6Zone = [];
    for (let z = 13; z <= 23; z++) {
      const epsg = 4491 + (z - 13);
      const cm = z * 6 - 3;
      cgcs6Zone.push({
        code: `EPSG:${epsg}`,
        name: `CGCS2000 / 6°带 高斯-克吕格 ${z}带 (${cm}°E 含带号)`,
        en: `CGCS2000 / Gauss-Kruger zone ${z}`,
        kind: "projected",
        datum: "China Geodetic Coordinate System 2000",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 ${z}500000m`,
      });
    }
    const cgcs6Cm = [];
    for (let i = 0; i <= 10; i++) {
      const epsg = 4502 + i;
      const cm = 75 + i * 6;
      cgcs6Cm.push({
        code: `EPSG:${epsg}`,
        name: `CGCS2000 / 6°带 高斯-克吕格 CM ${cm}°E（无带号）`,
        en: `CGCS2000 / Gauss-Kruger CM ${cm}E`,
        kind: "projected",
        datum: "China Geodetic Coordinate System 2000",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 500000m`,
      });
    }
    const utmCn = [];
    for (let z = 43; z <= 53; z++) {
      const epsg = 32600 + z;
      const cm = z * 6 - 183;
      utmCn.push({
        code: `EPSG:${epsg}`,
        name: `WGS 84 / UTM ${z}N (${cm}°E)`,
        en: `WGS 84 / UTM zone ${z}N`,
        kind: "projected",
        datum: "World Geodetic System 1984",
        unit: "米 (Meter)",
        proj: `Transverse Mercator (UTM) · 中央经线 ${cm}°E · 比例因子 0.9996`,
      });
    }
    const xian80Cm = [];
    for (let i = 0; i <= 20; i++) {
      const epsg = 2370 + i;
      const cm = 75 + i * 3;
      xian80Cm.push({
        code: `EPSG:${epsg}`,
        name: `西安 80 / 3°带 高斯-克吕格 CM ${cm}°E（无带号）`,
        en: `Xian 1980 / 3-degree Gauss-Kruger CM ${cm}E`,
        kind: "projected",
        datum: "Xian 1980 (IAG 1975)",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 500000m`,
      });
    }
    const bj54Cm = [];
    for (let i = 0; i <= 20; i++) {
      const epsg = 2422 + i;
      const cm = 75 + i * 3;
      bj54Cm.push({
        code: `EPSG:${epsg}`,
        name: `北京 54 / 3°带 高斯-克吕格 CM ${cm}°E（无带号）`,
        en: `Beijing 1954 / 3-degree Gauss-Kruger CM ${cm}E`,
        kind: "projected",
        datum: "Beijing 1954 (Krassowsky 1940)",
        unit: "米 (Meter)",
        proj: `Gauss-Kruger · 中央经线 ${cm}°E · 东伪偏移 500000m`,
      });
    }

    const groups = [
      {
        id: "geo",
        label: "地理坐标系 (Geographic Coordinate Systems)",
        children: [
          {
            id: "geo_cn",
            label: "中国国家大地坐标系",
            items: [
              { code: "EPSG:4490", name: "CGCS2000 国家大地坐标系", en: "China Geodetic Coordinate System 2000", kind: "geographic", datum: "CGCS2000", unit: "度 (Degree)", proj: "无投影（大地经纬度）" },
              { code: "EPSG:4610", name: "西安 80 大地坐标系", en: "Xian 1980", kind: "geographic", datum: "Xian 1980", unit: "度 (Degree)", proj: "无投影（大地经纬度）" },
              { code: "EPSG:4214", name: "北京 54 大地坐标系", en: "Beijing 1954", kind: "geographic", datum: "Beijing 1954", unit: "度 (Degree)", proj: "无投影（大地经纬度）" },
            ],
          },
          {
            id: "geo_world",
            label: "全球通用坐标系",
            items: [
              { code: "EPSG:4326", name: "WGS 84 地理坐标系", en: "World Geodetic System 1984", kind: "geographic", datum: "WGS 1984", unit: "度 (Degree)", proj: "无投影（大地经纬度）" },
            ],
          },
        ],
      },
      {
        id: "proj",
        label: "投影坐标系 (Projected Coordinate Systems)",
        children: [
          { id: "proj_cgcs3_cm", label: "CGCS2000 / 高斯-克吕格 3°带（无带号）", items: cgcs3Cm },
          { id: "proj_cgcs3_zone", label: "CGCS2000 / 高斯-克吕格 3°带（含带号）", items: cgcs3Zone },
          { id: "proj_cgcs6_cm", label: "CGCS2000 / 高斯-克吕格 6°带（无带号）", items: cgcs6Cm },
          { id: "proj_cgcs6_zone", label: "CGCS2000 / 高斯-克吕格 6°带（含带号）", items: cgcs6Zone },
          {
            id: "proj_web",
            label: "Web / 互联网投影",
            items: [
              { code: "EPSG:3857", name: "WGS 84 / Pseudo-Mercator (Web 墨卡托)", en: "WGS 84 / Pseudo-Mercator", kind: "projected", datum: "WGS 1984", unit: "米 (Meter)", proj: "Popular Visualisation Pseudo Mercator" },
            ],
          },
          { id: "proj_utm", label: "WGS 84 / UTM 北半球（中国区 43N–53N）", items: utmCn },
          { id: "proj_xian80", label: "西安 80 / 高斯-克吕格 3°带（无带号）", items: xian80Cm },
          { id: "proj_bj54", label: "北京 54 / 高斯-克吕格 3°带（无带号）", items: bj54Cm },
        ],
      },
    ];

    const byCode = new Map();
    for (const root of groups) {
      for (const sub of root.children) {
        for (const it of sub.items) byCode.set(it.code.toUpperCase(), it);
      }
    }
    return { groups, byCode };
  }

  const CATALOG = buildCatalog();

  function getFavorites() {
    try {
      const raw = JSON.parse(localStorage.getItem(FAV_KEY) || "null");
      if (Array.isArray(raw) && raw.length) return raw.filter(x => typeof x === "string");
    } catch (_) {}
    return [...DEFAULT_FAVS];
  }
  function saveFavorites(list) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify([...new Set(list)].slice(0, 30))); } catch (_) {}
  }

  function lookupCrs(code) {
    const norm = String(code || "").trim().toUpperCase();
    if (!norm) return null;
    const key = norm.startsWith("EPSG:") ? norm : (/^\d+$/.test(norm) ? `EPSG:${norm}` : norm);
    return CATALOG.byCode.get(key) || {
      code: key,
      name: `${key}（自定义空间参考）`,
      en: key,
      kind: "custom",
      datum: "按 GDAL / PROJ 定义",
      unit: "按坐标系定义",
      proj: "自定义 EPSG 编码",
    };
  }

  function formatLabel(code, allowKeepSource = false) {
    if (!code) return allowKeepSource ? "保持源图层坐标系（默认）" : "未指定坐标系";
    const info = lookupCrs(code);
    return info ? `${info.code} · ${info.name}` : String(code);
  }

  function collectMapLayerCrs() {
    const layers = window.GeoWorkspace?.state?.layers || [];
    const seen = new Set();
    const list = [];
    for (const l of layers) {
      const raw = l.nativeRegistration?.layer?.crs || l.sourceCrs || l.crs || "";
      const m = String(raw).match(/EPSG:\d+/i);
      const code = m ? m[0].toUpperCase() : "";
      if (code && !seen.has(code)) {
        seen.add(code);
        const info = lookupCrs(code);
        list.push({ ...info, layerHint: l.name || "" });
      }
    }
    return list;
  }

  function ensureCss() {
    if (document.getElementById("gw-crs-picker-style")) return;
    const st = document.createElement("style");
    st.id = "gw-crs-picker-style";
    st.textContent = `
[data-gw-theme="light"]{
 --gw-crs-bg:#f3f6fa;--gw-crs-surface:#ffffff;--gw-crs-alt:#f7f9fc;
 --gw-crs-border:#d5e0ec;--gw-crs-border-soft:#e6edf5;
 --gw-crs-text:#152336;--gw-crs-muted:#5a6d82;--gw-crs-subtle:#7c8ea3;
 --gw-crs-accent:#1a6da8;--gw-crs-accent-soft:rgba(26,109,168,0.12);
 --gw-crs-input:#ffffff;--gw-crs-shadow:0 24px 56px -12px rgba(15,29,48,0.28);
}
[data-gw-theme="dark"]{
 --gw-crs-bg:#0c1420;--gw-crs-surface:#131e2e;--gw-crs-alt:#182538;
 --gw-crs-border:#25364d;--gw-crs-border-soft:#1d2c40;
 --gw-crs-text:#e8f0f8;--gw-crs-muted:#95abc4;--gw-crs-subtle:#6e85a0;
 --gw-crs-accent:#3d95d6;--gw-crs-accent-soft:rgba(61,149,214,0.2);
 --gw-crs-input:#0d1623;--gw-crs-shadow:0 28px 64px -12px rgba(0,0,0,0.68);
}
.gw-crs-backdrop{position:fixed;inset:0;z-index:10090;background:rgba(8,15,28,0.52);display:flex;align-items:center;justify-content:center;}
.gw-crs-dialog{
 width:min(880px,94vw);height:min(640px,88vh);display:flex;flex-direction:column;overflow:hidden;
 border-radius:12px;border:1px solid var(--gw-crs-border);background:var(--gw-crs-bg);
 color:var(--gw-crs-text);box-shadow:var(--gw-crs-shadow);
}
.gw-crs-head{
 display:flex;align-items:center;justify-content:space-between;gap:12px;
 padding:13px 18px;background:var(--gw-crs-surface);border-bottom:1px solid var(--gw-crs-border);flex-shrink:0;
}
.gw-crs-head .gw-mini-label{font-size:10.5px;font-weight:600;letter-spacing:0.08em;color:var(--gw-crs-subtle);}
.gw-crs-head h3{margin:2px 0 0;font-size:15px;font-weight:700;color:var(--gw-crs-text);}
.gw-crs-head .gw-x{
 width:30px;height:30px;border-radius:7px;border:1px solid var(--gw-crs-border-soft);
 background:transparent;color:var(--gw-crs-muted);cursor:pointer;
}
.gw-crs-head .gw-x:hover{background:var(--gw-crs-alt);color:var(--gw-crs-text);}
.gw-crs-searchbar{
 display:flex;align-items:center;gap:8px;padding:10px 18px;
 background:var(--gw-crs-surface);border-bottom:1px solid var(--gw-crs-border-soft);flex-shrink:0;
}
.gw-crs-searchbar input{
 flex:1;height:33px;padding:0 11px;border-radius:7px;
 border:1px solid var(--gw-crs-border);background:var(--gw-crs-input);
 color:var(--gw-crs-text);font-size:12.5px;
}
.gw-crs-searchbar input:focus{outline:none;border-color:var(--gw-crs-accent);}
.gw-crs-main{
 flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1.45fr) minmax(240px,0.95fr);
 overflow:hidden;
}
.gw-crs-tree{
 overflow-y:auto;padding:10px 10px 14px;border-right:1px solid var(--gw-crs-border);
 background:var(--gw-crs-surface);
}
.gw-crs-tree::-webkit-scrollbar,.gw-crs-detail::-webkit-scrollbar{width:6px;}
.gw-crs-tree::-webkit-scrollbar-thumb,.gw-crs-detail::-webkit-scrollbar-thumb{background:rgba(120,142,168,0.3);border-radius:99px;}
.gw-crs-group>summary{
 list-style:none;cursor:pointer;display:flex;align-items:center;gap:6px;
 padding:6px 8px;border-radius:6px;font-size:12.5px;font-weight:700;color:var(--gw-crs-text);
 user-select:none;
}
.gw-crs-group>summary::-webkit-details-marker{display:none;}
.gw-crs-group>summary:hover{background:var(--gw-crs-alt);}
.gw-crs-sub{margin-left:14px;}
.gw-crs-sub>summary{
 list-style:none;cursor:pointer;display:flex;align-items:center;gap:6px;
 padding:5px 8px;border-radius:5px;font-size:12px;font-weight:600;color:var(--gw-crs-muted);
 user-select:none;
}
.gw-crs-sub>summary::-webkit-details-marker{display:none;}
.gw-crs-sub>summary:hover{background:var(--gw-crs-alt);color:var(--gw-crs-text);}
.gw-crs-item{
 display:flex;align-items:center;justify-content:space-between;gap:8px;
 width:calc(100% - 16px);margin:1px 0 1px 16px;padding:6px 9px;border:0;border-radius:6px;
 background:transparent;color:var(--gw-crs-text);font-size:12px;text-align:left;cursor:pointer;
}
.gw-crs-item:hover{background:var(--gw-crs-alt);}
.gw-crs-item.is-selected{background:var(--gw-crs-accent-soft);color:var(--gw-crs-accent);font-weight:600;}
.gw-crs-item-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gw-crs-item-code{
 font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--gw-crs-subtle);flex-shrink:0;
}
.gw-crs-item.is-selected .gw-crs-item-code{color:var(--gw-crs-accent);}
.gw-crs-detail{
 overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px;background:var(--gw-crs-bg);
}
.gw-crs-detail-card{
 background:var(--gw-crs-surface);border:1px solid var(--gw-crs-border);border-radius:9px;padding:13px 14px;
 display:flex;flex-direction:column;gap:9px;
}
.gw-crs-detail-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;}
.gw-crs-detail-title{font-size:13.5px;font-weight:700;color:var(--gw-crs-text);line-height:1.4;}
.gw-crs-fav-btn{
 width:28px;height:28px;border-radius:6px;border:1px solid var(--gw-crs-border);
 background:var(--gw-crs-alt);color:var(--gw-crs-subtle);cursor:pointer;font-size:14px;flex-shrink:0;
}
.gw-crs-fav-btn.is-fav{color:#f59f00;border-color:rgba(245,159,0,0.45);}
.gw-crs-kv{display:flex;flex-direction:column;gap:2px;padding-top:7px;border-top:1px solid var(--gw-crs-border-soft);}
.gw-crs-kv span{font-size:11px;color:var(--gw-crs-subtle);}
.gw-crs-kv b{font-size:12px;color:var(--gw-crs-text);font-weight:600;word-break:break-word;}
.gw-crs-foot{
 display:flex;align-items:center;justify-content:space-between;gap:12px;
 padding:11px 18px;background:var(--gw-crs-surface);border-top:1px solid var(--gw-crs-border);flex-shrink:0;
}
.gw-crs-foot-cur{font-size:12px;color:var(--gw-crs-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gw-crs-foot-btns{display:flex;align-items:center;gap:8px;flex-shrink:0;}
.gw-crs-foot-btns .gw-btn{min-width:74px;height:32px;border-radius:7px;font-size:12.5px;font-weight:600;}
.gw-crs-foot-btns .gw-btn.gw-primary{background:var(--gw-crs-accent)!important;border-color:var(--gw-crs-accent)!important;color:#fff!important;}
`;
    document.head.append(st);
  }

  function pick({ value = "EPSG:4490", allowKeepSource = false, title = "选择空间参考坐标系" } = {}) {
    ensureCss();
    return new Promise(resolve => {
      let currentCode = String(value || "").trim().toUpperCase();
      let query = "";
      let favs = getFavorites();
      const mapCrs = collectMapLayerCrs();
      const openGroups = new Set(["fav", "map", "geo", "proj"]);
      // Pre-open the subgroup that contains the initial value
      for (const root of CATALOG.groups) {
        for (const sub of root.children) {
          if (sub.items.some(x => x.code === currentCode)) openGroups.add(sub.id);
        }
      }

      const backdrop = document.createElement("div");
      backdrop.className = "gw-crs-backdrop";
      backdrop.innerHTML =
        `<section class="gw-crs-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">` +
        `<header class="gw-crs-head">` +
        `<div><span class="gw-mini-label">ZEROGIS / SPATIAL REFERENCE</span><h3>${esc(title)}</h3></div>` +
        `<button type="button" class="gw-x" data-crs-cancel aria-label="关闭">✕</button>` +
        `</header>` +
        `<div class="gw-crs-searchbar">` +
        `<input type="search" id="gw-crs-search" placeholder="搜索坐标系名称、EPSG 编码、中央经线或带号（如 4547、CGCS2000、114E、UTM）…">` +
        `<button type="button" class="gw-btn" id="gw-crs-custom-btn" style="height:33px;padding:0 11px;font-size:12px;">按 EPSG 编码直选</button>` +
        (allowKeepSource ? `<button type="button" class="gw-btn" id="gw-crs-keep-btn" style="height:33px;padding:0 11px;font-size:12px;">保持源坐标系</button>` : "") +
        `</div>` +
        `<div class="gw-crs-main">` +
        `<div class="gw-crs-tree" id="gw-crs-tree"></div>` +
        `<aside class="gw-crs-detail" id="gw-crs-detail"></aside>` +
        `</div>` +
        `<footer class="gw-crs-foot">` +
        `<span class="gw-crs-foot-cur" id="gw-crs-cur"></span>` +
        `<div class="gw-crs-foot-btns">` +
        `<button type="button" class="gw-btn" data-crs-cancel>取消</button>` +
        `<button type="button" class="gw-btn gw-primary" id="gw-crs-ok">确定</button>` +
        `</div></footer></section>`;

      document.body.append(backdrop);
      const q = sel => backdrop.querySelector(sel);
      const treeEl = q("#gw-crs-tree");
      const detailEl = q("#gw-crs-detail");
      const curEl = q("#gw-crs-cur");

      const finish = res => { backdrop.remove(); resolve(res); };

      const matches = it => {
        if (!query) return true;
        const s = `${it.code} ${it.name} ${it.en || ""} ${it.proj || ""} ${it.datum || ""}`.toLowerCase();
        return query.split(/\s+/).every(tok => s.includes(tok));
      };

      function renderItemBtn(it) {
        const sel = currentCode === it.code;
        return `<button type="button" class="gw-crs-item${sel ? " is-selected" : ""}" data-crs-code="${esc(it.code)}">` +
          `<span class="gw-crs-item-name">${esc(it.name)}${it.layerHint ? `（${esc(it.layerHint)}）` : ""}</span>` +
          `<span class="gw-crs-item-code">${esc(it.code)}</span></button>`;
      }

      function syncSelectionHighlight() {
        treeEl.querySelectorAll("[data-crs-code]").forEach(btn => {
          btn.classList.toggle("is-selected", btn.dataset.crsCode === currentCode);
        });
      }

      function renderTree() {
        const prevScroll = treeEl.scrollTop;
        let html = "";
        const openAll = Boolean(query);

        // 1. Favorites
        const favItems = favs.map(lookupCrs).filter(Boolean).filter(matches);
        if (favItems.length) {
          html += `<details class="gw-crs-group" data-crs-gid="fav"${openAll || openGroups.has("fav") ? " open" : ""}><summary>★ 收藏 / 常用坐标系 (${favItems.length})</summary>` +
            favItems.map(renderItemBtn).join("") + `</details>`;
        }

        // 2. Current Map Layers CRS
        const mapFiltered = mapCrs.filter(matches);
        if (mapFiltered.length) {
          html += `<details class="gw-crs-group" data-crs-gid="map"${openAll || openGroups.has("map") ? " open" : ""}><summary>🗺 当前地图图层坐标系 (${mapFiltered.length})</summary>` +
            mapFiltered.map(renderItemBtn).join("") + `</details>`;
        }

        // 3. Geographic & Projected Categories
        for (const root of CATALOG.groups) {
          let subHtml = "";
          for (const sub of root.children) {
            const matched = sub.items.filter(matches);
            if (!matched.length) continue;
            const subOpen = openAll || openGroups.has(sub.id);
            subHtml += `<details class="gw-crs-sub" data-crs-gid="${esc(sub.id)}"${subOpen ? " open" : ""}><summary>▸ ${esc(sub.label)} (${matched.length})</summary>` +
              matched.map(renderItemBtn).join("") + `</details>`;
          }
          if (subHtml) {
            html += `<details class="gw-crs-group" data-crs-gid="${esc(root.id)}"${openAll || openGroups.has(root.id) ? " open" : ""}><summary>${root.id === "geo" ? "🌐" : "📐"} ${esc(root.label)}</summary>${subHtml}</details>`;
          }
        }

        if (!html) {
          html = `<div style="padding:20px;text-align:center;color:var(--gw-crs-subtle);font-size:12.5px;">未找到匹配的预置坐标系，可点击上方「按 EPSG 编码直选」输入任意 EPSG 代码。</div>`;
        }
        treeEl.innerHTML = html;
        treeEl.scrollTop = prevScroll;
      }

      function renderDetail() {
        if (!currentCode) {
          curEl.textContent = "当前选择：保持源图层坐标系（不进行重投影）";
          detailEl.innerHTML =
            `<div class="gw-crs-detail-card"><div class="gw-crs-detail-title">保持源图层坐标系</div>` +
            `<div class="gw-crs-kv"><span>说明</span><b>导出时将原样保留源数据的坐标参考系，不执行坐标转换。</b></div></div>`;
          return;
        }
        const info = lookupCrs(currentCode);
        const isFav = favs.includes(info.code);
        curEl.textContent = `已选：${info.code} · ${info.name}`;
        detailEl.innerHTML =
          `<div class="gw-crs-detail-card">` +
          `<div class="gw-crs-detail-top">` +
          `<div><div class="gw-crs-detail-title">${esc(info.name)}</div><div style="font-size:11.5px;color:var(--gw-crs-subtle);margin-top:2px;">${esc(info.en || "")}</div></div>` +
          `<button type="button" class="gw-crs-fav-btn${isFav ? " is-fav" : ""}" id="gw-crs-fav-toggle" title="${isFav ? "取消收藏" : "加入收藏"}">★</button>` +
          `</div>` +
          `<div class="gw-crs-kv"><span>权威编码 (WKID)</span><b>${esc(info.code)}</b></div>` +
          `<div class="gw-crs-kv"><span>坐标系类型</span><b>${info.kind === "geographic" ? "地理坐标系 (GCS)" : info.kind === "projected" ? "投影坐标系 (PCS)" : "自定义空间参考"}</b></div>` +
          `<div class="gw-crs-kv"><span>基准面 / 椭球</span><b>${esc(info.datum)}</b></div>` +
          `<div class="gw-crs-kv"><span>坐标单位</span><b>${esc(info.unit)}</b></div>` +
          `<div class="gw-crs-kv"><span>投影参数</span><b>${esc(info.proj)}</b></div>` +
          `</div>`;
        detailEl.querySelector("#gw-crs-fav-toggle")?.addEventListener("click", () => {
          if (favs.includes(info.code)) favs = favs.filter(x => x !== info.code);
          else favs.unshift(info.code);
          saveFavorites(favs);
          renderTree();
          renderDetail();
        });
      }

      treeEl.addEventListener("toggle", e => {
        const det = e.target;
        if (det?.tagName !== "DETAILS" || !det.dataset.crsGid || query) return;
        if (det.open) openGroups.add(det.dataset.crsGid);
        else openGroups.delete(det.dataset.crsGid);
      }, true);

      treeEl.addEventListener("click", e => {
        const btn = e.target.closest("[data-crs-code]");
        if (!btn) return;
        currentCode = btn.dataset.crsCode;
        syncSelectionHighlight();
        renderDetail();
      });
      treeEl.addEventListener("dblclick", e => {
        const btn = e.target.closest("[data-crs-code]");
        if (!btn) return;
        finish(btn.dataset.crsCode);
      });

      q("#gw-crs-search").addEventListener("input", e => {
        query = e.target.value.trim().toLowerCase();
        renderTree();
      });

      q("#gw-crs-custom-btn").addEventListener("click", () => {
        const raw = q("#gw-crs-search").value.trim();
        const m = raw.match(/(?:EPSG:)?(\d{3,6})/i);
        if (m) {
          currentCode = `EPSG:${m[1]}`;
          renderTree();
          renderDetail();
        } else {
          q("#gw-crs-search").placeholder = "请在此输入 EPSG 数字代码（如 4547）后再点击直选";
          q("#gw-crs-search").focus();
        }
      });

      q("#gw-crs-keep-btn")?.addEventListener("click", () => {
        currentCode = "";
        renderTree();
        renderDetail();
      });

      q("#gw-crs-ok").addEventListener("click", () => finish(currentCode));
      backdrop.querySelectorAll("[data-crs-cancel]").forEach(b => b.addEventListener("click", () => finish(null)));
      backdrop.addEventListener("pointerdown", e => { if (e.target === backdrop) finish(null); });
      backdrop.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } });

      renderTree();
      renderDetail();
      q("#gw-crs-search").focus();
    });
  }

  window.GWCrsPicker = Object.freeze({ pick, lookupCrs, formatLabel });
})();
