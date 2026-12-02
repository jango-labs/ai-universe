import net from 'node:net';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import type { SecretStore } from '../../core/secrets.ts';
import { parseAddresses, parseRawMessage, decodeHeader } from './mime.ts';
import { MailAuthError, MailTransientError, type ListOptions, type MailAdapter, type MessageRef, type ParsedMessage, type SearchQuery } from './types.ts';

export const YAHOO_APP_PASSWORD = 'yahoo-app-password';
export const YAHOO_HOST = 'imap.mail.yahoo.com';
export const YAHOO_PORT = 993;

export const YAHOO_AUTH_HELP =
  'Yahoo rejected the sign-in. Yahoo needs a special "app password" (not your normal password): Yahoo Account Security > Generate app password, then run: hub secrets set yahoo-app-password';

export type Connect = (host: string, port: number) => Promise<Duplex>;

export const tlsConnect: Connect = (host, port) =>
  new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, servername: host }, () => resolve(s));
    s.once('error', reject);
    s.setTimeout(30_000, () => s.destroy(new Error('timeout')));
  });

/** For tests (a plain local socket instead of TLS). */
export const plainConnect: Connect = (host, port) =>
  new Promise((resolve, reject) => {
    const s = net.connect({ host, port }, () => resolve(s));
    s.once('error', reject);
  });

interface Response {
  /** The response line(s); each {n} literal is replaced by a marker \u0001<index>\u0001 */
  line: string;
  literals: string[];
}

/** A small IMAP client: only what read-only mail checking needs. */
class ImapConnection {
  private sock: Duplex;
  private buf = Buffer.alloc(0);
  private queue: Response[] = [];
  private waiters: ((r: Response | Error) => void)[] = [];
  private pendingLine = '';
  private pendingLits: string[] = [];
  private needBytes = 0;
  private closedErr: Error | null = null;
  private n = 0;

  constructor(sock: Duplex) {
    this.sock = sock;
    sock.on('data', (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    const fail = (e: Error): void => { this.closedErr = e; for (const w of this.waiters.splice(0)) w(e); };
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('connection closed')));
  }

  private pump(): void {
    for (;;) {
      if (this.needBytes > 0) {
        if (this.buf.length < this.needBytes) return;
        this.pendingLits.push(this.buf.subarray(0, this.needBytes).toString('utf8'));
        this.pendingLine += `\u0001${this.pendingLits.length - 1}\u0001`;
        this.buf = this.buf.subarray(this.needBytes);
        this.needBytes = 0;
      }
      const i = this.buf.indexOf('\r\n');
      if (i < 0) return;
      const line = this.buf.subarray(0, i).toString('utf8');
      this.buf = this.buf.subarray(i + 2);
      const lit = /\{(\d+)\}$/.exec(line);
      if (lit) {
        this.pendingLine += line.slice(0, lit.index);
        this.needBytes = Number(lit[1]);
        continue;
      }
      this.pendingLine += line;
      const r: Response = { line: this.pendingLine, literals: this.pendingLits };
      this.pendingLine = '';
      this.pendingLits = [];
      const w = this.waiters.shift();
      if (w) w(r); else this.queue.push(r);
    }
  }

  private next(): Promise<Response> {
    const q = this.queue.shift();
    if (q) return Promise.resolve(q);
    if (this.closedErr) return Promise.reject(this.closedErr);
    return new Promise((resolve, reject) => this.waiters.push((r) => (r instanceof Error ? reject(r) : resolve(r))));
  }

  async greeting(): Promise<void> {
    const g = await this.next();
    if (!/^\* (OK|PREAUTH)/i.test(g.line)) throw new Error('unexpected greeting');
  }

  async command(cmd: string): Promise<{ status: 'OK' | 'NO' | 'BAD'; text: string; untagged: Response[] }> {
    const tag = `A${String(++this.n).padStart(3, '0')}`;
    this.sock.write(`${tag} ${cmd}\r\n`);
    const untagged: Response[] = [];
    for (;;) {
      const r = await this.next();
      if (r.line.startsWith(`${tag} `)) {
        const m = /^\S+ (OK|NO|BAD)\s*(.*)$/i.exec(r.line);
        return { status: (m?.[1]?.toUpperCase() ?? 'BAD') as 'OK' | 'NO' | 'BAD', text: m?.[2] ?? '', untagged };
      }
      untagged.push(r);
    }
  }

