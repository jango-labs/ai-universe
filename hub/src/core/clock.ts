export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** A clock tests can move forward by hand. */
export class FakeClock implements Clock {
  private t: number;
  constructor(startIso: string = '2026-10-02T12:00:00.000Z') {
    this.t = Date.parse(startIso);
  }
  now(): Date {
    return new Date(this.t);
  }
  advanceMs(ms: number): void {
    this.t += ms;
  }
  advanceHours(h: number): void {
    this.t += h * 3600_000;
  }
}

export function iso(d: Date): string {
  return d.toISOString();
}
