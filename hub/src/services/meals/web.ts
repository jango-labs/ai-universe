import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

/**
 * Fetching a recipe page. The owner (or the assistant, after the owner approves) hands over a link and the Hub reads that one page, so this is
 * deliberately strict: only public web addresses (never this Mac, the home network or the tailnet), only the normal web ports, no
 * passwords in the address, a short time limit, a size limit, and every redirect checked again. The page is read, never run.
 */
export interface Page { url: string; status: number; contentType: string; text: string }
export type PageFetcher = (url: string) => Promise<Page>;
export class FetchError extends Error {}

const MAX_BYTES = 2_500_000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 12_000;

export function isPrivateAddress(ip: string): boolean {
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const rest = ip.slice(7);
    if (net.isIPv4(rest)) return isPrivateAddress(rest);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest); // the same thing written in hex, which is how a web address parser prints it
    if (hex) { const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16); return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    return true;
  }
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number) as [number, number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    const first = parseInt(x.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00) return true;
    if (x.startsWith('64:ff9b:') || x.startsWith('2001:db8') || x.startsWith('2002:')) return true; // translation and documentation ranges: no recipe site needs them
    return false;
  }
  return true; // not an address we understand
}

const BLOCKED_NAME = /(^|\.)(localhost|local|internal|lan|home|home\.arpa|localdomain|ts\.net|corp|intranet)$/i;

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Throws a plain-words FetchError unless the address is an ordinary public web page. Returns the address to connect to. */
export async function checkUrl(raw: string, resolve: Resolver = systemResolver): Promise<{ url: URL; address: string; family: number }> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new FetchError('That does not look like a web address. Paste the full link, starting with https://'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new FetchError('Only web links (https://) can be read.');
  if (url.username || url.password) throw new FetchError('Links with a username or password in them are not read.');
  if (url.port && !['80', '443'].includes(url.port)) throw new FetchError('Only normal web links can be read (not an unusual port).');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_NAME.test(host)) throw new FetchError('That address is on this Mac or your own network, so it is not read. Only public web pages can be fetched.');
  let addrs: { address: string; family: number }[];
  if (net.isIP(host)) addrs = [{ address: host, family: net.isIP(host) }];
  else { try { addrs = await resolve(host); } catch { throw new FetchError('That website could not be found. Check the link.'); } }
  if (!addrs.length) throw new FetchError('That website could not be found. Check the link.');
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new FetchError('That address is on this Mac or your own network, so it is not read. Only public web pages can be fetched.');
  return { url, address: addrs[0]!.address, family: addrs[0]!.family };
}

function once(url: URL, address: string, family: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: 'GET', timeout: TIMEOUT_MS,
      // connect to the address that was just checked, so a name that changes its answer in between cannot send us somewhere else
      lookup: ((_h: string, o: { all?: boolean } | undefined, cb: (e: Error | null, a: unknown, f?: number) => void) => (o && o.all ? cb(null, [{ address, family }]) : cb(null, address, family))) as never,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; PersonalAIHub-recipe-reader/1.0; reads one page the owner chose)', accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.8', 'accept-encoding': 'gzip, deflate, br' },
    }, (res) => {
      let stream: NodeJS.ReadableStream = res;
      const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new FetchError('That page is too large to read.')); return; } chunks.push(c); });
      stream.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      stream.on('error', (e) => reject(e));
    });
    req.on('timeout', () => req.destroy(new FetchError('That website took too long to answer.')));
    req.on('error', (e) => reject(e instanceof FetchError ? e : new FetchError('That website could not be reached.')));
    req.end();
  });
}

export interface FetchDeps { resolve?: Resolver; request?: typeof once }

/** `deps` lets tests stand in for the network. The address check always runs, on the first link and on every redirect. */
export async function fetchPage(rawUrl: string, deps: FetchDeps = {}): Promise<Page> {
  let target = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url, address, family } = await checkUrl(target, deps.resolve ?? systemResolver);
    const r = await (deps.request ?? once)(url, address, family);
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) { target = new URL(String(r.headers.location), url).toString(); continue; }
    if (r.status === 403 || r.status === 401 || r.status === 429) throw new FetchError('That website would not let the Hub read the page (it blocks automatic readers). Open the recipe yourself, copy the ingredients, and paste them in.');
    if (r.status === 404 || r.status === 410) throw new FetchError('That page was not found. Check the link.');
    if (r.status < 200 || r.status >= 300) throw new FetchError(`That website answered with an error (${r.status}).`);
    const type = String(r.headers['content-type'] ?? '').toLowerCase();
    if (!/text\/html|application\/xhtml|text\/plain/.test(type)) throw new FetchError('That link is not a web page the Hub can read.');
    return { url: url.toString(), status: r.status, contentType: type, text: r.body.toString('utf8') };
  }
  throw new FetchError('That link redirects too many times.');
}
