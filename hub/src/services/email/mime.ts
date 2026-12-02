import type { ParsedMessage } from './types.ts';

const WORD = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;

function decodeCharset(buf: Buffer, charset: string): string {
  const cs = charset.toLowerCase().replace(/^"|"$/g, '');
  const map: Record<string, string> = { 'us-ascii': 'utf-8', ascii: 'utf-8', 'iso-8859-1': 'windows-1252', latin1: 'windows-1252' };
  try {
    return new TextDecoder(map[cs] ?? cs, { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

export function decodeQuotedPrintable(s: string): Buffer {
  const joined = s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < joined.length; i++) {
    const c = joined[i]!;
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      out.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(...Buffer.from(c, 'utf8'));
  }
  return Buffer.from(out);
}

/** RFC 2047 "encoded words" in headers: =?UTF-8?B?...?= */
export function decodeHeader(v: string): string {
  return v
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(WORD, (_m, cs: string, enc: string, data: string) => {
      const buf = enc.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : decodeQuotedPrintable(data.replace(/_/g, ' '));
      return decodeCharset(buf, cs);
    });
}

export function parseAddresses(v: string): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const part of splitAddressList(decodeHeader(v))) {
    const m = /^(.*?)<([^<>@\s]+@[^<>\s]+)>\s*$/.exec(part.trim());
    if (m) out.push({ name: m[1]!.trim().replace(/^"|"$/g, ''), address: m[2]!.toLowerCase() });
    else {
      const a = /([^\s<>"]+@[^\s<>"]+)/.exec(part);
      if (a) out.push({ name: '', address: a[1]!.toLowerCase() });
    }
  }
  return out;
}

function splitAddressList(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  let angle = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (!q && ch === '<') angle = true;
    if (!q && ch === '>') angle = false;
    if (ch === ',' && !q && !angle) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

interface Headers {
  [k: string]: string;
}

function splitHeaders(raw: string): { headers: Headers; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  const head = m ? raw.slice(0, m.index) : raw;
  const body = m ? raw.slice(m.index + m[0].length) : '';
  const headers: Headers = {};
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) {
      const k = line.slice(0, i).trim().toLowerCase();
      if (!(k in headers)) headers[k] = line.slice(i + 1).trim();
    }
  }
  return { headers, body };
}

function param(v: string | undefined, name: string): string | null {
  if (!v) return null;
  const m = new RegExp(`${name}\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(v);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function decodeBody(body: string, enc: string | undefined, charset: string): string {
  const e = (enc ?? '7bit').toLowerCase();
  if (e === 'base64') return decodeCharset(Buffer.from(body.replace(/\s+/g, ''), 'base64'), charset);
  if (e === 'quoted-printable') return decodeCharset(decodeQuotedPrintable(body), charset);
  return body;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' };
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENT[n.toLowerCase()] ?? m);
}

const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|pt|em)?\s*(?:;|"|$)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|"|$)|color\s*:\s*(?:#fff(?:fff)?|white)\b|max-height\s*:\s*0|height\s*:\s*0(?:px)?\s*;[^"]*overflow\s*:\s*hidden/i;

/** HTML -> visible text, plus any text that the HTML hides from a human reader. */
export function htmlToText(html: string): { text: string; hidden: string[] } {
  const hidden: string[] = [];
  let h = html.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  // pull out elements with hiding styles (non-nested, good enough to catch the usual tricks)
  h = h.replace(/<([a-z0-9]+)\b[^>]*?(?:style\s*=\s*"[^"]*"|style\s*=\s*'[^']*'|\bhidden\b)[^>]*>([\s\S]*?)<\/\1>/gi, (full, _tag: string, inner: string) => {
    const open = full.slice(0, full.indexOf('>') + 1);
    if (HIDDEN_STYLE.test(open) || /\shidden(\s|>|=)/i.test(open)) {
      const t = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (t) hidden.push(t.slice(0, 500));
      return ' ';
    }
    return full;
  });
  h = h.replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(h).replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, hidden };
}

interface Part {
  type: string;
  text: string | null;
  html: string | null;
  attachments: ParsedMessage['attachments'];
}

function walk(raw: string, inheritedType = 'text/plain'): Part {
  const { headers, body } = splitHeaders(raw);
  const ct = (headers['content-type'] ?? inheritedType).toLowerCase();
  const type = ct.split(';')[0]!.trim();
  const disp = headers['content-disposition'] ?? '';
  const filename = decodeHeader(param(disp, 'filename') ?? param(headers['content-type'], 'name') ?? '');
  const out: Part = { type, text: null, html: null, attachments: [] };
  if (type.startsWith('multipart/')) {
    const boundary = param(headers['content-type'], 'boundary');
    if (!boundary) return out;
    const pieces = body.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\r?\\n?`)).slice(1);
    for (const piece of pieces) {
      if (!piece.trim() || piece.trim() === '--') continue;
      const sub = walk(piece, type === 'multipart/digest' ? 'message/rfc822' : 'text/plain');
      if (sub.text && !out.text) out.text = sub.text;
      if (sub.html && !out.html) out.html = sub.html;
      out.attachments.push(...sub.attachments);
    }
    return out;
  }
  const charset = param(headers['content-type'], 'charset') ?? 'utf-8';
  if (filename || /attachment/i.test(disp)) {
    out.attachments.push({ name: filename || '(unnamed)', type, size: Math.round((body.length * 3) / 4) });
    return out;
  }
  if (type === 'text/plain') out.text = decodeBody(body, headers['content-transfer-encoding'], charset);
  else if (type === 'text/html') out.html = decodeBody(body, headers['content-transfer-encoding'], charset);
  else if (type !== 'message/rfc822') out.attachments.push({ name: '(inline)', type, size: body.length });
  return out;
}

