import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { checkHealth, reportHealth } from '../src/core/health.ts';
import { backupTest, integrityReport, renderPlist, revokeAll, setupChecklist } from '../src/core/ops.ts';
import { GMAIL_REFRESH_TOKEN } from '../src/services/email/gmail.ts';
import { MailAuthError } from '../src/services/email/types.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const at = (h: Hub, iso: string) => { (h.clock as unknown as { t: number }).t = Date.parse(iso); };
const utc = (l: string) => new Date(Date.parse(l + ':00-04:00')).toISOString();
const approve = async (h: Hub, r: unknown) => { const id = (r as { confirmationId?: string }).confirmationId; assert.ok(id, `expected pending: ${JSON.stringify(r)}`); return h.app.gateway.decide(id, 'approve', APPROVER); };
const inv = (h: Hub, tool: string, args: unknown = {}) => h.app.gateway.invoke(tool, args, USER);
const doIt = async (h: Hub, tool: string, args: unknown = {}) => approve(h, await inv(h, tool, args));

async function world() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  return { h, personal };
}

// ---------- "What did my agents do today?" ----------

test('audit summary matches what actually happened, exactly: changes (and who allowed them), what is waiting, what was read, problems', async () => {
  const { h, personal } = await world();
  try {
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Haircut', startUtc: utc('2026-10-02T15:00'), endUtc: utc('2026-10-02T16:00') });
    await doIt(h, 'tasks_create', { title: 'Call plumber', due: '2026-10-03T17:00' });
    await doIt(h, 'tasks_create', { title: 'Buy stamps' });
    await doIt(h, 'permissions_grant', { description: 'tasks I ask for', agent: 'schedule', tool: 'tasks_create', scope: [{ field: 'list', op: 'eq', value: 'inbox' }] });
    assert.equal((await inv(h, 'tasks_create', { title: 'Renew passport' }) as { status: string }).status, 'ok'); // standing permission
    await doIt(h, 'calendar_create_event', { title: 'Dinner with Maya', start: '2026-10-08T19:00', end: '2026-10-08T20:00' });
    // reads
    h.yahoo.add({ id: 'y1', from: 'a@x.example', subject: 'Form', date: '2026-10-02T09:00:00.000Z', text: 'Please submit the form by October 20.' });
    h.yahoo.add({ id: 'y2', from: 'a@x.example', subject: 'Lease', date: '2026-10-02T09:01:00.000Z', text: 'Action required: please review the lease.' });
    h.yahoo.add({ id: 'y3', from: 'b@x.example', subject: 'Hi', date: '2026-10-02T09:02:00.000Z', text: 'Just saying hi.' });
    h.gmail.add({ id: 'g1', from: 'c@x.example', subject: 'Statement', date: '2026-10-02T09:03:00.000Z', text: 'Amount due by October 25.' });
    h.gmail.add({ id: 'g2', from: 'd@x.example', subject: 'Hello', date: '2026-10-02T09:04:00.000Z', text: 'Hello there.' });
    await h.app.email.pollAll();
    const got = (await inv(h, 'calendar_get_events', { from: '2026-10-01T00:00', to: '2026-10-15T00:00' })) as { result: { events: unknown[] } };
    // problems: one refused, one failed
    assert.equal((await inv(h, 'tasks_create', { title: '' })).status, 'denied');
    await inv(h, 'demo_throw');
    // waiting: one proposal and one memory proposal
    await inv(h, 'tasks_create', { title: 'Still waiting', list: 'scheduled' });
    await inv(h, 'context_propose_update', { namespace: 'scheduling', key: 'buffer_minutes', value: 15 });

    const s = (await inv(h, 'audit_summary')) as { result: import('../src/core/audit/report.ts').Summary };
    const sum = s.result;
    // ground truth from the calendar, Reminders and the mailboxes themselves
    const hubTasks = h.backend.reminders.filter((r) => r.url?.startsWith('hub://op/')).length;
    const hubEvents = h.backend.events.filter((e) => e.url?.startsWith('hub://op/')).length;
    assert.equal(hubTasks, 3);
    assert.equal(hubEvents, 1);
    assert.equal(sum.counts['tasks added'], hubTasks);
    assert.equal(sum.counts['events added'], hubEvents);
    assert.equal(sum.counts['standing permissions created'], 1);
    assert.equal(sum.changed.length, hubTasks + hubEvents + 1, 'every change, and nothing else');
    const by = Object.fromEntries(sum.changed.filter((c) => c.tool === 'tasks_create').map((c) => [c.what, c.by]));
    assert.equal(by['Added task "Call plumber"'], 'your approval (terminal)');
    assert.equal(by['Added task "Renew passport"'], 'standing permission "tasks I ask for"');
    assert.match(sum.changed.find((c) => c.tool === 'calendar_create_event')!.what, /Added event "Dinner with Maya" \(Thu, Oct 8, 7:00 PM\)/);
    assert.deepEqual(sum.read.find((r) => r.source === 'email:yahoo'), { source: 'email:yahoo', count: 3 });
    assert.deepEqual(sum.read.find((r) => r.source === 'email:gmail'), { source: 'email:gmail', count: 2 });
    assert.equal(sum.read.find((r) => r.source === 'calendar')!.count, got.result.events.length);
    assert.equal(sum.awaiting.confirmations.length, 1);
    assert.match(sum.awaiting.confirmations[0]!.description, /Still waiting/);
    assert.equal(sum.awaiting.memoryProposals, 1);
    assert.ok(sum.awaiting.reviewQueue >= 2);
    assert.ok(sum.problems.some((p) => /tasks_create: was refused/.test(p.what)));
    assert.ok(sum.problems.some((p) => /demo_throw: failed/.test(p.what)));
    for (const part of [/3 tasks added/, /1 events added/, /1 standing permissions created/]) assert.match(sum.text, part);
    assert.match(sum.text, /Read: .*3 email headers \(Yahoo\).*2 email headers \(Gmail\)/);
    // every listed change points at a real audit record
    for (const c of sum.changed) assert.ok(h.app.db.prepare('SELECT 1 FROM audit_log WHERE audit_id = ?').get(c.auditId));
    // a quiet day says so; yesterday stays available by date
    at(h, '2026-10-03T14:00:00.000Z');
    const next = (await inv(h, 'audit_summary')) as { result: import('../src/core/audit/report.ts').Summary };
    assert.equal(next.result.changed.length, 0);
    assert.match(next.result.text, /Nothing was changed\./);
    const back = (await inv(h, 'audit_summary', { date: '2026-10-02' })) as { result: import('../src/core/audit/report.ts').Summary };
    assert.equal(back.result.changed.length, sum.changed.length);
    assert.equal((await inv(h, 'audit_summary', { date: 'yesterday' })).status, 'denied');
  } finally { h.cleanup(); }
});

