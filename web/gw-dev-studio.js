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
    const isVis = (el) => {
      if (!el || !el.isConnected) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") <= 0.02) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8;
    };
    const rawContainers = document.querySelectorAll(
      "[role='dialog'], .gw-modal:not([hidden]), .gw-dialog:not([hidden]), .gw-sympro-dlg, .gw-symwb-dialog, .gw-slot-dialog, .gw-slot-window, .gw-cp-popover:not([hidden]), .gw-sel-portal, #gw-ai-drawer:not([hidden]), .gw-studio-right, .gw-studio-left, #gw-dev-rail:not([hidden]), header.titlebar, #left-dock:not([hidden]), #right-dock:not([hidden]), #layout-stage:not([hidden])"
    );
    const containers = Array.from(new Set(rawContainers)).filter((el) => {
      if (!isVis(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 30 && r.height >= 30;
    });
    let lowContrastCount = 0;
    let truncatedCount = 0;
    let overlapCount = 0;
    let orphanWrapCount = 0;
    let dumbButtonCount = 0;
    let nativeTitleCount = 0;
    let childOverflowCount = 0;
    let zIndexOccludedCount = 0;
    let viewportClippedCount = 0;
    for (const el of containers) {
      const isTopbar = el.matches && el.matches("header.titlebar");
      const ratioY = (!isTopbar && el.clientHeight > 0) ? el.scrollHeight / el.clientHeight : 1;
      if (ratioY > 2.2) {
        findings.push({
          category: "ux", severity: "medium", source: "ui_audit_4d",
          title: "检测到超长纵向滚动容器（滚动比 " + ratioY.toFixed(2) + "x）",
          message: "元素 " + (el.id || (el.className || "").toString().split(" ")[0]) + " 滚动高度/可视高度 = " + ratioY.toFixed(2) + "（阈值 2.2）",
          rootCause: "单列堆叠内容过多或弹窗高度不足，导致用户需大幅滚动",
          proposal: "改用双列网格布局或分 Tab 折叠次要字段，将滚动比控制在 2.2 以内",
        });
      }
      if (!isTopbar && el.scrollWidth > el.clientWidth + 8) {
        findings.push({
          category: "ux", severity: "medium", source: "ui_audit_4d",
          title: "检测到容器水平溢出（+" + Math.round(el.scrollWidth - el.clientWidth) + "px）",
          message: "元素 " + (el.id || (el.className || "").toString().split(" ")[0]) + " 出现水平滚动条",
          rootCause: "子元素缺少 min-width: 0 或长文本未做截断/换行",
          proposal: "为网格列添加 minmax(0, 1fr) 并对长路径/代码添加 overflow-wrap: anywhere",
        });
      }
      const formCtrls = Array.from(el.querySelectorAll("input, select, textarea, .gw-sympro-field")).slice(0, 80);
      for (const fc of formCtrls) {
        if (!isVis(fc)) continue;
        const fr = fc.getBoundingClientRect();
        const host = fc.closest(".gw-sympro-card, .gw-card, .gw-panel, [role='dialog'], .gw-cp-popover") || fc.parentElement;
        if (!host || !isVis(host)) continue;
        const hcs = getComputedStyle(host);
        if (hcs.overflowX === "auto" || hcs.overflowX === "scroll") continue;
        const hr = host.getBoundingClientRect();
        if (hr.width < 40) continue;
        const overR = Math.round(fr.right - hr.right);
        const overL = Math.round(hr.left - fr.left);
        if (overR > 3 || overL > 3) {
          childOverflowCount += 1;
          if (childOverflowCount <= 4) {
            findings.push({
              category: "ux", severity: "high", source: "ui_audit_4d",
              title: "检测到表单控件越界溢出父容器（+" + Math.max(overR, overL) + "px）",
              message: "控件 " + (fc.id || fc.getAttribute("aria-label") || fc.tagName) + " 越出容器 " + (host.id || (host.className || "").toString().split(" ")[0]),
              rootCause: "网格列未设置 minmax(0, 1fr) 或输入框缺少 min-width:0; width:100%; box-sizing:border-box",
              proposal: "为所有表单控件补齐 min-width:0; width:100%; box-sizing:border-box，网格列使用 minmax(0, 1fr)",
            });
          }
        }
      }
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
                category: "ux", severity: "high", source: "ui_audit_4d",
                title: "检测到低对比度文字（" + cr.toFixed(2) + ":1，主题=" + theme + "）",
                message: "控件「" + txt.slice(0, 20) + "」前景与背景对比度不足（要求 ≥ 4.5:1）",
                rootCause: "未对齐 --gw-panel / --gw-text / --gw-subtext 主题令牌或硬编码浅色/深色背景",
                proposal: "改用系统主题令牌并为 :root[data-gw-theme='dark'] 补齐高对比配色",
              });
            }
          }
        }
      }
      const truncNodes = Array.from(el.querySelectorAll("button, [role='tab'], .gw-st-badge, .gw-ai-tab")).slice(0, 40);
      for (const node of truncNodes) {
        const nr = node.getBoundingClientRect();
        if (nr.width < 12 || nr.height < 10) continue;
        if (node.scrollWidth > node.clientWidth + 4 && !node.getAttribute("data-gw-tip-title") && !node.getAttribute("aria-label")) {
          truncatedCount += 1;
          if (truncatedCount <= 3) {
            findings.push({
              category: "ux", severity: "low", source: "ui_audit_4d",
              title: "检测到控件文案溢出截断（+" + Math.round(node.scrollWidth - node.clientWidth) + "px）",
              message: "控件「" + (node.textContent || "").trim().slice(0, 24) + "」宽度不足且缺少 GWTooltip/aria-label 提示",
              rootCause: "按钮或页签固定宽度过窄或未留足弹性空间",
              proposal: "放宽容器宽度、精简按钮文案或补充 data-gw-tip-title 提示",
            });
          }
        }
      }
      const actionRows = Array.from(el.querySelectorAll(".gw-ai-actions, .gw-toolbar-row, .gw-dialog-foot, .modal-foot, .gw-st-actions, .gw-sympro-ft")).slice(0, 12);
      for (const row of actionRows) {
        const btns = Array.from(row.children).filter((c) => isVis(c));
        if (btns.length < 2) continue;
        const rects = btns.map((b) => ({ el: b, r: b.getBoundingClientRect() }));
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const a = rects[i].r, b = rects[j].r;
            const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ox > 4 && oy > 4) {
              overlapCount += 1;
              if (overlapCount <= 2) {
                findings.push({
                  category: "ux", severity: "high", source: "ui_audit_4d",
                  title: "检测到同排按钮发生重叠（" + Math.round(ox) + "x" + Math.round(oy) + "px）",
                  message: "容器 " + (row.className || row.tagName) + " 内控件位置冲突",
                  rootCause: "缺少 flex-wrap/gap 或绝对定位导致相邻控件重叠",
                  proposal: "使用 display:flex; flex-wrap:wrap; gap:6px 并移除硬编码负边距",
                });
              }
            }
          }
        }
        const rowsByTop = [];
        for (const item of rects) {
          const bucket = rowsByTop.find((bk) => Math.abs(bk.top - item.r.top) <= 8);
          if (bucket) bucket.items.push(item);
          else rowsByTop.push({ top: item.r.top, items: [item] });
        }
        if (rowsByTop.length >= 2 && rowsByTop[rowsByTop.length - 1].items.length === 1 && rowsByTop[0].items.length >= 3) {
          orphanWrapCount += 1;
          if (orphanWrapCount <= 2) {
            const orphanTxt = (rowsByTop[rowsByTop.length - 1].items[0].el.textContent || "").trim().slice(0, 18);
            findings.push({
              category: "ux", severity: "low", source: "ui_audit_4d",
              title: "检测到操作栏孤儿换行（尾行仅剩 1 个按钮）",
              message: "操作栏尾行孤立按钮「" + orphanTxt + "」，视觉上不够规整",
              rootCause: "同排按钮数量与容器宽度不匹配，导致末项单独折行",
              proposal: "改用 grid auto-fit 或合并次要按钮到折叠菜单/紧凑分组",
            });
          }
        }
      }
      const allBtns = Array.from(el.querySelectorAll("button")).slice(0, 60);
      for (const b of allBtns) {
        if (!isVis(b)) continue;
        const txt = (b.textContent || "").trim();
        const hasTip = !!(b.getAttribute("data-gw-tip-title") || b.getAttribute("aria-label"));
        if (b.getAttribute("title") && !b.getAttribute("data-gw-tip-title")) nativeTitleCount += 1;
        if (!txt && !hasTip && !b.getAttribute("title")) {
          dumbButtonCount += 1;
          if (dumbButtonCount <= 2) {
            findings.push({
              category: "ux", severity: "medium", source: "ui_audit_4d",
              title: "检测到无文案无标识的“哑巴按钮”",
              message: "容器 " + (el.id || (el.className || "").toString().split(" ")[0]) + " 存在无文字、无 aria-label、无 GWTooltip 的可见按钮",
              rootCause: "纯图标按钮漏写 aria-label 或 data-gw-tip-title，影响可访问性与 AI 精准识别",
              proposal: "为图标按钮补齐 aria-label 与 data-gw-tip-title / data-gw-tip-desc",
            });
          }
        }
      }
    }
    let maxBackdropZ = 0;
    const backdrops = Array.from(document.querySelectorAll("[class*='backdrop'], [class*='overlay'], .modal-mask")).filter((el) => {
      if (!isVis(el)) return false;
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed") return false;
      const r = el.getBoundingClientRect();
      return r.width > window.innerWidth * 0.5 && r.height > window.innerHeight * 0.5;
    });
    for (const bd of backdrops) {
      const z = parseInt(getComputedStyle(bd).zIndex, 10) || 0;
      if (z > maxBackdropZ) maxBackdropZ = z;
    }
    const floatingEls = Array.from(document.querySelectorAll(".gw-cp-popover, .gw-sel-portal, .gw-global-context, [role='menu'], [role='listbox']")).filter(isVis);
    for (const fl of floatingEls) {
      const fz = parseInt(getComputedStyle(fl).zIndex, 10) || 0;
      if (maxBackdropZ > 0 && fz <= maxBackdropZ) {
        zIndexOccludedCount += 1;
        findings.push({
          category: "ux", severity: "high", source: "ui_audit_4d",
          title: "检测到浮层被模态遮罩压住（z-index=" + fz + " <= 遮罩 " + maxBackdropZ + "）",
          message: "浮层 " + (fl.id || (fl.className || "").toString().split(" ")[0]) + " 渲染层级低于当前模态遮罩",
          rootCause: "未遵守全站 --zg-z-popover / --zg-z-modal 统一层级契约，业务样式硬编码了冲突 z-index",
          proposal: "模态遮罩统一使用 var(--zg-z-backdrop / --zg-z-modal-nested)，浮层统一使用 var(--zg-z-popover / --zg-z-menu)",
        });
      }
    }
    const boundedEls = Array.from(new Set(Array.from(document.querySelectorAll("[role='dialog'], .gw-sympro-dlg, .gw-symwb-dialog, .gw-cp-popover, .gw-sel-portal, .gw-global-context")))).filter(isVis);
    for (const be of boundedEls) {
      const r = be.getBoundingClientRect();
      const clipB = Math.round(r.bottom - window.innerHeight);
      const clipR = Math.round(r.right - window.innerWidth);
      const clipT = Math.round(-r.top);
      const clipL = Math.round(-r.left);
      const maxClip = Math.max(clipB, clipR, clipT, clipL);
      if (maxClip > 3) {
        viewportClippedCount += 1;
        if (viewportClippedCount <= 3) {
          findings.push({
            category: "ux", severity: "high", source: "ui_audit_4d",
            title: "检测到弹窗/浮层被视口边界裁切（越界 " + maxClip + "px）",
            message: "元素 " + (be.id || (be.className || "").toString().split(" ")[0]) + " 超出屏幕可视区域（bottom+" + clipB + ", right+" + clipR + "）",
            rootCause: "弹出层定位或弹窗高度未做视口边界安全钳制",
            proposal: "弹出定位按 window.innerHeight / innerWidth 钳制并支持向上翻转，弹窗设置 max-height: 92vh",
          });
        }
      }
    }
    const recentRuntimeErrors = (window.__gwRuntimeSentinel && typeof window.__gwRuntimeSentinel.snapshot === "function")
      ? window.__gwRuntimeSentinel.snapshot(10)
      : [];
    const severeRuntimeErrs = recentRuntimeErrors.filter((x) =>
      x.kind === "js_error" || x.kind === "unhandled_rejection" || x.kind === "api_5xx" || x.kind === "api_4xx"
    );
    if (severeRuntimeErrs.length > 0) {
      findings.push({
        category: "runtime", severity: "high", source: "ui_audit_4d",
        title: "检测到前端运行时异常或接口报错（" + severeRuntimeErrs.length + " 条）",
        message: severeRuntimeErrs.slice(-2).map((x) => `[${x.kind}] ${x.message}`).join(" | "),
        rootCause: "前端脚本未捕获异常或接口返回 4xx/5xx",
        proposal: "根据 runtimeErrors 堆栈定位对应前端事件处理器或后端接口并修复，严禁静默忽略 4xx",
      });
    }
    const navEntries = performance.getEntriesByType ? performance.getEntriesByType("navigation") : [];
    const loadMs = navEntries.length ? Math.round(navEntries[0].domContentLoadedEventEnd || 0) : 0;
    return {
      ok: true, theme, scannedContainers: containers.length, domLoadMs: loadMs,
      lowContrastCount, truncatedCount, overlapCount, orphanWrapCount, dumbButtonCount, nativeTitleCount,
      childOverflowCount, zIndexOccludedCount, viewportClippedCount,
      runtimeErrorCount: severeRuntimeErrs.length,
      recentRuntimeErrors: recentRuntimeErrors.slice(-5),
      findingCount: findings.length, findings,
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
    pluginQuery: "",
    pluginFilter: "all", // all | enabled | disabled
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
      rail.setAttribute("aria-label", "工作站左侧功能条");
      rail.hidden = false;
      rail.innerHTML =
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="creator" aria-label="插件管理" data-gw-tip-title="插件管理" data-gw-tip-desc="已安装插件 · 启停 · 校验与导出">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>' +
        '  <span class="gw-rail-dot" id="gw-rail-creator-dot" hidden></span>' +
        "</button>" +
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="skills" data-gw-dev-only="1" aria-label="Skill 中心" data-gw-tip-title="Skill 中心" data-gw-tip-desc="系统内置 · 导入导出 · 在线同步">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>' +
        "</button>" +
        '<div class="gw-rail-sep" data-gw-dev-only="1"></div>' +
        '<button type="button" class="gw-rail-btn" data-gw-rail-open="accel" data-gw-dev-only="1" aria-label="MCP 加速引擎与 4D 主动自检" data-gw-tip-title="MCP 加速引擎" data-gw-tip-desc="配方加速统计与 4D 主动自检">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>' +
        "</button>" +
        '<button type="button" class="gw-rail-btn" id="gw-rail-notepad-btn" data-gw-rail-notepad="1" data-gw-dev-only="1" aria-label="AI 思考记事本" data-gw-tip-title="记事本" data-gw-tip-desc="打开或关闭 AI 实时思考记事本窗口">' +
        '  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>' +
        "</button>";
      rail.addEventListener("click", async (e) => {
        const npBtn = e.target.closest("[data-gw-rail-notepad]");
        if (npBtn) {
          try {
            if (window.GWAiNotepad) {
              if (window.GWAiNotepad.isOpen()) await window.GWAiNotepad.close();
              else await window.GWAiNotepad.open();
            } else if (window.GWExtensions?.run) {
              await window.GWExtensions.run("gw.ai-notepad.open");
            }
          } catch (err) {
            toast("记事本打开失败：" + (err?.message || err), true);
          }
          ensureRail();
          return;
        }
        const btn = e.target.closest("[data-gw-rail-open]");
        if (!btn) return;
        const targetTab = st.devMode ? (btn.getAttribute("data-gw-rail-open") || "creator") : "creator";
        if (st.open && st.tab === targetTab) closeStudio();
        else openStudio(targetTab);
      });
      const workbody = document.querySelector(".workbody");
      if (workbody) workbody.insertBefore(rail, workbody.firstChild);
      else document.body.appendChild(rail);
    }
    rail.hidden = false;
    rail.querySelectorAll("[data-gw-dev-only]").forEach((el) => {
      el.hidden = !st.devMode;
    });
    const dot = document.getElementById("gw-rail-creator-dot");
    if (dot) dot.hidden = !(st.devMode && st.creator && st.creator.creatorMode);
    rail.querySelectorAll(".gw-rail-btn[data-gw-rail-open]").forEach((b) => {
      b.classList.toggle("active", st.open && b.getAttribute("data-gw-rail-open") === st.tab);
    });
    const npBtn = document.getElementById("gw-rail-notepad-btn");
    if (npBtn) {
      const npOpen = Boolean(window.GWAiNotepad && window.GWAiNotepad.isOpen());
      npBtn.classList.toggle("active", npOpen);
      npBtn.setAttribute("aria-pressed", npOpen ? "true" : "false");
    }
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
        if (e.target === modal) { closeStudio(); return; }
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
        if (!st.devMode && st.open) {
          if (st.tab !== "creator") st.tab = "creator";
          if (st.subView === "scaffold" || st.subView === "fork") st.subView = "detail";
          renderStudio();
        } else if (st.open) {
          renderStudio();
        }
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
    if (st.open) {
      if (!st.devMode && st.tab !== "creator") st.tab = "creator";
      const [c, sk, opt] = await Promise.all([
        api("/api/creator/status", "GET").catch(() => null),
        st.devMode ? api("/api/skills/list", "GET").catch(() => null) : Promise.resolve(null),
        st.devMode ? api("/api/mcp/optimizer/summary", "GET").catch(() => null) : Promise.resolve(null),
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

  function pluginInitial(name) {
    const t = String(name || "P").trim();
    return t ? t.slice(0, 1).toUpperCase() : "P";
  }

  function renderPluginListItems(plugins, sel) {
    const q = (st.pluginQuery || "").toLowerCase();
    const flt = st.pluginFilter || "all";
    const list = plugins.filter((p) => {
      if (flt === "enabled" && !p.enabled) return false;
      if (flt === "disabled" && p.enabled) return false;
      if (!q) return true;
      return (String(p.name || "") + " " + String(p.id || "") + " " + String(p.description || "")).toLowerCase().includes(q);
    });
    if (!list.length) {
      return '<div class="gw-st-muted" style="padding:16px 4px;text-align:center;">未匹配到插件</div>';
    }
    let html = "";
    for (const p of list) {
      const isSel = sel && sel.id === p.id;
      const dotCls = p.circuitOpen ? "err" : (p.enabled ? "" : "off");
      html +=
        '<div class="gw-plg-item ' + (isSel ? "selected" : "") + '" data-st-act="sel-plugin" data-id="' + esc(p.id) + '">' +
        '  <div class="gw-plg-avatar">' + esc(pluginInitial(p.name)) + '</div>' +
        '  <div class="gw-plg-meta">' +
        '    <div class="gw-plg-name-row"><span class="gw-plg-name">' + esc(p.name) + '</span><span class="gw-status-dot ' + dotCls + '" data-gw-tip-title="' + (p.circuitOpen ? "异常熔断" : (p.enabled ? "运行中" : "已禁用")) + '"></span></div>' +
        '    <div class="gw-plg-sub">v' + esc(p.version) + ' · ' + esc(p.origin) + (p.derivedFrom ? ' · 派生' : '') + '</div>' +
        '  </div>' +
        '</div>';
    }
    return html;
  }

  function renderPluginsWindow() {
    const c = st.creator || { creatorMode: false, safeMode: false, plugins: [], plans: [] };
    const plugins = Array.isArray(c.plugins) ? c.plugins : [];
    const enabledCount = plugins.filter((p) => p.enabled && !p.circuitOpen).length;
    const sel = plugins.find((p) => p.id === st.selectedPluginId) || plugins[0] || null;

    const devStrip = st.devMode
      ? ('<div class="gw-dev-strip">' +
         '  <div class="gw-dev-strip-top"><span>插件沙箱 · 创造模式</span><span class="gw-st-badge ' + (c.creatorMode ? "ok" : "muted") + '">' + (c.creatorMode ? "已开启" : "未开启") + '</span></div>' +
         '  <div class="gw-dev-strip-btns">' +
         '    <button type="button" class="gw-st-btn ' + (c.creatorMode ? "" : "primary") + '" data-st-act="toggle-creator" data-gw-human-only="true">' + (c.creatorMode ? "关闭创造模式" : "开启创造模式") + '</button>' +
         '    <button type="button" class="gw-st-btn" data-st-act="view-scaffold">+ 新建插件</button>' +
         '    <button type="button" class="gw-st-btn" data-st-act="view-dep">依赖审查</button>' +
         '  </div>' +
         '</div>')
      : '';

    const leftHtml =
      '<input id="gw-plg-search" class="gw-st-input" value="' + esc(st.pluginQuery) + '" placeholder="搜索插件名称、ID 或说明..." />' +
      '<div class="gw-filter-pills">' +
      '  <button type="button" class="gw-filter-pill ' + (st.pluginFilter === "all" ? "active" : "") + '" data-st-act="filter-plugin" data-val="all">全部 (' + plugins.length + ')</button>' +
      '  <button type="button" class="gw-filter-pill ' + (st.pluginFilter === "enabled" ? "active" : "") + '" data-st-act="filter-plugin" data-val="enabled">已启用 (' + enabledCount + ')</button>' +
      '  <button type="button" class="gw-filter-pill ' + (st.pluginFilter === "disabled" ? "active" : "") + '" data-st-act="filter-plugin" data-val="disabled">已禁用 (' + (plugins.length - enabledCount) + ')</button>' +
      '</div>' +
      devStrip +
      '<div id="gw-plg-list" class="gw-st-list-wrap">' + renderPluginListItems(plugins, sel) + '</div>';

    let rightHtml = "";
    if (st.devMode && st.subView === "scaffold") {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong style="font-size:15px;">新建 Drop-In 插件脚手架</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">← 返回详情</button></div>' +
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
        '    </select></label>' +
        '  </div>' +
        '  <label>功能简介<input id="gw-sc-desc" class="gw-st-input" placeholder="简述该插件的业务目标与核心复用能力" /></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-scaffold">生成插件并热加载</button></div>' +
        '</div>';
    } else if (st.devMode && st.subView === "fork" && sel) {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong style="font-size:15px;">基于「' + esc(sel.name) + '」派生二次开发</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">← 返回详情</button></div>' +
        '  <div class="gw-st-muted">源插件 ' + esc(sel.id) + ' 将保持 100% 完好不受影响，新插件自动记录 derivedFrom 血缘。</div>' +
        '  <div class="gw-st-grid2">' +
        '    <label>新插件 ID<input id="gw-fk-id" class="gw-st-input" value="' + esc(sel.id) + '-v2" /></label>' +
        '    <label>新插件名称<input id="gw-fk-name" class="gw-st-input" value="' + esc(sel.name) + ' (二次开发)" /></label>' +
        '  </div>' +
        '  <label>改造说明<input id="gw-fk-desc" class="gw-st-input" placeholder="说明本次二次开发的定制方向" /></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-fork" data-id="' + esc(sel.id) + '">立即派生新插件</button></div>' +
        '</div>';
    } else if (st.subView === "dep") {
      rightHtml =
        '<div class="gw-st-card">' +
        '  <div class="gw-st-row"><strong style="font-size:15px;">开源与国产化第三方依赖预检</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">← 返回详情</button></div>' +
        '  <div class="gw-st-muted">仅放行 MIT / Apache-2.0 / BSD / MPL-2.0 / MulanPSL-2.0 等开源协议且适配国产化/国内镜像的依赖，隔离安装至 plugins/&lt;id&gt;/.deps/。</div>' +
        '  <div class="gw-st-row"><input id="gw-dep-pkg" class="gw-st-input" style="flex:1;min-width:200px;" placeholder="输入 Python 包名，如 openpyxl、dmPython、psycopg2-binary" /><button type="button" class="gw-st-btn primary" data-st-act="submit-dep-check">合规预检</button></div>' +
        '  <div id="gw-dep-result" class="gw-callout">输入包名点击「合规预检」查看许可证与国产化适配结果。</div>' +
        '</div>';
    } else if (sel) {
      const val = st.lastValidation && st.lastValidation.pluginId === sel.id ? st.lastValidation : null;
      rightHtml =
        '<div class="gw-hero-head">' +
        '  <div class="gw-hero-left">' +
        '    <div class="gw-plg-avatar lg">' + esc(pluginInitial(sel.name)) + '</div>' +
        '    <div style="min-width:0;">' +
        '      <h3 class="gw-hero-title">' + esc(sel.name) + '</h3>' +
        '      <div class="gw-hero-tags">' +
        '        <span class="gw-st-badge ' + (sel.circuitOpen ? "danger" : (sel.enabled ? "ok" : "muted")) + '">' + (sel.circuitOpen ? "异常熔断" : (sel.enabled ? "已启用" : "已禁用")) + '</span>' +
        '        <span class="gw-st-badge">' + esc(sel.uiSlot || "dialog.modal") + '</span>' +
        '        <span class="gw-st-badge muted">v' + esc(sel.version) + ' · ' + esc(sel.origin) + '</span>' +
        '      </div>' +
        '    </div>' +
        '  </div>' +
        '  <div class="gw-hero-actions">' +
        '    <button type="button" class="gw-st-btn ' + (sel.enabled ? "" : "primary") + '" data-st-act="toggle-plugin" data-id="' + esc(sel.id) + '" data-val="' + (sel.enabled ? "0" : "1") + '">' + (sel.enabled ? "禁用" : "启用") + '</button>' +
        (sel.circuitOpen ? '    <button type="button" class="gw-st-btn danger" data-st-act="reset-circuit" data-id="' + esc(sel.id) + '">解除熔断</button>' : '') +
        (st.devMode ? '    <button type="button" class="gw-st-btn primary" data-st-act="view-fork">派生二次开发</button>' : '') +
        '    <button type="button" class="gw-st-btn" data-st-act="validate-plugin" data-id="' + esc(sel.id) + '">规范校验</button>' +
        '    <button type="button" class="gw-st-btn" data-st-act="export-plugin" data-id="' + esc(sel.id) + '">导出包</button>' +
        '  </div>' +
        '</div>' +
        '<p class="gw-hero-desc">' + esc(sel.description || "暂无插件简介。") + '</p>' +
        '<div class="gw-meta-tiles">' +
        '  <div class="gw-meta-tile"><span class="gw-meta-k">插件标识（ID）</span><span class="gw-meta-v">' + esc(sel.id) + '</span></div>' +
        '  <div class="gw-meta-tile"><span class="gw-meta-k">版本与来源</span><span class="gw-meta-v">v' + esc(sel.version) + ' · ' + esc(sel.origin) + '</span></div>' +
        '  <div class="gw-meta-tile"><span class="gw-meta-k">后端运行态</span><span class="gw-meta-v">' + (sel.hasBackend ? "已启用 backend.py" : "纯前端扩展") + '</span></div>' +
        '  <div class="gw-meta-tile"><span class="gw-meta-k">独立依赖环境</span><span class="gw-meta-v">' + (sel.hasDeps ? "已挂载独立 .deps/" : "无额外第三方依赖") + '</span></div>' +
        '</div>' +
        (sel.derivedFrom ? '<div class="gw-callout"><b>派生血缘：</b>衍生自 ' + esc(sel.derivedFrom.name || sel.derivedFrom.id) + '（' + esc(sel.derivedFrom.forkedAt || "") + '）</div>' : '') +
        (val ? ('<div class="gw-callout ' + (val.passed ? "ok" : "warn") + '">' + (val.passed ? "✅ 规范校验通过：0 项错误，符合 manifest / 禁原生弹窗 / 主题令牌规范。" : ("⚠️ 校验发现 " + (val.issues || []).length + " 项问题：" + (val.issues || []).map((x) => esc(typeof x === "string" ? x : (x.message || JSON.stringify(x)))).join("；"))) + '</div>') : '') +
        '<div class="gw-path-foot"><span>用户持久化插件目录</span><code>' + esc(c.userPluginsDir || "") + '</code></div>';
    } else {
      rightHtml = '<div class="gw-callout">暂无已发现插件，点击右上角「热重载」刷新插件列表。</div>';
    }

    return (
      '<div class="gw-studio-shell gw-win-plugins">' +
      '  <div class="gw-studio-header">' +
      '    <div class="gw-win-title-group">' +
      '      <div class="gw-win-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg></div>' +
      '      <div class="gw-win-title-text">' +
      '        <div class="gw-win-title-row"><h2>插件管理</h2><span class="gw-st-badge ' + (st.devMode ? "ok" : "muted") + '">' + (st.devMode ? "开发模式" : "使用模式") + '</span></div>' +
      '        <div class="gw-win-sub">共 ' + plugins.length + ' 个插件 · ' + enabledCount + ' 个运行中' + (c.safeMode ? ' · 安全模式已开启' : '') + '</div>' +
      '      </div>' +
      '    </div>' +
      '    <div class="gw-win-actions">' +
      (!st.devMode ? '      <button type="button" class="gw-st-btn" data-st-act="view-dep">依赖审查</button>' : '') +
      '      <button type="button" class="gw-st-btn" data-st-act="reload-plugins">热重载</button>' +
      '      <button type="button" class="gw-st-btn ' + (c.safeMode ? "danger" : "") + '" data-st-act="toggle-safe-mode" data-val="' + (c.safeMode ? "0" : "1") + '">' + (c.safeMode ? "退出安全模式" : "安全模式") + '</button>' +
      '      <button type="button" id="gw-dev-studio-close" class="gw-win-close" data-st-act="close" aria-label="关闭">×</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="gw-studio-body"><div class="gw-studio-split"><div class="gw-studio-left">' + leftHtml + '</div><div class="gw-studio-right">' + rightHtml + '</div></div></div>' +
      '</div>'
    );
  }

  function renderSkillListItems() {
    const q = (st.skillQuery || "").toLowerCase();
    const list = (st.skills || []).filter((s) => !q || (s.id + " " + s.name + " " + s.category + " " + s.description).toLowerCase().includes(q));
    const sel = list.find((s) => s.id === st.selectedSkillId) || list[0] || null;
    if (!list.length) {
      return '<div class="gw-st-muted" style="padding:16px 4px;text-align:center;">未匹配到相关 Skill</div>';
    }
    let html = "";
    for (const sk of list) {
      html +=
        '<div class="gw-plg-item ' + (sel && sel.id === sk.id ? "selected" : "") + '" data-st-act="sel-skill" data-id="' + esc(sk.id) + '">' +
        '  <div class="gw-plg-meta">' +
        '    <div class="gw-plg-name-row"><span class="gw-plg-name">' + esc(sk.name) + '</span><span class="gw-st-badge ' + (sk.readonly ? "muted" : "ok") + '">' + (sk.readonly ? "内置" : "自定义") + '</span></div>' +
        '    <div class="gw-plg-sub">' + esc(sk.category) + ' · ' + esc(sk.id) + '</div>' +
        '  </div>' +
        '</div>';
    }
    return html;
  }

  function renderSkillsWindow() {
    const all = st.skills || [];
    const builtinCount = all.filter((s) => s.readonly).length;
    const customCount = all.length - builtinCount;
    const q = (st.skillQuery || "").toLowerCase();
    const list = all.filter((s) => !q || (s.id + " " + s.name + " " + s.category + " " + s.description).toLowerCase().includes(q));
    const sel = list.find((s) => s.id === st.selectedSkillId) || list[0] || null;
    const reg = st.skillRegistry || {};

    const leftHtml =
      '<input id="gw-sk-search" class="gw-st-input" value="' + esc(st.skillQuery) + '" placeholder="搜索内置或自定义 Skill..." />' +
      '<div id="gw-sk-list" class="gw-st-list-wrap">' + renderSkillListItems() + '</div>';

    let rightHtml = "";
    let paneCls = "gw-studio-right gw-doc-pane";
    if (st.subView === "new_skill") {
      paneCls = "gw-studio-right";
      rightHtml =
        '<div class="gw-st-card" style="flex:1;">' +
        '  <div class="gw-st-row"><strong style="font-size:15px;">新建自定义 Skill</strong><button type="button" class="gw-st-btn" data-st-act="view-detail">← 返回文档</button></div>' +
        '  <div class="gw-st-grid2">' +
        '    <label>Skill ID<input id="gw-nsk-id" class="gw-st-input" placeholder="如 taizhou-cadastral-rules" /></label>' +
        '    <label>名称<input id="gw-nsk-name" class="gw-st-input" placeholder="如 泰州权籍入库业务规范" /></label>' +
        '    <label>分类<input id="gw-nsk-cat" class="gw-st-input" value="业务规范" /></label>' +
        '    <label>触发关键词（逗号分隔）<input id="gw-nsk-trig" class="gw-st-input" placeholder="泰州, 权籍, 入库" /></label>' +
        '  </div>' +
        '  <label style="flex:1;min-height:0;">Skill 正文（Markdown）<textarea id="gw-nsk-body" class="gw-st-textarea gw-doc-editor" placeholder="# 规范内容&#10;1. ..."></textarea></label>' +
        '  <div><button type="button" class="gw-st-btn primary" data-st-act="submit-new-skill">保存自定义 Skill</button></div>' +
        '</div>';
    } else if (sel) {
      rightHtml =
        '<div class="gw-st-row" style="padding-bottom:10px;border-bottom:1px solid var(--gw-line,#e2e8f0);">' +
        '  <div style="min-width:0;">' +
        '    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><strong style="font-size:17px;">' + esc(sel.name) + '</strong><span class="gw-st-badge">' + esc(sel.category) + '</span><span class="gw-st-badge muted">' + esc(sel.id) + '</span></div>' +
        '    <div class="gw-st-muted" style="margin-top:4px;">' + esc(sel.description) + '</div>' +
        '  </div>' +
        '  <div style="display:flex;gap:6px;flex-shrink:0;">' +
        '    <button type="button" class="gw-st-btn" data-st-act="export-skill" data-id="' + esc(sel.id) + '">导出 .gwskill.zip</button>' +
        (!sel.readonly ? '    <button type="button" class="gw-st-btn primary" data-st-act="save-skill-edit" data-id="' + esc(sel.id) + '">保存修改</button>' : '') +
        (!sel.readonly ? '    <button type="button" class="gw-st-btn danger" data-st-act="delete-skill" data-id="' + esc(sel.id) + '">删除</button>' : '') +
        '  </div>' +
        '</div>' +
        '<textarea id="gw-sk-editor" class="gw-st-textarea gw-doc-editor"' + (sel.readonly ? ' readonly' : '') + '>' + esc(st.selectedSkillContent) + '</textarea>' +
        '<div class="gw-st-muted" style="font-size:11.5px;">' + (sel.readonly ? '🔒 系统内置规范（只读受保护），外接 AI 可通过 MCP 随时检索调用。' : '✏️ 自定义规范可自由编辑，保存后立即对 MCP AI 生效。') + '</div>';
    } else {
      rightHtml = '<div class="gw-callout">请从左侧选择一个 Skill 查看规范内容，或点击右上角「+ 新建 Skill」。</div>';
    }

    return (
      '<div class="gw-studio-shell gw-win-skills">' +
      '  <div class="gw-studio-header">' +
      '    <div class="gw-win-title-group">' +
      '      <div class="gw-win-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></div>' +
      '      <div class="gw-win-title-text">' +
      '        <div class="gw-win-title-row"><h2>Skill 中心</h2><span class="gw-st-badge ok">规范知识库</span></div>' +
      '        <div class="gw-win-sub">系统内置 ' + builtinCount + ' · 自定义 ' + customCount + ' · ' + esc(reg.lastSyncStatus || "离线可用") + '</div>' +
      '      </div>' +
      '    </div>' +
      '    <div class="gw-win-actions">' +
      '      <button type="button" class="gw-st-btn" data-st-act="sync-skills">在线同步</button>' +
      '      <button type="button" class="gw-st-btn primary" data-st-act="view-new-skill">+ 新建 Skill</button>' +
      '      <button type="button" id="gw-dev-studio-close" class="gw-win-close" data-st-act="close" aria-label="关闭">×</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="gw-studio-body"><div class="gw-studio-split"><div class="gw-studio-left">' + leftHtml + '</div><div class="' + paneCls + '">' + rightHtml + '</div></div></div>' +
      '</div>'
    );
  }

  function renderAccelWindow() {
    const opt = st.optimizer || { totalCalls: 0, successRate: 100, recipeCount: 0, selectorHintCount: 0, recipes: [], recentFriction: [] };
    const recipes = Array.isArray(opt.recipes) ? opt.recipes : [];
    const friction = Array.isArray(opt.recentFriction) ? opt.recentFriction : [];
    const audit = st.lastAudit;

    let auditDetailHtml = "";
    if (audit) {
      auditDetailHtml =
        '<div class="gw-callout ' + (audit.findingCount === 0 ? "ok" : "warn") + '">主题：<b>' + esc(audit.theme) + '</b> · 已扫描 <b>' + esc(audit.scannedContainers) + '</b> 个容器 · 检出 <b>' + esc(audit.findingCount) + '</b> 项告警（首屏 DOM ' + esc(audit.domLoadMs) + 'ms）</div>';
      if (audit.findings && audit.findings.length) {
        for (let i = 0; i < audit.findings.length; i++) {
          const f = audit.findings[i];
          auditDetailHtml +=
            '<div class="gw-st-item">' +
            '  <div class="gw-st-row"><strong>' + esc(f.title) + '</strong><div style="display:flex;gap:6px;align-items:center;"><span class="gw-st-badge ' + (f.severity === "high" ? "danger" : "warn") + '">' + esc(f.severity) + '</span><button type="button" class="gw-st-btn" data-st-act="report-audit-finding" data-idx="' + i + '">上报自检</button></div></div>' +
            '  <div class="gw-st-muted">' + esc(f.message) + ' · 建议：' + esc(f.proposal) + '</div>' +
            '</div>';
        }
      }
    } else {
      auditDetailHtml = '<div class="gw-st-muted">点击右侧「立即扫描当前界面」，实时核验可见弹窗、面板溢出、层级遮挡与主题对比度。</div>';
    }

    let recipeListHtml = "";
    for (const r of recipes.slice(0, 14)) {
      recipeListHtml +=
        '<div class="gw-st-item">' +
        '  <div class="gw-st-row"><strong>' + esc(r.name) + '</strong><span class="gw-st-badge">' + esc(r.tier) + ' · ' + esc(r.risk || "L0") + '</span></div>' +
        '  <div class="gw-st-muted">' + esc(r.id) + ' · ' + esc(r.description) + '</div>' +
        '</div>';
    }

    let frictionListHtml = "";
    if (!friction.length) {
      frictionListHtml = '<div class="gw-empty-ok"><strong>✅ 交互运行流畅</strong><span>近期暂无慢调用或失败摩擦记录</span></div>';
    } else {
      for (const f of friction.slice(0, 10)) {
        frictionListHtml +=
          '<div class="gw-st-item">' +
          '  <div class="gw-st-row"><strong>' + esc(f.tool || f.command || "mcp") + '</strong><span class="gw-st-badge warn">' + esc(f.durationMs || 0) + 'ms</span></div>' +
          '  <div class="gw-st-muted">' + esc(f.reason || f.error || "慢调用") + '</div>' +
          '</div>';
      }
    }

    return (
      '<div class="gw-studio-shell gw-win-accel">' +
      '  <div class="gw-studio-header">' +
      '    <div class="gw-win-title-group">' +
      '      <div class="gw-win-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></div>' +
      '      <div class="gw-win-title-text">' +
      '        <div class="gw-win-title-row"><h2>MCP 加速与 4D 自检</h2><span class="gw-st-badge warn">实时遥测</span></div>' +
      '        <div class="gw-win-sub">三级继承加速配方 · 控件选择器缓存 · 4D 界面与性能探针</div>' +
      '      </div>' +
      '    </div>' +
      '    <div class="gw-win-actions">' +
      '      <div class="gw-seg-group" role="group" aria-label="MCP 执行节奏">' +
      '        <button type="button" class="gw-seg-btn ' + (st.pacing === "fast" ? "active" : "") + '" data-st-act="set-pacing" data-val="fast">极速 0ms</button>' +
      '        <button type="button" class="gw-seg-btn ' + (st.pacing === "demo" ? "active" : "") + '" data-st-act="set-pacing" data-val="demo">演示 400ms</button>' +
      '      </div>' +
      '      <button type="button" id="gw-dev-studio-close" class="gw-win-close" data-st-act="close" aria-label="关闭">×</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="gw-studio-body">' +
      '    <div class="gw-dash-canvas">' +
      '      <div class="gw-st-kpis">' +
      '        <div class="gw-st-kpi"><div class="gw-st-kpi-val">' + esc(opt.recipeCount) + '</div><div class="gw-st-kpi-lbl">三级加速配方</div><div class="gw-st-kpi-cap">黄金 ' + esc(opt.goldenCount || 0) + ' / 插件 ' + esc(opt.pluginCount || 0) + ' / 沉淀 ' + esc(opt.learnedCount || 0) + '</div></div>' +
      '        <div class="gw-st-kpi kpi-info"><div class="gw-st-kpi-val">' + esc(opt.selectorHintCount) + '</div><div class="gw-st-kpi-lbl">控件选择器缓存</div><div class="gw-st-kpi-cap">命中免扫描直达</div></div>' +
      '        <div class="gw-st-kpi kpi-good"><div class="gw-st-kpi-val">' + esc(opt.successRate) + '%</div><div class="gw-st-kpi-lbl">MCP 交互成功率</div><div class="gw-st-kpi-cap">累计调用 ' + esc(opt.totalCalls) + ' 次</div></div>' +
      '        <div class="gw-st-kpi kpi-warn"><div class="gw-st-kpi-val">' + esc(friction.length) + '</div><div class="gw-st-kpi-lbl">近期摩擦记录</div><div class="gw-st-kpi-cap">已自动脱敏 PII</div></div>' +
      '      </div>' +
      '      <div class="gw-st-card">' +
      '        <div class="gw-st-row"><div><strong style="font-size:14px;">4D 主动自检探针</strong><span class="gw-st-muted" style="margin-left:8px;">滚动条 / 溢出 / 对比度 / 渲染耗时</span></div><button type="button" class="gw-st-btn primary" data-st-act="run-4d-audit">立即扫描当前界面</button></div>' +
      auditDetailHtml +
      '      </div>' +
      '      <div class="gw-dash-cols">' +
      '        <div class="gw-st-card"><div class="gw-st-row"><strong>可用加速配方</strong><span class="gw-st-badge muted">' + recipes.length + ' 项</span></div><div class="gw-dash-list">' + recipeListHtml + '</div></div>' +
      '        <div class="gw-st-card"><div class="gw-st-row"><strong>近期慢调用与摩擦反馈</strong><span class="gw-st-badge ' + (friction.length ? "warn" : "ok") + '">' + friction.length + ' 条</span></div><div class="gw-dash-list">' + frictionListHtml + '</div></div>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>'
    );
  }

  function renderStudio() {
    const modal = ensureModal();
    if (!st.devMode && st.tab !== "creator") st.tab = "creator";
    const winTitle = st.tab === "skills" ? "Skill 中心" : (st.tab === "accel" ? "MCP 加速与 4D 自检" : "插件管理");
    modal.setAttribute("aria-label", winTitle);
    modal.innerHTML = st.tab === "skills"
      ? renderSkillsWindow()
      : (st.tab === "accel" ? renderAccelWindow() : renderPluginsWindow());

    const plgSearch = document.getElementById("gw-plg-search");
    if (plgSearch) {
      plgSearch.addEventListener("input", (e) => {
        st.pluginQuery = e.target.value || "";
        const c = st.creator || { plugins: [] };
        const plugins = Array.isArray(c.plugins) ? c.plugins : [];
        const sel = plugins.find((x) => x.id === st.selectedPluginId) || plugins[0] || null;
        const wrap = document.getElementById("gw-plg-list");
        if (wrap) wrap.innerHTML = renderPluginListItems(plugins, sel);
      });
    }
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
      if (act === "filter-plugin") { st.pluginFilter = el.getAttribute("data-val") || "all"; renderStudio(); return; }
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
    if (!st.devMode && st.open) {
      if (st.tab !== "creator") st.tab = "creator";
      if (st.subView === "scaffold" || st.subView === "fork") st.subView = "detail";
    }
    if (st.open) renderStudio();
    ensureRail();
    if (changed) {
      try { requestAnimationFrame(() => window.dispatchEvent(new Event("resize"))); } catch (_) {}
    }
  }

  window.addEventListener("gw:dev-mode-changed", (ev) => {
    applyDevModeImmediate(!!(ev && ev.detail && ev.detail.devMode));
  });

  window.addEventListener("gw:notepad-state", (ev) => {
    const npBtn = document.getElementById("gw-rail-notepad-btn");
    if (npBtn) {
      const npOpen = Boolean(ev && ev.detail && ev.detail.isOpen);
      npBtn.classList.toggle("active", npOpen);
      npBtn.setAttribute("aria-pressed", npOpen ? "true" : "false");
    }
  });

  // Sync left Dev rail immediately on startup + keep lightweight fallback poll
  setTimeout(refreshAll, 80);
  setInterval(() => {
    if (!document.hidden && !st.open) syncDevModeOnly();
  }, 6000);
})();
