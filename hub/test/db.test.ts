import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../src/app.ts';
import { getOrCreateBackupKey } from '../src/core/crypto.ts';
import { exportAll, migrate, openDb, restoreSnapshot, snapshotDb, currentVersion } from '../src/core/db/index.ts';
import { MemorySecretStore } from '../src/core/secrets.ts';
import { defaultConfig } from '../src/core/config.ts';
import { makeHub, USER } from './helpers.ts';

function dump(db: ReturnType<typeof openDb>): string {
  const out: unknown[] = [];
  for (const t of ['audit_log', 'devices', 'pending_confirmations', 'permission_grants', 'drafts', 'meta']) out.push(db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all());
  return JSON.stringify(out);
}

test('migrations apply, and a newer database is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mig-'));
  try {
    const db = openDb(path.join(dir, 'x.db'));
    assert.deepEqual(migrate(db).applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    assert.deepEqual(migrate(db).applied, []);
    db.prepare("INSERT INTO schema_migrations VALUES (99,'future','x','2026-01-01')").run();
    assert.throws(() => migrate(db), /newer than this program/);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a changed migration is detected; failed migration rolls back; snapshot is taken before upgrading real data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mig-'));
  try {
    const mdir = path.join(dir, 'm');
    fs.mkdirSync(mdir);
    fs.writeFileSync(path.join(mdir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER);');
    const db = openDb(path.join(dir, 'x.db'));
    let snaps = 0;
    migrate(db, { migrationsDir: mdir, snapshot: () => { snaps++; return 's'; } });
    assert.equal(snaps, 0, 'no snapshot for a fresh database');
    fs.writeFileSync(path.join(mdir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER); INSERT INTO nope VALUES (1);');
    assert.throws(() => migrate(db, { migrationsDir: mdir, snapshot: () => { snaps++; return 's'; } }), /rolled back/);
    assert.equal(snaps, 1, 'snapshot taken before the upgrade attempt');
    assert.equal(currentVersion(db), 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='b'").get() as { n: number }).n, 0);
    fs.writeFileSync(path.join(mdir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER, y TEXT);');
    fs.rmSync(path.join(mdir, '0002_b.sql'));
    assert.throws(() => migrate(db, { migrationsDir: mdir }), /changed after it was applied/);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('restore from an encrypted snapshot reproduces the database; wrong key fails', async () => {
  const h = makeHub();
  try {
    await h.app.gateway.invoke('demo_read', { note: 'before' }, USER);
    await h.app.gateway.invoke('demo_prepare', { note: 'draft' }, USER);
    const key = getOrCreateBackupKey(h.secrets);
    const snap = snapshotDb(h.app.db, path.join(h.dir, 'snaps'), key, 'daily', h.clock);
    const before = dump(h.app.db);
    await h.app.gateway.invoke('demo_read', { note: 'after' }, USER); // change after the snapshot
    assert.notEqual(dump(h.app.db), before);
    const dbPath = h.app.dbPath;
    h.app.close();
    assert.throws(() => restoreSnapshot(snap, dbPath, Buffer.alloc(32, 1)), /could not be decrypted/);
    const r = restoreSnapshot(snap, dbPath, key, h.clock);
    assert.ok(r.previousDbKeptAt && fs.existsSync(r.previousDbKeptAt), 'old database is kept, not deleted');
    const db2 = openDb(dbPath);
    assert.equal(dump(db2), before);
    assert.equal(db2.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    db2.close();
  } finally { h.cleanup(); }
});

test('boot refuses when the data folder is missing (e.g. drive not mounted) instead of making a new empty one', () => {
  const cfg = defaultConfig();
  cfg.dataDir = path.join(os.tmpdir(), 'hub-does-not-exist-' + Date.now());
  assert.throws(() => boot(cfg, { secrets: new MemorySecretStore() }), /data folder was not found/);
  assert.equal(fs.existsSync(cfg.dataDir), false);
});

test('export produces readable JSON, leaves out device token hashes', async () => {
  const h = makeHub();
  try {
    h.app.db.prepare("INSERT INTO devices (id,name,token_hash,created_at) VALUES ('a','phone','SECRETHASH','2026-01-01')").run();
    await h.app.gateway.invoke('demo_read', {}, USER);
    const dir = exportAll(h.app.db, path.join(h.dir, 'out'), h.clock);
    const audit = JSON.parse(fs.readFileSync(path.join(dir, 'audit_log.json'), 'utf8')) as unknown[];
    assert.ok(audit.length >= 1);
    const devices = fs.readFileSync(path.join(dir, 'devices.json'), 'utf8');
    assert.match(devices, /phone/);
    assert.doesNotMatch(devices, /SECRETHASH/);
    assert.ok(fs.existsSync(path.join(dir, 'audit_log.csv')));
    assert.ok(fs.existsSync(path.join(dir, 'README.md')));
  } finally { h.cleanup(); }
});
