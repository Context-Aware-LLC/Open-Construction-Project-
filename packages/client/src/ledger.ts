// Time and expenses over a range of company days: the desk's two ledgers.
import { punchFlags, type PunchFlag } from '../../domain/src/index.ts';
import { all, dayAfter, dayStart, money, Refusal, type Ctx } from './context.ts';
import { EXPENSE_COLUMNS, expenseView, flaggable, PUNCH_VIEW_COLUMNS, punchView, rowsOf, workerNames, type ExpenseView, type PunchView } from './review.ts';

export interface RangeFilter {
  // Inclusive company days, YYYY-MM-DD.
  from: string;
  to: string;
  jobId?: string;
  billing?: 'unbilled' | 'billed' | 'paid';
}

export type { PunchFlag };

// A punch with the questions the review page would ask about it.
export type LedgerPunch = PunchView & { flags: PunchFlag[] };

// Oldest first. Hours count a running punch so far, as get_time does.
export async function punchesIn(ctx: Ctx, f: RangeFilter): Promise<{ punches: LedgerPunch[]; hours: number }> {
  const start = dayStart(ctx, f.from).toISOString();
  const end = dayStart(ctx, dayAfter(f.to)).toISOString();
  const [rows, workerOf, neighbours] = await Promise.all([
    all((from, to) => {
      let q = rowsOf(ctx, 'punches', PUNCH_VIEW_COLUMNS).gte('start_at', start).lt('start_at', end);
      if (f.jobId) q = q.eq('job_id', f.jobId);
      if (f.billing) q = q.eq('billing_status', f.billing);
      return q.order('start_at').order('id').range(from, to);
    }),
    workerNames(ctx),
    // Whatever overlaps the range, whoever it is billed to: a flag compares
    // each punch with every other.
    all((from, to) =>
      rowsOf(ctx, 'punches', 'id, user_id, start_at, end_at, time_ok_at')
        .lt('start_at', end)
        .or(`end_at.is.null,end_at.gt.${start}`)
        .order('id')
        .range(from, to)
    ),
  ]);
  const others = [...new Map([...neighbours, ...rows].map((p) => [p.id, p])).values()].map(flaggable);
  const byId = new Map(others.map((o) => [o.id, o]));
  const punches = rows.map((p) => ({
    ...punchView(ctx, p, workerOf),
    flags: punchFlags(byId.get(p.id)!, others, ctx.now, ctx.company.time_zone),
  }));
  return { punches, hours: Math.round(punches.reduce((s, p) => s + p.hours, 0) * 100) / 100 };
}

// Oldest first, with their total.
export async function expensesIn(ctx: Ctx, f: RangeFilter): Promise<{ expenses: ExpenseView[]; total: number }> {
  const start = dayStart(ctx, f.from).toISOString();
  const end = dayStart(ctx, dayAfter(f.to)).toISOString();
  const rows = await all((from, to) => {
    let q = rowsOf(ctx, 'expenses', `${EXPENSE_COLUMNS}, job:jobs(name)`).gte('spent_at', start).lt('spent_at', end);
    if (f.jobId) q = q.eq('job_id', f.jobId);
    if (f.billing) q = q.eq('billing_status', f.billing);
    return q.order('spent_at').order('id').range(from, to);
  });
  const expenses = rows.map(expenseView);
  return { expenses, total: money(ctx, expenses.reduce((s, e) => s + e.amount, 0)) };
}

// A receipt's bytes, downloaded with the caller's own session.
export async function receiptBlob(ctx: Ctx, path: string): Promise<Blob> {
  if (!ctx.db.storage) throw new Refusal('unavailable', 'This connection can’t load receipts.');
  const { data, error } = await ctx.db.storage.from('company-files').download(path);
  if (error || !data) throw new Refusal('not_found', 'That receipt is missing from storage.', error?.message);
  return data;
}
