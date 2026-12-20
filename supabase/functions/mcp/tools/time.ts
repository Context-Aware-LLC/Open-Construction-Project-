// Time on jobs: clocking in and out, breaks, switching tasks, and entering
// or fixing hours after the fact.
import { z } from 'npm:zod@^4.3.6';
import { MAX_BREAKS } from '../../../../packages/domain/src/index.ts';
import { apply, date, dayAfter, dayStart, id, local, must, page, paged, range, time, today, ToolError, when, type Ctx, type Op, type Row } from '../context.ts';
import { tool } from '../tool.ts';
import { hoursOf, PUNCH_COLUMNS } from '../../../../packages/client/src/index.ts';

function punchOut(ctx: Ctx, p: Row) {
  return {
    id: p.id,
    job: p.job ? { id: p.job.id, name: p.job.name } : { id: p.job_id },
    start: local(ctx, p.start_at),
    end: local(ctx, p.end_at),
    running: !p.end_at,
    hours: p.end_at ? hoursOf(p) : hoursOf({ ...p, end_at: ctx.now.toISOString() }),
    breaks: (p.breaks ?? [])
      .sort((a: Row, b: Row) => String(a.start_at).localeCompare(String(b.start_at)))
      .map((b: Row) => ({ id: b.id, start: local(ctx, b.start_at), end: local(ctx, b.end_at), note: b.note })),
    notes: p.notes,
    billing: p.billing_status,
    ended_by: p.end_source,
  };
}

async function openPunch(ctx: Ctx): Promise<Row | null> {
  const rows = await must<Row[]>(
    ctx.db
      .from('punches')
      .select(`${PUNCH_COLUMNS}, job:jobs(id, name)`)
      .eq('company_id', ctx.company.company_id)
      .eq('user_id', ctx.userId)
      .is('end_at', null)
      .order('start_at', { ascending: false })
      .limit(1)
  );
  return rows[0] ?? null;
}

async function needOpen(ctx: Ctx): Promise<Row> {
  const p = await openPunch(ctx);
  if (!p) throw new ToolError('not_clocked_in', 'Not clocked in to any job.', 'Use clock_in first, or record_time for past work.');
  return p;
}

async function reload(ctx: Ctx, punchId: string) {
  return punchOut(ctx, await must<Row>(ctx.db.from('punches').select(`${PUNCH_COLUMNS}, job:jobs(id, name)`).eq('id', punchId).single()));
}

const breakInput = z.object({ start: time('Break start'), end: time('Break end').optional() });

