import { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { MATURITY_LABEL, PROJECTS, type PublicProject } from "../data/projects";
import ProjectArt from "./ProjectArt";
import { useMotion } from "../lib/motion";

gsap.registerPlugin(ScrollTrigger);

function Card({ p, index, open }: { p: PublicProject; index: number; open: (p: PublicProject) => void }) {
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
    e.currentTarget.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
  };
  return (
    <article id={`card-${p.id}`} className={`card span-${p.span} ${p.featured ? "featured" : ""} art-${p.art}`} onPointerMove={move} aria-labelledby={`t-${p.id}`}>
      <ProjectArt kind={p.art} />
      <div className="card-light" aria-hidden="true" />
      {p.artNote && <p className="art-note mono">Temporary illustration</p>}
      <div className="card-body">
        <div className="card-meta mono">
          <span>{String(index + 1).padStart(2, "0")} · {p.category}</span>
          <span className={`status ${p.maturity}`}>{MATURITY_LABEL[p.maturity]}</span>
        </div>
        <div>
          <h3 id={`t-${p.id}`}>{p.title}</h3>
          <p className="tagline">{p.tagline}</p>
          <p className="summary">{p.blurb}</p>
          <button className="card-link" type="button" onClick={() => open(p)} aria-haspopup="dialog">
            Explore project <span aria-hidden="true">→</span><span className="sr"> — {p.title}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

function Detail({ p, onClose }: { p: PublicProject | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closedByState = useRef(false);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (p && !d.open) d.showModal();
    if (!p && d.open) { closedByState.current = true; d.close(); }
  }, [p]);
  // Native `close` (Esc) is asynchronous; ignore the echo of a close we started so it cannot close a newly opened dialog.
  const onNativeClose = () => { if (closedByState.current) { closedByState.current = false; return; } onClose(); };
  return (
    <dialog ref={ref} className="detail" aria-labelledby="detail-title" onClose={onNativeClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {p && (
        <div className="detail-inner">
          <button className="detail-x" type="button" onClick={onClose} aria-label="Close project details">✕</button>
          <p className="eyebrow mono">{p.category} · <span className={`status ${p.maturity}`}>{MATURITY_LABEL[p.maturity]}</span></p>
          <h3 id="detail-title">{p.title}</h3>
          <p className="tagline">{p.tagline}</p>
          <p>{p.summary}</p>
          <ul className="caps">{p.capabilities.map((c) => <li key={c}>{c}</li>)}</ul>
          <p className="tags mono">{p.tags.map((t) => `#${t}`).join("  ")}</p>
          {p.artNote && <p className="tmp">{p.artNote}</p>}
          <p className="note">{p.publicDemoUrl ? "" : "This is a private project with no public demo. Nothing here links to it."}</p>
        </div>
      )}
    </dialog>
  );
}

export default function Gallery() {
  const [active, setActive] = useState<PublicProject | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const open = (p: PublicProject) => { invoker.current = document.activeElement as HTMLElement | null; setActive(p); };
  const close = () => { setActive(null); const el = invoker.current; invoker.current = null; requestAnimationFrame(() => el?.focus()); };

  // Cards off-screen stop their ambient CSS animation (see `[data-offscreen]` in styles.css).
  useEffect(() => {
    const cards = grid.current?.querySelectorAll<HTMLElement>(".card"); if (!cards) return;
    const io = new IntersectionObserver((es) => es.forEach((e) => { (e.target as HTMLElement).dataset.offscreen = String(!e.isIntersecting); }), { rootMargin: "120px" });
    cards.forEach((c) => io.observe(c)); return () => io.disconnect();
  }, []);
  const { motion } = useMotion();

  useEffect(() => {
    if (!motion || !grid.current) return;
    const ctx = gsap.context(() => {
      gsap.utils.toArray<HTMLElement>(".card").forEach((el) => {
        gsap.from(el, { y: 36, opacity: 0, duration: 0.9, ease: "power3.out", clearProps: "all",
          scrollTrigger: { trigger: el, start: "top 94%", once: true } });
      });
    }, grid);
    return () => ctx.revert();
  }, [motion]);

  return (
    <section id="projects" className="section" aria-labelledby="projects-title">
      <div className="wrap">
        <p className="eyebrow mono">── 01 / Projects ─────────────</p>
        <h2 id="projects-title">Six things I’ve built, and how they connect.</h2>
        <p className="lede sm">Each one started as a question. Together they form a working system for knowledge, creativity, research, and everyday life.</p>
        <div className="grid" ref={grid}>
          {PROJECTS.map((p, i) => <Card key={p.id} p={p} index={i} open={open} />)}
        </div>
      </div>
      <Detail p={active} onClose={close} />
    </section>
  );
}
