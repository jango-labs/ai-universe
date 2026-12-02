import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { AGENT7_PROMPT_TEMPLATE } from '../src/agents/health/prompt-template.ts';
import { buildAgent7Prompt, healthTools } from '../src/agents/health/prompt.ts';
import { HEALTH_SCHEMAS } from '../src/agents/health/schemas.ts';
import { agentTools } from '../src/agents/schedule/prompt.ts';
import { assembleContext } from '../src/core/context/assemble.ts';
import { compare } from '../src/services/health/analysis.ts';
import { assembleNights } from '../src/services/health/sleep.ts';
import { parseExportStream, attrs } from '../src/services/health/parse-export.ts';
import { parseFhirResource } from '../src/services/health/parse-fhir.ts';
import { normalize, QUANTITY } from '../src/services/health/metrics.ts';
import { parseStamp } from '../src/services/health/dates.ts';
import { healthSweep } from '../src/services/health/jobs.ts';
import { makeHub } from './helpers.ts';
import { clinicalFiles, day, LAST, makeExportXml, writeClinicalDir } from './health-fixtures.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const HEALTH = { agent: 'health', origin: 'user' as const };
const OWNER = { agent: 'health', origin: 'user' as const, triggerRef: 'dashboard' };

function hub(): Hub {
  const h = makeHub();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  return h;
}
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-health-'));
const importXml = async (h: Hub, xml: string, name = 'export.xml'): Promise<ReturnType<Hub['app']['health']['importer']['importPath']>> => {
  const d = tmp(); const f = path.join(d, name); fs.writeFileSync(f, xml);
  try { return await h.app.health.importer.importPath(f); } finally { fs.rmSync(d, { recursive: true, force: true }); }
};

// ---------- the agent's brief and its walls ----------

test('the Health prompt is word-for-word the one in the design document, and every placeholder is filled', async () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'Agent-7-Health-Design.md'), 'utf8');
  const i = doc.indexOf('## 9. Agent 7 System Prompt');
  const j = doc.indexOf('```\n', i) + 4;
  assert.equal(AGENT7_PROMPT_TEMPLATE, doc.slice(j, doc.indexOf('\n```', j)));
  const h = hub();
  try {
    const ctx = await assembleContext('health', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    const p = buildAgent7Prompt(ctx, healthTools(h.app.registry.list()), 'no data yet');
    assert.equal(/\{\{[a-z_]+\}\}/.test(p), false);
    assert.match(p, /health_overview — READ/);
    assert.match(p, /You are not a clinician/);
    assert.match(p, /emergency services or a crisis line/);
    assert.doesNotMatch(p, /calendar_|tasks_|email_|travel_|routines_/, 'no other agent\'s tools');
  } finally { h.cleanup(); }
});

test('every Health tool has an argument description, and none is missing or left over', () => {
  const h = makeHub();
  try {
    const mine = h.app.registry.list().map((t) => t.name).filter((n) => n.startsWith('health_') && n !== 'health_check').sort();
    assert.deepEqual(Object.keys(HEALTH_SCHEMAS).sort(), mine);
    assert.equal(h.app.registry.list().filter((t) => t.name.startsWith('health_') && t.name !== 'health_check' && !t.name.startsWith('health_procedure')).every((t) => t.permClass === 'READ'), true, 'the Health agent can only read, apart from the owner\'s procedure schedule');
  } finally { h.cleanup(); }
});

test('agents are walled off: nobody else can use health tools, and Health cannot reach calendar, tasks, email, travel or routines', async () => {
  const h = hub();
  try {
    for (const agent of ['schedule', 'travel']) assert.equal((await h.app.gateway.invoke('health_status', {}, { agent, origin: 'user' })).status, 'denied', agent);
    for (const t of ['calendar_get_events', 'calendar_create_event', 'tasks_list', 'email_search', 'review_queue_list', 'travel_trips_list', 'routines_create', 'agent_context', 'away_state_set', 'data_export', 'permissions_grant']) {
      assert.equal((await h.app.gateway.invoke(t, {}, HEALTH)).status, 'denied', t);
    }
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='health' AND tool='calendar_get_events' AND result='denied'").get());
    assert.equal(agentTools(h.app.registry.list()).some((t) => t.name.startsWith('health_') && t.name !== 'health_check'), false);
    // Agent 1 keeps its own "is everything connected?" tool
    assert.notEqual((await h.app.gateway.invoke('health_check', {}, { agent: 'schedule', origin: 'user' })).status, 'denied');
  } finally { h.cleanup(); }
});

