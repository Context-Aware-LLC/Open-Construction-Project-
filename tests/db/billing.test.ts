import { afterAll, describe, expect, it } from 'vitest';
import { as, draftInvoiceWithPunch, failure, finishedPunch, one, pool, rows, world } from './helpers.ts';

afterAll(() => pool.end());

const punch = (w: { owner: { userId: string } }, id: string) =>
  one<{ billing_status: string; invoice_id: string | null }>(w.owner, `select billing_status, invoice_id from punches where id = $1`, [id]);

describe('adding and removing lines', () => {
  it('a line claims its punch; removing it releases the punch', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    expect(await punch(w, p)).toEqual({ billing_status: 'billed', invoice_id: inv });
    await one(w.owner, `delete from invoice_lines where invoice_id = $1`, [inv]);
    expect(await punch(w, p)).toEqual({ billing_status: 'unbilled', invoice_id: null });
  });

  it('refuses to bill a punch twice', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await draftInvoiceWithPunch(w.owner, w, p);
    expect(await failure(draftInvoiceWithPunch(w.owner, w, p))).toBe('already_billed');
  });

  it('refuses a running punch and a punch from another job', async () => {
    const w = await world();
    const { id: open } = await one<{ id: string }>(w.owner, `insert into punches (company_id, job_id, start_at) values ($1, $2, now()) returning id`, [
      w.companyId,
      w.jobId,
    ]);
    expect(await failure(draftInvoiceWithPunch(w.owner, w, open))).toBe('punch_open');
    const { id: otherJob } = await one<{ id: string }>(w.owner, `insert into jobs (company_id, name) values ($1, 'Bath') returning id`, [w.companyId]);
    const p = await finishedPunch(w.owner, w.companyId, otherJob);
    expect(await failure(draftInvoiceWithPunch(w.owner, w, p))).toBe('wrong_job');
  });

  it('billing fields can’t be written directly', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    const q = await finishedPunch(w.owner, w.companyId, w.jobId);
    expect(await failure(one(w.owner, `update punches set billing_status = 'billed', invoice_id = $2 where id = $1`, [q, inv]))).toBe('billing_fields');
    expect(await failure(one(w.owner, `update punches set billing_status = 'unbilled', invoice_id = null where id = $1`, [p]))).toBe('billing_fields');
    expect(
      await failure(one(w.owner, `insert into punches (company_id, job_id, start_at, billing_status, invoice_id) values ($1, $2, now(), 'billed', $3)`, [w.companyId, w.jobId, inv]))
    ).toBe('billing_fields');
  });
});

describe('the billing lock (D18)', () => {
  it('a billed punch, its breaks and its deletion are all locked', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await draftInvoiceWithPunch(w.owner, w, p);
    expect(await failure(one(w.owner, `update punches set end_at = end_at + interval '1 hour' where id = $1`, [p]))).toBe('billing_locked');
    expect(await failure(one(w.owner, `insert into breaks (company_id, punch_id, start_at) values ($1, $2, '2026-12-01T21:00:00Z')`, [w.companyId, p]))).toBe(
      'billing_locked'
    );
    expect(await failure(one(w.owner, `delete from breaks where punch_id = $1`, [p]))).toBe('billing_locked');
    expect(await failure(one(w.owner, `delete from punches where id = $1`, [p]))).toBe('billing_locked');
  });

  it('work marks stay editable on billed time', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await draftInvoiceWithPunch(w.owner, w, p);
    await one(w.owner, `insert into work_marks (company_id, punch_id, job_id, at) values ($1, $2, $3, '2026-12-01T18:00:00Z')`, [w.companyId, p, w.jobId]);
  });

  it('holds against an agent with every permission, too', async () => {
    const w = await world();
    const agent = await w.connect('money');
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    await one(agent, `update invoices set status = 'sent' where id = $1`, [inv]);
    expect(await failure(one(agent, `update punches set notes = 'edited' where id = $1`, [p]))).toBe('billing_locked');
    expect(await failure(one(agent, `update invoice_lines set amount = 1 where invoice_id = $1`, [inv]))).toBe('document_locked');
    expect(await failure(one(agent, `update invoices set total = 1 where id = $1`, [inv]))).toBe('document_locked');
  });
});

describe('issuing', () => {
  it('numbers invoices in order, only when issued', async () => {
    const w = await world();
    const a = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    const b = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    const c = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    // Issue out of creation order; the numbers follow issue order.
    for (const id of [c, a, b]) await one(w.owner, `update invoices set status = 'sent' where id = $1`, [id]);
    const numbers = await rows<{ id: string; number: number }>(w.owner, `select id, number from invoices where company_id = $1 order by number`, [w.companyId]);
    expect(numbers.map((n) => n.id)).toEqual([c, a, b]);
    expect(numbers.map((n) => n.number)).toEqual([1, 2, 3]);
  });

  it('refuses to issue when the totals disagree with the lines, or there are none', async () => {
    const w = await world();
    const inv = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    await one(w.owner, `update invoices set subtotal = 999, total = 999 where id = $1`, [inv]);
    expect(await failure(one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]))).toBe('totals_mismatch');
    const { id: empty } = await one<{ id: string }>(w.owner, `insert into invoices (company_id, job_id) values ($1, $2) returning id`, [w.companyId, w.jobId]);
    expect(await failure(one(w.owner, `update invoices set status = 'sent' where id = $1`, [empty]))).toBe('empty_document');
  });

  it('defaults the due date from payment terms, in the company’s time zone', async () => {
    const w = await world();
    await one(w.owner, `update companies set payment_terms_days = 30 where id = $1`, [w.companyId]);
    const inv = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    const { ok } = await one<{ ok: boolean }>(
      w.owner,
      `update invoices set status = 'sent' where id = $1
       returning due_date = ((now() at time zone 'America/Los_Angeles')::date + 30) as ok`,
      [inv]
    );
    expect(ok).toBe(true);
  });

  it('a sent invoice keeps its notes, due date and presentation editable', async () => {
    const w = await world();
    const inv = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    await one(w.owner, `update invoices set notes = 'Venmo @handle', due_date = '2027-01-15', show_payment_methods = true where id = $1`, [inv]);
  });
});

