// Reading punches and pricing work: the shared math from packages/domain,
// fed from the database.
import { punchHours, type PunchLike } from '../../domain/src/index.ts';
import { all, must, money, rateFor, type Ctx, type Row } from './context.ts';

export const PUNCH_COLUMNS = '*, breaks(id, start_at, end_at, note)';

export function asPunch(p: Row): PunchLike {
  return {
    start: p.start_at,
    end: p.end_at,
    breaks: (p.breaks ?? []).map((b: Row) => ({ start: b.start_at, end: b.end_at, note: b.note })),
  };
}

export function hoursOf(p: Row): number {
  return punchHours(asPunch(p));
}

export interface Priced {
  job: Row;
  customer: Row | null;
  rate: number | null;
}

// Each job with its customer and the rate it bills at.
export async function jobsWithRates(ctx: Ctx, jobIds: string[]): Promise<Map<string, Priced>> {
  if (jobIds.length === 0) return new Map();
  // Ids travel in the address, so look them up a hundred at a time.
  const ids = [...new Set(jobIds)];
  const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100));
  const [jobs, company] = await Promise.all([
    Promise.all(chunks.map((c) => must<Row[]>(ctx.db.from('jobs').select('*, customer:customers(*)').in('id', c)))).then((r) => r.flat()),
    must<Row>(ctx.db.from('companies').select('default_hourly_rate').eq('id', ctx.company.company_id).single()),
  ]);
  return new Map(jobs.map((j) => [j.id, { job: j, customer: j.customer ?? null, rate: rateFor(j, j.customer, company.default_hourly_rate) }]));
}

export interface Unbilled {
  job_id: string;
  job: string;
  customer: string | null;
  hours: number;
  labor: number;
  expenses: number;
  amount: number;
  rate: number | null;
  open_punch: boolean;
}

// Finished, unbilled work per job: hours at the job's rate plus expenses.
// A punch still running counts nothing until it ends.
export async function unbilledByJob(ctx: Ctx, filter: { jobIds?: string[] } = {}): Promise<Unbilled[]> {
  return (await unbilledWork(ctx, filter)).map((w) => w.unbilled);
}

// The same, with whether each job is the "no job" bucket, whose time has to
// move to a real job before it can be billed.
export async function unbilledWork(ctx: Ctx, filter: { jobIds?: string[] } = {}): Promise<{ unbilled: Unbilled; system: boolean }[]> {
  const rows = (table: string, columns: string) =>
    all((from, to) => {
      const q = ctx.db.from(table).select(columns).eq('company_id', ctx.company.company_id).eq('billing_status', 'unbilled');
      return (filter.jobIds ? q.in('job_id', filter.jobIds) : q).order('id').range(from, to);
    });
  const [punches, expenses] = await Promise.all([rows('punches', PUNCH_COLUMNS), rows('expenses', 'id, job_id, amount')]);
  const jobIds = [...new Set([...punches.map((p) => p.job_id), ...expenses.map((e) => e.job_id)])];
  const priced = await jobsWithRates(ctx, jobIds);
  return jobIds
    .map((jobId) => {
      const p = priced.get(jobId);
      const mine = punches.filter((x) => x.job_id === jobId);
      const closed = mine.filter((x) => x.end_at);
      const hours = Math.round(closed.reduce((s, x) => s + hoursOf(x), 0) * 100) / 100;
      const labor = money(ctx, closed.reduce((s, x) => s + hoursOf(x) * (p?.rate ?? 0), 0));
      const spent = money(ctx, expenses.filter((x) => x.job_id === jobId).reduce((s, x) => s + Number(x.amount), 0));
      const unbilled = {
        job_id: jobId,
        job: p?.job.name ?? '?',
        customer: p?.customer?.name ?? null,
        hours,
        labor,
        expenses: spent,
        amount: money(ctx, labor + spent),
        rate: p?.rate ?? null,
        open_punch: mine.some((x) => !x.end_at),
      };
      return { unbilled, system: !!p?.job.system };
    })
    .sort((a, b) => b.unbilled.amount - a.unbilled.amount);
}
