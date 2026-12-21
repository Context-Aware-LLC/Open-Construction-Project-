# Web desk: design (2026-12-20)

Status: approved by Sam, 2026-12-20. Build step 4 of
[DESIGN_agent-native-selfhosted_20261209.md](DESIGN_agent-native-selfhosted_20261209.md).

## Intent

The owner doesn't open anything during the day: their agent and phone record the work. In the evening
they sit down at a big screen, see what needs them, fix it, send what's ready to bill, and are done in
about five minutes.

## Decided by Sam (2026-12-20)

- The desk opens on **tonight's review**, not a dashboard. Everything else sits in a side menu.
- Problems come first on that page, in the order sketched below.
- A **React app** that talks straight to the owner's database.
- **PDFs are made on the server**, so the desk and the agent hand out the same file.

## Goals

1. Review an agent-recorded day, correct it, issue an invoice and export the books without leaving the desk.
2. Every total matches what the agent says, because both run the same code.
3. Every record the agent or phone can make can be found and fixed here, within the billing lock.
4. Solo first, without assuming one worker.

## Non-goals

- Crew screens, roles, invitations. Employees have no accounts yet.
- Sending email. The server still never does.
- Restoring or importing a bundle from the browser. The export CLI and the phone's move cover it.
- Offline use. Live updates while the page sits open; it refetches when the tab regains focus.
- Spanish screens. Documents still print in English or Spanish.

## Anti-goals (failure even if it works)

- The desk and the agent show different hours or money.
- Business data passes through a server we run.
- The owner has to go looking for a problem the server already knows about.
- An issued invoice's PDF changes after the customer has it because the logo or colour changed later.

## Approaches

| | Trade-off |
|---|---|
| **A. React app on the owner's database (picked)** | Static files; shares the hours and money code. Adds a build step. |
| B. Plain HTML, like the consent page | No build step, but inline editing over this many screens gets hard to maintain. |
| C. Desk calls the agent's MCP tools | No logic moves, but those tools are shaped for conversation, so screens would be slow and limited. |

For PDFs, the phone's way (print an HTML page) needs a browser, which Edge Functions don't have. So the
layout is redrawn with a PDF library: close to the phone's, not identical.

## Tonight's review

```
Fri Dec 20   < >                    Needs you: 3
NEEDS YOU
  Henderson  clocked out by phone 5:42p  [Right] [Fix]
  Miller     11.5 h, no break            [Right] [Fix]
TODAY      7.5 h · 2 jobs · $84 expenses
  (each punch and expense, editable in place)
READY TO BILL
  Henderson  14 h + $210 = $1,120        [Draft invoice]
  Invoice draft, Ortiz  $640             [Review & issue]
AGENT CHANGES TODAY   6                  [See / undo]
```

**Needs you** isn't limited to today, so a skipped evening loses nothing. It holds:

- open attention items (a new web booking, an automatic clock-out to confirm, and any later kind,
  shown by its title with a Done button);
- unbilled punches that look wrong:
  - still running since an earlier day;
  - longer than 14 hours;
  - 10 hours or longer with no break;
  - overlapping another punch by the same person;
- unbilled time and expenses in the "no job" bucket, to assign to a job;
- unbilled time on a job with no hourly rate, which can't be invoiced until one is set;
- issued invoices nobody has marked as sent to the customer.

**Right** confirms an attention item or a punch, and it stays confirmed until the punch's times change.
**Fix** opens the editor in place. An automatic clock-out appears once, not also as an odd punch.

**Today** is the company's calendar day. The arrows move to another day; only Today and Agent changes
follow them.

**Ready to bill** lists finished, unbilled work by job, largest first, then drafts. Draft invoice makes
the draft and opens it.

**Agent changes** counts requests, not rows, because undo reverses a whole request.

With nothing waiting, the page says so plainly.

## The other screens

| Screen | What it does |
|---|---|
| Calendar | Week of appointments; add, change, cancel |
| Customers | Search, edit, their jobs, what they owe |
| Jobs | Search, edit, tasks, time, expenses, documents, photos |
| Time | Punches by date range; edit times, breaks, tasks, job |
| Expenses | By date range, with the receipt image beside the fields |
| Invoices & reports | List by status; draft editor with PDF preview; issue, mark sent, paid, unpaid, void |
| Activity | Change history by agent or everyone, before and after, undo |
| Agents | Levels and disconnecting; replaces the `/connections` page, whose address redirects here |
| Settings | Business details, rates, tax, terms, payment methods, invoice appearance, connect a phone, export |

Issuing, marking paid and voiding ask for a second press that says what will happen, the way the
connections page disconnects. Locked records say why and what would unlock them, using the database's own message.

## Documents

- A `document` Edge Function takes an invoice or report id, checks access as the caller, and returns a
  PDF. The agent gets a tool for it that returns a link good for one hour. Look only may use it.
