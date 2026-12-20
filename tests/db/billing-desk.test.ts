// What the web desk's billing screens rely on: "sent to customer", the PDFs
// only the server may store, and undo across a column added later.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { draftInvoiceWithPunch, failure, finishedPunch, one, pool, rows, world, type World } from './helpers.ts';

afterAll(() => pool.end());

async function issued(w: World) {
  const p = await finishedPunch(w.owner, w.companyId, w.jobId);
  const inv = await draftInvoiceWithPunch(w.owner, w, p);
  await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
  return inv;
}

describe('delivered_at', () => {
  it('is empty on a new draft and can’t be set on one', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    expect((await one<{ delivered_at: Date | null }>(w.owner, `select delivered_at from invoices where id = $1`, [inv])).delivered_at).toBeNull();
    expect(await failure(one(w.owner, `update invoices set delivered_at = now() where id = $1`, [inv]))).toBe('invalid');
    expect(await failure(one(w.owner, `insert into invoices (company_id, job_id, delivered_at) values ($1, $2, now())`, [w.companyId, w.jobId]))).toBe('invalid');
    expect(await failure(one(w.owner, `insert into work_reports (company_id, period_start, period_end, delivered_at) values ($1, now(), now(), now())`, [w.companyId]))).toBe('invalid');
  });

  it('can be set and cleared on an issued invoice, and after it is paid', async () => {
    const w = await world();
    const inv = await issued(w);
    await one(w.owner, `update invoices set delivered_at = '2026-12-20T10:00:00Z' where id = $1`, [inv]);
    await one(w.owner, `update invoices set status = 'paid' where id = $1`, [inv]);
    const paid = await one<{ delivered_at: Date | null }>(w.owner, `select delivered_at from invoices where id = $1`, [inv]);
    expect(paid.delivered_at).toEqual(new Date('2026-12-20T10:00:00Z'));
    await one(w.owner, `update invoices set delivered_at = null where id = $1`, [inv]);
    expect((await one<{ delivered_at: Date | null }>(w.owner, `select delivered_at from invoices where id = $1`, [inv])).delivered_at).toBeNull();
  });

  it('is the only thing about what an invoice bills that stays open besides notes', async () => {
    const w = await world();
    const inv = await issued(w);
    expect(await failure(one(w.owner, `update invoices set total = 1 where id = $1`, [inv]))).toBe('document_locked');
  });

  it('a read-only agent can’t mark a document sent', async () => {
    const w = await world();
    const inv = await issued(w);
    const look = await w.connect('look');
    expect(await rows(look, `update invoices set delivered_at = now() where id = $1 returning id`, [inv])).toEqual([]);
  });
});

describe('stored PDFs', () => {
  const put = (w: World, path: string) =>
    one(w.owner, `insert into storage.objects (bucket_id, name, owner_id) values ('company-files', $1, $2)`, [path, w.owner.userId]);

  it('can’t be written by a signed-in person, but other files can', async () => {
    const w = await world();
    await put(w, `${w.companyId}/photos/${randomUUID()}.jpg`);
    await expect(put(w, `${w.companyId}/documents/${randomUUID()}/abc.pdf`)).rejects.toThrow(/row-level security/);
  });

  it('can be read by the company', async () => {
    const w = await world();
    const name = `${w.companyId}/documents/${randomUUID()}/abc.pdf`;
    await one('postgres', `insert into storage.objects (bucket_id, name) values ('company-files', $1)`, [name]);
    expect(await one(w.owner, `select name from storage.objects where name = $1`, [name])).toEqual({ name });
  });
});

describe('undo', () => {
  it('reverses a creation recorded before a column existed', async () => {
    const w = await world();
    const inv = await one<{ id: string }>(w.owner, `insert into invoices (company_id, job_id) values ($1, $2) returning id`, [w.companyId, w.jobId]);
    const ev = await one<{ id: string }>('postgres', `select id from audit_events where table_name = 'invoices' and action = 'insert' and record_id = $1`, [inv.id]);
    // As recorded by the version that had no delivered_at.
    await one('postgres', `update audit_events set after = after - 'delivered_at' where id = $1`, [ev.id]);
    await one(w.owner, `select undo_change($1)`, [ev.id]);
    expect(await rows('postgres', `select id from invoices where id = $1`, [inv.id])).toEqual([]);
  });
});