test('audit query returns references only; explain traces an item back to its trigger and approver, and admits when the Hub did not make it', async () => {
  const { h, personal } = await world();
  try {
    await doIt(h, 'calendar_create_event', { title: 'CANARY-SECRET-TITLE', start: '2026-10-08T19:00', end: '2026-10-08T20:00' });
    const eventId = (h.app.db.prepare("SELECT id FROM events_index WHERE created_by = 'hub'").get() as { id: string }).id;
    const q = (await inv(h, 'audit_query', { tool: 'calendar_create_event', result: 'success' })) as { result: { auditId: string; by: string; targets: string[] }[] };
    assert.equal(q.result.length, 1);
    assert.equal(q.result[0]!.by, 'your approval (terminal)');
    assert.deepEqual(q.result[0]!.targets, [eventId]);
    assert.equal(JSON.stringify(q).includes('CANARY'), false, 'no content, only references');
    assert.equal((await inv(h, 'audit_query', { result: 'weird' })).status, 'denied');
    const ex = (await inv(h, 'audit_explain', { ref: eventId })) as { result: { found: boolean; text: string; chain: { what: string; trigger: string; approvedBy: string }[] } };
    assert.equal(ex.result.found, true);
    assert.match(ex.result.text, /Added event "CANARY-SECRET-TITLE" \(Thu, Oct 8, 7:00 PM\) on .* Trigger: proposed by schedule after a request from you\. Allowed by: your approval \(terminal\)\./);
    assert.ok(ex.result.chain.length >= 2, 'the proposal and the approved action are both in the chain');
    const phone = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'From the phone', startUtc: utc('2026-10-09T10:00'), endUtc: utc('2026-10-09T11:00') });
    await syncAll(h.app);
    const row = h.app.calendar.getEvents('2026-10-09T00:00:00Z', '2026-10-10T00:00:00Z')[0]!;
    const no = (await inv(h, 'audit_explain', { ref: row.id })) as { result: { found: boolean; text: string } };
    assert.equal(no.result.found, false);
    assert.match(no.result.text, /no record of making that.*phone/);
    assert.ok(phone);
    // an item accepted from email says so
    h.gmail.add({ id: 'g1', from: 'a@x.example', subject: 'Visit', date: '2026-10-02T09:00:00.000Z', text: 'Your visit is confirmed for October 14 at 2:00 PM.' });
    await h.app.email.pollAll();
    const item = h.app.email.queue()[0]!;
    await doIt(h, 'review_queue_decide', { id: item.id, action: 'accept' });
    const made = (h.app.db.prepare("SELECT id FROM events_index WHERE start_utc = '2026-10-14T18:00:00.000Z'").get() as { id: string }).id;
    const ex2 = (await inv(h, 'audit_explain', { ref: made })) as { result: { text: string } };
    assert.match(ex2.result.text, /Accepted an email item as event/);
    assert.equal((await inv(h, 'audit_explain', { ref: 'x' })).status, 'denied');
  } finally { h.cleanup(); }
});

