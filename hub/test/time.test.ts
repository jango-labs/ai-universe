import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localToUtc, parseWhen } from '../src/core/time.ts';

test('local times convert correctly, including across daylight-saving changes', () => {
  assert.equal(localToUtc('2026-10-09T19:00', 'America/New_York'), '2026-10-09T23:00:00.000Z'); // EDT -4
  assert.equal(localToUtc('2026-12-09T19:00', 'America/New_York'), '2026-12-10T00:00:00.000Z'); // EST -5
  assert.equal(localToUtc('2026-03-08T02:30', 'America/New_York'), '2026-03-08T07:30:00.000Z'); // skipped hour moves forward to 3:30 EDT
  assert.equal(localToUtc('2026-11-01T01:30', 'America/New_York'), '2026-11-01T05:30:00.000Z'); // repeated hour: first occurrence
  assert.equal(localToUtc('2026-02-08T09:00', 'Asia/Kolkata'), '2026-02-08T03:30:00.000Z');
});

test('absolute instants pass through; bad input and bad zones are refused', () => {
  assert.equal(parseWhen('2026-10-09T19:00:00-04:00', 'Asia/Tokyo'), '2026-10-09T23:00:00.000Z');
  assert.throws(() => parseWhen('next thursday', 'America/New_York'), /Bad date/);
  assert.throws(() => localToUtc('2026-10-09T19:00', 'Not/AZone'), /Unknown timezone/);
});
