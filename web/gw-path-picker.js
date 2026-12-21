/* ZEROGIS unified path explorer for folder, file-open, and save-file modes.
   Matches the GWFileBrowser (.gw-explorer) layout, breadcrumb, tree, and theme tokens.
   Resolves a verified local filesystem path string only. */
(() => {
  "use strict";
  if (window.GWPathPicker) return;

  let active = null;

  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  const DEFAULT_SAVE_FORMATS = [
    { ext: ".geojson", label: "GeoJSON (*.geojson)" },
    { ext: ".gpkg", label: "GeoPackage (*.gpkg)" },
    { ext: ".shp", label: "Shapefile (*.shp)" },
    { ext: ".csv", label: "CSV 表格 (*.csv)" },
    { ext: ".zgis", label: "ZEROGIS 工程 (*.zgis)" },
    { ext: "", label: "自定义扩展名 (*.*)" }
  ];

  function normalizeSaveFormats(options) {
    if (Array.isArray(options.formats) && options.formats.length) {
      return options.formats.map(f => {
        if (typeof f === "string") {
          const ext = f.startsWith(".") ? f : "." + f;
          return { ext: ext.toLowerCase(), label: `${ext.slice(1).toUpperCase()} (*${ext})` };
        }
        const rawExt = String(f.ext || "").trim();
        const ext = rawExt ? (rawExt.startsWith(".") ? rawExt : "." + rawExt).toLowerCase() : "";
        return { ext, label: String(f.label || (ext ? `*${ext}` : "所有文件 (*.*)")) };
      });
    }
    if (Array.isArray(options.extensions) && options.extensions.length) {
      return options.extensions.map(e => {
        const ext = (String(e).startsWith(".") ? String(e) : "." + String(e)).toLowerCase();
        return { ext, label: `${ext.slice(1).toUpperCase()} (*${ext})` };
      });
    }
    return DEFAULT_SAVE_FORMATS;
  }

  function joinPath(dir, fileName) {
    const base = String(dir || "").replace(/[\\/]+$/, "");
    const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\";
    return base ? `${base}${sep}${fileName}` : fileName;
  }

  function splitNameAndExt(fileName) {
    const s = String(fileName || "").trim();
    const dot = s.lastIndexOf(".");
    if (dot <= 0) return { stem: s, ext: "" };
    return { stem: s.slice(0, dot), ext: s.slice(dot).toLowerCase() };
  }

  function pick(options = {}) {
    const request = typeof options.api === "function"
      ? options.api
      : (window.GWSystem?.api ? path => window.GWSystem.api(path) : null);
    if (!request) return Promise.resolve(null);
    if (active) active.close();

    const mode = ["folder", "project", "data", "raster", "vector", "table", "all", "save"].includes(options.mode) ? options.mode : "folder";
    const choosingFolder = mode === "folder";
    const savingFile = mode === "save";
    const title = String(options.title || (savingFile ? "保存文件" : choosingFolder ? "选择文件夹" : mode === "raster" ? "选择栅格文件" : mode === "vector" ? "选择矢量文件" : mode === "table" ? "选择表格文件" : "选择文件"));
    const eyebrow = String(options.eyebrow || (savingFile ? "ZEROGIS / SAVE FILE EXPLORER" : "ZEROGIS / PATH EXPLORER"));
    const workspaceOnly = Boolean(options.workspaceOnly);
    const saveFormats = savingFile ? normalizeSaveFormats(options) : [];
    const allowAnySaveExt = savingFile && saveFormats.some(f => !f.ext);
    const rawOpenExts = options.allowedExtensions || options.extensions || null;
    const openAllowedExts = !savingFile && !choosingFolder && rawOpenExts
      ? (Array.isArray(rawOpenExts) ? rawOpenExts : String(rawOpenExts).split(","))
          .map(e => String(e || "").trim().toLowerCase())
          .filter(Boolean)
          .map(e => (e.startsWith(".") ? e : "." + e))
      : null;
    const openAllowedSet = openAllowedExts && openAllowedExts.length ? new Set(openAllowedExts) : null;
    const defaultExt = savingFile
      ? (options.defaultExt ? (String(options.defaultExt).startsWith(".") ? String(options.defaultExt) : "." + String(options.defaultExt)).toLowerCase() : (saveFormats[0]?.ext ?? ""))
      : "";

    return new Promise(resolve => {
      let closed = false;
      let serial = 0;
      let current = "";
      let parent = "";
      let workspace = "";
      let selected = "";
      let accessible = false;
      let createAllowed = false;
      let visibleItems = [];
      const history = [];
      let histIdx = -1;
      const previous = document.activeElement;

      const backdrop = document.createElement("div");
      backdrop.className = "gw-backdrop zg-path-picker-backdrop";
      backdrop.setAttribute("role", "presentation");

      const confirmLabel = String(options.confirmText || (savingFile ? "保存至此位置" : choosingFolder ? "使用此目录" : "选择文件"));
      const modeHint = savingFile
        ? ("保存路径模式：仅支持 " + (allowAnySaveExt ? "自定义格式" : [...new Set(saveFormats.map(f => f.ext).filter(Boolean))].join(" / ")))
        : mode === "project"
          ? "工程文件选择模式（仅显示 .zgis 工程文件）"
          : choosingFolder
            ? "目录选择模式"
            : openAllowedSet
              ? ("文件选择模式（仅允许：" + [...openAllowedSet].slice(0, 8).join(" / ") + (openAllowedSet.size > 8 ? " 等" : "") + "）")
              : mode === "raster"
                ? "栅格文件选择模式（仅显示栅格影像与高程数据）"
                : mode === "vector"
                  ? "矢量文件选择模式（仅显示矢量图层与地理数据库）"
                  : mode === "table"
                    ? "属性表选择模式（仅显示表格与数据表文件）"
                    : "文件选择模式";

      backdrop.innerHTML = `
        <section class="gw-dialog gw-explorer zg-path-picker" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <header class="gw-dialog-head">
            <div>
              <span class="gw-mini-label">${esc(eyebrow)}</span>
              <h3>${esc(title)}</h3>
            </div>
            <button type="button" class="gw-x" data-pp-close aria-label="关闭路径选择器">✕</button>
          </header>
          <main class="gw-exp-main">
            <aside class="gw-exp-tree">
              <div class="gw-tree-head">文件目录</div>
              <div data-pp-tree></div>
            </aside>
            <section class="gw-exp-content">
              <div class="gw-exp-toolbar">
                <button type="button" data-pp-back title="后退" disabled>‹</button>
                <button type="button" data-pp-next title="前进" disabled>›</button>
                <button type="button" data-pp-up title="上级" disabled>↑</button>
                <div class="gw-breadcrumb" data-pp-breadcrumb></div>
              </div>
              <div class="gw-exp-address">
                <span>路径</span>
                <input type="text" data-pp-address aria-label="当前目录路径，回车导航" placeholder="输入本机目录路径后按 Enter">
                <button type="button" class="gw-btn" data-pp-go style="min-height:28px;padding:0 12px;flex:none">前往</button>
              </div>
              <div class="gw-exp-filter">
                <div class="gw-filter-name"><strong>名称</strong></div>
                <span>类型</span>
                <span>大小</span>
              </div>
              <div class="gw-exp-entries" data-pp-entries role="list"></div>
              <div class="gw-exp-status">
                <span data-pp-count>0 项</span>
                <span data-pp-status>${esc(modeHint)}</span>
              </div>
              ${savingFile ? `
                <div class="gw-create-controls zg-pp-save-form">
                  <label>文件名称
                    <input type="text" data-pp-save-name maxlength="160" placeholder="输入保存文件名，如：导出结果" value="${esc(options.defaultName || "新建数据")}">
                  </label>
                  <label>保存格式
                    <select data-pp-save-ext>
                      ${saveFormats.map(f => `<option value="${esc(f.ext)}" ${f.ext === defaultExt ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
                    </select>
                  </label>
                </div>` : ""}
              <div class="gw-selected">
                <span data-pp-selected-label>${choosingFolder ? "请选择目录" : savingFile ? "目标路径：—" : "未选择文件"}</span>
                <span data-pp-selected-meta>${savingFile ? "等待确认" : "—"}</span>
              </div>
            </section>
          </main>
          <footer class="gw-dialog-foot">
            <button type="button" class="gw-btn" data-pp-cancel>取消</button>
            <button type="button" class="gw-btn gw-primary" data-pp-confirm disabled>${esc(confirmLabel)}</button>
          </footer>
        </section>`;

      document.body.append(backdrop);

      const q = sel => backdrop.querySelector(sel);
      const dialog = q(".zg-path-picker");
      const treeEl = q("[data-pp-tree]");
      const backBtn = q("[data-pp-back]");
      const nextBtn = q("[data-pp-next]");
      const upBtn = q("[data-pp-up]");
      const crumbEl = q("[data-pp-breadcrumb]");
      const addrInput = q("[data-pp-address]");
      const goBtn = q("[data-pp-go]");
      const entriesEl = q("[data-pp-entries]");
      const countEl = q("[data-pp-count]");
      const statusEl = q("[data-pp-status]");
      const selLabelEl = q("[data-pp-selected-label]");
      const selMetaEl = q("[data-pp-selected-meta]");
      const confirmBtn = q("[data-pp-confirm]");
      const saveNameInput = q("[data-pp-save-name]");
      const saveExtSelect = q("[data-pp-save-ext]");

      function finish(value) {
        if (closed) return;
        closed = true;
        serial++;
        backdrop.remove();
        active = null;
        window.GWInteraction?.dialogClosed?.();
        if (previous?.isConnected) previous.focus?.({ preventScroll: true });
        resolve(value || null);
      }
      active = { close: () => finish(null) };
      window.GWInteraction?.dialogOpened?.("gis.project.open");

      const knownExts = saveFormats.map(f => f.ext).filter(Boolean);
      function computeSaveFullPath() {
        if (!savingFile || !current) return "";
        const rawName = String(saveNameInput?.value || "").trim();
        if (!rawName || /[\\/:*?"<>|\u0000-\u001f]/.test(rawName)) return "";
        const parsed = splitNameAndExt(rawName);
        if (parsed.ext && knownExts.includes(parsed.ext)) {
          return joinPath(current, rawName);
        }
        const ext = String(saveExtSelect?.value || "").toLowerCase();
        const finalName = ext && !rawName.toLowerCase().endsWith(ext) ? `${rawName}${ext}` : rawName;
        return joinPath(current, finalName);
      }

      function syncSaveState() {
        if (!savingFile) return;
        const full = computeSaveFullPath();
        const fileName = full ? full.split(/[\\/]/).at(-1) : "";
        const exists = Boolean(fileName && visibleItems.some(it => !it.folder && String(it.name || "").toLowerCase() === fileName.toLowerCase()));
        selLabelEl.textContent = full || "请输入合法的文件名（不可含 \\ / : * ? \" < > |）";
        if (workspaceOnly && !createAllowed) {
          selMetaEl.textContent = "当前目录仅只读";
          statusEl.textContent = "当前目录不允许作为新建/保存目标";
          statusEl.classList.add("gw-error");
        } else if (exists) {
          selMetaEl.textContent = "将覆盖同名文件";
          statusEl.textContent = "提示：当前目录已存在同名文件，确认后将覆盖";
          statusEl.classList.remove("gw-error");
        } else {
          selMetaEl.textContent = full ? "新建保存" : "待输入名称";
          statusEl.textContent = modeHint;
          statusEl.classList.remove("gw-error");
        }
        const allowed = Boolean(full && accessible && (!workspaceOnly || createAllowed));
        confirmBtn.disabled = !allowed;
      }

      function canConfirm() {
        if (savingFile) {
          syncSaveState();
          return;
        }
        const allowed = choosingFolder ? (accessible && (!workspaceOnly || createAllowed)) : Boolean(selected);
        confirmBtn.disabled = !allowed;
      }

      function makeTreeNode(label, targetPath, depth = 0, isCurrent = false) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "gw-tree-node" + (isCurrent ? " selected" : "");
        b.style.paddingLeft = (12 + depth * 14) + "px";
        b.innerHTML = '<span class="gw-tree-chevron">▸</span><span class="gw-tree-icon">▣</span><span class="gw-tree-label"></span>';
        b.querySelector(".gw-tree-label").textContent = label;
        b.title = targetPath;
        b.onclick = () => void navigate(targetPath, true);
        return b;
      }

      function renderBreadcrumb(pathStr) {
        crumbEl.replaceChildren();
        const parts = String(pathStr || "").split(/[\\/]/).filter(Boolean);
        let acc = parts[0] && parts[0].includes(":") ? parts[0] + "\\" : "/";
        parts.forEach((part, i) => {
          if (i > 0) acc += part + "\\";
          const b = document.createElement("button");
          b.type = "button";
          b.className = "gw-crumb";
          b.textContent = part;
          const target = acc;
          b.onclick = () => void navigate(target, true);
          crumbEl.append(b);
          if (i < parts.length - 1) {
            const sep = document.createElement("span");
            sep.textContent = "›";
            crumbEl.append(sep);
          }
        });
      }

      async function navigate(destination, updateHistory = true) {
        if (closed) return;
        const ticket = ++serial;
        selected = "";
        accessible = false;
        createAllowed = false;
        visibleItems = [];
        canConfirm();
        entriesEl.innerHTML = '<div class="gw-empty-state">正在读取目录…</div>';
        statusEl.textContent = "正在读取：" + (destination || "工作区");
        statusEl.classList.remove("gw-error");

        try {
          const fsMode = savingFile ? "all" : mode;
          let fsExts = "";
          if (savingFile && !allowAnySaveExt && knownExts.length) {
            fsExts = knownExts.join(",");
          } else if (openAllowedSet) {
            fsExts = [...openAllowedSet].join(",");
          }
          const query = "/api/fs/list?mode=" + encodeURIComponent(fsMode) +
            "&path=" + encodeURIComponent(destination || "") +
            (fsExts ? "&exts=" + encodeURIComponent(fsExts) : "");
          const result = await request(query);
          if (closed || ticket !== serial) return;

          current = result.path || result.workspace || "";
          parent = result.parent || "";
          workspace = result.workspace || "";
          createAllowed = result.createAllowed === true;
          accessible = Boolean(current);

          addrInput.value = current;
          renderBreadcrumb(current);
          upBtn.disabled = !parent || parent === current;

          if (updateHistory && current) {
            history.splice(histIdx + 1);
            if (history.at(-1) !== current) history.push(current);
            histIdx = history.length - 1;
          }
          backBtn.disabled = histIdx <= 0;
          nextBtn.disabled = histIdx >= history.length - 1;

          // Left directory tree
          treeEl.replaceChildren();
          const secPc = document.createElement("div");
          secPc.className = "gw-tree-title";
          secPc.textContent = "此电脑";
          treeEl.append(secPc);
          for (const d of (result.drives || [])) {
            treeEl.append(makeTreeNode(d, d, 0, current.toLowerCase().startsWith(String(d).toLowerCase())));
          }
          if (workspace) {
            treeEl.append(makeTreeNode("项目工作区", workspace, 0, current.toLowerCase().startsWith(workspace.toLowerCase())));
          }
          const secCur = document.createElement("div");
          secCur.className = "gw-tree-title";
          secCur.textContent = "当前目录";
          treeEl.append(secCur);
          const frags = current.split(/[\\/]/).filter(Boolean);
          let acc = frags[0]?.includes(":") ? frags[0] + "\\" : "/";
          for (let i = 1; i < frags.length; i++) {
            acc += frags[i] + "\\";
            treeEl.append(makeTreeNode(frags[i], acc, Math.min(i - 1, 4), i === frags.length - 1));
          }

          visibleItems = Array.isArray(result.items) ? result.items.filter(it => {
            if (!it?.path) return false;
            if (it.folder) return true;
            if (openAllowedSet) {
              const nm = String(it.name || it.path || "").toLowerCase();
              const dot = nm.lastIndexOf(".");
              const ext = dot >= 0 ? nm.slice(dot) : "";
              return openAllowedSet.has(ext);
            }
            if (mode === "raster") return it.type === "raster";
            if (mode === "vector") return it.type === "vector" || it.dataset === true;
            return true;
          }) : [];
          const sortedFolders = visibleItems.filter(x => x.folder).sort((a, b) => {
            const an = String(a.name || ""), bn = String(b.name || "");
            const ad = (an.startsWith(".") || an.startsWith("$")) ? 1 : 0;
            const bd = (bn.startsWith(".") || bn.startsWith("$")) ? 1 : 0;
            if (ad !== bd) return ad - bd;
            return an.localeCompare(bn, "zh-CN", { sensitivity: "base" });
          }).slice(0, 500);
          for (const sub of sortedFolders) {
            treeEl.append(makeTreeNode(sub.name, sub.path, Math.min(4, frags.length), false));
          }

          // Center entries list
          entriesEl.replaceChildren();
          if (!visibleItems.length) {
            const emptyMsg = choosingFolder
              ? "此目录没有子文件夹，可直接使用当前目录。"
              : mode === "raster"
                ? "此目录没有匹配的栅格数据文件"
                : mode === "vector"
                  ? "此目录没有匹配的矢量数据文件"
                  : mode === "table"
                    ? "此目录没有匹配的表格数据文件"
                    : "此目录没有匹配格式的文件";
            entriesEl.innerHTML = `<div class="gw-empty-state">${emptyMsg}</div>`;
          } else {
            for (const item of visibleItems) {
              const isFolder = item.folder === true;
              const row = document.createElement("button");
              row.type = "button";
              row.className = "gw-explorer-row";
              row.dataset.file = item.path;
              row.dataset.folder = String(isFolder);
              row.title = item.path;
              const typ = isFolder ? "文件夹" : item.dataset ? "GDB" : (String(item.name || "").split(".").at(-1) || "文件").toUpperCase();
              const sizeStr = item.size == null ? "" : item.size < 1024 ? item.size + " B" : (item.size / 1024).toFixed(1) + " KB";
              row.innerHTML = `<span class="gw-check" aria-hidden="true"></span><span class="gw-exp-icon">${isFolder ? "📁" : item.dataset ? "▤" : "📄"}</span><span class="gw-exp-name"></span><span class="gw-exp-type"></span><span class="gw-exp-size"></span>`;
              row.querySelector(".gw-exp-name").textContent = item.name;
              row.querySelector(".gw-exp-type").textContent = typ;
              row.querySelector(".gw-exp-size").textContent = sizeStr;

              row.addEventListener("click", () => {
                if (isFolder) {
                  if (choosingFolder) {
                    selected = item.path;
                    selLabelEl.textContent = item.path;
                    selMetaEl.textContent = "目录";
                    entriesEl.querySelectorAll(".gw-explorer-row").forEach(r => r.classList.toggle("selected", r === row));
                    canConfirm();
                  }
                  return;
                }
                if (choosingFolder) return;
                entriesEl.querySelectorAll(".gw-explorer-row").forEach(r => r.classList.toggle("selected", r === row));
                if (savingFile) {
                  const parsed = splitNameAndExt(item.name);
                  if (saveNameInput) saveNameInput.value = parsed.stem || item.name;
                  if (saveExtSelect && parsed.ext && [...saveExtSelect.options].some(o => o.value === parsed.ext)) {
                    saveExtSelect.value = parsed.ext;
                    saveExtSelect.dispatchEvent(new Event("change", { bubbles: false }));
                  }
                  syncSaveState();
                  return;
                }
                selected = item.path;
                selLabelEl.textContent = item.path;
                selMetaEl.textContent = typ;
                canConfirm();
              });

              row.addEventListener("dblclick", () => {
                if (isFolder) {
                  void navigate(item.path, true);
                } else if (!choosingFolder && !savingFile) {
                  finish(item.path);
                } else if (savingFile) {
                  const full = computeSaveFullPath();
                  if (full && (!workspaceOnly || createAllowed)) finish(full);
                }
              });

              entriesEl.append(row);
            }
          }

          countEl.textContent = visibleItems.length + " 项" + (result.truncated ? "（仅显示前 350 项）" : "");

          if (choosingFolder) {
            selected = current;
            selLabelEl.textContent = current || "请选择目录";
            selMetaEl.textContent = workspaceOnly && !createAllowed ? "当前目录不可写入" : "当前目录";
          } else if (!savingFile) {
            selLabelEl.textContent = "未选择文件";
            selMetaEl.textContent = "—";
          }

          if (!savingFile) {
            statusEl.textContent = modeHint +
              (result.truncated ? " · 仅显示前 350 项" : "") +
              (workspaceOnly && !createAllowed ? " · 当前目录不允许作为新建/保存目标" : "");
            statusEl.classList.toggle("gw-error", workspaceOnly && !createAllowed);
          }

          canConfirm();
        } catch (error) {
          if (ticket !== serial || closed) return;
          entriesEl.innerHTML = `<div class="gw-empty-state">目录读取失败：${esc(error?.message || error)}</div>`;
          statusEl.textContent = "请确认该路径存在且具备访问权限";
          statusEl.classList.add("gw-error");
        }
      }

      // Wire events
      q("[data-pp-close]").onclick = q("[data-pp-cancel]").onclick = () => finish(null);
      confirmBtn.onclick = () => {
        if (savingFile) {
          const full = computeSaveFullPath();
          if (full && (!workspaceOnly || createAllowed)) finish(full);
        } else if (selected) {
          finish(selected);
        }
      };

      backBtn.onclick = () => {
        if (histIdx > 0) {
          histIdx--;
          void navigate(history[histIdx], false);
        }
      };
      nextBtn.onclick = () => {
        if (histIdx < history.length - 1) {
          histIdx++;
          void navigate(history[histIdx], false);
        }
      };
      upBtn.onclick = () => void navigate(parent, true);
      goBtn.onclick = () => void navigate(addrInput.value, true);
      addrInput.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          void navigate(addrInput.value, true);
        }
      });

      if (savingFile) {
        saveNameInput?.addEventListener("input", () => {
          const parsed = splitNameAndExt(saveNameInput.value);
          if (parsed.ext && knownExts.includes(parsed.ext) && saveExtSelect && saveExtSelect.value !== parsed.ext) {
            saveExtSelect.value = parsed.ext;
            saveExtSelect.dispatchEvent(new Event("change", { bubbles: false }));
          }
          syncSaveState();
        });
        saveExtSelect?.addEventListener("change", () => {
          // Strip conflicting known extension if user switches format
          if (saveNameInput) {
            const curName = saveNameInput.value.trim();
            const parsed = splitNameAndExt(curName);
            if (parsed.ext && knownExts.includes(parsed.ext) && saveExtSelect.value && parsed.ext !== saveExtSelect.value) {
              saveNameInput.value = parsed.stem;
            }
          }
          syncSaveState();
        });
        saveNameInput?.addEventListener("keydown", e => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!confirmBtn.disabled) confirmBtn.click();
          }
        });
      }

      backdrop.addEventListener("wheel", e => {
        const pane = e.target.closest(".gw-exp-tree, .gw-exp-entries");
        if (!pane || pane.scrollHeight <= pane.clientHeight + 1) return;
        const prevTop = pane.scrollTop;
        pane.scrollTop += e.deltaY;
        if (pane.scrollTop !== prevTop) {
          e.preventDefault();
          e.stopPropagation();
        }
      }, { passive: false });


      dialog.addEventListener("keydown", e => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      });

      addrInput.focus();
      void navigate(options.initialPath || "", true);
    });
  }

  function pickSave(options = {}) {
    return pick({ ...options, mode: "save" });
  }

  window.GWPathPicker = Object.freeze({ pick, pickSave });
})();