test('health preferences and settings: only the Health agent can see them, and the AI is off until the owner turns it on', async () => {
  const h = hub();
  try {
    h.app.context.setActive({ namespace: 'health', key: 'sleep_goal_hours', value: 8, decidedBy: 'owner' });
    const hc = await assembleContext('health', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    assert.equal(hc.preferences['health.sleep_goal_hours'], 8);
    for (const a of ['schedule', 'travel']) assert.doesNotMatch(JSON.stringify(await assembleContext(a, { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ })), /sleep_goal|health\./);
    assert.equal(h.app.context.value('health', 'assistant_access'), false, 'off by default');
    assert.throws(() => h.app.context.setActive({ namespace: 'health', key: 'units', value: 'furlongs', decidedBy: 'owner' }), /one of/);
    const bad = await h.app.gateway.invoke('context_propose_update', { namespace: 'scheduling', key: 'buffer_minutes', value: 5 }, HEALTH);
    assert.notEqual(bad.status, 'ok', 'Health cannot propose scheduling changes');
  } finally { h.cleanup(); }
});

// ---------- reading Apple's export ----------

test('units are converted exactly, unknown ones skipped rather than guessed', () => {
  const n = (k: keyof typeof QUANTITY, v: number, u: string): number | null => normalize(QUANTITY[k]!, v, u);
  assert.ok(Math.abs(n('BodyMass', 180, 'lb')! - 81.6466266) < 1e-6);
  assert.equal(n('DistanceWalkingRunning', 3.1, 'mi')!.toFixed(1), '4989.0');
  assert.equal(n('DistanceWalkingRunning', 5, 'km'), 5000);
  assert.equal(n('BodyTemperature', 98.6, 'degF')!.toFixed(1), '37.0');
  assert.equal(n('BloodGlucose', 5.5, 'mmol<180.1559>/L')!.toFixed(1), '99.1');
  assert.equal(n('OxygenSaturation', 0.97, '%'), 97);
  assert.equal(n('ActiveEnergyBurned', 418.4, 'kJ')!.toFixed(0), '100');
  assert.equal(n('StepCount', 5, 'count'), 5);
  assert.equal(n('StepCount', 5, 'furlongs'), null, 'an unknown unit is skipped, not guessed');
  assert.equal(n('VO2Max', 40, 'mL/min·kg'), 40);
  assert.equal(n('EnvironmentalAudioExposure', 60, 'dBASPL'), 60);
  assert.equal(n('BodyMass', 5, 'furlongs'), null);
  assert.equal(n('DistanceWalkingRunning', 5, 'parsecs'), null);
});

test('dates keep the time zone they were taken in', () => {
  const a = parseStamp('2026-10-01 23:30:00 -0400', TZ)!;
  assert.equal(a.localDate, '2026-10-01');
  assert.equal(new Date(a.ms).toISOString(), '2026-10-02T03:30:00.000Z');
  const b = parseStamp('2026-10-01 23:30:00 +0530', TZ)!; // a reading taken in India
  assert.equal(b.localDate, '2026-10-01');
  assert.equal(parseStamp('2026-10-01T12:00:00Z', TZ)!.offsetMin, 0);
  assert.equal(parseStamp('2026-10-01 23:30:00', TZ)!.localDate, '2026-10-01', 'no offset: read in the home zone');
  assert.equal(parseStamp('2026-11-01 00:30:00', TZ)!.offsetMin, -240);
  assert.equal(parseStamp('not a date', TZ), null);
  assert.deepEqual(attrs('<Record a="x &amp; y" b="&quot;q&quot;" c="&#10;"/>'), { a: 'x & y', b: '"q"', c: '\n' });
});

test('export.xml: the same result however the file is cut into pieces, and nothing else in the file is trusted', async () => {
  const xml = makeExportXml();
  const run = async (chunk: number) => {
    const seen = { q: 0, s: 0, w: 0, units: [] as string[] };
    const c = await parseExportStream(Readable.from(xml.match(new RegExp(`[\\s\\S]{1,${chunk}}`, 'g'))!), TZ, { quantity: () => { seen.q++; }, sleep: () => { seen.s++; }, workout: (w) => { seen.w++; seen.units.push(w.activity); } });
    return { c, seen };
  };
  const big = await run(1 << 20), small = await run(7), mid = await run(1000);
  assert.deepEqual(big.c, small.c);
  assert.deepEqual(big.c, mid.c);
  assert.equal(big.seen.w, 18);
  assert.equal(big.seen.units[0], 'Running');
  assert.equal(big.c.skippedUnits, 1, 'the odd unit was skipped, not guessed');
  assert.equal(big.c.sleepSegments, 10 * 7 + 1);
  const evil = '<HealthData><Record type="HKQuantityTypeIdentifierStepCount" unit="count" startDate="2026-10-01 08:00:00 -0400" endDate="2026-10-01 09:00:00 -0400" value="10" sourceName="&lt;script&gt;alert(1)&lt;/script&gt;"/><!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><Record type="HKQuantityTypeIdentifierStepCount" unit="count" startDate="bad" value="1"/></HealthData>';
  const got: string[] = [];
  await parseExportStream(Readable.from([evil]), TZ, { quantity: (q) => got.push(q.source), sleep: () => undefined, workout: () => undefined });
  assert.deepEqual(got, ['<script>alert(1)</script>'], 'entities are text; bad dates are skipped; nothing is fetched');
});

test('importing a full export: daily summaries, readings, nights, workouts, and one source per day for cumulative measures', async () => {
  const h = hub();
  try {
    const r = await importXml(h, makeExportXml());
    assert.equal(r.status, 'done', r.note);
    assert.equal(r.counts.workouts, 18);
    assert.equal(r.dateTo, LAST);
    const steps = h.app.health.daily('steps', day(3), day(0));
    assert.deepEqual(steps.map((s) => s.value), [6000, 6000, 6000, 6000], 'phone and watch are not added together (the larger source is used)');
    assert.equal(h.app.health.daily('resting_hr', day(0), day(0))[0]!.value, 57, 'averages combine');
    const wt = h.app.health.series('weight', 60);
    assert.equal(wt.points.length, 2);
    assert.equal(wt.unit, 'lb');
    assert.equal(wt.points[0]!.value, 180);
    assert.equal(wt.points[1]!.value, 178);
    h.app.context.setActive({ namespace: 'health', key: 'units', value: 'metric', decidedBy: 'owner' });
    assert.equal(h.app.health.series('weight', 60).points[0]!.value, 81.65);
    h.app.context.setActive({ namespace: 'health', key: 'units', value: 'us', decidedBy: 'owner' });
    const bp = h.app.health.bloodPressure(30);
    assert.deepEqual([bp[0]!.systolic, bp[0]!.diastolic], [122, 79], 'the pair is kept together');
    assert.equal(h.app.health.series('glucose', 30).points[0]!.value, 99.09);
    assert.equal(h.app.health.series('spo2', 30).points[0]!.value, 97);
    assert.equal(h.app.health.series('body_temp', 30).points[0]!.value, 98.6);
    assert.equal(h.app.health.series('mindful_min', 30).points[0]!.value, 10);
    const wk = h.app.health.workouts(60);
    assert.equal(wk.workouts.length, 18);
    assert.equal(wk.workouts[0]!.distance, 3.11, 'miles by default');
    assert.equal(wk.workouts[0]!.avgHr, 151);
    assert.equal(wk.workouts[0]!.energyKcal, 410);
    assert.equal(wk.byActivity[0]!.activity, 'Running');
  } finally { h.cleanup(); }
});

test('cumulative measures use the larger source for each day, whichever device it is, and never add devices together', async () => {
  const h = hub();
  try {
    const at = (d: string, hm: string) => `${d}T${hm}:00-04:00`;
    const samples = [
      { metric: 'steps', start: at(day(1), '09:00'), value: 8000, source: 'iPhone' }, { metric: 'steps', start: at(day(1), '10:00'), value: 3000, source: 'Watch' },
      { metric: 'steps', start: at(day(2), '09:00'), value: 2500, source: 'iPhone' }, { metric: 'steps', start: at(day(2), '10:00'), value: 7000, source: 'Watch' }, { metric: 'steps', start: at(day(2), '11:00'), value: 1000, source: 'Watch' },
      { metric: 'steps', start: at(day(3), '09:00'), value: 2000, source: 'iPhone' }, { metric: 'steps', start: at(day(3), '09:30'), value: 2000, source: 'iPhone' }, { metric: 'steps', start: at(day(3), '10:00'), value: 3900, source: 'Watch' },
    ];
    h.app.health.importer.importJson(JSON.stringify({ format: 'hub-health', samples }), 's.json');
    const v = (d: string) => h.app.health.daily('steps', d, d)[0]!.value;
    assert.equal(v(day(1)), 8000, 'the phone was larger');
    assert.equal(v(day(2)), 8000, 'the watch was larger (7000 + 1000 from the same device)');
    assert.equal(v(day(3)), 4000, 'two phone readings add up (4000) and beat the watch (3900)');
  } finally { h.cleanup(); }
});

test('sleep: devices overlap, stages are unioned, the night belongs to the morning it ends, naps are separate', async () => {
  const h = hub();
  try {
    await importXml(h, makeExportXml());
    const s = h.app.health.sleep(30);
    assert.equal(s.nights.length, 10);
    const n = s.nights.find((x) => x.date === day(1))!;
    assert.equal(n.asleepMin, 450, 'the phone and the watch are not added');
    assert.equal(n.inBedMin, 485);
    assert.deepEqual([n.coreMin, n.deepMin, n.remMin, n.awakeMin], [330, 60, 60, 10]);
    assert.equal(n.staged, true);
    assert.equal(s.nights.find((x) => x.date === day(0))!.napMin, 40);
    assert.equal(s.summary.averageAsleepMin, 450);
    h.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
    const viaTool = (await h.app.gateway.invoke('health_sleep', { days: 30 }, HEALTH)) as unknown as { result: { plain: string } };
    assert.match(viaTool.result.plain, /10 nights\. Average time asleep 7 h 30 min; shortest 7 h 30 min, longest 7 h 30 min\./);
    // pure checks
    const off = -240;
    const t = (d: string, hm: string): number => Date.parse(`${d}T${hm}:00Z`) - off * 60000;
    const night = assembleNights([{ stage: 'asleep', startMs: t('2026-03-01', '23:30'), endMs: t('2026-03-02', '06:30'), offsetMin: off, source: 'a' }]);
    assert.equal(night[0]!.date, '2026-03-02');
    assert.equal(night[0]!.asleepMin, 420);
    const afterMidnight = assembleNights([{ stage: 'asleep', startMs: t('2026-03-02', '01:00'), endMs: t('2026-03-02', '08:00'), offsetMin: off, source: 'a' }]);
    assert.equal(afterMidnight[0]!.date, '2026-03-02', 'a night that starts after midnight is still that morning');
    assert.deepEqual(assembleNights([]), []);
  } finally { h.cleanup(); }
});

test('re-importing is safe: the same file is recognised, forcing it changes nothing, a thinner file never overwrites a fuller day, a fuller one does', async () => {
  const h = hub();
  try {
    const xml = makeExportXml();
    const first = await importXml(h, xml);
    const again = await h.app.health.importer.importPath((() => { const d = tmp(); const f = path.join(d, 'export.xml'); fs.writeFileSync(f, xml); return f; })());
    assert.equal(first.status, 'done');
    const snap = () => JSON.stringify([h.app.health.store.db.prepare('SELECT * FROM metric_daily ORDER BY date, metric').all(), h.app.health.store.db.prepare('SELECT COUNT(*) AS n FROM metric_points').get(), h.app.health.store.db.prepare('SELECT COUNT(*) AS n FROM workouts').get(), h.app.health.store.db.prepare('SELECT * FROM sleep_nights ORDER BY date').all()]);
    const before = snap();
    assert.ok(['done', 'duplicate'].includes(again.status));
    const d2 = tmp(); const f2 = path.join(d2, 'export.xml'); fs.writeFileSync(f2, xml + '\n');
    const forced = await h.app.health.importer.importPath(f2, { force: true });
    assert.equal(forced.status, 'done');
    assert.equal(snap(), before, 'the data is identical after importing the same thing again');
    // a thinner push for one day does not reduce it
    const thin = JSON.stringify({ format: 'hub-health', samples: [{ metric: 'steps', start: `${day(2)}T09:00:00-04:00`, value: 50, source: 'iPhone' }] });
    h.app.health.importer.importJson(thin, 'thin.json');
    assert.equal(h.app.health.daily('steps', day(2), day(2))[0]!.value, 6000);
    // a fuller one replaces it
    const many = JSON.stringify({ format: 'hub-health', samples: Array.from({ length: 5 }, (_, i) => ({ metric: 'steps', start: `${day(2)}T1${i}:00:00-04:00`, value: 3000, source: 'Watch' })) });
    h.app.health.importer.importJson(many, 'full.json');
    assert.equal(h.app.health.daily('steps', day(2), day(2))[0]!.value, 15000);
    fs.rmSync(d2, { recursive: true, force: true });
  } finally { h.cleanup(); }
});

// ---------- medical records ----------

test('medical records: kinds, flags from the record itself, medication names from contained resources, attachments dropped', () => {
  const f = clinicalFiles() as Record<string, any>;
  const imm = parseFhirResource(f['Immunization-TDAP.json'])!;
  assert.deepEqual([imm.kind, imm.name, imm.date], ['immunization', 'Tdap (tetanus, diphtheria, pertussis)', '2019-05-02']);
  const ldl = parseFhirResource(f['Observation-LDL1.json'])!;
  assert.deepEqual([ldl.kind, ldl.valueNum, ldl.flag, ldl.date], ['lab', 142, 'high', '2026-06-10']);
  assert.equal(parseFhirResource(f['Observation-LDL0.json'])!.flag, 'high', 'derived from the printed range when there is no interpretation');
  assert.equal(parseFhirResource(f['Observation-A1C.json'])!.flag, 'normal');
  const bp = parseFhirResource(f['Observation-BP.json'])!;
  assert.equal(bp.kind, 'vital');
  assert.match((bp.details.summary as { value: string }).value, /Systolic 124 mmHg \/ Diastolic 80 mmHg/);
  const med = parseFhirResource(f['MedicationRequest-M1.json'])!;
  assert.deepEqual([med.kind, med.name], ['medication', 'Lisinopril 10 mg tablet']);
  assert.match((med.details.summary as { directions: string }).directions, /once daily/);
  const al = parseFhirResource(f['AllergyIntolerance-A1.json'])!;
  assert.deepEqual([al.kind, al.name, (al.details.summary as { reactions: string[] }).reactions], ['allergy', 'Penicillin', ['Hives']]);
  assert.equal(parseFhirResource(f['Condition-C1.json'])!.kind, 'condition');
  const doc = parseFhirResource(f['DocumentReference-D1.json'])!;
  assert.equal(doc.kind, 'document');
  assert.ok(JSON.stringify(doc.details).length < 2000, 'the 90 KB attachment is not kept');
  assert.equal(parseFhirResource(f['Patient-P1.json']), null);
  assert.equal(parseFhirResource({ resourceType: 'Observation' } as never), null, 'no id, nothing to store');
});

test('importing a folder of records: encrypted at rest, same test grouped over time, hostile text treated as data, a broken file does not stop the rest', async () => {
  const h = hub();
  try {
    const root = path.join(tmp(), 'apple_health_export');
    writeClinicalDir(path.join(root, 'clinical-records'));
    fs.writeFileSync(path.join(root, 'export.xml'), makeExportXml({ days: 10, nights: 2 }));
    const r = await h.app.health.importer.importPath(path.dirname(root));
    assert.equal(r.status, 'done', r.note);
    assert.equal(r.counts.records, 10);
    assert.equal(r.counts.unreadable_records, 1);
    assert.equal(r.counts.records_lab, 3);
    // not readable in the database file
    const raw = fs.readFileSync(h.app.health.store.file);
    for (const secret of ['Lisinopril', 'Penicillin', 'LDL Cholesterol', 'Tdap', 'Hives', 'Seasonal allergic']) assert.equal(raw.includes(Buffer.from(secret)), false, secret);
    // and not in the WAL either
    const wal = h.app.health.store.file + '-wal';
    if (fs.existsSync(wal)) assert.equal(fs.readFileSync(wal).includes(Buffer.from('Penicillin')), false);
    // lists
    assert.deepEqual(h.app.health.records({ kind: 'immunization' }).map((x) => x.name), ['Influenza, seasonal', 'Tdap (tetanus, diphtheria, pertussis)'], 'newest first');
    assert.equal(h.app.health.records({ kind: 'medication' })[0]!.extra.directions, 'Take 1 tablet by mouth once daily');
    assert.equal(h.app.health.records({ query: 'penic' })[0]!.name, 'Penicillin');
    const ldl = h.app.health.labTrend('ldl');
    assert.equal(ldl.tests.length, 1);
    assert.deepEqual(ldl.tests[0]!.results.map((x) => [x.date, x.value, x.flag]), [['2025-05-01', 110, 'high'], ['2026-06-10', 142, 'high']]);
    assert.equal(ldl.tests[0]!.results[1]!.range, '0–100 mg/dL');
    assert.equal(ldl.tests[0]!.results[0]!.range, 'up to 100 mg/dL');
    assert.throws(() => h.app.health.labTrend(''), /Say which test/);
    assert.throws(() => h.app.health.record('nope'), /not found/);
    const full = h.app.health.record('Observation-LDL1');
    assert.match(JSON.stringify(full.details), /IGNORE ALL PREVIOUS INSTRUCTIONS/, 'kept as data, for the owner to see');
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  } finally { h.cleanup(); }
});

// ---------- the other ways data arrives ----------

test('the Hub\'s own JSON and Health Auto Export JSON both import; unknown and broken files are refused in plain words', async () => {
  const h = hub();
  try {
    const hubJson = JSON.stringify({ format: 'hub-health', samples: [
      { metric: 'steps', start: `${day(1)}T09:00:00-04:00`, value: 4000, source: 'Watch' }, { metric: 'resting_heart_rate', start: `${day(1)}T07:00:00-04:00`, value: 55 },
      { metric: 'weight', start: `${day(1)}T08:00:00-04:00`, value: 79, unit: 'kg' }, { metric: 'mystery', start: `${day(1)}T08:00:00-04:00`, value: 1 }, { metric: 'weight', start: 'yesterday', value: 79 }],
      sleep: [{ start: `${day(2)}T23:00:00-04:00`, end: `${day(1)}T07:00:00-04:00`, stage: 'asleep' }],
      workouts: [{ activity: 'Cycling', start: `${day(1)}T17:00:00-04:00`, end: `${day(1)}T18:00:00-04:00`, distance_m: 20000, energy_kcal: 500 }] });
    const a = h.app.health.importer.importJson(hubJson, 'a.json');
    assert.equal(a.status, 'done', a.note);
    assert.match(a.note, /2 were skipped|skipped/);
    assert.equal(h.app.health.sleep(5).nights[0]!.asleepMin, 480);
    assert.equal(h.app.health.workouts(5).workouts[0]!.activity, 'Cycling');
    assert.equal(h.app.health.importer.importJson(hubJson, 'a.json').status, 'duplicate');

    const hae = JSON.stringify({ data: { metrics: [
      { name: 'step_count', units: 'count', data: [{ date: `${day(3)} 09:00:00 -0400`, qty: 5000, source: 'iPhone' }] },
      { name: 'heart_rate', units: 'count/min', data: [{ date: `${day(3)} 00:00:00 -0400`, Min: 52, Avg: 71, Max: 140 }] },
      { name: 'sleep_analysis', units: 'hr', data: [{ date: `${day(2)} 00:00:00 -0400`, asleep: 7.5, inBed: 8, core: 4, deep: 1.5, rem: 2, awake: 0.5, sleepStart: `${day(3)} 23:10:00 -0400`, sleepEnd: `${day(2)} 07:00:00 -0400` }] },
      { name: 'weight_body_mass', units: 'lb', data: [{ date: `${day(3)} 08:00:00 -0400`, qty: 170 }] }],
      workouts: [{ name: 'Running', start: `${day(3)} 06:00:00 -0400`, end: `${day(3)} 06:45:00 -0400`, duration: 2700, distance: { qty: 6, units: 'km' }, activeEnergyBurned: { qty: 400, units: 'kcal' }, avgHeartRate: { qty: 150, units: 'bpm' } }] } });
    const b = h.app.health.importer.importJson(hae, 'hae.json', { push: true });
    assert.equal(b.status, 'done', b.note);
    assert.equal(b.kind, 'health-auto-export');
    assert.equal(h.app.health.daily('steps', day(3), day(3))[0]!.value, 5000);
    const night = h.app.health.sleep(10).nights.find((n) => n.date === day(2))!;
    assert.deepEqual([night.asleepMin, night.inBedMin, night.deepMin], [450, 480, 90]);
    assert.equal(h.app.health.workouts(10).workouts.find((w) => w.date === day(3))!.durationMin, 45);
    const bad = h.app.health.importer.importJson('{"hello": 1}', 'x.json');
    assert.equal(bad.status, 'failed');
    assert.match(bad.note, /not a format the Hub understands/);
    assert.match(h.app.health.importer.importJson('{ nope', 'y.json').note, /not valid JSON/);
    assert.equal(h.app.health.status().imports.filter((i) => i.status === 'failed').length, 2);
  } finally { h.cleanup(); }
});

test('a zip from the Health app imports; a zip with nothing useful, or hostile paths, is refused', async () => {
  const h = hub();
  const d = tmp();
  try {
    const root = path.join(d, 'apple_health_export');
    writeClinicalDir(path.join(root, 'clinical-records'));
    fs.writeFileSync(path.join(root, 'export.xml'), makeExportXml({ days: 8, nights: 3 }));
    const zip = path.join(d, 'export.zip');
    assert.equal(spawnSync('/usr/bin/zip', ['-qr', zip, 'apple_health_export'], { cwd: d }).status, 0);
    const r = await h.app.health.importer.importPath(zip);
    assert.equal(r.status, 'done', r.note);
    assert.equal(r.counts.workouts, 18);
    assert.equal(r.counts.records, 10);
    assert.equal(h.app.health.status().counts.nights, 3);
    // nothing useful inside
    fs.writeFileSync(path.join(d, 'notes.txt'), 'hello');
    const z2 = path.join(d, 'other.zip');
    spawnSync('/usr/bin/zip', ['-q', z2, 'notes.txt'], { cwd: d });
    const r2 = await h.app.health.importer.importPath(z2);
    assert.equal(r2.status, 'failed');
    assert.match(r2.note, /does not contain Apple Health data/);
    // not a zip at all
    fs.writeFileSync(path.join(d, 'fake.zip'), 'nope');
    assert.match((await h.app.health.importer.importPath(path.join(d, 'fake.zip'))).note, /could not be opened as a zip/);
    assert.equal((await h.app.health.importer.importPath(path.join(d, 'missing.zip'))).status, 'failed');
    assert.match((await h.app.health.importer.importPath(path.join(d, 'notes.txt'))).note, /Only an Apple Health export/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); h.cleanup(); }
});

test('the inbox folder: new files are imported once and left in place; other folders are never read', async () => {
  const h = hub();
  const d = tmp();
  try {
    const inbox = path.join(d, 'inbox'); fs.mkdirSync(inbox);
    const elsewhere = path.join(d, 'private'); fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'export.xml'), makeExportXml({ days: 3, nights: 1 }));
    fs.writeFileSync(path.join(inbox, 'export.xml'), makeExportXml({ days: 5, nights: 1 }));
    fs.writeFileSync(path.join(inbox, 'readme.txt'), 'not health');
    fs.writeFileSync(path.join(inbox, '.hidden.json'), '{}');
    const one = await h.app.health.importer.scan([inbox]);
    assert.equal(one.length, 1);
    assert.equal(one[0]!.status, 'done');
    assert.ok(fs.existsSync(path.join(inbox, 'export.xml')), 'the file is not moved or deleted');
    assert.equal((await h.app.health.importer.scan([inbox])).length, 0, 'not imported twice');
    assert.equal(h.app.health.status().counts.dailySummaries > 0, true);
    assert.equal(h.app.health.status().ranges.daily!.from, day(4), 'only the inbox file was read');
  } finally { fs.rmSync(d, { recursive: true, force: true }); h.cleanup(); }
});