describe('paying and voiding', () => {
  it('paying carries every item to paid; unpaying carries them back', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    await one(w.owner, `update invoices set status = 'paid' where id = $1`, [inv]);
    expect(await punch(w, p)).toEqual({ billing_status: 'paid', invoice_id: inv });
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    expect(await punch(w, p)).toEqual({ billing_status: 'billed', invoice_id: inv });
  });

  it('a paid invoice can’t be voided; voiding a sent one releases its items and keeps the record', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    await one(w.owner, `update invoices set status = 'paid' where id = $1`, [inv]);
    expect(await failure(one(w.owner, `update invoices set status = 'void' where id = $1`, [inv]))).toBe('invalid_transition');
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    await one(w.owner, `update invoices set status = 'void' where id = $1`, [inv]);
    expect(await punch(w, p)).toEqual({ billing_status: 'unbilled', invoice_id: null });
    // The punch is editable again, and the void invoice keeps its number.
    await one(w.owner, `update punches set notes = 'fixed' where id = $1`, [p]);
    expect(await one(w.owner, `select status, number from invoices where id = $1`, [inv])).toEqual({ status: 'void', number: 1 });
    expect(await failure(one(w.owner, `update invoices set notes = 'x' where id = $1`, [inv]))).toBe('document_locked');
    expect(await failure(one(w.owner, `delete from invoices where id = $1`, [inv]))).toBe('document_locked');
  });

  it('deleting a draft releases its items', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    await one(w.owner, `delete from invoices where id = $1`, [inv]);
    expect(await punch(w, p)).toEqual({ billing_status: 'unbilled', invoice_id: null });
  });

  it('cash on the spot: unbilled work goes straight to paid and back, then is locked while paid', async () => {
    const w = await world();
    const { id: e } = await one<{ id: string }>(
      w.owner,
      `insert into expenses (company_id, job_id, amount, spent_at) values ($1, $2, 42.5, now()) returning id`,
      [w.companyId, w.jobId]
    );
    await one(w.owner, `update expenses set billing_status = 'paid' where id = $1`, [e]);
    expect(await failure(one(w.owner, `update expenses set amount = 1 where id = $1`, [e]))).toBe('billing_locked');
    await one(w.owner, `update expenses set billing_status = 'unbilled' where id = $1`, [e]);
    await one(w.owner, `update expenses set amount = 40 where id = $1`, [e]);
  });

  it('reports follow the same rules across jobs', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const reportId = await as(w.owner, async (q) => {
      const [r] = await q<{ id: string }>(`insert into work_reports (company_id) values ($1) returning id`, [w.companyId]);
      await q(
        `insert into work_report_lines (company_id, report_id, job_id, type, punch_id, description, amount, hours) values ($1, $2, $3, 'punch', $4, 'Labor', 375, 7.5)`,
        [w.companyId, r!.id, w.jobId, p]
      );
      await q(`update work_reports set subtotal = 375, total = 375 where id = $1`, [r!.id]);
      return r!.id;
    });
    const issued = await one<{ total_hours: string }>(w.owner, `update work_reports set status = 'issued' where id = $1 returning total_hours`, [reportId]);
    expect(Number(issued.total_hours)).toBe(7.5);
    expect(await failure(one(w.owner, `update punches set notes = 'x' where id = $1`, [p]))).toBe('billing_locked');
    await one(w.owner, `update work_reports set status = 'void' where id = $1`, [reportId]);
    expect(await one(w.owner, `select billing_status, report_id from punches where id = $1`, [p])).toEqual({ billing_status: 'unbilled', report_id: null });
  });
});

describe('the privileged import path', () => {
  it('restores issued and paid history as-is, and only for the service role', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await as('service', async (q) => {
      await q(`select set_config('app.import', 'on', true)`);
      const [inv] = await q<{ id: string }>(
        `insert into invoices (company_id, job_id, status, number, subtotal, total, issued_at, paid_at) values ($1, $2, 'paid', 41, 100, 100, now(), now()) returning id`,
        [w.companyId, w.jobId]
      );
      await q(`update punches set billing_status = 'paid', invoice_id = $2 where id = $1`, [p, inv!.id]);
    });
    expect((await punch(w, p)).billing_status).toBe('paid');
    // A signed-in user setting the same switch gets nothing.
    expect(
      await failure(
        as(w.owner, async (q) => {
          await q(`select set_config('app.import', 'on', true)`);
          await q(`update punches set notes = 'x' where id = $1`, [p]);
        })
      )
    ).toBe('billing_locked');
  });
});
