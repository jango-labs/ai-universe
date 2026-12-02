import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, USER } from './helpers.ts';

const APPROVER = { channel: 'cli' as const, name: 'owner' };

test('READ runs immediately and is audited', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('demo_read', { note: 'hi' }, USER);
    assert.equal(r.status, 'ok');
    assert.deepEqual(h.sink.ran, ['demo_read']);
    assert.equal(h.app.audit.recent(1)[0]!.result, 'success');
  } finally { h.cleanup(); }
});

test('PREPARE stores a draft and has no external effect', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('demo_prepare', { note: 'x' }, USER);
    assert.equal(r.status, 'prepared');
    const n = h.app.db.prepare('SELECT COUNT(*) AS n FROM drafts').get() as { n: number };
    assert.equal(n.n, 1);
  } finally { h.cleanup(); }
});

test('DISABLED tools never run', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('demo_disabled', {}, USER);
    assert.equal(r.status, 'denied');
    assert.equal(h.sink.ran.length, 0);
  } finally { h.cleanup(); }
});

test('unknown tool is denied and audited', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('does_not_exist', {}, USER);
    assert.equal(r.status, 'denied');
    assert.equal(h.app.audit.recent(1)[0]!.result, 'denied');
  } finally { h.cleanup(); }
});

test('CONFIRM creates a pending item; nothing runs until approved; approval runs once', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER);
    assert.equal(r.status, 'pending_confirmation');
    assert.equal(h.sink.ran.length, 0);
    const id = (r as { confirmationId: string }).confirmationId;
    const d = await h.app.gateway.decide(id, 'approve', APPROVER);
    assert.equal(d.status, 'approved');
    assert.deepEqual(h.sink.ran, ['demo_confirm']);
    const again = await h.app.gateway.decide(id, 'approve', APPROVER);
    assert.equal(again.status, 'not_pending');
    assert.equal(h.sink.ran.length, 1);
  } finally { h.cleanup(); }
});

test('rejecting a confirmation runs nothing', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)) as { confirmationId: string };
    assert.equal((await h.app.gateway.decide(r.confirmationId, 'reject', APPROVER)).status, 'rejected');
    assert.equal(h.sink.ran.length, 0);
  } finally { h.cleanup(); }
});

test('confirmation expires after 24h', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)) as { confirmationId: string };
    h.clock.advanceHours(25);
    const d = await h.app.gateway.decide(r.confirmationId, 'approve', APPROVER);
    assert.equal(d.status, 'expired');
    assert.equal(h.sink.ran.length, 0);
  } finally { h.cleanup(); }
});

test('confirmation is invalidated if the underlying data changed', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)) as { confirmationId: string };
    h.sink.dataVersion++;
    const d = await h.app.gateway.decide(r.confirmationId, 'approve', APPROVER);
    assert.equal(d.status, 'invalidated');
    assert.equal(h.sink.ran.length, 0);
  } finally { h.cleanup(); }
});

test('the AI tool channel cannot approve: bad channels are refused', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)) as { confirmationId: string };
    const d = await h.app.gateway.decide(r.confirmationId, 'approve', { channel: 'mcp' as never, name: 'model' });
    assert.equal(d.status, 'refused');
    assert.equal(h.sink.ran.length, 0);
    // and there is no tool that approves
    assert.equal(h.app.registry.get('confirmations_decide'), undefined);
  } finally { h.cleanup(); }
});

async function makeGrant(h: ReturnType<typeof makeHub>, scope: unknown, extra: Record<string, unknown> = {}): Promise<string> {
  const r = (await h.app.gateway.invoke(
    'permissions_grant',
    { description: 'demo grant', agent: 'schedule', tool: 'demo_confirm', scope, ...extra },
    USER,
  )) as { confirmationId: string };
  const d = await h.app.gateway.decide(r.confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved');
  const res = (d as { result: { result: { grantId: string } } }).result;
  return res.result.grantId;
}

test('standing grant executes only inside its scope', async () => {
  const h = makeHub();
  try {
    const gid = await makeGrant(h, [{ field: 'calendar', op: 'eq', value: 'Hub' }, { field: 'hasAttendees', op: 'absent' }]);
    const ok = await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER);
    assert.equal(ok.status, 'ok');
    assert.equal((ok as { viaGrant?: string }).viaGrant, gid);
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Personal' }, USER)).status, 'pending_confirmation');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub', attendees: ['p'] }, USER)).status, 'pending_confirmation');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, { agent: 'other', origin: 'user' })).status, 'pending_confirmation');
    const row = h.app.audit.recent(50).find((r) => r.standing_permission_id === gid);
    assert.ok(row, 'use of the grant is audited with the grant id');
  } finally { h.cleanup(); }
});

