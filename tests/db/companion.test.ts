// What the phone companion needs from the database: app-only settings, a
// one-time pairing token, a change feed for its offline copy, and an
// owner-run import of a dataset moved from another backend.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { as, failure, makeUser, one, pool, rows, world, type Caller } from './helpers.ts';

afterAll(() => pool.end());

interface Sync {
  cursor: number;
  full: boolean;
  company: { id: string };
  memberships: { user_id: string }[];
  rows: Record<string, { id: string }[]>;
  gone: Record<string, string[]>;
}
const sync = async (caller: Caller, company: string, since: number | null = null) =>
  (await one<{ sync_changes: Sync }>(caller, `select sync_changes($1, $2)`, [company, since])).sync_changes;

describe('company settings', () => {
  it('put_settings stores, replaces and deletes keys', async () => {
    const w = await world();
    await one(w.owner, `select put_settings($1, $2)`, [w.companyId, { schedule: { morningStart: '08:00' } }]);
    await one(w.owner, `select put_settings($1, $2)`, [w.companyId, { schedule: { morningStart: '07:30' }, branding: { accent: '#123456' } }]);
    const out = await one<{ put_settings: { deleted: string[] } }>(w.owner, `select put_settings($1, $2)`, [w.companyId, { branding: null }]);
    expect(out.put_settings.deleted).toEqual(['branding']);
    const left = await rows<{ key: string; value: unknown }>(w.owner, `select key, value from company_settings where company_id = $1`, [w.companyId]);
    expect(left).toEqual([{ key: 'schedule', value: { morningStart: '07:30' } }]);
  });

  it('settings need money: an agent at paperwork is refused', async () => {
    const w = await world();
    const agent = await w.connect('paperwork');
    expect(await failure(one(agent, `select put_settings($1, $2)`, [w.companyId, { schedule: {} }]))).toMatch(/row-level security|permission_level/);
  });

  it('refuses a malformed key', async () => {
    const w = await world();
    expect(await failure(one(w.owner, `select put_settings($1, $2)`, [w.companyId, { 'Bad Key!': 1 }]))).toMatch(/check constraint|invalid/);
  });
});

describe('pairing a phone', () => {
  const mint = async (caller: Caller | 'service', company: string, ttl = 60) =>
    (await one<{ create_pairing_token: string }>(caller, `select create_pairing_token($1, $2)`, [company, ttl])).create_pairing_token;
  const redeem = (token: string) => one<{ company_id: string; user_id: string }>('service', `select * from redeem_pairing_token($1)`, [token]);

  it('the owner mints a token and the service redeems it once', async () => {
    const w = await world();
    const token = await mint(w.owner, w.companyId);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await redeem(token)).toEqual({ company_id: w.companyId, user_id: w.owner.userId });
    expect(await failure(redeem(token))).toBe('pairing_invalid');
  });

  it('the service (installer) can mint for a company', async () => {
    const w = await world();
    const token = await mint('service', w.companyId, 1440);
    expect((await redeem(token)).user_id).toBe(w.owner.userId);
  });

  it('an expired or unknown token is refused', async () => {
    const w = await world();
    const token = await mint(w.owner, w.companyId, 1);
    await one('postgres', `update pairing_tokens set expires_at = now() - interval '1 second' where company_id = $1`, [w.companyId]);
    expect(await failure(redeem(token))).toBe('pairing_invalid');
    expect(await failure(redeem('0'.repeat(64)))).toBe('pairing_invalid');
    expect(await failure(redeem('not a token'))).toBe('pairing_invalid');
  });

  it('an agent cannot mint, a stranger cannot mint, and no signed-in user can redeem', async () => {
    const w = await world();
    const agent = await w.connect('money');
    expect(await failure(mint(agent, w.companyId))).toBe('not_allowed');
    const stranger = { userId: await makeUser('stranger') };
    expect(await failure(mint(stranger, w.companyId))).toBe('not_allowed');
    const token = await mint(w.owner, w.companyId);
    expect(await failure(one(w.owner, `select * from redeem_pairing_token($1)`, [token]))).toMatch(/permission denied/);
  });

  it('only stores the token hash', async () => {
    const w = await world();
    const token = await mint(w.owner, w.companyId);
    const stored = await rows<{ token_hash: string }>('postgres', `select token_hash from pairing_tokens where company_id = $1`, [w.companyId]);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toBe(token);
  });
});