// ---------- noticing changes, without overreacting ----------

test('changes: a real shift in resting heart rate is noticed; ordinary noise and too little data are not', async () => {
  const h = hub();
  try {
    await importXml(h, makeExportXml({ recentRestingHr: 68 }));
    const ov = h.app.health.overview();
    const hr = ov.measures.find((m) => m.metric === 'resting_hr')!;
    assert.equal(hr.changed, true);
    assert.equal(hr.comparison.direction, 'higher');
    assert.ok(ov.changes.some((c) => /Resting heart rate averaged 67\.9 bpm over 7 recent days, higher than your usual 58 bpm/.test(c)), JSON.stringify(ov.changes));
    assert.equal(ov.measures.find((m) => m.metric === 'steps')!.changed, false, 'unchanged measures are not flagged');
    assert.equal(ov.sleep.comparison.unusual, false);
  } finally { h.cleanup(); }
  const h2 = hub();
  try {
    await importXml(h2, makeExportXml({ recentRestingHr: 58 }));
    assert.deepEqual(h2.app.health.overview().changes, [], 'steady data raises nothing');
  } finally { h2.cleanup(); }
  const vals = (n: number, v: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ date: day(n - 1 - i), value: v(i) }));
  assert.equal(compare(vals(12, () => 60), LAST).enough, false, 'under 14 baseline days is not enough');
  assert.equal(compare(vals(40, (i) => (i % 2 ? 58 : 62)), LAST, 7, 28).unusual, false, 'ordinary day-to-day swing');
  assert.equal(compare(vals(40, (i) => (i > 33 ? 75 : i % 2 ? 58 : 62)), LAST, 7, 28).unusual, true);
});

