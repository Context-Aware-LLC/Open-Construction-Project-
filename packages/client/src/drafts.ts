// Building documents from unbilled work. Totals come from packages/domain and
// the database checks them again when a document is issued.
import { documentTotals, expenseLine, punchLine, totalHours, type BillingLine } from '../../domain/src/index.ts';
import { all, apply, dayAfter, dayStart, money, must, Refusal, type Ctx, type Row } from './context.ts';
import { asPunch, jobsWithRates, PUNCH_COLUMNS } from './work.ts';

export type Kind = 'invoice' | 'report';

export const DOC_TABLES = {
  invoice: { table: 'invoices', lines: 'invoice_lines', fk: 'invoice_id', issued: 'sent' },
  report: { table: 'work_reports', lines: 'work_report_lines', fk: 'report_id', issued: 'issued' },
} as const;

// A line with nothing behind it: a trip charge, a flat price, a discount.
export interface CustomLine {
  description: string;
  amount: number;
  hours?: number;
  date?: string;
}

export async function companyTax(ctx: Ctx): Promise<{ tax_label: string | null; tax_rate: number | null }> {
  const c = await must<Row>(ctx.db.from('companies').select('tax_label, tax_rate').eq('id', ctx.company.company_id).single());
  return { tax_label: c.tax_label, tax_rate: c.tax_rate == null ? null : Number(c.tax_rate) };
}

// Billing lines for chosen or matching unbilled items on the given jobs.
export async function billableLines(
  ctx: Ctx,
  opts: { jobIds: string[]; from?: string; to?: string; timeIds?: string[]; expenseIds?: string[]; time: boolean; expenses: boolean }
): Promise<{ lines: (BillingLine & { job_id: string })[]; skippedOpen: number }> {
  const lines: (BillingLine & { job_id: string })[] = [];
  let skippedOpen = 0;
  const matching = (table: string, columns: string, when: string, ids?: string[]) =>
    all((start, end) => {
      let q = ctx.db.from(table).select(columns).eq('company_id', ctx.company.company_id).eq('billing_status', 'unbilled');
      if (ids?.length) q = q.in('id', ids);
      else {
        q = q.in('job_id', opts.jobIds);
        if (opts.from) q = q.gte(when, dayStart(ctx, opts.from).toISOString());
        if (opts.to) q = q.lt(when, dayStart(ctx, dayAfter(opts.to)).toISOString());
      }
      return q.order(when).order('id').range(start, end);
    });
  const priced = await jobsWithRates(ctx, opts.jobIds);
  if (opts.time || opts.timeIds?.length) {
    for (const p of await matching('punches', PUNCH_COLUMNS, 'start_at', opts.timeIds)) {
      if (!p.end_at) {
        skippedOpen++;
        continue;
      }
      const rate = priced.get(p.job_id)?.rate;
      if (rate == null) {
        throw new Refusal('no_rate', `No hourly rate for ${priced.get(p.job_id)?.job.name ?? 'this job'}.`, 'Set one with update_job, update_customer, or in the business settings.');
      }
      lines.push({ ...punchLine({ ...asPunch(p), id: p.id, notes: p.notes }, rate, ctx.company.currency), job_id: p.job_id });
    }
  }
  if (opts.expenses || opts.expenseIds?.length) {
    for (const e of await matching('expenses', '*', 'spent_at', opts.expenseIds)) {
      lines.push({
        ...expenseLine({ id: e.id, amount: Number(e.amount), date: e.spent_at, description: e.description, merchant: e.merchant }, ctx.company.currency),
        job_id: e.job_id,
      });
    }
  }
  return { lines, skippedOpen };
}

export function lineRow(l: BillingLine & { job_id?: string }, position: number, k: Kind, docId: string, ctx: Ctx): Row {
  return {
    [DOC_TABLES[k].fk]: docId,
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

export function customLineRow(ctx: Ctx, c: CustomLine, jobId?: string): BillingLine & { job_id?: string } {
  return { type: 'custom', description: c.description, amount: money(ctx, c.amount), hours: c.hours ?? null, serviceDate: c.date ? dayStart(ctx, c.date) : null, job_id: jobId };
}

export function totalsFor(ctx: Ctx, k: Kind, lines: { amount: number; hours?: number | null }[], taxRate: number | null): Row {
  const t = documentTotals(lines, taxRate, ctx.company.currency);
  return { subtotal: t.subtotal, tax_amount: t.taxAmount, total: t.total, ...(k === 'report' ? { total_hours: totalHours(lines) } : {}) };
}

export interface InvoiceDraftInput {
  jobId: string;
  // Company-local days, inclusive.
  from?: string;
  to?: string;
  includeTime?: boolean;
  includeExpenses?: boolean;
  // Bill exactly these instead of everything that matches.
  timeIds?: string[];
  expenseIds?: string[];
  extraLines?: CustomLine[];
  notes?: string;
  showPaymentMethods?: boolean;
}

// One job's unbilled work as a draft invoice. Running time is left out and
// counted in skippedOpen.
export async function createInvoiceDraft(ctx: Ctx, input: InvoiceDraftInput): Promise<{ id: string; skippedOpen: number }> {
  const explicit = !!(input.timeIds?.length || input.expenseIds?.length);
  const { lines, skippedOpen } = await billableLines(ctx, {
    jobIds: [input.jobId],
    from: input.from,
    to: input.to,
    timeIds: input.timeIds,
    expenseIds: input.expenseIds,
    time: !explicit && input.includeTime !== false,
    expenses: !explicit && input.includeExpenses !== false,
  });
  const billed = [...lines, ...(input.extraLines ?? []).map((c) => customLineRow(ctx, c))];
  if (billed.length === 0) {
    throw new Refusal('nothing_to_bill', 'No unbilled work matches.', skippedOpen ? 'The clock is still running on this job; clock out first.' : undefined);
  }
  const tax = await companyTax(ctx);
  const id = crypto.randomUUID();
  await apply(ctx, [
    {
      op: 'insert',
      table: 'invoices',
      rows: [{ id, job_id: input.jobId, ...tax, ...totalsFor(ctx, 'invoice', billed, tax.tax_rate), notes: input.notes, show_payment_methods: input.showPaymentMethods ?? false }],
    },
    { op: 'insert', table: 'invoice_lines', rows: billed.map((l, i) => lineRow(l, i, 'invoice', id, ctx)) },
  ]);
  return { id, skippedOpen };
}