describe('the change feed', () => {
  it('a full sync returns every synced table, the company and a cursor', async () => {
    const w = await world();
    const s = await sync(w.owner, w.companyId);
    expect(s.full).toBe(true);
    expect(typeof s.cursor).toBe('number');
    expect(s.company.id).toBe(w.companyId);
    expect(s.memberships.map((m) => m.user_id)).toEqual([w.owner.userId]);
    expect(s.rows.jobs!.map((j) => j.id)).toEqual([w.jobId]);
    expect(s.rows.customers!.map((c) => c.id)).toEqual([w.customerId]);
    expect(s.rows).toHaveProperty('company_settings');
  });

  it('a sync since a cursor returns only what changed, and deletes as gone', async () => {
    const w = await world();
    const first = await sync(w.owner, w.companyId);
    const { id: temp } = await one<{ id: string }>(w.owner, `insert into customers (company_id, name) values ($1, 'Temp') returning id`, [w.companyId]);
    await one(w.owner, `delete from customers where id = $1`, [temp]);
    await one(w.owner, `update jobs set name = 'Kitchen remodel' where id = $1`, [w.jobId]);

    const next = await sync(w.owner, w.companyId, first.cursor);
    expect(next.full).toBe(false);
    expect(next.rows.jobs).toEqual([expect.objectContaining({ id: w.jobId, name: 'Kitchen remodel' })]);
    expect(next.rows.customers ?? []).toEqual([]);
    expect(next.gone.customers).toEqual([temp]);

    const quiet = await sync(w.owner, w.companyId, next.cursor);
    expect(Object.values(quiet.rows).flat()).toEqual([]);
  });

  it('brings attention items as they are raised and resolved', async () => {
    const w = await world();
    const first = await sync(w.owner, w.companyId);
    const { id } = await one<{ id: string }>('postgres', `insert into attention_items (company_id, kind, title) values ($1, 'booking', 'Call back') returning id`, [w.companyId]);

    const raised = await sync(w.owner, w.companyId, first.cursor);
    expect(raised.rows.attention_items).toEqual([expect.objectContaining({ id, resolved_at: null })]);

    const quiet = await sync(w.owner, w.companyId, raised.cursor);
    expect(quiet.rows.attention_items ?? []).toEqual([]);

    await one(w.owner, `select acknowledge_attention($1, true)`, [id]);
    const done = await sync(w.owner, w.companyId, quiet.cursor);
    expect(done.rows.attention_items).toEqual([expect.objectContaining({ id, resolved_at: expect.any(String) })]);
  });

  it('never skips a transaction that commits after a sync', async () => {
    const w = await world();
    const start = await sync(w.owner, w.companyId);

    // A slow writer opens its transaction first and commits last.
    const slow = await pool.connect();
    try {
      await slow.query('begin');
      await slow.query('set local role authenticated');
      await slow.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: w.owner.userId, role: 'authenticated' })]);
      const late = (await slow.query(`insert into customers (company_id, name) values ($1, 'Late') returning id`, [w.companyId])).rows[0].id as string;

      const { id: quick } = await one<{ id: string }>(w.owner, `insert into customers (company_id, name) values ($1, 'Quick') returning id`, [w.companyId]);
      const mid = await sync(w.owner, w.companyId, start.cursor);
      const seen = (mid.rows.customers ?? []).map((c) => c.id);
      expect(seen).not.toContain(late);

      await slow.query('commit');
      const after = await sync(w.owner, w.companyId, mid.cursor);
      const all = [...seen, ...(after.rows.customers ?? []).map((c) => c.id)];
      expect(all).toContain(quick);
      expect(all).toContain(late);
    } finally {
      slow.release();
    }
  });

  it('shows nothing of a company the caller does not belong to', async () => {
    const w = await world();
    const other = await world();
    const s = await sync(other.owner, w.companyId);
    expect(Object.values(s.rows).flat()).toEqual([]);
    expect(s.company).toBeNull();
  });
});

