import { AQUA, clamp01, ease, glow, ICE, rgba, rng, TEAL, useCanvasArt, VIOLET, type ArtFrame } from "./useCanvasArt";

// Second Brain: dense knowledge clusters with a few long relationships between them. At rest a still; on hover/focus one
// path through the network is lit, hub to hub.
interface N { x: number; y: number; z: number; c: number; hub: boolean }
const SPEC = [
  { at: [-0.7, 0.05, 0.1], n: 15 }, { at: [-0.12, -0.42, 0.4], n: 13 }, { at: [0.5, 0.2, -0.1], n: 14 }, { at: [-0.05, 0.5, 0.3], n: 11 }, { at: [0.82, -0.36, 0.5], n: 10 },
];
const NET = (() => {
  const r = rng(33), nodes: N[] = [], edges: [number, number][] = [], hubs: number[] = [];
  SPEC.forEach((c, ci) => {
    const s0 = nodes.length; hubs.push(s0);
    for (let i = 0; i < c.n; i++) { const a = r() * 6.283, rad = i === 0 ? 0 : 0.07 + r() * 0.22; nodes.push({ x: c.at[0] + Math.cos(a) * rad * 1.1, y: c.at[1] + Math.sin(a) * rad * 0.9, z: c.at[2] + (r() - 0.5) * 0.3, c: ci, hub: i === 0 }); }
    for (let i = s0; i < s0 + c.n; i++) {
      const near = [...Array(c.n).keys()].map((j) => s0 + j).filter((j) => j !== i).sort((a, b) => Math.hypot(nodes[i].x - nodes[a].x, nodes[i].y - nodes[a].y) - Math.hypot(nodes[i].x - nodes[b].x, nodes[i].y - nodes[b].y)).slice(0, 2);
      near.forEach((j) => { if (!edges.some(([a, b]) => (a === i && b === j) || (a === j && b === i))) edges.push([i, j]); });
    }
  });
  const bridges: [number, number][] = [[hubs[0], hubs[1]], [hubs[1], hubs[2]], [hubs[2], hubs[4]], [hubs[1], hubs[3]], [hubs[0] + 4, hubs[3] + 3], [hubs[3] + 2, hubs[2] + 5]];
  const path = [hubs[0], hubs[1], hubs[2], hubs[4]];
  return { nodes, edges, bridges, path };
})();

export function drawNetwork(f: ArtFrame) {
  const { ctx, W, H, cx, cy, R, hover, ht, px, wide } = f, u = R / 150, sp = wide ? 1.3 : 1.02;
  const rot = 0.25 + (hover > 0.01 ? (px / W - 0.5) * 0.12 * hover : 0), cs = Math.cos(rot), sn = Math.sin(rot);
  const pr = NET.nodes.map((n) => { const X = n.x * cs + n.z * sn, Z = -n.x * sn + n.z * cs, k = 3 / (3 + Z); return { x: cx + X * R * sp * k, y: cy + n.y * R * sp * k, z: Z, k, n }; });
  ctx.globalCompositeOperation = "lighter";
  SPEC.forEach((_, ci) => { const h = pr[NET.nodes.findIndex((n) => n.c === ci && n.hub)]; glow(ctx, h.x, h.y, R * 0.55, ci % 2 ? VIOLET : TEAL, ci % 2 ? 0.1 : 0.16); });

  NET.edges.forEach(([a, b]) => { const A = pr[a], B = pr[b]; ctx.strokeStyle = rgba(ICE, 0.2 + 0.14 * ((A.k + B.k) / 2 - 0.9)); ctx.lineWidth = 0.7; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); });
  NET.bridges.forEach(([a, b]) => {
    const A = pr[a], B = pr[b], mx = (A.x + B.x) / 2 + (B.y - A.y) * 0.2, my = (A.y + B.y) / 2 - (B.x - A.x) * 0.2, g = ctx.createLinearGradient(A.x, A.y, B.x, B.y);
    g.addColorStop(0, rgba(AQUA, 0.4)); g.addColorStop(1, rgba(TEAL, 0.4)); ctx.strokeStyle = g; ctx.lineWidth = 1.1; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(mx, my, B.x, B.y); ctx.stroke();
  });

  // the lit path, revealed hub to hub
  const segs = NET.path.length - 1, prog = ease(clamp01(ht / 2.6)) * segs * hover;
  for (let s = 0; s < segs; s++) {
    const f1 = clamp01(prog - s); if (f1 <= 0) continue;
    const A = pr[NET.path[s]], B = pr[NET.path[s + 1]], mx = (A.x + B.x) / 2 + (B.y - A.y) * 0.2, my = (A.y + B.y) / 2 - (B.x - A.x) * 0.2;
    ctx.strokeStyle = rgba([210, 255, 250], 0.85); ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(A.x, A.y);
    for (let i = 1; i <= 24; i++) { const t = (i / 24) * f1; ctx.lineTo((1 - t) ** 2 * A.x + 2 * (1 - t) * t * mx + t * t * B.x, (1 - t) ** 2 * A.y + 2 * (1 - t) * t * my + t * t * B.y); } ctx.stroke();
    const t = f1, hx = (1 - t) ** 2 * A.x + 2 * (1 - t) * t * mx + t * t * B.x, hy = (1 - t) ** 2 * A.y + 2 * (1 - t) * t * my + t * t * B.y; if (f1 < 1) glow(ctx, hx, hy, 16, AQUA, 0.95);
    if (f1 >= 1 || s === 0) glow(ctx, B.x, B.y, 26 * u, AQUA, 0.45);
  }
  glow(ctx, pr[NET.path[0]].x, pr[NET.path[0]].y, 26 * u, AQUA, 0.45 * hover);

  [...pr].sort((a, b) => a.z - b.z).forEach((p) => {
    const lit = NET.path.includes(NET.nodes.indexOf(p.n)) ? hover : 0, r = (p.n.hub ? 5.4 : 2.3 + (p.k - 0.9) * 2.4) * u * p.k;
    if (p.n.hub) { glow(ctx, p.x, p.y, r * 6, p.n.c % 2 ? VIOLET : AQUA, 0.4); ctx.strokeStyle = rgba(AQUA, 0.5); ctx.lineWidth = 0.8; ctx.beginPath(); ctx.arc(p.x, p.y, r * 1.9, 0, 6.283); ctx.stroke(); }
    ctx.fillStyle = rgba([220, 255, 250], 0.55 + 0.25 * p.k + lit * 0.2); ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.9, r), 0, 6.283); ctx.fill();
  });
  ctx.globalCompositeOperation = "source-over"; void H;
}

export default function NetworkArt() {
  const { wrap, cv } = useCanvasArt(drawNetwork, { settled: 3 });
  return <div ref={wrap} className="art-svg canvas-art"><canvas ref={cv} /></div>;
}
