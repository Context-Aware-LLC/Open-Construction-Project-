import { describe, expect, it } from 'vitest';
import {
  carryFor,
  currentTaskId,
  deriveSegments,
  entryTime,
  punchHours,
  totalsByCategory,
  totalsByTask,
  type BreakLike,
  type PunchWithIdLike,
  type WorkMarkLike,
} from '../src/index.ts';

// Ported from the Pocket Secretary app's tests unchanged in substance: these are
// the golden cases that keep the agent, the web desk and the phone agreeing.
type PunchWithId = PunchWithIdLike & { end?: Date | undefined; status?: string };
type Break = BreakLike;
type WorkMarkWithId = WorkMarkLike;

const H = 3_600_000;
const day = (h: number, m = 0, d = 10) => new Date(2026, 10, d, h, m);
const hours = (ms: number) => ms / H;

const punch = (over: Partial<PunchWithId> = {}): PunchWithId =>
  ({
    id: 'p1',
    jobId: 'j1',
    employeeId: 'u1',
    start: day(8),
    end: day(16),
    status: 'clocked-out',
    source: 'manual',
    breaks: [] as Break[],
    photoUrls: [],
    billingStatus: 'unbilled',
    invoiceId: null,
    ...over,
  }) as PunchWithId;

let n = 0;
const mark = (at: Date, taskId?: string, categoryId?: string, punchId = 'p1'): WorkMarkWithId => ({
  id: `m${++n}`,
  punchId,
  at,
  ...(taskId ? { taskId } : {}),
  ...(categoryId ? { categoryId } : {}),
  createdAt: at,
});

const NOW = day(20);

describe('deriveSegments', () => {
  it('no marks → one unsorted segment of 8h', () => {
    const segs = deriveSegments(punch(), [], NOW, null);
    expect(segs).toHaveLength(1);
    expect(segs[0].taskId).toBeUndefined();
    expect(hours(segs[0].ms)).toBe(8);
  });

  it('marks at 09:00 (A) and 12:00 (B) → unsorted 1h, A 3h, B 4h', () => {
    const segs = deriveSegments(punch(), [mark(day(12), 'B', 'tile'), mark(day(9), 'A', 'demo')], NOW, null);
    expect(segs.map((s) => [s.taskId ?? null, hours(s.ms)])).toEqual([
      [null, 1],
      ['A', 3],
      ['B', 4],
    ]);
    expect(segs[1].categoryId).toBe('demo');
    expect(segs[1].markId).toBeDefined();
  });

  it('30-min break 12:00–12:30 is taken out of B → B 3.5h', () => {
    const p = punch({ breaks: [{ start: day(12), end: day(12, 30) }] });
    const segs = deriveSegments(p, [mark(day(9), 'A'), mark(day(12), 'B')], NOW, null);
    expect(hours(segs.find((s) => s.taskId === 'B')!.ms)).toBe(3.5);
  });

  it('unended break from 15:00 runs to clock-out → B loses 1h', () => {
    const p = punch({ breaks: [{ start: day(15) }] });
    const segs = deriveSegments(p, [mark(day(9), 'A'), mark(day(12), 'B')], NOW, null);
    expect(hours(segs.find((s) => s.taskId === 'B')!.ms)).toBe(3);
  });

  it('stop mark at 14:00 → B 2h then unsorted 2h', () => {
    const segs = deriveSegments(punch(), [mark(day(9), 'A'), mark(day(12), 'B'), mark(day(14))], NOW, null);
    expect(segs.slice(2).map((s) => [s.taskId ?? null, hours(s.ms)])).toEqual([
      ['B', 2],
      [null, 2],
    ]);
  });

  it('mark at 07:00 with punch start edited to 08:00 is clamped to 08:00', () => {
    const segs = deriveSegments(punch(), [mark(day(7), 'A')], NOW, null);
    expect(segs).toHaveLength(1);
    expect(segs[0].taskId).toBe('A');
    expect(segs[0].start).toEqual(day(8));
    expect(hours(segs[0].ms)).toBe(8);
  });

  it('mark at 17:00 with end edited to 16:00 is dropped', () => {
    const segs = deriveSegments(punch(), [mark(day(9), 'A'), mark(day(17), 'B')], NOW, null);
    expect(segs.some((s) => s.taskId === 'B')).toBe(false);
  });

  it('sum of segment ms equals punchHours', () => {
    const p = punch({ breaks: [{ start: day(10), end: day(10, 20) }, { start: day(15) }] });
    const segs = deriveSegments(p, [mark(day(7), 'A'), mark(day(9, 10), 'B'), mark(day(13)), mark(day(17), 'C')], NOW, null);
    const total = segs.reduce((s, x) => s + x.ms, 0);
    expect(Math.round(hours(total) * 100) / 100).toBe(punchHours(p));
  });

  it('two marks at the same instant → no zero-length segment', () => {
    const segs = deriveSegments(punch(), [mark(day(9), 'A'), mark(day(9), 'B')], NOW, null);
    expect(segs.every((s) => s.ms > 0)).toBe(true);
    expect(segs.map((s) => s.taskId ?? null)).toEqual([null, 'B']);
  });

  it('open punch runs to now', () => {
    const segs = deriveSegments(punch({ end: undefined, status: 'clocked-in' }), [mark(day(9), 'A')], day(11), null);
    expect(hours(segs[segs.length - 1].ms)).toBe(2);
  });

  it('carry fills the time before the first mark', () => {
    const segs = deriveSegments(punch(), [mark(day(12), 'B')], NOW, { taskId: 'A', categoryId: 'demo' });
    expect(segs[0]).toMatchObject({ taskId: 'A', categoryId: 'demo', carried: true });
    expect(hours(segs[0].ms)).toBe(4);
  });

  it('reads Firestore Timestamps and ISO strings', () => {
    const ts = (d: Date) => ({ toDate: () => d }) as unknown as Date;
    const p = punch({ start: ts(day(8)), end: ts(day(10)) });
    const segs = deriveSegments(p, [{ ...mark(day(9), 'A'), at: ts(day(9)) }], NOW, null);
    expect(segs.map((s) => hours(s.ms))).toEqual([1, 1]);
    const iso = punch({ start: day(8).toISOString() as unknown as Date, end: day(10).toISOString() as unknown as Date });
    expect(deriveSegments(iso, [mark(day(9), 'A')], NOW, null).map((s) => hours(s.ms))).toEqual([1, 1]);
  });
});

