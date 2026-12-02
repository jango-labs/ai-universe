import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayCall } from '../src/agents/scope.ts';
import { procedureSweep } from '../src/services/health/jobs.ts';
import { syncAll } from '../src/services/sync.ts';
import { HANDSHAKES } from '../src/core/handshake.ts';
import { makeHub } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const HEALTH = { agent: 'health', origin: 'user' as const };
const LOCAL = { agent: 'health', origin: 'user' as const, engine: 'local' as const };

async function world(): Promise<Hub> {
  const h = makeHub();
  h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  return h;
}
async function doIt(h: Hub, tool: string, args: unknown, ctx = LOCAL) {
  const r = await h.app.gateway.invoke(tool, args, ctx);
  assert.equal(r.status, 'pending_confirmation', `${tool}: ${JSON.stringify(r)}`);
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved', JSON.stringify(d));
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
  return (d as unknown as { result: { result: Record<string, any> } }).result.result;
}
const undo = async (h: Hub) => {
  const r = await h.app.gateway.invoke('undo_last', {}, { agent: 'schedule', origin: 'user' });
  assert.equal(r.status, 'pending_confirmation', JSON.stringify(r));
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved', JSON.stringify(d));
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
};
const open = (h: Hub) => h.app.tasks.list().filter((t) => t.status !== 'done' && t.status !== 'dropped');

test('"colonoscopy every 5 years, endoscopy every 7, remind me 6 months before": dates worked out, one reminder each, ahead of the date', async () => {
  const h = await world();
  try {
    const a = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, lastDoneOn: '2026-03-15' });
    assert.equal(a.plan.nextDue, '2031-03-15');
    assert.equal(a.plan.remindOn, '2030-09-15', 'six months ahead is the default');
    assert.equal(a.plan.every, '5 years');
    const b = await doIt(h, 'health_procedure_save', { name: 'Upper endoscopy', intervalYears: 7, lastDoneOn: '2025-11-30' });
    assert.equal(b.plan.nextDue, '2032-11-30');
    assert.equal(b.plan.remindOn, '2032-05-30');
    const tasks = open(h);
    assert.equal(tasks.length, 2);
    const col = tasks.find((t) => t.title.includes('Mar 2031'))!;
    assert.ok(col, 'the reminder names the month it is due');
    assert.match(h.app.tasks.get(col.id)!.due_at ?? '', /^2030-09-15/);
    // a second save of the same thing changes nothing twice
    const list = (await h.app.gateway.invoke('health_procedures_list', {}, LOCAL)) as unknown as { result: { plans: unknown[] } };
    assert.equal(list.result.plans.length, 2);
  } finally { h.cleanup(); }
});

test('the reminder and everything outside the Health file say nothing about the procedure unless the owner chose to', async () => {
  const h = await world();
  try {
    await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, lastDoneOn: '2026-03-15', notes: 'Dr. Rao, bring the list' });
    const t = open(h)[0]!;
    assert.equal(t.title, 'Book a health appointment (due Mar 2031)');
    assert.doesNotMatch(JSON.stringify(h.app.db.prepare('SELECT title, notes_summary, origin_ref FROM tasks').all()), /colonoscopy|Rao/i);
    assert.doesNotMatch(JSON.stringify(h.app.db.prepare('SELECT tool, target, accessed, proposed_action, action_performed, undo_info FROM audit_log').all()), /colonoscopy|Rao/i, 'the activity log holds ids only');
    assert.doesNotMatch(JSON.stringify(h.app.db.prepare('SELECT subject, payload FROM agent_messages').all()), /colonoscopy|Rao/i);
    // the name is stored encrypted in the Health file
    const raw = h.app.health.store.db.prepare('SELECT display, notes FROM procedure_plans').get() as { display: Uint8Array; notes: Uint8Array };
    assert.doesNotMatch(Buffer.from(raw.display).toString('latin1'), /Colonoscopy/);
    assert.doesNotMatch(Buffer.from(raw.notes).toString('latin1'), /Rao/);
    // only the owner's own choice puts the name on the reminder
    const id = (h.app.health.procedures.list()[0]!).planId;
    await doIt(h, 'health_procedure_save', { planId: id, showNameInReminder: true });
    assert.equal(open(h).length, 1, 'the same reminder is re-worded, not duplicated');
    assert.equal(open(h)[0]!.title, 'Book: Colonoscopy (due Mar 2031)');
  } finally { h.cleanup(); }
});

