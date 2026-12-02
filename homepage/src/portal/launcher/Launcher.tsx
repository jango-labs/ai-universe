import { useEffect, useId, useRef, useState } from "react";
import "@fontsource-variable/space-grotesk";
import "@fontsource/ibm-plex-mono/400.css";
import "./launcher.css";
import UniverseLogo from "../../components/UniverseLogo";
import AppMark, { type MarkKind } from "./AppMark";

// Presentation of the signed-in gateway. It takes data as props and holds no secrets, sessions or destinations of its own.
export type Avail = "available" | "unreachable" | "not-configured" | "unchecked";
export interface LauncherApp { id: string; title: string; blurb: string; mark: MarkKind; launchUrl?: string; appAuth: string }
export interface LauncherProps {
  apps: LauncherApp[]; status: Record<string, Avail>; checked: string; username: string;
  homeHref?: string; notice?: React.ReactNode; onSignOut: () => void; onAccount?: () => void; accountPanel?: React.ReactNode;
}

const CHROME: Partial<Record<MarkKind, string>> = { agents: "hub", aperture: "photovault", network: "second-brain", ascii: "prompt-library", globe: "geofusion" };

const AVAIL: Record<Avail, string> = { available: "Available", unreachable: "Not responding", "not-configured": "Not linked", unchecked: "Not checked" };

const PLAY_MS = 1700;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Plays an icon sequence once per interaction. Hover and keyboard focus trigger it; on touch it plays once when the entry first scrolls into view.
 *  It stops when the entry leaves the screen or the page is hidden. It never touches the launch link, so launching is never delayed or intercepted. */
function useIconMotion(index: number) {
  const ref = useRef<HTMLLIElement>(null);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<number>(0);
  const seen = useRef(false);
  const visible = useRef(true);
  const play = () => {
    if (reduced() || !visible.current || document.hidden || timer.current) return;
    setPlaying(true);
    timer.current = window.setTimeout(() => { timer.current = 0; setPlaying(false); }, PLAY_MS);
  };
  const stop = () => { window.clearTimeout(timer.current); timer.current = 0; setPlaying(false); };
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const touch = typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1]; // the latest record; an observer can deliver several at once
      visible.current = e.isIntersecting;
      if (!e.isIntersecting) stop();
      else if (touch && !seen.current && e.intersectionRatio >= 0.6) { seen.current = true; window.setTimeout(play, index * 170); }
    }, { threshold: [0, 0.6] });
    io.observe(el);
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", hide); window.clearTimeout(timer.current); };
  }, []);
  return {
    ref, playing,
    handlers: {
      onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === "mouse") play(); },
      onFocus: (e: React.FocusEvent) => { if ((e.target as HTMLElement).matches(":focus-visible")) play(); },
    },
  };
}

function AppEntry({ app, state, index }: { app: LauncherApp; state: Avail; index: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const motion = useIconMotion(index);
  const ready = !!app.launchUrl && state !== "not-configured";
  return (
    <li ref={motion.ref} className={`entry e${index + 1}${motion.playing ? " play" : ""}`} {...motion.handlers}>
      <div className="entry-art" aria-hidden="true">{CHROME[app.mark]
        ? <img className="entry-chrome" src={`/art/${CHROME[app.mark]}.jpg`} alt="" loading="lazy" />
        : <AppMark kind={app.mark} />}</div>
      <div className="entry-body">
        <div className="entry-head">
          <h2>{app.title}</h2>
          <span className={`avail ${state}`}>{AVAIL[state]}{state === "unreachable" ? " on this Mac" : ""}</span>
        </div>
        <p className="blurb">{app.blurb}</p>
        <div className="entry-actions">
          {ready
            ? <a className="launch" href={app.launchUrl} target="_blank" rel="noopener noreferrer">Open {app.title}<span aria-hidden="true" className="arrow">↗</span><span className="sr"> (opens in a new tab)</span></a>
            : <span className="launch off" aria-disabled="true">Not available from here<span className="sr">: {app.title}</span></span>}
          <button type="button" className="details-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            Access details<span aria-hidden="true" className="chev">{open ? "−" : "+"}</span><span className="sr"> for {app.title}</span>
          </button>
        </div>
        <div id={id} role="region" aria-label={`Access details for ${app.title}`} className="details" hidden={!open}>{app.appAuth}</div>
      </div>
    </li>
  );
}

export default function Launcher({ apps, status, checked, username, homeHref = "/", onSignOut, accountPanel, notice }: LauncherProps) {
  const [acct, setAcct] = useState(false);
  const acctId = useId();
  return (
    <div className="lx">
      <a className="lx-skip" href="#apps">Skip to your apps</a>
      <div className="lx-sky" aria-hidden="true" />
      <header className="lx-nav">
        <a className="lx-brand" href={homeHref} aria-label="The AI Universe home">
          <UniverseLogo />
          <span>The AI Universe</span>
        </a>
        <nav aria-label="Gateway">
          <a href={homeHref}>Home</a>
          <button type="button" aria-expanded={acct} aria-controls={acctId} onClick={() => setAcct(!acct)}>Account</button>
          <button type="button" onClick={onSignOut}>Sign out</button>
        </nav>
      </header>
      <div id={acctId} className="lx-account" hidden={!acct}>
        <p>Signed in as <strong>{username}</strong>.</p>
        {acct && accountPanel}
      </div>
      <main id="main" tabIndex={-1}>
        <section className="lx-intro">
          <h1>Your AI Universe</h1>
          <p>Welcome back. Everything of yours, in one quiet place.</p>
        </section>
        {notice}
        <ul id="apps" className="lx-grid" aria-label="Your applications">
          {apps.map((a, i) => <AppEntry key={a.id} app={a} state={status[a.id] ?? "unchecked"} index={i} />)}
        </ul>
      </main>
      <footer className="lx-foot">
        <span>{checked ? `Availability checked ${checked} from the Mac mini.` : "Availability not checked yet."}</span>
        <span>Each app asks for its own sign-in.</span>
      </footer>
    </div>
  );
}