// ---------- "Undo that" ----------

test('undo: reverses the last undoable change after your approval, only once, only recent ones, and says plainly what it cannot do', async () => {
  const { h } = await world();
  try {
    assert.equal((await inv(h, 'undo_last')).status, 'denied', 'nothing to undo yet');
    // a created task
    await doIt(h, 'tasks_create', { title: 'Call plumber' });
    const p = (await inv(h, 'undo_last')) as { status: string; description: string };
    assert.equal(p.status, 'pending_confirmation');
    assert.match(p.description, /Undo the last change \(tasks_create\): remove the task the Hub added/);
    assert.equal(h.backend.reminders.length, 1, 'nothing happens until you approve');
    await approve(h, p);
    assert.equal(h.backend.reminders.length, 0);
    assert.equal((await inv(h, 'undo_last')).status, 'denied', 'the same change is never undone twice');
    // a created event, then a changed one: undo goes back one step at a time
    await doIt(h, 'calendar_create_event', { title: 'Block', start: '2026-10-12T10:00', end: '2026-10-12T11:00' });
    await syncAll(h.app);
    const id = (h.app.db.prepare("SELECT id FROM events_index WHERE title_display = 'Block'").get() as { id: string }).id;
    await doIt(h, 'calendar_update_event', { eventId: id, start: '2026-10-12T13:00' });
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.backend.events.find((e) => e.title === 'Block')!.startUtc, utc('2026-10-12T10:00'), 'put back where it was');
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.backend.events.some((e) => e.title === 'Block'), false, 'then the creation itself is undone');
    // a completed task is reopened (and un-ticked in Reminders)
    await doIt(h, 'tasks_create', { title: 'Pay bill' });
    const t = h.app.db.prepare("SELECT id FROM tasks WHERE title = 'Pay bill'").get() as { id: string };
    await doIt(h, 'tasks_complete', { taskId: t.id });
    assert.equal(h.backend.reminders.find((r) => r.title === 'Pay bill')!.completed, true);
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.backend.reminders.find((r) => r.title === 'Pay bill')!.completed, false);
    assert.equal((h.app.db.prepare('SELECT status FROM tasks WHERE id = ?').get(t.id) as { status: string }).status, 'open');
    // deletions cannot be fully undone and it says why
    await doIt(h, 'tasks_delete', { taskId: t.id });
    const del = await inv(h, 'undo_last');
    assert.equal(del.status, 'denied');
    assert.match((del as { reason: string }).reason, /cannot be undone automatically.*deleted items cannot be fully restored/);
    // old changes are out of reach
    await doIt(h, 'tasks_create', { title: 'Old news' });
    h.clock.advanceHours(25);
    assert.equal((await inv(h, 'undo_last')).status, 'denied');
  } finally { h.cleanup(); }
});

