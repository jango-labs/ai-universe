// The cinematic field, ported from the approved prototype: layered flowing teal filaments, travelling signals and six
// project clusters. Pure drawing + layout; the owner component handles lifecycle, clock and DOM nodes.
export interface FlowOpts {
  lanes: number; steps: number; signals: number; spokes: number;
  brightness: number;
  /** extra weight for a few key filaments and signals (projector legibility); 0 = prototype look */
  emphasis: number;
  /** where the six clusters are framed, as fractions of the canvas */
  fit: { x0: number; x1: number; y0: number; y1: number };
  nodeScale: number;
}
export interface FlowPoint { x: number; y: number; reveal: number }

const CLUSTERS = [[-0.6, 0.1, -0.15], [-0.15, -0.45, 0.4], [0.48, 0.3, 0.05], [0.95, -0.25, 0.55], [1.35, 0.55, 0.2], [1.9, -0.1, 0.8]];

function raw(x: number, y: number, z: number, phase: number) {
  const a = 0.12 * Math.sin(phase * 0.24), xx = x * Math.cos(a) + z * Math.sin(a), zz = -x * Math.sin(a) + z * Math.cos(a), s = 1 / (1.4 + zz * 0.22);
  return { u: xx * s, v: y * s, s };
}

/** Affine map from the model's perspective plane to the canvas so that all six clusters land inside `fit`. */
export function layout(w: number, h: number, fit: FlowOpts["fit"]) {
  let umin = 9, umax = -9, vmin = 9, vmax = -9;
  for (const phase of [0, 7]) CLUSTERS.forEach(([x, y, z]) => { const r = raw(x, y, z, phase); umin = Math.min(umin, r.u); umax = Math.max(umax, r.u); vmin = Math.min(vmin, r.v); vmax = Math.max(vmax, r.v); });
  const kx = ((fit.x1 - fit.x0) * w) / (umax - umin), ky = ((fit.y1 - fit.y0) * h) / (vmax - vmin);
  return { kx, ky, ox: fit.x0 * w - umin * kx, oy: fit.y0 * h - vmin * ky };
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(128,233,235,${a})`); g.addColorStop(0.18, `rgba(65,191,206,${a * 0.35})`); g.addColorStop(1, "rgba(20,100,130,0)");
  ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** t = seconds since the opening began (arrival eases in over ~5 s; the static state is t ≥ 7). */
export function drawFlow(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, o: FlowOpts, selected: number, transparent = false): FlowPoint[] {
  const L = layout(w, h, o.fit), phase = t, arrival = Math.min(t / 5, 1), drift = Math.sin(phase * 0.18) * 0.09;
  const P = (x: number, y: number, z: number, ph: number) => { const r = raw(x, y, z, ph); return { x: L.ox + r.u * L.kx, y: L.oy + r.v * L.ky, s: r.s }; };
  const path = (u: number, lane: number, ph: number) => P(-2.8 + u * 6, 0.58 * Math.sin(u * 6.4 + ph * 0.24) + 0.23 * Math.sin(u * 12 - ph * 0.15) + lane * 0.011, 0.7 * Math.sin(u * 5 + lane * 0.035) + lane * 0.006, ph);

  ctx.clearRect(0, 0, w, h);
  if (!transparent) {
    ctx.fillStyle = "#030c10"; ctx.fillRect(0, 0, w, h);
    const bg = ctx.createRadialGradient(w * 0.86, h * 0.2, 0, w * 0.78, h * 0.45, w * 0.65);
    bg.addColorStop(0, "#123e49"); bg.addColorStop(0.45, "#08202b"); bg.addColorStop(1, "#030c10"); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  }
  ctx.globalCompositeOperation = "lighter";
  const half = Math.round(o.lanes * 0.33);
  for (let i = 0; i < o.lanes; i++) {
    const lane = -half + i * (105 / o.lanes);
    ctx.beginPath();
    for (let j = 0; j <= o.steps; j++) { const p = path(j / o.steps, lane, phase + drift); j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }
    let a = (0.045 + 0.06 * (0.5 + 0.5 * Math.sin(lane * 0.7))) * o.brightness * (0.4 + 0.6 * arrival);
    const key = i % 7 === 0, hero = i % 21 === 0;
    if (key && o.emphasis > 0) {
      // a halo pass then a crisp pass: only these few filaments get the extra weight, the field stays quiet
      ctx.strokeStyle = `rgba(110,225,228,${a * (0.9 + o.emphasis) * 0.2})`; ctx.lineWidth = hero ? 3.4 : 2.2; ctx.stroke();
      a *= 1 + o.emphasis * (hero ? 2.5 : 1.4);
    }
    ctx.strokeStyle = `rgba(${key ? "154,231,228" : "47,157,182"},${Math.min(a, 0.85)})`; ctx.lineWidth = key && o.emphasis > 0 ? (hero ? 1.5 : 1.05) : i % 9 === 0 ? 1.1 : 0.55; ctx.stroke();
  }
  for (let n = 0; n < o.signals; n++) {
    const u = (n * 0.061803 + phase * 0.018) % 1, p = path(u, ((n * 29) % 100) - 35, phase + drift), a = (0.2 + (0.5 * (n % 9)) / 9) * o.brightness;
    const lead = o.emphasis > 0 && n % 5 === 0;
    if (lead) glow(ctx, p.x, p.y, 8 + 4 * o.emphasis, 0.34 * o.emphasis * arrival);
    ctx.fillStyle = lead ? `rgba(215,255,250,${Math.min(1, a + 0.45 * o.emphasis)})` : `rgba(151,229,231,${a})`; ctx.beginPath(); ctx.arc(p.x, p.y, lead ? 1.9 : n % 11 === 0 ? 1.5 : 0.65, 0, 6.283); ctx.fill();
  }
  const ps = CLUSTERS.map((v, i) => P(v[0] + Math.sin(phase * 0.15 + i) * 0.04, v[1] + Math.sin(phase * 0.2 + i) * 0.09, v[2], phase));
  const arm = Math.max(30, w * 0.05);
  for (let i = 0; i < 6; i++) {
    const p = ps[i], q = ps[(i + 1) % 6];
    if (i === 5 && w < 760) continue; // keep the sixth link from sweeping back across the headline on narrow screens
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.bezierCurveTo(p.x + arm, p.y - arm * 0.5, q.x - arm, q.y + arm * 0.57, q.x, q.y);
    ctx.strokeStyle = "rgba(111,206,216,.16)"; ctx.lineWidth = 0.7; ctx.stroke();
    const f = (phase * 0.08 + i * 0.17) % 1, inv = 1 - f;
    const sx = inv ** 3 * p.x + 3 * inv * inv * f * (p.x + arm) + 3 * inv * f * f * (q.x - arm) + f ** 3 * q.x;
    const sy = inv ** 3 * p.y + 3 * inv * inv * f * (p.y - arm * 0.5) + 3 * inv * f * f * (q.y + arm * 0.57) + f ** 3 * q.y;
    glow(ctx, sx, sy, 9, 0.35 * arrival);
  }
  const out: FlowPoint[] = [];
  ps.forEach((p, i) => {
    const reveal = Math.max(0, Math.min(1, (t - i * 0.55) / 1.1)), focus = selected === i ? 1.65 : 1, k = o.nodeScale;
    const pulse = (0.8 + 0.2 * Math.sin(phase * 0.9 + i)) * reveal * o.brightness;
    glow(ctx, p.x, p.y, 55 * focus * k, 0.14 * pulse); glow(ctx, p.x, p.y, 13 * focus * k, 0.55 * pulse);
    ctx.fillStyle = `rgba(213,255,249,${pulse})`; ctx.beginPath(); ctx.arc(p.x, p.y, 2.7 * focus * k, 0, 6.283); ctx.fill();
    for (let s = 0; s < o.spokes; s++) {
      const a = s * 2.399 + i, r = (14 + (s % 5) * 8) * k, xx = p.x + Math.cos(a + phase * 0.025) * r, yy = p.y + Math.sin(a + phase * 0.025) * r * 0.6;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(xx, yy); ctx.strokeStyle = `rgba(78,177,196,${0.12 * reveal})`; ctx.lineWidth = 0.5; ctx.stroke();
      ctx.beginPath(); ctx.arc(xx, yy, s % 4 === 0 ? 1.3 : 0.7, 0, 6.283); ctx.fillStyle = `rgba(145,221,229,${0.5 * reveal})`; ctx.fill();
    }
    out.push({ x: p.x, y: p.y, reveal });
  });
  ctx.globalCompositeOperation = "source-over";
  return out;
}

export function flowQuality(w: number): FlowOpts {
  const small = w < 760, stack = w < 900; // stacked layouts frame the clusters above the copy
  return {
    lanes: small ? 56 : 105, steps: small ? 56 : 95, signals: small ? 56 : 105, spokes: small ? 11 : 16, brightness: 1.15, emphasis: 1, nodeScale: small ? 0.8 : 1,
    fit: stack ? { x0: 0.1, x1: 0.9, y0: 0.09, y1: 0.31 } : w < 1100 ? { x0: 0.57, x1: 0.95, y0: 0.26, y1: 0.66 } : { x0: 0.52, x1: 0.94, y0: 0.26, y1: 0.66 },
  };
}
