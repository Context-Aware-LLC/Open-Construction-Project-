// Invoices and work reports: reading them, editing a draft, and the steps of
// their life (issue, sent, paid, void). Shared by the agent's tools and the desk.
import { formatInvoiceNumber, localDateKey, punchFlags, type BillingLine, type PunchFlag } from '../../domain/src/index.ts';
import { all, apply, must, Refusal, type Ctx, type Op, type Row } from './context.ts';
import { billableLines, customLineRow, DOC_TABLES, lineRow, totalsFor, type CustomLine, type Kind } from './drafts.ts';
import { flaggable, periodText } from './review.ts';
import { PUNCH_COLUMNS } from './work.ts';

export async function loadDocument(ctx: Ctx, k: Kind, docId: string) {
  const t = DOC_TABLES[k];
  const doc = await must<Row | null>(
    ctx.db
      .from(t.table)
      .select(k === 'invoice' ? '*, job:jobs(id, name, address, customer:customers(id, name, email, phone, address))' : '*')
      .eq('id', docId)
      .maybeSingle()
  );
  if (!doc) throw new Refusal('not_found', `No such ${k}.`);
  const lines = await must<Row[]>(ctx.db.from(t.lines).select('*').eq(t.fk, docId).order('position'));
  return { doc, lines };
}

// What the owner calls it. An invoice is "sent" in the database once issued;
// that is not the same as having been sent to the customer.
export type DocState = 'draft' | 'issued' | 'paid' | 'void';
export const stateOf = (status: string): DocState => (status === 'sent' || status === 'issued' ? 'issued' : (status as DocState));
const statusOf = (k: Kind, state: DocState): string => (state === 'issued' ? DOC_TABLES[k].issued : state);

// ---------------------------------------------------------------------------
// The list

export interface DocListItem {
  kind: Kind;
  id: string;
  number: string | null;
  state: DocState;
  // The job, or the weeks a report covers.
  title: string;
  customer: string | null;
  total: number;
  dueDate: string | null;
  createdAt: string;
  issuedAt: string | null;
  paidAt: string | null;
  // Issued, and not yet sent to the customer.
  unsent: boolean;
  overdue: boolean;
}

