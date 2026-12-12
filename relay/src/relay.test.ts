import { describe, expect, it } from 'vitest';
import { DAILY_CAP, decidePing, handle, MIN_INTERVAL_MS, REGISTERS_PER_HOUR, type Deps, type DeviceDoc, type PushMessage, type Store } from './relay.js';

const TOKEN = 'fcm-token_abc:DEF.123-xyz-long-enough';

function memoryStore(): Store & { docs: Map<string, DeviceDoc> } {
  const docs = new Map<string, DeviceDoc>();
  const counts = new Map<string, number>();
  return {
    docs,
    async get(id) {
      return docs.has(id) ? { ...docs.get(id)! } : null;
    },
    async create(id, doc) {
      docs.set(id, { ...doc });
    },
    async update(id, patch) {
      if (docs.has(id)) docs.set(id, { ...docs.get(id)!, ...patch });
    },
    async remove(id) {
      docs.delete(id);
    },
    async claimPing(id, now) {
      const doc = docs.get(id);
      if (!doc) return null;
      const { verdict, patch } = decidePing(doc, now);
      if (patch) docs.set(id, { ...doc, ...patch });
      return verdict;
    },
    async countAttempt(key, now, max) {
      const k = `${key}_${Math.floor(now / 3_600_000)}`;
      const n = counts.get(k) ?? 0;
      if (n >= max) return false;
      counts.set(k, n + 1);
      return true;
    },
  };
}

function setup(failWith?: string) {
  const store = memoryStore();
  const sent: { message: PushMessage; dryRun: boolean }[] = [];
  let clock = Date.UTC(2026, 11, 11, 12);
  const logs: [string, Record<string, unknown>][] = [];
  const state = { failWith };
  const deps: Deps = {
    store,
    messaging: {
      async send(message, dryRun) {
        if (state.failWith && !dryRun) throw Object.assign(new Error('x'), { code: state.failWith });
        sent.push({ message, dryRun: !!dryRun });
        return 'projects/p/messages/1';
      },
    },
    now: () => clock,
    log: (e, f) => logs.push([e, f]),
  };
  const call = (path: string, body: unknown, method = 'POST', ip = '1.2.3.4') => handle({ method, path, body, ip }, deps);
  const advance = (ms: number) => (clock += ms);
  return { store, sent, deps, call, advance, logs, state };
}

async function registered(t: ReturnType<typeof setup>, lang?: string) {
  const res = await t.call('/v1/register', { token: TOKEN, ...(lang ? { lang } : {}) });
  expect(res.status).toBe(201);
  return res.body as { device_id: string; secret: string };
}

describe('register', () => {
  it('dry-runs the token, stores only a hash of the secret, and returns the credentials', async () => {
    const t = setup();
    const { device_id, secret } = await registered(t, 'es');
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].dryRun).toBe(true);
    const doc = t.store.docs.get(device_id)!;
    expect(doc.token).toBe(TOKEN);
    expect(doc.lang).toBe('es');
    expect(JSON.stringify(doc)).not.toContain(secret);
  });

  it('refuses a token FCM rejects', async () => {
    const t = setup();
    t.deps.messaging.send = async () => {
      throw Object.assign(new Error('bad'), { code: 'messaging/invalid-argument' });
    };
    const res = await t.call('/v1/register', { token: TOKEN });
    expect(res).toEqual({ status: 400, body: { error: 'token_rejected' } });
    expect(t.store.docs.size).toBe(0);
  });

  it('says unavailable, not rejected, when FCM is down', async () => {
    const t = setup();
    t.deps.messaging.send = async () => {
      throw Object.assign(new Error('down'), { code: 'messaging/internal-error' });
    };
    expect((await t.call('/v1/register', { token: TOKEN })).status).toBe(503);
  });

  it('rejects malformed input', async () => {
    const t = setup();
    expect((await t.call('/v1/register', { token: 'short' })).status).toBe(400);
    expect((await t.call('/v1/register', { token: TOKEN, lang: 'fr' })).status).toBe(400);
    expect((await t.call('/v1/register', null)).status).toBe(400);
  });

  it('limits registrations per address per hour', async () => {
    const t = setup();
    for (let i = 0; i < REGISTERS_PER_HOUR; i++) expect((await t.call('/v1/register', { token: TOKEN })).status).toBe(201);
    expect((await t.call('/v1/register', { token: TOKEN })).status).toBe(429);
    expect((await t.call('/v1/register', { token: TOKEN }, 'POST', '5.6.7.8')).status).toBe(201);
    t.advance(3_600_000);
    expect((await t.call('/v1/register', { token: TOKEN })).status).toBe(201);
  });
});

