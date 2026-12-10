// Expenses, invoices and work reports: what is owed, drafting documents from
// unbilled work, issuing them, payments and voiding.
import { z } from 'npm:zod@^4.3.6';
import { documentTotals, expenseLine, formatInvoiceNumber, punchLine, totalHours, type BillingLine } from '../../../../packages/domain/src/index.ts';
import { apply, date, dayAfter, dayStart, id, local, money, moneyText, must, page, paged, range, time, today, ToolError, when, type Ctx, type Op, type Row } from '../context.ts';
import { tool } from '../tool.ts';
import { asPunch, jobsWithRates, PUNCH_COLUMNS, unbilledByJob } from '../work.ts';

// ---------------------------------------------------------------------------
// Expenses

function expenseOut(ctx: Ctx, e: Row) {
  return {
    id: e.id,
    job: e.job ? { id: e.job.id, name: e.job.name } : { id: e.job_id },
    amount: Number(e.amount),
    merchant: e.merchant,
    description: e.description,
    date: local(ctx, e.spent_at),
    has_receipt: !!e.receipt_path,
    billing: e.billing_status,
  };
}

const expenseFields = {
  job_id: z.string().uuid(),
  amount: z.number().positive().describe('In the company currency.'),
  merchant: z.string().max(200).nullish(),
  description: z.string().max(1000).nullish(),
  date: time('When it was bought (default now)').optional(),
};

// ---------------------------------------------------------------------------
// Documents

type Kind = 'invoice' | 'report';
const kind = z.enum(['invoice', 'report']).describe('invoice (one job, numbered) or report (work across jobs over a period).');
const T = {
  invoice: { table: 'invoices', lines: 'invoice_lines', fk: 'invoice_id', issued: 'sent' },
  report: { table: 'work_reports', lines: 'work_report_lines', fk: 'report_id', issued: 'issued' },
} as const;

const customLine = z.object({
  description: z.string().min(1).max(500),
  amount: z.number().describe('Negative for a discount.'),
  hours: z.number().min(0).optional(),
  date: date('Service date').optional(),
});

async function companyTax(ctx: Ctx): Promise<{ tax_label: string | null; tax_rate: number | null }> {
  const c = await must<Row>(ctx.db.from('companies').select('tax_label, tax_rate').eq('id', ctx.company.company_id).single());
  return { tax_label: c.tax_label, tax_rate: c.tax_rate == null ? null : Number(c.tax_rate) };
}

async function loadDocument(ctx: Ctx, k: Kind, docId: string) {
  const t = T[k];
  const doc = await must<Row | null>(
    ctx.db.from(t.table).select(k === 'invoice' ? '*, job:jobs(id, name, address, customer:customers(id, name, email, phone, address))' : '*').eq('id', docId).maybeSingle()
  );
  if (!doc) throw new ToolError('not_found', `No such ${k}.`);
  const lines = await must<Row[]>(ctx.db.from(t.lines).select('*').eq(t.fk, docId).order('position'));
  return { doc, lines };
}

async function documentOut(ctx: Ctx, k: Kind, docId: string) {
  const { doc, lines } = await loadDocument(ctx, k, docId);
  const c = await must<Row>(ctx.db.from('companies').select('payment_methods').eq('id', ctx.company.company_id).single());
  return {
    kind: k,
    id: doc.id,
    status: doc.status === 'sent' ? 'issued' : doc.status,
    number: k === 'invoice' ? formatInvoiceNumber(doc.number) || null : null,
    job: doc.job ? { id: doc.job.id, name: doc.job.name, address: doc.job.address } : undefined,
    customer: doc.job?.customer ?? undefined,
    period: k === 'report' ? { from: local(ctx, doc.period_start), to: local(ctx, doc.period_end) } : undefined,
    lines: lines.map((l) => ({
      id: l.id,
      type: l.type,
      description: l.description,
      date: local(ctx, l.service_date),
      hours: l.hours == null ? null : Number(l.hours),
      amount: Number(l.amount),
      time_entry_id: l.punch_id,
      expense_id: l.expense_id,
      job_id: l.job_id,
    })),
    subtotal: Number(doc.subtotal),
    tax: Number(doc.tax_amount) ? { label: doc.tax_label ?? 'Tax', rate_percent: Number(doc.tax_rate), amount: Number(doc.tax_amount) } : null,
    total: Number(doc.total),
    total_text: moneyText(ctx, doc.total),
    total_hours: k === 'report' ? Number(doc.total_hours) : undefined,
    due_date: doc.due_date ?? null,
    issued: local(ctx, doc.issued_at),
    paid: local(ctx, doc.paid_at),
    voided: local(ctx, doc.voided_at),
    notes: doc.notes,
    payment_methods: doc.show_payment_methods ? c.payment_methods : undefined,
  };
}

