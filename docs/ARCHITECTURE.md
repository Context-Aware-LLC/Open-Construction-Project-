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

| Level | Read | Create and edit records, drafts | Issue, mark paid, void, delete |
|---|---|---|---|
| `look` | ✓ | | |
| `paperwork` | ✓ | ✓ | |
| `money` | ✓ | ✓ | ✓ |

RLS gates reads, inserts, updates and deletes by level. The billing triggers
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
`audit_events`: the actor, the agent connection if any, and the row before and
after. Nobody can edit or delete history. The "by agent" list and undo read it.
Reversing an ordinary edit restores the before-image. Reversing a settlement
(issue, pay, void) is a compensating action, such as void and reissue, never a
raw rollback.

## Attention

Pocket Secretary decides what matters and when; the agent decides how to say
it. Items live in `attention_items`. Every change bumps the company's
`attention_revision`, so a heartbeat agent's check, `attention_changes(company,
since)`, is one read of one integer when nothing is new. Bookings customers make
on the web are urgent at once.

## Import

Restores go through one database call that runs in a single transaction:
privileged import mode (only the service role can turn it on) lets issued and
paid history land exactly as it was. The result is compared with the bundle's
summary, and any mismatch rolls the whole import back.
