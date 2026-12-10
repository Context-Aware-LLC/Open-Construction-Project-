// How a punch's time splits across the tasks worked during it. The one place
// this math lives: task totals, a punch's Work section and the work-types
// report all read it.
//
// Each work mark owns the time from its `at` to the next mark on the punch, or
// to the punch's end (now, while it runs), minus breaks. A mark with no task and
// no category is a stop: time from there is unsorted. Time before the first mark
// is unsorted too, unless the previous punch on the same job that day ended with
// a task still running (carryFor): a supply run that re-enters the geofence
// shouldn't turn the afternoon into Unsorted.
import { breakMsWithin, type PunchLike } from './punches.ts';
import { localDateKey, toMs, type TimeLike } from './time.ts';

export interface WorkMarkLike {
  id: string;
  punchId: string;
  at: TimeLike;
  taskId?: string | null;
  categoryId?: string | null;
  createdAt?: TimeLike;
}

export interface PunchWithIdLike extends PunchLike {
  id: string;
  jobId: string;
}

export interface Segment {
  start: Date;
  end: Date;
  // Net of breaks.
  ms: number;
  taskId?: string;
  categoryId?: string;
  // The mark this segment comes from; absent on leading unsorted or carried time.
  markId?: string;
  carried?: boolean;
}

export type Carry = { taskId?: string; categoryId?: string } | null;

type Point = { at: number; mark: WorkMarkLike };

function sortedMarks(marks: readonly WorkMarkLike[]): Point[] {
  return marks
    .map((mark) => ({ at: toMs(mark.at), created: toMs(mark.createdAt) ?? 0, mark }))
    .filter((p): p is { at: number; created: number; mark: WorkMarkLike } => p.at != null)
    .sort((a, b) => a.at - b.at || a.created - b.created)
    .map(({ at, mark }) => ({ at, mark }));
}

function labelOf(mark: WorkMarkLike): Pick<Segment, 'taskId' | 'categoryId'> {
  return {
    ...(mark.taskId ? { taskId: mark.taskId } : {}),
    ...(mark.categoryId ? { categoryId: mark.categoryId } : {}),
  };
}

export function deriveSegments(punch: PunchLike, marks: readonly WorkMarkLike[], now: Date, carry: Carry): Segment[] {
  const start = toMs(punch.start);
  if (start == null) return [];
  const end = toMs(punch.end) ?? now.getTime();
  if (end <= start) return [];
  const breaks = punch.breaks ?? [];

  // The latest mark at or before the start is clamped to it (a clock-in edited
  // later than the first mark); marks at or after the end are dropped.
  const points: Point[] = [];
  let before: Point | null = null;
  for (const p of sortedMarks(marks)) {
    if (p.at <= start) before = { at: start, mark: p.mark };
    else if (p.at < end) points.push(p);
  }
  if (before) points.unshift(before);

  // Same instant twice (a double tap): the later one wins.
  const deduped: Point[] = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (last && last.at === p.at) deduped[deduped.length - 1] = p;
    else deduped.push(p);
  }

  const segments: Segment[] = [];
  const push = (s: number, e: number, extra: Omit<Segment, 'start' | 'end' | 'ms'>) => {
    if (e <= s) return;
    segments.push({ start: new Date(s), end: new Date(e), ms: e - s - breakMsWithin(breaks, s, e), ...extra });
  };

  const firstAt = deduped[0]?.at ?? end;
  if (firstAt > start) {
    const lead = carry && (carry.taskId || carry.categoryId) ? { ...carry, carried: true } : {};
    push(start, firstAt, lead);
  }
  deduped.forEach((p, i) => {
    const next = deduped[i + 1]?.at ?? end;
    push(p.at, next, { ...labelOf(p.mark), markId: p.mark.id });
  });
  return segments;
}

// `openTaskIds`: the job's tasks not yet done. A punch with no marks of its own
// doesn't inherit a task that has since been ticked off or removed: that was
// finished between punches. A punch WITH marks keeps its carry: ticking
// mid-punch wrote a stop there, and the time before it was that task's.
// `timeZone` decides what "the same day" means; see localDateKey.
export function carryFor(
  punch: PunchWithIdLike,
  jobPunches: readonly PunchWithIdLike[],
  marksByPunch: ReadonlyMap<string, readonly WorkMarkLike[]>,
  openTaskIds?: ReadonlySet<string>,
  timeZone?: string
): Carry {
  const carry = inheritedCarry(punch, jobPunches, marksByPunch, 0, timeZone);
  if (!carry || !openTaskIds || !carry.taskId) return carry;
  if ((marksByPunch.get(punch.id) ?? []).length) return carry;
  return openTaskIds.has(carry.taskId) ? carry : null;
}

function inheritedCarry(
  punch: PunchWithIdLike,
  jobPunches: readonly PunchWithIdLike[],
  marksByPunch: ReadonlyMap<string, readonly WorkMarkLike[]>,
  depth: number,
  timeZone?: string
): Carry {
  const start = toMs(punch.start);
  if (start == null || depth > 20) return null;
  let prev: PunchWithIdLike | null = null;
  let prevEnd = -Infinity;
  for (const p of jobPunches) {
    if (p.id === punch.id || p.jobId !== punch.jobId) continue;
    const e = toMs(p.end);
    if (e == null || e > start || e <= prevEnd) continue;
    prev = p;
    prevEnd = e;
  }
  if (!prev || localDateKey(prev.start, timeZone) !== localDateKey(punch.start, timeZone)) return null;
  const marks = sortedMarks(marksByPunch.get(prev.id) ?? []).filter((p) => p.at < prevEnd);
  // A punch with no marks (a supply run between two stretches of the same
  // task) passes on whatever it carried itself.
  const last = marks[marks.length - 1]?.mark;
  if (!last) return inheritedCarry(prev, jobPunches, marksByPunch, depth + 1, timeZone);
  if (!last.taskId && !last.categoryId) return null;
  return labelOf(last);
}

export function totalsByTask(segs: readonly Segment[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of segs) if (s.taskId) out.set(s.taskId, (out.get(s.taskId) ?? 0) + s.ms);
  return out;
}

// Null key = unsorted.
export function totalsByCategory(segs: readonly Segment[]): Map<string | null, number> {
  const out = new Map<string | null, number>();
  for (const s of segs) {
    const key = s.categoryId ?? null;
    out.set(key, (out.get(key) ?? 0) + s.ms);
  }
  return out;
}

export function currentTaskId(segs: readonly Segment[], punchOpen: boolean): string | null {
  if (!punchOpen) return null;
  return segs[segs.length - 1]?.taskId ?? null;
}

// The ids of a task list's unfinished tasks, for carryFor. Undefined when there
// is no list to judge by (then nothing is dropped).
export function openTaskIdsOf(tasks: readonly { id: string; done: boolean }[] | undefined): Set<string> | undefined {
  return tasks ? new Set(tasks.filter((x) => !x.done).map((x) => x.id)) : undefined;
}

// Where a new hand-added mark goes: the punch's start when nothing is marked
// yet (replacing any carry), else the middle of the last stretch, so it splits
// something the user can then drag to the truth.
export function entryTime(segs: readonly Segment[], punchStart: Date): Date {
  const last = segs[segs.length - 1];
  if (!last || !segs.some((s) => s.markId)) return punchStart;
  return new Date((last.start.getTime() + last.end.getTime()) / 2);
}