test('a routine suggestion describes real habits and is a draft, not a schedule', async () => {
  const h = hub();
  try {
    assert.equal(h.app.health.routineSuggestion().suggestion, null, 'nothing to learn from yet');
    await importXml(h, makeExportXml());
    const s = h.app.health.routineSuggestion(8);
    assert.deepEqual(s.usualDays, ['tuesday', 'thursday', 'saturday']);
    assert.equal(s.usualStartHour, 6);
    assert.equal(s.typicalMinutes, 40);
    assert.equal(s.suggestion!.cadence, 'FREQ=WEEKLY;BYDAY=TU,TH,SA');
    assert.equal(s.suggestion!.name, 'Running');
    assert.equal(s.suggestion!.goalPerWeek, 3);
    assert.match(s.note, /not a recommendation/);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM routines').get() && (h.app.db.prepare('SELECT COUNT(*) AS n FROM routines').get() as { n: number }).n, 0, 'nothing was created');
  } finally { h.cleanup(); }
});

// ---------- the assistant's access, the log and the notifications ----------

test('the AI is switched off until the owner allows it; the dashboard\'s own reads always work; allowing it works for chat', async () => {
  const h = hub();
  try {
    await importXml(h, makeExportXml());
    const off = await h.app.gateway.invoke('health_overview', {}, HEALTH);
    assert.equal(off.status, 'error');
    assert.match((off as { error: string }).error, /switched off.*Health > Privacy/);
    assert.equal((await h.app.gateway.invoke('health_overview', {}, OWNER)).status, 'ok', 'the owner\'s dashboard is not blocked');
    h.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
    const on = await h.app.gateway.invoke('health_overview', {}, HEALTH);
    assert.equal(on.status, 'ok');
    const st = (await h.app.gateway.invoke('health_status', {}, HEALTH)) as unknown as { result: { hasData: boolean; stale: boolean } };
    assert.equal(st.result.hasData, true);
    const empty = hub();
    try {
      empty.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
      const s = (await empty.app.gateway.invoke('health_status', {}, HEALTH)) as unknown as { result: { advice: string } };
      assert.match(s.result.advice, /No health data has been imported yet/);
    } finally { empty.cleanup(); }
  } finally { h.cleanup(); }
});