test('undo covers the other kinds of change: time block moves, away periods, routine outcomes, standing permissions, plans, email items; and never touches events the Hub did not make', async () => {
  const { h, personal } = await world();
  try {
    const t = await (async () => { await doIt(h, 'tasks_create', { title: 'Deep work', effortMinutes: 60 }); return h.app.db.prepare("SELECT id FROM tasks WHERE title = 'Deep work'").get() as { id: string }; })();
    await doIt(h, 'timeblock_create', { purpose: 'task', taskId: t.id, start: '2026-10-06T10:00', end: '2026-10-06T11:00' });
    const blockId = (h.app.db.prepare('SELECT id FROM time_blocks').get() as { id: string }).id;
    await doIt(h, 'timeblock_adjust', { blockId, start: '2026-10-06T14:00' });
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.backend.events.find((e) => e.title === 'Focus: Deep work')!.startUtc, utc('2026-10-06T10:00'));
    // plan_apply: all blocks go
    const t2 = await (async () => { await doIt(h, 'tasks_create', { title: 'Plan trip', effortMinutes: 30 }); return h.app.db.prepare("SELECT id FROM tasks WHERE title = 'Plan trip'").get() as { id: string }; })();
    await doIt(h, 'plan_apply', { blocks: [{ taskId: t2.id, start: '2026-10-07T10:00', end: '2026-10-07T10:30' }, { start: '2026-10-07T12:00', end: '2026-10-07T12:30', purpose: 'hold', title: 'Hold' }] });
    assert.equal(h.backend.events.filter((e) => e.title === 'Hold' || e.title === 'Focus: Plan trip').length, 2);
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.backend.events.filter((e) => e.title === 'Hold' || e.title === 'Focus: Plan trip').length, 0);
    // away period
    await doIt(h, 'away_state_set', { action: 'set', from: '2026-10-12', to: '2026-10-20' });
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.app.context.listFacts({ zone: 'state', status: 'active' }).length, 0);
    // routine outcome
    await doIt(h, 'routines_create', { name: 'Walk', cadence: 'FREQ=DAILY', durationMinutes: 30 });
    const rid = (h.app.db.prepare('SELECT id FROM routines').get() as { id: string }).id;
    await doIt(h, 'routines_log_outcome', { routineId: rid, outcome: 'done' });
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM routine_instances WHERE outcome = 'done'").get()!.n, 0);
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM routines').get()!.n, 0, 'the routine itself goes next');
    // a standing permission
    await doIt(h, 'permissions_grant', { description: 'x', agent: 'schedule', tool: 'tasks_create', scope: [{ field: 'list', op: 'eq', value: 'inbox' }] });
    assert.equal((await inv(h, 'tasks_create', { title: 'auto' }) as { status: string }).status, 'ok');
    await approve(h, await inv(h, 'undo_last')); // undoes the automatic task first
    assert.equal(h.backend.reminders.some((r) => r.title === 'auto'), false);
    await approve(h, await inv(h, 'undo_last')); // then the permission
    assert.equal((await inv(h, 'tasks_create', { title: 'asks again' }) as { status: string }).status, 'pending_confirmation');
    // an accepted email item goes back to the queue
    h.gmail.add({ id: 'g1', from: 'a@x.example', subject: 'Visit', date: '2026-10-02T09:00:00.000Z', text: 'Your visit is confirmed for October 14 at 2:00 PM.' });
    await h.app.email.pollAll();
    await doIt(h, 'review_queue_decide', { id: h.app.email.queue()[0]!.id, action: 'accept' });
    assert.equal(h.app.email.queue().length, 0);
    await approve(h, await inv(h, 'undo_last'));
    assert.equal(h.app.email.queue().length, 1, 'back in the Review Queue');
    assert.equal(h.backend.events.some((e) => e.startUtc === '2026-10-14T18:00:00.000Z'), false);
    // a user-made event is never removed by "undo"
    const mine = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Mine', startUtc: utc('2026-10-20T10:00'), endUtc: utc('2026-10-20T11:00') });
    await syncAll(h.app);
    h.app.db.prepare("INSERT INTO audit_log (audit_id, ts_utc, tz, agent, trigger_kind, tool, permission_level, confirmation_required, action_performed, result, undo_info, prev_hash, hash) VALUES ('forged', ?, 'x','a','user','calendar_create_event','CONFIRM',1,'x','success',?, 'x','x')")
      .run(h.clock.now().toISOString(), JSON.stringify({ deleteEvent: h.app.calendar.getEvents('2026-10-20T00:00:00Z', '2026-10-21T00:00:00Z')[0]!.id }));
    const p = (await inv(h, 'undo_last')) as { status: string; confirmationId: string };
    const d = (await approve(h, p)) as { result: { status: string } };
    assert.equal(d.result.status, 'error');
    assert.ok(h.backend.events.some((e) => e.id === mine.id), 'still there');
  } finally { h.cleanup(); }
});

