// Every tool at least once, against the real endpoint.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { connect, owner, rest, type Agent, type Owner } from './helpers.ts';
import { ALL_TOOL_NAMES } from './names.ts';

let o: Owner;
let a: Agent;
let customer: { id: string };
let job: { id: string };

beforeAll(async () => {
  o = await owner();
  a = await connect(o, 'money');
  customer = (await a.call('create_customers', { customers: [{ name: 'Nguyen', address: '9 Elm Rd', email: 'n@example.test' }] })).customers[0];
  job = (await a.call('create_jobs', { jobs: [{ name: 'Bathroom', customer_id: customer.id, address: '9 Elm Rd' }] })).jobs[0];
});

describe('catalog', () => {
  it('a money connection sees the whole catalog, and every tool is exercised below', async () => {
    expect(await a.list()).toEqual([...ALL_TOOL_NAMES].sort());
  });
});

describe('customers and jobs', () => {
  it('finds, reads and changes customers and jobs', async () => {
    expect((await a.call('search_customers', { query: 'nguy' })).items.map((c: { name: string }) => c.name)).toEqual(['Nguyen']);
    expect((await a.call('search_customers', { query: 'nobody' })).items).toEqual([]);
    expect((await a.call('search_jobs', { query: 'bath' })).items[0]).toMatchObject({ id: job.id, customer: { name: 'Nguyen' } });
    const updated = await a.call('update_job', { id: job.id, hourly_rate: 70, auto_clock_out: false });
    expect(updated).toMatchObject({ hourly_rate: 70, auto_clock_out: false });
    const archived = await a.call('update_job', { id: job.id, archived: true });
    expect(archived.status).toBe('archived');
    expect((await a.call('search_jobs', {})).items).toEqual([]);
    expect((await a.call('search_jobs', { status: 'all' })).items).toHaveLength(1);
    await a.call('update_job', { id: job.id, archived: false });
    expect((await a.call('update_customer', { id: customer.id, phone: '555-0142', email: null })).email).toBeNull();
  });

  it('splits hours between tasks by when work switched', async () => {
    const { work_categories } = await a.call('create_work_categories', { labels: ['Tile', 'Plumbing'] });
    const { tasks } = await a.call('add_job_tasks', { job_id: job.id, tasks: [{ text: 'Demo old tile', category_id: work_categories[0].id }, { text: 'Set new shower valve' }] });
    expect((await a.call('get_business')).work_categories.map((c: { label: string }) => c.label)).toEqual(['Plumbing', 'Tile']);
    await a.call('clock_in', { job_id: job.id, at: '2026-12-02T08:00', task_id: tasks[0].id });
    await a.call('switch_task', { task_id: tasks[1].id, at: '2026-12-02T10:00' });
    await a.call('clock_out', { at: '2026-12-02T11:30' });
    await a.call('update_job_task', { id: tasks[0].id, done: true });
    const full = await a.call('get_job', { id: job.id });
    expect(full.tasks).toEqual([
      expect.objectContaining({ text: 'Demo old tile', done: true, hours: 2 }),
      expect.objectContaining({ text: 'Set new shower valve', done: false, hours: 1.5 }),
    ]);
    expect(full.unbilled).toMatchObject({ hours: 3.5, amount: 245 });
    const c = await a.call('get_customer', { id: customer.id });
    expect(c.unbilled[0]).toMatchObject({ amount: 245 });
  });
});

