// The owner's evening review: what needs them, one day's work, what is ready
// to bill. (Agent changes, its fourth block, is history.ts.)
import { punchFlags, toDate, type FlaggablePunch, type PunchFlag } from '../../domain/src/index.ts';
import { formatInvoiceNumber } from '../../domain/src/index.ts';
import { all, apply, dayAfter, dayStart, money, must, type Ctx, type Row } from './context.ts';
import { DOC_TABLES, type Kind } from './drafts.ts';
import { asPunch, hoursOf, unbilledWork, type Unbilled } from './work.ts';

type Billing = 'unbilled' | 'billed' | 'paid';

export interface PunchView {
  id: string;
  jobId: string;
  jobName: string;
  // In the "no job" bucket.
  noJob: boolean;
  customer: string | null;
  // Null when the company has one member: no need to say who.
  worker: string | null;
  startAt: string;
  endAt: string | null;
  // So far, while it is still running.
  hours: number;
  breaks: { id: string; startAt: string; endAt: string | null; note: string | null }[];
  notes: string | null;
  billing: Billing;
}

export interface ExpenseView {
  id: string;
  jobId: string;
  jobName: string;
  amount: number;
  merchant: string | null;
  description: string | null;
  spentAt: string;
  billing: Billing;
  hasReceipt: boolean;
  // Where the image is in storage; receiptBlob downloads it.
  receiptPath: string | null;
}

export type Reason = PunchFlag | 'auto_clock_out' | 'no_job';

export type NeedsItem =
  | { kind: 'punch'; punch: PunchView; reasons: Reason[]; attentionId: string | null; canConfirm: boolean }
  // Filed under "no job", so nothing would ever bill it.
  | { kind: 'expense'; expense: ExpenseView }
  | { kind: 'attention'; id: string; title: string; body: string | null; urgent: boolean }
  | { kind: 'rate'; jobId: string; jobName: string; hours: number }
  // Issued, and the owner hasn't said it went to the customer.
  | { kind: 'unsent'; docKind: Kind; id: string; title: string; total: number; issuedAt: string };

// Named one by one, not '*', so a server without time_ok_at says so instead
// of quietly leaving it out.
export const PUNCH_VIEW_COLUMNS =
  'id, job_id, user_id, start_at, end_at, notes, billing_status, time_ok_at, breaks(id, start_at, end_at, note), job:jobs(id, name, system, customer:customers(name))';

export const rowsOf = (ctx: Ctx, table: string, columns: string) => ctx.db.from(table).select(columns).eq('company_id', ctx.company.company_id);

// Who each punch belongs to, or null for everyone when there is one member.
export async function workerNames(ctx: Ctx): Promise<(userId: string) => string | null> {
  const members = await must<Row[]>(rowsOf(ctx, 'memberships', 'user_id, display_name'));
  if (members.length < 2) return () => null;
  const names = new Map(members.map((m) => [m.user_id, m.display_name]));
  return (userId) => names.get(userId) || 'Unnamed worker';
}

export function punchView(ctx: Ctx, p: Row, workerOf: (userId: string) => string | null): PunchView {
  return {
    id: p.id,
    jobId: p.job_id,
    jobName: p.job?.name ?? '?',
    noJob: !!p.job?.system,
    customer: p.job?.customer?.name ?? null,
    worker: workerOf(p.user_id),
    startAt: p.start_at,
    endAt: p.end_at,
    hours: hoursOf(p.end_at ? p : { ...p, end_at: ctx.now.toISOString() }),
    breaks: [...(p.breaks ?? [])]
      .sort((a: Row, b: Row) => toDate(a.start_at)!.getTime() - toDate(b.start_at)!.getTime())
      .map((b: Row) => ({ id: b.id, startAt: b.start_at, endAt: b.end_at, note: b.note })),
    notes: p.notes,
    billing: p.billing_status,
  };
}

export const EXPENSE_COLUMNS = 'id, job_id, amount, merchant, description, spent_at, billing_status, receipt_path';

export function expenseView(e: Row): ExpenseView {
  return {
    id: e.id,
    jobId: e.job_id,
    jobName: e.job?.name ?? '?',
    amount: Number(e.amount),
    merchant: e.merchant,
    description: e.description,
    spentAt: e.spent_at,
    billing: e.billing_status,
    hasReceipt: !!e.receipt_path,
    receiptPath: e.receipt_path ?? null,
  };
}

