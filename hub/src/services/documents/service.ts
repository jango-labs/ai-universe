import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from '../../core/clock.ts';
import type { Db } from '../../core/db/index.ts';
import { getOrCreateBackupKey } from '../../core/crypto.ts';
import type { SecretStore } from '../../core/secrets.ts';

export const DOC_KINDS = ['passport', 'visa', 'ticket', 'confirmation', 'insurance', 'id', 'other', 'warranty', 'receipt', 'manual', 'contract', 'registration', 'license', 'statement'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** Only these file types are accepted. Nothing is ever run, opened or read by the assistant; files are stored for you. */
const MIME_BY_EXT: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.heic': 'image/heic', '.txt': 'text/plain' };
export const MAX_DOC_BYTES = 15 * 1024 * 1024;
const MAGIC = Buffer.from('HUBDOC01');

export interface DocumentRow {
  id: string;
  name: string;
  kind: DocKind;
  file_name: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  stored_name: string;
  trip_id: string | null;
  expires_on: string | null;
  sensitivity: string;
  notes: string | null;
  added_by: string;
  created_at: string;
  deleted_at: string | null;
  /** The Personal Admin record this file belongs to, if any. */
  record_id: string | null;
}

/** What other code may see: never the stored file name on disk. */
export type DocumentInfo = Omit<DocumentRow, 'stored_name' | 'deleted_at'>;

const info = (r: DocumentRow): DocumentInfo => { const { stored_name: _s, deleted_at: _d, ...rest } = r; return rest; };

/**
 * Shared Documents service. Files are encrypted on disk with a key kept in the Keychain, so a copied folder is unreadable.
 * Built for Travel (tickets, confirmations, passport scans) and meant to be reused by Personal Admin.
 */
export class DocumentService {
  private db: Db;
  private clock: Clock;
  private dir: string;
  private secrets: SecretStore;
  constructor(db: Db, clock: Clock, dataDir: string, secrets: SecretStore) {
    this.db = db;
    this.clock = clock;
    this.dir = path.join(dataDir, 'documents');
    this.secrets = secrets;
  }

  /** Derived from the backup key, so the one recovery copy of that key you keep also opens your documents. */
  private key(): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', getOrCreateBackupKey(this.secrets), Buffer.alloc(0), 'hub-documents-v1', 32));
  }

  add(a: { name: string; kind: DocKind; fileName: string; bytes: Buffer; tripId?: string | null; recordId?: string | null; expiresOn?: string | null; notes?: string | null }, addedBy: string): DocumentInfo {
    if (!DOC_KINDS.includes(a.kind)) throw new Error(`kind must be one of: ${DOC_KINDS.join(', ')}.`);
    const name = a.name.trim();
    if (!name || name.length > 100) throw new Error('Give the document a name (up to 100 characters).');
    if (a.expiresOn != null && !/^\d{4}-\d{2}-\d{2}$/.test(a.expiresOn)) throw new Error('The expiry date must look like 2027-05-31.');
    if (a.notes != null && a.notes.length > 500) throw new Error('Notes can be up to 500 characters.');
    if (!a.bytes.length) throw new Error('That file is empty.');
    if (a.bytes.length > MAX_DOC_BYTES) throw new Error('That file is larger than 15 MB.');
    const ext = path.extname(a.fileName).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) throw new Error('Only PDF, JPG, PNG, HEIC and plain text files can be stored.');
    if (a.tripId && !this.db.prepare('SELECT 1 FROM trips WHERE id = ?').get(a.tripId)) throw new Error('That trip does not exist.');
    if (a.recordId && !this.db.prepare('SELECT 1 FROM admin_records WHERE id = ?').get(a.recordId)) throw new Error('That record does not exist.');
    const id = crypto.randomUUID();
    const stored = `${id}.bin`;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([c.update(a.bytes), c.final()]);
    fs.writeFileSync(path.join(this.dir, stored), Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]), { mode: 0o600 });
    const sensitivity = a.kind === 'passport' || a.kind === 'id' || a.kind === 'visa' || a.kind === 'license' ? 'protected-identity' : 'personal';
    const safeName = path.basename(a.fileName).replace(/[^A-Za-z0-9 ._()-]/g, '_').slice(0, 120);
    this.db.prepare('INSERT INTO documents (id, name, kind, file_name, mime, size_bytes, sha256, stored_name, trip_id, record_id, expires_on, sensitivity, notes, added_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, name, a.kind, safeName, mime, a.bytes.length, crypto.createHash('sha256').update(a.bytes).digest('hex'), stored, a.tripId ?? null, a.recordId ?? null, a.expiresOn ?? null, sensitivity, a.notes ?? null, addedBy, this.clock.now().toISOString());
    return info(this.row(id)!);
  }

  private row(id: string): DocumentRow | null {
    return (this.db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id) as unknown as DocumentRow | undefined) ?? null;
  }

  get(id: string): DocumentInfo | null {
    const r = this.row(id);
    return r ? info(r) : null;
  }

  list(f: { tripId?: string; recordId?: string; kind?: DocKind } = {}): DocumentInfo[] {
    const where = ['deleted_at IS NULL'];
    const args: string[] = [];
    if (f.tripId) { where.push('trip_id = ?'); args.push(f.tripId); }
    if (f.recordId) { where.push('record_id = ?'); args.push(f.recordId); }
    if (f.kind) { where.push('kind = ?'); args.push(f.kind); }
    return (this.db.prepare(`SELECT * FROM documents WHERE ${where.join(' AND ')} ORDER BY created_at DESC`).all(...args) as unknown as DocumentRow[]).map(info);
  }

  /** Documents that run out within `days` (or already have). The seam Personal Admin will build on. */
  expiring(days: number, todayDate: string): DocumentInfo[] {
    const limit = new Date(Date.parse(`${todayDate}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
    return (this.db.prepare('SELECT * FROM documents WHERE deleted_at IS NULL AND expires_on IS NOT NULL AND expires_on <= ? ORDER BY expires_on').all(limit) as unknown as DocumentRow[]).map(info);
  }

  /** Attach a stored file to a Personal Admin record (or detach it with null). */
  link(id: string, recordId: string | null): DocumentInfo {
    if (!this.row(id)) throw new Error('That document was not found.');
    if (recordId && !this.db.prepare('SELECT 1 FROM admin_records WHERE id = ?').get(recordId)) throw new Error('That record does not exist.');
    this.db.prepare('UPDATE documents SET record_id = ? WHERE id = ?').run(recordId, id);
    return info(this.row(id)!);
  }

  /** Seal a short secret (a policy or licence number) with the same vault key. The result is safe to keep in the database. */
  seal(plain: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([c.update(Buffer.from(plain, 'utf8')), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
  }

  /** Open something sealed with seal(). Only the dashboard's "Show" button calls this; no assistant tool can. */
  unseal(sealed: string): string {
    const all = Buffer.from(sealed, 'base64');
    if (all.length < 29) throw new Error('That stored value is damaged.');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key(), all.subarray(0, 12));
    d.setAuthTag(all.subarray(12, 28));
    try { return Buffer.concat([d.update(all.subarray(28)), d.final()]).toString('utf8'); } catch { throw new Error('That stored value could not be opened (wrong key or damaged).'); }
  }

  /** Decrypt for the owner to download. Only the dashboard calls this; there is no assistant tool for it. */
  read(id: string): { info: DocumentInfo; bytes: Buffer } {
    const r = this.row(id);
    if (!r) throw new Error('That document was not found.');
    const all = fs.readFileSync(path.join(this.dir, path.basename(r.stored_name)));
    if (all.length < MAGIC.length + 28 || !all.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('That stored file is damaged.');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key(), all.subarray(MAGIC.length, MAGIC.length + 12));
    d.setAuthTag(all.subarray(MAGIC.length + 12, MAGIC.length + 28));
    let bytes: Buffer;
    try { bytes = Buffer.concat([d.update(all.subarray(MAGIC.length + 28)), d.final()]); } catch { throw new Error('That stored file could not be opened (wrong key or damaged).'); }
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== r.sha256) throw new Error('That stored file does not match its fingerprint.');
    return { info: info(r), bytes };
  }

  remove(id: string): void {
    const r = this.row(id);
    if (!r) throw new Error('That document was not found.');
    try { fs.rmSync(path.join(this.dir, path.basename(r.stored_name)), { force: true }); } catch { /* the record is still marked deleted */ }
    this.db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(this.clock.now().toISOString(), id);
  }

  /** Copy the (still encrypted) files to a backup folder. Files never change once stored, so only new ones are copied. */
  backupTo(backupDir: string): { copied: number } {
    if (!fs.existsSync(this.dir)) return { copied: 0 };
    const dest = path.join(backupDir, 'documents');
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    let copied = 0;
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.bin') || fs.existsSync(path.join(dest, f))) continue;
      fs.copyFileSync(path.join(this.dir, f), path.join(dest, f));
      fs.chmodSync(path.join(dest, f), 0o600);
      copied++;
    }
    return { copied };
  }

  /** Readable copies for "export my data" (an export is for you, so it is not encrypted). */
  exportTo(dir: string): { files: number } {
    const rows = this.db.prepare('SELECT id FROM documents WHERE deleted_at IS NULL').all() as { id: string }[];
    if (!rows.length) return { files: 0 };
    const out = path.join(dir, 'documents');
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    let files = 0;
    for (const r of rows) {
      try {
        const { info, bytes } = this.read(r.id);
        fs.writeFileSync(path.join(out, `${info.id.slice(0, 8)}-${info.file_name}`), bytes, { mode: 0o600 });
        files++;
      } catch { /* a damaged file is skipped; the others still export */ }
    }
    return { files };
  }

  /** Remove every stored file (used when wiping the Hub). */
  eraseAll(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
