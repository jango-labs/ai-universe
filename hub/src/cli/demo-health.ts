import type { App } from '../app.ts';

/** Made-up health data for the demo: three months of readings and a few medical records. Nothing here is real. */
export function loadDemoHealth(app: App): string {
  const tz = app.health.tz();
  const dayStr = (back: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() - back * 86400_000));
  const off = (d: string): string => { const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(`${d}T12:00:00Z`)).find((p) => p.type === 'timeZoneName')!.value; return f === 'GMT' ? '+00:00' : f.replace('GMT', ''); };
  const samples: unknown[] = [], sleep: unknown[] = [], workouts: unknown[] = [], records: unknown[] = [];
  for (let i = 1; i <= 90; i++) {
    const d = dayStr(i), o = off(d);
    const at = (hm: string): string => `${d}T${hm}:00${o}`;
    samples.push({ metric: 'steps', start: at('09:00'), value: 5200 + ((i * 937) % 4200), source: 'Apple Watch' });
    samples.push({ metric: 'resting_hr', start: at('07:00'), value: (i <= 8 ? 66 : 58) + (i % 3) - 1 });
    samples.push({ metric: 'hrv', start: at('03:00'), value: (i <= 8 ? 44 : 57) + (i % 5) - 2 });
    samples.push({ metric: 'heart_rate', start: at('12:00'), value: 72 + (i % 7) }, { metric: 'heart_rate', start: at('18:00'), value: 118 + (i % 9) });
    samples.push({ metric: 'spo2', start: at('03:30'), value: 96 + (i % 3) });
    if (i % 7 === 0) samples.push({ metric: 'weight', start: at('08:00'), value: 79.4 - i * 0.015 + (i % 3) * 0.2, unit: 'kg' });
    if (i % 30 === 0) samples.push({ metric: 'bp_systolic', start: at('08:10'), value: 120 + (i % 7) }, { metric: 'bp_diastolic', start: at('08:10'), value: 78 + (i % 4) });
    const prev = dayStr(i + 1);
    const asleepEnd = at(i <= 8 ? '06:10' : '06:45');
    sleep.push({ start: `${prev}T22:55:00${off(prev)}`, end: asleepEnd, stage: 'in_bed' }, { start: `${prev}T23:10:00${off(prev)}`, end: `${d}T02:10:00${o}`, stage: 'core' }, { start: `${d}T02:10:00${o}`, end: `${d}T03:10:00${o}`, stage: 'deep' }, { start: `${d}T03:10:00${o}`, end: `${d}T04:20:00${o}`, stage: 'rem' }, { start: `${d}T04:20:00${o}`, end: asleepEnd, stage: 'core' });
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if ([2, 4, 6].includes(dow)) workouts.push({ activity: i % 2 ? 'Running' : 'Functional Strength Training', start: at('06:30'), end: at('07:10'), distance_m: i % 2 ? 5000 : null, energy_kcal: 380 + (i % 5) * 12, avg_hr: 148, max_hr: 171, source: 'Apple Watch' });
  }
  const R = (resourceType: string, id: string, body: Record<string, unknown>): unknown => ({ resourceType, id, ...body });
  records.push(
    R('Immunization', 'demo-tdap', { status: 'completed', vaccineCode: { text: 'Tdap (tetanus, diphtheria, pertussis)' }, occurrenceDateTime: '2019-05-02T00:00:00Z', lotNumber: 'DEMO12' }),
    R('Immunization', 'demo-flu', { status: 'completed', vaccineCode: { text: 'Influenza, seasonal' }, occurrenceDateTime: '2025-10-04T00:00:00Z' }),
    R('Observation', 'demo-ldl-1', { status: 'final', category: [{ coding: [{ code: 'laboratory' }] }], code: { text: 'LDL Cholesterol' }, effectiveDateTime: '2025-04-01T09:00:00Z', valueQuantity: { value: 112, unit: 'mg/dL' }, referenceRange: [{ high: { value: 100, unit: 'mg/dL' } }] }),
    R('Observation', 'demo-ldl-2', { status: 'final', category: [{ coding: [{ code: 'laboratory' }] }], code: { text: 'LDL Cholesterol' }, effectiveDateTime: '2026-04-02T09:00:00Z', valueQuantity: { value: 128, unit: 'mg/dL' }, referenceRange: [{ high: { value: 100, unit: 'mg/dL' } }], interpretation: [{ coding: [{ code: 'H' }] }] }),
    R('Observation', 'demo-a1c', { status: 'final', category: [{ coding: [{ code: 'laboratory' }] }], code: { text: 'Hemoglobin A1c' }, effectiveDateTime: '2026-04-02T09:00:00Z', valueQuantity: { value: 5.3, unit: '%' }, interpretation: [{ coding: [{ code: 'N' }] }] }),
    R('MedicationRequest', 'demo-med', { status: 'active', authoredOn: '2026-01-15T00:00:00Z', contained: [{ resourceType: 'Medication', id: 'm1', code: { text: 'Example medication 10 mg tablet' } }], medicationReference: { reference: '#m1' }, dosageInstruction: [{ text: 'Take 1 tablet by mouth once daily' }] }),
    R('AllergyIntolerance', 'demo-allergy', { clinicalStatus: { coding: [{ code: 'active' }] }, code: { text: 'Example allergen' }, criticality: 'low', reaction: [{ manifestation: [{ text: 'Hives' }] }], recordedDate: '2012-02-03' }),
    R('Condition', 'demo-cond', { clinicalStatus: { coding: [{ code: 'active' }] }, code: { text: 'Seasonal allergic rhinitis' }, onsetDateTime: '2015-04-01' }),
  );
  const r = app.health.importer.importJson(JSON.stringify({ format: 'hub-health', samples, sleep, workouts, records }), 'demo-health.json');
  app.context.setActive({ namespace: 'health', key: 'step_goal', value: 8000, decidedBy: 'owner' });
  app.context.setActive({ namespace: 'health', key: 'sleep_goal_hours', value: 8, decidedBy: 'owner' });
  return r.note;
}