export const timeTools = [
  tool({
    name: 'get_time',
    level: 'look',
    kind: 'read',
    title: 'Hours worked',
    description: 'Time entries (punches) between two days, inclusive, with breaks and hours net of breaks, plus totals by job. Today by default.',
    input: {
      from: date('First day').optional(),
      to: date('Last day').optional(),
      job_id: z.string().uuid().optional(),
      billing: z.enum(['unbilled', 'billed', 'paid']).optional(),
      ...page,
    },
    async run(args, ctx) {
      const from = args.from ?? today(ctx);
      const to = args.to ?? from;
      const r = range({ ...args, limit: args.limit ?? 200 });
      let q = ctx.db
        .from('punches')
        .select(`${PUNCH_COLUMNS}, job:jobs(id, name)`)
        .eq('company_id', ctx.company.company_id)
        .gte('start_at', dayStart(ctx, from).toISOString())
        .lt('start_at', dayStart(ctx, dayAfter(to)).toISOString())
        .order('start_at')
        .range(r.from, r.to);
      if (args.job_id) q = q.eq('job_id', args.job_id);
      if (args.billing) q = q.eq('billing_status', args.billing);
      const entries = (await must<Row[]>(q)).map((p) => punchOut(ctx, p));
      const byJob = new Map<string, { job: unknown; hours: number }>();
      for (const e of entries) {
        const k = (e.job as { id: string }).id;
        byJob.set(k, { job: e.job, hours: Math.round(((byJob.get(k)?.hours ?? 0) + e.hours) * 100) / 100 });
      }
      return {
        from,
        to,
        total_hours: Math.round(entries.reduce((s, e) => s + e.hours, 0) * 100) / 100,
        by_job: [...byJob.values()],
        ...paged(entries, r),
      };
    },
  }),

  tool({
    name: 'clock_in',
    level: 'paperwork',
    kind: 'write',
    title: 'Clock in',
    description: 'Start the clock on a job, now or at a given time. Refused while already clocked in; clock out first. Optionally name the task being started.',
    input: {
      job_id: id('job'),
      at: time('When work started (default now)').optional(),
      task_id: z.string().uuid().optional().describe('The job task being worked on.'),
      notes: z.string().max(5000).optional(),
    },
    async run({ job_id, at, task_id, notes }, ctx) {
      const open = await openPunch(ctx);
      if (open) {
        throw new ToolError('already_clocked_in', `Already clocked in to ${open.job?.name ?? 'a job'} since ${local(ctx, open.start_at)}.`, 'Clock out first.');
      }
      const start = when(ctx, at, 'at');
      const punchId = crypto.randomUUID();
      const ops: Op[] = [{ op: 'insert', table: 'punches', rows: [{ id: punchId, job_id, start_at: start.toISOString(), status: 'clocked-in', source: 'agent', notes }] }];
      if (task_id) {
        ops.push({ op: 'insert', table: 'work_marks', rows: [{ punch_id: punchId, job_id, at: start.toISOString(), task_id, source: 'agent' }] });
      }
      await apply(ctx, ops);
      return reload(ctx, punchId);
    },
  }),

  tool({
    name: 'clock_out',
    level: 'paperwork',
    kind: 'write',
    title: 'Clock out',
    description: 'Stop the clock, now or at a given time. Ends a break still running at the same moment.',
    input: { at: time('When work ended (default now)').optional(), notes: z.string().max(5000).optional() },
    async run({ at, notes }, ctx) {
      const p = await needOpen(ctx);
      const end = when(ctx, at, 'at');
      if (end < new Date(p.start_at)) throw new ToolError('invalid', `That is before the clock-in at ${local(ctx, p.start_at)}.`);
      const ops: Op[] = (p.breaks ?? [])
        .filter((b: Row) => !b.end_at)
        .map((b: Row) => ({ op: 'update' as const, table: 'breaks', id: b.id, set: { end_at: end.toISOString() } }));
      ops.push({
        op: 'update',
        table: 'punches',
        id: p.id,
        set: { end_at: end.toISOString(), status: 'clocked-out', end_source: 'agent', ...(notes ? { notes } : {}) },
      });
      await apply(ctx, ops);
      return reload(ctx, p.id);
    },
  }),

  tool({
    name: 'start_break',
    level: 'paperwork',
    kind: 'write',
    title: 'Start a break',
    description: 'Pause the clock for a break (lunch, a supply run that shouldn’t bill). end_break resumes.',
    input: { at: time('When the break started (default now)').optional(), note: z.string().max(500).optional() },
    async run({ at, note }, ctx) {
      const p = await needOpen(ctx);
      if ((p.breaks ?? []).some((b: Row) => !b.end_at)) throw new ToolError('already_on_break', 'A break is already running.', 'Use end_break.');
      if ((p.breaks ?? []).length >= MAX_BREAKS) throw new ToolError('too_many_breaks', `A punch holds at most ${MAX_BREAKS} breaks.`);
      await apply(ctx, [{ op: 'insert', table: 'breaks', rows: [{ punch_id: p.id, start_at: when(ctx, at, 'at').toISOString(), note }] }]);
      return reload(ctx, p.id);
    },
  }),

  tool({
    name: 'end_break',
    level: 'paperwork',
    kind: 'write',
    title: 'End a break',
    description: 'Resume the clock after a break.',
    input: { at: time('When the break ended (default now)').optional() },
    async run({ at }, ctx) {
      const p = await needOpen(ctx);
      const b = (p.breaks ?? []).find((x: Row) => !x.end_at);
      if (!b) throw new ToolError('not_on_break', 'No break is running.');
      await apply(ctx, [{ op: 'update', table: 'breaks', id: b.id, set: { end_at: when(ctx, at, 'at').toISOString() } }]);
      return reload(ctx, p.id);
    },
  }),

  tool({
    name: 'switch_task',
    level: 'paperwork',
    kind: 'write',
    title: 'Switch task',
    description:
      'Say what is being worked on from now (or a given time) while clocked in: a job task, a work category, or both. Hours are split between tasks at these moments.',
    input: {
      task_id: z.string().uuid().optional(),
      category_id: z.string().uuid().optional(),
      at: time('When the switch happened (default now)').optional(),
    },
    async run({ task_id, category_id, at }, ctx) {
      if (!task_id && !category_id) throw new ToolError('invalid', 'Name a task_id, a category_id, or both.');
      const p = await needOpen(ctx);
      await apply(ctx, [
        { op: 'insert', table: 'work_marks', rows: [{ punch_id: p.id, job_id: p.job_id, at: when(ctx, at, 'at').toISOString(), task_id, category_id, source: 'agent' }] },
      ]);
      return { punch_id: p.id, job: p.job, switched_at: local(ctx, when(ctx, at, 'at')), task_id: task_id ?? null, category_id: category_id ?? null };
    },
  }),

  tool({
    name: 'record_time',
    level: 'paperwork',
    kind: 'write',
    title: 'Enter past time',
    description:
      'Enter time already worked (forgot to clock in; importing timesheets), up to 500 entries, each with its breaks. Retry-safe with your own UUIDs. To fix an existing entry use update_time.',
    input: {
      entries: z
        .array(
          z.object({
            id: z.string().uuid().optional(),
            job_id: z.string().uuid(),
            start: time('Start'),
            end: time('End'),
            breaks: z.array(breakInput).max(MAX_BREAKS).optional(),
            notes: z.string().max(5000).optional(),
          })
        )
        .min(1)
        .max(500),
    },
    async run({ entries }, ctx) {
      const punches: Row[] = [];
      const breaks: Row[] = [];
      for (const e of entries) {
        const pid = e.id ?? crypto.randomUUID();
        const start = when(ctx, e.start, 'start');
        const end = when(ctx, e.end, 'end');
        if (end < start) throw new ToolError('invalid', `An entry ends (${e.end}) before it starts (${e.start}).`);
        punches.push({ id: pid, job_id: e.job_id, start_at: start.toISOString(), end_at: end.toISOString(), status: 'clocked-out', source: 'agent', end_source: 'agent', notes: e.notes });
        for (const b of e.breaks ?? []) {
          breaks.push({ punch_id: pid, start_at: when(ctx, b.start, 'break start').toISOString(), end_at: when(ctx, b.end ?? e.end, 'break end').toISOString() });
        }
      }
      // A retried entry already has its breaks; only new entries get them.
      const existing = new Set((await must<Row[]>(ctx.db.from('punches').select('id').in('id', punches.map((p) => p.id)))).map((p) => p.id));
      const newBreaks = breaks.filter((b) => !existing.has(b.punch_id));
      const res = await apply(ctx, [
        { op: 'insert', table: 'punches', rows: punches, if_absent: true },
        ...(newBreaks.length ? [{ op: 'insert' as const, table: 'breaks', rows: newBreaks }] : []),
      ]);
      const ids = res[0]!.rows!.map((r) => r.id);
      const rows = await must<Row[]>(ctx.db.from('punches').select(`${PUNCH_COLUMNS}, job:jobs(id, name)`).in('id', ids).order('start_at'));
      return { entries: rows.map((p) => punchOut(ctx, p)), total_hours: Math.round(rows.reduce((s, p) => s + hoursOf(p), 0) * 100) / 100 };
    },
  }),

  tool({
    name: 'update_time',
    level: 'paperwork',
    kind: 'write',
    title: 'Fix a time entry',
    description:
      'Change a time entry’s start, end, job or notes, add breaks or remove them. Refused once the entry is on an issued invoice or report (the billing lock); void the document first.',
    input: {
      id: id('time entry'),
      start: time('New start').optional(),
      end: time('New end').optional(),
      job_id: z.string().uuid().optional(),
      notes: z.string().max(5000).nullish(),
      add_breaks: z.array(breakInput).max(MAX_BREAKS).optional(),
      remove_break_ids: z.array(z.string().uuid()).max(MAX_BREAKS).optional(),
    },
    async run({ id: punchId, start, end, job_id, notes, add_breaks, remove_break_ids }, ctx) {
      const set: Row = {};
      if (start) set.start_at = when(ctx, start, 'start').toISOString();
      if (end) {
        set.end_at = when(ctx, end, 'end').toISOString();
        set.status = 'clocked-out';
        set.end_source = 'agent';
      }
      if (job_id) set.job_id = job_id;
      if (notes !== undefined) set.notes = notes;
      const ops: Op[] = [];
      if (Object.keys(set).length) ops.push({ op: 'update', table: 'punches', id: punchId, set });
      if (remove_break_ids?.length) ops.push({ op: 'delete', table: 'breaks', ids: remove_break_ids });
      if (add_breaks?.length) {
        ops.push({
          op: 'insert',
          table: 'breaks',
          rows: add_breaks.map((b) => ({ punch_id: punchId, start_at: when(ctx, b.start, 'break start').toISOString(), end_at: b.end ? when(ctx, b.end, 'break end').toISOString() : null })),
        });
      }
      if (!ops.length) throw new ToolError('invalid', 'Nothing to change.');
      await apply(ctx, ops);
      return reload(ctx, punchId);
    },
  }),
];
