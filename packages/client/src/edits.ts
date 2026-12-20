// Turning an edited punch or expense into one list of changes for
// apply_changes. Each field is compared with the form the record opened as,
// so a field nobody touched is never written: the inputs hold whole minutes,
// and stored times have seconds.
import { fromZoned, localDateKey, parseAmount, toAmountInput, toDate, zonedIso } from '../../domain/src/index.ts';
import { newId, Refusal, type Company, type Op, type Row } from './context.ts';
import type { ExpenseView, PunchView } from './review.ts';

// Times are YYYY-MM-DDTHH:mm in company time, what a datetime-local input
// holds. '' is no time.
export interface PunchEdit {
  jobId: string;
  start: string;
  end: string;
  notes: string;
  // A new break brings its own id, so saving again after a lost reply can't
  // add it twice and take its time off the hours twice.
  breaks: { id?: string; start: string; end: string }[];
}

export interface ExpenseEdit {
  jobId: string;
  // As typed, in the company's number format.
  amount: string;
  merchant: string;
  description: string;
  // YYYY-MM-DD in company time.
  date: string;
}

const invalid = (message: string) => new Refusal('invalid', message);
const minute = (d: Date) => Math.floor(d.getTime() / 60_000);

function inputTime(value: string | null, timeZone: string): string {
  return zonedIso(value, timeZone)?.slice(0, 16) ?? '';
}

// The stored instant when the field still reads as it did, else what was typed.
function readTime(text: string, stored: string | null, timeZone: string): Date | null {
  if (text === '') return null;
  if (stored != null && text === inputTime(stored, timeZone)) return toDate(stored);
  const d = fromZoned(text, timeZone);
  if (!d) throw invalid(`“${text}” isn’t a time.`);
  return d;
}

export function punchForm(p: PunchView, timeZone: string): PunchEdit {
  return {
    jobId: p.jobId,
    start: inputTime(p.startAt, timeZone),
    end: inputTime(p.endAt, timeZone),
    notes: p.notes ?? '',
    breaks: p.breaks.map((b) => ({ id: b.id, start: inputTime(b.startAt, timeZone), end: inputTime(b.endAt, timeZone) })),
  };
}

export function punchOps(p: PunchView, edit: PunchEdit, timeZone: string): Op[] {
  const form = punchForm(p, timeZone);
  const set: Row = {};
  const ops: Op[] = [];
  if (edit.jobId !== form.jobId) set.job_id = edit.jobId;
  if (edit.notes !== form.notes) set.notes = edit.notes.trim() || null;

  // Times are judged together, and only when one of them changed: an imported
  // record with an odd break can still have its notes fixed.
  const timesChanged = edit.start !== form.start || edit.end !== form.end || JSON.stringify(edit.breaks) !== JSON.stringify(form.breaks);
  if (timesChanged) {
    const start = readTime(edit.start, p.startAt, timeZone);
    const end = readTime(edit.end, p.endAt, timeZone);
    if (!start) throw invalid('A punch needs a start.');
    if (!end && p.endAt) throw invalid('A finished punch needs an end.');
    if (end && end < start) throw invalid('The end is before the start.');
    if (edit.start !== form.start) set.start_at = start.toISOString();
    if (end && edit.end !== form.end) Object.assign(set, { end_at: end.toISOString(), status: 'clocked-out', end_source: 'manual' });

    const added: Row[] = [];
    for (const b of edit.breaks) {
      const stored = p.breaks.find((x) => x.id === b.id);
      const bStart = readTime(b.start, stored?.startAt ?? null, timeZone);
      const bEnd = readTime(b.end, stored?.endAt ?? null, timeZone);
      if (!bStart) throw invalid('A break has no start.');
      if (!bEnd && end) throw invalid('A break has no end.');
      if (bEnd && bEnd < bStart) throw invalid('A break ends before it starts.');
      // By the minute, as typed: the seconds a tap recorded don't count.
      if (minute(bStart) < minute(start) || (end && minute(bEnd!) > minute(end))) throw invalid('A break is outside the punch.');
      if (!stored) {
        added.push({ id: b.id ?? newId(), punch_id: p.id, start_at: bStart.toISOString(), end_at: bEnd?.toISOString() ?? null });
        continue;
      }
      const change: Row = {};
      if (b.start !== inputTime(stored.startAt, timeZone)) change.start_at = bStart.toISOString();
      if (b.end !== inputTime(stored.endAt, timeZone)) change.end_at = bEnd?.toISOString() ?? null;
      if (Object.keys(change).length) ops.push({ op: 'update', table: 'breaks', id: stored.id, set: change });
    }
    const kept = new Set(edit.breaks.map((b) => b.id));
    const removed = p.breaks.filter((b) => !kept.has(b.id)).map((b) => b.id);
    if (removed.length) ops.unshift({ op: 'delete', table: 'breaks', ids: removed });
    if (added.length) ops.push({ op: 'insert', table: 'breaks', rows: added, if_absent: true });
  }
  if (Object.keys(set).length) ops.unshift({ op: 'update', table: 'punches', id: p.id, set });
  return ops;
}

export function expenseForm(e: ExpenseView, company: Company): ExpenseEdit {
  return {
    jobId: e.jobId,
    amount: toAmountInput(e.amount, company.currency, { fixed: true }),
    merchant: e.merchant ?? '',
    description: e.description ?? '',
    date: localDateKey(e.spentAt, company.time_zone) ?? '',
  };
}

export function expenseOps(e: ExpenseView, edit: ExpenseEdit, company: Company): Op[] {
  const form = expenseForm(e, company);
  const set: Row = {};
  if (edit.jobId !== form.jobId) set.job_id = edit.jobId;
  if (edit.amount !== form.amount) {
    const amount = parseAmount(edit.amount, company.currency);
    if (!amount) throw invalid('Enter an amount above zero.');
    if (amount !== e.amount) set.amount = amount;
  }
  if (edit.merchant !== form.merchant) set.merchant = edit.merchant.trim() || null;
  if (edit.description !== form.description) set.description = edit.description.trim() || null;
  if (edit.date !== form.date) {
    // Another day, same time of day: receipts sort the way they were bought.
    const at = edit.date && fromZoned(`${edit.date}T${inputTime(e.spentAt, company.time_zone).slice(11)}`, company.time_zone);
    if (!at) throw invalid('Enter a date.');
    set.spent_at = at.toISOString();
  }
  return Object.keys(set).length ? [{ op: 'update', table: 'expenses', id: e.id, set }] : [];
}
