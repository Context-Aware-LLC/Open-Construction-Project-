// The calendar: appointments with customers.
import { z } from 'npm:zod@^4.3.6';
import { addDays } from '../../../../packages/domain/src/index.ts';
import { apply, date, id, local, must, today, ToolError, type Ctx, type Row } from '../context.ts';
import { tool } from '../tool.ts';
import { hoursOf, PUNCH_COLUMNS } from '../work.ts';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const appointmentFields = {
  customer_id: z.string().uuid(),
  job_id: z.string().uuid().nullish(),
  date: date('The day'),
  time: clock.nullish().describe('Start time HH:MM, company time. Omit for a morning/afternoon booking.'),
  end_time: clock.nullish().describe('End time HH:MM, if known.'),
  half: z.enum(['morning', 'afternoon']).optional().describe('Morning or afternoon; worked out from time when a time is given.'),
  kind: z.enum(['work', 'walkthrough', 'other']).optional().describe('work (default), walkthrough (an estimate visit) or other.'),
  notes: z.string().max(5000).nullish(),
  tasks: z.array(z.string().min(1).max(500)).max(50).optional().describe('What to do on the visit.'),
};

function halfOf(time: string | null | undefined, half: string | undefined): string {
  if (half) return half;
  if (time) return Number(time.slice(0, 2)) < 12 ? 'morning' : 'afternoon';
  throw new ToolError('invalid', 'Give a time or say morning or afternoon.');
}

function appointmentOut(a: Row) {
  return {
    id: a.id,
    date: a.date,
    time: a.time ? String(a.time).slice(0, 5) : null,
    end_time: a.end_time ? String(a.end_time).slice(0, 5) : null,
    half: a.half,
    kind: a.kind,
    status: a.status,
    customer: a.customer ? { id: a.customer.id, name: a.customer.name, phone: a.customer.phone, address: a.customer.address } : { id: a.customer_id },
    job: a.job ? { id: a.job.id, name: a.job.name, address: a.job.address } : null,
    notes: a.notes,
    tasks: a.tasks,
    booked_by: a.source === 'web' ? 'customer (booking page)' : a.source,
  };
}

async function workingNow(ctx: Ctx) {
  const open = await must<Row[]>(
    ctx.db.from('punches').select(`${PUNCH_COLUMNS}, job:jobs(id, name)`).eq('company_id', ctx.company.company_id).is('end_at', null).order('start_at', { ascending: false }).limit(1)
  );
  const p = open[0];
  if (!p) return null;
  const onBreak = (p.breaks ?? []).find((b: Row) => !b.end_at);
  return {
    punch_id: p.id,
    job: p.job,
    since: local(ctx, p.start_at),
    hours_so_far: hoursOf({ ...p, end_at: ctx.now.toISOString() }),
    on_break_since: onBreak ? local(ctx, onBreak.start_at) : null,
  };
}

export const scheduleTools = [
  tool({
    name: 'get_agenda',
    level: 'look',
    kind: 'read',
    title: 'Agenda',
    description:
      'Booked appointments for a day or a stretch of days (today by default), each with its customer and job, plus whether the owner is clocked in right now. Use it before saying someone is free.',
    input: {
      from: date('First day').optional(),
      days: z.number().int().min(1).max(62).optional().describe('How many days from the first (default 1).'),
      include_cancelled: z.boolean().optional(),
    },
    async run(args, ctx) {
      const from = args.from ?? today(ctx);
      const to = addDays(from, (args.days ?? 1) - 1);
      let q = ctx.db
        .from('appointments')
        .select('*, customer:customers(id, name, phone, address), job:jobs(id, name, address)')
        .eq('company_id', ctx.company.company_id)
        .gte('date', from)
        .lte('date', to)
        .order('date')
        .order('half')
        .order('time', { nullsFirst: false });
      if (!args.include_cancelled) q = q.eq('status', 'booked');
      const [appointments, working] = await Promise.all([must<Row[]>(q), workingNow(ctx)]);
      return { from, to, appointments: appointments.map(appointmentOut), working_now: working };
    },
  }),

  tool({
    name: 'book_appointments',
    level: 'paperwork',
    kind: 'write',
    title: 'Book appointments',
    description:
      'Put one or more visits on the calendar (up to 200, e.g. importing a calendar). Book by a time, or by morning/afternoon. Check get_agenda first so you don’t double-book. Retry-safe with your own UUIDs.',
    input: { appointments: z.array(z.object({ id: z.string().uuid().optional(), ...appointmentFields })).min(1).max(200) },
    async run({ appointments }, ctx) {
      const rows = appointments.map((a) => ({
        ...a,
        half: halfOf(a.time, a.half),
        kind: a.kind ?? 'work',
        tasks: (a.tasks ?? []).map((text) => ({ id: crypto.randomUUID(), text, done: false })),
        source: 'agent',
      }));
      const [res] = await apply(ctx, [{ op: 'insert', table: 'appointments', rows, if_absent: true }]);
      const made = res!.rows!.map((r) => r.id);
      const out = await must<Row[]>(ctx.db.from('appointments').select('*, customer:customers(id, name, phone, address), job:jobs(id, name, address)').in('id', made));
      const existed = new Set(res!.rows!.filter((r) => r.existed).map((r) => r.id));
      return { appointments: out.map((a) => ({ ...appointmentOut(a), ...(existed.has(a.id) ? { existed: true } : {}) })) };
    },
  }),

  tool({
    name: 'update_appointment',
    level: 'paperwork',
    kind: 'write',
    title: 'Move, change or cancel an appointment',
    description: 'Move an appointment, change its details, or cancel it (cancelled: true; false restores it). Only the fields given change.',
    input: {
      id: id('appointment'),
      ...z.object(appointmentFields).partial().shape,
      cancelled: z.boolean().optional(),
    },
    async run({ id: apptId, cancelled, tasks, ...rest }, ctx) {
      const set: Row = { ...rest };
      if (rest.time !== undefined && rest.half === undefined && rest.time) set.half = halfOf(rest.time, undefined);
      if (tasks) set.tasks = tasks.map((text) => ({ id: crypto.randomUUID(), text, done: false }));
      if (cancelled != null) set.status = cancelled ? 'cancelled' : 'booked';
      await apply(ctx, [{ op: 'update', table: 'appointments', id: apptId, set }]);
      const a = await must<Row>(ctx.db.from('appointments').select('*, customer:customers(id, name, phone, address), job:jobs(id, name, address)').eq('id', apptId).single());
      return appointmentOut(a);
    },
  }),
];
