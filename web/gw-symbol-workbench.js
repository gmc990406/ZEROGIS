/* GeoWorkspaceStudio Symbol Library Workbench (Phase 1)
 * Persistent SQLite Symbol Library + ArcGIS .style Importer + Font Vault + YSDM Rules.
 */
(() => {
  "use strict";
  if (window.GWSymbolWorkbench) return;

  const state = {
    open: false,
    tab: "symbols", // symbols | rules | fonts
    libraryId: "",
    symbolType: "all", // all | marker | line | fill | text
    category: "",
    favoriteOnly: false,
    missingFontsOnly: false,
    missingFontFilter: "",
    missingSymbolCount: 0,
    q: "",
    page: 1,
    pageSize: 48,
    total: 0,
    libraries: [],
    categories: [],
    items: [],
    selectedId: "",
    previewDark: false,
    rulesQ: "",
    rulesPage: 1,
    rulesTotal: 0,
    rules: [],
    fonts: [],
    referencedFonts: [],
    missingFonts: [],
    importBarOpen: false,
    automapLoading: false,
    automapApplying: false,
    automapLayers: [],
    automapResult: null,
    schemes: [],
    schemeId: "",
    newSchemeOpen: false,
    ruleEditorOpen: false,
    editingRule: null,
    ruleSymQuery: "",
    ruleSymResults: [],
  };

  const _imgCache = new Map();
  let backdrop = null;
  let loadedFontUrls = new Set();

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  async function apiGet(url) {
    const r = await fetch(url, { credentials: "same-origin" });
    return r.json();
  }

  async function apiPost(url, body) {
    const csrf = window.GeoWorkspace?.state?.csrf || "";
    const headers = { "Content-Type": "application/json" };
    if (csrf) headers["X-CSRF-Token"] = csrf;
    const r = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify(body || {}),
    });
    return r.json();
  }

  function injectUploadedFonts(fonts) {
    let styleEl = document.getElementById("gw-symwb-fonts-style");
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "gw-symwb-fonts-style";
      document.head.appendChild(styleEl);
    }
    const rules = [];
    for (const f of fonts || []) {
      if (!f.url || f.enabled === false) continue;
      const safeFamily = String(f.font_name || "").replace(/"/g, "");
      if (!safeFamily) continue;
      rules.push(`@font-face { font-family: "${safeFamily}"; src: url("${f.url}"); font-display: swap; }`);
    }
    styleEl.textContent = rules.join("\n");
    if (document.fonts && typeof document.fonts.load === "function") {
      const families = (fonts || [])
        .filter((f) => f.url && f.enabled !== false && f.font_name)
        .map((f) => String(f.font_name).replace(/"/g, ""))
        .filter(Boolean);
      if (families.length) {
        Promise.allSettled(families.map((fam) => document.fonts.load(`16px "${fam}"`))).then(() => {
          if (!state.open || state.tab !== "symbols" || !backdrop) return;
          for (const s of state.items) {
            const cv = backdrop.querySelector(`canvas[data-sym-canvas="${CSS.escape(s.id)}"]`);
            if (cv) drawSymbolIR(cv, s, false);
          }
          const sel = (state.items || []).find((x) => x.id === state.selectedId);
          if (sel) drawSymbolIR(backdrop.querySelector("#gw-symwb-preview-lg"), sel, state.previewDark);
        });
      }
    }
  }

  async function bootAutoInstallFonts() {
    try {
      const res = await apiGet("/api/symbols/fonts");
      if (res && res.ok) {
        state.fonts = res.fonts || [];
        state.missingFonts = res.missingFonts || [];
        state.autoInstallDir = res.autoInstallDir || "";
        injectUploadedFonts(state.fonts);
      }
    } catch (_) {
      // Silent before login
    }
  }

  function drawSymbolIR(canvas, sym, darkBg = false) {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || Number(canvas.getAttribute("width")) || 72;
    const h = canvas.clientHeight || Number(canvas.getAttribute("height")) || 46;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const ir = sym?.ir || {};
    const layers = Array.isArray(ir.layers) ? ir.layers : [];
    const stype = sym?.symbol_type || ir.type || "marker";
    const cx = w / 2;
    const cy = h / 2;

    if (!layers.length) {
      ctx.fillStyle = darkBg ? "#64748b" : "#94a3b8";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("无预览", cx, cy);
      return;
    }

    const scale = Math.min(w / 72, h / 46);

    for (const lyr of layers) {
      ctx.save();
      const kind = lyr.kind || "";
      if (kind === "simple_fill") {
        if (lyr.nullColor || Number(lyr.opacity ?? 1) === 0) {
          // NullColor fill: transparent
        } else {
          const padX = Math.round(w * 0.14);
          const padY = Math.round(h * 0.16);
          ctx.globalAlpha = lyr.opacity ?? 0.78;
          ctx.fillStyle = lyr.color || "#93c5fd";
          ctx.fillRect(padX, padY, w - padX * 2, h - padY * 2);
        }
      } else if (kind === "hatch_fill") {
        const padX = Math.round(w * 0.14);
        const padY = Math.round(h * 0.16);
        const bw = w - padX * 2;
        const bh = h - padY * 2;
        ctx.beginPath();
        ctx.rect(padX, padY, bw, bh);
        ctx.clip();
        ctx.globalAlpha = lyr.opacity ?? 1.0;
        ctx.strokeStyle = lyr.color || "#94a3b8";
        ctx.lineWidth = Math.max(0.95, (lyr.width || 0.8) * scale);
        const rawSpacing = Number(lyr.spacingPt || lyr.spacing || 8);
        const step = Math.max(4.5, Math.min(18, rawSpacing * 0.85 * scale));
        const angDeg = Number.isFinite(Number(lyr.angle)) ? Number(lyr.angle) : 45;
        const rad = (-angDeg * Math.PI) / 180;
        const diag = Math.hypot(bw, bh) + step * 2;
        ctx.translate(cx, cy);
        ctx.rotate(rad);
        for (let y = -diag; y <= diag; y += step) {
          ctx.beginPath();
          ctx.moveTo(-diag, y);
          ctx.lineTo(diag, y);
          ctx.stroke();
        }
      } else if (kind === "marker_fill") {
        const padX = Math.round(w * 0.14);
        const padY = Math.round(h * 0.16);
        const bw = w - padX * 2;
        const bh = h - padY * 2;
        ctx.beginPath();
        ctx.rect(padX, padY, bw, bh);
        ctx.clip();
        const subMarkers = Array.isArray(lyr.markers) && lyr.markers.length ? lyr.markers : null;
        const isEmblem = Boolean(subMarkers && subMarkers.some((sm) => sm.kind === "vector_motif" && sm.emblem));
        const stagger = Boolean(lyr.stagger);
        const missingList = sym?.missingFonts || [];
        if (isEmblem && w <= 96) {
          for (const sm of subMarkers) {
            if (sm.nullColor || Number(sm.opacity ?? 1) === 0) continue;
            const smColor = sm.color || lyr.color || "#0f172a";
            if (sm.kind === "vector_motif" && sm.motif && window.GWDecor07?.drawCartoMotif) {
              ctx.save();
              ctx.translate(cx, cy);
              const sz = Math.max(9, Math.min(Math.min(bw, bh) * 0.64, (sm.size || 12) * scale * 1.15));
              window.GWDecor07.drawCartoMotif(ctx, sm.motif, sz, smColor, sm.accentColor);
              ctx.restore();
            }
          }
        } else {
          const sx = Math.max(10, Math.min(34, (lyr.spacingX || 16) * scale * 0.62));
          const sy = Math.max(9, Math.min(28, (lyr.spacingY || 16) * scale * 0.62));
          const ox = (((Number(lyr.offsetX || 0) * scale * 0.5) % sx) + sx) % sx;
          const oy = (((Number(lyr.offsetY || 0) * scale * 0.5) % sy) + sy) % sy;
          let rowIdx = 0;
          for (let y = padY + (oy || sy * 0.48); y < h - padY + 2; y += sy, rowIdx++) {
            const rShift = stagger && rowIdx % 2 === 1 ? sx * 0.5 : 0;
            for (let x = padX + (ox || sx * 0.45) - (rShift > 0 ? sx * 0.5 : 0); x < w - padX + sx * 0.6; x += sx) {
              const px = x + rShift;
              if (px < padX - 4 || px > w - padX + 4) continue;
              if (!subMarkers) {
                ctx.fillStyle = lyr.color || "#0f172a";
                ctx.beginPath();
                ctx.arc(px, y, 1.6 * scale, 0, Math.PI * 2);
                ctx.fill();
              } else {
                for (const sm of subMarkers) {
                  if (sm.nullColor || Number(sm.opacity ?? 1) === 0) continue;
                  const smColor = sm.color || lyr.color || "#0f172a";
                  if (sm.kind === "vector_motif" && sm.motif && window.GWDecor07?.drawCartoMotif) {
                    ctx.save();
                    ctx.translate(px, y);
                    const sz = Math.max(6.5, Math.min(16, (sm.size || 10) * scale * 0.78));
                    window.GWDecor07.drawCartoMotif(ctx, sm.motif, sz, smColor, sm.accentColor);
                    ctx.restore();
                  } else if (sm.kind === "character_marker" && (sm.glyph || sm.unicode) && !missingList.includes(sm.font)) {
                    const sz = Math.max(6, Math.min(13, (sm.size || 8) * scale * 0.72));
                    ctx.fillStyle = smColor;
                    ctx.font = `${sz}px "${sm.font}", sans-serif`;
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(String.fromCodePoint(sm.glyph || sm.unicode), px, y);
                  } else {
                    const r = Math.max(1.2, Math.min(3.2, ((sm.size || 4) / 2) * scale * 0.65));
                    ctx.fillStyle = smColor;
                    ctx.beginPath();
                    if (sm.shape === "square") ctx.rect(px - r, y - r, r * 2, r * 2);
                    else ctx.arc(px, y, r, 0, Math.PI * 2);
                    ctx.fill();
                  }
                }
              }
            }
          }
        }
      } else if (kind === "simple_line") {
        const isNullLine = Boolean(lyr.nullColor || Number(lyr.opacity ?? 1) === 0);
        if (isNullLine && stype === "fill") {
          // NullColor outline on fill: do not draw
        } else if (isNullLine) {
          ctx.strokeStyle = darkBg ? "rgba(148,163,184,0.45)" : "rgba(148,163,184,0.55)";
          ctx.lineWidth = Math.max(0.8, 1.0 * scale);
          ctx.setLineDash([3 * scale, 3 * scale]);
          ctx.beginPath();
          ctx.moveTo(w * 0.12, cy + h * 0.12);
          ctx.bezierCurveTo(w * 0.36, cy - h * 0.22, w * 0.64, cy + h * 0.22, w * 0.88, cy - h * 0.1);
          ctx.stroke();
        } else {
          ctx.globalAlpha = lyr.opacity ?? 1.0;
          ctx.strokeStyle = lyr.color || "#0f172a";
          ctx.lineWidth = Math.max(0.8, (lyr.width || 1.5) * scale);
          ctx.lineCap = lyr.cap || "round";
          ctx.lineJoin = lyr.join || "round";
          if (Array.isArray(lyr.dash) && lyr.dash.length) {
            ctx.setLineDash(lyr.dash.map((n) => n * scale));
          }
          if (stype === "fill") {
            const padX = Math.round(w * 0.14);
            const padY = Math.round(h * 0.16);
            ctx.strokeRect(padX, padY, w - padX * 2, h - padY * 2);
          } else {
            ctx.beginPath();
            ctx.moveTo(w * 0.12, cy + h * 0.12);
            ctx.bezierCurveTo(w * 0.36, cy - h * 0.22, w * 0.64, cy + h * 0.22, w * 0.88, cy - h * 0.1);
            ctx.stroke();
          }
        }
      } else if (kind === "hash_line") {
        if (!lyr.nullColor && Number(lyr.opacity ?? 1) > 0) {
          ctx.globalAlpha = lyr.opacity ?? 1.0;
          ctx.strokeStyle = lyr.color || "#0f172a";
          ctx.lineWidth = Math.max(0.75, (lyr.width || 0.8) * scale);
          const step = Math.max(5.5, Math.min(20, (lyr.interval || 10) * scale * 0.85));
          const len = Math.max(3.5, Math.min(14, (lyr.length || 5) * scale * 1.15));
          const ang = ((Number.isFinite(Number(lyr.angle)) ? Number(lyr.angle) : 90) * Math.PI) / 180;
          const dx = Math.cos(ang) * (len / 2);
          const dy = Math.sin(ang) * (len / 2);
          const offY = Math.max(-8, Math.min(8, Number(lyr.offset || 0) * scale * 0.5));
          for (let x = w * 0.14; x <= w * 0.86; x += step) {
            ctx.beginPath();
            ctx.moveTo(x - dx, cy + offY - dy);
            ctx.lineTo(x + dx, cy + offY + dy);
            ctx.stroke();
          }
        }
      } else if (kind === "marker_line" || kind === "marker_line_decoration") {
        const subMarkers = Array.isArray(lyr.markers) && lyr.markers.length ? lyr.markers : null;
        const step = Math.max(10, Math.min(26, (lyr.interval || 16) * scale * 0.85));
        const missingList = sym?.missingFonts || [];
        const offY = Math.max(-8, Math.min(8, Number(lyr.offset || 0) * scale * 0.5));
        for (let x = w * 0.18; x <= w * 0.84; x += step) {
          if (!subMarkers) {
            ctx.fillStyle = lyr.color || "#0284c7";
            ctx.beginPath();
            ctx.arc(x, cy + offY, 2.2 * scale, 0, Math.PI * 2);
            ctx.fill();
          } else {
            for (const sm of subMarkers) {
              if (sm.nullColor || Number(sm.opacity ?? 1) === 0) continue;
              const smColor = sm.color || lyr.color || "#0284c7";
              if (sm.kind === "character_marker" && (sm.glyph || sm.unicode) && !missingList.includes(sm.font)) {
                const sz = Math.max(7, Math.min(14, (sm.size || 10) * scale * 0.78));
                ctx.fillStyle = smColor;
                ctx.font = `${sz}px "${sm.font}", sans-serif`;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(String.fromCodePoint(sm.glyph || sm.unicode), x, cy + offY);
              } else {
                const r = Math.max(1.5, Math.min(3.6, ((sm.size || 5) / 2) * scale * 0.7));
                ctx.fillStyle = smColor;
                ctx.beginPath();
                ctx.arc(x, cy + offY, r, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }
      } else if ((kind === "picture_fill" || kind === "picture_marker_fill") && lyr.imageDataUrl) {
        const padX = Math.round(w * 0.14);
        const padY = Math.round(h * 0.16);
        const drawPic = (img) => {
          const c2 = canvas.getContext("2d");
          if (!c2) return;
          c2.save();
          c2.globalAlpha = lyr.opacity ?? 1.0;
          c2.beginPath();
          c2.rect(padX, padY, w - padX * 2, h - padY * 2);
          c2.clip();
          const pt = Number(lyr.sizePt || 5.5);
          const hasGrid = Number(lyr.xSepPt || 0) > 0 && Number(lyr.ySepPt || 0) > 0;
          const sepXPt = hasGrid ? Number(lyr.xSepPt) : 16;
          const sepYPt = hasGrid ? Number(lyr.ySepPt) : 16;
          // Preserve exact X:Y aspect ratio (e.g. 其他林地 28.5x57pt) and authentic ArcGIS icon-to-spacing proportions
          const maxSep = Math.max(sepXPt, sepYPt);
          const gridScale = (maxSep > 30 ? 0.62 : 1.15) * scale;
          const stepX = Math.max(10, Math.min(64, Math.round(sepXPt * gridScale)));
          const stepY = Math.max(10, Math.min(64, Math.round(sepYPt * gridScale)));
          const iconPx = Math.max(6, Math.min(Math.min(stepX, stepY) - 2, Math.round(pt * gridScale * 1.45)));
          const ox = hasGrid ? ((((Number(lyr.xOffsetPt || 0) * gridScale) % stepX) + stepX) % stepX) : stepX / 2;
          const oy = hasGrid ? ((((-Number(lyr.yOffsetPt || 0) * gridScale) % stepY) + stepY) % stepY) : stepY / 2;
          const tile = document.createElement("canvas");
          tile.width = stepX;
          tile.height = stepY;
          const tctx = tile.getContext("2d");
          if (tctx) {
            tctx.imageSmoothingEnabled = true;
            tctx.imageSmoothingQuality = "high";
            for (const wx of [-stepX, 0, stepX]) {
              for (const wy of [-stepY, 0, stepY]) {
                const dx = Math.round(ox + wx - iconPx / 2);
                const dy = Math.round(oy + wy - iconPx / 2);
                if (dx + iconPx >= 0 && dx <= stepX && dy + iconPx >= 0 && dy <= stepY) {
                  tctx.drawImage(img, dx, dy, iconPx, iconPx);
                }
              }
            }
            const pat = c2.createPattern(tile, "repeat");
            if (pat) {
              c2.translate(padX, padY);
              c2.fillStyle = pat;
              c2.fillRect(0, 0, w - padX * 2, h - padY * 2);
            }
          }
          c2.restore();
        };
        let img = _imgCache.get(lyr.imageDataUrl);
        if (!img) {
          img = new Image();
          img.src = lyr.imageDataUrl;
          _imgCache.set(lyr.imageDataUrl, img);
        }
        if (img.complete && img.naturalWidth > 0) {
          drawPic(img);
        } else {
          img.addEventListener("load", () => drawSymbolIR(canvas, sym, darkBg), { once: true });
        }
      } else if (kind === "picture_marker" && lyr.imageDataUrl) {
        const drawMk = (img) => {
          const c2 = canvas.getContext("2d");
          if (!c2) return;
          const maxDim = Math.min(w * 0.68, h * 0.78);
          const ratio = Math.min(maxDim / (img.naturalWidth || 24), maxDim / (img.naturalHeight || 24), 1.6);
          const dw = Math.max(12, img.naturalWidth * ratio);
          const dh = Math.max(12, img.naturalHeight * ratio);
          c2.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
        };
        let img = _imgCache.get(lyr.imageDataUrl);
        if (!img) {
          img = new Image();
          img.src = lyr.imageDataUrl;
          _imgCache.set(lyr.imageDataUrl, img);
        }
        if (img.complete && img.naturalWidth > 0) {
          drawMk(img);
        } else {
          img.addEventListener("load", () => drawSymbolIR(canvas, sym, darkBg), { once: true });
        }
      } else if (kind === "simple_marker") {
        const r = Math.max(2.5, ((lyr.size || 10) / 2) * scale);
        ctx.fillStyle = lyr.color || "#ffffff";
        ctx.strokeStyle = lyr.outlineColor || "#0f172a";
        ctx.lineWidth = Math.max(0.8, (lyr.outlineWidth ?? 1.4) * scale);
        ctx.beginPath();
        if (lyr.shape === "triangle") {
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + r * 0.95, cy + r * 0.8);
          ctx.lineTo(cx - r * 0.95, cy + r * 0.8);
          ctx.closePath();
        } else if (lyr.shape === "square") {
          ctx.rect(cx - r, cy - r, r * 2, r * 2);
        } else {
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
        }
        ctx.fill();
        if ((lyr.outlineWidth ?? 1) > 0) ctx.stroke();
      } else if (kind === "character_marker") {
        if (lyr.nullColor || Number(lyr.opacity ?? 1) === 0) {
          // NullColor marker
        } else {
        const missing = (sym?.missingFonts || []).includes(lyr.font);
        const sz = Math.max(11, Math.min(24, (lyr.size || 14) * scale));
        if (missing) {
          // Clean geometric fallback emblem with color fidelity while waiting for TTF
          const r = sz * 0.44;
          ctx.strokeStyle = lyr.color || "#0f172a";
          ctx.fillStyle = darkBg ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.05)";
          ctx.lineWidth = 1.4 * scale;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx - r * 0.6, cy);
          ctx.lineTo(cx + r * 0.6, cy);
          ctx.moveTo(cx, cy - r * 0.6);
          ctx.lineTo(cx, cy + r * 0.6);
          ctx.stroke();
        } else {
          ctx.fillStyle = lyr.color || "#0f172a";
          ctx.font = `${sz}px "${lyr.font}", sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const cp = lyr.glyph || lyr.unicode;
          const ch = cp ? String.fromCodePoint(cp) : "●";
          ctx.fillText(ch, cx, cy);
        }
        }
      } else if (kind === "text_symbol") {
        const sz = Math.max(11, Math.min(20, (lyr.size || 12) * scale));
        ctx.font = `${lyr.italic ? "italic " : ""}600 ${sz}px "${lyr.font || "Microsoft YaHei"}", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        if (lyr.haloWidth > 0) {
          ctx.strokeStyle = lyr.haloColor || "#ffffff";
          ctx.lineWidth = lyr.haloWidth * 2;
          ctx.strokeText("注记Aa", cx, cy);
        }
        ctx.fillStyle = lyr.color || "#0f172a";
        ctx.fillText("注记Aa", cx, cy);
      }
      ctx.restore();
    }
  }

  function ensureShell() {
    if (backdrop) return backdrop;
    backdrop = document.createElement("div");
    backdrop.className = "gw-symwb-backdrop";
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <section class="gw-symwb-dialog" role="dialog" aria-modal="true" aria-label="符号库工作台">
        <header class="gw-symwb-head">
          <div class="gw-symwb-head-left">
            <div class="gw-symwb-title">
              <h3>符号库工作台</h3>
              <small>SLYR 开源解析底座 · QGIS 样式 XML 兼容 · 缺失字体自动扫描与托管</small>
            </div>
            <div class="gw-symwb-tabs" role="tablist">
              <button type="button" class="gw-symwb-tab is-active" data-wb-tab="symbols">符号浏览</button>
              <button type="button" class="gw-symwb-tab" data-wb-tab="rules">映射规则管理</button>
              <button type="button" class="gw-symwb-tab" data-wb-tab="automap">一键自动配图</button>
              <button type="button" class="gw-symwb-tab" data-wb-tab="fonts">字体资源 <span class="gw-symwb-badge-warn" id="gw-symwb-miss-badge" hidden>0</span></button>
            </div>
          </div>
          <div class="gw-symwb-head-actions">
            <button type="button" class="gw-symwb-btn primary" data-wb-act="new-symbol" data-gw-tip-desc="可视化新建自定义符号并保存到符号库">+ 新建符号</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="toggle-import" data-gw-tip-desc="导入本地 ArcGIS .style 符号库文件">导入 .style</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="upload-font" data-gw-tip-desc="导入配套 TrueType 符号字体（如 SDCSYMBOLS.ttf）">导入字体</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="export-qgis-xml" data-gw-tip-desc="导出标准 QGIS 3.x 样式 XML 文件">导出 QGIS XML</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="export-zstyle" data-gw-tip-desc="导出当前符号库为便携 .zstyle 包">导出 .zstyle</button>
            <button type="button" class="gw-symwb-btn icon-close" data-wb-act="close" data-gw-tip-desc="关闭符号库工作台" aria-label="关闭符号库工作台">✕</button>
          </div>
        </header>
        <div class="gw-symwb-import-bar" id="gw-symwb-import-bar" hidden>
          <span style="font-weight:600;white-space:nowrap;">本地 .style 路径：</span>
          <input type="text" class="gw-symwb-search" id="gw-symwb-style-path" placeholder="输入本机 .style 文件绝对路径（例如 D:\\styles\\MDIGS地形图图式.style）"/>
          <input type="text" class="gw-symwb-search" id="gw-symwb-style-name" style="max-width:200px;" placeholder="自定义库名称（可留空）"/>
          <button type="button" class="gw-symwb-btn primary" data-wb-act="do-import-style">开始解析导入</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="cancel-import">取消</button>
        </div>
        <div class="gw-symwb-body" id="gw-symwb-body"></div>
        <input type="file" id="gw-symwb-font-input" accept=".ttf,.otf,.woff2,.woff" hidden/>
        <input type="file" id="gw-symwb-rules-input" accept=".xlsx,.xml,.csv" hidden/>
      </section>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
      const tabBtn = e.target.closest("[data-wb-tab]");
      if (tabBtn) {
        state.tab = tabBtn.dataset.wbTab;
        refresh();
        return;
      }
      const actBtn = e.target.closest("[data-wb-act]");
      if (actBtn) {
        handleAction(actBtn.dataset.wbAct, actBtn);
        return;
      }
      const schBtn = e.target.closest("[data-wb-scheme]");
      if (schBtn) {
        state.schemeId = schBtn.dataset.wbScheme || "";
        state.rulesPage = 1;
        state.ruleEditorOpen = false;
        loadRules();
        return;
      }
      const libBtn = e.target.closest("[data-wb-lib]");
      if (libBtn) {
        state.libraryId = libBtn.dataset.wbLib;
        state.category = "";
        state.page = 1;
        loadSymbols();
        return;
      }
      const catBtn = e.target.closest("[data-wb-cat]");
      if (catBtn) {
        state.category = state.category === catBtn.dataset.wbCat ? "" : catBtn.dataset.wbCat;
        state.page = 1;
        loadSymbols();
        return;
      }
      const typeBtn = e.target.closest("[data-wb-type]");
      if (typeBtn) {
        state.symbolType = typeBtn.dataset.wbType;
        state.category = "";
        state.page = 1;
        loadSymbols();
        return;
      }
      const favBtn = e.target.closest("[data-wb-fav]");
      if (favBtn) {
        e.stopPropagation();
        toggleFav(favBtn.dataset.wbFav);
        return;
      }
      const card = e.target.closest("[data-wb-sym]");
      if (card) {
        const nextId = card.dataset.wbSym;
        if (nextId && nextId !== state.selectedId) {
          state.selectedId = nextId;
          backdrop.querySelectorAll(".gw-symwb-card.is-selected").forEach((c) => c.classList.remove("is-selected"));
          card.classList.add("is-selected");
          renderRightPanel();
        }
      }
    });

    backdrop.querySelector("#gw-symwb-font-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await uploadFontFile(file);
    });

    backdrop.querySelector("#gw-symwb-rules-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await importRulesFileUpload(file);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.open && backdrop && !backdrop.hidden) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });

    return backdrop;
  }

  async function handleAction(act, el) {
    if (act === "close") return close();
    if (act === "new-symbol") {
      window.GWSymbolEditor?.openEditor?.(null, {
        symbolType: state.symbolType && state.symbolType !== "all" ? state.symbolType : "fill",
        onSaved: async (res) => {
          if (res?.library_id) state.libraryId = res.library_id;
          state.tab = "symbols";
          state.page = 1;
          await loadAll();
        },
      });
      return;
    }
    if (act === "edit-symbol" || act === "dup-symbol") {
      const sel = (state.items || []).find((s) => s.id === state.selectedId);
      if (!sel) { window.GeoWorkspace?.toast?.("请先选中一个符号", true); return; }
      window.GWSymbolEditor?.openEditor?.(sel, {
        asCopy: act === "dup-symbol",
        onSaved: async () => { await loadAll(); },
      });
      return;
    }
    if (act === "delete-symbol") {
      const sel = (state.items || []).find((s) => s.id === state.selectedId);
      if (!sel) { window.GeoWorkspace?.toast?.("请先选中一个符号", true); return; }
      await window.GWSymbolEditor?.deleteSymbol?.(sel, {
        onDeleted: async () => {
          state.selectedId = "";
          await loadAll();
        },
      });
      return;
    }
    if (act === "toggle-import") {
      state.importBarOpen = !state.importBarOpen;
      backdrop.querySelector("#gw-symwb-import-bar").hidden = !state.importBarOpen;
      if (state.importBarOpen) backdrop.querySelector("#gw-symwb-style-path")?.focus();
      return;
    }
    if (act === "cancel-import") {
      state.importBarOpen = false;
      backdrop.querySelector("#gw-symwb-import-bar").hidden = true;
      return;
    }
    if (act === "do-import-style") {
      const fp = backdrop.querySelector("#gw-symwb-style-path")?.value?.trim() || "";
      const nm = backdrop.querySelector("#gw-symwb-style-name")?.value?.trim() || "";
      if (!fp) {
        window.GeoWorkspace?.toast?.("请先输入 .style 文件路径", true);
        return;
      }
      el.disabled = true;
      el.textContent = "解析中…";
      try {
        const res = await apiPost("/api/symbols/import-style", { path: fp, name: nm });
        if (!res.ok) {
          window.GeoWorkspace?.toast?.(res.error || "导入 .style 失败", true);
        } else {
          state.importBarOpen = false;
          backdrop.querySelector("#gw-symwb-import-bar").hidden = true;
          state.libraryId = res.libraryId || "";
          state.tab = "symbols";
          state.page = 1;
          const missTip = res.missingFonts?.length
            ? `（扫描到缺失字体 ${res.missingFonts.length} 种：${res.missingFonts.join("、")}，影响 ${res.missingSymbolCount || 0} 个符号）`
            : "（字体全部就绪）";
          window.GeoWorkspace?.toast?.(`已导入「${res.name}」：${res.symbolCount} 个符号、${res.ruleCount} 条规则${missTip}`);
          await loadAll();
        }
      } finally {
        el.disabled = false;
        el.textContent = "开始解析导入";
      }
      return;
    }
    if (act === "upload-font") {
      backdrop.querySelector("#gw-symwb-font-input")?.click();
      return;
    }
    if (act === "export-zstyle") {
      await exportZStyle();
      return;
    }
    if (act === "export-qgis-xml") {
      await exportQgisXml();
      return;
    }
    if (act === "toggle-fav-filter") {
      state.favoriteOnly = !state.favoriteOnly;
      state.page = 1;
      await loadSymbols();
      return;
    }
    if (act === "toggle-missing-filter") {
      state.missingFontsOnly = !state.missingFontsOnly;
      if (!state.missingFontsOnly) state.missingFontFilter = "";
      state.page = 1;
      await loadSymbols();
      return;
    }
    if (act === "filter-missing-font") {
      const fn = el.dataset.fontName || "";
      state.missingFontFilter = fn;
      state.missingFontsOnly = Boolean(fn);
      state.q = "";
      state.category = "";
      state.symbolType = "all";
      state.favoriteOnly = false;
      state.tab = "symbols";
      state.page = 1;
      await refresh();
      return;
    }
    if (act === "clear-missing-font") {
      state.missingFontFilter = "";
      state.missingFontsOnly = false;
      state.page = 1;
      await loadSymbols();
      return;
    }
    if (act === "prev-page") {
      if (state.page > 1) { state.page--; await loadSymbols(); }
      return;
    }
    if (act === "next-page") {
      if (state.page * state.pageSize < state.total) { state.page++; await loadSymbols(); }
      return;
    }
    if (act === "rules-prev") {
      if (state.rulesPage > 1) { state.rulesPage--; await loadRules(); }
      return;
    }
    if (act === "rules-next") {
      if (state.rulesPage * 50 < state.rulesTotal) { state.rulesPage++; await loadRules(); }
      return;
    }
    if (act === "toggle-preview-bg") {
      state.previewDark = !state.previewDark;
      renderRightPanel();
      return;
    }
    if (act === "apply-layer") {
      applySelectedToActiveLayer();
      return;
    }
    if (act === "goto-automap") {
      state.tab = "automap";
      await refresh();
      return;
    }
    if (act === "automap-rescan") {
      await loadAutoMap(false);
      return;
    }
    if (act === "automap-apply") {
      await applyAutoSymbology();
      return;
    }
    if (act === "toggle-new-scheme") {
      state.newSchemeOpen = !state.newSchemeOpen;
      renderBody();
      if (state.newSchemeOpen) backdrop.querySelector("#gw-new-scheme-name")?.focus();
      return;
    }
    if (act === "create-scheme") {
      const nm = backdrop.querySelector("#gw-new-scheme-name")?.value?.trim() || "";
      const desc = backdrop.querySelector("#gw-new-scheme-desc")?.value?.trim() || "";
      if (!nm) { window.GeoWorkspace?.toast?.("请输入新方案名称", true); return; }
      const res = await apiPost("/api/symbols/schemes/create", { name: nm, description: desc });
      if (res.ok) {
        state.newSchemeOpen = false;
        state.schemeId = res.id;
        state.rulesPage = 1;
        window.GeoWorkspace?.toast?.(`已创建规则方案「${res.name}」`);
        await loadSchemes();
        await loadRules();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "创建方案失败", true);
      }
      return;
    }
    if (act === "del-scheme") {
      const sid = el.dataset.schemeId || "";
      if (!sid) return;
      if (el.dataset.armed !== "1") {
        el.dataset.armed = "1";
        el.textContent = "确认?";
        el.style.color = "#dc2626";
        setTimeout(() => { if (el?.isConnected && el.dataset.armed === "1") { el.dataset.armed = ""; el.textContent = "删"; el.style.color = ""; } }, 3000);
        return;
      }
      const res = await apiPost("/api/symbols/schemes/delete", { schemeId: sid });
      if (res.ok) {
        if (state.schemeId === sid) state.schemeId = "";
        window.GeoWorkspace?.toast?.("已删除自定义规则方案");
        await loadSchemes();
        await loadRules();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "删除方案失败", true);
      }
      return;
    }
    if (act === "set-default-scheme") {
      const sid = state.schemeId;
      if (!sid) return;
      const res = await apiPost("/api/symbols/schemes/set-default", { schemeId: sid });
      if (res.ok) {
        window.GeoWorkspace?.toast?.(`已将「${res.name}」设为默认配图方案`);
        await loadSchemes();
        renderBody();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "设置失败", true);
      }
      return;
    }
    if (act === "import-rules") {
      backdrop.querySelector("#gw-symwb-rules-input")?.click();
      return;
    }
    if (act === "export-rules-xml" || act === "export-rules-csv") {
      const fmt = act === "export-rules-csv" ? "csv" : "xml";
      const res = await apiGet(`/api/symbols/rules/export?schemeId=${encodeURIComponent(state.schemeId || "")}&format=${fmt}`);
      if (!res?.ok || !res?.content) {
        window.GeoWorkspace?.toast?.(res?.error || "导出规则失败", true);
        return;
      }
      const blob = new Blob([res.content], { type: res.mime || "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = res.filename || `rules.${fmt}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      window.GeoWorkspace?.toast?.(`已导出 ${res.count || 0} 条规则（${res.filename}）`);
      return;
    }
    if (act === "open-add-rule") {
      state.ruleEditorOpen = true;
      state.editingRule = {
        id: "", scheme_id: state.schemeId, ysdm: "", mdigs_code: "", gtdm: "",
        category_name: "", feature_name: "", geom_type: "polygon", fc_code: "",
        symbol_id: "", symbol_name: "", fallback_color: "#4f9ed9", note: "",
      };
      state.ruleSymQuery = "";
      await searchRuleSymbols("");
      renderBody();
      return;
    }
    if (act === "edit-rule") {
      const rid = el.dataset.ruleId || "";
      const hit = (state.rules || []).find((r) => r.id === rid);
      if (!hit) return;
      state.ruleEditorOpen = true;
      state.editingRule = { ...hit, fallback_color: hit.fallback_color || "#4f9ed9" };
      state.ruleSymQuery = hit.symbol_name || hit.feature_name || "";
      await searchRuleSymbols(state.ruleSymQuery);
      renderBody();
      return;
    }
    if (act === "cancel-rule-edit") {
      state.ruleEditorOpen = false;
      state.editingRule = null;
      renderBody();
      return;
    }
    if (act === "save-rule") {
      await saveEditingRule();
      return;
    }
    if (act === "del-rule") {
      const rid = el.dataset.ruleId || "";
      if (!rid) return;
      if (el.dataset.armed !== "1") {
        el.dataset.armed = "1";
        el.textContent = "确认?";
        el.style.color = "#dc2626";
        setTimeout(() => { if (el?.isConnected && el.dataset.armed === "1") { el.dataset.armed = ""; el.textContent = "删"; el.style.color = ""; } }, 3000);
        return;
      }
      const res = await apiPost("/api/symbols/rules/delete", { id: rid });
      if (res.ok) {
        window.GeoWorkspace?.toast?.("已删除该条映射规则");
        await loadSchemes();
        await loadRules();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "删除规则失败", true);
      }
      return;
    }
    if (act === "pick-rule-sym") {
      const sid = el.dataset.symId || "";
      const sname = el.dataset.symName || "";
      if (state.editingRule) {
        state.editingRule.symbol_id = sid;
        state.editingRule.symbol_name = sname;
        const hiddenId = backdrop.querySelector("#gw-re-sym-id");
        const badge = backdrop.querySelector("#gw-re-sym-picked");
        if (hiddenId) hiddenId.value = sid;
        if (badge) badge.textContent = sid ? `已绑定：${sname}` : "未绑定基础符号（将使用兜底配色）";
      }
      return;
    }
    if (act === "clear-rule-sym") {
      if (state.editingRule) {
        state.editingRule.symbol_id = "";
        state.editingRule.symbol_name = "";
        const hiddenId = backdrop.querySelector("#gw-re-sym-id");
        const badge = backdrop.querySelector("#gw-re-sym-picked");
        if (hiddenId) hiddenId.value = "";
        if (badge) badge.textContent = "未绑定基础符号（将使用兜底配色）";
      }
      return;
    }
    if (act === "del-lib") {
      const lid = el.dataset.libId;
      if (!lid) return;
      if (el.dataset.armed !== "1") {
        el.dataset.armed = "1";
        el.textContent = "确认?";
        el.style.color = "#dc2626";
        setTimeout(() => {
          if (el && el.isConnected && el.dataset.armed === "1") {
            el.dataset.armed = "";
            el.textContent = "删";
            el.style.color = "";
          }
        }, 3000);
        return;
      }
      const res = await apiPost("/api/symbols/library/delete", { libraryId: lid });
      if (res.ok) {
        if (state.libraryId === lid) state.libraryId = "";
        window.GeoWorkspace?.toast?.("已删除符号库");
        await loadAll();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "删除失败", true);
      }
      return;
    }
    if (act === "toggle-font") {
      const fid = el.dataset.fontId;
      const nextEnabled = el.dataset.nextEnabled === "1";
      if (!fid) return;
      const res = await apiPost("/api/symbols/fonts/toggle", { id: fid, enabled: nextEnabled });
      if (res.ok) {
        window.GeoWorkspace?.toast?.((nextEnabled ? "已启用字体插件「" : "已停用字体插件「") + (res.fontName || "") + "」");
        await loadAll();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "切换字体状态失败", true);
      }
      return;
    }
    if (act === "del-font") {
      const fid = el.dataset.fontId;
      if (!fid) return;
      const res = await apiPost("/api/symbols/fonts/delete", { id: fid });
      if (res.ok) {
        window.GeoWorkspace?.toast?.(`已卸载字体「${res.fontName || ""}」`);
        await loadAll();
      } else {
        window.GeoWorkspace?.toast?.(res.error || "卸载字体失败", true);
      }
      return;
    }
  }

  async function uploadFontFile(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const b64 = btoa(bin);
    const res = await apiPost("/api/symbols/fonts/upload", { filename: file.name, dataBase64: b64 });
    if (!res.ok) {
      window.GeoWorkspace?.toast?.(res.error || "字体上传失败", true);
      return;
    }
    window.GeoWorkspace?.toast?.(`已导入字体「${res.fontName}」，符号预览已刷新`);
    await loadAll();
  }

  async function toggleFav(symId) {
    const res = await apiPost("/api/symbols/favorite", { id: symId });
    if (res.ok) {
      const item = (state.items || []).find((x) => x.id === symId);
      if (item) item.favorite = res.favorite;
      renderBody();
    }
  }

  function getVectorLayers() {
    const st = window.GeoWorkspace?.state;
    const all = Array.isArray(st?.layers) ? st.layers : [];
    return all.filter((l) => l && l.kind !== "raster" && l.kind !== "table" && l.layerType !== "raster");
  }

  function resolveTargetLayer(symType) {
    const st = window.GeoWorkspace?.state;
    const vecs = getVectorLayers();
    if (!vecs.length) return null;
    const selEl = backdrop?.querySelector("#gw-symwb-target-layer");
    const pickedId = selEl?.value || state.targetLayerId;
    if (pickedId) {
      const hit = vecs.find((l) => l.id === pickedId);
      if (hit) return hit;
    }
    const wantKind = symType === "fill" ? "polygon" : symType === "line" ? "line" : symType === "marker" ? "point" : "";
    const active = (st?.layer && vecs.includes(st.layer) ? st.layer : null)
      || (st?.activeLayerId && vecs.find((l) => l.id === st.activeLayerId));
    if (active && (!wantKind || active.kind === wantKind)) return active;
    if (wantKind) {
      const matchWithData = vecs.find((l) => l.visible !== false && l.kind === wantKind && (l.sourceCount || l.featureCount || l.count || l.features?.length || 0) > 0);
      if (matchWithData) return matchWithData;
      const matchAny = vecs.find((l) => l.kind === wantKind);
      if (matchAny) return matchAny;
    }
    return active || vecs.find((l) => l.visible !== false && (l.sourceCount || l.featureCount || l.count || l.features?.length || 0) > 0) || vecs[0];
  }

  function applySingleSymbolIRToLayer(layer, sym) {
    const st = window.GeoWorkspace?.state;
    const irLayers = sym.ir?.layers || [];
    const fillLyr = irLayers.find((l) => l.kind === "simple_fill" && !l.nullColor && Number(l.opacity ?? 1) > 0);
    const lineLyr = irLayers.find((l) => (l.kind === "simple_line" || l.kind === "hash_line" || l.kind === "marker_line") && !l.nullColor);
    const markerLyr = irLayers.find((l) => l.kind === "simple_marker" || l.kind === "character_marker" || l.kind === "picture_marker");
    const hasPattern = irLayers.some((l) => l.kind === "hatch_fill" || l.kind === "marker_fill" || l.kind === "picture_marker_fill" || l.kind === "picture_fill");
    const color = fillLyr?.color || (layer.kind === "polygon" ? "#ffffff" : (lineLyr?.color || markerLyr?.color || "#0284c7"));
    const stroke = lineLyr?.color || markerLyr?.outlineColor || color;
    const width = Number(lineLyr?.width || markerLyr?.outlineWidth || 0.8);
    const symFillOp = fillLyr ? Number(fillLyr.opacity ?? 1) : (layer.kind === "polygon" ? (hasPattern ? 1 : 0) : 0);
    const symStrokeOp = lineLyr ? Number(lineLyr.opacity ?? 1) : (markerLyr?.outlineColor ? 1 : 0.95);
    const layerOpacity = 1;
    const radius = Number(markerLyr?.size ? Math.max(3, Math.min(18, markerLyr.size * 0.65)) : (layer.radius || 5.5));
    const geo = st?.geo?.get?.(layer.id);
    delete layer.decoration;
    delete layer.advanced;
    delete layer.categorized;
    delete layer.categorizedSymbols;
    if (window.GWSymbology?.setSingle) {
      window.GWSymbology.setSingle(layer, {
        color,
        strokeColor: stroke,
        opacity: layerOpacity,
        symbolFillOpacity: symFillOp,
        symbolStrokeOpacity: symStrokeOp,
        weight: width,
        radius,
      });
    } else {
      layer.color = color;
      layer.strokeColor = stroke;
      layer.opacity = layerOpacity;
      layer.symbolFillOpacity = symFillOp;
      layer.symbolStrokeOpacity = symStrokeOp;
      layer.weight = width;
      layer.radius = radius;
    }
    layer.fillColor = color;
    layer.strokeColor = stroke;
    layer.symbolId = sym.id;
    layer.symbolName = sym.name;
    layer.symbolIR = sym.ir;
    if (window.GWSymbology?.apply && geo) {
      window.GWSymbology.apply(layer, geo);
    } else if (typeof geo?.setStyle === "function") {
      geo.setStyle({ color: stroke, fillColor: color, weight: width, fillOpacity: layerOpacity * symFillOp, opacity: layerOpacity * symStrokeOp, radius });
    }
    if (geo) window.GWDecor07?.apply?.(layer, geo);
  }

  function applySelectedToActiveLayer() {
    const sym = (state.items || []).find((x) => x.id === state.selectedId);
    if (!sym) return;
    const layer = resolveTargetLayer(sym.symbol_type);
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先加载至少一个矢量图层", true);
      return;
    }
    const wantKind = sym.symbol_type === "fill" ? "polygon" : sym.symbol_type === "line" ? "line" : sym.symbol_type === "marker" ? "point" : "";
    const kindCn = { polygon: "面", line: "线", point: "点" };
    if (wantKind && layer.kind && layer.kind !== wantKind) {
      window.GeoWorkspace?.toast?.(`类型不匹配：「${sym.name}」为${kindCn[wantKind]}符号，请在右侧目标图层中选择一个${kindCn[wantKind]}图层（当前所选「${layer.name}」为${kindCn[layer.kind] || layer.kind}图层）`, true);
      return;
    }
    state.targetLayerId = layer.id;
    applySingleSymbolIRToLayer(layer, sym);
    window.GeoWorkspace?.activate?.(layer);
    window.GWProject?.noteEdit?.();
    window.GeoWorkspace?.refresh?.();
    window.GeoWorkspace?.toast?.(`已将符号「${sym.name}」套用到${kindCn[layer.kind] || ""}图层「${layer.name}」`);
  }

  async function exportQgisXml() {
    const qs = state.libraryId ? `?libraryId=${encodeURIComponent(state.libraryId)}` : "";
    const data = await apiGet(`/api/symbols/export-qgis-xml${qs}`);
    if (!data?.ok || !data?.xml) {
      window.GeoWorkspace?.toast?.(data?.error || "导出 QGIS XML 失败", true);
      return;
    }
    const blob = new Blob([data.xml], { type: "application/xml;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = data.fileName || data.filename || `GeoWorkspace.Style.${Date.now()}.xml`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    window.GeoWorkspace?.toast?.(`已导出标准 QGIS 样式 XML（${data.symbolCount || 0} 个符号）`);
  }

  async function exportZStyle() {
    const qs = state.libraryId ? `?libraryId=${encodeURIComponent(state.libraryId)}` : "";
    const data = await apiGet(`/api/symbols/export${qs}`);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `zerogis-symbols-${Date.now()}.zstyle.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    window.GeoWorkspace?.toast?.("已导出便携符号包 (.zstyle.json)");
  }

  async function loadSchemes() {
    const res = await apiGet("/api/symbols/schemes");
    if (res && res.ok) {
      state.schemes = res.schemes || [];
      if (!state.schemeId || !state.schemes.some((s) => s.id === state.schemeId)) {
        const def = (state.schemes || []).find((s) => s.is_default) || state.schemes[0];
        state.schemeId = def ? def.id : "";
      }
    }
  }

  async function importRulesFileUpload(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const res = await apiPost("/api/symbols/rules/import", {
      schemeId: state.schemeId,
      filename: file.name,
      dataBase64: btoa(bin),
      replace: false,
    });
    if (!res?.ok) {
      window.GeoWorkspace?.toast?.(res?.error || "导入规则文件失败", true);
      return;
    }
    window.GeoWorkspace?.toast?.(`已导入 ${res.imported || 0} 条规则（自动绑定基础符号 ${res.boundSymbols || 0} 条）`);
    await loadSchemes();
    await loadRules();
  }

  async function searchRuleSymbols(q) {
    const p = new URLSearchParams({ q: q || "", page: "1", pageSize: "12" });
    const res = await apiGet(`/api/symbols/query?${p.toString()}`);
    state.ruleSymResults = res?.ok ? (res.items || []) : [];
  }

  async function saveEditingRule() {
    const payload = {
      id: state.editingRule?.id || "",
      schemeId: state.schemeId,
      ysdm: backdrop.querySelector("#gw-re-ysdm")?.value?.trim() || "",
      mdigsCode: backdrop.querySelector("#gw-re-mdigs")?.value?.trim() || "",
      gtdm: backdrop.querySelector("#gw-re-gtdm")?.value?.trim() || "",
      categoryName: backdrop.querySelector("#gw-re-cat")?.value?.trim() || "",
      featureName: backdrop.querySelector("#gw-re-fname")?.value?.trim() || "",
      geomType: backdrop.querySelector("#gw-re-geom")?.value || "polygon",
      fcCode: backdrop.querySelector("#gw-re-fc")?.value?.trim() || "",
      symbolId: backdrop.querySelector("#gw-re-sym-id")?.value?.trim() || "",
      fallbackColor: backdrop.querySelector("#gw-re-color")?.value?.trim() || "",
      note: backdrop.querySelector("#gw-re-note")?.value?.trim() || "",
    };
    const res = await apiPost("/api/symbols/rules/upsert", payload);
    if (!res?.ok) {
      window.GeoWorkspace?.toast?.(res?.error || "保存规则失败", true);
      return;
    }
    state.ruleEditorOpen = false;
    state.editingRule = null;
    window.GeoWorkspace?.toast?.(res.action === "updated" ? "已更新映射规则" : "已新增映射规则");
    await loadSchemes();
    await loadRules();
  }

  async function loadAll() {
    const [libRes] = await Promise.all([apiGet("/api/symbols/libraries"), loadSchemes()]);
    if (libRes.ok) {
      state.libraries = libRes.libraries || [];
      state.fonts = libRes.fonts || [];
      state.missingFonts = libRes.missingFonts || [];
      injectUploadedFonts(state.fonts);
      updateFontBadge();
    }
    await refresh();
  }

  async function refresh() {
    updateTabHeader();
    if (state.tab === "symbols") await loadSymbols();
    else if (state.tab === "rules") await loadRules();
    else if (state.tab === "automap") await loadAutoMap(true);
    else if (state.tab === "fonts") await loadFonts();
  }

  let symQuerySeq = 0;
  let rulesQuerySeq = 0;

  async function loadSymbols(opts = {}) {
    const seq = ++symQuerySeq;
    const p = new URLSearchParams({
      libraryId: state.libraryId,
      type: state.symbolType,
      category: state.category,
      q: state.q,
      favorite: state.favoriteOnly ? "1" : "0",
      missingFontsOnly: state.missingFontsOnly ? "1" : "0",
      missingFont: state.missingFontFilter || "",
      page: String(state.page),
      pageSize: String(state.pageSize),
    });
    const res = await apiGet(`/api/symbols/query?${p.toString()}`);
    if (seq !== symQuerySeq) return;
    if (res.ok) {
      state.items = res.items || [];
      state.total = res.total || 0;
      state.categories = res.categories || [];
      if (typeof res.missingSymbolCount === "number") state.missingSymbolCount = res.missingSymbolCount;
      if (!state.items.some((x) => x.id === state.selectedId)) {
        state.selectedId = state.items[0]?.id || "";
      }
    }
    const host = backdrop?.querySelector("#gw-symwb-body");
    if (opts && opts.partial && host && host.querySelector("#gw-symwb-q")) {
      patchSymbolsResultsOnly(host);
    } else {
      renderBody();
    }
  }

  async function loadRules(opts = {}) {
    const seq = ++rulesQuerySeq;
    if (!state.schemes.length) await loadSchemes();
    const p = new URLSearchParams({
      schemeId: state.schemeId || "",
      q: state.rulesQ,
      page: String(state.rulesPage),
      pageSize: "50",
    });
    const res = await apiGet(`/api/symbols/rules?${p.toString()}`);
    if (seq !== rulesQuerySeq) return;
    if (res.ok) {
      state.rules = res.items || [];
      state.rulesTotal = res.total || 0;
    }
    const host = backdrop?.querySelector("#gw-symwb-body");
    if (opts && opts.partial && host && host.querySelector("#gw-symwb-rules-q")) {
      patchRulesResultsOnly(host);
    } else {
      renderBody();
    }
  }

  async function loadFonts() {
    const res = await apiGet("/api/symbols/fonts");
    if (res.ok) {
      state.fonts = res.fonts || [];
      state.referencedFonts = res.referencedFonts || [];
      state.missingFonts = res.missingFonts || [];
      state.autoInstallDir = res.autoInstallDir || "";
      injectUploadedFonts(state.fonts);
      updateFontBadge();
    }
    renderBody();
  }

  function updateTabHeader() {
    if (!backdrop) return;
    backdrop.querySelectorAll("[data-wb-tab]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.wbTab === state.tab);
    });
  }

  function updateFontBadge() {
    const badge = backdrop?.querySelector("#gw-symwb-miss-badge");
    if (!badge) return;
    const n = state.missingFonts.length;
    badge.hidden = n === 0;
    badge.textContent = String(n);
  }

  function renderBody() {
    const host = backdrop?.querySelector("#gw-symwb-body");
    if (!host) return;
    if (state.tab === "rules") {
      renderRulesView(host);
      return;
    }
    if (state.tab === "automap") {
      renderAutoMapView(host);
      return;
    }
    if (state.tab === "fonts") {
      renderFontsView(host);
      return;
    }
    renderSymbolsView(host);
  }

  function renderSymbolsView(host) {
    const totalAll = state.libraries.reduce((s, l) => s + (l.counts?.total || 0), 0);
    const libHtml = [
      `<button type="button" class="gw-symwb-nav-item${!state.libraryId ? " is-active" : ""}" data-wb-lib=""><span class="gw-symwb-nav-name">全部符号库</span><span class="gw-symwb-nav-count">${totalAll}</span></button>`,
      ...state.libraries.map(
        (l) => `<div style="display:flex;align-items:center;gap:2px;">
          <button type="button" class="gw-symwb-nav-item${state.libraryId === l.id ? " is-active" : ""}" data-wb-lib="${esc(l.id)}">
            <span class="gw-symwb-nav-name">${esc(l.name)}</span>
            <span class="gw-symwb-nav-count">${l.counts?.total || 0}</span>
          </button>
          ${l.source_format !== "builtin" ? `<button type="button" class="gw-symwb-btn" style="padding:2px 6px;font-size:11px;" data-wb-act="del-lib" data-lib-id="${esc(l.id)}" data-gw-tip-desc="移除此符号库（需二次确认）" aria-label="移除符号库">删</button>` : ""}
        </div>`
      ),
    ].join("");

    const catHtml = state.categories.slice(0, 40).map(
      (c) => `<button type="button" class="gw-symwb-nav-item${state.category === c.name ? " is-active" : ""}" data-wb-cat="${esc(c.name)}"><span class="gw-symwb-nav-name">${esc(c.name)}</span><span class="gw-symwb-nav-count">${c.count}</span></button>`
    ).join("");

    const typeLabels = [["all", "全部"], ["marker", "点"], ["line", "线"], ["fill", "面"], ["text", "文本"]];
    const cardsHtml = state.items.length
      ? state.items.map((s) => `
          <div class="gw-symwb-card${s.id === state.selectedId ? " is-selected" : ""}" data-wb-sym="${esc(s.id)}">
            ${s.missingFonts?.length ? `<span class="gw-symwb-font-tag" title="缺失字体：${esc(s.missingFonts.join("、"))}" data-gw-tip-desc="缺失字体：${esc(s.missingFonts.join("、"))}">缺:${esc(s.missingFonts[0])}${s.missingFonts.length > 1 ? `+${s.missingFonts.length - 1}` : ""}</span>` : ""}
            <button type="button" class="gw-symwb-fav${s.favorite ? " is-fav" : ""}" data-wb-fav="${esc(s.id)}" data-gw-tip-desc="${s.favorite ? "取消收藏" : "收藏符号"}" aria-label="收藏">${s.favorite ? "★" : "☆"}</button>
            <canvas data-sym-canvas="${esc(s.id)}" width="72" height="46"></canvas>
            <div class="gw-symwb-card-name">${esc(s.name)}</div>
            <div class="gw-symwb-card-code">${esc(s.code || s.category || s.symbol_type)}</div>
          </div>
        `).join("")
      : `<div style="grid-column:1/-1;width:100%;padding:56px 24px;text-align:center;color:var(--gw-subtext,#64748b);line-height:1.8;font-size:13px;">当前筛选条件下暂无符号，可切换上方类型或点击右上角「导入 .style」导入外部符号库。</div>`;

    const sel = (state.items || []).find((x) => x.id === state.selectedId) || null;
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const prevScroll = host.querySelector(".gw-symwb-grid-wrap")?.scrollTop || 0;
    const rightHtml = buildRightPanelHtml(sel);

    host.innerHTML = `
      <aside class="gw-symwb-left">
        <div>
          <div class="gw-symwb-sec-title">符号库 (${state.libraries.length})</div>
          <div class="gw-symwb-nav-list">${libHtml}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <button type="button" class="gw-symwb-nav-item${state.favoriteOnly ? " is-active" : ""}" data-wb-act="toggle-fav-filter">
            <span class="gw-symwb-nav-name">★ 仅看收藏符号</span>
          </button>
          <button type="button" class="gw-symwb-nav-item${state.missingFontsOnly ? " is-active" : ""}" data-wb-act="toggle-missing-filter">
            <span class="gw-symwb-nav-name">⚠ 仅看缺字体</span>
            <span class="gw-symwb-nav-count">${state.missingSymbolCount || state.libraries.reduce((s, l) => s + (l.missingSymbolCount || 0), 0)}</span>
          </button>
          ${state.missingFontFilter ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 8px;border-radius:6px;background:rgba(217,119,6,0.12);color:#b45309;font-size:11px;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">字体: ${esc(state.missingFontFilter)}</span>
            <button type="button" class="gw-symwb-btn" style="padding:0 5px;font-size:11px;line-height:18px;" data-wb-act="clear-missing-font" aria-label="清除字体筛选">×</button>
          </div>` : ""}
        </div>
        <div>
          <div class="gw-symwb-sec-title">分类目录</div>
          <div class="gw-symwb-nav-list">${catHtml || '<div style="font-size:11px;color:var(--gw-subtext,#64748b);padding:4px 8px;">暂无分类</div>'}</div>
        </div>
      </aside>
      <main class="gw-symwb-center">
        <div class="gw-symwb-toolbar">
          <input type="text" class="gw-symwb-search" id="gw-symwb-q" value="${esc(state.q)}" placeholder="搜索符号名称、YSDM 编码、分类或标签…"/>
          <div class="gw-symwb-pills">
            ${typeLabels.map(([k, lbl]) => `<button type="button" class="gw-symwb-pill${state.symbolType === k ? " is-active" : ""}" data-wb-type="${k}">${lbl}</button>`).join("")}
          </div>
        </div>
        <div class="gw-symwb-grid-wrap"><div class="gw-symwb-grid">${cardsHtml}</div></div>
        <footer class="gw-symwb-pager">
          <span>共 ${state.total} 个符号 · 第 ${state.page} / ${totalPages} 页</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="gw-symwb-btn" data-wb-act="prev-page"${state.page <= 1 ? " disabled" : ""}>上一页</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="next-page"${state.page >= totalPages ? " disabled" : ""}>下一页</button>
          </div>
        </footer>
      </main>
      <aside class="gw-symwb-right" id="gw-symwb-right">${rightHtml}</aside>
    `;

    const gridWrap = host.querySelector(".gw-symwb-grid-wrap");
    if (gridWrap && prevScroll > 0) gridWrap.scrollTop = prevScroll;

    const qInput = host.querySelector("#gw-symwb-q");
    if (qInput) {
      let timer = null;
      let composing = false;
      const runSearch = (immediate = false) => {
        clearTimeout(timer);
        const exec = () => {
          state.q = qInput.value;
          state.page = 1;
          loadSymbols({ partial: true });
        };
        if (immediate) exec();
        else timer = setTimeout(exec, 260);
      };
      qInput.addEventListener("compositionstart", () => {
        composing = true;
        clearTimeout(timer);
      });
      qInput.addEventListener("compositionend", () => {
        composing = false;
        runSearch(false);
      });
      qInput.addEventListener("input", (e) => {
        if (composing || e.isComposing) return;
        runSearch(false);
      });
      qInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !composing && !e.isComposing) {
          e.preventDefault();
          runSearch(true);
        }
      });
    }

    for (const s of state.items) {
      drawSymbolIR(host.querySelector(`canvas[data-sym-canvas="${CSS.escape(s.id)}"]`), s, false);
    }
    bindTargetLayerSelect(host);
    if (sel) {
      drawSymbolIR(host.querySelector("#gw-symwb-preview-lg"), sel, state.previewDark);
    }
  }

  function patchSymbolsResultsOnly(host) {
    const grid = host.querySelector(".gw-symwb-grid");
    const pager = host.querySelector(".gw-symwb-pager");
    const rightEl = host.querySelector("#gw-symwb-right");
    const cardsHtml = state.items.length
      ? state.items.map((s) => `
          <div class="gw-symwb-card${s.id === state.selectedId ? " is-selected" : ""}" data-wb-sym="${esc(s.id)}">
            ${s.missingFonts?.length ? `<span class="gw-symwb-font-tag" title="缺失字体：${esc(s.missingFonts.join("、"))}" data-gw-tip-desc="缺失字体：${esc(s.missingFonts.join("、"))}">缺:${esc(s.missingFonts[0])}${s.missingFonts.length > 1 ? `+${s.missingFonts.length - 1}` : ""}</span>` : ""}
            <button type="button" class="gw-symwb-fav${s.favorite ? " is-fav" : ""}" data-wb-fav="${esc(s.id)}" data-gw-tip-desc="${s.favorite ? "取消收藏" : "收藏符号"}" aria-label="收藏">${s.favorite ? "★" : "☆"}</button>
            <canvas data-sym-canvas="${esc(s.id)}" width="72" height="46"></canvas>
            <div class="gw-symwb-card-name">${esc(s.name)}</div>
            <div class="gw-symwb-card-code">${esc(s.code || s.category || s.symbol_type)}</div>
          </div>
        `).join("")
      : `<div style="grid-column:1/-1;width:100%;padding:56px 24px;text-align:center;color:var(--gw-subtext,#64748b);line-height:1.8;font-size:13px;">当前筛选条件下暂无符号，可切换上方类型或点击右上角「导入 .style」导入外部符号库。</div>`;
    if (grid) {
      grid.innerHTML = cardsHtml;
      for (const s of state.items) {
        drawSymbolIR(grid.querySelector(`canvas[data-sym-canvas="${CSS.escape(s.id)}"]`), s, false);
      }
    }
    const gridWrap = host.querySelector(".gw-symwb-grid-wrap");
    if (gridWrap) gridWrap.scrollTop = 0;
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (pager) {
      pager.innerHTML = `
        <span>共 ${state.total} 个符号 · 第 ${state.page} / ${totalPages} 页</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="gw-symwb-btn" data-wb-act="prev-page"${state.page <= 1 ? " disabled" : ""}>上一页</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="next-page"${state.page >= totalPages ? " disabled" : ""}>下一页</button>
        </div>
      `;
    }
    const sel = (state.items || []).find((x) => x.id === state.selectedId) || null;
    if (rightEl) {
      rightEl.innerHTML = buildRightPanelHtml(sel);
      bindTargetLayerSelect(host);
      if (sel) {
        drawSymbolIR(rightEl.querySelector("#gw-symwb-preview-lg"), sel, state.previewDark);
      }
    }
  }

  function buildRightPanelHtml(sel) {
    if (!sel) return `<div style="padding:24px;color:var(--gw-subtext,#64748b);">点击中间任意符号查看多层结构与预览。</div>`;
    return `
      <div class="gw-symwb-preview-box${state.previewDark ? " bg-dark" : ""}">
        <canvas id="gw-symwb-preview-lg" width="224" height="108"></canvas>
        <div style="display:flex;gap:6px;width:100%;justify-content:space-between;align-items:center;">
          <span style="font-size:11px;color:${state.previewDark ? "#cbd5e1" : "#475569"};">${esc(sel.symbol_type.toUpperCase())} · ${(sel.ir?.layers || []).length} 层${sel.ir?.engine === "slyr-qgis" ? (sel.ir?.fallback ? " · COM兼容" : " · SLYR") : ""}</span>
          <button type="button" class="gw-symwb-btn" style="padding:2px 8px;font-size:11px;" data-wb-act="toggle-preview-bg">${state.previewDark ? "切浅底" : "切深底"}</button>
        </div>
      </div>
      <dl class="gw-symwb-meta-table">
        <dt>符号名称</dt><dd>${esc(sel.name)}</dd>
        <dt>要素编码</dt><dd>${esc(sel.code || "—")}</dd>
        <dt>所属分类</dt><dd>${esc(sel.category || "未分类")}</dd>
        <dt>标签</dt><dd>${esc(sel.tags || "—")}</dd>
      </dl>
      ${sel.missingFonts?.length ? `
        <div class="gw-symwb-warn-box">
          <div>该符号引用了缺失字体：<strong>${esc(sel.missingFonts.join("、"))}</strong>，当前以占位图式预览。</div>
          <button type="button" class="gw-symwb-btn primary" data-wb-act="upload-font">立即导入 .ttf 字体</button>
        </div>
      ` : ""}
      <div>
        <div class="gw-symwb-sec-title">多层符号栈 (Symbol IR)</div>
        <div style="display:flex;flex-direction:column;gap:5px;">
          ${(sel.ir?.layers || []).map((l, i) => {
            const opPct = Math.round((l.opacity ?? 1) * 100);
            const swatchHtml = l.imageDataUrl
              ? `<span class="gw-symwb-swatch" style="background:repeating-conic-gradient(#e2e8f0 0% 25%,#ffffff 0% 50%) 50%/8px 8px;display:inline-flex;align-items:center;justify-content:center;overflow:hidden;"><img src="${esc(l.imageDataUrl)}" alt="" style="width:14px;height:14px;object-fit:contain;"/></span>`
              : `<span class="gw-symwb-swatch" style="background:${esc(l.color || l.outlineColor || "transparent")};opacity:${l.opacity ?? 1};"></span>`;
            const detailText = l.imageDataUrl
              ? `PNG ${l.sizePt ? `${l.sizePt}pt` : ""}${l.xSepPt ? ` · 间距 ${l.xSepPt}×${l.ySepPt}pt` : ""}${(l.xOffsetPt || l.yOffsetPt) ? ` · 偏移 ${l.xOffsetPt},${l.yOffsetPt}` : ""} · 不透明度 ${opPct}%`
              : l.kind === "hatch_fill"
                ? `角度 ${l.angle ?? 45}° · 间距 ${l.spacingPt || l.spacing || 8}pt · 线宽 ${l.widthPt ? `${l.widthPt}pt` : `${l.width}px`} · 不透明度 ${opPct}%`
                : l.kind === "marker_fill"
                  ? `点阵填充 · 间距 ${l.spacingXPt || l.spacingX || 10}×${l.spacingYPt || l.spacingY || 10}pt · ${(l.markers || []).length} 个子点符号`
                  : l.kind === "marker_line"
                    ? `点修饰线 · 间距 ${l.interval || 12}px · ${(l.markers || []).length} 个子点符号`
                    : l.kind === "hash_line"
                      ? `短线修饰 · 角度 ${l.angle ?? 90}° · 长度 ${l.length || 4}px · 间距 ${l.interval || 8}px`
                      : l.font
                        ? `字体 ${esc(l.font)}${(sel.missingFonts || []).includes(l.font) ? " (缺失)" : ""} · 码点 ${l.glyph || l.unicode || "-"} · ${l.sizePt ? `${l.sizePt}pt` : `${l.size || 14}px`}`
                        : l.kind === "simple_line" || l.width
                          ? `线宽 ${l.widthPt ? `${l.widthPt}pt (${l.width}px)` : `${l.width}px`}${l.dash?.length ? " · 虚线" : ""}${l.nullColor ? " · 无色(透明)" : ` · 不透明度 ${opPct}%`}`
                          : l.shape
                            ? `形状 ${esc(l.shape)} · ${l.size}px`
                            : `${l.nullColor ? "无色(透明)" : `${l.color ? `${esc(l.color)} · ` : ""}不透明度 ${opPct}%`}`;
            return `
            <div class="gw-symwb-layer-item">
              ${swatchHtml}
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;">#${i + 1} ${esc(l.kind)}</div>
                <div style="font-size:10.5px;color:var(--gw-subtext,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                  ${detailText}
                </div>
              </div>
            </div>
          `;
          }).join("")}
        </div>
      </div>
      ${(() => {
        const vecs = getVectorLayers();
        const target = resolveTargetLayer(sel.symbol_type);
        const kindCn = { polygon: "面", line: "线", point: "点" };
        const wantKind = sel.symbol_type === "fill" ? "polygon" : sel.symbol_type === "line" ? "line" : sel.symbol_type === "marker" ? "point" : "";
        const mismatch = Boolean(target && wantKind && target.kind && target.kind !== wantKind);
        const optsHtml = vecs.length
          ? vecs.map((l) => {
              const cnt = l.sourceCount ?? l.featureCount ?? l.count ?? l.features?.length ?? 0;
              return `<option value="${esc(l.id)}"${target && l.id === target.id ? " selected" : ""}>${esc(l.name)} (${kindCn[l.kind] || l.kind} · ${Number(cnt).toLocaleString()})</option>`;
            }).join("")
          : '<option value="">请先加载矢量图层</option>';
        return `
          <div style="margin-top:auto;display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--gw-border,#e2e8f0);">
            <label style="font-size:11px;color:var(--gw-subtext,#64748b);display:flex;flex-direction:column;gap:4px;">
              <span>应用目标图层</span>
              <select id="gw-symwb-target-layer" class="gw-symwb-input" style="height:28px;font-size:12px;padding:0 8px;">${optsHtml}</select>
            </label>
            ${mismatch ? `<div style="font-size:11px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:4px 8px;">当前符号为${kindCn[wantKind]}符号，请选择一个${kindCn[wantKind]}图层</div>` : ""}
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
              <button type="button" class="gw-symwb-btn" data-wb-act="edit-symbol" data-gw-tip-desc="可视化编辑当前符号的多层样式">编辑</button>
              <button type="button" class="gw-symwb-btn" data-wb-act="dup-symbol" data-gw-tip-desc="复制当前符号到自定义符号库">复制入库</button>
              <button type="button" class="gw-symwb-btn" style="color:#dc2626;" data-wb-act="delete-symbol" data-gw-tip-desc="从符号库删除当前符号">删除</button>
            </div>
            <button type="button" class="gw-symwb-btn primary" data-wb-act="apply-layer"${!vecs.length ? " disabled" : ""}>应用到目标图层</button>
          </div>
        `;
      })()}
    `;
  }

  function bindTargetLayerSelect(container) {
    const selEl = container?.querySelector("#gw-symwb-target-layer");
    if (!selEl) return;
    selEl.addEventListener("change", () => {
      state.targetLayerId = selEl.value || "";
      renderRightPanel();
    });
  }

  function renderRightPanel() {
    const rightEl = backdrop?.querySelector("#gw-symwb-right");
    if (!rightEl) return;
    const sel = (state.items || []).find((x) => x.id === state.selectedId) || null;
    rightEl.innerHTML = buildRightPanelHtml(sel);
    bindTargetLayerSelect(rightEl);
    if (sel) {
      drawSymbolIR(rightEl.querySelector("#gw-symwb-preview-lg"), sel, state.previewDark);
    }
  }

  function renderRulesView(host) {
    const totalPages = Math.max(1, Math.ceil(state.rulesTotal / 50));
    const activeSch = (state.schemes || []).find((s) => s.id === state.schemeId) || state.schemes[0] || null;
    const schemesHtml = state.schemes.map((s) => `
      <div style="display:flex;align-items:center;gap:2px;">
        <button type="button" class="gw-symwb-nav-item${s.id === state.schemeId ? " is-active" : ""}" data-wb-scheme="${esc(s.id)}" title="${esc(s.description || s.name)}">
          <span class="gw-symwb-nav-name" style="display:flex;align-items:center;gap:4px;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(s.name)}</span>
            ${s.is_default ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(14,165,233,0.16);color:#0284c7;flex-shrink:0;">默认</span>' : ""}
          </span>
          <span class="gw-symwb-nav-count">${s.rule_count || 0}</span>
        </button>
        ${s.source_type !== "builtin" ? `<button type="button" class="gw-symwb-btn" style="padding:2px 6px;font-size:11px;" data-wb-act="del-scheme" data-scheme-id="${esc(s.id)}" aria-label="删除方案">删</button>` : ""}
      </div>
    `).join("");

    const er = state.editingRule;
    const editorHtml = state.ruleEditorOpen && er ? `
      <div class="gw-symwb-rule-editor">
        <div class="gw-symwb-rule-editor-head">
          <strong style="font-size:12.5px;">${er.id ? "编辑映射规则" : "新增映射规则"}（方案：${esc(activeSch?.name || "")}）</strong>
          <div style="display:flex;gap:6px;">
            <button type="button" class="gw-symwb-btn primary" data-wb-act="save-rule">保存规则</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="cancel-rule-edit">取消</button>
          </div>
        </div>
        <div class="gw-symwb-rule-editor-grid">
          <label class="gw-symwb-field"><span>主编码 (YSDM/DLBM)</span><input id="gw-re-ysdm" class="gw-symwb-input" value="${esc(er.ysdm)}" placeholder="如 31090085 或 0101"/></label>
          <label class="gw-symwb-field"><span>MDIGS 编码</span><input id="gw-re-mdigs" class="gw-symwb-input" value="${esc(er.mdigs_code)}" placeholder="可选"/></label>
          <label class="gw-symwb-field"><span>GTDM 国土代码</span><input id="gw-re-gtdm" class="gw-symwb-input" value="${esc(er.gtdm)}" placeholder="可选"/></label>
          <label class="gw-symwb-field"><span>地物名称</span><input id="gw-re-fname" class="gw-symwb-input" value="${esc(er.feature_name)}" placeholder="如 水田 / 廊房面"/></label>
          <label class="gw-symwb-field"><span>分类名称</span><input id="gw-re-cat" class="gw-symwb-input" value="${esc(er.category_name)}" placeholder="如 耕地 / 居民地"/></label>
          <label class="gw-symwb-field"><span>要素类 / 图层名 (FC)</span><input id="gw-re-fc" class="gw-symwb-input" value="${esc(er.fc_code)}" placeholder="如 DLTB / HYDL"/></label>
          <label class="gw-symwb-field"><span>几何类型</span><select id="gw-re-geom" class="gw-symwb-input">
            <option value="polygon"${er.geom_type === "polygon" ? " selected" : ""}>面 (polygon)</option>
            <option value="line"${er.geom_type === "line" ? " selected" : ""}>线 (line)</option>
            <option value="point"${er.geom_type === "point" ? " selected" : ""}>点 (point)</option>
          </select></label>
          <label class="gw-symwb-field"><span>兜底配色 / 备注</span>
            <div style="display:flex;gap:6px;align-items:center;">
              <span class="gw-symwb-color-pill" title="选择兜底配色"><input id="gw-re-color" type="color" value="${esc(er.fallback_color || "#4f9ed9")}"/></span>
              <input id="gw-re-note" class="gw-symwb-input" style="flex:1;" value="${esc(er.note)}" placeholder="备注"/>
            </div>
          </label>
        </div>
        <div class="gw-symwb-sym-picker">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:nowrap;">
            <input type="hidden" id="gw-re-sym-id" value="${esc(er.symbol_id || "")}"/>
            <span style="font-size:12px;font-weight:600;white-space:nowrap;">绑定基础符号库：</span>
            <span id="gw-re-sym-picked" style="font-size:12px;color:#0284c7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${er.symbol_id ? `已绑定：${esc(er.symbol_name || er.symbol_id)}` : "未绑定基础符号（将使用兜底配色）"}</span>
            <button type="button" class="gw-symwb-btn" style="height:26px;padding:0 9px;font-size:11px;white-space:nowrap;" data-wb-act="clear-rule-sym">清除绑定</button>
            <input id="gw-re-sym-q" class="gw-symwb-input" style="height:28px;width:220px;margin-left:auto;flex-shrink:0;" value="${esc(state.ruleSymQuery)}" placeholder="搜索基础符号库名称或编码…"/>
          </div>
          <div id="gw-re-sym-list" class="gw-symwb-sym-chip-list">
            ${(state.ruleSymResults || []).map((s) => `
              <button type="button" class="gw-symwb-sym-chip${er.symbol_id === s.id ? " is-picked" : ""}" data-wb-act="pick-rule-sym" data-sym-id="${esc(s.id)}" data-sym-name="${esc(s.name)}">
                <canvas data-resym-cv="${esc(s.id)}" width="24" height="18" style="width:24px;height:18px;display:block;"></canvas>
                <span>${esc(s.name)}</span>
              </button>
            `).join("") || '<span style="font-size:11px;color:var(--gw-subtext,#64748b);">输入关键字检索基础符号库中的 677 个 SLYR 符号</span>'}
          </div>
        </div>
      </div>
    ` : "";

    host.innerHTML = `
      <aside class="gw-symwb-left">
        <div>
          <div class="gw-symwb-sec-title">配图规则方案 (${state.schemes.length})</div>
          <div class="gw-symwb-nav-list">${schemesHtml}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid var(--gw-border,#e2e8f0);">
          <button type="button" class="gw-symwb-btn primary" data-wb-act="toggle-new-scheme">+ 新建规则方案</button>
          ${activeSch && !activeSch.is_default ? '<button type="button" class="gw-symwb-btn" data-wb-act="set-default-scheme">设为默认方案</button>' : ""}
          ${state.newSchemeOpen ? `
            <div class="gw-symwb-scheme-create">
              <input id="gw-new-scheme-name" class="gw-symwb-input" placeholder="新方案名称（如 泰兴地籍方案）"/>
              <input id="gw-new-scheme-desc" class="gw-symwb-input" style="height:28px;font-size:11.5px;" placeholder="用途说明（可选）"/>
              <div style="display:flex;gap:6px;">
                <button type="button" class="gw-symwb-btn primary" style="flex:1;height:28px;font-size:11.5px;" data-wb-act="create-scheme">确认创建</button>
                <button type="button" class="gw-symwb-btn" style="height:28px;font-size:11.5px;" data-wb-act="toggle-new-scheme">取消</button>
              </div>
            </div>
          ` : ""}
        </div>
        ${activeSch?.description ? `<div style="margin-top:auto;font-size:11px;line-height:1.5;color:var(--gw-subtext,#64748b);padding:8px;border-radius:6px;background:var(--gw-surface-2,#f8fafc);">${esc(activeSch.description)}</div>` : ""}
      </aside>
      <main class="gw-symwb-center" style="border-right:none;">
        <div class="gw-symwb-toolbar" style="flex-wrap:nowrap;gap:6px;">
          <input type="text" class="gw-symwb-search" id="gw-symwb-rules-q" value="${esc(state.rulesQ)}" placeholder="过滤编码、地物名称、要素类…"/>
          <button type="button" class="gw-symwb-btn" data-wb-act="open-add-rule" style="white-space:nowrap;">+ 新增规则</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="import-rules" style="white-space:nowrap;" data-gw-tip-desc="导入 Excel (.xlsx) / XML (.xml) / CSV 映射规则表到当前方案">导入 Excel/XML</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="export-rules-xml" style="white-space:nowrap;">导出 XML</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="export-rules-csv" style="white-space:nowrap;">导出 CSV</button>
          <button type="button" class="gw-symwb-btn primary" data-wb-act="goto-automap" style="white-space:nowrap;">一键自动配图</button>
        </div>
        ${editorHtml}
        <div class="gw-symwb-table-wrap">
          <table class="gw-symwb-table">
            <thead>
              <tr><th>主编码</th><th>MDIGS / GTDM</th><th>地物名称</th><th>几何</th><th>要素类</th><th>绑定符号 / 配色</th><th style="width:92px;">操作</th></tr>
            </thead>
            <tbody>
              ${state.rules.length ? state.rules.map((r) => `
                <tr>
                  <td><code>${esc(r.ysdm || "—")}</code></td>
                  <td><code style="font-size:11px;">${esc([r.mdigs_code, r.gtdm].filter(Boolean).join(" / ") || "—")}</code></td>
                  <td><strong>${esc(r.feature_name || "—")}</strong>${r.category_name ? `<div style="font-size:11px;color:var(--gw-subtext,#64748b);">${esc(r.category_name)}</div>` : ""}</td>
                  <td>${esc(r.geom_type)}</td>
                  <td><code>${esc(r.fc_code || "—")}</code></td>
                  <td>
                    <div style="display:inline-flex;align-items:center;gap:6px;">
                      ${r.symbol_ir ? `<canvas data-rule-cv="${esc(r.id)}" width="26" height="18" style="width:26px;height:18px;display:block;flex-shrink:0;"></canvas>` : (r.fallback_color ? `<span style="width:16px;height:16px;border-radius:4px;border:1px solid rgba(15,23,42,0.18);background:${esc(r.fallback_color)};display:inline-block;flex-shrink:0;"></span>` : "")}
                      ${r.symbol_name ? `<span class="gw-symwb-status-ok">${esc(r.symbol_name)}</span>` : (r.fallback_color ? `<span style="font-size:12px;color:var(--gw-text,#334155);">国标配色 ${esc(r.fallback_color)}</span>` : '<span style="color:#94a3b8;">待配置</span>')}
                    </div>
                  </td>
                  <td style="white-space:nowrap;">
                    <button type="button" class="gw-symwb-btn" style="padding:2px 7px;font-size:11px;" data-wb-act="edit-rule" data-rule-id="${esc(r.id)}">编辑</button>
                    <button type="button" class="gw-symwb-btn" style="padding:2px 7px;font-size:11px;" data-wb-act="del-rule" data-rule-id="${esc(r.id)}">删</button>
                  </td>
                </tr>
              `).join("") : '<tr><td colspan="7" style="text-align:center;padding:36px;color:var(--gw-subtext,#64748b);">当前方案暂无映射规则，可点击上方「+ 新增规则」手动配置，或点击「导入 Excel/XML」批量导入。</td></tr>'}
            </tbody>
          </table>
        </div>
        <footer class="gw-symwb-pager">
          <span>第 ${state.rulesPage} / ${totalPages} 页 · 共 ${state.rulesTotal} 条 · 当前方案：${esc(activeSch?.name || "默认")}</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="gw-symwb-btn" data-wb-act="rules-prev"${state.rulesPage <= 1 ? " disabled" : ""}>上一页</button>
            <button type="button" class="gw-symwb-btn" data-wb-act="rules-next"${state.rulesPage >= totalPages ? " disabled" : ""}>下一页</button>
          </div>
        </footer>
      </main>
    `;

    // Draw real SLYR thumbnails in rules table & rule editor picker
    for (const r of state.rules) {
      if (r.symbol_ir) {
        const cv = host.querySelector(`canvas[data-rule-cv="${CSS.escape(r.id)}"]`);
        if (cv) drawSymbolIR(cv, { symbol_type: r.symbol_type || "fill", ir: r.symbol_ir, missingFonts: [] }, false);
      }
    }
    if (state.ruleEditorOpen) {
      for (const s of state.ruleSymResults || []) {
        const cv = host.querySelector(`canvas[data-resym-cv="${CSS.escape(s.id)}"]`);
        if (cv) drawSymbolIR(cv, s, false);
      }
      const symQ = host.querySelector("#gw-re-sym-q");
      if (symQ) {
        let t2 = null;
        let symComposing = false;
        const runSymSearch = () => {
          clearTimeout(t2);
          t2 = setTimeout(async () => {
            state.ruleSymQuery = symQ.value;
            await searchRuleSymbols(symQ.value);
            const listEl = host.querySelector("#gw-re-sym-list");
            if (listEl) {
              listEl.innerHTML = (state.ruleSymResults || []).map((s) => `
                <button type="button" class="gw-symwb-sym-chip${state.editingRule?.symbol_id === s.id ? " is-picked" : ""}" data-wb-act="pick-rule-sym" data-sym-id="${esc(s.id)}" data-sym-name="${esc(s.name)}">
                  <canvas data-resym-cv="${esc(s.id)}" width="24" height="18" style="width:24px;height:18px;display:block;"></canvas>
                  <span>${esc(s.name)}</span>
                </button>
              `).join("") || '<span style="font-size:11px;color:var(--gw-subtext,#64748b);">未找到匹配符号</span>';
              for (const s of state.ruleSymResults || []) {
                const cv = listEl.querySelector(`canvas[data-resym-cv="${CSS.escape(s.id)}"]`);
                if (cv) drawSymbolIR(cv, s, false);
              }
            }
          }, 260);
        };
        symQ.addEventListener("compositionstart", () => { symComposing = true; clearTimeout(t2); });
        symQ.addEventListener("compositionend", () => { symComposing = false; runSymSearch(); });
        symQ.addEventListener("input", (e) => {
          if (symComposing || e.isComposing) return;
          runSymSearch();
        });
      }
    }

    const rq = host.querySelector("#gw-symwb-rules-q");
    if (rq) {
      let timer = null;
      let rulesComposing = false;
      const runRulesSearch = (immediate = false) => {
        clearTimeout(timer);
        const exec = () => {
          state.rulesQ = rq.value;
          state.rulesPage = 1;
          loadRules({ partial: true });
        };
        if (immediate) exec();
        else timer = setTimeout(exec, 260);
      };
      rq.addEventListener("compositionstart", () => {
        rulesComposing = true;
        clearTimeout(timer);
      });
      rq.addEventListener("compositionend", () => {
        rulesComposing = false;
        runRulesSearch(false);
      });
      rq.addEventListener("input", (e) => {
        if (rulesComposing || e.isComposing) return;
        runRulesSearch(false);
      });
      rq.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !rulesComposing && !e.isComposing) {
          e.preventDefault();
          runRulesSearch(true);
        }
      });
    }
  }

  function patchRulesResultsOnly(host) {
    const tbody = host.querySelector(".gw-symwb-table tbody");
    const pager = host.querySelector(".gw-symwb-pager");
    const totalPages = Math.max(1, Math.ceil(state.rulesTotal / 50));
    const activeSch = (state.schemes || []).find((s) => s.id === state.schemeId) || state.schemes[0] || null;
    if (tbody) {
      tbody.innerHTML = state.rules.length ? state.rules.map((r) => `
        <tr>
          <td><code>${esc(r.ysdm || "—")}</code></td>
          <td><code style="font-size:11px;">${esc([r.mdigs_code, r.gtdm].filter(Boolean).join(" / ") || "—")}</code></td>
          <td><strong>${esc(r.feature_name || "—")}</strong>${r.category_name ? `<div style="font-size:11px;color:var(--gw-subtext,#64748b);">${esc(r.category_name)}</div>` : ""}</td>
          <td>${esc(r.geom_type)}</td>
          <td><code>${esc(r.fc_code || "—")}</code></td>
          <td>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              ${r.symbol_ir ? `<canvas data-rule-cv="${esc(r.id)}" width="26" height="18" style="width:26px;height:18px;display:block;flex-shrink:0;"></canvas>` : (r.fallback_color ? `<span style="width:16px;height:16px;border-radius:4px;border:1px solid rgba(15,23,42,0.18);background:${esc(r.fallback_color)};display:inline-block;flex-shrink:0;"></span>` : "")}
              ${r.symbol_name ? `<span class="gw-symwb-status-ok">${esc(r.symbol_name)}</span>` : (r.fallback_color ? `<span style="font-size:12px;color:var(--gw-text,#334155);">国标配色 ${esc(r.fallback_color)}</span>` : '<span style="color:#94a3b8;">待配置</span>')}
            </div>
          </td>
          <td style="white-space:nowrap;">
            <button type="button" class="gw-symwb-btn" style="padding:2px 7px;font-size:11px;" data-wb-act="edit-rule" data-rule-id="${esc(r.id)}">编辑</button>
            <button type="button" class="gw-symwb-btn" style="padding:2px 7px;font-size:11px;" data-wb-act="del-rule" data-rule-id="${esc(r.id)}">删</button>
          </td>
        </tr>
      `).join("") : '<tr><td colspan="7" style="text-align:center;padding:36px;color:var(--gw-subtext,#64748b);">当前筛选条件下暂无匹配规则。</td></tr>';
      for (const r of state.rules) {
        if (r.symbol_ir) {
          const cv = tbody.querySelector(`canvas[data-rule-cv="${CSS.escape(r.id)}"]`);
          if (cv) drawSymbolIR(cv, { symbol_type: r.symbol_type || "fill", ir: r.symbol_ir, missingFonts: [] }, false);
        }
      }
    }
    if (pager) {
      pager.innerHTML = `
        <span>第 ${state.rulesPage} / ${totalPages} 页 · 共 ${state.rulesTotal} 条 · 当前方案：${esc(activeSch?.name || "默认")}</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="gw-symwb-btn" data-wb-act="rules-prev"${state.rulesPage <= 1 ? " disabled" : ""}>上一页</button>
          <button type="button" class="gw-symwb-btn" data-wb-act="rules-next"${state.rulesPage >= totalPages ? " disabled" : ""}>下一页</button>
        </div>
      `;
    }
  }

  const AUTO_CODE_FIELDS = ["dlbm", "dlmc", "ysdm", "mdigs", "mdigs_code", "gtdm", "symbol_code", "bm", "dm", "code", "fc", "fc_code", "class", "mc", "name"];

  function pickBestCodeField(fieldNames) {
    if (!Array.isArray(fieldNames) || !fieldNames.length) return "";
    const lowMap = new Map(fieldNames.map((f) => [String(f).toLowerCase(), f]));
    for (const cand of AUTO_CODE_FIELDS) {
      if (lowMap.has(cand)) return lowMap.get(cand);
    }
    for (const f of fieldNames) {
      if (/ysdm|mdigs|gtdm|dlbm|symbol_?code|fc_?code/i.test(String(f))) return f;
    }
    return "";
  }

  function extractDistinctCodesFromGeoJson(layer, fieldName, limit = 64) {
    if (!fieldName || !Array.isArray(layer?.features)) return { codes: [], partial: false };
    const seen = new Set();
    const codes = [];
    let partial = false;
    const maxScan = Math.min(layer.features.length, 5000);
    for (let i = 0; i < maxScan; i++) {
      const p = layer.features[i]?.properties;
      if (!p || !Object.prototype.hasOwnProperty.call(p, fieldName)) continue;
      const raw = p[fieldName];
      const v = raw == null ? "" : String(raw).trim();
      if (!v || v.length > 128 || seen.has(v)) continue;
      seen.add(v);
      if (codes.length < limit) codes.push(v);
      else partial = true;
    }
    if (layer.features.length > maxScan) partial = true;
    return { codes, partial };
  }

  async function scanSingleLayerEntry(layer, overrideField) {
    const isNative = Boolean(layer.nativeMvt && window.GWSymbology?.nativeAvailable?.(layer));
    const featureCount = Number(layer.sourceCount || layer.featureCount || layer.count || layer.features?.length || 0);
    let availableFields = [];
    let selectedField = "";
    let codes = [];
    let partial = false;
    let error = "";
    try {
      if (isNative) {
        if (featureCount <= 0) {
          availableFields = Array.isArray(layer.nativeStyleFields) ? layer.nativeStyleFields : [];
        } else {
          availableFields = await window.GWSymbology.nativeFields(layer);
        }
      } else {
        availableFields = window.GWSymbology?.fields
          ? window.GWSymbology.fields(layer)
          : Object.keys(layer.features?.[0]?.properties || {});
      }
      if (overrideField !== undefined) {
        selectedField = overrideField && availableFields.includes(overrideField) ? overrideField : "";
      } else {
        selectedField = pickBestCodeField(availableFields);
      }
      if (selectedField) {
        if (isNative && featureCount > 0) {
          const sample = await window.GWSymbology.nativeValues(layer, selectedField);
          codes = (sample?.items || []).map((x) => String(x.value || "").trim()).filter(Boolean);
          partial = Boolean(sample?.partial);
        } else if (!isNative) {
          const ex = extractDistinctCodesFromGeoJson(layer, selectedField, 64);
          codes = ex.codes;
          partial = ex.partial;
        }
      }
    } catch (err) {
      error = String(err?.message || err || "字段读取失败");
    }
    return {
      layerId: layer.id,
      layerName: layer.name || layer.id,
      geomKind: layer.kind || "",
      isNative,
      featureCount,
      availableFields,
      selectedField,
      codes,
      partial,
      checked: featureCount > 0,
      error,
    };
  }

  async function runAutoMatchRequest() {
    const payload = state.automapLayers.map((x) => ({
      layerId: x.layerId,
      layerName: x.layerName,
      geomKind: x.geomKind,
      fieldName: x.selectedField,
      codes: x.codes,
      partial: Boolean(x.partial),
    }));
    if (!state.schemes.length) await loadSchemes();
    const res = await apiPost("/api/symbols/auto-match", {
      libraryId: state.libraryId || "",
      schemeId: state.schemeId || "",
      layers: payload,
    });
    if (res && res.ok) {
      state.automapResult = res;
      const planMap = new Map((res.plans || []).map((pl) => [pl.layerId, pl]));
      for (const entry of state.automapLayers) {
        const pl = planMap.get(entry.layerId);
        if (pl && pl.mode === "unmatched") entry.checked = false;
      }
    } else {
      window.GeoWorkspace?.toast?.(res?.error || "自动配图匹配失败", true);
    }
  }

  async function loadAutoMap(preserveChoices = false) {
    const vecs = getVectorLayers().filter((l) => ["point", "line", "polygon"].includes(l.kind));
    state.automapLoading = true;
    renderBody();
    try {
      const prevMap = new Map((state.automapLayers || []).map((x) => [x.layerId, x]));
      const entries = [];
      for (const layer of vecs) {
        const prev = preserveChoices ? prevMap.get(layer.id) : null;
        const entry = await scanSingleLayerEntry(layer, prev ? prev.selectedField : undefined);
        if (prev) entry.checked = prev.checked;
        entries.push(entry);
      }
      state.automapLayers = entries;
      if (entries.length) {
        await runAutoMatchRequest();
      } else {
        state.automapResult = { ok: true, layerCount: 0, matchedLayerCount: 0, matchedCodeCount: 0, missingFonts: [], plans: [] };
      }
    } finally {
      state.automapLoading = false;
      renderBody();
    }
  }

  async function applyAutoSymbology() {
    if (state.automapApplying) return;
    const st = window.GeoWorkspace?.state;
    const plans = state.automapResult?.plans || [];
    const planMap = new Map(plans.map((pl) => [pl.layerId, pl]));
    const selectedEntries = state.automapLayers.filter((e) => e.checked && planMap.get(e.layerId)?.matches?.length > 0);
    if (!selectedEntries.length) {
      window.GeoWorkspace?.toast?.("请至少勾选一个已命中符号的图层", true);
      return;
    }
    state.automapApplying = true;
    renderBody();
    let appliedSingle = 0;
    let appliedCat = 0;
    let failed = 0;
    try {
      for (const entry of selectedEntries) {
        const layer = (st?.layers || []).find((l) => l.id === entry.layerId);
        const geo = layer && st?.geo?.get?.(layer.id);
        const plan = planMap.get(entry.layerId);
        if (!layer || !geo || !plan || !plan.matches?.length) continue;
        try {
          if (plan.mode === "single" || !plan.fieldName) {
            if (layer.nativeMvt && layer.nativeRegistration?.styleField && window.GWSymbology?.enableNativeStyle) {
              await window.GWSymbology.enableNativeStyle(layer, geo, null);
            }
            const m = plan.matches[0];
            applySingleSymbolIRToLayer(layer, {
              id: m.symbolId,
              name: m.symbolName,
              symbol_type: m.symbolType,
              ir: m.ir,
            });
            appliedSingle++;
          } else {
            const cap = 64;
            const sliced = plan.matches.slice(0, cap);
            const items = sliced.map((m) => ({
              value: String(m.code),
              color: m.paint?.color || "#4f9ed9",
              label: m.symbolName || m.rule?.feature_name || "",
            }));
            const catSyms = {};
            sliced.forEach((m) => {
              if (m.ir?.layers?.length) catSyms[String(m.code)] = m.ir;
            });
            const firstPaint = plan.matches[0]?.paint || {};
            const baseOpacity = layer.kind === "polygon" ? 0.92 : 1;
            const baseWeight = Number(firstPaint.weight || (layer.kind === "line" ? 2 : 0.6));
            const baseRadius = Number(firstPaint.radius || 5.5);
            delete layer.decoration;
            delete layer.advanced;
            delete layer.symbolIR;
            delete layer.symbolId;
            layer.categorizedSymbols = Object.keys(catSyms).length ? catSyms : undefined;
            layer.symbolName = `自动配图 (${plan.fieldName} · ${items.length}类)`;
            if (window.GWSymbology?.setSingle) {
              window.GWSymbology.setSingle(layer, {
                color: items[0].color,
                opacity: baseOpacity,
                symbolFillOpacity: 1,
                symbolStrokeOpacity: 0.95,
                weight: baseWeight,
                radius: baseRadius,
              });
            }
            const catCfg = { field: plan.fieldName, items, fallback: "#94a3b8" };
            if (layer.nativeMvt && window.GWSymbology?.enableNativeStyle) {
              await window.GWSymbology.enableNativeStyle(layer, geo, catCfg);
            } else if (window.GWSymbology?.setCategorized) {
              window.GWSymbology.setCategorized(layer, catCfg);
              window.GWSymbology.apply(layer, geo);
            }
            window.GWDecor07?.apply?.(layer, geo);
            appliedCat++;
          }
        } catch (err) {
          failed++;
          window.GWDiagnostics?.emit?.("web.symbology", "WARN", "AUTO_MAP_LAYER_FAIL", `${entry.layerName}: ${err?.message || err}`);
        }
      }
      window.GWProject?.noteEdit?.();
      window.GeoWorkspace?.refresh?.();
      const totalApplied = appliedSingle + appliedCat;
      if (totalApplied > 0) {
        const detail = [
          appliedSingle ? `${appliedSingle} 个单符号 SLYR` : "",
          appliedCat ? `${appliedCat} 个分类配图` : "",
          failed ? `${failed} 个跳过` : "",
        ].filter(Boolean).join("，");
        window.GeoWorkspace?.toast?.(`一键自动配图完成：已应用 ${totalApplied} 个图层（${detail}）`);
        close();
      } else {
        window.GeoWorkspace?.toast?.("未能应用任何图层配图，请检查图层状态", true);
      }
    } finally {
      state.automapApplying = false;
      if (state.open && state.tab === "automap") renderBody();
    }
  }

  function renderAutoMapView(host) {
    const kindCn = { point: "点", line: "线", polygon: "面" };
    const res = state.automapResult || { layerCount: 0, matchedLayerCount: 0, matchedCodeCount: 0, missingFonts: [], plans: [] };
    const planMap = new Map((res.plans || []).map((pl) => [pl.layerId, pl]));
    const checkedCount = state.automapLayers.filter((e) => e.checked && planMap.get(e.layerId)?.matches?.length > 0).length;

    const rowsHtml = state.automapLoading
      ? '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--gw-subtext,#64748b);">正在扫描当前地图矢量图层并匹配国标 YSDM / MDIGS / GTDM 规则库…</td></tr>'
      : !state.automapLayers.length
        ? '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--gw-subtext,#64748b);">当前地图暂无点/线/面矢量图层，请先加载 SHP / GeoJSON / GDB / GPKG 数据后再执行一键自动配图。</td></tr>'
        : state.automapLayers.map((entry) => {
            const plan = planMap.get(entry.layerId);
            const matches = plan?.matches || [];
            const mode = plan?.mode || "unmatched";
            const modeBadge = mode === "single"
              ? '<span class="gw-symwb-status-ok">单符号 SLYR</span>'
              : mode === "categorized"
                ? `<span class="gw-symwb-status-ok">分类配图 · ${matches.length} 类</span>`
                : '<span class="gw-symwb-status-miss">未命中</span>';
            const fieldOpts = [
              `<option value=""${!entry.selectedField ? " selected" : ""}>(仅按图层名匹配)</option>`,
              ...entry.availableFields.map((f) => `<option value="${esc(f)}"${entry.selectedField === f ? " selected" : ""}>${esc(f)}</option>`),
            ].join("");
            const previewChips = matches.length
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                  ${matches.slice(0, 6).map((m, idx) => `
                    <div style="display:inline-flex;align-items:center;gap:5px;padding:2px 7px 2px 4px;border:1px solid var(--gw-border,#e2e8f0);border-radius:6px;background:var(--gw-surface,#fff);font-size:11px;" title="编码 ${esc(m.code)} → ${esc(m.symbolName)}（匹配方式：${esc(m.matchedBy)}）">
                      <canvas data-automap-cv="${esc(entry.layerId)}:${idx}" width="28" height="20" style="width:28px;height:20px;display:block;flex-shrink:0;"></canvas>
                      <span style="max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gw-text,#0f172a);">${esc(m.symbolName)}</span>
                      <code style="font-size:10px;color:var(--gw-subtext,#64748b);">${esc(m.code)}</code>
                    </div>
                  `).join("")}
                  ${matches.length > 6 ? `<span style="font-size:11px;color:var(--gw-subtext,#64748b);">+${matches.length - 6} 项</span>` : ""}
                  ${plan?.unmatchedCodes?.length ? `<span style="font-size:11px;color:#b45309;">未命中 ${plan.unmatchedCodes.length} 项</span>` : ""}
                </div>`
              : `<span style="font-size:11px;color:var(--gw-subtext,#94a3b8);">${esc(entry.error || "未在内置规则表中找到匹配项，可切换编码字段重试")}</span>`;

            return `
              <tr>
                <td style="width:36px;text-align:center;">
                  <input type="checkbox" data-automap-check="${esc(entry.layerId)}"${entry.checked && matches.length ? " checked" : ""}${!matches.length ? " disabled" : ""}/>
                </td>
                <td style="min-width:170px;">
                  <div style="font-weight:600;color:var(--gw-text,#0f172a);">${esc(entry.layerName)}</div>
                  <div style="font-size:11px;color:var(--gw-subtext,#64748b);margin-top:2px;">
                    ${kindCn[entry.geomKind] || entry.geomKind}图层 · ${entry.featureCount} 要素${entry.isNative ? " · 原生MVT(≤12类)" : ""}
                  </div>
                </td>
                <td style="min-width:155px;">
                  <select class="gw-symwb-input" style="height:28px;font-size:12px;padding:0 8px;width:100%;" data-automap-field="${esc(entry.layerId)}">${fieldOpts}</select>
                </td>
                <td style="white-space:nowrap;">${modeBadge}</td>
                <td>${previewChips}</td>
              </tr>
            `;
          }).join("");

    host.innerHTML = `
      <div class="gw-symwb-full">
        <div class="gw-symwb-toolbar" style="flex-wrap:nowrap;gap:10px;">
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
            <strong style="font-size:13px;white-space:nowrap;">一键自动配图</strong>
            <span style="font-size:12px;color:var(--gw-subtext,#475569);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              已扫描 ${state.automapLayers.length} 个矢量图层 · 命中 ${res.matchedLayerCount || 0} 个图层（${res.matchedCodeCount || 0} 项）
              ${res.missingFonts?.length ? ` · <span style="color:#b45309;">缺 ${res.missingFonts.length} 个字体</span>` : ""}
            </span>
          </div>
          <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-shrink:0;">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--gw-subtext,#475569);white-space:nowrap;">
              <span>配图方案</span>
              <select id="gw-automap-scheme" class="gw-symwb-input" style="height:30px;font-size:12px;padding:0 8px;min-width:220px;">
                ${state.schemes.map((s) => `<option value="${esc(s.id)}"${s.id === state.schemeId ? " selected" : ""}>${esc(s.name)} (${s.rule_count || 0})</option>`).join("")}
              </select>
            </label>
            <button type="button" class="gw-symwb-btn" data-wb-act="automap-rescan"${state.automapLoading ? " disabled" : ""}>重新扫描</button>
            <button type="button" class="gw-symwb-btn primary" data-wb-act="automap-apply"${state.automapApplying || !checkedCount ? " disabled" : ""}>${state.automapApplying ? "正在应用配图…" : `应用配图到地图 (${checkedCount})`}</button>
          </div>
        </div>
        <div class="gw-symwb-table-wrap">
          <table class="gw-symwb-table">
            <thead>
              <tr><th style="width:36px;text-align:center;">选</th><th>地图图层</th><th>识别编码字段</th><th>配图方式</th><th>命中符号预览（SLYR 矢量缩略图）</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;

    // Draw real SLYR symbol thumbnails
    for (const entry of state.automapLayers) {
      const plan = planMap.get(entry.layerId);
      const matches = (plan?.matches || []).slice(0, 6);
      matches.forEach((m, idx) => {
        const cv = host.querySelector(`canvas[data-automap-cv="${CSS.escape(entry.layerId)}:${idx}"]`);
        if (cv) {
          drawSymbolIR(cv, { symbol_type: m.symbolType, ir: m.ir, missingFonts: m.missingFonts }, false);
        }
      });
    }

    // Bind per-layer checkbox and field dropdown overrides
    host.querySelectorAll("[data-automap-check]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const lid = cb.dataset.automapCheck;
        const entry = (state.automapLayers || []).find((x) => x.layerId === lid);
        if (entry) entry.checked = cb.checked;
        const btn = host.querySelector('[data-wb-act="automap-apply"]');
        const cnt = state.automapLayers.filter((e) => e.checked && planMap.get(e.layerId)?.matches?.length > 0).length;
        if (btn) {
          btn.disabled = state.automapApplying || !cnt;
          btn.textContent = `应用配图到地图 (${cnt})`;
        }
      });
    });

    const schSel = host.querySelector("#gw-automap-scheme");
    if (schSel) {
      schSel.addEventListener("change", async () => {
        state.schemeId = schSel.value || "";
        for (const e of state.automapLayers) e.checked = true;
        await runAutoMatchRequest();
        renderBody();
      });
    }

    host.querySelectorAll("[data-automap-field]").forEach((selEl) => {
      selEl.addEventListener("change", async () => {
        const lid = selEl.dataset.automapField;
        const nextField = selEl.value;
        const st = window.GeoWorkspace?.state;
        const layer = (st?.layers || []).find((l) => l.id === lid);
        const idx = state.automapLayers.findIndex((x) => x.layerId === lid);
        if (!layer || idx < 0) return;
        const updated = await scanSingleLayerEntry(layer, nextField);
        updated.checked = true;
        state.automapLayers[idx] = updated;
        await runAutoMatchRequest();
        renderBody();
      });
    });
  }

  function renderFontsView(host) {
    const installed = state.fonts || [];
    const fmtSize = (b) => b >= 1048576 ? (b / 1048576).toFixed(2) + " MB" : Math.max(1, Math.round((b || 0) / 1024)) + " KB";
    host.innerHTML = `
      <div class="gw-symwb-full">
        <div class="gw-symwb-toolbar">
          <strong style="font-size:13px;">字体插件库与热插拔管理</strong>
          <span style="font-size:12px;color:var(--gw-subtext,#475569);">软件启动自动安装 <code>assets/fonts/</code> 内置字体与已上传字体，支持像插件一样实时启用/停用或卸载</span>
          <button type="button" class="gw-symwb-btn primary" style="margin-left:auto;" data-wb-act="upload-font">安装字体插件 (.ttf / .otf)</button>
        </div>
        <div class="gw-symwb-table-wrap">
          <div style="padding:10px 14px 4px;font-size:12px;font-weight:700;color:var(--gw-text,#0f172a);">已安装字体插件（${installed.length}）</div>
          <table class="gw-symwb-table">
            <thead>
              <tr><th>字体名称</th><th>文件名</th><th>来源</th><th>体积</th><th>引用符号</th><th>状态</th><th>插件操作</th></tr>
            </thead>
            <tbody>
              ${installed.length ? installed.map((f) => `
                <tr>
                  <td><strong>${esc(f.font_name)}</strong></td>
                  <td><code>${esc(f.file_name)}</code></td>
                  <td>${f.source === "builtin" ? "内置自动安装" : "用户安装"}</td>
                  <td>${fmtSize(f.size_bytes)}</td>
                  <td>${f.refCount || 0}</td>
                  <td>${f.enabled !== false ? '<span class="gw-symwb-status-ok">已启用</span>' : '<span class="gw-symwb-status-miss">已停用</span>'}</td>
                  <td style="display:flex;gap:6px;">
                    <button type="button" class="gw-symwb-btn" data-wb-act="toggle-font" data-font-id="${esc(f.id)}" data-next-enabled="${f.enabled !== false ? "0" : "1"}">${f.enabled !== false ? "停用" : "启用"}</button>
                    ${f.source !== "builtin" ? `<button type="button" class="gw-symwb-btn" data-wb-act="del-font" data-font-id="${esc(f.id)}">卸载</button>` : ""}
                  </td>
                </tr>
              `).join("") : '<tr><td colspan="7" style="text-align:center;padding:18px;color:var(--gw-subtext,#64748b);">暂未安装外置字体插件。将 <code>SDCSYMBOLS.ttf</code> 放入软件 <code>assets/fonts/</code> 目录即可随启动自动安装，或点击右上角按钮在线安装。</td></tr>'}
            </tbody>
          </table>
          <div style="padding:14px 14px 4px;font-size:12px;font-weight:700;color:var(--gw-text,#0f172a);">符号库字体健康检查（${state.referencedFonts.length}）</div>
          <table class="gw-symwb-table">
            <thead>
              <tr><th>字体名称</th><th>被引用符号数</th><th>当前状态</th><th>来源</th><th>排查</th></tr>
            </thead>
            <tbody>
              ${state.referencedFonts.length ? state.referencedFonts.map((f) => `
                <tr>
                  <td><strong>${esc(f.fontName)}</strong></td>
                  <td>${f.refCount}</td>
                  <td>${f.available ? '<span class="gw-symwb-status-ok">已就绪</span>' : '<span class="gw-symwb-status-miss">缺失（待安装 .ttf）</span>'}</td>
                  <td>${f.source === "uploaded" ? "工作站字体插件" : f.source === "system" ? "本机系统字体" : "—"}</td>
                  <td>${!f.available ? `<button type="button" class="gw-symwb-btn" data-wb-act="filter-missing-font" data-font-name="${esc(f.fontName)}">查看 ${f.refCount} 个缺字符号</button>` : '<span style="color:var(--gw-subtext,#94a3b8);font-size:11px;">正常</span>'}</td>
                </tr>
              `).join("") : '<tr><td colspan="5" style="text-align:center;padding:18px;color:var(--gw-subtext,#64748b);">当前符号库未引用外部 TrueType 符号字体。</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  async function open(opts = {}) {
    ensureShell();
    state.open = true;
    state.tab = opts.tab || "symbols";
    state.symbolType = opts.type || "all";
    state.targetLayerId = opts.targetLayerId || "";
    state.importBarOpen = Boolean(opts.importStyle);
    backdrop.querySelector("#gw-symwb-import-bar").hidden = !state.importBarOpen;
    backdrop.hidden = false;
    await loadAll();
    if (state.importBarOpen) backdrop.querySelector("#gw-symwb-style-path")?.focus();
  }

  function close() {
    if (!backdrop) return;
    state.open = false;
    backdrop.hidden = true;
    document.dispatchEvent(new CustomEvent("gw:dialog-closed"));
  }

  window.GWSymbolWorkbench = Object.freeze({
    open,
    close,
    openImportStyle: () => open({ tab: "symbols", importStyle: true }),
    openFonts: () => open({ tab: "fonts" }),
    openRules: () => open({ tab: "rules" }),
    openAutoSymbology: () => open({ tab: "automap" }),
    exportZStyle,
    bootAutoInstallFonts,
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(bootAutoInstallFonts, 600), { once: true });
  } else {
    setTimeout(bootAutoInstallFonts, 600);
  }
})();
