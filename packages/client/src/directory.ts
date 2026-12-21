// The directory: customers to find, read, add, change and remove. The forms
// speak what people type; the writes are the database's own rows.
import { carryFor, deriveSegments, openTaskIdsOf, parseAmount, toAmountInput, totalsByTask } from '../../domain/src/index.ts';
import { APPOINTMENT_COLUMNS, appointmentView, type AppointmentView } from './calendar.ts';
import { all, matching, money, must, newId, Refusal, today, type Company, type Ctx, type Op, type Row } from './context.ts';
import { listDocuments, type DocListItem } from './documents.ts';
import { EXPENSE_COLUMNS, expenseView, PUNCH_VIEW_COLUMNS, punchView, workerNames, type ExpenseView, type PunchView } from './review.ts';
import { asPunch, hoursOf, unbilledByJob } from './work.ts';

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
// The "no job" bucket is never removed.
export function removeOps(table: 'customers' | 'jobs', target: string | { id: string; system?: boolean }): Op[] {
  const { id, system } = typeof target === 'string' ? { id: target, system: false } : target;
  if (system) throw new Refusal('system_job', 'The “no job” bucket can’t be deleted.', 'Time clocked in with no job lands there until it is moved to a real job.');
  return [{ op: 'delete', table, ids: [id] }];
}

// Status and archived_at move together: archived has a time, active has none.
const archiveSet = (archived: boolean, now: Date) => ({ status: archived ? 'archived' : 'active', archived_at: archived ? now.toISOString() : null });

// When a customer can't be deleted, their finished jobs can leave the lists:
// every active job archived in one save.
export function archiveJobsOps(c: CustomerView, now: Date): Op[] {
  return c.jobs.filter((j) => j.status === 'active').map((j) => ({ op: 'update', table: 'jobs', id: j.id, set: archiveSet(true, now) }));
}

// ---------------------------------------------------------------------------
// Jobs

export interface JobRow {
  id: string;
  name: string;
  address: string;
  status: 'active' | 'archived';
  customer: { id: string; name: string } | null;
  // The job's own rate; null when it bills at the customer's or the company's.
  rate: number | null;
  unbilled: number;
  // The "no job" bucket.
  system: boolean;
}

export interface TaskView {
  id: string;
  text: string;
  done: boolean;
  categoryId: string | null;
  // As stored: may have gaps. taskOps renumbers.
  position: number;
  hours: number;
}

export interface JobView extends JobRow {
  autoClockIn: boolean;
  autoClockOut: boolean;
  documentLanguage: 'en' | 'es' | null;
  tasks: TaskView[];
  totalHours: number;
  // Newest first.
  punches: PunchView[];
  expenses: ExpenseView[];
  documents: DocListItem[];
  photos: { id: string; path: string; at: string }[];
}

