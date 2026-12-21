// packages/client through the owner's own session, as the web desk uses it,
// checked against what the agent is told.
import { describe, expect, it } from 'vitest';
import {
  appearanceForm,
  appearanceValue,
  businessForm,
  businessPatch,
  loadLook,
  loadSettings,
  saveAppearance,
  saveBusiness,
  archiveOps,
  jobList,
  jobView,
  photoBlob,
  taskOps,
  addableWork,
  agentList,
  appointmentForm,
  appointmentOps,
  apply,
  cancelOps,
  changeRequests,
  changeSources,
  customerChoices,
  jobsOf,
  createInvoiceDraft,
  createPairing,
  customerList,
  customerView,
  deleteDraft,
  disconnectAgent,
  documentLink,
  documentPdf,
  documentView,
  editDraft,
  expensesIn,
  punchesIn,
  receiptBlob,
  listDocuments,
  removeOps,
  needsYou,
  setAgentLevel,
  setDelivered,
  stepDocument,
  unbilledByJob,
  undo,
  weekOf,
} from '../../packages/client/src/index.ts';
import { addMember, API, connect, deskCtx, owner, publishable, rest } from './helpers.ts';

async function jobAt(token: string, companyId: string, rate: number | null = 50): Promise<string> {
  return (await rest(token, 'jobs', { company_id: companyId, name: 'Kitchen', hourly_rate: rate }))[0].id;
}

describe('unbilled work', () => {
  it('counts every punch past the 1,000 rows the API returns at once', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const job_id = await jobAt(o.token, o.companyId);
    const first = Date.parse('2026-01-01T00:00:00Z');
    const punches = Array.from({ length: 1200 }, (_, i) => ({
      company_id: o.companyId,
      job_id,
      start_at: new Date(first + i * 2 * 3_600_000).toISOString(),
      end_at: new Date(first + (i * 2 + 1) * 3_600_000).toISOString(),
      status: 'clocked-out',
    }));
    for (let i = 0; i < punches.length; i += 400) await rest(o.token, 'punches', punches.slice(i, i + 400));

    const jobs = await unbilledByJob(await deskCtx(o));
    expect(jobs).toEqual([expect.objectContaining({ job_id, hours: 1200, amount: 60_000 })]);
    expect((await a.call('get_money_summary')).unbilled.total).toBe(60_000);
  });
});

describe('an invoice draft', () => {
  it('bills the job’s finished time and expenses', async () => {
    const o = await owner();
    const job_id = await jobAt(o.token, o.companyId);
    const [p] = await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T23:30:00Z', status: 'clocked-out' });
    await rest(o.token, 'expenses', { company_id: o.companyId, job_id, amount: 84, merchant: 'Lumber yard', spent_at: '2026-12-10T18:00:00Z' });

    const draft = await createInvoiceDraft(await deskCtx(o), { jobId: job_id });
    expect(draft.skippedOpen).toBe(0);
    const [doc] = await rest(o.token, `invoices?id=eq.${draft.id}&select=status,total,lines:invoice_lines(type,amount)`);
    expect(doc).toMatchObject({ status: 'draft', total: 459 });
    expect(doc.lines).toHaveLength(2);
    expect((await rest(o.token, `punches?id=eq.${p.id}`))[0].billing_status).toBe('billed');
  });
});

