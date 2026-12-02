import { spawnSync } from 'node:child_process';

/** Where passwords/tokens live. Production = macOS Keychain. Tests = memory. */
export interface SecretStore {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): boolean;
}

const NAME_OK = /^[A-Za-z0-9._-]+$/;
function checkName(name: string): void {
  if (!NAME_OK.test(name)) throw new Error(`Invalid secret name "${name}" (letters, digits, . _ - only).`);
}

export class MemorySecretStore implements SecretStore {
  private m = new Map<string, string>();
  get(name: string): string | null {
    return this.m.get(name) ?? null;
  }
  set(name: string, value: string): void {
    checkName(name);
    this.m.set(name, value);
  }
  delete(name: string): boolean {
    return this.m.delete(name);
  }
}

/**
 * macOS Keychain via the built-in `security` tool.
 * Values are base64-encoded before storage so no quoting problems can occur, and are
 * sent to `security` over stdin (interactive mode) so they never appear in the process list.
 */
export class KeychainSecretStore implements SecretStore {
  private service: string;
  constructor(service: string) {
    this.service = service;
  }
  get(name: string): string | null {
    checkName(name);
    const r = spawnSync('security', ['find-generic-password', '-s', this.service, '-a', name, '-w'], { encoding: 'utf8' });
    if (r.status === 0) return Buffer.from(r.stdout.trim(), 'base64').toString('utf8');
    if (r.status === 44) return null; // item not found
    throw new Error(`Keychain read failed (exit ${r.status}).`);
  }
  set(name: string, value: string): void {
    checkName(name);
    const b64 = Buffer.from(value, 'utf8').toString('base64');
    const cmd = `add-generic-password -U -s "${this.service}" -a "${name}" -w "${b64}"\n`;
    const r = spawnSync('security', ['-i'], { input: cmd, encoding: 'utf8' });
    if (r.status !== 0 || /error/i.test(r.stderr ?? '')) throw new Error('Keychain write failed.');
  }
  delete(name: string): boolean {
    checkName(name);
    const r = spawnSync('security', ['delete-generic-password', '-s', this.service, '-a', name], { encoding: 'utf8' });
    return r.status === 0;
  }
}

/** Read a line from the terminal without echoing it. Refuses to run without a real terminal. */
export async function promptHidden(label: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('Secret entry needs an interactive terminal (secrets are never read from pipes or arguments).');
  process.stdout.write(`${label}: `);
  return await new Promise<string>((resolve, reject) => {
    const stdin = process.stdin;
    let buf = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch: string): void => {
      for (const c of ch) {
        if (c === '\u0003') {
          cleanup();
          reject(new Error('Cancelled.'));
          return;
        }
        if (c === '\r' || c === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(buf);
          return;
        }
        if (c === '\u007f') buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    const cleanup = (): void => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    stdin.on('data', onData);
  });
}
