import { useEffect, useRef } from "react";
import { useMotion, useOnScreen } from "../../lib/motion";
import { subscribe, wake } from "../../lib/clock";

export interface ArtFrame {
  ctx: CanvasRenderingContext2D;
  W: number; H: number; dpr: number;
  /** card is wide enough for the landscape composition (art sits right of the copy) */
  wide: boolean;
  /** focal point and radius that keep the subject clear of the copy in both layouts */
  cx: number; cy: number; R: number;
  /** 0..1 eased hover/focus amount; `ht` = seconds since hover/focus began (0 at rest); pointer in canvas px */
  hover: number; ht: number; px: number; py: number;
}
export interface ArtOptions {
  /** `ht` used for the fully revealed state when motion is paused (default 3 s) */
  settled?: number;
}

/**
 * Plumbing for the canvas artwork. Each piece is a finished still at rest and only animates, briefly, while its card is
 * hovered or focused. Nothing runs at rest, off-screen or in a hidden tab, and all pieces share the page clock.
 */
export function useCanvasArt(draw: (f: ArtFrame) => void, opts: ArtOptions = {}) {
  const { motion } = useMotion();
  const [wrap, visible] = useOnScreen<HTMLDivElement>();
  const cv = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw); drawRef.current = draw;
  const live = useRef({ motion, visible }); live.current = { motion, visible };
  const settled = opts.settled ?? 3;

  useEffect(() => {
    const c = cv.current, host = wrap.current; if (!c || !host) return;
    const card = host.closest<HTMLElement>(".card");
    const ctx = c.getContext("2d"); if (!ctx) return;
    const s = { hover: 0, target: 0, ht: 0, px: 0, py: 0 };

    const paint = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2), W = host.clientWidth, H = host.clientHeight;
      if (!W || !H) return;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      const wide = (card?.clientWidth ?? W) >= 640;
      drawRef.current({
        ctx, W, H, dpr, wide, cx: W * 0.5, cy: wide ? H * 0.5 : H * 0.38,
        R: wide ? Math.min(W * 0.46, H * 0.42) : Math.min(W * 0.4, H * 0.25),
        hover: s.hover, ht: s.ht, px: s.px, py: s.py,
      });
    };

    const unsub = subscribe({
      minInterval: 1000 / 40,
      active: () => live.current.motion && live.current.visible && (s.target > 0 || s.hover > 0.004),
      tick: (dt) => {
        s.hover += (s.target - s.hover) * Math.min(1, dt * 5);
        s.ht += dt;
        if (s.target === 0 && s.hover <= 0.004) { s.hover = 0; s.ht = 0; }
        paint();
      },
    });
    const enter = () => {
      s.target = 1;
      if (!live.current.motion) { s.hover = 1; s.ht = settled; paint(); } else wake();
    };
    const leave = () => { s.target = 0; if (!live.current.motion) { s.hover = 0; s.ht = 0; paint(); } else wake(); };
    const move = (e: PointerEvent) => { const r = host.getBoundingClientRect(); s.px = e.clientX - r.left; s.py = e.clientY - r.top; };
    card?.addEventListener("pointerenter", enter); card?.addEventListener("pointerleave", leave); card?.addEventListener("pointermove", move);
    card?.addEventListener("focusin", enter); card?.addEventListener("focusout", leave);
    const ro = new ResizeObserver(paint); ro.observe(host);
    paint();
    document.fonts?.ready.then(paint).catch(() => {});
    return () => {
      unsub(); ro.disconnect();
      card?.removeEventListener("pointerenter", enter); card?.removeEventListener("pointerleave", leave); card?.removeEventListener("pointermove", move);
      card?.removeEventListener("focusin", enter); card?.removeEventListener("focusout", leave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wrap, settled]);

  // pausing mid-hover returns to the finished still
  useEffect(() => { wake(); }, [motion]);
  return { wrap, cv };
}

export const IVORY = [241, 244, 243] as const, ICE = [151, 198, 202] as const, AQUA = [157, 221, 224] as const, TEAL = [47, 157, 182] as const, VIOLET = [119, 116, 187] as const;
export const rgba = (c: readonly number[], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, a)})`;
export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const ease = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

/** Soft additive light in the hero's aqua. */
export function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: readonly number[], a: number) {
  if (a <= 0.003 || r <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(c, a)); g.addColorStop(0.2, rgba(c, a * 0.4)); g.addColorStop(1, rgba(c, 0));
  ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** Deterministic PRNG so artwork is identical on every render. */
export function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
