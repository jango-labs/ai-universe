import { useCallback, useEffect, useState } from "react";
import UniverseLogo from "../components/UniverseLogo";
import ChromeHero from "../components/ChromeHero";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import Launcher, { type Avail, type LauncherApp } from "./launcher/Launcher";
import type { MarkKind } from "./launcher/AppMark";

// This bundle is public-safe: it contains no destinations. Everything private arrives from /api/private/* after a server-side session check.
interface AppView { id: string; title: string; description: string; category: string; status: string; appAuth: string; launchUrl?: string; favorite: boolean }
interface Session { authenticated: boolean; username?: string; csrf?: string }
interface Account { username: string; hasPassword: boolean; credentials: { id: string; label: string; createdAt: string }[] }

// Presentation only: a short line and artwork per known app. Unknown apps fall back to their description and a generic mark.
const LOOK: Record<string, { blurb: string; mark: MarkKind }> = {
  "personal-ai-hub": { blurb: "Eleven agents for the day.", mark: "agents" },
  "ai-photovault": { blurb: "Your photography library.", mark: "aperture" },
  "second-brain": { blurb: "Notes that connect.", mark: "network" },
  "prompt-library": { blurb: "Every good prompt, findable.", mark: "ascii" },
  "govcon-intelligence": { blurb: "Federal contracting, read closely.", mark: "intel" },
  geofusion: { blurb: "Many signals, one map.", mark: "globe" },
};

async function api<T>(path: string, init?: RequestInit & { csrf?: string }): Promise<{ ok: boolean; status: number; body: T }> {
  const headers: Record<string, string> = init?.body ? { "content-type": "application/json" } : {};
  if (init?.csrf) headers["x-csrf-token"] = init.csrf;
  const r = await fetch(path, { credentials: "same-origin", ...init, headers });
  return { ok: r.ok, status: r.status, body: (await r.json().catch(() => ({}))) as T };
}

