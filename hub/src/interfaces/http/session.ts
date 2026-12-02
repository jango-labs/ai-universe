import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { App } from '../../app.ts';
import { createDevice } from './server.ts';

export const COOKIE = 'hub_session';

export interface PairingOptions {
  /** How the code reaches you. Default: a Mac notification and a file in the Hub folder. Tests pass a function that records it. */
  show?: (code: string, app: App) => void;
}

/** Show the one-time code ON THE MAC, so only someone at the Mac (or with access to your Mac account) can sign in a new browser. */
export function showCodeOnMac(code: string, app: App): void {
  try {
    fs.writeFileSync(path.join(app.config.dataDir, 'SIGN-IN-CODE.txt'), `Your Personal AI Hub sign-in code: ${code}\nIt works once and expires in 5 minutes.\n`, { mode: 0o600 });
  } catch { /* the notification is the main route */ }
  if (process.platform === 'darwin') {
    const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"\nend run';
    execFile('osascript', ['-e', script, 'Personal AI Hub sign-in code', code], () => {});
    execFile('osascript', ['-e', 'on run argv\ndisplay dialog (item 1 of argv) with title "Personal AI Hub" buttons {"OK"} default button "OK" giving up after 120\nend run', `Your sign-in code is ${code}\n\nType it into the Hub page in your browser. It works once and expires in 5 minutes.`], () => {});
  }
}

/** Pairing a browser/phone with the Hub. No passwords: a 6-digit code appears on the Mac and is typed into the browser. */
export class Pairing {
  private app: App;
  private show: (code: string, app: App) => void;
  private current: { hash: string; expires: number; attempts: number } | null = null;
  private lastStart = 0;
  constructor(app: App, opts: PairingOptions = {}) {
    this.app = app;
    this.show = opts.show ?? showCodeOnMac;
  }

  start(): { ok: true; expiresInSeconds: number } | { ok: false; error: string } {
    const now = this.app.clock.now().getTime();
    if (now - this.lastStart < 20_000) return { ok: false, error: 'A code was just shown. Look at your Mac screen, or wait a few seconds and try again.' };
    this.lastStart = now;
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    this.current = { hash: crypto.createHash('sha256').update(code).digest('hex'), expires: now + 5 * 60_000, attempts: 0 };
    this.show(code, this.app);
    this.app.audit.write({ agent: 'hub', triggerKind: 'user', tool: 'sign_in_code_shown', permissionLevel: 'READ', confirmationRequired: false, actionPerformed: 'a sign-in code was shown on the Mac', result: 'success' });
    return { ok: true, expiresInSeconds: 300 };
  }

  finish(code: string, deviceName: string): { ok: true; token: string; deviceId: string } | { ok: false; error: string } {
    const c = this.current;
    const now = this.app.clock.now().getTime();
    if (!c || c.expires < now) return { ok: false, error: 'That code has expired. Ask for a new one.' };
    c.attempts++;
    if (c.attempts > 5) { this.current = null; return { ok: false, error: 'Too many wrong tries. Ask for a new code.' }; }
    const given = crypto.createHash('sha256').update(String(code).replace(/\D/g, '')).digest();
    const want = Buffer.from(c.hash, 'hex');
    if (!crypto.timingSafeEqual(given, want)) return { ok: false, error: 'That code is not right.' };
    this.current = null;
    try { fs.rmSync(path.join(this.app.config.dataDir, 'SIGN-IN-CODE.txt'), { force: true }); } catch { /* fine */ }
    const clean = deviceName.replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 30) || 'Browser';
    const stamp = new Date(now).toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
    const d = createDevice(this.app, `${clean} ${stamp}`.slice(0, 40), true);
    this.app.audit.write({ agent: 'hub', triggerKind: 'user', tool: 'device_signed_in', permissionLevel: 'READ', confirmationRequired: false, actionPerformed: `a browser signed in as "${clean}"`, result: 'success', actorDevice: d.id });
    return { ok: true, token: d.token, deviceId: d.id };
  }
}
