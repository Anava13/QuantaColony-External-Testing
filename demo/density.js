// The Stats window's plot: the kernel density estimate of the detected colonies' radii (WebDemo.density,
// computed as QuantaColony's Stats density plots compute it), redrawn after every change on the plate.
//
//   the curve     the current colonies, filled
//   the ghost     the curve before the last change, dashed, so a change's effect on the distribution shows
//   the rug       one tick per colony under the curve, in its outline's color on the plate (selected red);
//                 pointing at a tick rings that colony on the plate (onHover)
//   the peak      a dashed line at the curve's highest point

const C = { text: "#ECEEE6", text2: "#C9CCC1", muted: "#A3A69B", rule: "#2A2C26", curve: "#7BF501",
            ghost: "#A3A69B", detected: "#2EC8BB", split: "#9C8CFF", manual: "#7BF501", selected: "#FF6B5E" };
const PAD = { left: 52, right: 18, top: 14, bottom: 46 };
const RUG = 10;                       // rug tick height (px)

export class DensityView {
  constructor(canvas, onHover) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onHover = onHover;
    this.data = null;
    this.ghost = null;
    this.kinds = {};
    this.selected = new Set();
    this.hover = null;
    this.xMax = 0;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener("mousemove", e => this.pointAt(e));
    canvas.addEventListener("mouseleave", () => this.setHover(null));
  }

  // data: WebDemo.density(); kinds: colony id -> kind; selected: ids selected on the plate.
  // A new set of values keeps the previous curve as the ghost.
  update(data, kinds, selected) {
    const changed = !this.data || this.data.values.join() !== data.values.join();
    if (changed && this.data && this.data.density.length) this.ghost = this.data;
    if (changed) this.xMax = niceMax(Math.max(...(data.values.length ? data.values : [1])) * 1.15, this.xMax);
    this.data = data;
    this.kinds = kinds;
    this.selected = new Set(selected);
    this.draw();
  }

  clear() { this.data = this.ghost = null; this.xMax = 0; this.draw(); }

  // ----- geometry ----------------------------------------------------------------------
  size() {
    const ratio = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * ratio) || this.canvas.height !== Math.round(h * ratio)) {
      this.canvas.width = Math.round(w * ratio);
      this.canvas.height = Math.round(h * ratio);
    }
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return [w, h];
  }

  x(value, w) { return PAD.left + (value / this.xMax) * (w - PAD.left - PAD.right); }

  // ----- drawing ---------------------------------------------------------------------
  draw() {
    const [w, h] = this.size(), ctx = this.ctx, d = this.data;
    ctx.clearRect(0, 0, w, h);
    if (!d || !this.xMax || w < 120 || h < 80) return;
    const base = h - PAD.bottom, top = PAD.top;
    const curves = [d, this.ghost].filter(c => c && c.density.length);
    const yMax = Math.max(1e-12, ...curves.map(c => Math.max(...c.density))) * 1.08;
    const y = v => base - (v / yMax) * (base - top - RUG - 4);

    this.axes(w, h, base, d.unit);
    if (this.ghost && this.ghost.density.length) this.curve(this.ghost, w, y, false);
    if (d.density.length) {
      this.curve(d, w, y, true);
      const px = this.x(d.peak, w);                            // the peak
      ctx.strokeStyle = C.text2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, base); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.text2;
      ctx.font = "12px Inter, sans-serif";
      const label = `peak ${fmt(d.peak)} ${d.unit}`;
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(px + 6, w - PAD.right - tw), top + 10);
    }
    this.rug(d, w, base);
  }

  axes(w, h, base, unit) {
    const ctx = this.ctx;
    ctx.strokeStyle = C.rule;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PAD.left, base + 0.5); ctx.lineTo(w - PAD.right, base + 0.5); ctx.stroke();
    ctx.fillStyle = C.muted;
    ctx.font = "11px Inter, sans-serif";
    ctx.textAlign = "center";
    for (const t of ticks(this.xMax)) {
      const px = this.x(t, w);
      ctx.beginPath(); ctx.moveTo(px, base); ctx.lineTo(px, base + 4); ctx.stroke();
      ctx.fillText(fmt(t), px, base + 16);
    }
    ctx.font = "12px Inter, sans-serif";
    ctx.fillStyle = C.text2;
    ctx.fillText(`Colony radius (${unit})`, PAD.left + (w - PAD.left - PAD.right) / 2, h - 8);
    ctx.save();
    ctx.translate(16, PAD.top + (base - PAD.top) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("Density", 0, 0);
    ctx.restore();
    ctx.textAlign = "left";
  }

  curve(c, w, y, filled) {
    const ctx = this.ctx;
    ctx.beginPath();
    c.grid.forEach((g, i) => { const px = this.x(Math.max(0, g), w); i ? ctx.lineTo(px, y(c.density[i])) : ctx.moveTo(px, y(c.density[i])); });
    if (filled) {
      ctx.strokeStyle = C.curve;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineTo(this.x(Math.max(0, c.grid[c.grid.length - 1]), w), y(0));
      ctx.lineTo(this.x(Math.max(0, c.grid[0]), w), y(0));
      ctx.closePath();
      ctx.fillStyle = "rgba(123, 245, 1, 0.13)";
      ctx.fill();
    } else {
      ctx.strokeStyle = C.ghost;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  rug(d, w, base) {
    const ctx = this.ctx;
    ctx.lineWidth = 1.5;
    d.values.forEach((v, i) => {
      const id = d.ids[i];
      const kind = this.kinds[id] || "auto";
      ctx.strokeStyle = this.selected.has(id) ? C.selected : kind === "manual" ? C.manual : kind === "split" ? C.split : C.detected;
      const px = this.x(v, w), tall = this.hover === id ? RUG + 8 : RUG;
      ctx.globalAlpha = this.hover === null || this.hover === id ? 1 : 0.55;
      ctx.beginPath(); ctx.moveTo(px, base - 1); ctx.lineTo(px, base - 1 - tall); ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  // ----- pointing at a tick ------------------------------------------------------------
  pointAt(e) {
    const d = this.data;
    if (!d || !d.values.length) return;
    const rect = this.canvas.getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const base = rect.height - PAD.bottom;
    if (my < base - 60 || my > base + 6) { this.setHover(null); return; }     // only near the rug
    let best = null, bestDist = 6;
    d.values.forEach((v, i) => {
      const dist = Math.abs(this.x(v, rect.width) - mx);
      if (dist < bestDist) { best = d.ids[i]; bestDist = dist; }
    });
    this.setHover(best);
  }

  setHover(id) {
    if (this.hover === id) return;
    this.hover = id;
    this.canvas.style.cursor = id === null ? "default" : "pointer";
    this.draw();
    this.onHover(id);
  }
}

// The axis end: a round number above the largest value. It grows at once, and shrinks only when the
// values fall below half of it, so the axis holds still while colonies are edited.
function niceMax(needed, current) {
  if (current && needed <= current && needed > current / 2) return current;
  const step = 10 ** Math.floor(Math.log10(needed));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * step >= needed) return m * step;
  return 10 * step;
}

function ticks(max) {
  const raw = max / 5, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw);
  const out = [];
  for (let t = 0; t <= max + 1e-9; t += step) out.push(t);
  return out;
}

function fmt(v) { return v >= 100 || v === 0 ? Math.round(v).toString() : v.toFixed(v >= 10 ? 0 : 1); }
