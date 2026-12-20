// Expenses, invoices and work reports: what is owed, drafting documents from
// unbilled work, issuing them, payments and voiding.
import { z } from 'npm:zod@^4.3.6';
import { formatInvoiceNumber } from '../../../../packages/domain/src/index.ts';
import { billableLines, companyTax, createInvoiceDraft, customLineRow, DOC_TABLES, documentLink, editDraft, lineRow, loadDocument, setDelivered, totalsFor, unbilledByJob, type Kind } from '../../../../packages/client/src/index.ts';
import { all, apply, date, dayAfter, dayStart, id, local, money, moneyText, must, page, paged, range, time, today, ToolError, when, type Ctx, type Op, type Row } from '../context.ts';
import { tool } from '../tool.ts';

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

const kind = z.enum(['invoice', 'report']).describe('invoice (one job, numbered) or report (work across jobs over a period).');
const customLine = z.object({
  description: z.string().min(1).max(500),
  amount: z.number().describe('Negative for a discount.'),
  hours: z.number().min(0).optional(),
  date: date('Service date').optional(),
});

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
    sent_to_customer: local(ctx, doc.delivered_at),
    paid: local(ctx, doc.paid_at),
    voided: local(ctx, doc.voided_at),
    notes: doc.notes,
    payment_methods: doc.show_payment_methods ? c.payment_methods : undefined,
  };
}

async function setStatus(ctx: Ctx, k: Kind, docId: string, status: string) {
  await apply(ctx, [{ op: 'update', table: DOC_TABLES[k].table, id: docId, set: { status } }]);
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
  sent_to_customer: local(ctx, d.delivered_at),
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
      const of = (table: string, columns: string, status: string) =>
        ctx.db.from(table).select(columns).eq('company_id', ctx.company.company_id).eq('status', status);
      const [openInv, openRep, paidInv, paidRep, unbilled] = await Promise.all([
        all((from, to) => of('invoices', inv, 'sent').order('due_date', { nullsFirst: false }).order('id').range(from, to)),
        all((from, to) => of('work_reports', '*', 'issued').order('issued_at').order('id').range(from, to)),
        all((from, to) => of('invoices', 'id, total', 'paid').gte('paid_at', since).order('id').range(from, to)),
        all((from, to) => of('work_reports', 'id, total', 'paid').gte('paid_at', since).order('id').range(from, to)),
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
      const status = args.status === 'issued' ? DOC_TABLES[k].issued : args.status;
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
      'One invoice or work report with its lines and totals: everything needed to tell the owner what it says or to write the message that delivers it. This server never sends email; delivery is yours, with the owner’s own tools (get_document_pdf has the file to attach, mark_delivered records that it went out).',
    input: { kind, id: id('invoice or report') },
    async run(args, ctx) {
      return documentOut(ctx, args.kind, args.id);
    },
  }),

  tool({
    name: 'get_document_pdf',
    level: 'look',
    kind: 'read',
    title: 'The PDF of an invoice or report',
    description:
      'A link to the invoice or work report as a PDF, the page the owner would print or send: the business’s own look, its payment methods and photos. Download it from the link (good for an hour) and attach it to the message that delivers it. A draft comes back watermarked DRAFT; an issued one is the same file every time. This server never sends email.',
    input: { kind, id: id('invoice or report') },
    async run(args, ctx) {
      const link = await documentLink(ctx, args.kind, args.id);
      return {
        url: `${ctx.origin ?? ''}${link.path}`,
        file_name: link.file_name,
        expires_at: link.expires_at,
        ...(link.photos_left_out ? { photos_left_out: link.photos_left_out, note: 'Some chosen photos are missing or in a format that can’t be printed.' } : {}),
      };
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
      const draft = await createInvoiceDraft(ctx, {
        jobId: args.job_id,
        from: args.from,
        to: args.to,
        includeTime: args.include_time,
        includeExpenses: args.include_expenses,
        timeIds: args.time_entry_ids,
        expenseIds: args.expense_ids,
        extraLines: args.extra_lines,
        notes: args.notes,
        showPaymentMethods: args.show_payment_methods,
      });
      return { ...(await documentOut(ctx, 'invoice', draft.id)), running_time_left_out: draft.skippedOpen };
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
      const all = [...lines, ...(args.extra_lines ?? []).map((c) => customLineRow(ctx, c, c.job_id))];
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
      await editDraft(ctx, args.kind, args.id, {
        addTimeIds: args.add_time_entry_ids,
        addExpenseIds: args.add_expense_ids,
        addLines: args.add_lines?.map(({ job_id, ...line }) => ({ ...line, jobId: job_id })),
        removeLineIds: args.remove_line_ids,
        notes: args.notes,
        dueDate: args.due_date,
        showPaymentMethods: args.show_payment_methods,
      });
      return documentOut(ctx, args.kind, args.id);
    },
  }),

  tool({
    name: 'issue_document',
    level: 'money',
    kind: 'write',
    title: 'Issue an invoice or report',
    description:
      'Finalise a draft: an invoice gets its number and due date, and its work is marked billed and locked against edits. Get the owner’s go-ahead first. Then deliver it with the owner’s own email or messaging (get_document_pdf has the file, get_document the contents) and call mark_delivered.',
    input: { kind, id: id('draft') },
    async run(args, ctx) {
      return setStatus(ctx, args.kind, args.id, DOC_TABLES[args.kind].issued);
    },
  }),

  tool({
    name: 'mark_delivered',
    level: 'paperwork',
    kind: 'write',
    title: 'Mark sent to the customer',
    description:
      'Record that an issued invoice or report went out to the customer (delivered: true), or that it didn’t after all (delivered: false). The owner’s review lists issued documents not yet marked sent. Do this after you have actually delivered it, with the owner’s own email or messaging; this server sends nothing.',
    input: { kind, id: id('invoice or report'), delivered: z.boolean() },
    async run(args, ctx) {
      const { doc } = await loadDocument(ctx, args.kind, args.id);
      if (doc.status === 'draft' || doc.status === 'void') {
        throw new ToolError('invalid', `A ${doc.status === 'draft' ? 'draft' : 'void'} ${args.kind} can’t be sent.`, doc.status === 'draft' ? 'Issue it first.' : undefined);
      }
      await setDelivered(ctx, args.kind, args.id, args.delivered);
      return documentOut(ctx, args.kind, args.id);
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
      return setStatus(ctx, args.kind, args.id, args.paid ? 'paid' : DOC_TABLES[args.kind].issued);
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