// Billing lines for chosen or matching unbilled items on the given jobs.
async function billableLines(
  ctx: Ctx,
  opts: { jobIds: string[]; from?: string; to?: string; timeIds?: string[]; expenseIds?: string[]; time: boolean; expenses: boolean }
): Promise<{ lines: (BillingLine & { job_id: string })[]; skippedOpen: number }> {
  const lines: (BillingLine & { job_id: string })[] = [];
  let skippedOpen = 0;
  const priced = await jobsWithRates(ctx, opts.jobIds);
  if (opts.time || opts.timeIds?.length) {
    let q = ctx.db.from('punches').select(PUNCH_COLUMNS).eq('company_id', ctx.company.company_id).eq('billing_status', 'unbilled').order('start_at');
    if (opts.timeIds?.length) q = q.in('id', opts.timeIds);
    else {
      q = q.in('job_id', opts.jobIds);
      if (opts.from) q = q.gte('start_at', dayStart(ctx, opts.from).toISOString());
      if (opts.to) q = q.lt('start_at', dayStart(ctx, dayAfter(opts.to)).toISOString());
    }
    for (const p of await must<Row[]>(q)) {
      if (!p.end_at) {
        skippedOpen++;
        continue;
      }
      const rate = priced.get(p.job_id)?.rate;
      if (rate == null) {
        throw new ToolError('no_rate', `No hourly rate for ${priced.get(p.job_id)?.job.name ?? 'this job'}.`, 'Set one with update_job, update_customer, or in the business settings.');
      }
      lines.push({ ...punchLine({ ...asPunch(p), id: p.id, notes: p.notes }, rate, ctx.company.currency), job_id: p.job_id });
    }
  }
  if (opts.expenses || opts.expenseIds?.length) {
    let q = ctx.db.from('expenses').select('*').eq('company_id', ctx.company.company_id).eq('billing_status', 'unbilled').order('spent_at');
    if (opts.expenseIds?.length) q = q.in('id', opts.expenseIds);
    else {
      q = q.in('job_id', opts.jobIds);
      if (opts.from) q = q.gte('spent_at', dayStart(ctx, opts.from).toISOString());
      if (opts.to) q = q.lt('spent_at', dayStart(ctx, dayAfter(opts.to)).toISOString());
    }
    for (const e of await must<Row[]>(q)) {
      lines.push({
        ...expenseLine({ id: e.id, amount: Number(e.amount), date: e.spent_at, description: e.description, merchant: e.merchant }, ctx.company.currency),
        job_id: e.job_id,
      });
    }
  }
  return { lines, skippedOpen };
}

function lineRow(l: BillingLine & { job_id?: string }, position: number, k: Kind, docId: string, ctx: Ctx): Row {
  return {
    [T[k].fk]: docId,
    position,
    type: l.type,
    punch_id: l.punchId ?? null,
    expense_id: l.expenseId ?? null,
    description: l.description,
    service_date: l.serviceDate ? l.serviceDate.toISOString() : null,
    amount: money(ctx, l.amount),
    hours: l.hours ?? null,
    ...(k === 'report' ? { job_id: l.job_id } : {}),
  };
}

