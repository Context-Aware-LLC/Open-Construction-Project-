import { afterAll, describe, expect, it } from 'vitest';
import { one, pool, world } from './helpers.ts';

afterAll(() => pool.end());

type Changes = { revision: number; changed: boolean; items?: { kind: string; priority: string; title: string; id: string; acknowledged_at: string | null }[] };

describe('attention list', () => {
  it('a customer’s web booking is urgent right away; the heartbeat sees it once', async () => {
    const w = await world();
    const agent = await w.connect('look');
    const first = (await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, 0)`, [w.companyId])).attention_changes;
    expect(first).toEqual({ revision: 0, changed: false });

    await one(w.owner, `insert into appointments (company_id, customer_id, date, half, source) values ($1, $2, '2026-12-12', 'morning', 'web')`, [
      w.companyId,
      w.customerId,
    ]);
    const next = (await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, $2)`, [w.companyId, first.revision])).attention_changes;
    expect(next.changed).toBe(true);
    expect(next.items).toHaveLength(1);
    expect(next.items![0]).toMatchObject({ kind: 'new_booking', priority: 'urgent' });
    expect(next.items![0]!.title).toContain('Henderson');

    // Nothing new: one tiny answer.
    const quiet = (await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, $2)`, [w.companyId, next.revision])).attention_changes;
    expect(quiet).toEqual({ revision: next.revision, changed: false });
  });

  it('bookings the owner or an agent made raise nothing', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    await one(agent, `insert into appointments (company_id, customer_id, date, half, source) values ($1, $2, '2026-12-12', 'morning', 'agent')`, [
      w.companyId,
      w.customerId,
    ]);
    expect((await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, 0)`, [w.companyId])).attention_changes.changed).toBe(false);
  });

  it('any level can acknowledge, which records the connection and bumps the revision', async () => {
    const w = await world();
    const agent = await w.connect('look');
    await one(w.owner, `insert into appointments (company_id, customer_id, date, half, source) values ($1, $2, '2026-12-12', 'afternoon', 'web')`, [
      w.companyId,
      w.customerId,
    ]);
    const before = (await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, 0)`, [w.companyId])).attention_changes;
    const item = before.items![0]!;
    await one(agent, `select acknowledge_attention($1)`, [item.id]);
    const after = (await one<{ attention_changes: Changes }>(agent, `select attention_changes($1, $2)`, [w.companyId, before.revision])).attention_changes;
    expect(after.changed).toBe(true);
    expect(after.items![0]!.acknowledged_at).not.toBeNull();
    const { acknowledged_by_connection } = await one<{ acknowledged_by_connection: string | null }>(
      w.owner,
      `select acknowledged_by_connection from attention_items where id = $1`,
      [item.id]
    );
    expect(acknowledged_by_connection).not.toBeNull();
  });
});
