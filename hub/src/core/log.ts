import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from './clock.ts';
import { systemClock } from './clock.ts';

const SENSITIVE_KEY = /(body|password|passwd|secret|token|authorization|api[_-]?key|cookie|snippet|credential|content|html)/i;
const REDACTED = '[redacted]';

/** Redact patterns that look like credentials or identifiers inside free text. */
export function redactString(s: string): string {
  return s
    .replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bhd_[A-Za-z0-9]+\.[A-Za-z0-9]+/g, '[redacted-device-token]')
    // UUIDs are the Hub's own record ids (audit targets, undo info); a long digit run inside one is not a number to hide.
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b\d{9,}\b/gi, (m) => (m.includes('-') ? m : '[digits]'))
    .replace(/[A-Za-z0-9+\/_-]{40,}={0,2}/g, '[redacted-long-string]');
}

export function redactValue(v: unknown, depth = 0): unknown {
  if (depth > 6) return '[deep]';
  if (typeof v === 'string') return redactString(v.length > 300 ? v.slice(0, 300) + '…' : v);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redactValue(x, depth + 1));
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const protectedItem = typeof o.sensitivity === 'string' && o.sensitivity.startsWith('protected');
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) {
      if (protectedItem && k !== 'id' && k !== 'sensitivity') out[k] = REDACTED;
      else if (SENSITIVE_KEY.test(k)) out[k] = REDACTED;
      else out[k] = redactValue(val, depth + 1);
    }
    return out;
  }
  return String(v);
}

export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: Level, msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  dir?: string;
  clock?: Clock;
  stdout?: boolean;
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const clock = opts.clock ?? systemClock;
  if (opts.dir) fs.mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  const write = (level: Level, msg: string, fields?: Record<string, unknown>): void => {
    const now = clock.now();
    const line =
      JSON.stringify({
        ts: now.toISOString(),
        level,
        msg: redactString(msg),
        ...(fields ? { fields: redactValue(fields) } : {}),
      }) + '\n';
    if (opts.dir) {
      const file = path.join(opts.dir, `hub-${now.toISOString().slice(0, 10)}.log`);
      fs.appendFileSync(file, line, { mode: 0o600 });
    }
    if (opts.stdout) process.stdout.write(line);
  };
  return {
    log: write,
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

/** Delete log files older than the retention window. Returns number removed. */
export function pruneLogs(dir: string, retentionDays: number, clock: Clock = systemClock): number {
  if (!fs.existsSync(dir)) return 0;
  const cutoff = clock.now().getTime() - retentionDays * 86400_000;
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    const m = /^hub-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
    if (m && Date.parse(m[1] + 'T23:59:59Z') < cutoff) {
      fs.unlinkSync(path.join(dir, f));
      n++;
    }
  }
  return n;
}
