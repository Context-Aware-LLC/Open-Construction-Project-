// Runs SQL as a particular caller against a local Supabase database, the way
// PostgREST does: switch to the `authenticated` role and set the JWT claims
// for the transaction. Each `as()` call is its own transaction, committed, so
// tests exercise the real triggers and policies end to end.
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

export const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });

export interface Caller {
  userId: string;
  // Present when the request comes through an outside agent's OAuth client.
  clientId?: string;
}

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export async function as<R>(caller: Caller | 'service' | 'postgres', fn: (q: Query) => Promise<R>): Promise<R> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (caller === 'service') {
      await client.query('set local role service_role');
    } else if (caller !== 'postgres') {
      const claims = {
        sub: caller.userId,
        role: 'authenticated',
        aud: 'authenticated',
        ...(caller.clientId ? { client_id: caller.clientId } : {}),
      };
      await client.query('set local role authenticated');
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    }
    const q: Query = async (sql, params) => (await client.query(sql, params)).rows;
    const result = await fn(q);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T = Record<string, unknown>>(caller: Caller | 'service' | 'postgres', sql: string, params?: unknown[]): Promise<T> {
  const rows = await as(caller, (q) => q<T>(sql, params));
  return rows[0] as T;
}

export async function rows<T = Record<string, unknown>>(caller: Caller | 'service' | 'postgres', sql: string, params?: unknown[]): Promise<T[]> {
  return as(caller, (q) => q<T>(sql, params));
}

// The machine-readable code a trigger raised (its message), or null.
export async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    const e = err as { message?: string; code?: string };
    return e.message ?? String(err);
  }
  throw new Error('expected the database to refuse, but it accepted');
}

export async function makeUser(label = 'user'): Promise<string> {
  const id = randomUUID();
  await one('postgres', `insert into auth.users (id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated') returning id`, [
    id,
    `${label}-${id.slice(0, 8)}@example.test`,
  ]);
  return id;
}

export interface World {
  owner: Caller;
  companyId: string;
  customerId: string;
  jobId: string;
  connect(level: 'look' | 'paperwork' | 'money', clientId?: string): Promise<Caller>;
}

// A fresh owner, company, customer and job, made through the same paths a
// real install uses.
export async function world(): Promise<World> {
  const userId = await makeUser('owner');
  const owner: Caller = { userId };
  const { create_company: companyId } = await one<{ create_company: string }>(owner, `select public.create_company('Test Co', 'USD', 'America/Los_Angeles')`);
  const { id: customerId } = await one<{ id: string }>(owner, `insert into customers (company_id, name) values ($1, 'Henderson') returning id`, [companyId]);
  const { id: jobId } = await one<{ id: string }>(owner, `insert into jobs (company_id, customer_id, name, hourly_rate) values ($1, $2, 'Kitchen', 50) returning id`, [
    companyId,
    customerId,
  ]);
  return {
    owner,
    companyId,
    customerId,
    jobId,
    async connect(level, clientId = `client-${randomUUID()}`) {
      await one(owner, `insert into agent_connections (company_id, user_id, client_id, client_name, level) values ($1, $2, $3, 'Test agent', $4)`, [
        companyId,
        userId,
        clientId,
        level,
      ]);
      return { userId, clientId };
    },
  };
}

// A finished punch: 08:00-16:00 with a 30-minute break = 7.5 h.
export async function finishedPunch(caller: Caller, companyId: string, jobId: string): Promise<string> {
  return as(caller, async (q) => {
    const [p] = await q<{ id: string }>(
      `insert into punches (company_id, job_id, start_at, end_at, status) values ($1, $2, '2026-12-01T16:00:00Z', '2026-12-02T00:00:00Z', 'clocked-out') returning id`,
      [companyId, jobId]
    );
    await q(`insert into breaks (company_id, punch_id, start_at, end_at) values ($1, $2, '2026-12-01T20:00:00Z', '2026-12-01T20:30:00Z')`, [companyId, p!.id]);
    return p!.id;
  });
}

export async function draftInvoiceWithPunch(caller: Caller, w: World, punchId: string, amount = 375): Promise<string> {
  return as(caller, async (q) => {
    const [inv] = await q<{ id: string }>(`insert into invoices (company_id, job_id) values ($1, $2) returning id`, [w.companyId, w.jobId]);
    await q(
      `insert into invoice_lines (company_id, invoice_id, type, punch_id, description, amount, hours) values ($1, $2, 'punch', $3, 'Labor', $4, 7.5)`,
      [w.companyId, inv!.id, punchId, amount]
    );
    await q(`update invoices set subtotal = $2, total = $2 where id = $1`, [inv!.id, amount]);
    return inv!.id;
  });
}
