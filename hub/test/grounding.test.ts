import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeOrchestrator } from '../src/app.ts';
import { text, toolUse } from '../src/core/model/index.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { corpusOf, ungroundedNames } from '../src/core/orchestrator/grounding.ts';
import { makeHub } from './helpers.ts';

const corp = (...parts: string[]): string => corpusOf('', [{ role: 'user', content: parts.map((p) => text(p)) }]);

test('names the answer invents are found; names from the data, dates, headings and plain sentences are not', () => {
  const data = corp('{"title":"United status match offer ends","from":"offers@united.com","subject":"Your United Airlines status match"}', 'When does my United Airlines status match end?', 'Orange Theory - Weekdays Mon Tue Thu 6:30 PM');
  assert.deepEqual(ungroundedNames('Your United Airlines status match ends October 15.', data), []);
  assert.deepEqual(ungroundedNames('Your **Orange Theory** classes are on Monday, Tuesday and Thursday. Here Is the list.', data), []);
  // the mix-up: two companies that share a word
  assert.deepEqual(ungroundedNames('Your United Electric Company bill is due October 15.', data), ['United Electric Company']);
  assert.deepEqual(ungroundedNames('Your **United Electric Company** payment is due.', data), ['United Electric Company'], 'bold text is read through');
  assert.deepEqual(ungroundedNames('See [Delta Air Lines](https://example.com) for details.', data), ['Delta Air Lines']);
  // ordinary words at the start of a sentence, weekdays, months, times, and this program\'s own words are never claims
  for (const ok of ['Next Monday, October 12 at 6:30 PM you have Orange Theory.', 'Based on your Hub Calendar, nothing else is booked. Please Note the times.', 'This Week You Have Nothing.', 'Tuesday, Oct 6 is free.', 'No Orange Theory class is booked.']) assert.deepEqual(ungroundedNames(ok, data), [], ok);
  assert.deepEqual(ungroundedNames('', data), []);
  assert.deepEqual(ungroundedNames('A single Word is not a claim.', data), []);
});

const world = () => { const h = makeHub(); return h; };

test('an answer that names something it was never given is corrected once; if it is fixed, the owner sees the corrected answer', async () => {
  const h = world();
  try {
    h.app.db.prepare("INSERT INTO review_queue (id, kind, subtype, account, message_refs, snippet, snippet_expires_at, extracted_fields, confidence, suggested_action, state, suspicious, flags, fingerprint, trusted_sender, sensitivity, created_at, updated_at) VALUES ('11111111-1111-4111-8111-111111111111','deadline',NULL,'yahoo','[]','x',NULL,?,0.7,'hold','new',0,'[]','f',0,'general',?,?)")
      .run(JSON.stringify({ title: 'United status match offer ends', date: '2026-10-15', time: null, endTime: null, place: null, evidence: 'through October 15' }), h.clock.now().toISOString(), h.clock.now().toISOString());
    const model = new ScriptedModel([
      [toolUse('review_queue_list', {})],
      [text('Your United Electric Company bill is due October 15.')],
      [text('The United status match offer ends on October 15, 2026.')], // the corrected answer
    ]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('When does my United offer end?');
    assert.equal(r.result!.final, 'The United status match offer ends on October 15, 2026.');
    assert.deepEqual(r.result!.ungrounded, []);
    assert.equal(model.requests.length, 3, 'one extra question to the model, no more');
    assert.match(JSON.stringify(model.requests[2]!.messages), /\\"United Electric Company\\", which does not appear anywhere/);
    assert.equal(model.requests[2]!.tools.length, 0, 'the correction cannot call tools');
  } finally { h.cleanup(); }
});

test('if the model keeps naming something it was never given, the answer says so plainly and nothing else changes', async () => {
  const h = world();
  try {
    const model = new ScriptedModel([[text('Your United Electric Company account is overdue.')], [text('Your United Electric Company account is overdue, sorry.')]]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('Is anything overdue with United?');
    assert.deepEqual(r.result!.ungrounded, ['United Electric Company']);
    assert.match(r.result!.final, /Note from the Hub: I could not find "United Electric Company" anywhere in your data, so that part may be wrong/);
    assert.equal(h.app.gateway.listConfirmations('pending').length, 0);
  } finally { h.cleanup(); }
});

test('answers built only from the data pass untouched, with no extra model call', async () => {
  const h = world();
  try {
    await h.app.tasks.discoverLists();
    h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: 'America/New_York', decidedBy: 'owner' });
    const model = new ScriptedModel([[text('Nothing is booked. The Orange Theory routine has no planned times.')]]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('What is planned for Orange Theory?');
    assert.equal(model.requests.length, 1);
    assert.deepEqual(r.result!.ungrounded, []);
    assert.doesNotMatch(r.result!.final, /Note from the Hub/);
  } finally { h.cleanup(); }
});

test('the model is told how to handle shared names, and the warning travels to the Ask box', async () => {
  const h = world();
  try {
    const model = new ScriptedModel([[text('ok')]]);
    await makeOrchestrator(h.app, model).orchestrator.handle('Plan my day');
    assert.match(model.requests[0]!.system, /United Airlines and United Electric.*never combine two/);
  } finally { h.cleanup(); }
});
