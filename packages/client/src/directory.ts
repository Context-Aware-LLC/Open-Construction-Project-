// The directory: customers to find, read, add, change and remove. The forms
// speak what people type; the writes are the database's own rows.
import { parseAmount, toAmountInput } from '../../domain/src/index.ts';
import { APPOINTMENT_COLUMNS, appointmentView, type AppointmentView } from './calendar.ts';
import { matching, money, must, newId, Refusal, today, type Company, type Ctx, type Op, type Row } from './context.ts';
import { unbilledByJob } from './work.ts';

export interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  // Issued, unpaid invoices on their jobs.
  owed: number;
  // Finished work not yet on an invoice.
  unbilled: number;
}

export interface CustomerView extends CustomerRow {
  notes: string | null;
  hourlyRate: number | null;
  language: 'en' | 'es' | null;
  jobs: { id: string; name: string; status: 'active' | 'archived'; rate: number | null }[];
  upcoming: AppointmentView[];
  unpaid: { id: string; number: number | null; total: number; dueDate: string | null }[];
}

export interface CustomerEdit {
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  // As typed, in the company's number format.
  hourlyRate: string;
  language: '' | 'en' | 'es';
}

const PAGE = 50;
// Ids travel in the address, so they go a hundred at a time.
const CHUNK = 100;

const chunks = <T>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

// What each customer owes and has unbilled, in a few queries however many
// customers there are: the same sums get_customer gives.
async function balances(ctx: Ctx, customerIds: string[]): Promise<Map<string, { owed: number; unbilled: number }>> {
  const result = new Map(customerIds.map((id) => [id, { owed: 0, unbilled: 0 }]));
  if (customerIds.length === 0) return result;
  const jobs = (await Promise.all(chunks(customerIds).map((c) => must<Row[]>(ctx.db.from('jobs').select('id, customer_id').in('customer_id', c))))).flat();
  const owner = new Map(jobs.map((j) => [j.id as string, j.customer_id as string]));
  const jobIds = [...owner.keys()];
  const [invoices, unbilled] = await Promise.all([
    Promise.all(chunks(jobIds).map((c) => must<Row[]>(ctx.db.from('invoices').select('job_id, total').in('job_id', c).eq('status', 'sent')))).then((r) => r.flat()),
    Promise.all(chunks(jobIds).map((c) => unbilledByJob(ctx, { jobIds: c }))).then((r) => r.flat()),
  ]);
  for (const i of invoices) result.get(owner.get(i.job_id)!)!.owed += Number(i.total);
  for (const u of unbilled) {
    const mine = owner.get(u.job_id);
    if (mine) result.get(mine)!.unbilled += u.amount;
  }
  for (const b of result.values()) {
    b.owed = money(ctx, b.owed);
    b.unbilled = money(ctx, b.unbilled);
  }
  return result;
}

const rowOf = (c: Row, b = { owed: 0, unbilled: 0 }): CustomerRow => ({
  id: c.id,
  name: c.name,
  phone: c.phone ?? null,
  email: c.email ?? null,
  address: c.address ?? null,
  owed: b.owed,
  unbilled: b.unbilled,
});

// One page of customers, by name. Search text matches name, phone, email or address.
export async function customerList(ctx: Ctx, opts: { text?: string; page?: number }): Promise<{ rows: CustomerRow[]; more: boolean }> {
  const from = (opts.page ?? 0) * PAGE;
  let q = ctx.db.from('customers').select('*').eq('company_id', ctx.company.company_id).order('name').order('id').range(from, from + PAGE);
  q = matching(q, opts.text, ['name', 'phone', 'email', 'address']);
  const found = await must<Row[]>(q);
  const shown = found.slice(0, PAGE);
  const sums = await balances(ctx, shown.map((c) => c.id));
  return { rows: shown.map((c) => rowOf(c, sums.get(c.id))), more: found.length > PAGE };
}

