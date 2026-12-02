import crypto from 'node:crypto';
import fs from 'node:fs';
import type { SecretStore } from './secrets.ts';

const MAGIC = Buffer.from('HUBSNAP1');
const KEY_NAME = 'backup-key';

/** The backup key lives in the Keychain. If the Mac is lost, snapshots are unreadable without a saved copy. */
export function getOrCreateBackupKey(secrets: SecretStore): Buffer {
  let b64 = secrets.get(KEY_NAME);
  if (!b64) {
    b64 = crypto.randomBytes(32).toString('base64');
    secrets.set(KEY_NAME, b64);
  }
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('Stored backup key is corrupt.');
  return key;
}

export function encryptFile(src: string, dest: string, key: Buffer): void {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = fs.readFileSync(src);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(dest, Buffer.concat([MAGIC, iv, tag, enc]), { mode: 0o600 });
}

export function decryptFile(src: string, dest: string, key: Buffer): void {
  const all = fs.readFileSync(src);
  if (all.length < MAGIC.length + 28 || !all.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Hub snapshot file.');
  const iv = all.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = all.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const enc = all.subarray(MAGIC.length + 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(enc), decipher.final()]);
  } catch {
    throw new Error('Snapshot could not be decrypted (wrong key or damaged file).');
  }
  fs.writeFileSync(dest, plain, { mode: 0o600 });
}
