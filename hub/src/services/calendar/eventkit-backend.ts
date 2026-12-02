import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AuthStatus, BackendCalendar, BackendEvent, BackendReminder, CalendarBackend, EventCreateInput, EventUpdateInput,
  ReminderCreateInput, ReminderUpdateInput, Span,
} from './backend.ts';

export const DEFAULT_HELPER = path.join(import.meta.dirname, '..', '..', '..', 'helper', 'build', 'HubCalendarHelper.app');

/** Talks to the Swift EventKit helper: one JSON request in, one JSON answer out. */
export class EventKitBackend implements CalendarBackend {
  private helper: string;
  constructor(helperPath: string = process.env.HUB_HELPER ?? DEFAULT_HELPER) {
    this.helper = helperPath;
  }

  private isApp(): boolean {
    return this.helper.endsWith('.app');
  }

  /**
   * macOS only grants Calendar/Reminders permission to a real app started by the system (not to a bare tool
   * started by a background program), so the helper is an app and each request goes through `open`.
   * The request and answer travel in private temporary files.
   */
  private callViaApp<T>(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubcal-'));
    const reqFile = path.join(dir, 'in.json');
    const outFile = path.join(dir, 'out.json');
    const errFile = path.join(dir, 'err.txt');
    fs.writeFileSync(reqFile, JSON.stringify({ cmd, ...params }), { mode: 0o600 });
    fs.writeFileSync(outFile, '', { mode: 0o600 });
    const cleanup = (): void => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } };
    return new Promise<T>((resolve, reject) => {
      const opener = spawn('/usr/bin/open', ['-n', '-g', '--stdin', reqFile, '--stdout', outFile, '--stderr', errFile, this.helper], { stdio: 'ignore' });
      opener.on('error', (e) => { cleanup(); reject(new Error(`Could not start the Calendar helper: ${e.message}`)); });
      const started = Date.now();
      const tick = (): void => {
        let parsed: { ok: boolean; data?: T; error?: string } | null = null;
        try { parsed = JSON.parse(fs.readFileSync(outFile, 'utf8')) as { ok: boolean; data?: T; error?: string }; } catch { /* not finished yet */ }
        if (parsed) {
          cleanup();
          return parsed.ok ? resolve(parsed.data as T) : reject(new Error(parsed.error ?? 'Calendar helper reported an error.'));
        }
        if (Date.now() - started > timeoutMs) {
          let why = '';
          try { why = fs.readFileSync(errFile, 'utf8').slice(0, 200); } catch { /* fine */ }
          cleanup();
          return reject(new Error(`Calendar helper gave no answer in time. ${why}`.trim()));
        }
        setTimeout(tick, 40);
      };
      tick();
    });
  }

  private call<T>(cmd: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    if (!fs.existsSync(this.helper)) {
      return Promise.reject(new Error(`The Apple Calendar helper is not built yet (${this.helper}). Run: helper/build.sh`));
    }
    if (this.isApp()) return this.callViaApp<T>(cmd, params, timeoutMs);
    return new Promise<T>((resolve, reject) => {
      const child = execFile(this.helper, [], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        let parsed: { ok: boolean; data?: T; error?: string } | null = null;
        try {
          parsed = JSON.parse(stdout) as { ok: boolean; data?: T; error?: string };
        } catch {
          /* fall through */
        }
        if (parsed?.ok) return resolve(parsed.data as T);
        if (parsed && !parsed.ok) return reject(new Error(parsed.error ?? 'Calendar helper reported an error.'));
        reject(new Error(err ? `Calendar helper failed: ${err.message.split('\n')[0]}` : `Calendar helper gave no answer. ${stderr.slice(0, 200)}`));
      });
      child.stdin?.end(JSON.stringify({ cmd, ...params }));
    });
  }

  authStatus = (): Promise<AuthStatus> => this.call('auth-status');
  requestAccess = (): Promise<AuthStatus> => this.call('request-access', {}, 120_000);
  listEventCalendars = (): Promise<BackendCalendar[]> => this.call('calendars');
  listReminderLists = (): Promise<BackendCalendar[]> => this.call('reminder-lists');
  ensureEventCalendar = (name: string): Promise<BackendCalendar> => this.call('ensure-calendar', { name });
  ensureReminderList = (name: string): Promise<BackendCalendar> => this.call('ensure-reminder-list', { name });
  listEvents = (calendarIds: string[], startUtc: string, endUtc: string): Promise<BackendEvent[]> => this.call('events', { calendarIds, start: startUtc, end: endUtc });
  getEvent = (id: string, occurrenceStartUtc: string): Promise<BackendEvent | null> => this.call('event-get', { id, occurrenceStart: occurrenceStartUtc });
  createEvent = (i: EventCreateInput): Promise<BackendEvent> => this.call('event-create', { ...i });
  updateEvent = (i: EventUpdateInput): Promise<BackendEvent> => this.call('event-update', { ...i });
  deleteEvent = (id: string, occurrenceStartUtc: string, span: Span): Promise<void> => this.call('event-delete', { id, occurrenceStart: occurrenceStartUtc, span });
  listReminders = (listIds: string[], completedSinceUtc: string): Promise<BackendReminder[]> => this.call('reminders', { listIds, completedSince: completedSinceUtc });
  getReminder = (id: string): Promise<BackendReminder | null> => this.call('reminder-get', { id });
  createReminder = (i: ReminderCreateInput): Promise<BackendReminder> => this.call('reminder-create', { ...i });
  updateReminder = (i: ReminderUpdateInput): Promise<BackendReminder> => this.call('reminder-update', { ...i });
  setReminderCompleted = (id: string, completed: boolean): Promise<BackendReminder> => this.call('reminder-complete', { id, completed });
  deleteReminder = (id: string): Promise<void> => this.call('reminder-delete', { id });

  /** Long-running: calls onChange whenever Apple says the calendar/reminder database changed. */
  watch(onChange: () => void, onExit: (why: string) => void): ChildProcess | null {
    if (!fs.existsSync(this.helper)) return null;
    if (this.isApp()) {
      // Apps cannot stream to us directly, so the helper writes "changed" lines to a private file that we read.
      spawnSync('/usr/bin/pkill', ['-f', 'HubCalendarHelper.app/Contents/MacOS/hubcal watch']); // no leftovers from an earlier run
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubcal-watch-'));
      const outFile = path.join(dir, 'out.txt');
      fs.writeFileSync(outFile, '', { mode: 0o600 });
      const opener = spawn('/usr/bin/open', ['-n', '-g', '--stdin', '/dev/null', '--stdout', outFile, '--stderr', '/dev/null', this.helper, '--args', 'watch'], { stdio: 'ignore' });
      let seen = 0;
      const poll = setInterval(() => {
        try {
          const text = fs.readFileSync(outFile, 'utf8');
          const lines = text.split('\n').filter((l) => l.trim() === 'changed').length;
          if (lines > seen) { seen = lines; onChange(); }
        } catch { /* fine */ }
      }, 1000);
      poll.unref();
      opener.on('exit', () => { /* the app keeps running; nothing to do */ });
      const stop = (): void => { clearInterval(poll); spawn('/usr/bin/pkill', ['-f', 'HubCalendarHelper.app/Contents/MacOS/hubcal watch'], { stdio: 'ignore' }); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } onExit('stopped'); };
      opener.kill = ((): boolean => { stop(); return true; }) as typeof opener.kill;
      return opener;
    }
    const child = spawn(this.helper, ['watch'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        if (buf.slice(0, i).trim() === 'changed') onChange();
        buf = buf.slice(i + 1);
      }
    });
    child.on('exit', (code) => onExit(`helper exited (${code})`));
    return child;
  }
}
