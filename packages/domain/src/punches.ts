// Punch and break math. A break doesn't stop a punch's clock, so billed hours
// are the clock-in/out span minus the breaks inside it.
//
// This feeds real money (invoice lines, the unbilled figure, report totals), so
// two clamps are not defensive noise:
//
//  - A break with NO end runs to the punch's end, not zero length. Clocking out
//    closes any open break, so this only happens on a hand-edited or imported
//    record, and reading it as zero would bill time the worker recorded as not
//    working.
//  - Breaks are clamped to the punch's own window, so a break an edit left
//    outside the punch can't deduct hours the punch never contained.
import { toDate, toMs, type TimeLike } from './time.ts';

export interface BreakLike {
  start: TimeLike;
  end?: TimeLike;
  note?: string | null;
}

export interface PunchLike {
  start: TimeLike;
  end?: TimeLike;
  breaks?: readonly BreakLike[] | null;
}

// Cap on breaks per punch; the database enforces the same number.
export const MAX_BREAKS = 100;

// Break time deducted from the window [start, end] (epoch ms), clamps applied.
export function breakMsWithin(breaks: readonly BreakLike[] | null | undefined, start: number, end: number): number {
  return (breaks ?? []).reduce((sum, b) => {
    const bStart = toMs(b.start);
    if (bStart == null) return sum;
    const bEnd = toMs(b.end) ?? end;
    const overlap = Math.min(bEnd, end) - Math.max(bStart, start);
    return sum + Math.max(0, overlap);
  }, 0);
}

// Billed hours on a finished punch, to two decimals. 0 while it's still open.
export function punchHours(punch: PunchLike): number {
  const start = toMs(punch.start);
  const end = toMs(punch.end);
  if (start == null || end == null) return 0;
  const breakMs = breakMsWithin(punch.breaks, start, end);
  return Math.max(0, Math.round(((end - start - breakMs) / 3_600_000) * 100) / 100);
}

// Worked milliseconds so far on an open or closed punch, net of breaks. For a
// running timer; billing uses punchHours.
export function punchElapsedMs(punch: PunchLike, now: Date): number {
  const start = toMs(punch.start);
  if (start == null) return 0;
  const end = toMs(punch.end) ?? now.getTime();
  if (end <= start) return 0;
  return Math.max(0, end - start - breakMsWithin(punch.breaks, start, end));
}

// Index of the break currently running (started, never ended), or -1.
export function openBreakIndex(punch: Pick<PunchLike, 'breaks'>): number {
  return (punch.breaks ?? []).findIndex((b) => !toDate(b.end));
}

export function isOnBreak(punch: Pick<PunchLike, 'breaks'>): boolean {
  return openBreakIndex(punch) >= 0;
}

// `breaks` with any open break closed at `at`, or null when nothing was open
// (null = don't write anything).
export function closeOpenBreaks<B extends BreakLike>(breaks: readonly B[], at: Date): B[] | null {
  if (!breaks.some((b) => !toDate(b.end))) return null;
  return breaks.map((b) => (toDate(b.end) ? b : { ...b, end: at }));
}
