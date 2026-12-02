import { useEffect, useRef } from "react";
import { subscribe, wake } from "../lib/clock";
import { useMotion } from "../lib/motion";
import { drawFlow, type FlowOpts } from "./flow";

// The closing echo of the opening: one restrained wave of light with six distant nodes. It reveals once, when first seen
// (never loops), and is a finished still for reduced motion, a paused page, or after the reveal.
export default function ClosingWave() {
  const { motion } = useMotion();
  const host = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const live = useRef({ motion }); live.current = { motion };
  const redraw = useRef<(() => void) | null>(null);
  useEffect(() => { redraw.current?.(); wake(); }, [motion]);

  useEffect(() => {
    const el = host.current!, c = cv.current!, ctx = c.getContext("2d"); if (!ctx) return;
    let w = 0, h = 0, t = 7, seen = false, revealing = false, opts: FlowOpts;
    const quality = (): FlowOpts => {
      const small = w < 760;
      return { lanes: small ? 36 : 56, steps: small ? 44 : 70, signals: small ? 24 : 44, spokes: small ? 6 : 9, brightness: 0.55, emphasis: 0.35, nodeScale: small ? 0.5 : 0.62, fit: small ? { x0: 0.08, x1: 0.92, y0: 0.7, y1: 0.94 } : { x0: 0.1, x1: 0.9, y0: 0.68, y1: 0.93 } };
    };
    const draw = () => { if (w && h) drawFlow(ctx, w, h, t, opts, -1, true); };
    const size = () => { w = el.clientWidth; h = el.clientHeight; if (!w || !h) return; const d = Math.min(devicePixelRatio || 1, 1.5); c.width = Math.round(w * d); c.height = Math.round(h * d); ctx.setTransform(d, 0, 0, d, 0, 0); opts = quality(); draw(); };
    const unsub = subscribe({
      minInterval: 1000 / 30, active: () => revealing,
      tick: (dt) => { t += dt * 2; if (t >= 7) { t = 7; revealing = false; } draw(); },
    });
    redraw.current = () => { if (!live.current.motion && revealing) { revealing = false; t = 7; } draw(); };
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !seen) { seen = true; if (live.current.motion) { t = 0; revealing = true; wake(); } }
    }, { threshold: 0.35 });
    io.observe(el);
    const ro = new ResizeObserver(size); ro.observe(el); size();
    return () => { unsub(); io.disconnect(); ro.disconnect(); redraw.current = null; };
  }, []);

  return <div ref={host} className="closing-wave" aria-hidden="true"><canvas ref={cv} /></div>;
}
