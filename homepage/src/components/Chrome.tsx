import { useEffect, useState } from "react";
import ClosingWave from "../scene/ClosingWave";

export function Nav() {
  const [solid, setSolid] = useState(false);
  useEffect(() => { const f = () => setSolid(scrollY > 40); f(); addEventListener("scroll", f, { passive: true }); return () => removeEventListener("scroll", f); }, []);
  return (
    <header className={`nav ${solid ? "solid" : ""}`}>
      <div className="wrap nav-in">
        <a className="mark" href="#top" aria-label="The AI Universe — home"><svg viewBox="0 0 64 64" width="26" height="26" aria-hidden="true"><g fill="none" stroke="currentColor" strokeWidth="2.4"><ellipse cx="32" cy="32" rx="25" ry="10" transform="rotate(-24 32 32)" /><ellipse cx="32" cy="32" rx="25" ry="10" transform="rotate(36 32 32)" stroke="#8EADBA" /></g><circle cx="32" cy="32" r="5" fill="#7774BB" /></svg><span>The AI Universe</span></a>
        <nav aria-label="Primary" className="links">
          <a href="#projects">Projects</a>
          <a href="#story">Story</a>
          <a href="/portal" rel="nofollow">Open my apps</a>
        </nav>
      </div>
    </header>
  );
}

export function Story() {
  return (
    <section id="story" className="section story" aria-labelledby="story-title">
      <div className="wrap story-grid">
        <svg className="story-filament" viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="stF" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#97c6ca" stopOpacity="0" /><stop offset=".3" stopColor="#97c6ca" stopOpacity=".34" /><stop offset=".75" stopColor="#2f9db6" stopOpacity=".28" /><stop offset="1" stopColor="#2f9db6" stopOpacity="0" /></linearGradient></defs>
          <path d="M0 96 C260 20 420 120 640 54 S900 30 1000 62" fill="none" stroke="url(#stF)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        <div>
          <p className="eyebrow mono">── 02 / Why I build ──────────</p>
          <h2 id="story-title">Curiosity first. Then something useful.</h2>
        </div>
        <div className="prose">
          <p>Every project here began with a small question I wanted answered: where did I save that idea, which photograph is the strongest, what is this contract market really doing.</p>
          <p>Knowledge, creativity and practical AI feed one another. Notes become context for agents, agents help me see my photography and research more clearly, and the results flow back into the notes.</p>
          <p>I keep the data close, the tools simple, and a person in charge of every action that matters. This page is the front door to the public side of that work.</p>
        </div>
      </div>
    </section>
  );
}

export function Closing() {
  return (
    <section className="section closing" aria-labelledby="closing-title">
      <ClosingWave />
      <div className="wrap closing-in">
        <h2 id="closing-title">Step inside the universe.</h2>
        <div className="cta"><a className="btn btn-primary" href="#projects">Explore projects <span aria-hidden="true">→</span></a></div>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap foot-in mono">
        <span>© 2026 The AI Universe</span>
        <span>Public showcase · Private projects stay private · No tracking</span>
        <span><a href="/portal" rel="nofollow">Owner portal</a> · <a href="#top">Back to top ↑</a></span>
      </div>
    </footer>
  );
}
