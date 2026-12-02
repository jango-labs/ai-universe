import { execFile } from 'node:child_process';
import type { SecretStore } from '../secrets.ts';
import type { DeliveryAdapter, DeliveryResult, OutMessage } from './types.ts';

export const PUSHOVER_TOKEN_SECRET = 'pushover-token';
export const PUSHOVER_USER_SECRET = 'pushover-user';
const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json';

/**
 * Pushover. Critical uses Pushover's emergency priority (breaks through Do Not Disturb and repeats until you acknowledge,
 * with a limit so it repeats about once). Keys come from the Keychain and are never logged.
 */
export class PushoverAdapter implements DeliveryAdapter {
  readonly name = 'pushover';
  readonly channel = 'push' as const;
  private secrets: SecretStore;
  private enabled: boolean;
  private fetchImpl: typeof fetch;
  constructor(secrets: SecretStore, enabled: boolean, fetchImpl: typeof fetch = fetch) {
    this.secrets = secrets;
    this.enabled = enabled;
    this.fetchImpl = fetchImpl;
  }
  configured(): boolean {
    return this.enabled && Boolean(this.secrets.get(PUSHOVER_TOKEN_SECRET)) && Boolean(this.secrets.get(PUSHOVER_USER_SECRET));
  }
  async send(m: OutMessage): Promise<DeliveryResult> {
    const token = this.secrets.get(PUSHOVER_TOKEN_SECRET);
    const user = this.secrets.get(PUSHOVER_USER_SECRET);
    if (!this.enabled || !token || !user) return { ok: false, error: 'Pushover is not set up (keys missing).' };
    const form = new URLSearchParams({ token, user, title: m.title.slice(0, 250), message: m.body.slice(0, 1024) });
    // Pushover priorities: -1 quiet, 0 normal, 2 emergency (needs retry/expire).
    if (m.level === 'critical') { form.set('priority', '2'); form.set('retry', '600'); form.set('expire', '660'); }
    else if (m.level === 'important') form.set('priority', '0');
    else form.set('priority', '-1');
    try {
      const res = await this.fetchImpl(PUSHOVER_URL, { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15_000) });
      if (res.ok) return { ok: true };
      if (res.status === 429 || res.status >= 500) return { ok: false, retryable: true, error: `Pushover is busy or limiting messages (HTTP ${res.status}).` };
      if (res.status === 400) return { ok: false, error: 'Pushover rejected the keys or message. Check the token and user key (hub secrets set pushover-token / pushover-user).' };
      return { ok: false, error: `Pushover returned HTTP ${res.status}.` };
    } catch {
      return { ok: false, retryable: true, error: 'Could not reach Pushover (no network?).' };
    }
  }
}

/** Notification Center on this Mac via the built-in `osascript` (arguments are passed separately, never joined into a script string). */
export class MacNotifier implements DeliveryAdapter {
  readonly name = 'mac';
  readonly channel = 'mac' as const;
  private enabled: boolean;
  constructor(enabled: boolean) {
    this.enabled = enabled;
  }
  configured(): boolean {
    return this.enabled && process.platform === 'darwin';
  }
  send(m: OutMessage): Promise<DeliveryResult> {
    if (!this.configured()) return Promise.resolve({ ok: false, error: 'Mac notifications are off.' });
    const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) sound name (item 3 of argv)\nend run';
    const sound = m.level === 'critical' ? 'Sosumi' : m.level === 'important' ? 'Glass' : 'Pop';
    return new Promise((resolve) => {
      execFile('osascript', ['-e', script, m.title.slice(0, 120), m.body.slice(0, 400), sound], { timeout: 10_000 }, (err) => resolve(err ? { ok: false, error: 'macOS refused the notification.' } : { ok: true }));
    });
  }
}

/** Records what would be sent. For tests, and for `hub notify test --dry`. */
export class MemoryNotifier implements DeliveryAdapter {
  readonly name: string;
  readonly channel: 'push' | 'mac';
  constructor(channel: 'push' | 'mac' = 'push') {
    this.channel = channel;
    this.name = `memory-${channel}`;
  }
  sent: OutMessage[] = [];
  fail: DeliveryResult | null = null;
  on = true;
  configured(): boolean {
    return this.on;
  }
  async send(m: OutMessage): Promise<DeliveryResult> {
    if (this.fail) return this.fail;
    this.sent.push(m);
    return { ok: true };
  }
}