describe('time', () => {
  it('enters past time with breaks, retry-safe, and fixes it', async () => {
    const id = randomUUID();
    const entry = { id, job_id: job.id, start: '2026-12-03T07:00', end: '2026-12-03T15:00', breaks: [{ start: '2026-12-03T11:00', end: '2026-12-03T12:00' }] };
    const first = await a.call('record_time', { entries: [entry] });
    expect(first.total_hours).toBe(7);
    const again = await a.call('record_time', { entries: [entry] });
    expect(again.entries[0].breaks).toHaveLength(1);
    const fixed = await a.call('update_time', {
      id,
      end: '2026-12-03T15:30',
      remove_break_ids: [first.entries[0].breaks[0].id],
      add_breaks: [{ start: '2026-12-03T12:00', end: '2026-12-03T12:30' }],
    });
    expect(fixed).toMatchObject({ hours: 8, end: '2026-12-03T15:30:00-08:00', ended_by: 'agent' });
    const day = await a.call('get_time', { from: '2026-12-03' });
    expect(day.by_job).toEqual([{ job: { id: job.id, name: 'Bathroom' }, hours: 8 }]);
    expect((await a.refuse('end_break')).error).toBe('not_clocked_in');
  });

  it('an automatic clock-out is urgent; fixing the time resolves it', async () => {
    const { id: punch } = (await rest(o.token, 'punches', { company_id: o.companyId, job_id: job.id, start_at: '2026-12-04T16:00:00Z' }))[0];
    await rest(o.token, `punches?id=eq.${punch}`, { end_at: '2026-12-05T01:00:00Z', status: 'clocked-out', end_source: 'auto' }, 'PATCH');
    const open = await a.call('list_attention');
    const item = open.items.find((i: { kind: string }) => i.kind === 'confirm_clock_out');
    expect(item).toMatchObject({ priority: 'urgent', about: { table: 'punches', id: punch } });
    await a.call('update_time', { id: punch, end: '2026-12-04T16:30' });
    expect((await a.call('list_attention')).items.find((i: { id: string }) => i.id === item.id)).toBeUndefined();
  });
});

describe('calendar', () => {
  it('moves and cancels an appointment', async () => {
    const { appointments } = await a.call('book_appointments', { appointments: [{ customer_id: customer.id, date: '2026-12-20', half: 'afternoon', kind: 'walkthrough', tasks: ['Measure'] }] });
    const moved = await a.call('update_appointment', { id: appointments[0].id, date: '2026-12-21', time: '08:30' });
    expect(moved).toMatchObject({ date: '2026-12-21', time: '08:30', half: 'morning', tasks: [expect.objectContaining({ text: 'Measure' })] });
    await a.call('update_appointment', { id: appointments[0].id, cancelled: true });
    expect((await a.call('get_agenda', { from: '2026-12-21' })).appointments).toEqual([]);
    expect((await a.call('get_agenda', { from: '2026-12-21', include_cancelled: true })).appointments[0].status).toBe('cancelled');
  });
});

