# Agent-native, self-hosted successor: design (2026-12-09)

Status: draft for Sam's approval. Decisions log: brain page `projects/pocket-secretary/agent-interface`.
Supersedes the "our own agent or MCP server" non-goal in `DESIGN_appfunctions_20261122.md` (that
non-goal was scoped to AppFunctions; AppFunctions stays parked).

## Intent

Sam's agents told him his calendar was free while he had work booked, because nothing outside the
app can see Pocket Secretary. The fix grew into the product's next shape: **a contractor never opens
the app during the day.** They talk to the always-on agent they already use (Claude, ChatGPT, Hermes,
Omni, "Muse, Dot, Grok Bot, Duet, etc"), and that agent books, logs, asks and invoices for them. The
phone is a sensor in their pocket. At home they review and fix things on a big screen.

Sam: "i picture not ever having to look at pocket secretary until i get home. I just pop open claude
or chat and talk to you."

Why now: "What we are doing on android alone is never going to cut it there are just too many huge
competitors in this space." The big players are built around their own screens; an app that plugs
into the user's own agent, plus passive capture, is the gap. Agent connector directories are also a
far less crowded place to be found than Play.

Business model: open source, built in public, **self-hosted by default**. If it gets traction, sell
hosted plans and support. Pocket Secretary stays live on Play as it is; pieces of it form the base
of what's built next.

## Three surfaces

| When | Where | Job |
|---|---|---|
| All day | The user's own agent, over MCP | The interface: book, log, ask, invoice |
| All day, unseen | Pocket Secretary (companion mode) | Sensor: geofence clock-in/out, receipt camera; plus a hands-on interface for anyone who wants it |
| Evening | Web desk | Review, fix, send |

## Goals