test('asking in plain terms: a date alone, an interval alone, both interval units, or a date in the future are refused plainly', async () => {
  const h = await world();
  try {
    const bad = async (args: Record<string, unknown>, re: RegExp) => { const r = (await h.app.gateway.invoke('health_procedure_save', args, LOCAL)) as unknown as { status: string; error?: string; message?: string }; assert.equal(r.status, 'denied', JSON.stringify(r)); assert.match(JSON.stringify(r), re); };
    await bad({ name: 'Colonoscopy', intervalYears: 5 }, /last had it|next due/);
    await bad({ name: 'Colonoscopy', lastDoneOn: '2026-03-15' }, /how often/);
    await bad({ name: 'Colonoscopy', intervalYears: 5, intervalMonths: 60, lastDoneOn: '2026-03-15' }, /not both/);
    await bad({ name: 'Colonoscopy', intervalYears: 5, lastDoneOn: '2027-03-15' }, /future/);
    await bad({ name: 'Colonoscopy', intervalYears: 5, lastDoneOn: 'March 2026' }, /date like/);
    await bad({ name: 'Colonoscopy', intervalYears: 5, lastDoneOn: '2026-03-15', phone: '555' }, /Unknown field/);
    await bad({ name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15', remindMonthsBefore: 99 }, /0 to 60/);
    assert.equal(h.app.health.procedures.list().length, 0);
    // a date alone is enough: "my next one is due in March 2031"
    const ok = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15', remindMonthsBefore: 3 });
    assert.equal(ok.plan.remindOn, '2030-12-15');
  } finally { h.cleanup(); }
});

test('already inside the warning window: the reminder is for today, not a date in the past', async () => {
  const h = await world();
  try {
    const r = await doIt(h, 'health_procedure_save', { name: 'Screening', intervalMonths: 18, nextDueOn: '2026-12-20' });
    assert.equal(r.plan.state, 'reminder_time');
    assert.match(h.app.tasks.get(open(h)[0]!.id)!.due_at ?? '', /^2026-10-02/);
  } finally { h.cleanup(); }
});

test('"I had it done": the date moves on by the interval, the old reminder is closed, a new one is made, and undo puts it all back', async () => {
  const h = await world();
  try {
    const a = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2026-12-20' });
    const id = a.plan.planId as string;
    const first = open(h)[0]!;
    h.clock.advanceHours(24 * 20);
    const d = await doIt(h, 'health_procedure_done', { planId: id, doneOn: '2026-10-20' });
    assert.equal(d.plan.lastDone, '2026-10-20');
    assert.equal(d.plan.nextDue, '2031-10-20');
    assert.equal(h.app.tasks.get(first.id)!.status, 'done', 'the old reminder is ticked off');
    assert.equal(open(h).length, 1);
    assert.match(open(h)[0]!.title, /Oct 2031/);
    await undo(h);
    const back = h.app.health.procedures.get(id);
    assert.equal(back.nextDue, '2026-12-20');
    assert.equal(back.lastDone, null);
    assert.equal(open(h).length, 1);
    assert.equal(open(h)[0]!.id, first.id, 'the original reminder is open again');
    assert.equal((await h.app.gateway.invoke('health_procedure_done', { planId: id, doneOn: '2027-01-01' }, LOCAL)).status, 'denied', 'not in the future');
  } finally { h.cleanup(); }
});

test('changing a date moves the one reminder; pausing removes it; undo of a change restores the old date and wording', async () => {
  const h = await world();
  try {
    const a = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15' });
    const id = a.plan.planId as string;
    const t0 = open(h)[0]!;
    await doIt(h, 'health_procedure_save', { planId: id, nextDueOn: '2031-09-15' });
    assert.equal(open(h).length, 1);
    assert.equal(open(h)[0]!.id, t0.id, 'the same reminder moved');
    assert.match(open(h)[0]!.title, /Sep 2031/);
    await undo(h);
    assert.match(open(h)[0]!.title, /Mar 2031/);
    assert.equal(h.app.health.procedures.get(id).nextDue, '2031-03-15');
    await doIt(h, 'health_procedure_save', { planId: id, status: 'paused' });
    assert.equal(open(h).length, 0, 'a paused schedule has no reminder');
    await undo(h);
    assert.equal(open(h).length, 1, 'and undo brings it back');
  } finally { h.cleanup(); }
});

test('removing a schedule always asks, removes its reminder, and can be undone', async () => {
  const h = await world();
  try {
    const a = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15' });
    const r = await h.app.gateway.invoke('health_procedure_delete', { planId: a.plan.planId }, LOCAL);
    assert.equal(r.status, 'pending_confirmation');
    await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    assert.equal(h.app.health.procedures.list().length, 0);
    assert.equal(open(h).length, 0);
    await undo(h);
    assert.equal(h.app.health.procedures.list().length, 1);
    assert.equal(open(h).length, 1);
  } finally { h.cleanup(); }
});

test('the owner can tick the reminder off without it coming back, and a new date makes a fresh one', async () => {
  const h = await world();
  try {
    const a = await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2026-12-20' });
    const id = a.plan.planId as string;
    const t = open(h)[0]!;
    await h.app.tasks.complete(t.id);
    await h.app.health.procedures.sync(id);
    assert.equal(open(h).length, 0, 'ticked off for this date: no second reminder');
    await h.app.health.procedures.save({ nextDueOn: '2027-03-01' }, id);
    assert.equal(open(h).length, 1, 'a new date gets a new reminder');
  } finally { h.cleanup(); }
});

test('the cloud AI is refused until the owner allows it; the local AI and the dashboard are not; nobody else can use these tools', async () => {
  const h = await world();
  try {
    const args = { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15' };
    const denied = await h.app.gateway.invoke('health_procedure_save', args, HEALTH);
    assert.equal(denied.status, 'denied');
    assert.match(JSON.stringify(denied), /switched off for the cloud AI/);
    assert.doesNotMatch(JSON.stringify(denied), /Colonoscopy/, 'the refusal says nothing about the request');
    assert.equal((await h.app.gateway.invoke('health_procedures_list', {}, HEALTH)).status, 'denied');
    h.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
    assert.equal((await h.app.gateway.invoke('health_procedure_save', args, HEALTH)).status, 'pending_confirmation');
    for (const agent of ['schedule', 'travel', 'admin', 'finance']) assert.equal(mayCall(agent, 'health_procedure_save'), false, agent);
    assert.equal(mayCall('health', 'health_procedure_save'), true);
    assert.equal(mayCall('health', 'tasks_create'), false, 'Health still cannot touch the task list directly');
  } finally { h.cleanup(); }
});

test('the daily check says, once and in generic words, when the reminder time has come and when the date has passed', async () => {
  const h = await world();
  try {
    await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2027-04-10' });
    assert.equal(await procedureSweep(h.app), 0, 'a long way off: nothing to say');
    h.clock.advanceHours(24 * 10); // 2026-10-12: six months before 2027-04-10 has come
    assert.equal(await procedureSweep(h.app), 1);
    assert.equal(await procedureSweep(h.app), 0, 'only once for this date');
    h.clock.advanceHours(24 * 190); // 2027-04-20: past the due date
    assert.equal(await procedureSweep(h.app), 1);
    const rows = h.app.db.prepare("SELECT event_type, title, body, state FROM notifications WHERE event_type LIKE 'health_procedure%'").all() as { event_type: string; title: string; body: string; state: string }[];
    assert.equal(rows.length, 2);
    for (const r of rows) {
      assert.doesNotMatch(`${r.title} ${r.body}`, /colonoscopy|\d/i, 'no name and no numbers');
      assert.notEqual(r.state, 'delivered_now');
    }
    assert.equal(h.push.sent.length + h.mac.sent.length, 0, 'never on the lock screen');
  } finally { h.cleanup(); }
});

test('the handshake with the Schedule agent is declared and is recorded when a reminder is made', async () => {
  const h = await world();
  try {
    assert.ok(HANDSHAKES.some((x) => x.id === 'health.procedures' && x.from === 'health' && x.to === 'schedule'));
    await doIt(h, 'health_procedure_save', { name: 'Colonoscopy', intervalYears: 5, nextDueOn: '2031-03-15' });
    const m = h.app.db.prepare("SELECT payload AS body FROM agent_messages WHERE subject = 'handshake:health.procedures'").all() as { body: string }[];
    assert.equal(m.length, 1);
    assert.doesNotMatch(m[0]!.body, /colonoscopy/i);
  } finally { h.cleanup(); }
});
