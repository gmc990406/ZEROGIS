/* GeoWorkspaceStudio Slim Left Dev Rail, Wide Studio Workbench (Creator + Skill Center + MCP Optimizer) & 5 UI Slots */
(() => {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let _csrfToken = "";
  async function ensureCsrf(force = false) {
    if (_csrfToken && !force) return _csrfToken;
    try {
      const sr = await fetch("/api/session", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      const sd = await sr.json().catch(() => null);
      if (sd && sd.csrf) _csrfToken = sd.csrf;
    } catch (_) {}
    return _csrfToken;
  }

  async function api(url, method = "GET", data = undefined) {
    const m = String(method || "GET").toUpperCase();
    const headers = { Accept: "application/json" };
    const init = { method: m, credentials: "same-origin", headers };
    if (m !== "GET" && m !== "HEAD") {
      const csrf = await ensureCsrf(false);
      headers["Content-Type"] = "application/json";
      if (csrf) headers["X-CSRF-Token"] = csrf;
      init.body = JSON.stringify(data || {});
    }
    let r = await fetch(url, init);
    if (r.status === 403 && m !== "GET") {
      const csrf2 = await ensureCsrf(true);
      if (csrf2) headers["X-CSRF-Token"] = csrf2;
      r = await fetch(url, init);
    }
    const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
    if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    return j;
  }

  function toast(msg, isErr = false) {
    if (window.GeoWorkspace && typeof window.GeoWorkspace.toast === "function") {
      window.GeoWorkspace.toast(msg, isErr);
    }
  }

  // ==================== 5 Standard UI Extension Slots (window.GWSlots) ====================
  const openDialogs = new Map();
  const openWindows = new Map();
  const openPanels = new Map();

  function openDialog({ id, title, width = 620, html = "" }) {
    const key = String(id || ("dlg_" + Date.now()));
    closeDialog(key);
    const backdrop = document.createElement("div");
    backdrop.className = "gw-slot-dialog-backdrop";
    backdrop.dataset.gwSlotDialog = key;
    backdrop.innerHTML =
      '<div class="gw-slot-dialog" style="width:' + Math.min(1040, Math.max(360, Number(width) || 620)) + 'px;">' +
      '  <div class="gw-slot-head"><span>' + esc(title || key) + '</span><button type="button" class="gw-st-btn" data-slot-close>关闭</button></div>' +
      '  <div class="gw-slot-body">' + html + "</div>" +
      "</div>";
    backdrop.addEventListener("click", (e) => {
      if (e.target.closest("[data-slot-close]")) closeDialog(key);
    });
    document.body.appendChild(backdrop);
    openDialogs.set(key, backdrop);
    return backdrop.querySelector(".gw-slot-body");
  }

  function closeDialog(id) {
    const el = openDialogs.get(String(id));
    if (el) { el.remove(); openDialogs.delete(String(id)); }
  }

  function openWindow({ id, title, width = 540, height = 400, left = 120, top = 120, html = "" }) {
    const key = String(id || ("win_" + Date.now()));
    closeWindow(key);
    const win = document.createElement("div");
    win.className = "gw-slot-window";
    win.dataset.gwSlotWindow = key;
    win.style.width = Math.max(320, Number(width) || 540) + "px";
    win.style.height = Math.max(220, Number(height) || 400) + "px";
    win.style.left = Math.max(48, Number(left) || 120) + "px";
    win.style.top = Math.max(88, Number(top) || 120) + "px";
    win.innerHTML =
      '<div class="gw-slot-head"><span>' + esc(title || key) + '</span><button type="button" class="gw-st-btn" data-slot-close>关闭</button></div>' +
      '<div class="gw-slot-body">' + html + "</div>";
    win.querySelector("[data-slot-close]")?.addEventListener("click", () => closeWindow(key));
    const head = win.querySelector(".gw-slot-head");
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    const onMove = (e) => {
      if (!dragging) return;
      win.style.left = Math.max(0, ox + (e.clientX - sx)) + "px";
      win.style.top = Math.max(40, oy + (e.clientY - sy)) + "px";
    };
    const onUp = () => { dragging = false; };
    head?.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      ox = win.offsetLeft; oy = win.offsetTop;
      e.preventDefault();
    });
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    win._gwCleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.appendChild(win);
    openWindows.set(key, win);
    return win.querySelector(".gw-slot-body");
  }

  function closeWindow(id) {
    const el = openWindows.get(String(id));
    if (el) {
      if (typeof el._gwCleanup === "function") el._gwCleanup();
      el.remove();
      openWindows.delete(String(id));
    }
  }

  function openSidePanel(side, { id, title, html = "" }) {
    const key = side + ":" + String(id || "default");
    closeSidePanel(side, id);
    const panel = document.createElement("aside");
    panel.className = "gw-slot-side-panel " + side;
    panel.dataset.gwSlotPanel = key;
    panel.innerHTML =
      '<div class="gw-slot-head"><span>' + esc(title || id) + '</span><button type="button" class="gw-st-btn" data-slot-close>关闭</button></div>' +
      '<div class="gw-slot-body">' + html + "</div>";
    panel.querySelector("[data-slot-close]")?.addEventListener("click", () => closeSidePanel(side, id));
    document.body.appendChild(panel);
    openPanels.set(key, panel);
    return panel.querySelector(".gw-slot-body");
  }

  function closeSidePanel(side, id) {
    const key = side + ":" + String(id || "default");
    const el = openPanels.get(key);
    if (el) { el.remove(); openPanels.delete(key); }
  }

  window.GWSlots = Object.freeze({
    openDialog,
    closeDialog,
    openWindow,
    closeWindow,
    openRightPanel: (opts) => openSidePanel("right", opts),
    closeRightPanel: (id) => closeSidePanel("right", id),
    openLeftPanel: (opts) => openSidePanel("left", opts),
    closeLeftPanel: (id) => closeSidePanel("left", id),
  });

  // ==================== 4D Automated DOM, Contrast & Performance Audit Probe ====================
  function parseRgb(str) {
    const m = String(str || "").match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : Number(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  function relLum(c) {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrastRatio(c1, c2) {
    const l1 = relLum(c1), l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function resolveBgColor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a >= 0.6) return bg;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  function run4dAuditProbe() {
    const findings = [];
    const theme = document.documentElement.getAttribute("data-gw-theme") || document.documentElement.getAttribute("data-theme") || "light";
    const containers = Array.from(document.querySelectorAll(
      ".gw-modal:not([hidden]), .gw-dialog:not([hidden]), .gw-slot-dialog, .gw-slot-window, #gw-ai-drawer:not([hidden]), .gw-studio-right, .gw-studio-left, #gw-dev-rail:not([hidden])"
    ));
    let lowContrastCount = 0;
    for (const el of containers) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 30 || rect.height < 30) continue;
      const ratioY = el.clientHeight > 0 ? el.scrollHeight / el.clientHeight : 1;
      if (ratioY > 2.2) {
        findings.push({
          category: "ux",
          severity: "medium",
          source: "ui_audit_4d",
          title: "检测到超长纵向滚动容器（滚动比 " + ratioY.toFixed(2) + "x）",
          message: "元素 " + (el.id || el.className.split(" ")[0]) + " 滚动高度/可视高度 = " + ratioY.toFixed(2) + "（阈值 2.2）",
          rootCause: "单列堆叠内容过多或弹窗高度不足，导致用户需大幅滚动",
          proposal: "改用双列网格布局或分 Tab 折叠次要字段，将滚动比控制在 2.2 以内",
        });
      }
      if (el.scrollWidth > el.clientWidth + 8) {
        findings.push({
          category: "ux",
          severity: "medium",
          source: "ui_audit_4d",
          title: "检测到容器水平溢出（+" + Math.round(el.scrollWidth - el.clientWidth) + "px）",
          message: "元素 " + (el.id || el.className.split(" ")[0]) + " 出现水平滚动条",
          rootCause: "子元素缺少 min-width: 0 或长文本未做截断/换行",
          proposal: "为网格列添加 minmax(0, 1fr) 并对长路径/代码添加 overflow-wrap: anywhere",
        });
      }
      // Sample visible text controls inside container for WCAG contrast
      const samples = Array.from(el.querySelectorAll("button, strong, .gw-st-badge, .gw-st-kpi-val")).slice(0, 18);
      for (const node of samples) {
        const nr = node.getBoundingClientRect();
        if (nr.width < 12 || nr.height < 10) continue;
        const txt = (node.textContent || "").trim();
        if (!txt) continue;
        const fg = parseRgb(getComputedStyle(node).color);
        const bg = resolveBgColor(node);
        if (fg && bg) {
          const cr = contrastRatio(fg, bg);
          if (cr < 3.2) {
            lowContrastCount += 1;
            if (lowContrastCount <= 3) {
              findings.push({
                category: "ux",
                severity: "high",
                source: "ui_audit_4d",
                title: "检测到低对比度文字（" + cr.toFixed(2) + ":1，主题=" + theme + "）",
                message: "控件「" + txt.slice(0, 20) + "」前景与背景对比度不足（要求 ≥ 4.5:1）",
                rootCause: "未对齐 --gw-panel / --gw-text / --gw-subtext 主题令牌或硬编码浅色/深色背景",
                proposal: "改用系统主题令牌并为 :root[data-gw-theme='dark'] 补齐高对比配色",
              });
            }
          }
        }
      }
    }
    const navEntries = performance.getEntriesByType ? performance.getEntriesByType("navigation") : [];
    const loadMs = navEntries.length ? Math.round(navEntries[0].domContentLoadedEventEnd || 0) : 0;
    return {
      ok: true,
      theme,
      scannedContainers: containers.length,
      domLoadMs: loadMs,
      lowContrastCount,
      findingCount: findings.length,
      findings,
    };
  }
  window.GWRun4dAudit = run4dAuditProbe;

  // ==================== Slim Left Dev Rail + Wide Studio Workbench ====================
  const st = {
    devMode: false,
    open: false,
    tab: "creator", // creator | skills | accel
    creator: null,
    selectedPluginId: "",
    lastValidation: null,
    skills: [],
    skillRegistry: null,
    selectedSkillId: "",
    selectedSkillContent: "",
    skillQuery: "",
    optimizer: null,
    pacing: "demo",
    lastAudit: null,
    subView: "detail", // detail | scaffold | fork | dep | new_skill
  };

  function ensureRail() {
    let rail = document.getElementById("gw-dev-rail");
    if (!rail) {
      rail = document.createElement("nav");
      rail.id = "gw-dev-rail";
      rail.setAttribute("aria-label", "开发模式左侧功能条");
      rail.hidden = true;
      rail.innerHTML =
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="creator" title="插件创造台（创造模式 · Fork · 依赖合规）">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>' +
        '  <span class="gw-rail-dot" id="gw-rail-creator-dot" hidden></span>' +
        "</button>" +
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="skills" title="Skill 中心（系统内置 · 导入导出 · 在线同步）">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>' +
        "</button>" +
        '<div class="gw-rail-sep"></div>' +
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="accel" title="MCP 加速引擎与 4D 主动自检">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>' +
        "</button>";
      rail.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-gw-rail-open]");
        if (!btn) return;
        const targetTab = btn.getAttribute("data-gw-rail-open") || "creator";
        if (st.open && st.tab === targetTab) closeStudio();
        else openStudio(targetTab);
      });
      const workbody = document.querySelector(".workbody");
      if (workbody) workbody.insertBefore(rail, workbody.firstChild);
      else document.body.appendChild(rail);
    }
    rail.hidden = !st.devMode;
    const dot = document.getElementById("gw-rail-creator-dot");
    if (dot) dot.hidden = !(st.creator && st.creator.creatorMode);
    rail.querySelectorAll(".gw-rail-btn").forEach((b) => {
      b.classList.toggle("active", st.open && b.getAttribute("data-gw-rail-open") === st.tab);
    });
  }

  function ensureModal() {
    let modal = document.getElementById("gw-dev-studio-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "gw-dev-studio-modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-label", "开发者工作室");
      modal.hidden = true;
      modal.addEventListener("click", (e) => {
        const actEl = e.target.closest("[data-st-act]");
        if (actEl) handleStudioAction(actEl.getAttribute("data-st-act"), actEl);
      });
      document.body.appendChild(modal);
    }
    return modal;
  }

  // Escape key closes topmost Studio modal or GWSlots dialog
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (st.open) {
      closeStudio();
      return;
    }
    if (openDialogs.size > 0) {
      const lastKey = Array.from(openDialogs.keys()).pop();
      if (lastKey) closeDialog(lastKey);
    }
  });

  async function syncDevModeOnly() {
    try {
      const dm = await api("/api/dev-mode/status", "GET");
      const next = !!(dm && (dm.mode === "dev" || dm.unlocked || dm.active));
      if (next !== st.devMode) {
        st.devMode = next;
        if (!st.devMode && st.open) closeStudio();
        ensureRail();
      }
    } catch (_) {}
  }

  async function refreshAll() {
    try {
      const dm = await api("/api/dev-mode/status", "GET");
      st.devMode = !!(dm && (dm.mode === "dev" || dm.unlocked || dm.active));
    } catch (_) {
      st.devMode = false;
    }
    if (st.devMode && st.open) {
      const [c, sk, opt] = await Promise.all([
        api("/api/creator/status", "GET").catch(() => null),
        api("/api/skills/list", "GET").catch(() => null),
        api("/api/mcp/optimizer/summary", "GET").catch(() => null),
      ]);
      if (c && c.ok) {
        st.creator = c;
        if (!st.selectedPluginId && Array.isArray(c.plugins) && c.plugins.length) {
          st.selectedPluginId = c.plugins[0].id;
        }
      }
      if (sk && sk.ok) {
        st.skills = sk.skills || [];
        st.skillRegistry = sk.registry || null;
        if (!st.selectedSkillId && st.skills.length) {
          st.selectedSkillId = st.skills[0].id;
          await loadSkillContent(st.selectedSkillId);
        }
      }
      if (opt && opt.ok) {
        st.optimizer = opt;
        if (opt.pacing) st.pacing = opt.pacing;
      }
    }
    ensureRail();
    if (st.open) renderStudio();
  }

  async function loadSkillContent(id) {
    if (!id) return;
    try {
      const r = await api("/api/skills/read?id=" + encodeURIComponent(id), "GET");
      if (r && r.ok && r.skill) st.selectedSkillContent = r.skill.content || "";
    } catch (_) {
      st.selectedSkillContent = "";
    }
  }

  async function openStudio(tab = "creator") {
    st.tab = tab;
    st.open = true;
    st.subView = "detail";
    ensureModal().hidden = false;
    await refreshAll();
  }

  function closeStudio() {
    st.open = false;
    const m = document.getElementById("gw-dev-studio-modal");
    if (m) m.hidden = true;
    ensureRail();
  }

  function renderCreatorTab() {
    const c = st.creator || { creatorMode: false, safeMode: false, plugins: [], plans: [] };
    const plugins = Array.isArray(c.plugins) ? c.plugins : [];
    const sel = plugins.find((p) => p.id === st.selectedPluginId) || plugins[0] || null;

    let leftHtml =
      '<div class="gw-st-card">' +
      '  <div class="gw-st-row"><strong>创造模式（插件沙箱）</strong><span class="gw-st-badge ' + (c.creatorMode ? "ok" : "muted") + '">' + (c.creatorMode ? "已开启 · 内核只读" : "未开启") + "</span></div>" +
      '  <div class="gw-st-muted">开启后 AI 仅可在 plugins/ 目录创造或派生插件，严禁修改工作站内核代码。</div>' +
      '  <div class="gw-st-row">' +
      '    <button type="button" class="gw-st-btn ' + (c.creatorMode ? "" : "primary") + '" data-st-act="toggle-creator" data-gw-human-only="true">' + (c.creatorMode ? "关闭创造模式" : "开启创造模式") + "</button>" +
      '    <button type="button" class="gw-st-btn" data-st-act="reload-plugins">热重载</button>' +
      "  </div>" +
      "</div>" +
      '<div class="gw-st-row" style="margin-top:2px;"><strong>已发现插件 (' + plugins.length + ')</strong>' +
      '  <div style="display:flex;gap:6px;">' +
      '    <button type="button" class="gw-st-btn primary" data-st-act="view-scaffold">+ 新建插件</button>' +
      '    <button type="button" class="gw-st-btn" data-st-act="view-dep">依赖审查</button>' +
      "  </div>" +
      "</div>";

    for (const p of plugins) {
      const isSel = sel && sel.id === p.id;
      leftHtml +=
        '<div class="gw-st-item ' + (isSel ? "selected" : "") + '" data-st-act="sel-plugin" data-id="' + esc(p.id) + '">' +
        '  <div class="gw-st-row"><strong>' + esc(p.name) + '</strong><span class="gw-st-badge ' + (p.circuitOpen ? "danger" : (p.enabled ? "ok" : "muted")) + '">' + (p.circuitOpen ? "已熔断" : (p.enabled ? p.origin : "已禁用")) + "</span></div>" +
        '  <div class="gw-st-muted">' + esc(p.id) + " · v" + esc(p.version) + (p.derivedFrom ? " · 派生自 " + esc(p.derivedFrom.id) : "") + "</div>" +
        "</div>";
    }

    let rightHtml = "";
    if (st.subView === "scaffold") {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong>新建 Drop-In 插件脚手架</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">返回详情</button></div>' +
        '  <div class="gw-st-grid2">' +
        '    <label>插件 ID<input id="gw-sc-id" class="gw-st-input" placeholder="如 taizhou.parcel-qa" /></label>' +
        '    <label>中文名称<input id="gw-sc-name" class="gw-st-input" placeholder="如 泰州宗地质检" /></label>' +
        '    <label>Ribbon 分类<input id="gw-sc-cat" class="gw-st-input" value="扩展工具" /></label>' +
        '    <label>UI 扩展形态<select id="gw-sc-slot" class="gw-st-select">' +
        '      <option value="dialog.modal">dialog.modal（主题弹窗）</option>' +
        '      <option value="window.detached">window.detached（可拖拽独立窗）</option>' +
        '      <option value="panel.right">panel.right（右侧联动面板）</option>' +
        '      <option value="panel.left">panel.left（左侧导航面板）</option>' +
        '      <option value="ribbon.button">ribbon.button（单一按钮动作）</option>' +
        "    </select></label>" +
        "  </div>" +
        '  <label>功能简介<input id="gw-sc-desc" class="gw-st-input" placeholder="简述该插件的业务目标与核心复用能力" /></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-scaffold">生成插件并热加载</button></div>' +
        "</div>";
    } else if (st.subView === "fork" && sel) {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong>基于「' + esc(sel.name) + '」派生二次开发（Fork）</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">返回</button></div>' +
        '  <div class="gw-st-muted">源插件 ' + esc(sel.id) + " 将保持 100% 完好不受影响，新插件自动记录 derivedFrom 血缘。</div>" +
        '  <div class="gw-st-grid2">' +
        '    <label>新插件 ID<input id="gw-fk-id" class="gw-st-input" value="' + esc(sel.id) + '-v2" /></label>' +
        '    <label>新插件名称<input id="gw-fk-name" class="gw-st-input" value="' + esc(sel.name) + ' (二次开发)" /></label>' +
        "  </div>" +
        '  <label>改造说明<input id="gw-fk-desc" class="gw-st-input" placeholder="说明本次二次开发的定制方向" /></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-fork" data-id="' + esc(sel.id) + '">立即派生新插件</button></div>' +
        "</div>";
    } else if (st.subView === "dep") {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong>开源与国产化第三方依赖预检</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">返回</button></div>' +
        '  <div class="gw-st-muted">硬性要求：仅放行 MIT / Apache-2.0 / BSD / MPL-2.0 / MulanPSL-2.0 等开源协议且适配国产化/国内镜像的依赖，隔离安装至 plugins/&lt;id&gt;/.deps/。</div>' +
        '  <div class="gw-st-row"><input id="gw-dep-pkg" class="gw-st-input" style="flex:1;min-width:200px;" placeholder="输入 Python 包名，如 openpyxl、dmPython、psycopg2-binary" /><button type="button" class="gw-st-btn primary" data-st-act="submit-dep-check">合规预检</button></div>' +
        '  <div id="gw-dep-result" class="gw-st-code">输入包名点击「合规预检」查看许可证与国产化适配结果。</div>' +
        "</div>";
    } else if (sel) {
      const val = st.lastValidation && st.lastValidation.pluginId === sel.id ? st.lastValidation : null;
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><div><strong style="font-size:15px;">' + esc(sel.name) + '</strong> <span class="gw-st-badge">' + esc(sel.uiSlot || "dialog.modal") + '</span></div>' +
        '    <div style="display:flex;gap:6px;flex-wrap:wrap;">' +
        '      <button type="button" class="gw-st-btn primary" data-st-act="view-fork">派生二次开发</button>' +
        '      <button type="button" class="gw-st-btn" data-st-act="validate-plugin" data-id="' + esc(sel.id) + '">规范校验</button>' +
        '      <button type="button" class="gw-st-btn" data-st-act="export-plugin" data-id="' + esc(sel.id) + '">导出 .gwplugin.zip</button>' +
        "    </div>" +
        "  </div>" +
        '  <div class="gw-st-muted">' + esc(sel.description || "暂无简介") + "</div>" +
        '  <div class="gw-st-grid2">' +
        '    <div class="gw-st-muted"><b>ID：</b>' + esc(sel.id) + "</div>" +
        '    <div class="gw-st-muted"><b>版本 / 来源：</b>v' + esc(sel.version) + " · " + esc(sel.origin) + "</div>" +
        '    <div class="gw-st-muted"><b>后端模块：</b>' + (sel.hasBackend ? "已启用 backend.py" : "纯前端插件") + "</div>" +
        '    <div class="gw-st-muted"><b>独立依赖：</b>' + (sel.hasDeps ? "已挂载 .deps/" : "无外部依赖") + "</div>" +
        "  </div>" +
        (sel.derivedFrom ? '<div class="gw-st-muted"><b>派生血缘：</b>衍生自 ' + esc(sel.derivedFrom.name || sel.derivedFrom.id) + " (" + esc(sel.derivedFrom.forkedAt || "") + ")</div>" : "") +
        (val ? ('<div class="gw-st-code">' + (val.passed ? "✅ 规范校验通过（0 项错误，符合 manifest / 禁原生弹窗 / 主题令牌规范）" : ("⚠️ 发现 " + (val.issues || []).length + " 项问题：" + (val.issues || []).map((x) => esc(typeof x === "string" ? x : (x.message || JSON.stringify(x)))).join("；"))) + "</div>") : "") +
        '  <div class="gw-st-row" style="margin-top:4px;">' +
        '    <div style="display:flex;gap:6px;">' +
        '      <button type="button" class="gw-st-btn" data-st-act="toggle-plugin" data-id="' + esc(sel.id) + '" data-val="' + (sel.enabled ? "0" : "1") + '">' + (sel.enabled ? "禁用此插件" : "启用此插件") + "</button>" +
        (sel.circuitOpen ? '<button type="button" class="gw-st-btn danger" data-st-act="reset-circuit" data-id="' + esc(sel.id) + '">解除异常熔断</button>' : "") +
        "    </div>" +
        '    <button type="button" class="gw-st-btn ' + (c.safeMode ? "danger" : "") + '" data-st-act="toggle-safe-mode" data-val="' + (c.safeMode ? "0" : "1") + '">' + (c.safeMode ? "退出安全模式" : "开启安全模式（暂停所有插件）") + "</button>" +
        "  </div>" +
        "</div>" +
        '<div class="gw-st-card">' +
        '  <strong>5 种标准 UI 扩展槽位（业务无关内核能力）</strong>' +
        '  <div class="gw-st-muted">window.GWSlots 为所有外置插件提供统一主题的 dialog.modal / window.detached / panel.right / panel.left 与 Ribbon 按钮槽位，支持即插即用与独立运行。</div>' +
        '  <div class="gw-st-code">用户持久化插件目录：' + esc(c.userPluginsDir || "") + "</div>" +
        "</div>";
    } else {
      rightHtml = '<div class="gw-st-card"><div class="gw-st-muted">暂无插件，点击左侧「+ 新建插件」开始创造。</div></div>';
    }
    return '<div class="gw-studio-split"><div class="gw-studio-left">' + leftHtml + '</div><div class="gw-studio-right">' + rightHtml + "</div></div>";
  }

  function renderSkillListItems() {
    const q = (st.skillQuery || "").toLowerCase();
    const list = (st.skills || []).filter((s) => !q || (s.id + " " + s.name + " " + s.category + " " + s.description).toLowerCase().includes(q));
    const sel = list.find((s) => s.id === st.selectedSkillId) || list[0] || null;
    if (!list.length) {
      return '<div class="gw-st-muted" style="padding:8px 2px;">未匹配到相关 Skill。</div>';
    }
    let html = "";
    for (const sk of list) {
      html +=
        '<div class="gw-st-item ' + (sel && sel.id === sk.id ? "selected" : "") + '" data-st-act="sel-skill" data-id="' + esc(sk.id) + '">' +
        '  <div class="gw-st-row"><strong>' + esc(sk.name) + '</strong><span class="gw-st-badge ' + (sk.readonly ? "muted" : "ok") + '">' + (sk.readonly ? "系统内置" : "自定义") + "</span></div>" +
        '  <div class="gw-st-muted">' + esc(sk.category) + " · " + esc(sk.id) + "</div>" +
        "</div>";
    }
    return html;
  }

  function renderSkillsTab() {
    const q = (st.skillQuery || "").toLowerCase();
    const list = (st.skills || []).filter((s) => !q || (s.id + " " + s.name + " " + s.category + " " + s.description).toLowerCase().includes(q));
    const sel = list.find((s) => s.id === st.selectedSkillId) || list[0] || null;
    const reg = st.skillRegistry || {};

    const leftHtml =
      '<div class="gw-st-row"><input id="gw-sk-search" class="gw-st-input" style="flex:1;min-width:0;" value="' + esc(st.skillQuery) + '" placeholder="搜索内置与自定义 Skill..." /><button type="button" class="gw-st-btn primary" data-st-act="view-new-skill">+ 新建</button></div>' +
      '<div class="gw-st-row"><button type="button" class="gw-st-btn" data-st-act="sync-skills">在线仓库同步</button><span class="gw-st-muted">' + esc(reg.lastSyncStatus || "离线可用") + "</span></div>" +
      '<div id="gw-sk-list" class="gw-st-list-wrap">' + renderSkillListItems() + "</div>";

    let rightHtml = "";
    if (st.subView === "new_skill") {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong>新建自定义 Skill（可供 MCP AI 自动检索使用）</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">返回</button></div>' +
        '  <div class="gw-st-grid2">' +
        '    <label>Skill ID<input id="gw-nsk-id" class="gw-st-input" placeholder="如 taizhou-cadastral-rules" /></label>' +
        '    <label>名称<input id="gw-nsk-name" class="gw-st-input" placeholder="如 泰州权籍入库业务规范" /></label>' +
        '    <label>分类<input id="gw-nsk-cat" class="gw-st-input" value="业务规范" /></label>' +
        '    <label>触发关键词（逗号分隔）<input id="gw-nsk-trig" class="gw-st-input" placeholder="泰州, 权籍, 入库" /></label>' +
        "  </div>" +
        '  <label>Skill 正文（Markdown）<textarea id="gw-nsk-body" class="gw-st-textarea" placeholder="# 规范内容\n1. ..."></textarea></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-new-skill">保存自定义 Skill</button></div>' +
        "</div>";
    } else if (sel) {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><div><strong style="font-size:15px;">' + esc(sel.name) + '</strong> <span class="gw-st-badge">' + esc(sel.category) + '</span></div>' +
        '    <div style="display:flex;gap:6px;">' +
        '      <button type="button" class="gw-st-btn" data-st-act="export-skill" data-id="' + esc(sel.id) + '">导出 .gwskill.zip</button>' +
        (!sel.readonly ? '<button type="button" class="gw-st-btn danger" data-st-act="delete-skill" data-id="' + esc(sel.id) + '">删除</button>' : "") +
        "    </div>" +
        "  </div>" +
        '  <div class="gw-st-muted">' + esc(sel.description) + "</div>" +
        '  <textarea id="gw-sk-editor" class="gw-st-textarea"' + (sel.readonly ? " readonly" : "") + ">" + esc(st.selectedSkillContent) + "</textarea>" +
        (!sel.readonly ? '<div><button type="button" class="gw-st-btn primary" data-st-act="save-skill-edit" data-id="' + esc(sel.id) + '">保存修改</button></div>' : '<div class="gw-st-muted">系统内置 Skill 为只读受保护状态，随时可被 MCP 接入的 AI 检索调用。</div>') +
        "</div>";
    }
    return '<div class="gw-studio-split"><div class="gw-studio-left">' + leftHtml + '</div><div class="gw-studio-right">' + rightHtml + "</div></div>";
  }

  function renderAccelTab() {
    const opt = st.optimizer || { totalCalls: 0, successRate: 100, recipeCount: 0, selectorHintCount: 0, recipes: [], recentFriction: [] };
    const recipes = Array.isArray(opt.recipes) ? opt.recipes : [];
    const friction = Array.isArray(opt.recentFriction) ? opt.recentFriction : [];
    const audit = st.lastAudit;

    let auditDetailHtml = "";
    if (audit) {
      auditDetailHtml =
        '<div class="gw-st-muted">主题：<b>' + esc(audit.theme) + "</b> · 已扫描 <b>" + esc(audit.scannedContainers) + "</b> 个容器 · 检出 <b>" + esc(audit.findingCount) + "</b> 项告警（首屏 DOM " + esc(audit.domLoadMs) + "ms）</div>";
      if (audit.findings && audit.findings.length) {
        for (let i = 0; i < audit.findings.length; i++) {
          const f = audit.findings[i];
          auditDetailHtml +=
            '<div class="gw-st-item">' +
            '  <div class="gw-st-row"><strong>' + esc(f.title) + '</strong><div style="display:flex;gap:6px;align-items:center;"><span class="gw-st-badge ' + (f.severity === "high" ? "danger" : "warn") + '">' + esc(f.severity) + '</span><button type="button" class="gw-st-btn" data-st-act="report-audit-finding" data-idx="' + i + '">上报自检</button></div></div>' +
            '  <div class="gw-st-muted">' + esc(f.message) + " · 建议：" + esc(f.proposal) + "</div>" +
            "</div>";
        }
      }
    } else {
      auditDetailHtml = '<div class="gw-st-muted">点击右侧按钮立即对当前所有可见弹窗、面板与主题对比度执行 4D 美感与性能体检。</div>';
    }

    let html =
      '<div class="gw-studio-right" style="flex:1;">' +
      '  <div class="gw-st-kpis">' +
      '    <div class="gw-st-kpi"><div class="gw-st-kpi-val">' + esc(opt.recipeCount) + '</div><div class="gw-st-kpi-lbl">三级继承加速配方（黄金 ' + esc(opt.goldenCount || 0) + " / 插件 " + esc(opt.pluginCount || 0) + " / 沉淀 " + esc(opt.learnedCount || 0) + "）</div></div>" +
      '    <div class="gw-st-kpi"><div class="gw-st-kpi-val">' + esc(opt.selectorHintCount) + '</div><div class="gw-st-kpi-lbl">常驻控件选择器缓存</div></div>' +
      '    <div class="gw-st-kpi"><div class="gw-st-kpi-val">' + esc(opt.successRate) + '%</div><div class="gw-st-kpi-lbl">MCP 交互成功率（共 ' + esc(opt.totalCalls) + " 次）</div></div>" +
      '    <div class="gw-st-kpi"><div class="gw-st-kpi-val">' + esc(friction.length) + '</div><div class="gw-st-kpi-lbl">近期摩擦与慢调用记录</div></div>' +
      "  </div>" +
      '  <div class="gw-st-card">' +
      '    <div class="gw-st-row"><strong>4D 主动自检探针（滚动条 / 溢出 / 对比度 / 性能耗时）</strong>' +
      '      <div style="display:flex;gap:6px;align-items:center;">' +
      '        <button type="button" class="gw-st-btn ' + (st.pacing === "fast" ? "primary" : "") + '" data-st-act="set-pacing" data-val="fast">极速 0ms</button>' +
      '        <button type="button" class="gw-st-btn ' + (st.pacing === "demo" ? "primary" : "") + '" data-st-act="set-pacing" data-val="demo">演示 400ms</button>' +
      '        <button type="button" class="gw-st-btn primary" data-st-act="run-4d-audit">立即扫描当前界面</button>' +
      "      </div>" +
      "    </div>" +
      auditDetailHtml +
      "  </div>" +
      '  <div class="gw-st-grid2">' +
      '    <div class="gw-st-card"><strong>可用加速配方（发包与换人永久继承）</strong>';
    for (const r of recipes.slice(0, 10)) {
      html += '<div class="gw-st-item"><div class="gw-st-row"><strong>' + esc(r.name) + '</strong><span class="gw-st-badge">' + esc(r.tier) + ' · ' + esc(r.risk || "L0") + '</span></div><div class="gw-st-muted">' + esc(r.id) + " · " + esc(r.description) + "</div></div>";
    }
    html += '    </div><div class="gw-st-card"><strong>近期慢调用 / 摩擦反馈（已脱敏 PII）</strong>';
    if (!friction.length) {
      html += '<div class="gw-st-muted">暂无慢调用或失败摩擦记录，交互流畅。</div>';
    } else {
      for (const f of friction.slice(0, 8)) {
        html += '<div class="gw-st-item"><div class="gw-st-row"><strong>' + esc(f.tool) + '</strong><span class="gw-st-badge warn">' + esc(f.durMs) + 'ms</span></div><div class="gw-st-muted">' + esc(f.ts) + " · " + esc(f.hint) + "</div></div>";
      }
    }
    html += "    </div></div></div>";
    return html;
  }

  function renderStudio() {
    const modal = ensureModal();
    const body = st.tab === "creator" ? renderCreatorTab() : (st.tab === "skills" ? renderSkillsTab() : renderAccelTab());
    modal.innerHTML =
      '<div class="gw-studio-shell">' +
      '  <div class="gw-studio-header">' +
      '    <div class="gw-studio-brand"><span>GeoWorkspaceStudio 开发者工作台</span><span class="gw-st-badge ok">开发模式</span></div>' +
      '    <div class="gw-studio-tabs">' +
      '      <button type="button" class="gw-studio-tab ' + (st.tab === "creator" ? "active" : "") + '" data-st-tab="creator" data-st-act="switch-tab" data-val="creator">插件创造台</button>' +
      '      <button type="button" class="gw-studio-tab ' + (st.tab === "skills" ? "active" : "") + '" data-st-tab="skills" data-st-act="switch-tab" data-val="skills">Skill 中心</button>' +
      '      <button type="button" class="gw-studio-tab ' + (st.tab === "accel" ? "active" : "") + '" data-st-tab="accel" data-st-act="switch-tab" data-val="accel">MCP 加速与 4D 自检</button>' +
      "    </div>" +
      '    <button type="button" id="gw-dev-studio-close" class="gw-st-btn" data-st-act="close">关闭</button>' +
      "  </div>" +
      '  <div class="gw-studio-body">' + body + "</div>" +
      "</div>";
    const skSearch = document.getElementById("gw-sk-search");
    if (skSearch) {
      skSearch.addEventListener("input", (e) => {
        st.skillQuery = e.target.value || "";
        const wrap = document.getElementById("gw-sk-list");
        if (wrap) wrap.innerHTML = renderSkillListItems();
      });
    }
  }

  async function handleStudioAction(act, el) {
    try {
      if (act === "close") { closeStudio(); return; }
      if (act === "switch-tab") { st.tab = el.getAttribute("data-val") || "creator"; st.subView = "detail"; await refreshAll(); return; }
      if (act === "view-detail") { st.subView = "detail"; renderStudio(); return; }
      if (act === "view-scaffold") { st.subView = "scaffold"; renderStudio(); return; }
      if (act === "view-fork") { st.subView = "fork"; renderStudio(); return; }
      if (act === "view-dep") { st.subView = "dep"; renderStudio(); return; }
      if (act === "view-new-skill") { st.subView = "new_skill"; renderStudio(); return; }
      if (act === "sel-plugin") { st.selectedPluginId = el.getAttribute("data-id") || ""; st.subView = "detail"; renderStudio(); return; }
      if (act === "sel-skill") { st.selectedSkillId = el.getAttribute("data-id") || ""; st.subView = "detail"; await loadSkillContent(st.selectedSkillId); renderStudio(); return; }
      if (act === "toggle-creator") {
        const want = !(st.creator && st.creator.creatorMode);
        await api("/api/creator/mode", "POST", { enabled: want });
        toast(want ? "已开启创造模式（内核已只读保护）" : "已关闭创造模式");
        await refreshAll(); return;
      }
      if (act === "reload-plugins") {
        if (window.GWPlugins && window.GWPlugins.reload) await window.GWPlugins.reload();
        else await api("/api/plugins/reload", "POST", {});
        toast("插件注册表已热重载");
        await refreshAll(); return;
      }
      if (act === "submit-scaffold") {
        const res = await api("/api/creator/scaffold", "POST", {
          pluginId: document.getElementById("gw-sc-id")?.value,
          name: document.getElementById("gw-sc-name")?.value,
          category: document.getElementById("gw-sc-cat")?.value,
          uiSlot: document.getElementById("gw-sc-slot")?.value,
          description: document.getElementById("gw-sc-desc")?.value,
          withBackend: true,
        });
        st.selectedPluginId = res.pluginId;
        st.subView = "detail";
        if (window.GWPlugins && window.GWPlugins.reload) await window.GWPlugins.reload();
        toast("已生成新插件：" + res.pluginId);
        await refreshAll(); return;
      }
      if (act === "submit-fork") {
        const res = await api("/api/creator/fork", "POST", {
          sourceId: el.getAttribute("data-id"),
          targetId: document.getElementById("gw-fk-id")?.value,
          newName: document.getElementById("gw-fk-name")?.value,
          description: document.getElementById("gw-fk-desc")?.value,
        });
        st.selectedPluginId = res.pluginId;
        st.subView = "detail";
        if (window.GWPlugins && window.GWPlugins.reload) await window.GWPlugins.reload();
        toast(res.message || "派生成功");
        await refreshAll(); return;
      }
      if (act === "submit-dep-check") {
        const pkg = document.getElementById("gw-dep-pkg")?.value || "";
        const res = await api("/api/creator/dep-check", "POST", { package: pkg });
        const box = document.getElementById("gw-dep-result");
        if (box && res.result) {
          const r = res.result;
          box.innerHTML = (r.compliant ? "✅ <b>合规通过</b>" : "⛔ <b>未通过预审</b>") + " · 许可证：" + esc(r.license) + " · " + esc(r.reason);
        }
        return;
      }
      if (act === "validate-plugin") {
        const pid = el.getAttribute("data-id");
        const res = await api("/api/creator/validate", "POST", { pluginId: pid });
        st.lastValidation = { pluginId: pid, passed: !!res.passed, issues: res.issues || [] };
        toast(res.passed ? "插件规范校验通过（0 项错误）" : ("校验发现 " + (res.issues || []).length + " 项问题"), !res.passed);
        renderStudio(); return;
      }
      if (act === "export-plugin") {
        const res = await api("/api/creator/export", "POST", { pluginId: el.getAttribute("data-id") });
        toast(res.message || "导出成功");
        return;
      }
      if (act === "toggle-plugin") {
        await api("/api/plugins/toggle", "POST", { pluginId: el.getAttribute("data-id"), enabled: el.getAttribute("data-val") === "1" }); if (window.GWPlugins && window.GWPlugins.reload) await window.GWPlugins.reload();
        toast("已更新插件启用状态");
        await refreshAll(); return;
      }
      if (act === "reset-circuit") {
        await api("/api/plugins/reset-circuit", "POST", { pluginId: el.getAttribute("data-id") });
        toast("已重置插件熔断状态");
        await refreshAll(); return;
      }
      if (act === "toggle-safe-mode") {
        const en = el.getAttribute("data-val") === "1";
        await api("/api/plugins/safe-mode", "POST", { enabled: en });
        toast(en ? "已开启安全模式（所有外置插件已暂停）" : "已退出安全模式");
        await refreshAll(); return;
      }
      if (act === "submit-new-skill") {
        const res = await api("/api/skills/save", "POST", {
          id: document.getElementById("gw-nsk-id")?.value,
          name: document.getElementById("gw-nsk-name")?.value,
          category: document.getElementById("gw-nsk-cat")?.value,
          triggers: document.getElementById("gw-nsk-trig")?.value,
          content: document.getElementById("gw-nsk-body")?.value,
        });
        st.selectedSkillId = res.skill?.id || "";
        st.subView = "detail";
        toast("已保存自定义 Skill");
        await refreshAll(); return;
      }
      if (act === "save-skill-edit") {
        const sid = el.getAttribute("data-id");
        const cur = st.skills.find((x) => x.id === sid);
        await api("/api/skills/save", "POST", {
          id: sid,
          name: cur?.name || sid,
          category: cur?.category || "自定义",
          content: document.getElementById("gw-sk-editor")?.value || "",
        });
        toast("Skill 已保存");
        await refreshAll(); return;
      }
      if (act === "export-skill") {
        const res = await api("/api/skills/export", "POST", { id: el.getAttribute("data-id") });
        toast("已导出 Skill 包：" + (res.zipPath || ""));
        return;
      }
      if (act === "delete-skill") {
        await api("/api/skills/delete", "POST", { id: el.getAttribute("data-id") });
        st.selectedSkillId = "";
        toast("已删除自定义 Skill");
        await refreshAll(); return;
      }
      if (act === "sync-skills") {
        const res = await api("/api/skills/sync", "POST", {});
        toast(res.ok ? ("同步完成：" + (res.synced || []).length + " 项") : (res.error || "离线模式"), !res.ok);
        await refreshAll(); return;
      }
      if (act === "set-pacing") {
        const val = el.getAttribute("data-val") || "demo";
        await api("/api/mcp/pacing", "POST", { pacing: val });
        st.pacing = val;
        toast(val === "fast" ? "已切换为 MCP 极速模式（0ms）" : "已切换为 MCP 演示模式（400ms）");
        renderStudio(); return;
      }
      if (act === "run-4d-audit") {
        st.lastAudit = run4dAuditProbe();
        toast("4D 自检完成：检出 " + st.lastAudit.findingCount + " 项告警", st.lastAudit.findingCount > 0);
        renderStudio(); return;
      }
      if (act === "report-audit-finding") {
        const idx = Number(el.getAttribute("data-idx") || -1);
        const f = st.lastAudit && st.lastAudit.findings ? st.lastAudit.findings[idx] : null;
        if (f) {
          await api("/api/mcp/dev-issue/report", "POST", f);
          toast("已上报至持久化开发自检清单");
        }
        return;
      }
    } catch (err) {
      toast(String(err?.message || err), true);
    }
  }

  window.GWDevStudio = Object.freeze({ open: openStudio, close: closeStudio, refresh: refreshAll });

  function applyDevModeImmediate(next) {
    const flag = !!next;
    const changed = flag !== st.devMode;
    st.devMode = flag;
    if (!st.devMode && st.open) closeStudio();
    ensureRail();
    if (changed) {
      try { requestAnimationFrame(() => window.dispatchEvent(new Event("resize"))); } catch (_) {}
    }
  }

  window.addEventListener("gw:dev-mode-changed", (ev) => {
    applyDevModeImmediate(!!(ev && ev.detail && ev.detail.devMode));
  });

  // Sync left Dev rail immediately on startup + keep lightweight fallback poll
  setTimeout(refreshAll, 80);
  setInterval(() => {
    if (!document.hidden && !st.open) syncDevModeOnly();
  }, 6000);
})();
