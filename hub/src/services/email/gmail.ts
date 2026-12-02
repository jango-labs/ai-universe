import crypto from 'node:crypto';
import type { SecretStore } from '../../core/secrets.ts';
import { parseAddresses, parseGmailPayload, type GmailPart } from './mime.ts';
import { MailAuthError, MailTransientError, type ListOptions, type MailAdapter, type MessageRef, type ParsedMessage, type SearchQuery } from './types.ts';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_CLIENT_ID = 'gmail-client-id';
export const GMAIL_CLIENT_SECRET = 'gmail-client-secret';
export const GMAIL_REFRESH_TOKEN = 'gmail-refresh-token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

export const REAUTH_HELP =
  'Google has expired or revoked the Hub\'s access to Gmail. If this keeps happening about once a week, your Google Cloud project\'s consent screen is still in "Testing" status: switch it to "In production" (Google Cloud console > APIs & Services > OAuth consent screen > Publish app). Then run: hub email setup gmail';

// ---------- one-time sign-in (the owner does this in a browser) ----------

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

export function buildAuthUrl(clientId: string, redirectUri: string, state: string, challenge: string): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GMAIL_SCOPE, state, code_challenge: challenge, code_challenge_method: 'S256',
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
  }).toString();
  return u.toString();
}

/** Trade the one-time code for tokens. Refuses (and revokes) anything broader than read-only Gmail. */
export async function exchangeCode(
  secrets: SecretStore, redirectUri: string, code: string, verifier: string, fetchImpl: typeof fetch = fetch,
): Promise<{ refreshToken: string; accessToken: string }> {
  const id = secrets.get(GMAIL_CLIENT_ID);
  const secret = secrets.get(GMAIL_CLIENT_SECRET);
  if (!id || !secret) throw new Error('Google client id/secret are not stored yet. Run: hub secrets set gmail-client-id  and  hub secrets set gmail-client-secret');
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri }),
  });
  const j = (await res.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; scope?: string; error?: string };
  if (!res.ok || !j.refresh_token) throw new Error(`Google did not give the Hub access (${j.error ?? `HTTP ${res.status}`}). Try again from the start.`);
  const scopes = (j.scope ?? '').split(/\s+/).filter(Boolean);
  if (scopes.length !== 1 || scopes[0] !== GMAIL_SCOPE) {
    await revokeToken(j.refresh_token, fetchImpl);
    throw new Error(`Google granted more than read-only Gmail access (${scopes.join(', ')}). The Hub refused it and revoked it. Authorize again and grant only "View your email messages and settings".`);
  }
  return { refreshToken: j.refresh_token, accessToken: j.access_token ?? '' };
}

export async function revokeToken(token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetchImpl(REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) });
    return r.ok;
  } catch {
    return false;
  }
}

// ---------- reading mail (read-only scope; nothing here can change a mailbox) ----------

export class GmailAdapter implements MailAdapter {
  readonly account = 'gmail' as const;
  private secrets: SecretStore;
  private fetchImpl: typeof fetch;
  private access: { token: string; expires: number } | null = null;
  private now: () => number;

  constructor(secrets: SecretStore, fetchImpl: typeof fetch = fetch, now: () => number = Date.now) {
    this.secrets = secrets;
    this.fetchImpl = fetchImpl;
    this.now = now;
  }

