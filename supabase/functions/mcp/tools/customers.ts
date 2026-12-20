// Customers, jobs, job tasks and work categories.
import { z } from 'npm:zod@^4.3.6';
import { carryFor, deriveSegments, openTaskIdsOf, totalsByTask } from '../../../../packages/domain/src/index.ts';
import { apply, id, like, local, money, must, page, paged, range, today, ToolError, type Row } from '../context.ts';
import { tool } from '../tool.ts';
import { asPunch, hoursOf, PUNCH_COLUMNS, unbilledByJob } from '../../../../packages/client/src/index.ts';

const customerFields = {
  name: z.string().min(1).max(200),
  phone: z.string().max(50).nullish(),
  email: z.string().max(200).nullish(),
  address: z.string().max(500).nullish(),
  notes: z.string().max(5000).nullish(),
  hourly_rate: z.number().min(0).nullish().describe('Overrides the company default for this customer’s jobs.'),
};

const jobFields = {
  name: z.string().min(1).max(200),
  customer_id: z.string().uuid().nullish(),
  address: z.string().max(500).optional(),
  hourly_rate: z.number().min(0).nullish().describe('Overrides the customer and company rate.'),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  geofence_radius: z.number().int().min(50).max(2000).optional().describe('Metres, for the phone’s automatic clock-in.'),
  auto_clock_in: z.boolean().optional(),
  auto_clock_out: z.boolean().optional(),
};

function customerOut(c: Row) {
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    address: c.address,
    notes: c.notes,
    hourly_rate: c.hourly_rate == null ? null : Number(c.hourly_rate),
  };
}

function jobOut(j: Row) {
  return {
    id: j.id,
    name: j.name,
    customer: j.customer ? { id: j.customer.id, name: j.customer.name } : j.customer_id ? { id: j.customer_id } : null,
    address: j.address,
    status: j.status,
    hourly_rate: j.hourly_rate == null ? null : Number(j.hourly_rate),
    auto_clock_in: j.auto_clock_in,
    auto_clock_out: j.auto_clock_out,
    has_location: j.lat != null && j.lng != null,
  };
}

