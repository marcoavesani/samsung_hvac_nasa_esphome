/*
 * heating-curve-card — Home Assistant Lovelace card to edit a weather
 * compensation (heating) curve point by point, by dragging the points.
 *
 * Each point is an input_number holding the flow temperature for a fixed
 * outdoor temperature. Optionally draws the heat pump's own 2-point curve
 * (e.g. Samsung EHS FSV 2011/2012/2021/2022), the band its offset can reach,
 * and the current operating point.
 *
 * Part of https://github.com/marcoavesani/samsung_hvac_nasa_esphome — MIT.
 */

const CARD_VERSION = "0.1.0";

const SVG_NS = "http://www.w3.org/2000/svg";
const VB_W = 640;
const VB_H = 340;
const PAD = { l: 44, r: 16, t: 26, b: 34 };

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function fmt(v, d = 1) {
  return v === null || v === undefined ? "–" : Number(v).toFixed(d).replace(".", ",");
}

class HeatingCurveCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._drag = null; // {index, value}
    this._pending = new Map(); // entity -> value written, until hass catches up
    this._sig = "";
  }

  static getStubConfig() {
    return {
      title: "Curva climatica",
      points: [
        { x: -10, entity: "input_number.curve_m10" },
        { x: 0, entity: "input_number.curve_p00" },
        { x: 10, entity: "input_number.curve_p10" },
        { x: 20, entity: "input_number.curve_p20" },
      ],
    };
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.points) || config.points.length < 2) {
      throw new Error("heating-curve-card: 'points' needs at least two {x, entity} items");
    }
    for (const p of config.points) {
      if (typeof p.x !== "number" || typeof p.entity !== "string") {
        throw new Error("heating-curve-card: every point needs a numeric 'x' and an 'entity'");
      }
    }
    this._config = {
      title: "",
      step: 0.5,
      y_min: null,
      y_max: null,
      shift_buttons: true,
      ...config,
      points: [...config.points].sort((a, b) => a.x - b.x),
    };
    this._built = false;
    this._sig = "";
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    const sig = this._signature();
    if (sig === this._sig && this._built) return;
    this._sig = sig;
    // Forget pending values once hass reports them.
    for (const [ent, v] of this._pending) {
      if (num(this._state(ent)) === v) this._pending.delete(ent);
    }
    if (!this._drag) this._render();
  }

  getCardSize() {
    return 6;
  }

  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 };
  }

  // ---------------------------------------------------------------- helpers
  _state(entity) {
    const s = this._hass && this._hass.states[entity];
    return s ? s.state : undefined;
  }

  _valueOf(spec) {
    // spec: number or entity id
    if (spec === undefined || spec === null) return null;
    if (typeof spec === "number") return spec;
    return num(this._state(spec));
  }

  _signature() {
    const c = this._config;
    const ents = [
      ...c.points.map((p) => p.entity),
      c.outdoor_entity,
      c.target_entity,
      c.actual_entity,
      c.offset_min,
      c.offset_max,
      ...(c.base_curve ? Object.values(c.base_curve) : []),
    ].filter((e) => typeof e === "string");
    return ents.map((e) => `${e}=${this._state(e)}`).join("|");
  }

  _points() {
    return this._config.points.map((p, i) => {
      const st = this._hass && this._hass.states[p.entity];
      let y = this._pending.has(p.entity) ? this._pending.get(p.entity) : num(st && st.state);
      if (this._drag && this._drag.index === i) y = this._drag.value;
      const attrs = (st && st.attributes) || {};
      return {
        x: p.x,
        y,
        entity: p.entity,
        min: num(attrs.min),
        max: num(attrs.max),
        name: attrs.friendly_name || p.entity,
        missing: !st,
      };
    });
  }

  _baseLine() {
    const b = this._config.base_curve;
    if (!b) return null;
    const x1 = this._valueOf(b.cold_x);
    const x2 = this._valueOf(b.warm_x);
    const y1 = this._valueOf(b.cold_y);
    const y2 = this._valueOf(b.warm_y);
    if ([x1, x2, y1, y2].some((v) => v === null) || x2 <= x1) return null;
    return (t) => (t <= x1 ? y1 : t >= x2 ? y2 : y1 + ((y2 - y1) * (t - x1)) / (x2 - x1));
  }

  _interp(pts, t) {
    const ok = pts.filter((p) => p.y !== null);
    if (ok.length < 2 || t === null) return null;
    if (t <= ok[0].x) return ok[0].y;
    if (t >= ok[ok.length - 1].x) return ok[ok.length - 1].y;
    for (let i = 0; i < ok.length - 1; i++) {
      const a = ok[i];
      const b = ok[i + 1];
      if (t >= a.x && t <= b.x) return a.y + ((b.y - a.y) * (t - a.x)) / (b.x - a.x);
    }
    return null;
  }

  _scales(pts, line, offMin, offMax) {
    const xs = pts.map((p) => p.x);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    let ys = pts.map((p) => p.y).filter((v) => v !== null);
    if (line) {
      for (const x of xs) {
        ys.push(line(x) + (offMin ?? 0), line(x) + (offMax ?? 0));
      }
    }
    if (!ys.length) ys = [20, 45];
    let yMin = this._config.y_min ?? Math.floor((Math.min(...ys) - 3) / 5) * 5;
    let yMax = this._config.y_max ?? Math.ceil((Math.max(...ys) + 3) / 5) * 5;
    if (yMax - yMin < 10) yMax = yMin + 10;
    const W = VB_W - PAD.l - PAD.r;
    const H = VB_H - PAD.t - PAD.b;
    return {
      xMin,
      xMax,
      yMin,
      yMax,
      sx: (x) => PAD.l + ((x - xMin) / (xMax - xMin)) * W,
      sy: (y) => PAD.t + (1 - (y - yMin) / (yMax - yMin)) * H,
      iy: (py) => yMin + (1 - (py - PAD.t) / H) * (yMax - yMin),
    };
  }

  // ---------------------------------------------------------------- render
  _build() {
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { padding: 12px 12px 8px; }
        .head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
        .title { font-size: 1.15em; font-weight: 500; color: var(--primary-text-color); }
        .info { font-size: 0.85em; color: var(--secondary-text-color); }
        svg { width: 100%; height: auto; display: block; touch-action: none; user-select: none; }
        .grid { stroke: var(--divider-color, #ddd); stroke-width: 1; }
        .axis-label { fill: var(--secondary-text-color); font-size: 11px; }
        .band { fill: var(--primary-color); opacity: 0.08; }
        .base { stroke: var(--secondary-text-color); stroke-width: 1.5; stroke-dasharray: 5 4; fill: none; }
        .curve { stroke: var(--primary-color); stroke-width: 2.5; fill: none; }
        .pt { fill: var(--card-background-color, #fff); stroke: var(--primary-color); stroke-width: 2.5; cursor: ns-resize; }
        .pt.out { stroke: var(--warning-color, #ff9800); }
        .pt:focus { outline: none; stroke-width: 4; }
        .pt.drag { fill: var(--primary-color); }
        .hit { fill: transparent; cursor: ns-resize; }
        .val { fill: var(--primary-text-color); font-size: 11px; font-weight: 500; text-anchor: middle; pointer-events: none; }
        .val.out { fill: var(--warning-color, #ff9800); }
        .now { stroke: var(--accent-color, #ff5722); stroke-width: 1.2; stroke-dasharray: 3 3; }
        .now-dot { fill: var(--accent-color, #ff5722); }
        .act-dot { fill: none; stroke: var(--accent-color, #ff5722); stroke-width: 2; }
        .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 0.8em; color: var(--secondary-text-color); margin-top: 2px; }
        .legend span { display: inline-flex; align-items: center; gap: 5px; }
        .sw { width: 16px; height: 0; border-top: 2.5px solid var(--primary-color); }
        .sw.base { border-top: 1.5px dashed var(--secondary-text-color); }
        .sw.band { height: 9px; border: none; background: var(--primary-color); opacity: 0.18; }
        .sw.now { width: 8px; height: 8px; border: none; border-radius: 50%; background: var(--accent-color, #ff5722); }
        .actions { display: flex; gap: 6px; align-items: center; margin-top: 6px; font-size: 0.85em; color: var(--secondary-text-color); }
        button { font: inherit; border: 1px solid var(--divider-color, #ccc); background: none; color: var(--primary-text-color);
                 border-radius: 6px; padding: 2px 10px; cursor: pointer; }
        button:hover { background: var(--secondary-background-color, #eee); }
        .warn { color: var(--warning-color, #ff9800); font-size: 0.85em; margin-top: 4px; }
      </style>
      <ha-card>
        <div class="head"><div class="title"></div><div class="info"></div></div>
        <svg viewBox="0 0 ${VB_W} ${VB_H}" role="img"></svg>
        <div class="legend"></div>
        <div class="actions"></div>
        <div class="warn"></div>
      </ha-card>`;
    this._svg = root.querySelector("svg");
    this._built = true;
  }

  _el(tag, attrs, parent) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }

  _render() {
    if (!this._hass || !this._config) return;
    if (!this._built) this._build();
    const c = this._config;
    const root = this.shadowRoot;
    const svg = this._svg;
    // Keep keyboard focus on the same point across redraws (hass updates too).
    const focused = root.activeElement && root.activeElement.dataset ? root.activeElement.dataset.index : undefined;
    svg.innerHTML = "";

    const pts = this._points();
    const line = this._baseLine();
    const offMin = this._valueOf(c.offset_min);
    const offMax = this._valueOf(c.offset_max);
    const sc = this._scales(pts, line, offMin, offMax);
    this._sc = sc;

    // grid + axes
    for (let y = Math.ceil(sc.yMin / 5) * 5; y <= sc.yMax; y += 5) {
      this._el("line", { x1: PAD.l, x2: VB_W - PAD.r, y1: sc.sy(y), y2: sc.sy(y), class: "grid" }, svg);
      const t = this._el("text", { x: PAD.l - 6, y: sc.sy(y) + 4, class: "axis-label", "text-anchor": "end" }, svg);
      t.textContent = `${y}°`;
    }
    for (const p of pts) {
      this._el("line", { x1: sc.sx(p.x), x2: sc.sx(p.x), y1: PAD.t, y2: VB_H - PAD.b, class: "grid" }, svg);
      const t = this._el("text", { x: sc.sx(p.x), y: VB_H - PAD.b + 15, class: "axis-label", "text-anchor": "middle" }, svg);
      t.textContent = `${p.x}°`;
    }
    const xl = this._el("text", { x: VB_W - PAD.r, y: VB_H - 2, class: "axis-label", "text-anchor": "end" }, svg);
    xl.textContent = c.x_label || "temperatura esterna";
    const yl = this._el("text", { x: 4, y: 11, class: "axis-label" }, svg);
    yl.textContent = c.y_label || "mandata";

    // reachable band and base curve
    const xs = [];
    for (let x = sc.xMin; x <= sc.xMax + 1e-9; x += (sc.xMax - sc.xMin) / 60) xs.push(x);
    if (line && offMin !== null && offMax !== null) {
      const top = xs.map((x) => `${sc.sx(x)},${sc.sy(line(x) + offMax)}`);
      const bot = xs.map((x) => `${sc.sx(x)},${sc.sy(line(x) + offMin)}`).reverse();
      this._el("polygon", { points: [...top, ...bot].join(" "), class: "band" }, svg);
    }
    if (line) {
      this._el("polyline", { points: xs.map((x) => `${sc.sx(x)},${sc.sy(line(x))}`).join(" "), class: "base" }, svg);
    }

    // custom curve
    const valid = pts.filter((p) => p.y !== null);
    if (valid.length >= 2) {
      this._el("polyline", { points: valid.map((p) => `${sc.sx(p.x)},${sc.sy(p.y)}`).join(" "), class: "curve" }, svg);
    }

    // current operating point
    const tOut = this._valueOf(c.outdoor_entity);
    const target = this._valueOf(c.target_entity) ?? this._interp(pts, tOut);
    const actual = this._valueOf(c.actual_entity);
    if (tOut !== null) {
      const tx = Math.min(Math.max(tOut, sc.xMin), sc.xMax);
      this._el("line", { x1: sc.sx(tx), x2: sc.sx(tx), y1: PAD.t, y2: VB_H - PAD.b, class: "now" }, svg);
      if (actual !== null) this._el("circle", { cx: sc.sx(tx), cy: sc.sy(actual), r: 6, class: "act-dot" }, svg);
      if (target !== null) this._el("circle", { cx: sc.sx(tx), cy: sc.sy(target), r: 4, class: "now-dot" }, svg);
    }

    // points
    let outCount = 0;
    pts.forEach((p, i) => {
      if (p.y === null) return;
      const cx = sc.sx(p.x);
      const cy = sc.sy(p.y);
      let out = false;
      if (line && offMin !== null && offMax !== null) {
        out = p.y < line(p.x) + offMin - 1e-6 || p.y > line(p.x) + offMax + 1e-6;
      }
      if (out) outCount++;
      const label = this._el("text", { x: cx, y: cy - 12, class: `val${out ? " out" : ""}` }, svg);
      label.textContent = fmt(p.y);
      const hit = this._el("circle", { cx, cy, r: 16, class: "hit" }, svg);
      const dot = this._el(
        "circle",
        {
          cx,
          cy,
          r: 7,
          class: `pt${out ? " out" : ""}${this._drag && this._drag.index === i ? " drag" : ""}`,
          tabindex: "0",
          "data-index": String(i),
          role: "slider",
          "aria-label": `${p.name}: ${fmt(p.y)} °C`,
          "aria-valuenow": p.y,
        },
        svg
      );
      for (const el of [hit, dot]) {
        el.addEventListener("pointerdown", (ev) => this._onDown(ev, i, el));
      }
      dot.addEventListener("keydown", (ev) => this._onKey(ev, i));
    });

    // header, legend, actions, warnings
    root.querySelector(".title").textContent = c.title || "";
    const info = [];
    if (tOut !== null) info.push(`esterna ${fmt(tOut)} °C`);
    if (target !== null) info.push(`curva ${fmt(target)} °C`);
    if (actual !== null) info.push(`mandata PdC ${fmt(actual)} °C`);
    root.querySelector(".info").textContent = info.join(" · ");

    const legend = [`<span><i class="sw"></i>curva personalizzata</span>`];
    if (line) legend.push(`<span><i class="sw base"></i>curva PdC (correzione 0)</span>`);
    if (line && offMin !== null && offMax !== null)
      legend.push(`<span><i class="sw band"></i>raggiungibile (${fmt(offMin)}…${fmt(offMax)} °C)</span>`);
    if (tOut !== null) legend.push(`<span><i class="sw now"></i>ora</span>`);
    root.querySelector(".legend").innerHTML = legend.join("");

    const actions = root.querySelector(".actions");
    if (c.shift_buttons && !actions.childElementCount) {
      actions.innerHTML = `<span>Sposta tutta la curva</span><button data-d="-1">−1</button><button data-d="-0.5">−0,5</button><button data-d="0.5">+0,5</button><button data-d="1">+1</button>`;
      actions.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => this._shiftAll(parseFloat(b.dataset.d))));
    }

    const missing = pts.filter((p) => p.missing).map((p) => p.entity);
    const warn = [];
    if (missing.length) warn.push(`Entità non trovate: ${missing.join(", ")}`);
    if (outCount) warn.push(`${outCount} punti fuori dal range raggiungibile con la correzione: verranno limitati.`);
    root.querySelector(".warn").textContent = warn.join(" ");

    if (focused !== undefined) {
      const dot = svg.querySelector(`.pt[data-index="${focused}"]`);
      if (dot) dot.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------- input
  _snap(p, y) {
    const step = this._config.step || 0.5;
    let v = Math.round(y / step) * step;
    if (p.min !== null) v = Math.max(v, p.min);
    if (p.max !== null) v = Math.min(v, p.max);
    return Math.round(v * 100) / 100;
  }

  _toSvgY(ev) {
    const pt = this._svg.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    return pt.matrixTransform(this._svg.getScreenCTM().inverse()).y;
  }

  _onDown(ev, index, el) {
    ev.preventDefault();
    const p = this._points()[index];
    if (p.y === null) return;
    this._drag = { index, value: p.y, start: p.y };
    const move = (e) => {
      const v = this._snap(p, this._sc.iy(this._toSvgY(e)));
      if (v !== this._drag.value) {
        this._drag.value = v;
        this._render();
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const d = this._drag;
      this._drag = null;
      if (d && d.value !== d.start) this._write(p.entity, d.value);
      this._render();
      this._focusPoint(index);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  _onKey(ev, index) {
    const step = this._config.step || 0.5;
    const delta = { ArrowUp: step, ArrowDown: -step, PageUp: 1, PageDown: -1 }[ev.key];
    if (delta === undefined) return;
    ev.preventDefault();
    const p = this._points()[index];
    if (p.y === null) return;
    const v = this._snap(p, p.y + delta);
    this._write(p.entity, v);
    this._render();
    this._focusPoint(index);
  }

  _focusPoint(index) {
    // The SVG is redrawn on every change: give focus back to the same point,
    // so arrow keys keep working after a drag or a key press.
    const dots = this._svg.querySelectorAll(".pt");
    const pos = this._points().slice(0, index).filter((q) => q.y !== null).length;
    if (dots[pos]) dots[pos].focus({ preventScroll: true });
  }

  _shiftAll(delta) {
    for (const p of this._points()) {
      if (p.y === null) continue;
      this._write(p.entity, this._snap(p, p.y + delta));
    }
    this._render();
  }

  _write(entity, value) {
    this._pending.set(entity, value);
    const domain = entity.split(".")[0];
    const service = domain === "input_number" || domain === "number" ? domain : "input_number";
    this._hass.callService(service, "set_value", { entity_id: entity, value }).catch((err) => {
      this._pending.delete(entity);
      this._render();
      // eslint-disable-next-line no-console
      console.error("heating-curve-card: set_value failed", entity, err);
    });
  }
}

if (!customElements.get("heating-curve-card")) {
  customElements.define("heating-curve-card", HeatingCurveCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "heating-curve-card",
    name: "Heating curve card",
    description: "Edit a weather compensation curve point by point by dragging the points.",
    preview: false,
    documentationURL: "https://github.com/marcoavesani/samsung_hvac_nasa_esphome/tree/main/ha",
  });
  // eslint-disable-next-line no-console
  console.info(`%c heating-curve-card %c ${CARD_VERSION} `, "background:#03a9f4;color:#fff", "");
}
