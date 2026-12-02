/**
 * Demo mode: runs the Hub dashboard with SYNTHETIC data only.
 *
 *   node scripts/demo.ts            # then open http://127.0.0.1:8799
 *
 * - Uses a throw-away data folder in the system temp directory (deleted on exit).
 * - Secrets are kept in memory (the macOS Keychain is never touched).
 * - Calendar and email are in-memory fakes; nothing is read from or sent to a real account.
 * - No AI model is configured, so the Ask box reports the model as unavailable; every dashboard
 *   page, approval and audit feature works without one.
 * The one-time sign-in code is printed in this terminal.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../src/app.ts';
import { defaultConfig, validateConfig } from '../src/core/config.ts';
import { MemorySecretStore } from '../src/core/secrets.ts';
import { FakeBackend } from '../src/services/calendar/fake-backend.ts';
import { MemoryNotifier } from '../src/core/notify/adapters.ts';
import { FakeMailAdapter } from '../src/services/email/fake.ts';
import { startServer } from '../src/interfaces/http/server.ts';

const PORT = Number(process.env.HUB_DEMO_PORT ?? 8799);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-demo-'));
const cfg = defaultConfig();
cfg.dataDir = path.join(dir, 'data');
cfg.backupDir = path.join(dir, 'backups');
cfg.http.port = PORT;
cfg.timezone = process.env.TZ_DEMO ?? 'America/New_York';
validateConfig(cfg);

const backend = new FakeBackend();
const app = boot(cfg, {
  secrets: new MemorySecretStore(), init: true, backend,
  adapters: [new MemoryNotifier('push'), new MemoryNotifier('mac')],
  mailAdapters: [new FakeMailAdapter('gmail'), new FakeMailAdapter('yahoo')],
});
const OWNER = { channel: 'cli' as const, name: 'owner' };
const day = (offset: number, hh = 9, mm = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hh, mm, 0, 0); return d; };
const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function ownerDo(tool: string, args: unknown, agent = 'schedule') {
  const r = await app.gateway.invoke(tool, args, { agent, origin: 'user' });
  if ((r as { status: string }).status === 'pending_confirmation') await app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', OWNER);
}

async function seed() {
  const personal = backend.addCalendar('Personal');
  const events: [string, number, number, number][] = [
    ['Dentist check-up', 1, 10, 60], ['Book club', 2, 19, 90], ['Team offsite (example)', 3, 9, 240], ['Car service', 5, 8, 60], ['Dinner with friends', 6, 19, 120],
  ];
  for (const [title, off, hh, mins] of events) { const s = day(off, hh); backend.phoneAddEvent({ calendarId: personal.id, title, startUtc: s.toISOString(), endUtc: new Date(s.getTime() + mins * 60_000).toISOString() }); }
  await app.calendar.discover();
  await app.calendar.setupHub();
  for (const t of [
    { title: 'Renew library card', due: ymd(day(2)) }, { title: 'Replace furnace filter', due: ymd(day(4)) },
    { title: 'Plan weekend photo walk' }, { title: 'Draft gift ideas list' },
  ]) await ownerDo('tasks_create', t);
  await ownerDo('travel_trip_create', { name: 'Lisbon (example)', status: 'planning', startDate: ymd(day(40)), endDate: ymd(day(47)), destination: 'Lisbon, Portugal', international: true }, 'travel');
  // One proposal left waiting, so the approval flow is visible on the dashboard.
  await app.gateway.invoke('tasks_create', { title: 'Example: proposed by the assistant, awaiting your approval' }, { agent: 'schedule', origin: 'user' });
}

await seed();
const server = await startServer(app, PORT, { pairing: { show: (code) => console.log(`\n  Sign-in code (synthetic demo): ${code}\n`) } });
console.log(`Personal AI Hub demo (synthetic data) at http://127.0.0.1:${PORT}  —  Ctrl+C to stop; the demo data is deleted on exit.`);
const stop = () => { server.close(); try { app.close(); } catch { /* already closed */ } fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