describe('importing a moved dataset', () => {
  const emptyCompany = async () => {
    const userId = await makeUser('owner');
    const owner: Caller = { userId };
    const { create_company: companyId } = await one<{ create_company: string }>(owner, `select public.create_company('Moved Co', 'USD', 'America/Los_Angeles')`);
    return { owner, companyId };
  };
  // Bundle rows carry every column as stored, as an export writes them.
  const bundle = () => {
    const at = { created_at: '2026-01-05T16:00:00Z', updated_at: '2026-01-05T16:00:00Z' };
    const customer = randomUUID();
    return {
      customers: [{ id: customer, name: 'Henderson', ...at }],
      jobs: [
        {
          id: randomUUID(),
          customer_id: customer,
          name: 'Kitchen',
          address: '',
          geofence_radius: 150,
          status: 'active',
          system: false,
          auto_clock_in: true,
          auto_clock_out: true,
          ...at,
        },
      ],
      company_settings: [{ id: randomUUID(), key: 'schedule', value: { morningStart: '08:00' }, ...at }],
    };
  };
  const expected = async (company: string) => {
    // What the summary will be once the bundle lands: the empty company's, plus the rows.
    const { company_summary: s } = await one<{ company_summary: { counts: Record<string, number> } }>('service', `select company_summary($1)`, [company]);
    return { ...s, counts: { ...s.counts, customers: 1, jobs: 1, company_settings: 1 } };
  };

  it('the owner imports into an empty company; a second import is refused', async () => {
    const { owner, companyId } = await emptyCompany();
    const data = bundle();
    const out = await one<{ import_own_bundle: { matches: boolean } }>(owner, `select import_own_bundle($1, $2, $3, $4)`, [
      companyId,
      { name: 'Moved Co', invoice_sequence: 41 },
      data,
      await expected(companyId),
    ]);
    expect(out.import_own_bundle.matches).toBe(true);
    expect(await rows(owner, `select name from customers where company_id = $1`, [companyId])).toEqual([{ name: 'Henderson' }]);
    expect(await failure(one(owner, `select import_own_bundle($1, '{}', $2, '{}')`, [companyId, bundle()]))).toBe('not_empty');
  });

  it('a dry run leaves nothing behind', async () => {
    const { owner, companyId } = await emptyCompany();
    const out = await one<{ import_own_bundle: { dry_run: boolean } }>(owner, `select import_own_bundle($1, '{}', $2, $3, true)`, [
      companyId,
      bundle(),
      await expected(companyId),
    ]);
    expect(out.import_own_bundle.dry_run).toBe(true);
    expect(await rows(owner, `select id from customers where company_id = $1`, [companyId])).toEqual([]);
  });

  it('an agent or a non-owner cannot import', async () => {
    const w = await world();
    const agent = await w.connect('money');
    expect(await failure(one(agent, `select import_own_bundle($1, '{}', '{}', '{}')`, [w.companyId]))).toBe('not_allowed');
    const stranger = { userId: await makeUser('stranger') };
    expect(await failure(one(stranger, `select import_own_bundle($1, '{}', '{}', '{}')`, [w.companyId]))).toBe('not_allowed');
  });

  it('a summary mismatch rolls everything back', async () => {
    const { owner, companyId } = await emptyCompany();
    const wrong = { ...(await expected(companyId)), counts: { customers: 99 } };
    expect(await failure(one(owner, `select import_own_bundle($1, '{}', $2, $3)`, [companyId, bundle(), wrong]))).toBe('verify_failed');
    expect(await rows(owner, `select id from customers where company_id = $1`, [companyId])).toEqual([]);
  });
});