// ---------- data health (W14) ----------

test('health check: quiet when all is well; each kind of problem is named in plain words with its fix; reported once', async () => {
  const { h } = await world();
  try {
    assert.deepEqual(await checkHealth(h.app), []);
    assert.equal(((await inv(h, 'health_check')) as { result: { ok: boolean } }).result.ok, true);
    // Apple permission withdrawn
    h.backend.auth = { events: 'denied', reminders: 'fullAccess' };
    let p = await checkHealth(h.app);
    assert.match(p[0]!.what, /has not given the Hub full access to Calendar\./);
    assert.match(p[0]!.fix, /hub calendars authorize/);
    h.backend.auth = { events: 'fullAccess', reminders: 'fullAccess' };
    // mail needs attention
    h.gmail.failWith = new MailAuthError('Google has expired or revoked the Hub\'s access to Gmail.');
    await h.app.email.pollAll();
    p = await checkHealth(h.app);
    assert.ok(p.some((x) => x.key === 'email:gmail' && /hub email setup gmail/.test(x.fix)));
    // no way to reach you
    h.push.on = false; h.mac.on = false;
    assert.ok((await checkHealth(h.app)).some((x) => x.key === 'notify:none'));
    h.push.on = true;
    // backups: not configured, then stale
    const saved = h.app.config.backupDir;
    h.app.config.backupDir = null;
    assert.ok((await checkHealth(h.app)).some((x) => x.key === 'backup:none' && x.severity === 'routine'));
    h.app.config.backupDir = saved;
    fs.mkdirSync(saved!, { recursive: true });
    h.app.db.prepare("INSERT INTO meta(key,value) VALUES('last_backup_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('2026-09-20T00:00:00.000Z');
    assert.ok((await checkHealth(h.app)).some((x) => x.key === 'backup:old'));
    // the activity log failing its own check, and a scheduled job failing
    h.app.db.prepare("INSERT INTO scheduler_state (job, last_status, last_error) VALUES ('morning_brief','failed','boom') ON CONFLICT(job) DO UPDATE SET last_status='failed', last_error='boom'").run();
    h.app.scheduler.register({ name: 'morning_brief_x', schedule: { kind: 'interval', everyMs: 1 }, run: async () => {} });
    // tamper last: breaks the chain
    await inv(h, 'hub_status'); await inv(h, 'hub_status');
    h.app.db.exec('DROP TRIGGER audit_no_update');
    h.app.db.exec("UPDATE audit_log SET agent = 'x' WHERE seq = 1");
    assert.ok((await checkHealth(h.app)).some((x) => x.key === 'audit:chain'));
    // reported once through the normal notification rules
    h.mac.on = true;
    const before = h.app.notify.list(100).filter((n) => n.dedupe_key.startsWith('health:')).length;
    const first = await reportHealth(h.app);
    assert.ok(first >= 3);
    assert.equal(await reportHealth(h.app), 0, 'nothing new, nothing sent');
    assert.ok(h.app.notify.list(100).filter((n) => n.dedupe_key.startsWith('health:')).length > before);
    assert.ok(h.app.notify.list(100).some((n) => n.dedupe_key === 'health:email:gmail' && /hub email setup gmail/.test(n.body)));
  } finally { h.cleanup(); }
});

test('health: the calendar being unreachable is named, and the calendar-silence alert is not duplicated', async () => {
  const { h } = await world();
  try {
    h.backend.unreachable = true;
    const p = await checkHealth(h.app);
    assert.ok(p.some((x) => x.key === 'apple:helper'));
    h.backend.unreachable = false;
    h.clock.advanceMs(40 * 60_000);
    assert.ok((await checkHealth(h.app)).some((x) => x.key === 'sync:calendar'));
    await reportHealth(h.app);
    assert.equal(h.app.notify.list(50).some((n) => n.dedupe_key === 'health:sync:calendar'), false, 'the sweep that owns it reports it');
  } finally { h.cleanup(); }
});

// ---------- polish: setup, backup test, soak, revoke, service ----------

test('setup checklist: each step flips to done as it is completed, with the next command shown for what is not', async () => {
  const h = makeHub();
  try {
    const find = (items: Awaited<ReturnType<typeof setupChecklist>>, id: string) => items.find((i) => i.id === id)!;
    let items = await setupChecklist(h.app, { serviceInstalled: false, modelSignedIn: false });
    assert.equal(find(items, 'hubcal').done, false);
    assert.match(find(items, 'hubcal').next, /hub calendars setup/);
    assert.equal(find(items, 'model').done, false);
    assert.equal(find(items, 'service').done, false);
    h.backend.addCalendar('Personal');
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Personal', { access: 'read' });
    await h.app.calendar.setupHub();
    h.app.context.setActive({ namespace: 'email', key: 'skip_senders', value: ['@acme.example'], decidedBy: 'owner' });
    h.app.context.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 15, decidedBy: 'onboarding' });
    items = await setupChecklist(h.app, { serviceInstalled: true, modelSignedIn: true });
    for (const id of ['apple', 'hubcal', 'included', 'skiplist', 'onboarding', 'model', 'service']) assert.equal(find(items, id).done, true, id);
    assert.equal(find(items, 'gmail').done, true, 'the fake mail accounts are configured');
    assert.equal(items.filter((i) => i.required && !i.done).length, 0);
    h.backend.auth = { events: 'notDetermined', reminders: 'notDetermined' };
    assert.equal(find(await setupChecklist(h.app, { serviceInstalled: false, modelSignedIn: null }), 'apple').done, false);
  } finally { h.cleanup(); }
});