1. **Agent-installed backend.** Setup is "ask your agent to set it up" (Sam: "i cant imagine it
   taking more than asking an agent to set it up"). One documented, scripted install an agent can
   run and verify with a health check; written for an agent to follow, not a person.
2. **Supabase only** (Sam, 2026-12-09). Runs as a free project in the user's own Supabase account
   (default: always on, publicly reachable, nothing at home to keep running) or as Docker on their
   own hardware.
3. **MCP server** inside Supabase (TypeScript Edge Function), signed in through Supabase Auth's
   OAuth 2.1 server with dynamic client registration, so any MCP-capable agent can connect.
4. **Permission levels, the user's forced choice** (Sam: "people should decide themselves"). No
   default is preselected:
   - *Look only*: agenda, customers, jobs, hours, what's owed.
   - *Do the paperwork*: also create/edit customers, jobs, appointments, punches, breaks, expenses,
     tasks, invoice and report drafts.
   - *Run the money*: also issue/send invoices and reports, mark paid, void, delete.
   An agent only sees the tools its level allows.
5. **Two-way: Pocket Secretary surfaces things to the user** (Sam: "there has to be proactive agent
   actions taken to surface secretarys information to a user at the appropriate times"):
   - One **attention list** on the server. Pocket Secretary decides what matters and when; the
     agent decides how to say it.
   - Agents with a heartbeat (Hermes, Omni) check it every beat. A check with nothing new must cost
     about one small read: a per-company change counter, then the list only if it moved.
   - **Phone safety net:** anything urgent no agent has acknowledged in time goes to the phone as a
     notification. New bookings are urgent and matter **right away** (Sam). An auto clock-out the
     user should confirm is urgent.
6. **The basic agent interface is free** (Sam: "it will be our main hook"). An agent can do
   whatever the user's plan can do in the app. No usage cap unless costs force one. Self-hosted
   gets every feature (Sam, 2026-12-09); premium exists only on our own cloud.
7. **Pocket Secretary companion mode:** "connect to my own server" in the app (Sam). In that mode
   the app reads and writes the user's Supabase instead of Firebase, with its own offline queue so
   offline clock-in keeps working (Firestore gives that for free today; Supabase doesn't).
8. **Every agent change is attributed and reversible.** Each write records that an agent made it and
   which connection; the app and the web desk show a "by agent" list so a mistake is easy to find
   and undo. The everything-editable rule, applied to agents.
9. **Migrations:**
   - Pocket Secretary cloud → own server: a one-way move, after which the app switches over.
   - Own server ↔ our future hosted plan, both directions.
   - Full export at any time.
   All three use one documented export bundle. Competitor data (Jobber, QuickBooks, Joist…) and
   Google Calendar come in through the agent: it reads the user's export and calls the ordinary
   create tools. No custom importers; the tools must handle batches of a few hundred records.

## Non-goals

- A built-in voice assistant (rejected; bring-your-own agent).
- Any database other than Supabase.
- Per-competitor importers.
- Moving existing Pocket Secretary cloud users off Firebase. The Play app keeps working as it does.
- Pushing messages into a specific agent (one integration per agent; many accept none).
- The hosted plan and its billing. Later, if there is traction; the schema is built multi-tenant
  so hosted runs the same code.
- Multi-user crews in v1 (see "Room to grow" for what v1 must leave possible).
- iOS (unchanged from Pocket Secretary).

## Anti-goals (failure even if it works)

- **An agent edit lands under an issued invoice or report.** The D18 billing lock must hold at the
  database, not just in our TypeScript, so no client, agent or bug can get around it.
- **Setup needs a person at a terminal.** If an agent can't finish the install alone, it isn't done.
- **In self-hosted mode, customer data passes through our servers.**
- **The agent and the app disagree about the numbers.** Hours, money and segments come from one
  shared implementation.

## Room to grow: companies of 2 to 500

Decided 2026-12-20 (Sam): **build solo first, on a foundation that can take companies of 2 to 500
employees.** Crew features stay out of v1; solo work must not close these doors:

- **Roles beyond owner and employee,** such as foreman and office, with access by crew or job, not
  only the whole company. Keep access decisions in the `private` access functions, so a new role
  changes one place and not every client.
- **Each person sees their own slice.** Today every member can read the whole company and edit
  anyone's hours, in RLS and in the phone's change feed. Both must be scoped before any employee
  account exists.
- **Every worker can connect their own agent.** Connections stay per person, and an agent never
  outranks the person it acts for.
- **Work belongs to a person.** Punches, expenses and work marks keep their `user_id`; new code must
  not assume a company has one worker. Assignments, and hours by worker, come with crews.
- **Joining is by invitation.** Sign-ups stay closed; pairing today only makes owner sessions.
- **Hosted for larger companies.** Self-hosting suits a small crew; a larger one will want someone
  accountable for uptime and support. The schema stays multi-tenant for this.

Order when crews start: access, then invitations and pairing, then time by worker, then assignments.
Payroll: start with an export, not a payroll engine.

## Constraints

- Firebase can't be self-hosted, so only the business logic carries over: `money.ts`, the punch and
  break math (`punchHours`), `workSegments.ts`, `receiptParser.ts`, invoice numbering and line items,
  and the billing-lock rules (today `itemBillingWriteAllowed` in `firestore.rules`). The Firebase
  layer and the rules language don't.
- Supabase free projects pause after 7 days of low database activity (confirmed in Supabase docs
  2026-12-09). Heartbeat checks query the database, so an active user stays awake; a user with no
  heartbeat agent and an idle week will be paused. The install should tell the agent this.
- Free-tier limits (database 500 MB, storage 1 GB at last check) are a ceiling for photo-heavy users.
- `runtimeVersion` is pinned in Pocket Secretary: companion mode's new native packages (if any) must
  follow the lazy-`require` rule, or wait for a binary bump.

## Approaches considered for the rules (Sam picked C)

- **A. All rules in SQL.** Every client is held to them, but break math, money and segments get
  rewritten in SQL.
- **B. All rules in TypeScript functions.** All logic reused; the app and agents go through our API
  and nothing writes to the database directly, so the app loses its direct line to the data.
- **C. Split, as today (chosen).** Postgres row-level security and constraints enforce the
  never-break rules: who owns what, and the billing lock on issued documents. Shared TypeScript
  (one package, used by Edge Functions, the web desk and the companion app) does the math. Mirrors
  today's Firestore-rules-plus-app-code split.

## Build order (Sam, 2026-12-09)

1. **Supabase backend:** schema, RLS and billing lock, shared TypeScript package, export bundle,
   agent install script and its instructions.
2. **MCP:** OAuth connection with the permission-level choice, tools, attention list and phone
   safety net, "by agent" attribution.
3. **Pocket Secretary companion mode:** connect to own server, offline queue, migration from
   Pocket Secretary cloud.
4. **Web desk.**

## Claude's calls (Sam to check)

- **New public repo**, separate from `pocket-secretary`. Pieces are copied in, not shared live;
  the private repo's history never goes public.
- **The permission level is chosen on the connect screen** when an agent first connects (that is
  the "enable" moment), per connected agent, and changeable or revocable in Settings.
- **The phone connects by scanning a QR code** the agent shows at the end of the install.
- **Migration from Pocket Secretary cloud runs in the app:** the app already reads all the user's
  data, so the connect flow exports it and uploads it to the new server, then switches over.
- **The server never sends email.** "Send Henderson his invoice" means the server produces the
  invoice (PDF or link) and the agent delivers it with the user's own email or messaging tools.
- **Phone notifications from a self-hosted server** go through a small relay we host that forwards
  a content-free ping ("1 new item") to FCM, because the app's push credentials can't be handed to
  self-hosters. The phone then fetches the item from the user's own server. That keeps the anti-goal
  above: no customer data on our side.
- **Starting tool list:** the AppFunctions set (`clockIn`, `clockOut`, `startBreak`, `endBreak`,
  `logExpense`, `searchJobs`, `searchCustomers`, `bookAppointment`, `getAgenda`, `addJobTask`,
  `createInvoiceDraft`, work-mark tools) plus reads and the Run-the-money tools.
- **The public booking page** is not in the first self-hosted release; appointments are.
- **Every table carries `company_id`** and RLS keys on company membership, even though a self-hosted
  install holds one company, so the hosted plan runs the same schema.
- **One owner identity across agent, phone and web.** The install creates the owner account by
  email; the agent's OAuth connect signs in as that account; the phone joins through a one-time
  token in the install's QR code. No anonymous accounts on a self-hosted server.
- **Permission levels hold at the database too.** The OAuth token carries the level as a claim and
  RLS refuses Run-the-money writes (issue, mark paid, void, delete) from a lower level, so tool
  visibility is not the only guard. Same reasoning as the billing-lock anti-goal.
- **The relay holds only a random device id and its FCM token.** The phone registers with the relay,
  gets an id and secret, and hands those to its own server, which pings with them. Rate-limited per
  id; no user or customer data. It runs as a Cloud Function in Pocket Secretary's Firebase project,
  which holds the app's push credentials (Sam, 2026-12-11).
- **Migration imports as-is through a privileged import role** that bypasses the billing lock:
  issued and paid documents keep their status and numbers, open punches stay open, photos and
  receipt images come along.
- **Offline conflicts behave as today:** last write wins with attribution, a write the billing lock
  rejects is shown to the user (as `onLateFailure` does now), never dropped silently.
- **The shared TypeScript package becomes the one copy.** Pocket Secretary imports it from step 3
  instead of keeping its own `punchHours` and money math, so the app and the agent can't disagree.

## Open questions (Sam's)

1. ~~Premium on a self-hosted server~~ Decided: **self-hosted gets everything** (Sam, 2026-12-09).
   No plan field, no license key, no call to us. Revenue comes from hosted plans and support.
2. ~~License~~ Decided: **AGPL** (Sam, 2026-12-09). Free for anyone to self-host; anyone selling it
   as a hosted service must publish their changes.

## Left to the builder

Still open:

- Attention events beyond new web bookings and automatic clock-outs.
- The companion app's offline queue design.
- PDF rendering on the server.
- Web desk stack and screens (designed at step 4).

Decided while building step 1 (2026-12-09; details in `docs/ARCHITECTURE.md`):

- **Tables:** Firestore collections became company-scoped tables with composite `(company_id, id)`
  foreign keys. Arrays became tables where money depends on them: breaks, invoice and report
  lines, job tasks. Appointment tasks stay a JSON snapshot.
- **Permission level is stored per connection** (`agent_connections`, keyed by the OAuth
  `client_id` claim) and read on every request, not carried in the token, so revoking is
  immediate. An agent never outranks the member it acts for; employees get paperwork.
- **Billing fields move only with documents.** Adding a line claims the item; issuing, paying and
  voiding carry items along in the same transaction. The one direct move is cash on the spot
  (unbilled ↔ paid). Billed and paid items can't be deleted; deleting a record needs money, while
  removing a part of one (a draft's line, a break, a work mark, a job task) needs paperwork
  (2026-12-10).
- **Void keeps the record.** A voided invoice keeps its number and stays visible (status `void`);
  only drafts can be deleted. Pocket Secretary deleted voided invoices.
- **Work reports gained a draft state** and lock on issue like invoices. In Pocket Secretary,
  generating a report was issuing it, and issued reports stayed editable.
- **The database refuses to issue** an invoice whose totals don't match its lines.
- **Shared package:** plain TypeScript source with explicit `.ts` imports and no dependencies, so
  Deno, Vite and Node import it as is. Money functions take the currency as an argument, and
  "same day" takes the company's time zone, because a server runs in UTC.
- **Export bundle:** `docs/EXPORT-FORMAT.md`. Restore is one transaction that verifies counts and
  totals against the manifest and rolls back on any difference. The audit trail is exported but
  not restored; restored records belong to the target owner.
- **Owner sign-in is by emailed code;** the installer never creates a password.

Decided while building step 2 (2026-12-10; details in `docs/ARCHITECTURE.md` and
`docs/AGENT-CONNECT.md`):

- **The consent page is static and lives off Supabase.** Supabase's default domain won't serve
  web pages, so one self-contained HTML file does consent and the connections list. By default
  every install points at one shared copy on this repo's GitHub Pages, which reads the server
  and public key from its own path; owners can host their own copy.
- **One business per connection.** An agent connected to several acts for the most recently
  connected one; the consent page asks which when the owner has several.
- **Undo is per request,** not per row: every tool's writes run in one transaction through
  `apply_changes`, and undo reverses that transaction. Settlements are refused, not rolled back.
- **Writes are retry-safe** through ids the agent supplies, instead of idempotency keys.
- **Attention deadlines:** two minutes for a new web booking, ten for confirming an automatic
  clock-out. Then up to three content-free phone pings, 15 minutes apart.
- **Times cross the agent boundary as the company's wall clock** (`2026-12-10T08:30`); results
  carry the offset.
- **The server sends no email of its own;** Supabase Auth's sign-in code is the only one.

Decided while building step 3, server side (2026-12-10; details in `docs/PHONE-CONNECT.md`):

- **Pairing makes an ordinary owner session.** The `pair` function redeems the one-time token and
  signs the phone in through Auth's own sign-in link, verified on the server, so no email goes
  out and the phone holds a normal refresh token. The code is `ocpair1.` plus the server URL,
  public key and token; the installer's lasts 24 hours, the owner's one hour.
- **The phone syncs from a change feed** keyed by transaction id, not event id, and the feed
  returns current rows rather than replaying history, so a late commit is never skipped and two
  writes to one row can't land out of order.
- **App-only settings are rows per key** (`company_settings`), carried in export bundles, so
  Pocket Secretary's schedule, branding and invoice layout move with the business.
- **Moving from Pocket Secretary's cloud** imports through `import_own_bundle`: the owner, into
  their own empty company, through the same privileged path as a restore.
