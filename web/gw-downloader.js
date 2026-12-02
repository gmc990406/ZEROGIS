/* ZEROGIS Unified Custom Download Manager (GWDownloader)
   Replaces native Chromium/WebView2 download flyouts completely.
   Lets users choose any local save path via GWPathPicker.pickSave and tracks downloads in a custom panel. */
(() => {
  "use strict";
  if (window.GWDownloader) return;

  const LAST_DIR_KEY = "gw.download.lastDir.v1";
  const g = () => window.GeoWorkspace;
  const api = (url, opts) => window.GWSystem.api(url, opts);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const items = [];
  let seq = 0;
  let panelEl = null;
  let visible = false;

  function fmtSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  }

  function extOf(name) {
    const s = String(name || "");
    const dot = s.lastIndexOf(".");
    return dot > 0 ? s.slice(dot).toLowerCase() : "";
  }

  function stemOf(name) {
    const s = String(name || "").trim();
    const dot = s.lastIndexOf(".");
    return dot > 0 ? s.slice(0, dot) : s;
  }

  function badgeInfo(name) {
    const ext = extOf(name).replace(/^./, "").toUpperCase() || "FILE";
    const map = {
      XLSX: { label: "XLSX", cls: "is-green" },
      XLS: { label: "XLS", cls: "is-green" },
      CSV: { label: "CSV", cls: "is-green" },
      JSON: { label: "JSON", cls: "is-blue" },
      GEOJSON: { label: "GEO", cls: "is-blue" },
      JSONL: { label: "LOG", cls: "is-amber" },
      LOG: { label: "LOG", cls: "is-amber" },
      XML: { label: "XML", cls: "is-purple" },
      SLD: { label: "SLD", cls: "is-purple" },
      SHP: { label: "SHP", cls: "is-teal" },
      GPKG: { label: "GPKG", cls: "is-teal" },
      PDF: { label: "PDF", cls: "is-red" }
    };
    return map[ext] || { label: ext.slice(0, 4), cls: "is-slate" };
  }

  function buildFormatsForName(fileName, customFormats) {
    if (Array.isArray(customFormats) && customFormats.length) return customFormats;
    const ext = extOf(fileName);
    const list = [];
    if (ext) list.push({ ext, label: ext.slice(1).toUpperCase() + " (*" + ext + ")" });
    list.push({ ext: "", label: "所有文件 (*.*)" });
    return list;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error("读取下载数据失败"));
      reader.readAsDataURL(blob);
    });
  }

  function ensurePanel() {
    if (panelEl && panelEl.isConnected) return panelEl;
    const el = document.createElement("section");
    el.id = "gw-download-tray";
    el.className = "gw-dl-tray";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "下载管理");
    el.innerHTML = `
      <header class="gw-dl-head">
        <div class="gw-dl-title-wrap">
          <span class="gw-dl-ico"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></span>
          <strong>下载管理</strong>
          <span class="gw-dl-count" data-dl-count>0</span>
        </div>
        <div class="gw-dl-head-actions">
          <button type="button" class="gw-dl-mini-btn" data-dl-clear title="清空已完成记录">清空</button>
          <button type="button" class="gw-dl-close" data-dl-close title="收起下载框" aria-label="收起下载框">✕</button>
        </div>
      </header>
      <div class="gw-dl-list" data-dl-list></div>
    `;
    document.body.append(el);
    el.querySelector("[data-dl-close]").addEventListener("click", () => hide());
    el.querySelector("[data-dl-clear]").addEventListener("click", () => {
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].status !== "downloading") items.splice(i, 1);
      }
      render();
      if (!items.length) hide();
    });
    el.addEventListener("click", async e => {
      const btn = e.target.closest("[data-dl-action]");
      if (!btn) return;
      const id = Number(btn.dataset.dlId);
      const item = items.find(x => x.id === id);
      if (!item || !item.path) return;
      const act = btn.dataset.dlAction;
      if (act === "copy") {
        try {
          await navigator.clipboard.writeText(item.path);
          g()?.toast?.("已复制保存路径");
        } catch (_) {
          g()?.toast?.("复制路径失败", true);
        }
        return;
      }
      try {
        await api("/api/fs/reveal", { method: "POST", data: { path: item.path, action: act } });
      } catch (err) {
        g()?.toast?.(err?.message || "操作失败", true);
      }
    });
    panelEl = el;
    return el;
  }

  function show() {
    ensurePanel();
    visible = true;
    panelEl.hidden = false;
    render();
  }

  function hide() {
    visible = false;
    if (panelEl) panelEl.hidden = true;
  }

  function render() {
    if (!panelEl) return;
    const countEl = panelEl.querySelector("[data-dl-count]");
    const listEl = panelEl.querySelector("[data-dl-list]");
    if (countEl) countEl.textContent = String(items.length);
    if (!items.length) {
      listEl.innerHTML = '<div class="gw-dl-empty">暂无下载记录</div>';
      return;
    }
    listEl.innerHTML = items.map(it => {
      const b = badgeInfo(it.name);
      const statusText = it.status === "downloading"
        ? "正在写入本地文件…"
        : it.status === "done"
          ? fmtSize(it.bytes) + " · 已保存"
          : (it.error || "保存失败");
      return `
        <div class="gw-dl-item is-${it.status}">
          <div class="gw-dl-row-top">
            <span class="gw-dl-badge ${b.cls}">${esc(b.label)}</span>
            <div class="gw-dl-meta">
              <div class="gw-dl-name" title="${esc(it.name)}">${esc(it.name)}</div>
              <div class="gw-dl-sub" title="${esc(it.path || "")}">${esc(statusText)}</div>
            </div>
          </div>
          ${it.status === "downloading" ? '<div class="gw-dl-bar"><span></span></div>' : ""}
          ${it.path ? '<div class="gw-dl-path" title="' + esc(it.path) + '">' + esc(it.path) + '</div>' : ""}
          ${it.status === "done" ? `
            <div class="gw-dl-ops">
              <button type="button" data-dl-action="open" data-dl-id="${it.id}">打开文件</button>
              <button type="button" data-dl-action="folder" data-dl-id="${it.id}">打开文件夹</button>
              <button type="button" data-dl-action="copy" data-dl-id="${it.id}">复制路径</button>
            </div>` : ""}
        </div>`;
    }).join("");
  }

  async function download(options = {}) {
    const rawName = String(options.name || "未命名文件").trim();
    const defaultExt = extOf(rawName);
    const defaultStem = stemOf(rawName) || "导出文件";
    let initialPath = options.initialPath || "";
    if (!initialPath) {
      try { initialPath = localStorage.getItem(LAST_DIR_KEY) || ""; } catch (_) {}
    }

    if (!window.GWPathPicker?.pickSave) {
      g()?.toast?.("路径选择器未就绪", true);
      return null;
    }

    const targetPath = await window.GWPathPicker.pickSave({
      title: options.title || "选择下载保存路径",
      eyebrow: "ZEROGIS / DOWNLOAD MANAGER",
      confirmText: "保存到此路径",
      defaultName: defaultStem,
      defaultExt,
      formats: buildFormatsForName(rawName, options.formats),
      initialPath
    });
    if (!targetPath) return null;

    const finalName = targetPath.split(/[\\/]/).at(-1) || rawName;
    const item = {
      id: ++seq,
      name: finalName,
      path: targetPath,
      bytes: 0,
      status: "downloading",
      error: ""
    };
    items.unshift(item);
    if (items.length > 20) items.length = 20;
    show();

    try {
      const payload = { targetPath };
      if (options.sourcePath) {
        payload.sourcePath = options.sourcePath;
      } else if (options.blob instanceof Blob) {
        payload.contentBase64 = await blobToBase64(options.blob);
      } else if (typeof options.content === "string") {
        payload.contentText = options.content;
      } else if (options.url) {
        const resp = await fetch(options.url, { credentials: "same-origin" });
        if (!resp.ok) {
          let msg = "下载数据读取失败";
          try { msg = (await resp.json()).error || msg; } catch (_) {}
          throw new Error(msg);
        }
        const blob = await resp.blob();
        payload.contentBase64 = await blobToBase64(blob);
      } else {
        throw new Error("缺少可下载的文件内容");
      }

      const saved = await api("/api/fs/download-save", { method: "POST", data: payload });
      item.path = saved.path || targetPath;
      item.name = saved.name || finalName;
      item.bytes = Number(saved.bytes || 0);
      item.status = "done";
      if (saved.directory) {
        try { localStorage.setItem(LAST_DIR_KEY, saved.directory); } catch (_) {}
      }
      render();
      g()?.toast?.("已保存到：" + item.path);
      return saved;
    } catch (err) {
      item.status = "error";
      item.error = err?.message || "保存失败";
      render();
      g()?.toast?.("下载失败：" + item.error, true);
      return null;
    }
  }

  window.GWDownloader = Object.freeze({ download, show, hide });
})();