export interface JobEdit {
  name: string;
  customerId: string;
  address: string;
  // As typed, in the company's number format.
  hourlyRate: string;
  autoClockIn: boolean;
  autoClockOut: boolean;
  documentLanguage: '' | 'en' | 'es';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// Hours spent on each task, from the moments work switched between tasks
// (get_job's tasks[].hours). Rows are the database's: the job's punches in
// time order, its work marks, its tasks.
export function hoursPerTask(ctx: Ctx, punches: Row[], marks: Row[], tasks: Row[]): Map<string, number> {
  const byPunch = new Map<string, Row[]>();
  for (const m of marks) byPunch.set(m.punch_id, [...(byPunch.get(m.punch_id) ?? []), m]);
  const markLike = (ms: Row[]) => ms.map((m) => ({ id: m.id, punchId: m.punch_id, at: m.at, taskId: m.task_id, categoryId: m.category_id, createdAt: m.created_at }));
  const marksByPunch = new Map([...byPunch].map(([k, v]) => [k, markLike(v)]));
  const jobPunches = punches.map((p) => ({ ...asPunch(p), id: p.id, jobId: p.job_id }));
  const openTasks = openTaskIdsOf(tasks.map((t) => ({ id: t.id, done: t.done })));
  const perTask = new Map<string, number>();
  for (const p of jobPunches) {
    const segs = deriveSegments(p, marksByPunch.get(p.id) ?? [], ctx.now, carryFor(p, jobPunches, marksByPunch, openTasks, ctx.company.time_zone));
    for (const [task, ms] of totalsByTask(segs)) perTask.set(task, (perTask.get(task) ?? 0) + ms);
  }
  return new Map([...perTask].map(([task, ms]) => [task, round2(ms / 3_600_000)]));
}

const jobRow = (j: Row, unbilled = 0): JobRow => ({
  id: j.id,
  name: j.name,
  address: j.address ?? '',
  status: j.status,
  customer: j.customer ? { id: j.customer.id, name: j.customer.name } : null,
  rate: j.hourly_rate == null ? null : Number(j.hourly_rate),
  unbilled,
  system: !!j.system,
});

// One page of jobs, newest first. Search text matches name or address.
export async function jobList(ctx: Ctx, opts: { text?: string; status?: 'active' | 'archived'; page?: number }): Promise<{ rows: JobRow[]; more: boolean }> {
  const from = (opts.page ?? 0) * PAGE;
  let q = ctx.db
    .from('jobs')
    .select('*, customer:customers(id, name)')
    .eq('company_id', ctx.company.company_id)
    .eq('system', false)
    .is('removed_at', null)
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, from + PAGE);
  if (opts.status) q = q.eq('status', opts.status);
  q = matching(q, opts.text, ['name', 'address']);
  const found = await must<Row[]>(q);
  const shown = found.slice(0, PAGE);
  const sums = new Map<string, number>();
  for (const u of (await Promise.all(chunks(shown.map((j) => j.id as string)).map((c) => unbilledByJob(ctx, { jobIds: c })))).flat()) sums.set(u.job_id, u.amount);
  return { rows: shown.map((j) => jobRow(j, sums.get(j.id))), more: found.length > PAGE };
}

export async function jobView(ctx: Ctx, id: string): Promise<JobView> {
  const cid = ctx.company.company_id;
  const j = await must<Row | null>(ctx.db.from('jobs').select('*, customer:customers(id, name)').eq('id', id).maybeSingle());
  if (!j || j.removed_at) throw new Refusal('not_found', 'No such job.');
  const mine = (table: string, columns: string) => ctx.db.from(table).select(columns).eq('company_id', cid).eq('job_id', id);
  const [tasks, punches, expenses, marks, unbilled, documents, photos, workerOf] = await Promise.all([
    must<Row[]>(mine('job_tasks', '*').order('position').order('id')),
    all((from, to) => mine('punches', PUNCH_VIEW_COLUMNS).order('start_at').order('id').range(from, to)),
    all((from, to) => mine('expenses', `${EXPENSE_COLUMNS}, job:jobs(name)`).order('spent_at', { ascending: false }).order('id').range(from, to)),
    all((from, to) => mine('work_marks', '*').order('id').range(from, to)),
    unbilledByJob(ctx, { jobIds: [id] }),
    listDocuments(ctx, { jobId: id }),
    all((from, to) => mine('attachments', 'id, storage_path, created_at').eq('kind', 'job_photo').order('created_at', { ascending: false }).order('id').range(from, to)),
    workerNames(ctx),
  ]);
  const hours = hoursPerTask(ctx, punches, marks, tasks);
  return {
    ...jobRow(j, unbilled[0]?.amount ?? 0),
    autoClockIn: !!j.auto_clock_in,
    autoClockOut: !!j.auto_clock_out,
    documentLanguage: j.document_language ?? null,
    tasks: tasks.map((t) => ({ id: t.id, text: t.text, done: t.done, categoryId: t.category_id ?? null, position: t.position, hours: hours.get(t.id) ?? 0 })),
    totalHours: round2(punches.reduce((s, p) => s + hoursOf(p), 0)),
    punches: punches.map((p) => punchView(ctx, p, workerOf)).reverse(),
    expenses: expenses.map(expenseView),
    documents,
    photos: photos.map((p) => ({ id: p.id, path: p.storage_path, at: p.created_at })),
  };
}

export function jobForm(j: JobView | null, company?: Pick<Company, 'currency'>): JobEdit {
  return {
    name: j?.name ?? '',
    customerId: j?.customer?.id ?? '',
    address: j?.address ?? '',
    hourlyRate: j?.rate == null ? '' : toAmountInput(j.rate, company?.currency, { fixed: true }),
    autoClockIn: j?.autoClockIn ?? true,
    autoClockOut: j?.autoClockOut ?? true,
    documentLanguage: j?.documentLanguage ?? '',
  };
}

