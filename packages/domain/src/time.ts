// Times arrive in three shapes: Date objects (in-app), ISO strings (Postgres
// timestamptz through PostgREST) and epoch milliseconds. Everything in this
// package reads them through toDate/toMs so callers never convert by hand.

export type TimeLike = Date | string | number | null | undefined;

export function toDate(value: TimeLike | unknown): Date | null {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  // Firestore Timestamps, during migration from the Firebase app.
  if (typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

export function toMs(value: TimeLike | unknown): number | null {
  return toDate(value)?.getTime() ?? null;
}

// The calendar day an instant falls on, 'YYYY-MM-DD', in the company's time
// zone. A server runs in UTC, so "same day" must never come from the host
// clock: a 6 pm punch in California is the next day in UTC. Undefined time
// zone = the host's own (what the phone app wants).
export function localDateKey(value: TimeLike | unknown, timeZone?: string): string | null {
  const d = toDate(value);
  if (!d) return null;
  if (!timeZone) {
    // No Intl here: some phone engines lack formatToParts.
    const two = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// Minutes the zone is ahead of UTC at that instant (-480 for California in
// winter).
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name ?? '');
  if (!m) return 0; // "GMT" alone: UTC
  const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return m[1] === '-' ? -minutes : minutes;
}

// An instant written as the company's wall clock with its offset:
// "2026-12-10T08:00:00-08:00". What agents read and repeat back to people.
export function zonedIso(value: TimeLike | unknown, timeZone: string): string | null {
  const d = toDate(value);
  if (!d) return null;
  const offset = zoneOffsetMinutes(d, timeZone);
  const wall = new Date(d.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${wall}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

// Reads a time an agent or person wrote. With an offset or Z it is exact;
// without one ("2026-12-10T08:00", or a bare date for midnight) it is the
// company's wall clock. Null when it isn't a time.
export function fromZoned(text: string, timeZone: string): Date | null {
  const m = LOCAL.exec(text.trim());
  if (!m) {
    const d = new Date(text);
    return /[zZ]|[+-]\d{2}:?\d{2}$/.test(text.trim()) && !Number.isNaN(d.getTime()) ? d : null;
  }
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  if (Number.isNaN(guess)) return null;
  // The offset depends on the instant; check it again on the far side of a
  // daylight-saving change.
  let t = guess - zoneOffsetMinutes(new Date(guess), timeZone) * 60_000;
  const second = guess - zoneOffsetMinutes(new Date(t), timeZone) * 60_000;
  if (second !== t) t = second;
  return new Date(t);
}

// 'YYYY-MM-DD' plus whole days, on the calendar (no clock involved).
export function addDays(dateKey: string, days: number): string {
  const [y, mo, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y!, mo! - 1, d! + days)).toISOString().slice(0, 10);
}
