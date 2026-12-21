// The web desk's export check: the owner, signed in directly, can read the
// company summary that an import must reproduce. Agents and strangers can't.
import { afterAll, describe, expect, it } from 'vitest';
import { failure, makeUser, one, pool, world } from './helpers.ts';

afterAll(() => pool.end());

const summary = (caller: Parameters<typeof one>[0], company: string) =>
  one<{ owner_company_summary: unknown }>(caller, `select owner_company_summary($1)`, [company]).then((r) => r.owner_company_summary);

describe('owner_company_summary', () => {
  it('gives the owner the same value as company_summary', async () => {
    const w = await world();
    const mine = await summary(w.owner, w.companyId);
    const direct = (await one<{ company_summary: unknown }>('service', `select company_summary($1)`, [w.companyId])).company_summary;
    expect(mine).toEqual(direct);
  });

  it('refuses an agent at money, an agent at look, and another company’s member', async () => {
    const w = await world();
    expect(await failure(summary(await w.connect('money'), w.companyId))).toBe('not_allowed');
    expect(await failure(summary(await w.connect('look'), w.companyId))).toBe('not_allowed');
    expect(await failure(summary({ userId: await makeUser('stranger') }, w.companyId))).toBe('not_allowed');
  });

  it('is not executable by anon', async () => {
    const has = await one<{ ok: boolean }>('postgres', `select has_function_privilege('anon', 'public.owner_company_summary(uuid)', 'execute') as ok`);
    expect(has.ok).toBe(false);
  });
});