  close(): void {
    try { this.sock.write(`A999 LOGOUT\r\n`); } catch { /* already closed */ }
    this.sock.end();
  }
}

const quote = (s: string): string => {
  if (/[\r\n\0]/.test(s)) throw new Error('Invalid character in IMAP argument.');
  return `"${s.replace(/[\\"]/g, '\\$&')}"`;
};
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const imapDate = (d: Date): string => `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
const lit = (r: Response, i: number): string => r.literals[i] ?? '';

/** Yahoo Mail over IMAP (read-only: EXAMINE and BODY.PEEK, so nothing is marked read or changed). */
export class YahooImapAdapter implements MailAdapter {
  readonly account = 'yahoo' as const;
  private secrets: SecretStore;
  private address: () => string | null;
  private connect: Connect;
  private host: string;
  private port: number;

  constructor(secrets: SecretStore, address: () => string | null, opts: { connect?: Connect; host?: string; port?: number } = {}) {
    this.secrets = secrets;
    this.address = address;
    this.connect = opts.connect ?? tlsConnect;
    this.host = opts.host ?? YAHOO_HOST;
    this.port = opts.port ?? YAHOO_PORT;
  }

  configured(): boolean {
    return Boolean(this.address() && this.secrets.get(YAHOO_APP_PASSWORD));
  }

  private async session<T>(fn: (c: ImapConnection) => Promise<T>): Promise<T> {
    const addr = this.address();
    const pw = this.secrets.get(YAHOO_APP_PASSWORD);
    if (!addr || !pw) throw new MailAuthError('Yahoo is not set up. Run: hub email setup yahoo <your yahoo address>');
    let c: ImapConnection;
    try {
      c = new ImapConnection(await this.connect(this.host, this.port));
      await c.greeting();
    } catch {
      throw new MailTransientError('Could not reach Yahoo Mail.');
    }
    try {
      const login = await c.command(`LOGIN ${quote(addr)} ${quote(pw)}`);
      if (login.status !== 'OK') throw new MailAuthError(YAHOO_AUTH_HELP);
      return await fn(c);
    } catch (e) {
      if (e instanceof MailAuthError || e instanceof MailTransientError) throw e;
      throw new MailTransientError('Yahoo Mail did not answer properly.');
    } finally {
      c.close();
    }
  }

  private async examine(c: ImapConnection, folder: string): Promise<string> {
    const r = await c.command(`EXAMINE ${quote(folder)}`);
    if (r.status !== 'OK') throw new MailTransientError(`Could not open the folder "${folder}".`);
    const v = r.untagged.map((u) => /UIDVALIDITY (\d+)/i.exec(u.line)?.[1]).find(Boolean);
    return v ?? '0';
  }

  private headerRef(folder: string, validity: string, r: Response): MessageRef | null {
    const uid = /UID (\d+)/.exec(r.line)?.[1];
    if (!uid) return null;
    const head = lit(r, 0);
    const get = (n: string): string => new RegExp(`^${n}:\\s*(.*(?:\\r?\\n[ \\t].*)*)`, 'im').exec(head)?.[1]?.replace(/\r?\n[ \t]+/g, ' ').trim() ?? '';
    const internal = /INTERNALDATE "([^"]+)"/.exec(r.line)?.[1];
    const dateHdr = get('Date');
    const when = internal ? new Date(internal.replace(/^(\d+)-(\w+)-(\d+)/, '$1 $2 $3')) : dateHdr ? new Date(dateHdr) : new Date(0);
    const from = parseAddresses(get('From'))[0];
    return {
      account: 'yahoo', messageId: `${folder}:${validity}:${uid}`, folder, from: from?.address ?? '', fromName: from?.name ?? '', to: parseAddresses(get('To')).map((a) => a.address),
      subject: decodeHeader(get('Subject')), date: Number.isNaN(when.getTime()) ? new Date(0).toISOString() : when.toISOString(), snippet: '', attachments: [],
    };
  }

  private async fetchHeaders(c: ImapConnection, folder: string, validity: string, uids: number[]): Promise<MessageRef[]> {
    if (!uids.length) return [];
    const r = await c.command(`UID FETCH ${uids.join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)])`);
    if (r.status !== 'OK') throw new MailTransientError('Yahoo would not return message headers.');
    return r.untagged.filter((u) => /FETCH/i.test(u.line)).map((u) => this.headerRef(folder, validity, u)).filter((x): x is MessageRef => x !== null);
  }

  async list(o: ListOptions): Promise<{ messages: MessageRef[]; nextCursor: string | null }> {
    const cursors: Record<string, string> = o.sinceCursor ? (JSON.parse(o.sinceCursor) as Record<string, string>) : {};
    return this.session(async (c) => {
      const out: MessageRef[] = [];
      const next: Record<string, string> = { ...cursors };
      for (const folder of o.folders) {
        const validity = await this.examine(c, folder);
        const [cv, cl] = (cursors[folder] ?? '').split(':');
        const sameBox = cv === validity && cl !== undefined;
        const crit = sameBox ? `UID ${Number(cl) + 1}:*` : `SINCE ${imapDate(new Date(Date.now() - o.lookbackDays * 86400_000))}`;
        const s = await c.command(`UID SEARCH ${crit}`);
        if (s.status !== 'OK') throw new MailTransientError('Yahoo search failed.');
        const all = (s.untagged.map((u) => /^\* SEARCH\s*(.*)$/i.exec(u.line)?.[1] ?? '').join(' ').split(/\s+/).filter(Boolean).map(Number))
          .filter((u) => !sameBox || u > Number(cl))
          .sort((a, b) => a - b)
          .slice(-o.max);
        out.push(...(await this.fetchHeaders(c, folder, validity, all)));
        next[folder] = `${validity}:${all.length ? all[all.length - 1] : sameBox ? cl : '0'}`;
      }
      return { messages: out.sort((a, b) => a.date.localeCompare(b.date)), nextCursor: JSON.stringify(next) };
    });
  }

  async fetchFull(ref: MessageRef): Promise<ParsedMessage> {
    const idm = /^(.*):(\d+):(\d+)$/.exec(ref.messageId);
    if (!idm) throw new MailTransientError('Bad message id.');
    const folder = idm[1]!;
    const uid = idm[3]!;
    return this.session(async (c) => {
      await this.examine(c, folder);
      const r = await c.command(`UID FETCH ${Number(uid)} (BODY.PEEK[])`);
      const raw = r.untagged.find((u) => /FETCH/i.test(u.line));
      if (r.status !== 'OK' || !raw) throw new MailTransientError('That message could not be fetched.');
      return parseRawMessage(lit(raw, 0));
    });
  }

  async search(q: SearchQuery, max: number): Promise<MessageRef[]> {
    return this.session(async (c) => {
      const validity = await this.examine(c, 'INBOX');
      const parts: string[] = [];
      if (q.from) parts.push(`FROM ${quote(q.from)}`);
      if (q.text) parts.push(`TEXT ${quote(q.text)}`);
      if (q.sinceDays) parts.push(`SINCE ${imapDate(new Date(Date.now() - q.sinceDays * 86400_000))}`);
      const s = await c.command(`UID SEARCH ${parts.join(' ') || 'ALL'}`);
      if (s.status !== 'OK') throw new MailTransientError('Yahoo search failed.');
      const uids = (s.untagged.map((u) => /^\* SEARCH\s*(.*)$/i.exec(u.line)?.[1] ?? '').join(' ').split(/\s+/).filter(Boolean).map(Number)).sort((a, b) => b - a).slice(0, Math.min(max, 25));
      return this.fetchHeaders(c, 'INBOX', validity, uids);
    });
  }
}
