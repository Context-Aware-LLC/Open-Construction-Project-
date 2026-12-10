#!/usr/bin/env node
// Installs the server into a Supabase project and proves it works. Written for
// an agent to run, start to finish; see docs/INSTALL-FOR-AGENTS.md.
//
//   node installer/install.mjs --target cloud  --project-ref <ref> --owner-email <email> --company "<name>" [--currency USD] [--time-zone America/Los_Angeles]
//   node installer/install.mjs --target db-url --api-url <url> --owner-email <email> --company "<name>"   (Docker / any Postgres; needs SUPABASE_DB_URL)
//   node installer/install.mjs --target local  --owner-email <email> --company "<name>"                  (the CLI's local stack, for development)
//   node installer/install.mjs --check-only ...   (health check an existing install; changes nothing)
//
// Secrets come from the environment and are never printed or written to disk:
//   SUPABASE_ACCESS_TOKEN  cloud: a personal access token (the one human step)
//   SUPABASE_SERVICE_KEY   cloud/db-url: the project's secret (service role) key
//   SUPABASE_DB_URL        db-url: postgres connection string
//
// Every step prints one JSON line {step, ok, ...}; the last line is the summary
// the agent reports back. Exit code 0 only when every check passed.
import { execFileSync, execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const target = arg('target', 'cloud');
const checkOnly = flag('check-only');
const ownerEmail = arg('owner-email');
const companyName = arg('company');
const currency = arg('currency', 'USD');
const timeZone = arg('time-zone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');

function log(step, ok, extra = {}) {
  console.log(JSON.stringify({ step, ok, ...extra }));
}

class InstallError extends Error {}

function fail(step, message, hint) {
  log(step, false, { error: message, ...(hint ? { hint } : {}) });
  throw new InstallError(message);
}

// The repo's own Supabase CLI (after pnpm install), run with this Node.
// npx would find the same package and run it through pnpm's shim, which
// breaks on Windows.
function localCli() {
  try {
    const pkg = createRequire(import.meta.url).resolve('supabase/package.json');
    return join(dirname(pkg), 'dist', 'supabase.js');
  } catch {
    return null;
  }
}

// Runs the Supabase CLI: the repo's copy if installed, otherwise through npx,
// so nothing has to be installed globally. Output is captured, never echoed:
// it can contain keys.
function supabase(cliArgs, env = {}) {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } };
  const cli = localCli();
  if (cli) return execFileSync(process.execPath, [cli, ...cliArgs], options);
  const all = ['-y', 'supabase@latest', ...cliArgs];
  if (process.platform !== 'win32') return execFileSync('npx', all, options);
  // npx is a .cmd on Windows, which only runs through a shell: quote each
  // argument so a connection string's & or a space can't split it.
  const quote = (a) => (/^[\w@./:=-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  return execSync(['npx', ...all].map(quote).join(' '), options);
}

async function http(cfg, method, path, body) {
  const headers = { apikey: cfg.serviceKey, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  if (cfg.serviceKey.startsWith('eyJ')) headers.Authorization = `Bearer ${cfg.serviceKey}`;
  const res = await fetch(`${cfg.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, json };
}

// ---------------------------------------------------------------------------

async function prerequisites() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22) fail('prerequisites', `Node ${process.versions.node} is too old.`, 'Install Node 22 or newer.');
  try {
    supabase(['--version']);
  } catch {
    fail('prerequisites', 'The Supabase CLI could not run.', 'Run pnpm install in the repo, or check network access to the npm registry.');
  }
  if (!checkOnly && (!ownerEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail))) {
    fail('prerequisites', 'Pass --owner-email with the owner’s email address.');
  }
  if (!checkOnly && !companyName) fail('prerequisites', 'Pass --company with the business name.');
  log('prerequisites', true, { node: process.versions.node, target });
}

async function resolveServer() {
  if (target === 'local') {
    let status;
    try {
      status = JSON.parse(supabase(['status', '-o', 'json']));
    } catch {
      fail('server', 'The local stack is not running.', 'Run: pnpm db:start');
    }
    return { url: status.API_URL, serviceKey: status.SECRET_KEY ?? status.SERVICE_ROLE_KEY, dbUrl: status.DB_URL };
  }
  if (target === 'cloud') {
    const ref = arg('project-ref');
    if (!ref) fail('server', 'Pass --project-ref (the id in the project URL).', 'Create a free project at supabase.com, or: npx supabase projects create');
    if (!process.env.SUPABASE_ACCESS_TOKEN) {
      fail('server', 'SUPABASE_ACCESS_TOKEN is not set.', 'The owner creates one at https://supabase.com/dashboard/account/tokens and gives it to you; it is the only step that needs them.');
    }
    let serviceKey = process.env.SUPABASE_SERVICE_KEY;
    if (!serviceKey) {
      // The CLI can read the project's keys with the access token.
      try {
        const keys = JSON.parse(supabase(['projects', 'api-keys', '--project-ref', ref, '-o', 'json']));
        serviceKey = (keys.find((k) => k.type === 'secret') ?? keys.find((k) => k.name === 'service_role'))?.api_key;
      } catch {
        // fall through
      }
    }
    if (!serviceKey) fail('server', 'Could not read the project’s secret key.', 'Set SUPABASE_SERVICE_KEY from Project Settings > API Keys.');
    return { url: `https://${ref}.supabase.co`, serviceKey, ref };
  }
  if (target === 'db-url') {
    const url = arg('api-url');
    if (!url || !process.env.SUPABASE_DB_URL || !process.env.SUPABASE_SERVICE_KEY) {
      fail('server', 'db-url needs --api-url, SUPABASE_DB_URL and SUPABASE_SERVICE_KEY.');
    }
    return { url: url.replace(/\/$/, ''), serviceKey: process.env.SUPABASE_SERVICE_KEY, dbUrl: process.env.SUPABASE_DB_URL };
  }
  fail('server', `Unknown --target ${target}.`, 'Use cloud, db-url or local.');
}

async function applySchema(server) {
  try {
    if (target === 'local') supabase(['migration', 'up', '--local']);
    else if (target === 'cloud') {
      supabase(['link', '--project-ref', server.ref]);
      supabase(['db', 'push', '--linked', '--include-all']);
      // Auth settings in supabase/config.jsonc: the OAuth server and dynamic
      // client registration that agents connect through.
      supabase(['config', 'push', '--project-ref', server.ref]);
    } else supabase(['db', 'push', '--db-url', server.dbUrl, '--include-all']);
  } catch (err) {
    fail('schema', 'Applying the database migrations failed.', String(err.stderr ?? err.message).split('\n').slice(-5).join(' '));
  }
  log('schema', true);
}

async function health(server) {
  const res = await http(server, 'POST', '/rest/v1/rpc/health', {});
  if (!res.ok) fail('health', `The health check could not run (${res.status}).`, 'Did the migrations apply? Is the secret key right?');
  const h = res.json;
  if (!h.ok) fail('health', 'The database is missing a guard.', JSON.stringify(h));
  log('health', true, { schema_version: h.schema_version });
  return h;
}

// Signed-out requests must see nothing.
async function lockedToStrangers(server) {
  const res = await fetch(`${server.url}/rest/v1/customers?select=id&limit=1`, { headers: { apikey: 'not-a-key' } });
  if (res.ok) fail('authorization', 'A request with no valid key could read data.');
  log('authorization', true);
}

async function createOwner(server) {
  // The owner signs in by email code or link; no password is ever made here.
  let res = await http(server, 'POST', '/auth/v1/admin/users', { email: ownerEmail, email_confirm: true });
  if (res.status === 422 || res.status === 409) {
    const list = await http(server, 'GET', `/auth/v1/admin/users?per_page=1000`);
    const user = (list.json?.users ?? []).find((u) => u.email?.toLowerCase() === ownerEmail.toLowerCase());
    if (!user) fail('owner', 'The owner account exists but could not be found.');
    res = { ok: true, json: user };
  }
  if (!res.ok) fail('owner', `Creating the owner account failed (${res.status}).`, JSON.stringify(res.json));
  log('owner', true, { email: ownerEmail });
  return res.json.id;
}

async function createCompany(server, ownerId) {
  const existing = await http(server, 'GET', `/rest/v1/memberships?user_id=eq.${ownerId}&role=eq.owner&select=company_id`);
  if (existing.ok && existing.json.length) {
    log('company', true, { company_id: existing.json[0].company_id, reused: true });
    return existing.json[0].company_id;
  }
  const company = await http(server, 'POST', '/rest/v1/companies', { name: companyName, currency, time_zone: timeZone });
  if (!company.ok) fail('company', `Creating the company failed (${company.status}).`, JSON.stringify(company.json));
  const companyId = company.json[0].id;
  const member = await http(server, 'POST', '/rest/v1/memberships', { company_id: companyId, user_id: ownerId, role: 'owner' });
  if (!member.ok) fail('company', `Making the owner a member failed (${member.status}).`, JSON.stringify(member.json));
  log('company', true, { company_id: companyId });
  return companyId;
}

// Writes and reads through storage, then cleans up.
async function storageWorks(server, companyId) {
  const path = `${companyId}/.install-check-${randomUUID()}`;
  const headers = { apikey: server.serviceKey, 'Content-Type': 'text/plain', 'x-upsert': 'true' };
  if (server.serviceKey.startsWith('eyJ')) headers.Authorization = `Bearer ${server.serviceKey}`;
  const put = await fetch(`${server.url}/storage/v1/object/company-files/${path}`, { method: 'POST', headers, body: 'ok' });
  const get = await fetch(`${server.url}/storage/v1/object/company-files/${path}`, { headers });
  await fetch(`${server.url}/storage/v1/object/company-files`, {
    method: 'DELETE',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [path] }),
  });
  if (!put.ok || !get.ok || (await get.text()) !== 'ok') fail('storage', 'Writing and reading a file failed.');
  log('storage', true);
}

