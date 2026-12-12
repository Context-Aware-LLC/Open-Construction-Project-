import { describe, expect, it } from 'vitest';
import { addDays, fromZoned, localDateKey, zonedIso, zoneOffsetMinutes } from '../src/time.ts';

const LA = 'America/Los_Angeles';

describe('company wall clock', () => {
  it('knows the offset, summer and winter', () => {
    expect(zoneOffsetMinutes(new Date('2026-12-10T12:00:00Z'), LA)).toBe(-480);
    expect(zoneOffsetMinutes(new Date('2026-07-10T12:00:00Z'), LA)).toBe(-420);
    expect(zoneOffsetMinutes(new Date('2026-07-10T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
    expect(zoneOffsetMinutes(new Date('2026-07-10T12:00:00Z'), 'UTC')).toBe(0);
  });

  it('writes instants as local time with the offset', () => {
    expect(zonedIso('2026-12-10T16:00:00Z', LA)).toBe('2026-12-10T08:00:00-08:00');
    expect(zonedIso('2026-12-11T01:30:00Z', LA)).toBe('2026-12-10T17:30:00-08:00');
    expect(zonedIso('2026-07-10T06:00:00Z', 'Asia/Kolkata')).toBe('2026-07-10T11:30:00+05:30');
    expect(zonedIso(null, LA)).toBeNull();
  });

  it('reads local times in the company zone and exact times as given', () => {
    expect(fromZoned('2026-12-10T08:00', LA)!.toISOString()).toBe('2026-12-10T16:00:00.000Z');
    expect(fromZoned('2026-12-10', LA)!.toISOString()).toBe('2026-12-10T08:00:00.000Z');
    expect(fromZoned('2026-07-10 08:00:30', LA)!.toISOString()).toBe('2026-07-10T15:00:30.000Z');
    expect(fromZoned('2026-12-10T08:00:00Z', LA)!.toISOString()).toBe('2026-12-10T08:00:00.000Z');
    expect(fromZoned('2026-12-10T08:00:00-05:00', LA)!.toISOString()).toBe('2026-12-10T13:00:00.000Z');
    expect(fromZoned('tomorrow', LA)).toBeNull();
  });

  it('round-trips across daylight-saving changes', () => {
    // 2026-03-08: clocks jump 2:00 -> 3:00 in California; 2026-11-01 back.
    for (const local of ['2026-03-07T23:00', '2026-03-08T03:30', '2026-03-08T12:00', '2026-11-01T00:30', '2026-11-01T03:00']) {
      expect(zonedIso(fromZoned(local, LA), LA)!.slice(0, 16)).toBe(local);
    }
    expect(localDateKey(fromZoned('2026-12-10T23:30', LA), LA)).toBe('2026-12-10');
  });

  it('adds calendar days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-10', 0)).toBe('2026-12-10');
  });
});

describe('localDateKey with no time zone', () => {
  it('is the host\'s calendar day, without needing Intl (some phone engines lack formatToParts)', () => {
    const original = Intl.DateTimeFormat;
    Intl.DateTimeFormat = (() => { throw new Error('no Intl'); }) as unknown as typeof Intl.DateTimeFormat;
    try {
      expect(localDateKey(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
});
