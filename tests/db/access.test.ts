import { afterAll, describe, expect, it } from 'vitest';
import { as, failure, finishedPunch, makeUser, one, pool, rows, world } from './helpers.ts';

afterAll(() => pool.end());

describe('tenancy', () => {
  it('a member of one company sees nothing of another', async () => {
    const a = await world();
    const b = await world();
    expect(await rows(a.owner, `select id from customers where company_id = $1`, [b.companyId])).toEqual([]);
    expect(await rows(a.owner, `select id from jobs where id = $1`, [b.jobId])).toEqual([]);
    expect(await rows(a.owner, `select id from companies where id = $1`, [b.companyId])).toEqual([]);
  });

  it('refuses writes into another company', async () => {
    const a = await world();
    const b = await world();
    expect(await failure(one(a.owner, `insert into customers (company_id, name) values ($1, 'Intruder')`, [b.companyId]))).toMatch(
      /row-level security/
    );
    const updated = await rows(a.owner, `update jobs set name = 'Hijacked' where id = $1 returning id`, [b.jobId]);
    expect(updated).toEqual([]);
  });

  it('refuses a reference to another company’s record, even with its id', async () => {
    const a = await world();
    const b = await world();
    // A job in company A pointing at company B's customer.
    expect(await failure(one(a.owner, `insert into jobs (company_id, customer_id, name) values ($1, $2, 'X')`, [a.companyId, b.customerId]))).toMatch(
      /foreign key/
    );
  });

  it('a signed-out request reads nothing', async () => {
    await world();
    const client = await pool.connect();
    try {
      await client.query('begin; set local role anon');
      expect(await failure(client.query('select * from customers'))).toMatch(/permission denied/);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});

describe('agent permission levels', () => {
  it('look: reads everything, writes nothing', async () => {
    const w = await world();
    const agent = await w.connect('look');
    expect(await rows(agent, `select name from customers where company_id = $1`, [w.companyId])).toEqual([{ name: 'Henderson' }]);
    expect(await failure(one(agent, `insert into customers (company_id, name) values ($1, 'New')`, [w.companyId]))).toMatch(/row-level security/);
    expect(await rows(agent, `update jobs set name = 'Renamed' where id = $1 returning id`, [w.jobId])).toEqual([]);
    expect((await one<{ my_access: string }>(agent, `select public.my_access($1)`, [w.companyId])).my_access).toBe('look');
  });

  it('paperwork: creates and edits records and drafts, but cannot delete or settle', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    const { id } = await one<{ id: string }>(agent, `insert into customers (company_id, name) values ($1, 'Agent-made') returning id`, [w.companyId]);
    await one(agent, `update customers set phone = '555-0100' where id = $1`, [id]);
    const punchId = await finishedPunch(agent, w.companyId, w.jobId);
    const { id: invoiceId } = await one<{ id: string }>(agent, `insert into invoices (company_id, job_id) values ($1, $2) returning id`, [w.companyId, w.jobId]);
    await one(agent, `insert into invoice_lines (company_id, invoice_id, type, punch_id, description, amount, hours) values ($1, $2, 'punch', $3, 'Labor', 375, 7.5)`, [
      w.companyId,
      invoiceId,
      punchId,
    ]);
    await one(agent, `update invoices set subtotal = 375, total = 375 where id = $1`, [invoiceId]);

    // Deleting is 'money'.
    expect(await rows(agent, `delete from customers where id = $1 returning id`, [id])).toEqual([]);
    // So is issuing.
    expect(await failure(one(agent, `update invoices set status = 'sent' where id = $1`, [invoiceId]))).toBe('permission_level');
    // And marking unbilled work paid on the spot.
    const cashPunch = await finishedPunch(agent, w.companyId, w.jobId);
    expect(await failure(one(agent, `update punches set billing_status = 'paid' where id = $1`, [cashPunch]))).toBe('permission_level');
  });

  it('money: issues, settles, voids and deletes', async () => {
    const w = await world();
    const agent = await w.connect('money');
    const punchId = await finishedPunch(agent, w.companyId, w.jobId);
    const { id: invoiceId } = await one<{ id: string }>(agent, `insert into invoices (company_id, job_id) values ($1, $2) returning id`, [w.companyId, w.jobId]);
    await one(agent, `insert into invoice_lines (company_id, invoice_id, type, punch_id, description, amount, hours) values ($1, $2, 'punch', $3, 'Labor', 375, 7.5)`, [
      w.companyId,
      invoiceId,
      punchId,
    ]);
    await one(agent, `update invoices set subtotal = 375, total = 375 where id = $1`, [invoiceId]);
    const sent = await one<{ number: number; status: string }>(agent, `update invoices set status = 'sent' where id = $1 returning number, status`, [invoiceId]);
    expect(sent).toEqual({ number: 1, status: 'sent' });
    await one(agent, `update invoices set status = 'paid' where id = $1`, [invoiceId]);
    const { id: spare } = await one<{ id: string }>(agent, `insert into customers (company_id, name) values ($1, 'Spare') returning id`, [w.companyId]);
    expect(await rows(agent, `delete from customers where id = $1 returning id`, [spare])).toHaveLength(1);
  });

  it('revoking a connection cuts it off on its very next request', async () => {
    const w = await world();
    const agent = await w.connect('money');
    expect(await rows(agent, `select id from customers where company_id = $1`, [w.companyId])).toHaveLength(1);
    await one(w.owner, `update agent_connections set revoked_at = now() where client_id = $1`, [agent.clientId]);
    expect(await rows(agent, `select id from customers where company_id = $1`, [w.companyId])).toEqual([]);
    expect((await one<{ my_access: string }>(agent, `select public.my_access($1)`, [w.companyId])).my_access).toBe('none');
  });

  it('lowering a level takes effect immediately', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    await one(agent, `insert into customers (company_id, name) values ($1, 'Before')`, [w.companyId]);
    await one(w.owner, `update agent_connections set level = 'look' where client_id = $1`, [agent.clientId]);
    expect(await failure(one(agent, `insert into customers (company_id, name) values ($1, 'After')`, [w.companyId]))).toMatch(/row-level security/);
  });

  it('an OAuth client the owner never connected sees nothing', async () => {
    const w = await world();
    const stranger = { userId: w.owner.userId, clientId: 'never-connected' };
    expect(await rows(stranger, `select id from customers where company_id = $1`, [w.companyId])).toEqual([]);
  });

  it('an agent cannot grant itself or anyone a level', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    expect(await rows(agent, `update agent_connections set level = 'money' where client_id = $1 returning id`, [agent.clientId])).toEqual([]);
    expect(
      await failure(
        one(agent, `insert into agent_connections (company_id, user_id, client_id, level) values ($1, $2, 'other', 'money')`, [w.companyId, w.owner.userId])
      )
    ).toMatch(/row-level security/);
    expect(await failure(one(agent, `select public.create_company('Mine')`))).toBe('not_allowed');
  });

  it('an agent never outranks the member it acts for', async () => {
    const w = await world();
    const employee = await makeUser('employee');
    await one('postgres', `insert into memberships (company_id, user_id, role) values ($1, $2, 'employee')`, [w.companyId, employee]);
    await one('postgres', `insert into agent_connections (company_id, user_id, client_id, level) values ($1, $2, 'emp-agent', 'money')`, [
      w.companyId,
      employee,
    ]);
    const agent = { userId: employee, clientId: 'emp-agent' };
    expect((await one<{ my_access: string }>(agent, `select public.my_access($1)`, [w.companyId])).my_access).toBe('paperwork');
  });

  it('agents never see devices or pairing tokens', async () => {
    const w = await world();
    await one(w.owner, `insert into devices (company_id, relay_device_id, relay_secret) values ($1, 'dev-1', 'secret')`, [w.companyId]);
    const agent = await w.connect('money');
    expect(await rows(agent, `select * from devices`)).toEqual([]);
    expect(await rows(w.owner, `select relay_device_id from devices where company_id = $1`, [w.companyId])).toEqual([{ relay_device_id: 'dev-1' }]);
    await as(w.owner, async () => undefined);
  });
});
