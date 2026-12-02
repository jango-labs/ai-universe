import { useEffect, useRef, useState } from "react";
import { useMotion } from "../lib/motion";

export type ArtId = "hub" | "photovault" | "second-brain" | "prompt-library" | "geofusion";

/**
 * The five showcase illustrations are pre-rendered loops of the real animated 3D chrome geometry (see tools/art/render-art.mjs and
 * src/components/artShader.ts), played as short muted videos. That costs no GPU shader work in the visitor's browser, plays smoothly on
 * phones, and needs no WebGL. A still frame of the same scene is always underneath: it is what reduced-motion visitors see, and what shows
 * before the video starts or if it cannot play. A video exists only while its illustration is mostly on screen and the tab is visible; when it
 * leaves, the video is fully released (a paused-but-retained video can halve the page frame rate in some browsers). Dimensions are reserved (square).
 */
function LoopVideo({ id }: { id: ArtId }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const v = ref.current; if (!v) return;
    // StrictMode replays effects on the same video node. Restore the source
    // cleared by cleanup before starting playback again.
    v.src = `/art/${id}.webm`;
    v.muted = true;
    setShown(false);
    void v.play().catch(() => {});
    return () => { v.pause(); v.removeAttribute("src"); v.load(); };
  }, [id]);
  return (
    <video ref={ref} className="art3d-video" muted loop playsInline autoPlay preload="auto" aria-hidden="true" tabIndex={-1}
      src={`/art/${id}.webm`} onPlaying={() => setShown(true)} style={{ opacity: shown ? 1 : 0 }} />
  );
}

export default function ChromeArt({ id, label }: { id: ArtId; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const { motion } = useMotion();
  const [onScreen, setOnScreen] = useState(false), [tabVisible, setTabVisible] = useState(true);

  useEffect(() => {
    const el = wrap.current; if (!el || !motion) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    const vis = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", vis); vis();
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", vis); };
  }, [motion]);

  return (
    <div ref={wrap} className={`chrome-art art3d art-${id}`} role="img" aria-label={label}>
      <img className="art3d-still" src={`/art/${id}.jpg`} alt="" width={960} height={960} />
      {motion && onScreen && tabVisible && <LoopVideo id={id} />}
    </div>
  );
}
