// The database side of the agent interface: connecting with a chosen level,
// revoking, the auto clock-out notice, the phone safety net and undo.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { as, draftInvoiceWithPunch, failure, finishedPunch, one, pool, rows, world } from './helpers.ts';

afterAll(() => pool.end());

type Context = { user_id: string; client_id: string | null; companies: { company_id: string; level: string; connection_id: string | null }[] };
const context = async (caller: Parameters<typeof one>[0]) => (await one<{ agent_context: Context }>(caller, `select agent_context()`)).agent_context;

describe('connecting an agent', () => {
  it('the owner picks the level; reconnecting replaces it; revoking cuts the agent off at once', async () => {
    const w = await world();
    const agent = { userId: w.owner.userId, clientId: randomUUID() };
    expect((await context(agent)).companies).toEqual([]);

    const { connect_agent: conn } = await one<{ connect_agent: string }>(w.owner, `select connect_agent($1, $2, 'Claude', 'look')`, [w.companyId, agent.clientId]);
    expect((await context(agent)).companies).toMatchObject([{ company_id: w.companyId, level: 'look', connection_id: conn }]);
    expect(await failure(one(agent, `insert into customers (company_id, name) values ($1, 'X')`, [w.companyId]))).toMatch(/row-level security/);

    await one(w.owner, `select connect_agent($1, $2, 'Claude', 'paperwork')`, [w.companyId, agent.clientId]);
    expect((await context(agent)).companies[0]!.level).toBe('paperwork');
    await one(agent, `insert into customers (company_id, name) values ($1, 'X')`, [w.companyId]);

    const { revoke_agent } = await one<{ revoke_agent: string }>(w.owner, `select revoke_agent($1)`, [conn]);
    expect(revoke_agent).toBe(agent.clientId);
    expect((await context(agent)).companies).toEqual([]);
    expect(await rows(agent, `select * from customers where company_id = $1`, [w.companyId])).toEqual([]);

    // Reconnecting lifts the revocation.
    await one(w.owner, `select connect_agent($1, $2, 'Claude', 'look')`, [w.companyId, agent.clientId]);
    expect((await context(agent)).companies[0]!.level).toBe('look');
  });

  it('an agent can never set its own level, nobody else’s company can be joined, and no level is assumed', async () => {
    const w = await world();
    const agent = await w.connect('money');
    expect(await failure(one(agent, `select connect_agent($1, 'other', 'Me', 'money')`, [w.companyId]))).toBe('not_allowed');
    expect(await failure(one(agent, `select revoke_agent(id) from agent_connections where company_id = $1 limit 1`, [w.companyId]))).toBe('not_allowed');
    expect(await failure(one(w.owner, `select connect_agent($1, 'x', 'Me', null)`, [w.companyId]))).toBe('bad_level');

    const stranger = await world();
    expect(await failure(one(stranger.owner, `select connect_agent($1, 'x', 'Me', 'money')`, [w.companyId]))).toMatch(/row-level security/);
  });

  it('the owner’s own session reaches every company at the money level', async () => {
    const w = await world();
    expect((await context(w.owner)).companies).toMatchObject([{ company_id: w.companyId, level: 'money', connection_id: null }]);
  });
});

describe('auto clock-out', () => {
  it('raises an urgent item that a fix to the punch resolves', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    const { id: punch } = await one<{ id: string }>(agent, `insert into punches (company_id, job_id, start_at) values ($1, $2, '2026-12-10T16:00:00Z') returning id`, [
      w.companyId,
      w.jobId,
    ]);
    await one(w.owner, `update punches set end_at = '2026-12-11T00:10:00Z', status = 'clocked-out', end_source = 'auto' where id = $1`, [punch]);
    const [item] = await rows<{ id: string; title: string; priority: string; resolved_at: string | null }>(
      agent,
      `select * from attention_items where subject_id = $1 and kind = 'confirm_clock_out'`,
      [punch]
    );
    expect(item).toMatchObject({ priority: 'urgent', resolved_at: null });
    expect(item!.title).toBe('Clocked out automatically from Kitchen at 4:10 PM');

    await one(agent, `update punches set end_at = '2026-12-11T00:00:00Z', end_source = 'agent' where id = $1`, [punch]);
    const { resolved_at } = await one<{ resolved_at: string | null }>(agent, `select resolved_at from attention_items where id = $1`, [item!.id]);
    expect(resolved_at).not.toBeNull();
  });

  it('acknowledging with resolve closes the item', async () => {
    const w = await world();
    const agent = await w.connect('look');
    await one(w.owner, `insert into punches (company_id, job_id, start_at, end_at, status, end_source) values ($1, $2, '2026-12-10T16:00:00Z', '2026-12-10T20:00:00Z', 'clocked-out', 'auto')`, [
      w.companyId,
      w.jobId,
    ]);
    const { id } = await one<{ id: string }>(agent, `select id from attention_items where company_id = $1`, [w.companyId]);
    await one(agent, `select acknowledge_attention($1, true)`, [id]);
    const item = await one<{ acknowledged_at: string | null; resolved_at: string | null }>(agent, `select * from attention_items where id = $1`, [id]);
    expect(item.acknowledged_at).not.toBeNull();
    expect(item.resolved_at).not.toBeNull();
  });
});

