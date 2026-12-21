// The calendar: a week of appointments to read, and the writes that book,
// change and cancel them. The forms speak what people type (HH:MM, empty for
// none); the writes are the database's own rows.
import { addDays } from '../../domain/src/index.ts';
import { matching, must, newId, Refusal, type Ctx, type Op, type Row } from './context.ts';

export interface AppointmentView {
  id: string;
  date: string;
  time: string | null;
  endTime: string | null;
  half: 'morning' | 'afternoon';
  kind: 'work' | 'walkthrough' | 'other';
  status: 'booked' | 'cancelled';
  customer: { id: string; name: string; phone: string | null; address: string | null };
  job: { id: string; name: string } | null;
  notes: string | null;
  tasks: string[];
  source: 'app' | 'web' | 'agent' | 'import';
  // The tasks as stored, so an edit keeps their ids and done marks.
  taskItems?: { id: string; text: string; done: boolean }[];
}

export interface AppointmentEdit {
  customerId: string;
  jobId: string;
  date: string;
  time: string;
  endTime: string;
  half: 'morning' | 'afternoon';
  kind: AppointmentView['kind'];
  notes: string;
  tasks: string[];
}

export const APPOINTMENT_COLUMNS = '*, customer:customers(id, name, phone, address), job:jobs(id, name)';
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const hhmm = (t: unknown): string | null => (t ? String(t).slice(0, 5) : null);

export function appointmentView(a: Row): AppointmentView {
  const items: { id: string; text: string; done: boolean }[] = Array.isArray(a.tasks) ? a.tasks : [];
  return {
    id: a.id,
    date: a.date,
    time: hhmm(a.time),
    endTime: hhmm(a.end_time),
    half: a.half,
    kind: a.kind,
    status: a.status,
    customer: a.customer
      ? { id: a.customer.id, name: a.customer.name, phone: a.customer.phone ?? null, address: a.customer.address ?? null }
      : { id: a.customer_id, name: '', phone: null, address: null },
    job: a.job ? { id: a.job.id, name: a.job.name } : null,
    notes: a.notes ?? null,
    tasks: items.map((t) => t.text),
    source: a.source,
    taskItems: items.map((t) => ({ id: t.id, text: t.text, done: !!t.done })),
  };
}