describe('carryFor', () => {
  const morning = punch({ id: 'p0', start: day(7), end: day(10) });
  const afternoon = punch({ id: 'p1', start: day(11), end: day(16) });

  it('same job same day with running last mark → carry', () => {
    const marks = new Map([['p0', [mark(day(8), 'A', 'demo', 'p0')]]]);
    expect(carryFor(afternoon, [morning, afternoon], marks)).toEqual({ taskId: 'A', categoryId: 'demo' });
  });

  it('previous day → null', () => {
    const yesterday = punch({ id: 'p0', start: day(7, 0, 9), end: day(10, 0, 9) });
    const marks = new Map([['p0', [mark(day(8, 0, 9), 'A', 'demo', 'p0')]]]);
    expect(carryFor(afternoon, [yesterday, afternoon], marks)).toBeNull();
  });

  it('last mark a stop → null', () => {
    const marks = new Map([['p0', [mark(day(8), 'A', 'demo', 'p0'), mark(day(9), undefined, undefined, 'p0')]]]);
    expect(carryFor(afternoon, [morning, afternoon], marks)).toBeNull();
  });

  it('chains through a same-day punch with no marks (two supply runs)', () => {
    const run = punch({ id: 'pr', start: day(10, 15), end: day(10, 45) });
    const marks = new Map([['p0', [mark(day(8), 'A', 'demo', 'p0')]]]);
    expect(carryFor(afternoon, [morning, run, afternoon], marks)).toEqual({ taskId: 'A', categoryId: 'demo' });
  });

  it('drops a done or removed task when the punch has no marks of its own', () => {
    const marks = new Map([['p0', [mark(day(8), 'A', 'demo', 'p0')]]]);
    expect(carryFor(afternoon, [morning, afternoon], marks, new Set(['B']))).toBeNull();
  });

  it('keeps a done task when the punch has its own marks (it was ticked mid-punch)', () => {
    const marks = new Map([
      ['p0', [mark(day(8), 'A', 'demo', 'p0')]],
      ['p1', [mark(day(13), undefined, undefined, 'p1')]],
    ]);
    expect(carryFor(afternoon, [morning, afternoon], marks, new Set(['B']))).toEqual({ taskId: 'A', categoryId: 'demo' });
  });

  it('no previous punch → null', () => {
    expect(carryFor(afternoon, [afternoon], new Map())).toBeNull();
  });

  it('judges "same day" in the company time zone, not the server clock', () => {
    // 15:00 and 19:30 Pacific on Nov 10 are the same local day but straddle
    // midnight UTC; a UTC server must still carry the task over.
    const late = punch({ id: 'p1', start: new Date('2026-11-11T03:30:00Z'), end: new Date('2026-11-11T04:00:00Z') });
    const early = punch({ id: 'p0', start: new Date('2026-11-10T23:00:00Z'), end: new Date('2026-11-10T23:30:00Z') });
    const marks = new Map([['p0', [mark(new Date('2026-11-10T23:10:00Z'), 'A', 'demo', 'p0')]]]);
    expect(carryFor(late, [early, late], marks, undefined, 'America/Los_Angeles')).toEqual({ taskId: 'A', categoryId: 'demo' });
    expect(carryFor(late, [early, late], marks, undefined, 'UTC')).toBeNull();
  });
});

describe('totals', () => {
  it('totalsByTask counts a task id that no longer exists on the job', () => {
    const segs = deriveSegments(punch(), [mark(day(8), 'gone', 'demo')], NOW, null);
    expect(hours(totalsByTask(segs).get('gone')!)).toBe(8);
  });

  it('totalsByCategory puts unsorted under null', () => {
    const segs = deriveSegments(punch(), [mark(day(12), 'B', 'tile')], NOW, null);
    const by = totalsByCategory(segs);
    expect(hours(by.get(null)!)).toBe(4);
    expect(hours(by.get('tile')!)).toBe(4);
  });

  it('currentTaskId is the last segment task on an open punch only', () => {
    const segs = deriveSegments(punch({ end: undefined }), [mark(day(9), 'A')], day(11), null);
    expect(currentTaskId(segs, true)).toBe('A');
    expect(currentTaskId(segs, false)).toBeNull();
    const stopped = deriveSegments(punch({ end: undefined }), [mark(day(9), 'A'), mark(day(10))], day(11), null);
    expect(currentTaskId(stopped, true)).toBeNull();
  });
});

describe('entryTime', () => {
  it("is the punch start when nothing is marked, else the middle of the last stretch", () => {
    expect(entryTime(deriveSegments(punch(), [], NOW, null), day(8))).toEqual(day(8));
    expect(entryTime(deriveSegments(punch(), [mark(day(12), 'A')], NOW, null), day(8))).toEqual(day(14));
  });
});
