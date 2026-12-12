// The phone relay: a self-hosted server can't hold the app's push
// credentials, so it asks this relay to wake the owner's phone. The relay
// knows a random device id, a hash of that device's secret, its FCM token and
// its language. Nothing about the business: a ping says only how many items
// are waiting, and the phone fetches them from its own server.
//
//   POST /v1/register {token, lang?}                   -> 201 {device_id, secret}
//   POST /v1/update   {device_id, secret, token?, lang?} -> 204
//   POST /v1/ping     {device_id, secret, count}       -> 202 | 429 | 410
//   POST /v1/revoke   {device_id, secret}              -> 204
//   GET  /v1/health                                    -> 200
//
// The phone registers, then hands the id and secret to its own server, which
// pings with them (private.ping_phones in the server's schema).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export type Lang = 'en' | 'es';

export interface DeviceDoc {
  token: string;
  lang: Lang;
  secretHash: string;
  createdAt: number;
  lastPingAt: number | null;
  /** UTC day the daily count belongs to, YYYY-MM-DD. */
  pingDay: string;
  pingsToday: number;
  lastDeliveredAt: number | null;
  lastError: string | null;
}

export type PingVerdict = 'ok' | 'too_soon' | 'daily_cap';

export interface Store {
  get(id: string): Promise<DeviceDoc | null>;
  create(id: string, doc: DeviceDoc): Promise<void>;
  update(id: string, patch: Partial<DeviceDoc>): Promise<void>;
  remove(id: string): Promise<void>;
  /** Runs decidePing and saves its patch atomically; null when the device is gone. */
  claimPing(id: string, now: number): Promise<PingVerdict | null>;
  /** Counts one attempt for key in the current hour; false once over max. */
  countAttempt(key: string, now: number, max: number): Promise<boolean>;
}

export interface PushMessage {
  token: string;
  notification: { title: string; body: string };
  android: {
    priority: 'high';
    collapseKey: string;
    notification: { channelId: string; tag: string };
  };
  data: Record<string, string>;
}

export interface Messaging {
  send(message: PushMessage, dryRun?: boolean): Promise<string>;
}

export interface Deps {
  store: Store;
  messaging: Messaging;
  now(): number;
  log(event: string, fields: Record<string, unknown>): void;
}

export interface Request {
  method: string;
  path: string;
  body: unknown;
  ip: string;
}

export interface Response {
  status: number;
  body?: Record<string, unknown>;
}

// A second ping inside a minute is the same news; the server's own schedule
// is every 15 minutes per item, so this only trims bursts.
export const MIN_INTERVAL_MS = 60_000;
export const DAILY_CAP = 100;
export const REGISTERS_PER_HOUR = 20;
// The Android channel the app creates for these.
export const CHANNEL = 'attention';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^[A-Za-z0-9_:.-]{20,4096}$/;

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');

export function decidePing(doc: DeviceDoc, now: number): { verdict: PingVerdict; patch?: Partial<DeviceDoc> } {
  if (doc.lastPingAt != null && now - doc.lastPingAt < MIN_INTERVAL_MS) return { verdict: 'too_soon' };
  const today = day(now);
  const count = doc.pingDay === today ? doc.pingsToday : 0;
  if (count >= DAILY_CAP) return { verdict: 'daily_cap' };
  return { verdict: 'ok', patch: { lastPingAt: now, pingDay: today, pingsToday: count + 1 } };
}

export function message(token: string, lang: Lang, count: number): PushMessage {
  const n = Math.min(count, 99);
  const text =
    lang === 'es'
      ? { title: 'Requiere tu atención', body: n === 1 ? '1 asunto te espera.' : `${n} asuntos te esperan.` }
      : { title: 'Needs your attention', body: n === 1 ? '1 item is waiting for you.' : `${n} items are waiting for you.` };
  return {
    token,
    notification: text,
    // One notification on the phone, replaced by the next, however many pings.
    android: { priority: 'high', collapseKey: CHANNEL, notification: { channelId: CHANNEL, tag: CHANNEL } },
    data: { kind: 'attention', count: String(n) },
  };
}

// FCM's answers for a token that will never work again.
const DEAD_TOKEN = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);
const codeOf = (err: unknown): string => String((err as { code?: unknown })?.code ?? (err as Error)?.message ?? err);