describe('change requests', () => {
  it('groups what one request did, and undoes it as one', async () => {
    const o = await owner();
    const a = await connect(o, 'paperwork', 'Night Desk');
    const job_id = await jobAt(o.token, o.companyId);
    const ctx = await deskCtx(o);
    await a.call('record_time', {
      entries: [
        { job_id, start: '2026-12-10T08:00', end: '2026-12-10T12:00', breaks: [{ start: '2026-12-10T10:00', end: '2026-12-10T10:15' }] },
        { job_id, start: '2026-12-11T08:00', end: '2026-12-11T12:00' },
      ],
    });

    const span = { from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000), agentsOnly: true };
    const [request, ...rest_] = await changeRequests(ctx, span);
    expect(rest_).toEqual([]);
    expect(request).toMatchObject({ by: 'Night Desk', undone: false });
    expect(request!.changes.map((c) => c.table).sort()).toEqual(['breaks', 'punches', 'punches']);
    expect(request!.changes.find((c) => c.table === 'breaks')!.fields.start_at).toEqual({ from: null, to: expect.any(String) });
    const everyone = await changeRequests(ctx, { ...span, agentsOnly: false });
    expect(everyone.find((r) => r.changes[0]!.recordId === job_id)).toMatchObject({ by: 'The app', changes: [{ table: 'jobs', label: 'Kitchen' }] });

    await undo(ctx, request!.undoId);
    expect((await changeRequests(ctx, span))[0]).toMatchObject({ request: request!.request, undone: true });
    expect(await rest(o.token, `punches?company_id=eq.${o.companyId}`)).toEqual([]);
  });

  it('narrows to one agent, to the owner’s own, or to an agent since disconnected', async () => {
    const o = await owner();
    const one = await connect(o, 'paperwork', 'Night Desk');
    const two = await connect(o, 'paperwork', 'Day Desk');
    const ctx = await deskCtx(o);
    const [customer] = await rest(o.token, 'customers', { company_id: o.companyId, name: 'Hendersen' });
    await one.call('update_customer', { id: customer.id, name: 'Henderson' });
    await two.call('update_customer', { id: customer.id, phone: '555-0100' });
    const span = { from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000), agentsOnly: false };

    const mine = await changeRequests(ctx, { ...span, by: one.connectionId });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ by: 'Night Desk', byId: one.connectionId });
    expect((await changeRequests(ctx, { ...span, by: two.connectionId })).map((r) => r.by)).toEqual(['Day Desk']);

    const app = await changeRequests(ctx, { ...span, by: 'app' });
    expect(app.length).toBeGreaterThan(0);
    expect(app.every((r) => r.by === 'The app' && r.byId === null)).toBe(true);

    await rest(o.token, `agent_connections?id=eq.${one.connectionId}`, { revoked_at: new Date().toISOString() }, 'PATCH');
    expect(await changeRequests(ctx, { ...span, by: one.connectionId })).toHaveLength(1);
    const sources = await changeSources(ctx);
    expect(sources).toEqual(expect.arrayContaining([{ id: one.connectionId, name: 'Night Desk' }, { id: two.connectionId, name: 'Day Desk' }, { id: 'app', name: 'The app' }]));
  });

  it('shows an edit as the fields that changed, from and to', async () => {
    const o = await owner();
    const a = await connect(o, 'paperwork');
    const [customer] = await rest(o.token, 'customers', { company_id: o.companyId, name: 'Hendersen' });
    await a.call('update_customer', { id: customer.id, name: 'Henderson' });
    const [request] = await changeRequests(await deskCtx(o), { from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000), agentsOnly: true });
    expect(request!.changes).toEqual([
      expect.objectContaining({ table: 'customers', action: 'update', recordId: customer.id, label: 'Henderson', fields: { name: { from: 'Hendersen', to: 'Henderson' } } }),
    ]);
  });
});

describe('billing a draft from the desk', () => {
  async function draftWith(o: Awaited<ReturnType<typeof owner>>) {
    const job_id = await jobAt(o.token, o.companyId);
    await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-11T02:30:00Z', status: 'clocked-out' });
    const ctx = await deskCtx(o, new Date('2026-12-20T12:00:00Z'));
    return { ctx, job_id, draft: await createInvoiceDraft(ctx, { jobId: job_id }) };
  }

  it('reads, edits, and flags what the review would stop on', async () => {
    const o = await owner();
    const { ctx, draft } = await draftWith(o);
    const view = await documentView(ctx, 'invoice', draft.id);
    // Ten and a half hours with no break.
    expect(view).toMatchObject({ state: 'draft', total: 525, deliveredAt: null, jobName: 'Kitchen' });
    expect(view.lines[0]!.flags).toEqual(['no_break']);

    await editDraft(ctx, 'invoice', draft.id, { addLines: [{ description: 'Trip charge', amount: 25 }], notes: 'Thanks', dueDate: '2026-12-30' });
    let next = await documentView(ctx, 'invoice', draft.id);
    expect(next).toMatchObject({ total: 550, notes: 'Thanks', dueDate: '2026-12-30' });
    const trip = next.lines.find((l) => l.type === 'custom')!;
    await editDraft(ctx, 'invoice', draft.id, { changeLines: [{ id: trip.id, description: 'Travel', amount: -50 }] });
    next = await documentView(ctx, 'invoice', draft.id);
    expect(next.lines.find((l) => l.id === trip.id)).toMatchObject({ description: 'Travel', amount: -50 });
    expect(next.total).toBe(475);

    // Work lines are priced by the work.
    await expect(editDraft(ctx, 'invoice', draft.id, { changeLines: [{ id: view.lines[0]!.id, amount: 1 }] })).rejects.toMatchObject({ code: 'invalid' });
    // A discount can't take the total below nothing.
    await expect(editDraft(ctx, 'invoice', draft.id, { changeLines: [{ id: trip.id, amount: -600 }] })).rejects.toMatchObject({ code: 'invalid' });

    // Taking the work off puts it back among what's ready to bill.
    await editDraft(ctx, 'invoice', draft.id, { changeLines: [{ id: trip.id, amount: 25 }] });
    await editDraft(ctx, 'invoice', draft.id, { removeLineIds: [view.lines[0]!.id] });
    expect((await addableWork(ctx, 'invoice', draft.id)).map((w) => w.hours)).toEqual([10.5]);
    await editDraft(ctx, 'invoice', draft.id, { addTimeIds: [view.lines[0]!.punchId!] });
    expect((await documentView(ctx, 'invoice', draft.id)).total).toBe(550);
  });

  it('issues, goes unsent, is marked sent, paid, and can’t be edited', async () => {
    const o = await owner();
    const { ctx, draft } = await draftWith(o);
    expect((await needsYou(ctx)).some((i) => i.kind === 'unsent')).toBe(false);
    await stepDocument(ctx, 'invoice', draft.id, 'issue');
    const issued = await documentView(ctx, 'invoice', draft.id);
    expect(issued).toMatchObject({ state: 'issued', number: expect.stringMatching(/\d/), deliveredAt: null });
    expect((await needsYou(ctx)).filter((i) => i.kind === 'unsent')).toEqual([expect.objectContaining({ id: draft.id, docKind: 'invoice', total: 525 })]);
    expect((await listDocuments(ctx, { state: 'issued' }))[0]).toMatchObject({ id: draft.id, unsent: true });

    await setDelivered(ctx, 'invoice', draft.id, true);
    expect((await needsYou(ctx)).some((i) => i.kind === 'unsent')).toBe(false);
    await stepDocument(ctx, 'invoice', draft.id, 'paid');
    expect(await documentView(ctx, 'invoice', draft.id)).toMatchObject({ state: 'paid' });
    await expect(editDraft(ctx, 'invoice', draft.id, { notes: 'x' })).rejects.toMatchObject({ code: 'document_locked' });
    await expect(deleteDraft(ctx, 'invoice', draft.id)).rejects.toMatchObject({ code: 'document_locked' });
    await stepDocument(ctx, 'invoice', draft.id, 'unpaid');
    await stepDocument(ctx, 'invoice', draft.id, 'void');
    expect(await documentView(ctx, 'invoice', draft.id)).toMatchObject({ state: 'void' });
  });

  it('a draft can be deleted, which frees its work', async () => {
    const o = await owner();
    const { ctx, draft, job_id } = await draftWith(o);
    await deleteDraft(ctx, 'invoice', draft.id);
    expect((await unbilledByJob(ctx))[0]).toMatchObject({ job_id, hours: 10.5 });
  });

  it('asks the function for the PDF and a link', async () => {
    const o = await owner();
    const { ctx, draft } = await draftWith(o);
    const pdf = await documentPdf(ctx, 'invoice', draft.id);
    expect(pdf.blob.type).toBe('application/pdf');
    expect(pdf.fileName).toMatch(/\.pdf$/);
    expect(await documentLink(ctx, 'invoice', draft.id)).toMatchObject({ file_name: pdf.fileName, path: expect.stringContaining('/storage/v1/object/sign/') });
  });
});

