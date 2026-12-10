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
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
