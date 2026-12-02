import { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { PROJECTS } from "../data/projects";
import { NODE_SLOTS } from "../scene/nodes";
import FlowScene, { type FlowApi } from "../scene/FlowScene";
import { useMotion } from "../lib/motion";

export default function Hero() {
  const { motion, toggle } = useMotion();
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState(-1);
  const [auto, setAuto] = useState(-1);
  const nodeEls = useRef<(HTMLElement | null)[]>([]);
  const root = useRef<HTMLElement>(null);
  const flow = useRef<FlowApi>(null);
  const shown = hover >= 0 ? hover : auto;

  useEffect(() => {
    if (!motion || !root.current) return;
    const ctx = gsap.context(() => {
      // translate only: copy is legible from first paint, never gated on the intro
      gsap.from(".hero-in", { y: 22, duration: 0.9, ease: "power3.out", stagger: 0.09, delay: 0.1, clearProps: "all" });
    }, root);
    return () => ctx.revert();
  }, [motion]);

  // Off-screen heroes pause the remaining ambient CSS (node pings, scroll cue).
  useEffect(() => {
    const el = root.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => { el.dataset.offscreen = String(!e.isIntersecting); }); io.observe(el); return () => io.disconnect();
  }, []);

  return (
    <section ref={root} className="hero" aria-labelledby="hero-title">
      <div className="portal">
        {!failed && <FlowScene apiRef={flow} motion={motion} override={hover} nodeEls={nodeEls} onAuto={setAuto} onUnsupported={() => setFailed(true)} />}
        <nav className={`nodes ${failed ? "static" : "live"}`} aria-label="Project constellation">
          {NODE_SLOTS.map((s, i) => {
            const p = PROJECTS.find((x) => x.id === s.projectId)!;
            return (
              <a key={s.projectId} ref={(el) => { nodeEls.current[i] = el; }} className="node" href={`#card-${p.id}`}
                 onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(-1)} onFocus={() => setHover(i)} onBlur={() => setHover(-1)}
                 style={{ "--fx": s.fx, "--fy": s.fy, "--mx": s.mx, "--my": s.my } as React.CSSProperties}>
                <span className="node-dot" aria-hidden="true" /><span className="node-label">{p.title}</span>
              </a>
            );
          })}
        </nav>
      </div>
      <div className="hero-vignette" aria-hidden="true" />
      <div className="wrap hero-copy">
        <p className="eyebrow hero-in">The AI Universe <span className="dim">/ {String(PROJECTS.length).padStart(2, "0")} connected projects</span></p>
        <h1 id="hero-title" className="hero-in">Intelligence, built around <em>curiosity.</em></h1>
        <p className="lede hero-in">A connected universe of AI applications, creative tools, autonomous agents, and experiments.</p>
        <div className="cta hero-in">
          <a className="btn btn-primary" href="/portal" rel="nofollow">Open my apps <span aria-hidden="true">→</span></a>
          <a className="btn btn-quiet" href="#projects">Explore projects</a>
          <a className="btn btn-quiet" href="#story">Why I build</a>
        </div>
      </div>
      <p className="project-label mono" aria-hidden="true" data-on={shown >= 0}>
        <span className="number">{shown >= 0 ? `${String(shown + 1).padStart(2, "0")} / ${String(PROJECTS.length).padStart(2, "0")}` : ""}</span>
        <span className="name">{shown >= 0 ? PROJECTS[shown].title : ""}</span>
      </p>
      <div className="wrap hero-foot">
        <a className="scrollcue" href="#projects" aria-label="Scroll to projects"><span className="line" aria-hidden="true" /> Scroll</a>
        <p className="hint mono">Hover or focus a light to name it</p>
        <div className="controls">
          <button className="motion-btn" type="button" onClick={() => flow.current?.replay()}>Replay opening</button>
          <button className="motion-btn" type="button" onClick={toggle} aria-pressed={!motion}>
            <span aria-hidden="true">{motion ? "❚❚" : "▶"}</span> {motion ? "Pause motion" : "Play motion"}
          </button>
        </div>
      </div>
    </section>
  );
}
