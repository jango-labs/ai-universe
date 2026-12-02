/** Medical records from Apple Health's "clinical-records" (FHIR). Tolerant of R4 and the older DSTU2 shapes. */

export type RecordKind = 'immunization' | 'lab' | 'vital' | 'condition' | 'medication' | 'allergy' | 'procedure' | 'report' | 'document' | 'observation' | 'other';

export interface RecordIn {
  id: string;
  kind: RecordKind;
  name: string;
  date: string | null;
  status: string | null;
  valueNum: number | null;
  flag: 'high' | 'low' | 'abnormal' | 'normal' | null;
  details: Record<string, unknown>;
}

type J = Record<string, any>;
const MAX_PAYLOAD = 60_000;

const first = (a: unknown): J | undefined => (Array.isArray(a) ? (a[0] as J | undefined) : undefined);
const text = (cc: J | undefined): string | null => {
  if (!cc) return null;
  const t = cc.text ?? first(cc.coding)?.display ?? first(cc.coding)?.code;
  return typeof t === 'string' && t.trim() ? t.trim().slice(0, 200) : null;
};
const day = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const status = (r: J): string | null => {
  const s = r.status ?? r.clinicalStatus?.coding?.[0]?.code ?? r.clinicalStatus?.text ?? (typeof r.clinicalStatus === 'string' ? r.clinicalStatus : null);
  return typeof s === 'string' ? s : null;
};

/** Remove bulky or risky parts (attachments, rendered HTML) before storing. */
function slim(r: J): J {
  const out = JSON.parse(JSON.stringify(r, (k, v) => (k === 'data' && typeof v === 'string' && v.length > 200 ? undefined : v === undefined ? undefined : v))) as J;
  delete out.presentedForm;
  if (out.text) delete out.text;
  if (Array.isArray(out.content)) for (const c of out.content) if (c?.attachment) delete c.attachment.data;
  if (JSON.stringify(out).length > MAX_PAYLOAD) return { resourceType: out.resourceType, id: out.id, note: 'Details were too large to keep.' };
  return out;
}

function interpretation(r: J, value: number | null): RecordIn['flag'] {
  const code = String(first(r.interpretation)?.coding?.[0]?.code ?? first(r.interpretation)?.text ?? r.interpretation?.coding?.[0]?.code ?? '').toUpperCase();
  if (code) {
    if (['H', 'HH', 'HU', '>', 'CRITICAL HIGH', 'HIGH'].includes(code)) return 'high';
    if (['L', 'LL', 'LU', '<', 'CRITICAL LOW', 'LOW'].includes(code)) return 'low';
    if (['A', 'AA', 'ABNORMAL', 'POS', 'DET', 'DETECTED', 'POSITIVE', 'ABN'].includes(code)) return 'abnormal';
    if (['N', 'NORMAL', 'NEG', 'ND', 'NEGATIVE'].includes(code)) return 'normal';
  }
  const rr = first(r.referenceRange);
  if (rr && value !== null) {
    const lo = rr.low?.value, hi = rr.high?.value;
    if (typeof hi === 'number' && value > hi) return 'high';
    if (typeof lo === 'number' && value < lo) return 'low';
    if (typeof lo === 'number' || typeof hi === 'number') return 'normal';
  }
  return null;
}

const categoryCodes = (r: J): string[] => (Array.isArray(r.category) ? r.category : r.category ? [r.category] : []).flatMap((c: J) => (c.coding ?? []).map((x: J) => String(x.code ?? '').toLowerCase()));