function custom(ctx: Ctx, c: z.infer<typeof customLine>, jobId?: string): BillingLine & { job_id?: string } {
  return { type: 'custom', description: c.description, amount: money(ctx, c.amount), hours: c.hours ?? null, serviceDate: c.date ? dayStart(ctx, c.date) : null, job_id: jobId };
}

function totalsFor(ctx: Ctx, k: Kind, lines: { amount: number; hours?: number | null }[], taxRate: number | null): Row {
  const t = documentTotals(lines, taxRate, ctx.company.currency);
  return { subtotal: t.subtotal, tax_amount: t.taxAmount, total: t.total, ...(k === 'report' ? { total_hours: totalHours(lines) } : {}) };
}

async function setStatus(ctx: Ctx, k: Kind, docId: string, status: string) {
  await apply(ctx, [{ op: 'update', table: T[k].table, id: docId, set: { status } }]);
  return documentOut(ctx, k, docId);
}

const docSummary = (ctx: Ctx, k: Kind) => (d: Row) => ({
  kind: k,
  id: d.id,
  number: k === 'invoice' ? formatInvoiceNumber(d.number) || null : null,
  status: d.status === 'sent' ? 'issued' : d.status,
  job: d.job ? { id: d.job.id, name: d.job.name } : undefined,
  customer: d.job?.customer ?? undefined,
  period: k === 'report' ? { from: local(ctx, d.period_start), to: local(ctx, d.period_end) } : undefined,
  total: Number(d.total),
  due_date: d.due_date ?? null,
  issued: local(ctx, d.issued_at),
  paid: local(ctx, d.paid_at),
});