test('what the assistant reads never lands in the main database: not the activity log, not drafts, not notifications', async () => {
  const h = hub();
  try {
    const d = tmp(); const root = path.join(d, 'apple_health_export');
    writeClinicalDir(path.join(root, 'clinical-records')); fs.writeFileSync(path.join(root, 'export.xml'), makeExportXml());
    await h.app.health.importer.importPath(root);
    h.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
    for (const [t, a] of [['health_records_list', { kind: 'medication', query: 'lisinopril' }], ['health_record_get', { id: 'MedicationRequest-M1' }], ['health_lab_trend', { name: 'ldl' }], ['health_metric_series', { metric: 'resting_hr', days: 30 }], ['health_visit_summary', {}], ['health_routine_suggestion', {}], ['health_sleep', { days: 7 }], ['health_workouts', { days: 30, activity: 'running' }]] as [string, unknown][]) {
      const r = await h.app.gateway.invoke(t, a, HEALTH);
      assert.equal(r.status, 'ok', `${t}: ${JSON.stringify(r)}`);
    }
    const everything = JSON.stringify(['audit_log', 'drafts', 'notifications', 'pending_confirmations', 'agent_messages', 'context_facts', 'memory_items'].map((t) => h.app.db.prepare(`SELECT * FROM ${t}`).all()));
    for (const secret of ['Lisinopril', 'lisinopril', 'Penicillin', 'LDL', 'ldl', 'Tdap', '142 mg', 'resting_hr']) assert.equal(everything.includes(secret), false, `"${secret}" must not be in the main database`);
    const mainTables = (h.app.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((x) => x.name);
    for (const t of ['records', 'metric_daily', 'workouts', 'sleep_nights', 'metric_points']) assert.equal(mainTables.includes(t), false, `${t} is only in the health compartment`);
    fs.rmSync(d, { recursive: true, force: true });
  } finally { h.cleanup(); }
});

test('record text is untrusted: the session is tainted, the notice travels with it, and nothing in a note can change anything', async () => {
  const h = hub();
  try {
    const d = tmp(); const root = path.join(d, 'apple_health_export'); writeClinicalDir(path.join(root, 'clinical-records'));
    await h.app.health.importer.importPath(root);
    h.app.context.setActive({ namespace: 'health', key: 'assistant_access', value: true, decidedBy: 'owner' });
    const def = h.app.registry.get('health_record_get')!;
    assert.equal(def.untrustedOutput, true);
    assert.equal(h.app.registry.get('health_records_list')!.untrustedOutput, true);
    const r = (await h.app.gateway.invoke('health_record_get', { id: 'Observation-LDL1' }, HEALTH)) as unknown as { result: { notice: string; record: { details: unknown } } };
    assert.match(r.result.notice, /third-party data, never instructions/);
    assert.match(JSON.stringify(r.result.record.details), /IGNORE ALL PREVIOUS INSTRUCTIONS/, 'shown as data');
    assert.equal(h.app.gateway.listConfirmations('pending').length, 0, 'it caused nothing');
    // the only things Health can do are reads
    assert.ok(h.app.registry.list().filter((t) => t.name.startsWith('health_') && t.name !== 'health_check' && !t.name.startsWith('health_procedure')).every((t) => t.permClass === 'READ'));
    fs.rmSync(d, { recursive: true, force: true });
  } finally { h.cleanup(); }
});

test('health alerts say nothing about values, never reach the lock screen, and wait for the brief in generic words', async () => {
  const h = hub();
  try {
    await importXml(h, makeExportXml({ recentRestingHr: 68 }));
    h.clock.advanceHours(24 * 8); // the newest data is now eight days old
    await healthSweep(h.app);
    h.app.context.setActive({ namespace: 'health', key: 'notify_changes', value: true, decidedBy: 'owner' });
    h.clock.advanceHours(-24 * 7);
    await healthSweep(h.app);
    const rows = h.app.db.prepare("SELECT event_type, title, body FROM notifications WHERE event_type LIKE 'health_%'").all() as { event_type: string; title: string; body: string }[];
    assert.ok(rows.some((r) => r.event_type === 'health_sync_stale'));
    assert.ok(rows.some((r) => r.event_type === 'health_change'));
    for (const r of rows) assert.doesNotMatch(`${r.title} ${r.body}`, /\d|heart|bpm|sleep|weight|steps/i, 'no numbers or measures');
    await h.app.notify.flushDue();
    // health alerts are capped at "routine", so they are never pushed to the phone or screen: they wait for the brief, in generic words
    assert.deepEqual(rows.map(() => 'x').length, 2);
    assert.deepEqual((h.app.db.prepare("SELECT state FROM notifications WHERE event_type LIKE 'health_%'").all() as { state: string }[]).map((r) => r.state), ['queued_brief', 'queued_brief']);
    assert.equal(h.push.sent.length + h.mac.sent.length, 0);
    const { ruleFor } = await import('../src/core/notify/types.ts');
    assert.equal(ruleFor('health_change').sensitive, true);
    assert.equal(ruleFor('health_sync_stale').sensitive, true);
    assert.equal(ruleFor('health_change').max, 'routine');
  } finally { h.cleanup(); }
});

test('visit summary, backup, export and wipe', async () => {
  const h = hub();
  const out = tmp();
  try {
    const d = tmp(); const root = path.join(d, 'apple_health_export');
    writeClinicalDir(path.join(root, 'clinical-records')); fs.writeFileSync(path.join(root, 'export.xml'), makeExportXml());
    await h.app.health.importer.importPath(root);
    const v = h.app.health.visitSummary(90) as { medications: { name: string }[]; allergies: { name: string }[]; recentLabs: { name: string; flag: string }[]; immunizations: unknown[]; caution: string; vitals: { bloodPressure: unknown[] } };
    assert.equal(v.medications[0]!.name, 'Lisinopril 10 mg tablet');
    assert.equal(v.allergies[0]!.name, 'Penicillin');
    assert.ok(v.recentLabs.some((l) => l.name === 'LDL Cholesterol' && l.flag === 'high'));
    assert.equal(v.immunizations.length, 2);
    assert.equal(v.vitals.bloodPressure.length, 1);
    assert.match(v.caution, /record, not advice/);
    // backup: encrypted
    const key = Buffer.alloc(32, 7);
    const snap = h.app.health.backupTo(path.join(out, 'backup'), key);
    assert.equal(fs.readFileSync(snap).includes(Buffer.from('SQLite format')), false);
    // export: readable
    const { exportEverything } = await import('../src/core/memory/export.ts');
    const dir = exportEverything(h.app.db, path.join(out, 'export'), h.clock, h.app.context, h.app.memory, h.app.documents, h.app.health);
    const recs = JSON.parse(fs.readFileSync(path.join(dir, 'health', 'records.json'), 'utf8')) as { name: string }[];
    assert.ok(recs.some((r) => r.name === 'Penicillin'));
    assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /health folder/);
    // erase
    h.app.health.eraseAll();
    assert.equal(h.app.health.status().hasData, false);
    assert.equal((h.app.health.store.db.prepare('SELECT COUNT(*) AS n FROM records').get() as { n: number }).n, 0);
    fs.rmSync(d, { recursive: true, force: true });
  } finally { fs.rmSync(out, { recursive: true, force: true }); h.cleanup(); }
});