describe('phone safety net', () => {
  it('pings each device once an urgent item passes its deadline unacknowledged, without moving the revision', async () => {
    const w = await world();
    // The migrations set Pocket Secretary's relay; point at nowhere for the test, then put it back.
    const before = await one<{ value: string } | undefined>('postgres', `select value from private.settings where key = 'relay_url'`);
    await one('postgres', `insert into private.settings (key, value) values ('relay_url', 'http://relay.invalid/') on conflict (key) do update set value = excluded.value`);
    try {
      const { id: device } = await one<{ id: string }>(w.owner, `insert into devices (company_id, relay_device_id, relay_secret) values ($1, 'dev-1', 's3cret') returning id`, [w.companyId]);
      await one(w.owner, `insert into appointments (company_id, customer_id, date, half, source) values ($1, $2, '2026-12-12', 'morning', 'web')`, [w.companyId, w.customerId]);
      // Other tests' items may be due too; count only this company's device.
      const pinged = async () => (await one<{ last_ping_at: string | null }>('postgres', `select last_ping_at from devices where id = $1`, [device])).last_ping_at;
      const pings = async () => (await one<{ phone_pings: number }>('postgres', `select phone_pings from attention_items where company_id = $1`, [w.companyId])).phone_pings;

      // Not due yet: two minutes to let an agent tell the owner first.
      await one('postgres', `select private.ping_phones()`);
      expect(await pinged()).toBeNull();

      await one('postgres', `update attention_items set due_at = now() - interval '1 second' where company_id = $1`, [w.companyId]);
      const revision = `select attention_revision as revision from companies where id = $1`;
      const { revision: rev } = await one<{ revision: number }>('postgres', revision, [w.companyId]);
      const { ping_phones } = await one<{ ping_phones: number }>('postgres', `select private.ping_phones()`);
      expect(ping_phones).toBeGreaterThanOrEqual(1);
      expect(await pinged()).not.toBeNull();
      expect(await pings()).toBe(1);
      expect((await one<{ revision: number }>('postgres', revision, [w.companyId])).revision).toBe(rev);

      // Within 15 minutes: no repeat. Acknowledged: never again.
      await one('postgres', `select private.ping_phones()`);
      expect(await pings()).toBe(1);
      await one('postgres', `update attention_items set phone_notified_at = now() - interval '16 minutes' where company_id = $1`, [w.companyId]);
      await one('postgres', `select private.ping_phones()`);
      expect(await pings()).toBe(2);
      await one(w.owner, `select acknowledge_attention(id) from attention_items where company_id = $1`, [w.companyId]);
      await one('postgres', `update attention_items set phone_notified_at = now() - interval '16 minutes' where company_id = $1`, [w.companyId]);
      await one('postgres', `select private.ping_phones()`);
      expect(await pings()).toBe(2);
    } finally {
      if (before) await one('postgres', `update private.settings set value = $1 where key = 'relay_url'`, [before.value]);
      else await one('postgres', `delete from private.settings where key = 'relay_url'`);
    }
  });

  it('the relay secret never enters history', async () => {
    const w = await world();
    await one(w.owner, `insert into devices (company_id, relay_device_id, relay_secret) values ($1, 'dev-2', 'hidden-value')`, [w.companyId]);
    const events = await rows<{ after: string }>(w.owner, `select after::text from audit_events where company_id = $1 and table_name = 'devices'`, [w.companyId]);
    expect(events.length).toBe(1);
    expect(events[0]!.after).not.toContain('hidden-value');
  });
});

