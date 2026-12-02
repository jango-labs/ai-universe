import { bool, int, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { BY_KEY } from '../../services/health/metrics.ts';

const METRIC = { type: 'string', enum: Object.keys(BY_KEY), description: 'A measure, e.g. steps, resting_hr, hrv, weight, spo2, heart_rate, vo2max' } as Schema;
const KIND = { type: 'string', enum: ['immunization', 'lab', 'vital', 'condition', 'medication', 'allergy', 'procedure', 'report', 'document', 'observation', 'other'] } as Schema;

/** Argument descriptions for the Health tools. */
export const HEALTH_SCHEMAS: Record<string, Schema> = {
  health_status: obj({}),
  health_measures: obj({}),
  health_overview: obj({}),
  health_metric_series: obj({ metric: METRIC, days: int('How many days back from the newest data (default 30)', 1, 3650) }, ['metric']),
  health_sleep: obj({ days: int('How many nights back (default 14)', 1, 3650) }),
  health_workouts: obj({ days: int('How many days back (default 30)', 1, 3650), activity: str('Only this kind, e.g. running') }),
  health_records_list: obj({ kind: KIND, query: str('Part of a name, e.g. "tetanus" or "hemoglobin"'), from: str('YYYY-MM-DD'), to: str('YYYY-MM-DD'), limit: int('Most to return (default 50)', 1, 200) }),
  health_record_get: obj({ id: str('Record id from health_records_list') }, ['id']),
  health_lab_trend: obj({ name: str('Test name, e.g. "LDL" or "A1c"') }, ['name']),
  health_visit_summary: obj({ days: int('How far back to look (default 90)', 7, 365) }),
  health_routine_suggestion: obj({ weeks: int('How many weeks of workouts to learn from (default 8)', 2, 26) }),
  health_procedures_list: obj({}),
  health_procedure_save: obj({
    planId: str('Pass to change an existing schedule'), name: str('The procedure, e.g. "Colonoscopy"'),
    intervalYears: int('How often it repeats, in years, exactly as the owner said their doctor set it (never suggest one)', 1, 50), intervalMonths: int('How often it repeats, in months (use this or intervalYears, not both)', 1, 600),
    lastDoneOn: str('When it was last done, a date like 2026-03-15. Give this or nextDueOn.'), nextDueOn: str('When it is next due, a date like 2031-03-15. Give this or lastDoneOn.'),
    remindMonthsBefore: int('Remind this many months before the due date (default 6)', 0, 60), showNameInReminder: bool('True only if the OWNER asked for the name to appear in the reminder'),
    notes: str('Short note (optional)'), status: { type: 'string', enum: ['active', 'paused'] },
  }),
  health_procedure_done: obj({ planId: str('Schedule id from health_procedures_list'), doneOn: str('The day it was done (default today), a date like 2026-10-12') }, ['planId']),
  health_procedure_delete: obj({ planId: str('Schedule id from health_procedures_list') }, ['planId']),
};
void bool;
