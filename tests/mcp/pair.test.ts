// Pairing a phone: the owner mints a one-time token, the phone hands it to
// the pair function and comes back signed in as the owner.
import { describe, expect, it } from 'vitest';
import { API, owner, rest } from './helpers.ts';

const PAIR = `${API}/functions/v1/pair`;
const pair = (body: unknown) => fetch(PAIR, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('pairing a phone', () => {
  it('signs the phone in as the owner', async () => {
    const o = await owner();
    const token = await rest(o.token, 'rpc/create_pairing_token', { p_company: o.companyId });
    const res = await pair({ token });
    expect(res.status).toBe(200);
    const session = await res.json();
    expect(session).toMatchObject({ user_id: o.userId, company_id: o.companyId });
    expect(session.refresh_token).toEqual(expect.any(String));
    expect(await rest(session.access_token, 'companies?select=id')).toEqual([{ id: o.companyId }]);
  });

  it('a token works once', async () => {
    const o = await owner();
    const token = await rest(o.token, 'rpc/create_pairing_token', { p_company: o.companyId });
    expect((await pair({ token })).status).toBe(200);
    const again = await pair({ token });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'pairing_invalid' });
  });

  it('refuses garbage and other methods', async () => {
    const res = await pair({ token: 'nope' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('pairing_invalid');
    expect((await pair('not an object')).status).toBe(400);
    expect((await fetch(PAIR)).status).toBe(405);
  });
});