export const moneyTools = [
  tool({
    name: 'get_expenses',
    level: 'look',
    kind: 'read',
    title: 'Expenses',
    description: 'Expenses (materials, supplies) between two days, optionally for one job or billing state, with the total.',
    input: {
      from: date('First day').optional(),
      to: date('Last day').optional(),
      job_id: z.string().uuid().optional(),
      billing: z.enum(['unbilled', 'billed', 'paid']).optional(),
      ...page,
    },
    async run(args, ctx) {
      const r = range(args);
      let q = ctx.db.from('expenses').select('*, job:jobs(id, name)').eq('company_id', ctx.company.company_id).order('spent_at', { ascending: false }).range(r.from, r.to);
      if (args.from) q = q.gte('spent_at', dayStart(ctx, args.from).toISOString());
      if (args.to) q = q.lt('spent_at', dayStart(ctx, dayAfter(args.to)).toISOString());
      if (args.job_id) q = q.eq('job_id', args.job_id);
      if (args.billing) q = q.eq('billing_status', args.billing);
      const rows = (await must<Row[]>(q)).map((e) => expenseOut(ctx, e));
      return { total: money(ctx, rows.reduce((s, e) => s + e.amount, 0)), ...paged(rows, r) };
    },
  }),

  tool({
    name: 'log_expenses',
    level: 'paperwork',
    kind: 'write',
    title: 'Log expenses',
    description: 'Record money spent on a job (up to 500 at once). Retry-safe with your own UUIDs.',
    input: { expenses: z.array(z.object({ id: z.string().uuid().optional(), ...expenseFields })).min(1).max(500) },
    async run({ expenses }, ctx) {
      const rows = expenses.map(({ date: d, ...e }) => ({ ...e, spent_at: when(ctx, d, 'date').toISOString(), source: 'agent' }));
      const [res] = await apply(ctx, [{ op: 'insert', table: 'expenses', rows, if_absent: true }]);
      return { expenses: res!.rows!.map((e) => ({ ...expenseOut(ctx, e), ...(e.existed ? { existed: true } : {}) })) };
    },
  }),

  tool({
    name: 'update_expense',
    level: 'paperwork',
    kind: 'write',
    title: 'Fix an expense',
    description: 'Change an expense. Refused once it is on an issued invoice or report.',
    input: { id: id('expense'), ...z.object(expenseFields).partial().shape },
    async run({ id: expenseId, date: d, ...rest }, ctx) {
      const set: Row = { ...rest };
      if (d) set.spent_at = when(ctx, d, 'date').toISOString();
      const [res] = await apply(ctx, [{ op: 'update', table: 'expenses', id: expenseId, set }]);
      return expenseOut(ctx, res!.row!);
    },
  }),

  tool({
    name: 'get_money_summary',
    level: 'look',
    kind: 'read',
    title: 'What is owed',
    description: 'Issued invoices and reports not yet paid (overdue ones flagged), finished work not yet billed by job, and what came in over the last 30 days.',
    input: {},
    async run(_args, ctx) {
      const since = new Date(ctx.now.getTime() - 30 * 86_400_000).toISOString();
      const inv = 'id, number, status, total, due_date, issued_at, paid_at, job:jobs(id, name, customer:customers(id, name))';
      const [openInv, openRep, paidInv, paidRep, unbilled] = await Promise.all([
        must<Row[]>(ctx.db.from('invoices').select(inv).eq('company_id', ctx.company.company_id).eq('status', 'sent').order('due_date', { nullsFirst: false })),
        must<Row[]>(ctx.db.from('work_reports').select('*').eq('company_id', ctx.company.company_id).eq('status', 'issued').order('issued_at')),
        must<Row[]>(ctx.db.from('invoices').select('total').eq('company_id', ctx.company.company_id).eq('status', 'paid').gte('paid_at', since)),
        must<Row[]>(ctx.db.from('work_reports').select('total').eq('company_id', ctx.company.company_id).eq('status', 'paid').gte('paid_at', since)),
        unbilledByJob(ctx),
      ]);
      const day = today(ctx);
      const sum = (rows: Row[]) => money(ctx, rows.reduce((s, r) => s + Number(r.total), 0));
      return {
        owed: {
          total: money(ctx, sum(openInv) + sum(openRep)),
          overdue: sum(openInv.filter((i) => i.due_date && i.due_date < day)),
          invoices: openInv.map((i) => ({ ...docSummary(ctx, 'invoice')(i), overdue: !!(i.due_date && i.due_date < day) })),
          reports: openRep.map(docSummary(ctx, 'report')),
        },
        unbilled: { total: money(ctx, unbilled.reduce((s, u) => s + u.amount, 0)), by_job: unbilled },
        paid_last_30_days: money(ctx, sum(paidInv) + sum(paidRep)),
        currency: ctx.company.currency,
      };
    },
  }),

  tool({
    name: 'list_documents',
    level: 'look',
    kind: 'read',
    title: 'Invoices and reports',
    description: 'Invoices or work reports, newest first, optionally by status (draft, issued, paid, void), job or customer (invoices only).',
    input: {
      kind,
      status: z.enum(['draft', 'issued', 'paid', 'void']).optional(),
      job_id: z.string().uuid().optional(),
      customer_id: z.string().uuid().optional(),
      ...page,
    },
    async run(args, ctx) {
      const r = range(args);
      const k = args.kind;
      const status = args.status === 'issued' ? T[k].issued : args.status;
      let q =
        k === 'invoice'
          ? ctx.db.from('invoices').select(`*, job:jobs${args.customer_id ? '!inner' : ''}(id, name, customer_id, customer:customers(id, name))`)
          : ctx.db.from('work_reports').select('*');
      q = q.eq('company_id', ctx.company.company_id).order('created_at', { ascending: false }).range(r.from, r.to);
      if (status) q = q.eq('status', status);
      if (k === 'invoice' && args.job_id) q = q.eq('job_id', args.job_id);
      if (k === 'invoice' && args.customer_id) q = q.eq('job.customer_id', args.customer_id);
      return paged((await must<Row[]>(q)).map(docSummary(ctx, k)), r);
    },
  }),

  tool({
    name: 'get_document',
    level: 'look',
    kind: 'read',
    title: 'An invoice or report in full',
    description:
      'One invoice or work report with its lines and totals: everything needed to tell the owner what it says or to write the message that delivers it. This server never sends email; delivery is yours, with the owner’s own tools.',
    input: { kind, id: id('invoice or report') },
    async run(args, ctx) {
      return documentOut(ctx, args.kind, args.id);
    },
  }),

  tool({
    name: 'create_invoice_draft',
    level: 'paperwork',
    kind: 'write',
    title: 'Draft an invoice',
    description:
      'Draft an invoice for one job from its unbilled work: finished time at the job’s rate and expenses, optionally limited to a date range or to chosen entries, plus any extra lines (a trip charge, a flat price, a discount). Running time is left out. A draft can be edited and changes nothing for the customer until issued.',
    input: {
      job_id: id('job'),
      from: date('Bill work from this day').optional(),
      to: date('Bill work through this day').optional(),
      include_time: z.boolean().optional().describe('Bill unbilled time (default true).'),
      include_expenses: z.boolean().optional().describe('Bill unbilled expenses (default true).'),
      time_entry_ids: z.array(z.string().uuid()).max(500).optional().describe('Bill exactly these time entries instead.'),
      expense_ids: z.array(z.string().uuid()).max(500).optional().describe('Bill exactly these expenses instead.'),
      extra_lines: z.array(customLine).max(100).optional(),
      notes: z.string().max(5000).optional(),
      show_payment_methods: z.boolean().optional(),
    },
    async run(args, ctx) {
      const explicit = !!(args.time_entry_ids?.length || args.expense_ids?.length);
      const { lines, skippedOpen } = await billableLines(ctx, {
        jobIds: [args.job_id],
        from: args.from,
        to: args.to,
        timeIds: args.time_entry_ids,
        expenseIds: args.expense_ids,
        time: !explicit && args.include_time !== false,
        expenses: !explicit && args.include_expenses !== false,
      });
      const all = [...lines, ...(args.extra_lines ?? []).map((c) => custom(ctx, c))];
      if (all.length === 0) throw new ToolError('nothing_to_bill', 'No unbilled work matches.', skippedOpen ? 'The clock is still running on this job; clock out first.' : undefined);
      const tax = await companyTax(ctx);
      const docId = crypto.randomUUID();
      await apply(ctx, [
        {
          op: 'insert',
          table: 'invoices',
          rows: [{ id: docId, job_id: args.job_id, ...tax, ...totalsFor(ctx, 'invoice', all, tax.tax_rate), notes: args.notes, show_payment_methods: args.show_payment_methods ?? false }],
        },
        { op: 'insert', table: 'invoice_lines', rows: all.map((l, i) => lineRow(l, i, 'invoice', docId, ctx)) },
      ]);
      return { ...(await documentOut(ctx, 'invoice', docId)), running_time_left_out: skippedOpen };
    },
  }),

  tool({
    name: 'create_report_draft',
    level: 'paperwork',
    kind: 'write',
    title: 'Draft a work report',
    description:
      'Draft a work report: the unbilled time (and expenses) over a period across a customer’s jobs or chosen jobs, each line priced at its job’s rate. Reports bill several jobs at once; invoices bill one.',
    input: {
      from: date('First day'),
      to: date('Last day'),
      customer_id: z.string().uuid().optional().describe('All of this customer’s jobs.'),
      job_ids: z.array(z.string().uuid()).max(200).optional(),
      include_expenses: z.boolean().optional(),
      extra_lines: z.array(customLine.extend({ job_id: z.string().uuid() })).max(100).optional(),
      notes: z.string().max(5000).optional(),
    },
    async run(args, ctx) {
      let jobIds = args.job_ids ?? [];
      if (args.customer_id) {
        jobIds = [...jobIds, ...(await must<Row[]>(ctx.db.from('jobs').select('id').eq('customer_id', args.customer_id))).map((j) => j.id)];
      }
      if (!jobIds.length) throw new ToolError('invalid', 'Name a customer_id or job_ids.');
      const { lines, skippedOpen } = await billableLines(ctx, { jobIds, from: args.from, to: args.to, time: true, expenses: args.include_expenses !== false });
      const all = [...lines, ...(args.extra_lines ?? []).map((c) => custom(ctx, c, c.job_id))];
      if (all.length === 0) throw new ToolError('nothing_to_bill', 'No unbilled work in that period.');
      const tax = await companyTax(ctx);
      const docId = crypto.randomUUID();
      await apply(ctx, [
        {
          op: 'insert',
          table: 'work_reports',
          rows: [
            {
              id: docId,
              period_start: dayStart(ctx, args.from).toISOString(),
              period_end: new Date(dayStart(ctx, dayAfter(args.to)).getTime() - 1000).toISOString(),
              ...tax,
              ...totalsFor(ctx, 'report', all, tax.tax_rate),
              notes: args.notes,
            },
          ],
        },
        { op: 'insert', table: 'work_report_lines', rows: all.map((l, i) => lineRow(l, i, 'report', docId, ctx)) },
      ]);
      return { ...(await documentOut(ctx, 'report', docId)), running_time_left_out: skippedOpen };
    },
  }),

  tool({
    name: 'edit_draft',
    level: 'paperwork',
    kind: 'write',
    title: 'Edit a draft',
    description: 'Add or remove lines on a draft invoice or report, or change its notes; totals are recomputed. Issued documents can’t be edited (void and redraft).',
    input: {
      kind,
      id: id('draft'),
      add_time_entry_ids: z.array(z.string().uuid()).max(500).optional(),
      add_expense_ids: z.array(z.string().uuid()).max(500).optional(),
      add_lines: z.array(customLine.extend({ job_id: z.string().uuid().optional().describe('Reports only: the job the line belongs to.') })).max(100).optional(),
      remove_line_ids: z.array(z.string().uuid()).max(500).optional(),
      notes: z.string().max(5000).nullish(),
      due_date: date('Due date').nullish(),
      show_payment_methods: z.boolean().optional(),
    },
    async run(args, ctx) {
      const k = args.kind;
      const { doc, lines } = await loadDocument(ctx, k, args.id);
      if (doc.status !== 'draft') throw new ToolError('document_locked', `This ${k} is ${doc.status === 'sent' ? 'issued' : doc.status}.`, 'Void it and draft a new one.');
      const removed = new Set(args.remove_line_ids ?? []);
      const kept = lines.filter((l) => !removed.has(l.id));
      const jobIds = k === 'invoice' ? [doc.job_id] : [...new Set(lines.map((l) => l.job_id))];
      const added = args.add_time_entry_ids?.length || args.add_expense_ids?.length
        ? (await billableLines(ctx, { jobIds, timeIds: args.add_time_entry_ids, expenseIds: args.add_expense_ids, time: false, expenses: false })).lines
        : [];
      for (const c of args.add_lines ?? []) {
        if (k === 'report' && !c.job_id) throw new ToolError('invalid', 'A report line needs the job_id it belongs to.');
        added.push(custom(ctx, c, c.job_id) as BillingLine & { job_id: string });
      }
      const all = [...kept.map((l) => ({ amount: Number(l.amount), hours: l.hours == null ? null : Number(l.hours) })), ...added];
      const tax = { tax_rate: doc.tax_rate == null ? null : Number(doc.tax_rate) };
      const start = kept.reduce((m, l) => Math.max(m, l.position + 1), 0);
      const set: Row = { ...totalsFor(ctx, k, all, tax.tax_rate) };
      if (args.notes !== undefined) set.notes = args.notes;
      if (k === 'invoice' && args.due_date !== undefined) set.due_date = args.due_date;
      if (k === 'invoice' && args.show_payment_methods !== undefined) set.show_payment_methods = args.show_payment_methods;
      const ops: Op[] = [];
      if (removed.size) ops.push({ op: 'delete', table: T[k].lines, ids: [...removed] });
      if (added.length) ops.push({ op: 'insert', table: T[k].lines, rows: added.map((l, i) => lineRow(l, start + i, k, args.id, ctx)) });
      ops.push({ op: 'update', table: T[k].table, id: args.id, set });
      await apply(ctx, ops);
      return documentOut(ctx, k, args.id);
    },
  }),

  tool({
    name: 'issue_document',
    level: 'money',
    kind: 'write',
    title: 'Issue an invoice or report',
    description:
      'Finalise a draft: an invoice gets its number and due date, and its work is marked billed and locked against edits. Get the owner’s go-ahead first. Then deliver it with the owner’s own email or messaging (get_document has the contents).',
    input: { kind, id: id('draft') },
    async run(args, ctx) {
      return setStatus(ctx, args.kind, args.id, T[args.kind].issued);
    },
  }),

  tool({
    name: 'record_payment',
    level: 'money',
    kind: 'write',
    title: 'Mark paid or unpaid',
    description: 'Mark an issued invoice or report paid (paid: true), or put a paid one back to unpaid (paid: false) when that was a mistake.',
    input: { kind, id: id('invoice or report'), paid: z.boolean() },
    async run(args, ctx) {
      return setStatus(ctx, args.kind, args.id, args.paid ? 'paid' : T[args.kind].issued);
    },
  }),

  tool({
    name: 'void_document',
    level: 'money',
    kind: 'destructive',
    title: 'Void an invoice or report',
    description:
      'Cancel a draft or issued document. It stays on record (an invoice keeps its number) and its work becomes unbilled again. A paid one must be marked unpaid first. Get the owner’s go-ahead first.',
    input: { kind, id: id('invoice or report') },
    async run(args, ctx) {
      return setStatus(ctx, args.kind, args.id, 'void');
    },
  }),

  tool({
    name: 'settle_on_the_spot',
    level: 'money',
    kind: 'write',
    title: 'Paid on the spot',
    description: 'Mark unbilled time or expenses paid without an invoice (cash or a card on the spot), or undo that (paid: false).',
    input: {
      time_entry_ids: z.array(z.string().uuid()).max(500).optional(),
      expense_ids: z.array(z.string().uuid()).max(500).optional(),
      paid: z.boolean(),
    },
    async run({ time_entry_ids, expense_ids, paid }, ctx) {
      const status = paid ? 'paid' : 'unbilled';
      const ops: Op[] = [
        ...(time_entry_ids ?? []).map((i) => ({ op: 'update' as const, table: 'punches', id: i, set: { billing_status: status } })),
        ...(expense_ids ?? []).map((i) => ({ op: 'update' as const, table: 'expenses', id: i, set: { billing_status: status } })),
      ];
      if (!ops.length) throw new ToolError('invalid', 'Name time_entry_ids or expense_ids.');
      await apply(ctx, ops);
      return { updated: ops.length, billing: status };
    },
  }),

  tool({
    name: 'delete_records',
    level: 'money',
    kind: 'destructive',
    title: 'Delete records',
    description:
      'Delete records for good (undo_change can bring them back). Refused for anything billed or paid, for issued documents (void them), and for a customer or job other records still point at. Get the owner’s go-ahead first.',
    input: {
      kind: z.enum(['customer', 'job', 'job_task', 'appointment', 'time_entry', 'break', 'expense', 'invoice_draft', 'report_draft', 'work_category']),
      ids: z.array(z.string().uuid()).min(1).max(100),
    },
    async run({ kind: k, ids }, ctx) {
      const table = {
        customer: 'customers',
        job: 'jobs',
        job_task: 'job_tasks',
        appointment: 'appointments',
        time_entry: 'punches',
        break: 'breaks',
        expense: 'expenses',
        invoice_draft: 'invoices',
        report_draft: 'work_reports',
        work_category: 'work_categories',
      }[k];
      const [res] = await apply(ctx, [{ op: 'delete', table, ids }]);
      return { deleted: res!.deleted, kind: k };
    },
  }),
];
