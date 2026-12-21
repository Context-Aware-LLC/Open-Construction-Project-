# Connecting an agent

An agent works the books through one MCP endpoint on the owner's server:

```
<server url>/functions/v1/mcp
```

The installer prints it as `mcp_url`. Add it to the agent as a remote MCP
server (Streamable HTTP). There is no key to paste: the agent signs in with
OAuth 2.1, and the owner approves it on a web page.

## Adding it to Claude Code or Codex

**Claude Code:**

```
claude mcp add --transport http --scope user open-construction <mcp url>
```

Then run `/mcp` in a session, pick `open-construction` and choose
Authenticate. The browser opens the sign-in page below.

**Codex:**

```
codex mcp add open-construction --url <mcp url>
codex mcp login open-construction
```

`login` opens the same sign-in page; add `--no-browser` on a machine without
one, then paste the callback URL it asks for. `codex mcp list` shows the
server once it's connected, and new Codex sessions load its tools.

## What the owner sees

1. The agent opens a sign-in page on the owner's behalf.
2. The owner enters their email and the code it sends. Only someone who owns a
   business on this server can get past this step; it never creates accounts.
3. They pick what the agent may do. Nothing is preselected:

   | Level | The agent can |
   |---|---|
   | Look only | read the agenda, customers, jobs, hours and what's owed |
   | Do the paperwork | also add and change customers, jobs, appointments, time, breaks, expenses and tasks, and draft invoices and reports |
   | Run the money | also issue documents, record payments, void, and delete records |

4. They approve, and the browser returns to the agent.

Connecting the same agent again replaces its level. A connection belongs to
one business: if the owner has several, the page asks which.

## For the agent

Sign-in follows the MCP authorization spec:

- An unauthenticated request gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="…"`. That document names the
  authorization server (`<server url>/auth/v1`).
- Register with dynamic client registration, then use the authorization code
  flow with PKCE (S256), passing `resource=<mcp url>`.
- `403 not_connected` means the token is valid but the owner hasn't connected
  this agent, or disconnected it. Send them through sign-in again.

To deliver an invoice, an agent calls `get_document_pdf` (any level; a one-hour
link to the PDF), sends it with the owner's own email or messaging, then calls
`mark_delivered` (paperwork level), which clears the review's "issued, not sent"
item. This server sends nothing.

The tool list depends on the level: an agent only sees tools it may use, and
the database refuses anything beyond the level even if a tool is called
anyway. The server's `instructions` cover the conventions; the short version:

- Times are the company's wall clock (`2026-12-10T08:30`); results carry the
  offset. `get_business` gives today's date, the time zone and the currency.
- Writes accept the agent's own UUIDs as ids, so a retried call never makes a
  duplicate. Batches (`create_customers`, `record_time`, `log_expenses`, up to
  500 rows) land whole or not at all.
- A refusal comes back as `{error, message, hint}` with a stable code such as
  `permission_level`, `billing_locked`, `document_locked`, `in_use` or
  `not_found`.
- Every change is recorded against the connection. `list_changes` shows them
  and `undo_change` reverses one whole request.
- **Heartbeat:** call `check_attention` with the revision from the last check.
  It costs one read when nothing changed. Urgent items (a new booking from the
  web, an automatic clock-out to confirm) have a deadline: tell the owner and
  call `acknowledge_attention` before it passes, or the server pings their
  phone, at most three times, 15 minutes apart.

## Where the consent page lives

Supabase sends the owner to `<site url>/oauth/consent?authorization_id=…`.
The page is one static file, [apps/web/oauth/consent/index.html](../apps/web/oauth/consent/index.html),
that talks only to the owner's server. It can't be served by Supabase itself:
its default domain doesn't serve web pages.

**Shared copy (the default).** This repository publishes the page with GitHub
Pages. The installer sets the site URL to

```
https://connect.pocketsecretary.io/s/<server host>/<publishable key>
```

and the page reads the server and its public key from its own path. The
publishable key is public by design; the page stores the owner's session only
in their browser.

**Your own copy.** Put `apps/web` on any static host and pass
`--consent-base <its url>` to the installer. Either keep the path form above
(the host must serve the consent page for unknown paths; on GitHub Pages, copy
it to `404.html`), or serve the site at the site URL itself with a
`config.json` next to it: `{"url": "<server url>", "publishable_key": "…"}`.

The web desk goes beside it: run `pnpm desk:build` and copy `apps/desk/dist`
to `desk/` on the same host.

**Docker.** Set `GOTRUE_SITE_URL` in the self-hosted `.env` to the value the
installer prints, along with `GOTRUE_OAUTH_SERVER_ENABLED=true` and
`GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION=true`.

**Development.** `pnpm web` serves the pages on `http://127.0.0.1:3000`, the
local stack's site URL, with a `config.json` pointing at the local stack.
Sign-in codes land in Mailpit at `http://127.0.0.1:54324`.

## Changing a level or disconnecting

The web desk's Agents page lists the connected agents. The owner signs in to
the desk the same way, then changes an agent's level or disconnects it (a
second press confirms). Either takes effect on the agent's next request, even
though its token hasn't expired; disconnecting also ends its sign-in, so it
can't refresh the token, unless the agent still works for another of the
owner's businesses. `<site url>/connections` (the installer prints it as
`agents_page`) goes straight to that page; the consent page file only handles
consent.
