import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot, type App } from '../src/app.ts';
import { FakeClock } from '../src/core/clock.ts';
import { defaultConfig, validateConfig, type HubConfig } from '../src/core/config.ts';
import { registerDemoTools, type DemoSink } from '../src/core/gateway/demo-tools.ts';
import { MemorySecretStore } from '../src/core/secrets.ts';
import { FakeBackend } from '../src/services/calendar/fake-backend.ts';
import { MemoryNotifier } from '../src/core/notify/adapters.ts';
import { FakeMailAdapter } from '../src/services/email/fake.ts';

export interface TestHub {
  app: App;
  clock: FakeClock;
  sink: DemoSink;
  dir: string;
  secrets: MemorySecretStore;
  backend: FakeBackend;
  push: MemoryNotifier;
  mac: MemoryNotifier;
  gmail: FakeMailAdapter;
  yahoo: FakeMailAdapter;
  cleanup(): void;
}

export function makeHub(over: Partial<HubConfig> = {}): TestHub {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  const cfg = defaultConfig();
  cfg.dataDir = path.join(dir, 'data');
  cfg.backupDir = path.join(dir, 'backups');
  cfg.http.port = 0;
  cfg.timezone = 'America/New_York';
  Object.assign(cfg, over);
  validateConfig(cfg);
  const clock = new FakeClock();
  const secrets = new MemorySecretStore();
  const backend = new FakeBackend();
  const push = new MemoryNotifier('push');
  const mac = new MemoryNotifier('mac');
  const gmail = new FakeMailAdapter('gmail');
  const yahoo = new FakeMailAdapter('yahoo');
  const app = boot(cfg, { secrets, clock, init: true, backend, adapters: [push, mac], mailAdapters: [gmail, yahoo] });
  const sink: DemoSink = { ran: [], dataVersion: 1 };
  registerDemoTools(app.registry, sink);
  return { app, clock, sink, dir, secrets, backend, push, mac, gmail, yahoo, cleanup: () => { try { app.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); } };
}

export const USER = { agent: 'schedule', origin: 'user' as const };