export async function customerView(ctx: Ctx, id: string): Promise<CustomerView> {
  const c = await must<Row | null>(ctx.db.from('customers').select('*').eq('id', id).maybeSingle());
  if (!c) throw new Refusal('not_found', 'No such customer.');
  const [jobs, upcoming] = await Promise.all([
    must<Row[]>(ctx.db.from('jobs').select('*').eq('customer_id', id).order('created_at', { ascending: false })),
    must<Row[]>(
      ctx.db.from('appointments').select(APPOINTMENT_COLUMNS).eq('customer_id', id).gte('date', today(ctx)).eq('status', 'booked').order('date').order('half').order('id')
    ),
  ]);
  const jobIds = jobs.map((j) => j.id);
  const [unpaid, unbilled] = await Promise.all([
    Promise.all(chunks(jobIds).map((p) => must<Row[]>(ctx.db.from('invoices').select('id, number, total, due_date, issued_at').in('job_id', p).eq('status', 'sent')))).then((r) => r.flat()),
    Promise.all(chunks(jobIds).map((p) => unbilledByJob(ctx, { jobIds: p }))).then((r) => r.flat()),
  ]);
  return {
    ...rowOf(c, { owed: money(ctx, unpaid.reduce((s, i) => s + Number(i.total), 0)), unbilled: money(ctx, unbilled.reduce((s, u) => s + u.amount, 0)) }),
    notes: c.notes ?? null,
    hourlyRate: c.hourly_rate == null ? null : Number(c.hourly_rate),
    language: c.language ?? null,
    jobs: jobs
      .filter((j) => !j.removed_at)
      .map((j) => ({ id: j.id, name: j.name, status: j.status, rate: j.hourly_rate == null ? null : Number(j.hourly_rate) })),
    upcoming: upcoming.map(appointmentView),
    unpaid: unpaid.map((i) => ({ id: i.id, number: i.number ?? null, total: Number(i.total), dueDate: i.due_date ?? null })),
  };
}

export function customerForm(c: CustomerView | null, company?: Pick<Company, 'currency'>): CustomerEdit {
  return {
    name: c?.name ?? '',
    phone: c?.phone ?? '',
    email: c?.email ?? '',
    address: c?.address ?? '',
    notes: c?.notes ?? '',
    hourlyRate: c?.hourlyRate == null ? '' : toAmountInput(c.hourlyRate, company?.currency, { fixed: true }),
    language: c?.language ?? '',
  };
}

const blank = (text: string) => text.trim() || null;

export function customerOps(c: CustomerView | null, edit: CustomerEdit, company: Company): Op[] {
  const name = edit.name.trim();
  if (!name) throw new Refusal('invalid', 'A customer needs a name.');
  const was = customerForm(c, company);
  // The rate is read only when its text changed, so an old rate with odd digits never blocks another edit.
  const rate = (): number | null => {
    if (!edit.hourlyRate.trim()) return null;
    const v = parseAmount(edit.hourlyRate, company.currency);
    if (v == null) throw new Refusal('invalid', `“${edit.hourlyRate}” isn’t an hourly rate.`, 'Use a number like 45.50, not negative.');
    return v;
  };
  if (!c) {
    return [
      {
        op: 'insert',
        table: 'customers',
        rows: [
          {
            id: newId(),
            name,
            phone: blank(edit.phone),
            email: blank(edit.email),
            address: blank(edit.address),
            notes: blank(edit.notes),
            hourly_rate: rate(),
            language: edit.language || null,
          },
        ],
      },
    ];
  }
  const set: Record<string, unknown> = {};
  if (name !== was.name) set.name = name;
  for (const k of ['phone', 'email', 'address', 'notes'] as const) {
    if (edit[k] !== was[k]) set[k] = blank(edit[k]);
  }
  if (edit.hourlyRate !== was.hourlyRate) set.hourly_rate = rate();
  if (edit.language !== was.language) set.language = edit.language || null;
  return Object.keys(set).length ? [{ op: 'update', table: 'customers', id: c.id, set }] : [];
}

// A record other records point at is refused as in_use, and nothing changes.
export function removeOps(table: 'customers' | 'jobs', id: string): Op[] {
  return [{ op: 'delete', table, ids: [id] }];
}

// When a customer can't be deleted, their finished jobs can leave the lists:
// every active job archived in one save.
export function archiveJobsOps(c: CustomerView, now: Date): Op[] {
  return c.jobs.filter((j) => j.status === 'active').map((j) => ({ op: 'update', table: 'jobs', id: j.id, set: { status: 'archived', archived_at: now.toISOString() } }));
}
