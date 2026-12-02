import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from '../clock.ts';
import { systemClock } from '../clock.ts';
import { decryptFile, encryptFile } from '../crypto.ts';

export type Db = DatabaseSync;

export const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  return db;
}

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export function listMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const out: Migration[] = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const m = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(f);
    if (!m) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    out.push({ version: Number(m[1]), name: m[2]!, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') });
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i]!.version !== i + 1) throw new Error(`Migration numbering has a gap or duplicate near ${out[i]!.name}.`);
  }
  return out;
}

function ensureMigrationTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
}

export function currentVersion(db: Db): number {
  ensureMigrationTable(db);
  const r = db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number };
  return r.v;
}

export interface MigrateOptions {
  migrationsDir?: string;
  clock?: Clock;
  /** Called before pending migrations run on a database that already has data. Must produce a snapshot. */
  snapshot?: () => string;
}

export interface MigrateResult {
  applied: number[];
  snapshotPath: string | null;
}

export function migrate(db: Db, opts: MigrateOptions = {}): MigrateResult {
  const clock = opts.clock ?? systemClock;
  const known = listMigrations(opts.migrationsDir);
  const maxKnown = known.length ? known[known.length - 1]!.version : 0;
  ensureMigrationTable(db);
  const applied = db.prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all() as { version: number; checksum: string }[];
  const maxApplied = applied.length ? applied[applied.length - 1]!.version : 0;
  if (maxApplied > maxKnown) {
    throw new Error(`This database is at schema version ${maxApplied}, newer than this program understands (${maxKnown}). Refusing to start. Update the Hub program, do not downgrade the data.`);
  }
  for (const a of applied) {
    const k = known.find((m) => m.version === a.version);
    if (!k || k.checksum !== a.checksum) throw new Error(`Migration ${a.version} was changed after it was applied. Refusing to continue.`);
  }
  const pending = known.filter((m) => m.version > maxApplied);
  let snapshotPath: string | null = null;
  if (pending.length && maxApplied > 0 && opts.snapshot) snapshotPath = opts.snapshot();
  const done: number[] = [];
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations(version,name,checksum,applied_at) VALUES (?,?,?,?)').run(m.version, m.name, m.checksum, clock.now().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${m.version} (${m.name}) failed and was rolled back: ${(e as Error).message}`);
    }
    done.push(m.version);
  }
  return { applied: done, snapshotPath };
}

// ---------- snapshots ----------

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Write an encrypted, consistent copy of the database. */
export function snapshotDb(db: Db, destDir: string, key: Buffer, label: string, clock: Clock = systemClock): string {
  if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Bad snapshot label.');
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const base = `hub-${stamp(clock.now())}-${label}-${crypto.randomBytes(3).toString('hex')}`;
  const tmp = path.join(destDir, base + '.tmp');
  const out = path.join(destDir, base + '.snap');
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  try {
    encryptFile(tmp, out, key);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return out;
}

/** Keep only the newest `keep` snapshots with the given label. */
export function pruneSnapshots(dir: string, label: string, keep: number): number {
  if (!fs.existsSync(dir)) return 0;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.snap') && f.includes(`-${label}-`)).sort();
  const drop = files.slice(0, Math.max(0, files.length - keep));
  for (const f of drop) fs.unlinkSync(path.join(dir, f));
  return drop.length;
}

export interface RestoreResult {
  restoredFrom: string;
  previousDbKeptAt: string | null;
}

/** Replace the live database file with a snapshot. The service must be stopped. The old file is kept, not deleted. */
export function restoreSnapshot(snapPath: string, dbPath: string, key: Buffer, clock: Clock = systemClock): RestoreResult {
  const tmp = dbPath + '.restore-tmp';
  decryptFile(snapPath, tmp, key);
  try {
    const probe = new DatabaseSync(tmp, { readOnly: true });
    try {
      const ic = probe.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (ic.integrity_check !== 'ok') throw new Error('Snapshot failed the integrity check; live database left untouched.');
      const v = probe.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number };
      const maxKnown = listMigrations().length;
      if (v.v > maxKnown) throw new Error('Snapshot is from a newer version of the Hub; live database left untouched.');
    } finally {
      probe.close();
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  let kept: string | null = null;
  if (fs.existsSync(dbPath)) {
    kept = `${dbPath}.before-restore-${stamp(clock.now())}`;
    fs.renameSync(dbPath, kept);
  }
  fs.rmSync(dbPath + '-wal', { force: true });
  fs.rmSync(dbPath + '-shm', { force: true });
  fs.renameSync(tmp, dbPath);
  return { restoredFrom: snapPath, previousDbKeptAt: kept };
}

// ---------- export ----------

const EXPORT_SKIP_COLUMNS: Record<string, string[]> = { devices: ['token_hash'] };

export function exportAll(db: Db, outParent: string, clock: Clock = systemClock): string {
  const dir = path.join(outParent, `hub-export-${clock.now().toISOString().slice(0, 10)}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  const readme = ['# Personal AI Hub export', '', `Created: ${clock.now().toISOString()}`, '', 'One JSON file per table. Credentials are never included.', ''];
  for (const t of tables) {
    const skip = EXPORT_SKIP_COLUMNS[t] ?? [];
    const rows = (db.prepare(`SELECT * FROM "${t}"`).all() as Record<string, unknown>[]).map((r) => {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) if (!skip.includes(k)) o[k] = v;
      return o;
    });
    fs.writeFileSync(path.join(dir, `${t}.json`), JSON.stringify(rows, null, 2), { mode: 0o600 });
    readme.push(`- ${t}.json (${rows.length} rows)`);
    if (t === 'audit_log') fs.writeFileSync(path.join(dir, 'audit_log.csv'), toCsv(rows), { mode: 0o600 });
  }
  fs.writeFileSync(path.join(dir, 'README.md'), readme.join('\n') + '\n', { mode: 0o600 });
  return dir;
}

function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]!);
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}

// ---------- single-instance lock ----------

export function acquireLock(dataDir: string): () => void {
  const file = path.join(dataDir, 'hub.lock');
  if (fs.existsSync(file)) {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        throw new Error(`The Hub is already running (process ${pid}).`);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    }
  }
  fs.writeFileSync(file, String(process.pid), { mode: 0o600 });
  return () => fs.rmSync(file, { force: true });
}

export function isLocked(dataDir: string): boolean {
  const file = path.join(dataDir, 'hub.lock');
  if (!fs.existsSync(file)) return false;
  const pid = Number(fs.readFileSync(file, 'utf8').trim());
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
