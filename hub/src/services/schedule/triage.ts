import type { TaskRow } from '../tasks/service.ts';

export const DEFAULT_EFFORT_MIN = 30;

export interface TriageItem {
  taskId: string;
  title: string;
  effortMinutes: number;
  due: string | null;
  reason: string;
}

export interface Triage {
  freeMinutes: number;
  totalEffortMinutes: number;
  overloaded: boolean;
  do: TriageItem[];
  defer: TriageItem[];
  drop: TriageItem[];
  note: string;
}

const effortOf = (t: TaskRow): number => t.effort_minutes ?? DEFAULT_EFFORT_MIN;

/**
 * When the list is bigger than the time available, say so and rank what to do, defer or drop.
 * Hard deadlines come first; nothing is ever silently overbooked and the owner chooses.
 */
export function triage(tasks: TaskRow[], freeMinutes: number, rolloverCounts: Record<string, number> = {}): Triage {
  const total = tasks.reduce((n, t) => n + effortOf(t), 0);
  const rank = (t: TaskRow): [number, number, number, number] => [
    t.deadline_type === 'hard' ? 0 : t.deadline_type === 'soft' ? 1 : 2,
    t.priority ?? 3,
    t.due_at ? Date.parse(t.due_at) : Number.MAX_SAFE_INTEGER,
    effortOf(t),
  ];
  const sorted = [...tasks].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
    return 0;
  });
  const out: Triage = { freeMinutes, totalEffortMinutes: total, overloaded: total > freeMinutes, do: [], defer: [], drop: [], note: '' };
  let left = freeMinutes;
  const item = (t: TaskRow, reason: string): TriageItem => ({ taskId: t.id, title: t.title, effortMinutes: effortOf(t), due: t.due_at, reason });
  for (const t of sorted) {
    const e = effortOf(t);
    if (!out.overloaded || e <= left) {
      out.do.push(item(t, t.deadline_type === 'hard' ? 'hard deadline' : 'fits in the time available'));
      left -= e;
    } else if (t.deadline_type === 'hard') {
      out.do.push(item(t, 'hard deadline, but it does not fully fit: needs a decision from you'));
      left = Math.max(0, left - e);
    } else if ((t.priority ?? 3) >= 4 || (rolloverCounts[t.id] ?? 0) >= 3) {
      out.drop.push(item(t, (rolloverCounts[t.id] ?? 0) >= 3 ? 'has been pushed back 3+ times' : 'lowest priority, no hard deadline'));
    } else {
      out.defer.push(item(t, 'does not fit; no hard deadline'));
    }
  }
  out.note = out.overloaded
    ? `You have about ${Math.round(total / 6) / 10} hours of work for ${Math.round(freeMinutes / 6) / 10} hours of free time. I have not scheduled anything beyond what fits. Please choose what to do, defer or drop.`
    : 'Everything fits in the time available.';
  return out;
}