export const customerTools = [
  tool({
    name: 'search_customers',
    level: 'look',
    kind: 'read',
    title: 'Find customers',
    description: 'Customers whose name, phone, email or address contains the text; all customers when no text is given. Alphabetical.',
    input: { query: z.string().optional(), ...page },
    async run(args, ctx) {
      const r = range(args);
      let q = ctx.db.from('customers').select('*').eq('company_id', ctx.company.company_id).order('name').range(r.from, r.to);
      if (args.query?.trim()) {
        const t = like(args.query);
        q = q.or(`name.ilike.${t},phone.ilike.${t},email.ilike.${t},address.ilike.${t}`);
      }
      return paged((await must<Row[]>(q)).map(customerOut), r);
    },
  }),

  tool({
    name: 'get_customer',
    level: 'look',
    kind: 'read',
    title: 'A customer in full',
    description: 'One customer with their jobs, upcoming appointments, unpaid invoices and unbilled work.',
    input: { id: id('customer') },
    async run({ id: customerId }, ctx) {
      const c = await must<Row | null>(ctx.db.from('customers').select('*').eq('id', customerId).maybeSingle());
      if (!c) throw new ToolError('not_found', 'No such customer.');
      const [jobs, upcoming] = await Promise.all([
        must<Row[]>(ctx.db.from('jobs').select('*').eq('customer_id', customerId).order('created_at', { ascending: false })),
        must<Row[]>(
          ctx.db.from('appointments').select('id, date, half, time, kind, status, job_id').eq('customer_id', customerId).gte('date', today(ctx)).eq('status', 'booked').order('date')
        ),
      ]);
      const jobIds = jobs.map((j) => j.id);
      const [unpaid, unbilled] = await Promise.all([
        jobIds.length
          ? must<Row[]>(ctx.db.from('invoices').select('id, number, total, due_date, issued_at, job_id').in('job_id', jobIds).eq('status', 'sent'))
          : Promise.resolve([] as Row[]),
        jobIds.length ? unbilledByJob(ctx, { jobIds }) : Promise.resolve([]),
      ]);
      return {
        ...customerOut(c),
        jobs: jobs.map(jobOut),
        upcoming_appointments: upcoming.map((a) => ({ id: a.id, date: a.date, when: a.time ?? a.half, kind: a.kind, job_id: a.job_id })),
        unpaid_invoices: unpaid.map((i) => ({ id: i.id, number: i.number, total: Number(i.total), due_date: i.due_date })),
        owed: money(ctx, unpaid.reduce((s, i) => s + Number(i.total), 0)),
        unbilled,
      };
    },
  }),

  tool({
    name: 'create_customers',
    level: 'paperwork',
    kind: 'write',
    title: 'Add customers',
    description:
      'Add one or more customers (up to 500 at once, for imports from another system). Give each a fresh UUID as id if you may retry: a retried id comes back marked existed instead of making a duplicate.',
    input: {
      customers: z
        .array(z.object({ id: z.string().uuid().optional(), ...customerFields }))
        .min(1)
        .max(500),
    },
    async run({ customers }, ctx) {
      const [res] = await apply(ctx, [{ op: 'insert', table: 'customers', rows: customers, if_absent: true }]);
      return { customers: res!.rows!.map((c) => ({ ...customerOut(c), ...(c.existed ? { existed: true } : {}) })) };
    },
  }),

  tool({
    name: 'update_customer',
    level: 'paperwork',
    kind: 'write',
    title: 'Change a customer',
    description: 'Change a customer’s details. Only the fields given change; null clears a field.',
    input: { id: id('customer'), ...z.object(customerFields).partial().shape },
    async run({ id: customerId, ...set }, ctx) {
      const [res] = await apply(ctx, [{ op: 'update', table: 'customers', id: customerId, set }]);
      return customerOut(res!.row!);
    },
  }),

  tool({
    name: 'search_jobs',
    level: 'look',
    kind: 'read',
    title: 'Find jobs',
    description: 'Jobs whose name or address contains the text, optionally for one customer. Active jobs unless status says otherwise. Newest first.',
    input: {
      query: z.string().optional(),
      customer_id: z.string().uuid().optional(),
      status: z.enum(['active', 'archived', 'all']).optional(),
      ...page,
    },
    async run(args, ctx) {
      const r = range(args);
      let q = ctx.db
        .from('jobs')
        .select('*, customer:customers(id, name)')
        .eq('company_id', ctx.company.company_id)
        .is('removed_at', null)
        .order('created_at', { ascending: false })
        .range(r.from, r.to);
      if ((args.status ?? 'active') !== 'all') q = q.eq('status', args.status ?? 'active');
      if (args.customer_id) q = q.eq('customer_id', args.customer_id);
      if (args.query?.trim()) {
        const t = like(args.query);
        q = q.or(`name.ilike.${t},address.ilike.${t}`);
      }
      return paged((await must<Row[]>(q)).map(jobOut), r);
    },
  }),

  tool({
    name: 'get_job',
    level: 'look',
    kind: 'read',
    title: 'A job in full',
    description: 'One job with its customer, tasks, hours spent on each task, recent time, and work not yet billed.',
    input: { id: id('job') },
    async run({ id: jobId }, ctx) {
      const j = await must<Row | null>(ctx.db.from('jobs').select('*, customer:customers(id, name, phone, address)').eq('id', jobId).maybeSingle());
      if (!j) throw new ToolError('not_found', 'No such job.');
      const [tasks, punches, marks, unbilled] = await Promise.all([
        must<Row[]>(ctx.db.from('job_tasks').select('*').eq('job_id', jobId).order('position')),
        must<Row[]>(ctx.db.from('punches').select(PUNCH_COLUMNS).eq('job_id', jobId).order('start_at')),
        must<Row[]>(ctx.db.from('work_marks').select('*').eq('job_id', jobId)),
        unbilledByJob(ctx, { jobIds: [jobId] }),
      ]);
      // Hours per task, from the moments work switched between tasks.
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
      const hours = (ms: number | undefined) => Math.round(((ms ?? 0) / 3_600_000) * 100) / 100;
      return {
        ...jobOut(j),
        customer: j.customer,
        tasks: tasks.map((t) => ({ id: t.id, text: t.text, done: t.done, category_id: t.category_id, hours: hours(perTask.get(t.id)) })),
        total_hours: Math.round(punches.reduce((s, p) => s + hoursOf(p), 0) * 100) / 100,
        recent_time: punches.slice(-10).map((p) => ({ id: p.id, start: local(ctx, p.start_at), end: local(ctx, p.end_at), hours: hoursOf(p), billing: p.billing_status })),
        unbilled: unbilled[0] ?? null,
      };
    },
  }),

  tool({
    name: 'create_jobs',
    level: 'paperwork',
    kind: 'write',
    title: 'Add jobs',
    description: 'Add one or more jobs (up to 500). A job is the place and piece of work that time, expenses and invoices belong to. Retry-safe with your own UUIDs, like create_customers.',
    input: { jobs: z.array(z.object({ id: z.string().uuid().optional(), ...jobFields })).min(1).max(500) },
    async run({ jobs }, ctx) {
      const [res] = await apply(ctx, [{ op: 'insert', table: 'jobs', rows: jobs, if_absent: true }]);
      return { jobs: res!.rows!.map((j) => ({ ...jobOut(j), ...(j.existed ? { existed: true } : {}) })) };
    },
  }),

  tool({
    name: 'update_job',
    level: 'paperwork',
    kind: 'write',
    title: 'Change a job',
    description: 'Change a job’s details, or archive it (archived: true) when the work is finished. Only the fields given change.',
    input: { id: id('job'), ...z.object(jobFields).partial().shape, archived: z.boolean().optional() },
    async run({ id: jobId, archived, ...set }, ctx) {
      const patch: Row = { ...set };
      if (archived != null) {
        patch.status = archived ? 'archived' : 'active';
        patch.archived_at = archived ? ctx.now.toISOString() : null;
      }
      const [res] = await apply(ctx, [{ op: 'update', table: 'jobs', id: jobId, set: patch }]);
      return jobOut(res!.row!);
    },
  }),

  tool({
    name: 'add_job_tasks',
    level: 'paperwork',
    kind: 'write',
    title: 'Add tasks to a job',
    description: 'Add to-do items to a job (“replace the P-trap”, “paint the hallway”). Time can then be logged against a task with switch_task.',
    input: {
      job_id: id('job'),
      tasks: z
        .array(z.object({ id: z.string().uuid().optional(), text: z.string().min(1).max(500), category_id: z.string().uuid().nullish() }))
        .min(1)
        .max(200),
    },
    async run({ job_id, tasks }, ctx) {
      const last = await must<Row[]>(ctx.db.from('job_tasks').select('position').eq('job_id', job_id).order('position', { ascending: false }).limit(1));
      const start = (last[0]?.position ?? -1) + 1;
      const rows = tasks.map((t, i) => ({ ...t, job_id, position: start + i }));
      const [res] = await apply(ctx, [{ op: 'insert', table: 'job_tasks', rows, if_absent: true }]);
      return { tasks: res!.rows!.map((t) => ({ id: t.id, text: t.text, done: t.done })) };
    },
  }),

  tool({
    name: 'update_job_task',
    level: 'paperwork',
    kind: 'write',
    title: 'Change or finish a task',
    description: 'Mark a job task done or not done, rename it, or change its category.',
    input: {
      id: id('task'),
      text: z.string().min(1).max(500).optional(),
      done: z.boolean().optional(),
      category_id: z.string().uuid().nullish(),
    },
    async run({ id: taskId, ...set }, ctx) {
      const [res] = await apply(ctx, [{ op: 'update', table: 'job_tasks', id: taskId, set }]);
      const t = res!.row!;
      return { id: t.id, text: t.text, done: t.done, category_id: t.category_id };
    },
  }),

  tool({
    name: 'create_work_categories',
    level: 'paperwork',
    kind: 'write',
    title: 'Add work categories',
    description: 'Add kinds of work (“Plumbing”, “Drywall”) so hours can be totalled by kind across jobs.',
    input: { labels: z.array(z.string().min(1).max(100)).min(1).max(100) },
    async run({ labels }, ctx) {
      const [res] = await apply(ctx, [{ op: 'insert', table: 'work_categories', rows: labels.map((label) => ({ label })) }]);
      return { work_categories: res!.rows!.map((c) => ({ id: c.id, label: c.label })) };
    },
  }),
];
