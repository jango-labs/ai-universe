import { useEffect, useRef, useState } from "react";
import { MATURITY_LABEL, PROJECTS, type PublicProject } from "../data/projects";
import { AGENTS, ORCHESTRATOR } from "../data/agents";
import { useMotion } from "../lib/motion";
import UniverseLogo from "./UniverseLogo";
import ChromeHero from "./ChromeHero";
import ChromeArt, { type ArtId } from "./ChromeArt";

const APPS = PROJECTS.filter((p) => p.id !== "govcon-intelligence"); // GovCon is Agent 11 inside the Hub, not a separate app
const ART: Record<string, ArtId> = { "personal-ai-hub": "hub", "ai-photovault": "photovault", "second-brain": "second-brain", "prompt-library": "prompt-library", geofusion: "geofusion" };
const SHORT: Record<string, string> = { "personal-ai-hub": "AI Hub", "ai-photovault": "PhotoVault", "second-brain": "Second Brain", "prompt-library": "Prompt Library", geofusion: "GeoFusion" };
const ALT: Record<string, string> = {
  "personal-ai-hub": "Chrome nucleus with droplets on thin connections",
  "ai-photovault": "Stacked polished chrome plates with liquid metal between them",
  "second-brain": "A network of chrome nodes and filaments",
  "prompt-library": "A fan of thin chrome leaves",
  geofusion: "A topographic chrome landscape",
};

/* ---------- navigation ---------- */
export function Nav() {
  const { motion } = useMotion();
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { const f = () => setSolid(scrollY > 24); f(); addEventListener("scroll", f, { passive: true }); return () => removeEventListener("scroll", f); }, []);
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [open]);
  const close = () => setOpen(false);
  return (
    <header className={`nav ${solid ? "solid" : ""} ${open ? "open" : ""}`}>
      <div className="nav-in">
        <a className="brand" href="#top" aria-label="AI Universe, home" onClick={close}>
          <UniverseLogo motion={motion} />
          <span>AI Universe</span>
        </a>
        <nav id="site-nav" aria-label="Primary" className="links">
          <a href="#suite" onClick={close}>The suite</a>
          <a href="#connects" onClick={close}>How it connects</a>
          <a href="#agents" onClick={close}>Agents</a>
          <a className="nav-cta" href="/portal" rel="nofollow" onClick={close}>Open my apps</a>
        </nav>
        <button type="button" className="menu-btn" aria-expanded={open} aria-controls="site-nav" onClick={() => setOpen(!open)}>
          <span className="sr">{open ? "Close menu" : "Open menu"}</span><span aria-hidden="true" className="bars" />
        </button>
      </div>
    </header>
  );
}

/* ---------- hero ---------- */
export function Hero() {
  const { motion } = useMotion();
  return (
    <section id="top" className="hero" aria-labelledby="hero-title">
      <div className="hero-art">{motion ? <ChromeHero still={typeof location !== "undefined" && location.search.includes("still")} /> : <img className="chrome-still" src="/art/hero-chrome-still.png" alt="" width={1200} height={1200} />}</div>
      <div className="hero-scrim" aria-hidden="true" />
      <div className="hero-copy">
        <h1 id="hero-title"><span className="h-line">One intelligence.</span><span className="h-line grad">Five dimensions.</span></h1>
        <p className="hero-sub">Personal AI tools. Connected intelligence. Built for everyday life.</p>
        <div className="actions">
          <a className="btn primary" href="#suite">Explore the universe <span aria-hidden="true">→</span></a>
          <a className="btn ghost" href="#connects">How it connects</a>
        </div>
      </div>
      <ul className="hero-strip" aria-label="The five applications">
        {APPS.map((p) => <li key={p.id}><a href={`#app-${p.id}`}>{SHORT[p.id]}</a></li>)}
      </ul>
    </section>
  );
}

