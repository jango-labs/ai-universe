import type { ToolRegistry } from '../permissions/registry.ts';

/** Throwaway tools, one per permission class, used only by tests and `hub demo`. They touch nothing real. */
export interface DemoSink {
  ran: string[];
  /** Bump this to simulate the underlying data changing. */
  dataVersion: number;
}

export function registerDemoTools(registry: ToolRegistry, sink: DemoSink): void {
  registry.register<{ note?: string }>({
    name: 'demo_read', description: 'demo', permClass: 'READ',
    handler: (a) => {
      sink.ran.push('demo_read');
      return { result: { echo: a.note ?? null }, accessed: [{ source: 'demo', count: 3 }] };
    },
  });
  registry.register<{ note?: string }>({
    name: 'demo_prepare', description: 'demo', permClass: 'PREPARE',
    handler: (a) => {
      sink.ran.push('demo_prepare');
      return { result: { draft: `Draft: ${a.note ?? ''}` } };
    },
  });
  registry.register<{ calendar: string; attendees?: string[]; note?: string }>({
    name: 'demo_confirm', description: 'demo', permClass: 'CONFIRM', standingEligible: true,
    describe: (a) => ({ human: `Create demo item on calendar ${a.calendar}`, affectedParties: a.attendees ?? [], undoable: true }),
    fingerprint: () => `v${sink.dataVersion}`,
    scopeFacts: (a) => ({ calendar: a.calendar, hasAttendees: (a.attendees ?? []).length > 0 }),
    handler: (a) => {
      sink.ran.push('demo_confirm');
      return { result: { created: true }, target: [a.calendar], undoInfo: { delete: 'x' } };
    },
  });
  registry.register<{ what: string }>({
    name: 'demo_confirm_always', description: 'demo', permClass: 'CONFIRM_ALWAYS',
    describe: (a) => ({ human: `Delete ${a.what}`, undoable: false }),
    fingerprint: () => `v${sink.dataVersion}`,
    handler: (a) => {
      sink.ran.push('demo_confirm_always');
      return { result: { deleted: a.what } };
    },
  });
  registry.register<Record<string, never>>({
    name: 'demo_disabled', description: 'demo', permClass: 'DISABLED',
    handler: () => {
      sink.ran.push('demo_disabled');
      return { result: 'should never run' };
    },
  });
  registry.register<Record<string, never>>({
    name: 'demo_throw', description: 'demo', permClass: 'READ',
    handler: () => {
      throw new Error('demo failure');
    },
  });
}
