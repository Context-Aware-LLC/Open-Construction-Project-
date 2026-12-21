# Architecture

Three surfaces share one server:

| When | Where | Job |
|---|---|---|
| All day | The owner's own agent, over MCP | The interface: book, log, ask, invoice |
| All day, unseen | Phone companion | Sensor: geofence clock-in/out, receipt camera; a hands-on interface for anyone who wants one |
| Evening | Web desk | Review, fix, send |

The server is a Supabase project: Postgres, Auth, Storage and Edge Functions.
It runs as a free project in the owner's own Supabase account, or as Docker on
their own hardware. Both run the same migrations and functions.

## The rules split

Rules that must never break live in **Postgres**, so every client is held to
them. The math lives in **one TypeScript package**, so every client gets the
same numbers.

| In the database | In `packages/domain` |
|---|---|
| Who can see and change what (RLS) | Punch hours net of breaks |
| The agent's permission level, read per request | Money parsing, rounding, formatting per currency |
| The billing lock on issued documents | Work segments: how a punch's time splits across tasks |
| Invoice numbering, status transitions | Invoice and report lines and totals |
| Audit trail, attention list | Receipt parsing |

The database also refuses to issue an invoice whose totals don't match its
lines, so a client that skipped the shared math can't print a wrong invoice.

Between the two sits `packages/client`: the queries and writes that more than
one client needs, such as pricing unbilled work, drafting an invoice, the
evening review and the change history. It takes any Supabase client and holds
no privileges. The MCP function and the web desk both call it, so the owner's
agent and the owner's screen name the same total.

## Tenancy

Every business table carries `company_id`. RLS admits a request to a company
only through `memberships`. Every reference between business rows is a
composite foreign key on `(company_id, id)`, so a row can't point at another
company's record even if someone learns its id. A self-hosted install holds one
company; a hosted service runs the same schema with many.

## Permission levels

`private.access_level(company)` answers for the current request:

- A first-party session (the phone app, the web desk) has no `client_id`
  claim. The owner acts at `money`, other members at `paperwork`.
