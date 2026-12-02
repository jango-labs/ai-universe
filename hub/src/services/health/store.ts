import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getOrCreateBackupKey } from '../../core/crypto.ts';
import { migrate, openDb, type Db } from '../../core/db/index.ts';
import type { SecretStore } from '../../core/secrets.ts';

export const HEALTH_MIGRATIONS_DIR = path.join(import.meta.dirname, '..', '..', 'core', 'db', 'health-migrations');
export const HEALTH_DB_NAME = 'health.db';

const MAGIC = Buffer.from('HLT1');

/**
 * The health compartment: its own database file, opened only by the Health service.
 * Names and details of medical records are encrypted field by field; the key is derived from the backup key.
 */
export class HealthStore {
  readonly db: Db;
  readonly file: string;
  private secrets: SecretStore;

  constructor(dataDir: string, secrets: SecretStore) {
    this.file = path.join(dataDir, HEALTH_DB_NAME);
    this.secrets = secrets;
    this.db = openDb(this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* best effort */ }
    migrate(this.db, { migrationsDir: HEALTH_MIGRATIONS_DIR });
  }

  private key(purpose: string): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', getOrCreateBackupKey(this.secrets), Buffer.alloc(0), `hub-health-${purpose}-v1`, 32));
  }

  encrypt(text: string): Buffer {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key('fields'), iv);
    const enc = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]);
  }

  decrypt(blob: Uint8Array): string {
    const b = Buffer.from(blob);
    if (b.length < MAGIC.length + 28 || !b.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('A stored health record is damaged.');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key('fields'), b.subarray(4, 16));
    d.setAuthTag(b.subarray(16, 32));
    try { return Buffer.concat([d.update(b.subarray(32)), d.final()]).toString('utf8'); } catch { throw new Error('A stored health record could not be opened (wrong key or damaged).'); }
  }

  /** Same name -> same key, without storing the name in the clear. */
  nameKey(name: string): string {
    return crypto.createHmac('sha256', this.key('names')).update(name.toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32);
  }

  getMeta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** Erase the file itself. Used when wiping the whole Hub. */
  wipe(): void {
    this.close();
    for (const s of ['', '-wal', '-shm']) fs.rmSync(this.file + s, { force: true });
  }

  close(): void {
    try { this.db.close(); } catch { /* already closed */ }
  }
}