- **Contents follow the phone's invoice:** logo, business details, bill-to, lines, tax, total, payment
  methods with QR codes, review link, notes, chosen photos, number and issue date in the footer. Branding
  comes from the `branding` setting the phone already saves. Reports use the same style.
- Language is the job's, else the customer's, else English.
- **Drafts** render fresh each time and are marked as a draft. **Issued** documents are stored on first
  render and reused until the status, due date, notes or presentation changes.
- Stored PDFs live in `company-files` under `<company>/documents/`, written only by the function. No
  signed-in client can write there, so an agent can't swap a customer's invoice. They aren't exported;
  a restored server renders them again.
- **Preparing, issuing and sending are separate.** Documents gain `delivered_at`: the owner presses Mark
  sent after emailing the PDF, or the agent sets it after delivering. It needs paperwork, moves no money
  and can be cleared.

## How it's built

- **`apps/desk`**: React, Vite, TypeScript, `supabase-js`. Its build is copied to `/desk/` on the existing
  Pages site, next to the consent page.
- **Address:** `https://connect.pocketsecretary.io/desk/#/s/<host>/<key>/…`. The part after `#` never
  reaches our site, not even in its logs. An owner's own copy reads `config.json` instead. The installer
  prints the address as `desk_url`, and a bare `/desk/` reopens the last server used.
- **`packages/client`** (new): reading and pricing work, unbilled totals, building drafts, change
  history, and error translation, moved out of `supabase/functions/mcp`. The MCP function and the desk
  both call it with their own database client. MCP tool results must not change, except the fix below.
- **Odd-punch rules** go in `packages/domain`, so an agent can report them later.
- **Writes** go through `apply_changes`, with ids the desk makes, so each save is one request in the
  history and one undo. Company details and settings keep their existing paths.
- **Sign-in** is the emailed code. The consent page keeps its own session, so it stays a standalone
  file; the first visit to the desk signs in once more. Buttons follow `my_access`.
- **Export** builds the documented bundle in the browser as a zip. It needs an owner-only way to read the
  company summary, and starts over if the books change while it runs.

Fix found on the way: the API returns at most 1,000 rows, so unbilled totals would come out low for a
business with more unbilled punches than that. The shared code reads in pages.

### Database changes

- `punches.time_ok_at`: set by Right, cleared when the start or end changes.
- `delivered_at` on invoices and reports, editable after issue.
- Storage rule keeping clients out of `documents/`.
- Owner-only company summary for export.

### Safety

- The shared site holds sessions for many owners' browsers, so the page allows only its own scripts and
  loads nothing from a third party.
- Names, notes and receipts are untrusted text, shown as text and never as HTML.

### Room to grow

Punches show the worker once a company has more than one member. No screen filters to "me" silently.
Access stays in the database's `private` functions; the desk only hides what it would refuse.

## Build order

1. **Shared code and the review page** (built 2026-12-20): `packages/client`, the app shell, sign-in, review, punch and
   expense editing, undo.
2. **Billing** (built 2026-12-20): draft editor, issue, payment, void, the `document` function, Mark sent, the agent's PDF tool.
3. **The rest** (built 2026-12-20): calendar, customers, jobs, time and expenses, activity, agents (the old
   `/connections` address redirects into the desk), settings, phone pairing and export (a zip of the CLI's bundle
   folder, built in the tab). Proven on the local stack by `tests/desk/other-screens.spec.ts`: every screen opens with
   a clean console, an exported zip passes the CLI's `check`, a pairing code works once, and the screens fit 375 px.
   Still open, as hosted checks: a hosted free project's cold start for `document`, the installer's Docker target,
   and the PDF preview in a real Chrome (phase 5).

Proof of the PDF function (2026-12-20, local runtime with the same 2 s CPU limit, not a hosted free project): an
invoice with a logo, accent, serif font, QR code and two photos draws in about 140 ms warm. Twelve large photos
took 0.6 to 1.2 s as JPEGs; twelve 2000 x 2000 PNGs exceeded the limit, so PNGs are budgeted (1.5 million pixels per
document). Not measured: a cold start on a hosted project.

## Done when

- On the local stack, an agent records a day over MCP. In a browser the owner confirms a clock-out, fixes a
  punch, drafts and issues an invoice, downloads its PDF, undoes an agent change and exports. The bundle
  passes the export CLI's check.
- Unbilled totals in the desk equal `get_money_summary`, including past 1,000 punches.
- The existing unit, database and MCP tests still pass, with new ones for the database changes.
- It's usable at phone width and by keyboard.

## Claude's calls (approved with the design)

- 14 hours, and 10 hours with no break, as the odd-punch limits.
- Issued invoices not marked sent show up under Needs you.
- Agents move into the desk; consent stays a separate page.
- No restore in the browser.
- The desk is English only for now.

## Left to the builder

Styling within the consent page's look (same colours, light and dark), component structure, the query
library, the PDF library and its embedded fonts, and test tooling.
