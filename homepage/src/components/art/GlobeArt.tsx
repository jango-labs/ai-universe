import { AQUA, clamp01, glow, ICE, rgba, TEAL, useCanvasArt, VIOLET, type ArtFrame } from "./useCanvasArt";
import landRings from "../../data/land110.json";

// GeoFusion: real geography. Coastlines are Natural Earth 1:110m land (public domain, via the world-atlas package) drawn
// on a lit sphere with terrain-style contour lines derived from the land mask. Arcs between real cities are synthetic
// illustrations; there is no live data and no status here.
type Seg = Float32Array;
const toXYZ = (lat: number, lon: number): [number, number, number] => { const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180; return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)]; };

let geo: { coast: Float32Array[]; contours: Seg[] } | null = null;
function build() {
  if (geo) return geo;
  const rings = landRings as number[][];
  const coast = rings.map((r) => { const out = new Float32Array((r.length / 2) * 3); for (let i = 0; i < r.length; i += 2) out.set(toXYZ(r[i + 1], r[i]), (i / 2) * 3); return out; });
  // land mask → blurred scalar field → contour lines at several offsets from the shore
  const W = 360, H = 180, oc = document.createElement("canvas"); oc.width = W; oc.height = H; const o = oc.getContext("2d")!;
  o.fillStyle = "#000"; o.fillRect(0, 0, W, H); o.fillStyle = "#fff"; o.beginPath();
  rings.forEach((r) => { for (let i = 0; i < r.length; i += 2) { const x = r[i] + 180, y = 90 - r[i + 1]; i ? o.lineTo(x, y) : o.moveTo(x, y); } o.closePath(); });
  o.fill("evenodd"); o.filter = "blur(3px)"; o.drawImage(oc, 0, 0); o.filter = "none";
  const img = o.getImageData(0, 0, W, H).data, GW = 180, GH = 90, G: number[][] = [];
  for (let i = 0; i <= GH; i++) { G.push([]); for (let j = 0; j <= GW; j++) G[i].push(img[(Math.min(H - 1, i * 2) * W + (j * 2) % W) * 4] / 255); }
  const xyz = (i: number, j: number) => toXYZ(90 - i * 2, j * 2 - 180);
  const table: Record<number, number[][]> = { 1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]], 5: [[0, 3], [2, 1]], 6: [[0, 2]], 7: [[0, 3]], 8: [[0, 3]], 9: [[0, 2]], 10: [[0, 1], [3, 2]], 11: [[0, 1]], 12: [[3, 1]], 13: [[2, 1]], 14: [[3, 2]] };
  const contours = [0.1, 0.28, 0.5, 0.72].map((lv) => {
    const seg: number[] = [];
    for (let i = 0; i < GH; i++) for (let j = 0; j < GW; j++) {
      const v = [G[i][j], G[i][j + 1], G[i + 1][j + 1], G[i + 1][j]], idx = (v[0] > lv ? 8 : 0) | (v[1] > lv ? 4 : 0) | (v[2] > lv ? 2 : 0) | (v[3] > lv ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const corner = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]];
      const pt = (e: number) => { const [a, b] = [[0, 1], [1, 2], [3, 2], [0, 3]][e], t = (lv - v[a]) / (v[b] - v[a] || 1e-6); return xyz(corner[a][0] + (corner[b][0] - corner[a][0]) * t, corner[a][1] + (corner[b][1] - corner[a][1]) * t); };
      (table[idx] ?? []).forEach(([a, b]) => seg.push(...pt(a), ...pt(b)));
    }
    return new Float32Array(seg);
  });
  return (geo = { coast, contours });
}

const slerp = (a: readonly number[], b: readonly number[], u: number, lift: number) => {
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])), om = Math.acos(d), so = Math.sin(om) || 1e-6, k1 = Math.sin((1 - u) * om) / so, k2 = Math.sin(u * om) / so, m = 1 + Math.sin(u * Math.PI) * lift;
  return [(a[0] * k1 + b[0] * k2) * m, (a[1] * k1 + b[1] * k2) * m, (a[2] * k1 + b[2] * k2) * m] as const;
};
const CITY = { london: [51.5, -0.1], cairo: [30.0, 31.2], lagos: [6.5, 3.4], nairobi: [-1.3, 36.8], capetown: [-33.9, 18.4], dubai: [25.2, 55.3], madrid: [40.4, -3.7], dakar: [14.7, -17.5] } as const;
const ARCS = [[CITY.london, CITY.cairo], [CITY.lagos, CITY.nairobi], [CITY.capetown, CITY.dubai], [CITY.madrid, CITY.dakar]].map(([a, b]) => [toXYZ(a[0], a[1]), toXYZ(b[0], b[1])] as const);