export function jobOps(j: JobView | null, edit: JobEdit, company: Company): Op[] {
  const name = edit.name.trim();
  if (!name) throw new Refusal('invalid', 'A job needs a name.');
  if (j?.system && name !== j.name) throw new Refusal('system_job', 'The “no job” bucket keeps its name.', 'Move its time to a real job instead.');
  const was = jobForm(j, company);
  // Read only when its text changed, as for a customer. Zero is allowed: free work.
  const rate = (): number | null => {
    if (!edit.hourlyRate.trim()) return null;
    const v = parseAmount(edit.hourlyRate, company.currency);
    if (v == null) throw new Refusal('invalid', `“${edit.hourlyRate}” isn’t an hourly rate.`, 'Use a number like 45.50, not negative.');
    return v;
  };
  if (!j) {
    return [
      {
        op: 'insert',
        table: 'jobs',
        rows: [
          {
            id: newId(),
            name,
            customer_id: edit.customerId || null,
            address: edit.address.trim(),
            hourly_rate: rate(),
            auto_clock_in: edit.autoClockIn,
            auto_clock_out: edit.autoClockOut,
            document_language: edit.documentLanguage || null,
          },
        ],
      },
    ];
  }
  const set: Record<string, unknown> = {};
  if (name !== was.name) set.name = name;
  if (edit.customerId !== was.customerId) set.customer_id = edit.customerId || null;
  if (edit.address !== was.address) set.address = edit.address.trim();
  if (edit.hourlyRate !== was.hourlyRate) set.hourly_rate = rate();
  if (edit.autoClockIn !== was.autoClockIn) set.auto_clock_in = edit.autoClockIn;
  if (edit.autoClockOut !== was.autoClockOut) set.auto_clock_out = edit.autoClockOut;
  if (edit.documentLanguage !== was.documentLanguage) set.document_language = edit.documentLanguage || null;
  return Object.keys(set).length ? [{ op: 'update', table: 'jobs', id: j.id, set }] : [];
}

// Archived jobs leave the lists but keep every record.
export function archiveOps(j: JobView, archived: boolean, now = new Date()): Op[] {
  return [{ op: 'update', table: 'jobs', id: j.id, set: archiveSet(archived, now) }];
}

// The job's whole task list as the owner left it: new rows inserted, changed
// ones updated, missing ones deleted, positions 0..n with no gaps. Unchanged
// tasks write nothing, so their ids and hours stay.
export function taskOps(j: JobView, tasks: { id?: string; text: string; done: boolean; categoryId: string | null }[]): Op[] {
  const was = new Map(j.tasks.map((t) => [t.id, t]));
  const kept = new Set(tasks.map((t) => t.id).filter((id): id is string => !!id && was.has(id)));
  const removed = j.tasks.filter((t) => !kept.has(t.id)).map((t) => t.id);
  const updates: Op[] = [];
  const inserts: Record<string, unknown>[] = [];
  tasks.forEach((t, position) => {
    const text = t.text.trim();
    if (!text) throw new Refusal('invalid', 'A task needs some text.');
    const old = t.id ? was.get(t.id) : undefined;
    if (!old) {
      inserts.push({ id: t.id ?? newId(), job_id: j.id, text, done: t.done, category_id: t.categoryId, position });
      return;
    }
    const set: Record<string, unknown> = {};
    if (text !== old.text) set.text = text;
    if (t.done !== old.done) set.done = t.done;
    if (t.categoryId !== old.categoryId) set.category_id = t.categoryId;
    if (position !== old.position) set.position = position;
    if (Object.keys(set).length) updates.push({ op: 'update', table: 'job_tasks', id: old.id, set });
  });
  return [
    ...(removed.length ? [{ op: 'delete', table: 'job_tasks', ids: removed } as Op] : []),
    ...updates,
    ...(inserts.length ? [{ op: 'insert', table: 'job_tasks', rows: inserts } as Op] : []),
  ];
}

// A photo's bytes, downloaded with the caller's own session.
export async function photoBlob(ctx: Ctx, path: string): Promise<Blob> {
  if (!ctx.db.storage) throw new Refusal('unavailable', 'This connection can’t load photos.');
  const { data, error } = await ctx.db.storage.from('company-files').download(path);
  if (error || !data) throw new Refusal('not_found', 'That photo is missing from storage.', error?.message);
  return data;
}
