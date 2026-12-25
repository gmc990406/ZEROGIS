/* AI 实时思考记事本 Drop-In 插件前端（gw.ai-notepad）
 * 形态：可拖拽/可自由缩放/支持一键放大还原的非模态浮动窗口（window.detached）
 * 布局：左栏任务分组列表（支持搜索、多选与批量删除），右栏所选任务实时思考记录
 * 状态同步：打开/关闭/恢复均广播 gw:notepad-state 事件，确保左侧边栏按钮状态实时联动
 */
(async () => {
  "use strict";

  const PLUGIN_ID = "gw.ai-notepad";
  const SLOT_WIN_ID = "gw-ai-notepad";
  const LOCAL_KEY = "gw.ai_notepad.state.v1";
  const ALL_TASKS_KEY = "__ALL__";

  const manifestResp = await fetch(`/plugins/${PLUGIN_ID}/manifest.json`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!manifestResp.ok) throw Error("记事本插件清单读取失败");
  const manifest = await manifestResp.json();

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg, type = "info") {
    if (window.GWToast?.show) {
      window.GWToast.show(msg, type);
    } else if (window.GeoWorkspace?.toast) {
      window.GeoWorkspace.toast(msg, type === "error");
    }
  }

  function notifyOpenState(isOpen) {
    try {
      window.dispatchEvent(new CustomEvent("gw:notepad-state", { detail: { isOpen: Boolean(isOpen) } }));
    } catch (_) {}
  }

  let _csrfToken = "";
  async function getCsrf(force = false) {
    if (_csrfToken && !force) return _csrfToken;
    try {
      const r = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (d && d.csrf) _csrfToken = d.csrf;
    } catch (_) {}
    return _csrfToken;
  }

  async function api(subpath, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const url = `/api/plugins/${encodeURIComponent(PLUGIN_ID)}/${String(subpath || "").replace(/^\/+/, "")}`;
    const send = async (forceCsrf = false) => {
      const headers = { Accept: "application/json", ...(options.headers || {}) };
      if (method !== "GET") {
        const csrf = await getCsrf(forceCsrf);
        if (csrf) headers["X-CSRF-Token"] = csrf;
      }
      const init = { method, credentials: "same-origin", headers };
      if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      }
      const resp = await fetch(url, init);
      const data = await resp.json().catch(() => ({}));
      return { resp, data };
    };
    let { resp, data } = await send(false);
    if (resp.status === 403 && method !== "GET") {
      ({ resp, data } = await send(true));
    }
    if (!resp.ok) throw Error(data?.error || `HTTP ${resp.status}`);
    return data;
  }

  function readLocalState() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
      return raw && typeof raw === "object" ? raw : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocalState(patch) {
    try {
      const prev = readLocalState() || {};
      localStorage.setItem(LOCAL_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch (_) {}
  }

  function getTaskKey(entry) {
    if (!entry || typeof entry !== "object") return "默认任务";
    return String(entry.task || entry.stage || "默认任务").trim() || "默认任务";
  }

  const state = {
    isOpen: false,
    pinnedTop: true,
    isMaximized: false,
    restoreBounds: null,
    bounds: { left: 560, top: 96, width: 740, height: 540 },
    entries: [],
    updatedAt: 0,
    activeTask: "",
    searchQuery: "",
    selectedTasks: new Set(),
    confirmClearUntil: 0,
  };

  let pollTimer = null;
  let resizeObserver = null;
  let boundsSaveTimer = null;
  let winEl = null;

  function clampBounds(b) {
    const vw = Math.max(800, window.innerWidth || 1280);
    const vh = Math.max(600, window.innerHeight || 800);
    const width = Math.max(420, Math.min(vw - 48, Number(b?.width) || 740));
    const height = Math.max(300, Math.min(vh - 80, Number(b?.height) || 540));
    const left = Math.max(12, Math.min(vw - width - 12, Number(b?.left) ?? (vw - width - 24)));
    const top = Math.max(52, Math.min(vh - 100, Number(b?.top) || 96));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
  }

  function applyBoundsToWin(b) {
    if (!winEl) return;
    winEl.style.left = `${b.left}px`;
    winEl.style.top = `${b.top}px`;
    winEl.style.width = `${b.width}px`;
    winEl.style.height = `${b.height}px`;
    winEl.classList.toggle("gwnp-narrow", b.width < 540);
  }

  async function persistState(patch) {
    Object.assign(state, patch);
    writeLocalState({
      isOpen: state.isOpen,
      pinnedTop: state.pinnedTop,
      bounds: state.bounds,
    });
    try {
      await api("state", {
        method: "POST",
        body: {
          isOpen: state.isOpen,
          pinnedTop: state.pinnedTop,
          bounds: state.bounds,
        },
      });
    } catch (_) {}
  }

  function scheduleSaveBounds() {
    if (!winEl) return;
    const rect = winEl.getBoundingClientRect();
    if (rect.width >= 200) {
      winEl.classList.toggle("gwnp-narrow", rect.width < 540);
    }
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      if (!winEl || !state.isOpen || state.isMaximized) return;
      const r = winEl.getBoundingClientRect();
      if (r.width < 200 || r.height < 160) return;
      state.bounds = clampBounds({
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
      persistState({ bounds: state.bounds });
    }, 260);
  }

  function toggleMaximize() {
    if (!winEl) return;
    const vw = Math.max(800, window.innerWidth || 1280);
    const vh = Math.max(600, window.innerHeight || 800);
    if (!state.isMaximized) {
      const r = winEl.getBoundingClientRect();
      state.restoreBounds = clampBounds({
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
      state.isMaximized = true;
      const maxW = Math.min(1220, vw - 96);
      const maxH = Math.min(820, vh - 116);
      applyBoundsToWin({
        left: Math.round((vw - maxW) / 2),
        top: Math.max(56, Math.round((vh - maxH) / 2)),
        width: maxW,
        height: maxH,
      });
    } else {
      state.isMaximized = false;
      const target = clampBounds(state.restoreBounds || state.bounds);
      state.bounds = target;
      applyBoundsToWin(target);
      persistState({ bounds: target });
    }
    renderHeaderControls();
  }

  function buildTaskGroups() {
    const map = new Map();
    for (let i = 0; i < state.entries.length; i++) {
      const entry = state.entries[i];
      const key = getTaskKey(entry);
      if (!map.has(key)) {
        map.set(key, {
          key,
          entries: [],
          lastTs: entry.ts || "",
          lastIndex: i,
        });
      }
      const g = map.get(key);
      g.entries.push(entry);
      g.lastTs = entry.ts || g.lastTs;
      g.lastIndex = i;
    }
    // 按最新活跃任务倒序排列
    return Array.from(map.values()).sort((a, b) => b.lastIndex - a.lastIndex);
  }

  function getVisibleGroups(allGroups) {
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return allGroups;
    return allGroups.filter((g) => {
      if (g.key.toLowerCase().includes(q)) return true;
      return g.entries.some((it) =>
        `${it.title || ""} ${it.thought || ""} ${it.stage || ""} ${it.model || ""}`.toLowerCase().includes(q)
      );
    });
  }

  function renderHeaderControls() {
    if (!winEl) return;
    const pinBtn = winEl.querySelector("#gwnp-pin");
    if (pinBtn) {
      pinBtn.classList.toggle("is-active", state.pinnedTop);
      pinBtn.textContent = state.pinnedTop ? "已置顶" : "置顶";
    }
    const zoomBtn = winEl.querySelector("#gwnp-zoom");
    if (zoomBtn) {
      zoomBtn.classList.toggle("is-active", state.isMaximized);
      zoomBtn.textContent = state.isMaximized ? "还原" : "放大";
    }
    winEl.classList.toggle("gwnp-pinned", state.pinnedTop);
  }

  function renderAll(forceBottom = false) {
    if (!winEl) return;
    renderHeaderControls();

    const allGroups = buildTaskGroups();
    const validKeys = new Set(allGroups.map((g) => g.key));

    // 清理已不存在的选中项
    for (const k of Array.from(state.selectedTasks)) {
      if (!validKeys.has(k)) state.selectedTasks.delete(k);
    }

    // 校正当前激活任务
    if (state.activeTask !== ALL_TASKS_KEY && !validKeys.has(state.activeTask)) {
      state.activeTask = allGroups.length ? allGroups[0].key : ALL_TASKS_KEY;
    }

    const visibleGroups = getVisibleGroups(allGroups);

    // 1. 左侧栏计数与全选按钮
    const sideCountEl = winEl.querySelector("#gwnp-task-count");
    if (sideCountEl) sideCountEl.textContent = String(allGroups.length);

    const selectAllBtn = winEl.querySelector("#gwnp-select-all");
    if (selectAllBtn) {
      const allVisibleChecked = visibleGroups.length > 0 && visibleGroups.every((g) => state.selectedTasks.has(g.key));
      selectAllBtn.textContent = allVisibleChecked ? "取消全选" : "全选";
      selectAllBtn.disabled = visibleGroups.length === 0;
    }

    // 2. 左侧任务列表
    const listEl = winEl.querySelector("#gwnp-task-list");
    if (listEl) {
      let listHtml = "";
      if (allGroups.length > 1) {
        const allActive = state.activeTask === ALL_TASKS_KEY ? " is-active" : "";
        listHtml += `
          <button type="button" class="gwnp-all-item${allActive}" data-gwnp-select-task="${ALL_TASKS_KEY}">
            <span>全部任务记录</span>
            <span class="gwnp-side-count">${state.entries.length}</span>
          </button>
        `;
      }
      if (!visibleGroups.length) {
        listHtml += `<div class="gwnp-task-empty">${allGroups.length ? "无匹配任务" : "暂无任务记录"}</div>`;
      } else {
        listHtml += visibleGroups
          .map((g) => {
            const isActive = state.activeTask === g.key;
            const isChecked = state.selectedTasks.has(g.key);
            return `
              <div class="gwnp-task-item${isActive ? " is-active" : ""}${isChecked ? " is-checked" : ""}" data-gwnp-select-task="${esc(g.key)}" role="button" tabindex="0">
                <input type="checkbox" class="gwnp-task-chk" data-gwnp-chk-task="${esc(g.key)}" ${isChecked ? "checked" : ""} aria-label="选择任务 ${esc(g.key)}" />
                <div class="gwnp-task-info">
                  <div class="gwnp-task-name">${esc(g.key)}</div>
                  <div class="gwnp-task-meta">
                    <span>${g.entries.length} 条记录</span>
                    <span>${esc(g.lastTs || "")}</span>
                  </div>
                </div>
              </div>
            `;
          })
          .join("");
      }
      listEl.innerHTML = listHtml;
    }

    // 3. 左侧底部批量操作栏
    const batchBar = winEl.querySelector("#gwnp-batch-bar");
    const batchLabel = winEl.querySelector("#gwnp-batch-label");
    if (batchBar && batchLabel) {
      const n = state.selectedTasks.size;
      batchBar.hidden = n === 0;
      batchLabel.textContent = `已选 ${n} 个任务`;
    }

    // 4. 右侧详情头部与记录流
    const isAllMode = state.activeTask === ALL_TASKS_KEY || !validKeys.has(state.activeTask);
    const activeGroup = isAllMode ? null : allGroups.find((g) => g.key === state.activeTask);
    const shownEntries = activeGroup ? activeGroup.entries : state.entries;

    const mainTitle = winEl.querySelector("#gwnp-main-title");
    if (mainTitle) {
      mainTitle.textContent = activeGroup ? activeGroup.key : (allGroups.length ? "全部任务记录" : "实时思考记录");
    }

    const mainCount = winEl.querySelector("#gwnp-count");
    if (mainCount) {
      mainCount.textContent = activeGroup
        ? `当前任务 ${shownEntries.length} 条 · 总计 ${state.entries.length} 条`
        : `实时监听中 · 共 ${allGroups.length} 个任务 / ${state.entries.length} 条`;
    }

    const feedEl = winEl.querySelector("#gwnp-feed");
    if (!feedEl) return;
    const nearBottom = forceBottom || (feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 64);

    if (!shownEntries.length) {
      feedEl.innerHTML = `
        <div class="gwnp-empty">
          <div class="gwnp-empty-title">等待外接大模型写入实时思考…</div>
          <div class="gwnp-empty-desc">
            记事本已按任务分组开启并持久化。<br/>
            AI 执行任务时会自动按任务归类写入思考过程、下一步打算与风险提醒，点击左侧任务即可切换查看，也可勾选多个任务批量删除。
          </div>
        </div>
      `;
      return;
    }

    feedEl.innerHTML = shownEntries
      .map((it) => {
        const titleHtml = it.title ? `<div class="gwnp-card-title">${esc(it.title)}</div>` : "";
        const planHtml = it.plan
          ? `<div class="gwnp-callout"><span class="gwnp-callout-label">下一步打算：</span>${esc(it.plan)}</div>`
          : "";
        const riskHtml = it.risk
          ? `<div class="gwnp-callout is-risk"><span class="gwnp-callout-label">注意点 / 风险：</span>${esc(it.risk)}</div>`
          : "";
        const stageLabel = isAllMode ? getTaskKey(it) : (it.stage || "实时思考");
        return `
          <article class="gwnp-card" data-entry-id="${esc(it.id)}">
            <div class="gwnp-card-head">
              <div class="gwnp-card-meta">
                <span class="gwnp-stage">${esc(stageLabel)}</span>
                <span class="gwnp-model">${esc(it.model || "外接旗舰大模型")}</span>
              </div>
              <span class="gwnp-time">${esc(it.ts || "")}</span>
            </div>
            ${titleHtml}
            <div class="gwnp-card-body">${esc(it.thought)}</div>
            ${planHtml}
            ${riskHtml}
          </article>
        `;
      })
      .join("");

    if (nearBottom) {
      feedEl.scrollTop = feedEl.scrollHeight;
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (boundsSaveTimer) {
      clearTimeout(boundsSaveTimer);
      boundsSaveTimer = null;
    }
  }

  async function manualCloseNotepad() {
    stopPolling();
    winEl = null;
    state.isOpen = false;
    state.isMaximized = false;
    state.selectedTasks.clear();
    if (window.GWSlots?.closeWindow) {
      window.GWSlots.closeWindow(SLOT_WIN_ID);
    } else {
      document.querySelector(`.gw-slot-window[data-gw-slot-window="${SLOT_WIN_ID}"]`)?.remove();
    }
    notifyOpenState(false);
    await persistState({ isOpen: false });
  }

  async function syncFromBackend(forceRender = false) {
    try {
      const res = await api("state");
      if (!res?.ok) return res;
      const prevCount = state.entries.length;
      const nextEntries = Array.isArray(res.entries) ? res.entries : [];
      const changed =
        forceRender ||
        Number(res.updatedAt || 0) !== Number(state.updatedAt || 0) ||
        nextEntries.length !== prevCount;
      state.entries = nextEntries;
      state.updatedAt = Number(res.updatedAt || 0);
      if (typeof res.pinnedTop === "boolean") state.pinnedTop = res.pinnedTop;
      if (res.bounds && typeof res.bounds === "object" && !state.isMaximized) {
        state.bounds = clampBounds(res.bounds);
      }
      if (nextEntries.length > prevCount && state.selectedTasks.size === 0) {
        const newestTask = getTaskKey(nextEntries[nextEntries.length - 1]);
        if (!state.activeTask || state.activeTask === ALL_TASKS_KEY) {
          state.activeTask = newestTask;
        }
      }
      if (changed && winEl) renderAll(false);
      return res;
    } catch (_) {
      return null;
    }
  }

  async function deleteSelectedTasks() {
    const tasks = Array.from(state.selectedTasks);
    if (!tasks.length) return;
    try {
      const res = await api("delete_tasks", {
        method: "POST",
        body: { tasks },
      });
      state.entries = Array.isArray(res.entries) ? res.entries : state.entries.filter((it) => !state.selectedTasks.has(getTaskKey(it)));
      state.updatedAt = Number(res.updatedAt || Date.now() / 1000);
      state.selectedTasks.clear();
      renderAll(true);
      toast(`已删除 ${tasks.length} 个任务（共 ${res.deletedEntries ?? 0} 条记录）`, "success");
    } catch (ex) {
      toast(`删除失败：${ex.message}`, "error");
    }
  }

  async function openNotepadWindow({ fromRestore = false } = {}) {
    if (!fromRestore) {
      await syncFromBackend(false);
    }
    const b = clampBounds(state.bounds);
    state.bounds = b;
    state.isOpen = true;
    state.isMaximized = false;

    const existing = document.querySelector(`.gw-slot-window[data-gw-slot-window="${SLOT_WIN_ID}"]`);
    if (existing) {
      winEl = existing;
      renderAll(true);
      notifyOpenState(true);
      if (!fromRestore) await persistState({ isOpen: true });
      return { ok: true, isOpen: true, count: state.entries.length };
    }

    const bodyHtml = `
      <div class="gwnp-root" data-plugin-id="${PLUGIN_ID}">
        <div class="gwnp-body">
          <aside class="gwnp-sidebar" aria-label="任务分组列表">
            <div class="gwnp-side-head">
              <div class="gwnp-side-title">
                <span>任务分组</span>
                <span class="gwnp-side-count" id="gwnp-task-count">0</span>
              </div>
              <button type="button" class="gwnp-btn is-sm" id="gwnp-select-all" data-gw-tip-title="全选任务" data-gw-tip-desc="勾选或取消勾选当前列表中的全部任务">全选</button>
            </div>
            <div class="gwnp-side-search">
              <input type="search" class="gwnp-search-input" id="gwnp-search" placeholder="搜索任务或记录..." aria-label="搜索任务或记录" />
            </div>
            <div class="gwnp-task-list" id="gwnp-task-list"></div>
            <div class="gwnp-batch-bar" id="gwnp-batch-bar" hidden>
              <span class="gwnp-batch-label" id="gwnp-batch-label">已选 0 个任务</span>
              <div class="gwnp-batch-actions">
                <button type="button" class="gwnp-btn is-sm" id="gwnp-batch-cancel">取消</button>
                <button type="button" class="gwnp-btn is-sm is-danger" id="gwnp-batch-delete">删除所选</button>
              </div>
            </div>
          </aside>
          <section class="gwnp-main" aria-label="任务思考记录">
            <div class="gwnp-main-head">
              <div class="gwnp-main-title-wrap">
                <div class="gwnp-main-title" id="gwnp-main-title">实时思考记录</div>
                <div class="gwnp-main-sub">
                  <span class="gwnp-dot" aria-hidden="true"></span>
                  <span id="gwnp-count">实时监听中</span>
                </div>
              </div>
              <div class="gwnp-actions">
                <button type="button" class="gwnp-btn" id="gwnp-copy" data-gw-tip-title="复制当前记录" data-gw-tip-desc="将当前所选任务的思考记录复制到剪贴板">复制</button>
                <button type="button" class="gwnp-btn" id="gwnp-clear" data-gw-tip-title="清空全部记录" data-gw-tip-desc="清空所有任务的思考记录（需二次点击确认）">清空全部</button>
              </div>
            </div>
            <div class="gwnp-feed" id="gwnp-feed"></div>
          </section>
        </div>
        <div class="gwnp-footer">
          <span>按任务归档 · 可拖动标题栏移动、拖右下角缩放或点击右上角放大/还原</span>
          <span>刷新/重启保持打开</span>
        </div>
      </div>
    `;

    if (!window.GWSlots?.openWindow) {
      throw Error("当前工作站未提供 GWSlots.openWindow 非模态窗口槽位");
    }

    const bodyNode = window.GWSlots.openWindow({
      id: SLOT_WIN_ID,
      title: "记事本 · AI 实时思考",
      width: b.width,
      height: b.height,
      left: b.left,
      top: b.top,
      html: bodyHtml,
    });

    winEl = bodyNode?.closest(".gw-slot-window") || document.querySelector(`.gw-slot-window[data-gw-slot-window="${SLOT_WIN_ID}"]`);

    if (winEl) {
      winEl.classList.toggle("gwnp-narrow", b.width < 540);

      // 重塑窗口标题栏：图标 + 标题 + 置顶 / 放大还原 / 关闭
      const head = winEl.querySelector(".gw-slot-head");
      if (head) {
        head.innerHTML = `
          <span class="gwnp-head-title">
            <span class="gwnp-head-badge" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
            </span>
            <span>记事本 · AI 实时思考</span>
          </span>
          <span class="gwnp-head-actions">
            <button type="button" class="gwnp-head-btn ${state.pinnedTop ? "is-active" : ""}" id="gwnp-pin" data-gw-tip-title="窗口置顶" data-gw-tip-desc="切换是否悬浮在其他弹窗之上">${state.pinnedTop ? "已置顶" : "置顶"}</button>
            <button type="button" class="gwnp-head-btn" id="gwnp-zoom" data-gw-tip-title="放大 / 还原窗口" data-gw-tip-desc="在舒适大窗与自定义尺寸之间快速切换">放大</button>
            <button type="button" class="gwnp-head-btn is-close" id="gwnp-close" aria-label="手动关闭记事本" data-gw-tip-title="手动关闭记事本" data-gw-tip-desc="手动关闭后，左侧边栏按钮自动取消高亮，刷新或重启后保持关闭">×</button>
          </span>
        `;

        // 防止点击标题栏按钮触发窗口拖拽
        head.querySelectorAll("button").forEach((btn) => {
          btn.addEventListener("mousedown", (e) => e.stopPropagation());
        });

        head.querySelector("#gwnp-close")?.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          manualCloseNotepad();
        });

        head.querySelector("#gwnp-pin")?.addEventListener("click", async (e) => {
          e.stopPropagation();
          state.pinnedTop = !state.pinnedTop;
          renderHeaderControls();
          await persistState({ pinnedTop: state.pinnedTop });
        });

        head.querySelector("#gwnp-zoom")?.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleMaximize();
        });

        head.addEventListener("dblclick", (e) => {
          if (e.target.closest("button")) return;
          toggleMaximize();
        });

        head.addEventListener("mouseup", scheduleSaveBounds);
      }

      if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(scheduleSaveBounds);
        resizeObserver.observe(winEl);
      }

      // 左侧搜索框
      winEl.querySelector("#gwnp-search")?.addEventListener("input", (e) => {
        state.searchQuery = e.target.value || "";
        renderAll(false);
      });

      // 全选 / 取消全选
      winEl.querySelector("#gwnp-select-all")?.addEventListener("click", () => {
        const visible = getVisibleGroups(buildTaskGroups());
        if (!visible.length) return;
        const allChecked = visible.every((g) => state.selectedTasks.has(g.key));
        if (allChecked) {
          visible.forEach((g) => state.selectedTasks.delete(g.key));
        } else {
          visible.forEach((g) => state.selectedTasks.add(g.key));
        }
        renderAll(false);
      });

      // 左侧任务列表事件委托（点击切换任务 / 勾选多选框）
      winEl.querySelector("#gwnp-task-list")?.addEventListener("click", (e) => {
        const chk = e.target.closest("[data-gwnp-chk-task]");
        if (chk) {
          e.stopPropagation();
          const key = chk.getAttribute("data-gwnp-chk-task");
          if (key) {
            if (chk.checked) state.selectedTasks.add(key);
            else state.selectedTasks.delete(key);
            renderAll(false);
          }
          return;
        }
        const item = e.target.closest("[data-gwnp-select-task]");
        if (item) {
          const key = item.getAttribute("data-gwnp-select-task");
          if (key) {
            state.activeTask = key;
            renderAll(true);
          }
        }
      });

      // 批量取消与批量删除
      winEl.querySelector("#gwnp-batch-cancel")?.addEventListener("click", () => {
        state.selectedTasks.clear();
        renderAll(false);
      });

      winEl.querySelector("#gwnp-batch-delete")?.addEventListener("click", () => {
        deleteSelectedTasks();
      });

      // 复制当前视图记录
      winEl.querySelector("#gwnp-copy")?.addEventListener("click", async () => {
        const groups = buildTaskGroups();
        const isAll = state.activeTask === ALL_TASKS_KEY || !groups.some((g) => g.key === state.activeTask);
        const list = isAll ? state.entries : (groups.find((g) => g.key === state.activeTask)?.entries || []);
        if (!list.length) {
          toast("当前任务暂无可复制内容", "warning");
          return;
        }
        const text = list
          .map((it) => {
            const parts = [`[${it.ts}]【${getTaskKey(it)}】${it.title || ""}`.trim(), it.thought];
            if (it.plan) parts.push(`下一步打算：${it.plan}`);
            if (it.risk) parts.push(`注意点/风险：${it.risk}`);
            return parts.join("\n");
          })
          .join("\n\n");
        try {
          await navigator.clipboard.writeText(text);
          toast(`已复制 ${list.length} 条思考记录`, "success");
        } catch (_) {
          toast("剪贴板不可用，可直接框选正文复制", "warning");
        }
      });

      // 清空全部（二次点击防误触）
      const clearBtn = winEl.querySelector("#gwnp-clear");
      clearBtn?.addEventListener("click", async () => {
        if (!state.entries.length) {
          toast("记事本当前已为空", "info");
          return;
        }
        const now = Date.now();
        if (now > state.confirmClearUntil) {
          state.confirmClearUntil = now + 3500;
          clearBtn.textContent = "确认清空?";
          clearBtn.classList.add("is-danger");
          setTimeout(() => {
            if (Date.now() >= state.confirmClearUntil && clearBtn) {
              clearBtn.textContent = "清空全部";
              clearBtn.classList.remove("is-danger");
            }
          }, 3600);
          return;
        }
        state.confirmClearUntil = 0;
        clearBtn.textContent = "清空全部";
        clearBtn.classList.remove("is-danger");
        try {
          await api("clear", { method: "POST", body: {} });
          state.entries = [];
          state.selectedTasks.clear();
          state.activeTask = ALL_TASKS_KEY;
          renderAll(true);
          toast("已清空全部记事本记录", "info");
        } catch (ex) {
          toast(`清空失败：${ex.message}`, "error");
        }
      });
    }

    renderAll(true);
    notifyOpenState(true);
    if (!fromRestore) {
      await persistState({ isOpen: true });
    }

    stopPolling();
    pollTimer = setInterval(() => {
      if (state.isOpen && winEl && document.body.contains(winEl)) {
        syncFromBackend(false);
      }
    }, 1200);

    return { ok: true, isOpen: true, count: state.entries.length };
  }

  function extractParams(arg1, arg2) {
    if (arg2 && typeof arg2 === "object") return arg2;
    if (arg1 && typeof arg1 === "object") {
      if (arg1.params && typeof arg1.params === "object") return arg1.params;
      return arg1;
    }
    return {};
  }

  async function writeThought(arg1, arg2) {
    const p = extractParams(arg1, arg2);
    if (!state.isOpen || !winEl || !document.body.contains(winEl)) {
      const remote = await syncFromBackend(false);
      if (!remote?.isOpen) {
        return {
          ok: true,
          written: false,
          skipped: true,
          isOpen: false,
          reason: "记事本窗口未打开，无需写入。",
        };
      }
      await openNotepadWindow({ fromRestore: true });
    }
    const res = await api("append", {
      method: "POST",
      body: {
        task: p.task || p.taskName || p.stage || "实时思考",
        stage: p.stage || "实时思考",
        title: p.title || "",
        thought: p.thought || p.text || p.message || p.content || "",
        plan: p.plan || "",
        risk: p.risk || "",
        model: p.model || "Gemini",
        clear: Boolean(p.clear),
      },
    });
    if (res?.written && res.entry) {
      if (p.clear) state.entries = [];
      state.entries.push(res.entry);
      state.updatedAt = Number(res.updatedAt || Date.now() / 1000);
      if (state.selectedTasks.size === 0) {
        state.activeTask = getTaskKey(res.entry);
      }
      renderAll(true);
    }
    return res;
  }

  window.GWExtensions.install(manifest, {
    "gw.ai-notepad.open": async () => await openNotepadWindow({ fromRestore: false }),
    "gw.ai-notepad.close": async () => {
      await manualCloseNotepad();
      return { ok: true, isOpen: false };
    },
    "gw.ai-notepad.write": async (arg1, arg2) => await writeThought(arg1, arg2),
    "gw.ai-notepad.status": async () => {
      const remote = await syncFromBackend(false);
      return {
        ok: true,
        isOpen: Boolean(remote ? remote.isOpen : state.isOpen),
        count: state.entries.length,
        bounds: state.bounds,
      };
    },
    "gw.ai-notepad.clear": async () => {
      const res = await api("clear", { method: "POST", body: {} });
      state.entries = [];
      state.selectedTasks.clear();
      renderAll(true);
      return res;
    },
  });

  window.GWAiNotepad = {
    isOpen: () => Boolean(state.isOpen && winEl && document.body.contains(winEl)),
    open: () => openNotepadWindow({ fromRestore: false }),
    close: () => manualCloseNotepad(),
    write: (params) => writeThought(params),
  };

  // 启动/刷新自动恢复持久化打开状态并同步左侧边栏按钮状态
  (async () => {
    const local = readLocalState();
    if (local?.bounds) state.bounds = clampBounds(local.bounds);
    if (typeof local?.pinnedTop === "boolean") state.pinnedTop = local.pinnedTop;
    const remote = await syncFromBackend(false);
    const shouldOpen = remote ? Boolean(remote.isOpen) : Boolean(local?.isOpen);
    if (shouldOpen) {
      await openNotepadWindow({ fromRestore: true });
    } else {
      notifyOpenState(false);
    }
  })();
})();