describe('the calendar', () => {
  async function customer(o: Awaited<ReturnType<typeof owner>>, name = 'Henderson') {
    return (await rest(o.token, 'customers', { company_id: o.companyId, name }))[0].id as string;
  }

  it('shows a booking made by the desk to the agent, and a cancelled one only when asked', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const ctx = await deskCtx(o);
    const customerId = await customer(o);
    const mk = (time: string) => ({ ...appointmentForm(null, '2026-12-21'), customerId, time, tasks: ['Measure'] });
    const keep = appointmentOps(null, mk('08:30'));
    const drop = appointmentOps(null, mk('13:00'));
    await apply(ctx, keep);
    await apply(ctx, drop);

    const agenda = await a.call('get_agenda', { from: '2026-12-21' });
    // The agent's list orders by the half's spelling, so afternoon comes first; the set is what matters.
    expect(agenda.appointments.map((x: { time: string; booked_by: string }) => [x.time, x.booked_by]).sort()).toEqual([['08:30', 'app'], ['13:00', 'app']]);

    const week = await weekOf(ctx, '2026-12-20');
    expect(week.days[0]).toBe('2026-12-14');
    expect(week.appointments).toEqual([]);
    const [mon] = (await weekOf(ctx, '2026-12-21')).appointments;
    expect(mon).toMatchObject({ time: '08:30', half: 'morning', source: 'app', customer: { name: 'Henderson' }, tasks: ['Measure'] });

    const gone = (await weekOf(ctx, '2026-12-21')).appointments.find((x) => x.time === '13:00')!;
    await apply(ctx, cancelOps(gone));
    expect((await weekOf(ctx, '2026-12-21')).appointments.map((x) => x.time)).toEqual(['08:30']);
    const all = await weekOf(ctx, '2026-12-21', { cancelled: true });
    expect(all.appointments.map((x) => [x.time, x.status])).toEqual([['08:30', 'booked'], ['13:00', 'cancelled']]);
    expect((await a.call('get_agenda', { from: '2026-12-21' })).appointments.map((x: { time: string }) => x.time)).toEqual(['08:30']);
  });

  it('returns a booking made on the web page with its source', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const customer_id = await customer(o);
    await rest(o.token, 'appointments', { company_id: o.companyId, customer_id, date: '2026-12-22', half: 'afternoon', source: 'web' });
    expect((await weekOf(ctx, '2026-12-22')).appointments).toEqual([expect.objectContaining({ source: 'web', half: 'afternoon', time: null })]);
  });

  it('lists only the customer’s active jobs', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const mine = await customer(o);
    const other = await customer(o, 'Ruiz');
    await rest(o.token, 'jobs', [
      { company_id: o.companyId, customer_id: mine, name: 'Kitchen', status: 'active' },
      { company_id: o.companyId, customer_id: mine, name: 'Old deck', status: 'archived' },
      { company_id: o.companyId, customer_id: other, name: 'Fence', status: 'active' },
    ]);
    expect((await jobsOf(ctx, mine)).map((j) => j.name)).toEqual(['Kitchen']);
  });

  it('finds customers whose search text has filter characters in it', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    await customer(o, 'Smith, John (Oak St)');
    await customer(o, 'Ruiz');
    expect((await customerChoices(ctx, '(smith,%_*')).map((c) => c.name)).toEqual(['Smith, John (Oak St)']);
    expect((await customerChoices(ctx, '')).map((c) => c.name)).toEqual(['Ruiz', 'Smith, John (Oak St)']);
  });
});