/** Turn a raw RFC 822 message into what the Hub needs: who/what/when, visible text, hidden text, attachment names. */
export function parseRawMessage(raw: string): ParsedMessage {
  const { headers } = splitHeaders(raw);
  const part = walk(raw);
  const from = parseAddresses(headers.from ?? '')[0];
  let text = part.text ?? '';
  let hidden: string[] = [];
  if (part.html) {
    const h = htmlToText(part.html);
    hidden = h.hidden;
    if (!text.trim()) text = h.text;
  }
  const d = headers.date ? new Date(headers.date) : null;
  return {
    from: from?.address ?? '', fromName: from?.name ?? '', to: parseAddresses(headers.to ?? '').map((a) => a.address), cc: parseAddresses(headers.cc ?? '').map((a) => a.address),
    subject: decodeHeader(headers.subject ?? ''), date: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, messageId: headers['message-id'] ?? null,
    text: text.replace(/\r\n/g, '\n').trim(), hiddenText: hidden, attachments: part.attachments,
  };
}

/** Gmail API gives the message as a tree of parts with base64url bodies. */
export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
}

export function parseGmailPayload(payload: GmailPart): ParsedMessage {
  const h = (n: string): string => payload.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
  let text = '';
  let html = '';
  const attachments: ParsedMessage['attachments'] = [];
  const dec = (d?: string): string => (d ? Buffer.from(d.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : '');
  const visit = (p: GmailPart): void => {
    if (p.filename) { attachments.push({ name: p.filename, type: p.mimeType ?? 'application/octet-stream', size: p.body?.size ?? 0 }); return; }
    if (p.mimeType === 'text/plain' && !text) text = dec(p.body?.data);
    else if (p.mimeType === 'text/html' && !html) html = dec(p.body?.data);
    for (const c of p.parts ?? []) visit(c);
  };
  visit(payload);
  let hidden: string[] = [];
  if (html) {
    const x = htmlToText(html);
    hidden = x.hidden;
    if (!text.trim()) text = x.text;
  }
  const from = parseAddresses(h('from'))[0];
  const d = h('date') ? new Date(h('date')) : null;
  return {
    from: from?.address ?? '', fromName: from?.name ?? '', to: parseAddresses(h('to')).map((a) => a.address), cc: parseAddresses(h('cc')).map((a) => a.address),
    subject: decodeHeader(h('subject')), date: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, messageId: h('message-id') || null, text: text.trim(), hiddenText: hidden, attachments,
  };
}