// ---------------------------------------------------------------------------

async function main() {
  await prerequisites();
  const server = await resolveServer();
  if (!checkOnly) await applySchema(server);
  const h = await health(server);
  await lockedToStrangers(server);

  if (checkOnly) {
    console.log(JSON.stringify({ step: 'summary', ok: true, url: server.url, schema_version: h.schema_version, companies: h.companies }));
    return;
  }

  const ownerId = await createOwner(server);
  const companyId = await createCompany(server, ownerId);
  await storageWorks(server, companyId);

  console.log(
    JSON.stringify({
      step: 'summary',
      ok: true,
      url: server.url,
      company_id: companyId,
      owner_email: ownerEmail,
      schema_version: h.schema_version,
      // Phase 2 serves the MCP endpoint here; connect agents to it once deployed.
      mcp_url: `${server.url}/functions/v1/mcp`,
      notes: [
        'The owner signs in with an emailed code; there is no password.',
        target === 'cloud'
          ? 'Free Supabase projects pause after 7 days without database activity. A heartbeat agent checking the attention list keeps it awake; otherwise un-pause it from the dashboard.'
          : null,
      ].filter(Boolean),
    })
  );
}

// Exit by exit code, not process.exit(): ending the process with requests
// still closing trips a libuv assertion on Windows.
main().catch((err) => {
  if (!(err instanceof InstallError)) console.log(JSON.stringify({ step: 'unexpected', ok: false, error: String(err?.message ?? err) }));
  process.exitCode = 1;
});
