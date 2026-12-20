import { describe, expect, it } from 'vitest';
import { punchFlags, type FlaggablePunch } from '../src/index.ts';

const LA = 'America/Los_Angeles';
const HOUR = 3_600_000;
// December: Los Angeles is UTC-8.
const local = (text: string) => new Date(`${text}:00-08:00`);
const NOW = local('2026-12-20T20:00');

let n = 0;
const punch = (start: string, hours: number | null, over: Partial<FlaggablePunch> = {}): FlaggablePunch => ({
  id: `p${++n}`,
  userId: 'sam',
  timeOk: false,
  start: local(start),
  end: hours == null ? null : new Date(local(start).getTime() + hours * HOUR),
  breaks: [],
  ...over,
});
const lunch = (start: string, minutes = 30) => ({ start: local(start), end: new Date(local(start).getTime() + minutes * 60_000) });
const flags = (p: FlaggablePunch, others: FlaggablePunch[] = [], now = NOW) => punchFlags(p, others, now, LA);

describe('long punches', () => {
  it('14 hours is fine; a hair over is long', () => {
    // 14.5 h on the clock less half an hour.
    expect(flags(punch('2026-12-10T05:00', 14.5, { breaks: [lunch('2026-12-10T12:00')] }))).toEqual([]);
    expect(flags(punch('2026-12-10T05:00', 14.51, { breaks: [lunch('2026-12-10T12:00')] }))).toEqual(['long']);
  });

  it('10 hours or more needs a break', () => {
    expect(flags(punch('2026-12-10T06:00', 10))).toEqual(['no_break']);
    expect(flags(punch('2026-12-10T06:00', 9.99))).toEqual([]);
    expect(flags(punch('2026-12-10T06:00', 10.5, { breaks: [lunch('2026-12-10T12:00')] }))).toEqual([]);
  });

  it('long says it all: no second flag for the missing break', () => {
    expect(flags(punch('2026-12-10T05:00', 15))).toEqual(['long']);
  });
});

describe('running punches', () => {
  it('flags one left running since an earlier day', () => {
    expect(flags(punch('2026-12-19T08:00', null))).toEqual(['running']);
    expect(flags(punch('2026-12-20T08:00', null))).toEqual([]);
  });

  it('counts days on the company calendar, not in UTC', () => {
    expect(flags(punch('2026-12-20T15:00', null), [], local('2026-12-20T16:30'))).toEqual([]);
    expect(flags(punch('2026-12-20T23:00', null), [], local('2026-12-20T23:30'))).toEqual([]);
  });
});

describe('overlaps', () => {
  it('flags both punches when one person is in two places', () => {
    const a = punch('2026-12-10T08:00', 4);
    const b = punch('2026-12-10T11:00', 4);
    expect(flags(a, [a, b])).toEqual(['overlap']);
    expect(flags(b, [a, b])).toEqual(['overlap']);
  });

  it('two people may work at once, and one punch may start as another ends', () => {
    const a = punch('2026-12-10T08:00', 4);
    expect(flags(a, [punch('2026-12-10T11:00', 4, { userId: 'ana' })])).toEqual([]);
    const next = punch('2026-12-10T12:00', 3);
    expect(flags(a, [next])).toEqual([]);
    expect(flags(next, [a])).toEqual([]);
  });

  it('a running punch reaches to now', () => {
    const open = punch('2026-12-20T08:00', null);
    expect(flags(punch('2026-12-20T14:00', 2), [open])).toEqual(['overlap']);
    expect(flags(open, [punch('2026-12-20T14:00', 2)])).toEqual(['overlap']);
  });

  it('confirming either one settles it for both', () => {
    const a = punch('2026-12-10T08:00', 4, { timeOk: true });
    const b = punch('2026-12-10T11:00', 4);
    expect(flags(a, [b])).toEqual([]);
    expect(flags(b, [a])).toEqual([]);
  });
});

describe('confirmed punches', () => {
  it('confirming clears a missing break but never a clock still running', () => {
    expect(flags(punch('2026-12-10T06:00', 11, { timeOk: true }))).toEqual([]);
    expect(flags(punch('2026-12-19T08:00', null, { timeOk: true }))).toEqual(['running']);
  });
});
