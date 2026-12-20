// Punches that look wrong, for the owner to confirm or fix before they are
// billed. A flag is a question, never a refusal: a 15-hour day does happen.
import { breakMsWithin, punchHours, type PunchLike } from './punches.ts';
import { localDateKey, toMs } from './time.ts';

export type PunchFlag = 'running' | 'long' | 'no_break' | 'overlap';

export interface FlaggablePunch extends PunchLike {
  id: string;
  // The worker. Two people may be on site at once; one person can't be twice.
  userId: string;
  // The owner said these times are right.
  timeOk: boolean;
}

// Both limits are on hours net of breaks, as billed.
export const LONG_PUNCH_HOURS = 14;
export const NO_BREAK_HOURS = 10;

// `others` may include the punch itself. `timeZone` decides what "since an
// earlier day" means.
export function punchFlags(p: FlaggablePunch, others: readonly FlaggablePunch[], now: Date, timeZone: string): PunchFlag[] {
  const start = toMs(p.start);
  if (start == null) return [];
  const flags: PunchFlag[] = [];
  const open = toMs(p.end) == null;
  // Confirming a time can't confirm one that hasn't happened yet.
  if (open && localDateKey(p.start, timeZone)! < localDateKey(now, timeZone)!) flags.push('running');
  if (p.timeOk) return flags;

  const end = toMs(p.end) ?? now.getTime();
  const hours = punchHours(p);
  if (hours > LONG_PUNCH_HOURS) flags.push('long');
  else if (hours >= NO_BREAK_HOURS && breakMsWithin(p.breaks, start, end) === 0) flags.push('no_break');

  const overlaps = others.some((o) => {
    if (o.id === p.id || o.userId !== p.userId || o.timeOk) return false;
    const oStart = toMs(o.start);
    return oStart != null && oStart < end && (toMs(o.end) ?? now.getTime()) > start;
  });
  if (overlaps) flags.push('overlap');
  return flags;
}
