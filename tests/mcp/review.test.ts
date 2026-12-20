// The review page's four blocks, read as the owner.
import { describe, expect, it } from 'vitest';
import {
  confirmPunch,
  createInvoiceDraft,
  dayWork,
  finishAttention,
  jobChoices,
  needsYou,
  readyToBill,
  setJobRate,
  type Ctx,
  type NeedsItem,
} from '../../packages/client/src/index.ts';
import { addMember, connect, deskCtx, owner, rest, service, type Owner } from './helpers.ts';

const NOW = new Date('2026-12-20T04:00:00Z'); // Dec 19, 8 PM in Los Angeles
type PunchItem = Extract<NeedsItem, { kind: 'punch' }>;

interface Desk {
  o: Owner;
  ctx: Ctx;
  job(name?: string, fields?: Record<string, unknown>): Promise<string>;
  punch(job_id: string, start_at: string, end_at: string | null, fields?: Record<string, unknown>): Promise<string>;
  expense(job_id: string, amount: number, spent_at: string): Promise<string>;
}

async function desk(): Promise<Desk> {
  const o = await owner();
  const add = async (table: string, row: object) => (await rest(o.token, table, { company_id: o.companyId, ...row }))[0].id;
  return {
    o,
    ctx: await deskCtx(o, NOW),
    job: (name = 'Kitchen', fields = { hourly_rate: 50 }) => add('jobs', { name, ...fields }),
    punch: (job_id, start_at, end_at, fields = {}) => add('punches', { job_id, start_at, end_at, status: end_at ? 'clocked-out' : 'clocked-in', ...fields }),
    expense: (job_id, amount, spent_at) => add('expenses', { job_id, amount, spent_at, merchant: 'Lumber yard' }),
  };
}

describe('needs you: punches', () => {
  it('an automatic clock-out that also looks wrong is one item, and Right settles all of it', async () => {
    const d = await desk();
    const p = await d.punch(await d.job(), '2026-12-19T15:00:00Z', null);
    await rest(d.o.token, `punches?id=eq.${p}`, { end_at: '2026-12-20T02:30:00Z', status: 'clocked-out', end_source: 'auto' }, 'PATCH');

    const items = await needsYou(d.ctx);
    expect(items).toEqual([expect.objectContaining({ kind: 'punch', reasons: ['auto_clock_out', 'no_break'], canConfirm: true })]);
    const item = items[0] as PunchItem;
    expect(item.punch).toMatchObject({ id: p, jobName: 'Kitchen', hours: 11.5, worker: null, billing: 'unbilled' });

    await confirmPunch(d.ctx, item);
    expect(await needsYou(d.ctx)).toEqual([]);
    expect((await rest(d.o.token, `attention_items?id=eq.${item.attentionId}`))[0].resolved_at).not.toBeNull();
    expect((await rest(d.o.token, `punches?id=eq.${p}`))[0].time_ok_at).not.toBeNull();
  });

  it('an unbilled expense with no job needs one, or it would never be billed', async () => {
    const d = await desk();
    const e = await d.expense(await d.job('No job', { system: true }), 84, '2026-11-02T18:00:00Z');
    await d.expense(await d.job(), 20, '2026-11-02T18:00:00Z');
    expect(await needsYou(d.ctx)).toEqual([{ kind: 'expense', expense: expect.objectContaining({ id: e, amount: 84, merchant: 'Lumber yard', billing: 'unbilled' }) }]);
  });

  it('a punch with no job, or still running since yesterday, can’t just be confirmed', async () => {
    const d = await desk();
    await d.punch(await d.job('No job', { system: true }), '2026-12-19T16:00:00Z', '2026-12-19T18:00:00Z');
    await d.punch(await d.job(), '2026-12-18T16:00:00Z', null);
    expect(await needsYou(d.ctx)).toEqual([
      expect.objectContaining({ reasons: ['running', 'overlap'], canConfirm: false }),
      expect.objectContaining({ reasons: ['no_job', 'overlap'], canConfirm: false, punch: expect.objectContaining({ noJob: true }) }),
    ]);
  });

  it('reaches back as far as unbilled work does, and skips what is already billed', async () => {
    const d = await desk();
    const job = await d.job();
    const old = await d.punch(job, '2026-11-28T14:00:00Z', '2026-11-29T01:00:00Z');
    const billed = await d.punch(job, '2026-11-27T14:00:00Z', '2026-11-28T01:00:00Z');
    await createInvoiceDraft(d.ctx, { jobId: job, timeIds: [billed] });
    const over = await d.punch(job, '2026-11-27T22:00:00Z', '2026-11-28T02:00:00Z');
    const items = (await needsYou(d.ctx)) as PunchItem[];
    expect(items.map((i) => [i.punch.id, i.reasons])).toEqual([
      [over, ['overlap']],
      [old, ['no_break']],
    ]);
  });

  it('an automatic clock-out already on an invoice is a notice to close, not a punch to fix', async () => {
    const d = await desk();
    const job = await d.job();
    const p = await d.punch(job, '2026-12-19T15:00:00Z', '2026-12-19T20:00:00Z', { end_source: 'auto' });
    await createInvoiceDraft(d.ctx, { jobId: job, timeIds: [p] });
    const items = await needsYou(d.ctx);
    expect(items).toEqual([expect.objectContaining({ kind: 'attention', urgent: true })]);
    await finishAttention(d.ctx, (items[0] as { id: string }).id);
    expect(await needsYou(d.ctx)).toEqual([]);
  });
});

