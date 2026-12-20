# Installing: instructions for an agent

You are installing an Open Construction server for the person you work for
(the **owner**). Follow these steps in order. Each command prints JSON lines;
the last line is a summary to report back. Never print, log or write down a
key or token.

## What you need from the owner

1. **Their email address**: the owner account signs in with an emailed code.
2. **Their business name**, and optionally its currency (ISO code, default
   `USD`) and time zone (IANA, default: this machine's).
3. **Where it runs.** Default: a free Supabase project in their own account.
   For Docker on their own hardware, see [Docker](#docker).
4. **For Supabase Cloud, a personal access token.** This is the one step only
   they can do: they create it at
   <https://supabase.com/dashboard/account/tokens> and give it to you. Put it in
   the environment as `SUPABASE_ACCESS_TOKEN`; don't paste it into a file. It can be limited to
   the one project, with read and write access and a short expiry. Creating the
   project with the commands below needs a token for the whole organization.

## Steps (Supabase Cloud)

```sh
git clone https://github.com/Context-Aware-LLC/Open-Construction-Project-.git
cd Open-Construction-Project-
pnpm install          # no pnpm? npm install -g pnpm
```

If the owner has no project yet, create one (free tier allows two). It asks for
a database password: generate a strong one and keep it in memory only.

```sh
npx supabase projects list                     # find their org id
npx supabase projects create "open-construction" --org-id <org> --region <region> --db-password <generated>
```

The project ref is the id in its URL. The install changes that project's
database and sign-in settings, so tell the owner which project it is, by name,
and get their OK. `--yes` passes that OK on; without it the Supabase CLI refuses
to change a hosted project from an agent's session. Then install:

```sh
node installer/install.mjs --target cloud --project-ref <ref> \
  --owner-email <email> --company "<business name>" \
  --currency USD --time-zone America/Los_Angeles --yes
```

The installer applies the database migrations, pushes the auth settings
(OAuth server and dynamic client registration, for agents to connect), points
sign-in at the consent page, deploys the MCP endpoint and the phone pairing
function, runs a health check,
confirms a signed-out request reads nothing and sign-ups are closed, checks the MCP endpoint answers
with its sign-in challenge, creates the owner account and company, checks
file storage, and makes a one-time pairing code for the owner's phone. It is safe to run again: it reuses the owner and company it
finds.

The consent page defaults to the shared copy this repository publishes. To use
your own copy, pass `--consent-base <url>`; see
[AGENT-CONNECT.md](AGENT-CONNECT.md#where-the-consent-page-lives).

## Verify

```sh
node installer/install.mjs --target cloud --project-ref <ref> --check-only
```

`"ok": true` on the last line means every guard is in place.

## Tell the owner

- The server URL and that their account is their email (no password).
- Free Supabase projects pause after 7 days with no database activity. An
  agent that checks the attention list on a heartbeat keeps it awake;
  otherwise they can un-pause it from the dashboard.
- The summary's `mcp_url` is the address to connect agents to, you included.
  Adding it starts a sign-in where they choose what the agent may do. Their
  `agents_page` lists connected agents, to change a level or disconnect one.
  See [AGENT-CONNECT.md](AGENT-CONNECT.md).
- `desk_url` is the web desk, where they check the day, fix it and draft
  invoices. They sign in with an emailed code. Have them bookmark it.
- **Show them `pairing_qr`** (an SVG file) to scan with the phone app, or give
  them `pairing_code` to paste. It works once, within 24 hours; don't keep a
  copy. See [PHONE-CONNECT.md](PHONE-CONNECT.md).

## Docker

Bring up self-hosted Supabase with Docker Compose as described at
<https://supabase.com/docs/guides/self-hosting/docker>, changing every default
secret. Then:

```sh
export SUPABASE_DB_URL=postgres://postgres:<password>@<host>:5432/postgres
export SUPABASE_SERVICE_KEY=<the SERVICE_ROLE_KEY from its .env>
export SUPABASE_PUBLISHABLE_KEY=<the ANON_KEY from its .env>
node installer/install.mjs --target db-url --api-url http://<host>:8000 \
  --owner-email <email> --company "<business name>" --yes
```

The installer can't reach into the Docker host, so two things are yours:

- In its `.env`, set `GOTRUE_DISABLE_SIGNUP=true`
  (`DISABLE_SIGNUP` in the stock setup), `GOTRUE_OAUTH_SERVER_ENABLED=true`,
  `GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION=true`,
  `GOTRUE_SITE_URL` to the value the installer prints (`set_in_env`) and
  `FUNCTIONS_VERIFY_JWT=false`.
- Copy `supabase/functions/mcp`, `supabase/functions/pair` and
  `supabase/functions/document` into its `volumes/functions/`. `mcp` and
  `document` import `packages/client` and `packages/domain` by relative path
  (`../../../packages`), so put the repository's `packages/` folder where that
  resolves from inside the functions container.

Restart, then run the installer again; its `mcp`, `document` and `pair` steps check them. (Docker
support is less tested than Supabase Cloud during the early phases.)

## If a step fails

Each failed step prints `"ok": false` with an `error` and usually a `hint`. Act
on the hint, then run the installer again. Don't work around the health check:
a missing guard means the owner's books aren't protected.
