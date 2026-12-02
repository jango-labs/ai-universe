import { AQUA, clamp01, ease, glow, rgba, TEAL, useCanvasArt, VIOLET, type ArtFrame } from "./useCanvasArt";

// Personal AI Hub: eleven satellite lights coordinated around one orchestrator, with real spatial depth. At rest it is a
// still; on hover/focus four purposeful signals travel out to their agents and back.
const SAT = Array.from({ length: 11 }, (_, i) => {
  const a = i * 2.399963 + 0.5, y = 1 - ((i + 0.5) / 11) * 2, rr = Math.sqrt(1 - y * y);
  return { x: Math.cos(a) * rr * 0.95, y: y * 0.62, z: Math.sin(a) * rr * 0.95, k: 0.75 + ((i * 5) % 4) * 0.14, col: i === 2 || i === 8 ? VIOLET : i % 3 === 0 ? AQUA : TEAL };
});
const SIGNALS = [1, 4, 7, 9];

export function drawHub(f: ArtFrame) {
  const { ctx, W, cx, cy, R, hover, ht, px } = f, u = R / 150;
  const rotY = 0.55 + (hover > 0.01 ? ((px / W - 0.5) * 0.3 + Math.min(ht, 4) * 0.05) * hover : 0), rotX = -0.28;
  const cY = Math.cos(rotY), sY = Math.sin(rotY), cX = Math.cos(rotX), sX = Math.sin(rotX);
  const P = SAT.map((s, i) => {
    const X = s.x * cY + s.z * sY, Z0 = -s.x * sY + s.z * cY, Y = s.y * cX - Z0 * sX, Z = s.y * sX + Z0 * cX, k = 3 / (3 + Z);
    return { x: cx + X * R * 1.1 * k, y: cy + Y * R * 1.1 * k, z: Z, k, i, s };
  });
  ctx.globalCompositeOperation = "lighter";
  glow(ctx, cx, cy, R * 1.7, TEAL, 0.2); glow(ctx, cx - R * 0.6, cy + R * 0.5, R * 1.1, VIOLET, 0.1);

  const curve = (p: (typeof P)[number], bend: number) => { const dx = p.x - cx, dy = p.y - cy; return { mx: (cx + p.x) / 2 - dy * bend, my: (cy + p.y) / 2 + dx * bend }; };
  // layered filaments: two slightly different curves per agent, brighter toward the viewer
  P.forEach((p) => {
    const front = p.z > 0, a = front ? 0.46 : 0.18;
    [0.2, -0.13].forEach((b, n) => {
      const { mx, my } = curve(p, b), g = ctx.createLinearGradient(cx, cy, p.x, p.y);
      g.addColorStop(0, rgba(AQUA, a * (n ? 0.6 : 1))); g.addColorStop(1, rgba(p.s.col, a * 0.55));
      ctx.strokeStyle = g; ctx.lineWidth = n ? 0.7 : 1; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo(mx, my, p.x, p.y); ctx.stroke();
    });
  });
  P.forEach((p) => { const q = P[(p.i + 3) % 11]; if (p.z < 0 && q.z < 0) return; ctx.strokeStyle = rgba(TEAL, 0.12); ctx.lineWidth = 0.7; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.quadraticCurveTo((p.x + q.x) / 2, (p.y + q.y) / 2 - 14 * u, q.x, q.y); ctx.stroke(); });

  // signals out and back
  SIGNALS.forEach((idx, j) => {
    const p = P[idx], pr = clamp01((ht - j * 0.32) / 2.3), out = pr < 0.5 ? pr * 2 : 2 - pr * 2;
    if (pr <= 0 || hover < 0.02) return;
    const { mx, my } = curve(p, 0.2), x = (1 - out) ** 2 * cx + 2 * (1 - out) * out * mx + out * out * p.x, y = (1 - out) ** 2 * cy + 2 * (1 - out) * out * my + out * out * p.y;
    ctx.strokeStyle = rgba(AQUA, 0.55 * Math.sin(pr * Math.PI)); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo(mx, my, p.x, p.y); ctx.stroke();
    glow(ctx, x, y, 13 * u + 4, AQUA, 0.95 * hover);
    if (out > 0.92) glow(ctx, p.x, p.y, 30 * u, p.s.col, 0.5 * Math.sin(pr * Math.PI));
  });

  // satellites, far to near
  [...P].sort((a, b) => a.z - b.z).forEach((p) => {
    const depth = clamp01((p.z + 1) / 2), r = (1.8 + 2.2 * p.s.k) * p.k * u * 1.5;
    glow(ctx, p.x, p.y, (11 + 15 * p.s.k) * p.k * u * 1.5, p.s.col, 0.3 + depth * 0.5);
    ctx.fillStyle = rgba([225, 255, 252], 0.45 + depth * 0.55); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.283); ctx.fill();
    if (p.s.k > 1.05 && depth > 0.35) { ctx.strokeStyle = rgba(p.s.col, 0.5 * depth); ctx.lineWidth = 0.8; ctx.beginPath(); ctx.arc(p.x, p.y, r * 2.6, 0, 6.283); ctx.stroke(); }
  });

  // orchestrator: a bright light, a thin tilted ring and a handful of tiny companions
  glow(ctx, cx, cy, R * 0.55, AQUA, 0.42 + hover * 0.12);
  ctx.strokeStyle = rgba(AQUA, 0.38); ctx.lineWidth = 0.9; ctx.beginPath(); ctx.ellipse(cx, cy, R * 0.2, R * 0.075, -0.45, 0, 6.283); ctx.stroke();
  for (let i = 0; i < 12; i++) { const a = i * 0.5236 + ht * 0.15, x = cx + Math.cos(a) * R * 0.2 * Math.cos(-0.45) - Math.sin(a) * R * 0.075 * Math.sin(-0.45), y = cy + Math.cos(a) * R * 0.2 * Math.sin(-0.45) + Math.sin(a) * R * 0.075 * Math.cos(-0.45); ctx.fillStyle = rgba(AQUA, 0.6); ctx.beginPath(); ctx.arc(x, y, 0.9 * u + 0.3, 0, 6.283); ctx.fill(); }
  ctx.fillStyle = "rgba(235,255,252,.98)"; ctx.beginPath(); ctx.arc(cx, cy, 5.4 * u + 1, 0, 6.283); ctx.fill();
  ctx.globalCompositeOperation = "source-over"; void ease;
}

export default function HubArt() {
  const { wrap, cv } = useCanvasArt(drawHub, { settled: 3 });
  return <div ref={wrap} className="art-svg canvas-art"><canvas ref={cv} /></div>;
}