/** Account: who is signed in and passkey management (list, add, remove). Uses the same endpoints and CSRF rules as before. */
function AccountPanel({ csrf }: { csrf: string }) {
  const [acct, setAcct] = useState<Account | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [label, setLabel] = useState("");
  const [confirm, setConfirm] = useState("");
  const load = useCallback(async () => { const r = await api<Account>("/api/private/account"); if (r.ok) setAcct(r.body); }, []);
  useEffect(() => { void load(); }, [load]);

  async function add() {
    setMsg(null);
    try {
      const o = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/webauthn/register/options", { method: "POST", body: "{}", csrf });
      if (!o.ok) throw new Error("options");
      const response = await startRegistration({ optionsJSON: o.body });
      const r = await api<{ error?: string }>("/api/webauthn/register/verify", { method: "POST", body: JSON.stringify({ response, label }), csrf });
      if (!r.ok) throw new Error("verify");
      setLabel(""); setMsg({ t: "Passkey added." }); await load();
    } catch { setMsg({ t: "The passkey was not added (cancelled or not available here).", err: true }); }
  }
  async function remove(id: string) {
    setMsg(null); setConfirm("");
    const r = await api<{ error?: string }>(`/api/private/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", csrf });
    if (r.ok) { setMsg({ t: "Passkey removed." }); await load(); } else setMsg({ t: r.body.error ?? "Could not remove that passkey.", err: true });
  }
  if (!acct) return <p role="status">Loading…</p>;
  return (
    <div className="acct">
      <p className="meta">{acct.hasPassword ? "Password sign-in is on." : "No password is set."}</p>
      {acct.credentials.length === 0 ? <p>No passkeys yet.</p> : (
        <ul aria-label="Your passkeys">
          {acct.credentials.map((c) => (
            <li key={c.id}>
              <span>{c.label} <span className="meta">added {new Date(c.createdAt).toLocaleDateString()}</span></span>
              {confirm === c.id
                ? <button type="button" className="acct-btn danger" onClick={() => remove(c.id)}>Confirm remove<span className="sr"> {c.label}</span></button>
                : <button type="button" className="acct-btn" onClick={() => setConfirm(c.id)}>Remove<span className="sr"> passkey {c.label}</span></button>}
            </li>
          ))}
        </ul>
      )}
      <label>Name for a new passkey (optional)<input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} /></label>
      <button type="button" className="acct-btn" onClick={add}>Add a passkey</button>
      {msg && <p className={`msg ${msg.err ? "err" : "ok"}`} role={msg.err ? "alert" : "status"}>{msg.t}</p>}
    </div>
  );
}

export default function Portal() {
  const [session, setSession] = useState<Session | null>(null);
  const [apps, setApps] = useState<AppView[]>([]);
  const [status, setStatus] = useState<Record<string, Avail>>({});
  const [checked, setChecked] = useState("");
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");

  const load = useCallback(async () => {
    const [a, s] = await Promise.all([api<{ apps: AppView[] }>("/api/private/apps"), api<{ checkedAt: string; status: Record<string, Avail> }>("/api/private/status")]);
    if (a.ok) { setApps(a.body.apps); setLoadErr(""); }
    else setLoadErr(a.status === 401
      ? "You signed in, but this browser did not keep the session. The gateway only sets secure cookies, which browsers such as Safari refuse on plain http addresses. Open the gateway over its https address instead."
      : "Your apps could not be loaded. Try reloading the page.");
    if (s.ok) { setStatus(s.body.status); setChecked(new Date(s.body.checkedAt).toLocaleTimeString()); }
  }, []);

  useEffect(() => { api<Session>("/api/session").then((r) => { setSession(r.body); if (r.body.authenticated) void load(); }); }, [load]);

  async function signIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr("");
    const f = new FormData(e.currentTarget);
    const r = await api<Session & { error?: string }>("/api/login", { method: "POST", body: JSON.stringify({ username: f.get("username"), password: f.get("password") }) });
    if (r.ok) { setSession(r.body); await load(); } else setErr(r.status === 429 ? "Too many attempts. Try again later." : "Those details did not work.");
  }
  async function passkey() {
    setErr("");
    try {
      const o = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/webauthn/login/options", { method: "POST", body: "{}" });
      const response = await startAuthentication({ optionsJSON: o.body });
      const r = await api<Session>("/api/webauthn/login/verify", { method: "POST", body: JSON.stringify({ response }) });
      if (r.ok) { setSession(r.body); await load(); } else setErr("That passkey was not accepted.");
    } catch { setErr("Passkey sign-in was cancelled or is not available here."); }
  }
  async function signOut() {
    await api("/api/logout", { method: "POST", body: "{}", csrf: session?.csrf });
    setSession({ authenticated: false }); setApps([]);
  }

  if (session?.authenticated) {
    const list: LauncherApp[] = apps.map((a) => ({ id: a.id, title: a.title, blurb: LOOK[a.id]?.blurb ?? a.description, mark: LOOK[a.id]?.mark ?? "network", launchUrl: a.launchUrl, appAuth: a.appAuth }));
    return <Launcher apps={list} status={status} checked={checked} username={session.username ?? ""} onSignOut={signOut} notice={loadErr ? <p role="alert" className="lx-notice">{loadErr}</p> : undefined} accountPanel={<AccountPanel csrf={session.csrf ?? ""} />} />;
  }
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="wrap">
        <header className="top"><div><h1 className="gateway-brand"><UniverseLogo />AI Universe gateway</h1><p className="sub">Private launcher for your applications.</p></div><a className="btn" href="/">AI Universe home</a></header>
        <main id="main" className="gateway-main" tabIndex={-1}>
          <div className="gateway-art" aria-hidden="true"><ChromeHero still /></div>
          <section className="gateway-intro"><p className="gateway-kicker">YOUR PRIVATE UNIVERSE</p><h2>Everything connected.<br /><span>One way in.</span></h2><p>Your tools, knowledge and ideas.<br />Ready when you are.</p></section>
          {session === null && <p role="status">Checking your session…</p>}
          {session && !session.authenticated && (
            <form className="login" onSubmit={signIn} aria-labelledby="login-h">
              <h2 id="login-h" style={{ margin: 0, color: "var(--aiu-text)", fontWeight: 500 }}>Sign in</h2>
              <label>Username<input name="username" autoComplete="username" required /></label>
              <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
              {err && <p className="err" role="alert">{err}</p>}
              <button className="btn primary" type="submit">Sign in</button>
              <button className="btn" type="button" onClick={passkey}>Use a passkey</button>
            </form>
          )}
        </main>
      </div>
    </>
  );
}