- A request through an outside agent's OAuth client carries `client_id`
  (Supabase's OAuth 2.1 server adds it). Its level comes from
  `agent_connections`, read on every request, so a revoke or downgrade takes
  effect on the next request, not when a token expires. An agent never
  outranks the member it acts for.

| Level | Read | Create and edit records, drafts | Issue, mark paid, void, delete records |
|---|---|---|---|
| `look` | ✓ | | |
| `paperwork` | ✓ | ✓ | |
| `money` | ✓ | ✓ | ✓ |

RLS gates reads, inserts, updates and deletes by level. Removing a part of a
record (a draft's line, a break, a work mark, a job task) is editing, so it
needs `paperwork`; deleting a record needs `money`. The billing triggers
check `money` for every settlement transition. Only first-party owner sessions
can create or change agent connections, so an agent can't grant itself
anything. Devices, pairing tokens and imports are never visible to agents.

## The billing lock

A punch or expense on an issued invoice or report, or one marked paid, is
read-only until the document is voided or the payment undone. Its breaks are
locked too, since they change its hours. Work marks (which task the time went
to) stay editable, because they move no money.

Billing fields move only with documents:

- adding a line claims its punch or expense (`billed`), removing the line
  releases it;
- issuing claims the next invoice number; paying, unpaying and voiding carry
  every item along in the same transaction;
- the one direct move is marking unbilled work paid on the spot, and back.

A voided invoice keeps its number and stays on record. Only drafts can be
deleted.

## Audit and undo

Triggers record every insert, update and delete on business tables in
`audit_events`: the actor, the agent connection if any, the row before and
after, and the transaction. Nobody can edit or delete history. The "by agent"
list and undo read it.

`undo_change(event)` reverses the whole request that event belonged to, newest
change first, as the caller and at the caller's level. It refuses, naming the
reason, when a row changed since (`changed_since`), or when reversing would
break a rule: a settlement (issue, pay, void) can't be rolled back, only
followed by its compensating action, such as voiding. Requests that changed
settings or connections can't be undone. The undo is itself a recorded
request.

## Attention

Pocket Secretary decides what matters and when; the agent decides how to say
it. Items live in `attention_items`. Every change bumps the company's
`attention_revision`, so a heartbeat agent's check, `attention_changes(company,
since)`, is one read of one integer when nothing is new. Bookings customers make
on the web are urgent at once.

## Agent interface

Agents connect to one Edge Function, `supabase/functions/mcp`, over MCP's
Streamable HTTP. Sign-in is Supabase Auth's OAuth 2.1 server: a stranger gets
the `401` challenge naming it, the agent registers itself, and the owner
approves on a static consent page, where they pick the level
([AGENT-CONNECT.md](AGENT-CONNECT.md)). The page records the level with
`connect_agent` before approving, so a token never exists without one.

Each request runs as the owner with the agent's `client_id`, so RLS and the
triggers decide everything; the function holds no privileges of its own. It
lists only the tools the connection's level allows. Every write goes through
`apply_changes(company, ops)`: one call, one transaction, so a tool's writes
land together and undo together. Callers may supply row ids, and an insert of
an id that already exists returns the existing row, so retries never duplicate.

## Phone safety net

An urgent attention item has a deadline: two minutes for a new web booking,
ten for confirming an automatic clock-out. If no agent acknowledges it by
then, `pg_cron` runs `private.ping_phones()` each minute, which asks the relay
to wake the owner's registered phones, at most three times, 15 minutes apart.
The ping carries no content: the phone fetches what to show from the server.
The relay is a Firebase function in Pocket Secretary's project, because the
app's push credentials live there; its source and what it keeps are in
[relay/](../relay/README.md). The migrations point `relay_url` at it, and only
a phone that registered with it is ever pinged.

## Phone companion

The phone joins with a one-time pairing code (a QR at the end of the install)
and becomes an ordinary owner session, held to every rule like the web desk.
It keeps a copy of the business so it works offline: `sync_changes` hands it
everything once, then what changed since a cursor. The cursor is a
transaction id, the oldest still running, so a change that commits late is
never skipped. Writes go through `apply_changes` with ids the phone made, so a
replayed write never duplicates. Settings only an app needs (schedule,
branding, invoice layout) live in `company_settings`, one row per key.
Details: [PHONE-CONNECT.md](PHONE-CONNECT.md).

## Web desk

`apps/desk` is a static React app with no server of its own. One published copy
serves every install: the server's host and publishable key are in the address
after the `#`, which browsers never send to the site hosting the page. An
owner's own copy reads `config.json` instead. The owner signs in with an
emailed code and gets a first-party session, held to every rule in the
database.

The review page shows what needs the owner, the day's work, what is ready to
bill, and what agents changed. A punch needs a look when it runs over 14 hours,
or 10 hours or more with no break; confirming it sets `punches.time_ok_at`,
which the database clears when the times change. Each save is one
`apply_changes` call, so it undoes as one. Days and times are in the company's
time zone, whatever the browser's.

Billing sits beside it. A draft's lines, notes, due date and photos are edited
through `editDraft` (the same code behind the agent's `edit_draft`); issuing,
paid, unpaid and void are one `apply_changes` status change each, the database
enforcing every rule. An issued document has `delivered_at`, set by the owner
(or an agent's `mark_delivered`) when it went out to the customer: this system
sends nothing itself, and the review lists issued documents with it empty.

The other screens are Calendar, Customers, Jobs, Time, Expenses, Invoices and
reports, Activity, Agents and Settings. Every business write is one
`apply_changes` call with ids the desk makes; settings go through
`put_settings` and keep keys the desk doesn't know (the phone's `branding`,
`employee/<id>`). Settings also pairs a phone (a one-time code made by
`create_pairing_token`, held only in the page's state, good for an hour) and
exports the books: `exportBooks` in `packages/client` writes the same bundle
as `packages/export`, and the desk zips it in the tab. An export that sees the
books change while it reads starts over, and the zip is handed over only when it
finished whole. Currency and time zone are read-only there, since changing them
after records exist would silently reprice or reshuffle days.

### PDFs

`supabase/functions/document` draws an invoice or work report with `pdf-lib`
(Letter size; Noto Sans, Serif or Mono, embedded as base64 modules, so it
bundles and self-hosts like any other function). What the page says is worked
out by `packages/client/src/print.ts`, from the same settings the phone app
writes. The function runs as the caller, so tenancy and levels are the
database's: a stranger's id is a 404. A draft is drawn fresh each time with a
DRAFT watermark. The first time an issued document is drawn, its look (logo,
colours, header, payment lines) is saved beside it, so rebranding later never
changes an invoice a customer already has; the PDF is stored under
`<company>/documents/<id>/` and reused until what it shows changes. Only the
server may write to that folder. `link: true` returns a one-hour signed link
instead of the bytes, which is what the agent's `get_document_pdf` hands out.
A JPEG is copied into the PDF as it is; PNGs are unpacked, so each document
gets 1.5 million pixels of them (a free project's CPU limit is 2 seconds; one
2000 x 2000 PNG took about a second, twelve of them ran out). Up to 12 photos
and 20 MB are printed; what is missing, too big or in another format is left
out and counted in the `X-Photos-Left-Out` header.

## Import

Restores and the phone's move from another backend (`import_own_bundle`,
owner only, into an empty company) go through one database call that runs in a single transaction:
privileged import mode (only the service role can turn it on) lets issued and
paid history land exactly as it was. The result is compared with the bundle's
summary, and any mismatch rolls the whole import back.