describe('apply_changes', () => {
  type Result = { op: string; rows?: { id: string; name: string; existed?: boolean }[]; row?: Record<string, unknown>; deleted?: number }[];
  const apply = async (caller: Parameters<typeof one>[0], companyId: string, ops: unknown[]) =>
    (await one<{ apply_changes: Result }>(caller, `select apply_changes($1, $2)`, [companyId, JSON.stringify(ops)])).apply_changes;

  it('writes a batch in one transaction; a retry with the same ids changes nothing', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    const ids = [randomUUID(), randomUUID()];
    const batch = [{ op: 'insert', table: 'customers', if_absent: true, rows: [{ id: ids[0], name: 'Ortiz' }, { id: ids[1], name: 'Nguyen' }] }];
    const first = await apply(agent, w.companyId, batch);
    expect(first[0]!.rows!.map((r) => r.name)).toEqual(['Ortiz', 'Nguyen']);
    const again = await apply(agent, w.companyId, batch);
    expect(again[0]!.rows!.map((r) => r.existed)).toEqual([true, true]);
    expect((await one<{ n: number }>(agent, `select count(*)::int as n from customers where company_id = $1`, [w.companyId])).n).toBe(3);
  });

  it('is all or nothing, and names what was wrong', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    const bad = [
      { op: 'insert', table: 'customers', rows: [{ name: 'Kept?' }] },
      { op: 'update', table: 'jobs', id: w.jobId, set: { hourly_rate: 65, colour: 'red' } },
    ];
    expect(await failure(apply(agent, w.companyId, bad))).toBe('bad_request');
    expect((await one<{ n: number }>(agent, `select count(*)::int as n from customers where company_id = $1`, [w.companyId])).n).toBe(1);
    expect(await failure(apply(agent, w.companyId, [{ op: 'insert', table: 'agent_connections', rows: [{}] }]))).toBe('bad_request');
    expect(await failure(apply(agent, w.companyId, [{ op: 'update', table: 'jobs', id: w.jobId, set: { company_id: randomUUID() } }]))).toBe('bad_request');
    const [{ row }] = (await apply(agent, w.companyId, [{ op: 'update', table: 'jobs', id: w.jobId, set: { hourly_rate: 65 } }])) as unknown as [{ row: { hourly_rate: number } }];
    expect(Number(row.hourly_rate)).toBe(65);
  });

  it('holds to the level and the company: paperwork can’t delete, nobody reaches another company', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    expect(await failure(apply(agent, w.companyId, [{ op: 'delete', table: 'customers', ids: [w.customerId] }]))).toBe('not_found');
    const other = await world();
    expect(await failure(apply(agent, other.companyId, [{ op: 'insert', table: 'customers', rows: [{ name: 'Sneaky' }] }]))).toMatch(/row-level security/);
    expect(await failure(apply(agent, w.companyId, [{ op: 'update', table: 'customers', id: other.customerId, set: { name: 'Sneaky' } }]))).toBe('not_found');
    const money = await w.connect('money');
    // A customer with jobs stays: the jobs point at it.
    expect(await failure(apply(money, w.companyId, [{ op: 'delete', table: 'customers', ids: [w.customerId] }]))).toMatch(/foreign key/);
    const [{ rows: made }] = (await apply(money, w.companyId, [{ op: 'insert', table: 'customers', rows: [{ name: 'Brief' }] }])) as unknown as [{ rows: { id: string }[] }];
    expect((await apply(money, w.companyId, [{ op: 'delete', table: 'customers', ids: [made[0]!.id] }]))[0]!.deleted).toBe(1);
  });

  it('one request, one undo', async () => {
    const w = await world();
    const money = await w.connect('money');
    await apply(money, w.companyId, [{ op: 'insert', table: 'customers', rows: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }]);
    const { id } = await one<{ id: string }>('postgres', `select id from audit_events where company_id = $1 and table_name = 'customers' order by id desc limit 1`, [w.companyId]);
    expect((await one<{ undo_change: { reversed: number } }>(money, `select undo_change($1)`, [id])).undo_change.reversed).toBe(3);
  });
});

