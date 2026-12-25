/* GeoWorkspaceStudio Unified Visual Color Picker (GWColorPicker v2)
 * - Supports HSV visual area, Hue bar, Alpha opacity bar, HEX/RGB & CMYK (0-100%) two-way editing,
 *   and industry-standard swatch presets (常用 / 纸张 / 国土三调 / 规划标准).
 * - Automatically upgrades all native <input type="color"> across the entire app to a consistent floating visual picker.
 */
(() => {
  "use strict";
  if (window.GWColorPicker && window.GWColorPicker.__v2) return;

  const DEFAULT_SWATCHES = [
    "#ffffff", "#f8fafc", "#e2e8f0", "#94a3b8", "#475569", "#1e293b", "#0f172a",
    "#0f6cbd", "#0284c7", "#0d9488", "#16a34a", "#d97706", "#dc2626", "#7c3aed",
  ];

  const PAPER_SWATCHES = [
    "#ffffff", "#fffdf7", "#f8f4e8", "#f1f5f9", "#e2e8f0", "#edf2f7", "#ecfeff",
    "#f0fdf4", "#fefce8", "#fdf2f8", "#cbd5e1", "#334155", "#0f172a", "#020617",
  ];

  // 国土三调/地籍常用标准色板（耕地、园地、林地、草地、建设用地、水系、交通等）
  const LAND_SURVEY_SWATCHES = [
    "#f5f199", "#e8c488", "#6fb353", "#408f3d", "#b5dc8d", "#d2e89d", "#a6d8f5",
    "#63b3e3", "#e68a8a", "#d95f5f", "#c97cb8", "#b3b3b3", "#d4a678", "#262626",
  ];

  // 国土空间规划常用色板（居住、商业、工业、绿地、公服、生态红线、永久基本农田等）
  const PLANNING_SWATCHES = [
    "#fff275", "#ff9900", "#ff4d4f", "#c47e5a", "#a0522d", "#52c41a", "#95de64",
    "#1890ff", "#69c0ff", "#722ed1", "#eb2f96", "#faad14", "#8c8c8c", "#141414",
  ];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function parseColor(val, fallback = "#0f6cbd") {
    if (!val || val === "transparent" || val === "none") {
      if (val === "transparent" || val === "none") {
        return { r: 255, g: 255, b: 255, a: 0, isTransparent: true };
      }
      val = fallback;
    }
    const s = String(val).trim();
    const rgbaMatch = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (rgbaMatch) {
      const r = clamp(Math.round(Number(rgbaMatch[1]) || 0), 0, 255);
      const g = clamp(Math.round(Number(rgbaMatch[2]) || 0), 0, 255);
      const b = clamp(Math.round(Number(rgbaMatch[3]) || 0), 0, 255);
      let a = 1;
      if (rgbaMatch[4] !== undefined) {
        a = rgbaMatch[4].endsWith("%")
          ? clamp(parseFloat(rgbaMatch[4]) / 100, 0, 1)
          : clamp(parseFloat(rgbaMatch[4]), 0, 1);
      }
      return { r, g, b, a, isTransparent: a <= 0.001 };
    }
    let hex = s.startsWith("#") ? s : "#" + s;
    if (/^#[0-9a-fA-F]{3}$/.test(hex)) {
      hex = "#" + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3];
    }
    if (/^#[0-9a-fA-F]{8}$/.test(hex)) {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      const a = Math.round((parseInt(hex.slice(7, 9), 16) / 255) * 100) / 100;
      return { r, g, b, a, isTransparent: a <= 0.001 };
    }
    if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(1, 3), 16),
        g: parseInt(hex.slice(3, 5), 16),
        b: parseInt(hex.slice(5, 7), 16),
        a: 1,
        isTransparent: false,
      };
    }
    if (fallback && fallback !== val) return parseColor(fallback, "#0f6cbd");
    return { r: 15, g: 108, b: 189, a: 1, isTransparent: false };
  }

  function rgbToHex(r, g, b) {
    const to2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
    return "#" + to2(r) + to2(g) + to2(b);
  }

  function formatColor(r, g, b, a, allowTransparent) {
    const alpha = clamp(Math.round(a * 100) / 100, 0, 1);
    if (alpha <= 0.001 && allowTransparent) return "transparent";
    if (alpha >= 0.999) return rgbToHex(r, g, b);
    return `rgba(${clamp(Math.round(r), 0, 255)}, ${clamp(Math.round(g), 0, 255)}, ${clamp(Math.round(b), 0, 255)}, ${alpha})`;
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    const s = max === 0 ? 0 : d / max;
    const v = max;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h, s, v };
  }

  function hsvToRgb(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; b = 0; }
    else if (h < 120) { r = x; g = c; b = 0; }
    else if (h < 180) { r = 0; g = c; b = x; }
    else if (h < 240) { r = 0; g = x; b = c; }
    else if (h < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return {
      r: Math.round((r + m) * 255),
      g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255),
    };
  }

  function rgbToCmyk(r, g, b) {
    const rn = clamp(r, 0, 255) / 255;
    const gn = clamp(g, 0, 255) / 255;
    const bn = clamp(b, 0, 255) / 255;
    const k = 1 - Math.max(rn, gn, bn);
    if (k >= 0.9999) return { c: 0, m: 0, y: 0, k: 100 };
    const c = ((1 - rn - k) / (1 - k)) * 100;
    const m = ((1 - gn - k) / (1 - k)) * 100;
    const y = ((1 - bn - k) / (1 - k)) * 100;
    return {
      c: Math.round(clamp(c, 0, 100)),
      m: Math.round(clamp(m, 0, 100)),
      y: Math.round(clamp(y, 0, 100)),
      k: Math.round(clamp(k * 100, 0, 100)),
    };
  }

  function cmykToRgb(c, m, y, k) {
    const cn = clamp(Number(c) || 0, 0, 100) / 100;
    const mn = clamp(Number(m) || 0, 0, 100) / 100;
    const yn = clamp(Number(y) || 0, 0, 100) / 100;
    const kn = clamp(Number(k) || 0, 0, 100) / 100;
    return {
      r: Math.round(255 * (1 - cn) * (1 - kn)),
      g: Math.round(255 * (1 - mn) * (1 - kn)),
      b: Math.round(255 * (1 - yn) * (1 - kn)),
    };
  }

  function mountInline(container, opts = {}) {
    if (!container) return null;
    const baseSwatches = Array.isArray(opts.swatches) && opts.swatches.length ? opts.swatches : DEFAULT_SWATCHES;
    const allowTransparent = Boolean(opts.allowTransparent);
    const allowAlpha = opts.allowAlpha !== undefined ? Boolean(opts.allowAlpha) : allowTransparent;
    const compact = Boolean(opts.compact);
    const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
    const onCommit = typeof opts.onCommit === "function" ? opts.onCommit : null;

    const parsed = parseColor(opts.value, "#ffffff");
    let rgb = { r: parsed.r, g: parsed.g, b: parsed.b };
    let alpha = allowAlpha ? parsed.a : (parsed.isTransparent && allowTransparent ? 0 : 1);
    let isTransparent = allowTransparent && (parsed.isTransparent || alpha <= 0.001);
    let hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    let currentValue = formatColor(rgb.r, rgb.g, rgb.b, isTransparent ? 0 : alpha, allowTransparent);
    let inputMode = "rgb"; // "rgb" | "cmyk"
    let activePalette = "default";

    const PALETTES = {
      default: { label: "常用", colors: baseSwatches },
      land: { label: "三调", colors: LAND_SURVEY_SWATCHES },
      plan: { label: "规划", colors: PLANNING_SWATCHES },
    };

    const root = document.createElement("div");
    root.className = "gw-cp" + (compact ? " gw-cp-compact" : "");

    const svEl = document.createElement("div");
    svEl.className = "gw-cp-sv";
    svEl.innerHTML = `<div class="gw-cp-sv-white"></div><div class="gw-cp-sv-black"></div><div class="gw-cp-sv-thumb"></div>`;
    const svThumb = svEl.querySelector(".gw-cp-sv-thumb");

    const hueRow = document.createElement("div");
    hueRow.className = "gw-cp-hue-row";
    hueRow.innerHTML = `
      <div class="gw-cp-preview"><div class="gw-cp-preview-fill"></div></div>
      <div class="gw-cp-sliders">
        <div class="gw-cp-hue"><div class="gw-cp-hue-thumb"></div></div>
        ${allowAlpha ? `<div class="gw-cp-alpha"><div class="gw-cp-alpha-grad"></div><div class="gw-cp-alpha-thumb"></div></div>` : ""}
      </div>
    `;
    const previewFill = hueRow.querySelector(".gw-cp-preview-fill");
    const hueEl = hueRow.querySelector(".gw-cp-hue");
    const hueThumb = hueRow.querySelector(".gw-cp-hue-thumb");
    const alphaEl = hueRow.querySelector(".gw-cp-alpha");
    const alphaGrad = hueRow.querySelector(".gw-cp-alpha-grad");
    const alphaThumb = hueRow.querySelector(".gw-cp-alpha-thumb");

    // Mode bar: RGB / CMYK + Alpha %
    const modeRow = document.createElement("div");
    modeRow.className = "gw-cp-mode-row";
    modeRow.innerHTML = `
      <div class="gw-cp-mode-tabs">
        <button type="button" class="gw-cp-mode-btn is-active" data-mode="rgb">RGB</button>
        <button type="button" class="gw-cp-mode-btn" data-mode="cmyk">CMYK</button>
      </div>
      ${allowAlpha ? `<label class="gw-cp-alpha-pct"><span>不透明</span><input type="number" data-cp="a" min="0" max="100"/><span>%</span></label>` : `<span class="gw-cp-mode-hint" data-cp="cmyk-preview"></span>`}
    `;
    const alphaPctInput = modeRow.querySelector('[data-cp="a"]');
    const cmykHintEl = modeRow.querySelector('[data-cp="cmyk-preview"]');

    const fieldsRgb = document.createElement("div");
    fieldsRgb.className = "gw-cp-fields";
    fieldsRgb.innerHTML = `
      <label class="gw-cp-field"><input type="text" data-cp="hex" maxlength="11"/><span>HEX</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="r" min="0" max="255"/><span>R</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="g" min="0" max="255"/><span>G</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="b" min="0" max="255"/><span>B</span></label>
    `;
    const hexInput = fieldsRgb.querySelector('[data-cp="hex"]');
    const rInput = fieldsRgb.querySelector('[data-cp="r"]');
    const gInput = fieldsRgb.querySelector('[data-cp="g"]');
    const bInput = fieldsRgb.querySelector('[data-cp="b"]');

    const fieldsCmyk = document.createElement("div");
    fieldsCmyk.className = "gw-cp-fields gw-cp-fields-cmyk";
    fieldsCmyk.style.display = "none";
    fieldsCmyk.innerHTML = `
      <label class="gw-cp-field"><input type="number" data-cp="c" min="0" max="100"/><span>C%</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="m" min="0" max="100"/><span>M%</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="y" min="0" max="100"/><span>Y%</span></label>
      <label class="gw-cp-field"><input type="number" data-cp="k" min="0" max="100"/><span>K%</span></label>
    `;
    const cInput = fieldsCmyk.querySelector('[data-cp="c"]');
    const mInput = fieldsCmyk.querySelector('[data-cp="m"]');
    const yInput = fieldsCmyk.querySelector('[data-cp="y"]');
    const kInput = fieldsCmyk.querySelector('[data-cp="k"]');

    // Swatch palette selector + swatches grid
    const palHeader = document.createElement("div");
    palHeader.className = "gw-cp-pal-tabs";
    palHeader.innerHTML = Object.entries(PALETTES).map(([key, p]) =>
      `<button type="button" class="gw-cp-pal-btn${key === activePalette ? " is-active" : ""}" data-pal="${key}">${p.label}</button>`
    ).join("");

    const swEl = document.createElement("div");
    swEl.className = "gw-cp-swatches";
    let swBtns = [];

    function renderSwatches() {
      swEl.innerHTML = "";
      const list = PALETTES[activePalette]?.colors || baseSwatches;
      const swList = allowTransparent
        ? ["transparent", ...list.filter((c) => c !== "transparent").slice(0, 13)]
        : list.slice(0, 14);
      swBtns = swList.map((col) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gw-cp-swatch" + (col === "transparent" ? " is-transparent" : "");
        if (col !== "transparent") btn.style.background = col;
        btn.title = col === "transparent" ? "无填充（透明）" : col;
        btn.dataset.color = col;
        btn.addEventListener("click", () => {
          setValue(col, true, true);
        });
        swEl.appendChild(btn);
        return btn;
      });
    }

    palHeader.addEventListener("click", (ev) => {
      const btn = ev.target?.closest?.(".gw-cp-pal-btn");
      if (!btn) return;
      activePalette = btn.dataset.pal || "default";
      palHeader.querySelectorAll(".gw-cp-pal-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderSwatches();
      syncUI();
    });

    modeRow.querySelectorAll(".gw-cp-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        inputMode = btn.dataset.mode === "cmyk" ? "cmyk" : "rgb";
        modeRow.querySelectorAll(".gw-cp-mode-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
        fieldsRgb.style.display = inputMode === "rgb" ? "" : "none";
        fieldsCmyk.style.display = inputMode === "cmyk" ? "" : "none";
        syncUI();
      });
    });

    renderSwatches();
    root.append(svEl, hueRow, modeRow, fieldsRgb, fieldsCmyk, palHeader, swEl);
    container.innerHTML = "";
    container.appendChild(root);

    function syncUI() {
      const pureRgb = hsvToRgb(hsv.h, 1, 1);
      const hex6 = rgbToHex(rgb.r, rgb.g, rgb.b);
      svEl.style.backgroundColor = rgbToHex(pureRgb.r, pureRgb.g, pureRgb.b);
      svThumb.style.left = `${(hsv.s * 100).toFixed(2)}%`;
      svThumb.style.top = `${((1 - hsv.v) * 100).toFixed(2)}%`;
      hueThumb.style.left = `${((hsv.h / 360) * 100).toFixed(2)}%`;
      if (alphaGrad && alphaThumb) {
        alphaGrad.style.background = `linear-gradient(90deg, rgba(${rgb.r},${rgb.g},${rgb.b},0) 0%, rgba(${rgb.r},${rgb.g},${rgb.b},1) 100%)`;
        alphaThumb.style.left = `${(clamp(alpha, 0, 1) * 100).toFixed(2)}%`;
      }
      previewFill.style.background = isTransparent ? "transparent" : currentValue;
      if (document.activeElement !== hexInput) hexInput.value = isTransparent ? "transparent" : hex6;
      if (document.activeElement !== rInput) rInput.value = String(rgb.r);
      if (document.activeElement !== gInput) gInput.value = String(rgb.g);
      if (document.activeElement !== bInput) bInput.value = String(rgb.b);
      const cmyk = rgbToCmyk(rgb.r, rgb.g, rgb.b);
      if (document.activeElement !== cInput) cInput.value = String(cmyk.c);
      if (document.activeElement !== mInput) mInput.value = String(cmyk.m);
      if (document.activeElement !== yInput) yInput.value = String(cmyk.y);
      if (document.activeElement !== kInput) kInput.value = String(cmyk.k);
      if (alphaPctInput && document.activeElement !== alphaPctInput) {
        alphaPctInput.value = String(Math.round(clamp(alpha, 0, 1) * 100));
      }
      if (cmykHintEl) {
        cmykHintEl.textContent = `C${cmyk.c} M${cmyk.m} Y${cmyk.y} K${cmyk.k}`;
      }
      swBtns.forEach((b) => {
        const dc = b.dataset.color.toLowerCase();
        b.classList.toggle("is-active", (isTransparent && dc === "transparent") || (!isTransparent && alpha >= 0.999 && dc === hex6.toLowerCase()));
      });
    }

    function emit(commit = false) {
      onChange(currentValue);
      if (commit && onCommit) onCommit(currentValue);
    }

    function setValue(val, notify = false, commit = false) {
      if ((val === "transparent" || val === "none") && allowTransparent) {
        isTransparent = true;
        alpha = 0;
        currentValue = "transparent";
        syncUI();
        if (notify) emit(commit);
        return;
      }
      const p = parseColor(val, rgbToHex(rgb.r, rgb.g, rgb.b));
      rgb = { r: p.r, g: p.g, b: p.b };
      alpha = allowAlpha ? p.a : 1;
      isTransparent = allowTransparent && alpha <= 0.001;
      hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      currentValue = formatColor(rgb.r, rgb.g, rgb.b, isTransparent ? 0 : alpha, allowTransparent);
      syncUI();
      if (notify) emit(commit);
    }

    function updateFromHsv(notify = true, commit = false) {
      if (isTransparent) {
        isTransparent = false;
        if (alpha <= 0.001) alpha = 1;
      }
      rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
      currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
      syncUI();
      if (notify) emit(commit);
    }

    function bindDrag(el, onMove) {
      if (!el) return;
      const handle = (ev, commit = false) => {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
        const y = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
        onMove(x, y, commit);
      };
      el.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        el.setPointerCapture?.(ev.pointerId);
        handle(ev, false);
        const move = (e) => handle(e, false);
        const up = (e) => {
          el.releasePointerCapture?.(e.pointerId);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          handle(e, true);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      });
    }

    bindDrag(svEl, (x, y, commit) => {
      hsv.s = x;
      hsv.v = 1 - y;
      updateFromHsv(true, commit);
    });

    bindDrag(hueEl, (x, _y, commit) => {
      hsv.h = x * 360;
      updateFromHsv(true, commit);
    });

    if (alphaEl) {
      bindDrag(alphaEl, (x, _y, commit) => {
        alpha = Math.round(x * 100) / 100;
        isTransparent = allowTransparent && alpha <= 0.001;
        currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
        syncUI();
        emit(commit);
      });
    }

    if (alphaPctInput) {
      alphaPctInput.addEventListener("change", () => {
        alpha = clamp((Number(alphaPctInput.value) || 0) / 100, 0, 1);
        isTransparent = allowTransparent && alpha <= 0.001;
        currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
        syncUI();
        emit(true);
      });
    }

    hexInput.addEventListener("change", () => {
      const v = hexInput.value.trim();
      if (v === "transparent" && allowTransparent) {
        setValue("transparent", true, true);
        return;
      }
      if (/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?([0-9a-fA-F]{2})?$/.test(v)) {
        const p = parseColor(v, rgbToHex(rgb.r, rgb.g, rgb.b));
        rgb = { r: p.r, g: p.g, b: p.b };
        if (v.replace("#", "").length === 8 && allowAlpha) alpha = p.a;
        else if (isTransparent) { isTransparent = false; alpha = 1; }
        hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
        syncUI();
        emit(true);
      } else {
        syncUI();
      }
    });

    [rInput, gInput, bInput].forEach((inp) => {
      inp.addEventListener("change", () => {
        rgb = {
          r: clamp(Number(rInput.value) || 0, 0, 255),
          g: clamp(Number(gInput.value) || 0, 0, 255),
          b: clamp(Number(bInput.value) || 0, 0, 255),
        };
        if (isTransparent) { isTransparent = false; alpha = 1; }
        hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
        syncUI();
        emit(true);
      });
    });

    [cInput, mInput, yInput, kInput].forEach((inp) => {
      inp.addEventListener("change", () => {
        rgb = cmykToRgb(cInput.value, mInput.value, yInput.value, kInput.value);
        if (isTransparent) { isTransparent = false; alpha = 1; }
        hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        currentValue = formatColor(rgb.r, rgb.g, rgb.b, alpha, allowTransparent);
        syncUI();
        emit(true);
      });
    });

    syncUI();
    return {
      setValue: (v) => setValue(v, false, false),
      getValue: () => currentValue,
      destroy: () => { container.innerHTML = ""; },
    };
  }

  /* Global Floating Popover for all <input type="color"> across the entire app */
  let activePopover = null;
  let activeAnchor = null;

  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    activeAnchor = null;
  }

  function openPopoverForInput(inputEl, title = "选择颜色") {
    if (!inputEl) return;
    if (activeAnchor === inputEl && activePopover) {
      closePopover();
      return;
    }
    closePopover();
    activeAnchor = inputEl;

    const pop = document.createElement("div");
    pop.className = "gw-cp-popover";
    pop.innerHTML = `<div class="gw-cp-popover-head"><span>${title}</span><button type="button" class="gw-cp-popover-close" aria-label="关闭">×</button></div><div class="gw-cp-popover-body"></div>`;
    pop.querySelector(".gw-cp-popover-close").addEventListener("click", closePopover);
    document.body.appendChild(pop);
    activePopover = pop;

    const body = pop.querySelector(".gw-cp-popover-body");
    mountInline(body, {
      value: inputEl.value || "#0f6cbd",
      swatches: DEFAULT_SWATCHES,
      allowAlpha: false,
      onChange: (hex) => {
        if (hex === "transparent") return;
        const p = parseColor(hex);
        const h6 = rgbToHex(p.r, p.g, p.b);
        if (inputEl.value.toLowerCase() !== h6.toLowerCase()) {
          inputEl.value = h6;
          inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      },
      onCommit: (hex) => {
        if (hex === "transparent") return;
        const p = parseColor(hex);
        inputEl.value = rgbToHex(p.r, p.g, p.b);
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
      },
    });

    const rect = inputEl.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + pr.width > window.innerWidth - 10) left = Math.max(10, window.innerWidth - pr.width - 10);
    if (top + pr.height > window.innerHeight - 10) top = Math.max(10, Math.min(rect.top - pr.height - 6, window.innerHeight - pr.height - 10));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  document.addEventListener("click", (ev) => {
    const inp = ev.target?.closest?.('input[type="color"]:not([data-native-color])');
    if (inp) {
      ev.preventDefault();
      ev.stopPropagation();
      const label = inp.getAttribute("aria-label") || inp.title || "选择颜色";
      openPopoverForInput(inp, label);
      return;
    }
    if (activePopover && !activePopover.contains(ev.target)) {
      closePopover();
    }
  }, true);

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && activePopover) closePopover();
  });

  window.GWColorPicker = Object.freeze({
    __v2: true,
    DEFAULT_SWATCHES,
    PAPER_SWATCHES,
    LAND_SURVEY_SWATCHES,
    PLANNING_SWATCHES,
    parseColor,
    rgbToHex,
    rgbToCmyk,
    cmykToRgb,
    mountInline,
    openPopoverForInput,
    closePopover,
  });
})();