describe('needs you: the rest', () => {
  it('time on a job with no rate asks for one, and setting it makes the job billable', async () => {
    const d = await desk();
    const job = await d.job('Fence', {});
    await d.punch(job, '2026-12-19T16:00:00Z', '2026-12-19T20:00:00Z');
    expect(await needsYou(d.ctx)).toEqual([{ kind: 'rate', jobId: job, jobName: 'Fence', hours: 4 }]);
    await setJobRate(d.ctx, job, 50);
    expect(await needsYou(d.ctx)).toEqual([]);
    expect((await readyToBill(d.ctx)).jobs).toEqual([expect.objectContaining({ job_id: job, hours: 4, amount: 200 })]);
  });

  it('a web booking waits until it is done; an expired item is gone', async () => {
    const d = await desk();
    const [customer] = await rest(d.o.token, 'customers', { company_id: d.o.companyId, name: 'Ortiz' });
    const book = (date: string) => rest(d.o.token, 'appointments', { company_id: d.o.companyId, customer_id: customer.id, date, half: 'morning', source: 'web' });
    await book('2026-12-22');
    const [item] = await needsYou(d.ctx);
    expect(item).toMatchObject({ kind: 'attention', title: expect.stringContaining('New booking: Ortiz'), urgent: true });
    await finishAttention(d.ctx, (item as { id: string }).id);
    expect(await needsYou(d.ctx)).toEqual([]);

    await book('2026-12-23');
    await service(`attention_items?company_id=eq.${d.o.companyId}&resolved_at=is.null`, { expires_at: '2026-12-20T03:59:00Z' }, 'PATCH');
    expect(await needsYou(d.ctx)).toEqual([]);
  });

  it('puts automatic clock-outs first, then urgent items, odd punches, notices and rates', async () => {
    const d = await desk();
    const job = await d.job();
    await d.punch(await d.job('Fence', {}), '2026-12-11T16:00:00Z', '2026-12-11T17:00:00Z');
    await d.punch(job, '2026-12-10T14:00:00Z', '2026-12-11T01:00:00Z');
    await d.punch(job, '2026-12-19T16:00:00Z', '2026-12-19T20:00:00Z', { end_source: 'auto' });
    await service('attention_items', { company_id: d.o.companyId, kind: 'other', title: 'Later', priority: 'normal' });
    await service('attention_items', { company_id: d.o.companyId, kind: 'other', title: 'Now', priority: 'urgent' });
    const label = (i: NeedsItem) => (i.kind === 'punch' ? i.reasons.join() : i.kind === 'attention' ? i.title : i.kind);
    expect((await needsYou(d.ctx)).map(label)).toEqual(['auto_clock_out', 'Now', 'no_break', 'Later', 'rate']);
  });
});