describe('undo', () => {
  const lastEvent = async (companyId: string, table: string) =>
    (await one<{ id: string }>('postgres', `select id from audit_events where company_id = $1 and table_name = $2 order by id desc limit 1`, [companyId, table])).id;

  it('puts an edit back, and refuses once the record changed again', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    await one(agent, `update customers set phone = '555-0100', notes = 'gate code 12' where id = $1`, [w.customerId]);
    const edit = await lastEvent(w.companyId, 'customers');
    const result = (await one<{ undo_change: { reversed: number } }>(agent, `select undo_change($1)`, [edit])).undo_change;
    expect(result.reversed).toBe(1);
    expect(await one(agent, `select phone, notes from customers where id = $1`, [w.customerId])).toEqual({ phone: null, notes: null });
    expect(await failure(one(agent, `select undo_change($1)`, [edit]))).toBe('already_undone');

    await one(agent, `update customers set phone = '555-0100' where id = $1`, [w.customerId]);
    const second = await lastEvent(w.companyId, 'customers');
    await one(agent, `update customers set phone = '555-0199' where id = $1`, [w.customerId]);
    expect(await failure(one(agent, `select undo_change($1)`, [second]))).toBe('changed_since');
  });

  it('reverses a whole request: a draft invoice and its lines go, and the punch is unbilled again', async () => {
    const w = await world();
    const punch = await finishedPunch(w.owner, w.companyId, w.jobId);
    const invoice = await draftInvoiceWithPunch(w.owner, w, punch);
    const ev = await lastEvent(w.companyId, 'invoice_lines');
    // A paperwork agent can't: reversing a creation is a delete.
    const agent = await w.connect('paperwork');
    expect(await failure(one(agent, `select undo_change($1)`, [ev]))).toBe('not_reversible');

    await one(w.owner, `select undo_change($1)`, [ev]);
    expect(await rows(w.owner, `select id from invoice_lines where invoice_id = $1`, [invoice])).toEqual([]);
    expect((await one<{ billing_status: string }>(w.owner, `select billing_status from punches where id = $1`, [punch])).billing_status).toBe('unbilled');
  });

  it('restores a deleted record', async () => {
    const w = await world();
    const { id } = await one<{ id: string }>(w.owner, `insert into customers (company_id, name, phone) values ($1, 'Ortiz', '555-0123') returning id`, [w.companyId]);
    await one(w.owner, `delete from customers where id = $1`, [id]);
    await one(w.owner, `select undo_change($1)`, [await lastEvent(w.companyId, 'customers')]);
    expect(await one(w.owner, `select name, phone from customers where id = $1`, [id])).toEqual({ name: 'Ortiz', phone: '555-0123' });
  });

  it('can mark a paid invoice unpaid but can’t pull an issued one back to draft', async () => {
    const w = await world();
    const punch = await finishedPunch(w.owner, w.companyId, w.jobId);
    const invoice = await draftInvoiceWithPunch(w.owner, w, punch);
    await one(w.owner, `update invoices set status = 'sent' where id = $1`, [invoice]);
    const issued = await lastEvent(w.companyId, 'invoices');
    await one(w.owner, `update invoices set status = 'paid' where id = $1`, [invoice]);
    const paid = await lastEvent(w.companyId, 'invoices');

    await one(w.owner, `select undo_change($1)`, [paid]);
    expect((await one<{ status: string }>(w.owner, `select status from invoices where id = $1`, [invoice])).status).toBe('sent');
    expect((await one<{ billing_status: string }>(w.owner, `select billing_status from punches where id = $1`, [punch])).billing_status).toBe('billed');

    expect(await failure(one(w.owner, `select undo_change($1)`, [issued]))).toBe('not_reversible');
  });

  it('marks what it undid and attributes the undo like any other change', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    await one(agent, `update jobs set name = 'Kitchen remodel' where id = $1`, [w.jobId]);
    const edit = await lastEvent(w.companyId, 'jobs');
    const { undo_change } = await one<{ undo_change: { undone_by: string } }>(agent, `select undo_change($1)`, [edit]);
    const original = await one<{ undone_by: string }>(w.owner, `select undone_by from audit_events where id = $1`, [edit]);
    expect(String(original.undone_by)).toBe(String(undo_change.undone_by));
    const undo = await one<{ source: string; connection_id: string | null }>(w.owner, `select source, connection_id from audit_events where id = $1`, [undo_change.undone_by]);
    expect(undo).toMatchObject({ source: 'agent' });
    expect(undo.connection_id).not.toBeNull();
  });

  it('refuses requests that touched settings or connections', async () => {
    const w = await world();
    await w.connect('look');
    expect(await failure(one(w.owner, `select undo_change($1)`, [await lastEvent(w.companyId, 'agent_connections')]))).toBe('not_reversible');
    void as;
  });
});
