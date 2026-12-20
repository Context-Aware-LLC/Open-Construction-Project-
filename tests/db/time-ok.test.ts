// Right on the review page: the owner confirmed a punch's times. It holds
// until the times change.
import { afterAll, describe, expect, it } from 'vitest';
import { draftInvoiceWithPunch, failure, finishedPunch, one, pool, world, type World } from './helpers.ts';

afterAll(() => pool.end());

const confirm = (w: World, p: string) => one(w.owner, `update punches set time_ok_at = now() where id = $1`, [p]);
const okAt = async (w: World, p: string) => (await one<{ time_ok_at: Date | null }>(w.owner, `select time_ok_at from punches where id = $1`, [p])).time_ok_at;

describe('time_ok_at', () => {
  it('survives an edit that leaves the times alone', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await confirm(w, p);
    await one(w.owner, `update punches set notes = 'Cabinets' where id = $1`, [p]);
    expect(await okAt(w, p)).not.toBeNull();
  });

  it.each(['start_at', 'end_at'])('is cleared when %s changes', async (column) => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await confirm(w, p);
    await one(w.owner, `update punches set ${column} = ${column} + interval '5 minutes' where id = $1`, [p]);
    expect(await okAt(w, p)).toBeNull();
  });

  it('keeps a confirmation made together with the new time', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    await one(w.owner, `update punches set end_at = end_at + interval '5 minutes', time_ok_at = '2026-12-20T00:00:00Z' where id = $1`, [p]);
    expect(await okAt(w, p)).toEqual(new Date('2026-12-20T00:00:00Z'));
  });

  it('is locked with the rest of a billed punch', async () => {
    const w = await world();
    const p = await finishedPunch(w.owner, w.companyId, w.jobId);
    const inv = await draftInvoiceWithPunch(w.owner, w, p);
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    expect(await failure(confirm(w, p))).toBe('billing_locked');
  });
});
