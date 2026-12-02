import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { subscribe, wake } from "../lib/clock";
import { drawFlow, flowQuality, type FlowPoint } from "./flow";

export interface FlowApi { replay: () => void }
interface Props {
  motion: boolean;
  /** project highlighted by the visitor (hover/focus), or -1 */
  override: number;
  nodeEls: React.MutableRefObject<(HTMLElement | null)[]>;
  onAuto: (i: number) => void;
  onUnsupported: () => void;
  apiRef: Ref<FlowApi>;
}

const STATIC_T = 7, INTRO_END = 7.2, CYCLE = 4.5;

export default function FlowScene({ motion, override, nodeEls, onAuto, onUnsupported, apiRef }: Props) {
  const host = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const live = useRef({ motion, override, onAuto });
  live.current = { motion, override, onAuto };
  const ctl = useRef<{ draw: () => void; replay: () => void } | null>(null);
  useImperativeHandle(apiRef, () => ({ replay: () => ctl.current?.replay() }), []);
  useEffect(() => { ctl.current?.draw(); wake(); }, [motion, override]);

  useEffect(() => {
    const el = host.current!, c = cv.current!, ctx = c.getContext("2d");
    if (!ctx) { onUnsupported(); return; }
    let w = 0, h = 0, t = STATIC_T, onScreen = true, oneShot = false, auto = -1, opts = flowQuality(1200);
    t = live.current.motion ? 0 : STATIC_T;

    const place = (pts: FlowPoint[]) => pts.forEach((p, i) => {
      const n = nodeEls.current[i]; if (!n) return;
      n.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`; n.style.opacity = String(Math.min(1, p.reveal * 1.2));
    });
    const draw = () => {
      if (!w || !h) return;
      const sel = live.current.override >= 0 ? live.current.override : (live.current.motion || oneShot) && t > 5 ? Math.floor((t - 5) / CYCLE) % 6 : -1;
      if (sel !== auto && live.current.override < 0) { auto = sel; live.current.onAuto(sel); }
      place(drawFlow(ctx, w, h, t, opts, sel));
    };
    const size = () => {
      w = el.clientWidth; h = el.clientHeight; if (!w || !h) return;
      const dpr = Math.min(devicePixelRatio || 1, w < 760 ? 1.25 : 1.5);
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); opts = flowQuality(w); draw();
    };
    const unsub = subscribe({
      minInterval: 1000 / 40,
      active: () => (live.current.motion || oneShot) && onScreen && !document.hidden,
      tick: (dt) => {
        t += dt;
        if (oneShot && !live.current.motion && t >= INTRO_END) { t = STATIC_T; oneShot = false; }
        draw();
      },
    });
    ctl.current = {
      draw,
      // Replay is a one-off: it never touches the saved motion preference, and a paused page settles back to the still state.
      replay: () => { t = 0; auto = -1; oneShot = !live.current.motion; wake(); draw(); },
    };
    const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; if (onScreen) wake(); }); io.observe(el);
    const ro = new ResizeObserver(size); ro.observe(el);
    size();
    return () => { unsub(); io.disconnect(); ro.disconnect(); ctl.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={host} className="portal-canvas"><canvas ref={cv} aria-hidden="true" /></div>;
}
