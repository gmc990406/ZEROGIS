/* GeoWorkspaceStudio Standalone MCP & Dual-Mode AI Console */
(function () {
  "use strict";

  const POLL_STATE_MS = 2200;
  const POLL_BRIDGE_MS = 1200;

  const ui = {
    open: false,
    mini: false,
    tab: "ops",
    csrf: "",
    showToken: false,
    showPwdForm: false,
    drafts: { trustInput: "", oldPwd: "", newUser: "", newPwd: "" },
    loadingAction: "",
    loadingText: "",
    tsFeedback: null,
    gdFilter: "all",
    devFilter: "open",
    selectedGdDetailId: "",
    selectedActId: "",
    selectedDevId: "",
    flyoutKind: "",
    flyoutId: "",
    lastFlyoutHtml: "",
    tsWatchActive: false,
    selectedGdIds: new Set(),
    lastDrawerHtml: "",
    lastDrawerTab: "",
    state: null,
    gwData: null,
    tailscale: null,
    lastAuthUrl: "",
    lastUpdateInfo: null,
    pollTimer: null,
    bridgeTimer: null,
    bridgeBusy: false,
    devProbeInstalled: false,
    recentIssueKeys: new Map(),
  };

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + " B";
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
    if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + " MB";
    return (v / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function fmtTime(v) {
    if (!v) return "";
    try {
      const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
      return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleTimeString([], { hour12: false });
    } catch { return String(v); }
  }

  function notify(msg, isError) {
    if (typeof window.toast === "function") { window.toast(msg, !!isError); return; }
    const stack = document.getElementById("toasts");
    if (!stack) return;
    const node = document.createElement("div");
    node.className = "toast" + (isError ? " error" : "");
    node.textContent = msg;
    stack.prepend(node);
    setTimeout(() => node.remove(), 3300);
  }

  function isWorkspaceReady() {
    const shell = document.getElementById("app-shell");
    if (!shell || shell.hidden) return false;
    return true;
  }

  async function ensureCsrf(force) {
    if (ui.csrf && !force) return ui.csrf;
    try {
      const r = await fetch("/api/session", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      const d = await r.json().catch(() => null);
      if (d && d.authenticated && d.csrf) ui.csrf = d.csrf;
    } catch {}
    return ui.csrf;
  }

  async function gwFetch(path, method, body, _retried) {
    const m = method || "GET";
    const headers = { Accept: "application/json" };
    if (m !== "GET") {
      headers["Content-Type"] = "application/json";
      const csrf = await ensureCsrf(false);
      if (csrf) headers["X-CSRF-Token"] = csrf;
    }
    const res = await fetch(path, {
      method: m, headers, credentials: "same-origin",
      body: body == null ? undefined : JSON.stringify(body),
    });
    if (res.status === 403 && m !== "GET" && !_retried) {
      await ensureCsrf(true);
      return gwFetch(path, method, body, true);
    }
    const data = await res.json().catch(() => ({ ok: false, error: "服务端返回无效响应" }));
    return { ok: res.ok, status: res.status, data };
  }

  async function copyText(text, label) {
    const val = String(text || "");
    if (!val) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
        notify("已复制" + (label || "内容"));
        return;
      }
    } catch {}
    const ta = document.createElement("textarea");
    ta.value = val;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); notify("已复制" + (label || "内容")); }
    catch { notify("复制失败，请手动选中复制", true); }
    ta.remove();
  }

  function getRawMap() {
    try {
      if (window.GWMapLibre && window.GWMapLibre.raw) return window.GWMapLibre.raw;
      const st = (typeof S !== "undefined" && S) ? S : window.GeoWorkspace?.state;
      if (st?.map?.raw) return st.map.raw;
      if (st?.map && typeof st.map.getCenter === "function") return st.map;
    } catch {}
    return null;
  }

  function getMapViewportInfo() {
    const rawMap = getRawMap();
    const canvas = (rawMap && typeof rawMap.getCanvas === "function") ? rawMap.getCanvas() : (document.querySelector("#map canvas") || document.getElementById("map"));
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    if (!rawMap || typeof rawMap.getCenter !== "function") {
      return rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null;
    }
    const c = rawMap.getCenter();
    let bounds = null;
    try {
      if (typeof rawMap.getBounds === "function") {
        const b = rawMap.getBounds();
        if (b && typeof b.getWest === "function") {
          bounds = [
            [Number(b.getWest().toFixed(6)), Number(b.getSouth().toFixed(6))],
            [Number(b.getEast().toFixed(6)), Number(b.getNorth().toFixed(6))],
          ];
        }
      }
    } catch {}
    return {
      center: [Number(c?.lng?.toFixed?.(6) ?? 0), Number(c?.lat?.toFixed?.(6) ?? 0)],
      lng: Number(c?.lng?.toFixed?.(6) ?? 0),
      lat: Number(c?.lat?.toFixed?.(6) ?? 0),
      zoom: typeof rawMap.getZoom === "function" ? Number(rawMap.getZoom().toFixed(2)) : null,
      bearing: typeof rawMap.getBearing === "function" ? Number(rawMap.getBearing().toFixed(1)) : 0,
      pitch: typeof rawMap.getPitch === "function" ? Number(rawMap.getPitch().toFixed(1)) : 0,
      bounds,
      width: rect ? Math.round(rect.width) : 0,
      height: rect ? Math.round(rect.height) : 0,
    };
  }

  function buildSnapshot() {
    const layers = [], activePaths = [];
    let activeLayerId = null, doc = "map", activeRibbonTab = "", activeTool = "";
    const st = (typeof S !== "undefined" && S) ? S : window.GeoWorkspace?.state;
    try {
      if (st) {
        activeLayerId = st.layer ? st.layer.id || null : null;
        doc = st.doc || (window.GWLayouts?.isActive?.() ? "layout" : "map");
        if (Array.isArray(st.layers)) {
          for (const lyr of st.layers) {
            if (!lyr) continue;
            const sp = lyr.sourcePath || lyr.path || lyr.file || "";
            const selCount = lyr.selectedIds instanceof Set ? lyr.selectedIds.size
              : (Array.isArray(lyr.selectedIds) ? lyr.selectedIds.length : Number(lyr.selectedCount || 0));
            const srcCrs = lyr.sourceCrs;
            const crsText = (srcCrs && typeof srcCrs === "object")
              ? (srcCrs.wkt_name || (srcCrs.authority && srcCrs.code ? `${srcCrs.authority}:${srcCrs.code}` : ""))
              : "";
            const resolvedCount = Number(
              lyr.sourceCount ?? lyr.count ?? lyr.featureCount ?? lyr.loadedCount ??
              (Array.isArray(lyr.features) ? lyr.features.length : 0)
            );
            layers.push({
              id: lyr.id || "",
              name: lyr.name || "",
              type: lyr.type || lyr.kind || lyr.geometryType || lyr.geomType || "",
              visible: lyr.visible !== false,
              editable: Boolean(lyr.editable || window.GWEditor?.entryFor?.(lyr)),
              count: Number.isFinite(resolvedCount) ? resolvedCount : 0,
              selectedCount: selCount,
              crs: crsText || lyr.crs || lyr.srid || "",
              fieldCount: Array.isArray(lyr.fields) ? lyr.fields.length : 0,
              path: sp,
              sourcePath: sp,
              sourceLayer: lyr.sourceLayer || "",
            });
            if (sp) activePaths.push(String(sp));
          }
        }
      }
    } catch {}
    let project = null;
    try {
      const ps = window.GWProject?.session;
      if (ps) {
        const pPath = ps.file_path || ps.path || ps.filePath || ps.dir || "";
        project = {
          projectId: ps.project_id || "",
          name: ps.name || ps.title || "",
          path: pPath,
          encrypted: !!(ps.encrypted || ps.hasPassword || /\.zgis$/i.test(String(pPath))),
          dirty: Boolean(ps.is_dirty ?? ps.dirty),
        };
      }
    } catch {}
    try {
      const activeTabEl = document.querySelector("#ribbon-tabs .active, #ribbon-tabs [aria-selected='true'], .ribbon-tab.active");
      if (activeTabEl) activeRibbonTab = (activeTabEl.getAttribute("data-tab") || activeTabEl.textContent || "").trim();
      activeTool = String(window.GWInteraction?.activeTool || "");
    } catch {}
    const surfaces = listOpenSurfaces();
    const openDialogs = surfaces.filter((s) => !s.isMenu).map((s) => ({ id: s.id, title: s.title, cls: s.cls }));
    const openMenus = surfaces.filter((s) => s.isMenu).map((s) => ({ id: s.id, title: s.title, cls: s.cls }));
    let rightDock = { open: false, title: "" };
    try {
      const rd = document.getElementById("right-dock");
      if (rd && isElVisible(rd)) {
        const rdTitle = rd.querySelector(".rdock-title, .rdock-tab.active, h3, header")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) || "";
        rightDock = { open: true, title: rdTitle };
      }
    } catch {}
    let bottomPanel = { open: false, title: "", countText: "" };
    try {
      const bd = document.getElementById("bottom-dock");
      if (bd && isElVisible(bd)) {
        bottomPanel = {
          open: true,
          title: bd.querySelector("#table-context, .bottom-title, h3")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) || "",
          countText: bd.querySelector("#attribute-count")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) || "",
        };
      }
    } catch {}
    let layout = null;
    try {
      layout = buildLayoutDeepSnapshot();
    } catch {}
    let editor = null;
    try {
      if (window.GWEditor && typeof window.GWEditor.state === "function") {
        editor = window.GWEditor.state();
      } else if (window.GWEditor) {
        editor = { available: true, active: !!document.querySelector(".gw-editor-bar:not([hidden]), #editor-status.active") };
      }
    } catch {}
    return {
      doc,
      theme: document.documentElement.getAttribute("data-gw-theme") || "dark",
      project,
      activeLayerId,
      activeRibbonTab,
      activeTool,
      layerCount: layers.length,
      layers,
      activePaths,
      viewport: getMapViewportInfo(),
      openDialogs,
      openMenus,
      dialogs: openDialogs,
      rightDock,
      bottomPanel,
      layout,
      editor,
    };
  }

  function spotlight(selector, ms) {
    try {
      const el = document.querySelector(selector);
      if (!el) return;
      el.classList.add("gw-ai-spotlight");
      setTimeout(() => el.classList.remove("gw-ai-spotlight"), ms || 650);
    } catch {}
  }

  function isElVisible(el) {
    if (!el || el.hidden) return false;
    if (el.closest("#gw-ai-drawer, #gw-ai-mini")) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  const MENU_SURFACE_SELECTORS = [
    ".gis-context-menu:not([hidden])",
    ".gw-cat-menu:not([hidden])",
    ".gw-cat-submenu:not([hidden])",
    ".gw-compare-context-menu:not([hidden])",
    ".gw-editor-context:not([hidden])",
    ".gw-global-context:not([hidden])",
    ".gw-identify-context-menu:not([hidden])",
    ".gw-ref-menu:not([hidden])",
    ".gw-sel-menu:not([hidden])",
    ".gw-sym-pop-menu:not([hidden])",
    ".gw-v5-context:not([hidden])",
    ".gw-overflow-submenu:not([hidden])",
    ".b3-more-menu:not([hidden])",
    ".b3-table-menu:not([hidden])",
    ".rdock-menu:not([hidden])",
    ".gw-cp-popover:not([hidden])",
    ".gw-editor-date-popover:not([hidden])",
    '[role="menu"]:not([hidden])',
    '[class*="context-menu"]:not([hidden])',
    '[class*="popover"]:not([hidden])',
  ];

  const DIALOG_SURFACE_SELECTORS = [
    ".gw-sym-child-backdrop:not([hidden])",
    ".gw-backdrop:not([hidden])",
    ".gwx-backdrop:not([hidden])",
    ".gw-crs-backdrop:not([hidden])",
    ".gw-layout-backdrop:not([hidden])",
    ".gw-v51-dialog-backdrop:not([hidden])",
    ".gw-prompt-backdrop:not([hidden])",
    ".gw-wait-backdrop:not([hidden])",
    ".zg-path-picker-backdrop:not([hidden])",
    ".gw-dialog:not([hidden])",
    ".gw-prompt-dialog:not([hidden])",
    "#modal-scrim:not([hidden])",
    "#command-scrim:not([hidden])",
    "#zg-file-backstage:not([hidden])",
    "#gw-dev-studio-modal:not([hidden])",
    "body > .gw-modal:not([hidden])",
    '[role="dialog"]:not([hidden])',
    '[class*="backdrop"]:not([hidden])',
  ];

  function listOpenSurfaces() {
    const found = [];
    const seen = new Set();
    const collect = (selectors, isMenu) => {
      for (const sel of selectors) {
        try {
          document.querySelectorAll(sel).forEach((el) => {
            if (!isElVisible(el) || seen.has(el)) return;
            seen.add(el);
            const z = parseInt(window.getComputedStyle(el).zIndex || "0", 10) || 0;
            const heading = el.querySelector("h1, h2, h3, .gw-dialog-title, .gw-fb-title, #modal-title, #zg-bs-heading, header b, header strong");
            const title = (heading?.textContent || el.getAttribute("aria-label") || el.id || (isMenu ? "菜单/浮层" : "窗口")).replace(/\s+/g, " ").trim().slice(0, 80);
            found.push({ el, z, isMenu, title, id: el.id || "", cls: String(el.className || "").slice(0, 80) });
          });
        } catch {}
      }
    };
    collect(DIALOG_SURFACE_SELECTORS, false);
    collect(MENU_SURFACE_SELECTORS, true);
    const filtered = found.filter((item) => {
      if (item.isMenu) return true;
      return !found.some((other) => other !== item && !other.isMenu && item.el.contains(other.el));
    });
    filtered.sort((a, b) => (a.z - b.z) || ((a.isMenu ? 1 : 0) - (b.isMenu ? 1 : 0)));
    return filtered;
  }

  function findActiveSurface(scope) {
    const sc = String(scope || "auto").trim();
    if (sc === "page" || sc === "workspace") return { root: document.body, surfaceType: "page", title: "主工作区" };
    if (sc === "ribbon") return { root: document.querySelector("#ribbon-content")?.parentElement || document.querySelector(".ribbon, #ribbon, header") || document.body, surfaceType: "ribbon", title: "功能区 Ribbon" };
    if (sc === "layers") return { root: document.querySelector("#left-dock, #left-layers, #layer-list, #layer-panel, .gw-layer-panel, aside") || document.body, surfaceType: "layers", title: "图层面板" };
    if (sc === "right_dock") {
      const rd = document.getElementById("right-dock");
      if (rd && isElVisible(rd)) return { root: rd, surfaceType: "right_dock", title: "右侧扩展面板" };
      return { root: null, surfaceType: "none", title: "右侧扩展面板未打开" };
    }
    if (sc === "bottom") {
      const bd = document.getElementById("bottom-dock");
      if (bd && isElVisible(bd)) return { root: bd, surfaceType: "bottom", title: "底部属性表与结果面板" };
      return { root: null, surfaceType: "none", title: "底部面板未打开" };
    }
    if (sc === "layout") {
      const ls = document.getElementById("layout-stage");
      if (ls && isElVisible(ls)) return { root: ls, surfaceType: "layout", title: "制图布局舞台" };
      return { root: null, surfaceType: "none", title: "制图布局未激活" };
    }
    if (sc === "backstage") {
      const bs = document.getElementById("zg-file-backstage");
      if (bs && isElVisible(bs)) return { root: bs, surfaceType: "backstage", title: "文件与项目管理" };
      return { root: null, surfaceType: "none", title: "文件 Backstage 未打开" };
    }
    if (sc === "menu") {
      const menus = listOpenSurfaces().filter((x) => x.isMenu);
      if (menus.length > 0) {
        const top = menus[menus.length - 1];
        return { root: top.el, surfaceType: "menu", title: top.title, openDialogs: menus.map((x) => ({ id: x.id, title: x.title })) };
      }
      return { root: null, surfaceType: "none", title: "", openDialogs: [] };
    }
    if (sc && !["auto", "dialog"].includes(sc)) {
      try {
        const custom = document.querySelector(sc);
        if (custom && isElVisible(custom)) return { root: custom, surfaceType: "custom", title: sc };
      } catch {}
    }
    const open = listOpenSurfaces();
    if (sc === "dialog") {
      const dlgs = open.filter((x) => !x.isMenu);
      if (dlgs.length > 0) {
        const top = dlgs[dlgs.length - 1];
        const st = top.id === "zg-file-backstage" ? "backstage" : "dialog";
        return { root: top.el, surfaceType: st, title: top.title, openDialogs: dlgs.map((x) => ({ id: x.id, title: x.title })) };
      }
      return { root: null, surfaceType: "none", title: "", openDialogs: [] };
    }
    if (open.length > 0) {
      const top = open[open.length - 1];
      const st = top.isMenu ? "menu" : (top.id === "zg-file-backstage" ? "backstage" : "dialog");
      return { root: top.el, surfaceType: st, title: top.title, openDialogs: open.map((x) => ({ id: x.id, title: x.title, isMenu: x.isMenu })) };
    }
    return { root: document.getElementById("app-shell") || document.body, surfaceType: "page", title: "主工作区", openDialogs: [] };
  }

  function getControlLabel(el) {
    if (el.id) {
      const lbl = document.querySelector('label[for="' + el.id.replace(/"/g, "") + '"]');
      if (lbl && lbl.textContent) return lbl.textContent.replace(/\s+/g, " ").trim().slice(0, 80);
    }
    const wrapLabel = el.closest("label");
    if (wrapLabel) {
      const clone = wrapLabel.cloneNode(true);
      clone.querySelectorAll("input,select,textarea,button").forEach((n) => n.remove());
      const t = (clone.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t.slice(0, 80);
    }
    const prev = el.previousElementSibling;
    if (prev && ["LABEL", "SPAN", "DIV", "B", "STRONG", "P"].includes(prev.tagName) && !prev.querySelector("input,button")) {
      const t = (prev.textContent || "").replace(/\s+/g, " ").trim();
      if (t && t.length <= 40) return t;
    }
    const parent = el.parentElement;
    if (parent) {
      const lblEl = parent.querySelector(":scope > label, :scope > .zg-bs-label, :scope > .gw-field-label, :scope > span");
      if (lblEl && lblEl !== el && !lblEl.contains(el)) {
        const t = (lblEl.textContent || "").replace(/\s+/g, " ").trim();
        if (t && t.length <= 40) return t;
      }
    }
    return (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }

  function detectRegion(el, rootRect) {
    if (el.closest(".zg-bs-sidebar, .gw-fb-nav, .gw-tree, .gw-pp-nav, #left-dock, aside")) return "left";
    if (el.closest(".gw-fb-list, .gw-explorer-list, .gw-pp-list, .zg-bs-content, #right-dock")) return "right";
    if (el.closest(".gw-fb-foot, .modal-foot, .gw-dialog-foot, .zg-bs-form-actions, #bottom-dock, footer")) return "footer";
    if (el.closest(".gw-fb-head, .modal-head, .gw-dialog-head, #ribbon-tabs, #ribbon-content, header")) return "header";
    if (rootRect && rootRect.width > 300) {
      const r = el.getBoundingClientRect();
      if (r.left - rootRect.left < rootRect.width * 0.28) return "left";
    }
    return "body";
  }

  const INSPECT_CONTROL_SELECTOR = [
    "button", "a[href]", "input", "textarea", "select",
    '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[role="treeitem"]', '[role="option"]', '[role="checkbox"]', '[role="switch"]',
    ".gw-tree-node", ".gw-explorer-row", ".gw-crumb",
    ".gw-cat-menu-item", ".b3-menu-option", ".rdock-menu-btn", ".gis-context-item", ".gw-menu-item",
    "[data-command]", "[data-bs-page]", "[data-bs-action]", "[data-tab]", "[data-action]",
    "[data-layer-id]", "[data-el-id]", "[data-page-id]",
    "#layer-list li", "#layer-list .layer-item", ".gw-layer-row",
    ".gw-layout-page-elements > *",
  ].join(",");

  function inspectSurface(scope, query) {
    const info = findActiveSurface(scope);
    if (!info.root) {
      return { ok: true, modalOpen: false, surfaceType: "none", title: info.title || "", openDialogs: [], controls: [] };
    }
    const root = info.root;
    const rootRect = root.getBoundingClientRect();
    const q = String(query || "").trim().toLowerCase();
    document.querySelectorAll("[data-gw-ai-ref]").forEach((n) => n.removeAttribute("data-gw-ai-ref"));
    const controls = [];
    let idx = 0;
    const seen = new Set();
    const addControl = (el) => {
      if (seen.has(el) || !isElVisible(el)) return;
      seen.add(el);
      const tag = el.tagName.toLowerCase();
      const itype = tag === "input" ? (el.type || "text").toLowerCase() : "";
      const text = (tag === "input" || tag === "textarea" || tag === "select")
        ? ""
        : (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 100);
      const label = getControlLabel(el);
      const path = el.dataset?.file || el.dataset?.path || (/^[a-z]:[\\/]/i.test(el.title || "") ? el.title : "");
      const cmd = el.getAttribute("data-command") || el.getAttribute("data-bs-page") || el.getAttribute("data-bs-action") || el.getAttribute("data-tab") || el.getAttribute("data-action") || "";
      const layerId = el.getAttribute("data-layer-id") || "";
      const elId = el.getAttribute("data-el-id") || "";
      if (q) {
        const hay = (text + " " + label + " " + path + " " + cmd + " " + layerId + " " + elId + " " + (el.id || "") + " " + (el.placeholder || "")).toLowerCase();
        if (!hay.includes(q)) return;
      }
      idx += 1;
      const ref = "r" + idx;
      el.setAttribute("data-gw-ai-ref", ref);
      let kind = tag;
      if (el.classList.contains("gw-tree-node")) kind = "tree";
      else if (el.classList.contains("gw-explorer-row")) kind = "row";
      else if (el.classList.contains("gw-crumb")) kind = "crumb";
      else if (layerId || el.classList.contains("gw-layer-row")) kind = "layer";
      else if (elId) kind = "layout-element";
      else if (el.getAttribute("role") === "menuitem" || el.classList.contains("gw-cat-menu-item") || el.classList.contains("b3-menu-option")) kind = "menuitem";
      else if (tag === "input") kind = (itype === "checkbox" || itype === "radio") ? itype : "input";
      const item = {
        ref,
        kind,
        region: detectRegion(el, rootRect),
      };
      if (text) item.text = text;
      if (label && label !== text) item.label = label;
      if (el.placeholder && el.placeholder !== label) item.placeholder = el.placeholder;
      if (el.id) item.id = el.id;
      if (cmd) item.command = cmd;
      if (layerId) item.layerId = layerId;
      if (elId) item.elementId = elId;
      if (path) item.path = path;
      if (el.dataset?.folder != null) item.folder = el.dataset.folder === "true";
      if (tag === "input" || tag === "textarea") {
        if (itype === "checkbox" || itype === "radio") item.checked = !!el.checked;
        else item.value = itype === "password" ? (el.value ? "••••••" : "") : String(el.value || "").slice(0, 160);
      } else if (tag === "select") {
        item.value = el.value;
        item.options = Array.from(el.options || []).slice(0, 20).map((o) => ({ value: o.value, text: (o.textContent || "").trim() }));
      }
      if (el.disabled || el.getAttribute("aria-disabled") === "true") item.disabled = true;
      if (el.classList.contains("selected") || el.classList.contains("active") || el.getAttribute("aria-pressed") === "true" || el.getAttribute("aria-selected") === "true") item.selected = true;
      controls.push(item);
    };
    root.querySelectorAll(INSPECT_CONTROL_SELECTOR).forEach(addControl);
    if (info.surfaceType === "bottom" || root.id === "bottom-dock") {
      let rowAdded = 0;
      root.querySelectorAll("tbody tr").forEach((tr) => {
        if (rowAdded >= 40) return;
        if (!isElVisible(tr)) return;
        addControl(tr);
        rowAdded += 1;
      });
    }
    const statusMsg = root.querySelector('[role="status"], .zg-bs-message, .gw-fb-status, .gw-dialog-error')?.textContent?.replace(/\s+/g, " ").trim().slice(0, 200) || "";
    const curPathEl = root.querySelector("#gw-breadcrumb, .gw-fb-path, input.gw-path-input");
    const currentPath = curPathEl ? (curPathEl.value || curPathEl.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240) : "";
    return {
      ok: true,
      modalOpen: info.surfaceType === "dialog" || info.surfaceType === "backstage" || info.surfaceType === "menu",
      surfaceType: info.surfaceType,
      title: info.title,
      currentPath,
      statusMessage: statusMsg,
      openDialogs: info.openDialogs || [],
      totalControls: controls.length,
      controls: controls.slice(0, 180),
    };
  }

  function resolveUiTarget(root, payload) {
    const ref = String(payload.ref || "").trim();
    if (ref) {
      const byRef = document.querySelector('[data-gw-ai-ref="' + ref.replace(/"/g, "") + '"]');
      if (byRef) return byRef;
    }
    const sel = String(payload.selector || "").trim();
    if (sel) {
      try {
        const bySel = (root || document).querySelector(sel) || document.querySelector(sel);
        if (bySel) return bySel;
      } catch {}
    }
    const wantText = String(payload.text || payload.label || "").trim().toLowerCase();
    if (wantText && root) {
      const candidates = Array.from(root.querySelectorAll(INSPECT_CONTROL_SELECTOR + ", tbody tr")).filter(isElVisible);
      for (const exact of [true, false]) {
        for (const el of candidates) {
          const texts = [
            (el.textContent || "").replace(/\s+/g, " ").trim(),
            getControlLabel(el),
            el.dataset?.file || "",
            el.getAttribute("data-layer-id") || "",
            el.getAttribute("data-el-id") || "",
            el.title || "",
            el.placeholder || "",
          ].map((s) => s.toLowerCase()).filter(Boolean);
          if (texts.some((t) => exact ? t === wantText : t.includes(wantText))) return el;
        }
      }
    }
    return null;
  }

  function setNativeInputValue(el, val) {
    const strVal = String(val ?? "");
    const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, strVal);
    else el.value = strVal;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function highlightEl(el, delayMs) {
    if (!el || delayMs <= 0) return;
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      el.classList.add("gw-ai-spotlight");
      setTimeout(() => el.classList.remove("gw-ai-spotlight"), 700);
    } catch {}
  }

  function dispatchPointerAndMouse(el, type, opts) {
    const base = Object.assign({ bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: "mouse", isPrimary: true }, opts || {});
    try {
      if (type.startsWith("pointer") && typeof window.PointerEvent === "function") {
        el.dispatchEvent(new PointerEvent(type, base));
      } else {
        el.dispatchEvent(new MouseEvent(type, base));
      }
    } catch {
      el.dispatchEvent(new MouseEvent(type.replace(/^pointer/, "mouse"), base));
    }
  }

  async function performDragGesture(el, x0, y0, x1, y1, steps, mods) {
    const n = Math.max(2, Math.min(40, Number(steps) || 8));
    const m = Object.assign({ ctrlKey: false, shiftKey: false, altKey: false, button: 0, buttons: 1 }, mods || {});
    dispatchPointerAndMouse(el, "pointerdown", Object.assign({}, m, { clientX: x0, clientY: y0 }));
    dispatchPointerAndMouse(el, "mousedown", Object.assign({}, m, { clientX: x0, clientY: y0 }));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const cx = x0 + (x1 - x0) * t;
      const cy = y0 + (y1 - y0) * t;
      dispatchPointerAndMouse(el, "pointermove", Object.assign({}, m, { clientX: cx, clientY: cy }));
      dispatchPointerAndMouse(el, "mousemove", Object.assign({}, m, { clientX: cx, clientY: cy }));
      await new Promise((r) => setTimeout(r, 18));
    }
    const upOpts = Object.assign({}, m, { buttons: 0, clientX: x1, clientY: y1 });
    dispatchPointerAndMouse(el, "pointerup", upOpts);
    dispatchPointerAndMouse(el, "mouseup", upOpts);
  }

  function resolveCanvasTarget(target) {
    if (target === "layout") {
      const el = document.querySelector("#layout-stage .gw-layout-page") || document.querySelector("#layout-stage .gw-layout-viewport") || document.getElementById("layout-stage");
      return { el: (el && isElVisible(el)) ? el : null, rawMap: null };
    }
    const rawMap = getRawMap();
    const el = (rawMap && typeof rawMap.getCanvas === "function") ? rawMap.getCanvas() : (document.querySelector("#map canvas") || document.getElementById("map") || document.getElementById("map-stage"));
    return { el: (el && isElVisible(el)) ? el : null, rawMap };
  }

  function resolveCanvasClientPoint(canvasEl, rawMap, pt) {
    const rect = canvasEl.getBoundingClientRect();
    const p = pt && typeof pt === "object" ? pt : {};
    if (Array.isArray(p.lngLat) && p.lngLat.length >= 2 && rawMap && typeof rawMap.project === "function") {
      const px = rawMap.project([Number(p.lngLat[0]), Number(p.lngLat[1])]);
      return { clientX: rect.left + px.x, clientY: rect.top + px.y, relX: px.x, relY: px.y };
    }
    if (Array.isArray(p.norm) && p.norm.length >= 2) {
      const rx = Number(p.norm[0]) * rect.width;
      const ry = Number(p.norm[1]) * rect.height;
      return { clientX: rect.left + rx, clientY: rect.top + ry, relX: rx, relY: ry };
    }
    if (p.x != null && p.y != null) {
      const rx = Number(p.x);
      const ry = Number(p.y);
      return { clientX: rect.left + rx, clientY: rect.top + ry, relX: rx, relY: ry };
    }
    const rx = rect.width / 2;
    const ry = rect.height / 2;
    return { clientX: rect.left + rx, clientY: rect.top + ry, relX: rx, relY: ry };
  }

  function buildLayoutDeepSnapshot() {
    if (!window.GWLayouts) return null;
    const active = !!(typeof window.GWLayouts.isActive === "function" && window.GWLayouts.isActive());
    const activeLay = typeof window.GWLayouts.getActiveLayout === "function" ? window.GWLayouts.getActiveLayout() : null;
    const allLays = typeof window.GWLayouts.getLayouts === "function" ? (window.GWLayouts.getLayouts() || []) : [];
    const activePage = activeLay?.pages?.find((p) => p.id === activeLay.activePageId) || activeLay?.pages?.[0] || null;
    const pageEls = (activeLay?.elements || []).filter((e) => !activePage || !e.page_id || e.page_id === activePage.id);
    const elements = pageEls.map((e) => ({
      id: e.id,
      type: e.type,
      name: e.name || "",
      x_mm: Number(e.geometry?.x_mm ?? 0),
      y_mm: Number(e.geometry?.y_mm ?? 0),
      width_mm: Number(e.geometry?.width_mm ?? 0),
      height_mm: Number(e.geometry?.height_mm ?? 0),
      z_index: Number(e.state?.z_index ?? 0),
      visible: e.state?.visible !== false,
      locked: Boolean(e.state?.locked),
      text: e.type === "text" ? String(e.props?.content || "").slice(0, 60) : undefined,
    }));
    const auditWarnings = [];
    if (activePage) {
      const pw = Number(activePage.width_mm || 0);
      const ph = Number(activePage.height_mm || 0);
      for (const item of elements) {
        if (!item.visible) continue;
        if (item.x_mm < -0.5 || item.y_mm < -0.5 || (item.x_mm + item.width_mm) > pw + 0.5 || (item.y_mm + item.height_mm) > ph + 0.5) {
          auditWarnings.push({
            kind: "out_of_bounds",
            elementId: item.id,
            name: item.name,
            detail: `元素超出纸张边界 (${pw}×${ph}mm): [${item.x_mm}, ${item.y_mm}, ${(item.x_mm + item.width_mm).toFixed(1)}, ${(item.y_mm + item.height_mm).toFixed(1)}]`,
          });
        }
      }
      const texts = elements.filter((x) => x.visible && x.type === "text");
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i], b = texts[j];
          const overlapX = Math.min(a.x_mm + a.width_mm, b.x_mm + b.width_mm) - Math.max(a.x_mm, b.x_mm);
          const overlapY = Math.min(a.y_mm + a.height_mm, b.y_mm + b.height_mm) - Math.max(a.y_mm, b.y_mm);
          if (overlapX > 1 && overlapY > 1) {
            auditWarnings.push({
              kind: "text_overlap",
              elementIds: [a.id, b.id],
              detail: `文本「${a.name}」与「${b.name}」边界重叠 (${overlapX.toFixed(1)}×${overlapY.toFixed(1)}mm)`,
            });
          }
        }
      }
    }
    const stageEl = document.getElementById("layout-stage");
    const stageRect = stageEl ? stageEl.getBoundingClientRect() : null;
    return {
      active,
      layoutCount: allLays.length,
      activeLayoutId: activeLay?.id || window.GWLayouts.getActiveLayoutId?.() || null,
      activeLayoutName: activeLay?.name || "",
      pageCount: Array.isArray(activeLay?.pages) ? activeLay.pages.length : 0,
      tool: typeof window.GWLayouts.getTool === "function" ? window.GWLayouts.getTool() : "",
      zoom: activeLay?.view?.zoom ?? null,
      selectedIds: Array.isArray(activeLay?.selectedIds) ? [...activeLay.selectedIds] : [],
      stageRect: stageRect ? { width: Math.round(stageRect.width), height: Math.round(stageRect.height) } : null,
      page: activePage ? {
        id: activePage.id,
        name: activePage.name,
        paper: activePage.paper,
        orientation: activePage.orientation,
        width_mm: activePage.width_mm,
        height_mm: activePage.height_mm,
        margin_mm: activePage.margin_mm,
      } : null,
      elementCount: elements.length,
      elements,
      auditWarnings,
    };
  }

  async function executeCanvasAction(payload, delayMs) {
    const act = String(payload.action || "get_viewport").trim();
    const target = String(payload.target || "map").trim();
    const { el, rawMap } = resolveCanvasTarget(target);
    if (act === "get_viewport") {
      const info = { ok: true, target, viewport: target === "layout" ? null : getMapViewportInfo() };
      const layoutSnap = buildLayoutDeepSnapshot();
      if (layoutSnap) {
        info.layout = layoutSnap;
        if (target === "layout") {
          info.viewport = {
            width: layoutSnap.stageRect?.width || 0,
            height: layoutSnap.stageRect?.height || 0,
            zoom: layoutSnap.zoom,
          };
        }
      }
      return info;
    }
    if (act === "fly_to" || act === "set_view") {
      if (!rawMap) return { ok: false, error: "地图画布实例当前未就绪" };
      const opts = {};
      if (Array.isArray(payload.center) && payload.center.length >= 2) opts.center = [Number(payload.center[0]), Number(payload.center[1])];
      if (payload.zoom != null) opts.zoom = Number(payload.zoom);
      if (payload.bearing != null) opts.bearing = Number(payload.bearing);
      if (payload.pitch != null) opts.pitch = Number(payload.pitch);
      if (act === "fly_to" && typeof rawMap.flyTo === "function") {
        rawMap.flyTo(Object.assign({ duration: delayMs > 0 ? 320 : 0 }, opts));
      } else if (typeof rawMap.jumpTo === "function") {
        rawMap.jumpTo(opts);
      } else {
        return { ok: false, error: "当前地图实例不支持视图跳转" };
      }
      await new Promise((r) => setTimeout(r, 380));
      return { ok: true, action: act, target, viewport: getMapViewportInfo() };
    }
    if (act === "fit_bounds") {
      if (!rawMap || typeof rawMap.fitBounds !== "function") return { ok: false, error: "地图画布实例不支持 fitBounds" };
      if (!Array.isArray(payload.bounds) || payload.bounds.length < 2) return { ok: false, error: "缺少合法 bounds [[w,s],[e,n]]" };
      rawMap.fitBounds(payload.bounds, { padding: 40, duration: delayMs > 0 ? 280 : 0 });
      await new Promise((r) => setTimeout(r, 380));
      return { ok: true, action: act, target, viewport: getMapViewportInfo() };
    }
    if (!el) return { ok: false, error: "目标画布当前不可见: " + target };
    const mods = { ctrlKey: !!payload.ctrlKey, shiftKey: !!payload.shiftKey, altKey: !!payload.altKey };
    if (act === "click" || act === "dblclick" || act === "right_click") {
      const pt = resolveCanvasClientPoint(el, rawMap, payload);
      const btn = act === "right_click" ? 2 : 0;
      const btns = act === "right_click" ? 2 : 1;
      dispatchPointerAndMouse(el, "pointerdown", Object.assign({}, mods, { button: btn, buttons: btns, clientX: pt.clientX, clientY: pt.clientY }));
      dispatchPointerAndMouse(el, "mousedown", Object.assign({}, mods, { button: btn, buttons: btns, clientX: pt.clientX, clientY: pt.clientY }));
      dispatchPointerAndMouse(el, "pointerup", Object.assign({}, mods, { button: btn, buttons: 0, clientX: pt.clientX, clientY: pt.clientY }));
      dispatchPointerAndMouse(el, "mouseup", Object.assign({}, mods, { button: btn, buttons: 0, clientX: pt.clientX, clientY: pt.clientY }));
      if (act === "right_click") {
        dispatchPointerAndMouse(el, "contextmenu", Object.assign({}, mods, { button: 2, buttons: 2, clientX: pt.clientX, clientY: pt.clientY }));
      } else if (act === "dblclick") {
        dispatchPointerAndMouse(el, "click", Object.assign({}, mods, { detail: 1, clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "dblclick", Object.assign({}, mods, { detail: 2, clientX: pt.clientX, clientY: pt.clientY }));
      } else {
        dispatchPointerAndMouse(el, "click", Object.assign({}, mods, { detail: 1, clientX: pt.clientX, clientY: pt.clientY }));
      }
      await new Promise((r) => setTimeout(r, 180));
      let lngLat = null;
      try {
        if (rawMap && typeof rawMap.unproject === "function") {
          const ll = rawMap.unproject([pt.relX, pt.relY]);
          lngLat = [Number(ll.lng.toFixed(6)), Number(ll.lat.toFixed(6))];
        }
      } catch {}
      const out = { ok: true, action: act, target, point: { x: Math.round(pt.relX), y: Math.round(pt.relY) }, lngLat };
      if (act === "right_click") {
        const menuRes = inspectSurface("menu", "");
        if (menuRes.surfaceType === "menu") out.openedMenu = menuRes;
      }
      return out;
    }
    if (act === "drag") {
      const p0 = resolveCanvasClientPoint(el, rawMap, payload.from || payload);
      const p1 = resolveCanvasClientPoint(el, rawMap, payload.to || { x: p0.relX + Number(payload.dx || 120), y: p0.relY + Number(payload.dy || 80) });
      await performDragGesture(el, p0.clientX, p0.clientY, p1.clientX, p1.clientY, payload.steps || 10, mods);
      await new Promise((r) => setTimeout(r, 180));
      return {
        ok: true, action: act, target,
        from: { x: Math.round(p0.relX), y: Math.round(p0.relY) },
        to: { x: Math.round(p1.relX), y: Math.round(p1.relY) },
        viewport: target === "map" ? getMapViewportInfo() : null,
      };
    }
    if (act === "draw_path") {
      const pts = Array.isArray(payload.points) ? payload.points : [];
      if (pts.length < 2) return { ok: false, error: "draw_path 至少需要 2 个点" };
      const resolved = [];
      for (let i = 0; i < pts.length; i++) {
        const pt = resolveCanvasClientPoint(el, rawMap, pts[i]);
        resolved.push({ x: Math.round(pt.relX), y: Math.round(pt.relY) });
        dispatchPointerAndMouse(el, "pointermove", Object.assign({}, mods, { clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "mousemove", Object.assign({}, mods, { clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "pointerdown", Object.assign({}, mods, { button: 0, buttons: 1, clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "mousedown", Object.assign({}, mods, { button: 0, buttons: 1, clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "pointerup", Object.assign({}, mods, { button: 0, buttons: 0, clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "mouseup", Object.assign({}, mods, { button: 0, buttons: 0, clientX: pt.clientX, clientY: pt.clientY }));
        dispatchPointerAndMouse(el, "click", Object.assign({}, mods, { detail: 1, clientX: pt.clientX, clientY: pt.clientY }));
        await new Promise((r) => setTimeout(r, 90));
      }
      const fin = String(payload.finish || "dblclick");
      if (fin === "dblclick") {
        const last = resolveCanvasClientPoint(el, rawMap, pts[pts.length - 1]);
        dispatchPointerAndMouse(el, "dblclick", Object.assign({}, mods, { detail: 2, clientX: last.clientX, clientY: last.clientY }));
      } else if (fin === "enter") {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      }
      await new Promise((r) => setTimeout(r, 180));
      return { ok: true, action: act, target, pointCount: resolved.length, points: resolved, finish: fin };
    }
    if (act === "wheel") {
      const pt = resolveCanvasClientPoint(el, rawMap, payload);
      const dy = Number(payload.deltaY ?? -120);
      el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: pt.clientX, clientY: pt.clientY, deltaY: dy }));
      await new Promise((r) => setTimeout(r, 220));
      return { ok: true, action: act, target, deltaY: dy, viewport: target === "map" ? getMapViewportInfo() : null };
    }
    return { ok: false, error: "不支持的 canvas_action: " + act };
  }

  async function executeBridgeJob(job) {
    const pacing = job.pacing || (ui.state && ui.state.pacing) || "demo";
    const delayMs = pacing === "demo" ? 400 : 0;
    const action = String(job.action || job.command || "");
    const payload = job.payload && typeof job.payload === "object" ? job.payload : (job.params || {});
    if (delayMs > 0 && action !== "list_commands" && !(action === "dialog_action" && payload.action === "inspect") && !(action === "canvas_action" && payload.action === "get_viewport")) {
      spotlight("#map-stage", 550);
    }
    try {
      if (action === "canvas_action") {
        return await executeCanvasAction(payload, delayMs);
      }
      if (action === "run_command") {
        const commandId = String(payload.commandId || "").trim();
        const params = payload.params && typeof payload.params === "object" ? payload.params : {};
        if (!commandId) return { ok: false, error: "缺少 commandId" };
        const bsMap = {
          file: "recent", backstage: "recent", "backstage:recent": "recent",
          newproject: "new", "backstage:new": "new",
          openproject: "open", "backstage:open": "open",
          projectoptions: "options", "backstage:options": "options",
        };
        if (bsMap[commandId.toLowerCase()]) {
          if (window.GWBackstage && typeof window.GWBackstage.open === "function") {
            window.GWBackstage.open(bsMap[commandId.toLowerCase()]);
            await new Promise((r) => setTimeout(r, 150));
            return { ok: true, commandId, invokedBy: "GWBackstage", page: bsMap[commandId.toLowerCase()] };
          }
        }
        if (commandId.toLowerCase() === "backstage:close_panel" && window.GWBackstage?.close) {
          window.GWBackstage.close();
          return { ok: true, commandId, invokedBy: "GWBackstage" };
        }
        const projOps = {
          saveproject: () => window.GWProject?.save?.(),
          saveasproject: () => window.GWProject?.saveAs?.(),
          closeproject: () => window.GWProject?.close?.(),
        };
        const projKey = commandId.toLowerCase();
        if (projOps[projKey] && window.GWProject) {
          const pr = await projOps[projKey]();
          if (pr && pr.ok === false) {
            return { ok: false, commandId, invokedBy: "GWProject", code: pr.code || "", error: pr.message || pr.code || "工程操作未完成" };
          }
          return { ok: true, commandId, invokedBy: "GWProject", result: pr || { ok: true } };
        }
        if (commandId.startsWith("tab:")) {
          const tabName = commandId.slice(4).trim();
          const tabBtn = Array.from(document.querySelectorAll("[data-tab], .ribbon-tab, .tab-btn")).find((b) => (b.getAttribute("data-tab") || b.textContent || "").trim() === tabName);
          if (tabBtn) {
            highlightEl(tabBtn, delayMs);
            tabBtn.click();
            await new Promise((r) => setTimeout(r, 150));
            return { ok: true, commandId, invokedBy: "RibbonTab" };
          }
          return { ok: false, error: "未找到功能区标签: " + tabName };
        }
        if (commandId === "zoom_to_layer") {
          const target = String(params.layerId || params.layerName || "").trim();
          const found = typeof S !== "undefined" && Array.isArray(S?.layers) ? S.layers.find((l) => l && (l.id === target || l.name === target)) : null;
          if (!found) return { ok: false, error: "未找到目标图层: " + target };
          if (typeof window.zoomToLayer === "function") window.zoomToLayer(found);
          notify("AI 已缩放至图层：" + found.name);
          return { ok: true, layerId: found.id, layerName: found.name };
        }
        if (commandId === "toggle_layer_visibility") {
          const target = String(params.layerId || params.layerName || "").trim();
          const found = typeof S !== "undefined" && Array.isArray(S?.layers) ? S.layers.find((l) => l && (l.id === target || l.name === target)) : null;
          if (!found) return { ok: false, error: "未找到目标图层: " + target };
          const nextVis = typeof params.visible === "boolean" ? params.visible : !(found.visible !== false);
          found.visible = nextVis;
          if (typeof window.renderLayers === "function") window.renderLayers();
          notify("AI 已" + (nextVis ? "显示" : "隐藏") + "图层：" + found.name);
          return { ok: true, layerId: found.id, visible: nextVis };
        }
        if (delayMs > 0) spotlight('[data-command="' + commandId.replace(/"/g, "") + '"]', 700);
        if (window.GWUI && typeof window.GWUI.invoke === "function") {
          const invoked = await window.GWUI.invoke(commandId, params);
          if (invoked && invoked.ok === false) {
            return { ok: false, commandId, invokedBy: "GWUI", error: invoked.error || "命令未完成" };
          }
          return { ok: true, commandId, invokedBy: "GWUI", result: invoked && typeof invoked === "object" ? invoked : undefined };
        }
        if (typeof window.command === "function") {
          await window.command(commandId);
          return { ok: true, commandId, invokedBy: "command" };
        }
        const domBtn = document.querySelector('[data-command="' + commandId.replace(/"/g, "") + '"]');
        if (domBtn) {
          highlightEl(domBtn, delayMs);
          domBtn.click();
          return { ok: true, commandId, invokedBy: "DOM" };
        }
        return { ok: false, error: "未找到命令执行器: " + commandId };
      }
      if (action === "add_local_data") {
        const fp = String(payload.path || "").trim();
        if (!fp) return { ok: false, error: "缺少本地数据路径" };
        if (typeof window.loadLocalDataPath === "function") {
          await window.loadLocalDataPath(fp);
          return { ok: true, path: fp };
        }
        if (window.GWSystem && typeof window.GWSystem.loadFile === "function") {
          try {
            const reqLayer = String(payload.layer || "").trim() || null;
            if (!reqLayer && /\.(gdb|gpkg)$/i.test(fp) && typeof window.GWSystem.api === "function") {
              const cat = await window.GWSystem.api("/api/gis-v2/layers?path=" + encodeURIComponent(fp));
              const spatial = (cat?.layers || []).filter((l) => l && l.kind !== "table" && l.name);
              if (spatial.length > 1 && typeof window.GWSystem.loadFiles === "function") {
                await window.GWSystem.loadFiles(spatial.map((l) => ({ path: fp, layer: l.name })));
                return { ok: true, path: fp, layers: spatial.map((l) => l.name) };
              }
              if (spatial.length === 1) {
                const loaded = await window.GWSystem.loadFile(fp, spatial[0].name);
                return { ok: true, path: fp, layer: loaded?.layer?.name || spatial[0].name };
              }
            }
            const loaded = await window.GWSystem.loadFile(fp, reqLayer);
            return { ok: true, path: fp, layer: loaded?.layer?.name || reqLayer || "" };
          } catch (err) {
            return { ok: false, error: err?.message || String(err) || "加载本地数据失败" };
          }
        }
        const r = { ok: false, data: { error: "本地数据加载接口尚未就绪" } };
        return r.ok ? { ok: true, path: fp, data: r.data } : { ok: false, error: r.data?.error || "加载数据失败" };
      }
      if (action === "list_commands") {
        const q = String(payload.query || "").trim().toLowerCase();
        const seen = new Map();
        const addCmd = (id, label, source) => {
          const cid = String(id || "").trim();
          if (!cid || seen.has(cid)) return;
          const lbl = String(label || cid).replace(/\s+/g, " ").trim().slice(0, 60);
          if (q && !cid.toLowerCase().includes(q) && !lbl.toLowerCase().includes(q)) return;
          seen.set(cid, { id: cid, label: lbl, source });
        };
        addCmd("newproject", "文件 → 新建项目（含名称、路径与工程密码）", "backstage");
        addCmd("openproject", "文件 → 打开项目", "backstage");
        addCmd("projectoptions", "文件 → 项目选项", "backstage");
        addCmd("file", "文件与项目管理 Backstage", "backstage");
        addCmd("zoom_to_layer", "缩放至指定图层", "mcp-builtin");
        addCmd("toggle_layer_visibility", "切换图层可见性", "mcp-builtin");
        document.querySelectorAll("[data-tab]").forEach((t) => {
          const tn = t.getAttribute("data-tab") || (t.textContent || "").trim();
          if (tn) addCmd("tab:" + tn, "切换功能区标签：" + tn, "ribbon-tab");
        });
        if (window.GWUI && typeof window.GWUI.listCommands === "function") {
          try {
            for (const c of (window.GWUI.listCommands() || [])) {
              if (typeof c === "string") addCmd(c, c, "gwui");
              else if (c && c.id) addCmd(c.id, c.label || c.title || c.id, c.source || "gwui");
            }
          } catch {}
        }
        if (window.GWExtensions && typeof window.GWExtensions.listCommands === "function") {
          try {
            for (const c of (window.GWExtensions.listCommands() || [])) {
              if (typeof c === "string") addCmd(c, c, "extension");
              else if (c && c.id) addCmd(c.id, c.title || c.label || c.id, "extension");
            }
          } catch {}
        }
        document.querySelectorAll("[data-command]").forEach((el) => {
          const cid = el.getAttribute("data-command");
          const lbl = el.getAttribute("title") || el.getAttribute("aria-label") || el.textContent || cid;
          addCmd(cid, lbl, "ribbon");
        });
        const items = Array.from(seen.values());
        return { ok: true, count: items.length, commands: items.slice(0, 200) };
      }
      function buildQuickDelta() {
        const dialogs = Array.from(document.querySelectorAll(".gw-modal:not([hidden]), .gw-dialog:not([hidden]), #modal-backdrop:not([hidden]), #gw-dev-studio-modal:not([hidden]), .gw-slot-dialog-backdrop")).filter(isElVisible);
        const activeTabEl = document.querySelector(".ribbon-tab.active, .gw-ribbon-tab.active, [data-ribbon-tab].active");
        const toastEl = document.querySelector(".gw-toast, #toast-msg, .toast");
        return {
          openDialogCount: dialogs.length,
          activeRibbonTab: activeTabEl ? (activeTabEl.textContent || "").trim() : "",
          layerCount: (window.GWSystem && Array.isArray(window.GWSystem.layers)) ? window.GWSystem.layers.length : null,
          toastText: toastEl && isElVisible(toastEl) ? (toastEl.textContent || "").trim().slice(0, 120) : "",
        };
      }
      function waitForCondition(stepPayload) {
        const timeoutMs = Math.min(15000, Math.max(100, Number(stepPayload.timeoutMs || stepPayload.timeout || 5000)));
        const wantState = String(stepPayload.state || "visible").trim().toLowerCase();
        const scope = String(stepPayload.scope || "page").trim();
        const sel = String(stepPayload.selector || "").trim();
        const txt = String(stepPayload.text || "").trim();
        const t0 = performance.now();
        const readTargetEl = () => {
          const root = (findActiveSurface(scope).root) || document.body;
          let el = null;
          if (sel) {
            try { el = root.querySelector(sel) || document.querySelector(sel); } catch (_) { el = null; }
          } else if (txt) {
            const cands = Array.from(root.querySelectorAll("button, a, [role=button], .gw-modal-title, h2, h3, label, span, div"));
            el = cands.find((n) => isElVisible(n) && (n.textContent || "").includes(txt)) || null;
          }
          return el;
        };
        let baselineText = typeof stepPayload.previousText === "string" ? stepPayload.previousText : null;
        if (wantState === "text_changed" && baselineText === null) {
          const initEl = readTargetEl();
          baselineText = initEl ? String(initEl.textContent || "").trim() : "";
        }
        const check = () => {
          if (wantState === "not_busy") {
            if (document.body.classList.contains("gw-is-busy")) return false;
            const waitEl = document.querySelector(".gw-wait-backdrop:not([hidden])");
            return !waitEl || !isElVisible(waitEl);
          }
          const el = readTargetEl();
          if (wantState === "hidden" || wantState === "gone") {
            return !el || !isElVisible(el);
          }
          if (wantState === "enabled") {
            return !!(el && isElVisible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true");
          }
          if (wantState === "text_changed") {
            if (!el || !isElVisible(el)) return false;
            const cur = String(el.textContent || "").trim();
            if (cur === String(baselineText || "").trim()) return false;
            return !txt || cur.includes(txt);
          }
          if (wantState === "text_contains") {
            return !!(el && isElVisible(el) && (!txt || (el.textContent || "").includes(txt)));
          }
          return !!(el && isElVisible(el));
        };
        if (check()) return Promise.resolve({ ok: true, action: "wait_for", state: wantState, elapsedMs: Math.round(performance.now() - t0) });
        return new Promise((resolve) => {
          let done = false;
          let obs = null;
          let iv = null;
          let timer = null;
          const finish = (ok) => {
            if (done) return;
            done = true;
            if (obs) try { obs.disconnect(); } catch (_) {}
            if (iv) clearInterval(iv);
            if (timer) clearTimeout(timer);
            resolve(ok
              ? { ok: true, action: "wait_for", state: wantState, elapsedMs: Math.round(performance.now() - t0) }
              : { ok: false, action: "wait_for", state: wantState, elapsedMs: Math.round(performance.now() - t0), error: `等待条件超时 (${timeoutMs}ms): ${sel || txt}` });
          };
          obs = new MutationObserver(() => { if (check()) finish(true); });
          try { obs.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true }); } catch (_) {}
          iv = setInterval(() => { if (check()) finish(true); }, 60);
          timer = setTimeout(() => finish(false), timeoutMs);
        });
      }
      if (action === "ui_audit_4d") {
        if (typeof window.GWRun4dAudit === "function") return window.GWRun4dAudit();
        return { ok: true, scannedContainers: 0, findingCount: 0, findings: [] };
      }
      if (action === "reload_plugins") {
        if (window.GWPlugins && typeof window.GWPlugins.reload === "function") {
          await window.GWPlugins.reload();
        }
        return { ok: true, reloaded: true };
      }
      if (action === "session_control") {
        const sub = String(payload.action || "").trim().toLowerCase();
        if (sub === "relogin_remembered") {
          const r = await fetch("/api/session/relogin-remembered", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            credentials: "same-origin",
            body: "{}",
          });
          const d = await r.json().catch(() => ({ ok: false, error: "登录响应无效" }));
          if (r.ok && d.ok) {
            await ensureCsrf(true);
            return { ok: true, action: "relogin_remembered", username: d.username || "" };
          }
          return { ok: false, action: "relogin_remembered", error: d.error || "自动重登失败" };
        }
        if (sub === "reload_ui") {
          setTimeout(() => { try { window.location.reload(); } catch (_) {} }, 120);
          return { ok: true, action: "reload_ui", message: "正在刷新前端界面" };
        }
        return { ok: false, error: "不支持的 session_control 动作: " + sub };
      }
      async function runSingleDialogStep(stepPayload, stepDelayMs) {
        const act = String(stepPayload.action || "inspect").trim();
        const scope = String(stepPayload.scope || "auto").trim();
        const fastMode = stepDelayMs === 0;
        if (act === "wait_for") {
          return await waitForCondition(stepPayload);
        }
        if (act === "wait") {
          const ms = Math.min(3000, Math.max(20, Number(stepPayload.ms || stepPayload.value || 200)));
          await new Promise((r) => setTimeout(r, ms));
          return { ok: true, action: "wait", ms };
        }
        if (act === "inspect") {
          return inspectSurface(scope, stepPayload.query || "");
        }
        const surface = findActiveSurface(scope);
        const root = surface.root || document.body;
        const payload = stepPayload;
        const delayMs = stepDelayMs;
        if (act === "fill" || act === "fill_prompt") {
          const fieldList = Array.isArray(payload.fields) && payload.fields.length
            ? payload.fields
            : [{ ref: payload.ref, label: payload.label, selector: payload.selector, text: payload.text, value: payload.value }];
          const filled = [];
          for (const f of fieldList) {
            let el = resolveUiTarget(root, f);
            if (!el && act === "fill_prompt") {
              el = Array.from(root.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea")).find(isElVisible);
            }
            if (!el) return { ok: false, error: "未找到目标输入框: " + JSON.stringify({ ref: f.ref, label: f.label, selector: f.selector }) };
            highlightEl(el, delayMs);
            el.focus();
            setNativeInputValue(el, f.value ?? "");
            filled.push({ ref: el.getAttribute("data-gw-ai-ref") || "", id: el.id || "", label: getControlLabel(el) });
          }
          await new Promise((r) => setTimeout(r, 80));
          return { ok: true, action: act, filled };
        }
        const HUMAN_ONLY_SELECTORS = [
          '[data-gw-human-only="true"]',
          '[data-gw-ai-act="set-pacing"]',
          '[data-gw-ai-act="set-dev-autofix-policy"]',
          '[data-gw-ai-act="toggle-dev-autofix"]',
          '[data-gw-ai-act="lock-dev"]',
          '[data-gw-ai-act="toggle-pwd-form"]',
          '[data-gw-ai-act="submit-rotate-pwd"]',
          '[data-gw-ai-act="approve"]',
          '[data-gw-ai-act="reject"]',
          '[data-st-act="toggle-creator"]',
          '#gw-dev-unlock-btn',
          '#gw-dev-old-pwd',
          '#gw-dev-new-pwd',
        ].join(",");
        function checkAiControlGuard(targetEl, stepArgs) {
          if (!targetEl || !targetEl.closest) return null;
          const locked = targetEl.closest(HUMAN_ONLY_SELECTORS);
          if (locked) {
            const lbl = (locked.textContent || locked.getAttribute("title") || locked.getAttribute("data-gw-ai-act") || locked.getAttribute("data-st-act") || "受保护控件").replace(/\s+/g, " ").trim().slice(0, 60);
            return {
              ok: false,
              code: "HUMAN_ONLY_CONTROL",
              error: `安全拦截：控件「${lbl}」属于人工治理/审批权限，禁止 AI 通过界面点击操作。`,
            };
          }
          const apprEl = targetEl.closest("[data-gw-approval]");
          if (apprEl && !stepArgs.approvalGranted) {
            const risk = String(apprEl.getAttribute("data-gw-approval") || "L2").toUpperCase();
            const lbl = (apprEl.textContent || apprEl.getAttribute("title") || "高危提交").replace(/\s+/g, " ").trim().slice(0, 60);
            return {
              ok: false,
              needsApproval: true,
              risk: risk === "L3" ? "L3" : "L2",
              label: lbl,
              error: `需要人工审批（${risk}）：${lbl}`,
            };
          }
          return null;
        }
        if (act === "click" || act === "dblclick") {
          const el = resolveUiTarget(root, payload);
          if (!el) return { ok: false, error: "未找到目标控件: " + JSON.stringify({ ref: payload.ref, text: payload.text, selector: payload.selector }) };
          const guardErr = checkAiControlGuard(el, payload);
          if (guardErr) return guardErr;
          highlightEl(el, delayMs);
          if (delayMs > 0) await new Promise((r) => setTimeout(r, Math.min(delayMs, 220)));
          const clickTarget = (payload.checkTarget && el.querySelector(".gw-check")) ? el.querySelector(".gw-check") : el;
          if (act === "dblclick") {
            clickTarget.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window, detail: 2 }));
          } else if (payload.ctrlKey || payload.shiftKey || payload.checkTarget) {
            clickTarget.dispatchEvent(new MouseEvent("click", {
              bubbles: true, cancelable: true, view: window, detail: 1,
              ctrlKey: !!payload.ctrlKey, shiftKey: !!payload.shiftKey,
            }));
          } else {
            if (clickTarget.closest && clickTarget.closest("#layout-stage .gw-layout-el, #layout-stage [data-el-id]")) {
              const r = clickTarget.getBoundingClientRect();
              const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              const m = { button: 0, buttons: 1, clientX: cx, clientY: cy, ctrlKey: !!payload.ctrlKey, shiftKey: !!payload.shiftKey };
              dispatchPointerAndMouse(clickTarget, "pointerdown", m);
              dispatchPointerAndMouse(clickTarget, "mousedown", m);
              dispatchPointerAndMouse(clickTarget, "pointerup", Object.assign({}, m, { buttons: 0 }));
              dispatchPointerAndMouse(clickTarget, "mouseup", Object.assign({}, m, { buttons: 0 }));
              clickTarget.dispatchEvent(new MouseEvent("click", Object.assign({ bubbles: true, cancelable: true, view: window, detail: 1 }, m, { buttons: 0 })));
            } else {
              clickTarget.click();
            }
          }
          await new Promise((r) => setTimeout(r, fastMode ? 30 : 220));
          return {
            ok: true, action: act,
            targetText: (el.textContent || el.title || "").replace(/\s+/g, " ").trim().slice(0, 80),
            targetPath: el.dataset?.file || "",
            delta: buildQuickDelta(),
          };
        }
        if (act === "right_click") {
          const el = resolveUiTarget(root, payload);
          if (!el) return { ok: false, error: "未找到右键目标控件: " + JSON.stringify({ ref: payload.ref, text: payload.text, selector: payload.selector }) };
          highlightEl(el, delayMs);
          const rect = el.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          dispatchPointerAndMouse(el, "mousedown", { button: 2, buttons: 2, clientX: cx, clientY: cy });
          dispatchPointerAndMouse(el, "mouseup", { button: 2, buttons: 0, clientX: cx, clientY: cy });
          dispatchPointerAndMouse(el, "contextmenu", { button: 2, buttons: 2, clientX: cx, clientY: cy });
          await new Promise((r) => setTimeout(r, 180));
          const menuRes = inspectSurface("menu", "");
          return {
            ok: true,
            action: act,
            targetText: (el.textContent || el.title || "").replace(/\s+/g, " ").trim().slice(0, 80),
            openedMenu: menuRes.surfaceType === "menu" ? menuRes : null,
          };
        }
        if (act === "hover") {
          const el = resolveUiTarget(root, payload);
          if (!el) return { ok: false, error: "未找到悬停目标控件" };
          highlightEl(el, delayMs);
          const rect = el.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          for (const evType of ["pointerenter", "pointerover", "mouseenter", "mouseover", "mousemove"]) {
            dispatchPointerAndMouse(el, evType, { clientX: cx, clientY: cy });
          }
          await new Promise((r) => setTimeout(r, 140));
          const menuRes = inspectSurface("menu", "");
          return {
            ok: true,
            action: act,
            targetText: (el.textContent || el.title || "").replace(/\s+/g, " ").trim().slice(0, 80),
            openedMenu: menuRes.surfaceType === "menu" ? menuRes : null,
          };
        }
        if (act === "drag") {
          const el = resolveUiTarget(root, payload);
          if (!el) return { ok: false, error: "未找到拖拽源控件" };
          highlightEl(el, delayMs);
          const r0 = el.getBoundingClientRect();
          const x0 = r0.left + r0.width / 2;
          const y0 = r0.top + r0.height / 2;
          let x1 = x0 + Number(payload.dx || 0);
          let y1 = y0 + Number(payload.dy || 0);
          if (payload.toRef || payload.toSelector) {
            const dst = resolveUiTarget(root, { ref: payload.toRef, selector: payload.toSelector });
            if (!dst) return { ok: false, error: "未找到拖拽目标控件" };
            const r1 = dst.getBoundingClientRect();
            x1 = r1.left + r1.width / 2;
            y1 = r1.top + r1.height / 2;
          }
          await performDragGesture(el, x0, y0, x1, y1, payload.steps || 8, { ctrlKey: !!payload.ctrlKey, shiftKey: !!payload.shiftKey });
          await new Promise((r) => setTimeout(r, 160));
          return { ok: true, action: act, dx: Math.round(x1 - x0), dy: Math.round(y1 - y0) };
        }
        if (act === "select") {
          const el = resolveUiTarget(root, payload);
          if (!el) return { ok: false, error: "未找到目标选择控件" };
          highlightEl(el, delayMs);
          if (el.tagName === "SELECT") {
            const want = String(payload.value ?? "");
            const opt = Array.from(el.options || []).find((o) => o.value === want || (o.textContent || "").trim() === want);
            if (!opt) return { ok: false, error: "未找到下拉选项: " + want };
            el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
            const wantBool = payload.value === undefined ? !el.checked : (String(payload.value).toLowerCase() === "true" || payload.value === true);
            if (el.checked !== wantBool) el.click();
          } else {
            el.click();
          }
          await new Promise((r) => setTimeout(r, 120));
          return { ok: true, action: act, value: el.value ?? el.checked };
        }
        if (act === "press_key") {
          const k = String(payload.value || payload.key || "Enter");
          const target = document.activeElement && root.contains(document.activeElement) ? document.activeElement : root;
          target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
          target.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 150));
          return { ok: true, action: act, key: k };
        }
        if (act === "scroll") {
          const el = resolveUiTarget(root, payload) || root.querySelector(".gw-fb-list, .gw-explorer-list, .gw-pp-list, .zg-bs-content, #bottom-panel-body, #right-dock") || root;
          const dy = Number(payload.deltaY ?? 360);
          if (el) el.scrollTop += dy;
          return { ok: true, action: act, scrollTop: el ? el.scrollTop : 0 };
        }
        if (act === "confirm") {
          const btn = root.querySelector("#modal-confirm, .gw-primary, button.primary, [data-sub-ok]") ||
            Array.from(root.querySelectorAll("button")).find((b) => isElVisible(b) && /^(确定|确认|添加|打开|创建|保存|加载)/.test((b.textContent || "").trim()));
          if (btn) { highlightEl(btn, delayMs); btn.click(); await new Promise((r) => setTimeout(r, fastMode ? 30 : 200)); return { ok: true, action: act, clicked: (btn.textContent || "").trim(), delta: buildQuickDelta() }; }
          return { ok: false, error: "当前窗口未找到确认按钮" };
        }
        if (act === "cancel") {
          const btn = root.querySelector("#modal-cancel, #modal-close, #zg-bs-back, [data-sub-close]") ||
            Array.from(root.querySelectorAll("button")).find((b) => isElVisible(b) && /^(取消|关闭|返回|×)$/.test((b.textContent || "").trim()));
          if (btn) { highlightEl(btn, delayMs); btn.click(); await new Promise((r) => setTimeout(r, 150)); return { ok: true, action: act, clicked: (btn.textContent || "").trim() }; }
          return { ok: false, error: "当前窗口未找到取消/关闭按钮" };
        }
        return { ok: false, error: "不支持的 dialog_action: " + act };
      }
      if (action === "dialog_action") {
        const act = String(payload.action || "inspect").trim();
        if (act === "batch") {
          const stepList = Array.isArray(payload.steps) ? payload.steps : [];
          if (stepList.length === 0) return { ok: false, error: "batch 缺少 steps 步骤数组" };
          const stopOnError = payload.stopOnError !== false;
          const stepDelayMs = payload.stepDelayMs != null ? Number(payload.stepDelayMs) : (delayMs > 0 ? Math.min(delayMs, 240) : 0);
          const settleMs = delayMs > 0 ? 140 : 15;
          const results = [];
          let okAll = true;
          for (let i = 0; i < stepList.length; i++) {
            const st = stepList[i] || {};
            const r = await runSingleDialogStep(st, stepDelayMs);
            results.push({ stepIndex: i, action: st.action || "", ...r });
            if (!r.ok) {
              okAll = false;
              if (stopOnError) break;
            }
            if (i < stepList.length - 1) await new Promise((res) => setTimeout(res, settleMs));
          }
          const finalSurface = payload.inspectAfter === false ? null : inspectSurface(String(payload.scope || "auto"), "");
          return {
            ok: okAll,
            action: "batch",
            totalSteps: stepList.length,
            completedSteps: results.length,
            results,
            finalSurface,
            delta: buildQuickDelta(),
            error: okAll ? "" : (results[results.length - 1]?.error || "批量步骤执行中断"),
          };
        }
        return await runSingleDialogStep(payload, delayMs);
      }
      return { ok: false, error: "不支持的前端桥接动作: " + action };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async function startBridgeLoop() {
    if (ui.bridgeLoopStarted) return;
    ui.bridgeLoopStarted = true;
    let lastPendingCount = 0;
    while (ui.bridgeLoopStarted) {
      if (!isWorkspaceReady()) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      try {
        const resp = await gwFetch("/api/mcp/bridge/poll", "POST", { snapshot: buildSnapshot(), waitSec: 12 });
        if (resp.ok && resp.data) {
          const pCnt = Number(resp.data.pendingApprovalsCount || 0);
          if (pCnt > 0 && pCnt !== lastPendingCount) {
            lastPendingCount = pCnt;
            ui.open = true;
            ui.tab = "ops";
            renderHeaderControls();
            await refreshState(false, false);
          } else if (pCnt === 0 && lastPendingCount > 0) {
            lastPendingCount = 0;
            await refreshState(false, true);
          }
        }
        if (resp.ok && resp.data && Array.isArray(resp.data.jobs) && resp.data.jobs.length > 0) {
          for (const job of resp.data.jobs) {
            const result = await executeBridgeJob(job);
            await gwFetch("/api/mcp/bridge/result", "POST", { jobId: job.id || job.jobId, result });
          }
          await refreshState(false, true);
        } else if (!resp.ok) {
          await new Promise((r) => setTimeout(r, 800));
        }
      } catch {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  function isUserEditingDrawer() {
    const drawer = document.getElementById("gw-ai-drawer");
    if (!drawer || drawer.hidden) return false;
    const ae = document.activeElement;
    if (ae && drawer.contains(ae) && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT")) {
      return true;
    }
    if (ui.showPwdForm && (ui.drafts.oldPwd || ui.drafts.newUser || ui.drafts.newPwd)) return true;
    if (ui.tab === "channel" && ui.drafts.trustInput) return true;
    return false;
  }

  async function refreshState(includeExtras, isBackgroundPoll) {
    if (!isWorkspaceReady()) return;
    const rState = await gwFetch("/api/mcp/state", "GET");
    if (rState.ok && rState.data) ui.state = rState.data;
    if (includeExtras || (ui.open && ui.tab === "channel")) {
      const [rData, rTs] = await Promise.all([
        gwFetch("/api/gw-data/list?autoGc=1", "GET"),
        gwFetch("/api/tailscale/status", "GET"),
      ]);
      if (rData.ok) ui.gwData = rData.data;
      if (rTs.ok) ui.tailscale = rTs.data;
    }
    syncDevProbeState();
    renderHeaderControls();
    renderMiniPill();
    if (ui.open && !(isBackgroundPoll && isUserEditingDrawer())) {
      renderDrawer();
    }
  }

  function isDevActive() { return !!(ui.state && ui.state.mode && ui.state.mode.unlocked); }
  function isClientConnected() { return !!(ui.state && ui.state.client && ui.state.client.connected); }
  function getAlertCount() {
    const p = ui.state && Array.isArray(ui.state.pendingApprovals) ? ui.state.pendingApprovals.length : 0;
    const d = isDevActive() && ui.state && Array.isArray(ui.state.devIssues)
      ? ui.state.devIssues.filter((x) => x.status === "awaiting_user_decision").length : 0;
    return p + d;
  }
  function getStatusClass() {
    if (getAlertCount() > 0) return "alert";
    if (isClientConnected()) return "connected";
    if (ui.tailscale && ui.tailscale.serveActive) return "waiting";
    return "idle";
  }

  function broadcastDevMode(devOn) {
    const next = !!devOn;
    if (ui._lastBroadcastDev === next) return;
    ui._lastBroadcastDev = next;
    try { window.dispatchEvent(new CustomEvent("gw:dev-mode-changed", { detail: { devMode: next } })); } catch (_) {}
  }

  function renderHeaderControls() {
    const devOn = isDevActive();
    broadcastDevMode(devOn);
    document.querySelectorAll(".gw-mode-opt").forEach((btn) => {
      const m = btn.getAttribute("data-gw-mode");
      const active = (m === "dev" && devOn) || (m === "user" && !devOn);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    const trig = document.getElementById("gw-ai-open-btn");
    const dot = document.getElementById("gw-ai-dot");
    const badge = document.getElementById("gw-ai-badge");
    if (trig) trig.classList.toggle("open", ui.open);
    if (dot) dot.className = "gw-ai-dot " + getStatusClass();
    if (badge) {
      const cnt = getAlertCount();
      badge.textContent = String(cnt);
      badge.hidden = cnt <= 0;
    }
  }

  function renderMiniPill() {
    const mini = document.getElementById("gw-ai-mini");
    if (!mini) return;
    if (!ui.mini || ui.open) { mini.hidden = true; return; }
    mini.hidden = false;
    const cnt = getAlertCount();
    const label = cnt > 0 ? "待处理事项 (" + cnt + ")" : (isClientConnected() ? "AI 已接入 · 运行中" : "AI 控制台待命");
    mini.innerHTML =
      '<span class="gw-ai-dot ' + getStatusClass() + '"></span>' +
      '<span class="gw-ai-mini-text">' + esc(label) + "</span>" +
      '<button type="button" class="gw-ai-icon-btn" data-gw-ai-act="expand-mini">展开</button>' +
      '<button type="button" class="gw-ai-icon-btn" data-gw-ai-act="close-mini" title="关闭悬浮条">×</button>';
  }
  function renderOpsTab() {
    const st = ui.state || {};
    const pending = Array.isArray(st.pendingApprovals) ? st.pendingApprovals : [];
    const logs = Array.isArray(st.auditLog) ? st.auditLog : [];
    const pacing = st.pacing || "";
    let html = "";
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-row">';
    html += '    <div class="gw-ai-card-title"><span>连接状态</span><span class="gw-ai-tag ' + (isClientConnected() ? "ok" : "l1") + '">' + (isClientConnected() ? ("AI 已连接" + (st.client?.clientName ? " · " + esc(st.client.clientName) : "")) : "等待接入") + "</span></div>";
    html += '    <button type="button" class="gw-ai-icon-btn danger" data-gw-ai-act="emergency-stop">紧急停止</button>';
    html += "  </div>";
    html += '  <div class="gw-ai-row">';
    html += '    <span class="gw-ai-sub">执行节奏：</span>';
    html += '    <div class="gw-ai-actions">';
    html += '      <button type="button" class="gw-ai-btn ' + (pacing === "fast" ? "primary" : "") + '" data-gw-ai-act="set-pacing" data-gw-human-only="true" data-val="fast" title="0ms 极速直达，最短路径完成目标（仅人工切换）">极速</button>';
    html += '      <button type="button" class="gw-ai-btn ' + (pacing === "demo" ? "primary" : "") + '" data-gw-ai-act="set-pacing" data-gw-human-only="true" data-val="demo" title="400ms 视觉高亮节奏，便于人眼观察（仅人工切换）">演示</button>';
    if (isDevActive()) {
      html += '      <button type="button" class="gw-ai-btn ' + (pacing === "optimize" ? "primary" : "") + '" data-gw-ai-act="set-pacing" data-gw-human-only="true" data-val="optimize" title="仅开发模式：事前多轮自问推演 + 事中视觉/手感巡检 + 发现问题即时登记并按策略修复（仅人工切换）">优化</button>';
    }
    html += "    </div>";
    html += "  </div>";
    html += "</div>";
    if (pending.length > 0) {
      html += '<div class="gw-ai-sub" style="font-weight:600;">待审批操作 (' + pending.length + ")</div>";
      for (const ap of pending) {
        const lv = String(ap.riskLevel || "L2").toLowerCase();
        html += '<div class="gw-ai-card ' + (lv === "l3" ? "danger" : "pending") + '">';
        html += '  <div class="gw-ai-card-title"><span>' + esc(ap.title || ap.toolName || "写操作请求") + '</span><span class="gw-ai-tag ' + esc(lv) + '">' + esc(ap.riskLevel || "L2") + "</span></div>";
        html += '  <div class="gw-ai-sub">' + esc(ap.summary || "") + "</div>";
        if (ap.target) html += '  <div class="gw-ai-mono">' + esc(ap.target) + "</div>";
        html += '  <div class="gw-ai-actions">';
        html += '    <button type="button" class="gw-ai-btn good" data-gw-ai-act="approve" data-id="' + esc(ap.id) + '">同意放行</button>';
        html += '    <button type="button" class="gw-ai-btn danger" data-gw-ai-act="reject" data-id="' + esc(ap.id) + '">拒绝阻止</button>';
        html += "  </div>";
        html += "</div>";
      }
    }
    const acts = Array.isArray(st.activities) && st.activities.length > 0 ? st.activities : [];
    html += '<div class="gw-ai-sub" style="font-weight:600;">AI 操作记录器 (' + acts.length + " 项业务动作 · 列表+卡片)</div>";
    if (acts.length === 0) {
      html += '<div class="gw-ai-empty">暂无 AI 操作记录。接入 MCP 后，这里会以紧凑列表 + 详情卡片展示每项任务“做了什么、目的、结果”。</div>';
    } else {
      html += '<div class="gw-lc-list gw-lc-tall">';
      for (const act of acts.slice(0, 50)) {
        const isSel = ui.flyoutKind === "act" && ui.flyoutId === act.id;
        const dotCls = act.status === "ok" ? "ok" : "err";
        html += '<div class="gw-lc-row ' + (isSel ? "selected" : "") + '" data-gw-ai-act="sel-act" data-id="' + esc(act.id) + '" title="点击在左侧展开操作详情">';
        html += '  <span class="gw-lc-dot ' + dotCls + '"></span>';
        html += '  <div class="gw-lc-row-main"><div class="gw-lc-row-title">' + esc(act.title || "AI 操作") + '</div><div class="gw-lc-row-sub">' + esc(fmtTime(act.updatedAt || act.time)) + (act.stepCount > 1 ? " · " + esc(act.stepCount) + " 步" : "") + (act.durationMs != null ? " · " + esc(act.durationMs) + "ms" : "") + "</div></div>";
        html += '  <div class="gw-lc-row-meta"><span class="gw-ai-tag ' + (act.status === "ok" ? "ok" : "err") + '">' + (act.status === "ok" ? "成功" : (act.status === "stopped" ? "中止" : "失败")) + "</span></div>";
        html += "</div>";
      }
      html += "</div>";
    }
    return html;
  }

  function renderChannelTab() {
    const st = ui.state || {};
    const ts = ui.tailscale || {};
    const gd = ui.gwData || {};
    const token = st.mcpToken || "";
    const maskedToken = token ? token.slice(0, 8) + "••••••••" + token.slice(-6) : "未生成";
    const localUrl = st.mcpLocalUrl || ("http://127.0.0.1:" + (window.location.port || "8080") + "/mcp");
    const publicUrl = (ts.mcpPublicUrl || "").replace(/\/+$/, "");
    const localBase = localUrl.replace(/\/mcp\/?$/i, "").replace(/\/+$/, "");
    const activeBase = publicUrl || localBase;
    const mcpClientUrl = token ? (activeBase + "/" + encodeURIComponent(token) + "/mcp") : (publicUrl || localUrl);
    const maskedMcpUrl = token ? (activeBase + "/••••••••••/mcp") : (publicUrl || localUrl);
    let html = "";
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-card-title"><span>MCP 独立接入点</span><span class="gw-ai-tag l1">Streamable HTTP</span></div>';
    html += '  <div class="gw-ai-sub">' + (publicUrl ? "MCP 地址（填入 AI 客户端 · 公网/内网）：" : "MCP 地址（填入本机 AI 客户端）：") + '</div><div class="gw-ai-mono">' + esc(ui.showToken ? mcpClientUrl : maskedMcpUrl) + "</div>";
    html += '  <div class="gw-ai-sub">Token：</div><div class="gw-ai-mono">' + esc(ui.showToken ? token : maskedToken) + "</div>";
    html += '  <div class="gw-ai-actions">';
    html += '    <button type="button" class="gw-ai-btn primary" data-gw-ai-act="copy-url" data-val="' + esc(mcpClientUrl) + '">复制地址</button>';
    html += '    <button type="button" class="gw-ai-btn" data-gw-ai-act="copy-token">复制 Token</button>';
    html += '    <button type="button" class="gw-ai-btn" data-gw-ai-act="toggle-token">' + (ui.showToken ? "隐藏" : "显示") + "</button>";
    html += '    <button type="button" class="gw-ai-btn" data-gw-ai-act="rotate-token">重置</button>';
    html += "  </div>";
    html += "</div>";

    const tsBusy = ui.loadingAction.startsWith("ts-");
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-card-title"><span>Tailscale 按需隧道</span><span class="gw-ai-tag ' + (ts.serveActive ? "ok" : "l1") + '">' + (ts.serveActive ? (ts.funnelActive ? "公网+内网 (:8443)" : "仅内网 (:8443)") : (ts.installed ? "已安装 · 未开启" : "未安装")) + "</span></div>";
    html += '  <div class="gw-ai-sub">内置离线包：' + esc(ts.bundledVersion || "未发现") + (ts.version ? " · 本机版本：" + esc(ts.version) : "") + "</div>";
    if (ts.dnsName) html += '  <div class="gw-ai-sub">节点域名：' + esc(ts.dnsName) + (ts.backendState ? " (" + esc(ts.backendState) + ")" : "") + "</div>";
    if (tsBusy && ui.loadingText) {
      html += '  <div class="gw-ai-banner loading" role="status"><span class="gw-ai-spinner"></span><span>' + esc(ui.loadingText) + "</span></div>";
    } else if (ui.tsFeedback) {
      html += '  <div class="gw-ai-banner ' + (ui.tsFeedback.ok ? "ok" : "err") + '" role="status"><span>' + (ui.tsFeedback.ok ? "✓ " : "✕ ") + esc(ui.tsFeedback.text) + "</span></div>";
    } else if (ts.serveActive && ts.mcpPublicUrl) {
      html += '  <div class="gw-ai-banner ok"><span>✓ 隧道运行中：' + esc(ts.mcpPublicUrl) + "</span></div>";
    } else if (ts.lastError) {
      html += '  <div class="gw-ai-banner err"><span>✕ ' + esc(ts.lastError) + "</span></div>";
    }
    if (ui.lastAuthUrl) {
      html += '  <div class="gw-ai-sub">请在浏览器打开下方登录链接完成授权：</div><div class="gw-ai-mono">' + esc(ui.lastAuthUrl) + "</div>";
      html += '  <div class="gw-ai-actions"><button type="button" class="gw-ai-btn primary" data-gw-ai-act="copy-auth-url">复制登录链接</button></div>';
    }
    if (ui.lastUpdateInfo && ui.lastUpdateInfo.message) html += '  <div class="gw-ai-sub">' + esc(ui.lastUpdateInfo.message) + "</div>";
    html += '  <div class="gw-ai-actions">';
    if (!ts.installed) {
      html += '    <button type="button" class="gw-ai-btn primary" data-gw-ai-act="ts-install"' + (tsBusy ? " disabled" : "") + ">安装内置 Tailscale</button>";
    } else {
      if (!ts.loggedIn) html += '    <button type="button" class="gw-ai-btn primary" data-gw-ai-act="ts-login"' + (tsBusy ? " disabled" : "") + ">登录 Tailscale</button>";
      html += ts.serveActive
        ? '    <button type="button" class="gw-ai-btn danger" data-gw-ai-act="ts-serve-off"' + (tsBusy ? " disabled" : "") + ">关闭 MCP 隧道</button>"
        : '    <button type="button" class="gw-ai-btn good" data-gw-ai-act="ts-serve-on"' + (tsBusy ? " disabled" : "") + ">开启 MCP 隧道</button>";
      html += '    <button type="button" class="gw-ai-btn" data-gw-ai-act="ts-check-update"' + (tsBusy ? " disabled" : "") + ">检查更新</button>";
      if ((ui.lastUpdateInfo && ui.lastUpdateInfo.updateAvailable) || ts.updateAvailable) html += '    <button type="button" class="gw-ai-btn primary" data-gw-ai-act="ts-apply-update"' + (tsBusy ? " disabled" : "") + ">在线更新</button>";
    }
    html += "  </div>";
    html += "</div>";

    const buckets = gd.buckets || {};
    const allItems = Array.isArray(gd.items) ? gd.items : [];
    const validIds = new Set(allItems.map((x) => x.id));
    for (const sid of Array.from(ui.selectedGdIds)) { if (!validIds.has(sid)) ui.selectedGdIds.delete(sid); }
    const filteredItems = allItems.filter((it) => {
      if (ui.gdFilter === "disposable") return it.state !== "recycled" && !it.retain;
      if (ui.gdFilter === "retained") return it.state !== "recycled" && !!it.retain;
      if (ui.gdFilter === "recycled") return it.state === "recycled";
      return true;
    });
    const visibleSelected = filteredItems.filter((it) => ui.selectedGdIds.has(it.id));
    const allChecked = filteredItems.length > 0 && visibleSelected.length === filteredItems.length;
    const selNonRec = visibleSelected.filter((it) => it.state !== "recycled");
    const selRec = visibleSelected.filter((it) => it.state === "recycled");

    const cleanableCnt = gd.cleanable?.count || allItems.filter((x) => x.canDelete && x.state !== "recycled").length;
    const cleanableBytes = gd.cleanable?.bytes || 0;
    const dispCnt = allItems.filter((x) => x.state !== "recycled" && !x.retain).length;
    const retCnt = allItems.filter((x) => x.state !== "recycled" && !!x.retain).length;
    const recCnt = allItems.filter((x) => x.state === "recycled").length;
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-card-title"><span>GW-Data 中间数据管理</span><span class="gw-ai-tag l0">' + esc(fmtBytes(gd.totalBytes || 0)) + " / " + esc(fmtBytes(gd.maxDisposableBytes || 2147483648)) + "</span></div>";
    html += '  <div class="gw-ai-sub">临时草稿 ' + esc(fmtBytes(buckets.ai_scratch?.bytes || 0)) + " · 会话 " + esc(fmtBytes(buckets.sessions?.bytes || 0)) + " · 自检包 " + esc(fmtBytes(buckets.dev_audit?.bytes || 0)) + " · 导出 " + esc(fmtBytes(buckets.exports_staging?.bytes || 0)) + "</div>";
    html += '  <div class="gw-ai-actions"><button type="button" class="gw-ai-btn ' + (cleanableCnt > 0 ? "primary" : "") + '" data-gw-ai-act="gd-cleanup">一键清理可删项 (' + cleanableCnt + " · " + esc(fmtBytes(cleanableBytes)) + ')</button><button type="button" class="gw-ai-btn" data-gw-ai-act="refresh-channel">刷新</button></div>';
    html += '  <div class="gw-gd-filters">';
    html += '    <button type="button" class="gw-gd-filter ' + (ui.gdFilter === "all" ? "active" : "") + '" data-gw-ai-act="gd-filter" data-val="all">全部 (' + allItems.length + ")</button>";
    html += '    <button type="button" class="gw-gd-filter ' + (ui.gdFilter === "disposable" ? "active" : "") + '" data-gw-ai-act="gd-filter" data-val="disposable">可清理 (' + dispCnt + ")</button>";
    html += '    <button type="button" class="gw-gd-filter ' + (ui.gdFilter === "retained" ? "active" : "") + '" data-gw-ai-act="gd-filter" data-val="retained">保留/关联 (' + retCnt + ")</button>";
    html += '    <button type="button" class="gw-gd-filter ' + (ui.gdFilter === "recycled" ? "active" : "") + '" data-gw-ai-act="gd-filter" data-val="recycled">回收站 (' + recCnt + ")</button>";
    html += "  </div>";
    if (filteredItems.length > 0) {
      const gcAt = gd.lastGc ? fmtTime(gd.lastGc) : "启动已自检";
      html += '  <div class="gw-ai-sub">自动生命周期已开启（启动与打开面板自动巡检清理，最近巡检 ' + esc(gcAt) + " · 点击条目左侧展开详情）</div>";
      html += '  <div class="gw-gd-batchbar">';
      html += '    <label class="gw-gd-check-label"><input type="checkbox" data-gw-ai-act="gd-toggle-all"' + (allChecked ? " checked" : "") + ' /><span>全选 (' + visibleSelected.length + "/" + filteredItems.length + ")</span></label>";
      if (visibleSelected.length > 0) {
        html += '    <div class="gw-ai-actions">';
        if (selNonRec.length > 0) {
          html += '      <button type="button" class="gw-ai-btn" data-gw-ai-act="gd-batch" data-val="retain">保留</button>';
          html += '      <button type="button" class="gw-ai-btn" data-gw-ai-act="gd-batch" data-val="disposable">可删</button>';
          html += '      <button type="button" class="gw-ai-btn danger" data-gw-ai-act="gd-batch" data-val="recycle">回收站</button>';
        }
        if (selRec.length > 0) {
          html += '      <button type="button" class="gw-ai-btn" data-gw-ai-act="gd-batch" data-val="restore">恢复</button>';
          html += '      <button type="button" class="gw-ai-btn danger" data-gw-ai-act="gd-batch" data-val="purge">彻删</button>';
        }
        html += "    </div>";
      }
      html += "  </div>";
      html += '  <div class="gw-lc-list gw-lc-tall">';
      for (const it of filteredItems.slice(0, 60)) {
        const isRec = it.state === "recycled";
        const checked = ui.selectedGdIds.has(it.id);
        const isSel = ui.flyoutKind === "gd" && ui.flyoutId === it.id;
        const lcTag = it.lifecycleLabel || (isRec ? "回收站" : (it.retain ? "保留" : "可清理"));
        const lcCls = isRec ? "l2" : (it.canDelete ? "l1" : "ok");
        html += '    <div class="gw-lc-row ' + (isSel ? "selected" : "") + '" data-gw-ai-act="sel-gd" data-id="' + esc(it.id) + '" title="点击在左侧展开生命周期详情与操作">';
        html += '      <input type="checkbox" data-gw-ai-act="gd-toggle-item" data-id="' + esc(it.id) + '"' + (checked ? " checked" : "") + ' />';
        html += '      <div class="gw-lc-row-main"><div class="gw-lc-row-title">' + esc(it.name || it.id) + '</div><div class="gw-lc-row-sub">' + esc(it.bucket || "") + " · " + esc(fmtBytes(it.bytes || 0)) + "</div></div>";
        html += '      <div class="gw-lc-row-meta"><span class="gw-ai-tag ' + lcCls + '">' + esc(lcTag) + "</span></div>";
        html += "    </div>";
      }
      html += "  </div>";
    } else {
      html += '  <div class="gw-ai-empty">当前筛选条件下暂无中间数据。</div>';
    }
    html += "</div>";

    const trustDirs = Array.isArray(gd.trustDirs) ? gd.trustDirs : [];
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-card-title"><span>外部业务授权目录（二圈只读白名单）</span></div>';
    html += '  <div class="gw-ai-sub">AI 可直接读取已授权目录内的 GIS 数据；任何外部写入/导出/改写仍会强制挂起并由你逐笔审批。</div>';
    html += '  <div class="gw-ai-row" style="flex-wrap:nowrap;"><input id="gw-ai-trust-input" class="gw-ai-input" value="' + esc(ui.drafts.trustInput) + '" placeholder="输入目录绝对路径，例如 D:\\GIS_Data" /><button type="button" class="gw-ai-btn primary" data-gw-ai-act="trust-add" style="flex-shrink:0;">添加</button></div>';
    if (trustDirs.length === 0) html += '  <div class="gw-ai-sub">尚未添加外部授权目录。</div>';
    else {
      for (const td of trustDirs) {
        html += '  <div class="gw-ai-row"><span class="gw-ai-mono" style="flex:1;">' + esc(td) + '</span><button type="button" class="gw-ai-icon-btn danger" data-gw-ai-act="trust-remove" data-val="' + esc(td) + '">移除</button></div>';
      }
    }
    html += "</div>";
    return html;
  }

  function renderDevTab() {
    if (!isDevActive()) {
      return (
        '<div class="gw-ai-card">' +
        '  <div class="gw-ai-card-title"><span>开发模式未解锁</span><span class="gw-ai-tag l1">用户模式</span></div>' +
        '  <div class="gw-ai-sub">当前处于用户模式，零诊断开销。切换到开发模式并通过账号口令验证后，将开启全链路异常自检、AI 只读子进程审核与统一裁决面板。</div>' +
        '  <div class="gw-ai-actions"><button type="button" class="gw-ai-btn primary" data-gw-ai-act="open-dev-modal">解锁开发模式</button></div>' +
        "</div>"
      );
    }
    const st = ui.state || {};
    const issues = Array.isArray(st.devIssues) ? st.devIssues : [];
    const dm = st.mode || {};
    let html = "";
    html += '<div class="gw-ai-card">';
    html += '  <div class="gw-ai-card-title"><span>开发自检会话</span><span class="gw-ai-tag l2">开发模式</span></div>';
    html += '  <div class="gw-ai-sub">当前账号：' + esc(dm.devUser || "dev") + " · 持续保持，不自动断连（手动退出或关闭软件结束）</div>";
    const autoPol = st.devAutoFixPolicy || (st.devAiAutoFix ? "ai_verified" : "approved_only");
    const polDescMap = {
      approved_only: "严格门禁：仅你点击「批准修复」后 AI 才可修改，修完仍需人工确认消除。",
      ai_verified: "推荐日常：问题全量留痕，AI 独立判断直接修复并提交复核，停在「已复核」等你查看消除。",
      full_auto: "深度打磨：AI 自判修复并实测复核通过后自动归档（保留历史可重开）；红区安全项仍需人工裁决。",
    };
    const polLabelMap = { approved_only: "已批准", ai_verified: "已复核", full_auto: "全修复" };
    html += '  <div class="gw-ai-actions"><button type="button" class="gw-ai-btn" data-gw-ai-act="toggle-pwd-form" data-gw-human-only="true">修改开发口令</button><button type="button" class="gw-ai-btn" data-gw-ai-act="lock-dev" data-gw-human-only="true">退出开发模式</button></div>';
    html += '  <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--gw-line,#d8e2ec);display:flex;flex-direction:column;gap:6px;">';
    html += '    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span style="font-size:12px;font-weight:600;">AI 自行修复策略</span><span class="gw-ai-tag ' + (autoPol === "approved_only" ? "l1" : "ok") + '">' + esc(polLabelMap[autoPol] || autoPol) + "</span></div>";
    html += '    <div class="gw-ai-actions" style="margin-top:0;">';
    html += '      <button type="button" class="gw-ai-btn ' + (autoPol === "approved_only" ? "primary" : "") + '" data-gw-ai-act="set-dev-autofix-policy" data-gw-human-only="true" data-val="approved_only">已批准</button>';
    html += '      <button type="button" class="gw-ai-btn ' + (autoPol === "ai_verified" ? "primary" : "") + '" data-gw-ai-act="set-dev-autofix-policy" data-gw-human-only="true" data-val="ai_verified">已复核</button>';
    html += '      <button type="button" class="gw-ai-btn ' + (autoPol === "full_auto" ? "primary" : "") + '" data-gw-ai-act="set-dev-autofix-policy" data-gw-human-only="true" data-val="full_auto">全修复</button>';
    html += "    </div>";
    html += '    <div class="gw-ai-sub">' + esc(polDescMap[autoPol] || "") + "</div>";
    const kbSum = st.kbSummary || {};
    const kbTop = Array.isArray(kbSum.topEntries) ? kbSum.topEntries : [];
    html += '    <div style="padding-top:6px;border-top:1px dashed var(--gw-line,#d8e2ec);display:flex;align-items:center;justify-content:space-between;gap:6px;"><span class="gw-ai-sub">避坑与加速知识库：黄金 ' + Number(kbSum.goldenCount || 0) + " · 本机 " + Number(kbSum.localCount || 0) + ' 条</span><button type="button" class="gw-ai-btn" data-gw-ai-act="toggle-kb-list" style="padding:2px 8px;font-size:11px;">' + (ui.showKbList ? "收起词条" : "查看词条") + "</button></div>";
    if (ui.showKbList) {
      html += '    <div style="max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;padding-top:4px;">';
      if (!kbTop.length) html += '<div class="gw-ai-sub">暂无知识库词条</div>';
      for (const ke of kbTop) {
        html += '<div style="padding:5px 7px;border:1px solid var(--gw-line,#d8e2ec);border-radius:6px;font-size:11px;line-height:1.4;"><div style="display:flex;align-items:center;gap:5px;font-weight:600;"><span class="gw-ai-tag ' + (ke.tier === "local" ? "l2" : "ok") + '">' + (ke.tier === "local" ? "本机" : "黄金") + '</span><span>' + esc(ke.module || "general") + '</span></div><div style="margin-top:2px;">' + esc(ke.title || "") + '</div><div class="gw-ai-sub" style="margin-top:1px;">' + esc(ke.rule || "") + "</div></div>";
      }
      html += "    </div>";
    }
    html += "  </div>";
    if (ui.showPwdForm) {
      html += '  <div style="display:flex;flex-direction:column;gap:6px;margin-top:4px;">';
      html += '    <input id="gw-dev-old-pwd" type="password" class="gw-ai-input" value="' + esc(ui.drafts.oldPwd) + '" placeholder="当前开发密码" />';
      html += '    <input id="gw-dev-new-user" type="text" class="gw-ai-input" value="' + esc(ui.drafts.newUser) + '" placeholder="新用户名（留空保持不变）" />';
      html += '    <input id="gw-dev-new-pwd" type="password" class="gw-ai-input" value="' + esc(ui.drafts.newPwd) + '" placeholder="新开发密码（至少 6 位）" />';
      html += '    <div class="gw-ai-actions"><button type="button" class="gw-ai-btn primary" data-gw-ai-act="submit-rotate-pwd">保存新口令（DPAPI 加密）</button></div>';
      html += "  </div>";
    }
    html += "</div>";
    const openCount = issues.filter((x) => x.status !== "fixed" && x.status !== "ignored").length;
    const approvedCnt = issues.filter((x) => x.status === "approved_fix" || x.status === "awaiting_verification" || x.status === "ai_verified").length;
    const closedCount = issues.length - openCount;
    const filteredIssues = issues.filter((x) => {
      if (ui.devFilter === "open") return x.status !== "fixed" && x.status !== "ignored";
      if (ui.devFilter === "approved") return x.status === "approved_fix" || x.status === "awaiting_verification" || x.status === "ai_verified";
      if (ui.devFilter === "closed") return x.status === "fixed" || x.status === "ignored";
      return true;
    });
    const stTextMap = {
      awaiting_user_decision: "待裁决",
      awaiting_subagent_review: "待分析",
      approved_fix: "已批准·AI可修",
      awaiting_verification: "待AI复核",
      ai_verified: "AI已复核·可消除",
      fixed: "已消除",
      deferred: "已延期",
      ignored: "已忽略",
    };
    const sevTextMap = { high: "高", error: "高", medium: "中", warn: "中", low: "低" };
    const catTextMap = {
      bug: "功能缺陷",
      ux: "交互体验",
      performance: "速度效率",
      capability: "使用能力",
      redundancy: "冗余优雅度",
      mcp: "MCP操控",
      data: "数据管理",
    };
    const curPort = window.location.port || "";
    const isNoiseIssue = (x) => {
      if (!x || x.status === "fixed" || x.status === "ignored") return false;
      const msg = String(x.message || x.title || "");
      if (x.kind === "fetch_network") {
        if (/\/api\/(?:gis-v2\/)?tiles\/|\/api\/layer-sources\/tile\/|\/api\/diagnostics\/(?:event|heartbeat)|\/api\/mcp\/bridge\/poll/i.test(msg)) return true;
        const pm = msg.match(/127\.0\.0\.1:(\d+)/);
        if (pm && curPort && pm[1] !== curPort) return true;
      }
      if (x.kind === "unhandled_rejection" && /^Failed to fetch$/i.test(msg.trim())) return true;
      return false;
    };
    const describeIssueCause = (x) => {
      const msg = String(x.message || x.title || "");
      if (x.kind === "fetch_network") {
        if (/\/api\/(?:gis-v2\/)?tiles\//i.test(msg)) return "瓦片取消/中断";
        if (/\/api\/diagnostics\//i.test(msg)) return "诊断上报中断";
        const pm = msg.match(/127\.0\.0\.1:(\d+)/);
        if (pm && curPort && pm[1] !== curPort) return "旧会话端口:" + pm[1];
        return "网络请求失败";
      }
      if (x.kind === "http_5xx") return "后端 5xx";
      if (x.kind === "runtime_error") return "前端脚本报错";
      if (x.kind === "unhandled_rejection") return "异步未捕获";
      return catTextMap[x.category] || x.category || "自检";
    };
    const noiseCount = issues.filter(isNoiseIssue).length;
    html += '<div class="gw-ai-sub" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-weight:600;"><span>持久化开发自检（待处理 ' + openCount + " / 共 " + issues.length + "）</span>";
    if (noiseCount > 0 || openCount > 0) {
      html += '<span style="display:inline-flex;gap:6px;">';
      if (noiseCount > 0) html += '<button type="button" class="gw-ai-btn" style="padding:2px 8px;font-size:11px;" data-gw-ai-act="dev-clean-noise" title="批量忽略历史旧端口、瓦片取消、诊断中断等误报噪声">清理历史噪声 (' + noiseCount + ")</button>";
      if (openCount > 0) html += '<button type="button" class="gw-ai-btn" style="padding:2px 8px;font-size:11px;" data-gw-ai-act="dev-ignore-open" title="将当前全部待处理项标记为已忽略">清空待处理 (' + openCount + ")</button>";
      html += "</span>";
    }
    html += "</div>";
    html += '<div class="gw-gd-filters">';
    html += '  <button type="button" class="gw-gd-filter ' + (ui.devFilter === "open" ? "active" : "") + '" data-gw-ai-act="dev-filter" data-val="open">待处理 (' + openCount + ")</button>";
    html += '  <button type="button" class="gw-gd-filter ' + (ui.devFilter === "approved" ? "active" : "") + '" data-gw-ai-act="dev-filter" data-val="approved">已批准/复核 (' + approvedCnt + ")</button>";
    html += '  <button type="button" class="gw-gd-filter ' + (ui.devFilter === "closed" ? "active" : "") + '" data-gw-ai-act="dev-filter" data-val="closed">已消除/忽略 (' + closedCount + ")</button>";
    html += '  <button type="button" class="gw-gd-filter ' + (ui.devFilter === "all" ? "active" : "") + '" data-gw-ai-act="dev-filter" data-val="all">全部 (' + issues.length + ")</button>";
    html += "</div>";
    if (filteredIssues.length === 0) {
      html += '<div class="gw-ai-empty">当前筛选下暂无自检问题。AI 从速度、效率、功能效果、交互、冗余与优雅度等维度发现的问题都会持久保留在这里。</div>';
    } else {
      html += '<div class="gw-ai-sub">点击任意问题，将在左侧渐出详情面板展示原因、分析建议与裁决操作。</div>';
      html += '<div class="gw-lc-list gw-lc-tall">';
      for (const is of filteredIssues) {
        const isSel = ui.flyoutKind === "dev" && ui.flyoutId === is.id;
        const sevDot = (is.severity === "high" || is.severity === "error") ? "high" : (is.severity === "low" ? "low" : "medium");
        const stCls = (is.status === "fixed" || is.status === "ai_verified" || is.status === "approved_fix") ? "ok" : (is.status === "awaiting_user_decision" || is.status === "awaiting_verification" ? "l2" : "l1");
        const occ = Number(is.occurrences || 1);
        html += '<div class="gw-lc-row ' + (isSel ? "selected" : "") + '" data-gw-ai-act="sel-dev" data-id="' + esc(is.id) + '" title="点击在左侧展开详细原因与操作">';
        html += '  <span class="gw-lc-dot ' + sevDot + '"></span>';
        html += '  <div class="gw-lc-row-main"><div class="gw-lc-row-title">' + esc(is.title || is.kind || "自检问题") + '</div><div class="gw-lc-row-sub">' + esc(describeIssueCause(is)) + (occ > 1 ? " · ×" + occ : "") + " · " + esc(is.source || "web") + "</div></div>";
        html += '  <div class="gw-lc-row-meta"><span class="gw-ai-tag ' + stCls + '">' + esc((is.status === "fixed" && is.autoFixedByAi) ? "已消除·AI自修" : (stTextMap[is.status] || is.status || "")) + "</span></div>";
        html += "</div>";
      }
      html += "</div>";
    }
    return html;
  }

  function renderDrawer() {
    const drawer = document.getElementById("gw-ai-drawer");
    if (!drawer) return;
    drawer.hidden = !ui.open;
    if (!ui.open) return;
    const devOn = isDevActive();
    if (!devOn && ui.tab === "dev") ui.tab = "ops";
    const pendingCnt = ui.state && Array.isArray(ui.state.pendingApprovals) ? ui.state.pendingApprovals.length : 0;
    const devReviewCnt = devOn && ui.state && Array.isArray(ui.state.devIssues)
      ? ui.state.devIssues.filter((x) => x.status === "awaiting_user_decision").length : 0;
    const bodyHtml = ui.tab === "ops" ? renderOpsTab() : (ui.tab === "channel" ? renderChannelTab() : renderDevTab());
    const devTabHtml = devOn
      ? '  <button type="button" class="gw-ai-tab ' + (ui.tab === "dev" ? "active" : "") + '" data-gw-ai-tab="dev">开发自检' + (devReviewCnt > 0 ? '<span class="gw-ai-tab-count">' + devReviewCnt + "</span>" : "") + "</button>"
      : "";
    const nextHtml =
      '<div class="gw-ai-head">' +
      '  <div class="gw-ai-head-title"><span class="gw-ai-dot ' + getStatusClass() + '"></span><span>AI 控制台</span><span class="gw-ai-mode-pill ' + (devOn ? "dev" : "") + '">' + (devOn ? "开发模式" : "用户模式") + "</span></div>" +
      '  <div class="gw-ai-head-actions"><button type="button" class="gw-ai-icon-btn" data-gw-ai-act="to-mini" title="折叠为地图右上角迷你状态条">迷你条</button><button type="button" class="gw-ai-icon-btn" data-gw-ai-act="close-drawer" title="收起 AI 控制台">收起</button></div>' +
      "</div>" +
      '<div class="gw-ai-tabs" role="tablist">' +
      '  <button type="button" class="gw-ai-tab ' + (ui.tab === "ops" ? "active" : "") + '" data-gw-ai-tab="ops">操作与审批' + (pendingCnt > 0 ? '<span class="gw-ai-tab-count">' + pendingCnt + "</span>" : "") + "</button>" +
      '  <button type="button" class="gw-ai-tab ' + (ui.tab === "channel" ? "active" : "") + '" data-gw-ai-tab="channel">通道与数据</button>' +
      devTabHtml +
      "</div>" +
      '<div class="gw-ai-body">' + bodyHtml + "</div>";
    if (nextHtml === ui.lastDrawerHtml) return;
    const prevBody = drawer.querySelector(".gw-ai-body");
    const sameTab = ui.lastDrawerTab === ui.tab;
    const prevScrollTop = (sameTab && prevBody) ? prevBody.scrollTop : 0;
    ui.lastDrawerHtml = nextHtml;
    ui.lastDrawerTab = ui.tab;
    drawer.innerHTML = nextHtml;
    if (sameTab && prevScrollTop > 0) {
      const newBody = drawer.querySelector(".gw-ai-body");
      if (newBody) newBody.scrollTop = prevScrollTop;
    }
    renderFlyout();
  }

  function ensureFlyoutEl() {
    let el = document.getElementById("gw-ai-flyout");
    if (!el) {
      el = document.createElement("aside");
      el.id = "gw-ai-flyout";
      el.className = "gw-ai-flyout-popover";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "详情面板");
      el.hidden = true;
      document.body.appendChild(el);
    }
    return el;
  }

  function renderFlyout() {
    const el = ensureFlyoutEl();
    const drawer = document.getElementById("gw-ai-drawer");
    if (!ui.open || !drawer || drawer.hidden || !ui.flyoutKind || !ui.flyoutId) {
      el.classList.remove("open");
      el.hidden = true;
      ui.lastFlyoutHtml = "";
      return;
    }
    const st = ui.state || {};
    const gd = ui.gwData || {};
    let title = "";
    let body = "";
    let foot = "";

    if (ui.flyoutKind === "dev") {
      const issues = Array.isArray(st.devIssues) ? st.devIssues : [];
      const is = issues.find((x) => x.id === ui.flyoutId);
      if (!is) { ui.flyoutKind = ""; ui.flyoutId = ""; el.classList.remove("open"); el.hidden = true; return; }
      const stTextMap = {
        awaiting_user_decision: "待裁决", awaiting_subagent_review: "待分析",
        approved_fix: "已批准·AI可修", awaiting_verification: "待AI复核",
        ai_verified: "AI已复核·可消除", fixed: "已消除", deferred: "已延期", ignored: "已忽略",
      };
      const sevTextMap = { high: "高", error: "高", medium: "中", warn: "中", low: "低" };
      const catTextMap = { bug: "功能缺陷", ux: "交互体验", performance: "速度效率", capability: "使用能力", redundancy: "冗余优雅度", mcp: "MCP操控", data: "数据管理" };
      const sevCls = (is.severity === "high" || is.severity === "error") ? "l3" : ((is.severity === "low") ? "l0" : "l2");
      const stCls = (is.status === "fixed" || is.status === "ai_verified" || is.status === "approved_fix") ? "ok" : (is.status === "awaiting_user_decision" || is.status === "awaiting_verification" ? "l2" : "l1");
      title = is.title || is.kind || "自检问题详情";
      body += '<div class="gw-ai-row"><span style="display:inline-flex;gap:5px;"><span class="gw-ai-tag ' + sevCls + '">严重度：' + esc(sevTextMap[is.severity] || "中") + '</span><span class="gw-ai-tag ' + stCls + '">' + esc(stTextMap[is.status] || is.status || "") + '</span></span><span class="gw-ai-sub">' + esc(catTextMap[is.category] || is.category || "自检") + "</span></div>";
      body += '<div class="gw-ai-sub" style="line-height:1.55;">' + esc(is.message || "") + "</div>";
      if (is.actual || is.expected) {
        body += '<div class="gw-ai-card">' + (is.actual ? '<div class="gw-ai-sub"><b>实际表现：</b>' + esc(is.actual) + "</div>" : "") + (is.expected ? '<div class="gw-ai-sub"><b>期望表现：</b>' + esc(is.expected) + "</div>" : "") + "</div>";
      }
      if (is.reproSteps) {
        body += '<div class="gw-ai-sub"><b>复现路径：</b>' + esc(is.reproSteps) + "</div>";
      }
      if (is.review) {
        body += '<div class="gw-ai-mono"><b>分析与改进意见</b>（置信度 ' + esc(is.review.confidence || "-") + "）\n分析：" + esc(is.review.rootCause || "") + "\n建议：" + esc(is.review.proposal || "") + (is.review.riskNote ? "\n风险：" + esc(is.review.riskNote) : "") + "</div>";
      }
      const curPol = st.devAutoFixPolicy || (st.devAiAutoFix ? "ai_verified" : "approved_only");
      const fgText = curPol === "full_auto"
        ? "当前策略【全修复】：AI 全量登记留痕、独立判断修复并实测复核通过后自动归档（红区安全项仍强制人工裁决；历史记录随时可退回重查）。"
        : (curPol === "ai_verified"
          ? "当前策略【已复核】：问题全量登记留痕，AI 可独立判断自行修复并提交复核，停留在「已复核」由你查看或确认消除。"
          : "当前策略【已批准】：仅手动点击「批准修复」后 AI 才可修改，修复并复核通过后由你确认消除。");
      body += '<div class="gw-ai-guidance">' + fgText + "</div>";
      if (is.verification) {
        body += '<div class="gw-ai-mono"><b>AI 复核结论：' + (is.verification.verified ? "已通过（可确认消除）" : "未通过（需继续修复）") + "</b>\n依据：" + esc(is.verification.evidence || "") + (is.verification.remainingIssues ? "\n遗留：" + esc(is.verification.remainingIssues) : "") + "</div>";
      }
      body += '<div class="gw-ai-sub">来源：' + esc(is.source || "web") + " · 记录时间：" + esc(fmtTime(is.createdAt)) + "</div>";
      if (is.status === "awaiting_user_decision" || is.status === "awaiting_subagent_review") {
        foot += '<button type="button" class="gw-ai-btn good" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="approved_fix">批准修复</button>';
        foot += '<button type="button" class="gw-ai-btn primary" disabled title="须先批准修复并经接入的 AI 复核通过后方可消除">待AI复核消除</button>';
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="deferred">延期</button>';
        foot += '<button type="button" class="gw-ai-btn danger" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="ignored">忽略</button>';
      } else if (is.status === "approved_fix") {
        foot += '<button type="button" class="gw-ai-btn primary" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="request_verification">提交AI复核</button>';
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="deferred">延期</button>';
        foot += '<button type="button" class="gw-ai-btn danger" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="ignored">忽略</button>';
      } else if (is.status === "awaiting_verification") {
        foot += '<button type="button" class="gw-ai-btn primary" disabled title="等待接入的 AI 调用 gis_dev_verify_fix 完成复核">等待AI复核中…</button>';
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="deferred">延期</button>';
        foot += '<button type="button" class="gw-ai-btn danger" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="ignored">忽略</button>';
      } else if (is.status === "ai_verified") {
        foot += '<button type="button" class="gw-ai-btn good" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="fixed">确认消除</button>';
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="reopen">退回重查</button>';
      } else {
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="dev-decide" data-id="' + esc(is.id) + '" data-val="reopen">重新打开</button>';
      }
    } else if (ui.flyoutKind === "gd") {
      const items = Array.isArray(gd.items) ? gd.items : [];
      const curGd = items.find((x) => x.id === ui.flyoutId);
      if (!curGd) { ui.flyoutKind = ""; ui.flyoutId = ""; el.classList.remove("open"); el.hidden = true; return; }
      const curRec = curGd.state === "recycled";
      title = curGd.name || curGd.id;
      body += '<div class="gw-ai-row"><span class="gw-ai-tag ' + (curRec ? "l2" : (curGd.canDelete ? "l1" : "ok")) + '">' + esc(curGd.lifecycleLabel || (curRec ? "回收站" : (curGd.retain ? "保留" : "可清理"))) + '</span><span class="gw-ai-sub">' + esc(fmtBytes(curGd.bytes || 0)) + "</span></div>";
      body += '<div class="gw-ai-card"><div class="gw-ai-sub"><b>生命周期策略：</b>' + esc(curGd.lifecycleHint || (curGd.retain ? "已保留" : "临时数据，到期自动回收")) + "</div></div>";
      body += '<div class="gw-ai-sub">分桶：' + esc(curGd.bucket || "") + (curGd.memberCount > 1 ? " · " + esc(curGd.memberCount) + " 个伴生文件" : "") + (curGd.linkedIssueId ? " · 关联自检 " + esc(curGd.linkedIssueId) : "") + "</div>";
      if (curGd.path) body += '<div class="gw-ai-mono">' + esc(curGd.path) + "</div>";
      if (!curRec) {
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="gd-retain" data-id="' + esc(curGd.id) + '" data-val="' + (curGd.retain ? "0" : "1") + '">' + (curGd.retain ? "释放为可清理" : "设为手动保留") + "</button>";
        foot += '<button type="button" class="gw-ai-btn danger" data-gw-ai-act="gd-recycle" data-id="' + esc(curGd.id) + '"' + (curGd.locked ? " disabled" : "") + ">移入回收站</button>";
      } else {
        foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="gd-restore" data-id="' + esc(curGd.id) + '">恢复</button>';
        foot += '<button type="button" class="gw-ai-btn danger" data-gw-ai-act="gd-purge" data-id="' + esc(curGd.id) + '">彻底删除</button>';
      }
    } else if (ui.flyoutKind === "act") {
      const acts = Array.isArray(st.activities) ? st.activities : [];
      const curAct = acts.find((x) => x.id === ui.flyoutId);
      if (!curAct) { ui.flyoutKind = ""; ui.flyoutId = ""; el.classList.remove("open"); el.hidden = true; return; }
      const steps = Array.isArray(curAct.rawSteps) ? curAct.rawSteps : [];
      title = curAct.title || "AI 操作详情";
      body += '<div class="gw-ai-row"><span class="gw-ai-tag ' + (curAct.status === "ok" ? "ok" : "err") + '">' + (curAct.status === "ok" ? "成功" : "未完成") + '</span><span class="gw-ai-sub">' + esc(fmtTime(curAct.updatedAt || curAct.time)) + " · " + esc(curAct.durationMs || 0) + "ms</span></div>";
      if (curAct.purpose) body += '<div class="gw-ai-card"><div class="gw-ai-sub"><b>操作目的：</b>' + esc(curAct.purpose) + "</div></div>";
      if (curAct.result) body += '<div class="gw-ai-sub"><b>执行结果：</b>' + esc(curAct.result) + "</div>";
      if (steps.length > 0) {
        body += '<div class="gw-ai-sub" style="font-weight:600;">底层执行明细 (' + steps.length + " 步)</div>";
        body += '<div class="gw-ai-mono">' + steps.slice(0, 30).map((rs, idx) => esc((idx + 1) + ". " + (rs.summary || rs.tool || "") + (rs.durationMs != null ? " (" + rs.durationMs + "ms)" : ""))).join("\n") + "</div>";
      }
      foot += '<button type="button" class="gw-ai-btn" data-gw-ai-act="close-flyout">关闭详情</button>';
    }

    const rect = drawer.getBoundingClientRect();
    el.style.right = Math.max(12, Math.round(window.innerWidth - rect.left + 8)) + "px";
    el.style.top = Math.max(8, Math.round(rect.top + 8)) + "px";
    el.style.bottom = Math.max(8, Math.round(window.innerHeight - rect.bottom + 8)) + "px";

    const nextFlyoutHtml =
      '<div class="gw-ai-flyout-head"><div class="gw-ai-flyout-title" title="' + esc(title) + '">' + esc(title) + '</div><button type="button" class="gw-ai-icon-btn" data-gw-ai-act="close-flyout" title="关闭详情 (Esc)">×</button></div>' +
      '<div class="gw-ai-flyout-body">' + body + "</div>" +
      (foot ? '<div class="gw-ai-flyout-foot">' + foot + "</div>" : "");

    if (el.hidden || nextFlyoutHtml !== ui.lastFlyoutHtml) {
      ui.lastFlyoutHtml = nextFlyoutHtml;
      el.innerHTML = nextFlyoutHtml;
    }
    if (el.hidden) {
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add("open"));
    } else {
      el.classList.add("open");
    }
  }

  function openDevModal() {
    const scrim = document.getElementById("gw-dev-modal-scrim");
    if (!scrim) return;
    const errEl = document.getElementById("gw-dev-modal-err");
    const uEl = document.getElementById("gw-dev-username");
    const pEl = document.getElementById("gw-dev-password");
    if (errEl) errEl.textContent = "";
    if (uEl && !uEl.value) uEl.value = "admin";
    if (pEl) pEl.value = "";
    scrim.hidden = false;
    setTimeout(() => (pEl || uEl)?.focus(), 30);
  }
  function closeDevModal() {
    const scrim = document.getElementById("gw-dev-modal-scrim");
    if (scrim) scrim.hidden = true;
  }

  async function submitDevUnlock() {
    const uEl = document.getElementById("gw-dev-username");
    const pEl = document.getElementById("gw-dev-password");
    const errEl = document.getElementById("gw-dev-modal-err");
    const username = (uEl?.value || "").trim();
    const password = pEl?.value || "";
    if (!username || !password) { if (errEl) errEl.textContent = "请输入开发用户名和密码"; return; }
    const subBtn = document.getElementById("gw-dev-modal-submit");
    if (subBtn && subBtn.disabled) return;
    if (subBtn) { subBtn.disabled = true; subBtn.textContent = "验证中…"; }
    let r;
    try { r = await gwFetch("/api/dev-mode/unlock", "POST", { username, password }); }
    finally { if (subBtn) { subBtn.disabled = false; subBtn.textContent = "验证并解锁"; } }
    if (r.ok && r.data && r.data.ok) {
      closeDevModal();
      ui.state = ui.state || {};
      ui.state.mode = Object.assign({}, ui.state.mode || {}, { mode: "dev", unlocked: true });
      ui.open = true;
      ui.tab = "dev";
      renderHeaderControls(); renderDrawer(); renderFlyout(); renderMiniPill();
      notify("已解锁开发模式（持续保持，不自动断连）");
      await refreshState(false);
    } else if (errEl) {
      errEl.textContent = (r.data && r.data.error) || "开发模式验证失败";
    }
  }

  async function reportDevAnomaly(kind, title, message, extra) {
    if (!isDevActive()) return;
    const key = kind + "::" + title + "::" + String(message || "").slice(0, 120);
    const now = Date.now();
    if (now - (ui.recentIssueKeys.get(key) || 0) < 10000) return;
    ui.recentIssueKeys.set(key, now);
    await gwFetch("/api/mcp/dev-issue/report", "POST", {
      kind, source: "web.probe", title,
      message: String(message || "").slice(0, 800),
      extra: extra || {}, snapshot: buildSnapshot(),
    });
  }

  function isSameOriginApiUrl(urlStr) {
    if (!urlStr) return false;
    if (urlStr.startsWith("/api/")) return true;
    try {
      const u = new URL(urlStr, window.location.origin);
      return u.origin === window.location.origin && u.pathname.startsWith("/api/");
    } catch (_) {
      return false;
    }
  }

  function isBenignNetworkOrAbort(err, init, urlStr) {
    if (ui.pageUnloading) return true;
    if (init && init.signal && init.signal.aborted) return true;
    const name = String(err?.name || "");
    const msg = String(err?.message || err || "");
    if (name === "AbortError" || /abort(ed)?/i.test(msg)) return true;
    if (urlStr && !isSameOriginApiUrl(urlStr)) return true;
    if (urlStr && (urlStr.includes("/api/diagnostics/heartbeat") || urlStr.includes("/api/diagnostics/event") || urlStr.includes("/api/mcp/bridge/poll") || urlStr.includes("/api/tiles/") || urlStr.includes("/api/gis-v2/tiles/") || urlStr.includes("/api/layer-sources/tile/"))) {
      if (/failed to fetch|networkerror|load failed|abort/i.test(msg)) return true;
    }
    return false;
  }

  function syncDevProbeState() {
    if (!isDevActive() || ui.devProbeInstalled) return;
    ui.devProbeInstalled = true;
    window.addEventListener("beforeunload", () => { ui.pageUnloading = true; });
    window.addEventListener("pagehide", () => { ui.pageUnloading = true; });
    window.addEventListener("error", (ev) => {
      if (!isDevActive() || ui.pageUnloading) return;
      reportDevAnomaly("runtime_error", "前端脚本异常", ev.message || "Script error", { filename: ev.filename || "", lineno: ev.lineno || 0 });
    });
    window.addEventListener("unhandledrejection", (ev) => {
      if (!isDevActive() || ui.pageUnloading) return;
      if (isBenignNetworkOrAbort(ev.reason, null, "")) return;
      const msg = ev.reason ? (ev.reason.message || String(ev.reason)) : "Promise rejected";
      const stack = String(ev.reason?.stack || "").slice(0, 500);
      if (/^(?:TypeError:\s*)?(?:Failed to fetch|Load failed|NetworkError)/i.test(msg)) {
        if (document.visibilityState === "hidden" || ui.pageUnloading || navigator.onLine === false) return;
        if (!stack || (!stack.includes(window.location.origin) && !/\/(?:web|plugins|extensions)\//i.test(stack))) return;
      }
      reportDevAnomaly("unhandled_rejection", "未捕获异步异常", msg, stack ? { stack } : {});
    });
    const origFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      const urlStr = typeof input === "string" ? input : (input && input.url ? input.url : "");
      try {
        const res = await origFetch(input, init);
        if (isDevActive() && !ui.pageUnloading && res.status >= 500 && isSameOriginApiUrl(urlStr) && !urlStr.includes("/api/mcp/dev-issue/report")) {
          const ep = urlStr.split("?")[0].slice(0, 80);
          reportDevAnomaly("http_5xx", "后端接口 5xx: " + ep, urlStr + " -> HTTP " + res.status, { url: urlStr, status: res.status });
        }
        return res;
      } catch (err) {
        if (isDevActive() && !urlStr.includes("/api/mcp/dev-issue/report") && !isBenignNetworkOrAbort(err, init, urlStr)) {
          const ep = urlStr.split("?")[0].slice(0, 80);
          reportDevAnomaly("fetch_network", "网络请求失败: " + ep, urlStr + " -> " + (err?.message || err), { url: urlStr });
        }
        throw err;
      }
    };
  }

  async function handleAction(act, btn) {
    const id = btn.getAttribute("data-id") || "";
    const val = btn.getAttribute("data-val") || "";
    if (act === "close-drawer") { ui.open = false; ui.flyoutKind = ""; ui.flyoutId = ""; renderHeaderControls(); renderDrawer(); renderFlyout(); renderMiniPill(); return; }
    if (act === "to-mini") { ui.open = false; ui.mini = true; renderHeaderControls(); renderDrawer(); renderMiniPill(); return; }
    if (act === "expand-mini") { ui.mini = false; ui.open = true; renderHeaderControls(); renderDrawer(); renderMiniPill(); await refreshState(ui.tab === "channel"); return; }
    if (act === "close-mini") { ui.mini = false; renderMiniPill(); return; }
    if (act === "open-dev-modal") { openDevModal(); return; }
    if (act === "lock-dev") { await gwFetch("/api/dev-mode/lock", "POST", {}); ui.state = ui.state || {}; ui.state.mode = Object.assign({}, ui.state.mode || {}, { mode: "user", unlocked: false }); if (ui.tab === "dev") ui.tab = "ops"; ui.flyoutKind = ""; ui.flyoutId = ""; renderHeaderControls(); renderDrawer(); renderFlyout(); renderMiniPill(); notify("已切回用户模式"); await refreshState(false); return; }
    if (act === "set-pacing") { const r = await gwFetch("/api/mcp/pacing", "POST", { pacing: val }); const actual = typeof r.data === "string" ? r.data : (r.data?.pacing || ""); if (!(r.ok && r.data?.ok !== false) || actual !== val) notify(r.data?.error || ("切换执行节奏未生效（后端返回：" + (actual || r.status) + "，请重启工作站）"), true); else notify("执行节奏已切换为：" + ({ fast: "极速", demo: "演示", optimize: "优化（深度推演自检）" }[actual] || actual)); await refreshState(false); return; }
    if (act === "emergency-stop") { await gwFetch("/api/mcp/emergency-stop", "POST", { reason: "用户在 AI 控制台触发紧急停止" }); notify("已触发紧急停止，所有挂起审批已中止", true); await refreshState(false); return; }
    if (act === "approve" || act === "reject") {
      const ok = act === "approve";
      const r = await gwFetch("/api/mcp/approve", "POST", { id, approve: ok, reason: ok ? "用户同意" : "用户拒绝" });
      if (r.ok && r.data?.ok) notify(ok ? "已放行该 AI 操作" : "已阻止该 AI 操作"); else notify(r.data?.error || "审批处理失败", true);
      await refreshState(false); return;
    }
    if (act === "copy-url") { await copyText(val, " MCP 地址"); return; }
    if (act === "copy-token") { await copyText(ui.state?.mcpToken || "", " Bearer Token"); return; }
    if (act === "toggle-token") { ui.showToken = !ui.showToken; renderDrawer(); return; }
    if (act === "rotate-token") { const r = await gwFetch("/api/mcp/token/rotate", "POST", {}); if (r.ok && r.data?.ok) notify("已重置 MCP Bearer Token"); await refreshState(false); return; }
    if (act === "ts-install") {
      ui.loadingAction = "ts-install"; ui.loadingText = "正在启动内置 Tailscale 安装程序（请留意系统 UAC 确认）..."; ui.tsFeedback = null; renderDrawer();
      const r = await gwFetch("/api/tailscale/install", "POST", {});
      if (!(r.ok && r.data?.ok)) {
        ui.loadingAction = ""; ui.loadingText = "";
        ui.tsFeedback = { ok: false, text: r.data?.error || "Tailscale 安装启动失败" };
        notify(ui.tsFeedback.text, true);
        await refreshState(true); return;
      }
      if (r.data.alreadyInstalled) {
        ui.loadingAction = ""; ui.loadingText = "";
        ui.tsFeedback = { ok: true, text: "本机已安装 Tailscale，已自动切换到隧道管理视图" };
        notify(ui.tsFeedback.text, false);
        await refreshState(true); return;
      }
      // Start automatic install-completion watcher so UI auto-transitions once installed
      ui.tsWatchActive = true;
      const t0 = Date.now();
      const maxWaitMs = 180000;
      ui.loadingText = "Tailscale 安装程序已启动，正在自动检测安装进度（完成后自动切换页面）...";
      renderDrawer();
      (async () => {
        try {
          while (ui.tsWatchActive && (Date.now() - t0) < maxWaitMs) {
            await new Promise((res) => setTimeout(res, 2000));
            const stResp = await gwFetch("/api/tailscale/status", "GET");
            if (stResp.ok && stResp.data) {
              ui.tailscale = stResp.data;
              if (stResp.data.installed) {
                ui.tsWatchActive = false;
                ui.loadingAction = "";
                ui.loadingText = "";
                const readyMsg = stResp.data.loggedIn
                  ? "Tailscale 安装完成且已登录，可直接点击「开启 MCP 隧道」"
                  : "Tailscale 安装完成！已自动切换页面，请点击「登录 Tailscale」";
                ui.tsFeedback = { ok: true, text: readyMsg };
                notify(readyMsg, false);
                renderDrawer();
                return;
              }
            }
            const sec = Math.floor((Date.now() - t0) / 1000);
            ui.loadingText = "Tailscale 正在安装中（已等待 " + sec + "s，完成后将自动切换页面）...";
            renderDrawer();
          }
        } finally {
          if (ui.tsWatchActive) {
            ui.tsWatchActive = false;
            ui.loadingAction = "";
            ui.loadingText = "";
            ui.tsFeedback = { ok: false, text: "等待安装超时（3 分钟），如安装器仍在运行，完成后点击「刷新」即可" };
            renderDrawer();
          }
        }
      })();
      return;
    }
    if (act === "ts-login") {
      ui.loadingAction = "ts-login"; ui.loadingText = "正在获取 Tailscale 登录授权链接..."; ui.tsFeedback = null; renderDrawer();
      const r = await gwFetch("/api/tailscale/login", "POST", {}); ui.loadingAction = ""; ui.loadingText = "";
      if (r.ok && r.data?.ok) { ui.lastAuthUrl = r.data.authUrl || ""; ui.tsFeedback = { ok: true, text: r.data.loggedIn ? "Tailscale 已登录" : "已获取登录链接，请在浏览器中完成授权" }; }
      else ui.tsFeedback = { ok: false, text: r.data?.error || "获取 Tailscale 登录链接失败" };
      notify(ui.tsFeedback.text, !ui.tsFeedback.ok);
      await refreshState(true); return;
    }
    if (act === "copy-auth-url") { await copyText(ui.lastAuthUrl, " Tailscale 登录链接"); return; }
    if (act === "ts-serve-on" || act === "ts-serve-off") {
      const enabled = act === "ts-serve-on";
      ui.loadingAction = act; ui.loadingText = enabled ? "正在开启公网+内网 MCP 隧道（Funnel :8443）..." : "正在关闭 MCP 隧道..."; ui.tsFeedback = null; renderDrawer();
      const r = await gwFetch("/api/tailscale/serve", "POST", { enabled }); ui.loadingAction = ""; ui.loadingText = "";
      if (r.ok && r.data?.ok) {
        ui.tsFeedback = { ok: true, text: r.data.message || (enabled ? "MCP 隧道已开启" : "MCP 隧道已关闭") };
      } else {
        ui.tsFeedback = { ok: false, text: r.data?.error || (enabled ? "开启 MCP 隧道失败" : "关闭 MCP 隧道失败") };
      }
      notify(ui.tsFeedback.text, !ui.tsFeedback.ok);
      await refreshState(true); return;
    }
    if (act === "ts-check-update") {
      ui.loadingAction = "ts-check-update"; ui.loadingText = "正在检查 Tailscale 官方稳定版更新..."; ui.tsFeedback = null; renderDrawer();
      const r = await gwFetch("/api/tailscale/check-update", "POST", {}); ui.loadingAction = ""; ui.loadingText = "";
      ui.lastUpdateInfo = r.data || null;
      if (r.ok && r.data?.ok) {
        const msg = r.data.updateAvailable ? ("发现新版本 " + r.data.latestVersion + "，可点击「在线更新」") : ("当前已是最新稳定版 (" + (r.data.latestVersion || r.data.version || "") + ")");
        ui.tsFeedback = { ok: true, text: msg };
      } else {
        ui.tsFeedback = { ok: false, text: r.data?.error || "检查更新失败" };
      }
      notify(ui.tsFeedback.text, !ui.tsFeedback.ok);
      renderDrawer(); return;
    }
    if (act === "ts-apply-update") {
      ui.loadingAction = "ts-apply-update"; ui.loadingText = "正在下载并原位更新 Tailscale，请稍候..."; ui.tsFeedback = null; renderDrawer();
      const r = await gwFetch("/api/tailscale/apply-update", "POST", {}); ui.loadingAction = ""; ui.loadingText = "";
      ui.tsFeedback = r.ok && r.data?.ok ? { ok: true, text: r.data.message || "Tailscale 更新已启动" } : { ok: false, text: r.data?.error || "更新失败" };
      notify(ui.tsFeedback.text, !ui.tsFeedback.ok);
      await refreshState(true); return;
    }
    if (act === "gd-filter") {
      ui.gdFilter = val || "all"; renderDrawer(); return;
    }
    if (act === "gd-toggle-item") {
      if (ui.selectedGdIds.has(id)) ui.selectedGdIds.delete(id); else ui.selectedGdIds.add(id);
      renderDrawer(); return;
    }
    if (act === "gd-toggle-all") {
      const allItems = Array.isArray(ui.gwData?.items) ? ui.gwData.items : [];
      const filtered = allItems.filter((it) => {
        if (ui.gdFilter === "disposable") return it.state !== "recycled" && !it.retain;
        if (ui.gdFilter === "retained") return it.state !== "recycled" && !!it.retain;
        if (ui.gdFilter === "recycled") return it.state === "recycled";
        return true;
      });
      const allSel = filtered.length > 0 && filtered.every((it) => ui.selectedGdIds.has(it.id));
      for (const it of filtered) { if (allSel) ui.selectedGdIds.delete(it.id); else ui.selectedGdIds.add(it.id); }
      renderDrawer(); return;
    }
    if (act === "gd-batch") {
      const allItems = Array.isArray(ui.gwData?.items) ? ui.gwData.items : [];
      const selected = allItems.filter((it) => ui.selectedGdIds.has(it.id));
      let okCnt = 0, failCnt = 0;
      for (const it of selected) {
        let r = null;
        if (val === "retain" && it.state !== "recycled") r = await gwFetch("/api/gw-data/retain", "POST", { id: it.id, retain: true });
        else if (val === "disposable" && it.state !== "recycled") r = await gwFetch("/api/gw-data/retain", "POST", { id: it.id, retain: false });
        else if (val === "recycle" && it.state !== "recycled") r = await gwFetch("/api/gw-data/recycle", "POST", { id: it.id });
        else if (val === "restore" && it.state === "recycled") r = await gwFetch("/api/gw-data/restore", "POST", { id: it.id });
        else if (val === "purge" && it.state === "recycled") r = await gwFetch("/api/gw-data/purge", "POST", { id: it.id });
        if (r) { if (r.ok && r.data?.ok) okCnt++; else failCnt++; }
      }
      ui.selectedGdIds.clear();
      notify("批量操作完成：成功 " + okCnt + " 项" + (failCnt > 0 ? ("，失败 " + failCnt + " 项") : ""), failCnt > 0 && okCnt === 0);
      await refreshState(true); return;
    }
    if (act === "gd-cleanup") { const r = await gwFetch("/api/gw-data/cleanup", "POST", { forceAllDisposable: true }); if (r.ok && r.data?.ok) notify("清理完成：释放 " + fmtBytes(r.data.freedBytes || 0)); await refreshState(true); return; }
    if (act === "gd-retain") { await gwFetch("/api/gw-data/retain", "POST", { id, retain: val === "1" }); await refreshState(true); return; }
    if (act === "gd-recycle") { const r = await gwFetch("/api/gw-data/recycle", "POST", { id }); if (!r.ok) notify(r.data?.error || "移入回收站失败", true); await refreshState(true); return; }
    if (act === "gd-restore") { await gwFetch("/api/gw-data/restore", "POST", { id }); await refreshState(true); return; }
    if (act === "gd-purge") { await gwFetch("/api/gw-data/purge", "POST", { id }); await refreshState(true); return; }
    if (act === "refresh-channel") { await refreshState(true); return; }
    if (act === "trust-add") {
      const inp = document.getElementById("gw-ai-trust-input");
      const p = (inp?.value || "").trim();
      if (!p) return;
      const r = await gwFetch("/api/gw-data/trust/add", "POST", { path: p });
      if (r.ok && r.data?.ok) { ui.drafts.trustInput = ""; if (inp) inp.value = ""; notify("已添加外部授权目录"); } else notify(r.data?.error || "添加目录失败", true);
      await refreshState(true); return;
    }
    if (act === "trust-remove") { await gwFetch("/api/gw-data/trust/remove", "POST", { path: val }); notify("已移除外部授权目录"); await refreshState(true); return; }
    if (act === "toggle-pwd-form") { ui.showPwdForm = !ui.showPwdForm; renderDrawer(); return; }
    if (act === "toggle-kb-list") { ui.showKbList = !ui.showKbList; renderDrawer(); return; }
    if (act === "submit-rotate-pwd") {
      const currentPassword = document.getElementById("gw-dev-old-pwd")?.value || "";
      const newUsername = (document.getElementById("gw-dev-new-user")?.value || "").trim();
      const newPassword = document.getElementById("gw-dev-new-pwd")?.value || "";
      const r = await gwFetch("/api/dev-mode/rotate", "POST", { currentPassword, newUsername, newPassword });
      if (r.ok && r.data?.ok) { ui.showPwdForm = false; ui.drafts.oldPwd = ""; ui.drafts.newUser = ""; ui.drafts.newPwd = ""; notify("开发模式口令已更新并加密保存"); await refreshState(false); }
      else notify(r.data?.error || "更新口令失败", true);
      return;
    }
    if (act === "close-flyout") {
      ui.flyoutKind = "";
      ui.flyoutId = "";
      renderDrawer();
      renderFlyout();
      return;
    }
    if (act === "sel-act") {
      if (ui.flyoutKind === "act" && ui.flyoutId === id) { ui.flyoutKind = ""; ui.flyoutId = ""; }
      else { ui.flyoutKind = "act"; ui.flyoutId = id; ui.selectedActId = id; }
      renderDrawer();
      renderFlyout();
      return;
    }
    if (act === "sel-gd") {
      if (ui.flyoutKind === "gd" && ui.flyoutId === id) { ui.flyoutKind = ""; ui.flyoutId = ""; }
      else { ui.flyoutKind = "gd"; ui.flyoutId = id; ui.selectedGdDetailId = id; }
      renderDrawer();
      renderFlyout();
      return;
    }
    if (act === "sel-dev") {
      if (ui.flyoutKind === "dev" && ui.flyoutId === id) { ui.flyoutKind = ""; ui.flyoutId = ""; }
      else { ui.flyoutKind = "dev"; ui.flyoutId = id; ui.selectedDevId = id; }
      renderDrawer();
      renderFlyout();
      return;
    }
    if (act === "dev-filter") {
      ui.devFilter = val || "open";
      renderDrawer();
      return;
    }
    if (act === "set-dev-autofix-policy" || act === "toggle-dev-autofix") {
      const payload = act === "set-dev-autofix-policy" ? { policy: val } : { enabled: val === "1" };
      const r = await gwFetch("/api/mcp/dev-issue/auto-fix", "POST", payload);
      const lbl = { approved_only: "已批准（严格手动门禁）", ai_verified: "已复核（AI自修留痕待确认）", full_auto: "全修复（AI自修复核自动归档）" };
      if (r.ok && r.data?.ok) notify("AI 自行修复策略已切换为：" + (lbl[r.data.devAutoFixPolicy] || val));
      else notify(r.data?.error || (r.status === 404 ? "当前后台尚未加载该接口，请重启工作站后生效" : "切换失败"), true);
      await refreshState(false);
      return;
    }
    if (act === "dev-decide") {
      const r = await gwFetch("/api/mcp/dev-issue/decide", "POST", { id, decision: val });
      if (r.ok && r.data?.ok) notify("已更新问题状态：" + val); else notify(r.data?.error || "裁决失败", true);
      await refreshState(false);
      return;
    }
    if (act === "dev-clean-noise" || act === "dev-ignore-open") {
      const all = (ui.state && Array.isArray(ui.state.devIssues)) ? ui.state.devIssues : [];
      const curPort = window.location.port || "";
      const targets = all.filter((x) => {
        if (!x || x.status === "fixed" || x.status === "ignored") return false;
        if (act === "dev-ignore-open") return true;
        const msg = String(x.message || x.title || "");
        if (x.kind === "fetch_network") {
          if (/\/api\/(?:gis-v2\/)?tiles\/|\/api\/layer-sources\/tile\/|\/api\/diagnostics\/(?:event|heartbeat)|\/api\/mcp\/bridge\/poll/i.test(msg)) return true;
          const pm = msg.match(/127\.0\.0\.1:(\d+)/);
          if (pm && curPort && pm[1] !== curPort) return true;
        }
        return x.kind === "unhandled_rejection" && /^Failed to fetch$/i.test(msg.trim());
      });
      if (!targets.length) { notify("没有可清理的待处理项"); return; }
      let okCnt = 0;
      const note = act === "dev-clean-noise" ? "批量清理历史瓦片中断/旧会话端口误报噪声" : "开发者一键忽略待处理自检项";
      for (const item of targets) {
        const r = await gwFetch("/api/mcp/dev-issue/decide", "POST", { id: item.id, decision: "ignored", note });
        if (r.ok && r.data?.ok) okCnt++;
      }
      ui.flyoutKind = ""; ui.flyoutId = "";
      notify("已批量清理 " + okCnt + " / " + targets.length + " 条自检记录");
      await refreshState(false);
      return;
    }
  }

  function bindEvents() {
    document.addEventListener("click", (ev) => {
      const modeBtn = ev.target.closest(".gw-mode-opt");
      if (modeBtn) {
        const target = modeBtn.getAttribute("data-gw-mode");
        if (target === "dev" && !isDevActive()) openDevModal();
        else if (target === "user" && isDevActive()) handleAction("lock-dev", modeBtn);
        return;
      }
      const openBtn = ev.target.closest("#gw-ai-open-btn");
      if (openBtn) {
        ui.open = !ui.open;
        if (ui.open) ui.mini = false;
        else { ui.flyoutKind = ""; ui.flyoutId = ""; }
        renderHeaderControls(); renderDrawer(); renderFlyout(); renderMiniPill();
        if (ui.open) refreshState(true);
        return;
      }
      const tabBtn = ev.target.closest("[data-gw-ai-tab]");
      if (tabBtn) {
        ui.tab = tabBtn.getAttribute("data-gw-ai-tab") || "ops";
        ui.flyoutKind = ""; ui.flyoutId = "";
        renderDrawer(); renderFlyout();
        if (ui.tab === "channel") refreshState(true);
        return;
      }
      const actBtn = ev.target.closest("[data-gw-ai-act]");
      if (actBtn) { handleAction(actBtn.getAttribute("data-gw-ai-act"), actBtn); return; }
      if (ev.target.closest("#gw-dev-modal-close") || ev.target.closest("#gw-dev-modal-cancel")) { closeDevModal(); return; }
      if (ev.target.closest("#gw-dev-modal-submit")) { submitDevUnlock(); return; }
    });
    document.addEventListener("input", (ev) => {
      const t = ev.target;
      if (!t || !t.id) return;
      if (t.id === "gw-ai-trust-input") ui.drafts.trustInput = t.value;
      else if (t.id === "gw-dev-old-pwd") ui.drafts.oldPwd = t.value;
      else if (t.id === "gw-dev-new-user") ui.drafts.newUser = t.value;
      else if (t.id === "gw-dev-new-pwd") ui.drafts.newPwd = t.value;
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && ui.flyoutKind && ui.flyoutId) {
        const scrim0 = document.getElementById("gw-dev-modal-scrim");
        if (!scrim0 || scrim0.hidden) {
          ev.preventDefault();
          ui.flyoutKind = ""; ui.flyoutId = "";
          renderDrawer(); renderFlyout();
          return;
        }
      }
      const scrim = document.getElementById("gw-dev-modal-scrim");
      if (!scrim || scrim.hidden) return;
      if (ev.key === "Escape") { ev.preventDefault(); closeDevModal(); }
      else if (ev.key === "Enter") { ev.preventDefault(); submitDevUnlock(); }
    });
  }

  function init() {
    bindEvents();
    ui.pollTimer = setInterval(() => { if (isWorkspaceReady()) refreshState(false, true); }, POLL_STATE_MS);
    startBridgeLoop();
    setTimeout(() => { if (isWorkspaceReady()) refreshState(false); }, 800);
  }

  window.GWAIConsole = {
    open: () => { ui.open = true; ui.mini = false; refreshState(true); },
    close: () => { ui.open = false; renderHeaderControls(); renderDrawer(); },
    refresh: () => refreshState(true),
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();