describe('ping', () => {
  it('sends a content-free notification in the device language', async () => {
    const t = setup();
    const creds = await registered(t, 'es');
    const res = await t.call('/v1/ping', { ...creds, count: 3 });
    expect(res.status).toBe(202);
    const m = t.sent.at(-1)!;
    expect(m.dryRun).toBe(false);
    expect(m.message.token).toBe(TOKEN);
    expect(m.message.notification).toEqual({ title: 'Requiere tu atención', body: '3 asuntos te esperan.' });
    expect(m.message.android.notification.channelId).toBe('attention');
    expect(m.message.data).toEqual({ kind: 'attention', count: '3' });
    expect(t.store.docs.get(creds.device_id)!.lastDeliveredAt).not.toBeNull();
  });

  it('refuses a wrong secret and an unknown device the same way', async () => {
    const t = setup();
    const creds = await registered(t);
    const wrong = await t.call('/v1/ping', { device_id: creds.device_id, secret: 'A'.repeat(43), count: 1 });
    const unknown = await t.call('/v1/ping', { device_id: '00000000-0000-4000-8000-000000000000', secret: creds.secret, count: 1 });
    expect(wrong).toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect(unknown).toEqual(wrong);
    expect(t.sent).toHaveLength(1);
  });

  it('drops a second ping inside a minute and allows one after', async () => {
    const t = setup();
    const creds = await registered(t);
    expect((await t.call('/v1/ping', { ...creds, count: 1 })).status).toBe(202);
    expect(await t.call('/v1/ping', { ...creds, count: 2 })).toEqual({ status: 429, body: { error: 'too_soon' } });
    t.advance(MIN_INTERVAL_MS);
    expect((await t.call('/v1/ping', { ...creds, count: 2 })).status).toBe(202);
  });

  it('caps pings per day and resets the next day', async () => {
    const t = setup();
    const creds = await registered(t);
    for (let i = 0; i < DAILY_CAP; i++) {
      // Stay inside one UTC day: noon plus 100 minutes.
      expect((await t.call('/v1/ping', { ...creds, count: 1 })).status).toBe(202);
      t.advance(MIN_INTERVAL_MS);
    }
    expect(await t.call('/v1/ping', { ...creds, count: 1 })).toEqual({ status: 429, body: { error: 'daily_cap' } });
    t.advance(24 * 3_600_000);
    expect((await t.call('/v1/ping', { ...creds, count: 1 })).status).toBe(202);
  });

  it('forgets a device whose token FCM says is dead', async () => {
    const t = setup();
    const creds = await registered(t);
    t.state.failWith = 'messaging/registration-token-not-registered';
    expect(await t.call('/v1/ping', { ...creds, count: 1 })).toEqual({ status: 410, body: { error: 'device_gone' } });
    expect(t.store.docs.has(creds.device_id)).toBe(false);
  });

  it('keeps the device and records the error on a passing failure', async () => {
    const t = setup();
    const creds = await registered(t);
    t.state.failWith = 'messaging/server-unavailable';
    expect((await t.call('/v1/ping', { ...creds, count: 1 })).status).toBe(502);
    expect(t.store.docs.get(creds.device_id)!.lastError).toBe('messaging/server-unavailable');
  });

  it('shows 99 at most and rejects a count that is not a positive integer', async () => {
    const t = setup();
    const creds = await registered(t);
    expect((await t.call('/v1/ping', { ...creds, count: 0 })).status).toBe(400);
    expect((await t.call('/v1/ping', { ...creds, count: 1.5 })).status).toBe(400);
    expect((await t.call('/v1/ping', { ...creds, count: '2' })).status).toBe(400);
    await t.call('/v1/ping', { ...creds, count: 250 });
    expect(t.sent.at(-1)!.message.notification.body).toBe('99 items are waiting for you.');
  });
});

describe('update and revoke', () => {
  it('swaps in a rotated token after a dry run', async () => {
    const t = setup();
    const creds = await registered(t);
    const next = `${TOKEN}-rotated`;
    expect((await t.call('/v1/update', { ...creds, token: next, lang: 'es' })).status).toBe(204);
    expect(t.sent.at(-1)).toMatchObject({ dryRun: true, message: { token: next } });
    expect(t.store.docs.get(creds.device_id)).toMatchObject({ token: next, lang: 'es' });
  });

  it('revokes, after which the credentials stop working', async () => {
    const t = setup();
    const creds = await registered(t);
    expect((await t.call('/v1/revoke', creds)).status).toBe(204);
    expect((await t.call('/v1/ping', { ...creds, count: 1 })).status).toBe(401);
    expect((await t.call('/v1/revoke', creds)).status).toBe(401);
  });
});

describe('routing', () => {
  it('answers health, 404s unknown paths and 405s wrong methods', async () => {
    const t = setup();
    expect(await t.call('/v1/health', undefined, 'GET')).toEqual({ status: 200, body: { ok: true } });
    expect((await t.call('/v1/nope', {})).status).toBe(404);
    expect((await t.call('/v1/ping', {}, 'GET')).status).toBe(405);
    expect((await t.call('/v1/ping/', { count: 1 })).status).toBe(400);
  });
});
