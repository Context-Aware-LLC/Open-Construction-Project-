#!/usr/bin/env node
// Installs the server into a Supabase project and proves it works. Written for
// an agent to run, start to finish; see docs/INSTALL-FOR-AGENTS.md.
//
//   node installer/install.mjs --target cloud  --project-ref <ref> --owner-email <email> --company "<name>" [--currency USD] [--time-zone America/Los_Angeles]
//   node installer/install.mjs --target db-url --api-url <url> --owner-email <email> --company "<name>"   (Docker / any Postgres; needs SUPABASE_DB_URL)
//   node installer/install.mjs --target local  --owner-email <email> --company "<name>"                  (the CLI's local stack, for development)
//   --yes  cloud/db-url: the owner agreed to installing into this project. Without it
//          the Supabase CLI refuses to change a hosted project from an agent's session.
//   node installer/install.mjs --check-only ...   (health check an existing install; changes nothing)
//
// Agents connect at <url>/functions/v1/mcp. The owner approves them on the
// consent page; by default the shared copy at --consent-base, which reads the
// server from its own path (docs/AGENT-CONNECT.md).
//
// Secrets come from the environment and are never printed or written to disk:
//   SUPABASE_ACCESS_TOKEN  cloud: a personal access token (the one human step)
//   SUPABASE_SERVICE_KEY   cloud/db-url: the project's secret (service role) key
//   SUPABASE_DB_URL        db-url: postgres connection string
//   SUPABASE_PUBLISHABLE_KEY  db-url: the public (anon) key, for the consent page
//
// Every step prints one JSON line {step, ok, ...}; the last line is the summary
// the agent reports back. Exit code 0 only when every check passed.
import { execFileSync, execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import QRCode from 'qrcode';
import { pairingCode } from './pairing.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const target = arg('target', 'cloud');
const checkOnly = flag('check-only');
const consent = flag('yes') ? ['--yes'] : [];
const ownerEmail = arg('owner-email');
const companyName = arg('company');
const currency = arg('currency', 'USD');
const timeZone = arg('time-zone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
const consentBase = arg('consent-base', 'https://connect.pocketsecretary.io').replace(/\/$/, '');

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

// What went wrong, from a failed CLI call. The CLI reports errors as JSON on
// stdout when an agent runs it, and as text on stderr otherwise.
function cliError(err) {
  for (const line of String(err.stdout ?? '').trim().split('\n').reverse()) {
    try {
      const { error } = JSON.parse(line);
      if (error?.code === 'HostedMutationConsentRequiredError') {
        return `${error.message} Tell the owner which project this is; once they agree, run the same command with --yes.`;
      }
      if (error?.message) return [error.message, error.suggestion].filter(Boolean).join(' ');
    } catch {
      // not JSON
    }
  }
  return String(err.stderr || err.message).trim().split('\n').slice(-5).join(' ');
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
    return { url: status.API_URL, serviceKey: status.SECRET_KEY ?? status.SERVICE_ROLE_KEY, publishableKey: status.PUBLISHABLE_KEY ?? status.ANON_KEY, dbUrl: status.DB_URL };
  }
  if (target === 'cloud') {
    const ref = arg('project-ref');
    if (!ref) fail('server', 'Pass --project-ref (the id in the project URL).', 'Create a free project at supabase.com, or: npx supabase projects create');
    if (!process.env.SUPABASE_ACCESS_TOKEN) {
      fail('server', 'SUPABASE_ACCESS_TOKEN is not set.', 'The owner creates one at https://supabase.com/dashboard/account/tokens and gives it to you; it is the only step that needs them.');
    }
    // The CLI reads the project's keys with the access token; secret keys
    // come back masked unless revealed.
    let keys = [];
    try {
      keys = JSON.parse(supabase(['projects', 'api-keys', '--project-ref', ref, '--reveal', '-o', 'json']));
    } catch {
      // fall through
    }
    const serviceKey = process.env.SUPABASE_SERVICE_KEY ?? (keys.find((k) => k.type === 'secret') ?? keys.find((k) => k.name === 'service_role'))?.api_key;
    const publishableKey = (keys.find((k) => k.type === 'publishable') ?? keys.find((k) => k.name === 'anon'))?.api_key;
    if (!serviceKey) fail('server', 'Could not read the project’s secret key.', 'Set SUPABASE_SERVICE_KEY from Project Settings > API Keys.');
    if (!publishableKey) fail('server', 'Could not read the project’s publishable key.', 'Check the access token can read the project’s API keys.');
    return { url: `https://${ref}.supabase.co`, serviceKey, publishableKey, ref };
  }
  if (target === 'db-url') {
    const url = arg('api-url');
    if (!url || !process.env.SUPABASE_DB_URL || !process.env.SUPABASE_SERVICE_KEY || !process.env.SUPABASE_PUBLISHABLE_KEY) {
      fail('server', 'db-url needs --api-url, SUPABASE_DB_URL, SUPABASE_SERVICE_KEY and SUPABASE_PUBLISHABLE_KEY (the ANON_KEY).');
    }
    return { url: url.replace(/\/$/, ''), serviceKey: process.env.SUPABASE_SERVICE_KEY, publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY, dbUrl: process.env.SUPABASE_DB_URL };
  }
  fail('server', `Unknown --target ${target}.`, 'Use cloud, db-url or local.');
}

async function applySchema(server) {
  try {
    if (target === 'local') supabase(['migration', 'up', '--local']);
    else if (target === 'cloud') {
      supabase(['link', '--project-ref', server.ref]);
      supabase(['db', 'push', '--remote', '--include-all', ...consent]);
      // Auth settings in supabase/config.jsonc: the OAuth server and dynamic
      // client registration that agents connect through.
      supabase(['config', 'push', `--remote=${server.ref}`, ...consent]);
    } else supabase(['db', 'push', `--remote=${server.dbUrl}`, '--include-all', ...consent]);
  } catch (err) {
    fail('schema', 'Applying the database migrations failed.', cliError(err));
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

// Where the owner approves agents. GoTrue appends /oauth/consent to the site
// URL, so the shared page learns the server and its public key from the path.
function consentSite(server) {
  if (target === 'local') return 'http://127.0.0.1:3000';
  return `${consentBase}/s/${new URL(server.url).host}/${server.publishableKey}`;
}

// The web desk sits beside the consent page. On a shared copy it learns the
// server from the part after the #.
function deskUrl(server, site) {
  if (target === 'local') return `${site}/desk/`;
  return `${consentBase}/desk/#/s/${new URL(server.url).host}/${server.publishableKey}/review`;
}

async function agentSignIn(server) {
  const site = consentSite(server);
  if (target === 'cloud') {
    // config push sent the development site URL; point sign-in at the consent
    // page and drop the development redirect URLs.
    const res = await fetch(`https://api.supabase.com/v1/projects/${server.ref}/config/auth`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ site_url: site, uri_allow_list: '' }),
    });
    if (!res.ok) fail('agent_sign_in', `Setting the consent page failed (${res.status}).`, (await res.text()).slice(0, 300));
    // mcp: where agents connect. pair: where a phone swaps its pairing code
    // for a session. document: draws invoices and reports as PDFs. All three
    // check sign-in themselves.
    for (const fn of ['mcp', 'pair', 'document']) {
      try {
        supabase(['functions', 'deploy', fn, `--remote=${server.ref}`, '--no-verify-jwt', '--use-api', ...consent]);
      } catch (err) {
        fail('agent_sign_in', `Deploying the ${fn} function failed.`, cliError(err));
      }
    }
  }
  log('agent_sign_in', true, { consent_page: `${site}/oauth/consent`, ...(target === 'db-url' ? { set_in_env: { GOTRUE_SITE_URL: site } } : {}) });
  return site;
}

