// One shared animation clock for every canvas on the page. A single requestAnimationFrame loop runs only while at
// least one subscriber reports itself active (visible, playing, or mid-interaction), and stops entirely otherwise.
export interface Tickable {
  /** cheap predicate: should this subscriber be ticked right now? */
  active: () => boolean;
  /** called with seconds since this subscriber's previous tick (capped) */
  tick: (dt: number) => void;
  /** minimum ms between ticks (frame cap) */
  minInterval?: number;
  last?: number;
}

const subs = new Set<Tickable>();
let raf = 0;

function loop(now: number) {
  raf = 0;
  let any = false;
  for (const s of subs) {
    if (!s.active()) { s.last = undefined; continue; }
    any = true;
    if (s.last === undefined) { s.last = now; continue; }
    const gap = now - s.last;
    if (gap >= (s.minInterval ?? 0)) { s.last = now; s.tick(Math.min(gap / 1000, 0.1)); }
  }
  if (any && !document.hidden) raf = requestAnimationFrame(loop);
}

/** Ask the clock to run; call whenever a subscriber may have become active. */
export function wake() { if (!raf && !document.hidden) raf = requestAnimationFrame(loop); }

export function subscribe(s: Tickable): () => void {
  subs.add(s); wake();
  return () => { subs.delete(s); };
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