describe('a day’s work', () => {
  it('is the company’s calendar day, with totals that match the agent’s', async () => {
    const d = await desk();
    const [a, b] = [await d.job('Kitchen'), await d.job('Fence')];
    await d.punch(a, '2026-12-10T16:00:00Z', '2026-12-10T21:30:00Z');
    const late = await d.punch(b, '2026-12-11T06:00:00Z', '2026-12-11T08:00:00Z'); // 10 PM on the 10th
    await d.punch(b, '2026-12-11T09:00:00Z', '2026-12-11T10:00:00Z'); // 1 AM on the 11th
    await d.expense(a, 84, '2026-12-10T18:00:00Z');

    const day = await dayWork(d.ctx, '2026-12-10');
    expect(day).toMatchObject({ hours: 7.5, jobs: 2, spent: 84 });
    expect(day.punches).toHaveLength(2);
    expect(day.punches[1]).toMatchObject({ id: late, jobName: 'Fence', hours: 2 });
    expect(day.expenses).toEqual([expect.objectContaining({ jobName: 'Kitchen', amount: 84, merchant: 'Lumber yard', hasReceipt: false })]);

    const agent = await connect(d.o, 'look');
    expect((await agent.call('get_time', { from: '2026-12-10' })).total_hours).toBe(day.hours);
  });

  it('names the worker only when there is more than one', async () => {
    const d = await desk();
    const job = await d.job();
    const ana = await addMember(d.o, 'Ana');
    await d.punch(job, '2026-12-10T16:00:00Z', '2026-12-10T17:00:00Z', { user_id: ana });
    expect((await dayWork(d.ctx, '2026-12-10')).punches[0]!.worker).toBe('Ana');
  });
});

describe('ready to bill', () => {
  it('lists jobs largest first, without the no-job bucket, then drafts', async () => {
    const d = await desk();
    const [small, big, drafted] = [await d.job('Small'), await d.job('Big'), await d.job('Deck')];
    const none = await d.job('No job', { system: true, hourly_rate: 50 });
    const running = await d.job('Running');
    await d.punch(small, '2026-12-10T16:00:00Z', '2026-12-10T17:00:00Z');
    await d.punch(big, '2026-12-11T16:00:00Z', '2026-12-11T20:00:00Z');
    await d.punch(none, '2026-12-12T16:00:00Z', '2026-12-12T17:00:00Z');
    await d.punch(running, '2026-12-19T16:00:00Z', null);
    await d.expense(drafted, 40, '2026-12-09T18:00:00Z');
    const invoice = await createInvoiceDraft(d.ctx, { jobId: drafted });
    const [report] = await rest(d.o.token, 'work_reports', {
      company_id: d.o.companyId,
      period_start: '2026-12-01T08:00:00Z',
      period_end: '2026-12-09T07:59:59Z',
      subtotal: 12,
      total: 12,
    });

    const ready = await readyToBill(d.ctx);
    expect(ready.jobs.map((j) => j.job)).toEqual(['Big', 'Small']);
    expect(ready.drafts).toEqual([
      { kind: 'invoice', id: invoice.id, title: 'Deck', total: 40 },
      { kind: 'report', id: report.id, title: 'Dec 1 to Dec 8', total: 12 },
    ]);
  });
});

describe('jobs to move work to', () => {
  it('are the active, real ones, by name', async () => {
    const d = await desk();
    const fence = await d.job('Fence');
    const deck = await d.job('Deck');
    await d.job('No job', { system: true });
    await d.job('Old', { status: 'archived' });
    await d.job('Gone', { removed_at: '2026-12-01T00:00:00Z' });
    expect(await jobChoices(d.ctx)).toEqual([
      { id: deck, name: 'Deck', customer: null },
      { id: fence, name: 'Fence', customer: null },
    ]);
  });
});
