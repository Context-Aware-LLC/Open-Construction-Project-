# Open Construction

Open-source back office for contractors and small trades, run by the AI agent
you already use.

You talk to your own assistant — Claude, ChatGPT, or any agent that speaks
[MCP](https://modelcontextprotocol.io) — and it books jobs, logs hours and
expenses, answers "what am I owed?", and drafts invoices. Your phone works as a
sensor in your pocket: geofenced clock-in and clock-out, plus receipt photos.
At the end of the day you review and fix things on a big screen.

It is **self-hosted by default**. The server runs in your own free
[Supabase](https://supabase.com) project, or in Docker on your own hardware.
Your customer data never passes through our servers.

> **Status: early.** The database, shared business logic, export and restore,
> the installer, the MCP server and the phone companion are built and tested.
> The companion reaches the Pocket Secretary app in a coming update. The web
> desk is built: the evening review and billing, calendar, customers, jobs,
> time and expenses, activity, agents, settings, phone pairing and export.
> Hosted-cloud, Docker and real-Chrome PDF checks are still to do. See the
> [roadmap](#roadmap).

## What's here

| Path | What it is |
|---|---|
| `supabase/migrations/` | The schema: company-scoped tables, row-level security, the billing lock, the audit trail, the attention list |
| `packages/domain/` | The one copy of the hours, money and work-segment math, in pure TypeScript for Deno, browsers, Node and React Native |
| `packages/client/` | The queries and writes the MCP server and the web desk share: pricing, invoice drafts, the review, change history and undo |
| `packages/export/` | The export bundle: full export, verified restore, and moves between servers |
| `supabase/functions/mcp/` | The MCP server agents connect to: OAuth 2.1 sign-in, 44 tools, filtered by the level the owner picked |
| `supabase/functions/document/` | Draws an invoice or work report as a PDF, in the business's own look |
| `supabase/functions/pair/` | Swaps a phone's one-time pairing code for an owner session |
| `apps/web/` | The page where the owner approves an agent (its old `/connections` address now lands in the desk) |
| `apps/desk/` | The web desk: the owner checks the day, keeps customers, jobs, time and expenses, drafts, issues and downloads invoices and work reports, undoes agent changes, manages agents and settings, pairs a phone and exports the books |
| `installer/` | A scripted install that an agent can run and verify end to end |
| `tests/db/`, `tests/mcp/` | Contract tests against a real local Supabase: tenancy, permission levels, billing lock, audit and undo, attention, export round trip, and every MCP tool over real OAuth |
| `tests/desk/` | The owner's evening and every other desk screen, in a real browser |
| `docs/` | [Architecture](docs/ARCHITECTURE.md), [install guide for agents](docs/INSTALL-FOR-AGENTS.md), [connecting an agent](docs/AGENT-CONNECT.md), [connecting a phone](docs/PHONE-CONNECT.md), [export format](docs/EXPORT-FORMAT.md), design and plan |

## Install

Ask your agent: *"Install Open Construction for me. The instructions are in
docs/INSTALL-FOR-AGENTS.md in github.com/Context-Aware-LLC/Open-Construction-Project-."*

The only step that needs you is creating a Supabase access token. The agent
does the rest and runs a health check before it reports back. Then add the
`mcp_url` it gives you to your agent, sign in, and pick what it may do.

## How it keeps your books safe

- **Your agent gets the permission level you pick**, per agent, when you connect
  it: *Look only*, *Do the paperwork*, or *Run the money* (issue, mark paid,
  void, delete). Nothing is preselected. The database enforces the level on
  every request, so revoking an agent cuts it off right away.
- **Issued invoices are locked at the database.** Hours and expenses on a sent
  invoice or report can't be edited, by you, your agent or a bug, until the
  invoice is voided. An invoice and the work behind it never disagree.
- **Every change is recorded** with who made it and through which agent, with the
  record before and after, so you can find an agent's mistake and undo it.
- **Your data leaves with you.** One documented export bundle covers a full
  backup, a move to another server, and a restore.

## Develop

You need Node 22+, pnpm and Docker.

```sh
pnpm install
pnpm db:start        # local Supabase stack (first run pulls images)
pnpm db:reset        # apply migrations
pnpm test            # domain unit tests
pnpm test:db         # database contract tests against the local stack
pnpm test:mcp        # MCP server tests, over real OAuth
pnpm test:desk       # web desk tests
pnpm desk:build      # build the web desk
pnpm web             # the consent page, and the desk at /desk/, on http://127.0.0.1:3000
pnpm test:e2e        # the desk in a real browser (first: pnpm exec playwright install chromium)
```

## Roadmap

1. **Foundation** — schema, RLS, billing lock, shared logic, export bundle, installer. *Built.*
2. **Agent interface** — MCP server on Supabase Edge Functions, OAuth 2.1 sign-in with the permission-level choice, tools, attention list with a phone safety net, "by agent" activity and undo. *Built.*
3. **Phone companion** — the Pocket Secretary Android app connects to your own server, with an offline queue and a one-way move from Pocket Secretary's cloud. *Built and tested on a phone; not in a released app version yet.*
4. **Web desk** — review, fix, invoice. *Built; checks on a hosted project, Docker and real Chrome remain for release.*
5. **Release** — security, compatibility and reliability validation on Supabase Cloud and Docker.

## License

[AGPL-3.0](LICENSE). Free to self-host and change. If you run a modified
version as a service for others, you must publish your changes.
