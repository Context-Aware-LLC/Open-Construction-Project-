// Times as the owner reads them: in company time, never the browser's.
import { toDate } from '@open-construction/domain';

const formats = new Map<string, Intl.DateTimeFormat>();
function format(value: string, timeZone: string, name: string, options: Intl.DateTimeFormatOptions): string {
  const at = toDate(value);
  if (!at) return '';
  const key = `${name} ${timeZone}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat('en-US', { timeZone, ...options })));
  // Intl puts a narrow no-break space before AM; a plain one reads the same.
  return f.format(at).replace(/\u202f/g, ' ');
}

// "5:42 PM"
export const clock = (value: string, timeZone: string) => format(value, timeZone, 'clock', { hour: 'numeric', minute: '2-digit' });
// "Dec 19"
export const shortDay = (value: string, timeZone: string) => format(value, timeZone, 'day', { month: 'short', day: 'numeric' });
// "Dec 19, 5:42 PM"
export const moment = (value: string, timeZone: string) => `${shortDay(value, timeZone)}, ${clock(value, timeZone)}`;
// "Sun, Dec 20" for a calendar day, which has no time zone.
export const dayName = (day: string) => format(`${day}T12:00:00Z`, 'UTC', 'name', { weekday: 'short', month: 'short', day: 'numeric' });

// "8:00 AM to 5:42 PM"
export const span = (start: string, end: string | null, timeZone: string) =>
  end ? `${clock(start, timeZone)} to ${clock(end, timeZone)}` : `${clock(start, timeZone)}, still running`;

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
