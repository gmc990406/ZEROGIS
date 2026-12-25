/* GeoWorkspaceStudio Cartography M4: High-Precision Vector SVG / High-DPI Image / Multi-Page PDF Export & Print */
(() => {
  "use strict";
  if (window.GWLayoutM4) return;

  const L = () => window.GWLayouts;
  const MM_PER_INCH = 25.4;
  const MAX_CANVAS_SIDE = 10240;

  let currentFormat = "pdf";
  let currentDpi = 300;
  let currentScope = "current"; // "current" | "all"
  let currentSavePath = "";
  let currentGeoref = true;
  let currentVectorOverlay = true;
  let currentTilingEnabled = false;
  let currentTilePaper = "A4_L";
  let currentTileOverlap = 10;
  let isExporting = false;
  let lastResult = null;

  function escXml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
    }[c]));
  }

  function resolveDynamicText(layout, page, raw) {
    const pageIdx = Math.max(1, layout.pages.findIndex((p) => p.id === page.id) + 1);
    const mf = layout.elements.find((e) => e.type === "mapFrame" && e.page_id === page.id) || layout.elements.find((e) => e.type === "mapFrame");
    const scaleStr = mf ? (L()?.formatScale?.(mf.props?.scale_denominator || 5000) || "1:5,000") : "—";
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const sctx = window.GWLayoutM5?.getActiveSeriesContext?.(layout) || null;
    const doc = mf?.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
    let out = String(raw || "")
      .replace(/\{\{?layout_name\}?\}/g, layout.name || "")
      .replace(/\{\{?page_name\}?\}/g, page.name || "")
      .replace(/\{\{?page_number\}?\}/g, String(pageIdx))
      .replace(/\{\{?page_count\}?\}/g, String(layout.pages.length))
      .replace(/\{\{?page_index\}?\}/g, String(pageIdx))
      .replace(/\{\{?project_name\}?\}/g, window.GWProject?.getCurrentName?.() || layout.name || "未命名工程")
      .replace(/\{\{?crs\}?\}/g, doc?.crs || "EPSG:4326 / CGCS2000")
      .replace(/\{\{?author\}?\}/g, "制图工作站")
      .replace(/\{\{?date\}?\}/g, dateStr)
      .replace(/\{\{?scale\}?\}/g, scaleStr)
      .replace(/\{\{?map_name\}?\}/g, doc?.name || "未绑定地图")
      .replace(/\{\{?series_name\}?\}/g, sctx?.name ?? "")
      .replace(/\{\{?series_index\}?\}/g, sctx ? String(sctx.index) : String(pageIdx))
      .replace(/\{\{?series_count\}?\}/g, sctx ? String(sctx.count) : String(layout.pages.length));
    if (sctx?.properties) {
      out = out.replace(/\{\{?field:([^}]+)\}?\}/g, (_, k) => {
        const val = sctx.properties[k.trim()];
        return val === undefined || val === null ? "" : String(val);
      });
    }
    return out;
  }

  function getLiveMapCanvas(el) {
    const api = L();
    const entry = api?.mapFrameRenderers?.get?.(el.id);
    const glMap = entry?.glMap;
    if (!glMap) return null;
    try {
      const canvas = glMap.getCanvas?.();
      if (canvas && canvas.width > 0 && canvas.height > 0) return canvas;
    } catch (_) {}
    return null;
  }

  const frameSnapshots = new Map();

  function captureSingleMapFrame(mf) {
    const api = L();
    const entry = api?.mapFrameRenderers?.get?.(mf.id);
    const glMap = entry?.glMap;
    if (!glMap) return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const snap = () => {
        if (done) return;
        done = true;
        try {
          const c = glMap.getCanvas?.();
          if (c && c.width > 0 && c.height > 0) {
            const url = c.toDataURL("image/png");
            frameSnapshots.set(mf.id, url);
            resolve(url);
            return;
          }
        } catch (_) {}
        resolve(null);
      };
      try {
        glMap.once("render", snap);
        glMap.triggerRepaint?.();
      } catch (_) {
        snap();
        return;
      }
      setTimeout(snap, 260);
    });
  }

  async function waitForMapFrames(layout, page) {
    frameSnapshots.clear();
    const mfs = (layout.elements || []).filter((e) => e.type === "mapFrame" && e.page_id === page.id && e.state?.visible !== false);
    await Promise.all(mfs.map((mf) => captureSingleMapFrame(mf)));
  }

  function captureMapFrameDataUrl(el) {
    if (frameSnapshots.has(el.id)) return frameSnapshots.get(el.id);
    const canvas = getLiveMapCanvas(el);
    if (!canvas) return null;
    try {
      return canvas.toDataURL("image/png");
    } catch (_) {
      return null;
    }
  }

  function niceScaleMetric(scaleDenom, maxBarMm, unit = "km") {
    const denom = Math.max(10, Number(scaleDenom) || 5000);
    const maxMeters = (denom * Math.max(20, maxBarMm)) / 1000;
    const rawStep = maxMeters / 4;
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
    const norm = rawStep / pow10;
    const nice = norm >= 5 ? 5 : norm >= 2 ? 2 : 1;
    const segMeters = nice * pow10;
    const totalMeters = segMeters * 4;
    const barMm = (totalMeters * 1000) / Math.max(1, denom);
    const useKm = unit === "m" ? false : (unit === "km" ? totalMeters >= 100 : totalMeters >= 1000);
    const fmt = (m) => useKm ? `${Number((m / 1000).toFixed(2))} km` : `${Math.round(m)} m`;
    return { segMeters, totalMeters, barMm, fmt, segs: 4 };
  }

  function northArrowInner(style, col) {
    const c = escXml(col || "#0f172a");
    if (style === "compass") {
      return `<circle cx="32" cy="36" r="18" fill="none" stroke="${c}" stroke-width="2"/>
        <polygon points="32,14 37,36 32,32" fill="${c}"/>
        <polygon points="32,14 27,36 32,32" fill="none" stroke="${c}" stroke-width="1.5"/>
        <polygon points="32,58 36,36 32,40 28,36" fill="none" stroke="${c}" stroke-width="1.3"/>
        <text x="32" y="11" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="700" fill="${c}">N</text>`;
    }
    if (style === "minimal") {
      return `<line x1="32" y1="54" x2="32" y2="18" stroke="${c}" stroke-width="2.4"/>
        <polygon points="32,12 24,25 40,25" fill="${c}"/>
        <text x="32" y="10" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="700" fill="${c}">N</text>`;
    }
    if (style === "star") {
      return `<polygon points="32,14 36,32 54,36 36,40 32,58 28,40 10,36 28,32" fill="none" stroke="${c}" stroke-width="1.6"/>
        <polygon points="32,14 36,32 32,36" fill="${c}"/>
        <polygon points="54,36 36,40 32,36" fill="${c}"/>
        <polygon points="32,58 28,40 32,36" fill="${c}"/>
        <polygon points="10,36 28,32 32,36" fill="${c}"/>
        <text x="32" y="11" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="700" fill="${c}">N</text>`;
    }
    return `<polygon points="32,14 45,54 32,45" fill="${c}"/>
      <polygon points="32,14 19,54 32,45" fill="#ffffff" stroke="${c}" stroke-width="1.8"/>
      <text x="32" y="11" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="700" fill="${c}">N</text>`;
  }

  function shapeSvgInner(el, w, h) {
    const fill = el.props?.fill && el.props.fill !== "transparent" ? el.props.fill : "none";
    const stroke = el.props?.stroke || "#0284c7";
    const sw = Math.max(0.1, Number(el.props?.stroke_width_mm ?? 0.5));
    const kind = el.props?.shape || "rectangle";
    if (kind === "ellipse") {
      return `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${Math.max(0.5, w / 2 - sw / 2)}" ry="${Math.max(0.5, h / 2 - sw / 2)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    }
    if (kind === "triangle") {
      return `<polygon points="${w * 0.5},${sw} ${w - sw},${h - sw} ${sw},${h - sw}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    }
    if (kind === "line") {
      return `<line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`;
    }
    if (kind === "polyline") {
      return `<polyline points="${w * 0.04},${h * 0.82} ${w * 0.36},${h * 0.24} ${w * 0.68},${h * 0.72} ${w * 0.96},${h * 0.18}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    if (kind === "polygon") {
      return `<polygon points="${w * 0.22},${h * 0.06} ${w * 0.84},${h * 0.12} ${w * 0.96},${h * 0.62} ${w * 0.56},${h * 0.95} ${w * 0.08},${h * 0.74}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    }
    if (kind === "arrow") {
      return `<line x1="${w * 0.04}" y1="${h * 0.5}" x2="${w * 0.86}" y2="${h * 0.5}" stroke="${stroke}" stroke-width="${sw}"/><polygon points="${w * 0.98},${h * 0.5} ${w * 0.80},${h * 0.32} ${w * 0.80},${h * 0.68}" fill="${stroke}"/>`;
    }
    if (kind === "marker") {
      const s = Math.min(w, h);
      const ox = (w - s) / 2, oy = (h - s) / 2;
      const sc = s / 100;
      return `<g transform="translate(${ox},${oy}) scale(${sc.toFixed(4)})"><path d="M50,6 C30,6 16,20 16,38 C16,62 50,96 50,96 C50,96 84,62 84,38 C84,20 70,6 50,6 Z" fill="${stroke}"/><circle cx="50" cy="38" r="13" fill="#ffffff"/></g>`;
    }
    return `<rect x="${sw / 2}" y="${sw / 2}" width="${Math.max(0.5, w - sw)}" height="${Math.max(0.5, h - sw)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  }

  function buildPageSvg(layout, page, opts = {}) {
    const w = Number(page.width_mm) || 297;
    const h = Number(page.height_mm) || 210;
    const bg = page.background || "#ffffff";
    const els = layout.elements
      .filter((e) => e.page_id === page.id && e.state?.visible !== false)
      .sort((a, b) => (a.state?.z_index || 0) - (b.state?.z_index || 0));

    const defs = [];
    const parts = [];
    if (!opts.transparentBg) parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="${escXml(bg)}"/>`);

    els.forEach((el, idx) => {
      const gx = Number(el.geometry.x_mm) || 0;
      const gy = Number(el.geometry.y_mm) || 0;
      const gw = Number(el.geometry.width_mm) || 20;
      const gh = Number(el.geometry.height_mm) || 20;
      const rot = Number(el.geometry.rotation_deg) || 0;
      const cx = gx + gw / 2;
      const cy = gy + gh / 2;
      const tf = rot ? ` transform="rotate(${rot} ${cx.toFixed(2)} ${cy.toFixed(2)})"` : "";

      if (el.type === "mapFrame") {
        const clipId = `clip-mf-${idx}`;
        const clipShape = el.props?.clip_shape || "rect";
        if (clipShape === "ellipse") {
          defs.push(`<clipPath id="${clipId}"><ellipse cx="${gx + gw / 2}" cy="${gy + gh / 2}" rx="${gw / 2}" ry="${gh / 2}"/></clipPath>`);
        } else if (clipShape === "rounded") {
          defs.push(`<clipPath id="${clipId}"><rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" rx="4" ry="4"/></clipPath>`);
        } else {
          defs.push(`<clipPath id="${clipId}"><rect x="${gx}" y="${gy}" width="${gw}" height="${gh}"/></clipPath>`);
        }
        const mfBg = el.frame_style?.background || "#ffffff";
        const bw = Number(el.frame_style?.border_width_mm ?? 0.4);
        const bc = el.frame_style?.border_color || "#0f172a";
        const dataUrl = opts.omitRasterImages ? null : captureMapFrameDataUrl(el);
        const inner = opts.omitRasterImages
          ? []
          : [`<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" fill="${escXml(mfBg)}"/>`];
        if (dataUrl) {
          inner.push(`<image x="${gx}" y="${gy}" width="${gw}" height="${gh}" preserveAspectRatio="none" clip-path="url(#${clipId})" href="${dataUrl}" xlink:href="${dataUrl}"/>`);
        }
        if (bw > 0) {
          inner.push(`<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" fill="none" stroke="${escXml(bc)}" stroke-width="${bw}"/>`);
        }
        const pxPerMm = L()?.PX_PER_MM || 3.7795275591;
        const lblInner = L()?.buildMapFrameLabelsSvg?.(el, gw * pxPerMm, gh * pxPerMm) || "";
        if (lblInner) {
          inner.push(`<g clip-path="url(#${clipId})"><g transform="translate(${gx},${gy}) scale(${(1 / pxPerMm).toFixed(6)})">${lblInner}</g></g>`);
        }
        const gridInner = L()?.buildMapFrameGridSvg?.(el, gw * pxPerMm, gh * pxPerMm) || "";
        if (gridInner) {
          inner.push(`<g transform="translate(${gx},${gy}) scale(${(1 / pxPerMm).toFixed(6)})">${gridInner}</g>`);
        }
        parts.push(`<g${tf}>${inner.join("")}</g>`);
      } else if (el.type === "shape") {
        parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${shapeSvgInner(el, gw, gh)}</g>`);
      } else if (el.type === "text") {
        const txt = resolveDynamicText(layout, page, el.props?.content || "");
        const pt = Number(el.props?.font_size_pt) || 14;
        const mmFont = pt * 0.352778;
        const color = el.props?.color || "#0f172a";
        const ff = el.props?.font_family || "DengXian, Microsoft YaHei, PingFang SC, sans-serif";
        const fw = el.props?.font_weight || "normal";
        const fsStyle = el.props?.font_style || "normal";
        const lh = Number(el.props?.line_height || 1.35);
        const ls = Number(el.props?.letter_spacing_mm || 0);
        const pad = Number(el.props?.padding_mm || 1.2);
        const align = el.props?.align || "left";
        const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
        const tx = align === "center" ? gw / 2 : align === "right" ? gw - pad : pad;
        const tBg = el.frame_style?.background && el.frame_style.background !== "transparent" ? el.frame_style.background : "none";
        const tBw = Number(el.frame_style?.border_width_mm || 0);
        const tBc = tBw > 0 && el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "none";
        const boxBg = (tBg !== "none" || tBc !== "none") ? `<rect x="0" y="0" width="${gw}" height="${gh}" fill="${escXml(tBg)}" stroke="${escXml(tBc)}" stroke-width="${tBw}"/>` : "";
        const haloAttr = el.props?.halo ? ` paint-order="stroke" stroke="#ffffff" stroke-width="1.0" stroke-linejoin="round"` : "";
        const lsAttr = ls > 0 ? ` letter-spacing="${ls.toFixed(2)}"` : "";
        const isVertical = Boolean(el.props?.vertical);
        let textMarkup = "";
        if (isVertical) {
          const chars = Array.from(txt.replace(/\r?\n/g, ""));
          const stepY = mmFont * Math.max(1.05, lh);
          const cx = gw / 2;
          const tspans = chars.map((ch, i) =>
            `<tspan x="${cx.toFixed(2)}" y="${(pad + mmFont + i * stepY).toFixed(2)}">${escXml(ch)}</tspan>`
          ).join("");
          textMarkup = `<text font-family="${escXml(ff)}" font-size="${mmFont.toFixed(2)}" font-weight="${fw}" font-style="${fsStyle}" fill="${escXml(color)}" text-anchor="middle"${haloAttr}>${tspans}</text>`;
        } else {
          const lines = txt.split(/\r?\n/);
          const tspans = lines.map((ln, i) =>
            `<tspan x="${tx.toFixed(2)}" dy="${(i === 0 ? mmFont : mmFont * lh).toFixed(2)}">${escXml(ln)}</tspan>`
          ).join("");
          textMarkup = `<text y="${pad.toFixed(2)}" font-family="${escXml(ff)}" font-size="${mmFont.toFixed(2)}" font-weight="${fw}" font-style="${fsStyle}" fill="${escXml(color)}" text-anchor="${anchor}"${lsAttr}${haloAttr}>${tspans}</text>`;
        }
        parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${boxBg}${textMarkup}</g>`);
      } else if (el.type === "northArrow") {
        const col = el.props?.color || "#0f172a";
        const s = Math.min(gw, gh);
        const ox = (gw - s) / 2, oy = (gh - s) / 2;
        const sc = s / 64;
        parts.push(`<g transform="translate(${gx + ox},${gy + oy})${rot ? ` rotate(${rot} ${s / 2} ${s / 2})` : ""} scale(${sc.toFixed(4)})">${northArrowInner(el.props?.style || "classic", col)}</g>`);
      } else if (el.type === "scaleBar") {
        const mf = layout.elements.find((e) => e.id === el.props?.map_frame_id) || layout.elements.find((e) => e.type === "mapFrame");
        const denom = Number(el.props?.scale_override) > 0 ? Number(el.props.scale_override) : (mf?.props?.scale_denominator || 5000);
        const sbStyle = el.props?.style || "gb_cadastral";
        const segs = Math.max(2, Math.min(6, Number(el.props?.segments) || 4));
        const unit = el.props?.unit || "auto";
        const ratioPos = el.props?.ratio_pos || (sbStyle === "gb_cadastral" ? "top" : "bottom");
        const col = el.props?.color || "#0f172a";
        const ratioTxt = L()?.formatScale?.(denom) || `1 : ${Math.round(denom)}`;
        const sbBg = el.frame_style?.background && el.frame_style.background !== "transparent" ? el.frame_style.background : "none";
        const sbBw = Number(el.frame_style?.border_width_mm || 0);
        const sbBc = sbBw > 0 && el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "none";
        const bgRect = (sbBg !== "none" || sbBc !== "none") ? `<rect x="0" y="0" width="${gw}" height="${gh}" fill="${escXml(sbBg)}" stroke="${escXml(sbBc)}" stroke-width="${sbBw}"/>` : "";

        if (sbStyle === "numeric") {
          parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${bgRect}<text x="${(gw / 2).toFixed(2)}" y="${(gh / 2 + 1.2).toFixed(2)}" font-family="SimSun, Microsoft YaHei, serif" font-size="3.6" font-weight="700" fill="${escXml(col)}" text-anchor="middle">${escXml(ratioTxt)}</text></g>`);
        } else {
          const availMm = Math.max(18, gw - 12);
          const maxM = (denom * availMm) / 1000;
          const rawS = maxM / segs;
          const p10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawS))));
          const norm = rawS / p10;
          const segMeters = (norm >= 5 ? 5 : norm >= 2 ? 2 : 1) * p10;
          const totalM = segMeters * segs;
          const barW = Math.min(gw - 6, (totalM * 1000) / Math.max(1, denom));
          const segW = barW / segs;
          const useKm = unit === "m" ? false : (unit === "km" ? totalM >= 100 : totalM >= 1000);
          const uLbl = useKm ? "km" : "m";
          const fmtNum = (m) => useKm ? `${Number((m / 1000).toFixed(2))}` : `${Math.round(m)}`;
          const fmt = (m) => `${fmtNum(m)} ${uLbl}`;
          const ox = Math.max(2, (gw - barW) / 2);
          const oy = ratioPos === "top" ? 7.0 : 4.8;
          const barH = Math.max(0.8, Number(el.props?.bar_height_mm || 1.8));
          let segsSvg = "";
          let lblSvg = "";

          if (sbStyle === "gb_cadastral") {
            const subC = Math.max(2, Math.min(10, Number(el.props?.subdivisions) || 5)), subW = segW / subC;
            for (let s = 0; s < subC; s++) {
              const sx = ox + s * subW;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${oy}" width="${subW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${s % 2 === 0 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.18"/>`;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${(oy + barH / 2).toFixed(2)}" width="${subW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${s % 2 === 1 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.18"/>`;
            }
            for (let i = 1; i < segs; i++) {
              const sx = ox + i * segW;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${oy}" width="${segW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 1 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.22"/>`;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${(oy + barH / 2).toFixed(2)}" width="${segW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 0 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.22"/>`;
            }
            lblSvg += `<text x="${ox.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmtNum(segMeters))}</text>`;
            lblSvg += `<text x="${(ox + segW).toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
            for (let i = 2; i <= segs; i++) {
              const v = fmtNum(segMeters * (i - 1)) + (i === segs ? ` ${uLbl}` : "");
              lblSvg += `<text x="${(ox + i * segW).toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(v)}</text>`;
            }
          } else if (sbStyle === "double_alternating") {
            lblSvg += `<text x="${ox.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
            for (let i = 0; i < segs; i++) {
              const sx = ox + i * segW;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${oy}" width="${segW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 0 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.22"/>`;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${(oy + barH / 2).toFixed(2)}" width="${segW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 1 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.22"/>`;
              if (i === segs - 1 || i === Math.floor(segs / 2) - 1) {
                lblSvg += `<text x="${(sx + segW).toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmt(segMeters * (i + 1)))}</text>`;
              }
            }
          } else if (sbStyle === "stepped") {
            lblSvg += `<text x="${ox.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
            segsSvg += `<line x1="${ox}" y1="${oy + barH}" x2="${ox + barW}" y2="${oy + barH}" stroke="${escXml(col)}" stroke-width="0.35"/>`;
            for (let i = 0; i < segs; i++) {
              const sx = ox + i * segW;
              if (i % 2 === 0) segsSvg += `<rect x="${sx.toFixed(2)}" y="${oy + 0.2}" width="${segW.toFixed(2)}" height="${(barH - 0.2).toFixed(2)}" fill="${escXml(col)}"/>`;
              segsSvg += `<line x1="${sx.toFixed(2)}" y1="${oy}" x2="${sx.toFixed(2)}" y2="${oy + barH}" stroke="${escXml(col)}" stroke-width="0.28"/>`;
              if (i === segs - 1 || i === Math.floor(segs / 2) - 1) {
                lblSvg += `<text x="${(sx + segW).toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmt(segMeters * (i + 1)))}</text>`;
              }
            }
            segsSvg += `<line x1="${(ox + barW).toFixed(2)}" y1="${oy}" x2="${(ox + barW).toFixed(2)}" y2="${oy + barH}" stroke="${escXml(col)}" stroke-width="0.28"/>`;
          } else if (sbStyle === "gb_b3_line") {
            // 国标 B.3 单线刻度尺（纯单水平基线 + 等分短刻度 + 首/中/末加高主刻度，无黑白填块）
            const subTicks = Math.max(4, segs * 2);
            const subW = barW / subTicks;
            const baseY = oy + barH;
            segsSvg += `<line x1="${ox.toFixed(2)}" y1="${baseY.toFixed(2)}" x2="${(ox + barW).toFixed(2)}" y2="${baseY.toFixed(2)}" stroke="${escXml(col)}" stroke-width="0.35" stroke-linecap="square"/>`;
            for (let i = 0; i <= subTicks; i++) {
              const tx = ox + i * subW;
              const isMajor = (i === 0 || i === subTicks || i === Math.floor(subTicks / 2));
              const topY = isMajor ? (baseY - Math.max(1.4, barH)) : (baseY - Math.max(0.8, barH * 0.55));
              segsSvg += `<line x1="${tx.toFixed(2)}" y1="${topY.toFixed(2)}" x2="${tx.toFixed(2)}" y2="${baseY.toFixed(2)}" stroke="${escXml(col)}" stroke-width="${isMajor ? 0.35 : 0.25}"/>`;
              if (i === 0) {
                lblSvg += `<text x="${tx.toFixed(2)}" y="${(topY - 0.8).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
              } else if (i === Math.floor(subTicks / 2)) {
                lblSvg += `<text x="${tx.toFixed(2)}" y="${(topY - 0.8).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmtNum(totalM / 2))}</text>`;
              } else if (i === subTicks) {
                lblSvg += `<text x="${tx.toFixed(2)}" y="${(topY - 0.8).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmt(totalM))}</text>`;
              }
            }
          } else if (sbStyle === "line") {
            lblSvg += `<text x="${ox.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
            segsSvg += `<line x1="${ox}" y1="${oy + barH}" x2="${ox + barW}" y2="${oy + barH}" stroke="${escXml(col)}" stroke-width="0.45" stroke-linecap="square"/>`;
            for (let i = 0; i <= segs; i++) {
              const tx = ox + i * segW;
              const topY = (i === 0 || i === segs || i === Math.floor(segs / 2)) ? (oy - 0.3) : (oy + 0.5);
              segsSvg += `<line x1="${tx.toFixed(2)}" y1="${topY}" x2="${tx.toFixed(2)}" y2="${oy + barH}" stroke="${escXml(col)}" stroke-width="${i % 2 === 0 ? 0.38 : 0.28}"/>`;
              if (i === segs || i === Math.floor(segs / 2)) {
                lblSvg += `<text x="${tx.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmt(segMeters * i))}</text>`;
              }
            }
          } else {
            lblSvg += `<text x="${ox.toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">0</text>`;
            for (let i = 0; i < segs; i++) {
              const sx = ox + i * segW;
              segsSvg += `<rect x="${sx.toFixed(2)}" y="${oy}" width="${segW.toFixed(2)}" height="${barH}" fill="${i % 2 === 0 ? escXml(col) : "#ffffff"}" stroke="${escXml(col)}" stroke-width="0.25"/>`;
              if (i === segs - 1 || i === Math.floor(segs / 2) - 1) {
                lblSvg += `<text x="${(sx + segW).toFixed(2)}" y="${(oy - 0.9).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.3" fill="${escXml(col)}" text-anchor="middle">${escXml(fmt(segMeters * (i + 1)))}</text>`;
              }
            }
          }
          const ratioSvg = ratioPos === "none" ? "" : (ratioPos === "top"
            ? `<text x="${(ox + barW / 2).toFixed(2)}" y="3.0" font-family="Microsoft YaHei, sans-serif" font-size="2.7" font-weight="600" fill="${escXml(col)}" text-anchor="middle">${escXml(ratioTxt)}</text>`
            : `<text x="${(ox + barW / 2).toFixed(2)}" y="${(oy + barH + 3.4).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="2.5" font-weight="600" fill="${escXml(col)}" text-anchor="middle">${escXml(ratioTxt)}</text>`);
          parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${bgRect}${ratioSvg}${segsSvg}${lblSvg}</g>`);
        }
      } else if (el.type === "legend") {
        let renderItems = [];
        if (window.GWLayoutM3?.resolveLegendItems) {
          renderItems = window.GWLayoutM3.resolveLegendItems(layout, el);
        } else {
          const customItems = Array.isArray(el.props?.custom_items) && el.props.custom_items.length ? el.props.custom_items : null;
          renderItems = customItems || [];
        }
        const titlePos = el.props?.title_pos || "top";
        const title = el.props?.title ?? "图 例";
        const fsMm = Math.max(1.8, (Number(el.props?.font_size_pt) || 8.5) * 0.352778);
        const txtCol = el.props?.text_color || "#0f172a";
        let rowsSvg = "";
        let startX = 2.0, startY = 2.4;
        if (titlePos === "top" && title) {
          rowsSvg += `<text x="2.2" y="${(2.2 + fsMm).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="${(fsMm * 1.15).toFixed(2)}" font-weight="700" fill="${escXml(txtCol)}">${escXml(title)}</text>`;
          if (el.props?.show_divider) {
            rowsSvg += `<line x1="2" y1="${(3.8 + fsMm).toFixed(2)}" x2="${gw - 2}" y2="${(3.8 + fsMm).toFixed(2)}" stroke="#cbd5e1" stroke-width="0.22"/>`;
          }
          startY = 4.6 + fsMm;
        } else if (titlePos === "left" && title) {
          rowsSvg += `<text x="2.0" y="${(gh / 2 + fsMm * 0.35).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="${(fsMm * 1.15).toFixed(2)}" font-weight="700" fill="${escXml(txtCol)}">${escXml(title)}</text>`;
          startX = Math.max(12, title.length * fsMm * 1.3 + 4);
        }
        const cols = Math.max(1, Math.min(8, Number(el.props?.columns) || 1));
        const colW = Math.max(12, (gw - startX - 2) / cols);
        const rowH = Math.max(4.2, fsMm * 1.65);
        renderItems.forEach((it, i) => {
          const c = i % cols;
          const r = Math.floor(i / cols);
          const rx = startX + c * colW;
          const ry = startY + r * rowH;
          if (ry > gh - 1.5) return;
          const sw = Math.max(0.25, Number(it.lineWidth || 1.4) * 0.28);
          const dash = it.dash ? ` stroke-dasharray="${it.dash.split(",").map((v) => (Number(v) * 0.28).toFixed(2)).join(",")}"` : "";
          const hasRichSwatch = Boolean(it.symbolIR?.layers?.length && window.GWDecor07?.renderSwatchDataUrl);
          if (hasRichSwatch) {
            if (!opts.omitRasterImages) {
              const swUrl = window.GWDecor07.renderSwatchDataUrl(it.symbolIR, it.kind || "polygon", 24, 14, it.fill || it.color || "", it.fillOpacity ?? 0.72, 4);
              if (swUrl) {
                rowsSvg += `<image x="${rx.toFixed(2)}" y="${ry.toFixed(2)}" width="5.0" height="2.8" preserveAspectRatio="none" href="${escXml(swUrl)}" xlink:href="${escXml(swUrl)}"/>`;
              }
            }
          } else if (it.kind === "jzd") {
            rowsSvg += `<circle cx="${(rx + 2.4).toFixed(2)}" cy="${(ry + 1.4).toFixed(2)}" r="1.15" fill="${escXml(it.fill || "#ffffff")}" stroke="${escXml(it.stroke || "#000000")}" stroke-width="0.25"/>`;
            rowsSvg += `<circle cx="${(rx + 2.4).toFixed(2)}" cy="${(ry + 1.4).toFixed(2)}" r="0.3" fill="${escXml(it.stroke || "#000000")}"/>`;
          } else if (it.kind === "line") {
            rowsSvg += `<line x1="${rx.toFixed(2)}" y1="${(ry + 1.4).toFixed(2)}" x2="${(rx + 5.0).toFixed(2)}" y2="${(ry + 1.4).toFixed(2)}" stroke="${escXml(it.stroke || it.color || "#0f172a")}" stroke-width="${sw.toFixed(2)}"${dash}/>`;
          } else if (it.kind === "point") {
            rowsSvg += `<circle cx="${(rx + 2.4).toFixed(2)}" cy="${(ry + 1.4).toFixed(2)}" r="1.1" fill="${escXml(it.fill || it.color || "#1684b8")}" stroke="${escXml(it.stroke || "rgba(15,23,42,0.4)")}" stroke-width="0.22"/>`;
          } else {
            rowsSvg += `<rect x="${rx.toFixed(2)}" y="${ry.toFixed(2)}" width="5.0" height="2.8" fill="${escXml(it.fill || it.color || "#1684b8")}" stroke="${escXml(it.stroke || "rgba(15,23,42,0.4)")}" stroke-width="0.22"${dash}/>`;
          }
          rowsSvg += `<text x="${(rx + 6.2).toFixed(2)}" y="${(ry + 2.3).toFixed(2)}" font-family="Microsoft YaHei, sans-serif" font-size="${fsMm.toFixed(2)}" fill="${escXml(txtCol)}">${escXml(it.label || "")}</text>`;
        });
        const rawBg = el.frame_style?.background;
        const legBg = (!rawBg || rawBg === "transparent") ? "none" : rawBg;
        const legBw = Number(el.frame_style?.border_width_mm ?? 0);
        const legBc = (legBw > 0 && el.frame_style?.border_color && el.frame_style.border_color !== "transparent") ? el.frame_style.border_color : "none";
        const legRect = (legBg !== "none" || legBc !== "none") ? `<rect x="0" y="0" width="${gw}" height="${gh}" fill="${escXml(legBg)}" stroke="${escXml(legBc)}" stroke-width="${legBw}"/>` : "";
        parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${legRect}${rowsSvg}</g>`);
      } else if (el.type === "table") {
        const cells = Array.isArray(el.props?.rows) && el.props.rows.length ? el.props.rows : [["", "", ""], ["", "", ""]];
        const hasHeader = Boolean(el.props?.has_header);
        const rows = cells.length;
        const cols = Math.max(1, cells[0].length);
        const cw = gw / cols;
        const ch = gh / rows;
        let tblSvg = `<rect x="0" y="0" width="${gw}" height="${gh}" fill="#ffffff" stroke="#64748b" stroke-width="0.28"/>`;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const cx0 = c * cw, cy0 = r * ch;
            if (r === 0 && hasHeader) tblSvg += `<rect x="${cx0}" y="${cy0}" width="${cw}" height="${ch}" fill="#e2e8f0"/>`;
            tblSvg += `<rect x="${cx0}" y="${cy0}" width="${cw}" height="${ch}" fill="none" stroke="#94a3b8" stroke-width="0.22"/>`;
            const val = String(cells[r]?.[c] ?? "");
            if (val) {
              const isHdr = r === 0 && hasHeader;
              tblSvg += `<text x="${isHdr ? cx0 + cw / 2 : cx0 + 1.6}" y="${cy0 + ch / 2 + 1}" text-anchor="${isHdr ? "middle" : "start"}" font-family="Microsoft YaHei, sans-serif" font-size="${Math.min(3.0, ch * 0.42).toFixed(2)}" font-weight="${isHdr ? "700" : "400"}" fill="#0f172a">${escXml(val)}</text>`;
            }
          }
        }
        parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}">${tblSvg}</g>`);
      } else if (el.type === "image" && el.props?.src) {
        if (!opts.omitRasterImages) {
          const fit = el.props?.fit === "cover" ? "xMidYMid slice" : el.props?.fit === "fill" ? "none" : "xMidYMid meet";
          parts.push(`<g transform="translate(${gx},${gy})${rot ? ` rotate(${rot} ${gw / 2} ${gh / 2})` : ""}"><image x="0" y="0" width="${gw}" height="${gh}" preserveAspectRatio="${fit}" href="${escXml(el.props.src)}" xlink:href="${escXml(el.props.src)}"/></g>`);
        }
      } else {
        const proSvg = window.GWLayoutPro?.buildProElementSvg?.(layout, page, el);
        if (proSvg) parts.push(proSvg);
      }
    });

    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}"><defs>${defs.join("")}</defs>${parts.join("")}</svg>`;
  }

  function loadImageAsync(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("图像解码失败"));
      img.src = src;
    });
  }

  const MERC_MAX = 20037508.342789244;
  function lngToMercX(lng) {
    return (Number(lng) * MERC_MAX) / 180.0;
  }
  function latToMercY(lat) {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, Number(lat)));
    const rad = (clamped * Math.PI) / 180.0;
    return (Math.log(Math.tan(Math.PI / 4 + rad / 2)) * MERC_MAX) / Math.PI;
  }

  function traceMercRing(ctx, ring, mercW, mercN, sx, sy, x0, y0) {
    if (!Array.isArray(ring) || ring.length < 2) return;
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      const px = x0 + (pt[0] - mercW) * sx;
      const py = y0 + (mercN - pt[1]) * sy;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  function traceMercGeom(ctx, geom, mercW, mercN, sx, sy, x0, y0) {
    const t = geom?.type;
    const coords = geom?.coordinates;
    if (!t || !coords) return false;
    if (t === "Polygon") {
      for (const ring of coords) traceMercRing(ctx, ring, mercW, mercN, sx, sy, x0, y0);
      return true;
    }
    if (t === "MultiPolygon") {
      for (const poly of coords) {
        for (const ring of poly) traceMercRing(ctx, ring, mercW, mercN, sx, sy, x0, y0);
      }
      return true;
    }
    if (t === "LineString") {
      for (let i = 0; i < coords.length; i++) {
        const px = x0 + (coords[i][0] - mercW) * sx;
        const py = y0 + (mercN - coords[i][1]) * sy;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      return true;
    }
    if (t === "MultiLineString") {
      for (const line of coords) {
        for (let i = 0; i < line.length; i++) {
          const px = x0 + (line[i][0] - mercW) * sx;
          const py = y0 + (mercN - line[i][1]) * sy;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      return true;
    }
    return false;
  }

  function projectGeoJsonToMerc(geom) {
    if (!geom || !geom.type) return null;
    const convPt = (p) => [lngToMercX(p[0]), latToMercY(p[1])];
    const convRing = (r) => r.map(convPt);
    if (geom.type === "Point") return { type: "Point", coordinates: convPt(geom.coordinates) };
    if (geom.type === "MultiPoint") return { type: "MultiPoint", coordinates: geom.coordinates.map(convPt) };
    if (geom.type === "LineString") return { type: "LineString", coordinates: convRing(geom.coordinates) };
    if (geom.type === "MultiLineString") return { type: "MultiLineString", coordinates: geom.coordinates.map(convRing) };
    if (geom.type === "Polygon") return { type: "Polygon", coordinates: geom.coordinates.map(convRing) };
    if (geom.type === "MultiPolygon") return { type: "MultiPolygon", coordinates: geom.coordinates.map((p) => p.map(convRing)) };
    return null;
  }

  async function fetchRawLayerFeatures(sourcePath, sourceLayer, bounds, field) {
    const payload = { path: sourcePath, layer: sourceLayer || "", bounds, field: field || "", maxFeatures: 120000 };
    if (typeof window.GWSystem?.api === "function") {
      return await window.GWSystem.api("/api/layout/raw-features", { method: "POST", data: payload });
    }
    const resp = await fetch("/api/layout/raw-features", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return await resp.json();
  }

  async function renderMapFrameOriginalVectors(ctx, el, x, y, w, h, dpi) {
    const api = L();
    const entry = api?.mapFrameRenderers?.get?.(el.id);
    const glMap = entry?.glMap;
    const b = glMap?.getBounds?.();
    if (!b) return false;
    const west = b.getWest(), south = b.getSouth(), east = b.getEast(), north = b.getNorth();
    if (!(east > west && north > south)) return false;

    const doc = el.props?.map_id ? window.GWDocuments?.getDocument?.(el.props.map_id) : window.GWDocuments?.getDocument?.();
    const overrides = el.props?.layer_overrides || {};
    const visibleLayers = (doc?.layers || []).filter((lyr) => {
      if (!lyr || lyr.kind === "table") return false;
      const ov = overrides[lyr.id];
      return ov && Object.hasOwn(ov, "visible") ? Boolean(ov.visible) : Boolean(lyr.visible);
    });
    if (!visibleLayers.length) return false;
    // If there are raster/basemap layers, let fallback or composite handle them
    const hasRaster = visibleLayers.some((lyr) => lyr.kind === "raster");
    const vectorLayers = visibleLayers.filter((lyr) => lyr.kind !== "raster");
    if (!vectorLayers.length) return false;

    const mercW = lngToMercX(west);
    const mercE = lngToMercX(east);
    const mercS = latToMercY(south);
    const mercN = latToMercY(north);
    if (!(mercE > mercW && mercN > mercS)) return false;

    const sx = w / (mercE - mercW);
    const sy = h / (mercN - mercS);
    const dpiScale = Math.max(1, (Number(dpi) || 300) / 96);
    const scaleDenom = Number(el.props?.scale_denominator || 10000);
    // Apply bespoke vector motifs & hatches on high-DPI print at 1:25,000 or finer
    const enablePrintPatterns = scaleDenom <= 26000;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    // If raster exists underneath, draw live canvas base first
    if (hasRaster) {
      const snapUrl = frameSnapshots.get(el.id);
      if (snapUrl) {
        try {
          const baseImg = await loadImageAsync(snapUrl);
          ctx.drawImage(baseImg, x, y, w, h);
        } catch (_) {}
      }
    }

    let drewAny = false;
    // Draw in exact same bottom-to-top z-order as MapLibre (doc.layers forward order 0 -> n-1)
    for (let li = 0; li < vectorLayers.length; li++) {
      const lyr = vectorLayers[li];
      // Skip known-empty native layers to avoid spawning useless ogr2ogr subprocesses
      if (Number.isFinite(Number(lyr.count)) && Number(lyr.count) === 0 && !(Array.isArray(lyr.features) && lyr.features.length)) {
        continue;
      }
      const rb = lyr.ruleBased?.enabled && Array.isArray(lyr.ruleBased.rules) && lyr.ruleBased.rules.length ? lyr.ruleBased : null;
      const rbFields = rb ? (window.GWRuleEngine?.extractFieldsFromRules?.(rb.rules) || []) : [];
      const cat = !rb && lyr.categorized && Array.isArray(lyr.categorized.items) && lyr.categorized.items.length ? lyr.categorized : null;
      const queryField = rb ? rbFields.join(",") : (cat?.field || "");
      const srcPath = lyr.sourcePath || lyr.path || lyr.nativeRegistration?.sourcePath || "";
      const srcLayer = lyr.sourceLayer || lyr.nativeRegistration?.sourceLayer || lyr.name || "";

      let rawFeats = null;
      if (srcPath) {
        try {
          const resp = await fetchRawLayerFeatures(srcPath, srcLayer, [west, south, east, north], queryField);
          if (resp?.ok && Array.isArray(resp.features)) {
            rawFeats = resp.features;
          }
        } catch (_) {}
      } else if (Array.isArray(lyr.features) && lyr.features.length) {
        rawFeats = lyr.features.map((f) => ({
          v: cat?.field ? String(f.properties?.[cat.field] ?? "") : "",
          p: rb ? (f.properties || {}) : undefined,
          g: projectGeoJsonToMerc(f.geometry),
        })).filter((f) => f.g);
      }
      if (!rawFeats) {
        ctx.restore();
        return false;
      }

      const ov = overrides[lyr.id] || {};
      const layerOp = Math.max(0.05, Math.min(1, Number(ov.opacity ?? lyr.opacity ?? 1)));
      const fallbackCol = cat?.fallback || lyr.color || "#64748b";
      const colorMap = new Map();
      const patMap = new Map();
      const strokeMap = new Map();
      if (rb) {
        for (let ri = 0; ri < rb.rules.length; ri++) {
          const r = rb.rules[ri];
          if (!r || r.enabled === false) continue;
          const rk = `rule_${ri}`;
          colorMap.set(rk, r.color || fallbackCol);
          if (r.strokeColor) strokeMap.set(rk, { color: r.strokeColor, width: 0.9 });
        }
      } else if (cat) {
        for (const it of cat.items) {
          const val = String(it.value ?? "");
          colorMap.set(val, it.color || fallbackCol);
          const ir = lyr.categorizedSymbols?.[val];
          if (ir?.layers?.length) {
            const ln = ir.layers.find((l) => l.kind === "simple_line" && !l.nullColor);
            if (ln?.color) strokeMap.set(val, { color: ln.color, width: Number(ln.width || 0.7) });
            if (enablePrintPatterns && window.GWDecor07?.buildExportPatternCanvas) {
              const pc = window.GWDecor07.buildExportPatternCanvas(ir, it.color || fallbackCol, layerOp);
              if (pc) {
                const pat = ctx.createPattern(pc, "repeat");
                if (pat && typeof pat.setTransform === "function" && typeof DOMMatrix === "function") {
                  // Pattern canvas is 2x DPR; scale to crisp physical print size (proportionate to DPI)
                  const pScale = dpiScale * 0.42;
                  pat.setTransform(new DOMMatrix().translate(x, y).scale(pScale, pScale));
                }
                if (pat) patMap.set(val, pat);
              }
            }
          }
        }
      }

      const kind = lyr.kind || "polygon";
      if (kind === "polygon") {
        // Group features by category value to batch fill + pattern + stroke super fast!
        const buckets = new Map();
        for (const f of rawFeats) {
          let k = "__single__";
          if (rb) {
            const props = f.p || (rbFields.length === 1 ? { [rbFields[0]]: f.v } : {});
            const m = window.GWRuleEngine?.matchRule?.(props, rb.rules, scaleDenom);
            if (!m) continue;
            k = `rule_${m.index}`;
          } else if (cat) {
            k = colorMap.has(f.v) ? f.v : "__fallback__";
          }
          let arr = buckets.get(k);
          if (!arr) { arr = []; buckets.set(k, arr); }
          arr.push(f.g);
        }
        const defaultStroke = lyr.strokeColor || "rgba(71,85,105,0.55)";
        // Physical hairline border width: ~0.09 mm at target DPI (crisp vector lines at 600 DPI!)
        const borderPx = Math.max(0.6, (0.09 / MM_PER_INCH) * (Number(dpi) || 300));
        ctx.lineJoin = "round";
        ctx.lineCap = "round";

        const CHUNK = 250;
        for (const [key, geoms] of buckets.entries()) {
          const fillCol = key === "__single__" ? (lyr.color || "#1684b8") : (key === "__fallback__" ? fallbackCol : (colorMap.get(key) || fallbackCol));
          const pat = patMap.get(key) || null;
          const stInfo = strokeMap.get(key);
          const strokeCol = stInfo?.color || defaultStroke;
          const strokeW = stInfo ? Math.max(0.55, borderPx * Math.min(1.6, Math.max(0.7, stInfo.width))) : borderPx;
          for (let ci = 0; ci < geoms.length; ci += CHUNK) {
            const end = Math.min(geoms.length, ci + CHUNK);
            ctx.beginPath();
            for (let j = ci; j < end; j++) traceMercGeom(ctx, geoms[j], mercW, mercN, sx, sy, x, y);
            ctx.save();
            ctx.globalAlpha = layerOp;
            ctx.fillStyle = fillCol;
            ctx.fill("evenodd");
            if (pat) {
              ctx.fillStyle = pat;
              ctx.fill("evenodd");
            }
            ctx.globalAlpha = Math.min(1, layerOp * 0.82);
            ctx.strokeStyle = strokeCol;
            ctx.lineWidth = strokeW;
            ctx.stroke();
            ctx.restore();
          }
        }
        drewAny = true;
      } else if (kind === "line") {
        const lwPx = Math.max(0.8, (Math.max(0.15, Number(lyr.weight || 1.2) * 0.16) / MM_PER_INCH) * (Number(dpi) || 300));
        ctx.save();
        ctx.globalAlpha = layerOp;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.lineWidth = lwPx;
        ctx.strokeStyle = lyr.color || "#0f172a";
        ctx.beginPath();
        for (const f of rawFeats) traceMercGeom(ctx, f.g, mercW, mercN, sx, sy, x, y);
        ctx.stroke();
        ctx.restore();
        drewAny = true;
      } else if (kind === "point") {
        const rPx = Math.max(1.8, (Math.max(0.35, Number(lyr.radius || 4) * 0.18) / MM_PER_INCH) * (Number(dpi) || 300));
        ctx.save();
        ctx.globalAlpha = layerOp;
        ctx.fillStyle = lyr.color || "#0284c7";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = Math.max(0.5, rPx * 0.25);
        for (const f of rawFeats) {
          const pts = f.g?.type === "Point" ? [f.g.coordinates] : (f.g?.type === "MultiPoint" ? f.g.coordinates : []);
          for (const p of pts) {
            const px = x + (p[0] - mercW) * sx;
            const py = y + (mercN - p[1]) * sy;
            ctx.beginPath();
            ctx.arc(px, py, rPx, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
        drewAny = true;
      }
    }

    ctx.restore();
    return drewAny;
  }

  async function rasterizePage(layout, page, dpi) {
    await waitForMapFrames(layout, page);
    const widthMm = Number(page.width_mm) || 297;
    const heightMm = Number(page.height_mm) || 210;
    let pxW = Math.max(64, Math.round((widthMm / MM_PER_INCH) * dpi));
    let pxH = Math.max(64, Math.round((heightMm / MM_PER_INCH) * dpi));
    if (pxW > MAX_CANVAS_SIDE || pxH > MAX_CANVAS_SIDE) {
      const ratio = Math.min(MAX_CANVAS_SIDE / pxW, MAX_CANVAS_SIDE / pxH);
      pxW = Math.round(pxW * ratio);
      pxH = Math.round(pxH * ratio);
    }
    const scaleX = pxW / widthMm;
    const scaleY = pxH / heightMm;

    const canvas = document.createElement("canvas");
    canvas.width = pxW;
    canvas.height = pxH;
    // Use CPU software rasterizer (willReadFrequently) so 600 DPI 9921x7016 never crashes WebView2 GPU process!
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = page.background || "#ffffff";
    ctx.fillRect(0, 0, pxW, pxH);

    // Pass 1: Draw live MapFrame WebGL canvases & user Image elements directly onto 2D canvas
    // (avoids Chromium/WebView2 dropping nested data:image/png inside SVG-as-Image!)
    const els = (layout.elements || [])
      .filter((e) => e.page_id === page.id && e.state?.visible !== false)
      .sort((a, b) => (a.state?.z_index || 0) - (b.state?.z_index || 0));

    for (const el of els) {
      const x = (Number(el.geometry.x_mm) || 0) * scaleX;
      const y = (Number(el.geometry.y_mm) || 0) * scaleY;
      const w = (Number(el.geometry.width_mm) || 20) * scaleX;
      const h = (Number(el.geometry.height_mm) || 20) * scaleY;
      const rot = (Number(el.geometry.rotation_deg) || 0) * Math.PI / 180;

      if (el.type === "mapFrame") {
        ctx.save();
        if (rot) {
          ctx.translate(x + w / 2, y + h / 2);
          ctx.rotate(rot);
          ctx.translate(-(x + w / 2), -(y + h / 2));
        }
        ctx.fillStyle = el.frame_style?.background || "#ffffff";
        ctx.fillRect(x, y, w, h);
        // True high-DPI original-geometry vector rendering (zero MVT simplification / zero 512 cap)
        const renderedRaw = await renderMapFrameOriginalVectors(ctx, el, x, y, w, h, dpi);
        if (!renderedRaw) {
          const snapUrl = frameSnapshots.get(el.id);
          const glCanvas = getLiveMapCanvas(el);
          if (snapUrl) {
            try {
              const mapImg = await loadImageAsync(snapUrl);
              ctx.save();
              ctx.beginPath();
              ctx.rect(x, y, w, h);
              ctx.clip();
              ctx.drawImage(mapImg, x, y, w, h);
              ctx.restore();
            } catch (_) {
              if (glCanvas) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(x, y, w, h);
                ctx.clip();
                try { ctx.drawImage(glCanvas, x, y, w, h); } catch (__) {}
                ctx.restore();
              }
            }
          } else if (glCanvas) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            try { ctx.drawImage(glCanvas, x, y, w, h); } catch (_) {}
            ctx.restore();
          }
        }
        ctx.restore();
      } else if (el.type === "image" && el.props?.src) {
        try {
          const im = await loadImageAsync(el.props.src);
          ctx.save();
          ctx.globalAlpha = Number(el.props?.opacity ?? 1);
          if (rot) {
            ctx.translate(x + w / 2, y + h / 2);
            ctx.rotate(rot);
            ctx.translate(-(x + w / 2), -(y + h / 2));
          }
          ctx.beginPath();
          ctx.rect(x, y, w, h);
          ctx.clip();
          const fit = el.props?.fit || "contain";
          if (fit === "fill") {
            ctx.drawImage(im, x, y, w, h);
          } else {
            const ir = im.naturalWidth / Math.max(1, im.naturalHeight);
            const br = w / Math.max(1, h);
            let dw = w, dh = h, dx = x, dy = y;
            if ((fit === "contain" && ir > br) || (fit === "cover" && ir < br)) {
              dh = w / ir; dy = y + (h - dh) / 2;
            } else {
              dw = h * ir; dx = x + (w - dw) / 2;
            }
            ctx.drawImage(im, dx, dy, dw, dh);
          }
          ctx.restore();
        } catch (_) {}
      }
    }

    // Pass 2: Overlay crisp vector elements (MapFrame borders, Legend, ScaleBar, NorthArrow, Shapes, Text, Table)
    const vectorSvg = buildPageSvg(layout, page, { omitRasterImages: true, transparentBg: true });
    const blob = new Blob([vectorSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const svgImg = await loadImageAsync(url);
      ctx.drawImage(svgImg, 0, 0, pxW, pxH);
    } finally {
      URL.revokeObjectURL(url);
    }

    // Pass 2.5: Draw crisp high-DPI rich symbol swatches for Legend items directly onto 2D canvas
    // (Chromium drops nested data:image/png inside SVG-as-Image, so drawing them directly guarantees 100% parity with UI!)
    if (window.GWDecor07?.renderSwatchDataUrl) {
      const swatchDpr = dpi >= 500 ? 6 : (dpi >= 250 ? 4 : 2);
      for (const el of els) {
        if (el.type !== "legend") continue;
        let renderItems = [];
        if (window.GWLayoutM3?.resolveLegendItems) {
          renderItems = window.GWLayoutM3.resolveLegendItems(layout, el);
        } else {
          renderItems = Array.isArray(el.props?.custom_items) ? el.props.custom_items : [];
        }
        if (!renderItems.length) continue;
        const gx = Number(el.geometry.x_mm) || 0;
        const gy = Number(el.geometry.y_mm) || 0;
        const gw = Number(el.geometry.width_mm) || 20;
        const gh = Number(el.geometry.height_mm) || 20;
        const rotRad = (Number(el.geometry.rotation_deg) || 0) * Math.PI / 180;
        const titlePos = el.props?.title_pos || "top";
        const title = el.props?.title ?? "图 例";
        const fsMm = Math.max(1.8, (Number(el.props?.font_size_pt) || 8.5) * 0.352778);
        let startX = 2.0, startY = 2.4;
        if (titlePos === "top" && title) startY = 4.6 + fsMm;
        else if (titlePos === "left" && title) startX = Math.max(12, title.length * fsMm * 1.3 + 4);
        const cols = Math.max(1, Math.min(8, Number(el.props?.columns) || 1));
        const colW = Math.max(12, (gw - startX - 2) / cols);
        const rowH = Math.max(4.2, fsMm * 1.65);

        ctx.save();
        if (rotRad) {
          const cx = (gx + gw / 2) * scaleX;
          const cy = (gy + gh / 2) * scaleY;
          ctx.translate(cx, cy);
          ctx.rotate(rotRad);
          ctx.translate(-cx, -cy);
        }
        for (let i = 0; i < renderItems.length; i++) {
          const it = renderItems[i];
          if (!it.symbolIR?.layers?.length) continue;
          const c = i % cols;
          const r = Math.floor(i / cols);
          const rx = startX + c * colW;
          const ry = startY + r * rowH;
          if (ry > gh - 1.5) continue;
          const swUrl = window.GWDecor07.renderSwatchDataUrl(
            it.symbolIR,
            it.kind || "polygon",
            24,
            14,
            it.fill || it.color || "",
            it.fillOpacity ?? 0.72,
            swatchDpr
          );
          if (!swUrl) continue;
          try {
            const swImg = await loadImageAsync(swUrl);
            ctx.drawImage(swImg, (gx + rx) * scaleX, (gy + ry) * scaleY, 5.0 * scaleX, 2.8 * scaleY);
          } catch (_) {}
        }
        ctx.restore();
      }
    }

    return {
      pngDataUrl: canvas.toDataURL("image/png"),
      jpegDataUrl: canvas.toDataURL("image/jpeg", 0.95),
      pxW,
      pxH,
    };
  }

  function getTargetPages(layout, scope) {
    if (scope === "all") return layout.pages;
    const active = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    return active ? [active] : [];
  }

  async function pickExportPath() {
    const api = L();
    const layout = api?.getActiveLayout?.();
    const stem = (layout?.name || "布局导出").replace(/[\\/:*?"<>|]/g, "_");
    const fmtMap = [
      { ext: ".pdf", label: "PDF 印刷文档 (*.pdf)" },
      { ext: ".png", label: "高清 PNG 图片 (*.png)" },
      { ext: ".jpg", label: "高清 JPEG 图片 (*.jpg)" },
      { ext: ".tiff", label: "无损 TIFF 影像 (*.tiff)" },
      { ext: ".svg", label: "矢量 SVG 图形 (*.svg)" },
    ];
    if (typeof window.GWPathPicker?.pickSave === "function") {
      try {
        const picked = await window.GWPathPicker.pickSave({
          title: "选择制图输出文件路径",
          defaultName: stem,
          defaultExt: "." + currentFormat,
          formats: fmtMap,
          workspaceOnly: false,
        });
        const p = typeof picked === "string" ? picked : picked?.path;
        if (p) {
          currentSavePath = p;
          const ext = p.split(".").pop()?.toLowerCase();
          if (["pdf", "png", "jpg", "jpeg", "tiff", "tif", "svg"].includes(ext)) {
            currentFormat = ext === "jpeg" ? "jpg" : ext === "tif" ? "tiff" : ext;
          }
          renderExportPanel();
        }
      } catch (_) {}
    } else {
      api?.toast?.("当前环境未接入本地保存对话框，留空将导出至默认 output 目录");
    }
  }


  function collectPageVectorOps(layout, page) {
    const ops = [];
    const els = layout.elements
      .filter((e) => e.page_id === page.id && e.state?.visible !== false)
      .sort((a, b) => (a.state?.z_index || 0) - (b.state?.z_index || 0));
    for (const el of els) {
      const gx = Number(el.geometry.x_mm) || 0;
      const gy = Number(el.geometry.y_mm) || 0;
      const gw = Number(el.geometry.width_mm) || 0;
      const gh = Number(el.geometry.height_mm) || 0;
      if (el.type === "mapFrame") {
        const bw = Number(el.frame_style?.border_width_mm ?? 0.4);
        const bc = el.frame_style?.border_color || "#0f172a";
        if (bw > 0) ops.push({ type: "rect", x: gx, y: gy, w: gw, h: gh, stroke: bc, strokeWidth: bw });
        if (el.props?.grid?.double_frame) {
          const gap = Math.max(1, Number(el.props.grid.frame_gap_mm || 2.2));
          ops.push({ type: "rect", x: gx - gap, y: gy - gap, w: gw + gap * 2, h: gh + gap * 2, stroke: el.props.grid.color || bc, strokeWidth: 0.45 });
        }
      } else if (el.type === "shape" && !el.geometry.rotation_deg) {
        const k = el.props?.shape || "rectangle";
        const stroke = el.props?.stroke || "#0284c7";
        const sw = Number(el.props?.stroke_width_mm ?? 0.5);
        const dash = el.props?.line_style === "dashed" ? [2.2, 1.5] : el.props?.line_style === "dotted" ? [0.7, 1.1] : null;
        if (k === "rectangle") ops.push({ type: "rect", x: gx, y: gy, w: gw, h: gh, stroke, strokeWidth: sw, dash });
        else if (k === "ellipse") ops.push({ type: "ellipse", cx: gx + gw / 2, cy: gy + gh / 2, rx: gw / 2, ry: gh / 2, stroke, strokeWidth: sw, dash });
        else if (k === "line") ops.push({ type: "line", x1: gx, y1: gy + gh / 2, x2: gx + gw, y2: gy + gh / 2, stroke, strokeWidth: sw, dash });
      }
    }
    return ops;
  }

  function collectPrimaryGeoBounds(layout, page) {
    const mf = layout.elements.find((e) => e.type === "mapFrame" && e.page_id === page.id && e.state?.visible !== false);
    if (!mf) return null;
    const glMap = L()?.mapFrameRenderers?.get?.(mf.id)?.glMap;
    const b = glMap?.getBounds?.();
    if (!b) return null;
    return {
      minX: b.getWest(),
      minY: b.getSouth(),
      maxX: b.getEast(),
      maxY: b.getNorth(),
      crs: "EPSG:4326",
      frameMm: {
        x: Number(mf.geometry.x_mm) || 0,
        y: Number(mf.geometry.y_mm) || 0,
        w: Number(mf.geometry.width_mm) || 0,
        h: Number(mf.geometry.height_mm) || 0,
      },
      pageMm: {
        w: Number(page.width_mm) || 297,
        h: Number(page.height_mm) || 210,
      },
    };
  }

  async function executeExport() {
    if (isExporting) return;
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const pages = getTargetPages(layout, currentScope);
    if (!pages.length) {
      api.toast("没有可导出的页面", true);
      return;
    }

    isExporting = true;
    lastResult = null;
    renderExportPanel("正在采集高精度画布与矢量图层...");

    try {
      const pagePayloads = [];
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        renderExportPanel(`正在渲染第 ${i + 1} / ${pages.length} 页（${currentDpi} DPI）...`);
        const item = {
          name: page.name,
          width_mm: page.width_mm,
          height_mm: page.height_mm,
        };
        if (currentFormat === "svg") {
          await waitForMapFrames(layout, page);
          item.svg = buildPageSvg(layout, page);
        } else {
          const { pngDataUrl, jpegDataUrl } = await rasterizePage(layout, page, currentDpi);
          if (currentFormat === "pdf" || currentFormat === "jpg") {
            item.jpegDataUrl = jpegDataUrl;
          } else {
            item.imageDataUrl = pngDataUrl;
          }
          if (currentFormat === "pdf" && currentVectorOverlay) {
            item.vectorOps = collectPageVectorOps(layout, page);
          }
          if ((currentFormat === "pdf" || currentFormat === "tiff") && currentGeoref) {
            const gb = collectPrimaryGeoBounds(layout, page);
            if (gb) item.geoBounds = gb;
          }
        }
        pagePayloads.push(item);
      }

      renderExportPanel("正在生成最终输出文件...");
      const reqPayload = {
        format: currentFormat,
        dpi: currentDpi,
        layoutName: layout.name,
        savePath: currentSavePath.trim(),
        georeferenced: currentGeoref && (currentFormat === "pdf" || currentFormat === "tiff"),
        vectorOverlay: currentVectorOverlay && currentFormat === "pdf",
        tiling: (currentFormat === "pdf" && currentTilingEnabled)
          ? { enabled: true, tilePaper: currentTilePaper, overlapMm: currentTileOverlap, cropMarks: true }
          : null,
        pages: pagePayloads,
      };
      let data;
      if (typeof window.GWSystem?.api === "function") {
        data = await window.GWSystem.api("/api/layout/export", { method: "POST", data: reqPayload });
      } else {
        const resp = await fetch("/api/layout/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reqPayload),
        });
        data = await resp.json();
        if (!resp.ok) throw new Error(data?.error || `导出失败 (HTTP ${resp.status})`);
      }
      if (!data?.ok) {
        throw new Error(data?.error || "导出失败");
      }
      lastResult = data;
      const kb = (Number(data.bytes || 0) / 1024).toFixed(1);
      api.toast(`导出成功：${data.primaryFile}（${kb} KB）`);
    } catch (err) {
      lastResult = { ok: false, error: String(err?.message || err) };
      api.toast(`导出失败：${lastResult.error}`, true);
    } finally {
      isExporting = false;
      renderExportPanel();
    }
  }

  async function printLayout(scope = "current") {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const pages = getTargetPages(layout, scope);
    if (!pages.length) return;

    api.toast("正在准备高精度打印页面...");
    try {
      const rendered = [];
      for (const page of pages) {
        const { pngDataUrl } = await rasterizePage(layout, page, 300);
        rendered.push({ page, dataUrl: pngDataUrl });
      }
      const first = rendered[0].page;
      const iframe = document.createElement("iframe");
      iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument;
      doc.open();
      doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escXml(layout.name)}</title><style>
        @page { size: ${first.width_mm}mm ${first.height_mm}mm; margin: 0; }
        html, body { margin: 0; padding: 0; background: #fff; }
        .gw-print-page { width: ${first.width_mm}mm; height: ${first.height_mm}mm; page-break-after: always; overflow: hidden; }
        .gw-print-page:last-child { page-break-after: auto; }
        .gw-print-page img { width: 100%; height: 100%; display: block; object-fit: contain; }
      </style></head><body>
        ${rendered.map((r) => `<div class="gw-print-page"><img src="${r.dataUrl}"/></div>`).join("")}
      </body></html>`);
      doc.close();
      const imgs = [...doc.querySelectorAll("img")];
      await Promise.all(imgs.map((im) => im.complete ? Promise.resolve() : new Promise((r) => { im.onload = r; im.onerror = r; })));
      setTimeout(() => {
        try {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
        } finally {
          setTimeout(() => iframe.remove(), 3000);
        }
      }, 120);
    } catch (err) {
      api.toast(`打印准备失败：${err?.message || err}`, true);
    }
  }

  function renderExportPanel(progressText = "") {
    const host = document.getElementById("inspector-body");
    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!host) return;
    if (!layout) {
      host.innerHTML = `<div class="gw-rdock-empty">请先新建或打开一个布局视图</div>`;
      return;
    }
    const activePage = layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
    const wMm = Number(activePage?.width_mm) || 297;
    const hMm = Number(activePage?.height_mm) || 210;
    const pxW = Math.min(MAX_CANVAS_SIDE, Math.round((wMm / MM_PER_INCH) * currentDpi));
    const pxH = Math.min(MAX_CANVAS_SIDE, Math.round((hMm / MM_PER_INCH) * currentDpi));

    const resultHtml = lastResult
      ? (lastResult.ok
        ? `<div style="margin-top:10px;padding:8px 10px;border-radius:7px;background:#f0fdf4;border:1px solid #86efac;color:#166534;font-size:12px;word-break:break-all;">
            <b>✓ 导出完成</b>（${lastResult.pageCount} 页 · ${(lastResult.bytes / 1024).toFixed(1)} KB）<br/>
            <span style="color:#15803d;">${escXml(lastResult.primaryFile)}</span>
           </div>`
        : `<div style="margin-top:10px;padding:8px 10px;border-radius:7px;background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;font-size:12px;">
            <b>导出失败：</b>${escXml(lastResult.error)}
           </div>`)
      : "";

    host.innerHTML = `
      <div class="gw-insp-panel" id="gw-rdock-export">
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">输出规格</span>
            <span class="gw-insp-badge">${escXml(layout.name)}</span>
          </div>
          <div class="gw-insp-field">
            <label>导出格式</label>
            <select name="exp_format">
              <option value="pdf"${currentFormat === "pdf" ? " selected" : ""}>PDF 多页印刷文档 (.pdf)</option>
              <option value="png"${currentFormat === "png" ? " selected" : ""}>高清无损图片 (.png)</option>
              <option value="jpg"${currentFormat === "jpg" ? " selected" : ""}>高清印刷图片 (.jpg)</option>
              <option value="tiff"${currentFormat === "tiff" ? " selected" : ""}>高精无损影像 (.tiff)</option>
              <option value="svg"${currentFormat === "svg" ? " selected" : ""}>矢量图形 (.svg)</option>
            </select>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field">
              <label>页面范围</label>
              <select name="exp_scope">
                <option value="current"${currentScope === "current" ? " selected" : ""}>当前页（${escXml(activePage?.name || "第 1 页")}）</option>
                <option value="all"${currentScope === "all" ? " selected" : ""}>全部页面（共 ${layout.pages.length} 页）</option>
              </select>
            </div>
            <div class="gw-insp-field">
              <label>分辨率 (DPI)</label>
              <select name="exp_dpi"${currentFormat === "svg" ? " disabled" : ""}>
                <option value="150"${currentDpi === 150 ? " selected" : ""}>150 DPI（预览）</option>
                <option value="300"${currentDpi === 300 ? " selected" : ""}>300 DPI（印刷）</option>
                <option value="600"${currentDpi === 600 ? " selected" : ""}>600 DPI（出版）</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-meta-box">
            <div class="gw-insp-meta-item"><span>物理纸张</span><b>${wMm} × ${hMm} mm</b></div>
            <div class="gw-insp-meta-item"><span>输出精度</span><b>${currentFormat === "svg" ? "无限矢量" : `${pxW} × ${pxH} px`}</b></div>
          </div>
        </div>

        ${(currentFormat === "pdf" || currentFormat === "tiff") ? `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">专业出版与空间参考</span></div>
          ${currentFormat === "pdf" ? `<label class="gw-insp-check"><input type="checkbox" name="exp_vec"${currentVectorOverlay ? " checked" : ""}/> 叠加真矢量图廓与图形线框</label>` : ""}
          <label class="gw-insp-check"><input type="checkbox" name="exp_georef"${currentGeoref ? " checked" : ""}/> 写入地理空间参考（${currentFormat === "pdf" ? "GeoPDF" : "GeoTIFF"} · EPSG:4326）</label>
          ${currentFormat === "pdf" ? `
            <label class="gw-insp-check"><input type="checkbox" name="exp_tiling"${currentTilingEnabled ? " checked" : ""}/> 大幅面自动拼页 PDF（含裁剪十字线）</label>
            ${currentTilingEnabled ? `
              <div class="gw-insp-row2" style="margin-top:4px;">
                <div class="gw-insp-field"><label>拼页纸张</label>
                  <select name="exp_tile_paper">
                    <option value="A4_L"${currentTilePaper === "A4_L" ? " selected" : ""}>A4 横向</option>
                    <option value="A4"${currentTilePaper === "A4" ? " selected" : ""}>A4 纵向</option>
                    <option value="A3_L"${currentTilePaper === "A3_L" ? " selected" : ""}>A3 横向</option>
                    <option value="A3"${currentTilePaper === "A3" ? " selected" : ""}>A3 纵向</option>
                  </select>
                </div>
                <div class="gw-insp-field"><label>重叠区 (mm)</label><input type="number" name="exp_tile_overlap" min="0" max="40" value="${currentTileOverlap}"/></div>
              </div>
            ` : ""}
          ` : ""}
        </div>` : ""}

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">保存位置与执行</span></div>
          <div class="gw-insp-field">
            <label>输出文件路径（留空则自动存入 output 目录）</label>
            <div class="gw-insp-path-row">
              <input type="text" name="exp_path" value="${escXml(currentSavePath)}" placeholder="自动生成输出路径..."/>
              <button type="button" data-exp-browse="1">浏览…</button>
            </div>
          </div>
          <div class="gw-insp-btn-row">
            <button type="button" class="is-primary" data-exp-run="1"${isExporting ? " disabled" : ""}>${isExporting ? "正在导出..." : "立即导出"}</button>
            <button type="button" data-exp-print="1"${isExporting ? " disabled" : ""}>直接打印</button>
          </div>
          ${progressText ? `<div class="gw-insp-hint" style="color:var(--gw-brand,#0f6cbd);font-weight:600;">${escXml(progressText)}</div>` : ""}
          ${resultHtml}
        </div>
      </div>
    `;

    const root = host.querySelector("#gw-rdock-export");
    root.querySelector('[name="exp_format"]')?.addEventListener("change", (e) => {
      currentFormat = e.target.value;
      if (currentSavePath) {
        currentSavePath = currentSavePath.replace(/\.[^.\\/]+$/, "." + currentFormat);
      }
      renderExportPanel();
    });
    root.querySelector('[name="exp_scope"]')?.addEventListener("change", (e) => {
      currentScope = e.target.value;
    });
    root.querySelector('[name="exp_dpi"]')?.addEventListener("change", (e) => {
      currentDpi = Number(e.target.value) || 300;
      renderExportPanel();
    });
    root.querySelector('[name="exp_path"]')?.addEventListener("input", (e) => {
      currentSavePath = e.target.value;
    });
    root.querySelector('[data-exp-browse]')?.addEventListener("click", pickExportPath);
    root.querySelector('[data-exp-run]')?.addEventListener("click", executeExport);
    root.querySelector('[data-exp-print]')?.addEventListener("click", () => printLayout(currentScope));
    root.querySelector('[name="exp_vec"]')?.addEventListener("change", (e) => { currentVectorOverlay = e.target.checked; });
    root.querySelector('[name="exp_georef"]')?.addEventListener("change", (e) => { currentGeoref = e.target.checked; });
    root.querySelector('[name="exp_tiling"]')?.addEventListener("change", (e) => { currentTilingEnabled = e.target.checked; renderExportPanel(); });
    root.querySelector('[name="exp_tile_paper"]')?.addEventListener("change", (e) => { currentTilePaper = e.target.value; });
    root.querySelector('[name="exp_tile_overlap"]')?.addEventListener("change", (e) => { currentTileOverlap = Math.max(0, Math.min(40, Number(e.target.value) || 10)); });
  }

  function registerExportPanel() {
    if (!window.GWRightDock?.register) return false;
    window.GWRightDock.register({
      id: "layout-export",
      title: "输出导出",
      desc: "高精度多页 PDF、高 DPI 图片、矢量 SVG 导出与物理打印",
      onRender: () => renderExportPanel(),
    });
    return true;
  }

  function openExportPanel(format = "pdf") {
    const api = L();
    if (!api?.requireActiveLayout?.()) return false;
    currentFormat = format;
    lastResult = null;
    registerExportPanel();
    if (window.GWRightDock?.openPanel) {
      window.GWRightDock.openPanel("layout-export");
      return true;
    }
    return false;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", registerExportPanel, { once: true });
  } else {
    registerExportPanel();
  }

  window.GWLayoutM4 = Object.freeze({
    openExportPanel,
    executeExport,
    printLayout,
    buildPageSvg,
    rasterizePage,
    waitForMapFrames,
  });
})();
