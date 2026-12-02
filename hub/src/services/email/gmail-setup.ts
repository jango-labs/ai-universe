import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { SecretStore } from '../../core/secrets.ts';
import { GMAIL_CLIENT_ID, GMAIL_REFRESH_TOKEN, buildAuthUrl, exchangeCode, pkcePair } from './gmail.ts';

export interface GmailSetupOptions {
  secrets: SecretStore;
  fetchImpl?: typeof fetch;
  /** Opens the sign-in page in the owner's browser. Tests pass a function that does nothing. */
  openUrl: (url: string) => void;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * The one-time Gmail sign-in. The owner approves read-only access in their own browser; Google sends the browser back to
 * a temporary page on THIS Mac (127.0.0.1) with a one-time code; the Hub trades it for a token and stores it in the Keychain.
 */
export async function gmailSetup(o: GmailSetupOptions): Promise<{ address: string | null }> {
  const clientId = o.secrets.get(GMAIL_CLIENT_ID);
  if (!clientId) throw new Error('Store your Google client id and secret first: hub secrets set gmail-client-id  and  hub secrets set gmail-client-secret');
  const f = o.fetchImpl ?? fetch;
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(16).toString('hex');
  const server = http.createServer();
  await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()); });
  const port = (server.address() as AddressInfo).port;
  const redirect = `http://127.0.0.1:${port}/callback`;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for Google (5 minutes). Run the setup again.')), o.timeoutMs ?? 300_000);
      server.on('request', (req, res) => {
        const u = new URL(req.url ?? '/', redirect);
        if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
        const done = (code: number, msg: string): void => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }).end(msg); };
        if (u.searchParams.get('state') !== state) { done(400, 'This sign-in did not start from your Hub. Close this tab.'); return; }
        if (u.searchParams.get('error')) { done(200, 'Access was not granted. You can close this tab.'); clearTimeout(timer); reject(new Error(`Google sign-in was cancelled or refused (${u.searchParams.get('error')}).`)); return; }
        const c = u.searchParams.get('code');
        if (!c) { done(400, 'Missing code.'); return; }
        done(200, 'Done. You can close this tab and return to the Terminal.');
        clearTimeout(timer);
        resolve(c);
      });
      o.log?.('Opening Google in your browser. Approve "View your email messages and settings" only.');
      o.openUrl(buildAuthUrl(clientId, redirect, state, challenge));
    });
    const t = await exchangeCode(o.secrets, redirect, code, verifier, f);
    o.secrets.set(GMAIL_REFRESH_TOKEN, t.refreshToken);
    let address: string | null = null;
    try {
      const r = await f('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { authorization: `Bearer ${t.accessToken}` } });
      if (r.ok) address = ((await r.json()) as { emailAddress?: string }).emailAddress ?? null;
    } catch { /* the address is only for display */ }
    return { address };
  } finally {
    server.close();
  }
}
