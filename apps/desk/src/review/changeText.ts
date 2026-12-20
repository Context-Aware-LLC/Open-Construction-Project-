// A change from the history, in words.
import { moneyText, type Change, type Ctx } from '@open-construction/client';
import { moment } from '../format.ts';

const NOUNS: Record<string, string> = {
  punches: 'time entry',
  work_marks: 'task switch',
  job_tasks: 'task',
  work_categories: 'work type',
  companies: 'business details',
  work_reports: 'report',
  work_report_lines: 'report line',
  attachments: 'file',
};
const VERBS = { insert: 'Added', update: 'Changed', delete: 'Deleted' };

// What is worth reading back on a new or deleted record; the rest is
// defaults and bookkeeping.
const FIELDS: Record<string, string> = {
  name: 'name',
  phone: 'phone',
  email: 'email',
  address: 'address',
  notes: 'notes',
  hourly_rate: 'rate',
  text: 'text',
  start_at: 'start',
  end_at: 'end',
  at: 'time',
  date: 'date',
  time: 'time',
  end_time: 'end time',
  half: 'part of day',
  amount: 'amount',
  merchant: 'bought from',
  description: 'description',
  spent_at: 'date',
  hours: 'hours',
  total: 'total',
  due_date: 'due',
  time_ok_at: 'times confirmed',
  delivered_at: 'sent to customer',
};
const MONEY = new Set(['amount', 'total', 'subtotal', 'tax_amount', 'hourly_rate', 'default_hourly_rate']);

export function changeTitle(c: Change): string {
  const noun = NOUNS[c.table] ?? c.table.replace(/s$/, '').replace(/_/g, ' ');
  return [VERBS[c.action], noun, c.label].filter(Boolean).join(' ');
}

function valueText(ctx: Ctx, field: string, v: unknown): string {
  if (v == null || v === '') return 'nothing';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (MONEY.has(field)) return moneyText(ctx, v as number);
  if (Array.isArray(v)) return v.some((x) => typeof x === 'object') ? `${v.length} items` : v.join(', ') || 'nothing';
  if (typeof v === 'object') return 'details';
  if (/_at$|^at$/.test(field)) return moment(String(v), ctx.company.time_zone);
  return String(v);
}

export function changeLines(ctx: Ctx, c: Change): string[] {
  const lines: string[] = [];
  for (const [field, { from, to }] of Object.entries(c.fields)) {
    if (c.action !== 'update') {
      const name = FIELDS[field];
      const raw = c.action === 'insert' ? to : from;
      const value = valueText(ctx, field, raw);
      // The title already says the label, and an empty field says nothing.
      if (name && raw != null && raw !== '' && value !== c.label) lines.push(`${name}: ${value}`);
    } else if (/_id$|_path$/.test(field)) {
      // An id means nothing to a person; that it moved does.
      lines.push(`${field.replace(/_(id|path)$/, '').replace(/_/g, ' ')} changed`);
    } else {
      lines.push(`${FIELDS[field] ?? field.replace(/_/g, ' ')}: ${valueText(ctx, field, from)} → ${valueText(ctx, field, to)}`);
    }
  }
  return lines;
}