// Both kinds, newest first. With a job: the invoices for it and the reports
// with a line on it.
export async function listDocuments(ctx: Ctx, filter: { state?: DocState; jobId?: string } = {}): Promise<DocListItem[]> {
  const cid = ctx.company.company_id;
  const { jobId } = filter;
  const reportIds = jobId
    ? [...new Set((await all((from, to) => ctx.db.from('work_report_lines').select('report_id').eq('company_id', cid).eq('job_id', jobId).order('id').range(from, to))).map((r) => r.report_id as string))]
    : [];
  const query = (k: Kind, columns: string) => {
    let q = ctx.db.from(DOC_TABLES[k].table).select(columns).eq('company_id', cid);
    if (filter.state) q = q.eq('status', statusOf(k, filter.state));
    return q;
  };
  const of = async (k: Kind, columns: string): Promise<Row[]> => {
    if (jobId && k === 'report') {
      // Ids travel in the address, so a hundred at a time.
      const parts = Array.from({ length: Math.ceil(reportIds.length / 100) }, (_, i) => reportIds.slice(i * 100, (i + 1) * 100));
      return (await Promise.all(parts.map((ids) => must<Row[]>(query(k, columns).in('id', ids))))).flat();
    }
    return all((from, to) => (jobId ? query(k, columns).eq('job_id', jobId) : query(k, columns)).order('created_at', { ascending: false }).order('id').range(from, to));
  };
  const [invoices, reports] = await Promise.all([
    of('invoice', 'id, number, status, total, due_date, created_at, issued_at, paid_at, delivered_at, job:jobs(name, customer:customers(name))'),
    of('report', 'id, status, total, created_at, issued_at, paid_at, delivered_at, period_start, period_end'),
  ]);
  const day = localDateKey(ctx.now, ctx.company.time_zone)!;
  const item = (k: Kind, r: Row): DocListItem => {
    const state = stateOf(r.status);
    return {
      kind: k,
      id: r.id,
      number: k === 'invoice' ? formatInvoiceNumber(r.number) || null : null,
      state,
      title: k === 'invoice' ? (r.job?.name ?? '?') : periodText(ctx, r),
      customer: k === 'invoice' ? (r.job?.customer?.name ?? null) : null,
      total: Number(r.total),
      dueDate: r.due_date ?? null,
      createdAt: r.created_at,
      issuedAt: r.issued_at,
      paidAt: r.paid_at,
      unsent: state === 'issued' && r.delivered_at == null,
      overdue: state === 'issued' && !!r.due_date && r.due_date < day,
    };
  };
  return [...invoices.map((r) => item('invoice', r)), ...reports.map((r) => item('report', r))].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ---------------------------------------------------------------------------
// One document

export interface DocLineView {
  id: string;
  type: string;
  description: string;
  serviceDate: string | null;
  hours: number | null;
  amount: number;
  punchId: string | null;
  expenseId: string | null;
  jobId: string | null;
  // A punch on a draft that looks wrong, in the review's terms.
  flags: PunchFlag[];
}

export interface DocView {
  kind: Kind;
  id: string;
  state: DocState;
  number: string | null;
  jobId: string | null;
  jobName: string | null;
  // The jobs it bills: an invoice's own, or those a report's lines are on.
  jobIds: string[];
  customer: { name: string; email: string | null; phone: string | null } | null;
  periodStart: string | null;
  periodEnd: string | null;
  lines: DocLineView[];
  subtotal: number;
  taxLabel: string | null;
  taxRate: number | null;
  taxAmount: number;
  total: number;
  totalHours: number | null;
  dueDate: string | null;
  notes: string | null;
  showPaymentMethods: boolean;
  photoPaths: string[];
  // What the company has set, shown when the toggle is on.
  paymentMethods: string[];
  issuedAt: string | null;
  paidAt: string | null;
  voidedAt: string | null;
  deliveredAt: string | null;
}

// The punches a draft bills that the review would have stopped on.
async function draftFlags(ctx: Ctx, punchIds: string[]): Promise<Map<string, PunchFlag[]>> {
  const out = new Map<string, PunchFlag[]>();
  if (!punchIds.length) return out;
  const chunks = Array.from({ length: Math.ceil(punchIds.length / 100) }, (_, i) => punchIds.slice(i * 100, (i + 1) * 100));
  const mine = (await Promise.all(chunks.map((c) => must<Row[]>(ctx.db.from('punches').select(PUNCH_COLUMNS).in('id', c))))).flat();
  const earliest = mine.map((p) => p.start_at as string).sort()[0];
  const around = earliest
    ? await all((from, to) => ctx.db.from('punches').select('id, user_id, start_at, end_at, time_ok_at').eq('company_id', ctx.company.company_id).gt('end_at', earliest).order('id').range(from, to))
    : [];
  const others = [...new Map([...around, ...mine].map((p) => [p.id, p])).values()].map(flaggable);
  for (const p of mine) {
    const flags = punchFlags(flaggable(p), others, ctx.now, ctx.company.time_zone);
    if (flags.length) out.set(p.id, flags);
  }
  return out;
}

export async function documentView(ctx: Ctx, k: Kind, docId: string): Promise<DocView> {
  const { doc, lines } = await loadDocument(ctx, k, docId);
  const state = stateOf(doc.status);
  const [company, flags] = await Promise.all([
    must<Row>(ctx.db.from('companies').select('payment_methods').eq('id', ctx.company.company_id).single()),
    state === 'draft' ? draftFlags(ctx, lines.map((l) => l.punch_id).filter((x) => x != null)) : new Map<string, PunchFlag[]>(),
  ]);
  const c = doc.job?.customer;
  return {
    kind: k,
    id: doc.id,
    state,
    number: k === 'invoice' ? formatInvoiceNumber(doc.number) || null : null,
    jobId: doc.job_id ?? null,
    jobName: doc.job?.name ?? null,
    jobIds: k === 'invoice' ? [doc.job_id] : [...new Set<string>(lines.map((l) => l.job_id))],
    customer: c ? { name: c.name, email: c.email ?? null, phone: c.phone ?? null } : null,
    periodStart: doc.period_start ?? null,
    periodEnd: doc.period_end ?? null,
    lines: lines.map((l) => ({
      id: l.id,
      type: l.type,
      description: l.description,
      serviceDate: l.service_date,
      hours: l.hours == null ? null : Number(l.hours),
      amount: Number(l.amount),
      punchId: l.punch_id,
      expenseId: l.expense_id,
      jobId: l.job_id ?? null,
      flags: (l.punch_id && flags.get(l.punch_id)) || [],
    })),
    subtotal: Number(doc.subtotal),
    taxLabel: doc.tax_label,
    taxRate: doc.tax_rate == null ? null : Number(doc.tax_rate),
    taxAmount: Number(doc.tax_amount),
    total: Number(doc.total),
    totalHours: k === 'report' ? Number(doc.total_hours) : null,
    dueDate: doc.due_date ?? null,
    notes: doc.notes,
    showPaymentMethods: !!doc.show_payment_methods,
    photoPaths: doc.photo_paths ?? [],
    paymentMethods: company.payment_methods ?? [],
    issuedAt: doc.issued_at,
    paidAt: doc.paid_at,
    voidedAt: doc.voided_at,
    deliveredAt: doc.delivered_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Editing a draft

export interface DraftEdit {
  addTimeIds?: string[];
  addExpenseIds?: string[];
  // A report line says which job it belongs to.
  addLines?: (CustomLine & { jobId?: string })[];
  removeLineIds?: string[];
  // Words on any line; the amount only on a custom one, since the rest come
  // from the work they bill.
  changeLines?: { id: string; description?: string; amount?: number }[];
  notes?: string | null;
  dueDate?: string | null;
  showPaymentMethods?: boolean;
  photoPaths?: string[];
}

export async function editDraft(ctx: Ctx, k: Kind, docId: string, edit: DraftEdit): Promise<void> {
  const { doc, lines } = await loadDocument(ctx, k, docId);
  if (doc.status !== 'draft') {
    throw new Refusal('document_locked', `This ${k} is ${stateOf(doc.status)}.`, 'Void it and draft a new one.');
  }
  const removed = new Set(edit.removeLineIds ?? []);
  const changes = new Map((edit.changeLines ?? []).map((c) => [c.id, c]));
  const ops: Op[] = [];
  const kept = lines.filter((l) => !removed.has(l.id));
  for (const [lineId, c] of changes) {
    const line = kept.find((l) => l.id === lineId);
    if (!line) throw new Refusal('not_found', 'That line isn’t on this draft.');
    const set: Row = {};
    if (c.description !== undefined && c.description !== line.description) {
      if (!c.description.trim()) throw new Refusal('invalid', 'A line needs some words.');
      set.description = c.description.trim();
    }
    if (c.amount !== undefined && c.amount !== Number(line.amount)) {
      if (line.type !== 'custom') throw new Refusal('invalid', 'This line comes from recorded work; change the work, or take the line off and add your own.');
      set.amount = c.amount;
      line.amount = c.amount;
    }
    if (Object.keys(set).length) ops.push({ op: 'update', table: DOC_TABLES[k].lines, id: lineId, set });
  }

  const jobIds = k === 'invoice' ? [doc.job_id] : [...new Set(lines.map((l) => l.job_id))];
  const added: (BillingLine & { job_id?: string })[] = edit.addTimeIds?.length || edit.addExpenseIds?.length
    ? (await billableLines(ctx, { jobIds, timeIds: edit.addTimeIds, expenseIds: edit.addExpenseIds, time: false, expenses: false })).lines
    : [];
  for (const c of edit.addLines ?? []) {
    if (k === 'report' && !c.jobId) throw new Refusal('invalid', 'A report line needs the job it belongs to.');
    added.push(customLineRow(ctx, c, c.jobId));
  }

  const all = [...kept.map((l) => ({ amount: Number(l.amount), hours: l.hours == null ? null : Number(l.hours) })), ...added];
  const set: Row = { ...totalsFor(ctx, k, all, doc.tax_rate == null ? null : Number(doc.tax_rate)) };
  if ((set.total as number) < 0) throw new Refusal('invalid', 'This would make the total less than nothing.', 'Take the discount down, or add more to bill.');
  if (edit.notes !== undefined) set.notes = edit.notes?.trim() || null;
  if (k === 'invoice' && edit.dueDate !== undefined) set.due_date = edit.dueDate;
  if (k === 'invoice' && edit.showPaymentMethods !== undefined) set.show_payment_methods = edit.showPaymentMethods;
  if (edit.photoPaths !== undefined) set.photo_paths = edit.photoPaths;

  const start = kept.reduce((m, l) => Math.max(m, l.position + 1), 0);
  const first: Op[] = [];
  if (removed.size) first.push({ op: 'delete', table: DOC_TABLES[k].lines, ids: [...removed] });
  if (added.length) ops.push({ op: 'insert', table: DOC_TABLES[k].lines, rows: added.map((l, i) => lineRow(l, start + i, k, docId, ctx)) });
  await apply(ctx, [...first, ...ops, { op: 'update', table: DOC_TABLES[k].table, id: docId, set }]);
}

// Unbilled work on the draft's job (or jobs) that could still be added to it.
export async function addableWork(ctx: Ctx, k: Kind, docId: string): Promise<{ timeId: string | null; expenseId: string | null; description: string; date: string | null; amount: number; hours: number | null; jobId: string }[]> {
  const { doc, lines } = await loadDocument(ctx, k, docId);
  const jobIds = k === 'invoice' ? [doc.job_id] : [...new Set(lines.map((l) => l.job_id as string))];
  const { lines: open } = await billableLines(ctx, { jobIds, time: true, expenses: true });
  return open.map((l) => ({ timeId: l.punchId ?? null, expenseId: l.expenseId ?? null, description: l.description, date: l.serviceDate ? l.serviceDate.toISOString() : null, amount: l.amount, hours: l.hours ?? null, jobId: l.job_id }));
}

// The job's photos, newest first, that a draft could show.
export async function jobPhotos(ctx: Ctx, jobIds: string[]): Promise<{ path: string; at: string; jobId: string }[]> {
  if (!jobIds.length) return [];
  const rows = await all((from, to) =>
    ctx.db.from('attachments').select('storage_path, created_at, job_id').eq('company_id', ctx.company.company_id).eq('kind', 'job_photo').in('job_id', jobIds).order('created_at', { ascending: false }).order('id').range(from, to)
  );
  return rows.map((r) => ({ path: r.storage_path, at: r.created_at, jobId: r.job_id }));
}

// ---------------------------------------------------------------------------
// Steps in a document's life

export type Step = 'issue' | 'paid' | 'unpaid' | 'void';
const TARGET: Record<Step, (k: Kind) => string> = {
  issue: (k) => DOC_TABLES[k].issued,
  paid: () => 'paid',
  unpaid: (k) => DOC_TABLES[k].issued,
  void: () => 'void',
};

export async function stepDocument(ctx: Ctx, k: Kind, docId: string, step: Step): Promise<void> {
  await apply(ctx, [{ op: 'update', table: DOC_TABLES[k].table, id: docId, set: { status: TARGET[step](k) } }]);
}

// The owner sent it to the customer (or didn't, after all).
export async function setDelivered(ctx: Ctx, k: Kind, docId: string, delivered: boolean): Promise<void> {
  await apply(ctx, [{ op: 'update', table: DOC_TABLES[k].table, id: docId, set: { delivered_at: delivered ? ctx.now.toISOString() : null } }]);
}

export async function deleteDraft(ctx: Ctx, k: Kind, docId: string): Promise<void> {
  await apply(ctx, [{ op: 'delete', table: DOC_TABLES[k].table, ids: [docId] }]);
}