// Dates, not text: every punch is compared with every other.
export function flaggable(p: Row): FlaggablePunch {
  return { ...asPunch(p), start: toDate(p.start_at), end: toDate(p.end_at), id: p.id, userId: p.user_id, timeOk: p.time_ok_at != null };
}

// 'Dec 1 to Dec 8', in the company's time.
export function periodText(ctx: Ctx, r: Row): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: ctx.company.time_zone, month: 'short', day: 'numeric' });
  return [r.period_start, r.period_end].map(toDate).filter((d) => d != null).map((d) => day.format(d)).join(' to ');
}

// Everything waiting on the owner, whenever it happened, so a skipped evening
// loses nothing.
export async function needsYou(ctx: Ctx): Promise<NeedsItem[]> {
  const unsent = (k: Kind, columns: string) =>
    all((from, to) =>
      rowsOf(ctx, DOC_TABLES[k].table, columns).eq('status', DOC_TABLES[k].issued).is('delivered_at', null).order('issued_at').order('id').range(from, to)
    );
  const [punches, strays, attention, work, workerOf, unsentInvoices, unsentReports] = await Promise.all([
    all((from, to) => rowsOf(ctx, 'punches', PUNCH_VIEW_COLUMNS).eq('billing_status', 'unbilled').order('start_at').order('id').range(from, to)),
    all((from, to) =>
      rowsOf(ctx, 'expenses', `${EXPENSE_COLUMNS}, job:jobs!inner(name, system)`).eq('billing_status', 'unbilled').eq('job.system', true).order('spent_at').order('id').range(from, to)
    ),
    all((from, to) => rowsOf(ctx, 'attention_items', '*').is('resolved_at', null).order('created_at').order('id').range(from, to)),
    unbilledWork(ctx),
    workerNames(ctx),
    unsent('invoice', 'id, number, total, issued_at, job:jobs(name)'),
    unsent('report', 'id, total, issued_at, period_start, period_end'),
  ]);
  // A billed punch is settled, but an unbilled one may still overlap it.
  const earliest = punches[0]?.start_at;
  const settled = earliest
    ? await all((from, to) =>
        rowsOf(ctx, 'punches', 'id, user_id, start_at, end_at, time_ok_at').neq('billing_status', 'unbilled').gt('end_at', earliest).order('id').range(from, to)
      )
    : [];
  const others = [...punches, ...settled].map(flaggable);

  const open = attention.filter((i) => !i.expires_at || toDate(i.expires_at)! > ctx.now);
  // One item per punch: the notice about its clock-out joins its other
  // reasons. On a billed punch nothing can be fixed, so the notice stands alone.
  const editable = new Set(punches.map((p) => p.id));
  const clockOuts = new Map(open.filter((i) => i.kind === 'confirm_clock_out' && editable.has(i.subject_id)).map((i) => [i.subject_id, i.id as string]));
  const merged = new Set(clockOuts.values());

  const odd: Extract<NeedsItem, { kind: 'punch' }>[] = [];
  punches.forEach((p, i) => {
    const attentionId = clockOuts.get(p.id) ?? null;
    const reasons: Reason[] = [
      ...(attentionId ? (['auto_clock_out'] as const) : []),
      ...(p.job?.system ? (['no_job'] as const) : []),
      ...punchFlags(others[i]!, others, ctx.now, ctx.company.time_zone),
    ];
    if (!reasons.length) return;
    odd.push({
      kind: 'punch',
      punch: punchView(ctx, p, workerOf),
      reasons,
      attentionId,
      canConfirm: !reasons.includes('running') && !reasons.includes('no_job'),
    });
  });
  const notices = open
    .filter((i) => !merged.has(i.id))
    .map((i) => ({ kind: 'attention' as const, id: i.id as string, title: i.title as string, body: i.body as string | null, urgent: i.priority === 'urgent' }));

  return [
    ...odd.filter((i) => i.attentionId),
    ...notices.filter((i) => i.urgent),
    ...odd.filter((i) => !i.attentionId),
    ...strays.map((e) => ({ kind: 'expense' as const, expense: expenseView(e) })),
    ...[
      ...unsentInvoices.map((d) => ({ docKind: 'invoice' as const, id: d.id, title: [formatInvoiceNumber(d.number), d.job?.name].filter(Boolean).join(' · '), total: Number(d.total), issuedAt: d.issued_at as string })),
      ...unsentReports.map((d) => ({ docKind: 'report' as const, id: d.id, title: `Work report, ${periodText(ctx, d)}`, total: Number(d.total), issuedAt: d.issued_at as string })),
    ]
      .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))
      .map((d) => ({ kind: 'unsent' as const, ...d })),
    ...notices.filter((i) => !i.urgent),
    ...work
      .filter((w) => !w.system && w.unbilled.rate == null && w.unbilled.hours > 0)
      .map((w) => ({ kind: 'rate' as const, jobId: w.unbilled.job_id, jobName: w.unbilled.job, hours: w.unbilled.hours })),
  ];
}

