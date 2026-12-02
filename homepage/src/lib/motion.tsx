import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface MotionCtx { motion: boolean; toggle: () => void; reducedByOS: boolean }
const Ctx = createContext<MotionCtx>({ motion: true, toggle: () => {}, reducedByOS: false });
export const useMotion = () => useContext(Ctx);

const KEY = "aiu-motion";
function readPref(): boolean | null {
  try { const v = localStorage.getItem(KEY); return v === null ? null : v === "on"; } catch { return null; }
}

/** Motion is on unless the OS asks for reduced motion or the visitor turned it off. The choice is local only. */
export function MotionProvider({ children }: { children: ReactNode }) {
  const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [reducedByOS, setOS] = useState(!!mq?.matches);
  const [pref, setPref] = useState<boolean | null>(readPref);
  useEffect(() => {
    if (!mq) return; const f = () => setOS(mq.matches); mq.addEventListener("change", f); return () => mq.removeEventListener("change", f);
  }, [mq]);
  const motion = pref ?? !reducedByOS;
  useEffect(() => { document.documentElement.dataset.motion = motion ? "on" : "off"; }, [motion]);
  const toggle = useCallback(() => setPref(() => { const n = !motion; try { localStorage.setItem(KEY, n ? "on" : "off"); } catch { /* storage unavailable */ } return n; }), [motion]);
  const value = useMemo(() => ({ motion, toggle, reducedByOS }), [motion, toggle, reducedByOS]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** True while the element is on screen; lets canvases stop drawing off-screen. */
export function useOnScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useState(() => ({ current: null as T | null }))[0];
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting), { rootMargin: "80px" }); io.observe(el); return () => io.disconnect();
  }, [ref]);
  return [ref, on];
}