/* ---------- the suite ---------- */
function Detail({ p, onClose }: { p: PublicProject | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const echo = useRef(false);
  useEffect(() => { const d = ref.current; if (!d) return; if (p && !d.open) d.showModal(); if (!p && d.open) { echo.current = true; d.close(); } }, [p]);
  return (
    <dialog ref={ref} className="detail" aria-labelledby="detail-title" onClose={() => { if (echo.current) { echo.current = false; return; } onClose(); }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {p && (
        <div className="detail-inner">
          <button className="detail-x" type="button" onClick={onClose} aria-label="Close project details">✕</button>
          <p className="eyebrow">{p.category} · {MATURITY_LABEL[p.maturity]}</p>
          <h3 id="detail-title">{p.title}</h3>
          <p className="tagline">{p.tagline}</p>
          <p>{p.summary}</p>
          <ul className="caps">{p.capabilities.map((c) => <li key={c}>{c}</li>)}</ul>
          <p className="note">This is a private project with no public demo. Nothing here links to it.</p>
        </div>
      )}
    </dialog>
  );
}

export function Suite() {
  const [active, setActive] = useState<PublicProject | null>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const open = (p: PublicProject) => { invoker.current = document.activeElement as HTMLElement | null; setActive(p); };
  const close = () => { setActive(null); const el = invoker.current; invoker.current = null; requestAnimationFrame(() => el?.focus()); };
  return (
    <section id="suite" className="section" aria-labelledby="suite-title">
      <div className="wrap">
        <p className="eyebrow">The suite</p>
        <h2 id="suite-title">Five tools, each one useful on its own.</h2>
        <p className="lede">Built one at a time to solve a real problem, then connected where it made sense.</p>
        <div className="rows">
          {APPS.map((p, i) => (
            <article id={`app-${p.id}`} key={p.id} className={`row ${i % 2 ? "flip" : ""}`} aria-labelledby={`t-${p.id}`}>
              <div className="row-art"><ChromeArt id={ART[p.id]} label={ALT[p.id]} /></div>
              <div className="row-text">
                <p className="eyebrow sm"><span>{String(i + 1).padStart(2, "0")}</span> · {p.category}</p>
                <h3 id={`t-${p.id}`}>{p.title}</h3>
                <p className="tagline">{p.tagline}</p>
                <p className="body">{p.summary}</p>
                <ul className="caps">{p.capabilities.map((c) => <li key={c}>{c}</li>)}</ul>
                <div className="row-actions">
                  <button type="button" className="link-btn" onClick={() => open(p)} aria-haspopup="dialog">Explore project <span aria-hidden="true">→</span><span className="sr"> — {p.title}</span></button>
                  <a className="link-quiet" href="/portal" rel="nofollow">Open in my apps<span className="sr"> — {p.title}</span></a>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
      <Detail p={active} onClose={close} />
    </section>
  );
}

/* ---------- agents: slim vertical panels ---------- */
const COUNT_WORD: Record<number, string> = { 9: "Nine", 10: "Ten", 11: "Eleven", 12: "Twelve", 13: "Thirteen" };
const OFFSETS = [0, 64, 128, 40, 96, 152, 24, 104, 72, 136, 48, 112];

export function Agents() {
  const [open, setOpen] = useState<number | null>(null);
  const items = [{ key: 0, number: "◇", name: ORCHESTRATOR.name, short: "Orchestrator", job: ORCHESTRATOR.job, orch: true }, ...AGENTS.map((a) => ({ key: a.number, number: String(a.number).padStart(2, "0"), name: a.name, short: a.short, job: a.job, orch: false }))];
  return (
    <section id="agents" className="section" aria-labelledby="agents-title">
      <div className="wrap">
        <p className="eyebrow">Behind all five</p>
        <h2 id="agents-title">{COUNT_WORD[AGENTS.length] ?? AGENTS.length} specialist agents, one orchestrator.</h2>
        <p className="lede">The Hub is not one model answering everything. A central orchestrator hands each request to a narrow specialist; actions wait for approval and are logged.</p>
      </div>
      <div className="lineup-wrap">
        <ul className="lineup" role="list" aria-label="Personal AI Hub agents" onPointerLeave={(e) => { if (e.pointerType === "mouse") setOpen(null); }}>
          {items.map((a, i) => {
            const on = open === a.key;
            return (
              <li key={a.key} className={`panel ${on ? "on" : ""} ${a.orch ? "orch" : ""}`} style={{ ["--off" as string]: `${OFFSETS[i % OFFSETS.length]}px` }}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setOpen(a.key); }}>
                <button type="button" aria-expanded={on} aria-controls={`ag-${a.key}`} onClick={(e) => { setOpen(on ? null : a.key); if (!on) e.currentTarget.closest("li")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", inline: "nearest", block: "nearest" }); }} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setOpen(a.key); }}>
                  <span className="p-num">{a.number}</span>
                  <span className="p-name"><span className="p-short">{a.short}</span><span className="p-full">{a.name}</span></span>
                  <span id={`ag-${a.key}`} className="p-job" hidden={!on}>{a.job}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="scroll-hint" aria-hidden="true">Swipe to see every agent →</p>
      </div>
    </section>
  );
}

/* ---------- how it connects ---------- */
const STEPS = [
  { n: "01", h: "Second Brain", k: "Notes live here", d: "Notes, sources and decisions kept as plain Markdown in Obsidian." },
  { n: "02", h: "Knowledge agent", k: "The Hub reads them", d: "Finds and connects what is in the Second Brain when you ask." },
  { n: "03", h: "Orchestrator", k: "Requests are routed", d: "Each request goes to the right specialist. Actions wait for approval and are logged." },
  { n: "04", h: "GovCon agent", k: "Research inside the Hub", d: "Federal contracting research runs as the Hub's eleventh agent." },
  { n: "05", h: "One front door", k: "Separate, not merged", d: "PhotoVault, Prompt Library and GeoFusion stand alone. Each keeps its own sign-in; a private gateway opens them." },
];
export function Connects() {
  return (
    <section id="connects" className="section" aria-labelledby="connects-title">
      <div className="wrap">
        <p className="eyebrow">How it connects</p>
        <h2 id="connects-title">Connected where it counts.</h2>
        <p className="lede">Some tools hand work to each other. Others simply share a front door. Here is which is which.</p>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n}><span className="s-n" aria-hidden="true">{s.n}</span><h3>{s.h}</h3><p className="s-k">{s.k}</p><p>{s.d}</p></li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* ---------- closing + footer ---------- */
export function Closing() {
  return (
    <section className="section closing" aria-labelledby="closing-title">
      <div className="wrap">
        <h2 id="closing-title">Step inside the universe.</h2>
        <div className="actions">
          <a className="btn primary" href="/portal" rel="nofollow">Open my apps <span aria-hidden="true">→</span></a>
          <a className="btn ghost" href="#suite">Explore the suite</a>
        </div>
      </div>
    </section>
  );
}
export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap foot-in">
        <p>Five tools. {AGENTS.length} specialist agents and an orchestrator. One private front door.</p>
        <p className="mono">© 2026 AI Universe · <a href="/portal" rel="nofollow">Owner portal</a></p>
      </div>
    </footer>
  );
}