// One calendar day in company time. Totals count a running punch so far, as
// the agent's get_time does.
export async function dayWork(
  ctx: Ctx,
  day: string
): Promise<{ punches: PunchView[]; expenses: ExpenseView[]; hours: number; jobs: number; spent: number }> {
  const start = dayStart(ctx, day).toISOString();
  const end = dayStart(ctx, dayAfter(day)).toISOString();
  const within = (table: string, columns: string, at: string) =>
    all((from, to) => rowsOf(ctx, table, columns).gte(at, start).lt(at, end).order(at).order('id').range(from, to));
  const [punchRows, expenseRows, workerOf] = await Promise.all([
    within('punches', PUNCH_VIEW_COLUMNS, 'start_at'),
    within('expenses', `${EXPENSE_COLUMNS}, job:jobs(name)`, 'spent_at'),
    workerNames(ctx),
  ]);
  const punches = punchRows.map((p) => punchView(ctx, p, workerOf));
  const expenses = expenseRows.map(expenseView);
  return {
    punches,
    expenses,
    hours: Math.round(punches.reduce((s, p) => s + p.hours, 0) * 100) / 100,
    jobs: new Set([...punches, ...expenses].map((x) => x.jobId)).size,
    spent: money(ctx, expenses.reduce((s, e) => s + e.amount, 0)),
  };
}

export interface DraftView {
  kind: Kind;
  id: string;
  title: string;
  total: number;
}

// Finished, unbilled work by job, largest first, and the drafts already made.
export async function readyToBill(ctx: Ctx): Promise<{ jobs: Unbilled[]; drafts: DraftView[] }> {
  const drafts = (table: string, columns: string) =>
    all((from, to) => rowsOf(ctx, table, columns).eq('status', 'draft').order('created_at', { ascending: false }).order('id').range(from, to));
  const [work, invoices, reports] = await Promise.all([
    unbilledWork(ctx),
    drafts('invoices', 'id, total, job:jobs(name)'),
    drafts('work_reports', 'id, total, period_start, period_end'),
  ]);
  const period = (r: Row) => periodText(ctx, r);
  return {
    jobs: work.filter((w) => !w.system && (w.unbilled.hours > 0 || w.unbilled.expenses > 0)).map((w) => w.unbilled),
    drafts: [
      ...invoices.map((i) => ({ kind: 'invoice' as const, id: i.id, title: i.job?.name ?? '?', total: Number(i.total) })),
      ...reports.map((r) => ({ kind: 'report' as const, id: r.id, title: period(r), total: Number(r.total) })),
    ],
  };
}

// Right: these times are correct. The punch first, so a failure in between
// leaves the notice on the list rather than losing the question.
export async function confirmPunch(ctx: Ctx, item: Extract<NeedsItem, { kind: 'punch' }>): Promise<void> {
  await apply(ctx, [{ op: 'update', table: 'punches', id: item.punch.id, set: { time_ok_at: ctx.now.toISOString() } }]);
  if (item.attentionId) await finishAttention(ctx, item.attentionId);
}

export async function finishAttention(ctx: Ctx, id: string): Promise<void> {
  await must(ctx.db.rpc('acknowledge_attention', { p_item: id, p_resolve: true }));
}

export async function setJobRate(ctx: Ctx, jobId: string, rate: number): Promise<void> {
  await apply(ctx, [{ op: 'update', table: 'jobs', id: jobId, set: { hourly_rate: rate } }]);
}

// Where a punch or expense can be moved to.
export async function jobChoices(ctx: Ctx): Promise<{ id: string; name: string; customer: string | null }[]> {
  const jobs = await all((from, to) =>
    rowsOf(ctx, 'jobs', 'id, name, customer:customers(name)').eq('status', 'active').eq('system', false).is('removed_at', null).order('name').order('id').range(from, to)
  );
  return jobs.map((j) => ({ id: j.id, name: j.name, customer: j.customer?.name ?? null }));
}
