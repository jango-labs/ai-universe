import type { App } from '../../app.ts';
import { runRetention } from '../../core/memory/retention.ts';
import { reportHealth } from '../../core/health.ts';

/** The standing schedule. Times come from your preferences each time, so a change applies without a restart. */
export function registerJobs(app: App): void {
  const brief = (): { morning: string | null; evening: string | null; weekly: { day: string; time: string } | null } =>
    app.context.value<{ morning: string | null; evening: string | null; weekly: { day: string; time: string } | null }>('notifications', 'briefing_times') ?? { morning: '06:45', evening: null, weekly: null };
  const s = app.scheduler;
  s.register({ name: 'morning_brief', schedule: { kind: 'daily', time: () => brief().morning, graceMin: 180 }, run: async () => void (await app.briefings.generate('daily', { deliver: true })) });
  s.register({ name: 'evening_preview', schedule: { kind: 'daily', time: () => brief().evening, graceMin: 120 }, run: async () => void (await app.briefings.generate('evening', { deliver: false })) });
  s.register({ name: 'weekly_plan', schedule: { kind: 'weekly', day: () => brief().weekly?.day ?? null, time: () => brief().weekly?.time ?? null, graceMin: 360 }, run: async () => void (await app.briefings.generate('weekly', { deliver: true })) });
  s.register({ name: 'rollover', schedule: { kind: 'daily', time: () => '00:10', graceMin: 600 }, run: async () => void app.sweeps.rollover() });
  s.register({ name: 'conflict_sweep', schedule: { kind: 'interval', everyMs: 3600_000 }, run: async () => void (await app.sweeps.conflictSweep()) });
  s.register({ name: 'health_sweep', schedule: { kind: 'interval', everyMs: 5 * 60_000 }, run: async () => { await app.sweeps.healthSweep(); await reportHealth(app); } });
  s.register({ name: 'email_poll', schedule: { kind: 'interval', everyMs: 15 * 60_000 }, run: async () => void (await app.email.pollAll()) });
  s.register({
    name: 'routine_closeout',
    schedule: { kind: 'interval', everyMs: 3600_000 },
    run: async () => {
      app.routines.closeOutOverdue();
      const at = await app.routines.attention();
      for (const r of at.stillFit) {
        await app.notify.request({ agent: 'schedule', level: 'routine', eventType: 'routine_at_risk', title: `Does "${r.name}" still fit your week?`, body: `It has been missed ${r.misses} times in a row. Keep it, change the times, or pause it?`, dedupeKey: `routine:stillfit:${r.id}`, stateHash: String(r.misses) });
      }
    },
  });
  s.register({ name: 'pattern_learning', schedule: { kind: 'weekly', day: () => 'monday', time: () => '04:00', graceMin: 1440 }, run: async () => void app.patterns.run() });
  s.register({ name: 'flush_notifications', schedule: { kind: 'interval', everyMs: 60_000 }, run: async () => void (await app.notify.flushDue()) });
  s.register({
    name: 'housekeeping',
    schedule: { kind: 'daily', time: () => '03:30', graceMin: 600 },
    run: async () => { runRetention(app.db, app.clock, app.context, app.audit); app.notify.expireOld(); app.bus.prune(7); app.email.purge(); },
  });
  // a changed calendar is looked at soon, not only at the next hourly sweep
  app.bus.subscribe('calendar.changed', 'conflict_sweep', async () => void (await app.sweeps.onCalendarChanged()));
}