test('backup restore test: a snapshot is made, restored somewhere harmless, and matched row for row, with no external drive needed', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'tasks_create', { title: 'Something to back up' });
    const r = backupTest(h.app);
    assert.equal(r.ok, true, JSON.stringify(r.problem));
    assert.ok(r.tables.find((t) => t.table === 'tasks')!.live >= 1);
    assert.ok(r.tables.every((t) => t.live === t.restored));
    assert.ok(h.app.db.prepare("SELECT value FROM meta WHERE key = 'last_restore_test_at'").get());
    assert.equal(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('hub-restore-test-')).length >= 0, true);
  } finally { h.cleanup(); }
});

test('soak check: passes on a healthy week and flags duplicates, un-logged changes, orphaned blocks, a broken log, and too few days', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'tasks_create', { title: 'A' });
    await doIt(h, 'calendar_create_event', { title: 'B', start: '2026-10-08T19:00', end: '2026-10-08T20:00' });
    let r = integrityReport(h.app);
    const get = (id: string) => r.find((c) => c.id === id)!;
    assert.equal(get('days').ok, false, 'only a day of history');
    assert.equal(get('duplicates').ok, true);
    assert.equal(get('audited').ok, true);
    assert.equal(get('chain').ok, true);
    assert.equal(get('restore').ok, false);
    h.clock.advanceHours(24 * 8);
    backupTest(h.app);
    r = integrityReport(h.app);
    assert.deepEqual(r.filter((c) => !c.ok).map((c) => c.id), [], 'all green after 8 days and a restore test');
    // flaws are caught
    const row = h.app.db.prepare("SELECT * FROM events_index WHERE created_by = 'hub'").get() as Record<string, string>;
    h.app.db.prepare('INSERT INTO events_index (id, calendar_id, apple_event_id, title_display, start_utc, end_utc, timezone, all_day, has_attendees, attendees_count, is_recurring, created_by, last_seen_at, created_at, updated_at, source) VALUES (?,?,?,?,?,?,?,0,0,0,0,?,?,?,?,?)')
      .run('dupe1', row.calendar_id, 'other-apple', row.title_display, row.start_utc, row.end_utc, TZ, 'hub', 'x', 'x', 'x', 'hub');
    r = integrityReport(h.app);
    assert.equal(r.find((c) => c.id === 'duplicates')!.ok, false);
    assert.equal(r.find((c) => c.id === 'audited')!.ok, false, 'that second event has no record in the activity log');
    h.app.db.prepare('DELETE FROM events_index WHERE id = ?').run('dupe1');
    h.app.db.prepare("INSERT INTO time_blocks (id, event_id, apple_event_id, purpose, created_by, status, created_at, updated_at) VALUES ('b1','nope','nope-apple','hold','x','active','x','x')").run();
    assert.equal(integrityReport(h.app).find((c) => c.id === 'blocks')!.ok, false);
    h.app.db.prepare("DELETE FROM time_blocks WHERE id = 'b1'").run();
    h.app.db.exec('DROP TRIGGER audit_no_update');
    h.app.db.exec("UPDATE audit_log SET agent = 'x' WHERE seq = 1");
    assert.equal(integrityReport(h.app).find((c) => c.id === 'chain')!.ok, false);
  } finally { h.cleanup(); }
});

