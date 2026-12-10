import { afterAll, describe, expect, it } from 'vitest';
import { failure, one, pool, rows, world } from './helpers.ts';

afterAll(() => pool.end());

describe('audit trail', () => {
  it('records which agent connection made a change, with the row before and after', async () => {
    const w = await world();
    const agent = await w.connect('paperwork', 'claude-test');
    const { id } = await one<{ id: string }>(agent, `insert into customers (company_id, name) values ($1, 'Ramirez') returning id`, [w.companyId]);
    await one(agent, `update customers set phone = '555-0199' where id = $1`, [id]);
    const events = await rows<{ source: string; action: string; client_id: string; connection_id: string | null; before: { phone: string | null } | null; after: { phone: string | null } }>(
      w.owner,
      `select source, action, client_id, connection_id, before, after from audit_events where record_id = $1 order by id`,
      [id]
    );
    expect(events.map((e) => [e.source, e.action, e.client_id])).toEqual([
      ['agent', 'insert', 'claude-test'],
      ['agent', 'update', 'claude-test'],
    ]);
    expect(events[0]!.connection_id).not.toBeNull();
    expect(events[1]!.before?.phone).toBeNull();
    expect(events[1]!.after.phone).toBe('555-0199');
    const { last_seen_at } = await one<{ last_seen_at: Date | null }>(w.owner, `select last_seen_at from agent_connections where client_id = 'claude-test'`);
    expect(last_seen_at).not.toBeNull();
  });

  it('marks the owner’s own changes as app changes', async () => {
    const w = await world();
    const events = await rows<{ source: string }>(w.owner, `select source from audit_events where record_id = $1`, [w.customerId]);
    expect(events).toEqual([{ source: 'app' }]);
  });

  it('history can’t be edited or deleted, even by the owner', async () => {
    const w = await world();
    expect(await rows(w.owner, `update audit_events set source = 'app' where company_id = $1 returning id`, [w.companyId])).toEqual([]);
    expect(await rows(w.owner, `delete from audit_events where company_id = $1 returning id`, [w.companyId])).toEqual([]);
    expect(await failure(one(w.owner, `insert into audit_events (company_id, source, table_name, action) values ($1, 'app', 'x', 'insert')`, [w.companyId]))).toMatch(
      /row-level security/
    );
  });
});
