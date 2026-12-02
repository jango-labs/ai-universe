import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getOrCreateBackupKey } from '../../core/crypto.ts';
import { migrate, openDb, type Db } from '../../core/db/index.ts';
import type { SecretStore } from '../../core/secrets.ts';

export const FINANCE_MIGRATIONS_DIR = path.join(import.meta.dirname, '..', '..', 'core', 'db', 'finance-migrations');
export const FINANCE_DB_NAME = 'finance.db';

const MAGIC = Buffer.from('FIN1');

/**
 * The finance compartment: its own database file, opened only by the Finance service. Nothing else in the Hub reads it, and the other agents' tools
 * cannot reach it. Names, merchants and notes are encrypted field by field; the key is derived from the backup key.
 */
export class FinanceStore {
  readonly db: Db;
  readonly file: string;
  private secrets: SecretStore;

  constructor(dataDir: string, secrets: SecretStore) {
    this.file = path.join(dataDir, FINANCE_DB_NAME);
    this.secrets = secrets;
    this.db = openDb(this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* best effort */ }
    migrate(this.db, { migrationsDir: FINANCE_MIGRATIONS_DIR });
  }

  private key(): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', getOrCreateBackupKey(this.secrets), Buffer.alloc(0), 'hub-finance-fields-v1', 32));
  }

  encrypt(text: string): Buffer {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]);
  }

  decrypt(blob: Uint8Array | null | undefined): string | null {
    if (!blob) return null;
    const b = Buffer.from(blob);
    if (b.length < MAGIC.length + 28 || !b.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('A stored money record is damaged.');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key(), b.subarray(4, 16));
    d.setAuthTag(b.subarray(16, 32));
    try { return Buffer.concat([d.update(b.subarray(32)), d.final()]).toString('utf8'); } catch { throw new Error('A stored money record could not be opened (wrong key or damaged).'); }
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