function obj(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function lang(v: unknown): Lang | undefined | false {
  if (v === undefined) return undefined;
  return v === 'en' || v === 'es' ? v : false;
}

// A dry run asks FCM whether the token is real without showing anything.
async function checkToken(deps: Deps, token: string, l: Lang): Promise<Response | null> {
  try {
    await deps.messaging.send(message(token, l, 1), true);
    return null;
  } catch (err) {
    const code = codeOf(err);
    if (DEAD_TOKEN.has(code)) return { status: 400, body: { error: 'token_rejected' } };
    deps.log('fcm_unavailable', { code, detail: String((err as Error)?.message ?? '').slice(0, 300) });
    return { status: 503, body: { error: 'push_unavailable' } };
  }
}

async function authenticate(deps: Deps, b: Record<string, unknown>): Promise<{ id: string; doc: DeviceDoc } | Response> {
  const id = b.device_id;
  const secret = b.secret;
  if (typeof id !== 'string' || !ID.test(id) || typeof secret !== 'string' || !SECRET.test(secret)) {
    return { status: 400, body: { error: 'bad_request' } };
  }
  const doc = await deps.store.get(id);
  const given = Buffer.from(hash(secret), 'hex');
  const known = Buffer.from(doc?.secretHash ?? '0'.repeat(64), 'hex');
  // Same answer for an unknown id and a wrong secret.
  if (!doc || given.length !== known.length || !timingSafeEqual(given, known)) {
    return { status: 401, body: { error: 'unauthorized' } };
  }
  return { id, doc };
}

async function register(deps: Deps, req: Request): Promise<Response> {
  const b = obj(req.body);
  const l = lang(b.lang);
  if (typeof b.token !== 'string' || !TOKEN.test(b.token) || l === false) return { status: 400, body: { error: 'bad_request' } };
  if (!(await deps.store.countAttempt(`register:${hash(req.ip)}`, deps.now(), REGISTERS_PER_HOUR))) {
    return { status: 429, body: { error: 'rate_limited' } };
  }
  const rejected = await checkToken(deps, b.token, l ?? 'en');
  if (rejected) return rejected;
  const id = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const now = deps.now();
  await deps.store.create(id, {
    token: b.token,
    lang: l ?? 'en',
    secretHash: hash(secret),
    createdAt: now,
    lastPingAt: null,
    pingDay: day(now),
    pingsToday: 0,
    lastDeliveredAt: null,
    lastError: null,
  });
  deps.log('register', { device: id.slice(0, 8) });
  return { status: 201, body: { device_id: id, secret } };
}

async function update(deps: Deps, req: Request): Promise<Response> {
  const b = obj(req.body);
  const auth = await authenticate(deps, b);
  if ('status' in auth) return auth;
  const l = lang(b.lang);
  if (l === false || (b.token !== undefined && (typeof b.token !== 'string' || !TOKEN.test(b.token)))) {
    return { status: 400, body: { error: 'bad_request' } };
  }
  const patch: Partial<DeviceDoc> = {};
  if (l) patch.lang = l;
  if (typeof b.token === 'string' && b.token !== auth.doc.token) {
    const rejected = await checkToken(deps, b.token, l ?? auth.doc.lang);
    if (rejected) return rejected;
    patch.token = b.token;
    patch.lastError = null;
  }
  if (Object.keys(patch).length) await deps.store.update(auth.id, patch);
  return { status: 204 };
}

async function ping(deps: Deps, req: Request): Promise<Response> {
  const b = obj(req.body);
  const count = b.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100_000) {
    return { status: 400, body: { error: 'bad_request' } };
  }
  const auth = await authenticate(deps, b);
  if ('status' in auth) return auth;
  const device = auth.id.slice(0, 8);
  const verdict = await deps.store.claimPing(auth.id, deps.now());
  if (verdict === null) return { status: 401, body: { error: 'unauthorized' } };
  if (verdict !== 'ok') {
    deps.log('ping', { device, outcome: verdict });
    return { status: 429, body: { error: verdict } };
  }
  try {
    await deps.messaging.send(message(auth.doc.token, auth.doc.lang, count));
  } catch (err) {
    const code = codeOf(err);
    if (DEAD_TOKEN.has(code)) {
      // The app was uninstalled or its token rotated without an update.
      await deps.store.remove(auth.id);
      deps.log('ping', { device, outcome: 'token_dead', code });
      return { status: 410, body: { error: 'device_gone' } };
    }
    await deps.store.update(auth.id, { lastError: code });
    deps.log('ping', { device, outcome: 'failed', code });
    return { status: 502, body: { error: 'push_failed' } };
  }
  await deps.store.update(auth.id, { lastDeliveredAt: deps.now(), lastError: null });
  deps.log('ping', { device, outcome: 'delivered' });
  return { status: 202, body: { delivered: true } };
}

async function revoke(deps: Deps, req: Request): Promise<Response> {
  const auth = await authenticate(deps, obj(req.body));
  if ('status' in auth) return auth;
  await deps.store.remove(auth.id);
  deps.log('revoke', { device: auth.id.slice(0, 8) });
  return { status: 204 };
}

const ROUTES: Record<string, (deps: Deps, req: Request) => Promise<Response>> = {
  '/v1/register': register,
  '/v1/update': update,
  '/v1/ping': ping,
  '/v1/revoke': revoke,
};

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const path = req.path.replace(/\/+$/, '');
  if (path === '/v1/health') return req.method === 'GET' ? { status: 200, body: { ok: true } } : { status: 405 };
  const route = ROUTES[path];
  if (!route) return { status: 404, body: { error: 'not_found' } };
  if (req.method !== 'POST') return { status: 405 };
  return route(deps, req);
}
