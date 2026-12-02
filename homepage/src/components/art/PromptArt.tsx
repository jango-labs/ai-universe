import { AQUA, clamp01, ease, rgba, rng, TEAL, useCanvasArt, type ArtFrame } from "./useCanvasArt";

// Prompt Library: abstract glyph streams that align into structured lines. At rest roughly half-ordered; one reveal on
// hover/focus brings them into line. Abstract glyphs only: no words, no wallpaper, no looping chatter.
const GL = "=+#:-/|~";
const hash = (a: number, b: number) => { let h = Math.imul(a + 374761393, 668265263) ^ Math.imul(b + 1442695041, 2246822519); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const DOC = (() => {
  const r = rng(11); // per row: word segments {start, len, glyph, accent}
  return Array.from({ length: 48 }, (_, row) => {
    const segs: { s: number; n: number; g: string; a: number }[] = []; let x = row % 6 === 0 ? 0 : (row % 6) * 2 - 2;
    while (x < 60) { const n = 3 + Math.floor(r() * 7); segs.push({ s: x, n, g: GL[Math.floor(r() * 4)], a: r() < 0.1 ? 1 : r() < 0.04 ? 2 : 0 }); x += n + 1 + (r() < 0.15 ? 1 : 0); if (r() < 0.06) break; }
    return segs;
  });
})();

export function drawPrompt(f: ArtFrame) {
  const { ctx, W, H, hover, ht, px, wide } = f;
  const cw = wide ? 10.4 : 9.6, ch = wide ? 17.5 : 16.5, cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
  const align = 0.5 + 0.5 * ease(ht / 1.7) * hover;

  // typographic depth: a very large prompt chevron, blurred behind and outlined in front
  const big = Math.min(W, H) * (wide ? 1.1 : 0.95), bx = W * 0.74 + (hover > 0.01 ? (px / W - 0.5) * 16 * hover : 0), by = H * (wide ? 0.5 : 0.36);
  ctx.save(); ctx.font = `500 ${big}px "IBM Plex Mono", ui-monospace, monospace`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.globalCompositeOperation = "lighter";
  ctx.filter = `blur(${Math.max(7, big * 0.04)}px)`; ctx.fillStyle = rgba(TEAL, 0.3); ctx.fillText(">", bx, by);
  ctx.filter = "none"; ctx.strokeStyle = rgba(AQUA, 0.22); ctx.lineWidth = 1.2; ctx.strokeText(">", bx + 8, by - 6); ctx.restore();

  ctx.font = `${wide ? 14.5 : 13.5}px "IBM Plex Mono", ui-monospace, monospace`; ctx.textBaseline = "top"; ctx.textAlign = "left";
  for (let gy = 0; gy < rows; gy++) {
    const segs = DOC[gy % DOC.length], y = gy * ch;
    for (let gx = 0; gx < cols; gx++) {
      const u = gx / cols, seg = segs.find((s) => gx - 1 >= s.s && gx - 1 < s.s + s.n);
      const p = clamp01(align * (0.25 + 0.95 * ease((u - 0.08) / 0.62)) + 0.12);           // chance this cell is in order
      const ordered = !!seg && hash(gx * 3 + 1, gy * 5 + 2) < p;
      if (ordered) {
        const accent = seg!.a === 1 ? [150, 146, 235] : seg!.a === 2 ? AQUA : null;
        ctx.fillStyle = rgba(accent ?? AQUA, accent ? 0.95 : 0.34 + 0.2 * ease(u + 0.2)); ctx.fillText(seg!.g, gx * cw, y);
      } else {
        const loose = 1 - p, j = 6 * loose, h = hash(gx, gy);
        ctx.fillStyle = rgba(AQUA, 0.07 + 0.12 * h * (1 - 0.5 * ease(u))); ctx.fillText(GL[Math.floor(hash(gx + 9, gy + 4) * GL.length)], gx * cw + (hash(gx, gy + 40) - 0.5) * j, y + (hash(gx + 40, gy) - 0.5) * j);
      }
    }
  }
}

export default function PromptArt() {
  const { wrap, cv } = useCanvasArt(drawPrompt, { settled: 3 });
  return <div ref={wrap} className="art-svg canvas-art"><canvas ref={cv} /></div>;
}
