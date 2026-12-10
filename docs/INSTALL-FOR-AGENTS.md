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
   the environment as `SUPABASE_ACCESS_TOKEN`; don't paste it into a file.

## Steps (Supabase Cloud)

```sh
git clone https://github.com/Context-Aware-LLC/Open-Construction-Project-.git
cd Open-Construction-Project-
```

If the owner has no project yet, create one (free tier allows two). It asks for
a database password: generate a strong one and keep it in memory only.

```sh
npx supabase projects list                     # find their org id
npx supabase projects create "open-construction" --org-id <org> --region <region> --db-password <generated>
```

The project ref is the id in its URL. Then install:

```sh
node installer/install.mjs --target cloud --project-ref <ref> \
  --owner-email <email> --company "<business name>" \
  --currency USD --time-zone America/Los_Angeles
```

The installer applies the database migrations, pushes the auth settings
(OAuth server and dynamic client registration, for agents to connect), runs a
health check, confirms a signed-out request reads nothing, creates the owner
account and company, and checks file storage. It is safe to run again: it
reuses the owner and company it finds.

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
- Phase 1 has no agent connection yet. Once the MCP server ships, the summary's
  `mcp_url` is the address to connect agents to.

## Docker

Bring up self-hosted Supabase with Docker Compose as described at
<https://supabase.com/docs/guides/self-hosting/docker>, changing every default
secret. Then:

```sh
export SUPABASE_DB_URL=postgres://postgres:<password>@<host>:5432/postgres
export SUPABASE_SERVICE_KEY=<the SERVICE_ROLE_KEY from its .env>
node installer/install.mjs --target db-url --api-url http://<host>:8000 \
  --owner-email <email> --company "<business name>"
```

Self-hosted auth settings live in its `.env`: set the OAuth server and
dynamic client registration on there. (Docker support is less tested than
Supabase Cloud during the early phases.)

## If a step fails

Each failed step prints `"ok": false` with an `error` and usually a `hint`. Act
on the hint, then run the installer again. Don't work around the health check:
a missing guard means the owner's books aren't protected.
