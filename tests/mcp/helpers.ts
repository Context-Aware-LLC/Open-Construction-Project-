// Drives the MCP endpoint the way a real agent does: register an OAuth
// client, send the owner through the consent step (which records the level
// they picked), exchange the code for a token, then speak MCP over HTTP.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { Ctx } from '../../packages/client/src/index.ts';

// The local stack, or a throwaway hosted project when SUPABASE_URL,
// SUPABASE_PUBLISHABLE_KEY and SUPABASE_SERVICE_KEY are set. Never a server
// with real books: the tests add owners and companies and leave them there.
function server(): Record<string, string> {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_KEY } = process.env;
  if (SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && SUPABASE_SERVICE_KEY) {
    return { API_URL: SUPABASE_URL, PUBLISHABLE_KEY: SUPABASE_PUBLISHABLE_KEY, SECRET_KEY: SUPABASE_SERVICE_KEY };
  }
  const cli = join(dirname(createRequire(import.meta.url).resolve('supabase/package.json')), 'dist', 'supabase.js');
  return JSON.parse(execFileSync(process.execPath, [cli, 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
}
const status = server();

export const API = status.API_URL!;
export const MCP_URL = `${API}/functions/v1/mcp`;
export const publishable = status.PUBLISHABLE_KEY!;
const secret = status.SECRET_KEY!;
// For tests that drive the CLI's export, which takes the service key.
export const serviceKey = secret;
const REDIRECT = 'http://localhost:9999/callback';

async function json(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

export interface Owner {
  email: string;
  token: string;
  userId: string;
  companyId: string;
}

// A fresh owner with a company, signed in to the first-party app.
export async function owner(company = 'Test Co'): Promise<Owner> {
  const email = `owner-${randomUUID().slice(0, 8)}@example.test`;
  const password = randomUUID();
  const created = await json(
    await fetch(`${API}/auth/v1/admin/users`, {
      method: 'POST',
      headers: { apikey: secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true }),
    })
  );
  const session = await json(
    await fetch(`${API}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: publishable, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
  );
  const companyId = await rest(session.access_token, 'rpc/create_company', { p_name: company, p_currency: 'USD', p_time_zone: 'America/Los_Angeles' });
  return { email, token: session.access_token, userId: created.id, companyId };
}

// The owner's own session, as the web desk holds it: what packages/client reads
// and writes through.
export async function deskCtx(o: Owner, now = new Date()): Promise<Ctx> {
  const db = createClient(API, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${o.token}` } },
  });
  const { data, error } = await db.rpc('agent_context');
  if (error) throw new Error(error.message);
  return { db, company: data.companies.find((c: { company_id: string }) => c.company_id === o.companyId), userId: data.user_id, now, server: { url: API, key: publishable, token: async () => o.token } };
}

// A PostgREST call with someone's token; throws on refusal.
export async function rest(token: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<any> {
  const res = await fetch(`${API}/rest/v1/${path}`, {
    method,
    headers: { apikey: publishable, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = await json(res);
  if (!res.ok) throw Object.assign(new Error(out?.message ?? `HTTP ${res.status}`), { status: res.status, body: out });
  return out;
}

export interface Agent {
  token: string;
  clientId: string;
  connectionId: string;
  list(): Promise<string[]>;
  call(name: string, args?: Record<string, unknown>): Promise<any>;
  // A refused call: the error object the tool returned.
  refuse(name: string, args?: Record<string, unknown>): Promise<{ error: string; message: string; hint?: string }>;
  raw(body: unknown): Promise<Response>;
}

// The whole connect flow, with the owner choosing `level` on the consent page.
export async function connect(o: Owner, level: 'look' | 'paperwork' | 'money', name = 'Test Agent'): Promise<Agent> {
  const client = await json(
    await fetch(`${API}/auth/v1/oauth/clients/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
    })
  );
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: MCP_URL });
  const authorize = await fetch(`${API}/auth/v1/oauth/authorize?${q}`, { redirect: 'manual' });
  const consentUrl = new URL(authorize.headers.get('location')!);
  const authorizationId = consentUrl.searchParams.get('authorization_id')!;

  // What the consent page does once the owner picks a level and approves.
  const ownerHeaders = { apikey: publishable, Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/json' };
  const details = await json(await fetch(`${API}/auth/v1/oauth/authorizations/${authorizationId}`, { headers: ownerHeaders }));
  const connectionId = await rest(o.token, 'rpc/connect_agent', { p_company: o.companyId, p_client_id: details.client.id, p_client_name: details.client.name, p_level: level });
  const approved = await json(
    await fetch(`${API}/auth/v1/oauth/authorizations/${authorizationId}/consent`, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ action: 'approve' }) })
  );
  const code = new URL(approved.redirect_url).searchParams.get('code')!;
  const token = await json(
    await fetch(`${API}/auth/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier }),
    })
  );
  return agent(token.access_token, client.client_id, connectionId);
}

let rpcId = 0;

export function agent(token: string, clientId = '', connectionId = ''): Agent {
  const raw = (body: unknown) =>
    fetch(MCP_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify(body),
    });
  const rpc = async (method: string, params?: unknown) => {
    const res = await raw({ jsonrpc: '2.0', id: ++rpcId, method, params });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${text}`), { status: res.status });
    // Streamable HTTP answers with one SSE message, or plain JSON.
    const payload = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data:'))!.slice(5);
    const msg = JSON.parse(payload);
    if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
    return msg.result;
  };
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await rpc('tools/call', { name, arguments: args });
    return { isError: !!result.isError, body: JSON.parse(result.content[0].text) };
  };
  return {
    token,
    clientId,
    connectionId,
    raw,
    async list() {
      return (await rpc('tools/list')).tools.map((t: { name: string }) => t.name).sort();
    },
    async call(name, args) {
      const r = await callTool(name, args);
      if (r.isError) throw new Error(`${name} refused: ${JSON.stringify(r.body)}`);
      return r.body;
    },
    async refuse(name, args) {
      const r = await callTool(name, args);
      if (!r.isError) throw new Error(`${name} was expected to be refused but returned ${JSON.stringify(r.body).slice(0, 300)}`);
      return r.body;
    },
  };
}

// A PostgREST call as the server itself, for rows no session may write.
export async function service(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<any> {
  const res = await fetch(`${API}/rest/v1/${path}`, {
    method,
    headers: { apikey: secret, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = await json(res);
  if (!res.ok) throw new Error(out?.message ?? `HTTP ${res.status}`);
  return out;
}

// Someone else who works for the company. Returns their user id.
export async function addMember(o: Owner, displayName: string): Promise<string> {
  const user = await json(
    await fetch(`${API}/auth/v1/admin/users`, {
      method: 'POST',
      headers: { apikey: secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `member-${randomUUID().slice(0, 8)}@example.test`, password: randomUUID(), email_confirm: true }),
    })
  );
  await service('memberships', { company_id: o.companyId, user_id: user.id, role: 'employee', display_name: displayName });
  return user.id;
}