// The MCP endpoint answers a stranger with the OAuth challenge that tells an
// agent where to sign in, and the auth server lets agents register.
async function mcpWorks(server) {
  const mcp = `${server.url}/functions/v1/mcp`;
  let res;
  // A fresh deploy can take a few seconds to answer.
  for (let i = 0; i < 10; i++) {
    res = await fetch(mcp, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (res.status !== 404 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  const challenge = res.headers.get('www-authenticate') ?? '';
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  if (res.status !== 401 || !metadataUrl) {
    fail(
      'mcp',
      `The MCP endpoint did not ask for sign-in (${res.status}).`,
      target === 'db-url'
        ? 'Copy supabase/functions/mcp into the self-hosted volumes/functions/mcp, set FUNCTIONS_VERIFY_JWT=false in its .env, and restart the functions service.'
        : target === 'local'
          ? 'The local functions container may have stopped. Run: pnpm exec supabase stop, then pnpm db:start.'
          : 'Is the mcp function deployed with JWT verification off?'
    );
  }
  const metadata = await (await fetch(metadataUrl)).json().catch(() => null);
  const issuer = metadata?.authorization_servers?.[0];
  if (!issuer) fail('mcp', 'The MCP endpoint names no authorization server.');
  const discovery = await (await fetch(`${server.url}/auth/v1/.well-known/oauth-authorization-server`)).json().catch(() => null);
  if (!discovery?.registration_endpoint) {
    fail('mcp', 'Agents cannot register: the OAuth server or dynamic client registration is off.', target === 'db-url' ? 'Set GOTRUE_OAUTH_SERVER_ENABLED=true and GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION=true.' : undefined);
  }
  log('mcp', true, { mcp_url: mcp });
  return mcp;
}

// The function that draws invoices and reports as PDFs. Without it the desk
// and agents work, but a document has no page to show or send.
async function documentWorks(server) {
  let res;
  for (let i = 0; i < 10; i++) {
    res = await fetch(`${server.url}/functions/v1/document`, { method: 'OPTIONS' });
    if (res.ok) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!res.ok) {
    fail(
      'document',
      'The document function is not answering, so invoices and reports can’t be drawn as PDFs.',
      target === 'db-url'
        ? 'Copy supabase/functions/document, with the packages folder it imports from, into the self-hosted volumes/functions and restart the functions service.'
        : target === 'local'
          ? 'The local functions container needs a restart to pick up a new function. Run: pnpm exec supabase stop, then pnpm db:start.'
          : 'Is the document function deployed with JWT verification off?'
    );
  }
  log('document', true);
}

// Nobody but the owner gets an account: the installer makes it, so sign-ups stay off.
async function signupsClosed(server) {
  const res = await fetch(`${server.url}/auth/v1/settings`, { headers: { apikey: server.publishableKey } });
  if (!res.ok) fail('signups_closed', `The sign-in settings could not be read (${res.status}).`);
  if ((await res.json()).disable_signup !== true) {
    fail(
      'signups_closed',
      'Strangers can make accounts on this server.',
      target === 'db-url'
        ? 'Set GOTRUE_DISABLE_SIGNUP=true in its .env (DISABLE_SIGNUP in the stock Docker setup) and restart.'
        : target === 'local'
          ? 'Restart the local stack to load supabase/config.jsonc: pnpm exec supabase stop, then pnpm db:start.'
          : 'Run the installer again without --check-only to push the sign-in settings.'
    );
  }
  log('signups_closed', true);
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

// A one-time code the owner's phone scans to join. It lasts a day, so the
// phone can be paired later; the owner can make a new one any time.
async function pairPhone(server, companyId) {
  const res = await http(server, 'POST', '/rest/v1/rpc/create_pairing_token', { p_company: companyId, p_ttl_minutes: 1440 });
  if (!res.ok) fail('pair', `Making a pairing code failed (${res.status}).`, JSON.stringify(res.json));
  const code = pairingCode({ url: server.url, publishableKey: server.publishableKey, token: res.json });
  const qrPath = resolve(process.cwd(), 'pairing-qr.svg');
  writeFileSync(qrPath, await QRCode.toString(code, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }));
  const pair = await fetch(`${server.url}/functions/v1/pair`, { method: 'OPTIONS' });
  if (!pair.ok)
    fail(
      'pair',
      'The pair function is not answering.',
      target === 'db-url' ? 'Copy supabase/functions/pair into the self-hosted volumes/functions/pair and restart the functions service.' : undefined
    );
  log('pair', true, { expires_in_hours: 24 });
  return { code, qrPath };
}

// ---------------------------------------------------------------------------

async function main() {
  await prerequisites();
  const server = await resolveServer();
  let site = consentSite(server);
  if (!checkOnly) {
    await applySchema(server);
    site = await agentSignIn(server);
  }
  const h = await health(server);
  await lockedToStrangers(server);
  await signupsClosed(server);
  const mcpUrl = await mcpWorks(server);
  await documentWorks(server);

  if (checkOnly) {
    console.log(JSON.stringify({ step: 'summary', ok: true, url: server.url, mcp_url: mcpUrl, schema_version: h.schema_version, companies: h.companies }));
    return;
  }

  const ownerId = await createOwner(server);
  const companyId = await createCompany(server, ownerId);
  await storageWorks(server, companyId);
  const phone = await pairPhone(server, companyId);

  console.log(
    JSON.stringify({
      step: 'summary',
      ok: true,
      url: server.url,
      company_id: companyId,
      owner_email: ownerEmail,
      schema_version: h.schema_version,
      mcp_url: mcpUrl,
      agents_page: `${site}/connections`,
      desk_url: deskUrl(server, site),
      pairing_code: phone.code,
      pairing_qr: phone.qrPath,
      notes: [
        'The owner signs in with an emailed code; there is no password.',
        'desk_url is the web desk, where the owner checks the day, fixes it, drafts and issues invoices and downloads them as PDFs. Give it to them to bookmark.',
        'To connect the phone, show the owner pairing_qr and have them scan it in the app (or paste pairing_code). It works once, for 24 hours. Treat it like a password until it is used.',
        'To connect an agent, give it mcp_url. It sends the owner to a page to sign in and choose what the agent may do. agents_page lists connected agents, to change a level or disconnect one.',
        target === 'local' ? 'Run pnpm desk:build, then pnpm web, so the consent page and the web desk answer on http://127.0.0.1:3000.' : null,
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