describe('customers', () => {
  const customerRow = async (o: Awaited<ReturnType<typeof owner>>, name: string) => (await rest(o.token, 'customers', { company_id: o.companyId, name }))[0].id as string;

  it('shows what they owe and have unbilled exactly as get_customer does', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const ctx = await deskCtx(o);
    const id = await customerRow(o, 'Henderson');
    await customerRow(o, 'Nobody');
    const [done, fresh] = (await rest(o.token, 'jobs', [
      { company_id: o.companyId, customer_id: id, name: 'Kitchen', hourly_rate: 50 },
      { company_id: o.companyId, customer_id: id, name: 'Deck', hourly_rate: 50 },
    ])) as { id: string }[];
    await rest(o.token, 'punches', { company_id: o.companyId, job_id: done!.id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T23:30:00Z', status: 'clocked-out' });
    const draft = await createInvoiceDraft(ctx, { jobId: done!.id });
    await stepDocument(ctx, 'invoice', draft.id, 'issue');
    await rest(o.token, 'punches', { company_id: o.companyId, job_id: fresh!.id, start_at: '2026-12-11T16:00:00Z', end_at: '2026-12-11T18:00:00Z', status: 'clocked-out' });
    await rest(o.token, 'expenses', { company_id: o.companyId, job_id: fresh!.id, amount: 20.25, merchant: 'Screws', spent_at: '2026-12-11T17:00:00Z' });

    const theirs = await a.call('get_customer', { id });
    const mine = await customerView(ctx, id);
    expect(theirs.owed).toBe(375);
    expect(mine.owed).toBe(theirs.owed);
    expect(mine.unbilled).toBe(120.25);
    expect(mine.unbilled).toBe(theirs.unbilled.reduce((s: number, u: { amount: number }) => s + u.amount, 0));
    expect(mine.unpaid).toEqual([expect.objectContaining({ id: draft.id, total: 375 })]);
    expect(mine.jobs.map((j) => j.name).sort()).toEqual(['Deck', 'Kitchen']);

    const listed = (await customerList(ctx, {})).rows;
    expect(listed.map((r) => [r.name, r.owed, r.unbilled])).toEqual([
      ['Henderson', 375, 120.25],
      ['Nobody', 0, 0],
    ]);
  });

  it('finds a name with punctuation in it, and pages 50 at a time', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    await customerRow(o, 'Smith, (Jr) 100%');
    await customerRow(o, 'Smith Sr');
    expect((await customerList(ctx, { text: 'Smith, (Jr)' })).rows.map((r) => r.name)).toEqual(['Smith, (Jr) 100%']);
    expect((await customerList(ctx, { text: '100%' })).rows.map((r) => r.name)).toEqual(['Smith, (Jr) 100%']);
    expect((await customerList(ctx, { text: ',()%_*' })).rows).toHaveLength(2);

    await rest(o.token, 'customers', Array.from({ length: 52 }, (_, i) => ({ company_id: o.companyId, name: `Bulk ${String(i).padStart(2, '0')}` })));
    const first = await customerList(ctx, {});
    expect(first.rows).toHaveLength(50);
    expect(first.more).toBe(true);
    const second = await customerList(ctx, { page: 1 });
    expect(second.rows).toHaveLength(4);
    expect(second.more).toBe(false);
    expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(54);
  });

  it('refuses to remove a customer with a job, and removes a new one', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const used = await customerRow(o, 'Has a job');
    await rest(o.token, 'jobs', { company_id: o.companyId, customer_id: used, name: 'Kitchen' });
    await expect(apply(ctx, removeOps('customers', used))).rejects.toMatchObject({ code: 'in_use' });
    expect((await customerView(ctx, used)).name).toBe('Has a job');

    const fresh = await customerRow(o, 'Brand new');
    await apply(ctx, removeOps('customers', fresh));
    await expect(customerView(ctx, fresh)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('jobs', () => {
  it('shows each task’s hours and the total exactly as get_job does', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const [demo, paint] = (await rest(o.token, 'job_tasks', [
      { company_id: o.companyId, job_id, text: 'Demo', position: 0 },
      { company_id: o.companyId, job_id, text: 'Paint', position: 1 },
    ])) as { id: string }[];
    const [p] = await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T20:30:00Z', status: 'clocked-out' });
    await rest(o.token, 'work_marks', [
      { company_id: o.companyId, punch_id: p.id, job_id, at: '2026-12-10T16:00:00Z', task_id: demo!.id },
      { company_id: o.companyId, punch_id: p.id, job_id, at: '2026-12-10T18:00:00Z', task_id: paint!.id },
    ]);
    await rest(o.token, 'expenses', { company_id: o.companyId, job_id, amount: 12.5, merchant: 'Hardware', spent_at: '2026-12-10T17:00:00Z' });

    const theirs = await a.call('get_job', { id: job_id });
    const mine = await jobView(ctx, job_id);
    expect(theirs.tasks.map((t: { text: string; hours: number }) => [t.text, t.hours])).toEqual([['Demo', 2], ['Paint', 2.5]]);
    expect(mine.tasks.map((t) => [t.text, t.hours])).toEqual(theirs.tasks.map((t: { text: string; hours: number }) => [t.text, t.hours]));
    expect(mine.totalHours).toBe(theirs.total_hours);
    expect(mine.totalHours).toBe(4.5);
    expect(mine.punches).toHaveLength(1);
    expect(mine.expenses).toEqual([expect.objectContaining({ merchant: 'Hardware', amount: 12.5 })]);
    expect(mine.unbilled).toBe(theirs.unbilled.amount);
  });

  it('lists active and archived apart, finds punctuation in names, and pages', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    await rest(o.token, 'jobs', [
      { company_id: o.companyId, name: 'Smith, (Jr) 100%', address: '1 Main' },
      { company_id: o.companyId, name: 'Smith Sr', address: '2 Main' },
    ]);
    await rest(o.token, 'jobs', { company_id: o.companyId, name: 'Old deck', status: 'archived', archived_at: '2026-12-01T00:00:00Z' });
    expect((await jobList(ctx, { status: 'active' })).rows.map((r) => r.name).sort()).toEqual(['Smith Sr', 'Smith, (Jr) 100%']);
    expect((await jobList(ctx, { status: 'archived' })).rows.map((r) => r.name)).toEqual(['Old deck']);
    expect((await jobList(ctx, { text: 'Smith, (Jr)' })).rows.map((r) => r.name)).toEqual(['Smith, (Jr) 100%']);
    expect((await jobList(ctx, { text: '100%' })).rows.map((r) => r.name)).toEqual(['Smith, (Jr) 100%']);
    expect((await jobList(ctx, { text: '2 Main' })).rows.map((r) => r.name)).toEqual(['Smith Sr']);
    expect((await jobList(ctx, { text: ',()%_*' })).rows).toHaveLength(3);
  });

  it('refuses to delete a job whose time is on an issued invoice, and archives it', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T20:00:00Z', status: 'clocked-out' });
    const draft = await createInvoiceDraft(ctx, { jobId: job_id });
    await stepDocument(ctx, 'invoice', draft.id, 'issue');

    const job = await jobView(ctx, job_id);
    expect(job.documents).toEqual([expect.objectContaining({ id: draft.id, kind: 'invoice' })]);
    await expect(apply(ctx, removeOps('jobs', job))).rejects.toMatchObject({ code: expect.stringMatching(/^(in_use|billing_locked)$/) });
    expect((await jobView(ctx, job_id)).status).toBe('active');

    await apply(ctx, archiveOps(job, true, ctx.now));
    const archived = await jobView(ctx, job_id);
    expect(archived.status).toBe('archived');
    expect((await rest(o.token, `jobs?id=eq.${job_id}`))[0].archived_at).not.toBeNull();
    await apply(ctx, archiveOps(archived, false));
    expect((await rest(o.token, `jobs?id=eq.${job_id}`))[0]).toMatchObject({ status: 'active', archived_at: null });
  });

  it('saves a task list in one call, keeping unchanged tasks’ ids', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    await rest(o.token, 'job_tasks', ['A', 'B', 'C'].map((text, position) => ({ company_id: o.companyId, job_id, text, position })));
    const before = await jobView(ctx, job_id);
    const [a, , c] = before.tasks;
    await apply(ctx, taskOps(before, [{ ...c!, done: true }, a!, { text: 'D', done: false, categoryId: null }]));
    const after = await jobView(ctx, job_id);
    expect(after.tasks.map((t) => [t.text, t.done])).toEqual([['C', true], ['A', false], ['D', false]]);
    expect(after.tasks.slice(0, 2).map((t) => t.id)).toEqual([c!.id, a!.id]);
  });

  it('downloads a job photo’s bytes', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 250]);
    const path = `${o.companyId}/jobs/${job_id}/one.png`;
    const res = await fetch(`${API}/storage/v1/object/company-files/${path}`, {
      method: 'POST',
      headers: { apikey: publishable, Authorization: `Bearer ${o.token}`, 'Content-Type': 'image/png' },
      body: bytes,
    });
    expect(res.ok).toBe(true);
    await rest(o.token, 'attachments', { company_id: o.companyId, kind: 'job_photo', job_id, storage_path: path, content_type: 'image/png' });

    const [photo] = (await jobView(ctx, job_id)).photos;
    expect(photo!.path).toBe(path);
    const blob = await photoBlob(ctx, photo!.path);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes]);
    await expect(photoBlob(ctx, `${o.companyId}/jobs/${job_id}/missing.png`)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('time and expenses', () => {
  // The company is in Los Angeles: Dec 10 starts at 08:00Z and ends at 08:00Z on Dec 11.
  it('counts a company day from its own midnight, and sums hours as get_time does', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const at = (start_at: string, end_at: string) => ({ company_id: o.companyId, job_id, start_at, end_at, status: 'clocked-out' });
    await rest(o.token, 'punches', [
      at('2026-12-10T07:30:00Z', '2026-12-10T07:50:00Z'), // 23:30 on Dec 9 local: before
      at('2026-12-10T08:30:00Z', '2026-12-10T10:30:00Z'), // 00:30 on Dec 10 local: first in
      at('2026-12-11T07:30:00Z', '2026-12-11T07:50:00Z'), // 23:30 on Dec 10 local: last in
      at('2026-12-11T08:30:00Z', '2026-12-11T09:30:00Z'), // 00:30 on Dec 11 local: after
    ]);
    const mine = await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10' });
    const theirs = await a.call('get_time', { from: '2026-12-10', to: '2026-12-10' });
    expect(mine.punches.map((p) => p.startAt)).toEqual(['2026-12-10T08:30:00+00:00', '2026-12-11T07:30:00+00:00'].map((t) => expect.stringMatching(new RegExp(`^${t.slice(0, 16)}`))));
    expect(mine.hours).toBe(theirs.total_hours);
    expect(mine.hours).toBe(2.33);
  });

  it('returns every punch in range, past the 1,000 a page holds', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const rows = Array.from({ length: 1200 }, (_, i) => ({
      company_id: o.companyId,
      job_id,
      start_at: new Date(Date.UTC(2026, 11, 10, 16, 0) + i * 40_000).toISOString(),
      end_at: new Date(Date.UTC(2026, 11, 10, 16, 0) + i * 40_000 + 20_000).toISOString(),
      status: 'clocked-out',
    }));
    for (let i = 0; i < rows.length; i += 400) await rest(o.token, 'punches', rows.slice(i, i + 400));
    const { punches } = await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10' });
    expect(punches).toHaveLength(1200);
    expect(new Set(punches.map((p) => p.id)).size).toBe(1200);
    expect(punches.map((p) => p.startAt)).toEqual([...punches.map((p) => p.startAt)].sort());
  });

  it('filters by job and billing, and flags odd punches', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const other = await jobAt(o.token, o.companyId);
    await rest(o.token, 'punches', [
      { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T20:00:00Z', status: 'clocked-out' },
      { company_id: o.companyId, job_id: other, start_at: '2026-12-10T19:00:00Z', end_at: '2026-12-10T21:00:00Z', status: 'clocked-out' },
    ]);
    const both = await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10' });
    expect(both.punches.map((p) => p.flags)).toEqual([['overlap'], ['overlap']]);
    expect((await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10', jobId: other })).punches).toHaveLength(1);

    const draft = await createInvoiceDraft(ctx, { jobId: job_id });
    await stepDocument(ctx, 'invoice', draft.id, 'issue');
    const open = await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10', billing: 'unbilled' });
    expect(open.punches.map((p) => p.jobId)).toEqual([other]);
    expect((await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10', billing: 'billed' })).punches.map((p) => p.jobId)).toEqual([job_id]);
  });

  it('names the worker only when the company has more than one member', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-10T20:00:00Z', status: 'clocked-out' });
    expect((await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10' })).punches[0]!.worker).toBeNull();
    await addMember(o, 'Pat');
    expect((await punchesIn(ctx, { from: '2026-12-10', to: '2026-12-10' })).punches[0]!.worker).toEqual(expect.any(String));
  });

  it('totals expenses as get_expenses does, and downloads a receipt', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    const ctx = await deskCtx(o);
    const job_id = await jobAt(o.token, o.companyId);
    const path = `${o.companyId}/receipts/r1.png`;
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const res = await fetch(`${API}/storage/v1/object/company-files/${path}`, {
      method: 'POST',
      headers: { apikey: publishable, Authorization: `Bearer ${o.token}`, 'Content-Type': 'image/png' },
      body: bytes,
    });
    expect(res.ok).toBe(true);
    await rest(o.token, 'expenses', { company_id: o.companyId, job_id, amount: 12.5, merchant: 'Hardware', spent_at: '2026-12-10T08:30:00Z', receipt_path: path }); // 00:30 local
    await rest(o.token, 'expenses', [
      { company_id: o.companyId, job_id, amount: 7.25, merchant: 'Paint', spent_at: '2026-12-11T07:30:00Z' }, // 23:30 local
      { company_id: o.companyId, job_id, amount: 99, merchant: 'Next day', spent_at: '2026-12-11T08:30:00Z' },
      { company_id: o.companyId, job_id, amount: 50, merchant: 'Day before', spent_at: '2026-12-10T07:30:00Z' },
    ]);
    const mine = await expensesIn(ctx, { from: '2026-12-10', to: '2026-12-10' });
    const theirs = await a.call('get_expenses', { from: '2026-12-10', to: '2026-12-10' });
    expect(mine.expenses.map((e) => e.merchant)).toEqual(['Hardware', 'Paint']);
    expect(mine.total).toBe(theirs.total);
    expect(mine.total).toBe(19.75);

    const receipt = mine.expenses[0]!.receiptPath!;
    expect([...new Uint8Array(await (await receiptBlob(ctx, receipt)).arrayBuffer())]).toEqual([...bytes]);
    await expect(receiptBlob(ctx, `${o.companyId}/receipts/missing.png`)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('connected agents', () => {
  it('lists a connected agent with its level, newest first', async () => {
    const o = await owner();
    const first = await connect(o, 'look', 'First Desk');
    const second = await connect(o, 'paperwork', 'Second Desk');
    const list = await agentList(await deskCtx(o));
    expect(list.map((a) => [a.id, a.name, a.level])).toEqual([
      [second.connectionId, 'Second Desk', 'paperwork'],
      [first.connectionId, 'First Desk', 'look'],
    ]);
    expect(list[0]).toMatchObject({ clientId: second.clientId, lastSeenAt: null });
    expect(Date.parse(list[0]!.connectedAt)).not.toBeNaN();
  });

  it('a lowered level refuses the agent’s next write', async () => {
    const o = await owner();
    const a = await connect(o, 'paperwork');
    const ctx = await deskCtx(o);
    await a.call('create_customers', { customers: [{ name: 'Before' }] });
    await setAgentLevel(ctx, a.connectionId, 'look');
    const write = () => rest(a.token, 'rpc/apply_changes', { p_company: o.companyId, p_ops: [{ op: 'insert', table: 'customers', rows: [{ name: 'After' }] }] });
    await expect(write()).rejects.toThrow(/row-level security|permission_level/); // what fromPg reports as permission_level
    expect((await agentList(ctx))[0]!.level).toBe('look');
  });

  it('disconnecting stops the agent and removes it from the list', async () => {
    const o = await owner();
    const a = await connect(o, 'money');
    const ctx = await deskCtx(o);
    await a.call('get_business');
    await disconnectAgent(ctx, (await agentList(ctx))[0]!);
    expect((await a.raw({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(403);
    expect(await agentList(ctx)).toEqual([]);
    const grants = await fetch(`${API}/auth/v1/user/oauth/grants`, { headers: { apikey: publishable, Authorization: `Bearer ${o.token}` } });
    expect(JSON.stringify(await grants.json())).not.toContain(a.clientId);
  });

  it('keeps an agent’s grant while it still works for another business', async () => {
    const o = await owner('First');
    const a = await connect(o, 'money');
    const secondId = await rest(o.token, 'rpc/create_company', { p_name: 'Second', p_currency: 'USD', p_time_zone: 'America/Los_Angeles' });
    await rest(o.token, 'rpc/connect_agent', { p_company: secondId, p_client_id: a.clientId, p_client_name: 'Test Agent', p_level: 'money' });
    const ctx = await deskCtx(o);
    await disconnectAgent(ctx, (await agentList(ctx))[0]!);
    expect(await agentList(ctx)).toEqual([]);
    // Its sign-in lives on for the second business.
    expect((await a.call('get_business')).name).toBe('Second');
    const grants = await fetch(`${API}/auth/v1/user/oauth/grants`, { headers: { apikey: publishable, Authorization: `Bearer ${o.token}` } });
    expect(JSON.stringify(await grants.json())).toContain(a.clientId);
  });
});

describe('settings', () => {
  const put = (token: string, companyId: string, values: Record<string, unknown>) => rest(token, 'rpc/put_settings', { p_company: companyId, p_values: values });

  it('a saved business shows up in get_business', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const a = await connect(o, 'look');
    const { business } = await loadSettings(ctx);
    const form = { ...businessForm(business), taxLabel: 'Sales tax', taxRate: '8.25', termsDays: '15', paymentMethods: ['Check', 'Zelle'], defaultRate: '72.50', phone: '555-0100' };
    const patch = businessPatch(business, form, ctx.company);
    expect(patch).toEqual({ tax_label: 'Sales tax', tax_rate: 8.25, payment_terms_days: 15, payment_methods: ['Check', 'Zelle'], default_hourly_rate: 72.5, phone: '555-0100' });
    await saveBusiness(ctx, patch);
    expect(await a.call('get_business')).toMatchObject({ tax: { label: 'Sales tax', rate_percent: 8.25 }, payment_terms_days: 15, payment_methods: ['Check', 'Zelle'], default_hourly_rate: 72.5, phone: '555-0100' });
    // What was saved reads back as an unchanged form.
    const again = (await loadSettings(ctx)).business;
    expect(businessPatch(again, businessForm(again), ctx.company)).toEqual({});
  });

  it('an empty patch writes nothing', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    const before = (await loadSettings(ctx)).business.updated_at;
    await saveBusiness(ctx, {});
    expect((await loadSettings(ctx)).business.updated_at).toBe(before);
  });

  it('the database refuses a value the form let through, and says why', async () => {
    const o = await owner();
    const ctx = await deskCtx(o);
    await expect(saveBusiness(ctx, { tax_rate: 150 })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('tax_rate') });
  });

  it('a saved look is what the next document prints with', async () => {
    const o = await owner();
    const job_id = await jobAt(o.token, o.companyId);
    await rest(o.token, 'punches', { company_id: o.companyId, job_id, start_at: '2026-12-10T16:00:00Z', end_at: '2026-12-11T02:30:00Z', status: 'clocked-out' });
    const ctx = await deskCtx(o, new Date('2026-12-20T12:00:00Z'));
    const draft = await createInvoiceDraft(ctx, { jobId: job_id });
    expect((await loadLook(ctx, 'invoice', { job_id }, [])).accent).toBe('#26211c');

    const { values } = await loadSettings(ctx);
    await saveAppearance(ctx, appearanceValue(values, { ...appearanceForm(values), accentColor: '#AA3300', documentTitle: 'Estimate', fontFamily: 'serif' }));
    const look = await loadLook(ctx, 'invoice', { job_id }, []);
    expect(look).toMatchObject({ accent: '#aa3300', title: 'Estimate', font: 'serif' });
    const pdf = await documentPdf(ctx, 'invoice', draft.id);
    expect(pdf.blob.type).toBe('application/pdf');
    expect(appearanceForm((await loadSettings(ctx)).values)).toMatchObject({ accentColor: '#aa3300', documentTitle: 'Estimate' });
  });

  it('keeps what the phone wrote: other branding keys, company extras and employee settings', async () => {
    const o = await owner();
    await put(o.token, o.companyId, { branding: { accentColor: '#112233', phoneOnly: { keep: [1, 2] } }, company: { city: 'Portland', invoiceFields: ['address'] }, [`employee/${o.userId}`]: { firstName: 'Sam' }, other: 7 });
    const ctx = await deskCtx(o);
    const before = (await loadSettings(ctx)).values;
    await saveAppearance(ctx, appearanceValue(before, { ...appearanceForm(before), accentColor: '#445566' }));
    await saveBusiness(ctx, businessPatch((await loadSettings(ctx)).business, { ...businessForm((await loadSettings(ctx)).business), phone: '555-0111' }, ctx.company));
    const after = (await loadSettings(ctx)).values;
    expect(after.branding).toMatchObject({ accentColor: '#445566', phoneOnly: { keep: [1, 2] } });
    expect({ ...after, branding: null }).toEqual({ ...before, branding: null });
  });

  it('an agent at paperwork can’t write settings or company details', async () => {
    const o = await owner();
    const a = await connect(o, 'paperwork');
    await expect(put(a.token, o.companyId, { branding: { accentColor: '#000000' } })).rejects.toThrow(/row-level security|permission_level/);
    const ctx = await deskCtx(o);
    expect((await loadSettings(ctx)).values.branding).toBeUndefined();
    // The same refusal reaches the desk if it ever lets one through: no row changes.
    const asAgent = { ...ctx, db: (await deskCtx({ ...o, token: a.token })).db };
    await expect(saveBusiness(asAgent, { phone: '555-0000' })).rejects.toMatchObject({ code: 'permission_level' });
    expect((await loadSettings(ctx)).business.phone).toBeNull();
  });
});

describe('pairing a phone from the desk', () => {
  const pair = (token: string) => fetch(`${API}/functions/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });

  it('mints a token the pair function redeems once, into an owner session', async () => {
    const o = await owner();
    const { token, expiresAt } = await createPairing(await deskCtx(o), 30);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect(expiresAt.getTime()).toBeLessThan(Date.now() + 31 * 60_000);
    const res = await pair(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user_id: o.userId, company_id: o.companyId });
    const again = await pair(token);
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'pairing_invalid' });
  });

  it('lasts an hour unless told otherwise', async () => {
    const { expiresAt } = await createPairing(await deskCtx(await owner()));
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 55 * 60_000);
  });

  it('is refused to an agent', async () => {
    const o = await owner();
    const a = await connect(o, 'money');
    const asAgent = { ...(await deskCtx(o)), db: (await deskCtx({ ...o, token: a.token })).db };
    await expect(createPairing(asAgent)).rejects.toMatchObject({ code: 'not_allowed', message: expect.stringMatching(/An agent never can/) });
  });
});
