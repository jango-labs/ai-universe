import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface HubConfig {
  dataDir: string;
  backupDir: string | null;
  http: {
    host: string;
    port: number;
    tailscaleAllowedLogins: string[];
    allowedHosts: string[];
  };
  confirmations: { expiryHours: number };
  logging: { transientRetentionDays: number };
  backup: { keepDaily: number };
  keychain: { service: string };
  timezone: string;
  notify: {
    pushover: { enabled: boolean; genericText: boolean };
    mac: { enabled: boolean };
  };
  brief: { useModel: boolean };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);
const SECRET_KEY = /(secret|password|passwd|token|api[_-]?key|credential)/i;

export function defaultConfig(): HubConfig {
  return {
    dataDir: path.join(os.homedir(), 'PersonalAIHubData'),
    backupDir: null,
    http: { host: '127.0.0.1', port: 8765, tailscaleAllowedLogins: [], allowedHosts: [] },
    confirmations: { expiryHours: 24 },
    logging: { transientRetentionDays: 7 },
    backup: { keepDaily: 30 },
    keychain: { service: 'PersonalAIHub' },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    notify: { pushover: { enabled: true, genericText: true }, mac: { enabled: true } },
    brief: { useModel: true },
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function rejectSecretKeys(obj: unknown, trail: string): void {
  if (!isPlainObject(obj)) return;
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY.test(k)) {
      throw new Error(`Config key "${trail}${k}" looks like a secret. Secrets belong in the Keychain (use: hub secrets set), never in config files.`);
    }
    rejectSecretKeys(v, `${trail}${k}.`);
  }
}

function merge(base: Record<string, unknown>, over: Record<string, unknown>, trail: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in base)) throw new Error(`Unknown config setting "${trail}${k}".`);
    const b = base[k];
    if (isPlainObject(b) && isPlainObject(v)) out[k] = merge(b, v, `${trail}${k}.`);
    else out[k] = v;
  }
  return out;
}

export function validateConfig(c: HubConfig): HubConfig {
  if (!LOOPBACK_HOSTS.has(c.http.host)) {
    throw new Error(
      `http.host must be 127.0.0.1 or ::1 (got "${c.http.host}"). The Hub never listens on the LAN or a public address. ` +
        `For remote access use "tailscale serve" in front of the loopback port.`,
    );
  }
  if (!Number.isInteger(c.http.port) || c.http.port < 0 || c.http.port > 65535) throw new Error('http.port must be 0-65535.');
  if (!(c.confirmations.expiryHours > 0)) throw new Error('confirmations.expiryHours must be > 0.');
  if (!(c.logging.transientRetentionDays > 0)) throw new Error('logging.transientRetentionDays must be > 0.');
  if (!(c.backup.keepDaily > 0)) throw new Error('backup.keepDaily must be > 0.');
  if (!/^[A-Za-z0-9._-]+$/.test(c.keychain.service)) throw new Error('keychain.service has invalid characters.');
  if (!Array.isArray(c.http.tailscaleAllowedLogins) || !Array.isArray(c.http.allowedHosts)) throw new Error('http lists must be arrays.');
  c.dataDir = path.resolve(expandHome(c.dataDir));
  if (c.backupDir !== null) c.backupDir = path.resolve(expandHome(c.backupDir));
  return c;
}

/** Load config from a JSON file (optional) over the defaults. */
export function loadConfig(file?: string): HubConfig {
  const candidate = file ?? process.env.HUB_CONFIG ?? path.join(import.meta.dirname, '..', '..', 'config', 'hub.config.json');
  let merged = defaultConfig() as unknown as Record<string, unknown>;
  if (fs.existsSync(candidate)) {
    const raw = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
    if (!isPlainObject(raw)) throw new Error(`Config file ${candidate} must contain a JSON object.`);
    rejectSecretKeys(raw, '');
    merged = merge(merged, raw, '');
  } else if (file) {
    throw new Error(`Config file not found: ${file}`);
  }
  return validateConfig(merged as unknown as HubConfig);
}