describe('money', () => {
  it('expenses: log, fix, list, settle on the spot', async () => {
    const { expenses } = await a.call('log_expenses', { expenses: [{ job_id: job.id, amount: 19.99, merchant: 'Hardware store', date: '2026-12-05T10:00' }] });
    const fixed = await a.call('update_expense', { id: expenses[0].id, amount: 21.5 });
    expect(fixed.amount).toBe(21.5);
    expect((await a.call('get_expenses', { from: '2026-12-05', to: '2026-12-05' })).total).toBe(21.5);
    expect((await a.call('settle_on_the_spot', { expense_ids: [expenses[0].id], paid: true })).billing).toBe('paid');
    expect((await a.call('get_expenses', { billing: 'paid' })).items[0].id).toBe(expenses[0].id);
    await a.call('settle_on_the_spot', { expense_ids: [expenses[0].id], paid: false });
  });

  it('a work report across jobs: draft, edit, issue, pay', async () => {
    const other = (await a.call('create_jobs', { jobs: [{ name: 'Fence', customer_id: customer.id, hourly_rate: 50 }] })).jobs[0];
    await a.call('record_time', { entries: [{ job_id: other.id, start: '2026-12-06T08:00', end: '2026-12-06T10:00' }] });
    const draft = await a.call('create_report_draft', { from: '2026-12-01', to: '2026-12-08', customer_id: customer.id });
    expect(draft.total_hours).toBeGreaterThan(2);
    const edited = await a.call('edit_draft', { kind: 'report', id: draft.id, add_lines: [{ description: 'Haul-away', amount: 40, job_id: other.id }], notes: 'Week of Dec 1' });
    expect(edited.total).toBe(draft.total + 40);
    const line = edited.lines.find((l: { description: string }) => l.description === 'Haul-away');
    const trimmed = await a.call('edit_draft', { kind: 'report', id: draft.id, remove_line_ids: [line.id] });
    expect(trimmed.total).toBe(draft.total);
    expect((await a.call('issue_document', { kind: 'report', id: draft.id })).status).toBe('issued');
    expect((await a.call('list_documents', { kind: 'report', status: 'issued' })).items[0].id).toBe(draft.id);
    expect((await a.call('get_money_summary')).owed.reports[0].id).toBe(draft.id);
    expect((await a.call('record_payment', { kind: 'report', id: draft.id, paid: true })).status).toBe('paid');
    expect((await a.call('get_money_summary')).paid_last_30_days).toBe(draft.total);
  });

  it('invoices list by customer; get_document has what delivery needs', async () => {
    const { expenses } = await a.call('log_expenses', { expenses: [{ job_id: job.id, amount: 10 }] });
    const draft = await a.call('create_invoice_draft', { job_id: job.id, expense_ids: [expenses[0].id], show_payment_methods: true });
    expect(draft.lines).toHaveLength(1);
    const listed = await a.call('list_documents', { kind: 'invoice', customer_id: customer.id });
    expect(listed.items.map((d: { id: string }) => d.id)).toContain(draft.id);
    const doc = await a.call('get_document', { kind: 'invoice', id: draft.id });
    expect(doc).toMatchObject({ customer: { name: 'Nguyen', phone: '555-0142', address: '9 Elm Rd' }, job: { name: 'Bathroom' }, total: 10 });
    expect((await a.refuse('create_invoice_draft', { job_id: job.id, expense_ids: [expenses[0].id] })).error).toBe('nothing_to_bill');
    expect((await a.call('delete_records', { kind: 'invoice_draft', ids: [draft.id] })).deleted).toBe(1);
  });

  it('the PDF link works from outside, and “sent to the customer” is the agent’s to record', async () => {
    const { expenses } = await a.call('log_expenses', { expenses: [{ job_id: job.id, amount: 12 }] });
    const draft = await a.call('create_invoice_draft', { job_id: job.id, expense_ids: [expenses[0].id] });
    expect((await a.refuse('mark_delivered', { kind: 'invoice', id: draft.id, delivered: true })).error).toBe('invalid');
    const pdf = await a.call('get_document_pdf', { kind: 'invoice', id: draft.id });
    expect(pdf.file_name).toMatch(/\.pdf$/);
    const file = await fetch(pdf.url);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');

    await a.call('issue_document', { kind: 'invoice', id: draft.id });
    expect((await a.call('get_document', { kind: 'invoice', id: draft.id })).sent_to_customer).toBeNull();
    const sent = await a.call('mark_delivered', { kind: 'invoice', id: draft.id, delivered: true });
    expect(sent.sent_to_customer).toMatch(/^2026-/);
    expect((await a.call('list_documents', { kind: 'invoice', status: 'issued' })).items.find((d: { id: string }) => d.id === draft.id).sent_to_customer).toBe(sent.sent_to_customer);
    expect((await a.call('mark_delivered', { kind: 'invoice', id: draft.id, delivered: false })).sent_to_customer).toBeNull();
    await a.call('void_document', { kind: 'invoice', id: draft.id });
    expect((await a.refuse('mark_delivered', { kind: 'invoice', id: draft.id, delivered: true })).error).toBe('invalid');
  });

  it('a job without any rate can’t bill time', async () => {
    const bare = (await a.call('create_jobs', { jobs: [{ name: 'No rate' }] })).jobs[0];
    await a.call('record_time', { entries: [{ job_id: bare.id, start: '2026-12-07T08:00', end: '2026-12-07T09:00' }] });
    expect((await a.refuse('create_invoice_draft', { job_id: bare.id })).error).toBe('no_rate');
  });
});

describe('history', () => {
  it('a money agent undoes its own deletion', async () => {
    const { customers } = await a.call('create_customers', { customers: [{ name: 'Brief' }] });
    await a.call('delete_records', { kind: 'customer', ids: [customers[0].id] });
    const [del] = (await a.call('list_changes', { record_id: customers[0].id })).items;
    expect(del.action).toBe('delete');
    await a.call('undo_change', { change_id: del.id });
    expect((await a.call('get_customer', { id: customers[0].id })).name).toBe('Brief');
    expect((await a.refuse('undo_change', { change_id: del.id })).error).toBe('already_undone');
  });

  it('refusals name the reason', async () => {
    expect((await a.refuse('delete_records', { kind: 'customer', ids: [customer.id] })).error).toBe('in_use');
    expect((await a.refuse('get_customer', { id: randomUUID() })).error).toBe('not_found');
    expect((await a.refuse('clock_in', { job_id: job.id, at: 'tomorrow morning' })).error).toBe('invalid');
  });
});
