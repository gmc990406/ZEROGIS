/* ZEROGIS Right Dock Panel Manager (GWRightDock)
   - Bound per map document (GWDocuments.activeId), matching left-dock behavior.
   - Only shows currently opened/activated panels as tabs (left label: "详情" + dropdown switcher).
   - Dropdown menu shows ONLY opened panels (no "可打开面板" list).
   - Hide button (#right-collapse): hides dock with delayed resource release (3 min idle).
   - Close button (#right-close-all): immediately closes & releases all panel resources for current document.
   - #toggle-right in document-tabs: visible ONLY when current document has hidden right panels. */
(() => {
  "use strict";
  if (window.GWRightDock) return;

  const DELAYED_RELEASE_MS = 180000;
  const g = () => window.GeoWorkspace;
  const st = () => g()?.state;
  const currentDocId = () => window.GWDocuments?.activeId || "default";
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const registry = new Map();
  const docStates = new Map();
  let menuOpen = false;
  let mounted = false;

  function stateFor(docId = currentDocId()) {
    const key = String(docId || "default");
    let ds = docStates.get(key);
    if (!ds) {
      ds = { openIds: [], activeId: null, hidden: true, releaseTimer: 0 };
      docStates.set(key, ds);
    }
    return ds;
  }

  function register(def) {
    if (!def || !def.id) return;
    registry.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      desc: def.desc || "",
      onRender: def.onRender || null,
      onHide: def.onHide || null,
      onRelease: def.onRelease || null
    });
    if (menuOpen) renderMenu();
  }

  const LEGACY_PANEL_IDS = new Set(["details", "symbol", "quality"]);
  const PANEL_TO_COMMAND = {
    "editor-attr": "gis.ref-editor.g2-a2",
    "editor-create": "gis.ref-editor.g3-a1",
    "editor-modify": "gis.ref-editor.g3-a2",
    "editor-vertices": "gis.ref-editor.g4-a1",
    "editor-reshape": "gis.ref-editor.g4-a2",
    "editor-merge": "gis.ref-editor.g4-a3",
    "editor-divide": "gis.ref-editor.g4-a4",
    "editor-replace": "gis.ref-editor.g4-a5",
    "editor-move-to": "gis.ref-editor.g5-a2",
    "editor-align": "gis.ref-editor.g5-a3",
    "editor-transform": "gis.ref-editor.g5-a6"
  };

  function syncActivePanelCommand() {
    if (!window.GWInteraction?.panel) return;
    const ds = stateFor();
    const dock = $("right-dock");
    const visible = Boolean(dock && !dock.hidden && !ds.hidden && ds.activeId && ds.openIds.includes(ds.activeId));
    const activeCmd = visible ? PANEL_TO_COMMAND[ds.activeId] : null;
    for (const cmd of Object.values(PANEL_TO_COMMAND)) {
      window.GWInteraction.panel(cmd, cmd === activeCmd);
    }
  }

  function registerBuiltinPanels() {
    register({
      id: "editor-attr",
      title: "要素属性",
      desc: "选中要素属性与几何节点检查",
      onRender: () => window.GWEditorAttributes?.renderPanel?.(),
      onHide: () => window.GWEditorAttributes?.onHide?.(),
      onRelease: docId => window.GWEditorAttributes?.onRelease?.(docId)
    });
    register({
      id: "manage",
      title: "卷帘对比",
      desc: "图层卷帘与多屏对比",
      onRender: () => window.GWMapTools?.renderPanel?.(),
      onHide: null,
      onRelease: null
    });
  }

  function cancelDelayedRelease(ds) {
    if (ds?.releaseTimer) {
      clearTimeout(ds.releaseTimer);
      ds.releaseTimer = 0;
    }
  }

  function scheduleDelayedRelease(docId, ds) {
    cancelDelayedRelease(ds);
    if (!ds.openIds.length) return;
    ds.releaseTimer = setTimeout(() => {
      ds.releaseTimer = 0;
      if (ds.hidden && ds.openIds.length) {
        closeAllForDoc(docId, { silent: true });
      }
    }, DELAYED_RELEASE_MS);
  }

  function syncToggleButton() {
    const ds = stateFor();
    const toggleBtn = $("toggle-right");
    if (!toggleBtn) return;
    const hasHiddenPanels = Boolean(ds.hidden && ds.openIds.length > 0);
    toggleBtn.hidden = !hasHiddenPanels;
    toggleBtn.title = hasHiddenPanels
      ? `恢复已隐藏的详情面板（${ds.openIds.length} 个）`
      : "显示右侧详情面板";
  }

  function mountChrome() {
    if (mounted) return;
    const dock = $("right-dock");
    if (!dock) return;
    mounted = true;

    const oldHead = dock.querySelector(".dock-head");
    const bar = document.createElement("div");
    bar.className = "rdock-bar";
    bar.id = "rdock-bar";
    bar.innerHTML = `
      <span class="rdock-brand">
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 9h5M13 13h5"/></svg>
        <span>详情</span>
      </span>
      <div class="rdock-tabs" id="rdock-tabs" role="tablist" aria-label="已打开的右侧详情面板"></div>
      <button type="button" class="rdock-menu-btn" id="rdock-menu-btn" aria-label="切换已打开的详情面板" data-gw-tip-title="切换详情面板" aria-label="切换已打开的详情面板" aria-haspopup="menu" aria-expanded="false">
        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="rdock-actions">
        <button type="button" class="rdock-action-btn" id="right-collapse" aria-label="隐藏右侧面板" data-gw-tip-title="隐藏右侧面板" data-gw-tip-desc="保留状态并延迟释放资源" aria-label="隐藏右侧面板">
          <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/><path d="m10 9 3 3-3 3"/></svg>
        </button>
        <button type="button" class="rdock-action-btn rdock-close-all" id="right-close-all" aria-label="关闭右侧面板" data-gw-tip-title="关闭右侧面板" data-gw-tip-desc="完全释放资源" aria-label="关闭右侧面板并释放资源">
          <svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
    `;
    if (oldHead) oldHead.replaceWith(bar);
    else dock.prepend(bar);

    const menu = document.createElement("section");
    menu.id = "rdock-menu";
    menu.className = "rdock-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "切换已打开的右侧详情面板");
    menu.innerHTML = `
      <div class="rdock-menu-title">切换当前详情面板</div>
      <input type="search" id="rdock-menu-search" class="rdock-menu-search" placeholder="输入面板名立即筛选…" aria-label="搜索已打开面板"/>
      <div class="rdock-menu-list" id="rdock-menu-list"></div>
    `;
    dock.append(menu);

    const tabsEl = $("rdock-tabs");
    tabsEl?.addEventListener("wheel", e => {
      if (tabsEl.scrollWidth <= tabsEl.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        tabsEl.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    tabsEl?.addEventListener("click", e => {
      const closeBtn = e.target.closest("[data-rdock-close]");
      if (closeBtn) {
        e.stopPropagation();
        closePanel(closeBtn.dataset.rdockClose);
        return;
      }
      const tab = e.target.closest("[data-rdock-tab]");
      if (tab) {
        openPanel(tab.dataset.rdockTab);
      }
    });

    $("rdock-menu-btn")?.addEventListener("click", e => {
      e.stopPropagation();
      toggleMenu();
    });

    $("rdock-menu-search")?.addEventListener("input", () => renderMenu());

    $("rdock-menu-list")?.addEventListener("click", e => {
      const closeBtn = e.target.closest("[data-rdock-menu-close]");
      if (closeBtn) {
        e.stopPropagation();
        closePanel(closeBtn.dataset.rdockMenuClose);
        renderMenu();
        return;
      }
      const row = e.target.closest("[data-rdock-menu-open]");
      if (row) {
        const id = row.dataset.rdockMenuOpen;
        closeMenu();
        openPanel(id);
      }
    });

    $("right-collapse")?.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      hide();
    });

    $("right-close-all")?.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      closeAll();
    });

    const toggleBtn = $("toggle-right");
    if (toggleBtn) {
      toggleBtn.onclick = e => {
        e.preventDefault();
        show();
      };
    }

    document.addEventListener("click", e => {
      if (!menuOpen) return;
      if (e.target.closest("#rdock-menu") || e.target.closest("#rdock-menu-btn")) return;
      closeMenu();
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && menuOpen) closeMenu();
    });

    syncToggleButton();
  }

  function renderTabs() {
    mountChrome();
    const ds = stateFor();
    const tabsEl = $("rdock-tabs");
    if (!tabsEl) return;
    const activeId = (ds.activeId && ds.openIds.includes(ds.activeId)) ? ds.activeId : (ds.openIds[0] || null);
    if (!activeId) {
      tabsEl.innerHTML = "";
    } else {
      const def = registry.get(activeId) || { id: activeId, title: activeId };
      tabsEl.innerHTML = `<div class="rdock-tab active" data-rdock-tab="${esc(activeId)}" role="tab" aria-selected="true" title="${esc(def.title)}">
        <span class="rdock-tab-label">${esc(def.title)}</span>
        <button type="button" class="rdock-tab-x" data-rdock-close="${esc(activeId)}" title="关闭并释放「${esc(def.title)}」" aria-label="关闭 ${esc(def.title)}">×</button>
      </div>`;
    }
    const menuBtn = $("rdock-menu-btn");
    if (menuBtn) {
      const count = ds.openIds.length;
      menuBtn.title = count > 1 ? `切换已打开的详情面板（共 ${count} 个）` : "切换已打开的详情面板";
    }
  }

  function renderMenu() {
    const listEl = $("rdock-menu-list");
    const searchEl = $("rdock-menu-search");
    if (!listEl) return;
    const ds = stateFor();
    const q = (searchEl?.value || "").trim().toLowerCase();
    const opened = ds.openIds
      .map(id => registry.get(id) || { id, title: id, desc: "" })
      .filter(d => !q || d.title.toLowerCase().includes(q) || d.desc.toLowerCase().includes(q) || d.id.toLowerCase().includes(q));

    if (!opened.length) {
      listEl.innerHTML = `<div class="rdock-menu-empty">${ds.openIds.length ? "没有匹配的已打开面板" : "暂无已打开的面板"}</div>`;
      return;
    }

    listEl.innerHTML = `<div class="rdock-menu-group">已打开面板</div>` + opened.map(d => `
      <div class="rdock-menu-row${d.id === ds.activeId ? " active" : ""}" data-rdock-menu-open="${esc(d.id)}">
        <span class="rdock-menu-row-name">${esc(d.title)}</span>
        <span class="rdock-menu-row-sub">${d.id === ds.activeId ? "当前" : "已开"}</span>
        <button type="button" class="rdock-menu-row-x" data-rdock-menu-close="${esc(d.id)}" title="关闭并释放资源" aria-label="关闭 ${esc(d.title)}">×</button>
      </div>`).join("");
  }

  function toggleMenu() {
    if (menuOpen) closeMenu();
    else {
      menuOpen = true;
      const menu = $("rdock-menu");
      const btn = $("rdock-menu-btn");
      if (menu) menu.hidden = false;
      btn?.setAttribute("aria-expanded", "true");
      const search = $("rdock-menu-search");
      if (search) { search.value = ""; setTimeout(() => search.focus(), 0); }
      renderMenu();
    }
  }

  function closeMenu() {
    menuOpen = false;
    const menu = $("rdock-menu");
    const btn = $("rdock-menu-btn");
    if (menu) menu.hidden = true;
    btn?.setAttribute("aria-expanded", "false");
  }

  function setDockVisible(visible) {
    const dock = $("right-dock");
    const handle = $("right-resize");
    if (dock) dock.hidden = !visible;
    if (handle) handle.hidden = !visible;
    window.GWInteraction?.panel?.("right", visible);
    if (!visible) window.GWInteraction?.panel?.("style", false);
    syncActivePanelCommand();
    syncToggleButton();
    setTimeout(() => st()?.map?.invalidateSize?.(), 100);
  }

  function renderActivePanel() {
    const ds = stateFor();
    const dock = $("right-dock");
    if (!dock || dock.hidden || ds.hidden || !ds.activeId) return;
    if (st()) st().rightTab = ds.activeId;
    syncActivePanelCommand();
    const def = registry.get(ds.activeId);
    if (def?.onRender) def.onRender();
  }

  function openPanel(id) {
    mountChrome();
    if (!id || LEGACY_PANEL_IDS.has(id)) return;
    if (!registry.has(id)) {
      register({ id, title: id });
    }
    const ds = stateFor();
    cancelDelayedRelease(ds);
    closeMenu();
    if (!ds.openIds.includes(id)) {
      ds.openIds.push(id);
    }
    const prevId = ds.activeId;
    ds.activeId = id;
    ds.hidden = false;
    if (prevId && prevId !== id) {
      registry.get(prevId)?.onHide?.();
    }
    setDockVisible(true);
    renderTabs();
    renderActivePanel();
  }

  function closePanel(id) {
    const docId = currentDocId();
    const ds = stateFor(docId);
    const idx = ds.openIds.indexOf(id);
    if (idx < 0) return;
    ds.openIds.splice(idx, 1);
    const def = registry.get(id);
    try { def?.onRelease?.(docId); } catch (_) {}

    if (!ds.openIds.length) {
      ds.activeId = null;
      ds.hidden = true;
      cancelDelayedRelease(ds);
      closeMenu();
      const host = $("inspector-body");
      if (host) host.innerHTML = "";
      setDockVisible(false);
      renderTabs();
      return;
    }

    if (ds.activeId === id) {
      ds.activeId = ds.openIds[Math.min(idx, ds.openIds.length - 1)];
      renderTabs();
      renderActivePanel();
    } else {
      renderTabs();
    }
    syncToggleButton();
  }

  function hide() {
    const docId = currentDocId();
    const ds = stateFor(docId);
    closeMenu();
    ds.hidden = true;
    if (!ds.openIds.length) {
      setDockVisible(false);
      return;
    }
    for (const id of ds.openIds) {
      try { registry.get(id)?.onHide?.(docId); } catch (_) {}
    }
    setDockVisible(false);
    scheduleDelayedRelease(docId, ds);
  }

  function show() {
    mountChrome();
    const ds = stateFor();
    if (!ds.openIds.length) {
      ds.hidden = true;
      setDockVisible(false);
      return;
    }
    cancelDelayedRelease(ds);
    ds.hidden = false;
    if (!ds.activeId || !ds.openIds.includes(ds.activeId)) {
      ds.activeId = ds.openIds[0];
    }
    setDockVisible(true);
    renderTabs();
    renderActivePanel();
  }

  function closeAllForDoc(docId, { silent = false } = {}) {
    const ds = stateFor(docId);
    cancelDelayedRelease(ds);
    const isCurrent = String(docId) === String(currentDocId());
    if (isCurrent) closeMenu();
    const toRelease = [...ds.openIds];
    ds.openIds = [];
    ds.activeId = null;
    ds.hidden = true;
    for (const id of toRelease) {
      try { registry.get(id)?.onRelease?.(docId); } catch (_) {}
    }
    if (isCurrent) {
      const host = $("inspector-body");
      if (host) host.innerHTML = "";
      setDockVisible(false);
      renderTabs();
      if (!silent && toRelease.length) {
        g()?.toast?.("已关闭右侧详情面板并释放资源");
      }
    }
  }

  function closeAll({ silent = false } = {}) {
    closeAllForDoc(currentDocId(), { silent });
  }

  function onDocumentChanged() {
    mountChrome();
    closeMenu();
    const ds = stateFor();
    const host = $("inspector-body");
    if (!ds.openIds.length || ds.hidden) {
      if (host) host.innerHTML = "";
      setDockVisible(false);
      renderTabs();
      return;
    }
    cancelDelayedRelease(ds);
    if (!ds.activeId || !ds.openIds.includes(ds.activeId)) {
      ds.activeId = ds.openIds[0];
    }
    setDockVisible(true);
    renderTabs();
    renderActivePanel();
  }

  function onDocumentClosed(docId) {
    if (!docId) return;
    closeAllForDoc(docId, { silent: true });
    docStates.delete(String(docId));
  }

  function isPanelVisible(id) {
    const ds = stateFor();
    const dock = $("right-dock");
    return Boolean(dock && !dock.hidden && !ds.hidden && ds.activeId === id && ds.openIds.includes(id));
  }

  function init() {
    registerBuiltinPanels();
    mountChrome();
    setDockVisible(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }

  window.GWRightDock = Object.freeze({
    register,
    openPanel,
    closePanel,
    hide,
    show,
    closeAll,
    onDocumentChanged,
    onDocumentClosed,
    isPanelVisible,
    hasHiddenPanels: () => {
      const ds = stateFor();
      return Boolean(ds.hidden && ds.openIds.length > 0);
    },
    get activeId() { return stateFor().activeId; },
    get openIds() { return [...stateFor().openIds]; }
  });
})();