export function drawGlobe(f: ArtFrame) {
  const { ctx, cx, cy, R, hover, ht } = f, g = build();
  const lon0 = 18 + hover * Math.min(ht, 6) * 2.2, tilt = 0.5, cl = Math.cos((lon0 * Math.PI) / 180), sl = Math.sin((lon0 * Math.PI) / 180), ct = Math.cos(tilt), st = Math.sin(tilt);
  const proj = (x: number, y: number, z: number) => { const x1 = x * cl - z * sl, z1 = x * sl + z * cl, y2 = y * ct - z1 * st, z2 = y * st + z1 * ct; return [cx + x1 * R, cy - y2 * R, z2] as const; };

  ctx.globalCompositeOperation = "lighter"; glow(ctx, cx, cy, R * 1.9, TEAL, 0.18); glow(ctx, cx + R * 0.7, cy - R * 0.6, R * 1.2, VIOLET, 0.08);
  ctx.globalCompositeOperation = "source-over";
  const body = ctx.createRadialGradient(cx - R * 0.4, cy - R * 0.42, R * 0.05, cx, cy, R);
  body.addColorStop(0, "#1d5463"); body.addColorStop(0.5, "#0a2a35"); body.addColorStop(1, "#030c10");
  ctx.fillStyle = body; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.283); ctx.fill();
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.283); ctx.clip();

  // graticule
  ctx.lineWidth = 0.6; ctx.strokeStyle = rgba(ICE, 0.12);
  for (let la = -60; la <= 60; la += 30) { ctx.beginPath(); let on = false; for (let lo = -180; lo <= 180; lo += 6) { const [x, y, z] = proj(...toXYZ(la, lo)); if (z < 0) { on = false; continue; } ctx[on ? "lineTo" : "moveTo"](x, y); on = true; } ctx.stroke(); }
  for (let lo = -180; lo < 180; lo += 30) { ctx.beginPath(); let on = false; for (let la = -90; la <= 90; la += 6) { const [x, y, z] = proj(...toXYZ(la, lo)); if (z < 0) { on = false; continue; } ctx[on ? "lineTo" : "moveTo"](x, y); on = true; } ctx.stroke(); }

  // terrain-style contours (offsets from the shore), then the coastline itself
  const cols = [[47, 157, 182], [80, 180, 196], [130, 210, 215], [190, 240, 238]], al = [0.34, 0.42, 0.55, 0.7];
  g.contours.forEach((seg, li) => {
    ctx.strokeStyle = rgba(cols[li], al[li]); ctx.lineWidth = 0.8; ctx.beginPath();
    for (let i = 0; i < seg.length; i += 6) { const a = proj(seg[i], seg[i + 1], seg[i + 2]), b = proj(seg[i + 3], seg[i + 4], seg[i + 5]); if (a[2] < 0.02 || b[2] < 0.02) continue; ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
  });
  ctx.strokeStyle = rgba([225, 255, 250], 0.85); ctx.lineWidth = 1.05;
  g.coast.forEach((ring) => { ctx.beginPath(); let on = false; for (let i = 0; i < ring.length; i += 3) { const [x, y, z] = proj(ring[i], ring[i + 1], ring[i + 2]); if (z < 0.01) { on = false; continue; } ctx[on ? "lineTo" : "moveTo"](x, y); on = true; } ctx.stroke(); });

  const shade = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.38, R * 0.3, cx, cy, R * 1.02);
  shade.addColorStop(0, "rgba(3,12,16,0)"); shade.addColorStop(0.7, "rgba(3,12,16,.22)"); shade.addColorStop(1, "rgba(3,12,16,.9)"); ctx.fillStyle = shade; ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  ctx.restore();

  ctx.globalCompositeOperation = "lighter";
  const rim = ctx.createRadialGradient(cx, cy, R * 0.93, cx, cy, R * 1.13); rim.addColorStop(0, rgba(AQUA, 0)); rim.addColorStop(0.35, rgba(AQUA, 0.4)); rim.addColorStop(1, rgba(AQUA, 0));
  ctx.fillStyle = rim; ctx.beginPath(); ctx.arc(cx, cy, R * 1.13, 0, 6.283); ctx.fill();
  ctx.strokeStyle = rgba(AQUA, 0.5); ctx.lineWidth = 1.1; ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI * 1.02, Math.PI * 1.46); ctx.stroke();

  // a few synthetic arcs between real places; a single travelling highlight on hover/focus
  ARCS.forEach(([A, B], k) => {
    ctx.beginPath(); let on = false, any = false;
    for (let i = 0; i <= 40; i++) { const v = slerp(A, B, i / 40, 0.2), [x, y, z] = proj(v[0], v[1], v[2]); if (z < -0.02) { on = false; continue; } ctx[on ? "lineTo" : "moveTo"](x, y); on = true; any = true; }
    if (!any) return; ctx.strokeStyle = rgba(k % 2 ? VIOLET : AQUA, 0.6); ctx.lineWidth = 1.1; ctx.stroke();
    const p = clamp01((ht - k * 0.3) / 2.2);
    if (p > 0 && p < 1 && hover > 0.02) { const v = slerp(A, B, p, 0.2), [x, y, z] = proj(v[0], v[1], v[2]); if (z > 0) glow(ctx, x, y, 12, [225, 255, 250], 0.9 * hover); }
    [A, B].forEach((c) => { const [x, y, z] = proj(c[0] * 1.004, c[1] * 1.004, c[2] * 1.004); if (z > 0.05) { glow(ctx, x, y, 6, AQUA, 0.5); ctx.fillStyle = rgba([235, 255, 252], 0.95); ctx.beginPath(); ctx.arc(x, y, 1.5, 0, 6.283); ctx.fill(); } });
  });
  ctx.globalCompositeOperation = "source-over";
}

export default function GlobeArt() {
  const { wrap, cv } = useCanvasArt(drawGlobe, { settled: 4 });
  return <div ref={wrap} className="art-svg canvas-art"><canvas ref={cv} /></div>;
}