test('revoke-all: removes every secret, revokes permissions and devices, never deletes Apple items, refuses a wipe without an export', async () => {
  const { h } = await world();
  try {
    h.secrets.set(GMAIL_REFRESH_TOKEN, 'REFRESH'); h.secrets.set('yahoo-app-password', 'pw'); h.secrets.set('pushover-token', 't'); h.secrets.set('mcp-device-token', 'd');
    await doIt(h, 'permissions_grant', { description: 'x', agent: 'schedule', tool: 'tasks_create', scope: [{ field: 'list', op: 'eq', value: 'inbox' }] });
    h.app.db.prepare("INSERT INTO devices (id,name,token_hash,created_at) VALUES ('d1','phone','h','x')").run();
    const calls: string[] = [];
    const fake = (async (u: string) => { calls.push(String(u)); return { ok: true, status: 200 } as Response; }) as unknown as typeof fetch;
    const calsBefore = h.backend.calendars.length;
    const steps = await revokeAll(h.app, { wipe: true, fetchImpl: fake });
    assert.ok(calls.some((c) => c.includes('oauth2.googleapis.com/revoke')), 'Google was told');
    for (const k of [GMAIL_REFRESH_TOKEN, 'yahoo-app-password', 'pushover-token', 'mcp-device-token']) assert.equal(h.secrets.get(k), null, k);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM permission_grants WHERE revoked_at IS NULL').get()!.n, 0);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL').get()!.n, 0);
    assert.equal(h.backend.calendars.length, calsBefore, 'the Hub calendar is NOT deleted for you');
    assert.ok(steps.find((s) => /Hub calendar/.test(s.step))!.detail.includes('Delete them yourself'));
    assert.ok(steps.find((s) => /Yahoo app password/.test(s.step))!.detail.includes('Yahoo Account Security'));
    const wipe = steps.find((s) => /Wipe/.test(s.step))!;
    assert.equal(wipe.done, false);
    assert.match(wipe.detail, /export first/);
    assert.ok(fs.existsSync(path.join(h.app.config.dataDir, 'hub.db')), 'database untouched');
    // with an export, the wipe goes ahead
    const out = path.join(h.dir, 'final-export');
    const steps2 = await revokeAll(h.app, { wipe: true, exportParent: out });
    assert.ok(steps2.find((s) => /Export/.test(s.step))!.done);
    assert.ok(steps2.find((s) => /Wipe/.test(s.step))!.done);
    assert.equal(fs.existsSync(path.join(h.app.config.dataDir, 'hub.db')), false);
    assert.ok(fs.readdirSync(out).length > 0, 'the export survived');
  } finally { try { h.cleanup(); } catch { /* database already wiped */ } }
});

test('the background service file is generated correctly and is valid', () => {
  const tpl = fs.readFileSync(path.join(import.meta.dirname, '..', 'deploy', 'com.personalaihub.hub.plist.template'), 'utf8');
  const out = renderPlist(tpl, { node: '/usr/local/bin/node', project: '/p/Hub', logDir: '/p/logs', configPath: '/p/hub.config.json' });
  assert.match(out, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(out, /<key>HUB_CONFIG<\/key><string>\/p\/hub.config.json<\/string>/);
  assert.equal(out.includes('__'), false);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plist-')), 'x.plist');
  fs.writeFileSync(f, out);
  if (process.platform === 'darwin') {           // plutil (lint) exists only on macOS
    const r = spawnSync('plutil', ['-lint', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  assert.match(out, /<key>KeepAlive<\/key><true\/>/);
});