test('standing grant respects expiry, daily cap and revocation', async () => {
  const h = makeHub();
  try {
    const gid = await makeGrant(h, [{ field: 'calendar', op: 'eq', value: 'Hub' }], { maxPerDay: 2, expiresAt: '2026-10-03T00:00:00.000Z' });
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'ok');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'ok');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'pending_confirmation', 'cap reached');
    h.clock.advanceHours(30); // new day, but past expiry
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'pending_confirmation', 'expired');
    const gid2 = await makeGrant(h, [{ field: 'calendar', op: 'eq', value: 'Hub' }]);
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'ok');
    const rev = (await h.app.gateway.invoke('permissions_revoke', { grantId: gid2 }, USER)) as { confirmationId: string };
    await h.app.gateway.decide(rev.confirmationId, 'approve', APPROVER);
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'pending_confirmation', 'revoked');
    assert.ok(gid);
  } finally { h.cleanup(); }
});

test('ALWAYS-confirm tools can never become standing permissions', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke(
      'permissions_grant',
      { description: 'bad', agent: 'schedule', tool: 'demo_confirm_always', scope: [{ field: 'what', op: 'eq', value: 'x' }] },
      USER,
    )) as { confirmationId: string };
    const d = await h.app.gateway.decide(r.confirmationId, 'approve', APPROVER);
    assert.equal(d.status, 'approved');
    assert.equal((d as { result: { status: string } }).result.status, 'error', 'grant creation is rejected even after approval');
    assert.equal((await h.app.gateway.invoke('demo_confirm_always', { what: 'x' }, USER)).status, 'pending_confirmation');
  } finally { h.cleanup(); }
});

test('grants cannot be created without an approved confirmation, or with an empty (broad) scope', async () => {
  const h = makeHub();
  try {
    const { createGrant } = await import('../src/core/permissions/grants.ts');
    assert.throws(() => createGrant(h.app.db, h.clock, h.app.registry, { description: 'x', agent: 'schedule', tool: 'demo_confirm', scope: [{ field: 'calendar', op: 'eq', value: 'Hub' }], createdByConfirmationId: 'nope' }), /approved confirmation/);
    const r = (await h.app.gateway.invoke('permissions_grant', { description: 'broad', agent: 'schedule', tool: 'demo_confirm', scope: [] }, USER)) as { confirmationId: string };
    const d = await h.app.gateway.decide(r.confirmationId, 'approve', APPROVER);
    assert.equal((d as { result: { status: string } }).result.status, 'error');
  } finally { h.cleanup(); }
});

test('email-originated or tainted calls always need confirmation, even with a matching grant', async () => {
  const h = makeHub();
  try {
    await makeGrant(h, [{ field: 'calendar', op: 'eq', value: 'Hub' }]);
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)).status, 'ok');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, { agent: 'schedule', origin: 'email' })).status, 'pending_confirmation');
    assert.equal((await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, { agent: 'schedule', origin: 'user', tainted: true })).status, 'pending_confirmation');
  } finally { h.cleanup(); }
});

test('audit row is written by the Gateway even when the tool throws', async () => {
  const h = makeHub();
  try {
    const r = await h.app.gateway.invoke('demo_throw', {}, USER);
    assert.equal(r.status, 'error');
    const last = h.app.audit.recent(1)[0]!;
    assert.equal(last.result, 'failed');
    assert.equal(last.tool, 'demo_throw');
  } finally { h.cleanup(); }
});

test('audit log is append-only and tamper-evident', async () => {
  const h = makeHub();
  try {
    await h.app.gateway.invoke('demo_read', {}, USER);
    await h.app.gateway.invoke('demo_read', {}, USER);
    assert.equal(h.app.audit.verifyChain().ok, true);
    assert.throws(() => h.app.db.exec("UPDATE audit_log SET agent='evil'"), /append-only/);
    assert.throws(() => h.app.db.exec('DELETE FROM audit_log'), /append-only/);
    // An attacker who drops the triggers and edits a row is still detected.
    h.app.db.exec('DROP TRIGGER audit_no_update');
    h.app.db.exec("UPDATE audit_log SET result='success', tool='demo_x' WHERE seq=1");
    const v = h.app.audit.verifyChain();
    assert.equal(v.ok, false);
    assert.equal(v.brokenAtSeq, 1);
  } finally { h.cleanup(); }
});

test('hub_status works and reports healthy', async () => {
  const h = makeHub();
  try {
    const r = (await h.app.gateway.invoke('hub_status', {}, USER)) as { result: { ok: boolean; schemaVersion: number } };
    assert.equal(r.result.ok, true);
    assert.equal(r.result.schemaVersion, 13);
  } finally { h.cleanup(); }
});