// Monday to Sunday of the week holding `anyDay`, with that week's visits:
// booked ones, and cancelled ones too when asked.
export async function weekOf(ctx: Ctx, anyDay: string, opts: { cancelled?: boolean } = {}): Promise<{ days: string[]; appointments: AppointmentView[] }> {
  if (!DAY.test(anyDay)) throw new Refusal('invalid', `"${anyDay}" isn’t a date. Use YYYY-MM-DD.`);
  const weekday = new Date(`${anyDay}T12:00:00Z`).getUTCDay(); // 0 is Sunday
  const first = addDays(anyDay, -((weekday + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  let q = ctx.db
    .from('appointments')
    .select(APPOINTMENT_COLUMNS)
    .eq('company_id', ctx.company.company_id)
    .gte('date', days[0])
    .lte('date', days[6])
    .order('date')
    .order('half')
    .order('time', { nullsFirst: false })
    .order('id');
  if (!opts.cancelled) q = q.eq('status', 'booked');
  const rows = await must<Row[]>(q);
  // Text order would put afternoon first.
  const part = (a: Row) => (a.half === 'morning' ? 0 : 1);
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : part(a) - part(b) || (a.time ? (b.time ? (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) : -1) : b.time ? 1 : 0)));
  return { days, appointments: rows.map(appointmentView) };
}

export function appointmentForm(a: AppointmentView | null, day: string): AppointmentEdit {
  if (!a) return { customerId: '', jobId: '', date: day, time: '', endTime: '', half: 'morning', kind: 'work', notes: '', tasks: [] };
  return {
    customerId: a.customer.id,
    jobId: a.job?.id ?? '',
    date: a.date,
    time: a.time ?? '',
    endTime: a.endTime ?? '',
    half: a.half,
    kind: a.kind,
    notes: a.notes ?? '',
    tasks: [...a.tasks],
  };
}

const halfOf = (time: string, half: AppointmentEdit['half']) => (time ? (Number(time.slice(0, 2)) < 12 ? 'morning' : 'afternoon') : half);

// What the owner typed, checked and tidied; throws a Refusal that says what to fix.
function clean(edit: AppointmentEdit) {
  if (!edit.customerId) throw new Refusal('invalid', 'Pick a customer.');
  if (!DAY.test(edit.date)) throw new Refusal('invalid', 'Pick the day of the visit.');
  if (edit.time && !CLOCK.test(edit.time)) throw new Refusal('invalid', `Start time "${edit.time}" isn’t a time. Use HH:MM.`);
  if (edit.endTime && !CLOCK.test(edit.endTime)) throw new Refusal('invalid', `End time "${edit.endTime}" isn’t a time. Use HH:MM.`);
  if (edit.endTime && !edit.time) throw new Refusal('invalid', 'An end time needs a start time.', 'Add a start time, or clear the end time.');
  if (edit.endTime && edit.endTime <= edit.time) throw new Refusal('invalid', 'The visit has to end after it starts.');
  return {
    time: edit.time || null,
    endTime: edit.endTime || null,
    half: halfOf(edit.time, edit.half),
    notes: edit.notes.trim() || null,
    tasks: edit.tasks.map((t) => t.trim()).filter(Boolean),
  };
}

// Tasks by text: one already on the visit keeps its id and done mark.
function taskRows(a: AppointmentView | null, texts: string[]) {
  const old = [...(a?.taskItems ?? [])];
  return texts.map((text) => {
    const i = old.findIndex((t) => t.text === text);
    return i >= 0 ? old.splice(i, 1)[0]! : { id: newId(), text, done: false };
  });
}

export function appointmentOps(a: AppointmentView | null, edit: AppointmentEdit): Op[] {
  const c = clean(edit);
  if (!a) {
    return [
      {
        op: 'insert',
        table: 'appointments',
        rows: [
          {
            id: newId(),
            customer_id: edit.customerId,
            job_id: edit.jobId || null,
            date: edit.date,
            time: c.time,
            end_time: c.endTime,
            half: c.half,
            kind: edit.kind,
            notes: c.notes,
            tasks: taskRows(null, c.tasks),
            status: 'booked',
            source: 'app',
          },
        ],
      },
    ];
  }
  const was = appointmentForm(a, a.date);
  const set: Record<string, unknown> = {};
  if (edit.customerId !== was.customerId) set.customer_id = edit.customerId;
  if (edit.jobId !== was.jobId) set.job_id = edit.jobId || null;
  if (edit.date !== was.date) set.date = edit.date;
  if (c.time !== (a.time ?? null)) set.time = c.time;
  if (c.endTime !== (a.endTime ?? null)) set.end_time = c.endTime;
  if (c.half !== a.half) set.half = c.half;
  if (edit.kind !== a.kind) set.kind = edit.kind;
  if (c.notes !== (a.notes?.trim() || null)) set.notes = c.notes;
  if (c.tasks.join('\n') !== a.tasks.join('\n')) set.tasks = taskRows(a, c.tasks);
  return Object.keys(set).length ? [{ op: 'update', table: 'appointments', id: a.id, set }] : [];
}

// Cancelling keeps the visit, so the books and the customer's history still show it.
export function cancelOps(a: AppointmentView): Op[] {
  return [{ op: 'update', table: 'appointments', id: a.id, set: { status: 'cancelled' } }];
}

// Up to 20 customers whose name, phone, email or address holds the text,
// those whose name starts with it first.
export async function customerChoices(ctx: Ctx, text: string): Promise<{ id: string; name: string }[]> {
  let q = ctx.db.from('customers').select('id, name').eq('company_id', ctx.company.company_id).order('name').order('id').limit(200);
  q = matching(q, text, ['name', 'phone', 'email', 'address']);
  const rows = await must<Row[]>(q);
  // The raw text, so "Smith, (Jr)" prefixes "Smith, (Jr) 100%"; trailing punctuation is still being typed.
  const start = text.trim().toLowerCase().replace(/[\s,()%_*\\]+$/, '');
  const rank = (r: Row) => (String(r.name).toLowerCase().startsWith(start) ? 0 : 1);
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => rank(x.r) - rank(y.r) || x.i - y.i)
    .slice(0, 20)
    .map(({ r }) => ({ id: r.id, name: r.name }));
}

// One customer's active jobs, for the job a visit belongs to.
export async function jobsOf(ctx: Ctx, customerId: string): Promise<{ id: string; name: string }[]> {
  const jobs = await must<Row[]>(
    ctx.db.from('jobs').select('id, name').eq('company_id', ctx.company.company_id).eq('customer_id', customerId).eq('status', 'active').eq('system', false).is('removed_at', null).order('name').order('id')
  );
  return jobs.map((j) => ({ id: j.id, name: j.name }));
}