  configured(): boolean {
    return Boolean(this.secrets.get(GMAIL_CLIENT_ID) && this.secrets.get(GMAIL_CLIENT_SECRET) && this.secrets.get(GMAIL_REFRESH_TOKEN));
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.expires > this.now() + 60_000) return this.access.token;
    const refresh = this.secrets.get(GMAIL_REFRESH_TOKEN);
    const id = this.secrets.get(GMAIL_CLIENT_ID);
    const secret = this.secrets.get(GMAIL_CLIENT_SECRET);
    if (!refresh || !id || !secret) throw new MailAuthError('Gmail is not set up. Run: hub email setup gmail');
    let res: Response;
    try {
      res = await this.fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }) });
    } catch {
      throw new MailTransientError('Could not reach Google.');
    }
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (res.status === 400 || res.status === 401) throw new MailAuthError(REAUTH_HELP);
    if (!res.ok || !j.access_token) throw new MailTransientError(`Google token service returned HTTP ${res.status}.`);
    this.access = { token: j.access_token, expires: this.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  private async api<T>(path: string): Promise<T> {
    const token = await this.accessToken();
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
    } catch {
      throw new MailTransientError('Could not reach Gmail.');
    }
    if (res.status === 401) { this.access = null; throw new MailAuthError(REAUTH_HELP); }
    if (res.status === 403) throw new MailAuthError('Google refused access to Gmail (403). The Hub only has read-only access; check that the Gmail API is enabled for your Google Cloud project, then run: hub email setup gmail');
    if (res.status === 429 || res.status >= 500) throw new MailTransientError(`Gmail is busy (HTTP ${res.status}).`);
    if (!res.ok) throw new MailTransientError(`Gmail returned HTTP ${res.status}.`);
    return (await res.json()) as T;
  }

  private toRef(m: { id: string; snippet?: string; internalDate?: string; payload?: GmailPart }): MessageRef {
    const h = (n: string): string => m.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
    const from = parseAddresses(h('from'))[0];
    const date = m.internalDate ? new Date(Number(m.internalDate)).toISOString() : h('date') ? new Date(h('date')).toISOString() : new Date(0).toISOString();
    return {
      account: 'gmail', messageId: m.id, folder: 'INBOX', from: from?.address ?? '', fromName: from?.name ?? '', to: parseAddresses(h('to')).map((a) => a.address),
      subject: h('subject'), date, snippet: m.snippet ?? '', attachments: [], link: `https://mail.google.com/mail/u/0/#inbox/${m.id}`,
    };
  }

  private async metadata(id: string): Promise<MessageRef> {
    const m = await this.api<{ id: string; snippet?: string; internalDate?: string; payload?: GmailPart }>(`/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID`);
    return this.toRef(m);
  }

  async list(o: ListOptions): Promise<{ messages: MessageRef[]; nextCursor: string | null }> {
    const afterSec = o.sinceCursor ? Number(o.sinceCursor) : Math.floor((this.now() - o.lookbackDays * 86400_000) / 1000);
    const q = encodeURIComponent(`in:inbox after:${afterSec}`);
    const l = await this.api<{ messages?: { id: string }[] }>(`/messages?q=${q}&maxResults=${Math.min(o.max, 100)}`);
    const refs: MessageRef[] = [];
    for (const m of l.messages ?? []) refs.push(await this.metadata(m.id));
    refs.sort((a, b) => a.date.localeCompare(b.date));
    const newest = refs.at(-1);
    return { messages: refs, nextCursor: newest ? String(Math.floor(Date.parse(newest.date) / 1000)) : o.sinceCursor };
  }

  async fetchFull(ref: MessageRef): Promise<ParsedMessage> {
    const m = await this.api<{ payload: GmailPart }>(`/messages/${encodeURIComponent(ref.messageId)}?format=full`);
    return parseGmailPayload(m.payload);
  }

  async search(q: SearchQuery, max: number): Promise<MessageRef[]> {
    const parts: string[] = [];
    if (q.text) parts.push(q.text.replace(/[\r\n]/g, ' '));
    if (q.from) parts.push(`from:${q.from.replace(/\s/g, '')}`);
    if (q.sinceDays) parts.push(`newer_than:${Math.min(q.sinceDays, 365)}d`);
    const l = await this.api<{ messages?: { id: string }[] }>(`/messages?q=${encodeURIComponent(parts.join(' ') || 'in:inbox')}&maxResults=${Math.min(max, 25)}`);
    const refs: MessageRef[] = [];
    for (const m of l.messages ?? []) refs.push(await this.metadata(m.id));
    return refs;
  }
}