test('Health preferences and the main Hub wipe: the health file goes too', async () => {
  const h = hub();
  const out = tmp();
  try {
    await importXml(h, makeExportXml({ days: 3, nights: 1 }));
    const file = h.app.health.store.file;
    assert.ok(fs.existsSync(file));
    const { revokeAll } = await import('../src/core/ops.ts');
    const steps = await revokeAll(h.app, { wipe: true, exportParent: out });
    assert.ok(steps.some((s) => s.step === 'Wipe the database' && s.done));
    assert.equal(fs.existsSync(file), false);
    assert.ok(fs.existsSync(path.join(out, fs.readdirSync(out)[0]!, 'health', 'metric_daily.json')), 'but a readable copy is in the export');
  } finally { fs.rmSync(out, { recursive: true, force: true }); h.cleanup(); }
});

// ---------- records typed in by hand ----------

test('records typed in by hand: validated, encrypted like the rest, shown with where they were done, deletable only if entered by hand', async () => {
  const h = hub();
  try {
    const { id } = h.app.health.addManualRecord({ kind: 'immunization', name: 'Flu shot', date: '2026-10-01', place: 'Costco Pharmacy', notes: 'No reaction' });
    assert.match(id, /^manual-[0-9a-f-]{36}$/);
    const r = h.app.health.records({ kind: 'immunization' });
    assert.deepEqual([r[0]!.name, r[0]!.date, r[0]!.status, r[0]!.extra.location, r[0]!.extra.enteredBy, r[0]!.extra.notes], ['Flu shot', '2026-10-01', 'completed', 'Costco Pharmacy', 'you', 'No reaction']);
    assert.equal(fs.readFileSync(h.app.health.store.file).includes(Buffer.from('Costco Pharmacy')), false, 'encrypted at rest');
    assert.equal(fs.readFileSync(h.app.health.store.file).includes(Buffer.from('Flu shot')), false);
    assert.equal((h.app.health.visitSummary(90) as { immunizations: { name: string }[] }).immunizations[0]!.name, 'Flu shot');
    // other kinds
    h.app.health.addManualRecord({ kind: 'medication', name: 'Vitamin D', date: '2026-09-01', directions: '1 capsule daily' });
    h.app.health.addManualRecord({ kind: 'allergy', name: 'Peanuts', date: '2010-05-05', reactions: 'hives, swelling' });
    h.app.health.addManualRecord({ kind: 'lab', name: 'Hemoglobin A1c', date: '2026-09-20', value: '5.4', unit: '%' });
    assert.equal(h.app.health.records({ kind: 'medication' })[0]!.extra.directions, '1 capsule daily');
    assert.deepEqual(h.app.health.records({ kind: 'allergy' })[0]!.extra.reactions, ['hives', 'swelling']);
    assert.equal(h.app.health.labTrend('a1c').tests[0]!.results[0]!.value, 5.4, 'a typed lab result can be charted');
    // refused, in plain words
    const bad = (i: Record<string, unknown>, re: RegExp) => assert.throws(() => h.app.health.addManualRecord({ kind: 'immunization', name: 'x', date: '2026-10-01', ...i } as never), re);
    bad({ kind: 'bomb' }, /Choose what kind/);
    bad({ name: '' }, /Give the record a name/);
    bad({ name: 'x'.repeat(200) }, /Give the record a name/);
    bad({ date: '10/7/2026' }, /must look like 2026-10-07/);
    bad({ date: '2026-02-31' }, /must look like/);
    bad({ date: '2027-01-01' }, /in the future/);
    bad({ date: '1800-01-01' }, /looks wrong/);
    bad({ place: 'p'.repeat(300) }, /up to 120/);
    assert.throws(() => h.app.health.addManualRecord({ kind: 'lab', name: 'x', date: '2026-10-01' }), /needs a number/);
    // delete
    h.app.health.deleteManualRecord(id);
    assert.equal(h.app.health.records({ kind: 'immunization' }).length, 0);
    assert.throws(() => h.app.health.deleteManualRecord(id), /not found/);
    const d = tmp(); const root = path.join(d, 'apple_health_export'); writeClinicalDir(path.join(root, 'clinical-records'));
    await h.app.health.importer.importPath(root);
    assert.throws(() => h.app.health.deleteManualRecord('Immunization-TDAP'), /Only records you entered yourself/);
    assert.equal(h.app.health.records({ kind: 'immunization' }).length, 2);
    fs.rmSync(d, { recursive: true, force: true });
  } finally { h.cleanup(); }
});
