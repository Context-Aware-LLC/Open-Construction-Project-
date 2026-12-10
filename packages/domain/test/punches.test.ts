import { describe, expect, it } from 'vitest';
import {
  breakMsWithin,
  closeOpenBreaks,
  isOnBreak,
  openBreakIndex,
  punchElapsedMs,
  punchHours,
  type BreakLike,
  type PunchLike,
} from '../src/index.ts';

// Ported from the Pocket Secretary app's break and punch tests.
const HOUR = 3_600_000;
const T0 = new Date('2026-07-24T08:00:00Z').getTime();
const at = (hoursIn: number) => new Date(T0 + hoursIn * HOUR);
const punch = (over: Partial<PunchLike> = {}): PunchLike => ({ start: at(0), breaks: [], ...over });

describe('openBreakIndex / isOnBreak', () => {
  it('reports not-on-break for a punch with no breaks', () => {
    expect(isOnBreak(punch())).toBe(false);
    expect(openBreakIndex(punch())).toBe(-1);
  });

  it('reports not-on-break when every break has been closed', () => {
    expect(isOnBreak(punch({ breaks: [{ start: at(1), end: at(1.5) }] }))).toBe(false);
  });

  it('finds a break that was started and never ended (null or absent end)', () => {
    const p = punch({ breaks: [{ start: at(1), end: at(1.5) }, { start: at(3) }] });
    expect(isOnBreak(p)).toBe(true);
    expect(openBreakIndex(p)).toBe(1);
    expect(openBreakIndex(punch({ breaks: [{ start: at(3), end: null }] }))).toBe(0);
  });
});

describe('closeOpenBreaks', () => {
  it('returns null when nothing is open, so the caller writes nothing', () => {
    expect(closeOpenBreaks([{ start: at(1), end: at(2) }], at(5))).toBeNull();
    expect(closeOpenBreaks([], at(5))).toBeNull();
  });

  it('closes the open break and leaves closed ones untouched', () => {
    const breaks: BreakLike[] = [{ start: at(1), end: at(1.5) }, { start: at(3) }];
    expect(closeOpenBreaks(breaks, at(4))).toEqual([
      { start: at(1), end: at(1.5) },
      { start: at(3), end: at(4) },
    ]);
  });

  it('does not mutate the array it was given', () => {
    const breaks: BreakLike[] = [{ start: at(3) }];
    closeOpenBreaks(breaks, at(4));
    expect(breaks).toEqual([{ start: at(3) }]);
  });
});

describe('punchHours with breaks', () => {
  it('subtracts a closed break from billable time', () => {
    expect(punchHours(punch({ end: at(8), breaks: [{ start: at(4), end: at(4.5) }] }))).toBe(7.5);
  });

  it('subtracts several breaks', () => {
    const p = punch({ end: at(8), breaks: [{ start: at(2), end: at(2.25) }, { start: at(4), end: at(4.5) }] });
    expect(punchHours(p)).toBe(7.25);
  });

  it('treats an unended break as running to the clock-out, not as zero', () => {
    expect(punchHours(punch({ end: at(8), breaks: [{ start: at(6) }] }))).toBe(6);
  });

  it('clamps a break that extends past the clock-out', () => {
    expect(punchHours(punch({ end: at(8), breaks: [{ start: at(7), end: at(20) }] }))).toBe(7);
  });

  it('ignores a break that sits entirely outside the punch', () => {
    expect(punchHours(punch({ end: at(8), breaks: [{ start: at(20), end: at(21) }] }))).toBe(8);
  });

  it('never returns negative hours even if breaks exceed the punch', () => {
    expect(punchHours(punch({ end: at(2), breaks: [{ start: at(0), end: at(2) }] }))).toBe(0);
  });

  it('is still 0 for a punch that has not been clocked out', () => {
    expect(punchHours(punch({ breaks: [{ start: at(1), end: at(2) }] }))).toBe(0);
  });

  it('reads ISO strings, as Postgres returns them', () => {
    const p = punch({ start: at(0).toISOString(), end: at(8).toISOString(), breaks: [{ start: at(4).toISOString(), end: at(4.5).toISOString() }] });
    expect(punchHours(p)).toBe(7.5);
  });

  it('rounds to two decimals', () => {
    expect(punchHours(punch({ end: new Date(T0 + 7 * HOUR + 71_000) }))).toBe(7.02);
  });
});

describe('breakMsWithin', () => {
  it('deducts the same time punchHours does, clamps and all', () => {
    const breaks: BreakLike[] = [{ start: at(7), end: at(20) }];
    expect(breakMsWithin(breaks, at(0).getTime(), at(8).getTime())).toBe(HOUR);
    expect(punchHours(punch({ end: at(8), breaks }))).toBe(7);
  });
});

describe('punchElapsedMs', () => {
  it('runs an open punch to now, net of breaks', () => {
    expect(punchElapsedMs(punch({ breaks: [{ start: at(1), end: at(1.5) }] }), at(3))).toBe(2.5 * HOUR);
  });
});