function medicationName(r: J): string | null {
  const direct = text(r.medicationCodeableConcept);
  if (direct) return direct;
  const ref = r.medicationReference;
  if (ref) {
    const id = typeof ref.reference === 'string' ? ref.reference.replace(/^#/, '') : '';
    const contained = (Array.isArray(r.contained) ? r.contained : []).find((c: J) => c.id === id || c.resourceType === 'Medication');
    return text(contained?.code) ?? (typeof ref.display === 'string' ? ref.display.slice(0, 200) : null);
  }
  return null;
}

/** One FHIR resource -> one stored record, or null when it is not something this Hub keeps. */
export function parseFhirResource(r: J): RecordIn | null {
  if (!r || typeof r !== 'object' || typeof r.resourceType !== 'string') return null;
  const id = typeof r.id === 'string' && r.id ? `${r.resourceType}-${r.id}` : null;
  if (!id) return null;
  const base = { id, status: status(r), details: slim(r) };
  switch (r.resourceType) {
    case 'Immunization': {
      const name = text(r.vaccineCode) ?? 'Vaccine';
      return { ...base, kind: 'immunization', name, date: day(r.occurrenceDateTime ?? r.date), valueNum: null, flag: null,
        details: { ...base.details, summary: { lot: r.lotNumber ?? null, manufacturer: r.manufacturer?.display ?? null, site: text(r.site) } } };
    }
    case 'Observation': {
      const cats = categoryCodes(r);
      const kind: RecordKind = cats.includes('laboratory') ? 'lab' : cats.includes('vital-signs') ? 'vital' : 'observation';
      const name = text(r.code) ?? 'Observation';
      const q = r.valueQuantity;
      const num = typeof q?.value === 'number' ? q.value : null;
      let valueText: string | null = null;
      if (num !== null) valueText = `${num}${q.unit ? ` ${q.unit}` : ''}`;
      else if (typeof r.valueString === 'string') valueText = r.valueString.slice(0, 300);
      else if (r.valueCodeableConcept) valueText = text(r.valueCodeableConcept);
      else if (Array.isArray(r.component) && r.component.length) {
        valueText = r.component.map((c: J) => `${text(c.code) ?? ''} ${typeof c.valueQuantity?.value === 'number' ? c.valueQuantity.value : ''}${c.valueQuantity?.unit ? ` ${c.valueQuantity.unit}` : ''}`.trim()).join(' / ').slice(0, 300);
      }
      const rr = first(r.referenceRange);
      const lo = typeof rr?.low?.value === 'number' ? rr.low.value : null, hi = typeof rr?.high?.value === 'number' ? rr.high.value : null;
      const ru = rr?.low?.unit ?? rr?.high?.unit ?? '';
      const range: string | null = !rr ? null : typeof rr.text === 'string' && rr.text.trim() ? rr.text.trim().slice(0, 80)
        : lo !== null && hi !== null ? `${lo}–${hi}${ru ? ` ${ru}` : ''}` : hi !== null ? `up to ${hi}${ru ? ` ${ru}` : ''}` : lo !== null ? `at least ${lo}${ru ? ` ${ru}` : ''}` : null;
      return { ...base, kind, name, date: day(r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued), valueNum: num, flag: interpretation(r, num),
        details: { ...base.details, summary: { value: valueText, unit: q?.unit ?? null, range } } };
    }
    case 'DiagnosticReport':
      return { ...base, kind: 'report', name: text(r.code) ?? 'Report', date: day(r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued), valueNum: null, flag: null,
        details: { ...base.details, summary: { conclusion: typeof r.conclusion === 'string' ? r.conclusion.slice(0, 600) : null, results: Array.isArray(r.result) ? r.result.length : 0 } } };
    case 'Condition':
      return { ...base, kind: 'condition', name: text(r.code) ?? 'Condition', date: day(r.onsetDateTime ?? r.dateRecorded ?? r.recordedDate), valueNum: null, flag: null,
        details: { ...base.details, summary: { abated: day(r.abatementDateTime) } } };
    case 'MedicationRequest': case 'MedicationStatement': case 'MedicationOrder': case 'MedicationDispense': case 'MedicationAdministration': {
      const dose = first(r.dosageInstruction ?? r.dosage);
      return { ...base, kind: 'medication', name: medicationName(r) ?? 'Medication', date: day(r.authoredOn ?? r.dateWritten ?? r.effectiveDateTime ?? r.whenHandedOver ?? r.effectivePeriod?.start), valueNum: null, flag: null,
        details: { ...base.details, summary: { directions: typeof dose?.text === 'string' ? dose.text.slice(0, 300) : null } } };
    }
    case 'AllergyIntolerance':
      return { ...base, kind: 'allergy', name: text(r.code ?? r.substance) ?? 'Allergy', date: day(r.recordedDate ?? r.onsetDateTime ?? r.recordedDate), valueNum: null, flag: null,
        details: { ...base.details, summary: { criticality: r.criticality ?? null, reactions: (Array.isArray(r.reaction) ? r.reaction : []).flatMap((x: J) => (x.manifestation ?? []).map((m: J) => text(m))).filter(Boolean).slice(0, 8) } } };
    case 'Procedure':
      return { ...base, kind: 'procedure', name: text(r.code) ?? 'Procedure', date: day(r.performedDateTime ?? r.performedPeriod?.start ?? r.date), valueNum: null, flag: null, details: base.details };
    case 'DocumentReference':
      return { ...base, kind: 'document', name: text(r.type) ?? (typeof r.description === 'string' ? r.description.slice(0, 200) : 'Document'), date: day(r.date ?? r.created), valueNum: null, flag: null, details: base.details };
    case 'Encounter':
      return { ...base, kind: 'other', name: text(first(r.type)) ?? text(r.class) ?? 'Visit', date: day(r.period?.start), valueNum: null, flag: null, details: base.details };
    default:
      return null;
  }
}

/** A single resource, or a Bundle of them. */
export function parseFhirJson(j: unknown): RecordIn[] {
  const out: RecordIn[] = [];
  const one = (r: unknown): void => { const p = parseFhirResource(r as J); if (p) out.push(p); };
  const root = j as J;
  if (root && root.resourceType === 'Bundle' && Array.isArray(root.entry)) for (const e of root.entry) one(e?.resource);
  else one(root);
  return out;
}
